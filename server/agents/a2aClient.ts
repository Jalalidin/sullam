// Sullam as an A2A client: hands a task to another organisation's agent (or another Sullam) by its
// agent card. Speaks A2A 1.0 (SendMessage, GetTask, TASK_STATE_*) and 0.3 (message/send, tasks/get).
import crypto from 'node:crypto';
import { FriendlyError, trimSlash } from '../providers/http.ts';
import { agentFetch, httpFail } from './net.ts';

const CARD_TIMEOUT_MS = 10_000;
const POLL_MS = 1_500;

export interface A2aEndpoint {
  url: string;
  version: '1.0' | '0.3';
  name?: string;
  description?: string;
  skills: { id: string; name: string }[];
  card: any;
}

/** Card URL candidates: the address itself if it is a card, else its well-known path. */
function cardUrls(url: string) {
  if (/\.json(\?|$)/.test(url)) return [url];
  const u = new URL(url);
  const out = [`${trimSlash(url)}/.well-known/agent-card.json`, `${u.origin}/.well-known/agent-card.json`, `${u.origin}/.well-known/agent.json`];
  return [...new Set(out)];
}

/** Reads the agent card and picks its JSON-RPC interface. Without a card, uses the address as the endpoint. */
export async function discover(label: string, url: string, headers: Record<string, string>, signal?: AbortSignal): Promise<A2aEndpoint> {
  for (const c of cardUrls(url)) {
    const r = await agentFetch(label, c, { headers, timeoutMs: CARD_TIMEOUT_MS, signal }).catch(() => null);
    if (!r?.ok || !r.json || typeof r.json !== 'object') continue;
    const card = r.json;
    const skills = (Array.isArray(card.skills) ? card.skills : []).slice(0, 30).map((s: any) => ({ id: String(s?.id || ''), name: String(s?.name || s?.id || '') }));
    const iface = (Array.isArray(card.supportedInterfaces) ? card.supportedInterfaces : []).find((i: any) => /jsonrpc/i.test(i?.protocolBinding || '') && i?.url);
    if (iface) return { url: iface.url, version: /^0\./.test(String(iface.protocolVersion || '')) ? '0.3' : '1.0', name: card.name, description: card.description, skills, card };
    if (card.url && (!card.preferredTransport || /jsonrpc/i.test(card.preferredTransport))) return { url: card.url, version: '0.3', name: card.name, description: card.description, skills, card };
    throw new FriendlyError(`${label}'s agent card offers no JSON-RPC interface; Sullam speaks A2A over JSON-RPC.`);
  }
  if (/\.json(\?|$)/.test(url)) throw new FriendlyError(`Could not read ${label}'s agent card at ${url}.`);
  return { url, version: '1.0', skills: [], card: null };
}

const FINAL = /COMPLETED|FAILED|CANCELED|CANCELLED|REJECTED|INPUT_REQUIRED|AUTH_REQUIRED|^completed$|^failed$|^canceled$|^rejected$|^input-required$|^auth-required$/;

function partsText(parts: any): string {
  return (Array.isArray(parts) ? parts : [])
    .map((p: any) => (typeof p?.text === 'string' ? p.text : p?.data !== undefined ? JSON.stringify(p.data) : ''))
    .filter(Boolean)
    .join('\n');
}

function taskAnswer(t: any): { state: string; text: string; note: string; id: string } {
  const state = String(t?.status?.state || '');
  const text = (Array.isArray(t?.artifacts) ? t.artifacts : []).map((a: any) => partsText(a?.parts)).filter(Boolean).join('\n\n');
  return { state, text, note: partsText(t?.status?.message?.parts), id: String(t?.id || '') };
}

export interface A2aResult {
  text: string;
  state: string;
  taskId?: string;
  version: string;
  endpoint: string;
}

export async function sendTask(
  label: string,
  ep: A2aEndpoint,
  o: { text: string; token: string | null; headers: Record<string, string>; skillId?: string; timeoutMs: number; signal?: AbortSignal; onProgress?: (s: string) => void },
): Promise<A2aResult> {
  const v1 = ep.version === '1.0';
  const headers = { ...o.headers, ...(o.token ? { authorization: `Bearer ${o.token}` } : {}), ...(v1 ? { 'a2a-version': '1.0' } : {}) };
  const deadline = Date.now() + o.timeoutMs;
  let id = 0;
  const call = async (method: string, params: any) => {
    const left = Math.max(1000, deadline - Date.now());
    const r = await agentFetch(label, ep.url, { headers, body: { jsonrpc: '2.0', id: ++id, method, params }, timeoutMs: left, signal: o.signal });
    if (!r.ok) httpFail(label, r);
    if (!r.json) throw new FriendlyError(`${label} did not answer with JSON-RPC.`);
    if (r.json.error) throw new FriendlyError(`${label}: ${r.json.error.message || 'error'} (${r.json.error.code ?? '?'})`);
    return r.json.result;
  };
  const message = v1
    ? { messageId: crypto.randomUUID(), role: 'ROLE_USER', parts: [{ text: o.text }] }
    : { kind: 'message', messageId: crypto.randomUUID(), role: 'user', parts: [{ kind: 'text', text: o.text }] };
  const params: any = { message, ...(o.skillId ? { metadata: { skillId: o.skillId } } : {}) };
  if (!v1) params.configuration = { blocking: true }; // 1.0 blocks by default
  o.onProgress?.(`sent the task to ${label}`);
  const res = await call(v1 ? 'SendMessage' : 'message/send', params);
  // A direct message answer, or a task to follow.
  const msg = res?.message || (res?.kind === 'message' ? res : null);
  if (msg) return { text: partsText(msg.parts), state: 'completed', version: ep.version, endpoint: ep.url };
  let task = res?.task || res;
  let a = taskAnswer(task);
  while (!FINAL.test(a.state)) {
    if (Date.now() > deadline) throw new FriendlyError(`${label} was still working after ${Math.round(o.timeoutMs / 1000)} s.${a.note ? ` Last note: ${a.note.slice(0, 200)}` : ''}`);
    o.onProgress?.(a.note ? `${label}: ${a.note.slice(0, 140)}` : `${label} is working…`);
    await new Promise((r) => setTimeout(r, POLL_MS));
    if (o.signal?.aborted) throw new FriendlyError('Stopped.');
    task = await call(v1 ? 'GetTask' : 'tasks/get', { id: a.id });
    task = task?.task || task;
    a = taskAnswer(task);
  }
  if (/FAILED|REJECTED|^failed$|^rejected$/.test(a.state)) throw new FriendlyError(`${label} could not do it${a.note ? `: ${a.note.slice(0, 300)}` : '.'}`);
  if (/CANCEL/i.test(a.state)) throw new FriendlyError(`${label} cancelled the task${a.note ? `: ${a.note.slice(0, 300)}` : '.'}`);
  if (/INPUT_REQUIRED|input-required|AUTH_REQUIRED|auth-required/.test(a.state)) {
    return { text: `${label} needs more from a person before it can finish: ${a.note || 'no details given'}`, state: a.state, taskId: a.id, version: ep.version, endpoint: ep.url };
  }
  return { text: a.text || a.note, state: a.state, taskId: a.id, version: ep.version, endpoint: ep.url };
}
