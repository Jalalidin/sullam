// Sound for a call, started inside the tap that starts the call. A phone only lets a page make sound
// and keep its screen on when that is asked for during a tap, so everything here happens at once, in
// the click handler, before anything is awaited. The context made here is shared by the microphone and
// the player for the whole call (one route for the audio, one thing to wake after the app was away).
import { haptic, phoneApp } from '../lib/phone.ts';

export interface CallAudio {
  ctx: AudioContext;
  /** A short sound: a rising pair while connecting, a tick when the line is up, a soft pair when work needs you. */
  earcon(kind: 'connecting' | 'ready' | 'notice'): void;
  /** Keep the screen awake again (iOS drops the lock when the app is put away). */
  keepAwake(): void;
  release(): void;
}

let wakeLock: { release(): Promise<void> } | null = null;
function keepAwake() {
  const wl = (navigator as any).wakeLock;
  if (!wl?.request || document.visibilityState !== 'visible') return;
  wl.request('screen').then(
    (l: any) => {
      wakeLock = l;
    },
    () => {},
  );
}

/** Must be called synchronously from a tap or click. Returns null where the page cannot make sound. */
export function primeAudio(): CallAudio | null {
  const AC: typeof AudioContext | undefined = typeof window !== 'undefined' ? window.AudioContext || (window as any).webkitAudioContext : undefined;
  if (!AC) return null;
  // iOS 17+: a call both plays and records, so the speaker is used and the silent switch does not mute it.
  try {
    const session = (navigator as any).audioSession;
    if (session) session.type = 'play-and-record';
  } catch {
    /* older systems */
  }
  const ctx = new AC({ latencyHint: 'interactive' });
  void ctx.resume().catch(() => {});
  // One silent sample, played now, unlocks output on iOS for the rest of the page's life.
  try {
    const buf = ctx.createBuffer(1, 1, ctx.sampleRate);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.connect(ctx.destination);
    src.start(0);
  } catch {
    /* nothing to unlock */
  }
  keepAwake();
  haptic('light');
  phoneApp?.call?.('start');

  const tone = (at: number, hz: number, len: number, peak: number) => {
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = 'sine';
    o.frequency.value = hz;
    g.gain.setValueAtTime(0, at);
    g.gain.linearRampToValueAtTime(peak, at + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0001, at + len);
    o.connect(g).connect(ctx.destination);
    o.start(at);
    o.stop(at + len + 0.02);
  };
  const audio: CallAudio = {
    ctx,
    earcon(kind) {
      if (ctx.state === 'closed') return;
      const t = ctx.currentTime + 0.01;
      // Quiet and short: confirms the sound works without becoming a ringtone.
      if (kind === 'connecting') {
        tone(t, 523.25, 0.16, 0.05);
        tone(t + 0.13, 783.99, 0.22, 0.045);
      } else if (kind === 'ready') tone(t, 1046.5, 0.06, 0.035);
      else {
        tone(t, 880, 0.08, 0.03);
        tone(t + 0.11, 880, 0.08, 0.03);
        haptic('success');
      }
    },
    keepAwake,
    release() {
      void wakeLock?.release().catch(() => {});
      wakeLock = null;
      try {
        const session = (navigator as any).audioSession;
        if (session) session.type = 'auto';
      } catch {
        /* older systems */
      }
      phoneApp?.call?.('end');
      void ctx.close().catch(() => {});
    },
  };
  audio.earcon('connecting');
  return audio;
}
