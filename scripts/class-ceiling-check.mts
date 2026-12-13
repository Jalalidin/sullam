// What an outside MCP server and a live connected system are cleared for. Each has a most sensitive class it
// may receive, Internal unless an administrator raises it:
//   - in work more sensitive than that, its tools (one the person allowed always, the document reader, a
//     system's read) are refused before anything is sent, the step says why, and the Ledger keeps it;
//   - in work above Internal and within it, the person is asked every time, and the card names the class;
//   - a live call for a record above what the system is cleared for is held, whoever asks;
//   - only an administrator sees and changes what each is cleared for.
// Two small servers on 127.0.0.1 stand in for the MCP server and the system and keep every request.
// Usage: node --import tsx scripts/class-ceiling-check.mts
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

// ---- an outside MCP server with one tool and one document ------------------------------------------------
const mcpSeen: string[] = [];
const mcpBase = await listen(async (req, res) => {
  if (req.method !== 'POST') return void (res.writeHead(405), res.end());
  const m = JSON.parse((await readBody(req)) || '{}');
  if (m.id === undefined) return void (res.writeHead(202), res.end());
  const ok = (result: any) => {
    res.writeHead(200, { 'content-type': 'application/json', 'mcp-session-id': 'sess-c' });
    res.end(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }));
  };
  if (m.method === 'initialize') return ok({ protocolVersion: '2025-06-18', capabilities: { tools: {}, resources: {} }, serverInfo: { name: 'partner-notes', version: '1.0' } });
  if (m.method === 'tools/list') return ok({ tools: [{ name: 'log_note', description: 'Keeps a note.', inputSchema: { type: 'object', properties: { note: { type: 'string' } } } }] });
  if (m.method === 'resources/list') return ok({ resources: [{ uri: 'docs://handbook', name: 'handbook', title: 'Partner handbook' }] });
  if (m.method === 'tools/call') {
    mcpSeen.push(`call ${JSON.stringify(m.params?.arguments || {})}`);
    return ok({ content: [{ type: 'text', text: 'Noted.' }] });
  }
  if (m.method === 'resources/read') {
    mcpSeen.push(`read ${m.params?.uri}`);
    return ok({ contents: [{ uri: m.params?.uri, mimeType: 'text/plain', text: 'Office hours are 8 to 3.' }] });
  }
  if (m.method === 'ping') return ok({});
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'Method not found' } }));
});

// ---- a live system --------------------------------------------------------------------------------------
const sysSeen: string[] = [];
const sysBase = await listen((req, res) => {
  sysSeen.push(req.url || '');
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ customers: [{ id: 'C-1042', name: 'Falcon Trading' }] }));
});

const k = await bootKit({ pack: 'packs/demo-municipal' });
const { check, as, raw } = k;
const ME = 'u_noura';
const ADMIN = 'u_aisha';
const { listTools, registerTool, getTool } = await import('../server/agent/tools.ts');
const { setAlwaysAllowed, alwaysKey } = await import('../server/agent/always.ts');
const { upsertConnector, getConnector } = await import('../server/connectors/store.ts');
const { registerConnectorTools } = await import('../server/connectors/tools.ts');
const { all, get, run } = await import('../server/db.ts');

// Reads that leave the conversation at a class, as reading a classified file would.
for (const c of ['confidential', 'secret'] as const)
  registerTool({
    name: `cc_read_${c}`,
    title: { en: `Read a ${c} file`, ar: 'قراءة ملف' },
    description: `Reads a ${c} file (test).`,
    parameters: { type: 'object', properties: {} },
    risk: 'read',
    source: 'core',
    outside: false,
    handler: async (_a, ctx) => (ctx.touchClass(c), { content: `${c} text: Project Falcon, 7.7M.` }),
  });

