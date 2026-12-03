/**
 * Digital Danjiki Dojo — Main UI Controller
 * Wires Gemini Decision 1 MonitorEngine, QuotaManager, AlertSystem,
 * Zen Enso Fasting Timer, lazy 5-language i18n, Light/Dark themes, and PWA lifecycle.
 */

import {
  SUPPORTED_LANGS,
  LANG_LOCALES,
  detectInitialLang,
  loadLanguagePack,
  translate,
  applyDomTranslations,
} from './i18n.js';
import {
  loadApiKey,
  saveApiKey,
  clearApiKey,
  loadSettings,
  saveSettings,
  loadFastingSession,
  saveFastingSession,
  loadLogs,
  saveLogs,
  loadIncidents,
  saveIncidents,
  loadTheme,
  saveTheme,
  loadLang,
  saveLang,
} from './storage.js';
import { QuotaManager } from './quotaManager.js';
import { verifyApiKey } from './decisionsApi.js';
import { AlertSystem } from './alertSystem.js';
import { MonitorEngine } from './monitorEngine.js';

const ENSO_CIRCUMFERENCE = 2 * Math.PI * 84; // 527.79

const state = {
  lang: 'ja',
  theme: 'system',
  apiKey: '',
  persistKey: true,
  settings: loadSettings(),
  session: loadFastingSession(),
  logs: loadLogs(),
  incidents: loadIncidents(),
  activeLogTab: 'all',
  lastDecision: null,
  activeBanner: null, // { incident, isDemo }
  activeError: null,  // { key, vars }
  setupStatus: null,  // { key, vars, kind }
  startingCamera: false,
  verifyToken: 0,
  setupHideTimer: null,
  lastTimerSecond: -1,
  cachedCameras: [],
  engineState: {
    running: false,
    phase: 'idle',
    absentStreak: 0,
    eatingStreak: 0,
    currentIntervalSec: 6,
    nextCheckAt: null,
    recordStartedAt: null,
    recordDurationMs: 6000,
  },
  deferredInstallPrompt: null,
};

const quotaManager = new QuotaManager({ persist: true });
const alertSystem = new AlertSystem();
const $ = (id) => document.getElementById(id);

function t(key, vars) {
  return translate(state.lang, key, vars);
}

function activeLocale() {
  return LANG_LOCALES[state.lang] || 'ja-JP';
}

