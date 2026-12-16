// Shared plumbing for provider adapters: egress-checked fetch, Server-Sent Events parsing, an idle
// timeout that works with the caller's AbortSignal, plain-language errors, and a stream guard
// that guarantees exactly one terminal event ('done' or 'error').
import { assertEgress, EgressError, egressFetch } from '../integrations/egress.ts';
import { wellFormedJson } from '../agent/text.ts';
import type { ChatMessage, ContentPart, StreamEvent } from './types.ts';

export class ProviderHttpError extends Error {
  status: number;
  body: string;
  constructor(message: string, status: number, body = '') {
    super(message);
    this.status = status;
    this.body = body;
  }
}

export class StoppedError extends Error {}

/** An error whose message is already a plain sentence for people. */
export class FriendlyError extends Error {}

// A stream that sends nothing for this long is given up on. SULLAM_MODEL_IDLE_MS shortens it in the
// checks and lengthens it for a slow model server on the client's own network.
const IDLE_MS = Number(process.env.SULLAM_MODEL_IDLE_MS) || 120_000;

/**
 * The failures worth trying again: busy, overloaded, a dropped or silent connection. The harness retries
 * a model call that failed this way before it wrote anything (harness.ts). Every adapter's sentence for
 * those cases must match; scripts/provider-check.mts holds them to it.
 */
export const TRANSIENT_ERROR = /HTTP (408|429|500|502|503|504|529)\b|overloaded|closed the connection|did not answer in time|stopped responding|ECONNRESET|socket hang up/i;

/** One outbound call: the caller's signal plus an idle timer that is bumped on every chunk. */
export interface CallCtl {
  signal: AbortSignal;
  bump(): void;
  end(): void;
  idle(): boolean;
  /** Stop reading a stream that already finished. Does not count as the model going quiet. */
  stop(): void;
  user?: AbortSignal;
}

export function startCall(user?: AbortSignal, idleMs = IDLE_MS): CallCtl {
  const ctl = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let idled = false;
  const bump = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      idled = true;
      ctl.abort();
    }, idleMs);
  };
  bump();
  return {
    signal: user ? AbortSignal.any([user, ctl.signal]) : ctl.signal,
    bump,
    end: () => clearTimeout(timer),
    idle: () => idled,
    stop: () => {
      clearTimeout(timer);
      ctl.abort();
    },
    user,
  };
}

export const trimSlash = (s: string) => s.replace(/\/+$/, '');
export const joinUrl = (base: string, p: string) => `${trimSlash(base)}/${p.replace(/^\/+/, '')}`;

export function safeJson<T = any>(s: string | null | undefined): T | undefined {
  if (!s) return undefined;
  try {
    return JSON.parse(s);
  } catch {
    return undefined;
  }
}

/** Tool arguments arrive as JSON text; invalid JSON is kept so the harness can report it. */
export function parseArgs(s: string | Record<string, any> | null | undefined): Record<string, any> {
  if (s && typeof s === 'object') return s;
  if (!s || !String(s).trim()) return {};
  const v = safeJson(String(s));
  return v && typeof v === 'object' && !Array.isArray(v) ? v : { _invalid_json: String(s) };
}

export function textOf(content: string | ContentPart[] | null | undefined): string {
  if (content == null) return '';
  if (typeof content === 'string') return content;
  return content
    .filter((p) => p.type === 'text')
    .map((p) => (p as any).text)
    .join('\n');
}

export const systemText = (msgs: ChatMessage[]) =>
  msgs
    .filter((m) => m.role === 'system')
    .map((m) => textOf(m.content))
    .filter(Boolean)
    .join('\n\n');

const HINT: Record<number, string> = {
  400: 'The provider did not accept the request',
  401: 'The provider rejected the key or token',
  403: 'The key or token is not allowed to do this',
  404: 'Not found: check the address, model or deployment name',
  408: 'The provider timed out',
  413: 'The request is too large for this model',
  422: 'The provider did not accept the request',
  429: 'Rate limit or quota reached',
  500: 'The provider had an internal error',
  502: 'The provider gateway failed',
  503: 'The provider is overloaded or unavailable',
  529: 'The provider is overloaded',
};

