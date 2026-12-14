// Backups of Sullam's data (stage 6D): the database copied and the stored files hard-linked beside it,
// once a day and before an update changes the database, the last seven kept in <data folder>/backups.
// While Sullam runs (the daily backup, "Back up now") the copy is made with node:sqlite's online backup a
// few pages at a time, so requests and live answers keep moving, then checked like a restore; on a Node
// without it (before 22.16) and while Sullam starts, with VACUUM INTO all at once. One backup is made at a
// time. Settings → Backups lists them, makes one now, saves a copy elsewhere and restores one. A restore
// is checked first (the copy opens, its activity record's chain holds), then applied when
// Sullam starts again (backup-restore.ts); the Mac app restarts its server by itself.
// Sealed secrets (keys, tokens) stay sealed in a copy: they open only with this installation's own key,
// which is not in the backup.
import { plainError } from './errors.ts';
import fs from 'node:fs';
import path from 'node:path';
import * as sqlite from 'node:sqlite';
import { DatabaseSync } from 'node:sqlite';
import { Worker } from 'node:worker_threads';
import { Hono } from 'hono';
import { config, DATA_CLASSES, type DataClass } from './config.ts';
import { all, db, getSetting, setSetting } from './db.ts';
import { record, verifyRows } from './ledger.ts';
import { publish } from './events.ts';
import { requirePerm, type AppEnv } from './auth.ts';
import { CLASS_INFO } from './providers/catalog.ts';
import { notify } from './notify.ts';
import type { Context, Next } from 'hono';
import { DONE, MARKER, linkTree, linkTreeAsync, stamp } from './backup-restore.ts';
import { afterRestore, restoreWords, type AfterRestore } from './backup-carry.ts';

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

/** A copy being made, and the files SQLite keeps beside it while it is open for writing. */
const PART_ENDS = ['', '-journal', '-wal', '-shm'];
const PART = /\.db\.part(?:-journal|-wal|-shm)?$/;

function remove(name: string) {
  const base = path.join(backupDir(), name.replace(/\.db$/, ''));
  fs.rmSync(`${base}.db`, { force: true });
  for (const end of PART_ENDS) fs.rmSync(`${base}.db.part${end}`, { force: true });
  fs.rmSync(`${base}.json`, { force: true });
  fs.rmSync(`${base}-files`, { recursive: true, force: true });
}

/** How long a "before restore" copy stays whatever else is made: it holds what a restore rolled back. */
export const UNDO_KEPT_DAYS = 30;

/**
 * The newest `keep` backups stay; "before restore" copies are counted apart: the newest two stay, and any
 * younger than UNDO_KEPT_DAYS, so no number of backups or restores pushes out what a restore replaced.
 */
function prune() {
  const all = listBackups();
  const plain = all.filter((b) => b.reason !== 'before-restore');
  const undo = all.filter((b) => b.reason === 'before-restore');
  for (const b of plain.slice(config.backups.keep)) remove(b.name);
  for (const b of undo.slice(2)) if (!(Date.now() - Date.parse(b.at) < UNDO_KEPT_DAYS * DAY)) remove(b.name);
  // A copy left half-made when Sullam stopped during a backup (one backup runs at a time, so none is under way now).
  for (const n of fs.readdirSync(backupDir())) if (PART.test(n)) remove(n.replace(PART, '.db'));
}

/** Room for a backup, and the name it gets; or why there is none (said once a day in the record when nobody asked). */
function prepare(reason: Exclude<Reason, 'before-restore'>, by: string | null): { dir: string; base: string } | { skipped: string } {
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
  return { dir, base: `sullam-${stamp()}-${reason}` };
}

