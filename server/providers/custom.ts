// "Any HTTP model API": for model servers that speak none of the OpenAI, Anthropic or Gemini
// formats. The admin writes the request body as a JSON template with placeholders and, if needed,
// says where the answer sits in the reply. Tools work through the prompt: the model is asked to
// answer with <tool_call>{...}</tool_call>, which becomes an ordinary tool call here, so the agent
// harness never knows the difference.
import { jsonSpot } from '../errors.ts';
import type { ChatMessage, ChatRequest, Connection, ProviderAdapter, StreamEvent, ToolSpec } from './types.ts';
import { FriendlyError, describeError, fetchJson, guardStream, newCallId, openStream, parseArgs, pick, readSSE, safeJson, systemText, textOf, type CallCtl } from './http.ts';
import { resolveBaseUrl } from './catalog.ts';
import { factsFor } from './facts.ts';

export const PLACEHOLDERS = ['messages', 'turns', 'system', 'prompt', 'last_user', 'model', 'max_tokens', 'temperature', 'num_ctx'] as const;
type Placeholder = (typeof PLACEHOLDERS)[number];

/** Where common APIs put the answer, tried in order when the admin leaves "Where the answer is" empty. */
const ANSWER_PATHS = ['choices.0.message.content', 'choices.0.text', 'message.content', 'response', 'generated_text', '0.generated_text', 'output', 'text', 'content.0.text', 'candidates.0.content.parts.0.text', 'answer', 'result', 'data.text'];
/** The same for one streamed piece. */
const PIECE_PATHS = ['choices.0.delta.content', 'choices.0.text', 'delta.text', 'token.text', 'message.content', 'response', 'text', 'candidates.0.content.parts.0.text', 'content', 'output'];

const TOOL_OPEN = '<tool_call>';
const TOOL_CLOSE = '</tool_call>';

// ---- the request ------------------------------------------------------------

/** Tool instructions added to the system text. Compact: schemas are minified and only names, descriptions and arguments are sent. */
export function toolPrompt(tools: ToolSpec[]): string {
  const lines = tools.map((t) => `- ${t.name}: ${t.description.replace(/\s+/g, ' ').trim()}\n  arguments: ${JSON.stringify(t.parameters || { type: 'object', properties: {} })}`);
  return [
    'You can use tools. To call one, reply with only this, and nothing after it:',
    `${TOOL_OPEN}{"name": "tool_name", "arguments": {...}}${TOOL_CLOSE}`,
    'You may put several calls in one reply, each in its own tag. Results come back as <tool_result name="...">...</tool_result>. When you have what you need, answer normally without any tags.',
    'Tools:',
    ...lines,
  ].join('\n');
}

type Turn = { role: 'system' | 'user' | 'assistant'; content: string };

/** The conversation as plain role/text turns. Tool calls and results are written as tags; images are noted, not sent. */
/**
 * `pictures: 'mark'`: the pictures go with the message by another way (Claude Code's input, stage 7F), so the
 * text marks where each one was ("[picture 1 attached]") instead of saying it was not sent.
 */
export function plainTurns(msgs: ChatMessage[], tools: ToolSpec[] | undefined, useTools: boolean, pictures: 'note' | 'mark' = 'note'): Turn[] {
  let pic = 0;
  const out: Turn[] = [];
  const push = (role: Turn['role'], text: string) => {
    if (!text) return;
    const last = out[out.length - 1];
    if (last && last.role === role) last.content += `\n\n${text}`;
    else out.push({ role, content: text });
  };
  const sys = [systemText(msgs), useTools && tools?.length ? toolPrompt(tools) : ''].filter(Boolean).join('\n\n');
  if (sys) out.push({ role: 'system', content: sys });
  for (const m of msgs) {
    if (m.role === 'system') continue;
    const images = Array.isArray(m.content) ? m.content.filter((p) => p.type === 'image').length : 0;
    const marks = pictures === 'mark' ? Array.from({ length: images }, () => `[picture ${++pic} attached]`).join(' ') : '';
    const text = textOf(m.content) + (!images ? '' : marks ? `\n${marks}` : `\n[${images} image${images > 1 ? 's' : ''} not sent: this connection is text only]`);
    if (m.role === 'user') push('user', text);
    else if (m.role === 'assistant') {
      const calls = (m.toolCalls || []).map((c) => `${TOOL_OPEN}${JSON.stringify({ name: c.name, arguments: c.arguments ?? {} })}${TOOL_CLOSE}`);
      push('assistant', [text.trim(), ...calls].filter(Boolean).join('\n'));
    } else push('user', `<tool_result name="${m.name || 'tool'}">\n${text || '(no output)'}\n</tool_result>`);
  }
  return out;
}

