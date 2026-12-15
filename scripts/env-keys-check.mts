// Keys found in the environment (server/providers/index.ts): every key on a new data folder's first start; a Grok
// or Gemini key on any later start that first sees it, so a call works without pasting the key; each key taken
// once, so a connection the person removed is not brought back; bootstrapModels off takes none. The first model
// connected from a key becomes the default, so "Auto" answers with it, while the default is still the built-in
// offline model and no admin has chosen one; Confidential work still goes to the offline model.
// Several starts on one data folder, each in its own process, with made-up keys set on purpose. Nothing is called:
// a connection is only saved, and a request is only routed.
// Also the port and the public address (server/config.ts): whichever of PORT, SULLAM_PORT and server.port is used
// for listening is the port in the address built from it, and the start-up warnings name only what is certain.
// And the settings that were once read from the environment only (allow lists, embed origins, local connectors,
// the upload limit, the embedding model, the reading switches): the config file sets them too, the environment
// wins, and an upload limit that is not a number of 0 or more is 200 with one warning.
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
  const app = await boot({ quiet: true });
  const { listConnections, deleteConnection, saveConnection, listAliases, getAlias, saveAlias } = await import('../server/providers/store.ts');
  const { route } = await import('../server/providers/router.ts');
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
  // As Settings → AI models makes a model the default: the change goes into the record.
  const adminDefault = process.env.ENV_KEYS_ADMIN_DEFAULT;
  if (adminDefault) {
    const a = saveAlias({ ...getAlias(adminDefault)!, isDefault: true });
    record({ actor: 'u_admin', actorType: 'user', action: 'models.alias.updated', subject: a.id, summary: `Updated model name "${a.name}" → ${a.model} (default).`, data: a });
  }
  // As an admin adds a connection in Settings → AI models with its Default switch on, then removes it: both
  // through the routes, so the record holds what they write.
  if (process.env.ENV_KEYS_SHEET_DEFAULT) {
    const login = await app.fetch(new Request('http://x/api/auth/demo', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ userId: 'u_aisha' }) }));
    const cookie = (login.headers.get('set-cookie') || '').split(';')[0];
    const call = async (method: string, p: string, body?: any) => {
      const res = await app.fetch(new Request('http://x/api/models' + p, { method, headers: { 'content-type': 'application/json', cookie }, body: body === undefined ? undefined : JSON.stringify(body) }));
      if (res.status >= 400) throw new Error(`${method} ${p} → ${res.status} ${await res.text()}`);
      return res.json() as Promise<any>;
    };
    const made = await call('POST', '/connections', { kind: 'openai-compatible', name: 'In-house', baseUrl: 'http://llm.internal/v1', residency: 'client-network', maxClass: 'internal', alias: { name: 'In-house', model: 'default', purpose: 'agent', isDefault: true } });
    await call('DELETE', `/connections/${made.connection.id}`);
  }
  // A data folder from before env models became the default: the offline model is still the default, and no admin chose it.
  if (process.env.ENV_KEYS_AS_BEFORE) saveAlias({ ...getAlias('al_auto')!, isDefault: true });
  const conns = listConnections(true).filter((c: any) => c.id.startsWith('conn_env_'));
  const routed = (dataClass: string) => {
    try {
      return route({ purpose: 'agent', dataClass: dataClass as any }).connection.kind;
    } catch (e: any) {
      return `error: ${e.message}`;
    }
  };
  const def = listAliases().find((a: any) => a.purpose === 'agent' && a.isDefault);
  console.log(
    'RESULT ' +
      JSON.stringify({
        ids: conns.map((c: any) => c.id).sort(),
        keys: Object.fromEntries(conns.map((c: any) => [c.id, c.apiKey])),
        taken: getSetting('models.envKeys', []),
        default: def?.id || null,
        internal: routed('internal'),
        confidential: routed('confidential'),
      }),
  );
  process.exit(0);
}

