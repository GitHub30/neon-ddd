import test from 'node:test';
import assert from 'node:assert/strict';

import {
  SUPPORTED_LANGS,
  loadLanguagePack,
  getLoadedDictionary,
  detectInitialLang,
  translate,
} from '../js/i18n.js';
import {
  DEFAULT_SETTINGS,
  sanitizeSettings,
  sanitizeLogs,
  sanitizeIncidents,
  getPacificDateKey,
  getSecondsUntilPacificMidnight,
} from '../js/storage.js';
import {
  FREE_TIER_LIMITS,
  TIER_SPECS,
  QuotaManager,
} from '../js/quotaManager.js';
import {
  normalizeMediaMimeType,
  buildFastingQuestions,
  buildDecisionRequest,
  extractTokenBreakdown,
  validateDecisionResponse,
  evaluateFastingDecision,
  parseRetryAfterSeconds,
  postDecisionsRequest,
  verifyApiKey,
  DecisionApiError,
} from '../js/decisionsApi.js';
import {
  isWithinQuietHours,
  computeFrameLuminanceAndDelta,
  updateEatingStreak,
} from '../js/monitorEngine.js';
import { selectClipsToPrune, selectRecordsToDelete } from '../js/mediaArchive.js';
import { AlertSystem } from '../js/alertSystem.js';

function makeValidApiResponse({
  profile = 'compact',
  pPerson = 0.96,
  pEating = 0.04,
  pFoodVisible = 0.05,
  pHandToMouth = 0.03,
  pChewing = 0.03,
  pCaloricDrink = 0.02,
  activity = 'awake_fasting',
  probs = {
    awake_fasting: 0.92,
    drinking_beverage: 0.04,
    eating_food: 0.02,
    no_person: 0.01,
    sleeping_or_drowsy: 0.01,
  },
  score = 0.1,
  tokens = 4762,
} = {}) {
  const answers = {
    person_present: { type: 'noul', noul: pPerson, confidence: Math.max(pPerson, 1 - pPerson) },
    is_eating: { type: 'noul', noul: pEating, confidence: Math.max(pEating, 1 - pEating) },
    activity_state: {
      type: 'choice',
      choice: activity,
      probabilities: probs,
      confidence: probs[activity],
    },
    eating_intensity: {
      type: 'score',
      score,
      probabilities: { '0': 0.9, '1': 0.05, '2': 0.03, '3': 0.02 },
      confidence: 0.9,
    },
  };

  if (profile === 'forensic') {
    answers.food_visible = { type: 'noul', noul: pFoodVisible, confidence: Math.max(pFoodVisible, 1 - pFoodVisible) };
    answers.hand_to_mouth_food = {
      type: 'noul',
      noul: pHandToMouth,
      confidence: Math.max(pHandToMouth, 1 - pHandToMouth),
    };
    answers.chewing_motion = { type: 'noul', noul: pChewing, confidence: Math.max(pChewing, 1 - pChewing) };
    answers.is_caloric_drink = {
      type: 'noul',
      noul: pCaloricDrink,
      confidence: Math.max(pCaloricDrink, 1 - pCaloricDrink),
    };
  }

  return {
    answers,
    usage: {
      total_tokens: tokens,
      total_input_tokens: tokens,
      total_output_tokens: 0,
      input_tokens_by_modality: [
        { modality: 'text', tokens: 948 },
        { modality: 'image', tokens: Math.max(0, tokens - 978) },
        { modality: 'audio', tokens: 30 },
      ],
    },
  };
}

