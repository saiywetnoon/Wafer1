/* ============================================================
   FRYING PAN TIMERS — 3 independent parallel pan timers
   ------------------------------------------------------------
   Module  : window.PanTimers — self-contained classic script
             (matches the js/ module convention of this project).
   Used by : index.html → <section id="tab-timers">. The generic
             .tab-btn handler in js/helpers.js auto-wires the tab;
             this module registers its own tab-click + keyboard +
             mouse listeners, so no other file needs to change.

   Features (per requirement):
   1. ISOLATED STATE — 3 pans, each holding its own duration,
      remaining, endAt (wall-clock) and stage. A single tick loop
      steps each pan from its OWN endAt, so the pans run in
      parallel and can never interfere with each other.
   2. INPUT TRIGGERS — each pan supports mouse (click card or the
      on-card buttons to run/pause, right-click / middle-click to
      reset) AND a unique keyboard shortcut:
        key "1" / "2" / "3"  → run/pause that pan
        Shift+1 / 2 / 3      → reset that pan
      (shortcuts are ignored while typing in an input).
   3. MULTI-STEP CHECKPOINTS (fire-once per batch) — the workflow is:
        0:00–0:50   heating with the lid closed (no alerts yet)
            0:50    stage 1/2  "Open lid & fold margins (3/4 temp)" —
                     after folding, close the lid back ("Close back /
                     prep next roll"), then heat for the final 20 s
        0:50–1:10   final 20 s of heating (lid closed)
            0:00    stage 3  done — "Rolls ready — lift lid & roll!"
      Each fires a high-visibility alert: flashing card state,
      global alert strip, browser-tab title, optional Web-Audio
      beeps and an app toast.
   4. VISUAL DISTINCTION — each pan has its own accent theme
      (sky / orange / violet) plus amber and red flashing warning
      states that are obvious from across the room.
   5. INTEGRATION — lenient persistence (localStorage) so a refresh
      or background tab never drifts: running pans are stored as a
      wall-clock endAt and recomputed on load.
   6. PER-PAN TIMING & ROLLS — in ⚙ Settings each pan can keep
      its OWN duration (fold + final) and its OWN Rolls
      via settings.panOverrides — everything is set by the user. The
      card's duration dropdown is always anchored on that pan's own
      total so a selection and the pan's real checkpoints never
      disagree.
   7. AUTOMATIC ROLL COUNT → PRODUCTION — when a timer finishes,
      the pan counts the Rolls you set for it and (with
      settings.autoReport, on by default) reports them straight into
      the Production panel (quietly, merged into the batch you're
      producing — the Production form's date, so a pan that finishes
      after 0:00 keeps counting into that same batch and never opens
      a new day's row; once). Bags are NEVER per-round: they are
      counted from packs of FULL SETS of rolls (rolls ÷ "Rolls per
      bag", floor) in the ledger. Manually resetting a finished pan
      cancels its pending count so nothing can ever be double-reported.
   ============================================================ */
