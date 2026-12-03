/**
 * Safe browser storage layer for Digital Danjiki Dojo.
 * Handles localStorage/sessionStorage isolation, strict deserialization sanitization,
 * QuotaExceededError safety, API key persistence preference, rolling 60s window persistence,
 * and Pacific Time daily reset calculations.
 */

const PREFIX = 'ddd_v1_';
const KEYS = {
  API_KEY: `${PREFIX}api_key`,
  KEY_PERSIST: `${PREFIX}key_persist`,
  SETTINGS: `${PREFIX}settings`,
  SESSION: `${PREFIX}fasting_session`,
  QUOTA_DAY: `${PREFIX}quota_day`,
  ROLLING_WINDOW: `${PREFIX}rolling_window`,
  LOGS: `${PREFIX}decision_logs`,
  INCIDENTS: `${PREFIX}incidents`,
  THEME: `${PREFIX}theme`,
  LANG: `${PREFIX}lang`,
};

export const DEFAULT_SETTINGS = Object.freeze({
  activeIntervalSec: 6,
  clipDurationSec: 6,
  awayProbeDurationSec: 2,
  maxBackoffSec: 120,
  consecutiveHitsRequired: 2,
  eatingThreshold: 0.65,
  presenceThreshold: 0.5,
  allowLiquids: true,
  resolutionMode: 'max', // 'max' (50K TPM/10K RPD Maximize) | 'auto' | 'high' | 'eco'
  surplusTurboEnabled: false,
  videoSaveMode: 'all', // 'all' | 'incidents' | 'metadata_only'
  videoStorageCapMb: 150, // 50 | 150 | 500
  motionWakeEnabled: true,
  soundEnabled: true,
  voiceEnabled: false,
  notificationEnabled: true,
  alertCooldownSec: 30,
  quietHoursEnabled: false,
  quietStart: '23:00',
  quietEnd: '07:00',
  quietBehavior: 'backoff', // 'backoff' | 'pause'
  rpdConservationEnabled: true,
  mirrorPreview: true,
  targetHours: 16,
  preferredCameraId: '',
});

const MAX_LOGS = 80;
const MAX_INCIDENTS = 40;
const VALID_VERDICTS = new Set(['fasting', 'hydration', 'ambiguous', 'eating', 'away', 'sleeping']);
const VALID_ACTIVITIES = new Set([
  'awake_fasting',
  'drinking_beverage',
  'eating_food',
  'no_person',
  'sleeping_or_drowsy',
]);
const VALID_TIERS = new Set(['max_keyframes', 'high_keyframe', 'high_video', 'eco_video', 'away_probe']);

let cachedLocalStorage;
let cachedSessionStorage;
let cachedPtFormatter = null;
let cachedPtClockFormatter = null;

function getSafeStorage(kind = 'local') {
  if (kind === 'session' && cachedSessionStorage !== undefined) return cachedSessionStorage;
  if (kind !== 'session' && cachedLocalStorage !== undefined) return cachedLocalStorage;
  try {
    const store = kind === 'session' ? globalThis.sessionStorage : globalThis.localStorage;
    if (!store) return null;
    const probe = `${PREFIX}probe`;
    store.setItem(probe, '1');
    store.removeItem(probe);
    if (kind === 'session') cachedSessionStorage = store;
    else cachedLocalStorage = store;
    return store;
  } catch {
    if (kind === 'session') cachedSessionStorage = null;
    else cachedLocalStorage = null;
    return null;
  }
}

function safeSetItem(store, key, val) {
  if (!store) return false;
  try {
    store.setItem(key, val);
    return true;
  } catch {
    return false;
  }
}

function safeRemoveItem(store, key) {
  if (!store) return;
  try {
    store.removeItem(key);
  } catch {
    // Ignore
  }
}

function safeReadJson(store, key, fallback) {
  if (!store) return fallback;
  try {
    const raw = store.getItem(key);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    return parsed !== null && typeof parsed === 'object' ? parsed : fallback;
  } catch {
    return fallback;
  }
}

