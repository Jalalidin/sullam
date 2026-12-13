/**
 * Download Transformers.js (ONNX) models into ./models for offline use.
 *
 *   npm run models:fetch                              # the models pinned in models.lock.json
 *   npm run models:fetch -- Xenova/bge-m3 ...         # specific repos (pinned ones are checked)
 *   HF_TOKEN=... npm run models:fetch -- <gated repo> # gated models (for example EmbeddingGemma)
 *   npm run models:fetch -- --pin [repo ...]          # pin a repo's current commit and hashes in models.lock.json
 *
 * A pinned model is downloaded from its commit, never from main, and each file must have the size and SHA-256
 * the lock file gives, so two fetches a month apart give the same bytes, and a mirror (HF_ENDPOINT) cannot
 * change them (#583). A file that does not match is refused and named; one already in the models folder is
 * checked too. A repo that is not pinned is fetched from main, with a line saying nothing checks it.
 *
 * Run this on a machine with internet access, then copy the models folder to the
 * installation. Sullam itself never downloads these at run time. The one exception is the voice for
 * calls on this computer (server/voice/local/models.ts), and only when an administrator presses
 * Download in Settings → General.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const HUB = process.env.HF_ENDPOINT || 'https://huggingface.co';
const OUT = path.resolve(process.env.SULLAM_MODELS_DIR || 'models');
const LOCK = path.resolve(process.env.SULLAM_MODELS_LOCK || 'models.lock.json');
const headers: Record<string, string> = process.env.HF_TOKEN ? { authorization: `Bearer ${process.env.HF_TOKEN}` } : {};

interface Pinned {
  revision: string;
  files: Record<string, { size: number; sha256: string }>;
}
type Lock = Record<string, Pinned>;
const readLock = (): Lock => (fs.existsSync(LOCK) ? JSON.parse(fs.readFileSync(LOCK, 'utf8')) : {});

// Small files every model folder needs.
const META = /^(config\.json|generation_config\.json|tokenizer\.json|tokenizer_config\.json|special_tokens_map\.json|preprocessor_config\.json|added_tokens\.json|normalizer\.json|sentencepiece\.bpe\.model|spiece\.model|vocab\.txt|merges\.txt|vocab\.json)$/;
// Preferred quantisation, best first. Matches what server/kb/embed.ts looks for.
const SUFFIXES = ['_quantized.onnx', '_int8.onnx', '_q4.onnx', '.onnx'];

const gated = (status: number) => (status === 401 || status === 403 ? ' (gated: set HF_TOKEN and accept the licence on Hugging Face)' : '');

async function listFiles(repo: string): Promise<string[]> {
  const res = await fetch(`${HUB}/api/models/${repo}`, { headers });
  if (!res.ok) throw new Error(`${repo}: model info returned ${res.status}${gated(res.status)}`);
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
const wantedOf = (files: string[]) => [...files.filter((f) => !f.includes('/') && META.test(f)), ...pickOnnx(files)];

/** The SHA-256 of a file already on disk. */
async function hashOf(file: string): Promise<string> {
  const h = crypto.createHash('sha256');
  await pipeline(fs.createReadStream(file), h);
  return h.digest('hex');
}

