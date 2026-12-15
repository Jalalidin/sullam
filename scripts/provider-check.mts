// Checks on the model vendor adapters, against a fake vendor on this computer. Each case plays a stream
// in the vendor's documented shape (scripts/fixtures/providers/) and checks what the adapter made of it,
// and what it sent: the request body, cache marks, retries without a refused setting, the sentence for
// a busy or silent model (which must match TRANSIENT_ERROR, the harness's rule for trying again), a
// stop, and a host the installation does not allow (no connection is opened at all).
//
// A case marked GAP is a known shortcoming with a stage in docs/CORE_ROADMAP.md that fixes it; it is
// reported and not counted as a failure until then. SULLAM_PROVIDER_TRIAL=<module> runs the Anthropic
// cases against another adapter (the module exports `trialAdapter`), to judge a library against ours.
// Usage: node --import tsx scripts/provider-check.mts
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

process.env.SULLAM_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'sullam-providers-'));
process.env.SULLAM_MODEL_IDLE_MS = '700';
const { config } = await import('../server/config.ts');
const { anthropicAdapter, anthropicCompatibleAdapter } = await import('../server/providers/anthropic.ts');
const { openaiAdapter, compatibleAdapter } = await import('../server/providers/openai.ts');
const { geminiAdapter } = await import('../server/providers/gemini.ts');
const { TRANSIENT_ERROR } = await import('../server/providers/http.ts');
const { capText, clip, cutText, tailText } = await import('../server/agent/text.ts');
type Adapter = typeof anthropicAdapter;

const FIX = path.join(import.meta.dirname, 'fixtures', 'providers');
const fixtures = (name: string): Record<string, { event?: string; data: any }[]> => JSON.parse(fs.readFileSync(path.join(FIX, `${name}.json`), 'utf8'));
const A = fixtures('anthropic');
const O = fixtures('openai');
const G = fixtures('gemini');

// ---- the fake vendor ---------------------------------------------------------------------------------

interface Reply {
  status?: number;
  json?: any;
  sse?: { event?: string; data: any }[];
  /** Milliseconds between events. */
  gap?: number;
  /** Stop writing after this many events and keep the connection open. */
  holdAfter?: number;
}
interface Seen {
  path: string;
  headers: http.IncomingHttpHeaders;
  body: any;
  /** The body as it came, before parsing. */
  raw: string;
}
const replies: Reply[] = [];
const seen: Seen[] = [];
const server = http.createServer((req, res) => {
  let raw = '';
  // Read as text, so a character split across two chunks arrives whole.
  req.setEncoding('utf8');
  req.on('data', (c) => (raw += c));
  req.on('end', async () => {
    let body: any = raw;
    try {
      body = JSON.parse(raw);
    } catch {}
    seen.push({ path: req.url || '', headers: req.headers, body, raw });
    const r = replies.shift() ?? { status: 500, json: { error: { message: 'No reply was queued for this request.' } } };
    if (r.status && r.status >= 400) {
      res.writeHead(r.status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(r.json ?? {}));
      return;
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const events = r.sse || [];
    for (let i = 0; i < events.length; i++) {
      if (r.holdAfter === i) return;
      const e = events[i];
      res.write(`${e.event ? `event: ${e.event}\n` : ''}data: ${typeof e.data === 'string' ? e.data : JSON.stringify(e.data)}\n\n`);
      if (r.gap) await new Promise((ok) => setTimeout(ok, r.gap));
    }
    if (r.holdAfter === events.length) return;
    res.end();
  });
});
await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
const base = `http://127.0.0.1:${(server.address() as any).port}`;

const conn = (kind: string, extra: Record<string, any> = {}, baseUrl = base) => ({ id: `c_${kind}`, kind, name: 'Test vendor', baseUrl, apiKey: 'test-key', residency: 'global-cloud', maxClass: 'internal', enabled: true, extra }) as any;

interface Got {
  events: any[];
  text: string;
  reasoning: string;
  calls: any[];
  usage?: any;
  done?: string;
  error?: string;
}
async function run(adapter: Adapter, c: any, req: any, onEvent?: (ev: any) => void): Promise<Got> {
  const g: Got = { events: [], text: '', reasoning: '', calls: [] };
  for await (const ev of adapter.chat(c, { model: 'test-model', ...req })) {
    g.events.push(ev);
    if (ev.type === 'text') g.text += ev.delta;
    else if (ev.type === 'reasoning') g.reasoning += ev.delta;
    else if (ev.type === 'tool_call') g.calls.push(ev.call);
    else if (ev.type === 'usage') g.usage = ev;
    else if (ev.type === 'done') g.done = ev.stopReason;
    else if (ev.type === 'error') g.error = ev.message;
    onEvent?.(ev);
  }
  return g;
}

// ---- reporting -------------------------------------------------------------------------------------------

let failures = 0;
const tally = new Map<string, { passed: number; total: number }>();
type Check = (label: string, ok: boolean, extra?: any) => void;
/** One case: all its checks must hold. `gap` names the roadmap stage that fixes a known shortcoming. */
async function kase(group: string, name: string, fn: (check: Check) => Promise<void>, gap?: string) {
  const fails: string[] = [];
  replies.length = 0;
  seen.length = 0;
  try {
    await fn((label, ok, extra) => {
      if (!ok) fails.push(label + (extra !== undefined ? ` ${JSON.stringify(extra).slice(0, 240)}` : ''));
    });
  } catch (e: any) {
    fails.push(`threw: ${e?.message || e}`);
  }
  const ok = !fails.length;
  const t = tally.get(group) || { passed: 0, total: 0 };
  t.total++;
  if (ok) t.passed++;
  tally.set(group, t);
  if (!ok && !gap) failures++;
  console.log(`${ok ? 'PASS' : gap ? 'GAP ' : 'FAIL'}  ${group}: ${name}${ok ? '' : `  (${gap ? `stage ${gap}; ` : ''}${fails.join('; ')})`}`);
}

const transient = (s?: string) => !!s && TRANSIENT_ERROR.test(s);
const json = (v: any) => JSON.stringify(v);
const sys = { role: 'system', content: 'You are a test.' };
const ask = { role: 'user', content: 'What is the fee?' };
const TOOLS = [
  { name: 'search_knowledge', description: 'Search the library.', parameters: { type: 'object', properties: { query: { type: 'string' } } } },
  { name: 'lookup_record', description: 'Look up a record.', parameters: { type: 'object', properties: { id: { type: 'string' } } } },
];

// ---- Anthropic --------------------------------------------------------------------------------------------
// The twelve cases a library must pass to replace our adapter (docs/CORE_ROADMAP.md, stage 1A), then a few more.

const trialPath = process.env.SULLAM_PROVIDER_TRIAL;
const anth: Adapter = trialPath ? (await import(pathToFileURL(path.resolve(trialPath)).href)).trialAdapter : anthropicAdapter;
const AN = trialPath ? `Anthropic (trial: ${path.basename(trialPath)})` : 'Anthropic';
const ac = (extra: Record<string, any> = {}) => conn('anthropic', extra);

await kase(AN, '1. plain text, usage, and the request it sent', async (check) => {
  replies.push({ sse: A.text });
  const g = await run(anth, ac(), { messages: [sys, ask] });
  check('text', g.text === 'Hello', g.text);
  check('usage', g.usage?.inputTokens === 12 && g.usage?.outputTokens === 3, g.usage);
  check('done', g.done === 'stop', g.done);
  const r = seen[0];
  check('path', /\/v1\/messages$/.test(r?.path || ''), r?.path);
  check('key and version headers', r?.headers['x-api-key'] === 'test-key' && !!r?.headers['anthropic-version'], r?.headers);
  check('body', r?.body.model === 'test-model' && r?.body.stream === true && r?.body.max_tokens > 0 && json(r?.body.system).includes('You are a test.'), r?.body);
  check('messages', r?.body.messages?.length === 1 && r.body.messages[0].role === 'user', r?.body.messages);
});

await kase(
  AN,
  '2. thinking and its signature travel back with the tool call',
  async (check) => {
    replies.push({ sse: A.thinking_tool });
    const g = await run(anth, ac(), { messages: [sys, ask], tools: TOOLS });
    check('reasoning shown', g.reasoning === 'The fee is in the library; search it.', g.reasoning);
    check('one call with its arguments', g.calls.length === 1 && g.calls[0].name === 'search_knowledge' && g.calls[0].arguments.query === 'restaurant licence fee', g.calls);
    check('done', g.done === 'tool_calls', g.done);
    replies.push({ sse: A.text });
    await run(anth, ac(), { messages: [sys, ask, { role: 'assistant', content: g.text, toolCalls: g.calls }, { role: 'tool', toolCallId: g.calls[0]?.id, name: 'search_knowledge', content: 'AED 1,200.' }], tools: TOOLS });
    const turn = seen[1]?.body.messages?.[1];
    check('assistant turn', turn?.role === 'assistant', turn);
    check('thinking block first, with its signature', turn?.content?.[0]?.type === 'thinking' && turn.content[0].signature === 'sig-abc-123' && turn.content[0].thinking === 'The fee is in the library; search it.', turn?.content?.[0]);
    check('then the words, then the call', turn?.content?.[1]?.type === 'text' && turn?.content?.[2]?.type === 'tool_use' && turn.content[2].id === 'toolu_01', turn?.content);
  },
);

await kase(
  AN,
  '3. redacted thinking travels back unchanged',
  async (check) => {
    replies.push({ sse: A.redacted_tool });
    const g = await run(anth, ac(), { messages: [sys, ask], tools: TOOLS });
    check('one call', g.calls.length === 1, g.calls);
    replies.push({ sse: A.text });
    await run(anth, ac(), { messages: [sys, ask, { role: 'assistant', content: '', toolCalls: g.calls }, { role: 'tool', toolCallId: g.calls[0]?.id, name: 'search_knowledge', content: 'Found.' }], tools: TOOLS });
    const turn = seen[1]?.body.messages?.[1];
    check('redacted block first', turn?.content?.[0]?.type === 'redacted_thinking' && turn.content[0].data === 'EmwKAhgBEgy3va3pzix', turn?.content);
  },
);

await kase(AN, '4. two calls in one turn, answered together', async (check) => {
  replies.push({ sse: A.two_tools });
  const g = await run(anth, ac(), { messages: [sys, ask], tools: TOOLS });
  check('two calls in order', g.calls.map((c) => c.name).join() === 'search_knowledge,lookup_record' && g.calls[1].arguments.id === 'LIC-7', g.calls);
  check('done', g.done === 'tool_calls', g.done);
  replies.push({ sse: A.text });
  await run(anth, ac(), {
    messages: [sys, ask, { role: 'assistant', content: '', toolCalls: g.calls }, { role: 'tool', toolCallId: 'toolu_a', name: 'search_knowledge', content: 'Fee found.' }, { role: 'tool', toolCallId: 'toolu_b', name: 'lookup_record', content: 'Record found.' }],
    tools: TOOLS,
  });
  const m = seen[1]?.body.messages || [];
  check('one assistant turn with both calls', m[1]?.content?.filter((b: any) => b.type === 'tool_use').length === 2, m[1]);
  check('one user turn with both results, in order', m[2]?.role === 'user' && m[2].content[0].tool_use_id === 'toolu_a' && m[2].content[1].tool_use_id === 'toolu_b', m[2]);
});

await kase(
  AN,
  '5. a failed tool is sent as an error',
  async (check) => {
    replies.push({ sse: A.text });
    const call = { id: 'toolu_f', name: 'lookup_record', arguments: { id: 'X' } };
    await run(anth, ac(), { messages: [sys, ask, { role: 'assistant', content: '', toolCalls: [call] }, { role: 'tool', toolCallId: 'toolu_f', name: 'lookup_record', content: 'No record X.', isError: true }], tools: TOOLS });
    const res = seen[0]?.body.messages?.[2]?.content?.[0];
    check('tool_result marked is_error', res?.type === 'tool_result' && res.is_error === true, res);
  },
);

await kase(AN, '6. usage counts the cached part and the part written to the cache', async (check) => {
  replies.push({ sse: A.cached_usage });
  const g = await run(anth, ac(), { messages: [sys, ask] });
  check('input is the whole prompt', g.usage?.inputTokens === 160, g.usage);
  check('cached read', g.usage?.cachedInputTokens === 100, g.usage);
  check('cache write', g.usage?.cacheWriteTokens === 50, g.usage);
  check('output', g.usage?.outputTokens === 2, g.usage);
});

await kase(AN, '7. cache marks, and a gateway that refuses them gets the same request without', async (check) => {
  replies.push({ sse: A.text });
  // cacheAt (stage 6G): the end of the conversation before the person's new message.
  await run(anth, ac(), { messages: [sys, ask, { role: 'assistant', content: 'Which licence?' }, { role: 'user', content: 'Restaurant.' }], tools: TOOLS, cache: true, cacheAt: 2 });
  const b = seen[0]?.body;
  check('instructions marked', b?.system?.[0]?.cache_control?.type === 'ephemeral', b?.system);
  check('last tool marked', b?.tools?.at(-1)?.cache_control?.type === 'ephemeral', b?.tools);
  check('last message marked', b?.messages?.at(-1)?.content?.at(-1)?.cache_control?.type === 'ephemeral', b?.messages?.at(-1));
  check('the conversation before the new message marked', b?.messages?.[1]?.role === 'assistant' && b.messages[1].content.at(-1)?.cache_control?.type === 'ephemeral' && !b.messages[0].content.some((x: any) => x.cache_control), b?.messages);
  check('no more than four marks', (json(b).match(/cache_control/g) || []).length === 4);
  seen.length = 0;
  replies.push({ sse: A.text });
  await run(anth, ac(), { messages: [sys, ask], tools: TOOLS, cache: true, cacheAt: 0 });
  check('with no conversation before it, the instructions are the only earlier mark', (json(seen[0]?.body).match(/cache_control/g) || []).length === 3, seen[0]?.body?.messages);
  seen.length = 0;
  replies.push({ status: 400, json: { type: 'error', error: { type: 'invalid_request_error', message: 'cache_control: Extra inputs are not permitted' } } }, { sse: A.text });
  const g = await run(anth, ac(), { messages: [sys, ask], tools: TOOLS, cache: true });
  check('answered', g.text === 'Hello' && !g.error, g);
  check('sent again without marks', seen.length === 2 && !json(seen[1].body).includes('cache_control'), seen.length);
});

await kase(AN, '8. a setting the model refuses is dropped and the request sent again', async (check) => {
  replies.push({ status: 400, json: { type: 'error', error: { type: 'invalid_request_error', message: 'temperature: this model does not support it' } } }, { sse: A.text });
  const g = await run(anth, ac(), { messages: [sys, ask], temperature: 0.2 });
  check('answered', g.text === 'Hello' && !g.error, g);
  check('first had temperature, second did not', seen[0]?.body.temperature === 0.2 && seen[1] && !('temperature' in seen[1].body), seen.map((s) => s.body.temperature));
});

await kase(AN, '9. a busy vendor gives a sentence the harness tries again on', async (check) => {
  replies.push({ status: 529, json: { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } } });
  const g = await run(anth, ac(), { messages: [sys, ask] });
  check('error', !!g.error && !g.text, g);
  check('matches TRANSIENT_ERROR', transient(g.error), g.error);
  replies.push({ status: 401, json: { type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } } });
  const bad = await run(anth, ac(), { messages: [sys, ask] });
  check('a wrong key is not tried again', !!bad.error && !transient(bad.error), bad.error);
});

