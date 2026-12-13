// Commands that keep running (stage 17): a local web server, a watcher. Started by run_command with keep:
// true, always with the person's OK; then listed for them with Stop (Settings and the chat), read again by
// command_check and ended by command_stop, by the person, by switching acting on the Mac off, by Sullam
// quitting, or after four hours. At most three at a time for a person.
//
// In the box, with one thing added to it: listening on this Mac (and reaching the ports the person saw
// on the card). macOS's sandbox cannot tell "this Mac only" from "every address" when a program starts to
// listen, so the addresses a command listens on are read every second (lsof), and one that listens where
// the network could reach it is stopped at once.
//
// Ended for sure: the command runs in its own process group under a small watchdog that reads a pipe from
// the server; when the server goes, even in a crash, the pipe closes and the watchdog ends the group. Each
// process also carries a mark in its environment (SULLAM_KEEP), so a start of Sullam, and every stop, ends
// any process that left the group but kept the mark. macOS shows that mark for programs such as Python and
// Node (what servers and watchers are made of), not for its own programs in /bin, which stay in the group.
// A program that clears its own environment and leaves its group could still outlive a stop; it stays in
// the box.
import { execFile, spawn, spawnSync, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { config } from '../config.ts';
import { publish } from '../events.ts';
import { record } from '../ledger.ts';

export const KEEP_LIMIT = 3;
const MAX_MS = () => Number(process.env.SULLAM_KEEP_MAX_MS || 4 * 3600_000);
const HEAD = 2_000;
const TAIL = 200_000;
/** More than this in ten seconds is a flood: the command is stopped before it holds up the server. */
const FLOOD = 20_000_000;
const MEMORY_KB = 1536 * 1024 * 1.25;
/** Ended commands stay listed this long, so a check can still say how one ended. */
const KEEP_ENDED_MS = 30 * 60_000;

export interface Kept {
  id: string;
  userId: string;
  threadId: string | null;
  jobId: string | null;
  command: string;
  shown: string;
  cwd: string;
  tmp: string;
  started: number;
  child: ChildProcess;
  pid: number;
  head: string;
  tail: string;
  chars: number;
  readTo: number;
  window: { at: number; bytes: number };
  status: 'running' | 'ended';
  exit: number | null;
  why: string;
  ended: number;
  /** Addresses on this Mac it listens on, e.g. 127.0.0.1:5173. */
  ports: string[];
  ticks: number;
  waiters: Set<(what: 'output' | 'ports' | 'ended') => void>;
}

const kept = new Map<string, Kept>();
let seq = 0;
/** This Sullam's mark, so leftovers of another data folder's Sullam are never touched. */
const mark = () => crypto.createHash('sha256').update(config.dataDir).digest('hex').slice(0, 12);

/** The watchdog: when the server's pipe closes it ends the whole group; the command itself runs as the group's leader. */
const WRAP = '( trap "" TERM INT HUP; cat >/dev/null; kill -TERM 0 2>/dev/null; sleep 2; kill -KILL 0 2>/dev/null ) & exec /bin/zsh -f -c "$1" </dev/null 2>&1';

const loopback = (a: string) => /^(127\.\d+\.\d+\.\d+|\[::1\]|localhost):\d+$/.test(a);

export function keptView(k: Kept) {
  return { id: k.id, command: k.command.length > 160 ? `${k.command.slice(0, 159)}…` : k.command, folder: k.shown, started: new Date(k.started).toISOString(), status: k.status, exit: k.exit, why: k.why || null, ports: k.ports, threadId: k.threadId };
}
const changed = (k: Kept) => publish(`user:${k.userId}`, 'commands.changed', keptView(k));

/** This person's commands: the running ones and those that ended in the last half hour. */
export function listKept(userId: string, threadId?: string | null) {
  prune();
  return [...kept.values()].filter((k) => k.userId === userId && (threadId === undefined || k.threadId === threadId));
}
/** The folders running commands work in, so a sweep leaves them. */
export const allKeptFolders = () => [...kept.values()].filter((k) => k.status === 'running').map((k) => k.cwd);
export const runningCount = (userId: string) => listKept(userId).filter((k) => k.status === 'running').length;
export const keptFor = (userId: string, id: string) => {
  const k = kept.get(String(id || '').trim());
  return k && k.userId === userId ? k : null;
};
function prune() {
  for (const [id, k] of kept) if (k.status === 'ended' && Date.now() - k.ended > KEEP_ENDED_MS) kept.delete(id);
}

function signalGroup(k: Kept, sig: NodeJS.Signals) {
  try {
    process.kill(-k.pid, sig);
  } catch {
    /* gone */
  }
}

/** Processes of this Sullam's kept commands (or one of them), by the mark in their environment. */
function marked(out: string, id?: string): number[] {
  const re = new RegExp(`(^|\\s)SULLAM_KEEP=${mark()}:${id ? id.replace(/\W/g, '') : 'c\\d+'}(\\s|$)`);
  return out
    .split('\n')
    .filter((l) => re.test(l))
    .map((l) => Number(l.trim().split(/\s+/)[0]))
    .filter((p) => p && p !== process.pid);
}
const PS_ENV = ['-A', '-wwE', '-o', 'pid=,command='];
function sweepMarked(id?: string) {
  execFile('/bin/ps', PS_ENV, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 5000 }, (err, out) => {
    if (err) return;
    for (const pid of marked(out, id)) {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        /* gone */
      }
    }
  });
}
function sweepMarkedNow(id?: string) {
  const r = spawnSync('/bin/ps', PS_ENV, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 5000 });
  if (r.status !== 0) return 0;
  const pids = marked(r.stdout, id);
  for (const pid of pids) {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      /* gone */
    }
  }
  return pids.length;
}