test('i18n: all 5 lazy-loaded languages have identical complete key coverage and zero-CLS default', async () => {
  assert.deepEqual(SUPPORTED_LANGS, ['ja', 'en', 'zh', 'ko', 'vi']);
  assert.equal(detectInitialLang(null), 'ja');
  assert.equal(detectInitialLang('ko'), 'ko');

  for (const lang of SUPPORTED_LANGS) {
    await loadLanguagePack(lang);
  }
  const baseKeys = Object.keys(getLoadedDictionary('ja')).sort();
  for (const lang of SUPPORTED_LANGS) {
    const dict = getLoadedDictionary(lang);
    const keys = Object.keys(dict).sort();
    assert.deepEqual(keys, baseKeys, `Key mismatch in language: ${lang}`);
    for (const k of keys) {
      assert.equal(typeof dict[k], 'string');
      assert.ok(dict[k].trim().length > 0, `Empty translation ${lang}.${k}`);
    }
  }
  assert.equal(translate('en', 'status_verifying', { cur: 1, req: 2 }), 'Confirming eating streak (1/2)');
});

test('storage: sanitizeSettings, sanitizeLogs, sanitizeIncidents defeat poisoned localStorage', () => {
  const clean = sanitizeSettings({
    activeIntervalSec: -100,
    maxBackoffSec: 999999,
    consecutiveHitsRequired: 50,
    eatingThreshold: 'NaN',
    resolutionMode: '<script>alert(1)</script>',
    videoSaveMode: 'invalid_mode',
    videoStorageCapMb: 999999,
    surplusTurboEnabled: 'yes',
    quietStart: '99:99',
    quietEnd: '06:30',
    targetHours: 0,
  });
  assert.equal(clean.activeIntervalSec, 4);
  assert.equal(clean.maxBackoffSec, 300);
  assert.equal(clean.consecutiveHitsRequired, 3);
  assert.equal(clean.eatingThreshold, DEFAULT_SETTINGS.eatingThreshold);
  assert.equal(clean.resolutionMode, 'max');
  assert.equal(clean.videoSaveMode, 'all');
  assert.equal(clean.videoStorageCapMb, 1000);
  assert.equal(clean.surplusTurboEnabled, false);
  assert.equal(clean.quietStart, DEFAULT_SETTINGS.quietStart);
  assert.equal(clean.quietEnd, '06:30');
  assert.equal(clean.targetHours, 1);

  // Poisoned logs/incidents arrays should drop invalid entries instead of throwing in UI render
  const logs = sanitizeLogs([
    null,
    'bad',
    {},
    { timestamp: -1 },
    { timestamp: 1700000000000, verdict: 'xss', tier: 'invalid_tier', textTokens: 948, imageTokens: 3784, audioTokens: 30 },
  ]);
  assert.equal(logs.length, 1);
  assert.equal(logs[0].verdict, 'fasting');
  assert.equal(logs[0].tier, 'high_video');
  assert.equal(logs[0].imageTokens, 3784);

  const incs = sanitizeIncidents([
    null,
    123,
    { timestamp: 1700000000000, reason: 'caloric_drink', streak: 2, clipId: 'clip-123' },
  ]);
  assert.equal(incs.length, 1);
  assert.equal(incs[0].reason, 'caloric_drink');
  assert.equal(incs[0].clipId, 'clip-123');
});

test('storage: Pacific Time date key and midnight countdown work accurately', () => {
  assert.equal(getPacificDateKey(new Date('2026-12-03T07:30:00Z')), '2026-12-02');
  assert.equal(getPacificDateKey(new Date('2026-12-03T08:05:00Z')), '2026-12-03');

  // 2026-12-03T07:30:00Z = 23:30 PST -> 1800s until midnight PT
  const secLeft = getSecondsUntilPacificMidnight(new Date('2026-12-03T07:30:00Z'));
  assert.equal(secLeft, 1800);
});

