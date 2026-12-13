// OpenAI-style wire formats. Responses API (default for current OpenAI and xAI models, which need it
// for tools) and Chat Completions (local servers, gateways, extra.api = 'chat'). Azure and Bedrock
// reuse these streams with their own URLs and headers.
import type { AudioIn, ChatMessage, ChatRequest, Connection, ModelInfo, ProviderAdapter, StreamEvent, ToolCall, Transcript, ContentPart } from './types.ts';
import { dataUrl, describeError, fetchJson, FriendlyError, guardStream, httpError, joinUrl, newCallId, openStream, parseArgs, readSSE, safeJson, systemText, textOf, type PendingCall, imagesOf } from './http.ts';
import { assertEgress, egressFetch, EgressError } from '../integrations/egress.ts';
import { resolveBaseUrl } from './catalog.ts';
import { SEARCH_SYSTEM, readSearchReply, searchPrompt, type WebHit, type WebSearchOpts, type WebSearchOut } from './websearch.ts';

export interface WireOpts {
  url: string;
  headers: Record<string, string>;
  label: string;
  /** The connection's id: what a refused setting is remembered by (never the URL or the name, which other accounts share). */
  connId: string;
  /** 'openai' sends max_completion_tokens; others send max_tokens. */
  flavor?: 'openai' | 'compat';
  streamUsage?: boolean;
  /** Ask for encrypted reasoning items so reasoning models keep their thinking across tool calls (store:false). */
  keepReasoning?: boolean;
  store?: boolean;
  /** Override the model name sent on the wire (Azure deployments). */
  model?: string;
  /** Send req.cacheKey as prompt_cache_key (OpenAI routes repeats of a prefix to the same cache). */
  cacheKey?: boolean;
  /**
   * A person's ChatGPT plan (Sign in with ChatGPT): store stays false, temperature and output caps are
   * not accepted, and tools must be grouped in a namespace. Errors carry subscription_sharing_* codes.
   */
  plan?: boolean;
}

/** What each ChatGPT plan error means for the person, from OpenAI's Sign in with ChatGPT guide. */
export const PLAN_ERRORS: Record<string, string> = {
  subscription_sharing_usage_limit_exceeded: 'Your ChatGPT plan has reached its limit for Sullam. Check your usage at chatgpt.com/settings/usage, or pick another model.',
  subscription_sharing_user_not_eligible: 'This ChatGPT account or workspace cannot use its plan in other apps. Use an API key or your organisation’s models instead.',
  subscription_sharing_usage_unavailable: 'ChatGPT could not check your plan’s usage just now. Try again in a minute.',
  subscription_sharing_user_unavailable: 'ChatGPT could not reach your account details just now. Try again in a minute.',
  subscription_sharing_invalid_user: 'ChatGPT did not accept this sign-in. Sign in again in My AI accounts.',
  subscription_sharing_unsupported_capability: 'ChatGPT plans do not support part of this request.',
  subscription_sharing_route_not_supported: 'ChatGPT plans do not support this kind of request.',
};
export const planErrorCode = (body: string): string | undefined => body.match(/subscription_sharing_[a-z_]+|chatpass_v2_[a-z_]+/)?.[0];

/** Cached prompt tokens as each OpenAI-style server reports them (OpenAI, Azure, xAI, DeepSeek, vLLM). */
export function cachedTokens(u: any): number | undefined {
  const n = u?.input_tokens_details?.cached_tokens ?? u?.prompt_tokens_details?.cached_tokens ?? u?.prompt_cache_hit_tokens;
  return typeof n === 'number' && n > 0 ? n : undefined;
}

// ---- Chat Completions -----------------------------------------------------

function ccMessages(msgs: ChatMessage[]) {
  return withToolPictures(
    msgs,
    (pics) => ({ role: 'user', content: [{ type: 'text', text: TOOL_PICTURES }, ...pics.map((p) => ({ type: 'image_url', image_url: { url: dataUrl(p) } }))] }),
    ccMessage,
  );
}
function ccMessage(m: ChatMessage): any {
  if (m.role === 'system') return { role: 'system', content: textOf(m.content) };
  if (m.role === 'user')
    return {
      role: 'user',
      content: typeof m.content === 'string' ? m.content : m.content.map((p) => (p.type === 'text' ? { type: 'text', text: p.text } : { type: 'image_url', image_url: { url: dataUrl(p) } })),
    };
  if (m.role === 'assistant') {
    const out: any = { role: 'assistant', content: textOf(m.content) };
    if (m.toolCalls?.length)
      out.tool_calls = m.toolCalls.map((tc) => ({
        id: tc.id,
        type: 'function',
        function: { name: tc.name, arguments: JSON.stringify(tc.arguments ?? {}) },
        // Gemini's OpenAI-compatible endpoint returns thought signatures here and needs them back.
        ...(tc.meta?.extra_content ? { extra_content: tc.meta.extra_content } : {}),
      }));
    return out;
  }
  return { role: 'tool', tool_call_id: m.toolCallId, content: textOf(m.content) };
}

