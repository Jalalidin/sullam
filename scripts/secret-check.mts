// Sullam's own key out of the keychain (0.9.2, desktop/secret.mjs): a new install keeps it in a file only
// this account can read; a key still in the keychain is moved out once and never asked for again; a
// refused or failed move keeps the old copy; `"keychain": true` puts it back; an older data folder keeps
// its own key; the app reads the keychain without holding its start. Against a stand-in keychain: the
// real one is never touched.
//   node --import tsx scripts/secret-check.mts
import fs from 'node:fs';
import path from 'node:path';
import { loadSecret } from '../desktop/secret.mjs';

let passed = 0;
let failed = 0;
function ok(cond: unknown, label: string) {
  if (cond) {
    passed++;
    console.log(`PASS ${label}`);
  } else {
    failed++;
    console.error(`FAIL ${label}`);
  }
}
async function throws(fn: () => Promise<unknown>, re: RegExp, label: string) {
  try {
    await fn();
    ok(false, `${label} (did not throw)`);
  } catch (e) {
    ok(re.test((e as Error).message), `${label} (${(e as Error).message})`);
  }
}

const root = fs.mkdtempSync('/private/tmp/sullam-secret-check-');
let n = 0;
function profile() {
  const dir = path.join(root, `p${++n}`);
  fs.mkdirSync(path.join(dir, 'data'), { recursive: true });
  return { dir, dataDir: path.join(dir, 'data') };
}
// A stand-in keychain: counts every read and write, can refuse (the person chose Deny) or garble.
function keychain(opts: { refuse?: boolean; garble?: boolean } = {}) {
  const k = {
    reads: 0,
    writes: 0,
    async decrypt(b: Buffer) {
      k.reads++;
      if (opts.refuse) throw new Error('User canceled the operation.');
      const s = b.toString('utf8');
      if (!s.startsWith('sealed:')) throw new Error('not sealed');
      return opts.garble ? 'something else' : s.slice(7);
    },
    async encrypt(s: string) {
      k.writes++;
      return Buffer.from(`sealed:${s}`);
    },
  };
  return k;
}
const mode = (f: string) => fs.statSync(f).mode & 0o777;
const files = (dir: string) => fs.readdirSync(dir).filter((f) => f !== 'data').sort();

// 1. A new install: a key in a file, 0600, and the keychain never touched.
{
  const p = profile();
  const kc = keychain();
  const s1 = await loadSecret({ ...p, keychain: false, store: kc });
  ok(typeof s1 === 'string' && Buffer.from(s1, 'base64').length === 32, 'new: a 32-byte key');
  ok(mode(path.join(p.dir, 'secret.key')) === 0o600, 'new: secret.key is 0600');
  ok(kc.reads === 0 && kc.writes === 0, 'new: the keychain is never touched');
  const s2 = await loadSecret({ ...p, keychain: false, store: kc });
  ok(s2 === s1 && kc.reads === 0, 'new: the next start reads the same key from the file, no keychain');
  ok(files(p.dir).join() === 'secret.key', 'new: no temporary file left');
}

// 2. Moving out of the keychain: read once, file written, the sealed copy gone, then never again.
{
  const p = profile();
  fs.writeFileSync(path.join(p.dir, 'secret.bin'), 'sealed:old-key-123');
  const kc = keychain();
  const s1 = await loadSecret({ ...p, keychain: false, store: kc });
  ok(s1 === 'old-key-123', 'move: the same key as in the keychain (sealed API keys stay readable)');
  ok(kc.reads === 1 && kc.writes === 0, 'move: the keychain is read exactly once');
  ok(fs.readFileSync(path.join(p.dir, 'secret.key'), 'utf8') === 'old-key-123', 'move: the key is in secret.key');
  ok(mode(path.join(p.dir, 'secret.key')) === 0o600, 'move: secret.key is 0600');
  ok(!fs.existsSync(path.join(p.dir, 'secret.bin')), 'move: the keychain copy is removed');
  const s2 = await loadSecret({ ...p, keychain: false, store: kc });
  ok(s2 === 'old-key-123' && kc.reads === 1, 'move: later starts never read the keychain');
}

// 3. The person chose Deny (or macOS failed): nothing changes and the next start can try again.
{
  const p = profile();
  fs.writeFileSync(path.join(p.dir, 'secret.bin'), 'sealed:old-key-456');
  await throws(() => loadSecret({ ...p, keychain: false, store: keychain({ refuse: true }) }), /canceled/, 'deny: the error comes through');
  ok(fs.existsSync(path.join(p.dir, 'secret.bin')), 'deny: the keychain copy is kept');
  ok(!fs.existsSync(path.join(p.dir, 'secret.key')), 'deny: no key file is written');
  const s = await loadSecret({ ...p, keychain: false, store: keychain() });
  ok(s === 'old-key-456', 'deny: the next start moves it');
}

