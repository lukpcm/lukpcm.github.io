/* Configuration for the GitHub Pages Time Tracker & Dashboard */
(function (global) {
  "use strict";

  global.TRACKER_CONFIG = {
    CATEGORIES: [
      { id: "focus", label: "집중", emoji: "🎯", color: "#4f46e5", is_focus: true },
      { id: "break", label: "휴식", emoji: "☕", color: "#10b981", is_focus: false },
      { id: "meal", label: "식사", emoji: "🍽️", color: "#f59e0b", is_focus: false },
      { id: "distraction", label: "토론", emoji: "🗣️", color: "#ef4444", is_focus: false },
      { id: "commute", label: "회의", emoji: "👥", color: "#64748b", is_focus: false },
      { id: "other", label: "운동", emoji: "🏋️", color: "#0e7490", is_focus: false },
    ],
    DEFAULT_POMODORO_FOCUS_MIN: 45,
    DEFAULT_POMODORO_BREAK_MIN: 5,
    MIN_SESSION_SECONDS: 1,

    // Optional non-secret defaults to pre-fill the login form. Never put tokens here!
    DEFAULT_OWNER: "",
    DEFAULT_REPO: "",
    DEFAULT_BRANCH: "main",
    DEFAULT_DATA_DIR: "data",
  };

  global.TRACKER_CONFIG.CATEGORY_MAP = Object.fromEntries(
    global.TRACKER_CONFIG.CATEGORIES.map((c) => [c.id, c])
  );
})(window);
