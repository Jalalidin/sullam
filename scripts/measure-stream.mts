// How the conversation page copes with long work: serves Sullam with a scripted model whose tagged
// question runs a job of many model turns (one look-up each) and then writes a long answer (headings,
// lists, code, tables, maths) in small pieces. Opened in a browser, it gives the numbers to compare
// before and after a change:
//   - paints of the answer being written, and the time each took (build, morph, table fit), from
//     web/ui/markdown.tsx when the page sets window.__sullamMdPerf (the snippet below does);
//   - long animation frames while the answer was written;
//   - requests for the sidebar's lists, and every other request, counted here on the server;
//   - live events on the person's own topic, by type.
// Usage (no provider keys: the scripted model is the only one used):
//   npx vite build [--outDir <dir>]
//   env -u GEMINI_API_KEY -u ANTHROPIC_API_KEY -u ANTHROPIC_BASE_URL -u TAVILY_API_KEY \
//     PORT=4392 node --import tsx scripts/measure-stream.mts [--web <built web dir>] [--turns 20] [--chars 16000]
// Then either let a window drive it at a fixed 60 frames a second (a browser tab no one looks at is
// slowed down, which skews the frame numbers):
//   node_modules/.bin/electron scripts/measure-stream-page.mjs http://127.0.0.1:4392
// or open http://127.0.0.1:4392, sign in as Noura and run, in the page's console, the snippet the
// script prints. Either way it starts the job, waits for it to end and returns the numbers.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';

const arg = (name: string, fallback: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
};
process.env.SULLAM_DATA_DIR ??= fs.mkdtempSync(path.join(os.tmpdir(), 'sullam-measure-stream-'));
process.env.SULLAM_PACK_DIR ??= 'packs/demo-municipal';
process.env.SULLAM_AUTH_MODE ??= 'demo';
process.env.SULLAM_MAX_JOBS_PER_PERSON = '0';
// Room for the measured job's turns, so it ends as ordinary work and not at the turn limit.
process.env.SULLAM_MAX_TURNS ??= '40';
const TURNS = Math.max(1, Number(arg('turns', '20')));
const CHARS = Math.max(1000, Number(arg('chars', '16000')));
const WEB = path.resolve(arg('web', 'dist/web'));
const PORT = Number(process.env.PORT || 4392);

const { boot } = await import('../server/boot.ts');
const app = await boot({ quiet: true });
const { getAdapter, registerAdapter } = await import('../server/providers/store.ts');
const { registerTool } = await import('../server/agent/tools.ts');
const { subscribe } = await import('../server/events.ts');
const { CHECK_HEAD, SUMMARY_HEAD, COMPACT_HEAD } = await import('../server/agent/prompts.ts');

registerTool({
  name: 'measure_look',
  title: { en: 'Look something up', ar: 'بحث' },
  description: 'Looks something up (measurement).',
  parameters: { type: 'object', properties: { n: { type: 'number' } } },
  risk: 'read',
  source: 'core',
  handler: async (a) => ({ content: `result ${a?.n}` }),
});

