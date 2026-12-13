// Connectors that run on this computer (MCP over standard input and output). Sullam starts the command
// itself, without a shell, with a clean environment (only what a program needs to run, plus the
// connector's own variables: none of Sullam's keys or settings), speaks JSON-RPC one line per message,
// and stops the program when it has been idle for a while or when Sullam quits.
import { maskSecrets } from '../secrets.ts';
import { spawn, type ChildProcess } from 'node:child_process';
import os from 'node:os';
import { cleanEnv } from '../providers/cli.ts';
import { FriendlyError } from '../providers/http.ts';

export interface StdioSpec {
  label: string;
  command: string;
  args: string[];
  env: Record<string, string>;
}

/** The program ended or was stopped; a new one has to be started and introduced. */
export class ConnGone extends Error {}

const MAX_LINE = 8 * 1024 * 1024; // one message; a program that sends more is stopped
const ERR_TAIL = 4000; // what it printed on standard error, kept for the message when it fails
const idleMs = () => Math.max(1, Number(process.env.SULLAM_MCP_IDLE_S) || 600) * 1000;

/** Shell-like splitting of one command line: spaces separate, quotes group, a backslash escapes. No shell runs. */
export function splitCommand(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let quote: '"' | "'" | null = null;
  let any = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote) {
      if (ch === quote) quote = null;
      else if (ch === '\\' && quote === '"' && i + 1 < line.length) cur += line[++i];
      else cur += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      any = true;
    } else if (ch === '\\' && i + 1 < line.length) {
      cur += line[++i];
      any = true;
    } else if (/\s/.test(ch)) {
      if (cur || any) out.push(cur);
      cur = '';
      any = false;
    } else cur += ch;
  }
  if (quote) throw new FriendlyError('The command has a quote that is not closed.');
  if (cur || any) out.push(cur);
  return out;
}

