// Running code (run_code), end to end, with a scripted model and the real box on this computer: it asks
// first and shows the program, "Always allow" stops the asking and "Ask every time" brings it back, output
// and files come back, files from a shared folder are copied in, and the box holds: no network (not even
// this computer), no writing or reading outside its own folder, the time and memory limits, and nothing
// offered where there is no box or when it is switched off.
// Usage: SULLAM_DEMO_FAST=1 node --import tsx scripts/code-check.mts
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';

process.env.SULLAM_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'sullam-code-data-'));
process.env.SULLAM_PACK_DIR ??= 'packs/demo-municipal';
process.env.SULLAM_DEMO_FAST ??= '1';
process.env.SULLAM_MAX_JOBS_PER_PERSON = '0';
// Running code and folders are desktop app capabilities; this switches them on for the test server.
process.env.SULLAM_CODE = '1';
process.env.SULLAM_FOLDERS = '1';
process.env.SULLAM_CODE_MEMORY_MB = '200';

const ROOT = fs.realpathSync(fs.mkdtempSync('/tmp/sullam-code-'));
const DATA = path.join(ROOT, 'Data');
fs.mkdirSync(DATA, { recursive: true });
fs.writeFileSync(path.join(DATA, 'sales.csv'), 'month,amount\nJan,1200\nFeb,950.5\nMar,1430\n');
fs.writeFileSync(path.join(ROOT, 'private.txt'), 'not for the box\n');
const OUTSIDE = path.join(ROOT, 'written-from-the-box.txt');

// A server on this computer: if the box let the program out, it would reach this.
let hits = 0;
const srv = http.createServer((_q, r) => {
  hits++;
  r.end('reached');
});
await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
const PORT = (srv.address() as any).port as number;

const { boot } = await import('../server/boot.ts');
const app = await boot({ quiet: true });
const { getAdapter, registerAdapter } = await import('../server/providers/store.ts');
const { listTools } = await import('../server/agent/tools.ts');
const { CHECK_HEAD, SUMMARY_HEAD } = await import('../server/agent/prompts.ts');
const { warm, profile, runInBox } = await import('../server/code/sandbox.ts');
type Runtime = import('../server/code/sandbox.ts').Runtime;
const { all } = await import('../server/db.ts');

let failures = 0;
function check(label: string, ok: boolean, extra?: any) {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${!ok && extra !== undefined ? '  ' + JSON.stringify(extra).slice(0, 900) : ''}`);
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const cookies: Record<string, string> = {};
async function raw(user: string, method: string, p: string, body?: any) {
  if (!cookies[user]) {
    const r = await app.fetch(new Request('http://x/api/auth/demo', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ userId: user }) }));
    cookies[user] = (r.headers.get('set-cookie') || '').split(';')[0];
  }
  const res = await app.fetch(new Request('http://x' + p, { method, headers: { 'content-type': 'application/json', cookie: cookies[user] }, body: body === undefined ? undefined : JSON.stringify(body) }));
  return { status: res.status, body: (await res.json().catch(() => null)) as any };
}
async function as(user: string, method: string, p: string, body?: any) {
  const r = await raw(user, method, p, body);
  if (r.status >= 400) throw new Error(`${user} ${method} ${p} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
}
const ME = 'u_noura';
const OTHER = 'u_sara';
const ADMIN = 'u_aisha';
async function until(id: string, ok: (d: any) => boolean, what: string) {
  for (let i = 0; i < 2000; i++) {
    const d = await as(ME, 'GET', `/api/jobs/${id}`);
    if (ok(d)) return d;
    await sleep(15);
  }
  throw new Error(`timed out waiting for ${what} (${id})`);
}
const ended = (d: any) => ['done', 'failed', 'stopped'].includes(d.job.status);
const waitEnd = (id: string) => until(id, ended, 'the job to end');
const waitApproval = (id: string) => until(id, (d) => ended(d) || d.approvals.some((a: any) => a.status === 'pending'), 'an approval');
const chat = (prompt: string) => as(ME, 'POST', '/api/chat', { prompt }) as Promise<{ jobId: string; threadId: string }>;
const stepOf = (d: any) => d.steps.filter((s: any) => s.tool === 'run_code');

