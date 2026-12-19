// Sound for a call, started inside the tap that starts the call. A phone only lets a page make sound
// and keep its screen on when that is asked for during a tap, so everything here happens at once, in
// the click handler, before anything is awaited. The context made here is shared by the microphone and
// the player for the whole call (one route for the audio, one thing to wake after the app was away).
import { haptic, phoneApp } from '../lib/phone.ts';
import { CUE_TAP, cuesOn, type Cue } from './cues.ts';

export interface CallAudio {
  ctx: AudioContext;
  /** The short sound of a moment of the call (cues.ts). Use cue(), which also taps and keeps to the switch. */
  sound(kind: Cue): void;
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
    sound(kind) {
      if (ctx.state === 'closed') return;
      const t = ctx.currentTime + 0.01;
      // Quiet and short, never a ringtone. A rising pair opens the call and the same pair falling ends it;
      // muting falls and unmuting rises; "heard you" is the softest sound of all, as it comes every turn.
      if (kind === 'connecting') {
        tone(t, 523.25, 0.16, 0.05);
        tone(t + 0.13, 783.99, 0.22, 0.045);
      } else if (kind === 'end') {
        tone(t, 783.99, 0.14, 0.04);
        tone(t + 0.12, 523.25, 0.22, 0.035);
      } else if (kind === 'ready') tone(t, 1046.5, 0.06, 0.035);
      else if (kind === 'heard') tone(t, 739.99, 0.045, 0.018);
      else if (kind === 'mute') {
        tone(t, 659.25, 0.07, 0.03);
        tone(t + 0.08, 440, 0.09, 0.03);
      } else if (kind === 'unmute') {
        tone(t, 440, 0.07, 0.03);
        tone(t + 0.08, 659.25, 0.09, 0.03);
      } else if (kind === 'problem') {
        tone(t, 392, 0.14, 0.035);
        tone(t + 0.14, 311.13, 0.22, 0.035);
      } else {
        tone(t, 880, 0.08, 0.03);
        tone(t + 0.11, 880, 0.08, 0.03);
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
      // Closed a moment later, so the sound of the end is heard to its last note.
      window.setTimeout(() => void ctx.close().catch(() => {}), 450);
    },
  };
  cue(audio, 'connecting');
  return audio;
}

/** A moment of the call: its sound when the call has sound, and its tap in the iPhone app. Nothing when the
 *  person turned the cues off on this device. */
export function cue(audio: CallAudio | null, kind: Cue) {
  if (!cuesOn()) return;
  haptic(CUE_TAP[kind]);
  audio?.sound(kind);
}