/** For showing a command back: arguments with spaces or quotes are quoted. */
export const joinCommand = (parts: string[]) => parts.map((p) => (p === '' || /[\s"'\\]/.test(p) ? `"${p.replace(/(["\\])/g, '\\$1')}"` : p)).join(' ');

/** ~/ at the start of the command or an argument means the home folder, as in a terminal. */
export const expandHome = (s: string) => (s === '~' ? os.homedir() : s.startsWith('~/') ? os.homedir() + s.slice(1) : s);

const live = new Set<StdioConn>();
let exitHook = false;
function stopAllOnExit() {
  if (exitHook) return;
  exitHook = true;
  process.once('exit', () => {
    for (const c of live) c.kill('SIGKILL');
  });
}

interface Pending {
  resolve: (v: any) => void;
  reject: (e: Error) => void;
  timer: NodeJS.Timeout;
  off?: () => void;
}

export class StdioConn {
  private proc: ChildProcess;
  private pending = new Map<number, Pending>();
  private buf = '';
  private errTail = '';
  private seq = 0;
  /** In raw mode: ids of requests sent and not yet answered, so a busy program is not stopped as idle. */
  private outstanding = new Set<string | number>();
  private idle?: NodeJS.Timeout;
  closed = false;
  private why = '';
  readonly pid: number | undefined;

  constructor(
    private spec: StdioSpec,
    private hooks: {
      onNotify?: (method: string, params: any) => void;
      onClose?: (why: string) => void;
      /**
       * Raw mode (the MCP library drives the conversation): every message goes here as it is, and
       * request(), notify() and the built-in answers are not used. sendRaw() writes one message.
       */
      onRaw?: (msg: any) => void;
    } = {},
  ) {
    const env = { ...cleanEnv(), ...spec.env };
    const win = process.platform === 'win32';
    this.proc = spawn(expandHome(spec.command), spec.args.map(expandHome), {
      cwd: os.homedir(),
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
      // Its own process group, so a launcher (npx, uvx) and what it starts stop together.
      detached: !win,
      windowsHide: true,
      shell: win,
    });
    this.pid = this.proc.pid;
    live.add(this);
    stopAllOnExit();
    this.proc.stdout!.setEncoding('utf8');
    this.proc.stdout!.on('data', (d: string) => this.onData(d));
    this.proc.stderr!.setEncoding('utf8');
    this.proc.stderr!.on('data', (d: string) => {
      this.errTail = (this.errTail + d).slice(-ERR_TAIL);
    });
    this.proc.stdin!.on('error', () => {}); // the program closed its input; 'exit' reports it
    this.proc.on('error', (e: any) => {
      const msg =
        e?.code === 'ENOENT'
          ? `Sullam could not find the program "${spec.command}" on this computer. Install it, or give its full path.`
          : e?.code === 'EACCES'
          ? `"${spec.command}" is not a program this computer can start.`
          : `${spec.label} could not start: ${e?.message || e}`;
      this.end(msg);
    });
    this.proc.on('exit', (code, signal) => {
      // A local connector's last words may print the key it was started with: masked first.
      const tail = maskSecrets(this.errTail.trim().split('\n').slice(-4).join(' ').replace(/\s+/g, ' ')).slice(-400);
      this.end(this.why || `${spec.label} stopped${signal ? ` (${signal})` : code !== null ? ` (exit code ${code})` : ''}.${tail ? ` It said: ${tail}` : ''}`);
    });
    this.touch();
  }

  /** Why it ended, once it has. */
  get reason() {
    return this.why;
  }

  /** Last lines it printed on standard error (for a failed start). */
  get stderr() {
    return this.errTail;
  }

  private touch() {
    if (this.idle) clearTimeout(this.idle);
    this.idle = setTimeout(() => {
      if (!this.pending.size && !this.outstanding.size) this.close(`${this.spec.label} was idle and has been stopped; it starts again when needed.`);
      else this.touch();
    }, idleMs());
    this.idle.unref();
  }

  private onData(d: string) {
    this.buf += d;
    if (this.buf.length > MAX_LINE && !this.buf.includes('\n')) {
      this.close(`${this.spec.label} sent a message larger than ${MAX_LINE / 1024 / 1024} MB and was stopped.`);
      return;
    }
    let nl: number;
    while ((nl = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, nl).trim();
      this.buf = this.buf.slice(nl + 1);
      if (line) this.onMessage(line);
    }
  }

  private onMessage(line: string) {
    let m: any;
    try {
      m = JSON.parse(line);
    } catch {
      return; // a program that logs to standard output by mistake: not a message
    }
    if (!m || typeof m !== 'object') return;
    this.touch();
    if (this.hooks.onRaw) {
      if ('id' in m && !('method' in m)) this.outstanding.delete(m.id);
      this.hooks.onRaw(m);
      return;
    }
    if ('id' in m && m.id !== null && ('result' in m || 'error' in m) && !('method' in m)) {
      const p = this.pending.get(m.id);
      if (!p) return;
      this.pending.delete(m.id);
      clearTimeout(p.timer);
      p.off?.();
      if (m.error) p.reject(new FriendlyError(`${this.spec.label}: ${m.error.message || 'error'} (${m.error.code ?? '?'})`));
      else p.resolve(m.result);
      return;
    }
    if (typeof m.method === 'string' && 'id' in m && m.id !== null) {
      // A request from the program. Sullam answers ping and an empty folder list; it offers nothing else.
      if (m.method === 'ping') this.send({ jsonrpc: '2.0', id: m.id, result: {} });
      else if (m.method === 'roots/list') this.send({ jsonrpc: '2.0', id: m.id, result: { roots: [] } });
      else this.send({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: `Sullam does not offer ${m.method}.` } });
      return;
    }
    if (typeof m.method === 'string') this.hooks.onNotify?.(m.method, m.params);
  }

  private send(msg: any) {
    if (this.closed) throw new ConnGone(this.why || `${this.spec.label} is not running.`);
    this.proc.stdin!.write(JSON.stringify(msg) + '\n');
  }

  request(method: string, params: any, timeoutMs: number, signal?: AbortSignal): Promise<any> {
    if (this.closed) return Promise.reject(new ConnGone(this.why || `${this.spec.label} is not running.`));
    if (signal?.aborted) return Promise.reject(new FriendlyError('Stopped.'));
    const id = ++this.seq;
    this.touch();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        p.off?.();
        // Tell it to stop working on this one; the program keeps running for the next call.
        try {
          this.send({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: id, reason: 'timeout' } });
        } catch {
          /* gone */
        }
        reject(new FriendlyError(`${this.spec.label} did not answer within ${Math.round(timeoutMs / 1000)} s.`));
      }, timeoutMs);
      const p: Pending = { resolve, reject, timer };
      if (signal) {
        const onAbort = () => {
          if (!this.pending.delete(id)) return;
          clearTimeout(timer);
          try {
            this.send({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: id, reason: 'stopped' } });
          } catch {
            /* gone */
          }
          reject(new FriendlyError('Stopped.'));
        };
        signal.addEventListener('abort', onAbort, { once: true });
        p.off = () => signal.removeEventListener('abort', onAbort);
      }
      this.pending.set(id, p);
      try {
        this.send({ jsonrpc: '2.0', id, method, params: params ?? {} });
      } catch (e) {
        this.pending.delete(id);
        clearTimeout(timer);
        p.off?.();
        reject(e as Error);
      }
    });
  }

  /** Raw mode: writes one message as it is. */
  sendRaw(msg: any) {
    if (msg && typeof msg === 'object' && 'method' in msg && 'id' in msg && msg.id !== null) this.outstanding.add(msg.id);
    if (msg && typeof msg === 'object' && msg.method === 'notifications/cancelled') this.outstanding.delete(msg.params?.requestId);
    this.touch();
    this.send(msg);
  }

  notify(method: string, params?: any) {
    try {
      this.send(params === undefined ? { jsonrpc: '2.0', method } : { jsonrpc: '2.0', method, params });
    } catch {
      /* gone */
    }
  }

  kill(sig: NodeJS.Signals) {
    const pid = this.proc.pid;
    if (!pid) return;
    try {
      if (process.platform === 'win32') this.proc.kill(sig);
      else process.kill(-pid, sig);
    } catch {
      try {
        this.proc.kill(sig);
      } catch {
        /* already gone */
      }
    }
  }

  /** Stops the program: input closed, then TERM to its group, then KILL after 2 s. */
  close(why = `${this.spec.label} was stopped.`) {
    if (this.closed) return;
    this.why = why;
    try {
      this.proc.stdin!.end();
    } catch {
      /* closed */
    }
    this.kill('SIGTERM');
    const pid = this.proc.pid;
    setTimeout(() => {
      if (pid && this.proc.exitCode === null && this.proc.signalCode === null) this.kill('SIGKILL');
    }, 2000).unref();
    this.end(why);
  }

  private end(why: string) {
    if (this.closed) return;
    this.closed = true;
    this.why ||= why;
    live.delete(this);
    if (this.idle) clearTimeout(this.idle);
    for (const [, p] of this.pending) {
      clearTimeout(p.timer);
      p.off?.();
      p.reject(new ConnGone(this.why));
    }
    this.pending.clear();
    this.outstanding.clear();
    this.hooks.onClose?.(this.why);
    // A program that ended on its own may leave children (a launcher's server) behind.
    if (this.proc.exitCode !== null || this.proc.signalCode !== null) this.kill('SIGTERM');
  }
}
