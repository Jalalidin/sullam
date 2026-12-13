// One rule for when Sullam reaches out (the Mac's banner, the phone's notifications, Telegram). Every
// notification is written to the bell at once, without a sound. Then, for one person:
//   1. nothing reaches out during their quiet hours, except what they asked for themself a moment ago and
//      work that can't wait under a rule of theirs marked "even at night" (with a checked time, sort.ts);
//      the rest waits, and when quiet hours end the waiting items go out (three or fewer one by one,
//      more than that as one summary; approvals and questions always one by one);
//   2. what needs their OK or their answer, and work on what sorting found can't wait (sort.ts), always
//      reaches out outside quiet hours;
//   3. everything else (reports, reminders, the morning brief, failures) stops after the day's number.
// server/notify.ts asks this rule for every notification (setReachRule); the channels register there.
import { getUserById } from '../auth.ts';
import { all, getSetting, run, setSetting, uid } from '../db.ts';
import { pushOut, type NoticeRow, type NotifyInput, type Reach } from '../notify.ts';
import { getPrefs, type Prefs } from './prefs.ts';
import { localOf } from './when.ts';
import { logDecision } from './events.ts';

/** Kinds that ask the person to decide or answer: never held back by the day's number. */
export const NEEDS = new Set(['approval', 'question', 'agent.long']);
/** Beyond this many waiting items, one summary goes out instead of each. */
const ONE_BY_ONE = 3;
const TICK = Math.max(1000, Number(process.env.SULLAM_REACH_TICK_MS) || 30_000);

// ---- quiet hours and the day's number ---------------------------------------------------------------
export function inQuiet(p: Prefs, at: Date) {
  if (!p.quiet.on || p.quiet.from === p.quiet.to) return false;
  const t = localOf(at).time;
  return p.quiet.from < p.quiet.to ? t >= p.quiet.from && t < p.quiet.to : t >= p.quiet.from || t < p.quiet.to;
}
const pushKey = (userId: string) => `resident.pushes.${userId}`;
export function pushesToday(userId: string, at = new Date()) {
  const s = getSetting<{ day: string; n: number } | null>(pushKey(userId), null);
  return s && s.day === localOf(at).date ? s.n : 0;
}
/** Takes one push from today's allowance; false once the day's number is reached. */
export function takePush(userId: string, at = new Date()) {
  const n = pushesToday(userId, at);
  if (n >= getPrefs(userId).dailyCap) return false;
  setSetting(pushKey(userId), { day: localOf(at).date, n: n + 1 });
  return true;
}

/** `hours` of time outside quiet hours, counted from `from`: a request made at 23:00 lapses at 19:00 the next day, not 11:00. */
export function awakeDeadline(p: Prefs, from: Date, hours: number): Date {
  const step = 5 * 60_000;
  let left = hours * 3_600_000;
  let t = from.getTime();
  for (let guard = 0; left > 0 && guard < 50_000; guard++) {
    if (!inQuiet(p, new Date(t))) left -= step;
    t += step;
  }
  return new Date(t);
}

// ---- the rule ---------------------------------------------------------------------------------------
/** Why a notification went, waited or stayed in the bell. Kept on the notification (push_reason). */
export type ReachReason = 'unwanted' | 'quiet' | 'night' | 'asked' | 'needs' | 'level' | 'within' | 'cap' | 'read' | 'summary' | 'gone' | 'after_quiet';
/** The rule, with its reason. */
export function judge(userId: string, n: NotifyInput, wants: boolean, at = new Date()): { reach: Reach; reason: ReachReason } {
  if (!wants) return { reach: 'silent', reason: 'unwanted' };
  const p = getPrefs(userId);
  if (inQuiet(p, at) && !n.asked) {
    // One thing besides what the person just asked for comes through quiet hours: work that can't wait
    // under a rule they wrote themselves and marked "even at night", on an item with a time Sullam checked
    // (sort.ts). Approvals and questions still wait for the morning.
    if (n.data?.night === true && n.data?.level === 'now' && !NEEDS.has(n.kind)) return { reach: 'now', reason: 'night' };
    return { reach: 'hold', reason: 'quiet' };
  }
  if (n.asked) return { reach: 'now', reason: 'asked' };
  if (NEEDS.has(n.kind)) return { reach: 'now', reason: 'needs' };
  // Work on something sorting found can't wait (a rule of the person's, or a checked time within hours):
  // it is not held back by the day's number.
  if (n.data?.level === 'now') return { reach: 'now', reason: 'level' };
  return takePush(userId, at) ? { reach: 'now', reason: 'within' } : { reach: 'silent', reason: 'cap' };
}
export function decide(userId: string, n: NotifyInput, wants: boolean, at = new Date()): Reach {
  return judge(userId, n, wants, at).reach;
}