await kase(AN, '10. a vendor that goes silent is given up on', async (check) => {
  replies.push({ sse: A.text, holdAfter: 2 });
  const t0 = Date.now();
  const g = await run(anth, ac(), { messages: [sys, ask] });
  check('error', !!g.error, g);
  check('says it stopped responding', /stopped responding/.test(g.error || ''), g.error);
  check('matches TRANSIENT_ERROR', transient(g.error), g.error);
  check('within the idle time', Date.now() - t0 < 5000, Date.now() - t0);
});

await kase(AN, '11. stopping mid-answer', async (check) => {
  replies.push({ sse: A.text, gap: 150 });
  const stop = new AbortController();
  const g = await run(anth, ac(), { messages: [sys, ask], signal: stop.signal }, (ev) => ev.type === 'text' && stop.abort());
  check('stopped with the plain sentence', g.error === 'Stopped before the model finished.', g.error);
  check('not tried again', !transient(g.error), g.error);
  check('no done after the stop', !g.done, g.done);
});

await kase(AN, '12. a host this installation does not allow is never called', async (check) => {
  const before = config.egress;
  const realFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = ((...a: Parameters<typeof fetch>) => (calls++, realFetch(...a))) as typeof fetch;
  (config as any).egress = 'local-only';
  try {
    const g = await run(anth, conn('anthropic', {}, 'https://api.anthropic.com'), { messages: [sys, ask] });
    check('refused', !!g.error && /local-only/.test(g.error), g.error);
    check('no request left this computer', calls === 0, calls);
    check('not tried again', !transient(g.error), g.error);
  } finally {
    (config as any).egress = before;
    globalThis.fetch = realFetch;
  }
});

await kase('Every adapter', 'a model server that refuses the connection says so plainly', async (check) => {
  const closed = http.createServer();
  await new Promise<void>((ok) => closed.listen(0, '127.0.0.1', ok));
  const port = (closed.address() as any).port;
  await new Promise<void>((ok) => closed.close(() => ok()));
  const g = await run(compatibleAdapter, conn('openai-compatible', {}, `http://localhost:${port}/v1`), { messages: [sys, ask] });
  check('connection refused, in words', /connection refused/.test(g.error || ''), g.error);
});
await kase('Every adapter', 'a port that fetch never calls is named, not "fetch failed"', async (check) => {
  const g = await run(compatibleAdapter, conn('openai-compatible', {}, 'http://localhost:9/v1'), { messages: [sys, ask] });
  check('says it is the port', /port/.test(g.error || '') && !/fetch failed/.test(g.error || ''), g.error);
});

await kase('Every adapter', 'an address with a user name and password never shows the password', async (check) => {
  const g = await run(compatibleAdapter, conn('openai-compatible', {}, `${base.replace('http://', 'http://me:hunter2@')}/v1`), { messages: [sys, ask] });
  check('failed', !!g.error, g);
  check('no password in the sentence', !/hunter2/.test(g.error || ''), g.error);
  const { hasUserinfo, scrubUserinfo } = await import('../server/providers/http.ts');
  check('found in an address', hasUserinfo('https://me:pw@host/v1') && hasUserinfo('https://me@host') && !hasUserinfo('https://host/v1?x=a@b'));
  check('taken out of any text', scrubUserinfo('a URL that includes credentials: https://me:pw@host/v1/chat, and http://host/?q=a@b') === 'a URL that includes credentials: https://host/v1/chat, and http://host/?q=a@b');
});

