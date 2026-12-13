// Reminders reach the person when they are due: in Sullam, on this computer's screen and on their phone.
// When and whether they reach out is the one rule in reach.ts (quiet hours, the day's number). Once a
// morning, a short brief lists the day: meetings, reminders, replies still owed and what waits for the
// person's OK, five lines at most. Nothing here calls a model.
import { getUserById, listUsers } from '../auth.ts';
import { get, getSetting, setSetting } from '../db.ts';
import { record } from '../ledger.ts';
import { notify, pushOnly } from '../notify.ts';
import * as N from './notices.ts';
import { getPrefs } from './prefs.ts';
import { registerPhoneAction } from './telegram.ts';
import { threadsClass } from './outside.ts';
import { inQuiet } from './reach.ts';
import { addDays, dayBounds, localOf, localToDate } from './when.ts';

export { inQuiet, pushesToday, takePush } from './reach.ts';

const TICK = Math.max(1000, Number(process.env.SULLAM_REMIND_TICK_MS) || 30_000);
/** At most this many separate pushes for one tick; more are listed in one message. */
const SEPARATE = 3;
/** The brief goes out in this window after its time (the computer may have been asleep), never later. */
const BRIEF_WINDOW_MIN = 180;
const MAX_SNOOZES = 20;

const ar = (userId: string) => getUserById(userId)?.locale === 'ar';
const Tx = (userId: string, en: string, arText: string) => (ar(userId) ? arText : en);
const timeText = (userId: string, iso: string) => {
  const d = new Date(iso);
  const today = localOf(new Date()).date === localOf(d).date;
  return new Intl.DateTimeFormat(ar(userId) ? 'ar-AE-u-nu-latn' : 'en-GB', today ? { hour: '2-digit', minute: '2-digit' } : { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(d);
};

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
    const [row] = notify(`user:${userId}`, { kind: 'reminder', title: Tx(userId, 'Reminder', 'تذكير'), body: r.text, href: r.thread_id ? `#/chat/${r.thread_id}` : '#/agent', attention: true, push: one, data: { reminderId: r.id } });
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
  // A quiet day sends nothing.
  if (!items.length) return;
  const text = briefText(userId, items);
  const title = Tx(userId, 'Your day', 'يومك');
  const [row] = notify(`user:${userId}`, { kind: 'brief', title, body: text, href: '#/agent', attention: false, push: true, data: { day: l.date, dataClass: threadsClass(items.map((x) => x.thread)) } });
  record({ actor: 'agent:reminders', actorType: 'agent', action: 'brief.sent', subject: userId, summary: `Your day: ${items.length} item${items.length === 1 ? '' : 's'}`, data: { push: !!row?.push } });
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
