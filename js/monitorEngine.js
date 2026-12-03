/**
 * 6-Second Video Capture + High-Res Keyframe Hybrid & Adaptive Presence/Sleep Guard Engine
 *
 * - True race-free pipelined 6s MediaRecorder loop when person is present (4s–6s dynamic RPD pacing)
 * - Captures up to 2 crisp JPEG keyframes mid-recording so 50K TPM Auto-Scaler can seamlessly
 *   attach 0, 1, or 2 `high` keyframes alongside the 6s `high` video (~4,762 tok = ~95% of 50K TPM!)
 * - Preserves actual recorded Blob + keyframe Blobs for browser IndexedDB archival & replay
 * - Progressive backoff (15s → 30s → 60s → 120s+) with 2s compact probes when absent or sleeping
 * - Zero-token local 64×48 luminance motion wake-up detector during backoff
 * - Consecutive-hit streak confirmation + cooldown-gated incident deduplication
 */

import {
  buildDecisionRequest,
  buildFastingQuestions,
  validateDecisionResponse,
  evaluateFastingDecision,
  postDecisionsRequest,
  DecisionApiError,
} from './decisionsApi.js';
import { getPacificDateKey } from './storage.js';

const MAX_VIDEO_BLOB_BYTES = 10 * 1024 * 1024; // 10 MB safety ceiling

export function isWithinQuietHours(date, startStr, endStr) {
  if (!startStr || !endStr) return false;
  const [sh, sm] = startStr.split(':').map(Number);
  const [eh, em] = endStr.split(':').map(Number);
  if (![sh, sm, eh, em].every(Number.isFinite)) return false;

  const nowMin = date.getHours() * 60 + date.getMinutes();
  const startMin = sh * 60 + sm;
  const endMin = eh * 60 + em;
  if (startMin === endMin) return false;
  if (startMin < endMin) {
    return nowMin >= startMin && nowMin < endMin;
  }
  return nowMin >= startMin || nowMin < endMin;
}

/**
 * Pure pixel-delta helper for zero-token local motion wake-up detection.
 */
export function computeFrameLuminanceAndDelta(currGray, prevGray) {
  if (!currGray || currGray.length === 0) {
    return { meanBrightness: 0, meanAbsDiff: 0 };
  }
  let sum = 0;
  let diffSum = 0;
  const hasPrev = prevGray && prevGray.length === currGray.length;
  for (let i = 0; i < currGray.length; i++) {
    sum += currGray[i];
    if (hasPrev) {
      diffSum += Math.abs(currGray[i] - prevGray[i]);
    }
  }
  return {
    meanBrightness: sum / currGray.length,
    meanAbsDiff: hasPrev ? diffSum / currGray.length : 0,
  };
}

/**
 * Pure state transition for consecutive-hit streak confirmation and cooldown-gated incident deduplication.
 */
export function updateEatingStreak(
  currentStreak,
  eatingDetected,
  requiredHits = 2,
  { nowMs = Date.now(), lastIncidentAt = 0, cooldownMs = 30000 } = {}
) {
  if (!eatingDetected) {
    return { nextStreak: 0, shouldAlert: false, isVerifying: false, isContinuingEating: false };
  }
  const nextStreak = currentStreak + 1;
  const thresholdMet = nextStreak >= requiredHits;
  const isRisingEdge = nextStreak === requiredHits;
  const cooldownElapsed = lastIncidentAt <= 0 || nowMs - lastIncidentAt >= cooldownMs;
  const shouldAlert = thresholdMet && (isRisingEdge || cooldownElapsed);
  return {
    nextStreak,
    shouldAlert,
    isVerifying: !thresholdMet,
    isContinuingEating: thresholdMet && !shouldAlert,
  };
}

export function selectSupportedVideoMimeType() {
  if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') {
    return null;
  }
  const candidates = [
    'video/webm;codecs=vp9',
    'video/webm;codecs=vp8',
    'video/webm',
    'video/mp4;codecs=avc1.42E01E',
    'video/mp4',
  ];
  for (const mime of candidates) {
    try {
      if (MediaRecorder.isTypeSupported(mime)) return mime;
    } catch {
      // Continue trying next candidate
    }
  }
  return null;
}

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = String(reader.result || '');
      const comma = result.indexOf(',');
      if (comma === -1) {
        reject(new Error('Failed to encode media blob'));
        return;
      }
      resolve(result.slice(comma + 1));
    };
    reader.onerror = () => reject(new Error('FileReader error'));
    reader.readAsDataURL(blob);
  });
}

function stopMediaStream(stream) {
  if (!stream) return;
  for (const track of stream.getTracks()) {
    try {
      track.stop();
    } catch {
      // Ignore
    }
  }
}

