// Claude plan processes kept ready and kept open, so an answer does not wait for the tool to start.
//
// Measured on this Mac (24 Nov 2026, Claude Code 2.1): a new `claude -p` process gives its first word
// after 1.1 to 2.5 s; a process started ahead gives it after 0.55 to 0.75 s, for its first message and
// for every one after. The tool reads its system prompt file once, when it starts, so a process started
// ahead cannot know the conversation's instructions: they travel in its first message instead
// (cli.ts, sessionStream), and every process here starts with the same short system prompt.
//
// Two kinds are kept:
// - **Spares**: one process started ahead for the model and effort used last (or asked for by the
//   message box), taken by the next request and then replaced. Closed after 90 s unused.
// - **Kept**: the process that answered one step of a job stays with that job. The next step sends only
//   what is new (the tools' results), so the conversation is not sent again and the plan's prompt cache
//   holds. cli.ts starts a fresh process whenever what it would send does not continue what the process
//   already holds.
// - **Parked** (stage 6G): when a conversation's answer is finished, its process is kept under the
//   conversation for KEEP_MS, with the history the next message will be sent with. The next message
//   takes it and sends only itself when its history is exactly that; otherwise the process is dropped
//   and the message starts as before. Any other end of a job (stopped, failed) drops its process.
//
// Nothing here talks to a model: a process waits for its first message before it makes any request.
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FriendlyError, StoppedError } from './http.ts';
import { wellFormedJson } from '../agent/text.ts';

const SPARE_MS = Number(process.env.SULLAM_PLAN_SPARE_MS) || 90_000;
const KEEP_MS = Number(process.env.SULLAM_PLAN_KEEP_MS) || 4 * 60_000;
/** Jobs that may each keep a process at once; a third takes the place of the one used longest ago. */
const MAX_KEPT = 2;

/** SULLAM_PLAN_SESSIONS=0 turns all of this off: every answer starts its own process, as before. */
export const sessionsOn = () => process.env.SULLAM_PLAN_SESSIONS !== '0';

/** Pictures as Claude Code's input takes them: image blocks with the data inline. */
export const pictureBlocks = (pictures: { mime: string; data: string }[]) => pictures.map((p) => ({ type: 'image', source: { type: 'base64', media_type: p.mime, data: p.data } }));

export interface ProcPlan {
  bin: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  /** The process's own folder (its system prompt file lives there); removed when it ends. */
  dir: string;
}

/** One `claude -p --input-format stream-json` process: a message in, a stream of JSON lines out, one turn at a time. */
export class PlanProc {
  private child: ChildProcess;
  private buf = '';
  private queue: any[] = [];
  private wake: (() => void) | null = null;
  private stderr = '';
  dead = false;
  busy = false;
  /** Set when the process ended on its own; read by the turn that was waiting. */
  ended = '';
  readonly startedAt = Date.now();
  readonly pid: number | undefined;

  constructor(
    readonly sig: string,
    private plan: ProcPlan,
  ) {
    const c = spawn(plan.bin, plan.args, { env: plan.env, stdio: ['pipe', 'pipe', 'pipe'], cwd: plan.dir, windowsHide: true, shell: process.platform === 'win32' });
    this.child = c;
    this.pid = c.pid;
    c.stdout!.setEncoding('utf8');
    c.stdout!.on('data', (d: string) => this.onData(d));
    c.stderr!.on('data', (d: Buffer) => (this.stderr = (this.stderr + d.toString()).slice(-2000)));
    c.stdin!.on('error', () => {});
    c.on('error', (e) => this.die(e.message));
    c.on('close', (code) => this.die(code ? `it ended with code ${code}${this.stderr ? `: ${this.stderr.trim().split('\n').pop()}` : ''}` : 'it ended'));
    live.add(this);
  }

  /** One message from the person's side of the conversation. */
  /** One message; pictures go before its text as image blocks (Claude Code takes them this way, stage 7F). */
  send(text: string, pictures: { mime: string; data: string }[] = []) {
    if (this.dead) throw new FriendlyError('The model’s process had stopped.');
    this.child.stdin!.write(`${JSON.stringify({ type: 'user', message: { role: 'user', content: [...pictureBlocks(pictures), { type: 'text', text }] } }, wellFormedJson)}\n`);
  }

  /**
   * The lines of one turn, up to and including its `result` line. Stops the process (and throws) when it
   * goes quiet for `idleMs`, when `signal` aborts, or when the process ends first.
   */
  async *turn(signal: AbortSignal | undefined, idleMs: number): AsyncGenerator<any> {
    let quiet = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const bump = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        quiet = true;
        this.kill();
      }, idleMs);
    };
    const onAbort = () => this.kill();
    signal?.addEventListener('abort', onAbort, { once: true });
    bump();
    try {
      for (;;) {
        while (this.queue.length) {
          const o = this.queue.shift();
          bump();
          yield o;
          if (o?.type === 'result') return;
        }
        if (signal?.aborted) throw new StoppedError();
        if (this.dead) throw new FriendlyError(quiet ? `The model went quiet for ${Math.round(idleMs / 60_000)} minutes, so Sullam stopped waiting.` : `The model’s process stopped (${this.ended}).`);
        await new Promise<void>((r) => (this.wake = r));
      }
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }
  }

  kill() {
    if (!this.dead) this.child.kill('SIGKILL');
    this.die('stopped');
  }

  private onData(d: string) {
    this.buf += d;
    let nl: number;
    while ((nl = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, nl);
      this.buf = this.buf.slice(nl + 1);
      if (!line.trim()) continue;
      try {
        this.queue.push(JSON.parse(line));
      } catch {
        continue;
      }
    }
    this.wake?.();
    this.wake = null;
  }

  private die(why: string) {
    if (this.dead) return;
    this.dead = true;
    this.ended = why;
    live.delete(this);
    fs.rm(this.plan.dir, { recursive: true, force: true }, () => {});
    this.wake?.();
    this.wake = null;
  }
}

