// Keys found in the environment (server/providers/index.ts): every key on a new data folder's first start; a Grok
// or Gemini key on any later start that first sees it, so a call works without pasting the key; each key taken
// once, so a connection the person removed is not brought back; bootstrapModels off takes none.
// Several starts on one data folder, each in its own process, with made-up keys set on purpose. Nothing is called:
// a connection is only saved.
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

for (const d of [data, fresh, off, old, mine]) fs.rmSync(d, { recursive: true, force: true });
console.log(failures ? `\n${failures} check(s) failed` : '\nenv-keys-check: all passed');
process.exit(failures ? 1 : 0);