/** One flat transcript for servers that take a single string (raw "generate" endpoints). */
export function transcript(turns: Turn[]): string {
  const label = { system: 'System', user: 'User', assistant: 'Assistant' } as const;
  return `${turns.map((t) => `${label[t.role]}: ${t.content}`).join('\n\n')}\n\nAssistant:`;
}

/**
 * Fills a JSON template. A placeholder that is a whole JSON string ("{{messages}}") becomes the
 * value itself (array, number or string); one inside a longer string ("Q: {{last_user}}") is
 * escaped into it; one outside quotes ({{max_tokens}}) is written as JSON.
 */
export function fillTemplate(tpl: string, values: Partial<Record<Placeholder, unknown>>): string {
  let out = '';
  let inStr = false;
  let i = 0;
  while (i < tpl.length) {
    const ch = tpl[i];
    if (tpl.startsWith('{{', i)) {
      const end = tpl.indexOf('}}', i + 2);
      const name = end > 0 ? tpl.slice(i + 2, end).trim() : '';
      if (end > 0 && (PLACEHOLDERS as readonly string[]).includes(name)) {
        const v = values[name as Placeholder] ?? null;
        const whole = inStr && out.endsWith('"') && !out.endsWith('\\"') && tpl[end + 2] === '"';
        if (whole) {
          out = out.slice(0, -1) + JSON.stringify(v);
          i = end + 3;
          inStr = false;
        } else if (inStr) {
          out += JSON.stringify(typeof v === 'string' ? v : JSON.stringify(v)).slice(1, -1);
          i = end + 2;
        } else {
          out += JSON.stringify(v);
          i = end + 2;
        }
        continue;
      }
    }
    if (ch === '\\' && inStr) {
      out += tpl.slice(i, i + 2);
      i += 2;
      continue;
    }
    if (ch === '"') inStr = !inStr;
    out += ch;
    i++;
  }
  return out;
}

/** Problems with a template the admin typed, or '' when it is usable. Checked on save and before every call. */
export function checkTemplate(tpl: string | undefined): string {
  if (!tpl?.trim()) return 'Write the request body (a JSON template).';
  const unknown = [...tpl.matchAll(/\{\{\s*([^}]*?)\s*\}\}/g)].map((m) => m[1]).filter((n) => !(PLACEHOLDERS as readonly string[]).includes(n));
  if (unknown.length) return `Unknown placeholder {{${unknown[0]}}}. Use ${PLACEHOLDERS.map((p) => `{{${p}}}`).join(', ')}.`;
  if (!/\{\{\s*(messages|turns|prompt|last_user)\s*\}\}/.test(tpl)) return 'The template never sends the conversation: add {{messages}}, {{prompt}} or {{last_user}}.';
  try {
    JSON.parse(fillTemplate(tpl, sample));
  } catch (e) {
    return `The request body is not valid JSON once filled in${jsonSpot(e)}. Check the quotes around each {{placeholder}}.`;
  }
  return '';
}

const sample: Record<Placeholder, unknown> = { messages: [{ role: 'user', content: 'hi' }], turns: [{ role: 'user', content: 'hi' }], system: 'Be brief.', prompt: 'User: hi\n\nAssistant:', last_user: 'hi', model: 'm', max_tokens: 16, temperature: 0.2, num_ctx: 4096 };

/** Tokens this server keeps, for {{num_ctx}}. An admin's number wins; otherwise a size the server itself reported. Null when the size is still the default guess, so the field is left out. */
export function numCtxValue(conn: Connection, model: string): number | null {
  const set = Number(conn.extra?.numCtx);
  if (Number.isFinite(set) && set >= 1000) return Math.floor(set);
  const f = factsFor(conn, model);
  if (f.source !== 'default' && f.contextWindow >= 1000) return f.contextWindow;
  return null;
}