export class MonitorEngine {
  constructor({
    quotaManager,
    getApiKey,
    getSettings,
    onStateChange,
    onDecision,
    onEatingConfirmed,
    onBackoffSaved,
    onError,
  }) {
    this.quotaManager = quotaManager;
    this.getApiKey = getApiKey;
    this.getSettings = getSettings;
    this.onStateChange = onStateChange || (() => {});
    this.onDecision = onDecision || (() => {});
    this.onEatingConfirmed = onEatingConfirmed || (() => {});
    this.onBackoffSaved = onBackoffSaved || (() => {});
    this.onError = onError || (() => {});

    this.stream = null;
    this.videoEl = null;
    this.cameraRequestToken = 0;

    this.running = false;
    this.runToken = 0;

    this.absentStreak = 0;
    this.eatingStreak = 0;
    this.lastIncidentAt = 0;
    this.needsHighPrecision = false;
    this.currentIntervalSec = 6;
    this.currentTier = 'max_keyframes';
    this.phase = 'idle';
    this.nextCheckAt = null;
    this.recordStartedAt = null;
    this.recordDurationMs = 6000;

    this.activeRecorder = null;
    this.recordingCancelled = false;
    this.activeAbort = null;
    this.inFlightPromise = null;
    this.waitTimer = null;
    this._wakeResolve = null;
    this.motionInterval = null;
    this.wakeLock = null;
    this.motionCanvas = null;
    this.motionCtx = null;
    this.keyframeCanvas = null;
    this.keyframeCtx = null;
    this.prevGray = null;
    this.lastMotionWakeAt = 0;

    this._onVisibilityChange = this._handleVisibilityChange.bind(this);
  }

  async startCamera(videoEl, deviceId = '') {
    if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
      throw new Error('CAMERA_UNSUPPORTED');
    }

    const reqToken = ++this.cameraRequestToken;
    this.videoEl = videoEl;

    const baseVideo = {
      width: { ideal: 640 },
      height: { ideal: 360 },
      frameRate: { ideal: 15, max: 24 },
    };

    let stream = null;
    let fellBackToDefault = false;

    try {
      const videoConstraints = deviceId
        ? { ...baseVideo, deviceId: { exact: deviceId } }
        : { ...baseVideo, facingMode: 'user' };
      stream = await navigator.mediaDevices.getUserMedia({ video: videoConstraints, audio: false });
    } catch (err) {
      if (deviceId && (err?.name === 'OverconstrainedError' || err?.name === 'NotFoundError')) {
        fellBackToDefault = true;
        stream = await navigator.mediaDevices.getUserMedia({
          video: { ...baseVideo, facingMode: 'user' },
          audio: false,
        });
      } else {
        throw err;
      }
    }

    if (reqToken !== this.cameraRequestToken) {
      stopMediaStream(stream);
      return { stream: null, fellBackToDefault, superseded: true };
    }

    const previousStream = this.stream;
    this.stream = stream;

    const [track] = stream.getVideoTracks();
    if (track) {
      track.addEventListener('ended', () => {
        if (this.stream === stream && this.running) {
          this.stop();
          this.stopCamera();
          this.onError({ code: 'camera_disconnected', fatal: true });
        }
      });
    }

    try {
      videoEl.srcObject = stream;
      await videoEl.play();
    } catch (playErr) {
      if (this.stream === stream) {
        this.stream = null;
        videoEl.srcObject = null;
      }
      stopMediaStream(stream);
      stopMediaStream(previousStream);
      throw playErr;
    }

    if (reqToken !== this.cameraRequestToken) {
      stopMediaStream(stream);
      stopMediaStream(previousStream);
      return { stream: null, fellBackToDefault, superseded: true };
    }

