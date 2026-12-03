/**
 * Download Transformers.js (ONNX) models into ./models for offline use.
 *
 *   npm run models:fetch                              # defaults
 *   npm run models:fetch -- Xenova/bge-m3 ...         # specific repos
 *   HF_TOKEN=... npm run models:fetch -- <gated repo> # gated models (for example EmbeddingGemma)
 *
 * Run this on a machine with internet access, then copy the models folder to the
 * installation. Sullam itself never downloads these at run time. The one exception is the voice for
 * calls on this computer (server/voice/local/models.ts), and only when an administrator presses
 * Download in Settings → General.
 */
import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';

const DEFAULTS = ['Xenova/multilingual-e5-small', 'onnx-community/siglip2-base-patch16-224-ONNX', 'onnx-community/whisper-small'];
const HUB = process.env.HF_ENDPOINT || 'https://huggingface.co';
const OUT = path.resolve(process.env.SULLAM_MODELS_DIR || 'models');
const headers: Record<string, string> = process.env.HF_TOKEN ? { authorization: `Bearer ${process.env.HF_TOKEN}` } : {};

// Small files every model folder needs.
const META = /^(config\.json|generation_config\.json|tokenizer\.json|tokenizer_config\.json|special_tokens_map\.json|preprocessor_config\.json|added_tokens\.json|normalizer\.json|sentencepiece\.bpe\.model|spiece\.model|vocab\.txt|merges\.txt|vocab\.json)$/;
// Preferred quantisation, best first. Matches what server/kb/embed.ts looks for.
const SUFFIXES = ['_quantized.onnx', '_int8.onnx', '_q4.onnx', '.onnx'];

async function listFiles(repo: string): Promise<string[]> {
  const res = await fetch(`${HUB}/api/models/${repo}`, { headers });
  if (!res.ok) throw new Error(`${repo}: model info returned ${res.status}${res.status === 401 || res.status === 403 ? ' (gated: set HF_TOKEN and accept the licence on Hugging Face)' : ''}`);
  const info = (await res.json()) as { siblings?: { rfilename: string }[] };
  return (info.siblings || []).map((s) => s.rfilename);
}

/** Pick one quantisation level that exists for every ONNX graph in the repo. */
function pickOnnx(files: string[]): string[] {
  const onnx = files.filter((f) => f.startsWith('onnx/') && f.endsWith('.onnx'));
  const bases = new Set(onnx.map((f) => path.basename(f).replace(/(_(quantized|int8|uint8|q4|q4f16|fp16|bnb4))?\.onnx$/, '')));
  // Feature-extraction repos have one graph ("model"); SigLIP repos have text_model + vision_model;
  // Whisper (speech-to-text) repos have an encoder and a merged decoder.
  const wanted = bases.has('model')
    ? ['model']
    : bases.has('encoder_model') && bases.has('decoder_model_merged')
      ? ['encoder_model', 'decoder_model_merged']
      : [...bases].filter((b) => b === 'text_model' || b === 'vision_model');
  for (const suffix of SUFFIXES) {
    const pick = wanted.map((b) => `onnx/${b}${suffix}`);
    if (pick.length && pick.every((p) => onnx.includes(p))) {
      // Large graphs keep their weights in a sidecar file.
      return pick.flatMap((p) => [p, ...files.filter((f) => f.startsWith(p + '_data'))]);
    }
  }
  return [];
}

async function download(repo: string, file: string) {
  const dest = path.join(OUT, repo, file);
  if (fs.existsSync(dest) && fs.statSync(dest).size > 0) return 'kept';
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const res = await fetch(`${HUB}/${repo}/resolve/main/${file}`, { headers });
  if (!res.ok || !res.body) throw new Error(`${repo}/${file}: ${res.status}`);
  const tmp = dest + '.part';
  await pipeline(Readable.fromWeb(res.body as any), fs.createWriteStream(tmp));
  fs.renameSync(tmp, dest);
  return 'fetched';
}

async function fetchRepo(repo: string) {
  const files = await listFiles(repo);
  const onnx = pickOnnx(files);
  if (!onnx.length) throw new Error(`${repo}: no ONNX weights found (Sullam needs a Transformers.js / ONNX export)`);
  const wanted = [...files.filter((f) => !f.includes('/') && META.test(f)), ...onnx];
  for (const f of wanted) {
    const how = await download(repo, f);
    const size = fs.statSync(path.join(OUT, repo, f)).size;
    console.log(`  ${how === 'kept' ? '=' : '+'} ${f} (${(size / 1048576).toFixed(1)} MB)`);
  }
}

const repos = process.argv.slice(2).filter((a) => !a.startsWith('-'));
let failed = 0;
for (const repo of repos.length ? repos : DEFAULTS) {
  console.log(`${repo}`);
  try {
    await fetchRepo(repo);
  } catch (e) {
    failed++;
    console.error(`  ! ${(e as Error).message}`);
  }
}
console.log(failed ? `\nDone with ${failed} failure(s). Models folder: ${OUT}` : `\nDone. Models folder: ${OUT}\nRestart Sullam to pick them up.`);
process.exit(failed ? 1 : 0);