/** Error text for the admin form, or '' when the custom settings are usable. */
export function checkCustomExtra(x: Record<string, any>): string {
  const t = checkTemplate(x.bodyTemplate);
  if (t) return t;
  for (const k of ['responsePath', 'streamPath'])
    if (x[k] && !/^[\w$-]+(\.[\w$-]+|\[\d+\])*$/.test(String(x[k]).replace(/^\[\d+\]/, '0'))) return `"${x[k]}" is not a path. Use dots and numbers, e.g. choices.0.message.content`;
  if (x.authHeader && !/^[A-Za-z0-9-]{1,60}$/.test(x.authHeader)) return 'The key header name may only use letters, digits and dashes.';
  return '';
}

function headersFor(conn: Connection): Record<string, string> {
  const x = conn.extra || {};
  const h: Record<string, string> = {};
  if (conn.apiKey && x.auth !== 'none') {
    if (x.auth === 'header') h[(x.authHeader || 'x-api-key').toLowerCase()] = conn.apiKey;
    else h.authorization = `Bearer ${conn.apiKey}`;
  }
  return { ...h, ...(conn.headers || {}) };
}

// ---- the answer -------------------------------------------------------------

function firstString(v: any, paths: string[]): string | undefined {
  for (const p of paths) {
    const s = pick(v, p);
    if (typeof s === 'string') return s;
  }
  return undefined;
}

type Usage = { inputTokens?: number; outputTokens?: number };
/** Token counts in the OpenAI, Anthropic, Ollama or Gemini shape, whichever is present. */
export function usageOf(j: any): Usage | undefined {
  if (!j || typeof j !== 'object') return undefined;
  const num = (v: any) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
  const u = j.usage || {};
  const g = j.usageMetadata || {};
  const input = num(u.prompt_tokens) ?? num(u.input_tokens) ?? num(j.prompt_eval_count) ?? num(g.promptTokenCount);
  const output = num(u.completion_tokens) ?? num(u.output_tokens) ?? num(j.eval_count) ?? num(g.candidatesTokenCount);
  return input != null || output != null ? { inputTokens: input, outputTokens: output } : undefined;
}

/**
 * Splits streamed text into ordinary text and <tool_call> blocks. Text that might be the start of
 * a tag is held back, so a half-written tag never reaches the screen.
 *
 * Given the names of the tools offered, a reply that is nothing but one call's JSON (or a list of them),
 * written without its block, is read as that call: models on a plan sometimes drop the block. A reply
 * that opens with "{" or a fenced block is held back until it can be told apart from an ordinary answer.
 */
export class ToolTagParser {
  private buf = '';
  private inside = false;
  private bare: 'unknown' | 'maybe' | 'no' = 'unknown';
  private held = '';
  calls = 0;
  constructor(
    private enabled: boolean,
    private known?: Set<string>,
  ) {}

