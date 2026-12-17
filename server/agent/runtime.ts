// The agent loop's shared state: a live job (Runtime), the hooks other features fill in, sharing the model slots, and publishing a job's steps.
// Split out of harness.ts (stage 6E), unchanged; harness.ts re-exports it.
import { ask } from '../providers/router.ts';
import type { RouteDecision } from '../providers/types.ts';
import { can, principals, type Rung, type User } from '../policy.ts';
import { config, type DataClass } from '../config.ts';
import { getSetting } from '../db.ts';
import { publish } from '../events.ts';
import { type AttachmentRow } from '../attachments/store.ts';
import * as S from './store.ts';
import * as T from './transcript.ts';
import { keepAwake } from '../parent.ts';

// Helpers (stage 3C): each is a job of its own that only reads, with a few turns and minutes, and the
// findings of all of them together are at most HELPER_CHARS characters in the asking job's view.
export const HELPER_TURNS = 8;
export const HELPER_MINUTES = 5;
export const HELPER_CHARS = 11_000;
/** Never given to a helper, whatever the asking job has: it reads, and does not plan, ask, remember or hand on. */
// Some of these count as reading for the ladder (they change nothing outside Sullam), yet each makes or
// sends something: a file, a reminder, a workflow, a draft in a review queue, a hand-over. Helpers only read.
export const HELPER_NEVER = new Set(['ask_person', 'update_plan', 'ask_helpers', 'remember', 'forget_memory', 'agent_journal', 'set_reminder', 'save_progress', 'hand_to_agent', 'create_agent', 'change_agent', 'read_attachment', 'load_skill', 'read_skill_file', 'propose_skill', 'browser_hand_over', 'create_file', 'schedule_task', 'run_code', 'desk_draft', 'command_check', 'command_stop']);

/** Today's date on this computer's clock, with the weekday and time zone: a morning brief at 01:00 in Dubai
 * is about the Dubai day, not the UTC one. */
export const localToday = (at = new Date()) => {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  const date = new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);
  return `${date}, a ${at.toLocaleDateString('en-GB', { weekday: 'long' })} (${zone} time)`;
};

/** Today's Umm al-Qura (Hijri) date, in the same time zone as localToday so both name the same day, in one fixed
 * English form: "2 Rajab 1448 AH (Umm al-Qura)". Empty when this Node has no Umm al-Qura calendar. */
export const hijriToday = (at = new Date(), timeZone?: string) => {
  const f = new Intl.DateTimeFormat('en-u-ca-islamic-umalqura-nu-latn', { timeZone, day: 'numeric', month: 'long', year: 'numeric' });
  if (f.resolvedOptions().calendar !== 'islamic-umalqura') return '';
  const parts = f.formatToParts(at);
  const of = (type: string) => parts.find((p) => p.type === type)?.value || '';
  return `${of('day')} ${of('month')} ${of('year')} AH (Umm al-Qura)`;
};

/** Where the person said they are (Settings → General), so "the weather" and "near me" mean there. */
export function placeLine(userId: string) {
  const place = String(getSetting<Record<string, any>>(`prefs:${userId}`, {})?.place || '')
    .replace(/[\r\n<>]/g, ' ')
    .trim()
    .slice(0, 80);
  return place ? ` The person is in ${place}: for anything local (weather, prices, opening hours, news, "near me") answer for there unless they name another place.` : '';
}

/** The person's answer length (Settings → General, stage 10): short is the default and needs no line; the rule itself is in prompt.ts. */
export type AnswerLength = 'short' | 'balanced' | 'detailed';
export const answerLength = (userId: string): AnswerLength => {
  const v = getSetting<Record<string, any>>(`prefs:${userId}`, {})?.answerLength;
  return v === 'balanced' || v === 'detailed' ? v : 'short';
};
export function lengthLine(userId: string): string[] {
  const l = answerLength(userId);
  if (l === 'balanced') return ['The person prefers balanced answers: the answer first, then the main details and reasons in a few short lines or bullets.'];
  if (l === 'detailed') return ['The person prefers detailed answers: after the answer, explain fully, with the reasons, steps and examples that help.'];
  return [];
}

