// What the agent noticed in what the person wrote (a meeting, something to do, a routine), and the reminders it
// keeps. A notice is an offer with its outcome: offered, then added, dismissed or undone. Reminders are Sullam's
// own: added without asking, undone with one tap, and sent when they are due (server/resident/remind.ts).
import { all, get, hydrate, J, now, registerMigration, run, uid } from '../db.ts';
import { publish } from '../events.ts';
import { settleNotices } from '../notify.ts';
import { changed } from './store.ts';
import type { When } from './types.ts';

registerMigration(
  '132_resident_notices',
  `
CREATE TABLE resident_notices (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL, thread_id TEXT, job_id TEXT, kind TEXT NOT NULL, title TEXT NOT NULL,
  detail_json TEXT NOT NULL, status TEXT NOT NULL, source TEXT NOT NULL DEFAULT 'chat', ref_json TEXT, note TEXT,
  offer_always INTEGER NOT NULL DEFAULT 0, created_at TEXT, decided_at TEXT
);
CREATE INDEX resident_notices_user ON resident_notices(user_id, created_at);
CREATE INDEX resident_notices_thread ON resident_notices(thread_id, created_at);
CREATE TABLE resident_reminders (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL, agent_id TEXT, text TEXT NOT NULL, due_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending', source TEXT NOT NULL, notice_id TEXT, thread_id TEXT,
  created_at TEXT, sent_at TEXT, done_at TEXT, snoozes INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX resident_reminders_due ON resident_reminders(status, due_at);
CREATE INDEX resident_reminders_user ON resident_reminders(user_id, status, due_at);
`,
);

export type NoticeKind = 'event' | 'reminder' | 'goal';
export type NoticeStatus = 'offered' | 'added' | 'dismissed' | 'undone' | 'failed';
export interface EventDetail {
  start: string; // ISO, UTC
  end: string;
  minutes: number;
  where?: string | null;
  who?: string | null;
}
export interface ReminderDetail {
  due: string;
}
export interface GoalDetail {
  when: When;
  brief: string;
}
export interface NoticeRow {
  id: string;
  user_id: string;
  thread_id: string | null;
  job_id: string | null;
  kind: NoticeKind;
  title: string;
  detail: EventDetail & ReminderDetail & GoalDetail;
  status: NoticeStatus;
  source: 'chat' | 'phone' | 'agent';
  /** What adding made: the calendar entry, the reminder or the goal, so it can be undone. */
  ref: { target?: string; uid?: string; calendar?: string; reminderId?: string; goalId?: string; file?: string } | null;
  note: string | null;
  offer_always: number;
  created_at: string;
  decided_at: string | null;
}
export type ReminderStatus = 'pending' | 'sent' | 'done' | 'cancelled';
export interface ReminderRow {
  id: string;
  user_id: string;
  agent_id: string | null;
  text: string;
  due_at: string;
  status: ReminderStatus;
  source: 'chat' | 'phone' | 'agent' | 'manual';
  notice_id: string | null;
  thread_id: string | null;
  created_at: string;
  sent_at: string | null;
  done_at: string | null;
  snoozes: number;
}

/** Bounds: what one person can have waiting, so neither the database nor the pushes run away. */
export const LIMITS = { pendingReminders: 200, keptNotices: 500, keptReminders: 1000 };

const notice = (r: any): NoticeRow | undefined => (r ? hydrate<NoticeRow>(r) : undefined);
export const getNotice = (id: string) => notice(get('SELECT * FROM resident_notices WHERE id = ?', id));
export const threadNotices = (threadId: string) => all('SELECT * FROM resident_notices WHERE thread_id = ? ORDER BY created_at', threadId).map((r) => notice(r)!);
export const recentNotices = (userId: string, sinceIso: string) => all('SELECT * FROM resident_notices WHERE user_id = ? AND created_at >= ? ORDER BY created_at DESC', userId, sinceIso).map((r) => notice(r)!);

function tell(userId: string, threadId: string | null) {
  if (threadId) publish(`thread:${threadId}`, 'notice.changed', {});
  changed(userId);
}

export function insertNotice(n: { userId: string; threadId: string | null; jobId: string | null; kind: NoticeKind; title: string; detail: object; source: NoticeRow['source']; status?: NoticeStatus }): NoticeRow {
  const id = uid('nt_');
  run(
    'INSERT INTO resident_notices (id, user_id, thread_id, job_id, kind, title, detail_json, status, source, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
    id,
    n.userId,
    n.threadId,
    n.jobId,
    n.kind,
    n.title.slice(0, 200),
    J(n.detail),
    n.status || 'offered',
    n.source,
    now(),
  );
  // Old decided offers make room; open ones are never dropped.
  run(
    "DELETE FROM resident_notices WHERE user_id = ? AND status != 'offered' AND id NOT IN (SELECT id FROM resident_notices WHERE user_id = ? ORDER BY created_at DESC LIMIT ?)",
    n.userId,
    n.userId,
    LIMITS.keptNotices,
  );
  tell(n.userId, n.threadId);
  return getNotice(id)!;
}

