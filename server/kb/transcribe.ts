// Speech to text for recordings (audio and video files).
//
// Engines (Settings → Reading files):
//   builtin  Whisper (Transformers.js, ONNX) on this server, from the models folder. Needs ffmpeg to
//            turn any recording into 16 kHz mono audio. Never downloads anything.
//   model    A model with the "Speech to text" purpose, chosen by the router for the recording's data
//            class: vLLM or Speaches serving Whisper or Qwen3-ASR in the building, Azure, OpenAI ...
//            If no compliant model is set up, the recording is transcribed on this server instead
//            (when it can be) and the transcript says so. It never falls back to a model that may not
//            hear this data class.
//
// One recording is transcribed at a time, in ten-minute windows, so memory stays flat however long
// the file is. Whisper runs in a helper process (modelHost.ts) that stops after two idle minutes,
// so the server stays responsive while it works and its memory goes back to the system after.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import type { DataClass } from '../config.ts';
import { RouteError, route } from '../providers/router.ts';
import { getAdapter } from '../providers/store.ts';
import type { AudioIn } from '../providers/types.ts';
import { ModelHost } from './modelHost.ts';
import { detectSpeechModel, ffmpeg, readingSettings } from './reading.ts';

export interface Segment {
  start: number; // seconds from the start of the recording
  end: number;
  text: string;
}

export interface SpeechResult {
  text: string;
  segments: Segment[];
  language: string | null; // ISO 639-1, as detected or reported
  duration: number | null; // seconds of audio read
  engine: string; // shown to people: "Whisper small (this server)" or the model's name
  via: 'builtin' | 'model';
  note?: string; // why another engine than the chosen one transcribed it
  truncated?: boolean; // the recording is longer than the limit; the rest was not transcribed
  ms: number;
}

export interface SpeechCtx {
  dataClass?: DataClass;
  userId?: string | null;
}

export interface MediaIn {
  buf: Buffer;
  name: string; // file name with extension
  file?: string; // the stored original, when there is one (saves a temporary copy)
}

export class SpeechError extends Error {}

const RATE = 16_000;
const WINDOW_S = 600; // ten minutes: 19 MB as 16-bit WAV, under the 25 MB most speech APIs accept
const FFMPEG_MS = 120_000;
const IDLE_MS = 120_000;
const DIRECT_MAX = 25 * 1024 * 1024;
const DIRECT_EXT = new Set(['.mp3', '.mp4', '.m4a', '.wav', '.webm', '.mpeg', '.mpga', '.ogg', '.flac']);
// Languages Whisper is asked to choose between when it detects the language itself.
const DETECT = ['ar', 'en', 'fr', 'ur', 'hi', 'fa', 'ml', 'ta', 'bn', 'tl', 'ru', 'tr', 'es', 'de', 'zh'];
// Phrases Whisper is known to invent over silence or music. Removed when a whole segment is one of them.
const HALLUCINATIONS = [
  /^(thank you|thanks for watching|please subscribe|you)[.!]?$/i,
  /^ترجمة نانسي قنقر$/,
  /^اشتركوا في القناة$/,
  /^(شكرا|شكراً) (لكم|للمشاهدة)[.!]?$/,
  // Sound tags with no words: "(beeping)", "[BLANK_AUDIO]", "[Music] [Applause]", "*sigh*", "♪♪".
  /^(?:[[(（*♪][^\])）*♪]{0,40}[\])）*♪][\s.,]*)+$/u,
  /^[♪\s.]+$/u,
];

// ---- decoding ----------------------------------------------------------------------------------

