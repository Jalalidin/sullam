// Reminders reach the person when they are due: in Sullam, on this computer's screen and on their phone.
// When and whether they reach out is the one rule in reach.ts (quiet hours, the day's number). Once a
// morning, a short brief (twelve lines at most): what the goals' watches found that needs the person today,
// with why and whether work on it is ready; meetings, reminders, replies still owed and what waits for an
// OK; what can wait; what was checked and is quiet; what was set aside or could not be read; and what
// Sullam's own work used yesterday. A quiet day still writes it to Updates, without reaching out, so
// silence can be told from a fault. Four waking hours later, one follow-up for anything still unopened
// (round 19). Nothing here calls a model: it reads what sorting stored (sort.ts).
import { getUserById, listUsers } from '../auth.ts';
import { all, get, getSetting, setSetting } from '../db.ts';
import { record } from '../ledger.ts';
import { notify, pushOnly } from '../notify.ts';
import * as N from './notices.ts';
import { getPrefs } from './prefs.ts';
import { registerPhoneAction } from './telegram.ts';
import { threadsClass } from './outside.ts';
import { awakeDeadline, inQuiet } from './reach.ts';
import { highestClass } from '../agent/clearance.ts';
import { addDays, dayBounds, localOf, localToDate, TIME_ZONE } from './when.ts';
import { getEvent, logDecision, type EventRow } from './events.ts';
import * as R from './store.ts';
import { dayOf } from '../usage/store.ts';
import { foundClass, maybeReview } from './review.ts';

export { inQuiet, pushesToday, takePush } from './reach.ts';

const TICK = Math.max(1000, Number(process.env.SULLAM_REMIND_TICK_MS) || 30_000);
/** At most this many separate pushes for one tick; more are listed in one message. */
const SEPARATE = 3;
/** The brief goes out in this window after its time (the computer may have been asleep), never later. */
const BRIEF_WINDOW_MIN = 180;
const MAX_SNOOZES = 20;
/** A reminder this late says when it was due. The 30s ticker does not mark a minute's delay. */
const LATE_MIN = 5;

const ar = (userId: string) => getUserById(userId)?.locale === 'ar';
const Tx = (userId: string, en: string, arText: string) => (ar(userId) ? arText : en);
const timeText = (userId: string, iso: string) => {
  const d = new Date(iso);
  const today = localOf(new Date()).date === localOf(d).date;
  const date = today ? { hour: '2-digit' as const, minute: '2-digit' as const } : { weekday: 'short' as const, day: 'numeric' as const, month: 'short' as const, hour: '2-digit' as const, minute: '2-digit' as const };
  return new Intl.DateTimeFormat(ar(userId) ? 'ar-AE-u-nu-latn' : 'en-GB', { ...date, timeZone: TIME_ZONE }).format(d);
};
function withDue(userId: string, r: N.ReminderRow, at: Date): string {
  if (at.getTime() - new Date(r.due_at).getTime() <= LATE_MIN * 60_000) return r.text;
  const when = timeText(userId, r.due_at);
  return `${r.text}\n${Tx(userId, `Was due ${when}.`, `كان موعده ${when}.`)}`;
}

// ---- marking a reminder ----------------------------------------------------------------------------------
export class RemindError extends Error {}
function mine(userId: string, id: string) {
  const r = N.getReminder(id);
  if (!r || r.user_id !== userId) throw new RemindError('Not found');
  return r;
}
export function doneReminder(userId: string, id: string) {
  const r = mine(userId, id);
  if (r.status === 'done' || r.status === 'cancelled') throw new RemindError('This reminder is already closed.');
  return N.setReminder(id, { status: 'done', done_at: new Date().toISOString() })!;
}
export function cancelReminder(userId: string, id: string) {
  const r = mine(userId, id);
  if (r.status === 'done' || r.status === 'cancelled') throw new RemindError('This reminder is already closed.');
  return N.setReminder(id, { status: 'cancelled' })!;
}
/** The next sensible "later": an hour from now, or tomorrow at nine. */
export function snoozeUntil(choice: 'hour' | 'tomorrow', from = new Date()) {
  if (choice === 'hour') return new Date(from.getTime() + 3_600_000);
  return localToDate(`${addDays(localOf(from).date, 1)}T09:00`)!;
}
export function snoozeReminder(userId: string, id: string, until: Date) {
  const r = mine(userId, id);
  if (r.status === 'done' || r.status === 'cancelled') throw new RemindError('This reminder is already closed.');
  if (r.snoozes >= MAX_SNOOZES) throw new RemindError('Snoozed too many times. Change its time or mark it done.');
  if (!(until.getTime() > Date.now() + 30_000)) throw new RemindError('Pick a time in the future.');
  return N.setReminder(id, { due_at: until.toISOString(), status: 'pending', sent_at: null, snoozes: r.snoozes + 1 })!;
}

