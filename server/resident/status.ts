// What the agent is doing, in one look: for the orb in the sidebar and the top of the Agent page.
import type { User } from '../policy.ts';
import { getInitiative } from '../initiative.ts';
import { stopActive } from '../proactive/guard.ts';
import { myApprovals, myQuestions, type AttentionItem } from '../agent/attention.ts';
import * as A from '../agent/store.ts';
import { all, get } from '../db.ts';
import { getGrant } from '../folders/store.ts';
import * as R from './store.ts';
import { countOpen, getAgent, recentDone } from './agents.ts';
import { getAlias } from '../providers/store.ts';
import { describeWhen, nextRun } from './when.ts';
import type { AgentRow, Bi, GoalRow, JournalRow, TicketRow } from './types.ts';

export type AgentState = 'working' | 'needs' | 'idle' | 'paused' | 'off';

/** The agent's own work: a goal's run, or a task the person handed over (a conversation of kind task). */
const handed = (j: A.JobRow | undefined) => !!j?.thread_id && A.getThread(j.thread_id)?.kind === 'task';
const agentJob = (jobId: string) => {
  const j = A.getJob(jobId);
  return j?.origin === 'agent' || handed(j);
};
/** Handed tasks in progress. A goal's run is counted from its ticket instead. */
const handedLive = (userId: string) => A.listJobs({ userId, status: ['queued', 'running'], limit: 40 }).filter((j) => j.origin !== 'agent' && handed(j));

/** Approvals and questions from the agent's own work, and failures not yet set aside. */
export function agentNeeds(user: User) {
  const approvals = myApprovals(user).filter((a) => agentJob(a.job_id));
  const questions = myQuestions(user).filter((q) => agentJob(q.job_id));
  const failed = R.unsettled(user.id);
  return { approvals, questions, failed };
}

/** Failures go under Needs you with the rest; approvals and questions are listed there already. */
export function attentionItems(user: User): AttentionItem[] {
  return R.unsettled(user.id).map((t) => ({
    id: t.id,
    kind: 'agent',
    title: t.title,
    detail: t.note?.en || (t.status === 'stopped' ? 'Stopped' : 'Did not finish'),
    detailAr: t.note?.ar || (t.status === 'stopped' ? 'أُوقف' : 'لم يكتمل'),
    href: t.thread_id ? `#/chat/${t.thread_id}` : '#/agent',
    at: t.ended_at || t.created_at,
    jobId: t.job_id,
    from: 'Agent',
    fromAr: 'الوكيل',
  }));
}

export function stateOf(user: User) {
  const needs = agentNeeds(user);
  const open = R.listTickets(user.id, 60).filter((t) => ['queued', 'running', 'waiting'].includes(t.status));
  const goals = R.listGoals(user.id).filter((g) => g.status === 'on');
  const paused = R.isPaused(user.id);
  const off = stopActive() || getInitiative().mode === 'off';
  const needsYou = needs.approvals.length + needs.questions.length + needs.failed.length;
  const tasks = handedLive(user.id);
  const working = open.filter((t) => t.status === 'running').length + tasks.filter((j) => j.status === 'running').length;
  const state: AgentState = needsYou ? 'needs' : working ? 'working' : off ? 'off' : paused ? 'paused' : 'idle';
  const next = goals
    .map((g) => ({ g, at: nextRun(g.when) }))
    .filter((x): x is { g: GoalRow; at: string } => !!x.at)
    .sort((a, b) => (a.at < b.at ? -1 : 1))[0];
  return {
    state,
    paused,
    off,
    working,
    queued: open.filter((t) => t.status === 'queued').length + tasks.filter((j) => j.status === 'queued').length,
    needsYou,
    goals: goals.length,
    watching: goals.filter((g) => !!g.watch).length,
    next: next ? { goalId: next.g.id, title: next.g.title, at: next.at } : null,
    current: open.find((t) => t.status === 'running')?.title || tasks.find((j) => j.status === 'running')?.title || null,
  };
}

/** What a goal watches, in words: the shared folder's name, or the connector's. */
const watchName = (g: GoalRow) => {
  const w = g.watch;
  if (!w) return null;
  if (w.kind === 'folder') {
    const name = getGrant(g.user_id, w.grantId)?.name;
    return name ? (w.sub ? `${name}/${w.sub}` : name) : null;
  }
  return w.label || w.tool;
};

