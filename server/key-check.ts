// The secrets key must open what this data folder keeps. A key that does not (SULLAM_SECRET added to a
// data folder that has its own .secret.key, a different passphrase, a backup restored on another server)
// used to start anyway, and every model key, sign-in secret, connector token and mail password then failed
// one by one with "unable to authenticate data". Now a small check value is sealed in the settings the first
// time, and each start opens it before anything is changed: with the right key Sullam starts, with a wrong
// one it stops and says which setting to fix.
import path from 'node:path';
import { all, get, getSetting, setSetting } from './db.ts';
import { makeBackupAtStart } from './backup.ts';
import {
  SECRET_SETTING,
  config,
  fileKeyOpens,
  sealWithKey,
  secretKeyCount,
  secretKeyFile,
  secretKeyFingerprint,
  secretKeyOpens,
  secretKeySource,
  useSecretKey,
} from './config.ts';

const SETTING = 'secretKeyCheck';
const CHECK_VALUE = 'sullam secrets key check';
/**
 * SULLAM_SECRET_ACCEPT=<fingerprint> starts with a key that opens nothing stored, when the earlier key is lost.
 * It must be the fingerprint of that very key, printed in the mismatch message, so a value left in the
 * environment never accepts another wrong key later.
 */
const ACCEPT = 'SULLAM_SECRET_ACCEPT';
/** The exit code of a start stopped by a wrong key, so the desktop app can say so in its window. */
export const KEY_MISMATCH_CODE = 78;

/** Start-up stops with this: the message names the setting to change and says nothing was changed. */
export class SecretKeyMismatch extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SecretKeyMismatch';
  }
}

const tableExists = (name: string) => !!get("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?", name);
const q = (name: string) => `"${name.replace(/"/g, '""')}"`;
// iv (12 bytes) and tag (16 bytes) in base64, then the sealed text: seal() in config.ts.
const SEALED = /v1:[A-Za-z0-9+/]{16}:[A-Za-z0-9+/]{22}==:[A-Za-z0-9+/]+={0,2}/g;

/**
 * Every sealed value already stored, for a data folder made before the check value existed: columns named
 * *sealed*, the settings and the connectors' definitions (which keep sealed values inside their JSON). All of
 * them, not a sample: a folder that lost a key once may keep many stale values ahead of the working ones, and
 * this runs once per data folder.
 */
function storedSealed(): string[] {
  const found = new Set<string>();
  const tables = all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'");
  for (const { name } of tables) {
    const cols = all<{ name: string }>(`PRAGMA table_info(${q(name)})`);
    for (const col of cols) {
      const look = /sealed/i.test(col.name) || (name === 'settings' && col.name === 'value_json') || (name === 'connector_defs' && col.name === 'def_json');
      if (!look) continue;
      const rows = all<{ v: unknown }>(`SELECT ${q(col.name)} AS v FROM ${q(name)} WHERE ${q(col.name)} LIKE '%v1:%'`);
      for (const r of rows) for (const m of String(r.v).match(SEALED) || []) found.add(m);
    }
  }
  return [...found];
}

/**
 * The key that opens the most stored values. On a tie, `preferred` when it is among the best (the key the
 * code before this check used), else the first of them. -1 when no key opens any.
 */
export function pickByCount(counts: number[], preferred: number): number {
  const best = Math.max(0, ...counts);
  if (best === 0) return -1;
  return counts[preferred] === best ? preferred : counts.indexOf(best);
}

/** For the log when the stored values do not all open with the key picked: how many open with which. No key. */
function countsNote(counts: number[], none: number, total: number, pick: number): string | null {
  const others = counts.map((n, i) => ({ n, i })).filter((c) => c.i !== pick && c.n > 0);
  if (!others.length && !none) return null;
  const parts = [`${counts[pick]} open with ${secretKeySource(pick)}`, ...others.map((c) => `${c.n} with ${secretKeySource(c.i)}`)];
  if (none) parts.push(`${none} with none of these keys`);
  return `Of the ${total} secrets stored in this data folder, ${parts.join(', ')}. Using ${secretKeySource(pick)}: the other ${total - counts[pick]} must be entered again.`;
}

