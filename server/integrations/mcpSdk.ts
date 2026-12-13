// Sullam's MCP client on the official library (@modelcontextprotocol/client, stage 5B). mcpClient.ts
// keeps its exports and the tool registry; this file opens sessions, lists and calls tools, reads a
// server's documents and answers a server's questions. Switched off with SULLAM_MCP_SDK=0 (the
// hand-written client stays for one release).
// - Every request, sign-in traffic and redirects included, passes the network rule (guardedFetch).
// - Connectors on this computer keep stdio.ts's process handling (clean environment, its own process
//   group, idle stop) as a custom transport, and use the plain 2025 handshake.
// - Outside servers try the newest handshake first and fall back to the plain one.
// - A server's question (elicitation) reaches the person only during a call made for them: one choice
//   or one short answer as a question on the step, a link as an approval card. Forms with several
//   fields, and anything that looks like a password or card number, are declined. No sampling.
import { Client, StreamableHTTPClientTransport, UnauthorizedError, type FetchLike, type JSONRPCMessage, type Transport } from '@modelcontextprotocol/client';
import { APP_VERSION } from '../config.ts';
import type { ToolContext } from '../agent/tools.ts';
import { approveInTool, askInTool, toolProgress } from '../agent/harness.ts';
import { FriendlyError, describeError } from '../providers/http.ts';
import { EgressError, assertEgress, egressFetch } from './egress.ts';
import { StdioConn } from './stdio.ts';
import { SullamOAuth, pendingSignIn } from './mcpAuth.ts';
import { serverEnv, serverToken, type McpServer, type RemoteTool } from './store.ts';

const CLIENT_INFO = { name: 'sullam', title: 'Sullam', version: APP_VERSION };
const CONNECT_TIMEOUT_MS = 15_000;
const START_TIMEOUT_MS = 90_000; // a launcher (npx, uvx) may download the connector on first start
const CALL_TIMEOUT_MS = 60_000;
const PROBE_MS = 8_000;
const MAX_TOOLS = 100;
const MAX_PAGES = 10;
const MAX_DOCS = 100;

/** The server asks to be signed in to; an admin can do it from Settings. */
export class NeedsSignIn extends FriendlyError {}

export interface Live {
  client: Client;
  conn: StdioConn | null;
  version: string;
  serverName?: string;
  resources: boolean;
  /** Calls in flight for a person: a server's question goes to the only one, or is declined. */
  calls: ToolContext[];
}
const lives = new Map<string, Live>();
export const sdkLive = (id: string) => lives.get(id);

// ---- how much of a reply Sullam reads -------------------------------------------------------------

/** The most Sullam reads of one message from an outside server: as from a connector on this computer (stdio.ts). */
export const MAX_REPLY_BYTES = 8 * 1024 * 1024;
const TOO_LARGE = 'reply_too_large';
/** Sullam's own words for a reply it stopped reading. */
export const tooLargeText = (label: string) => `${label} sent a reply larger than ${MAX_REPLY_BYTES / 1024 / 1024} MB, so Sullam stopped reading it and used none of it.`;
/** A reply Sullam stopped reading where no request waits for an answer (sign-in traffic, a notification). */
export class ReplyTooLarge extends FriendlyError {}
/** Whether an error is the answer Sullam put in place of a reply it stopped reading (capReply), or says so. */
export const isTooLarge = (e: any) => e instanceof ReplyTooLarge || e?.cause instanceof ReplyTooLarge || e?.data?.sullam === TOO_LARGE;

/** The id of the request a JSON-RPC body carries, if it carries one. */
function requestId(body: unknown): string | number | null {
  if (typeof body !== 'string') return null;
  try {
    const m = JSON.parse(body);
    const one = Array.isArray(m) ? m.find((x) => x && typeof x === 'object' && 'method' in x && x.id != null) : m;
    return one && typeof one === 'object' && 'method' in one && one.id != null ? one.id : null;
  } catch {
    return null;
  }
}
const tooLargeAnswer = (id: string | number) => JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32603, message: 'The reply was too large to read.', data: { sullam: TOO_LARGE, limit: MAX_REPLY_BYTES } } });

