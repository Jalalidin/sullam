// How Sullam reads files that carry no text of their own: scans and photos of documents (text
// recognition, OCR) and recordings (speech to text). An admin picks the engine for each. Every
// engine either runs on this server or goes through the model router, which never sends a data
// class to a model that may not see it. Text read this way is marked as machine-read wherever it is
// shown or cited, with the engine that read it and, where the engine says, how sure it was.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { config } from '../config.ts';
import { getKv, setKv } from '../admin/store.ts';

export interface ReadingSettings {
  // builtin: Tesseract on this server (Arabic and English). model: a model with the "Images" purpose
  // that can see. off: scans are refused with a clear reason, as before.
  ocr: 'builtin' | 'model' | 'off';
  ocrLangs: string[]; // Tesseract language codes, in the order they are tried
  ocrAlias: string | null; // model engine: a specific alias, or null for the router's choice
  maxPages: number; // scanned pages read per document; the rest are listed as not read
  // builtin: Whisper on this server (needs the model files). model: a model with the "Speech to
  // text" purpose (vLLM, Speaches, Azure, OpenAI ...). off: recordings need a transcript file.
  speech: 'builtin' | 'model' | 'off';
  speechAlias: string | null;
  maxMinutes: number; // longest recording Sullam will transcribe
}

export const READING_DEFAULTS: ReadingSettings = { ocr: 'builtin', ocrLangs: ['ara', 'eng'], ocrAlias: null, maxPages: 30, speech: 'builtin', speechAlias: null, maxMinutes: 60 };

export function readingSettings(): ReadingSettings {
  const s = { ...READING_DEFAULTS, ...getKv<Partial<ReadingSettings>>('kb.reading', {}) };
  // Tests and air-gapped demos can switch an engine off without touching the database.
  if (process.env.SULLAM_OCR === 'off') s.ocr = 'off';
  if (process.env.SULLAM_SPEECH === 'off') s.speech = 'off';
  return s;
}

export function saveReadingSettings(patch: Partial<ReadingSettings>): ReadingSettings {
  const cur = { ...READING_DEFAULTS, ...getKv<Partial<ReadingSettings>>('kb.reading', {}) };
  const next: ReadingSettings = { ...cur };
  if (patch.ocr && ['builtin', 'model', 'off'].includes(patch.ocr)) next.ocr = patch.ocr;
  if (patch.speech && ['builtin', 'model', 'off'].includes(patch.speech)) next.speech = patch.speech;
  if (Array.isArray(patch.ocrLangs)) {
    const known = new Set(ocrLanguages().map((l) => l.code));
    const langs = [...new Set(patch.ocrLangs.map(String))].filter((l) => known.has(l));
    if (langs.length) next.ocrLangs = langs;
  }
  if (patch.ocrAlias !== undefined) next.ocrAlias = patch.ocrAlias ? String(patch.ocrAlias) : null;
  if (patch.speechAlias !== undefined) next.speechAlias = patch.speechAlias ? String(patch.speechAlias) : null;
  if (patch.maxPages != null) next.maxPages = Math.max(1, Math.min(200, Math.round(Number(patch.maxPages)) || cur.maxPages));
  if (patch.maxMinutes != null) next.maxMinutes = Math.max(1, Math.min(240, Math.round(Number(patch.maxMinutes)) || cur.maxMinutes));
  setKv('kb.reading', next);
  return next;
}

// ---- what is installed ----------------------------------------------------------------------

const require = createRequire(import.meta.url);
const LANG_NAMES: Record<string, { en: string; ar: string }> = {
  ara: { en: 'Arabic', ar: 'العربية' },
  eng: { en: 'English', ar: 'الإنجليزية' },
  fra: { en: 'French', ar: 'الفرنسية' },
  urd: { en: 'Urdu', ar: 'الأردية' },
  hin: { en: 'Hindi', ar: 'الهندية' },
  fas: { en: 'Persian', ar: 'الفارسية' },
  chi_sim: { en: 'Chinese (simplified)', ar: 'الصينية المبسطة' },
};

/**
 * Where Tesseract language files come from, best first: models/tesseract (IT can drop any
 * *.traineddata.gz there) and the language packages installed with Sullam. Never the internet.
 */
