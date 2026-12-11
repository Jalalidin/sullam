// The secrets key moves from the data folder's .secret.key into SULLAM_SECRET without breaking what is
// stored (server/config.ts, server/key-check.ts). A model key is sealed with the file's key, then Sullam starts
// again (a fresh process on the same data folder) with each way of giving the key: base64:<the file>, the
// file's content as it is, and no SULLAM_SECRET all open it; any other SULLAM_SECRET stops the start with a
// message that names the setting, and changes nothing. A data folder from before the check value, a new data
// folder with a passphrase, and a passphrase that happens to start with "base64:" keep working.
// Usage: SULLAM_DEMO_FAST=1 node --import tsx scripts/secret-key-check.mts
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { dropProviderKeys } from './kit.mts';

const MODEL_KEY = 'sk-key-check-0123456789';

if (process.env.KEY_CHILD) {
  // One start of Sullam: save a model key (save) or read it back (read).
  const out: any = {};
  try {
    const { boot } = await import('../server/boot.ts');
    await boot({ quiet: true });
    const store = await import('../server/providers/store.ts');
    const id = process.env.KEY_CHILD === 'save' ? store.saveConnection({ kind: 'openai', name: 'Key check', apiKey: MODEL_KEY, enabled: false }).id : process.env.CONN_ID!;
    out.ok = true;
    out.id = id;
    out.key = store.getConnection(id)?.apiKey ?? null;
  } catch (e) {
    out.ok = false;
    out.name = (e as Error).name;
    out.message = (e as Error).message;
  }
  process.stdout.write('CHILD' + JSON.stringify(out));
  process.exit(0);
}

