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

k.done('agent-threads-check');
