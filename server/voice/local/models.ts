// The open-source speech models a call on this computer runs on, where they are and how they arrive.
// Measured on the owner's Mac before they were chosen (docs/RESEARCH_NOTES.md §14).
//
//   hearing  NVIDIA Nemotron 3.5 streaming recognition, English and Arabic in one model (OpenMDW-1.1)
//   speech?  Silero VAD: is someone speaking (MIT)
//   done?    pipecat Smart Turn v3.2: have they finished their turn (BSD-2)
//   voice    Kyutai Pocket TTS, English, from a short reference recording (weights CC-BY-4.0)
//
// They are looked for in the app's own models folder first (a developer's checkout, or an installation
// that shipped them), then in the data folder, where they are downloaded. An administrator can press
// Download in Settings → Voice; on the desktop app they also arrive by themselves, a minute after the
// start, so calls work out of the box (autofetch.ts; a switch in Settings → Voice). No other model is
// ever downloaded without someone asking, and every address on the way (GitHub's release host
// redirects to its file host) passes the egress rules.
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { config } from '../../config.ts';
import { assertEgress, egressFetch } from '../../integrations/egress.ts';

const GH = 'https://github.com/k2-fsa/sherpa-onnx/releases/download';
const HF = 'https://huggingface.co';
/** Tests serve the files from a stand-in on this computer; nothing else is accepted here. */
const standIn = () => {
  const base = process.env.SULLAM_VOICE_MODELS_BASE || '';
  return /^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(base) ? base : '';
};
function urlOf(m: { url: string }): string {
  return standIn() ? `${standIn()}/${path.basename(new URL(m.url).pathname)}` : m.url;
}
/**
 * The SHA-256 a downloaded file must have. A stand-in's small files are not the models, so with one its check
 * names their hashes in SULLAM_VOICE_MODELS_SHA256 (a JSON object by file name); a file it does not name is refused.
 */
function shaOf(m: VoiceModel): string {
  if (!standIn()) return m.sha256;
  try {
    return String(JSON.parse(process.env.SULLAM_VOICE_MODELS_SHA256 || '{}')[path.basename(new URL(m.url).pathname)] || '');
  } catch {
    return '';
  }
}

export type VoiceModelId = 'asr' | 'vad' | 'turn' | 'pocket';
interface VoiceModel {
  id: VoiceModelId;
  /** Folder under models/voice, as the spike and the download both lay it out. */
  folder: string;
  /** Inside the folder: the directory an archive unpacks to, or '' for a single file. */
  inner: string;
  files: string[];
  url: string;
  /** Download size, for the progress bar and the sentence in Settings. */
  bytes: number;
  /** What the file must hash to (SHA-256), checked before it is unpacked or used (#583). */
  sha256: string;
  archive: boolean;
}
export const VOICE_MODELS: VoiceModel[] = [
  {
    id: 'asr',
    folder: 'nemotron-3.5-asr-560ms',
    inner: 'sherpa-onnx-nemotron-3.5-asr-streaming-0.6b-560ms-int8-2026-06-11',
    files: ['encoder.int8.onnx', 'decoder.int8.onnx', 'joiner.int8.onnx', 'tokens.txt'],
    url: `${GH}/asr-models/sherpa-onnx-nemotron-3.5-asr-streaming-0.6b-560ms-int8-2026-06-11.tar.bz2`,
    bytes: 475_271_763,
    sha256: 'c6bf5e0df765f9d5b43bc9e0536d4b4b3e7d40bdf5ecf13e45f134c51c05ae3a',
    archive: true,
  },
  { id: 'vad', folder: 'silero-vad', inner: '', files: ['silero_vad.onnx'], url: `${GH}/asr-models/silero_vad.onnx`, bytes: 643_854, sha256: '9e2449e1087496d8d4caba907f23e0bd3f78d91fa552479bb9c23ac09cbb1fd6', archive: false },
  { id: 'turn', folder: 'smart-turn-v3.2', inner: '', files: ['smart-turn-v3.2-cpu.onnx'], url: `${HF}/pipecat-ai/smart-turn-v3/resolve/f766f81d3cfd/smart-turn-v3.2-cpu.onnx`, bytes: 8_679_182, sha256: '2bb026316b14a660486a75b1733cd3fbab8c2fd0314dc9af7be49f8cca967e4f', archive: false },
  {
    id: 'pocket',
    folder: 'pocket-tts',
    inner: 'sherpa-onnx-pocket-tts-int8-2026-01-26',
    files: ['lm_flow.int8.onnx', 'lm_main.int8.onnx', 'encoder.onnx', 'decoder.int8.onnx', 'text_conditioner.onnx', 'vocab.json', 'token_scores.json', 'test_wavs/loona.wav', 'test_wavs/bria.wav'],
    url: `${GH}/tts-models/sherpa-onnx-pocket-tts-int8-2026-01-26.tar.bz2`,
    bytes: 98_337_865,
    sha256: 'f4da7c7bd465f7b91e89191487fe90504396a51d6f0bcf94d0787633e2657293',
    archive: true,
  },
];
export const VOICE_DOWNLOAD_BYTES = VOICE_MODELS.reduce((n, m) => n + m.bytes, 0);

