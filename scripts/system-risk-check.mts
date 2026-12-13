// What each operation of a system connected from its API description is taken to do: reads, changes, or
// reaches people outside. The page shows why ("GET", "its name says it changes something", "from the
// description", "set by an administrator") and an administrator can change it, with a Ledger line naming
// who did and the old and new value. A description fetched from a link may only make an operation stricter
// on its own; one that says an operation only reads is a suggestion until an administrator accepts it. "May
// only read" keeps every operation that changes off, and Sullam gets no tool for it. A connection made
// before keeps the risk it has. A small server on 127.0.0.1 stands in for the system and its description.
// Usage: node --import tsx scripts/system-risk-check.mts
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { bootKit } from './kit.mts';

const seen: string[] = [];
let PORT = 0;
const spec = () => ({
  openapi: '3.0.0',
  info: { title: 'Permits Desk', version: '1.0' },
  servers: [{ url: `http://127.0.0.1:${PORT}` }],
  paths: {
    '/permits': { get: { operationId: 'listPermits', summary: 'List permits', responses: { '200': { description: 'The permits' } } } },
    '/permits/search': { post: { operationId: 'searchPermits', summary: 'Search permits', requestBody: { content: { 'application/json': { schema: { type: 'object', properties: { text: { type: 'string' } } } } } }, responses: { '200': { description: 'Matches' } } } },
    '/permits/lookup': { post: { operationId: 'lookupPermit', summary: 'Look up a permit', 'x-sullam-risk': 'read', requestBody: { content: { 'application/json': { schema: { type: 'object', properties: { ref: { type: 'string' } } } } } }, responses: { '200': { description: 'The permit' } } } },
    '/permits/{ref}/cancel': { get: { operationId: 'cancelPermit', summary: 'Cancel permit', parameters: [{ name: 'ref', in: 'path', required: true, schema: { type: 'string' } }], responses: { '200': { description: 'Cancelled' } } } },
    '/notify': { post: { operationId: 'notifyApplicant', summary: 'Tell the applicant', 'x-sullam-risk': 'external', requestBody: { content: { 'application/json': { schema: { type: 'object', properties: { ref: { type: 'string' } } } } } }, responses: { '200': { description: 'Sent' } } } },
  },
});
const server = http.createServer((req, res) => {
  if (req.url === '/openapi.json') return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(spec()));
  seen.push(`${req.method} ${req.url}`);
  res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ permits: [{ ref: 'P-12', status: 'open' }] }));
});
await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
PORT = (server.address() as AddressInfo).port;
const SPEC_URL = `http://127.0.0.1:${PORT}/openapi.json`;

const k = await bootKit({ pack: 'packs/demo-municipal' });
const { check, as, raw } = k;
const ADMIN = 'u_aisha';
const ME = 'u_noura';
const ar = (s: unknown) => /[؀-ۿ]/.test(String(s || ''));
const op = (list: any[], id: string) => list.find((o: any) => o.id === id);
const ledger = async (action: string) => (((await as(ADMIN, 'GET', '/api/ledger?limit=80')).entries || []) as any[]).filter((e) => e.action === action);
const system = async (id: string) => ((await as(ADMIN, 'GET', '/api/connectors')).connectors as any[]).find((c) => c.id === id);
const { getTool } = await import('../server/agent/tools.ts');

// 1. What the description says, and why.
const fromLink = await as(ADMIN, 'POST', '/api/connectors/discover', { url: SPEC_URL });
check('a GET that only lists is a read, because it is a GET', op(fromLink.operations, 'list_permits')?.risk === 'read' && op(fromLink.operations, 'list_permits')?.riskFrom === 'method', op(fromLink.operations, 'list_permits'));
check('a POST search is taken as a change, because it is a POST', op(fromLink.operations, 'search_permits')?.risk === 'write' && op(fromLink.operations, 'search_permits')?.riskFrom === 'method', op(fromLink.operations, 'search_permits'));
check('a GET whose name says it cancels something is taken as a change', op(fromLink.operations, 'cancel_permit')?.risk === 'write' && op(fromLink.operations, 'cancel_permit')?.riskFrom === 'words', op(fromLink.operations, 'cancel_permit'));
check('a description from a link that calls its own operation a read only suggests it: the operation is a change until accepted', op(fromLink.operations, 'lookup_permit')?.risk === 'write' && op(fromLink.operations, 'lookup_permit')?.riskSuggested === 'read', op(fromLink.operations, 'lookup_permit'));
check('a description may always make an operation stricter', op(fromLink.operations, 'notify_applicant')?.risk === 'external' && op(fromLink.operations, 'notify_applicant')?.riskFrom === 'file', op(fromLink.operations, 'notify_applicant'));
const pasted = await as(ADMIN, 'POST', '/api/connectors/discover', { text: JSON.stringify(spec()) });
check('a description the administrator pasted keeps its own word for an operation', op(pasted.operations, 'lookup_permit')?.risk === 'read' && op(pasted.operations, 'lookup_permit')?.riskFrom === 'file' && !op(pasted.operations, 'lookup_permit')?.riskSuggested, op(pasted.operations, 'lookup_permit'));