const live = new Set<PlanProc>();

// ---- spares ------------------------------------------------------------------------------------------
let spare: { proc: PlanProc; timer: ReturnType<typeof setTimeout> } | null = null;

/** The spare for this model and effort, if one is ready; it is the caller's from now on. */
export function takeSpare(sig: string): PlanProc | null {
  if (!spare || spare.proc.sig !== sig || spare.proc.dead) return null;
  const p = spare.proc;
  clearTimeout(spare.timer);
  spare = null;
  return p;
}

/** Makes sure a spare for this model and effort is starting or ready. Replaces a spare for another one. */
export function keepSpare(sig: string, start: () => PlanProc) {
  if (spare && spare.proc.sig === sig && !spare.proc.dead) {
    clearTimeout(spare.timer);
    spare.timer = closeLater(spare.proc);
    return;
  }
  if (spare) {
    clearTimeout(spare.timer);
    spare.proc.kill();
    spare = null;
  }
  try {
    const proc = start();
    spare = { proc, timer: closeLater(proc) };
  } catch (e) {
    console.warn('[models] could not start a spare', (e as Error).message);
  }
}

function closeLater(proc: PlanProc) {
  const t = setTimeout(() => {
    if (spare?.proc === proc) spare = null;
    proc.kill();
  }, SPARE_MS);
  t.unref?.();
  return t;
}

// ---- kept with a job -----------------------------------------------------------------------------------
export interface Kept {
  proc: PlanProc;
  sig: string;
  /** The conversation's instructions and tools, hashed: a change means a fresh process. */
  sys: string;
  /** One fingerprint per message the process has been sent, in order. */
  seen: string[];
  /** How many tool calls its last reply made; the next request must carry the same reply. */
  calls: number;
  /** Parked: the fingerprints the next message's request must start with (instructions, then the history). */
  next?: string[];
  used: number;
  timer?: ReturnType<typeof setTimeout>;
}
const kept = new Map<string, Kept>();

export const getKept = (key: string) => {
  const k = kept.get(key);
  if (k && k.proc.dead) {
    dropKept(key);
    return undefined;
  }
  return k;
};

export function setKept(key: string, k: Kept) {
  const was = kept.get(key);
  if (was && was !== k) {
    clearTimeout(was.timer);
    if (was.proc !== k.proc) was.proc.kill();
  }
  clearTimeout(k.timer);
  k.used = Date.now();
  k.timer = setTimeout(() => dropKept(key), KEEP_MS);
  k.timer.unref?.();
  kept.set(key, k);
  // Too many: the one used longest ago, and not answering now, gives way.
  while (kept.size > MAX_KEPT) {
    const old = [...kept.entries()].filter(([, v]) => !v.proc.busy).sort((a, b) => a[1].used - b[1].used)[0];
    if (!old) break;
    dropKept(old[0]);
  }
}

/** A finished job's process, kept under its conversation for the next message (with what that message must hold). */
export function parkKept(from: string, to: string, next: string[]) {
  const k = kept.get(from);
  if (!k || k.proc.dead || k.proc.busy) return dropKept(from);
  kept.delete(from);
  clearTimeout(k.timer);
  k.next = next;
  k.calls = 0;
  setKept(to, k);
}

/** Takes a parked process off its conversation, for the job about to use it. */
export function takeKept(key: string): Kept | undefined {
  const k = getKept(key);
  if (!k) return undefined;
  kept.delete(key);
  clearTimeout(k.timer);
  k.next = undefined;
  return k;
}

export function dropKept(key: string) {
  const k = kept.get(key);
  if (!k) return;
  kept.delete(key);
  clearTimeout(k.timer);
  k.proc.kill();
}

/** Every process this server started, stopped (shutting down, tests). */
export function stopPlanProcs() {
  if (spare) clearTimeout(spare.timer);
  spare = null;
  for (const key of [...kept.keys()]) dropKept(key);
  for (const p of [...live]) p.kill();
}

/** For tests and the Usage page: how many are running, and of which kind. */
export const planProcs = () => ({ live: live.size, spare: spare && !spare.proc.dead ? spare.proc.sig : null, sparePid: spare && !spare.proc.dead ? (spare.proc.pid ?? null) : null, kept: [...kept.keys()] });

/** A folder of its own for one process. */
export const procDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'sullam-plan-'));

process.once('exit', () => {
  for (const p of live) p.kill();
});
