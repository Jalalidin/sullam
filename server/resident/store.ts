// Tables of the resident agent: standing goals, the tickets the router makes from them, and what each
// watcher saw last time. A ticket's mandate is written once, with its hash, and never updated.
import crypto from 'node:crypto';
import { all, get, getSetting, hydrate, J, now, registerMigration, run, setSetting, uid } from '../db.ts';
import { publish } from '../events.ts';
import type { GoalRow, GoalStatus, Mandate, TicketRow, TicketSource, TicketStatus, Watch, When } from './types.ts';

/** Tells the person's open pages that the agent's state moved; bursts become one event. */
const due = new Set<string>();
export function changed(userId: string) {
  if (due.has(userId)) return;
  due.add(userId);
  setTimeout(() => {
    due.delete(userId);
    publish(`user:${userId}`, 'agent.changed');
  }, 120).unref?.();
}

registerMigration(
  '130_resident',
  `
CREATE TABLE resident_goals (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL, title TEXT NOT NULL, brief TEXT NOT NULL,
  when_json TEXT NOT NULL, watch_json TEXT, tools_json TEXT, max_minutes INTEGER NOT NULL DEFAULT 20,
  quiet INTEGER NOT NULL DEFAULT 1, status TEXT NOT NULL DEFAULT 'on', version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT, updated_at TEXT, last_run_at TEXT, last_ticket TEXT
);
CREATE INDEX resident_goals_user ON resident_goals(user_id, status);
CREATE TABLE resident_tickets (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL, goal_id TEXT, source TEXT NOT NULL, title TEXT NOT NULL,
  mandate_json TEXT NOT NULL, mandate_hash TEXT NOT NULL, status TEXT NOT NULL, job_id TEXT, thread_id TEXT,
  attempt INTEGER NOT NULL DEFAULT 1, report TEXT, note_json TEXT, settled INTEGER NOT NULL DEFAULT 0,
  created_at TEXT, started_at TEXT, ended_at TEXT
);
CREATE INDEX resident_tickets_user ON resident_tickets(user_id, created_at);
CREATE INDEX resident_tickets_status ON resident_tickets(status);
CREATE INDEX resident_tickets_goal ON resident_tickets(goal_id, created_at);
CREATE INDEX resident_tickets_job ON resident_tickets(job_id);
CREATE TABLE resident_watch_state (goal_id TEXT PRIMARY KEY, state_json TEXT NOT NULL, checked_at TEXT, error TEXT);
`,
);

// Round 19: a goal may sort what its watch finds before work starts (sort.ts). Goals made before keep working
// on every item until the person switches it on; people who already watch something start sorting in shadow
// (logged as "would be", delivery unchanged) when they do.
registerMigration(
  '273_goal_sorted',
  `
ALTER TABLE resident_goals ADD COLUMN sorted INTEGER NOT NULL DEFAULT 0;
INSERT OR IGNORE INTO settings (key, value_json, updated_at)
  SELECT 'resident.sorting.shadow', json_group_array(DISTINCT user_id), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  FROM resident_goals WHERE watch_json IS NOT NULL AND status != 'archived';
`,
);

// ---- goals ---------------------------------------------------------------------------------------------
const goal = (r: any): GoalRow | undefined => (r ? { ...hydrate<any>(r), when: JSON.parse(r.when_json), watch: r.watch_json ? JSON.parse(r.watch_json) : null, tools: r.tools_json ? JSON.parse(r.tools_json) : null } : undefined);

export const getGoal = (id: string) => goal(get('SELECT * FROM resident_goals WHERE id = ?', id));
export const listGoals = (userId: string, withArchived = false) => all(`SELECT * FROM resident_goals WHERE user_id = ?${withArchived ? '' : " AND status != 'archived'"} ORDER BY created_at`, userId).map((r) => goal(r)!);
/** Goals that run: switched on, and not owned by an agent that is paused. */
export const liveGoals = () => all("SELECT * FROM resident_goals WHERE status = 'on' AND (agent_id IS NULL OR agent_id NOT IN (SELECT id FROM resident_agents WHERE status = 'paused'))").map((r) => goal(r)!);

