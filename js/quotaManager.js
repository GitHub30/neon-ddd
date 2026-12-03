/**
 * Gemini Decision 1 Free-Tier Quota Maximizer (50,000 TPM + 10,000 RPD + 200 RPM)
 *
 * Empirically measured silent video + keyframe + question token budgets on gemini-decision-1:
 * - Tier 4 (`max_keyframes`): 6s High video + 2× High keyframes + 8 forensic questions ≈ 4,762 tok (~47.6K TPM @ 6s = 95.2% of 50K!)
 * - Tier 3 (`high_keyframe`): 6s High video + 1× High keyframe  + 8 forensic questions ≈ 3,660 tok (~36.6K TPM @ 6s = 73.2% of 50K)
 * - Tier 2 (`high_video`):    6s High video                     + 8 forensic questions ≈ 2,558 tok (~25.6K TPM @ 6s = 51.2% of 50K)
 * - Tier 1 (`eco_video`):     6s Low  video                     + 8 forensic questions ≈ 1,350 tok (~13.5K TPM @ 6s = 27.0% of 50K)
 * - Tier 0 (`away_probe`):    2s Low  video                     + 4 compact  questions ≈   640 tok (Away / Sleep standby)
 *
 * Dynamic 50K TPM Auto-Scaler:
 * In default `max` (50K TPM / 10K RPD Maximize) mode, selects the highest quality tier
 * that fits safely inside the 48,500 TPM soft ceiling (97% of 50K), seamlessly stepping down
 * to Tier 3 on 60s window-boundary ticks so HTTP 429 is avoided while maximizing visual fidelity.
 *
 * Dynamic 10K RPD Daily Allocator:
 * Tracks exact seconds remaining until Pacific Time midnight (00:00 America/Los_Angeles)
 * and computes the optimal active cadence to smoothly cover the rest of the day inside 10K RPD
 * (with optional Surplus RPD Turbo down to 4s when huge RPD surplus remains late in the PT day).
 */

import {
  getPacificDateKey,
  getSecondsUntilPacificMidnight,
  loadDailyQuota,
  saveDailyQuota,
  loadRollingWindow,
  saveRollingWindow,
} from './storage.js';

export const FREE_TIER_LIMITS = Object.freeze({
  RPD: 10000,
  TPM: 50000,
  RPM: 200,
  RPD_HARD_STOP: 9980,
  RPD_CONSERVE_THRESHOLD: 9000,
  TPM_BOOST_CEILING: 48500, // 97% of 50K TPM: safe top ceiling for Tier 4/3/2 selection
  TPM_HARD_CEILING: 49200,  // 98.4% hard safety stop before 429
  RPM_HARD_CEILING: 190,
});

export const TIER_SPECS = Object.freeze({
  max_keyframes: {
    id: 'max_keyframes',
    resolution: 'high',
    keyframeCount: 2,
    keyframeResolution: 'high',
    questionProfile: 'forensic',
    defaultTokens: 4762,
  },
  high_keyframe: {
    id: 'high_keyframe',
    resolution: 'high',
    keyframeCount: 1,
    keyframeResolution: 'high',
    questionProfile: 'forensic',
    defaultTokens: 3660,
  },
  high_video: {
    id: 'high_video',
    resolution: 'high',
    keyframeCount: 0,
    keyframeResolution: 'high',
    questionProfile: 'forensic',
    defaultTokens: 2558,
  },
  eco_video: {
    id: 'eco_video',
    resolution: 'low',
    keyframeCount: 0,
    keyframeResolution: 'low',
    questionProfile: 'forensic',
    defaultTokens: 1350,
  },
  away_probe: {
    id: 'away_probe',
    resolution: 'low',
    keyframeCount: 0,
    keyframeResolution: 'low',
    questionProfile: 'compact',
    defaultTokens: 640,
  },
});

export const BACKOFF_LADDER_SEC = Object.freeze([6, 15, 30, 60, 120, 180, 300]);