function finish(k: Kept, code: number | null) {
  if (k.status === 'ended') return;
  k.status = 'ended';
  k.exit = code;
  k.ended = Date.now();
  if (!k.why) k.why = code === 0 ? 'it finished' : `it ended with exit code ${code ?? 'none'}`;
  // Anything it left behind goes with it.
  signalGroup(k, 'SIGKILL');
  sweepMarked(k.id);
  try {
    k.child.stdin?.destroy();
  } catch {
    /* closed */
  }
  fs.rm(k.tmp, { recursive: true, force: true }, () => {});
  const minutes = Math.max(1, Math.round((k.ended - k.started) / 60_000));
  record({ actor: k.userId, actorType: 'agent', action: 'command.ended', subject: k.jobId || '', jobId: k.jobId, summary: `A command Sullam kept running in ${k.shown} ended after ${minutes} min: ${k.why}`, data: { id: k.id, command: k.command.slice(0, 2000), exit: code, why: k.why } });
  for (const w of [...k.waiters]) w('ended');
  changed(k);
}

/** Stops a kept command: Terminate to its group, then Kill two seconds later, and any marked process left. */
export function stopKept(k: Kept, why: string) {
  if (k.status !== 'running') return false;
  k.why = why;
  signalGroup(k, 'SIGTERM');
  setTimeout(() => {
    signalGroup(k, 'SIGKILL');
    sweepMarked(k.id);
    if (k.status === 'running') finish(k, null);
  }, 2000).unref();
  return true;
}

/** Ends every kept command (one person's, or all), at once and for sure: for Off, and when Sullam quits. */
export function stopAllKept(userId?: string, why = 'Sullam is quitting') {
  for (const k of kept.values()) {
    if (k.status !== 'running' || (userId && k.userId !== userId)) continue;
    k.why = why;
    signalGroup(k, 'SIGKILL');
    finish(k, null);
  }
  if (!userId) sweepMarkedNow();
}

/** At a start of Sullam: what an earlier run left (a crash, a quit that could not wait), and old working folders. */
export function sweepLeftovers(runs: string, inUse: () => string[]) {
  const n = sweepMarkedNow();
  if (n) console.warn(`commands: ended ${n} process${n === 1 ? '' : 'es'} left by an earlier run`);
  const now = Date.now();
  const busy = new Set(inUse());
  try {
    for (const name of fs.readdirSync(runs)) {
      const p = path.join(runs, name);
      const st = fs.statSync(p);
      if (st.isDirectory() && now - st.mtimeMs > 7 * 86_400_000 && !busy.has(p)) fs.rmSync(p, { recursive: true, force: true });
    }
  } catch {
    /* no folder yet */
  }
  try {
    for (const name of fs.readdirSync(os.tmpdir())) {
      if (!/^sullam-(cmd|keep)-/.test(name)) continue;
      const p = path.join(os.tmpdir(), name);
      if (now - fs.statSync(p).mtimeMs > 86_400_000) fs.rmSync(p, { recursive: true, force: true });
    }
  } catch {
    /* nothing to sweep */
  }
}

