// Google Gemini API and Vertex AI, native generateContent streaming (each SSE event is a whole
// GenerateContentResponse, no [DONE]). Function calls carry thought signatures on Gemini 3; we keep
// them on ToolCall.meta.thoughtSignature and send them back unchanged on the same part. History that
// Sullam injected (calls made by another model) gets the documented skip value instead.
import type { ChatMessage, ChatRequest, Connection, ModelInfo, ProviderAdapter, StreamEvent, ToolCall, ToolSpec } from './types.ts';
import { fetchJson, guardStream, joinUrl, newCallId, openStream, ProviderHttpError, readSSE, safeJson, systemText, textOf, trimSlash, imagesOf } from './http.ts';
import { resolveBaseUrl } from './catalog.ts';
import { SEARCH_SYSTEM, readSearchReply, searchPrompt, type WebHit, type WebSearchOpts, type WebSearchOut } from './websearch.ts';
import { keepsThinking, messagesStream } from './anthropic.ts';

const SKIP_SIGNATURE = 'skip_thought_signature_validator';

function userParts(content: ChatMessage['content']) {
  if (typeof content === 'string') return content ? [{ text: content }] : [];
  return content.map((p) => (p.type === 'text' ? { text: p.text } : { inlineData: { mimeType: p.mime, data: p.data } })).filter((p: any) => p.inlineData || p.text);
}

export function geminiContents(msgs: ChatMessage[], needsSignature: boolean) {
  const contents: { role: 'user' | 'model'; parts: any[] }[] = [];
  const calls = new Map<string, ToolCall>();
  const push = (role: 'user' | 'model', parts: any[]) => {
    if (!parts.length) return;
    const last = contents[contents.length - 1];
    if (last && last.role === role) last.parts.push(...parts);
    else contents.push({ role, parts: [...parts] });
  };
  for (const m of msgs) {
    if (m.role === 'system') continue;
    if (m.role === 'user') push('user', userParts(m.content));
    else if (m.role === 'assistant') {
      const parts: any[] = [];
      const text = textOf(m.content);
      if (text) parts.push({ text });
      (m.toolCalls || []).forEach((tc, i) => {
        calls.set(tc.id, tc);
        const part: any = { functionCall: { name: tc.name, args: tc.arguments ?? {}, ...(tc.meta?.geminiId ? { id: tc.meta.geminiId } : {}) } };
        const sig = tc.meta?.thoughtSignature ?? (i === 0 && needsSignature ? SKIP_SIGNATURE : undefined);
        if (sig) part.thoughtSignature = sig;
        parts.push(part);
      });
      push('model', parts);
    } else {
      const call = calls.get(m.toolCallId || '');
      const text = textOf(m.content);
      const parsed = safeJson<any>(text);
      // A failed tool goes back under "error", the key Google's function-calling guide uses for failures.
      const response = m.isError ? { error: text } : parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : { result: text };
      // A tool's pictures go beside its response, as inline data (stage 9B).
      const pics = imagesOf(m.content).map((p) => ({ inlineData: { mimeType: p.mime, data: p.data } }));
      push('user', [{ functionResponse: { name: m.name || call?.name || 'tool', response, ...(call?.meta?.geminiId ? { id: call.meta.geminiId } : {}) } }, ...pics]);
    }
  }
  if (contents[0]?.role !== 'user') contents.unshift({ role: 'user', parts: [{ text: '(continue)' }] });
  return contents;
}

// The older `parameters` field accepts an OpenAPI subset; keep only what it understands.
const SCHEMA_KEYS = new Set(['type', 'format', 'description', 'nullable', 'enum', 'properties', 'required', 'items', 'minItems', 'maxItems', 'minimum', 'maximum', 'anyOf', 'title', 'minLength', 'maxLength', 'pattern']);
function openApiSubset(s: any): any {
  if (Array.isArray(s)) return s.map(openApiSubset);
  if (!s || typeof s !== 'object') return s;
  const out: any = {};
  for (const [k, v] of Object.entries(s)) {
    if (!SCHEMA_KEYS.has(k)) continue;
    // A field that is a free-form object (call_tool's arguments) has no properties to list, which this
    // older form refuses: it travels as JSON text instead, and Sullam reads either.
    if (k === 'properties' && v && typeof v === 'object')
      out[k] = Object.fromEntries(
        Object.entries(v).map(([pk, pv]: [string, any]) => [pk, pv?.type === 'object' && !Object.keys(pv.properties || {}).length ? { type: 'string', description: `${pv.description || ''} As JSON text.`.trim() } : openApiSubset(pv)]),
      );
    else if (k === 'type' && Array.isArray(v)) {
      out.type = v.find((t) => t !== 'null') || 'string';
      if (v.includes('null')) out.nullable = true;
    } else out[k] = openApiSubset(v);
  }
  return out;
}

