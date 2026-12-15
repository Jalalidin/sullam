// SQLite (built into Node) is the single source of truth for the prototype. Every table here
// maps 1:1 to a Postgres table in the pilot build; search indexes are rebuildable views.
import { DatabaseSync, type StatementSync } from 'node:sqlite';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from './config.ts';
import { applyPendingRestore } from './backup-restore.ts';

// A restore asked for in Settings is applied before the data file is opened (stage 6D).
applyPendingRestore(config.dataDir);
export const db = new DatabaseSync(path.join(config.dataDir, 'sullam.db'));
// With the write-ahead log, "synchronous = NORMAL" stays safe across a crash or power loss (only the
// last moments before an operating-system crash can roll back) and stops a disk flush on every write:
// a working job writes a row per step. The cache and temp settings keep lists and sorts in memory.
db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000; PRAGMA cache_size = -16000; PRAGMA temp_store = MEMORY;');

type Migration = { id: string; sql: string | (() => void) };
const migrations: Migration[] = [];

/**
 * Each feature area registers its own tables. Ids must be unique and stable. A function changes stored data
 * that SQL alone cannot (sealing a value); it runs once, in the same transaction, like SQL.
 */
export function registerMigration(id: string, sql: string | (() => void)) {
  migrations.push({ id, sql });
}

/** How many registered migrations this database has not had yet. */
export function pendingMigrations() {
  db.exec('CREATE TABLE IF NOT EXISTS _migrations (id TEXT PRIMARY KEY, at TEXT NOT NULL)');
  const done = new Set((db.prepare('SELECT id FROM _migrations').all() as any[]).map((r) => r.id));
  return migrations.filter((m) => !done.has(m.id)).length;
}

export function migrate() {
  db.exec('CREATE TABLE IF NOT EXISTS _migrations (id TEXT PRIMARY KEY, at TEXT NOT NULL)');
  const done = new Set((db.prepare('SELECT id FROM _migrations').all() as any[]).map((r) => r.id));
  for (const m of migrations) {
    if (done.has(m.id)) continue;
    db.exec('BEGIN');
    try {
      if (typeof m.sql === 'function') m.sql();
      else db.exec(m.sql);
      db.prepare('INSERT INTO _migrations (id, at) VALUES (?, ?)').run(m.id, now());
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw new Error(`Migration ${m.id} failed: ${(e as Error).message}`);
    }
  }
}

export const now = () => new Date().toISOString();
export const uid = (prefix = '') => prefix + crypto.randomUUID().replace(/-/g, '').slice(0, 16);

// Statements are prepared once and reused: preparing costs about 8× more than running a lookup.
// Bounded, because a few queries are built with a varying number of placeholders.
const statements = new Map<string, StatementSync>();
function statement(sql: string) {
  let s = statements.get(sql);
  if (!s) {
    s = db.prepare(sql);
    if (statements.size >= 500) statements.delete(statements.keys().next().value!);
    statements.set(sql, s);
  }
  return s;
}

export function all<T = any>(sql: string, ...params: any[]): T[] {
  return statement(sql).all(...params) as T[];
}
export function get<T = any>(sql: string, ...params: any[]): T | undefined {
  return statement(sql).get(...params) as T | undefined;
}
export function run(sql: string, ...params: any[]) {
  return statement(sql).run(...params);
}
export function tx<T>(fn: () => T): T {
  db.exec('BEGIN');
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}
/**
 * Like tx(), but holding the database's write lock from the first read (BEGIN IMMEDIATE), so another process writing
 * the same file (the server's command line beside a running Sullam) cannot come in between what fn reads and what it
 * writes. Inside a transaction already open, fn joins it.
 */
export function writeTx<T>(fn: () => T): T {
  if (db.isTransaction) return fn();
  try {
    db.exec('BEGIN IMMEDIATE');
  } catch (e) {
    // A Node older than 22.16 cannot say whether a transaction is open: inside one, fn joins it.
    if (/within a transaction/i.test((e as Error).message)) return fn();
    throw e;
  }
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

/** JSON helpers: columns ending in _json hold JSON text. */
export const J = (v: any) => JSON.stringify(v ?? null);
export function P<T = any>(s: any, fallback: T = null as any): T {
  if (s == null || s === '') return fallback;
  try {
    return JSON.parse(s);
  } catch {
    return fallback;
  }
}

/** Turns a row's *_json columns into parsed fields without the suffix. */
export function hydrate<T = any>(row: any): T {
  if (!row) return row;
  const out: any = {};
  for (const [k, v] of Object.entries(row)) {
    if (k.endsWith('_json')) out[k.slice(0, -5)] = P(v as string);
    else out[k] = v;
  }
  return out;
}

// Core tables shared by every feature.
registerMigration(
  '000_core',
  `
CREATE TABLE settings (key TEXT PRIMARY KEY, value_json TEXT, updated_at TEXT);
CREATE TABLE users (
  id TEXT PRIMARY KEY, email TEXT UNIQUE, name TEXT NOT NULL, name_ar TEXT, title TEXT, title_ar TEXT,
  roles_json TEXT NOT NULL DEFAULT '[]', groups_json TEXT NOT NULL DEFAULT '[]',
  clearance TEXT NOT NULL DEFAULT 'internal', locale TEXT DEFAULT 'en', digits TEXT DEFAULT 'latn',
  source TEXT DEFAULT 'local', external_id TEXT, avatar TEXT, created_at TEXT, last_seen TEXT
);
CREATE TABLE sessions (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, created_at TEXT, expires_at TEXT, via TEXT);
CREATE TABLE ledger (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, actor TEXT, actor_type TEXT,
  action TEXT NOT NULL, subject TEXT, desk_id TEXT, job_id TEXT, summary TEXT, data_json TEXT,
  prev_hash TEXT NOT NULL, hash TEXT NOT NULL
);
CREATE INDEX ledger_job ON ledger(job_id);
CREATE INDEX ledger_action ON ledger(action);
CREATE TABLE api_tokens (id TEXT PRIMARY KEY, name TEXT, token_hash TEXT, user_id TEXT, scopes_json TEXT, created_at TEXT, last_used TEXT);
`,
);
// A session made by a paired phone names the phone it belongs to (server/phone), so revoking the
// phone ends its sessions at once and a session cannot be carried from one door to the other.
registerMigration('123_session_device', `ALTER TABLE sessions ADD COLUMN device_id TEXT; CREATE INDEX sessions_device ON sessions(device_id);`);

export function getSetting<T = any>(key: string, fallback?: T): T {
  const r = get<any>('SELECT value_json FROM settings WHERE key = ?', key);
  return r ? P(r.value_json, fallback as T) : (fallback as T);
}
/** When the setting was last saved: its revision, for a save that must not overwrite a change made meanwhile. */
export const settingRev = (key: string) => get<{ updated_at: string | null }>('SELECT updated_at FROM settings WHERE key = ?', key)?.updated_at || '';
/**
 * Saves only if nobody saved the setting since `rev` was read (a whole list sent back from a page, so two
 * people editing at once cannot silently undo each other). Returns false, and saves nothing, if someone did.
 */
export function setSettingIf(key: string, value: any, rev: string): boolean {
  const cur = settingRev(key);
  if (cur !== rev) return false;
  // Each save gets a revision of its own, even within one millisecond.
  const at = now() > cur ? now() : new Date(Date.parse(cur) + 1).toISOString();
  run('INSERT INTO settings (key, value_json, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at', key, J(value), at);
  return true;
}
export function setSetting(key: string, value: any) {
  run(
    'INSERT INTO settings (key, value_json, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at',
    key,
    J(value),
    now(),
  );
}
