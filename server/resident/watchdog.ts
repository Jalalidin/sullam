// The watchdog: every minute it looks at the work in hand and steps in when something is wrong. It closes
// tickets whose job ended, starts work cut off by a restart once more, stops work that ran over its time,
// that made no progress for STALL minutes, or that keeps repeating the same step. Each time it steps in,
// the ticket says why and the activity record says so too.
import { haltJob, isLive, partialText } from '../agent/harness.ts';
import * as A from '../agent/store.ts';
import { record } from '../ledger.ts';
import { now } from '../db.ts';
import * as R from './store.ts';
import { pump, submit } from './router.ts';
import { settle } from './worker.ts';
import type { Bi, TicketRow } from './types.ts';

const STALL_MS = () => Math.max(1, Number(process.env.SULLAM_STALL_MINUTES || 12)) * 60_000;
const REPEATS = 3; // the same tool with the same input this many times running is a loop
const RESTARTED = 'Interrupted by a server restart.';
// Work picked up after a restart that could not carry on (harness.ts resumePlanned) counts as cut off too.
const cutOff = (error: string | null) => error === RESTARTED || !!error?.startsWith('Could not carry on after a restart');
// Time before this process started is not work: a ticket carried on after a restart counts from here.
const BOOT = Date.now();
const BY = 'Sullam (watchdog)';

/** Minutes each ticket has spent working (not waiting for the person), and when it last moved. */
const worked = new Map<string, { ms: number; at: number }>();
const moved = new Map<string, { sig: string; since: number }>();

export interface WatchdogAction {
  ticket: string;
  kind: 'settled' | 'restarted' | 'over-time' | 'stalled' | 'loop' | 'lost';
}

function step(t: TicketRow, kind: WatchdogAction['kind'], note: Bi) {
  record({ actor: 'agent:watchdog', actorType: 'system', action: `agent.watchdog.${kind}`, subject: t.id, jobId: t.job_id, summary: `${t.title}: ${note.en}`, data: { mandate: t.mandate_hash, attempt: t.attempt } });
}

/** Starts the same mandate once more, when this was the first try. */
function again(t: TicketRow, note: Bi) {
  if (t.attempt >= 2) return false;
  const r = submit({ userId: t.user_id, source: t.source, why: t.mandate.why, mandate: t.mandate, attempt: t.attempt + 1 });
  if (!('ticket' in r)) return false;
  // The new try carries on from here; the old one does not need the person.
  R.setTicket(t.id, { settled: 1, note });
  return true;
}

/** The same tool with the same input, REPEATS times in a row at the end of the job. */
function looping(jobId: string) {
  const calls = A.listSteps(jobId).filter((s) => s.kind === 'tool' && s.tool);
  if (calls.length < REPEATS) return false;
  const last = calls.slice(-REPEATS).map((s) => `${s.tool}:${JSON.stringify(s.args ?? null)}`);
  return last.every((k) => k === last[0]);
}

function halt(t: TicketRow, kind: WatchdogAction['kind'], note: Bi) {
  R.setTicket(t.id, { note });
  step(t, kind, note);
  if (t.job_id && !haltJob(t.job_id, BY)) settle(t.id);
}

/** Stalled tickets to start again once their job has stopped. */
const retry = new Map<string, Bi>();

