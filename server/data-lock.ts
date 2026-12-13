// One Sullam per data folder (#467). Two processes on one folder split the activity record's chain for good (every
// backup made after that is refused at restore) and run every schedule twice. server/index.ts imports this first, so
// the folder is held before anything opens it: a restore waiting for the next start, the database, the migrations and
// the start-up clean-up of interrupted work all come after. A second server finds the folder held and stops, before it
// changes anything, with a plain message naming the first.
//
// The hold is the operating system's lock on a file (SQLite's, on sullam.lock), not a file with a process id in it:
// the system lets go of it when the process ends, however it ends, so a crash leaves nothing stale to clear, and it
// holds between containers that share the folder. sullam.lock.json says which process holds it, for that message.
// The server's command line (npm run admin) takes no hold: it is meant to run beside a live Sullam.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { config } from './config.ts';

/** The exit code of a start refused because another Sullam holds the data folder (the desktop app says so in its window). */
export const IN_USE_CODE = 73;
export const LOCK_FILE = 'sullam.lock';
export const HOLDER_FILE = 'sullam.lock.json';
/** A Sullam that is still stopping (a restart, an update) has this long to let go before the new start gives up. */
const WAIT_MS = 5000;

let hold: DatabaseSync | null = null;

/** Holds the data folder for the rest of this process's life. False when another process holds it. */
export function holdDataFolder(dir: string, waitMs = WAIT_MS): boolean {
  if (hold) return true;
  const lock = new DatabaseSync(path.join(dir, LOCK_FILE));
  try {
    // The journal in memory: the file holds nothing worth keeping, so no second file sits beside it.
    lock.exec(`PRAGMA busy_timeout = ${Math.max(0, Math.round(waitMs))}; PRAGMA journal_mode = MEMORY; PRAGMA locking_mode = EXCLUSIVE;`);
    // In exclusive locking mode the lock a write takes is kept until the connection closes: at exit.
    lock.exec('BEGIN EXCLUSIVE; CREATE TABLE IF NOT EXISTS held (since TEXT); DELETE FROM held; INSERT INTO held VALUES (datetime()); COMMIT;');
  } catch (e) {
    lock.close();
    if (/locked|busy/i.test((e as Error).message)) return false;
    throw e;
  }
  hold = lock;
  const holder = { pid: process.pid, host: os.hostname(), port: config.server.port || null, since: new Date().toISOString() };
  try {
    fs.writeFileSync(path.join(dir, HOLDER_FILE), `${JSON.stringify(holder)}\n`);
  } catch {
    /* the message names "another Sullam process" instead */
  }
  return true;
}

/** What a refused start says: who holds the folder, why only one may, and what to do. */
export function inUseMessage(dir: string): string {
  let h: { pid?: number; host?: string; port?: number | null; since?: string } | null = null;
  try {
    h = JSON.parse(fs.readFileSync(path.join(dir, HOLDER_FILE), 'utf8'));
  } catch {
    h = null;
  }
  const who = h?.pid
    ? `Sullam process ${h.pid}${h.host && h.host !== os.hostname() ? ` on ${h.host}` : ''}${h.port ? ` (port ${h.port})` : ''}${h.since ? `, running since ${h.since}` : ''}`
    : 'another Sullam process';
  return (
    `Sullam did not start: the data folder ${dir} is already in use by ${who}. ` +
    'Only one Sullam can use a data folder at a time; two would split its activity record and run every schedule twice. ' +
    'Stop that one first, or give this one a data folder of its own (SULLAM_DATA_DIR). Nothing was changed.'
  );
}

// Taken on import, before server/index.ts imports anything that opens the folder. The message is written before the
// exit, which does not wait for an asynchronous write.
if (!holdDataFolder(config.dataDir)) {
  try {
    fs.writeSync(2, `[sullam] ${inUseMessage(config.dataDir)}\n`);
  } catch {
    /* nowhere to say it: the exit code still does */
  }
  process.exit(IN_USE_CODE);
}