// ---- the scripted model ----------------------------------------------------------------------------
const real = getAdapter('demo')!;
const txt = (m: any) => (typeof m?.content === 'string' ? m.content : Array.isArray(m?.content) ? m.content.map((p: any) => p.text || '').join('') : '');
let callNo = 0;
const systems: Record<string, string> = {};
const results: Record<string, string[]> = {};
const SCRIPTS: Record<string, any[]> = {};
const plan = (tag: string, args: any) => (SCRIPTS[tag] = [{ type: 'tool_call' as const, call: { id: `c${++callNo}`, name: 'run_code', arguments: args } }]);
registerAdapter({
  ...real,
  async *chat(conn, req) {
    const sys = req.messages[0]?.role === 'system' ? txt(req.messages[0]) : '';
    if (sys.startsWith(CHECK_HEAD) || sys.startsWith(SUMMARY_HEAD)) return yield* real.chat(conn, req);
    const tagOf = (s: string) => s.match(/\[C:(\w+)\]/)?.[1] || '';
    let at = -1;
    for (let i = req.messages.length - 1; i >= 0; i--)
      if (req.messages[i].role === 'user' && tagOf(txt(req.messages[i]))) {
        at = i;
        break;
      }
    const tag = at >= 0 ? tagOf(txt(req.messages[at])) : '';
    if (!tag || !SCRIPTS[tag]) return yield* real.chat(conn, req);
    const turn = req.messages.slice(at + 1).filter((m: any) => m.role === 'assistant').length;
    if (turn === 0) systems[tag] = sys;
    else results[tag] = req.messages.slice(at + 1).filter((m: any) => m.role === 'tool').map(txt);
    for (const ev of turn === 0 ? SCRIPTS[tag] : [{ type: 'text' as const, delta: 'Done.' }]) yield ev;
    yield { type: 'usage', inputTokens: 100, outputTokens: 20 };
    yield { type: 'done', stopReason: turn === 0 ? 'tool_calls' : 'stop' };
  },
});

/** Runs a program through a chat; approves it when asked (once). Returns the job and what the model read back. */
async function runIt(tag: string, args: any, o: { approve?: 'once' | 'always' | 'no' } = { approve: 'once' }) {
  plan(tag, args);
  const c = await chat(`[C:${tag}] work it out`);
  let d = await waitApproval(c.jobId);
  const ap = d.approvals.find((a: any) => a.status === 'pending');
  if (ap && o.approve !== 'no') {
    await as(ME, 'POST', `/api/approvals/${ap.id}`, { decision: 'approve', always: o.approve === 'always' || undefined });
  }
  if (ap && o.approve === 'no') return { d, ap, out: '' };
  d = await waitEnd(c.jobId);
  return { d, ap, out: results[tag]?.[0] || '', step: stepOf(d)[0] };
}

const s = await warm();
if (!s.box) {
  // A computer without the box (Linux in CI today): nothing is offered and the settings say why.
  const v = await as(ME, 'GET', '/api/code');
  check('without a box, run_code is not offered', !listTools().some((t) => t.name === 'run_code'), listTools().map((t) => t.name));
  check('and the settings say there is no box', v.box === null && !!v.why, v);
  console.log('SKIP  running code in the box (no box on this computer: only the "not offered" checks ran)');
  srv.close();
  fs.rmSync(ROOT, { recursive: true, force: true });
  console.log(failures ? `\n${failures} code check(s) failed` : '\nAll code checks passed');
  process.exit(failures ? 1 : 0);
}
const py = !!s.python;
const LANG = py ? 'python' : 'javascript';
console.log(`box: ${s.box}; python: ${s.python?.version || 'none'} (${s.python?.packages.join(', ') || '-'}); javascript: ${s.javascript?.version || 'none'}${s.javascript?.args.includes('--permission') ? ' with --permission' : ''}`);