export function goalView(g: GoalRow) {
  const last = R.lastEndedFor(g.id);
  const ws = g.watch ? R.watchState(g.id) : null;
  const open = R.openTicketFor(g.id);
  return {
    ...g,
    quiet: !!g.quiet,
    sorted: !!g.sorted,
    whenText: describeWhen(g.when),
    next: g.status === 'on' ? nextRun(g.when) : null,
    open: open ? { id: open.id, status: open.status, thread_id: open.thread_id } : null,
    last: last ? ticketView(last) : null,
    watching: g.watch ? { checked_at: ws?.checked_at ?? null, error: ws?.error ?? null } : null,
    watchName: watchName(g),
    agentName: g.agent_id ? getAgent(g.agent_id)?.name ?? null : null,
  };
}

/** An agent as the page shows it: its model by name, its goals and what is open in its journal. */
export function agentView(a: AgentRow) {
  const alias = a.alias_id ? getAlias(a.alias_id) : undefined;
  const goals = R.listGoals(a.user_id).filter((g) => (a.is_default ? !g.agent_id || g.agent_id === a.id : g.agent_id === a.id));
  const last = recentDone(a.id, 1)[0];
  return {
    id: a.id,
    name: a.name,
    purpose: a.purpose || '',
    status: a.status,
    madeBy: a.made_by || 'person',
    instructions: a.instructions,
    alias_id: a.alias_id,
    aliasName: alias?.name ?? null,
    tools: a.tools,
    is_default: !!a.is_default,
    goals: goals.filter((g) => g.status === 'on').length,
    open: countOpen(a.id),
    last: last ? { text: last.text, at: last.created_at } : null,
    created_at: a.created_at,
    pic: a.pic ?? null,
    pinned: !!a.pinned,
    threadId: a.thread_id ?? null,
    ...liveness(a),
  };
}

/**
 * For the agent's row in the sidebar: whether it is working now (a run of its own or an answer in its
 * conversation), whether that work waits for the person, and how many of its messages are unread.
 */
function liveness(a: AgentRow) {
  const runs = all<{ status: string; job_id: string | null }>(
    "SELECT status, job_id FROM resident_tickets WHERE user_id = ? AND (agent_id = ? OR (? = 1 AND agent_id IS NULL)) AND status IN ('queued', 'running', 'waiting')",
    a.user_id,
    a.id,
    a.is_default ? 1 : 0,
  );
  const talk = a.thread_id ? all<{ status: string; job_id: string }>("SELECT status, id AS job_id FROM jobs WHERE thread_id = ? AND status IN ('queued', 'running', 'waiting')", a.thread_id) : [];
  const now = [...talk, ...runs];
  const unread = a.thread_id ? (get<{ n: number }>("SELECT COUNT(*) AS n FROM messages m JOIN threads t ON t.id = m.thread_id WHERE t.id = ? AND m.role = 'assistant' AND m.created_at > COALESCE(t.seen_at, '')", a.thread_id)?.n ?? 0) : 0;
  // The work running now, for a look at its browser in the agent's details.
  const liveJob = now.find((r) => r.status === 'running' && r.job_id)?.job_id ?? null;
  return { live: now.some((r) => r.status === 'running' || r.status === 'queued'), waiting: now.some((r) => r.status === 'waiting'), unread, liveJob };
}

export const entryView = (e: JournalRow) => ({ id: e.id, kind: e.kind, text: e.text, status: e.status, due_at: e.due_at, thread_id: e.thread_id, created_at: e.created_at, closed_at: e.closed_at, dataClass: e.data_class || 'internal' });

const NOTE: Partial<Record<TicketRow['status'], Bi>> = {
  quiet: { en: 'Nothing new', ar: 'لا جديد' },
  skipped: { en: 'Skipped', ar: 'تُخطّي' },
};

export function ticketView(t: TicketRow) {
  const job = t.job_id ? A.getJob(t.job_id) : undefined;
  return {
    id: t.id,
    goal_id: t.goal_id,
    agent: t.mandate.agent ? { id: t.mandate.agent.id, name: t.mandate.agent.name } : null,
    source: t.source,
    title: t.title,
    status: t.status,
    why: t.mandate.why,
    mandate_hash: t.mandate_hash,
    attempt: t.attempt,
    job_id: t.job_id,
    thread_id: t.thread_id,
    report: t.report,
    note: t.note ?? NOTE[t.status] ?? null,
    settled: !!t.settled,
    created_at: t.created_at,
    started_at: t.started_at,
    ended_at: t.ended_at,
    plan: job?.plan?.steps?.length ? { done: job.plan.steps.filter((s) => s.status === 'done').length, total: job.plan.steps.length } : null,
  };
}
