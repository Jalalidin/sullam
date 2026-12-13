// Custom headers are kept sealed like tokens (#131): for connectors, model connections and outside agents.
//   - a new header value is not readable in the database or its file;
//   - each one still reads back, and a save that gives no headers keeps them;
//   - headers stored before this change are sealed once at start and keep working, also on the wire.
// Usage: node --import tsx scripts/sealed-headers-check.mts
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { bootKit } from './kit.mts';

const k = await bootKit({ pack: 'packs/demo-municipal' });
const { check } = k;
const { db, get, run, migrate } = await import('../server/db.ts');
const { config } = await import('../server/config.ts');
const { saveServer, getServer } = await import('../server/integrations/store.ts');
const { saveConnection, getConnection } = await import('../server/providers/store.ts');
const { saveAgent, getAgent } = await import('../server/agents/store.ts');

const raw = (table: string, id: string) => get<{ h: string | null }>(`SELECT headers_json AS h FROM ${table} WHERE id = ?`, id)?.h ?? null;

// 1. New values.
const MCP = 'hdr-mcp-Q7r2w9';
const CONN = 'hdr-conn-L4k8z1';
const AGT = 'hdr-agent-T3n6p5';
const srv = saveServer({ name: 'Permits Lookup', url: 'https://permits.example/mcp', headers: { 'X-API-Key': MCP }, createdBy: 'u_aisha' });
const conn = saveConnection({ kind: 'openai-compatible' as any, name: 'Gateway', baseUrl: 'https://models.example/v1', headers: { 'X-API-Key': CONN } } as any);
const agt = saveAgent({ name: 'Archive desk', kind: 'a2a' as any, url: 'https://archive.example/a2a', headers: { 'X-API-Key': AGT }, config: {} as any, residency: 'global-cloud' as any, maxClass: 'internal', desks: [], roles: [], risk: 'write', askFirst: true, timeoutS: 60, description: '' } as any);
const ids = { srv: (srv as any).id ?? srv, conn: (conn as any).id ?? conn, agt: (agt as any).id ?? agt } as Record<string, string>;
check('a connector’s header value is sealed in the database', /^v1:/.test(raw('mcp_servers', ids.srv) || '') && !(raw('mcp_servers', ids.srv) || '').includes(MCP), raw('mcp_servers', ids.srv));
check('…a model connection’s too', /^v1:/.test(raw('connections', ids.conn) || '') && !(raw('connections', ids.conn) || '').includes(CONN), raw('connections', ids.conn));
check('…and an outside agent’s', /^v1:/.test(raw('outside_agents', ids.agt) || '') && !(raw('outside_agents', ids.agt) || '').includes(AGT), raw('outside_agents', ids.agt));
check('each reads back as it was given', getServer(ids.srv)?.headers?.['X-API-Key'] === MCP && (getConnection(ids.conn) as any)?.headers?.['X-API-Key'] === CONN && getAgent(ids.agt)?.headers?.['X-API-Key'] === AGT, {
  srv: getServer(ids.srv)?.headers,
  conn: (getConnection(ids.conn) as any)?.headers,
  agt: getAgent(ids.agt)?.headers,
});
saveServer({ id: ids.srv, name: 'Permits Lookup', url: 'https://permits.example/mcp' });
check('saving a connector without headers keeps its headers', getServer(ids.srv)?.headers?.['X-API-Key'] === MCP, getServer(ids.srv)?.headers);

db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
const file = fs.readFileSync(path.join(config.dataDir, 'sullam.db'));
check('none of the three values is in the database file', ![MCP, CONN, AGT].some((s) => file.includes(Buffer.from(s))), [MCP, CONN, AGT].filter((s) => file.includes(Buffer.from(s))));

// 2. Headers stored before this change: sealed once at start, and they keep working.
const OLD = 'hdr-legacy-W5m1c8';
const seen: string[] = [];
const stand = http.createServer((req, res) => {
  seen.push(String(req.headers['x-api-key'] || ''));
  res.writeHead(404, { 'content-type': 'application/json' });
  res.end('{}');
});
await new Promise<void>((r) => stand.listen(0, '127.0.0.1', () => r()));
const port = (stand.address() as any).port;
const old = saveServer({ name: 'Old Lookup', url: `http://127.0.0.1:${port}/mcp`, createdBy: 'u_aisha' });
const oldId = (old as any).id ?? old;
run('UPDATE mcp_servers SET headers_json = ? WHERE id = ?', JSON.stringify({ 'X-API-Key': OLD }), oldId);
run('UPDATE connections SET headers_json = ? WHERE id = ?', JSON.stringify({ 'X-API-Key': OLD }), ids.conn);
run('UPDATE outside_agents SET headers_json = ? WHERE id = ?', JSON.stringify({ 'X-API-Key': OLD }), ids.agt);
check('(a header stored plainly, as before, still reads)', getServer(oldId)?.headers?.['X-API-Key'] === OLD, getServer(oldId)?.headers);
run("DELETE FROM _migrations WHERE id LIKE 'seal_headers_%'");
migrate();
check('at start, headers stored plainly are sealed, in all three', [raw('mcp_servers', oldId), raw('connections', ids.conn), raw('outside_agents', ids.agt)].every((h) => /^v1:/.test(h || '') && !(h || '').includes(OLD)), [raw('mcp_servers', oldId), raw('connections', ids.conn), raw('outside_agents', ids.agt)]);
check('…and still read the same', getServer(oldId)?.headers?.['X-API-Key'] === OLD && (getConnection(ids.conn) as any)?.headers?.['X-API-Key'] === OLD && getAgent(ids.agt)?.headers?.['X-API-Key'] === OLD);
const { connectServer } = await import('../server/integrations/mcpClient.ts');
await connectServer(oldId).catch(() => null);
check('…and a sealed header still goes with each request to the server', seen.length > 0 && seen.every((s) => s === OLD), seen);
stand.close();

await k.done('sealed-headers-check');
