// What a model server on this network actually keeps. Ollama's OpenAI-compatible list does not say,
// and most machines keep 4,096 tokens unless num_ctx is raised. /api/tags and /api/show are read on
// the connection's own host only. An address found inside the reply is never called.
import { fetchJson } from './http.ts';
import { noteListed } from './facts.ts';
import type { Connection } from './types.ts';

const LOCAL = new Set(['openai-compatible', 'custom-http']);

/** OpenAI-compatible and custom HTTP servers. A cloud account is not asked for num_ctx. */
export const localKind = (kind: string) => LOCAL.has(kind);

/** The origin of the connection's own address, or null when it is not an http(s) URL. */
export function sameOrigin(baseUrl: string): string | null {
  try {
    const u = new URL(baseUrl);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    return u.origin;
  } catch {
    return null;
  }
}

function numCtxOf(j: any): number | null {
  const p = j?.parameters;
  if (p && typeof p === 'object') {
    const n = Number(p.num_ctx);
    if (Number.isFinite(n) && n >= 1000) return Math.floor(n);
  }
  if (typeof p === 'string') {
    const m = p.match(/(?:^|[\n\r])\s*num_ctx\s+(\d+)/);
    if (m && Number(m[1]) >= 1000) return Number(m[1]);
  }
  return null;
}

function maxOf(j: any): number | null {
  const info = j?.model_info;
  if (!info || typeof info !== 'object') return null;
  let best: number | null = null;
  for (const [k, v] of Object.entries(info)) {
    if (!String(k).endsWith('context_length')) continue;
    const n = Number(v);
    if (Number.isFinite(n) && n >= 1000) best = Math.floor(n);
  }
  return best;
}

/**
 * Ask this server what one model keeps. A show that answers but names no num_ctx uses Ollama's usual
 * 4,096. A show that fails (this server is not Ollama) leaves the size alone.
 */
export async function learnOne(conn: Pick<Connection, 'id' | 'kind' | 'baseUrl'>, model: string): Promise<{ kept: number; max: number | null } | null> {
  if (!localKind(conn.kind) || !conn.baseUrl || !model) return null;
  const origin = sameOrigin(conn.baseUrl);
  if (!origin) return null;
  let show: any;
  try {
    show = await fetchJson(`${origin}/api/show`, { method: 'POST', body: { model, name: model }, label: 'Model context', timeoutMs: 8_000 });
  } catch {
    return null;
  }
  const kept = numCtxOf(show) ?? 4096;
  noteListed(conn.id, [{ id: model, contextWindow: kept }]);
  return { kept, max: maxOf(show) };
}

/** One /api/tags, then /api/show for the models just listed, on this host only. Failures are ignored. */
export async function learnLocalModels(conn: Pick<Connection, 'id' | 'kind' | 'baseUrl'>, models: string[]): Promise<void> {
  if (!localKind(conn.kind) || !conn.baseUrl) return;
  const origin = sameOrigin(conn.baseUrl);
  if (!origin) return;
  try {
    await fetchJson(`${origin}/api/tags`, { label: 'Model tags', timeoutMs: 8_000 });
  } catch {
    /* a server that is not Ollama has nothing at /api/tags */
  }
  for (const name of [...new Set(models.filter(Boolean))].slice(0, 40)) await learnOne(conn, name);
}

/** A fact at the start of a long test prompt. The reply repeats it when the server kept the start. */
export const OPENING_FACT = 'The opening code is KEEP-4417';

/** About 6,000 tokens of padding, with the fact first. */
export const contextProbePrompt = () => `${OPENING_FACT}\n${'x'.repeat(24_000)}\nRepeat the opening code.`;

export const probeKeptFact = (reply: string) => reply.includes(OPENING_FACT);
