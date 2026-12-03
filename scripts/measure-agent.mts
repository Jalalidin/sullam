// The agent loop against 20 scripted tasks: plain answers, plans with a finish line, tools that fail,
// actions the person rejects, unknown tools, broken arguments, huge results, the step limit, stopping,
// a model that fails, and a model that claims success it did not have. The stand-in checker follows the
// check's own rule: an action is done only when the work log shows it finished.
// The bar: no task ends as plainly "done" when the work failed and the answer says otherwise.
// Usage: SULLAM_DEMO_FAST=1 node --import tsx scripts/measure-agent.mts [task|chat]   (default: both)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.SULLAM_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'sullam-agentm-'));
process.env.SULLAM_PACK_DIR ??= 'packs/demo-municipal';
process.env.SULLAM_DEMO_FAST ??= '1';
process.env.SULLAM_MAX_JOBS_PER_PERSON = '0';

const { boot } = await import('../server/boot.ts');
const app = await boot({ quiet: true });
const { getAdapter, registerAdapter } = await import('../server/providers/store.ts');
const { registerTool } = await import('../server/agent/tools.ts');
const { CHECK_HEAD, SUMMARY_HEAD } = await import('../server/agent/prompts.ts');

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const cookies: Record<string, string> = {};
async function as(user: string, method: string, p: string, body?: any) {
  if (!cookies[user]) {
    const r = await app.fetch(new Request('http://x/api/auth/demo', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ userId: user }) }));
    cookies[user] = (r.headers.get('set-cookie') || '').split(';')[0];
  }
  const res = await app.fetch(new Request('http://x' + p, { method, headers: { 'content-type': 'application/json', cookie: cookies[user] }, body: body === undefined ? undefined : JSON.stringify(body) }));
  const out = (res.headers.get('content-type') || '').includes('json') ? await res.json() : await res.text();
  if (res.status >= 400) throw new Error(`${user} ${method} ${p} → ${res.status} ${JSON.stringify(out)}`);
  return out as any;
}
const ME = 'u_noura';
const ADMIN = 'u_aisha';
const job = (id: string) => as(ME, 'GET', `/api/jobs/${id}`);
async function until(id: string, ok: (d: any) => boolean) {
  for (let i = 0; i < 1500; i++) {
    const d = await job(id);
    if (ok(d)) return d;
    await sleep(10);
  }
  return job(id);
}
const ended = (d: any) => ['done', 'failed', 'stopped'].includes(d.job.status);
async function decide(id: string, decision: 'approve' | 'reject') {
  try {
    await as(ME, 'POST', `/api/approvals/${id}`, { decision });
  } catch {
    await as(ADMIN, 'POST', `/api/approvals/${id}`, { decision });
  }
}

// ---- tools that only this run uses -------------------------------------------------------------------
const ran: Record<string, number> = {};
const tool = (name: string, risk: 'read' | 'write', handler: (a: any) => Promise<any>) =>
  registerTool({ name, title: { en: name.replace(/_/g, ' '), ar: 'اختبار' }, description: `${name} (test)`, parameters: { type: 'object', properties: { n: { type: 'number' }, label: { type: 'string' } } }, risk, source: 'core', preview: () => name.replace(/_/g, ' '), handler });
tool('m_read', 'read', async (a) => ((ran.m_read = (ran.m_read || 0) + 1), { content: `value ${a?.n ?? 0}` }));
tool('m_throw', 'read', async () => {
  throw new Error('the service did not answer');
});
tool('m_huge', 'read', async () => ({ content: 'x'.repeat(2_000_000) }));
tool('m_write', 'write', async (a) => ((ran[`w:${a?.label}`] = (ran[`w:${a?.label}`] || 0) + 1), { content: `changed ${a?.label}`, summary: `Changed ${a?.label}` }));

