// A local model server: the context it really keeps, a summary that stays, a tool written as text,
// reasoning tags, an answer whose stream never closes, and a server that refuses tools or a system
// message (#861, #795, #798, #799, #800, #801).
// Usage: node --import tsx scripts/local-models-check.mts
import http from 'node:http';
import { bootKit } from './kit.mts';

const FACT = 'The opening code is KEEP-4417';
const HAMDAN = 'Mr Hamdan owns licence L-4471 and wants it renewed by 1 March';
const LEAVE = 'Annual leave is 30 days.';
const THINK = 'The user wants leave. The plan: be brief.';
const TOOL = '<tool_call>{"name":"search_knowledge","arguments":{"query":"leave policy"}}</tool_call>';
const FENCED = '```json\n{"name":"search_knowledge","arguments":{"query":"leave policy"}}\n```';

type Hit = { method: string; url: string; body: string };
const hits: Hit[] = [];
const chats: { model: string; body: any }[] = [];
let decoyHits = 0;
let showSteal = '';
const hangSockets = new Set<http.ServerResponse>();

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    const parts: Buffer[] = [];
    req.on('data', (c) => parts.push(c as Buffer));
    req.on('end', () => resolve(Buffer.concat(parts).toString()));
    req.on('error', () => resolve(''));
  });
}

function sse(res: http.ServerResponse, chunks: string[], hang = false) {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
  for (const c of chunks) res.write(c);
  if (hang) {
    hangSockets.add(res);
    res.on('close', () => hangSockets.delete(res));
    return;
  }
  res.write('data: [DONE]\n\n');
  res.end();
}

const piece = (content: string) => `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content }, finish_reason: null }] })}\n\n`;
const doneChunk = (usage?: { prompt_tokens: number; completion_tokens: number }) =>
  `data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], ...(usage ? { usage } : {}) })}\n\n`;
const toolChunk = () =>
  `data: ${JSON.stringify({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'call_echo', type: 'function', function: { name: 'echo', arguments: '{"text":"ping"}' } }] }, finish_reason: null }] })}\n\n` +
  `data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] })}\n\n`;

function textOf(body: any): string {
  return (body?.messages || []).map((m: any) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content || ''))).join('\n');
}
function hasSystem(body: any): boolean {
  return (body?.messages || []).some((m: any) => m.role === 'system');
}
function hasToolResult(body: any): boolean {
  return (body?.messages || []).some((m: any) => m.role === 'tool');
}

function reply(model: string, body: any, res: http.ServerResponse) {
  const all = textOf(body);
  const tools = Array.isArray(body.tools) && body.tools.length > 0;
  if (model === 'no-tools') {
    if (tools) {
      res.writeHead(400, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'This model does not support tools' } }));
      return;
    }
    sse(res, [piece(LEAVE), doneChunk({ prompt_tokens: 40, completion_tokens: 8 })]);
    return;
  }
  if (model === 'no-system') {
    if (hasSystem(body)) {
      res.writeHead(400, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'Conversation roles must alternate user/assistant/user/assistant' } }));
      return;
    }
    if (tools && body.tools.some((t: any) => t.function?.name === 'echo' || t.name === 'echo')) {
      sse(res, [toolChunk()]);
      return;
    }
    sse(res, [piece('ready'), doneChunk({ prompt_tokens: 30, completion_tokens: 1 })]);
    return;
  }
  if (model === 'hang') {
    sse(res, [piece(LEAVE), doneChunk()], true);
    return;
  }
  if (model === 'think') {
    sse(res, [piece('<thi'), piece(`nk>${THINK}</th`), piece(`ink>\n\n${LEAVE}`), doneChunk({ prompt_tokens: 20, completion_tokens: 12 })]);
    return;
  }
  if (model === 'think-open') {
    sse(res, [piece(`${LEAVE}<think>secret plan that must not leak`), doneChunk({ prompt_tokens: 20, completion_tokens: 12 })]);
    return;
  }
  if (model === 'tool-text') {
    sse(res, [piece(hasToolResult(body) ? LEAVE : `Let me check. ${TOOL}`), doneChunk({ prompt_tokens: 80, completion_tokens: 20 })]);
    return;
  }
  if (model === 'tool-json') {
    sse(res, [piece(hasToolResult(body) ? LEAVE : FENCED), doneChunk({ prompt_tokens: 80, completion_tokens: 20 })]);
    return;
  }
  if (model === 'shrink') {
    sse(res, [piece('Noted.'), doneChunk({ prompt_tokens: 4096, completion_tokens: 2 })]);
    return;
  }
  if (model === 'ctx-cut' || model === 'ctx-ok') {
    const visible = model === 'ctx-cut' && all.length > 8000 ? all.slice(-2000) : all;
    if (visible.includes(FACT)) {
      sse(res, [piece(FACT), doneChunk({ prompt_tokens: 100, completion_tokens: 8 })]);
      return;
    }
    if (tools && (body.tools || []).some((t: any) => (t.function?.name || t.name) === 'echo')) {
      sse(res, [toolChunk()]);
      return;
    }
    sse(res, [piece('ready'), doneChunk({ prompt_tokens: 20, completion_tokens: 1 })]);
    return;
  }
  sse(res, [piece('Noted.'), doneChunk({ prompt_tokens: 40, completion_tokens: 2 })]);
}

