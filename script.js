/* ==========================================================================
   Pomodoro Focus Timer — Application Logic
   Drift-free timestamp timer, Web Audio API chimes, Tasks & Persistence
   ========================================================================== */

(() => {
  "use strict";

  const STORAGE_KEYS = {
    settings: "pomodoro.settings.v1",
    stats: "pomodoro.stats.v1",
    tasks: "pomodoro.tasks.v1",
    theme: "pomodoro.theme.v1",
    muted: "pomodoro.muted.v1",
  };

  const DEFAULT_SETTINGS = {
    focus: 25,
    shortBreak: 5,
    longBreak: 15,
    longBreakInterval: 4,
    autoStartBreaks: false,
    autoStartFocus: false,
    notifications: false,
    chime: "bell",
    volume: 70,
    tickSound: false,
  };

  const MODE_META = {
    focus: { label: "Focus", ready: "Ready to focus", active: "Focusing", index: 0, colorLight: "#C84B31", colorDark: "#E26A4F" },
    shortBreak: { label: "Short Break", ready: "Ready for a breather", active: "Short break", index: 1, colorLight: "#2F6F5E", colorDark: "#54A38B" },
    longBreak: { label: "Long Break", ready: "Time to recharge", active: "Long break", index: 2, colorLight: "#2E5B88", colorDark: "#6399CF" },
  };

  const RING_RADIUS = 134;
  const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

  /* ------------------------------------------------------------------------
     State
     ------------------------------------------------------------------------ */
  let settings = loadJSON(STORAGE_KEYS.settings, DEFAULT_SETTINGS, true);
  let stats = loadStats();
  let tasks = loadJSON(STORAGE_KEYS.tasks, []);
  let selectedTaskId = tasks.find((t) => t.selected && !t.done)?.id || null;
  let theme = loadTheme();
  let isMuted = loadJSON(STORAGE_KEYS.muted, false);

  let currentMode = "focus";
  let isRunning = false;
  let totalSeconds = settings.focus * 60;
  let remainingSeconds = totalSeconds;
  let endTimestamp = null;
  let tickIntervalId = null;
  let lastWholeSecond = remainingSeconds;
  let audioCtx = null;
  let toastTimeoutId = null;

  /* ------------------------------------------------------------------------
     DOM References
     ------------------------------------------------------------------------ */
  const htmlEl = document.documentElement;
  const modeIndicator = document.getElementById("mode-indicator");
  const modeButtons = Array.from(document.querySelectorAll(".mode-btn"));
  const dialSurface = document.querySelector(".dial-surface");
  const dialTicksGroup = document.getElementById("dial-ticks");
  const ringProgress = document.getElementById("ring-progress");
  const timerStatus = document.getElementById("timer-status");
  const timerDisplay = document.getElementById("timer-display");
  const sessionDots = document.getElementById("session-dots");
  const dynamicFavicon = document.getElementById("dynamic-favicon");

  const startPauseBtn = document.getElementById("start-pause-btn");
  const startPauseLabel = document.getElementById("start-pause-label");
  const resetBtn = document.getElementById("reset-btn");
  const skipBtn = document.getElementById("skip-btn");

  const soundToggleBtn = document.getElementById("sound-toggle-btn");
  const themeToggleBtn = document.getElementById("theme-toggle-btn");

  const statSessions = document.getElementById("stat-sessions");
  const statMinutes = document.getElementById("stat-minutes");

  const activeTaskBanner = document.getElementById("active-task-banner");
  const activeTaskText = document.getElementById("active-task-text");
  const taskForm = document.getElementById("task-form");
  const taskInput = document.getElementById("task-input");
  const taskList = document.getElementById("task-list");
  const clearDoneBtn = document.getElementById("clear-done-btn");

  // Settings modal
  const settingsModal = document.getElementById("settings-modal");
  const settingsOpenBtn = document.getElementById("settings-open-btn");
  const settingsCloseBtn = document.getElementById("settings-close-btn");
  const settingsCancelBtn = document.getElementById("settings-cancel-btn");
  const settingsSaveBtn = document.getElementById("settings-save-btn");
  const resetStatsBtn = document.getElementById("reset-stats-btn");
  const testSoundBtn = document.getElementById("test-sound-btn");

  const inputFocusMin = document.getElementById("input-focus-min");
  const inputShortMin = document.getElementById("input-short-min");
  const inputLongMin = document.getElementById("input-long-min");
  const inputLongInterval = document.getElementById("input-long-interval");
  const toggleAutoBreaks = document.getElementById("toggle-auto-breaks");
  const toggleAutoFocus = document.getElementById("toggle-auto-focus");
  const toggleNotifications = document.getElementById("toggle-notifications");
  const selectChime = document.getElementById("select-chime");
  const inputVolume = document.getElementById("input-volume");
  const toggleTick = document.getElementById("toggle-tick");

  const toastEl = document.getElementById("toast");

  /* ------------------------------------------------------------------------
     Storage Helpers
     ------------------------------------------------------------------------ */
  function loadJSON(key, fallback, mergeDefaults = false) {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) return mergeDefaults ? { ...fallback } : fallback;
      const parsed = JSON.parse(raw);
      return mergeDefaults && parsed && typeof parsed === "object"
        ? { ...fallback, ...parsed }
        : parsed;
    } catch {
      return mergeDefaults ? { ...fallback } : fallback;
    }
  }

  function saveJSON(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {
      // Ignore quota / privacy mode errors
    }
  }

  function todayKey() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  }

  function loadStats() {
    const today = todayKey();
    const saved = loadJSON(STORAGE_KEYS.stats, null);
    if (saved && saved.date === today) {
      return {
        date: today,
        sessions: Number(saved.sessions) || 0,
        minutes: Number(saved.minutes) || 0,
        cycleCount: Number(saved.cycleCount) || 0,
      };
    }
    return { date: today, sessions: 0, minutes: 0, cycleCount: 0 };
  }

  function loadTheme() {
    const saved = loadJSON(STORAGE_KEYS.theme, null);
    if (saved === "light" || saved === "dark") return saved;
    return window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches
      ? "dark"
      : "light";
  }

  /* ------------------------------------------------------------------------
     Initialization
     ------------------------------------------------------------------------ */
  function init() {
    buildDialTicks();
    ringProgress.style.strokeDasharray = `${RING_CIRCUMFERENCE}`;
    ringProgress.style.strokeDashoffset = "0";

    applyTheme(theme);
    applyMuteState(isMuted);
    switchMode("focus", { autoStart: false, preserveStatus: false });
    renderStats();
    renderSessionDots();
    renderTasks();
    bindEvents();
  }

  function buildDialTicks() {
    const svgNS = "http://www.w3.org/2000/svg";
    const cx = 160;
    const cy = 160;
    const count = 60;
    for (let i = 0; i < count; i++) {
      const isMajor = i % 5 === 0;
      const angle = (i / count) * 2 * Math.PI - Math.PI / 2;
      const outer = 148;
      const inner = isMajor ? 141 : 144.5;
      const line = document.createElementNS(svgNS, "line");
      line.setAttribute("x1", (cx + Math.cos(angle) * inner).toFixed(2));
      line.setAttribute("y1", (cy + Math.sin(angle) * inner).toFixed(2));
      line.setAttribute("x2", (cx + Math.cos(angle) * outer).toFixed(2));
      line.setAttribute("y2", (cy + Math.sin(angle) * outer).toFixed(2));
      if (isMajor) line.classList.add("is-major");
      dialTicksGroup.appendChild(line);
    }
  }

  /* ------------------------------------------------------------------------
     Timer Core (Drift-Free via Wall-Clock End Timestamp)
     ------------------------------------------------------------------------ */
  function getModeDurationSeconds(mode) {
    return Math.max(1, Number(settings[mode]) || DEFAULT_SETTINGS[mode]) * 60;
  }

  function formatTime(secs) {
    const clamped = Math.max(0, Math.ceil(secs));
    const mins = Math.floor(clamped / 60);
    const rem = clamped % 60;
    return `${String(mins).padStart(2, "0")}:${String(rem).padStart(2, "0")}`;
  }

  function updateDisplay() {
    const formatted = formatTime(remainingSeconds);
    timerDisplay.textContent = formatted;
    timerDisplay.setAttribute("aria-label", `${formatted} remaining`);

    const progress = totalSeconds > 0 ? (totalSeconds - remainingSeconds) / totalSeconds : 0;
    const offset = RING_CIRCUMFERENCE * Math.min(1, Math.max(0, progress));
    ringProgress.style.strokeDashoffset = `${offset}`;

    const modeLabel = MODE_META[currentMode].label;
    document.title = isRunning
      ? `${formatted} — ${modeLabel}`
      : remainingSeconds < totalSeconds && remainingSeconds > 0
        ? `${formatted} (Paused) — ${modeLabel}`
        : `Pomodoro Focus Timer`;
  }

  function updateStatusLabel(text) {
    timerStatus.textContent = text;
    timerStatus.classList.toggle("is-running", isRunning);
  }

  function updateStartButton() {
    if (isRunning) {
      startPauseLabel.textContent = "Pause";
      startPauseBtn.setAttribute("aria-label", "Pause timer");
    } else if (remainingSeconds < totalSeconds && remainingSeconds > 0) {
      startPauseLabel.textContent = "Resume";
      startPauseBtn.setAttribute("aria-label", "Resume timer");
    } else {
      startPauseLabel.textContent = "Start";
      startPauseBtn.setAttribute("aria-label", "Start timer");
    }
  }

  function startTimer() {
    if (isRunning) return;
    ensureAudioContext();
    if (remainingSeconds <= 0) {
      remainingSeconds = totalSeconds;
    }

    isRunning = true;
    endTimestamp = Date.now() + remainingSeconds * 1000;
    lastWholeSecond = Math.ceil(remainingSeconds);

    updateStatusLabel(MODE_META[currentMode].active);
    updateStartButton();
    updateDisplay();

    clearInterval(tickIntervalId);
    tickIntervalId = setInterval(onTick, 200);
  }

  function pauseTimer() {
    if (!isRunning) return;
    remainingSeconds = Math.max(0, (endTimestamp - Date.now()) / 1000);
    isRunning = false;
    endTimestamp = null;
    clearInterval(tickIntervalId);
    tickIntervalId = null;

    updateStatusLabel("Paused");
    updateStartButton();
    updateDisplay();
  }

  function toggleTimer() {
    if (isRunning) {
      pauseTimer();
    } else {
      startTimer();
    }
  }

  function resetTimer() {
    pauseTimer();
    totalSeconds = getModeDurationSeconds(currentMode);
    remainingSeconds = totalSeconds;
    updateStatusLabel(MODE_META[currentMode].ready);
    updateStartButton();
    updateDisplay();
  }

  function onTick() {
    if (!isRunning) return;
    const nowRemaining = (endTimestamp - Date.now()) / 1000;

    if (nowRemaining <= 0) {
      remainingSeconds = 0;
      updateDisplay();
      handleSessionComplete();
      return;
    }

    remainingSeconds = nowRemaining;
    const whole = Math.ceil(nowRemaining);
    if (whole !== lastWholeSecond) {
      lastWholeSecond = whole;
      if (settings.tickSound && !isMuted) {
        playTick();
      }
    }
    updateDisplay();
  }

  function handleSessionComplete() {
    isRunning = false;
    endTimestamp = null;
    clearInterval(tickIntervalId);
    tickIntervalId = null;

    dialSurface.classList.remove("is-pulsing");
    void dialSurface.offsetWidth; // restart animation
    dialSurface.classList.add("is-pulsing");

    if (!isMuted && settings.chime !== "none") {
      playChime(settings.chime);
    }

    const finishedMode = currentMode;
    let nextMode = "focus";

    if (finishedMode === "focus") {
      stats = loadStats();
      stats.sessions += 1;
      stats.minutes += settings.focus;
      stats.cycleCount = (stats.cycleCount + 1) % settings.longBreakInterval;
      saveJSON(STORAGE_KEYS.stats, stats);
      renderStats();
      renderSessionDots();

      if (selectedTaskId) {
        const task = tasks.find((t) => t.id === selectedTaskId);
        if (task) {
          task.pomos = (task.pomos || 0) + 1;
          saveJSON(STORAGE_KEYS.tasks, tasks);
          renderTasks();
        }
      }

      nextMode = stats.cycleCount === 0 ? "longBreak" : "shortBreak";
      const message = nextMode === "longBreak"
        ? "Focus session complete! Time for a long break."
        : "Focus session complete! Take a short break.";
      showToast(message);
      sendNotification("Focus Complete", message);

      switchMode(nextMode, { autoStart: settings.autoStartBreaks });
    } else {
      const message = "Break is over. Ready to focus again?";
      showToast(message);
      sendNotification("Break Complete", message);

      switchMode("focus", { autoStart: settings.autoStartFocus });
    }
  }

  function skipInterval() {
    const nextMode = currentMode === "focus"
      ? ((stats.cycleCount + 1) % settings.longBreakInterval === 0 ? "longBreak" : "shortBreak")
      : "focus";
    switchMode(nextMode, { autoStart: false });
    showToast(`Switched to ${MODE_META[nextMode].label}`);
  }

  function switchMode(mode, { autoStart = false } = {}) {
    if (!MODE_META[mode]) return;
    currentMode = mode;

    clearInterval(tickIntervalId);
    tickIntervalId = null;
    isRunning = false;
    endTimestamp = null;

    totalSeconds = getModeDurationSeconds(mode);
    remainingSeconds = totalSeconds;
    lastWholeSecond = remainingSeconds;

    htmlEl.setAttribute("data-mode", mode);

    modeButtons.forEach((btn) => {
      const active = btn.dataset.mode === mode;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-selected", String(active));
    });

    modeIndicator.style.transform = `translateX(${MODE_META[mode].index * 100}%)`;
    updateFavicon();
    updateStatusLabel(MODE_META[mode].ready);
    updateStartButton();
    updateDisplay();

    if (autoStart) {
      startTimer();
    }
  }

  /* ------------------------------------------------------------------------
     Visual Helpers (Theme, Dots, Stats, Favicon, Toast)
     ------------------------------------------------------------------------ */
  function applyTheme(nextTheme) {
    theme = nextTheme;
    htmlEl.setAttribute("data-theme", theme);
    saveJSON(STORAGE_KEYS.theme, theme);
    themeToggleBtn.setAttribute(
      "aria-label",
      theme === "dark" ? "Switch to light theme" : "Switch to dark theme"
    );
    updateFavicon();
  }

  function applyMuteState(muted) {
    isMuted = Boolean(muted);
    saveJSON(STORAGE_KEYS.muted, isMuted);
    soundToggleBtn.classList.toggle("is-muted", isMuted);
    soundToggleBtn.setAttribute("aria-pressed", String(isMuted));
    soundToggleBtn.setAttribute(
      "aria-label",
      isMuted ? "Unmute completion sound" : "Mute completion sound"
    );
  }

  function updateFavicon() {
    const color = theme === "dark"
      ? MODE_META[currentMode].colorDark
      : MODE_META[currentMode].colorLight;
    const encoded = encodeURIComponent(color);
    const handColor = theme === "dark" ? "%23141311" : "%23FDFBF7";
    dynamicFavicon.href = `data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Ccircle cx='16' cy='16' r='14' fill='${encoded}'/%3E%3Cpath d='M16 9v8l5 3' stroke='${handColor}' stroke-width='2.5' stroke-linecap='round' fill='none'/%3E%3C/svg%3E`;
  }

  function renderStats() {
    statSessions.textContent = String(stats.sessions);
    const hrs = Math.floor(stats.minutes / 60);
    const mins = stats.minutes % 60;
    statMinutes.textContent = hrs > 0 ? `${hrs}h ${mins}m` : `${mins}m`;
  }

  function renderSessionDots() {
    const total = Math.max(2, Number(settings.longBreakInterval) || 4);
    const filled = stats.cycleCount % total;
    sessionDots.innerHTML = "";
    sessionDots.setAttribute(
      "aria-label",
      `${filled} of ${total} focus sessions completed before long break`
    );
    for (let i = 0; i < total; i++) {
      const dot = document.createElement("span");
      dot.className = `session-dot${i < filled ? " is-filled" : ""}`;
      dot.title = i < filled ? "Completed session" : "Upcoming session";
      sessionDots.appendChild(dot);
    }
  }

  function showToast(message) {
    toastEl.textContent = message;
    toastEl.hidden = false;
    clearTimeout(toastTimeoutId);
    toastTimeoutId = setTimeout(() => {
      toastEl.hidden = true;
    }, 3600);
  }

  /* ------------------------------------------------------------------------
     Web Audio API Synthesizer (100% Offline, No Audio Files Required)
     ------------------------------------------------------------------------ */
  function ensureAudioContext() {
    if (!audioCtx) {
      const AudioContextClass = window.AudioContext || window.webkitAudioContext;
      if (AudioContextClass) {
        audioCtx = new AudioContextClass();
      }
    }
    if (audioCtx && audioCtx.state === "suspended") {
      audioCtx.resume().catch(() => {});
    }
    return audioCtx;
  }

  function playTone(ctx, { freq, type = "sine", start, duration, gainPeak }) {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, start);

    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.exponentialRampToValueAtTime(gainPeak, start + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(start);
    osc.stop(start + duration + 0.02);
  }

  function playChime(kind, volumeOverride) {
    const ctx = ensureAudioContext();
    if (!ctx || kind === "none") return;
    const vol = ((volumeOverride ?? settings.volume) / 100) * 0.32;
    if (vol <= 0.001) return;

    const now = ctx.currentTime;
    if (kind === "bell") {
      playTone(ctx, { freq: 528, start: now, duration: 1.4, gainPeak: vol });
      playTone(ctx, { freq: 1056, start: now, duration: 0.7, gainPeak: vol * 0.3 });
      playTone(ctx, { freq: 659.25, start: now + 0.28, duration: 1.6, gainPeak: vol * 0.85 });
    } else if (kind === "chime") {
      const notes = [523.25, 659.25, 783.99];
      notes.forEach((f, idx) => {
        playTone(ctx, { freq: f, start: now + idx * 0.14, duration: 0.9, gainPeak: vol * 0.75 });
      });
    } else if (kind === "gong") {
      playTone(ctx, { freq: 220, type: "triangle", start: now, duration: 2.6, gainPeak: vol * 0.9 });
      playTone(ctx, { freq: 330, type: "sine", start: now, duration: 2.2, gainPeak: vol * 0.4 });
      playTone(ctx, { freq: 440, type: "sine", start: now, duration: 1.8, gainPeak: vol * 0.22 });
    }
  }

  function playTick() {
    const ctx = ensureAudioContext();
    if (!ctx) return;
    const vol = (settings.volume / 100) * 0.045;
    if (vol <= 0.0005) return;
    playTone(ctx, { freq: 920, type: "sine", start: ctx.currentTime, duration: 0.025, gainPeak: vol });
  }

  function sendNotification(title, body) {
    if (!settings.notifications || !("Notification" in window)) return;
    if (Notification.permission === "granted") {
      try {
        new Notification(title, { body });
      } catch {
        // Ignore notification errors in restricted contexts
      }
    }
  }

  /* ------------------------------------------------------------------------
     Tasks Management
     ------------------------------------------------------------------------ */
  function renderTasks() {
    taskList.innerHTML = "";
    const hasDone = tasks.some((t) => t.done);
    clearDoneBtn.hidden = !hasDone;

    const activeTask = tasks.find((t) => t.id === selectedTaskId && !t.done);
    if (activeTask) {
      activeTaskBanner.hidden = false;
      activeTaskText.textContent = activeTask.title;
    } else {
      selectedTaskId = null;
      activeTaskBanner.hidden = true;
    }

    tasks.forEach((task) => {
      const li = document.createElement("li");
      li.className = "task-item";
      if (task.done) li.classList.add("is-done");
      if (task.id === selectedTaskId && !task.done) li.classList.add("is-selected");

      const checkBtn = document.createElement("button");
      checkBtn.type = "button";
      checkBtn.className = "task-check";
      checkBtn.setAttribute("aria-label", task.done ? `Mark "${task.title}" incomplete` : `Complete "${task.title}"`);
      checkBtn.innerHTML = `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>`;
      checkBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        task.done = !task.done;
        if (task.done && selectedTaskId === task.id) {
          task.selected = false;
          selectedTaskId = null;
        }
        saveJSON(STORAGE_KEYS.tasks, tasks);
        renderTasks();
      });

      const titleSpan = document.createElement("span");
      titleSpan.className = "task-title";
      titleSpan.textContent = task.title;

      li.appendChild(checkBtn);
      li.appendChild(titleSpan);

      if (task.pomos > 0) {
        const pomoSpan = document.createElement("span");
        pomoSpan.className = "task-pomos";
        pomoSpan.textContent = `${task.pomos}×`;
        pomoSpan.title = `${task.pomos} completed Pomodoro${task.pomos === 1 ? "" : "s"}`;
        li.appendChild(pomoSpan);
      }

      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "task-delete";
      delBtn.setAttribute("aria-label", `Delete "${task.title}"`);
      delBtn.innerHTML = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>`;
      delBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        tasks = tasks.filter((t) => t.id !== task.id);
        if (selectedTaskId === task.id) selectedTaskId = null;
        saveJSON(STORAGE_KEYS.tasks, tasks);
        renderTasks();
      });

      li.appendChild(delBtn);

      li.addEventListener("click", () => {
        if (task.done) return;
        selectedTaskId = selectedTaskId === task.id ? null : task.id;
        tasks.forEach((t) => {
          t.selected = t.id === selectedTaskId;
        });
        saveJSON(STORAGE_KEYS.tasks, tasks);
        renderTasks();
      });

      taskList.appendChild(li);
    });
  }

  function addTask(rawText) {
    const title = rawText.trim();
    if (!title) return;
    const newTask = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      title,
      done: false,
      pomos: 0,
      selected: false,
    };
    if (!selectedTaskId) {
      newTask.selected = true;
      selectedTaskId = newTask.id;
    }
    tasks.unshift(newTask);
    saveJSON(STORAGE_KEYS.tasks, tasks);
    taskInput.value = "";
    renderTasks();
  }

  /* ------------------------------------------------------------------------
     Settings Modal
     ------------------------------------------------------------------------ */
  function openSettings() {
    inputFocusMin.value = settings.focus;
    inputShortMin.value = settings.shortBreak;
    inputLongMin.value = settings.longBreak;
    inputLongInterval.value = settings.longBreakInterval;
    toggleAutoBreaks.checked = settings.autoStartBreaks;
    toggleAutoFocus.checked = settings.autoStartFocus;
    toggleNotifications.checked = settings.notifications;
    selectChime.value = settings.chime;
    inputVolume.value = settings.volume;
    toggleTick.checked = settings.tickSound;

    settingsModal.hidden = false;
    inputFocusMin.focus();
  }

  function closeSettings() {
    settingsModal.hidden = true;
    settingsOpenBtn.focus();
  }

  function clampNumber(val, min, max, fallback) {
    const n = Math.round(Number(val));
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, n));
  }

  function saveSettings() {
    const nextSettings = {
      focus: clampNumber(inputFocusMin.value, 1, 90, DEFAULT_SETTINGS.focus),
      shortBreak: clampNumber(inputShortMin.value, 1, 30, DEFAULT_SETTINGS.shortBreak),
      longBreak: clampNumber(inputLongMin.value, 5, 60, DEFAULT_SETTINGS.longBreak),
      longBreakInterval: clampNumber(inputLongInterval.value, 2, 8, DEFAULT_SETTINGS.longBreakInterval),
      autoStartBreaks: toggleAutoBreaks.checked,
      autoStartFocus: toggleAutoFocus.checked,
      notifications: toggleNotifications.checked,
      chime: selectChime.value,
      volume: clampNumber(inputVolume.value, 0, 100, DEFAULT_SETTINGS.volume),
      tickSound: toggleTick.checked,
    };

    const durationChanged = nextSettings[currentMode] !== settings[currentMode];
    settings = nextSettings;
    saveJSON(STORAGE_KEYS.settings, settings);

    if (settings.notifications && "Notification" in window && Notification.permission === "default") {
      Notification.requestPermission().then((perm) => {
        if (perm !== "granted") {
          settings.notifications = false;
          saveJSON(STORAGE_KEYS.settings, settings);
        }
      });
    }

    if (durationChanged && !isRunning) {
      totalSeconds = getModeDurationSeconds(currentMode);
      remainingSeconds = totalSeconds;
      updateDisplay();
    }

    renderSessionDots();
    closeSettings();
    showToast("Settings saved");
  }

  /* ------------------------------------------------------------------------
     Event Binding
     ------------------------------------------------------------------------ */
  function bindEvents() {
    modeButtons.forEach((btn) => {
      btn.addEventListener("click", () => {
        const mode = btn.dataset.mode;
        if (mode !== currentMode) {
          switchMode(mode, { autoStart: false });
        }
      });
    });

    startPauseBtn.addEventListener("click", toggleTimer);
    resetBtn.addEventListener("click", resetTimer);
    skipBtn.addEventListener("click", skipInterval);

    soundToggleBtn.addEventListener("click", () => {
      applyMuteState(!isMuted);
      showToast(isMuted ? "Sound muted" : "Sound unmuted");
    });

    themeToggleBtn.addEventListener("click", () => {
      applyTheme(theme === "dark" ? "light" : "dark");
    });

    taskForm.addEventListener("submit", (e) => {
      e.preventDefault();
      addTask(taskInput.value);
    });

    clearDoneBtn.addEventListener("click", () => {
      tasks = tasks.filter((t) => !t.done);
      saveJSON(STORAGE_KEYS.tasks, tasks);
      renderTasks();
    });

    settingsOpenBtn.addEventListener("click", openSettings);
    settingsCloseBtn.addEventListener("click", closeSettings);
    settingsCancelBtn.addEventListener("click", closeSettings);
    settingsSaveBtn.addEventListener("click", saveSettings);

    settingsModal.addEventListener("click", (e) => {
      if (e.target === settingsModal) closeSettings();
    });

    testSoundBtn.addEventListener("click", () => {
      const selected = selectChime.value;
      if (selected === "none") {
        showToast("Chime is set to None");
        return;
      }
      playChime(selected, Number(inputVolume.value));
    });

    resetStatsBtn.addEventListener("click", () => {
      stats = { date: todayKey(), sessions: 0, minutes: 0, cycleCount: 0 };
      saveJSON(STORAGE_KEYS.stats, stats);
      renderStats();
      renderSessionDots();
      showToast("Today's stats cleared");
    });

    // Global keyboard shortcuts
    document.addEventListener("keydown", (e) => {
      const tag = document.activeElement?.tagName;
      const inInput = tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";

      if (e.key === "Escape" && !settingsModal.hidden) {
        closeSettings();
        return;
      }

      if (inInput || !settingsModal.hidden) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;

      const key = e.key.toLowerCase();
      if (e.code === "Space") {
        e.preventDefault();
        toggleTimer();
      } else if (key === "r") {
        resetTimer();
      } else if (key === "s") {
        skipInterval();
      } else if (key === "1") {
        switchMode("focus", { autoStart: false });
      } else if (key === "2") {
        switchMode("shortBreak", { autoStart: false });
      } else if (key === "3") {
        switchMode("longBreak", { autoStart: false });
      }
    });

    // Keep display crisp immediately when returning to the tab
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden && isRunning) {
        onTick();
      }
    });
  }

  init();
})();
