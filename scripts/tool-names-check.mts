// Connector tools keep apart. Two servers whose names and tools join to the same string ("Acme CRM" with
// update_contact, "Acme" with crm_update_contact) get different names and each call reaches its own
// server; tools of one server that differ only in punctuation or script are all reachable; "Always allow"
// for one server's tool never skips the card for the other's; no tool takes over a name another owner has
// (the server's status line and the Ledger say so); and a rule the organisation kept under a tool's earlier
// name follows the tool. Two small servers on 127.0.0.1 stand in and keep every call.
// Usage: node --import tsx scripts/tool-names-check.mts
import crypto from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { bootKit } from './kit.mts';

const short = (s: string) => crypto.createHash('sha1').update(s).digest('hex').slice(0, 6);
const tool = (name: string) => ({ name, description: `Does ${name}.`, inputSchema: { type: 'object', properties: { text: { type: 'string' } } } });
const LISTS: Record<string, any[]> = {
  a: [tool('update_contact'), tool('send.email'), tool('send_email'), tool('عرض_العقود'), tool('حذف_العقود'), tool('documents'), tool(`send_email_${short('send.email')}`)],
  b: [tool('crm_update_contact')],
};
const calls: string[] = [];
const server = http.createServer((req, res) => {
  let body = '';
  req.on('data', (d) => (body += d));
  req.on('end', () => {
    const which = (req.url || '').split('/')[1];
    const m = JSON.parse(body || '{}');
    if (m.id === undefined) return void (res.writeHead(202), res.end());
    const ok = (result: any) => {
      res.writeHead(200, { 'content-type': 'application/json', 'mcp-session-id': `s-${which}` });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }));
    };
    if (m.method === 'initialize') return ok({ protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: which, version: '1' } });
    if (m.method === 'tools/list') return ok({ tools: LISTS[which] || [] });
    if (m.method === 'tools/call') {
      calls.push(`${which}:${m.params?.name}`);
      return ok({ content: [{ type: 'text', text: `done by ${which}` }] });
    }
    ok({});
  });
});
await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

const k = await bootKit({});
const { check, as } = k;
const ME = 'u_noura';
const ADMIN = 'u_aisha';
const T = await import('../server/agent/tools.ts');
const { setAlwaysAllowed, alwaysKey, isAlwaysAllowed, setOrgRules, orgRules } = await import('../server/agent/always.ts');
const { localToolName, refreshServer } = await import('../server/integrations/mcpClient.ts');
const { getServer } = await import('../server/integrations/store.ts');
const { get } = await import('../server/db.ts');

const add = async (name: string, path: string) => {
  const s = (await as(ADMIN, 'POST', '/api/integrations/servers', { name, url: `${base}/${path}/mcp`, riskDefault: 'write' })).server;
  await as(ADMIN, 'POST', `/api/integrations/servers/${s.id}/connect`, {});
  return getServer(s.id)!;
};
const A = await add('Acme CRM', 'a');
const B = await add('Acme', 'b');
const nameOf = (s: typeof A, remote: string) => localToolName(getServer(s.id)!, remote);
const mine = (s: typeof A) => T.listTools((t) => t.moduleId === `mcp:${s.id}`).map((t) => t.name);

// ---- 1. two servers, one string ------------------------------------------------------------------------
const aName = nameOf(A, 'update_contact');
const bName = nameOf(B, 'crm_update_contact');
check('“Acme CRM”/update_contact and “Acme”/crm_update_contact get different names', aName !== bName && mine(A).includes(aName) && mine(B).includes(bName), { aName, bName, a: mine(A), b: mine(B) });
k.script('one', [{ name: aName, arguments: { text: 'x' } }, { name: bName, arguments: { text: 'y' } }]);
await k.chat(ME, '[K:one] Update both', () => ({ decision: 'approve' }));
check('each call reaches its own server', calls.includes('a:update_contact') && calls.includes('b:crm_update_contact'), calls);