// ---- when quiet hours end -------------------------------------------------------------------------------
const ar = (userId: string) => getUserById(userId)?.locale === 'ar';
const Tx = (userId: string, en: string, arText: string) => (ar(userId) ? arText : en);
const rowOf = (r: any): NoticeRow => ({ id: r.id, user_id: r.user_id, kind: r.kind, title: r.title, body: r.body, href: r.href, attention: !!r.attention, data: r.data_json ? JSON.parse(r.data_json) : null, created_at: r.created_at });

/** Sends what waited for quiet hours to end, for everyone whose quiet hours are over. What was read meanwhile stays quiet. */
export function flush(at = new Date()) {
  const held = all<any>("SELECT * FROM notifications WHERE push_state = 'held' ORDER BY created_at");
  const byUser = new Map<string, any[]>();
  for (const r of held) byUser.set(r.user_id, [...(byUser.get(r.user_id) || []), r]);
  let sent = 0;
  for (const [userId, rows] of byUser) {
    if (!getUserById(userId)) {
      run("UPDATE notifications SET push_state = 'dropped', push_reason = 'gone' WHERE user_id = ? AND push_state = 'held'", userId);
      continue;
    }
    if (inQuiet(getPrefs(userId), at)) continue;
    const set = (id: string, state: string, reason: ReachReason) => run('UPDATE notifications SET push_state = ?, push_reason = ? WHERE id = ?', state, reason, id);
    const unread = rows.filter((r) => !r.read_at);
    for (const r of rows) if (r.read_at) set(r.id, 'dropped', 'read');
    const needs = unread.filter((r) => NEEDS.has(r.kind));
    const rest = unread.filter((r) => !NEEDS.has(r.kind));
    for (const r of needs) {
      set(r.id, 'sent', 'after_quiet');
      pushOut(rowOf(r));
      sent++;
    }
    if (rest.length <= ONE_BY_ONE) {
      for (const r of rest) {
        if (!takePush(userId, at)) {
          set(r.id, 'dropped', 'cap');
          continue;
        }
        set(r.id, 'sent', 'after_quiet');
        pushOut(rowOf(r));
        sent++;
      }
    } else if (!takePush(userId, at)) {
      // The day's number is reached: the summary does not go, and each item says so.
      for (const r of rest) set(r.id, 'dropped', 'cap');
      logDecision({ userId, kind: 'reach', decision: 'dropped', reason: 'cap', data: { summary: true, held: rest.map((r) => r.id) }, at: at.toISOString() });
    } else {
      for (const r of rest) set(r.id, 'sent', 'summary');
      const lines = rest.slice(0, 5).map((r) => `• ${r.title}`);
      const more = rest.length - lines.length;
      pushOut({
        id: uid('push_'),
        user_id: userId,
        kind: 'summary',
        title: Tx(userId, `${rest.length} things while it was quiet`, `${rest.length} أمور خلال ساعات الهدوء`),
        body: `${lines.join('\n')}${more > 0 ? Tx(userId, `\n…and ${more} more in Sullam`, `\n…و${more} غيرها في سُلّم`) : ''}`,
        href: '#/activity',
        attention: false,
        data: { held: rest.map((r) => r.id) },
        created_at: at.toISOString(),
      });
      sent++;
    }
  }
  return sent;
}

let timer: ReturnType<typeof setInterval> | null = null;
export function startReach() {
  if (timer) return;
  timer = setInterval(() => {
    try {
      flush();
    } catch (e) {
      console.warn('[agent] reach', (e as Error).message);
    }
  }, TICK);
  timer.unref?.();
}
export function stopReach() {
  if (timer) clearInterval(timer);
  timer = null;
}

/** What the Reaching you page shows for today. */
export function reachToday(userId: string, at = new Date()) {
  const p = getPrefs(userId);
  const held = all<{ n: number }>("SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND push_state = 'held' AND read_at IS NULL", userId)[0]?.n ?? 0;
  return { sent: pushesToday(userId, at), cap: p.dailyCap, held, quietNow: inQuiet(p, at) };
}