function safeWriteJson(store, key, value) {
  return safeSetItem(store, key, JSON.stringify(value));
}

/**
 * Google AI Studio free-tier RPD quotas reset at midnight Pacific Time.
 */
export function getPacificDateKey(date = new Date()) {
  try {
    if (!cachedPtFormatter) {
      cachedPtFormatter = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'America/Los_Angeles',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      });
    }
    return cachedPtFormatter.format(date);
  } catch {
    return date.toISOString().slice(0, 10);
  }
}

/**
 * Returns remaining seconds until the next 00:00 America/Los_Angeles reset.
 */
export function getSecondsUntilPacificMidnight(date = new Date()) {
  try {
    if (!cachedPtClockFormatter) {
      cachedPtClockFormatter = new Intl.DateTimeFormat('en-GB', {
        timeZone: 'America/Los_Angeles',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hourCycle: 'h23',
      });
    }
    const parts = cachedPtClockFormatter.formatToParts(date);
    const h = Number(parts.find((p) => p.type === 'hour')?.value || 0);
    const m = Number(parts.find((p) => p.type === 'minute')?.value || 0);
    const s = Number(parts.find((p) => p.type === 'second')?.value || 0);
    const elapsedSec = h * 3600 + m * 60 + s;
    return Math.max(60, 86400 - elapsedSec);
  } catch {
    const elapsedUtc = date.getUTCHours() * 3600 + date.getUTCMinutes() * 60 + date.getUTCSeconds();
    return Math.max(60, 86400 - elapsedUtc);
  }
}

export function loadApiKey() {
  const session = getSafeStorage('session');
  const local = getSafeStorage('local');
  const fromSession = session ? session.getItem(KEYS.API_KEY) : null;
  if (fromSession && fromSession.trim()) {
    return { apiKey: fromSession.trim(), persist: false };
  }
  const fromLocal = local ? local.getItem(KEYS.API_KEY) : null;
  if (fromLocal && fromLocal.trim()) {
    return { apiKey: fromLocal.trim(), persist: true };
  }
  const pref = local ? local.getItem(KEYS.KEY_PERSIST) : null;
  return { apiKey: '', persist: pref !== 'session' };
}

export function saveApiKey(apiKey, persist = true) {
  const cleaned = String(apiKey || '').trim();
  const local = getSafeStorage('local');
  const session = getSafeStorage('session');
  safeRemoveItem(local, KEYS.API_KEY);
  safeSetItem(local, KEYS.KEY_PERSIST, persist ? 'local' : 'session');
  safeRemoveItem(session, KEYS.API_KEY);
  if (!cleaned) return true;
  if (persist && local) {
    return safeSetItem(local, KEYS.API_KEY, cleaned);
  }
  if (session) {
    return safeSetItem(session, KEYS.API_KEY, cleaned);
  }
  return false;
}

export function clearApiKey() {
  safeRemoveItem(getSafeStorage('local'), KEYS.API_KEY);
  safeRemoveItem(getSafeStorage('session'), KEYS.API_KEY);
}

function clampNumber(val, min, max, fallback) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function sanitizeTimeStr(val, fallback) {
  if (typeof val !== 'string') return fallback;
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(val) ? val : fallback;
}

