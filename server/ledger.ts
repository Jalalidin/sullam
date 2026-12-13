// Append-only, hash-chained audit log. Each entry hashes the previous hash plus its own
// canonical content, so any edit or deletion breaks verification from that point on.
import crypto from 'node:crypto';
import { all, get, run, now, J, hydrate, writeTx } from './db.ts';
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
  // Full entries go only to ledger readers; everyone else learns that something was appended.
  publish('ledger', 'ledger.appended', entry);
  publish('global', 'ledger.appended', { seq: entry.seq, action: entry.action, at });
  return entry;
}

export function verifyChain(): { ok: boolean; checked: number; brokenAt?: number; head?: string } {
  return verifyRows(all<any>('SELECT * FROM ledger ORDER BY seq ASC'));
}

/**
 * Checks a chain given its rows in order (this database's, or a backup's: server/backup.ts). `from` is the
 * hash the first row must follow, so a long chain can be checked a part at a time.
 */
export function verifyRows(rows: any[], from = GENESIS): { ok: boolean; checked: number; brokenAt?: number; head?: string } {
  let prev = from;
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