function vendorMessage(text: string): string {
  const j = safeJson<any>(text);
  const pick = (v: any): string | undefined => (typeof v === 'string' ? v : v && typeof v === 'object' ? pick(v.message) || pick(v.error) || pick(v.detail) : undefined);
  const m = j ? pick(j) || pick(Array.isArray(j) ? j[0] : undefined) : text.replace(/<[^>]+>/g, ' ');
  return (m || '').replace(/\s+/g, ' ').trim().slice(0, 300);
}

export async function httpError(res: Response, label: string): Promise<ProviderHttpError> {
  const body = await res.text().catch(() => '');
  const hint = HINT[res.status] || (res.status >= 500 ? 'The provider had an error' : 'The request failed');
  const vm = vendorMessage(body);
  return new ProviderHttpError(`${label}: ${hint} (HTTP ${res.status})${vm ? `. ${vm}` : '.'}`, res.status, body.slice(0, 2000));
}

// A user name and password written into an address ("https://me:secret@host/v1"). fetch refuses such an
// address and repeats it, password included, in its error, so none may be kept, shown or written down.
const URL_USERINFO = /\b([a-z][a-z0-9+.-]*:\/\/)[^\s/?#@"'<>]+@/gi;

/** True when the address carries a user name or password. */
export function hasUserinfo(url: string): boolean {
  try {
    const u = new URL(url);
    return !!(u.username || u.password);
  } catch {
    return /^[a-z][a-z0-9+.-]*:\/\/[^/?#]*@/i.test(url);
  }
}

/** Any text with the user name and password taken out of each address in it. */
export const scrubUserinfo = (text: string) => text.replace(URL_USERINFO, '$1');

/** Turns any failure into one plain sentence for the step log and the admin "Test" button. */
export function describeError(e: unknown, label: string, ctl?: Pick<CallCtl, 'idle' | 'user'>): string {
  return scrubUserinfo(describe(e, label, ctl));
}

function describe(e: unknown, label: string, ctl?: Pick<CallCtl, 'idle' | 'user'>): string {
  const err = e as any;
  if (err instanceof StoppedError || ctl?.user?.aborted) return 'Stopped before the model finished.';
  if (ctl?.idle()) return `${label} stopped responding (no data for ${Math.round(IDLE_MS / 1000)} s).`;
  if (err instanceof EgressError || err instanceof ProviderHttpError) return err.message;
  if (err?.name === 'AbortError' || err?.name === 'TimeoutError') return `${label} did not answer in time.`;
  const code = err?.cause?.code || err?.code;
  const host = err?.cause?.hostname || err?.cause?.address || '';
  const where = host ? ` ${host}` : '';
  // fetch never calls a few ports (9, 25, 6000 …) that other protocols use.
  if (err?.cause?.message === 'bad port') return `${label}: that port is one Sullam cannot call (it belongs to another kind of service). Use the port the model server listens on.`;
  if (code === 'ECONNREFUSED') return `Could not reach${where || ` ${label}`}: connection refused. Is the model server running and reachable from Sullam?`;
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return `Could not find${where || ' the server'}: check the address (DNS lookup failed).`;
  if (code === 'ECONNRESET' || code === 'UND_ERR_SOCKET') return `${label} closed the connection unexpectedly.`;
  if (code === 'ETIMEDOUT' || code === 'UND_ERR_CONNECT_TIMEOUT') return `${label} did not answer in time (connection timed out).`;
  if (typeof code === 'string' && /CERT|SSL|TLS/.test(code)) return `${label}: the server's TLS certificate was not accepted (${code}).`;
  return `${label}: ${err?.message || String(e)}`;
}

export interface RequestInit2 {
  method?: string;
  headers?: Record<string, string>;
  body?: any;
  signal?: AbortSignal;
  label: string;
  timeoutMs?: number;
  /** openStream adds each setting it dropped because the vendor refused it, so the caller can stop sending it. */
  dropped?: string[];
}

/**
 * The settings a model may refuse, each dropped on its own when the refusal names it. A name with a dot
 * is a field inside another ('reasoning.summary'): it comes before its parent, so a refused summary is
 * dropped and the thinking level stays. openStream drops at most three per request, so on a strict gateway a
 * refused summary uses one of them; the adapter remembers it (init.dropped) and does not send it again.
 */
export const DROPPABLE = ['temperature', 'reasoning.summary', 'reasoning', 'reasoning_effort', 'stream_options', 'include', 'max_completion_tokens', 'store', 'prompt_cache_key'];

/** Whether the body has the field `key` names ('a' or 'a.b'). */
function hasField(body: Record<string, any>, key: string): boolean {
  const [top, sub] = key.split('.');
  if (!(top in body)) return false;
  return !sub || (!!body[top] && typeof body[top] === 'object' && sub in body[top]);
}

/** Takes that field out, without changing the object the caller built. */
function dropField(body: Record<string, any>, key: string) {
  const [top, sub] = key.split('.');
  if (!sub) delete body[top];
  else {
    const { [sub]: _drop, ...rest } = body[top];
    body[top] = rest;
  }
}

/** Opens a streaming POST. Retries once per parameter the model refuses (temperature, reasoning ...). */
export async function openStream(
  url: string,
  init: RequestInit2 & { body: Record<string, any>; droppable?: string[]; onReject?: (body: Record<string, any>, errBody: string) => boolean },
): Promise<{ res: Response; ctl: CallCtl }> {
  assertEgress(url);
  const body = { ...init.body };
  const droppable = init.droppable ?? DROPPABLE;
  for (let attempt = 0; ; attempt++) {
    const ctl = startCall(init.signal);
    let res: Response;
    try {
      res = await egressFetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'text/event-stream', ...(init.headers || {}) },
        // Half an emoji left by a cut somewhere upstream would make the vendor refuse the whole request,
        // and every later one in the job, so each string is made whole before it is written.
        body: JSON.stringify(body, wellFormedJson),
        signal: ctl.signal,
      });
    } catch (e) {
      ctl.end();
      // A refusal by the outbound rule (where the name points, a redirect) keeps its own words.
      if (e instanceof EgressError) throw e;
      throw new FriendlyError(describeError(e, init.label, ctl));
    }
    if (res.ok) return { res, ctl };
    ctl.end();
    const err = await httpError(res, init.label);
    const refused = attempt < 3 && (res.status === 400 || res.status === 422);
    const bad = refused ? droppable.find((k) => hasField(body, k) && err.body.includes(k)) : undefined;
    if (!bad) {
      if (refused && init.onReject?.(body, err.body)) continue;
      throw err;
    }
    if (bad === 'max_completion_tokens') body.max_tokens = body.max_completion_tokens;
    init.dropped?.push(bad);
    dropField(body, bad);
  }
}