export function sanitizeSettings(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  return {
    activeIntervalSec: clampNumber(src.activeIntervalSec, 4, 30, DEFAULT_SETTINGS.activeIntervalSec),
    clipDurationSec: clampNumber(src.clipDurationSec, 4, 10, DEFAULT_SETTINGS.clipDurationSec),
    awayProbeDurationSec: clampNumber(src.awayProbeDurationSec, 2, 4, DEFAULT_SETTINGS.awayProbeDurationSec),
    maxBackoffSec: clampNumber(src.maxBackoffSec, 30, 300, DEFAULT_SETTINGS.maxBackoffSec),
    consecutiveHitsRequired: Math.round(
      clampNumber(src.consecutiveHitsRequired, 1, 3, DEFAULT_SETTINGS.consecutiveHitsRequired)
    ),
    eatingThreshold: Number(clampNumber(src.eatingThreshold, 0.5, 0.95, DEFAULT_SETTINGS.eatingThreshold).toFixed(2)),
    presenceThreshold: Number(
      clampNumber(src.presenceThreshold, 0.3, 0.8, DEFAULT_SETTINGS.presenceThreshold).toFixed(2)
    ),
    allowLiquids: typeof src.allowLiquids === 'boolean' ? src.allowLiquids : DEFAULT_SETTINGS.allowLiquids,
    resolutionMode: ['max', 'auto', 'high', 'eco'].includes(src.resolutionMode)
      ? src.resolutionMode
      : DEFAULT_SETTINGS.resolutionMode,
    surplusTurboEnabled:
      typeof src.surplusTurboEnabled === 'boolean' ? src.surplusTurboEnabled : DEFAULT_SETTINGS.surplusTurboEnabled,
    videoSaveMode: ['all', 'incidents', 'metadata_only'].includes(src.videoSaveMode)
      ? src.videoSaveMode
      : DEFAULT_SETTINGS.videoSaveMode,
    videoStorageCapMb: clampNumber(src.videoStorageCapMb, 20, 1000, DEFAULT_SETTINGS.videoStorageCapMb),
    motionWakeEnabled:
      typeof src.motionWakeEnabled === 'boolean' ? src.motionWakeEnabled : DEFAULT_SETTINGS.motionWakeEnabled,
    soundEnabled: typeof src.soundEnabled === 'boolean' ? src.soundEnabled : DEFAULT_SETTINGS.soundEnabled,
    voiceEnabled: typeof src.voiceEnabled === 'boolean' ? src.voiceEnabled : DEFAULT_SETTINGS.voiceEnabled,
    notificationEnabled:
      typeof src.notificationEnabled === 'boolean' ? src.notificationEnabled : DEFAULT_SETTINGS.notificationEnabled,
    alertCooldownSec: clampNumber(src.alertCooldownSec, 10, 120, DEFAULT_SETTINGS.alertCooldownSec),
    quietHoursEnabled:
      typeof src.quietHoursEnabled === 'boolean' ? src.quietHoursEnabled : DEFAULT_SETTINGS.quietHoursEnabled,
    quietStart: sanitizeTimeStr(src.quietStart, DEFAULT_SETTINGS.quietStart),
    quietEnd: sanitizeTimeStr(src.quietEnd, DEFAULT_SETTINGS.quietEnd),
    quietBehavior: ['backoff', 'pause'].includes(src.quietBehavior)
      ? src.quietBehavior
      : DEFAULT_SETTINGS.quietBehavior,
    rpdConservationEnabled:
      typeof src.rpdConservationEnabled === 'boolean'
        ? src.rpdConservationEnabled
        : DEFAULT_SETTINGS.rpdConservationEnabled,
    mirrorPreview: typeof src.mirrorPreview === 'boolean' ? src.mirrorPreview : DEFAULT_SETTINGS.mirrorPreview,
    targetHours: clampNumber(src.targetHours, 1, 72, DEFAULT_SETTINGS.targetHours),
    preferredCameraId: typeof src.preferredCameraId === 'string' ? src.preferredCameraId.slice(0, 200) : '',
  };
}

export function loadSettings() {
  const local = getSafeStorage('local');
  return sanitizeSettings(safeReadJson(local, KEYS.SETTINGS, {}));
}

export function saveSettings(settings) {
  const local = getSafeStorage('local');
  const clean = sanitizeSettings(settings);
  safeWriteJson(local, KEYS.SETTINGS, clean);
  return clean;
}