// ---- the settings alone: the port, the public address and the start-up warnings about it -----------------------
if (process.argv[2] === '--config') {
  const { config, publicUrlWarnings } = await import('../server/config.ts');
  const { egressCheck } = await import('../server/integrations/egress.ts');
  const reach = Object.fromEntries(['llm.gateway.example.gov', 'other.example.gov', '169.254.169.254'].map((h) => [h, egressCheck(`https://${h}/v1`).ok]));
  const more = {
    maxUploadMb: config.maxUploadMb,
    maxChatImportMb: config.maxChatImportMb,
    egress: config.egress,
    egressAllow: config.egressAllow,
    personalHosts: config.personalHosts,
    linkAllow: config.linkAllow,
    embedOrigins: config.embedOrigins,
    embedModel: config.embedModel,
    mcpLocal: config.mcp.local,
    ocrOff: config.reading.ocrOff,
    speechOff: config.reading.speechOff,
    reach,
  };
  console.log('RESULT ' + JSON.stringify({ server: config.server, tenant: config.tenant.id, warnings: publicUrlWarnings(config.server), more }));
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
  const env: Record<string, string | undefined> = { ...process.env, SULLAM_DATA_DIR: dir, SULLAM_PACK_DIR: 'packs/demo-municipal', SULLAM_DEMO_FAST: '1', SULLAM_VOICE_AUTO_FETCH: '0', SULLAM_EGRESS: 'open', ...more };
  for (const k of KEYS) delete env[k];
  Object.assign(env, keys);
  const r = spawnSync(process.execPath, ['--import', 'tsx', fileURLToPath(import.meta.url), '--start'], { cwd: ROOT, env, encoding: 'utf8', timeout: 120_000 });
  const line = (r.stdout || '').split('\n').find((l) => l.startsWith('RESULT '));
  if (!line) throw new Error(`a start failed: ${(r.stderr || r.stdout || '').slice(-800)}`);
  return JSON.parse(line.slice(7)) as { ids: string[]; keys: Record<string, string>; taken: string[]; default: string | null; internal: string; confidential: string };
}

const s1 = start({});
check('first start with no key: nothing connected, nothing taken', s1.ids.length === 0 && s1.taken.length === 0, s1);
check('…and "Auto" stays the built-in offline model', s1.default === 'al_auto' && s1.internal === 'demo', s1);

const s2 = start({ GEMINI_API_KEY: 'gem-made-up-1111', OPENAI_API_KEY: 'oa-made-up-2222' });
check('a later start that first sees a Gemini key connects it', s2.ids.includes('conn_env_gemini') && s2.keys.conn_env_gemini === 'gem-made-up-1111', s2.ids);
check('…but not an OpenAI key, which is taken on the first start only', !s2.ids.includes('conn_env_openai'), s2.ids);
check('…and only the Gemini key is marked taken, by name', s2.taken.join() === 'GEMINI_API_KEY' && !JSON.stringify(s2.taken).includes('made-up'), s2.taken);

const s3 = start({ GEMINI_API_KEY: 'gem-made-up-1111' }, { ENV_KEYS_REMOVE: 'conn_env_gemini' });
check('the person removes the Gemini connection', !s3.ids.includes('conn_env_gemini'), s3.ids);
check('…Gemini had become the default; removing it hands "Auto" back to the offline model', s2.default === 'al_env_gemini' && s3.default === 'al_auto' && s3.internal === 'demo', { s2, s3 });
const s4 = start({ GEMINI_API_KEY: 'gem-made-up-3333', XAI_API_KEY: 'xai-made-up-4444' });
check('a removed connection stays removed, even with a new value for the key', !s4.ids.includes('conn_env_gemini'), s4.ids);
check('a Grok key seen for the first time is connected', s4.ids.includes('conn_env_xai') && s4.keys.conn_env_xai === 'xai-made-up-4444', s4.ids);
check('…and, with the offline model still the default, Grok becomes the default for Internal data', s4.default === 'al_env_xai' && s4.internal === 'xai' && s4.confidential === 'demo', s4);

