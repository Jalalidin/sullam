// Learning in the open (round 19, layer 08). Sullam's own rule holds: it proposes, never changes by itself.
//   - outcomes: each thing it told the person can be marked useful or not useful; opening it counts as opened,
//     and a day unread as ignored. Kept on the found item and in the decision log.
//   - proposals: five "not useful" or ignored in a row for one goal and one sender offer a "tell me less"
//     rule; five answered within ten minutes offer a "tell me more" one. Nothing changes until the person
//     taps Apply. A time within 12 hours still comes through (sort.ts), whatever a rule says.
//   - the weekly review: what was told and how much was useful, briefs, items set aside, requests for an OK
//     and how they ended, the median time to answer, Sullam's own work and its cost, and the proposals.
// No model is asked here.
import { getUserById, listUsers } from '../auth.ts';
import { all, get, getSetting, run, setSetting } from '../db.ts';
import { notify, onRead } from '../notify.ts';
import { record } from '../ledger.ts';
import { addRule, listRules } from './attention-rules.ts';
import { decisions, logDecision, setEvent, type EventRow } from './events.ts';
import { getPrefs } from './prefs.ts';
import { addDays, localOf, localToDate } from './when.ts';
import { getGoal, getTicket } from './store.ts';
import { workClass } from './outside.ts';
import { highestClass } from '../agent/clearance.ts';
import { dayOf } from '../usage/store.ts';
import { registerPhoneAction } from './telegram.ts';

const DAY = 86_400_000;
const IN_A_ROW = 5;
const FAST_MS = 10 * 60_000;

const ar = (userId: string) => getUserById(userId)?.locale === 'ar';
const Tx = (userId: string, en: string, arText: string) => (ar(userId) ? arText : en);
const evRow = (r: any): EventRow => ({ ...r, facts: r.facts_json ? JSON.parse(r.facts_json) : null });

// ---- outcomes ----------------------------------------------------------------------------------------------
export type Outcome = 'useful' | 'not_useful' | 'opened' | 'acted' | 'ignored';
const STRONG = new Set<Outcome>(['useful', 'not_useful', 'acted']);

/** Marks the items one notification told the person about. A weaker outcome never replaces a stronger one. */
export function markOutcome(userId: string, noticeId: string, outcome: Outcome, at = new Date()): number {
  const items = all<any>('SELECT * FROM resident_events WHERE user_id = ? AND notice_id = ?', userId, noticeId).map(evRow);
  let n = 0;
  for (const e of items) {
    if (e.outcome && (STRONG.has(e.outcome as Outcome) || e.outcome === outcome) && !STRONG.has(outcome)) continue;
    setEvent(e.id, { outcome, outcome_at: at.toISOString() });
    n++;
  }
  if (n) logDecision({ userId, kind: 'outcome', subject: noticeId, decision: outcome, reason: `${n} item${n === 1 ? '' : 's'}`, data: { items: items.map((e) => e.id) }, at: at.toISOString() });
  // The bell shows what the person said, so the buttons do not ask twice.
  if (n && STRONG.has(outcome)) run("UPDATE notifications SET data_json = json_set(COALESCE(data_json, '{}'), '$.outcome', ?) WHERE id = ? AND user_id = ?", outcome, noticeId, userId);
  return n;
}

// Opening a notification counts as opened; "Mark all read" does not.
onRead((userId, id) => {
  if (id) markOutcome(userId, id, 'opened');
});
// Useful / Not useful from Telegram (oc:<notice>:u|n).
registerPhoneAction('oc', (userId, id, choice) => {
  const n = markOutcome(userId, id, choice === 'u' ? 'useful' : 'not_useful');
  return n ? Tx(userId, choice === 'u' ? 'Marked useful. Thank you.' : 'Marked not useful. Sullam will offer a rule if this keeps happening.', choice === 'u' ? 'عُلّم مفيدًا. شكرًا.' : 'عُلّم غير مفيد. سيقترح سُلّم قاعدة إن تكرر ذلك.') : Tx(userId, 'Nothing to mark.', 'لا شيء لتعليمه.');
});