const vacuumInto = (file: string) => db.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`);

function finish(reason: Exclude<Reason, 'before-restore'>, by: string | null, dir: string, base: string, files: number): Backup {
  const file = path.join(dir, `${base}.db`);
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

/**
 * A backup made while Sullam starts (before an update changes the database, before a new secrets key is
 * accepted): VACUUM INTO and the files linked all at once, which is fine before anyone is using Sullam.
 */
export function makeBackupAtStart(reason: 'update' | 'manual'): Backup | { skipped: string } {
  const p = prepare(reason, null);
  if ('skipped' in p) return p;
  vacuumInto(path.join(p.dir, `${p.base}.db`));
  const files = linkTree(path.join(config.dataDir, 'files'), path.join(p.dir, `${p.base}-files`));
  return finish(reason, null, p.dir, p.base, files);
}

type OnlineBackup = (source: DatabaseSync, file: string, options?: { rate?: number }) => Promise<number>;
/** node:sqlite's online backup, from Node 22.16 on (undefined before: VACUUM INTO is used then). */
const nodeBackup = (sqlite as unknown as { backup?: OnlineBackup }).backup;
export const onlineCopyAvailable = () => typeof nodeBackup === 'function';
let online = onlineCopyAvailable();
/** For checks: false copies with VACUUM INTO, as on a Node without the online backup; true goes back to what this Node has. */
export function setOnlineCopyForTests(on: boolean) {
  online = on && onlineCopyAvailable();
}
/** Pages copied per step (about 400 KB): each step is over in a millisecond or two, and the database's other work goes in between. */
const RATE = 100;
const pause = () => new Promise<void>((r) => setImmediate(r));

// PRAGMA quick_check reads the whole copy in one call (over a second for a few hundred MB), so it runs on a
// thread of its own. Plain JavaScript, so it needs nothing from Sullam.
const QUICK_CHECK = `const { parentPort, workerData } = require('node:worker_threads');
const { DatabaseSync } = require('node:sqlite');
let d = null;
try {
  d = new DatabaseSync(workerData, { readOnly: true });
  parentPort.postMessage({ ok: d.prepare('PRAGMA quick_check').get()?.quick_check === 'ok' });
} catch (e) {
  parentPort.postMessage({ error: String((e && e.message) || e) });
} finally {
  try { d?.close(); } catch {}
}`;

/** Far longer than the check of a 2 GB copy takes; a check still running then has stuck, and the backup fails. */
const CHECK_LIMIT_MS = 10 * 60_000;

function quickCheck(file: string): Promise<{ ok: true } | { ok: false; why: string }> {
  return new Promise((resolve) => {
    // No start-up options (this runs only where node:sqlite needs no flag), and its stderr is dropped: on
    // Node 22 it would only repeat that node:sqlite is experimental.
    const w = new Worker(QUICK_CHECK, { eval: true, workerData: file, execArgv: [], stderr: true });
    w.stderr.resume();
    // Only the first answer counts; a stuck check is stopped, so the next backup is not left waiting for it.
    const done = (r: { ok: true } | { ok: false; why: string }) => {
      clearTimeout(limit);
      resolve(r);
    };
    const limit = setTimeout(() => {
      done({ ok: false, why: 'The check of the copy took too long.' });
      void w.terminate();
    }, CHECK_LIMIT_MS);
    w.once('message', (m: { ok?: boolean; error?: string }) => done(m.error ? { ok: false, why: `The copy cannot be opened: ${m.error}` } : m.ok ? { ok: true } : { ok: false, why: 'The copy is damaged.' }));
    w.once('error', (e) => done({ ok: false, why: `The copy cannot be checked: ${e.message}` }));
    w.once('exit', () => done({ ok: false, why: 'The copy cannot be checked.' }));
  });
}

/** verifyBackup for a running server: the same two checks, the activity record read 500 entries at a time. */
async function verifyCopy(file: string): Promise<{ ok: true; checked: number } | { ok: false; why: string }> {
  const q = await quickCheck(file);
  if (!q.ok) return q;
  let b: DatabaseSync | null = null;
  try {
    b = new DatabaseSync(file, { readOnly: true });
    const part = b.prepare('SELECT * FROM ledger WHERE seq > ? ORDER BY seq ASC LIMIT 500');
    let after = 0;
    let checked = 0;
    let head: string | undefined;
    for (;;) {
      const rows = part.all(after) as any[];
      if (!rows.length) return { ok: true, checked };
      const v = verifyRows(rows, head);
      if (!v.ok) return { ok: false, why: `The activity record in the copy is broken at entry ${v.brokenAt}.` };
      checked += rows.length;
      head = v.head;
      after = Number(rows[rows.length - 1].seq);
      await pause();
    }
  } catch (e) {
    return { ok: false, why: `The copy cannot be opened: ${(e as Error).message}` };
  } finally {
    b?.close();
  }
}

/**
 * The copy made while Sullam runs, after node:sqlite's online backup has written it. Its pages are copied as
 * they are, so it can be larger than VACUUM INTO's.
 */
async function settleOnlineCopy(file: string) {
  // The copy keeps the data file's write-ahead-log mode; as a plain file (like VACUUM INTO's) it opens
  // read-only (the check, Save a copy elsewhere) without leaving -wal and -shm files in the backups folder.
  const c = new DatabaseSync(file);
  try {
    const mode = (c.prepare('PRAGMA journal_mode = DELETE').get() as any)?.journal_mode;
    if (mode !== 'delete') throw new Error('The copy could not be made a plain database file.');
  } finally {
    c.close();
  }
  const v = await verifyCopy(file);
  if (!v.ok) throw new Error(`The copy did not pass its check. ${v.why}`);
}

// One backup at a time: "Back up now" while the daily backup runs waits for it, then makes its own.
let line: Promise<unknown> = Promise.resolve();
let making = 0;
/** Whether a backup is being made, or waits for one that is. */
export const backupRunning = () => making > 0;

async function makeOne(reason: 'daily' | 'manual', by: string | null): Promise<Backup | { skipped: string }> {
  const p = prepare(reason, by);
  if ('skipped' in p) return p;
  // Made under a name the list does not show, and named as a backup only once the files are beside it:
  // a half-made one is never listed, saved elsewhere or restored.
  const file = path.join(p.dir, `${p.base}.db`);
  const useOnline = online;
  let files = 0;
  try {
    if (useOnline) await nodeBackup!(db, `${file}.part`, { rate: RATE });
    else vacuumInto(`${file}.part`);
    // The files straight after the copy, so they are the ones the copy points to (the check can take seconds).
    files = await linkTreeAsync(path.join(config.dataDir, 'files'), path.join(p.dir, `${p.base}-files`));
    if (useOnline) await settleOnlineCopy(`${file}.part`);
    fs.renameSync(`${file}.part`, file);
  } catch (e) {
    // Clean up what we can, but never let a file the stopped check still holds open (Windows) hide the real reason.
    try {
      remove(`${p.base}.db`);
    } catch (err) {
      console.error('[sullam] backup: could not clear a failed copy; it is removed at the next backup:', err);
    }
    throw e;
  }
  return finish(reason, by, p.dir, p.base, files);
}

/** The daily backup and "Back up now": made without holding up the rest of Sullam (see the top of this file). */
export function makeBackup(reason: 'daily' | 'manual', by: string | null = null): Promise<Backup | { skipped: string }> {
  making++;
  const run = line.then(() => makeOne(reason, by)).finally(() => making--);
  line = run.catch(() => {});
  return run;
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

/**
 * After a restore was applied at start-up: what was taken away since the backup stays taken away
 * (backup-carry.ts), the record says what the restore rolled back and undid (the restored copy's own record
 * goes on), and every administrator is told.
 */
export function noteRestore() {
  const f = path.join(config.dataDir, DONE);
  if (!fs.existsSync(f)) return;
  let d: any = {};
  try {
    d = JSON.parse(fs.readFileSync(f, 'utf8'));
  } catch {
    /* unreadable: the sessions still end, and the record says what it can */
  }
  const keep = typeof d.keep === 'string' && NAME.test(d.keep) ? d.keep : '';
  let after: AfterRestore;
  try {
    after = afterRestore(keep ? path.join(backupDir(), keep) : '');
  } catch (e) {
    console.error('[sullam] after the restore, what was taken away since the backup could not all be kept away:', (e as Error).message);
    after = { carried: { sessions: 0, tokens: 0, phones: 0, subscriptions: 0, telegram: 0, passwords: 0, webAddresses: 0, removed: [], disabled: [], emergencyStop: false, forgotten: 0 }, rolledBack: null, undone: [], unread: true };
  }
  const words = restoreWords(after);
  record({
    actor: d.by || 'system',
    actorType: d.by ? 'user' : 'system',
    action: 'backup.restored',
    subject: d.name || null,
    summary: `Restored the backup ${d.name || '(name unreadable)'}. What it replaced is kept as ${keep || '(name unreadable)'}. ${words}`,
    data: { ...d, rolledBack: after.rolledBack, undone: after.undone, carried: after.carried, unread: after.unread },
  });
  const rb = after.rolledBack?.count || 0;
  for (const a of all<{ id: string; locale: string | null }>("SELECT id, locale FROM users WHERE roles_json LIKE '%\"admin\"%' AND source IS NOT 'removed' AND disabled_at IS NULL"))
    notify(a.id, {
      kind: 'info',
      title: a.locale === 'ar' ? 'استُعيدت بيانات سُلّم من نسخة احتياطية' : 'Sullam was restored from a backup',
      body:
        a.locale === 'ar'
          ? `أُلغي ${rb} من إدخالات سجل النشاط منذ النسخة${after.undone.length ? `، وعادت صلاحيات ${after.undone.length} من الأشخاص إلى ما كانت عليه` : ''}. يسجّل الجميع الدخول من جديد. التفاصيل في سجل النشاط.`
          : `${rb} activity ${rb === 1 ? 'entry' : 'entries'} since the backup ${rb === 1 ? 'was' : 'were'} rolled back${after.undone.length ? `, and access for ${after.undone.length} ${after.undone.length === 1 ? 'person' : 'people'} went back to what it was` : ''}. Everyone signs in again. The activity record has the details.`,
      href: '#/activity',
      attention: true,
    });
  fs.rmSync(f, { force: true });
}

/** The first database of a new install has nothing to keep; an update to an existing one does. */
export function backupBeforeUpdate(pending: number) {
  if (!config.backups.on || !pending) return;
  try {
    const has = db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name = 'ledger'").get() as any;
    if (!has?.n) return;
    makeBackupAtStart('update');
  } catch (e) {
    console.error('[sullam] the backup before the update failed:', (e as Error).message);
  }
}

export async function maybeDaily() {
  if (!config.backups.on || backupRunning()) return;
  try {
    const last = getSetting<string | null>('backup.last', null);
    if (last && Date.now() - Date.parse(last) < DAY) return;
    await makeBackup('daily');
  } catch (e) {
    console.error('[sullam] the daily backup failed:', (e as Error).message);
  }
}

/** Restarting is how a restore is applied: the process ends with 75, which the Mac app (and a service manager) restarts. */
export const RESTART_CODE = 75;
let restartHook: (() => void) | null = null;
export const onRestart = (fn: () => void) => (restartHook = fn);

// ---- who may hold a whole copy -------------------------------------------------------------------
// A backup is the whole database: every document, record and conversation of every class. Making,
// downloading or restoring one is therefore for an administrator cleared to the highest class in use, the
// highest any person here holds or any data here is marked, and never below what the copy could hold.

const rank = (c: unknown) => DATA_CLASSES.indexOf(c as DataClass);
/** The highest class held by a person who can still sign in, or marked on anything stored. */
export function highestInUse(): DataClass {
  let top = 0;
  const look = (sql: string) => {
    try {
      for (const r of all<{ c: string }>(sql)) top = Math.max(top, rank(r.c));
    } catch {
      /* that part is not installed */
    }
  };
  look("SELECT DISTINCT clearance AS c FROM users WHERE source != 'removed' AND disabled_at IS NULL");
  look('SELECT DISTINCT classification AS c FROM kb_documents');
  look('SELECT DISTINCT classification AS c FROM records');
  look('SELECT DISTINCT classification AS c FROM attachments');
  look('SELECT DISTINCT data_class AS c FROM threads WHERE data_class IS NOT NULL');
  look('SELECT DISTINCT data_class AS c FROM jobs WHERE data_class IS NOT NULL');
  return DATA_CLASSES[top];
}

const clearedFor = (me: { clearance: string }, need = highestInUse()) => rank(me.clearance) >= rank(need);

/** Refuses (403) an administrator cleared below what a backup holds. */
async function clearedForAll(c: Context<AppEnv>, next: Next) {
  const need = highestInUse();
  const me = c.get('user');
  if (clearedFor(me, need)) return next();
  const w = CLASS_INFO[need].label;
  const mine = CLASS_INFO[me.clearance as DataClass]?.label || { en: me.clearance, ar: me.clearance };
  return c.json(
    {
      error: `A backup holds everything here, up to ${w.en}. Only an administrator cleared to ${w.en} can make, download or restore one; your clearance is ${mine.en}.`,
      error_ar: `تحوي النسخة الاحتياطية كل ما هنا حتى تصنيف «${w.ar}». لا ينشئها أو ينزّلها أو يستعيدها إلا مسؤول يحمل تصريح «${w.ar}»، وتصريحكم «${mine.ar}».`,
    },
    403,
  );
}

export function backupRoutes() {
  const r = new Hono<AppEnv>();
  r.use('*', requirePerm('admin'));
  r.get('/', (c) => {
    const needs = highestInUse();
    return c.json({
      backups: listBackups(),
      // Whether this administrator may make, save or restore one, and the clearance that takes.
      cleared: clearedFor(c.get('user'), needs),
      needs,
      on: config.backups.on,
      keep: config.backups.keep,
      last: getSetting<string | null>('backup.last', null),
      folder: backupDir(),
      dataBytes: size(dbFile()),
      free: Number.isFinite(freeBytes(config.dataDir)) ? freeBytes(config.dataDir) : null,
      restartsItself: config.desktop,
    });
  });
  r.post('/', clearedForAll, async (c) => {
    try {
      const b = await makeBackup('manual', c.get('user').id);
      if ('skipped' in b) return c.json({ error: b.skipped }, 507);
      return c.json({ backup: b, backups: listBackups() });
    } catch (e) {
      return c.json({ error: `The backup failed. ${plainError(e, 'Try again.', 'backup')}` }, 500);
    }
  });
  r.post('/:name/restore', clearedForAll, (c) => {
    const v = scheduleRestore(c.req.param('name') || '', c.get('user').id);
    if (!v.ok) return c.json({ error: v.why }, 400);
    // Answer first, then restart: the page shows what is happening and reconnects.
    setTimeout(() => restartHook?.(), 300);
    return c.json({ ok: true, restartsItself: config.desktop });
  });
  r.get('/:name/download', clearedForAll, (c) => {
    const name = c.req.param('name') || '';
    if (!NAME.test(name) || !fs.existsSync(path.join(backupDir(), name))) return c.json({ error: 'No such backup.' }, 404);
    const me = c.get('user');
    record({ actor: me.id, actorType: 'user', action: 'backup.saved_elsewhere', subject: name, summary: `Saved a copy of the backup ${name} outside Sullam.`, data: { clearance: me.clearance } });
    // A whole copy leaving Sullam: every other administrator hears of it.
    for (const a of all<{ id: string; locale: string | null }>("SELECT id, locale FROM users WHERE id != ? AND roles_json LIKE '%\"admin\"%' AND source != 'removed' AND disabled_at IS NULL", me.id))
      notify(a.id, {
        kind: 'info',
        title: a.locale === 'ar' ? `نزّل ${me.name_ar || me.name} نسخة احتياطية كاملة` : `${me.name} downloaded a whole backup`,
        body: name,
        href: '#/settings/backups',
      });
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
