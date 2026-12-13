// What an outside agent sends is taken whole or refused, never cut or dropped (#821):
//   - a request over 8,000 characters is refused with the limit and the length received, over A2A and MCP,
//     and no work starts; one at the limit is kept whole;
//   - a file part (A2A 1.0 raw or url, 0.3 kind "file") or a part of a media type Sullam does not read is
//     refused naming the part, not dropped;
//   - a data part is kept whole as JSON, or refused when it does not fit;
//   - the limit is written in the agent card, the MCP tool's schema and the token page.
import fs from 'node:fs';
import { bootKit } from './kit.mts';

const k = await bootKit();
const { check } = k;
const { get } = await import('../server/db.ts');
const ME = 'u_noura';
const ADMIN = 'u_aisha';

const tok = await k.as(ADMIN, 'POST', '/api/integrations/tokens', { name: 'Records agency', scopes: ['mcp', 'a2a'], userId: ME });
const rpc = async (path: string, body: any, headers: Record<string, string> = {}) => {
  const r = await k.app.fetch(new Request(`http://x${path}`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${tok.token}`, ...headers }, body: JSON.stringify(body) }));
  return { status: r.status, body: (await r.json().catch(() => null)) as any };
};
const jobs = (origin: string) => get<{ n: number }>('SELECT COUNT(*) AS n FROM jobs WHERE origin = ?', origin)?.n ?? 0;
const latestPrompt = (origin: string) => get<{ prompt: string }>('SELECT prompt FROM jobs WHERE origin = ? ORDER BY created_at DESC, rowid DESC LIMIT 1', origin)?.prompt ?? '';
let n = 0;
const send = (parts: any[], v1 = true) =>
  rpc('/a2a', { jsonrpc: '2.0', id: ++n, method: v1 ? 'SendMessage' : 'message/send', params: { message: { role: v1 ? 'ROLE_USER' : 'user', messageId: `ol-${n}`, parts }, configuration: { blocking: false, returnImmediately: true } } }, v1 ? { 'a2a-version': '1.0' } : {});
const text = (t: string, v1 = true) => (v1 ? { text: t } : { kind: 'text', text: t });
const AR = 'نرجو مراجعة طلب الترخيص المرفق والرد على المتعامل خلال خمسة أيام عمل. ';
const long = (len: number) => AR.repeat(Math.ceil(len / AR.length)).slice(0, len - 1) + '.';

// 1. Length.
let before = jobs('a2a');
const over = await send([text(long(9000))]);
check('over A2A, a request of 9,000 characters is refused, with the limit and the length received', !!over.body?.error && /8,000/.test(over.body.error.message) && over.body.error.data?.limit === 8000 && over.body.error.data?.received === 9000, over.body);
check('…and no work starts', jobs('a2a') === before, { before, after: jobs('a2a') });
const at = await send([text(long(8000))]);
check('one of exactly 8,000 characters is taken, and kept whole', !at.body?.error && latestPrompt('a2a').length === 8000, { err: at.body?.error, len: latestPrompt('a2a').length });

before = jobs('mcp');
const mcpOver = await rpc('/mcp', { jsonrpc: '2.0', id: ++n, method: 'tools/call', params: { name: 'start_job', arguments: { prompt: long(9000), wait_seconds: 0 } } });
check('over MCP, the same request is refused as a tool error with the same sentence, and no work starts', mcpOver.body?.result?.isError === true && /8,000/.test(mcpOver.body?.result?.content?.[0]?.text || '') && jobs('mcp') === before, mcpOver.body);
const list = await rpc('/mcp', { jsonrpc: '2.0', id: ++n, method: 'tools/list', params: {} });
const sj = (list.body?.result?.tools || []).find((t: any) => t.name === 'start_job');
check('the MCP tool says the limit: maxLength on prompt, and in its description', sj?.inputSchema?.properties?.prompt?.maxLength === 8000 && /8,000 characters/.test(sj?.description || ''), sj);

// 2. Parts Sullam does not read.
before = jobs('a2a');
const raw = await send([text('لخّص الملف المرفق'), { raw: Buffer.from('%PDF-1.4 test').toString('base64'), mediaType: 'application/pdf', filename: 'permit.pdf' }]);
check('a file part sent as bytes is refused with the content-type error, naming the part', raw.body?.error?.code === -32005 && /part 2/i.test(raw.body.error.message) && /application\/pdf/.test(raw.body.error.message), raw.body);
const url = await send([text('Summarise this.'), { url: 'https://records.example/a.pdf', mediaType: 'application/pdf' }]);
check('…and so is a file part sent as an address', url.body?.error?.code === -32005, url.body);
const old = await send([text('Summarise this.', false), { kind: 'file', file: { uri: 'https://records.example/a.pdf', mimeType: 'application/pdf' } }], false);
check('…and an A2A 0.3 file part', old.body?.error?.code === -32005, old.body);
const html = await send([{ text: '<p>Hello</p>', mediaType: 'text/html' }]);
check('…and a part of a media type Sullam does not read', html.body?.error?.code === -32005 && /text\/html/.test(html.body.error.message), html.body);
check('none of them started work', jobs('a2a') === before, { before, after: jobs('a2a') });

// 3. Data parts: whole, or refused.
const rows = Array.from({ length: 30 }, (_, i) => ({ plot: `P-${i + 1}`, area: 400 + i, owner: 'Fairview Holdings' }));
const small = await send([text('Check these plots.'), { data: { rows } }]);
const stored = latestPrompt('a2a');
const block = /```json\n([\s\S]*)\n```/.exec(stored)?.[1] || '';
let parsed: any = null;
try {
  parsed = JSON.parse(block);
} catch {}
check('a data part that fits is kept whole, as JSON that still parses', !small.body?.error && parsed?.rows?.length === 30, { err: small.body?.error, tail: stored.slice(-80) });
before = jobs('a2a');
const big = await send([text('Check these plots.'), { data: { rows: Array.from({ length: 800 }, (_, i) => ({ plot: `P-${i + 1}`, area: 400 + i, owner: 'Fairview Holdings' })) } }]);
check('one that does not fit is refused, not cut in the middle, and no work starts', !!big.body?.error && /8,000/.test(big.body.error.message) && jobs('a2a') === before, big.body?.error);

// 4. Where the limit is written.
const card = await (await k.app.fetch(new Request('http://x/.well-known/agent-card.json'))).json();
check('the agent card says the limit and what it reads', /8,000 characters/.test(card.skills?.[0]?.description || '') && card.skills?.[0]?.inputModes?.includes('application/json'), card.skills?.[0]);
const page = fs.readFileSync(new URL('../web/pages/admin/Tokens.tsx', import.meta.url), 'utf8');
check('the token page says it in English and Arabic', /8,000 characters/.test(page) && /8,000 حرف/.test(page));

await k.done('outside-limits-check');
