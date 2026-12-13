// Calls out of the box: on an installation without the open-source voice, Automatic starts the basic
// call on this computer, and the voice arrives by itself (server/voice/local/autofetch.ts). Against a
// stand-in on this computer that serves tiny files in place of the real models: nothing is downloaded
// from the internet.
//   node --import tsx scripts/voice-ready-check.mts
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const repo = process.cwd();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sullam-voice-ready-'));
const data = path.join(tmp, 'data');
const models = path.join(tmp, 'models');
// The models folder holds only the dictation model, as the desktop app ships it.
fs.mkdirSync(models, { recursive: true });
const whisper = path.join(repo, 'models', 'onnx-community');
const hasWhisper = fs.existsSync(path.join(whisper, 'whisper-small', 'config.json'));
if (hasWhisper) fs.symlinkSync(whisper, path.join(models, 'onnx-community'));

let failed = 0;
const check = (name: string, ok: boolean, info?: unknown) => {
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok || info === undefined ? '' : `  ${JSON.stringify(info).slice(0, 600)}`}`);
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ---- the default for each kind of installation, read in a fresh process each ------------------------------
const autoFor = (env: Record<string, string>) =>
  execFileSync(process.execPath, ['--import', 'tsx', '-e', "import('./server/config.ts').then((m) => console.log(m.config.voiceFetch.auto))"], {
    env: { PATH: process.env.PATH || '', HOME: process.env.HOME || '', SULLAM_DATA_DIR: path.join(tmp, 'cfg'), ...env },
    encoding: 'utf8',
  }).trim();
check('the desktop app fetches the voice by itself by default', autoFor({ SULLAM_DESKTOP: '1' }) === 'true');
check('a server installation does not, by default', autoFor({}) === 'false');
check('the setting can turn it off on the desktop app', autoFor({ SULLAM_DESKTOP: '1', SULLAM_VOICE_AUTO_FETCH: '0' }) === 'false');

// Set before anything loads the server's settings.
process.env.SULLAM_DATA_DIR = data;
process.env.SULLAM_MODELS_DIR = models;
process.env.SULLAM_PACK_DIR ??= 'packs/demo-municipal';
process.env.SULLAM_DEMO_FAST ??= '1';
process.env.SULLAM_VOICE_AUTO_FETCH = '1';
process.env.SULLAM_VOICE_FETCH_DELAY_MS = '400';

// ---- the stand-in: the four files, as tiny archives laid out like the real ones ----------------------------
const { VOICE_MODELS } = await import('../server/voice/local/models.ts');
const files = path.join(tmp, 'serve');
fs.mkdirSync(files);
const nameOf = (url: string) => path.basename(new URL(url).pathname);
function makeArchive(m: (typeof VOICE_MODELS)[number], evil = false) {
  const work = fs.mkdtempSync(path.join(tmp, 'pack-'));
  for (const f of m.files) {
    fs.mkdirSync(path.dirname(path.join(work, m.inner, f)), { recursive: true });
    fs.writeFileSync(path.join(work, m.inner, f), 'x');
  }
  const out = path.join(files, (evil ? 'evil-' : '') + nameOf(m.url));
  if (evil) {
    fs.mkdirSync(path.join(work, 'up'), { recursive: true });
    fs.writeFileSync(path.join(work, 'outside.txt'), 'x');
    execFileSync('tar', ['-cjf', out, '-C', path.join(work, 'up'), `../outside.txt`, ...m.files.map((f) => `../${m.inner}/${f}`)]);
  } else execFileSync('tar', ['-cjf', out, '-C', work, m.inner]);
}
for (const m of VOICE_MODELS) {
  if (m.archive) makeArchive(m);
  else fs.writeFileSync(path.join(files, nameOf(m.url)), 'x');
}
makeArchive(VOICE_MODELS.find((m) => m.id === 'pocket')!, true);
// The download takes a file only with the SHA-256 it expects (#583). These are not the models, so their hashes
// are named here; a stand-in may do that, the real addresses may not.
const shaOfServed = (name: string) => crypto.createHash('sha256').update(fs.readFileSync(path.join(files, name))).digest('hex');
const hashes: Record<string, string> = Object.fromEntries(VOICE_MODELS.map((m) => [nameOf(m.url), shaOfServed(nameOf(m.url))]));
const nameHashes = (h: Record<string, string>) => (process.env.SULLAM_VOICE_MODELS_SHA256 = JSON.stringify(h));
nameHashes(hashes);

const asked: string[] = [];
let failPocketOnce = true;
let evilPocket = false;
let changedPocket = false;
const pocketFile = nameOf(VOICE_MODELS.find((m) => m.id === 'pocket')!.url);
const server = http.createServer((req, res) => {
  const name = decodeURIComponent((req.url || '/').slice(1));
  asked.push(name);
  if (name === pocketFile && failPocketOnce) {
    failPocketOnce = false;
    res.writeHead(500).end();
    return;
  }
  const file = path.join(files, (name === pocketFile && evilPocket ? 'evil-' : '') + name);
  if (!fs.existsSync(file)) return void res.writeHead(404).end();
  const body = fs.readFileSync(file);
  // One byte changed in the middle of the file, as a mirror or a man in the middle might.
  if (name === pocketFile && changedPocket) body[body.length >> 1] ^= 1;
  res.writeHead(200, { 'content-type': 'application/octet-stream' }).end(body);
});
await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
const port = (server.address() as any).port;

process.env.SULLAM_VOICE_MODELS_BASE = `http://127.0.0.1:${port}`; // read when each file is fetched

