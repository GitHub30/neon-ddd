/**
 * Multi-channel Dojo Alert System:
 * - Synthesized Zen Dojo bell + wooden clapper (Web Audio API, zero external assets)
 * - Web Notification API + Service Worker notification with monochrome badge
 * - Multilingual SpeechSynthesis voice nudge
 * - Mobile Haptic Vibration
 */

const SPEECH_LANG_MAP = {
  ja: 'ja-JP',
  en: 'en-US',
  zh: 'zh-CN',
  ko: 'ko-KR',
  vi: 'vi-VN',
};

export class AlertSystem {
  constructor() {
    this.audioCtx = null;
    this.lastAlertTs = 0;
  }

  /**
   * Unlocks Web Audio on explicit user gesture (Start Guard / Test Alert button).
   */
  async unlockAudio() {
    try {
      const Ctx = globalThis.AudioContext || globalThis.webkitAudioContext;
      if (!Ctx) return null;
      if (!this.audioCtx) {
        this.audioCtx = new Ctx();
      }
      if (this.audioCtx.state === 'suspended' || this.audioCtx.state === 'interrupted') {
        await this.audioCtx.resume();
      }
      return this.audioCtx;
    } catch {
      return null;
    }
  }

  /**
   * Synthesizes a dignified Japanese Dojo temple bell + wooden clapper chime.
   * Awaits AudioContext.resume() so first-click alerts on Safari/iOS never fail silently.
   */
  async playDojoBell() {
    try {
      const ctx = await this.unlockAudio();
      if (!ctx || ctx.state !== 'running') return;

      const now = ctx.currentTime;

      // 1. Crisp wooden hyoshigi clapper tap
      const tapOsc = ctx.createOscillator();
      const tapGain = ctx.createGain();
      tapOsc.type = 'triangle';
      tapOsc.frequency.setValueAtTime(1480, now);
      tapOsc.frequency.exponentialRampToValueAtTime(620, now + 0.09);
      tapGain.gain.setValueAtTime(0.001, now);
      tapGain.gain.linearRampToValueAtTime(0.24, now + 0.006);
      tapGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.14);
      tapOsc.connect(tapGain).connect(ctx.destination);
      tapOsc.start(now);
      tapOsc.stop(now + 0.16);

      // 2. Resonant bronze orin temple bell (fundamental + inharmonic overtone)
      const partials = [
        { freq: 528, gain: 0.22, dur: 1.5 },
        { freq: 1058, gain: 0.11, dur: 1.1 },
        { freq: 1586, gain: 0.05, dur: 0.8 },
      ];
      for (const p of partials) {
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(p.freq, now + 0.12);
        g.gain.setValueAtTime(0.0001, now + 0.12);
        g.gain.linearRampToValueAtTime(p.gain, now + 0.14);
        g.gain.exponentialRampToValueAtTime(0.0001, now + 0.12 + p.dur);
        osc.connect(g).connect(ctx.destination);
        osc.start(now + 0.12);
        osc.stop(now + 0.15 + p.dur);
      }
    } catch {
      // Fail gracefully without throwing
    }
  }

  speak(text, lang = 'ja') {
    try {
      if (!('speechSynthesis' in globalThis) || !text) return;
      const synth = globalThis.speechSynthesis;
      synth.cancel();
      const utter = new SpeechSynthesisUtterance(text);
      utter.lang = SPEECH_LANG_MAP[lang] || 'ja-JP';
      utter.rate = 1.0;
      utter.volume = 0.9;
      synth.speak(utter);
    } catch {
      // Ignore speech synthesis errors
    }
  }

  vibrate() {
    try {
      if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
        navigator.vibrate([220, 100, 220, 100, 340]);
      }
    } catch {
      // Ignore
    }
  }

  async requestNotificationPermission() {
    if (typeof Notification === 'undefined') return 'unsupported';
    if (Notification.permission === 'granted') return 'granted';
    if (Notification.permission === 'denied') return 'denied';
    try {
      return await Notification.requestPermission();
    } catch {
      return 'denied';
    }
  }

  getNotificationPermission() {
    if (typeof Notification === 'undefined') return 'unsupported';
    return Notification.permission;
  }

  async sendSystemNotification({ title, body, tag = 'danjiki-eating-alert' }) {
    if (typeof Notification === 'undefined' || Notification.permission !== 'granted') {
      return false;
    }
    const options = {
      body,
      tag,
      renotify: true,
      icon: './assets/icon-192.png',
      badge: './assets/badge-monochrome.png',
      vibrate: [220, 100, 220],
    };

    try {
      if ('serviceWorker' in navigator) {
        const reg = await navigator.serviceWorker.getRegistration();
        if (reg && typeof reg.showNotification === 'function') {
          await reg.showNotification(title, options);
          return true;
        }
      }
    } catch {
      // Fall back to Window Notification API
    }

    try {
      new Notification(title, options);
      return true;
    } catch {
      return false;
    }
  }

  async triggerEatingAlert({
    title,
    body,
    voiceText,
    lang = 'ja',
    soundEnabled = true,
    voiceEnabled = false,
    notificationEnabled = true,
    cooldownSec = 30,
    force = false,
  }) {
    const now = Date.now();
    if (!force && now - this.lastAlertTs < cooldownSec * 1000) {
      return { fired: false, throttled: true };
    }
    // Only record cooldown timestamp for real detections — Test Alert must never suppress real alerts!
    if (!force) {
      this.lastAlertTs = now;
    }

    if (soundEnabled) await this.playDojoBell();
    if (voiceEnabled && voiceText) this.speak(voiceText, lang);
    this.vibrate();

    let notified = false;
    if (notificationEnabled) {
      notified = await this.sendSystemNotification({ title, body });
    }
    return { fired: true, throttled: false, notified };
  }

  resetCooldown() {
    this.lastAlertTs = 0;
  }
}