/** Said with the pictures a tool returned, which these APIs take only in a user message (stage 9B). */
const TOOL_PICTURES = 'The pictures the tool calls above returned:';
/**
 * Maps the messages, and after each run of tool results that carried pictures adds one message with them:
 * tool results must follow their call together, so the pictures come after the last of them.
 */
function withToolPictures(msgs: ChatMessage[], picturesMessage: (pics: Extract<ContentPart, { type: 'image' }>[]) => any, one: (m: ChatMessage) => any): any[] {
  const out: any[] = [];
  let pending: Extract<ContentPart, { type: 'image' }>[] = [];
  const flush = () => {
    if (pending.length) out.push(picturesMessage(pending));
    pending = [];
  };
  for (const m of msgs) {
    if (m.role !== 'tool') flush();
    out.push(one(m));
    if (m.role === 'tool') pending.push(...imagesOf(m.content));
  }
  flush();
  return out;
}

const isCompleteJson = (s: string) => !!s.trim() && safeJson(s) !== undefined;

export async function* chatCompletionsStream(req: ChatRequest, o: WireOpts): AsyncGenerator<StreamEvent> {
  const body: Record<string, any> = { model: o.model || req.model, messages: ccMessages(req.messages), stream: true };
  if (req.tools?.length) body.tools = req.tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters || { type: 'object', properties: {} } } }));
  if (req.temperature != null) body.temperature = req.temperature;
  if (req.maxTokens) body[o.flavor === 'openai' ? 'max_completion_tokens' : 'max_tokens'] = req.maxTokens;
  if (req.effort) body.reasoning_effort = req.effort;
  if (o.streamUsage !== false) body.stream_options = { include_usage: true };
  if (o.cacheKey && req.cacheKey) body.prompt_cache_key = req.cacheKey;

  const { res, ctl } = await openStream(o.url, { headers: o.headers, body, signal: req.signal, label: o.label });
  const calls: (PendingCall & { idx: number })[] = [];
  let finish = '';
  let ended = false;
  let refused = false;
  let usage: { inputTokens?: number; outputTokens?: number; cachedInputTokens?: number } | null = null;

  for await (const m of readSSE(res, ctl, o.label)) {
    if (m.data === '[DONE]') {
      ended = true;
      break;
    }
    const j = safeJson<any>(m.data);
    if (!j) continue;
    if (j.error) {
      yield { type: 'error', message: `${o.label}: ${j.error.message || JSON.stringify(j.error).slice(0, 200)}` };
      return;
    }
    if (j.usage) usage = { inputTokens: j.usage.prompt_tokens, outputTokens: j.usage.completion_tokens, cachedInputTokens: cachedTokens(j.usage) };
    const ch = j.choices?.[0];
    if (!ch) continue;
    const d = ch.delta || ch.message || {};
    const reasoning = d.reasoning_content ?? (typeof d.reasoning === 'string' ? d.reasoning : undefined);
    if (reasoning) yield { type: 'reasoning', delta: reasoning };
    // A refusal comes as its own text; it is shown as the answer and ends the turn as a refusal.
    if (typeof d.refusal === 'string' && d.refusal) {
      refused = true;
      yield { type: 'text', delta: d.refusal };
    }
    if (typeof d.content === 'string' && d.content) yield { type: 'text', delta: d.content };
    else if (Array.isArray(d.content)) {
      const t = d.content.map((p: any) => p?.text || '').join('');
      if (t) yield { type: 'text', delta: t };
    }
    for (const f of d.tool_calls || []) {
      const idx = typeof f.index === 'number' ? f.index : calls.length;
      let slot = f.id ? calls.find((c) => c.id === f.id) : undefined;
      if (!slot) {
        const byIdx = [...calls].reverse().find((c) => c.idx === idx);
        // Some local servers send every call whole at index 0: a new id, or a new name after
        // complete arguments, starts a new call.
        const fresh = byIdx && ((f.id && byIdx.id && byIdx.id !== f.id) || (f.function?.name && byIdx.name && isCompleteJson(byIdx.args)));
        slot = fresh ? undefined : byIdx;
      }
      if (!slot) {
        slot = { idx, key: `${idx}:${calls.length}`, id: f.id || '', name: '', args: '' };
        calls.push(slot);
      }
      if (f.id && !slot.id) slot.id = f.id;
      if (f.function?.name && !slot.name) slot.name = f.function.name;
      const a = f.function?.arguments;
      if (a != null) slot.args += typeof a === 'string' ? a : JSON.stringify(a);
      if (f.extra_content) slot.meta = { ...(slot.meta || {}), extra_content: f.extra_content };
    }
    if (ch.finish_reason) finish = ch.finish_reason;
  }

  if (!ended && !finish) {
    yield { type: 'error', message: `${o.label} closed the connection before the answer was complete.` };
    return;
  }
  for (const c of calls) if (c.name) yield { type: 'tool_call', call: { id: c.id || newCallId(), name: c.name, arguments: parseArgs(c.args), ...(c.meta ? { meta: c.meta } : {}) } };
  if (usage) yield { type: 'usage', ...usage };
  yield { type: 'done', stopReason: calls.some((c) => c.name) ? 'tool_calls' : finish === 'length' ? 'length' : refused ? 'refusal' : 'stop' };
}

