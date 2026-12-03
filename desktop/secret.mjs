// Sullam's own key (SULLAM_SECRET), which seals the API keys and tokens the server keeps.
//
// Up to 0.9.1 the key was itself sealed by the macOS keychain ("Sullam Safe Storage"). With a
// self-made signing certificate macOS asked for the Mac's password whenever a new build first read it,
// twice, and Sullam could not start until someone answered. From 0.9.2 the key is a file only this Mac
// account can read (secret.key, 0600), as the data folder's own key always was. A key still in the
// keychain is moved out once. `"keychain": true` in desktop.json puts it back in the keychain.
//
// `store` is the keychain: Electron's safeStorage in the app, a stand-in in scripts/secret-check.mts.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

function write(file, data) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, data, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

function readPlain(file) {
  const s = fs.readFileSync(file, 'utf8').trim();
  if (!s) throw new Error(`${path.basename(file)} is empty`);
  return s;
}

/**
 * The key, or undefined when the data folder keeps its own (.secret.key, from a data folder made
 * before the desktop app had a key of its own).
 * @param {{ dir: string, dataDir: string, keychain: boolean, store: { decrypt(b: Buffer): Promise<string>, encrypt(s: string): Promise<Buffer> } }} o
 */
export async function loadSecret({ dir, dataDir, keychain, store }) {
  const plain = path.join(dir, 'secret.key');
  const sealed = path.join(dir, 'secret.bin');
  if (keychain && fs.existsSync(sealed)) return store.decrypt(fs.readFileSync(sealed));
  if (!keychain && fs.existsSync(plain)) return readPlain(plain);

  let secret;
  if (keychain && fs.existsSync(plain)) secret = readPlain(plain);
  else if (!keychain && fs.existsSync(sealed)) secret = await store.decrypt(fs.readFileSync(sealed));
  else if (fs.existsSync(path.join(dataDir, '.secret.key'))) return undefined;
  else secret = crypto.randomBytes(32).toString('base64');
  if (!secret) throw new Error('the key in the keychain is empty');

  if (keychain) write(sealed, await store.encrypt(secret));
  else write(plain, secret);
  // The old copy goes only once the new one reads back the same.
  const back = keychain ? await store.decrypt(fs.readFileSync(sealed)) : readPlain(plain);
  if (back !== secret) throw new Error('the key did not read back the same');
  fs.rmSync(keychain ? plain : sealed, { force: true });
  return secret;
}