export function insertGoal(g: { userId: string; agentId?: string | null; title: string; brief: string; when: When; watch?: Watch | null; tools?: string[] | null; maxMinutes?: number; quiet?: boolean; sorted?: boolean }): GoalRow {
  const id = uid('goal_');
  const at = now();
  run(
    'INSERT INTO resident_goals (id, user_id, agent_id, title, brief, when_json, watch_json, tools_json, max_minutes, quiet, sorted, status, version, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    id,
    g.userId,
    g.agentId ?? null,
    g.title,
    g.brief,
    J(g.when),
    g.watch ? J(g.watch) : null,
    g.tools?.length ? J(g.tools) : null,
    g.maxMinutes ?? 20,
    g.quiet === false ? 0 : 1,
    // A new goal that watches something sorts what it finds, unless told otherwise.
    (g.sorted ?? !!g.watch) ? 1 : 0,
    'on',
    1,
    at,
    at,
  );
  changed(g.userId);
  return getGoal(id)!;
}

/** Any change makes a new version; tickets already made keep the version they were made from. */
export function updateGoal(id: string, p: Partial<{ agentId: string | null; title: string; brief: string; when: When; watch: Watch | null; tools: string[] | null; maxMinutes: number; quiet: boolean; sorted: boolean; status: GoalStatus }>) {
  const g = getGoal(id);
  if (!g) return undefined;
  run(
    'UPDATE resident_goals SET agent_id = ?, title = ?, brief = ?, when_json = ?, watch_json = ?, tools_json = ?, max_minutes = ?, quiet = ?, sorted = ?, status = ?, version = version + 1, updated_at = ? WHERE id = ?',
    p.agentId !== undefined ? p.agentId : g.agent_id,
    p.title ?? g.title,
    p.brief ?? g.brief,
    J(p.when ?? g.when),
    p.watch !== undefined ? (p.watch ? J(p.watch) : null) : g.watch ? J(g.watch) : null,
    p.tools !== undefined ? (p.tools?.length ? J(p.tools) : null) : g.tools ? J(g.tools) : null,
    p.maxMinutes ?? g.max_minutes,
    p.quiet === undefined ? g.quiet : p.quiet ? 1 : 0,
    p.sorted === undefined ? g.sorted : p.sorted ? 1 : 0,
    p.status ?? g.status,
    now(),
    id,
  );
  // A goal that watches something else starts from what is there now, not from what the old watcher saw.
  if (p.watch !== undefined && JSON.stringify(p.watch) !== JSON.stringify(g.watch)) run('DELETE FROM resident_watch_state WHERE goal_id = ?', id);
  changed(g.user_id);
  return getGoal(id);
}
export const markGoalRun = (id: string, ticketId: string) => run('UPDATE resident_goals SET last_run_at = ?, last_ticket = ? WHERE id = ?', now(), ticketId, id);

// ---- tickets -------------------------------------------------------------------------------------------
const ticket = (r: any): TicketRow | undefined => (r ? { ...hydrate<any>(r), mandate: JSON.parse(r.mandate_json), note: r.note_json ? JSON.parse(r.note_json) : null } : undefined);

/** The same mandate always gives the same hash, whatever order its fields were written in. */
export function mandateHash(m: Mandate) {
  const stable = (v: any): any => (Array.isArray(v) ? v.map(stable) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, stable(v[k])])) : v);
  return crypto.createHash('sha256').update(JSON.stringify(stable(m))).digest('hex').slice(0, 16);
}

