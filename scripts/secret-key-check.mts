// The secrets key moves from the data folder's .secret.key into SULLAM_SECRET without breaking what is
// stored (server/config.ts, server/key-check.ts). A model key is sealed with the file's key, then Sullam starts
// again (a fresh process on the same data folder) with each way of giving the key: base64:<the file>, the
// file's content as it is, and no SULLAM_SECRET all open it; any other SULLAM_SECRET stops the start with a
// message that names the setting, and changes nothing. A data folder from before the check value, a new data
// folder with a passphrase, and a passphrase that happens to start with "base64:" keep working. A folder
// partly entered again under a newer key starts with the key that opens the most. SULLAM_SECRET_ACCEPT takes
// only the fingerprint of the key it accepts, so a value left set never accepts another wrong key. The server
// ends a wrong-key start with its own exit code, which the desktop app shows in its window.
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
  // ok: the start went through; key: the model key read back, or null when it does not open with the key in use.
  const out: any = {};
  try {
    const { boot } = await import('../server/boot.ts');
    await boot({ quiet: true });
    out.ok = true;
  } catch (e) {
    out.ok = false;
    out.name = (e as Error).name;
    out.message = (e as Error).message;
  }
  if (out.ok) {
    try {
      const store = await import('../server/providers/store.ts');
      out.id = process.env.KEY_CHILD === 'save' ? store.saveConnection({ kind: 'openai', name: 'Key check', apiKey: MODEL_KEY, enabled: false }).id : process.env.CONN_ID!;
      out.key = store.getConnection(out.id)?.apiKey ?? null;
    } catch (e) {
      out.key = null;
      out.readError = (e as Error).message;
    }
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
const childEnv = (dataDir: string, secret: string | undefined, more: Record<string, string>) => {
  const env: NodeJS.ProcessEnv = dropProviderKeys({ ...process.env, SULLAM_DATA_DIR: dataDir });
  env.SULLAM_PACK_DIR ??= 'packs/demo-municipal';
  env.SULLAM_DEMO_FAST ??= '1';
  env.SULLAM_VOICE_AUTO_FETCH ??= '0';
  delete env.SULLAM_SECRET;
  delete env.SULLAM_SECRET_ACCEPT;
  delete env.SULLAM_DESKTOP;
  if (secret !== undefined) env.SULLAM_SECRET = secret;
  return { ...env, ...more };
};
/** One start in a fresh process; `log` is what it wrote to stderr (the start-up warnings). */
const start = (dataDir: string, mode: 'save' | 'read', secret?: string, more: Record<string, string> = {}) => {
  const env = childEnv(dataDir, secret, { KEY_CHILD: mode, ...more });
  const child = spawnSync(process.execPath, ['--import', 'tsx', new URL(import.meta.url).pathname], { env, encoding: 'utf8', timeout: 180_000 });
  const m = child.stdout.match(/CHILD(.*)$/s);
  return { ...(m ? JSON.parse(m[1]) : { ok: false, message: `no answer: ${child.stderr.slice(-600)}` }), log: child.stderr || '' };
};
// The keys as the server makes them (server/config.ts), to seal values the way earlier installs did.
const SEALED_RE = /v1:[A-Za-z0-9+/]{16}:[A-Za-z0-9+/]{22}==:[A-Za-z0-9+/]+={0,2}/g;
const passphraseKey = (value: string) => crypto.createHash('sha256').update(value).digest();
const fingerprint = (key: Buffer) => crypto.scryptSync(key, 'sullam-key-fingerprint', 4).toString('hex');
const sealWith = (key: Buffer, plain: string) => {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return ['v1', iv.toString('base64'), c.getAuthTag().toString('base64'), enc.toString('base64')].join(':');
};
const openWith = (key: Buffer, sealed: string): string | null => {
  try {
    const [, iv, tag, enc] = sealed.split(':');
    const d = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64'));
    d.setAuthTag(Buffer.from(tag, 'base64'));
    return Buffer.concat([d.update(Buffer.from(enc, 'base64')), d.final()]).toString('utf8');
  } catch {
    return null;
  }
};
/** The stored secrets server/key-check.ts counts when there is no check value: the same columns, each value once. */
const storedValues = (d: DatabaseSync) => {
  const found = new Set<string>();
  for (const { name } of d.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all() as any[]) {
    for (const { name: col } of d.prepare(`PRAGMA table_info("${name}")`).all() as any[]) {
      if (!(/sealed/i.test(col) || (name === 'settings' && col === 'value_json') || (name === 'connector_defs' && col === 'def_json'))) continue;
      for (const r of d.prepare(`SELECT "${col}" AS v FROM "${name}" WHERE "${col}" LIKE '%v1:%'`).all() as any[]) {
        for (const m of String(r.v).match(SEALED_RE) || []) found.add(m);
      }
    }
  }
  return [...found];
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
check('the message gives this key’s fingerprint for SULLAM_SECRET_ACCEPT', (wrong.message || '').includes(`SULLAM_SECRET_ACCEPT=${fingerprint(passphraseKey('a-vault-passphrase'))}`), wrong.message);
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

// 6. A lost key: SULLAM_SECRET_ACCEPT=<the new key's fingerprint> starts with it, and only with it.
const lost = path.join(root, 'lost');
fs.cpSync(dir, lost, { recursive: true });
const newFp = fingerprint(passphraseKey('a-new-passphrase'));
const lostBefore = snapshot(lost);
const one = start(lost, 'read', 'a-new-passphrase', { CONN_ID: id, SULLAM_SECRET_ACCEPT: '1' });
check('SULLAM_SECRET_ACCEPT=1 accepts nothing: it must be the key’s fingerprint, which the message gives', !one.ok && one.name === 'SecretKeyMismatch' && (one.message || '').includes(`SULLAM_SECRET_ACCEPT=${newFp}`) && /not to this key's fingerprint/.test(one.message || ''), one);
check('and that start changed nothing', snapshot(lost) === lostBefore);
const accepted = start(lost, 'read', 'a-new-passphrase', { CONN_ID: id, SULLAM_SECRET_ACCEPT: newFp });
check('SULLAM_SECRET_ACCEPT=<the fingerprint> starts with a key that opens nothing stored', accepted.ok && accepted.key === null, accepted);
const lostBackups = fs.existsSync(path.join(lost, 'backups')) ? fs.readdirSync(path.join(lost, 'backups')) : [];
check('a backup keeps the earlier check value before the new one replaces it', lostBackups.some((n) => /-manual\.db$/.test(n)), lostBackups);
const afterAccept = start(lost, 'save', 'a-new-passphrase', { SULLAM_SECRET_ACCEPT: newFp });
check('then that key is the data folder’s key', afterAccept.ok && afterAccept.key === MODEL_KEY, afterAccept);
check('and SULLAM_SECRET_ACCEPT left set is ignored, with a word to remove it', /SULLAM_SECRET_ACCEPT is no longer needed/.test(afterAccept.log), afterAccept.log);
const lostAgain = snapshot(lost);
const typo = start(lost, 'read', 'a-new-passphrsae', { CONN_ID: afterAccept.id, SULLAM_SECRET_ACCEPT: newFp });
check('a different wrong key with SULLAM_SECRET_ACCEPT still set stops the start', !typo.ok && typo.name === 'SecretKeyMismatch' && /not to this key's fingerprint/.test(typo.message || ''), typo);
check('and changed nothing', snapshot(lost) === lostAgain);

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
      // By value, not rowid: some tables are WITHOUT ROWID.
      for (const r of d.prepare(`SELECT DISTINCT "${col}" AS v FROM "${name}" WHERE "${col}" LIKE '%v1:%'`).all() as any[]) {
        const v = String(r.v).replace(/v1:[A-Za-z0-9+/]{16}:[A-Za-z0-9+/]{22}==:[A-Za-z0-9+/]+={0,2}/g, (m) => {
          moved++;
          return reseal(m);
        });
        d.prepare(`UPDATE "${name}" SET "${col}" = ? WHERE "${col}" = ?`).run(v, r.v);
      }
    }
  }
  d.close();
  check('the earlier install’s secrets are sealed with the passphrase', moved > 0, moved);
}
const oddStart = start(oddDir, 'read', odd, { CONN_ID: id });
check('a passphrase that starts with "base64:" still opens what it sealed', oddStart.ok && oddStart.key === MODEL_KEY, oddStart);

// 9. A folder from before the check value, where SULLAM_SECRET held the file's content and the old code sealed
// with its SHA-256: secrets entered again since then are sealed with that passphrase key, the rest still with
// the file's key. The key that opens the most is used; on a tie, the passphrase key, as the old code did.
{
  const fileBytes = Buffer.from(fileKey, 'base64');
  const passKey = passphraseKey(fileKey);
  const mixed = (name: string, want: (file: number, pass: number) => { file: number; pass: number }) => {
    const to = path.join(root, name);
    fs.cpSync(dir, to, { recursive: true });
    const d = new DatabaseSync(path.join(to, 'sullam.db'));
    d.prepare("DELETE FROM settings WHERE key = 'secretKeyCheck'").run();
    // The model key was entered again under the passphrase key.
    const row = d.prepare('SELECT api_key_sealed AS v FROM connections WHERE id = ?').get(id) as any;
    d.prepare('UPDATE connections SET api_key_sealed = ? WHERE id = ?').run(sealWith(passKey, openWith(fileBytes, row.v)!), id);
    const values = storedValues(d);
    const has = { file: values.filter((v) => openWith(fileBytes, v) !== null).length, pass: values.filter((v) => openWith(passKey, v) !== null).length };
    const to2 = want(has.file, has.pass);
    let n = 0;
    const add = (key: Buffer, count: number) => {
      for (let i = 0; i < count; i++) d.prepare('INSERT INTO settings (key, value_json, updated_at) VALUES (?, ?, ?)').run(`keyCheckFiller${n++}`, JSON.stringify(sealWith(key, 'filler')), new Date().toISOString());
    };
    add(fileBytes, to2.file - has.file);
    add(passKey, to2.pass - has.pass);
    d.close();
    return to;
  };
  const most = mixed('mixed-most', (f) => ({ file: Math.max(f, 1), pass: Math.max(f, 1) + 2 }));
  const m1 = start(most, 'read', fileKey, { CONN_ID: id });
  check('mixed folder, more under the passphrase key: it is used and the model key entered again opens', m1.ok && m1.key === MODEL_KEY, m1);
  check('the log gives how many open with which key, and no key', /Of the \d+ secrets stored in this data folder, \d+ open with SULLAM_SECRET \(a passphrase\), \d+ with SULLAM_SECRET \(the key from /.test(m1.log) && !m1.log.includes(fileKey), m1.log);
  const m2 = start(most, 'read', fileKey, { CONN_ID: id });
  check('and the next start keeps that key (the check value)', m2.ok && m2.key === MODEL_KEY && !/Of the \d+ secrets/.test(m2.log), m2);
  const tie = mixed('mixed-tie', (f, p) => ({ file: Math.max(f, p), pass: Math.max(f, p) }));
  const t1 = start(tie, 'read', fileKey, { CONN_ID: id });
  check('mixed folder, as many under each key: the passphrase key, as the code before, and the model key opens', t1.ok && t1.key === MODEL_KEY, t1);
  const fileMost = mixed('mixed-file', (f, p) => ({ file: Math.max(f, p + 2), pass: p }));
  const f1 = start(fileMost, 'read', fileKey, { CONN_ID: id });
  check('mixed folder, more under the file’s key: that key is used and the log says what to enter again', f1.ok && f1.key === null && /must be entered again/.test(f1.log), f1);
}

// 10. The server ends a wrong-key start with its own exit code, and in the desktop app the message speaks of the
// app's key file (the person never set SULLAM_SECRET); the app shows it in its window, in English and Arabic.
{
  const repo = path.join(import.meta.dirname, '..');
  const appData = path.join(root, 'app');
  fs.mkdirSync(appData);
  fs.cpSync(pass, path.join(appData, 'data'), { recursive: true });
  const run = spawnSync(process.execPath, ['--import', 'tsx', path.join(repo, 'server', 'index.ts')], {
    cwd: repo,
    env: childEnv(path.join(appData, 'data'), 'another app key', { SULLAM_DESKTOP: '1', PORT: '0', SULLAM_HOST: '127.0.0.1' }),
    encoding: 'utf8',
    timeout: 180_000,
  });
  const keyCheck = fs.readFileSync(path.join(repo, 'server', 'key-check.ts'), 'utf8');
  check('a wrong key ends the server with exit code 78 and the message alone', run.status === 78 && /\[sullam\] The secrets key does not match/.test(run.stderr) && /KEY_MISMATCH_CODE = 78;/.test(keyCheck), { status: run.status, err: run.stderr.slice(-600) });
  check('in the desktop app it names the app’s key file and not SULLAM_SECRET', run.stderr.includes(`put the earlier secret.key back at ${path.join(appData, 'secret.key')}`) && !/SULLAM_SECRET(?!_ACCEPT)/.test(run.stderr), run.stderr.slice(-900));
  const main = fs.readFileSync(path.join(repo, 'desktop', 'main.mjs'), 'utf8');
  const welcome = fs.readFileSync(path.join(repo, 'desktop', 'welcome.js'), 'utf8');
  check(
    'the desktop app shows the key message in its window, in English and Arabic',
    /const KEY_MISMATCH_CODE = 78;/.test(main) && /code === KEY_MISMATCH_CODE \? keyMismatch\(\)/.test(main) && /if \(code === KEY_MISMATCH_CODE\)/.test(main) && /e\.messageAr =\s*'مفتاح سُلّم/.test(main) && /q\.get\('message_ar'\)/.test(welcome),
  );
}

fs.rmSync(root, { recursive: true, force: true });
console.log(failures ? `\n${failures} check(s) failed` : '\nsecret-key-check: all passed');
process.exit(failures ? 1 : 0);
