/* Ward Focus-Cycle QI Tracker — Client Application */

(() => {
  "use strict";

  const FETCH_TIMEOUT_MS = 12000;

  const LIVE_CONFIG_TIMEOUT_MS = 8000;

  const STORAGE_KEYS = {
    PIN: "wfqi_ward_pin",
    QUEUE: "wfqi_offline_queue",
    DEAD_LETTER: "wfqi_dead_letter_queue",
    META: "wfqi_last_meta",
    THEME: "wfqi_theme",
    SHIFT_TALLY: "wfqi_shift_tally",
    LIVE_CONFIG: "wfqi_live_cycle_config"
  };

  const CHECK_STATES = [
    { label: "Yes", value: "Yes" },
    { label: "No", value: "No" },
    { label: "Equip N/A", value: "Equip_NA" },
    { label: "Contraindicated", value: "Contraindicated" }
  ];
  const BARRIER_TRIGGER_STATES = new Set(["No", "Equip_NA"]);

  // Lightweight client-side PHI guardrail patterns (UHID/CR/phone, bed numbers, titles/names, DOB)
  const PHI_PATTERNS = [
    { regex: /\b\d{6,}\b/, reason: "6+ digit ID/UHID/CR/phone number" },
    { regex: /\b(uhid|cr\s*no|mrn|ipd\s*no|opd\s*no)\b/i, reason: "hospital ID label" },
    { regex: /\b(bed|room)\s*(no\.?|#)?\s*\d+\b/i, reason: "bed/room number" },
    { regex: /\b(mr|mrs|ms|smt|shri|pt|patient)\.?\s+[a-z]{2,}/i, reason: "patient name/title" },
    { regex: /\b\d{1,2}[\/\-]\d{1,2}[\/\-](19|20)\d{2}\b/, reason: "date/DOB pattern" }
  ];

  const state = {
    baseConfig: null,
    config: null,
    moduleId: null,
    mode: "modeA", // "modeA" | "modeB"
    modeBIndex: 0,
    ward: null,
    shift: null,
    shiftManuallySetAt: 0,
    role: null,
    checks: { C1: null, C2: null, C3: null, C4: null },
    subItemTags: {},
    barrier: null,
    freeNote: "",
    paperBackupMode: false,
    paperObservedDate: "",
    isSubmitting: false,
    isSyncing: false
  };

  const el = {
    offlineBanner: document.getElementById("offline-banner"),
    offlineBannerText: document.getElementById("offline-banner-text"),
    btnThemeToggle: document.getElementById("btn-theme-toggle"),
    activeModuleBadge: document.getElementById("active-module-badge"),
    activePhasePill: document.getElementById("active-phase-pill"),
    shiftTally: document.getElementById("shift-tally"),
    moduleSelector: document.getElementById("module-selector"),
    activeModuleTitle: document.getElementById("active-module-title"),
    nonActiveBanner: document.getElementById("non-active-banner"),
    nonActiveFocusId: document.getElementById("non-active-focus-id"),
    tabModeA: document.getElementById("tab-mode-a"),
    tabModeB: document.getElementById("tab-mode-b"),
    submodeBar: document.getElementById("submode-bar"),
    wardSelector: document.getElementById("ward-selector"),
    shiftSelector: document.getElementById("shift-selector"),
    roleSelector: document.getElementById("role-selector"),
    paperEntryToggle: document.getElementById("paper-entry-toggle"),
    paperDateRow: document.getElementById("paper-date-row"),
    paperObservedDate: document.getElementById("paper-observed-date"),
    checksPanel: document.getElementById("checks-panel"),
    checksHeading: document.getElementById("checks-heading"),
    checksProgress: document.getElementById("checks-progress"),
    checksContainer: document.getElementById("checks-container"),
    barrierSection: document.getElementById("barrier-section"),
    barrierOptions: document.getElementById("barrier-options"),
    freeNote: document.getElementById("free-note"),
    noteCounter: document.getElementById("note-counter"),
    phiWarning: document.getElementById("phi-warning"),
    phiWarningText: document.getElementById("phi-warning-text"),
    formHint: document.getElementById("form-hint"),
    btnSubmit: document.getElementById("btn-submit"),
    auditForm: document.getElementById("audit-form"),
    toast: document.getElementById("toast"),

    // PIN modal
    btnChangePin: document.getElementById("btn-change-pin"),
    pinModal: document.getElementById("pin-modal"),
    pinModalTitle: document.getElementById("pin-modal-title"),
    btnPinClose: document.getElementById("btn-pin-close"),
    btnPinCancel: document.getElementById("btn-pin-cancel"),
    pinForm: document.getElementById("pin-form"),
    pinInput: document.getElementById("pin-input"),
    pinError: document.getElementById("pin-error"),

    // Standard Card modal
    btnStandardCard: document.getElementById("btn-standard-card"),
    standardModal: document.getElementById("standard-modal"),
    stdModuleId: document.getElementById("std-module-id"),
    stdModalTitle: document.getElementById("std-modal-title"),
    stdModalBody: document.getElementById("std-modal-body"),
    btnStdClose: document.getElementById("btn-std-close")
  };

  let toastTimer = null;
  let lastFocusedBeforeModal = null;

  /* ---------------- Utilities ---------------- */

  function generateUUID() {
    if (window.crypto && typeof window.crypto.randomUUID === "function") {
      return window.crypto.randomUUID();
    }
    return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
      const r = (Math.random() * 16) | 0;
      const v = c === "x" ? r : (r & 0x3) | 0x8;
      return v.toString(16);
    });
  }

  function suggestShiftFromClock(shifts) {
    const hour = new Date().getHours();
    let preferred = "Night";
    if (hour >= 7 && hour < 14) {
      preferred = "Morning";
    } else if (hour >= 14 && hour < 21) {
      preferred = "Evening";
    }
    return shifts.includes(preferred) ? preferred : shifts[0] || null;
  }

  function todayLocalDateString() {
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, "0");
    const d = String(now.getDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
  }

  function parseYmdToUtcMs(ymd) {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(ymd || "").trim());
    if (!match) return null;
    return Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  }

  function resolvePhaseForDate(config, dateOrYmd) {
    const fallback = (config && config.activePhase) || "Baseline";
    const sched = config && config.phaseSchedule;
    if (!sched || !sched.enabled) return fallback;

    const startMs = parseYmdToUtcMs(sched.cycleStartDate);
    const phases = Array.isArray(sched.phases) && sched.phases.length > 0
      ? sched.phases
      : ["Baseline", "Intervention", "Re-Audit", "Sustainment"];
    const daysPerPhase = Math.max(1, Number(sched.daysPerPhase) || 7);
    if (startMs === null) return fallback;

    let refMs = null;
    if (typeof dateOrYmd === "string" && dateOrYmd.trim()) {
      refMs = parseYmdToUtcMs(dateOrYmd);
    }
    if (refMs === null) {
      const d = dateOrYmd instanceof Date ? dateOrYmd : new Date();
      refMs = Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
    }

    const diffDays = Math.floor((refMs - startMs) / 86400000);
    if (diffDays <= 0) return phases[0];
    const idx = Math.min(Math.floor(diffDays / daysPerPhase), phases.length - 1);
    return phases[idx] || fallback;
  }

  function getEffectivePhase() {
    const ref = state.paperBackupMode && state.paperObservedDate
      ? state.paperObservedDate
      : new Date();
    return resolvePhaseForDate(state.config, ref);
  }

  function loadCachedLiveConfig() {
    try {
      const raw = localStorage.getItem(STORAGE_KEYS.LIVE_CONFIG);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }

  function saveCachedLiveConfig(liveCfg) {
    try {
      localStorage.setItem(STORAGE_KEYS.LIVE_CONFIG, JSON.stringify(liveCfg));
    } catch {
      // Ignore storage errors
    }
  }

  function mergeLiveConfig(baseCfg, liveCfg) {
    if (!baseCfg) return baseCfg;
    const baseSched = baseCfg.phaseSchedule || {};
    const merged = {
      ...baseCfg,
      phaseSchedule: { ...baseSched }
    };
    if (!liveCfg || typeof liveCfg !== "object") return merged;

    const validModuleIds = new Set((baseCfg.modules || []).map((m) => m.id));
    if (liveCfg.activeModuleId && validModuleIds.has(liveCfg.activeModuleId)) {
      merged.activeModuleId = liveCfg.activeModuleId;
    }
    if (liveCfg.activePhase) {
      merged.activePhase = liveCfg.activePhase;
    }
    if (liveCfg.phaseSchedule && typeof liveCfg.phaseSchedule === "object") {
      const ls = liveCfg.phaseSchedule;
      if (typeof ls.enabled === "boolean") {
        merged.phaseSchedule.enabled = ls.enabled;
      }
      if (typeof ls.cycleStartDate === "string" && parseYmdToUtcMs(ls.cycleStartDate) !== null) {
        merged.phaseSchedule.cycleStartDate = ls.cycleStartDate.trim();
      }
      if (Number(ls.daysPerPhase) >= 1) {
        merged.phaseSchedule.daysPerPhase = Math.floor(Number(ls.daysPerPhase));
      }
      if (Array.isArray(ls.phases) && ls.phases.length > 0) {
        merged.phaseSchedule.phases = ls.phases;
      }
    }
    return merged;
  }

  async function refreshLiveConfigFromSheet() {
    const endpoint = ((state.baseConfig && state.baseConfig.endpointUrl) || "").trim();
    if (!endpoint || !navigator.onLine) return;

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), LIVE_CONFIG_TIMEOUT_MS);
    try {
      const res = await fetch(endpoint, {
        method: "GET",
        redirect: "follow",
        signal: controller.signal
      });
      clearTimeout(timeoutId);
      if (!res.ok) return;
      const data = await res.json();
      if (!data || data.status !== "ok" || !data.config) return;

      saveCachedLiveConfig(data.config);
      const prevActiveId = state.config && state.config.activeModuleId;
      state.config = mergeLiveConfig(state.baseConfig, data.config);

      // If observer has not started entering checks and was on the old default module, follow the Sheet's active module
      if (
        !hasUnsavedWork() &&
        prevActiveId &&
        state.moduleId === prevActiveId &&
        state.config.activeModuleId !== prevActiveId
      ) {
        state.moduleId = state.config.activeModuleId;
        state.mode = "modeA";
        state.modeBIndex = 0;
        buildChecksDOM();
      }

      renderModuleSelector();
      renderContextHeader();
      updateValidationState();
    } catch {
      clearTimeout(timeoutId);
      // Offline or pre-upgrade Apps Script: silently keep modules.json / cached live config
    }
  }

  function detectPhiInNote(note) {
    const text = String(note || "").trim();
    if (!text) return null;
    for (const rule of PHI_PATTERNS) {
      if (rule.regex.test(text)) {
        return rule.reason;
      }
    }
    return null;
  }

  function getStoredPin() {
    try {
      const pin = localStorage.getItem(STORAGE_KEYS.PIN);
      return pin && /^\d{4}$/.test(pin) ? pin : null;
    } catch {
      return null;
    }
  }

  function setStoredPin(pin) {
    try {
      localStorage.setItem(STORAGE_KEYS.PIN, pin);
    } catch {
      // Ignore storage quota errors
    }
  }

  function loadSavedMeta() {
    try {
      const raw = localStorage.getItem(STORAGE_KEYS.META);
      return raw ? JSON.parse(raw) : {};
    } catch {
      return {};
    }
  }

  function saveMeta() {
    try {
      localStorage.setItem(
        STORAGE_KEYS.META,
        JSON.stringify({
          ward: state.ward,
          role: state.role
        })
      );
    } catch {
      // Ignore storage errors
    }
  }

  function getOfflineQueue() {
    try {
      const raw = localStorage.getItem(STORAGE_KEYS.QUEUE);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  function setOfflineQueue(items) {
    try {
      localStorage.setItem(STORAGE_KEYS.QUEUE, JSON.stringify(items));
    } catch {
      // Ignore storage errors
    }
    renderOfflineBanner();
  }

  function enqueueOffline(payload) {
    // Never persist ward_pin inside queued payloads
    const sanitized = { ...payload };
    delete sanitized.ward_pin;
    const queue = getOfflineQueue();
    if (!queue.some((item) => item.Submission_ID === sanitized.Submission_ID)) {
      queue.push(sanitized);
      setOfflineQueue(queue);
    }
  }

  function quarantineInvalidItem(item, reason) {
    try {
      const raw = localStorage.getItem(STORAGE_KEYS.DEAD_LETTER);
      const existing = raw ? JSON.parse(raw) : [];
      const list = Array.isArray(existing) ? existing : [];
      list.push({
        quarantinedAt: new Date().toISOString(),
        reason: reason || "Validation error",
        item
      });
      // Keep last 50 quarantined items max
      localStorage.setItem(STORAGE_KEYS.DEAD_LETTER, JSON.stringify(list.slice(-50)));
    } catch {
      // Ignore storage errors
    }
  }

  function getShiftTallyKey() {
    return `${todayLocalDateString()}_${state.shift || "Shift"}`;
  }

  function getShiftTallyCount() {
    try {
      const raw = localStorage.getItem(STORAGE_KEYS.SHIFT_TALLY);
      const data = raw ? JSON.parse(raw) : {};
      return data.key === getShiftTallyKey() ? Number(data.count || 0) : 0;
    } catch {
      return 0;
    }
  }

  function incrementShiftTally() {
    const key = getShiftTallyKey();
    const next = getShiftTallyCount() + 1;
    try {
      localStorage.setItem(STORAGE_KEYS.SHIFT_TALLY, JSON.stringify({ key, count: next }));
    } catch {
      // Ignore storage errors
    }
    renderShiftTally();
  }

  function renderShiftTally() {
    const count = getShiftTallyCount();
    if (count <= 0) {
      el.shiftTally.classList.add("hidden");
      return;
    }
    el.shiftTally.textContent = `${count} logged`;
    el.shiftTally.classList.remove("hidden");
  }

  function showToast(message, durationMs = 2600) {
    el.toast.textContent = message;
    el.toast.classList.remove("hidden");
    if (toastTimer) {
      clearTimeout(toastTimer);
    }
    toastTimer = setTimeout(() => {
      el.toast.classList.add("hidden");
    }, durationMs);
  }

  function getActiveModule() {
    if (!state.config || !Array.isArray(state.config.modules)) return null;
    return (
      state.config.modules.find((m) => m.id === state.moduleId) ||
      state.config.modules[0] ||
      null
    );
  }

  function getActiveSubCard() {
    const mod = getActiveModule();
    if (!mod) return null;
    if (state.mode === "modeA") {
      return mod.modes.modeA;
    }
    const modeBList = mod.modes.modeB || [];
    return modeBList[state.modeBIndex] || modeBList[0] || null;
  }

  function isBarrierRequired() {
    return Object.values(state.checks).some((val) =>
      BARRIER_TRIGGER_STATES.has(val)
    );
  }

  function hasUnsavedWork() {
    const anyCheck = Object.values(state.checks).some((v) => v !== null);
    return anyCheck || state.freeNote.trim().length > 0;
  }

  function confirmDiscardIfDirty() {
    if (!hasUnsavedWork()) return true;
    return window.confirm("Discard your in-progress checks and switch view?");
  }

  /* ---------------- Theme (Night Mode) ---------------- */

  function applyTheme(isDark) {
    document.body.classList.toggle("dark-mode", isDark);
    el.btnThemeToggle.setAttribute("aria-pressed", String(isDark));
    el.btnThemeToggle.textContent = isDark ? "Day" : "Night";
  }

  function initTheme() {
    let saved = null;
    try {
      saved = localStorage.getItem(STORAGE_KEYS.THEME);
    } catch {
      saved = null;
    }
    if (saved === "dark" || saved === "light") {
      applyTheme(saved === "dark");
    } else {
      const prefersDark =
        window.matchMedia &&
        window.matchMedia("(prefers-color-scheme: dark)").matches;
      applyTheme(Boolean(prefersDark));
    }
  }

  /* ---------------- Rendering ---------------- */

  function renderOfflineBanner() {
    const queue = getOfflineQueue();
    if (queue.length === 0) {
      el.offlineBanner.classList.add("hidden");
      return;
    }
    const noun = queue.length === 1 ? "entry" : "entries";
    el.offlineBannerText.textContent = state.isSyncing
      ? `Syncing ${queue.length} offline ${noun}...`
      : `${queue.length} ${noun} saved offline — Tap to Sync`;
    el.offlineBanner.classList.remove("hidden");
  }

  function renderModuleSelector() {
    el.moduleSelector.replaceChildren();
    const activeId = state.config.activeModuleId;
    state.config.modules.forEach((mod) => {
      const opt = document.createElement("option");
      opt.value = mod.id;
      const suffix = mod.id === activeId ? " ★" : "";
      opt.textContent = `${mod.id} · ${mod.shortName}${suffix}`;
      if (mod.id === state.moduleId) {
        opt.selected = true;
      }
      el.moduleSelector.appendChild(opt);
    });
  }

  function renderContextHeader() {
    const mod = getActiveModule();
    if (!mod) return;

    const effectivePhase = getEffectivePhase();
    el.activeModuleBadge.textContent = mod.id;
    el.activePhasePill.textContent = effectivePhase;
    const sched = state.config.phaseSchedule;
    if (sched && sched.enabled && sched.cycleStartDate) {
      el.activePhasePill.title = `Auto-advances every ${Number(sched.daysPerPhase) || 7} days from ${sched.cycleStartDate}`;
    } else if (sched && sched.enabled) {
      el.activePhasePill.title = "Pre-launch (Baseline) — set Launch Date in Master Sheet or modules.json";
    } else {
      el.activePhasePill.title = "Manual phase override active";
    }
    el.activeModuleTitle.textContent = mod.title;

    // Warn when viewing a non-active focus module
    const activeId = state.config.activeModuleId;
    if (activeId && mod.id !== activeId) {
      el.nonActiveFocusId.textContent = activeId;
      el.nonActiveBanner.classList.remove("hidden");
    } else {
      el.nonActiveBanner.classList.add("hidden");
    }

    const isModeA = state.mode === "modeA";
    el.tabModeA.classList.toggle("active", isModeA);
    el.tabModeA.setAttribute("aria-selected", String(isModeA));
    el.tabModeB.classList.toggle("active", !isModeA);
    el.tabModeB.setAttribute("aria-selected", String(!isModeA));
    el.checksPanel.setAttribute(
      "aria-labelledby",
      isModeA ? "tab-mode-a" : "tab-mode-b"
    );

    // Sub-card pills when Mode B is active
    const modeBList = mod.modes.modeB || [];
    if (!isModeA && modeBList.length > 1) {
      el.submodeBar.replaceChildren();
      modeBList.forEach((sub, idx) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "submode-pill" + (idx === state.modeBIndex ? " active" : "");
        btn.textContent = sub.label;
        btn.setAttribute("aria-pressed", String(idx === state.modeBIndex));
        btn.addEventListener("click", () => {
          if (state.modeBIndex !== idx) {
            if (!confirmDiscardIfDirty()) return;
            state.modeBIndex = idx;
            resetChecksOnly();
            renderContextHeader();
            buildChecksDOM();
            updateValidationState();
          }
        });
        el.submodeBar.appendChild(btn);
      });
      el.submodeBar.classList.remove("hidden");
    } else {
      el.submodeBar.classList.add("hidden");
      el.submodeBar.replaceChildren();
    }
  }

  function renderSegmentedGroup(container, options, currentValue, onSelect) {
    container.replaceChildren();
    options.forEach((opt) => {
      const btn = document.createElement("button");
      btn.type = "button";
      const isSelected = currentValue === opt;
      btn.className = "seg-btn" + (isSelected ? " active" : "");
      btn.textContent = opt;
      btn.setAttribute("role", "radio");
      btn.setAttribute("aria-checked", String(isSelected));
      btn.addEventListener("click", () => {
        onSelect(opt);
      });
      container.appendChild(btn);
    });
  }

  function renderMetadataSelectors() {
    renderSegmentedGroup(
      el.wardSelector,
      state.config.wards || [],
      state.ward,
      (val) => {
        state.ward = val;
        saveMeta();
        renderMetadataSelectors();
        updateValidationState();
      }
    );

    renderSegmentedGroup(
      el.shiftSelector,
      state.config.shifts || [],
      state.shift,
      (val) => {
        state.shift = val;
        state.shiftManuallySetAt = Date.now();
        renderMetadataSelectors();
        renderShiftTally();
        updateValidationState();
      }
    );

    renderSegmentedGroup(
      el.roleSelector,
      state.config.roles || [],
      state.role,
      (val) => {
        state.role = val;
        saveMeta();
        renderMetadataSelectors();
        updateValidationState();
      }
    );
  }

  /**
   * Builds check cards once per module/mode switch.
   * Subsequent taps update classes and aria-checked in place (preserves focus & stops scroll jump).
   */
  function buildChecksDOM() {
    const subCard = getActiveSubCard();
    if (!subCard) return;

    const modePrefix = state.mode === "modeA" ? "Mode A" : "Mode B";
    el.checksHeading.textContent = `${modePrefix} · ${subCard.label}`;
    el.checksContainer.replaceChildren();

    const ciDisplayLabel = subCard.contraindicatedLabel || "Contraindicated";

    subCard.checks.forEach((check) => {
      const card = document.createElement("article");
      card.className = "card check-card";
      card.dataset.checkId = check.id;

      const header = document.createElement("div");
      header.className = "check-header";

      const code = document.createElement("span");
      code.className = "check-code";
      code.textContent = check.id;

      const text = document.createElement("p");
      text.className = "check-text";
      text.textContent = check.text;

      header.appendChild(code);
      header.appendChild(text);

      const optionsRow = document.createElement("div");
      optionsRow.className = "check-options";
      optionsRow.setAttribute("role", "radiogroup");
      optionsRow.setAttribute("aria-label", `${check.id}: ${check.text}`);

      CHECK_STATES.forEach((opt) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "state-btn";
        btn.dataset.checkId = check.id;
        btn.dataset.state = opt.value;
        btn.textContent =
          opt.value === "Contraindicated" ? ciDisplayLabel : opt.label;
        btn.setAttribute("role", "radio");
        btn.setAttribute("aria-checked", "false");
        btn.addEventListener("click", () => {
          state.checks[check.id] = opt.value;
          syncChecksDOMState();
          syncBarrierVisibilityAndState();
          updateValidationState();
        });
        optionsRow.appendChild(btn);
      });

      card.appendChild(header);
      card.appendChild(optionsRow);

      if (Array.isArray(check.subItems) && check.subItems.length > 0) {
        const wrap = document.createElement("div");
        wrap.className = "subitem-tags-wrap hidden";
        wrap.dataset.checkId = check.id;

        const label = document.createElement("span");
        label.className = "subitem-tags-label";
        label.textContent = "Which item failed? (optional 1-tap tag)";
        wrap.appendChild(label);

        const chipsRow = document.createElement("div");
        chipsRow.className = "subitem-chips";

        check.subItems.forEach((itemLabel) => {
          const chip = document.createElement("button");
          chip.type = "button";
          chip.className = "subitem-chip";
          chip.dataset.checkId = check.id;
          chip.dataset.subItem = itemLabel;
          chip.textContent = itemLabel;
          chip.setAttribute("aria-pressed", "false");
          chip.addEventListener("click", () => {
            if (!state.subItemTags[check.id]) {
              state.subItemTags[check.id] = new Set();
            }
            if (state.subItemTags[check.id].has(itemLabel)) {
              state.subItemTags[check.id].delete(itemLabel);
            } else {
              state.subItemTags[check.id].add(itemLabel);
            }
            syncChecksDOMState();
            syncSubItemTagsIntoNote();
          });
          chipsRow.appendChild(chip);
        });

        wrap.appendChild(chipsRow);
        card.appendChild(wrap);
      }

      el.checksContainer.appendChild(card);
    });

    syncChecksDOMState();
  }

  function syncSubItemTagsIntoNote() {
    const parts = [];
    ["C1", "C2", "C3", "C4"].forEach((id) => {
      const set = state.subItemTags[id];
      if (set && set.size > 0 && BARRIER_TRIGGER_STATES.has(state.checks[id])) {
        parts.push(`${id}: ${Array.from(set).join(", ")}`);
      }
    });
    const prefix = parts.length > 0 ? `[${parts.join("; ")}] ` : "";
    const stripped = state.freeNote.replace(/^\[(?:C[1-4]: [^\]]+)\]\s*/, "");
    const nextNote = (prefix + stripped).slice(0, 140);
    state.freeNote = nextNote;
    el.freeNote.value = nextNote;
    el.noteCounter.textContent = `${state.freeNote.length} / 140`;
    updatePhiWarningUI();
  }

  function syncChecksDOMState() {
    const buttons = el.checksContainer.querySelectorAll(".state-btn");
    buttons.forEach((btn) => {
      const checkId = btn.dataset.checkId;
      const val = btn.dataset.state;
      const isSelected = state.checks[checkId] === val;
      btn.classList.toggle("selected", isSelected);
      btn.setAttribute("aria-checked", String(isSelected));
    });

    let tagsCleared = false;
    const tagWraps = el.checksContainer.querySelectorAll(".subitem-tags-wrap");
    tagWraps.forEach((wrap) => {
      const checkId = wrap.dataset.checkId;
      const show = BARRIER_TRIGGER_STATES.has(state.checks[checkId]);
      wrap.classList.toggle("hidden", !show);
      if (!show && state.subItemTags[checkId] && state.subItemTags[checkId].size > 0) {
        state.subItemTags[checkId].clear();
        tagsCleared = true;
      }
      const chips = wrap.querySelectorAll(".subitem-chip");
      chips.forEach((chip) => {
        const active = Boolean(
          state.subItemTags[checkId] && state.subItemTags[checkId].has(chip.dataset.subItem)
        );
        chip.classList.toggle("selected", active);
        chip.setAttribute("aria-pressed", String(active));
      });
    });
    if (tagsCleared) {
      syncSubItemTagsIntoNote();
    }

    const answered = Object.values(state.checks).filter((v) => v !== null).length;
    el.checksProgress.textContent = `${answered} / 4`;
  }

  function buildBarrierDOM() {
    el.barrierOptions.replaceChildren();
    (state.config.barriers || []).forEach((item) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "barrier-btn";
      btn.dataset.code = item.code;
      btn.setAttribute("role", "radio");
      btn.setAttribute("aria-checked", "false");

      const codeSpan = document.createElement("span");
      codeSpan.className = "barrier-code";
      codeSpan.textContent = item.code.split("_")[0];

      const labelSpan = document.createElement("span");
      labelSpan.textContent = item.label;

      btn.appendChild(codeSpan);
      btn.appendChild(labelSpan);

      btn.addEventListener("click", () => {
        state.barrier = item.code;
        syncBarrierVisibilityAndState();
        updateValidationState();
      });

      el.barrierOptions.appendChild(btn);
    });
  }

  function syncBarrierVisibilityAndState() {
    const required = isBarrierRequired();
    if (!required) {
      state.barrier = null;
      el.barrierSection.classList.add("hidden");
    } else {
      el.barrierSection.classList.remove("hidden");
    }

    const buttons = el.barrierOptions.querySelectorAll(".barrier-btn");
    buttons.forEach((btn) => {
      const isSelected = state.barrier === btn.dataset.code;
      btn.classList.toggle("selected", isSelected);
      btn.setAttribute("aria-checked", String(isSelected));
    });
  }

  function updatePhiWarningUI() {
    const reason = detectPhiInNote(state.freeNote);
    if (reason) {
      el.phiWarningText.textContent = `Possible PHI detected (${reason}). Remove patient names, UHID/CR numbers, or bed numbers.`;
      el.phiWarning.classList.remove("hidden");
      el.freeNote.classList.add("phi-flagged");
    } else {
      el.phiWarning.classList.add("hidden");
      el.freeNote.classList.remove("phi-flagged");
    }
    return reason;
  }

  function updateValidationState() {
    const unanswered = Object.values(state.checks).filter((v) => v === null).length;
    const barrierNeeded = isBarrierRequired();
    const missingMeta = !state.ward || !state.shift || !state.role;
    const missingPaperDate = state.paperBackupMode && !state.paperObservedDate;

    let hint = "";
    let canSubmit = true;

    if (missingMeta) {
      hint = "Select Ward, Shift, and Role.";
      canSubmit = false;
    } else if (missingPaperDate) {
      hint = "Select the Observed Date from the paper backup sheet.";
      canSubmit = false;
    } else if (unanswered > 0) {
      const itemWord = unanswered === 1 ? "check" : "checks";
      hint = `${unanswered} ${itemWord} remaining.`;
      canSubmit = false;
    } else if (barrierNeeded && !state.barrier) {
      hint = "Select a Primary Barrier to submit.";
      canSubmit = false;
    } else {
      hint = state.paperBackupMode
        ? `Ready to log paper backup entry (${getEffectivePhase()}).`
        : "Ready to log.";
    }

    el.formHint.textContent = hint;
    el.btnSubmit.disabled = !canSubmit || state.isSubmitting;
    el.btnSubmit.textContent = state.isSubmitting ? "Submitting..." : "Log Audit Entry";
  }

  function resetChecksOnly() {
    state.checks = { C1: null, C2: null, C3: null, C4: null };
    state.subItemTags = {};
    state.barrier = null;
    state.freeNote = "";
    el.freeNote.value = "";
    el.noteCounter.textContent = "0 / 140";
    updatePhiWarningUI();
    syncBarrierVisibilityAndState();
  }

  /* ---------------- Modals & Accessibility ---------------- */

  function getFocusableElements(container) {
    return Array.from(
      container.querySelectorAll(
        'button:not([disabled]):not(.hidden), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])'
      )
    ).filter((node) => node.offsetParent !== null);
  }

  function lockBodyForModal(modalEl) {
    lastFocusedBeforeModal = document.activeElement;
    document.body.classList.add("modal-open");
    modalEl.classList.remove("hidden");
  }

  function unlockBodyFromModal(modalEl) {
    modalEl.classList.add("hidden");
    const anyOpen =
      !el.pinModal.classList.contains("hidden") ||
      !el.standardModal.classList.contains("hidden");
    if (!anyOpen) {
      document.body.classList.remove("modal-open");
      if (lastFocusedBeforeModal && typeof lastFocusedBeforeModal.focus === "function") {
        lastFocusedBeforeModal.focus();
      }
      lastFocusedBeforeModal = null;
    }
  }

  function openPinModal(allowCancel) {
    const hasPin = Boolean(getStoredPin());
    const canDismiss = allowCancel && hasPin;

    el.pinModalTitle.textContent = hasPin ? "Update Ward PIN" : "Enter Ward PIN";
    el.btnPinClose.classList.toggle("hidden", !canDismiss);
    el.btnPinCancel.classList.toggle("hidden", !canDismiss);
    el.pinError.classList.add("hidden");
    el.pinError.textContent = "";
    el.pinInput.value = "";
    lockBodyForModal(el.pinModal);
    setTimeout(() => el.pinInput.focus(), 50);
  }

  function closePinModal() {
    if (!getStoredPin()) return;
    unlockBodyFromModal(el.pinModal);
  }

  function openStandardCard() {
    const mod = getActiveModule();
    if (!mod || !mod.standardCard) return;

    el.stdModuleId.textContent = mod.id;
    el.stdModalTitle.textContent = mod.title;

    const sc = mod.standardCard;
    el.stdModalBody.replaceChildren();

    const goal = document.createElement("p");
    goal.className = "std-goal";
    goal.textContent = sc.goal;
    el.stdModalBody.appendChild(goal);

    const rulesHeading = document.createElement("h3");
    rulesHeading.className = "std-section-title";
    rulesHeading.textContent = "Clinical Standard Rules";
    el.stdModalBody.appendChild(rulesHeading);

    const ul = document.createElement("ul");
    ul.className = "std-list";
    (sc.rules || []).forEach((rule) => {
      const li = document.createElement("li");
      li.textContent = rule;
      ul.appendChild(li);
    });
    el.stdModalBody.appendChild(ul);

    const legendHeading = document.createElement("h3");
    legendHeading.className = "std-section-title";
    legendHeading.textContent = "Check State Definitions";
    el.stdModalBody.appendChild(legendHeading);

    const legend = document.createElement("div");
    legend.className = "std-legend";
    const defs = [
      ["yes", "Yes — Observed compliant"],
      ["no", "No — Not met (requires Barrier B1–B4)"],
      ["na", "Equip N/A — Supply missing (requires Barrier B1)"],
      ["ci", "Contraindicated / Not Obs — Excluded from denominator"]
    ];
    defs.forEach(([cls, label]) => {
      const row = document.createElement("div");
      row.className = "std-legend-item";
      const dot = document.createElement("span");
      dot.className = `legend-dot ${cls}`;
      const text = document.createElement("span");
      text.textContent = label;
      row.appendChild(dot);
      row.appendChild(text);
      legend.appendChild(row);
    });
    el.stdModalBody.appendChild(legend);

    if (sc.scoringNotes) {
      const notes = document.createElement("p");
      notes.className = "std-notes";
      notes.textContent = sc.scoringNotes;
      el.stdModalBody.appendChild(notes);
    }

    if (Array.isArray(sc.references) && sc.references.length > 0) {
      const refsWrap = document.createElement("div");
      refsWrap.className = "std-refs";

      const refsHeading = document.createElement("h4");
      refsHeading.textContent = "References";
      refsWrap.appendChild(refsHeading);

      const refsList = document.createElement("ul");
      refsList.className = "std-refs-list";
      sc.references.forEach((ref) => {
        const li = document.createElement("li");
        li.textContent = ref;
        refsList.appendChild(li);
      });
      refsWrap.appendChild(refsList);
      el.stdModalBody.appendChild(refsWrap);
    }

    lockBodyForModal(el.standardModal);
    setTimeout(() => el.btnStdClose.focus(), 50);
  }

  function closeStandardCard() {
    unlockBodyFromModal(el.standardModal);
  }

  /* ---------------- Network & Offline Sync ---------------- */

  async function postPayload(payload) {
    const endpoint = ((state.config && state.config.endpointUrl) || "").trim();
    if (!endpoint) {
      return { ok: false, reason: "no_endpoint" };
    }

    const pin = getStoredPin();
    const body = JSON.stringify({
      ...payload,
      ward_pin: pin || ""
    });

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

    try {
      const res = await fetch(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "text/plain;charset=utf-8"
        },
        body,
        redirect: "follow",
        signal: controller.signal
      });

      clearTimeout(timeoutId);

      if (!res.ok) {
        return { ok: false, reason: "network" };
      }

      const data = await res.json();
      if (data && data.status === "ok") {
        return { ok: true };
      }

      const code = String((data && data.code) || "");
      const msg = (data && data.message) || "Submission rejected";

      if (code === "INVALID_PIN" || /pin/i.test(msg)) {
        return { ok: false, reason: "invalid_pin", message: msg };
      }
      if (code === "TRANSIENT_BUSY" || /busy|retry|too many/i.test(msg)) {
        return { ok: false, reason: "transient_busy", message: msg };
      }
      if (code === "VALIDATION_ERROR") {
        return { ok: false, reason: "validation_error", message: msg };
      }
      return { ok: false, reason: "transient_busy", message: msg };
    } catch {
      clearTimeout(timeoutId);
      return { ok: false, reason: "network" };
    }
  }

  async function syncOfflineQueue(showFeedback = false) {
    if (state.isSyncing) return;
    const queue = getOfflineQueue();
    if (queue.length === 0) return;

    const endpoint = ((state.config && state.config.endpointUrl) || "").trim();
    if (!endpoint) {
      if (showFeedback) {
        showToast("Set endpointUrl in modules.json to sync.");
      }
      return;
    }

    if (!navigator.onLine) {
      if (showFeedback) {
        showToast("Device is offline. Will sync when connected.");
      }
      return;
    }

    state.isSyncing = true;
    renderOfflineBanner();

    const remaining = [];
    let syncedCount = 0;
    let quarantinedCount = 0;
    let pinFailed = false;

    for (let i = 0; i < queue.length; i += 1) {
      const item = queue[i];
      const result = await postPayload(item);
      if (result.ok) {
        syncedCount += 1;
      } else if (result.reason === "invalid_pin") {
        pinFailed = true;
        remaining.push(...queue.slice(i));
        break;
      } else if (
        result.reason === "network" ||
        result.reason === "no_endpoint" ||
        result.reason === "transient_busy"
      ) {
        // Keep in queue for retry — never drop valid clinical audits on transient contention
        remaining.push(...queue.slice(i));
        break;
      } else if (result.reason === "validation_error") {
        // Quarantine malformed entry locally instead of silently deleting it
        quarantineInvalidItem(item, result.message);
        quarantinedCount += 1;
      } else {
        remaining.push(...queue.slice(i));
        break;
      }
    }

    state.isSyncing = false;
    setOfflineQueue(remaining);

    if (pinFailed) {
      showToast("Invalid Ward PIN. Update PIN and tap sync.", 3400);
      openPinModal(true);
    } else if (syncedCount > 0 && quarantinedCount > 0) {
      showToast(
        `${syncedCount} synced; ${quarantinedCount} invalid entry quarantined locally.`,
        3600
      );
    } else if (syncedCount > 0) {
      const noun = syncedCount === 1 ? "entry" : "entries";
      showToast(`${syncedCount} offline ${noun} synced.`);
    } else if (quarantinedCount > 0) {
      showToast(`${quarantinedCount} invalid offline entry quarantined locally.`, 3400);
    } else if (showFeedback) {
      showToast("Sync unavailable right now. Entries remain saved offline.");
    }
  }

  async function handleSubmit(event) {
    event.preventDefault();
    if (state.isSubmitting) return;

    const pin = getStoredPin();
    if (!pin) {
      openPinModal(false);
      return;
    }

    const mod = getActiveModule();
    const subCard = getActiveSubCard();
    if (!mod || !subCard) return;

    // PHI Guardrail check before submission
    const phiReason = updatePhiWarningUI();
    if (phiReason) {
      const proceed = window.confirm(
        `Your Operational Note may contain PHI (${phiReason}).\n\nClick Cancel to edit and remove identifiers, or OK only if this is non-identifying equipment/system text.`
      );
      if (!proceed) {
        el.freeNote.focus();
        return;
      }
    }

    const observedAt =
      state.paperBackupMode && state.paperObservedDate
        ? new Date(`${state.paperObservedDate}T12:00:00`).toISOString()
        : new Date().toISOString();

    const payload = {
      Submission_ID: generateUUID(),
      Module_ID: mod.id,
      Sub_Mode: subCard.subMode,
      Phase: getEffectivePhase(),
      Ward: state.ward,
      Shift: state.shift,
      Role: state.role,
      C1: state.checks.C1,
      C2: state.checks.C2,
      C3: state.checks.C3,
      C4: state.checks.C4,
      Barrier: isBarrierRequired() ? state.barrier : "",
      Free_Note: state.freeNote.trim().slice(0, 140),
      Observed_At: observedAt,
      Entry_Source: state.paperBackupMode ? "Paper_Backup" : "Live"
    };

    state.isSubmitting = true;
    updateValidationState();

    const result = await postPayload(payload);

    state.isSubmitting = false;

    if (result.ok) {
      incrementShiftTally();
      showToast("Entry logged.");
      resetForNextBed();
      if (getOfflineQueue().length > 0) {
        syncOfflineQueue(false);
      }
    } else if (result.reason === "invalid_pin") {
      updateValidationState();
      showToast("Invalid Ward PIN. Update PIN and resubmit.", 3400);
      openPinModal(true);
    } else if (result.reason === "validation_error") {
      updateValidationState();
      showToast(result.message || "Submission rejected. Check entry.", 3400);
    } else {
      // Offline, 12s timeout, transient server busy, or endpointUrl not yet set
      enqueueOffline(payload);
      incrementShiftTally();
      const msg =
        result.reason === "no_endpoint"
          ? "Saved locally. Configure endpointUrl in modules.json."
          : "Saved offline for auto-sync.";
      showToast(msg, 3000);
      resetForNextBed();
    }
  }

  function resetForNextBed() {
    resetChecksOnly();
    syncChecksDOMState();

    // Auto-refresh shift from clock unless manually overridden within the last 30 min
    const thirtyMinMs = 30 * 60 * 1000;
    if (
      !state.paperBackupMode &&
      Date.now() - state.shiftManuallySetAt > thirtyMinMs
    ) {
      const clockShift = suggestShiftFromClock(state.config.shifts || []);
      if (clockShift && clockShift !== state.shift) {
        state.shift = clockShift;
        renderMetadataSelectors();
        renderShiftTally();
      }
    }

    renderContextHeader();
    updateValidationState();
    el.checksHeading.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  /* ---------------- Event Wiring ---------------- */

  function bindEvents() {
    el.btnThemeToggle.addEventListener("click", () => {
      const nextDark = !document.body.classList.contains("dark-mode");
      applyTheme(nextDark);
      try {
        localStorage.setItem(STORAGE_KEYS.THEME, nextDark ? "dark" : "light");
      } catch {
        // Ignore storage errors
      }
    });

    el.moduleSelector.addEventListener("change", (e) => {
      const nextId = e.target.value;
      if (!confirmDiscardIfDirty()) {
        el.moduleSelector.value = state.moduleId;
        return;
      }
      state.moduleId = nextId;
      state.mode = "modeA";
      state.modeBIndex = 0;
      resetChecksOnly();
      renderContextHeader();
      buildChecksDOM();
      updateValidationState();
    });

    el.tabModeA.addEventListener("click", () => {
      if (state.mode !== "modeA") {
        if (!confirmDiscardIfDirty()) return;
        state.mode = "modeA";
        resetChecksOnly();
        renderContextHeader();
        buildChecksDOM();
        updateValidationState();
      }
    });

    el.tabModeB.addEventListener("click", () => {
      if (state.mode !== "modeB") {
        if (!confirmDiscardIfDirty()) return;
        state.mode = "modeB";
        state.modeBIndex = 0;
        resetChecksOnly();
        renderContextHeader();
        buildChecksDOM();
        updateValidationState();
      }
    });

    el.paperEntryToggle.addEventListener("change", (e) => {
      state.paperBackupMode = Boolean(e.target.checked);
      el.paperDateRow.classList.toggle("hidden", !state.paperBackupMode);
      if (state.paperBackupMode && !state.paperObservedDate) {
        state.paperObservedDate = todayLocalDateString();
        el.paperObservedDate.value = state.paperObservedDate;
      }
      renderContextHeader();
      updateValidationState();
    });

    el.paperObservedDate.addEventListener("change", (e) => {
      state.paperObservedDate = e.target.value;
      renderContextHeader();
      updateValidationState();
    });

    el.freeNote.addEventListener("input", (e) => {
      state.freeNote = e.target.value.slice(0, 140);
      el.noteCounter.textContent = `${state.freeNote.length} / 140`;
      updatePhiWarningUI();
    });

    el.auditForm.addEventListener("submit", handleSubmit);

    el.offlineBanner.addEventListener("click", () => {
      syncOfflineQueue(true);
    });

    window.addEventListener("online", () => {
      syncOfflineQueue(false);
    });

    // PIN Modal events
    el.btnChangePin.addEventListener("click", () => openPinModal(true));
    el.btnPinClose.addEventListener("click", closePinModal);
    el.btnPinCancel.addEventListener("click", closePinModal);

    el.pinInput.addEventListener("input", (e) => {
      e.target.value = e.target.value.replace(/\D/g, "").slice(0, 4);
      el.pinError.classList.add("hidden");
    });

    el.pinForm.addEventListener("submit", (e) => {
      e.preventDefault();
      const val = el.pinInput.value.trim();
      if (!/^\d{4}$/.test(val)) {
        el.pinError.textContent = "Enter exactly 4 numeric digits.";
        el.pinError.classList.remove("hidden");
        return;
      }
      setStoredPin(val);
      unlockBodyFromModal(el.pinModal);
      showToast("Ward PIN saved.");
      if (getOfflineQueue().length > 0 && navigator.onLine) {
        syncOfflineQueue(false);
      }
    });

    // Standard Card Modal events
    el.btnStandardCard.addEventListener("click", openStandardCard);
    el.btnStdClose.addEventListener("click", closeStandardCard);
    el.standardModal.addEventListener("click", (e) => {
      if (e.target === el.standardModal) {
        closeStandardCard();
      }
    });

    // Modal Escape + Tab Focus Trap
    document.addEventListener("keydown", (e) => {
      const openModal = !el.standardModal.classList.contains("hidden")
        ? el.standardModal
        : !el.pinModal.classList.contains("hidden")
        ? el.pinModal
        : null;

      if (!openModal) return;

      if (e.key === "Escape") {
        if (openModal === el.standardModal) {
          closeStandardCard();
        } else if (openModal === el.pinModal && getStoredPin()) {
          closePinModal();
        }
        return;
      }

      if (e.key === "Tab") {
        const focusables = getFocusableElements(openModal);
        if (focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    });
  }

  function registerServiceWorker() {
    if ("serviceWorker" in navigator && window.location.protocol !== "file:") {
      navigator.serviceWorker.register("./sw.js").catch(() => {
        // Non-fatal if SW registration fails in restricted WebViews
      });
    }
  }

  /* ---------------- Initialization ---------------- */

  async function init() {
    initTheme();
    bindEvents();
    registerServiceWorker();

    try {
      const response = await fetch("./modules.json");
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      state.baseConfig = await response.json();
      state.config = mergeLiveConfig(state.baseConfig, loadCachedLiveConfig());
    } catch {
      el.activeModuleTitle.textContent =
        "Unable to load modules.json. Serve this app over HTTP or HTTPS.";
      el.formHint.textContent = "Configuration unavailable.";
      return;
    }

    state.moduleId = state.config.activeModuleId || state.config.modules[0].id;
    state.mode = "modeA";
    state.modeBIndex = 0;

    const savedMeta = loadSavedMeta();
    const wards = state.config.wards || [];
    const shifts = state.config.shifts || [];
    const roles = state.config.roles || [];

    state.ward = wards.includes(savedMeta.ward) ? savedMeta.ward : wards[0] || null;
    state.shift = suggestShiftFromClock(shifts);
    state.role = roles.includes(savedMeta.role) ? savedMeta.role : roles[0] || null;
    el.paperObservedDate.max = todayLocalDateString();

    renderModuleSelector();
    renderContextHeader();
    renderMetadataSelectors();
    buildBarrierDOM();
    buildChecksDOM();
    syncBarrierVisibilityAndState();
    renderOfflineBanner();
    renderShiftTally();
    updateValidationState();

    if (!getStoredPin()) {
      openPinModal(false);
    } else if (getOfflineQueue().length > 0 && navigator.onLine) {
      syncOfflineQueue(false);
    }

    // Non-blocking background refresh of live Cycle_Control settings from Master Sheet
    refreshLiveConfigFromSheet();
  }

  init();
})();