export function insertTicket(t: { userId: string; goalId?: string | null; source: TicketSource; mandate: Mandate; attempt?: number }): TicketRow {
  const id = uid('tk_');
  const m = Object.freeze({ ...t.mandate });
  run(
    'INSERT INTO resident_tickets (id, user_id, goal_id, agent_id, source, title, mandate_json, mandate_hash, status, attempt, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
    id,
    t.userId,
    t.goalId ?? null,
    m.agent?.id ?? null,
    t.source,
    m.title.slice(0, 120),
    J(m),
    mandateHash(m),
    'queued',
    t.attempt ?? 1,
    now(),
  );
  changed(t.userId);
  return getTicket(id)!;
}
export const getTicket = (id: string) => ticket(get('SELECT * FROM resident_tickets WHERE id = ?', id));
export const ticketForJob = (jobId: string) => ticket(get('SELECT * FROM resident_tickets WHERE job_id = ?', jobId));
export const listTickets = (userId: string, limit = 40) => all('SELECT * FROM resident_tickets WHERE user_id = ? ORDER BY created_at DESC LIMIT ?', userId, limit).map((r) => ticket(r)!);
export const ticketsWith = (statuses: TicketStatus[]) => all(`SELECT * FROM resident_tickets WHERE status IN (${statuses.map(() => '?').join(',')}) ORDER BY created_at`, ...statuses).map((r) => ticket(r)!);
export const openTicketFor = (goalId: string) => ticket(get("SELECT * FROM resident_tickets WHERE goal_id = ? AND status IN ('queued','running','waiting') ORDER BY created_at DESC LIMIT 1", goalId));
export const lastTicketFor = (goalId: string) => ticket(get("SELECT * FROM resident_tickets WHERE goal_id = ? AND status IN ('done','quiet') ORDER BY created_at DESC LIMIT 1", goalId));
/** The goal's latest run that has ended, however it ended: what "Last run" on the goal shows. */
export const lastEndedFor = (goalId: string) => ticket(get("SELECT * FROM resident_tickets WHERE goal_id = ? AND status NOT IN ('queued','running','waiting') ORDER BY created_at DESC LIMIT 1", goalId));
/** Failures the person has not set aside yet: listed under Needs you. */
// Failures, and work that is done but needs the person for a point (its note says which), until set aside.
export const unsettled = (userId: string) => all("SELECT * FROM resident_tickets WHERE user_id = ? AND (status IN ('failed','stopped') OR (status = 'done' AND note_json IS NOT NULL)) AND settled = 0 ORDER BY created_at DESC LIMIT 20", userId).map((r) => ticket(r)!);

/** Moves a ticket on. The mandate is not among the fields that can change. */
export function setTicket(id: string, p: Partial<{ status: TicketStatus; job_id: string | null; thread_id: string | null; report: string | null; note: { en: string; ar: string } | null; settled: number; started_at: string | null; ended_at: string | null }>) {
  const t = getTicket(id);
  if (!t) return undefined;
  const next = { ...t, ...p };
  run(
    'UPDATE resident_tickets SET status = ?, job_id = ?, thread_id = ?, report = ?, note_json = ?, settled = ?, started_at = ?, ended_at = ? WHERE id = ?',
    next.status,
    next.job_id,
    next.thread_id,
    next.report,
    next.note ? J(next.note) : null,
    next.settled,
    next.started_at,
    next.ended_at,
    id,
  );
  changed(t.user_id);
  return getTicket(id);
}

// ---- watchers ------------------------------------------------------------------------------------------
export function watchState<T = any>(goalId: string): { state: T; checked_at: string | null; error: string | null } | null {
  const r = get<any>('SELECT * FROM resident_watch_state WHERE goal_id = ?', goalId);
  return r ? { state: JSON.parse(r.state_json), checked_at: r.checked_at, error: r.error } : null;
}
export function saveWatchState(goalId: string, state: unknown, error: string | null = null) {
  run('INSERT INTO resident_watch_state (goal_id, state_json, checked_at, error) VALUES (?,?,?,?) ON CONFLICT(goal_id) DO UPDATE SET state_json = excluded.state_json, checked_at = excluded.checked_at, error = excluded.error', goalId, J(state), now(), error);
}
export function watchFailed(goalId: string, error: string) {
  const cur = watchState(goalId);
  saveWatchState(goalId, cur?.state ?? null, error.slice(0, 300));
}

// ---- the person's switch -------------------------------------------------------------------------------
const pausedKey = (userId: string) => `resident.paused.${userId}`;
export const isPaused = (userId: string) => !!getSetting<boolean>(pausedKey(userId), false);
export function setPaused(userId: string, on: boolean) {
  setSetting(pausedKey(userId), on);
  changed(userId);
}