// ---- the long answer ---------------------------------------------------------------------------------
function longAnswer(size: number) {
  const parts: string[] = [];
  const table = (k: number) =>
    ['| Item | Owner | Due | Amount |', '|---|---|---|---|', ...Array.from({ length: 8 }, (_, r) => `| Permit ${k}-${r + 1} | Team ${(r % 3) + 1} | 2026-12-${String(r + 10).padStart(2, '0')} | ${(r + 1) * 125} AED |`)].join('\n');
  const code = (k: number) =>
    k % 2
      ? ['```python', 'def fee(area: float, rate: float = 12.5) -> float:', '    """The fee for a permit, by floor area."""', ...Array.from({ length: 14 }, (_, i) => `    step_${i} = area * rate + ${i}  # part ${i}`), '    return round(area * rate, 2)', '```'].join('\n')
      : ['```ts', `export function total${k}(rows: { amount: number }[]) {`, '  let sum = 0;', ...Array.from({ length: 16 }, (_, i) => `  if (rows[${i}]) sum += rows[${i}].amount * ${i + 1}; // row ${i}`), '  return sum;', '}', '```'].join('\n');
  for (let k = 1; parts.join('\n\n').length < size; k++) {
    parts.push(`## Part ${k}: what the rule says`);
    parts.push(`The licensing rule for part ${k} sets a fee by floor area [1]. An application is checked within five working days, and the owner is told by message [2]. Where the area is over $A = 250\\,m^2$ the higher rate applies, so the fee is $f = A \\times r$.`);
    parts.push(['- The form, signed by the owner', '- A site plan at 1:100', `- Proof of payment for part ${k}`, '- The trade licence, still valid'].join('\n'));
    parts.push(code(k));
    parts.push(`The table below lists what is due in part ${k}.`);
    parts.push(table(k));
    parts.push('$$\\sum_{i=1}^{n} f_i = \\int_0^{A} r(x)\\,dx$$');
    parts.push(['1. Check the documents', '2. Measure the site', '3. Issue the permit'].join('\n'));
  }
  return parts.join('\n\n');
}
const ANSWER = longAnswer(CHARS);

// ---- the scripted model ------------------------------------------------------------------------------
const real = getAdapter('demo')!;
const txt = (m: any) => (typeof m?.content === 'string' ? m.content : Array.isArray(m?.content) ? m.content.map((p: any) => p.text || '').join('') : '');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let callNo = 0;
registerAdapter({
  ...real,
  async *chat(conn, req) {
    let at = -1;
    for (let i = req.messages.length - 1; i >= 0; i--)
      if (req.messages[i].role === 'user' && /\[measure\]/.test(txt(req.messages[i]))) {
        at = i;
        break;
      }
    const sys = req.messages[0]?.role === 'system' ? txt(req.messages[0]) : '';
    // Only the work itself (it is offered tools); checks, summaries and anything else go to the offline model.
    if (at < 0 || !req.tools?.length || [CHECK_HEAD, SUMMARY_HEAD, COMPACT_HEAD].some((h) => sys.startsWith(h))) return yield* real.chat(conn, req);
    const turn = req.messages.slice(at + 1).filter((m: any) => m.role === 'assistant').length;
    await sleep(250);
    if (turn < TURNS - 1) {
      yield { type: 'tool_call', call: { id: `m${++callNo}`, name: 'measure_look', arguments: { n: turn } } };
      yield { type: 'usage', inputTokens: 1000 + turn, outputTokens: 20 };
      yield { type: 'done', stopReason: 'tool_calls' };
      return;
    }
    // Pieces of 2 to 9 characters, about one every 10 ms, the way a fast model sends them.
    for (let i = 0, k = 0; i < ANSWER.length; k++) {
      if (req.signal?.aborted) return yield { type: 'error', message: 'Stopped' };
      const n = 2 + ((k * 7) % 8);
      yield { type: 'text', delta: ANSWER.slice(i, i + n) };
      i += n;
      await sleep(10);
    }
    yield { type: 'usage', inputTokens: 2000, outputTokens: Math.round(ANSWER.length / 4) };
    yield { type: 'done', stopReason: 'stop' };
  },
});

// ---- counting ----------------------------------------------------------------------------------------
let requests: Record<string, number> = {};
let events: Record<string, number> = {};
subscribe(['*'], (ev) => {
  if (ev.topic.startsWith('user:')) events[ev.type] = (events[ev.type] || 0) + 1;
});
const keyOf = (u: URL) => {
  const p = u.pathname.replace(/\/(th|job|msg|j|t)_[\w-]+/g, '/:id');
  if (p === '/api/threads') return `${p}?${u.searchParams.get('kind') === 'task' ? 'kind=task' : u.searchParams.has('archived') ? 'archived' : `limit=${u.searchParams.get('limit')}`}`;
  return p;
};

