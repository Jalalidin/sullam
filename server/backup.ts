// Backups of Sullam's data (stage 6D): the database copied with VACUUM INTO and the stored files
// hard-linked beside it, once a day and before an update changes the database, the last seven kept in
// <data folder>/backups. Settings → Backups lists them, makes one now, saves a copy elsewhere and restores
// one. A restore is checked first (the copy opens, its activity record's chain holds), then applied when
// Sullam starts again (backup-restore.ts); the Mac app restarts its server by itself.
// Sealed secrets (keys, tokens) stay sealed in a copy: they open only with this installation's own key,
// which is not in the backup.
import { plainError } from './errors.ts';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { config } from './config.ts';
import { db, getSetting, setSetting } from './db.ts';
import { record, verifyRows } from './ledger.ts';
import { publish } from './events.ts';
import { requirePerm, type AppEnv } from './auth.ts';
import { DONE, MARKER, linkTree, stamp } from './backup-restore.ts';

export type Reason = 'daily' | 'update' | 'manual' | 'before-restore';
export interface Backup {
  name: string;
  at: string;
  reason: Reason;
  bytes: number;
  files: number;
}

const DAY = 86_400_000;
const NAME = /^sullam-(\d{8}-\d{9})-(daily|update|manual|before-restore)\.db$/;
const SPARE = 50 * 1024 * 1024;
export const backupDir = () => path.join(config.dataDir, 'backups');
const dbFile = () => path.join(config.dataDir, 'sullam.db');
const size = (p: string) => {
  try {
    return fs.statSync(p).size;
  } catch {
    return 0;
  }
};

export function listBackups(): Backup[] {
  let names: string[] = [];
  try {
    names = fs.readdirSync(backupDir()).filter((n) => NAME.test(n));
  } catch {
    return [];
  }
  return names
    .map((name) => {
      const [, at, reason] = NAME.exec(name)!;
      let side: any = {};
      try {
        side = JSON.parse(fs.readFileSync(path.join(backupDir(), name.replace(/\.db$/, '.json')), 'utf8'));
      } catch {
        /* no sidecar */
      }
      const iso = `${at.slice(0, 4)}-${at.slice(4, 6)}-${at.slice(6, 8)}T${at.slice(9, 11)}:${at.slice(11, 13)}:${at.slice(13, 15)}Z`;
      return { name, at: side.at || iso, reason: reason as Reason, bytes: size(path.join(backupDir(), name)), files: Number(side.files) || 0 };
    })
    .sort((a, b) => (a.name < b.name ? 1 : -1));
}

/** Free space on the disk that holds the data folder, or Infinity when the system does not say. */
function freeBytes(dir: string) {
  try {
    const s = fs.statfsSync(dir);
    return Number(s.bavail) * Number(s.bsize);
  } catch {
    return Infinity;
  }
}

function remove(name: string) {
  const base = path.join(backupDir(), name.replace(/\.db$/, ''));
  fs.rmSync(`${base}.db`, { force: true });
  fs.rmSync(`${base}.json`, { force: true });
  fs.rmSync(`${base}-files`, { recursive: true, force: true });
}

/** The newest `keep` backups stay; "before restore" copies are counted apart (the newest two stay). */
function prune() {
  const all = listBackups();
  const plain = all.filter((b) => b.reason !== 'before-restore');
  const undo = all.filter((b) => b.reason === 'before-restore');
  for (const b of plain.slice(config.backups.keep)) remove(b.name);
  for (const b of undo.slice(2)) remove(b.name);
}