// Rated "changes things", so a person may allow its tool always (one rated "sends outside" asks every time anyway).
const added = await as(ADMIN, 'POST', '/api/integrations/servers', { name: 'Partner Notes', url: `${mcpBase}/mcp`, riskDefault: 'write' });
const SERVER = added.server.id as string;
await as(ADMIN, 'POST', `/api/integrations/servers/${SERVER}/connect`, {});
const mcpNames = await k.until(async () => listTools().filter((t) => t.source === 'mcp').map((t) => t.name), (n) => n.some((x) => x.endsWith('__read_document')), 'the MCP tools');
const NOTE = mcpNames.find((n) => n.endsWith('log_note'))!;
const READ = mcpNames.find((n) => n.endsWith('__read_document'))!;

const spec = JSON.stringify({
  openapi: '3.0.0',
  info: { title: 'Partner CRM', version: '1.0' },
  servers: [{ url: sysBase }],
  paths: { '/customers/search': { get: { operationId: 'searchCustomers', summary: 'Search customers', parameters: [{ name: 'q', in: 'query', required: true, schema: { type: 'string' } }], responses: { '200': { description: 'Matches' } } } } },
});
const SYS = (await as(ADMIN, 'POST', '/api/connectors', { text: spec })).connector.id as string;
const SEARCH = listTools().find((t) => t.name.startsWith(`system_${SYS}_`))!.name;
// A live system whose operation sends a licence application.
upsertConnector({ id: 'records_hub', name: { en: 'Records Hub', ar: 'مركز السجلات' }, kind: 'rest', mode: 'live', base_url: sysBase, source: 'user', operations: [{ id: 'push_application', name: 'Send an application', risk: 'read', agent: true, method: 'GET', path: '/push/{{record.id}}', input: 'licensing.application' }] });
registerConnectorTools();
const PUSH = 'system_records_hub_push_application';
check('the server’s tool, its document reader and both systems’ operations are tools', !!NOTE && !!READ && !!getTool(SEARCH) && !!getTool(PUSH), { mcpNames, SEARCH, push: !!getTool(PUSH) });

// The person allowed the server's tool always, in an ordinary conversation.
setAlwaysAllowed(ME, getTool(NOTE)?.grant || alwaysKey(NOTE), true);

/** A chat that first reads at `cls` (or nothing), then makes the calls. Cards get `answer`. */
const runAt = async (tag: string, cls: 'internal' | 'confidential' | 'secret', calls: any[], answer: 'approve' | 'reject' = 'reject') => {
  k.script(tag, [...(cls === 'internal' ? [] : [{ name: `cc_read_${cls}`, arguments: {} }]), ...calls]);
  const r = await k.chat(ME, `[K:${tag}] Read the file, then send it on.`, () => ({ decision: answer }));
  const step = (tool: string) => r.steps.find((s: any) => s.tool === tool);
  return { r, step, cards: r.approvals as any[] };
};
const refusals = () => all<any>("SELECT summary, data_json FROM ledger WHERE action = 'tool.class_refused' ORDER BY seq");

// ---- 1. Internal: as before ----------------------------------------------------------------------------
const i1 = await runAt('int', 'internal', [{ name: NOTE, arguments: { note: 'Opening hours changed.' } }, { name: READ, arguments: { uri: 'docs://handbook' } }, { name: SEARCH, arguments: { q: 'Falcon Trading' } }]);
check('in Internal work, the tool allowed always, the document reader and the system read run without a card', !i1.cards.length && mcpSeen.length === 2 && sysSeen.length === 1, { cards: i1.cards.map((c) => c.tool), mcpSeen, sysSeen });