/** The English voices: Pocket speaks in the voice of a short reference recording that ships with it. */
export const LOCAL_VOICES = [
  { id: 'loona', label: 'Loona', file: 'test_wavs/loona.wav' },
  { id: 'bria', label: 'Bria', file: 'test_wavs/bria.wav' },
] as const;
export type LocalVoiceId = (typeof LOCAL_VOICES)[number]['id'];

const roots = () => [path.join(config.modelsDir, 'voice'), path.join(config.dataDir, 'models', 'voice')];
const downloadRoot = () => path.join(config.dataDir, 'models', 'voice');

function dirOf(m: VoiceModel): string | null {
  for (const r of roots()) {
    const d = path.join(r, m.folder, m.inner);
    if (m.files.every((f) => fs.existsSync(path.join(d, f)))) return d;
  }
  return null;
}

export type VoiceModelDirs = Record<VoiceModelId, string>;
/** Where each model is, or null while any is missing. */
export function voiceModelDirs(): VoiceModelDirs | null {
  const out: Partial<VoiceModelDirs> = {};
  for (const m of VOICE_MODELS) {
    const d = dirOf(m);
    if (!d) return null;
    out[m.id] = d;
  }
  return out as VoiceModelDirs;
}

// ---- downloading ---------------------------------------------------------------------------------------
export interface DownloadState {
  running: boolean;
  /** Bytes so far across every file, against VOICE_DOWNLOAD_BYTES. */
  done: number;
  total: number;
  step: string;
  /** Unpacking an archive: the bytes stop moving for up to a minute. */
  unpacking: boolean;
  error: string | null;
  /** Started by Sullam itself (autofetch.ts), not by someone pressing Download. */
  auto: boolean;
}
let state: DownloadState = { running: false, done: 0, total: VOICE_DOWNLOAD_BYTES, step: '', unpacking: false, error: null, auto: false };
export const downloadState = (): DownloadState => ({ ...state });

/** GET that follows redirects itself, so every host on the way is checked. */
async function fetchChecked(url: string, signal: AbortSignal): Promise<Response> {
  let at = url;
  for (let hop = 0; hop < 6; hop++) {
    assertEgress(at);
    const r = await egressFetch(at, { redirect: 'manual', signal, headers: { 'user-agent': 'Sullam' } });
    if (r.status >= 300 && r.status < 400 && r.headers.get('location')) {
      at = new URL(r.headers.get('location')!, at).toString();
      await r.body?.cancel().catch(() => {});
      continue;
    }
    if (!r.ok || !r.body) throw new Error(`${new URL(at).host} answered ${r.status}.`);
    return r;
  }
  throw new Error('Too many redirects.');
}