const fresh = fs.mkdtempSync(path.join(os.tmpdir(), 'sullam-env-keys-'));
const f1 = start({ ANTHROPIC_API_KEY: 'an-made-up-5555', GEMINI_API_KEY: 'gem-made-up-6666' }, {}, fresh);
check("a new data folder's first start takes every key", f1.ids.join() === 'conn_env_anthropic,conn_env_gemini' && f1.taken.sort().join() === 'ANTHROPIC_API_KEY,GEMINI_API_KEY', f1);
check('…the first of them (Anthropic) is the default, and an Internal request goes to it', f1.default === 'al_env_anthropic' && f1.internal === 'anthropic', f1);
check('…a Confidential request still goes to the offline model, never the cloud', f1.confidential === 'demo', f1);
// The admin makes the offline model the default again; that choice is kept on every later start, also when a new key turns up.
const f2 = start({ ANTHROPIC_API_KEY: 'an-made-up-5555', GEMINI_API_KEY: 'gem-made-up-6666' }, { ENV_KEYS_ADMIN_DEFAULT: 'al_auto' }, fresh);
const f3 = start({ ANTHROPIC_API_KEY: 'an-made-up-5555', GEMINI_API_KEY: 'gem-made-up-6666', XAI_API_KEY: 'xai-made-up-9999' }, {}, fresh);
check("an admin's own choice of default is kept on restart, even with a new key", f2.default === 'al_auto' && f3.default === 'al_auto' && f3.internal === 'demo' && f3.ids.includes('conn_env_xai'), { f2, f3 });

// A data folder from before this change: Claude connected from the key, but the offline model still the default and
// no admin choice in the record. The next start with the key makes Claude the default.
const pre = fs.mkdtempSync(path.join(os.tmpdir(), 'sullam-env-keys-'));
const p1 = start({ ANTHROPIC_API_KEY: 'an-made-up-1313' }, { ENV_KEYS_AS_BEFORE: '1' }, pre);
const p2 = start({ ANTHROPIC_API_KEY: 'an-made-up-1313' }, {}, pre);
check('a data folder from before this change: the env model becomes the default on the next start', p1.default === 'al_auto' && p2.default === 'al_env_anthropic' && p2.internal === 'anthropic', { p1, p2 });

// An admin adds a model with the Default switch on in the add-connection sheet, then removes it. The default goes back
// to the offline model, and later starts keep it there: the admin has chosen a default before.
const sh = fs.mkdtempSync(path.join(os.tmpdir(), 'sullam-env-keys-'));
const h1 = start({ ANTHROPIC_API_KEY: 'an-made-up-1414' }, { ENV_KEYS_SHEET_DEFAULT: '1' }, sh);
const h2 = start({ ANTHROPIC_API_KEY: 'an-made-up-1414' }, {}, sh);
check("a default set with the add-connection sheet's Default switch counts as an admin's choice", h1.default === 'al_auto' && h2.default === 'al_auto' && h2.internal === 'demo', { h1, h2 });

const off = fs.mkdtempSync(path.join(os.tmpdir(), 'sullam-env-keys-'));
fs.writeFileSync(path.join(off, 'config.yaml'), 'bootstrapModels: false\n');
const o1 = start({ GEMINI_API_KEY: 'gem-made-up-7777' }, { SULLAM_CONFIG: path.join(off, 'config.yaml') }, off);
const o2 = start({ GEMINI_API_KEY: 'gem-made-up-7777', XAI_API_KEY: 'xai-made-up-8888' }, { SULLAM_CONFIG: path.join(off, 'config.yaml') }, off);
check('bootstrapModels off: no key is taken, on the first start or later', o1.ids.length === 0 && o2.ids.length === 0 && o2.taken.length === 0, { o1, o2 });
check('bootstrapModels off: "Auto" stays the offline model', o2.default === 'al_auto' && o2.internal === 'demo', o2);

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
type More = {
  maxUploadMb: number;
  maxChatImportMb: number;
  egress: string;
  egressAllow: string[];
  personalHosts: string[];
  linkAllow: string[];
  embedOrigins: string[];
  embedModel: string | null;
  mcpLocal: boolean | null;
  ocrOff: boolean;
  speechOff: boolean;
  reach: Record<string, boolean>;
};
type Settings = { server: { port: number; host: string; publicUrl: string }; tenant: string; warnings: string[]; more: More; stderr: string };
// The settings once read from the environment only; none of them comes from this shell.
const FILE_TOO = ['SULLAM_EGRESS', 'SULLAM_EGRESS_ALLOW', 'SULLAM_PERSONAL_HOSTS', 'SULLAM_LINK_ALLOW', 'SULLAM_EMBED_ORIGINS', 'SULLAM_EMBED_MODEL', 'SULLAM_MCP_LOCAL', 'SULLAM_MAX_UPLOAD_MB', 'SULLAM_MAX_CHAT_IMPORT_MB', 'SULLAM_OCR', 'SULLAM_SPEECH'];
/** Reads the settings with exactly these variables (none of those removed below comes from this shell) and this config file. */
function settings(vars: Record<string, string>, file: { text?: string; path?: string } = {}): Settings {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sullam-env-config-'));
  const cfg = file.path || path.join(dir, 'config.yaml');
  if (!file.path) fs.writeFileSync(cfg, file.text || '');
  const env: Record<string, string | undefined> = { ...process.env, SULLAM_DATA_DIR: dir, SULLAM_CONFIG: cfg };
  for (const k of ['PORT', 'SULLAM_PORT', 'SULLAM_HOST', 'SULLAM_PUBLIC_URL', 'SULLAM_TENANT_ID', ...FILE_TOO]) delete env[k];
  Object.assign(env, vars);
  const r = spawnSync(process.execPath, ['--import', 'tsx', fileURLToPath(import.meta.url), '--config'], { cwd: ROOT, env, encoding: 'utf8', timeout: 60_000 });
  fs.rmSync(dir, { recursive: true, force: true });
  const line = (r.stdout || '').split('\n').find((l) => l.startsWith('RESULT '));
  if (!line) throw new Error(`reading the settings failed: ${(r.stderr || r.stdout || '').slice(-800)}`);
  return { ...JSON.parse(line.slice(7)), stderr: r.stderr || '' };
}
// URL.port is '' for 80 on http and 443 on https, so this holds only for other ports, which are all the cases use.
const agree = (s: Settings) => Number(new URL(s.server.publicUrl).port) === s.server.port;

