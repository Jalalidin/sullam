// A restore asked for from Settings is applied here, when Sullam starts and before its data file is opened
// (stage 6D): the data file in use cannot be swapped while it is open. What is replaced is kept as a
// "before restore" backup, so a restore can itself be undone. No other module may be imported here:
// db.ts calls this before it opens the database.
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export const MARKER = 'restore-pending.json';
export const DONE = 'restore-done.json';
/** 20261126-191905653: the time to the millisecond, so two backups never share a name. */
export const stamp = (d = new Date()) => d.toISOString().replace(/[-:.]/g, '').replace('T', '-').slice(0, 18);

/** Copies a folder tree, hard-linking each file where the disk allows (a backup then costs no space). */
export function linkTree(from: string, to: string): number {
  if (!fs.existsSync(from)) return 0;
  let n = 0;
  for (const e of fs.readdirSync(from, { withFileTypes: true })) {
    const a = path.join(from, e.name);
    const b = path.join(to, e.name);
    if (e.isDirectory()) n += linkTree(a, b);
    else if (e.isFile()) {
      fs.mkdirSync(to, { recursive: true });
      try {
        fs.linkSync(a, b);
      } catch {
        fs.copyFileSync(a, b);
      }
      n++;
    }
  }
  return n;
}

const PAUSE_EVERY = 200;
const pause = () => new Promise<void>((r) => setImmediate(r));

/**
 * linkTree for a running server (the daily backup and "Back up now"): the same copy, but other work goes on
 * every few hundred files instead of waiting for the whole folder. A file removed while the folder is walked
 * is left out, not a failure.
 */
export async function linkTreeAsync(from: string, to: string, left = { n: PAUSE_EVERY }): Promise<number> {
  if (!fs.existsSync(from)) return 0;
  let n = 0;
  for (const e of fs.readdirSync(from, { withFileTypes: true })) {
    const a = path.join(from, e.name);
    const b = path.join(to, e.name);
    if (e.isDirectory()) n += await linkTreeAsync(a, b, left);
    else if (e.isFile()) {
      fs.mkdirSync(to, { recursive: true });
      try {
        fs.linkSync(a, b);
        n++;
      } catch {
        try {
          fs.copyFileSync(a, b);
          n++;
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
        }
      }
      if (--left.n <= 0) {
        left.n = PAUSE_EVERY;
        await pause();
      }
    }
  }
  return n;
}

export function applyPendingRestore(dataDir: string) {
  const marker = path.join(dataDir, MARKER);
  if (!fs.existsSync(marker)) return;
  let m: { name?: string; by?: string } = {};
  try {
    m = JSON.parse(fs.readFileSync(marker, 'utf8'));
  } catch {
    /* unreadable: treated as no name */
  }
  const dir = path.join(dataDir, 'backups');
  const src = m.name && /^sullam-[\w-]+\.db$/.test(m.name) ? path.join(dir, m.name) : '';
  if (!src || !fs.existsSync(src)) {
    fs.renameSync(marker, marker + '.failed');
    console.error(`[sullam] the backup to restore was not found (${m.name}); nothing was changed.`);
    return;
  }
  const dbFile = path.join(dataDir, 'sullam.db');
  const keep = `sullam-${stamp()}-before-restore`;
  fs.mkdirSync(dir, { recursive: true });
  if (fs.existsSync(dbFile)) {
    // Fold the write-ahead log in first, so the copy kept is whole.
    try {
      const d = new DatabaseSync(dbFile);
      d.exec('PRAGMA wal_checkpoint(TRUNCATE);');
      d.close();
    } catch {
      /* kept as it is */
    }
    fs.renameSync(dbFile, path.join(dir, `${keep}.db`));
    for (const x of ['-wal', '-shm']) fs.rmSync(dbFile + x, { force: true });
  }
  const files = path.join(dataDir, 'files');
  let kept = 0;
  if (fs.existsSync(files)) {
    kept = linkTree(files, path.join(dir, `${keep}-files`));
    fs.rmSync(files, { recursive: true, force: true });
  }
  fs.writeFileSync(path.join(dir, `${keep}.json`), JSON.stringify({ at: new Date().toISOString(), reason: 'before-restore', files: kept }));
  fs.copyFileSync(src, dbFile);
  const restored = linkTree(path.join(dir, src.slice(dir.length + 1).replace(/\.db$/, '-files')), files);
  fs.mkdirSync(files, { recursive: true });
  fs.writeFileSync(path.join(dataDir, DONE), JSON.stringify({ name: m.name, by: m.by || null, keep: `${keep}.db`, files: restored, at: new Date().toISOString() }));
  fs.rmSync(marker, { force: true });
  console.log(`[sullam] restored ${m.name}; what it replaced is kept as ${keep}.db.`);
}
