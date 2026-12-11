// Anthropic Messages API (streaming). Used by 'anthropic', 'anthropic-compatible' gateways, Claude in
// Amazon Bedrock (bedrock-mantle) and Claude on Google Cloud (Vertex, :streamRawPredict). Tool calls
// arrive as tool_use blocks whose input is streamed as partial JSON; results go back as tool_result
// blocks in a user turn.
//
// Thinking within a job (docs/CORE_ROADMAP.md, stage 2D): when Claude calls tools, the whole assistant
// turn as it came (thinking blocks with their signatures, redacted thinking, text, tool_use) is kept on
// the first call (ToolCall.meta.anthropicTurn) and sent back unchanged, as Anthropic requires within a
// tool-use turn. The harness keeps such conversations append-only (facts.appendOnly). If a request is
// still refused because a block is "bound to a different conversation", it is sent once more with
// block_binding drop_block, and so are that conversation's later requests.
//
// Turning thinking on: the 5 family thinks when the request says nothing; Opus 4.6, 4.7, 4.8 and Sonnet 4.6
// think only when it sets thinking {type: 'adaptive'}, so they get it, and no temperature with it (Opus
// 4.7 and 4.8 refuse one). Older models are sent no thinking field (effort.ts, claudeThinking).
import type { ChatMessage, ChatRequest, Connection, ModelInfo, ProviderAdapter, StreamEvent } from './types.ts';
import { fetchJson, guardStream, joinUrl, newCallId, openStream, parseArgs, readSSE, safeJson, systemText, textOf, trimSlash, imagesOf } from './http.ts';
import { resolveBaseUrl } from './catalog.ts';
import { FriendlyError, ProviderHttpError } from './http.ts';
import { SEARCH_SYSTEM, readSearchReply, sameUrl, searchPrompt, type WebHit, type WebSearchOpts, type WebSearchOut } from './websearch.ts';
import { claudeThinking } from './effort.ts';

export const ANTHROPIC_VERSION = '2023-06-01';

type Block = Record<string, any>;

function userBlocks(content: ChatMessage['content']): Block[] {
  if (typeof content === 'string') return content ? [{ type: 'text', text: content }] : [];
  return content
    .map((p) => (p.type === 'text' ? (p.text ? { type: 'text', text: p.text } : null) : { type: 'image', source: { type: 'base64', media_type: p.mime, data: p.data } }))
    .filter(Boolean) as Block[];
}

/** The assistant turn as Claude returned it, when it was kept and still belongs to these calls. */
function keptTurn(m: ChatMessage): Block[] | null {
  const turn = m.toolCalls?.[0]?.meta?.anthropicTurn as Block[] | undefined;
  if (!Array.isArray(turn) || !turn.length) return null;
  const ids = turn.filter((b) => b.type === 'tool_use').map((b) => b.id);
  const calls = (m.toolCalls || []).map((c) => c.id);
  if (ids.length !== calls.length || ids.some((id, i) => id !== calls[i])) return null;
  return turn.map((b) => (b.type === 'tool_use' ? { type: 'tool_use', id: b.id, name: b.name, input: m.toolCalls!.find((c) => c.id === b.id)?.arguments ?? b.input ?? {} } : { ...b }));
}

/**
 * Sullam's messages as Anthropic's. With `mark`, the last block that message `mark.at` became is handed
 * back in `mark.block` (a cache mark goes there, stage 6G); never a thinking block, which takes none.
 */
