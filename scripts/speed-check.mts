// Speed, part 1: a Claude plan answers from a process that is already running. A process started
// ahead takes the next request; the process that answered one step of a job takes the next step and is
// sent only what is new; anything that does not continue exactly what it holds gets a fresh process.
// Also: timing marks on every job, titles on the small model, the warm-up route. A stand-in for the
// Claude tool (scripts/trial/fake-claude.mjs) answers; nothing reaches the network.
// Usage: SULLAM_DEMO_FAST=1 node --import tsx scripts/speed-check.mts
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { dropProviderKeys } from './kit.mts';

// No AI key from the shell: with one there would be a fast web search, and the job below would search before the plan starts.
dropProviderKeys();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sullam-speed-'));
process.env.SULLAM_DATA_DIR = path.join(tmp, 'data');
process.env.SULLAM_PACK_DIR ??= 'packs/demo-municipal';
process.env.SULLAM_DEMO_FAST ??= '1';
process.env.SULLAM_PLAN_KEEP_MS = '2500';
process.env.SULLAM_PLAN_SPARE_MS = '60000';
// The stand-in is found on PATH as `claude`; the log path is written into it, since the tool's
// environment is cleaned before it starts.
const bin = path.join(tmp, 'bin');
const LOG = path.join(tmp, 'claude.log');
fs.mkdirSync(bin);
fs.writeFileSync(path.join(bin, 'claude'), `#!/bin/sh\nFAKE_CLAUDE_LOG='${LOG}' exec '${process.execPath}' '${path.resolve('scripts/trial/fake-claude.mjs')}' "$@"\n`, { mode: 0o755 });
process.env.PATH = `${bin}${path.delimiter}${process.env.PATH}`;

const { boot } = await import('../server/boot.ts');
const app = await boot({ quiet: true });
const { cliPlanAdapter, warmPlan, releasePlan } = await import('../server/providers/cli.ts');
const { planProcs, stopPlanProcs } = await import('../server/providers/cli-session.ts');
const { saveConnection, saveAlias } = await import('../server/providers/store.ts');
const { route, smallerOf } = await import('../server/providers/router.ts');
const { registerTool } = await import('../server/agent/tools.ts');
const { subscribe } = await import('../server/events.ts');
const S = await import('../server/agent/store.ts');

