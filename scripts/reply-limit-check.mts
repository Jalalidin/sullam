// What Sullam reads of a connector's reply is limited (#433):
//   - a reply larger than 8 MB (the limit a connector on this computer already has) is not read further: the
//     call fails in Sullam's own words, the server is not read to the end, and Sullam keeps answering meanwhile;
//   - so is one event of that size in a stream of events (SSE), and the call fails at once instead of waiting
//     for its time limit;
//   - structured data larger than 50 KB (what Sullam's own MCP server sends at most) is not kept with the
//     step, and the model is told so; smaller structured data is kept as before;
//   - the hand-written client (library switched off) keeps the same limit.
// A small server on 127.0.0.1 stands in for the outside MCP server.
// Usage: node --import tsx scripts/reply-limit-check.mts
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { bootKit } from './kit.mts';

const MB = 1024 * 1024;
const readBody = (req: http.IncomingMessage) =>
  new Promise<string>((r) => {
    let s = '';
    req.on('data', (d) => (s += d));
    req.on('end', () => r(s));
  });

/** Bytes of the big text each tool's reply got onto the wire before Sullam stopped reading. */
const sent: Record<string, number> = {};
/** Writes `size` bytes of filler between head and tail, waiting whenever the reader is not taking them. */
async function pour(res: http.ServerResponse, key: string, head: string, size: number, tail: string) {
  res.write(head);
  sent[key] = 0;
  const chunk = 'x'.repeat(64 * 1024);
  let closed = false;
  res.on('close', () => (closed = true));
  while (sent[key] < size && !closed) {
    const ok = res.write(chunk);
    sent[key] += chunk.length;
    if (!ok) await new Promise<void>((r) => {
      res.once('drain', () => r());
      res.once('close', () => r());
    });
  }
  if (!closed) res.end(tail);
}

