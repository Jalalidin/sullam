// The call in progress. One at a time, kept outside React so it carries on while the person moves
// between pages; the call bar (CallBar.tsx) shows it.
import { errorText } from '../lib/errors.ts';
import { useSyncExternalStore } from 'react';
import { api, hub, type BusEvent } from '../lib/api.ts';
import { navigate } from '../lib/router.tsx';
import { onPhone } from '../lib/api.ts';
import { cue, type CallAudio } from './audio.ts';
import { MicError, openMic, type Mic } from './capture.ts';
import { cuesFor, type Cue } from './cues.ts';
import { Player } from './player.ts';
import { startLive } from './providers/gemini.ts';
import { startLocal } from './providers/local.ts';
import { startStream } from './providers/stream.ts';
import { startXai } from './providers/xai.ts';
import { chatOnlyBody } from '../shell/workMode.ts';

/** Fired on the window to ask the main message box to start a call (Home's address, the menu-bar icon). */
export const TALK_EVENT = 'sullam:talk';

export type CallStatus = 'idle' | 'connecting' | 'listening' | 'thinking' | 'speaking';
export type CallProblem = 'mic-denied' | 'mic-missing' | 'mic-unsupported' | 'mic-failed' | 'mic-timeout' | 'mic-silent' | 'off' | 'none' | 'no-local' | 'held' | 'lost' | 'failed' | 'reload';

// A page keeps the security rule it was opened with (server/app.ts). A voice service switched on after
// that is not in it yet: the browser refuses the connection and says so with this event. The call then
// says that one reload is needed, instead of failing with a reason that explains nothing.
let blockedAt = 0;
if (typeof document !== 'undefined') {
  document.addEventListener('securitypolicyviolation', (e) => {
    if (e.effectiveDirective === 'connect-src' && /^wss?:/i.test(e.blockedURI || '')) blockedAt = Date.now();
  });
}
const ruleIsStale = () => Date.now() - blockedAt < 30_000;

export interface CallState {
  status: CallStatus;
  engine: 'local' | 'gemini' | 'xai' | null;
  /** What the assistant calls itself. */
  name: string;
  muted: boolean;
  /** What the person is saying, as far as it has been heard. */
  heard: string;
  /** What the assistant is saying. */
  said: string;
  /** The step the task is on. */
  work: string;
  workAr: string;
  /** The task has stopped for the person: only the screen can answer it. */
  waiting: 'approval' | 'question' | null;
  threadId: string | null;
  jobId: string | null;
  /** Why the call could not start or carry on. */
  problem: CallProblem | null;
  detail: string;
  /** Something worth knowing that did not end the call. */
  note: string;
  /** Why the realtime voice is not being used in this call; empty when it is, or was never asked for. */
  fellBack: string;
  /** A call on the basic voice: the natural one is on its way by itself ('coming'), or can be fetched ('get'). */
  basic: '' | 'coming' | 'get';
  startedAt: number;
  /** A reply to what the person just said is on its way (not yet speaking): the presence shows it thinking. */
  pending: boolean;
  /** The phone put the app away (or a phone call came in): nothing is heard until it is back. */
  paused: boolean;
  /** Back from being away, but the phone would not restart the sound without a tap. */
  needsTap: boolean;
  /** While connecting: macOS is showing its question about the microphone. */
  asking: boolean;
}

export interface Session {
  callId: string;
  engine: 'local' | 'gemini' | 'xai';
  name: string;
  cutIn: boolean;
  speech?: 'system' | 'page';
  /** ceiling: the highest data class the realtime service may receive; an answer above it stays on screen. */
  /** kind: which realtime service; session (Grok) is sent by the page as its first message. */
  live?: { kind?: 'gemini' | 'xai'; url: string; model: string; ceiling?: string; token: string; expiresAt: string; session?: unknown } | null;
  canFallBack?: boolean;
  /** A call on this computer run by the server with the open-source voice (providers/stream.ts). */
  stream?: boolean;
  note?: string;
  /** The realtime voices the server passed over at the start: a later fallback never asks them again. */
  passedOver?: ('gemini' | 'xai')[];
  /** The basic voice on this computer: where the natural one stands. */
  basic?: 'coming' | 'get';
}

export interface JobEvents {
  step?(row: any): void;
  delta?(turn: number, text: string): void;
  approval?(row: any): void;
  question?(row: any): void;
  decided?(): void;
  done?(brief: any): void;
}

