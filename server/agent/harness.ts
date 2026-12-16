// The agent harness. One loop for every kind of work: a chat question, a desk task, a routine.
//   route a model → stream → run tool calls through policy → repeat → answer with citations.
// Authority is decided here and in policy.ts, never by the model. Every step is stored and
// published, so the person sees plain-language progress ("Searched the library", "Waiting for
// Khalid to approve") and an auditor can replay it later.
import { importLabel, markOutside } from './outside.ts';
import { actLevel } from './level.ts';
import { rungNow, underCheck } from './rules.ts';
import { missionOf } from './missions.ts';
import { plainError } from '../errors.ts';
import { route, chatStream, ask, RouteError, seesImages, smallerOf } from '../providers/router.ts';
import { getAlias, getConnection } from '../providers/store.ts';
import { MarkupFilter } from '../providers/clean.ts';
import { TRANSIENT_ERROR, imagesOf, textOf } from '../providers/http.ts';
import { contextWindow, factsFor, noteOverflow, noteSilentCut } from '../providers/facts.ts';
import { keepsContext, releasePlan } from '../providers/cli.ts';
import { allBlocked, ownBlocked } from '../usage/store.ts';
import { getModelsPolicy } from '../providers/service.ts';
import type { ChatMessage, Fallback, RouteDecision, StreamEvent, ToolCall, ToolSpec } from '../providers/types.ts';
import { getTool, type ToolDef, type ToolContext, type Citation, type ToolResult } from './tools.ts';
import { decide, rungRank, can, principals, type Risk, type Rung, type User } from '../policy.ts';
import { classRank, config, type DataClass } from '../config.ts';
import { all } from '../db.ts';
import { publish } from '../events.ts';
import { notify } from '../notify.ts';
import { record as ledger } from '../ledger.ts';
import { getUserById, stillFor } from '../auth.ts';
import { chatAgent, defaultAgentBrief, setJobStarter, threadContext, type Effort, type SkillBrief, type StartJobInput, type StartedJob } from './api.ts';
import { attachmentBrief, claimAttachments, earlierNote, linkToMessage, madeBy, prepareForModel, unreadAttachmentNote } from '../attachments/service.ts';
import { getAttachment, threadAttachments, type AttachmentRow } from '../attachments/store.ts';
import * as S from './store.ts';
import * as Q from './queue.ts';
import * as T from './transcript.ts';
import { codeSummary, compactPrompt, COMPACT_SYSTEM, keepFrom } from './compact.ts';
import { HELPER_TURNS, HELPER_MINUTES, HELPER_NEVER, lapseClock, unattended, useOf, askedNow, firstStep, type DeskContext, deskCtx, StopError, DeadError, type Runtime, live, alive, BusyError, activeJobsFor, waitFor, takeSlot, pause, jobBrief, emitJob, setJob, syncAwake, addStep, editStep, advancePlan } from './runtime.ts';
import { prepareMemory, systemPrompt, promptMeasure, requestContext } from './prompt.ts';
import { verbFor, toolsFor, touch, raiseFor, noModelFor, approverFor, requestApproval, type Ran, runTool, tierSpecs, unwrapCall, toolHelp, TOOL_HELP, CALL_TOOL, OFFER_WORK } from './toolrun.ts';
import { argsObject } from './validate.ts';
import { halt } from './decisions.ts';
import { checkDone, repairNote } from './donecheck.ts';
import { foldThread, handoffNote, keepVersion, sideContext, SUMMARY_NOTE, threadHistory, titleThread } from './upkeep.ts';
import { clip, cutText, estimateTokens, isArabicChar, workName, WorkName } from './text.ts';
import { className, cleared, highestClass, ownCleared, viewedOnce } from './clearance.ts';
import { aboveClearance, mayReadThread } from './threadAccess.ts';
// Parts moved to their own files (stage 9E); importers of harness.ts keep their names.
export { answerQuestion, decideApproval, haltJob, lapse, mayDecide, placeOf, startLapses, stopJob, stopLapses } from './decisions.ts';
export { cleanNext, cleanTitle, suggestNext, titleThread } from './upkeep.ts';
export { estimateTokens } from './text.ts';
const argsObjectOf = (c: ToolCall) => (argsObject(c.arguments) || {}) as Record<string, unknown>;
export * from './runtime.ts';
export * from './prompt.ts';
export * from './toolrun.ts';

const MAX_TURNS = config.agentLoop.maxTurns;
const MAX_TOOL_CONTENT = 12000;
// Token saving (docs/RESEARCH_NOTES.md §7). Tool results are most of what a loop resends each turn.
// Once a job's results pass MASK_AT characters, results from earlier turns become a one-line note
// (the newest turn stays whole); masking is sticky so the prefix stays cacheable afterwards.
const MASK_AT = 24_000;
// Look-ups the model asks for in one turn run side by side, this many at a time.
const READ_AT_ONCE = 4;
// When the check before "done" finds something missing, the work gets one more round of this many turns.
const REPAIR_TURNS = 4;
// A job found working after a restart is picked up again at most this many times.
const RESUME_TRIES = 3;
// A model call that fails before it wrote anything is tried again when the failure is the passing kind
// (busy, overloaded, a dropped connection). Anything else, or a failure mid-answer, is reported at once.
const TRANSIENT = TRANSIENT_ERROR;
const RETRY_WAITS = [1500, 5000];
// A provider saying the request is more than the model can hold.
const TOO_LONG = /HTTP 413|too long|context (length|window)|maximum context|prompt is too long|exceeds? the (model'?s? )?(maximum|context)|too many (input )?tokens/i;

/**
 * Claude's API needs a cap on what one reply may write; 4,096 (the adapter's default) cut long answers and
 * left little room for thinking. A Claude model whose facts are known gets up to 32,000. Other vendors
 * default to the model's own maximum, so nothing is sent for them.
 */
function outputCap(d: RouteDecision): number | undefined {
  const k = d.connection.kind;
  if (!(k === 'anthropic' || k === 'anthropic-compatible' || (k === 'bedrock' && d.connection.extra?.api === 'anthropic'))) return undefined;
  const f = factsFor(d.connection, d.model);
  return f.known ? Math.min(f.maxOutput, 32_000) : undefined;
}

// ---- questions --------------------------------------------------------------------------------------
export async function askPerson(ctx: ToolContext, q: { question: string; why?: string; options: { id: string; label: string; recommended?: boolean }[] }) {
  const rt = ctx.jobId ? live.get(ctx.jobId) : undefined;
  if (!rt) return { content: 'Nobody is available to answer right now. Continue with the safest option and say what you assumed.', summary: 'No one to ask' };
  const remembered = rt.answers.get(q.question.trim().toLowerCase());
  if (remembered) return { content: `The person already answered this: "${remembered}".`, summary: `Answered earlier: ${remembered}` };
  const stepId = (ctx as any).stepId as string;
  const options = (q.options || []).slice(0, 4).map((o, i) => ({ id: String(o.id || `o${i + 1}`), label: String(o.label || o.id), recommended: !!o.recommended }));
  // At "Act and report" a question does not hold the work up: with nobody watching it is answered at once
  // with the recommended option, and in a chat after a minute. The person can still answer; that reaches
  // the work as a message of theirs (server/agent/routes.ts).
  const wait = assumeAfter(rt);
  const a = await putQuestion(rt, stepId, { question: q.question, why: q.why, options }, wait === null ? undefined : { ms: wait, answer: options.find((o) => o.recommended)?.label ?? null });
  if (a.assumed) {
    editStep(rt, stepId, { status: 'done', detail: a.answer ? `Assumed: ${a.answer}` : 'Nobody answered yet: Sullam went on' });
    advancePlan(rt);
    return {
      content: a.answer
        ? `Nobody answered yet, so go on with "${a.answer}" and say in your report that you assumed it. If the person answers differently later, you will be told.`
        : 'Nobody answered yet. Go on with the safest option and say in your report what you assumed. If the person answers later, you will be told.',
      summary: a.answer ? `Assumed: ${a.answer}` : 'Went on without an answer',
    };
  }
  if (a.lapsed) {
    editStep(rt, stepId, { detail: `Nobody answered within ${a.lapsed} hours` });
    return { content: `Nobody answered within ${a.lapsed} hours. Continue with the safest option and say what you assumed.`, summary: 'Nobody answered' };
  }
  if (a.applySimilar) rt.answers.set(q.question.trim().toLowerCase(), a.answer);
  editStep(rt, stepId, { detail: `You answered: ${a.answer}` });
  advancePlan(rt);
  return { content: `The person answered: "${a.answer}".`, summary: `Answered: ${a.answer}` };
}

/**
 * Inside a tool handler: puts a question to the person on the tool's own step and waits (a connector
 * that asks something mid-call). Returns their words, or null when nobody can be asked or nobody answered.
 */
export async function askInTool(ctx: ToolContext, q: { question: string; why?: string; options: { id: string; label: string }[] }, opts: { giveUpMs?: number } = {}): Promise<string | null> {
  const rt = ctx.jobId ? live.get(ctx.jobId) : undefined;
  const stepId = (ctx as any).stepId as string | undefined;
  if (!rt || !stepId) return null;
  const st = S.getStep(stepId);
  const before = { title: st?.title, status: st?.status };
  // With giveUpMs the wait ends after that long and the question is closed: the work goes on without the answer.
  const a = await putQuestion(rt, stepId, { question: q.question.slice(0, 500), why: q.why?.slice(0, 500), options: q.options.slice(0, 4) }, opts.giveUpMs != null ? { ms: opts.giveUpMs, answer: null, as: 'expired' } : undefined);
  const gaveUp = !!a.assumed;
  editStep(rt, stepId, { status: (before.status as any) || 'running', ...(before.title ? { title: before.title } : {}), detail: gaveUp ? 'Nobody answered in time' : a.lapsed ? `Nobody answered within ${a.lapsed} hours` : `You answered: ${a.answer}` });
  return a.lapsed || gaveUp ? null : a.answer;
}

/** Whether a person is with this work now (a chat they are in), not work Sullam runs on its own. */
export const watched = (ctx: ToolContext) => {
  const rt = ctx.jobId ? live.get(ctx.jobId) : undefined;
  return !!rt && !unattended(rt);
};

const ASSUME_MS = () => Math.max(0, Number(process.env.SULLAM_ASSUME_MS ?? 60_000) || 0);
/** How long a question of the model's waits before Sullam goes on with the recommended answer; null when it waits for the person. */
function assumeAfter(rt: Runtime): number | null {
  if (!underCheck(rt) || rungNow(rt) !== 'act') return null;
  return unattended(rt) ? 0 : ASSUME_MS();
}

/**
 * Puts a question on a step and waits for the person. A question already waiting there (after a restart) is
 * picked up. With `quick`, the wait ends after that long and the question is kept as assumed, with that answer.
 */
async function putQuestion(
  rt: Runtime,
  stepId: string,
  q: { question: string; why?: string; options: { id: string; label: string; recommended?: boolean }[] },
  quick?: { ms: number; answer: string | null; as?: 'assumed' | 'expired' },
): Promise<{ answer: string; applySimilar?: boolean; lapsed?: number; assumed?: boolean }> {
  alive(rt);
  const held = S.listQuestions("status = 'pending' AND step_id = ?", stepId)[0];
  const row = held || S.insertQuestion({ jobId: rt.job.id, stepId, question: q.question, why: q.why, options: q.options });
  editStep(rt, stepId, { status: 'waiting', title: row.question, detail: 'Waiting for your answer' });
  setJob(rt, { status: 'waiting' });
  if (!held) {
    publish(`job:${rt.job.id}`, 'question.asked', row);
    if (rt.job.thread_id) publish(`thread:${rt.job.thread_id}`, 'question.asked', row);
    const until = unattended(rt) && lapseClock ? lapseClock.until(rt.job.user_id, new Date()) : null;
    if (until) S.setLapse('questions', row.id, until.toISOString());
    notify(`user:${rt.job.user_id}`, {
      kind: 'question',
      title: q.question,
      body: q.why,
      href: rt.job.thread_id ? `#/chat/${rt.job.thread_id}` : `#/activity?job=${rt.job.id}`,
      attention: true,
      asked: askedNow(rt),
      data: { questionId: row.id, jobId: rt.job.id, ...(until ? { lapsesAt: until.toISOString() } : {}) },
    });
  }
  const answered = waitFor<{ answer: string; applySimilar?: boolean; lapsed?: number }>(rt, row.id);
  if (!quick) {
    const a = await answered;
    setJob(rt, { status: 'running' });
    return a;
  }
  let timer: NodeJS.Timeout | undefined;
  const timed = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), quick.ms);
    timer.unref?.();
  });
  let a: Awaited<typeof answered> | null;
  try {
    a = await Promise.race([answered, timed]);
  } finally {
    clearTimeout(timer);
  }
  setJob(rt, { status: 'running' });
  if (a) return a;
  // Nobody answered in time: Sullam goes on, and the question stays open to a later answer.
  rt.waiters.delete(row.id);
  answered.catch(() => {});
  const out = S.answerQuestionRow(row.id, quick.as || 'assumed', quick.answer, null);
  publish(`job:${rt.job.id}`, 'question.answered', out);
  if (rt.job.thread_id) publish(`thread:${rt.job.thread_id}`, 'question.answered', out);
  publish(`user:${rt.job.user_id}`, 'question.answered', out);
  return { answer: quick.answer || '', assumed: true };
}

/** The visible checklist. `doneWhen` says what must be true when the work is finished; it is checked before "done". */
export function setPlan(ctx: ToolContext, steps: string[], doneWhen?: string[]) {
  const rt = ctx.jobId ? live.get(ctx.jobId) : undefined;
  if (!rt) return;
  const clean = steps.map((s) => String(s).trim()).filter(Boolean).slice(0, 8);
  const old = rt.job.plan;
  const done = new Set(old?.steps.filter((s) => s.status === 'done').map((s) => s.text));
  const given = (doneWhen || []).map((s) => String(s).trim().slice(0, 300)).filter(Boolean).slice(0, 4);
  let active = false;
  const plan: S.JobPlan = {
    steps: clean.map((text) => {
      if (done.has(text)) return { text, status: 'done' as const };
      if (!active) {
        active = true;
        return { text, status: 'active' as const };
      }
      return { text, status: 'pending' as const };
    }),
  };
  // What "done" means stays when a later plan does not say it again.
  const criteria = given.length ? given : old?.doneWhen;
  if (criteria?.length) plan.doneWhen = criteria;
  if (old?.check && !given.length) plan.check = old.check;
  setJob(rt, { plan });
}

// ---- for tools that run something long (outside agents) -----------------------------------------------
/**
 * Inside a tool handler: asks the job's approver to allow a sub-action (an outside agent asking to write a
 * file, run a command…) and waits. Always asks a person, except under the emergency stop or at Watch,
 * which refuse. Without a live job there is nobody to ask, so it refuses.
 */
export async function approveInTool(ctx: ToolContext, a: { tool: string; risk: Risk; args?: any; preview: string; reason: string }): Promise<{ ok: boolean; by?: string; note?: string }> {
  const rt = ctx.jobId ? live.get(ctx.jobId) : undefined;
  if (!rt) return { ok: false, note: 'Nobody is available to approve this.' };
  const d = decide({ risk: a.risk, rung: rt.rung, alwaysApprove: true });
  if (d.decision === 'deny') return { ok: false, note: d.reason };
  const st = addStep(rt, { kind: 'approval', verb: verbFor({ name: a.tool, risk: a.risk }), title: a.preview, tool: a.tool, args: a.args });
  const res = await requestApproval(rt, st.id, { name: a.tool, risk: a.risk }, a.args ?? null, a.preview, a.reason, approverFor(rt, { risk: a.risk } as ToolDef));
  const by = getUserById(res.by)?.name || res.by;
  // Approved after the access of the person it is for changed: not done with the access they had (toolrun.ts does the same).
  if (res.status === 'approved' && !stillFor(undefined, rt.user)) {
    editStep(rt, st.id, { status: 'denied', detail: 'Not done: the access of the person this work is for changed while it waited.' });
    return { ok: false, by, note: 'The access of the person this work is for changed while this step waited.' };
  }
  const ok = res.status === 'approved';
  editStep(rt, st.id, { status: ok ? 'done' : 'denied', detail: res.lapsed ? `Nobody answered within ${res.lapsed} hours` : `${ok ? 'Approved' : 'Rejected'} by ${by}${res.note ? `: ${res.note}` : ''}` });
  return { ok, by, note: res.note };
}

/** Live progress on the tool's own step ("Letter checker: checking dates…"). */
export function toolProgress(ctx: ToolContext, detail: string, ar?: string) {
  const rt = ctx.jobId ? live.get(ctx.jobId) : undefined;
  const stepId = (ctx as any).stepId as string | undefined;
  if (rt && stepId) editStep(rt, stepId, { detail: detail.slice(0, 300), ...(ar ? { result: { summary: { en: detail.slice(0, 300), ar: ar.slice(0, 300) }, data: null } } : {}) });
}

// ---- helpers (docs/CORE_ROADMAP.md, stage 3C; the tool is in helpers.ts) ----------------------------

/** The tools a helper of this work may use: its reading tools, without those a helper is never given. */
export function helperTools(ctx: ToolContext): string[] {
  const rt = ctx.jobId ? live.get(ctx.jobId) : undefined;
  if (!rt) return [];
  return toolsFor(rt)
    // The person's own apps stay with the work they asked for: a helper never reads their calendar, notes or mail.
    .filter((t) => t.risk === 'read' && !t.alwaysApprove && t.source !== 'personal' && !HELPER_NEVER.has(t.name))
    .map((t) => t.name);
}

/**
 * How many helpers of this work may run at once: the configured number, at most half the model requests
 * the installation runs at once (never less than one), and two on an AI plan (each helper is a program).
 */