test('mediaArchive: selectClipsToPrune strips oldest non-incidents first and protects eating incidents', () => {
  const entries = [
    { id: 'c1', timestamp: 1000, isIncident: false, sizeBytes: 500 },
    { id: 'c2', timestamp: 2000, isIncident: true, sizeBytes: 500 },
    { id: 'c3', timestamp: 3000, isIncident: false, sizeBytes: 500 },
    { id: 'c4', timestamp: 4000, isIncident: false, sizeBytes: 500 },
  ];
  // Total = 2000 bytes, cap = 1100 bytes -> must strip c1 and c3 (oldest non-incidents), keeping incident c2 and newest c4
  assert.deepEqual(selectClipsToPrune(entries, 1100), ['c1', 'c3']);
  // Under cap -> strips nothing
  assert.deepEqual(selectClipsToPrune(entries, 2500), []);
  // Very tight cap (400 bytes) -> strips all non-incidents first (c1, c3, c4), then incident c2
  assert.deepEqual(selectClipsToPrune(entries, 400), ['c1', 'c3', 'c4', 'c2']);
  // Record count cap = 2 -> must delete oldest non-incidents c1 and c3, preserving incident c2 and newest c4
  assert.deepEqual(selectRecordsToDelete(entries, 2), ['c1', 'c3']);
  assert.deepEqual(selectRecordsToDelete(entries, 10), []);
});

test('decisionsApi: multi-block request, 8-question forensic validation, and modality token breakdown', () => {
  assert.equal(normalizeMediaMimeType('video/webm;codecs=vp9'), 'video/webm');
  assert.equal(normalizeMediaMimeType('video/mp4;codecs=avc1.42E01E'), 'video/mp4');
  assert.equal(normalizeMediaMimeType('IMAGE/JPEG'), 'image/jpeg');
  assert.equal(normalizeMediaMimeType('application/octet-stream'), 'video/webm');

  const multiReq = buildDecisionRequest({
    mediaBlocks: [
      { type: 'video', base64: 'VVVV', mimeType: 'video/webm;codecs=vp9', resolution: 'ultra_high' },
      { type: 'image', base64: 'IIII', mimeType: 'image/jpeg', resolution: 'ultra_high' },
      { type: 'image', base64: 'JJJJ', mimeType: 'image/jpeg', resolution: 'high' },
    ],
    resolution: 'high',
    questionProfile: 'forensic',
  });
  assert.equal(multiReq.input.length, 3);
  assert.equal(multiReq.input[0].resolution, 'high', 'video blocks must clamp ultra_high to high');
  assert.equal(multiReq.input[1].resolution, 'ultra_high', 'image blocks allow ultra_high');
  assert.equal(Object.keys(multiReq.questions).length, 8);

  const forensicResp = makeValidApiResponse({ profile: 'forensic', score: 3.03, tokens: 4762 });
  const validated = validateDecisionResponse(forensicResp, buildFastingQuestions({ profile: 'forensic' }));
  assert.equal(validated.usage.totalInputTokens, 4762);
  assert.equal(validated.usage.textTokens, 948);
  assert.equal(validated.usage.imageTokens, 3784);
  assert.equal(validated.usage.audioTokens, 30);
  assert.equal(validated.answers.eating_intensity.score, 3);

  // Fallback when total_input_tokens is missing
  const bd = extractTokenBreakdown({
    total_input_tokens: null,
    input_tokens_by_modality: [
      { modality: 'text', tokens: 500 },
      { modality: 'image', tokens: 1500 },
      { modality: 'audio', tokens: 30 },
    ],
  });
  assert.equal(bd.totalInputTokens, 2030);
  assert.equal(bd.imageTokens, 1500);

  // Reject non-zero output tokens, NaN, bad sum, unknown choice
  const badOut = makeValidApiResponse();
  badOut.usage.total_output_tokens = 12;
  assert.throws(() => validateDecisionResponse(badOut), DecisionApiError);

  const badNan = makeValidApiResponse();
  badNan.answers.is_eating.noul = Number.NaN;
  assert.throws(() => validateDecisionResponse(badNan), DecisionApiError);

  const badSum = makeValidApiResponse();
  badSum.answers.activity_state.probabilities.eating_food = 0.99;
  assert.throws(() => validateDecisionResponse(badSum), DecisionApiError);

  const badChoice = makeValidApiResponse();
  badChoice.answers.activity_state.choice = 'injected_state';
  assert.throws(() => validateDecisionResponse(badChoice), DecisionApiError);
});

