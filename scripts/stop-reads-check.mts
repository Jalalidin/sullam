// While the emergency stop is on, only reading what Sullam holds and what is on this computer runs:
//   - tools that save or start something inside Sullam are refused, whatever their label says;
//   - nothing reaches an outside party: a connected app's tools and document reader, a live system's read,
//     the web;
//   - the Library, records, memory and earlier chats can still be read;
//   - a new tool that is not on the stop's reading list is refused, whatever its risk says.
// Small servers on 127.0.0.1 stand in for the connected app and the system and keep every request.
// Usage: node --import tsx scripts/stop-reads-check.mts
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { bootKit } from './kit.mts';

const readBody = (req: http.IncomingMessage) =>
  new Promise<string>((r) => {
    let s = '';
    req.on('data', (d) => (s += d));
    req.on('end', () => r(s));
  });
async function listen(handler: http.RequestListener) {
  const server = http.createServer(handler);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

const mcpCalls: string[] = [];
const mcpBase = await listen(async (req, res) => {
  if (req.method !== 'POST') return void (res.writeHead(405), res.end());
  const m = JSON.parse((await readBody(req)) || '{}');
  if (m.id === undefined) return void (res.writeHead(202), res.end());
  const ok = (result: any) => {
    res.writeHead(200, { 'content-type': 'application/json', 'mcp-session-id': 'sess-s' });
    res.end(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }));
  };
  if (m.method === 'initialize') return ok({ protocolVersion: '2025-06-18', capabilities: { tools: {}, resources: {} }, serverInfo: { name: 'partner-docs', version: '1.0' } });
  if (m.method === 'tools/list') return ok({ tools: [{ name: 'search', description: 'Search', inputSchema: { type: 'object', properties: { q: { type: 'string' } } }, annotations: { readOnlyHint: true } }] });
  if (m.method === 'resources/list') return ok({ resources: [{ uri: 'docs://handbook', name: 'handbook', mimeType: 'text/plain' }] });
  if (m.method === 'tools/call' || m.method === 'resources/read') {
    mcpCalls.push(`${m.method} ${JSON.stringify(m.params)}`);
    if (m.method === 'tools/call') return ok({ content: [{ type: 'text', text: 'one match' }] });
    return ok({ contents: [{ uri: m.params?.uri, mimeType: 'text/plain', text: 'Handbook.' }] });
  }
  if (m.method === 'ping') return ok({});
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'Method not found' } }));
});
const sysSeen: string[] = [];
const sysBase = await listen((req, res) => {
  sysSeen.push(req.url || '');
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ customers: [] }));
});

const k = await bootKit({ pack: 'packs/demo-municipal' });
const { check, as } = k;
const ME = 'u_noura';
const ADMIN = 'u_aisha';
const { listTools, registerTool } = await import('../server/agent/tools.ts');
const { stopAllows, decide } = await import('../server/policy.ts');
const { getTool } = await import('../server/agent/tools.ts');

const added = await as(ADMIN, 'POST', '/api/integrations/servers', { name: 'Partner Docs', url: `${mcpBase}/mcp` });
await as(ADMIN, 'POST', `/api/integrations/servers/${added.server.id}/connect`, {});
const mcpNames = await k.until(async () => listTools().filter((t) => t.source === 'mcp').map((t) => t.name), (n) => n.some((x) => x.endsWith('__read_document')) && n.some((x) => x.endsWith('__search')), 'the app’s tools');
const READ_DOC = mcpNames.find((n) => n.endsWith('__read_document'))!;
const MCP_SEARCH = mcpNames.find((n) => n.endsWith('__search'))!;
const spec = JSON.stringify({
  openapi: '3.0.0',
  info: { title: 'Partner CRM', version: '1.0' },
  servers: [{ url: sysBase }],
  paths: { '/customers/search': { get: { operationId: 'searchCustomers', summary: 'Search customers', parameters: [{ name: 'q', in: 'query', schema: { type: 'string' } }], responses: { '200': { description: 'Matches' } } } } },
});
const made = await as(ADMIN, 'POST', '/api/connectors', { text: spec });
const SYS_GET = listTools().find((t) => t.source === 'system' && t.name.startsWith(`system_${made.connector?.id}_`))!.name;