export function anthropicMessages(msgs: ChatMessage[], mark?: { at: number; block?: Block }) {
  const out: { role: 'user' | 'assistant'; content: Block[] }[] = [];
  const push = (role: 'user' | 'assistant', blocks: Block[]) => {
    if (!blocks.length) return;
    if (mark && msgs[mark.at] === current) mark.block = [...blocks].reverse().find((b) => b.type !== 'thinking' && b.type !== 'redacted_thinking');
    const last = out[out.length - 1];
    if (last && last.role === role) last.content.push(...blocks);
    else out.push({ role, content: [...blocks] });
  };
  let current: ChatMessage | undefined;
  for (const m of msgs) {
    current = m;
    if (m.role === 'system') continue;
    if (m.role === 'user') push('user', userBlocks(m.content));
    else if (m.role === 'assistant') {
      const kept = keptTurn(m);
      if (kept) {
        push('assistant', kept);
        continue;
      }
      const blocks: Block[] = [];
      const text = textOf(m.content);
      if (text.trim()) blocks.push({ type: 'text', text });
      for (const tc of m.toolCalls || []) blocks.push({ type: 'tool_use', id: tc.id, name: tc.name, input: tc.arguments ?? {} });
      push('assistant', blocks);
    } else {
      // A tool's pictures go inside its result, as image blocks (stage 9B).
      const pics = imagesOf(m.content);
      const content = pics.length ? [{ type: 'text', text: textOf(m.content) || '(no output)' }, ...pics.map((p) => ({ type: 'image', source: { type: 'base64', media_type: p.mime, data: p.data } }))] : textOf(m.content) || '(no output)';
      push('user', [{ type: 'tool_result', tool_use_id: m.toolCallId, content, ...(m.isError ? { is_error: true } : {}) }]);
    }
  }
  // tool_result blocks must lead their user turn; the first turn must be the user's.
  for (const t of out) if (t.role === 'user') t.content.sort((a, b) => Number(b.type === 'tool_result') - Number(a.type === 'tool_result'));
  if (out[0]?.role !== 'user') out.unshift({ role: 'user', content: [{ type: 'text', text: '(continue)' }] });
  return out;
}

const STOP: Record<string, 'stop' | 'tool_calls' | 'length' | 'refusal'> = { end_turn: 'stop', stop_sequence: 'stop', tool_use: 'tool_calls', max_tokens: 'length', pause_turn: 'stop', refusal: 'refusal' };

const EPHEMERAL = { type: 'ephemeral' };

/** Removes every cache marker (a gateway that refuses them gets the same request without). */
function stripCache(body: Record<string, any>, errBody: string): boolean {
  if (!errBody.includes('cache_control')) return false;
  const walk = (v: any): void => {
    if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === 'object') {
      delete v.cache_control;
      Object.values(v).forEach(walk);
    }
  };
  walk(body);
  return true;
}

/** How a gateway says that it does not know a field of the request. */
const UNKNOWN_FIELD = /extra inputs are not permitted|unknown (field|parameter|argument|key)|unrecogni[sz]ed|unexpected (field|key|property|parameter|argument)|additional propert|not supported|does not support/i;
/** Each connection and model whose missing thinking was already logged. */
const thinkingDropped = new Set<string>();

/**
 * A gateway ('anthropic-compatible') that does not know the thinking field gets the same request without
 * it (the model then answers without thinking, as before), and the log says so once. Only when the error
 * says the field is unknown: Anthropic's own errors about thinking (a thinking block changed or missing in
 * the history) are real and are reported, never hidden by turning thinking off. Never for a refused
 * binding, which has its own recovery below.
 */
function noThinking(body: Record<string, any>, errBody: string, o: MessagesOpts): boolean {
  if (!o.gateway || !body.thinking || body.thinking.block_binding) return false;
  if (!/\bthinking\b/i.test(errBody) || !UNKNOWN_FIELD.test(errBody) || /bound to a different conversation/i.test(errBody)) return false;
  delete body.thinking;
  const key = `${o.label}|${body.model ?? ''}`;
  if (!thinkingDropped.has(key)) {
    thinkingDropped.add(key);
    console.warn(`[models] ${o.label} does not know the thinking field; ${body.model ?? 'the model'} is sent requests without it and answers without thinking`);
  }
  return true;
}

/** Conversations where a thinking block was refused as bound to another conversation: later requests drop such blocks. */
const dropBound = new Set<string>();
const BINDING_BETA = 'thinking-binding-controls-2026-08-01';

export interface MessagesOpts {
  url: string;
  headers: Record<string, string>;
  label: string;
  cache?: boolean;
  /** Keep thinking blocks with tool calls and send them back (see the top of this file). */
  keepThinking?: boolean;
  /** Claude on Google Cloud: the model is in the URL and the version in the body. */
  wire?: 'vertex';
  /** An Anthropic-compatible gateway, which may not know newer fields such as thinking. */
  gateway?: boolean;
}

