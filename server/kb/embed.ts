// Embeddings for the "meaning" half of hybrid search.
//
// Always available: a deterministic 384-dimension feature-hashing embedding (word unigrams,
// word bigrams and character 3/4-grams of the normalised, stemmed text). It needs no model file,
// gives the same vector on every machine, and copes with Arabic morphology through the
// character n-grams. Query vectors weight each word by its rarity in the library (IDF).
//
// Optional: a local Transformers.js model in config.modelsDir (never downloaded). When one of the
// known folders is present it is loaded with remote access switched off and every passage is
// re-embedded in the background; search switches to it once all passages have a vector.
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.ts';
import { terms } from './text.ts';
import { ModelHost } from './modelHost.ts';

export const HASH_DIM = 384;
export const HASH_MODEL = 'hash-384';

export interface EmbedderInfo {
  id: string; // stored with each vector
  name: string; // shown in "why this result"
  kind: 'hash' | 'local';
  dims: number;
  status: 'ready' | 'loading' | 'indexing' | 'failed';
  note?: string;
}

function fnv(s: string, seed = 0x811c9dc5): number {
  let h = seed >>> 0;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

function addFeature(v: Float32Array, key: string, w: number) {
  const h = fnv(key);
  const sign = fnv(key, 0x9e3779b9) & 1 ? 1 : -1;
  v[h % HASH_DIM] += sign * w;
}

/** Feature-hashing embedding. idf (optional) weights words by rarity; used on the query side. */
export function hashEmbed(text: string, idf?: (term: string) => number): Float32Array {
  const v = new Float32Array(HASH_DIM);
  const ts = terms(text);
  for (let i = 0; i < ts.length; i++) {
    const t = ts[i];
    const w = idf ? idf(t) : 1;
    addFeature(v, 'w:' + t, 1.0 * w);
    if (i + 1 < ts.length) addFeature(v, 'b:' + t + '_' + ts[i + 1], 0.6 * Math.min(w, idf ? idf(ts[i + 1]) : 1));
    const padded = `<${t}>`;
    const grams: string[] = [];
    for (const n of [3, 4]) for (let j = 0; j + n <= padded.length; j++) grams.push(padded.slice(j, j + n));
    const gw = (0.45 * w) / Math.sqrt(Math.max(1, grams.length));
    for (const g of grams) addFeature(v, 'c:' + g, gw);
  }
  // Sublinear term frequency, then unit length.
  let norm = 0;
  for (let i = 0; i < HASH_DIM; i++) {
    const x = v[i];
    v[i] = Math.sign(x) * Math.log1p(Math.abs(x));
    norm += v[i] * v[i];
  }
  norm = Math.sqrt(norm) || 1;
  for (let i = 0; i < HASH_DIM; i++) v[i] /= norm;
  return v;
}

export function cosine(a: Float32Array, b: Float32Array): number {
  const n = Math.min(a.length, b.length);
  let s = 0;
  for (let i = 0; i < n; i++) s += a[i] * b[i];
  return s;
}

export const toBlob = (v: Float32Array) => Buffer.from(v.buffer, v.byteOffset, v.byteLength);
export function fromBlob(b: Uint8Array): Float32Array {
  const copy = new Uint8Array(b.byteLength);
  copy.set(b);
  return new Float32Array(copy.buffer);
}

// ---- optional local models (Transformers.js) --------------------------------------------

interface TextModelSpec {
  id: string; // folder under modelsDir, same as the Hugging Face repo id
  name: string;
  pooling: 'mean' | 'cls';
  query: string; // prefix for queries
  passage: string; // prefix for passages
}

// Order = preference when several are installed. EmbeddingGemma 2 needs Transformers.js 4.3+,
// so it is not listed until the runtime is upgraded (see docs/KNOWLEDGE.md).
const TEXT_MODELS: TextModelSpec[] = [
  { id: 'Xenova/bge-m3', name: 'BGE-M3 (local)', pooling: 'cls', query: '', passage: '' },
  { id: 'Xenova/multilingual-e5-base', name: 'multilingual-e5-base (local)', pooling: 'mean', query: 'query: ', passage: 'passage: ' },
  { id: 'Xenova/multilingual-e5-small', name: 'multilingual-e5-small (local)', pooling: 'mean', query: 'query: ', passage: 'passage: ' },
  { id: 'onnx-community/embeddinggemma-300m-ONNX', name: 'EmbeddingGemma 300m (local)', pooling: 'mean', query: 'task: search result | query: ', passage: 'title: none | text: ' },
];

const IMAGE_MODELS = [
  { id: 'onnx-community/siglip2-base-patch16-224-ONNX', name: 'SigLIP 2 base (local)' },
  { id: 'Xenova/siglip-base-patch16-224', name: 'SigLIP base (local)' },
];

/** dtype for the quantised file that is actually present, or null if the folder is incomplete. */
function detectDtype(dir: string): string | null {
  if (!fs.existsSync(path.join(dir, 'config.json'))) return null;
  const onnx = path.join(dir, 'onnx');
  if (!fs.existsSync(onnx)) return null;
  const files = fs.readdirSync(onnx);
  const has = (prefix: string, suffix: string) => files.some((f) => f.startsWith(prefix) && f.endsWith(suffix));
  const base = files.some((f) => f.startsWith('model')) ? 'model' : files.find((f) => f.endsWith('.onnx'))?.replace(/(_\w+)?\.onnx$/, '') || 'model';
  if (has(base, '_quantized.onnx')) return 'q8';
  if (has(base, '_int8.onnx')) return 'int8';
  if (has(base, '_q4.onnx')) return 'q4';
  if (has(base, '_fp16.onnx')) return 'fp16';
  if (files.some((f) => f.endsWith('.onnx'))) return 'fp32';
  return null;
}

export function detectTextModel(): (TextModelSpec & { dtype: string }) | null {
  const wanted = process.env.SULLAM_EMBED_MODEL;
  const list = wanted ? TEXT_MODELS.filter((m) => m.id === wanted) : TEXT_MODELS;
  for (const m of list) {
    const dtype = detectDtype(path.join(config.modelsDir, m.id));
    if (dtype) return { ...m, dtype };
  }
  return null;
}

export function detectImageModel(): { id: string; name: string; dtype: string } | null {
  for (const m of IMAGE_MODELS) {
    const dir = path.join(config.modelsDir, m.id);
    if (!fs.existsSync(path.join(dir, 'onnx'))) continue;
    const files = fs.readdirSync(path.join(dir, 'onnx'));
    const pick = (s: string) => files.some((f) => f.startsWith('vision_model') && f.endsWith(s)) && files.some((f) => f.startsWith('text_model') && f.endsWith(s));
    const dtype = pick('_quantized.onnx') ? 'q8' : pick('_int8.onnx') ? 'int8' : pick('_q4.onnx') ? 'q4' : pick('.onnx') ? 'fp32' : null;
    if (dtype) return { ...m, dtype };
  }
  return null;
}

// Local models run in a helper process (modelChild.ts), never in the server itself.
const searchHost = new ModelHost('search', 0);

export interface LocalTextModel {
  info: EmbedderInfo;
  embed: (texts: string[], as: 'query' | 'passage') => Promise<Float32Array[]>;
}

export async function loadTextModel(): Promise<LocalTextModel | null> {
  const spec = detectTextModel();
  if (!spec) return null;
  const { dims } = await searchHost.call<{ dims: number }>('text.load', { spec }, 300_000);
  return {
    info: { id: spec.id, name: spec.name, kind: 'local', dims, status: 'ready' },
    embed: (texts, as) => searchHost.call<Float32Array[]>('text.embed', { spec, texts, prefix: as === 'query' ? spec.query : spec.passage }, 300_000),
  };
}

export interface LocalImageModel {
  info: EmbedderInfo;
  embedImage: (file: string) => Promise<Float32Array>;
  embedText: (text: string) => Promise<Float32Array>;
}

/** SigLIP image/text towers for text → image search. */
export async function loadImageModel(): Promise<LocalImageModel | null> {
  const spec = detectImageModel();
  if (!spec) return null;
  await searchHost.call('image.load', { spec }, 300_000);
  return {
    info: { id: spec.id, name: spec.name, kind: 'local', dims: 0, status: 'ready' },
    embedImage: (file) => searchHost.call<Float32Array>('image.embedImage', { spec, file }, 120_000),
    embedText: (text) => searchHost.call<Float32Array>('image.embedText', { spec, text }, 60_000),
  };
}