// ---- Responses API --------------------------------------------------------

function respInput(msgs: ChatMessage[]) {
  const input: any[] = [];
  for (const m of msgs) {
    if (m.role === 'system') continue;
    if (m.role === 'user') {
      input.push({
        role: 'user',
        content: typeof m.content === 'string' ? m.content : m.content.map((p) => (p.type === 'text' ? { type: 'input_text', text: p.text } : { type: 'input_image', image_url: dataUrl(p) })),
      });
    } else if (m.role === 'assistant') {
      const text = textOf(m.content);
      if (text) input.push({ role: 'assistant', content: text });
      (m.toolCalls || []).forEach((tc, i) => {
        if (i === 0 && Array.isArray(tc.meta?.openaiReasoning)) input.push(...tc.meta!.openaiReasoning);
        // A call made from a tool namespace goes back with its namespace.
        input.push({ type: 'function_call', call_id: tc.id, name: tc.name, arguments: JSON.stringify(tc.arguments ?? {}), ...(tc.meta?.namespace ? { namespace: tc.meta.namespace } : {}) });
      });
    } else {
      input.push({ type: 'function_call_output', call_id: m.toolCallId, output: textOf(m.content) });
    }
    // Pictures a run of tool results carried, right after the last of them (stage 9B).
    const at = msgs.indexOf(m);
    if (m.role === 'tool' && msgs[at + 1]?.role !== 'tool') {
      const pics: Extract<ContentPart, { type: 'image' }>[] = [];
      for (let i = at; i >= 0 && msgs[i].role === 'tool'; i--) pics.unshift(...imagesOf(msgs[i].content));
      if (pics.length) input.push({ role: 'user', content: [{ type: 'input_text', text: TOOL_PICTURES }, ...pics.map((p) => ({ type: 'input_image', image_url: dataUrl(p) }))] });
    }
  }
  return input;
}

/** Each connection (by id) and model that refused reasoning.summary: later requests are sent without it (until a restart). */
const noSummary = new Set<string>();

