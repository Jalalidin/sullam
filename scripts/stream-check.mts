// The answer being written and the list beside it, with a scripted model:
// - every streamed piece says where it goes (`at`) and in which turn; joined by position they make the
//   answer, also across a turn that carries on a cut-off answer; a page loaded mid-answer gets the text
//   so far with its turn;
// - the page's LiveText puts pieces in place exactly: repeats skipped, a gap reloads, pieces wait while
//   it loads, older turns are dropped (the text-overlap guess it replaces got repeated words wrong);
// - the finished part of an answer is cut only where building it apart gives the same HTML as building
//   the whole (checked with the real Markdown parser), and the scan that finds it reads only new lines;
// - the person's list hears a compact thread.row when a conversation's line changes, and no longer hears
//   the token counts every model turn updates; the sidebar puts a changed line in place;
// - the model's thinking goes out as message.thinking, never into the answer, and the vendor is asked for it
//   only on a chat turn and only while the administrator's setting is on.
// Usage: SULLAM_DEMO_FAST=1 node --import tsx scripts/stream-check.mts
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { marked } from 'marked';

process.env.SULLAM_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'sullam-stream-'));
process.env.SULLAM_PACK_DIR ??= 'packs/demo-municipal';
process.env.SULLAM_DEMO_FAST ??= '1';
process.env.SULLAM_MAX_JOBS_PER_PERSON = '0';

const { boot } = await import('../server/boot.ts');
const app = await boot({ quiet: true });
const { getAdapter, registerAdapter } = await import('../server/providers/store.ts');
const { registerTool } = await import('../server/agent/tools.ts');
const { subscribe } = await import('../server/events.ts');
const { CHECK_HEAD, SUMMARY_HEAD, COMPACT_HEAD } = await import('../server/agent/prompts.ts');
const { LiveText } = await import('../web/pages/home/live-text.ts');
const { stableSplit } = await import('../web/ui/md-stable.ts');
const { HISTORY, TASK_LIST, patchRows, dropRow } = await import('../web/lib/thread-rows.ts');