if (fs.existsSync(WEB)) {
  app.use('/*', serveStatic({ root: path.relative(process.cwd(), WEB) }));
  const indexHtml = fs.readFileSync(path.join(WEB, 'index.html'), 'utf8');
  app.get('*', (c) => c.html(indexHtml));
} else console.log(`No built web app at ${WEB}: build it first (npx vite build).`);

serve(
  {
    port: PORT,
    hostname: '127.0.0.1',
    fetch: (req: Request, env: any) => {
      const u = new URL(req.url);
      if (u.pathname === '/__measure/snippet') return new Response(SNIPPET, { headers: { 'content-type': 'text/plain' } });
      if (u.pathname === '/__measure') {
        if (req.method === 'POST') {
          requests = {};
          events = {};
        }
        return new Response(JSON.stringify({ requests, events, answerChars: ANSWER.length, turns: TURNS }), { headers: { 'content-type': 'application/json' } });
      }
      if (u.pathname.startsWith('/api/') && req.method === 'GET') requests[keyOf(u)] = (requests[keyOf(u)] || 0) + 1;
      return app.fetch(req, env);
    },
  },
  () => {
    console.log(`[measure-stream] http://127.0.0.1:${PORT} · web ${WEB} · ${TURNS} turns · answer ${ANSWER.length} characters · data ${process.env.SULLAM_DATA_DIR}`);
    console.log(`[measure-stream] page snippet:\n${SNIPPET}`);
  },
);

// Run in the page (signed in, on Home or a chat, with the sidebar showing). Starts the job, opens its
// conversation, waits for the answer and returns the numbers.
const SNIPPET = `(async () => {
  const perf = (window.__sullamMdPerf = { n: 0, ms: 0, max: 0 });
  const long = { n: 0, ms: 0, blocking: 0 };
  const po = new PerformanceObserver((l) => { for (const e of l.getEntries()) { long.n++; long.ms += e.duration; long.blocking += e.blockingDuration || 0; } });
  try { po.observe({ type: 'long-animation-frame' }); } catch {}
  let frames = 0, worst = 0, last = performance.now(), on = true;
  const tick = (t) => { frames++; worst = Math.max(worst, t - last); last = t; if (on) requestAnimationFrame(tick); };
  requestAnimationFrame(tick);
  await fetch('/__measure', { method: 'POST' });
  const r = await fetch('/api/chat', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ prompt: '[measure] Walk me through the permit rules in full.' }) }).then((x) => x.json());
  location.hash = '#/chat/' + r.threadId;
  const t0 = performance.now();
  for (;;) {
    await new Promise((ok) => setTimeout(ok, 500));
    const j = await fetch('/api/jobs/' + r.jobId).then((x) => x.json());
    if (['done', 'failed', 'stopped'].includes(j.job.status)) break;
  }
  await new Promise((ok) => setTimeout(ok, 1500));
  on = false; po.disconnect();
  const server = await fetch('/__measure').then((x) => x.json());
  const shown = document.querySelectorAll('.chat-answer .md');
  const text = shown[shown.length - 1]?.textContent || '';
  return { seconds: Math.round((performance.now() - t0) / 100) / 10, paints: perf.n, markdownMs: Math.round(perf.ms), perPaintMs: +(perf.ms / Math.max(1, perf.n)).toFixed(2), worstPaintMs: +perf.max.toFixed(1), longFrames: long.n, longFrameMs: Math.round(long.ms), blockingMs: Math.round(long.blocking), frames, worstFrameGapMs: Math.round(worst), sidebarFetches: (server.requests['/api/threads?limit=80'] || 0) + (server.requests['/api/threads?kind=task'] || 0), requests: server.requests, userEvents: server.events, answerChars: server.answerChars, shownChars: text.length };
})()`;