function toolBlock(tools: ToolSpec[], mode: 'json' | 'openapi') {
  return [
    {
      functionDeclarations: tools.map((t) => ({
        name: t.name,
        description: t.description,
        ...(mode === 'json' ? { parametersJsonSchema: t.parameters || { type: 'object', properties: {} } } : { parameters: openApiSubset(t.parameters || { type: 'object', properties: {} }) }),
      })),
    },
  ];
}

const FINISH_ERROR: Record<string, string> = {
  SAFETY: 'the answer was blocked by the safety filter',
  RECITATION: 'the answer was blocked for recitation',
  PROHIBITED_CONTENT: 'the answer was blocked (prohibited content)',
  BLOCKLIST: 'the answer was blocked by a blocklist',
  SPII: 'the answer was blocked (sensitive personal data)',
  MALFORMED_FUNCTION_CALL: 'the model produced an invalid tool call',
};

async function* generateStream(req: ChatRequest, o: { url: string; headers: Record<string, string>; label: string; connId: string; needsSignature: boolean; schema: 'json' | 'openapi' }): AsyncGenerator<StreamEvent> {
  // Only for models that think (2.5 and later); an endpoint that refuses it gets the request again without,
  // and that connection and model are not asked again.
  const key = `${o.connId}|${modelId(req.model)}`;
  let summaries = !!req.thinkingSummary && THINKS.test(modelId(req.model)) && !noThoughts.has(key);
  const build = (schema: 'json' | 'openapi') => {
    const body: Record<string, any> = { contents: geminiContents(req.messages, o.needsSignature) };
    const system = systemText(req.messages);
    if (system) body.systemInstruction = { parts: [{ text: system }] };
    if (req.tools?.length) body.tools = toolBlock(req.tools, schema);
    const gc: Record<string, any> = {};
    if (req.temperature != null) gc.temperature = req.temperature;
    if (req.maxTokens) gc.maxOutputTokens = req.maxTokens;
    if (req.effort) gc.thinkingConfig = { thinkingLevel: req.effort };
    // Gemini sends its thoughts (a summary) only with includeThoughts. Its thought tokens are billed whether
    // or not the summary is sent, so asking for it adds no charge.
    if (summaries) gc.thinkingConfig = { ...(gc.thinkingConfig || {}), includeThoughts: true };
    if (Object.keys(gc).length) body.generationConfig = gc;
    return body;
  };
  const onReject = (b: Record<string, any>, err: string) => {
    const tc = b.generationConfig?.thinkingConfig;
    if (!tc?.includeThoughts || !/includeThoughts|include_thoughts/.test(err)) return false;
    summaries = false;
    noThoughts.add(key);
    const { includeThoughts: _drop, ...rest } = tc;
    b.generationConfig = { ...b.generationConfig };
    if (Object.keys(rest).length) b.generationConfig.thinkingConfig = rest;
    else delete b.generationConfig.thinkingConfig;
    if (!Object.keys(b.generationConfig).length) delete b.generationConfig;
    return true;
  };
  let opened;
  try {
    opened = await openStream(o.url, { headers: o.headers, body: build(o.schema), signal: req.signal, label: o.label, droppable: [], onReject });
  } catch (e) {
    // Older endpoints do not know parametersJsonSchema: retry with the OpenAPI subset.
    if (!(e instanceof ProviderHttpError && e.status === 400 && e.body.includes('parametersJsonSchema'))) throw e;
    opened = await openStream(o.url, { headers: o.headers, body: build('openapi'), signal: req.signal, label: o.label, droppable: [], onReject });
  }
  const { res, ctl } = opened;
  let finish = '';
  let calls = 0;
  let usage: { inputTokens?: number; outputTokens?: number; cachedInputTokens?: number } | null = null;

  for await (const m of readSSE(res, ctl, o.label)) {
    const j = safeJson<any>(m.data);
    if (!j) continue;
    if (j.error) {
      yield { type: 'error', message: `${o.label}: ${j.error.message || 'stream error'}` };
      return;
    }
    if (j.promptFeedback?.blockReason) {
      yield { type: 'error', message: `${o.label}: the request was blocked (${j.promptFeedback.blockReason}).` };
      return;
    }
    const cand = j.candidates?.[0];
    for (const p of cand?.content?.parts || []) {
      if (typeof p.text === 'string' && p.text) yield p.thought ? { type: 'reasoning', delta: p.text } : { type: 'text', delta: p.text };
      if (p.functionCall?.name) {
        calls++;
        const meta: Record<string, any> = {};
        if (p.thoughtSignature) meta.thoughtSignature = p.thoughtSignature;
        if (p.functionCall.id) meta.geminiId = p.functionCall.id;
        yield { type: 'tool_call', call: { id: p.functionCall.id || newCallId(), name: p.functionCall.name, arguments: p.functionCall.args || {}, ...(Object.keys(meta).length ? { meta } : {}) } };
      }
    }
    if (cand?.finishReason) finish = cand.finishReason;
    const u = j.usageMetadata;
    // Gemini 2.5+ caches repeated prefixes on its own and reports the hit in cachedContentTokenCount.
    if (u) usage = { inputTokens: u.promptTokenCount, outputTokens: (u.candidatesTokenCount || 0) + (u.thoughtsTokenCount || 0), cachedInputTokens: u.cachedContentTokenCount || undefined };
  }
  if (FINISH_ERROR[finish]) {
    yield { type: 'error', message: `${o.label}: ${FINISH_ERROR[finish]}.` };
    return;
  }
  if (!finish) {
    yield { type: 'error', message: `${o.label} closed the connection before the answer was complete.` };
    return;
  }
  if (usage) yield { type: 'usage', ...usage };
  yield { type: 'done', stopReason: calls ? 'tool_calls' : finish === 'MAX_TOKENS' ? 'length' : 'stop' };
}

