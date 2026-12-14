/* GitHub Private Repository & LocalStorage persistence layer */
(function (global) {
  "use strict";

  const CFG_KEY = "tt_gh_config_v1";
  const LEGACY_LOCAL_PREFIX = "tt_local_week_";
  const LOCAL_PREFIX = "tt_sunday_week_";
  const WEEK_DIR = "sunday";
  const LOCAL_LIVE_KEY = "tt_local_live_state";
  const WEEK_ID_RE = /^\d{4}-W\d{2}$/;

  function utf8ToBase64(text) {
    const bytes = new TextEncoder().encode(text);
    let binary = "";
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
    }
    return btoa(binary);
  }

  function base64ToUtf8(b64) {
    const cleaned = String(b64 || "").replace(/\s+/g, "");
    const binary = atob(cleaned);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new TextDecoder("utf-8").decode(bytes);
  }

  function shortId() {
    if (global.crypto && typeof global.crypto.randomUUID === "function") {
      return global.crypto.randomUUID().replace(/-/g, "").slice(0, 8);
    }
    return Math.random().toString(16).slice(2, 10).padEnd(8, "0");
  }

  function defaultLiveState() {
    const cfg = global.TRACKER_CONFIG;
    return {
      active: false,
      paused: false,
      category: cfg.CATEGORIES[0].id,
      mode: "pomodoro",
      phase: "focus",
      note: "",
      started_at_ts: null,
      paused_at_ms: null,
      accumulated_sec: 0,
      target_sec: cfg.DEFAULT_POMODORO_FOCUS_MIN * 60,
      updated_at: global.TrackerStats.formatLocalIso(new Date()),
    };
  }

  function newWeekPayload(weekId) {
    const dates = global.TrackerStats.getWeekDates(weekId);
    return {
      week_id: weekId,
      start_date: dates[0],
      end_date: dates[dates.length - 1],
      updated_at: global.TrackerStats.formatLocalIso(new Date()),
      attendance: {},
      entries: [],
      memos: [],
    };
  }

  function recordsOnDates(week, dates) {
    return {
      attendance: Object.fromEntries(Object.entries(week?.attendance || {}).filter(([date]) => dates.includes(date))),
      entries: (week?.entries || []).filter((entry) => dates.includes(entry.date)),
      memos: (week?.memos || []).filter((memo) => dates.includes(memo.date)),
    };
  }

  class StoreClient {
    constructor() {
      this.config = this.loadSavedConfig();
      this.shaCache = new Map();
      this.weekCache = new Map();
      this.writeQueue = Promise.resolve();
    }

    loadSavedConfig() {
      try {
        const raw = localStorage.getItem(CFG_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        if (parsed && parsed.mode) return parsed;
      } catch (_err) {
        // Ignore corrupted storage
      }
      return null;
    }

    saveConfig(cfg) {
      this.config = cfg;
      localStorage.setItem(CFG_KEY, JSON.stringify(cfg));
    }

    clearConfig() {
      this.config = null;
      this.shaCache.clear();
      this.weekCache.clear();
      localStorage.removeItem(CFG_KEY);
    }

    isConfigured() {
      return Boolean(this.config && this.config.mode);
    }

    isGitHubMode() {
      return Boolean(this.config && this.config.mode === "github");
    }

    _cleanDataDir() {
      const raw = (this.config && this.config.dataDir) || "data";
      return raw.replace(/^\/+|\/+$/g, "");
    }

    _repoPath(filename) {
      const dir = this._cleanDataDir();
      return dir ? `${dir}/${filename}` : filename;
    }

    _weekPath(filename) {
      return this._repoPath(`${WEEK_DIR}/${filename}`);
    }

    _encodePath(path) {
      return path.split("/").map(encodeURIComponent).join("/");
    }

    async _ghFetch(path, options = {}) {
      const cfg = this.config;
      if (!cfg || cfg.mode !== "github" || !cfg.token) {
        throw new Error("GitHub 설정이 필요합니다.");
      }
      const headers = {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${cfg.token}`,
        "X-GitHub-Api-Version": "2022-11-28",
        ...(options.headers || {}),
      };
      const url = `https://api.github.com${path}`;
      const res = await fetch(url, {
        ...options,
        headers,
        cache: "no-store",
      });
      if (res.status === 404) {
        return { status: 404, data: null };
      }
      let data = null;
      const text = await res.text();
      if (text) {
        try {
          data = JSON.parse(text);
        } catch (_err) {
          data = { message: text };
        }
      }
      if (!res.ok) {
        const msg = (data && data.message) || `GitHub API HTTP ${res.status}`;
        const err = new Error(msg);
        err.status = res.status;
        throw err;
      }
      return { status: res.status, data };
    }

    async testConnection(candidateCfg) {
      const prev = this.config;
      this.config = { ...candidateCfg, mode: "github" };
      try {
        const { status, data } = await this._ghFetch(
          `/repos/${encodeURIComponent(candidateCfg.owner)}/${encodeURIComponent(candidateCfg.repo)}`
        );
        if (status === 404 || !data) {
          throw new Error("저장소를 찾을 수 없거나 토큰 권한이 없습니다.");
        }
        return {
          fullName: data.full_name,
          isPrivate: Boolean(data.private),
          defaultBranch: data.default_branch || "main",
        };
      } finally {
        this.config = prev;
      }
    }

    _enqueue(fn) {
      const next = this.writeQueue.then(fn, fn);
      this.writeQueue = next.catch(() => {});
      return next;
    }

    async _listRemoteFiles(dir) {
      const branch = encodeURIComponent(this.config.branch || "main");
      const dirPath = dir ? `/${this._encodePath(dir)}` : "";
      const { data } = await this._ghFetch(
        `/repos/${encodeURIComponent(this.config.owner)}/${encodeURIComponent(this.config.repo)}/contents${dirPath}?ref=${branch}`
      );
      return Array.isArray(data) ? data : [];
    }

    async listWeeks() {
      const stats = global.TrackerStats;
      let legacyWeeks;
      let sundayWeeks;
      if (this.isGitHubMode()) {
        const originalFiles = await this._listRemoteFiles(this._cleanDataDir());
        const sundayFiles = originalFiles.some((item) => item?.type === "dir" && item.name === WEEK_DIR)
          ? await this._listRemoteFiles(this._repoPath(WEEK_DIR))
          : [];
        const weekIds = (files) => files
          .filter((item) => item?.type === "file" && item.name.endsWith(".json"))
          .map((item) => item.name.slice(0, -5))
          .filter((wid) => WEEK_ID_RE.test(wid));
        legacyWeeks = weekIds(originalFiles);
        sundayWeeks = weekIds(sundayFiles);
      } else {
        const keys = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i));
        const weekIds = (prefix) => keys
          .filter((key) => key?.startsWith(prefix))
          .map((key) => key.slice(prefix.length))
          .filter((wid) => WEEK_ID_RE.test(wid));
        legacyWeeks = weekIds(LEGACY_LOCAL_PREFIX);
        sundayWeeks = weekIds(LOCAL_PREFIX);
      }

      const weeks = new Set([stats.getWeekId(), ...sundayWeeks, ...legacyWeeks]);
      for (const legacyId of legacyWeeks) {
        const sunday = stats.getWeekDates(legacyId, false)[6];
        const nextWeekId = stats.getWeekId(new Date(`${sunday}T12:00:00`));
        if (weeks.has(nextWeekId)) continue;
        const record = await this._readStoredWeek(legacyId, { legacy: true });
        const { attendance, entries, memos } = recordsOnDates(record, [sunday]);
        if (attendance[sunday] || entries.length || memos.length) weeks.add(nextWeekId);
      }
      return [...weeks].sort().reverse();
    }

    async _getRemoteFile(repoFilePath, ref) {
      const revision = encodeURIComponent(ref || this.config.branch || "main");
      const { status, data } = await this._ghFetch(
        `/repos/${encodeURIComponent(this.config.owner)}/${encodeURIComponent(this.config.repo)}/contents/${this._encodePath(repoFilePath)}?ref=${revision}`
      );
      if (status === 404 || !data) return null;
      if (!ref) this.shaCache.set(repoFilePath, data.sha);
      return {
        sha: data.sha,
        text: base64ToUtf8(data.content),
      };
    }

    async _putRemoteFile(repoFilePath, textContent, message, { createOnly = false } = {}) {
      const branch = this.config.branch || "main";
      const owner = encodeURIComponent(this.config.owner);
      const repo = encodeURIComponent(this.config.repo);
      const encodedPath = this._encodePath(repoFilePath);

      const attemptPut = async (sha) => {
        const body = {
          message,
          content: utf8ToBase64(textContent),
          branch,
        };
        if (sha) body.sha = sha;
        const { data } = await this._ghFetch(`/repos/${owner}/${repo}/contents/${encodedPath}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
        if (data && data.content && data.content.sha) {
          this.shaCache.set(repoFilePath, data.content.sha);
        }
      };

      if (createOnly) return attemptPut();

      let knownSha = this.shaCache.get(repoFilePath);
      if (!knownSha) {
        const existing = await this._getRemoteFile(repoFilePath);
        knownSha = existing ? existing.sha : undefined;
      }

      try {
        await attemptPut(knownSha);
      } catch (err) {
        if (err.status === 409 || err.status === 422) {
          const latest = await this._getRemoteFile(repoFilePath);
          await attemptPut(latest ? latest.sha : undefined);
        } else {
          throw err;
        }
      }
    }

    async loadWeek(weekId, forceRefresh = false) {
      const wid = weekId || global.TrackerStats.getWeekId(new Date());
      if (!forceRefresh && this.weekCache.has(wid)) {
        return structuredClone(this.weekCache.get(wid));
      }

      const payload = await this._readWeek(wid);
      this.weekCache.set(wid, payload);
      return structuredClone(payload);
    }

    async _readStoredWeek(wid, { legacy = false, ref } = {}) {
      const path = legacy ? this._repoPath(`${wid}.json`) : this._weekPath(`${wid}.json`);
      const raw = this.isGitHubMode()
        ? (await this._getRemoteFile(path, ref))?.text
        : localStorage.getItem(`${legacy ? LEGACY_LOCAL_PREFIX : LOCAL_PREFIX}${wid}`);
      return raw ? JSON.parse(raw) : null;
    }

    async _readWeek(wid, ref) {
      const payload = newWeekPayload(wid);
      const stored = await this._readStoredWeek(wid, { ref });
      if (stored) return { ...payload, ...stored };

      const stats = global.TrackerStats;
      const [sunday, ...weekdays] = stats.getWeekDates(wid);
      const previousId = stats.getWeekId(new Date(`${sunday}T12:00:00`), false);
      const [previous, current] = await Promise.all([
        this._readStoredWeek(previousId, { legacy: true, ref }),
        this._readStoredWeek(wid, { legacy: true, ref }),
      ]);
      const first = recordsOnDates(previous, [sunday]);
      const rest = recordsOnDates(current, weekdays);
      return {
        ...payload,
        updated_at: [previous?.updated_at, current?.updated_at].filter(Boolean).sort().at(-1) || payload.updated_at,
        attendance: { ...first.attendance, ...rest.attendance },
        entries: [...first.entries, ...rest.entries],
        memos: [...first.memos, ...rest.memos],
      };
    }

    async _commitWeekMutation(wid, mutator, message) {
      const branch = this.config.branch || "main";
      const repo = `/repos/${encodeURIComponent(this.config.owner)}/${encodeURIComponent(this.config.repo)}`;
      const jsonPath = this._weekPath(`${wid}.json`);
      const mdPath = this._weekPath(`${wid}.md`);
      const request = async (path, method = "GET", body) => {
        const options = body ? {
          method,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        } : { method };
        const { data } = await this._ghFetch(`${repo}${path}`, options);
        if (!data) throw new Error("GitHub 저장소 또는 브랜치를 찾을 수 없습니다.");
        return data;
      };

      for (let attempt = 0; attempt < 3; attempt += 1) {
        const head = await request(`/commits/${encodeURIComponent(branch)}`);
        const week = await this._readWeek(wid, head.sha);
        const result = mutator(week);
        week.updated_at = global.TrackerStats.formatLocalIso(new Date());

        // Commit the source data and its report together against the same branch head.
        const files = [
          { path: jsonPath, content: JSON.stringify(week, null, 2) },
          { path: mdPath, content: global.TrackerStats.renderMarkdown(week) },
        ];
        const tree = await request("/git/trees", "POST", {
          base_tree: head.commit.tree.sha,
          tree: files.map((file) => ({ ...file, mode: "100644", type: "blob" })),
        });
        const commit = await request("/git/commits", "POST", {
          message,
          tree: tree.sha,
          parents: [head.sha],
        });

        try {
          await request(`/git/refs/heads/${this._encodePath(branch)}`, "PATCH", { sha: commit.sha, force: false });
        } catch (err) {
          if (attempt < 2 && (err.status === 409 || err.status === 422)) continue;
          throw err;
        }

        this.shaCache.delete(jsonPath);
        this.shaCache.delete(mdPath);
        this.weekCache.set(wid, structuredClone(week));
        return { weekData: week, result };
      }
    }

    async saveWeek(weekData, commitMsg) {
      const copy = structuredClone(weekData);
      const { weekData: saved } = await this.mutateWeek(copy.week_id, (week) => Object.assign(week, copy), commitMsg);
      return saved;
    }

    async mutateWeek(weekId, mutator, commitMsg) {
      return this._enqueue(async () => {
        const wid = weekId || global.TrackerStats.getWeekId(new Date());
        const msg = commitMsg || `Update tracker ${wid}`;
        if (this.isGitHubMode()) {
          try {
            return await this._commitWeekMutation(wid, mutator, msg);
          } catch (err) {
            // An empty repository needs its first file before it has a Git tree.
            if (err.status !== 409 || !/repository is empty/i.test(err.message)) throw err;
          }
        }

        const data = await this._readWeek(wid);
        const result = mutator(data);
        data.updated_at = global.TrackerStats.formatLocalIso(new Date());

        if (this.isGitHubMode()) {
          try {
            await this._putRemoteFile(this._weekPath(`${wid}.json`), JSON.stringify(data, null, 2), `${msg} (json)`, { createOnly: true });
          } catch (err) {
            if (err.status === 409 || err.status === 422) return this._commitWeekMutation(wid, mutator, msg);
            throw err;
          }
          await this._putRemoteFile(this._weekPath(`${wid}.md`), global.TrackerStats.renderMarkdown(data), `${msg} (md)`);
        } else {
          localStorage.setItem(`${LOCAL_PREFIX}${wid}`, JSON.stringify(data));
        }
        this.weekCache.set(wid, structuredClone(data));
        return { weekData: data, result };
      });
    }

    loadLiveStateLocal() {
      try {
        const raw = localStorage.getItem(LOCAL_LIVE_KEY);
        if (!raw) return defaultLiveState();
        return { ...defaultLiveState(), ...JSON.parse(raw) };
      } catch (_err) {
        return defaultLiveState();
      }
    }

    async fetchLiveStateRemote() {
      if (!this.isGitHubMode() || !this.config.syncLiveState) {
        return this.loadLiveStateLocal();
      }
      const remote = await this._getRemoteFile(this._repoPath("live_state.json"));
      if (!remote) return this.loadLiveStateLocal();
      const merged = { ...defaultLiveState(), ...JSON.parse(remote.text) };
      localStorage.setItem(LOCAL_LIVE_KEY, JSON.stringify(merged));
      return merged;
    }

    async saveLiveState(state, pushRemote = true) {
      const payload = {
        ...defaultLiveState(),
        ...state,
        updated_at: global.TrackerStats.formatLocalIso(new Date()),
      };
      localStorage.setItem(LOCAL_LIVE_KEY, JSON.stringify(payload));
      if (pushRemote && this.isGitHubMode() && this.config.syncLiveState) {
        await this._enqueue(async () => {
          await this._putRemoteFile(
            this._repoPath("live_state.json"),
            JSON.stringify(payload, null, 2),
            "Update live timer state"
          );
        });
      }
      return payload;
    }

    async recordClockIn(dt) {
      const now = dt || new Date();
      const wid = global.TrackerStats.getWeekId(now);
      const dayStr = global.TrackerStats.formatLocalDate(now);
      const hm = global.TrackerStats.formatLocalHHMM(now);
      const { weekData } = await this.mutateWeek(
        wid,
        (data) => {
          const att = data.attendance[dayStr] || { clock_in: null, clock_out: null, remote: false };
          att.clock_in = hm;
          att.remote = Boolean(att.remote);
          data.attendance[dayStr] = att;
        },
        `Clock in ${dayStr} ${hm}`
      );
      return weekData;
    }

    async recordClockOut(dt) {
      const now = dt || new Date();
      const wid = global.TrackerStats.getWeekId(now);
      const dayStr = global.TrackerStats.formatLocalDate(now);
      const hm = global.TrackerStats.formatLocalHHMM(now);
      const { weekData } = await this.mutateWeek(
        wid,
        (data) => {
          const att = data.attendance[dayStr] || { clock_in: null, clock_out: null, remote: false };
          att.clock_out = hm;
          att.remote = Boolean(att.remote);
          data.attendance[dayStr] = att;
        },
        `Clock out ${dayStr} ${hm}`
      );
      return weekData;
    }

    async setAttendanceTime(field, hhmm, targetDate) {
      if (field !== "clock_in" && field !== "clock_out") {
        throw new Error(`Invalid attendance field: ${field}`);
      }
      const normalized = global.TrackerStats.normalizeHHMM(hhmm);
      const d = targetDate || new Date();
      const wid = global.TrackerStats.getWeekId(d);
      const dayStr = global.TrackerStats.formatLocalDate(d);
      const { weekData } = await this.mutateWeek(
        wid,
        (data) => {
          const att = data.attendance[dayStr] || { clock_in: null, clock_out: null, remote: false };
          att[field] = normalized;
          att.remote = Boolean(att.remote);
          data.attendance[dayStr] = att;
        },
        `Set ${field} ${dayStr} ${normalized || "clear"}`
      );
      return weekData;
    }

    async setRemoteWork(isRemote, targetDate) {
      const d = targetDate || new Date();
      const wid = global.TrackerStats.getWeekId(d);
      const dayStr = global.TrackerStats.formatLocalDate(d);
      const { weekData } = await this.mutateWeek(
        wid,
        (data) => {
          const att = data.attendance[dayStr] || { clock_in: null, clock_out: null, remote: false };
          att.remote = Boolean(isRemote);
          data.attendance[dayStr] = att;
        },
        `Set remote=${Boolean(isRemote)} ${dayStr}`
      );
      return weekData;
    }

    async addEntry(category, startDt, endDt, note = "", pomodoro = false, activeSec) {
      const cfg = global.TRACKER_CONFIG;
      const catId = Object.hasOwn(cfg.CATEGORY_MAP, category) ? category : "misc";
      const wid = global.TrackerStats.getWeekId(startDt);
      const startSec = startDt.getTime() / 1000;
      const endSec = endDt.getTime() / 1000;
      const elapsedSec = Math.max(0, Math.floor(endSec) - Math.floor(startSec));
      const pausedSec = activeSec === undefined ? 0 : Math.max(0, Math.round(endSec - startSec - activeSec));
      const durationSec = Math.min(elapsedSec, Math.max(cfg.MIN_SESSION_SECONDS, elapsedSec - pausedSec));
      const entry = {
        id: shortId(),
        date: global.TrackerStats.formatLocalDate(startDt),
        start: global.TrackerStats.formatLocalIso(startDt),
        end: global.TrackerStats.formatLocalIso(endDt),
        elapsed_sec: elapsedSec,
        duration_sec: durationSec,
        category: catId,
        note: String(note || "").trim(),
        pomodoro: Boolean(pomodoro),
      };
      const { weekData } = await this.mutateWeek(
        wid,
        (data) => {
          data.entries.push(entry);
        },
        `Add ${catId} entry (${durationSec}s)`
      );
      return { entry, weekData };
    }

    async updateEntry(weekId, entryId, changes) {
      const stats = global.TrackerStats;
      const categories = global.TRACKER_CONFIG.CATEGORY_MAP;
      const update = (week) => {
        const entry = week.entries.find((item) => item.id === entryId);
        if (!entry) throw new Error("이미 삭제되었거나 찾을 수 없는 기록입니다.");

        if (changes.start !== undefined || changes.end !== undefined) {
          const start = (changes.start ?? entry.start ?? "").padEnd(19, ":00");
          const end = (changes.end ?? entry.end ?? "").padEnd(19, ":00");
          const startDate = new Date(start);
          const endDate = new Date(end);
          if (stats.formatLocalIso(startDate) !== start || stats.formatLocalIso(endDate) !== end) {
            throw new Error("시작과 종료 날짜 및 시각을 확인하세요.");
          }
          const elapsedSec = (endDate - startDate) / 1000;
          if (elapsedSec <= 0) throw new Error("종료 시각은 시작 시각보다 늦어야 합니다.");
          if (stats.getWeekId(startDate) !== weekId) throw new Error("시작 시각은 선택한 주차에 있어야 합니다.");

          const hasElapsed = Number.isFinite(entry.elapsed_sec);
          const pausedSec = hasElapsed ? Math.max(0, entry.elapsed_sec - entry.duration_sec) : 0;
          if (elapsedSec <= pausedSec) throw new Error("전체 경과 시간은 기존 일시정지 시간보다 길어야 합니다.");
          entry.date = stats.formatLocalDate(startDate);
          entry.start = start;
          entry.end = end;
          if (hasElapsed) entry.elapsed_sec = elapsedSec;
          entry.duration_sec = elapsedSec - pausedSec;
        }

        if (changes.category !== undefined) {
          if (!Object.hasOwn(categories, changes.category)) throw new Error("카테고리를 선택하세요.");
          entry.category = changes.category;
        }
        if (changes.note !== undefined) entry.note = changes.note.trim();
      };

      const { weekData } = await this.mutateWeek(weekId, update, `Edit activity ${entryId}`);
      return weekData;
    }

    async deleteEntry(weekId, entryId) {
      const { weekData } = await this.mutateWeek(
        weekId,
        (data) => {
          data.entries = (data.entries || []).filter((e) => e.id !== entryId);
        },
        `Delete entry ${entryId}`
      );
      return weekData;
    }

    async addMemo(text, category = "", dt) {
      const cleaned = String(text || "").trim();
      if (!cleaned) throw new Error("메모 내용을 입력하세요.");
      const now = dt || new Date();
      const wid = global.TrackerStats.getWeekId(now);
      const memo = {
        id: shortId(),
        date: global.TrackerStats.formatLocalDate(now),
        time: global.TrackerStats.formatLocalHHMM(now),
        timestamp: global.TrackerStats.formatLocalIso(now),
        text: cleaned,
        category: category || "",
        done: false,
      };
      const { weekData } = await this.mutateWeek(
        wid,
        (data) => {
          data.memos.push(memo);
        },
        "Add memo"
      );
      return { memo, weekData };
    }

    async toggleMemo(weekId, memoId) {
      const { weekData } = await this.mutateWeek(
        weekId,
        (data) => {
          const target = (data.memos || []).find((m) => m.id === memoId);
          if (target) target.done = !Boolean(target.done);
        },
        `Toggle memo ${memoId}`
      );
      return weekData;
    }

    async deleteMemo(weekId, memoId) {
      const { weekData } = await this.mutateWeek(
        weekId,
        (data) => {
          data.memos = (data.memos || []).filter((m) => m.id !== memoId);
        },
        `Delete memo ${memoId}`
      );
      return weekData;
    }
  }

  global.GitHubStore = new StoreClient();
})(window);
