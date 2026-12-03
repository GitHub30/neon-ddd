/**
 * Gemini Decision 1 Free-Tier Quota Maximizer
 *
 * Official Free-Tier Rate Limits (Google AI Studio):
 * - RPD: 10,000 requests / day (resets at 00:00 America/Los_Angeles)
 * - TPM: 50,000 input tokens / minute (output tokens = 0)
 * - RPM:    200 requests / minute
 *
 * Empirically measured silent video + 4-question token costs on gemini-decision-1:
 * - 6s video @ high resolution: ~2,000 tokens (1,596 image + 30 audio hdr + ~374 text)
 * - 6s video @ low  resolution:   ~780 tokens (  378 image + 30 audio hdr + ~372 text)
 * - 2s probe @ low  resolution:   ~500 tokens (  126 image + 10 audio hdr + ~364 text)
 */

import { getPacificDateKey, loadDailyQuota, saveDailyQuota } from './storage.js';

export const FREE_TIER_LIMITS = Object.freeze({
  RPD: 10000,
  TPM: 50000,
  RPM: 200,
  RPD_HARD_STOP: 9980,
  RPD_CONSERVE_THRESHOLD: 9000,
  TPM_HIGH_RES_CEILING: 36000, // 72% of 50K TPM
  TPM_HARD_CEILING: 47500,     // 95% of 50K TPM
  RPM_HARD_CEILING: 190,
});

export const TOKEN_ESTIMATES = Object.freeze({
  VIDEO_6S_HIGH: 2050,
  VIDEO_6S_LOW: 800,
  VIDEO_2S_LOW: 520,
});

export const BACKOFF_LADDER_SEC = Object.freeze([6, 15, 30, 60, 120, 180, 300]);

export class QuotaManager {
  constructor({ persist = true, nowFn = () => Date.now() } = {}) {
    this.persist = persist;
    this.nowFn = nowFn;
    this.recentCalls = []; // { ts, tokens } within last 60s
    this._daily = null;
    this.avgTokensHigh = TOKEN_ESTIMATES.VIDEO_6S_HIGH;
    this.avgTokensLow = TOKEN_ESTIMATES.VIDEO_6S_LOW;
    this.avgTokensProbe = TOKEN_ESTIMATES.VIDEO_2S_LOW;
  }

  get daily() {
    if (!this._daily) {
      this._daily = this.persist
        ? loadDailyQuota(new Date(this.nowFn()))
        : {
            dateKey: getPacificDateKey(new Date(this.nowFn())),
            requests: 0,
            tokens: 0,
            highResRequests: 0,
            awayChecks: 0,
            savedByBackoff: 0,
          };
    }
    return this._daily;
  }

  set daily(val) {
    this._daily = val;
  }

  _rollDayIfNeeded() {
    const today = getPacificDateKey(new Date(this.nowFn()));
    if (this.daily.dateKey !== today) {
      this.daily = {
        dateKey: today,
        requests: 0,
        tokens: 0,
        highResRequests: 0,
        awayChecks: 0,
        savedByBackoff: 0,
      };
      if (this.persist) saveDailyQuota(this.daily);
    }
  }