// ---- hooks other features fill in --------------------------------------------------------------
/**
 * A tool call made for the model before it starts, when the request plainly needs it (the web feature:
 * a search for "today's price of …"). Its result is in the first request, so the model can answer at once.
 */
export interface FirstStepInput {
  user: User;
  prompt: string;
  /** The person switched on "Web" for this message. */
  web: boolean;
  /** The tools this job may use. */
  tools: string[];
}
/** title: what its step says, so the person sees it was not the model's own choice. */
export type FirstStep = (i: FirstStepInput) => { name: string; arguments: Record<string, unknown>; title?: { en: string; ar: string } } | null;

/**
 * How long a request from work nobody is watching waits (server/resident/reach.ts, from the person's
 * settings): `until` is when it lapses, or null when it waits for an answer however long that takes.
 */
export interface LapseClock {
  hours(userId: string): number;
  until(userId: string, from: Date): Date | null;
}
export let lapseClock: LapseClock | null = null;
export const setLapseClock = (c: LapseClock) => void (lapseClock = c);
/** Work nobody is watching: an agent's own run, a task in the background, a request from another system. */
export const unattended = (rt: Runtime) => !!rt.job.background || ['agent', 'mcp', 'a2a'].includes(rt.job.origin);
/** For the usage count: a chat the person is in is theirs; anything Sullam runs by itself is its own work. */
export const useOf = (rt: Runtime, what: string) => ({ userId: rt.job.user_id, source: (rt.job.origin === 'helper' ? !!rt.job.mandate?.helper?.you : rt.job.origin === 'chat' && !rt.job.background) ? ('you' as const) : ('own' as const), what });
/** The person asked for this themself a moment ago, so its requests may come through quiet hours. */
export const askedNow = (rt: Runtime) => rt.job.origin === 'chat' && Date.now() - Date.parse(rt.job.created_at) < 30 * 60_000;
export let firstStep: FirstStep | null = null;
export const setFirstStep = (fn: FirstStep) => void (firstStep = fn);


export interface DeskContext {
  name?: string;
  rung?: Rung; // the task's current rung
  prompt?: string | null; // desk rules and active lessons, added to the system prompt
  approver?: string | null; // principal who approves outside-facing actions for this desk (owner)
  viewers?: string[]; // principals who may watch the desk's jobs
  module?: string | null; // the module this desk works in; other modules' write tools are left out of its jobs
  member?: boolean; // false when the person asking is not on the desk
}
export type DeskResolver = (deskId: string, taskId: string | null, user: User) => DeskContext | null;
export let deskResolver: DeskResolver | null = null;
export function setDeskResolver(fn: DeskResolver) {
  deskResolver = fn;
}
export const deskCtx = (deskId: string | null | undefined, taskId: string | null | undefined, user: User) => (deskId && deskResolver ? deskResolver(deskId, taskId ?? null, user) : null);

/** What Sullam remembers about the person, as a block for the system prompt. Filled in by the memory feature. */
/** agentId: which of the person's agents the work runs as, so its own notes are read too (none: their first agent). */
/** opts.sharedOnly: only the notes shared with everyone, for work whose answer reaches other people (#834). */
/** opts.dataClass: the class of the work memory is read into; notes above it (or above the person's clearance) are left out. */
export type MemoryResolver = (user: User, request?: string, agentId?: string | null, hint?: unknown, opts?: { sharedOnly?: boolean; unattended?: boolean; dataClass?: DataClass; clearance?: string }) => string | null;
export let memoryResolver: MemoryResolver | null = null;
// Stage 4A: work that may take a moment (the local model's reading of the request), done once before
// the instructions are written; its result is handed to the resolver.
export type MemoryPrepare = (user: User, request: string, agentId?: string | null) => Promise<unknown>;
export let memoryPrepare: MemoryPrepare | null = null;
export function setMemoryResolver(fn: MemoryResolver, prepare?: MemoryPrepare) {
  memoryResolver = fn;
  memoryPrepare = prepare || null;
}