/** What an engine is given to run a call with. */
export interface CallCtx {
  session: Session;
  player: Player;
  /** The language of the menus, used until the person's own speech says otherwise. */
  lang: 'en' | 'ar';
  aliasId: string | null;
  get(): CallState;
  set(patch: Partial<CallState>): void;
  /** The microphone's loudness, 0..1. */
  level(v: number): void;
  /** The call now has a conversation: remember it and, from Home, open it. */
  thread(id: string | null | undefined): void;
  watch(jobId: string, on: JobEvents): () => void;
  fail(problem: CallProblem, detail?: string): void;
  /** The realtime voice cannot be reached: carry on with the voice on this computer. */
  fallBack(note: string): void;
}

export interface Engine {
  samples(s: Float32Array): void;
  /** Something typed during the call: answered out loud, like something said. */
  text?(t: string): void;
  mute(on: boolean): void;
  /** Stop speaking now. */
  interrupt(): void;
  /** May hand back work that has to finish before the server is told the call is over. */
  stop(): void | Promise<unknown>;
}

const IDLE: CallState = { status: 'idle', engine: null, name: 'Sullam', muted: false, heard: '', said: '', work: '', workAr: '', waiting: null, threadId: null, jobId: null, problem: null, detail: '', note: '', fellBack: '', basic: '', startedAt: 0, pending: false, paused: false, needsTap: false, asking: false };
let state: CallState = IDLE;
const subs = new Set<() => void>();
const set = (patch: Partial<CallState>) => {
  state = { ...state, ...patch };
  for (const fn of subs) fn();
};

let mic: Mic | null = null;
let engine: Engine | null = null;
let player: Player | null = null;
/** The call's sound, made inside the tap that started it (audio.ts); null when started without one. */
let audio: CallAudio | null = null;
let beat: number | null = null;
let session: Session | null = null;
let ctx: CallCtx | null = null;
let micLevel = 0;
/** Changes with every call, so work left over from an ended call cannot touch the next one. */
let gen = 0;
/** The realtime voices that did not connect in the call in progress: the server passes over them. */
let failed: ('gemini' | 'xai')[] = [];

function watch(jobId: string, on: JobEvents) {
  return hub.subscribe({
    topics: [`job:${jobId}`],
    fn: (ev: BusEvent) => {
      if (ev.type === 'job.step') on.step?.(ev.data);
      else if (ev.type === 'job.delta') on.delta?.(ev.data?.turn ?? 0, String(ev.data?.delta || ''));
      else if (ev.type === 'approval.requested') on.approval?.(ev.data);
      else if (ev.type === 'question.asked') on.question?.(ev.data);
      else if (ev.type === 'approval.decided' || ev.type === 'question.answered') on.decided?.();
      else if (ev.type === 'job.done') on.done?.(ev.data);
    },
  });
}

/** Ends the call's machinery. `ending` is the cue to give first, while the call still has its sound. */
function teardown(ending?: Cue) {
  gen += 1;
  const last = engine?.stop();
  engine = null;
  mic?.stop();
  mic = null;
  player?.close();
  player = null;
  if (ending) cue(audio, ending);
  audio?.release();
  audio = null;
  if (beat) window.clearInterval(beat);
  beat = null;
  ctx = null;
  micLevel = 0;
  const id = session?.callId;
  session = null;
  if (id)
    void Promise.resolve(last)
      .catch(() => {})
      .then(() => api('voice/end', { body: { callId: id } }))
      .catch(() => {});
}