const port1 = settings({ SULLAM_PORT: '8080' });
check('SULLAM_PORT alone: Sullam listens on it and the public address uses it', port1.server.port === 8080 && port1.server.publicUrl === 'http://localhost:8080', port1.server);
const port2 = settings({ PORT: '9090', SULLAM_PORT: '8080' });
check('PORT and SULLAM_PORT both set: PORT wins, and the listening port and the address agree', port2.server.port === 9090 && agree(port2), port2.server);
const port3 = settings({ PORT: '7070' });
check('PORT alone: the listening port and the address agree', port3.server.port === 7070 && port3.server.publicUrl === 'http://localhost:7070', port3.server);
const port4 = settings({}, { text: 'server:\n  port: 5050\n' });
check('server.port in the config file: the listening port and the address agree', port4.server.port === 5050 && agree(port4), port4.server);
const port5 = settings({ SULLAM_PORT: '8080', SULLAM_PUBLIC_URL: 'https://sullam.example.lan' });
check('a public address that is set is kept as it is', port5.server.port === 8080 && port5.server.publicUrl === 'https://sullam.example.lan', port5.server);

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

// ---- settings that were once read from the environment only -----------------------------------------------------
const uploadWarnings = (s: Settings) => s.stderr.split('\n').filter((l) => /SULLAM_MAX_UPLOAD_MB|maxUploadMb/.test(l));
const up1 = settings({ SULLAM_MAX_UPLOAD_MB: 'abc' });
const up2 = settings({ SULLAM_MAX_UPLOAD_MB: '200MB' });
const up6 = settings({ SULLAM_MAX_UPLOAD_MB: '-5' });
check('an upload limit that is not a number of 0 or more ("abc", "200MB", "-5") is 200 MB', [up1, up2, up6].every((s) => s.more.maxUploadMb === 200), [up1, up2, up6].map((s) => s.more.maxUploadMb));
check('…with one warning that names SULLAM_MAX_UPLOAD_MB and the value', [up1, up2, up6].every((s) => uploadWarnings(s).length === 1 && uploadWarnings(s)[0].includes('SULLAM_MAX_UPLOAD_MB')) && uploadWarnings(up2)[0].includes('"200MB"'), [up1, up2, up6].map(uploadWarnings));
const up7 = settings({ SULLAM_MAX_UPLOAD_MB: '0.5' });
const up8 = settings({}, { text: 'maxUploadMb: 12.5\n' });
check('a fractional upload limit is kept as it is, as before ("0.5" in the environment, 12.5 in the file), with no warning', up7.more.maxUploadMb === 0.5 && up8.more.maxUploadMb === 12.5 && !uploadWarnings(up7).length && !uploadWarnings(up8).length, [up7.more.maxUploadMb, up8.more.maxUploadMb]);
const up9 = settings({}, { text: 'maxUploadMb: true\n' });
const up10 = settings({}, { text: 'maxUploadMb: [500]\n' });
check('maxUploadMb: true or [500] in the file is not read as a number: 200 with a warning', [up9, up10].every((s) => s.more.maxUploadMb === 200 && uploadWarnings(s).length === 1), [up9, up10].map((s) => [s.more.maxUploadMb, uploadWarnings(s)]));
const up3 = settings({}, { text: 'maxUploadMb: 500\n' });
const up4 = settings({ SULLAM_MAX_UPLOAD_MB: '300' }, { text: 'maxUploadMb: 500\n' });
const up5 = settings({}, { text: 'maxUploadMb: 1GB\n' });
check('maxUploadMb in the config file is used, and SULLAM_MAX_UPLOAD_MB wins over it', up3.more.maxUploadMb === 500 && up4.more.maxUploadMb === 300 && !uploadWarnings(up3).length && !uploadWarnings(up4).length, [up3.more.maxUploadMb, up4.more.maxUploadMb]);
check('a bad maxUploadMb in the file: 200, and the warning names the file key', up5.more.maxUploadMb === 200 && uploadWarnings(up5).length === 1 && uploadWarnings(up5)[0].includes('maxUploadMb'), uploadWarnings(up5));
check('no upload limit set anywhere: 200 MB and no warning', w2.more.maxUploadMb === 200 && !uploadWarnings(w2).length, w2.more.maxUploadMb);
// The chat import's own, smaller limit (Settings → General → Bring your chats), read the same way.
const importWarnings = (s: Settings) => s.stderr.split('\n').filter((l) => /SULLAM_MAX_CHAT_IMPORT_MB|maxChatImportMb/.test(l));
const ci1 = settings({}, { text: 'maxChatImportMb: 20\n' });
const ci2 = settings({ SULLAM_MAX_CHAT_IMPORT_MB: '10' }, { text: 'maxChatImportMb: 20\n' });
const ci3 = settings({ SULLAM_MAX_CHAT_IMPORT_MB: '50MB' });
check(
  'the chat import limit: 50 MB unless set, maxChatImportMb in the file is used, SULLAM_MAX_CHAT_IMPORT_MB wins, and "50MB" is 50 with one warning',
  w2.more.maxChatImportMb === 50 && !importWarnings(w2).length && ci1.more.maxChatImportMb === 20 && ci2.more.maxChatImportMb === 10 && !importWarnings(ci1).length && ci3.more.maxChatImportMb === 50 && importWarnings(ci3).length === 1,
  [w2, ci1, ci2, ci3].map((s) => [s.more.maxChatImportMb, importWarnings(s)]),
);

