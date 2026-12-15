// The private channel to the Sullam app for Mac (stage 14). Inside the app the server runs as an Electron
// utility process, not as the app's binary in "plain Node" mode: that mode is switched off in the packed
// app (the RunAsNode fuse), because any other program could start the signed app in it and borrow what
// macOS allowed Sullam. So the channel is Electron's parent port, and the server's own helpers (the local
// models, the voice) are started by the app on the server's behalf, each with a direct message port.
// Everywhere else (a server on a client's machines, development, the checks) helpers are plain forks.
// Only Node's own modules are imported here: the helpers load this file too.
import { fork } from 'node:child_process';
import crypto from 'node:crypto';

type Port = { on(ev: 'message' | 'close', fn: (e: { data: any }) => void): void; postMessage(m: unknown): void; start(): void; close(): void };
type ParentPort = { on(ev: 'message', fn: (e: { data: any; ports: Port[] }) => void): void; once(ev: 'message', fn: (e: { data: any; ports: Port[] }) => void): void; postMessage(m: unknown): void };
const parentPort = (process as any).parentPort as ParentPort | undefined;

/** Whether this server runs inside the Sullam app, with a channel to it. */
export const inApp = () => !!parentPort;

/** Sends a message to the app. Nothing happens outside the app. */
export function toApp(m: Record<string, unknown>) {
  parentPort?.postMessage(m);
}

let awake = false;
/** Whether the app was last told that work is running (for the checks). */
export const isAwake = () => awake;
/** Tells the app whether work is running, so it keeps the Mac from going to sleep meanwhile. Nothing happens outside the app. */
export function keepAwake(on: boolean) {
  if (on === awake) return;
  awake = on;
  toApp({ t: 'awake', on });
}

/** Listens to the app's messages (the ports a message carries come second). */
export function onApp(fn: (m: any, ports: Port[]) => void) {
  parentPort?.on('message', (e) => fn(e.data, e.ports || []));
}

// ---- helpers ----------------------------------------------------------------------------------------------

/** The helpers the app starts on request. The app keeps its own list of their files and never runs another. */
export type HelperKind = 'model' | 'voice';

export interface Helper {
  send(m: unknown, done?: (e: Error | null) => void): void;
  onMessage(fn: (m: any) => void): void;
  onExit(fn: (code: number | null, signal: string | null) => void): void;
  onStderr(fn: (text: string) => void): void;
  /** Stops it: SIGTERM, or SIGKILL when `hard`. */
  kill(hard?: boolean): void;
  readonly exited: boolean;
}

/** Starts one of the server's helpers: through the app when inside it, as a fork of this Node otherwise. */
export function startHelper(kind: HelperKind, file: string, env: Record<string, string>): Helper {
  return parentPort ? new AppHelper(kind, env) : forked(file, env);
}

function forked(file: string, env: Record<string, string>): Helper {
  // Same loader as the server (tsx), without watch mode or a debugger port.
  const execArgv = process.execArgv.filter((a, i, all) => !/^--(watch|inspect)/.test(a) && !/^--(watch|inspect)/.test(all[i - 1] || '-'));
  const c = fork(file, [], { env, execArgv, serialization: 'advanced', stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
  c.on('error', () => {});
  return {
    send(m, done) {
      try {
        c.send(m as any, (e) => done?.(e || null));
      } catch (e) {
        done?.(e as Error);
      }
    },
    onMessage: (fn) => void c.on('message', fn),
    onExit: (fn) => void c.on('exit', (code, signal) => fn(code, signal)),
    onStderr: (fn) => void c.stderr?.on('data', (b: Buffer) => fn(b.toString())),
    kill: (hard) => {
      if (c.exitCode === null && c.signalCode === null) c.kill(hard ? 'SIGKILL' : 'SIGTERM');
    },
    get exited() {
      return c.exitCode !== null || c.signalCode !== null;
    },
  };
}

const live = new Map<string, AppHelper>();
let listening = false;

class AppHelper implements Helper {
  private id = crypto.randomUUID();
  private port: Port | null = null;
  private queue: unknown[] = [];
  private msg: ((m: any) => void)[] = [];
  private exit: ((code: number | null, signal: string | null) => void)[] = [];
  private err: ((text: string) => void)[] = [];
  exited = false;

  constructor(kind: HelperKind, env: Record<string, string>) {
    if (!listening) {
      listening = true;
      onApp((m, ports) => {
        if (m?.t !== 'helper') return;
        const h = live.get(String(m.id));
        if (!h) return ports[0]?.close();
        if (m.op === 'port' && ports[0]) h.attach(ports[0]);
        else if (m.op === 'stderr') for (const f of h.err) f(String(m.text || ''));
        else if (m.op === 'exit') h.ended(typeof m.code === 'number' ? m.code : null);
      });
    }
    live.set(this.id, this);
    toApp({ t: 'helper', op: 'start', id: this.id, kind, env });
  }

  private attach(port: Port) {
    this.port = port;
    port.on('message', (e) => {
      for (const f of this.msg) f(e.data);
    });
    port.start();
    for (const m of this.queue.splice(0)) port.postMessage(m);
  }

  private ended(code: number | null) {
    if (this.exited) return;
    this.exited = true;
    live.delete(this.id);
    this.port?.close();
    for (const f of this.exit) f(code, null);
  }

  send(m: unknown, done?: (e: Error | null) => void) {
    if (this.exited) return void queueMicrotask(() => done?.(new Error('The helper has stopped.')));
    if (this.port) this.port.postMessage(m);
    else this.queue.push(m);
    if (done) queueMicrotask(() => done(null));
  }
  onMessage(fn: (m: any) => void) {
    this.msg.push(fn);
  }
  onExit(fn: (code: number | null, signal: string | null) => void) {
    this.exit.push(fn);
  }
  onStderr(fn: (text: string) => void) {
    this.err.push(fn);
  }
  kill(hard?: boolean) {
    if (!this.exited) toApp({ t: 'helper', op: 'kill', id: this.id, hard: !!hard });
  }
}

// ---- inside a helper --------------------------------------------------------------------------------------

/** A helper's line to the server: the message port the app handed over, or the fork's own channel. */
export function serverLink(): { send(m: unknown): void; on(fn: (m: any) => void): void; onGone(fn: () => void): void } {
  if (!parentPort) {
    return {
      send: (m) => void process.send?.(m as any),
      on: (fn) => void process.on('message', fn),
      onGone: (fn) => void process.on('disconnect', fn),
    };
  }
  let port: Port | null = null;
  const queue: unknown[] = [];
  const fns: ((m: any) => void)[] = [];
  const gone: (() => void)[] = [];
  parentPort.once('message', (e) => {
    port = e.ports?.[0] || null;
    if (!port) return;
    port.on('message', (ev) => {
      for (const f of fns) f(ev.data);
    });
    // The server's end closes when the server stops, however it stops.
    port.on('close', () => {
      for (const f of gone) f();
    });
    port.start();
    for (const m of queue.splice(0)) port.postMessage(m);
  });
  return {
    send: (m) => (port ? port.postMessage(m) : void queue.push(m)),
    on: (fn) => void fns.push(fn),
    onGone: (fn) => void gone.push(fn),
  };
}
