// People's decisions on running work (stage 9E, from harness.ts): approvals, questions, stopping a job, and the
// clock that lets an unanswered request lapse.
import { outsideInThread } from './outside.ts';
import { getTool, type Place } from './tools.ts';
import { STOP_HOLDS, can, emergencyOn, principals, type User } from '../policy.ts';
import { config } from '../config.ts';
import { publish } from '../events.ts';
import { notify, resolveTargets, type NotifyInput } from '../notify.ts';
import { getUserById } from '../auth.ts';
import { cleared, highestClass, ownCleared } from './clearance.ts';
import { record as ledger } from '../ledger.ts';
import * as S from './store.ts';
import { DraftError, changedWords, cleanEdits, type DraftEdits } from '../drafts.ts';
import { alwaysKey, isAlwaysAllowed, placeKey, rungOf, setAlwaysAllowed } from './always.ts';
import { lapseClock, deskCtx, StopError, type Runtime, live, jobBrief } from './runtime.ts';

// ---- decisions from people ------------------------------------------------------------------------
/**
 * Whether a standing permission may be given from this work. Never from a conversation that read outside
 * text (stage 13): a page, a message or an outside agent's request could be what asked for it. The one
 * exception is the place a tool names for itself (ToolDef.afterOutside), and never the tool everywhere.
 */
export function mayGrant(job: { id: string; thread_id?: string | null }, toolName: string, kind: 'tool' | 'place') {
  if (!outsideInThread(job.thread_id, job.id)) return true;
  return kind === 'place' && getTool(toolName)?.afterOutside === 'place';
}

/**
 * Whether this person is the one a card is assigned to: themselves, or a role or desk they are in. Only they
 * answer it (#246). Being an administrator is not enough: what runs in someone's work, with their access, is
 * approved by them or by whoever the work assigned. An administrator can still stop the work (stopJob).
 */
export function isAssignee(user: User, ap: Pick<S.ApprovalRow, 'assignee'>) {
  return principals(user).includes(ap.assignee) || ap.assignee === user.id;
}
export const mayDecide = (user: User, ap: S.ApprovalRow) => isAssignee(user, ap) && clearedForCard(user, ap);

/**
 * Whether this person's clearance covers the work a card is from: its class now, and the card's own. Below it,
 * whoever the card is assigned to sees that it waits, not what it would do, and cannot decide it; the work itself is
 * closed to them (jobAccess). For their own work, their clearance as it is now (ownCleared).
 */
export function clearedForCard(user: User, ap: Pick<S.ApprovalRow, 'job_id' | 'data_class'>) {
  const j = S.getJob(ap.job_id);
  const c = highestClass([ap.data_class, j?.data_class]);
  return j?.user_id === user.id ? ownCleared(user, c) : cleared(user, c);
}
export const BELOW_CARD = {
  en: 'Your clearance does not cover this work, so what this step would do is not shown and you cannot decide it. Someone cleared for the work must.',
  ar: 'مستوى اطلاعك لا يغطي هذا العمل، لذا لا تظهر تفاصيل هذه الخطوة ولا يمكنك البتّ فيها. يبتّ فيها من يغطي مستوى اطلاعه هذا العمل.',
};

/** A card as someone it is not assigned to sees it in a list: that it waits, for whom and in which work, never what it would do. */
export function waitingOnly<T extends S.ApprovalRow>(ap: T): T {
  return { ...ap, args: null, preview: '', preview_ar: null, reason: '', reason_ar: null, draft: null, edited: null, note: null };
}

/** A card as this person may see it: whole, or, below the work's class, that it waits and why they cannot decide it. */
export function cardFor<T extends S.ApprovalRow>(user: User, ap: T): T & { below?: { en: string; ar: string } } {
  return clearedForCard(user, ap) ? ap : { ...waitingOnly(ap), why: null, undo: null, below: BELOW_CARD };
}

/**
 * Tells whoever a new card is assigned to that it waits. Someone below the work's class is told only that a step of
 * work at that class waits, which they cannot decide, and not by a push: nothing about it is theirs to read.
 */
export function noticeApproval(ap: S.ApprovalRow, n: NotifyInput) {
  const ids = resolveTargets(ap.assignee);
  const ok = (id: string) => {
    const p = getUserById(id);
    return !!p && clearedForCard(p, ap);
  };
  const full = ids.filter(ok);
  const below = ids.filter((id) => !ok(id));
  if (full.length) notify(full, n);
  if (below.length) notify(below, { kind: n.kind, title: 'A step waits for someone cleared for its work', body: BELOW_CARD.en, href: n.href, data: { approvalId: ap.id, jobId: ap.job_id } });
}

