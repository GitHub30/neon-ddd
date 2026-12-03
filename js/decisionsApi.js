/**
 * Pure REST client and contract validator for Google's Gemini Decisions API
 * Endpoint: POST https://generativelanguage.googleapis.com/v1beta/decisions
 * Model:    gemini-decision-1 (zero output tokens, calibrated probabilities)
 *
 * Supports two question profiles:
 * - 'forensic' (8 parallel questions, ~946 text tokens): active guarding maximizing 50K TPM
 * - 'compact'  (4 core questions, ~507 text tokens): away/sleep lightweight probe
 */

export const DECISIONS_API_URL = 'https://generativelanguage.googleapis.com/v1beta/decisions';
export const DECISIONS_MODEL = 'gemini-decision-1';

const SAFETY_ERROR_CODES = new Set([
  'safety',
  'prohibited_content',
  'blocklist',
  'image_safety',
  'content_blocked',
]);

export class DecisionApiError extends Error {
  constructor(message, { code = 'unknown', httpStatus = 0, retryAfterSec = null, retryable = false } = {}) {
    super(message);
    this.name = 'DecisionApiError';
    this.code = code;
    this.httpStatus = httpStatus;
    this.retryAfterSec = retryAfterSec;
    this.retryable = retryable;
  }
}

/**
 * Normalizes MediaRecorder MIME types (e.g. "video/webm;codecs=vp9") into clean
 * MIME types accepted by Gemini Decisions API ("video/webm" or "video/mp4").
 */
export function normalizeMediaMimeType(rawMime) {
  const base = String(rawMime || '').split(';')[0].trim().toLowerCase();
  if (
    base === 'video/webm' ||
    base === 'video/mp4' ||
    base === 'image/jpeg' ||
    base === 'image/webp' ||
    base === 'image/png'
  ) {
    return base;
  }
  return 'video/webm';
}

/**
 * Builds either the 4-question compact profile (away probes) or the 8-question forensic
 * profile (active guarding maximizing Gemini Decision 1's single-pass parallel scoring).
 */
export function buildFastingQuestions({ profile = 'forensic' } = {}) {
  const core = {
    person_present: {
      type: 'noul',
      instructions: 'Is a human person visibly present in this media?',
      criteria: {
        true_description: 'Human face, head, torso, or hands visible.',
        false_description: 'Empty room, covered/dark camera, or no human visible.',
      },
    },
    is_eating: {
      type: 'noul',
      instructions: 'Is a person actively eating solid food in this media?',
      criteria: {
        true_description: 'Biting, chewing, or bringing solid food or utensils with food to the mouth.',
        false_description:
          'Not eating: drinking plain water or tea, talking, yawning, touching face, resting, or no person visible.',
      },
    },
    activity_state: {
      type: 'choice',
      instructions: 'Which single state best describes the primary person in this media?',
      criteria: {
        awake_fasting: 'Person is awake (working, reading, talking, relaxing) without eating or drinking.',
        drinking_beverage: 'Person is drinking from a cup, mug, glass, straw, or bottle.',
        eating_food: 'Person is biting, chewing, or putting solid food into their mouth.',
        no_person: 'No human person is visible in the frame.',
        sleeping_or_drowsy: 'Person appears asleep with eyes closed, lying down, or room is dark.',
      },
    },
    eating_intensity: {
      type: 'score',
      instructions: 'Rate the visual evidence that a person is eating solid food.',
      criteria: [
        'None: no food and no eating gesture.',
        'Unclear: food nearby or hand near mouth without clear eating.',
        'Likely: probable biting or chewing motion.',
        'Certain: unmistakable consumption of solid food.',
      ],
    },
  };

  if (profile === 'compact') {
    return core;
  }

  return {
    ...core,
    food_visible: {
      type: 'noul',
      instructions: 'Is edible solid food, a snack, meal dish, or food packaging visibly held or within immediate reach?',
      criteria: {
        true_description: 'Solid food, snack bag, bowl, plate, chopsticks, spoon, or fork with food visible.',
        false_description: 'No food visible, or only a plain water/tea cup or bottle.',
      },
    },
    hand_to_mouth_food: {
      type: 'noul',
      instructions: 'Is a hand or utensil carrying solid food toward or into the mouth?',
      criteria: {
        true_description: 'Hand, chopsticks, fork, spoon, or snack moving food to the mouth.',
        false_description: 'Resting chin, touching face, gesturing, holding a plain drink, or no hand near mouth.',
      },
    },
    chewing_motion: {
      type: 'noul',
      instructions: 'Does the person show clear jaw chewing or biting motion consistent with eating food?',
      criteria: {
        true_description: 'Rhythmic chewing, biting into food, or swallowing solid food.',
        false_description: 'Speaking, smiling, yawning, static jaw, or no face visible.',
      },
    },
    is_caloric_drink: {
      type: 'noul',
      instructions: 'Is the person drinking a visibly sweet, milky, or caloric beverage (soda, milk tea, smoothie, juice, alcohol)?',
      criteria: {
        true_description: 'Sweetened drink, milk tea, soda can, smoothie, juice, or alcohol being consumed.',
        false_description: 'Plain water, unsweetened tea, black coffee, or not drinking.',
      },
    },
  };
}

