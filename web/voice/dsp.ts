// The numbers behind Sullam's presence in a call: how fast it follows a voice, how it settles, what
// it hears in which frequency band, and the small irregular life it has when nobody is speaking.
// Pure functions and tiny state objects, so scripts/presence-check.mts can test them without a page.
//
// Everything is written per elapsed second, never per frame: a phone in Low Power Mode drawing at
// 30 frames a second must look the same as a Mac drawing at 120.

/** Follows a signal with separate rise and fall times (seconds to cover 63% of a step). */
export interface Follower {
  value: number;
  step(x: number, dt: number): number;
  /** Fall faster for a while (barge-in: Sullam's voice drops away quickly). */
  release: number;
}
export function follower(attackMs: number, releaseMs: number, start = 0): Follower {
  const f: Follower = {
    value: start,
    release: releaseMs,
    step(x, dt) {
      const tau = (x > f.value ? attackMs : f.release) / 1000;
      f.value += (x - f.value) * (1 - Math.exp(-dt / Math.max(1e-4, tau)));
      return f.value;
    },
  };
  return f;
}

/**
 * A damped spring towards a target. k is stiffness, c damping (unit mass). Stepped in slices of at
 * most 1/120 s, so it behaves the same whatever the frame rate.
 */
export interface Spring {
  x: number;
  v: number;
  target: number;
  step(dt: number): number;
}
export function spring(k: number, c: number, start = 0): Spring {
  const s: Spring = {
    x: start,
    v: 0,
    target: start,
    step(dt) {
      let left = Math.min(dt, 0.25);
      while (left > 0) {
        const h = Math.min(left, 1 / 120);
        const a = k * (s.target - s.x) - c * s.v;
        s.v += a * h;
        s.x += s.v * h;
        left -= h;
      }
      return s.x;
    },
  };
  return s;
}

/** The springs the presence uses, tuned once here: no overshoot where a jump would look nervous. */
export const SPRINGS = {
  /** Size and brightness between poses: no overshoot, 90% of the way in about 180 ms. */
  pose: [460, 43] as const,
  /** Leaning, looking, nodding: about 1% overshoot, which reads as a living thing. */
  gesture: [200, 23] as const,
  /** A mouth or a rung following syllables: rises in about 60 ms. */
  mouth: [2400, 78] as const,
  /** Whose turn it is: settles within half a second, no overshoot. */
  floor: [160, 25.3] as const,
};

/** Follower time constants (ms): [attack, release]. */
export const FOLLOW = {
  sullam: [20, 130] as const,
  sullamPhrase: [200, 700] as const,
  you: [30, 200] as const,
  youPhrase: [250, 900] as const,
  band: [30, 120] as const,
};

/** RMS of samples → loudness 0..1, from -50 dBFS (0) to -12 dBFS (1). */
export function level(rms: number) {
  if (!(rms > 0)) return 0;
  const db = 20 * Math.log10(rms);
  return Math.min(1, Math.max(0, (db + 50) / 38));
}
export function rms(samples: ArrayLike<number>) {
  let s = 0;
  for (let i = 0; i < samples.length; i++) s += samples[i] * samples[i];
  return samples.length ? Math.sqrt(s / samples.length) : 0;
}

/** Five bands of a voice, in Hz: body, low voice, vowels, consonants, air. */
export const BAND_HZ = [80, 300, 800, 2000, 4000, 8000];

/** Which FFT bins fall in each band, for a given sample rate and FFT size. */
export function bandEdges(sampleRate: number, fftSize: number, hz = BAND_HZ): [number, number][] {
  const binHz = sampleRate / fftSize;
  const last = fftSize / 2 - 1;
  const edges: [number, number][] = [];
  for (let b = 0; b < hz.length - 1; b++) {
    const lo = Math.min(last, Math.max(1, Math.round(hz[b] / binHz)));
    const hi = Math.min(last, Math.max(lo, Math.round(hz[b + 1] / binHz) - 1));
    edges.push([lo, hi]);
  }
  return edges;
}

/**
 * Band energies 0..1 from byte frequency data (getByteFrequencyData), each normalised by its own slowly
 * falling peak so a quiet voice still moves the shape. `peaks` is kept between calls by the caller.
 */
export function bands(bytes: ArrayLike<number>, edges: [number, number][], out: Float32Array, peaks: Float32Array, dt: number) {
  const decay = Math.exp(-dt / 4); // the peak forgets over about 4 s
  for (let b = 0; b < edges.length; b++) {
    const [lo, hi] = edges[b];
    let sum = 0;
    for (let i = lo; i <= hi; i++) sum += bytes[i] || 0;
    const mean = sum / Math.max(1, hi - lo + 1) / 255;
    peaks[b] = Math.max(0.25, mean, peaks[b] * decay);
    out[b] = Math.min(1, mean / peaks[b]);
  }
  return out;
}