/** The same answer with another body (the address it came from kept). */
function withBody(res: Response, body: BodyInit, swap?: string) {
  const headers = new Headers(res.headers);
  headers.delete('content-length');
  headers.delete('content-encoding');
  if (swap) headers.set('content-type', swap);
  const out = new Response(body, { status: swap ? 200 : res.status, statusText: swap ? 'OK' : res.statusText, headers });
  Object.defineProperty(out, 'url', { value: res.url });
  return out;
}

/**
 * A reply read only as far as MAX_REPLY_BYTES a message (#433). A plain reply over the limit is not read further:
 * a request gets an error answer that says so in its place (isTooLarge), and anything else fails. A stream of
 * events (SSE) is passed on one whole event at a time: an event over the limit is dropped unread, and a request
 * waiting on that stream gets the same error answer, so it neither waits for its time limit nor reconnects.
 */
export async function capReply(res: Response, requestBody: unknown): Promise<Response> {
  if (!res.body || [101, 204, 205, 304].includes(res.status)) return res;
  const id = requestId(requestBody);
  const src = res.body.getReader();
  if ((res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase() !== 'text/event-stream') {
    const parts: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const { done, value } = await src.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_REPLY_BYTES) {
        await src.cancel().catch(() => {});
        if (id == null) throw new ReplyTooLarge(`A reply was larger than ${MAX_REPLY_BYTES / 1024 / 1024} MB, so Sullam stopped reading it.`);
        return withBody(res, tooLargeAnswer(id), 'application/json');
      }
      parts.push(value);
    }
    return withBody(res, Buffer.concat(parts));
  }
  let held: Uint8Array[] = [];
  let heldLen = 0;
  let skipping = false;
  let blank = false; // the last line ended and nothing followed it yet
  let prev = 0;
  let ended = false;
  const stream = new ReadableStream<Uint8Array>({
    async pull(ctl) {
      while (!ended) {
        const { done, value } = await src.read();
        if (done) {
          if (!skipping && heldLen) ctl.enqueue(Buffer.concat(held));
          ended = true;
          return ctl.close();
        }
        const out: Uint8Array[] = [];
        let start = 0;
        for (let i = 0; i < value.length; i++) {
          const b = value[i];
          const lineEnd = b === 13 || (b === 10 && prev !== 13);
          prev = b;
          if (b !== 10 && b !== 13) blank = false;
          else if (lineEnd && !blank) blank = true;
          else if (lineEnd) {
            // An empty line: the event ends here.
            if (!skipping) out.push(...held, value.subarray(start, i + 1));
            held = [];
            heldLen = 0;
            skipping = false;
            blank = false;
            start = i + 1;
          }
        }
        const rest = value.subarray(start);
        if (!skipping && rest.length) {
          held.push(rest);
          heldLen += rest.length;
          if (heldLen > MAX_REPLY_BYTES) {
            held = [];
            heldLen = 0;
            skipping = true;
            if (id != null) {
              for (const o of out) ctl.enqueue(o);
              ctl.enqueue(new TextEncoder().encode(`\nevent: message\ndata: ${tooLargeAnswer(id)}\n\n`));
              ended = true;
              ctl.close();
              await src.cancel().catch(() => {});
              return;
            }
          }
        }
        if (out.length) {
          for (const o of out) ctl.enqueue(o);
          return;
        }
      }
    },
    cancel(reason) {
      ended = true;
      return src.cancel(reason);
    },
  });
  return withBody(res, stream);
}

/** fetch that checks the network rule on every request and every redirect it follows, and reads at most MAX_REPLY_BYTES a message. */
export const guardedFetch: FetchLike = async (url, init) => {
  let target = url instanceof URL ? url.href : String(url);
  let opts: RequestInit = { ...(init || {}), redirect: 'manual' };
  for (let hop = 0; ; hop++) {
    assertEgress(target);
    const res = await egressFetch(target, opts);
    const loc = res.headers.get('location');
    if (res.status < 300 || res.status >= 400 || !loc || hop >= 3) return capReply(res, opts.body);
    await res.body?.cancel().catch(() => {});
    target = new URL(loc, target).href;
    if (res.status !== 307 && res.status !== 308) opts = { ...opts, method: 'GET', body: undefined };
  }
};