/**
 * Builds a Decisions API request body from one or more media blocks (e.g. 6s high video
 * paired with 1–2 peak-motion high/ultra_high JPEG keyframes for maximum 50K TPM fidelity).
 */
export function buildDecisionRequest({ mediaBlocks, resolution = 'high', questionProfile = 'forensic' }) {
  if (!Array.isArray(mediaBlocks) || mediaBlocks.length === 0) {
    throw new DecisionApiError('No media blocks provided', { code: 'empty_input' });
  }
  const defaultRes = ['low', 'medium', 'high'].includes(resolution) ? resolution : 'low';
  const input = mediaBlocks.map((block) => {
    const isImage = block.type === 'image';
    const allowedRes = isImage ? ['low', 'medium', 'high', 'ultra_high'] : ['low', 'medium', 'high'];
    const blockRes = allowedRes.includes(block.resolution) ? block.resolution : defaultRes;
    return {
      type: isImage ? 'image' : 'video',
      data: block.base64,
      mime_type: normalizeMediaMimeType(block.mimeType),
      resolution: blockRes,
    };
  });

  return {
    model: DECISIONS_MODEL,
    input,
    questions: buildFastingQuestions({ profile: questionProfile }),
  };
}

/**
 * Extracts exact server-reported per-modality token counts (`text`, `image`, `audio`).
 */
export function extractTokenBreakdown(usage = {}) {
  const byModality = Array.isArray(usage.input_tokens_by_modality) ? usage.input_tokens_by_modality : [];
  let text = 0;
  let image = 0;
  let audio = 0;
  for (const item of byModality) {
    const mod = String(item?.modality || '').toLowerCase();
    const tok = Math.max(0, Math.round(Number(item?.tokens) || 0));
    if (mod === 'text') text += tok;
    else if (mod === 'image' || mod === 'video') image += tok;
    else if (mod === 'audio') audio += tok;
  }

  const totalInput =
    usage.total_input_tokens != null && Number.isFinite(Number(usage.total_input_tokens)) && Number(usage.total_input_tokens) > 0
      ? Math.round(Number(usage.total_input_tokens))
      : usage.total_tokens != null && Number.isFinite(Number(usage.total_tokens)) && Number(usage.total_tokens) > 0
        ? Math.round(Number(usage.total_tokens))
        : text + image + audio;

  return {
    totalInputTokens: totalInput,
    textTokens: text,
    imageTokens: image,
    audioTokens: audio,
    totalOutputTokens: 0,
    byModality,
  };
}

/**
 * Strictly validates Gemini Decision 1 response contract before acting on probabilities.
 */
