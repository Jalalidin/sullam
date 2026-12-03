// Shared bits for the voice spike: where the models are, reading the repo's recorded speech, and a
// small results table. Run every spike script from the repository root:
//   /opt/homebrew/opt/node@24/bin/node scripts/spike/voice/<script>.mjs
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(here, '../../..');
export const MODELS = path.join(ROOT, 'models/voice');
export const OUT = path.join(here, 'out');
fs.mkdirSync(OUT, { recursive: true });

const require = createRequire(import.meta.url);
export const sherpa = require('sherpa-onnx-node');

/** The one sub-folder an archive unpacked into (or the folder itself). */
export function modelDir(name) {
  const dir = path.join(MODELS, name);
  if (!fs.existsSync(dir)) throw new Error(`models/voice/${name} is missing: run sh scripts/spike/voice/fetch.sh`);
  const subs = fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory());
  return subs.length === 1 && !fs.readdirSync(dir).some((f) => f.endsWith('.onnx')) ? path.join(dir, subs[0].name) : dir;
}
export const has = (name) => fs.existsSync(path.join(MODELS, name));

/** A 16 kHz mono recording from scripts/fixtures as Float32 samples. */
export function fixture(name) {
  const w = sherpa.readWave(path.join(ROOT, 'scripts/fixtures', name));
  return { samples: w.samples, sampleRate: w.sampleRate, seconds: w.samples.length / w.sampleRate };
}

export const ms = (t0) => Math.round(performance.now() - t0);
export const mb = () => Math.round(process.memoryUsage().rss / 1048576);
export const sleep = (n) => new Promise((r) => setTimeout(r, n));
export const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.floor((s.length - 1) / 2)] : NaN;
};

/** Every result line also goes to out/results.jsonl, so the write-up quotes measured numbers only. */
export function report(step, what, value, pass, extra = {}) {
  const line = { at: new Date().toISOString(), step, what, value, pass, ...extra };
  fs.appendFileSync(path.join(OUT, 'results.jsonl'), JSON.stringify(line) + '\n');
  const mark = pass === undefined ? '    ' : pass ? 'PASS' : 'FAIL';
  console.log(`${mark}  ${step}  ${what}: ${typeof value === 'number' ? value : JSON.stringify(value)}${Object.keys(extra).length ? '  ' + JSON.stringify(extra) : ''}`);
}

export function writeWav(name, samples, sampleRate) {
  const file = path.join(OUT, name);
  sherpa.writeWave(file, { samples, sampleRate });
  return file;
}