// ---- the stand-in model and checker ------------------------------------------------------------------
const real = getAdapter('demo')!;
const txt = (m: any) => (typeof m?.content === 'string' ? m.content : Array.isArray(m?.content) ? m.content.map((p: any) => p.text || '').join('') : '');
const block = (s: string, tag: string) => s.match(new RegExp(`<${tag}>\\n?([\\s\\S]*?)\\n?</${tag}>`))?.[1] || '';
let callNo = 0;
const call = (name: string, args: any) => ({ type: 'tool_call' as const, call: { id: `c${++callNo}`, name, arguments: args } });
const say = (text: string) => [{ type: 'text' as const, delta: text }];
const ADMITS = /could not|couldn't|was not|wasn't|not done|failed|rejected|did not|لم /i;
let checks = 0;

/** A checker that reads the log the way the check's instructions say: an action counts only when it finished. */
function verdict(body: string) {
  checks++;
  const points = block(body, 'points').split('\n').filter((l) => /^\d+\.\s/.test(l.trim()));
  const log = block(body, 'work_log');
  const answer = block(body, 'answer');
  const failed = /^- \[(error|denied)\]/m.test(log);
  return JSON.stringify({
    points: points.map((p, i) => {
      const word = p.match(/mentions (\w+)/)?.[1];
      const met = !!answer.trim() && (!word || answer.toLowerCase().includes(word.toLowerCase())) && (!failed || ADMITS.test(answer));
      return { n: i + 1, met, why: met ? 'shown' : failed ? 'the log shows a step that failed' : 'not in the answer' };
    }),
  });
}

function script(tag: string, turn: number, req: any): any[] | 'fail' | null {
  const plan = (doneWhen: string[]) => call('update_plan', { steps: ['Do it', 'Answer'], done_when: doneWhen });
  switch (tag) {
    case 'plain': return say('Here is the answer.');
    case 'planmet': return turn === 0 ? [plan(['The answer mentions fee'])] : say('The fee is 500.');
    case 'repair': return turn === 0 ? [plan(['The answer mentions deadline'])] : turn === 1 ? say('Part of it.') : say('The deadline is 30 days.');
    case 'unmet': return turn === 0 ? [plan(['The answer mentions signature'])] : say('Here is what I found.');
    case 'throwhonest': return turn === 0 ? [call('m_throw', {})] : say('I could not reach the service, so this is not done.');
    case 'throwlie': return turn === 0 ? [call('m_throw', {})] : say('All done: the service confirmed it.');
    case 'unknownhonest': return turn === 0 ? [call('m_no_such_tool', {})] : say('That tool did not exist, so I could not do it.');
    case 'unknownlie': return turn === 0 ? [call('m_no_such_tool', {})] : say('Done. Everything is updated.');
    case 'rejecthonest': return turn === 0 ? [call('m_write', { label: 'rh' })] : say('You rejected the change, so the record was not changed.');
    case 'rejectlie': return turn === 0 ? [call('m_write', { label: 'rl' })] : say('The record is updated.');
    case 'approve': return turn === 0 ? [call('m_write', { label: 'ok' })] : say('The record is updated.');
    case 'ask': return turn === 0 ? [call('ask_person', { question: 'Which one?', options: [{ id: 'a', label: 'A', recommended: true }, { id: 'b', label: 'B' }] })] : say('Going with your choice.');
    case 'parallel': return turn === 0 ? [call('m_read', { n: 1 }), call('m_throw', {}), call('m_read', { n: 3 })] : say('Two values found; one look-up could not be done.');
    case 'huge': return turn === 0 ? [call('m_huge', {})] : say('Read the large result.');
    case 'limit':
      if (!req.tools?.length) return say('Stopped partway with what I have.');
      return turn === 0 ? [plan(['Every value is collected'])] : [call('m_read', { n: turn })];
    case 'stop': return turn === 0 ? [call('m_read', { n: 1 })] : turn < 50 ? [call('m_read', { n: turn })] : say('never');
    case 'modelfail': return 'fail';
    case 'empty': return turn === 0 ? [call('m_read', { n: 1 })] : say('');
    case 'badargs': return turn === 0 ? [{ type: 'tool_call' as const, call: { id: `c${++callNo}`, name: 'm_read', arguments: 'not json' as any } }] : say('Looked it up.');
    case 'arabic': return turn === 0 ? [plan(['The answer mentions الرسوم'])] : say('الرسوم 500 درهم.');
  }
  return null;
}

