// Usage (server/usage): every request to a model is counted once, as the person's own or Sullam's own
// work, by account and purpose; at the day's limit for Sullam's own work, new work of its own waits (a
// scheduled goal is skipped) while chats go on; a limit for everything refuses a new chat; the person is
// told once; tomorrow starts at zero; a plan's "usage limit reached" is kept. A scripted model; offline.
// Usage: SULLAM_DEMO_FAST=1 node --import tsx scripts/usage-check.mts
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.SULLAM_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'sullam-usage-'));
process.env.SULLAM_PACK_DIR ??= 'packs/demo-municipal';
process.env.SULLAM_DEMO_FAST ??= '1';
for (const k of ['SULLAM_WATCHDOG_MS', 'SULLAM_WATCH_TICK_MS', 'SULLAM_REMIND_TICK_MS', 'SULLAM_REACH_TICK_MS', 'SULLAM_LAPSE_TICK_MS']) process.env[k] = '3600000';
process.env.SULLAM_MAX_JOBS_PER_PERSON = '0';

const { boot } = await import('../server/boot.ts');
const app = await boot({ quiet: true });
const { getAdapter, registerAdapter, saveConnection, saveAlias } = await import('../server/providers/store.ts');
const { CHECK_HEAD, SUMMARY_HEAD } = await import('../server/agent/prompts.ts');
const { recordUse, countToday, ownBlocked, allBlocked: allBlockedOf, planLimits } = await import('../server/usage/store.ts');
const { submit } = await import('../server/resident/router.ts');
const { all } = await import('../server/db.ts');
const A = await import('../server/agent/store.ts');