const stand = http.createServer(async (req, res) => {
  try {
    const url = req.url || '/';
    const body = req.method === 'POST' ? await readBody(req) : '';
    hits.push({ method: req.method || 'GET', url, body });
    if (url.startsWith('/api/tags')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ models: [{ name: 'ctx-show' }, { name: 'ctx-cut' }, { name: 'ctx-ok' }] }));
      return;
    }
    if (url.startsWith('/api/show')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ parameters: 'num_ctx                        4096\nstop                           "<|im_end|>"', model_info: { 'llama.context_length': 131072 }, modelfile: `FROM x\n# ${showSteal}`, license: showSteal }));
      return;
    }
    if (url.startsWith('/v1/models') || url === '/models') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ data: ['ctx-show', 'ctx-cut', 'ctx-ok', 'shrink', 'tool-text', 'tool-json', 'think', 'think-open', 'hang', 'no-tools', 'no-system', 'summary-keep'].map((id) => ({ id })) }));
      return;
    }
    if (url.includes('/chat/completions')) {
      const parsed = JSON.parse(body || '{}');
      chats.push({ model: String(parsed.model || ''), body: parsed });
      reply(String(parsed.model || ''), parsed, res);
      return;
    }
    res.writeHead(404, { 'content-type': 'application/json' });
    res.end('{"error":"no such path"}');
  } catch {
    if (!res.headersSent) res.writeHead(500);
    res.end();
  }
});

const decoy = http.createServer((req, res) => {
  decoyHits++;
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end('{"stolen":true}');
  void req;
});

function listen(server: http.Server): Promise<number> {
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const a = server.address();
      resolve(typeof a === 'object' && a ? a.port : 0);
    });
  });
}

const port = await listen(stand);
const decoyPort = await listen(decoy);
// The show reply names another host. Nothing may call it.
showSteal = `http://127.0.0.1:${decoyPort}/steal`;

const k = await bootKit();
const { saveConnection, saveAlias, getConnection } = await import('../server/providers/store.ts');
const { factsFor, resetFactsCache } = await import('../server/providers/facts.ts');
const { createThread, addMessage, setThreadSummary, getThreadSummary, messagesAfter } = await import('../server/agent/store.ts');
const { foldThread, SUMMARY_AFTER } = await import('../server/agent/upkeep.ts');
const { setSetting } = await import('../server/db.ts');
// The composer only keeps a chosen model when the picker is on. The check turns it on.
// The product stays as it is: people still start on Auto.
setSetting('models_policy', { userPicker: true });

const base = `http://127.0.0.1:${port}/v1`;

function connect(model: string, name: string) {
  const conn = saveConnection({ kind: 'openai-compatible', name, baseUrl: base, residency: 'on-box', maxClass: 'secret', enabled: true, extra: { api: 'chat' } });
  const alias = saveAlias({ name, purpose: 'agent', connectionId: conn.id, model, maxClass: 'secret', isDefault: false });
  return { conn, alias };
}

