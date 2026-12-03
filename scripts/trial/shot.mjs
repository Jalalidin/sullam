// Saves a picture of the trial copy's main page.
//   node scripts/trial/shot.mjs <port> <out.png> [WIDTHxHEIGHT]
import fs from 'node:fs';
const [port, out, size] = process.argv.slice(2);
const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
const page = list.find((t) => t.type === 'page' && !t.url.startsWith('devtools') && !t.url.includes('#/quick'));
if (!page) { console.log('no page'); process.exit(1); }
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
let n = 0;
const waiters = new Map();
const call = (method, params = {}) => new Promise((resolve) => { const id = ++n; waiters.set(id, resolve); ws.send(JSON.stringify({ id, method, params })); });
ws.onmessage = (m) => { const d = JSON.parse(m.data); const w = waiters.get(d.id); if (w) { waiters.delete(d.id); w(d.result || {}); } };
if (size) { const [w, h] = size.split('x').map(Number); await call('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false }); await new Promise((r) => setTimeout(r, 400)); }
const shot = await call('Page.captureScreenshot', { format: 'png' });
fs.writeFileSync(out, Buffer.from(shot.data || '', 'base64'));
console.log(out, (shot.data || '').length);
ws.close();
