// Append-only, hash-chained audit log. Each entry hashes the previous hash plus its own
// canonical content, so any edit or deletion breaks verification from that point on.
import crypto from 'node:crypto';
import { all, get, run, now, J, hydrate, getSetting, setSetting, writeTx } from './db.ts';
import { publish } from './events.ts';

export interface LedgerInput {
  actor: string; // user id, agent id or 'system'
  actorType: 'user' | 'agent' | 'system';
  action: string; // dotted verb, e.g. job.started, approval.decided, rung.changed
  subject?: string; // id of the thing acted on
  deskId?: string | null;
  jobId?: string | null;
  summary: string; // one plain-language line
  data?: any;
  at?: string; // only for back-dated pack history; live entries always use the current time
}

const GENESIS = '0'.repeat(64);

function hashOf(prev: string, e: { at: string; actor: string; actorType: string; action: string; subject: string; summary: string; data: string }) {
  const canonical = [prev, e.at, e.actor, e.actorType, e.action, e.subject, e.summary, e.data].join('\u241f');
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

export function record(e: LedgerInput) {
  const at = e.at ? new Date(e.at).toISOString() : now();
  const data = J(e.data ?? {});
  const subject = e.subject || '';
  // Reading the newest line and adding the next is one step under the write lock: another process writing this file
  // (the server's command line beside a running Sullam) can never follow the same line and fork the chain (#467).
  const { seq, prev, hash } = writeTx(() => {
    const last = get<{ hash: string }>('SELECT hash FROM ledger ORDER BY seq DESC LIMIT 1');
    const prev = last?.hash || GENESIS;
    const hash = hashOf(prev, { at, actor: e.actor, actorType: e.actorType, action: e.action, subject, summary: e.summary, data });
    const res = run(
      'INSERT INTO ledger (at, actor, actor_type, action, subject, desk_id, job_id, summary, data_json, prev_hash, hash) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
      at,
      e.actor,
      e.actorType,
      e.action,
      subject,
      e.deskId || null,
      e.jobId || null,
      e.summary,
      data,
      prev,
      hash,
    );
    return { seq: Number(res.lastInsertRowid), prev, hash };
  });
  const entry = { seq, at, ...e, hash, prev_hash: prev };
  // Full entries go only to ledger readers. The people an entry is about (who did it, whose work it was part of)
  // learn that something was appended to what they see of the record; nobody else does. A demo reset is told to
  // everyone: pages reload what the pack set up.
  publish('ledger', 'ledger.appended', entry);
  const brief = { seq: entry.seq, action: entry.action, at };
  if (e.action === 'tenant.seeded') publish('global', 'ledger.appended', brief);
  else {
    const about = new Set<string>();
    if (e.actorType === 'user') about.add(e.actor);
    const owner = e.jobId ? get<{ user_id: string }>('SELECT user_id FROM jobs WHERE id = ?', e.jobId)?.user_id : null;
    if (owner) about.add(owner);
    for (const id of about) publish(`user:${id}`, 'ledger.appended', brief);
  }
  return entry;
}

// ---- checking the chain ---------------------------------------------------------------------------------
// The whole record grows by hundreds of thousands of entries a year, and hashing all of it takes seconds of the
// one thread that answers everyone. So a check goes on from where the last one ended (its checkpoint: the entry,
// its hash and how many came before it, kept so a restart need not start over). A full check from the first
// entry, which also finds a change to an entry before the checkpoint, runs in parts that let the server answer in
// between, one at a time: a minute after the first check, then every few hours, and when a reader asks.

export interface ChainResult {
  ok: boolean;
  checked: number;
  brokenAt?: number;
  head?: string;
  /** When the chain was last checked from the first entry, and what that found. */
  full?: { at: string; ok: boolean; checked: number; brokenAt?: number } | null;
}
interface Checkpoint {
  seq: number;
  hash: string;
  count: number;
}
const MARK = 'ledger_checkpoint';
const LAST_FULL = 'ledger_full_check';
const PART = 2000;
const FULL_EVERY_MS = 6 * 3600_000;
let fullRun: Promise<ChainResult> | null = null;
let fullTimer: ReturnType<typeof setTimeout> | null = null;

/** The checkpoint, if the entry it names is still there with the same hash (a restore can take it away). */
function checkpoint(): Checkpoint | null {
  const m = getSetting<Checkpoint | null>(MARK, null);
  if (!m || get<{ hash: string }>('SELECT hash FROM ledger WHERE seq = ?', m.seq)?.hash !== m.hash) return null;
  return m;
}

function scheduleFull(ms: number) {
  if (fullTimer) return;
  fullTimer = setTimeout(() => {
    fullTimer = null;
    void fullCheck().finally(() => scheduleFull(FULL_EVERY_MS));
  }, ms);
  fullTimer.unref?.();
}

/** Where a walk along the chain has got to: the last entry checked, its hash, and how many entries up to it. */
interface Walk {
  prev: string;
  after: number;
  count: number;
  brokenAt?: number;
}
const walkFrom = (m: Checkpoint | null): Walk => ({ prev: m?.hash ?? GENESIS, after: m?.seq ?? 0, count: m?.count ?? 0 });
/** Checks the next part of the chain (never more than a part in memory); false at the end or at a break. */
function nextPart(w: Walk): boolean {
  const rows = all<any>('SELECT * FROM ledger WHERE seq > ? ORDER BY seq ASC LIMIT ?', w.after, PART);
  if (!rows.length) return false;
  const r = verifyRows(rows, w.prev);
  if (!r.ok) {
    w.brokenAt = r.brokenAt;
    w.count += rows.findIndex((x) => x.seq === r.brokenAt);
    return false;
  }
  (w.prev = r.head!), (w.after = rows[rows.length - 1].seq), (w.count += rows.length);
  return true;
}

/**
 * The chain as it stands: the entries after the checkpoint are checked now (few, between two checks), the ones
 * before it were checked already. A break a full check found before the checkpoint is reported until a later full
 * check finds the chain whole.
 */
export function verifyChain(): ChainResult {
  scheduleFull(60_000);
  const m = checkpoint();
  const full = getSetting<ChainResult['full']>(LAST_FULL, null);
  const w = walkFrom(m);
  while (nextPart(w));
  if (w.brokenAt !== undefined) return { ok: false, checked: w.count, brokenAt: w.brokenAt, full };
  if (w.after !== (m?.seq ?? 0)) setSetting(MARK, { seq: w.after, hash: w.prev, count: w.count });
  const head = w.after ? w.prev : undefined;
  if (full && !full.ok && full.brokenAt !== undefined && full.brokenAt <= (m?.seq ?? 0)) return { ok: false, checked: w.count, brokenAt: full.brokenAt, head, full };
  return { ok: true, checked: w.count, head, full };
}

/**
 * The chain checked from its first entry, a part at a time with the server answering others in between. Asked
 * again while one runs, the same check is answered: there is never more than one.
 */
export function fullCheck(): Promise<ChainResult> {
  fullRun ??= (async () => {
    const w = walkFrom(null);
    while (nextPart(w)) await new Promise((ok) => setImmediate(ok));
    const broken = w.brokenAt !== undefined;
    const full = { at: now(), ok: !broken, checked: w.count, ...(broken ? { brokenAt: w.brokenAt } : {}) };
    setSetting(LAST_FULL, full);
    if (broken) return { ok: false, checked: w.count, brokenAt: w.brokenAt, full };
    if (w.after) setSetting(MARK, { seq: w.after, hash: w.prev, count: w.count });
    return { ok: true, checked: w.count, head: w.after ? w.prev : undefined, full };
  })().finally(() => (fullRun = null));
  return fullRun;
}

/**
 * Checks a chain given its rows in order (this database's, or a backup's: server/backup.ts). `from` is the
 * hash the first row must follow, so a long chain can be checked a part at a time.
 */
export function verifyRows(rows: any[], from: string = GENESIS): { ok: boolean; checked: number; brokenAt?: number; head?: string } {
  let prev = from || GENESIS;
  for (const r of rows) {
    const h = hashOf(prev, { at: r.at, actor: r.actor, actorType: r.actor_type, action: r.action, subject: r.subject || '', summary: r.summary, data: r.data_json });
    if (r.prev_hash !== prev || r.hash !== h) return { ok: false, checked: rows.length, brokenAt: r.seq };
    prev = r.hash;
  }
  return { ok: true, checked: rows.length, head: prev };
}

export function listLedger(opts: { jobId?: string; deskId?: string; action?: string; q?: string; limit?: number; before?: number; forUser?: string } = {}) {
  const where: string[] = [];
  const params: any[] = [];
  if (opts.forUser) (where.push('(actor = ? OR job_id IN (SELECT id FROM jobs WHERE user_id = ?))'), params.push(opts.forUser, opts.forUser));
  if (opts.jobId) (where.push('job_id = ?'), params.push(opts.jobId));
  if (opts.deskId) (where.push('desk_id = ?'), params.push(opts.deskId));
  if (opts.action) (where.push('action LIKE ?'), params.push(opts.action + '%'));
  if (opts.q) (where.push('(summary LIKE ? OR subject LIKE ?)'), params.push(`%${opts.q}%`, `%${opts.q}%`));
  if (opts.before) (where.push('seq < ?'), params.push(opts.before));
  const sql = `SELECT * FROM ledger ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY seq DESC LIMIT ?`;
  return all(sql, ...params, opts.limit || 200).map(hydrate);
}