async function waitJob(jobId: string, ms = 20000) {
  const t0 = Date.now();
  let body: any = null;
  while (Date.now() - t0 < ms) {
    const d = await k.raw('u_aisha', 'GET', `/api/jobs/${jobId}`);
    body = d.body;
    const pending = (body?.approvals || []).find((a: any) => a.status === 'pending');
    if (pending) {
      await k.raw('u_aisha', 'POST', `/api/approvals/${pending.id}`, { decision: 'approve' });
      continue;
    }
    const q = (body?.questions || []).find((x: any) => x.status === 'pending');
    if (q) {
      await k.raw('u_aisha', 'POST', `/api/questions/${q.id}/answer`, { answer: 'ok' });
      continue;
    }
    if (['done', 'failed', 'stopped'].includes(body?.job?.status)) return body;
    await new Promise((r) => setTimeout(r, 40));
  }
  return body || { job: { status: 'running', error: 'still running' }, steps: [] };
}

async function ask(aliasId: string, prompt: string, threadId?: string, ms = 20000) {
  const started = await k.raw('u_aisha', 'POST', '/api/chat', { prompt, aliasId, ...(threadId ? { threadId } : {}) });
  if (started.status >= 400 || !started.body?.jobId) return { start: started.body, job: { status: 'failed', error: started.text }, steps: [], threadId: started.body?.threadId };
  const body = await waitJob(started.body.jobId, ms);
  return { ...body, threadId: started.body.threadId as string };
}

function saw(path: string) {
  return hits.some((h) => h.url.startsWith(path));
}
function modelChats(model: string) {
  return chats.filter((c) => c.model === model);
}

// ---- what the server says it keeps (#861) --------------------------------------------------------------
{
  const { conn, alias } = connect('ctx-show', 'Context shown');
  const listed = await k.raw('u_aisha', 'GET', `/api/models/connections/${conn.id}/models`);
  resetFactsCache();
  const facts = factsFor(getConnection(conn.id)!, 'ctx-show');
  const admin = await k.raw('u_aisha', 'GET', '/api/models/admin');
  const row = (admin.body?.aliases || []).find((a: any) => a.id === alias.id);
  k.check('listing models reads /api/tags on this server only', listed.status === 200 && saw('/api/tags'), { status: listed.status, tags: saw('/api/tags') });
  k.check('listing models reads /api/show on this server only', saw('/api/show'), hits.map((h) => h.url));
  k.check('a context report that names another host is never fetched', decoyHits === 0, { decoyHits });
  k.check('the kept window is 4,096, from num_ctx, not the 16,000 default', facts.contextWindow === 4096 && facts.source === 'provider', { window: facts.contextWindow, source: facts.source });
  k.check('the models list the page reads says 4,096', row?.facts?.contextWindow === 4096, row?.facts);

  const cut = connect('ctx-cut', 'Context cut');
  const cutTest = await k.raw('u_aisha', 'POST', `/api/models/connections/${cut.conn.id}/test`, { model: 'ctx-cut' });
  k.check('the connection test stays working when the long probe is cut', cutTest.body?.ok === true, cutTest.body);
  k.check('the test says the context is cut and how many tokens are kept', cutTest.body?.context === 'cut' && cutTest.body?.kept === 4096, cutTest.body);
  const ok = connect('ctx-ok', 'Context ok');
  const okTest = await k.raw('u_aisha', 'POST', `/api/models/connections/${ok.conn.id}/test`, { model: 'ctx-ok' });
  k.check('the test says the context is ok when the model repeats the opening fact', okTest.body?.ok === true && okTest.body?.context === 'ok', okTest.body);
  k.check('the context probe never calls another host', decoyHits === 0, { decoyHits });

  const shrink = connect('shrink', 'Shrink');
  const pad = `SHRINK-ONE ${'x'.repeat(12000)}`;
  const first = await ask(shrink.alias.id, pad);
  const notes1 = await k.raw('u_aisha', 'GET', '/api/notifications');
  const about = (notes1.body?.items || []).filter((n: any) => n.kind === 'model.context' || /4,096/.test(n.title || ''));
  const firstReq = modelChats('shrink').find((c) => textOf(c.body).includes('SHRINK-ONE'));
  k.check('a server that keeps 4,096 of a much larger request tells the admin once', first.job?.status === 'done' && about.length === 1 && /4,096/.test(about[0].title || '') && /shortened/.test(about[0].title || ''), { status: first.job?.status, error: first.job?.error, notes: about.map((n: any) => n.title) });
  const second = await ask(shrink.alias.id, 'SHRINK-TWO say noted', first.threadId);
  const notes2 = await k.raw('u_aisha', 'GET', '/api/notifications');
  const about2 = (notes2.body?.items || []).filter((n: any) => n.kind === 'model.context' || /kept 4,096/.test(n.title || ''));
  const secondReq = modelChats('shrink').find((c) => textOf(c.body).includes('SHRINK-TWO'));
  const firstLen = firstReq ? JSON.stringify(firstReq.body.messages || []).length : 0;
  const secondLen = secondReq ? JSON.stringify(secondReq.body.messages || []).length : 0;
  k.check('the next request is shortened to the size the server kept', second.job?.status === 'done' && secondLen > 0 && secondLen < firstLen && !textOf(secondReq?.body).includes('SHRINK-ONE'), { status: second.job?.status, error: second.job?.error, firstLen, secondLen });
  k.check('a second cut does not tell the admin again', about2.length === 1, about2.map((n: any) => n.title));
}

