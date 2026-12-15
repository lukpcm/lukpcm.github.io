/* Week helpers, statistics aggregation, SVG charts, and Markdown renderer */
(function (global) {
  "use strict";

  const WEEKDAY_KO = ["일", "월", "화", "수", "목", "금", "토"];
  const WEEK_RE = /^(\d{4})-W(\d{2})$/;
  const HHMM_RE = /^(\d{1,2}):(\d{2})$/;
  const HHMM_COMPACT_RE = /^(\d{2})(\d{2})$/;

  function pad2(n) {
    return String(n).padStart(2, "0");
  }

  function escHtml(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function formatLocalDate(d) {
    const dt = d || new Date();
    return `${dt.getFullYear()}-${pad2(dt.getMonth() + 1)}-${pad2(dt.getDate())}`;
  }

  function formatLocalHHMM(d) {
    const dt = d || new Date();
    return `${pad2(dt.getHours())}:${pad2(dt.getMinutes())}`;
  }

  function formatLocalIso(d) {
    const dt = d || new Date();
    return `${formatLocalDate(dt)}T${pad2(dt.getHours())}:${pad2(dt.getMinutes())}:${pad2(dt.getSeconds())}`;
  }

  function getWeekId(dateObj, sundayStart = true) {
    const src = dateObj || new Date();
    const utc = new Date(Date.UTC(src.getFullYear(), src.getMonth(), src.getDate()));
    const dayNum = utc.getUTCDay();
    // Use the ISO number for the Monday in the displayed week.
    const daysToThursday = dayNum === 0 && !sundayStart ? -3 : 4 - dayNum;
    utc.setUTCDate(utc.getUTCDate() + daysToThursday);
    const isoYear = utc.getUTCFullYear();
    const yearStart = new Date(Date.UTC(isoYear, 0, 1));
    const isoWeek = Math.ceil(((utc - yearStart) / 86400000 + 1) / 7);
    return `${isoYear}-W${pad2(isoWeek)}`;
  }

  function getWeekDates(weekId, sundayStart = true) {
    const m = WEEK_RE.exec(String(weekId || ""));
    if (!m) {
      throw new Error(`Invalid week_id: ${weekId}`);
    }
    const isoYear = parseInt(m[1], 10);
    const isoWeek = parseInt(m[2], 10);
    // Jan 4 is always in ISO week 1
    const jan4 = new Date(Date.UTC(isoYear, 0, 4));
    const jan4Day = jan4.getUTCDay() || 7;
    const week1Monday = new Date(jan4.getTime());
    week1Monday.setUTCDate(jan4.getUTCDate() - (jan4Day - 1));
    const targetMonday = new Date(week1Monday.getTime());
    targetMonday.setUTCDate(week1Monday.getUTCDate() + (isoWeek - 1) * 7);

    const out = [];
    for (let i = 0; i < 7; i += 1) {
      const d = new Date(targetMonday.getTime());
      d.setUTCDate(targetMonday.getUTCDate() + i - Number(sundayStart));
      out.push(`${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`);
    }
    return out;
  }

  function normalizeHHMM(value) {
    if (value === null || value === undefined) return null;
    const cleaned = String(value).trim();
    if (!cleaned) return null;
    const m = HHMM_RE.exec(cleaned) || HHMM_COMPACT_RE.exec(cleaned);
    if (!m) {
      throw new Error("시간 형식은 HH:MM 또는 HHMM 이어야 합니다 (예: 09:30)");
    }
    const hour = parseInt(m[1], 10);
    const minute = parseInt(m[2], 10);
    if (hour < 0 || hour > 23 || minute < 0 || minute > 59) {
      throw new Error("시(00~23)와 분(00~59) 범위가 올바르지 않습니다");
    }
    return `${pad2(hour)}:${pad2(minute)}`;
  }

  function formatDuration(seconds) {
    const sec = Math.max(0, Math.round(Number(seconds) || 0));
    if (sec === 0) return "0m";
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = sec % 60;
    if (h > 0) return m > 0 ? `${h}h ${m}m` : `${h}h`;
    if (m > 0) return `${m}m`;
    return `${s}s`;
  }

  function formatClock(seconds, forceHours = false) {
    const sec = Math.max(0, Math.floor(Number(seconds) || 0));
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = sec % 60;
    if (h > 0 || forceHours) return `${pad2(h)}:${pad2(m)}:${pad2(s)}`;
    return `${pad2(m)}:${pad2(s)}`;
  }

  function formatTimelineTiming(entry) {
    const displayTime = (timestamp) => {
      if (!timestamp) return "—";
      const date = timestamp.slice(0, 10);
      const time = timestamp.slice(11, 16);
      return date === entry.date ? time : `${date.slice(5)} ${time}`;
    };
    const activeSec = Math.max(0, Number(entry.duration_sec) || 0);
    const estimated = !Number.isFinite(entry.elapsed_sec);
    let elapsedSec = entry.elapsed_sec;
    if (estimated) {
      const start = parseLocalIsoMs(entry.start);
      const end = parseLocalIsoMs(entry.end);
      const savedSpan = start !== null && end !== null ? (end - start) / 1000 : 0;
      elapsedSec = Math.max(activeSec, savedSpan);
    }
    const isFocus = global.TRACKER_CONFIG.CATEGORY_MAP[entry.category]?.is_focus;
    let recorded = formatClock(activeSec, true);
    if (isFocus) {
      const percent = elapsedSec > 0
        ? `${Math.round(Math.min(1, activeSec / elapsedSec) * 1000) / 10}%`
        : "—";
      recorded += ` (${percent})`;
    }
    return {
      start: displayTime(entry.start),
      end: displayTime(entry.end),
      recorded,
    };
  }

  function parseLocalIsoMs(value) {
    if (!value) return null;
    const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?/.exec(String(value));
    if (!m) return null;
    const dt = new Date(
      parseInt(m[1], 10),
      parseInt(m[2], 10) - 1,
      parseInt(m[3], 10),
      parseInt(m[4], 10),
      parseInt(m[5], 10),
      m[6] ? parseInt(m[6], 10) : 0,
      0
    );
    return Number.isNaN(dt.getTime()) ? null : dt.getTime();
  }

  function entryInterval(entry) {
    let start = parseLocalIsoMs(entry.start);
    let end = parseLocalIsoMs(entry.end);
    const duration = Math.max(0, Math.round(Number(entry.duration_sec) || 0));
    if (start !== null && end === null && duration > 0) end = start + duration * 1000;
    else if (end !== null && start === null && duration > 0) start = end - duration * 1000;
    return start !== null && end !== null && end > start ? [start, end] : null;
  }

  function parseHHMMToMinutes(hhmm) {
    if (!hhmm || !String(hhmm).includes(":")) return null;
    const parts = String(hhmm).split(":");
    const h = parseInt(parts[0], 10);
    const m = parseInt(parts[1], 10);
    if (Number.isNaN(h) || Number.isNaN(m)) return null;
    return h * 60 + m;
  }

  function computeDeskSeconds(clockIn, clockOut) {
    const inMin = parseHHMMToMinutes(clockIn);
    const outMin = parseHHMMToMinutes(clockOut);
    if (inMin === null || outMin === null) return 0;
    let diffMin = outMin - inMin;
    if (diffMin < 0) diffMin += 24 * 60;
    return Math.max(0, diffMin * 60);
  }

  function mergeIntervals(intervals) {
    const valid = intervals.filter(([s, e]) => e > s).sort((a, b) => a[0] - b[0]);
    if (valid.length === 0) return [];
    const merged = [[valid[0][0], valid[0][1]]];
    for (let i = 1; i < valid.length; i += 1) {
      const [s, e] = valid[i];
      const prev = merged[merged.length - 1];
      if (s <= prev[1]) {
        prev[1] = Math.max(prev[1], e);
      } else {
        merged.push([s, e]);
      }
    }
    return merged;
  }

  function coveredSeconds(intervals, winStartMs, winEndMs) {
    if (winEndMs <= winStartMs) return 0;
    const clamped = [];
    for (const [s, e] of intervals) {
      const cs = Math.max(s, winStartMs);
      const ce = Math.min(e, winEndMs);
      if (ce > cs) clamped.push([cs, ce]);
    }
    let totalSec = 0;
    for (const [ms, me] of mergeIntervals(clamped)) {
      totalSec += (me - ms) / 1000;
    }
    return Math.max(0, Math.round(totalSec));
  }

  function dayWorkWindow(dStr, clockIn, clockOut, todayStr, nowMs, dayEntries) {
    if (parseHHMMToMinutes(clockIn) === null) return null;
    const workStartMs = parseLocalIsoMs(`${dStr}T${clockIn}:00`);
    if (workStartMs === null) return null;

    if (parseHHMMToMinutes(clockOut) !== null) {
      let workEndMs = parseLocalIsoMs(`${dStr}T${clockOut}:00`);
      if (workEndMs === null) return null;
      if (workEndMs < workStartMs) workEndMs += 24 * 3600 * 1000;
      return [workStartMs, workEndMs];
    }

    if (dStr === todayStr) {
      return [workStartMs, Math.max(workStartMs, nowMs)];
    }

    let latestEndMs = null;
    for (const entry of dayEntries) {
      const eMs = parseLocalIsoMs(entry.end);
      if (eMs !== null && eMs > workStartMs) {
        if (latestEndMs === null || eMs > latestEndMs) latestEndMs = eMs;
      }
    }
    return latestEndMs !== null ? [workStartMs, latestEndMs] : null;
  }

  function computeStats(weekData, todayStrArg, nowDateArg, liveState) {
    const cfg = global.TRACKER_CONFIG;
    const nowDt = nowDateArg || new Date();
    const nowMs = nowDt.getTime();
    const today = todayStrArg || formatLocalDate(nowDt);
    const weekId = weekData.week_id;
    const weekDates = getWeekDates(weekId);

    const catIds = cfg.CATEGORIES.map((c) => c.id);
    const emptyCats = () => Object.fromEntries(catIds.map((cid) => [cid, 0]));
    const weeklyCats = emptyCats();
    const todayCats = emptyCats();

    const dailyMap = {};
    const dayEntriesMap = Object.fromEntries(weekDates.map((d) => [d, []]));
    const attendance = weekData.attendance || {};

    weekDates.forEach((dStr, idx) => {
      const att = attendance[dStr] || {};
      const cIn = att.clock_in || null;
      const cOut = att.clock_out || null;
      dailyMap[dStr] = {
        date: dStr,
        weekday: WEEKDAY_KO[idx],
        clock_in: cIn,
        clock_out: cOut,
        remote: Boolean(att.remote),
        desk_sec: computeDeskSeconds(cIn, cOut),
        untracked_break_sec: 0,
        categories: emptyCats(),
        total_sec: 0,
        pomodoros: 0,
      };
    });

    let weeklyPomodoros = 0;
    let todayPomodoros = 0;
    let weeklyTotalSec = 0;
    let todayTotalSec = 0;

    for (const entry of weekData.entries || []) {
      const cid = cfg.CATEGORY_MAP[entry.category]?.id ?? "misc";
      const dur = Math.max(0, Math.round(Number(entry.duration_sec) || 0));
      const dStr = entry.date || "";
      const isPomo = Boolean(entry.pomodoro);

      weeklyCats[cid] += dur;
      weeklyTotalSec += dur;
      if (isPomo) weeklyPomodoros += 1;

      if (dStr === today) {
        todayCats[cid] += dur;
        todayTotalSec += dur;
        if (isPomo) todayPomodoros += 1;
      }

      if (Object.prototype.hasOwnProperty.call(dailyMap, dStr)) {
        dayEntriesMap[dStr].push(entry);
        dailyMap[dStr].categories[cid] += dur;
        dailyMap[dStr].total_sec += dur;
        if (isPomo) dailyMap[dStr].pomodoros += 1;
      }
    }

    let weeklyUntrackedBreak = 0;
    let todayUntrackedBreak = 0;
    let todayDeskSec = 0;
    let todayIdleSinceTs = null;

    for (const dStr of weekDates) {
      const dayInfo = dailyMap[dStr];
      const dayEntries = dayEntriesMap[dStr];
      const win = dayWorkWindow(
        dStr,
        dayInfo.clock_in,
        dayInfo.clock_out,
        today,
        nowMs,
        dayEntries
      );
      if (!win) {
        dayInfo.desk_sec = 0;
        dayInfo.untracked_break_sec = 0;
        continue;
      }

      const [workStartMs, workEndMs] = win;
      const deskSec = Math.max(0, Math.floor((workEndMs - workStartMs) / 1000));
      const intervals = [];
      let latestEntryEndMs = workStartMs;

      for (const entry of dayEntries) {
        const bounds = entryInterval(entry);
        if (bounds) {
          const [sMs, eMs] = bounds;
          const dur = Math.max(0, Math.round(Number(entry.duration_sec) || 0));
          // Attendance coverage credits the recorded duration to the end of the session.
          const coveredStart = Number.isFinite(entry.elapsed_sec) ? Math.max(sMs, eMs - dur * 1000) : sMs;
          if (coveredStart < eMs) intervals.push([coveredStart, eMs]);
          if (eMs > latestEntryEndMs) latestEntryEndMs = eMs;
        }
      }

      if (dStr === today && liveState && liveState.active) {
        let activeElapsed = Number(liveState.accumulated_sec || 0);
        if (!liveState.paused && liveState.started_at_ts) {
          activeElapsed += Math.max(0, nowMs / 1000 - Number(liveState.started_at_ts));
        }
        if (activeElapsed > 0) {
          intervals.push([nowMs - activeElapsed * 1000, nowMs]);
        }
      }

      const covSec = coveredSeconds(intervals, workStartMs, workEndMs);
      const untrackedBreak = Math.max(0, deskSec - covSec);

      dayInfo.desk_sec = deskSec;
      dayInfo.untracked_break_sec = untrackedBreak;
      dayInfo.categories.break += untrackedBreak;
      dayInfo.total_sec += untrackedBreak;

      weeklyCats.break += untrackedBreak;
      weeklyTotalSec += untrackedBreak;
      weeklyUntrackedBreak += untrackedBreak;

      if (dStr === today) {
        todayDeskSec = deskSec;
        todayUntrackedBreak = untrackedBreak;
        todayCats.break += untrackedBreak;
        todayTotalSec += untrackedBreak;
        if (!dayInfo.clock_out) {
          todayIdleSinceTs = Math.max(workStartMs, latestEntryEndMs) / 1000;
        }
      }
    }

    const todayAtt = attendance[today] || {};
    const todayClockIn = todayAtt.clock_in || null;
    const todayClockOut = todayAtt.clock_out || null;
    const todayRemote = Boolean(todayAtt.remote);
    if (todayDeskSec === 0) {
      todayDeskSec = computeDeskSeconds(todayClockIn, todayClockOut);
    }

    const todayFocusSec = todayCats.focus || 0;
    const weeklyFocusSec = weeklyCats.focus || 0;
    const todayFocusRatio = todayTotalSec > 0 ? (todayFocusSec / todayTotalSec) * 100 : 0;
    const weeklyFocusRatio = weeklyTotalSec > 0 ? (weeklyFocusSec / weeklyTotalSec) * 100 : 0;

    const emptyBucket = () => ({
      days: 0,
      desk_sec: 0,
      categories: emptyCats(),
      total_sec: 0,
      focus_sec: 0,
      focus_ratio: 0,
      pomodoros: 0,
      untracked_break_sec: 0,
    });

    const workModeBreakdown = {
      all: emptyBucket(),
      office: emptyBucket(),
      remote: emptyBucket(),
    };

    for (const dStr of weekDates) {
      const dayInfo = dailyMap[dStr];
      const isRemote = Boolean(dayInfo.remote);
      const hasActivity = Boolean(dayInfo.clock_in || dayInfo.total_sec > 0);
      const targetKey = isRemote ? "remote" : "office";

      if (isRemote || hasActivity) {
        workModeBreakdown[targetKey].days += 1;
        workModeBreakdown.all.days += 1;
      }

      for (const key of ["all", targetKey]) {
        const b = workModeBreakdown[key];
        b.desk_sec += dayInfo.desk_sec;
        b.total_sec += dayInfo.total_sec;
        b.pomodoros += dayInfo.pomodoros;
        b.untracked_break_sec += dayInfo.untracked_break_sec;
        for (const cid of catIds) {
          b.categories[cid] += dayInfo.categories[cid] || 0;
        }
      }
    }

    for (const b of Object.values(workModeBreakdown)) {
      b.focus_sec = b.categories.focus || 0;
      b.focus_ratio = Number((b.total_sec > 0 ? (b.focus_sec / b.total_sec) * 100 : 0).toFixed(1));
    }

    const memos = weekData.memos || [];
    const memoDone = memos.filter((m) => m.done).length;

    return {
      week_id: weekId,
      today,
      weekly: {
        categories: weeklyCats,
        total_sec: weeklyTotalSec,
        focus_sec: weeklyFocusSec,
        focus_ratio: Number(weeklyFocusRatio.toFixed(1)),
        pomodoros: weeklyPomodoros,
        untracked_break_sec: weeklyUntrackedBreak,
      },
      today_stats: {
        clock_in: todayClockIn,
        clock_out: todayClockOut,
        remote: todayRemote,
        desk_sec: todayDeskSec,
        categories: todayCats,
        total_sec: todayTotalSec,
        focus_sec: todayFocusSec,
        focus_ratio: Number(todayFocusRatio.toFixed(1)),
        pomodoros: todayPomodoros,
        untracked_break_sec: todayUntrackedBreak,
        idle_since_ts: todayIdleSinceTs,
      },
      work_mode_breakdown: workModeBreakdown,
      daily: weekDates.map((d) => dailyMap[d]),
      memos: {
        total: memos.length,
        done: memoDone,
        open: memos.length - memoDone,
      },
    };
  }

  function buildWeeklySchedule(weekId, weeks, now, liveState) {
    const categories = global.TRACKER_CONFIG.CATEGORY_MAP;
    const entries = weeks.flatMap((week) => week.entries || []);
    const entriesByDate = new Map();
    const activities = [];
    for (const entry of entries) {
      const dayEntries = entriesByDate.get(entry.date) || [];
      dayEntries.push(entry);
      entriesByDate.set(entry.date, dayEntries);

      const bounds = entryInterval(entry);
      if (!bounds) continue;
      const [start, end] = bounds;
      const category = Object.hasOwn(categories, entry.category) ? categories[entry.category] : categories.misc;
      const duration = entry.duration_sec ?? (end - start) / 1000;
      activities.push({ start, end, category, duration, note: entry.note || "" });
    }

    // Missing time between recorded sessions can be located. Pauses inside them cannot.
    const nowMs = now.getTime();
    const today = formatLocalDate(now);
    const occupied = activities.map(({ start, end }) => [start, end]);
    if (liveState?.active) {
      const liveStart = liveState.session_start_ms || liveState.started_at_ts * 1000;
      if (liveStart > 0) occupied.push([liveStart, nowMs]);
    }
    const occupiedRanges = mergeIntervals(occupied);
    const attendanceRanges = weeks.flatMap((week) =>
      Object.entries(week.attendance || {}).map(([date, day]) =>
        dayWorkWindow(date, day.clock_in, day.clock_out, today, nowMs, entriesByDate.get(date) || [])
      ).filter(Boolean)
    );
    for (const [start, end] of mergeIntervals(attendanceRanges)) {
      let cursor = start;
      for (const [from, to] of occupiedRanges) {
        if (to <= cursor) continue;
        if (from >= end) break;
        if (from > cursor) {
          activities.push({ start: cursor, end: from, category: categories.break, autoRest: true });
        }
        cursor = Math.max(cursor, to);
      }
      if (cursor < end) {
        activities.push({ start: cursor, end, category: categories.break, autoRest: true });
      }
    }

    activities.sort((a, b) => a.start - b.start || a.end - b.end);
    return getWeekDates(weekId).map((date, index) => {
      const start = new Date(`${date}T06:00:00`);
      const end = new Date(start);
      end.setHours(24, 0, 0, 0);
      const startMs = start.getTime();
      const endMs = end.getTime();
      const laneEnds = [];
      const items = [];
      for (const activity of activities) {
        const from = Math.max(startMs, activity.start);
        const to = Math.min(endMs, activity.end);
        if (to <= from) continue;
        const available = laneEnds.findIndex((laneEnd) => laneEnd <= from);
        const lane = available === -1 ? laneEnds.length : available;
        laneEnds[lane] = to;
        items.push({ ...activity, from, to, lane });
      }
      return { date, weekday: WEEKDAY_KO[index], startMs, endMs, items, lanes: Math.max(1, laneEnds.length) };
    });
  }

  function unicodeBar(pct, width = 12) {
    const clamped = Math.max(0, Math.min(100, pct));
    const filled = Math.round((clamped / 100) * width);
    return "█".repeat(filled) + "░".repeat(width - filled);
  }

  function renderMarkdown(weekData) {
    const cfg = global.TRACKER_CONFIG;
    const stats = computeStats(weekData);
    const w = stats.weekly;
    const wc = w.categories;
    const totalSec = w.total_sec;

    const lines = [
      `# ⏱️ 주간 타임 트래커 리포트 (${weekData.week_id})`,
      "",
      `> 기간: **${weekData.start_date} ~ ${weekData.end_date}** | 마지막 업데이트: \`${weekData.updated_at || ""}\``,
      "",
      "## 📊 주간 핵심 요약",
      "",
      "| 지표 | 값 |",
      "| --- | ---: |",
      `| 🎯 총 집중 시간 | **${formatDuration(wc.focus || 0)}** (${w.focus_ratio.toFixed(1)}%) |`,
      `| 🍅 완료 뽀모도로 | **${w.pomodoros}개** |`,
      `| 🍽️ 식사 시간 | ${formatDuration(wc.meal || 0)} |`,
      `| 🗣️ 회의 시간 | ${formatDuration(wc.distraction || 0)} |`,
      `| ☕ 휴식 시간 | ${formatDuration(wc.break || 0)} |`,
      `| ⏱️ 총 기록 시간 | **${formatDuration(totalSec)}** |`,
      "",
      "## 🗂️ 카테고리별 분포",
      "",
      "| 카테고리 | 시간 | 비중 | 그래프 |",
      "| --- | ---: | ---: | --- |",
    ];

    for (const cat of cfg.CATEGORIES) {
      const sec = wc[cat.id] || 0;
      const pct = totalSec > 0 ? (sec / totalSec) * 100 : 0;
      lines.push(
        `| ${cat.emoji} ${cat.label} | ${formatDuration(sec)} | ${pct.toFixed(1).padStart(5, " ")}% | \`${unicodeBar(pct)}\` |`
      );
    }

    const wmb = stats.work_mode_breakdown;
    lines.push(
      "",
      "## 🏢 출근 vs 🏡 재택 비교",
      "",
      "| 구분 | 일수 | 재실 | 🎯 집중 (비중) | 🍽️ 식사 | 🗣️ 회의 | ☕ 휴식 | 🍅 |",
      "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |"
    );
    for (const [key, label] of [
      ["all", "📊 전체 합산"],
      ["office", "🏢 출근"],
      ["remote", "🏡 재택"],
    ]) {
      const b = wmb[key];
      const bc = b.categories;
      lines.push(
        `| ${label} | ${b.days}일 | ${b.desk_sec ? formatDuration(b.desk_sec) : "-"} | ` +
          `${formatDuration(bc.focus || 0)} (${b.focus_ratio.toFixed(1)}%) | ` +
          `${formatDuration(bc.meal || 0)} | ${formatDuration(bc.distraction || 0)} | ` +
          `${formatDuration(bc.break || 0)} | ${b.pomodoros} |`
      );
    }

    lines.push(
      "",
      "## 📅 일별 출퇴근 및 활동 요약",
      "",
      "> 출근 이후 기록되지 않은 시간은 자동으로 ☕ 휴식에 합산됩니다.",
      "",
      "| 날짜 | 요일 | 형태 | 출근 | 퇴근 | 재실 | 🎯 집중 | 🍽️ 식사 | 🗣️ 회의 | ☕ 휴식 | 🍅 |",
      "| --- | :---: | :---: | :---: | :---: | ---: | ---: | ---: | ---: | ---: | ---: |"
    );

    for (const day of stats.daily) {
      const dc = day.categories;
      const hasAny = Boolean(day.remote || day.clock_in || day.total_sec > 0);
      const modeStr = hasAny ? (day.remote ? "🏡 재택" : "🏢 출근") : "-";
      lines.push(
        `| ${day.date} | ${day.weekday} | ${modeStr} | ${day.clock_in || "-"} | ` +
          `${day.clock_out || "-"} | ${day.desk_sec ? formatDuration(day.desk_sec) : "-"} | ` +
          `${formatDuration(dc.focus || 0)} | ${formatDuration(dc.meal || 0)} | ` +
          `${formatDuration(dc.distraction || 0)} | ${formatDuration(dc.break || 0)} | ` +
          `${day.pomodoros} |`
      );
    }

    lines.push("", "## 💭 딴생각 메모", "");
    const memos = weekData.memos || [];
    if (memos.length === 0) {
      lines.push("- _(이번 주 수집된 딴생각 메모가 없습니다)_");
    } else {
      for (const memo of memos) {
        const mark = memo.done ? "x" : " ";
        const catInfo = cfg.CATEGORY_MAP[memo.category];
        const catTag = catInfo ? ` \`[${catInfo.emoji} ${catInfo.label}]\`` : "";
        lines.push(`- [${mark}] \`${memo.date || ""} ${memo.time || ""}\`${catTag} ${memo.text || ""}`);
      }
    }

    lines.push(
      "",
      "## 📋 상세 타임라인",
      "",
      "| 날짜 | 시작 | 종료 | 카테고리 | 기록 시간 (집중률) | 메모 | 🍅 |",
      "| --- | --- | --- | --- | ---: | --- | :---: |"
    );

    const entries = [...(weekData.entries || [])].sort((a, b) =>
      (b.start || "").localeCompare(a.start || "")
    );
    if (entries.length === 0) {
      lines.push("| - | - | - | - | - | 기록된 활동이 없습니다 | - |");
    } else {
      for (const entry of entries) {
        const cat = cfg.CATEGORY_MAP[entry.category] || cfg.CATEGORY_MAP.misc;
        const timing = formatTimelineTiming(entry);
        const noteEsc = (entry.note || "-").replace(/\|/g, "\\|");
        const pomo = entry.pomodoro ? "🍅" : "";
        lines.push(
          `| ${entry.date || ""} | ${timing.start} | ${timing.end} | ${cat.emoji} ${cat.label} | ${timing.recorded} | ${noteEsc} | ${pomo} |`
        );
      }
    }

    lines.push("");
    return lines.join("\n");
  }

  function renderSvgDonut(totals, categories, centerLabel) {
    const total = Object.values(totals || {}).reduce((a, b) => a + Math.max(0, Number(b) || 0), 0);
    const r = 68;
    const cx = 95;
    const cy = 95;
    const c = 2 * Math.PI * r;
    let segs = "";
    if (total <= 0) {
      segs = `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="var(--svg-track)" stroke-width="22" />`;
    } else {
      let offset = 0;
      for (const cat of categories) {
        const val = Math.max(0, Number((totals || {})[cat.id] || 0));
        if (val <= 0) continue;
        const len = (val / total) * c;
        const pct = ((val / total) * 100).toFixed(1);
        segs += `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${escHtml(cat.color)}" stroke-width="22" stroke-dasharray="${len.toFixed(2)} ${c.toFixed(2)}" stroke-dashoffset="${(-offset).toFixed(2)}" transform="rotate(-90 ${cx} ${cy})"><title>${escHtml(cat.label)}: ${formatDuration(val)} (${pct}%)</title></circle>`;
        offset += len;
      }
    }
    return (
      `<svg viewBox="0 0 190 190" class="donut-svg">` +
      segs +
      `<text x="${cx}" y="${cy - 6}" text-anchor="middle" class="donut-sub">${escHtml(centerLabel)}</text>` +
      `<text x="${cx}" y="${cy + 16}" text-anchor="middle" class="donut-total">${escHtml(formatDuration(total))}</text>` +
      `</svg>`
    );
  }

  function renderSvgDailyBars(daily, categories, { width = 490, height = 190 } = {}) {
    const maxDaySec = Math.max(3600, ...daily.map((d) => d.total_sec || 0));
    const tickCount = 4;
    const tickUnitSec = maxDaySec <= 7200 ? 900 : 3600;
    const tickStepSec = Math.ceil(maxDaySec / (tickCount * tickUnitSec)) * tickUnitSec;
    const maxSec = tickStepSec * tickCount;
    const W = width;
    const H = height;
    const left = 50;
    const right = W - 10;
    const top = 18;
    const bot = H - 38;
    const ch = bot - top;
    const dayWidth = (right - left) / Math.max(1, daily.length);
    const bw = Math.min(38, dayWidth * 0.64);

    let svg = "";
    for (let tick = 0; tick <= tickCount; tick += 1) {
      const y = bot - (ch * tick) / tickCount;
      const lineStyle = tick === 0
        ? 'stroke="var(--border-strong)"'
        : 'stroke="var(--svg-grid)" stroke-dasharray="3 3"';
      const label = tick === 0 ? "0" : formatDuration(tick * tickStepSec);
      svg += `<line x1="${left}" y1="${y.toFixed(1)}" x2="${right}" y2="${y.toFixed(1)}" ${lineStyle}/>`;
      svg += `<text x="${left - 6}" y="${(y + 3).toFixed(1)}" text-anchor="end" class="axis-label">${escHtml(label)}</text>`;
    }

    daily.forEach((day, idx) => {
      const centerX = left + (idx + 0.5) * dayWidth;
      const x = (centerX - bw / 2).toFixed(1);
      const labelX = centerX.toFixed(1);
      let yCur = bot;
      for (const cat of categories) {
        const sec = Number((day.categories || {})[cat.id] || 0);
        if (sec <= 0) continue;
        const sh = (sec / maxSec) * ch;
        yCur -= sh;
        svg += `<rect x="${x}" y="${yCur.toFixed(1)}" width="${bw}" height="${Math.max(1.5, sh).toFixed(1)}" rx="2" fill="${escHtml(cat.color)}"><title>${escHtml(day.date)} (${escHtml(day.weekday)}) ${escHtml(cat.label)}: ${formatDuration(sec)}</title></rect>`;
      }
      if (day.total_sec > 0) {
        svg += `<text x="${labelX}" y="${Math.max(12, yCur - 4).toFixed(1)}" text-anchor="middle" class="bar-val">${escHtml(formatDuration(day.total_sec))}</text>`;
      }
      svg += `<text x="${labelX}" y="${bot + 16}" text-anchor="middle" class="axis-day">${escHtml(day.weekday)}</text>`;
      svg += `<text x="${labelX}" y="${bot + 29}" text-anchor="middle" class="axis-date">${escHtml((day.date || "").slice(5))}</text>`;
    });

    return `<svg viewBox="0 0 ${W} ${H}" class="bars-svg">${svg}</svg>`;
  }

  global.TrackerStats = {
    escHtml,
    formatLocalDate,
    formatLocalHHMM,
    formatLocalIso,
    getWeekId,
    getWeekDates,
    normalizeHHMM,
    formatDuration,
    formatClock,
    formatTimelineTiming,
    computeStats,
    buildWeeklySchedule,
    renderMarkdown,
    renderSvgDonut,
    renderSvgDailyBars,
  };
})(window);
