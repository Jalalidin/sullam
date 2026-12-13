// Connecting a system the organisation already runs, end to end and for real: the practice Property
// Leasing System is started on a port, an administrator connects it from its API description, and
// Sullam then reads it, changes it behind an approval, is refused by its rules, schedules its own
// background task, and is disconnected again. Only the built-in model is used.
// Usage: SULLAM_DEMO_FAST=1 node --import tsx scripts/systems-check.mts
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const KEY = 'check-only-key';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sullam-systems-'));
process.env.SULLAM_DATA_DIR = dir;
process.env.SULLAM_PACK_DIR ??= 'packs/demo-municipal';
process.env.SULLAM_DEMO_FAST ??= '1';

// The practice system takes a port the system gives it (LEASING_PORT=0) and names it on its first
// line, so two runs of this check at once never meet on one fixed port (#984).
const child = spawn(process.execPath, ['practice/leasing-system.mjs'], { env: { ...process.env, LEASING_PORT: '0', LEASING_API_KEY: KEY }, stdio: ['ignore', 'pipe', 'ignore'] });
const stop = () => child.kill();
process.on('exit', stop);
const BASE = await new Promise<string>((resolve, reject) => {
  let out = '';
  const timer = setTimeout(() => reject(new Error(`the practice system said no address within 20 s: ${JSON.stringify(out)}`)), 20_000);
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (d: string) => {
    out += d;
    const m = /http:\/\/localhost:(\d+)/.exec(out);
    if (m) {
      clearTimeout(timer);
      child.stdout.resume(); // keep reading, so its later lines never fill the pipe
      resolve(`http://localhost:${m[1]}`);
    }
  });
  child.on('exit', (code) => reject(new Error(`the practice system stopped (exit ${code}) before it listened: ${JSON.stringify(out)}`)));
});
process.env.SULLAM_EMBED_ORIGINS = BASE;
for (let i = 0; i < 100; i++) {
  if (await fetch(`${BASE}/api/openapi.json`).then((r) => r.ok, () => false)) break;
  await new Promise((r) => setTimeout(r, 50));
}
/** The practice system asked directly, as its own screens would. */
const leasing = async (p: string) => (await (await fetch(BASE + p, { headers: { authorization: `Bearer ${KEY}` } })).json()) as any;

const { boot } = await import('../server/boot.ts');
const app = await boot({ quiet: true });