(function () {
  'use strict';

  /* ---------- Config ---------- */
  var STORAGE_KEY = 'panTimers_v1';
  var STORAGE_VERSION = 3;
  var TICK_MS = 200;                  // UI refresh; accuracy from endAt, not ticks

  /* Pan-timer state is scoped per workspace/account, so two logins (or the
     multi-company flow) on one device never share each other's cooking state.
     Old global-key data is still read as a fallback so a refresh upgrade keeps
     running timers.

     CRITICAL: the scope is normally decided by companyBootstrap(), which runs
     only AFTER the async Supabase session restore — but this module initialises
     at DOMContentLoaded, BEFORE that. Using the in-memory ACTIVE_COMPANY there
     made panStorageKey() return '..._default' on every page load, so signed-in
     users' timers (saved under '..._acct-<email>') were never found and RESET
     on each refresh. The persisted active-workspace pointer (ACTIVE_COMPANY_KEY,
     written synchronously by companyBootstrap on every boot/login) is available
     immediately at DOMContentLoaded, so read the scope from it first. */
  function panStorageKey() {
    try {
      var scope = null;
      try {
        if (typeof getActiveCompanyId === 'function') {
          var id = getActiveCompanyId();
          if (id) scope = String(id);
        }
      } catch (e) { scope = null; }
      if (!scope && typeof ACTIVE_COMPANY !== 'undefined' && ACTIVE_COMPANY && ACTIVE_COMPANY.id) scope = String(ACTIVE_COMPANY.id);
      return STORAGE_KEY + '_' + (scope || 'default');
    } catch (e) { return STORAGE_KEY; }
  }
  function panReadRaw() {
    var k = panStorageKey();
    var raw = null;
    try { raw = localStorage.getItem(k); } catch (e) { raw = null; }
    if (raw === null && k !== STORAGE_KEY) { try { raw = localStorage.getItem(STORAGE_KEY); } catch (e) { raw = null; } }
    return raw;
  }

  /* Default settings + live (mutable) settings object. Everything adjustable
     from the ⚙ Fry Timer Settings panel lives here and is persisted.
     - panOverrides lets EACH pan keep its own timing (fold/final) and its own
       rolls-per-batch. Pans with no override simply follow the global values.
     - autoReport: when a pan finishes, its configured roll count is counted
       automatically and reported straight into the Production panel. */
  /* Default rolls-per-bag packing rule: falls back to 5 when config.js hasn't
     defined the DEFAULT_ROLLS_PER_BAG constant (e.g. standalone test harnesses). */
  function defaultRollsPerBag() { return (typeof DEFAULT_ROLLS_PER_BAG !== 'undefined') ? DEFAULT_ROLLS_PER_BAG : 5; }

  var SETTINGS_DEFAULTS = {
    fold: 50,     // seconds of heating before "Open lid & fold margins" fires
    final: 20,    // seconds of heating after the lid is closed back
    panCount: 3,  // number of independent frying pans (1–9, scalable production lines)
    volume: 75,   // beep volume (%)
    beep: true,   // Web-Audio beeps on checkpoints
    toast: true,  // app toast messages
    title: true,  // flash the browser-tab title
    nav: true,    // flash the Fry Timers menu button
    vibrate: true,             // mobile vibration on checkpoints
    rollsPerBatch: 1,          // Rolls a finished pan counts per round — YOU set
                               // this (global here, or per-pan). Reported to
                               // Production as pieces. 1 round = THIS many rolls.
    rollsPerBag: 5,            // packing rule: only FULL sets of rolls are a bag.
                               // 16 rolls ÷ 5 = 3 bags (floor). Bags are counted
                               // ONLY from these full sets, never per round.
    autoReport: true,          // finished batches auto-log to the Production panel
    panEnergyRatePerSec: 1/300,// electricity units per second of pan running
    panPackagingPerBag: 1,     // packaging units per full-set bag produced
    panOverrides: {}           // { panId: { fold, final, rolls } } per-pan
                               // timing, rolls, all set by you
  };
  var settings = normalizeSettings(SETTINGS_DEFAULTS);

  // Optional pan "runs" (feature 2): after a pan finishes a batch you can log
  // it to production from the timers screen. Keyed by pan id (dynamic).
  var runPieces = {};
  // The production date each pending run was finished on (captured at markRun).
  // A batch made at night keeps counting into the batch the user was producing,
  // even after the calendar flips to a new day at 0:00 — the report date is
  // never re-assigned to whatever "today" is when the run is finally logged.
  var runDates = {};
  // Pans whose finished batch was already auto-reported to Production (live
  // session guard; persisted in each saved pan as `reported` so a refresh can
  // never double-count a finished batch).
  var reportedRun = {};

  // Extra seconds offered around a pan's own total in its duration dropdown.
  // The dropdown is always anchored on THAT pan's effective fold + final so a
  // selection is compatible with the pan's own timing (never a mismatch).
  var DURATION_STEPS = [0, 15, 30, 45, 60];

  function settingsTotal() { return settings.fold + settings.final; }

  /* Per-pan overrides: { fold, final, rolls } or null when the pan follows the
     global settings. */
  function panOverride(id) {
    return (settings.panOverrides && settings.panOverrides[id]) || null;
  }

  /* Effective fold/final for a pan: its own override when set, else global. */
  function getTimeoutSettings(pan) {
    var o = panOverride(pan.id);
    if (o && (o.fold > 0 || o.final > 0)) return { fold: o.fold, final: o.final };
    return { fold: settings.fold, final: settings.final };
  }
  function getTimeoutSettingsForId(id) {
    var o = panOverride(id);
    if (o && (o.fold > 0 || o.final > 0)) return { fold: o.fold, final: o.final };
    return { fold: settings.fold, final: settings.final };
  }

  /* Rolls this pan counts per finished batch (its own override or the global
     default). This is what gets reported to the Production panel as pieces. */
  function rollsFor(id) {
    var o = panOverride(id);
    if (o && typeof o.rolls === 'number' && o.rolls > 0) return o.rolls;
    return settings.rollsPerBatch;
  }

  function setOverride(id, data) {
    settings.panOverrides = settings.panOverrides || {};
    settings.panOverrides[id] = Object.assign({}, settings.panOverrides[id] || {}, data);
  }

  function removeOverride(id) {
    if (settings.panOverrides) delete settings.panOverrides[id];
  }

  /* Dropdown options for ONE pan, always anchored on that pan's own effective
     total so the selection matches its actual timing (fold + final). */
  function durationOptions(pan) {
    var t = getTimeoutSettings(pan);
    var base = t.fold + t.final;
    var list = [base];
    DURATION_STEPS.forEach(function (step) {
      if (step) { var v = base + step; if (list.indexOf(v) === -1) list.push(v); }
    });
    var lower = base - 15;
    if (lower >= 10 && list.indexOf(lower) === -1) list.push(lower);
    // The pan's current total is always selectable so a restored pan is never
    // left without its own value in the list.
    if (pan.duration > 0 && list.indexOf(pan.duration) === -1) list.push(pan.duration);
    list.sort(function (a, b) { return a - b; });
    return list;
  }
  function normalizeSettings(raw) {
    var s = raw || {};
    function num(v, lo, hi, dflt) {
      var n = parseInt(v, 10);
      if (isNaN(n)) return dflt;
      return Math.max(lo, Math.min(hi, n));
    }
    /* Per-pan overrides survive a settings save: only rows the user explicitly
       customised are kept (fold / final / rolls — bags are NEVER per-round). */
    var overrides = {};
    if (s.panOverrides && typeof s.panOverrides === 'object') {
      Object.keys(s.panOverrides).forEach(function (id) {
        var o = s.panOverrides[id] || {};
        var fold = num(o.fold, 5, 600, SETTINGS_DEFAULTS.fold);
        var fin = num(o.final, 1, 300, SETTINGS_DEFAULTS.final);
        var rolls = num(o.rolls, 1, 500, (SETTINGS_DEFAULTS.rollsPerBatch != null ? SETTINGS_DEFAULTS.rollsPerBatch : 1));
        if (o && typeof o === 'object' && (o.fold !== undefined || o.final !== undefined || o.rolls !== undefined)) {
          overrides[id] = { fold: fold, final: fin, rolls: rolls };
        }
      });
    }
    return {
      fold: num(s.fold, 5, 600, SETTINGS_DEFAULTS.fold),
      final: num(s.final, 1, 300, SETTINGS_DEFAULTS.final),
      panCount: num(s.panCount, 1, 9, SETTINGS_DEFAULTS.panCount),
      volume: num(s.volume, 0, 100, SETTINGS_DEFAULTS.volume),
      beep: s.beep !== false,
      toast: s.toast !== false,
      title: s.title !== false,
      nav: s.nav !== false,
      vibrate: s.vibrate !== false,
      rollsPerBatch: num(s.rollsPerBatch, 1, 500, (SETTINGS_DEFAULTS.rollsPerBatch != null ? SETTINGS_DEFAULTS.rollsPerBatch : 1)),
      rollsPerBag: num(s.rollsPerBag, 1, 100, (SETTINGS_DEFAULTS.rollsPerBag || defaultRollsPerBag())),
      autoReport: s.autoReport !== false,
      panEnergyRatePerSec: num(s.panEnergyRatePerSec, 0, 10, SETTINGS_DEFAULTS.panEnergyRatePerSec),
      panPackagingPerBag: num(s.panPackagingPerBag, 0, 100, SETTINGS_DEFAULTS.panPackagingPerBag),
      panOverrides: overrides
    };
  }

  var MSG = {
    1: 'Open lid & fold margins (3/4 temp)',
    2: 'Close back / prep next roll',
    3: 'Rolls ready — lift lid & roll!'
  };

  var PAN_THEMES = ['sky', 'amber', 'violet', 'emerald', 'rose', 'cyan', 'lime', 'purple', 'orange'];
  var PAN_ACCENTS = ['#38BDF8', '#F59E0B', '#A78BFA', '#34D399', '#FB7185', '#22D3EE', '#A3E635', '#C084FC', '#FB923C'];
  /* Unique per-pan blueprints for the configured number of pans. Each pan gets
     its own accent theme + digit key (1–9) so the UIs are visually distinct and
     each pan keeps a unique keyboard shortcut. */
  function buildPanConfigs() {
    var count = Math.max(1, Math.min(9, settings.panCount || SETTINGS_DEFAULTS.panCount));
    var out = [];
    for (var i = 0; i < count; i++) {
      out.push({
        id: 'pan' + (i + 1),
        name: 'Pan ' + (i + 1),
        key: String(i + 1),
        code: 'Digit' + (i + 1),
        theme: PAN_THEMES[i] || PAN_THEMES[0],
        accent: PAN_ACCENTS[i] || PAN_ACCENTS[i % PAN_ACCENTS.length]
      });
    }
    return out;
  }

  var BANNER_BASE = 'mt-3 w-full px-4 py-3 rounded-xl text-center font-extrabold text-lg tabular-nums';

  /* ---------- Module state (private — nothing leaks to the app scope) ---------- */
  var pans = [];
  var els = {};
  var audioCtx = null;
  var ticker = null;
  var root = null;
  var baseTitle = document.title;

  /* ---------- Production cost tracking from fry timers ----------   
     Electricity is consumed by TIME while a pan runs (units per second).
     Packaging is consumed by COUNT when a pan finishes (units per bag).
     Both are added to the active production batch's usage so they count
     toward the day's production cost alongside recipe ingredients. */
  var panEnergyUnits = {};      // panId -> accumulated electricity units (time-based)
  var panPackagingUnits = {};   // panId -> accumulated packaging units (count-based)
  var panLastStart = {};        // panId -> wall-clock ms when the pan started running

  function panEnergyRatePerSec() {
    // 1 unit of electricity per 300 seconds (5 min) of pan running time.
    // Override via settings.panEnergyRate if you want a different rate.
    return (settings.panEnergyRatePerSec != null && settings.panEnergyRatePerSec > 0)
      ? settings.panEnergyRatePerSec
      : 1 / 300;
  }
  function panPackagingPerBag() {
    return (settings.panPackagingPerBag != null && settings.panPackagingPerBag > 0)
      ? settings.panPackagingPerBag
      : 1;
  }

  /* Accumulate electricity for the time a pan has been running since its last
     start timestamp. Call this whenever a pan stops or pauses. */
  function accumulateEnergy(pan, now) {
    var start = panLastStart[pan.id];
    if (!pan.running || !start) return;
    var seconds = Math.max(0, (now - start) / 1000);
    if (seconds <= 0) return;
    panEnergyUnits[pan.id] = (panEnergyUnits[pan.id] || 0) + seconds * panEnergyRatePerSec();
    panLastStart[pan.id] = now;   // keep ticking from now while still running
  }

  /* When a pan finishes, convert its finished rolls into packaging units
     (1 unit per full-set bag) and flush any remaining running energy. */
  function flushPanCosts(pan) {
    var now = Date.now();
    accumulateEnergy(pan, now);
    var rolls = runPieces[pan.id] || 0;
    var rpb = settings.rollsPerBag || defaultRollsPerBag();
    var bags = rpb > 0 ? Math.floor(rolls / rpb) : 0;
    panPackagingUnits[pan.id] = (panPackagingUnits[pan.id] || 0) + (bags * panPackagingPerBag());
  }

  /* Build the cost-article usage (Electricity + Packaging) for a finished pan,
     merged on top of the current form usage so recipe ingredients are kept. */
  function panCostUsage(panId) {
    var usage = {};
    var energy = panEnergyUnits[panId] || 0;
    if (energy > 0) usage['Electricity'] = Math.round(energy * 100) / 100;
    var pkg = panPackagingUnits[panId] || 0;
    if (pkg > 0) usage['Packaging'] = Math.round(pkg * 100) / 100;
    return usage;
  }

  /* ---------- Small helpers ---------- */
  function fmtTime(sec) {
    sec = Math.max(0, Math.ceil(sec));
    var m = Math.floor(sec / 60);
    var s = sec % 60;
    return m + ':' + (s < 10 ? '0' + s : s);
  }

  function escapeHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      if (c === '&') return '&amp;';
      if (c === '<') return '&lt;';
      if (c === '>') return '&gt;';
      if (c === '"') return '&quot;';
      return '&#39;';
    });
  }

  function findPan(id) {
    for (var i = 0; i < pans.length; i++) if (pans[i].id === id) return pans[i];
    return null;
  }

  function closestCard(node) {
    while (node && node !== root) {
      if (node.classList && node.classList.contains('pan-card')) return node;
      node = node.parentNode;
    }
    return null;
  }

  /* ---------- Factory — one fully isolated timer per pan ---------- */
  function createPan(cfg) {
    var t = getTimeoutSettingsForId(cfg.id);
    var dur = t.fold + t.final;
    return {
      id: cfg.id,
      name: cfg.name,
      key: cfg.key,
      code: cfg.code,
      theme: cfg.theme,
      accent: cfg.accent,
      duration: dur,
      remaining: dur,
      running: false,
      endAt: 0,     // wall-clock ms at which this pan hits 0
      stage: 0      // 0 none · 1 fold (long batch) · 2 fold+close/prep or close/prep · 3 done
    };
  }

  /* ---------- Pure per-pan step (kept pure for easy verification) ----------
     Advances one pan against the wall clock. Returns true when a checkpoint
     event fired so callers can trigger the high-visibility alert.

     Timeline (user workflow) for the default 70 s batch:
       0:00–0:50  heating (lid closed)             → no alerts
       0:50       "Open lid & fold margins (3/4 temp)" → fold, close back
       0:50–1:10  final 20 s heating               → "Close back / prep next roll"
       1:10       done                             → "Rolls ready — lift lid & roll!"
     For batches longer than 70 s the fold still fires at 50 s elapsed and
     "Close back / prep next roll" fires as its own alert at 20 s remaining. */
  function stepPan(pan, now) {
    if (!pan.running || !pan.endAt) return false;
    var prev = pan.remaining;
    pan.remaining = Math.max(0, Math.ceil((pan.endAt - now) / 1000));
    if (pan.remaining === prev) return false;
    const t = getTimeoutSettings(pan);   // presets can override fold/final per pan

    if (pan.remaining <= 0) {
      pan.running = false;
      if (pan.stage !== 3) { pan.stage = 3; return true; }
      return false;
    }

    // Fold checkpoint: fires when t.fold s have ELAPSED
    // (remaining <= duration - fold). Short batches jump straight to stage 2
    // with a combined instruction because the fold happens inside the
    // final-heat window (e.g. 70 s batch → fold at 20 s left).
    var foldDue = pan.stage < 1 && pan.duration > t.fold &&
                  pan.remaining <= pan.duration - t.fold;
    if (foldDue) {
      pan.stage = (pan.remaining <= t.final) ? 2 : 1;
      return true;
    }

    // "Close back / prep next roll" — separate alert with t.final s
    // remaining, only after the fold checkpoint fired on a longer batch.
    if (pan.stage === 1 && pan.remaining <= t.final) { pan.stage = 2; return true; }
    return false;
  }

  /* ---------- Controls (each is per-pan; pans never share state) ---------- */
  function startPan(pan) {
    if (pan.running) return;
    if (pan.stage === 3 || pan.remaining <= 0) { pan.remaining = pan.duration; pan.stage = 0; reportedRun[pan.id] = false; }
    if (pan.remaining == null || pan.remaining <= 0) pan.remaining = pan.duration;
    pan.running = true;
    pan.endAt = Date.now() + pan.remaining * 1000;
    panLastStart[pan.id] = Date.now();   // start counting electricity from now
    ensureTick();
    save();
    paintPan(pan);
    updateGlobalBanner();
  }

  function pausePan(pan) {
    if (!pan.running) return;
    accumulateEnergy(pan, Date.now());
    pan.running = false;
    pan.remaining = Math.max(0, Math.ceil((pan.endAt - Date.now()) / 1000));
    pan.endAt = 0;
    delete panLastStart[pan.id];
    save();
    paintPan(pan);
    stopTickIfIdle();
    updateGlobalBanner();
  }

  function togglePan(pan) {
    if (pan.running) pausePan(pan); else startPan(pan);
  }

  function resetPan(pan) {
    pan.running = false;
    pan.endAt = 0;
    pan.remaining = pan.duration;
    pan.stage = 0;
    // Resetting a finished pan cancels its pending batch-log count so a manual
    // reset can never double-report a batch that isn't actually being counted.
    reportedRun[pan.id] = false;
    runPieces[pan.id] = 0;
    delete runDates[pan.id];
    save();
    paintPan(pan);
    stopTickIfIdle();
    updateGlobalBanner();
  }

  function applyDuration(pan, sec) {
    if (!sec || sec <= 0 || pan.running) return;   // never change mid-batch
    // A dropdown selection changes THIS pan's own duration. Keep the fold/final
    // split proportional to its current timing and store it as a per-pan
    // override so the pan card, the settings panel and the pan's checkpoints
    // always agree (the dropdown is then fully compatible with the timing).
    var t = getTimeoutSettings(pan);
    var oldTotal = (t.fold + t.final) || 1;
    var fold = Math.max(1, Math.round(t.fold * sec / oldTotal));
    var final = Math.max(1, sec - fold);
    setOverride(pan.id, { fold: fold, final: final, rolls: rollsFor(pan.id) });
    pan.duration = sec;
    pan.remaining = sec;
    pan.stage = 0;
    save();
    paint();
  }

  /* ---------- Tick loop ---------- */
  function ensureTick() { if (!ticker) ticker = setInterval(tick, TICK_MS); }

  function stopTickIfIdle() {
    if (!pans.length) return;
    for (var i = 0; i < pans.length; i++) if (pans[i].running) return;
    clearInterval(ticker);
    ticker = null;
  }

  function tick() {
    var now = Date.now();
    pans.forEach(function (pan) {
      // Accumulate electricity for every second this pan is running.
      if (pan.running && panLastStart[pan.id]) {
        accumulateEnergy(pan, now);
      }
      if (stepPan(pan, now)) {
        triggerAlert(pan, pan.stage);   // toast + beep + save + flash + banner
      } else {
        paintPan(pan);
      }
      // When a pan reaches DONE, flush its costs (energy + packaging) into
      // the day's production usage, then count + auto-report the rolls.
      if (pan.stage === 3 && !pan.running) {
        flushPanCosts(pan);
        markRun(pan);
        autoReportDone(pan);   // auto-counted rolls → Production panel
      }
    });
    renderRunSummary();
    wireRunSummary();
    updateGlobalBanner();
    stopTickIfIdle();
  }

  /* ---------- High-visibility alert ---------- */
  /* The exact instruction text for a pan's current stage. On batches of
     70 s or less the fold happens inside the final-20s window, so the one
     alert combines both instructions. */
  function stageMessage(pan) {
    var t = getTimeoutSettings(pan);
    if ((pan.stage === 1 || pan.stage === 2) && pan.duration <= (t.fold + t.final)) {
      return MSG[1] + ' — ' + MSG[2];
    }
    return MSG[pan.stage] || '';
  }

  function triggerAlert(pan, stage) {
    paintPan(pan);
    updateGlobalBanner();
    if (settings.toast && window.showToast) {
      var type = stage === 3 ? 'error' : 'info';
      showToast(pan.name + ' · ' + stageMessage(pan), type);
    }
    beepFor(stage);
    if (settings.vibrate && typeof navigator !== 'undefined' && navigator.vibrate) {
      try { navigator.vibrate(stage === 3 ? [200, 100, 200] : 150); } catch (e) { /* best-effort */ }
    }
    save();
  }

  function alertSummary() {
    var list = [];
    pans.forEach(function (p) {
      if (p.stage > 0) list.push({ name: p.name, pan: p, severity: p.stage });
    });
    if (!list.length) return null;
    var sev = 0;
    list.forEach(function (x) { if (x.severity > sev) sev = x.severity; });
    return {
      text: list.map(function (x) { return x.name + ' — ' + stageMessage(x.pan); }).join('   ·   '),
      severity: sev
    };
  }

  function updateGlobalBanner() {
    var banner = document.getElementById('panAlertBanner');
    var nav = document.querySelector('[data-tab="timers"]');
    var summary = alertSummary();
    if (!summary) {
      if (banner) banner.className = BANNER_BASE + ' hidden';
      if (nav) nav.classList.remove('pan-nav-alert');
      if (document.title !== baseTitle) document.title = baseTitle;
      return;
    }
    if (banner) {
      banner.className = BANNER_BASE + ' pan-banner-' + summary.severity;
      banner.textContent = '⚠ ' + summary.text;
    }
    if (nav && settings.nav) nav.classList.add('pan-nav-alert');
    if (settings.title) document.title = (summary.severity === 3 ? '⏰ ' : '⚠ ') + summary.text;
  }

  /* ---------- Sound (Web Audio; best-effort) ---------- */
  function beepFor(stage) {
    if (!settings.beep) return;
    try {
      var AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      if (!audioCtx) audioCtx = new AC();
      if (audioCtx.state === 'suspended') audioCtx.resume();
      var seq = stage === 3 ? [[1245, 0.30], [1245, 0.30], [1245, 0.45]]
        : stage === 2 ? [[1046, 0.16], [880, 0.16], [1046, 0.24]]
        : [[880, 0.14], [660, 0.20]];
      seq.forEach(function (note, i) {
        var t = audioCtx.currentTime + i * 0.24;
        var osc = audioCtx.createOscillator();
        var gain = audioCtx.createGain();
        osc.type = 'square';
        osc.frequency.value = note[0];
        var vol = Math.max(0.05, settings.volume / 100);
        gain.gain.setValueAtTime(0.0001, t);
        gain.gain.exponentialRampToValueAtTime(0.2 * vol, t + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, t + note[1]);
        osc.connect(gain);
        gain.connect(audioCtx.destination);
        osc.start(t);
        osc.stop(t + note[1] + 0.03);
      });
    } catch (e) { /* audio is best-effort — never break the kitchen timer */ }
  }

  /* ---------- Rendering ---------- */
  function cardHtml(pan) {
    var durOpts = durationOptions(pan).map(function (d) {
      return '<option value="' + d + '"' + (pan.duration === d ? ' selected' : '') + '>' + fmtTime(d) + '</option>';
    }).join('');
    var custom = !!panOverride(pan.id);
    return '' +
      '<div class="pan-card pan-theme-' + pan.theme + ' pan-ready" data-pan="' + pan.id + '" style="--pan-accent:' + pan.accent + '">' +
        '<div class="flex items-start justify-between gap-2">' +
          '<div class="flex items-center gap-2">' +
            '<span class="pan-dot"></span>' +
            '<span class="pan-name">' + pan.name + '</span>' +
            '<span class="pan-preset-label" title="' + (custom ? 'This pan has its own timing &amp; roll count (change it in ⚙ Settings)' : 'Uses the global settings from ⚙') + '">' + (custom ? 'custom' : '⚙') + '</span>' +
          '</div>' +
          '<span class="pan-badge">READY</span>' +
        '</div>' +
        '<div class="pan-time">' + fmtTime(pan.remaining) + '</div>' +
        '<div class="pan-bar"><div class="pan-bar-fill"></div></div>' +
        '<div class="pan-msg">' + msgText(pan) + '</div>' +
        '<div class="pan-out">' + panOutLine(pan) + '</div>' +
        '<div class="flex items-center gap-2 mt-3">' +
          '<button class="pan-btn pan-btn-primary" data-act="toggle">Start</button>' +
          '<button class="pan-btn" data-act="reset">Reset</button>' +
          '<select class="pan-dur" data-act="duration" title="Batch time (seconds)">' + durOpts + '</select>' +
        '</div>' +
        '<div class="pan-hint">Key <kbd>' + pan.key + '</kbd> run/pause · <kbd>Shift+' + pan.key + '</kbd> reset · click card · right-click reset</div>' +
      '</div>';
  }

  /* How many rolls ONE finished round of this pan counts. Bags are NEVER
     per-round — they are counted from FULL SETS of rolls in the ledger. */
  function panOutLine(pan) {
    var r = rollsFor(pan.id) || 1;
    var rpb = settings.rollsPerBag || defaultRollsPerBag();
    var txt = '1 round → <b class="pan-out-num">' + r + ' roll' + (r === 1 ? '' : 's') + '</b>';
    txt += ' · <span class="pan-out-unset">bags: 1 per full ' + rpb + ' rolls</span>';
    return txt;
  }

  function badgeText(pan) {
    var t = getTimeoutSettings(pan);
    if (pan.stage === 3) return 'DONE';
    if (pan.stage === 1) return 'FOLD MARGINS';
    if (pan.stage === 2) return pan.duration <= (t.fold + t.final) ? 'FOLD MARGINS' : 'CLOSE & PREP';
    if (pan.running) return 'HEATING';
    if (pan.remaining < pan.duration) return 'PAUSED';
    return 'READY';
  }

  function msgText(pan) {
    var t = getTimeoutSettings(pan);
    if (pan.stage === 3) {
      var n = rollsFor(pan.id);
      var noun = n + ' roll' + (n === 1 ? '' : 's');
      var rpb = settings.rollsPerBag || defaultRollsPerBag();
      noun += ' · bags: 1 per full ' + rpb + ' rolls';
      return MSG[3] + (settings.autoReport ? ' — ' + noun + ' counted & reported to Production' : ' — ' + noun + ' counted, log it in the batch log');
    }
    if (pan.stage === 2) return stageMessage(pan);
    if (pan.stage === 1) return stageMessage(pan);
    if (pan.running) return 'Heating (lid closed) — open lid & fold margins at ' + fmtTime(t.fold);
    if (pan.remaining < pan.duration) return 'Paused — press Start to continue';
    return 'Press Start or press key ' + pan.key;
  }

  function paint() {
    if (!root) return;
    root.innerHTML = pans.map(cardHtml).join('');
    els = {};
    pans.forEach(function (pan) {
      els[pan.id] = root.querySelector('[data-pan="' + pan.id + '"]');
    });
    pans.forEach(function (pan) { paintPan(pan); });
    pans.forEach(markRun);          // already-done pans show in the run summary too
    updateSoundButton();
    updateGlobalBanner();
    renderRunSummary();
    wireRunSummary();
  }

  function paintPan(pan) {
    var card = els[pan.id];
    if (!card) return;
    var stateCls = pan.running ? 'pan-running' : (pan.stage === 0 && pan.remaining < pan.duration ? 'pan-paused' : 'pan-ready');
    card.className = 'pan-card pan-theme-' + pan.theme + ' ' + stateCls + (pan.stage ? ' pan-stage-' + pan.stage : '');

    var timeEl = card.querySelector('.pan-time');
    if (timeEl) timeEl.textContent = fmtTime(pan.remaining);

    var bar = card.querySelector('.pan-bar-fill');
    if (bar) bar.style.width = Math.max(0, Math.min(100, (pan.remaining / pan.duration) * 100)) + '%';

    var badge = card.querySelector('.pan-badge');
    if (badge) badge.textContent = badgeText(pan);

    var msg = card.querySelector('.pan-msg');
    if (msg) msg.textContent = msgText(pan);

    var toggleBtn = card.querySelector('[data-act="toggle"]');
    if (toggleBtn) toggleBtn.textContent = pan.running ? 'Pause' : 'Start';

    var durSel = card.querySelector('.pan-dur');
    if (durSel) durSel.value = String(pan.duration);
  }

  /* ---------- Batch-run tracker (feature 2) ---------- */
  /* A finished pan automatically counts its configured Rolls/batch. When
     autoReport is on, the rolls are reported straight into the Production
     panel and bags are derived there from FULL SETS of rolls. */
  function markRun(pan) {
    if (pan.stage === 3 && !pan.running && !reportedRun[pan.id]) {
      if (!runPieces[pan.id]) {
        runPieces[pan.id] = rollsFor(pan.id);
        // Remember WHICH production batch this run belongs to at the moment it
        // finishes. Reporting later must use this date (the batch in progress),
        // never the wall-clock day at report time — that is what used to split
        // a night shift into two production rows at midnight.
        runDates[pan.id] = activeProductionDate();
        // Persist immediately: the finish-tick save() runs BEFORE this count is
        // set, so without this a pending count would be lost on refresh.
        save();
      }
    }
  }
  /* Auto-report a finished batch to Production (quietly — no tab jump, no
     success toast). The run is only cleared when the report succeeded, so a
     stock shortage never loses the count and it can be retried. Only ROLLS are
     reported here; bags are derived in the ledger from full sets of rolls. */
  function autoReportDone(pan) {
    if (!settings.autoReport || reportedRun[pan.id] || !runPieces[pan.id]) return;
    if (typeof saveProductionFromRun !== 'function') return;
    // Merge the pan's accumulated electricity + packaging cost articles on top
    // of the current production form usage so they count toward the day's cost.
    var costUsage = panCostUsage(pan.id);
    var baseUsage = currentUsage ? currentUsage() : {};
    Object.keys(costUsage).forEach(function (k) {
      if (costUsage[k] > 0) baseUsage[k] = (parseFloat(baseUsage[k]) || 0) + costUsage[k];
    });
    // Report into the batch this run was made for — the production date on the
    // form when it finished — NOT the wall-clock day "now", which after 0:00
    // would open a brand-new production row and abandon the batch in progress.
    var ok = saveProductionFromRun(runDates[pan.id] || activeProductionDate(), runPieces[pan.id], null, baseUsage, undefined, undefined, true);
    if (ok) {
      runPieces[pan.id] = 0;
      reportedRun[pan.id] = true;
      delete runDates[pan.id];
      // Clear the flushed costs so they aren't double-counted on a re-report.
      panEnergyUnits[pan.id] = 0;
      panPackagingUnits[pan.id] = 0;
    }
  }
  function renderRunSummary() {
    const box = g('panRunSummary');
    if (!box) return;
    const rpb = settings.rollsPerBag || defaultRollsPerBag();
    // Day totals make bags count out loud in the timers: reported rolls live in
    // today's Production batch(es); pending rolls are still waiting in the pans.
    // Count against the batch that the finished pans belong to (the Production
    // form's date), so a night shift that runs past 0:00 stays on ONE line with
    // its real pieces instead of being re-counted on the new calendar day.
    const runDate = activeProductionDate();
    const dayLabel = (runDate === today()) ? 'Today' : runDate;
    let reportedPieces = 0;
    if (typeof state !== 'undefined' && state.production) {
      state.production.forEach(function (p) {
        if (p.date === runDate) reportedPieces += (parseFloat(p.pieces) || 0);
      });
    }
    let pendingPieces = 0;
    pans.forEach(function (pan) { pendingPieces += (runPieces[pan.id] || 0); });
    const totalPieces = reportedPieces + pendingPieces;
    const totalBags = Math.floor(totalPieces / rpb);   // FULL SETS ONLY
    const head =
      '<div class="sm:col-span-3 p-3 rounded-lg bg-amber-500/10 border border-amber-500/30">' +
        '<div class="text-xs font-bold text-amber-300">📦 ' + dayLabel + ': ' +
          '<span class="text-emerald-400">' + totalPieces + ' roll' + (totalPieces === 1 ? '' : 's') + ' → ' +
          totalBags + ' bag' + (totalBags === 1 ? '' : 's') + '</span>' +
          '<span class="text-gray-400 font-normal"> — full sets of ' + rpb + ' rolls' +
          (reportedPieces ? ' · ' + reportedPieces + ' already in Production' : '') +
          (pendingPieces ? ' · ' + pendingPieces + ' pending to log' : '') +
          '</span></div>' +
        '<div class="text-[10px] text-gray-500 mt-0.5">Finished pans auto-report their Rolls to Production; bags are counted here from full sets only, exactly like the Production panel.</div>' +
      '</div>';
    const cards = pans.map(function (pan) {
      const pcs = runPieces[pan.id] || 0;
      const rolls = rollsFor(pan.id) || 1;   // what ONE round produces
      const bags = Math.floor(pcs / rpb);    // FULL SETS ONLY
      return '<div class="p-3 rounded-lg bg-gray-800/60 border border-gray-700">' +
        '<div class="text-xs font-bold text-gray-300">' + escapeHtml(pan.name) +
          (pcs ? ' <span class="text-emerald-400 font-bold">✓ ' + pcs + ' roll' + (pcs === 1 ? '' : 's') +
            (bags ? ' · ' + bags + ' bag' + (bags === 1 ? '' : 's') : '') + '</span>' : '') +
        '</div>' +
        '<div class="text-[10px] text-gray-500 mb-1.5">1 round = ' + rolls + ' roll' + (rolls === 1 ? '' : 's') +
          ' · bags: 1 per full ' + rpb + ' rolls (full sets only)</div>' +
        '<div class="flex items-center gap-2">' +
        '<label class="text-[10px] text-gray-400">Rolls<input type="number" min="0" step="1" value="' + pcs + '" data-run-pieces="' + pan.id + '" class="pan-ov-input w-16"></label>' +
        '</div>' +
        '<div class="text-[10px] text-gray-500 mt-1">' + pcs + ' rolls → ' + bags + ' bag' + (bags === 1 ? '' : 's') + ' (only full ' + rpb + '-roll packs count).</div></div>';
    }).join('');
    const empty =
      (totalPieces > 0)
        ? '<div class="sm:col-span-3 text-gray-500 text-xs">All finished batches for ' + dayLabel + ' are already counted above.</div>'
        : '<div class="sm:col-span-3 text-gray-500 text-xs">No finished batches yet. Finished pans count their Rolls automatically; bags are counted from full sets of rolls when logged to Production.</div>';
    box.innerHTML = head + (cards || empty);
  }
  function wireRunSummary() {
    const box = g('panRunSummary');
    if (!box) return;
    Array.from(box.querySelectorAll('[data-run-pieces]')).forEach(function (inp) {
      inp.addEventListener('change', function () {
        runPieces[inp.dataset.runPieces] = Math.max(0, parseInt(inp.value, 10) || 0);
        renderRunSummary();
      });
    });
  }
  function saveRun() {
    // Save ALL remembered finished batches into Production (one batch per pan).
    // Rolls are reported; bags are derived from full sets of rolls in the ledger.
    let savedAny = false;
    pans.forEach(function (pan) {
      const pcs = runPieces[pan.id] || 0;
      if (!pcs) return;
      // Merge the pan's accumulated electricity + packaging cost articles.
      var costUsage = panCostUsage(pan.id);
      var baseUsage = currentUsage ? currentUsage() : {};
      Object.keys(costUsage).forEach(function (k) {
        if (costUsage[k] > 0) baseUsage[k] = (parseFloat(baseUsage[k]) || 0) + costUsage[k];
      });
      const ok = saveProductionFromRun(runDates[pan.id] || activeProductionDate(), pcs, null, baseUsage, (g('logNotes') ? g('logNotes').value : ''), undefined);
      if (ok) {
        runPieces[pan.id] = 0;
        reportedRun[pan.id] = true;
        delete runDates[pan.id];
        panEnergyUnits[pan.id] = 0;
        panPackagingUnits[pan.id] = 0;
        savedAny = true;
      }
    });
    if (savedAny) {
      renderRunSummary();
      if (window.showToast) showToast('Finished batches logged to Production.', 'success');
    } else {
      if (window.showToast) showToast(noFinishedRuns() ? 'No finished batches to log yet.' : 'Could not log — check ingredient stock.', 'info');
    }
  }
  function noFinishedRuns() {
    return pans.every(function (pan) { return !runPieces[pan.id]; });
  }

  function updateSoundButton() {
    var btn = document.getElementById('panSoundBtn');
    if (!btn) return;
    btn.textContent = settings.beep ? '🔊 Sound On' : '🔇 Sound Off';
    btn.classList.toggle('bg-emerald-600', settings.beep);
    btn.classList.toggle('bg-gray-700', !settings.beep);
    btn.classList.toggle('hover:bg-emerald-500', settings.beep);
    btn.classList.toggle('hover:bg-gray-600', !settings.beep);
  }

  /* ---------- Events ---------- */
  function bindEvents() {
    if (!root) return;
    root.addEventListener('click', function (e) {
      var card = closestCard(e.target);
      if (!card) return;
      var pan = findPan(card.getAttribute('data-pan'));
      if (!pan) return;
      var actEl = e.target.closest('[data-act]');
      if (actEl) {
        var act = actEl.getAttribute('data-act');
        if (act === 'toggle') togglePan(pan);
        else if (act === 'reset') resetPan(pan);
        // duration select is handled on 'change'; never toggles a pan.
      } else {
        togglePan(pan);             // click anywhere else on the card
      }
    });

    root.addEventListener('change', function (e) {
      var sel = e.target.closest('select[data-act="duration"]');
      if (!sel) return;
      var card = closestCard(sel);
      if (!card) return;
      applyDuration(findPan(card.getAttribute('data-pan')), parseInt(sel.value, 10));
    });

    root.addEventListener('contextmenu', function (e) {
      var card = closestCard(e.target);
      if (!card) return;
      e.preventDefault();
      resetPan(findPan(card.getAttribute('data-pan')));
    });

    root.addEventListener('auxclick', function (e) {
      if (e.button !== 1) return;   // middle click = reset
      var card = closestCard(e.target);
      if (!card) return;
      e.preventDefault();
      resetPan(findPan(card.getAttribute('data-pan')));
    });
  }

  function onKey(e) {
    if (e.key === 'Escape') { hideSettings(); return; }
    if (e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
    var t = e.target;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
    for (var i = 0; i < pans.length; i++) {
      // Match by physical key code so Shift+1/2/3 also lands here
      // (with Shift held, e.key becomes "!"/"@"/"#"). Fall back to e.key.
      if (pans[i].code === e.code || pans[i].key === e.key) {
        e.preventDefault();
        if (e.shiftKey) resetPan(pans[i]); else togglePan(pans[i]);
        return;
      }
    }
  }

  function bindHeaderAndTabs() {
    var soundBtn = document.getElementById('panSoundBtn');
    if (soundBtn) {
      soundBtn.addEventListener('click', function () {
        settings.beep = !settings.beep;
        updateSoundButton();
        save();
      });
    }
    var resetAllBtn = document.getElementById('panResetAllBtn');
    if (resetAllBtn) {
      resetAllBtn.addEventListener('click', function () {
        pans.forEach(function (p) {
          p.running = false; p.endAt = 0; p.remaining = p.duration; p.stage = 0;
          reportedRun[p.id] = false;
          runPieces[p.id] = 0;
          delete runDates[p.id];
        });
        stopTickIfIdle();
        save();
        paint();
        renderRunSummary();
        updateGlobalBanner();
        if (window.showToast) showToast('All frying pans reset.', 'info');
      });
    }
    var saveRunBtn = document.getElementById('panSaveRunBtn');
    if (saveRunBtn) saveRunBtn.addEventListener('click', saveRun);
    // Re-render when the Fry Timers tab is opened (durations may have changed).
    document.querySelectorAll('.tab-btn').forEach(function (btn) {
      if (btn.getAttribute('data-tab') === 'timers') {
        btn.addEventListener('click', function () { paint(); });
      }
    });
  }

  /* ---------- Settings panel ---------- */
  function g(id) { return document.getElementById(id); }

  function showSettings() {
    var m = g('panSettingsModal');
    if (!m) return;
    g('panFoldSec').value = settings.fold;
    g('panFinalSec').value = settings.final;
    g('panPanCount').value = settings.panCount;
    g('panVolume').value = settings.volume;
    g('panOptBeep').checked = settings.beep;
    g('panOptToast').checked = settings.toast;
    g('panOptTitle').checked = settings.title;
    g('panOptNav').checked = settings.nav;
    g('panOptVibrate').checked = settings.vibrate;
    if (g('panRollsDefault')) g('panRollsDefault').value = settings.rollsPerBatch;
    if (g('panRollsPerBag')) g('panRollsPerBag').value = settings.rollsPerBag;
    if (g('panOptAutoReport')) g('panOptAutoReport').checked = settings.autoReport;
    if (g('panEnergyRate')) g('panEnergyRate').value = settings.panEnergyRatePerSec;
    if (g('panPackagingPerBag')) g('panPackagingPerBag').value = settings.panPackagingPerBag;
    renderPanOverrideRows();
    updateTotalReadout();
    updateVolumeReadout();
    m.classList.remove('hidden');
  }

  function hideSettings() {
    var m = g('panSettingsModal');
    if (m) m.classList.add('hidden');
  }

  function updateTotalReadout() {
    var el = g('panTotalReadout');
    if (!el) return;
    var fold = parseInt(g('panFoldSec').value, 10) || 0;
    var fin = parseInt(g('panFinalSec').value, 10) || 0;
    el.textContent = fmtTime(fold + fin);
  }

  function updateVolumeReadout() {
    var el = g('panVolumeReadout');
    if (el) el.textContent = (parseInt(g('panVolume').value, 10) || 0) + '%';
  }

  function readSettingsFromForm() {
    // Per-pan rows: only pans with "Use global" UNCHECKED get an override.
    var overrides = {};
    var box = g('panPerPanRows');
    if (box && box.querySelectorAll) {
      Array.from(box.querySelectorAll('[data-ov-use]')).forEach(function (cb) {
        var id = cb.getAttribute && cb.getAttribute('data-ov-use');
        if (!id || cb.checked) return;   // pan follows the global timing
        var foldEl = box.querySelector('[data-ov-fold="' + id + '"]');
        var finalEl = box.querySelector('[data-ov-final="' + id + '"]');
        var rollsEl = box.querySelector('[data-ov-rolls="' + id + '"]');
        if (!foldEl || !finalEl || !rollsEl) return;
        overrides[id] = { fold: foldEl.value, final: finalEl.value, rolls: rollsEl.value };
      });
    }
    return normalizeSettings({
      fold: g('panFoldSec').value,
      final: g('panFinalSec').value,
      panCount: g('panPanCount').value,
      volume: g('panVolume').value,
      beep: g('panOptBeep').checked,
      toast: g('panOptToast').checked,
      title: g('panOptTitle').checked,
      nav: g('panOptNav').checked,
      vibrate: g('panOptVibrate').checked,
      rollsPerBatch: g('panRollsDefault') ? g('panRollsDefault').value : undefined,
      rollsPerBag: g('panRollsPerBag') ? g('panRollsPerBag').value : undefined,
      autoReport: g('panOptAutoReport') ? g('panOptAutoReport').checked : undefined,
      panEnergyRatePerSec: g('panEnergyRate') ? g('panEnergyRate').value : undefined,
      panPackagingPerBag: g('panPackagingPerBag') ? g('panPackagingPerBag').value : undefined,
      panOverrides: overrides
    });
  }

  /* Per-pan rows in the settings modal: each pan shows its own fold/final/rolls
     with a "Use global" checkbox. Unchecking enables custom values — you set
     the exact rolls that pan counts when it finishes a batch. Bags are NEVER
     per-round. */
  function renderPanOverrideRows() {
    var box = g('panPerPanRows');
    if (!box) return;
    if (!pans.length) pans = buildPanConfigs().map(createPan);
    box.innerHTML = pans.map(function (pan) {
      var o = panOverride(pan.id);
      var useGlobal = !o;
      var fold = o ? o.fold : settings.fold;
      var fin = o ? o.final : settings.final;
      var rolls = o ? (o.rolls || settings.rollsPerBatch) : settings.rollsPerBatch;
      return '<div class="rounded-lg bg-gray-800/50 border border-gray-700 p-2 pan-ov-row" data-ov-row="' + pan.id + '">' +
        '<div class="flex items-center justify-between gap-2 mb-1.5">' +
          '<span class="text-xs font-bold" style="color:' + pan.accent + '">' + escapeHtml(pan.name) + '</span>' +
          '<label class="flex items-center gap-1 text-[10px] text-gray-400 cursor-pointer">' +
            '<input type="checkbox" class="accent-amber-500" data-ov-use="' + pan.id + '"' + (useGlobal ? ' checked' : '') + '> Use global' +
          '</label>' +
        '</div>' +
        '<div class="grid grid-cols-3 gap-2">' +
          '<label class="block text-[10px] text-gray-400 font-semibold">Fold (s)<input type="number" min="5" max="600" step="5" inputmode="numeric" data-ov-fold="' + pan.id + '" value="' + fold + '"' + (useGlobal ? ' disabled' : '') + ' class="pan-ov-input"></label>' +
          '<label class="block text-[10px] text-gray-400 font-semibold">Final (s)<input type="number" min="1" max="300" step="5" inputmode="numeric" data-ov-final="' + pan.id + '" value="' + fin + '"' + (useGlobal ? ' disabled' : '') + ' class="pan-ov-input"></label>' +
          '<label class="block text-[10px] text-gray-400 font-semibold">Rolls<input type="number" min="1" max="500" step="1" inputmode="numeric" data-ov-rolls="' + pan.id + '" value="' + rolls + '"' + (useGlobal ? ' disabled' : '') + ' class="pan-ov-input"></label>' +
        '</div>' +
      '</div>';
    }).join('');
    wirePanOverrideRows();
  }

  function wirePanOverrideRows() {
    var box = g('panPerPanRows');
    if (!box || !box.querySelectorAll) return;
    Array.from(box.querySelectorAll('[data-ov-use]')).forEach(function (cb) {
      cb.addEventListener('change', function () {
        var id = cb.getAttribute && cb.getAttribute('data-ov-use');
        if (!id) return;
        var row = box.querySelector('[data-ov-row="' + id + '"]');
        if (!row) return;
        Array.from(row.querySelectorAll('[data-ov-fold], [data-ov-final], [data-ov-rolls]')).forEach(function (inp) {
          inp.disabled = cb.checked;
        });
        if (cb.checked) {
          // Copy the current global values into the (now disabled) inputs.
          var f = g('panFoldSec') ? g('panFoldSec').value : '';
          var fn = g('panFinalSec') ? g('panFinalSec').value : '';
          var rd = g('panRollsDefault') ? g('panRollsDefault').value : '';
          var fe = row.querySelector('[data-ov-fold="' + id + '"]');
          if (fe) fe.value = f;
          var fne = row.querySelector('[data-ov-final="' + id + '"]');
          if (fne) fne.value = fn;
          var re = row.querySelector('[data-ov-rolls="' + id + '"]');
          if (re) re.value = rd;
        }
      });
    });
  }

  /* Applying new settings: every READY pan picks up its OWN effective duration
     (per-pan override when set, otherwise the new global fold + final).
     Running / paused / done pans keep their current countdown untouched.
     Checkpoints (fold / close-prep) always use each pan's own timings. */
  function applySettings(next) {
    var prevCount = settings.panCount;
    settings = normalizeSettings(next);
    if (prevCount !== settings.panCount) rebuildPans();   // scale the production line
    pans.forEach(function (pan) {
      if (!pan.running && pan.stage === 0 && pan.remaining === pan.duration) {
        var t = getTimeoutSettings(pan);
        pan.duration = t.fold + t.final;
        pan.remaining = pan.duration;
      }
    });
    save();
    paint();
    updateGlobalBanner();
    // Push the packing rule (rolls per bag) into the ledger so Production's
    // bag counts use the SAME full-set rule everywhere (16 rolls ÷ 5 = 3 bags).
    try {
      if (typeof state !== 'undefined' && typeof DEFAULT_ROLLS_PER_BAG !== 'undefined') {
        state.settings = Object.assign({}, state.settings || {}, {
          rollsPerBag: (settings.rollsPerBag > 0) ? settings.rollsPerBag : defaultRollsPerBag()
        });
        // Pan settings use their own local timer store.  The packing rule also
        // belongs to the ledger, however, so it must explicitly use the
        // ledger save path or this change stays on this browser only.
        if (typeof saveState === 'function') saveState();
      }
    } catch (e) { /* best-effort; ledger derive has its own fallback */ }
  }

  /* (Re)build the pan array to match settings.panCount, preserving any running
     timer that still exists and adding fresh READY pans for new slots. */
  function rebuildPans() {
    var configs = buildPanConfigs();
    var byId = {};
    pans.forEach(function (p) { byId[p.id] = p; });
    var next = configs.map(function (cfg) {
      var preserved = byId[cfg.id];
      if (preserved) {
        // Keep the auto-report guard for pans that are carried over, so a
        // pan-count change can never cause a finished batch to be logged twice.
        if (reportedRun[preserved.id]) reportedRun[cfg.id] = true;
        Object.assign(preserved, { theme: cfg.theme, accent: cfg.accent, key: cfg.key, code: cfg.code, name: cfg.name });
        return preserved;
      }
      return createPan(cfg);
    });
    pans = next;
    runPieces = {};
    if (pans.length !== (settings.panCount || 3)) settings.panCount = pans.length;
  }

  function bindSettingsPanel() {
    var openBtn = g('panSettingsBtn');
    if (openBtn) openBtn.addEventListener('click', showSettings);

    ['panFoldSec', 'panFinalSec'].forEach(function (id) {
      var e = g(id);
      if (e) e.addEventListener('input', updateTotalReadout);
    });
    var vol = g('panVolume');
    if (vol) vol.addEventListener('input', updateVolumeReadout);

    var save = g('panSettingsSave');
    if (save) save.addEventListener('click', function () {
      applySettings(readSettingsFromForm());
      hideSettings();
      if (window.showToast) showToast('Fry timer settings saved.', 'success');
    });

    var cancel = g('panSettingsCancel');
    var closeX = g('panSettingsX');
    if (cancel) cancel.addEventListener('click', hideSettings);
    if (closeX) closeX.addEventListener('click', hideSettings);

    var defaults = g('panSettingsReset');
    if (defaults) defaults.addEventListener('click', function () {
      applySettings(SETTINGS_DEFAULTS);
      showSettings();   // refresh the form with the defaults
      if (window.showToast) showToast('Fry timer settings reset to defaults.', 'info');
    });

    var useGlobalAll = g('panUseGlobalBtn');
    if (useGlobalAll) useGlobalAll.addEventListener('click', function () {
      // Clear every pan's own timing so all pans follow the global settings.
      pans.forEach(function (pan) { removeOverride(pan.id); });
      renderPanOverrideRows();
    });
  }

  /* ---------- Persistence (timestamp-based → refresh-safe timers) ---------- */
  function save() {
    try {
      var data = {
        v: STORAGE_VERSION,
        settings: settings,
        runs: Object.assign({}, runPieces),
        runDates: Object.assign({}, runDates),
        pans: pans.map(function (p) {
          return { id: p.id, duration: p.duration, remaining: p.remaining, running: p.running, endAt: p.endAt, stage: p.stage, reported: !!reportedRun[p.id] };
        })
      };
      localStorage.setItem(panStorageKey(), JSON.stringify(data));
    } catch (e) { /* storage unavailable — timers keep working in memory */ }
  }

  function load() {
    var raw = panReadRaw();
    if (!raw) return;
    var data = null;
    try { data = JSON.parse(raw); } catch (e) { return; }
    if (!data || !data.pans) return;
    if (data.settings) {
      settings = normalizeSettings(data.settings);
    } else if (typeof data.sound === 'boolean') {
      // v1 storage kept only the sound toggle.
      settings = normalizeSettings(Object.assign({}, SETTINGS_DEFAULTS, { beep: data.sound }));
    }
    data.pans.forEach(function (saved) {
      var pan = findPan(saved.id);
      if (!pan) return;
      if (saved.reported) reportedRun[saved.id] = true;
      // Pending roll counts survive a refresh too (a finished batch that was
      // never reported — auto-report off, or a blocked try — must not be lost).
      if (saved.runs && typeof saved.runs[saved.id] === 'number') {
        runPieces[saved.id] = Math.max(0, saved.runs[saved.id]);
        // A pending run is re-anchored to the batch date it was finished on so
        // a refresh after midnight can never re-assign it to the new calendar day.
        if (runPieces[saved.id] > 0 && saved.runDates && typeof saved.runDates[saved.id] === 'string') {
          runDates[saved.id] = saved.runDates[saved.id];
        }
      }
      var eff = getTimeoutSettingsForId(pan.id);
      pan.duration = (saved.duration > 0) ? saved.duration : (eff.fold + eff.final);
      pan.stage = saved.stage || 0;
      if (saved.running && saved.endAt) {
        pan.running = true;
        pan.endAt = saved.endAt;
        pan.remaining = Math.max(0, Math.ceil((saved.endAt - Date.now()) / 1000));
        if (pan.remaining <= 0) { pan.running = false; pan.stage = 3; }
      } else {
        pan.running = false;
        if (pan.stage === 3) {
          pan.remaining = 0;    // done pan reloads as done, not full
        } else {
          pan.remaining = (typeof saved.remaining === 'number' && saved.remaining > 0) ? Math.ceil(saved.remaining) : pan.duration;
        }
      }
    });
  }

  /* ---------- Init ---------- */
  function init() {
    root = document.getElementById('panTimersGrid');
    if (!root) return;                      // module not mounted on this page
    pans = buildPanConfigs().map(createPan);
    load();
    if (!pans.length) pans = buildPanConfigs().map(createPan);   // empty storage fallback
    bindEvents();
    bindHeaderAndTabs();
    bindSettingsPanel();
    paint();
    // First load / refresh: report any finished-but-pending run (one a previous
    // shortage/offline blip kept from Production, or a page closed mid-day)
    // now that we're live again. Reported runs are a no-op inside.
    if (settings.autoReport) {
      pans.forEach(function (p) {
        if (p.stage === 3 && !p.running && !reportedRun[p.id] && runPieces[p.id]) {
          autoReportDone(p);
        }
      });
    }
    if (pans.some(function (p) { return p.running; })) ensureTick();
    document.addEventListener('keydown', onKey);
    updateGlobalBanner();
    // Persist the freshest state when the tab is refreshed/closed (pagehide is a
    // normal unload, so a change made a split-second before a refresh is never
    // stranded in memory only). Save is a no-op-safe, try/catch-wrapped write.
    try {
      document.addEventListener('visibilitychange', function () {
        if (document.visibilityState === 'hidden') save();
      });
      window.addEventListener('pagehide', save);
    } catch (e) { /* best-effort — timers still keep working and save on actions */ }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

  /* ---------- Public API (small, documented) ---------- */
  window.PanTimers = {
    render: function () { paint(); },
    getPans: function () { return pans.map(function (p) { return Object.assign({}, p); }); },
    getSettings: function () { return Object.assign({}, settings); },
    setSettings: function (next) { applySettings(next); },
    getDefaults: function () { return Object.assign({}, SETTINGS_DEFAULTS); },
    settingsTotal: settingsTotal
  };
})();