export function decideApproval(user: User, id: string, decision: 'approve' | 'reject' | 'takeover', note?: string, applySimilar = false, rawEdits?: unknown, always: boolean | 'place' = false) {
  const ap = S.getApproval(id);
  if (!ap) return { error: 'No such approval', status: 404 as const };
  if (ap.status !== 'pending') return { error: `This was already ${ap.status}.`, status: 409 as const };
  if (isAssignee(user, ap) && !clearedForCard(user, ap)) return { error: BELOW_CARD.en, ar: BELOW_CARD.ar, status: 403 as const };
  if (!mayDecide(user, ap)) return { error: 'This approval is assigned to someone else. Only they can answer it.', ar: 'هذه الموافقة مسندة إلى شخص آخر، ولا يجيب عنها غيره.', status: 403 as const };
  // A card that was waiting when the emergency stop went on is held with everything else until it is released.
  if (decision === 'approve' && emergencyOn()) return { error: STOP_HOLDS.en, ar: STOP_HOLDS.ar, status: 409 as const };
  // Edits only count on an approval, only on a letter the card showed, and only on the fields it let the person change.
  let edits: DraftEdits = {};
  if (decision === 'approve' && rawEdits != null && (typeof rawEdits !== 'object' || Object.keys(rawEdits as object).length)) {
    if (!ap.draft) return { error: 'There is no letter to edit on this approval.', status: 400 as const };
    try {
      edits = cleanEdits(ap.draft, rawEdits, ap.draft.editable || []);
    } catch (e) {
      if (e instanceof DraftError) return { error: e.message, status: e.status as 400 };
      throw e;
    }
  }
  const changed = Object.keys(edits);
  const rt = live.get(ap.job_id);
  if (!rt) {
    const row = S.decideApprovalRow(id, 'expired', null, 'The job is no longer running.');
    return { approval: row };
  }
  // A step only the person may do (paying): an OK does not let Sullam do it (round 19).
  const theirs = getTool(ap.tool)?.personDoes?.(ap.args) || null;
  if (decision === 'approve' && theirs) return { error: `${theirs} Choose “I'll do it myself”, or decline.`, status: 409 as const };
  // "I'll do it myself" (stage 9A): only the person whose work it is, on a step that can be handed over now.
  if (decision === 'takeover' && (rt.job.user_id !== user.id || !getTool(ap.tool)?.takeOver?.can(ap.job_id))) return { error: 'This step cannot be handed to you here.', status: 400 as const };
  const row = S.decideApprovalRow(id, decision === 'approve' ? 'approved' : decision === 'takeover' ? 'taken' : 'rejected', user.id, note, applySimilar, edits);
  ledger({
    actor: user.id,
    actorType: 'user',
    action: 'approval.decided',
    subject: id,
    deskId: ap.desk_id,
    jobId: ap.job_id,
    summary: `${user.name} ${decision === 'approve' ? (changed.length ? `edited ${changedWords(changed)} and approved` : 'approved') : decision === 'takeover' ? 'chose to do this step themselves' : 'rejected'}: ${ap.preview}${note ? ` (${note})` : ''}`,
    data: { tool: ap.tool, applySimilar, ...(changed.length ? { edited: changed, before: Object.fromEntries(changed.map((k) => [k, (ap.draft as any)?.[k] ?? null])), after: edits } : {}) },
  });
  // "Always allow": only for a tool that offers it, and only by the person whose own work it is.
  const tool = getTool(ap.tool);
  // No standing grant from a conversation that read outside text (mayGrant above).
  const own = decision === 'approve' && ap.assignee === `user:${user.id}` && rt.job.user_id === user.id;
  // Sending outside always asks, so nothing is kept for it, whatever the answer asked for.
  if (always === true && own && mayGrant(rt.job, ap.tool, 'tool') && tool?.remember && rungOf(ap.tool) !== 'send_outside' && !isAlwaysAllowed(user.id, ap.tool)) {
    setAlwaysAllowed(user.id, alwaysKey(ap.tool), true);
    ledger({ actor: user.id, actorType: 'user', action: 'tool.always', subject: ap.tool, jobId: ap.job_id, summary: `${user.name} allowed Sullam to ${tool.title.en.toLowerCase() || ap.tool} without asking`, data: { tool: ap.tool, on: true } });
  }
  // "Always allow" in one place: that folder, or that site, only. Sending outside always asks.
  const place = always === 'place' && own && mayGrant(rt.job, ap.tool, 'place') ? placeOf(ap.tool, ap.args, user) : null;
  if (place && rungOf(ap.tool) !== 'send_outside' && !isAlwaysAllowed(user.id, ap.tool, place)) {
    setAlwaysAllowed(user.id, placeKey(alwaysKey(ap.tool), place), true);
    ledger({ actor: user.id, actorType: 'user', action: 'tool.always', subject: ap.tool, jobId: ap.job_id, summary: `${user.name} allowed Sullam to ${tool?.title.en.toLowerCase() || ap.tool} without asking ${place.label.en}`, data: { tool: ap.tool, on: true, place: { kind: place.kind, scope: place.scope } } });
  }
  publish(`job:${ap.job_id}`, 'approval.decided', row);
  if (rt.job.thread_id) publish(`thread:${rt.job.thread_id}`, 'approval.decided', row);
  publish(`user:${user.id}`, 'approval.decided', row);
  const w = rt.waiters.get(id);
  rt.waiters.delete(id);
  w?.resolve({ status: row.status, by: user.id, note, applySimilar, edits });
  return { approval: row };
}

