// What a notice may say outside Sullam: on a phone's lock screen (Web Push), in the Mac's banner and in a
// chat app (Telegram). One rule for all of them, so they cannot disagree: with "Hide details" on, or when the
// work it comes from is above the channel's limit (Confidential and above, for now), a notice says only what
// kind of thing it is ("Needs your OK", "A report is ready") and the person opens Sullam for the rest.
//
// The class is the highest of the notice's own, its job's and its conversation's (threadClass: the highest its
// work reached). A notice that names no job still has a conversation: a mission's, a reminder's, a report's, or
// the one its link opens. A summary takes the highest class of what it sums up.
import { classRank, type DataClass } from '../config.ts';
import { all, get, getSetting } from '../db.ts';
import { getActiveUser, getUserById } from '../auth.ts';
import { publish } from '../events.ts';
import { onPush, type NoticeRow } from '../notify.ts';
import { highestClass } from '../agent/clearance.ts';
import * as A from '../agent/store.ts';
import { getPrefs } from './prefs.ts';

/** The highest class whose words may show on a lock screen or a banner. Above it, a fixed line. */
export const OUTSIDE_MAX: DataClass = 'internal';
/**
 * The organisation's rule for chat apps (Telegram), set in Settings → Reaching you: off, or allowed with the
 * words of work up to Internal (the default) or up to Confidential. Secret work's words never go there.
 */
export type ChatApps = 'off' | 'internal' | 'confidential';
export const CHAT_APPS: ChatApps[] = ['off', 'internal', 'confidential'];
export const chatApps = (): ChatApps => {
  const v = getSetting<string>('chat_apps', 'internal');
  return v === 'off' || v === 'confidential' ? v : 'internal';
};
/** The highest class whose words may go to a chat app. */
export const chatCeiling = (): DataClass => (chatApps() === 'confidential' ? 'confidential' : 'internal');

const T = (userId: string, en: string, ar: string) => (getUserById(userId)?.locale === 'ar' ? ar : en);

/** A line that says what kind of thing it is and nothing more. */
export function fixedLine(n: Pick<NoticeRow, 'user_id' | 'kind'>) {
  const u = n.user_id;
  switch (n.kind) {
    case 'approval':
      return T(u, 'Needs your OK', 'يحتاج موافقتك');
    case 'question':
      return T(u, 'A question for you', 'سؤال لك');
    case 'agent.long':
      return T(u, 'Long work needs you', 'عمل طويل يحتاجك');
    case 'reminder':
      return T(u, 'A reminder', 'تذكير');
    case 'agent.report':
    case 'job.done':
      return T(u, 'A report is ready', 'تقرير جاهز');
    case 'job.failed':
      return T(u, 'Something did not finish', 'لم يكتمل أمر ما');
    case 'brief':
      return T(u, 'Your day', 'يومك');
    case 'summary':
      return T(u, 'Some things wait for you in Sullam', 'أمور تنتظرك في سُلّم');
    case 'agent.followup':
      return T(u, 'Still waiting for you', 'ما زال بانتظارك');
    case 'review':
      return T(u, 'Your week with Sullam', 'أسبوعك مع سُلّم');
    default:
      return T(u, 'Something new in Sullam', 'جديد في سُلّم');
  }
}

const ids = (v: unknown): string[] => (Array.isArray(v) ? v : [v]).filter((x): x is string => typeof x === 'string' && !!x).slice(0, 200);
const threadOfRow = (table: 'resident_long' | 'resident_reminders' | 'resident_tickets', id: string) => get<{ thread_id: string | null }>(`SELECT thread_id FROM ${table} WHERE id = ?`, id)?.thread_id ?? null;
const CHAT_LINK = /^#\/chat\/([\w-]+)/;

/** The class of some work: its job's and its conversation's, whichever is higher. */
export function workClass(jobId?: string | null, threadId?: string | null): DataClass {
  const job = jobId ? A.getJob(jobId) : undefined;
  const thread = threadId || job?.thread_id || null;
  return highestClass([job?.data_class, thread ? A.threadClass(thread) : null]);
}
/** The highest class of some conversations (a brief's or a list's). */
export const threadsClass = (threads: Iterable<string | null | undefined>) => highestClass([...threads].map((t) => (t ? A.threadClass(t) : null)));

