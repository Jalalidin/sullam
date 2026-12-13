// A request an outside agent sends again is the same request (#83): over A2A the message's messageId, over
// MCP start_job's request_id, names it for 24 hours, per token. Sent again, it answers with the task it
// started (a retry after the agent stopped waiting included) and starts nothing new; the Ledger says it came
// again. A different id is new work; the same id with other words is refused; two at once start one job;
// another token's id is its own.
import { bootKit } from './kit.mts';
import { registerTool } from '../server/agent/tools.ts';

const k = await bootKit();
const { check } = k;
const { all } = await import('../server/db.ts');
const ME = 'u_noura';
const ADMIN = 'u_aisha';

registerTool({
  name: 'rp_write',
  title: { en: 'File a test record', ar: 'حفظ سجل تجريبي' },
  description: 'Files a record (test).',
  parameters: { type: 'object', properties: { label: { type: 'string' } } },
  risk: 'write',
  source: 'core',
  preview: (a) => `File record ${a?.label}`,
  handler: async (a) => ({ content: `filed ${a?.label}` }),
});

const tok = await k.as(ADMIN, 'POST', '/api/integrations/tokens', { name: 'Partner desk', scopes: ['mcp', 'a2a'], userId: ME });
const other = await k.as(ADMIN, 'POST', '/api/integrations/tokens', { name: 'Second partner', scopes: ['a2a'], userId: ME });
const rpc = async (path: string, body: any, token = tok.token) => {
  const r = await k.app.fetch(new Request(`http://x${path}`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${token}` }, body: JSON.stringify(body) }));
  return { status: r.status, body: (await r.json().catch(() => null)) as any };
};
const jobs = (origin: string) => all<{ id: string }>('SELECT id FROM jobs WHERE origin = ? ORDER BY created_at, rowid', origin).map((j) => j.id);
let rid = 0;
const send = (messageId: string, text: string, opts: { token?: string; blocking?: boolean } = {}) =>
  rpc('/a2a', { jsonrpc: '2.0', id: ++rid, method: 'message/send', params: { message: { role: 'user', messageId, parts: [{ kind: 'text', text }] }, configuration: { blocking: opts.blocking ?? false } } }, opts.token);
const taskOf = (r: any) => String(r?.body?.result?.id || '');

// 1. The same message sent again.
k.script('rp1', [{ name: 'rp_write', arguments: { label: 'one' } }]);
const first = await send('rp-1', '[K:rp1] File the record.');
const t1 = taskOf(first);
await k.until(() => k.as(ME, 'GET', `/api/jobs/${t1}`), (d: any) => d.approvals.some((a: any) => a.status === 'pending'), 'a card');
const again = await send('rp-1', '[K:rp1] File the record.');
check('the same messageId sent again answers with the same task', !!t1 && taskOf(again) === t1, { first: first.body, again: again.body });
check('…and starts no second job', jobs('a2a').length === 1, jobs('a2a'));
const led = all<any>("SELECT summary, data_json FROM ledger WHERE action = 'integrations.a2a.message' ORDER BY seq DESC LIMIT 1")[0];
check('…and the Ledger says the message came again and nothing new started', /sent the same message again/.test(led?.summary || '') && JSON.parse(led?.data_json || '{}').repeatOf === t1, led);

// 2. A retry after the agent stopped waiting: the first request is still waiting for its answer.
k.script('rp2', [{ name: 'rp_write', arguments: { label: 'two' } }]);
const before = jobs('a2a').length;
void send('rp-2', '[K:rp2] File the second record.', { blocking: true });
await k.until(async () => jobs('a2a').length, (n) => n === before + 1, 'the second job');
const retry = await send('rp-2', '[K:rp2] File the second record.');
check('a retry while the first request still waits answers with the task it started, and starts nothing', taskOf(retry) === jobs('a2a')[before] && jobs('a2a').length === before + 1, { retry: retry.body, jobs: jobs('a2a') });

// 3. A different messageId is new work; the same one with other words is refused.
k.script('rp3', [{ name: 'rp_write', arguments: { label: 'three' } }]);
const fresh = await send('rp-3', '[K:rp3] File the record.');
check('a different messageId starts its own task', !!taskOf(fresh) && taskOf(fresh) !== t1 && jobs('a2a').length === before + 2, { fresh: fresh.body });
const clash = await send('rp-1', 'File a different record altogether.');
check('the same messageId with other words is refused, and starts nothing', clash.body?.error?.code === -32602 && /messageId "rp-1" was already used for a different message/.test(clash.body?.error?.message || '') && jobs('a2a').length === before + 2, clash.body);

// 4. Two at once with the same messageId start one job.
k.script('rp4', [{ name: 'rp_write', arguments: { label: 'four' } }]);
const [p, q] = await Promise.all([send('rp-4', '[K:rp4] File the fourth record.'), send('rp-4', '[K:rp4] File the fourth record.')]);
check('the same messageId sent twice at once starts one job, and both answers name it', !!taskOf(p) && taskOf(p) === taskOf(q) && jobs('a2a').length === before + 3, { p: p.body, q: q.body });

// 5. Another token's messageId is its own.
k.script('rp5', [{ name: 'rp_write', arguments: { label: 'five' } }]);
const theirs = await send('rp-1', '[K:rp5] File the record.', { token: other.token });
check('another token using the same messageId starts its own task', !!taskOf(theirs) && taskOf(theirs) !== t1 && jobs('a2a').length === before + 4, theirs.body);

// 6. MCP: start_job's request_id.
const list = await rpc('/mcp', { jsonrpc: '2.0', id: ++rid, method: 'tools/list', params: {} });
const sj = (list.body?.result?.tools || []).find((t: any) => t.name === 'start_job');
check('start_job takes a request_id, and says what sending it again does', sj?.inputSchema?.properties?.request_id?.type === 'string' && /same request_id again within 24 hours/.test(sj?.inputSchema?.properties?.request_id?.description || ''), sj?.inputSchema);
k.script('rp6', [{ name: 'rp_write', arguments: { label: 'six' } }]);
const call = (requestId?: string) => rpc('/mcp', { jsonrpc: '2.0', id: ++rid, method: 'tools/call', params: { name: 'start_job', arguments: { prompt: '[K:rp6] File the sixth record.', wait_seconds: 0, ...(requestId ? { request_id: requestId } : {}) } } });
const m1 = await call('mcp-1');
const m2 = await call('mcp-1');
const jobIdOf = (r: any) => String(r?.body?.result?.structuredContent?.jobId || '');
check('start_job with the same request_id again answers with the same job, and starts nothing', !!jobIdOf(m1) && jobIdOf(m2) === jobIdOf(m1) && jobs('mcp').length === 1 && /already sent with this request_id/.test(m2.body?.result?.content?.[0]?.text || ''), { m1: m1.body?.result, m2: m2.body?.result, jobs: jobs('mcp') });
await call();
check('…and without a request_id each call is new work, as before', jobs('mcp').length === 2, jobs('mcp'));

await k.done('outside-repeat-check');