  push(delta: string): StreamEvent[] {
    if (!this.enabled) return delta ? [{ type: 'text', delta }] : [];
    if (this.known?.size && this.bare !== 'no') {
      this.held += delta;
      if (this.bare === 'unknown') {
        const lead = this.held.trimStart();
        if (!lead) return [];
        if (lead[0] === '{' || /^```(?:json)?\s*\{/i.test(lead)) this.bare = 'maybe';
        else if (lead[0] === '`' && lead.length < 12 && /^`{1,3}(?:j(?:s(?:o(?:n)?)?)?)?\s*$/i.test(lead)) return [];
        else this.bare = 'no';
      }
      // Nothing that long is a call written without its block.
      if (this.bare === 'maybe' && this.held.length > 40_000) this.bare = 'no';
      if (this.bare === 'maybe') return [];
      delta = this.held;
      this.held = '';
    }
    return this.scan(delta);
  }

  private scan(delta: string): StreamEvent[] {
    this.buf += delta;
    const out: StreamEvent[] = [];
    for (;;) {
      if (!this.inside) {
        const at = this.buf.indexOf(TOOL_OPEN);
        if (at >= 0) {
          if (at > 0) out.push({ type: 'text', delta: this.buf.slice(0, at) });
          this.buf = this.buf.slice(at + TOOL_OPEN.length);
          this.inside = true;
          continue;
        }
        const keep = heldBack(this.buf);
        const ready = this.buf.slice(0, this.buf.length - keep);
        if (ready) out.push({ type: 'text', delta: ready });
        this.buf = this.buf.slice(this.buf.length - keep);
        return out;
      }
      const end = this.buf.indexOf(TOOL_CLOSE);
      if (end < 0) return out;
      out.push(...this.call(this.buf.slice(0, end)));
      this.buf = this.buf.slice(end + TOOL_CLOSE.length);
      this.inside = false;
    }
  }

  /** End of the answer: an unclosed tag is still tried as a call (models often drop the closing tag). */
  finish(): StreamEvent[] {
    if (!this.enabled) return [];
    let early: StreamEvent[] = [];
    if (this.held) {
      const held = this.held;
      this.held = '';
      const calls = this.bareCalls(held);
      if (calls) return calls;
      early = this.scan(held);
    }
    return [...early, ...this.rest()];
  }

  private rest(): StreamEvent[] {
    const rest = this.buf;
    this.buf = '';
    if (this.inside) {
      this.inside = false;
      const ev = this.call(rest);
      return ev.length && ev[0].type === 'tool_call' ? ev : [{ type: 'text', delta: TOOL_OPEN + rest }];
    }
    return rest ? [{ type: 'text', delta: rest }] : [];
  }

  /** A whole reply that is only a known tool's call (or a list of them) as JSON, without its block. */
  private bareCalls(text: string): StreamEvent[] | null {
    const body = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
    const j = safeJson<any>(body);
    const list: any[] = Array.isArray(j) ? j : j && typeof j === 'object' ? [j] : [];
    if (!list.length) return null;
    const out: StreamEvent[] = [];
    for (const x of list) {
      const name = x && typeof x === 'object' ? x.name || x.tool || x.function?.name : undefined;
      const args = x?.arguments ?? x?.parameters ?? x?.args ?? x?.input ?? x?.function?.arguments;
      if (typeof name !== 'string' || !this.known!.has(name) || args == null || (typeof args !== 'object' && typeof args !== 'string')) return null;
      out.push({ type: 'tool_call', call: { id: newCallId(), name, arguments: parseArgs(args) } });
    }
    this.calls += out.length;
    return out;
  }

  private call(raw: string): StreamEvent[] {
    const body = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
    const j = safeJson<any>(body);
    const name = j && typeof j === 'object' ? j.name || j.tool || j.function?.name : undefined;
    if (typeof name !== 'string' || !name) return [{ type: 'text', delta: `${TOOL_OPEN}${raw}${TOOL_CLOSE}` }];
    this.calls++;
    const args = j.arguments ?? j.parameters ?? j.args ?? j.input ?? j.function?.arguments ?? {};
    return [{ type: 'tool_call', call: { id: newCallId(), name, arguments: parseArgs(args) } }];
  }
}

/** How many trailing characters could be the start of "<tool_call>". */
function heldBack(s: string): number {
  for (let n = Math.min(TOOL_OPEN.length - 1, s.length); n > 0; n--) if (TOOL_OPEN.startsWith(s.slice(-n))) return n;
  return 0;
}

/** Newline-delimited JSON (Ollama's native API and others). Bumps the idle timer on every chunk. */
async function* readLines(res: Response, ctl: CallCtl, label: string): AsyncGenerator<string> {
  if (!res.body) return;
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  try {
    for (;;) {
      let chunk: ReadableStreamReadResult<Uint8Array>;
      try {
        chunk = await reader.read();
      } catch (e) {
        throw new FriendlyError(describeError(e, label, ctl));
      }
      if (chunk.done) break;
      ctl.bump();
      buf += dec.decode(chunk.value, { stream: true });
      if (buf.length > 4_000_000) throw new FriendlyError(`${label} sent a line longer than 4 MB.`);
      let i: number;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (line) yield line;
      }
    }
    buf += dec.decode();
    if (buf.trim()) yield buf.trim();
  } finally {
    ctl.end();
    reader.cancel().catch(() => {});
  }
}