/** Downloads one file to dest. With a pin, its size and SHA-256 must match, or nothing is kept. */
async function download(repo: string, rev: string, file: string, pin?: { size: number; sha256: string }) {
  const dest = path.join(OUT, repo, file);
  const name = `${repo}/${file}`;
  if (fs.existsSync(dest) && fs.statSync(dest).size > 0) {
    if (pin && (fs.statSync(dest).size !== pin.size || (await hashOf(dest)) !== pin.sha256)) throw new Error(`${name} is already in ${OUT} but is not the file pinned in models.lock.json. Delete it to fetch it again.`);
    return 'kept';
  }
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const res = await fetch(`${HUB}/${repo}/resolve/${rev}/${file}`, { headers });
  if (!res.ok || !res.body) throw new Error(`${name}: ${res.status}${gated(res.status)}`);
  const tmp = dest + '.part';
  const h = crypto.createHash('sha256');
  let size = 0;
  const hashing = new Transform({
    transform(chunk: Buffer, _enc, done) {
      h.update(chunk);
      size += chunk.length;
      done(null, chunk);
    },
  });
  try {
    await pipeline(Readable.fromWeb(res.body as any), hashing, fs.createWriteStream(tmp));
    const sha = h.digest('hex');
    if (pin && (size !== pin.size || sha !== pin.sha256)) throw new Error(`${name}: the downloaded file does not match models.lock.json (${size} bytes, SHA-256 ${sha}; pinned ${pin.size} bytes, ${pin.sha256}). It was not kept.`);
    fs.renameSync(tmp, dest);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
  return 'fetched';
}

async function fetchRepo(repo: string, pinned?: Pinned) {
  const files = pinned ? Object.keys(pinned.files) : wantedOf(await listFiles(repo));
  if (!pinned) console.log('  (not pinned in models.lock.json: fetched from main, and nothing checks these bytes; --pin pins it)');
  if (!files.some((f) => f.endsWith('.onnx'))) throw new Error(`${repo}: no ONNX weights found (Sullam needs a Transformers.js / ONNX export)`);
  for (const f of files) {
    const how = await download(repo, pinned?.revision || 'main', f, pinned?.files[f]);
    const size = fs.statSync(path.join(OUT, repo, f)).size;
    console.log(`  ${how === 'kept' ? '=' : '+'} ${f} (${(size / 1048576).toFixed(1)} MB)${pinned ? ', matches the pin' : ''}`);
  }
}

/** --pin: the repo's current commit, the files Sullam takes from it and each one's size and SHA-256. */
async function pinRepo(repo: string): Promise<Pinned> {
  const info = await fetch(`${HUB}/api/models/${repo}/revision/main`, { headers });
  if (!info.ok) throw new Error(`${repo}: model info returned ${info.status}${gated(info.status)}`);
  const revision = ((await info.json()) as { sha: string }).sha;
  const tree = await fetch(`${HUB}/api/models/${repo}/tree/${revision}?recursive=1`, { headers });
  if (!tree.ok) throw new Error(`${repo}: file list returned ${tree.status}`);
  const entries = ((await tree.json()) as { type: string; path: string; size: number; oid: string; lfs?: { oid: string; size: number } }[]).filter((e) => e.type === 'file');
  const out: Pinned = { revision, files: {} };
  for (const f of wantedOf(entries.map((e) => e.path))) {
    const e = entries.find((x) => x.path === f)!;
    if (e.lfs) out.files[f] = { size: e.lfs.size, sha256: e.lfs.oid };
    else {
      // A small file kept in git has no SHA-256 in the listing: read it, and check it against its git id.
      const r = await fetch(`${HUB}/${repo}/resolve/${revision}/${f}`, { headers });
      const buf = Buffer.from(await r.arrayBuffer());
      const git = crypto.createHash('sha1').update(`blob ${buf.length}\0`).update(buf).digest('hex');
      if (!r.ok || git !== e.oid) throw new Error(`${repo}/${f}: what was read is not the file at ${revision}.`);
      out.files[f] = { size: buf.length, sha256: crypto.createHash('sha256').update(buf).digest('hex') };
    }
    console.log(`  ${f}: ${out.files[f].size} bytes, ${out.files[f].sha256}`);
  }
  return out;
}

const args = process.argv.slice(2);
const repos = args.filter((a) => !a.startsWith('-'));
const lock = readLock();
let failed = 0;
if (args.includes('--pin')) {
  for (const repo of repos.length ? repos : Object.keys(lock)) {
    console.log(`${repo}`);
    try {
      lock[repo] = await pinRepo(repo);
    } catch (e) {
      failed++;
      console.error(`  ! ${(e as Error).message}`);
    }
  }
  if (!failed) fs.writeFileSync(LOCK, JSON.stringify(Object.fromEntries(Object.entries(lock).sort(([a], [b]) => a.localeCompare(b))), null, 2) + '\n');
  console.log(failed ? `\n${failed} failure(s): ${LOCK} not changed.` : `\nPinned in ${LOCK}.`);
  process.exit(failed ? 1 : 0);
}
for (const repo of repos.length ? repos : Object.keys(lock)) {
  console.log(`${repo}`);
  try {
    await fetchRepo(repo, lock[repo]);
  } catch (e) {
    failed++;
    console.error(`  ! ${(e as Error).message}`);
  }
}
console.log(failed ? `\nDone with ${failed} failure(s). Models folder: ${OUT}` : `\nDone. Models folder: ${OUT}\nRestart Sullam to pick them up.`);
process.exit(failed ? 1 : 0);