export function setNotice(id: string, p: Partial<{ title: string; detail: object; status: NoticeStatus; ref: object | null; note: string | null; offer_always: number }>) {
  const n = getNotice(id);
  if (!n) return undefined;
  const decided = p.status && p.status !== n.status && p.status !== 'offered';
  run(
    'UPDATE resident_notices SET title = ?, detail_json = ?, status = ?, ref_json = ?, note = ?, offer_always = ?, decided_at = ? WHERE id = ?',
    (p.title ?? n.title).slice(0, 200),
    J(p.detail ?? n.detail),
    p.status ?? n.status,
    p.ref !== undefined ? (p.ref ? J(p.ref) : null) : n.ref ? J(n.ref) : null,
    p.note !== undefined ? p.note : n.note,
    p.offer_always ?? n.offer_always,
    decided ? now() : n.decided_at,
    id,
  );
  tell(n.user_id, n.thread_id);
  return getNotice(id);
}

// ---- reminders -----------------------------------------------------------------------------------------
const reminder = (r: any): ReminderRow | undefined => (r ? hydrate<ReminderRow>(r) : undefined);
export const getReminder = (id: string) => reminder(get('SELECT * FROM resident_reminders WHERE id = ?', id));
export const upcomingReminders = (userId: string, limit = 50) => all("SELECT * FROM resident_reminders WHERE user_id = ? AND status IN ('pending','sent') ORDER BY due_at LIMIT ?", userId, limit).map((r) => reminder(r)!);
export const dueReminders = (atIso: string, limit = 100) => all("SELECT * FROM resident_reminders WHERE status = 'pending' AND due_at <= ? ORDER BY due_at LIMIT ?", atIso, limit).map((r) => reminder(r)!);
export const countPending = (userId: string) => get<{ n: number }>("SELECT COUNT(*) AS n FROM resident_reminders WHERE user_id = ? AND status = 'pending'", userId)?.n ?? 0;

export class ReminderError extends Error {}

/**
 * Whatever set a reminder may withdraw it when it falls due, because what it was for no longer holds (an incident's
 * second person who can no longer read incidents). The ticker asks before it sends; a check that answers true has
 * the reminder cancelled instead. A check that fails lets the reminder go.
 */
type DueCheck = (r: ReminderRow) => boolean;
const dueChecks: DueCheck[] = [];
export const whenDue = (fn: DueCheck) => void dueChecks.push(fn);
export const withdrawnWhenDue = (r: ReminderRow) =>
  dueChecks.some((fn) => {
    try {
      return fn(r);
    } catch (e) {
      console.warn('[agent] reminder check', r.id, (e as Error).message);
      return false;
    }
  });

export function insertReminder(r: { userId: string; agentId?: string | null; text: string; dueAt: string; source: ReminderRow['source']; noticeId?: string | null; threadId?: string | null }): ReminderRow {
  if (countPending(r.userId) >= LIMITS.pendingReminders) throw new ReminderError(`There are ${LIMITS.pendingReminders} reminders waiting. Mark some done first.`);
  const id = uid('rm_');
  run(
    'INSERT INTO resident_reminders (id, user_id, agent_id, text, due_at, status, source, notice_id, thread_id, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
    id,
    r.userId,
    r.agentId ?? null,
    r.text.replace(/\s+/g, ' ').trim().slice(0, 300),
    r.dueAt,
    'pending',
    r.source,
    r.noticeId ?? null,
    r.threadId ?? null,
    now(),
  );
  run(
    "DELETE FROM resident_reminders WHERE user_id = ? AND status IN ('done','cancelled') AND id NOT IN (SELECT id FROM resident_reminders WHERE user_id = ? AND status IN ('done','cancelled') ORDER BY created_at DESC LIMIT ?)",
    r.userId,
    r.userId,
    LIMITS.keptReminders,
  );
  changed(r.userId);
  return getReminder(id)!;
}

export function setReminder(id: string, p: Partial<{ text: string; due_at: string; status: ReminderStatus; sent_at: string | null; done_at: string | null; snoozes: number }>) {
  const r = getReminder(id);
  if (!r) return undefined;
  run(
    'UPDATE resident_reminders SET text = ?, due_at = ?, status = ?, sent_at = ?, done_at = ?, snoozes = ? WHERE id = ?',
    p.text ?? r.text,
    p.due_at ?? r.due_at,
    p.status ?? r.status,
    p.sent_at !== undefined ? p.sent_at : r.sent_at,
    p.done_at !== undefined ? p.done_at : r.done_at,
    p.snoozes ?? r.snoozes,
    id,
  );
  changed(r.user_id);
  // Done, cancelled, snoozed or moved: the "Reminder" entry under Needs you stops asking.
  if (r.status === 'sent' && (p.status ?? r.status) !== 'sent') settleNotices('reminder', 'reminderId', id);
  if (r.notice_id) {
    const n = getNotice(r.notice_id);
    if (n) tell(n.user_id, n.thread_id);
  }
  return getReminder(id);
}
