// Starts, talks to and stops the helper process that runs local AI models (modelChild.ts). Each
// ModelHost is one helper: "speech" stops after a few idle minutes so Whisper's memory goes back
// to the system; "search" stays up while a local embedding model serves every search.
import { fileURLToPath } from 'node:url';
import { config } from '../config.ts';
import { startHelper, type Helper } from '../parent.ts';

const CHILD = fileURLToPath(new URL('./modelChild.ts', import.meta.url));
const hosts = new Set<ModelHost>();
// The helper needs only these: never the server's keys, secrets or database settings.
const ENV_KEEP = ['PATH', 'HOME', 'TMPDIR', 'TEMP', 'TMP', 'LANG', 'NODE_ENV', 'OMP_NUM_THREADS', 'TSX_TSCONFIG_PATH'];

interface Pending {
  resolve: (v: any) => void;
  reject: (e: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export class ModelHost {
  private child: Helper | null = null;
  private seq = 0;
  private pending = new Map<number, Pending>();
  private idle: ReturnType<typeof setTimeout> | undefined;
  private stderr = '';

  constructor(
    readonly name: string,
    private idleMs: number, // 0: stay up until stopped
  ) {
    hosts.add(this);
  }

  get running() {
    return !!this.child;
  }

  private start(): Helper {
    const env: Record<string, string> = { SULLAM_MODELS_DIR: config.modelsDir };
    for (const k of ENV_KEEP) if (process.env[k]) env[k] = process.env[k]!;
    const c = startHelper('model', CHILD, env);
    this.stderr = '';
    c.onStderr((t) => (this.stderr = (this.stderr + t).slice(-4000)));
    c.onMessage((m: any) => {
      const p = m && typeof m.id === 'number' ? this.pending.get(m.id) : undefined;
      if (!p) return;
      this.pending.delete(m.id);
      clearTimeout(p.timer);
      if (m.ok) p.resolve(m.result);
      else p.reject(new Error(m.error));
      this.arm();
    });
    c.onExit((code, signal) => {
      if (this.child === c) this.child = null;
      const why = this.stderr.split('\n').find((l) => /error/i.test(l) && !/libc\+\+abi|mutex lock failed/.test(l));
      for (const [id, p] of this.pending) {
        clearTimeout(p.timer);
        p.reject(new Error(`The local model helper stopped (${signal || `exit ${code}`})${why ? `: ${why.trim().slice(0, 200)}` : ''}. It starts again on the next request.`));
        this.pending.delete(id);
      }
    });
    this.child = c;
    return c;
  }

  /** Runs one operation in the helper, starting it if needed. */
  call<T = any>(op: string, args: any, timeoutMs = 600_000): Promise<T> {
    const c = this.child || this.start();
    clearTimeout(this.idle);
    const id = ++this.seq;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`The local model did not answer within ${Math.round(timeoutMs / 1000)} s, so its helper was restarted.`));
        this.stop();
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      c.send({ id, op, args }, (e) => {
        if (!e) return;
        this.pending.delete(id);
        clearTimeout(timer);
        reject(e);
      });
    });
  }

  private arm() {
    clearTimeout(this.idle);
    if (!this.idleMs || this.pending.size || !this.child) return;
    this.idle = setTimeout(() => this.stop(), this.idleMs);
    this.idle.unref?.();
  }

  /** Stops the helper at once. SIGKILL: the ONNX runtime can crash in its own clean-up otherwise. */
  stop() {
    clearTimeout(this.idle);
    const c = this.child;
    this.child = null;
    if (c && !c.exited) c.kill(true);
  }
}

export function stopModelHelpers() {
  for (const h of hosts) h.stop();
}
process.on('exit', stopModelHelpers);