test('decisionsApi: evaluateFastingDecision handles water vs caloric drink, forensic signals, and M2 sleeping guard', () => {
  // 1. Plain water drinking with allowLiquids=true -> hydration
  const waterResp = makeValidApiResponse({
    profile: 'forensic',
    pPerson: 0.95,
    pEating: 0.25,
    pCaloricDrink: 0.08,
    activity: 'drinking_beverage',
    probs: {
      awake_fasting: 0.1,
      drinking_beverage: 0.78,
      eating_food: 0.1,
      no_person: 0.01,
      sleeping_or_drowsy: 0.01,
    },
    score: 0.4,
  });
  const waterEval = evaluateFastingDecision(waterResp.answers, { allowLiquids: true, eatingThreshold: 0.65 });
  assert.equal(waterEval.verdict, 'hydration');
  assert.equal(waterEval.eatingDetected, false);

  // 2. Sweet/caloric drink (e.g. boba / soda) with allowLiquids=true -> caloric_drink violation!
  const sodaResp = makeValidApiResponse({
    profile: 'forensic',
    pPerson: 0.96,
    pEating: 0.35,
    pCaloricDrink: 0.88,
    activity: 'drinking_beverage',
    probs: {
      awake_fasting: 0.08,
      drinking_beverage: 0.82,
      eating_food: 0.08,
      no_person: 0.01,
      sleeping_or_drowsy: 0.01,
    },
    score: 0.9,
  });
  const sodaEval = evaluateFastingDecision(sodaResp.answers, { allowLiquids: true, eatingThreshold: 0.65 });
  assert.equal(sodaEval.verdict, 'eating');
  assert.equal(sodaEval.eatingDetected, true);
  assert.equal(sodaEval.violationReason, 'caloric_drink');

  // 3. Same plain water in strict dry-fast mode -> violation with drinking reason
  const dryEval = evaluateFastingDecision(waterResp.answers, { allowLiquids: false, eatingThreshold: 0.65 });
  assert.equal(dryEval.verdict, 'eating');
  assert.equal(dryEval.eatingDetected, true);
  assert.equal(dryEval.violationReason, 'drinking');

  // 4. Forensic solid-food corroboration catches subtle snacking even with moderate score
  const subtleSnack = makeValidApiResponse({
    profile: 'forensic',
    pPerson: 0.95,
    pEating: 0.71,
    pFoodVisible: 0.84,
    pHandToMouth: 0.76,
    pChewing: 0.68,
    activity: 'awake_fasting',
    probs: {
      awake_fasting: 0.52,
      drinking_beverage: 0.03,
      eating_food: 0.43,
      no_person: 0.01,
      sleeping_or_drowsy: 0.01,
    },
    score: 1.15,
  });
  const snackEval = evaluateFastingDecision(subtleSnack.answers, { eatingThreshold: 0.65 });
  assert.equal(snackEval.verdict, 'eating');
  assert.equal(snackEval.eatingDetected, true);
  assert.equal(snackEval.violationReason, 'eating_food');

  // 5. Adversarial M2 regression: looking down while eating (sleeping=0.62, eating=0.92) MUST detect eating!
  const lookingDownEating = makeValidApiResponse({
    pPerson: 0.94,
    pEating: 0.92,
    activity: 'sleeping_or_drowsy',
    probs: {
      awake_fasting: 0.08,
      drinking_beverage: 0.02,
      eating_food: 0.27,
      no_person: 0.01,
      sleeping_or_drowsy: 0.62,
    },
    score: 2.3,
  });
  const m2Eval = evaluateFastingDecision(lookingDownEating.answers);
  assert.equal(m2Eval.isSleeping, false);
  assert.equal(m2Eval.verdict, 'eating');
  assert.equal(m2Eval.eatingDetected, true);

  // 6. Genuine sleeping -> sleeping & away/backoff
  const sleepResp = makeValidApiResponse({
    pPerson: 0.72,
    pEating: 0.05,
    activity: 'sleeping_or_drowsy',
    probs: {
      awake_fasting: 0.1,
      drinking_beverage: 0.02,
      eating_food: 0.02,
      no_person: 0.06,
      sleeping_or_drowsy: 0.8,
    },
    score: 0.05,
  });
  const sleepEval = evaluateFastingDecision(sleepResp.answers);
  assert.equal(sleepEval.verdict, 'sleeping');
  assert.equal(sleepEval.isAwayOrSleeping, true);
});