const AN2 = `${AN}, more`;
await kase(AN2, 'a thinking block bound to another conversation: sent again dropping it, and so are later requests', async (check) => {
  replies.push({ status: 400, json: { type: 'error', error: { type: 'invalid_request_error', message: 'messages.1.content.0: The block is bound to a different conversation.' } } }, { sse: A.text }, { sse: A.text });
  const g = await run(anth, ac(), { messages: [sys, ask], cacheKey: 'conv-bound' });
  check('answered', g.text === 'Hello' && !g.error, g);
  const second = seen[1];
  check('sent again with drop_block and the beta header', second?.body.thinking?.block_binding?.prefix_mismatch_behavior === 'drop_block' && /thinking-binding-controls-2026-08-01/.test(String(second?.headers['anthropic-beta'])), { body: second?.body.thinking, beta: second?.headers['anthropic-beta'] });
  check('the first try carried neither', !seen[0]?.body.thinking && !seen[0]?.headers['anthropic-beta']);
  await run(anth, ac(), { messages: [sys, ask], cacheKey: 'conv-bound' });
  check('the conversation’s next request drops at once', seen[2]?.body.thinking?.block_binding?.prefix_mismatch_behavior === 'drop_block');
});
// Thinking per model (Anthropic, "Thinking": behaviour with the field left out). The 5 family thinks
// unasked; Opus 4.6-4.8 and Sonnet 4.6 only when asked, and then with no temperature; Opus 4.5 is sent none.
await kase(AN2, 'thinking asked for where the model needs it, and the request otherwise unchanged', async (check) => {
  const sent = async (model: string) => {
    replies.push({ sse: A.text });
    seen.length = 0;
    const g = await run(anth, ac(), { model, messages: [sys, ask], temperature: 0.2, effort: 'high' });
    check(`${model} answered`, g.text === 'Hello' && !g.error, g.error);
    return seen[0]?.body || {};
  };
  for (const model of ['claude-opus-4-8', 'claude-sonnet-4-6', 'claude-opus-4-6']) {
    const b = await sent(model);
    check(`${model}: thinking {type: adaptive}`, json(b.thinking) === json({ type: 'adaptive' }), b.thinking);
    check(`${model}: no temperature with it`, !('temperature' in b), b.temperature);
    check(`${model}: effort kept`, b.output_config?.effort === 'high', b.output_config);
  }
  const five = await sent('claude-opus-5-5');
  check('Opus 5.5 unchanged: no thinking field, the temperature as asked', !('thinking' in five) && five.temperature === 0.2 && five.output_config?.effort === 'high', five);
  const old = await sent('claude-opus-4-5');
  check('Opus 4.5 is sent no thinking field (it would take a budget)', !('thinking' in old) && old.temperature === 0.2, old);
  const bed = await sent('global.anthropic.claude-opus-4-8');
  check('a Bedrock id is read the same way', json(bed.thinking) === json({ type: 'adaptive' }), bed.thinking);
});
await kase(AN2, 'a refused binding on a model that was asked to think: the drop goes into the thinking already set', async (check) => {
  replies.push({ status: 400, json: { type: 'error', error: { type: 'invalid_request_error', message: 'messages.1.content.0: The block is bound to a different conversation.' } } }, { sse: A.text });
  const g = await run(anth, ac(), { model: 'claude-opus-4-8', messages: [sys, ask], cacheKey: 'conv-bound-48' });
  check('answered', g.text === 'Hello' && !g.error, g);
  check('the first try asked for thinking, with no drop', seen[0]?.body.thinking?.type === 'adaptive' && !seen[0]?.body.thinking?.block_binding, seen[0]?.body.thinking);
  check('sent again with both', seen[1]?.body.thinking?.type === 'adaptive' && seen[1]?.body.thinking?.block_binding?.prefix_mismatch_behavior === 'drop_block' && /thinking-binding-controls-2026-08-01/.test(String(seen[1]?.headers['anthropic-beta'])), seen[1]?.body.thinking);
});
await kase(AN2, 'a model that does not think here is never given thinking by the binding recovery', async (check) => {
  replies.push({ status: 400, json: { type: 'error', error: { type: 'invalid_request_error', message: 'messages.1.content.0: The block is bound to a different conversation.' } } });
  const g = await run(anth, ac(), { model: 'claude-opus-4-5', messages: [sys, ask], cacheKey: 'conv-bound-45' });
  check('the error is reported, not retried with thinking', !!g.error && seen.length === 1 && !('thinking' in (seen[0]?.body || {})), { error: g.error, tries: seen.length });
  // A conversation already marked (it dropped blocks on a model that thinks) that moves to one that does not.
  replies.push({ status: 400, json: { type: 'error', error: { type: 'invalid_request_error', message: 'messages.1.content.0: The block is bound to a different conversation.' } } }, { sse: A.text }, { sse: A.text });
  seen.length = 0;
  await run(anth, ac(), { model: 'claude-opus-5-5', messages: [sys, ask], cacheKey: 'conv-bound-move' });
  await run(anth, ac(), { model: 'claude-opus-4-5', messages: [sys, ask], cacheKey: 'conv-bound-move' });
  check('marked on Opus 5.5', seen[1]?.body.thinking?.block_binding?.prefix_mismatch_behavior === 'drop_block', seen[1]?.body.thinking);
  check('then Opus 4.5 is sent no thinking and no beta header', !('thinking' in (seen[2]?.body || {})) && !seen[2]?.headers['anthropic-beta'], { thinking: seen[2]?.body.thinking, beta: seen[2]?.headers['anthropic-beta'] });
});
await kase(AN2, 'a gateway that does not know the thinking field gets the request again without it', async (check) => {
  replies.push({ status: 400, json: { type: 'error', error: { type: 'invalid_request_error', message: 'thinking: Extra inputs are not permitted' } } }, { sse: A.text });
  const g = await run(anthropicCompatibleAdapter, conn('anthropic-compatible'), { model: 'claude-sonnet-4-6', messages: [sys, ask] });
  check('answered', g.text === 'Hello' && !g.error, g.error);
  check('first with thinking, then without', seen[0]?.body.thinking?.type === 'adaptive' && seen.length === 2 && !('thinking' in (seen[1]?.body || {})), seen.map((x) => x.body.thinking));
});
// Anthropic's own errors about thinking are real (a thinking block changed or missing in the history):
// they are reported, never hidden by sending the request again with thinking off.
await kase(AN2, "Anthropic's own error about thinking is reported, not resent without thinking", async (check) => {
  const modified = 'messages.1.content.0: `thinking` or `redacted_thinking` blocks in the latest assistant message cannot be modified. These blocks must remain as they were in the original response.';
  replies.push({ status: 400, json: { type: 'error', error: { type: 'invalid_request_error', message: modified } } });
  const g = await run(anth, ac(), { model: 'claude-opus-4-8', messages: [sys, ask] });
  check('reported after one request', !!g.error && seen.length === 1, { error: g.error, tries: seen.length });
  check('that request asked for thinking', seen[0]?.body.thinking?.type === 'adaptive', seen[0]?.body.thinking);
  // The same words through a gateway are not "unknown field" either.
  replies.push({ status: 400, json: { type: 'error', error: { type: 'invalid_request_error', message: modified } } });
  seen.length = 0;
  const gw = await run(anthropicCompatibleAdapter, conn('anthropic-compatible'), { model: 'claude-sonnet-4-6', messages: [sys, ask] });
  check('through a gateway too', !!gw.error && seen.length === 1, { error: gw.error, tries: seen.length });
});
await kase('Effort levels', "Claude's levels and defaults, model by model", async (check) => {
  const { effortSpec, fitEffort, claudeThinking } = await import('../server/providers/effort.ts');
  const table: [string, string[] | null, string | null, string | null][] = [
    // model, levels, default, how it comes to think
    ['claude-opus-5-5', ['low', 'medium', 'high', 'xhigh', 'max'], 'medium', 'default'],
    ['claude-sonnet-5-5', ['low', 'medium', 'high', 'xhigh', 'max'], 'high', 'default'],
    ['claude-fable-5-2', ['low', 'medium', 'high', 'xhigh', 'max'], 'high', 'default'],
    ['claude-opus-4-8', ['low', 'medium', 'high', 'xhigh', 'max'], 'high', 'ask'],
    ['claude-opus-4-7', ['low', 'medium', 'high', 'xhigh', 'max'], 'high', 'ask'],
    ['claude-opus-4-6', ['low', 'medium', 'high', 'max'], 'high', 'ask'],
    ['claude-sonnet-4-6', ['low', 'medium', 'high', 'max'], 'high', 'ask'],
    ['anthropic.claude-opus-4-6-v1', ['low', 'medium', 'high', 'max'], 'high', 'ask'],
    ['claude-opus-4-5', ['low', 'medium', 'high'], 'high', 'off'],
    ['claude-opus-4-5-20251101', ['low', 'medium', 'high'], 'high', 'off'],
    ['claude-sonnet-4-5', null, null, 'off'],
    ['claude-haiku-4-5', null, null, 'off'],
    ['claude-opus-4-1@20250805', null, null, 'off'],
    ['claude-sonnet-4-20250514', null, null, 'off'],
    ['claude-opus-4-20250514', null, null, 'off'],
    ['glm-4.6', null, null, null],
  ];
  for (const [model, levels, def, thinks] of table) {
    const s = effortSpec('anthropic', model);
    check(`${model}: levels`, json(s?.levels ?? null) === json(levels), s?.levels);
    check(`${model}: default`, (s?.default ?? null) === def, s?.default);
    check(`${model}: thinking`, claudeThinking(model) === thinks, claudeThinking(model));
  }
  check('Sonnet 4.6 keeps the person’s Max', fitEffort('anthropic', 'claude-sonnet-4-6', 'max') === 'max');
  check('Extra high on Opus 4.6 fits to a level it has', ['high', 'max'].includes(String(fitEffort('anthropic', 'claude-opus-4-6', 'xhigh'))), fitEffort('anthropic', 'claude-opus-4-6', 'xhigh'));
  check('Opus 4.8 keeps Extra high', fitEffort('bedrock', 'us.anthropic.claude-opus-4-8', 'xhigh') === 'xhigh');
});
await kase(AN2, 'a last turn that must answer keeps the same tools and forbids calling one', async (check) => {
  replies.push({ sse: A.text });
  await run(anth, ac(), { messages: [sys, ask], tools: TOOLS, toolChoice: 'none' });
  check('tools kept, tool_choice none', seen[0]?.body.tools?.length === 2 && seen[0]?.body.tool_choice?.type === 'none', seen[0]?.body.tool_choice);
});
await kase('Claude elsewhere', 'Bedrock: the bedrock-mantle address, a bearer key, the anthropic. model id', async (check) => {
  const { resolveBaseUrl } = await import('../server/providers/catalog.ts');
  const { bedrockAdapter } = await import('../server/providers/bedrock.ts');
  check('the address', resolveBaseUrl({ kind: 'bedrock', baseUrl: null, extra: { api: 'anthropic', region: 'me-central-1' } } as any) === 'https://bedrock-mantle.me-central-1.api.aws/anthropic');
  replies.push({ sse: A.text });
  const g = await run(bedrockAdapter as any, conn('bedrock', { api: 'anthropic' }, `${base}/anthropic`), { model: 'anthropic.claude-sonnet-5-5', messages: [sys, ask] });
  check('answered at /anthropic/v1/messages with Bearer and the id as given', g.text === 'Hello' && /\/anthropic\/v1\/messages$/.test(seen[0]?.path || '') && seen[0]?.headers.authorization === 'Bearer test-key' && seen[0]?.body.model === 'anthropic.claude-sonnet-5-5', { path: seen[0]?.path, model: seen[0]?.body.model });
});
await kase('Claude elsewhere', 'Google Cloud: streamRawPredict, the model in the address, the version in the body', async (check) => {
  const { vertexAdapter } = await import('../server/providers/gemini.ts');
  replies.push({ sse: A.thinking_tool });
  const g = await run(vertexAdapter as any, conn('vertex', { project: 'p1', location: 'global' }), { model: 'claude-sonnet-5-5', messages: [sys, ask], tools: TOOLS });
  const r = seen[0];
  check('the address', r?.path === '/v1/projects/p1/locations/global/publishers/anthropic/models/claude-sonnet-5-5:streamRawPredict', r?.path);
  check('no model in the body; the Vertex version', !('model' in (r?.body || {})) && r?.body.anthropic_version === 'vertex-2023-10-16', r?.body);
  check('a sign-in token', r?.headers.authorization === 'Bearer test-key');
  check('its thinking kept with the call', g.calls[0]?.meta?.anthropicTurn?.[0]?.signature === 'sig-abc-123', g.calls[0]?.meta);
  const { effortSpec } = await import('../server/providers/effort.ts');
  check("Claude's thinking levels", effortSpec('vertex', 'claude-sonnet-5-5')?.family === 'anthropic');
});