/** Non-streaming JSON request with a total timeout. */
export async function fetchJson<T = any>(url: string, init: RequestInit2): Promise<T> {
  assertEgress(url);
  const signal = init.signal ? AbortSignal.any([init.signal, AbortSignal.timeout(init.timeoutMs ?? 30_000)]) : AbortSignal.timeout(init.timeoutMs ?? 30_000);
  let res: Response;
  try {
    res = await egressFetch(url, {
      method: init.method || (init.body !== undefined ? 'POST' : 'GET'),
      headers: { accept: 'application/json', ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}), ...(init.headers || {}) },
      body: init.body !== undefined ? (typeof init.body === 'string' ? init.body : JSON.stringify(init.body, wellFormedJson)) : undefined,
      signal,
    });
  } catch (e) {
    if (e instanceof EgressError) throw e;
    throw new FriendlyError(describeError(e, init.label));
  }
  if (!res.ok) throw await httpError(res, init.label);
  const text = await res.text();
  const j = safeJson<T>(text);
  if (j === undefined) throw new FriendlyError(`${init.label}: the answer was not JSON.`);
  return j;
}

export interface SSEMessage {
  event: string;
  data: string;
}

/** Reads a text/event-stream body. Bumps the idle timer on every chunk; cancels the body when the consumer stops. */
export async function* readSSE(res: Response, ctl: CallCtl, label: string): AsyncGenerator<SSEMessage> {
  if (!res.body) return;
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  let event = '';
  let data: string[] = [];
  try {
    for (;;) {
      let chunk: ReadableStreamReadResult<Uint8Array>;
      try {
        chunk = await reader.read();
      } catch (e) {
        throw new FriendlyError(describeError(e, label, ctl));
      }
      const { value, done } = chunk;
      if (done) break;
      ctl.bump();
      buf += dec.decode(value, { stream: true });
      let i: number;
      while ((i = buf.search(/\r?\n/)) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + (buf[i] === '\r' ? 2 : 1));
        if (line === '') {
          if (data.length) yield { event: event || 'message', data: data.join('\n') };
          event = '';
          data = [];
          continue;
        }
        if (line.startsWith(':')) continue;
        const c = line.indexOf(':');
        const field = c < 0 ? line : line.slice(0, c);
        let v = c < 0 ? '' : line.slice(c + 1);
        if (v.startsWith(' ')) v = v.slice(1);
        if (field === 'event') event = v;
        else if (field === 'data') data.push(v);
      }
    }
    buf += dec.decode();
    if (buf.trim()) {
      for (const line of buf.split(/\r?\n/)) if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
    }
    if (data.length) yield { event: event || 'message', data: data.join('\n') };
  } finally {
    ctl.end();
    reader.cancel().catch(() => {});
  }
}

