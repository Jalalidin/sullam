// Outbound HTTP for outside agents: egress-checked, time-limited and size-capped, so a misbehaving
// agent cannot hang a job or fill the server's memory. Tests swap the fetch for app.fetch.
import { assertEgress, egressFetch } from '../integrations/egress.ts';
import { describeError, FriendlyError, pick } from '../providers/http.ts';

export { pick };

const MAX_BODY = 2_000_000;

let fetchImpl: (url: string, init: RequestInit) => Promise<Response> = (u, i) => egressFetch(u, i);
/** Tests only: route outside-agent calls somewhere else (e.g. this Sullam's own app.fetch). */
export function setAgentFetch(f: ((url: string, init: RequestInit) => Promise<Response>) | null) {
  fetchImpl = f || ((u, i) => egressFetch(u, i));
}

/** Reads at most MAX_BODY bytes; a longer body is cut, never buffered whole. */
export async function readCapped(res: Response, max = MAX_BODY): Promise<string> {
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      chunks.push(value.subarray(0, value.byteLength - (size - max)));
      await reader.cancel().catch(() => {});
      break;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

export interface HttpOut {
  status: number;
  ok: boolean;
  text: string;
  json: any;
  headers: Headers;
}

export async function agentFetch(label: string, url: string, init: { method?: string; headers?: Record<string, string>; body?: any; timeoutMs: number; signal?: AbortSignal }): Promise<HttpOut> {
  assertEgress(url);
  const signal = init.signal ? AbortSignal.any([init.signal, AbortSignal.timeout(init.timeoutMs)]) : AbortSignal.timeout(init.timeoutMs);
  let res: Response;
  try {
    res = await fetchImpl(url, {
      method: init.method || (init.body !== undefined ? 'POST' : 'GET'),
      headers: { accept: 'application/json', ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}), ...init.headers },
      body: init.body === undefined ? undefined : typeof init.body === 'string' ? init.body : JSON.stringify(init.body),
      signal,
      redirect: 'error', // a redirect could leave the allowed network
    });
  } catch (e: any) {
    if (e?.name === 'TimeoutError' || (signal.aborted && (signal.reason as any)?.name === 'TimeoutError')) throw new FriendlyError(`${label} did not answer within ${Math.round(init.timeoutMs / 1000)} s.`);
    throw new FriendlyError(describeError(e, label));
  }
  const text = await readCapped(res);
  let json: any;
  try {
    json = text ? JSON.parse(text) : undefined;
  } catch {
    json = undefined;
  }
  return { status: res.status, ok: res.ok, text, json, headers: res.headers };
}

export function httpFail(label: string, r: HttpOut): never {
  const hint = r.status === 401 || r.status === 403 ? ' Check the access token.' : r.status === 404 ? ' Check the address.' : '';
  const body = r.text.replace(/\s+/g, ' ').slice(0, 200);
  throw new FriendlyError(`${label} answered HTTP ${r.status}.${hint}${body ? ` ${body}` : ''}`);
}