// 2. Connected from the link: the search asks, until an administrator marks it as reading.
const made = await as(ADMIN, 'POST', '/api/connectors', { url: SPEC_URL, id: 'permits_desk' });
const tool = (id: string) => op(made.connector.operations, id)?.tool as string;
check('the connection shows each operation with its risk and why', op(made.connector.operations, 'search_permits')?.riskFrom === 'method' && op(made.connector.operations, 'lookup_permit')?.riskSuggested === 'read', made.connector.operations.map((o: any) => [o.id, o.risk, o.riskFrom, o.riskSuggested]));
k.script('srch', [{ name: tool('search_permits'), arguments: { text: 'P-12' } }]);
const before = await k.chat(ME, '[K:srch] Search the permits desk for P-12', () => ({ decision: 'reject' }));
check('before: the POST search waits for a yes', before.approvals.length === 1 && !seen.includes('POST /permits/search'), { approvals: before.approvals.length, seen });
const noOne = await raw(ME, 'PATCH', '/api/connectors/permits_desk', { risk: { search_permits: 'read' } });
check('only an administrator may change what an operation is taken to do', noOne.status === 403, noOne);
const marked = await as(ADMIN, 'PATCH', '/api/connectors/permits_desk', { risk: { search_permits: 'read' } });
check('an administrator marks the search as reading', op(marked.connector.operations, 'search_permits')?.risk === 'read' && op(marked.connector.operations, 'search_permits')?.riskFrom === 'admin', op(marked.connector.operations, 'search_permits'));
const line = (await ledger('system.risk_changed'))[0];
check('the Ledger says who changed it, from what to what', line?.actor === ADMIN && /Search permits/.test(line?.summary || '') && line?.data?.changes?.[0]?.from === 'write' && line?.data?.changes?.[0]?.to === 'read', line);
const after = await k.chat(ME, '[K:srch] Search the permits desk for P-12 again');
check('after: Sullam runs the search without a card', after.approvals.length === 0 && after.steps.some((s: any) => s.tool === tool('search_permits') && s.status === 'done') && seen.includes('POST /permits/search'), { approvals: after.approvals.length, steps: after.steps.map((s: any) => [s.tool, s.status]) });
const tested = await raw(ADMIN, 'POST', '/api/connectors/permits_desk/search_permits/test', { input: { text: 'P-12' } });
check('and the Test box runs it on the live system', tested.status === 200 && tested.body?.ok === true, tested);
const notYet = await raw(ADMIN, 'POST', '/api/connectors/permits_desk/lookup_permit/test', { input: { ref: 'P-12' } });
check('an operation still taken as a change is not run from the Test box on a live system', notYet.status === 409, notYet);

// 3. A suggestion is accepted by an administrator, like any other change.
k.script('look', [{ name: tool('lookup_permit'), arguments: { ref: 'P-12' } }]);
const sug = await k.chat(ME, '[K:look] Look up permit P-12', () => ({ decision: 'reject' }));
check('until it is accepted, the suggested read waits for a yes', sug.approvals.length === 1 && !seen.includes('POST /permits/lookup'), sug.approvals.length);
const accepted = await as(ADMIN, 'PATCH', '/api/connectors/permits_desk', { risk: { lookup_permit: 'read' } });
check('accepting it makes it a read set by an administrator, and the suggestion is gone', op(accepted.connector.operations, 'lookup_permit')?.risk === 'read' && op(accepted.connector.operations, 'lookup_permit')?.riskFrom === 'admin' && !op(accepted.connector.operations, 'lookup_permit')?.riskSuggested, op(accepted.connector.operations, 'lookup_permit'));
const bad = await raw(ADMIN, 'PATCH', '/api/connectors/permits_desk', { risk: { lookup_permit: 'harmless' } });
check('a risk that is not one of the three is refused', bad.status === 400 && ar(bad.body?.error_ar), bad);

