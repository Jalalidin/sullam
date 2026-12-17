// The router: every input (a goal's schedule, a watcher, a message from the phone, "Run now") becomes a
// ticket here, and only here. It does no work itself. It checks the switches, freezes the mandate, keeps
// at most CAP tickets working per person, and hands each one to a worker.
import { getActiveUser, getUserById } from '../auth.ts';
import { ownBlocked } from '../usage/store.ts';
import { getInitiative } from '../initiative.ts';
import { stopActive } from '../proactive/guard.ts';
import { record } from '../ledger.ts';
import type { Rung } from '../policy.ts';
import { classRank, type DataClass } from '../config.ts';
import { highestClass } from '../agent/clearance.ts';
import * as R from './store.ts';
import { agentFor, getAgent, mandateAgent, narrowTools } from './agents.ts';
import { work } from './worker.ts';
import { describeWhen, localOf } from './when.ts';
import { getLong, longPartMinutes } from './long-store.ts';
import { underPressure } from './upkeep.ts';
import type { Bi, GoalRow, Mandate, TicketRow, TicketSource } from './types.ts';

/** Tickets working at once for one person. A ticket waiting for the person's answer does not count. */
export const CAP = Math.max(1, Number(process.env.SULLAM_AGENT_CAP || 2));
/** Lower goes first: what the person asked for, then what a watcher found, then the clock. */
const PRIORITY: Record<TicketSource, number> = { phone: 0, manual: 0, long: 1, watch: 1, goal: 2 };
/** Work the person asked for: it runs while the agent is paused, and always reports. Long work was asked for too. */
const asked = (s: TicketSource) => s === 'phone' || s === 'manual' || s === 'long';

/** Why work from this source may not start now, or null when it may. */
export function gate(userId: string, source: TicketSource): Bi | null {
  if (stopActive()) return { en: 'The emergency stop is on', ar: 'إيقاف الطوارئ مفعّل' };
  if (asked(source)) return null;
  if (R.isPaused(userId)) return { en: 'You paused Sullam’s own work', ar: 'أوقفتَ عمل سُلّم الذاتي مؤقتًا' };
  // Today's limit for Sullam's own work (Settings → Usage). Work the person asked for is counted, not stopped.
  const limited = ownBlocked(userId);
  if (limited) return limited;
  if (getInitiative().mode === 'off') return { en: 'Working on its own is switched off', ar: 'العمل الذاتي متوقف' };
  return null;
}

export interface Submit {
  userId: string;
  source: TicketSource;
  /** What started this ticket, in a few words ("Weekdays at 07:30", "2 new files in Reports"). */
  why: string;
  goal?: GoalRow;
  found?: string;
  /** What a watch's items add to the mandate: which items, and the level sorting gave them. */
  extra?: Pick<Mandate, 'events' | 'level' | 'night'>;
  /** A one-off ticket with no goal (from the phone): what to do. */
  title?: string;
  brief?: string;
  attempt?: number;
  /** A ticket started again: the same mandate, unchanged. */
  mandate?: Mandate;
  /** Which of the person's agents does it; a goal's own agent, else the default. */
  agentId?: string | null;
  /** One part of long work. */
  long?: { id: string; part: number };
  /** Handed over by another agent (agent-tools.ts): where the report goes back to. */
  from?: { threadId: string; agent: string };
  /** The class of the work that handed it over: its work starts at least there. */
  dataClass?: DataClass;
  /** What the conversation that handed it over had read from outside. */
  outside?: string[];
  /** The tools the work that handed it over may use, where it has a list: this work gets none outside them. */
  within?: string[] | null;
  /** Run a goal whose agent is paused as the default agent, still within that agent's tools (#654). */
  asSullam?: boolean;
}
export type Submitted = { ticket: TicketRow } | { skipped: Bi; paused?: { id: string; name: string } };

export function submit(s: Submit): Submitted {
  // Nothing starts for someone who left (removed or switched off).
  if (!getActiveUser(s.userId)) return { skipped: { en: 'Unknown person, or no longer here', ar: 'شخص غير معروف أو لم يعد هنا' } };
  const closed = gate(s.userId, s.source);
  if (closed) return { skipped: closed };
  const g = s.goal;
  if (g) {
    if (g.user_id !== s.userId) return { skipped: { en: 'Not your goal', ar: 'ليس هدفك' } };
    if (g.status !== 'on' && !asked(s.source)) return { skipped: { en: 'This goal is off', ar: 'هذا الهدف متوقف' } };
    // Its agent is paused: it does not quietly run as the default agent instead (#654).
    const owner = pausedOwner(g);
    if (owner && !s.asSullam)
      return { skipped: { en: `${owner.name} is paused. Turn it on again, or run this goal as Sullam.`, ar: `${owner.name} متوقف مؤقتًا. شغّله مجددًا، أو شغّل هذا الهدف باسم سُلّم.` }, paused: { id: owner.id, name: owner.name } };
    // One ticket per goal at a time: a check that is still running is not started twice.
    if (R.openTicketFor(g.id)) return { skipped: { en: 'Already working on this', ar: 'يعمل على هذا بالفعل' } };
  }
  const mandate = s.mandate ?? mandateFor(s);
  if (!mandate.goal.trim()) return { skipped: { en: 'Nothing to do', ar: 'لا شيء للعمل عليه' } };
  const ticket = R.insertTicket({ userId: s.userId, goalId: g?.id ?? mandate.source.goalId ?? null, source: s.source, mandate, attempt: s.attempt });
  record({ actor: s.userId, actorType: 'agent', action: 'agent.ticket.created', subject: ticket.id, summary: `${mandate.title}: queued (${mandate.why})`, data: { mandate: ticket.mandate_hash, source: s.source, goal: g?.id, version: g?.version } });
  pump();
  return { ticket };
}