let failures = 0;
const check = (label: string, ok: boolean, extra?: any) => {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${!ok && extra !== undefined ? '  ' + JSON.stringify(extra).slice(0, 900) : ''}`);
};

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sullam-secret-key-'));
const start = (dataDir: string, mode: 'save' | 'read', secret?: string, more: Record<string, string> = {}) => {
  const env: NodeJS.ProcessEnv = dropProviderKeys({ ...process.env, KEY_CHILD: mode, SULLAM_DATA_DIR: dataDir, ...more });
  env.SULLAM_PACK_DIR ??= 'packs/demo-municipal';
  env.SULLAM_DEMO_FAST ??= '1';
  env.SULLAM_VOICE_AUTO_FETCH ??= '0';
  delete env.SULLAM_SECRET;
  delete env.SULLAM_SECRET_ACCEPT;
  if (secret !== undefined) env.SULLAM_SECRET = secret;
  const child = spawnSync(process.execPath, ['--import', 'tsx', new URL(import.meta.url).pathname], { env, encoding: 'utf8', timeout: 180_000 });
  const m = child.stdout.match(/CHILD(.*)$/s);
  return m ? JSON.parse(m[1]) : { ok: false, message: `no answer: ${child.stderr.slice(-600)}` };
};
/** What a failed start must leave as it was: the check value, the stored keys, the migrations and the backups. */
const snapshot = (dataDir: string) => {
  const d = new DatabaseSync(path.join(dataDir, 'sullam.db'));
  const s = JSON.stringify({
    check: d.prepare("SELECT value_json FROM settings WHERE key = 'secretKeyCheck'").get(),
    keys: d.prepare('SELECT id, api_key_sealed FROM connections ORDER BY id').all(),
    migrations: (d.prepare('SELECT COUNT(*) AS n FROM _migrations').get() as any).n,
    backups: fs.existsSync(path.join(dataDir, 'backups')) ? fs.readdirSync(path.join(dataDir, 'backups')).sort() : [],
  });
  d.close();
  return s;
};

// 1. A data folder with its own key file; a model key is sealed with it.
const dir = path.join(root, 'file');
const first = start(dir, 'save');
check('a new data folder starts with its own key file and keeps a model key', first.ok && first.key === MODEL_KEY && fs.existsSync(path.join(dir, '.secret.key')), first);
const fileKey = fs.readFileSync(path.join(dir, '.secret.key'), 'utf8').trim();
const id = first.id;
const checkValue = () => {
  const d = new DatabaseSync(path.join(dir, 'sullam.db'));
  const r = d.prepare("SELECT value_json FROM settings WHERE key = 'secretKeyCheck'").get() as any;
  d.close();
  return r?.value_json ?? null;
};
check('a check value is sealed in the settings', /^"v1:/.test(checkValue() || ''), checkValue());

// 2. Any other SULLAM_SECRET: the start stops, says which setting, and changes nothing.
const before = snapshot(dir);
const wrong = start(dir, 'read', 'a-vault-passphrase', { CONN_ID: id });
check('SULLAM_SECRET that is not the file’s key stops the start', !wrong.ok && wrong.name === 'SecretKeyMismatch', wrong);
check('the message names SULLAM_SECRET, the key file and the base64: way', /SULLAM_SECRET is set/.test(wrong.message || '') && /\.secret\.key/.test(wrong.message || '') && /SULLAM_SECRET=base64:/.test(wrong.message || '') && /Nothing was changed/.test(wrong.message || ''), wrong.message);
check('the message holds no key', !(wrong.message || '').includes(fileKey) && !(wrong.message || '').includes('a-vault-passphrase'), wrong.message);
check('the stopped start changed nothing (check value, stored keys, migrations, backups)', snapshot(dir) === before);

// 3. The file's key in SULLAM_SECRET, with "base64:" or as it is: everything stored still opens.
const b64 = start(dir, 'read', `base64:${fileKey}`, { CONN_ID: id });
check('SULLAM_SECRET=base64:<the file> starts and the model key still opens', b64.ok && b64.key === MODEL_KEY, b64);
const same = start(dir, 'read', fileKey, { CONN_ID: id });
check('SULLAM_SECRET=<the file’s content> starts and the model key still opens', same.ok && same.key === MODEL_KEY, same);
const back = start(dir, 'read', undefined, { CONN_ID: id });
check('back to the file alone: it still opens', back.ok && back.key === MODEL_KEY, back);

// 4. "base64:" with something that is not a 32-byte key.
const bad = start(dir, 'read', 'base64:not-a-key', { CONN_ID: id });
check('base64: with something that is not a key stops with that reason', !bad.ok && /not a 32-byte key/.test(bad.message || ''), bad);

// 5. A data folder from before the check value: what is stored is tried instead.
const dropCheck = () => {
  const d = new DatabaseSync(path.join(dir, 'sullam.db'));
  d.prepare("DELETE FROM settings WHERE key = 'secretKeyCheck'").run();
  d.close();
};
dropCheck();
const oldWrong = start(dir, 'read', 'a-vault-passphrase', { CONN_ID: id });
check('a data folder from before the check value: a wrong key still stops the start', !oldWrong.ok && oldWrong.name === 'SecretKeyMismatch' && /SULLAM_SECRET=base64:/.test(oldWrong.message || ''), oldWrong);
check('and records no check value with the wrong key', checkValue() === null);
const oldRight = start(dir, 'read', `base64:${fileKey}`, { CONN_ID: id });
check('with the right key it starts and records the check value', oldRight.ok && oldRight.key === MODEL_KEY && /^"v1:/.test(checkValue() || ''), oldRight);

// 6. A lost key: SULLAM_SECRET_ACCEPT=1 starts with the new key, and the next start needs no flag.
const lost = path.join(root, 'lost');
fs.cpSync(dir, lost, { recursive: true });
const accepted = start(lost, 'read', 'a-new-passphrase', { CONN_ID: id, SULLAM_SECRET_ACCEPT: '1' });
check('SULLAM_SECRET_ACCEPT=1 starts with a key that opens nothing stored', accepted.ok, accepted);
const afterAccept = start(lost, 'save', 'a-new-passphrase');
check('then that key is the data folder’s key', afterAccept.ok && afterAccept.key === MODEL_KEY, afterAccept);

// 7. A new data folder with a passphrase in SULLAM_SECRET works as before.
const pass = path.join(root, 'passphrase');
const p1 = start(pass, 'save', 'correct horse battery staple');
const p2 = start(pass, 'read', 'correct horse battery staple', { CONN_ID: p1.id });
check('a new data folder with a passphrase: it seals and opens across starts', p1.ok && p2.ok && p2.key === MODEL_KEY && !fs.existsSync(path.join(pass, '.secret.key')), { p1, p2 });
const p3 = start(pass, 'read', 'another passphrase', { CONN_ID: p1.id });
check('and another passphrase stops the start', !p3.ok && p3.name === 'SecretKeyMismatch' && /SULLAM_SECRET is not the key/.test(p3.message || ''), p3);

// 8. A passphrase that happens to start with "base64:" and holds 32 bytes: an install from before keeps it.
const odd = `base64:${crypto.randomBytes(32).toString('base64')}`;
const oddDir = path.join(root, 'odd');
fs.cpSync(dir, oddDir, { recursive: true });
{
  // As the earlier code stored it: everything sealed with the SHA-256 of the whole value, and no check value.
  const from = Buffer.from(fileKey, 'base64');
  const to = crypto.createHash('sha256').update(odd).digest();
  const reseal = (sealed: string) => {
    const [, iv, tag, enc] = sealed.split(':');
    const dc = crypto.createDecipheriv('aes-256-gcm', from, Buffer.from(iv, 'base64'));
    dc.setAuthTag(Buffer.from(tag, 'base64'));
    const plain = Buffer.concat([dc.update(Buffer.from(enc, 'base64')), dc.final()]);
    const iv2 = crypto.randomBytes(12);
    const c = crypto.createCipheriv('aes-256-gcm', to, iv2);
    const enc2 = Buffer.concat([c.update(plain), c.final()]);
    return ['v1', iv2.toString('base64'), c.getAuthTag().toString('base64'), enc2.toString('base64')].join(':');
  };
  const d = new DatabaseSync(path.join(oddDir, 'sullam.db'));
  d.prepare("DELETE FROM settings WHERE key = 'secretKeyCheck'").run();
  let moved = 0;
  for (const { name } of d.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all() as any[]) {
    for (const { name: col } of d.prepare(`PRAGMA table_info("${name}")`).all() as any[]) {
      if (name === 'ledger' || !/sealed|_json$/.test(col)) continue;
      for (const r of d.prepare(`SELECT rowid AS id, "${col}" AS v FROM "${name}" WHERE "${col}" LIKE '%v1:%'`).all() as any[]) {
        const v = String(r.v).replace(/v1:[A-Za-z0-9+/]{16}:[A-Za-z0-9+/]{22}==:[A-Za-z0-9+/]+={0,2}/g, (m) => {
          moved++;
          return reseal(m);
        });
        d.prepare(`UPDATE "${name}" SET "${col}" = ? WHERE rowid = ?`).run(v, r.id);
      }
    }
  }
  d.close();
  check('the earlier install’s secrets are sealed with the passphrase', moved > 0, moved);
}
const oddStart = start(oddDir, 'read', odd, { CONN_ID: id });
check('a passphrase that starts with "base64:" still opens what it sealed', oddStart.ok && oddStart.key === MODEL_KEY, oddStart);

fs.rmSync(root, { recursive: true, force: true });
console.log(failures ? `\n${failures} check(s) failed` : '\nsecret-key-check: all passed');
process.exit(failures ? 1 : 0);