export function helpersAtOnce(ctx: ToolContext): number {
  const rt = ctx.jobId ? live.get(ctx.jobId) : undefined;
  const want = Math.max(1, config.agentLoop.helpers);
  const max = config.agentLoop.maxModelCalls;
  let n = Math.max(1, Math.min(want, max > 0 ? Math.floor(max / 2) : want));
  if (rt?.model?.connection.kind === 'cli-plan') n = Math.min(n, 2);
  return n;
}

/**
 * Starts one helper for the work behind a tool call: a job of its own at the Watch rung, with no
 * conversation, the given reading tools, HELPER_TURNS turns and HELPER_MINUTES minutes, at the data class
 * the work has reached and on the model the person chose for it. It never asks anyone anything.
 */
export function startHelper(ctx: ToolContext, h: { task: string; title: string; n: number; of: number; call: string | null; tools: string[] }): { jobId: string; done: Promise<S.JobRow> } {
  const parent = ctx.jobId ? live.get(ctx.jobId) : undefined;
  if (!parent) throw new Error('Helpers can only be asked for by work in progress.');
  const pj = parent.job;
  const job = S.insertJob({
    user_id: pj.user_id,
    desk_id: pj.desk_id,
    task_id: pj.task_id,
    title: clip(h.title || h.task, 90),
    prompt: h.task,
    origin: 'helper',
    rung: 'watch',
    mandate: { tools: h.tools, maxMinutes: HELPER_MINUTES, ...(pj.mandate?.effort ? { effort: pj.mandate.effort } : {}), helper: { n: h.n, of: h.of, you: useOf(parent, 'chat').source === 'you' } },
    data_class: parent.dataClass,
    background: 1,
    parent_job_id: pj.id,
    parent_call: h.call,
  });
  const rt = newRuntime(job, parent.user, 'watch', parent.desk);
  rt.picked = parent.picked ?? null;
  // Not picked up after a restart: the work that asked for it asks again, reusing the helpers that finished.
  rt.resumable = false;
  emitJob(rt);
  const done = (async () => {
    await new Promise((r) => setImmediate(r));
    await runChat(rt, { msgs: [], saved: 0 }, rt.picked ?? null);
    return S.getJob(job.id)!;
  })();
  return { jobId: job.id, done };
}

/** A line of its own in the step log of the work a tool runs for (one per helper), changed as it goes. */
export function sideStep(ctx: ToolContext, s: { verb: string; title: string; titleAr?: string | null; detail?: string | null }): { id: string; set: (patch: Parameters<typeof S.updateStep>[1]) => void } | null {
  const rt = ctx.jobId ? live.get(ctx.jobId) : undefined;
  if (!rt) return null;
  const row = addStep(rt, { kind: 'note', verb: s.verb, title: s.title, titleAr: s.titleAr ?? null, detail: s.detail ?? null, status: 'running' });
  return { id: row.id, set: (patch) => void editStep(rt, row.id, patch) };
}

/** The highest data level this job has touched so far. */
/** The model this job's latest turn ran on, so a tool can use the same provider (web search does). */
export const jobModel = (ctx: ToolContext): RouteDecision | null => (ctx.jobId ? live.get(ctx.jobId)?.model : undefined) || null;
/**
 * How sensitive the work a tool runs in is: what this work has read so far (its running class, or its row once
 * it has ended) and what its conversation already holds. A guard that keeps confidential material from leaving
 * (the web, the browser, outside agents) and work handed on from here both ask this.
 */
export const jobDataClass = (ctx: ToolContext): DataClass => {
  const own = ctx.jobId ? (live.get(ctx.jobId)?.dataClass ?? S.getJob(ctx.jobId)?.data_class) : null;
  return highestClass([own, ctx.threadId ? S.threadClass(ctx.threadId) : null]);
};

// ---- the loop ---------------------------------------------------------------------------------------
function rungFor(input: StartJobInput, desk: DeskContext | null): Rung {
  // The person's own level (server/agent/level.ts) counts for what they asked themselves. Work a routine,
  // another program or one of their agents started, a side chat, and a request spoken in a call (which may
  // have been misheard) stay at Draft.
  // A part of a mission they started from their own chat at "Act and report" counts as theirs too
  // (server/agent/missions.ts): checked against the stored mission, not the job's own say-so.
  const mission = input.mandate?.long ? missionOf({ user_id: input.userId, mandate: input.mandate }) : null;
  const own = ((!input.origin || input.origin === 'chat') && !input.sideOf && !input.mandate?.spoken) || mission?.level === 'act';
  let rung: Rung = desk?.rung || (own ? actLevel(input.userId) : 'draft');
  const m = input.mandate?.rung;
  if (m && rungRank(m) < rungRank(rung)) rung = m;
  return rung;
}

// ---- after a piece of work (stage 4D) -----------------------------------------------------------------
type SettledHook = (job: S.JobRow, why: 'finished' | 'rated-down', note?: string) => void;
const settledHooks: SettledHook[] = [];
/** Called after a piece of work ends done, and when the person later gives its answer a thumbs down. */
export function onJobSettled(fn: SettledHook) {
  settledHooks.push(fn);
}
/** Tells the listeners; never in the way of the work, whatever they do. */
export function jobSettled(jobId: string, why: 'finished' | 'rated-down', note?: string) {
  setImmediate(() => {
    const job = S.getJob(jobId);
    if (!job) return;
    for (const h of settledHooks)
      try {
        h(job, why, note);
      } catch (e) {
        console.warn('[agent] after work:', (e as Error).message);
      }
  });
}

/** The conversation whose AI-plan process may carry on from one message to the next: chats only, never a helper's work. */
const planThread = (rt: Runtime) => (rt.job.origin === 'chat' && rt.job.thread_id ? `thread:${rt.job.thread_id}` : null);

function finish(rt: Runtime, status: 'done' | 'failed' | 'stopped', patch: Partial<S.JobRow> = {}) {
  if (rt.dead) return;
  if (status !== 'done') {
    for (const ap of S.listApprovals("status = 'pending' AND job_id = ?", rt.job.id)) {
      S.decideApprovalRow(ap.id, 'expired', null, status === 'stopped' ? 'Job stopped' : 'Job failed');
      publish(`job:${rt.job.id}`, 'approval.decided', S.getApproval(ap.id));
    }
    for (const q of S.listQuestions("status = 'pending' AND job_id = ?", rt.job.id)) {
      S.answerQuestionRow(q.id, 'expired', null, null);
      publish(`job:${rt.job.id}`, 'question.answered', S.getQuestion(q.id));
    }
    for (const s of S.listSteps(rt.job.id)) if (s.status === 'running' || s.status === 'waiting') editStep(rt, s.id, { status: 'skipped' });
  } else if (!rt.limit && rt.job.plan?.check?.met !== false) advancePlan(rt, true); // work left over keeps its open steps
  // A conversation's answer on an AI plan keeps its process for a few minutes, so the next message can
  // carry on with only what is new (stage 6G). It is handed the history the next message will be sent with.
  const park = status === 'done' && rt.parkPlan && planThread(rt);
  releasePlan(`job:${rt.job.id}`, park ? { thread: park, history: threadHistory(rt.job.thread_id!, '').msgs } : undefined);
  if (rt.timing) {
    rt.timing.done = sinceAsked(rt);
    patch = { ...patch, usage: { ...(rt.job.usage || { saver: false, turns: [], sent: 0, full: 0, reused: 0 }), timing: rt.timing } };
  }
  setJob(rt, { status, ended_at: new Date().toISOString(), ...patch });
  live.delete(rt.job.id);
  syncAwake();
  rt.markEnded();
  S.dropJobState(rt.job.id);
  if (rt.events) T.endEvents(rt.job.id, status, rt.dataClass, rt.job.final_text);
  // What the person sent while it worked, and did not join this work, starts the next piece now; after
  // a Stop or a failure it is held for the person instead (queue.ts, holdWaiting).
  if (rt.job.thread_id) {
    const tid = rt.job.thread_id;
    if (status !== 'done' && rt.job.origin !== 'helper' && Q.holdWaiting(tid)) publishQueue(tid);
    setImmediate(() => void drainQueue(tid));
  }
  const secs = rt.job.started_at ? Math.round((Date.parse(rt.job.ended_at!) - Date.parse(rt.job.started_at)) / 1000) : 0;
  ledger({
    actor: rt.job.user_id,
    actorType: 'agent',
    action: 'job.finished',
    subject: rt.job.id,
    deskId: rt.job.desk_id,
    jobId: rt.job.id,
    summary: `${WorkName(rt.job)}: ${status}${status === 'stopped' && rt.stoppedBy ? ` by ${rt.stoppedBy}` : ''} after ${secs}s`,
    data: { status, steps: S.listSteps(rt.job.id).length, model: rt.job.alias?.name, dataClass: rt.dataClass },
  });
  publish(`job:${rt.job.id}`, 'job.done', jobBrief(rt.job));
  // A helper's end is reported by the work that asked for it.
  if (rt.job.origin === 'helper') return;
  if (status === 'done') jobSettled(rt.job.id, 'finished');
  publish(`user:${rt.job.user_id}`, 'job.done', jobBrief(rt.job));
  // A workflow step waits for its own job and reports the result itself, so a finished one needs no second notice.
  // The resident agent reports its own work, and says nothing when there was nothing to report.
  const reported = (rt.job.origin === 'routine' || rt.job.origin === 'agent') && status === 'done';
  if ((rt.job.background || rt.job.origin !== 'chat') && !reported) {
    notify(`user:${rt.job.user_id}`, {
      kind: status === 'done' ? 'job.done' : 'job.failed',
      asked: askedNow(rt),
      title: `${rt.job.title}: ${status === 'done' ? 'finished' : status}`,
      body: status === 'done' ? (rt.job.final_text || '').slice(0, 200) : rt.job.error || '',
      href: rt.job.thread_id ? `#/chat/${rt.job.thread_id}` : `#/activity?job=${rt.job.id}`,
      attention: status === 'failed',
      data: { jobId: rt.job.id },
    });
  }
}

function modelInfo(d: RouteDecision) {
  return { id: d.alias.id, name: d.alias.name, model: d.model, kind: d.connection.kind, reason: d.reason };
}

/**
 * Reads this message's attachments before the model starts: one visible step per item, its parts
 * cited, the conversation's data class raised to the most sensitive item. Returns the text the
 * model reads with the prompt, and image data for models that can see.
 */
function readAttachments(rt: Runtime, aliasId: string | null) {
  for (const a of rt.attachments) touch(rt, a.classification as DataClass);
  let sees = false;
  try {
    sees = seesImages(route({ aliasId, purpose: 'agent', dataClass: rt.dataClass, userId: rt.job.user_id }));
  } catch {
    /* the loop reports a missing model */
  }
  const r = prepareForModel(rt.user, rt.attachments, rt.job.prompt, (c) => S.addCitation(rt.job.id, c), { sees });
  for (const x of r.reads) {
    const img = x.a.doc_kind === 'image';
    const sum = img
      ? x.image && sees
        ? { en: 'Shown to the model as an image', ar: 'عُرضت على النموذج كصورة' }
        : x.imageText
          ? { en: x.image ? 'This model cannot see images, so the text read from it was shared instead' : `Not shown (${x.imageNote}); the text read from it was shared instead`, ar: 'شورك النص المقروء من الصورة بدلًا منها' }
          : x.image
            ? { en: 'This model cannot see images, so only the name was shared', ar: 'هذا النموذج لا يرى الصور، لذا شورك الاسم فقط' }
            : { en: `Not shown: ${x.imageNote}`, ar: 'لم تُعرض الصورة' }
      : x.shown === x.total
        ? { en: `Read all ${x.total} ${x.total === 1 ? 'part' : 'parts'}`, ar: `قُرئت الأجزاء كلها (${x.total})` }
        : x.ordered
          ? { en: `Parts ${x.from} to ${x.to} of ${x.total} shown, in order`, ar: `عُرضت الأجزاء من ${x.from} إلى ${x.to} من ${x.total} بالترتيب` }
          : { en: `Used the ${x.shown} of ${x.total} parts that best match the question`, ar: `استُخدم ${x.shown} من ${x.total} جزءًا الأقرب إلى السؤال` };
    const st = addStep(rt, { kind: 'tool', verb: 'read', title: `${img ? 'Looked at' : 'Read'} ${x.a.name}`, titleAr: `${img ? 'عرض' : 'قراءة'} ${x.a.name}`, tool: 'read_attachment', args: { id: x.a.id }, detail: sum.en, status: 'done' });
    editStep(rt, st.id, { result: { summary: sum, data: { attachmentId: x.a.id, shown: x.shown, total: x.total, ...(x.ordered ? { parts: x.parts, ordered: true, from: x.from, to: x.to } : {}) } }, citations: x.cites });
  }
  const images = r.reads.filter((x) => x.image).map((x) => ({ type: 'image' as const, mime: x.image!.mime, data: x.image!.data }));
  return { text: r.text, images };
}

/** The picture parts of this message's attachments, for a model that can see. Adds no steps and no sources. */
function attachmentImages(rt: Runtime, aliasId: string | null) {
  if (!rt.attachments.some((a) => a.doc_kind === 'image')) return [];
  let sees = false;
  try {
    sees = seesImages(route({ aliasId, purpose: 'agent', dataClass: rt.dataClass, userId: rt.job.user_id }));
  } catch {
    /* the loop reports a missing model */
  }
  const r = prepareForModel(rt.user, rt.attachments, rt.job.prompt, () => 0, { sees });
  return r.reads.filter((x) => x.image).map((x) => ({ type: 'image' as const, mime: x.image!.mime, data: x.image!.data }));
}

interface ResultRef {
  at: number; // index in the message list
  turn: number;
  full: string;
  stub: string;
  masked: boolean;
  error?: boolean; // kept whole, never shortened to a stub: a failure, or helpers' findings (asking again would start new helpers)
}

/** Everything the loop carries from one step to the next. */
export interface LoopState {
  messages: ChatMessage[];
  userAt: number; // where the person's message sits in the list
  userText: string;
  images: { type: 'image'; mime: string; data: string }[];
  results: ResultRef[];
  seen: Map<string, ResultRef>;
  meter: S.TurnUsage[];
  saved: number;
  reused: number;
  masking: boolean;
  lastKey: string;
  turn: number; // the next model turn
  pending: ToolCall[]; // tool calls of the last model turn that have no result yet
  checks: number; // checks before "done" made so far
  repairs: number; // rounds of extra work a check sent back
  nudged: boolean; // a reply that only said what it would do was sent back once to do it
  /** The person was told once that this model cannot call tools. */
  saidNoTools?: boolean;
  /** A part of long work was told its time is up: it saves its progress, then answers by this turn. */
  wrapBy?: number;
  aliasId: string | null;
  tin: number;
  tout: number;
  tcached: number;
  resumes: number; // times the job was picked up after a restart that found it working
  recover: boolean; // the pending calls were in progress when the app stopped
  specs?: ToolSpec[];
  specChars: number;
  lastDecision: RouteDecision | null;
  recent: string[]; // the last few calls (name and arguments), to catch a step repeated in a loop
  loops: number; // repeated steps stopped so far; the second ends the work with what it has
  acts: string[]; // actions done in this job, in order, so the same one is not done twice
  cut: number; // replies cut off at the output limit and carried on
  carry: string; // the start of an answer cut off at the output limit
  worked: number; // ms of work before this run of the loop (a restart starts a new run)
  steers: string[]; // what the person added while it worked, in order
  compactions: number; // times its earlier steps were summarised to make room
  flushed: boolean; // an agent's work was asked to save its notes before making room
  full?: boolean; // the model stayed full after making room: the work stops, and Continue carries it on
  lastIn?: number; // tokens the provider counted for the last request, and the characters it held
  lastChars?: number;
  forcedRoom?: boolean; // a "too long" refusal was answered by making room once
  refused?: boolean; // the model declined to answer (its refusal stop)
  answeredBy?: string; // the model that gave the last turn, when the vendor says it was not the one asked
}

/** The loop's state as it is stored after each step (job_state). */
interface SavedState {
  /** 1: the whole view is saved here. 2: the view is in the job's event log, up to eventsSeq. */
  v: 1 | 2;
  at: string;
  turn: number;
  pending: ToolCall[];
  messages?: ChatMessage[];
  eventsSeq?: number;
  userAt: number;
  userText: string;
  attachmentIds: string[];
  results: { at: number; turn: number; stub: string; masked: boolean; full?: string; error?: boolean }[];
  seen: [string, number][];
  saved: number;
  reused: number;
  masking: boolean;
  lastKey: string;
  checks: number;
  repairs: number;
  nudged?: boolean;
  aliasId: string | null;
  autoApprove: string[];
  answers: [string, string][];
  resumes: number;
  context?: string;
  recent?: string[];
  loops?: number;
  acts?: string[];
  cut?: number;
  carry?: string;
  worked?: number;
  steers?: string[];
  compactions?: number;
  flushed?: boolean;
}

/**
 * Saves where the job stands: after the person's message is read, after every model turn that asked
 * for tools, and after every tool result. If the app closes, the job carries on from the last save.
 */
function checkpoint(rt: Runtime, st: LoopState) {
  if (!rt.resumable || rt.dead) return;
  const saved: SavedState = {
    v: rt.events ? 2 : 1,
    at: new Date().toISOString(),
    turn: st.turn,
    pending: st.pending,
    // With the event log, the view is read back from it; otherwise it is saved whole. Pictures are not
    // stored a second time: they are read again from the attachments.
    ...(rt.events ? { eventsSeq: rt.eventSeq || 0 } : { messages: st.messages.map((m, i) => (i === st.userAt ? { ...m, content: st.userText } : m)) }),
    userAt: st.userAt,
    userText: st.userText,
    attachmentIds: rt.attachments.map((a) => a.id),
    results: st.results.map((r) => ({ at: r.at, turn: r.turn, stub: r.stub, masked: r.masked, ...(r.masked ? { full: r.full } : {}), ...(r.error ? { error: true } : {}) })),
    seen: [...st.seen].map(([k, r]) => [k, st.results.indexOf(r)] as [string, number]).filter(([, i]) => i >= 0),
    saved: st.saved,
    reused: st.reused,
    masking: st.masking,
    lastKey: st.lastKey,
    checks: st.checks,
    repairs: st.repairs,
    nudged: st.nudged,
    aliasId: st.aliasId,
    autoApprove: [...rt.autoApprove],
    answers: [...rt.answers],
    resumes: st.resumes,
    context: rt.context,
    recent: st.recent,
    loops: st.loops,
    acts: st.acts,
    cut: st.cut,
    carry: st.carry,
    worked: workedMs(rt, st),
    steers: st.steers,
    compactions: st.compactions,
    flushed: st.flushed,
  };
  S.saveJobState(rt.job.id, saved);
}

