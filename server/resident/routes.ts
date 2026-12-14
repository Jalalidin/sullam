// REST for the resident agent: /api/resident. Each person sees and changes only their own goals,
// tickets and phone link.
import { plainError } from '../errors.ts';
import { Hono, type Context } from 'hono';
import { freshBody, requireUser, type AppEnv } from '../auth.ts';
import { stopJob } from '../agent/harness.ts';
import { approvalView } from '../agent/routes.ts';
import * as A from '../agent/store.ts';
import { ownLocked } from '../agent/threadAccess.ts';
import { record } from '../ledger.ts';
import * as R from './store.ts';
import { pause, runNow, submit } from './router.ts';
import { syncSchedules } from './schedule.ts';
import { check, readWatch, sources } from './watchers.ts';
import { dayBounds, localOf, localToDate, readWhen } from './when.ts';
import { goalView, stateOf, ticketView, agentNeeds } from './status.ts';
import { connectTelegram, disconnectTelegram, newPairCode, reachView, ReachError, setForward, startAllPollers, stopAllPollers } from './telegram.ts';
import { CHAT_APPS, chatApps, type ChatApps } from './outside.ts';
import { setSetting } from '../db.ts';
import { isActive, listUsers } from '../auth.ts';
import { TEMPLATES } from './templates.ts';
import { AgentError, agentCap, archiveAgent, movedText, closeEntry, defaultAgent, dropEntry, getAgent, getEntry, keepEntry, insertAgent, listAgents, listEntries, listRoster, pauseAgent, updateAgent } from './agents.ts';
import { agentView, entryView } from './status.ts';
import { agentChat, renameAgentChat, runSetAside } from './agent-chat.ts';
import { availableFor } from '../providers/service.ts';
import { AGENT_CAP, type AgentRow, type GoalRow } from './types.ts';
import { getNotice, getReminder, insertReminder, recentNotices, setReminder, threadNotices, upcomingReminders, type NoticeRow } from './notices.ts';
import { addNotice, dismissNotice, editNotice, NoticeError, setAlways, undoNotice } from './notice.ts';
import { icsOf, targetFor, targets } from './calendar.ts';
import { macToday, snoozeReminder, snoozeUntil } from './remind.ts';
import { LongError, resumeLong, startLong, stopLong, LONG_AT_ONCE } from './long.ts';
import { getLong, listLong, longPartMinutes } from './long-store.ts';
import { LONG_MAX_HOURS, MISSION_MAX_HOURS, OPEN_TICKET, type LongRow } from './types.ts';
import { termsLines } from '../agent/missions.ts';
import { all as dbAll, run } from '../db.ts';
import { ALWAYS_AFTER, backgroundOptions, getPrefs, setPrefs, type Prefs } from './prefs.ts';
import { addRule, getRule, listRules, readRule, RuleError, setRule, type RuleRow } from './attention-rules.ts';
import * as E from './events.ts';
import { markOutcome } from './review.ts';
import { sortingMode } from './sort.ts';
import { concernsFor, noticeConcerns, setUpkeepPrefs, storageView, trimSteps } from './upkeep.ts';
import { can } from '../policy.ts';
import { reachToday } from './reach.ts';
import { subsOf } from '../push/store.ts';
import { ownBlocked } from '../usage/store.ts';
import { config } from '../config.ts';
import { ownCleared } from '../agent/clearance.ts';

export const residentRouter = new Hono<AppEnv>();
residentRouter.use('*', requireUser);

const body = async (c: Context<AppEnv>) => (await c.req.json().catch(() => ({}))) as any;
const mine = (c: Context<AppEnv>): GoalRow | null => {
  const g = R.getGoal(c.req.param('id') as string);
  return g && g.user_id === c.get('user').id ? g : null;
};
const text = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const toolList = (v: unknown) => (Array.isArray(v) ? [...new Set(v.map(String).filter(Boolean))].slice(0, 40) : null);

residentRouter.get('/status', (c) => {
  const u = c.get('user');
  return c.json({ ...stateOf(u), ownPaused: !!ownBlocked(u.id) });
});

/** Everything the Agent page shows, in one request. */
residentRouter.get('/', (c) => {
  const u = c.get('user');
  const needs = agentNeeds(u);
  const about = (jobId: string) => ({ ticket: R.ticketForJob(jobId)?.id ?? null, jobTitle: A.getJob(jobId)?.title ?? '', threadId: A.getJob(jobId)?.thread_id ?? null });
  return c.json({
    status: stateOf(u),
    needs: {
      approvals: needs.approvals.map((a) => ({ ...approvalView(u, a), ...about(a.job_id) })),
      questions: needs.questions.map((q) => ({ ...q, canAnswer: true, ...about(q.job_id) })),
    },
    agents: (defaultAgent(u.id), listRoster(u.id)).map(agentView),
    maxAgents: agentCap(u.id),
    agentCap: AGENT_CAP,
    makeAgents: getPrefs(u.id).makeAgents,
    goals: R.listGoals(u.id).map(goalView),
    tickets: R.listTickets(u.id, 40).map(ticketView),
    failed: needs.failed.map(ticketView),
    reach: reachView(u.id),
    templates: TEMPLATES,
    // Today's limit for Sullam's own work was reached (Settings → Usage): new work of its own waits for midnight.
    ownPaused: !!ownBlocked(u.id),
  });
});

residentRouter.get('/sources', (c) => c.json(sources(c.get('user').id)));

/**
 * The home screen's glance (stage 8A): today's meetings and reminders, what is working now, and answers that
 * came while the person was away, with their first words. Only the person's own things; no model is asked.
 */