export async function* messagesStream(req: ChatRequest, o: MessagesOpts): AsyncGenerator<StreamEvent> {
  const mark: { at: number; block?: Block } = { at: req.cacheAt ?? -1 };
  const messages = anthropicMessages(req.messages, mark);
  const body: Record<string, any> = o.wire === 'vertex' ? { anthropic_version: 'vertex-2023-10-16', max_tokens: req.maxTokens || 4096, messages, stream: true } : { model: req.model, max_tokens: req.maxTokens || 4096, messages, stream: true };
  const system = systemText(req.messages);
  const cache = !!(o.cache && req.cache !== false);
  if (system) body.system = cache ? [{ type: 'text', text: system, cache_control: EPHEMERAL }] : system;
  if (req.tools?.length) body.tools = req.tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters || { type: 'object', properties: {} } }));
  const thinks = claudeThinking(req.model);
  if (thinks === 'ask') body.thinking = { type: 'adaptive' };
  else if (req.temperature != null) body.temperature = req.temperature;
  if (req.effort) body.output_config = { effort: req.effort };
  // A last turn that must answer without tools keeps the same tool list (changing it would invalidate
  // the thinking already in the conversation) and is told not to call one.
  if (req.toolChoice === 'none' && body.tools?.length) body.tool_choice = { type: 'none' };
  if (cache) {
    // The four allowed breakpoints: tools, instructions, the conversation before the person's new message,
    // and everything so far. The next turn reads up to the last from the cache at a fraction of the input
    // price; the next message reads up to the third, since the new message and its context end with it.
    if (body.tools?.length) body.tools[body.tools.length - 1].cache_control = EPHEMERAL;
    if (mark.block) mark.block.cache_control = EPHEMERAL;
    const last = messages[messages.length - 1]?.content;
    if (last?.length) last[last.length - 1].cache_control = EPHEMERAL;
  }

  const conv = req.cacheKey || '';
  // The recovery goes into the thinking already asked for. A model that does not think here gets none:
  // adding thinking for it would turn thinking on halfway through the conversation.
  const binds = thinks !== 'off';
  const dropping = (b: Record<string, any>, h: Record<string, string>) => {
    b.thinking = { ...(b.thinking || { type: 'adaptive' }), block_binding: { prefix_mismatch_behavior: 'drop_block' } };
    return { ...h, 'anthropic-beta': [h['anthropic-beta'], BINDING_BETA].filter(Boolean).join(',') };
  };
  const headers = binds && conv && dropBound.has(conv) ? dropping(body, o.headers) : o.headers;
  const open = (h: Record<string, string>) => openStream(o.url, { headers: h, body, signal: req.signal, label: o.label, droppable: ['temperature', 'output_config', 'tool_choice'], onReject: (b, e) => stripCache(b, e) || noThinking(b, e, o) });
  let opened: Awaited<ReturnType<typeof openStream>>;
  try {
    opened = await open(headers);
  } catch (e) {
    // Something earlier in the conversation changed after Claude thought about it: the API's own
    // recovery is to drop those blocks, for this request and the conversation's later ones.
    if (!(e instanceof ProviderHttpError && e.status === 400 && /bound to a different conversation/i.test(e.body)) || !binds || body.thinking?.block_binding) throw e;
    if (conv) dropBound.add(conv);
    opened = await open(dropping(body, o.headers));
  }
  const { res, ctl } = opened;
  const blocks = new Map<number, { type: string; id?: string; name?: string; json: string; text: string; signature: string; data?: string }>();
  const calls: { id: string; name: string; arguments: Record<string, any> }[] = [];
  let stop = '';
  let ended = false;
  let usage: { inputTokens?: number; outputTokens?: number; cachedInputTokens?: number; cacheWriteTokens?: number } = {};

  for await (const m of readSSE(res, ctl, o.label)) {
    const j = safeJson<any>(m.data);
    if (!j) continue;
    switch (j.type || m.event) {
      case 'message_start': {
        // input_tokens counts only the uncached part; report the full prompt and the cached share separately.
        const u = j.message?.usage || {};
        const read = u.cache_read_input_tokens || 0;
        const write = u.cache_creation_input_tokens || 0;
        if (u.input_tokens != null) usage.inputTokens = u.input_tokens + read + write;
        if (read) usage.cachedInputTokens = read;
        if (write) usage.cacheWriteTokens = write;
        break;
      }
      case 'content_block_start': {
        const b = j.content_block || {};
        blocks.set(j.index, { type: b.type, id: b.id, name: b.name, json: '', text: b.text || b.thinking || '', signature: b.signature || '', data: b.data });
        if (b.type === 'text' && b.text) yield { type: 'text', delta: b.text };
        break;
      }
      case 'content_block_delta': {
        const d = j.delta || {};
        const b = blocks.get(j.index);
        if (d.type === 'text_delta' && d.text) {
          if (b) b.text += d.text;
          yield { type: 'text', delta: d.text };
        } else if (d.type === 'thinking_delta') {
          if (b) b.text += d.thinking || '';
          if (d.thinking) yield { type: 'reasoning', delta: d.thinking };
        } else if (d.type === 'signature_delta') {
          if (b) b.signature += d.signature || '';
        } else if (d.type === 'input_json_delta') {
          if (b) b.json += d.partial_json || '';
        }
        break;
      }
      case 'content_block_stop': {
        // Tool calls are handed over when the message ends, with the turn they belong to.
        const b = blocks.get(j.index);
        if (b?.type === 'tool_use' && b.name) calls.push({ id: b.id || newCallId(), name: b.name, arguments: parseArgs(b.json || '{}') });
        break;
      }
      case 'message_delta':
        if (j.delta?.stop_reason) stop = j.delta.stop_reason;
        if (j.usage?.output_tokens != null) usage.outputTokens = j.usage.output_tokens;
        break;
      case 'message_stop':
        ended = true;
        break;
      case 'error':
        yield { type: 'error', message: `${o.label}: ${j.error?.message || 'stream error'}${j.error?.type === 'overloaded_error' ? ' (overloaded, try again shortly)' : ''}.` };
        return;
    }
    if (ended) break;
  }
  if (!ended && !stop) {
    yield { type: 'error', message: `${o.label} closed the connection before the answer was complete.` };
    return;
  }
  // The turn as it came, in order, kept with the first call when it thought: it goes back unchanged.
  const order = [...blocks.entries()].sort((a, b) => a[0] - b[0]).map(([, b]) => b);
  const thought = order.some((b) => b.type === 'thinking' || b.type === 'redacted_thinking');
  const turn: Block[] | null =
    o.keepThinking && calls.length && thought
      ? order
          .map((b): Block | null =>
            b.type === 'thinking'
              ? { type: 'thinking', thinking: b.text, signature: b.signature }
              : b.type === 'redacted_thinking'
                ? { type: 'redacted_thinking', data: b.data }
                : b.type === 'text'
                  ? { type: 'text', text: b.text }
                  : b.type === 'tool_use'
                    ? { type: 'tool_use', id: calls.find((c) => c.id === b.id)?.id || b.id, name: b.name, input: parseArgs(b.json || '{}') }
                    : null,
          )
          .filter((b): b is Block => !!b && !(b.type === 'text' && !b.text))
      : null;
  for (const [i, c] of calls.entries()) yield { type: 'tool_call', call: i === 0 && turn ? { ...c, meta: { anthropicTurn: turn } } : c };
  if (usage.inputTokens != null || usage.outputTokens != null) yield { type: 'usage', ...usage };
  yield { type: 'done', stopReason: calls.length ? 'tool_calls' : STOP[stop] || 'stop' };
}

