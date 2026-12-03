// Window memory over a long session: visits every page of a trial copy N times and, after each round,
// forces a collection and reads the page's heap, element count and listener count.
// The bar: flat once warmed up. The heap rises for the first rounds while code is compiled; over the second half
// of the rounds it grows by under 3%, and elements and listeners do not climb at all after round 2.
// Start the trial copy with its own profile and port, never the installed app:
//   SULLAM_USER_DATA=<empty folder> ./node_modules/.bin/electron . --remote-debugging-port=9333
// Usage: node scripts/trial/measure-window.mjs 9333 [rounds=20]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const [port = '9333', roundsArg = '20'] = process.argv.slice(2);
const ROUNDS = Number(roundsArg);
const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
const page = list.find((t) => t.type === 'page' && !t.url.startsWith('devtools') && !t.url.includes('#/quick'));
if (!page) { console.log('No app page on that port.'); process.exit(2); }
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
let next = 1;
const waiters = new Map();
ws.onmessage = (m) => { const d = JSON.parse(m.data); const w = waiters.get(d.id); if (w) { waiters.delete(d.id); w(d); } };
const call = (method, params = {}) => new Promise((resolve, reject) => {
  const id = next++;
  waiters.set(id, (d) => (d.error ? reject(new Error(`${method}: ${d.error.message}`)) : resolve(d.result)));
  ws.send(JSON.stringify({ id, method, params }));
});
const run = async (expr) => {
  const r = await call('Runtime.evaluate', { expression: `(async () => { ${expr} })()`, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
  return r.result.value;
};

await run(fs.readFileSync(path.join(HERE, 'lib.js'), 'utf8'));
// The pages: every list page, the first detail page of each list, every settings page, and a missing page.
const pages = await run(`
  const first = async (list, sel) => { await __go(list, 700); return document.querySelector(sel)?.getAttribute('href'); };
  await __go('#/');
  const chat = document.querySelector('.side-chat')?.getAttribute('href') || await first('#/', 'a[href^="#/chat/"]');
  await __go('#/settings');
  const settings = [...new Set([...document.querySelectorAll('a[href^="#/settings/"]')].map((a) => a.getAttribute('href')))];
  const details = [await first('#/library', 'a[href^="#/library/doc/"]'), await first('#/routines', 'main a[href^="#/routines/"]'), await first('#/apps', 'main a[href^="#/apps/"]'), await first('#/projects', 'main a[href^="#/projects/"]'), await first('#/meetings', 'main a[href^="#/meetings/"]')];
  return [...new Set(['#/', '#/agent', chat, '#/library', '#/routines', '#/activity', '#/skills', '#/memory', '#/ledger', '#/apps', '#/projects', '#/meetings', ...details, '#/settings', ...settings, '#/nowhere'].filter(Boolean))];
`);
console.log(`Pages per round: ${pages.length}`);

await call('HeapProfiler.enable');
const sample = async () => {
  await run(`await __go('#/', 600);`);
  for (let i = 0; i < 3; i++) await call('HeapProfiler.collectGarbage');
  const heap = await call('Runtime.getHeapUsage');
  const dom = await call('Memory.getDOMCounters');
  return { heap: heap.usedSize, nodes: dom.nodes, listeners: dom.jsEventListeners, docs: dom.documents };
};
const mb = (n) => (n / 1048576).toFixed(1);
const rows = [await sample()];
const line = (label, s, ms) => console.log(`${String(label).padEnd(7)}${mb(s.heap).padStart(9)}${String(s.nodes).padStart(9)}${String(s.listeners).padStart(11)}${String(s.docs).padStart(6)}${ms == null ? '' : String(ms).padStart(8)}`);
console.log(`round  heap MB    nodes  listeners  docs   round ms`);
line('start', rows[0]);
const slow = [];
for (let r = 1; r <= ROUNDS; r++) {
  const t = Date.now();
  // Each page: go there, let it load and settle; time how long until its main content shows.
  const times = await run(`
    const out = {};
    for (const p of ${JSON.stringify(pages)}) {
      const t0 = performance.now();
      location.hash = p;
      for (let i = 0; i < 60 && !document.querySelector('main *'); i++) await new Promise((r) => setTimeout(r, 16));
      out[p] = Math.round(performance.now() - t0);
      await __settle(250);
    }
    return out;
  `);
  for (const [p, ms] of Object.entries(times)) if (ms > 100) slow.push(`${p} ${ms} ms (round ${r})`);
  const s = await sample();
  rows.push(s);
  line(r, s, Date.now() - t);
}
const base = rows[2] || rows[1];
const half = rows[Math.ceil(ROUNDS / 2)];
const last = rows[rows.length - 1];
const growth = (last.heap / half.heap - 1) * 100;
const nodesUp = last.nodes - base.nodes;
const listenersUp = last.listeners - base.listeners;
console.log(`\nHeap after round 2: ${mb(base.heap)} MB; round ${Math.ceil(ROUNDS / 2)}: ${mb(half.heap)} MB; round ${ROUNDS}: ${mb(last.heap)} MB; second-half growth ${growth.toFixed(1)}% (bar: under 3%).`);
console.log(`Elements: ${base.nodes} → ${last.nodes} (${nodesUp >= 0 ? '+' : ''}${nodesUp}); listeners: ${base.listeners} → ${last.listeners} (${listenersUp >= 0 ? '+' : ''}${listenersUp}).`);
console.log(`Page switches over 100 ms until content: ${slow.length}${slow.length ? ` — ${slow.slice(0, 8).join('; ')}` : ''}`);
ws.close();
process.exit(growth < 3 && nodesUp <= 0 && listenersUp <= 0 ? 0 : 1);