await kase(AN2, 'an answer cut at the output limit says so', async (check) => {
  replies.push({ sse: A.max_tokens });
  const g = await run(anth, ac(), { messages: [sys, ask] });
  check('done is length', g.done === 'length', g.done);
});
await kase(AN2, 'a refusal ends as a refusal, with what was said before it', async (check) => {
  replies.push({ sse: A.text.map((e) => (e.data?.type === 'message_delta' ? { ...e, data: { ...e.data, delta: { ...e.data.delta, stop_reason: 'refusal' } } } : e)) });
  const g = await run(anth, ac(), { messages: [sys, ask] });
  check('done is refusal', g.done === 'refusal', g.done);
  check('the words before it kept', g.text === 'Hello', g.text);
});
await kase(AN2, 'a stream that ends early is an error the harness tries again on', async (check) => {
  replies.push({ sse: A.text.slice(0, 4) });
  const g = await run(anth, ac(), { messages: [sys, ask] });
  check('error', !!g.error, g);
  check('matches TRANSIENT_ERROR', transient(g.error), g.error);
});
await kase(AN2, 'overloaded in the middle of the stream', async (check) => {
  replies.push({ sse: A.overloaded_mid });
  const g = await run(anth, ac(), { messages: [sys, ask] });
  check('matches TRANSIENT_ERROR', transient(g.error), g.error);
});
await kase(AN2, 'a gateway gets no cache marks unless it asks for them', async (check) => {
  replies.push({ sse: A.text });
  await run(anthropicCompatibleAdapter, conn('anthropic-compatible'), { messages: [sys, ask], cache: true });
  check('no marks', !json(seen[0]?.body).includes('cache_control'), seen[0]?.body);
});

// Claude's refusals: the reason given with one, and the API's own fallback to another model, which an
// administrator switches on for a Claude API connection (extra.refusalFallback). Streams in the documented
// shape: a `fallback` block at each switch, and usage.iterations with one entry per attempt.
const RF = 'Claude refusals';
const ev = (...data: any[]) => data.map((d) => ({ event: d.type, data: d }));
const start = (model: string, input = 40) => ({ type: 'message_start', message: { id: 'msg_r', type: 'message', role: 'assistant', model, content: [], stop_reason: null, usage: { input_tokens: input, output_tokens: 1 } } });
const textBlock = (index: number, text: string) => [
  { type: 'content_block_start', index, content_block: { type: 'text', text: '' } },
  { type: 'content_block_delta', index, delta: { type: 'text_delta', text } },
  { type: 'content_block_stop', index },
];
const thinkBlock = (index: number, thinking: string, signature: string) => [
  { type: 'content_block_start', index, content_block: { type: 'thinking', thinking: '', signature: '' } },
  { type: 'content_block_delta', index, delta: { type: 'thinking_delta', thinking } },
  { type: 'content_block_delta', index, delta: { type: 'signature_delta', signature } },
  { type: 'content_block_stop', index },
];
const toolBlock = (index: number, id: string, query: string) => [
  { type: 'content_block_start', index, content_block: { type: 'tool_use', id, name: 'search_knowledge', input: {} } },
  { type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: json({ query }) } },
  { type: 'content_block_stop', index },
];
const switchBlock = (index: number, from: string, to: string, category: string | null) => [
  { type: 'content_block_start', index, content_block: { type: 'fallback', from: { model: from }, to: { model: to }, trigger: { type: 'refusal', category } } },
  { type: 'content_block_stop', index },
];
const attempt = (type: 'message' | 'fallback_message', model: string, input: number, output: number) => ({ type, model, input_tokens: input, output_tokens: output, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 });
const end = (stop: string, output: number, extra: Record<string, any> = {}, iterations?: any[]) => [
  { type: 'message_delta', delta: { stop_reason: stop, stop_sequence: null, ...extra }, usage: { output_tokens: output, ...(iterations ? { iterations } : {}) } },
  { type: 'message_stop' },
];
const fallbackOn = (extra: Record<string, any> = {}) => ac({ refusalFallback: 'on', ...extra });
const ASKED = 'claude-opus-5-5';
const FELL_TO = 'claude-opus-4-8';

await kase(RF, 'a refusal carries the reason the API gave (stop_details.category)', async (check) => {
  replies.push({ sse: ev(start(ASKED), ...end('refusal', 0, { stop_details: { type: 'refusal', category: 'cyber', explanation: 'Declined.' } })) });
  const g = await run(anth, ac(), { model: ASKED, messages: [sys, ask] });
  const done = g.events.find((e) => e.type === 'done');
  check('done is refusal', g.done === 'refusal', g.done);
  check('with its category', done?.refusalCategory === 'cyber', done);
  replies.push({ sse: ev(start(ASKED), ...end('refusal', 0, { stop_details: null })) });
  const none = await run(anth, ac(), { model: ASKED, messages: [sys, ask] });
  check('no category when the API gave none', none.events.find((e) => e.type === 'done')?.refusalCategory === null, none.events.at(-1));
});

await kase(RF, 'with the setting off (the default), no fallbacks are asked for', async (check) => {
  for (const c of [ac(), ac({ refusalFallback: 'off' }), fallbackOn()]) {
    replies.push({ sse: A.text });
    // The last one is on, but for a model the API's fallback does not serve.
    await run(anth, c, { model: c.extra.refusalFallback === 'on' ? 'claude-haiku-5-5' : ASKED, messages: [sys, ask] });
  }
  replies.push({ sse: A.text });
  await run(anthropicCompatibleAdapter, conn('anthropic-compatible', { refusalFallback: 'on' }), { model: ASKED, messages: [sys, ask] });
  check('no fallbacks field', seen.length === 4 && seen.every((s) => !('fallbacks' in (s.body || {}))), seen.map((s) => s.body?.fallbacks));
  check('no fallback beta header', seen.every((s) => !/server-side-fallback/.test(String(s.headers['anthropic-beta'] || ''))), seen.map((s) => s.headers['anthropic-beta']));
});

await kase(RF, 'switched on: fallbacks "default" with the beta header, on the Claude API only', async (check) => {
  replies.push({ sse: A.text });
  const g = await run(anth, fallbackOn(), { model: ASKED, messages: [sys, ask] });
  check('answered', g.text === 'Hello' && g.done === 'stop', g);
  check('fallbacks default', seen[0]?.body.fallbacks === 'default', seen[0]?.body.fallbacks);
  check('the beta header', /server-side-fallback-2026-07-01/.test(String(seen[0]?.headers['anthropic-beta'])), seen[0]?.headers['anthropic-beta']);
  check('nothing else changed in the usage', g.usage?.inputTokens === 12 && !g.usage?.model && !g.usage?.parts, g.usage);
  seen.length = 0;
  replies.push({ status: 400, json: { type: 'error', error: { type: 'invalid_request_error', message: 'fallbacks: not supported for this request' } } }, { sse: A.text });
  const again = await run(anth, fallbackOn(), { model: ASKED, messages: [sys, ask] });
  check('a request that refuses the field is sent again without it', again.text === 'Hello' && seen.length === 2 && !('fallbacks' in seen[1].body), seen.map((s) => s.body?.fallbacks));
});