/** The project a conversation sits in (its instructions and files), as a block for the system prompt. Filled in by the projects feature. */
export type ProjectResolver = (threadId: string, user: User) => string | null;
export let projectResolver: ProjectResolver | null = null;
export function setProjectResolver(fn: ProjectResolver) {
  projectResolver = fn;
}

// ---- live runtime ---------------------------------------------------------------------------------
export class StopError extends Error {
  constructor(public by?: string) {
    super('Stopped');
  }
}
/** The job was dropped from under its own loop, as when the app closes: it must write nothing more. */
export class DeadError extends Error {
  constructor() {
    super('Dropped');
  }
}

export interface Runtime {
  job: S.JobRow;
  user: User;
  rung: Rung;
  dataClass: DataClass;
  abort: AbortController;
  waiters: Map<string, { resolve: (v: any) => void; reject: (e: any) => void }>;
  autoApprove: Set<string>;
  answers: Map<string, string>;
  desk: DeskContext | null;
  stoppedBy?: string;
  attachments: AttachmentRow[]; // attached to this message
  earlier: AttachmentRow[]; // attached earlier in the same conversation
  partial?: string; // the answer text streamed so far in the current turn
  partialTurn?: number; // the model turn that text belongs to
  listed?: string; // the job's status as the conversation's line in the list last said it
  waitingSince?: number; // when the job last started waiting for a person
  context?: string; // for a side chat: the conversation it is about, as the model is shown it
  resumable?: boolean; // where it stands is saved after every step, so it carries on after a restart
  dead?: boolean; // dropped from under its loop; see DeadError
  limit?: boolean; // the step limit ended the work with some of it left
  handoff?: string; // what the earlier part of this work left behind, when the person asked to continue
  model?: RouteDecision; // the model the latest turn ran on
  timing?: S.JobTiming; // how long the person waited, in ms from the moment they asked
  thought?: string; // what the model has thought so far in this turn, when it shows its thinking
  opening?: { callId: string; en: string; ar: string }; // the id of the call made before the model started, and what its step says
  ranAt?: number; // when the loop started (or picked up again) in this process
  waited?: number; // ms spent since then waiting for a person, which does not count against the time limit
  ended: Promise<void>; // settles when the job ends, however it ends
  markEnded: () => void;
  picked?: string | null; // the model the person chose for it, if any
  planDone?: number; // plan steps this job finished (a task that carries on alone must keep finishing some)
  raisedBy?: { en: string; ar: string; found?: string[]; where?: string }; // why the data class last went up, when Sullam found something (issue 73)
  events?: boolean; // what the model is shown is kept in the job's event log (transcript.ts)
  eventSeq?: number; // the number of the last event written
  memoryHint?: unknown; // memory's reading of the request, worked out once before the instructions (stage 4A)
  /** The answer is wholly the model's own, so an AI plan's process may be kept for the next message (stage 6G). */
  parkPlan?: boolean;
  /** Memory's block for this job (notes for the request, then the rules), read once when the job starts (stage 6G). */
  memoryText?: string | null;
  measure?: S.PromptMeasure; // sizes of the instructions' blocks and the tools, for the token measure only (stage 6A)
  offered?: Set<string>; // the tools this work was given: no other runs (stage 6C)
  deferred?: string[]; // of those, the ones listed in the instructions and run through call_tool (stage 6F)
}
export const live = new Map<string, Runtime>();
export const alive = (rt: Runtime) => {
  if (rt.dead) throw new DeadError();
};

export const isLive = (jobId: string) => live.has(jobId);
/** What a working job has written so far in this turn, for a page opened (or reloaded) mid-answer. */
export const partialText = (jobId: string) => live.get(jobId)?.partial || '';
/** The model turn that text belongs to, so the page can tell it from a turn it has already seen replaced. */
export const partialTurn = (jobId: string) => live.get(jobId)?.partialTurn ?? 0;

