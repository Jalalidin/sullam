// Start-up time of a packed build: from launching the app to a window that shows Sullam's own page
// (the sign-in, setup or home screen), over several runs on one trial profile. The first run creates the
// profile and seeds it; the others are ordinary starts. Never pass the installed app's profile.
// The bar: under 2.5 s for an ordinary start.
// A build that keeps a start-up timeline (logs/startup.log, desktop/logs.mjs) also has its steps printed under
// each run, in milliseconds from the start of the app's process, and their medians at the end.
// Usage: node scripts/trial/measure-startup.mjs "<path to Sullam.app>" <empty trial folder> [runs=5]
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const [appPath, profile, runsArg = '5'] = process.argv.slice(2);
if (!appPath || !profile) { console.log('Usage: measure-startup.mjs <Sullam.app> <trial folder> [runs]'); process.exit(2); }
const exe = path.join(appPath, 'Contents', 'MacOS', path.basename(appPath, '.app'));
const PORT = 9334;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function pageReady() {
  try {
    const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
    const page = list.find((t) => t.type === 'page' && t.url.startsWith('http://127.0.0.1:') && !t.url.includes('#/quick'));
    if (!page) return false;
    const ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
    const v = await new Promise((resolve) => {
      ws.onmessage = (m) => resolve(JSON.parse(m.data).result?.result?.value);
      ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: `!!document.querySelector('.app, .signin-card')`, returnByValue: true } }));
    });
    ws.close();
    return v === true;
  } catch {
    return false;
  }
}

fs.mkdirSync(profile, { recursive: true });
// A new profile first asks where Sullam runs; the measurement is of "on this computer", so that choice is made here.
const desk = path.join(profile, 'desktop.json');
if (!fs.existsSync(desk)) fs.writeFileSync(desk, JSON.stringify({ mode: 'local' }));
const STEPS = ['main', 'ready', 'window', 'welcome', 'path', 'secret', 'fork', 'listening', 'page', 'content'];
const startupLog = path.join(profile, 'logs', 'startup.log');
const launches = () => {
  try {
    return fs.readFileSync(startupLog, 'utf8').trim().split('\n').filter(Boolean);
  } catch {
    return [];
  }
};
const stepsOf = (l) => STEPS.filter((k) => Number.isFinite(l.ms?.[k])).map((k) => `${k} ${l.ms[k]}`).join(' · ');
const detailOf = (l) =>
  [l.shell && `login shell ${l.shell.status} in ${l.shell.ms} ms`, l.listened && `listening heard by ${l.listened}`, l.server && `server ${Object.entries(l.server).map(([k, v]) => `${k} ${v}`).join(', ')}`]
    .filter(Boolean)
    .join('; ');
const times = [];
const lines = [];
for (let i = 1; i <= Number(runsArg); i++) {
  const before = launches().length;
  const t0 = performance.now();
  const child = spawn(exe, [`--remote-debugging-port=${PORT}`], { env: { ...process.env, SULLAM_USER_DATA: profile }, stdio: 'ignore' });
  let ms = null;
  while (performance.now() - t0 < 60_000) {
    if (await pageReady()) { ms = Math.round(performance.now() - t0); break; }
    await sleep(25);
  }
  times.push(ms);
  console.log(`run ${i}: ${ms == null ? 'no window within 60 s' : `${ms} ms`}${i === 1 ? ' (first start: creates the profile)' : ''}`);
  // The app writes its line when the page shows Sullam; give it a moment before it is stopped.
  let line = null;
  for (let w = 0; ms != null && w < 60 && !line; w++) {
    const all = launches();
    if (all.length > before) line = JSON.parse(all[all.length - 1]);
    else await sleep(25);
  }
  if (line) {
    console.log(`        ${stepsOf(line)}`);
    if (detailOf(line)) console.log(`        ${detailOf(line)}`);
    if (i > 1) lines.push(line);
  }
  child.kill('SIGTERM');
  await new Promise((r) => child.once('exit', r));
  await sleep(1500);
}
const warm = times.slice(1).filter((x) => x != null).sort((a, b) => a - b);
const median = warm.length ? warm[Math.floor(warm.length / 2)] : null;
console.log(`\nOrdinary start, median of ${warm.length}: ${median} ms (bar: under 2,500 ms).`);
if (lines.length) {
  const mid = (xs) => xs.sort((a, b) => a - b)[Math.floor(xs.length / 2)];
  const steps = STEPS.map((k) => [k, lines.map((l) => l.ms?.[k]).filter(Number.isFinite)]).filter(([, xs]) => xs.length);
  console.log(`Steps, median of ${lines.length} (ms from the process start): ${steps.map(([k, xs]) => `${k} ${mid(xs)}`).join(' · ')}`);
}
process.exit(median != null && median < 2500 ? 0 : 1);
