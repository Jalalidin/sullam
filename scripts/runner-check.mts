// The check runner's time limit (run-step.mts): a check that never ends is stopped once its limit runs out,
// together with the child it started, and is reported as timed out with what it wrote; one that ignores the
// polite stop is made to stop; one that ends in time is left alone; and nothing a check started outlives it.
// It runs scripts/fixtures/hang-check.mjs with limits of a second or two, so it takes a few seconds. Last, the
// runner's --log file: every check's whole output, kept for a failing run; and --mac with --list, which CI's Mac
// job leans on. Then what a check prints, read whole; SIGHUP; and the longest time limit.
// Usage: node --import tsx scripts/runner-check.mts
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runChild, shortOf, stopAll, tally } from './run-step.mts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sullam-runner-'));
const onWindows = process.platform === 'win32';

let failures = 0;
const check = (label: string, ok: boolean, extra?: any) => {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${!ok && extra !== undefined ? '  ' + JSON.stringify(extra).slice(0, 900) : ''}`);
};

/** Whether a process still runs. A finished process that no one has collected yet (a zombie) does not count. */
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
  } catch {
    return false;
  }
  try {
    return fs.readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1]?.[0] !== 'Z';
  } catch {
    return true; // no /proc (macOS, Windows): the signal reached it, so it runs
  }
};
/**
 * Waits up to ten seconds for a process to be gone; true when it is. One that goes at once is seen at once. Two
 * seconds was not always enough on a busy CI machine: twice a process sent SIGKILL was still listed two seconds
 * on, though the same cases pass every time on a quiet one (#984).
 */
const gone = async (pid: number) => {
  for (let i = 0; i < 200 && alive(pid); i++) await new Promise((r) => setTimeout(r, 50));
  return !alive(pid);
};

let n = 0;
const hang = (env: Record<string, string>, limitMs: number, graceMs = 500) => {
  const pidFile = path.join(dir, `pid-${++n}`);
  const ran = runChild([path.join(ROOT, 'scripts/fixtures/hang-check.mjs')], { cwd: ROOT, env: { ...process.env, HANG_PID_FILE: pidFile, ...env }, limitMs, graceMs });
  return { ran, pid: () => Number(fs.readFileSync(pidFile, 'utf8')) };
};

// 1. A check that never ends: stopped soon after its limit, counted as timed out, with what it wrote.
{
  const h = hang({}, 1500);
  const r = await h.ran;
  check('a check that never ends is stopped and marked as timed out', r.timedOut && r.code !== 0, r);
  check('it is stopped soon after its limit, not left waiting', r.ms >= 1400 && r.ms < 1500 + 4000, r.ms);
  check('what it wrote before the limit is kept, to show where it stopped', r.out.includes('waiting for an answer that never comes') && r.out.includes('PASS  the first part ran'), r.out);
  check('the child it started is stopped too', await gone(h.pid()), h.pid());
}

// 2. One that ignores the polite stop, and so does its child: the forced stop ends both.
{
  const h = hang({ HANG_IGNORE_TERM: '1' }, 1000, 500);
  const r = await h.ran;
  check('a check that ignores the polite stop is made to stop', r.timedOut && r.ms < 1000 + 500 + 4000, r);
  if (!onWindows) check('it was asked first, then made to stop', r.out.includes('asked to stop, staying'), r.out);
  check('its child, which ignores it too, is stopped', await gone(h.pid()), h.pid());
}

// 3. Checks that end in time are left alone, whatever their exit code.
{
  const ok = await runChild(['-e', "console.log('PASS  quick'); setTimeout(() => {}, 200)"], { cwd: ROOT, env: process.env, limitMs: 5000 });
  check('a check that ends in time is not marked as timed out', !ok.timedOut && ok.code === 0 && ok.out.includes('PASS  quick'), ok);
  const bad = await runChild(['-e', 'process.exit(3)'], { cwd: ROOT, env: process.env, limitMs: 5000 });
  check('a check that fails in time keeps its own exit code', !bad.timedOut && bad.code === 3, bad);
  const free = await runChild(['-e', 'setTimeout(() => {}, 300)'], { cwd: ROOT, env: process.env, limitMs: 0 });
  check('a limit of 0 means no limit', !free.timedOut && free.code === 0, free);
}

// 4. A check that ends but leaves a child running: the child goes with it (each check has its own process group).
if (!onWindows) {
  const h = hang({ HANG_EXIT: '0' }, 5000);
  const r = await h.ran;
  check('a check that ends by itself is not marked as timed out', !r.timedOut && r.code === 0, r);
  check('a child it left running is stopped when it ends', await gone(h.pid()), h.pid());
}

// 4b. The same, but the child holds the check's output open: the check is still reported with its own exit
// code as soon as it ends, not as timed out once the limit runs out.
if (!onWindows) {
  const h = hang({ HANG_EXIT: '0', HANG_CHILD_PIPE: '1' }, 5000);
  const r = await h.ran;
  check('a check that ends while its child holds its output is not marked as timed out', !r.timedOut && r.code === 0 && r.ms < 4000, r);
  check('that child is stopped when the check ends', await gone(h.pid()), h.pid());
}

// 5. When the runner itself is stopped, the checks still running are stopped with it (stopAll, on exit).
if (!onWindows) {
  const h = hang({}, 0);
  // Stopped once it has started its child (it writes the child's id first), not after a fixed half second,
  // which a busy machine can spend before the check has even started.
  const pidFile = path.join(dir, `pid-${n}`);
  for (let i = 0; i < 200 && !fs.existsSync(pidFile); i++) await new Promise((r) => setTimeout(r, 50));
  await new Promise((r) => setTimeout(r, 100));
  stopAll();
  const r = await h.ran;
  check('stopping the runner stops a check that is still running', !r.timedOut && r.code !== 0 && (await gone(h.pid())), r);
}

// 6. --log: the runner writes each check's whole output into one file, the passing ones too, while its own
// output keeps to the summary. CI keeps that file when a run fails (.github/workflows/check.yml).
{
  const log = path.join(dir, 'run.log');
  fs.writeFileSync(log, 'left from an earlier run\n');
  const r = await runChild(['--import', 'tsx', path.join(ROOT, 'scripts/run-checks.mts'), '--only', 'check-private,check-colors', '--log', log], { cwd: ROOT, env: process.env, limitMs: 120_000 });
  const text = fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '';
  check('the runner still ends well with --log', r.code === 0 && !r.timedOut, r.out.slice(-600));
  check('the log starts empty, not after an earlier run', !text.includes('left from an earlier run'), text.slice(0, 200));
  check('the log has a heading for each check, with how it ended', /===== check-private: exit 0, [\d.]+ s =====/.test(text) && /===== check-colors: exit 0, [\d.]+ s =====/.test(text), text.slice(0, 600));
  check("the log holds a check's own lines, which the summary leaves out", text.includes('private names:') && !r.out.includes('private names:'), { log: text.slice(0, 300), out: r.out.slice(0, 300) });
}

// 7. --mac picks every check marked as needing macOS, so CI's Mac job runs a new one without being told its name;
// --list names what a run would start, and starts nothing.
{
  const list = async (...args: string[]) => {
    const r = await runChild(['--import', 'tsx', path.join(ROOT, 'scripts/run-checks.mts'), ...args, '--list'], { cwd: ROOT, env: process.env, limitMs: 60_000 });
    return { code: r.code, names: r.out.split('\n').map((l) => l.trim()).filter((l) => /^[\w@.-]+$/.test(l)), out: r.out };
  };
  const src = fs.readFileSync(path.join(ROOT, 'scripts/run-checks.mts'), 'utf8');
  const marked = [...src.matchAll(/check\('([\w-]+)', \{[^}]*\bmac: true[^}]*\}\)/g)].map((m) => m[1]).sort();
  const mac = await list('--mac');
  const all = await list();
  const onMac = process.platform === 'darwin';
  check('--list names the checks a run would start, and starts none', all.code === 0 && all.names.includes('runner-check') && all.names.includes('e2e') && !/passed|failed/.test(all.out), all.out.slice(0, 300));
  check('--mac picks every check marked as needing macOS, and no other', mac.code === 0 && marked.length >= 6 && (onMac ? mac.names.slice().sort().join() === marked.join() : mac.names.length === 0), { marked, got: mac.names, out: mac.out.slice(0, 300) });
  check('the usual run on another system leaves those out, and on a Mac has them', onMac ? marked.every((n) => all.names.includes(n)) : marked.every((n) => !all.names.includes(n)), all.names.filter((n) => marked.includes(n)));
  const yml = fs.readFileSync(path.join(ROOT, '.github/workflows/check.yml'), 'utf8');
  check('CI\u2019s Mac job picks them by that mark, not by a list of names', /run-checks\.mts[^\n]*--mac\b/.test(yml) && !/--only command-check/.test(yml), yml.match(/run-checks\.mts[^\n]*/g));
  // In a group shared by the branch, GitHub cancels a waiting run when the next merge arrives; a group for each commit keeps them all.
  check('a run for a merge has a group of its own, so the next merge does not cancel it while it waits', /group: check-\$\{\{ github\.event\.pull_request\.number \|\| github\.sha \}\}/.test(yml) && !/\|\| github\.ref \}\}/.test(yml), yml.match(/group: [^\n]*/g));
}

// 8. Skips are counted apart from passes, and a script that reports fewer checks than its number in
// scripts/check-counts.json, with no SKIP line saying why, fails the run: a check that stops running is seen (#552).
{
  const t = tally('PASS  one\nSKIP  two (no browser here)\nFAIL  three  {}\nPASS  four\nsaid PASS in passing\n');
  check('PASS, SKIP and FAIL lines are counted apart', t.pass === 2 && t.skips.length === 1 && t.fails.length === 1, t);
  const floors = { 'resident-check': 5 };
  const four = { pass: 4, skips: [], fails: [] };
  check('a script that reports fewer than its number, and says nothing was skipped, is short (on another clock too)', shortOf('resident-check', four, floors) === 5 && shortOf('resident-check@Dubai', four, floors) === 5);
  check('…not once it reaches it, when a SKIP line says why, or with no number at all', shortOf('resident-check', { ...four, pass: 5 }, floors) === undefined && shortOf('resident-check', { ...four, skips: ['SKIP  the brief (why)'] }, floors) === undefined && shortOf('another-check', four, floors) === undefined);
  const counts = path.join(dir, 'counts.json');
  const runner = (...args: string[]) => runChild(['--import', 'tsx', path.join(ROOT, 'scripts/run-checks.mts'), '--only', 'toast-check', ...args], { cwd: ROOT, env: { ...process.env, SULLAM_CHECK_COUNTS: counts }, limitMs: 120_000 });
  fs.writeFileSync(counts, JSON.stringify({ 'toast-check': 100_000 }));
  const short = await runner();
  check('the runner fails a script short of its number, and says what to do', short.code === 1 && /toast-check: .*checks where scripts\/check-counts\.json has 100000/.test(short.out.replace(/\n\s+/g, ': ')) && /lowers the number/.test(short.out), short.out.slice(-600));
  fs.writeFileSync(counts, JSON.stringify({ 'toast-check': 1 }));
  const raised = await runner('--counts');
  const written = JSON.parse(fs.readFileSync(counts, 'utf8'));
  check('--counts raises the number to what a passing run reported', raised.code === 0 && written['toast-check'] > 1, { code: raised.code, written, out: raised.out.slice(-300) });
  fs.writeFileSync(counts, JSON.stringify({ 'toast-check': 100_000 }));
  await runner('--counts');
  check('…and never lowers it, nor writes from a failed run', JSON.parse(fs.readFileSync(counts, 'utf8'))['toast-check'] === 100_000);
}

// 9. No check passes on a constant (#145): check(label, true) counts a pass for something nothing tried.
{
  const constant = /\bcheck\(\s*(['"`])(?:(?!\1)[^\\]|\\.)*\1\s*,\s*true\s*[,)]/;
  check('the rule finds such a line', constant.test("  check('the bulk accept', " + 'true, x);') && constant.test('k.check(`a ${n} b`, ' + 'true)') && !constant.test("check('ok', r.ok === true)"));
  const found: string[] = [];
  for (const f of fs.readdirSync(path.join(ROOT, 'scripts')).filter((f) => /\.m?[jt]s$/.test(f)))
    fs.readFileSync(path.join(ROOT, 'scripts', f), 'utf8')
      .split('\n')
      .forEach((line, i) => constant.test(line) && found.push(`scripts/${f}:${i + 1}`));
  check('no check in scripts/ passes on a constant true: a check that cannot run here prints a SKIP line instead', !found.length, found);
}

