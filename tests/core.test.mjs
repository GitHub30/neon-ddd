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
} from '../js/storage.js';
import {
  FREE_TIER_LIMITS,
  QuotaManager,
} from '../js/quotaManager.js';
import {
  normalizeMediaMimeType,
  buildFastingQuestions,
  buildDecisionRequest,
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

function makeValidApiResponse({
  pPerson = 0.96,
  pEating = 0.04,
  activity = 'awake_fasting',
  probs = {
    awake_fasting: 0.92,
    drinking_beverage: 0.04,
    eating_food: 0.02,
    no_person: 0.01,
    sleeping_or_drowsy: 0.01,
  },
  score = 0.1,
  tokens = 1950,
} = {}) {
  return {
    answers: {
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
    },
    usage: {
      total_tokens: tokens,
      total_input_tokens: tokens,
      total_output_tokens: 0,
      input_tokens_by_modality: [
        { modality: 'text', tokens: 350 },
        { modality: 'image', tokens: tokens - 350 },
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
    quietStart: '99:99',
    quietEnd: '06:30',
    targetHours: 0,
  });
  assert.equal(clean.activeIntervalSec, 6);
  assert.equal(clean.maxBackoffSec, 300);
  assert.equal(clean.consecutiveHitsRequired, 3);
  assert.equal(clean.eatingThreshold, DEFAULT_SETTINGS.eatingThreshold);
  assert.equal(clean.resolutionMode, 'auto');
  assert.equal(clean.quietStart, DEFAULT_SETTINGS.quietStart);
  assert.equal(clean.quietEnd, '06:30');
  assert.equal(clean.targetHours, 1);

  // Poisoned logs/incidents arrays should drop invalid entries instead of throwing in UI render
  const logs = sanitizeLogs([null, 'bad', {}, { timestamp: -1 }, { timestamp: 1700000000000, verdict: 'xss' }]);
  assert.equal(logs.length, 1);
  assert.equal(logs[0].verdict, 'fasting');

  const incs = sanitizeIncidents([null, 123, { timestamp: 1700000000000, reason: 'drinking', streak: 2 }]);
  assert.equal(incs.length, 1);
  assert.equal(incs[0].reason, 'drinking');
});

test('storage: getPacificDateKey tracks America/Los_Angeles calendar date', () => {
  assert.equal(getPacificDateKey(new Date('2026-12-03T07:30:00Z')), '2026-12-02');
  assert.equal(getPacificDateKey(new Date('2026-12-03T08:05:00Z')), '2026-12-03');
});

test('decisionsApi: normalizes MIME types, clamps score, and handles null total_input_tokens fallback', () => {
  assert.equal(normalizeMediaMimeType('video/webm;codecs=vp9'), 'video/webm');
  assert.equal(normalizeMediaMimeType('video/mp4;codecs=avc1.42E01E'), 'video/mp4');
  assert.equal(normalizeMediaMimeType('IMAGE/JPEG'), 'image/jpeg');
  assert.equal(normalizeMediaMimeType('application/octet-stream'), 'video/webm');

  const resp = makeValidApiResponse({ score: 3.03 });
  resp.usage.total_input_tokens = null;
  resp.usage.total_tokens = 1880;
  const validated = validateDecisionResponse(resp);
  assert.equal(validated.usage.totalInputTokens, 1880);
  assert.equal(validated.answers.eating_intensity.score, 3);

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

test('decisionsApi: evaluateFastingDecision protects against false alarms AND sleeping-masks-eating', () => {
  // 1. Drinking water with allowLiquids=true -> hydration
  const waterResp = makeValidApiResponse({
    pPerson: 0.95,
    pEating: 0.68,
    activity: 'drinking_beverage',
    probs: {
      awake_fasting: 0.1,
      drinking_beverage: 0.78,
      eating_food: 0.1,
      no_person: 0.01,
      sleeping_or_drowsy: 0.01,
    },
    score: 1.1,
  });
  const waterEval = evaluateFastingDecision(waterResp.answers, { allowLiquids: true, eatingThreshold: 0.65 });
  assert.equal(waterEval.verdict, 'hydration');
  assert.equal(waterEval.eatingDetected, false);
  assert.equal(waterEval.metrics.pDrinking, 0.78);

  // 2. Same drinking in strict dry-fast mode -> violation with drinking reason
  const dryEval = evaluateFastingDecision(waterResp.answers, { allowLiquids: false, eatingThreshold: 0.65 });
  assert.equal(dryEval.verdict, 'eating');
  assert.equal(dryEval.eatingDetected, true);
  assert.equal(dryEval.violationReason, 'drinking');

  // 3. Adversarial M2 regression: looking down while eating (sleeping=0.62, eating=0.92) MUST detect eating!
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

  // 4. Genuine sleeping -> sleeping & away/backoff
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
  });
  assert.equal(reqBody.input[0].mime_type, 'video/webm');
  assert.deepEqual(Object.keys(reqBody.questions), Object.keys(buildFastingQuestions()));

  // Adversarial C1 regression: verify fetchImpl is called EXACTLY ONCE on 429 (no 800ms blind retry!)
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

  // Invalid API key
  await assert.rejects(
    () =>
      postDecisionsRequest(reqBody, 'bad-key', {
        fetchImpl: async () => ({
          ok: false,
          status: 400,
          headers: new Map(),
          json: async () => ({
            error: {
              code: 400,
              message: 'API key not valid.',
              details: [{ reason: 'API_KEY_INVALID' }],
            },
          }),
        }),
      }),
    (err) => err instanceof DecisionApiError && err.code === 'invalid_api_key' && !err.retryable
  );
});

test('quotaManager: maximizes 50K TPM, guards clock skew, and avoids verifyApiKey EMA pollution', () => {
  let fakeNow = Date.parse('2026-12-03T18:00:00Z');
  const qm = new QuotaManager({ persist: false, nowFn: () => fakeNow });

  // Verification ping must not pollute avgTokensProbe or awayChecks
  const initialProbe = qm.avgTokensProbe;
  qm.recordCall({ tokens: 45, resolution: 'low', isAwayOrSleeping: false, countAsAway: false, updateAverage: false });
  assert.equal(qm.avgTokensProbe, initialProbe);
  assert.equal(qm.daily.awayChecks, 0);

  // Active person present -> Auto selects HIGH resolution
  const p1 = qm.planNextCall({ isAwayOrSleeping: false, resolutionMode: 'auto' });
  assert.equal(p1.allowed, true);
  assert.equal(p1.resolution, 'high');

  // Heavy 60s TPM usage -> Auto gracefully shifts to LOW
  for (let i = 0; i < 18; i++) {
    qm.recordCall({ tokens: 2000, resolution: 'high', isAwayOrSleeping: false });
  }
  const pDownshift = qm.planNextCall({ isAwayOrSleeping: false, resolutionMode: 'auto' });
  assert.equal(pDownshift.allowed, true);
  assert.equal(pDownshift.resolution, 'low');

  // Backward OS clock jump must not stall window or produce unbounded waitMs
  fakeNow -= 120000;
  const pAfterJump = qm.planNextCall({ isAwayOrSleeping: false, resolutionMode: 'auto' });
  assert.equal(pAfterJump.allowed, true);
  assert.equal(pAfterJump.resolution, 'high');

  // RPD conservation & hard stop
  qm.daily.requests = FREE_TIER_LIMITS.RPD_CONSERVE_THRESHOLD;
  assert.equal(qm.planNextCall({ isAwayOrSleeping: false, activeIntervalSec: 6 }).effectiveIntervalSec, 10);

  qm.daily.requests = FREE_TIER_LIMITS.RPD_HARD_STOP;
  assert.equal(qm.planNextCall({ isAwayOrSleeping: false }).reason, 'rpd_exhausted');
});

test('monitorEngine helpers: quiet hours, motion delta, and rising-edge streak deduplication (H4)', () => {
  assert.equal(isWithinQuietHours(new Date(2026, 11, 3, 23, 30), '23:00', '07:00'), true);
  assert.equal(isWithinQuietHours(new Date(2026, 11, 3, 3, 15), '23:00', '07:00'), true);
  assert.equal(isWithinQuietHours(new Date(2026, 11, 3, 12, 0), '23:00', '07:00'), false);

  const brightA = new Uint8Array(100).fill(80);
  const brightB = new Uint8Array(100).fill(115);
  assert.equal(computeFrameLuminanceAndDelta(brightB, brightA).meanAbsDiff, 35);

  // Rising edge triggers on clip #2, does NOT re-trigger duplicate incident 6s later on clip #3!
  const t0 = 1_000_000;
  const s1 = updateEatingStreak(0, true, 2, { nowMs: t0, lastIncidentAt: 0, cooldownMs: 30000 });
  assert.equal(s1.shouldAlert, false);
  assert.equal(s1.isVerifying, true);

  const s2 = updateEatingStreak(s1.nextStreak, true, 2, { nowMs: t0 + 6000, lastIncidentAt: 0, cooldownMs: 30000 });
  assert.equal(s2.shouldAlert, true);

  const s3 = updateEatingStreak(s2.nextStreak, true, 2, { nowMs: t0 + 12000, lastIncidentAt: t0 + 6000, cooldownMs: 30000 });
  assert.equal(s3.shouldAlert, false, 'Sustained eating within cooldown must not log duplicate violations every 6s');
  assert.equal(s3.isContinuingEating, true);

  // After 30s cooldown expires, continued eating re-alerts cleanly
  const s6 = updateEatingStreak(s3.nextStreak, true, 2, { nowMs: t0 + 37000, lastIncidentAt: t0 + 6000, cooldownMs: 30000 });
  assert.equal(s6.shouldAlert, true);
});

test('live smoke test: verifyApiKey succeeds when GEMINI_API_KEY_FOR_TEST is set', async (t) => {
  const key = process.env.GEMINI_API_KEY_FOR_TEST;
  if (!key) {
    t.skip('GEMINI_API_KEY_FOR_TEST not set in environment');
    return;
  }
  const res = await verifyApiKey(key);
  assert.equal(res.ok, true);
  assert.ok(res.latencyMs > 0);
  assert.ok(res.tokens > 0);
});