function begin(s: Session, my: number, opts: { aliasId: string | null; lang: 'en' | 'ar' }) {
  session = s;
  const c: CallCtx = {
    session: s,
    player: player!,
    lang: opts.lang,
    aliasId: opts.aliasId,
    get: () => state,
    set: (p) => my === gen && set(p),
    level: (v) => {
      if (my === gen) micLevel = v;
    },
    thread: (id) => {
      if (my !== gen || !id || state.threadId === id) return;
      set({ threadId: id });
      void api('voice/thread', { body: { callId: s.callId, threadId: id } }).catch(() => {});
      // Started from Home: show the conversation the call is writing.
      const at = location.hash.replace(/^#/, '') || '/';
      if (at === '/' || at.startsWith('/?')) navigate(`/chat/${id}`);
    },
    watch,
    fail: (problem, detail = '') => {
      if (my !== gen) return;
      teardown('problem');
      set({ ...IDLE, problem: ruleIsStale() ? 'reload' : problem, detail });
    },
    fallBack: (note) => {
      if (my !== gen) return;
      // Not a fault of the service: this page is older than the setting that allows it.
      if (ruleIsStale()) return c.fail('reload');
      engine?.stop();
      engine = null;
      // Every realtime voice that did not connect in this call is passed over: on Automatic the server names the
      // other realtime voice if there is one, otherwise the voice on this computer.
      if (s.engine !== 'local' && !failed.includes(s.engine)) failed.push(s.engine);
      api<Session>('voice/session', { body: { callId: s.callId, skip: failed, engine: 'local', lang: opts.lang } }).then(
        (next) => {
          if (my !== gen) return;
          set({ engine: next.engine, fellBack: note || next.note || 'The realtime voice did not connect.' });
          begin({ ...next, note: '' }, my, opts);
        },
        () => c.fail('lost', note),
      );
    },
  };
  ctx = c;
  set({ engine: s.engine, name: s.name || 'Sullam', fellBack: s.note || state.fellBack, basic: s.engine === 'local' && !s.stream ? s.basic || '' : '' });
  engine = s.engine === 'xai' ? startXai(c) : s.engine === 'gemini' ? startLive(c) : s.stream ? startStream(c) : startLocal(c);
  engine.mute(state.muted);
  // The server ends a call nobody has heard from for two minutes: a phone can close a page without
  // saying so, and the call must not stay open on the Mac.
  if (beat) window.clearInterval(beat);
  beat = window.setInterval(() => {
    if (my === gen && session) void api('voice/beat', { body: { callId: session.callId } }).catch(() => {});
  }, 30_000);
}

/** The cues of the call's moments (cues.ts): the line is up, Sullam heard you, work needs you, muted. */
let lastSeen: CallState = IDLE;
subs.add(() => {
  for (const k of cuesFor(lastSeen, state)) cue(audio, k);
  lastSeen = state;
});

export const call = {
  get: () => state,
  subscribe(fn: () => void) {
    subs.add(fn);
    return () => {
      subs.delete(fn);
    };
  },
  /** Loudness for the meter: the assistant's voice while it speaks, the microphone otherwise. */
  level: () => (state.status === 'speaking' ? player?.level() || 0 : state.muted ? 0 : micLevel),

  async start(opts: { threadId?: string | null; aliasId?: string | null; lang?: 'en' | 'ar'; audio?: CallAudio | null } = {}) {
    if (state.status !== 'idle') {
      opts.audio?.release();
      return;
    }
    const my = ++gen;
    failed = [];
    audio = opts.audio || null;
    set({ ...IDLE, status: 'connecting', threadId: opts.threadId || null, startedAt: Date.now() });
    // The microphone and the call open together, so the first words are heard as soon as the line is up.
    // Sound that arrives before the engine exists is kept and handed over to it.
    let early: Float32Array[] = [];
    let earlyLen = 0;
    const micOpen = openMic((s) => {
      // While the app is away nothing is sent: the person is not there to be heard.
      if (state.paused) return;
      if (engine) return engine.samples(s);
      if (!early) return;
      early.push(s.slice());
      earlyLen += s.length;
      while (earlyLen > 16_000 * 4 && early.length > 1) earlyLen -= early.shift()!.length;
    }, {
      ctx: audio?.ctx,
      onAsking: () => my === gen && set({ asking: true }),
      // Nothing but silence from the start: macOS is blocking the microphone without saying so, or it is muted.
      onSilent: () => {
        if (my !== gen || state.muted || state.paused) return;
        teardown('problem');
        set({ ...IDLE, problem: 'mic-silent' });
      },
    });
    const sessionOpen = api<Session>('voice/session', { body: { threadId: opts.threadId || null, lang: opts.lang || 'en', ...chatOnlyBody() } });
    const [m, s] = await Promise.allSettled([micOpen, sessionOpen]);
    if (m.status === 'fulfilled') mic = m.value;
    if (my === gen && state.asking) set({ asking: false });
    const callId = s.status === 'fulfilled' ? s.value.callId : null;
    if (my !== gen) {
      if (m.status === 'fulfilled') m.value.stop();
      if (callId) void api('voice/end', { body: { callId } }).catch(() => {});
      return;
    }
    if (m.status === 'rejected') {
      // The microphone was refused: the call the server opened is closed again.
      if (callId) void api('voice/end', { body: { callId } }).catch(() => {});
      const e = m.reason;
      const kind = e instanceof MicError ? e.kind : 'failed';
      // The sound made in the tap is let go too: the screen may sleep again and the iPhone app's call ends.
      teardown('problem');
      return set({ ...IDLE, problem: `mic-${kind}` as CallProblem });
    }
    if (s.status === 'rejected') {
      const e = s.reason;
      const reason = (e as any)?.data?.reason;
      teardown('problem');
      return set({ ...IDLE, problem: reason === 'none' || reason === 'no-local' || reason === 'held' ? reason : (e as any)?.status === 409 ? 'off' : 'failed', detail: errorText(e) });
    }
    player = new Player(audio?.ctx);
    failed = [...(s.value.passedOver || [])];
    begin(s.value, my, { aliasId: opts.aliasId || null, lang: opts.lang || 'en' });
    const kept = early;
    early = null as unknown as Float32Array[];
    for (const f of kept) engine?.samples(f);
  },

  end() {
    if (state.status === 'idle') return;
    teardown('end');
    set(IDLE);
  },
  /** Clear the message a failed call left behind. */
  dismiss() {
    if (state.status === 'idle') set(IDLE);
  },
  toggleMute() {
    if (state.status === 'idle') return;
    const muted = !state.muted;
    set({ muted });
    engine?.mute(muted);
  },
  interrupt() {
    engine?.interrupt();
  },
  /** Something typed during the call. Engines that cannot take text leave it to the message box. */
  say(text: string) {
    const t = text.trim();
    if (!t || state.status === 'idle' || !engine?.text) return false;
    engine.text(t);
    return true;
  },
  /** The analysers the presence reads (signal.ts): the person's voice and Sullam's. */
  analysers() {
    return {
      mic: mic ? { node: mic.analyser, rate: mic.rate } : null,
      out: player?.analyser() || null,
    };
  },
  /** Back from being away: start the sound again (from a tap when the phone insists on one). */
  resume() {
    if (state.status === 'idle') return;
    const c = audio?.ctx;
    if (c && c.state !== 'running') void c.resume().catch(() => {});
    audio?.keepAwake();
    set({ paused: false, needsTap: false });
  },
};

// ---- the phone puts the app away ------------------------------------------------------------------------------
// iOS stops a page's sound soon after the app goes to the background and does not always say so. On the
// phone the call pauses (nothing is heard or sent), and resumes when the app is back; away for more than
// two minutes, the call ends. The Mac's window keeps talking when it is behind other windows, as before.
let awayAt = 0;
if (typeof document !== 'undefined')
  document.addEventListener('visibilitychange', () => {
    if (state.status === 'idle' || !onPhone()) return;
    if (document.visibilityState === 'hidden') {
      awayAt = Date.now();
      player?.stop();
      set({ paused: true });
      return;
    }
    if (Date.now() - awayAt > 120_000) return call.end();
    const c = audio?.ctx;
    if (c && c.state !== 'running') void c.resume().catch(() => {});
    audio?.keepAwake();
    // If the phone will not restart the sound by itself, the call asks for one tap.
    window.setTimeout(() => {
      if (state.status === 'idle') return;
      const running = !audio || audio.ctx.state === 'running';
      set({ paused: !running, needsTap: !running });
    }, 300);
  });

/** The page is going away: tell the server the call is over (a plain request would be cut off). */
if (typeof window !== 'undefined')
  window.addEventListener('pagehide', () => {
    if (!session) return;
    try {
      navigator.sendBeacon('/api/voice/end', new Blob([JSON.stringify({ callId: session.callId })], { type: 'application/json' }));
    } catch {
      /* the server clears a silent call later */
    }
  });

export const useCall = () => useSyncExternalStore(call.subscribe, call.get, call.get);

// How many message boxes on the page are showing the call themselves; the floating bar stays away while one does.
let docks = 0;
const dockSubs = new Set<() => void>();
export function dockCall() {
  docks += 1;
  for (const fn of dockSubs) fn();
  return () => {
    docks -= 1;
    for (const fn of dockSubs) fn();
  };
}
export const useCallDocked = () =>
  useSyncExternalStore(
    (fn) => {
      dockSubs.add(fn);
      return () => {
        dockSubs.delete(fn);
      };
    },
    () => docks > 0,
    () => false,
  );