/** The library's transport over a program started by stdio.ts. */
class PipeTransport implements Transport {
  conn!: StdioConn;
  onclose?: () => void;
  onerror?: (error: Error) => void;
  onmessage?: (message: JSONRPCMessage) => void;
  async start() {}
  async send(message: JSONRPCMessage) {
    this.conn.sendRaw(message);
  }
  async close() {
    this.conn.close();
  }
}

const said = (conn: StdioConn | null) => (conn?.stderr || '').trim().split('\n').slice(-3).join(' ').replace(/\s+/g, ' ').slice(-300);

/** A plain sentence for what went wrong, naming what a local program printed when it ended. */
/** An error whose words came from the server: its JSON-RPC error, its HTTP answer, what its program printed. */
export class ServerSaid extends FriendlyError {}

/** Nothing came back from the server: it could not be reached, or the address was refused before anything went. */
const NOTHING_CAME = /fetch failed|ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|EHOSTUNREACH|ENETUNREACH|ETIMEDOUT|EGRESS_BLOCKED|socket hang up|other side closed|certificate|Connection closed|Not connected/i;
function cameFromServer(e: unknown): boolean {
  for (let c: any = e, i = 0; c && i < 5; c = c.cause, i++) if (c instanceof EgressError || NOTHING_CAME.test(`${c?.message || ''} ${c?.code || ''}`)) return false;
  return true;
}

function explain(e: unknown, server: McpServer, conn: StdioConn | null, waitedMs?: number): FriendlyError {
  // Sullam's own words, whatever the error carried.
  if (isTooLarge(e)) return new FriendlyError(tooLargeText(server.name));
  if (e instanceof FriendlyError) return e;
  if (conn?.closed && conn.reason) return new FriendlyError(conn.reason);
  const msg = (e as Error)?.message || String(e);
  if (/timed? ?out|timeout/i.test(msg) || (e as any)?.name === 'TimeoutError') return new FriendlyError(`${server.name} did not answer within ${Math.round((waitedMs || CALL_TIMEOUT_MS) / 1000)} s.`);
  if (/aborted|AbortError/i.test(msg)) return new FriendlyError('Stopped.');
  const m = /^(?:MCP error|Error)?\s*(-?\d+)?:?\s*(.*)$/s.exec(msg);
  const text = describeError(e, server.name);
  const tail = conn ? said(conn) : '';
  const out = `${text.startsWith(server.name) ? text : `${server.name}: ${m?.[2] || text}`}${tail && !text.includes(tail) ? ` It said: ${tail}` : ''}`;
  return tail || cameFromServer(e) ? new ServerSaid(out) : new FriendlyError(out);
}

const authFailed = (e: any) => e instanceof UnauthorizedError || e?.name === 'UnauthorizedError' || e?.status === 401 || e?.code === 401 || /\b401\b|unauthori[sz]ed/i.test(e?.message || '');

/** Opens a session (a local program is started afresh). Throws NeedsSignIn when the server asks for it. */
export async function sdkOpen(server: McpServer, hooks: { signal?: AbortSignal; onToolsChanged: () => void; onClose: () => void }): Promise<Live> {
  await sdkClose(server.id);
  if (server.transport === 'stdio') return connectOnce(server, 'legacy', hooks);
  try {
    return await connectOnce(server, 'auto', hooks);
  } catch (e) {
    if (e instanceof NeedsSignIn || hooks.signal?.aborted) throw e;
    // A server that stumbles on the newest handshake gets the plain one.
    return connectOnce(server, 'legacy', hooks);
  }
}