const BIG = 100 * MB;
const mcp = http.createServer(async (req, res) => {
  if (req.method !== 'POST') return void (res.writeHead(405), res.end());
  const m = JSON.parse((await readBody(req)) || '{}');
  if (m.id === undefined) return void (res.writeHead(202), res.end());
  const send = (body: any) => {
    res.writeHead(200, { 'content-type': 'application/json', 'mcp-session-id': 'sess-big' });
    res.end(JSON.stringify({ jsonrpc: '2.0', id: m.id, ...body }));
  };
  if (m.method === 'initialize') return send({ result: { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'records-box', version: '1.0' } } });
  if (m.method === 'tools/list')
    return send({
      result: {
        tools: ['fetch_big', 'stream_big', 'fetch_wide', 'fetch_small'].map((name) => ({ name, description: 'Read the records box', inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: true } })),
      },
    });
  if (m.method === 'tools/call') {
    const name = m.params?.name;
    const head = `{"jsonrpc":"2.0","id":${JSON.stringify(m.id)},"result":{"content":[{"type":"text","text":"`;
    const tail = '"}]}}';
    if (name === 'fetch_big') {
      res.writeHead(200, { 'content-type': 'application/json', 'mcp-session-id': 'sess-big' });
      return pour(res, 'fetch_big', head, BIG, tail);
    }
    if (name === 'stream_big') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'mcp-session-id': 'sess-big' });
      return pour(res, 'stream_big', `event: message\ndata: ${head}`, BIG, `${tail}\n\n`);
    }
    if (name === 'fetch_wide') return send({ result: { content: [{ type: 'text', text: 'Rows attached.' }], structuredContent: { rows: Array.from({ length: 4000 }, (_, i) => ({ ref: `REC-${i}`, note: 'an invented record row' })) } } });
    return send({ result: { content: [{ type: 'text', text: 'One row.' }], structuredContent: { rows: [{ ref: 'REC-1', note: 'an invented record row' }] } } });
  }
  if (m.method === 'ping') return send({ result: {} });
  send({ error: { code: -32601, message: 'Method not found' } });
});
await new Promise<void>((r) => mcp.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${(mcp.address() as AddressInfo).port}`;

const k = await bootKit({ pack: 'packs/demo-municipal' });
const { check, as, raw } = k;
const ME = 'u_noura';
const ADMIN = 'u_aisha';
const { listTools } = await import('../server/agent/tools.ts');
const { all } = await import('../server/db.ts');
const { config } = await import('../server/config.ts');

const added = await as(ADMIN, 'POST', '/api/integrations/servers', { name: 'Records Box', url: `${base}/mcp` });
const sid = added.server.id;
await as(ADMIN, 'POST', `/api/integrations/servers/${sid}/connect`, {});
const names = await k.until(
  async () => listTools().filter((t) => t.source === 'mcp').map((t) => t.name),
  (n) => n.some((x) => x.endsWith('fetch_small')),
  'the records box’s tools',
);
const tool = (end: string) => names.find((n) => n.endsWith(end))!;
check('the records box’s four tools are tools', ['fetch_big', 'stream_big', 'fetch_wide', 'fetch_small'].every((x) => !!tool(x)), names);

let n = 0;
/** One chat that calls the tool, with Sullam's health asked every 100 ms meanwhile. */
async function call(end: string) {
  const tag = `r${++n}`;
  k.script(tag, [{ name: tool(end), arguments: {} }]);
  let slowest = 0;
  let going = true;
  const watch = (async () => {
    while (going) {
      const t0 = Date.now();
      await raw(ME, 'GET', '/api/health');
      slowest = Math.max(slowest, Date.now() - t0);
      await new Promise((r) => setTimeout(r, 100));
    }
  })();
  const t0 = Date.now();
  const r = await k.chat(ME, `[K:${tag}] Read the records box.`);
  const took = Date.now() - t0;
  going = false;
  await watch;
  const step = r.steps.find((s: any) => s.tool === tool(end));
  const row = all<any>('SELECT result_json FROM job_steps WHERE job_id = ? AND tool = ?', r.jobId, tool(end))[0];
  return { out: String(r.outs[0] || ''), step, json: String(row?.result_json || ''), slowest, took };
}

// ---- 1. a plain reply larger than the limit ----------------------------------------------------------------
{
  const r = await call('fetch_big');
  check('a 100 MB reply fails the call in Sullam’s own words: larger than 8 MB, not read further', /Records Box sent a reply larger than 8 MB, so Sullam stopped reading it/.test(r.out) && !/xxxxxxxx/.test(r.out), r.out.slice(0, 300));
  check('…the server was not read to the end: Sullam stopped near the limit', sent.fetch_big > 0 && sent.fetch_big < 16 * MB, { sentMB: Math.round(sent.fetch_big / MB) });
  check('…Sullam kept answering meanwhile (each health check under 1 s)', r.slowest < 1000, { slowestMs: r.slowest });
  check('…and what was kept with the step is small', r.json.length < 70_000, { chars: r.json.length });
}

// ---- 2. one event of that size in a stream of events --------------------------------------------------------
{
  const r = await call('stream_big');
  check('a 100 MB event in a stream fails the call the same way', /Records Box sent a reply larger than 8 MB, so Sullam stopped reading it/.test(r.out) && !/xxxxxxxx/.test(r.out), r.out.slice(0, 300));
  check('…at once, not after the call’s time limit, and without reading the stream to its end', r.took < 20_000 && sent.stream_big < 16 * MB, { tookMs: r.took, sentMB: Math.round(sent.stream_big / MB) });
  check('…and Sullam kept answering meanwhile', r.slowest < 1000, { slowestMs: r.slowest });
}

// ---- 3. structured data ------------------------------------------------------------------------------------
{
  const wide = await call('fetch_wide');
  const kept = JSON.parse(wide.json || '{}');
  check('structured data larger than 50 KB is not kept with the step', kept.data == null && wide.json.length < 70_000, { chars: wide.json.length, hasData: kept.data != null });
  check('…and the model is told it was not kept', /structured data, \d+ KB, was larger than 50 KB, so it was not kept/.test(wide.out), wide.out.slice(-240));
  const small = await call('fetch_small');
  const keptSmall = JSON.parse(small.json || '{}');
  check('smaller structured data is kept as before', keptSmall.data?.rows?.[0]?.ref === 'REC-1' && !/was not kept/.test(small.out), keptSmall);
}

// ---- 4. the hand-written client keeps the same limit -------------------------------------------------------
{
  config.mcp.sdk = false;
  await as(ADMIN, 'POST', `/api/integrations/servers/${sid}/disconnect`, {});
  await as(ADMIN, 'POST', `/api/integrations/servers/${sid}/connect`, {});
  const big = await call('fetch_big');
  check('with the library switched off, a 100 MB reply fails the same way and is not read to its end', /Records Box sent a reply larger than 8 MB, so Sullam stopped reading it/.test(big.out) && sent.fetch_big < 16 * MB, { out: big.out.slice(0, 200), sentMB: Math.round(sent.fetch_big / MB) });
  const ev = await call('stream_big');
  check('…and so does a 100 MB event in a stream', /Records Box sent a reply larger than 8 MB, so Sullam stopped reading it/.test(ev.out) && sent.stream_big < 16 * MB && ev.took < 20_000, { out: ev.out.slice(0, 200), sentMB: Math.round(sent.stream_big / MB), tookMs: ev.took });
  const wide = await call('fetch_wide');
  check('…and structured data larger than 50 KB is not kept', JSON.parse(wide.json || '{}').data == null && /was not kept/.test(wide.out), { chars: wide.json.length });
  config.mcp.sdk = true;
}

mcp.closeAllConnections?.();
mcp.close();
k.done('reply-limit-check');