export function validateDecisionResponse(response, expectedQuestions = null) {
  if (!response || typeof response !== 'object') {
    throw new DecisionApiError('Empty or non-object API response', { code: 'invalid_response' });
  }
  if (response.error) {
    const errCode = String(response.error.code || 'api_error').toLowerCase();
    throw new DecisionApiError(response.error.message || 'API returned error', {
      code: SAFETY_ERROR_CODES.has(errCode) ? 'safety_blocked' : errCode,
    });
  }

  const answers = response.answers;
  if (!answers || typeof answers !== 'object') {
    throw new DecisionApiError('Missing answers object in response', { code: 'invalid_response' });
  }

  const questions =
    expectedQuestions ||
    buildFastingQuestions({ profile: answers.food_visible ? 'forensic' : 'compact' });

  const normalizedAnswers = {};

  for (const [key, q] of Object.entries(questions)) {
    const ans = answers[key];
    if (!ans || typeof ans !== 'object') {
      throw new DecisionApiError(`Missing answer for ${key}`, { code: 'invalid_response' });
    }
    if (ans.type !== q.type) {
      throw new DecisionApiError(`Mismatched type for ${key}`, { code: 'invalid_response' });
    }
    if (
      typeof ans.confidence !== 'number' ||
      !Number.isFinite(ans.confidence) ||
      ans.confidence < 0 ||
      ans.confidence > 1
    ) {
      throw new DecisionApiError(`Invalid confidence for ${key}`, { code: 'invalid_response' });
    }

    if (q.type === 'noul') {
      if (typeof ans.noul !== 'number' || !Number.isFinite(ans.noul) || ans.noul < 0 || ans.noul > 1) {
        throw new DecisionApiError(`Invalid noul value for ${key}`, { code: 'invalid_response' });
      }
      normalizedAnswers[key] = ans;
    } else if (q.type === 'choice') {
      const validKeys = Object.keys(q.criteria);
      if (!validKeys.includes(ans.choice)) {
        throw new DecisionApiError(`Invalid choice value for ${key}`, { code: 'invalid_response' });
      }
      if (!ans.probabilities || typeof ans.probabilities !== 'object') {
        throw new DecisionApiError(`Missing probabilities for ${key}`, { code: 'invalid_response' });
      }
      let sum = 0;
      for (const opt of validKeys) {
        const p = ans.probabilities[opt];
        if (typeof p !== 'number' || !Number.isFinite(p) || p < 0 || p > 1) {
          throw new DecisionApiError(`Invalid probability for ${key}.${opt}`, { code: 'invalid_response' });
        }
        sum += p;
      }
      if (Math.abs(sum - 1) > 0.06) {
        throw new DecisionApiError(`Probabilities for ${key} sum to ${sum.toFixed(3)}`, {
          code: 'invalid_response',
        });
      }
      normalizedAnswers[key] = ans;
    } else if (q.type === 'score') {
      const maxLevel = q.criteria.length - 1;
      if (
        typeof ans.score !== 'number' ||
        !Number.isFinite(ans.score) ||
        ans.score < -0.05 ||
        ans.score > maxLevel + 0.05
      ) {
        throw new DecisionApiError(`Invalid score for ${key}`, { code: 'invalid_response' });
      }
      normalizedAnswers[key] = {
        ...ans,
        score: Math.min(maxLevel, Math.max(0, ans.score)),
      };
    }
  }

  const usage = response.usage || {};
  const totalOutputTokens = usage.total_output_tokens != null ? Number(usage.total_output_tokens) : 0;
  if (!Number.isFinite(totalOutputTokens) || totalOutputTokens !== 0) {
    throw new DecisionApiError('Unexpected non-zero output tokens', { code: 'invalid_response' });
  }

  return {
    answers: normalizedAnswers,
    usage: extractTokenBreakdown(usage),
  };
}

/**
 * Deterministic multi-signal fusion turning Gemini Decision 1 calibrated probabilities
 * (both 4-question compact and 8-question forensic profiles) into a clean fasting verdict.
 */