/** What a working job has thought so far in this turn, for a page opened mid-answer. */
export const partialThought = (jobId: string) => live.get(jobId)?.thought || '';

/** The person's own device says how long they waited from the tap on Send to the first words. Kept once. */
export function noteTap(jobId: string, ms: number) {
  if (!(ms >= 0 && ms < 3_600_000)) return;
  const rt = live.get(jobId);
  if (rt) {
    rt.timing ??= {};
    rt.timing.tap ??= Math.round(ms);
    return;
  }
  const job = S.getJob(jobId);
  if (!job?.usage || job.usage.timing?.tap != null) return;
  S.updateJob(jobId, { usage: { ...job.usage, timing: { ...(job.usage.timing || {}), tap: Math.round(ms) } } });
}

/** Thrown when a person already has as many jobs working as the installation allows, or the conversation is busy. */
export class BusyError extends Error {
  /** The same sentence in Arabic. The page picks by the reader's language, not by the account's. */
  ar?: string;
  /** A short code the page can act on, such as jobs-full. */
  code?: string;
  constructor(message: string, opts?: { ar?: string; code?: string }) {
    super(message);
    this.name = 'BusyError';
    this.ar = opts?.ar;
    this.code = opts?.code;
  }
}

/** Jobs this person has working right now; a job waiting for someone's answer does not count. */
export function activeJobsFor(userId: string) {
  let n = 0;
  // A helper is part of the work that asked for it, not a job of its own.
  for (const [id, rt] of live) if (rt.user.id === userId && rt.job.origin !== 'helper' && ['queued', 'running'].includes(S.getJob(id)?.status || '')) n++;
  return n;
}

export function waitFor<T>(rt: Runtime, key: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    if (rt.abort.signal.aborted) return reject(new StopError(rt.stoppedBy));
    const since = Date.now();
    rt.waitingSince = since;
    const back = () => (rt.waited = (rt.waited || 0) + (Date.now() - since));
    rt.waiters.set(key, { resolve: (v) => (back(), resolve(v)), reject: (e) => (back(), reject(e)) });
  });
}

// ---- sharing the models -----------------------------------------------------------------------------
// At most config.agentLoop.maxModelCalls model requests run at once, first come first served, so a busy
// hour does not flood a local model server or a vendor's rate limit. A job waiting for a person, or
// running a tool, holds no slot.
export let slots = 0;
export const slotQueue: (() => void)[] = [];
export async function takeSlot(signal: AbortSignal): Promise<() => void> {
  const max = config.agentLoop.maxModelCalls;
  if (max > 0 && slots >= max) {
    await new Promise<void>((resolve, reject) => {
      const go = () => {
        signal.removeEventListener('abort', stop);
        resolve();
      };
      const stop = () => {
        const i = slotQueue.indexOf(go);
        if (i >= 0) slotQueue.splice(i, 1);
        reject(new StopError());
      };
      if (signal.aborted) return reject(new StopError());
      slotQueue.push(go);
      signal.addEventListener('abort', stop, { once: true });
    });
  } else slots++;
  let freed = false;
  return () => {
    if (freed) return;
    freed = true;
    const next = slotQueue.shift();
    if (next) next(); // the slot passes straight to the next in line
    else slots--;
  };
}
/** Model requests running now and jobs in line for one (Admin and health checks). */
export const modelLoad = () => ({ running: slots, queued: slotQueue.length, max: config.agentLoop.maxModelCalls });

export const pause = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal.aborted) return reject(new StopError());
    const stop = () => {
      clearTimeout(t);
      reject(new StopError());
    };
    const t = setTimeout(() => {
      signal.removeEventListener('abort', stop);
      resolve();
    }, ms);
    signal.addEventListener('abort', stop, { once: true });
  });