/** Things told a day ago and never opened count as ignored. */
export function sweepIgnored(at = new Date()) {
  const before = new Date(at.getTime() - DAY).toISOString();
  const rows = all<{ user_id: string; id: string }>(
    `SELECT DISTINCT n.user_id, n.id FROM notifications n JOIN resident_events e ON e.notice_id = n.id
     WHERE n.read_at IS NULL AND n.created_at < ? AND e.outcome IS NULL`,
    before,
  );
  for (const r of rows) markOutcome(r.user_id, r.id, 'ignored', at);
}

// ---- proposals ---------------------------------------------------------------------------------------------
export interface Proposal {
  goalId: string;
  from: string;
  effect: 'loud' | 'quiet';
  why: string;
}
const senderOf = (e: EventRow) => (e.facts?.from || '').toLowerCase().trim();

/** What the outcomes suggest, as rules the person may apply. Already proposed or kept rules are left out. */
export function proposals(userId: string, at = new Date()): Proposal[] {
  const since = new Date(at.getTime() - 30 * DAY).toISOString();
  const told = all<any>(
    `SELECT e.*, n.read_at AS n_read, n.created_at AS n_at FROM resident_events e JOIN notifications n ON n.id = e.notice_id
     WHERE e.user_id = ? AND e.last_seen >= ? ORDER BY e.last_seen`,
    userId,
    since,
  ).map((r) => ({ ...evRow(r), n_read: r.n_read as string | null, n_at: r.n_at as string }));
  const groups = new Map<string, typeof told>();
  for (const e of told) {
    const from = senderOf(e);
    if (!from) continue;
    const k = `${e.goal_id}|${from}`;
    groups.set(k, [...(groups.get(k) || []), e]);
  }
  const have = listRules(userId, true).map((r) => r.text.toLowerCase());
  const out: Proposal[] = [];
  for (const [k, list] of groups) {
    const [goalId, from] = k.split('|');
    if (have.some((t) => t.includes(from))) continue;
    const last = list.slice(-IN_A_ROW);
    if (last.length < IN_A_ROW) continue;
    // Nothing the person marked useful, and nothing that could not wait, is offered for quieting.
    if (last.every((e) => e.outcome === 'not_useful' || e.outcome === 'ignored') && !last.some((e) => e.level === 'now'))
      out.push({ goalId, from, effect: 'quiet', why: `The last ${IN_A_ROW} from ${from} were marked not useful or left unread.` });
    else if (last.every((e) => e.n_read && Date.parse(e.n_read) - Date.parse(e.n_at) <= FAST_MS))
      out.push({ goalId, from, effect: 'loud', why: `You opened the last ${IN_A_ROW} from ${from} within ten minutes.` });
  }
  return out;
}

/** Offers each proposal as a rule waiting for Apply (Settings → Reaching you). Returns the rules offered. */
export function offerProposals(userId: string, at = new Date()) {
  return proposals(userId, at).map((p) => {
    const rule = addRule({ userId, goalId: p.goalId, text: p.effect === 'quiet' ? `Mail from ${p.from}` : `Mail from ${p.from}`, effect: p.effect, madeBy: 'review', status: 'proposed', why: p.why });
    logDecision({ userId, kind: 'rule', subject: rule.id, decision: 'proposed', reason: p.why, data: { effect: p.effect, from: p.from, goal: p.goalId }, at: at.toISOString() });
    return rule;
  });
}

// ---- the weekly review -------------------------------------------------------------------------------------
export interface Review {
  from: string;
  to: string;
  told: number;
  useful: number;
  notUseful: number;
  ignored: number;
  briefs: number;
  setAside: number;
  asked: number;
  answered: { approved: number; declined: number; lapsed: number; waiting: number };
  medianMinutes: number | null;
  own: { requests: number; costMicro: number };
  proposals: { id: string; text: string; effect: 'loud' | 'quiet'; why: string | null }[];
}

