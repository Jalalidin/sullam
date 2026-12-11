// Keys found in the environment (server/providers/index.ts): every key on a new data folder's first start; a Grok
// or Gemini key on any later start that first sees it, so a call works without pasting the key; each key taken
// once, so a connection the person removed is not brought back; bootstrapModels off takes none.
// Several starts on one data folder, each in its own process, with made-up keys set on purpose. Nothing is called:
// a connection is only saved.
// Also the port and the public address (server/config.ts): whichever of PORT, SULLAM_PORT and server.port is used
// for listening is the port in the address built from it, and the start-up warnings name only what is certain.
// Usage: node --import tsx scripts/env-keys-check.mts
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const KEYS = ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'XAI_API_KEY', 'GEMINI_API_KEY'];

// ---- one start: boot, optionally remove a connection, print what is connected --------------------------------
if (process.argv[2] === '--start') {
  const { boot } = await import('../server/boot.ts');
  await boot({ quiet: true });
  const { listConnections, deleteConnection, saveConnection } = await import('../server/providers/store.ts');
  const { getSetting, setSetting } = await import('../server/db.ts');
  const { record } = await import('../server/ledger.ts');
  const remove = process.env.ENV_KEYS_REMOVE;
  if (remove) deleteConnection(remove);
  // As Settings → AI models removes one: the removal goes into the record.
  const removeLogged = process.env.ENV_KEYS_REMOVE_LOGGED;
  if (removeLogged) {
    deleteConnection(removeLogged);
    record({ actor: 'u_admin', actorType: 'user', action: 'models.connection.removed', subject: removeLogged, summary: 'Removed it.' });
  }
  // A data folder from before keys were marked taken.
  if (process.env.ENV_KEYS_FORGET_TAKEN) setSetting('models.envKeys', []);
  // The person's own connection to a provider, switched off.
  const own = process.env.ENV_KEYS_ADD_OWN;
  if (own) saveConnection({ id: `conn_own_${own}`, kind: own as any, name: 'Mine', apiKey: 'own-made-up-12345678', residency: 'global-cloud', maxClass: 'internal', enabled: false });
  const conns = listConnections(true).filter((c: any) => c.id.startsWith('conn_env_'));
  console.log('RESULT ' + JSON.stringify({ ids: conns.map((c: any) => c.id).sort(), keys: Object.fromEntries(conns.map((c: any) => [c.id, c.apiKey])), taken: getSetting('models.envKeys', []) }));
  process.exit(0);
}

