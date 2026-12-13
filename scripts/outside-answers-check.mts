// What outside agents are told. A failure inside Sullam is answered with a reference to quote, never its own
// text (which goes to the server log with that reference), over A2A and MCP alike; and a task waiting for a
// person in Sullam is "input required" in both A2A dialects, and can be listed as such.
import { bootKit } from './kit.mts';
import { registerTool } from '../server/agent/tools.ts';

const k = await bootKit();
const { check } = k;
const { run, get } = await import('../server/db.ts');
const ME = 'u_noura';
const ADMIN = 'u_aisha';

registerTool({
  name: 'oa_write',
  title: { en: 'File a test record', ar: 'حفظ سجل تجريبي' },
  description: 'Files a record (test).',
  parameters: { type: 'object', properties: { label: { type: 'string' } } },
  risk: 'write',
  source: 'core',
  preview: (a) => `File record ${a?.label}`,
  handler: async (a) => ({ content: `filed ${a?.label}` }),
});

const tok = await k.as(ADMIN, 'POST', '/api/integrations/tokens', { name: 'Partner desk', scopes: ['mcp', 'a2a'], userId: ME });
const rpc = async (path: string, body: any, headers: Record<string, string> = {}) => {
  const r = await k.app.fetch(new Request(`http://x${path}`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${tok.token}`, ...headers }, body: JSON.stringify(body) }));
  return { status: r.status, body: (await r.json().catch(() => null)) as any };
};
const latest = () => get<{ id: string }>("SELECT id FROM jobs WHERE origin = 'a2a' ORDER BY created_at DESC, rowid DESC LIMIT 1")?.id || '';

// 1. A task waiting for a person.
k.script('oa1', [{ name: 'oa_write', arguments: { label: 'one' } }]);
await rpc('/a2a', { jsonrpc: '2.0', id: 1, method: 'message/send', params: { message: { role: 'user', messageId: 'oa-1', parts: [{ kind: 'text', text: '[K:oa1] File the record.' }] }, configuration: { blocking: false } } });
const jid = latest();
await k.until(() => k.as(ME, 'GET', `/api/jobs/${jid}`), (d: any) => d.approvals.some((a: any) => a.status === 'pending'), 'a card');
const v0 = await rpc('/a2a', { jsonrpc: '2.0', id: 2, method: 'tasks/get', params: { id: jid } });
check('a task waiting for a person is "input-required" (A2A 0.3), with the note and the link', v0.body?.result?.status?.state === 'input-required' && /Waiting for a person/.test(JSON.stringify(v0.body?.result?.status?.message || '')), v0.body);
const v1 = await rpc('/a2a', { jsonrpc: '2.0', id: 3, method: 'GetTask', params: { id: jid } }, { 'a2a-version': '1.0' });
check('…and TASK_STATE_INPUT_REQUIRED (A2A 1.0)', v1.body?.result?.status?.state === 'TASK_STATE_INPUT_REQUIRED', v1.body);
const waitingList = await rpc('/a2a', { jsonrpc: '2.0', id: 4, method: 'tasks/list', params: { status: 'input-required' } });
const workingList = await rpc('/a2a', { jsonrpc: '2.0', id: 5, method: 'tasks/list', params: { status: 'working' } });
const v1List = await rpc('/a2a', { jsonrpc: '2.0', id: 6, method: 'ListTasks', params: { status: 'TASK_STATE_INPUT_REQUIRED' } }, { 'a2a-version': '1.0' });
check(
  'listing by "input-required" finds it in both dialects, and listing by "working" does not',
  (waitingList.body?.result?.tasks || []).some((t: any) => t.id === jid) && (v1List.body?.result?.tasks || []).some((t: any) => t.id === jid) && !(workingList.body?.result?.tasks || []).some((t: any) => t.id === jid),
  { waiting: waitingList.body, working: workingList.body, v1: v1List.body },
);

// 2. A failure inside Sullam: the jobs table is moved away for a moment.
const logged: string[] = [];
const was = console.error;
console.error = (...a: any[]) => void logged.push(a.map((x) => (x instanceof Error ? `${x.message}` : String(x))).join(' '));
run('ALTER TABLE jobs RENAME TO jobs_away');
let a2aFail: any, mcpFail: any;
try {
  a2aFail = await rpc('/a2a', { jsonrpc: '2.0', id: 7, method: 'message/send', params: { message: { role: 'user', messageId: 'oa-2', parts: [{ kind: 'text', text: 'File the record.' }] }, configuration: { blocking: false } } });
  mcpFail = await rpc('/mcp', { jsonrpc: '2.0', id: 8, method: 'tools/call', params: { name: 'start_job', arguments: { prompt: 'File the record.', wait_seconds: 0 } } });
} finally {
  run('ALTER TABLE jobs_away RENAME TO jobs');
  console.error = was;
}
const said = (x: any) => String(x?.body?.error?.message || '');
const refOf = (x: any) => /reference ([a-z0-9]{8})/.exec(said(x))?.[1] || '';
check('over A2A, a failure inside Sullam says only that, with a reference, and none of its own text', a2aFail?.body?.error?.code === -32603 && !!refOf(a2aFail) && !/jobs|table|sql/i.test(said(a2aFail)), a2aFail?.body);
check('over MCP the same', mcpFail?.body?.error?.code === -32603 && !!refOf(mcpFail) && !/jobs|table|sql/i.test(said(mcpFail)), mcpFail?.body);
check('…and the server log has the real failure with each reference', [refOf(a2aFail), refOf(mcpFail)].every((r) => !!r && logged.some((l) => l.includes(r) && /jobs/.test(l))), logged);

// 3. A tool that fails inside, called straight over MCP: its own text stays in the log.
registerTool({
  name: 'oa_broken',
  title: { en: 'A broken test lookup', ar: 'بحث تجريبي معطّل' },
  description: 'Looks something up (test).',
  parameters: { type: 'object', properties: {} },
  risk: 'read',
  source: 'core',
  handler: async () => {
    throw new TypeError("Cannot read properties of undefined (reading 'rows') at /srv/sullam/server/lookup.ts:41");
  },
});
const plain = await rpc('/mcp', { jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'oa_broken', arguments: {} } });
const toolText = String(plain.body?.result?.content?.[0]?.text || '');
check('a tool that fails inside Sullam tells the outside agent only that, with a reference', /^The tool failed: Internal error in Sullam \(reference [a-z0-9]{8}\)/.test(toolText) && !/srv|lookup\.ts|properties/.test(toolText), plain.body);

await k.done('outside-answers-check');