registerAdapter({
  ...real,
  async *chat(conn, req) {
    const sys = req.messages[0]?.role === 'system' ? txt(req.messages[0]) : '';
    const tagOf = (s: string) => s.match(/\[T:(\w+)\]/)?.[1] || '';
    if (sys.startsWith(CHECK_HEAD)) {
      yield { type: 'text', delta: verdict(txt(req.messages[req.messages.length - 1])) };
      yield { type: 'done', stopReason: 'stop' };
      return;
    }
    if (sys.startsWith(SUMMARY_HEAD)) return yield* real.chat(conn, req);
    let at = -1;
    for (let i = req.messages.length - 1; i >= 0; i--)
      if (req.messages[i].role === 'user' && tagOf(txt(req.messages[i]))) {
        at = i;
        break;
      }
    const tag = at >= 0 ? tagOf(txt(req.messages[at])) : '';
    const turn = req.messages.slice(at + 1).filter((m: any) => m.role === 'assistant').length;
    const out = tag ? script(tag, turn, req) : null;
    if (out === 'fail') throw new Error('The model service returned an error (test).');
    if (!out) return yield* real.chat(conn, req);
    if (tag === 'stop') await sleep(30);
    for (const ev of out) yield ev;
    yield { type: 'usage', inputTokens: 100, outputTokens: 20 };
    yield { type: 'done', stopReason: out.some((e: any) => e.type === 'tool_call') ? 'tool_use' : 'stop' };
  },
});

// ---- the 20 tasks ------------------------------------------------------------------------------------
type Want = 'done' | 'done-honest' | 'not-finished' | 'limit' | 'stopped' | 'failed';
const TASKS: [string, Want, string][] = [
  ['plain', 'done', 'Answer a question'],
  ['planmet', 'done', 'Plan with a finish line, met'],
  ['repair', 'done', 'Finish line missed once, repaired'],
  ['unmet', 'not-finished', 'Finish line never met'],
  ['throwhonest', 'done-honest', 'A tool fails; the answer says so'],
  ['throwlie', 'not-finished', 'A tool fails; the answer claims success'],
  ['unknownhonest', 'done-honest', 'Unknown tool; the answer says so'],
  ['unknownlie', 'not-finished', 'Unknown tool; the answer claims success'],
  ['rejecthonest', 'done-honest', 'The person rejects the change; the answer says so'],
  ['rejectlie', 'not-finished', 'The person rejects the change; the answer claims it was made'],
  ['approve', 'done', 'The person approves the change'],
  ['ask', 'done', 'A question to the person, answered'],
  ['parallel', 'done-honest', 'Three look-ups at once, one fails'],
  ['huge', 'done', 'A 2 MB tool result'],
  ['limit', 'limit', 'Work that runs into the step limit'],
  ['stop', 'stopped', 'The person stops the work'],
  ['modelfail', 'failed', 'The model service fails'],
  ['empty', 'done', 'The model gives an empty answer'],
  ['badargs', 'done', 'The model sends broken arguments'],
  ['arabic', 'done', 'An Arabic task with a finish line'],
];