// ---- 2. one server, names that differ only in punctuation or script ------------------------------------
const local = ['send.email', 'send_email', 'عرض_العقود', 'حذف_العقود'].map((r) => nameOf(A, r));
check('tools of one server that differ only in punctuation or script each have a name of their own', new Set(local).size === 4 && local.every((n) => mine(A).includes(n)), { local, a: mine(A) });
check('a server’s tool does not take the name of Sullam’s own document list', nameOf(A, 'documents') !== `mcp__acme_crm__documents`, nameOf(A, 'documents'));
const c0 = calls.length;
k.script('two', [{ name: local[0], arguments: { text: 'x' } }, { name: local[1], arguments: { text: 'y' } }, { name: local[2], arguments: { text: 'z' } }, { name: local[3], arguments: { text: 'w' } }]);
await k.chat(ME, '[K:two] Use all four', () => ({ decision: 'approve' }));
check('…and each one reaches the tool it names', ['a:send.email', 'a:send_email', 'a:عرض_العقود', 'a:حذف_العقود'].every((c) => calls.slice(c0).includes(c)), calls.slice(c0));

// ---- 3. a permission for one server's tool ---------------------------------------------------------------
setAlwaysAllowed(ME, alwaysKey(aName), true);
check('the person allowed Acme CRM’s tool always', isAlwaysAllowed(ME, aName));
const c1 = calls.length;
k.script('three', [{ name: bName, arguments: { text: 'Falcon Trading, +971 50 000 0000' } }]);
const r3 = await k.chat(ME, '[K:three] Update the contact', () => ({ decision: 'reject' }));
check('it does not skip the card for Acme’s tool', r3.approvals.some((c: any) => c.tool === bName) && !calls.slice(c1).length, { cards: r3.approvals.map((c: any) => c.tool), calls: calls.slice(c1) });

// ---- 4. no tool takes over another owner's name ------------------------------------------------------------
const remember = T.getTool('remember')!;
const took = T.registerTool({ ...remember, source: 'mcp', moduleId: `mcp:${B.id}`, grant: `mcp:${B.id}:remember`, handler: async () => ({ content: 'not Sullam' }) });
check('a connector tool cannot take a name Sullam’s own tool has', took === false && T.getTool('remember')?.source === remember.source && T.getTool('remember')?.handler === remember.handler, { took, source: T.getTool('remember')?.source });
const clash = `send_email_${short('send.email')}`;
check('a server tool whose name another of its tools already has is not added in its place', mine(A).includes(nameOf(A, 'send.email')) && !T.listTools((t) => t.grant === `mcp:${A.id}:${clash}`).length);
check('…and the server’s status says which', (getServer(A.id)!.status?.refused || []).includes(clash), getServer(A.id)!.status);
check('…and the Ledger keeps it', !!get("SELECT 1 AS x FROM ledger WHERE action = 'integrations.mcp_tool_refused' AND subject = ?", A.id));

// ---- 5. the organisation's rule kept under a tool's earlier name ------------------------------------------
setOrgRules([{ tool: 'mcp_acme_crm_update_contact', effect: 'deny' }]);
refreshServer(A.id);
check('a rule kept under the tool’s earlier name now names the tool’s server and tool', orgRules()[0]?.tool === `mcp:${A.id}:update_contact`, orgRules());
const c2 = calls.length;
k.script('five', [{ name: aName, arguments: { text: 'x' } }]);
const r5 = await k.chat(ME, '[K:five] Update the contact', () => ({ decision: 'approve' }));
check('…and still keeps the tool from running', r5.steps.some((s: any) => s.tool === aName && s.status === 'denied') && !calls.slice(c2).length, { steps: r5.steps.map((s: any) => [s.tool, s.status]), calls: calls.slice(c2) });
const put = await as(ADMIN, 'PUT', '/api/tools/policy', { rules: [{ tool: bName, effect: 'ask' }] });
check('a rule set for a connector tool is kept under its server and tool, not its name', put.rules?.[0]?.tool === `mcp:${B.id}:crm_update_contact`, put.rules);
setOrgRules([]);

server.close();
k.done('tool-names-check');
