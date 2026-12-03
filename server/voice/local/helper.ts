// Starts, talks to and stops the voice helper (voiceChild.ts). One helper serves every call on this
// computer; it loads the models once (a few seconds, about a gigabyte) and stops ten minutes after the
// last call ends, so the memory goes back to the system.
import { fileURLToPath } from 'node:url';
import { uid } from '../../db.ts';
import { startHelper, type Helper } from '../../parent.ts';
import type { VoiceModelDirs } from './models.ts';

const CHILD = fileURLToPath(new URL('./voiceChild.ts', import.meta.url));
// The helper needs only these: never the server's keys, secrets or database settings.
const ENV_KEEP = ['PATH', 'HOME', 'TMPDIR', 'TEMP', 'TMP', 'LANG', 'NODE_ENV', 'TSX_TSCONFIG_PATH'];
const IDLE_MS = Number(process.env.SULLAM_VOICE_IDLE_MS || 10 * 60_000);

export interface LoadInfo {
  ms: number;
  mb: number;
  /** Pocket's sample rate. */
  rate: number;
}
export interface EarEvents {
  /** Someone started or stopped speaking (the voice activity detector). */
  speech(on: boolean): void;
  /** The words so far, while they are being said. */
  partial(text: string): void;
  /** They have finished their turn; empty when it was only noise. */
  turn(text: string): void;
  error(message: string): void;
}
export interface SpeechEvents {
  pcm(pcm: Int16Array, rate: number): void;
  /** Done (ok), or stopped, or failed. `first` is how long the first sound took, in ms. */
  said(r: { ok: boolean; first?: number | null; ms?: number; error?: string }): void;
}

class VoiceHelper {
  private child: Helper | null = null;
  private loading: Promise<LoadInfo> | null = null;
  private loaded: ((v: LoadInfo) => void) | null = null;
  private failed: ((e: Error) => void) | null = null;
  private ears = new Map<string, EarEvents>();
  private speeches = new Map<string, SpeechEvents>();
  private idle: ReturnType<typeof setTimeout> | undefined;
  private stderr = '';

  get running() {
    return !!this.child;
  }

  /** Starts the helper and loads the models, once; later callers share the same wait. */
  ensure(dirs: VoiceModelDirs): Promise<LoadInfo> {
    clearTimeout(this.idle);
    if (this.loading) return this.loading;
    const env: Record<string, string> = {};
    for (const k of ENV_KEEP) if (process.env[k]) env[k] = process.env[k]!;
    const c = startHelper('voice', CHILD, env);
    this.child = c;
    this.stderr = '';
    c.onStderr((t) => (this.stderr = (this.stderr + t).slice(-4000)));
    this.loading = new Promise<LoadInfo>((resolve, reject) => {
      this.loaded = resolve;
      this.failed = reject;
    });
    // Nothing waits on a failed load but the caller of ensure(), which sees the rejection itself.
    this.loading.catch(() => {});
    c.onMessage((m: any) => this.onMessage(m));
    c.onExit((code, signal) => {
      if (this.child !== c) return;
      const why = this.stderr.split('\n').find((l) => /error/i.test(l) && !/libc\+\+abi|mutex lock failed/.test(l));
      const msg = `The voice helper stopped (${signal || `exit ${code}`})${why ? `: ${why.trim().slice(0, 200)}` : ''}.`;
      this.failed?.(new Error(msg));
      for (const e of this.ears.values()) e.error(msg);
      for (const s of this.speeches.values()) s.said({ ok: false, error: msg });
      this.ears.clear();
      this.speeches.clear();
      this.child = null;
      this.loading = null;
    });
    c.send({ t: 'load', dirs });
    return this.loading;
  }

  private onMessage(m: any) {
    if (!m || typeof m !== 'object') return;
    if (m.t === 'loaded') {
      this.loaded?.({ ms: m.ms, mb: m.mb, rate: m.rate });
      this.loaded = this.failed = null;
    } else if (m.t === 'speech') this.ears.get(m.sid)?.speech(!!m.on);
    else if (m.t === 'partial') this.ears.get(m.sid)?.partial(String(m.text || ''));
    else if (m.t === 'turn') this.ears.get(m.sid)?.turn(String(m.text || ''));
    else if (m.t === 'pcm') this.speeches.get(m.rid)?.pcm(m.pcm, m.rate);
    else if (m.t === 'said') {
      const s = this.speeches.get(m.rid);
      this.speeches.delete(m.rid);
      s?.said({ ok: !!m.ok, first: m.first, ms: m.ms, error: m.error });
    } else if (m.t === 'error') {
      if (!this.loaded && !m.sid) return;
      if (m.during === 'load') {
        this.failed?.(new Error(m.message));
        this.stop();
      } else if (m.sid) this.ears.get(m.sid)?.error(String(m.message || 'The voice helper failed.'));
    }
  }

  open(sid: string, events: EarEvents) {
    clearTimeout(this.idle);
    this.ears.set(sid, events);
    this.child?.send({ t: 'open', sid });
  }
  close(sid: string) {
    this.ears.delete(sid);
    this.child?.send({ t: 'close', sid });
    this.release();
  }
  /** Nothing is listening: stop after a while, unless a call starts first. */
  release() {
    if (this.ears.size || !this.child) return;
    clearTimeout(this.idle);
    this.idle = setTimeout(() => this.stop(), IDLE_MS);
    this.idle.unref?.();
  }
  audio(sid: string, pcm: Int16Array) {
    if (this.ears.has(sid)) this.child?.send({ t: 'audio', sid, pcm });
  }
  /** Sullam is speaking: the helper listens with a stricter ear, since its own voice can come back. */
  echo(sid: string, on: boolean) {
    this.child?.send({ t: 'echo', sid, on });
  }
  /** English speech from Pocket, in pieces as it is made. Returns the request's id, for hush(). */
  say(sid: string, text: string, voice: string, events: SpeechEvents): string {
    const rid = uid('say_');
    if (!this.child) {
      queueMicrotask(() => events.said({ ok: false, error: 'The voice helper is not running.' }));
      return rid;
    }
    this.speeches.set(rid, events);
    this.child.send({ t: 'say', sid, rid, text, voice });
    return rid;
  }
  hush(rids: string[]) {
    const live = rids.filter((r) => this.speeches.has(r));
    if (live.length) this.child?.send({ t: 'hush', rids: live });
  }

  stop() {
    clearTimeout(this.idle);
    const c = this.child;
    this.child = null;
    this.loading = null;
    this.ears.clear();
    this.speeches.clear();
    // Its exit is not reported: this.child is no longer it.
    if (c) c.kill();
  }
}

export const voiceHelper = new VoiceHelper();