const modelId = (m: string) => m.replace(/^(models\/|publishers\/google\/models\/)/, '');
/** Gemini models that think: 2.5 and later, not the picture, speech and audio models. */
const THINKS = /^gemini-(2\.5|[3-9]|\d{2})(?!.*-(image|tts|audio))/;
/** Each connection (by id) and model that refused includeThoughts: later requests are sent without it (until a restart). */
const noThoughts = new Set<string>();
const needsSig = (conn: Connection, model: string) => conn.extra?.thoughtSignatures ?? /gemini-([3-9]|\d{2})/.test(model);
const geminiRoot = (conn: Connection) => trimSlash(resolveBaseUrl(conn) || '').replace(/\/v1(beta\d*)?$/, '');
const keyHeaders = (conn: Connection): Record<string, string> => ({ ...(conn.apiKey ? { 'x-goog-api-key': conn.apiKey } : {}), ...(conn.headers || {}) });

/**
 * One web search with Grounding with Google Search. Google cites pages through its own redirect links,
 * titled with the site's name, so the model's own list is kept where its sites match those citations;
 * the redirect links are the fallback (reading one follows the redirect to the real page).
 */
async function geminiSearch(conn: Connection, model: string, query: string, o: WebSearchOpts): Promise<WebSearchOut> {
  const label = conn.name || 'Google Gemini';
  const j = await fetchJson<any>(joinUrl(geminiRoot(conn), `v1beta/models/${encodeURIComponent(modelId(model))}:generateContent`), {
    headers: keyHeaders(conn),
    label,
    body: { systemInstruction: { parts: [{ text: SEARCH_SYSTEM }] }, contents: [{ role: 'user', parts: [{ text: searchPrompt(query, o) }] }], tools: [{ google_search: {} }] },
    signal: o.signal,
    timeoutMs: 120_000,
  });
  const cand = j.candidates?.[0] || {};
  const text = (cand.content?.parts || []).filter((p: any) => !p.thought && typeof p.text === 'string').map((p: any) => p.text).join('');
  const gm = cand.groundingMetadata || {};
  const webs: { uri: string; title?: string }[] = (gm.groundingChunks || []).map((c: any) => c.web).filter((w: any) => w?.uri);
  const redirect = (u: string) => /vertexaisearch\.cloud\.google\.com\/grounding-api-redirect/.test(u);
  const direct: WebHit[] = webs.filter((w) => !redirect(w.uri)).map((w) => ({ title: w.title || '', url: w.uri }));
  const hosts = webs.filter((w) => redirect(w.uri)).map((w) => w.title || '').filter((t) => /\./.test(t));
  const out = readSearchReply(text, direct, o.count, hosts);
  if (!out.hits.length) out.hits = webs.slice(0, o.count).map((w) => ({ title: w.title || 'Google result', url: w.uri }));
  return { ...out, queries: Array.isArray(gm.webSearchQueries) ? gm.webSearchQueries.map(String) : [] };
}