async function* customStream(conn: Connection, req: ChatRequest, label: string): AsyncGenerator<StreamEvent> {
  const x = conn.extra || {};
  const url = resolveBaseUrl(conn);
  if (!url) throw new FriendlyError(`${label}: set the address of the model API.`);
  const problem = checkTemplate(x.bodyTemplate);
  if (problem) throw new FriendlyError(`${label}: ${problem}`);
  const useTools = x.tools !== 'none';
  const turns = plainTurns(req.messages, req.tools, useTools);
  const lastUser = [...turns].reverse().find((t) => t.role === 'user')?.content || '';
  const ctx = numCtxValue(conn, req.model);
  const values: Record<Placeholder, unknown> = {
    messages: turns,
    turns: turns.filter((t) => t.role !== 'system'),
    system: turns[0]?.role === 'system' ? turns[0].content : '',
    prompt: transcript(turns),
    last_user: lastUser,
    model: req.model,
    max_tokens: req.maxTokens || 1024,
    temperature: req.temperature ?? 0.2,
    num_ctx: ctx,
  };
  let body: Record<string, any>;
  try {
    body = JSON.parse(fillTemplate(x.bodyTemplate, values));
  } catch (e) {
    throw new FriendlyError(`${label}: the request body is not valid JSON once filled in${jsonSpot(e)}.`);
  }
  // A template that asks for num_ctx leaves it out until the size is known, so an older server sees the same body as before.
  if (ctx == null) {
    if (body.options && typeof body.options === 'object') delete body.options.num_ctx;
    delete body.num_ctx;
  }
  const headers = headersFor(conn);
  const parser = new ToolTagParser(useTools && !!req.tools?.length, new Set([...(req.tools || []).map((t) => t.name), ...(req.alsoKnown || [])]));
  let usage: Usage | undefined;
  const mode = x.stream === 'sse' || x.stream === 'ndjson' ? x.stream : 'none';

  if (mode === 'none') {
    const j = await fetchJson<any>(url, { headers, body, signal: req.signal, label, timeoutMs: 120_000 });
    const text = x.responsePath ? pick(j, x.responsePath) : firstString(j, ANSWER_PATHS);
    if (typeof text !== 'string') {
      const seen = JSON.stringify(j).slice(0, 160);
      throw new FriendlyError(`${label} answered, but the text was not found${x.responsePath ? ` at "${x.responsePath}"` : ''}. Set "Where the answer is". The reply began: ${seen}`);
    }
    yield* parser.push(text);
    usage = usageOf(j);
  } else {
    const { res, ctl } = await openStream(url, { headers: mode === 'ndjson' ? { accept: 'application/x-ndjson', ...headers } : headers, body, signal: req.signal, label, droppable: [] });
    const paths = x.streamPath ? [x.streamPath] : PIECE_PATHS;
    const pieces = mode === 'sse' ? (async function* () { for await (const m of readSSE(res, ctl, label)) yield m.data; })() : readLines(res, ctl, label);
    for await (const data of pieces) {
      if (data.trim() === '[DONE]') break;
      const j = safeJson<any>(data);
      if (j === undefined) {
        // A server that streams bare text in its events.
        yield* parser.push(data);
        continue;
      }
      if (j && typeof j === 'object' && j.error) throw new FriendlyError(`${label}: ${typeof j.error === 'string' ? j.error : j.error.message || 'stream error'}.`);
      const piece = firstString(j, paths);
      if (piece) yield* parser.push(piece);
      usage = usageOf(j) || usage;
      if (j && typeof j === 'object' && j.done === true) break;
    }
  }
  yield* parser.finish();
  if (usage) yield { type: 'usage', ...usage };
  yield { type: 'done', stopReason: parser.calls ? 'tool_calls' : 'stop' };
}

export const customHttpAdapter: ProviderAdapter = {
  kind: 'custom-http',
  label: 'Any HTTP model API',
  chat(conn, req) {
    const name = conn.name || 'Custom model API';
    return guardStream(name, req.signal, () => customStream(conn, req, name));
  },
  async listModels(conn) {
    const m = conn.extra?.model;
    return m ? [{ id: String(m), capabilities: ['chat'] }] : [];
  },
};