// ---- watching: memory, listening addresses, the time limit -------------------------------------------------
function run(file: string, args: string[]): Promise<{ code: number; out: string }> {
  return new Promise((resolve) => execFile(file, args, { encoding: 'utf8', timeout: 4000, maxBuffer: 16 * 1024 * 1024 }, (err, out) => resolve({ code: err ? ((err as any).code ?? 1) : 0, out: out || '' })));
}
/** Every process of each running command's tree, and the tree's memory, from one look at the process table. */
async function trees(list: Kept[]) {
  const r = await run('/bin/ps', ['-A', '-o', 'pid=,ppid=,rss=']);
  const kids = new Map<number, number[]>();
  const rss = new Map<number, number>();
  for (const line of r.out.split('\n')) {
    const [pid, ppid, kb] = line.trim().split(/\s+/).map(Number);
    if (!pid) continue;
    rss.set(pid, kb || 0);
    kids.set(ppid, [...(kids.get(ppid) || []), pid]);
  }
  const out = new Map<string, { pids: number[]; kb: number }>();
  for (const k of list) {
    const seen = new Set<number>();
    const stack = [k.pid];
    let kb = 0;
    while (stack.length) {
      const p = stack.pop()!;
      if (seen.has(p) || !rss.has(p)) continue;
      seen.add(p);
      kb += rss.get(p) || 0;
      stack.push(...(kids.get(p) || []));
    }
    out.set(k.id, { pids: [...seen], kb });
  }
  return out;
}
/** The TCP addresses these processes listen on: 127.0.0.1:5173, [::1]:5173, *:3000. */
export async function listening(pids: number[]): Promise<string[]> {
  if (!pids.length) return [];
  const r = await run('/usr/sbin/lsof', ['-nP', '-a', '-iTCP', '-sTCP:LISTEN', '-p', pids.join(','), '-Fn']);
  return [...new Set(r.out.split('\n').filter((l) => l.startsWith('n')).map((l) => l.slice(1)))];
}
async function look(k: Kept, pids: number[]) {
  const addrs = await listening(pids);
  if (k.status !== 'running') return;
  const wide = addrs.find((a) => !loopback(a));
  if (wide) return void stopKept(k, `it listened on ${wide.replace(/^\*/, 'every address')}, where your network could reach it; start it on 127.0.0.1 instead`);
  const now = addrs.sort();
  if (now.join() !== k.ports.join()) {
    k.ports = now;
    for (const w of [...k.waiters]) w('ports');
    changed(k);
  }
}

let ticking: NodeJS.Timeout | null = null;
let busy = false;
async function tick() {
  if (busy) return;
  const list = [...kept.values()].filter((k) => k.status === 'running');
  if (!list.length) {
    if (ticking) clearInterval(ticking);
    ticking = null;
    return;
  }
  busy = true;
  try {
    const t = await trees(list);
    for (const k of list) {
      if (k.status !== 'running') continue;
      k.ticks++;
      if (Date.now() - k.started >= MAX_MS()) {
        const hours = MAX_MS() / 3_600_000;
        stopKept(k, hours >= 1 ? `${Math.round(hours)} hours passed` : 'its time limit passed');
        continue;
      }
      const tree = t.get(k.id);
      if (!tree) continue;
      if (tree.kb > MEMORY_KB) {
        stopKept(k, 'it used too much memory');
        continue;
      }
      // Every second for the first two minutes (a server may start late), then every five.
      if (k.ticks <= 120 || k.ticks % 5 === 0) await look(k, tree.pids);
    }
  } finally {
    busy = false;
  }
}
const watch = () => void (ticking ||= setInterval(() => void tick(), 1000)).unref();

// ---- starting one -----------------------------------------------------------------------------------------
export interface StartOpts {
  userId: string;
  threadId: string | null;
  jobId: string | null;
  command: string;
  cwd: string;
  shown: string;
  env: Record<string, string>;
  /** The box's rules (with listening), written next to its temporary folder. */
  profile: string;
  tmp: string;
}

