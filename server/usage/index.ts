// Usage: how much was asked of the AI accounts today and this week, by whom and what for, and the
// person's daily limits (server/usage/store.ts counts; this file shows and changes them).
//   GET   /api/usage          today, the week, by account and purpose, the limits, a plan's last "limit reached"
//   PATCH /api/usage/limits   { own, all, monthUsd }: requests a day for Sullam's own work and for everything,
//                             and dollars a month for priced requests (0: none)
import { Hono } from 'hono';
import type { Feature } from '../feature.ts';
import { getUserById, requireUser, type AppEnv } from '../auth.ts';
import { getSetting, get, setSetting } from '../db.ts';
import { record } from '../ledger.ts';
import { notify } from '../notify.ts';
import { getConnection } from '../providers/store.ts';
import { addDays, dayBounds, localOf } from '../resident/when.ts';
import { byAccount, byWhat, costs, countToday, dayOf, getLimits, MONTH_WARN, monthCost, monthOf, ownBlocked, planLimits, setLimits, setOnReached, week } from './store.ts';
import { factsFor } from '../providers/facts.ts';

const ar = (userId: string) => getUserById(userId)?.locale === 'ar';
const T = (userId: string, en: string, arText: string) => (ar(userId) ? arText : en);

// The first time a limit is reached on a day, the person is told once (the one rule decides when).
setOnReached((userId, which, limit) => {
  if (which === 'month80' || which === 'month') return monthTold(userId, which, limit);
  const day = dayOf();
  const told = getSetting<{ day: string; own?: boolean; all?: boolean } | null>(`usage.told.${userId}`, null);
  if (told?.day === day && told[which]) return;
  setSetting(`usage.told.${userId}`, { ...(told?.day === day ? told : { day }), [which]: true });
  notify(`user:${userId}`, {
    kind: 'usage',
    title: which === 'own' ? T(userId, 'Sullam’s own work is paused until midnight', 'عمل سُلّم الذاتي متوقف حتى منتصف الليل') : T(userId, 'Today’s limit is reached', 'بلغت الحد اليومي'),
    body:
      which === 'own'
        ? T(userId, `It used today’s ${limit} requests. Your own chats go on. Change the limit in Settings → Usage.`, `استخدم طلبات اليوم البالغة ${limit}. محادثاتك مستمرة. غيّر الحد من الإعدادات ← الاستخدام.`)
        : T(userId, `${limit} requests today. New chats wait until midnight, or change the limit in Settings → Usage.`, `${limit} طلبًا اليوم. تنتظر المحادثات الجديدة حتى منتصف الليل، أو غيّر الحد من الإعدادات ← الاستخدام.`),
    href: '#/settings/usage',
    attention: false,
    push: true,
  });
  record({ actor: 'system', actorType: 'system', action: 'usage.limit_reached', subject: userId, summary: `${which === 'own' ? "Sullam's own work" : 'Everything'} reached today's limit of ${limit} requests` });
});

/** The monthly spending limit: 80% of it, then all of it, each said once a month. */
function monthTold(userId: string, which: 'month80' | 'month', usd: number) {
  const month = monthOf();
  const told = getSetting<{ of: string; month80?: boolean; month?: boolean } | null>(`usage.toldMonth.${userId}`, null);
  if (told?.of === month && told[which]) return;
  setSetting(`usage.toldMonth.${userId}`, { ...(told?.of === month ? told : { of: month }), [which]: true });
  const warn = which === 'month80';
  notify(`user:${userId}`, {
    kind: 'usage',
    title: warn ? T(userId, `${Math.round(MONTH_WARN * 100)}% of this month’s spending limit used`, `استُخدم ${Math.round(MONTH_WARN * 100)}% من حد الإنفاق لهذا الشهر`) : T(userId, 'This month’s spending limit is reached', 'بلغت حد الإنفاق لهذا الشهر'),
    body: warn
      ? T(userId, `About USD ${(usd * MONTH_WARN).toFixed(2)} of USD ${usd} so far (estimated). At the limit, new chats and Sullam’s own work wait for the 1st. Settings → Usage.`, `نحو ${(usd * MONTH_WARN).toFixed(2)} من ${usd} دولار أمريكي حتى الآن (تقديريًا). عند الحد، تنتظر المحادثات الجديدة وعمل سُلّم الذاتي حتى أول الشهر. الإعدادات ← الاستخدام.`)
      : T(userId, `Estimated USD ${usd} this month. New chats and Sullam’s own work wait for the 1st, or raise the limit in Settings → Usage.`, `تقديريًا ${usd} دولار أمريكي هذا الشهر. تنتظر المحادثات الجديدة وعمل سُلّم الذاتي حتى أول الشهر، أو ارفع الحد من الإعدادات ← الاستخدام.`),
    href: '#/settings/usage',
    attention: !warn,
    push: true,
  });
  record({ actor: 'system', actorType: 'system', action: warn ? 'usage.month_warning' : 'usage.month_reached', subject: userId, summary: warn ? `${Math.round(MONTH_WARN * 100)}% of the monthly spending limit of USD ${usd} used` : `The monthly spending limit of USD ${usd} was reached` });
}