export async function* responsesStream(req: ChatRequest, o: WireOpts): AsyncGenerator<StreamEvent> {
  const body: Record<string, any> = { model: o.model || req.model, input: respInput(req.messages), stream: true, store: o.store ?? false };
  const instructions = systemText(req.messages);
  if (instructions) body.instructions = instructions;
  const fns = (req.tools || []).map((t) => ({ type: 'function', name: t.name, description: t.description, parameters: t.parameters || { type: 'object', properties: {} }, strict: false }));
  if (fns.length) body.tools = o.plan ? [{ type: 'namespace', name: 'sullam', description: 'Sullam workspace: library, records, desks and drafts.', tools: fns }] : fns;
  if (req.temperature != null && !o.plan) body.temperature = req.temperature;
  if (req.maxTokens && !o.plan) body.max_output_tokens = req.maxTokens;
  // OpenAI sends a summary of the reasoning only when asked (reasoning.summary); it is what moves the line
  // under the question while the model thinks. Some organisations and gateways refuse it: it is then dropped
  // on its own, the thinking level stays, and the connection is not asked again. Other vendors on this wire
  // (xAI) are not asked.
  const summaryKey = `${o.connId}|${body.model}`;
  const summary = !!req.thinkingSummary && o.flavor === 'openai' && req.effort !== 'none' && !noSummary.has(summaryKey);
  if (req.effort) body.reasoning = { effort: req.effort, ...(summary ? { summary: 'auto' } : {}) };
  if (o.keepReasoning) body.include = ['reasoning.encrypted_content'];
  if (o.cacheKey && req.cacheKey) body.prompt_cache_key = req.cacheKey;

  let toolTries = 0;
  const dropped: string[] = [];
  const { res, ctl } = await openStream(o.url, {
    headers: o.headers,
    body,
    signal: req.signal,
    label: o.label,
    dropped,
    // A ChatGPT plan must keep store:false, so it is never dropped there.
    ...(o.plan ? { droppable: ['reasoning.summary', 'reasoning', 'include', 'prompt_cache_key'] } : {}),
    // The plan route's tool rules are still in preview: if it refuses the namespace, send the tools
    // ungrouped; if it refuses those too, answer without tools rather than not at all.
    onReject: o.plan
      ? (b, err) => {
          if (!b.tools || !/tool|namespace/i.test(err) || toolTries > 1) return false;
          toolTries++;
          if (toolTries === 1 && b.tools[0]?.type === 'namespace') b.tools = b.tools[0].tools;
          else delete b.tools;
          return true;
        }
      : undefined,
  });
  if (dropped.includes('reasoning.summary')) noSummary.add(summaryKey);
  const byItem = new Map<string, PendingCall>();
  const order: PendingCall[] = [];
  const reasoningItems: any[] = [];
  let status: 'completed' | 'incomplete' | null = null;
  let incompleteReason = '';
  let refused = false;
  let usage: { inputTokens?: number; outputTokens?: number; cachedInputTokens?: number } | null = null;

  const slotFor = (itemId: string, seed?: any) => {
    let s = byItem.get(itemId);
    if (!s) {
      s = { key: itemId, id: seed?.call_id || '', name: seed?.name || '', args: seed?.arguments || '' };
      byItem.set(itemId, s);
      order.push(s);
    }
    return s;
  };

  for await (const m of readSSE(res, ctl, o.label)) {
    if (m.data === '[DONE]') break;
    const j = safeJson<any>(m.data);
    if (!j) continue;
    const type: string = j.type || m.event;
    switch (type) {
      case 'response.output_text.delta':
        if (j.delta) yield { type: 'text', delta: j.delta };
        break;
      case 'response.refusal.delta':
        refused = true;
        if (j.delta) yield { type: 'text', delta: j.delta };
        break;
      case 'response.reasoning_summary_text.delta':
      case 'response.reasoning_text.delta':
        if (j.delta) yield { type: 'reasoning', delta: j.delta };
        break;
      case 'response.reasoning_summary_part.added':
        // A summary comes in parts, each a short paragraph: keep them apart.
        if (j.summary_index > 0) yield { type: 'reasoning', delta: '\n\n' };
        break;
      case 'response.output_item.added':
        if (j.item?.type === 'function_call') slotFor(j.item.id || j.item.call_id, j.item);
        break;
      case 'response.function_call_arguments.delta':
        slotFor(j.item_id).args += j.delta || '';
        break;
      case 'response.function_call_arguments.done':
        if (typeof j.arguments === 'string') slotFor(j.item_id).args = j.arguments;
        break;
      case 'response.output_item.done': {
        const it = j.item || {};
        if (it.type === 'function_call') {
          const s = slotFor(it.id || it.call_id, it);
          s.id = it.call_id || s.id;
          s.name = it.name || s.name;
          if (typeof it.arguments === 'string') s.args = it.arguments;
          if (it.namespace) s.meta = { ...(s.meta || {}), namespace: it.namespace };
        } else if (it.type === 'reasoning' && it.encrypted_content) {
          const { id: _drop, status: _s, ...keep } = it;
          reasoningItems.push(keep);
        }
        break;
      }
      case 'response.completed':
      case 'response.incomplete': {
        const r = j.response || {};
        status = type === 'response.completed' ? 'completed' : 'incomplete';
        incompleteReason = r.incomplete_details?.reason || '';
        if (r.usage) usage = { inputTokens: r.usage.input_tokens, outputTokens: r.usage.output_tokens, cachedInputTokens: cachedTokens(r.usage) };
        break;
      }
      case 'response.failed': {
        const code = j.response?.error?.code;
        yield { type: 'error', message: o.plan && PLAN_ERRORS[code] ? PLAN_ERRORS[code] : `${o.label}: ${j.response?.error?.message || 'the model failed to answer.'}` };
        return;
      }
      case 'error':
        yield { type: 'error', message: `${o.label}: ${j.message || j.error?.message || 'stream error.'}` };
        return;
    }
  }

  if (!status) {
    yield { type: 'error', message: `${o.label} closed the connection before the answer was complete.` };
    return;
  }
  const calls: ToolCall[] = order.filter((c) => c.name).map((c) => ({ id: c.id || newCallId(), name: c.name, arguments: parseArgs(c.args), ...(c.meta ? { meta: { ...c.meta } } : {}) }));
  if (calls.length && reasoningItems.length) calls[0].meta = { ...(calls[0].meta || {}), openaiReasoning: reasoningItems };
  for (const call of calls) yield { type: 'tool_call', call };
  if (usage) yield { type: 'usage', ...usage };
  yield { type: 'done', stopReason: calls.length ? 'tool_calls' : status === 'incomplete' && /max_output_tokens|length/.test(incompleteReason) ? 'length' : refused ? 'refusal' : 'stop' };
}