/** Waits until the command says something and goes quiet for a second, its addresses change, it ends, or the time is up. */
export function news(k: Kept, waitMs: number): Promise<void> {
  if (k.status !== 'running' || waitMs <= 0) return Promise.resolve();
  return new Promise((resolve) => {
    let quiet: NodeJS.Timeout | null = null;
    const before = k.ports.join();
    const done = () => {
      clearTimeout(limit);
      if (quiet) clearTimeout(quiet);
      k.waiters.delete(w);
      resolve();
    };
    const w = (what: 'output' | 'ports' | 'ended') => {
      if (what === 'ended' || (what === 'ports' && k.ports.join() !== before)) return done();
      if (what === 'output') {
        if (quiet) clearTimeout(quiet);
        quiet = setTimeout(done, 1000);
      }
    };
    k.waiters.add(w);
    const limit = setTimeout(done, waitMs);
  });
}

/** What the command wrote since the last look (marked when the start of it was cut), and moves the mark. */
export function freshOutput(k: Kept, all = false): string {
  const fresh = all ? k.chars : k.chars - k.readTo;
  k.readTo = k.chars;
  if (fresh <= 0) return '';
  if (fresh <= k.tail.length) return k.tail.slice(-fresh);
  return `${k.head}\n… (${fresh - k.tail.length - k.head.length} characters cut) …\n${k.tail}`;
}
/** The last lines it wrote, for a check with nothing new. */
export const lastLines = (k: Kept, n = 20) => k.tail.split('\n').slice(-n - 1).join('\n').trim();

export function startKept(o: StartOpts): Kept {
  const id = `c${++seq}`;
  const profilePath = path.join(o.tmp, 'box.sb');
  fs.writeFileSync(profilePath, o.profile);
  const child = spawn('/usr/bin/sandbox-exec', ['-f', profilePath, '/bin/zsh', '-f', '-c', WRAP, 'sullam-keep', o.command], {
    cwd: o.cwd,
    env: { ...o.env, SULLAM_KEEP: `${mark()}:${id}` },
    stdio: ['pipe', 'pipe', 'pipe'],
    detached: true,
  });
  const k: Kept = { id, userId: o.userId, threadId: o.threadId, jobId: o.jobId, command: o.command, shown: o.shown, cwd: o.cwd, tmp: o.tmp, started: Date.now(), child, pid: child.pid || 0, head: '', tail: '', chars: 0, readTo: 0, window: { at: Date.now(), bytes: 0 }, status: 'running', exit: null, why: '', ended: 0, ports: [], ticks: 0, waiters: new Set() };
  kept.set(id, k);
  const take = (b: Buffer) => {
    const now = Date.now();
    if (now - k.window.at > 10_000) k.window = { at: now, bytes: 0 };
    k.window.bytes += b.length;
    if (k.window.bytes > FLOOD) return void stopKept(k, 'it wrote too much output too fast');
    const s = b.toString('utf8');
    if (k.head.length < HEAD) k.head += s.slice(0, HEAD - k.head.length);
    k.tail = (k.tail + s).slice(-TAIL);
    k.chars += s.length;
    for (const w of [...k.waiters]) w('output');
  };
  child.stdout!.on('data', take);
  child.stderr!.on('data', take);
  // The pipe the watchdog reads: never written, closed only when the server goes or the command ends.
  child.stdin!.on('error', () => {});
  child.on('error', (e) => {
    k.why = e.message;
    finish(k, null);
  });
  // The leader's end is the command's end ('close' would wait for the watchdog, which holds the pipes).
  child.on('exit', (code) => finish(k, code));
  record({ actor: o.userId, actorType: 'agent', action: 'command.started', subject: o.jobId || '', jobId: o.jobId, summary: `Sullam started a command that keeps running, in ${o.shown}, with the person's OK`, data: { id, command: o.command.slice(0, 2000), cwd: o.shown } });
  changed(k);
  watch();
  return k;
}

/** The first seconds after a start: its addresses read often, so one that listens too widely is caught at once. */
export async function settle(k: Kept, ms: number) {
  const until = Date.now() + ms;
  const wait = news(k, ms);
  let settled = false;
  void wait.then(() => (settled = true));
  while (!settled && k.status === 'running' && Date.now() < until) {
    const t = await trees([k]);
    await look(k, t.get(k.id)?.pids || []);
    await new Promise((r) => setTimeout(r, 300));
  }
  await wait;
}

/** For the server's shutdown and for a crash's exit: every group gone, synchronously. */
process.once('exit', () => {
  for (const k of kept.values()) if (k.status === 'running') signalGroup(k, 'SIGKILL');
});