/** Runs a program and gives back what it printed, read as UTF-8 across reads (mac-check splits Arabic between them). */
export function run(cmd: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    let out = '';
    let err = '';
    const p = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    // A letter's bytes can land in two reads; decoding each read alone would turn it into U+FFFD (#570).
    p.stdout.setEncoding('utf8');
    p.stderr.setEncoding('utf8');
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (err += d));
    p.on('error', reject);
    p.on('close', (code) => (code === 0 ? resolve(out) : reject(new Error(err.trim().split('\n').pop() || `${cmd} ended with ${code}`))));
  });
}

let abort: AbortController | null = null;
/** Downloads whatever is missing, one file at a time. Resolves when done; progress in downloadState(). */
export async function downloadVoiceModels(opts: { auto?: boolean } = {}): Promise<void> {
  if (state.running) return;
  abort = new AbortController();
  const missing = VOICE_MODELS.filter((m) => !dirOf(m));
  const have = VOICE_MODELS.filter((m) => !missing.includes(m)).reduce((n, m) => n + m.bytes, 0);
  state = { running: true, done: have, total: VOICE_DOWNLOAD_BYTES, step: '', unpacking: false, error: null, auto: !!opts.auto };
  const root = downloadRoot();
  const tmp = path.join(config.dataDir, 'tmp', 'voice-download');
  try {
    fs.mkdirSync(tmp, { recursive: true });
    for (const m of missing) {
      state.step = m.id;
      const file = path.join(tmp, path.basename(new URL(m.url).pathname));
      const r = await fetchChecked(urlOf(m), abort.signal);
      let got = 0;
      const base = state.done;
      const hash = crypto.createHash('sha256');
      const counted = Readable.fromWeb(r.body as any).on('data', (b: Buffer) => {
        got += b.length;
        hash.update(b);
        state.done = base + Math.min(got, m.bytes);
      });
      await pipeline(counted, fs.createWriteStream(file));
      // Before anything is unpacked or used: the file must be the one this version of Sullam names.
      if (hash.digest('hex') !== shaOf(m)) throw new Error(`The downloaded file does not match: ${path.basename(file)} is not the file this version of Sullam expects. Nothing from it was used.`);
      const dest = path.join(root, m.folder);
      fs.mkdirSync(dest, { recursive: true });
      if (m.archive) {
        state.unpacking = true;
        // An archive whose entries leave their folder is refused before anything is unpacked.
        const list = await run('tar', ['-tjf', file]);
        if (list.split('\n').some((l) => l.startsWith('/') || /(^|\/)\.\.(\/|$)/.test(l))) throw new Error(`${path.basename(file)} has a path that leaves its folder.`);
        const part = path.join(tmp, `${m.folder}.part`);
        fs.rmSync(part, { recursive: true, force: true });
        fs.mkdirSync(part, { recursive: true });
        await run('tar', ['-xjf', file, '-C', part]);
        fs.rmSync(path.join(dest, m.inner), { recursive: true, force: true });
        fs.renameSync(path.join(part, m.inner), path.join(dest, m.inner));
        fs.rmSync(part, { recursive: true, force: true });
      } else fs.renameSync(file, path.join(dest, m.files[0]));
      fs.rmSync(file, { force: true });
      state.unpacking = false;
      state.done = base + m.bytes;
      if (!dirOf(m)) throw new Error(`${m.folder} is incomplete after unpacking.`);
    }
    state = { ...state, running: false, step: '', unpacking: false, done: VOICE_DOWNLOAD_BYTES };
  } catch (e) {
    state = { ...state, running: false, unpacking: false, error: abort?.signal.aborted ? 'Stopped.' : (e as Error).message };
    throw e;
  } finally {
    abort = null;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
export function stopVoiceDownload() {
  abort?.abort();
}
