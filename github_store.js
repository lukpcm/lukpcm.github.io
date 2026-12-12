/* GitHub Private Repository & LocalStorage persistence layer */
(function (global) {
  "use strict";

  const CFG_KEY = "tt_gh_config_v1";
  const LOCAL_PREFIX = "tt_local_week_";
  const LOCAL_LIVE_KEY = "tt_local_live_state";
  const WEEK_JSON_RE = /^(\d{4}-W\d{2})\.json$/;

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

    async listWeeks() {
      const currentWeek = global.TrackerStats.getWeekId(new Date());
      const weeks = new Set([currentWeek]);

      if (!this.isGitHubMode()) {
        for (let i = 0; i < localStorage.length; i += 1) {
          const k = localStorage.key(i);
          if (k && k.startsWith(LOCAL_PREFIX)) {
            const wid = k.slice(LOCAL_PREFIX.length);
            if (/^\d{4}-W\d{2}$/.test(wid)) weeks.add(wid);
          }
        }
        return [...weeks].sort().reverse();
      }

      const dir = this._cleanDataDir();
      const branch = encodeURIComponent(this.config.branch || "main");
      const dirPath = dir ? `/${this._encodePath(dir)}` : "";
      const { status, data } = await this._ghFetch(
        `/repos/${encodeURIComponent(this.config.owner)}/${encodeURIComponent(this.config.repo)}/contents${dirPath}?ref=${branch}`
      );
      if (status !== 404 && Array.isArray(data)) {
        for (const item of data) {
          if (item && item.type === "file") {
            const m = WEEK_JSON_RE.exec(item.name || "");
            if (m) {
              weeks.add(m[1]);
              this.shaCache.set(this._repoPath(item.name), item.sha);
            } else if ((item.name || "").endsWith(".md")) {
              this.shaCache.set(this._repoPath(item.name), item.sha);
            }
          }
        }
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

    async _putRemoteFile(repoFilePath, textContent, message) {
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

      if (!this.isGitHubMode()) {
        const raw = localStorage.getItem(`${LOCAL_PREFIX}${wid}`);
        const payload = raw ? JSON.parse(raw) : newWeekPayload(wid);
        payload.attendance = payload.attendance || {};
        payload.entries = payload.entries || [];
        payload.memos = payload.memos || [];
        this.weekCache.set(wid, payload);
        return structuredClone(payload);
      }

      const payload = await this._loadRemoteWeek(wid);
      this.weekCache.set(wid, payload);
      return structuredClone(payload);
    }

    async _loadRemoteWeek(wid, ref) {
      const remote = await this._getRemoteFile(this._repoPath(`${wid}.json`), ref);
      if (!remote) return newWeekPayload(wid);

      const payload = JSON.parse(remote.text);
      const dates = global.TrackerStats.getWeekDates(wid);
      payload.week_id = payload.week_id || wid;
      payload.start_date = payload.start_date || dates[0];
      payload.end_date = payload.end_date || dates[dates.length - 1];
      payload.attendance = payload.attendance || {};
      payload.entries = payload.entries || [];
      payload.memos = payload.memos || [];
      return payload;
    }

    async _commitWeekEdit(wid, mutator, message) {
      const branch = this.config.branch || "main";
      const repo = `/repos/${encodeURIComponent(this.config.owner)}/${encodeURIComponent(this.config.repo)}`;
      const jsonPath = this._repoPath(`${wid}.json`);
      const mdPath = this._repoPath(`${wid}.md`);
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
        const week = await this._loadRemoteWeek(wid, head.sha);
        mutator(week);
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
        return week;
      }
    }

    async saveWeek(weekData, commitMsg) {
      return this._enqueue(async () => {
        const wid = weekData.week_id;
        const copy = structuredClone(weekData);
        copy.updated_at = global.TrackerStats.formatLocalIso(new Date());
        this.weekCache.set(wid, copy);

        if (!this.isGitHubMode()) {
          localStorage.setItem(`${LOCAL_PREFIX}${wid}`, JSON.stringify(copy));
          return structuredClone(copy);
        }

        const jsonText = JSON.stringify(copy, null, 2);
        const mdText = global.TrackerStats.renderMarkdown(copy);
        const msg = commitMsg || `Update tracker ${wid}`;

        await this._putRemoteFile(this._repoPath(`${wid}.json`), jsonText, `${msg} (json)`);
        await this._putRemoteFile(this._repoPath(`${wid}.md`), mdText, `${msg} (md)`);
        return structuredClone(copy);
      });
    }

    async mutateWeek(weekId, mutator, commitMsg) {
      return this._enqueue(async () => {
        const wid = weekId || global.TrackerStats.getWeekId(new Date());
        const data = await this.loadWeek(wid, this.isGitHubMode());
        const result = mutator(data);
        data.updated_at = global.TrackerStats.formatLocalIso(new Date());
        this.weekCache.set(wid, structuredClone(data));

        if (!this.isGitHubMode()) {
          localStorage.setItem(`${LOCAL_PREFIX}${wid}`, JSON.stringify(data));
          return { weekData: structuredClone(data), result };
        }

        const jsonText = JSON.stringify(data, null, 2);
        const mdText = global.TrackerStats.renderMarkdown(data);
        const msg = commitMsg || `Update tracker ${wid}`;
        await this._putRemoteFile(this._repoPath(`${wid}.json`), jsonText, `${msg} (json)`);
        await this._putRemoteFile(this._repoPath(`${wid}.md`), mdText, `${msg} (md)`);
        return { weekData: structuredClone(data), result };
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

    async addEntry(category, startDt, endDt, note = "", pomodoro = false) {
      const cfg = global.TRACKER_CONFIG;
      const catId = cfg.CATEGORY_MAP[category] ? category : "other";
      const wid = global.TrackerStats.getWeekId(startDt);
      const durationSec = Math.max(
        cfg.MIN_SESSION_SECONDS,
        Math.round((endDt.getTime() - startDt.getTime()) / 1000)
      );
      const entry = {
        id: shortId(),
        date: global.TrackerStats.formatLocalDate(startDt),
        start: global.TrackerStats.formatLocalIso(startDt),
        end: global.TrackerStats.formatLocalIso(endDt),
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
          const durationSec = (endDate - startDate) / 1000;
          if (durationSec <= 0) throw new Error("종료 시각은 시작 시각보다 늦어야 합니다.");
          if (stats.getWeekId(startDate) !== weekId) throw new Error("시작 시각은 선택한 주차에 있어야 합니다.");

          entry.date = stats.formatLocalDate(startDate);
          entry.start = start;
          entry.end = end;
          entry.duration_sec = durationSec;
        }

        if (changes.category !== undefined) {
          if (!Object.hasOwn(categories, changes.category)) throw new Error("카테고리를 선택하세요.");
          entry.category = changes.category;
        }
        if (changes.note !== undefined) entry.note = changes.note.trim();
      };

      const message = `Edit activity ${entryId}`;
      if (this.isGitHubMode()) {
        return this._enqueue(() => this._commitWeekEdit(weekId, update, message));
      }
      const { weekData } = await this.mutateWeek(weekId, update, message);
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