export function loadFastingSession() {
  const local = getSafeStorage('local');
  const data = safeReadJson(local, KEYS.SESSION, null);
  if (!data || typeof data.active !== 'boolean') {
    return { active: false, startedAt: null, targetHours: 16, violations: 0, falsePositives: 0 };
  }
  const parsedStart = data.startedAt != null ? Number(data.startedAt) : null;
  const validStart = parsedStart !== null && Number.isFinite(parsedStart) && parsedStart > 0 ? parsedStart : null;
  return {
    active: Boolean(data.active) && validStart !== null,
    startedAt: validStart,
    targetHours: clampNumber(data.targetHours, 1, 72, 16),
    violations: Math.max(0, Math.floor(Number(data.violations) || 0)),
    falsePositives: Math.max(0, Math.floor(Number(data.falsePositives) || 0)),
  };
}

export function saveFastingSession(session) {
  const local = getSafeStorage('local');
  safeWriteJson(local, KEYS.SESSION, session);
}

export function loadDailyQuota(now = new Date()) {
  const local = getSafeStorage('local');
  const today = getPacificDateKey(now);
  const data = safeReadJson(local, KEYS.QUOTA_DAY, null);
  if (!data || data.dateKey !== today) {
    return {
      dateKey: today,
      requests: 0,
      tokens: 0,
      textTokens: 0,
      imageTokens: 0,
      audioTokens: 0,
      highResRequests: 0,
      maxBoostRequests: 0,
      awayChecks: 0,
      savedByBackoff: 0,
    };
  }
  return {
    dateKey: today,
    requests: Math.max(0, Math.floor(Number(data.requests) || 0)),
    tokens: Math.max(0, Math.floor(Number(data.tokens) || 0)),
    textTokens: Math.max(0, Math.floor(Number(data.textTokens) || 0)),
    imageTokens: Math.max(0, Math.floor(Number(data.imageTokens) || 0)),
    audioTokens: Math.max(0, Math.floor(Number(data.audioTokens) || 0)),
    highResRequests: Math.max(0, Math.floor(Number(data.highResRequests) || 0)),
    maxBoostRequests: Math.max(0, Math.floor(Number(data.maxBoostRequests) || 0)),
    awayChecks: Math.max(0, Math.floor(Number(data.awayChecks) || 0)),
    savedByBackoff: Math.max(0, Math.floor(Number(data.savedByBackoff) || 0)),
  };
}

export function saveDailyQuota(quota) {
  const local = getSafeStorage('local');
  safeWriteJson(local, KEYS.QUOTA_DAY, quota);
}

/**
 * Persists the 60-second rolling TPM/RPM window so page refreshes never lose TPM awareness.
 */
export function loadRollingWindow(nowMs = Date.now()) {
  const local = getSafeStorage('local');
  const raw = safeReadJson(local, KEYS.ROLLING_WINDOW, []);
  if (!Array.isArray(raw)) return [];
  const cutoff = nowMs - 60000;
  return raw
    .filter((item) => item && typeof item === 'object' && Number.isFinite(Number(item.ts)) && Number.isFinite(Number(item.tokens)))
    .map((item) => ({ ts: Number(item.ts), tokens: Math.max(0, Math.round(Number(item.tokens))) }))
    .filter((item) => item.ts > cutoff && item.ts <= nowMs + 5000)
    .slice(-220);
}

export function saveRollingWindow(entries) {
  const local = getSafeStorage('local');
  const safe = Array.isArray(entries) ? entries.slice(-220) : [];
  safeWriteJson(local, KEYS.ROLLING_WINDOW, safe);
}

