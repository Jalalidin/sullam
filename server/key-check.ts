// The secrets key must open what this data folder keeps. A key that does not (SULLAM_SECRET added to a
// data folder that has its own .secret.key, a different passphrase, a backup restored on another server)
// used to start anyway, and every model key, sign-in secret, connector token and mail password then failed
// one by one with "unable to authenticate data". Now a small check value is sealed in the settings the first
// time, and each start opens it before anything is changed: with the right key Sullam starts, with a wrong
// one it stops and says which setting to fix.
import fs from 'node:fs';
import { all, get, getSetting, setSetting } from './db.ts';
import { SECRET_KEYS, SECRET_SETTING, secretKeyFile, sealWith, unsealWith, useSecretKey, config } from './config.ts';

const SETTING = 'secretKeyCheck';
const CHECK_VALUE = 'sullam secrets key check';
/** SULLAM_SECRET_ACCEPT=1 starts with a key that opens nothing stored; the stored secrets must then be entered again. */
const ACCEPT = 'SULLAM_SECRET_ACCEPT';

/** Start-up stops with this: the message names the setting to change and says nothing was changed. */
export class SecretKeyMismatch extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SecretKeyMismatch';
  }
}

const opens = (key: Buffer, sealed: string, expect?: string) => {
  try {
    const plain = unsealWith(key, sealed);
    return plain !== null && (expect === undefined || plain === expect);
  } catch {
    return false;
  }
};

const tableExists = (name: string) => !!get("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?", name);
const q = (name: string) => `"${name.replace(/"/g, '""')}"`;
// iv (12 bytes) and tag (16 bytes) in base64, then the sealed text: seal() in config.ts.
const SEALED = /v1:[A-Za-z0-9+/]{16}:[A-Za-z0-9+/]{22}==:[A-Za-z0-9+/]+={0,2}/g;

/**
 * Sealed values already stored, for a data folder made before the check value existed: columns named
 * *sealed*, the settings and the connectors' definitions (which keep sealed values inside their JSON).
 */
function storedSealed(limit = 100): string[] {
  const found = new Set<string>();
  const tables = all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'");
  for (const { name } of tables) {
    const cols = all<{ name: string }>(`PRAGMA table_info(${q(name)})`);
    for (const col of cols) {
      const look = /sealed/i.test(col.name) || (name === 'settings' && col.name === 'value_json') || (name === 'connector_defs' && col.name === 'def_json');
      if (!look) continue;
      const rows = all<{ v: unknown }>(`SELECT ${q(col.name)} AS v FROM ${q(name)} WHERE ${q(col.name)} LIKE '%v1:%' LIMIT 200`);
      for (const r of rows) {
        for (const m of String(r.v).match(SEALED) || []) {
          found.add(m);
          if (found.size >= limit) return [...found];
        }
      }
    }
  }
  return [...found];
}

function mismatch(fileKeyOpens: boolean): SecretKeyMismatch {
  const file = secretKeyFile(config.dataDir);
  const fromEnv = SECRET_SETTING.set;
  // "base64:" with something that is not a key leaves only the passphrase reading of it.
  const base64Bad = SECRET_SETTING.base64 && SECRET_KEYS.length === 1;
  const lines = [`The secrets key does not match this data folder (${config.dataDir}): it cannot open the secrets stored here (model keys, sign-in secrets, connector tokens, mail passwords). Nothing was changed.`];
  if (base64Bad) lines.push(`SULLAM_SECRET starts with "base64:", but what follows is not a 32-byte key in base64. Copy the whole content of the .secret.key file after "base64:".`);
  else if (fileKeyOpens) lines.push(`SULLAM_SECRET is set, and ${file} holds the key they were sealed with. Unset SULLAM_SECRET, or set it to the file's key: SULLAM_SECRET=base64:<content of ${file}>.`);
  else if (fromEnv) lines.push('SULLAM_SECRET is not the key this data folder was set up with. Set it back to the earlier value (or base64:<content of the earlier .secret.key>).');
  else lines.push(`${file} is not the key this data folder was set up with. Put the earlier .secret.key back, or set SULLAM_SECRET to the key used before.`);
  lines.push(`If the earlier key is lost, start once with ${ACCEPT}=1 to use this key from now on, then enter the stored secrets again.`);
  return new SecretKeyMismatch(lines.join('\n'));
}

/**
 * Picks the key that opens what this data folder keeps, or throws SecretKeyMismatch. Reads only: call it
 * before the database is backed up or changed, and call record() once the settings table exists.
 */
export function checkSecretKey(): { source: string; record: () => void } {
  const stored = tableExists('settings') ? getSetting<string | null>(SETTING, null) : null;
  const evidence = stored ? [stored] : storedSealed();
  const expect = stored ? CHECK_VALUE : undefined;
  let pick = evidence.length ? SECRET_KEYS.findIndex((k) => evidence.some((s) => opens(k.key, s, expect))) : 0;
  let accepted = false;
  if (pick < 0) {
    if (process.env[ACCEPT] !== '1') {
      const file = secretKeyFile(config.dataDir);
      let fileKeyOpens = false;
      if (SECRET_SETTING.set) {
        try {
          const fileKey = Buffer.from(fs.readFileSync(file, 'utf8').trim(), 'base64');
          fileKeyOpens = fileKey.length === 32 && evidence.some((s) => opens(fileKey, s, expect));
        } catch {
          /* no file */
        }
      }
      throw mismatch(fileKeyOpens);
    }
    pick = 0;
    accepted = true;
  }
  useSecretKey(pick);
  const key = SECRET_KEYS[pick];
  return {
    source: accepted ? `${key.source}, accepted with ${ACCEPT}=1: secrets sealed with the earlier key must be entered again` : key.source,
    // A new check value when there was none, or when a new key was accepted.
    record: () => {
      if (!stored || accepted) setSetting(SETTING, sealWith(key.key, CHECK_VALUE));
    },
  };
}