let failures = 0;
function check(label: string, ok: boolean, extra?: any) {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${!ok && extra !== undefined ? '  ' + JSON.stringify(extra).slice(0, 700) : ''}`);
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const ME = 'u_noura';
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
async function waitEnd(jobId: string) {
  for (let i = 0; i < 800; i++) {
    const d = await as(ME, 'GET', `/api/jobs/${jobId}`);
    if (['done', 'failed', 'stopped'].includes(d.job.status)) return d;
    await sleep(15);
  }
  throw new Error(`timed out waiting for ${jobId}`);
}

// ---- events, as the page would get them ------------------------------------------------------------
const events: { topic: string; type: string; data: any }[] = [];
subscribe(['*'], (ev) => events.push({ topic: ev.topic, type: ev.type, data: ev.data }));
const of = (type: string, pred: (e: { topic: string; data: any }) => boolean = () => true) => events.filter((e) => e.type === type && pred(e));

// ---- the scripted model ----------------------------------------------------------------------------
registerTool({
  name: 'stream_look',
  title: { en: 'Look something up', ar: 'بحث' },
  description: 'Looks something up (test).',
  parameters: { type: 'object', properties: { n: { type: 'number' } } },
  risk: 'read',
  source: 'core',
  handler: async (a) => ({ content: `result ${a?.n}` }),
});
const real = getAdapter('demo')!;
const txt = (m: any) => (typeof m?.content === 'string' ? m.content : Array.isArray(m?.content) ? m.content.map((p: any) => p.text || '').join('') : '');
let callNo = 0;
const look = (n: number) => ({ type: 'tool_call' as const, call: { id: `s${++callNo}`, name: 'stream_look', arguments: { n } } });
const pieces = (text: string, size = 3) => Array.from({ length: Math.ceil(text.length / size) }, (_, i) => ({ type: 'text' as const, delta: text.slice(i * size, i * size + size) }));
// The answer repeats itself on purpose: the old join guessed by overlap and got such text wrong.
const REPEATS = 'the the the the. ab ab ab ab ab. ' + 'the end.';
const CUT_A = 'First half of a long answer, ';
const CUT_B = 'and the second half after the length limit.';
let gate: { reached: () => void; open: Promise<void> } | null = null;
const THOUGHT_A = 'Looking for the fee ';
const THOUGHT_B = 'in the schedule.';
const THINK_ANSWER = 'The fee is AED 1,200.';
/** Whether each scripted request asked the vendor for a summary of the thinking (the harness asks, the router vetoes). */
const askedSummary: (boolean | undefined)[] = [];

function script(tag: string, turn: number): any[] | null {
  switch (tag) {
    case 'offsets':
      if (turn === 0) return [...pieces('Let me look that up first. '), look(1)];
      if (turn === 1) return [look(2)];
      return pieces(REPEATS, 4);
    case 'cut':
      if (turn === 0) return [...pieces(CUT_A), { type: 'done', stopReason: 'length' }];
      return pieces(CUT_B);
    case 'mid':
      if (turn === 0) return [look(3)];
      return [...pieces('Half of it, '), { type: 'gate' }, ...pieces('then the rest.')];
    case 'turns':
      if (turn < 5) return [look(turn)];
      return pieces('Done after five look-ups.');
    case 'think':
      return [{ type: 'reasoning', delta: THOUGHT_A }, { type: 'reasoning', delta: THOUGHT_B }, ...pieces(THINK_ANSWER)];
  }
  return null;
}
registerAdapter({
  ...real,
  async *chat(conn, req) {
    const sys = req.messages[0]?.role === 'system' ? txt(req.messages[0]) : '';
    if ([CHECK_HEAD, SUMMARY_HEAD, COMPACT_HEAD].some((h) => sys.startsWith(h))) return yield* real.chat(conn, req);
    let at = -1;
    for (let i = req.messages.length - 1; i >= 0; i--)
      if (req.messages[i].role === 'user' && /\[S:\w+\]/.test(txt(req.messages[i]))) {
        at = i;
        break;
      }
    const tag = at >= 0 ? txt(req.messages[at]).match(/\[S:(\w+)\]/)![1] : '';
    if (tag === 'think') askedSummary.push(req.thinkingSummary);
    const out = tag ? script(tag, req.messages.slice(at + 1).filter((m: any) => m.role === 'assistant').length) : null;
    if (!out) return yield* real.chat(conn, req);
    let stop = out.some((e) => e.type === 'tool_call') ? 'tool_calls' : 'stop';
    for (const ev of out) {
      if (ev.type === 'done') stop = ev.stopReason;
      else if (ev.type === 'gate' && gate) {
        gate.reached();
        await gate.open;
      } else if (ev.type !== 'gate') yield ev;
    }
    yield { type: 'usage', inputTokens: 100, outputTokens: 20 };
    yield { type: 'done', stopReason: stop };
  },
});

/** The text a page shows, built from the deltas by position only (no overlap guessing). */
function byPosition(deltas: { at: number; delta: string }[]) {
  let text = '';
  for (const d of deltas) if (d.at <= text.length) text = text.slice(0, d.at) + d.delta;
  return text;
}
const deltasOf = (jobId: string) => of('message.delta', (e) => e.data.jobId === jobId).map((e) => e.data as { turn: number; at: number; delta: string });

// 1. Offsets on streamed text.
{
  const { jobId, threadId } = await as(ME, 'POST', '/api/chat', { prompt: '[S:offsets] Tell me twice.' });
  const d = await waitEnd(jobId);
  const ds = deltasOf(jobId);
  const last = Math.max(...ds.map((x) => x.turn));
  const final = ds.filter((x) => x.turn === last);
  check('every piece says where it goes and in which turn', ds.length > 0 && ds.every((x) => Number.isInteger(x.at) && Number.isInteger(x.turn)), ds.slice(0, 3));
  check('within a turn each piece starts where the one before ended', [...new Set(ds.map((x) => x.turn))].every((t) => ds.filter((x) => x.turn === t).every((x, i, all) => x.at === (i ? all[i - 1].at + all[i - 1].delta.length : 0))), ds.map((x) => [x.turn, x.at]));
  check('joined by position, the pieces are the answer, repeated words and all', byPosition(final) === REPEATS, byPosition(final));
  check('the answer saved is the same text', [...(await as(ME, 'GET', `/api/threads/${threadId}`)).messages].reverse().find((m: any) => m.role === 'assistant')?.content === REPEATS && d.job.status === 'done');
  const jd = of('job.delta', (e) => e.topic === `job:${jobId}`).map((e) => e.data);
  check("the job's own topic gets the same positions", jd.length === ds.length && jd.every((x: any, i: number) => x.at === ds[i].at && x.turn === ds[i].turn));
  check('the working note before a look-up is cleared, and the next turn starts at 0', of('message.turn', (e) => e.data.jobId === jobId && e.data.clear).length >= 1 && final[0].at === 0);
}

// 2. An answer cut at the length limit carries on in the next turn, after the text so far.
{
  const { jobId } = await as(ME, 'POST', '/api/chat', { prompt: '[S:cut] A long one.' });
  await waitEnd(jobId);
  const ds = deltasOf(jobId);
  const t1 = ds.filter((x) => x.turn === ds[ds.length - 1].turn);
  check('the carried-on turn starts where the cut-off text ended', ds[0].turn !== t1[0].turn && t1[0].at === CUT_A.length, ds.map((x) => [x.turn, x.at]));
  check('no new-turn mark clears it in between', of('message.turn', (e) => e.data.jobId === jobId && e.data.turn === t1[0].turn).length === 0);
  check('joined by position: one answer', byPosition(ds) === CUT_A + CUT_B, byPosition(ds));
}

// 3. A page that loads mid-answer gets the text so far and its turn; the page then follows exactly.
{
  let reached!: () => void;
  let open!: () => void;
  const at = new Promise<void>((r) => (reached = r));
  gate = { reached, open: new Promise<void>((r) => (open = r)) };
  const { jobId, threadId } = await as(ME, 'POST', '/api/chat', { prompt: '[S:mid] Halfway.' });
  await at;
  const th = await as(ME, 'GET', `/api/threads/${threadId}`);
  const j = th.jobs.find((x: any) => x.id === jobId);
  const sent = deltasOf(jobId);
  check('the load carries the text so far and the turn it belongs to', j?.live && j.partial === 'Half of it, ' && j.partialTurn === sent[sent.length - 1].turn, j);
  // The page: some pieces came before the load (and wait for it), the load seeds, the rest follows.
  const live = new LiveText({ request: () => 1, cancel: () => {} });
  for (const x of sent.slice(0, 2)) live.push(jobId, x.delta, x.at, x.turn);
  live.seed(jobId, j.partial, j.partialTurn);
  live.settle();
  open();
  await waitEnd(jobId);
  for (const x of deltasOf(jobId)) live.push(jobId, x.delta, x.at, x.turn); // every piece again, as after a reconnect
  (live as any).paint();
  check('the page shows the answer once, with nothing repeated', live.get(jobId) === 'Half of it, then the rest.', live.get(jobId));
  gate = null;
}

// 4. The list beside it: counters stay off the person's topic; a compact row says what changed.
{
  const before = events.length;
  const { jobId, threadId } = await as(ME, 'POST', '/api/chat', { prompt: '[S:turns] Five look-ups.' });
  await waitEnd(jobId);
  await sleep(20);
  const mine = events.slice(before);
  const userJob = mine.filter((e) => e.topic === `user:${ME}` && e.type === 'job.updated' && e.data.id === jobId);
  const jobTopic = mine.filter((e) => e.topic === `job:${jobId}` && e.type === 'job.updated');
  const turnsRun = 6;
  check('the job and its conversation still hear every turn (token counts)', jobTopic.length >= turnsRun && mine.filter((e) => e.topic === `thread:${threadId}` && e.type === 'job.updated').length >= turnsRun, jobTopic.length);
  check("the person's lists hear only changes they show, not each turn's counts", userJob.length > 0 && userJob.length < turnsRun, userJob.map((e) => e.data.status));
  const rows = mine.filter((e) => e.topic === `user:${ME}` && e.type === 'thread.row' && e.data.id === threadId);
  check('a thread.row says the line changed, a few times for the whole job', rows.length >= 2 && rows.length <= 8, rows.length);
  const last = rows[rows.length - 1]?.data;
  check('the last row says the work is done, with what the list shows', last?.last_status === 'done' && typeof last.title === 'string' && last.kind === 'chat' && last.archived === 0 && last.project_id === null && typeof last.unread === 'number' && typeof last.updated_at === 'string', last);
  check('a row is compact: no messages, no prompt', JSON.stringify(last).length < 600 && !('prompt' in (last || {})), JSON.stringify(last).length);
  check('one row while the work runs says it is working', rows.some((r) => r.data.last_status === 'running' || r.data.last_status === 'queued'), rows.map((r) => r.data.last_status));

  // Renamed, pinned, opened (read), moved into a project: each says so with a row.
  const rowsNow = () => events.filter((e) => e.type === 'thread.row' && e.data.id === threadId).length;
  let n = rowsNow();
  await as(ME, 'PATCH', `/api/threads/${threadId}`, { title: 'Five look-ups, renamed' });
  await sleep(5);
  check('a rename sends the row with the new title', rowsNow() === n + 1 && events.filter((e) => e.type === 'thread.row').pop()?.data.title === 'Five look-ups, renamed');
  n = rowsNow();
  await as(ME, 'PATCH', `/api/threads/${threadId}`, { pinned: true });
  await sleep(5);
  check('a pin sends it pinned', rowsNow() === n + 1 && events.filter((e) => e.type === 'thread.row').pop()?.data.pinned === 1);
  n = rowsNow();
  await as(ME, 'GET', `/api/threads/${threadId}`);
  await sleep(5);
  check('opening it with an unread answer sends it read', rowsNow() === n + 1 && events.filter((e) => e.type === 'thread.row').pop()?.data.unread === 0);
  n = rowsNow();
  await as(ME, 'GET', `/api/threads/${threadId}`);
  await sleep(5);
  check('opening it again, with nothing new, sends nothing', rowsNow() === n);
  const p = (await as(ME, 'POST', '/api/projects', { name: 'Stream check' })).project;
  await as(ME, 'PUT', `/api/projects/${p.id}/threads/${threadId}`);
  await sleep(5);
  const moved = events.filter((e) => e.type === 'thread.row').pop()?.data;
  check('moved into a project, its row says so (it leaves the history)', moved?.id === threadId && moved.project_id === p.id);
  // The sidebar no longer loads its lists after a change made on the page: each change it shows comes as an event.
  const b =(await as(ME, 'POST', `/api/threads/${threadId}/branch`, {})).thread;
  await sleep(5);
  const branched = events.filter((e) => e.type === 'thread.row' && e.data.id === b.id);
  check('a branch sends its own row (it joins the history)', branched.length === 1 && branched[0].data.kind === 'branch' && branched[0].data.archived === 0, branched.map((e) => e.data));
  await as(ME, 'PATCH', `/api/threads/${b.id}`, { archived: true });
  await sleep(5);
  check('archiving sends the row archived (it leaves the history)', events.filter((e) => e.type === 'thread.row' && e.data.id === b.id).pop()?.data.archived === 1);
  await as(ME, 'DELETE', `/api/threads/${b.id}`);
  await sleep(5);
  check('deleting says so', events.some((e) => e.topic === `user:${ME}` && e.type === 'thread.deleted' && e.data.id === b.id));
}

// 4b. Seeing it think (#261): the model's thinking reaches the line under the question, never the answer.
{
  const { getModelsPolicy } = await import('../server/providers/service.ts');
  const { setSetting } = await import('../server/db.ts');
  check('showing the thinking is on by default', getModelsPolicy().showThinking === true);
  const { jobId, threadId } = await as(ME, 'POST', '/api/chat', { prompt: '[S:think] What is the fee?' });
  const d = await waitEnd(jobId);
  const thinking = of('message.thinking', (e) => e.topic === `thread:${threadId}` && e.data.jobId === jobId).map((e) => e.data);
  check('the request asked for a summary of the thinking', askedSummary.at(-1) === true, askedSummary);
  check('each piece of thinking is a message.thinking event, in order', thinking.length === 2 && thinking.map((x: any) => x.delta).join('') === THOUGHT_A + THOUGHT_B && thinking.every((x: any) => Number.isInteger(x.turn)), thinking);
  check('the answer streamed is the answer alone', byPosition(deltasOf(jobId)) === THINK_ANSWER, byPosition(deltasOf(jobId)));
  const saved = [...(await as(ME, 'GET', `/api/threads/${threadId}`)).messages].reverse().find((m: any) => m.role === 'assistant');
  check('the answer saved is unchanged, with no thinking in it', d.job.status === 'done' && saved?.content === THINK_ANSWER, saved?.content);
  // Background calls (titles, checks, OCR) go through complete() and throw the thinking away: they never ask.
  const { route, complete } = await import('../server/providers/router.ts');
  const asked = askedSummary.length;
  const r = await complete(route({ purpose: 'chat', dataClass: 'public', userId: ME }), { messages: [{ role: 'user', content: '[S:think] A title for this, please.' }] });
  check('a complete() call does not ask for a summary, with the setting on', askedSummary.length === asked + 1 && askedSummary.at(-1) === false && r.text === THINK_ANSWER, { askedSummary, text: r.text });
  setSetting('models_policy', { showThinking: false });
  const off = await as(ME, 'POST', '/api/chat', { prompt: '[S:think] And with the setting off?' });
  await waitEnd(off.jobId);
  check('with the setting off, no summary is asked for', askedSummary.at(-1) === false && getModelsPolicy().showThinking === false, askedSummary);
  setSetting('models_policy', {});
  // Issue 564: Gemini bills all its thought tokens whether or not the summary is returned, so the switch's
  // help text, in either language, must not say that showing the thinking is billed or counted as output.
  const page = fs.readFileSync(new URL('../web/pages/admin/Models.tsx', import.meta.url), 'utf8');
  const from = page.indexOf("'Show thinking'");
  const help = from < 0 ? '' : page.slice(from, page.indexOf('</section>', from));
  check('the Show thinking help text is on the models page', help.length > 0);
  check('the Show thinking help text does not say Gemini bills the summary', !/\bbilled\b|as output|ضمن المخرجات|يُحتسب في الفاتورة/i.test(help), help.match(/[^.،]*(?:billed|as output|ضمن المخرجات|الفاتورة)[^.]*/)?.[0]);
}

// ---- the page's side, without a browser -------------------------------------------------------------
// 5. LiveText: offsets instead of overlap guessing.
{
  const live = new LiveText({ request: () => 1, cancel: () => {} });
  const paint = () => (live as any).paint();
  let gaps = 0;
  live.onGap = () => gaps++;
  live.settle(); // the page has loaded
  const J = 'j1';
  const text = 'ab ab ab ab ab ab';
  const parts = [0, 3, 6, 9, 12, 15].map((at) => ({ at, delta: text.slice(at, at + 3) }));
  for (const p of parts) live.push(J, p.delta, p.at, 1);
  paint();
  check('pieces in order make the text', live.get(J) === text, live.get(J));
  live.push(J, parts[2].delta, parts[2].at, 1);
  live.push(J, 'b ab', 13, 1);
  paint();
  check('a piece shown already is skipped (the old guess doubled repeated words)', live.get(J) === text, live.get(J));
  live.push(J, ' c', 17, 1);
  live.push(J, 'X', 30, 1);
  check('a piece past the end asks for a reload, once', gaps === 1);
  live.push(J, 'Y', 31, 1);
  live.push(J, ' d', 19, 1);
  check('while it loads, pieces wait', gaps === 1 && live.get(J) === text);
  live.seed(J, text + ' c d' + 'x'.repeat(30 - 21) + '', 1);
  live.settle();
  paint();
  check('the load fills the gap and what waited goes on top', live.get(J) === text + ' c d' + 'x'.repeat(9) + 'XY', live.get(J));
  live.turn(J, 2);
  paint();
  check('a new turn keeps the words shown until its first piece', live.get(J).startsWith(text));
  live.push(J, 'late', 40, 1);
  live.push(J, 'New', 0, 2);
  paint();
  check('the first piece of the new turn replaces them; a late piece of the old turn is dropped', live.get(J) === 'New', live.get(J));
  live.turn(J, 3, true);
  paint();
  check('a working note is cleared at once', live.get(J) === '');
  live.push(J, 'Cut off ', 0, 4);
  live.push(J, 'and on.', 8, 5);
  paint();
  check('an answer carried on in the next turn continues at its offset', live.get(J) === 'Cut off and on.', live.get(J));

  const fresh = new LiveText({ request: () => 1, cancel: () => {} });
  let asked = 0;
  fresh.onGap = () => asked++;
  fresh.push('j2', 'world', 6, 0);
  check('a page still loading holds pieces and asks for nothing', asked === 0 && fresh.get('j2') === '');
  fresh.seed('j2', 'hello ', 0);
  fresh.settle();
  (fresh as any).paint();
  check('the first load seeds, then the held piece follows', fresh.get('j2') === 'hello world', fresh.get('j2'));
  fresh.clear('j2');
  check('the finished message clears it', fresh.get('j2') === '');

  // A server that never fills the gap: after a few loads the piece is shown anyway, and loading stops.
  const stuck = new LiveText({ request: () => 1, cancel: () => {} });
  let loads = 0;
  stuck.onGap = () => {
    loads++;
    queueMicrotask(() => stuck.settle());
  };
  stuck.settle();
  stuck.push('j3', 'abc', 0, 0);
  stuck.push('j3', 'xyz', 10, 0);
  await sleep(5);
  (stuck as any).paint();
  check('a gap no load fills stops asking after a few tries', loads === 3 && stuck.get('j3') === 'abcxyz', { loads, text: stuck.get('j3') });
}

// 6. The finished part of an answer: cut only where building apart equals building whole.
{
  const html = (s: string) => marked.parse(s, { async: false, gfm: true, breaks: true }) as string;
  const samples: Record<string, string> = {
    plain: 'First paragraph.\n\nSecond one, longer.\n\nThird.\n\nFourth is being writ',
    fence: 'Before.\n\n```ts\nconst a = 1;\n\nconst b = 2;\n\n\nreturn a;\n```\n\nAfter the code.\n\nMore.\n\nLast',
    tilde: 'x\n\n~~~\n```\nnot closed by backticks\n\n~~~\n\nafter\n\nend',
    loose: 'Steps:\n\n1. one\n\n2. two\n\n3. three\n\nThen a paragraph.\n\nAnd another.\n\n- a\n- b\n\n- c\n\nend',
    nested: '- item\n\n  still the item\n\n      code in it\n\nout of the list\n\nend',
    maths: 'Text\n\n$$\na = b\n\nc = d\n$$\n\nafter\n\n\\[\nx\n\ny\n\\]\n\nend',
    quote: '> one\n\n> two\n\nplain\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\nend',
    heading: '# Title\n\nIntro.\n\n## Part\n\nText [1] and `code`.\n\n---\n\nend',
  };
  // The answer scripts/measure-stream.mts writes: headings, lists, code, tables, maths.
  const table = ['| Item | Owner |', '|---|---|', '| A | B |'].join('\n');
  samples.measured = Array.from({ length: 4 }, (_, k) => [`## Part ${k}`, `Fee $A = 250\\,m^2$ [1].`, '- form\n- plan', '```python\ndef f():\n\n    return 1\n```', table, '$$\\sum_i f_i$$', '1. a\n2. b'].join('\n\n')).join('\n\n');
  for (const [name, text] of Object.entries(samples)) {
    let scan: ReturnType<typeof stableSplit>['scan'] | null = null;
    let bad: any = null;
    let cuts = 0;
    for (let n = 1; n <= text.length; n++) {
      const part = text.slice(0, n);
      const step = stableSplit(part, scan);
      scan = step.scan;
      const whole = stableSplit(part);
      if (step.cut !== whole.cut || step.open !== whole.open) bad ??= { n, step: [step.cut, step.open], whole: [whole.cut, whole.open] };
      if (step.cut && html(part.slice(0, step.cut)) + html(part.slice(step.cut)) !== html(part)) bad ??= { n, cut: step.cut, at: JSON.stringify(part.slice(step.cut - 10, step.cut + 10)) };
      if (step.cut) cuts++;
    }
    check(`finished part (${name}): built apart equals built whole at every length, and the scan that reads only new lines agrees`, !bad && cuts > 0, bad);
  }
  const o = stableSplit('Text\n\n```js\nlet a = 1;\n');
  check('a code block whose fence is still open is marked open', o.open && o.cut === 6, o);
  check('…and not once it closes', !stableSplit('Text\n\n```js\nlet a = 1;\n```').open);
  check('a fence being typed counts as open', stableSplit('Text\n\n```py').open);
}