/**
 * Whether Claude's thinking is kept and sent back with tool calls on this connection: on for Anthropic,
 * Bedrock and Google Cloud; a gateway must say it passes thinking through (extra.keepThinking).
 */
export function keepsThinking(conn: Pick<Connection, 'kind' | 'extra'>, model = ''): boolean {
  const x = conn.extra || {};
  if (conn.kind === 'anthropic') return x.keepThinking !== false;
  if (conn.kind === 'anthropic-compatible') return x.keepThinking === true;
  if (conn.kind === 'bedrock') return x.api === 'anthropic' && x.keepThinking !== false;
  if (conn.kind === 'vertex') return /claude/i.test(model) && x.keepThinking !== false;
  return false;
}

/** Base without a trailing /v1, so both "https://host" and "https://host/v1" work. */
export const anthropicRoot = (base: string) => trimSlash(base).replace(/\/v1$/, '');

export function anthropicHeaders(conn: Connection, forceBearer = false): Record<string, string> {
  const h: Record<string, string> = { 'anthropic-version': ANTHROPIC_VERSION };
  if (conn.apiKey) {
    if (forceBearer || conn.extra?.auth === 'bearer') h.authorization = `Bearer ${conn.apiKey}`;
    else h['x-api-key'] = conn.apiKey;
  }
  return { ...h, ...(conn.headers || {}) };
}