/** The class a notice speaks for: its own, its work's and its conversation's, whichever is highest. */
export function noticeClass(n: Pick<NoticeRow, 'data' | 'href'>, depth = 0): DataClass {
  const d = n.data || {};
  const found: (DataClass | string | null | undefined)[] = [d.dataClass];
  const jobs = new Set(ids(d.jobId));
  const threads = new Set(ids(d.threadId));
  for (const id of ids(d.approvalId)) jobs.add(A.getApproval(id)?.job_id as string);
  for (const id of ids(d.questionId)) jobs.add(A.getQuestion(id)?.job_id as string);
  for (const id of ids(d.ticketId)) {
    const t = get<{ job_id: string | null; thread_id: string | null }>('SELECT job_id, thread_id FROM resident_tickets WHERE id = ?', id);
    if (t?.job_id) jobs.add(t.job_id);
    if (t?.thread_id) threads.add(t.thread_id);
  }
  for (const id of ids(d.longId)) threads.add(threadOfRow('resident_long', id) as string);
  for (const id of [...ids(d.reminderId), ...ids(d.reminders)]) threads.add(threadOfRow('resident_reminders', id) as string);
  const link = n.href?.match(CHAT_LINK)?.[1];
  if (link) threads.add(link);
  for (const j of jobs) if (j) found.push(workClass(j));
  for (const t of threads) if (t) found.push(A.threadClass(t));
  // A summary of what waited while it was quiet: the highest of what it lists.
  if (depth === 0 && Array.isArray(d.held) && d.held.length) {
    const marks = ids(d.held).map(() => '?').join(',');
    for (const r of all<{ data_json: string | null; href: string | null }>(`SELECT data_json, href FROM notifications WHERE id IN (${marks})`, ...ids(d.held))) {
      found.push(noticeClass({ data: r.data_json ? JSON.parse(r.data_json) : null, href: r.href }, 1));
    }
  }
  return highestClass(found);
}

export interface Outside {
  /** Whether the notice's own words may go. */
  full: boolean;
  cls: DataClass;
  /** Why they may not: the person's "Hide details", or the class. */
  why: 'hide-details' | 'class' | null;
}
/** Whether a notice's words may leave Sullam through a channel whose limit is `ceiling`, and why not. */
export function outside(n: Pick<NoticeRow, 'user_id' | 'data' | 'href'>, ceiling: DataClass = OUTSIDE_MAX): Outside {
  const cls = noticeClass(n);
  if (getPrefs(n.user_id).hideDetails) return { full: false, cls, why: 'hide-details' };
  if (classRank(cls) > classRank(ceiling)) return { full: false, cls, why: 'class' };
  return { full: true, cls, why: null };
}
/** Whether a piece of work's own words (an answer, a step) may go through a channel whose limit is `ceiling`. */
export const workMayGo = (cls: DataClass, ceiling: DataClass) => classRank(cls) <= classRank(ceiling);

const line = (s: string | null | undefined, n: number) => {
  const t = String(s || '').replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t;
};
/** The title and one line a lock screen or a banner shows. */
export function bannerText(n: NoticeRow, o: Outside = outside(n)) {
  const needs = n.kind === 'approval' || n.kind === 'question';
  const title = !o.full ? 'Sullam' : needs ? fixedLine(n) : line(n.title, 80);
  const body = !o.full ? fixedLine(n) : needs ? line(n.title.replace(/^Approve:\s*/, ''), 160) : line(n.body || '', 160);
  return { title, body };
}

// The Mac's banner is given these words by the server, never the notice itself: the page does not choose.
// Someone who has left is shown nothing, as on every other channel.
onPush((n) => {
  if (!getActiveUser(n.user_id)) return;
  const { title, body } = bannerText(n);
  publish(`user:${n.user_id}`, 'notification.banner', { id: n.id, title, body, href: n.href || null });
});