function mismatch(fileOpens: boolean, acceptGiven: boolean): SecretKeyMismatch {
  const file = secretKeyFile(config.dataDir);
  const fromEnv = SECRET_SETTING.set;
  // "base64:" with something that is not a key leaves only the passphrase reading of it.
  const base64Bad = SECRET_SETTING.base64 && secretKeyCount() === 1;
  const fp = secretKeyFingerprint(0);
  const lines = [`The secrets key does not match this data folder (${config.dataDir}): it cannot open the secrets stored here (model keys, sign-in secrets, connector tokens, mail passwords). Nothing was changed.`];
  if (config.desktop) {
    // The app passes the content of its own key file as SULLAM_SECRET: the person never set it and cannot.
    const appKey = path.join(path.dirname(config.dataDir), 'secret.key');
    if (fromEnv && fileOpens) lines.push(`The data folder's own key (${file}) opens them, but the app passed its key from ${appKey}. Quit Sullam, move ${appKey} aside, and open Sullam again.`);
    else if (fromEnv) lines.push(`The app's key file (${appKey}) is not the key this data folder was set up with: it was changed or replaced. Quit Sullam, put the earlier secret.key back at ${appKey}, and open Sullam again.`);
    else lines.push(`${file} is not the key this data folder was set up with. If the app's key file (${appKey}) is missing, put the earlier secret.key back there; if it is there, quit Sullam and open it again.`);
  } else if (base64Bad) lines.push(`SULLAM_SECRET starts with "base64:", but what follows is not a 32-byte key in base64. Copy the whole content of the .secret.key file after "base64:".`);
  else if (fileOpens) lines.push(`SULLAM_SECRET is set, and ${file} holds the key they were sealed with. Unset SULLAM_SECRET, or set it to the file's key: SULLAM_SECRET=base64:<content of ${file}>.`);
  else if (fromEnv) lines.push('SULLAM_SECRET is not the key this data folder was set up with. Set it back to the earlier value (or base64:<content of the earlier .secret.key>).');
  else lines.push(`${file} is not the key this data folder was set up with. Put the earlier .secret.key back, or set SULLAM_SECRET to the key used before.`);
  if (acceptGiven) lines.push(`${ACCEPT} is set, but not to this key's fingerprint (${fp}), so nothing was accepted.`);
  lines.push(
    config.desktop
      ? `If the earlier key is lost, quit Sullam and open it once from Terminal with ${ACCEPT}=${fp} set (for example: ${ACCEPT}=${fp} /Applications/Sullam.app/Contents/MacOS/Sullam) to use this key from now on, then enter the stored secrets again.`
      : `If the earlier key is lost, start once with ${ACCEPT}=${fp} (this key's fingerprint) to use this key from now on, then remove ${ACCEPT} and enter the stored secrets again.`,
  );
  return new SecretKeyMismatch(lines.join('\n'));
}

/**
 * Picks the key that opens what this data folder keeps, or throws SecretKeyMismatch. Reads only: call it
 * before the database is backed up or changed, and call record() once the settings table exists. `warnings`
 * are for the log and hold no key.
 */
export function checkSecretKey(): { source: string; warnings: string[]; record: () => void } {
  const stored = tableExists('settings') ? getSetting<string | null>(SETTING, null) : null;
  const acceptGiven = process.env[ACCEPT]?.trim() || '';
  const warnings: string[] = [];
  const n = secretKeyCount();
  const keys = Array.from({ length: n }, (_, i) => i);
  let evidence: string[];
  let pick: number;
  if (stored) {
    // The check value: only the right key opens it and finds the text.
    evidence = [stored];
    pick = keys.findIndex((i) => secretKeyOpens(i, stored, CHECK_VALUE));
  } else {
    // A data folder from before the check value: count what each key opens. A folder whose secrets were partly
    // entered again under a newer key holds both; the key that opens the most wins, and on a tie the key the
    // earlier code used (the passphrase, which is last, when SULLAM_SECRET is set).
    evidence = storedSealed();
    if (!evidence.length) pick = 0;
    else {
      const counts = keys.map(() => 0);
      let none = 0;
      for (const s of evidence) {
        let any = false;
        for (const i of keys) {
          if (!secretKeyOpens(i, s)) continue;
          counts[i]++;
          any = true;
        }
        if (!any) none++;
      }
      pick = pickByCount(counts, n - 1);
      const note = pick >= 0 ? countsNote(counts, none, evidence.length, pick) : null;
      if (note) warnings.push(note);
    }
  }
  let accepted = false;
  if (pick < 0) {
    if (acceptGiven.toLowerCase() !== secretKeyFingerprint(0)) {
      const expect = stored ? CHECK_VALUE : undefined;
      throw mismatch(SECRET_SETTING.set && evidence.some((s) => fileKeyOpens(s, expect)), !!acceptGiven);
    }
    pick = 0;
    accepted = true;
  } else if (acceptGiven) {
    warnings.push(`${ACCEPT} is no longer needed (this key opens what is stored), so it was ignored: remove it.`);
  }
  useSecretKey(pick);
  const source = secretKeySource(pick);
  return {
    source: accepted ? `${source}, accepted with ${ACCEPT}: secrets sealed with the earlier key must be entered again` : source,
    warnings,
    // A new check value when there was none, or when a new key was accepted. An accepted key replaces the
    // earlier check value, so a backup is made first: it keeps that value with everything it opens.
    record: () => {
      if (stored && accepted && config.backups.on) {
        try {
          makeBackupAtStart('manual');
        } catch (e) {
          console.error('[sullam] the backup before accepting a new secrets key failed:', (e as Error).message);
        }
      }
      if (!stored || accepted) setSetting(SETTING, sealWithKey(pick, CHECK_VALUE));
    },
  };
}