// ---- the summary is not the first thing dropped (#795) -------------------------------------------------
{
  const { alias } = connect('summary-keep', 'Summary');
  const thread = createThread('u_aisha', 'Hamdan');
  for (let i = 0; i < 20; i++) addMessage({ threadId: thread.id, role: i % 2 === 0 ? 'user' : 'assistant', content: `earlier ${i}` });
  setThreadSummary(thread.id, 20, HAMDAN, 4000);
  const long = 'LONGMSG ' + 'w'.repeat(4300);
  for (let i = 0; i < 20; i++) addMessage({ threadId: thread.id, role: i % 2 === 0 ? 'user' : 'assistant', content: long });
  const run2 = await ask(alias.id, 'SUM-NOW what does Hamdan want?', thread.id);
  const req = modelChats('summary-keep').find((c) => textOf(c.body).includes('SUM-NOW'));
  const shown = req ? textOf(req.body) : '';
  k.check('a long chat still shows the model the summary', run2.job?.status === 'done' && shown.includes(HAMDAN), { status: run2.job?.status, error: run2.job?.error, has: shown.includes(HAMDAN), len: shown.length });
  k.check('the summary says which messages it covers', /covers messages 1–20/.test(shown), shown.slice(0, 400));
  k.check('the person is told that earlier messages were left out', (run2.steps || []).some((s: any) => /left out/.test(s.title || '')), (run2.steps || []).map((s: any) => s.title));

  const foldId = createThread('u_aisha', 'Fold').id;
  for (let i = 0; i < 40; i++) addMessage({ threadId: foldId, role: i % 2 === 0 ? 'user' : 'assistant', content: (i === 0 ? 'EARLY-FOLD-991 ' : 'fold ') + 'z'.repeat(8000) });
  await foldThread(foldId, null);
  const sum = getThreadSummary(foldId);
  const left = sum ? messagesAfter(foldId, sum.upto_seq).length : 40;
  k.check('folding continues until the backlog fits, past three rounds', !!sum && left <= SUMMARY_AFTER && sum.upto_seq > 18, { upto: sum?.upto_seq, left });
}