// ---- models and embeddings ------------------------------------------------

export async function listOpenAIModels(url: string, headers: Record<string, string>, label: string, signal?: AbortSignal): Promise<ModelInfo[]> {
  const j = await fetchJson<any>(url, { headers, label, signal });
  const rows: any[] = Array.isArray(j?.data) ? j.data : Array.isArray(j?.models) ? j.models : Array.isArray(j) ? j : [];
  return rows
    .map((r) => ({
      id: String(r.id || r.name || r.model || ''),
      label: r.name && r.name !== r.id ? String(r.name) : undefined,
      contextWindow: r.context_length || r.context_window || r.max_model_len || undefined,
    }))
    .filter((m) => m.id)
    .sort((a, b) => a.id.localeCompare(b.id));
}

export async function openAIEmbed(url: string, headers: Record<string, string>, label: string, model: string, inputs: string[]): Promise<number[][]> {
  const j = await fetchJson<any>(url, { headers, label, body: { model, input: inputs }, timeoutMs: 60_000 });
  return (j.data || []).sort((a: any, b: any) => (a.index ?? 0) - (b.index ?? 0)).map((d: any) => d.embedding as number[]);
}

/**
 * Speech-to-text through /audio/transcriptions (OpenAI, Azure, vLLM, Speaches, Groq, LocalAI ...).
 * Asks for segment timings (verbose_json); servers and models that only give plain JSON
 * (gpt-4o-transcribe, some gateways) are asked again without them.
 */
export async function openAITranscribe(url: string, headers: Record<string, string>, label: string, model: string, audio: AudioIn, opts: { lang?: string | null; signal?: AbortSignal } = {}): Promise<Transcript> {
  assertEgress(url);
  for (const format of ['verbose_json', 'json'] as const) {
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(audio.buf)], { type: audio.mime }), audio.name);
    form.append('model', model);
    form.append('response_format', format);
    if (format === 'verbose_json') form.append('timestamp_granularities[]', 'segment');
    if (opts.lang) form.append('language', opts.lang);
    const signal = opts.signal ? AbortSignal.any([opts.signal, AbortSignal.timeout(600_000)]) : AbortSignal.timeout(600_000);
    let res: Response;
    try {
      res = await egressFetch(url, { method: 'POST', headers: { accept: 'application/json', ...headers }, body: form, signal });
    } catch (e) {
      if (e instanceof EgressError) throw e;
      throw new FriendlyError(describeError(e, label));
    }
    if (!res.ok) {
      const err = await httpError(res, label);
      if (format === 'verbose_json' && (res.status === 400 || res.status === 422) && /response_format|verbose_json|timestamp/i.test(err.body)) continue;
      throw err;
    }
    const j = safeJson<any>(await res.text());
    if (!j || typeof j.text !== 'string') throw new FriendlyError(`${label}: the answer had no transcript text.`);
    const segments = Array.isArray(j.segments)
      ? j.segments
          .map((s: any) => ({ start: Number(s.start) || 0, end: Number(s.end) || Number(s.start) || 0, text: String(s.text || '').trim() }))
          .filter((s: any) => s.text)
      : [];
    return { text: j.text.trim(), segments, language: j.language ?? null, duration: Number(j.duration) || null };
  }
  throw new FriendlyError(`${label}: the server refused every transcript format.`);
}

// ---- adapters ---------------------------------------------------------------