export class QuotaManager {
  constructor({ persist = true, nowFn = () => Date.now() } = {}) {
    this.persist = persist;
    this.nowFn = nowFn;
    this._recentCalls = null;
    this._daily = null;
    this.tierAvgTokens = {
      max_keyframes: TIER_SPECS.max_keyframes.defaultTokens,
      high_keyframe: TIER_SPECS.high_keyframe.defaultTokens,
      high_video: TIER_SPECS.high_video.defaultTokens,
      eco_video: TIER_SPECS.eco_video.defaultTokens,
      away_probe: TIER_SPECS.away_probe.defaultTokens,
    };
  }

  get recentCalls() {
    if (!this._recentCalls) {
      this._recentCalls = this.persist ? loadRollingWindow(this.nowFn()) : [];
    }
    return this._recentCalls;
  }

  set recentCalls(val) {
    this._recentCalls = val;
  }

  get daily() {
    if (!this._daily) {
      this._daily = this.persist
        ? loadDailyQuota(new Date(this.nowFn()))
        : this._freshDaily(getPacificDateKey(new Date(this.nowFn())));
    }
    return this._daily;
  }

  set daily(val) {
    this._daily = val;
  }

  _freshDaily(dateKey) {
    return {
      dateKey,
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

  _rollDayIfNeeded() {
    const today = getPacificDateKey(new Date(this.nowFn()));
    if (this.daily.dateKey !== today) {
      this.daily = this._freshDaily(today);
      if (this.persist) saveDailyQuota(this.daily);
    }
  }

  _pruneWindow() {
    const now = this.nowFn();
    const cutoff = now - 60000;
    const pruned = this.recentCalls.filter((c) => c.ts > cutoff && c.ts <= now + 5000);
    if (pruned.length !== this.recentCalls.length) {
      this.recentCalls = pruned;
      if (this.persist) saveRollingWindow(this.recentCalls);
    }
  }

  getWindowUsage() {
    this._rollDayIfNeeded();
    this._pruneWindow();
    let tpm = 0;
    for (const c of this.recentCalls) {
      tpm += c.tokens;
    }
    const rpm = this.recentCalls.length;
    const oldestTs = this.recentCalls.length > 0 ? this.recentCalls[0].ts : null;
    return { tpm, rpm, oldestTs };
  }

  _boundedWaitMs(oldestTs, fallbackMs = 5000) {
    if (!oldestTs) return fallbackMs;
    const raw = oldestTs + 60500 - this.nowFn();
    return Math.min(61000, Math.max(1500, raw));
  }

  /**
   * Calculates optimal active cadence (seconds) to maximize the 10,000 RPD daily quota
   * across the remaining waking time until Pacific Time midnight (00:00 America/Los_Angeles).
   */
  computeOptimalDailyCadence({
    activeIntervalSec = 6,
    surplusTurboEnabled = false,
    rpdConservationEnabled = true,
  } = {}) {
    this._rollDayIfNeeded();
    const now = new Date(this.nowFn());
    const secUntilReset = getSecondsUntilPacificMidnight(now);
    const rpdRemaining = Math.max(0, FREE_TIER_LIMITS.RPD_HARD_STOP - this.daily.requests);

    // Reserve estimated sleep hours (~7h) when >10h remain in the PT day so waking hours get full 6s density
    const assumedSleepSec = secUntilReset > 10 * 3600 ? 7 * 3600 : 0;
    const effectiveAwakeSec = Math.max(1800, secUntilReset - assumedSleepSec);
    const rawIdealSec = rpdRemaining > 0 ? effectiveAwakeSec / rpdRemaining : 60;

    let recommendedIntervalSec = activeIntervalSec;
    let pacingMode = 'standard'; // 'turbo' | 'standard' | 'conserving'

    if (surplusTurboEnabled && rawIdealSec <= 4.5 && rpdRemaining > 400) {
      // Significant RPD surplus left before PT midnight -> allow faster 4s cadence
      recommendedIntervalSec = 4;
      pacingMode = 'turbo';
    } else if (rpdConservationEnabled && rpdRemaining > 0 && rawIdealSec > activeIntervalSec + 0.8) {
      // Tight on RPD relative to remaining waking day -> smoothly stretch interval (7s..15s) to last until midnight
      recommendedIntervalSec = Math.min(15, Math.max(activeIntervalSec, Math.ceil(rawIdealSec)));
      pacingMode = 'conserving';
    } else if (rpdConservationEnabled && this.daily.requests >= FREE_TIER_LIMITS.RPD_CONSERVE_THRESHOLD) {
      recommendedIntervalSec = Math.max(activeIntervalSec, 10);
      pacingMode = 'conserving';
    }

    const projectedAdditional = Math.floor(effectiveAwakeSec / Math.max(1, recommendedIntervalSec));
    const projectedEndOfDayRpd = Math.min(FREE_TIER_LIMITS.RPD, this.daily.requests + projectedAdditional);

    return {
      secUntilReset,
      rpdRemaining,
      idealIntervalSec: Number(rawIdealSec.toFixed(1)),
      recommendedIntervalSec,
      pacingMode,
      projectedEndOfDayRpd,
    };
  }

  /**
   * Selects the best quality tier & cadence for the next call to maximize both
   * 50,000 TPM and 10,000 RPD safely without tripping HTTP 429.
   */
  planNextCall({
    isAwayOrSleeping = false,
    needsHighPrecision = false,
    resolutionMode = 'max', // 'max' | 'auto' | 'high' | 'eco'
    activeIntervalSec = 6,
    clipDurationSec = 6,
    awayProbeDurationSec = 2,
    rpdConservationEnabled = true,
    surplusTurboEnabled = false,
  } = {}) {
    this._rollDayIfNeeded();
    const { tpm, rpm, oldestTs } = this.getWindowUsage();

    if (this.daily.requests >= FREE_TIER_LIMITS.RPD_HARD_STOP) {
      return {
        allowed: false,
        reason: 'rpd_exhausted',
        waitMs: 60000,
        tier: 'away_probe',
        resolution: 'low',
        keyframeCount: 0,
        keyframeResolution: 'low',
        questionProfile: 'compact',
        durationSec: awayProbeDurationSec,
        effectiveIntervalSec: 60,
        rpdConserving: true,
        pacingMode: 'exhausted',
      };
    }

    if (rpm >= FREE_TIER_LIMITS.RPM_HARD_CEILING) {
      return {
        allowed: false,
        reason: 'rpm_throttled',
        waitMs: this._boundedWaitMs(oldestTs, 5000),
        tier: 'eco_video',
        resolution: 'low',
        keyframeCount: 0,
        keyframeResolution: 'low',
        questionProfile: 'forensic',
        durationSec: clipDurationSec,
        effectiveIntervalSec: activeIntervalSec,
        rpdConserving: false,
        pacingMode: 'throttled',
      };
    }

    const pace = this.computeOptimalDailyCadence({
      activeIntervalSec,
      surplusTurboEnabled,
      rpdConservationEnabled,
    });
    const effectiveIntervalSec = isAwayOrSleeping ? activeIntervalSec : pace.recommendedIntervalSec;
    const effectiveClipSec = isAwayOrSleeping
      ? awayProbeDurationSec
      : Math.min(clipDurationSec, effectiveIntervalSec);

    // Build ordered candidate tier ladder based on user strategy
    let candidates;
    if (isAwayOrSleeping) {
      candidates = ['away_probe'];
    } else if (resolutionMode === 'eco') {
      candidates = ['eco_video'];
    } else if (resolutionMode === 'high') {
      candidates = ['high_video', 'eco_video'];
    } else if (resolutionMode === 'auto') {
      // Balanced: uses 1 keyframe on high-precision verification, high video otherwise
      candidates = needsHighPrecision
        ? ['max_keyframes', 'high_keyframe', 'high_video', 'eco_video']
        : ['high_keyframe', 'high_video', 'eco_video'];
    } else {
      // 'max' (Default — Maximize 50K TPM & 10K RPD):
      // At 6s (10 req/min), targets Tier 4 (`max_keyframes`, ~4,762 tok -> ~47.6K/50K TPM = 95.2%)!
      // At 4s turbo (15 req/min), per-call budget is ~3,200 tok so automatically picks Tier 3/2 smoothly.
      candidates = ['max_keyframes', 'high_keyframe', 'high_video', 'eco_video'];
    }

    // Account for shorter clip duration in turbo mode when estimating video image tokens
    const durationRatio = effectiveClipSec / 6;
    const estimateTierCost = (tierId) => {
      const base = this.tierAvgTokens[tierId] || TIER_SPECS[tierId].defaultTokens;
      if (tierId === 'away_probe' || durationRatio >= 0.95) return base;
      // Only the 6s video portion scales linearly with duration (~1584 tok high / ~378 tok low)
      const videoPortion = TIER_SPECS[tierId].resolution === 'high' ? 1614 : 408;
      return Math.round(base - videoPortion * (1 - durationRatio));
    };

    // Pick highest tier that fits inside TPM soft/hard ceiling
    const ceiling = needsHighPrecision ? FREE_TIER_LIMITS.TPM_HARD_CEILING : FREE_TIER_LIMITS.TPM_BOOST_CEILING;
    let chosenTierId = null;
    for (const tierId of candidates) {
      const est = estimateTierCost(tierId);
      if (tpm + est <= ceiling) {
        chosenTierId = tierId;
        break;
      }
    }

    // Last-chance check against hard ceiling for lowest candidate before throttling
    if (!chosenTierId) {
      const fallbackTier = candidates[candidates.length - 1];
      if (tpm + estimateTierCost(fallbackTier) <= FREE_TIER_LIMITS.TPM_HARD_CEILING) {
        chosenTierId = fallbackTier;
      }
    }

    if (!chosenTierId) {
      return {
        allowed: false,
        reason: 'tpm_throttled',
        waitMs: this._boundedWaitMs(oldestTs, 5000),
        tier: 'eco_video',
        resolution: 'low',
        keyframeCount: 0,
        keyframeResolution: 'low',
        questionProfile: 'forensic',
        durationSec: effectiveClipSec,
        effectiveIntervalSec,
        rpdConserving: pace.pacingMode === 'conserving',
        pacingMode: 'throttled',
      };
    }

    const spec = TIER_SPECS[chosenTierId];
    return {
      allowed: true,
      reason: pace.pacingMode === 'conserving' ? 'rpd_conserving' : 'ok',
      waitMs: 0,
      tier: spec.id,
      resolution: spec.resolution,
      keyframeCount: spec.keyframeCount,
      keyframeResolution: spec.keyframeResolution,
      questionProfile: spec.questionProfile,
      durationSec: effectiveClipSec,
      effectiveIntervalSec,
      rpdConserving: pace.pacingMode === 'conserving',
      pacingMode: pace.pacingMode,
      estimatedTokens: estimateTierCost(spec.id),
    };
  }

  /**
   * Computes progressive backoff wait interval (seconds) when no person is present
   * or the user appears to be sleeping.
   */
  computeBackoffSec(absentStreak, activeIntervalSec = 6, maxBackoffSec = 120) {
    if (absentStreak <= 0) return activeIntervalSec;
    const index = Math.min(absentStreak, BACKOFF_LADDER_SEC.length - 1);
    const step = BACKOFF_LADDER_SEC[index];
    return Math.min(Math.max(step, activeIntervalSec), maxBackoffSec);
  }

  /**
   * Records an actual completed Gemini Decision 1 API call using server-reported modality tokens.
   */
  recordCall({
    tokens,
    textTokens = 0,
    imageTokens = 0,
    audioTokens = 0,
    tier = 'high_video',
    resolution = 'low',
    isAwayOrSleeping = false,
    countAsAway = true,
    updateAverage = true,
  } = {}) {
    this._rollDayIfNeeded();
    const parsed = Number(tokens);
    const safeTokens = Number.isFinite(parsed) && parsed > 0 ? Math.round(parsed) : 0;
    const now = this.nowFn();
    this.recentCalls.push({ ts: now, tokens: safeTokens });
    this._pruneWindow();
    if (this.persist) saveRollingWindow(this.recentCalls);

    this.daily.requests += 1;
    this.daily.tokens += safeTokens;
    this.daily.textTokens = (this.daily.textTokens || 0) + Math.max(0, Math.round(Number(textTokens) || 0));
    this.daily.imageTokens = (this.daily.imageTokens || 0) + Math.max(0, Math.round(Number(imageTokens) || 0));
    this.daily.audioTokens = (this.daily.audioTokens || 0) + Math.max(0, Math.round(Number(audioTokens) || 0));
    if (resolution === 'high') this.daily.highResRequests += 1;
    if (tier === 'max_keyframes' || tier === 'high_keyframe') {
      this.daily.maxBoostRequests = (this.daily.maxBoostRequests || 0) + 1;
    }
    if (isAwayOrSleeping && countAsAway) this.daily.awayChecks += 1;

    if (updateAverage && safeTokens > 0 && tier && this.tierAvgTokens[tier] != null) {
      this.tierAvgTokens[tier] = Math.round(this.tierAvgTokens[tier] * 0.7 + safeTokens * 0.3);
    }

    if (this.persist) saveDailyQuota(this.daily);
  }

  /**
   * Tracks requests genuinely saved based on ACTUAL elapsed backoff wait duration.
   */
  recordSavedRequests(actualWaitedSec, activeIntervalSec = 6) {
    this._rollDayIfNeeded();
    if (!Number.isFinite(actualWaitedSec) || actualWaitedSec <= activeIntervalSec) return 0;
    const skipped = Math.max(0, Math.floor((actualWaitedSec - activeIntervalSec) / activeIntervalSec));
    if (skipped > 0) {
      this.daily.savedByBackoff += skipped;
      if (this.persist) saveDailyQuota(this.daily);
    }
    return skipped;
  }

  getSnapshot(effectiveIntervalSec = 6, { surplusTurboEnabled = false, rpdConservationEnabled = true } = {}) {
    const { tpm, rpm } = this.getWindowUsage();
    const rpdRemaining = Math.max(0, FREE_TIER_LIMITS.RPD_HARD_STOP - this.daily.requests);
    const safeInterval = Math.max(4, Number(effectiveIntervalSec) || 6);
    const remainingActiveHours = (rpdRemaining * safeInterval) / 3600;
    const tpmPercent = Math.min(100, (tpm / FREE_TIER_LIMITS.TPM) * 100);
    const rpdPercent = Math.min(100, (this.daily.requests / FREE_TIER_LIMITS.RPD) * 100);
    const rpmPercent = Math.min(100, (rpm / FREE_TIER_LIMITS.RPM) * 100);
    const pace = this.computeOptimalDailyCadence({
      activeIntervalSec: 6,
      surplusTurboEnabled,
      rpdConservationEnabled,
    });

    return {
      dateKey: this.daily.dateKey,
      rpdUsed: this.daily.requests,
      rpdLimit: FREE_TIER_LIMITS.RPD,
      rpdRemaining,
      rpdPercent,
      tpmUsed: tpm,
      tpmLimit: FREE_TIER_LIMITS.TPM,
      tpmPercent,
      rpmUsed: rpm,
      rpmLimit: FREE_TIER_LIMITS.RPM,
      rpmPercent,
      dailyTokens: this.daily.tokens,
      dailyTextTokens: this.daily.textTokens || 0,
      dailyImageTokens: this.daily.imageTokens || 0,
      dailyAudioTokens: this.daily.audioTokens || 0,
      highResRequests: this.daily.highResRequests,
      maxBoostRequests: this.daily.maxBoostRequests || 0,
      awayChecks: this.daily.awayChecks,
      savedByBackoff: this.daily.savedByBackoff,
      remainingActiveHours,
      secUntilReset: pace.secUntilReset,
      recommendedIntervalSec: pace.recommendedIntervalSec,
      pacingMode: pace.pacingMode,
      projectedEndOfDayRpd: pace.projectedEndOfDayRpd,
      tierAvgTokens: { ...this.tierAvgTokens },
    };
  }
}