export function sanitizeLogs(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const ts = Number(item.timestamp);
    if (!Number.isFinite(ts) || ts <= 0) continue;
    out.push({
      id: typeof item.id === 'string' ? item.id.slice(0, 64) : `log-${ts}`,
      timestamp: ts,
      verdict: VALID_VERDICTS.has(item.verdict) ? item.verdict : 'fasting',
      pPerson: clampNumber(item.pPerson, 0, 1, 0),
      pEating: clampNumber(item.pEating, 0, 1, 0),
      activity: VALID_ACTIVITIES.has(item.activity) ? item.activity : 'awake_fasting',
      intensity: clampNumber(item.intensity, 0, 3, 0),
      tokens: Math.max(0, Math.floor(Number(item.tokens) || 0)),
      textTokens: Math.max(0, Math.floor(Number(item.textTokens) || 0)),
      imageTokens: Math.max(0, Math.floor(Number(item.imageTokens) || 0)),
      audioTokens: Math.max(0, Math.floor(Number(item.audioTokens) || 0)),
      latencyMs: Math.max(0, Math.floor(Number(item.latencyMs) || 0)),
      resolution: ['low', 'medium', 'high'].includes(item.resolution) ? item.resolution : 'low',
      tier: VALID_TIERS.has(item.tier) ? item.tier : 'high_video',
      nextIntervalSec: clampNumber(item.nextIntervalSec, 4, 300, 6),
      eatingStreak: Math.max(0, Math.floor(Number(item.eatingStreak) || 0)),
      requiredStreak: Math.round(clampNumber(item.requiredStreak, 1, 3, 2)),
      hasVideo: Boolean(item.hasVideo),
      keyframeCount: Math.max(0, Math.floor(Number(item.keyframeCount) || 0)),
    });
    if (out.length >= MAX_LOGS) break;
  }
  return out;
}

export function loadLogs() {
  const local = getSafeStorage('local');
  return sanitizeLogs(safeReadJson(local, KEYS.LOGS, []));
}

export function saveLogs(logs) {
  const local = getSafeStorage('local');
  safeWriteJson(local, KEYS.LOGS, sanitizeLogs(logs));
}

export function sanitizeIncidents(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const ts = Number(item.timestamp);
    if (!Number.isFinite(ts) || ts <= 0) continue;
    const sessionStart = item.sessionStartedAt != null ? Number(item.sessionStartedAt) : null;
    const reason = ['drinking', 'caloric_drink', 'eating_food'].includes(item.reason)
      ? item.reason
      : 'eating_food';
    out.push({
      id: typeof item.id === 'string' ? item.id.slice(0, 64) : `inc-${ts}`,
      clipId: typeof item.clipId === 'string' ? item.clipId.slice(0, 64) : null,
      timestamp: ts,
      prob: clampNumber(item.prob, 0, 1, 0),
      intensity: clampNumber(item.intensity, 0, 3, 0),
      streak: Math.max(1, Math.floor(Number(item.streak) || 1)),
      reason,
      revoked: Boolean(item.revoked),
      sessionStartedAt: sessionStart !== null && Number.isFinite(sessionStart) && sessionStart > 0 ? sessionStart : null,
    });
    if (out.length >= MAX_INCIDENTS) break;
  }
  return out;
}

export function loadIncidents() {
  const local = getSafeStorage('local');
  return sanitizeIncidents(safeReadJson(local, KEYS.INCIDENTS, []));
}

export function saveIncidents(incidents) {
  const local = getSafeStorage('local');
  safeWriteJson(local, KEYS.INCIDENTS, sanitizeIncidents(incidents));
}

export function loadTheme() {
  const local = getSafeStorage('local');
  const v = local ? local.getItem(KEYS.THEME) : null;
  return ['light', 'dark', 'system'].includes(v) ? v : 'system';
}

export function saveTheme(theme) {
  const local = getSafeStorage('local');
  if (['light', 'dark', 'system'].includes(theme)) {
    safeSetItem(local, KEYS.THEME, theme);
  }
}

export function loadLang() {
  const local = getSafeStorage('local');
  const v = local ? local.getItem(KEYS.LANG) : null;
  return ['ja', 'en', 'zh', 'ko', 'vi'].includes(v) ? v : null;
}

export function saveLang(lang) {
  const local = getSafeStorage('local');
  if (['ja', 'en', 'zh', 'ko', 'vi'].includes(lang)) {
    safeSetItem(local, KEYS.LANG, lang);
  }
}