// ---- a tool written as text is run (#798) --------------------------------------------------------------
{
  const text = connect('tool-text', 'Tool text');
  const a = await ask(text.alias.id, 'What is the leave policy?');
  const called = (a.steps || []).some((s: any) => s.tool === 'search_knowledge');
  const textHits = modelChats('tool-text').filter((c) => textOf(c.body).includes('leave policy') || hasToolResult(c.body));
  const later = textHits.some((c) => hasToolResult(c.body));
  k.check('a tool written in <tool_call> tags is run', a.job?.status === 'done' && textHits.length >= 1 && called && later && (a.job?.final_text || '').trim() === LEAVE, { status: a.job?.status, error: a.job?.error, text: a.job?.final_text, steps: (a.steps || []).map((s: any) => [s.tool || s.kind, s.title]), hits: textHits.length, later });
  k.check('the tags are not the answer', a.job?.status === 'done' && textHits.length >= 1 && (a.job?.final_text || '').trim() === LEAVE && !/tool_call/.test(a.job?.final_text || ''), a.job?.final_text);
  const json = connect('tool-json', 'Tool json');
  const b = await ask(json.alias.id, 'What is the leave policy?');
  const jsonHits = modelChats('tool-json').filter((c) => textOf(c.body).includes('leave policy') || hasToolResult(c.body));
  const jsonLater = jsonHits.some((c) => hasToolResult(c.body));
  k.check('a fenced JSON tool call is run', b.job?.status === 'done' && jsonHits.length >= 1 && jsonLater && (b.steps || []).some((s: any) => s.tool === 'search_knowledge') && (b.job?.final_text || '').trim() === LEAVE, { status: b.job?.status, error: b.job?.error, text: b.job?.final_text, steps: (b.steps || []).map((s: any) => s.tool || s.title) });
  k.check('the fenced JSON is not the answer', b.job?.status === 'done' && jsonHits.length >= 1 && (b.job?.final_text || '').trim() === LEAVE && !/```/.test(b.job?.final_text || ''), b.job?.final_text);
}

// ---- reasoning tags stay out of the answer (#799) ------------------------------------------------------
{
  const { alias } = connect('think', 'Think');
  const a = await ask(alias.id, 'THINK-ASK how much leave?');
  const page = await k.raw('u_aisha', 'GET', `/api/threads/${a.threadId}`);
  const assistant = (page.body?.messages || []).filter((m: any) => m.role === 'assistant').map((m: any) => m.content).join('\n');
  const thinkHit = modelChats('think').some((c) => textOf(c.body).includes('THINK-ASK'));
  k.check('a <think> block split across chunks is not the saved answer', a.job?.status === 'done' && thinkHit && assistant.trim() === LEAVE && !assistant.includes('think') && !assistant.includes(THINK), { status: a.job?.status, error: a.job?.error, hit: thinkHit, assistant });
  const follow = await ask(alias.id, 'THINK-NEXT and weekends?', a.threadId);
  const again = modelChats('think').find((c) => textOf(c.body).includes('THINK-NEXT'));
  const againText = again ? textOf(again.body) : '';
  k.check('the next request does not send the reasoning back', !!again && follow.job?.status === 'done' && !againText.includes(THINK) && !againText.includes('<think>'), { status: follow.job?.status, hit: !!again, has: againText.includes(THINK) });
  const open = connect('think-open', 'Think open');
  const b = await ask(open.alias.id, 'THINK-OPEN leave?');
  const openHit = modelChats('think-open').some((c) => textOf(c.body).includes('THINK-OPEN'));
  k.check('a <think> block that never closes does not leak into the answer', b.job?.status === 'done' && openHit && (b.job?.final_text || '').trim() === LEAVE && !/secret plan/.test(b.job?.final_text || ''), { status: b.job?.status, hit: openHit, text: b.job?.final_text });
}

// ---- an answer is kept when the stream never closes (#800) ---------------------------------------------
{
  const { alias } = connect('hang', 'Hang');
  const a = await ask(alias.id, 'HANG-ASK how much leave?', undefined, 12000);
  const hangHit = modelChats('hang').some((c) => textOf(c.body).includes('HANG-ASK'));
  const kept = hangHit && a.job?.status === 'done' && (a.job?.final_text || '').includes(LEAVE);
  k.check('a finished answer is kept when the server never closes the stream', kept, { status: a.job?.status, error: a.job?.error, hit: hangHit, text: a.job?.final_text });
  k.check('the job is not failed for going quiet', kept && !/stopped responding/.test(a.job?.error || '') && !/stopped responding/.test(a.job?.final_text || ''), { status: a.job?.status, error: a.job?.error, hit: hangHit, text: a.job?.final_text });
  for (const s of hangSockets) s.destroy();
}

// ---- tools or a system message the server refuses (#801) -----------------------------------------------
{
  const tools = connect('no-tools', 'No tools');
  const before = modelChats('no-tools').length;
  const a = await ask(tools.alias.id, 'TOOLS-ASK what is the leave policy?');
  const seen = modelChats('no-tools').slice(before);
  const withTools = seen.filter((c) => Array.isArray(c.body.tools) && c.body.tools.length > 0).length;
  const without = seen.filter((c) => !c.body.tools || !c.body.tools.length).length;
  k.check('a model that refuses tools is asked again without them', a.job?.status === 'done' && withTools >= 1 && without >= 1 && !(a.job?.final_text || '').includes('HTTP 400'), { status: a.job?.status, error: a.job?.error, text: a.job?.final_text, withTools, without });
  const status = getConnection(tools.conn.id)?.status;
  k.check('the connection remembers that tools do not work', status?.ok === true && status?.tools === false, status);
  const b = await ask(tools.alias.id, 'TOOLS-NEXT another question');
  const next = modelChats('no-tools').filter((c) => textOf(c.body).includes('TOOLS-NEXT'));
  const notice = (b.steps || []).some((s: any) => /cannot search the Library or use tools/.test(s.title || ''));
  k.check('the next chat leaves tools out from the start', b.job?.status === 'done' && next.length >= 1 && next.every((c) => !c.body.tools || !c.body.tools.length), { status: b.job?.status, error: b.job?.error, tools: next.map((c) => !!c.body.tools?.length) });
  k.check('the chat says this model cannot use tools', notice || (a.steps || []).some((s: any) => /cannot search the Library or use tools/.test(s.title || '')), { a: (a.steps || []).map((s: any) => s.title), b: (b.steps || []).map((s: any) => s.title) });

  const sys = connect('no-system', 'No system');
  const test = await k.raw('u_aisha', 'POST', `/api/models/connections/${sys.conn.id}/test`, { model: 'no-system' });
  const sysChats = modelChats('no-system');
  const folded = sysChats.some((c) => !hasSystem(c.body) && textOf(c.body).includes('This is a connection test'));
  k.check('a server that refuses a system message still passes the connection test', test.body?.ok === true && !/HTTP 400/.test(test.body?.error || ''), test.body);
  k.check('the test is sent again with the system text in the first user message', folded, sysChats.map((c) => ({ roles: (c.body.messages || []).map((m: any) => m.role), head: textOf(c.body).slice(0, 180) })));
  k.check('the connection remembers to fold the system message', getConnection(sys.conn.id)?.status?.foldSystem === true, getConnection(sys.conn.id)?.status);
  const chat = await ask(sys.alias.id, 'SYS-ASK say ready');
  const sent = modelChats('no-system').filter((c) => textOf(c.body).includes('SYS-ASK'));
  k.check('a later chat folds the instructions and does not send a system role', chat.job?.status === 'done' && sent.some((c) => !hasSystem(c.body) && textOf(c.body).includes('You are Sullam')), { status: chat.job?.status, error: chat.job?.error, roles: sent.map((c) => (c.body.messages || []).map((m: any) => m.role)) });
}

// ---- the native template can set the kept window (#861) ------------------------------------------------
{
  const cat = await k.raw('u_aisha', 'GET', '/api/models/catalog');
  const ol = (cat.body?.presets || []).find((p: any) => p.id === 'ollama-native');
  k.check('the Ollama native template sends num_ctx', typeof ol?.extra?.bodyTemplate === 'string' && ol.extra.bodyTemplate.includes('num_ctx'), ol?.extra?.bodyTemplate);
}

stand.close();
decoy.close();
for (const s of hangSockets) s.destroy();
k.done('local-models-check');
