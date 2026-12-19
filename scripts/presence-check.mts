// The motion maths behind Sullam's presence in a call (web/voice/dsp.ts): followers rise and fall in the
// times they promise, springs settle without the overshoot that looks nervous, frequency bands land
// where a voice puts them, the idle breath never repeats, blinks keep a natural rhythm, and every call
// state maps to the right pose. Also what a call sounds and feels like from moment to moment (cues.ts) and
// which words the captions keep above the live ones (captions.ts). No page and no audio device needed.
// Usage: node --import tsx scripts/presence-check.mts
import { BAND_HZ, FOLLOW, SPRINGS, bandEdges, bands, blinkGap, breath, follower, gate, level, noise1, poseOf, rng, spring } from '../web/voice/dsp.ts';
import { captionSource, earlierLine } from '../web/voice/captions.ts';
import { CUE_TAP, cuesFor, type Cue } from '../web/voice/cues.ts';

let failed = 0;
const check = (name: string, ok: boolean, detail?: unknown) => {
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail === undefined ? '' : `  ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`}`);
};
const near = (a: number, b: number, tol: number) => Math.abs(a - b) <= tol;

// ---- followers: 63% of a step after one time constant, at any frame rate -----------------------------------
for (const fps of [30, 60, 120]) {
  const dt = 1 / fps;
  const [att, rel] = FOLLOW.sullam;
  const up = follower(att, rel);
  for (let t = 0; t < att / 1000 - 1e-9; t += dt) up.step(1, Math.min(dt, att / 1000 - t));
  const down = follower(att, rel, 1);
  for (let t = 0; t < rel / 1000 - 1e-9; t += dt) down.step(0, Math.min(dt, rel / 1000 - t));
  check(`follower at ${fps} fps: 63% up in ${att} ms, down to 37% in ${rel} ms`, near(up.value, 0.632, 0.02) && near(down.value, 0.368, 0.02), { up: +up.value.toFixed(3), down: +down.value.toFixed(3) });
}
{
  const f = follower(20, 130, 1);
  f.release = 60; // barge-in: Sullam's voice falls away faster
  f.step(0, 0.06);
  check('follower: a barge-in release falls faster', f.value < 0.4, +f.value.toFixed(3));
}

// ---- springs ---------------------------------------------------------------------------------------------------
function settle(k: number, c: number, fps: number) {
  const s = spring(k, c);
  s.target = 1;
  let peak = 0;
  let t90 = Infinity;
  let settled = Infinity;
  for (let t = 0; t < 3; t += 1 / fps) {
    const x = s.step(1 / fps);
    peak = Math.max(peak, x);
    if (x >= 0.9 && t90 === Infinity) t90 = t + 1 / fps;
    if (Math.abs(x - 1) > 0.02) settled = Infinity;
    else if (settled === Infinity) settled = t + 1 / fps;
  }
  return { overshoot: peak - 1, t90, settled };
}
{
  const a = settle(...SPRINGS.pose, 60);
  const b = settle(...SPRINGS.pose, 30);
  check('pose spring: no overshoot, 90% in about 180 ms', a.overshoot <= 0.001 && a.t90 <= 0.2, a);
  check('pose spring: the same at 30 fps as at 60', near(a.t90, b.t90, 1 / 30 + 1e-6) && b.overshoot <= 0.001, b);
  const g = settle(...SPRINGS.gesture, 60);
  check('gesture spring: a little overshoot (alive), never more than 2%', g.overshoot > 0 && g.overshoot <= 0.02, g);
  const f = settle(...SPRINGS.floor, 60);
  check('turn-taking spring: settles within 500 ms (design rule), no overshoot', f.settled <= 0.5 + 1e-6 && f.overshoot <= 0.001, f);
  const m = settle(...SPRINGS.mouth, 120);
  check('mouth spring: rises within about 60 ms', m.t90 <= 0.07, m);
}

// ---- frequency bands --------------------------------------------------------------------------------------------
for (const rate of [16000, 24000, 44100, 48000]) {
  const e = bandEdges(rate, 1024);
  const ok = e.length === BAND_HZ.length - 1 && e.every(([lo, hi], i) => lo >= 1 && hi >= lo && hi < 512 && (i === 0 || lo > e[i - 1][1] - 1));
  check(`band edges at ${rate} Hz are ordered and inside the spectrum`, ok, e);
}
{
  // A 440 Hz tone and a 3 kHz tone, as a 1024-point spectrum at 48 kHz.
  const rate = 48000;
  const e = bandEdges(rate, 1024);
  const spec = (hz: number) => {
    const bytes = new Uint8Array(512);
    const bin = Math.round(hz / (rate / 1024));
    for (let i = bin - 1; i <= bin + 1; i++) bytes[i] = 230;
    return bytes;
  };
  const out = new Float32Array(5);
  const peaks = new Float32Array(5);
  bands(spec(440), e, out, peaks, 1 / 60);
  check('a 440 Hz tone lands in the low-voice band', out[1] === Math.max(...out) && out[1] > 0.1, Array.from(out, (v) => +v.toFixed(2)));
  bands(spec(3000), e, out, peaks.fill(0), 1 / 60);
  check('a 3 kHz tone lands in the consonant band', out[3] === Math.max(...out) && out[3] > 0.1, Array.from(out, (v) => +v.toFixed(2)));
}
check('loudness: silence 0, -12 dBFS and louder 1, -31 dBFS about half', level(0) === 0 && level(0.3) === 1 && near(level(10 ** (-31 / 20)), 0.5, 0.01));

// ---- idle life ---------------------------------------------------------------------------------------------------
{
  const b = breath(7);
  const xs: number[] = [];
  for (let i = 0; i < 60 * 120; i++) xs.push(b.step(1 / 60)); // two minutes
  check('breath stays within -1..1', Math.min(...xs) >= -1.0001 && Math.max(...xs) <= 1.0001);
  // No lag from 2 s to 10 s lines the breath up with itself closely: it is never periodic.
  const mean = xs.reduce((a, v) => a + v, 0) / xs.length;
  const d = xs.map((v) => v - mean);
  const var0 = d.reduce((a, v) => a + v * v, 0);
  let best = -1;
  let at = 0;
  for (let lag = 120; lag <= 600; lag++) {
    let s = 0;
    for (let i = 0; i + lag < d.length; i++) s += d[i] * d[i + lag];
    const r = s / var0;
    if (r > best) {
      best = r;
      at = lag;
    }
  }
  check('breath never repeats exactly (best self-match between 2 and 10 s below 0.9)', best < 0.9, { best: +best.toFixed(3), atSeconds: +(at / 60).toFixed(2) });
}
{
  const r = rng(42);
  const gaps = Array.from({ length: 10000 }, () => blinkGap(r));
  const singles = gaps.filter((g) => g > 1);
  const mean = singles.reduce((a, v) => a + v, 0) / singles.length;
  const doubles = gaps.filter((g) => g < 1).length / gaps.length;
  check('blinks: every gap between 2.2 and 7 s, about 4.2 on average', Math.min(...singles) >= 2.2 && Math.max(...singles) <= 7 && near(mean, 4.2, 0.6), { mean: +mean.toFixed(2) });
  check('blinks: about one in eight is a double', near(doubles, 0.12, 0.02), +doubles.toFixed(3));
}
{
  const xs = Array.from({ length: 2000 }, (_, i) => noise1(i * 0.07, 3));
  check('drift noise stays within -1..1 and is smooth', xs.every((v) => v >= -1 && v <= 1) && xs.every((v, i) => i === 0 || Math.abs(v - xs[i - 1]) < 0.2));
}
{
  const g = gate();
  let opened = -1;
  for (let i = 0; i < 120; i++) g.step(0.05, 1 / 60); // a quiet room, 2 s
  for (let i = 0; i < 30; i++) if (g.step(0.45, 1 / 60) && opened < 0) opened = (i + 1) / 60;
  let closed = -1;
  for (let i = 0; i < 60; i++) if (!g.step(0.05, 1 / 60) && closed < 0) closed = (i + 1) / 60;
  check('speech gate: opens about 60 ms into speech, closes about 350 ms after', near(opened, 0.067, 0.02) && near(closed, 0.35, 0.02), { opened, closed });
}

// ---- poses --------------------------------------------------------------------------------------------------------
const P = (status: string, extra: Record<string, unknown> = {}, gateOpen = false) => poseOf({ status, muted: false, ...extra } as any, gateOpen);
const cases: [string, string][] = [
  [P('connecting'), 'connecting'],
  [P('speaking'), 'speaking'],
  [P('speaking', { muted: true }), 'speaking'],
  [P('listening', { muted: true }), 'muted'],
  [P('listening'), 'listening'],
  [P('listening', {}, true), 'hearing'],
  [P('thinking', { pending: true }), 'thinking'],
  [P('thinking', { pending: false }, true), 'hearing'],
  [P('thinking', { pending: false }), 'thinking'],
  [P('speaking', { paused: true }), 'paused'],
];
check('every call state maps to its pose', cases.every(([a, b]) => a === b), cases.filter(([a, b]) => a !== b));

// ---- cues: one sound (and one tap in the iPhone app) per moment, never twice, none while idle -----------------
{
  type M = Parameters<typeof cuesFor>[0];
  const m = (status: M['status'], more: Partial<M> = {}): M => ({ status, heard: '', waiting: null, muted: false, ...more });
  const cues: [string, Cue[], Cue[]][] = [
    ['the line comes up', cuesFor(m('connecting'), m('listening')), ['ready']],
    ['starting a call (from idle)', cuesFor(m('idle'), m('connecting')), []],
    ['ending a call (to idle) is cued where the sound is let go', cuesFor(m('speaking', { muted: true }), m('idle')), []],
    ['the first words heard', cuesFor(m('listening'), m('listening', { heard: 'Move the' })), ['heard']],
    ['more words of the same turn', cuesFor(m('listening', { heard: 'Move the' }), m('listening', { heard: 'Move the review' })), []],
    ['heard and thinking at once (the voice on the Mac)', cuesFor(m('listening'), m('thinking', { heard: 'Move the review' })), ['heard']],
    ['Sullam starts speaking: its voice is the cue', cuesFor(m('thinking', { heard: 'x' }), m('speaking', { heard: 'x' })), []],
    ['work needs you', cuesFor(m('speaking'), m('speaking', { waiting: 'approval' })), ['notice']],
    ['still waiting is not cued again', cuesFor(m('listening', { waiting: 'approval' }), m('listening', { waiting: 'approval' })), []],
    ['muted, then unmuted', [...cuesFor(m('listening'), m('listening', { muted: true })), ...cuesFor(m('listening', { muted: true }), m('listening'))], ['mute', 'unmute']],
  ];
  for (const [name, got, want] of cues) check(`cue: ${name}`, got.join() === want.join(), { got, want });
  check('cue taps: needs you is firmer, a failed call warns, the rest are light', CUE_TAP.notice === 'success' && CUE_TAP.problem === 'warning' && (['connecting', 'ready', 'heard', 'mute', 'unmute', 'end'] as Cue[]).every((k) => CUE_TAP[k] === 'light'));
}

// ---- captions: the line above the live words is the other side's --------------------------------------------
{
  const words = { you: 'Move the finance review to Thursday.', sullam: 'Done. Shall I tell the team?' };
  const youFirst = { ...words, youN: 1, sullamN: 2 };
  const sullamFirst = { ...words, youN: 2, sullamN: 1 };
  const lines: [string, ReturnType<typeof earlierLine>, string | null][] = [
    ['while Sullam speaks, your words are above', earlierLine('sullam', youFirst), 'you'],
    ['while you speak, Sullam\'s last words are above', earlierLine('you', sullamFirst), 'sullam'],
    ['nothing said after the live words is put above them ("On it." over your question)', earlierLine('you', youFirst), null],
    ['between turns, after you spoke: your words', earlierLine('state', sullamFirst), 'you'],
    ['between turns, after Sullam spoke: its words', earlierLine('state', youFirst), 'sullam'],
    ['the first turn: nothing above yet', earlierLine('you', { you: 'Hello', sullam: '', youN: 1, sullamN: 0 }), null],
  ];
  for (const [name, got, want] of lines) check(`captions: ${name}`, (got?.who ?? null) === want, got);
  const w = { said: 'On it.', heard: 'What is in my budget file?' };
  const sources: [string, string, string][] = [
    ['Sullam speaking: its words', captionSource('speaking', w, youFirst, false, 'heard'), 'said'],
    ['a moment of listening after Sullam spoke keeps its words', captionSource('listening', { ...w, said: '' }, youFirst, false, 'said'), 'said'],
    ['a moment of listening while it works keeps your words', captionSource('listening', w, youFirst, false, 'heard'), 'heard'],
    ['listening that holds after Sullam spoke: "Listening", its words above', captionSource('listening', w, youFirst, true, 'said'), 'state'],
    ['you speaking: your words', captionSource('listening', w, sullamFirst, true, 'state'), 'heard'],
    ['while Sullam works on your words they stay', captionSource('thinking', w, youFirst, true, 'said'), 'heard'],
  ];
  for (const [name, got, want] of sources) check(`captions: ${name}`, got === want, got);
}

console.log(failed ? `\n${failed} check(s) failed` : '\nAll presence checks passed');
process.exit(failed ? 1 : 0);
