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
    this._activeUtterance = null;
    this._pendingSpeakTimer = null;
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
   * Primes SpeechSynthesis voices and unlocks iOS/Safari speech synthesis on an explicit user gesture.
   */
  unlockSpeech(lang = 'ja') {
    try {
      if (!('speechSynthesis' in globalThis) || typeof globalThis.SpeechSynthesisUtterance !== 'function') {
        return;
      }
      const synth = globalThis.speechSynthesis;
      if (typeof synth.getVoices === 'function') {
        synth.getVoices();
      }
      if (!synth.speaking && !synth.pending) {
        const primer = new globalThis.SpeechSynthesisUtterance('');
        primer.lang = SPEECH_LANG_MAP[lang] || 'ja-JP';
        primer.volume = 0;
        synth.speak(primer);
      }
    } catch {
      // Ignore speech unlock errors
    }
  }

  /**
   * Selects the best matching system voice for the active display language.
   */
  selectVoice(lang = 'ja') {
    try {
      const synth = globalThis.speechSynthesis;
      if (!synth || typeof synth.getVoices !== 'function') return null;
      const voices = synth.getVoices();
      if (!Array.isArray(voices) || voices.length === 0) return null;

      const target = (SPEECH_LANG_MAP[lang] || 'ja-JP').toLowerCase();
      const prefix = target.split('-')[0];
      const exactLocal = voices.find((v) => v.lang?.toLowerCase() === target && v.localService);
      if (exactLocal) return exactLocal;
      const exactAny = voices.find((v) => v.lang?.toLowerCase() === target);
      if (exactAny) return exactAny;
      const prefixLocal = voices.find((v) => v.lang?.toLowerCase().startsWith(prefix) && v.localService);
      if (prefixLocal) return prefixLocal;
      return voices.find((v) => v.lang?.toLowerCase().startsWith(prefix)) || null;
    } catch {
      return null;
    }
  }

  stopSpeaking() {
    if (this._pendingSpeakTimer) {
      clearTimeout(this._pendingSpeakTimer);
      this._pendingSpeakTimer = null;
    }
    this._activeUtterance = null;
    try {
      if ('speechSynthesis' in globalThis && typeof globalThis.speechSynthesis?.cancel === 'function') {
        globalThis.speechSynthesis.cancel();
      }
    } catch {
      // Ignore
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
      if (
        !('speechSynthesis' in globalThis) ||
        typeof globalThis.SpeechSynthesisUtterance !== 'function' ||
        !text
      ) {
        return false;
      }
      const synth = globalThis.speechSynthesis;
      if (this._pendingSpeakTimer) {
        clearTimeout(this._pendingSpeakTimer);
        this._pendingSpeakTimer = null;
      }

      const utter = new globalThis.SpeechSynthesisUtterance(text);
      const targetLang = SPEECH_LANG_MAP[lang] || 'ja-JP';
      utter.lang = targetLang;
      const matchedVoice = this.selectVoice(lang);
      if (matchedVoice) {
        utter.voice = matchedVoice;
      }
      utter.rate = 1.0;
      utter.pitch = 1.0;
      utter.volume = 0.95;

      // Retain reference until end/error to prevent premature Chromium GC truncation
      this._activeUtterance = utter;
      const releaseRef = () => {
        if (this._activeUtterance === utter) this._activeUtterance = null;
      };
      utter.onend = releaseRef;
      utter.onerror = releaseRef;

      const dispatch = () => {
        if (synth.paused && typeof synth.resume === 'function') {
          synth.resume();
        }
        synth.speak(utter);
      };

      // Avoid Chromium's cancel()+speak() race when actively speaking, while staying synchronous when idle for Safari gesture activation
      if (synth.speaking || synth.pending) {
        synth.cancel();
        this._pendingSpeakTimer = setTimeout(() => {
          this._pendingSpeakTimer = null;
          dispatch();
        }, 60);
      } else {
        dispatch();
      }
      return true;
    } catch {
      return false;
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
    voiceEnabled = true,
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

    // Trigger both AudioContext unlock and SpeechSynthesis synchronously before awaiting so Safari/iOS keeps user activation
    const bellPromise = soundEnabled ? this.playDojoBell() : null;
    if (voiceEnabled && voiceText) this.speak(voiceText, lang);
    this.vibrate();

    if (bellPromise) await bellPromise;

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