await kase(RF, 'a fallback before any output: one answer, both models, usage against the model that answered', async (check) => {
  replies.push({
    sse: ev(start(FELL_TO, 412), ...switchBlock(0, ASKED, FELL_TO, 'cyber'), ...textBlock(1, 'Here is how to rotate the keys.'), ...end('end_turn', 264, {}, [attempt('message', ASKED, 535, 0), attempt('fallback_message', FELL_TO, 412, 264)])),
  });
  const g = await run(anth, fallbackOn(), { model: ASKED, messages: [sys, ask] });
  const done = g.events.find((e) => e.type === 'done');
  check('one answer', g.text === 'Here is how to rotate the keys.' && g.done === 'stop', g.text);
  check('the switch: both models and the reason', done?.fallback?.from === ASKED && done.fallback.to === FELL_TO && done.fallback.category === 'cyber', done);
  check('no refusal category on an answer', done?.refusalCategory === undefined, done);
  check('usage is the answering attempt, named', g.usage?.model === FELL_TO && g.usage?.inputTokens === 412 && g.usage?.outputTokens === 264, g.usage);
  // A cyber refusal before any output is not billed: only the answering attempt is counted.
  check('one billed attempt, on the model that answered', g.usage?.parts?.length === 1 && g.usage.parts[0].model === FELL_TO && g.usage.parts[0].outputTokens === 264, g.usage?.parts);
});

await kase(RF, 'a fallback mid-output: the words stay, the declined model’s thinking and call are dropped', async (check) => {
  replies.push({
    sse: ev(
      start(ASKED),
      ...thinkBlock(0, 'Declined model thinking.', 'sig-declined'),
      ...textBlock(1, 'Let me look. '),
      ...toolBlock(2, 'toolu_declined', 'should not run'),
      ...switchBlock(3, ASKED, FELL_TO, 'cyber'),
      ...thinkBlock(4, 'Search the library.', 'sig-fallback'),
      ...toolBlock(5, 'toolu_fb', 'key rotation'),
      ...end('tool_use', 30, {}, [attempt('message', ASKED, 40, 18), attempt('fallback_message', FELL_TO, 44, 30)]),
    ),
  });
  const g = await run(anth, fallbackOn(), { model: ASKED, messages: [sys, ask], tools: TOOLS });
  check('only the answering model’s call', g.calls.length === 1 && g.calls[0].id === 'toolu_fb' && g.calls[0].arguments.query === 'key rotation', g.calls);
  check('the words before the switch kept', g.text === 'Let me look. ', g.text);
  const turn = g.calls[0]?.meta?.anthropicTurn || [];
  check('kept turn: no thinking or call from before the switch', !turn.some((b: any) => b.signature === 'sig-declined' || b.id === 'toolu_declined'), turn);
  check('kept turn: text, the fallback block in place, then the new thinking and call', turn.map((b: any) => b.type).join() === 'text,fallback,thinking,tool_use' && turn[1].to?.model === FELL_TO && turn[2].signature === 'sig-fallback', turn.map((b: any) => b.type));
  check('both attempts billed, each on its own model', g.usage?.parts?.map((p: any) => `${p.model}:${p.outputTokens}`).join() === `${ASKED}:18,${FELL_TO}:30`, g.usage?.parts);
  // The turn goes back as it was kept, fallback block included.
  replies.push({ sse: A.text });
  await run(anth, fallbackOn(), { model: ASKED, messages: [sys, ask, { role: 'assistant', content: g.text, toolCalls: g.calls }, { role: 'tool', toolCallId: 'toolu_fb', name: 'search_knowledge', content: 'Found.' }], tools: TOOLS });
  const sent = seen[1]?.body.messages?.[1]?.content || [];
  check('sent back with the fallback block where it was', sent.map((b: any) => b.type).join() === 'text,fallback,thinking,tool_use', sent.map((b: any) => b.type));
  // A later request that does not send fallbacks (the setting switched off, or the work routed to Claude on
  // Bedrock) gets the same turn without the fallback block, which belongs only with fallbacks.
  const { bedrockAdapter } = await import('../server/providers/bedrock.ts');
  const replay = [sys, ask, { role: 'assistant', content: g.text, toolCalls: g.calls }, { role: 'tool', toolCallId: 'toolu_fb', name: 'search_knowledge', content: 'Found.' }] as any[];
  replies.push({ sse: A.text }, { sse: A.text });
  await run(anth, ac(), { model: ASKED, messages: replay, tools: TOOLS });
  await run(bedrockAdapter as any, conn('bedrock', { api: 'anthropic' }, `${base}/anthropic`), { model: 'anthropic.claude-opus-5-5', messages: replay, tools: TOOLS });
  for (const [label, s] of [['with the setting off', seen[2]], ['on Bedrock', seen[3]]] as const) {
    const types = (s?.body.messages?.[1]?.content || []).map((b: any) => b.type).join();
    check(`${label}: sent back without the fallback block, and no fallbacks field`, types === 'text,thinking,tool_use' && !('fallbacks' in (s?.body || {})), types);
  }
});

await kase(RF, 'a refusal that stands after the fallback: a refusal, with its reason and the switch', async (check) => {
  replies.push({
    sse: ev(start(FELL_TO), ...switchBlock(0, ASKED, FELL_TO, 'bio'), ...end('refusal', 0, { stop_details: { type: 'refusal', category: 'bio', explanation: null } }, [attempt('message', ASKED, 40, 0), attempt('fallback_message', FELL_TO, 40, 0)])),
  });
  const g = await run(anth, fallbackOn(), { model: ASKED, messages: [sys, ask] });
  const done = g.events.find((e) => e.type === 'done');
  check('done is refusal', g.done === 'refusal', g.done);
  check('with its category and the switch', done?.refusalCategory === 'bio' && done?.fallback?.to === FELL_TO, done);
  check('no words', g.text === '', g.text);
  // A bio refusal before any output is billed, so both attempts are counted.
  check('both attempts counted', g.usage?.parts?.length === 2, g.usage?.parts);
});

await kase(RF, 'a refusal that stands in a category not billed before output: no attempt is counted', async (check) => {
  replies.push({
    sse: ev(start(FELL_TO), ...switchBlock(0, ASKED, FELL_TO, 'cyber'), ...end('refusal', 0, { stop_details: { type: 'refusal', category: 'cyber', explanation: null } }, [attempt('message', ASKED, 40, 0), attempt('fallback_message', FELL_TO, 40, 0)])),
  });
  const g = await run(anth, fallbackOn(), { model: ASKED, messages: [sys, ask] });
  check('done is refusal', g.done === 'refusal', g.done);
  check('no billed attempts', Array.isArray(g.usage?.parts) && g.usage.parts.length === 0, g.usage?.parts);
});

// Half an emoji: a cut that splits a character in two leaves a lone surrogate, and JSON.stringify writes it
// as an escape like \ud83d that the Anthropic API refuses ("no low surrogate in string"), for this request
// and every later one in the job, since the cut text stays in the job's messages.
const LONE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
const SURROGATE_ESCAPE = /\\ud[89a-f][0-9a-f]{2}/i;
const EMOJI = '😀';

await kase('Text cuts', 'a cut never leaves half an emoji', async (check) => {
  // An odd length puts the cut between the two halves of an emoji at every even n.
  const s = 'a' + EMOJI.repeat(7000);
  check('the old cut did split it (the case is real)', LONE.test(s.slice(0, 12000)));
  const head = cutText(s, 12000);
  check('cutText at 12,000: whole, and no longer than asked', !LONE.test(head) && head.length <= 12000 && head.length >= 11999, head.length);
  check('cutText keeps text that fits', cutText('ab', 5) === 'ab' && cutText('ab' + EMOJI, 4) === 'ab' + EMOJI, cutText('ab' + EMOJI, 4));
  check('cutText steps back before the emoji', cutText('ab' + EMOJI, 3) === 'ab', cutText('ab' + EMOJI, 3));
  check('tailText steps forward past half an emoji', tailText(EMOJI + 'ab', 3) === 'ab' && tailText(EMOJI + 'ab', 4) === EMOJI + 'ab', tailText(EMOJI + 'ab', 3));
  const broken: string[] = [];
  for (let n = 1; n <= 40; n++) {
    for (const [name, f] of [['capText', capText], ['clip', clip], ['cutText', cutText], ['tailText', tailText]] as const) {
      const r = f(s, n);
      if (LONE.test(r)) broken.push(`${name}(${n})`);
    }
  }
  check('capText, clip, cutText and tailText are whole at every length', !broken.length, broken.slice(0, 8));
  check('Arabic and emoji together', !LONE.test(capText('مرحبا ' + EMOJI.repeat(5), 8)), capText('مرحبا ' + EMOJI.repeat(5), 8));
});

await kase(AN2, 'a tool result with half an emoji is sent whole, so the vendor can read it', async (check) => {
  replies.push({ sse: A.text });
  // As an older cut (or a tool) could leave it: the result ends on the first half of an emoji.
  const half = ('a' + EMOJI.repeat(50)).slice(0, 52);
  check('the result really ends on half an emoji', LONE.test(half));
  const call = { id: 'toolu_e', name: 'search_knowledge', arguments: { query: 'fee' } };
  const g = await run(anth, ac(), { messages: [sys, ask, { role: 'assistant', content: '', toolCalls: [call] }, { role: 'tool', toolCallId: 'toolu_e', name: 'search_knowledge', content: half }], tools: TOOLS });
  check('answered', !g.error, g.error);
  const r = seen[0];
  check('the body has no lone surrogate escape', !!r && !SURROGATE_ESCAPE.test(r.raw), r?.raw.match(SURROGATE_ESCAPE)?.[0]);
  check('the body parses', typeof r?.body === 'object', typeof r?.body);
  const res = r?.body?.messages?.[2]?.content?.[0];
  const text = String(res?.content ?? '');
  check('the result keeps its whole emoji and replaces the half', !LONE.test(text) && text.includes(EMOJI) && text.endsWith('\uFFFD'), text.slice(-6));
});