test('decisionsApi: HTTP 429 never retries inside postDecisionsRequest and parses RetryInfo', async () => {
  const reqBody = buildDecisionRequest({
    mediaBlocks: [{ type: 'video', base64: 'AAAA', mimeType: 'video/webm;codecs=vp8' }],
    resolution: 'low',
    questionProfile: 'compact',
  });
  assert.equal(reqBody.input[0].mime_type, 'video/webm');
  assert.deepEqual(Object.keys(reqBody.questions), Object.keys(buildFastingQuestions({ profile: 'compact' })));

  let callCount = 0;
  const t0 = Date.now();
  await assert.rejects(
    () =>
      postDecisionsRequest(reqBody, 'test-key', {
        fetchImpl: async () => {
          callCount += 1;
          return {
            ok: false,
            status: 429,
            headers: { get: () => null },
            json: async () => ({
              error: {
                code: 429,
                status: 'RESOURCE_EXHAUSTED',
                message: 'Quota exceeded',
                details: [{ '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '27s' }],
              },
            }),
          };
        },
      }),
    (err) => err instanceof DecisionApiError && err.code === 'rate_limited' && err.retryAfterSec === 27
  );
  assert.equal(callCount, 1, 'HTTP 429 must not be blindly retried inside postDecisionsRequest');
  assert.ok(Date.now() - t0 < 300, 'HTTP 429 must fail immediately without sleeping 800ms');

  assert.equal(parseRetryAfterSeconds('19', []), 19);
  assert.equal(parseRetryAfterSeconds(null, [{ retryDelay: '14.2s' }]), 15);
});

test('quotaManager: 5-tier 50K TPM auto-scaler, 10K RPD PT allocator, and clock skew protection', () => {
  // 2026-12-03T18:00:00Z = 10:00 AM PST (14h until midnight PT -> 7h assumed sleep -> 7h awake = 25,200s)
  let fakeNow = Date.parse('2026-12-03T18:00:00Z');
  const qm = new QuotaManager({ persist: false, nowFn: () => fakeNow });

  // Verification ping must not pollute away_probe EMA or awayChecks
  const initialProbeAvg = qm.tierAvgTokens.away_probe;
  qm.recordCall({
    tokens: 95,
    textTokens: 95,
    tier: 'away_probe',
    resolution: 'low',
    isAwayOrSleeping: false,
    countAsAway: false,
    updateAverage: false,
  });
  assert.equal(qm.tierAvgTokens.away_probe, initialProbeAvg);
  assert.equal(qm.daily.awayChecks, 0);
  assert.equal(qm.daily.textTokens, 95);

  // Default 'max' mode picks Tier 4 `max_keyframes` (~4,762 tok -> 47.6K TPM = 95.2% of 50K!)
  const pMax = qm.planNextCall({ isAwayOrSleeping: false, resolutionMode: 'max' });
  assert.equal(pMax.allowed, true);
  assert.equal(pMax.tier, 'max_keyframes');
  assert.equal(pMax.keyframeCount, 2);
  assert.equal(pMax.questionProfile, 'forensic');

  // After 9 calls of 4,762 tok (= 42,858 + 95 = 42,953 TPM), 10th call still fits max_keyframes (47,715 <= 48,500)
  for (let i = 0; i < 9; i++) {
    qm.recordCall({
      tokens: 4762,
      textTokens: 948,
      imageTokens: 3784,
      audioTokens: 30,
      tier: 'max_keyframes',
      resolution: 'high',
    });
  }
  assert.equal(qm.planNextCall({ isAwayOrSleeping: false, resolutionMode: 'max' }).tier, 'max_keyframes');

  // Record 10th call (now 47,715 TPM): 11th call in same 60s window seamlessly downshifts to eco_video (47715+1350=49065 <= 49200)
  qm.recordCall({ tokens: 4762, tier: 'max_keyframes', resolution: 'high' });
  const pBoundary = qm.planNextCall({ isAwayOrSleeping: false, resolutionMode: 'max' });
  assert.equal(pBoundary.allowed, true);
  assert.equal(pBoundary.tier, 'eco_video');

  // Record one more eco_video call (now 49,065 TPM): next call cleanly throttles before 50K!
  qm.recordCall({ tokens: 1350, tier: 'eco_video', resolution: 'low' });
  const pThrottle = qm.planNextCall({ isAwayOrSleeping: false, resolutionMode: 'max' });
  assert.equal(pThrottle.allowed, false);
  assert.equal(pThrottle.reason, 'tpm_throttled');
  assert.ok(pThrottle.waitMs >= 1500 && pThrottle.waitMs <= 61000);

  // Backward OS clock jump must not stall window
  fakeNow -= 120000;
  const pAfterJump = qm.planNextCall({ isAwayOrSleeping: false, resolutionMode: 'max' });
  assert.equal(pAfterJump.allowed, true);
  assert.equal(pAfterJump.tier, 'max_keyframes');

  // Surplus RPD Turbo when abundant RPD remains before PT midnight -> recommends 4s cadence
  const turboPace = qm.computeOptimalDailyCadence({
    activeIntervalSec: 6,
    surplusTurboEnabled: true,
    rpdConservationEnabled: true,
  });
  assert.equal(turboPace.recommendedIntervalSec, 4);
  assert.equal(turboPace.pacingMode, 'turbo');

  // Tight RPD relative to remaining day -> stretches smoothly (7s..15s) to cover until PT midnight
  qm.daily.requests = 7500; // 2,480 left over 25,200s -> ~10.2s ideal -> 11s
  const tightPace = qm.computeOptimalDailyCadence({
    activeIntervalSec: 6,
    surplusTurboEnabled: false,
    rpdConservationEnabled: true,
  });
  assert.equal(tightPace.pacingMode, 'conserving');
  assert.ok(tightPace.recommendedIntervalSec >= 10 && tightPace.recommendedIntervalSec <= 15);

  // Hard stop near 10K RPD
  qm.daily.requests = FREE_TIER_LIMITS.RPD_HARD_STOP;
  assert.equal(qm.planNextCall({ isAwayOrSleeping: false }).reason, 'rpd_exhausted');
  assert.equal(TIER_SPECS.max_keyframes.keyframeCount, 2);
});

test('monitorEngine helpers: quiet hours, motion delta, and rising-edge streak deduplication (H4)', () => {
  assert.equal(isWithinQuietHours(new Date(2026, 11, 3, 23, 30), '23:00', '07:00'), true);
  assert.equal(isWithinQuietHours(new Date(2026, 11, 3, 3, 15), '23:00', '07:00'), true);
  assert.equal(isWithinQuietHours(new Date(2026, 11, 3, 12, 0), '23:00', '07:00'), false);

  const brightA = new Uint8Array(100).fill(80);
  const brightB = new Uint8Array(100).fill(115);
  assert.equal(computeFrameLuminanceAndDelta(brightB, brightA).meanAbsDiff, 35);

  const t0 = 1_000_000;
  const s1 = updateEatingStreak(0, true, 2, { nowMs: t0, lastIncidentAt: 0, cooldownMs: 30000 });
  assert.equal(s1.shouldAlert, false);
  assert.equal(s1.isVerifying, true);

  const s2 = updateEatingStreak(s1.nextStreak, true, 2, { nowMs: t0 + 6000, lastIncidentAt: 0, cooldownMs: 30000 });
  assert.equal(s2.shouldAlert, true);

  const s3 = updateEatingStreak(s2.nextStreak, true, 2, { nowMs: t0 + 12000, lastIncidentAt: t0 + 6000, cooldownMs: 30000 });
  assert.equal(s3.shouldAlert, false, 'Sustained eating within cooldown must not log duplicate violations every 6s');
  assert.equal(s3.isContinuingEating, true);

  const s6 = updateEatingStreak(s3.nextStreak, true, 2, { nowMs: t0 + 37000, lastIncidentAt: t0 + 6000, cooldownMs: 30000 });
  assert.equal(s6.shouldAlert, true);
});

test('alertSystem: voiceEnabled defaults to true and SpeechSynthesis selects matching voice & stops cleanly', async () => {
  assert.equal(DEFAULT_SETTINGS.voiceEnabled, true);
  assert.equal(sanitizeSettings({}).voiceEnabled, true);
  assert.equal(sanitizeSettings({ voiceEnabled: false }).voiceEnabled, false);

  const spoken = [];
  let cancelled = 0;
  const origSynth = globalThis.speechSynthesis;
  const origUtter = globalThis.SpeechSynthesisUtterance;

  class MockUtterance {
    constructor(text) {
      this.text = text;
      this.lang = '';
      this.voice = null;
      this.rate = 1;
      this.pitch = 1;
      this.volume = 1;
    }
  }

  const jaVoice = { name: 'Kyoko', lang: 'ja-JP', localService: true };
  const enVoice = { name: 'Samantha', lang: 'en-US', localService: true };
  globalThis.SpeechSynthesisUtterance = MockUtterance;
  globalThis.speechSynthesis = {
    speaking: false,
    pending: false,
    paused: false,
    getVoices: () => [enVoice, jaVoice],
    speak: (u) => spoken.push(u),
    cancel: () => {
      cancelled += 1;
    },
    resume: () => {},
  };

  try {
    const alerts = new AlertSystem();
    const res = await alerts.triggerEatingAlert({
      title: 'Alert',
      body: 'Eating detected',
      voiceText: '断食道場からの警告です。',
      lang: 'ja',
      soundEnabled: false,
      notificationEnabled: false,
      force: true,
    });
    assert.equal(res.fired, true);
    assert.equal(spoken.length, 1);
    assert.equal(spoken[0].lang, 'ja-JP');
    assert.equal(spoken[0].voice, jaVoice);

    alerts.stopSpeaking();
    assert.equal(cancelled, 1);
  } finally {
    if (origSynth === undefined) delete globalThis.speechSynthesis;
    else globalThis.speechSynthesis = origSynth;
    if (origUtter === undefined) delete globalThis.SpeechSynthesisUtterance;
    else globalThis.SpeechSynthesisUtterance = origUtter;
  }
});

test('live smoke test: verifyApiKey succeeds and returns modality breakdown when GEMINI_API_KEY_FOR_TEST is set', async (t) => {
  const key = process.env.GEMINI_API_KEY_FOR_TEST;
  if (!key) {
    t.skip('GEMINI_API_KEY_FOR_TEST not set in environment');
    return;
  }
  const res = await verifyApiKey(key);
  assert.equal(res.ok, true);
  assert.ok(res.latencyMs > 0);
  assert.ok(res.tokens > 0);
  assert.ok(res.breakdown && res.breakdown.textTokens > 0);
});