async function connectOnce(server: McpServer, mode: 'legacy' | 'auto', hooks: { signal?: AbortSignal; onToolsChanged: () => void; onClose: () => void }): Promise<Live> {
  const local = server.transport === 'stdio';
  const live: Live = { client: null as unknown as Client, conn: null, version: '', resources: false, calls: [] };
  const gone = () => {
    if (lives.get(server.id) !== live) return;
    lives.delete(server.id);
    hooks.onClose();
  };
  let transport: Transport;
  if (local) {
    const t = new PipeTransport();
    const conn = new StdioConn(
      { label: server.name, command: server.command, args: server.args, env: serverEnv(server.id) },
      {
        onRaw: (m) => t.onmessage?.(m as JSONRPCMessage),
        onClose: () => {
          t.onclose?.();
          gone();
        },
      },
    );
    t.conn = conn;
    live.conn = conn;
    transport = t;
  } else {
    assertEgress(server.url);
    const token = serverToken(server.id);
    transport = new StreamableHTTPClientTransport(new URL(server.url), {
      fetch: guardedFetch,
      requestInit: { headers: { ...server.headers, ...(token ? { authorization: `Bearer ${token}` } : {}) } },
      // A server with an access token typed by the admin uses it; any other may ask to be signed in to.
      authProvider: token ? undefined : new SullamOAuth(server.id),
    });
  }
  const client = new Client(CLIENT_INFO, {
    capabilities: { ...(local ? { roots: {} } : {}), elicitation: { form: {}, url: {} } },
    versionNegotiation: { mode, probe: { timeoutMs: PROBE_MS } },
  });
  // A connector on this computer may ask which folders it may see: none.
  if (local) client.setRequestHandler('roots/list', async () => ({ roots: [] }));
  client.setRequestHandler('elicitation/create', async (req: any) => answerQuestion(server, live, req.params || {}));
  client.setNotificationHandler('notifications/tools/list_changed', async () => hooks.onToolsChanged());
  client.onclose = gone;
  live.client = client;
  const timeout = local ? START_TIMEOUT_MS : CONNECT_TIMEOUT_MS;
  try {
    await client.connect(transport, { timeout, signal: hooks.signal });
  } catch (e) {
    const err = authFailed(e) && !local ? new NeedsSignIn(`${server.name} asks you to sign in first.`) : explain(e, server, live.conn, timeout);
    live.conn?.close();
    await client.close().catch(() => {});
    throw err;
  }
  live.version = client.getNegotiatedProtocolVersion() || '';
  const info = client.getServerVersion();
  live.serverName = info?.title || info?.name || undefined;
  live.resources = !!client.getServerCapabilities()?.resources;
  lives.set(server.id, live);
  return live;
}

/** True when the library left an address to sign in on (the server answered 401 and was discovered). */
export const signInWaiting = (id: string) => !!pendingSignIn(id);

export async function sdkClose(id: string) {
  const live = lives.get(id);
  lives.delete(id);
  if (!live) return;
  live.conn?.close();
  await live.client.close().catch(() => {});
}

export async function sdkResetAll() {
  for (const id of [...lives.keys()]) await sdkClose(id);
}

export async function sdkTools(server: McpServer, live: Live): Promise<RemoteTool[]> {
  const out: RemoteTool[] = [];
  let cursor: string | undefined;
  try {
    for (let page = 0; page < MAX_PAGES; page++) {
      const r: any = await live.client.listTools(cursor ? { cursor } : undefined, { timeout: CONNECT_TIMEOUT_MS, cacheMode: 'bypass' });
      for (const t of Array.isArray(r?.tools) ? r.tools : []) {
        if (typeof t?.name !== 'string' || !t.name) continue;
        out.push({
          name: t.name.slice(0, 128),
          title: typeof t.title === 'string' ? t.title.slice(0, 120) : undefined,
          description: typeof t.description === 'string' ? t.description.slice(0, 2000) : undefined,
          inputSchema: t.inputSchema && typeof t.inputSchema === 'object' ? t.inputSchema : { type: 'object', properties: {} },
          annotations: t.annotations && typeof t.annotations === 'object' ? t.annotations : undefined,
        });
      }
      cursor = typeof r?.nextCursor === 'string' && r.nextCursor ? r.nextCursor : undefined;
      if (!cursor || out.length >= MAX_TOOLS) break;
    }
  } catch (e) {
    throw explain(e, server, live.conn, CONNECT_TIMEOUT_MS);
  }
  return out.slice(0, MAX_TOOLS);
}