// 7. The sidebar puts a changed line in place.
{
  const row = (id: string, at: string, more: any = {}) => ({ id, title: id, pinned: 0, updated_at: at, kind: 'chat', archived: 0, project_id: null, ...more });
  const list = [row('p', '2026-01-01', { pinned: 1 }), row('c', '2026-03-03'), row('b', '2026-02-02'), row('a', '2026-01-01')];
  const ids = (l: { id: string }[]) => l.map((x) => x.id).join(',');
  check('a line that changed moves up under the pinned ones', ids(patchRows(list, row('a', '2026-04-04'), HISTORY).list) === 'p,a,c,b');
  check('a new conversation comes in at its place', ids(patchRows(list, row('n', '2026-03-10'), HISTORY).list) === 'p,n,c,b,a');
  check('pinned goes to the top, newest pinned first', ids(patchRows(list, row('b', '2026-02-02', { pinned: 1 }), HISTORY).list) === 'b,p,c,a');
  check('archived, or moved into a project, it leaves the history', ids(patchRows(list, row('c', '2026-05-05', { archived: 1 }), HISTORY).list) === 'p,b,a' && ids(patchRows(list, row('c', '2026-05-05', { project_id: 'pr_1' }), HISTORY).list) === 'p,b,a');
  check('a task is not a chat: the history ignores it, the task list takes it', patchRows(list, row('t', '2026-05-05', { kind: 'task' }), HISTORY).list === list && ids(patchRows([], row('t', '2026-05-05', { kind: 'task' }), TASK_LIST(6)).list) === 't');
  const full = Array.from({ length: 80 }, (_, i) => row(`r${i}`, `2026-01-${String(80 - i).padStart(3, '0')}`));
  const out = patchRows(full, row('r5', '2026-09-09', { archived: 1 }), HISTORY);
  check('a line leaving a full list asks for a reload (the next one now belongs)', out.short && out.list.length === 79);
  check('a new line keeps a full list at its length', patchRows(full, row('z', '2027-01-01'), HISTORY).list.length === 80);
  check('a line older than a full list goes is not added', patchRows(full, row('old', '2000-01-01'), HISTORY).list === full);
  check('a deleted conversation leaves the list', ids(dropRow(list, 'c', HISTORY).list) === 'p,b,a');
  check('a row keeps what only the list had (a task plan)', (patchRows([{ ...row('t', '1', { kind: 'task' }), plan: { done: 1, total: 3 } }], row('t', '2', { kind: 'task' }), TASK_LIST(6)).list[0] as any).plan?.total === 3);
}

console.log(failures ? `\n${failures} failed` : '\nall passed');
process.exit(failures ? 1 : 0);