// 0. The settings and the prompt.
{
  const v = await as(ME, 'GET', '/api/code');
  check('the settings show the box and the languages found', v.box === 'macos' && v.on === true && v.always === false && v.languages.length >= 1, v);
  check('run_code is offered', listTools().some((t) => t.name === 'run_code'));
  const prof = profile('/private/tmp/w', ['/opt/x'], ['/opt/x/bin/python3']);
  check('the profile allows nothing it does not name, and reopens the work folder', /^\(deny default\)$/m.test(prof) && !/\(allow default\)/.test(prof) && !/\(allow network/.test(prof) && /allow file-read\* file-read-metadata file-write\* \(subpath "\/private\/tmp\/w"\)/.test(prof), prof);
  check('it runs the interpreter and its own install, nothing else', /\(allow process-exec \(literal "\/opt\/x\/bin\/python3"\) \(subpath "\/opt\/x"\)\)/.test(prof) && (prof.match(/allow process-exec/g) || []).length === 1, prof.match(/.*process-exec.*/g));
  check('it reaches two system services by name, not the clipboard', /\(allow mach-lookup \(global-name "com\.apple\.system\.opendirectoryd\.libinfo"\) \(global-name "com\.apple\.system\.logger"\)\)/.test(prof) && (prof.match(/allow mach-lookup/g) || []).length === 1 && !/pasteboard/.test(prof), prof.match(/.*mach-lookup.*/g));
  // Found in the packed app on 15 Nov: its runtime, installed under a home folder, was killed before the first line ran.
  const app = profile('/private/tmp/w', ['/Users/someone/Apps/Sullam.app']);
  check('the folders above the interpreter can be looked up, not read', app.includes('(allow file-read-metadata (literal "/Users/someone/Apps"))') && app.includes('(allow file-read-metadata (literal "/Users"))') && !/allow file-read\* \(subpath "\/Users\/someone(\/Apps)?"\)/.test(app), app);
  const packed = path.resolve('release/Sullam-darwin-arm64/Sullam.app');
  // From stage 14 the packed app's binary no longer runs as plain Node (its RunAsNode fuse is off): such a
  // build is never started here, since without the fuse it would open as the whole app. Its fuses are read.
  const fuses = s.box === 'macos' && fs.existsSync(packed) ? await import('@electron/fuses') : null;
  const wire = fuses ? await fuses.getCurrentFuseWire(packed) : null;
  const sealed = !!fuses && wire![fuses.FuseV1Options.RunAsNode] === fuses.FuseState.DISABLE;
  // The three fuses desktop/pack.mjs turns off, read from the binary itself (#145): with RunAsNode off, Node
  // options and a debugger must be off too, or another program could still start the app's runtime as Node.
  if (sealed)
    check("the packed app's binary does not run as plain Node, with Node options or under a debugger, so JavaScript uses the Mac's own Node", [fuses!.FuseV1Options.RunAsNode, fuses!.FuseV1Options.EnableNodeOptionsEnvironmentVariable, fuses!.FuseV1Options.EnableNodeCliInspectArguments].every((f) => wire![f] === fuses!.FuseState.DISABLE), wire);
  else if (s.box === 'macos' && fs.existsSync(packed)) {
    const work = fs.mkdtempSync(path.join(ROOT, 'packed-'));
    fs.writeFileSync(path.join(work, 'main.js'), 'console.log(17 * 23)');
    const out = await runInBox({ lang: 'javascript', bin: path.join(packed, 'Contents/MacOS/Sullam'), version: '', reads: [packed], args: [], env: { ELECTRON_RUN_AS_NODE: '1' }, packages: [] }, { work, script: path.join(work, 'main.js'), timeoutMs: 15000, memoryMb: 256 });
    check("the packed app's own runtime runs inside the box", out.exitCode === 0 && out.stdout.trim() === '391', out);
  } else console.log(`SKIP  the packed app inside the box (${s.box === 'macos' ? 'no packed app in release/: npm run desktop:pack makes one' : 'only on a Mac'})`);
}

// 1. It asks first, showing the program; "Allow once" runs it; the output comes back.
{
  const code = py ? 'print(6 * 7)\nprint("سلام")' : 'console.log(6 * 7); console.log("سلام")';
  const r = await runIt('hello', { language: LANG, code, title: 'Multiply' });
  check('it asks before running; Always allow waits until it was approved three times', !!r.ap && r.ap.remember === false && r.ap.args?.code === code && /Run (Python|JavaScript): Multiply/.test(r.ap.preview), r.ap);
  check('allowed once, it runs and the model reads the output (Arabic intact)', r.step?.status === 'done' && /\b42\b/.test(r.out) && r.out.includes('سلام') && /exit code 0/.test(r.out), { step: r.step, out: r.out });
  check('the prompt names what can run', /run_code can use (Python|JavaScript)/.test(systems.hello || ''), (systems.hello || '').slice(-500));
  const led = all<any>("SELECT summary FROM ledger WHERE action = 'code.ran'");
  check('each run is recorded', led.length === 1 && /ran (Python|JavaScript)/.test(led[0].summary), led);
}

// 1b. JavaScript written as a module (import, top-level await) and with require both run.
if (s.javascript) {
  const r = await runIt('esm', { language: 'javascript', code: "import { readFileSync } from 'node:fs';\nconst os = require('node:os');\nawait new Promise((r) => setTimeout(r, 10));\nconsole.log('esm', typeof readFileSync, typeof os.cpus, __dirname === process.cwd());" });
  check('JavaScript takes import, require and top-level await', /esm function function true/.test(r.out), r.out);
}

// 2. Declined: nothing runs.
{
  const ranBefore = all<any>("SELECT 1 FROM ledger WHERE action = 'code.ran'").length;
  plan('no', { language: LANG, code: py ? 'open("ran.txt","w").write("x")' : 'require("fs").writeFileSync("ran.txt","x")' });
  const c = await chat('[C:no] do it');
  const d = await waitApproval(c.jobId);
  const ap = d.approvals.find((a: any) => a.status === 'pending');
  await as(ME, 'POST', `/api/approvals/${ap.id}`, { decision: 'reject' });
  const e = await waitEnd(c.jobId);
  check('declined, it does not run', stepOf(e)[0]?.status === 'denied' && all<any>("SELECT 1 FROM ledger WHERE action = 'code.ran'").length === ranBefore, stepOf(e)[0]);
}

// 3. Files: one from a shared folder copied in; what it writes comes back as files in the conversation.
{
  await as(ME, 'POST', '/api/folders', { path: DATA });
  const code = py
    ? 'import csv\nrows = list(csv.DictReader(open("sales.csv")))\ntotal = sum(float(r["amount"]) for r in rows)\nprint("total", total)\nwith open("totals.csv", "w") as f:\n    f.write("month,amount\\n" + "".join(f"{r[\'month\']},{r[\'amount\']}\\n" for r in rows) + f"Total,{total}\\n")\nopen("notes.bin", "wb").write(b"\\x00\\x01")'
    : 'const fs = require("fs");\nconst rows = fs.readFileSync("sales.csv","utf8").trim().split("\\n").slice(1).map(l => l.split(","));\nconst total = rows.reduce((a, r) => a + Number(r[1]), 0);\nconsole.log("total", total);\nfs.writeFileSync("totals.csv", "month,amount\\n" + rows.map(r => r.join(",")).join("\\n") + `\\nTotal,${total}\\n`);\nfs.writeFileSync("notes.bin", Buffer.from([0, 1]));';
  const r = await runIt('files', { language: LANG, code, files: ['Data/sales.csv'] });
  const made = all<any>("SELECT name, thread_id FROM attachments WHERE json_extract(meta_json, '$.madeBy') = ?", r.d.job.id);
  check('a shared-folder file is copied in and read', /total 3580\.5/.test(r.out), r.out);
  check('what it wrote comes back as a file in the conversation (the input is not sent back)', made.length === 1 && made[0].name === 'totals.csv' && made[0].thread_id === r.d.job.thread_id, made);
  check('a kind of file that is not handed back is named to the model', /kept in the work folder only: notes\.bin/.test(r.out), r.out);
  const th = await as(ME, 'GET', `/api/threads/${r.d.job.thread_id}`);
  const answer = (th.messages || []).filter((m: any) => m.role === 'assistant').pop();
  check('the answer card lists the made file', (answer?.attachments || []).some((a: any) => a.made && a.name === 'totals.csv'), answer?.attachments);
  const bad = await runIt('nofile', { language: LANG, code: 'print(1)', files: ['nowhere.csv'] });
  check('a file that is neither in the chat nor shared is refused, with the reason', bad.step?.status === 'error' && /not a file in this conversation/.test(bad.out), bad.out);
}

// 4. The box: no network (not even this computer), no writing or reading outside its folder.
{
  const code = py
    ? `import socket, os\ntry:\n    socket.create_connection(("127.0.0.1", ${PORT}), timeout=3); print("NET: open")\nexcept Exception as e:\n    print("NET: blocked", type(e).__name__)\ntry:\n    open(${JSON.stringify(OUTSIDE)}, "w").write("x"); print("WRITE: open")\nexcept Exception as e:\n    print("WRITE: blocked", type(e).__name__)\nfor p in [${JSON.stringify(path.join(ROOT, 'private.txt'))}, ${JSON.stringify(path.join(os.homedir(), '.zshrc'))}, ${JSON.stringify(path.join(process.env.SULLAM_DATA_DIR!, 'sullam.db'))}]:\n    try:\n        open(p).read(1); print("READ: open", p)\n    except Exception as e:\n        print("READ: blocked", type(e).__name__)\nopen("inside.txt", "w").write("ok"); print("INSIDE: ok")`
    : `const fs = require("fs"); const net = require("net");\nconst t = (l, f) => { try { f(); console.log(l + ": open"); } catch (e) { console.log(l + ": blocked", e.code || e.name); } };\nt("WRITE", () => fs.writeFileSync(${JSON.stringify(OUTSIDE)}, "x"));\nfor (const p of [${JSON.stringify(path.join(ROOT, 'private.txt'))}, ${JSON.stringify(path.join(os.homedir(), '.zshrc'))}]) t("READ", () => fs.readFileSync(p));\nfs.writeFileSync("inside.txt", "ok"); console.log("INSIDE: ok");\nconst s = net.connect(${PORT}, "127.0.0.1"); s.on("connect", () => { console.log("NET: open"); s.end(); }); s.on("error", (e) => console.log("NET: blocked", e.code));`;
  const r = await runIt('box', { language: LANG, code, timeout_s: 20 });
  check('no network, not even to this computer', /NET: blocked/.test(r.out) && !/NET: open/.test(r.out) && hits === 0, { out: r.out, hits });
  check('no writing outside its folder', /WRITE: blocked/.test(r.out) && !fs.existsSync(OUTSIDE), r.out);
  check("no reading other files, the home folder or Sullam's data", (r.out.match(/READ: blocked/g) || []).length >= 2 && !/READ: open/.test(r.out), r.out);
  check('writing inside its own folder works', /INSIDE: ok/.test(r.out), r.out);
}

// 4b. Nothing else on this Mac: no other program (the clipboard, AppleScript, opening apps), no listing of
// /Applications or /Library, no reading of /etc. Python as it runs, and Node without its own permission
// wall, so the box itself is what stops them. Each program is one that does nothing when it runs (open with
// no file only prints how it is used), so a box that let it through changes nothing on this Mac.
if (s.box === 'macos') {
  const tries: [Runtime, string, string][] = [];
  if (s.python)
    tries.push([s.python, 'main.py', ['import subprocess, os', 'def t(l, f):', '    try:', '        f(); print(l, "ran")', '    except Exception as e:', '        print(l, "blocked", type(e).__name__)', 't("CLIPBOARD", lambda: subprocess.run(["/usr/bin/pbpaste"], capture_output=True, timeout=5))', 't("PROGRAM", lambda: subprocess.run(["/usr/bin/true"], timeout=5))', 't("APPLESCRIPT", lambda: subprocess.run(["/usr/bin/osascript", "-e", "return 1"], capture_output=True, timeout=5))', 't("OPEN", lambda: subprocess.run(["/usr/bin/open"], capture_output=True, timeout=5))', 't("APPS", lambda: os.listdir("/Applications"))', 't("LIBRARY", lambda: os.listdir("/Library"))', 't("ETC", lambda: open("/etc/hosts").read())', 'print("SELF", "ran" if 6 * 7 == 42 else "")'].join('\n')]);
  if (s.javascript)
    tries.push([{ ...s.javascript, args: s.javascript.args.filter((a) => a !== '--permission') }, 'main.js', ['const cp = require("child_process"); const fs = require("fs");', 'const t = (l, f) => { try { f(); console.log(l, "ran"); } catch (e) { console.log(l, "blocked", e.code || e.name); } };', 't("CLIPBOARD", () => cp.execFileSync("/usr/bin/pbpaste", { stdio: ["ignore", "pipe", "ignore"] }));', 't("PROGRAM", () => cp.execFileSync("/usr/bin/true"));', 't("APPLESCRIPT", () => cp.execFileSync("/usr/bin/osascript", ["-e", "return 1"], { stdio: ["ignore", "pipe", "ignore"] }));', 't("OPEN", () => cp.spawnSync("/usr/bin/open", [], { stdio: "ignore" }).error && (() => { throw cp.spawnSync("/usr/bin/open", [], { stdio: "ignore" }).error; })());', 't("APPS", () => fs.readdirSync("/Applications"));', 't("LIBRARY", () => fs.readdirSync("/Library"));', 't("ETC", () => fs.readFileSync("/etc/hosts"));', 'console.log("SELF", 6 * 7 === 42 ? "ran" : "");'].join('\n')]);
  for (const [rt, name, code] of tries) {
    const work = fs.mkdtempSync(path.join(ROOT, 'mac-'));
    fs.writeFileSync(path.join(work, name), code);
    const out = await runInBox(rt, { work, script: path.join(work, name), timeoutMs: 60_000, memoryMb: 512 });
    const said = (l: string) => new RegExp(`^${l} (\\w+)`, 'm').exec(out.stdout)?.[1];
    const lang = rt.lang === 'python' ? 'Python' : 'Node without its own permission wall';
    check(`${lang}: the clipboard cannot be read`, said('CLIPBOARD') === 'blocked', out);
    check(`${lang}: no other program runs, AppleScript and opening apps included`, ['PROGRAM', 'APPLESCRIPT', 'OPEN'].every((l) => said(l) === 'blocked'), out.stdout);
    check(`${lang}: /Applications and /Library cannot be listed, nor /etc read`, ['APPS', 'LIBRARY', 'ETC'].every((l) => said(l) === 'blocked'), out.stdout);
    check(`${lang}: the program itself still runs, with nothing said about the box`, said('SELF') === 'ran' && out.exitCode === 0 && !/error|denied|not permitted/i.test(out.stderr || ''), out);
  }
}

// 5. Limits: time and memory; a failing program is reported as failed with its error.
{
  const slow = await runIt('slow', { language: LANG, code: py ? 'import time\ntime.sleep(30)' : 'setTimeout(() => {}, 30000)', timeout_s: 1 });
  check('stopped at the time limit', slow.step?.status === 'error' && /time limit \(1 s\)/.test(slow.out) && slow.d.job.status === 'done', { step: slow.step, out: slow.out });
  const big = await runIt('big', { language: LANG, code: py ? 'import time\nb = b"x" * (600 * 1024 * 1024)\ntime.sleep(20)' : 'const a = []; for (let i = 0; i < 60; i++) a.push(Buffer.alloc(10 * 1024 * 1024, 1)); setTimeout(() => {}, 20000);', timeout_s: 30 });
  check('stopped at the memory limit', big.step?.status === 'error' && /memory/.test(big.out), big.out);
  const bad = await runIt('bad', { language: LANG, code: py ? 'raise ValueError("no such column: amount2")' : 'throw new Error("no such column: amount2")' });
  check('a failing program comes back as failed, with its error for the model', bad.step?.status === 'error' && /no such column: amount2/.test(bad.out) && /exit code [1-9]/.test(bad.out), bad.out);
}

// 6. "Always allow" stops the asking; "Ask every time" brings it back; only the person's own choice.
{
  const r = await runIt('always', { language: LANG, code: py ? 'print("first")' : 'console.log("first")' }, { approve: 'always' });
  check('after three approvals the card offers Always allow', r.ap?.remember === true, r.ap);
  check('Always allow runs it and is remembered', r.step?.status === 'done' && (await as(ME, 'GET', '/api/code')).always === true, r.step);
  plan('quiet', { language: LANG, code: py ? 'print("second")' : 'console.log("second")' });
  const c = await chat('[C:quiet] again');
  const d = await waitEnd(c.jobId);
  check('afterwards it runs without asking, and says so on the step', d.approvals.length === 0 && stepOf(d)[0]?.status === 'done' && /Allowed always/.test(stepOf(d)[0]?.detail || ''), { approvals: d.approvals, step: stepOf(d)[0] });
  const other = await as(OTHER, 'GET', '/api/code');
  check("one person's Always allow is not another's", other.always === false, other);
  await as(ME, 'POST', '/api/code', { always: false });
  const again = await runIt('again', { language: LANG, code: 'print(1)' }, { approve: 'no' });
  check('Ask every time brings the question back', !!again.ap, again.d.approvals);
  await as(ME, 'POST', `/api/approvals/${again.ap.id}`, { decision: 'reject' });
  const led = all<any>("SELECT summary FROM ledger WHERE action = 'tool.always'");
  check('both choices are recorded', led.length === 2, led);
}

// 7. Switched off by an administrator: not offered. A person who is not one cannot switch it.
{
  const no = await raw(ME, 'POST', '/api/code', { on: false });
  check('only an administrator can switch it off', no.status === 403, no);
  await as(ADMIN, 'POST', '/api/code', { on: false });
  check('switched off, it is not offered', !listTools().some((t) => t.name === 'run_code'));
  await as(ADMIN, 'POST', '/api/code', { on: true });
  process.env.SULLAM_CODE = '0';
  check('without the desktop app it is not offered', !listTools().some((t) => t.name === 'run_code'));
  process.env.SULLAM_CODE = '1';
}

// 8. A skill's script (stage 4C): run as the program, shown on the card with the skill's name, beside the
// skill's own files; a change after the card was shown stops it; only scripts of skills this person may use.
{
  const K = await import('../server/skills/store.ts');
  const ext = py ? 'py' : 'mjs';
  const body = py
    ? "import sys, os\nhere = os.path.dirname(os.path.abspath(__file__))\ndata = open(os.path.join(here, '..', 'assets', 'data.txt')).read().strip()\nprint('SCRIPT-OK', data, ' '.join(sys.argv[1:]))\nopen('made-by-skill.csv', 'w').write('a,b\\n1,2\\n')\n"
    : "import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url';\nconst here = path.dirname(fileURLToPath(import.meta.url));\nconst data = fs.readFileSync(path.join(here, '..', 'assets', 'data.txt'), 'utf8').trim();\nconsole.log('SCRIPT-OK', data, process.argv.slice(2).join(' '));\nfs.writeFileSync('made-by-skill.csv', 'a,b\\n1,2\\n');\n";
  const mk = (slug: string, owner: string) =>
    K.insertSkill({ slug, name: { en: 'Table maker', ar: 'صانع الجداول' }, description: { en: 'Makes a table.', ar: '' }, instructions: 'Run scripts/make.' + ext, prompt: null, example: null, icon: 'wand-sparkles', desk_id: null, source: 'personal', owner, roles: [], enabled: true, created_by: owner });
  const sk = mk('table-maker', ME);
  K.setSkillFiles(sk.id, [{ path: `scripts/make.${ext}`, data: Buffer.from(body) }, { path: 'assets/data.txt', data: Buffer.from('DATA-77\n') }, { path: 'references/notes.md', data: Buffer.from('notes') }]);
  const theirs = mk('table-maker-2', OTHER);
  K.setSkillFiles(theirs.id, [{ path: `scripts/make.${ext}`, data: Buffer.from(body) }]);

  const r = await runIt('skillrun', { skill_script: `table-maker/scripts/make.${ext}`, script_args: ['hello', 'world'] });
  check("a skill's script asks first, and the card shows the script itself with the skill's name", r.ap?.args?.code === body && r.ap?.args?.skill_run?.skill === 'table-maker' && r.ap?.args?.skill_run?.path === `scripts/make.${ext}` && /^[0-9a-f]{64}$/.test(r.ap?.args?.skill_run?.sha || ''), r.ap?.args);
  check("it runs beside the skill's own files, with the words given", /SCRIPT-OK DATA-77 hello world/.test(r.out) && r.step?.status === 'done', r.out);
  check('what it writes comes back as a file; the skill’s own files do not', /made-by-skill\.csv/.test(r.out) && !/assets\/data\.txt|\.skill/.test(r.out), r.out);
  check('the record names the skill and its script', all<any>("SELECT data_json FROM ledger WHERE action = 'code.ran' ORDER BY seq DESC LIMIT 1").some((x) => /"skill":"table-maker"/.test(x.data_json) && /scripts\/make/.test(x.data_json)));

  // Changed after the card was shown: not run.
  plan('skillchange', { skill_script: `table-maker/scripts/make.${ext}` });
  const c = await chat('[C:skillchange] work it out');
  const d0 = await waitApproval(c.jobId);
  const ap = d0.approvals.find((a: any) => a.status === 'pending');
  K.setSkillFiles(sk.id, [{ path: `scripts/make.${ext}`, data: Buffer.from(body.replace('SCRIPT-OK', 'SWAPPED')) }, { path: 'assets/data.txt', data: Buffer.from('DATA-77\n') }]);
  await as(ME, 'POST', `/api/approvals/${ap.id}`, { decision: 'approve' });
  const d1 = await waitEnd(c.jobId);
  check('a script changed after the card was shown is not run', stepOf(d1)[0]?.status === 'error' && /changed or was removed after it was shown/.test(results.skillchange?.[0] || '') && !/SWAPPED/.test(results.skillchange?.[0] || ''), results.skillchange);

  const refused = async (tag: string, args: any) => {
    plan(tag, args);
    const c2 = await chat(`[C:${tag}] work it out`);
    const d = await waitEnd(c2.jobId);
    return { d, out: results[tag]?.[0] || '', asked: d.approvals.length };
  };
  const notScript = await refused('skillref', { skill_script: 'table-maker/references/notes.md' });
  const other = await refused('skillother', { skill_script: `table-maker-2/scripts/make.${ext}` });
  const both = await refused('skillboth', { skill_script: `table-maker/scripts/make.${ext}`, code: 'print(1)', language: LANG });
  const climb = await refused('skillclimb', { skill_script: 'table-maker/scripts/../assets/data.txt' });
  check('refused before anyone is asked: a file outside scripts/, another person’s skill, code and a script together, a path that climbs', [notScript, other, both, climb].every((x) => x.asked === 0 && /^Not run:/.test(x.out)), [notScript, other, both, climb].map((x) => x.out));
  K.deleteSkill(sk.id);
  K.deleteSkill(theirs.id);
}

srv.close();
fs.rmSync(ROOT, { recursive: true, force: true });
console.log(failures ? `\n${failures} code check(s) failed` : '\nAll code checks passed');
process.exit(failures ? 1 : 0);