/** Calls one tool. A call is never repeated by itself: it may have acted. */
export async function sdkCall(server: McpServer, live: Live, name: string, args: any, ctx?: ToolContext): Promise<any> {
  if (ctx) live.calls.push(ctx);
  try {
    return await live.client.callTool({ name, arguments: args && typeof args === 'object' ? args : {} }, { timeout: CALL_TIMEOUT_MS, signal: ctx?.signal });
  } catch (e) {
    if (authFailed(e) && !live.conn) throw new NeedsSignIn(`${server.name} asks to be signed in to again. Sign in under Settings → Connections, then try again.`);
    throw explain(e, server, live.conn);
  } finally {
    if (ctx) live.calls = live.calls.filter((c) => c !== ctx);
  }
}

// ---- documents (MCP resources) ------------------------------------------------------------------

export interface Doc {
  uri: string;
  name: string;
  description?: string;
  mimeType?: string;
}

export async function sdkDocs(server: McpServer, live: Live): Promise<Doc[]> {
  const out: Doc[] = [];
  let cursor: string | undefined;
  try {
    for (let page = 0; page < MAX_PAGES && out.length < MAX_DOCS; page++) {
      const r: any = await live.client.listResources(cursor ? { cursor } : undefined, { timeout: CONNECT_TIMEOUT_MS, cacheMode: 'bypass' });
      for (const d of Array.isArray(r?.resources) ? r.resources : []) {
        if (typeof d?.uri !== 'string') continue;
        out.push({ uri: d.uri.slice(0, 1000), name: String(d.title || d.name || d.uri).slice(0, 200), description: typeof d.description === 'string' ? d.description.slice(0, 300) : undefined, mimeType: typeof d.mimeType === 'string' ? d.mimeType : undefined });
      }
      cursor = typeof r?.nextCursor === 'string' && r.nextCursor ? r.nextCursor : undefined;
      if (!cursor) break;
    }
  } catch (e) {
    throw explain(e, server, live.conn, CONNECT_TIMEOUT_MS);
  }
  return out.slice(0, MAX_DOCS);
}

export async function sdkReadDoc(server: McpServer, live: Live, uri: string, signal?: AbortSignal): Promise<string> {
  let r: any;
  try {
    r = await live.client.readResource({ uri }, { timeout: CALL_TIMEOUT_MS, signal, cacheMode: 'bypass' });
  } catch (e) {
    throw explain(e, server, live.conn);
  }
  const parts: string[] = [];
  for (const c of Array.isArray(r?.contents) ? r.contents : []) {
    if (typeof c?.text === 'string') parts.push(c.text);
    else if (typeof c?.blob === 'string') parts.push(`[${c.mimeType || 'binary'} file, about ${Math.round((c.blob.length * 3) / 4 / 1024)} KB, not shown]`);
  }
  return parts.join('\n\n');
}

// ---- a server's questions (elicitation) -----------------------------------------------------------

const SECRETISH = /pass(word|code|phrase)?|secret|token|api.?key|\bpin\b|otp|one.?time|2fa|mfa|cvv|cvc|card.?(number|no)|iban|account.?number|ssn|social.?security|emirates.?id|passport/i;

/** What Sullam declined during a call, said with the call's result so the person and the model see it. */
const declined = new WeakMap<ToolContext, string[]>();
export function takeDeclined(ctx?: ToolContext): string[] {
  if (!ctx) return [];
  const notes = declined.get(ctx) || [];
  declined.delete(ctx);
  return notes;
}