// ---- idle life -------------------------------------------------------------------------------------------

/** A small deterministic random number generator, so a call's idle life is the same if replayed. */
export function rng(seed: number) {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return (s >>> 0) / 4294967296;
  };
}

/** Smooth value noise in -1..1: never periodic, used for drift. */
export function noise1(t: number, seed = 1) {
  const i = Math.floor(t);
  const f = t - i;
  const h = (n: number) => {
    let x = Math.imul(n ^ Math.imul(seed, 0x9e3779b1), 0x85ebca6b);
    x ^= x >>> 13;
    x = Math.imul(x, 0xc2b2ae35);
    x ^= x >>> 16;
    return ((x >>> 0) / 4294967296) * 2 - 1;
  };
  const u = f * f * (3 - 2 * f);
  return h(i) * (1 - u) + h(i + 1) * u;
}

/**
 * Breathing: each breath is 4.4–5.6 s of in-and-out (40% in, 60% out, eased), 80–100% as deep as the
 * fullest, then a rest of 0–0.8 s at the bottom, all chosen afresh for every breath, so no two
 * breaths are alike and the whole never settles into a beat. Returns -1 (out) .. 1 (in).
 */
export interface Breath {
  value: number;
  step(dt: number): number;
}
export function breath(seed = 1): Breath {
  const r = rng(seed);
  let len = 0;
  let rest = 0;
  let depth = 1;
  const next = () => {
    len = 4.4 + r() * 1.2;
    rest = r() * 0.8;
    depth = 0.8 + r() * 0.2;
  };
  next();
  let t = r() * (len + rest);
  const b: Breath = {
    value: 0,
    step(dt) {
      t += dt;
      while (t >= len + rest) {
        t -= len + rest;
        next();
      }
      if (t >= len) {
        b.value = -depth;
        return b.value;
      }
      const p = t / len;
      const s = p < 0.4 ? Math.sin((p / 0.4) * (Math.PI / 2)) : Math.cos(((p - 0.4) / 0.6) * (Math.PI / 2));
      b.value = (s * 2 - 1) * depth;
      return b.value;
    },
  };
  return b;
}

/** Seconds until the next blink: 2.2–7 s, about 4.2 on average, sometimes twice in a row. */
export function blinkGap(r: () => number, listening = false) {
  if (r() < 0.12) return 0.28; // a double blink
  // A gamma-like spread: mostly 3–5 s, now and then long.
  const g = -Math.log(Math.max(1e-6, r() * r())) * 1.05;
  const gap = Math.min(7, Math.max(2.2, 1.8 + g));
  return listening ? gap / 0.6 : gap; // listening closely: fewer blinks
}

// ---- poses -------------------------------------------------------------------------------------------------

/** What the presence is doing, which is not quite the call's own status. */
export type Pose = 'connecting' | 'listening' | 'hearing' | 'thinking' | 'speaking' | 'muted' | 'paused';

export function poseOf(s: { status: string; muted: boolean; pending?: boolean; paused?: boolean }, gateOpen: boolean): Pose {
  if (s.paused) return 'paused';
  if (s.status === 'connecting') return 'connecting';
  if (s.status === 'speaking') return 'speaking';
  if (s.muted) return 'muted';
  if (s.status === 'thinking' && s.pending !== false) return 'thinking';
  if (gateOpen) return 'hearing';
  if (s.status === 'thinking') return 'thinking';
  return 'listening';
}

/**
 * The microphone's own speech gate, so the presence leans in before the far end has decided anything:
 * opens 60 ms after the level rises 0.08 above the room, closes 350 ms after it falls back.
 */
export interface Gate {
  open: boolean;
  floor: number;
  step(lvl: number, dt: number): boolean;
}
export function gate(): Gate {
  let above = 0;
  let below = 0;
  const g: Gate = {
    open: false,
    floor: 0.1,
    step(lvl, dt) {
      // The room level: follows quiet quickly, loud slowly (2 s).
      const tau = lvl < g.floor ? 0.3 : 2;
      g.floor += (lvl - g.floor) * (1 - Math.exp(-dt / tau));
      if (lvl > g.floor + 0.08) {
        above += dt;
        below = 0;
        if (above >= 0.06) g.open = true;
      } else {
        below += dt;
        above = 0;
        if (below >= 0.35) g.open = false;
      }
      return g.open;
    },
  };
  return g;
}