const LOCAL_ONLY = 'egress: local-only\n';
const eg0 = settings({}, { text: LOCAL_ONLY });
check('local-only with no allow list anywhere: an outside host is refused, as before', eg0.more.egressAllow.length === 0 && eg0.more.reach['llm.gateway.example.gov'] === false && eg0.more.reach['169.254.169.254'] === false, eg0.more);
const eg1 = settings({}, { text: LOCAL_ONLY + 'egressAllow: [llm.gateway.example.gov]\n' });
check("local-only: egressAllow in the config file allows that host, and only that host", eg1.more.reach['llm.gateway.example.gov'] === true && eg1.more.reach['other.example.gov'] === false && eg1.more.reach['169.254.169.254'] === false, eg1.more);
const eg2 = settings({ SULLAM_EGRESS_ALLOW: 'other.example.gov' }, { text: LOCAL_ONLY + 'egressAllow: [llm.gateway.example.gov]\n' });
check('SULLAM_EGRESS_ALLOW wins over the file: its host is allowed and the file\'s is not', eg2.more.egressAllow.join() === 'other.example.gov' && eg2.more.reach['other.example.gov'] === true && eg2.more.reach['llm.gateway.example.gov'] === false, eg2.more);
const eg3 = settings({}, { text: LOCAL_ONLY + 'egressAllow: "llm.gateway.example.gov, *.partner.example"\n' });
check('egressAllow as one comma-separated line reads the same as a list', eg3.more.egressAllow.join() === 'llm.gateway.example.gov,*.partner.example' && eg3.more.reach['llm.gateway.example.gov'] === true, eg3.more.egressAllow);
const eg4 = settings({}, { text: LOCAL_ONLY + 'egressAllow: 12\npersonalHosts: { a: b }\n' });
check('an allow list in the file that is not a list reads as empty: nothing more is allowed', eg4.more.egressAllow.length === 0 && eg4.more.personalHosts.length === 0 && eg4.more.reach['llm.gateway.example.gov'] === false, eg4.more);
const eg5 = settings({}, { text: LOCAL_ONLY + 'egressAllow: ["llm.gateway.example.gov, other.example.gov"]\n' });
check('an item of a YAML list is split on commas, as one line is', eg5.more.egressAllow.join() === 'llm.gateway.example.gov,other.example.gov' && eg5.more.reach['other.example.gov'] === true, eg5.more.egressAllow);