/** The place a call touches, worked out again from its arguments (the approval card, "Always allow" there). */
export function placeOf(toolName: string, args: any, user: User): Place | null {
  try {
    return getTool(toolName)?.resource?.(args ?? {}, { user }) ?? null;
  } catch {
    return null;
  }
}

export function answerQuestion(user: User, id: string, answer: string, applySimilar = false) {
  const q = S.getQuestion(id);
  if (!q) return { error: 'No such question', status: 404 as const };
  if (q.status !== 'pending' && q.status !== 'assumed') return { error: `This was already ${q.status}.`, status: 409 as const };
  const job = S.getJob(q.job_id);
  if (!job || job.user_id !== user.id) return { error: 'Only the person who started this work can answer.', ar: 'لا يجيب إلا من بدأ هذا العمل.', status: 403 as const };
  // Sullam went on with the recommended answer (harness.ts: askPerson); the person answers after all.
  // Their answer is kept, and whoever called tells the work when it differs (routes.ts).
  if (q.status === 'assumed') {
    const row = S.answerQuestionRow(id, 'answered', answer, user.id);
    publish(`job:${q.job_id}`, 'question.answered', row);
    if (job.thread_id) publish(`thread:${job.thread_id}`, 'question.answered', row);
    publish(`user:${user.id}`, 'question.answered', row);
    return { question: row, late: { threadId: job.thread_id, title: job.title, changed: (q.answer || '') !== answer } };
  }
  const rt = live.get(q.job_id);
  if (!rt) return { question: S.answerQuestionRow(id, 'expired', null, null) };
  const row = S.answerQuestionRow(id, 'answered', answer, user.id);
  publish(`job:${q.job_id}`, 'question.answered', row);
  if (job.thread_id) publish(`thread:${job.thread_id}`, 'question.answered', row);
  publish(`user:${user.id}`, 'question.answered', row);
  const w = rt.waiters.get(id);
  rt.waiters.delete(id);
  w?.resolve({ answer, applySimilar });
  return { question: row };
}

export function stopJob(user: User, jobId: string) {
  const job = S.getJob(jobId);
  if (!job) return { error: 'No such job', status: 404 as const };
  if (job.user_id !== user.id && !can(user, 'admin') && !(job.desk_id && deskCtx(job.desk_id, job.task_id, user)?.viewers?.some((p) => principals(user).includes(p)))) {
    return { error: 'You cannot stop this job.', status: 403 as const };
  }
  const rt = live.get(jobId);
  if (!rt) return { job: jobBrief(job) };
  halt(rt, user.name);
  return { job: jobBrief(rt.job) };
}

/** Stops a job on behalf of Sullam itself (the resident agent's watchdog), saying who stopped it. */
export function haltJob(jobId: string, by: string) {
  const rt = live.get(jobId);
  if (!rt) return false;
  halt(rt, by);
  return true;
}

export function halt(rt: Runtime, by: string) {
  rt.stoppedBy = by;
  rt.abort.abort();
  for (const [k, w] of rt.waiters) {
    rt.waiters.delete(k);
    w.reject(new StopError(by));
  }
}

