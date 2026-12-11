// What stops the server and what does not. One failed background task or request must not take the
// server down for everyone, but a damaged data file must: every later request would fail one by one, and
// writing on into it can make the damage worse. Stopping lets a supervisor (systemd, Docker, the desktop
// app) start Sullam again cleanly. No imports, so a check can load it without opening a database.

// node:sqlite does not use SQLite's names: every error has code 'ERR_SQLITE_ERROR', and SQLite's own result
// code is in errcode, with its message in errstr. An extended code keeps the kind in its low byte
// (SQLITE_CORRUPT_INDEX is 779 = 11 + (3 << 8)).
const SQLITE_CORRUPT = 11;
const SQLITE_NOTADB = 26;

/**
 * True when an error says the database file is damaged (SQLite's CORRUPT, extended codes included) or is
 * not a database at all (NOTADB). An error that wraps one as its cause counts too. Disk full (13) and
 * every other SQLite error are left out: they can pass once the cause is fixed, so the server runs on.
 */
export function isFatalDbError(e: unknown): boolean {
  for (let x: any = e, depth = 0; x && typeof x === 'object' && depth < 5; x = x.cause, depth++) {
    if (x.code === 'ERR_SQLITE_ERROR' && typeof x.errcode === 'number') {
      const kind = x.errcode & 0xff;
      if (kind === SQLITE_CORRUPT || kind === SQLITE_NOTADB) return true;
    }
  }
  return false;
}

let stopping = false;

/**
 * For a damaged database: logs one plain line and stops the process with code 1, and returns true. For any
 * other error it does nothing and returns false. The stop waits a moment, so the answer to the request that
 * met the damage still goes out; a second damaged error meanwhile logs nothing more.
 */
export function stopIfDamagedDb(e: unknown, where = '', exit: (code: number) => void = (code) => process.exit(code)): boolean {
  if (!isFatalDbError(e)) return false;
  if (stopping) return true;
  stopping = true;
  let detail = '';
  for (let x: any = e, depth = 0; x && typeof x === 'object' && depth < 5 && !detail; x = x.cause, depth++) detail = typeof x.errstr === 'string' ? x.errstr : '';
  console.error(
    `[sullam] the database file is damaged${detail ? ` (${detail})` : ''}${where ? `, found at ${where}` : ''}: stopping so nothing more is written to it. ` +
      'Move sullam.db and its -wal and -shm files out of the data folder, copy the newest file from its backups folder in as sullam.db, then start Sullam again.',
  );
  setTimeout(() => exit(1), 100);
  return true;
}

/** The answer to a request that met a damaged database, in English and Arabic. */
export const DAMAGED_DB_ANSWER = {
  error: "Sullam's data file is damaged, so Sullam is stopping. It can be brought back from a backup.",
  error_ar: 'ملف بيانات سُلّم تالف، لذلك سيتوقف سُلّم. يمكن إرجاعه من نسخة احتياطية.',
};

/** process.on('uncaughtException'): logged, and the server keeps answering, unless nothing can be served. */
export function onUncaughtException(e: unknown) {
  if (stopIfDamagedDb(e, 'a background task')) return;
  console.error('[sullam] unexpected error:', e);
  // Nothing can be served without the port: stop, so the supervisor restarts cleanly.
  const code = (e as NodeJS.ErrnoException)?.code;
  if (code === 'EADDRINUSE' || code === 'EACCES') process.exit(1);
}

/** process.on('unhandledRejection'): a failed background task is logged and the server keeps answering. */
export function onUnhandledRejection(e: unknown) {
  if (stopIfDamagedDb(e, 'a background task')) return;
  console.error('[sullam] background task failed:', e);
}