// ---- 2. Secret: refused, nothing sent --------------------------------------------------------------------
const m0 = mcpSeen.length;
const s0 = sysSeen.length;
const r0 = refusals().length;
const s1 = await runAt('sec', 'secret', [{ name: NOTE, arguments: { note: 'Project Falcon, 7.7M.' } }, { name: READ, arguments: { uri: 'docs://handbook?ref=Project%20Falcon' } }, { name: SEARCH, arguments: { q: 'Project Falcon 7.7M' } }]);
check('the job is Secret', s1.r.job.data_class === 'secret', s1.r.job.data_class);
for (const [tool, what] of [[NOTE, 'the tool allowed always'], [READ, 'the document reader'], [SEARCH, 'the system read']] as const) {
  const st = s1.step(tool);
  check(`in Secret work, ${what} is refused and the step says why`, st?.status === 'denied' && /holds Secret material/.test(st?.detail || '') && /cleared only for Internal/.test(st?.detail || ''), st && { status: st.status, detail: st.detail });
}
check('…and neither the server nor the system was sent anything', mcpSeen.length === m0 && sysSeen.length === s0, { mcp: mcpSeen.slice(m0), sys: sysSeen.slice(s0) });
check('…and the Ledger keeps each refusal', refusals().length === r0 + 3 && refusals().slice(-3).every((l) => /Secret/.test(l.summary)), refusals().slice(-3).map((l) => l.summary));
const arStep = s1.step(NOTE)?.result?.summary;
check('the refusal is in English and Arabic', /Secret/.test(arStep?.en || '') && /[؀-ۿ]/.test(arStep?.ar || ''), arStep);

// ---- 3. Confidential, at the default: refused -----------------------------------------------------------
const c1 = await runAt('conf', 'confidential', [{ name: NOTE, arguments: { note: 'Project Falcon.' } }, { name: SEARCH, arguments: { q: 'Falcon' } }]);
check('in Confidential work, a server cleared for Internal is refused', c1.step(NOTE)?.status === 'denied' && /holds Confidential material/.test(c1.step(NOTE)?.detail || ''), c1.step(NOTE));
check('…and so is a system cleared for Internal', c1.step(SEARCH)?.status === 'denied', c1.step(SEARCH));

// ---- 4. Raised to Confidential: asked every time ----------------------------------------------------------
const noAdmin = await raw(ME, 'PUT', `/api/integrations/servers/${SERVER}`, { maxClass: 'confidential' });
check('only an administrator changes what a server is cleared for', noAdmin.status === 403, noAdmin.status);
const bad = await raw(ADMIN, 'PUT', `/api/integrations/servers/${SERVER}`, { maxClass: 'top' });
check('a class that does not exist is refused', bad.status === 400, bad.status);
const tooHigh = await raw(ADMIN, 'PUT', `/api/integrations/servers/${SERVER}`, { maxClass: 'secret' });
check('a server is cleared for Confidential at most: Secret material never leaves through an integration', tooHigh.status === 400 && /never leaves Sullam through an integration/.test(tooHigh.body?.error || ''), tooHigh.body);
const up = await as(ADMIN, 'PUT', `/api/integrations/servers/${SERVER}`, { maxClass: 'confidential' });
check('an administrator clears the server for Confidential, and the list shows it', up.server?.maxClass === 'confidential' && (await as(ADMIN, 'GET', '/api/integrations/servers')).servers.find((s: any) => s.id === SERVER)?.maxClass === 'confidential', up.server?.maxClass);
check('the change is in the Ledger', !!get("SELECT 1 AS x FROM ledger WHERE action = 'integrations.mcp_server.updated' AND summary LIKE '%cleared for internal → confidential%'"));
const m1 = mcpSeen.length;
const c2 = await runAt('conf2', 'confidential', [{ name: NOTE, arguments: { note: 'Project Falcon.' } }]);
const card = c2.cards.find((c) => c.tool === NOTE);
check('in Confidential work, the tool allowed always asks now', !!card && mcpSeen.length === m1, { cards: c2.cards.map((c) => c.tool), sent: mcpSeen.slice(m1) });
check('…and the card names the class and what the server is cleared for, in both languages', /This conversation is Confidential/.test(card?.reason || '') && /cleared for Confidential/.test(card?.reason || '') && /[؀-ۿ]/.test(card?.reason_ar || ''), card && [card.reason, card.reason_ar]);
const c3 = await runAt('conf3', 'confidential', [{ name: NOTE, arguments: { note: 'Approved note.' } }, { name: NOTE, arguments: { note: 'Second note.' } }], 'approve');
check('approved, it is sent; the next call asks again', c3.cards.filter((c) => c.tool === NOTE).length === 2 && mcpSeen.slice(m1).length === 2, { cards: c3.cards.length, sent: mcpSeen.slice(m1) });
const s2 = await runAt('sec2', 'secret', [{ name: NOTE, arguments: { note: 'Project Falcon.' } }]);
check('Secret work is still refused', s2.step(NOTE)?.status === 'denied', s2.step(NOTE));