    stopMediaStream(previousStream);
    return { stream, fellBackToDefault, superseded: false };
  }

  stopCamera() {
    this.cameraRequestToken += 1;
    stopMediaStream(this.stream);
    this.stream = null;
    if (this.videoEl) {
      this.videoEl.srcObject = null;
    }
  }

  async listCameras() {
    if (!navigator.mediaDevices || typeof navigator.mediaDevices.enumerateDevices !== 'function') {
      return [];
    }
    const devices = await navigator.mediaDevices.enumerateDevices();
    return devices.filter((d) => d.kind === 'videoinput');
  }

  async _acquireWakeLock(token) {
    try {
      if (!('wakeLock' in navigator) || document.visibilityState !== 'visible') return;
      await this._releaseWakeLock();
      const sentinel = await navigator.wakeLock.request('screen');
      if (!this.running || token !== this.runToken) {
        sentinel.release().catch(() => {});
        return;
      }
      this.wakeLock = sentinel;
      sentinel.addEventListener('release', () => {
        if (this.wakeLock === sentinel) this.wakeLock = null;
      });
    } catch {
      // Optional
    }
  }

  async _releaseWakeLock() {
    const existing = this.wakeLock;
    this.wakeLock = null;
    if (!existing) return;
    try {
      await existing.release();
    } catch {
      // Ignore
    }
  }

  _handleVisibilityChange() {
    if (this.running && document.visibilityState === 'visible') {
      this._acquireWakeLock(this.runToken);
    }
  }

  _emitState(extra = {}) {
    this.onStateChange({
      running: this.running,
      phase: this.phase,
      absentStreak: this.absentStreak,
      eatingStreak: this.eatingStreak,
      currentIntervalSec: this.currentIntervalSec,
      currentTier: this.currentTier,
      nextCheckAt: this.nextCheckAt,
      recordStartedAt: this.recordStartedAt,
      recordDurationMs: this.recordDurationMs,
      ...extra,
    });
  }

  _cancelActiveRecording() {
    this.recordingCancelled = true;
    const rec = this.activeRecorder;
    if (rec && rec.state !== 'inactive') {
      try {
        rec.stop();
      } catch {
        // Ignore
      }
    }
  }

  start() {
    if (!this.stream || !this.videoEl) {
      throw new Error('CAMERA_NOT_READY');
    }
    const apiKey = this.getApiKey();
    if (!apiKey) {
      throw new Error('MISSING_API_KEY');
    }

    this.stop();
    this.running = true;
    this.runToken += 1;
    this.absentStreak = 0;
    this.eatingStreak = 0;
    this.lastIncidentAt = 0;
    this.needsHighPrecision = false;
    this.currentIntervalSec = this.getSettings().activeIntervalSec;
    this.prevGray = null;

    document.addEventListener('visibilitychange', this._onVisibilityChange);
    const token = this.runToken;
    this._acquireWakeLock(token);
    this._emitState({ phase: 'recording' });

    this._loop(token).catch((err) => {
      if (token === this.runToken && this.running) {
        this.stop();
        this.onError({ code: err?.code || 'unexpected_error', message: err?.message, fatal: true });
      }
    });
  }

  stop() {
    this.running = false;
    this.runToken += 1;
    this.phase = 'idle';
    this.absentStreak = 0;
    this.eatingStreak = 0;
    this.lastIncidentAt = 0;
    this.needsHighPrecision = false;
    this.nextCheckAt = null;
    this.recordStartedAt = null;
    this.inFlightPromise = null;

    this._cancelWaitAndResume('stopped');

    if (this.waitTimer) {
      clearTimeout(this.waitTimer);
      this.waitTimer = null;
    }
    this._stopMotionWatcher();
    this._cancelActiveRecording();
    this.activeRecorder = null;

    if (this.activeAbort) {
      try {
        this.activeAbort.abort(new Error('stopped'));
      } catch {
        // Ignore
      }
      this.activeAbort = null;
    }

    document.removeEventListener('visibilitychange', this._onVisibilityChange);
    this._releaseWakeLock();
    this._emitState();
  }

  wakeNow() {
    if (!this.running) return;
    if (this.phase === 'backoff') {
      this.absentStreak = 0;
      this.currentIntervalSec = this.getSettings().activeIntervalSec;
      this._cancelWaitAndResume('manual_wake');
    }
  }

  _cancelWaitAndResume(reason = 'woken') {
    if (this._wakeResolve) {
      const fn = this._wakeResolve;
      this._wakeResolve = null;
      fn(reason);
    }
  }

  _stopMotionWatcher() {
    if (this.motionInterval) {
      clearInterval(this.motionInterval);
      this.motionInterval = null;
    }
    this.prevGray = null;
  }

  _sampleGrayFrame() {
    if (!this.videoEl || this.videoEl.readyState < 2) return null;
    const w = 64;
    const h = 48;
    if (!this.motionCanvas) {
      this.motionCanvas = document.createElement('canvas');
      this.motionCanvas.width = w;
      this.motionCanvas.height = h;
      this.motionCtx = this.motionCanvas.getContext('2d', { willReadFrequently: true });
    }
    if (!this.motionCtx) return null;
    this.motionCtx.drawImage(this.videoEl, 0, 0, w, h);
    const { data } = this.motionCtx.getImageData(0, 0, w, h);
    const gray = new Uint8Array(w * h);
    for (let i = 0, p = 0; i < gray.length; i++, p += 4) {
      gray[i] = (data[p] * 77 + data[p + 1] * 150 + data[p + 2] * 29) >> 8;
    }
    return gray;
  }

  /**
   * Captures a single crisp JPEG keyframe (both Blob for IndexedDB and base64 for Gemini Decision 1).
   */
  async _snapKeyframe() {
    if (!this.videoEl || this.videoEl.readyState < 2) return null;
    const vw = this.videoEl.videoWidth || 640;
    const vh = this.videoEl.videoHeight || 360;
    const scale = Math.min(1, 640 / Math.max(vw, 1));
    const w = Math.max(160, Math.round(vw * scale));
    const h = Math.max(90, Math.round(vh * scale));

    if (!this.keyframeCanvas) {
      this.keyframeCanvas = document.createElement('canvas');
      this.keyframeCtx = this.keyframeCanvas.getContext('2d');
    }
    if (!this.keyframeCtx) return null;
    if (this.keyframeCanvas.width !== w || this.keyframeCanvas.height !== h) {
      this.keyframeCanvas.width = w;
      this.keyframeCanvas.height = h;
    }
    this.keyframeCtx.drawImage(this.videoEl, 0, 0, w, h);

    const blob = await new Promise((resolve) => {
      if (typeof this.keyframeCanvas.toBlob === 'function') {
        this.keyframeCanvas.toBlob((b) => resolve(b), 'image/jpeg', 0.82);
      } else {
        resolve(null);
      }
    });

    if (blob && blob.size > 0) {
      const base64 = await blobToBase64(blob);
      return { type: 'image', mimeType: 'image/jpeg', base64, blob, sizeBytes: blob.size };
    }

    const dataUrl = this.keyframeCanvas.toDataURL('image/jpeg', 0.82);
    const comma = dataUrl.indexOf(',');
    if (comma === -1) return null;
    const b64 = dataUrl.slice(comma + 1);
    return {
      type: 'image',
      mimeType: 'image/jpeg',
      base64: b64,
      blob: null,
      sizeBytes: Math.round(b64.length * 0.75),
    };
  }

  _waitWithOptionalMotionWake(waitMs, token, allowMotionWake) {
    return new Promise((resolve) => {
      if (!this.running || token !== this.runToken || waitMs <= 0) {
        resolve('stopped');
        return;
      }
      this.nextCheckAt = Date.now() + waitMs;
      this._emitState();

      let settled = false;
      const finish = (reason) => {
        if (settled) return;
        settled = true;
        if (this.waitTimer) {
          clearTimeout(this.waitTimer);
          this.waitTimer = null;
        }
        this._stopMotionWatcher();
        if (this._wakeResolve === finish) this._wakeResolve = null;
        if (token === this.runToken) this.nextCheckAt = null;
        resolve(reason);
      };

      this._wakeResolve = finish;
      this.waitTimer = setTimeout(() => finish('timer'), waitMs);

      if (allowMotionWake && waitMs >= 10000) {
        this.prevGray = this._sampleGrayFrame();
        this.motionInterval = setInterval(() => {
          if (!this.running || token !== this.runToken) {
            finish('stopped');
            return;
          }
          if (Date.now() - this.lastMotionWakeAt < 4000) return;
          const curr = this._sampleGrayFrame();
          if (!curr) return;
          const { meanBrightness, meanAbsDiff } = computeFrameLuminanceAndDelta(curr, this.prevGray);
          this.prevGray = curr;

          if (meanBrightness >= 18 && meanAbsDiff >= 14) {
            this.lastMotionWakeAt = Date.now();
            this.absentStreak = 0;
            finish('motion_wake');
          }
        }, 1000);
      }
    });
  }

  _createMediaRecorder(supportedMime) {
    try {
      return new MediaRecorder(this.stream, {
        mimeType: supportedMime,
        videoBitsPerSecond: 240000,
      });
    } catch {
      return new MediaRecorder(this.stream, { mimeType: supportedMime });
    }
  }

  /**
   * Captures a video clip AND up to 2 crisp mid-clip JPEG keyframes (for 50K TPM Max Boost)
   * without adding any extra latency or blocking the MediaRecorder.
   */
  async _captureMediaPackage(durationMs, token, captureKeyframes = true) {
    if (!this.stream || !this.running || token !== this.runToken) return null;
    const supportedMime = selectSupportedVideoMimeType();
    if (!supportedMime) {
      return this._captureStoryboardFallback(durationMs, token);
    }

    this.recordingCancelled = false;
    let recorder = null;
    const keyframes = [];
    const kfTimers = [];

    const clearKfTimers = () => {
      for (const id of kfTimers) clearTimeout(id);
      kfTimers.length = 0;
    };

    try {
      const chunks = [];
      recorder = this._createMediaRecorder(supportedMime);
      this.activeRecorder = recorder;

      const blob = await new Promise((resolve, reject) => {
        let stopTimer = null;
        let watchdogTimer = null;
        let settled = false;

        const done = (fn, val) => {
          if (settled) return;
          settled = true;
          clearKfTimers();
          if (stopTimer) clearTimeout(stopTimer);
          if (watchdogTimer) clearTimeout(watchdogTimer);
          fn(val);
        };

        recorder.ondataavailable = (ev) => {
          if (ev.data && ev.data.size > 0) chunks.push(ev.data);
        };
        recorder.onerror = (ev) => done(reject, ev.error || new Error('MediaRecorder error'));
        recorder.onstop = () => done(resolve, new Blob(chunks, { type: supportedMime }));

        if (token === this.runToken) {
          this.recordStartedAt = Date.now();
          this.recordDurationMs = durationMs;
          this.phase = 'recording';
          this._emitState();
        }

        recorder.start();

        // Snap 2 crisp keyframes at 33% and 78% of active clip duration for 50K TPM boost tiers
        if (captureKeyframes && durationMs >= 3500) {
          const offsets = [Math.round(durationMs * 0.33), Math.round(durationMs * 0.78)];
          for (const ms of offsets) {
            kfTimers.push(
              setTimeout(() => {
                if (!this.running || token !== this.runToken || this.recordingCancelled) return;
                this._snapKeyframe()
                  .then((kf) => {
                    if (kf && !this.recordingCancelled && token === this.runToken) {
                      keyframes.push(kf);
                    }
                  })
                  .catch(() => {});
              }, ms)
            );
          }
        }

        stopTimer = setTimeout(() => {
          if (recorder.state !== 'inactive') {
            try {
              recorder.stop();
            } catch {
              done(resolve, new Blob(chunks, { type: supportedMime }));
            }
          }
        }, durationMs);

        watchdogTimer = setTimeout(() => {
          done(resolve, new Blob(chunks, { type: supportedMime }));
        }, durationMs + 3500);
      });

      if (this.activeRecorder === recorder) this.activeRecorder = null;
      if (token === this.runToken) this.recordStartedAt = null;

      if (!this.running || token !== this.runToken || this.recordingCancelled) return null;
      if (!blob || blob.size < 256 || blob.size > MAX_VIDEO_BLOB_BYTES) {
        return this._captureStoryboardFallback(Math.min(durationMs, 2400), token);
      }

      const base64 = await blobToBase64(blob);
      if (!this.running || token !== this.runToken) return null;

      return {
        kind: 'video',
        videoBlock: {
          type: 'video',
          base64,
          mimeType: supportedMime,
          sizeBytes: blob.size,
        },
        videoBlob: blob,
        keyframes,
      };
    } catch {
      clearKfTimers();
      if (this.activeRecorder === recorder) this.activeRecorder = null;
      if (token === this.runToken) this.recordStartedAt = null;
      if (!this.running || token !== this.runToken || this.recordingCancelled) return null;
      return this._captureStoryboardFallback(Math.min(durationMs, 3000), token);
    }
  }

  async _captureStoryboardFallback(durationMs, token) {
    if (!this.videoEl || this.videoEl.readyState < 2 || !this.running || token !== this.runToken) {
      return null;
    }
    const frames = [];
    if (token === this.runToken) {
      this.recordStartedAt = Date.now();
      this.recordDurationMs = durationMs;
      this.phase = 'recording';
      this._emitState();
    }

    const frameCount = durationMs <= 2500 ? 1 : 3;
    const stepMs = frameCount > 1 ? Math.floor(durationMs / frameCount) : durationMs;

    for (let i = 0; i < frameCount; i++) {
      if (!this.running || token !== this.runToken || this.recordingCancelled) return null;
      const kf = await this._snapKeyframe();
      if (kf) frames.push(kf);
      if (i < frameCount - 1) {
        await this._waitWithOptionalMotionWake(stepMs, token, false);
      }
    }

    if (token === this.runToken) this.recordStartedAt = null;
    if (frames.length === 0) return null;
    return {
      kind: 'image_storyboard',
      videoBlock: null,
      videoBlob: null,
      keyframes: frames,
    };
  }

  /**
   * Assembles final Decisions API mediaBlocks matching the chosen 50K TPM tier.
   */
  _assembleMediaBlocksForPlan(mediaPkg, plan) {
    if (mediaPkg.kind === 'image_storyboard') {
      const blocks = mediaPkg.keyframes.map((kf) => ({
        type: 'image',
        base64: kf.base64,
        mimeType: kf.mimeType,
        resolution: plan.resolution === 'high' ? 'high' : 'low',
      }));
      return {
        mediaBlocks: blocks,
        usedKeyframes: mediaPkg.keyframes,
        videoBlob: null,
        mimeType: 'image/jpeg',
        totalMediaBytes: mediaPkg.keyframes.reduce((s, f) => s + (f.sizeBytes || 0), 0),
      };
    }

    const blocks = [
      {
        type: 'video',
        base64: mediaPkg.videoBlock.base64,
        mimeType: mediaPkg.videoBlock.mimeType,
        resolution: plan.resolution,
      },
    ];

    const wantKf = Math.min(plan.keyframeCount || 0, mediaPkg.keyframes.length);
    const usedKeyframes = wantKf > 0 ? mediaPkg.keyframes.slice(-wantKf) : [];
    for (const kf of usedKeyframes) {
      blocks.push({
        type: 'image',
        base64: kf.base64,
        mimeType: kf.mimeType,
        resolution: plan.keyframeResolution || 'high',
      });
    }

    const totalMediaBytes =
      (mediaPkg.videoBlob?.size || 0) + usedKeyframes.reduce((s, f) => s + (f.sizeBytes || 0), 0);

    return {
      mediaBlocks: blocks,
      usedKeyframes,
      videoBlob: mediaPkg.videoBlob,
      mimeType: mediaPkg.videoBlock.mimeType,
      totalMediaBytes,
    };
  }

  async _runAnalyzeSafe({ mediaPkg, plan, token, isAwayProbe, inQuiet, abortRecordingOnTransition = false }) {
    const apiKey = this.getApiKey();
    if (!apiKey) {
      return { ok: false, error: new DecisionApiError('Missing API key', { code: 'missing_api_key' }) };
    }

    const assembled = this._assembleMediaBlocksForPlan(mediaPkg, plan);
    const expectedQuestions = buildFastingQuestions({ profile: plan.questionProfile });
    const body = buildDecisionRequest({
      mediaBlocks: assembled.mediaBlocks,
      resolution: plan.resolution,
      questionProfile: plan.questionProfile,
    });

    const abortCtrl = new AbortController();
    this.activeAbort = abortCtrl;

    try {
      const { data, latencyMs } = await postDecisionsRequest(body, apiKey, {
        signal: abortCtrl.signal,
        timeoutMs: 20000,
        maxAttempts: 2,
      });

      if (!this.running || token !== this.runToken) {
        return { ok: false, error: new DecisionApiError('Aborted', { code: 'aborted' }) };
      }

      const settings = this.getSettings();
      const validated = validateDecisionResponse(data, expectedQuestions);
      const evaluation = evaluateFastingDecision(validated.answers, {
        eatingThreshold: settings.eatingThreshold,
        presenceThreshold: settings.presenceThreshold,
        allowLiquids: settings.allowLiquids,
      });

      this.currentTier = plan.tier;
      this.quotaManager.recordCall({
        tokens: validated.usage.totalInputTokens,
        textTokens: validated.usage.textTokens,
        imageTokens: validated.usage.imageTokens,
        audioTokens: validated.usage.audioTokens,
        tier: plan.tier,
        resolution: plan.resolution,
        isAwayOrSleeping: isAwayProbe || evaluation.isAwayOrSleeping,
        updateAverage: plan.tier === 'away_probe' || plan.durationSec >= 5.5,
      });

      const wasPresent = this.absentStreak === 0;
      const nowMs = Date.now();
      const clipId = `clip-${nowMs}-${Math.random().toString(36).slice(2, 7)}`;
      const dateKey = getPacificDateKey(new Date(nowMs));

      const mediaAttachment = {
        mediaType: mediaPkg.kind,
        mimeType: assembled.mimeType,
        sizeBytes: assembled.totalMediaBytes,
        videoBlob: assembled.videoBlob,
        keyframeBlobs: assembled.usedKeyframes.map((k) => k.blob).filter(Boolean),
        keyframeCount: assembled.usedKeyframes.length,
      };

      const tokenDetails = {
        totalInput: validated.usage.totalInputTokens,
        text: validated.usage.textTokens,
        image: validated.usage.imageTokens,
        audio: validated.usage.audioTokens,
        output: 0,
      };

      if (evaluation.isAwayOrSleeping) {
        this.absentStreak += 1;
        this.eatingStreak = 0;
        this.needsHighPrecision = false;
        this.currentIntervalSec = inQuiet
          ? settings.maxBackoffSec
          : this.quotaManager.computeBackoffSec(
              this.absentStreak,
              plan.effectiveIntervalSec,
              settings.maxBackoffSec
            );

        if (abortRecordingOnTransition && wasPresent) {
          this._cancelActiveRecording();
        }

        const awayPayload = {
          id: clipId,
          timestamp: nowMs,
          dateKey,
          verdict: evaluation.verdict,
          eatingDetected: false,
          violationReason: null,
          personPresent: evaluation.personPresent,
          isSleeping: evaluation.isSleeping,
          isAwayOrSleeping: true,
          eatingStreak: 0,
          requiredStreak: settings.consecutiveHitsRequired,
          alertTriggered: false,
          verifyingEating: false,
          tier: plan.tier,
          resolution: plan.resolution,
          clipDurationSec: plan.durationSec,
          nextIntervalSec: this.currentIntervalSec,
          tokens: validated.usage.totalInputTokens,
          tokenDetails,
          latencyMs,
          metrics: evaluation.metrics,
          media: mediaAttachment,
        };

        this.onDecision(awayPayload);
        return { ok: true, decision: awayPayload };
      }

      // Person present and awake
      this.absentStreak = 0;
      this.currentIntervalSec = inQuiet ? settings.maxBackoffSec : plan.effectiveIntervalSec;
      this.needsHighPrecision = evaluation.needsHighPrecision;

      const streakResult = updateEatingStreak(
        this.eatingStreak,
        evaluation.eatingDetected,
        settings.consecutiveHitsRequired,
        {
          nowMs,
          lastIncidentAt: this.lastIncidentAt,
          cooldownMs: settings.alertCooldownSec * 1000,
        }
      );
      this.eatingStreak = streakResult.nextStreak;
      if (streakResult.shouldAlert) {
        this.lastIncidentAt = nowMs;
      }

      const decisionPayload = {
        id: clipId,
        timestamp: nowMs,
        dateKey,
        verdict: evaluation.verdict,
        eatingDetected: evaluation.eatingDetected,
        violationReason: evaluation.violationReason,
        personPresent: evaluation.personPresent,
        isSleeping: evaluation.isSleeping,
        isAwayOrSleeping: false,
        eatingStreak: this.eatingStreak,
        requiredStreak: settings.consecutiveHitsRequired,
        alertTriggered: streakResult.shouldAlert,
        continuingEating: streakResult.isContinuingEating,
        verifyingEating: streakResult.isVerifying,
        tier: plan.tier,
        resolution: plan.resolution,
        clipDurationSec: plan.durationSec,
        nextIntervalSec: this.currentIntervalSec,
        tokens: validated.usage.totalInputTokens,
        tokenDetails,
        latencyMs,
        metrics: evaluation.metrics,
        media: mediaAttachment,
      };

      this.onDecision(decisionPayload);
      if (streakResult.shouldAlert) {
        this.onEatingConfirmed(decisionPayload);
      }
      return { ok: true, decision: decisionPayload };
    } catch (err) {
      if (abortRecordingOnTransition && (err?.code === 'invalid_api_key' || err?.code === 'missing_api_key')) {
        this._cancelActiveRecording();
      }
      return { ok: false, error: err };
    } finally {
      if (this.activeAbort === abortCtrl) {
        this.activeAbort = null;
      }
    }
  }

  async _settleInFlight(token) {
    const pending = this.inFlightPromise;
    if (!pending) return { ok: true, hadPending: false };
    this.inFlightPromise = null;
    const res = await pending;
    if (!this.running || token !== this.runToken) {
      return { ok: false, stopped: true };
    }
    return { ...res, hadPending: true };
  }

  async _waitAndRecordSaved(waitSec, token, allowMotionWake, activeIntervalSec, shouldCountSaved) {
    const startMs = Date.now();
    await this._waitWithOptionalMotionWake(waitSec * 1000, token, allowMotionWake);
    if (shouldCountSaved && this.running && token === this.runToken) {
      const actualWaitedSec = (Date.now() - startMs) / 1000;
      const skipped = this.quotaManager.recordSavedRequests(actualWaitedSec, activeIntervalSec);
      if (skipped > 0) {
        this.onBackoffSaved({ skipped, dateKey: getPacificDateKey(new Date()) });
      }
    }
  }

  async _loop(token) {
    while (this.running && token === this.runToken) {
      const settings = this.getSettings();

      const inQuiet =
        settings.quietHoursEnabled &&
        isWithinQuietHours(new Date(), settings.quietStart, settings.quietEnd);
      if (inQuiet && settings.quietBehavior === 'pause') {
        await this._settleInFlight(token);
        if (!this.running || token !== this.runToken) return;
        this.phase = 'quiet_pause';
        this.currentIntervalSec = settings.maxBackoffSec;
        await this._waitAndRecordSaved(60, token, false, settings.activeIntervalSec, true);
        continue;
      }

      const isAwayMode = this.absentStreak > 0 || inQuiet;

      // Determine clip duration (supports 4s turbo when surplus RPD turbo is ON, 6s standard, 2s away probe)
      const pacePreview = this.quotaManager.computeOptimalDailyCadence({
        activeIntervalSec: settings.activeIntervalSec,
        surplusTurboEnabled: settings.surplusTurboEnabled,
        rpdConservationEnabled: settings.rpdConservationEnabled,
      });
      const captureDurationSec = isAwayMode
        ? settings.awayProbeDurationSec
        : Math.min(settings.clipDurationSec, pacePreview.recommendedIntervalSec);
      const captureKeyframes = !isAwayMode && settings.resolutionMode !== 'eco';

      const cycleStartMs = Date.now();
      const mediaPkg = await this._captureMediaPackage(captureDurationSec * 1000, token, captureKeyframes);

      const prev = await this._settleInFlight(token);
      if (!this.running || token !== this.runToken) return;

      if (prev.hadPending && !prev.ok) {
        const shouldContinue = await this._handleApiError(prev.error, token);
        if (!shouldContinue) return;
        continue;
      }

      if (prev.hadPending && prev.decision?.isAwayOrSleeping) {
        const freshSettings = this.getSettings();
        this.phase = 'backoff';
        await this._waitAndRecordSaved(
          this.currentIntervalSec,
          token,
          freshSettings.motionWakeEnabled && !inQuiet,
          freshSettings.activeIntervalSec,
          true
        );
        continue;
      }

      if (!mediaPkg) continue;

      // Plan with 100% fresh settings & fresh 60s rolling TPM window right before dispatch!
      const freshSettings = this.getSettings();
      const nowQuiet =
        freshSettings.quietHoursEnabled &&
        isWithinQuietHours(new Date(), freshSettings.quietStart, freshSettings.quietEnd);
      const nowAway = this.absentStreak > 0 || nowQuiet;

      const plan = this.quotaManager.planNextCall({
        isAwayOrSleeping: nowAway,
        needsHighPrecision: this.needsHighPrecision,
        resolutionMode: freshSettings.resolutionMode,
        activeIntervalSec: freshSettings.activeIntervalSec,
        clipDurationSec: freshSettings.clipDurationSec,
        awayProbeDurationSec: freshSettings.awayProbeDurationSec,
        rpdConservationEnabled: freshSettings.rpdConservationEnabled,
        surplusTurboEnabled: freshSettings.surplusTurboEnabled,
      });

      if (!plan.allowed) {
        this.phase = 'throttled';
        this.onError({ code: plan.reason, waitMs: plan.waitMs, fatal: plan.reason === 'rpd_exhausted' });
        if (plan.reason === 'rpd_exhausted') {
          this.stop();
          return;
        }
        await this._waitWithOptionalMotionWake(plan.waitMs, token, false);
        continue;
      }

      const canPipeline = !nowAway && !nowQuiet && plan.effectiveIntervalSec <= captureDurationSec;

      if (canPipeline) {
        // Guard against unexpected early MediaRecorder termination so RPM/TPM cadence stays exact
        const captureElapsedMs = Date.now() - cycleStartMs;
        const targetCycleMs = plan.effectiveIntervalSec * 1000;
        if (captureElapsedMs < targetCycleMs - 150) {
          this.phase = 'analyzing';
          await this._waitWithOptionalMotionWake(targetCycleMs - captureElapsedMs, token, false);
          if (!this.running || token !== this.runToken) return;
        }

        this.inFlightPromise = this._runAnalyzeSafe({
          mediaPkg,
          plan,
          token,
          isAwayProbe: false,
          inQuiet: false,
          abortRecordingOnTransition: true,
        });
        continue;
      }

      this.phase = 'analyzing';
      this._emitState();
      const res = await this._runAnalyzeSafe({
        mediaPkg,
        plan,
        token,
        isAwayProbe: nowAway,
        inQuiet: nowQuiet,
        abortRecordingOnTransition: false,
      });

      if (!this.running || token !== this.runToken) return;

      if (!res.ok) {
        const shouldContinue = await this._handleApiError(res.error, token);
        if (!shouldContinue) return;
        continue;
      }

      const postSettings = this.getSettings();
      const elapsedCycleSec = (Date.now() - cycleStartMs) / 1000;
      const waitSec = nowQuiet
        ? postSettings.maxBackoffSec
        : this.absentStreak > 0
          ? this.currentIntervalSec
          : Math.max(0, plan.effectiveIntervalSec - elapsedCycleSec);

      if (waitSec > 0.15) {
        const isSaving = this.absentStreak > 0 || nowQuiet;
        this.phase = isSaving ? 'backoff' : 'analyzing';
        await this._waitAndRecordSaved(
          waitSec,
          token,
          this.absentStreak > 0 && postSettings.motionWakeEnabled && !nowQuiet,
          postSettings.activeIntervalSec,
          isSaving
        );
      }
    }
  }

  async _handleApiError(err, token) {
    if (!this.running || token !== this.runToken) return false;
    const code = err?.code || 'unknown';
    if (code === 'aborted') return false;

    if (code === 'invalid_api_key' || code === 'missing_api_key') {
      this.stop();
      this.onError({ code, message: err?.message, fatal: true });
      return false;
    }

    if (code === 'rate_limited') {
      const waitSec = Math.min(120, Math.max(8, Number(err?.retryAfterSec) || 15));
      this.phase = 'throttled';
      this.onError({ code, waitMs: waitSec * 1000, fatal: false });
      await this._waitWithOptionalMotionWake(waitSec * 1000, token, false);
      return true;
    }

    this.onError({ code, message: err?.message, fatal: false });
    await this._waitWithOptionalMotionWake(4000, token, false);
    return true;
  }
}