export function weekReview(userId: string, at = new Date()): Review {
  const from = new Date(at.getTime() - 7 * DAY).toISOString();
  const to = at.toISOString();
  const told = all<any>("SELECT id FROM notifications WHERE user_id = ? AND kind IN ('agent.report','agent.followup') AND created_at >= ? AND created_at < ? AND push_state = 'sent'", userId, from, to).length;
  const outcomes = all<{ outcome: string; n: number }>('SELECT outcome, COUNT(*) AS n FROM resident_events WHERE user_id = ? AND outcome_at >= ? AND outcome_at < ? GROUP BY outcome', userId, from, to);
  const count = (o: string) => outcomes.find((x) => x.outcome === o)?.n ?? 0;
  const briefs = all<any>("SELECT id FROM notifications WHERE user_id = ? AND kind = 'brief' AND created_at >= ? AND created_at < ?", userId, from, to).length;
  const setAside = get<{ n: number }>("SELECT COUNT(*) AS n FROM resident_events WHERE user_id = ? AND status = 'set_aside' AND last_seen >= ? AND last_seen < ?", userId, from, to)?.n ?? 0;
  const asks = all<{ status: string; created_at: string; decided_at: string | null }>(
    'SELECT a.status, a.created_at, a.decided_at FROM approvals a JOIN jobs j ON j.id = a.job_id WHERE j.user_id = ? AND a.created_at >= ? AND a.created_at < ?',
    userId,
    from,
    to,
  );
  const answered = { approved: 0, declined: 0, lapsed: 0, waiting: 0 };
  const waits: number[] = [];
  for (const a of asks) {
    if (a.status === 'approved' || a.status === 'done') answered.approved++;
    else if (a.status === 'rejected' || a.status === 'denied') answered.declined++;
    else if (a.status === 'expired') answered.lapsed++;
    else if (a.status === 'pending') answered.waiting++;
    if (a.decided_at && a.status !== 'expired') waits.push(Date.parse(a.decided_at) - Date.parse(a.created_at));
  }
  waits.sort((x, y) => x - y);
  const medianMinutes = waits.length ? Math.round((waits.length % 2 ? waits[(waits.length - 1) / 2] : (waits[waits.length / 2 - 1] + waits[waits.length / 2]) / 2) / 60_000) : null;
  const own = get<{ r: number; c: number }>("SELECT SUM(requests) AS r, SUM(cost_micro) AS c FROM usage_days WHERE user_id = ? AND source = 'own' AND day >= ? AND day <= ?", userId, dayOf(new Date(at.getTime() - 7 * DAY)), dayOf(at));
  const offered = listRules(userId).filter((r) => r.status === 'proposed');
  return {
    from,
    to,
    told,
    useful: count('useful'),
    notUseful: count('not_useful'),
    ignored: count('ignored'),
    briefs,
    setAside,
    asked: asks.length,
    answered,
    medianMinutes,
    own: { requests: own?.r ?? 0, costMicro: own?.c ?? 0 },
    proposals: offered.map((r) => ({ id: r.id, text: r.text, effect: r.effect, why: r.why })),
  };
}

export function reviewText(userId: string, r: Review) {
  const L = (en: string, a: string) => Tx(userId, en, a);
  const usd = (m: number) => (m >= 10_000 ? `USD ${(m / 1e6).toFixed(2)}` : L('under USD 0.01', 'أقل من 0.01 دولار'));
  const lines = [
    L(`Told you ${r.told} time${r.told === 1 ? '' : 's'}; you marked ${r.useful} useful and ${r.notUseful} not useful, ${r.ignored} left unread.`, `أبلغك ${r.told} مرة؛ علّمت ${r.useful} مفيدًا و${r.notUseful} غير مفيد، وبقي ${r.ignored} دون قراءة.`),
    L(`${r.briefs} morning brief${r.briefs === 1 ? '' : 's'}; ${r.setAside} thing${r.setAside === 1 ? '' : 's'} set aside.`, `${r.briefs} موجز صباحي؛ و${r.setAside} أمر تُرك جانبًا.`),
    r.asked
      ? L(`Asked for your OK ${r.asked} time${r.asked === 1 ? '' : 's'}: ${r.answered.approved} approved, ${r.answered.declined} declined, ${r.answered.lapsed} lapsed, ${r.answered.waiting} waiting${r.medianMinutes != null ? `; you answered in about ${r.medianMinutes} minutes` : ''}.`, `طلب موافقتك ${r.asked} مرة: ${r.answered.approved} موافقة، ${r.answered.declined} رفض، ${r.answered.lapsed} انتهت مهلته، ${r.answered.waiting} بالانتظار${r.medianMinutes != null ? `؛ أجبت خلال ${r.medianMinutes} دقيقة تقريبًا` : ''}.`)
      : L('Asked for your OK: none.', 'طلب موافقتك: لا شيء.'),
    r.own.requests ? L(`Sullam’s own work: ${r.own.requests} requests, about ${usd(r.own.costMicro)}.`, `عمل سُلّم الذاتي: ${r.own.requests} طلبًا، بنحو ${usd(r.own.costMicro)}.`) : '',
    ...r.proposals.slice(0, 3).map((p) => L(`Offered: ${p.effect === 'quiet' ? 'tell me less about' : 'tell me more about'} “${p.text}”. Apply or keep as is in Settings → Reaching you.`, `مقترح: ${p.effect === 'quiet' ? 'أخبرني أقل عن' : 'أخبرني أكثر عن'} «${p.text}». طبّقه أو أبقِ كما هو من الإعدادات ← طرق الوصول إليك.`)),
  ];
  return lines.filter(Boolean).join('\n');
}