// 4. "May only read".
const ro = await as(ADMIN, 'PATCH', '/api/connectors/permits_desk', { readOnly: true });
const changing = ro.connector.operations.filter((o: any) => o.risk !== 'read');
check('with "may only read" on, every operation that changes is off', ro.connector.readOnly === true && changing.length === 2 && changing.every((o: any) => !o.agent), ro.connector.operations.map((o: any) => [o.id, o.risk, o.agent]));
check('and Sullam has no tool for it', !getTool(tool('cancel_permit')) && !getTool(tool('notify_applicant')) && !!getTool(tool('search_permits')));
const on = await raw(ADMIN, 'PATCH', '/api/connectors/permits_desk', { agent: { cancel_permit: true } });
check('an operation that changes cannot be turned on while it is set', on.status === 409 && ar(on.body?.error_ar) && !getTool(tool('cancel_permit')), on);
const flip = await raw(ADMIN, 'PATCH', '/api/connectors/permits_desk', { risk: { cancel_permit: 'read' }, agent: { cancel_permit: true } });
check('marking it as reading is the administrator’s choice, written down, and then it can be used', flip.status === 200 && op(flip.body.connector.operations, 'cancel_permit')?.agent === true && (await ledger('system.risk_changed')).some((e) => /Cancel permit/.test(e.summary)), flip.body?.connector?.operations?.map((o: any) => [o.id, o.risk, o.agent]));
check('the Ledger records "may only read"', (await ledger('system.changed')).some((e) => /may only read/.test(e.summary)));
const lifted = await as(ADMIN, 'PATCH', '/api/connectors/permits_desk', { readOnly: false });
check('lifting it turns nothing on by itself', lifted.connector.readOnly === false && !op(lifted.connector.operations, 'notify_applicant')?.agent);
const second = await as(ADMIN, 'POST', '/api/connectors', { url: SPEC_URL, id: 'permits_view', readOnly: true });
check('a connection can be made read-only from the start, and the Ledger line says so', second.connector.readOnly === true && second.connector.operations.filter((o: any) => o.risk !== 'read').every((o: any) => !o.agent) && (await ledger('system.connected')).some((e) => e.subject === 'permits_view' && /may only read/.test(e.summary)), second.connector.operations.map((o: any) => [o.id, o.risk, o.agent]));
const chosen = await as(ADMIN, 'POST', '/api/connectors', { url: SPEC_URL, id: 'permits_pick', risk: { search_permits: 'read' } });
check('an administrator can set the risk while connecting, and the Ledger line names it', op(chosen.connector.operations, 'search_permits')?.risk === 'read' && op(chosen.connector.operations, 'search_permits')?.riskFrom === 'admin' && (await ledger('system.connected')).some((e) => e.subject === 'permits_pick' && /Search permits/.test(e.summary)), op(chosen.connector.operations, 'search_permits'));

// 5. A connection made before keeps what it has.
const { upsertConnector } = await import('../server/connectors/store.ts');
const { registerConnectorTools } = await import('../server/connectors/tools.ts');
upsertConnector({
  id: 'older_desk', name: 'Older Desk', kind: 'rest', icon: 'plug-zap', mode: 'live', source: 'user', base_url: `http://127.0.0.1:${PORT}`, auth: { type: 'none' },
  operations: [
    { id: 'cancel_permit', name: 'Cancel permit', method: 'GET', path: '/permits/{{input.ref}}/cancel', risk: 'read', agent: true, params: { ref: { type: 'string' } } },
    { id: 'search_permits', name: 'Search permits', method: 'POST', path: '/permits/search', risk: 'read', agent: true, request: { text: '{{input.text}}' }, params: { text: { type: 'string' } } },
  ],
});
registerConnectorTools();
const older = await system('older_desk');
check('a connection made before keeps the risk it has', op(older.operations, 'cancel_permit')?.risk === 'read' && op(older.operations, 'search_permits')?.risk === 'read' && older.readOnly === false, older.operations.map((o: any) => [o.id, o.risk, o.riskFrom]));

server.close();
k.done('system-risk-check');