/** A reminder whose reason has gone (N.whenDue) is cancelled rather than sent or listed. */
function stillWanted(r: N.ReminderRow) {
  if (!N.withdrawnWhenDue(r)) return true;
  N.setReminder(r.id, { status: 'cancelled' });
  return false;
}

// ---- sending ----------------------------------------------------------------------------------------------
async function deliver(userId: string, list: N.ReminderRow[], at: Date) {
  // A few at once reach out one by one; more than that as one list. Each stays under "Needs you"
  // until it is done or snoozed. Whether any of it reaches out now is the one rule (reach.ts).
  const one = list.length <= SEPARATE;
  for (const r of list) {
    N.setReminder(r.id, { status: 'sent', sent_at: at.toISOString() });
    const [row] = notify(`user:${userId}`, { kind: 'reminder', title: Tx(userId, 'Reminder', 'تذكير'), body: withDue(userId, r, at), href: r.thread_id ? `#/chat/${r.thread_id}` : '#/agent', attention: true, push: one, data: { reminderId: r.id } });
    record({ actor: 'agent:reminders', actorType: 'agent', action: 'reminder.sent', subject: r.id, summary: `Reminded: ${r.text.slice(0, 120)}`, data: { push: !!row?.push, held: !!row?.held } });
  }
  if (!one) {
    const lines = list.map((r) => `• ${r.text}`).join('\n');
    pushOnly(userId, { kind: 'summary', title: Tx(userId, `${list.length} reminders`, `${list.length} تذكيرات`), body: `${lines}\n\n${Tx(userId, 'Mark them done in Sullam.', 'علّمها منجزة في سُلّم.')}`, href: '#/agent', data: { reminders: list.map((r) => r.id) } });
  }
}

// ---- the morning brief -----------------------------------------------------------------------------------
const briefKey = (userId: string) => `resident.brief.${userId}`;
export interface BriefItem {
  at?: string;
  text: string;
  /** Where it came from on this Mac (round 15's Today card): an event, a reminder, or the unread mail line. */
  kind?: 'event' | 'reminder' | 'mail';
  /** The conversation it came from: what the brief may say outside Sullam follows its class (outside.ts). */
  thread?: string | null;
}
/** Today's meetings and reminders in time order, then replies still owed, then what waits for an OK. */
export function briefItems(userId: string, at = new Date()): BriefItem[] {
  const bounds = dayBounds(localOf(at).date);
  const dayStart = bounds.start.toISOString();
  const dayEnd = bounds.end.toISOString();
  const timed: BriefItem[] = [];
  for (const n of N.recentNotices(userId, new Date(at.getTime() - 30 * 86_400_000).toISOString())) {
    if (n.kind === 'event' && n.status === 'added' && n.detail.start >= dayStart && n.detail.start < dayEnd) timed.push({ at: n.detail.start, text: n.title, thread: n.thread_id });
  }
  const open: BriefItem[] = [];
  for (const r of N.upcomingReminders(userId, 200)) {
    if (r.status === 'pending' && r.due_at < dayEnd) {
      if (stillWanted(r)) timed.push({ at: r.due_at, text: r.text, thread: r.thread_id });
    } else if (r.status === 'sent') open.push({ text: Tx(userId, `Still open: ${r.text}`, `ما زال مفتوحًا: ${r.text}`), thread: r.thread_id });
  }
  timed.sort((a, b) => a.at!.localeCompare(b.at!));
  const waiting =
    (get<{ n: number }>("SELECT COUNT(*) AS n FROM approvals a JOIN jobs j ON j.id = a.job_id WHERE a.status = 'pending' AND j.user_id = ?", userId)?.n ?? 0) +
    (get<{ n: number }>("SELECT COUNT(*) AS n FROM questions q JOIN jobs j ON j.id = q.job_id WHERE q.status = 'pending' AND j.user_id = ?", userId)?.n ?? 0);
  const asks = waiting ? [{ text: Tx(userId, waiting === 1 ? 'One thing waits for your OK' : `${waiting} things wait for your OK`, waiting === 1 ? 'أمر واحد ينتظر موافقتك' : `${waiting} أمور تنتظر موافقتك`) }] : [];
  return [...timed, ...open, ...asks];
}
/**
 * More for the brief from elsewhere: today's events and due reminders on this Mac (server/mac, stage 11),
 * when the person switched those on. Given at most a few seconds; the brief goes out without them otherwise.
 */
