// The models Sullam downloads are pinned and checked (#583). models.lock.json gives each Transformers.js model's
// commit and every file's size and SHA-256; the voice for calls names each file's SHA-256 in
// server/voice/local/models.ts. Then scripts/fetch-models.ts against a stand-in for Hugging Face on this
// computer: it asks for the pinned commit, never main; a file with one byte changed is refused, named and not
// kept, whether it arrives that way or is already in the models folder. (The voice download's own refusal is in
// voice-ready-check.) Nothing is downloaded from the internet.
//   node --import tsx scripts/model-lock-check.mts
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

let failed = 0;
const check = (name: string, ok: boolean, info?: unknown) => {
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok || info === undefined ? '' : `  ${JSON.stringify(info).slice(0, 600)}`}`);
};
const HEX64 = /^[0-9a-f]{64}$/;

// ---- 1. Every file has a hash --------------------------------------------------------------------------------
const lock = JSON.parse(fs.readFileSync('models.lock.json', 'utf8')) as Record<string, { revision: string; files: Record<string, { size: number; sha256: string }> }>;
const repos = Object.entries(lock);
const unpinned = repos.filter(([, p]) => !/^[0-9a-f]{40}$/.test(p.revision || '')).map(([r]) => r);
const unhashed = repos.flatMap(([r, p]) => Object.entries(p.files || {}).filter(([, f]) => !HEX64.test(f.sha256 || '') || !Number.isInteger(f.size) || f.size <= 0).map(([f]) => `${r}/${f}`));
check('models.lock.json pins each model to a commit', repos.length >= 3 && !unpinned.length, unpinned);
check('… and gives every file a size and a SHA-256', !unhashed.length, unhashed);
check('… and each model has its ONNX weights in it', repos.every(([, p]) => Object.keys(p.files).some((f) => f.endsWith('.onnx'))), repos.map(([r, p]) => [r, Object.keys(p.files)]));

const { VOICE_MODELS } = await import('../server/voice/local/models.ts');
const voiceBad = VOICE_MODELS.filter((m) => !HEX64.test(m.sha256 || '') || !(m.bytes > 0)).map((m) => m.id);
check('every voice model the app downloads has a SHA-256 and a size', VOICE_MODELS.length === 4 && !voiceBad.length, voiceBad);
const moving = VOICE_MODELS.filter((m) => !/^https:\/\/github\.com\/k2-fsa\/sherpa-onnx\/releases\/download\//.test(m.url) && !/^https:\/\/huggingface\.co\/[^/]+\/[^/]+\/resolve\/[0-9a-f]{12,40}\//.test(m.url)).map((m) => m.url);
check('… each from a release or a Hugging Face commit, never main', !moving.length, moving);

// ---- 2. The fetch script against a stand-in ------------------------------------------------------------------
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sullam-model-lock-'));
const REV = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';
const served: Record<string, Buffer> = {
  'config.json': Buffer.from('{"model_type":"bert"}'),
  'onnx/model_quantized.onnx': crypto.randomBytes(40_000),
};
const pinOf = (b: Buffer) => ({ size: b.length, sha256: crypto.createHash('sha256').update(b).digest('hex') });
const testLock = path.join(tmp, 'models.lock.json');
fs.writeFileSync(testLock, JSON.stringify({ 'acme/tiny-embed': { revision: REV, files: Object.fromEntries(Object.entries(served).map(([f, b]) => [f, pinOf(b)])) } }));

const asked: string[] = [];
let changeOne = false;
const server = http.createServer((req, res) => {
  const url = decodeURIComponent(req.url || '/');
  asked.push(url);
  if (url === '/api/models/acme/loose') return void res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ siblings: Object.keys(served).map((rfilename) => ({ rfilename })) }));
  const m = /^\/acme\/(?:tiny-embed|loose)\/resolve\/([^/]+)\/(.+)$/.exec(url);
  const body = m && served[m[2]] ? Buffer.from(served[m[2]]) : null;
  if (!body) return void res.writeHead(404).end();
  if (changeOne && m![2].endsWith('.onnx')) body[body.length >> 1] ^= 1;
  res.writeHead(200, { 'content-type': 'application/octet-stream' }).end(body);
});
await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
const HUB = `http://127.0.0.1:${(server.address() as any).port}`;

// The script runs as its own process, as `npm run models:fetch` does; the stand-in answers from this one.
const fetchModels = (dir: string, ...args: string[]) =>
  new Promise<{ code: number | null; out: string }>((resolve) => {
    const p = spawn(process.execPath, ['--import', 'tsx', 'scripts/fetch-models.ts', ...args], { env: { ...process.env, HF_ENDPOINT: HUB, SULLAM_MODELS_DIR: dir, SULLAM_MODELS_LOCK: testLock, HF_TOKEN: '' }, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    p.stdout.setEncoding('utf8').on('data', (d) => (out += d));
    p.stderr.setEncoding('utf8').on('data', (d) => (out += d));
    p.on('close', (code) => resolve({ code, out }));
  });
const model = (dir: string) => path.join(dir, 'acme/tiny-embed/onnx/model_quantized.onnx');
const leftovers = (dir: string) => (fs.existsSync(path.join(dir, 'acme')) ? fs.readdirSync(path.join(dir, 'acme'), { recursive: true }).map(String).filter((f) => f.endsWith('.part')) : []);

const good = path.join(tmp, 'good');
const first = await fetchModels(good);
check('a pinned model is fetched and kept when every file matches', first.code === 0 && fs.readFileSync(model(good)).equals(served['onnx/model_quantized.onnx']) && /matches the pin/.test(first.out), first.out);
check('… from its commit, never from main', asked.length === 2 && asked.every((u) => u.startsWith(`/acme/tiny-embed/resolve/${REV}/`)), asked);
asked.length = 0;
const again = await fetchModels(good);
check('run again, it checks what is there and asks for nothing, so a month later it holds the same bytes', again.code === 0 && asked.length === 0 && /= onnx\/model_quantized\.onnx/.test(again.out), { asked, out: again.out });

changeOne = true;
const bad = path.join(tmp, 'bad');
const refused = await fetchModels(bad);
check('a file with one byte changed on the way is refused and named', refused.code === 1 && /acme\/tiny-embed\/onnx\/model_quantized\.onnx: the downloaded file does not match models\.lock\.json/.test(refused.out), refused.out);
check('… and nothing of it is kept, not even a part', !fs.existsSync(model(bad)) && !leftovers(bad).length, leftovers(bad));
changeOne = false;

const onDisk = fs.readFileSync(model(good));
onDisk[7] ^= 1;
fs.writeFileSync(model(good), onDisk);
const tampered = await fetchModels(good);
check('a file already in the models folder with one byte changed is refused, named, and left for a person to delete', tampered.code === 1 && /acme\/tiny-embed\/onnx\/model_quantized\.onnx is already in .* but is not the file pinned in models\.lock\.json\. Delete it/.test(tampered.out), tampered.out);

asked.length = 0;
const loose = await fetchModels(path.join(tmp, 'loose'), 'acme/loose');
check('a model not in the lock file is still fetched, from main, and the script says nothing checks it', loose.code === 0 && /not pinned in models\.lock\.json/.test(loose.out) && asked.some((u) => u.startsWith('/acme/loose/resolve/main/')), { out: loose.out, asked });

server.close();
fs.rmSync(tmp, { recursive: true, force: true });
console.log(failed ? `\n${failed} model-lock check(s) failed` : '\nmodel-lock-check: all passed');
process.exit(failed ? 1 : 0);