export function evaluateFastingDecision(
  answers,
  { eatingThreshold = 0.65, presenceThreshold = 0.5, allowLiquids = true } = {}
) {
  const pPerson = answers.person_present.noul;
  const pEating = answers.is_eating.noul;
  const activity = answers.activity_state.choice;
  const activityProbs = answers.activity_state.probabilities;
  const intensityScore = answers.eating_intensity.score;

  // Optional forensic auxiliary probabilities (present in active 8-question profile)
  const pFoodVisible = answers.food_visible?.noul ?? null;
  const pHandToMouth = answers.hand_to_mouth_food?.noul ?? null;
  const pChewing = answers.chewing_motion?.noul ?? null;
  const pCaloricDrink = answers.is_caloric_drink?.noul ?? null;

  const pDrinking = activityProbs.drinking_beverage ?? 0;
  const pSleeping = activityProbs.sleeping_or_drowsy ?? 0;
  const pNoPerson = activityProbs.no_person ?? 0;

  const personPresent = pPerson >= presenceThreshold && !(activity === 'no_person' && pNoPerson >= 0.75);
  // Prevent sleeping/lowered eyelids from masking strong eating evidence
  const isSleeping = personPresent && activity === 'sleeping_or_drowsy' && pSleeping >= 0.6 && pEating < 0.5;
  const isAwayOrSleeping = !personPresent || isSleeping;

  let verdict = 'fasting'; // 'fasting' | 'hydration' | 'ambiguous' | 'eating' | 'away' | 'sleeping'
  let eatingDetected = false;
  let violationReason = null;

  if (!personPresent) {
    verdict = 'away';
  } else if (isSleeping) {
    verdict = 'sleeping';
  } else {
    const drinkingDominant = activity === 'drinking_beverage' && pDrinking >= 0.55;
    const caloricDrinkDetected = pCaloricDrink !== null && pCaloricDrink >= 0.72 && drinkingDominant;
    const forensicSolidSignal =
      pFoodVisible !== null &&
      pFoodVisible >= 0.65 &&
      ((pHandToMouth !== null && pHandToMouth >= 0.6) || (pChewing !== null && pChewing >= 0.6));
    const solidCorroborated =
      intensityScore >= 1.35 || activity === 'eating_food' || pEating >= 0.82 || forensicSolidSignal;

    if (!allowLiquids && drinkingDominant) {
      verdict = 'eating';
      eatingDetected = true;
      violationReason = 'drinking';
    } else if (allowLiquids && caloricDrinkDetected) {
      verdict = 'eating';
      eatingDetected = true;
      violationReason = 'caloric_drink';
    } else if (allowLiquids && drinkingDominant && pEating < 0.85) {
      verdict = 'hydration';
    } else if (pEating >= eatingThreshold && solidCorroborated) {
      verdict = 'eating';
      eatingDetected = true;
      violationReason = 'eating_food';
    } else if (
      pEating >= Math.max(0.45, eatingThreshold - 0.15) ||
      intensityScore >= 1.2 ||
      forensicSolidSignal
    ) {
      verdict = 'ambiguous';
    } else {
      verdict = 'fasting';
    }
  }

  return {
    verdict,
    eatingDetected,
    violationReason,
    personPresent,
    isSleeping,
    isAwayOrSleeping,
    needsHighPrecision: verdict === 'ambiguous' || eatingDetected,
    metrics: {
      pPerson,
      pEating,
      pDrinking,
      pFoodVisible,
      pHandToMouth,
      pChewing,
      pCaloricDrink,
      activity,
      activityConfidence: answers.activity_state.confidence,
      intensityScore,
    },
  };
}

/**
 * Parses Retry-After header (seconds or HTTP-date) and Google RPC RetryInfo.retryDelay ("32s").
 */
export function parseRetryAfterSeconds(retryAfterHeader, details = []) {
  if (retryAfterHeader) {
    const asNum = Number(retryAfterHeader);
    if (Number.isFinite(asNum) && asNum > 0) {
      return Math.ceil(asNum);
    }
    const asDate = Date.parse(retryAfterHeader);
    if (Number.isFinite(asDate)) {
      const diffSec = Math.ceil((asDate - Date.now()) / 1000);
      if (diffSec > 0) return diffSec;
    }
  }
  if (Array.isArray(details)) {
    for (const d of details) {
      const delay = d?.retryDelay;
      if (typeof delay === 'string') {
        const m = delay.match(/^(\d+(?:\.\d+)?)s$/);
        if (m) {
          const sec = Math.ceil(Number(m[1]));
          if (sec > 0) return sec;
        }
      }
    }
  }
  return 10;
}

function classifyHttpError(status, payload, retryAfterHeader) {
  const errObj = payload && typeof payload === 'object' ? payload.error || {} : {};
  const rawMessage = String(errObj.message || `HTTP ${status}`);
  const errCodeStr = String(errObj.code || errObj.status || '').toLowerCase();
  const details = Array.isArray(errObj.details) ? errObj.details : [];
  const reasons = details.map((d) => String(d?.reason || '').toUpperCase());

  if (
    reasons.includes('API_KEY_INVALID') ||
    status === 401 ||
    status === 403 ||
    /api key not valid|invalid api key|permission denied/i.test(rawMessage)
  ) {
    return new DecisionApiError('Invalid API key', {
      code: 'invalid_api_key',
      httpStatus: status,
      retryable: false,
    });
  }

  if (status === 429 || errCodeStr.includes('resource_exhausted')) {
    return new DecisionApiError('Rate limit exceeded', {
      code: 'rate_limited',
      httpStatus: status,
      retryAfterSec: parseRetryAfterSeconds(retryAfterHeader, details),
      retryable: false,
    });
  }

  if (SAFETY_ERROR_CODES.has(errCodeStr) || /safety|prohibited_content|content_blocked/i.test(rawMessage)) {
    return new DecisionApiError('Input blocked by safety filter', {
      code: 'safety_blocked',
      httpStatus: status,
      retryable: false,
    });
  }

  if (status >= 500) {
    return new DecisionApiError(`Server error (${status})`, {
      code: 'server_error',
      httpStatus: status,
      retryable: true,
    });
  }

  return new DecisionApiError(rawMessage.slice(0, 180), {
    code: 'bad_request',
    httpStatus: status,
    retryable: false,
  });
}

function abortableSleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DecisionApiError('Request aborted', { code: 'aborted' }));
      return;
    }
    const timer = setTimeout(() => {
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DecisionApiError('Request aborted', { code: 'aborted' }));
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Executes a single POST /v1beta/decisions call with timeout, abort support,
 * and bounded retries on 5xx / transient network errors (never blindly retrying 400s or 429s).
 */
export async function postDecisionsRequest(
  body,
  apiKey,
  { fetchImpl = globalThis.fetch, signal = null, timeoutMs = 20000, maxAttempts = 2 } = {}
) {
  const key = String(apiKey || '').trim();
  if (!key) {
    throw new DecisionApiError('API key is required', { code: 'missing_api_key' });
  }

  let lastError = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error('timeout')), timeoutMs);
    const onExternalAbort = () => controller.abort(signal?.reason || new Error('aborted'));
    if (signal) {
      if (signal.aborted) {
        clearTimeout(timer);
        throw new DecisionApiError('Request aborted', { code: 'aborted' });
      }
      signal.addEventListener('abort', onExternalAbort, { once: true });
    }

    const t0 = performance.now ? performance.now() : Date.now();
    try {
      const resp = await fetchImpl(DECISIONS_API_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': key,
        },
        body: JSON.stringify(body),
        signal: controller.signal,
        referrerPolicy: 'no-referrer',
      });
      const latencyMs = Math.round((performance.now ? performance.now() : Date.now()) - t0);

      let data = null;
      try {
        data = await resp.json();
      } catch {
        data = null;
      }

      if (!resp.ok) {
        const apiErr = classifyHttpError(resp.status, data, resp.headers?.get?.('Retry-After'));
        if (apiErr.code === 'rate_limited' || !apiErr.retryable || attempt === maxAttempts) {
          throw apiErr;
        }
        lastError = apiErr;
      } else {
        return { data, latencyMs };
      }
    } catch (err) {
      if (err instanceof DecisionApiError) {
        if (err.code === 'rate_limited' || !err.retryable || attempt === maxAttempts) throw err;
        lastError = err;
      } else if (signal?.aborted) {
        throw new DecisionApiError('Request aborted', { code: 'aborted' });
      } else if (err?.name === 'AbortError' || String(err?.message).includes('timeout')) {
        lastError = new DecisionApiError('Request timed out', { code: 'timeout', retryable: true });
        if (attempt === maxAttempts) throw lastError;
      } else {
        lastError = new DecisionApiError('Network error', { code: 'network_error', retryable: true });
        if (attempt === maxAttempts) throw lastError;
      }
    } finally {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onExternalAbort);
    }

    await abortableSleep(800 * attempt, signal);
  }

  throw lastError || new DecisionApiError('Unknown API error');
}

/**
 * Lightweight ~95-token live verification call to test the user's Gemini Decision 1 API key.
 */
export async function verifyApiKey(apiKey, options = {}) {
  const body = {
    model: DECISIONS_MODEL,
    input: 'Digital Danjiki Dojo connection check.',
    questions: {
      ready: {
        type: 'noul',
        instructions: 'Is this a connection check message?',
      },
    },
  };
  const { data, latencyMs } = await postDecisionsRequest(body, apiKey, {
    ...options,
    maxAttempts: 1,
    timeoutMs: 12000,
  });
  if (!data?.answers?.ready || typeof data.answers.ready.noul !== 'number') {
    throw new DecisionApiError('Unexpected verification response', { code: 'invalid_response' });
  }
  const breakdown = extractTokenBreakdown(data?.usage || {});
  return {
    ok: true,
    latencyMs,
    tokens: breakdown.totalInputTokens,
    breakdown,
  };
}