/**
 * Wraps an adapter stream: converts thrown errors into one 'error' event, drops anything after the
 * first terminal event, and ends with 'done' if the adapter forgot to.
 */
export async function* guardStream(label: string, signal: AbortSignal | undefined, gen: () => AsyncGenerator<StreamEvent>): AsyncGenerator<StreamEvent> {
  try {
    for await (const ev of gen()) {
      yield ev.type === 'error' ? { ...ev, message: scrubUserinfo(ev.message) } : ev;
      if (ev.type === 'done' || ev.type === 'error') return;
      if (signal?.aborted) throw new StoppedError();
    }
  } catch (e) {
    let message: string;
    if (e instanceof StoppedError || signal?.aborted) message = 'Stopped before the model finished.';
    else if (e instanceof FriendlyError || e instanceof ProviderHttpError || e instanceof EgressError) message = scrubUserinfo(e.message);
    else message = describeError(e, label);
    yield { type: 'error', message };
    return;
  }
  yield signal?.aborted ? { type: 'error', message: 'Stopped before the model finished.' } : { type: 'done', stopReason: 'stop' };
}

/** Collected tool call while a stream is in flight. */
export interface PendingCall {
  key: string;
  id: string;
  name: string;
  args: string;
  meta?: Record<string, any>;
}

/** Dot or index path into JSON: "answer", "data.outputs.text", "choices.0.message.content", "[0].output". Own keys only. */
export function pick(v: any, path: string): any {
  if (!path) return v;
  let cur = v;
  for (const key of path.replace(/\[(\d+)\]/g, '.$1').split('.').filter(Boolean)) {
    if (cur == null || typeof cur !== 'object') return undefined;
    if (Array.isArray(cur) && /^\d+$/.test(key)) cur = cur[Number(key)];
    else cur = Object.prototype.hasOwnProperty.call(cur, key) ? cur[key] : undefined;
  }
  return cur;
}

export const newCallId = () => `call_${Math.random().toString(36).slice(2, 12)}`;

export const dataUrl = (p: { mime: string; data: string }) => `data:${p.mime};base64,${p.data}`;
/** The pictures in a message's content (a tool's result can carry some, stage 9B). */
export const imagesOf = (c: ChatMessage['content']) => (Array.isArray(c) ? c.filter((p): p is Extract<ContentPart, { type: 'image' }> => p.type === 'image') : []);