type BriefSource = (userId: string, dayStart: string, dayEnd: string) => Promise<BriefItem[]>;
let briefSource: BriefSource | null = null;
export const setBriefSource = (fn: BriefSource) => (briefSource = fn);
export async function briefItemsFull(userId: string, at = new Date()): Promise<BriefItem[]> {
  const base = briefItems(userId, at);
  if (!briefSource) return base;
  const { start, end } = dayBounds(localOf(at).date);
  const more = await Promise.race([briefSource(userId, start.toISOString(), end.toISOString()).catch(() => []), new Promise<BriefItem[]>((r) => setTimeout(() => r([]), 5000))]);
  if (!more.length) return base;
  // An event Sullam itself added to Apple Calendar is shown once.
  const seen = new Set(base.map((x) => `${x.text.toLowerCase()}|${x.at?.slice(0, 16) || ''}`));
  const extra = more.filter((x) => !seen.has(`${x.text.toLowerCase()}|${x.at?.slice(0, 16) || ''}`));
  const timed = [...base.filter((x) => x.at), ...extra.filter((x) => x.at)].sort((a, b) => a.at!.localeCompare(b.at!));
  return [...timed, ...extra.filter((x) => !x.at), ...base.filter((x) => !x.at)];
}
/**
 * Today on this Mac for Home's Today card (round 15): the same items as the brief's, at most three seconds,
 * kept a minute per person so opening Home again does not ask the Mac's apps again.
 */
const macCache = new Map<string, { at: number; items: BriefItem[] }>();
export async function macToday(userId: string, at = new Date()): Promise<BriefItem[]> {
  if (!briefSource) return [];
  const hit = macCache.get(userId);
  if (hit && at.getTime() - hit.at < 60_000) return hit.items;
  const start = localToDate(`${localOf(at).date}T00:00`)!;
  const items = await Promise.race([briefSource(userId, start.toISOString(), new Date(start.getTime() + 86_400_000).toISOString()).catch(() => []), new Promise<BriefItem[]>((r) => setTimeout(() => r([]), 3000))]);
  macCache.set(userId, { at: at.getTime(), items });
  return items;
}
export const forgetMacToday = (userId?: string) => (userId ? macCache.delete(userId) : macCache.clear());

export function briefText(userId: string, items: BriefItem[]) {
  const top = items.slice(0, 5).map((x) => `• ${x.at ? `${timeText(userId, x.at)} ` : ''}${x.text}`);
  const more = items.length > 5 ? Tx(userId, `\n…and ${items.length - 5} more in Sullam`, `\n…و${items.length - 5} غيرها في سُلّم`) : '';
  return `${top.join('\n')}${more}`;
}

// ---- what the watches found, for the brief (round 19) --------------------------------------------------
const MAX_LINES = 12;
const clipTo = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
/** An item's name: a record's subject or title, else its line. */
export function itemName(text: string) {
  try {
    const o = JSON.parse(text);
    if (o && typeof o === 'object') {
      const v = o.subject ?? o.title ?? o.name ?? o.summary;
      if (typeof v === 'string' && v.trim()) return clipTo(v.replace(/\s+/g, ' ').trim(), 80);
    }
  } catch {
    /* a line of text */
  }
  return clipTo(text.replace(/\s+/g, ' ').trim(), 80);
}
const evRow = (r: any): EventRow => ({ ...r, facts: r.facts_json ? JSON.parse(r.facts_json) : null });
const labelOf = (g: { title: string; watch: any }) => (g.watch?.kind === 'tool' && g.watch.label) || g.title;

export interface Attention {
  /** Found since the last brief and sorted "can't wait" or "today", soonest first. */
  need: EventRow[];
  /** Sorted "can wait": a line each in the brief, no work. */
  later: EventRow[];
  /** What was looked at and turned up nothing that needs the person. */
  quiet: string[];
  setAside: number;
  unread: string[];
  own: { requests: number; costMicro: number };
  /** Something is watched: the brief has something to say even on a quiet day. */
  watched: boolean;
}