function formatDuration(ms) {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function formatTime(ts) {
  try {
    return new Date(ts).toLocaleTimeString(activeLocale(), {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch {
    return new Date(ts).toISOString().slice(11, 19);
  }
}

function formatPercent(p) {
  if (typeof p !== 'number' || !Number.isFinite(p)) return '--';
  return `${Math.round(p * 100)}%`;
}

// -------------------- Theme & Language --------------------

function applyTheme(themePref) {
  state.theme = themePref;
  const isDark =
    themePref === 'dark' ||
    (themePref === 'system' && globalThis.matchMedia?.('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = isDark ? 'dark' : 'light';
  const metaTheme = $('meta-theme-color');
  if (metaTheme) metaTheme.setAttribute('content', isDark ? '#101210' : '#1b5a40');
  const select = $('theme-select');
  if (select && select.value !== themePref) select.value = themePref;
}

async function applyLanguage(lang, { persist = true, skipStaticDom = false } = {}) {
  if (!SUPPORTED_LANGS.includes(lang)) return;
  try {
    await loadLanguagePack(lang);
  } catch {
    // Fall back to already loaded Japanese dictionary if offline & uncached
    lang = 'ja';
  }
  state.lang = lang;
  if (persist) saveLang(lang);
  if (!skipStaticDom) {
    applyDomTranslations(lang, document);
  }

  const langSelect = $('lang-select');
  if (langSelect && langSelect.value !== lang) langSelect.value = lang;

  updateApiKeyUi();
  updateNotificationButton();
  renderCameraOptions();
  renderSetupStatus();
  renderGuardError();
  renderActiveBanner();
  renderGuardStatus();
  renderMetrics();
  renderTimer(true);
  renderQuota();
  renderLogs();
}

// -------------------- API Key Onboarding --------------------

function resetKeyInputMask() {
  const input = $('api-key-input');
  const toggle = $('btn-toggle-key-vis');
  if (input) input.type = 'password';
  if (toggle) toggle.setAttribute('aria-pressed', 'false');
}

function updateApiKeyUi() {
  const hasKey = Boolean(state.apiKey);
  const setupSection = $('api-setup-section');
  const openBtn = $('btn-open-key');
  const openBtnLabel = $('btn-open-key-label');
  const deleteBtn = $('btn-delete-key');
  const closeBtn = $('btn-close-setup');

  if (openBtnLabel) {
    openBtnLabel.textContent = hasKey ? t('btn_api_key_ready') : t('btn_api_key');
  }
  if (openBtn) {
    openBtn.classList.toggle('btn-key-ready', hasKey);
    openBtn.classList.toggle('btn-secondary', !hasKey);
  }
  if (deleteBtn) deleteBtn.hidden = !hasKey;
  if (closeBtn) closeBtn.hidden = !hasKey;
  if (setupSection && !hasKey) {
    setupSection.hidden = false;
  }
}

function setSetupStatus(key, vars = null, kind = '') {
  state.setupStatus = key ? { key, vars, kind } : null;
  renderSetupStatus();
}

function renderSetupStatus() {
  const el = $('setup-status');
  if (!el) return;
  el.classList.remove('is-ok', 'is-error');
  if (!state.setupStatus) {
    el.textContent = '';
    return;
  }
  el.textContent = t(state.setupStatus.key, state.setupStatus.vars);
  if (state.setupStatus.kind === 'ok') el.classList.add('is-ok');
  if (state.setupStatus.kind === 'error') el.classList.add('is-error');
}

function openSetupPanel() {
  if (state.setupHideTimer) {
    clearTimeout(state.setupHideTimer);
    state.setupHideTimer = null;
  }
  const section = $('api-setup-section');
  if (!section) return;
  resetKeyInputMask();
  section.hidden = false;
  section.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  const input = $('api-key-input');
  if (input) {
    input.value = state.apiKey;
    input.focus();
  }
}

function closeSetupPanel() {
  if (state.setupHideTimer) {
    clearTimeout(state.setupHideTimer);
    state.setupHideTimer = null;
  }
  resetKeyInputMask();
  const input = $('api-key-input');
  if (input) input.value = '';
  const section = $('api-setup-section');
  if (section) section.hidden = true;
}

// -------------------- Notification Permission --------------------

function updateNotificationButton() {
  const btn = $('btn-notif-perm');
  if (!btn) return;
  const perm = alertSystem.getNotificationPermission();
  if (perm === 'unsupported') {
    btn.hidden = true;
    return;
  }
  btn.hidden = false;
  if (perm === 'granted') {
    btn.textContent = t('notif_granted');
    btn.classList.add('btn-key-ready');
    btn.classList.remove('btn-secondary');
  } else if (perm === 'denied') {
    btn.textContent = t('notif_denied');
    btn.classList.remove('btn-key-ready');
    btn.classList.add('btn-secondary');
  } else {
    btn.textContent = t('notif_prompt');
    btn.classList.remove('btn-key-ready');
    btn.classList.add('btn-secondary');
  }
}

// -------------------- Guard Error & Alert Banner --------------------

function setGuardError(key, vars = null) {
  state.activeError = key ? { key, vars } : null;
  renderGuardError();
}

function renderGuardError() {
  const el = $('guard-error');
  if (!el) return;
  if (!state.activeError) {
    el.hidden = true;
    el.textContent = '';
    return;
  }
  el.textContent = t(state.activeError.key, state.activeError.vars);
  el.hidden = false;
}

function showEatingBanner(incident, isDemo = false) {
  state.activeBanner = { incident, isDemo };
  renderActiveBanner();
}

function hideEatingBanner() {
  state.activeBanner = null;
  renderActiveBanner();
}

function renderActiveBanner() {
  const banner = $('eating-alert-banner');
  const titleEl = $('alert-banner-title');
  const bodyEl = $('alert-banner-body');
  const fpBtn = $('btn-false-positive');
  if (!banner || !titleEl || !bodyEl) return;

  if (!state.activeBanner) {
    banner.hidden = true;
    bodyEl.textContent = '';
    return;
  }

  const { incident, isDemo } = state.activeBanner;
  const probPct = Math.round((incident.prob ?? 0) * 100);
  titleEl.textContent = isDemo ? t('alert_banner_title_demo') : t('alert_banner_title');
  bodyEl.textContent =
    incident.reason === 'drinking'
      ? t('alert_banner_body_drink', { streak: incident.streak, prob: probPct })
      : t('alert_banner_body', { streak: incident.streak, prob: probPct });

  if (fpBtn) fpBtn.hidden = isDemo;
  banner.hidden = false;
}

function revokeIncident(incidentId) {
  const target = state.incidents.find((item) => item.id === incidentId);
  if (!target || target.revoked) return;
  target.revoked = true;
  saveIncidents(state.incidents);

  // Only adjust active session counters if this incident belongs to the active fasting session
  const matchesCurrentSession =
    state.session.active &&
    target.sessionStartedAt != null &&
    state.session.startedAt === target.sessionStartedAt;
  if (matchesCurrentSession) {
    state.session.violations = Math.max(0, state.session.violations - 1);
    state.session.falsePositives += 1;
    saveFastingSession(state.session);
  }

  if (state.activeBanner && !state.activeBanner.isDemo && state.activeBanner.incident.id === incidentId) {
    hideEatingBanner();
  }
  renderTimer(true);
  renderLogs();
}

// -------------------- Guard Engine Wiring --------------------

const monitor = new MonitorEngine({
  quotaManager,
  getApiKey: () => state.apiKey,
  getSettings: () => state.settings,
  onStateChange(next) {
    state.engineState = next;
    renderGuardStatus();
    renderQuota();
  },
  onDecision(decision) {
    state.lastDecision = decision;
    setGuardError(null);
    state.logs.unshift({
      id: `${decision.timestamp}-${Math.random().toString(36).slice(2, 7)}`,
      timestamp: decision.timestamp,
      verdict: decision.verdict,
      pPerson: decision.metrics.pPerson,
      pEating: decision.metrics.pEating,
      activity: decision.metrics.activity,
      intensity: decision.metrics.intensityScore,
      tokens: decision.tokens,
      latencyMs: decision.latencyMs,
      resolution: decision.resolution,
      nextIntervalSec: decision.nextIntervalSec,
      eatingStreak: decision.eatingStreak,
      requiredStreak: decision.requiredStreak,
    });
    state.logs = state.logs.slice(0, 60);
    saveLogs(state.logs);

    renderGuardStatus();
    renderMetrics();
    renderQuota();
    renderLogs();
  },
  onEatingConfirmed(decision) {
    const isDrink = decision.violationReason === 'drinking';
    const relevantProb = isDrink
      ? (decision.metrics.pDrinking ?? decision.metrics.activityConfidence ?? 0.8)
      : (decision.metrics.pEating ?? 0.8);

    const incident = {
      id: `inc-${decision.timestamp}-${Math.random().toString(36).slice(2, 6)}`,
      timestamp: decision.timestamp,
      prob: relevantProb,
      intensity: decision.metrics.intensityScore,
      streak: decision.eatingStreak,
      reason: decision.violationReason || 'eating_food',
      revoked: false,
      sessionStartedAt: state.session.active ? state.session.startedAt : null,
    };
    state.incidents.unshift(incident);
    state.incidents = state.incidents.slice(0, 40);
    saveIncidents(state.incidents);

    state.session.violations += 1;
    saveFastingSession(state.session);
    renderTimer(true);
    renderLogs();

    showEatingBanner(incident, false);

    const probPct = Math.round(relevantProb * 100);
    alertSystem.triggerEatingAlert({
      title: t('alert_notif_title'),
      body: isDrink ? t('alert_notif_body_drink', { prob: probPct }) : t('alert_notif_body', { prob: probPct }),
      voiceText: t('alert_voice_text'),
      lang: state.lang,
      soundEnabled: state.settings.soundEnabled,
      voiceEnabled: state.settings.voiceEnabled,
      notificationEnabled: state.settings.notificationEnabled,
      cooldownSec: state.settings.alertCooldownSec,
    });
  },
  onError(err) {
    const code = err?.code || 'unknown';
    if (err?.fatal) {
      monitor.stopCamera();
      syncGuardButtons(false);
      const fill = $('clip-progress-fill');
      if (fill) fill.style.width = '0%';
    }

    if (code === 'invalid_api_key' || code === 'missing_api_key') {
      setGuardError('setup_error_invalid');
      openSetupPanel();
      setSetupStatus('setup_error_invalid', null, 'error');
    } else if (code === 'rpd_exhausted') {
      setGuardError('err_rpd_exhausted');
    } else if (code === 'rate_limited' || code === 'tpm_throttled' || code === 'rpm_throttled') {
      const sec = Math.max(1, Math.ceil((err.waitMs || 15000) / 1000));
      setGuardError('err_rate_limited', { sec });
    } else if (code === 'safety_blocked') {
      setGuardError('err_safety_blocked');
    } else if (code === 'camera_disconnected') {
      setGuardError('err_camera_disconnected');
    } else {
      setGuardError('err_api_generic');
    }
    renderGuardStatus();
  },
});

function syncGuardButtons(running) {
  const startBtn = $('btn-start-guard');
  const stopBtn = $('btn-stop-guard');
  const placeholder = $('camera-placeholder');
  if (startBtn) startBtn.hidden = running;
  if (stopBtn) stopBtn.hidden = !running;
  if (placeholder) placeholder.hidden = running;
}

function renderCameraOptions() {
  const select = $('camera-select');
  if (!select) return;
  const current = state.settings.preferredCameraId || '';
  select.replaceChildren();

  const defaultOpt = document.createElement('option');
  defaultOpt.value = '';
  defaultOpt.textContent = t('camera_default');
  select.appendChild(defaultOpt);

  state.cachedCameras.forEach((cam, idx) => {
    const opt = document.createElement('option');
    opt.value = cam.deviceId;
    opt.textContent = cam.label || t('camera_numbered', { n: idx + 1 });
    if (cam.deviceId === current) opt.selected = true;
    select.appendChild(opt);
  });
}

async function populateCameras() {
  state.cachedCameras = await monitor.listCameras();
  renderCameraOptions();
}

async function startGuarding() {
  if (state.startingCamera) return;
  setGuardError(null);
  if (!state.apiKey) {
    setGuardError('err_need_key_first');
    openSetupPanel();
    return;
  }

  state.startingCamera = true;
  const startBtn = $('btn-start-guard');
  if (startBtn) startBtn.disabled = true;

  alertSystem.unlockAudio().catch(() => {});

  try {
    const camRes = await monitor.startCamera($('camera-video'), state.settings.preferredCameraId);
    if (camRes.superseded) return;
    if (camRes.fellBackToDefault && state.settings.preferredCameraId) {
      updateSettings({ preferredCameraId: '' });
    }
    await populateCameras();
  } catch (err) {
    if (err?.message === 'CAMERA_UNSUPPORTED') {
      setGuardError('err_camera_unsupported');
    } else {
      setGuardError('err_camera_denied');
    }
    return;
  } finally {
    state.startingCamera = false;
    if (startBtn) startBtn.disabled = false;
  }

  // Clear previous session verdict so new session never flashes stale red alert
  state.lastDecision = null;
  hideEatingBanner();
  renderMetrics();

  // Auto-start fasting timer if not already running
  if (!state.session.active) {
    state.session = {
      active: true,
      startedAt: Date.now(),
      targetHours: state.settings.targetHours,
      violations: 0,
      falsePositives: 0,
    };
    saveFastingSession(state.session);
    renderTimer(true);
  }

  if (state.settings.notificationEnabled && alertSystem.getNotificationPermission() === 'default') {
    alertSystem.requestNotificationPermission().then(updateNotificationButton).catch(() => {});
  }

  syncGuardButtons(true);
  monitor.start();
}

function stopGuarding() {
  monitor.stop();
  monitor.stopCamera();
  syncGuardButtons(false);
  const fill = $('clip-progress-fill');
  if (fill) fill.style.width = '0%';
  renderGuardStatus();
}

// -------------------- Renderers --------------------

function renderGuardStatus() {
  const pill = $('guard-status-pill');
  const textEl = $('guard-status-text');
  const streakPill = $('streak-pill');
  const wakeBtn = $('btn-wake-now');
  if (!pill || !textEl) return;

  const es = state.engineState;
  const dec = state.lastDecision;

  pill.className = 'status-pill';
  let label = t('status_idle');

  if (!es.running) {
    label = t('status_idle');
  } else if (es.phase === 'quiet_pause') {
    pill.classList.add('state-sleeping');
    label = t('status_quiet_pause');
  } else if (es.phase === 'throttled') {
    pill.classList.add('state-throttled');
    const sec = es.nextCheckAt ? Math.max(1, Math.ceil((es.nextCheckAt - Date.now()) / 1000)) : 10;
    label = t('status_throttled', { sec });
  } else if (es.phase === 'backoff') {
    pill.classList.add('state-backoff');
    const sec = es.nextCheckAt ? Math.max(1, Math.ceil((es.nextCheckAt - Date.now()) / 1000)) : es.currentIntervalSec;
    label = t('status_backoff', { sec });
  } else if (dec) {
    if (dec.alertTriggered || dec.continuingEating) {
      pill.classList.add('state-eating');
      label = t('status_eating');
    } else if (dec.verifyingEating) {
      pill.classList.add('state-verifying');
      label = t('status_verifying', { cur: dec.eatingStreak, req: state.settings.consecutiveHitsRequired });
    } else if (dec.verdict === 'hydration') {
      pill.classList.add('state-hydration');
      label = t('status_hydration');
    } else if (dec.verdict === 'away') {
      pill.classList.add('state-away');
      label = t('status_away');
    } else if (dec.verdict === 'sleeping') {
      pill.classList.add('state-sleeping');
      label = t('status_sleeping');
    } else if (dec.verdict === 'ambiguous') {
      pill.classList.add('state-ambiguous');
      label = t('status_ambiguous');
    } else {
      pill.classList.add('state-fasting');
      label = es.phase === 'analyzing' ? t('status_analyzing') : t('status_fasting');
    }
  } else {
    pill.classList.add('state-fasting');
    label = es.absentStreak > 0 ? t('status_recording_probe') : t('status_recording');
  }

  textEl.textContent = label;

  if (streakPill) {
    if (es.running && es.eatingStreak > 0 && es.eatingStreak < state.settings.consecutiveHitsRequired) {
      streakPill.hidden = false;
      streakPill.textContent = `${es.eatingStreak} / ${state.settings.consecutiveHitsRequired}`;
    } else {
      streakPill.hidden = true;
    }
  }

  if (wakeBtn) {
    // Only show Check Now during away/sleep backoff (not during hard quiet pause)
    wakeBtn.hidden = !(es.running && es.phase === 'backoff');
  }

  const intervalEl = $('meta-interval');
  if (intervalEl) intervalEl.textContent = t('unit_sec', { n: es.currentIntervalSec });
}

function renderMetrics() {
  const dec = state.lastDecision;
  const pEl = $('metric-person-val');
  const eEl = $('metric-eating-val');
  const iEl = $('metric-intensity-val');
  const aEl = $('metric-activity-val');
  const resEl = $('meta-resolution');
  const latEl = $('meta-latency');

  if (!dec) {
    if (pEl) pEl.textContent = '--';
    if (eEl) eEl.textContent = '--';
    if (iEl) iEl.textContent = '--';
    if (aEl) aEl.textContent = '--';
    if (resEl) resEl.textContent = '--';
    if (latEl) latEl.textContent = '--';
    return;
  }

  if (pEl) pEl.textContent = formatPercent(dec.metrics.pPerson);
  if (eEl) eEl.textContent = formatPercent(dec.metrics.pEating);
  if (iEl) iEl.textContent = `${dec.metrics.intensityScore.toFixed(2)} / 3`;
  if (aEl) aEl.textContent = t(`act_${dec.metrics.activity}`);
  if (resEl) resEl.textContent = dec.resolution === 'high' ? t('res_high') : t('res_low');
  if (latEl) latEl.textContent = `${dec.latencyMs}ms · ${t('unit_tok', { n: dec.tokens })}`;
}

function renderTimer(force = false) {
  const targetMs = (state.session.targetHours || state.settings.targetHours || 16) * 3600 * 1000;
  let elapsedMs = 0;
  if (state.session.active && state.session.startedAt) {
    elapsedMs = Math.max(0, Date.now() - state.session.startedAt);
  }

  const elapsedSec = Math.floor(elapsedMs / 1000);
  if (!force && elapsedSec === state.lastTimerSecond) return;
  state.lastTimerSecond = elapsedSec;

  const digits = $('timer-digits');
  const remEl = $('timer-remaining');
  const circle = $('enso-progress-circle');
  const stageEl = $('timer-stage-title');
  const violEl = $('timer-violation-count');
  const startBtn = $('btn-timer-start');

  if (violEl) violEl.textContent = String(state.session.violations || 0);
  if (digits) digits.textContent = formatDuration(elapsedMs);

  const ratio = Math.min(1, elapsedMs / Math.max(1, targetMs));
  if (circle) {
    circle.style.strokeDasharray = String(ENSO_CIRCUMFERENCE.toFixed(2));
    circle.style.strokeDashoffset = String((ENSO_CIRCUMFERENCE * (1 - ratio)).toFixed(2));
  }

  if (remEl) {
    if (!state.session.active) {
      remEl.textContent = `${state.settings.targetHours}h`;
    } else if (elapsedMs >= targetMs) {
      remEl.textContent = t('timer_completed');
    } else {
      remEl.textContent = t('timer_remaining', { time: formatDuration(targetMs - elapsedMs) });
    }
  }

  const hours = elapsedMs / 3600000;
  const stageKey = hours < 4 ? 'stage_0' : hours < 12 ? 'stage_1' : hours < 16 ? 'stage_2' : 'stage_3';
  if (stageEl) stageEl.textContent = t(stageKey);
  if (startBtn) startBtn.disabled = state.session.active;
}

function setProgressBar(barId, wrapId, percent, value) {
  const bar = $(barId);
  const wrap = $(wrapId);
  if (bar) {
    bar.style.width = `${Math.min(100, Math.max(0, percent)).toFixed(1)}%`;
    bar.classList.toggle('is-warn', percent >= 70 && percent < 90);
    bar.classList.toggle('is-danger', percent >= 90);
  }
  if (wrap) {
    wrap.setAttribute('aria-valuenow', String(Math.round(value)));
  }
}

function renderQuota() {
  const effectiveInterval = state.engineState.running
    ? Math.max(state.settings.activeIntervalSec, state.engineState.currentIntervalSec || 6)
    : state.settings.activeIntervalSec;
  const snap = quotaManager.getSnapshot(effectiveInterval);
  const numFmt = new Intl.NumberFormat(activeLocale());

  const rpdVal = $('quota-rpd-val');
  const tpmVal = $('quota-tpm-val');
  const rpmVal = $('quota-rpm-val');
  const savedVal = $('quota-saved-val');
  const tokensVal = $('quota-tokens-val');
  const hoursVal = $('quota-hours-val');
  const ptDateVal = $('quota-pt-date');

  if (rpdVal) rpdVal.textContent = `${numFmt.format(snap.rpdUsed)} / ${numFmt.format(snap.rpdLimit)}`;
  if (tpmVal) tpmVal.textContent = `${numFmt.format(snap.tpmUsed)} / ${numFmt.format(snap.tpmLimit)}`;
  if (rpmVal) rpmVal.textContent = `${numFmt.format(snap.rpmUsed)} / ${numFmt.format(snap.rpmLimit)}`;

  setProgressBar('quota-rpd-bar', 'quota-rpd-bar-wrap', snap.rpdPercent, snap.rpdUsed);
  setProgressBar('quota-tpm-bar', 'quota-tpm-bar-wrap', snap.tpmPercent, snap.tpmUsed);
  setProgressBar('quota-rpm-bar', 'quota-rpm-bar-wrap', snap.rpmPercent, snap.rpmUsed);

  if (savedVal) savedVal.textContent = numFmt.format(snap.savedByBackoff);
  if (tokensVal) tokensVal.textContent = numFmt.format(snap.dailyTokens);
  if (hoursVal) {
    hoursVal.textContent = t('quota_remaining_hours', { hours: snap.remainingActiveHours.toFixed(1) });
  }
  if (ptDateVal) ptDateVal.textContent = `PT ${snap.dateKey}`;
}

function verdictBadgeMeta(verdict) {
  switch (verdict) {
    case 'eating':
      return { cls: 'badge badge-danger', key: 'act_eating_food' };
    case 'hydration':
      return { cls: 'badge badge-ok', key: 'act_drinking_beverage' };
    case 'ambiguous':
      return { cls: 'badge badge-warn', key: 'status_ambiguous' };
    case 'away':
      return { cls: 'badge badge-neutral', key: 'act_no_person' };
    case 'sleeping':
      return { cls: 'badge badge-neutral', key: 'act_sleeping_or_drowsy' };
    default:
      return { cls: 'badge badge-ok', key: 'act_awake_fasting' };
  }
}

function renderLogs() {
  const logsPanel = $('panel-logs');
  const incPanel = $('panel-incidents');

  if (logsPanel) {
    logsPanel.replaceChildren();
    if (state.logs.length === 0) {
      const p = document.createElement('p');
      p.className = 'log-empty';
      p.textContent = t('log_empty');
      logsPanel.appendChild(p);
    } else {
      for (const entry of state.logs) {
        const row = document.createElement('div');
        row.className = 'log-row';

        const main = document.createElement('div');
        main.className = 'log-row-main';

        const timeEl = document.createElement('span');
        timeEl.className = 'log-time';
        timeEl.textContent = formatTime(entry.timestamp);

        const badgeMeta = verdictBadgeMeta(entry.verdict);
        const badge = document.createElement('span');
        badge.className = badgeMeta.cls;
        badge.textContent = t(badgeMeta.key);

        const probs = document.createElement('span');
        probs.textContent = `${t('metric_person')} ${formatPercent(entry.pPerson)} · ${t('metric_eating')} ${formatPercent(entry.pEating)} · ${Number(entry.intensity || 0).toFixed(1)}/3`;

        main.append(timeEl, badge, probs);

        const meta = document.createElement('span');
        meta.className = 'log-meta';
        const resLabel = entry.resolution === 'high' ? t('res_high') : t('res_low');
        meta.textContent = `${resLabel} · ${t('unit_tok', { n: entry.tokens || 0 })} · ${entry.latencyMs || 0}ms · ${t('unit_sec', { n: entry.nextIntervalSec || 6 })}`;

        row.append(main, meta);
        logsPanel.appendChild(row);
      }
    }
  }

  if (incPanel) {
    incPanel.replaceChildren();
    if (state.incidents.length === 0) {
      const p = document.createElement('p');
      p.className = 'log-empty';
      p.textContent = t('incidents_empty');
      incPanel.appendChild(p);
    } else {
      for (const inc of state.incidents) {
        const row = document.createElement('div');
        row.className = 'log-row';

        const main = document.createElement('div');
        main.className = 'log-row-main';

        const timeEl = document.createElement('span');
        timeEl.className = 'log-time';
        timeEl.textContent = formatTime(inc.timestamp);

        const badge = document.createElement('span');
        badge.className = inc.revoked ? 'badge badge-neutral' : 'badge badge-danger';
        badge.textContent = inc.revoked
          ? t('incident_revoked')
          : inc.reason === 'drinking'
            ? t('act_drinking_beverage')
            : t('act_eating_food');

        const info = document.createElement('span');
        info.textContent = `${formatPercent(inc.prob)} · ${t('incident_streak', { n: inc.streak })}`;

        main.append(timeEl, badge, info);
        row.appendChild(main);

        if (!inc.revoked) {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'btn btn-secondary btn-sm';
          btn.textContent = t('incident_revoke_btn');
          btn.addEventListener('click', () => revokeIncident(inc.id));
          row.appendChild(btn);
        }

        incPanel.appendChild(row);
      }
    }
  }
}

// -------------------- Settings & Tabs --------------------

function hydrateSettingsForm() {
  const s = state.settings;
  $('set-streak').value = String(s.consecutiveHitsRequired);
  $('set-threshold').value = String(s.eatingThreshold);
  $('set-threshold-val').textContent = `${Math.round(s.eatingThreshold * 100)}%`;
  $('set-resolution').value = s.resolutionMode;
  $('set-max-backoff').value = String(s.maxBackoffSec);
  $('set-allow-liquids').checked = s.allowLiquids;
  $('set-motion-wake').checked = s.motionWakeEnabled;
  $('set-rpd-conserve').checked = s.rpdConservationEnabled;
  $('set-sound').checked = s.soundEnabled;
  $('set-voice').checked = s.voiceEnabled;
  $('set-notif').checked = s.notificationEnabled;
  $('set-quiet-enabled').checked = s.quietHoursEnabled;
  $('set-quiet-start').value = s.quietStart;
  $('set-quiet-end').value = s.quietEnd;
  $('set-quiet-behavior').value = s.quietBehavior;
  $('quiet-hours-panel').hidden = !s.quietHoursEnabled;

  $('chk-mirror').checked = s.mirrorPreview;
  $('camera-video').classList.toggle('is-mirrored', s.mirrorPreview);

  const presets = [16, 18, 20, 24];
  const protoSel = $('protocol-select');
  const customInput = $('custom-hours-input');
  if (presets.includes(s.targetHours)) {
    protoSel.value = String(s.targetHours);
    customInput.hidden = true;
  } else {
    protoSel.value = 'custom';
    customInput.hidden = false;
    customInput.value = String(s.targetHours);
  }
}

function updateSettings(patch) {
  state.settings = saveSettings({ ...state.settings, ...patch });
}

function selectLogTab(tabName, { focus = false } = {}) {
  state.activeLogTab = tabName;
  const isAll = tabName === 'all';
  const tabAll = $('tab-all');
  const tabInc = $('tab-incidents');

  tabAll.setAttribute('aria-selected', String(isAll));
  tabAll.tabIndex = isAll ? 0 : -1;
  tabInc.setAttribute('aria-selected', String(!isAll));
  tabInc.tabIndex = isAll ? -1 : 0;

  $('panel-logs').hidden = !isAll;
  $('panel-incidents').hidden = isAll;

  if (focus) {
    (isAll ? tabAll : tabInc).focus();
  }
}

// -------------------- Event Binding & Boot --------------------

function bindEvents() {
  $('lang-select').addEventListener('change', (e) => {
    applyLanguage(e.target.value, { persist: true });
  });

  $('theme-select').addEventListener('change', (e) => {
    saveTheme(e.target.value);
    applyTheme(e.target.value);
  });

  if (globalThis.matchMedia) {
    globalThis.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
      if (state.theme === 'system') applyTheme('system');
    });
  }

  // API Key Setup
  $('btn-open-key').addEventListener('click', () => {
    const sec = $('api-setup-section');
    if (sec.hidden) {
      openSetupPanel();
    } else if (state.apiKey) {
      closeSetupPanel();
    }
  });

  $('btn-close-setup').addEventListener('click', () => {
    if (state.apiKey) closeSetupPanel();
  });

  $('btn-toggle-key-vis').addEventListener('click', (e) => {
    const input = $('api-key-input');
    const isPassword = input.type === 'password';
    input.type = isPassword ? 'text' : 'password';
    e.currentTarget.setAttribute('aria-pressed', String(isPassword));
  });

  $('btn-delete-key').addEventListener('click', () => {
    state.verifyToken += 1; // Cancels any in-flight verification save
    if (state.setupHideTimer) {
      clearTimeout(state.setupHideTimer);
      state.setupHideTimer = null;
    }
    if (monitor.running) stopGuarding();
    clearApiKey();
    state.apiKey = '';
    resetKeyInputMask();
    $('api-key-input').value = '';
    setSetupStatus(null);
    updateApiKeyUi();
  });

  $('api-key-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const rawKey = $('api-key-input').value.trim();
    if (!rawKey) {
      setSetupStatus('setup_error_empty', null, 'error');
      return;
    }

    const myVerifyToken = ++state.verifyToken;
    const persist = $('key-persist-local').checked;
    const verifyBtn = $('btn-verify-key');
    verifyBtn.disabled = true;
    setSetupStatus('setup_verifying');

    try {
      const res = await verifyApiKey(rawKey);
      if (myVerifyToken !== state.verifyToken) return; // Aborted by delete or newer submit

      quotaManager.recordCall({
        tokens: res.tokens,
        resolution: 'low',
        isAwayOrSleeping: false,
        countAsAway: false,
        updateAverage: false,
      });
      state.apiKey = rawKey;
      state.persistKey = persist;
      saveApiKey(rawKey, persist);
      setSetupStatus('setup_verified_ok', { ms: res.latencyMs, tokens: res.tokens }, 'ok');
      updateApiKeyUi();
      renderQuota();

      state.setupHideTimer = setTimeout(() => {
        state.setupHideTimer = null;
        if (state.apiKey && myVerifyToken === state.verifyToken) {
          closeSetupPanel();
        }
      }, 1100);
    } catch (err) {
      if (myVerifyToken !== state.verifyToken) return;
      if (err?.code === 'invalid_api_key') {
        setSetupStatus('setup_error_invalid', null, 'error');
      } else {
        setSetupStatus('setup_error_network', null, 'error');
      }
    } finally {
      if (myVerifyToken === state.verifyToken) {
        verifyBtn.disabled = false;
      }
    }
  });

  // Guard Controls
  $('btn-start-guard').addEventListener('click', () => startGuarding());
  $('btn-stop-guard').addEventListener('click', () => stopGuarding());
  $('btn-wake-now').addEventListener('click', () => monitor.wakeNow());

  $('btn-notif-perm').addEventListener('click', async () => {
    await alertSystem.requestNotificationPermission();
    updateNotificationButton();
  });

  $('btn-test-alert').addEventListener('click', async () => {
    const demoIncident = {
      id: `demo-${Date.now()}`,
      timestamp: Date.now(),
      prob: 0.92,
      intensity: 2.7,
      streak: state.settings.consecutiveHitsRequired,
      reason: 'eating_food',
      revoked: false,
    };
    showEatingBanner(demoIncident, true);
    await alertSystem.triggerEatingAlert({
      title: t('alert_notif_title'),
      body: t('alert_notif_body', { prob: 92 }),
      voiceText: t('alert_voice_text'),
      lang: state.lang,
      soundEnabled: state.settings.soundEnabled,
      voiceEnabled: state.settings.voiceEnabled,
      notificationEnabled: state.settings.notificationEnabled,
      force: true,
    });
  });

  $('btn-ack-alert').addEventListener('click', () => hideEatingBanner());

  $('btn-false-positive').addEventListener('click', () => {
    if (state.activeBanner && !state.activeBanner.isDemo && state.activeBanner.incident?.id) {
      revokeIncident(state.activeBanner.incident.id);
    }
    hideEatingBanner();
  });

  $('chk-mirror').addEventListener('change', (e) => {
    const mirror = e.target.checked;
    $('camera-video').classList.toggle('is-mirrored', mirror);
    updateSettings({ mirrorPreview: mirror });
  });

  $('camera-select').addEventListener('change', async (e) => {
    const deviceId = e.target.value;
    updateSettings({ preferredCameraId: deviceId });
    if (monitor.running) {
      // Clean stop & restart avoids corrupting active MediaRecorder tracks
      stopGuarding();
      await startGuarding();
    }
  });

  // Timer Controls
  $('protocol-select').addEventListener('change', (e) => {
    const val = e.target.value;
    const customInput = $('custom-hours-input');
    if (val === 'custom') {
      customInput.hidden = false;
      customInput.focus();
      const hrs = Number(customInput.value) || 16;
      updateSettings({ targetHours: hrs });
      state.session.targetHours = hrs;
    } else {
      customInput.hidden = true;
      const hrs = Number(val) || 16;
      updateSettings({ targetHours: hrs });
      state.session.targetHours = hrs;
    }
    saveFastingSession(state.session);
    renderTimer(true);
  });

  $('custom-hours-input').addEventListener('change', (e) => {
    const hrs = Math.min(72, Math.max(1, Math.round(Number(e.target.value) || 16)));
    e.target.value = String(hrs);
    updateSettings({ targetHours: hrs });
    state.session.targetHours = hrs;
    saveFastingSession(state.session);
    renderTimer(true);
  });

  $('btn-timer-start').addEventListener('click', () => {
    state.session = {
      active: true,
      startedAt: Date.now(),
      targetHours: state.settings.targetHours,
      violations: 0,
      falsePositives: 0,
    };
    saveFastingSession(state.session);
    renderTimer(true);
  });

  $('btn-timer-reset').addEventListener('click', () => {
    state.session = {
      active: false,
      startedAt: null,
      targetHours: state.settings.targetHours,
      violations: 0,
      falsePositives: 0,
    };
    saveFastingSession(state.session);
    renderTimer(true);
  });

  // Tuning Settings
  $('set-streak').addEventListener('change', (e) => {
    updateSettings({ consecutiveHitsRequired: Number(e.target.value) });
    renderGuardStatus();
  });
  $('set-threshold').addEventListener('input', (e) => {
    const v = Number(e.target.value);
    $('set-threshold-val').textContent = `${Math.round(v * 100)}%`;
    updateSettings({ eatingThreshold: v });
  });
  $('set-resolution').addEventListener('change', (e) => updateSettings({ resolutionMode: e.target.value }));
  $('set-max-backoff').addEventListener('change', (e) => updateSettings({ maxBackoffSec: Number(e.target.value) }));
  $('set-allow-liquids').addEventListener('change', (e) => updateSettings({ allowLiquids: e.target.checked }));
  $('set-motion-wake').addEventListener('change', (e) => updateSettings({ motionWakeEnabled: e.target.checked }));
  $('set-rpd-conserve').addEventListener('change', (e) => updateSettings({ rpdConservationEnabled: e.target.checked }));
  $('set-sound').addEventListener('change', (e) => updateSettings({ soundEnabled: e.target.checked }));
  $('set-voice').addEventListener('change', (e) => updateSettings({ voiceEnabled: e.target.checked }));
  $('set-notif').addEventListener('change', (e) => updateSettings({ notificationEnabled: e.target.checked }));
  $('set-quiet-enabled').addEventListener('change', (e) => {
    $('quiet-hours-panel').hidden = !e.target.checked;
    updateSettings({ quietHoursEnabled: e.target.checked });
  });
  $('set-quiet-start').addEventListener('change', (e) => updateSettings({ quietStart: e.target.value }));
  $('set-quiet-end').addEventListener('change', (e) => updateSettings({ quietEnd: e.target.value }));
  $('set-quiet-behavior').addEventListener('change', (e) => updateSettings({ quietBehavior: e.target.value }));

  // Accessible WAI-ARIA Tabs (click + ArrowLeft/ArrowRight/Home/End)
  const tabs = [$('tab-all'), $('tab-incidents')];
  $('tab-all').addEventListener('click', () => selectLogTab('all'));
  $('tab-incidents').addEventListener('click', () => selectLogTab('incidents'));
  tabs.forEach((tabEl, idx) => {
    tabEl.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
        e.preventDefault();
        const nextIdx = (idx + 1) % tabs.length;
        selectLogTab(nextIdx === 0 ? 'all' : 'incidents', { focus: true });
      } else if (e.key === 'Home') {
        e.preventDefault();
        selectLogTab('all', { focus: true });
      } else if (e.key === 'End') {
        e.preventDefault();
        selectLogTab('incidents', { focus: true });
      }
    });
  });

  $('btn-clear-logs').addEventListener('click', () => {
    state.logs = [];
    state.incidents = [];
    saveLogs([]);
    saveIncidents([]);
    renderLogs();
  });

  $('btn-export-logs').addEventListener('click', () => {
    const payload = {
      exportedAt: new Date().toISOString(),
      quota: quotaManager.getSnapshot(state.settings.activeIntervalSec),
      session: state.session,
      incidents: state.incidents,
      logs: state.logs,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `danjiki-dojo-log-${new Date().toISOString().slice(0, 10)}.json`;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  });

  // Zero-CLS Fixed PWA Install Chip
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    state.deferredInstallPrompt = e;
    const toast = $('pwa-install-toast');
    if (toast) toast.hidden = false;
  });

  $('btn-install-pwa').addEventListener('click', async () => {
    if (!state.deferredInstallPrompt) return;
    state.deferredInstallPrompt.prompt();
    try {
      await state.deferredInstallPrompt.userChoice;
    } catch {
      // Ignore
    }
    state.deferredInstallPrompt = null;
    const toast = $('pwa-install-toast');
    if (toast) toast.hidden = true;
  });

  $('btn-dismiss-install').addEventListener('click', () => {
    const toast = $('pwa-install-toast');
    if (toast) toast.hidden = true;
  });

  window.addEventListener('appinstalled', () => {
    state.deferredInstallPrompt = null;
    const toast = $('pwa-install-toast');
    if (toast) toast.hidden = true;
  });

  // Offline / Online indicator
  const syncOnline = () => {
    $('offline-banner').hidden = navigator.onLine !== false;
  };
  window.addEventListener('online', syncOnline);
  window.addEventListener('offline', syncOnline);
  syncOnline();

  // Cleanly release camera, Wake Lock, and button state on pagehide (including bfcache)
  window.addEventListener('pagehide', () => {
    stopGuarding();
  });
}