const bearer = (conn: Connection): Record<string, string> => ({ ...(conn.apiKey ? { authorization: `Bearer ${conn.apiKey}` } : {}), ...(conn.headers || {}) });

/**
 * One web search with the Responses API's own search tool (OpenAI and xAI both offer it). Pages come
 * back three ways: the search call's sources, the answer's citations, and xAI's list of every page seen.
 */
async function responsesSearch(url: string, headers: Record<string, string>, label: string, kind: 'openai' | 'xai', model: string, query: string, o: WebSearchOpts): Promise<WebSearchOut> {
  const tool: Record<string, any> = { type: 'web_search' };
  if (o.site) tool.filters = { allowed_domains: [o.site] };
  const body: Record<string, any> = { model, instructions: SEARCH_SYSTEM, input: searchPrompt(query, o), tools: [tool], store: false };
  if (kind === 'openai') body.include = ['web_search_call.action.sources'];
  const j = await fetchJson<any>(url, { headers, label, body, signal: o.signal, timeoutMs: 120_000 });
  const found: WebHit[] = [];
  const queries: string[] = [];
  let text = '';
  for (const it of j.output || []) {
    if (it.type === 'web_search_call') {
      const a = it.action || {};
      for (const q of [a.query, ...(Array.isArray(a.queries) ? a.queries : [])]) if (typeof q === 'string' && q) queries.push(q);
      for (const src of a.sources || []) if (src?.url) found.push({ title: src.title || '', url: src.url });
    } else if (it.type === 'message')
      for (const c of it.content || []) {
        if (c.type === 'output_text') text += c.text || '';
        for (const a of c.annotations || []) if (a?.type === 'url_citation' && a.url) found.push({ title: a.title || '', url: a.url });
      }
  }
  for (const u of j.citations || []) if (typeof u === 'string') found.push({ title: '', url: u });
  return { ...readSearchReply(text, found, o.count), queries };
}

function family(kind: 'openai' | 'xai' | 'openai-compatible', label: string, defaultApi: 'responses' | 'chat'): ProviderAdapter {
  return {
    kind,
    label,
    chat(conn, req) {
      const base = resolveBaseUrl(conn)!;
      const api = conn.extra?.api || defaultApi;
      // xAI keeps a conversation on one cache server when it sees the same x-grok-conv-id.
      const headers = kind === 'xai' && req.cacheKey ? { 'x-grok-conv-id': req.cacheKey, ...bearer(conn) } : bearer(conn);
      const o: WireOpts = {
        url: joinUrl(base, api === 'chat' ? 'chat/completions' : 'responses'),
        headers,
        label: conn.name || label,
        connId: conn.id,
        flavor: kind === 'openai' ? 'openai' : 'compat',
        streamUsage: conn.extra?.streamUsage !== false,
        keepReasoning: kind === 'openai' && conn.extra?.keepReasoning !== false,
        store: conn.extra?.store === true,
        cacheKey: kind === 'openai' && conn.extra?.promptCache !== false,
      };
      return guardStream(o.label, req.signal, () => (api === 'chat' ? chatCompletionsStream(req, o) : responsesStream(req, o)));
    },
    listModels(conn) {
      return listOpenAIModels(joinUrl(resolveBaseUrl(conn)!, 'models'), bearer(conn), conn.name || label);
    },
    ...(kind === 'openai-compatible'
      ? {}
      : {
          searches: () => true,
          search: (conn: Connection, model: string, query: string, o: WebSearchOpts) => responsesSearch(joinUrl(resolveBaseUrl(conn)!, 'responses'), bearer(conn), conn.name || label, kind, model, query, o),
        }),
    ...(kind === 'xai'
      ? {}
      : {
          embed(conn: Connection, model: string, inputs: string[]) {
            return openAIEmbed(joinUrl(resolveBaseUrl(conn)!, 'embeddings'), bearer(conn), conn.name || label, model, inputs);
          },
          transcribe(conn: Connection, model: string, audio: AudioIn, opts?: { lang?: string | null; signal?: AbortSignal }) {
            return openAITranscribe(joinUrl(resolveBaseUrl(conn)!, 'audio/transcriptions'), bearer(conn), conn.name || label, model, audio, opts);
          },
        }),
  };
}

export const openaiAdapter = family('openai', 'OpenAI', 'responses');
export const xaiAdapter = family('xai', 'xAI Grok', 'responses');
export const compatibleAdapter = family('openai-compatible', 'OpenAI-compatible server', 'chat');
