// Connecting a system again. A description with the same short name replaces a connection only when the
// administrator says so, the page shows the address it has now beside the new one, and a key typed for one
// address is never sent to another: a new address asks for the key again. Two small servers on 127.0.0.1
// stand in for the system at its first and at its new address and keep every request they receive.
// Usage: node --import tsx scripts/systems-reconnect-check.mts
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { bootKit } from './kit.mts';

interface Seen {
  path: string;
  authorization: string;
  all: string;
}
/** A stand-in system: answers every request with a small JSON object and remembers what it was sent. */
async function capture() {
  const seen: Seen[] = [];
  const server = http.createServer((req, res) => {
    seen.push({ path: req.url || '', authorization: String(req.headers.authorization || ''), all: JSON.stringify(req.headers) });
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ permits: 3 }));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as AddressInfo).port;
  return { seen, port, url: `http://127.0.0.1:${port}`, close: () => server.close() };
}

const k = await bootKit({ pack: 'packs/demo-municipal' });
const { check, as, raw } = k;
const a = await capture();
const b = await capture();

const ADMIN = 'u_aisha';
const OTHER = 'u_sara';
const KEY = 'first-key-typed-for-a';
const KEY2 = 'second-key-typed-for-b';
const ID = 'permits_register';
/** The system's API description, saying where the system is. */
const spec = (server: string, paths?: any) =>
  JSON.stringify({
    openapi: '3.0.0',
    info: { title: 'Permits Register', version: '1.0' },
    servers: [{ url: server }],
    components: { securitySchemes: { key: { type: 'http', scheme: 'bearer' } } },
    paths: paths || { '/permits': { get: { operationId: 'listPermits', summary: 'List permits', responses: { '200': { description: 'The permits' } } } } },
  });
const test = () => raw(ADMIN, 'POST', `/api/connectors/${ID}/list_permits/test`, {});
const system = async () => ((await as(ADMIN, 'GET', '/api/connectors')).connectors as any[]).find((c) => c.id === ID);
const { rawConnector, upsertConnector } = await import('../server/connectors/store.ts');
/** Where the saved connection points. */
const address = () => rawConnector(ID)?.base_url;
const ledger = async (action: string) => (((await as(ADMIN, 'GET', '/api/ledger?limit=60')).entries || []) as any[]).filter((e) => e.action === action);
/** Everything the server at the new address was sent, as text: no key typed for the first address may be in it. */
const sentTo = (s: { seen: Seen[] }) => s.seen.map((x) => x.all).join('\n');

// A second administrator.
const { upsertUser } = await import('../server/auth.ts');
upsertUser({ id: OTHER, name: 'Sara Al Blooshi', roles: ['admin'] });

// 1. The first connection: the key goes to the address it was typed for.
const made = await as(ADMIN, 'POST', '/api/connectors', { text: spec(a.url), key: KEY });
check('a system is connected at its first address with a typed key', made.connector?.id === ID && made.connector?.secret?.typed === true, made);
const t1 = (await test()).body;
check('a test call reaches the first address with that key', t1?.ok === true && a.seen.length === 1 && a.seen[0].authorization === `Bearer ${KEY}`, { t1, seen: a.seen });

// 2. The preview of a description with the same short name: the page is told what is connected now.
const found = await as(OTHER, 'POST', '/api/connectors/discover', { text: spec(b.url) });
check('the preview names the connection it would replace', found.exists === 'user' && found.existing?.id === ID && found.existing?.name?.en === 'Permits Register', found.existing);
check('the preview gives the address it has now beside the new one', found.existing?.baseUrl === a.url && found.baseUrl === b.url && found.existing?.moves === true && found.existing?.key === true, [found.existing, found.baseUrl]);
const same = await as(ADMIN, 'POST', '/api/connectors/discover', { text: spec(a.url) });
check('the same address is not shown as a move', same.existing?.baseUrl === a.url && same.existing?.moves === false, same.existing);

// 3. Replacing a connection needs the administrator to say so.
const r1 = await raw(OTHER, 'POST', '/api/connectors', { text: spec(b.url) });
check('connecting the same short name again without confirming is refused', r1.status === 409 && /already connected/i.test(r1.body?.error || '') && r1.body?.existing?.baseUrl === a.url, r1.body);
check('that refusal is in English and Arabic', /Permits Register/.test(r1.body?.error || '') && /[؀-ۿ]/.test(r1.body?.error_ar || ''), r1.body);
const r1same = await raw(ADMIN, 'POST', '/api/connectors', { text: spec(a.url) });
check('the same holds at the same address', r1same.status === 409 && address() === a.url, r1same.body);

// 4. A new address without a new key: refused, whoever asks, and the key on file goes nowhere.
const r2 = await raw(OTHER, 'POST', '/api/connectors', { text: spec(b.url), replace: true });
check('a move to another port without a new key is refused', r2.status === 409 && r2.body?.error?.includes(a.url) && r2.body?.error?.includes(b.url) && /key/i.test(r2.body?.error || ''), r2.body);
check('the refusal says so in Arabic too', /[؀-ۿ]/.test(r2.body?.error_ar || '') && String(r2.body?.error_ar || '').includes(b.url), r2.body);
const r2host = await raw(ADMIN, 'POST', '/api/connectors', { text: spec(`http://localhost:${a.port}`), replace: true });
check('a move to another host name without a new key is refused', r2host.status === 409 && /key/i.test(r2host.body?.error || ''), r2host.body);
const r2scheme = await raw(ADMIN, 'POST', '/api/connectors', { text: spec(`https://127.0.0.1:${a.port}`), replace: true });
check('a move from http to https without a new key is refused', r2scheme.status === 409 && /key/i.test(r2scheme.body?.error || ''), r2scheme.body);
const r2typed = await raw(OTHER, 'POST', '/api/connectors', { text: spec(a.url), baseUrl: b.url, replace: true });
check('so is an address typed over the one in the description', r2typed.status === 409 && /key/i.test(r2typed.body?.error || ''), r2typed.body);
const still = await system();
check('after the refusals the connection is as it was', address() === a.url && still?.secret?.typed === true, [address(), still?.secret]);
const t2 = (await test()).body;
check('and its calls still go to the first address', t2?.ok === true && a.seen.length === 2 && a.seen[1].authorization === `Bearer ${KEY}`, { t2, seen: a.seen });
check('the new address has been sent nothing', b.seen.length === 0, b.seen);