export function attention(userId: string, since: string, at = new Date()): Attention {
  const rows = all<any>("SELECT * FROM resident_events WHERE user_id = ? AND (last_seen >= ? OR (sorted_at >= ? AND status IN ('later','waiting','queued'))) ORDER BY last_seen DESC LIMIT 500", userId, since, since).map(evRow);
  const due = (e: EventRow) => (e.facts?.dueAt ? Date.parse(e.facts.dueAt) : Infinity);
  const need = rows
    .filter((e) => (e.level === 'now' || e.level === 'today') && ['waiting', 'queued', 'worked'].includes(e.status) && !e.outcome)
    .sort((a, b) => due(a) - due(b) || (a.level === b.level ? 0 : a.level === 'now' ? -1 : 1) || (a.last_seen < b.last_seen ? 1 : -1));
  const later = rows.filter((e) => e.status === 'later' && !e.outcome);
  const setAside = rows.filter((e) => e.status === 'set_aside' && e.last_seen >= since).length;
  const goals = R.liveGoals().filter((g) => g.user_id === userId && g.watch);
  const busy = new Set(need.map((e) => e.goal_id));
  const quiet: string[] = [];
  const unread: string[] = [];
  for (const g of goals) {
    const st = R.watchState(g.id);
    if (st?.error) unread.push(labelOf(g));
    else if (st?.checked_at && st.checked_at >= since && !busy.has(g.id)) quiet.push(labelOf(g));
  }
  const own = get<{ r: number; c: number }>("SELECT SUM(requests) AS r, SUM(cost_micro) AS c FROM usage_days WHERE user_id = ? AND source = 'own' AND day = ?", userId, dayOf(new Date(at.getTime() - 86_400_000)));
  return { need, later, quiet, setAside, unread, own: { requests: own?.r ?? 0, costMicro: own?.c ?? 0 }, watched: goals.length > 0 };
}

/** Where work on an item stands, and whether it already reached the person ("told you at 01:05"). */
function needLine(userId: string, e: EventRow) {
  const t = e.ticket_id ? R.getTicket(e.ticket_id) : undefined;
  const asks = t?.job_id ? get<{ n: number }>("SELECT COUNT(*) AS n FROM approvals WHERE job_id = ? AND status = 'pending'", t.job_id)?.n ?? 0 : 0;
  const state = asks ? Tx(userId, ' A draft waits for your OK.', ' مسودة بانتظار موافقتك.') : t?.status === 'done' ? Tx(userId, ' Ready to read.', ' جاهز للقراءة.') : t && ['queued', 'running', 'waiting'].includes(t.status) ? Tx(userId, ' Being prepared.', ' قيد الإعداد.') : '';
  const n = e.notice_id ? get<{ created_at: string; push_state: string | null }>('SELECT created_at, push_state FROM notifications WHERE id = ?', e.notice_id) : undefined;
  const told = n?.push_state === 'sent' ? Tx(userId, ` Told you at ${localOf(n.created_at).time}.`, ` أبلغتك عند ${localOf(n.created_at).time}.`) : '';
  return `• ${itemName(e.text)}${e.why ? ` — ${e.why}` : ''}${state}${told}`;
}

