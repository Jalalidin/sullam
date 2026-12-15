// How much is asked of the AI accounts, counted at the one place every model call passes
// (server/providers/router.ts chatStream): one row per day, person, account, model, source and purpose.
// "you" is what the person asked for (their chats, with their titles and summaries, notes of their
// meetings); "own" is what Sullam starts by itself (agents' runs and watches, noticing, the nightly memory
// review, scheduled workflows). Each person can cap Sullam's own work per day (300 to start with), and
// everything (off to start with), and set a monthly spending limit in dollars for priced requests (round
// 15, off to start with): told once at 80%, and at the limit new chats and Sullam's own work wait for the
// 1st. The days and months are the office clock (issue 475).
import { all, get, getSetting, registerMigration, run, setSetting } from '../db.ts';
import { TIME_ZONE } from '../resident/when.ts';

registerMigration(
  '140_usage',
  `
CREATE TABLE usage_days (
  day TEXT NOT NULL, user_id TEXT NOT NULL, account TEXT NOT NULL, model TEXT NOT NULL, source TEXT NOT NULL, what TEXT NOT NULL,
  requests INTEGER NOT NULL DEFAULT 0, tokens_in INTEGER NOT NULL DEFAULT 0, tokens_out INTEGER NOT NULL DEFAULT 0, tokens_cached INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, user_id, account, model, source, what)
);
CREATE INDEX usage_days_user ON usage_days(user_id, day);
`,
);
// What each request cost, in millionths of a US dollar at the price known when it was made
// (server/providers/facts.ts), the tokens written to a vendor's cache, and how many requests to a
// metered model had no known price.
registerMigration(
  '143_usage_cost',
  `ALTER TABLE usage_days ADD COLUMN tokens_cache_write INTEGER NOT NULL DEFAULT 0;
ALTER TABLE usage_days ADD COLUMN cost_micro INTEGER NOT NULL DEFAULT 0;
ALTER TABLE usage_days ADD COLUMN unpriced INTEGER NOT NULL DEFAULT 0;`,
);

export type UseSource = 'you' | 'own';
export interface Use {
  userId: string | null;
  source: UseSource;
  /** What it was for, in one word: chat, title, summary, check, noticing, memory, agent, routine, meeting… */
  what: string;
}

/** Today on the office clock, as YYYY-MM-DD. */
export const dayOf = (at = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);

export interface Limits {
  /** Requests a day for Sullam's own work; 0: no limit. */
  own: number;
  /** Requests a day for everything; 0: no limit. */
  all: number;
  /** US dollars a calendar month, estimated at list prices, for priced requests; 0: no limit. */
  monthUsd: number;
}
export const DEFAULT_LIMITS: Limits = { own: 300, all: 0, monthUsd: 0 };
const limitsKey = (userId: string) => `usage.limits.${userId}`;
export const getLimits = (userId: string): Limits => ({ ...DEFAULT_LIMITS, ...getSetting<Partial<Limits>>(limitsKey(userId), {}) });
export const setLimits = (userId: string, l: Limits) => setSetting(limitsKey(userId), l);

/** This month on this computer's clock, as YYYY-MM. */
export const monthOf = (at = new Date()) => dayOf(at).slice(0, 7);
/** What this month's priced requests cost so far, in millionths of a US dollar. */
export const monthCost = (userId: string, at = new Date()) => get<{ c: number }>('SELECT SUM(cost_micro) AS c FROM usage_days WHERE user_id = ? AND day >= ? AND day <= ?', userId, `${monthOf(at)}-01`, `${monthOf(at)}-31`)?.c ?? 0;
/** The share of the monthly limit at which the person is warned. */
export const MONTH_WARN = 0.8;
const monthOver = (userId: string, l: Limits, at: Date) => l.monthUsd > 0 && monthCost(userId, at) >= l.monthUsd * 1e6;

/** Told when a limit is first reached on a day (server/usage/index.ts says so to the person, once). */
type Reached = (userId: string, which: 'own' | 'all' | 'month80' | 'month', limit: number) => void;
let onReached: Reached | null = null;
export const setOnReached = (fn: Reached) => void (onReached = fn);

