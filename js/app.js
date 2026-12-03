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
  getPacificDateKey,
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
import { MediaArchive } from './mediaArchive.js';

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
  archiveClips: [],
  dailyTokenHistory: [],
  archiveStats: {
    savedVideoCount: 0,
    totalMediaBytes: 0,
    lifetimeRequests: 0,
    lifetimeTokens: 0,
    lifetimeTextTokens: 0,
    lifetimeImageTokens: 0,
    lifetimeAudioTokens: 0,
  },
  activePlayerClipId: null,
  activePlayerClipRecord: null,
  playerObjectUrls: [],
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
    currentTier: 'max_keyframes',
    nextCheckAt: null,
    recordStartedAt: null,
    recordDurationMs: 6000,
  },
  deferredInstallPrompt: null,
};

const quotaManager = new QuotaManager({ persist: true });
const alertSystem = new AlertSystem();
const mediaArchive = new MediaArchive();
const $ = (id) => document.getElementById(id);

function t(key, vars) {
  return translate(state.lang, key, vars);
}

const numFormatterCache = new Map();

function activeLocale() {
  return LANG_LOCALES[state.lang] || 'ja-JP';
}

function getNumberFormatter() {
  const loc = activeLocale();
  let fmt = numFormatterCache.get(loc);
  if (!fmt) {
    fmt = new Intl.NumberFormat(loc);
    numFormatterCache.set(loc, fmt);
  }
  return fmt;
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

function formatTierLabel(tier) {
  const valid = ['max_keyframes', 'high_keyframe', 'high_video', 'eco_video', 'away_probe'];
  const key = valid.includes(tier) ? `tier_${tier}` : 'tier_high_video';
  return t(key);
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
  renderArchive();
  if (state.activePlayerClipRecord) {
    renderClipPlayerMeta(state.activePlayerClipRecord);
  }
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
  if (incident.reason === 'caloric_drink') {
    bodyEl.textContent = t('alert_banner_body_caloric', { streak: incident.streak, prob: probPct });
  } else if (incident.reason === 'drinking') {
    bodyEl.textContent = t('alert_banner_body_drink', { streak: incident.streak, prob: probPct });
  } else {
    bodyEl.textContent = t('alert_banner_body', { streak: incident.streak, prob: probPct });
  }

  if (fpBtn) fpBtn.hidden = isDemo;
  banner.hidden = false;
}

function revokeIncident(incidentId) {
  const target = state.incidents.find((item) => item.id === incidentId);
  if (!target || target.revoked) return;
  target.revoked = true;
  saveIncidents(state.incidents);
  if (target.clipId) {
    mediaArchive.markClipAsIncident(target.clipId, false).catch(() => {});
  }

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

    const saveMode = state.settings.videoSaveMode || 'all';
    const isNotable =
      decision.verdict === 'eating' || decision.verdict === 'ambiguous' || decision.alertTriggered;
    const shouldSaveMedia =
      saveMode === 'all' || (saveMode === 'incidents' && isNotable);

    const savedVideoBlob = shouldSaveMedia ? (decision.media?.videoBlob || null) : null;
    const savedKeyframes = shouldSaveMedia ? (decision.media?.keyframeBlobs || []) : [];
    const savedSizeBytes = shouldSaveMedia ? (decision.media?.sizeBytes || 0) : 0;
    const td = decision.tokenDetails || {
      totalInput: decision.tokens || 0,
      text: 0,
      image: 0,
      audio: 0,
      output: 0,
    };

    const clipId = decision.id || `clip-${decision.timestamp}-${Math.random().toString(36).slice(2, 7)}`;

    state.logs.unshift({
      id: clipId,
      timestamp: decision.timestamp,
      verdict: decision.verdict,
      pPerson: decision.metrics.pPerson,
      pEating: decision.metrics.pEating,
      activity: decision.metrics.activity,
      intensity: decision.metrics.intensityScore,
      tokens: td.totalInput,
      textTokens: td.text,
      imageTokens: td.image,
      audioTokens: td.audio,
      latencyMs: decision.latencyMs,
      resolution: decision.resolution,
      tier: decision.tier || 'high_video',
      nextIntervalSec: decision.nextIntervalSec,
      eatingStreak: decision.eatingStreak,
      requiredStreak: decision.requiredStreak,
      hasVideo: Boolean(savedVideoBlob),
      keyframeCount: savedKeyframes.length,
    });
    state.logs = state.logs.slice(0, 80);
    saveLogs(state.logs);

    // Persist exact submitted clip & daily token breakdown asynchronously in IndexedDB
    Promise.all([
      mediaArchive.saveClip(
        {
          id: clipId,
          timestamp: decision.timestamp,
          dateKey: decision.dateKey || getPacificDateKey(new Date(decision.timestamp)),
          verdict: decision.verdict,
          isIncident: Boolean(decision.alertTriggered),
          tier: decision.tier || 'high_video',
          resolution: decision.resolution,
          clipDurationSec: decision.clipDurationSec || 6,
          latencyMs: decision.latencyMs,
          nextIntervalSec: decision.nextIntervalSec,
          tokens: td,
          metrics: decision.metrics,
          mediaType: decision.media?.mediaType || 'video',
          mimeType: decision.media?.mimeType || 'video/webm',
          sizeBytes: savedSizeBytes,
          videoBlob: savedVideoBlob,
          keyframeBlobs: savedKeyframes,
        },
        { capMb: state.settings.videoStorageCapMb || 150 }
      ),
      mediaArchive.recordDailyTokens({
        dateKey: decision.dateKey || getPacificDateKey(new Date(decision.timestamp)),
        totalInput: td.totalInput,
        text: td.text,
        image: td.image,
        audio: td.audio,
        tier: decision.tier || 'high_video',
        requestDelta: 1,
      }),
    ])
      .then(() => refreshArchiveSummary())
      .catch(() => {});

    renderGuardStatus();
    renderMetrics();
    renderQuota();
    renderLogs();
  },
  onEatingConfirmed(decision) {
    const isCaloricDrink = decision.violationReason === 'caloric_drink';
    const isDrink = decision.violationReason === 'drinking';
    const relevantProb = isCaloricDrink
      ? (decision.metrics.pCaloricDrink ?? decision.metrics.pDrinking ?? 0.8)
      : isDrink
        ? (decision.metrics.pDrinking ?? decision.metrics.activityConfidence ?? 0.8)
        : (decision.metrics.pEating ?? 0.8);

    const incident = {
      id: `inc-${decision.timestamp}-${Math.random().toString(36).slice(2, 6)}`,
      clipId: decision.id || null,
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

    if (incident.clipId) {
      mediaArchive.markClipAsIncident(incident.clipId, true).catch(() => {});
    }

    state.session.violations += 1;
    saveFastingSession(state.session);
    renderTimer(true);
    renderLogs();

    showEatingBanner(incident, false);

    const probPct = Math.round(relevantProb * 100);
    const notifBody = isCaloricDrink
      ? t('alert_notif_body_caloric', { prob: probPct })
      : isDrink
        ? t('alert_notif_body_drink', { prob: probPct })
        : t('alert_notif_body', { prob: probPct });

    alertSystem.triggerEatingAlert({
      title: t('alert_notif_title'),
      body: notifBody,
      voiceText: t('alert_voice_text'),
      lang: state.lang,
      soundEnabled: state.settings.soundEnabled,
      voiceEnabled: state.settings.voiceEnabled,
      notificationEnabled: state.settings.notificationEnabled,
      cooldownSec: state.settings.alertCooldownSec,
    });
  },
  onBackoffSaved({ skipped, dateKey }) {
    if (skipped > 0 && dateKey) {
      mediaArchive
        .recordDailyTokens({ dateKey, savedDelta: skipped, requestDelta: 0 })
        .then(() => refreshArchiveSummary())
        .catch(() => {});
    }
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
  if (state.settings.voiceEnabled) {
    alertSystem.unlockSpeech(state.lang);
  }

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
  alertSystem.stopSpeaking();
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
  if (aEl) {
    aEl.textContent =
      dec.violationReason === 'caloric_drink'
        ? t('act_caloric_drink')
        : t(`act_${dec.metrics.activity}`);
  }
  if (resEl) resEl.textContent = formatTierLabel(dec.tier);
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

function defaultTierForMode(mode) {
  if (mode === 'eco') return 'eco_video';
  if (mode === 'high') return 'high_video';
  if (mode === 'auto') return 'high_keyframe';
  return 'max_keyframes';
}

function renderQuota() {
  const effectiveInterval = state.engineState.running
    ? Math.max(4, state.engineState.currentIntervalSec || state.settings.activeIntervalSec)
    : state.settings.activeIntervalSec;
  const snap = quotaManager.getSnapshot(effectiveInterval, {
    surplusTurboEnabled: state.settings.surplusTurboEnabled,
    rpdConservationEnabled: state.settings.rpdConservationEnabled,
  });
  const numFmt = getNumberFormatter();

  const rpdVal = $('quota-rpd-val');
  const tpmVal = $('quota-tpm-val');
  const rpmVal = $('quota-rpm-val');
  const savedVal = $('quota-saved-val');
  const tierVal = $('quota-tier-val');
  const tokensVal = $('quota-tokens-val');
  const modalityVal = $('quota-modality-val');
  const hoursVal = $('quota-hours-val');
  const ptDateVal = $('quota-pt-date');
  const resetVal = $('quota-reset-val');

  if (rpdVal) rpdVal.textContent = `${numFmt.format(snap.rpdUsed)} / ${numFmt.format(snap.rpdLimit)}`;
  if (tpmVal) tpmVal.textContent = `${numFmt.format(snap.tpmUsed)} / ${numFmt.format(snap.tpmLimit)}`;
  if (rpmVal) rpmVal.textContent = `${numFmt.format(snap.rpmUsed)} / ${numFmt.format(snap.rpmLimit)}`;

  setProgressBar('quota-rpd-bar', 'quota-rpd-bar-wrap', snap.rpdPercent, snap.rpdUsed);
  setProgressBar('quota-tpm-bar', 'quota-tpm-bar-wrap', snap.tpmPercent, snap.tpmUsed);
  setProgressBar('quota-rpm-bar', 'quota-rpm-bar-wrap', snap.rpmPercent, snap.rpmUsed);

  if (savedVal) savedVal.textContent = numFmt.format(snap.savedByBackoff);
  if (tierVal) {
    const activeTier = state.lastDecision?.tier || defaultTierForMode(state.settings.resolutionMode);
    tierVal.textContent = formatTierLabel(activeTier);
  }
  if (tokensVal) tokensVal.textContent = numFmt.format(snap.dailyTokens);
  if (modalityVal) {
    modalityVal.textContent = `Text ${numFmt.format(snap.dailyTextTokens)} · Image ${numFmt.format(snap.dailyImageTokens)} · Audio ${numFmt.format(snap.dailyAudioTokens)}`;
  }
  if (hoursVal) {
    hoursVal.textContent = t('quota_remaining_hours', {
      rec: snap.recommendedIntervalSec,
      proj: numFmt.format(snap.projectedEndOfDayRpd),
    });
  }
  if (ptDateVal) ptDateVal.textContent = `PT ${snap.dateKey}`;
  if (resetVal) {
    const h = Math.floor(snap.secUntilReset / 3600);
    const m = Math.floor((snap.secUntilReset % 3600) / 60);
    resetVal.textContent = t('quota_reset_in', { h, m });
  }
}

// -------------------- IndexedDB Video Player & Archive --------------------

let playerLoadToken = 0;

function revokePlayerObjectUrls() {
  for (const url of state.playerObjectUrls) {
    try {
      URL.revokeObjectURL(url);
    } catch {
      // Ignore
    }
  }
  state.playerObjectUrls = [];
}

function closeClipPlayer() {
  playerLoadToken += 1;
  const video = $('archive-video-player');
  if (video) {
    try {
      video.pause();
    } catch {
      // Ignore
    }
    video.removeAttribute('src');
    video.load();
  }
  const strip = $('player-keyframes-strip');
  if (strip) strip.replaceChildren();
  revokePlayerObjectUrls();
  state.activePlayerClipId = null;
  state.activePlayerClipRecord = null;
  const card = $('clip-player-card');
  if (card) card.hidden = true;
}

function renderClipPlayerMeta(clip) {
  const metaEl = $('player-meta');
  if (!metaEl || !clip) return;
  metaEl.replaceChildren();
  const numFmt = getNumberFormatter();
  const tok = clip.tokens || { totalInput: clip.tokens || 0, text: 0, image: 0, audio: 0 };
  const m = clip.metrics || {};

  const rows = [
    [formatTime(clip.timestamp), t(verdictBadgeMeta(clip.verdict).key)],
    [t('metric_resolution'), formatTierLabel(clip.tier)],
    [t('metric_latency'), `${clip.latencyMs || 0}ms · ${t('unit_tok', { n: numFmt.format(tok.totalInput || 0) })}`],
    [
      'Text / Image / Audio',
      `${numFmt.format(tok.text || 0)} / ${numFmt.format(tok.image || 0)} / ${numFmt.format(tok.audio || 0)}`,
    ],
    [
      `${t('metric_person')} / ${t('metric_eating')}`,
      `${formatPercent(m.pPerson)} / ${formatPercent(m.pEating)} (${Number(m.intensityScore ?? m.intensity ?? 0).toFixed(2)}/3)`,
    ],
  ];

  if (m.pFoodVisible != null || m.pChewing != null || m.pHandToMouth != null) {
    rows.push([
      'Food / Hand / Chew',
      `${formatPercent(m.pFoodVisible)} / ${formatPercent(m.pHandToMouth)} / ${formatPercent(m.pChewing)}`,
    ]);
  }
  if (m.pCaloricDrink != null) {
    rows.push([t('act_caloric_drink'), formatPercent(m.pCaloricDrink)]);
  }
  if (clip.sizeBytes > 0) {
    rows.push(['IndexedDB Blob', `${(clip.sizeBytes / 1024).toFixed(1)} KB (${clip.mimeType || 'video/webm'})`]);
  }

  for (const [label, val] of rows) {
    const row = document.createElement('div');
    row.className = 'player-meta-row';
    const lEl = document.createElement('span');
    lEl.className = 'player-meta-label';
    lEl.textContent = label;
    const vEl = document.createElement('span');
    vEl.className = 'player-meta-val';
    vEl.textContent = val;
    row.append(lEl, vEl);
    metaEl.appendChild(row);
  }
}

async function openClipPlayer(clipId) {
  if (!clipId) return;
  const reqToken = ++playerLoadToken;
  let clip = await mediaArchive.getClip(clipId);
  if (reqToken !== playerLoadToken) return;

  if (!clip) {
    const fallback = state.logs.find((l) => l.id === clipId);
    if (!fallback) return;
    clip = {
      id: fallback.id,
      timestamp: fallback.timestamp,
      verdict: fallback.verdict,
      tier: fallback.tier,
      latencyMs: fallback.latencyMs,
      mimeType: 'video/webm',
      sizeBytes: 0,
      tokens: {
        totalInput: fallback.tokens || 0,
        text: fallback.textTokens || 0,
        image: fallback.imageTokens || 0,
        audio: fallback.audioTokens || 0,
      },
      metrics: {
        pPerson: fallback.pPerson,
        pEating: fallback.pEating,
        intensityScore: fallback.intensity,
      },
      videoBlob: null,
      keyframeBlobs: [],
    };
  }

  revokePlayerObjectUrls();
  state.activePlayerClipId = clip.id;
  state.activePlayerClipRecord = clip;

  const card = $('clip-player-card');
  const video = $('archive-video-player');
  const noVideoMsg = $('player-no-video-msg');
  const dlBtn = $('btn-player-download');
  const kfWrap = $('player-keyframes-wrap');
  const kfStrip = $('player-keyframes-strip');

  if (video && noVideoMsg) {
    if (clip.videoBlob) {
      const videoUrl = URL.createObjectURL(clip.videoBlob);
      state.playerObjectUrls.push(videoUrl);
      video.src = videoUrl;
      video.hidden = false;
      noVideoMsg.hidden = true;
    } else {
      try {
        video.pause();
      } catch {
        // Ignore
      }
      video.removeAttribute('src');
      video.load();
      video.hidden = true;
      noVideoMsg.hidden = false;
    }
  }

  const hasDownloadable = Boolean(clip.videoBlob || (clip.keyframeBlobs && clip.keyframeBlobs.length > 0));
  if (dlBtn) dlBtn.hidden = !hasDownloadable;

  renderClipPlayerMeta(clip);

  if (kfWrap && kfStrip) {
    kfStrip.replaceChildren();
    if (Array.isArray(clip.keyframeBlobs) && clip.keyframeBlobs.length > 0) {
      clip.keyframeBlobs.forEach((blob, idx) => {
        const url = URL.createObjectURL(blob);
        state.playerObjectUrls.push(url);
        const img = document.createElement('img');
        img.src = url;
        img.className = 'keyframe-thumb';
        img.alt = `${t('player_keyframes_label')} #${idx + 1}`;
        kfStrip.appendChild(img);
      });
      kfWrap.hidden = false;
    } else {
      kfWrap.hidden = true;
    }
  }

  if (card) {
    card.hidden = false;
    card.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }
}

async function downloadClip(clipId) {
  if (!clipId) return;
  const clip = await mediaArchive.getClip(clipId);
  if (!clip) return;
  const targetBlob = clip.videoBlob || (clip.keyframeBlobs && clip.keyframeBlobs[0]) || null;
  if (!targetBlob) return;

  const mime = String(targetBlob.type || clip.mimeType || 'video/webm').toLowerCase();
  const ext = mime.includes('mp4') ? 'mp4' : mime.includes('jpeg') || mime.includes('jpg') ? 'jpg' : 'webm';
  const stamp = new Date(clip.timestamp || Date.now()).toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const url = URL.createObjectURL(targetBlob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `danjiki-clip-${stamp}.${ext}`;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

async function refreshArchiveSummary({ skipIfEmpty = false } = {}) {
  const data = await mediaArchive.listSummaries(80);
  const hadData = state.archiveClips.length > 0 || state.dailyTokenHistory.length > 0;
  state.archiveClips = data.clips;
  state.dailyTokenHistory = data.dailyHistory;
  state.archiveStats = data.stats;

  if (skipIfEmpty && !hadData && data.clips.length === 0 && data.dailyHistory.length === 0) {
    return;
  }

  // Sync live media availability flags onto localStorage timeline entries after pruning/clear
  const byId = new Map(data.clips.map((c) => [c.id, c]));
  let logsChanged = false;
  for (const log of state.logs) {
    const match = byId.get(log.id);
    if (match && (log.hasVideo !== match.hasVideo || log.keyframeCount !== match.keyframeCount)) {
      log.hasVideo = match.hasVideo;
      log.keyframeCount = match.keyframeCount;
      logsChanged = true;
    }
  }
  if (logsChanged) saveLogs(state.logs);

  renderArchive();
  renderLogs();
}

function renderArchive() {
  const numFmt = getNumberFormatter();
  const summaryEl = $('archive-summary-text');
  if (summaryEl) {
    const mb = (state.archiveStats.totalMediaBytes / (1024 * 1024)).toFixed(1);
    summaryEl.textContent = t('archive_summary', {
      count: numFmt.format(state.archiveStats.savedVideoCount),
      mb,
      cap: state.settings.videoStorageCapMb || 150,
      tokens: numFmt.format(state.archiveStats.lifetimeTokens),
      reqs: numFmt.format(state.archiveStats.lifetimeRequests),
    });
  }

  const clipsList = $('archive-clips-list');
  if (clipsList) {
    clipsList.replaceChildren();
    if (state.archiveClips.length === 0) {
      const p = document.createElement('p');
      p.className = 'log-empty';
      p.textContent = t('archive_empty');
      clipsList.appendChild(p);
    } else {
      for (const clip of state.archiveClips) {
        const row = document.createElement('div');
        row.className = 'log-row';

        const main = document.createElement('div');
        main.className = 'log-row-main';

        const timeEl = document.createElement('span');
        timeEl.className = 'log-time';
        timeEl.textContent = `${clip.dateKey || ''} ${formatTime(clip.timestamp)}`.trim();

        const badgeMeta = verdictBadgeMeta(clip.verdict);
        const badge = document.createElement('span');
        badge.className = badgeMeta.cls;
        badge.textContent = t(badgeMeta.key);

        const tok = clip.tokens || { totalInput: 0, text: 0, image: 0, audio: 0 };
        const detail = document.createElement('span');
        detail.textContent = `${formatTierLabel(clip.tier)} · ${numFmt.format(tok.totalInput || 0)} tok (T:${numFmt.format(tok.text || 0)} / I:${numFmt.format(tok.image || 0)} / A:${numFmt.format(tok.audio || 0)})`;

        main.append(timeEl, badge, detail);

        const right = document.createElement('div');
        right.className = 'log-row-right';

        if (clip.sizeBytes > 0) {
          const sizeEl = document.createElement('span');
          sizeEl.className = 'log-meta';
          const kfNote = clip.keyframeCount > 0 ? ` +${clip.keyframeCount} img` : '';
          sizeEl.textContent = `${(clip.sizeBytes / 1024).toFixed(0)} KB${kfNote}`;
          right.appendChild(sizeEl);
        }

        const actions = document.createElement('div');
        actions.className = 'log-row-actions';

        const playBtn = document.createElement('button');
        playBtn.type = 'button';
        playBtn.className = 'btn btn-secondary btn-sm';
        playBtn.textContent = t('btn_play_clip');
        playBtn.setAttribute('aria-label', `${t('btn_play_clip')} ${formatTime(clip.timestamp)}`);
        playBtn.addEventListener('click', () => openClipPlayer(clip.id));
        actions.appendChild(playBtn);

        if (clip.hasVideo || clip.keyframeCount > 0) {
          const dlBtn = document.createElement('button');
          dlBtn.type = 'button';
          dlBtn.className = 'btn btn-ghost btn-sm';
          dlBtn.textContent = t('btn_download_clip');
          dlBtn.setAttribute('aria-label', `${t('btn_download_clip')} ${formatTime(clip.timestamp)}`);
          dlBtn.addEventListener('click', () => downloadClip(clip.id));
          actions.appendChild(dlBtn);
        }

        right.appendChild(actions);
        row.append(main, right);
        clipsList.appendChild(row);
      }
    }
  }

  const tbody = $('archive-daily-tbody');
  if (tbody) {
    tbody.replaceChildren();
    if (state.dailyTokenHistory.length === 0) {
      const tr = document.createElement('tr');
      const td = document.createElement('td');
      td.colSpan = 5;
      td.className = 'log-empty';
      td.textContent = t('archive_empty');
      tr.appendChild(td);
      tbody.appendChild(tr);
    } else {
      for (const day of state.dailyTokenHistory) {
        const tr = document.createElement('tr');
        const cells = [
          day.dateKey,
          numFmt.format(day.requests || 0),
          numFmt.format(day.totalTokens || 0),
          `${numFmt.format(day.textTokens || 0)} / ${numFmt.format(day.imageTokens || 0)} / ${numFmt.format(day.audioTokens || 0)}`,
          numFmt.format(day.savedByBackoff || 0),
        ];
        for (const text of cells) {
          const td = document.createElement('td');
          td.textContent = text;
          tr.appendChild(td);
        }
        tbody.appendChild(tr);
      }
    }
  }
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
  const archiveById = new Map(state.archiveClips.map((c) => [c.id, c]));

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

        const right = document.createElement('div');
        right.className = 'log-row-right';

        const meta = document.createElement('span');
        meta.className = 'log-meta';
        const tierLabel = formatTierLabel(entry.tier);
        meta.textContent = `${tierLabel} · ${t('unit_tok', { n: entry.tokens || 0 })} · ${entry.latencyMs || 0}ms · ${t('unit_sec', { n: entry.nextIntervalSec || 6 })}`;
        right.appendChild(meta);

        const archived = archiveById.get(entry.id);
        const canInspect = Boolean(archived || entry.hasVideo || entry.keyframeCount > 0);
        if (canInspect) {
          const actions = document.createElement('div');
          actions.className = 'log-row-actions';
          const playBtn = document.createElement('button');
          playBtn.type = 'button';
          playBtn.className = 'btn btn-secondary btn-sm';
          playBtn.textContent = t('btn_play_clip');
          playBtn.setAttribute('aria-label', `${t('btn_play_clip')} ${formatTime(entry.timestamp)}`);
          playBtn.addEventListener('click', () => openClipPlayer(entry.id));
          actions.appendChild(playBtn);
          right.appendChild(actions);
        }

        row.append(main, right);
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
          : inc.reason === 'caloric_drink'
            ? t('act_caloric_drink')
            : inc.reason === 'drinking'
              ? t('act_drinking_beverage')
              : t('act_eating_food');

        const info = document.createElement('span');
        info.textContent = `${formatPercent(inc.prob)} · ${t('incident_streak', { n: inc.streak })}`;

        main.append(timeEl, badge, info);
        row.appendChild(main);

        const actions = document.createElement('div');
        actions.className = 'log-row-actions';

        if (inc.clipId) {
          const playBtn = document.createElement('button');
          playBtn.type = 'button';
          playBtn.className = 'btn btn-secondary btn-sm';
          playBtn.textContent = t('btn_play_clip');
          playBtn.setAttribute('aria-label', `${t('btn_play_clip')} ${formatTime(inc.timestamp)}`);
          playBtn.addEventListener('click', () => openClipPlayer(inc.clipId));
          actions.appendChild(playBtn);
        }

        if (!inc.revoked) {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'btn btn-secondary btn-sm';
          btn.textContent = t('incident_revoke_btn');
          btn.addEventListener('click', () => revokeIncident(inc.id));
          actions.appendChild(btn);
        }

        if (actions.childElementCount > 0) {
          row.appendChild(actions);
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
  $('set-video-save').value = s.videoSaveMode;
  $('set-video-cap').value = String(s.videoStorageCapMb);
  $('set-max-backoff').value = String(s.maxBackoffSec);
  $('set-surplus-turbo').checked = s.surplusTurboEnabled;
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

const LOG_TAB_ORDER = ['all', 'incidents', 'archive'];

function selectLogTab(tabName, { focus = false } = {}) {
  if (!LOG_TAB_ORDER.includes(tabName)) return;
  state.activeLogTab = tabName;
  const tabMap = {
    all: { tab: $('tab-all'), panel: $('panel-logs') },
    incidents: { tab: $('tab-incidents'), panel: $('panel-incidents') },
    archive: { tab: $('tab-archive'), panel: $('panel-archive') },
  };

  for (const name of LOG_TAB_ORDER) {
    const active = name === tabName;
    const entry = tabMap[name];
    if (entry.tab) {
      entry.tab.setAttribute('aria-selected', String(active));
      entry.tab.tabIndex = active ? 0 : -1;
    }
    if (entry.panel) {
      entry.panel.hidden = !active;
    }
  }

  if (tabName === 'archive') {
    refreshArchiveSummary().catch(() => {});
  }

  if (focus && tabMap[tabName]?.tab) {
    tabMap[tabName].tab.focus();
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

      const bd = res.breakdown || { totalInputTokens: res.tokens || 0, textTokens: 0, imageTokens: 0, audioTokens: 0 };
      quotaManager.recordCall({
        tokens: bd.totalInputTokens,
        textTokens: bd.textTokens,
        imageTokens: bd.imageTokens,
        audioTokens: bd.audioTokens,
        tier: 'away_probe',
        resolution: 'low',
        isAwayOrSleeping: false,
        countAsAway: false,
        updateAverage: false,
      });
      mediaArchive
        .recordDailyTokens({
          dateKey: getPacificDateKey(new Date()),
          totalInput: bd.totalInputTokens,
          text: bd.textTokens,
          image: bd.imageTokens,
          audio: bd.audioTokens,
          tier: 'away_probe',
          requestDelta: 1,
        })
        .then(() => refreshArchiveSummary())
        .catch(() => {});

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

  $('btn-ack-alert').addEventListener('click', () => {
    alertSystem.stopSpeaking();
    hideEatingBanner();
  });

  $('btn-false-positive').addEventListener('click', () => {
    alertSystem.stopSpeaking();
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
  $('set-resolution').addEventListener('change', (e) => {
    updateSettings({ resolutionMode: e.target.value });
    renderQuota();
  });
  $('set-video-save').addEventListener('change', (e) => {
    updateSettings({ videoSaveMode: e.target.value });
  });
  $('set-video-cap').addEventListener('change', (e) => {
    const capMb = Number(e.target.value) || 150;
    updateSettings({ videoStorageCapMb: capMb });
    mediaArchive
      .pruneToCap(capMb * 1024 * 1024)
      .then(() => refreshArchiveSummary())
      .catch(() => {});
  });
  $('set-max-backoff').addEventListener('change', (e) => updateSettings({ maxBackoffSec: Number(e.target.value) }));
  $('set-surplus-turbo').addEventListener('change', (e) => {
    updateSettings({ surplusTurboEnabled: e.target.checked });
    renderQuota();
  });
  $('set-allow-liquids').addEventListener('change', (e) => updateSettings({ allowLiquids: e.target.checked }));
  $('set-motion-wake').addEventListener('change', (e) => updateSettings({ motionWakeEnabled: e.target.checked }));
  $('set-rpd-conserve').addEventListener('change', (e) => {
    updateSettings({ rpdConservationEnabled: e.target.checked });
    renderQuota();
  });
  $('set-sound').addEventListener('change', (e) => updateSettings({ soundEnabled: e.target.checked }));
  $('set-voice').addEventListener('change', (e) => {
    const enabled = e.target.checked;
    updateSettings({ voiceEnabled: enabled });
    if (!enabled) alertSystem.stopSpeaking();
  });
  $('set-notif').addEventListener('change', (e) => updateSettings({ notificationEnabled: e.target.checked }));
  $('set-quiet-enabled').addEventListener('change', (e) => {
    $('quiet-hours-panel').hidden = !e.target.checked;
    updateSettings({ quietHoursEnabled: e.target.checked });
  });
  $('set-quiet-start').addEventListener('change', (e) => updateSettings({ quietStart: e.target.value }));
  $('set-quiet-end').addEventListener('change', (e) => updateSettings({ quietEnd: e.target.value }));
  $('set-quiet-behavior').addEventListener('change', (e) => updateSettings({ quietBehavior: e.target.value }));

  // Inline Clip Player Controls
  $('btn-close-player').addEventListener('click', () => closeClipPlayer());
  $('btn-player-download').addEventListener('click', () => {
    if (state.activePlayerClipId) downloadClip(state.activePlayerClipId);
  });

  // Accessible 3-Tab WAI-ARIA Navigation (click + ArrowLeft/ArrowRight/Home/End)
  const tabs = [$('tab-all'), $('tab-incidents'), $('tab-archive')];
  $('tab-all').addEventListener('click', () => selectLogTab('all'));
  $('tab-incidents').addEventListener('click', () => selectLogTab('incidents'));
  $('tab-archive').addEventListener('click', () => selectLogTab('archive'));
  tabs.forEach((tabEl, idx) => {
    tabEl.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowRight') {
        e.preventDefault();
        selectLogTab(LOG_TAB_ORDER[(idx + 1) % LOG_TAB_ORDER.length], { focus: true });
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        selectLogTab(LOG_TAB_ORDER[(idx + LOG_TAB_ORDER.length - 1) % LOG_TAB_ORDER.length], { focus: true });
      } else if (e.key === 'Home') {
        e.preventDefault();
        selectLogTab(LOG_TAB_ORDER[0], { focus: true });
      } else if (e.key === 'End') {
        e.preventDefault();
        selectLogTab(LOG_TAB_ORDER[LOG_TAB_ORDER.length - 1], { focus: true });
      }
    });
  });

  $('btn-clear-videos').addEventListener('click', async () => {
    closeClipPlayer();
    await mediaArchive.clearVideosOnly();
    for (const log of state.logs) {
      log.hasVideo = false;
      log.keyframeCount = 0;
    }
    saveLogs(state.logs);
    await refreshArchiveSummary();
  });

  $('btn-clear-logs').addEventListener('click', async () => {
    closeClipPlayer();
    state.logs = [];
    state.incidents = [];
    saveLogs([]);
    saveIncidents([]);
    await mediaArchive.clearAll({ includeDailyTokens: false });
    await refreshArchiveSummary();
  });

  $('btn-export-logs').addEventListener('click', () => {
    const payload = {
      exportedAt: new Date().toISOString(),
      quota: quotaManager.getSnapshot(state.settings.activeIntervalSec, {
        surplusTurboEnabled: state.settings.surplusTurboEnabled,
        rpdConservationEnabled: state.settings.rpdConservationEnabled,
      }),
      archiveStats: state.archiveStats,
      dailyTokenHistory: state.dailyTokenHistory,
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

  // Cleanly release camera, Wake Lock, and Blob URLs on pagehide (including bfcache)
  window.addEventListener('pagehide', () => {
    stopGuarding();
    closeClipPlayer();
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

function scheduleIdle(fn) {
  if (typeof requestIdleCallback === 'function') {
    requestIdleCallback(fn, { timeout: 600 });
  } else {
    setTimeout(fn, 120);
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

  // Bind events BEFORE any async/secondary hydration so UI is interactive immediately
  bindEvents();

  const initialLang = detectInitialLang(loadLang());
  if (initialLang === 'ja') {
    updateApiKeyUi();
    updateNotificationButton();
    setTimeout(() => {
      hydrateSettingsForm();
      renderGuardStatus();
      renderTimer(true);
      scheduleIdle(() => {
        renderQuota();
        if (state.logs.length > 0 || state.incidents.length > 0) {
          renderLogs();
        }
        scheduleIdle(() => {
          refreshArchiveSummary({ skipIfEmpty: true }).catch(() => {});
        });
      });
    }, 0);
  } else {
    hydrateSettingsForm();
    await applyLanguage(initialLang, { persist: false, skipStaticDom: false });
    scheduleIdle(() => {
      refreshArchiveSummary({ skipIfEmpty: true }).catch(() => {});
    });
  }

  startUiTicker();
  registerServiceWorker();
}

init();
