// What a watch found, kept until something has been done with it, and every decision about telling the
// person, kept so "why didn't you tell me?" has an answer (round 19).
//
// resident_events: one row per thing a watch found (a new mail, a changed file), unique on goal and key.
// Seeing it again raises its count. It is written in the same transaction as the watch's "seen" state,
// before any work is asked for, so a refused or failed start leaves it waiting instead of losing it.
//   waiting → queued (a ticket has it) → worked (the ticket ended) or failed (the ticket did not finish).
// resident_decisions: an append-only log: a look that found something or failed, an item sorted, a brief,
// a follow-up, a rule. What reached out and why is on the notification itself (notifications.push_reason).
import { all, get, J, now, registerMigration, run, uid } from '../db.ts';

registerMigration(
  '270_resident_events',
  `
CREATE TABLE resident_events (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL, goal_id TEXT NOT NULL, source TEXT NOT NULL, key TEXT NOT NULL,
  text TEXT NOT NULL, first_seen TEXT NOT NULL, last_seen TEXT NOT NULL, count INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'waiting', wait_reason TEXT, level TEXT, why TEXT, route TEXT, facts_json TEXT,
  ticket_id TEXT, notice_id TEXT, outcome TEXT, outcome_at TEXT, sorted_at TEXT, night INTEGER NOT NULL DEFAULT 0,
  UNIQUE (goal_id, key)
);
CREATE INDEX resident_events_goal ON resident_events(goal_id, status);
CREATE INDEX resident_events_user ON resident_events(user_id, last_seen);
CREATE INDEX resident_events_ticket ON resident_events(ticket_id);
CREATE TABLE resident_decisions (
  id TEXT PRIMARY KEY, at TEXT NOT NULL, user_id TEXT NOT NULL, kind TEXT NOT NULL, subject TEXT,
  decision TEXT NOT NULL, reason TEXT, data_json TEXT
);
CREATE INDEX resident_decisions_user ON resident_decisions(user_id, at);
CREATE INDEX resident_decisions_subject ON resident_decisions(subject);
`,
);

/** waiting: not yet in any work; queued: a ticket has it; worked / failed: that ticket ended; later and
 *  set_aside: sorting kept it for the brief or set it aside (19C); told: it reached the person. */
export type EventStatus = 'waiting' | 'queued' | 'worked' | 'failed' | 'later' | 'set_aside' | 'told';
export type Level = 'now' | 'today' | 'later' | 'nothing';

export interface EventRow {
  id: string;
  user_id: string;
  goal_id: string;
  source: string;
  key: string;
  text: string;
  first_seen: string;
  last_seen: string;
  count: number;
  status: EventStatus;
  wait_reason: string | null;
  level: Level | null;
  why: string | null;
  route: string | null;
  facts: Record<string, any> | null;
  ticket_id: string | null;
  notice_id: string | null;
  outcome: string | null;
  outcome_at: string | null;
  sorted_at: string | null;
  /** Sorting found it under a loud rule of the person's marked "even at night", with a checked time. */
  night: number;
}
const row = (r: any): EventRow => ({ ...r, facts: r.facts_json ? JSON.parse(r.facts_json) : null });

/** Something a watch found. Seen again (the same key for the same goal: a file that changed again): one
 *  row, its count raised, waiting again and sorted again. The watch's own "seen" state decides what is new. */
export function found(e: { userId: string; goalId: string; source: string; key: string; text: string; at?: string }) {
  const at = e.at ?? now();
  const text = e.text.slice(0, 2000);
  run(
    `INSERT INTO resident_events (id, user_id, goal_id, source, key, text, first_seen, last_seen, count, status)
     VALUES (?,?,?,?,?,?,?,?,1,'waiting')
     ON CONFLICT(goal_id, key) DO UPDATE SET
       count = count + 1, last_seen = excluded.last_seen, status = 'waiting', text = excluded.text, sorted_at = NULL, night = 0`,
    uid('ev_'),
    e.userId,
    e.goalId,
    e.source,
    e.key,
    text,
    at,
    at,
  );
}

/** A ticket that ended without doing the work hands its items back: skipped at the start, they wait again;
 *  done or quiet, they were worked; failed or stopped, they stay as failed (not retried by themselves). */
function reconcile(goalId: string) {
  run(
    `UPDATE resident_events SET status = CASE
        (SELECT t.status FROM resident_tickets t WHERE t.id = resident_events.ticket_id)
        WHEN 'skipped' THEN 'waiting' WHEN 'done' THEN 'worked' WHEN 'quiet' THEN 'worked'
        WHEN 'failed' THEN 'failed' WHEN 'stopped' THEN 'failed' ELSE status END
     WHERE goal_id = ? AND status = 'queued' AND ticket_id IS NOT NULL`,
    goalId,
  );
}

