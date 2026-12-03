// The signal every presence look draws from, once per frame: how loud each side is (fast and by the
// phrase), five frequency bands of whoever has the floor, the moments a turn changes, and the idle
// life (breath, drift). Computed once here so the looks are only skins: the leaning in, the breath
// before speaking and the yielding on a barge-in are the same whichever look is chosen.
import { FOLLOW, SPRINGS, bandEdges, bands, breath, follower, gate, level, noise1, poseOf, rms, spring, type Pose } from './dsp.ts';

export interface Signal {
  /** Seconds since the presence appeared, and since the last frame. */
  t: number;
  dt: number;
  pose: Pose;
  prev: Pose;
  /** Seconds in this pose. */
  since: number;
  /** The person's voice: fast and by the phrase, 0..1. */
  in: number;
  inSlow: number;
  /** Sullam's voice. */
  out: number;
  outSlow: number;
  /** Five bands (body, low voice, vowels, consonants, air) of whoever has the floor, 0..1. */
  bands: Float32Array;
  /** 1 on a syllable of Sullam's, gone in 80 ms. */
  onset: number;
  /** 1 when the person's phrase ends, gone in 400 ms: a cue to nod. */
  phraseEnd: number;
  breath: number;
  drift: [number, number];
  /** Overall liveliness (0.25 muted .. 1 speaking), a spring. */
  energy: number;
  /** Whose turn: -1 the person .. +1 Sullam, a spring. */
  floor: number;
  /** Scale and lift the turn-taking gestures add (lean in, inhale, yield), springs. */
  lean: number;
  lift: number;
  working: boolean;
  needsYou: boolean;
  seed: number;
}

/** One frame's raw readings, from a live call or a recording. */
export interface Reading {
  status: string;
  muted: boolean;
  pending?: boolean;
  paused?: boolean;
  waiting?: string | null;
  working?: boolean;
  /** RMS of the person's and of Sullam's voice for this frame. */
  micRms: number;
  outRms: number;
  /** Byte spectra (getByteFrequencyData) and their sample rate / FFT size, when there are any. */
  micBytes?: Uint8Array | null;
  outBytes?: Uint8Array | null;
  micRate?: number;
  outRate?: number;
  fft?: number;
}
export interface Source {
  read(dt: number): Reading;
  dispose?(): void;
}