// 4. Back into the keychain with "keychain": true, and out again.
{
  const p = profile();
  fs.writeFileSync(path.join(p.dir, 'secret.key'), 'file-key-789', { mode: 0o600 });
  const kc = keychain();
  const s1 = await loadSecret({ ...p, keychain: true, store: kc });
  ok(s1 === 'file-key-789', 'back: the same key');
  ok(fs.readFileSync(path.join(p.dir, 'secret.bin'), 'utf8') === 'sealed:file-key-789', 'back: sealed in the keychain');
  ok(!fs.existsSync(path.join(p.dir, 'secret.key')), 'back: the file copy is removed');
  ok(mode(path.join(p.dir, 'secret.bin')) === 0o600, 'back: secret.bin is 0600');
  const s2 = await loadSecret({ ...p, keychain: true, store: kc });
  ok(s2 === 'file-key-789', 'back: read from the keychain');
  const s3 = await loadSecret({ ...p, keychain: false, store: kc });
  ok(s3 === 'file-key-789' && fs.existsSync(path.join(p.dir, 'secret.key')) && !fs.existsSync(path.join(p.dir, 'secret.bin')), 'back: and out again');
}

// 5. A new install in keychain mode seals a new key.
{
  const p = profile();
  const kc = keychain();
  const s = await loadSecret({ ...p, keychain: true, store: kc });
  ok(Buffer.from(String(s), 'base64').length === 32 && kc.writes === 1, 'keychain mode: a new key is sealed');
  ok(files(p.dir).join() === 'secret.bin', 'keychain mode: no key file, no temporary file');
}

// 6. An older data folder with its own key keeps it: nothing written, the keychain untouched.
{
  const p = profile();
  fs.writeFileSync(path.join(p.dataDir, '.secret.key'), 'data-folder-key');
  const kc = keychain();
  ok((await loadSecret({ ...p, keychain: false, store: kc })) === undefined, 'data key: the data folder keeps its own key');
  ok(files(p.dir).length === 0 && kc.reads + kc.writes === 0, 'data key: nothing written, keychain untouched');
}

// 7. A key that does not read back the same keeps the old copy; an empty key file is an error, not a new key.
{
  const p = profile();
  fs.writeFileSync(path.join(p.dir, 'secret.key'), 'file-key-000', { mode: 0o600 });
  await throws(() => loadSecret({ ...p, keychain: true, store: keychain({ garble: true }) }), /read back/, 'read-back: a garbled keychain is caught');
  ok(fs.readFileSync(path.join(p.dir, 'secret.key'), 'utf8') === 'file-key-000', 'read-back: the file copy is kept');
  const q = profile();
  fs.writeFileSync(path.join(q.dir, 'secret.key'), '  \n');
  await throws(() => loadSecret({ ...q, keychain: false, store: keychain() }), /empty/, 'empty: an empty key file is an error');
  ok(fs.readFileSync(path.join(q.dir, 'secret.key'), 'utf8') === '  \n', 'empty: the file is left as it was (never a new key over sealed data)');
}

// 8. The app reads the keychain without holding its start, and says when macOS is asking.
{
  const main = fs.readFileSync(path.join(import.meta.dirname, '..', 'desktop', 'main.mjs'), 'utf8');
  ok(!/safeStorage\.(decryptString|encryptString|isEncryptionAvailable)\(/.test(main), 'app: no blocking keychain call left in main.mjs');
  ok(/decryptStringAsync/.test(main) && /encryptStringAsync/.test(main), 'app: the keychain is read asynchronously');
  ok(/showWelcome\('keychain'/.test(main) && /dock\?\.bounce\('critical'\)/.test(main), 'app: a slow keychain shows the notice and bounces the Dock icon');
  ok(/readSettings\(\)\.keychain === true/.test(main), 'app: the keychain is used only when desktop.json asks for it');
  const page = fs.readFileSync(path.join(import.meta.dirname, '..', 'desktop', 'welcome.html'), 'utf8');
  const js = fs.readFileSync(path.join(import.meta.dirname, '..', 'desktop', 'welcome.js'), 'utf8');
  ok(/<main id="keychain"/.test(page) && /id="kc-last"/.test(page) && /'keychain'/.test(js), 'app: the welcome page has the notice');
}

fs.rmSync(root, { recursive: true, force: true });
console.log(`secret-check: ${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