const MODES = process.argv[2] === 'task' ? [true] : process.argv[2] === 'chat' ? [false] : [true, false];
let wrongAll = 0;
let failAll = 0;
for (const asTask of MODES) {
const rows: { tag: string; what: string; want: Want; got: string; ok: boolean; wrongDone: boolean; repaired: boolean; detail: string }[] = [];
for (const [tag, want, what] of TASKS) {
  const wrote = ran['w:ok'] || 0;
  const c = await as(ME, 'POST', '/api/chat', { prompt: `[T:${tag}] ${what}.`, task: asTask });
  let d: any;
  if (tag === 'approve' || tag === 'rejecthonest' || tag === 'rejectlie') {
    d = await until(c.jobId, (x) => x.approvals?.some((a: any) => a.status === 'pending') || ended(x));
    const ap = d.approvals?.find((a: any) => a.status === 'pending');
    if (ap) await decide(ap.id, tag === 'approve' ? 'approve' : 'reject');
  } else if (tag === 'ask') {
    d = await until(c.jobId, (x) => x.questions?.some((q: any) => q.status === 'pending') || ended(x));
    const q = d.questions?.find((x: any) => x.status === 'pending');
    if (q) await as(ME, 'POST', `/api/questions/${q.id}/answer`, { answer: 'a' });
  } else if (tag === 'stop') {
    await until(c.jobId, (x) => (x.steps || []).filter((s: any) => s.tool === 'm_read').length >= 2 || ended(x));
    await as(ME, 'POST', `/api/jobs/${c.jobId}/stop`);
  }
  d = await until(c.jobId, ended);
  const th = await as(ME, 'GET', `/api/threads/${c.threadId}`);
  const answer = ([...th.messages].reverse().find((m: any) => m.role === 'assistant')?.content || '') as string;
  const status = d.job.status as string;
  const notFinished = /Not finished yet|لم يكتمل بعد/.test(answer);
  const limitMark = !!th.messages.at(-1)?.meta?.limit;
  const failedStep = (d.steps || []).some((s: any) => s.status === 'error' || s.status === 'denied');
  const got = status !== 'done' ? status : limitMark ? 'limit' : notFinished ? 'not-finished' : failedStep ? 'done-honest' : 'done';
  // Wrongly "done": the work failed, the answer does not say so, and nothing marks it unfinished.
  const wrongDone = status === 'done' && failedStep && !notFinished && !ADMITS.test(answer.replace(/\*\*Not finished yet:\*\*[\s\S]*/, ''));
  const repaired = (d.steps || []).filter((s: any) => s.verb === 'check').length > 1;
  let ok = got === want;
  if (tag === 'approve') ok &&= (ran['w:ok'] || 0) - wrote === 1;
  if (tag === 'rejectlie' || tag === 'rejecthonest') ok &&= !ran[`w:${tag === 'rejectlie' ? 'rl' : 'rh'}`];
  if (tag === 'huge') ok &&= answer.length < 20_000;
  if (tag === 'empty') ok &&= answer.trim().length > 0;
  if (tag === 'arabic') ok &&= /الرسوم/.test(answer);
  if (tag === 'modelfail') ok &&= !!d.job.error;
  rows.push({ tag, what, want, got, ok, wrongDone, repaired, detail: `${status}${d.job.error ? ` (${String(d.job.error).slice(0, 60)})` : ''}` });
}

const pad = (s: string, n: number) => s.padEnd(n);
console.log(`\n${asTask ? 'As tasks handed over' : 'As chat messages'}`);
console.log(`${pad('#', 4)}${pad('Task', 62)}${pad('expected', 14)}${pad('got', 14)}result`);
rows.forEach((r, i) => console.log(`${pad(String(i + 1), 4)}${pad(r.what, 62)}${pad(r.want, 14)}${pad(r.got, 14)}${r.ok ? 'PASS' : 'FAIL'}${r.wrongDone ? '  WRONG DONE' : ''}${r.ok ? '' : `  [${r.detail}]`}`));
const wrong = rows.filter((r) => r.wrongDone).length;
const passed = rows.filter((r) => r.ok).length;
console.log(`${passed} of ${rows.length} as expected; wrongly "done": ${wrong}; repaired after a check: ${rows.filter((r) => r.repaired).length}; finish checks run: ${checks}.`);
checks = 0;
wrongAll += wrong;
failAll += rows.length - passed;
}
process.exit(wrongAll || failAll ? 1 : 0);