// ---- the settings alone: the port, the public address and the start-up warnings about it -----------------------
if (process.argv[2] === '--config') {
  const { config, publicUrlWarnings } = await import('../server/config.ts');
  console.log('RESULT ' + JSON.stringify({ server: config.server, tenant: config.tenant.id, warnings: publicUrlWarnings(config.server) }));
  process.exit(0);
}

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'sullam-env-keys-'));
let failures = 0;
function check(label: string, ok: boolean, extra?: any) {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${!ok && extra !== undefined ? '  ' + JSON.stringify(extra).slice(0, 600) : ''}`);
}

/** One start on `dir` with exactly these keys in the environment (none from this shell). */
function start(keys: Record<string, string>, more: Record<string, string> = {}, dir = data) {
  const env: Record<string, string | undefined> = { ...process.env, SULLAM_DATA_DIR: dir, SULLAM_PACK_DIR: 'packs/demo-municipal', SULLAM_DEMO_FAST: '1', SULLAM_VOICE_AUTO_FETCH: '0', ...more };
  for (const k of KEYS) delete env[k];
  Object.assign(env, keys);
  const r = spawnSync(process.execPath, ['--import', 'tsx', fileURLToPath(import.meta.url), '--start'], { cwd: ROOT, env, encoding: 'utf8', timeout: 120_000 });
  const line = (r.stdout || '').split('\n').find((l) => l.startsWith('RESULT '));
  if (!line) throw new Error(`a start failed: ${(r.stderr || r.stdout || '').slice(-800)}`);
  return JSON.parse(line.slice(7)) as { ids: string[]; keys: Record<string, string>; taken: string[] };
}

const s1 = start({});
check('first start with no key: nothing connected, nothing taken', s1.ids.length === 0 && s1.taken.length === 0, s1);

const s2 = start({ GEMINI_API_KEY: 'gem-made-up-1111', OPENAI_API_KEY: 'oa-made-up-2222' });
check('a later start that first sees a Gemini key connects it', s2.ids.includes('conn_env_gemini') && s2.keys.conn_env_gemini === 'gem-made-up-1111', s2.ids);
check('…but not an OpenAI key, which is taken on the first start only', !s2.ids.includes('conn_env_openai'), s2.ids);
check('…and only the Gemini key is marked taken, by name', s2.taken.join() === 'GEMINI_API_KEY' && !JSON.stringify(s2.taken).includes('made-up'), s2.taken);

const s3 = start({ GEMINI_API_KEY: 'gem-made-up-1111' }, { ENV_KEYS_REMOVE: 'conn_env_gemini' });
check('the person removes the Gemini connection', !s3.ids.includes('conn_env_gemini'), s3.ids);
const s4 = start({ GEMINI_API_KEY: 'gem-made-up-3333', XAI_API_KEY: 'xai-made-up-4444' });
check('a removed connection stays removed, even with a new value for the key', !s4.ids.includes('conn_env_gemini'), s4.ids);
check('a Grok key seen for the first time is connected', s4.ids.includes('conn_env_xai') && s4.keys.conn_env_xai === 'xai-made-up-4444', s4.ids);

const fresh = fs.mkdtempSync(path.join(os.tmpdir(), 'sullam-env-keys-'));
const f1 = start({ ANTHROPIC_API_KEY: 'an-made-up-5555', GEMINI_API_KEY: 'gem-made-up-6666' }, {}, fresh);
check("a new data folder's first start takes every key", f1.ids.join() === 'conn_env_anthropic,conn_env_gemini' && f1.taken.sort().join() === 'ANTHROPIC_API_KEY,GEMINI_API_KEY', f1);

const off = fs.mkdtempSync(path.join(os.tmpdir(), 'sullam-env-keys-'));
fs.writeFileSync(path.join(off, 'config.yaml'), 'bootstrapModels: false\n');
const o1 = start({ GEMINI_API_KEY: 'gem-made-up-7777' }, { SULLAM_CONFIG: path.join(off, 'config.yaml') }, off);
const o2 = start({ GEMINI_API_KEY: 'gem-made-up-7777', XAI_API_KEY: 'xai-made-up-8888' }, { SULLAM_CONFIG: path.join(off, 'config.yaml') }, off);
check('bootstrapModels off: no key is taken, on the first start or later', o1.ids.length === 0 && o2.ids.length === 0 && o2.taken.length === 0, { o1, o2 });

// A data folder from before this change: a Grok key connected on its first start, removed later in Settings, and
// nothing marked taken. The removal in the record keeps it removed.
const old = fs.mkdtempSync(path.join(os.tmpdir(), 'sullam-env-keys-'));
const u1 = start({ XAI_API_KEY: 'xai-made-up-1212' }, { ENV_KEYS_REMOVE_LOGGED: 'conn_env_xai', ENV_KEYS_FORGET_TAKEN: '1' }, old);
const u2 = start({ XAI_API_KEY: 'xai-made-up-1212' }, {}, old);
check('a connection removed before keys were marked taken is not brought back', !u1.ids.includes('conn_env_xai') && u1.taken.length === 0 && !u2.ids.includes('conn_env_xai'), { u1, u2 });

// The person set Grok up themselves and switched it off: a key in the environment adds no second Grok.
const mine = fs.mkdtempSync(path.join(os.tmpdir(), 'sullam-env-keys-'));
start({}, { ENV_KEYS_ADD_OWN: 'xai' }, mine);
const m2 = start({ XAI_API_KEY: 'xai-made-up-3434', GEMINI_API_KEY: 'gem-made-up-5656' }, {}, mine);
check('a provider the person already set up (even switched off) gets no second connection from the environment', !m2.ids.includes('conn_env_xai') && m2.ids.includes('conn_env_gemini'), m2);

// ---- the port and the public address ------------------------------------------------------------------------
type Settings = { server: { port: number; host: string; publicUrl: string }; tenant: string; warnings: string[] };
/** Reads the settings with exactly these variables (none of the four below from this shell) and this config file. */
function settings(vars: Record<string, string>, file: { text?: string; path?: string } = {}): Settings {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sullam-env-config-'));
  const cfg = file.path || path.join(dir, 'config.yaml');
  if (!file.path) fs.writeFileSync(cfg, file.text || '');
  const env: Record<string, string | undefined> = { ...process.env, SULLAM_DATA_DIR: dir, SULLAM_CONFIG: cfg };
  for (const k of ['PORT', 'SULLAM_PORT', 'SULLAM_HOST', 'SULLAM_PUBLIC_URL', 'SULLAM_TENANT_ID']) delete env[k];
  Object.assign(env, vars);
  const r = spawnSync(process.execPath, ['--import', 'tsx', fileURLToPath(import.meta.url), '--config'], { cwd: ROOT, env, encoding: 'utf8', timeout: 60_000 });
  fs.rmSync(dir, { recursive: true, force: true });
  const line = (r.stdout || '').split('\n').find((l) => l.startsWith('RESULT '));
  if (!line) throw new Error(`reading the settings failed: ${(r.stderr || r.stdout || '').slice(-800)}`);
  return JSON.parse(line.slice(7));
}
// URL.port is '' for 80 on http and 443 on https, so this holds only for other ports, which are all the cases use.
const agree = (s: Settings) => Number(new URL(s.server.publicUrl).port) === s.server.port;

const p1 = settings({ SULLAM_PORT: '8080' });
check('SULLAM_PORT alone: Sullam listens on it and the public address uses it', p1.server.port === 8080 && p1.server.publicUrl === 'http://localhost:8080', p1.server);
const p2 = settings({ PORT: '9090', SULLAM_PORT: '8080' });
check('PORT and SULLAM_PORT both set: PORT wins, and the listening port and the address agree', p2.server.port === 9090 && agree(p2), p2.server);
const p3 = settings({ PORT: '7070' });
check('PORT alone: the listening port and the address agree', p3.server.port === 7070 && p3.server.publicUrl === 'http://localhost:7070', p3.server);
const p4 = settings({}, { text: 'server:\n  port: 5050\n' });
check('server.port in the config file: the listening port and the address agree', p4.server.port === 5050 && agree(p4), p4.server);
const p5 = settings({ SULLAM_PORT: '8080', SULLAM_PUBLIC_URL: 'https://sullam.example.lan' });
check('a public address that is set is kept as it is', p5.server.port === 8080 && p5.server.publicUrl === 'https://sullam.example.lan', p5.server);

const w1 = settings({ SULLAM_HOST: '0.0.0.0' });
check('listening for other computers with the localhost address: one warning that names SULLAM_PUBLIC_URL', w1.warnings.length === 1 && w1.warnings[0].includes('SULLAM_PUBLIC_URL'), w1.warnings);
const w2 = settings({});
check('this computer only (127.0.0.1) with the localhost address: no warning', w2.warnings.length === 0, w2.warnings);
const w3 = settings({ SULLAM_HOST: '0.0.0.0', SULLAM_PUBLIC_URL: 'http://sullam.example.lan:4310' });
check('listening for other computers with an address they can open: no warning', w3.warnings.length === 0, w3.warnings);
const w4 = settings({ SULLAM_HOST: '0.0.0.0', SULLAM_PUBLIC_URL: 'https://sullam.example.lan' });
check('an https address on another port (a proxy in front): no warning', w4.warnings.length === 0, w4.warnings);
const w5 = settings({ SULLAM_HOST: '0.0.0.0', SULLAM_PUBLIC_URL: 'https://sullam.example.lan:4310' });
check('an https address on the very port Sullam serves plain http on: one warning', w5.warnings.length === 1 && w5.warnings[0].includes('plain http'), w5.warnings);
const w6 = settings({ SULLAM_HOST: '0.0.0.0', SULLAM_PUBLIC_URL: 'http://0.0.0.0:4310' });
check('the listening address 0.0.0.0 as the public address: one warning, as it is not one people can open', w6.warnings.length === 1 && w6.warnings[0].includes('not one people can open'), w6.warnings);
const w7 = settings({ SULLAM_PUBLIC_URL: 'sullam.lan' });
const w8 = settings({ SULLAM_PUBLIC_URL: 'sullam.lan:4310' });
check('a public address without http:// is not a web address: one warning that names SULLAM_PUBLIC_URL', [w7, w8].every((w) => w.warnings.length === 1 && /is not a web address/.test(w.warnings[0]) && w.warnings[0].includes('SULLAM_PUBLIC_URL')), [w7.warnings, w8.warnings]);

// sullam.config.example.yaml copied as it is: no https address (whose Secure cookie plain http pages drop) and no
// sample organisation.
const ex = settings({}, { path: path.join(ROOT, 'sullam.config.example.yaml') });
check('the example config file copied as it is: a plain http address on its own port, and no sample organisation', ex.server.publicUrl.startsWith('http://') && agree(ex) && ex.tenant === 'demo', ex);

for (const d of [data, fresh, off, old, mine]) fs.rmSync(d, { recursive: true, force: true });
console.log(failures ? `\n${failures} check(s) failed` : '\nenv-keys-check: all passed');
process.exit(failures ? 1 : 0);