// The dirham is pegged to the dollar at this rate (Central Bank of the UAE), so the second figure needs no feed.
const AED_PER_USD = 3.6725;

const nextMidnight = () => dayBounds(addDays(localOf(new Date()).date, 1)).start.toISOString();

const router = new Hono<AppEnv>();
router.use('*', requireUser);

router.get('/', (c) => {
  const u = c.get('user');
  const day = dayOf();
  // Each row says how it is paid for: per token (with the estimate), through a plan, or not at all.
  const accounts = byAccount(u.id, day).map((a) => {
    const conn = getConnection(a.account);
    return { ...a, name: conn?.name || a.account, billing: conn ? factsFor(conn, a.model).billing : 'metered' };
  });
  const plans = Object.entries(planLimits())
    .filter(([id]) => {
      const conn = getConnection(id);
      return conn && (!conn.owner || conn.owner === u.id);
    })
    .map(([id, v]) => ({ account: id, name: getConnection(id)?.name || id, ...v }));
  const other = get<{ n: number }>("SELECT SUM(requests) AS n FROM usage_days WHERE user_id = '' AND day = ?", day)?.n ?? 0;
  const limits = getLimits(u.id);
  const spent = monthCost(u.id);
  const month = { cost: spent, reached: limits.monthUsd > 0 && spent >= limits.monthUsd * 1e6, warnAt: MONTH_WARN };
  return c.json({ today: countToday(u.id), limits, ownPaused: !!ownBlocked(u.id), resetsAt: nextMidnight(), week: week(u.id), accounts, what: byWhat(u.id, day), plans, other, cost: costs(u.id), month, aedPerUsd: AED_PER_USD });
});

router.patch('/limits', async (c) => {
  const u = c.get('user');
  const b = await c.req.json().catch(() => ({}) as any);
  const cur = getLimits(u.id);
  const own = b.own === undefined ? cur.own : Number(b.own);
  const all = b.all === undefined ? cur.all : Number(b.all);
  if (!Number.isInteger(own) || own < 0 || own > 5000) return c.json({ error: 'The limit for Sullam’s own work must be 0 (none) to 5,000 requests a day.' }, 400);
  if (!Number.isInteger(all) || all < 0 || all > 20000) return c.json({ error: 'The limit for everything must be 0 (none) to 20,000 requests a day.' }, 400);
  const monthUsd = b.monthUsd === undefined ? cur.monthUsd : Math.round(Number(b.monthUsd) * 100) / 100;
  if (!Number.isFinite(monthUsd) || monthUsd < 0 || monthUsd > 100000) return c.json({ error: 'The monthly spending limit must be USD 0 (none) to 100,000.' }, 400);
  setLimits(u.id, { own, all, monthUsd });
  record({ actor: u.id, actorType: 'user', action: 'usage.limits', subject: u.id, summary: `${u.name} set the limits: Sullam's own work ${own || 'none'} a day, everything ${all || 'none'} a day, spending ${monthUsd ? `USD ${monthUsd}` : 'none'} a month` });
  return c.json({ limits: getLimits(u.id), ownPaused: !!ownBlocked(u.id) });
});

export const feature: Feature = {
  id: 'usage',
  register(api) {
    api.route('/usage', router);
  },
};