/** What a goal's watch found that no work has yet, oldest first. */
export function waiting(goalId: string, limit = 500): EventRow[] {
  reconcile(goalId);
  return all("SELECT * FROM resident_events WHERE goal_id = ? AND status = 'waiting' ORDER BY first_seen, id LIMIT ?", goalId, limit).map(row);
}
export const hasWaiting = (goalId: string) => !!get("SELECT 1 FROM resident_events WHERE goal_id = ? AND status IN ('waiting','queued') LIMIT 1", goalId);

/** Items handed to a ticket. */
export function queue(ids: string[], ticketId: string) {
  for (const id of ids) run("UPDATE resident_events SET status = 'queued', ticket_id = ?, wait_reason = NULL WHERE id = ?", ticketId, id);
}
/** Items that could not be handed to work, with the reason. True when the reason is new for them. */
export function hold(ids: string[], reason: string): boolean {
  let changed = false;
  for (const id of ids) {
    const r = get<{ wait_reason: string | null }>('SELECT wait_reason FROM resident_events WHERE id = ?', id);
    if (r && r.wait_reason !== reason) changed = true;
    run('UPDATE resident_events SET wait_reason = ? WHERE id = ?', reason, id);
  }
  return changed;
}
/** A ticket ended: its items are marked from how it ended. */
export function settleTicket(t: { id: string; goal_id: string | null }) {
  if (t.goal_id) reconcile(t.goal_id);
}
export function setEvent(id: string, p: Partial<Pick<EventRow, 'status' | 'level' | 'why' | 'route' | 'facts' | 'notice_id' | 'outcome' | 'outcome_at' | 'sorted_at' | 'ticket_id' | 'wait_reason' | 'night'>>) {
  const cols = Object.keys(p).map((k) => (k === 'facts' ? 'facts_json' : k));
  if (!cols.length) return;
  const vals = Object.entries(p).map(([k, v]) => (k === 'facts' ? J(v) : v ?? null));
  run(`UPDATE resident_events SET ${cols.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`, ...vals, id);
}
export const getEvent = (id: string) => {
  const r = get<any>('SELECT * FROM resident_events WHERE id = ?', id);
  return r ? row(r) : undefined;
};
export const eventsOfTicket = (ticketId: string) => all('SELECT * FROM resident_events WHERE ticket_id = ? ORDER BY first_seen', ticketId).map(row);
export const eventsSince = (userId: string, since: string, statuses?: EventStatus[]) =>
  all(
    `SELECT * FROM resident_events WHERE user_id = ? AND last_seen >= ?${statuses ? ` AND status IN (${statuses.map(() => '?').join(',')})` : ''} ORDER BY last_seen DESC LIMIT 500`,
    userId,
    since,
    ...(statuses || []),
  ).map(row);

// ---- the decision log ------------------------------------------------------------------------------------
export type DecisionKind = 'look' | 'sort' | 'route' | 'reach' | 'brief' | 'follow' | 'rule' | 'review' | 'outcome';
export interface Decision {
  id: string;
  at: string;
  user_id: string;
  kind: DecisionKind;
  subject: string | null;
  decision: string;
  reason: string | null;
  data: any;
}
/** Writes one line of the decision log. Never throws: the log must not stop the work it describes. */
export function logDecision(d: { userId: string; kind: DecisionKind; subject?: string | null; decision: string; reason?: string | null; data?: any; at?: string }) {
  try {
    run('INSERT INTO resident_decisions (id, at, user_id, kind, subject, decision, reason, data_json) VALUES (?,?,?,?,?,?,?,?)', uid('dec_'), d.at ?? now(), d.userId, d.kind, d.subject ?? null, d.decision, d.reason ?? null, d.data === undefined ? null : J(d.data));
  } catch (e) {
    console.warn('[agent] decision log', (e as Error).message);
  }
}
export function decisions(userId: string, opts: { since?: string; kind?: DecisionKind; subject?: string; limit?: number } = {}): Decision[] {
  const where = ['user_id = ?'];
  const args: any[] = [userId];
  if (opts.since) where.push('at >= ?'), args.push(opts.since);
  if (opts.kind) where.push('kind = ?'), args.push(opts.kind);
  if (opts.subject) where.push('subject = ?'), args.push(opts.subject);
  return all<any>(`SELECT * FROM resident_decisions WHERE ${where.join(' AND ')} ORDER BY at DESC, id DESC LIMIT ?`, ...args, Math.min(1000, opts.limit ?? 200)).map((r) => ({ ...r, data: r.data_json ? JSON.parse(r.data_json) : null }));
}

/** Old lines go after KEEP_DAYS; items that still wait are kept however old. */
const KEEP_DAYS = 180;
export function trimAttention(at = new Date()) {
  const before = new Date(at.getTime() - KEEP_DAYS * 86_400_000).toISOString();
  run('DELETE FROM resident_decisions WHERE at < ?', before);
  run("DELETE FROM resident_events WHERE last_seen < ? AND status NOT IN ('waiting','queued')", before);
}