// -------------------- Battery-Friendly UI Ticker --------------------

function startUiTicker() {
  let quotaTick = 0;
  setInterval(() => {
    if (document.hidden) return;

    if (state.session.active) {
      renderTimer(false);
    }

    const es = state.engineState;
    const fill = $('clip-progress-fill');
    if (fill) {
      if (es.running && es.phase === 'recording' && es.recordStartedAt) {
        const pct = Math.min(100, ((Date.now() - es.recordStartedAt) / Math.max(1, es.recordDurationMs)) * 100);
        fill.style.width = `${pct.toFixed(1)}%`;
      } else if (fill.style.width !== '0%') {
        fill.style.width = '0%';
      }
    }

    if (es.running && (es.phase === 'backoff' || es.phase === 'throttled')) {
      renderGuardStatus();
    }

    // Refresh rolling 60s TPM/RPM once per second only when calls exist in the rolling window
    quotaTick = (quotaTick + 1) % 4;
    if (quotaTick === 0 && (es.running || quotaManager.recentCalls.length > 0)) {
      renderQuota();
    }
  }, 250);
}

function registerServiceWorker() {
  if (
    'serviceWorker' in navigator &&
    (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')
  ) {
    const doRegister = () => {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    };
    if (document.readyState === 'complete') {
      doRegister();
    } else {
      window.addEventListener('load', doRegister, { once: true });
    }
  }
}

async function init() {
  const keyData = loadApiKey();
  state.apiKey = keyData.apiKey;
  state.persistKey = keyData.persist;

  // Never prefill plaintext key when panel is hidden
  $('api-key-input').value = '';
  $('key-persist-local').checked = state.persistKey;
  $('key-persist-session').checked = !state.persistKey;
  if (state.apiKey) {
    $('api-setup-section').hidden = true;
  }

  applyTheme(loadTheme());
  hydrateSettingsForm();

  // Bind events BEFORE any async work so the UI is interactive immediately
  bindEvents();

  const initialLang = detectInitialLang(loadLang());
  if (initialLang === 'ja') {
    updateApiKeyUi();
    updateNotificationButton();
    renderGuardStatus();
    renderTimer(true);
    // Hydrate below-the-fold quota/logs when main thread is idle (zero mobile TBT impact)
    const hydrateBelowFold = () => {
      renderQuota();
      renderLogs();
    };
    if (typeof requestIdleCallback === 'function') {
      requestIdleCallback(hydrateBelowFold, { timeout: 600 });
    } else {
      setTimeout(hydrateBelowFold, 120);
    }
  } else {
    await applyLanguage(initialLang, { persist: false, skipStaticDom: false });
  }

  startUiTicker();
  registerServiceWorker();
}

init();
