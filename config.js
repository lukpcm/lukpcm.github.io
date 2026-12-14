/* Configuration for the GitHub Pages Time Tracker & Dashboard */
(function (global) {
  "use strict";

  global.TRACKER_CONFIG = {
    CATEGORIES: [
      { id: "focus", label: "집중", emoji: "🎯", color: "#4f46e5", is_focus: true },
      { id: "break", label: "휴식", emoji: "☕", color: "#10b981", is_focus: false },
      { id: "meal", label: "식사", emoji: "🍽️", color: "#f59e0b", is_focus: false },
      { id: "distraction", label: "회의", emoji: "🗣️", color: "#ef4444", is_focus: false },
      { id: "other", label: "운동", emoji: "🏋️", color: "#3b82f6", is_focus: false },
      { id: "misc", label: "기타", emoji: "📌", color: "#8b5cf6", is_focus: false },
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

  const categories = global.TRACKER_CONFIG.CATEGORIES;
  const categoryMap = Object.fromEntries(categories.map((category) => [category.id, category]));
  categoryMap.commute = categoryMap.distraction; // Resolve the previous meeting category to the combined one.
  global.TRACKER_CONFIG.CATEGORY_MAP = categoryMap;
})(window);