/**
 * The class of what the watches found, so outside.ts can decide what of a brief or a review may show outside
 * Sullam: each item's work, or for an item with no work yet (or a rule offered about a goal), the last work
 * its goal did.
 */
export function foundClass(list: { ticket_id?: string | null; goal_id: string | null }[]) {
  return highestClass(
    list.map((e) => {
      const t = getTicket(e.ticket_id || (e.goal_id && getGoal(e.goal_id)?.last_ticket) || '');
      return t ? workClass(t.job_id, t.thread_id) : null;
    }),
  );
}

const reviewKey = (userId: string) => `resident.review.${userId}`;
/** Once a week at the person's chosen day and time (prefs.review): the review goes to the bell. */
export function maybeReview(userId: string, at = new Date()) {
  const p = getPrefs(userId);
  if (!p.review.on) return null;
  const l = localOf(at);
  const wd = new Date(`${l.date}T12:00:00Z`).getUTCDay();
  if (wd !== p.review.day) return null;
  const start = localToDate(`${l.date}T${p.review.at}`)!;
  const late = at.getTime() - start.getTime();
  if (late < 0 || late > 6 * 3_600_000) return null;
  if (getSetting<string | null>(reviewKey(userId), null) === l.date) return null;
  setSetting(reviewKey(userId), l.date);
  sweepIgnored(at);
  offerProposals(userId, at);
  const r = weekReview(userId, at);
  // A week with nothing told, asked or done says nothing.
  if (!r.told && !r.asked && !r.briefs && !r.setAside && !r.own.requests && !r.proposals.length) return null;
  const [row] = notify(`user:${userId}`, { kind: 'review', title: Tx(userId, 'Your week with Sullam', 'أسبوعك مع سُلّم'), body: reviewText(userId, r), href: '#/agent/history', attention: false, push: true, data: { week: addDays(l.date, -7), dataClass: foundClass(listRules(userId).filter((x) => x.status === 'proposed')) } });
  logDecision({ userId, kind: 'review', subject: userId, decision: 'sent', reason: `${r.told} told, ${r.asked} asked`, data: r, at: at.toISOString() });
  record({ actor: 'agent:review', actorType: 'agent', action: 'agent.review.sent', subject: userId, summary: `Weekly review: ${r.told} told, ${r.asked} asked`, data: { push: !!row?.push } });
  return r;
}

export function reviewTick(at = new Date()) {
  for (const u of listUsers()) {
    try {
      maybeReview(u.id, at);
    } catch (e) {
      console.warn('[agent] review', (e as Error).message);
    }
  }
}

/** For "why didn't you tell me about X?": the found items whose words match, with every decision about them. */
export function explain(userId: string, words: string, days = 14) {
  const since = new Date(Date.now() - days * DAY).toISOString();
  const terms = words.toLowerCase().match(/[\p{L}\d]{3,}/gu) || [];
  if (!terms.length) return [];
  const items = all<any>('SELECT * FROM resident_events WHERE user_id = ? AND last_seen >= ? ORDER BY last_seen DESC LIMIT 400', userId, since)
    .map(evRow)
    .filter((e) => terms.every((t) => e.text.toLowerCase().includes(t)))
    .slice(0, 5);
  return items.map((e) => ({
    item: e,
    goal: getGoal(e.goal_id)?.title ?? null,
    steps: decisions(userId, { subject: e.id, limit: 20 }).reverse(),
    told: e.notice_id ? get<any>('SELECT id, created_at, push_state, push_reason, read_at FROM notifications WHERE id = ?', e.notice_id) ?? null : null,
  }));
}