/** The brief, twelve lines at most: what needs the person, the day, then one line each for the rest. */
export function briefBody(userId: string, items: BriefItem[], a: Attention) {
  const T = (en: string, arText: string) => Tx(userId, en, arText);
  const needs = a.need.slice(0, 5);
  const head = needs.length ? [T(a.need.length === 1 ? 'One thing needs you today:' : `${a.need.length} things need you today:`, a.need.length === 1 ? 'أمر واحد يحتاجك اليوم:' : `${a.need.length} أمور تحتاجك اليوم:`), ...needs.map((e) => needLine(userId, e))] : [];
  const tail: string[] = [];
  if (a.later.length) tail.push(T(`Also new: ${a.later.slice(0, 3).map((e) => itemName(e.text)).join('; ')}${a.later.length > 3 ? ` (and ${a.later.length - 3} more)` : ''}`, `جديد أيضًا: ${a.later.slice(0, 3).map((e) => itemName(e.text)).join('؛ ')}${a.later.length > 3 ? ` (و${a.later.length - 3} غيرها)` : ''}`));
  if (a.quiet.length) tail.push(T(`Checked and quiet: ${a.quiet.join(', ')}`, `فُحص ولا جديد: ${a.quiet.join('، ')}`));
  if (a.setAside) tail.push(T(`Set aside: ${a.setAside}`, `تُرك جانبًا: ${a.setAside}`));
  if (a.unread.length) tail.push(T(`Could not read: ${a.unread.join(', ')}`, `تعذّرت قراءة: ${a.unread.join('، ')}`));
  if (a.own.requests) {
    const usd = a.own.costMicro >= 10_000 ? `USD ${(a.own.costMicro / 1e6).toFixed(2)}` : T('under USD 0.01', 'أقل من 0.01 دولار');
    tail.push(T(`Yesterday, Sullam’s own work: ${a.own.requests} request${a.own.requests === 1 ? '' : 's'}, about ${usd}`, `أمس، عمل سُلّم الذاتي: ${a.own.requests} طلبًا، بنحو ${usd}`));
  }
  const room = Math.max(0, MAX_LINES - head.length - tail.length);
  const fits = items.length <= room ? items.length : Math.max(0, room - 1);
  const day = items.slice(0, Math.min(5, fits)).map((x) => `• ${x.at ? `${timeText(userId, x.at)} ` : ''}${x.text}`);
  const rest = items.length - day.length;
  if (rest > 0) day.push(T(`…and ${rest} more in Sullam`, `…و${rest} غيرها في سُلّم`));
  const body = [...head, ...day, ...tail];
  if (!head.length && !items.length) body.unshift(T('Nothing needs you today.', 'لا شيء يحتاجك اليوم.'));
  return body.slice(0, MAX_LINES).join('\n');
}

const lastKey = (userId: string) => `resident.brief.last.${userId}`;
interface LastBrief {
  day: string;
  at: string;
  /** "Today" items in the brief: each may reach out once more, four waking hours later. */
  follow: string[];
  followed: boolean;
}

async function maybeBrief(userId: string, at: Date) {
  const p = getPrefs(userId);
  if (!p.brief.on || inQuiet(p, at)) return;
  const l = localOf(at);
  const start = localToDate(`${l.date}T${p.brief.at}`)!;
  const late = at.getTime() - start.getTime();
  if (late < 0 || late > BRIEF_WINDOW_MIN * 60_000) return;
  if (getSetting<string | null>(briefKey(userId), null) === l.date) return;
  setSetting(briefKey(userId), l.date);
  const items = await briefItemsFull(userId, at);
  const last = getSetting<LastBrief | null>(lastKey(userId), null);
  const since = last?.at && last.at < at.toISOString() ? last.at : new Date(at.getTime() - 86_400_000).toISOString();
  const a = attention(userId, since, at);
  // Nothing on the day and nothing watched: there is nothing to say.
  if (!items.length && !a.need.length && !a.watched && !a.later.length) return;
  const text = briefBody(userId, items, a);
  const title = Tx(userId, 'Your day', 'يومك');
  // A quiet day is written to Updates without reaching out.
  const loud = items.length > 0 || a.need.length > 0;
  const [row] = notify(`user:${userId}`, { kind: 'brief', title, body: text, href: '#/agent', attention: false, push: loud, data: { day: l.date, dataClass: highestClass([threadsClass(items.map((x) => x.thread)), foundClass([...a.need, ...a.later])]), ...(a.need.length ? { events: a.need.length } : {}) } });
  setSetting(lastKey(userId), { day: l.date, at: at.toISOString(), follow: a.need.filter((e) => e.level === 'today').slice(0, 5).map((e) => e.id), followed: false } satisfies LastBrief);
  logDecision({ userId, kind: 'brief', subject: userId, decision: loud ? 'sent' : 'bell', reason: `${a.need.length} need you, ${a.later.length} can wait, ${a.quiet.length} checked and quiet`, data: { need: a.need.map((e) => e.id), later: a.later.length, quiet: a.quiet, setAside: a.setAside, unread: a.unread }, at: at.toISOString() });
  record({ actor: 'agent:reminders', actorType: 'agent', action: 'brief.sent', subject: userId, summary: `Your day: ${items.length + a.need.length} item${items.length + a.need.length === 1 ? '' : 's'}`, data: { push: !!row?.push } });
}