// 5. The same address: the key on file is kept, once the administrator confirms.
const again = await raw(ADMIN, 'POST', '/api/connectors', { text: spec(a.url), replace: true });
check('connecting again at the same address keeps the key on file', again.status === 200 && again.body?.connector?.secret?.typed === true, again.body);
const t3 = (await test()).body;
check('and its calls carry that key to the same address', t3?.ok === true && a.seen.length === 3 && a.seen[2].authorization === `Bearer ${KEY}`, { t3, seen: a.seen });
const led1 = (await ledger('system.reconnected'))[0];
check('the Ledger entry lists the address before and after', !!led1 && led1.data?.oldHost === `127.0.0.1:${a.port}` && led1.data?.newHost === `127.0.0.1:${a.port}` && led1.data?.moved === false && led1.data?.keyTyped === false && led1.summary.includes(`127.0.0.1:${a.port}`), led1);

// 6. A stored definition that points somewhere else (a restored copy, an edited file): the key stays home.
const kept = rawConnector(ID);
upsertConnector({ ...kept, base_url: b.url });
const t4 = (await test()).body;
check('a key is not sent to an address it was not typed for, even if the stored address changes', t4?.ok === false && /key/i.test(t4?.error || '') && b.seen.length === 0, { t4, seen: b.seen });
// A connection made before keys remembered their address: the address it has is the one the key belongs to.
const { sealed_for: _for, ...oldAuth } = kept.auth;
upsertConnector({ ...kept, auth: oldAuth });
const r3 = await raw(OTHER, 'POST', '/api/connectors', { text: spec(b.url), replace: true });
check('an older connection is held to the address it has', r3.status === 409 && /key/i.test(r3.body?.error || '') && b.seen.length === 0, r3.body);
upsertConnector(kept);

// 7. A new address with a new key: the new key goes there, the first key never does.
const moved = await raw(OTHER, 'POST', '/api/connectors', { text: spec(b.url), key: KEY2, replace: true });
check('a move with a new key is accepted', moved.status === 200 && address() === b.url, moved.body);
const t6 = (await test()).body;
check('calls reach the new address with the new key', t6?.ok === true && b.seen.length === 1 && b.seen[0].authorization === `Bearer ${KEY2}`, { t6, seen: b.seen });
check('the key typed for the first address was never sent to the new one', b.seen.length > 0 && !sentTo(b).includes(KEY) && a.seen.every((x) => x.authorization === `Bearer ${KEY}`), b.seen);
const led2 = (await ledger('system.reconnected'))[0];
check('the Ledger entry lists the old and the new host, and that a key was typed', !!led2 && led2.data?.oldHost === `127.0.0.1:${a.port}` && led2.data?.newHost === `127.0.0.1:${b.port}` && led2.data?.moved === true && led2.data?.keyTyped === true && led2.summary.includes(`127.0.0.1:${a.port}`) && led2.summary.includes(`127.0.0.1:${b.port}`) && /Sara Al Blooshi/.test(led2.summary), led2);
check('no Ledger entry holds a key', !JSON.stringify(await ledger('system.reconnected')).includes(KEY) && !JSON.stringify(await ledger('system.reconnected')).includes(KEY2));

// 8. An operation is only called under the system's own address. The addresses here are invented, so the
// place the server sends from is replaced for them and keeps what it was handed.
const realFetch = globalThis.fetch;
const handed: { url: string; authorization: string }[] = [];
globalThis.fetch = (async (input: any, init?: any) => {
  const url = String(typeof input === 'string' || input instanceof URL ? input : input.url);
  if (!new URL(url).hostname.endsWith('.example')) return realFetch(input, init);
  handed.push({ url, authorization: String(new Headers(init?.headers).get('authorization') || '') });
  return new Response(JSON.stringify({ files: 2 }), { headers: { 'content-type': 'application/json' } });
}) as typeof fetch;
const op = (id: string) => ({ get: { operationId: id, summary: id, responses: { '200': { description: 'ok' } } } });
const archive = JSON.stringify({
  openapi: '3.0.0',
  info: { title: 'Licence Archive', version: '1.0' },
  servers: [{ url: 'https://archive.example' }],
  components: { securitySchemes: { key: { type: 'http', scheme: 'bearer' } } },
  paths: { '/files': op('listFiles'), '.elsewhere.example/files': op('otherFiles') },
});
await as(ADMIN, 'POST', '/api/connectors', { text: archive, key: KEY });
const inside = (await raw(ADMIN, 'POST', '/api/connectors/licence_archive/list_files/test', {})).body;
check('an operation under the system’s own address is called with the key', inside?.ok === true && handed.length === 1 && handed[0].url === 'https://archive.example/files' && handed[0].authorization === `Bearer ${KEY}`, { inside, handed });
const outside = (await raw(ADMIN, 'POST', '/api/connectors/licence_archive/other_files/test', {})).body;
check('an operation whose address is not under the system’s own is not called', outside?.ok === false && /own address/i.test(outside?.error || '') && handed.length === 1, { outside, handed });
globalThis.fetch = realFetch;

a.close();
b.close();
k.done('systems-reconnect-check');