// A job that waits for a person keeps its whole working state in memory. After
// config.agentLoop.waitDays with no answer it is stopped and the person is told, so forgotten
// requests do not pile up for as long as the server runs.
export const waitSweep = setInterval(() => {
  const days = config.agentLoop.waitDays;
  if (!days) return;
  const cutoff = Date.now() - days * 86_400_000;
  for (const rt of [...live.values()]) {
    if (rt.job.status !== 'waiting' || !rt.waitingSince || rt.waitingSince > cutoff) continue;
    notify(`user:${rt.job.user_id}`, {
      kind: 'job.failed',
      title: `${rt.job.title}: stopped, nobody answered in ${days} days`,
      body: 'Ask again when you are ready to continue.',
      href: rt.job.thread_id ? `#/chat/${rt.job.thread_id}` : `#/activity?job=${rt.job.id}`,
      attention: false,
      data: { jobId: rt.job.id },
    });
    halt(rt, `Sullam (no answer in ${days} days)`);
  }
}, 3_600_000);
waitSweep.unref();

// A request from work nobody is watching stops waiting at its time (lapses_at): the work is told plainly
// that nothing was done and carries on, and the person finds one quiet line in Updates.
export function lapse(at = new Date()) {
  const iso = at.toISOString();
  let n = 0;
  for (const ap of S.listApprovals("status = 'pending' AND lapses_at IS NOT NULL AND lapses_at <= ?", iso)) {
    const job = S.getJob(ap.job_id);
    const h = job && lapseClock ? lapseClock.hours(job.user_id) : 0;
    const row = S.decideApprovalRow(ap.id, 'expired', null, `Nobody answered within ${h} hours`);
    publish(`job:${ap.job_id}`, 'approval.decided', row);
    if (job?.thread_id) publish(`thread:${job.thread_id}`, 'approval.decided', row);
    if (job) publish(`user:${job.user_id}`, 'approval.decided', row);
    ledger({ actor: 'system', actorType: 'system', action: 'approval.lapsed', subject: ap.id, deskId: ap.desk_id, jobId: ap.job_id, summary: `Not done, nobody answered within ${h} hours: ${ap.preview}` });
    if (job)
      notify(`user:${job.user_id}`, { kind: 'info', title: `Not done: nobody answered in ${h} hours`, body: ap.preview, href: job.thread_id ? `#/chat/${job.thread_id}` : `#/activity?job=${job.id}`, attention: false, push: false, data: { approvalId: ap.id, jobId: job.id, lapsed: true } });
    const rt = live.get(ap.job_id);
    const w = rt?.waiters.get(ap.id);
    rt?.waiters.delete(ap.id);
    w?.resolve({ status: 'expired', by: 'Sullam', lapsed: h || 1 });
    n++;
  }
  for (const q of S.listQuestions("status = 'pending' AND lapses_at IS NOT NULL AND lapses_at <= ?", iso)) {
    const job = S.getJob(q.job_id);
    const h = job && lapseClock ? lapseClock.hours(job.user_id) : 0;
    const row = S.answerQuestionRow(q.id, 'expired', null, null);
    publish(`job:${q.job_id}`, 'question.answered', row);
    if (job?.thread_id) publish(`thread:${job.thread_id}`, 'question.answered', row);
    if (job) publish(`user:${job.user_id}`, 'question.answered', row);
    ledger({ actor: 'system', actorType: 'system', action: 'question.lapsed', subject: q.id, jobId: q.job_id, summary: `Nobody answered within ${h} hours: ${q.question}` });
    const rt = live.get(q.job_id);
    const w = rt?.waiters.get(q.id);
    rt?.waiters.delete(q.id);
    w?.resolve({ answer: '', lapsed: h || 1 });
    n++;
  }
  return n;
}
let lapseTimer: ReturnType<typeof setInterval> | null = null;
export function startLapses() {
  if (lapseTimer) return;
  lapseTimer = setInterval(() => {
    try {
      lapse();
    } catch (e) {
      console.warn('[agent] lapse', (e as Error).message);
    }
  }, Math.max(1000, Number(process.env.SULLAM_LAPSE_TICK_MS) || 60_000));
  lapseTimer.unref?.();
}
export function stopLapses() {
  if (lapseTimer) clearInterval(lapseTimer);
  lapseTimer = null;
}