/** Opened: the notification that told the person was read, or the conversation of the work was opened since. */
function opened(e: EventRow) {
  const n = e.notice_id ? get<{ read_at: string | null; created_at: string }>('SELECT read_at, created_at FROM notifications WHERE id = ?', e.notice_id) : undefined;
  if (n?.read_at) return true;
  const t = e.ticket_id ? R.getTicket(e.ticket_id) : undefined;
  const seen = t?.thread_id ? get<{ seen_at: string | null }>('SELECT seen_at FROM threads WHERE id = ?', t.thread_id)?.seen_at : null;
  return !!(seen && seen > (n?.created_at || e.sorted_at || e.first_seen));
}

/** One follow-up, four waking hours after the brief, for "today" items nobody has opened or acted on. */
export function maybeFollow(userId: string, at: Date) {
  const s = getSetting<LastBrief | null>(lastKey(userId), null);
  if (!s || s.followed || !s.follow?.length) return;
  const p = getPrefs(userId);
  if (inQuiet(p, at) || at < awakeDeadline(p, new Date(s.at), 4)) return;
  setSetting(lastKey(userId), { ...s, followed: true });
  const items = s.follow.map((id) => getEvent(id)).filter((e): e is EventRow => !!e && !e.outcome && !opened(e));
  if (!items.length) return;
  const first = items[0].ticket_id ? R.getTicket(items[0].ticket_id) : undefined;
  notify(`user:${userId}`, {
    kind: 'agent.followup',
    title: Tx(userId, items.length === 1 ? 'Still waiting for you' : `${items.length} things still wait for you`, items.length === 1 ? 'ما زال بانتظارك' : `${items.length} أمور ما زالت بانتظارك`),
    body: items.slice(0, 3).map((e) => needLine(userId, e)).join('\n'),
    href: first?.thread_id ? `#/chat/${first.thread_id}` : '#/agent',
    attention: false,
    push: true,
    data: { events: items.map((e) => e.id), dataClass: foundClass(items) },
  });
  for (const e of items) logDecision({ userId, kind: 'follow', subject: e.id, decision: 'sent', reason: 'Not opened four waking hours after the brief', at: at.toISOString() });
}

// ---- the clock --------------------------------------------------------------------------------------------
let timer: ReturnType<typeof setInterval> | null = null;
let running: Promise<void> | null = null;

/** One pass: due reminders out (outside quiet hours), then anyone's brief that is due. */
export function tick(at = new Date()): Promise<void> {
  if (running) return running;
  running = (async () => {
    const due = N.dueReminders(at.toISOString(), 500);
    const byUser = new Map<string, N.ReminderRow[]>();
    for (const r of due) byUser.set(r.user_id, [...(byUser.get(r.user_id) || []), r]);
    for (const [userId, list] of byUser) {
      if (!getUserById(userId)) {
        for (const r of list) N.setReminder(r.id, { status: 'cancelled' });
        continue;
      }
      const keep = list.filter(stillWanted);
      if (!keep.length || inQuiet(getPrefs(userId), at)) continue;
      await deliver(userId, keep, at).catch((e) => console.warn('[agent] reminders', (e as Error).message));
    }
    for (const u of listUsers()) {
      await maybeBrief(u.id, at).catch((e) => console.warn('[agent] brief', (e as Error).message));
      try {
        maybeFollow(u.id, at);
      } catch (e) {
        console.warn('[agent] follow-up', (e as Error).message);
      }
      // Once a week at the person's day and time: the review, and the rules it offers (review.ts).
      try {
        maybeReview(u.id, at);
      } catch (e) {
        console.warn('[agent] review', (e as Error).message);
      }
    }
  })().finally(() => {
    running = null;
  });
  return running;
}

export function startReminding() {
  if (timer) return;
  timer = setInterval(() => void tick(), TICK);
  timer.unref?.();
  void tick();
}
export function stopReminding() {
  if (timer) clearInterval(timer);
  timer = null;
}

// Done, an hour later, or tomorrow, from the phone.
registerPhoneAction('rm', (userId, id, choice) => {
  if (choice === 'done') {
    doneReminder(userId, id);
    return Tx(userId, 'Done', 'تم');
  }
  const r = snoozeReminder(userId, id, snoozeUntil(choice === 'hour' ? 'hour' : 'tomorrow'));
  return Tx(userId, `Later: ${timeText(userId, r.due_at)}`, `لاحقًا: ${timeText(userId, r.due_at)}`);
});