function restore(saved: SavedState, job: S.JobRow): LoopState {
  const messages = saved.v === 2 ? T.viewAt(job.id, saved.eventsSeq || 0).messages : saved.messages || [];
  const results: ResultRef[] = (saved.results || []).map((r) => {
    const shown = messages[r.at]?.content;
    return { at: r.at, turn: r.turn, stub: r.stub, masked: r.masked, full: r.masked ? r.full || r.stub : typeof shown === 'string' ? shown : '', ...(r.error ? { error: true } : {}) };
  });
  const seen = new Map<string, ResultRef>();
  for (const [k, i] of saved.seen || []) if (results[i]) seen.set(k, results[i]);
  return {
    messages,
    userAt: saved.userAt,
    userText: saved.userText,
    images: [],
    results,
    seen,
    meter: job.usage?.turns ? [...job.usage.turns] : [],
    saved: saved.saved || 0,
    reused: saved.reused || 0,
    masking: !!saved.masking,
    lastKey: saved.lastKey || '',
    turn: saved.turn || 0,
    pending: saved.pending || [],
    checks: saved.checks || 0,
    repairs: saved.repairs || 0,
    nudged: !!saved.nudged,
    aliasId: saved.aliasId ?? null,
    tin: job.tokens_in || 0,
    tout: job.tokens_out || 0,
    tcached: job.tokens_cached || 0,
    resumes: saved.resumes || 0,
    recover: (saved.pending || []).length > 0,
    specChars: 0,
    lastDecision: null,
    recent: saved.recent || [],
    loops: saved.loops || 0,
    acts: saved.acts || [],
    cut: saved.cut || 0,
    carry: saved.carry || '',
    worked: saved.worked || 0,
    steers: saved.steers || [],
    compactions: saved.compactions || 0,
    flushed: !!saved.flushed,
  };
}

/** Time this job has spent working, across restarts, without the time it waited for a person. */
function workedMs(rt: Runtime, st: LoopState) {
  return st.worked + (rt.ranAt ? Math.max(0, Date.now() - rt.ranAt - (rt.waited || 0)) : 0);
}

/** Adds to what the model is shown, and to the job's event log. Every message after the opening ones comes through here. */
function append(rt: Runtime, st: LoopState, ...msgs: ChatMessage[]) {
  st.messages.push(...msgs);
  // The record of what the model saw keeps that a picture was there, not the picture (stage 9B).
  if (rt.events) for (const m of msgs) rt.eventSeq = T.appendEvent(rt.job.id, 'msg', st.turn, m.role === 'tool' && imagesOf(m.content).length ? { ...m, content: picturesAsText(m) } : m);
}
/** A tool's result with its pictures said in words instead (stage 9B). */
const picturesAsText = (m: ChatMessage, why = 'a picture of the page was attached here') => `${textOf(m.content)}\n[${why}]`;
// How much a picture counts towards a request's size, as characters of text (about 800 tokens).
const PICTURE_CHARS = 3200;

// Some models end a turn by saying what they are about to do ("I'll put together the workbook") and call
// nothing, so nothing is done. Such a reply is short, ends without a question, holds no list or table,
// and promises an action; it is sent back once to be done.
const PROMISE_EN = /\b(?:I['’]ll|I will|I am going to|I['’]m going to|let me|going to)\s+(?:now\s+|go ahead and\s+|quickly\s+|first\s+|start by\s+)?(?:make|create|put together|build|draft|prepare|write|generate|search|look|check|read|save|find|open|run|compile|set up|add|update|fetch|gather|calculate|work out|pull|get)\b/i;
const PROMISE_AR = /(?:^|[\s،.])(?:سأ(?!ل)[\u0621-\u064A]{2,}|سوف\s+أ|دعني\s+أ)/;
// "Share a folder and I'll read it" or "if you like, I'll make it a file" offers work for later; it
// is not a promise of work now. The condition comes earlier in the same sentence.
const LATER_EN = /\b(?:if|once|when|whenever|after|as soon as|tell me|share|send|give me|ask|add|upload|attach)\b/i;
const LATER_AR = /(?:إذا|إن\s|عندما|بمجرد|حين|أخبرني|شارك|أرسل|أضف)/;
export function promisedOnly(text: string) {
  const s = text.trim();
  if (!s || s.length > 600 || /[?؟]\s*$/.test(s)) return false;
  if (/\n\s*(?:[-*•]|\d+[.)])\s|\|[^\n]*\|/.test(s)) return false;
  return s.split(/(?<=[.!?؟])\s+/).some((x) => {
    const en = PROMISE_EN.exec(x);
    if (en && !LATER_EN.test(x.slice(0, en.index))) return true;
    const ar = PROMISE_AR.exec(x);
    return !!ar && !LATER_AR.test(x.slice(0, ar.index));
  });
}
const ACT_NOW = 'You said what you would do but called no tool, so nothing has been done yet. Do it now by calling the tool. If no tool can do it, answer the person plainly and say so.';

const LAST_TURN = 'Stop using tools now and answer with what you have, citing [n]. If part of the work is left, end with one line saying what is left.';
// A reply that stopped at the model's output limit is carried on, at most this many times.
const CUT_TIMES = 2;
const CUT_TEXT = 'Your reply was cut off at the length limit. Continue exactly where you stopped, without repeating anything already written and without a preamble.';
const CUT_CALL = 'Your last reply was cut off at the length limit before its tool call was complete, so nothing was run. Make the call again, with shorter arguments if you can.';
// What a repeated step gets back instead of running again (config.agentLoop.loopGuard).
const LOOP_NOTE = 'Not run: you have asked for this exact step several times running (or keep going back and forth between the same two steps), and it has not moved the work forward. Change your approach: use what you already have, try a different tool or different input, or answer with what you know and say what is missing.';
const TWICE_NOTE = 'Not done: this exact action was already carried out earlier in this job, and it was not done a second time. If it really must happen again, say so to the person instead.';
const PART_END = 'This part of the long work is at its end. Call save_progress now with what you finished in this part, what comes next and any notes the next part needs. Then stop and say in two or three lines what this part did.';

async function runChat(rt: Runtime, hist: { msgs: ChatMessage[]; saved: number }, aliasId: string | null) {
  const job = rt.job;
  let st: LoopState;
  try {
    setJob(rt, { status: 'running', started_at: new Date().toISOString() });
    ledger({ actor: job.user_id, actorType: 'agent', action: 'job.started', subject: job.id, deskId: job.desk_id, jobId: job.id, summary: `${rt.user.name} started: ${workName(job)}`, data: { origin: job.origin, rung: rt.rung, attachments: rt.attachments.map((a) => a.id), ...(job.mandate?.skills?.length ? { skills: (job.mandate.skills as SkillBrief[]).map((s) => s.slug) } : {}) } });
    for (const s of (job.mandate?.skills || []) as SkillBrief[])
      addStep(rt, { kind: 'note', verb: 'skill', title: `Using the “${s.name.en}” skill`, titleAr: `يستخدم مهارة «${s.name.ar || s.name.en}»`, detail: `/${s.slug}`, status: 'done' });
    // A conversation brought in from another assistant (or a branch of one): its text is handled at the class
    // the person gave the import, and it counts as outside text, so nothing in it acts as an instruction.
    const own = job.thread_id ? S.getThread(job.thread_id) : undefined;
    if (own?.data_class) touch(rt, own.data_class as DataClass);
    if (own?.imported_from) markOutside(job, importLabel(own.imported_from));
    const att = rt.attachments.length ? readAttachments(rt, aliasId) : { text: '', images: [] };
    // Personal data in what is about to be sent (an ID number, an IBAN) raises the class before any model is picked (issue 73).
    raiseFor(rt, [job.prompt, rt.handoff].filter(Boolean).join('\n\n'), job.origin === 'chat' || !job.origin ? 'message' : 'request');
    raiseFor(rt, att.text, 'attachments');
    raiseFor(rt, hist.msgs.map((m) => (typeof m.content === 'string' ? m.content : '')).join('\n\n'), 'earlier');
    // What the person attached (a web page, a file, pasted text) is outside text like a page Sullam read itself (server/agent/outside.ts).
    for (const a of rt.attachments) if (a.kind !== 'library' || a.meta?.source) markOutside(job, a.kind !== 'link' ? `an attachment (${a.name})` : (() => { try { return new URL(a.final_url || a.url || '').hostname.replace(/^www\./, ''); } catch { return 'an attached link'; } })());
    await prepareMemory(rt);
    // The instructions stay the same for the whole conversation; what belongs to this request rides with it (stage 6G).
    // Only Sullam writes the request's context: the same tags inside a message, a file or a page are defused.
    const plainOf = (t: string | undefined | null) => (t ? t.replace(/<(\/?)request-context>/gi, '‹$1request-context›') : t);
    const userText = [plainOf(job.prompt), plainOf(att.text), plainOf(earlierNote(rt.earlier)), plainOf(rt.handoff), requestContext(rt)].filter(Boolean).join('\n\n');
    const messages: ChatMessage[] = [{ role: 'system', content: systemPrompt(rt) }, ...hist.msgs, { role: 'user', content: userText }];
    rt.measure = promptMeasure(rt);
    st = {
      messages,
      userAt: messages.length - 1,
      userText,
      images: att.images,
      results: [],
      seen: new Map(),
      meter: [],
      saved: hist.saved,
      reused: 0,
      masking: false,
      lastKey: '',
      turn: 0,
      pending: [],
      checks: 0,
      repairs: 0,
      nudged: false,
      aliasId,
      tin: 0,
      tout: 0,
      tcached: 0,
      resumes: 0,
      recover: false,
      specChars: 0,
      lastDecision: null,
      recent: [],
      loops: 0,
      acts: [],
      cut: 0,
      carry: '',
      worked: 0,
      steers: [],
      compactions: 0,
      flushed: false,
    };
    startEvents(rt, st);
    // A request that plainly needs a tool (the web, for something current) gets it before the model starts.
    const plain = job.origin === 'chat' && !job.mandate?.spoken && !rt.attachments.length && !rt.handoff && classRank(rt.dataClass) < classRank('confidential');
    const pre = plain && firstStep ? firstStep({ user: rt.user, prompt: job.prompt, web: !!job.mandate?.web, tools: toolsFor(rt).map((t) => t.name) }) : null;
    if (pre) {
      const call: ToolCall = { id: `first_${job.id.slice(-8)}`, name: pre.name, arguments: pre.arguments };
      if (pre.title) rt.opening = { callId: call.id, ...pre.title };
      append(rt, st, { role: 'assistant', content: '', toolCalls: [call] });
      st.pending = [call];
    }
    checkpoint(rt, st);
  } catch (e) {
    endEarly(rt, e);
    return;
  }
  await runLoop(rt, st);
}

/** The opening of the model's view goes into the event log (pictures are read again from the attachments). */
function startEvents(rt: Runtime, st: LoopState) {
  rt.events = config.agentLoop.eventLog;
  if (!rt.events) return;
  rt.eventSeq = T.appendEvent(rt.job.id, 'start', 0, { userAt: st.userAt, messages: st.messages.map((m, i) => (i === st.userAt ? { ...m, content: st.userText } : m)) });
}

/**
 * What shaped an answer (stage 7D), from what the work did: the skills chosen with "/" and those it loaded,
 * how many of the person's notes came with the request, what it asked memory, and the earlier chats it read
 * in full or searched. Undefined when none of these played a part.
 */