let failures = 0;
function check(label: string, ok: boolean, extra?: any) {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${!ok && extra !== undefined ? '  ' + JSON.stringify(extra).slice(0, 900) : ''}`);
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
type Ev = { pid: number; at: number; ev: 'start' | 'msg'; pics?: number; session?: boolean; model?: string; effort?: string | null; tools?: string | null; maxTurns?: string | null; n?: number; text?: string };
const events = (): Ev[] => (fs.existsSync(LOG) ? fs.readFileSync(LOG, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const starts = () => events().filter((e) => e.ev === 'start');
const msgs = () => events().filter((e) => e.ev === 'msg');
const lastMsg = () => msgs().at(-1)!;
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
async function until(fn: () => boolean, ms = 3000) {
  for (let i = 0; i < ms / 25 && !fn(); i++) await sleep(25);
  return fn();
}

const conn: any = { id: 'conn_speed', kind: 'cli-plan', name: 'Claude plan', baseUrl: 'https://api.anthropic.com', residency: 'global-cloud', maxClass: 'internal', enabled: true, extra: { tool: 'claude', model: 'claude-sonnet-5-5' } };
const probe = { name: 'probe_lookup', description: 'Looks something up (test).', parameters: { type: 'object', properties: { q: { type: 'string' } } } };
async function run(req: any) {
  let text = '';
  let thought = '';
  const calls: any[] = [];
  let error = '';
  try {
    for await (const ev of cliPlanAdapter.chat(conn, req)) {
      if (ev.type === 'text') text += ev.delta;
      else if (ev.type === 'reasoning') thought += ev.delta;
      else if (ev.type === 'tool_call') calls.push(ev.call);
      else if (ev.type === 'error') error = ev.message;
    }
  } catch (e) {
    error = (e as Error).message;
  }
  return { text, thought, calls, error };
}
const SYS = { role: 'system', content: 'You are Sullam (test instructions).' };

// ---- the adapter -------------------------------------------------------------------------------------
console.log('— one job, two steps, one process —');
const ask1 = [SYS, { role: 'user', content: 'USE_TOOL please' }];
const r1 = await run({ model: 'claude-sonnet-5-5', effort: 'high', messages: ask1, tools: [probe], session: 's1' });
check('the first step asks for a tool', r1.calls.length === 1 && r1.calls[0].name === 'probe_lookup', r1);
const m1 = lastMsg();
check('it was answered by a process that stays open', starts().find((s) => s.pid === m1.pid)?.session === true, starts());
check('its first message carries the conversation’s instructions', /<app-instructions>[\s\S]*You are Sullam \(test instructions\)[\s\S]*<\/app-instructions>[\s\S]*USE_TOOL please/.test(m1.text || ''), m1.text);
check('the tools are described in those instructions', (m1.text || '').includes('probe_lookup'), m1.text?.slice(0, 400));
const ask2 = [...ask1, { role: 'assistant', content: 'Looking it up.', toolCalls: r1.calls }, { role: 'tool', toolCallId: r1.calls[0].id, name: 'probe_lookup', content: 'result 42' }];
const r2 = await run({ model: 'claude-sonnet-5-5', effort: 'high', messages: ask2, tools: [probe], session: 's1' });
const m2 = lastMsg();
check('the next step goes to the same process', m2.pid === m1.pid, { m1: m1.pid, m2: m2.pid });
check('it is sent only the result, not the conversation again', (m2.text || '').startsWith('[[result name="probe_lookup"]]') && !(m2.text || '').includes('app-instructions') && (m2.text || '').includes('result 42'), m2.text);
check('and answers from it', r2.text === 'Answer 2' && !r2.calls.length, r2);
check('the job keeps its process between steps', planProcs().kept.includes('s1'), planProcs());

console.log('— a process started ahead —');
check('a spare is ready for the same model and effort', await until(() => planProcs().spare === `${path.join(bin, 'claude')}|claude-sonnet-5-5|high`), planProcs());
const sparePid = planProcs().sparePid;
await until(() => starts().some((s) => s.pid === sparePid));
const spare = starts().find((s) => s.pid === sparePid)!;
check('the spare starts without being sent anything', !!spare && !msgs().some((m) => m.pid === spare.pid), { sparePid, spare });
const ask3 = [SYS, { role: 'user', content: 'Something else entirely' }];
const r3 = await run({ model: 'claude-sonnet-5-5', effort: 'high', messages: ask3, tools: [probe], session: 's1' });
const m3 = lastMsg();
check('a request that does not continue the conversation gets a fresh process', m3.pid !== m1.pid && (m3.text || '').includes('<app-instructions>'), { m1: m1.pid, m3 });
check('the fresh process is the spare started ahead', m3.pid === spare.pid && spare.at < m3.at, { spare, m3 });
check('it answers as a first message', r3.text === 'Answer 1', r3);
check('the process that no longer agrees is stopped', await until(() => !alive(m1.pid)), m1.pid);

console.log('— what makes it start again —');
const r4 = await run({ model: 'claude-sonnet-5-5', effort: 'high', messages: [SYS, { role: 'user', content: 'MAKE_UP an answer' }], tools: [probe], session: 's2' });
check('a reply that writes a tool’s result itself: the made-up part is dropped', r4.calls.length === 1 && !r4.text.includes('made up'), r4);
check('and its process is not kept, since it holds that part', !planProcs().kept.includes('s2'), planProcs());
const before = msgs().length;
const ac = new AbortController();
const p5 = run({ model: 'claude-sonnet-5-5', effort: 'high', messages: [SYS, { role: 'user', content: 'SLOW please' }], tools: [probe], session: 's3', signal: ac.signal });
await until(() => msgs().length > before);
const slow = lastMsg();
setTimeout(() => ac.abort(), 150);
const r5 = await p5;
check('Stop ends the step', !!r5.error || !r5.text, r5);
check('and stops its process', await until(() => !alive(slow.pid)), slow.pid);
check('and the job keeps no process', !planProcs().kept.includes('s3'), planProcs());
const r6 = await run({ model: 'claude-sonnet-5-5', effort: 'high', messages: [SYS, { role: 'user', content: 'Hello' }], tools: [probe], session: 's4' });
check('a process is kept after a step', r6.text.startsWith('Answer') && planProcs().kept.includes('s4'), planProcs());
check('and closed once it has waited too long', await until(() => !planProcs().kept.includes('s4'), 4500), planProcs());
const changed = [...ask2.slice(0, 2), { role: 'assistant', content: 'Looking it up.', toolCalls: r1.calls }, { role: 'tool', toolCallId: r1.calls[0].id, name: 'probe_lookup', content: 'result 42' }];
await run({ model: 'claude-sonnet-5-5', effort: 'high', messages: ask1, tools: [probe], session: 's6' });
const k6 = lastMsg().pid;
await run({ model: 'claude-sonnet-5-5', effort: 'high', messages: [{ role: 'system', content: 'Different instructions now.' }, ...changed.slice(1)], tools: [probe], session: 's6' });
check('changed instructions get a fresh process', lastMsg().pid !== k6 && (lastMsg().text || '').includes('Different instructions now.'), lastMsg());
await run({ model: 'claude-sonnet-5-5', effort: 'high', messages: ask1, tools: [probe], session: 's7' });
const k7 = lastMsg().pid;
await run({ model: 'claude-sonnet-5-5', effort: 'high', messages: [SYS, { role: 'user', content: 'USE_TOOL please' }, { role: 'assistant', content: 'Looking it up.' }, { role: 'user', content: 'Go on' }], tools: [probe], session: 's7' });
check('a reply other than the one it wrote gets a fresh process', lastMsg().pid !== k7, lastMsg());

// Stage 6G: a conversation's answer parks its process; the next message carries on with only itself when
// its history is exactly what that answer left, and anything else starts as before.
console.log('— the next message of a conversation —');
{
  const H1 = { role: 'user' as const, content: 'Hello there' };
  const ra = await run({ model: 'claude-sonnet-5-5', effort: 'high', messages: [SYS, H1], tools: [probe], session: 'job:a', thread: 'thread:t1', cacheAt: 0 });
  const pa = lastMsg().pid;
  releasePlan('job:a', { thread: 'thread:t1', history: [H1, { role: 'assistant', content: ra.text }] });
  check('a finished answer keeps its process under the conversation', planProcs().kept.includes('thread:t1') && !planProcs().kept.includes('job:a'), planProcs());
  const A1 = { role: 'assistant' as const, content: ra.text };
  const ask = { role: 'user' as const, content: 'And one more thing\n\n<request-context>\nToday is a test day.\n</request-context>' };
  const rb = await run({ model: 'claude-sonnet-5-5', effort: 'high', messages: [SYS, H1, A1, ask], tools: [probe], session: 'job:b', thread: 'thread:t1', cacheAt: 2 });
  const mb = lastMsg();
  check('the next message goes to the same process', mb.pid === pa, { pa, mb: mb.pid });
  check('it is sent only the new message, with its context, not the conversation again', mb.text === ask.content, mb.text);
  check('and answered from there', rb.text === 'Answer 2', rb);
  check('the process now belongs to the new job', planProcs().kept.includes('job:b') && !planProcs().kept.includes('thread:t1'), planProcs());
  releasePlan('job:b', { thread: 'thread:t1', history: [H1, A1, ask, { role: 'assistant', content: rb.text }] });
  // An edited earlier message: the history no longer matches.
  await run({ model: 'claude-sonnet-5-5', effort: 'high', messages: [SYS, { role: 'user', content: 'Hello, edited' }, A1, ask], tools: [probe], session: 'job:c', thread: 'thread:t1', cacheAt: 2 });
  const mc = lastMsg();
  check('an edited conversation starts a fresh process with everything', mc.pid !== pa && (mc.text || '').includes('<app-instructions>') && (mc.text || '').includes('Hello, edited'), mc);
  check('and the parked one is stopped', await until(() => !alive(pa)) && !planProcs().kept.includes('thread:t1'), planProcs());
  releasePlan('job:c', { thread: 'thread:t2', history: [H1, A1] });
  const pc = mc.pid;
  // Another conversation (a branch is one) never takes it, and leaves it parked.
  await run({ model: 'claude-sonnet-5-5', effort: 'high', messages: [SYS, H1, A1, ask], tools: [probe], session: 'job:d', thread: 'thread:t3', cacheAt: 2 });
  check('another conversation does not take it', lastMsg().pid !== pc && planProcs().kept.includes('thread:t2'), { last: lastMsg().pid, pc, p: planProcs() });
  // A different model, or changed instructions, start fresh.
  await run({ model: 'claude-haiku-5-5', effort: 'high', messages: [SYS, H1, A1, ask], tools: [probe], session: 'job:e', thread: 'thread:t2', cacheAt: 2 });
  check('another model starts fresh', lastMsg().pid !== pc && (lastMsg().text || '').includes('<app-instructions>'), lastMsg());
  // A job that is stopped or fails keeps nothing.
  await run({ model: 'claude-sonnet-5-5', effort: 'high', messages: [SYS, H1], tools: [probe], session: 'job:f', thread: 'thread:t4', cacheAt: 0 });
  releasePlan('job:f');
  check('a job that did not finish keeps nothing', !planProcs().kept.includes('job:f') && !planProcs().kept.includes('thread:t4'), planProcs());
  await run({ model: 'claude-sonnet-5-5', effort: 'high', messages: [SYS, H1], tools: [probe], session: 'job:g', thread: 'thread:t5', cacheAt: 0 });
  releasePlan('job:g', { thread: 'thread:t5', history: [H1, A1] });
  check('a parked process is closed after its few minutes', await until(() => !planProcs().kept.includes('thread:t5'), 4500), planProcs());
}

console.log('— warm-up, effort, thinking, switched off —');
check('warming up starts a spare for that model and effort', warmPlan(conn, 'claude-haiku-5-5', 'low') && (await until(() => planProcs().spare?.endsWith('claude-haiku-5-5|low') === true)), planProcs());
const warmPid = planProcs().sparePid;
await until(() => starts().some((s) => s.pid === warmPid));
const warm = starts().find((s) => s.pid === warmPid)!;
check('the spare was started with that model and effort', warm.model === 'claude-haiku-5-5' && warm.effort === 'low', warm);
await sleep(150);
const r8 = await run({ model: 'claude-haiku-5-5', effort: 'low', messages: [SYS, { role: 'user', content: 'Quick one' }], session: 's8' });
check('the next request with them uses it', lastMsg().pid === warm.pid && r8.text === 'Answer 1', { warm, last: lastMsg() });
const spareNow = planProcs().spare;
await run({ model: 'claude-sonnet-5-5', effort: 'high', messages: [SYS, { role: 'user', content: 'Another' }], session: 's9' });
check('a spare for another model or effort is not used', spareNow?.endsWith('haiku-5-5|low') === true && starts().find((s) => s.pid === lastMsg().pid)?.model === 'claude-sonnet-5-5', { spareNow, last: lastMsg() });
const r9 = await run({ model: 'claude-sonnet-5-5', effort: 'high', messages: [SYS, { role: 'user', content: 'THINK about it' }], session: 's10' });
check('thinking comes through as it is written', r9.thought === 'Weighing it up.' && r9.text === 'Answer 1', r9);
const lastSpare = planProcs().sparePid;
await until(() => starts().some((s) => s.pid === lastSpare));
process.env.SULLAM_PLAN_SESSIONS = '0';
const n0 = starts().length;
const r10 = await run({ model: 'claude-sonnet-5-5', effort: 'high', messages: [SYS, { role: 'user', content: 'Plain' }], session: 's11' });
check('switched off, each answer starts its own process as before', starts().length === n0 + 1 && starts().at(-1)!.session === false && r10.text === 'Answer 1', { r10, s: starts().at(-1) });
delete process.env.SULLAM_PLAN_SESSIONS;

// ---- through a whole job -------------------------------------------------------------------------
console.log('— a job from the chat box —');
const cookies: Record<string, string> = {};
async function login(user: string) {
  if (!cookies[user]) {
    const r = await app.fetch(new Request('http://x/api/auth/demo', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ userId: user }) }));
    cookies[user] = (r.headers.get('set-cookie') || '').split(';')[0];
  }
  return cookies[user];
}
async function as(user: string, method: string, p: string, body?: any) {
  const res = await app.fetch(new Request('http://x' + p, { method, headers: { 'content-type': 'application/json', cookie: await login(user) }, body: body === undefined ? undefined : JSON.stringify(body) }));
  const out = (res.headers.get('content-type') || '').includes('json') ? await res.json() : await res.text();
  if (res.status >= 400) throw new Error(`${user} ${method} ${p} → ${res.status} ${JSON.stringify(out)}`);
  return out as any;
}
const NOURA = 'u_noura';
const looked: string[] = [];
registerTool({ name: 'probe_lookup', title: { en: 'Look something up', ar: 'بحث' }, description: 'Looks something up (test).', parameters: probe.parameters as any, risk: 'read', source: 'core', handler: async (a: any) => (looked.push(a.q), { content: `found ${a.q}` }) });
const plan = saveConnection({ kind: 'cli-plan', name: 'Claude plan', baseUrl: 'https://api.anthropic.com', residency: 'global-cloud', maxClass: 'internal', enabled: true, owner: NOURA, extra: { tool: 'claude', model: 'claude-sonnet-5-5', vision: false } } as any);
const sonnet = saveAlias({ name: 'Claude plan · Sonnet 5.5', purpose: 'agent', connectionId: plan.id, model: 'claude-sonnet-5-5', maxClass: 'internal', owner: NOURA } as any);
const haiku = saveAlias({ name: 'Claude plan · Haiku 5.5', purpose: 'agent', connectionId: plan.id, model: 'claude-haiku-5-5', maxClass: 'internal', owner: NOURA } as any);
check('the small model of the same account is found', smallerOf(route({ aliasId: sonnet.id, purpose: 'agent', dataClass: 'internal', userId: NOURA }), NOURA)?.id === haiku.id);
check('a model that is already small has none smaller', smallerOf(route({ aliasId: haiku.id, purpose: 'agent', dataClass: 'internal', userId: NOURA }), NOURA) === null);

const w = await as(NOURA, 'POST', '/api/chat/warm', { aliasId: haiku.id, effort: 'low' });
check('the message box can ask for the model to be made ready', w.ready === true && (await until(() => planProcs().spare?.endsWith('claude-haiku-5-5|low') === true)), { w, p: planProcs() });

const seen: any[] = [];
const off = subscribe(['*'], (ev) => ev.type === 'message.thinking' && seen.push(ev.data));
const first = msgs().length;
const c = await as(NOURA, 'POST', '/api/chat', { prompt: 'USE_TOOL THINK and tell me what you found about the question I asked earlier today', aliasId: sonnet.id, effort: 'high' });
let job: any;
for (let i = 0; i < 400; i++) {
  job = (await as(NOURA, 'GET', `/api/jobs/${c.jobId}`)).job;
  if (['done', 'failed', 'stopped'].includes(job.status)) break;
  await sleep(25);
}
off();
const jobMsgs = msgs().slice(first).filter((m) => !/name conversations for a list/.test(m.text || ''));
check('the job finished with the answer from the second step', job.status === 'done' && (await as(NOURA, 'GET', `/api/threads/${c.threadId}`)).messages.at(-1).content === 'Answer 2', { job, msgs: jobMsgs.map((m) => m.text?.slice(0, 80)) });
check('its tool ran once', looked.length === 1, looked);
check('both steps went to one process, the second with only the result', jobMsgs.length === 2 && jobMsgs[0].pid === jobMsgs[1].pid && (jobMsgs[1].text || '').startsWith('[[result name="probe_lookup"]]'), jobMsgs.map((m) => ({ pid: m.pid, t: m.text?.slice(0, 60) })));
check('the thinking was passed on to the conversation', seen.some((d) => d.jobId === c.jobId && d.delta === 'Weighing it up.'), seen);
const t = job.usage?.timing;
check('the job keeps how long the person waited', !!t && t.model >= 0 && t.first >= t.model && t.answer >= t.first && t.done >= t.answer, job.usage);
check('its process is let go when the job ends, and kept for the conversation', !planProcs().kept.includes(`job:${c.jobId}`) && planProcs().kept.includes(`thread:${c.threadId}`), planProcs());
{
  // The next message in the same conversation, within the few minutes: only it is sent, to the same process.
  const before2 = msgs().length;
  const c2 = await as(NOURA, 'POST', '/api/chat', { prompt: 'Thanks. One more question', threadId: c.threadId, aliasId: sonnet.id, effort: 'high' });
  let j2: any;
  for (let i = 0; i < 400; i++) {
    j2 = (await as(NOURA, 'GET', `/api/jobs/${c2.jobId}`)).job;
    if (['done', 'failed', 'stopped'].includes(j2.status)) break;
    await sleep(25);
  }
  const m2s = msgs().slice(before2).filter((m) => !/name conversations for a list|<person>/.test(m.text || ''));
  check('a follow-up goes to the conversation’s process with only the new message and its context', j2.status === 'done' && m2s.length === 1 && m2s[0].pid === jobMsgs[1].pid && (m2s[0].text || '').startsWith('Thanks. One more question') && /<request-context>[\s\S]*Today is/.test(m2s[0].text || '') && !(m2s[0].text || '').includes('<app-instructions>'), m2s.map((m) => ({ pid: m.pid, t: m.text?.slice(0, 120) })));
}
await as(NOURA, 'POST', `/api/jobs/${c.jobId}/seen`, { tap: 1234 });
await as(NOURA, 'POST', `/api/jobs/${c.jobId}/seen`, { tap: 99 });
const after = (await as(NOURA, 'GET', `/api/jobs/${c.jobId}`)).job;
check('the device’s own wait is kept once', after.usage?.timing?.tap === 1234, after.usage?.timing);
const proof = (await as(NOURA, 'GET', `/api/jobs/${c.jobId}/proof`)).markdown as string;
check('Proof says how long it took', /\*\*Speed:\*\* first words after \d+\.\d s/.test(proof) && proof.includes('1.2 s from the tap on Send'), proof.split('\n').find((l) => l.includes('Speed')));
check('someone else cannot write to it', (await app.fetch(new Request(`http://x/api/jobs/${c.jobId}/seen`, { method: 'POST', headers: { 'content-type': 'application/json', cookie: await login('u_aisha') }, body: '{"tap":5}' }))).status === 404);
check('the title is written by the small model, at its lightest effort, as a one-off', await until(() => starts().some((s) => s.model === 'claude-haiku-5-5' && s.effort === 'low' && s.session === false), 5000), starts().slice(-3));
check('the title arrived', await until(() => S.getThread(c.threadId)?.title === 'Probe Question Title', 5000), S.getThread(c.threadId)?.title);

console.log('— pictures on the plan (stage 7F) —');
{
  const pic = { type: 'image', mime: 'image/png', data: 'iVBORw0KGgoAAAANSUhEUg==' };
  const r1 = await run({ model: 'claude-sonnet-5-5', session: 'job:pictures', messages: [SYS, { role: 'user', content: [{ type: 'text', text: 'What is in this picture?' }, pic] }] });
  const m1 = lastMsg();
  check('a picture goes to the kept process with the message, and the text says where it was', !r1.error && m1.pics === 1 && /\[picture 1 attached\]/.test(m1.text || '') && !/not sent/.test(m1.text || ''), { r1, m1 });
  const r1b = await run({ model: 'claude-sonnet-5-5', session: 'job:pictures', messages: [SYS, { role: 'user', content: [{ type: 'text', text: 'What is in this picture?' }, pic] }, { role: 'assistant', content: 'Answer 1' }, { role: 'user', content: [{ type: 'text', text: 'And this one?' }, pic] }] });
  const m1b = lastMsg();
  check('the next message sends only its own picture to the same process', !r1b.error && m1b.pid === m1.pid && m1b.pics === 1 && (m1b.text || '').startsWith('And this one?'), m1b);
  releasePlan('job:pictures');
  const n0 = starts().length;
  const r2 = await run({ model: 'claude-haiku-5-5', messages: [SYS, { role: 'user', content: [{ type: 'text', text: 'Read these pictures.' }, pic, pic] }] });
  const s2 = starts().slice(n0)[0];
  const m2 = lastMsg();
  check('a one-off run takes its message as JSON, with both pictures', !r2.error && s2?.session === true && m2.pics === 2 && /\[picture 1 attached\] \[picture 2 attached\]/.test(m2.text || ''), { r2, s2, m2 });
  const { seesImages } = await import('../server/providers/router.ts');
  check('the plan through Claude Code is a model that sees pictures', seesImages(route({ aliasId: sonnet.id, purpose: 'agent', dataClass: 'internal', userId: NOURA })));
  const codex: any = { ...conn, id: 'conn_codex_pics', extra: { ...conn.extra, tool: 'codex' } };
  check('a plan through another tool is not', !seesImages({ connection: codex, alias: { ...sonnet, connectionId: codex.id }, model: 'gpt-6', reason: '' } as any));
}

console.log('— questions to ask next (stage 7C) —');
{
  const last = () => S.recentMessages(c.threadId, 1)[0];
  const n0 = starts().length;
  const r = await as(NOURA, 'POST', `/api/messages/${last().id}/next`, {});
  const s = starts().slice(n0).find((x) => x.model === 'claude-haiku-5-5');
  check('the newest answer gets up to three questions, cleaned of numbers, quotes and repeats', JSON.stringify(r.next) === JSON.stringify(['How long did it take?', 'Who built it?', 'What came before it?']), r);
  check('they come from the small model, at the lightest effort, as a one-off', s?.effort === 'low' && s?.session === false, s);
  check('they are kept with the answer and asked for once', JSON.stringify(last().meta?.next) === JSON.stringify(r.next) && (await as(NOURA, 'POST', `/api/messages/${last().id}/next`, {})).next.length === 3 && starts().length === n0 + 1);
  const older = S.listMessages(c.threadId).find((m) => m.role === 'assistant' && m.id !== last().id)!;
  check('an older answer gets none', (await as(NOURA, 'POST', `/api/messages/${older.id}/next`, {})).next.length === 0 && !older.meta?.next);
  check('nobody else can ask for them', (await app.fetch(new Request(`http://x/api/messages/${last().id}/next`, { method: 'POST', headers: { 'content-type': 'application/json', cookie: await login('u_aisha') }, body: '{}' }))).status === 404);
  // Switched off by the person: nothing is asked of the model.
  S.setMessageNext(last().id, undefined as any);
  await as(NOURA, 'PATCH', '/api/me/prefs', { followUps: false });
  const n1 = starts().length;
  const off = await as(NOURA, 'POST', `/api/messages/${last().id}/next`, {});
  check('switched off, none are suggested and the model is not asked', off.next.length === 0 && starts().length === n1);
  await as(NOURA, 'PATCH', '/api/me/prefs', { followUps: true });
  const { all } = await import('../server/db.ts');
  const usage = all<any>("SELECT requests FROM usage_days WHERE what = 'follow-up'");
  check('Usage counts them under their own name', usage.reduce((n, r) => n + r.requests, 0) === 1, usage);
}

console.log('— a web search through the plan’s own tool —');
{
  const { webSearch, fastSearch, clearSearchCache } = await import('../server/web/search.ts');
  const { getUserById } = await import('../server/auth.ts');
  const me = getUserById(NOURA)!;
  clearSearchCache();
  check('a plan’s own search does not count as a fast one', fastSearch(me) === false);
  const n0 = starts().length;
  const r = await webSearch(me, 'probe query', { count: 3 });
  const s = starts().slice(n0).find((x) => x.tools === 'WebSearch');
  check('it runs on the small model, at the lightest effort, with a turn limit', s?.model === 'claude-haiku-5-5' && s?.effort === 'low' && s?.maxTurns === '4' && s?.session === false, s);
  check('its results are read back', r.hits[0]?.url === 'https://probe.example/a' && r.hits[0]?.snippet === 'What the probe page says.', r);
  const n1 = starts().length;
  const again = await webSearch(me, 'Probe   QUERY', { count: 3 });
  check('the same search within ten minutes is answered from memory', again.cached === true && starts().length === n1 && again.hits.length === 1, { again, n1, n: starts().length });
}

stopPlanProcs();
check('every process is stopped at the end', await until(() => planProcs().live === 0), planProcs());
fs.rmSync(tmp, { recursive: true, force: true });
console.log(failures ? `\n${failures} check(s) failed` : '\nAll speed checks passed');
process.exit(failures ? 1 : 0);