residentRouter.get('/today', async (c) => {
  const u = c.get('user');
  const now = new Date();
  // From this midnight to the next, by the clock on the wall: a day when the clocks change is 23 or 25 hours.
  const bounds = dayBounds(localOf(now).date);
  const dayStart = bounds.start.toISOString();
  const dayEnd = bounds.end.toISOString();
  const events = recentNotices(u.id, new Date(now.getTime() - 30 * 86_400_000).toISOString())
    .filter((n) => n.kind === 'event' && n.status === 'added' && n.detail.start >= dayStart && n.detail.start < dayEnd)
    .sort((a, b) => a.detail.start.localeCompare(b.detail.start))
    .map((n) => ({ id: n.id, at: n.detail.start, title: n.title, threadId: n.thread_id }));
  // Due today and not done, and any that came due earlier and are still open.
  const reminders = upcomingReminders(u.id, 200)
    .filter((r) => r.status === 'sent' || r.due_at < dayEnd)
    .slice(0, 8)
    .map((r) => ({ id: r.id, text: r.text, at: r.due_at, status: r.status }));
  const running = A.listJobs({ userId: u.id, status: ['queued', 'running', 'waiting'], limit: 8 })
    .filter((j) => j.thread_id)
    .map((j) => ({ id: j.id, title: j.title, threadId: j.thread_id, status: j.status, at: j.started_at || j.created_at }));
  const busy = new Set(running.map((j) => j.threadId));
  // An agent's run that repeats (a morning brief) is shown once, its newest.
  const titles = new Set<string>();
  const finished = A.listThreads(u.id, 60, ['chat', 'branch', 'task', 'agent'])
    .filter((t) => t.unread > 0 && !busy.has(t.id) && !ownLocked(u, t.id) && !titles.has(t.title) && !!titles.add(t.title))
    .slice(0, 5)
    .map((t) => {
      const last = A.recentMessages(t.id, 1)[0];
      const said = last?.role === 'assistant' ? last.content.replace(/[#*_`>|[\]]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 160) : '';
      return { id: t.id, title: t.title, kind: t.kind, at: t.updated_at, said, failed: t.last_status === 'failed' };
    });
  // Today on this Mac: its calendar, its reminders and how many emails are unread (round 15), when switched on.
  const mac = await macToday(u.id, now);
  return c.json({ events, reminders, running, finished, mac });
});

// ---- goals ---------------------------------------------------------------------------------------------
function readGoal(b: any, userId: string, partial: boolean) {
  const out: Record<string, any> = {};
  if (!partial || b.title !== undefined) {
    out.title = text(b.title, 120);
    if (!out.title) return 'Give the goal a short name';
  }
  if (!partial || b.brief !== undefined) {
    out.brief = text(b.brief, 4000);
    if (!out.brief) return 'Say what the assistant should do';
  }
  if (!partial || b.when !== undefined) {
    const w = readWhen(b.when ?? { kind: 'manual' });
    if (typeof w === 'string') return w;
    out.when = w;
  }
  if (b.watch !== undefined) {
    const w = readWatch(b.watch, userId);
    if (typeof w === 'string') return w;
    out.watch = w;
  }
  if (out.when?.kind === 'watch' && !(out.watch ?? (partial ? undefined : null))) {
    if (!partial) return 'Pick what to watch';
  }
  if (b.tools !== undefined) out.tools = toolList(b.tools);
  if (b.agentId !== undefined) {
    const a = b.agentId ? getAgent(String(b.agentId)) : undefined;
    if (b.agentId && (!a || a.user_id !== userId || a.status !== 'on')) return 'Pick one of your assistants';
    // The default agent is stored as no agent, so a goal follows whichever agent is the default.
    out.agentId = a && !a.is_default ? a.id : null;
  }
  if (b.maxMinutes !== undefined) out.maxMinutes = Math.min(120, Math.max(2, Math.round(Number(b.maxMinutes)) || 20));
  if (b.quiet !== undefined) out.quiet = !!b.quiet;
  if (b.sorted !== undefined) out.sorted = !!b.sorted;
  return out;
}

residentRouter.post('/goals', async (c) => {
  const u = c.get('user');
  if (R.listGoals(u.id).length >= 40) return c.json({ error: 'You have 40 goals. Archive one first.' }, 400);
  const g = readGoal(await body(c), u.id, false);
  if (typeof g === 'string') return c.json({ error: g }, 400);
  const goal = R.insertGoal({ userId: u.id, agentId: g.agentId ?? null, title: g.title, brief: g.brief, when: g.when, watch: g.watch ?? null, tools: g.tools ?? null, maxMinutes: g.maxMinutes, quiet: g.quiet, sorted: g.sorted });
  record({ actor: u.id, actorType: 'user', action: 'agent.goal.created', subject: goal.id, summary: `Gave the agent a goal: ${goal.title}` });
  syncSchedules();
  if (goal.watch) void check(goal); // the first look notes what is there now
  return c.json({ goal: goalView(goal) });
});

residentRouter.patch('/goals/:id', async (c) => {
  const u = c.get('user');
  const g0 = mine(c);
  if (!g0) return c.json({ error: 'Goal not found' }, 404);
  const b = await body(c);
  const g = readGoal(b, u.id, true);
  if (typeof g === 'string') return c.json({ error: g }, 400);
  if (b.status !== undefined) {
    if (!['on', 'off'].includes(b.status)) return c.json({ error: 'status must be on or off' }, 400);
    g.status = b.status;
  }
  const when = g.when ?? g0.when;
  if (when.kind === 'watch' && !(g.watch !== undefined ? g.watch : g0.watch)) return c.json({ error: 'Pick what to watch' }, 400);
  const goal = R.updateGoal(g0.id, g)!;
  record({ actor: u.id, actorType: 'user', action: 'agent.goal.changed', subject: goal.id, summary: `Changed the goal ${goal.title}${b.status ? ` (${b.status})` : ''}`, data: { fields: Object.keys(g), version: goal.version } });
  syncSchedules();
  return c.json({ goal: goalView(goal) });
});

/** Archived goals stop and leave the page; their tickets and conversations stay. */
residentRouter.post('/goals/:id/archive', (c) => {
  const u = c.get('user');
  const g0 = mine(c);
  if (!g0) return c.json({ error: 'Goal not found' }, 404);
  const goal = R.updateGoal(g0.id, { status: 'archived' })!;
  record({ actor: u.id, actorType: 'user', action: 'agent.goal.archived', subject: goal.id, summary: `Archived the goal ${goal.title}` });
  syncSchedules();
  return c.json({ ok: true });
});

residentRouter.post('/goals/:id/run', async (c) => {
  const g = mine(c);
  if (!g) return c.json({ error: 'Goal not found' }, 404);
  // A goal whose agent is paused runs only when the person chooses to run it as Sullam (#654).
  const r = runNow(g, { asSullam: (await body(c)).asSullam === true });
  if ('skipped' in r) return c.json({ error: c.get('user').locale === 'ar' ? r.skipped.ar : r.skipped.en, note: r.skipped, ...(r.paused ? { paused: r.paused } : {}) }, 409);
  return c.json({ ticket: ticketView(r.ticket) });
});

residentRouter.post('/goals/:id/check', async (c) => {
  const g = mine(c);
  if (!g?.watch) return c.json({ error: 'This goal watches nothing' }, 404);
  return c.json(await check(g));
});

// ---- tickets -------------------------------------------------------------------------------------------
residentRouter.get('/tickets', (c) => c.json({ tickets: R.listTickets(c.get('user').id, Math.min(200, Number(c.req.query('limit') || 40))).map(ticketView) }));

/** Something to do once, from the page or another surface: a ticket with no goal behind it. */
residentRouter.post('/tickets', async (c) => {
  const u = c.get('user');
  const b = await body(c);
  const brief = text(b.brief, 4000);
  if (!brief) return c.json({ error: 'Say what the assistant should do' }, 400);
  const ag = b.agentId ? getAgent(String(b.agentId)) : undefined;
  if (b.agentId && (!ag || ag.user_id !== u.id || ag.status !== 'on')) return c.json({ error: 'Pick one of your assistants' }, 400);
  const r = submit({ userId: u.id, source: 'manual', why: 'You asked for it', brief, title: text(b.title, 120) || brief.slice(0, 80), agentId: ag?.id ?? null });
  if ('skipped' in r) return c.json({ error: u.locale === 'ar' ? r.skipped.ar : r.skipped.en }, 409);
  return c.json({ ticket: ticketView(r.ticket) });
});

/** "Set aside": a failure leaves Needs you. */
residentRouter.post('/tickets/:id/settle', (c) => {
  const t = R.getTicket(c.req.param('id'));
  if (!t || t.user_id !== c.get('user').id) return c.json({ error: 'Not found' }, 404);
  R.setTicket(t.id, { settled: 1 });
  runSetAside(t);
  return c.json({ ok: true });
});

residentRouter.post('/tickets/:id/retry', (c) => {
  const u = c.get('user');
  const t = R.getTicket(c.req.param('id'));
  if (!t || t.user_id !== u.id) return c.json({ error: 'Not found' }, 404);
  const g = t.goal_id ? R.getGoal(t.goal_id) : undefined;
  // A goal runs as it is now; one-off work runs again with the same mandate.
  const r = g && g.status !== 'archived' ? runNow(g) : submit({ userId: u.id, source: 'manual', why: 'You asked to try again', mandate: { ...t.mandate, source: { ...t.mandate.source, kind: 'manual' } } });
  if ('skipped' in r) return c.json({ error: u.locale === 'ar' ? r.skipped.ar : r.skipped.en }, 409);
  R.setTicket(t.id, { settled: 1 });
  runSetAside(t);
  return c.json({ ticket: ticketView(r.ticket) });
});

residentRouter.post('/tickets/:id/stop', (c) => {
  const u = c.get('user');
  const t = R.getTicket(c.req.param('id'));
  if (!t || t.user_id !== u.id) return c.json({ error: 'Not found' }, 404);
  if (t.status === 'queued') {
    R.setTicket(t.id, { status: 'stopped', ended_at: new Date().toISOString(), settled: 1, note: { en: 'You stopped it before it started', ar: 'أوقفته قبل أن يبدأ' } });
    return c.json({ ok: true });
  }
  if (!t.job_id) return c.json({ ok: true });
  const r: any = stopJob(u, t.job_id);
  if (r.error) return c.json({ error: r.error }, r.status);
  R.setTicket(t.id, { settled: 1 });
  return c.json({ ok: true });
});

residentRouter.post('/pause', async (c) => {
  const b = await body(c);
  pause(c.get('user').id, !!b.on);
  return c.json(stateOf(c.get('user')));
});

// ---- agents -------------------------------------------------------------------------------------------
const myAgent = (c: Context<AppEnv>): AgentRow | null => {
  const a = getAgent(c.req.param('id') as string);
  return a && a.user_id === c.get('user').id && a.status !== 'archived' ? a : null;
};
/** A model the person may pick, or null for their default. */
function readAlias(v: unknown, userId: string): string | null | 'bad' {
  if (v === null || v === '' || v === undefined) return null;
  // The same choice the chat's model picker gives: the organisation's models only when it lets people pick.
  const av = availableFor(userId);
  const pick = av.aliases.find((a) => a.id === String(v) && (av.picker || a.personal || a.isDefault));
  return pick ? pick.id : 'bad';
}
/** A picture is a shape, a tone and maybe a face, by name ("pebble:moss"); the names themselves are the web's (ui/agent-pic.tsx). */
const PIC = /^[a-z][a-z0-9-]{0,23}(:[a-z][a-z0-9-]{0,23}){1,2}$/;
function readAgent(b: any, userId: string, partial: boolean) {
  const out: { name?: string; purpose?: string; instructions?: string; aliasId?: string | null; tools?: string[] | null; pic?: string | null; pinned?: boolean } = {};
  if (b.pic !== undefined) {
    if (b.pic !== null && !PIC.test(String(b.pic))) return 'Pick one of the pictures';
    out.pic = b.pic === null ? null : String(b.pic);
  }
  if (b.pinned !== undefined) out.pinned = !!b.pinned;
  if (b.purpose !== undefined) out.purpose = text(b.purpose, 160);
  if (!partial || b.name !== undefined) {
    out.name = text(b.name, 40).replace(/^@+/, '');
    if (!out.name) return 'Give the agent a short name';
    if (/\s{2,}|[\n@]/.test(out.name)) return 'Use a short name without @';
  }
  if (b.instructions !== undefined) out.instructions = text(b.instructions, 4000);
  if (b.aliasId !== undefined) {
    const a = readAlias(b.aliasId, userId);
    if (a === 'bad') return 'That model is not available to you.';
    out.aliasId = a;
  }
  if (b.tools !== undefined) out.tools = toolList(b.tools);
  return out;
}
const agentError = (c: Context<AppEnv>, e: unknown) => {
  if (e instanceof AgentError) return c.json({ error: e.message }, 400);
  throw e;
};

residentRouter.get('/agents', (c) => {
  const u = c.get('user');
  defaultAgent(u.id);
  return c.json({ agents: listRoster(u.id).map(agentView), max: agentCap(u.id) });
});

residentRouter.post('/agents', async (c) => {
  const u = c.get('user');
  const p = readAgent(await body(c), u.id, false);
  if (typeof p === 'string') return c.json({ error: p }, 400);
  try {
    const a = insertAgent({ userId: u.id, name: p.name!, purpose: p.purpose, instructions: p.instructions, aliasId: p.aliasId, tools: p.tools, pic: p.pic });
    record({ actor: u.id, actorType: 'user', action: 'agent.created', subject: a.id, summary: `Added the agent ${a.name}` });
    // Its own conversation, with its greeting, is there from the start.
    agentChat(a);
    return c.json({ agent: agentView(getAgent(a.id)!) });
  } catch (e) {
    return agentError(c, e);
  }
});

residentRouter.patch('/agents/:id', async (c) => {
  const u = c.get('user');
  const a0 = myAgent(c);
  if (!a0) return c.json({ error: 'Assistant not found' }, 404);
  const p = readAgent(await body(c), u.id, true);
  if (typeof p === 'string') return c.json({ error: p }, 400);
  try {
    const a = updateAgent(a0.id, p)!;
    if (a.name !== a0.name) renameAgentChat(a);
    record({ actor: u.id, actorType: 'user', action: 'agent.changed', subject: a.id, summary: `Changed the agent ${a.name}`, data: { fields: Object.keys(p) } });
    return c.json({ agent: agentView(a) });
  } catch (e) {
    return agentError(c, e);
  }
});

/** Pause an agent (its goals wait, its place is free) or turn it on again when there is a place. */
residentRouter.post('/agents/:id/pause', async (c) => {
  const u = c.get('user');
  const a = myAgent(c);
  if (!a) return c.json({ error: 'Assistant not found' }, 404);
  if (a.is_default) return c.json({ error: 'Sullam stays on. Pause everything with the Pause button in its details instead.' }, 400);
  const paused = (await body(c)).paused !== false;
  try {
    pauseAgent(a.id, paused);
  } catch (e) {
    return agentError(c, e);
  }
  record({ actor: u.id, actorType: 'user', action: paused ? 'agent.paused' : 'agent.resumed', subject: a.id, summary: `${paused ? 'Paused' : 'Turned on'} the agent ${a.name}` });
  syncSchedules();
  return c.json({ agent: agentView(getAgent(a.id)!) });
});

/**
 * The default agent stays; another one stops (#654). Its goals keep its tool list and are paused, unless
 * the person chose to move them to Sullam (`goals: 'move'`).
 */
residentRouter.post('/agents/:id/archive', async (c) => {
  const u = c.get('user');
  const a = myAgent(c);
  if (!a) return c.json({ error: 'Assistant not found' }, 404);
  if (a.is_default) return c.json({ error: 'Sullam stays. Change it instead.' }, 400);
  const move = (await body(c)).goals === 'move';
  const r = archiveAgent(a.id, { move });
  const goals = r ? r.goals : [];
  record({ actor: u.id, actorType: 'user', action: 'agent.archived', subject: a.id, summary: `Archived the agent ${a.name}${movedText(goals, move)}`, data: { goals: goals.map((g) => g.id), moved: move } });
  syncSchedules();
  return c.json({ ok: true, goals });
});

/** The agent's own conversation, made with its greeting the first time it is opened. */
residentRouter.get('/agents/:id/chat', (c) => {
  const a = myAgent(c);
  if (!a) return c.json({ error: 'Assistant not found' }, 404);
  return c.json({ threadId: agentChat(a), agent: agentView(getAgent(a.id)!) });
});

residentRouter.get('/agents/:id/journal', (c) => {
  const a = myAgent(c);
  if (!a) return c.json({ error: 'Assistant not found' }, 404);
  // Lines from work above the person's clearance (they may have been cleared lower since) are left out, and kept.
  const u = c.get('user');
  return c.json({ entries: listEntries(a.id, Math.min(200, Number(c.req.query('limit') || 60))).filter((e) => ownCleared(u, e.data_class)).map(entryView) });
});

/** The person closes an open item in an agent's journal. */
residentRouter.post('/journal/:id/close', (c) => {
  const e = getEntry(c.req.param('id'));
  if (!e || e.user_id !== c.get('user').id || !ownCleared(c.get('user'), e.data_class)) return c.json({ error: 'Not found' }, 404);
  closeEntry(e.id);
  return c.json({ ok: true });
});

/** A line written after outside reading waits for the person: Keep makes it part of the journal, Drop removes it. */
residentRouter.post('/journal/:id/keep', (c) => {
  const e = getEntry(c.req.param('id'));
  if (!e || e.user_id !== c.get('user').id || e.status !== 'pending' || !ownCleared(c.get('user'), e.data_class)) return c.json({ error: 'Not found' }, 404);
  try {
    keepEntry(e.id);
  } catch (err) {
    if (err instanceof AgentError) return c.json({ error: err.message }, 400);
    throw err;
  }
  return c.json({ ok: true });
});
residentRouter.post('/journal/:id/drop', (c) => {
  const e = getEntry(c.req.param('id'));
  if (!e || e.user_id !== c.get('user').id || !ownCleared(c.get('user'), e.data_class) || !dropEntry(e.id)) return c.json({ error: 'Not found' }, 404);
  return c.json({ ok: true });
});

// ---- reach ---------------------------------------------------------------------------------------------
const reach = (fn: (c: Context<AppEnv>) => any) => async (c: Context<AppEnv>) => {
  try {
    return c.json(await fn(c));
  } catch (e) {
    if (e instanceof ReachError) return c.json({ error: e.message }, e.status as any);
    if ((e as Error).name === 'TypeError') return c.json({ error: 'Could not reach Telegram. Check the internet connection.' }, 502);
    throw e;
  }
};
residentRouter.get('/reach', (c) => c.json(reachView(c.get('user').id)));
// Settings → Reaching you: the rule's settings, today's count, and each way Sullam can reach this person.
residentRouter.get('/reach/state', (c) => {
  const u = c.get('user');
  const p = getPrefs(u.id);
  return c.json({
    prefs: { quiet: p.quiet, dailyCap: p.dailyCap, lapseHours: p.lapseHours, hideDetails: p.hideDetails, review: p.review },
    today: reachToday(u.id),
    channels: { mac: config.desktop, telegram: reachView(u.id).telegram, telegramBlocked: reachView(u.id).blocked, telegramWhy: reachView(u.id).why, phones: subsOf(u.id).length },
    chatApps: { value: chatApps(), mayChange: can(u, 'admin') },
  });
});
// The organisation's rule for chat apps (Telegram): off, or allowed with the words of work up to Internal or
// up to Confidential. Turning it off stops every bot being listened to at once; turning it on again starts
// those still connected. Each change is written in the activity record.
const CHAT_APPS_SAID: Record<ChatApps, string> = { off: 'off', internal: 'allowed, with the words of work up to Internal', confidential: 'allowed, with the words of work up to Confidential' };
residentRouter.put('/reach/chat-apps', async (c) => {
  const u = c.get('user');
  if (!can(u, 'admin')) return c.json({ error: 'Only an administrator can change this.' }, 403);
  const value = String((await freshBody(c)).value || '') as ChatApps;
  if (!CHAT_APPS.includes(value)) return c.json({ error: 'Choose off, internal or confidential.' }, 400);
  const was = chatApps();
  if (value === was) return c.json({ chatApps: value });
  setSetting('chat_apps', value);
  if (value === 'off') stopAllPollers();
  else if (was === 'off') startAllPollers(listUsers().filter(isActive).map((x: { id: string }) => x.id));
  record({ actor: u.id, actorType: 'user', action: 'admin.chat_apps', summary: `${u.name} set chat apps (Telegram) for everyone: ${CHAT_APPS_SAID[value]}`, data: { was, now: value } });
  return c.json({ chatApps: value });
});
residentRouter.post('/reach/telegram', reach(async (c) => connectTelegram(c.get('user').id, (await body(c)).token)));
residentRouter.post('/reach/telegram/pair', reach((c) => newPairCode(c.get('user').id)));
residentRouter.post('/reach/telegram/forward', reach(async (c) => setForward(c.get('user').id, !!(await body(c)).on)));
residentRouter.post('/reach/telegram/off', reach((c) => disconnectTelegram(c.get('user').id)));

// ---- noticing: cards in the chat, reminders, and the person's settings for both ------------------------
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
function noticeView(n: NoticeRow) {
  const r = n.kind === 'reminder' && n.ref?.reminderId ? getReminder(n.ref.reminderId) : undefined;
  return { ...n, reminder: r ? { id: r.id, status: r.status, due_at: r.due_at } : null, ics: n.kind === 'event' ? `resident/notices/${n.id}/event.ics` : null };
}
const noticeCall = (fn: (c: Context<AppEnv>, userId: string) => any) => async (c: Context<AppEnv>) => {
  try {
    const n = await fn(c, c.get('user').id);
    return c.json({ notice: noticeView(n) });
  } catch (e) {
    if (e instanceof NoticeError) return c.json({ error: e.message }, e.message === 'Not found' ? 404 : 400);
    return c.json({ error: plainError(e, undefined, 'notice') }, 502);
  }
};

residentRouter.get('/notices', (c) => {
  const u = c.get('user');
  const threadId = c.req.query('thread');
  if (threadId) {
    const t = A.getThread(threadId);
    if (!t || t.user_id !== u.id) return c.json({ notices: [] });
    return c.json({ notices: threadNotices(threadId).map(noticeView) });
  }
  return c.json({ notices: recentNotices(u.id, new Date(Date.now() - 14 * 86_400_000).toISOString()).map(noticeView) });
});
residentRouter.post('/notices/:id/add', noticeCall((c, uid) => addNotice(uid, c.req.param('id') as string)));
residentRouter.post('/notices/:id/dismiss', noticeCall((c, uid) => dismissNotice(uid, c.req.param('id') as string)));
residentRouter.post('/notices/:id/undo', noticeCall((c, uid) => undoNotice(uid, c.req.param('id') as string)));
residentRouter.patch('/notices/:id', noticeCall(async (c, uid) => editNotice(uid, c.req.param('id') as string, await body(c))));
residentRouter.post('/notices/:id/always', async (c) => {
  const u = c.get('user');
  const n = getNotice(c.req.param('id'));
  if (!n || n.user_id !== u.id || n.kind === 'reminder') return c.json({ error: 'Not found' }, 404);
  const b = await body(c);
  return c.json({ prefs: setAlways(u.id, n.kind, b.on !== false, n.id) });
});
/** The meeting as a calendar file, for whoever has no calendar connected. */
residentRouter.get('/notices/:id/event.ics', (c) => {
  const n = getNotice(c.req.param('id'));
  if (!n || n.user_id !== c.get('user').id || n.kind !== 'event') return c.json({ error: 'Not found' }, 404);
  const name = n.title.replace(/[^\p{L}\p{N} _-]+/gu, '').trim().slice(0, 60) || 'event';
  return new Response(icsOf(n), { headers: { 'Content-Type': 'text/calendar; charset=utf-8', 'Content-Disposition': `attachment; filename="event.ics"; filename*=UTF-8''${encodeURIComponent(name)}.ics` } });
});

residentRouter.get('/prefs', (c) => {
  const u = c.get('user');
  return c.json({ prefs: getPrefs(u.id), target: targetFor(u.id), targets: targets(u.id), background: backgroundOptions(u.id), alwaysAfter: ALWAYS_AFTER });
});
residentRouter.patch('/prefs', async (c) => {
  const u = c.get('user');
  const b = await body(c);
  const p: Partial<Prefs> = {};
  if (b.noticing !== undefined) p.noticing = !!b.noticing;
  if (b.backgroundAlias !== undefined) {
    const a = readAlias(b.backgroundAlias, u.id);
    if (a === 'bad') return c.json({ error: 'That model is not available to you.' }, 400);
    p.backgroundAlias = a;
  }
  if (b.calendar !== undefined) {
    const v = String(b.calendar);
    if (v !== 'auto' && !targets(u.id).some((t) => t.id === v)) return c.json({ error: 'That calendar is not available.' }, 400);
    p.calendar = v as Prefs['calendar'];
  }
  if (b.appleCalendar !== undefined) p.appleCalendar = text(b.appleCalendar, 80) || null;
  if (b.always !== undefined) {
    const cur = getPrefs(u.id).always;
    p.always = { ...cur, ...(b.always?.event !== undefined ? { event: !!b.always.event } : {}), ...(b.always?.goal !== undefined ? { goal: !!b.always.goal } : {}) };
  }
  if (b.quiet !== undefined) {
    const q = { ...getPrefs(u.id).quiet, ...(b.quiet || {}) };
    if (!HHMM.test(q.from) || !HHMM.test(q.to)) return c.json({ error: 'Quiet hours need times like 22:00.' }, 400);
    p.quiet = { on: !!q.on, from: q.from, to: q.to };
  }
  if (b.dailyCap !== undefined) {
    const n = Number(b.dailyCap);
    if (!Number.isInteger(n) || n < 1 || n > 50) return c.json({ error: 'The daily limit must be 1 to 50.' }, 400);
    p.dailyCap = n;
  }
  if (b.lapseHours !== undefined) {
    const n = Number(b.lapseHours);
    if (!Number.isInteger(n) || n < 0 || n > 72) return c.json({ error: 'A request may wait 0 to 72 hours (0: until it is answered).' }, 400);
    p.lapseHours = n;
  }
  if (b.hideDetails !== undefined) p.hideDetails = !!b.hideDetails;
  if (b.maxAgents !== undefined) {
    const n = Number(b.maxAgents);
    if (!Number.isInteger(n) || n < AGENT_CAP.min || n > AGENT_CAP.max) return c.json({ error: `The limit must be ${AGENT_CAP.min} to ${AGENT_CAP.max}.` }, 400);
    if (n < listAgents(u.id).length) return c.json({ error: `You have ${listAgents(u.id).length} assistants on. Pause or archive some first.` }, 400);
    p.maxAgents = n;
  }
  if (b.makeAgents !== undefined) {
    if (b.makeAgents !== 'ask' && b.makeAgents !== 'free') return c.json({ error: 'Choose ask or free.' }, 400);
    p.makeAgents = b.makeAgents;
  }
  if (b.sorting !== undefined) {
    if (!['on', 'shadow', 'off'].includes(b.sorting)) return c.json({ error: 'Sorting is on, shadow or off.' }, 400);
    p.sorting = b.sorting;
  }
  if (b.brief !== undefined) {
    const v = { ...getPrefs(u.id).brief, ...(b.brief || {}) };
    if (!HHMM.test(v.at)) return c.json({ error: 'The brief needs a time like 07:30.' }, 400);
    p.brief = { on: !!v.on, at: v.at };
  }
  if (b.review !== undefined) {
    const v = { ...getPrefs(u.id).review, ...(b.review || {}) };
    if (!Number.isInteger(v.day) || v.day < 0 || v.day > 6) return c.json({ error: 'The review’s day is 0 (Sunday) to 6 (Saturday).' }, 400);
    if (!HHMM.test(v.at)) return c.json({ error: 'The review needs a time like 16:00.' }, 400);
    p.review = { on: !!v.on, day: v.day, at: v.at };
  }
  const prefs = setPrefs(u.id, p);
  record({ actor: u.id, actorType: 'user', action: 'agent.prefs.changed', summary: 'Changed what the agent notices and how it reminds', data: { fields: Object.keys(p) } });
  return c.json({ prefs, target: targetFor(u.id), targets: targets(u.id), background: backgroundOptions(u.id), alwaysAfter: ALWAYS_AFTER });
});

// ---- Useful / Not useful on a thing told (round 19, review.ts) ---------------------------------------------
// The id is the notification's (what reached the person), not a noticed item's.
residentRouter.post('/outcome/:id', async (c) => {
  const u = c.get('user');
  const b = (await c.req.json().catch(() => ({}))) as any;
  if (b?.outcome !== 'useful' && b?.outcome !== 'not_useful') return c.json({ error: 'Say useful or not_useful.' }, 400);
  const row = dbAll<{ id: string }>('SELECT id FROM notifications WHERE id = ? AND user_id = ?', c.req.param('id'), u.id)[0];
  if (!row) return c.json({ error: 'No such notification.' }, 404);
  const n = markOutcome(u.id, row.id, b.outcome);
  return c.json({ ok: true, items: n, outcome: b.outcome });
});

// ---- what Sullam told the person, and what it kept (round 19, web/pages/agent/history.tsx) -----------------
// The decision log with its reasons, and each thing told with the reach rule's reason, newest first.
type HistoryKind = 'look' | 'sort' | 'route' | 'reach' | 'brief' | 'follow' | 'rule' | 'review' | 'outcome' | 'told';
interface HistoryLine {
  id: string;
  at: string;
  kind: HistoryKind;
  decision: string;
  reason: string | null;
  what: string | null;
  goal: string | null;
}
const KEPT_REACH = new Set(['quiet', 'cap', 'read', 'unwanted', 'gone']);
residentRouter.get('/decisions', (c) => {
  const u = c.get('user');
  const filter = String(c.req.query('filter') || 'all');
  const limit = Math.max(1, Math.min(200, Number(c.req.query('limit')) || 40));
  const take = limit + 1;
  const goalTitle = new Map<string, string | null>();
  const titleOf = (id?: string | null) => {
    if (!id) return null;
    if (!goalTitle.has(id)) goalTitle.set(id, R.getGoal(id)?.title ?? null);
    return goalTitle.get(id)!;
  };
  const clipTo = (s: unknown, n = 120) => {
    const x = String(s ?? '').replace(/\s+/g, ' ').trim();
    return x ? (x.length > n ? `${x.slice(0, n - 1)}…` : x) : null;
  };
  const lines: HistoryLine[] = [];
  {
    for (const d of E.decisions(u.id, { limit: take * 3 })) {
      const ev = d.kind === 'sort' || d.kind === 'follow' ? E.getEvent(d.subject || '') : undefined;
      const line: HistoryLine = {
        id: d.id,
        at: d.at,
        kind: d.kind,
        decision: d.decision,
        reason: d.reason,
        what: d.kind === 'sort' || d.kind === 'follow' ? clipTo(ev?.text) : d.kind === 'look' ? clipTo(d.data?.label) : d.kind === 'rule' ? clipTo(getRule(d.subject || '')?.text) : null,
        goal: d.kind === 'look' ? titleOf(d.subject) : d.kind === 'sort' ? titleOf(d.data?.goal || ev?.goal_id) : d.kind === 'follow' ? titleOf(ev?.goal_id) : null,
      };
      const keep =
        filter === 'all' ||
        (filter === 'looks' && d.kind === 'look') ||
        (filter === 'told' && ((d.kind === 'brief' && d.decision === 'sent') || d.kind === 'follow')) ||
        (filter === 'kept' && ((d.kind === 'sort' && /(^| )(later|nothing)$/.test(d.decision)) || (d.kind === 'sort' && d.decision.startsWith('would be ')) || d.kind === 'reach' || (d.kind === 'brief' && d.decision === 'bell')));
      if (keep) lines.push(line);
    }
  }
  if (filter === 'all' || filter === 'told' || filter === 'kept') {
    const rows = dbAll<any>(
      "SELECT id, created_at, title, push_state, push_reason FROM notifications WHERE user_id = ? AND kind IN ('agent.report','agent.followup') ORDER BY created_at DESC LIMIT ?",
      u.id,
      take * 2,
    );
    for (const r of rows) {
      const reason = String(r.push_reason || (r.push_state === 'sent' ? 'within' : r.push_state || 'unwanted'));
      const kept = KEPT_REACH.has(reason) || r.push_state === 'dropped' || r.push_state === 'held';
      if (filter === 'told' && kept) continue;
      if (filter === 'kept' && !kept) continue;
      lines.push({ id: r.id, at: r.created_at, kind: 'told', decision: reason, reason: null, what: clipTo(r.title), goal: null });
    }
  }
  lines.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
  return c.json({ lines: lines.slice(0, limit), more: lines.length > limit });
});

// ---- the person's rules for what reaches them (round 19) ------------------------------------------------
const ruleView = (r: RuleRow) => ({ ...r, goalTitle: r.goal_id ? R.getGoal(r.goal_id)?.title ?? null : null });
residentRouter.get('/rules', (c) => {
  const u = c.get('user');
  return c.json({ rules: listRules(u.id).map(ruleView), sorting: sortingMode(u.id), sortingSet: getPrefs(u.id).sorting ?? null });
});
residentRouter.post('/rules', async (c) => {
  const u = c.get('user');
  const r = readRule(await body(c));
  if (typeof r === 'string') return c.json({ error: r }, 400);
  if (r.goalId && R.getGoal(r.goalId)?.user_id !== u.id) return c.json({ error: 'Pick one of your goals' }, 400);
  try {
    const rule = addRule({ userId: u.id, ...r });
    record({ actor: u.id, actorType: 'user', action: 'agent.rule.added', subject: rule.id, summary: `${rule.effect === 'loud' ? 'Tell me more' : 'Tell me less'}: ${rule.text}` });
    return c.json({ rule: ruleView(rule) });
  } catch (e) {
    if (e instanceof RuleError) return c.json({ error: e.message }, 400);
    throw e;
  }
});
residentRouter.patch('/rules/:id', async (c) => {
  const u = c.get('user');
  const r0 = getRule(c.req.param('id'));
  if (!r0 || r0.user_id !== u.id) return c.json({ error: 'Rule not found' }, 404);
  const b = await body(c);
  const merged = readRule({ text: b.text ?? r0.text, effect: b.effect ?? r0.effect, night: b.night ?? r0.night, goalId: b.goalId !== undefined ? b.goalId : r0.goal_id });
  if (typeof merged === 'string') return c.json({ error: merged }, 400);
  if (merged.goalId && R.getGoal(merged.goalId)?.user_id !== u.id) return c.json({ error: 'Pick one of your goals' }, 400);
  if (b.status !== undefined && !['on', 'off'].includes(b.status)) return c.json({ error: 'status must be on or off' }, 400);
  // Applying a proposal is the person's tap: it becomes their rule.
  const applied = r0.status === 'proposed' && b.status === 'on';
  const rule = setRule(r0.id, { text: merged.text, effect: merged.effect, night: merged.night, goal_id: merged.goalId, ...(b.status ? { status: b.status } : {}) })!;
  if (applied) run("UPDATE resident_rules SET made_by = 'person' WHERE id = ? AND made_by = 'work'", rule.id);
  record({ actor: u.id, actorType: 'user', action: applied ? 'agent.rule.applied' : 'agent.rule.changed', subject: rule.id, summary: `${applied ? 'Applied' : 'Changed'} the rule: ${rule.text}${b.status === 'off' ? ' (off)' : ''}` });
  return c.json({ rule: ruleView(getRule(rule.id)!) });
});
residentRouter.delete('/rules/:id', (c) => {
  const u = c.get('user');
  const r0 = getRule(c.req.param('id'));
  if (!r0 || r0.user_id !== u.id) return c.json({ error: 'Rule not found' }, 404);
  // Kept as off, so the history can still say which rule decided something.
  setRule(r0.id, { status: 'off' });
  record({ actor: u.id, actorType: 'user', action: 'agent.rule.removed', subject: r0.id, summary: `Removed the rule: ${r0.text}` });
  return c.json({ ok: true });
});

// ---- reminders -----------------------------------------------------------------------------------------
const myReminder = (c: Context<AppEnv>) => {
  const r = getReminder(c.req.param('id') as string);
  return r && r.user_id === c.get('user').id ? r : null;
};
residentRouter.get('/reminders', (c) => c.json({ reminders: upcomingReminders(c.get('user').id, 100) }));
residentRouter.post('/reminders', async (c) => {
  const u = c.get('user');
  const b = await body(c);
  const t = text(b.text, 300);
  const due = typeof b.due === 'string' ? localToDate(b.due) : null;
  if (!t) return c.json({ error: 'Say what to be reminded of.' }, 400);
  if (!due || due.getTime() < Date.now() - 60_000) return c.json({ error: 'Pick a time that is still ahead.' }, 400);
  try {
    return c.json({ reminder: insertReminder({ userId: u.id, text: t, dueAt: due.toISOString(), source: 'manual' }) });
  } catch (e) {
    return c.json({ error: plainError(e, undefined, 'reminder') }, 400);
  }
});
residentRouter.patch('/reminders/:id', async (c) => {
  const r = myReminder(c);
  if (!r) return c.json({ error: 'Not found' }, 404);
  const b = await body(c);
  const p: Parameters<typeof setReminder>[1] = {};
  if (b.text !== undefined) {
    p.text = text(b.text, 300);
    if (!p.text) return c.json({ error: 'Say what to be reminded of.' }, 400);
  }
  if (b.due !== undefined) {
    const due = typeof b.due === 'string' ? localToDate(b.due) : null;
    if (!due || due.getTime() < Date.now() - 60_000) return c.json({ error: 'Pick a time that is still ahead.' }, 400);
    Object.assign(p, { due_at: due.toISOString(), status: 'pending', sent_at: null });
  }
  return c.json({ reminder: setReminder(r.id, p) });
});
residentRouter.post('/reminders/:id/done', (c) => {
  const r = myReminder(c);
  if (!r) return c.json({ error: 'Not found' }, 404);
  return c.json({ reminder: setReminder(r.id, { status: 'done', done_at: new Date().toISOString() }) });
});
residentRouter.post('/reminders/:id/cancel', (c) => {
  const r = myReminder(c);
  if (!r) return c.json({ error: 'Not found' }, 404);
  return c.json({ reminder: setReminder(r.id, { status: 'cancelled', done_at: new Date().toISOString() }) });
});
/** Later: in an hour, tomorrow at nine, or a given time. */
residentRouter.post('/reminders/:id/snooze', async (c) => {
  const u = c.get('user');
  const b = await body(c);
  const until = b.until ? (typeof b.until === 'string' ? localToDate(b.until) : null) : snoozeUntil(b.choice === 'tomorrow' ? 'tomorrow' : 'hour');
  if (!until) return c.json({ error: 'Pick a time in the future.' }, 400);
  try {
    return c.json({ reminder: snoozeReminder(u.id, c.req.param('id'), until) });
  } catch (e) {
    return c.json({ error: plainError(e, undefined, 'snooze') }, (e as Error).message === 'Not found' ? 404 : 400);
  }
});
/** Back to waiting: a reminder marked done or cancelled by mistake. */
residentRouter.post('/reminders/:id/reopen', (c) => {
  const r = myReminder(c);
  if (!r) return c.json({ error: 'Not found' }, 404);
  const ahead = Date.parse(r.due_at) > Date.now();
  return c.json({ reminder: setReminder(r.id, { status: ahead ? 'pending' : 'sent', done_at: null }) });
});

// ---- long work -------------------------------------------------------------------------------------------
/** What a mission's parts came to, from what was kept: questions it went on from, steps the second check allowed or refused. */
function missionCounts(l: LongRow) {
  const jobs = dbAll<{ job_id: string }>("SELECT job_id FROM resident_tickets WHERE json_extract(mandate_json, '$.long.id') = ? AND job_id IS NOT NULL", l.id).map((r) => r.job_id);
  if (!jobs.length) return { assumed: 0, allowed: 0, refused: 0 };
  const marks = jobs.map(() => '?').join(',');
  const one = (sql: string) => dbAll<{ n: number }>(sql, ...jobs)[0]?.n || 0;
  return {
    assumed: one(`SELECT COUNT(*) AS n FROM questions WHERE job_id IN (${marks}) AND status = 'assumed'`),
    allowed: one(`SELECT COUNT(*) AS n FROM action_reviews WHERE job_id IN (${marks}) AND decision = 'allow'`),
    refused: one(`SELECT COUNT(*) AS n FROM action_reviews WHERE job_id IN (${marks}) AND decision = 'deny' AND overruled_at IS NULL`),
  };
}

/** A run as the Agent page shows it: where it stands, its note, and what its current part is doing. */
function longView(l: LongRow) {
  const part = l.status === 'running' ? R.listTickets(l.user_id, 60).find((t) => t.mandate.long?.id === l.id && OPEN_TICKET.includes(t.status)) : undefined;
  const m = l.mission;
  const day = new Date().toISOString().slice(0, 10);
  return {
    mission: m
      ? {
          level: m.level,
          terms: m.terms,
          termsLines: termsLines(m.terms),
          parked: m.parked,
          sentToday: m.sent && m.sent.day === day ? m.sent.n : 0,
          originThread: m.origin_thread,
          ...missionCounts(l),
        }
      : null,
    id: l.id,
    title: l.title,
    brief: l.brief,
    status: l.status,
    reason: l.reason,
    hours: l.hours,
    part: l.part,
    streak: l.streak,
    note: l.note,
    threadId: l.thread_id,
    agentId: l.agent_id,
    agent: l.agent_id ? (getAgent(l.agent_id)?.name ?? null) : null,
    working: part ? part.status : null,
    createdAt: l.created_at,
    deadlineAt: l.deadline_at,
    endedAt: l.ended_at,
  };
}
const longFail = (c: Context<AppEnv>, e: unknown) => {
  if (e instanceof LongError) return c.json({ error: e.message }, e.status as 400 | 404 | 409);
  throw e;
};
residentRouter.get('/long', (c) => c.json({ runs: listLong(c.get('user').id, 12).map(longView), maxHours: LONG_MAX_HOURS, missionMaxHours: MISSION_MAX_HOURS, partMinutes: longPartMinutes(), atOnce: LONG_AT_ONCE }));
residentRouter.post('/long', async (c) => {
  const u = c.get('user');
  const b = await body(c);
  const agentId = typeof b.agentId === 'string' && b.agentId ? b.agentId : null;
  if (agentId && getAgent(agentId)?.user_id !== u.id) return c.json({ error: 'Not found' }, 404);
  try {
    return c.json({ run: longView(startLong({ userId: u.id, brief: text(b.brief, 4000), title: text(b.title, 120) || undefined, hours: Number(b.hours), agentId })) });
  } catch (e) {
    return longFail(c, e);
  }
});
residentRouter.post('/long/:id/stop', (c) => {
  try {
    return c.json({ run: longView(stopLong(c.get('user').id, c.req.param('id'), 'person')) });
  } catch (e) {
    return longFail(c, e);
  }
});
residentRouter.post('/long/:id/resume', (c) => {
  try {
    return c.json({ run: longView(resumeLong(c.get('user').id, c.req.param('id'))) });
  } catch (e) {
    return longFail(c, e);
  }
});
residentRouter.get('/long/:id', (c) => {
  const l = getLong(c.req.param('id'));
  return l && l.user_id === c.get('user').id ? c.json({ run: longView(l) }) : c.json({ error: 'Not found' }, 404);
});

// ---- upkeep: concerns for everyone; storage, limits and the trim switch for whoever looks after this computer ----
residentRouter.get('/concerns', (c) => c.json({ concerns: concernsFor(c.get('user').id) }));
residentRouter.post('/concerns/check', (c) => c.json({ concerns: noticeConcerns(c.get('user').id) }));
const keeper = (c: Context<AppEnv>) => (can(c.get('user'), 'admin') ? null : c.json({ error: 'Only whoever looks after this computer can change this.' }, 403));
residentRouter.get('/upkeep', (c) => keeper(c) ?? c.json(storageView()));
residentRouter.patch('/upkeep', async (c) => {
  const no = keeper(c);
  if (no) return no;
  const b = await body(c);
  if (typeof b.trimSteps !== 'boolean') return c.json({ error: 'Say whether to trim: trimSteps true or false.' }, 400);
  setUpkeepPrefs({ trimSteps: b.trimSteps }, c.get('user').id);
  return c.json(storageView());
});
residentRouter.post('/upkeep/trim', (c) => {
  const no = keeper(c);
  if (no) return no;
  trimSteps(new Date(), true);
  return c.json(storageView());
});