  _pruneWindow() {
    const now = this.nowFn();
    const cutoff = now - 60000;
    // Also drop future-skewed timestamps if the system clock jumped backward
    this.recentCalls = this.recentCalls.filter((c) => c.ts > cutoff && c.ts <= now + 5000);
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
   * Decides whether the next API call can proceed right now and picks optimal
   * resolution + clip duration to maximize 10K RPD and 50K TPM safely.
   */
  planNextCall({
    isAwayOrSleeping = false,
    needsHighPrecision = false,
    resolutionMode = 'auto',
    activeIntervalSec = 6,
    clipDurationSec = 6,
    awayProbeDurationSec = 2,
    rpdConservationEnabled = true,
  } = {}) {
    this._rollDayIfNeeded();
    const { tpm, rpm, oldestTs } = this.getWindowUsage();

    if (this.daily.requests >= FREE_TIER_LIMITS.RPD_HARD_STOP) {
      return {
        allowed: false,
        reason: 'rpd_exhausted',
        waitMs: 60000,
        resolution: 'low',
        durationSec: awayProbeDurationSec,
        effectiveIntervalSec: 60,
        rpdConserving: true,
      };
    }

    if (rpm >= FREE_TIER_LIMITS.RPM_HARD_CEILING) {
      return {
        allowed: false,
        reason: 'rpm_throttled',
        waitMs: this._boundedWaitMs(oldestTs, 5000),
        resolution: 'low',
        durationSec: clipDurationSec,
        effectiveIntervalSec: activeIntervalSec,
        rpdConserving: false,
      };
    }

    // Choose resolution & clip length
    let resolution = 'low';
    let durationSec = clipDurationSec;

    if (isAwayOrSleeping) {
      resolution = 'low';
      durationSec = awayProbeDurationSec;
    } else if (resolutionMode === 'eco') {
      resolution = 'low';
    } else if (resolutionMode === 'high') {
      resolution = tpm + this.avgTokensHigh <= FREE_TIER_LIMITS.TPM_HARD_CEILING ? 'high' : 'low';
    } else {
      const ceiling = needsHighPrecision ? 44000 : FREE_TIER_LIMITS.TPM_HIGH_RES_CEILING;
      resolution = tpm + this.avgTokensHigh <= ceiling ? 'high' : 'low';
    }

    const estimatedTokens = isAwayOrSleeping
      ? this.avgTokensProbe
      : resolution === 'high'
        ? this.avgTokensHigh
        : this.avgTokensLow;

    if (tpm + estimatedTokens > FREE_TIER_LIMITS.TPM_HARD_CEILING) {
      if (resolution === 'high' && tpm + this.avgTokensLow <= FREE_TIER_LIMITS.TPM_HARD_CEILING) {
        resolution = 'low';
      } else {
        return {
          allowed: false,
          reason: 'tpm_throttled',
          waitMs: this._boundedWaitMs(oldestTs, 5000),
          resolution: 'low',
          durationSec,
          effectiveIntervalSec: activeIntervalSec,
          rpdConserving: false,
        };
      }
    }

    const rpdConserving =
      rpdConservationEnabled && !isAwayOrSleeping && this.daily.requests >= FREE_TIER_LIMITS.RPD_CONSERVE_THRESHOLD;
    const effectiveIntervalSec = rpdConserving ? Math.max(activeIntervalSec, 10) : activeIntervalSec;

    return {
      allowed: true,
      reason: rpdConserving ? 'rpd_conserving' : 'ok',
      waitMs: 0,
      resolution,
      durationSec,
      effectiveIntervalSec,
      rpdConserving,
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
   * Records an actual completed Gemini Decision 1 API call using server-reported input tokens.
   */
  recordCall({
    tokens,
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

    this.daily.requests += 1;
    this.daily.tokens += safeTokens;
    if (resolution === 'high') this.daily.highResRequests += 1;
    if (isAwayOrSleeping && countAsAway) this.daily.awayChecks += 1;

    if (updateAverage && safeTokens > 0) {
      if (isAwayOrSleeping) {
        this.avgTokensProbe = Math.round(this.avgTokensProbe * 0.7 + safeTokens * 0.3);
      } else if (resolution === 'high') {
        this.avgTokensHigh = Math.round(this.avgTokensHigh * 0.7 + safeTokens * 0.3);
      } else {
        this.avgTokensLow = Math.round(this.avgTokensLow * 0.7 + safeTokens * 0.3);
      }
    }

    if (this.persist) saveDailyQuota(this.daily);
  }

  /**
   * Tracks requests genuinely saved based on ACTUAL elapsed backoff wait duration.
   */
  recordSavedRequests(actualWaitedSec, activeIntervalSec = 6) {
    this._rollDayIfNeeded();
    if (!Number.isFinite(actualWaitedSec) || actualWaitedSec <= activeIntervalSec) return;
    const skipped = Math.max(0, Math.floor((actualWaitedSec - activeIntervalSec) / activeIntervalSec));
    if (skipped > 0) {
      this.daily.savedByBackoff += skipped;
      if (this.persist) saveDailyQuota(this.daily);
    }
  }

  getSnapshot(effectiveIntervalSec = 6) {
    const { tpm, rpm } = this.getWindowUsage();
    const rpdRemaining = Math.max(0, FREE_TIER_LIMITS.RPD_HARD_STOP - this.daily.requests);
    const safeInterval = Math.max(6, Number(effectiveIntervalSec) || 6);
    const remainingActiveHours = (rpdRemaining * safeInterval) / 3600;
    const tpmPercent = Math.min(100, (tpm / FREE_TIER_LIMITS.TPM) * 100);
    const rpdPercent = Math.min(100, (this.daily.requests / FREE_TIER_LIMITS.RPD) * 100);
    const rpmPercent = Math.min(100, (rpm / FREE_TIER_LIMITS.RPM) * 100);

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
      highResRequests: this.daily.highResRequests,
      awayChecks: this.daily.awayChecks,
      savedByBackoff: this.daily.savedByBackoff,
      remainingActiveHours,
      avgTokensHigh: this.avgTokensHigh,
      avgTokensLow: this.avgTokensLow,
    };
  }
}