// Seeing it think (#261): the vendors send thinking text only when asked, and the line under the question
// moves only with it. The chat turn asks (thinkingSummary); the router keeps it while the setting is on (the default).
const SHOW = 'Seeing it think';
await kase(SHOW, 'Claude: a summary is asked for on every model that thinks, and only when the setting is on', async (check) => {
  const sent = async (model: string, thinkingSummary: boolean) => {
    replies.push({ sse: A.text });
    seen.length = 0;
    const g = await run(anth, ac(), { model, messages: [sys, ask], temperature: 0.2, effort: 'high', thinkingSummary });
    check(`${model} answered`, g.text === 'Hello' && !g.error, g.error);
    return seen[0]?.body || {};
  };
  const summarized = json({ type: 'adaptive', display: 'summarized' });
  for (const model of ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-fable-5-2', 'claude-opus-4-8', 'claude-opus-4-7', 'claude-sonnet-4-6', 'global.anthropic.claude-opus-4-8']) {
    const b = await sent(model, true);
    check(`${model}: thinking {type: adaptive, display: summarized}`, json(b.thinking) === summarized, b.thinking);
  }
  const five = await sent('claude-opus-5-5', true);
  // Not a check on the temperature: Opus 5.5 refuses any, and the adapter drops it when refused, as before.
  check('Opus 5.5 keeps the effort as asked', five.output_config?.effort === 'high', five.output_config);
  const four8 = await sent('claude-opus-4-8', true);
  check('Opus 4.8 still gets no temperature', !('temperature' in four8), four8.temperature);
  const old = await sent('claude-opus-4-5', true);
  check('Opus 4.5, which does not think here, is sent no thinking field', !('thinking' in old), old.thinking);
  const off5 = await sent('claude-opus-5-5', false);
  const off48 = await sent('claude-opus-4-8', false);
  check('setting off: no display (Opus 5.5 no thinking field, Opus 4.8 adaptive alone)', !('thinking' in off5) && json(off48.thinking) === json({ type: 'adaptive' }), { off5: off5.thinking, off48: off48.thinking });
});
await kase(SHOW, 'Claude: summary deltas stream as reasoning, and the answer text is unchanged', async (check) => {
  replies.push({
    sse: ev(
      start('claude-opus-5-5'),
      { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '', signature: '' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'The fee is in ' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'the library.' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'sig-sum' } },
      { type: 'content_block_stop', index: 0 },
      ...textBlock(1, 'Hello'),
      ...end('end_turn', 9),
    ),
  });
  const g = await run(anth, ac(), { model: 'claude-opus-5-5', messages: [sys, ask], thinkingSummary: true });
  check('two reasoning deltas, joined', g.events.filter((e) => e.type === 'reasoning').length === 2 && g.reasoning === 'The fee is in the library.', g.reasoning);
  check('the answer is only the answer', g.text === 'Hello' && g.done === 'stop', g.text);
});
await kase(SHOW, 'Claude: a connection that refuses display gets the request again without it', async (check) => {
  const refused = { status: 400, json: { type: 'error', error: { type: 'invalid_request_error', message: 'thinking.display: Extra inputs are not permitted' } } };
  replies.push(refused, { sse: A.text });
  const g = await run(anthropicCompatibleAdapter, conn('anthropic-compatible'), { model: 'claude-opus-4-8', messages: [sys, ask], thinkingSummary: true });
  check('answered', g.text === 'Hello' && !g.error, g.error);
  check('Opus 4.8: first with display, then thinking without it', seen.length === 2 && seen[0]?.body.thinking?.display === 'summarized' && json(seen[1]?.body.thinking) === json({ type: 'adaptive' }), seen.map((x) => x.body.thinking));
  replies.push({ sse: A.text });
  seen.length = 0;
  const again = await run(anthropicCompatibleAdapter, conn('anthropic-compatible'), { model: 'claude-opus-4-8', messages: [sys, ask], thinkingSummary: true });
  check('Opus 4.8: the next request on that connection goes once, without display', !again.error && seen.length === 1 && json(seen[0]?.body.thinking) === json({ type: 'adaptive' }), seen.map((x) => x.body.thinking));
  replies.push(refused, { sse: A.text });
  seen.length = 0;
  const five = await run(anthropicCompatibleAdapter, conn('anthropic-compatible'), { model: 'claude-sonnet-5-5', messages: [sys, ask], thinkingSummary: true });
  check('Sonnet 5.5, which thinks unasked: then no thinking field at all', !five.error && seen.length === 2 && !('thinking' in (seen[1]?.body || {})), seen.map((x) => x.body.thinking));
  replies.push({ sse: A.text });
  seen.length = 0;
  const fiveAgain = await run(anthropicCompatibleAdapter, conn('anthropic-compatible'), { model: 'claude-sonnet-5-5', messages: [sys, ask], thinkingSummary: true });
  check('Sonnet 5.5: the next request goes once, with no thinking field', !fiveAgain.error && seen.length === 1 && !('thinking' in (seen[0]?.body || {})), seen.map((x) => x.body.thinking));
});

// ---- OpenAI Responses ----------------------------------------------------------------------------------

await kase('OpenAI Responses', 'text, usage with the cached part, and the request', async (check) => {
  replies.push({ sse: O.responses_text });
  const g = await run(openaiAdapter, conn('openai'), { messages: [sys, ask], cacheKey: 'thread-1' });
  check('text', g.text === 'Hello', g.text);
  check('usage', g.usage?.inputTokens === 20 && g.usage?.outputTokens === 5 && g.usage?.cachedInputTokens === 8, g.usage);
  check('done', g.done === 'stop', g.done);
  const b = seen[0]?.body;
  check('path', /\/responses$/.test(seen[0]?.path || ''), seen[0]?.path);
  check('instructions, nothing stored, cache key', b?.instructions === 'You are a test.' && b?.store === false && b?.prompt_cache_key === 'thread-1', b);
  check('bearer key', seen[0]?.headers.authorization === 'Bearer test-key');
});
await kase('OpenAI Responses', 'a tool call keeps its encrypted reasoning for the next turn', async (check) => {
  replies.push({ sse: O.responses_tool });
  const g = await run(openaiAdapter, conn('openai'), { messages: [sys, ask], tools: TOOLS });
  check('one call', g.calls.length === 1 && g.calls[0].id === 'call_1' && g.calls[0].arguments.query === 'fee', g.calls);
  check('done', g.done === 'tool_calls', g.done);
  check('asked for encrypted reasoning', json(seen[0]?.body.include).includes('reasoning.encrypted_content'), seen[0]?.body.include);
  replies.push({ sse: O.responses_text });
  await run(openaiAdapter, conn('openai'), { messages: [sys, ask, { role: 'assistant', content: '', toolCalls: g.calls }, { role: 'tool', toolCallId: 'call_1', name: 'search_knowledge', content: 'AED 1,200.' }], tools: TOOLS });
  const input = seen[1]?.body.input || [];
  const ri = input.findIndex((x: any) => x.type === 'reasoning');
  const fi = input.findIndex((x: any) => x.type === 'function_call');
  check('reasoning item sent back before the call', ri >= 0 && fi > ri && input[ri].encrypted_content === 'gAAAA-enc', input);
  check('the result follows', input.at(-1)?.type === 'function_call_output' && input.at(-1).call_id === 'call_1', input.at(-1));
});
await kase('OpenAI Responses', 'an answer cut at the output limit says so', async (check) => {
  replies.push({ sse: O.responses_incomplete });
  const g = await run(openaiAdapter, conn('openai'), { messages: [sys, ask] });
  check('done is length', g.done === 'length', g.done);
});
await kase('OpenAI Responses', 'a failed response is an error', async (check) => {
  replies.push({ sse: O.responses_failed });
  const g = await run(openaiAdapter, conn('openai'), { messages: [sys, ask] });
  check('error', !!g.error && /failed to respond/.test(g.error), g.error);
});