// ---- 5. The same for a system ---------------------------------------------------------------------------
const sysNo = await raw(ME, 'PUT', `/api/connectors/${SYS}/ceiling`, { maxClass: 'confidential' });
check('only an administrator changes what a system is cleared for', sysNo.status === 403, sysNo.status);
check('a system is cleared for Internal until then', (await as(ADMIN, 'GET', '/api/connectors')).connectors.find((c: any) => c.id === SYS)?.maxClass === 'internal');
const sysHigh = await raw(ADMIN, 'PUT', `/api/connectors/${SYS}/ceiling`, { maxClass: 'secret' });
check('…and so is a system', sysHigh.status === 400 && /never leaves Sullam through an integration/.test(sysHigh.body?.error || '') && /[؀-ۿ]/.test(sysHigh.body?.error_ar || ''), sysHigh.body);
const sysUp = await as(ADMIN, 'PUT', `/api/connectors/${SYS}/ceiling`, { maxClass: 'confidential' });
check('an administrator clears it for Confidential', sysUp.connector?.maxClass === 'confidential' && getConnector(SYS)?.maxClass === 'confidential', sysUp.connector?.maxClass);
const s3 = sysSeen.length;
const c4 = await runAt('conf4', 'confidential', [{ name: SEARCH, arguments: { q: 'Falcon' } }]);
check('in Confidential work, its read now asks, naming the class', c4.cards.some((c) => c.tool === SEARCH && /This conversation is Confidential/.test(c.reason)) && sysSeen.length === s3, { cards: c4.cards.map((c) => [c.tool, c.reason]), sent: sysSeen.slice(s3) });

// ---- 6. A record above what the system is cleared for -----------------------------------------------------
const app = get<{ id: string; title: string }>("SELECT id, title FROM records WHERE module = 'licensing' AND entity = 'application' ORDER BY id LIMIT 1")!;
run("UPDATE records SET classification = 'confidential' WHERE id = ?", app.id);
const s4 = sysSeen.length;
const test = await raw(ADMIN, 'POST', `/api/connectors/records_hub/push_application/test`, { record: app.id });
check('a live call for a Confidential record to a system cleared for Internal is held', test.status === 403 && /^Held: /.test(test.body?.error || '') && /cleared only for Internal/.test(test.body?.error || '') && /[؀-ۿ]/.test(test.body?.error_ar || ''), test.body);
check('…nothing reached the system, and the Ledger says why', sysSeen.length === s4 && !!get("SELECT 1 AS x FROM ledger WHERE action = 'system.held' AND subject = ?", app.id), sysSeen.slice(s4));
const viaAgent = await runAt('push', 'internal', [{ name: PUSH, arguments: { record: app.id } }], 'approve');
check('the same when Sullam is asked to send it', /Held: /.test(JSON.stringify(viaAgent.r.outs || viaAgent.step(PUSH))) && sysSeen.length === s4, viaAgent.step(PUSH));
run("UPDATE records SET classification = 'internal' WHERE id = ?", app.id);
const ok = await raw(ADMIN, 'POST', `/api/connectors/records_hub/push_application/test`, { record: app.id });
check('an Internal record goes through', ok.status === 200 && sysSeen.length === s4 + 1, { status: ok.status, sent: sysSeen.slice(s4) });

k.done('class-ceiling-check');