export function recordUse(use: Use, account: string, model: string, t: { in?: number; out?: number; cached?: number; cacheWrite?: number; cost?: number | null; unpriced?: boolean }, at = new Date()) {
  const day = dayOf(at);
  const user = use.userId || '';
  const n = (v: number | null | undefined) => Math.max(0, Math.round(v || 0));
  run(
    `INSERT INTO usage_days (day, user_id, account, model, source, what, requests, tokens_in, tokens_out, tokens_cached, tokens_cache_write, cost_micro, unpriced) VALUES (?,?,?,?,?,?,1,?,?,?,?,?,?)
     ON CONFLICT(day, user_id, account, model, source, what) DO UPDATE SET requests = requests + 1, tokens_in = tokens_in + excluded.tokens_in, tokens_out = tokens_out + excluded.tokens_out, tokens_cached = tokens_cached + excluded.tokens_cached,
       tokens_cache_write = tokens_cache_write + excluded.tokens_cache_write, cost_micro = cost_micro + excluded.cost_micro, unpriced = unpriced + excluded.unpriced`,
    day,
    user,
    account,
    model,
    use.source,
    use.what,
    n(t.in),
    n(t.out),
    n(t.cached),
    n(t.cacheWrite),
    n(t.cost),
    t.unpriced ? 1 : 0,
  );
  if (!use.userId || !onReached) return;
  const l = getLimits(use.userId);
  const c = countToday(use.userId, at);
  if (use.source === 'own' && l.own && c.own === l.own) onReached(use.userId, 'own', l.own);
  if (l.all && c.you + c.own === l.all) onReached(use.userId, 'all', l.all);
  // The monthly limit: crossing 80%, then crossing the limit, each said once (index.ts keeps who was told).
  const spent = n(t.cost);
  if (l.monthUsd > 0 && spent > 0) {
    const after = monthCost(use.userId, at);
    const before = after - spent;
    const cap = l.monthUsd * 1e6;
    if (before < cap * MONTH_WARN && after >= cap * MONTH_WARN && after < cap) onReached(use.userId, 'month80', l.monthUsd);
    if (before < cap && after >= cap) onReached(use.userId, 'month', l.monthUsd);
  }
}

export function countToday(userId: string, at = new Date()) {
  const rows = all<{ source: UseSource; n: number }>('SELECT source, SUM(requests) AS n FROM usage_days WHERE user_id = ? AND day = ? GROUP BY source', userId, dayOf(at));
  const you = rows.find((r) => r.source === 'you')?.n ?? 0;
  const own = rows.find((r) => r.source === 'own')?.n ?? 0;
  return { you, own, total: you + own };
}

/** Why Sullam's own work may not start now, or null. Work already running finishes. */
export function ownBlocked(userId: string, at = new Date()): { en: string; ar: string } | null {
  const l = getLimits(userId);
  const c = countToday(userId, at);
  if (l.own && c.own >= l.own) return { en: `Today's limit for Sullam's own work (${l.own} requests) is reached; it starts again at midnight`, ar: `بلغ عمل سُلّم الذاتي حدّه اليومي (${l.own} طلبًا)؛ يبدأ من جديد عند منتصف الليل` };
  if (l.all && c.total >= l.all) return { en: `Today's limit (${l.all} requests) is reached; it starts again at midnight`, ar: `بلغ الحد اليومي (${l.all} طلبًا)؛ يبدأ من جديد عند منتصف الليل` };
  if (monthOver(userId, l, at)) return { en: `This month's spending limit (USD ${l.monthUsd}) is reached; it starts again on the 1st`, ar: `بلغ حد الإنفاق لهذا الشهر (${l.monthUsd} دولار أمريكي)؛ يبدأ من جديد في أول الشهر` };
  return null;
}