const cookies: Record<string, string> = {};
async function login(user: string) {
  if (!cookies[user]) {
    const r = await app.fetch(new Request('http://x/api/auth/demo', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ userId: user }) }));
    cookies[user] = (r.headers.get('set-cookie') || '').split(';')[0];
  }
  return cookies[user];
}
async function raw(user: string, method: string, p: string, body?: any) {
  return app.fetch(new Request('http://x' + p, { method, headers: { 'content-type': 'application/json', cookie: await login(user) }, body: body === undefined ? undefined : JSON.stringify(body) }));
}
async function as(user: string, method: string, p: string, body?: any) {
  const res = await raw(user, method, p, body);
  const out = (res.headers.get('content-type') || '').includes('json') ? await res.json() : await res.text();
  if (res.status >= 400) throw new Error(`${user} ${method} ${p} → ${res.status} ${JSON.stringify(out)}`);
  return out as any;
}
const fails = async (fn: () => Promise<any>) => {
  try {
    await fn();
    return '';
  } catch (e) {
    return (e as Error).message;
  }
};
async function waitJob(user: string, id: string, until = ['done', 'failed', 'stopped', 'waiting']) {
  for (let i = 0; i < 600; i++) {
    const d = await as(user, 'GET', `/api/jobs/${id}`);
    if (until.includes(d.job.status)) return d;
    await new Promise((r) => setTimeout(r, 40));
  }
  throw new Error('job did not finish: ' + id);
}
/** Asks in a new conversation and runs the job to its end; approvals are decided by the person asking. */
async function ask(user: string, prompt: string, decision: 'approve' | 'reject' | 'none' = 'approve') {
  const c = await as(user, 'POST', '/api/chat', { prompt });
  const seen = new Set<string>();
  const asked: any[] = [];
  let d: any;
  for (let i = 0; i < 40; i++) {
    d = await waitJob(user, c.jobId);
    if (['done', 'failed', 'stopped'].includes(d.job.status)) break;
    const pending = d.approvals.filter((x: any) => x.status === 'pending' && !seen.has(x.id));
    for (const a of pending) {
      seen.add(a.id);
      asked.push(a);
      if (decision !== 'none') await as(user, 'POST', `/api/approvals/${a.id}`, { decision });
    }
    if (decision === 'none' && pending.length) break;
    await new Promise((r) => setTimeout(r, 40));
  }
  const th = await as(user, 'GET', `/api/threads/${c.threadId}`);
  const answer = String([...th.messages].reverse().find((m: any) => m.role === 'assistant')?.content || '');
  return { job: d.job, asked, answer, threadId: c.threadId as string, jobId: c.jobId as string };
}
let failures = 0;
function check(label: string, ok: boolean, extra?: any) {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${!ok && extra !== undefined ? '  ' + JSON.stringify(extra).slice(0, 700) : ''}`);
}

const ADMIN = 'u_aisha';
const OFFICER = 'u_noura';
const SPEC = `${BASE}/api/openapi.json`;

// 1. Reading the API description: what Sullam would be able to do, before anything is connected.
const found = await as(ADMIN, 'POST', '/api/connectors/discover', { url: SPEC });
const ops = Object.fromEntries(found.operations.map((o: any) => [o.id, o]));
check('the description is read: 11 operations, 8 that read and 3 that change', found.operations.length === 11 && found.operations.filter((o: any) => o.risk === 'read').length === 8 && found.operations.filter((o: any) => o.risk === 'write').length === 3, found.operations.map((o: any) => [o.id, o.risk]));
check('its name, address, key type and wrapped answers are recognised', found.id === 'property_leasing_system' && found.name === 'Property Leasing System' && found.baseUrl === BASE && found.auth === 'bearer' && found.wrapped === true && found.exists === null, found);
check('operations keep their own names and paths', ops.list_cheques?.name === 'Cheque register' && ops.step_cheque?.path === '/api/cheques/{cheque_no}/step' && ops.record_payment?.method === 'POST', [ops.list_cheques, ops.step_cheque]);
check('officers cannot connect systems', /403/.test(await fails(() => as(OFFICER, 'POST', '/api/connectors/discover', { url: SPEC }))));
check('a page that is not an API description is refused in plain words', /description/i.test(await fails(() => as(ADMIN, 'POST', '/api/connectors/discover', { url: `${BASE}/` }))));
check('a system that asks for a key is not connected without one', /asks for a key/.test(await fails(() => as(ADMIN, 'POST', '/api/connectors', { url: SPEC }))));

// 2. Connecting it.
const made = await as(ADMIN, 'POST', '/api/connectors', { url: SPEC, key: KEY });
const sys = made.connector;
check('connected live, from here, with the key stored sealed', sys.mode === 'live' && sys.source === 'user' && sys.secret?.set && sys.secret?.typed && sys.operations.length === 11 && sys.operations.every((o: any) => o.agent), sys);
const { rawConnector } = await import('../server/connectors/store.ts');
const stored = JSON.stringify(rawConnector('property_leasing_system'));
check('the key is not kept in readable form', !stored.includes(KEY) && /"sealed":"/.test(stored));
const led1 = await as(ADMIN, 'GET', '/api/ledger?limit=40');
const entries = (l: any) => (l.entries || l.items || l.rows || []) as any[];
check('the Ledger says who connected it and what Sullam may do', entries(led1).some((e) => e.action === 'system.connected' && /8 operations that read and 3 that change/.test(e.summary)), entries(led1).slice(0, 3).map((e) => [e.action, e.summary]));
const t1 = await as(ADMIN, 'POST', '/api/connectors/property_leasing_system/get_portfolio_summary/test', {});
check('a test call reads the live system and unwraps its answer', t1.ok && t1.mode === 'live' && t1.response?.activeContracts === 8 && t1.response?.bouncedCheques === 3, t1);
check('a live system cannot be changed from the test button', /409/.test(await fails(() => as(ADMIN, 'POST', '/api/connectors/property_leasing_system/step_cheque/test', { input: { cheque_no: 'CHQ-2026-0404', action: 'clear' } }))));

// 3. Asking: Sullam answers from the live system.
const q1 = await ask(OFFICER, 'Which cheques have bounced?');
check('“Which cheques have bounced?” is answered from the register, with no approval', q1.job.status === 'done' && !q1.asked.length && /CHQ-2026-0415/.test(q1.answer) && /CHQ-2026-0407/.test(q1.answer) && /CHQ-2026-0426/.test(q1.answer) && /Insufficient funds/.test(q1.answer) && !/CHQ-2026-0404/.test(q1.answer), q1.answer);
check('the answer is a table under the system’s name', /\*\*Property Leasing System\*\* answered \(list cheques: BOUNCED\) with 3 rows:/.test(q1.answer) && /\| Cheque no \| Contract no \| Tenant \| Amount \| Due date \| Status \| Reason \|/.test(q1.answer), q1.answer.slice(0, 400));
const q2 = await ask(OFFICER, 'Open contract LC-2026-0142');
check('a contract card comes back with what needs attention', q2.job.status === 'done' && /Reef Al Noor Trading LLC/.test(q2.answer) && /\*\*Attention\*\*/.test(q2.answer) && /was returned by the bank/.test(q2.answer) && /\*\*Instalments\*\* \(4\)/.test(q2.answer), q2.answer);
const q3 = await ask(OFFICER, 'Show the overdue instalments and the portfolio summary');
check('two questions in one message make two calls', /list overdue instalments/.test(q3.answer) && /get portfolio summary/.test(q3.answer) && /\*\*Overdue amount:\*\* 156,000/.test(q3.answer), q3.answer);

// 4. Acting: a change waits for the person, then really happens, under their name.
const before = (await leasing('/api/cheques/CHQ-2026-0404')).data;
const held = await ask(OFFICER, 'Mark cheque CHQ-2026-0404 as cleared', 'none');
check('a change waits for approval and shows what will be sent', held.asked.length === 1 && /step_cheque$/.test(held.asked[0].tool) && /CHQ-2026-0404/.test(JSON.stringify(held.asked[0])) && (await leasing('/api/cheques/CHQ-2026-0404')).data.status === 'AWAITING_CLEARANCE' && before.status === 'AWAITING_CLEARANCE', held.asked);
const asking = ((await as(OFFICER, 'GET', '/api/notifications')).items || []).find((n: any) => n.data?.approvalId === held.asked[0].id);
await as(OFFICER, 'POST', `/api/approvals/${held.asked[0].id}`, { decision: 'approve' });
await waitJob(OFFICER, held.jobId, ['done', 'failed', 'stopped']);
const settled = ((await as(OFFICER, 'GET', '/api/notifications')).items || []).find((n: any) => n.data?.approvalId === held.asked[0].id);
check('the request to approve stops asking once it is decided', !!asking && asking.attention && !asking.read_at && !!settled?.read_at, { asking, settled });
const after = (await leasing('/api/cheques/CHQ-2026-0404')).data;
const act = (await leasing('/api/activity')).data;
check('once approved, the cheque is cleared in the system itself', after.status === 'CLEARED' && /Cleared by the bank/.test(JSON.stringify(after.history)), after);
check('the system records the person, not “Sullam”, as the one who did it', act[0]?.by === 'noura.alshamsi' && act[0]?.through === 'API' && /Cleared cheque CHQ-2026-0404/.test(act[0]?.change), act[0]);
const th4 = await as(OFFICER, 'GET', `/api/threads/${held.threadId}`);
const said4 = String([...th4.messages].reverse().find((m: any) => m.role === 'assistant')?.content || '');
check('Sullam reports the new state and the receipt', /\*\*Status:\*\* Cleared/.test(said4) && /PAY-2026-\d{4}/.test(said4), said4);
const rej = await ask(OFFICER, 'Mark cheque CHQ-2026-0419 as cleared', 'reject');
check('a rejected change does not happen', (await leasing('/api/cheques/CHQ-2026-0419')).data.status === 'AWAITING_CLEARANCE' && rej.asked.length === 1, rej.answer);
const refused = await ask(OFFICER, 'Mark cheque CHQ-2026-0415 as cleared');
check('the system’s own rules still decide: a returned cheque is refused, in its words', /^Property Leasing System refused: Cheque CHQ-2026-0415/.test(refused.answer) && /a returned cheque cannot be cleared/.test(refused.answer) && (await leasing('/api/cheques/CHQ-2026-0415')).data.status === 'BOUNCED', refused.answer);
const pay = await ask(OFFICER, 'Record a payment of AED 45,000 by transfer for instalment 3 of LC-2026-0142, reference TRF-88213');
const card = (await leasing('/api/contracts/LC-2026-0142')).data;
check('a payment is recorded with every value read from the sentence', pay.asked.length === 1 && card.instalments[2].status === 'PAID' && card.overdue === 0 && card.cheques[2].status === 'REPLACED' && /TRF-88213/.test(pay.answer) && /Instalment status:\*\* Paid/.test(pay.answer), { answer: pay.answer, asked: pay.asked.map((a: any) => a.args || a.preview) });
const note = await ask(OFFICER, 'Add a note to LC-2026-0142: tenant promised payment by Sunday');
const card2 = (await leasing('/api/contracts/LC-2026-0142')).data;
check('a note is added to the contract file under the person’s name', card2.notes.some((n: any) => n.by === 'noura.alshamsi' && n.text === 'tenant promised payment by Sunday'), { notes: card2.notes, answer: note.answer });
const led2 = entries(await as(ADMIN, 'GET', '/api/ledger?limit=80'));
check('every call is in the Ledger, changes and refusals included', led2.filter((e) => e.action === 'system.called').length >= 6 && led2.some((e) => e.action === 'system.failed'), led2.filter((e) => /^system\./.test(e.action)).map((e) => e.action));

// 5. Automating: a task Sullam sets up for itself from one sentence, then runs in the background.
const sch = await ask(OFFICER, 'Every weekday at 7:30, list the bounced cheques and overdue instalments and brief me');
const routines = (await as(OFFICER, 'GET', '/api/routines')).routines as any[];
const task = routines.find((r) => /^task-/.test(r.id));
check('one sentence becomes a scheduled background task, after approval', sch.asked.length === 1 && sch.asked[0].tool === 'schedule_task' && /I scheduled “Bounced cheques and overdue instalments”/.test(sch.answer) && /every working day \(Monday to Friday\) at 07:30/.test(sch.answer), { answer: sch.answer, asked: sch.asked });
check('it is an ordinary workflow the person owns: live, weekdays 07:30', task?.status === 'live' && (task?.owner?.id || task?.owner) === OFFICER && task?.trigger?.type === 'schedule' && task?.trigger?.cron === '30 7 * * 1-5', task);
const run = await as(OFFICER, 'POST', `/api/routines/${task?.id}/run`, { dry: false });
const runId = run.run?.id || run.runId || run.id;
let done: any;
for (let i = 0; i < 400; i++) {
  done = await as(OFFICER, 'GET', `/api/routines/runs/${runId}`);
  if (['done', 'failed', 'stopped', 'cancelled'].includes(done.run?.status)) break;
  await new Promise((r) => setTimeout(r, 50));
}
check('a run finishes on its own, with no person in the loop', done?.run?.status === 'done', done?.run);
const notes = await as(OFFICER, 'GET', '/api/notifications');
const mine = (notes.notifications || notes.items || []).find((n: any) => /Bounced cheques and overdue instalments/.test(JSON.stringify(n)));
check('the result reaches the person as a notification with the live figures', !!mine && /CHQ-2026-0407/.test(JSON.stringify(mine)) && /No payment received/.test(JSON.stringify(mine)) && !/CHQ-2026-0415/.test(JSON.stringify(mine).replace(/Cheque CHQ-2026-0415 returned/g, '')), mine || notes);
check('a background run only reads: nothing changed in the system', (await leasing('/api/activity')).data.length === act.length + 2, (await leasing('/api/activity')).data.length);

// 6. Inside the system's own pages.
const js = await app.fetch(new Request('http://x/embed.js'));
const page = await app.fetch(new Request('http://x/'));
check('the embed script is served to anyone', js.status === 200 && /javascript/.test(js.headers.get('content-type') || '') && /sullam:context/.test(await js.text()));
const { frameAncestors } = await import('../server/embed.ts');
check('only the listed system may show Sullam in a frame', frameAncestors() === `frame-ancestors 'self' ${BASE}` && !page.headers.get('x-frame-options'), [frameAncestors(), page.headers.get('x-frame-options')]);
check('the panel learns which origins may tell it what is on screen', JSON.stringify((await as(OFFICER, 'GET', '/api/embed/config')).origins) === JSON.stringify([BASE]));
const here = await ask(OFFICER, 'What needs attention here?\n\n(On screen in Property Leasing System: Contract LC-2026-0127 · Qamar Print House, Unit 7, Industrial Area 2)');
check('a question about “here” uses what is on screen', /Qamar Print House/.test(here.answer) && /Signature does not match/.test(here.answer) && /get contract: LC-2026-0127/.test(here.answer), here.answer);

// 7. The administrator stays in charge of what Sullam may use.
await as(ADMIN, 'PATCH', '/api/connectors/property_leasing_system', { agent: { step_cheque: false } });
const off = await ask(OFFICER, 'Mark cheque CHQ-2026-0419 as cleared', 'none');
check('an operation switched off is no longer something Sullam can do', !off.asked.length && (await leasing('/api/cheques/CHQ-2026-0419')).data.status === 'AWAITING_CLEARANCE', off);
const packSys = (await as(ADMIN, 'GET', '/api/connectors')).connectors.find((c: any) => c.source === 'pack')?.id || 'none';
check('systems that came with the installation cannot be removed from here', /409/.test(await fails(() => as(ADMIN, 'DELETE', `/api/connectors/${packSys}`))), packSys);
await as(ADMIN, 'DELETE', '/api/connectors/property_leasing_system');
const gone = await as(ADMIN, 'GET', '/api/connectors');
check('disconnecting removes it and its tools at once', !gone.connectors.some((c: any) => c.id === 'property_leasing_system'));
const led3 = entries(await as(ADMIN, 'GET', '/api/ledger?limit=20'));
check('disconnecting is in the Ledger', led3.some((e) => e.action === 'system.disconnected'));

if (process.env.SHOW) for (const [k, v] of Object.entries({ q2: q2.answer, q3: q3.answer, said4, refused: refused.answer, pay: pay.answer, sch: sch.answer, mine: mine?.body, here: here.answer, held: JSON.stringify(held.asked[0], null, 1) })) console.log(`\n===== ${k}\n${v}`);
console.log(failures ? `\n${failures} FAILED` : '\nAll connected-system checks passed.');
stop();
process.exit(failures ? 1 : 0);