export function shapedBy(rt: Runtime): S.Shaped | undefined {
  const steps = S.listSteps(rt.job.id).filter((x) => x.kind === 'tool' && x.status === 'done');
  const skills = new Map<string, NonNullable<S.Shaped['skills']>[number]>();
  for (const k of rt.job.mandate?.skills || []) skills.set(k.slug, { id: k.id, slug: k.slug, name: k.name });
  for (const x of steps.filter((y) => y.tool === 'load_skill')) {
    const d = x.result?.data;
    if (d?.slug && !skills.has(d.slug)) skills.set(d.slug, { id: d.skill, slug: d.slug, name: d.summary || { en: d.slug } });
  }
  const chats = new Map<string, string>();
  for (const x of steps.filter((y) => y.tool === 'read_chat')) {
    const th = S.getThread(String(x.args?.id || '').trim().replace(/^#?\/?chat\//, ''));
    if (th && th.user_id === rt.job.user_id) chats.set(th.id, th.title);
  }
  const memory = rt.memoryText?.match(/<memory>([\s\S]*?)<\/memory>/)?.[1] || '';
  const notes = memory.split('\n').filter((l) => l.startsWith('- ')).length;
  const recalled = steps.filter((y) => y.tool === 'recall_memory').map((y) => String(y.args?.query || '').trim().slice(0, 80));
  const searched = steps.some((y) => y.tool === 'search_chats');
  const out: S.Shaped = {
    ...(skills.size ? { skills: [...skills.values()] } : {}),
    ...(notes ? { notes } : {}),
    ...(recalled.length ? { recalled: [...new Set(recalled)] } : {}),
    ...(chats.size ? { chats: [...chats].map(([id, title]) => ({ id, title })) } : {}),
    ...(searched ? { searched } : {}),
  };
  return Object.keys(out).length ? out : undefined;
}

/** The loop ended without an answer: stopped by a person, or failed. */
function endEarly(rt: Runtime, e: unknown) {
  if (rt.dead) return;
  const job = rt.job;
  if (e instanceof StopError || rt.abort.signal.aborted) {
    addStep(rt, { kind: 'note', verb: 'stop', title: `Stopped by ${rt.stoppedBy || 'a person'}`, status: 'done' });
    if (job.thread_id) {
      const msg = S.addMessage({ threadId: job.thread_id, role: 'assistant', content: rt.user.locale === 'ar' ? `_أوقفه ${rt.stoppedBy || 'أحد الأشخاص'}. لم يُنفَّذ شيء بعد ذلك._` : `_Stopped by ${rt.stoppedBy || 'a person'}. Nothing further was done._`, jobId: job.id, citations: S.listCitations(job.id), attachments: madeBy(job.id) });
      publish(`thread:${job.thread_id}`, 'message.added', msg);
    }
    finish(rt, 'stopped', { error: null });
    return;
  }
  const message = plainError(e, 'Something went wrong while working on this. Try again.', `job ${job.id}`);
  addStep(rt, { kind: 'error', verb: 'error', title: 'Something went wrong', detail: message, status: 'error' });
  if (job.thread_id) {
    const msg = S.addMessage({ threadId: job.thread_id, role: 'assistant', content: rt.user.locale === 'ar' ? `حدث خطأ: ${message}` : `Something went wrong: ${message}`, jobId: job.id, attachments: madeBy(job.id) });
    publish(`thread:${job.thread_id}`, 'message.added', msg);
  }
  finish(rt, 'failed', { error: message });
}

// ---- carrying on alone after the step limit (stage 3B) -----------------------------------------------------
// A task the person handed over that reaches its step limit with work left carries on by itself, from the
// same handoff note as Continue, at most CONT_MAX times, inside the daily limit for Sullam's own work. Two
// carry-ons in a row that finish no plan step end the chain: it then waits for Continue like any other work.
// (Counted per job: a plan holds at most eight steps and can be rewritten, so a running total would mislead.)
const CONT_MAX = 3;
function continueAlone(rt: Runtime) {
  const job = rt.job;
  if (!job.thread_id || !job.background || !job.mandate?.autonomous || job.origin !== 'chat' || job.mandate?.spoken) return;
  const n = Number(job.mandate?.cont) || 0;
  if (n >= CONT_MAX || ownBlocked(job.user_id)) return;
  const done = (job.plan?.steps || []).filter((p) => p.status === 'done').length;
  const stall = n >= 1 && !rt.planDone ? (Number(job.mandate?.contStall) || 0) + 1 : 0;
  if (stall >= 2) return;
  const ar = mostlyArabic(job.prompt);
  const tid = job.thread_id;
  setImmediate(() =>
    void startChatJob({
      title: job.title,
      prompt: ar ? 'تابع' : 'Continue',
      display: ar ? `تابع من تلقاء نفسه بعد حد الخطوات (${n + 1} من ${CONT_MAX})` : `Carried on by itself after the step limit (${n + 1} of ${CONT_MAX})`,
      userId: job.user_id,
      threadId: tid,
      origin: 'chat',
      background: true,
      continueOf: job.id,
      mandate: { cont: n + 1, contDone: done, contStall: stall } as any,
      whenBusy: 'after',
    }).catch((e) => console.warn('[agent] could not carry on', (e as Error).message)),
  );
  ledger({ actor: job.user_id, actorType: 'agent', action: 'job.continued', subject: job.id, jobId: job.id, summary: `${WorkName(job)}: reached its step limit; carries on by itself (${n + 1} of ${CONT_MAX})` });
}

// ---- long work's claim that it is finished (stage 3B) ----------------------------------------------------
// A part of long work skips the usual check: one part is not the whole. When its progress note says the
// whole work is finished, that claim is checked once, against everything done so far; if a point is not
// met, the claim is taken back and the points become what comes next (server/resident/long.ts).
interface LongHooks {
  claimed(longId: string): string[] | null;
  notYet(longId: string, missing: string[]): void;
}
let longHooks: LongHooks | null = null;
export const setLongHooks = (h: LongHooks | null) => void (longHooks = h);

// ---- making room (docs/CORE_ROADMAP.md, stage 2E) ----------------------------------------------------

/** How much the routed model holds; the checks can make it small. */
let windowResolver: ((d: RouteDecision) => number) | null = null;
export const setWindowResolver = (fn: typeof windowResolver) => void (windowResolver = fn);
const windowOf = (d: RouteDecision) => windowResolver?.(d) ?? contextWindow(d);

/** Tokens the next request would take: from the provider's own count of the last one when it is plausible, else an estimate. */
function projected(st: LoopState): number {
  const chars = st.messages.reduce((n, m) => n + msgChars(m), 0) + st.specChars;
  const ratio = st.lastIn && st.lastChars ? st.lastChars / st.lastIn : 0;
  return Math.round(chars / (ratio >= 1 && ratio <= 8 ? ratio : charsPerToken(st.messages)));
}

const FLUSH_NOTE = 'The earlier steps of this work are about to be summarised to make room. If there is anything you will need later that is not yet saved (a finding, a decision, a figure), save it now with agent_journal or remember, then carry on.';
/** Work above Internal keeps what it needs in its own steps: memory and the journal are read by lower work. */
const flushNote = (c: DataClass) =>
  classRank(c) > classRank('internal')
    ? `The earlier steps of this work are about to be summarised to make room. This work is ${className(c)}, so do not save its findings to memory or to your journal, which other work reads. Write anything you will need later (a finding, a decision, a figure) in your next message, where the summary keeps it, then carry on.`
    : FLUSH_NOTE;
const FULL_EN = 'This work filled what the model can hold, even after summarising its earlier steps. Continue carries it on from a summary of what was done.';
const FULL_AR = 'ملأ هذا العمل ما يتسع له النموذج حتى بعد تلخيص خطواته السابقة. «تابِع» يكمله من ملخص لما أُنجز.';
// The model declined (its own refusal stop): said as that, not as a step limit or an empty answer, with
// the reason the vendor gave when it gave one.
const refusedText = (ar: boolean, why: string) => (ar ? `رفض النموذج الإجابة عن هذا الطلب${why}.` : `The model declined to answer this request${why}.`);
const refusedCut = (ar: boolean, why: string) => (ar ? `_توقّف النموذج هنا ورفض المتابعة${why}._` : `_The model stopped here and declined to go on${why}._`);
// Claude's reasons for declining (stop_details.category) in plain words; a reason not listed is shown as given.
const REFUSAL_WHY: Record<string, { en: string; ar: string }> = {
  cyber: { en: 'cybersecurity', ar: 'الأمن السيبراني' },
  bio: { en: 'biology', ar: 'علم الأحياء' },
  cryptanalysis: { en: 'code-breaking', ar: 'كسر الشيفرات' },
  frontier_llm: { en: 'building advanced AI models', ar: 'بناء نماذج ذكاء اصطناعي متقدمة' },
  reasoning_extraction: { en: 'asking for its hidden reasoning', ar: 'طلب تفكيره الداخلي' },
  general_harms: { en: 'possible harm', ar: 'ضرر محتمل' },
};
/** " (cybersecurity)" for a reason the vendor gave, or nothing. */
const refusalWhy = (category: string | null | undefined, ar: boolean) => (category ? ` (${REFUSAL_WHY[category]?.[ar ? 'ar' : 'en'] ?? category})` : '');
const EMPTY_EN = 'The model sent back an empty answer. Try again, or choose another model.';
const EMPTY_AR = 'أعاد النموذج إجابة فارغة. حاول مرة أخرى، أو اختر نموذجًا آخر.';

/**
 * Before a model turn: when the model is getting full, make room. First old results are shortened (not
 * for Claude with its thinking sent back); a part of long work saves its progress instead; an agent's own
 * work first gets one turn to save its notes; then the steps between the request and the latest two are
 * replaced by a summary. 'full' when even that is not enough. `force` (after a "too long" refusal) skips
 * straight to the summary.
 */
async function makeRoom(rt: Runtime, st: LoopState, d: RouteDecision, appendOnly: boolean, force = false): Promise<'ok' | 'full' | 'waits'> {
  const at = config.agentLoop.compactAt;
  if (!at && !force) return 'ok';
  const job = rt.job;
  const win = windowOf(d);
  const used = () => projected(st) / win;
  const started = st.messages.slice(st.userAt + 1).some((m) => m.role === 'assistant');
  // Before the first answer: the conversation so far gives way, oldest first; the request itself cannot.
  if (!started) {
    if (used() <= 0.7 && !force) return 'ok';
    const ratio = projected(st) / Math.max(1, st.messages.reduce((n, m) => n + msgChars(m), 0) + st.specChars);
    let room = projected(st);
    // The summary, and the note that the conversation began earlier, stay. Whole messages after them go first.
    const pinned = (m: ChatMessage | undefined) => typeof m?.content === 'string' && (m.content.startsWith(SUMMARY_NOTE) || m.content.startsWith('(This conversation began'));
    let start = 1;
    while (start < st.userAt && pinned(st.messages[start])) start++;
    let drop = 0;
    while (start + drop < st.userAt && room / win > 0.6) room -= msgChars(st.messages[start + drop++]) * ratio;
    if (drop > 0) {
      const pinnedMsg = st.messages.slice(1, start).find((m) => pinned(m));
      const cover = typeof pinnedMsg?.content === 'string' ? pinnedMsg.content.match(/covers messages \d+–\d+/) : null;
      const note: ChatMessage = { role: 'user', content: `(Earlier messages of this conversation were left out so the request fits the model. ${cover ? `The summary ${cover[0]}. ` : ''}The newest messages stay.)` };
      replaceView(rt, st, start, start + drop, [note], (at) => (at < start ? at : at < start + drop ? null : at - drop + 1));
      st.userAt = st.userAt - drop + 1;
      if (rt.events) rt.eventSeq = T.appendEvent(job.id, 'compact', st.turn, { from: start, to: start + drop, replacement: [note], userAt: st.userAt });
      addStep(rt, { kind: 'note', verb: 'note', title: 'Earlier messages were left out so this fits the model', titleAr: 'تُركت رسائل سابقة حتى يتسع هذا للنموذج', status: 'done' });
    }
    // Only after whole messages are gone: shorten the summary itself, keeping its note and which messages it covers.
    if (used() > 0.7) {
      for (let i = 1; i < st.userAt; i++) {
        const m = st.messages[i];
        if (typeof m.content !== 'string' || !m.content.startsWith(SUMMARY_NOTE)) continue;
        const second = m.content.indexOf('\n', (m.content.indexOf('\n') + 1) || 0);
        if (second < 0) break;
        const head = m.content.slice(0, second);
        let body = m.content.slice(second + 1);
        while (body.length > 200 && used() > 0.6) {
          body = body.slice(0, Math.floor(body.length * 0.6));
          st.messages[i] = { ...m, content: `${head}\n${body}` };
        }
        break;
      }
    }
    if (used() > 0.85) {
      const curChars = st.messages[st.userAt] ? msgChars(st.messages[st.userAt]) : 0;
      const short = curChars < 2000;
      // History was dropped and the new message is short: send what remains.
      // A short new chat that only just passes 85% of a small local window (the standing
      // instructions on 4,096 tokens) is still sent. Far over the window, it stops.
      const barely = drop === 0 && short && used() <= 1.15;
      if (!(drop > 0 && short) && !barely) {
        const ar = mostlyArabic(job.prompt);
        throw new Error(ar ? `هذا الطلب أكبر مما يتسع له النموذج (نحو ${Math.round(projected(st) / 1000)} ألف رمز لنموذج يتسع لـ ${Math.round(win / 1000)} ألفًا). أرفق أقل، أو اختر نموذجًا يتسع لأكثر.` : `This request is more than the model can hold (about ${Math.round(projected(st) / 1000)}k tokens for a model of ${Math.round(win / 1000)}k). Attach less, or choose a model that holds more.`);
      }
    }
    return 'ok';
  }
  if (used() < at && !force) return 'ok';
  // 1. Every result but the newest turn's becomes its one-line note.
  if (!appendOnly && !force) {
    const masked: { at: number; stub: string }[] = [];
    for (const r of st.results)
      if (!r.masked && !r.error && r.turn < st.turn - 1) {
        r.masked = true;
        st.messages[r.at] = { ...st.messages[r.at], content: r.stub };
        st.saved += r.full.length - r.stub.length;
        masked.push({ at: r.at, stub: r.stub });
      }
    if (masked.length) {
      st.masking = true;
      if (rt.events) rt.eventSeq = T.appendEvent(job.id, 'mask', st.turn, { items: masked });
      if (used() < at) return 'ok';
    }
  }
  // 2. A part of long work saves its progress and stops; the next part starts in a fresh view.
  if (job.mandate?.long && !force) {
    if (st.wrapBy == null) {
      st.wrapBy = st.turn + 2;
      append(rt, st, { role: 'user', content: PART_END });
      addStep(rt, { kind: 'note', verb: 'note', title: 'This part has filled the model; saving progress', titleAr: 'امتلأ النموذج في هذا الجزء؛ يحفظ التقدّم', status: 'done' });
    }
    return 'waits';
  }
  // 3. An agent's own work saves what it will need before its steps are summarised.
  if (job.mandate?.autonomous && config.agentLoop.flushBeforeCompact && !st.flushed && !force) {
    st.flushed = true;
    append(rt, st, { role: 'user', content: flushNote(rt.dataClass) });
    checkpoint(rt, st);
    return 'waits';
  }
  // 4. The middle steps give way to a summary.
  if (st.compactions >= 3) return 'full';
  const from = st.userAt + 1;
  const to = keepFrom(st.messages, st.userAt);
  if (to < 0) return used() > 0.85 ? 'full' : 'ok';
  const middle = st.messages.slice(from, to);
  const code = codeSummary(job, st.steers, S.listSteps(job.id), S.listCitations(job.id));
  let side = '';
  const release = await takeSlot(rt.abort.signal);
  try {
    let small: string | null = null;
    try {
      small = smallerOf(d, job.user_id)?.id ?? null;
    } catch {
      small = null;
    }
    side = (await ask({ purpose: 'chat', dataClass: rt.dataClass, aliasId: small ?? st.aliasId, effort: small ? 'low' : undefined, userId: job.user_id, system: COMPACT_SYSTEM, prompt: compactPrompt(job.mandate?.goal || job.prompt, middle), maxTokens: 900, use: { source: job.origin === 'chat' ? 'you' : 'own', what: 'summary' } })).text.trim();
  } catch {
    side = ''; // The part written from what is known stands alone.
  } finally {
    release();
  }
  const summary: ChatMessage = { role: 'user', content: side ? `${code}\n\nWhere the work stands, summarised:\n${side}` : code };
  // What is kept after the summary goes back without its earlier thinking: that thinking was about the
  // steps just summarised (Anthropic's rule for trimmed conversations).
  const kept = st.messages.slice(to).map((m) => (m.role === 'assistant' && m.toolCalls?.some((c) => c.meta?.anthropicTurn) ? { ...m, toolCalls: m.toolCalls!.map(({ meta, ...c }) => ({ ...c, ...(meta && Object.keys(meta).some((k) => k !== 'anthropicTurn') ? { meta: Object.fromEntries(Object.entries(meta).filter(([k]) => k !== 'anthropicTurn')) } : {}) })) } : m));
  const oldLen = st.messages.length;
  replaceView(rt, st, from, oldLen, [summary, ...kept], (old) => (old < to ? null : old - to + from + 1));
  if (rt.events) rt.eventSeq = T.appendEvent(job.id, 'compact', st.turn, { from, to: oldLen, replacement: [summary, ...kept], userAt: st.userAt });
  st.compactions++;
  addStep(rt, { kind: 'note', verb: 'compact', title: 'Made room: summarised the earlier steps', titleAr: 'أفسح مجالًا: لخّص الخطوات السابقة', detail: `${middle.length} earlier messages summarised; the request and the latest steps kept whole`, status: 'done' });
  checkpoint(rt, st);
  return used() > 0.85 ? 'full' : 'ok';
}

/**
 * Replaces messages[from, to) with `replacement`, and moves what points into the view: a result whose
 * message is gone is forgotten (the look-up runs again), the others follow their message (`moved`).
 */
function replaceView(rt: Runtime, st: LoopState, from: number, to: number, replacement: ChatMessage[], moved: (oldAt: number) => number | null) {
  const gone = new Set<ResultRef>();
  for (const r of st.results) {
    if (r.at < from) continue;
    const at = moved(r.at);
    if (at == null) gone.add(r);
    else r.at = at;
  }
  st.messages.splice(from, to - from, ...replacement);
  for (let i = st.results.length - 1; i >= 0; i--) if (gone.has(st.results[i])) st.results.splice(i, 1);
  for (const [k, r] of [...st.seen]) if (gone.has(r)) st.seen.delete(k);
}

async function runLoop(rt: Runtime, st: LoopState) {
  const job = rt.job;
  const { messages, results } = st;
  const saver = config.agentLoop.tokenSaver;
  const effort = job.mandate?.effort as Effort | undefined;
  const helper = job.origin === 'helper';
  const base = job.mandate?.autonomous ? Math.max(MAX_TURNS, config.agentLoop.taskTurns) : MAX_TURNS;
  // The person's own "Act and report": enough steps to finish real work on websites without stopping to be told "continue".
  const maxTurns = helper ? HELPER_TURNS : underCheck(rt) ? Math.max(base, config.agentLoop.actTurns) : base;
  let final = '';
  let limit = false;
  let open: S.PlanCheck['points'] = []; // what the last check still found missing
  // A job with a time limit answers with what it has once 90% of it is used; time spent waiting for a
  // person does not count. A part of long work keeps its own clock (mandate.long.endsAt).
  const timeLimit = job.mandate?.maxMinutes && !job.mandate?.long ? job.mandate.maxMinutes * 60_000 * 0.9 : 0;
  rt.ranAt = Date.now();
  rt.waited = 0;
  try {
    for (;;) {
      if (rt.abort.signal.aborted) throw new StopError(rt.stoppedBy);
      if (st.pending.length) {
        await answerCalls(rt, st);
        continue;
      }
      // A round of extra work sent back by the check has turns of its own, so it is not cut short.
      const cap = maxTurns + (st.repairs ? REPAIR_TURNS : 0);
      if (st.turn >= cap || (st.wrapBy != null && st.turn >= st.wrapBy)) {
        limit = true;
        break;
      }
      // What the person sent meanwhile joins here, after the last results and before the model goes on.
      // Not on a last turn (it starts the next piece of work instead) and not in a call.
      const willBeLast = st.turn === cap - 1 || (st.wrapBy != null && st.turn === st.wrapBy - 1);
      if (job.thread_id && !job.mandate?.spoken && !willBeLast) takeSteers(rt, st);
      const turn = st.turn;
      let d: RouteDecision;
      try {
        d = route({ aliasId: st.aliasId, purpose: 'agent', dataClass: rt.dataClass, userId: job.user_id });
      } catch (e) {
        if (e instanceof RouteError) {
          // When Sullam raised the class itself (it found an ID number, or the mail was marked), the person is told
          // what was found and that nothing went out, in their language; never the number itself.
          const said = rt.raisedBy ? noModelFor(rt.raisedBy, rt.dataClass) : null;
          const ns = addStep(rt, { kind: 'error', verb: 'error', title: 'No approved model for this information', titleAr: 'لا يوجد نموذج معتمد لهذه المعلومات', detail: said?.en || e.message, status: 'error' });
          if (said) editStep(rt, ns.id, { result: { summary: said, data: null } });
          finish(rt, 'failed', { error: said ? (rt.user.locale === 'ar' ? said.ar : said.en) : e.message });
          return;
        }
        throw e;
      }
      st.lastDecision = d;
      rt.model = d;
      // Claude with its thinking sent back: the conversation only grows (no shortening of earlier results,
      // the same tools on the last turn), or the thinking in it stops counting (stage 2D).
      const appendOnly = factsFor(d.connection, d.model).appendOnly;
      // Images go only to a model that can see them; another model is told they exist.
      if (st.images.length)
        messages[st.userAt] = {
          role: 'user',
          content: seesImages(d)
            ? [{ type: 'text', text: st.userText }, ...st.images]
            : `${st.userText}\n\n(The person also attached ${st.images.length === 1 ? 'an image' : `${st.images.length} images`}. This model cannot see images; any text read from them is in the attachments, marked machine-read. Say so if the answer depends on what they show.)`,
        };
      const key = `${d.alias.id}|${d.model}`;
      if (key !== st.lastKey) {
        const ms = addStep(rt, { kind: 'model', verb: 'model', title: `${st.lastKey ? 'Switched to' : 'Using'} ${d.alias.name}`, titleAr: `${st.lastKey ? 'التحويل إلى' : 'يستخدم'} ${d.alias.name}`, detail: d.reason, status: 'done' });
        if (d.reasonAr) editStep(rt, ms.id, { result: { summary: { en: d.reason, ar: d.reasonAr }, data: null } });
        setJob(rt, { alias: modelInfo(d) });
        st.lastKey = key;
      }
      // Worked out on the first model turn (and again after a restart), when every feature's tools are registered,
      // and once more when a step switched something on (ToolResult.retool).
      if (!st.specs || !rt.offered) {
        // Two tiers (stage 6F): the core tools in full, the rest listed in the instructions and run through call_tool.
        const tiers = tierSpecs(rt);
        st.specs = tiers.specs;
        rt.offered = new Set(tiers.offered.map((x) => x.name));
        rt.deferred = tiers.deferred.map((x) => x.name);
        st.specChars = JSON.stringify(st.specs).length;
      }
      const specs = st.specs;
      // A part of long work saves its progress before it stops: when its minutes are up, or two turns before its last.
      const part = job.mandate?.long as { endsAt?: string } | undefined;
      if (part && st.wrapBy == null && turn > 0 && turn < cap - 1 && (turn >= cap - 2 || (!!part.endsAt && Date.now() >= Date.parse(part.endsAt)))) {
        st.wrapBy = turn + 2;
        append(rt, st, { role: 'user', content: PART_END });
        addStep(rt, { kind: 'note', verb: 'note', title: 'Time for this part is up; saving progress', titleAr: 'انتهى وقت هذا الجزء؛ يحفظ التقدّم', status: 'done' });
      }
      if (timeLimit && st.wrapBy == null && turn > 0 && workedMs(rt, st) >= timeLimit) {
        st.wrapBy = turn + 1;
        addStep(rt, { kind: 'note', verb: 'limit', title: 'Its time is nearly up; answering with what it has', titleAr: 'أوشكت مهلته على الانتهاء؛ يجيب بما لديه', status: 'done' });
      }
      // The model is getting full: room is made before the turn (stage 2E).
      if ((await makeRoom(rt, st, d, appendOnly)) === 'full') {
        st.full = true;
        limit = true;
        break;
      }
      const lastTurn = turn === cap - 1 || (st.wrapBy != null && turn === st.wrapBy - 1);
      if (lastTurn) append(rt, st, { role: 'user', content: LAST_TURN });
      // A kept process already holds the earlier results as they were first sent: changing them now would only start it again.
      if (saver && !keepsContext(d.connection) && !appendOnly) {
        // Shortening starts at MASK_AT characters, or sooner for a model that holds little (15% of it).
        const maskAt = Math.min(MASK_AT, Math.round(windowOf(d) * 0.15 * charsPerToken(messages)));
        if (!st.masking && results.reduce((n, r) => n + (r.masked ? 0 : r.full.length), 0) > maskAt) st.masking = true;
        const masked: { at: number; stub: string }[] = [];
        if (st.masking)
          for (const r of results)
            if (!r.masked && !r.error && r.turn < turn - 1) {
              r.masked = true;
              messages[r.at] = { ...messages[r.at], content: r.stub };
              st.saved += r.full.length - r.stub.length;
              masked.push({ at: r.at, stub: r.stub });
            }
        if (masked.length && rt.events) rt.eventSeq = T.appendEvent(rt.job.id, 'mask', turn, { items: masked });
      }
      // Pictures from tools (stage 9B): only a model that sees them gets them, and only the two newest, unless
      // the conversation may only grow (a kept process or kept thinking holds them already).
      {
        const sees = seesImages(d);
        const withPics = messages.flatMap((m, i) => (m.role === 'tool' && imagesOf(m.content).length ? [i] : []));
        const keep = new Set(sees ? (keepsContext(d.connection) || appendOnly ? withPics : withPics.slice(-2)) : []);
        for (const i of withPics) if (!keep.has(i)) messages[i] = { ...messages[i], content: picturesAsText(messages[i], sees ? 'the picture taken here was shown before; take a new one with browser_look if it is needed again' : 'a picture was taken here, but the model in use cannot see pictures') };
      }
      const sentChars = messages.reduce((n, m) => n + msgChars(m), 0) + (lastTurn && !appendOnly ? 0 : st.specChars);
      let text = '';
      let usage: Extract<StreamEvent, { type: 'usage' }> | null = null;
      const calls: ToolCall[] = [];
      rt.partial = '';
      rt.partialTurn = turn;
      let clean = new MarkupFilter();
      let turnFirst: number | null = null;
      rt.thought = '';
      const said = (delta: string) => {
        if (!delta) return;
        text += delta;
        if (calls.length) return;
        turnFirst ??= sinceAsked(rt);
        mark(rt, 'first', turnFirst);
        // Each piece says where it goes in the text shown (`at`): a page that joins mid-answer, or gets a
        // piece twice after a reconnect, puts it in place without guessing (web/pages/home/live-text.ts).
        const at = st.carry.length + text.length - delta.length;
        rt.partial = st.carry + text;
        if (job.thread_id) publish(`thread:${job.thread_id}`, 'message.delta', { jobId: job.id, turn, at, delta });
        publish(`job:${job.id}`, 'job.delta', { turn, at, delta });
      };
      // A reply carried on after the output limit keeps adding to the same answer on screen.
      if (job.thread_id && !st.carry) publish(`thread:${job.thread_id}`, 'message.turn', { jobId: job.id, turn });
      const cacheKey = saver ? `sullam-${job.thread_id || job.id}` : undefined;
      const noTools = getConnection(d.connection.id)?.status?.tools === false;
      const sayNoTools = () => {
        if (st.saidNoTools) return;
        st.saidNoTools = true;
        addStep(rt, { kind: 'note', verb: 'note', title: 'This model cannot search the Library or use tools', titleAr: 'هذا النموذج لا يستطيع البحث في المكتبة ولا استخدام الأدوات', status: 'done' });
      };
      if (noTools) sayNoTools();
      let stop: string | undefined;
      let refusalCategory: string | null = null;
      let fell: Fallback | undefined; // another model answered after the one asked declined
      for (let attempt = 0; ; attempt++) {
        let failed = '';
        stop = undefined;
        refusalCategory = null;
        fell = undefined;
        let got = false; // anything the person has seen, or a tool call: too late to start over
        const release = await takeSlot(rt.abort.signal);
        mark(rt, 'model');
        try {
          for await (const ev of chatStream(d, { messages, tools: (lastTurn && !appendOnly) || noTools ? undefined : specs, ...(rt.deferred?.length ? { alsoKnown: rt.deferred } : {}), ...(lastTurn && appendOnly ? { toolChoice: 'none' as const } : {}), maxTokens: outputCap(d), signal: rt.abort.signal, cacheKey, cache: saver, cacheAt: st.userAt - 1, effort, thinkingSummary: true, session: helper && d.connection.kind === 'cli-plan' ? undefined : `job:${job.id}`, ...(planThread(rt) ? { thread: planThread(rt)! } : {}), use: useOf(rt, job.origin === 'chat' ? 'chat' : job.origin) })) {
            if (ev.type === 'reasoning') {
              // Thinking the model shows is passed on as it comes, so the line under the question is not still.
              if (ev.delta && !text) {
                rt.thought = clip((rt.thought || '') + ev.delta, 4000);
                if (job.thread_id) publish(`thread:${job.thread_id}`, 'message.thinking', { jobId: job.id, turn, delta: ev.delta });
              }
            } else if (ev.type === 'text') {
              if (ev.delta) got = true;
              said(clean.push(ev.delta));
            } else if (ev.type === 'tool_call') {
              got = true;
              // What was written before a tool call is a working note, not the answer: it leaves the
              // answer area now and is kept as a step below.
              if (!calls.length && rt.partial) {
                rt.partial = '';
                if (job.thread_id) publish(`thread:${job.thread_id}`, 'message.turn', { jobId: job.id, turn, clear: true });
              }
              calls.push(ev.call);
            } else if (ev.type === 'usage') usage = ev;
            else if (ev.type === 'done') {
              stop = ev.stopReason;
              refusalCategory = ev.refusalCategory ?? null;
              fell = ev.fallback;
            } else if (ev.type === 'error') {
              if (rt.abort.signal.aborted) throw new StopError(rt.stoppedBy);
              failed = ev.message || 'The model failed to answer.';
              break;
            }
          }
        } finally {
          release();
        }
        if (!failed) break;
        // The provider said the request was more than the model holds: remember a lower ceiling for it,
        // make room once, and ask again.
        if (TOO_LONG.test(failed)) {
          noteOverflow(d.connection, d.model, Math.round(sentChars / charsPerToken(messages)));
          if (!got && !st.forcedRoom) {
            st.forcedRoom = true;
            if ((await makeRoom(rt, st, d, appendOnly, true)) !== 'full') {
              addStep(rt, { kind: 'note', verb: 'retry', title: 'The model said it was too long; made room and asked again', titleAr: 'قال النموذج إن الطلب أطول مما يتسع له؛ أفسح مجالًا وأعاد السؤال', status: 'done' });
              usage = null;
              clean = new MarkupFilter();
              continue;
            }
          }
        }
        if (got || attempt >= RETRY_WAITS.length || !TRANSIENT.test(failed)) throw new Error(failed);
        addStep(rt, { kind: 'note', verb: 'retry', title: 'The model was busy. Trying again', titleAr: 'النموذج مشغول. تُعاد المحاولة', detail: clip(failed, 200), status: 'done' });
        await pause(RETRY_WAITS[attempt], rt.abort.signal);
        usage = null;
        clean = new MarkupFilter();
      }
      said(clean.finish());
      if (rt.abort.signal.aborted) throw new StopError(rt.stoppedBy);
      // Some local servers report no counts; estimate from what was sent so the meter is never blank.
      const est = !usage || (usage.inputTokens == null && usage.outputTokens == null);
      const tIn = usage?.inputTokens ?? Math.round(sentChars / charsPerToken(messages));
      const tOut = usage?.outputTokens ?? estimateTokens(text + (calls.length ? JSON.stringify(calls.map((c) => c.arguments)) : ''));
      const tCached = usage?.cachedInputTokens || 0;
      // The provider's own count calibrates the next estimate of how full the model is.
      if (usage?.inputTokens && usage.inputTokens > 0) {
        st.lastIn = usage.inputTokens;
        st.lastChars = sentChars;
      }
      if (getConnection(d.connection.id)?.status?.tools === false) sayNoTools();
      // A local server that counted far fewer tokens than the request kept the rest. Later requests use that size, and the admin is told once.
      if (usage?.inputTokens && (d.connection.kind === 'openai-compatible' || d.connection.kind === 'custom-http')) {
        const estimate = Math.round(sentChars / charsPerToken(messages));
        const reported = usage.inputTokens;
        const wellBelow = estimate >= 6_000 && reported < estimate * 0.7;
        const smallKept = reported >= 1_000 && reported <= 8_192 && estimate >= reported + 100 && estimate >= 3_500;
        if ((wellBelow || smallKept) && noteSilentCut(d.connection, d.model, reported)) {
          const about = Math.round(estimate / 1000) * 1000;
          const grouped = (n: number) => new Intl.NumberFormat('en-GB').format(n);
          const admins = all<{ id: string; locale: string | null }>("SELECT id, locale FROM users WHERE roles_json LIKE '%\"admin\"%' AND source IS NOT 'removed' AND disabled_at IS NULL");
          for (const u of admins) {
            notify(u.id, {
              kind: 'model.context',
              title:
                u.locale === 'ar'
                  ? `احتفظ هذا النموذج بـ ${grouped(reported)} رمزًا من طلب بنحو ${grouped(about)}. تُقصَّر الطلبات التالية حتى تتسع.`
                  : `This model kept ${grouped(reported)} tokens of a request of about ${grouped(about)}. Later requests are shortened to fit.`,
              href: '#/settings/models',
              attention: true,
            });
          }
        }
      }
      st.tin += tIn;
      st.tout += tOut;
      st.tcached += tCached;
      st.answeredBy = usage?.model;
      // The model asked declined and another took over (Claude's refusal fallback): said in the steps,
      // with both models and the reason. When that one declined too, the refusal below says so.
      if (fell) {
        const also = stop === 'refusal';
        addStep(rt, {
          kind: 'model',
          verb: 'model',
          title: `${also ? 'Tried' : 'Answered by'} ${fell.to} after ${fell.from} declined${refusalWhy(fell.category, false)}`,
          titleAr: `${also ? 'جُرّب' : 'أجاب'} ${fell.to} بعد أن رفض ${fell.from}${refusalWhy(fell.category, true)}`,
          status: 'done',
        });
      }
      st.meter.push({ turn, sent: sentChars, full: sentChars + st.saved, in: tIn, out: tOut, cached: tCached, est, masked: results.filter((r) => r.masked).length });
      setJob(rt, { tokens_in: st.tin, tokens_out: st.tout, tokens_cached: st.tcached, usage: { ...usageOf(st.meter, saver, st.reused, rt.timing), ...(rt.measure ? { prompt: rt.measure } : {}) } });
      st.turn = turn + 1;
      // Stopped by the model's output limit: a cut-off answer is carried on where it stopped, and a call
      // whose input was cut off is asked for again. Never on the last turn, and at most CUT_TIMES times.
      if (stop === 'length' && !lastTurn && st.cut < CUT_TIMES && (!calls.length || calls.some((c) => c.arguments?._invalid_json != null))) {
        st.cut++;
        if (calls.length) {
          addStep(rt, { kind: 'note', verb: 'note', title: 'A step was cut off at the length limit; asked again', titleAr: 'انقطعت خطوة عند حدّ الطول؛ طُلبت مرة أخرى', status: 'done' });
          append(rt, st, { role: 'assistant', content: text }, { role: 'user', content: CUT_CALL });
        } else {
          st.carry += text;
          addStep(rt, { kind: 'note', verb: 'note', title: 'The answer was long; carrying on where it stopped', titleAr: 'الإجابة طويلة؛ يتابع من حيث توقّف', status: 'done' });
          append(rt, st, { role: 'assistant', content: text }, { role: 'user', content: CUT_TEXT });
        }
        checkpoint(rt, st);
        continue;
      }
      // A refusal is the answer: no nudge, no check sent back for another round, no carrying on alone.
      if (stop === 'refusal' && !calls.length) {
        const ar = mostlyArabic(job.prompt);
        const before = (st.carry + text).trim();
        addStep(rt, { kind: 'note', verb: 'note', title: `The model declined to answer${refusalWhy(refusalCategory, false)}`, titleAr: `رفض النموذج الإجابة${refusalWhy(refusalCategory, true)}`, status: 'done' });
        const why = refusalWhy(refusalCategory, ar);
        final = before ? `${before}\n\n${refusedCut(ar, why)}` : refusedText(ar, why);
        st.refused = true;
        if (turnFirst != null) mark(rt, 'answer', turnFirst);
        break;
      }
      if (!calls.length && !lastTurn && specs.length && !noTools && !st.nudged && !st.carry && promisedOnly(text)) {
        st.nudged = true;
        rt.partial = '';
        if (job.thread_id) publish(`thread:${job.thread_id}`, 'message.turn', { jobId: job.id, turn, clear: true });
        addStep(rt, { kind: 'note', verb: 'note', title: 'Said what it would do; asked to do it now', titleAr: 'قال ما سيفعله؛ طُلب منه تنفيذه الآن', detail: clip(text.replace(/\s+/g, ' ').trim(), 300), status: 'done' });
        append(rt, st, { role: 'assistant', content: text }, { role: 'user', content: ACT_NOW });
        checkpoint(rt, st);
        continue;
      }
      if (!calls.length) {
        // Before the work is called done it is checked once with fresh eyes. What the check finds
        // missing and more work could meet goes back for one more round; what is still missing after
        // that, or needs the person, or cannot be done here, is said plainly.
        // A part of long work is not the whole work: the run judges its progress instead (server/resident/long.ts).
        const whole = st.carry + text;
        // A helper's findings are checked by the work that asked for them, which reads them all together.
        const check = !part && !helper && (!lastTurn || st.repairs > 0) ? await checkDone(rt, st, whole) : null;
        const longId = (part as { id?: string } | undefined)?.id;
        const claim = longId && longHooks ? longHooks.claimed(longId) : null;
        if (longId && claim) {
          const c = await checkDone(rt, st, `${whole}\n\nDone so far in the whole work (its progress note):\n${claim.map((x) => `- ${x}`).join('\n') || '- nothing'}`);
          if (c && !c.met) {
            longHooks!.notYet(longId, c.points.filter((p) => !p.met).map((p) => `${p.text}${p.why ? ` (${p.why})` : ''}`));
            addStep(rt, { kind: 'note', verb: 'check', title: 'It said the whole work is finished; the check found points still open, so it carries on', titleAr: 'قال إن العمل كله اكتمل؛ وجد التحقق نقاطًا ما زالت مفتوحة، فيستمر', status: 'done' });
          }
        }
        if (check && !check.met) {
          const missing = check.points.filter((p) => !p.met);
          // Only what more steps with the tools could meet goes back. A point that needs the person (an
          // approval, a signature, a sign-in) or cannot be done here is not work for the model: it is said
          // as it is, without extra turns or a second check, and without inviting another way round.
          // A point with no `needs` counts as more work, as before the check said what each point needs
          // (the checker in measure-agent.mts never sets it).
          const work = missing.filter((p) => !p.needs || p.needs === 'more_work');
          if (st.repairs < 1 && work.length) {
            st.repairs++;
            rt.partial = '';
            if (job.thread_id) publish(`thread:${job.thread_id}`, 'message.turn', { jobId: job.id, turn, clear: true });
            st.carry = '';
            append(rt, st, { role: 'assistant', content: text }, { role: 'user', content: repairNote(work, work.length < missing.length) });
            checkpoint(rt, st);
            continue;
          }
          open = missing;
        }
        final = whole;
        limit = lastTurn && !part;
        if (turnFirst != null) mark(rt, 'answer', turnFirst);
        break;
      }
      // What the model said beside its tool calls, as a step; markup alone (a stray <br>) is not a note.
      const note = text.replace(/<\/?(?:br|p|div|span)\s*\/?>/gi, ' ').replace(/\s+/g, ' ').trim();
      if (note) addStep(rt, { kind: 'note', verb: 'note', title: note.slice(0, 300), status: 'done' });
      st.carry = '';
      append(rt, st, { role: 'assistant', content: text, toolCalls: calls });
      st.pending = calls;
      checkpoint(rt, st);
    }
    alive(rt);
    // Said in the language of the conversation, which is not always the language of the account.
    const inAr = mostlyArabic(job.prompt);
    final = final.trim() || (st.full ? (inAr ? FULL_AR : FULL_EN) : limit ? (inAr ? 'لم أتمكن من إنهاء هذا ضمن حد الخطوات.' : 'I could not finish this within the step limit.') : inAr ? EMPTY_AR : EMPTY_EN);
    // What is still open, by what it needs: the person, more work, or nothing that can be done here.
    if (open.length) {
      const ar = mostlyArabic(final);
      const line = (p: (typeof open)[number]) => `- ${p.text}${p.why ? ` (${p.why})` : ''}`;
      const groups: [string, typeof open][] = [
        [ar ? '**يحتاجك:**' : '**Needs you:**', open.filter((p) => p.needs === 'person')],
        [ar ? '**لم يكتمل بعد:**' : '**Not finished yet:**', open.filter((p) => !p.needs || p.needs === 'more_work')],
        [ar ? '**تعذّر هنا:**' : '**Cannot be done here:**', open.filter((p) => p.needs === 'cannot')],
      ];
      for (const [head, items] of groups) if (items.length) final += `\n\n${head}\n${items.map(line).join('\n')}`;
    }
    // A translation, proofread or reformat that did not reach the end of a long file says which parts are left (issue 836).
    const readSpans = S.listSteps(job.id)
      .filter((s) => s.tool === 'read_attachment')
      .map((s) => s.result?.data)
      .filter(Boolean);
    const leftNote = unreadAttachmentNote(job.prompt, readSpans, inAr);
    if (leftNote) final += `\n\n${leftNote}`;
    const citations = S.listCitations(job.id);
    if (job.thread_id) {
      // Files made on the way are shown as cards under the answer.
      const used = shapedBy(rt);
      // In Chat, a request that needs Work shows a button that continues there (round 18).
      const offerWork = !!job.mandate?.chat && S.listSteps(job.id).some((x) => x.tool === OFFER_WORK && x.status === 'done');
      const meta = { ...(limit ? { limit: true } : {}), ...(used ? { used } : {}), ...(offerWork ? { offerWork: true } : {}) };
      const msg = S.addMessage({ threadId: job.thread_id, role: 'assistant', content: final, jobId: job.id, citations, attachments: madeBy(job.id), model: st.lastDecision ? { ...modelInfo(st.lastDecision), ...(st.answeredBy && st.answeredBy !== st.lastDecision.model ? { model: st.answeredBy, asked: st.lastDecision.model } : {}) } : null, meta: Object.keys(meta).length ? meta : null });
      publish(`thread:${job.thread_id}`, 'message.added', msg);
    }
    rt.limit = limit;
    // The process saw everything that answer holds only when Sullam added nothing to it.
    rt.parkPlan = !limit && !open.length && !st.full && !st.refused;
    finish(rt, 'done', { final_text: final });
    if (limit && !job.mandate?.long) continueAlone(rt);
    if (job.thread_id) void foldThread(job.thread_id, st.aliasId);
    if (job.thread_id) void titleThread(job.thread_id, st.aliasId);
  } catch (e) {
    endEarly(rt, e);
  }
}

/** Runs the tool calls of the last model turn that have no result yet, and keeps each result for the next turn. */
async function answerCalls(rt: Runtime, st: LoopState) {
  const turn = st.turn - 1;
  // A call through call_tool runs as the call to the tool it names (stage 6F); its result keeps the name
  // the model used, which some vendors match on. tool_help is answered here, with no step of its own.
  // Arguments that were cut off, or that do not fit the tool's form, are answered here with why: no step,
  // no card. A call picked up after a restart that already has its step carries on as it was.
  const wire = new Map<string, string>();
  const unfit = new Map<string, string>();
  rt.offered ??= new Set(toolsFor(rt).map((x) => x.name));
  const started = (c: ToolCall) => st.recover && c.name !== CALL_TOOL && !!S.stepForCall(rt.job.id, `t${turn}:${c.id}`);
  st.pending = st.pending.map((c) => {
    const u: { call: ToolCall; problem?: string } = started(c) ? { call: c } : unwrapCall(c, rt.offered);
    if (u.call !== c) wire.set(c.id, c.name);
    if (u.problem) unfit.set(c.id, u.problem);
    return u.call;
  });
  const wireName = (c: ToolCall) => wire.get(c.id) || c.name;
  const saver = config.agentLoop.tokenSaver;
  const guard = config.agentLoop.loopGuard && !st.recover;
  const lookup = (c: ToolCall) => {
    const t = getTool(c.name);
    // Helpers run alone and are never answered from an earlier result: each call asks new helpers.
    return !!t && t.risk === 'read' && !t.alwaysApprove && t.name !== 'ask_person' && t.name !== 'update_plan' && t.name !== 'ask_helpers';
  };
  // A look-up whose answer depends on something its input does not name (ToolDef.same) always runs again.
  const reusable = (c: ToolCall) => lookup(c) && !getTool(c.name)?.same;
  const acting =(c: ToolCall) => {
    const t = getTool(c.name);
    return !!t && (t.risk !== 'read' || !!t.alwaysApprove);
  };
  // What makes two calls the same step: the tool, its input and, for a tool that works on something its input
  // does not name (ToolDef.same: the page open in the browser), that thing as it was before the call ran.
  const sigs = new Map<string, string>();
  const sigOf = (c: ToolCall) => {
    let x = sigs.get(c.id);
    if (x === undefined) {
      let mark: string | null = null;
      try {
        mark = getTool(c.name)?.same?.(c.arguments || {}, { user: rt.user, jobId: rt.job.id }) ?? null;
      } catch {
        mark = null;
      }
      x = `${c.name}:${stableJson(c.arguments || {})}${mark ? `@${mark}` : ''}`;
      sigs.set(c.id, x);
    }
    return x;
  };
  // A step asked for three times running, or two steps taken in turn three times each, is a loop.
  const looping = (c: ToolCall) => {
    if (!guard) return false;
    const r = st.recent;
    const x = sigOf(c);
    if (r.length >= 2 && r.at(-1) === x && r.at(-2) === x) return true;
    return r.length >= 5 && r.at(-1) !== x && r.at(-2) === x && r.at(-4) === x && r.at(-1) === r.at(-3) && r.at(-1) === r.at(-5);
  };
  // The same action twice: never for something sent outside; otherwise when nothing else was changed since.
  const twice = (c: ToolCall) => {
    if (!guard || !acting(c)) return false;
    const x = sigOf(c);
    return getTool(c.name)?.risk === 'external' ? st.acts.includes(x) : st.acts.at(-1) === x;
  };
  const noteCall = (c: ToolCall) => {
    st.recent.push(sigOf(c));
    if (st.recent.length > 6) st.recent.shift();
  };
  // The same look-up twice in one job: answer from the first result instead of running it again.
  const keyOf = (c: ToolCall) => (saver && reusable(c) ? `${c.name}:${stableJson(c.arguments || {})}` : '');
  const idOf = (c: ToolCall) => `t${turn}:${c.id}`;
  const run = (c: ToolCall) => (st.recover ? recoverCall(rt, c, idOf(c)) : runTool(rt, c, idOf(c)));
  while (st.pending.length) {
    if (rt.abort.signal.aborted) throw new StopError(rt.stoppedBy);
    const call = st.pending[0];
    // A call that cannot run (cut off, no name for call_tool, arguments that do not fit) is answered with why.
    // It still counts for the loop guard: the same unfit call asked for a third time running is a loop below.
    const problem = unfit.get(call.id);
    if ((problem && !looping(call)) || (!problem && call.name === TOOL_HELP && !wire.has(call.id))) {
      if (problem) noteCall(call);
      const r = problem ? { content: problem, isError: true } : toolHelp(rt, argsObjectOf(call).names);
      append(rt, st, { role: 'tool', toolCallId: call.id, name: wireName(call), content: r.content, ...(r.isError ? { isError: true } : {}) });
      st.results.push({ at: st.messages.length - 1, turn, full: r.content, stub: problem ? 'A call that did not fit its tool.' : 'Tool forms, shown earlier.', masked: false, ...(r.isError ? { error: true } : {}) });
      st.pending = st.pending.slice(1);
      checkpoint(rt, st);
      continue;
    }
    if (looping(call) || twice(call)) {
      const loop = looping(call);
      noteCall(call);
      append(rt, st, { role: 'tool', toolCallId: call.id, name: wireName(call), content: loop ? LOOP_NOTE : TWICE_NOTE, isError: true });
      addStep(rt, {
        kind: 'note',
        verb: 'loop',
        title: loop ? 'Stopped a repeated step and asked for another way' : 'Did not repeat an action already done',
        titleAr: loop ? 'أوقف خطوة مكرّرة وطلب طريقة أخرى' : 'لم يكرّر إجراءً نُفّذ من قبل',
        tool: call.name,
        args: call.arguments,
        status: 'done',
        callId: idOf(call),
      });
      // The second loop ends the work: the next turn answers with what it has.
      if (loop && ++st.loops >= 2 && st.wrapBy == null) st.wrapBy = st.turn + 1;
      st.pending = st.pending.slice(1);
      checkpoint(rt, st);
      continue;
    }
    const key = keyOf(call);
    const prev = key ? st.seen.get(key) : undefined;
    if (prev) {
      const t = getTool(call.name)!;
      noteCall(call);
      const content = prev.masked ? prev.full : `(Same look-up as earlier in this job; its result is above. Use it and cite the same [n].)`;
      st.saved += prev.full.length - content.length;
      st.reused++;
      append(rt, st, { role: 'tool', toolCallId: call.id, name: wireName(call), content });
      // A result shown whole again (the first was shortened) can be shortened again later.
      if (prev.masked) {
        const ref: ResultRef = { at: st.messages.length - 1, turn, full: prev.full, stub: prev.stub, masked: false };
        st.results.push(ref);
        st.seen.set(key, ref);
      }
      addStep(rt, { kind: 'tool', verb: 'read', title: `Reused an earlier result (${t.title.en})`, titleAr: `أعاد استخدام نتيجة سابقة (${t.title.ar || t.title.en})`, tool: call.name, args: call.arguments, detail: 'Same look-up as before, not run again', status: 'done', callId: idOf(call) });
      st.pending = st.pending.slice(1);
      checkpoint(rt, st);
      continue;
    }
    // Look-ups asked for together run side by side. Anything that changes something, asks the person
    // or needs approval runs alone, in the order the model gave.
    // A look-up that works on something its input does not name (the open page) runs alone too, in order.
    const batch = [call];
    if (reusable(call)) {
      const keys = new Set([key]);
      for (const next of st.pending.slice(1)) {
        if (batch.length >= READ_AT_ONCE || !reusable(next)) break;
        const k = keyOf(next);
        if (k && (keys.has(k) || st.seen.has(k))) break;
        keys.add(k);
        batch.push(next);
      }
    }
    batch.forEach(noteCall);
    let out: Ran[];
    if (batch.length === 1) out = [await run(call)];
    else {
      const settled = await Promise.allSettled(batch.map(run));
      const bad = settled.find((x) => x.status === 'rejected') as PromiseRejectedResult | undefined;
      if (bad) throw bad.reason;
      out = settled.map((x) => (x as PromiseFulfilledResult<Ran>).value);
    }
    // A call that can change something (a file written, a record saved) makes every earlier look-up stale:
    // the next look-up runs again instead of answering from before the change.
    if (batch.some((c) => getTool(c.name)?.risk !== 'read')) st.seen.clear();
    batch.forEach((c, i) => {
      const r = out[i];
      const content = r.content.length > MAX_TOOL_CONTENT ? cutText(r.content, MAX_TOOL_CONTENT) + '\n…(cut)' : r.content;
      // A tool's pictures (stage 9B) go with its result to a model that sees them; another is told.
      const pics = r.images?.length ? r.images : null;
      const sees = !!pics && !!st.lastDecision && seesImages(st.lastDecision);
      const body: ChatMessage['content'] = pics && sees ? [{ type: 'text', text: content }, ...pics.map((p) => ({ type: 'image' as const, mime: p.mime, data: p.data }))] : pics ? `${content}\n\n(A picture was taken, but the model in use cannot see pictures. Work from the page's text.)` : content;
      append(rt, st, { role: 'tool', toolCallId: c.id, name: wireName(c), content: body, ...(r.isError ? { isError: true } : {}) });
      const ref: ResultRef = { at: st.messages.length - 1, turn, full: content, stub: stubFor(c.name, r), masked: false, ...(r.isError || c.name === 'ask_helpers' ? { error: true } : {}) };
      st.results.push(ref);
      const k = keyOf(c);
      if (k && !r.isError) st.seen.set(k, ref);
      if (acting(c) && !r.isError) st.acts.push(sigOf(c));
    });
    st.pending = st.pending.slice(batch.length);
    checkpoint(rt, st);
  }
  st.recover = false;
}

/**
 * A tool call that was in progress when the app stopped. Looking something up is simply done again.
 * An action is never repeated on a guess: when it may already have gone through, the person is asked.
 */
async function recoverCall(rt: Runtime, call: ToolCall, callId: string): Promise<Ran> {
  const step = S.stepForCall(rt.job.id, callId);
  const t = getTool(call.name);
  if (!step || !t) return runTool(rt, call, callId);
  // Still waiting for a person: the same request, on the same step.
  if (step.status === 'waiting') return runTool(rt, call, callId, step);
  if (t.name === 'ask_person' && step.status === 'done') {
    const q = S.listQuestions("status = 'answered' AND step_id = ?", step.id)[0];
    if (q?.answer) return { content: `The person answered: "${q.answer}".`, summary: `Answered: ${q.answer}` };
  }
  if ((t.risk === 'read' && !t.alwaysApprove) || t.name === 'update_plan') return runTool(rt, call, callId, step);
  if (step.status === 'done') return { content: `This action was completed before Sullam restarted${step.detail ? ` (${clip(step.detail, 200)})` : ''}. Its full result was not kept. Do not run it again; look the outcome up if you need it.`, summary: step.detail || undefined };
  if (step.status !== 'running') return { content: `This was not done${step.detail ? `: ${clip(step.detail, 200)}` : ''}.`, isError: true };
  return askAboutInFlight(rt, call, callId, step);
}

const IN_FLIGHT = {
  done: { en: 'It was done', ar: 'تمّ بالفعل' },
  again: { en: 'Do it again', ar: 'نفّذه مرة أخرى' },
  skip: { en: 'Skip it', ar: 'تخطَّه' },
};

async function askAboutInFlight(rt: Runtime, call: ToolCall, callId: string, step: S.StepRow): Promise<Ran> {
  const ar = rt.user.locale === 'ar';
  const said = (o: { en: string; ar: string }) => (ar ? o.ar : o.en);
  const question = ar ? `كان الإجراء «${step.title}» قيد التنفيذ عندما توقف سُلّم. هل اكتمل؟` : `“${step.title}” was in progress when Sullam stopped. Did it go through?`;
  const asked = S.stepForCall(rt.job.id, `${callId}:asked`);
  const qStep = asked && asked.status === 'waiting' ? asked : addStep(rt, { kind: 'question', verb: 'ask', title: question, callId: `${callId}:asked` });
  const a = await putQuestion(rt, qStep.id, {
    question,
    why: ar ? 'لا يكرّر سُلّم إجراءً ربما نُفّذ من قبل.' : 'Sullam does not repeat an action that may already have happened.',
    options: [
      { id: 'done', label: said(IN_FLIGHT.done) },
      { id: 'again', label: said(IN_FLIGHT.again) },
      { id: 'skip', label: said(IN_FLIGHT.skip) },
    ],
  });
  const answer = a.answer.trim();
  editStep(rt, qStep.id, { status: 'done', detail: `You answered: ${clip(answer, 200)}` });
  const is = (o: { en: string; ar: string }) => answer === o.en || answer === o.ar;
  if (is(IN_FLIGHT.again)) return runTool(rt, call, callId, step);
  if (is(IN_FLIGHT.done)) {
    editStep(rt, step.id, { status: 'done', detail: 'Confirmed by you after a restart' });
    return { content: 'The person confirmed that this action was completed before Sullam restarted. Its result was not kept. Do not run it again.', summary: 'Confirmed done' };
  }
  if (is(IN_FLIGHT.skip)) {
    editStep(rt, step.id, { status: 'skipped', detail: 'Skipped by you after a restart' });
    return { content: 'This was not done: the person chose to skip it after Sullam restarted. Carry on without it and say so in the answer.', isError: true };
  }
  editStep(rt, step.id, { status: 'skipped', detail: `Not repeated after a restart. You said: ${clip(answer, 160)}` });
  return { content: `This action was in progress when Sullam restarted and was not repeated. Asked whether it went through, the person said: "${clip(answer, 400)}". Act on that.`, isError: true };
}

const mostlyArabic = (s: string) => {
  const head = s.slice(0, 400);
  let ar = 0;
  for (let i = 0; i < head.length; i++) if (isArabicChar(head.charCodeAt(i))) ar++;
  return ar > head.length * 0.3;
};

function stubFor(name: string, r: ToolResult & { cites?: number[] }) {
  const cites = r.cites?.length ? ` Sources ${r.cites.map((n) => `[${n}]`).join('')} can still be cited.` : '';
  const sum = r.summary ? `: ${clip(r.summary, 160)}` : '';
  return `[Earlier result of ${name}, shortened to save space${sum}.${cites} Call the tool again if you need the full text.]`;
}

function msgChars(m: ChatMessage) {
  const body = typeof m.content === 'string' ? m.content.length : m.content.reduce((n, p) => n + (p.type === 'text' ? p.text.length : PICTURE_CHARS), 0);
  return body + (m.toolCalls?.length ? JSON.stringify(m.toolCalls.map((c) => [c.name, c.arguments])).length : 0);
}


function charsPerToken(messages: ChatMessage[]) {
  let all = 0;
  let ar = 0;
  for (const m of messages) {
    const s = typeof m.content === 'string' ? m.content : '';
    all += s.length;
    for (let i = 0; i < s.length; i++) if (isArabicChar(s.charCodeAt(i))) ar++;
  }
  return all ? 4 - 1.5 * (ar / all) : 4;
}

function usageOf(turns: S.TurnUsage[], saver: boolean, reused: number, timing?: S.JobTiming): S.JobUsage {
  return { saver, turns, sent: turns.reduce((n, t) => n + t.sent, 0), full: turns.reduce((n, t) => n + t.full, 0), reused, ...(timing ? { timing } : {}) };
}

/** Milliseconds since the person asked. */
const sinceAsked = (rt: Runtime) => Math.max(0, Date.now() - Date.parse(rt.job.created_at));
/** Writes one timing mark once; later calls leave it as it is. */
function mark(rt: Runtime, k: 'model' | 'first' | 'answer', at = sinceAsked(rt)) {
  rt.timing ??= {};
  if (rt.timing[k] == null) rt.timing[k] = at;
}

/** JSON with sorted keys, so the same arguments in a different order count as the same call. */
function stableJson(v: any): string {
  if (Array.isArray(v)) return `[${v.map(stableJson).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stableJson(v[k])}`).join(',')}}`;
  return JSON.stringify(v ?? null);
}

function newRuntime(job: S.JobRow, user: User, rung: Rung, desk: DeskContext | null, attachments: AttachmentRow[] = [], earlier: AttachmentRow[] = []): Runtime {
  let markEnded = () => {};
  const ended = new Promise<void>((r) => (markEnded = r));
  const rt: Runtime = { job, user, rung, dataClass: (job.data_class as DataClass) || 'internal', abort: new AbortController(), waiters: new Map(), autoApprove: new Set(), answers: new Map(), desk, attachments, earlier, ended, markEnded };
  live.set(job.id, rt);
  syncAwake();
  return rt;
}

/** A person's model choice counts only when the admin allows the picker, or when it is their own account. */
function pickedAlias(aliasId: string | null | undefined, userId: string): string | null {
  if (!aliasId) return null;
  const policy = getModelsPolicy();
  const a = getAlias(aliasId);
  if (a?.owner === userId && policy.personalKeys) return aliasId;
  return policy.userPicker ? aliasId : null;
}

export async function startChatJob(input: StartJobInput): Promise<StartedJob> {
  const user = getUserById(input.userId);
  if (!user) throw new Error(`Unknown user ${input.userId}`);
  // One piece of work per conversation: a message for a conversation Sullam is working in waits, joins
  // the work, stops it, or is refused (StartJobInput.whenBusy). It never starts a second answer beside it.
  const asked0 = input.threadId ? S.getThread(input.threadId) : undefined;
  // A conversation of theirs that holds more than their clearance now covers takes no more messages: an answer
  // in it would carry what it holds.
  for (const t of [asked0, !asked0 && input.sideOf ? S.getThread(input.sideOf) : undefined])
    if (t && t.user_id === user.id && !mayReadThread(user, t)) throw new Error(aboveClearance(user));
  const busyRt = asked0 && asked0.user_id === user.id ? liveOn(asked0.id) : undefined;
  if (busyRt && asked0) return whileBusy(input, user, asked0, busyRt);
  const max = config.agentLoop.maxJobsPerPerson;
  // Workflows and the resident agent keep their own limits (server/resident/router.ts).
  if (max > 0 && input.origin !== 'routine' && input.origin !== 'agent' && activeJobsFor(user.id) >= max) {
    const en = `You already have ${max === 1 ? '1 job' : `${max} jobs`} working. Wait for one to finish or stop one, then try again.`;
    const ar = `لديك ${max === 1 ? 'مهمة قيد العمل' : `${max} مهام قيد العمل`} الآن. انتظر انتهاءها أو أوقفها، ثم حاول مرة أخرى.`;
    throw new BusyError(user.locale === 'ar' ? ar : en, { ar, code: 'jobs-full' });
  }
  // The person's limit for everything in a day (Settings → Usage, off unless they set one).
  if ((input.origin || 'chat') === 'chat') {
    const over = allBlocked(user.id);
    if (over) throw new BusyError(user.locale === 'ar' ? over.ar : over.en, { ar: over.ar });
  }
  const desk = deskCtx(input.deskId, input.taskId, user);
  // A desk lends its rules, its autonomy level and its viewers to the job: only its own people may use it.
  if (input.deskId && (input.origin || 'chat') === 'chat' && (!desk || desk.member === false)) throw new Error(user.locale === 'ar' ? 'لست عضوًا في هذا المكتب.' : 'You are not a member of this desk.');
  let thread = input.threadId ? S.getThread(input.threadId) : undefined;
  if (thread && thread.user_id !== user.id) throw new Error('That conversation belongs to someone else.');
  // A side chat hangs off the conversation it is about; a first message creates it.
  const sideOf = !thread && input.sideOf ? S.getThread(input.sideOf) : undefined;
  if (input.sideOf && !thread && (!sideOf || sideOf.user_id !== user.id)) throw new Error('That conversation belongs to someone else.');
  const attached = claimAttachments(user, input.attachments, thread?.id ?? null);
  // What was on screen (sent from inside another system) is context for the model, not part of the title.
  const asked = input.prompt.replace(/\n\n\(On screen[^\n]*\)\s*$/, '');
  // A title that is only the start of what was typed is replaced by a written one after the first answer.
  const titleAuto = (input.origin || 'chat') === 'chat' && (!input.title || input.title === input.prompt || input.title === asked);
  // An edited message replaces what followed it. Checked here, done below once the job can start.
  const edited = input.editOf && thread ? S.getMessage(input.editOf) : undefined;
  if (input.editOf) {
    const ar = user.locale === 'ar';
    if (!thread || !edited || edited.thread_id !== thread.id || edited.role !== 'user' || !['chat', 'branch', 'side'].includes(thread.kind)) throw new Error(ar ? 'لا يمكن تعديل هذه الرسالة.' : 'That message cannot be edited.');
    if (S.threadBusy(thread.id)) {
      const en = 'Sullam is still working in this conversation. Wait for it to finish or stop it, then edit.';
      const arStill = 'ما زال Sullam يعمل في هذه المحادثة. انتظر انتهاءه أو أوقفه ثم عدّل.';
      throw new BusyError(ar ? arStill : en, { ar: arStill });
    }
  }
  if (!thread) thread = S.createThread(user.id, clip(input.title || asked, 70), input.deskId ?? sideOf?.desk_id, { ...(sideOf ? { kind: 'side' as const, parentId: sideOf.id } : input.task ? { kind: input.origin === 'agent' ? ('agent' as const) : ('task' as const) } : { projectId: input.projectId ?? null, mode: input.mode }), titleAuto });

  // Everything asked in a task's conversation is worked on alone, in the background.
  const task = thread.kind === 'task' || thread.kind === 'agent';
  // "Continue" after the step limit: the same work goes on, with the same mandate, plan and finish line.
  const prev = input.continueOf ? S.getJob(input.continueOf) : undefined;
  // A branch copies its parent's messages, so an answer copied from the parent can be continued in the branch.
  const carry = prev && prev.user_id === user.id && (prev.thread_id === thread.id || (!!thread.parent_id && prev.thread_id === thread.parent_id)) ? prev : undefined;
  const { spoken: _spoken, ...carried } = (carry?.mandate || {}) as NonNullable<StartJobInput['mandate']>;
  const base: StartJobInput['mandate'] = carry ? { ...carried, ...(input.mandate || {}), goal: carry.mandate?.goal || carry.prompt } : input.mandate;
  // An agent's own conversation: everything said there is worked on as that agent, with its model unless another was picked.
  const owner = thread.kind === 'agent_chat' && !base?.agent ? chatAgent(thread.id, user.id) : null;
  // A task works as one of the person's agents: the one named, else their default (its instructions and journal).
  const asAgent = owner ? owner.agent : task && !base?.agent ? defaultAgentBrief(user.id) : null;
  let mandate = task ? { ...(base || {}), autonomous: true, ...(asAgent ? { agent: asAgent } : {}) } : asAgent ? { ...(base || {}), agent: asAgent } : (base ?? null);
  // Chat or Work (round 18) is the conversation's, read for every piece of work: never what earlier work carried.
  if (mandate?.chat) {
    const { chat: _was, ...rest } = mandate;
    mandate = Object.keys(rest).length ? rest : null;
  }
  // A message from the desktop app's Chat tab (chatOnly) already answers only, with its own list of tools.
  if (!mandate?.chatOnly && chatMode(input, thread)) mandate = { ...(mandate || {}), chat: true };
  // A conversation that hangs off another without a copy of its messages reads the other as background.
  const about = thread.parent_id && thread.branch_seq == null ? S.getThread(thread.parent_id) : undefined;
  const mine = new Set(attached.map((a) => a.id));
  const earlier = threadAttachments(thread.id).filter((a) => !mine.has(a.id) && a.user_id === user.id);
  const rung = rungFor({ ...input, mandate: mandate || undefined }, desk);
  // Everything that could refuse this turn has been checked: only now does the edited message, with what followed it, leave.
  const earlierVersion = edited ? keepVersion(thread, edited.seq) : null;
  let job = S.insertJob({
    thread_id: thread.id,
    user_id: user.id,
    // A conversation is as sensitive as the most sensitive work in it (a branch: the answers it copied; a side
    // chat: the conversation it reads), and everything said there comes back as history: the next message starts
    // at that class, as does work handed on from sensitive work (dataClass). Never lower; it can only rise.
    data_class: highestClass([S.threadClass(thread.id), input.dataClass]),
    desk_id: input.deskId ?? thread.desk_id ?? null,
    task_id: input.taskId ?? null,
    title: clip(input.title || asked, 90),
    prompt: input.prompt,
    origin: input.origin || 'chat',
    rung,
    mandate,
    background: input.background || task ? 1 : 0,
  });
  for (const src of input.outside || []) markOutside(job, src, { request: true });
  if (carry?.plan?.steps?.length) job = S.updateJob(job.id, { plan: { steps: carry.plan.steps, ...(carry.plan.doneWhen?.length ? { doneWhen: carry.plan.doneWhen } : {}) } });
  const history = threadHistory(thread.id, job.id);
  const skills = input.mandate?.skills?.map(({ id, slug, name, icon }) => ({ id, slug, name, icon }));
  // Not the person's own words: a routine, one of their agents, another program, a desk task, or Sullam carrying on alone.
  const from = sentFor(input);
  const meta =
    skills?.length || input.mandate?.effort || input.mandate?.spoken || input.mandate?.heard || input.secondOpinion || earlierVersion || from
      ? { ...(skills?.length ? { skills } : {}), ...(input.mandate?.effort ? { effort: input.mandate.effort } : {}), ...(input.mandate?.spoken ? { voice: true } : {}), ...(input.mandate?.heard ? { heard: input.mandate.heard } : {}), ...(input.secondOpinion ? { secondOpinion: input.secondOpinion } : {}), ...(earlierVersion ? { edited: { earlier: earlierVersion } } : {}), ...(from ? { from } : {}) }
      : null;
  const um = S.addMessage({ threadId: thread.id, role: 'user', content: input.display?.trim() || input.prompt, jobId: job.id, attachments: attached.map((a) => ({ ...attachmentBrief(a), sent: true, threadId: thread.id })), meta });
  linkToMessage(attached, thread.id, um.id);
  publish(`thread:${thread.id}`, 'message.added', um);
  const rt = newRuntime(job, user, rung, desk, attached, earlier);
  rt.picked = pickedAlias(input.aliasId || owner?.aliasId || null, user.id);
  if (about && about.user_id === user.id) rt.context = sideContext(about);
  // What the conversation itself brings (a meeting's transcript so far), read fresh for each job.
  const own = threadContext(thread.id, user.id);
  if (own) rt.context = rt.context ? `${rt.context}\n\n${own}` : own;
  // Every kind of work carries on after a restart, except work whose starter waits for its answer in memory.
  rt.resumable = input.onRestart !== 'stop';
  if (carry) rt.handoff = handoffNote(carry);
  emitJob(rt);
  const done = (async () => {
    await new Promise((r) => setImmediate(r));
    await runChat(rt, history, rt.picked ?? null);
    const j = S.getJob(job.id)!;
    return { status: j.status, text: j.final_text || '' };
  })();
  return { jobId: job.id, threadId: thread.id, done };
}

// ---- messages while it works (docs/CORE_ROADMAP.md, stage 2A) ----------------------------------------

/** At most this many messages join one piece of work; more wait for the next. */
const STEER_MAX = 5;
const STEER_HEAD = '[Added by the person while you were working. Take it into account from here on; it does not replace the request above.]';
/** Who is waiting to hear what became of a waiting message (Telegram, a test). */
const settledBy = new Map<string, (r: { status: string; text: string } | Promise<{ status: string; text: string }>) => void>();
const settledWith = (id: string, r: { status: string; text: string } | Promise<{ status: string; text: string }>) => {
  settledBy.get(id)?.(r);
  settledBy.delete(id);
};

/** The work going on in a conversation now, if any. */
function liveOn(threadId: string): Runtime | undefined {
  for (const r of live.values()) if (r.job.thread_id === threadId && !r.dead && !['done', 'failed', 'stopped'].includes(r.job.status)) return r;
  return undefined;
}

const publishQueue = (threadId: string) => publish(`thread:${threadId}`, 'thread.queue', { items: Q.queueView(threadId) });

/** Who sent a job's request when it was not the person typing it; undefined when it was. */
function sentFor(input: StartJobInput): NonNullable<S.MessageRow['meta']>['from'] {
  if (input.mandate?.cont || input.fixedWords) return 'sullam';
  const o = input.origin;
  return o && o !== 'chat' ? o : undefined;
}

/** What a message does when the conversation is busy, unless the caller says. */
function busyDefault(origin: StartJobInput['origin']): NonNullable<StartJobInput['whenBusy']> {
  if (!origin || origin === 'chat') return 'steer';
  if (origin === 'agent') return 'wait';
  if (origin === 'mcp' || origin === 'a2a' || origin === 'api') return 'reject';
  return 'after';
}

/**
 * Whether what the person asks in this conversation is worked on in Chat mode (round 18). Never a task or an
 * assistant's own work or conversation, and not a message from the desktop app's Chat tab, which answers
 * only whatever the conversation's mode (toolrun.ts chatMandate).
 */
const chatMode = (input: StartJobInput, thread: S.ThreadRow) =>
  (input.origin || 'chat') === 'chat' && thread.mode === 'chat' && !input.mandate?.chatOnly && thread.kind !== 'task' && thread.kind !== 'agent' && thread.kind !== 'agent_chat';

async function whileBusy(input: StartJobInput, user: User, thread: S.ThreadRow, busy: Runtime): Promise<StartedJob> {
  const ar = user.locale === 'ar';
  const stillEn = 'Sullam is still working in this conversation. Wait for it to finish or stop it, then edit.';
  const stillAr = 'ما زال Sullam يعمل في هذه المحادثة. انتظر انتهاءه أو أوقفه ثم عدّل.';
  const still = ar ? stillAr : stillEn;
  if (input.editOf) throw new BusyError(still, { ar: stillAr });
  let mode = input.whenBusy ?? busyDefault(input.origin);
  // Joining the work in hand keeps its model, thinking level, rung and files: anything else waits for the next piece.
  if (
    mode === 'steer' &&
    (!!input.attachments?.length ||
      !!input.mandate?.skills?.length ||
      !!input.secondOpinion ||
      !!input.continueOf ||
      !!input.mandate?.spoken ||
      !!input.mandate?.web ||
      (input.mandate?.rung ?? null) !== (busy.job.mandate?.rung ?? null) ||
      chatMode(input, thread) !== !!busy.job.mandate?.chat ||
      (input.mandate?.effort ?? null) !== (busy.job.mandate?.effort ?? null) ||
      (pickedAlias(input.aliasId, user.id) ?? null) !== (busy.picked ?? null))
  )
    mode = 'after';
  if (mode === 'reject') {
    const en = 'Sullam is still working in this conversation. Wait for it to finish, or stop it.';
    const arBusy = 'ما زال Sullam يعمل في هذه المحادثة. انتظر انتهاءه أو أوقفه.';
    throw new BusyError(ar ? arBusy : en, { ar: arBusy });
  }
  if (mode === 'wait' || mode === 'stop') {
    if (mode === 'stop') halt(busy, user.name);
    for (let r: Runtime | undefined = busy; r; r = liveOn(thread.id)) await r.ended;
    return startChatJob({ ...input, whenBusy: mode === 'stop' ? 'after' : 'wait' });
  }
  if (Q.waiting(thread.id).length >= Q.QUEUE_MAX) {
    const en = `${Q.QUEUE_MAX} messages are already waiting in this conversation. Wait for Sullam to reach them, or take one back.`;
    const arFull = `تنتظر ${Q.QUEUE_MAX} رسائل في هذه المحادثة. انتظر حتى يصل إليها سُلّم، أو استرجع إحداها.`;
    throw new BusyError(ar ? arFull : en, { ar: arFull });
  }
  const q = Q.enqueue(thread.id, user.id, mode, { ...input, threadId: thread.id, whenBusy: undefined });
  publishQueue(thread.id);
  const done = new Promise<{ status: string; text: string }>((resolve) => settledBy.set(q.id, resolve));
  return { jobId: busy.job.id, threadId: thread.id, done, queued: { id: q.id, mode } };
}

/** At the top of a model turn: what the person sent meanwhile is added to the work, in order. */
function takeSteers(rt: Runtime, st: LoopState) {
  const tid = rt.job.thread_id!;
  const room = STEER_MAX - st.steers.length;
  if (room <= 0) return;
  const items = Q.waiting(tid)
    .filter((q) => q.mode === 'steer' && q.user_id === rt.job.user_id)
    .slice(0, room);
  if (!items.length) return;
  for (const q of items) {
    const text = (q.input.display || q.input.prompt || '').trim();
    if (!text) continue;
    const msg = S.addMessage({ threadId: tid, role: 'user', content: text, jobId: rt.job.id, meta: { steer: true } });
    publish(`thread:${tid}`, 'message.added', msg);
    addStep(rt, { kind: 'note', verb: 'steer', title: `You added: ${clip(text, 200)}`, titleAr: `أضفتَ: ${clip(text, 200)}`, status: 'done' });
    append(rt, st, { role: 'user', content: `${STEER_HEAD}\n${text}` });
    st.steers.push(text);
    Q.settle(q.id, 'steered', rt.job.id);
    settledWith(q.id, { status: 'steered', text: '' });
    // The record says that it happened, not what was said.
    ledger({ actor: rt.job.user_id, actorType: 'user', action: 'job.steered', subject: rt.job.id, deskId: rt.job.desk_id, jobId: rt.job.id, summary: `${rt.user.name} added to the work in hand: ${workName(rt.job)}` });
  }
  publishQueue(tid);
  checkpoint(rt, st);
}

/** The conversation is free: the next waiting message starts (words sent one after another go as one). */
async function drainQueue(threadId: string) {
  if (liveOn(threadId)) return;
  const items = Q.waiting(threadId).filter((q) => q.mode !== 'held');
  if (!items.length) return;
  const first = items[0];
  const group = [first];
  if (Q.wordsOnly(first)) for (const q of items.slice(1)) if (Q.wordsOnly(q) && q.user_id === first.user_id) group.push(q);
  else break;
  const join = (k: 'prompt' | 'display') => group.map((q) => (k === 'display' ? q.input.display || q.input.prompt : q.input.prompt)).join('\n\n');
  const input: StartJobInput = group.length === 1 ? first.input : { ...first.input, prompt: join('prompt'), display: join('display') };
  try {
    const started = await startChatJob({ ...input, threadId, whenBusy: 'after' });
    for (const q of group) {
      Q.settle(q.id, 'started', started.jobId);
      settledWith(q.id, started.done);
    }
  } catch (e) {
    const why = (e as Error).message;
    for (const q of group) {
      Q.settle(q.id, 'withdrawn');
      settledWith(q.id, { status: 'failed', text: why });
    }
    const u = getUserById(first.user_id);
    const m = S.addMessage({ threadId, role: 'assistant', content: u?.locale === 'ar' ? `_لم تُرسل رسالتك المنتظرة: ${why}_\n\n> ${clip(join('display'), 600)}` : `_Your waiting message was not sent: ${why}_\n\n> ${clip(join('display'), 600)}` });
    publish(`thread:${threadId}`, 'message.added', m);
  }
  publishQueue(threadId);
}

/** The person took a waiting message back. Returns it for the message box: its words, files, skills and Web switch. */
export function withdrawQueued(user: User, threadId: string, qid: string): { text: string; attachments: ReturnType<typeof attachmentBrief>[]; skills: string[]; web: boolean } | { error: string; status: 404 } {
  const q = Q.getQueued(qid);
  if (!q || q.thread_id !== threadId || q.user_id !== user.id || q.status !== 'waiting') return { error: 'That message is no longer waiting.', status: 404 };
  Q.settle(q.id, 'withdrawn');
  settledWith(q.id, { status: 'withdrawn', text: '' });
  publishQueue(threadId);
  const files = (q.input.attachments || []).map((id) => getAttachment(id)).filter((a): a is AttachmentRow => !!a && a.user_id === user.id);
  return { text: q.input.display || q.input.prompt || '', attachments: files.map(attachmentBrief), skills: (q.input.mandate?.skills || []).map((s) => s.id), web: !!q.input.mandate?.web };
}

/** "Stop and send now": the work in hand stops, and this message starts first. */
export function sendQueuedNow(user: User, threadId: string, qid: string): { ok: true } | { error: string; status: 404 } {
  const q = Q.getQueued(qid);
  if (!q || q.thread_id !== threadId || q.user_id !== user.id || q.status !== 'waiting') return { error: 'That message is no longer waiting.', status: 404 };
  Q.setMode(q.id, 'now');
  const busy = liveOn(threadId);
  if (busy) halt(busy, user.name);
  else void drainQueue(threadId);
  publishQueue(threadId);
  return { ok: true };
}

/** Waiting messages for the conversation page. */
export const queueFor = (threadId: string) => Q.queueView(threadId);

// ---- structured jobs (deterministic work that still shows up as a job) ------------------------------
export interface StepHandle {
  id: string;
  done(detail?: string | null, result?: any): void;
  fail(detail: string): void;
  update(patch: { title?: string; detail?: string | null }): void;
}

export interface StructuredCtx {
  jobId: string;
  user: User;
  rung: Rung;
  signal: AbortSignal;
  step(s: { kind?: S.StepKind; verb: string; title: string; titleAr?: string | null; detail?: string | null; tool?: string | null; args?: any }): StepHandle;
  plan(steps: string[]): void;
  advance(): void;
  cite(c: Citation): number;
  touchClass(c: DataClass): void;
  /** Ask a person to approve an action; resolves true when approved. */
  approve(a: { tool: string; risk: ToolDef['risk']; args?: any; preview: string; reason: string; assignee?: string; stepId?: string }): Promise<boolean>;
  checkStop(): void;
}

export async function runStructuredJob(
  input: { title: string; prompt?: string; userId: string; deskId?: string | null; taskId?: string | null; origin?: StartJobInput['origin']; rung?: Rung; background?: boolean },
  fn: (ctx: StructuredCtx) => Promise<string>,
): Promise<StartedJob> {
  const user = getUserById(input.userId);
  if (!user) throw new Error(`Unknown user ${input.userId}`);
  const desk = deskCtx(input.deskId, input.taskId, user);
  const rung = input.rung || desk?.rung || 'draft';
  const job = S.insertJob({ user_id: user.id, desk_id: input.deskId ?? null, task_id: input.taskId ?? null, title: input.title, prompt: input.prompt || input.title, origin: input.origin || 'desk', rung, background: input.background ? 1 : 0 });
  const rt = newRuntime(job, user, rung, desk);
  const ctx: StructuredCtx = {
    jobId: job.id,
    user,
    rung,
    signal: rt.abort.signal,
    step: (s) => {
      const row = addStep(rt, { kind: s.kind || 'tool', verb: s.verb, title: s.title, titleAr: s.titleAr ?? null, detail: s.detail ?? null, tool: s.tool ?? null, args: s.args });
      return {
        id: row.id,
        done: (detail, result) => {
          editStep(rt, row.id, { status: 'done', ...(detail !== undefined ? { detail } : {}), ...(result !== undefined ? { result } : {}) });
        },
        fail: (detail) => editStep(rt, row.id, { status: 'error', detail }),
        update: (patch) => editStep(rt, row.id, patch),
      };
    },
    plan: (steps) => setPlan({ jobId: job.id } as ToolContext, steps),
    advance: () => advancePlan(rt),
    cite: (c) => S.addCitation(job.id, c),
    touchClass: (c) => touch(rt, c),
    approve: async (a) => {
      const stepId = a.stepId || addStep(rt, { kind: 'approval', verb: verbFor({ name: a.tool, risk: a.risk }), title: a.preview, tool: a.tool, args: a.args }).id;
      const res = await requestApproval(rt, stepId, { name: a.tool, risk: a.risk }, a.args ?? null, a.preview, a.reason, a.assignee || approverFor(rt, { risk: a.risk } as ToolDef));
      if (res.status === 'approved' && !stillFor(undefined, rt.user)) {
        editStep(rt, stepId, { status: 'denied', detail: 'Not done: the access of the person this work is for changed while it waited.' });
        return false;
      }
      editStep(rt, stepId, { status: res.status === 'approved' ? 'done' : 'denied', detail: res.lapsed ? `Nobody answered within ${res.lapsed} hours` : `${res.status === 'approved' ? 'Approved' : 'Rejected'} by ${getUserById(res.by)?.name || res.by}${res.note ? `: ${res.note}` : ''}` });
      return res.status === 'approved';
    },
    checkStop: () => {
      if (rt.abort.signal.aborted) throw new StopError(rt.stoppedBy);
    },
  };
  emitJob(rt);
  const done = (async () => {
    await new Promise((r) => setImmediate(r));
    setJob(rt, { status: 'running', started_at: new Date().toISOString() });
    ledger({ actor: user.id, actorType: 'agent', action: 'job.started', subject: job.id, deskId: job.desk_id, jobId: job.id, summary: `${user.name} started: ${job.title}`, data: { origin: job.origin, rung } });
    try {
      const text = await fn(ctx);
      finish(rt, 'done', { final_text: text });
    } catch (e) {
      if (e instanceof StopError || rt.abort.signal.aborted) {
        addStep(rt, { kind: 'note', verb: 'stop', title: `Stopped by ${rt.stoppedBy || 'a person'}`, status: 'done' });
        finish(rt, 'stopped');
      } else {
        const said = plainError(e, 'Something went wrong while working on this. Try again.', `job ${rt.job.id}`);
        addStep(rt, { kind: 'error', verb: 'error', title: 'Something went wrong', detail: said, status: 'error' });
        finish(rt, 'failed', { error: said });
      }
    }
    const j = S.getJob(job.id)!;
    return { status: j.status, text: j.final_text || '' };
  })();
  return { jobId: job.id, threadId: '', done };
}

// ---- visibility -------------------------------------------------------------------------------------
/**
 * Who may see a piece of work.
 *   own    it is theirs.
 *   view   it is someone else's, they have a reason to see it (an administrator, an auditor, the desk's
 *          people, whoever must approve a step of it) and their clearance covers what it read.
 *   class  the same people when their clearance does not cover it: nothing of it is shown, whatever their
 *          role or seat.
 *   null   everyone else.
 * Job detail, proof of work, the lists, search and the live stream all ask here (server/agent/clearance.ts).
 */
export function jobAccess(user: User, job: S.JobRow): 'own' | 'view' | 'class' | null {
  // The person's own work, while their clearance as it is now covers what it read (ownCleared).
  if (job.user_id === user.id) return ownCleared(user, job.data_class) ? 'own' : 'class';
  // A helper is part of the work that asked for it: whoever may see that work may see the helper.
  if (job.origin === 'helper' && job.parent_job_id) {
    const parent = S.getJob(job.parent_job_id);
    const above = parent && parent.origin !== 'helper' ? jobAccess(user, parent) : null;
    return !above ? null : above === 'class' || !cleared(user, job.data_class) ? 'class' : 'view';
  }
  if (!hasPart(user, job)) return null;
  return cleared(user, job.data_class) ? 'view' : 'class';
}
/** A reason to see work that is not one's own, before clearance is asked. */
function hasPart(user: User, job: S.JobRow): boolean {
  if (can(user, 'admin') || can(user, 'ledger.read')) return true;
  const mine = principals(user);
  if (S.listApprovals('job_id = ?', job.id).some((a) => mine.includes(a.assignee))) return true;
  if (job.desk_id) {
    const d = deskCtx(job.desk_id, job.task_id, user);
    if (d?.viewers?.some((p) => mine.includes(p))) return true;
  }
  return false;
}
/**
 * A condition on jobs (as `j`) that holds for every piece of work the person could see: their own; all of it for
 * those who may read all work; a helper's part (the work that asked for it decides); desk work (the desk's people
 * are worked out per desk); work that waits on their approval. Never narrower than jobAccess, which still decides
 * each piece: it only keeps work the person has no part in from filling a search's first places (issue 71).
 */
export function workScopeSql(user: User): { sql: string; params: string[] } {
  if (can(user, 'admin') || can(user, 'ledger.read')) return { sql: '1', params: [] };
  const mine = principals(user);
  return {
    sql: `(j.user_id = ? OR j.origin = 'helper' OR j.desk_id IS NOT NULL OR j.id IN (SELECT job_id FROM approvals WHERE assignee IN (${mine.map(() => '?').join(', ')})))`,
    params: [user.id, ...mine],
  };
}
export function canViewJob(user: User, job: S.JobRow): boolean {
  const a = jobAccess(user, job);
  return a === 'own' || a === 'view';
}
/**
 * Someone other than its owner opened a piece of work (its detail, its proof, its live stream): written to
 * the activity record once for that person, that work and that day. The line names the work by its kind and
 * its class, never by its title.
 */
export function noteJobViewed(user: User, job: S.JobRow) {
  if (job.user_id === user.id) return;
  viewedOnce({ user, action: 'job.viewed', subject: job.id, jobId: job.id, deskId: job.desk_id, summary: `${user.name} opened ${otherWork(job)} of ${getUserById(job.user_id)?.name || 'another person'} (${className(job.data_class)})`, data: { dataClass: job.data_class, origin: job.origin } });
}
const otherWork = (job: S.JobRow) => (job.origin === 'helper' ? 'a helper’s part of the work' : job.origin === 'desk' ? 'desk work' : job.origin === 'routine' ? 'a workflow’s run' : job.origin === 'agent' ? 'an assistant’s task' : 'work');

// ---- carrying on after a restart --------------------------------------------------------------------
let planned: { job: S.JobRow; saved: SavedState }[] | null = null;

/**
 * At start-up, before anything runs: picks the interrupted jobs that carry on (any job whose state was
 * saved, not older than the wait limit, not already picked up too often) and stops the rest, so nobody
 * waits on them. A job that asked not to carry on saved no state.
 */
export function planResume() {
  const keep: { job: S.JobRow; saved: SavedState }[] = [];
  const maxAge = (config.agentLoop.waitDays || 7) * 86_400_000;
  for (const job of S.listJobs({ status: ['queued', 'running', 'waiting'], limit: 1000, helpers: true })) {
    if (live.has(job.id)) continue;
    const saved = S.getJobState<SavedState>(job.id);
    if (!saved || !(saved.v === 1 ? saved.messages?.length : saved.v === 2 && saved.eventsSeq) || !getUserById(job.user_id)) continue;
    if (!(Date.now() - Date.parse(saved.at) <= maxAge)) continue;
    if (job.status !== 'waiting' && (saved.resumes || 0) >= RESUME_TRIES) continue;
    keep.push({ job, saved });
  }
  S.expireInterrupted([...live.keys(), ...keep.map((k) => k.job.id)]);
  planned = keep;
  return keep.length;
}

/** Once every feature has started (their tools are registered): the planned jobs carry on. */
export function resumePlanned() {
  const list = planned || [];
  planned = null;
  let n = 0;
  let failed = false;
  for (const { job, saved } of list) {
    try {
      resumeJob(job, saved);
      n++;
    } catch (e) {
      live.delete(job.id);
      S.updateJob(job.id, { status: 'stopped', error: `Could not carry on after a restart. ${plainError(e, 'Ask again to start it afresh.', `resume ${job.id}`)}`, ended_at: new Date().toISOString() });
      S.dropJobState(job.id);
      failed = true;
    }
  }
  if (failed) S.expireInterrupted([...live.keys()]);
  // Messages that were waiting when the app stopped: sent now if the conversation is free and they are
  // under an hour old; older ones stay, with Send now and Take back, for the person to decide.
  for (const w of Q.threadsWaiting()) if (!liveOn(w.thread_id) && Date.now() - Date.parse(w.newest) < 3_600_000) setImmediate(() => void drainQueue(w.thread_id));
  return n;
}

/** Both steps at once (tests). */
export function resumeInterrupted() {
  planResume();
  return resumePlanned();
}

function resumeJob(job: S.JobRow, saved: SavedState) {
  const user = getUserById(job.user_id);
  if (!user) throw new Error('The person is no longer known.');
  const desk = deskCtx(job.desk_id, job.task_id, user);
  // The desk may have been given less authority while the app was closed: the lower one holds.
  let rung = job.rung as Rung;
  if (desk?.rung && rungRank(desk.rung) < rungRank(rung)) rung = desk.rung;
  const attachments = (saved.attachmentIds || []).map((id) => getAttachment(id)).filter((a): a is AttachmentRow => !!a && a.user_id === user.id);
  const mine = new Set(attachments.map((a) => a.id));
  const earlier = job.thread_id ? threadAttachments(job.thread_id).filter((a) => !mine.has(a.id) && a.user_id === user.id) : [];
  const rt = newRuntime(job, user, rung, desk, attachments, earlier);
  rt.resumable = true;
  rt.picked = saved.aliasId ?? null;
  // What was added to the log after the last saved point belongs to work the restart cut off: set aside.
  if (saved.v === 2) {
    rt.events = true;
    T.rewind(job.id, saved.eventsSeq || 0);
    rt.eventSeq = T.lastSeq(job.id);
  }
  for (const name of saved.autoApprove || []) rt.autoApprove.add(name);
  for (const [k, v] of saved.answers || []) rt.answers.set(k, v);
  if (saved.context) rt.context = saved.context;
  const st = restore(saved, job);
  const working = job.status !== 'waiting';
  if (working) st.resumes++;
  emitJob(rt);
  void (async () => {
    await new Promise((r) => setImmediate(r));
    try {
      // Steps left open that answer none of the calls still to run were cut off mid-way and are closed.
      const open = new Set(st.pending.map((c) => `t${st.turn - 1}:${c.id}`));
      for (const s of S.listSteps(job.id)) {
        if (s.status !== 'running' && s.status !== 'waiting') continue;
        const id = s.call_id?.replace(/:asked$/, '');
        if (id && open.has(id)) continue;
        for (const ap of S.listApprovals("status = 'pending' AND step_id = ?", s.id)) S.decideApprovalRow(ap.id, 'expired', null, 'Not needed after a restart');
        for (const q of S.listQuestions("status = 'pending' AND step_id = ?", s.id)) S.answerQuestionRow(q.id, 'expired', '', null as any);
        editStep(rt, s.id, { status: 'skipped' });
      }
      if (working) {
        addStep(rt, { kind: 'note', verb: 'resume', title: 'Picked up where it stopped, after a restart', titleAr: 'استُكمل العمل من حيث توقف، بعد إعادة التشغيل', status: 'done' });
        ledger({ actor: job.user_id, actorType: 'agent', action: 'job.resumed', subject: job.id, deskId: job.desk_id, jobId: job.id, summary: `Carried on after a restart: ${workName(job)}` });
      }
      st.images = attachmentImages(rt, st.aliasId);
      setJob(rt, { status: 'running' });
      checkpoint(rt, st);
    } catch (e) {
      endEarly(rt, e);
      return;
    }
    await runLoop(rt, st);
  })();
}

/**
 * Tests: what closing the app does to the jobs in hand. They stop where they are and write nothing
 * more; their saved state stays, as it would on disk.
 */
export function dropLiveJobs() {
  for (const rt of [...live.values()]) {
    rt.dead = true;
    rt.abort.abort();
    for (const w of rt.waiters.values()) w.reject(new DeadError());
    rt.waiters.clear();
  }
  live.clear();
}

export function resetHarness() {
  for (const rt of live.values()) {
    rt.abort.abort();
    for (const w of rt.waiters.values()) w.reject(new StopError('reset'));
  }
  live.clear();
  planned = null;
}

setJobStarter(startChatJob);