export function sweep(at = Date.now()): WatchdogAction[] {
  const acts: WatchdogAction[] = [];
  for (const [id, note] of [...retry]) {
    const t = R.getTicket(id);
    if (t && ['queued', 'running', 'waiting'].includes(t.status)) continue;
    retry.delete(id);
    if (t) again(t, note);
  }
  for (const t of R.ticketsWith(['running', 'waiting'])) {
    if (!t.job_id) {
      // Handed to a worker that never got a job going (the app closed in between).
      if (!t.started_at || at - Date.parse(t.started_at) > 120_000) {
        const note = { en: 'Did not start; started again', ar: 'لم يبدأ؛ بدأ من جديد' };
        R.setTicket(t.id, { status: 'stopped', ended_at: now(), note });
        if (!again(t, note)) R.setTicket(t.id, { note: { en: 'Did not start', ar: 'لم يبدأ' } });
        step(t, 'lost', note);
        acts.push({ ticket: t.id, kind: 'lost' });
      }
      continue;
    }
    const job = A.getJob(t.job_id);
    if (!job) {
      R.setTicket(t.id, { status: 'failed', ended_at: now(), note: { en: 'Its work is missing', ar: 'عمله مفقود' } });
      acts.push({ ticket: t.id, kind: 'lost' });
      continue;
    }
    const ended = !['queued', 'running', 'waiting'].includes(job.status);
    if (ended || !isLive(job.id)) {
      // Cut off by a restart: started again once, with the same mandate.
      if ((cutOff(job.error) || !ended) && t.attempt < 2) {
        const note = { en: 'Cut off by a restart; started again', ar: 'انقطع بسبب إعادة التشغيل؛ بدأ من جديد' };
        if (!ended) A.updateJob(job.id, { status: 'stopped', error: RESTARTED, ended_at: now() });
        R.setTicket(t.id, { status: 'stopped', ended_at: now() });
        if (again(t, note)) {
          step(t, 'restarted', note);
          acts.push({ ticket: t.id, kind: 'restarted' });
          continue;
        }
      }
      settle(t.id);
      acts.push({ ticket: t.id, kind: 'settled' });
      continue;
    }
    // Waiting for the person is not the agent's time, and not a stall.
    if (job.status === 'waiting') {
      if (t.status !== 'waiting') R.setTicket(t.id, { status: 'waiting' });
      worked.set(t.id, { ms: worked.get(t.id)?.ms || 0, at });
      moved.delete(t.id);
      continue;
    }
    if (t.status !== 'running') R.setTicket(t.id, { status: 'running' });
    // First seen in this process: the clock starts at the ticket's start, this process's start, or the
    // moment its job was picked up after a restart, whichever is latest. Time the app was closed is not work.
    const resumed = worked.has(t.id) ? undefined : A.listSteps(job.id).filter((s) => s.verb === 'resume').at(-1);
    const w = worked.get(t.id) || { ms: 0, at: Math.max(BOOT, t.started_at ? Date.parse(t.started_at) : at, resumed ? Date.parse(resumed.started_at) : 0) };
    w.ms += Math.max(0, at - w.at);
    w.at = at;
    worked.set(t.id, w);
    if (w.ms > t.mandate.maxMinutes * 60_000) {
      halt(t, 'over-time', { en: `Stopped after ${t.mandate.maxMinutes} minutes, its time limit`, ar: `أُوقف بعد ${t.mandate.maxMinutes} دقيقة، وهي مهلته` });
      acts.push({ ticket: t.id, kind: 'over-time' });
      continue;
    }
    if (looping(job.id)) {
      halt(t, 'loop', { en: 'Stopped: it kept repeating the same step', ar: 'أُوقف: ظل يكرر الخطوة نفسها' });
      acts.push({ ticket: t.id, kind: 'loop' });
      continue;
    }
    const steps = A.listSteps(job.id);
    const last = steps[steps.length - 1];
    const sig = `${steps.length}:${last?.status}:${partialText(job.id).length}`;
    const m = moved.get(t.id);
    if (!m || m.sig !== sig) moved.set(t.id, { sig, since: at });
    else if (at - m.since > STALL_MS()) {
      const note = { en: 'Stopped: no progress for a while; trying once more', ar: 'أُوقف: لا تقدّم منذ مدة؛ يحاول مرة أخرى' };
      halt(t, 'stalled', note);
      retry.set(t.id, note); // once its job has stopped
      acts.push({ ticket: t.id, kind: 'stalled' });
    }
  }
  // Tasks a person handed over are watched for loops too: one stuck in a loop would run to its step limit.
  for (const job of A.listJobs({ status: ['running'], limit: 200 })) {
    if (job.origin === 'agent' || !job.background || !job.mandate?.autonomous || !isLive(job.id)) continue;
    if (looping(job.id)) {
      record({ actor: 'agent:watchdog', actorType: 'system', action: 'agent.watchdog.loop', subject: job.id, jobId: job.id, summary: `${job.title}: stopped, it kept repeating the same step` });
      haltJob(job.id, BY);
    }
  }
  for (const id of [...worked.keys()]) if (!R.getTicket(id) || !['running', 'waiting'].includes(R.getTicket(id)!.status)) (worked.delete(id), moved.delete(id));
  pump();
  return acts;
}

let timer: NodeJS.Timeout | null = null;
/** Forgets what it measured, as a restart of the app does (checks). */
export function resetWatchdog() {
  worked.clear();
  moved.clear();
  retry.clear();
}

export function startWatchdog() {
  stopWatchdog();
  timer = setInterval(() => {
    try {
      sweep();
    } catch (e) {
      console.warn('[agent] watchdog', (e as Error).message);
    }
  }, Math.max(1000, Number(process.env.SULLAM_WATCHDOG_MS || 60_000)));
  timer.unref();
}
export function stopWatchdog() {
  if (timer) clearInterval(timer);
  timer = null;
  worked.clear();
  moved.clear();
  retry.clear();
}