const FILE = [
  'personalHosts: [models.partner.example]',
  'linkAllow: [intranet.example, "*.wiki.example"]',
  'embedOrigins: ["https://leasing.example.com"]',
  'embedModel: Xenova/multilingual-e5-small',
  'mcp:',
  '  local: false',
  'reading:',
  '  ocr: off',
  '  speech: off',
].join('\n');
const fi1 = settings({}, { text: FILE });
check(
  'the other settings are read from the config file',
  fi1.more.personalHosts.join() === 'models.partner.example' &&
    fi1.more.linkAllow.join() === 'intranet.example,*.wiki.example' &&
    fi1.more.embedOrigins.join() === 'https://leasing.example.com' &&
    fi1.more.embedModel === 'Xenova/multilingual-e5-small' &&
    fi1.more.mcpLocal === false &&
    fi1.more.ocrOff &&
    fi1.more.speechOff,
  fi1.more,
);
const fi2 = settings({ SULLAM_PERSONAL_HOSTS: 'a.example', SULLAM_LINK_ALLOW: 'b.example', SULLAM_EMBED_ORIGINS: 'https://c.example', SULLAM_EMBED_MODEL: 'Xenova/other', SULLAM_MCP_LOCAL: '1', SULLAM_OCR: 'on' }, { text: FILE });
check(
  '…and the environment wins over each of them',
  fi2.more.personalHosts.join() === 'a.example' &&
    fi2.more.linkAllow.join() === 'b.example' &&
    fi2.more.embedOrigins.join() === 'https://c.example' &&
    fi2.more.embedModel === 'Xenova/other' &&
    fi2.more.mcpLocal === true &&
    !fi2.more.ocrOff &&
    fi2.more.speechOff,
  fi2.more,
);
check(
  'none of them set anywhere: empty lists, no pinned model, local connectors left to the desktop app, both engines as Admin chooses',
  w2.more.personalHosts.length === 0 && w2.more.linkAllow.length === 0 && w2.more.embedOrigins.length === 0 && w2.more.embedModel === null && w2.more.mcpLocal === null && !w2.more.ocrOff && !w2.more.speechOff,
  w2.more,
);
const fi3 = settings({ SULLAM_MCP_LOCAL: 'yes' }, { text: 'mcp:\n  local: "yes"\n' });
check('only "1" and "0" in the environment, and true or false in the file, decide local connectors', fi3.more.mcpLocal === null, fi3.more.mcpLocal);
const fi4 = settings({ SULLAM_MCP_LOCAL: 'false' }, { text: 'mcp:\n  local: true\n' });
const fi5 = settings({ SULLAM_MCP_LOCAL: 'off' }, { text: 'mcp:\n  local: true\n' });
check('SULLAM_MCP_LOCAL set to anything but 1 or 0 ("false", "off") wins over mcp.local: true in the file: left to the desktop app, as before', fi4.more.mcpLocal === null && fi5.more.mcpLocal === null, [fi4.more.mcpLocal, fi5.more.mcpLocal]);
const fi6 = settings({}, { text: 'reading:\n  ocr: false\n' });
check('reading.ocr: false (a YAML true or false, not the word off) switches text recognition off too, and only that', fi6.more.ocrOff && !fi6.more.speechOff, fi6.more);

for (const d of [data, fresh, pre, off, old, mine]) fs.rmSync(d, { recursive: true, force: true });
console.log(failures ? `\n${failures} check(s) failed` : '\nenv-keys-check: all passed');
process.exit(failures ? 1 : 0);