function langSources(): Map<string, string> {
  const found = new Map<string, string>();
  const own = path.join(config.modelsDir, 'tesseract');
  if (fs.existsSync(own)) for (const f of fs.readdirSync(own)) if (f.endsWith('.traineddata.gz')) found.set(f.replace('.traineddata.gz', ''), path.join(own, f));
  for (const code of Object.keys(LANG_NAMES)) {
    if (found.has(code)) continue;
    try {
      const dir = path.dirname(require.resolve(`@tesseract.js-data/${code}/package.json`));
      const file = path.join(dir, '4.0.0_best_int', `${code}.traineddata.gz`);
      if (fs.existsSync(file)) found.set(code, file);
    } catch {
      /* not installed */
    }
  }
  return found;
}

export function ocrLanguages() {
  return [...langSources().keys()].map((code) => ({ code, name: LANG_NAMES[code] || { en: code, ar: code } }));
}

/** One folder holding every language file, which is how Tesseract wants them. Copied once, locally. */
export function ocrLangPath(langs: string[]): string {
  const dir = path.join(config.dataDir, 'ocr-lang');
  fs.mkdirSync(dir, { recursive: true });
  const src = langSources();
  for (const l of langs) {
    const from = src.get(l);
    const to = path.join(dir, `${l}.traineddata.gz`);
    if (!from) throw new Error(`The ${LANG_NAMES[l]?.en || l} language file for text recognition is not installed.`);
    if (!fs.existsSync(to) || fs.statSync(to).size !== fs.statSync(from).size) fs.copyFileSync(from, to);
  }
  return dir;
}

export function tesseractInstalled() {
  try {
    require.resolve('tesseract.js');
    return true;
  } catch {
    return false;
  }
}

let ffmpegPath: string | null | undefined;
/** ffmpeg turns any recording into the 16 kHz mono audio speech models expect. Optional. */
export function ffmpeg(): string | null {
  if (ffmpegPath !== undefined) return ffmpegPath;
  const cand = process.env.SULLAM_FFMPEG || 'ffmpeg';
  const r = spawnSync(cand, ['-version'], { stdio: 'ignore', timeout: 5000 });
  ffmpegPath = r.status === 0 ? cand : null;
  return ffmpegPath;
}

/** Dictation wants an answer within a second: the mid-size build first, then the small one, then whatever is there. */
const DICTATION_ORDER = ['onnx-community/whisper-small', 'onnx-community/whisper-base'];

const rank = (id: string) => {
  const i = DICTATION_ORDER.indexOf(id);
  return i < 0 ? DICTATION_ORDER.length : i;
};

/** Whisper builds Sullam can run itself, best first. Folders under modelsDir, as fetched by models:fetch. */
export const SPEECH_MODELS = [
  { id: 'onnx-community/whisper-large-v3-turbo', name: 'Whisper large-v3 turbo (local)' },
  { id: 'onnx-community/whisper-small', name: 'Whisper small (local)' },
  { id: 'onnx-community/whisper-base', name: 'Whisper base (local)' },
];

export function detectSpeechModel(use: 'files' | 'dictation' = 'files'): { id: string; name: string; dtype: string } | null {
  const wanted = use === 'dictation' ? process.env.SULLAM_DICTATION_MODEL : process.env.SULLAM_SPEECH_MODEL;
  const order = use === 'dictation' ? [...SPEECH_MODELS].sort((a, b) => rank(a.id) - rank(b.id)) : SPEECH_MODELS;
  for (const m of wanted ? SPEECH_MODELS.filter((x) => x.id === wanted) : order) {
    const onnx = path.join(config.modelsDir, m.id, 'onnx');
    if (!fs.existsSync(path.join(config.modelsDir, m.id, 'config.json')) || !fs.existsSync(onnx)) continue;
    const files = fs.readdirSync(onnx);
    const both = (s: string) => files.includes(`encoder_model${s}`) && files.includes(`decoder_model_merged${s}`);
    const dtype = both('_quantized.onnx') ? 'q8' : both('_q4.onnx') ? 'q4' : both('_fp16.onnx') ? 'fp16' : both('.onnx') ? 'fp32' : null;
    if (dtype) return { ...m, dtype };
  }
  return null;
}