/** One window of the recording as 16 kHz mono float samples. An empty array means past the end. */
function decodeWindow(file: string, start: number, seconds: number): Promise<Float32Array> {
  const bin = ffmpeg();
  if (!bin) {
    // Plain WAV needs no converter. The page turns voice notes and audio files into WAV when ffmpeg is missing.
    try {
      const w = readWav(file, start, seconds);
      if (w) return Promise.resolve(w);
    } catch (e) {
      return Promise.reject(new SpeechError(`This recording could not be read (${(e as Error).message}).`));
    }
    return Promise.reject(new SpeechError('ffmpeg is not installed on this server, so this recording cannot be converted. A voice note recorded in Sullam, or a .wav file, works without it.'));
  }
  return new Promise((resolve, reject) => {
    // Arguments are passed as a list, never through a shell. -vn/-sn/-dn drop video, subtitles, data.
    const p = spawn(bin, ['-nostdin', '-hide_banner', '-loglevel', 'error', '-ss', String(start), '-t', String(seconds), '-i', file, '-vn', '-sn', '-dn', '-ac', '1', '-ar', String(RATE), '-f', 'f32le', 'pipe:1'], { stdio: ['ignore', 'pipe', 'pipe'] });
    const max = (seconds + 1) * RATE * 4;
    const parts: Buffer[] = [];
    let size = 0;
    let err = '';
    const timer = setTimeout(() => p.kill('SIGKILL'), FFMPEG_MS);
    p.stdout.on('data', (b: Buffer) => {
      if (size + b.length > max) b = b.subarray(0, Math.max(0, max - size));
      size += b.length;
      if (b.length) parts.push(b);
    });
    p.stderr.on('data', (b: Buffer) => (err = (err + b.toString()).slice(-2000)));
    p.on('error', (e) => {
      clearTimeout(timer);
      reject(new SpeechError(`The recording could not be converted: ${e.message}`));
    });
    p.on('close', (code, signal) => {
      clearTimeout(timer);
      if (signal === 'SIGKILL') return reject(new SpeechError(`Converting the recording took longer than ${FFMPEG_MS / 1000} s, so it was stopped.`));
      if (code !== 0 && !size) return reject(new SpeechError(start ? `The recording could not be read past ${fmt(start)}.` : `This recording could not be read${err ? ` (${err.split('\n')[0].slice(0, 160)})` : ''}.`));
      // f32le straight into a Float32Array: one copy, no per-sample loop (every supported CPU is little-endian).
      const all = Buffer.concat(parts, size);
      const out = new Float32Array(Math.floor(all.length / 4));
      new Uint8Array(out.buffer).set(all.subarray(0, out.length * 4));
      resolve(out);
    });
  });
}

/**
 * One window of an uncompressed WAV file as 16 kHz mono samples, read without ffmpeg. Returns null
 * when the file is not WAV. 16-bit and 24-bit integer and 32-bit float sound, any channel count and rate.
 */
export function readWav(file: string, start: number, seconds: number): Float32Array | null {
  const fd = fs.openSync(file, 'r');
  try {
    const head = Buffer.alloc(12);
    if (fs.readSync(fd, head, 0, 12, 0) < 12 || head.toString('ascii', 0, 4) !== 'RIFF' || head.toString('ascii', 8, 12) !== 'WAVE') return null;
    const size = fs.fstatSync(fd).size;
    let fmt: { format: number; channels: number; rate: number; bits: number } | null = null;
    let data: { at: number; len: number } | null = null;
    const h = Buffer.alloc(8);
    for (let at = 12; at + 8 <= size && !(fmt && data); ) {
      if (fs.readSync(fd, h, 0, 8, at) < 8) break;
      const id = h.toString('ascii', 0, 4);
      const len = h.readUInt32LE(4);
      if (id === 'fmt ') {
        const f = Buffer.alloc(Math.min(len, 40));
        fs.readSync(fd, f, 0, f.length, at + 8);
        let format = f.readUInt16LE(0);
        // "Extensible" files keep the real format in the sub-format field.
        if (format === 0xfffe && f.length >= 26) format = f.readUInt16LE(24);
        fmt = { format, channels: f.readUInt16LE(2), rate: f.readUInt32LE(4), bits: f.readUInt16LE(14) };
      } else if (id === 'data') data = { at: at + 8, len: Math.min(len, size - at - 8) };
      at += 8 + len + (len & 1);
    }
    if (!fmt || !data) throw new Error('the WAV file has no sound in it');
    const bytes = fmt.bits / 8;
    const ok = (fmt.format === 1 && (bytes === 2 || bytes === 3)) || (fmt.format === 3 && bytes === 4);
    if (!ok || !fmt.channels || !fmt.rate) throw new Error('this kind of WAV file is compressed');
    const frame = bytes * fmt.channels;
    const first = Math.floor(start * fmt.rate);
    const count = Math.max(0, Math.min(Math.floor(seconds * fmt.rate), Math.floor(data.len / frame) - first));
    if (!count) return new Float32Array();
    const raw = Buffer.alloc(count * frame);
    fs.readSync(fd, raw, 0, raw.length, data.at + first * frame);
    // Mix the channels down, then bring the rate to 16 kHz by averaging (down) or linear steps (up).
    const mono = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      let sum = 0;
      for (let c = 0; c < fmt.channels; c++) {
        const o = i * frame + c * bytes;
        sum += fmt.format === 3 ? raw.readFloatLE(o) : bytes === 2 ? raw.readInt16LE(o) / 32768 : raw.readIntLE(o, 3) / 8388608;
      }
      mono[i] = sum / fmt.channels;
    }
    if (fmt.rate === RATE) return mono;
    const out = new Float32Array(Math.floor((count * RATE) / fmt.rate));
    const step = fmt.rate / RATE;
    for (let i = 0; i < out.length; i++) {
      const a = i * step;
      if (step > 1) {
        const from = Math.floor(a);
        const to = Math.min(count, Math.max(from + 1, Math.floor(a + step)));
        let sum = 0;
        for (let j = from; j < to; j++) sum += mono[j];
        out[i] = sum / (to - from);
      } else {
        const j = Math.floor(a);
        const f = a - j;
        out[i] = mono[j] * (1 - f) + (mono[Math.min(count - 1, j + 1)] ?? 0) * f;
      }
    }
    return out;
  } finally {
    fs.closeSync(fd);
  }
}