export function makeBackup(reason: Exclude<Reason, 'before-restore'>, by: string | null = null): Backup | { skipped: string } {
  const dir = backupDir();
  fs.mkdirSync(dir, { recursive: true });
  const need = size(dbFile()) + size(dbFile() + '-wal');
  if (freeBytes(dir) < need * 2 + SPARE) {
    const skipped = 'There is not enough free space on this computer’s disk for a backup.';
    if (by) return { skipped };
    if (getSetting<string | null>('backup.skipNoted', null) !== new Date().toISOString().slice(0, 10)) {
      setSetting('backup.skipNoted', new Date().toISOString().slice(0, 10));
      record({ actor: 'system', actorType: 'system', action: 'backup.skipped', subject: 'backup', summary: skipped });
    }
    return { skipped };
  }
  const base = `sullam-${stamp()}-${reason}`;
  const file = path.join(dir, `${base}.db`);
  db.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`);
  const files = linkTree(path.join(config.dataDir, 'files'), path.join(dir, `${base}-files`));
  const at = new Date().toISOString();
  fs.writeFileSync(path.join(dir, `${base}.json`), JSON.stringify({ at, reason, files, by }));
  setSetting('backup.last', at);
  prune();
  const b: Backup = { name: `${base}.db`, at, reason, bytes: size(file), files };
  const words = { daily: 'the daily backup', update: 'a backup before an update', manual: 'a backup' }[reason];
  record({ actor: by || 'system', actorType: by ? 'user' : 'system', action: 'backup.made', subject: b.name, summary: `Sullam made ${words}: ${(b.bytes / 1024 / 1024).toFixed(1)} MB and ${files} stored file${files === 1 ? '' : 's'}.`, data: { reason, bytes: b.bytes, files } });
  publish('global', 'backup.changed', { name: b.name });
  return b;
}

/** A backup can be restored when its copy opens cleanly and its activity record's chain holds. */
export function verifyBackup(name: string): { ok: true; checked: number } | { ok: false; why: string } {
  if (!NAME.test(name)) return { ok: false, why: 'No such backup.' };
  const file = path.join(backupDir(), name);
  if (!fs.existsSync(file)) return { ok: false, why: 'No such backup.' };
  let b: DatabaseSync | null = null;
  try {
    b = new DatabaseSync(file, { readOnly: true });
    const q = b.prepare('PRAGMA quick_check').get() as any;
    if (q?.quick_check !== 'ok') return { ok: false, why: 'The copy is damaged.' };
    const v = verifyRows(b.prepare('SELECT * FROM ledger ORDER BY seq ASC').all() as any[]);
    if (!v.ok) return { ok: false, why: `The activity record in the copy is broken at entry ${v.brokenAt}.` };
    return { ok: true, checked: v.checked };
  } catch (e) {
    return { ok: false, why: `The copy cannot be opened: ${(e as Error).message}` };
  } finally {
    b?.close();
  }
}

/** Asks for a restore on the next start. The caller restarts Sullam. */
export function scheduleRestore(name: string, by: string) {
  const v = verifyBackup(name);
  if (!v.ok) return v;
  fs.writeFileSync(path.join(config.dataDir, MARKER), JSON.stringify({ name, by, at: new Date().toISOString() }));
  record({ actor: by, actorType: 'user', action: 'backup.restore_asked', subject: name, summary: `Asked to restore the backup of ${listBackups().find((b) => b.name === name)?.at.slice(0, 16).replace('T', ' ')} UTC; Sullam restarts to do it.`, data: { name } });
  return v;
}

/** After a restore was applied at start-up: the record says so (the restored copy's own record goes on). */
export function noteRestore() {
  const f = path.join(config.dataDir, DONE);
  if (!fs.existsSync(f)) return;
  try {
    const d = JSON.parse(fs.readFileSync(f, 'utf8'));
    record({ actor: d.by || 'system', actorType: d.by ? 'user' : 'system', action: 'backup.restored', subject: d.name, summary: `Restored the backup ${d.name}. What it replaced is kept as ${d.keep}.`, data: d });
  } catch {
    /* unreadable: nothing to record */
  }
  fs.rmSync(f, { force: true });
}

/** The first database of a new install has nothing to keep; an update to an existing one does. */
export function backupBeforeUpdate(pending: number) {
  if (!config.backups.on || !pending) return;
  try {
    const has = db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name = 'ledger'").get() as any;
    if (!has?.n) return;
    makeBackup('update');
  } catch (e) {
    console.error('[sullam] the backup before the update failed:', (e as Error).message);
  }
}

export function maybeDaily() {
  if (!config.backups.on) return;
  const last = getSetting<string | null>('backup.last', null);
  if (last && Date.now() - Date.parse(last) < DAY) return;
  try {
    makeBackup('daily');
  } catch (e) {
    console.error('[sullam] the daily backup failed:', (e as Error).message);
  }
}

/** Restarting is how a restore is applied: the process ends with 75, which the Mac app (and a service manager) restarts. */
export const RESTART_CODE = 75;
let restartHook: (() => void) | null = null;
export const onRestart = (fn: () => void) => (restartHook = fn);

export function backupRoutes() {
  const r = new Hono<AppEnv>();
  r.use('*', requirePerm('admin'));
  r.get('/', (c) =>
    c.json({
      backups: listBackups(),
      on: config.backups.on,
      keep: config.backups.keep,
      last: getSetting<string | null>('backup.last', null),
      folder: backupDir(),
      dataBytes: size(dbFile()),
      free: Number.isFinite(freeBytes(config.dataDir)) ? freeBytes(config.dataDir) : null,
      restartsItself: config.desktop,
    }),
  );
  r.post('/', (c) => {
    try {
      const b = makeBackup('manual', c.get('user').id);
      if ('skipped' in b) return c.json({ error: b.skipped }, 507);
      return c.json({ backup: b, backups: listBackups() });
    } catch (e) {
      return c.json({ error: `The backup failed. ${plainError(e, 'Try again.', 'backup')}` }, 500);
    }
  });
  r.post('/:name/restore', (c) => {
    const v = scheduleRestore(c.req.param('name'), c.get('user').id);
    if (!v.ok) return c.json({ error: v.why }, 400);
    // Answer first, then restart: the page shows what is happening and reconnects.
    setTimeout(() => restartHook?.(), 300);
    return c.json({ ok: true, restartsItself: config.desktop });
  });
  r.get('/:name/download', (c) => {
    const name = c.req.param('name');
    if (!NAME.test(name) || !fs.existsSync(path.join(backupDir(), name))) return c.json({ error: 'No such backup.' }, 404);
    record({ actor: c.get('user').id, actorType: 'user', action: 'backup.saved_elsewhere', subject: name, summary: `Saved a copy of the backup ${name} outside Sullam.` });
    return c.body(fs.readFileSync(path.join(backupDir(), name)), 200, { 'content-type': 'application/vnd.sqlite3', 'content-disposition': `attachment; filename="${name}"`, 'cache-control': 'no-store' });
  });
  return r;
}

export const feature = {
  id: 'backup',
  register(api: Hono<AppEnv>) {
    api.route('/admin/backups', backupRoutes());
  },
  start() {
    if (!config.backups.on) return;
    // Not during start-up itself: a minute later, then every half hour (one backup a day at most).
    setTimeout(maybeDaily, 60_000).unref();
    setInterval(maybeDaily, 30 * 60_000).unref();
  },
};
