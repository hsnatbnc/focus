(() => {
  'use strict';

  /* ---------- Storage (never throws) ---------- */
  const store = {
    get(key, fallback) {
      try {
        const raw = localStorage.getItem(key);
        return raw == null ? fallback : JSON.parse(raw);
      } catch (e) { return fallback; }
    },
    set(key, value) {
      try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) { /* storage unavailable */ }
    },
    remove(key) {
      try { localStorage.removeItem(key); } catch (e) { /* ignore */ }
    }
  };

  const K = { settings: 'focus.settings', state: 'focus.state', stats: 'focus.stats', tasks: 'focus.tasks' };

  const MODES = {
    focus: { name: 'Focus', ready: 'Ready to focus', running: 'Focusing', theme: { light: '#FBEDE9', dark: '#1E0B08' } },
    short: { name: 'Short break', ready: 'Time for a short break', running: 'Short break', theme: { light: '#E5F3EE', dark: '#061915' } },
    long: { name: 'Long break', ready: 'Time for a long break', running: 'Long break', theme: { light: '#E7EEF8', dark: '#0A1224' } }
  };

  const DEFAULTS = {
    focus: 25, short: 5, long: 15, longEvery: 4,
    autoStart: false, sound: true, vibrate: true, notify: false, wakeLock: false
  };

  const LIMITS = { focus: [1, 180], short: [1, 60], long: [1, 90], longEvery: [2, 12] };

  const settings = Object.assign({}, DEFAULTS, store.get(K.settings, {}));
  for (const key of Object.keys(LIMITS)) settings[key] = clampInt(settings[key], LIMITS[key], DEFAULTS[key]);

  const durationOf = (mode) => settings[mode] * 60000;

  /* state.status: idle | running | paused. Running time is derived from endAt, never from counted ticks. */
  let state = Object.assign({
    mode: 'focus', status: 'idle', endAt: null, remainingMs: durationOf('focus'),
    durationMs: durationOf('focus'), cycle: 0, task: ''
  }, store.get(K.state, {}));
  if (!MODES[state.mode]) state.mode = 'focus';
  if (!['idle', 'running', 'paused'].includes(state.status)) state.status = 'idle';
  if (!(state.durationMs > 0)) state.durationMs = durationOf(state.mode);
  if (state.status === 'running' && !(state.endAt > 0)) state.status = 'idle';
  if (state.status === 'idle') state.remainingMs = state.durationMs;
  if (!(state.remainingMs >= 0)) state.remainingMs = state.durationMs;
  state.cycle = Math.max(0, Math.floor(Number(state.cycle) || 0));

  let stats = store.get(K.stats, null);
  if (!stats || typeof stats !== 'object' || !stats.days) stats = { days: {} };

  let tasks = loadTasks();

  const saveState = () => store.set(K.state, state);
  const saveSettings = () => store.set(K.settings, settings);
  const saveStats = () => store.set(K.stats, stats);
  const saveTasks = () => store.set(K.tasks, tasks);

  /* ---------- Helpers ---------- */
  function clampInt(v, [min, max], fallback) {
    const n = Math.round(Number(v));
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, n));
  }
  function dayKey(ts) {
    const d = new Date(ts);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }
  const nf = new Intl.NumberFormat();
  function fmtMinutes(min) {
    min = Math.round(min);
    if (min < 60) return `${nf.format(min)} min`;
    const h = Math.floor(min / 60);
    const m = min % 60;
    return m ? `${nf.format(h)} h ${m} min` : `${nf.format(h)} h`;
  }
  function fmtClock(ms) {
    const total = Math.max(0, Math.ceil(ms / 1000));
    const m = Math.floor(total / 60);
    const s = total % 60;
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  const $ = (id) => document.getElementById(id);
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

  /* ---------- Elements ---------- */
  const el = {
    time: $('time'), phase: $('phase'), arc: $('arc'), ticks: $('ticks'), cycle: $('cycle'),
    start: $('startBtn'), startLabel: $('startLabel'), reset: $('resetBtn'), skip: $('skipBtn'),
    taskInput: $('taskInput'), settingsBtn: $('settingsBtn'), settings: $('settings'),
    taskForm: $('addTaskForm'), newTask: $('newTask'), taskList: $('taskList'), taskEmpty: $('taskEmpty'), taskCount: $('taskCount'),
    todayMin: $('statTodayMin'), todaySes: $('statTodaySes'), total: $('statTotal'), chart: $('chart'),
    toast: $('toast'), wakeNote: $('wakeNote'), vibeNote: $('vibeNote'), notifNote: $('notifNote'),
    testChime: $('testChime'), clearStats: $('clearStats')
  };

  /* Dial ticks: 60 minute marks, longer every 5 */
  (function buildTicks() {
    const ns = 'http://www.w3.org/2000/svg';
    for (let i = 0; i < 60; i++) {
      const major = i % 5 === 0;
      const a = (i / 60) * Math.PI * 2;
      const r1 = major ? 144 : 146;
      const r2 = 154;
      const line = document.createElementNS(ns, 'line');
      line.setAttribute('x1', (160 + r1 * Math.cos(a)).toFixed(2));
      line.setAttribute('y1', (160 + r1 * Math.sin(a)).toFixed(2));
      line.setAttribute('x2', (160 + r2 * Math.cos(a)).toFixed(2));
      line.setAttribute('y2', (160 + r2 * Math.sin(a)).toFixed(2));
      line.setAttribute('class', major ? 'tick major' : 'tick');
      el.ticks.appendChild(line);
    }
  })();

  /* ---------- Timer core ---------- */
  function remaining(now = Date.now()) {
    if (state.status === 'running') return Math.max(0, state.endAt - now);
    return state.remainingMs;
  }

  function setMode(mode, { keepStatus = false } = {}) {
    state.mode = mode;
    state.durationMs = durationOf(mode);
    state.remainingMs = state.durationMs;
    if (!keepStatus) { state.status = 'idle'; state.endAt = null; }
  }

  function start() {
    unlockAudio();
    if (state.status === 'running') return;
    state.endAt = Date.now() + (state.status === 'paused' ? state.remainingMs : state.durationMs);
    state.status = 'running';
    saveState();
    render();
    syncWakeLock();
  }

  function pause() {
    if (state.status !== 'running') return;
    state.remainingMs = Math.max(0, state.endAt - Date.now());
    state.endAt = null;
    state.status = 'paused';
    saveState();
    render();
    syncWakeLock();
  }

  function toggle() { state.status === 'running' ? pause() : start(); }

  function reset() {
    state.status = 'idle';
    state.endAt = null;
    state.durationMs = durationOf(state.mode);
    state.remainingMs = state.durationMs;
    saveState();
    render();
    syncWakeLock();
  }

  function nextModeAfter(mode) {
    if (mode === 'focus') return state.cycle >= settings.longEvery ? 'long' : 'short';
    return 'focus';
  }

  /* Skip: move on without counting the current phase. */
  function skip() {
    unlockAudio();
    const wasRunning = state.status === 'running';
    const from = state.mode;
    if (from === 'long') state.cycle = 0;
    const next = from === 'focus' ? nextModeAfter('focus') : 'focus';
    setMode(next);
    if (settings.autoStart && wasRunning) {
      state.status = 'running';
      state.endAt = Date.now() + state.durationMs;
    }
    saveState();
    render();
    syncWakeLock();
    toast(`Skipped to ${MODES[next].name.toLowerCase()}`);
  }

  /* A phase reached zero at `endedAt`. live=false when catching up after the app was closed. */
  function complete(endedAt, live) {
    const finished = state.mode;
    if (finished === 'focus') {
      recordSession(endedAt, state.durationMs);
      state.cycle += 1;
    }
    const next = nextModeAfter(finished);
    if (finished === 'long') state.cycle = 0;
    setMode(next);
    if (settings.autoStart) {
      state.status = 'running';
      state.endAt = endedAt + state.durationMs;
    }
    saveState();
    if (live) announce(finished, next);
  }

  function catchUp() {
    let guard = 0;
    let finishedFocus = 0;
    let any = false;
    while (state.status === 'running' && state.endAt <= Date.now() && guard < 500) {
      if (state.mode === 'focus') finishedFocus++;
      complete(state.endAt, false);
      any = true;
      guard++;
    }
    if (any) {
      toast(finishedFocus
        ? `${finishedFocus === 1 ? 'A focus session' : nf.format(finishedFocus) + ' focus sessions'} finished while you were away`
        : 'Your break finished while you were away');
    }
  }

  let lastSecond = -1;
  function tick() {
    if (state.status === 'running') {
      const now = Date.now();
      if (now >= state.endAt) {
        complete(state.endAt, true);
        // If the tab slept through several phases (auto-start), settle the rest quietly.
        while (state.status === 'running' && state.endAt <= Date.now()) complete(state.endAt, false);
        render();
        syncWakeLock();
        return;
      }
      const sec = Math.ceil((state.endAt - now) / 1000);
      if (sec !== lastSecond) { lastSecond = sec; renderTime(); }
    }
  }
  setInterval(tick, 250);

  /* ---------- Stats ---------- */
  function recordSession(ts, durationMs) {
    const key = dayKey(ts);
    const day = stats.days[key] || { min: 0, sessions: 0 };
    day.min += durationMs / 60000;
    day.sessions += 1;
    stats.days[key] = day;
    saveStats();
    renderStats();
  }

  function renderStats() {
    const today = dayKey(Date.now());
    const t = stats.days[today] || { min: 0, sessions: 0 };
    el.todayMin.textContent = fmtMinutes(t.min);
    el.todaySes.textContent = nf.format(t.sessions);
    let totalMin = 0;
    let totalSes = 0;
    for (const k in stats.days) { totalMin += stats.days[k].min || 0; totalSes += stats.days[k].sessions || 0; }
    el.total.textContent = fmtMinutes(totalMin);
    el.total.title = `${nf.format(totalSes)} sessions in total`;

    const days = [];
    const base = new Date();
    base.setHours(12, 0, 0, 0);
    for (let i = 6; i >= 0; i--) {
      const d = new Date(base);
      d.setDate(base.getDate() - i);
      const k = dayKey(d.getTime());
      days.push({ date: d, min: Math.round((stats.days[k] && stats.days[k].min) || 0), today: i === 0 });
    }
    const max = Math.max(25, ...days.map((d) => d.min));
    const wd = new Intl.DateTimeFormat(undefined, { weekday: 'short' });
    const full = new Intl.DateTimeFormat(undefined, { weekday: 'long', month: 'short', day: 'numeric' });
    el.chart.innerHTML = '';
    const summary = [];
    for (const d of days) {
      const col = document.createElement('div');
      col.className = 'bar-col' + (d.today ? ' today' : '');
      const label = `${full.format(d.date)}: ${fmtMinutes(d.min)}`;
      col.title = label;
      summary.push(label);
      const val = document.createElement('span');
      val.className = 'bar-val';
      val.textContent = d.min ? nf.format(d.min) : '';
      const track = document.createElement('div');
      track.className = 'bar-track';
      const bar = document.createElement('div');
      bar.className = 'bar';
      bar.style.height = d.min ? `${Math.max(4, (d.min / max) * 100)}%` : '0';
      track.appendChild(bar);
      const day = document.createElement('span');
      day.className = 'bar-day';
      day.textContent = d.today ? 'Today' : wd.format(d.date);
      col.append(val, track, day);
      el.chart.appendChild(col);
    }
    el.chart.setAttribute('aria-label', `Focus minutes over the last 7 days. ${summary.join('. ')}.`);
  }

  /* ---------- Tasks ---------- */
  function loadTasks() {
    const saved = store.get(K.tasks, null);
    const today = dayKey(Date.now());
    if (!saved || !Array.isArray(saved.items)) return { date: today, items: [] };
    if (saved.date !== today) {
      // New day: drop finished tasks, carry unfinished ones over.
      const carried = { date: today, items: saved.items.filter((t) => !t.done) };
      store.set(K.tasks, carried);
      return carried;
    }
    return saved;
  }

  const ICON_TARGET = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="3"/></svg>';
  const ICON_X = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>';

  function renderTasks() {
    el.taskList.innerHTML = '';
    const current = (state.task || '').trim();
    for (const t of tasks.items) {
      const li = document.createElement('li');
      li.className = (t.done ? 'done' : '') + (current && t.text === current ? ' current' : '');
      li.dataset.id = t.id;

      const lab = document.createElement('label');
      lab.className = 'check';
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = !!t.done;
      cb.dataset.act = 'toggle';
      const span = document.createElement('span');
      span.className = 'text';
      span.textContent = t.text;
      lab.append(cb, span);

      const target = document.createElement('button');
      target.type = 'button';
      target.className = 'task-act target';
      target.dataset.act = 'focus';
      target.setAttribute('aria-label', `Focus on “${t.text}”`);
      target.title = 'Make this my current focus';
      target.innerHTML = ICON_TARGET;

      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'task-act';
      del.dataset.act = 'delete';
      del.setAttribute('aria-label', `Delete “${t.text}”`);
      del.innerHTML = ICON_X;

      li.append(lab, target, del);
      el.taskList.appendChild(li);
    }
    const done = tasks.items.filter((t) => t.done).length;
    el.taskCount.textContent = tasks.items.length ? `${nf.format(done)} of ${nf.format(tasks.items.length)} done` : '';
    el.taskEmpty.hidden = tasks.items.length > 0;
  }

  el.taskForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const text = el.newTask.value.trim();
    if (!text) return;
    tasks.items.push({ id: uid(), text, done: false });
    saveTasks();
    el.newTask.value = '';
    renderTasks();
  });

  el.taskList.addEventListener('change', (e) => {
    if (e.target.dataset.act !== 'toggle') return;
    const id = e.target.closest('li').dataset.id;
    const t = tasks.items.find((x) => x.id === id);
    if (!t) return;
    t.done = e.target.checked;
    saveTasks();
    renderTasks();
  });

  el.taskList.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-act]');
    if (!btn) return;
    const li = btn.closest('li');
    const idx = tasks.items.findIndex((x) => x.id === li.dataset.id);
    if (idx < 0) return;
    if (btn.dataset.act === 'delete') {
      tasks.items.splice(idx, 1);
      saveTasks();
      renderTasks();
      el.newTask.focus();
    } else if (btn.dataset.act === 'focus') {
      state.task = tasks.items[idx].text;
      el.taskInput.value = state.task;
      saveState();
      renderTasks();
      renderPhase();
      toast(`Now focusing on “${state.task}”`);
    }
  });

  el.taskInput.addEventListener('input', () => {
    state.task = el.taskInput.value;
    saveState();
    renderTasks();
    renderPhase();
  });
  el.taskInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') el.taskInput.blur(); });

  /* ---------- Rendering ---------- */
  function renderTime() {
    const ms = remaining();
    const clock = fmtClock(ms);
    el.time.textContent = clock;
    const frac = state.durationMs > 0 ? Math.min(1, ms / state.durationMs) : 0;
    el.arc.style.strokeDashoffset = String(1000 * (1 - frac));
    const name = MODES[state.mode].name;
    document.title = state.status === 'idle' ? `Focus` : `${clock} ${state.status === 'paused' ? '(paused) ' : ''}– ${name}`;
  }

  function renderPhase() {
    const m = MODES[state.mode];
    let text;
    if (state.status === 'running') text = m.running;
    else if (state.status === 'paused') text = 'Paused';
    else text = m.ready;
    el.phase.textContent = text;
  }

  function renderCycle() {
    const n = settings.longEvery;
    const done = Math.min(state.cycle, n);
    const wrap = document.createElement('div');
    wrap.className = 'dots';
    for (let i = 0; i < n; i++) {
      const dot = document.createElement('span');
      dot.className = 'dot' + (i < done ? ' filled' : (i === done && state.mode === 'focus' ? ' now' : ''));
      wrap.appendChild(dot);
    }
    const label = document.createElement('span');
    if (state.mode === 'focus') label.textContent = `Session ${nf.format(Math.min(done + 1, n))} of ${nf.format(n)}`;
    else if (state.mode === 'long') label.textContent = 'Cycle complete';
    else {
      const left = Math.max(1, n - done);
      label.textContent = `${nf.format(left)} ${left === 1 ? 'session' : 'sessions'} until a long break`;
    }
    el.cycle.replaceChildren(wrap, label);
  }

  function renderTheme() {
    document.body.dataset.mode = state.mode;
    document.body.dataset.status = state.status;
    const theme = MODES[state.mode].theme;
    const metas = document.querySelectorAll('meta[name="theme-color"]');
    metas.forEach((meta) => {
      const dark = (meta.getAttribute('media') || '').includes('dark');
      meta.setAttribute('content', dark ? theme.dark : theme.light);
    });
    document.querySelectorAll('[data-mode-btn]').forEach((b) => {
      b.setAttribute('aria-selected', String(b.dataset.modeBtn === state.mode));
    });
  }

  function render() {
    renderTheme();
    const running = state.status === 'running';
    el.startLabel.textContent = running ? 'Pause' : state.status === 'paused' ? 'Resume' : 'Start';
    el.start.setAttribute('aria-label', `${el.startLabel.textContent} timer (Space)`);
    lastSecond = -1;
    renderTime();
    renderPhase();
    renderCycle();
    renderTasks();
  }

  /* ---------- Mode tabs ---------- */
  document.querySelectorAll('[data-mode-btn]').forEach((b) => {
    b.addEventListener('click', () => {
      const mode = b.dataset.modeBtn;
      if (mode === state.mode && state.status === 'idle') return;
      setMode(mode);
      saveState();
      render();
      syncWakeLock();
    });
  });

  el.start.addEventListener('click', toggle);
  el.reset.addEventListener('click', reset);
  el.skip.addEventListener('click', skip);

  /* ---------- Keyboard shortcuts ---------- */
  document.addEventListener('keydown', (e) => {
    if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
    if (el.settings.open) return;
    const t = e.target;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
    if (e.code === 'Space' || e.key === ' ') {
      if (t && t.tagName === 'BUTTON') return; // let buttons handle their own activation
      e.preventDefault();
      toggle();
    } else if (e.key === 'r' || e.key === 'R') {
      e.preventDefault();
      reset();
    } else if (e.key === 's' || e.key === 'S') {
      e.preventDefault();
      skip();
    }
  });

  /* ---------- Sound (Web Audio, no files) ---------- */
  let audioCtx = null;
  function unlockAudio() {
    try {
      if (!audioCtx) {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return;
        audioCtx = new AC();
      }
      if (audioCtx.state === 'suspended') audioCtx.resume();
    } catch (e) { /* no audio */ }
  }

  function chime() {
    unlockAudio();
    if (!audioCtx) return;
    const ctx = audioCtx;
    const now = ctx.currentTime + 0.05;
    const master = ctx.createGain();
    master.gain.value = 0.32;
    master.connect(ctx.destination);
    // A soft three-note bell: each note is a sine with a quiet overtone and a long decay.
    const notes = [880, 1108.73, 1318.51];
    notes.forEach((f, i) => {
      const t = now + i * 0.22;
      [[f, 1], [f * 2.76, 0.12]].forEach(([freq, level]) => {
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.value = freq;
        g.gain.setValueAtTime(0.0001, t);
        g.gain.exponentialRampToValueAtTime(level, t + 0.015);
        g.gain.exponentialRampToValueAtTime(0.0001, t + 1.6);
        osc.connect(g).connect(master);
        osc.start(t);
        osc.stop(t + 1.7);
      });
    });
  }

  /* ---------- Notifications ---------- */
  const canNotify = 'Notification' in window;
  function notify(title, body) {
    if (!settings.notify || !canNotify || Notification.permission !== 'granted') return;
    const opts = { body, icon: './icons/icon-192.png', badge: './icons/icon-192.png', tag: 'focus-phase', renotify: true };
    const fallback = () => { try { new Notification(title, opts); } catch (e) { /* not allowed here */ } };
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.getRegistration()
        .then((reg) => (reg && reg.showNotification ? reg.showNotification(title, opts) : fallback()))
        .catch(fallback);
    } else {
      fallback();
    }
  }

  function announce(finished, next) {
    if (settings.sound) chime();
    if (settings.vibrate && navigator.vibrate) { try { navigator.vibrate([180, 90, 180, 90, 320]); } catch (e) { /* ignore */ } }
    const title = finished === 'focus' ? 'Focus session complete' : 'Break is over';
    const nextText = settings.autoStart ? `${MODES[next].name} has started.` : `Up next: ${MODES[next].name.toLowerCase()}.`;
    const task = finished === 'focus' && state.task.trim() ? `Nice work on “${state.task.trim()}”. ` : '';
    notify(title, task + nextText);
    toast(`${title}. ${nextText}`);
  }

  /* ---------- Wake lock ---------- */
  const canWake = 'wakeLock' in navigator;
  let wakeLock = null;
  let wakePending = false;
  async function syncWakeLock() {
    if (!canWake) return;
    const want = settings.wakeLock && state.status === 'running' && document.visibilityState === 'visible';
    if (want && !wakeLock && !wakePending) {
      wakePending = true;
      try {
        wakeLock = await navigator.wakeLock.request('screen');
        wakeLock.addEventListener('release', () => { wakeLock = null; });
      } catch (e) { wakeLock = null; }
      wakePending = false;
      if (!(settings.wakeLock && state.status === 'running') && wakeLock) { wakeLock.release().catch(() => {}); wakeLock = null; }
    } else if (!want && wakeLock) {
      try { await wakeLock.release(); } catch (e) { /* ignore */ }
      wakeLock = null;
    }
  }

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      catchUp();
      tick();
      render();
      renderStats();
    }
    syncWakeLock();
  });
  window.addEventListener('pageshow', () => { tick(); render(); });

  /* ---------- Settings sheet ---------- */
  const inputs = document.querySelectorAll('[data-setting]');
  function fillSettings() {
    inputs.forEach((inp) => {
      const key = inp.dataset.setting;
      if (inp.type === 'checkbox') inp.checked = !!settings[key];
      else inp.value = settings[key];
    });
    const wake = document.querySelector('[data-setting="wakeLock"]');
    wake.disabled = !canWake;
    el.wakeNote.textContent = canWake ? '' : 'Not supported in this browser';
    const vibe = document.querySelector('[data-setting="vibrate"]');
    vibe.disabled = !navigator.vibrate;
    el.vibeNote.textContent = navigator.vibrate ? '' : 'Not supported on this device';
    const notif = document.querySelector('[data-setting="notify"]');
    if (!canNotify) {
      notif.disabled = true;
      el.notifNote.textContent = 'Not supported in this browser';
    } else if (Notification.permission === 'denied') {
      el.notifNote.textContent = 'Blocked. Allow notifications in your browser’s site settings.';
    } else {
      el.notifNote.textContent = '';
    }
  }

  function applyDurationChange(key) {
    // Update the current phase only if it hasn't started yet.
    if (key === state.mode && state.status === 'idle') {
      state.durationMs = durationOf(state.mode);
      state.remainingMs = state.durationMs;
      saveState();
    }
  }

  inputs.forEach((inp) => {
    const key = inp.dataset.setting;
    if (inp.type === 'checkbox') {
      inp.addEventListener('change', async () => {
        if (key === 'notify' && inp.checked) {
          if (!canNotify) { inp.checked = false; return; }
          let perm = Notification.permission;
          if (perm === 'default') {
            try { perm = await Notification.requestPermission(); } catch (e) { perm = 'denied'; }
          }
          if (perm !== 'granted') {
            inp.checked = false;
            settings.notify = false;
            saveSettings();
            fillSettings();
            toast('Notifications are blocked. Allow them in your browser’s site settings.');
            return;
          }
        }
        if (inp.checked) unlockAudio();
        settings[key] = inp.checked;
        saveSettings();
        fillSettings();
        if (key === 'wakeLock') syncWakeLock();
      });
    } else {
      const commit = () => {
        const v = clampInt(inp.value, LIMITS[key], settings[key]);
        inp.value = v;
        if (v === settings[key]) return;
        settings[key] = v;
        saveSettings();
        applyDurationChange(key);
        render();
      };
      inp.addEventListener('change', commit);
      inp.addEventListener('blur', commit);
    }
  });

  el.settingsBtn.addEventListener('click', () => {
    fillSettings();
    if (typeof el.settings.showModal === 'function') el.settings.showModal();
    else el.settings.setAttribute('open', '');
  });
  el.settings.addEventListener('click', (e) => { if (e.target === el.settings) el.settings.close(); });
  el.settings.addEventListener('close', () => {
    // Commit any number field still being edited.
    inputs.forEach((inp) => { if (inp.type === 'number') inp.dispatchEvent(new Event('change')); });
    el.settingsBtn.focus();
  });

  el.testChime.addEventListener('click', () => chime());
  el.clearStats.addEventListener('click', () => {
    if (!window.confirm('Clear all focus statistics on this device? This can’t be undone.')) return;
    stats = { days: {} };
    saveStats();
    renderStats();
    toast('Statistics cleared');
  });

  /* ---------- Toast ---------- */
  let toastTimer = null;
  function toast(msg) {
    el.toast.textContent = msg;
    el.toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.toast.classList.remove('show'), 3600);
  }

  /* ---------- Boot ---------- */
  el.taskInput.value = state.task || '';
  catchUp();
  try {
    const params = new URLSearchParams(location.search);
    if (params.get('start') === 'focus' && state.status !== 'running') {
      setMode('focus');
      start();
      history.replaceState(null, '', location.pathname);
    }
  } catch (e) { /* ignore */ }
  render();
  renderStats();
  syncWakeLock();
  requestAnimationFrame(() => requestAnimationFrame(() => document.body.classList.add('ready')));

  // Refresh "today" at midnight-ish boundaries.
  let lastDay = dayKey(Date.now());
  setInterval(() => {
    const d = dayKey(Date.now());
    if (d !== lastDay) {
      lastDay = d;
      tasks = loadTasks();
      renderTasks();
      renderStats();
    }
  }, 60000);

  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    });
  }
})();