/** 16-bit PCM WAV, which every speech API accepts. */
export function toWav(samples: Float32Array): Buffer {
  const b = Buffer.alloc(44 + samples.length * 2);
  b.write('RIFF', 0);
  b.writeUInt32LE(36 + samples.length * 2, 4);
  b.write('WAVEfmt ', 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20); // PCM
  b.writeUInt16LE(1, 22); // mono
  b.writeUInt32LE(RATE, 24);
  b.writeUInt32LE(RATE * 2, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write('data', 36);
  b.writeUInt32LE(samples.length * 2, 40);
  for (let i = 0; i < samples.length; i++) b.writeInt16LE(Math.round(Math.max(-1, Math.min(1, samples[i])) * 32767), 44 + i * 2);
  return b;
}

/** Walks the recording window by window, up to the limit. */
async function* windows(file: string, maxSeconds: number): AsyncGenerator<{ start: number; samples: Float32Array; last: boolean; truncated: boolean }> {
  for (let start = 0; start < maxSeconds; start += WINDOW_S) {
    const len = Math.min(WINDOW_S, maxSeconds - start);
    const samples = await decodeWindow(file, start, len);
    if (!samples.length) return;
    const ended = samples.length < (len - 0.5) * RATE;
    const atLimit = !ended && start + len >= maxSeconds;
    // At the limit, look one second further to know whether anything was left out.
    const truncated = atLimit && (await decodeWindow(file, maxSeconds, 1).catch(() => new Float32Array())).length > 0;
    yield { start, samples, last: ended || atLimit, truncated };
    if (ended || atLimit) return;
  }
}

// ---- Whisper on this server ----------------------------------------------------------------------

const speechHost = new ModelHost('speech', IDLE_MS);

async function viaWhisper(file: string, maxSeconds: number, note?: string): Promise<SpeechResult> {
  const spec = detectSpeechModel();
  if (!spec) throw new SpeechError('No speech model is installed on this server. An admin can add one with "npm run models:fetch" or choose a speech model under Settings → Reading files.');
  const t0 = Date.now();
  const segments: Segment[] = [];
  let language: string | null = null;
  let duration = 0;
  let truncated = false;
  for await (const w of windows(file, maxSeconds)) {
    // Up to ten minutes of audio per call; slow CPUs get an hour per window before the helper is restarted.
    const r = await speechHost.call<{ language: string; text: string; chunks: { timestamp: [number, number | null]; text: string }[] | null }>('asr.run', { spec, samples: w.samples, language, candidates: DETECT }, 3_600_000);
    language ||= r.language;
    const secs = w.samples.length / RATE;
    for (const c of r.chunks || [{ timestamp: [0, secs], text: r.text }]) {
      const [a, b] = c.timestamp || [0, secs];
      segments.push({ start: w.start + (a ?? 0), end: w.start + (b ?? a ?? secs), text: String(c.text || '') });
    }
    duration = w.start + secs;
    truncated = w.truncated;
  }
  return finish({ segments, language, duration, engine: `${spec.name.replace(' (local)', '')} (this server)`, via: 'builtin', note, truncated, ms: Date.now() - t0 });
}

// ---- a speech model through the router -------------------------------------------------------------

async function viaModel(media: MediaIn, file: string, ctx: SpeechCtx, maxSeconds: number): Promise<SpeechResult | { refused: string }> {
  let d;
  try {
    d = route({ aliasId: readingSettings().speechAlias, purpose: 'transcribe', dataClass: ctx.dataClass || 'internal', userId: ctx.userId });
  } catch (e) {
    if (e instanceof RouteError) return { refused: `no speech model is approved for ${ctx.dataClass || 'internal'} data` };
    throw e;
  }
  const adapter = getAdapter(d.connection.kind);
  if (!adapter?.transcribe) return { refused: `${d.alias.name} cannot transcribe` };
  const t0 = Date.now();
  const segments: Segment[] = [];
  let language: string | null = null;
  let duration = 0;
  let truncated = false;
  const call = async (audio: AudioIn, offset: number, secs: number | null) => {
    const r = await adapter.transcribe!(d.connection, d.model, audio, { signal: AbortSignal.timeout(600_000) });
    language ||= r.language ? isoLang(r.language) : null;
    if (r.segments.length) for (const s of r.segments) segments.push({ start: offset + s.start, end: offset + s.end, text: s.text });
    else if (r.text.trim()) segments.push({ start: offset, end: offset + (secs ?? r.duration ?? 0), text: r.text });
    duration = offset + (secs ?? r.duration ?? segments.at(-1)?.end ?? 0);
  };
  if (ffmpeg()) {
    let n = 0;
    for await (const w of windows(file, maxSeconds)) {
      await call({ buf: toWav(w.samples), name: `part-${++n}.wav`, mime: 'audio/wav' }, w.start, w.samples.length / RATE);
      truncated = w.truncated;
    }
  } else {
    // Without ffmpeg the original goes as it is, if the speech server can take it.
    const ext = path.extname(media.name).toLowerCase();
    if (!DIRECT_EXT.has(ext) || media.buf.length > DIRECT_MAX) throw new SpeechError(`This recording needs converting first, and ffmpeg is not installed on this server. Install ffmpeg, or add an ${[...DIRECT_EXT].join(' ')} file under 25 MB.`);
    await call({ buf: media.buf, name: media.name, mime: ext === '.wav' ? 'audio/wav' : ext === '.mp3' ? 'audio/mpeg' : ext === '.webm' ? 'audio/webm' : 'audio/mp4' }, 0, null);
  }
  return finish({ segments, language, duration, engine: d.alias.name, via: 'model', truncated, ms: Date.now() - t0 });
}

const LANG_CODES: Record<string, string> = { arabic: 'ar', english: 'en', french: 'fr', urdu: 'ur', hindi: 'hi', persian: 'fa', chinese: 'zh' };
const isoLang = (l: string) => LANG_CODES[l.toLowerCase()] || l.toLowerCase().slice(0, 2);

// ---- clean-up ---------------------------------------------------------------------------------------

function finish(r: Omit<SpeechResult, 'text'>): SpeechResult {
  const segments: Segment[] = [];
  for (const s of r.segments) {
    const text = s.text.replace(/\s+/g, ' ').trim();
    if (!text || HALLUCINATIONS.some((h) => h.test(text))) continue;
    // Whisper sometimes loops on one line; keep it once.
    const prev = segments.at(-1);
    if (prev && prev.text === text) {
      prev.end = Math.max(prev.end, s.end);
      continue;
    }
    segments.push({ start: round(s.start), end: round(Math.max(s.end, s.start)), text });
  }
  return { ...r, segments, duration: r.duration ? round(r.duration) : null, text: segments.map((s) => s.text).join(' ') };
}

const round = (x: number) => Math.round(x * 100) / 100;
const fmt = (t: number) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;
const vttTime = (t: number) => {
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const s = t % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${s.toFixed(3).padStart(6, '0')}`;
};

/** The transcript as WebVTT, so recordings become passages exactly like exported meeting transcripts. */
export function toVtt(r: SpeechResult): string {
  return ['WEBVTT', '', ...r.segments.flatMap((s) => [`${vttTime(s.start)} --> ${vttTime(s.end)}`, s.text, ''])].join('\n');
}

// ---- entry points ---------------------------------------------------------------------------------

const cache = new Map<string, SpeechResult>();
let queue: Promise<unknown> = Promise.resolve();

export function speechEnabled() {
  return readingSettings().speech !== 'off';
}

/** Whether this server can transcribe on its own (for the admin screen and the fallback). */
export function builtinSpeech(): { ok: boolean; reason?: string; model?: string } {
  const spec = detectSpeechModel();
  if (!ffmpeg()) return { ok: false, reason: 'ffmpeg is not installed', model: spec?.name };
  if (!spec) return { ok: false, reason: 'no Whisper model in the models folder' };
  return { ok: true, model: spec.name };
}

/** Transcribes one recording. Returns null when speech to text is switched off. */
export async function transcribe(media: MediaIn, ctx: SpeechCtx = {}): Promise<SpeechResult | null> {
  const s = readingSettings();
  if (s.speech === 'off') return null;
  const key = `${s.speech}:${s.speechAlias || ''}:${s.maxMinutes}:${ctx.dataClass || 'internal'}:${crypto.createHash('sha256').update(media.buf).digest('hex')}`;
  const hit = cache.get(key);
  if (hit) return hit;
  // One recording at a time: Whisper and ffmpeg are the heaviest things Sullam runs.
  const run = queue.then(
    () => work(media, ctx, s.speech as 'builtin' | 'model', s.maxMinutes * 60),
    () => work(media, ctx, s.speech as 'builtin' | 'model', s.maxMinutes * 60),
  );
  queue = run.catch(() => {});
  const r = await run;
  cache.delete(key);
  cache.set(key, r);
  while (cache.size > 16) cache.delete(cache.keys().next().value!);
  return r;
}

async function work(media: MediaIn, ctx: SpeechCtx, engine: 'builtin' | 'model', maxSeconds: number): Promise<SpeechResult> {
  let tmp: string | null = null;
  let file = media.file && fs.existsSync(media.file) ? media.file : null;
  if (!file) {
    // ffmpeg needs to seek inside MP4 and M4A files, so it reads a private temporary copy, not a pipe.
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sullam-rec-'));
    file = path.join(tmp, `recording${path.extname(media.name).toLowerCase().replace(/[^.a-z0-9]/g, '') || '.bin'}`);
    fs.writeFileSync(file, media.buf, { mode: 0o600 });
  }
  try {
    if (engine === 'model') {
      const r = await viaModel(media, file, ctx, maxSeconds);
      if (!('refused' in r)) return r;
      const local = builtinSpeech();
      // A plain WAV file needs no converter, so it can still be transcribed here.
      const plain = path.extname(file).toLowerCase() === '.wav' && !!detectSpeechModel();
      if (!local.ok && !plain) throw new SpeechError(`This recording was not transcribed: ${r.refused}, and this server cannot transcribe on its own (${local.reason}). An admin can set this up under Settings → Reading files.`);
      return await viaWhisper(file, maxSeconds, `Transcribed on this server because ${r.refused}.`);
    }
    return await viaWhisper(file, maxSeconds);
  } finally {
    if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
  }
}

/** For tests and the admin screen: forget cached transcripts and release the model. */
export async function resetSpeech() {
  cache.clear();
  speechHost.stop();
  dictationHost.stop();
}

// ---- dictation --------------------------------------------------------------------------------------
// Speech typed into the message box. The page sends each stretch of speech as 16 kHz mono sound, so
// nothing is converted and ffmpeg is not needed. It runs in a helper of its own: a long recording
// being transcribed never holds up the person who is speaking.

const dictationHost = new ModelHost('dictation', 5 * 60_000);
export const DICTATION_MAX_S = 30;

export interface Dictation {
  text: string;
  language: string | null;
  engine: string;
  via: 'builtin' | 'model';
  ms: number;
}

function speechRoute(ctx: SpeechCtx) {
  try {
    const d = route({ aliasId: readingSettings().speechAlias, purpose: 'transcribe', dataClass: ctx.dataClass || 'internal', userId: ctx.userId });
    return getAdapter(d.connection.kind)?.transcribe ? d : null;
  } catch (e) {
    if (e instanceof RouteError) return null;
    throw e;
  }
}

/** What dictation would use right now. `reason` is "off" (switched off by an admin) or "none" (no speech model at all). */
export function dictationEngine(ctx: SpeechCtx = {}): { ok: true; via: 'builtin' | 'model'; engine: string } | { ok: false; reason: 'off' | 'none' } {
  const s = readingSettings();
  if (s.speech === 'off') return { ok: false, reason: 'off' };
  const spec = detectSpeechModel('dictation');
  const connected = s.speech === 'model' || !spec ? speechRoute(ctx) : null;
  if (connected) return { ok: true, via: 'model', engine: connected.alias.name };
  if (spec) return { ok: true, via: 'builtin', engine: `${spec.name.replace(' (local)', '')} (this computer)` };
  return { ok: false, reason: 'none' };
}

/** Loads the local model before the first words arrive. Nothing to do for a connected model. */
export async function warmDictation(ctx: SpeechCtx = {}) {
  const e = dictationEngine(ctx);
  const spec = e.ok && e.via === 'builtin' ? detectSpeechModel('dictation') : null;
  if (spec) await dictationHost.call('asr.load', { spec }, 120_000);
  return e;
}

/**
 * One stretch of speech (up to 30 s) to text. `language` fixes the language; without it the language is
 * detected, and `last` (the language of the phrase before) is tried at the same time.
 */
export async function dictate(samples: Float32Array, opts: { language?: string | null; last?: string | null } = {}, ctx: SpeechCtx = {}): Promise<Dictation> {
  const e = dictationEngine(ctx);
  if (!e.ok) throw new SpeechError(e.reason === 'off' ? 'Speech to text is switched off under Settings → Reading files.' : 'No speech model is set up. Add one with "npm run models:fetch", or connect a speech model under Settings → Models.');
  if (samples.length > DICTATION_MAX_S * RATE) samples = samples.subarray(samples.length - DICTATION_MAX_S * RATE);
  const t0 = Date.now();
  const lang = opts.language && /^[a-z]{2,3}$/.test(opts.language) ? opts.language : null;
  const last = opts.last && DETECT.includes(opts.last) ? opts.last : null;
  let text = '';
  let language: string | null = lang;
  if (e.via === 'model') {
    const d = speechRoute(ctx)!;
    const r = await getAdapter(d.connection.kind)!.transcribe!(d.connection, d.model, { buf: toWav(samples), name: 'dictation.wav', mime: 'audio/wav' }, { lang, signal: AbortSignal.timeout(60_000) });
    text = r.text || r.segments.map((x) => x.text).join(' ');
    language = lang || (r.language ? isoLang(r.language) : null);
  } else {
    const spec = detectSpeechModel('dictation')!;
    const r = await dictationHost.call<{ language: string; text: string }>('asr.dictate', { spec, samples, language: lang, last, candidates: DETECT }, 120_000);
    text = r.text;
    language = r.language;
  }
  return { text: tidyPhrase(text), language, engine: e.engine, via: e.via, ms: Date.now() - t0 };
}

/** The same clean-up a recording gets: lines Whisper invents over silence go, a looped line is kept once. */
export function tidyPhrase(raw: string): string {
  const text = raw.replace(/\s+/g, ' ').trim();
  if (!text || HALLUCINATIONS.some((h) => h.test(text))) return '';
  const parts = text.split(/(?<=[.!?؟。])\s+/);
  const out: string[] = [];
  for (const p of parts) if (out.at(-1) !== p) out.push(p);
  return out.join(' ');
}