let failures = 0;
function check(label: string, ok: boolean, extra?: any) {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${!ok && extra !== undefined ? '  ' + JSON.stringify(extra).slice(0, 900) : ''}`);
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const cookies: Record<string, string> = {};
async function raw(user: string, method: string, p: string, body?: any) {
  if (!cookies[user]) {
    const r = await app.fetch(new Request('http://x/api/auth/demo', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ userId: user }) }));
    cookies[user] = (r.headers.get('set-cookie') || '').split(';')[0];
  }
  const res = await app.fetch(new Request('http://x' + p, { method, headers: { 'content-type': 'application/json', cookie: cookies[user] }, body: body === undefined ? undefined : JSON.stringify(body) }));
  return { status: res.status, body: (await res.json().catch(() => null)) as any };
}
async function done(jobId: string) {
  for (let i = 0; i < 600; i++) {
    const j = A.getJob(jobId);
    if (j && ['done', 'failed', 'stopped'].includes(j.status)) return j;
    await sleep(20);
  }
  return A.getJob(jobId);
}
const ME = 'u_noura';

// A scripted model: one short answer to anything tagged [U:…]; the plan account says its limit is reached.
const real = getAdapter('demo')!;
const txt = (m: any) => (typeof m?.content === 'string' ? m.content : Array.isArray(m?.content) ? m.content.map((p: any) => p.text || '').join('') : '');
registerAdapter({
  ...real,
  async *chat(conn, req) {
    const sys = req.messages[0]?.role === 'system' ? txt(req.messages[0]) : '';
    if (sys.startsWith(CHECK_HEAD) || sys.startsWith(SUMMARY_HEAD) || !req.messages.some((m: any) => /\[U:/.test(txt(m)))) return yield* real.chat(conn, req);
    yield { type: 'text', delta: 'Answered.' };
    yield { type: 'usage', inputTokens: 120, outputTokens: 7 };
    yield { type: 'done', stopReason: 'stop' };
  },
});
const realPlan = getAdapter('cli-plan')!;
registerAdapter({
  ...realPlan,
  async *chat() {
    yield { type: 'error', message: 'Your Claude plan has reached its usage limit for now. Try again later or pick another model.' };
  },
});

// 1. Counting.
{
  const before = countToday(ME);
  const c = (await raw(ME, 'POST', '/api/chat', { prompt: '[U:chat] hello' })).body;
  await done(c.jobId);
  const mid = countToday(ME);
  check('a chat the person sends counts as theirs', mid.you >= before.you + 1 && mid.own === before.own, { before, mid });
  const tk = (await raw(ME, 'POST', '/api/chat', { prompt: '[U:task] look into it', task: true })).body;
  await done(tk.jobId);
  const after = countToday(ME);
  check('a task in the background counts as Sullam’s own work', after.own >= mid.own + 1, { mid, after });
  const rows = all<any>('SELECT * FROM usage_days WHERE user_id = ?', ME);
  check('each row keeps the account, model, purpose and tokens', rows.some((r) => r.account === 'conn_demo' && r.what === 'chat' && r.source === 'you' && r.tokens_in >= 120 && r.tokens_out >= 7), rows);
  const u = (await raw(ME, 'GET', '/api/usage')).body;
  check('the page gets today, the week, accounts by name and purposes', u.today.total === after.total && u.week.length === 7 && u.week[6].you + u.week[6].own === after.total && u.accounts.some((a: any) => a.account === 'conn_demo' && a.name) && u.what.some((w: any) => w.what === 'chat'), u);
}

// 2. The day's limit for Sullam's own work.
{
  const now = countToday(ME);
  const set = await raw(ME, 'PATCH', '/api/usage/limits', { own: now.own + 2 });
  check('the limit can be set', set.status === 200 && set.body.limits.own === now.own + 2 && set.body.ownPaused === false, set.body);
  recordUse({ userId: ME, source: 'own', what: 'agent' }, 'conn_demo', 'sullam-demo', { in: 10, out: 1 });
  check('below the limit, own work may start', ownBlocked(ME) === null);
  recordUse({ userId: ME, source: 'own', what: 'agent' }, 'conn_demo', 'sullam-demo', { in: 10, out: 1 });
  check('at the limit, it may not', !!ownBlocked(ME));
  const r = submit({ userId: ME, source: 'goal', why: 'Weekdays at 07:30', title: 'Morning look', brief: '[U:goal] look' });
  check('a scheduled goal is skipped with the reason', 'skipped' in r && /limit/.test(r.skipped.en), r);
  const asked = submit({ userId: ME, source: 'manual', why: 'Asked now', title: 'Do it now', brief: '[U:asked] do it' });
  check('work the person asked for still starts', 'ticket' in asked, asked);
  const c = (await raw(ME, 'POST', '/api/chat', { prompt: '[U:after] still there?' })).body;
  const j = await done(c.jobId);
  check('the person’s own chats go on', j?.status === 'done', j);
  recordUse({ userId: ME, source: 'own', what: 'agent' }, 'conn_demo', 'sullam-demo', {});
  const told = all<any>("SELECT * FROM notifications WHERE user_id = ? AND kind = 'usage'", ME);
  check('the person is told once, with where to change it', told.length === 1 && /paused until midnight|متوقف حتى منتصف الليل/.test(told[0].title) && told[0].href === '#/settings/usage', told);
  const page = (await raw(ME, 'GET', '/api/resident')).body;
  check('the Agent page knows its own work is paused', page.ownPaused === true);
  const tomorrow = new Date(Date.now() + 26 * 3_600_000);
  check('tomorrow starts at zero', countToday(ME, tomorrow).total === 0 && ownBlocked(ME, tomorrow) === null);
  await raw(ME, 'PATCH', '/api/usage/limits', { own: 0 });
  check('"None" lifts it', ownBlocked(ME) === null);
}

// 3. A limit for everything.
{
  const now = countToday(ME);
  await raw(ME, 'PATCH', '/api/usage/limits', { all: now.total + 1 });
  const c = (await raw(ME, 'POST', '/api/chat', { prompt: '[U:last] one more' })).body;
  await done(c.jobId);
  const refused = await raw(ME, 'POST', '/api/chat', { prompt: '[U:over] and another' });
  check('at the limit for everything, a new chat is refused with the reason', refused.status === 429 && /limit|الحد اليومي/i.test(refused.body?.error || ''), refused);
  await raw(ME, 'PATCH', '/api/usage/limits', { all: 0 });
  const bad = await raw(ME, 'PATCH', '/api/usage/limits', { own: -1 });
  check('a limit out of range is refused', bad.status === 400);
}

// 3b. A monthly spending limit in dollars (round 15): told once at 80%, at the limit chats and own work wait.
{
  const { monthCost } = await import('../server/usage/store.ts');
  const base = monthCost(ME);
  const set = await raw(ME, 'PATCH', '/api/usage/limits', { monthUsd: 10 });
  check('a monthly spending limit can be set, in dollars', set.status === 200 && set.body.limits.monthUsd === 10 && set.body.limits.own === 0, set.body);
  const tell = () => all<any>("SELECT * FROM notifications WHERE user_id = ? AND kind = 'usage' ORDER BY created_at", ME);
  const before = tell().length;
  // Priced requests, in millionths of a dollar: to 7.50, then past 8.00 (80%), then a little more.
  recordUse({ userId: ME, source: 'you', what: 'chat' }, 'conn_paid', 'model-x', { in: 1000, out: 100, cost: 7_500_000 - base });
  check('below 80%, nothing is said', tell().length === before);
  recordUse({ userId: ME, source: 'you', what: 'chat' }, 'conn_paid', 'model-x', { in: 1000, out: 100, cost: 600_000 });
  recordUse({ userId: ME, source: 'you', what: 'chat' }, 'conn_paid', 'model-x', { in: 1000, out: 100, cost: 100_000 });
  const warned = tell().slice(before);
  check('crossing 80% tells the person once, with where to change it', warned.length === 1 && /80%/.test(warned[0].title) && warned[0].href === '#/settings/usage', warned);
  check('at 80% chats and own work still go on', allBlockedOf(ME) === null && ownBlocked(ME) === null);
  const page = (await raw(ME, 'GET', '/api/usage')).body;
  check('the page shows this month’s cost against the limit', page.month.cost === 8_200_000 && page.month.reached === false && page.month.warnAt === 0.8 && page.limits.monthUsd === 10, page.month);
  recordUse({ userId: ME, source: 'own', what: 'agent' }, 'conn_paid', 'model-x', { in: 1000, out: 100, cost: 2_000_000 });
  const reached = tell().slice(before);
  check('reaching the limit tells the person once more', reached.length === 2 && /spending limit is reached|حد الإنفاق/.test(reached[1].title), reached.map((n: any) => n.title));
  check('at the limit, Sullam’s own work waits for the 1st', /spending limit|حد الإنفاق/.test(ownBlocked(ME)?.en || ''), ownBlocked(ME));
  const refused = await raw(ME, 'POST', '/api/chat', { prompt: '[U:over] past the month' });
  check('and a new chat is refused with the reason', refused.status === 429 && /spending limit|حد الإنفاق/.test(refused.body?.error || ''), refused);
  recordUse({ userId: ME, source: 'own', what: 'agent' }, 'conn_paid', 'model-x', { in: 10, out: 1, cost: 50_000 });
  check('nothing more is said this month', tell().slice(before).length === 2);
  const nextMonth = new Date(Date.now() + 32 * 86_400_000);
  check('next month starts again', monthCost(ME, nextMonth) === 0 && ownBlocked(ME, nextMonth) === null && allBlockedOf(ME, nextMonth) === null);
  const bad = await raw(ME, 'PATCH', '/api/usage/limits', { monthUsd: -5 });
  check('a negative limit is refused', bad.status === 400);
  await raw(ME, 'PATCH', '/api/usage/limits', { monthUsd: 0 });
  check('"None" lifts it', ownBlocked(ME) === null && allBlockedOf(ME) === null);
}

// 4. A plan that says its usage limit is reached.
{
  const plan = saveConnection({ kind: 'cli-plan', name: 'Claude plan', baseUrl: 'https://api.anthropic.com', residency: 'global-cloud', maxClass: 'internal', enabled: true, owner: ME, extra: { tool: 'claude', model: 'claude-sonnet-5-5' } } as any);
  const alias = saveAlias({ name: 'Claude plan · Sonnet 5.5', purpose: 'agent', connectionId: plan.id, model: 'claude-sonnet-5-5', maxClass: 'internal', owner: ME } as any);
  const c = (await raw(ME, 'POST', '/api/chat', { prompt: '[U:plan] hi', aliasId: alias.id })).body;
  const j = await done(c.jobId);
  check('the plan’s refusal ends the answer', j?.status === 'failed', j?.status);
  check('and is kept for the Usage page', !!planLimits()[plan.id], planLimits());
  const u = (await raw(ME, 'GET', '/api/usage')).body;
  check('the page names the plan that said so', u.plans.some((p: any) => p.account === plan.id && p.name === 'Claude plan'), u.plans);
  check('the refused request was counted too', all<any>('SELECT * FROM usage_days WHERE account = ?', plan.id).length === 1);
}

// Cost: a metered model is priced when the request is made; a plan says "part of your plan"; a model
// whose price is not known is counted apart; the page has the dirham beside the dollar.
{
  const api = saveConnection({ kind: 'anthropic', name: 'Claude API', apiKey: 'k', residency: 'global-cloud', maxClass: 'internal', enabled: true } as any);
  const odd = saveConnection({ kind: 'openai-compatible', name: 'Gateway', baseUrl: 'https://gw.example.com/v1', residency: 'global-cloud', maxClass: 'internal', enabled: true } as any);
  const { costMicro, factsFor } = await import('../server/providers/facts.ts');
  const f = factsFor(api, 'claude-sonnet-5-5');
  const c = costMicro(f, { in: 10_000, out: 1_000 });
  recordUse({ userId: ME, source: 'you', what: 'chat' }, api.id, 'claude-sonnet-5-5', { in: 10_000, out: 1_000, cost: c });
  recordUse({ userId: ME, source: 'you', what: 'chat' }, odd.id, 'house-model', { in: 500, out: 50, cost: null, unpriced: true });
  const u = (await raw(ME, 'GET', '/api/usage')).body;
  const row = u.accounts.find((a: any) => a.account === api.id);
  check('a metered model is priced at its list price', c != null && c > 0 && row?.cost_micro === c && row.billing === 'metered', { c, row });
  check('a model with no known price is counted apart', u.cost.unpricedToday >= 1 && u.accounts.find((a: any) => a.account === odd.id)?.unpriced === 1, u.cost);
  check('the plan row says it is part of the plan', u.accounts.find((a: any) => a.name === 'Claude plan')?.billing === 'plan', u.accounts);
  check('today and the week carry the cost, and the dirham rate is fixed', u.cost.today >= c! && u.cost.week >= u.cost.today && u.aedPerUsd === 3.6725, u.cost);
}

console.log(failures ? `\n${failures} usage check(s) failed` : '\nAll usage checks passed');
process.exit(failures ? 1 : 0);
