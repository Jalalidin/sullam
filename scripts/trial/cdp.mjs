// Drives a trial copy of the desktop app through its debug port.
//   node scripts/trial/cdp.mjs <port> <js file | .wav file | expression> ...
// The pieces are joined and run in the app's main page; the JSON result is printed.
// Start the trial copy with its own profile and port, never the installed app:
//   SULLAM_USER_DATA=<empty folder> ./node_modules/.bin/electron . --remote-debugging-port=9333
// Long runs (sweep.js) also need --disable-background-timer-throttling --disable-renderer-backgrounding
// --disable-backgrounding-occluded-windows: a window behind others counts as hidden, and Chromium then
// runs chained timers once a minute, so a 20-minute sweep takes many hours.
// Voice tests: scripts/trial/cdp.mjs 9333 scripts/fixtures/dictation-mixed.wav scripts/trial/fake-mic.js scripts/trial/dictation.js
import fs from 'node:fs';
const [port, ...srcs] = process.argv.slice(2);
// A .wav file becomes the sound the page's stand-in microphone plays (fake-mic.js).
const read = (src) => (!fs.existsSync(src) ? src : src.endsWith('.wav') ? `window.__wav = "${fs.readFileSync(src).toString('base64')}";` : fs.readFileSync(src, 'utf8'));
const expr = srcs.map(read).join('\n');
const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
// CDP_QUICK=1 drives the quick-ask view (the quick-ask window, or the main window showing #/quick).
const page = list.find((t) => t.type === 'page' && !t.url.startsWith('devtools') && (process.env.CDP_QUICK ? t.url.includes('#/quick') : !t.url.includes('#/quick')));
if (!page) { console.log(JSON.stringify({ error: 'no page', targets: list.map((t) => t.type + ' ' + t.url.replace(/launch=[^#&]+/, 'launch=***')) })); process.exit(1); }
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
const waiters = new Map();
const call = (id, method, params) => new Promise((resolve) => { waiters.set(id, resolve); ws.send(JSON.stringify({ id, method, params })); });
ws.onmessage = (m) => { const d = JSON.parse(m.data); const w = waiters.get(d.id); if (w) { waiters.delete(d.id); w(d.result || { exceptionDetails: { text: JSON.stringify(d.error) } }); } };
// CDP_METRICS=820x700 lays the page out at that size (what a zoomed-in window does); it ends with this connection.
if (process.env.CDP_METRICS) { const [w, h] = process.env.CDP_METRICS.split('x').map(Number); await call(7, 'Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 0, mobile: false }); }
const out = await new Promise((resolve) => {
  waiters.set(1, resolve);
  ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: `(async () => { ${expr} })()`, awaitPromise: true, returnByValue: true } }));
});
console.log(JSON.stringify(out.exceptionDetails ? { exception: out.exceptionDetails.exception?.description || out.exceptionDetails.text } : out.result.value, null, 1));
ws.close();