export function createSignal(source: Source, seed = (Math.random() * 1e9) | 0) {
  const youFast = follower(...FOLLOW.you);
  const youSlow = follower(...FOLLOW.youPhrase);
  const outFast = follower(...FOLLOW.sullam);
  const outSlow = follower(...FOLLOW.sullamPhrase);
  const bandF = Array.from({ length: 5 }, () => follower(...FOLLOW.band));
  const raw = new Float32Array(5);
  const peaksIn = new Float32Array(5);
  const peaksOut = new Float32Array(5);
  const g = gate();
  const br = breath(seed);
  const energy = spring(...SPRINGS.pose, 0.6);
  const floor = spring(...SPRINGS.floor, -0.3);
  const lean = spring(...SPRINGS.gesture, 0);
  const lift = spring(...SPRINGS.gesture, 0);
  let edgesFor = '';
  let edges: [number, number][] = [];
  let pose: Pose = 'connecting';
  let prev: Pose = 'connecting';
  let since = 0;
  let t = 0;
  let onset = 0;
  let phraseEnd = 0;
  let lastOut = 0;
  let wasOpen = false;
  let inhaleUntil = 0;
  let yieldUntil = 0;

  const s: Signal = {
    t: 0, dt: 0, pose, prev, since: 0, in: 0, inSlow: 0, out: 0, outSlow: 0, bands: new Float32Array(5),
    onset: 0, phraseEnd: 0, breath: 0, drift: [0, 0], energy: 0.6, floor: -0.3, lean: 0, lift: 0, working: false, needsYou: false, seed,
  };

  return {
    signal: s,
    frame(dt: number): Signal {
      dt = Math.min(Math.max(dt, 0), 0.1);
      t += dt;
      const r = source.read(dt);
      const micLvl = r.muted || r.paused ? 0 : level(r.micRms);
      const outLvl = level(r.outRms);
      const open = g.step(micLvl, dt);
      youFast.step(micLvl, dt);
      youSlow.step(micLvl, dt);
      // The person cut in: Sullam's voice falls away fast (60 ms) and the presence yields.
      const cut = open && !wasOpen && s.pose === 'speaking';
      outFast.release = cut ? 60 : FOLLOW.sullam[1];
      outFast.step(outLvl, dt);
      outSlow.step(outLvl, dt);
      // A syllable: the voice jumps well above its own recent level.
      if (outLvl > lastOut + 0.18 && outLvl > 0.35) onset = 1;
      lastOut = outLvl;
      onset = Math.max(0, onset - dt / 0.08);
      if (wasOpen && !open) {
        phraseEnd = 1;
        inhaleUntil = t + 0.35;
      }
      phraseEnd = Math.max(0, phraseEnd - dt / 0.4);
      if (cut) yieldUntil = t + 0.09;
      wasOpen = open;

      const next = poseOf({ status: r.status, muted: r.muted, pending: r.pending, paused: r.paused }, open);
      if (next !== pose) {
        prev = pose;
        pose = next;
        since = 0;
      } else since += dt;

      // Bands of whoever has the floor.
      const speaking = pose === 'speaking';
      const bytes = speaking ? r.outBytes : r.micBytes;
      const rate = (speaking ? r.outRate : r.micRate) || 48000;
      if (bytes && r.fft) {
        const key = `${rate}/${r.fft}`;
        if (key !== edgesFor) {
          edges = bandEdges(rate, r.fft);
          edgesFor = key;
        }
        bands(bytes, edges, raw, speaking ? peaksOut : peaksIn, dt);
      } else {
        // No spectrum (the page's own speech voice): a soft spread from the level alone.
        const lv = speaking ? outLvl : micLvl;
        for (let b = 0; b < 5; b++) raw[b] = lv * [0.7, 1, 0.85, 0.6, 0.35][b];
      }
      for (let b = 0; b < 5; b++) s.bands[b] = bandF[b].step(raw[b], dt);

      // Liveliness and whose turn it is.
      energy.target = pose === 'muted' || pose === 'paused' ? 0.25 : pose === 'speaking' ? 1 : pose === 'connecting' ? 0.5 : pose === 'thinking' ? 0.75 : 0.65;
      floor.target = pose === 'speaking' ? 1 : pose === 'hearing' ? -1 : pose === 'thinking' ? 0.3 : -0.3;
      // Lean in while the person talks; inhale when they stop (the cue that says "I heard the end");
      // yield for a moment when they cut in.
      const inhale = t < inhaleUntil || (pose === 'thinking' && s.prev !== 'speaking' && since < 1.2);
      lean.target = t < yieldUntil ? -1.3 : pose === 'hearing' ? 1 : inhale ? 1.15 : 0;
      lift.target = inhale ? 1 : pose === 'hearing' ? -0.5 : 0;

      s.t = t;
      s.dt = dt;
      s.pose = pose;
      s.prev = prev;
      s.since = since;
      s.in = youFast.value;
      s.inSlow = youSlow.value;
      s.out = outFast.value;
      s.outSlow = outSlow.value;
      s.onset = onset;
      s.phraseEnd = phraseEnd;
      s.breath = br.step(dt);
      s.drift = [noise1(t * 0.07, seed) * 0.6 + noise1(t * 0.19, seed + 7) * 0.4, noise1(t * 0.07, seed + 13) * 0.6 + noise1(t * 0.19, seed + 29) * 0.4];
      s.energy = energy.step(dt);
      s.floor = floor.step(dt);
      s.lean = lean.step(dt);
      s.lift = lift.step(dt);
      s.working = !!r.working;
      s.needsYou = !!r.waiting;
      return s;
    },
    dispose() {
      source.dispose?.();
    },
  };
}

// ---- sources -------------------------------------------------------------------------------------------------