await kase('OpenAI Responses', 'a reasoning summary is asked for, and streams as reasoning beside the answer', async (check) => {
  const part = (i: number) => ({ data: { type: 'response.reasoning_summary_part.added', item_id: 'rs_1', output_index: 0, summary_index: i, part: { type: 'summary_text', text: '' } } });
  const said = (i: number, delta: string) => ({ data: { type: 'response.reasoning_summary_text.delta', item_id: 'rs_1', output_index: 0, summary_index: i, delta } });
  replies.push({ sse: [O.responses_text[0], part(0), said(0, 'Checking the '), said(0, 'fee table.'), part(1), said(1, 'Found it.'), ...O.responses_text.slice(1)] });
  const g = await run(openaiAdapter, conn('openai'), { messages: [sys, ask], effort: 'medium', thinkingSummary: true });
  check('summary asked for beside the level', json(seen[0]?.body.reasoning) === json({ effort: 'medium', summary: 'auto' }), seen[0]?.body.reasoning);
  check('reasoning, its parts kept apart', g.reasoning === 'Checking the fee table.\n\nFound it.', g.reasoning);
  check('the answer unchanged', g.text === 'Hello' && g.done === 'stop', g.text);
  const body = async (adapter: Adapter, c: any, req: any) => {
    replies.push({ sse: O.responses_text });
    seen.length = 0;
    await run(adapter, c, { messages: [sys, ask], ...req });
    return seen[0]?.body || {};
  };
  check('setting off: the level alone', json((await body(openaiAdapter, conn('openai'), { effort: 'medium', thinkingSummary: false })).reasoning) === json({ effort: 'medium' }));
  check('no summary when the model is told not to think', json((await body(openaiAdapter, conn('openai'), { effort: 'none', thinkingSummary: true })).reasoning) === json({ effort: 'none' }));
  const { xaiAdapter } = await import('../server/providers/openai.ts');
  check('xAI is not asked', json((await body(xaiAdapter, conn('xai'), { effort: 'high', thinkingSummary: true })).reasoning) === json({ effort: 'high' }));
});
await kase('OpenAI Responses', 'an organisation that refuses reasoning.summary gets the request again without it, keeping the level', async (check) => {
  const refused = { status: 400, json: { error: { message: 'Your organization must be verified to generate reasoning summaries.', type: 'invalid_request_error', param: 'reasoning.summary', code: 'unsupported_value' } } };
  replies.push(refused, { sse: O.responses_text });
  const g = await run(openaiAdapter, conn('openai'), { messages: [sys, ask], effort: 'high', thinkingSummary: true });
  check('answered', g.text === 'Hello' && !g.error, g.error);
  check('first with the summary, then without it and with the level', seen.length === 2 && seen[0]?.body.reasoning?.summary === 'auto' && json(seen[1]?.body.reasoning) === json({ effort: 'high' }), seen.map((x) => x.body.reasoning));
  replies.push({ sse: O.responses_text });
  seen.length = 0;
  const again = await run(openaiAdapter, conn('openai'), { messages: [sys, ask], effort: 'high', thinkingSummary: true });
  check('the next request on that connection goes once, without the summary', again.text === 'Hello' && seen.length === 1 && json(seen[0]?.body.reasoning) === json({ effort: 'high' }), seen.map((x) => x.body.reasoning));
  // Another connection with the same address, name and model (another account's key) still asks: the
  // refusal is remembered for the connection, not for its address or name.
  replies.push({ sse: O.responses_text });
  seen.length = 0;
  const other = await run(openaiAdapter, { ...conn('openai'), id: 'c_openai_b' }, { messages: [sys, ask], effort: 'high', thinkingSummary: true });
  check('another connection, same address and name, still asks for the summary', other.text === 'Hello' && seen.length === 1 && json(seen[0]?.body.reasoning) === json({ effort: 'high', summary: 'auto' }), seen.map((x) => x.body.reasoning));
  // The same on a ChatGPT plan's route, which has its own list of settings it may drop.
  const { responsesStream } = await import('../server/providers/openai.ts');
  replies.push(refused, { sse: O.responses_text });
  seen.length = 0;
  let text = '';
  for await (const e of responsesStream({ model: 'gpt-test', messages: [sys, ask] as any, effort: 'high', thinkingSummary: true }, { url: `${base}/responses`, headers: {}, label: 'Plan', connId: 'plan_a', flavor: 'openai', plan: true })) if (e.type === 'text') text += e.delta;
  check('a plan too', text === 'Hello' && seen.length === 2 && seen[0]?.body.reasoning?.summary === 'auto' && json(seen[1]?.body.reasoning) === json({ effort: 'high' }), seen.map((x) => x.body.reasoning));
  replies.push({ sse: O.responses_text });
  seen.length = 0;
  text = '';
  for await (const e of responsesStream({ model: 'gpt-test', messages: [sys, ask] as any, effort: 'high', thinkingSummary: true }, { url: `${base}/responses`, headers: {}, label: 'Plan', connId: 'plan_a', flavor: 'openai', plan: true })) if (e.type === 'text') text += e.delta;
  check('and the plan is not asked again', text === 'Hello' && seen.length === 1 && json(seen[0]?.body.reasoning) === json({ effort: 'high' }), seen.map((x) => x.body.reasoning));
  // Every plan has the same address and name; another person's plan still asks.
  replies.push({ sse: O.responses_text });
  seen.length = 0;
  text = '';
  for await (const e of responsesStream({ model: 'gpt-test', messages: [sys, ask] as any, effort: 'high', thinkingSummary: true }, { url: `${base}/responses`, headers: {}, label: 'Plan', connId: 'plan_b', flavor: 'openai', plan: true })) if (e.type === 'text') text += e.delta;
  check("another person's plan still asks", text === 'Hello' && seen.length === 1 && json(seen[0]?.body.reasoning) === json({ effort: 'high', summary: 'auto' }), seen.map((x) => x.body.reasoning));
});

// ---- Chat Completions (local servers, gateways) -------------------------------------------------------

await kase('Chat Completions', 'text and usage', async (check) => {
  replies.push({ sse: O.chat_text });
  const g = await run(compatibleAdapter, conn('openai-compatible'), { messages: [sys, ask] });
  check('text', g.text === 'Hello', g.text);
  check('usage', g.usage?.inputTokens === 30 && g.usage?.outputTokens === 7 && g.usage?.cachedInputTokens === 10, g.usage);
  check('path', /\/chat\/completions$/.test(seen[0]?.path || ''), seen[0]?.path);
  check('system message first', seen[0]?.body.messages?.[0]?.role === 'system', seen[0]?.body.messages);
});
await kase('Chat Completions', 'a refusal is shown and ends as a refusal', async (check) => {
  replies.push({ sse: [{ data: { id: 'c1', object: 'chat.completion.chunk', choices: [{ index: 0, delta: { role: 'assistant', refusal: 'I cannot help with that.' }, finish_reason: 'stop' }] } }, { data: '[DONE]' }] });
  const g = await run(compatibleAdapter, conn('openai-compatible'), { messages: [sys, ask] });
  check('its words shown', g.text === 'I cannot help with that.', g.text);
  check('done is refusal', g.done === 'refusal', g.done);
});
await kase('Chat Completions', 'two calls arriving in pieces', async (check) => {
  replies.push({ sse: O.chat_two_tools });
  const g = await run(compatibleAdapter, conn('openai-compatible'), { messages: [sys, ask], tools: TOOLS });
  check('two calls in order with whole arguments', g.calls.length === 2 && g.calls[0].arguments.query === 'fee' && g.calls[1].arguments.id === 'LIC-7', g.calls);
  check('done', g.done === 'tool_calls', g.done);
});
await kase('Chat Completions', 'a local server that sends each call whole at index 0', async (check) => {
  replies.push({ sse: O.chat_whole_calls });
  const g = await run(compatibleAdapter, conn('openai-compatible'), { messages: [sys, ask], tools: TOOLS });
  check('two calls', g.calls.length === 2 && g.calls[0].id === 'call_x' && g.calls[1].id === 'call_y', g.calls);
});
await kase('Chat Completions', 'an answer cut at the output limit says so', async (check) => {
  replies.push({ sse: O.chat_length });
  const g = await run(compatibleAdapter, conn('openai-compatible'), { messages: [sys, ask] });
  check('done is length', g.done === 'length', g.done);
});
await kase('Chat Completions', 'a stream that ends early is an error the harness tries again on', async (check) => {
  replies.push({ sse: O.chat_cut });
  const g = await run(compatibleAdapter, conn('openai-compatible'), { messages: [sys, ask] });
  check('matches TRANSIENT_ERROR', transient(g.error), g.error);
});

// ---- Gemini --------------------------------------------------------------------------------------------

await kase('Gemini', 'text and usage (thinking counted as output)', async (check) => {
  replies.push({ sse: G.text });
  const g = await run(geminiAdapter, conn('gemini'), { model: 'gemini-test', messages: [sys, ask] });
  check('text', g.text === 'Hello', g.text);
  check('usage', g.usage?.inputTokens === 9 && g.usage?.outputTokens === 5 && g.usage?.cachedInputTokens === 4, g.usage);
  check('path', /:streamGenerateContent\?alt=sse$/.test(seen[0]?.path || ''), seen[0]?.path);
  check('key header', seen[0]?.headers['x-goog-api-key'] === 'test-key');
});
await kase('Gemini', 'a call keeps its thought signature for the next turn', async (check) => {
  replies.push({ sse: G.tool });
  const g = await run(geminiAdapter, conn('gemini'), { model: 'gemini-3-test', messages: [sys, ask], tools: TOOLS });
  check('one call with its signature', g.calls.length === 1 && g.calls[0].meta?.thoughtSignature === 'CiQB-sig', g.calls);
  check('done', g.done === 'tool_calls', g.done);
  replies.push({ sse: G.text });
  await run(geminiAdapter, conn('gemini'), { model: 'gemini-3-test', messages: [sys, ask, { role: 'assistant', content: '', toolCalls: g.calls }, { role: 'tool', toolCallId: g.calls[0]?.id, name: 'search_knowledge', content: '{"fee":"AED 1,200"}' }], tools: TOOLS });
  const c = seen[1]?.body.contents || [];
  check('signature sent back on the call', c[1]?.parts?.[0]?.thoughtSignature === 'CiQB-sig', c[1]);
  check('result as a function response', c[2]?.parts?.[0]?.functionResponse?.response?.fee === 'AED 1,200', c[2]);
});
await kase('Gemini', 'an answer cut at the output limit says so', async (check) => {
  replies.push({ sse: G.max_tokens });
  const g = await run(geminiAdapter, conn('gemini'), { model: 'gemini-test', messages: [sys, ask] });
  check('done is length', g.done === 'length', g.done);
});
await kase('Gemini', 'a blocked answer is an error and not tried again', async (check) => {
  replies.push({ sse: G.safety });
  const g = await run(geminiAdapter, conn('gemini'), { model: 'gemini-test', messages: [sys, ask] });
  check('error', /safety/.test(g.error || ''), g.error);
  check('not tried again', !transient(g.error), g.error);
});

