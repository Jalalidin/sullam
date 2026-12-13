// What an outside agent may continue and read back. Work it hands in belongs to the token that sent it:
//   - a conversation id (A2A contextId) is accepted only for a conversation that token started; one the
//     person started in Sullam, another token's, or an unknown id is refused, and nothing starts;
//   - a task id names that token's own task: a finished one says to send a new message in the same
//     conversation, one still going says so, an unknown one is not found, and none starts new work;
//   - A2A tasks/get and MCP job_status find only that token's own work;
//   - what is held back follows the highest class anywhere in the conversation, not only the new turn's.
//   node --import tsx scripts/agent-threads-check.mts
import { bootKit } from './kit.mts';

const k = await bootKit();
const { get, all, run } = await import('../server/db.ts');

const ME = 'u_noura';
const ADMIN = 'u_aisha';
const tokA = await k.as(ADMIN, 'POST', '/api/integrations/tokens', { name: 'Partner desk', scopes: ['mcp', 'a2a'], userId: ME });
const tokB = await k.as(ADMIN, 'POST', '/api/integrations/tokens', { name: 'Second agent', scopes: ['mcp', 'a2a'], userId: ME });
const rpc = async (token: string, path: string, method: string, params: any) => {
  const r = await k.app.fetch(
    new Request(`http://x${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${token}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    }),
  );
  return (await r.json().catch(() => null)) as any;
};
const send = (token: string, text: string, extra: any = {}) => rpc(token, '/a2a', 'message/send', { message: { role: 'user', parts: [{ kind: 'text', text }], messageId: crypto.randomUUID(), ...extra } });
const getTask = (token: string, id: string) => rpc(token, '/a2a', 'tasks/get', { id });
const jobStatus = async (token: string, id: string) => {
  const r = await rpc(token, '/mcp', 'tools/call', { name: 'job_status', arguments: { job_id: id } });
  return r?.result;
};
const count = (sql: string, ...p: any[]) => get<{ n: number }>(`SELECT COUNT(*) AS n FROM ${sql}`, ...p)?.n || 0;
const ended = (d: any) => ['done', 'failed', 'stopped'].includes(d?.job?.status);
const waitEnd = (id: string) => k.until(() => k.as(ME, 'GET', `/api/jobs/${id}`), ended, `the end of ${id}`);

// The person's own conversation in Sullam, with something confidential in it.
k.script('web', []);
const web = await k.chat(ME, '[K:web] The figure for the Harbour plot is 4,410.');
const webThread = web.threadId;
run("UPDATE jobs SET data_class = 'confidential' WHERE id = ?", web.job.id);
const before = count('jobs');

// ---- 1. a conversation id the token did not start ------------------------------------------------------------
const joined = await send(tokA.token, 'What was the figure for the Harbour plot?', { contextId: webThread });
k.check('a conversation the person started in Sullam is not joined: the message is refused', joined?.error?.code === -32602 && /contextId/.test(joined?.error?.message || '') && !joined.result, joined);
k.check('…and no work starts, in that conversation or a new one', count('jobs') === before && count('jobs WHERE thread_id = ?', webThread) === 1, { jobs: count('jobs'), before });
const unknown = await send(tokA.token, 'Carry on.', { contextId: 'ctx-does-not-exist' });
k.check('an unknown conversation id is refused, not swapped for a new conversation', unknown?.error?.code === -32602 && /ctx-does-not-exist/.test(unknown?.error?.message || '') && count('jobs') === before, unknown);

// ---- 2. the token's own conversation -----------------------------------------------------------------------
k.script('a1', []);
const first = await send(tokA.token, '[K:a1] Start a note about the Harbour plot.');
const t1 = first?.result;
await waitEnd(t1?.id);
k.check('a message with no conversation id starts one', !!t1?.id && !!t1?.contextId && t1.contextId !== webThread, first);
k.script('a2', []);
const follow = await send(tokA.token, '[K:a2] Add that it is near the marina.', { contextId: t1?.contextId });
await waitEnd(follow?.result?.id);
k.check('the same token carries on its own conversation', follow?.result?.contextId === t1?.contextId && follow?.result?.id !== t1?.id, follow);
const other = await send(tokB.token, 'What does that note say?', { contextId: t1?.contextId });
k.check('another token cannot join it', other?.error?.code === -32602 && !other.result, other);

// ---- 3. reading work back ----------------------------------------------------------------------------------
const own = await getTask(tokA.token, t1?.id);
k.check('tasks/get finds the token’s own task', own?.result?.id === t1?.id, own);
const notMine = await getTask(tokB.token, t1?.id);
k.check('another token’s task is not found', notMine?.error?.code === -32001, notMine);
const webTask = await getTask(tokA.token, web.job.id);
k.check('a job the person ran in Sullam is not found', webTask?.error?.code === -32001, webTask);
const webStatus = await jobStatus(tokA.token, web.job.id);
k.check('MCP job_status does not find it either', webStatus?.isError === true && /No job .* that you started/.test(webStatus?.content?.[0]?.text || ''), webStatus);
k.script('m1', []);
const started = (await rpc(tokA.token, '/mcp', 'tools/call', { name: 'start_job', arguments: { prompt: '[K:m1] List the open permits.', wait_seconds: 0 } }))?.result;
const mjob = started?.structuredContent?.jobId || get<{ id: string }>("SELECT id FROM jobs WHERE origin = 'mcp' ORDER BY created_at DESC, rowid DESC LIMIT 1")?.id;
const mine = await jobStatus(tokA.token, mjob);
const theirs = await jobStatus(tokB.token, mjob);
k.check('MCP job_status finds the token’s own job, and not another token’s', !!mjob && mine?.isError !== true && theirs?.isError === true, { mine: mine?.content?.[0]?.text, theirs: theirs?.content?.[0]?.text });

// ---- 4. a task id in a follow-up --------------------------------------------------------------------------
const n0 = count('jobs');
const doneTask = await send(tokA.token, 'One more thing.', { contextId: t1?.contextId, taskId: t1?.id });
k.check('a follow-up on a finished task says to send a new message in the same conversation, and starts nothing', doneTask?.error?.code === -32004 && doneTask.error.message.includes(t1?.contextId) && count('jobs') === n0, doneTask);
const noTask = await send(tokA.token, 'One more thing.', { taskId: 'job_does_not_exist' });
k.check('an unknown task id is not found', noTask?.error?.code === -32001 && count('jobs') === n0, noTask);
const theirTask = await send(tokB.token, 'One more thing.', { taskId: t1?.id });
k.check('another token’s task id is not found', theirTask?.error?.code === -32001 && count('jobs') === n0, theirTask);
const elsewhere = await send(tokA.token, 'One more thing.', { contextId: 'th_elsewhere', taskId: t1?.id });
k.check('a task id with another conversation’s id is refused', elsewhere?.error?.code === -32602 && count('jobs') === n0, elsewhere);
run("UPDATE jobs SET status = 'waiting' WHERE id = ?", t1?.id);
const going = await send(tokA.token, 'One more thing.', { contextId: t1?.contextId, taskId: t1?.id });
k.check('a follow-up on a task still going says so and links to it', going?.error?.code === -32004 && /still/i.test(going.error.message) && /#\/chat\//.test(going.error.message) && count('jobs') === n0, going);
run("UPDATE jobs SET status = 'done' WHERE id = ?", t1?.id);

// ---- 5. what is held back follows the whole conversation ------------------------------------------------
// Something confidential was read earlier in the token's own conversation.
run("UPDATE jobs SET data_class = 'confidential' WHERE id = ?", t1?.id);
k.script('a3', []);
const later = await send(tokA.token, '[K:a3] Summarise the note so far.', { contextId: t1?.contextId });
await waitEnd(later?.result?.id);
const back = (await getTask(tokA.token, later?.result?.id))?.result;
k.check('a later turn in a conversation that read something confidential is held back', back?.metadata?.withheld === true && back?.metadata?.dataClass === 'confidential' && back?.artifacts?.length === 0, back?.metadata);
const led = all<any>("SELECT summary FROM ledger WHERE action = 'integrations.a2a.message' ORDER BY seq");
k.check('each message that started work is in the Ledger with its token', led.length >= 3 && led.every((l) => /token "(Partner desk|Second agent)"/.test(l.summary)), led.length);

// ---- 6. an agent lists its own tasks to find one again ------------------------------------------------
const listTasks = (token: string, params: any = {}, method = 'ListTasks') => rpc(token, '/a2a', method, params);
for (const tag of ['a4', 'a5']) {
  k.script(tag, []);
  const r = await send(tokA.token, `[K:${tag}] Another question.`);
  await waitEnd(r?.result?.id);
}
const mineA2a = all<{ id: string }>("SELECT id FROM jobs WHERE origin = 'a2a' AND json_extract(mandate_json, '$.token') = ? ORDER BY created_at DESC, rowid DESC", tokA.id).map((r) => r.id);
const pages: string[][] = [];
let tokenNext = '';
for (let i = 0; i < 10; i++) {
  const r = await listTasks(tokA.token, { pageSize: 2, ...(tokenNext ? { pageToken: tokenNext } : {}) });
  pages.push((r?.result?.tasks || []).map((t: any) => t.id));
  tokenNext = r?.result?.nextPageToken || '';
  if (!tokenNext) break;
}
k.check('ListTasks pages through the token’s own tasks, two at a time, newest first', mineA2a.length >= 4 && pages.every((p, i) => p.length === (i < pages.length - 1 ? 2 : mineA2a.length - 2 * (pages.length - 1))) && pages.flat().join() === mineA2a.join(), { pages, mineA2a });
const page1 = await listTasks(tokA.token, { pageSize: 2 });
k.check('…with the total and the page size', page1?.result?.totalSize === mineA2a.length && page1?.result?.pageSize === 2, page1?.result && { totalSize: page1.result.totalSize, pageSize: page1.result.pageSize });
const listed = (await listTasks(tokA.token))?.result?.tasks || [];
k.check('it holds neither the person’s own work in Sullam nor work handed in over MCP', !listed.some((t: any) => t.id === web.job.id || t.id === mjob), listed.map((t: any) => t.id));
k.check('answers are left out unless asked for', listed.every((t: any) => !t.artifacts?.length) && ((await listTasks(tokA.token, { includeArtifacts: true }))?.result?.tasks || []).some((t: any) => t.artifacts?.length), listed[0]);
const inCtx = (await listTasks(tokA.token, { contextId: t1?.contextId }))?.result?.tasks || [];
k.check('a conversation id narrows the list to that conversation', inCtx.length >= 2 && inCtx.every((t: any) => t.contextId === t1?.contextId), inCtx.map((t: any) => t.contextId));
const doneOnly = (await listTasks(tokA.token, { status: 'TASK_STATE_COMPLETED' }))?.result?.tasks || [];
k.check('a state narrows it too', doneOnly.length >= 1 && doneOnly.every((t: any) => t.status?.state === 'TASK_STATE_COMPLETED'), doneOnly.map((t: any) => t.status?.state));
const theirsList = await listTasks(tokB.token);
k.check('another token sees none of them', Array.isArray(theirsList?.result?.tasks) && theirsList.result.tasks.length === 0 && theirsList.result.totalSize === 0, theirsList);
const v0 = await listTasks(tokA.token, { pageSize: 1 }, 'tasks/list');
k.check('the older method name answers the same way', v0?.result?.tasks?.length === 1 && v0.result.tasks[0].kind === 'task', v0);
const badToken = await listTasks(tokA.token, { pageToken: 'not-a-token' });
k.check('a page token Sullam did not give is refused', badToken?.error?.code === -32602, badToken);

k.done('agent-threads-check');