/** The call in progress: its state and the two analysers (signal.ts reads them, nothing is copied). */
export function liveSource(get: () => { status: string; muted: boolean; pending?: boolean; paused?: boolean; waiting?: string | null; jobId?: string | null }, analysers: () => { mic: { node: AnalyserNode; rate: number } | null; out: { node: AnalyserNode; rate: number; latency: number } | null }): Source {
  let time = new Float32Array(1024);
  let micBytes: Uint8Array = new Uint8Array(512);
  let outBytes: Uint8Array = new Uint8Array(512);
  // Bluetooth plays late: Sullam's voice is shown when it is heard, not when it is made.
  const ring: { at: number; rms: number; bytes: Uint8Array }[] = [];
  let clock = 0;
  const read = (node: AnalyserNode, bytes: Uint8Array) => {
    if (time.length !== node.fftSize) time = new Float32Array(node.fftSize);
    node.getFloatTimeDomainData(time);
    node.getByteFrequencyData(bytes as Uint8Array<ArrayBuffer>);
    return rms(time);
  };
  return {
    read(dt) {
      clock += dt;
      const st = get();
      const a = analysers();
      let micRms = 0;
      let outRms = 0;
      if (a.mic) {
        if (micBytes.length !== a.mic.node.frequencyBinCount) micBytes = new Uint8Array(a.mic.node.frequencyBinCount);
        micRms = read(a.mic.node, micBytes);
      }
      let shownOut: Uint8Array = outBytes;
      if (a.out) {
        if (outBytes.length !== a.out.node.frequencyBinCount) outBytes = new Uint8Array(a.out.node.frequencyBinCount);
        outRms = read(a.out.node, outBytes);
        const lag = Math.max(0, a.out.latency - 0.06);
        if (lag > 0.01) {
          ring.push({ at: clock, rms: outRms, bytes: outBytes.slice() });
          while (ring.length > 2 && ring[1].at <= clock - lag) ring.shift();
          if (ring[0].at <= clock - lag) {
            outRms = ring[0].rms;
            shownOut = ring[0].bytes;
          } else outRms = 0;
        }
      }
      return {
        status: st.status,
        muted: st.muted,
        pending: st.pending,
        paused: st.paused,
        waiting: st.waiting,
        working: !!st.jobId,
        micRms,
        outRms,
        micBytes: a.mic ? micBytes : null,
        outBytes: a.out ? shownOut : null,
        micRate: a.mic?.rate,
        outRate: a.out?.rate,
        fft: (a.out?.node || a.mic?.node)?.fftSize,
      };
    },
  };
}

/**
 * A recorded exchange for previews (Settings, the look picker): real speech's envelope and bands at 60
 * frames a second, so a look is judged against real prosody without opening the microphone.
 * frames: [level, b0..b4] per frame, each 0..255; who: per-frame code (see DEMO_POSES).
 */
const DEMO_POSES = ['listening', 'hearing', 'thinking', 'speaking'] as const;
export function demoSource(demo: { fps: number; frames: Uint8Array; who: Uint8Array }): Source {
  let i = 0;
  let acc = 0;
  const bytes = new Uint8Array(512);
  return {
    read(dt) {
      acc += dt * demo.fps;
      while (acc >= 1) {
        acc -= 1;
        i = (i + 1) % demo.who.length;
      }
      const who = DEMO_POSES[demo.who[i]] || 'listening';
      const f = demo.frames.subarray(i * 6, i * 6 + 6);
      const lvl = f[0] / 255;
      // Back from 0..1 loudness to an RMS the follower maps the same way (-50..-12 dBFS).
      const r = lvl > 0 ? 10 ** ((lvl * 38 - 50) / 20) : 0;
      // A fake spectrum whose five bands come out as recorded.
      bytes.fill(0);
      const edges = bandEdges(48000, 1024);
      edges.forEach(([lo, hi], b) => bytes.fill(f[1 + b], lo, hi + 1));
      const speaking = who === 'speaking';
      return {
        status: speaking ? 'speaking' : who === 'thinking' ? 'thinking' : 'listening',
        muted: false,
        pending: who === 'thinking',
        micRms: speaking ? 0 : r,
        outRms: speaking ? r : 0,
        micBytes: speaking ? null : bytes,
        outBytes: speaking ? bytes : null,
        micRate: 48000,
        outRate: 48000,
        fft: 1024,
      };
    },
  };
}