export async function listAnthropicModels(root: string, headers: Record<string, string>, label: string): Promise<ModelInfo[]> {
  const j = await fetchJson<any>(joinUrl(root, 'v1/models?limit=100'), { headers, label });
  return (j.data || []).map((m: any) => ({ id: m.id, label: m.display_name, contextWindow: m.max_input_tokens, capabilities: ['chat', 'tools', 'vision'] as const }));
}

/**
 * One web search with the API's own search tool (the basic version, which every current model has).
 * A long search can pause; the paused turn is sent back as it is, at most twice.
 */
async function anthropicSearch(conn: Connection, model: string, query: string, o: WebSearchOpts): Promise<WebSearchOut> {
  const name = conn.name || 'Anthropic';
  const url = joinUrl(anthropicRoot(resolveBaseUrl(conn) || ''), 'v1/messages');
  const tool: Block = { type: 'web_search_20250305', name: 'web_search', max_uses: 3 };
  if (o.site) tool.allowed_domains = [o.site];
  const messages: Block[] = [{ role: 'user', content: searchPrompt(query, o) }];
  const found: WebHit[] = [];
  const quotes = new Map<string, string>();
  const queries: string[] = [];
  let text = '';
  let failed = '';
  for (let round = 0; round < 3; round++) {
    const j = await fetchJson<any>(url, { headers: anthropicHeaders(conn), label: name, body: { model, max_tokens: 2048, system: SEARCH_SYSTEM, messages, tools: [tool] }, signal: o.signal, timeoutMs: 120_000 });
    for (const b of j.content || []) {
      if (b.type === 'server_tool_use' && b.input?.query) queries.push(String(b.input.query));
      else if (b.type === 'web_search_tool_result') {
        if (Array.isArray(b.content)) for (const r of b.content) r?.url && found.push({ title: r.title || '', url: r.url, age: r.page_age || undefined });
        else if (b.content?.error_code) failed = String(b.content.error_code);
      } else if (b.type === 'text') {
        text += b.text || '';
        for (const c of b.citations || []) if (c?.url && c.cited_text && !quotes.has(sameUrl(c.url))) quotes.set(sameUrl(c.url), c.cited_text);
      }
    }
    if (j.stop_reason !== 'pause_turn') break;
    messages.push({ role: 'assistant', content: j.content });
  }
  if (!found.length && failed) throw new FriendlyError(`${name}: the web search did not run (${failed.replace(/_/g, ' ')}).`);
  for (const h of found) h.snippet = quotes.get(sameUrl(h.url));
  return { ...readSearchReply(text, found, o.count), queries };
}

function make(kind: 'anthropic' | 'anthropic-compatible', label: string): ProviderAdapter {
  return {
    kind,
    label,
    chat(conn, req) {
      const name = conn.name || label;
      const root = anthropicRoot(resolveBaseUrl(conn) || '');
      const cache = kind === 'anthropic' ? conn.extra?.promptCache !== false : conn.extra?.promptCache === true;
      return guardStream(name, req.signal, () => messagesStream(req, { url: joinUrl(root, 'v1/messages'), headers: anthropicHeaders(conn), label: name, cache, keepThinking: keepsThinking(conn), gateway: kind === 'anthropic-compatible' }));
    },
    listModels(conn) {
      return listAnthropicModels(anthropicRoot(resolveBaseUrl(conn) || ''), anthropicHeaders(conn), conn.name || label);
    },
    // Gateways rarely pass the API's own search through, so only the API itself searches.
    ...(kind === 'anthropic' ? { searches: () => true, search: anthropicSearch } : {}),
  };
}

export const anthropicAdapter = make('anthropic', 'Anthropic');
export const anthropicCompatibleAdapter = make('anthropic-compatible', 'Anthropic-compatible gateway');