// ---- events -----------------------------------------------------------------------------------------
export function jobBrief(j: S.JobRow) {
  return {
    id: j.id,
    title: j.title,
    status: j.status,
    origin: j.origin,
    desk_id: j.desk_id,
    task_id: j.task_id,
    thread_id: j.thread_id,
    user_id: j.user_id,
    rung: j.rung,
    data_class: j.data_class,
    alias: j.alias,
    plan: j.plan,
    error: j.error,
    created_at: j.created_at,
    started_at: j.started_at,
    ended_at: j.ended_at,
    tokens_in: j.tokens_in,
    tokens_out: j.tokens_out,
    tokens_cached: j.tokens_cached || 0,
    usage: j.usage
      ? { saver: j.usage.saver, sent: j.usage.sent, full: j.usage.full, reused: j.usage.reused, turns: j.usage.turns.length, est: j.usage.turns.some((t) => t.est), ...(j.usage.timing ? { timing: j.usage.timing } : {}) }
      : null,
  };
}

/**
 * Says how a job stands now: to its own page and its conversation always; to the person's lists (the
 * sidebar, Activity, the agent's status) only when it changed something those show. `counters`: the
 * change was only the token counts that every model turn updates.
 */
export function emitJob(rt: Runtime, counters = false) {
  const b = jobBrief(rt.job);
  publish(`job:${rt.job.id}`, 'job.updated', b);
  // A helper shows inside the work that asked for it, not in the person's list of work.
  if (rt.job.origin !== 'helper' && !counters) publish(`user:${rt.job.user_id}`, 'job.updated', b);
  if (rt.job.thread_id) publish(`thread:${rt.job.thread_id}`, 'job.updated', b);
  // Started, waiting, finished: the conversation's line in the list shows it (thread.row).
  if (rt.job.thread_id && rt.job.origin !== 'helper' && rt.listed !== rt.job.status) {
    rt.listed = rt.job.status;
    S.rowChanged(rt.job.thread_id);
  }
}

// What every model turn updates: the job's own page shows them, no list does.
const COUNTERS = new Set<string>(['tokens_in', 'tokens_out', 'tokens_cached', 'usage']);

export function setJob(rt: Runtime, patch: Partial<S.JobRow>) {
  alive(rt);
  rt.job = S.updateJob(rt.job.id, patch);
  emitJob(rt, Object.keys(patch).every((k) => COUNTERS.has(k)));
  if (patch.status) syncAwake();
}

/**
 * While work runs, the Sullam app keeps the Mac from going to sleep on its own (the screen may still turn
 * off), so long work, the phone's view of it and its answer are not cut off. Work waiting for a person
 * does not hold it.
 */
export function syncAwake() {
  let on = false;
  for (const r of live.values())
    if (!r.dead && (r.job.status === 'running' || r.job.status === 'queued')) {
      on = true;
      break;
    }
  keepAwake(on);
}

export function addStep(rt: Runtime, s: Parameters<typeof S.insertStep>[0] extends infer P ? Omit<P & object, 'jobId'> : never) {
  alive(rt);
  const row = S.insertStep({ ...(s as any), jobId: rt.job.id });
  publish(`job:${rt.job.id}`, 'job.step', row);
  return row;
}
export function editStep(rt: Runtime, id: string, patch: Parameters<typeof S.updateStep>[1]) {
  alive(rt);
  const row = S.updateStep(id, patch);
  if (row) publish(`job:${rt.job.id}`, 'job.step', row);
  return row;
}

export function advancePlan(rt: Runtime, all = false) {
  const plan = rt.job.plan;
  if (!plan?.steps?.length) return;
  const steps = plan.steps.map((s) => ({ ...s }));
  if (all) steps.forEach((s) => (s.status = 'done'));
  else {
    const i = steps.findIndex((s) => s.status === 'active');
    if (i < 0 || i >= steps.length - 1) return; // the last step finishes with the job
    steps[i].status = 'done';
    steps[i + 1].status = 'active';
    rt.planDone = (rt.planDone || 0) + 1;
  }
  setJob(rt, { plan: { ...plan, steps } });
}