await kase('Gemini', 'thoughts asked for on a model that thinks, shown as reasoning and never in the answer', async (check) => {
  const thought = (text: string) => ({ data: { candidates: [{ content: { role: 'model', parts: [{ text, thought: true }] }, index: 0 }] } });
  replies.push({ sse: [thought('Looking for the fee. '), thought('Found it.'), ...G.text] });
  const g = await run(geminiAdapter, conn('gemini'), { model: 'gemini-3-pro-preview', messages: [sys, ask], effort: 'high', thinkingSummary: true });
  check('includeThoughts beside the level', json(seen[0]?.body.generationConfig?.thinkingConfig) === json({ thinkingLevel: 'high', includeThoughts: true }), seen[0]?.body.generationConfig);
  check('reasoning', g.reasoning === 'Looking for the fee. Found it.', g.reasoning);
  check('the answer unchanged', g.text === 'Hello' && g.done === 'stop', g.text);
  const config = async (model: string, req: any) => {
    replies.push({ sse: G.text });
    seen.length = 0;
    await run(geminiAdapter, conn('gemini'), { model, messages: [sys, ask], ...req });
    return seen[0]?.body.generationConfig;
  };
  check('setting off: the level alone', json((await config('gemini-3-pro-preview', { effort: 'high', thinkingSummary: false }))?.thinkingConfig) === json({ thinkingLevel: 'high' }));
  check('Gemini 2.5 with no level: asked all the same', json((await config('gemini-2.5-flash', { thinkingSummary: true }))?.thinkingConfig) === json({ includeThoughts: true }));
  check('Gemini 2.0, which does not think, is not asked', (await config('gemini-2.0-flash', { thinkingSummary: true })) === undefined);
});
await kase('Gemini', 'an endpoint that refuses includeThoughts gets the request again without it', async (check) => {
  replies.push({ status: 400, json: { error: { code: 400, message: 'Invalid JSON payload received. Unknown name "includeThoughts" at \'generation_config.thinking_config\': Cannot find field.', status: 'INVALID_ARGUMENT' } } }, { sse: G.text });
  const g = await run(geminiAdapter, conn('gemini'), { model: 'gemini-3-flash', messages: [sys, ask], effort: 'low', thinkingSummary: true });
  check('answered', g.text === 'Hello' && !g.error, g.error);
  check('then the level alone', seen.length === 2 && seen[0]?.body.generationConfig?.thinkingConfig?.includeThoughts === true && json(seen[1]?.body.generationConfig?.thinkingConfig) === json({ thinkingLevel: 'low' }), seen.map((x) => x.body.generationConfig));
  replies.push({ sse: G.text });
  seen.length = 0;
  const again = await run(geminiAdapter, conn('gemini'), { model: 'gemini-3-flash', messages: [sys, ask], effort: 'low', thinkingSummary: true });
  check('the next request on that connection goes once, with the level alone', again.text === 'Hello' && seen.length === 1 && json(seen[0]?.body.generationConfig?.thinkingConfig) === json({ thinkingLevel: 'low' }), seen.map((x) => x.body.generationConfig));
});

// A tool's pictures (stage 9B): inside the result for Anthropic, beside it for Gemini, in one user message after
// the run of results for the OpenAI APIs (which take pictures only from the person).
{
  const { anthropicMessages } = await import('../server/providers/anthropic.ts');
  const pic = { type: 'image', mime: 'image/jpeg', data: 'AAAA' };
  const calls = { role: 'assistant', content: '', toolCalls: [{ id: 't1', name: 'browser_look', arguments: {} }, { id: 't2', name: 'browser_read', arguments: {} }] };
  const look = { role: 'tool', toolCallId: 't1', name: 'browser_look', content: [{ type: 'text', text: 'The page is attached.' }, pic] };
  const read = { role: 'tool', toolCallId: 't2', name: 'browser_read', content: 'Page text.' };
  const msgs: any[] = [sys, ask, calls, look, read];
  await kase('Pictures from tools', 'Anthropic: the picture goes inside the tool result', async (check) => {
    const out = anthropicMessages(msgs as any);
    const res = out.flatMap((t: any) => t.content).find((b: any) => b.type === 'tool_result' && b.tool_use_id === 't1');
    check('an image block inside the result', Array.isArray(res?.content) && res.content.some((b: any) => b.type === 'image' && b.source?.data === 'AAAA'), res);
  });
  await kase('Pictures from tools', 'Gemini: the picture beside the function response', async (check) => {
    replies.push({ sse: G.text });
    await run(geminiAdapter, conn('gemini'), { messages: msgs });
    const parts = (seen[0]?.body?.contents || []).flatMap((c: any) => c.parts);
    check('inline data after the response', parts.some((p: any) => p.inlineData?.data === 'AAAA'), parts.map((p: any) => Object.keys(p)[0]));
  });
  await kase('Pictures from tools', 'Chat Completions: one user message with the picture, after both results', async (check) => {
    replies.push({ sse: O.chat_text });
    const g = await run(compatibleAdapter, conn('openai-compatible'), { messages: msgs });
    const m = seen[0]?.body?.messages || [];
    check('answered', !g.error, g.error);
    const roles = m.map((x: any) => x.role).join(',');
    check('tool, tool, then a user message with the picture', /assistant,tool,tool,user$/.test(roles) && m.at(-1).content.some((p: any) => p.type === 'image_url' && /^data:image\/jpeg;base64,AAAA/.test(p.image_url.url)), roles);
  });
}

// A key pasted at first run (#277): its start names the provider, the connection starts on the catalog's
// model, the key reaches the stand-in vendor where that provider reads it, and a refused key brings back the
// provider's own words, which setup shows under the field.
{
  const { KEY_PROVIDERS, providerForKey } = await import('../server/providers/keyPrefix.ts');
  const { PROVIDERS, PRESETS } = await import('../server/providers/catalog.ts');
  const { xaiAdapter } = await import('../server/providers/openai.ts');
  const KEYS = 'Keys pasted at setup';
  await kase(KEYS, 'the start of a key names its provider; the longer start wins over sk-', async (check) => {
    const table: [string, string | null][] = [
      ['sk-ant-api03-abcdefghijklmnop', 'anthropic'],
      ['sk-or-v1-0123456789abcdef', 'openrouter'],
      ['xai-0123456789abcdefABCDEF', 'xai'],
      ['AIzaSyA-0123456789abcdefghij', 'gemini'],
      ['gsk_0123456789abcdefABCDEF', 'groq'],
      ['sk-proj-0123456789abcdef', 'openai'],
      ['sk-0123456789abcdef', 'openai'],
      ['  sk-ant-api03-pasted-with-spaces \n', 'anthropic'],
      ['pk-0123456789abcdef', null],
      ['0123456789abcdef', null],
      ['sk-ant-', null],
      ['sk-', null],
      ['', null],
    ];
    for (const [key, id] of table) check(`${JSON.stringify(key.slice(0, 12))} is ${id ?? 'not known'}`, (providerForKey(key)?.id ?? null) === id, providerForKey(key)?.id ?? null);
    check('six providers, each named once', KEY_PROVIDERS.length === 6 && new Set(KEY_PROVIDERS.map((p) => p.id)).size === 6, KEY_PROVIDERS.map((p) => p.id));
  });
  await kase(KEYS, 'each starts on the catalog model, with a kind the personal key form takes', async (check) => {
    for (const k of KEY_PROVIDERS) {
      const info = PROVIDERS.find((p) => p.kind === k.kind);
      check(`${k.id}: a personal kind`, !!info?.personal, k.kind);
      check(`${k.id}: an address only where the kind needs one`, !!k.baseUrl === !!info?.baseUrlRequired && (!k.baseUrl || k.baseUrl.startsWith('https://')), k.baseUrl);
      const preset = k.baseUrl ? PRESETS.find((p) => p.kind === k.kind && p.baseUrl === k.baseUrl) : undefined;
      const catalogModel = k.baseUrl ? preset?.models[0] : info?.models[0];
      // Groq has no entry in the catalog: its model is the one written beside its prefix.
      if (catalogModel !== undefined || k.id !== 'groq') check(`${k.id}: the catalog's first model`, k.model === catalogModel, { model: k.model, catalogModel });
      check(`${k.id}: a model`, !!k.model, k);
    }
  });
  const adapterFor: Record<string, Adapter> = { anthropic: anthropicAdapter, openai: openaiAdapter, xai: xaiAdapter as Adapter, gemini: geminiAdapter, 'openai-compatible': compatibleAdapter };
  const sample: Record<string, string> = { anthropic: 'sk-ant-api03-test', openrouter: 'sk-or-v1-test', xai: 'xai-test', gemini: 'AIzaSy-test', groq: 'gsk_test', openai: 'sk-proj-test' };
  for (const k of KEY_PROVIDERS) {
    await kase(KEYS, `${k.label}: the key goes where it is read; a refused key gives the provider's words`, async (check) => {
      const key = sample[k.id];
      check('the sample is recognised', providerForKey(key)?.id === k.id);
      const c = { ...conn(k.kind, { model: k.model, ...(k.baseUrl ? { api: 'chat' } : {}) }), apiKey: key };
      replies.push({ sse: k.kind === 'anthropic' ? A.text : k.kind === 'gemini' ? G.text : k.baseUrl ? O.chat_text : O.responses_text });
      const ok = await run(adapterFor[k.kind], c, { model: k.model, messages: [sys, ask] });
      check('answered', ok.text === 'Hello' && !ok.error, ok.error || ok.text);
      const h = seen[0]?.headers || {};
      const sent = k.kind === 'anthropic' ? h['x-api-key'] : k.kind === 'gemini' ? h['x-goog-api-key'] : h.authorization;
      check('the key in its header', sent === (k.kind === 'anthropic' || k.kind === 'gemini' ? key : `Bearer ${key}`), sent);
      check('the model asked for', json(seen[0]?.body).includes(k.model) || (seen[0]?.path || '').includes(k.model), seen[0]?.path);
      seen.length = 0;
      replies.push({ status: 401, json: { error: { message: 'Incorrect API key provided.' } } });
      const bad = await run(adapterFor[k.kind], c, { model: k.model, messages: [sys, ask] });
      check('one request, not tried again', seen.length === 1 && !transient(bad.error), { n: seen.length, error: bad.error });
      check("the provider's own words, and what they mean", /HTTP 401/.test(bad.error || '') && (bad.error || '').includes('Incorrect API key provided.'), bad.error);
    });
  }
}

server.closeAllConnections();
server.close();
console.log('');
for (const [group, t] of tally) console.log(`${group}: ${t.passed} of ${t.total}`);
console.log(failures ? `\n${failures} failed` : '\nAll required cases passed.');
process.exit(failures ? 1 : 0);
