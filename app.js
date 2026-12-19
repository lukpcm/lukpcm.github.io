/* Main UI controller for GitHub Pages Time Tracker & Dashboard */
(function (global) {
  "use strict";

  const cfg = global.TRACKER_CONFIG;
  const S = global.TrackerStats;
  const store = global.GitHubStore;
  const WAKE_PREF_KEY = "tt_wake_lock_pref_v1";
  const THEME_PREF_KEY = "tt_theme_pref_v1";
  const FOCUS_NOISE_PREF_KEY = "tt_focus_noise_pref_v1";
  const FOCUS_NOISE_VOLUME_KEY = "tt_focus_noise_volume_v1";
  const REST_ALERT_SECONDS = 10 * 60;
  const PAUSE_SOUND_INTERVAL_MS = 10_000;
  const PAUSE_SOUND_GAIN_MULTIPLIER = 2;
  const PAGE_TITLE = document.title;
  const AudioContext = global.AudioContext || global.webkitAudioContext;
  const DIAL_CX = 110;
  const DIAL_CY = 110;
  const DIAL_R = 86;
  const DIAL_CIRC = 2 * Math.PI * DIAL_R;

  const state = {
    selectedWeek: S.getWeekId(new Date()),
    weeks: [],
    weekData: null,
    stats: null,
    donutScope: "today",
    activityView: "bars",
    schedulePrevious: null,
    timer: {
      active: false,
      paused: false,
      mode: "stopwatch",
      phase: "focus",
      category: cfg.CATEGORIES[0].id,
      note: "",
      startedAtTs: null,
      pausedAtMs: null,
      accumulatedSec: 0,
      targetSec: 0,
      sessionStartMs: null,
    },
    statusOverride: null,
    editingAttField: null,
    editingEntry: null,
    lastSummaryRefreshMs: Date.now(),
    lastDayStr: S.formatLocalDate(new Date()),
    audioCtx: null,
    timerSoundsEnabled: localStorage.getItem(FOCUS_NOISE_PREF_KEY) === "1",
    focusNoiseBuffer: null,
    focusNoise: null,
    nextPauseSoundMs: null,
    finishingTimer: false,
    wakeLockSupported: Boolean(
      global.navigator && global.navigator.wakeLock && typeof global.navigator.wakeLock.request === "function"
    ),
    wakeLockDesired: localStorage.getItem(WAKE_PREF_KEY) === "1",
    wakeLockSentinel: null,
  };

  function $(id) {
    return document.getElementById(id);
  }

  function unlockAudio() {
    try {
      if (!AudioContext) return;
      if (!state.audioCtx) {
        state.audioCtx = new AudioContext();
        state.audioCtx.addEventListener("statechange", syncTimerSounds);
      }
      if (state.audioCtx.state === "suspended" || state.audioCtx.state === "interrupted") {
        state.audioCtx.resume().catch(() => {});
      }
    } catch (_err) {
      // Ignore audio restrictions
    }
  }

  function canPlayTimerSounds() {
    return state.timerSoundsEnabled && store.isConfigured() && state.timer.active && !state.finishingTimer;
  }

  function shouldPlayFocusNoise() {
    const timer = state.timer;
    return canPlayTimerSounds() && !timer.paused && Boolean(cfg.CATEGORY_MAP[timer.category]?.is_focus) &&
      (timer.mode !== "pomodoro" || (timer.phase === "focus" && currentElapsedSec() < timer.targetSec));
  }

  function shouldPlayPauseSound() {
    return canPlayTimerSounds() && state.timer.paused;
  }

  function timerSoundGain() {
    return ($("focusNoiseVolume").valueAsNumber / 100) * 0.2;
  }

  function applyFocusNoiseVolume(gain) {
    gain.setTargetAtTime(timerSoundGain(), state.audioCtx.currentTime, 0.025);
  }

  function syncFocusNoise() {
    const ctx = state.audioCtx;
    if (!ctx) return;

    try {
      if (!shouldPlayFocusNoise()) {
        if (!state.focusNoise) return;
        const { source, volume } = state.focusNoise;
        state.focusNoise = null;
        const now = ctx.currentTime;
        volume.gain.cancelScheduledValues(now);
        volume.gain.setTargetAtTime(0, now, 0.012);
        source.stop(now + 0.06);
        return;
      }

      if (state.focusNoise || ctx.state !== "running") return;
      if (!state.focusNoiseBuffer) {
        const buffer = ctx.createBuffer(1, ctx.sampleRate * 4, ctx.sampleRate);
        const samples = buffer.getChannelData(0);
        for (let i = 0; i < samples.length; i += 1) samples[i] = Math.random() * 2 - 1;
        state.focusNoiseBuffer = buffer;
      }

      const source = ctx.createBufferSource();
      const filter = ctx.createBiquadFilter();
      const volume = ctx.createGain();
      source.buffer = state.focusNoiseBuffer;
      source.loop = true;
      filter.type = "lowpass";
      filter.frequency.value = 2600;
      filter.Q.value = 0;
      volume.gain.setValueAtTime(0, ctx.currentTime);
      applyFocusNoiseVolume(volume.gain);
      source.connect(filter);
      filter.connect(volume);
      volume.connect(ctx.destination);
      source.onended = () => {
        source.disconnect();
        filter.disconnect();
        volume.disconnect();
      };
      source.start();
      state.focusNoise = { source, volume };
    } catch (_err) {
      // Audio failures must not interrupt the timer.
    }
  }

  function updatePauseSound(nowMs = Date.now()) {
    if (!shouldPlayPauseSound()) {
      state.nextPauseSoundMs = null;
      return;
    }

    const ctx = state.audioCtx;
    if (ctx?.state !== "running" || (state.nextPauseSoundMs !== null && nowMs < state.nextPauseSoundMs)) return;
    state.nextPauseSoundMs = nowMs + PAUSE_SOUND_INTERVAL_MS;
    const level = timerSoundGain() * PAUSE_SOUND_GAIN_MULTIPLIER;
    if (!(level > 0)) return;

    try {
      const click = ctx.createOscillator();
      const envelope = ctx.createGain();
      const now = ctx.currentTime;
      click.type = "triangle";
      click.frequency.setValueAtTime(520, now);
      click.frequency.exponentialRampToValueAtTime(300, now + 0.045);
      envelope.gain.setValueAtTime(0, now);
      envelope.gain.linearRampToValueAtTime(level, now + 0.004);
      envelope.gain.exponentialRampToValueAtTime(0.0001, now + 0.07);
      click.connect(envelope);
      envelope.connect(ctx.destination);
      click.onended = () => {
        click.disconnect();
        envelope.disconnect();
      };
      click.start(now);
      click.stop(now + 0.08);
    } catch (_err) {
      // Audio failures must not interrupt the timer.
    }
  }

  function syncTimerSounds() {
    syncFocusNoise();
    updatePauseSound();
  }

  function playChime() {
    try {
      const ctx = state.audioCtx;
      if (!ctx) return;
      const now = ctx.currentTime;
      [523.25, 659.25, 783.99].forEach((freq, idx) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = "sine";
        osc.frequency.value = freq;
        gain.gain.setValueAtTime(0.001, now + idx * 0.11);
        gain.gain.exponentialRampToValueAtTime(0.14, now + idx * 0.11 + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.11 + 0.35);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now + idx * 0.11);
        osc.stop(now + idx * 0.11 + 0.38);
      });
    } catch (_err) {
      // Non-fatal
    }
  }

  function getCurrentTheme() {
    if (document.documentElement.dataset.theme === "dark") return "dark";
    if (document.documentElement.dataset.theme === "light") return "light";
    const saved = localStorage.getItem(THEME_PREF_KEY);
    if (saved === "dark" || saved === "light") return saved;
    return global.matchMedia && global.matchMedia("(prefers-color-scheme: dark)").matches
      ? "dark"
      : "light";
  }

  function applyTheme(theme) {
    const isDark = theme === "dark";
    document.documentElement.dataset.theme = isDark ? "dark" : "light";
    const meta = $("metaThemeColor");
    if (meta) meta.setAttribute("content", isDark ? "#0b1120" : "#4f46e5");
    const btn = $("btnTheme");
    if (btn) {
      btn.textContent = isDark ? "☀️ 라이트" : "🌙 다크";
      btn.title = isDark ? "라이트 모드로 전환" : "다크 모드로 전환";
    }
  }

  function toggleTheme() {
    const next = getCurrentTheme() === "dark" ? "light" : "dark";
    localStorage.setItem(THEME_PREF_KEY, next);
    applyTheme(next);
  }

  function buildPomoDialTicks() {
    const group = $("pomoDialTicks");
    if (!group || group.childElementCount > 0) return;
    const ns = "http://www.w3.org/2000/svg";
    for (let i = 0; i < 60; i += 1) {
      const isMajor = i % 5 === 0;
      const angle = ((i / 60) * 360 - 90) * (Math.PI / 180);
      const rOuter = 74;
      const rInner = isMajor ? 65 : 70;
      const line = document.createElementNS(ns, "line");
      line.setAttribute("x1", (DIAL_CX + rInner * Math.cos(angle)).toFixed(2));
      line.setAttribute("y1", (DIAL_CY + rInner * Math.sin(angle)).toFixed(2));
      line.setAttribute("x2", (DIAL_CX + rOuter * Math.cos(angle)).toFixed(2));
      line.setAttribute("y2", (DIAL_CY + rOuter * Math.sin(angle)).toFixed(2));
      line.setAttribute("class", isMajor ? "pomo-dial-tick major" : "pomo-dial-tick");
      group.appendChild(line);
    }
  }

  function describePieSector(cx, cy, r, fraction) {
    const frac = Math.max(0, Math.min(1, Number(fraction) || 0));
    if (frac <= 0.0005) return "";
    if (frac >= 0.9995) {
      return (
        `M ${cx} ${cy - r} ` +
        `A ${r} ${r} 0 1 1 ${cx} ${cy + r} ` +
        `A ${r} ${r} 0 1 1 ${cx} ${cy - r} Z`
      );
    }
    const endAngle = (-90 + frac * 360) * (Math.PI / 180);
    const x = cx + r * Math.cos(endAngle);
    const y = cy + r * Math.sin(endAngle);
    const largeArc = frac > 0.5 ? 1 : 0;
    return `M ${cx} ${cy} L ${cx} ${cy - r} A ${r} ${r} 0 ${largeArc} 1 ${x.toFixed(2)} ${y.toFixed(2)} Z`;
  }

  function updatePomoDial(fraction, accentColor, subText, showPie = true) {
    const frac = Math.max(0, Math.min(1, Number(fraction) || 0));
    const arc = $("pomoDialArc");
    const pie = $("pomoDialPie");
    const knob = $("pomoDialKnob");
    const sub = $("timerDialSub");
    const color = accentColor || "#4f46e5";

    if (arc) {
      const len = frac * DIAL_CIRC;
      arc.setAttribute("stroke-dasharray", `${len.toFixed(2)} ${DIAL_CIRC.toFixed(2)}`);
      arc.style.stroke = color;
    }
    if (pie) {
      pie.setAttribute("d", showPie ? describePieSector(DIAL_CX, DIAL_CY, DIAL_R - 5, frac) : "");
      pie.style.fill = color;
      pie.style.fillOpacity = "0.14";
    }
    if (knob) {
      const angle = (-90 + frac * 360) * (Math.PI / 180);
      knob.setAttribute("cx", (DIAL_CX + DIAL_R * Math.cos(angle)).toFixed(2));
      knob.setAttribute("cy", (DIAL_CY + DIAL_R * Math.sin(angle)).toFixed(2));
      knob.style.fill = color;
    }
    if (sub) {
      sub.textContent = subText || "";
    }
  }

  function updateWakeLockButton() {
    const btn = $("btnWakeLock");
    if (!btn) return;
    if (!state.wakeLockSupported) {
      btn.disabled = true;
      btn.className = "btn soft btn-sm";
      btn.textContent = "🌙 미지원";
      btn.title = "이 브라우저는 화면 켜둠 유지(Wake Lock API)를 지원하지 않습니다";
      return;
    }
    if (state.wakeLockSentinel) {
      btn.className = "btn btn-sm wake-on";
      btn.textContent = "☀️ 화면 켜둠 ON";
      btn.title = "화면 자동 꺼짐이 해제된 상태입니다 (클릭하여 끄기)";
    } else if (state.wakeLockDesired) {
      btn.className = "btn soft btn-sm";
      btn.textContent = "☀️ 화면 켜둠 대기";
      btn.title = "화면을 한 번 터치하면 화면 켜둠이 다시 활성화됩니다";
    } else {
      btn.className = "btn soft btn-sm";
      btn.textContent = "🌙 화면 켜둠";
      btn.title = "웹앱 실행 중 화면이 자동으로 꺼지지 않게 유지합니다";
    }
  }

  async function requestWakeLock() {
    if (!state.wakeLockSupported || state.wakeLockSentinel) {
      updateWakeLockButton();
      return;
    }
    try {
      const sentinel = await global.navigator.wakeLock.request("screen");
      state.wakeLockSentinel = sentinel;
      sentinel.addEventListener("release", () => {
        if (state.wakeLockSentinel === sentinel) {
          state.wakeLockSentinel = null;
        }
        updateWakeLockButton();
      });
    } catch (_err) {
      state.wakeLockSentinel = null;
    }
    updateWakeLockButton();
  }

  async function releaseWakeLock() {
    if (state.wakeLockSentinel) {
      const s = state.wakeLockSentinel;
      state.wakeLockSentinel = null;
      try {
        await s.release();
      } catch (_err) {
        // Ignore release error
      }
    }
    updateWakeLockButton();
  }

  async function toggleWakeLock() {
    if (!state.wakeLockSupported) return;
    state.wakeLockDesired = !state.wakeLockDesired;
    localStorage.setItem(WAKE_PREF_KEY, state.wakeLockDesired ? "1" : "0");
    if (state.wakeLockDesired) {
      await requestWakeLock();
    } else {
      await releaseWakeLock();
    }
  }

  function setSyncStatus(mode, text) {
    const pill = $("syncPill");
    pill.className = "sync-pill";
    if (mode === "syncing") pill.classList.add("syncing");
    else if (mode === "error") pill.classList.add("error");
    pill.textContent = text;
  }

  async function withSync(label, fn) {
    setSyncStatus("syncing", `☁️ ${label}...`);
    try {
      const res = await fn();
      setSyncStatus("ok", store.isGitHubMode() ? "✅ GitHub 동기화" : "✅ 로컬 저장");
      return res;
    } catch (err) {
      setSyncStatus("error", `⚠️ ${err.message || "오류"}`);
      throw err;
    }
  }

  function currentElapsedSec(nowMs = Date.now()) {
    let elapsed = Number(state.timer.accumulatedSec || 0);
    if (state.timer.active && !state.timer.paused && state.timer.startedAtTs) {
      elapsed += Math.max(0, nowMs / 1000 - Number(state.timer.startedAtTs));
    }
    return elapsed;
  }

  function safeIntInput(id, fallback, minVal = 1) {
    const val = parseInt($(id).value, 10);
    return Number.isFinite(val) && val >= minVal ? val : fallback;
  }

  function liveStatePayload() {
    const t = state.timer;
    const activeCat = t.mode === "pomodoro" && t.phase === "break" ? "break" : t.category;
    return {
      active: t.active,
      paused: t.paused,
      category: activeCat,
      mode: t.mode,
      phase: t.phase,
      note: t.note,
      started_at_ts: t.startedAtTs,
      paused_at_ms: t.pausedAtMs,
      accumulated_sec: Number(t.accumulatedSec.toFixed(2)),
      target_sec: t.targetSec,
      session_start_ms: t.sessionStartMs,
    };
  }

  function restoreTimerFromLiveState(live) {
    if (!live) return;
    state.timer.active = Boolean(live.active);
    state.timer.paused = Boolean(live.paused);
    state.timer.mode = state.timer.active && live.mode !== "stopwatch" ? "pomodoro" : "stopwatch";
    state.timer.phase = state.timer.mode === "pomodoro" && live.phase === "break" ? "break" : "focus";
    state.timer.category = cfg.CATEGORY_MAP[live.category]?.id ?? state.timer.category;
    state.timer.note = live.note || "";
    state.timer.startedAtTs = live.started_at_ts || null;
    state.timer.pausedAtMs = state.timer.paused && Number.isFinite(live.paused_at_ms) ? live.paused_at_ms : null;
    state.timer.accumulatedSec = Number(live.accumulated_sec || 0);
    state.timer.targetSec = state.timer.mode === "pomodoro"
      ? Number(live.target_sec) || safeIntInput("focusMinInput", cfg.DEFAULT_POMODORO_FOCUS_MIN) * 60
      : 0;
    state.timer.sessionStartMs = live.session_start_ms || null;

    $("noteInput").value = state.timer.note;
    syncTimerModeControls();
  }

  function syncTimerModeControls() {
    document.querySelectorAll("[data-timer-mode]").forEach((btn) => {
      btn.classList.toggle("active", btn.getAttribute("data-timer-mode") === state.timer.mode);
    });
    $("pomoInputs").classList.toggle("hidden", state.timer.mode !== "pomodoro");
  }

  function buildCategoryButtons() {
    const grid = $("catGrid");
    grid.innerHTML = cfg.CATEGORIES.map(
      (cat) =>
        `<button type="button" class="cat-btn" data-cat-id="${S.escHtml(cat.id)}">${S.escHtml(cat.emoji)} ${S.escHtml(cat.label)}</button>`
    ).join("");
  }

  function refreshCategoryButtons() {
    document.querySelectorAll("[data-cat-id]").forEach((btn) => {
      const cid = btn.getAttribute("data-cat-id");
      const cat = cfg.CATEGORY_MAP[cid];
      const active = cid === state.timer.category;
      btn.classList.toggle("active", active);
      btn.style.background = active && cat ? cat.color : "";
    });
  }

  function updateTimerDisplay() {
    const t = state.timer;
    const isPaused = t.active && t.paused;
    const cat = cfg.CATEGORY_MAP[t.category] || cfg.CATEGORIES[0];
    const elapsed = currentElapsedSec();
    const ts = state.stats ? state.stats.today_stats : null;
    const isWorkingIdle = Boolean(ts && ts.clock_in && !ts.clock_out);
    $("timerCard").classList.toggle("is-paused", isPaused);

    const isBreak = t.mode === "pomodoro" && t.phase === "break";
    const dialColor = isBreak ? "#10b981" : cat.color;
    const dialWrap = $("pomoDialWrap");
    if (dialWrap) {
      dialWrap.classList.toggle("stopwatch-mode", t.mode !== "pomodoro");
    }

    if (t.mode === "pomodoro") {
      const remain = t.active ? Math.max(0, t.targetSec - elapsed) : t.targetSec;
      $("timerClock").textContent = S.formatClock(remain, remain >= 3600);
      const frac = t.targetSec > 0 ? remain / t.targetSec : 1;
      const subText = t.active
        ? `${Math.min(100, Math.max(0, Math.round((1 - frac) * 100)))}% 완료`
        : `${Math.max(1, Math.round(t.targetSec / 60))}분 ${isBreak ? "휴식" : "집중"}`;
      updatePomoDial(frac, dialColor, subText, true);
    } else {
      $("timerClock").textContent = S.formatClock(elapsed, true);
    }

    const startBtn = $("btnStartPause");
    const phaseLbl = $("timerPhaseLabel");
    const nextPhase = $("timerNextPhase");
    const showAutoRest = !t.active && !state.statusOverride && !isBreak && isWorkingIdle;
    $("timerAutoRestClock").classList.toggle("hidden", !showAutoRest);
    nextPhase.classList.toggle("hidden", !showAutoRest);

    if (t.active) {
      if (isPaused) {
        startBtn.textContent = "▶ 재개";
        startBtn.className = "btn pause-resume";
        phaseLbl.textContent = `⏸ 일시정지 중 · ${cat.emoji} ${cat.label}`;
        phaseLbl.style.color = "";
      } else {
        startBtn.textContent = "⏸ 일시정지";
        startBtn.className = "btn soft";
        if (t.mode === "pomodoro" && t.phase === "break") {
          phaseLbl.textContent = "휴식 중 · ☕ 휴식";
          phaseLbl.style.color = "#10b981";
        } else if (t.mode === "pomodoro") {
          phaseLbl.textContent = `🍅 뽀모도로 · ${cat.emoji} ${cat.label}`;
          phaseLbl.style.color = cat.color;
        } else {
          phaseLbl.textContent = `⏱️ 기록 중 · ${cat.emoji} ${cat.label}`;
          phaseLbl.style.color = cat.color;
        }
      }
    } else {
      startBtn.textContent = "▶ 시작";
      startBtn.className = "btn primary";
      if (state.statusOverride) {
        phaseLbl.textContent = state.statusOverride;
        phaseLbl.style.color = "#10b981";
      } else if (t.mode === "pomodoro" && t.phase === "break") {
        phaseLbl.textContent = "대기 중 · ☕ 휴식 준비";
        phaseLbl.style.color = "#10b981";
      } else if (isWorkingIdle) {
        phaseLbl.textContent = "자동 ☕ 휴식 중";
        nextPhase.textContent = `다음: ${cat.emoji} ${cat.label}`;
        phaseLbl.style.color = "#10b981";
      } else {
        phaseLbl.textContent = `대기 중 · ${cat.emoji} ${cat.label}`;
        phaseLbl.style.color = "#4f46e5";
      }
    }
  }

  function updateSessionMetrics() {
    const { active, paused, category, mode, phase, sessionStartMs, pausedAtMs } = state.timer;
    const showFocusRate = active && Boolean(cfg.CATEGORY_MAP[category]?.is_focus) &&
      !(mode === "pomodoro" && phase === "break");
    const visible = active && (paused || showFocusRate);
    $("timerPauseElapsed").classList.toggle("hidden", !visible);
    $("timerFocusMetric").classList.toggle("hidden", !showFocusRate);

    const clock = $("timerPauseClock");
    if (!visible) {
      clock.classList.remove("elapsed-warning");
      return;
    }

    const nowMs = Date.now();
    const activeMs = Math.round(currentElapsedSec(nowMs) * 1000);
    const totalMs = Number.isFinite(sessionStartMs) ? nowMs - sessionStartMs : null;
    let pauseSec = null;
    if (totalMs !== null) {
      pauseSec = Math.max(0, totalMs - activeMs) / 1000;
    } else if (paused && Number.isFinite(pausedAtMs)) {
      pauseSec = Math.max(0, nowMs - pausedAtMs) / 1000;
    }

    clock.textContent = pauseSec === null ? "—" : S.formatClock(pauseSec, true);
    clock.classList.toggle("elapsed-warning", paused && pauseSec !== null && pauseSec >= REST_ALERT_SECONDS);
    if (showFocusRate) $("timerFocusRate").textContent = S.formatFocusRate(activeMs, totalMs);
  }

  function updateLiveBanner() {
    if (!state.stats) return;
    const t = state.timer;
    const isPaused = t.active && t.paused;
    const ts = state.stats.today_stats;
    const banner = $("liveBanner");
    const emojiEl = $("liveEmoji");
    const badgeEl = $("liveBadge");
    const catLbl = $("liveCategoryLabel");
    const noteEl = $("liveNote");
    const clockEl = $("liveClock");
    const trackerRestClock = $("timerAutoRestClock");
    const progWrap = $("liveProgressWrap");
    const progBar = $("liveProgressBar");
    const isAutoRest = !t.active && ts.clock_in && !ts.clock_out;
    const idleElapsed = isAutoRest && ts.idle_since_ts ? Date.now() / 1000 - ts.idle_since_ts : 0;
    const warn = idleElapsed >= REST_ALERT_SECONDS;
    banner.classList.toggle("is-paused", isPaused);
    $("btnDashboardResume").classList.toggle("hidden", !isPaused);
    clockEl.classList.toggle("elapsed-warning", warn);
    trackerRestClock.classList.toggle("elapsed-warning", warn);

    if (!t.active) {
      progWrap.classList.add("hidden");
      if (isAutoRest) {
        banner.style.borderLeftColor = "#10b981";
        emojiEl.textContent = "☕";
        emojiEl.style.background = "#10b98118";
        badgeEl.className = "live-badge running";
        badgeEl.textContent = "자동 휴식 중";
        catLbl.textContent = "☕ 휴식 (출근 후 미기록 자동 반영)";
        noteEl.textContent = `오늘 휴식 합계 ${S.formatDuration(ts.categories.break || 0)}`;
        const idleClock = S.formatClock(idleElapsed, true);
        clockEl.textContent = idleClock;
        trackerRestClock.textContent = `(${idleClock})`;
      } else if (ts.clock_out) {
        banner.style.borderLeftColor = "var(--border-strong)";
        emojiEl.textContent = "🏠";
        emojiEl.style.background = "var(--surface-2)";
        badgeEl.className = "live-badge";
        badgeEl.textContent = "퇴근 완료";
        catLbl.textContent = `퇴근 시각 ${ts.clock_out}`;
        noteEl.textContent = "오늘 근무를 마쳤습니다";
        clockEl.textContent = "00:00";
      } else {
        banner.style.borderLeftColor = "var(--border-strong)";
        emojiEl.textContent = "⏸️";
        emojiEl.style.background = "var(--surface-2)";
        badgeEl.className = "live-badge";
        badgeEl.textContent = "대기 중";
        catLbl.textContent = "트래커에서 출근 또는 활동을 시작하세요";
        noteEl.textContent = "진행 중인 타이머 없음";
        clockEl.textContent = "00:00";
      }
      return;
    }

    const cat = cfg.CATEGORY_MAP[t.category] || cfg.CATEGORIES[0];
    const isBreak = t.mode === "pomodoro" && t.phase === "break";
    const accent = isBreak ? "#10b981" : cat.color;
    if (isPaused) {
      banner.style.borderLeftColor = "var(--amber)";
      emojiEl.textContent = "⏸️";
      emojiEl.style.background = "var(--pause-tint)";
      badgeEl.className = "live-badge paused";
      badgeEl.textContent = "일시정지 중";
    } else {
      banner.style.borderLeftColor = accent;
      emojiEl.textContent = isBreak ? "☕" : cat.emoji;
      emojiEl.style.background = `${accent}18`;
      badgeEl.className = "live-badge running";
      badgeEl.textContent = t.mode === "pomodoro" ? (isBreak ? "🍅 휴식 중" : "🍅 뽀모도로 진행 중") : "⏱️ 스톱워치 진행 중";
    }

    catLbl.textContent = isBreak ? "휴식 페이즈" : `${cat.emoji} ${cat.label}`;
    noteEl.textContent = t.note || (isPaused ? "" : isBreak ? "잠깐 눈과 어깨를 풀어주세요" : `${cat.label} 기록 중`);

    const elapsed = currentElapsedSec();
    if (t.mode === "pomodoro" && t.targetSec > 0) {
      const remain = Math.max(0, t.targetSec - elapsed);
      clockEl.textContent = S.formatClock(remain, remain >= 3600);
      const pct = Math.min(100, Math.max(0, (elapsed / t.targetSec) * 100));
      progWrap.classList.remove("hidden");
      progBar.style.width = `${pct.toFixed(1)}%`;
      progBar.style.background = accent;
    } else {
      clockEl.textContent = S.formatClock(elapsed, true);
      progWrap.classList.add("hidden");
    }
  }

  async function loadSchedulePreviousWeek(request, forceRemote = false) {
    const [sunday] = S.getWeekDates(request.weekId);
    const previous = new Date(`${sunday}T12:00:00`);
    previous.setDate(previous.getDate() - 1);
    const weekId = S.getWeekId(previous);
    if (!state.weeks.includes(weekId)) {
      request.loading = false;
      return;
    }
    try {
      request.previousWeek = await store.loadWeek(weekId, forceRemote);
    } catch {
      request.failed = true;
    }
    request.loading = false;
    if (request === state.schedulePrevious && state.weekData?.week_id === request.weekId && state.activityView === "schedule") {
      renderActivityChart();
    }
  }

  function renderActivityBars() {
    const plot = $("barsBox");
    const { clientWidth, clientHeight } = plot;
    if (!state.stats || !clientWidth || !clientHeight) return;

    const width = Math.max(320, clientWidth);
    const height = Math.round(clientHeight * (width / clientWidth));
    plot.innerHTML = S.renderSvgDailyBars(state.stats.daily, cfg.CATEGORIES, { width, height });
  }

  function renderAttendanceMarkers(row) {
    const events = [
      { time: row.clockInMs, label: "출근", arrow: "▶", kind: "arrival" },
      { time: row.clockOutMs, label: "퇴근", arrow: "◀", kind: "departure" },
    ].filter(({ time }) => time !== null).map((event) => {
      const date = new Date(event.time);
      const dayLabel = S.formatLocalDate(date) === row.date ? "" : "다음 날 ";
      const detail = `${event.label} ${dayLabel}${S.formatLocalHHMM(date)}`;
      const position = (event.time - row.startMs) / (row.endMs - row.startMs) * 100;
      return { ...event, detail, position: Math.max(0, Math.min(100, position)) };
    });
    const day = row.date.slice(5);
    const title = `${day} · ${events.map(({ detail }) => detail).join(" · ")}`;
    if (events.length === 2 && events[0].position === events[1].position &&
        (events[0].position === 0 || events[0].position === 100)) {
      events[0] = { ...events[0], detail: events.map(({ detail }) => detail).join(" · "), arrow: "▶◀" };
      events.pop();
    }
    return events.map(({ position, kind, detail, arrow }) =>
      `<button type="button" class="schedule-attendance ${kind}" style="--marker-at:${position.toFixed(4)}%" aria-label="${S.escHtml(`${day} · ${detail}`)}" title="${S.escHtml(title)}"><span aria-hidden="true">${arrow}</span></button>`
    ).join("");
  }

  function renderActivityChart(now = new Date(), live = liveStatePayload()) {
    const isSchedule = state.activityView === "schedule";
    $("barsBox").classList.toggle("hidden", isSchedule);
    $("activitySchedule").classList.toggle("hidden", !isSchedule);
    $("weekTotalText").textContent = `주간 합산 ${S.formatDuration(state.stats.weekly.total_sec)}`;
    if (!isSchedule) {
      renderActivityBars();
      return;
    }

    const weekId = state.weekData.week_id;
    if (state.schedulePrevious?.weekId !== weekId) {
      state.schedulePrevious = { weekId, loading: true };
      loadSchedulePreviousWeek(state.schedulePrevious);
    }
    const { previousWeek, loading, failed } = state.schedulePrevious;
    $("scheduleStatus").textContent = loading ? "이전 주차 기록을 불러오는 중…" :
      failed ? "이전 주차 기록을 불러오지 못했어요." : "";

    const weeks = previousWeek ? [state.weekData, previousWeek] : [state.weekData];
    const rows = S.buildWeeklySchedule(weekId, weeks, now, live);
    $("scheduleDays").innerHTML = rows.map((row) => {
      const formatTime = (ms) => ms === row.endMs ? "24:00" : S.formatLocalHHMM(new Date(ms));
      const span = row.endMs - row.startMs;
      const segments = row.items.map((item) => {
        const left = ((item.from - row.startMs) / span) * 100;
        const width = ((item.to - item.from) / span) * 100;
        const label = item.autoRest ? "☕ 자동 휴식" : `${item.category.emoji} ${item.category.label}`;
        const shownDuration = item.autoRest ? (item.to - item.from) / 1000 : item.duration;
        const durationLabel = !item.autoRest && (item.start < item.from || item.end > item.to) ? "전체 기록 " : "";
        const start = formatTime(item.from);
        const end = formatTime(item.to);
        const time = start === end ? start : `${start}–${end}`;
        const details = `${row.date.slice(5)} · ${time} · ${label} · ${durationLabel}${S.formatDuration(shownDuration)}` +
          (item.note ? `\n${item.note}` : "");
        return `<button type="button" class="schedule-segment${item.autoRest ? " auto-rest" : ""}" style="--start:${left.toFixed(4)}%;--length:${width.toFixed(4)}%;--lane:${item.lane};--category:${S.escHtml(item.category.color)}" aria-label="${S.escHtml(details)}" title="${S.escHtml(details)}"></button>`;
      }).join("");
      return `<div class="schedule-day"><strong>${S.escHtml(row.weekday)}</strong> ${S.escHtml(row.date.slice(5))}</div>
        <div class="schedule-track" style="--lanes:${row.lanes}">${segments}${renderAttendanceMarkers(row)}</div>`;
    }).join("");
  }

  function renderAll() {
    if (!state.weekData) return;
    const showPausedTitle = state.timer.active && state.timer.paused && !$("appShell").classList.contains("hidden");
    document.title = showPausedTitle ? `⏸ 일시정지 중 · ${PAGE_TITLE}` : PAGE_TITLE;
    const nowDt = new Date();
    const todayStr = S.formatLocalDate(nowDt);
    const live = liveStatePayload();
    const stats = S.computeStats(state.weekData, todayStr, nowDt, live);
    state.stats = stats;
    state.lastSummaryRefreshMs = nowDt.getTime();

    const ts = stats.today_stats;
    const w = stats.weekly;

    // Tracker side
    $("btnEditClockIn").textContent = ts.clock_in || "--:--";
    $("btnEditClockOut").textContent = ts.clock_out || "--:--";
    $("deskReadout").textContent = ts.desk_sec > 0 ? `재실 ${S.formatDuration(ts.desk_sec)}` : "재실 0m";

    const tc = ts.categories;
    const todaySummary = ["focus", "meal", "distraction", "break"]
      .filter((category) => tc[category] > 0)
      .map((category) => `${cfg.CATEGORY_MAP[category].emoji} ${S.formatDuration(tc[category])}`);
    $("todaySummaryCard").classList.toggle("hidden", todaySummary.length === 0);
    $("todaySummaryStrip").textContent = todaySummary.length ? `오늘: ${todaySummary.join(" · ")}` : "";

    // Memos (tracker panel)
    const memos = [...(state.weekData.memos || [])].reverse();
    $("memoCount").textContent = `${stats.memos.open} 미완료 / ${stats.memos.total} 전체`;
    if (memos.length === 0) {
      $("memoList").innerHTML = `<li class="empty">수집된 딴생각 메모가 없습니다.</li>`;
    } else {
      $("memoList").innerHTML = memos
        .map((m) => {
          const c = cfg.CATEGORY_MAP[m.category];
          const catBadge = c
            ? `<span class="badge category-badge" style="background:${S.escHtml(c.color)}20">${S.escHtml(c.emoji)} ${S.escHtml(c.label)}</span>`
            : "";
          return `<li class="memo-item ${m.done ? "done" : ""}">
            <button type="button" class="memo-toggle" data-memo-toggle="${S.escHtml(m.id)}">
              <span class="memo-box">${m.done ? "✓" : ""}</span>
              <span class="memo-time">${S.escHtml((m.date || "").slice(5))} ${S.escHtml(m.time || "")}</span>
              ${catBadge}
              <span class="memo-text">${S.escHtml(m.text)}</span>
            </button>
            <button type="button" class="icon-del" data-memo-del="${S.escHtml(m.id)}" title="삭제">✕</button>
          </li>`;
        })
        .join("");
    }

    // Dashboard KPIs
    $("kpiAttendance").textContent = `${ts.clock_in || "--:--"} / ${ts.clock_out || "--:--"}`;
    $("kpiDesk").textContent =
      ts.desk_sec > 0
        ? ts.clock_out
          ? `재실 ${S.formatDuration(ts.desk_sec)}`
          : `재실 ${S.formatDuration(ts.desk_sec)} (근무 중)`
        : ts.clock_in
          ? "근무 중"
          : "출퇴근 미기록";

    $("kpiTodayFocus").textContent = S.formatDuration(tc.focus || 0);
    $("kpiWeekFocus").textContent = `주간 합계 ${S.formatDuration(w.categories.focus || 0)} (${w.focus_ratio}%)`;

    $("kpiTodayBreak").textContent = S.formatDuration(tc.break || 0);
    $("kpiWeekBreak").textContent = `주간 합계 ${S.formatDuration(w.categories.break || 0)}`;

    $("kpiTodayMeal").textContent = S.formatDuration(tc.meal || 0);
    $("kpiWeekMeal").textContent = `주간 합계 ${S.formatDuration(w.categories.meal || 0)}`;

    $("kpiTodayDistract").textContent = S.formatDuration(tc.distraction || 0);
    $("kpiWeekDistract").textContent = `주간 합계 ${S.formatDuration(w.categories.distraction || 0)}`;

    $("kpiTodayExercise").textContent = S.formatDuration(tc.other || 0);
    $("kpiWeekExercise").textContent = `주간 합계 ${S.formatDuration(w.categories.other || 0)}`;

    // Donut
    let donutTotals = tc;
    let donutLabel = "오늘 총합";
    if (state.donutScope === "all") {
      donutTotals = w.categories;
      donutLabel = "주간 합산";
    }
    const donutTotalSec = Object.values(donutTotals).reduce((a, b) => a + b, 0);
    $("donutBox").innerHTML = S.renderSvgDonut(donutTotals, cfg.CATEGORIES, donutLabel);
    $("legendBox").innerHTML = cfg.CATEGORIES.map((cat) => {
      const val = donutTotals[cat.id] || 0;
      const pct = donutTotalSec > 0 ? ((val / donutTotalSec) * 100).toFixed(1) : "0.0";
      return `<div class="legend-row">
        <span class="dot" style="background:${S.escHtml(cat.color)}"></span>
        <span class="legend-name">${S.escHtml(cat.emoji)} ${S.escHtml(cat.label)}</span>
        <span class="legend-val">${S.formatDuration(val)} (${pct}%)</span>
      </div>`;
    }).join("");

    renderActivityChart(nowDt, live);

    // Daily table
    $("dailyTbody").innerHTML =
      stats.daily
        .map((d) => {
          const cls = d.date === todayStr ? ' class="today-row"' : "";
          const dc = d.categories;
          return `<tr${cls}>
            <td>${S.escHtml(d.date)} (${S.escHtml(d.weekday)})</td>
            <td>${S.escHtml(d.clock_in || "-")}</td>
            <td>${S.escHtml(d.clock_out || "-")}</td>
            <td>${d.desk_sec ? S.formatDuration(d.desk_sec) : "-"}</td>
            <td><strong>${S.formatDuration(dc.focus || 0)}</strong></td>
            <td>${S.formatDuration(dc.meal || 0)}</td>
            <td>${S.formatDuration(dc.distraction || 0)}</td>
            <td>${S.formatDuration(dc.break || 0)}</td>
            <td>${S.formatDuration(dc.other || 0)}</td>
          </tr>`;
        })
        .join("");

    // Timeline table
    const entries = [...(state.weekData.entries || [])].sort((a, b) =>
      (b.start || "").localeCompare(a.start || "")
    );
    $("entryCount").textContent = `${entries.length}건`;
    if (entries.length === 0) {
      $("entryTbody").innerHTML = `<tr><td colspan="7" class="empty">아직 기록된 활동이 없습니다.</td></tr>`;
    } else {
      $("entryTbody").innerHTML = entries
        .map((e) => {
          const c = cfg.CATEGORY_MAP[e.category] || cfg.CATEGORY_MAP.misc;
          const timing = S.formatTimelineTiming(e);
          return `<tr>
            <td>${S.escHtml(e.date)}</td>
            <td>${S.escHtml(timing.start)}</td>
            <td>${S.escHtml(timing.end)}</td>
            <td><span class="badge category-badge" style="background:${S.escHtml(c.color)}20">${S.escHtml(c.emoji)} ${S.escHtml(c.label)}</span></td>
            <td>${timing.recorded}</td>
            <td class="entry-note">${S.escHtml(e.note || "-")}</td>
            <td>
              <button type="button" class="btn soft btn-sm" data-entry-edit="${S.escHtml(e.id)}">수정</button>
              <button type="button" class="icon-del" data-entry-del="${S.escHtml(e.id)}" title="삭제">✕</button>
            </td>
          </tr>`;
        })
        .join("");
    }

    refreshCategoryButtons();
    updateTimerDisplay();
    updateSessionMetrics();
    updateLiveBanner();
    syncTimerSounds();
  }

  async function commitCurrentEntry(elapsedSec, pomodoro) {
    const endDt = new Date();
    const startMs = state.timer.sessionStartMs ?? endDt.getTime() - elapsedSec * 1000;

    const catToSave =
      state.timer.mode === "pomodoro" && state.timer.phase === "break"
        ? "break"
        : state.timer.category;

    const { weekData } = await withSync("활동 저장", () =>
      store.addEntry(catToSave, new Date(startMs), endDt, state.timer.note, pomodoro, elapsedSec)
    );
    if (weekData.week_id === state.selectedWeek) {
      state.weekData = weekData;
    } else {
      await refreshWeeksAndLoad(weekData.week_id);
    }
    renderAll();
  }

  async function resetTimerToIdle(statusOverride = null) {
    const t = state.timer;
    t.active = false;
    t.paused = false;
    t.accumulatedSec = 0;
    t.startedAtTs = null;
    t.pausedAtMs = null;
    t.sessionStartMs = null;
    t.mode = "stopwatch";
    t.phase = "focus";
    t.targetSec = 0;
    state.statusOverride = statusOverride;
    renderAll();
    await store.saveLiveState(liveStatePayload(), true).catch(() => {});
  }

  async function completePomodoroPhase() {
    playChime();
    const t = state.timer;
    const elapsed = Math.max(t.targetSec, currentElapsedSec());
    const isBreak = t.phase === "break";
    const completedFocus = !isBreak && Boolean(cfg.CATEGORY_MAP[t.category]?.is_focus);
    await commitCurrentEntry(elapsed, completedFocus);
    await resetTimerToIdle(isBreak ? "☕ 휴식 완료" : "집중 타이머 완료");
  }

  async function startOrPause() {
    unlockAudio();
    state.statusOverride = null;
    const t = state.timer;
    const nowMs = Date.now();
    if (!t.active) {
      t.active = true;
      t.paused = false;
      t.accumulatedSec = 0;
      t.sessionStartMs = nowMs;
      t.startedAtTs = nowMs / 1000;
      t.pausedAtMs = null;
      if (t.mode === "pomodoro") {
        t.targetSec =
          t.phase === "break"
            ? safeIntInput("breakMinInput", cfg.DEFAULT_POMODORO_BREAK_MIN) * 60
            : safeIntInput("focusMinInput", cfg.DEFAULT_POMODORO_FOCUS_MIN) * 60;
      } else {
        t.targetSec = 0;
      }
    } else if (!t.paused) {
      t.accumulatedSec = currentElapsedSec(nowMs);
      t.startedAtTs = null;
      t.pausedAtMs = nowMs;
      t.paused = true;
    } else {
      t.startedAtTs = nowMs / 1000;
      t.pausedAtMs = null;
      t.paused = false;
    }
    renderAll();
    store.saveLiveState(liveStatePayload(), true).catch(() => {});
  }

  async function stopAndSave() {
    if (!state.timer.active) return;
    const elapsed = currentElapsedSec();
    if (elapsed >= cfg.MIN_SESSION_SECONDS) {
      const savedNote = state.timer.note;
      await commitCurrentEntry(elapsed, false);
      if (state.timer.note === savedNote) {
        state.timer.note = "";
        $("noteInput").value = "";
      }
    }
    await resetTimerToIdle(null);
  }

  async function cancelTimer() {
    await resetTimerToIdle(null);
  }

  async function finishTimer(finish) {
    if (!state.timer.active || state.finishingTimer) return;
    state.finishingTimer = true;
    syncTimerSounds();
    try {
      await finish();
    } finally {
      state.finishingTimer = false;
      syncTimerSounds();
    }
  }

  async function selectCategory(catId) {
    if (catId === state.timer.category && !(state.timer.active && state.timer.phase === "break")) {
      return;
    }
    state.statusOverride = null;
    const t = state.timer;
    if (t.active) {
      const elapsed = currentElapsedSec();
      if (elapsed >= cfg.MIN_SESSION_SECONDS) {
        await commitCurrentEntry(elapsed, false);
      }
      t.category = catId;
      t.phase = "focus";
      t.accumulatedSec = 0;
      t.sessionStartMs = Date.now();
      t.startedAtTs = t.paused ? null : Date.now() / 1000;
      t.targetSec =
        t.mode === "pomodoro"
          ? safeIntInput("focusMinInput", cfg.DEFAULT_POMODORO_FOCUS_MIN) * 60
          : 0;
    } else {
      t.category = catId;
      t.phase = "focus";
      if (t.mode === "pomodoro") {
        t.targetSec = safeIntInput("focusMinInput", cfg.DEFAULT_POMODORO_FOCUS_MIN) * 60;
      }
    }
    renderAll();
    if (t.active) {
      store.saveLiveState(liveStatePayload(), true).catch(() => {});
    }
  }

  function openAttModal(field) {
    state.editingAttField = field;
    const ts = state.stats ? state.stats.today_stats : {};
    const curVal = field === "clock_in" ? ts.clock_in : ts.clock_out;
    $("attModalTitle").textContent = field === "clock_in" ? "출근 시각 수정" : "퇴근 시각 수정";
    $("attModalInput").value = curVal || S.formatLocalHHMM(new Date());
    $("attModalError").textContent = "";
    $("attModal").classList.remove("hidden");
    setTimeout(() => {
      $("attModalInput").focus();
      $("attModalInput").select();
    }, 30);
  }

  function closeAttModal() {
    $("attModal").classList.add("hidden");
    state.editingAttField = null;
  }

  function openEntryEditor(entryId) {
    const entry = state.weekData.entries.find((item) => item.id === entryId);
    if (!entry) return;

    const startDate = (entry.start || "").slice(0, 10) || entry.date;
    $("entryStartDate").textContent = startDate;
    $("entryStart").value = (entry.start || "").slice(11, 19);
    $("entryEnd").value = (entry.end || "").slice(11, 19);
    $("entryEndDate").min = startDate;
    $("entryEndDate").value = (entry.end || "").slice(0, 10) || startDate;
    $("entryCategory").value = cfg.CATEGORY_MAP[entry.category]?.id ?? "misc";
    $("entryNote").value = entry.note || "";
    $("entryError").textContent = "";
    state.editingEntry = {
      entryId,
      weekId: state.weekData.week_id,
      startDate,
      original: Object.fromEntries(new FormData($("entryForm"))),
    };
    $("entryDialog").showModal();
  }

  async function saveEntryEdit(event) {
    event.preventDefault();
    const save = $("entrySave");
    if (!state.editingEntry || save.disabled) return;

    const { entryId, weekId, startDate, original } = state.editingEntry;
    const values = Object.fromEntries(new FormData(event.currentTarget));
    const changes = {};
    if (values.start !== original.start) changes.start = `${startDate}T${values.start.padEnd(8, ":00")}`;
    if (values.end !== original.end || values.endDate !== original.endDate) {
      changes.end = `${values.endDate}T${values.end.padEnd(8, ":00")}`;
    }
    if (values.category !== original.category) changes.category = values.category;
    if (values.note !== original.note) changes.note = values.note;

    if (!Object.keys(changes).length) {
      $("entryDialog").close();
      return;
    }

    save.disabled = true;
    $("entryCancel").disabled = true;
    $("entryError").textContent = "";
    try {
      const week = await withSync("기록 수정", () => store.updateEntry(weekId, entryId, changes));
      $("entryDialog").close();
      if (weekId === state.selectedWeek) {
        state.weekData = week;
        renderAll();
        $("entryTbody").querySelector(`[data-entry-edit="${CSS.escape(entryId)}"]`)?.focus();
      }
    } catch (err) {
      $("entryError").textContent = err.message;
    } finally {
      save.disabled = false;
      $("entryCancel").disabled = false;
    }
  }

  function triggerDownload(filename, content, mimeType) {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  async function refreshWeeksAndLoad(weekIdOverride = null, forceRemote = false) {
    await withSync("불러오는 중", async () => {
      state.weeks = await store.listWeeks();
      const target = weekIdOverride || (state.weeks.includes(state.selectedWeek) ? state.selectedWeek : state.weeks[0]);
      state.selectedWeek = target;

      const sel = $("weekSelect");
      sel.replaceChildren(...state.weeks.map((weekId) => {
        const dates = S.getWeekDates(weekId);
        return new Option(`${weekId} · ${dates[0].slice(5)} ~ ${dates[6].slice(5)}`, weekId);
      }));
      sel.value = target;

      state.weekData = await store.loadWeek(target, forceRemote);
      $("scheduleInfo").textContent = "";
      if (forceRemote) {
        state.schedulePrevious = null;
        if (state.activityView === "schedule") {
          state.schedulePrevious = { weekId: target, loading: true };
          loadSchedulePreviousWeek(state.schedulePrevious, true);
        }
        const remoteLive = await store.fetchLiveStateRemote();
        restoreTimerFromLiveState(remoteLive);
      }
    });
    renderAll();
  }

  function showAppShell() {
    $("setupScreen").classList.add("hidden");
    $("appShell").classList.remove("hidden");
    const pill = $("repoPill");
    if (store.isGitHubMode()) {
      pill.className = "repo-pill";
      pill.textContent = `🔒 ${store.config.owner}/${store.config.repo}`;
    } else {
      pill.className = "repo-pill local";
      pill.textContent = "🧪 로컬 미리보기";
    }
  }

  function showSetupScreen() {
    document.title = PAGE_TITLE;
    $("appShell").classList.add("hidden");
    $("setupScreen").classList.remove("hidden");
    $("cfgOwner").value = cfg.DEFAULT_OWNER || "";
    $("cfgRepo").value = cfg.DEFAULT_REPO || "";
    $("cfgBranch").value = cfg.DEFAULT_BRANCH || "main";
    $("cfgDataDir").value = cfg.DEFAULT_DATA_DIR || "data";
    $("cfgToken").value = "";
    $("setupError").textContent = "";
    syncTimerSounds();
  }

  function bindEvents() {
    // Setup form
    $("setupForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const owner = $("cfgOwner").value.trim();
      const repo = $("cfgRepo").value.trim();
      const branch = $("cfgBranch").value.trim() || "main";
      const dataDir = $("cfgDataDir").value.trim() || "data";
      const token = $("cfgToken").value.trim();

      if (!owner || !repo || !token) {
        $("setupError").textContent = "GitHub 아이디, 저장소 이름, 토큰을 모두 입력하세요.";
        return;
      }

      $("setupError").textContent = "";
      $("btnConnectGitHub").disabled = true;
      $("btnConnectGitHub").textContent = "연결 확인 중...";
      try {
        const info = await store.testConnection({ owner, repo, branch, dataDir, token });
        store.saveConfig({
          mode: "github",
          owner,
          repo,
          branch,
          dataDir,
          token,
          isPrivate: info.isPrivate,
          syncLiveState: false,
        });
        showAppShell();
        await refreshWeeksAndLoad(S.getWeekId(new Date()), true);
      } catch (err) {
        $("setupError").textContent = `연결 실패: ${err.message}`;
      } finally {
        $("btnConnectGitHub").disabled = false;
        $("btnConnectGitHub").textContent = "🔒 GitHub 연결 및 시작";
      }
    });

    $("btnLocalMode").addEventListener("click", async () => {
      store.saveConfig({ mode: "local", syncLiveState: false });
      showAppShell();
      await refreshWeeksAndLoad(S.getWeekId(new Date()), false);
    });

    // Mobile tabs
    $("mobileTabs").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-mobile-tab]");
      if (!btn) return;
      const view = btn.getAttribute("data-mobile-tab");
      $("workspace").setAttribute("data-mobile-view", view);
      document.querySelectorAll("[data-mobile-tab]").forEach((el) => el.classList.remove("active"));
      btn.classList.add("active");
    });

    // Navbar controls
    $("weekSelect").addEventListener("change", async (e) => {
      state.selectedWeek = e.target.value;
      $("scheduleInfo").textContent = "";
      await withSync("불러오는 중", async () => {
        state.weekData = await store.loadWeek(state.selectedWeek, store.isGitHubMode());
      });
      renderAll();
    });

    $("btnTheme").addEventListener("click", () => {
      toggleTheme();
    });

    $("btnWakeLock").addEventListener("click", () => {
      toggleWakeLock();
    });

    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible" && state.wakeLockDesired) {
        requestWakeLock();
      }
      if (document.visibilityState === "visible" && (shouldPlayFocusNoise() || shouldPlayPauseSound()) &&
          state.audioCtx?.state === "interrupted") {
        unlockAudio();
      }
    });

    document.addEventListener("pointerdown", () => {
      if (state.wakeLockDesired && !state.wakeLockSentinel && document.visibilityState === "visible") {
        requestWakeLock();
      }
    });

    $("btnRefresh").addEventListener("click", () => {
      refreshWeeksAndLoad(state.selectedWeek, true);
    });

    // Attendance
    $("btnClockIn").addEventListener("click", async () => {
      const updated = await withSync("출근 저장", () => store.recordClockIn());
      if (updated.week_id === state.selectedWeek) state.weekData = updated;
      renderAll();
    });

    $("btnClockOut").addEventListener("click", async () => {
      const updated = await withSync("퇴근 저장", () => store.recordClockOut());
      if (updated.week_id === state.selectedWeek) state.weekData = updated;
      state.statusOverride = store.isGitHubMode()
        ? `🏠 퇴근 완료 · ${updated.week_id}.md 커밋됨`
        : "🏠 퇴근 기록 저장됨";
      renderAll();
    });

    $("btnEditClockIn").addEventListener("click", () => openAttModal("clock_in"));
    $("btnEditClockOut").addEventListener("click", () => openAttModal("clock_out"));

    $("attModalSave").addEventListener("click", async () => {
      const field = state.editingAttField;
      if (!field) return;
      try {
        const updated = await withSync("시각 수정", () =>
          store.setAttendanceTime(field, $("attModalInput").value)
        );
        if (updated.week_id === state.selectedWeek) state.weekData = updated;
        closeAttModal();
        renderAll();
      } catch (err) {
        $("attModalError").textContent = err.message;
      }
    });

    $("attModalClear").addEventListener("click", async () => {
      const field = state.editingAttField;
      if (!field) return;
      const updated = await withSync("초기화", () => store.setAttendanceTime(field, null));
      if (updated.week_id === state.selectedWeek) state.weekData = updated;
      closeAttModal();
      renderAll();
    });

    $("attModalCancel").addEventListener("click", closeAttModal);
    $("attModalInput").addEventListener("keydown", (e) => {
      if (e.key === "Enter") $("attModalSave").click();
      else if (e.key === "Escape") closeAttModal();
    });

    // Timer controls
    $("chkFocusNoise").addEventListener("change", (e) => {
      state.timerSoundsEnabled = e.target.checked;
      localStorage.setItem(FOCUS_NOISE_PREF_KEY, state.timerSoundsEnabled ? "1" : "0");
      if (shouldPlayFocusNoise() || shouldPlayPauseSound()) unlockAudio();
      syncTimerSounds();
    });

    $("focusNoiseVolume").addEventListener("input", (e) => {
      const { value } = e.target;
      $("focusNoiseVolumeValue").value = `${value}%`;
      localStorage.setItem(FOCUS_NOISE_VOLUME_KEY, value);
      if (state.focusNoise) applyFocusNoiseVolume(state.focusNoise.volume.gain);
    });

    document.addEventListener("click", () => {
      if ((shouldPlayFocusNoise() || shouldPlayPauseSound()) && state.audioCtx?.state !== "running") unlockAudio();
    });

    $("timerModeTabs").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-timer-mode]");
      if (!btn || state.timer.active) return;
      state.timer.mode = btn.getAttribute("data-timer-mode");
      state.timer.phase = "focus";
      state.timer.targetSec =
        state.timer.mode === "pomodoro"
          ? safeIntInput("focusMinInput", cfg.DEFAULT_POMODORO_FOCUS_MIN) * 60
          : 0;
      syncTimerModeControls();
      updateTimerDisplay();
    });

    ["focusMinInput", "breakMinInput"].forEach((id) => {
      $(id).addEventListener("change", () => {
        if (state.timer.active || state.timer.mode !== "pomodoro") return;
        state.timer.targetSec =
          state.timer.phase === "break"
            ? safeIntInput("breakMinInput", cfg.DEFAULT_POMODORO_BREAK_MIN) * 60
            : safeIntInput("focusMinInput", cfg.DEFAULT_POMODORO_FOCUS_MIN) * 60;
        updateTimerDisplay();
      });
    });

    $("catGrid").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-cat-id]");
      if (!btn) return;
      selectCategory(btn.getAttribute("data-cat-id"));
    });

    $("noteInput").addEventListener("input", (e) => {
      state.timer.note = e.target.value;
      if (state.timer.active) {
        updateLiveBanner();
        store.saveLiveState(liveStatePayload(), false).catch(() => {});
      }
    });

    $("btnStartPause").addEventListener("click", startOrPause);
    $("btnDashboardResume").addEventListener("click", () => {
      if (state.timer.active && state.timer.paused) startOrPause();
    });
    $("btnStopSave").addEventListener("click", () => finishTimer(stopAndSave));
    $("btnCancelTimer").addEventListener("click", cancelTimer);

    // Memos
    $("memoForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const input = $("memoInput");
      const text = input.value.trim();
      if (!text) return;
      const cat = state.timer.active ? state.timer.category : "";
      input.value = "";
      const { weekData } = await withSync("메모 저장", () => store.addMemo(text, cat));
      if (weekData.week_id === state.selectedWeek) state.weekData = weekData;
      renderAll();
    });

    $("memoList").addEventListener("click", async (e) => {
      const toggleBtn = e.target.closest("[data-memo-toggle]");
      if (toggleBtn) {
        const id = toggleBtn.getAttribute("data-memo-toggle");
        const updated = await withSync("메모 갱신", () => store.toggleMemo(state.selectedWeek, id));
        state.weekData = updated;
        renderAll();
        return;
      }
      const delBtn = e.target.closest("[data-memo-del]");
      if (delBtn) {
        const id = delBtn.getAttribute("data-memo-del");
        const updated = await withSync("메모 삭제", () => store.deleteMemo(state.selectedWeek, id));
        state.weekData = updated;
        renderAll();
      }
    });

    // Dashboard filters & interactive controls
    $("donutTabs").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-donut-scope]");
      if (!btn) return;
      state.donutScope = btn.getAttribute("data-donut-scope");
      document.querySelectorAll("[data-donut-scope]").forEach((el) => el.classList.remove("active"));
      btn.classList.add("active");
      renderAll();
    });

    new ResizeObserver(renderActivityBars).observe($("barsBox"));

    $("activityViewTabs").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-activity-view]");
      if (!btn) return;
      state.activityView = btn.dataset.activityView;
      $("activityViewTabs").querySelectorAll("[data-activity-view]").forEach((button) => {
        const active = button === btn;
        button.classList.toggle("active", active);
        button.setAttribute("aria-pressed", String(active));
      });
      if (state.stats) renderActivityChart();
    });

    $("scheduleDays").addEventListener("click", (e) => {
      const item = e.target.closest(".schedule-segment, .schedule-attendance");
      if (item) $("scheduleInfo").textContent = item.title;
    });

    $("entryCategory").replaceChildren(...cfg.CATEGORIES.map((cat) => new Option(`${cat.emoji} ${cat.label}`, cat.id)));
    $("entryForm").addEventListener("submit", saveEntryEdit);
    $("entryCancel").addEventListener("click", () => $("entryDialog").close());
    $("entryDialog").addEventListener("cancel", (e) => {
      if ($("entrySave").disabled) e.preventDefault();
    });
    $("entryDialog").addEventListener("close", () => {
      state.editingEntry = null;
    });

    $("entryTbody").addEventListener("click", async (e) => {
      const edit = e.target.closest("[data-entry-edit]");
      if (edit) {
        openEntryEditor(edit.dataset.entryEdit);
        return;
      }
      const btn = e.target.closest("[data-entry-del]");
      if (!btn) return;
      const entryId = btn.getAttribute("data-entry-del");
      const updated = await withSync("기록 삭제", () => store.deleteEntry(state.selectedWeek, entryId));
      state.weekData = updated;
      renderAll();
    });

    // Settings modal
    $("btnSettings").addEventListener("click", () => {
      if (store.isGitHubMode()) {
        $("settingsSummary").textContent =
          `저장소: ${store.config.owner}/${store.config.repo} (${store.config.branch}/${store.config.dataDir || "."})`;
      } else {
        $("settingsSummary").textContent = "현재 GitHub 연결 없이 이 브라우저의 로컬 저장소를 사용 중입니다.";
      }
      $("chkSyncLiveState").checked = Boolean(store.config && store.config.syncLiveState);
      $("chkSyncLiveState").disabled = !store.isGitHubMode();
      $("settingsModal").classList.remove("hidden");
    });

    $("chkSyncLiveState").addEventListener("change", (e) => {
      if (!store.config) return;
      store.saveConfig({ ...store.config, syncLiveState: e.target.checked });
    });

    $("btnDownloadMd").addEventListener("click", () => {
      if (!state.weekData) return;
      triggerDownload(
        `${state.weekData.week_id}.md`,
        S.renderMarkdown(state.weekData),
        "text/markdown;charset=utf-8"
      );
    });

    $("btnDownloadJson").addEventListener("click", () => {
      if (!state.weekData) return;
      triggerDownload(
        `${state.weekData.week_id}.json`,
        JSON.stringify(state.weekData, null, 2),
        "application/json;charset=utf-8"
      );
    });

    $("btnLogout").addEventListener("click", () => {
      $("settingsModal").classList.add("hidden");
      store.clearConfig();
      showSetupScreen();
    });

    $("btnCloseSettings").addEventListener("click", () => {
      $("settingsModal").classList.add("hidden");
    });

    // Periodic timer tick (handles iPad sleep wake-up cleanly)
    setInterval(async () => {
      if (!state.weekData) return;
      const nowStr = S.formatLocalDate(new Date());
      if (nowStr !== state.lastDayStr) {
        state.lastDayStr = nowStr;
        refreshWeeksAndLoad(S.getWeekId(new Date()), false);
        return;
      }

      if (state.timer.active) updateSessionMetrics();
      if (state.timer.active && !state.timer.paused) {
        const elapsed = currentElapsedSec();
        if (state.timer.mode === "pomodoro" && elapsed >= state.timer.targetSec) {
          await finishTimer(completePomodoroPhase);
          return;
        }
        updateTimerDisplay();
        updateLiveBanner();
      } else {
        if (state.timer.active && state.timer.paused) {
          updatePauseSound();
        }
        const ts = state.stats ? state.stats.today_stats : null;
        if (ts && ts.clock_in && !ts.clock_out) {
          updateLiveBanner();
          if (Date.now() - state.lastSummaryRefreshMs >= 15000) {
            renderAll();
          }
        }
      }
    }, 250);
  }

  async function init() {
    applyTheme(getCurrentTheme());
    buildPomoDialTicks();
    buildCategoryButtons();
    bindEvents();
    updateWakeLockButton();
    $("chkFocusNoise").checked = state.timerSoundsEnabled;
    $("chkFocusNoise").disabled = !AudioContext;
    const noiseVolume = $("focusNoiseVolume");
    const savedVolume = localStorage.getItem(FOCUS_NOISE_VOLUME_KEY);
    if (savedVolume !== null) noiseVolume.value = savedVolume;
    noiseVolume.disabled = !AudioContext;
    $("focusNoiseVolumeValue").value = `${noiseVolume.value}%`;

    const savedLive = store.loadLiveStateLocal();
    restoreTimerFromLiveState(savedLive);

    if (store.isConfigured()) {
      showAppShell();
      await refreshWeeksAndLoad(S.getWeekId(new Date()), store.isGitHubMode());
    } else {
      showSetupScreen();
    }

    if (state.wakeLockDesired) {
      requestWakeLock();
    }
  }

  init();
})(window);