function mandateFor(s: Submit): Mandate {
  const g = s.goal;
  // In Suggest mode work started on its own may only propose: every draft and change is asked for.
  // A part of a mission the person started at "Act and report" may work at that level; the harness still
  // holds it to the person's level as it is when each step runs (server/agent/rules.ts).
  const lw = s.long ? getLong(s.long.id) : undefined;
  const rung: Rung = lw?.mission?.level === 'act' ? 'act' : !asked(s.source) && getInitiative().mode === 'suggest' ? 'suggest' : 'draft';
  const { agent, tools: own } = mandateAgent(agentFor(s.userId, s.agentId ?? g?.agent_id), g?.tools ?? null);
  // Handed over by an assistant whose tools are limited: never wider than its own (#226).
  // Run as the default agent in place of a paused one, it keeps that one's tool list (#654).
  const owner = s.asSullam && g ? pausedOwner(g) : undefined;
  const tools = narrowTools(narrowTools(own, s.within), owner?.tools);
  return {
    v: 1,
    goal: (g?.brief || s.brief || '').trim(),
    title: (g?.title || s.title || s.brief || '').trim().slice(0, 120) || 'Agent work',
    why: s.why,
    ...(s.found ? { found: s.found } : {}),
    ...(s.extra?.events?.length ? { events: s.extra.events } : {}),
    ...(s.extra?.level ? { level: s.extra.level } : {}),
    ...(s.extra?.night ? { night: true } : {}),
    rung,
    tools,
    // A part of long work is asked to stop at LONG_PART_MINUTES and stopped a few minutes after.
    maxMinutes: s.long ? longPartMinutes() + 5 : Math.min(120, Math.max(2, g?.max_minutes ?? 20)),
    // Something the person asked for is always answered; a goal says nothing when there is nothing new.
    quiet: g ? !!g.quiet && !asked(s.source) : false,
    source: { kind: s.source, goalId: g?.id ?? null, goalVersion: g?.version ?? null },
    agent,
    ...(s.long ? { long: s.long } : {}),
    ...(s.from ? { from: s.from } : {}),
    // Handed over from sensitive work, or a part of a mission started in a sensitive chat: it starts there too.
    ...(highest(s.dataClass, lw?.mission?.dataClass) ? { dataClass: highest(s.dataClass, lw?.mission?.dataClass)! } : {}),
    ...(s.outside?.length ? { outside: s.outside } : {}),
  };
}
/** The higher of two classes, when either is above Internal; nothing otherwise (the work's own default). */
function highest(a?: DataClass, b?: DataClass): DataClass | undefined {
  const c = highestClass([a, b]);
  return classRank(c) > classRank('internal') ? c : undefined;
}

/** Runs a goal now, at the person's request. */
export const runNow = (goal: GoalRow, o: { asSullam?: boolean } = {}) => submit({ userId: goal.user_id, source: 'manual', goal, why: 'You asked to run it now', asSullam: o.asSullam });

/** The goal's own agent, when it is paused. */
function pausedOwner(g: GoalRow) {
  const a = g.agent_id ? getAgent(g.agent_id) : undefined;
  return a && a.user_id === g.user_id && a.status === 'paused' ? a : undefined;
}
function lateWhy(userId: string, dueIso: string): string {
  const due = localOf(new Date(dueIso));
  const ran = localOf(new Date());
  if (getUserById(userId)?.locale === 'ar') return `شُغّل عند ${ran.date} ${ran.time}، وكان موعده ${due.date} ${due.time}.`;
  return `Ran at ${ran.date} ${ran.time}, was due ${due.date} ${due.time}.`;
}

/** A goal's clock fired. A missed slot says when it was due. */
export function scheduled(goal: GoalRow, o: { due?: string } = {}) {
  return submit({ userId: goal.user_id, source: 'goal', goal, why: o.due ? lateWhy(goal.user_id, o.due) : describeWhen(goal.when).en });
}

let pumping = false;
/** Starts queued tickets while there is room, the most urgent first. */
export function pump() {
  if (pumping) return;
  pumping = true;
  try {
    const queued = R.ticketsWith(['queued']);
    if (!queued.length) return;
    const busy = new Map<string, number>();
    for (const t of R.ticketsWith(['running'])) busy.set(t.user_id, (busy.get(t.user_id) || 0) + 1);
    queued.sort((a, b) => PRIORITY[a.source] - PRIORITY[b.source] || (a.created_at < b.created_at ? -1 : 1));
    for (const t of queued) {
      // The switches may have closed while it waited in line.
      const closed = gate(t.user_id, t.source);
      if (closed) {
        R.setTicket(t.id, { status: 'skipped', note: closed, ended_at: new Date().toISOString(), settled: 1 });
        continue;
      }
      const n = busy.get(t.user_id) || 0;
      if (n >= CAP) continue;
      // Memory is over its limit: background work waits in line; what the person asked for still runs.
      if (underPressure() && !asked(t.source)) continue;
      busy.set(t.user_id, n + 1);
      R.setTicket(t.id, { status: 'running' });
      void work(t).finally(() => setImmediate(pump));
    }
  } finally {
    pumping = false;
  }
}

/** The person's switch: paused, nothing starts on its own; what is working carries on unless stopped. */
export function pause(userId: string, on: boolean) {
  R.setPaused(userId, on);
  record({ actor: userId, actorType: 'user', action: on ? 'agent.paused' : 'agent.resumed', summary: on ? 'Paused the agent' : 'Let the agent work again' });
  if (!on) pump();
}