/** Why a new chat may not start now (the limit for everything), or null. */
export function allBlocked(userId: string, at = new Date()): { en: string; ar: string } | null {
  const l = getLimits(userId);
  if (monthOver(userId, l, at)) return { en: `This month's spending limit of USD ${l.monthUsd} is reached (Settings → Usage). Raise it, or chats start again on the 1st.`, ar: `بلغ حد الإنفاق لهذا الشهر البالغ ${l.monthUsd} دولار أمريكي (الإعدادات ← الاستخدام). ارفعه، أو تبدأ المحادثات من جديد في أول الشهر.` };
  if (!l.all) return null;
  return countToday(userId, at).total >= l.all ? { en: `Today's limit of ${l.all} requests is reached (Settings → Usage). It starts again at midnight.`, ar: `بلغ الحد اليومي البالغ ${l.all} طلبًا (الإعدادات ← الاستخدام). يبدأ من جديد عند منتصف الليل.` } : null;
}

/** The last seven days, oldest first, for the bars on the Usage page. */
export function week(userId: string, at = new Date()) {
  const days: string[] = [];
  for (let i = 6; i >= 0; i--) days.push(dayOf(new Date(at.getTime() - i * 86_400_000)));
  const rows = all<{ day: string; source: UseSource; n: number }>(`SELECT day, source, SUM(requests) AS n FROM usage_days WHERE user_id = ? AND day >= ? GROUP BY day, source`, userId, days[0]);
  return days.map((day) => ({ day, you: rows.find((r) => r.day === day && r.source === 'you')?.n ?? 0, own: rows.find((r) => r.day === day && r.source === 'own')?.n ?? 0 }));
}

export const byAccount = (userId: string, day: string) =>
  all<{ account: string; model: string; requests: number; tokens_in: number; tokens_out: number; tokens_cached: number; cost_micro: number; unpriced: number }>(
    'SELECT account, model, SUM(requests) AS requests, SUM(tokens_in) AS tokens_in, SUM(tokens_out) AS tokens_out, SUM(tokens_cached) AS tokens_cached, SUM(cost_micro) AS cost_micro, SUM(unpriced) AS unpriced FROM usage_days WHERE user_id = ? AND day = ? GROUP BY account, model ORDER BY requests DESC',
    userId,
    day,
  );

/** Estimated cost, in millionths of a US dollar, today and over the last seven days. */
export function costs(userId: string, at = new Date()) {
  const from = dayOf(new Date(at.getTime() - 6 * 86_400_000));
  const today = get<{ c: number; u: number }>('SELECT SUM(cost_micro) AS c, SUM(unpriced) AS u FROM usage_days WHERE user_id = ? AND day = ?', userId, dayOf(at));
  const week = get<{ c: number; u: number }>('SELECT SUM(cost_micro) AS c, SUM(unpriced) AS u FROM usage_days WHERE user_id = ? AND day >= ?', userId, from);
  return { today: today?.c ?? 0, week: week?.c ?? 0, unpricedToday: today?.u ?? 0, unpricedWeek: week?.u ?? 0 };
}
export const byWhat = (userId: string, day: string) => all<{ what: string; source: UseSource; requests: number }>('SELECT what, source, SUM(requests) AS requests FROM usage_days WHERE user_id = ? AND day = ? GROUP BY what, source ORDER BY requests DESC', userId, day);
export const totalToday = (userId: string) => get<{ n: number }>('SELECT SUM(requests) AS n FROM usage_days WHERE user_id = ? AND day = ?', userId, dayOf())?.n ?? 0;

// ---- when a plan says it is at its limit ---------------------------------------------------------------------
const planKey = 'usage.planLimits';
/** A plan's own tool said its usage limit was reached: kept to show on the Usage page. */
export function notePlanLimit(account: string, message: string, at = new Date()) {
  const kept = getSetting<Record<string, { at: string; message: string }>>(planKey, {});
  setSetting(planKey, { ...kept, [account]: { at: at.toISOString(), message: message.slice(0, 300) } });
}
export const planLimits = () => getSetting<Record<string, { at: string; message: string }>>(planKey, {});