const { boot } = await import('../server/boot.ts');
const app = await boot({ quiet: true });
const { config } = await import('../server/config.ts');
const { listLedger } = await import('../server/ledger.ts');
const { setSetting } = await import('../server/db.ts');
const { startVoiceFetch, voiceSettings } = await import('../server/voice/call.ts');
const { downloadState, voiceModelDirs } = await import('../server/voice/local/models.ts');
const { releaseVoiceFetch } = await import('../server/voice/local/autofetch.ts');

const cookieOf = async (userId: string) => {
  const r = await app.fetch(new Request('http://x/api/auth/demo', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ userId }) }));
  return (r.headers.get('set-cookie') || '').split(';')[0];
};
const person = await cookieOf('u_omar');
const admin = await cookieOf('u_aisha');
const call = async (method: string, p: string, body?: unknown, who = person) => {
  const res = await app.fetch(new Request('http://x' + p, { method, headers: { cookie: who, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }));
  return { status: res.status, body: (await res.json().catch(() => null)) as any };
};
const until = async (ok: () => boolean, ms = 15_000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (ok()) return true;
    await sleep(50);
  }
  return ok();
};

if (!hasWhisper) {
  console.log('SKIP  the dictation model is not in models/onnx-community (npm run models:fetch)');
} else {
  // ---- a fresh installation: the basic call at once, the natural voice on its way ----------------------------
  const first = await call('GET', '/api/voice');
  check('a fresh installation can call at once, on the basic voice here', first.body.active === 'local' && first.body.local.models === false && first.body.local.basic === true, first.body.local);
  check('the page is told the natural voice is coming by itself', first.body.local.coming === true && first.body.autoFetch === true && first.body.local.room === true, first.body.local);
  const s1 = await call('POST', '/api/voice/session', {});
  check('Automatic starts the basic call and says the natural voice is coming', s1.status === 200 && s1.body.engine === 'local' && s1.body.stream === false && s1.body.basic === 'coming', s1.body);
  await call('POST', '/api/voice/end', { callId: s1.body.callId });

  // ---- the first attempt: three files arrive, the fourth fails --------------------------------------------
  await until(() => !!downloadState().error);
  check('it starts by itself a moment after the start, from the stand-in only', asked.length >= 4 && downloadState().auto === true, { asked, state: downloadState() });
  check('a failed file leaves the others in place and no voice yet', !voiceModelDirs() && fs.existsSync(path.join(data, 'models', 'voice', 'silero-vad', 'silero_vad.onnx')) && fs.existsSync(path.join(data, 'models', 'voice', 'smart-turn-v3.2', 'smart-turn-v3.2-cpu.onnx')), downloadState());

  // ---- the next start picks up only what is missing ----------------------------------------------------
  const before = asked.length;
  releaseVoiceFetch();
  startVoiceFetch();
  await until(() => !!voiceModelDirs() && !downloadState().running);
  const second = asked.slice(before);
  check('the next start fetches only the missing file', second.length === 1 && second[0] === pocketFile, second);
  const after = await call('GET', '/api/voice');
  check('once it is here, Automatic uses the natural voice', after.body.active === 'local' && after.body.local.models === true && after.body.local.basic === false && after.body.local.coming === false, after.body.local);
  check('the activity record says the voice was downloaded', listLedger({ action: 'voice.models.fetched', limit: 5 }).length === 1);
  check('the voice is in the data folder, so an update keeps it', voiceModelDirs()!.pocket.startsWith(path.join(data, 'models', 'voice')), voiceModelDirs());

  // ---- switched off: nothing by itself; the call offers to get it ----------------------------------------
  fs.rmSync(path.join(data, 'models', 'voice'), { recursive: true, force: true });
  check('only an administrator turns it off', (await call('PUT', '/api/voice', { autoFetch: false })).status === 403);
  const off = await call('PUT', '/api/voice', { autoFetch: false }, admin);
  const n1 = asked.length;
  startVoiceFetch();
  await sleep(900);
  const offView = await call('GET', '/api/voice');
  check('switched off, it does not start by itself', off.status === 200 && asked.length === n1 && offView.body.local.coming === false && offView.body.autoFetch === false, { asked: asked.slice(n1), coming: offView.body.local.coming });
  const s2 = await call('POST', '/api/voice/session', {});
  check('a call then offers to get the natural voice', s2.status === 200 && s2.body.basic === 'get', s2.body);
  await call('POST', '/api/voice/end', { callId: s2.body.callId });

  // ---- too little disk: not even when switched back on --------------------------------------------------
  const minFree = config.voiceFetch.minFreeGb;
  config.voiceFetch.minFreeGb = 1e9;
  await call('PUT', '/api/voice', { autoFetch: true }, admin);
  await sleep(2600);
  const low = await call('GET', '/api/voice');
  check('with too little disk it does not start, and the page says why', asked.length === n1 && low.body.local.room === false && low.body.local.coming === false, { asked: asked.slice(n1), local: low.body.local });
  config.voiceFetch.minFreeGb = minFree;

  // ---- an archive with a path that leaves its folder is refused --------------------------------------------
  // Its hash named as if it were the expected file, so the path check is what refuses it.
  evilPocket = true;
  nameHashes({ ...hashes, [pocketFile]: shaOfServed(`evil-${pocketFile}`) });
  await call('POST', '/api/voice/models/download', {}, admin);
  await until(() => !downloadState().running);
  check('an archive with a path that leaves its folder is refused', /leaves its folder/.test(downloadState().error || '') && !voiceModelDirs() && !fs.existsSync(path.join(data, 'models', 'voice', 'outside.txt')) && !fs.existsSync(path.join(data, 'models', 'outside.txt')), downloadState());
  evilPocket = false;
  nameHashes(hashes);

  // ---- a file with one byte changed is refused before it is unpacked, and named (#583) -----------------------
  changedPocket = true;
  await call('POST', '/api/voice/models/download', {}, admin);
  await until(() => !downloadState().running);
  const pocketDir = path.join(data, 'models', 'voice', VOICE_MODELS.find((m) => m.id === 'pocket')!.folder);
  const changedErr = downloadState().error || '';
  check('a voice model with one byte changed is refused, named, and nothing of it is unpacked', /does not match/.test(changedErr) && changedErr.includes(pocketFile) && !voiceModelDirs() && !fs.existsSync(path.join(pocketDir, VOICE_MODELS.find((m) => m.id === 'pocket')!.inner)), { error: changedErr, dirs: voiceModelDirs() });
  changedPocket = false;

  // ---- Gemini or Grok chosen without a key; and no speech model at all ----------------------------------------
  await call('PUT', '/api/voice', { engine: 'gemini' }, admin);
  const g = await call('POST', '/api/voice/session', {});
  check('Gemini chosen with no key says to add it or choose Automatic', g.status === 409 && g.body.reason === 'none' && /needs its key/.test(g.body.error), g.body);
  await call('PUT', '/api/voice', { engine: 'auto' }, admin);
  process.env.SULLAM_SPEECH = 'off';
  const none = await call('POST', '/api/voice/session', {});
  check('with no speech model at all, a call says what is missing', none.status === 409 && none.body.reason === 'none' && /Settings → Voice/.test(none.body.error), none.body);
  delete process.env.SULLAM_SPEECH;
}

// ---- the Gemini model name: a setting on the old one moves to the real one ------------------------------------
setSetting('voice', { ...voiceSettings(), liveModel: 'gemini-3.8-live' });
check('a saved setting on the old Gemini model name moves to the real one', voiceSettings().liveModel === 'gemini-3.1-flash-live-preview', voiceSettings().liveModel);

server.close();
fs.rmSync(tmp, { recursive: true, force: true });
console.log(failed ? `\n${failed} check(s) failed` : '\nvoice-ready-check: all passed');
process.exit(failed ? 1 : 0);