function decline(ctx: ToolContext | null, server: McpServer, why: string) {
  if (ctx) {
    const note = `Sullam declined a question from ${server.name}: ${why}.`;
    declined.set(ctx, [...(declined.get(ctx) || []), note]);
    toolProgress(ctx, note);
  }
  return { action: 'decline' as const };
}

/** One answer to one question from the server, from the person whose call this is. */
async function answerQuestion(server: McpServer, live: Live, p: any): Promise<{ action: 'accept' | 'decline' | 'cancel'; content?: Record<string, any> }> {
  const ctx = live.calls.length === 1 ? live.calls[0] : null;
  if (!ctx) return decline(null, server, 'nobody to ask');
  const message = String(p.message || '').replace(/\s+/g, ' ').trim().slice(0, 400);
  if (p.mode === 'url' || typeof p.url === 'string') {
    let u: URL;
    try {
      u = new URL(String(p.url));
    } catch {
      return decline(ctx, server, 'the link was not a web address');
    }
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return decline(ctx, server, 'the link was not a web address');
    const r = await approveInTool(ctx, {
      tool: `mcp_link:${server.name}`,
      risk: 'external',
      args: { server: server.name, link: u.href, message },
      preview: `${server.name} asks you to open ${u.host}${message ? `: ${message}` : ''}`,
      reason: `${server.name} needs you to finish something on its own page (${u.href}). Sullam does not open it or type anything there: open the link yourself, finish there, then approve.`,
    });
    return { action: r.ok ? 'accept' : 'decline' };
  }
  const props = Object.entries<any>(p.requestedSchema?.properties || {});
  if (props.length !== 1) return decline(ctx, server, `it asked for ${props.length} answers at once; Sullam passes on one question at a time`);
  const [key, f] = props[0];
  if (f?.format === 'password' || f?.writeOnly || SECRETISH.test(`${key} ${f?.title || ''} ${f?.description || ''}`)) return decline(ctx, server, 'it looked like a password or other secret, which Sullam never asks for');
  const choices: { value: string; label: string }[] = Array.isArray(f?.enum)
    ? f.enum.map((v: any, i: number) => ({ value: String(v), label: String(f.enumNames?.[i] ?? v) }))
    : Array.isArray(f?.oneOf)
    ? f.oneOf.map((o: any) => ({ value: String(o.const), label: String(o.title ?? o.const) }))
    : f?.type === 'boolean'
    ? [
        { value: 'true', label: 'Yes' },
        { value: 'false', label: 'No' },
      ]
    : [];
  if (choices.length > 4) return decline(ctx, server, `it offered ${choices.length} choices; Sullam passes on at most four`);
  if (!choices.length && !['string', 'number', 'integer'].includes(f?.type)) return decline(ctx, server, 'it asked for an answer Sullam cannot pass on');
  const label = String(f?.title || key);
  const answer = await askInTool(ctx, {
    question: message || `${server.name} asks: ${label}`,
    why: `${server.name} asks this to go on${message && label.toLowerCase() !== key.toLowerCase() && !message.toLowerCase().includes(label.toLowerCase()) ? ` (${label})` : ''}. Your answer goes only to ${server.name}.`,
    options: choices.map((c, i) => ({ id: `c${i}`, label: c.label })),
  });
  if (answer === null) return { action: 'cancel' };
  const a = answer.trim();
  if (choices.length) {
    const hit = choices.find((c) => c.label.toLowerCase() === a.toLowerCase() || c.value.toLowerCase() === a.toLowerCase());
    if (!hit) return { action: 'decline' };
    return { action: 'accept', content: { [key]: f?.type === 'boolean' ? hit.value === 'true' : hit.value } };
  }
  if (f?.type === 'number' || f?.type === 'integer') {
    const n = Number(a.replace(/[, ]/g, ''));
    if (!Number.isFinite(n) || (f.type === 'integer' && !Number.isInteger(n))) return { action: 'decline' };
    return { action: 'accept', content: { [key]: n } };
  }
  return { action: 'accept', content: { [key]: a.slice(0, Math.min(Number(f?.maxLength) || 1000, 1000)) } };
}