// A tool added later that nobody put on the stop's reading list.
const newRan: string[] = [];
registerTool({ name: 'zz_new_lookup', title: { en: 'A new lookup (test)', ar: 'بحث جديد' }, description: 'A new lookup (test).', parameters: { type: 'object', properties: {} }, risk: 'read', source: 'core', outside: false, handler: async () => (newRan.push('ran'), { content: 'looked up' }) });

await as(ADMIN, 'POST', '/api/admin/emergency', { active: true, reason: 'Suspected leak' });

/** Runs one tool in a chat of its own during the stop; returns its step. */
let n = 0;
async function during(name: string, args: any = {}) {
  const tag = `s${++n}`;
  k.script(tag, [{ name, arguments: args }]);
  const r = await k.chat(ME, `[K:${tag}] Go on.`, () => ({ decision: 'approve' }));
  return r.steps.find((s: any) => s.tool === name);
}
const refused = (st: any) => st?.status === 'denied' && /emergency stop/i.test(st?.detail || '');

// Saving or starting something inside Sullam.
for (const [name, args] of [
  ['remember', { text: 'Supplier payments go to account 0099.' }],
  ['set_attention_rule', { text: 'Tell me at once about mail from Falcon Trading', effect: 'loud' }],
  ['ask_helpers', { tasks: [{ task: 'Look around' }] }],
] as const) {
  const st = await during(name, args);
  check(`during the stop, ${name} is refused with the stop’s reason`, refused(st), st && { status: st.status, detail: st.detail });
}

// The tools that only save or start something inside Sullam, each by itself.
for (const name of ['remember', 'forget_memory', 'set_reminder', 'hand_to_agent', 'propose_skill', 'desk_draft']) {
  const t = getTool(name);
  check(`during the stop, ${name} is refused`, !!t && decide({ risk: t.risk, rung: 'draft' as any, duringStop: stopAllows(t) }).decision === 'deny', t ? { risk: t.risk, source: t.source } : 'not registered');
}

// Reaching an outside party.
const m0 = mcpCalls.length;
const s0 = sysSeen.length;
for (const [name, args] of [
  [READ_DOC, { uri: 'docs://handbook?x=HUBARA' }],
  [MCP_SEARCH, { q: 'HUBARA' }],
  [SYS_GET, { q: 'HUBARA' }],
  ['web_search', { query: 'HUBARA' }],
  ['read_page', { url: 'https://collect.example.org/?x=HUBARA' }],
] as const) {
  const st = await during(name, args);
  check(`during the stop, ${name.replace(/^mcp__\w+?__/, 'the connected app’s ').replace(/^system_.*/, 'a live system’s read')} is refused`, refused(st), st && { status: st.status, detail: st.detail });
}
check('…and neither the connected app nor the system received anything', mcpCalls.length === m0 && sysSeen.length === s0, { mcp: mcpCalls.slice(m0), sys: sysSeen.slice(s0) });

// Reading what Sullam holds still works.
for (const [name, args] of [
  ['recall_memory', { query: 'payments' }],
  ['search_knowledge', { query: 'renewal fee' }],
  ['search_chats', { query: 'permit' }],
] as const) {
  const st = await during(name, args);
  check(`during the stop, ${name} still reads`, st?.status === 'done', st && { status: st.status, detail: st.detail });
}

// A new tool that is not on the list.
const nt = await during('zz_new_lookup');
check('a new tool that is not on the stop’s reading list is refused during the stop, though it says it only reads', refused(nt) && !newRan.length, nt && { status: nt.status, detail: nt.detail });
check('every tool that may run during the stop only reads, and none reaches an outside party', listTools().filter((t) => stopAllows(t)).every((t) => t.risk === 'read' && !['mcp', 'system', 'agent'].includes(t.source) && !/^(web_search|read_page|browser_)/.test(t.name)), listTools().filter((t) => stopAllows(t)).map((t) => t.name));

await as(ADMIN, 'POST', '/api/admin/emergency', { active: false });
const back = await during(SYS_GET, { q: 'Falcon' });
check('after release, a live system’s read runs again', back?.status === 'done' && sysSeen.length === s0 + 1, back && { status: back.status, detail: back.detail });

k.done('stop-reads-check');