export const geminiAdapter: ProviderAdapter = {
  kind: 'gemini',
  label: 'Google Gemini',
  chat(conn, req) {
    const label = conn.name || 'Google Gemini';
    const model = modelId(req.model);
    const url = joinUrl(geminiRoot(conn), `v1beta/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`);
    return guardStream(label, req.signal, () => generateStream(req, { url, headers: keyHeaders(conn), label, connId: conn.id, needsSignature: needsSig(conn, model), schema: conn.extra?.schemaField === 'parameters' ? 'openapi' : 'json' }));
  },
  async listModels(conn) {
    const out: ModelInfo[] = [];
    let token = '';
    for (let page = 0; page < 4; page++) {
      const j = await fetchJson<any>(joinUrl(geminiRoot(conn), `v1beta/models?pageSize=200${token ? `&pageToken=${encodeURIComponent(token)}` : ''}`), { headers: keyHeaders(conn), label: conn.name || 'Google Gemini' });
      for (const m of j.models || []) {
        const methods: string[] = m.supportedGenerationMethods || [];
        const caps: ModelInfo['capabilities'] = [];
        if (methods.includes('generateContent')) caps.push('chat', 'tools');
        if (methods.some((x) => /embed/i.test(x))) caps.push('embed');
        out.push({ id: modelId(m.name), label: m.displayName, contextWindow: m.inputTokenLimit, capabilities: caps });
      }
      token = j.nextPageToken || '';
      if (!token) break;
    }
    return out;
  },
  async embed(conn, model, inputs) {
    const id = modelId(model);
    const j = await fetchJson<any>(joinUrl(geminiRoot(conn), `v1beta/models/${encodeURIComponent(id)}:batchEmbedContents`), {
      headers: keyHeaders(conn),
      label: conn.name || 'Google Gemini',
      body: { requests: inputs.map((text) => ({ model: `models/${id}`, content: { parts: [{ text }] } })) },
      timeoutMs: 60_000,
    });
    return (j.embeddings || []).map((e: any) => e.values as number[]);
  },
  searches: () => true,
  search: geminiSearch,
};

// ---- Vertex AI ----------------------------------------------------------------

function vertexAuth(conn: Connection): Record<string, string> {
  const h: Record<string, string> = conn.extra?.auth === 'key' ? { 'x-goog-api-key': conn.apiKey || '' } : { authorization: `Bearer ${conn.apiKey || ''}` };
  if (conn.extra?.project && conn.extra?.auth !== 'key') h['x-goog-user-project'] = conn.extra.project;
  return { ...h, ...(conn.headers || {}) };
}

function vertexModelPath(conn: Connection, model: string) {
  const x = conn.extra || {};
  // Express mode (API key) uses the project-less path.
  if (x.auth === 'key' || !x.project) return `v1/publishers/google/models/${encodeURIComponent(model)}`;
  return `v1/projects/${encodeURIComponent(x.project)}/locations/${encodeURIComponent(x.location || 'global')}/publishers/google/models/${encodeURIComponent(model)}`;
}

export const vertexAdapter: ProviderAdapter = {
  kind: 'vertex',
  label: 'Google Vertex AI',
  chat(conn, req) {
    const label = conn.name || 'Google Vertex AI';
    const model = modelId(req.model);
    // Claude on Google Cloud: the Messages API at publishers/anthropic, the model in the URL.
    if (/^claude/i.test(model)) {
      const x = conn.extra || {};
      if (!x.project || x.auth === 'key')
        return guardStream(label, req.signal, async function* () {
          yield { type: 'error' as const, message: `${label}: Claude on Google Cloud needs the project and a sign-in token, not an API key.` };
        });
      const url = joinUrl(resolveBaseUrl(conn)!, `v1/projects/${encodeURIComponent(x.project)}/locations/${encodeURIComponent(x.location || 'global')}/publishers/anthropic/models/${encodeURIComponent(model)}:streamRawPredict`);
      return guardStream(label, req.signal, () => messagesStream(req, { url, headers: vertexAuth(conn), label, connId: conn.id, wire: 'vertex', cache: x.promptCache !== false, keepThinking: keepsThinking(conn, model) }));
    }
    const url = joinUrl(resolveBaseUrl(conn)!, `${vertexModelPath(conn, model)}:streamGenerateContent?alt=sse`);
    return guardStream(label, req.signal, () => generateStream(req, { url, headers: vertexAuth(conn), label, connId: conn.id, needsSignature: needsSig(conn, model), schema: conn.extra?.schemaField === 'parameters' ? 'openapi' : 'json' }));
  },
  async listModels(conn) {
    const j = await fetchJson<any>(joinUrl(resolveBaseUrl(conn)!, 'v1beta1/publishers/google/models?pageSize=100'), { headers: vertexAuth(conn), label: conn.name || 'Google Vertex AI' });
    return (j.publisherModels || []).map((m: any) => ({ id: String(m.name || '').split('/').pop() || '', label: m.versionId })).filter((m: ModelInfo) => m.id);
  },
  async embed(conn, model, inputs) {
    const j = await fetchJson<any>(joinUrl(resolveBaseUrl(conn)!, `${vertexModelPath(conn, modelId(model))}:predict`), {
      headers: vertexAuth(conn),
      label: conn.name || 'Google Vertex AI',
      body: { instances: inputs.map((content) => ({ content })) },
      timeoutMs: 60_000,
    });
    return (j.predictions || []).map((p: any) => p.embeddings?.values as number[]);
  },
};