// 10. What a check prints is read whole, the runner cleans up when its terminal closes, and a time limit too
// long for a timer is refused (#570).
{
  const split = await runChild(['-e', "process.stdout.write(Buffer.from([0xd9])); setTimeout(() => process.stdout.write(Buffer.from([0x85, 0xd8, 0xb1, 0x0a])), 100)"], { cwd: ROOT, env: process.env, limitMs: 10_000 });
  check('an Arabic letter whose bytes come in two reads is read whole, never as U+FFFD', split.out === 'مر\n', JSON.stringify(split.out));
}
if (!onWindows) {
  const { spawn } = await import('node:child_process');
  const tmp = fs.mkdtempSync(path.join(dir, 'hup-'));
  const p = spawn(process.execPath, ['--import', 'tsx', path.join(ROOT, 'scripts/run-checks.mts'), '--only', 'agent-check'], { cwd: ROOT, env: { ...process.env, TMPDIR: tmp }, stdio: 'ignore' });
  const left = () => fs.readdirSync(tmp).filter((f) => f.startsWith('sullam-run-'));
  for (let i = 0; i < 400 && !left().length; i++) await new Promise((r) => setTimeout(r, 25));
  const had = left().length;
  await new Promise((r) => setTimeout(r, 500));
  const code = await new Promise<number | null>((resolve) => (p.on('exit', (c) => resolve(c)), p.kill('SIGHUP')));
  check('the runner sent SIGHUP (its terminal closed) stops, with 129, and leaves no scratch folder', had === 1 && code === 129 && !left().length, { had, code, left: left() });
}
{
  const limited = (min: string) => runChild(['--import', 'tsx', path.join(ROOT, 'scripts/run-checks.mts'), '--only', 'check-colors'], { cwd: ROOT, env: { ...process.env, SULLAM_CHECK_TIMEOUT_MIN: min }, limitMs: 120_000 });
  const over = await limited('40000');
  check('a time limit longer than a timer can wait is refused, saying the most it can be', over.code === 2 && /at most 35791 minutes/.test(over.out), over.out.slice(-300));
  const most = await limited('35791');
  check('…and the most it can be is taken, so a check is not stopped as it starts', most.code === 0 && /ok\s+check-colors/.test(most.out), most.out.slice(-300));
}

fs.rmSync(dir, { recursive: true, force: true });
console.log(failures ? `\n${failures} check(s) failed` : '\nrunner-check: all passed');
process.exit(failures ? 1 : 0);
