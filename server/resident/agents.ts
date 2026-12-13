// The person's agents and their journals. Every person has one agent from the start (the default, made the
// first time it is needed; it coordinates the others). More are added by the person, or by the assistant
// itself when a job needs a standing owner (agent-tools.ts), up to the person's cap. Each has a name, the
// one job it owns, instructions, a model and tools. What is known about the person is shared by all of
// them; each keeps its own notes (server/memory) and its own journal: what it did, what it promised and
// what it left open, read back at the start of its next run.
import { all, get, hydrate, J, now, registerMigration, run, uid } from '../db.ts';
import { changed, getGoal, updateGoal } from './store.ts';
import { getUserById } from '../auth.ts';
import { notify } from '../notify.ts';
import { getPrefs } from './prefs.ts';
import { AGENT_CAP, type GoalStatus, type AgentRow, type JournalKind, type JournalRow, type MandateAgent } from './types.ts';
import { DATA_CLASSES, classRank, type DataClass } from '../config.ts';
import { highestClass, ownCleared } from '../agent/clearance.ts';

registerMigration(
  '131_resident_agents',
  `
CREATE TABLE resident_agents (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL, name TEXT NOT NULL, instructions TEXT NOT NULL DEFAULT '',
  alias_id TEXT, tools_json TEXT, is_default INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'on',
  created_at TEXT, updated_at TEXT
);
CREATE INDEX resident_agents_user ON resident_agents(user_id, status);
ALTER TABLE resident_goals ADD COLUMN agent_id TEXT;
ALTER TABLE resident_tickets ADD COLUMN agent_id TEXT;
CREATE TABLE resident_journal (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL, agent_id TEXT NOT NULL, kind TEXT NOT NULL, text TEXT NOT NULL,
  ticket_id TEXT, thread_id TEXT, due_at TEXT, status TEXT NOT NULL DEFAULT 'open', created_at TEXT, closed_at TEXT
);
CREATE INDEX resident_journal_agent ON resident_journal(agent_id, status, created_at);
CREATE INDEX resident_journal_user ON resident_journal(user_id, created_at);
`,
);

registerMigration(
  '134_agent_purpose',
  `
ALTER TABLE resident_agents ADD COLUMN purpose TEXT NOT NULL DEFAULT '';
ALTER TABLE resident_agents ADD COLUMN made_by TEXT NOT NULL DEFAULT 'person';
ALTER TABLE resident_agents ADD COLUMN made_in TEXT;
`,
);

/** What one journal keeps: open items are capped so a run's brief stays short; old records make room. */
export const JOURNAL = { open: 40, pending: 20, kept: 300, text: 400, briefOpen: 15, briefDid: 10, briefChars: 1500 };
export const DEFAULT_NAME = 'Sullam';

const agent = (r: any): AgentRow | undefined => (r ? { ...hydrate<any>(r), tools: r.tools_json ? JSON.parse(r.tools_json) : null } : undefined);
export const getAgent = (id: string) => agent(get('SELECT * FROM resident_agents WHERE id = ?', id));
/** The person's agents that are on, the default first. */
export const listAgents = (userId: string) => all("SELECT * FROM resident_agents WHERE user_id = ? AND status = 'on' ORDER BY is_default DESC, created_at", userId).map((r) => agent(r)!);
/** Those and the paused ones: everything the Agent page lists. */
export const listRoster = (userId: string) => all("SELECT * FROM resident_agents WHERE user_id = ? AND status IN ('on','paused') ORDER BY is_default DESC, pinned DESC, status = 'paused', created_at", userId).map((r) => agent(r)!);
/** How many agents this person may have on at once. */
export const agentCap = (userId: string) => Math.max(AGENT_CAP.min, Math.min(AGENT_CAP.max, Math.round(Number(getPrefs(userId).maxAgents) || AGENT_CAP.default)));
/** Places left under the cap. */
export const agentRoom = (userId: string) => Math.max(0, agentCap(userId) - listAgents(userId).length);

/** The person's default agent, made the first time it is asked for. */
export function defaultAgent(userId: string): AgentRow {
  const found = agent(get("SELECT * FROM resident_agents WHERE user_id = ? AND is_default = 1 AND status = 'on' LIMIT 1", userId));
  if (found) return found;
  const id = uid('agt_');
  const at = now();
  run("INSERT INTO resident_agents (id, user_id, name, instructions, is_default, status, created_at, updated_at) VALUES (?,?,?,?,1,'on',?,?)", id, userId, DEFAULT_NAME, '', at, at);
  return getAgent(id)!;
}

/** The person's own agent with this id, or the default when there is none. */
export function agentFor(userId: string, id?: string | null): AgentRow {
  const a = id ? getAgent(id) : undefined;
  return a && a.user_id === userId && a.status === 'on' ? a : defaultAgent(userId);
}

/** An agent by the name the person used ("@Research"), ignoring case. */
export const agentNamed = (userId: string, name: string) => listAgents(userId).find((a) => a.name.toLowerCase() === name.trim().toLowerCase());

export class AgentError extends Error {}

const full = (userId: string) => `You have ${agentCap(userId)} assistants on, which is your limit. Pause or archive one first, or raise the limit in Sullam’s details.`;
/** A name in use by any agent that is on or paused. */
const nameTaken = (userId: string, name: string, but?: string) => listRoster(userId).some((a) => a.id !== but && a.name.toLowerCase() === name.trim().toLowerCase());

export function insertAgent(p: { userId: string; name: string; purpose?: string; instructions?: string; aliasId?: string | null; tools?: string[] | null; madeBy?: 'person' | 'assistant'; madeIn?: string | null; pic?: string | null }): AgentRow {
  defaultAgent(p.userId);
  if (!agentRoom(p.userId)) throw new AgentError(full(p.userId));
  if (nameTaken(p.userId, p.name)) throw new AgentError('Another assistant has that name.');
  const id = uid('agt_');
  const at = now();
  run(
    "INSERT INTO resident_agents (id, user_id, name, purpose, instructions, alias_id, tools_json, is_default, status, made_by, made_in, pic, created_at, updated_at) VALUES (?,?,?,?,?,?,?,0,'on',?,?,?,?,?)",
    id,
    p.userId,
    p.name,
    (p.purpose ?? '').replace(/\s+/g, ' ').trim().slice(0, 160),
    p.instructions ?? '',
    p.aliasId ?? null,
    p.tools?.length ? J(p.tools) : null,
    p.madeBy ?? 'person',
    p.madeIn ?? null,
    p.pic ?? null,
    at,
    at,
  );
  changed(p.userId);
  return getAgent(id)!;
}

export function updateAgent(id: string, p: Partial<{ name: string; purpose: string; instructions: string; aliasId: string | null; tools: string[] | null; pic: string | null; pinned: boolean }>) {
  const a = getAgent(id);
  if (!a) return undefined;
  if (p.name && p.name.toLowerCase() !== a.name.toLowerCase() && nameTaken(a.user_id, p.name, a.id)) throw new AgentError('Another assistant has that name.');
  run(
    'UPDATE resident_agents SET name = ?, purpose = ?, instructions = ?, alias_id = ?, tools_json = ?, pic = ?, pinned = ?, updated_at = ? WHERE id = ?',
    p.name ?? a.name,
    p.purpose !== undefined ? p.purpose.replace(/\s+/g, ' ').trim().slice(0, 160) : a.purpose,
    p.instructions ?? a.instructions,
    p.aliasId !== undefined ? p.aliasId : a.alias_id,
    p.tools !== undefined ? (p.tools?.length ? J(p.tools) : null) : a.tools ? J(a.tools) : null,
    p.pic !== undefined ? p.pic : (a.pic ?? null),
    p.pinned !== undefined ? (p.pinned ? 1 : 0) : (a.pinned ?? 0),
    now(),
    id,
  );
  changed(a.user_id);
  return getAgent(id);
}

/**
 * Paused: its goals wait (store.liveGoals leaves them out) and nothing new is handed to it; its notes and
 * journal stay, and its place under the cap is free. Turning it on again needs a free place.
 */
export function pauseAgent(id: string, paused: boolean) {
  const a = getAgent(id);
  if (!a || a.is_default || a.status === 'archived') return false;
  if (!paused && a.status === 'paused' && !agentRoom(a.user_id)) throw new AgentError(full(a.user_id));
  run('UPDATE resident_agents SET status = ?, updated_at = ? WHERE id = ?', paused ? 'paused' : 'on', now(), id);
  changed(a.user_id);
  return true;
}

/** An archived agent stops; its goals go to the default agent, and its notes, journal and past work stay. */
/** The goals an archived agent had, as they are now. */
export type MovedGoal = { id: string; title: string; status: GoalStatus };

/**
 * Archives an agent (#654). Its goals keep what it could use as their own tool list, so the limit goes with
 * them, and they are paused: they never start again as the default agent with more than they were given.
 * `move` (the person's choice) leaves them on, as the default agent's, with that tool list. The person is
 * told which goals moved, also when Sullam archived the agent at their request.
 */
export function archiveAgent(id: string, o: { move?: boolean } = {}): { goals: MovedGoal[] } | false {
  const a = getAgent(id);
  if (!a || a.is_default) return false;
  run("UPDATE resident_agents SET status = 'archived', updated_at = ? WHERE id = ?", now(), id);
  const goals: MovedGoal[] = [];
  for (const { id: gid } of all<{ id: string }>("SELECT id FROM resident_goals WHERE agent_id = ? AND status != 'archived' ORDER BY created_at", id)) {
    const g = getGoal(gid)!;
    const tools = narrowTools(g.tools?.length ? g.tools : null, a.tools);
    const status: GoalStatus = o.move ? g.status : 'off';
    updateGoal(g.id, { agentId: null, tools, status });
    goals.push({ id: g.id, title: g.title, status });
  }
  run('UPDATE resident_goals SET agent_id = NULL WHERE agent_id = ?', id);
  if (goals.length) {
    const ar = getUserById(a.user_id)?.locale === 'ar';
    const titles = goals.map((g) => g.title).join(ar ? '، ' : ', ');
    notify(`user:${a.user_id}`, {
      kind: 'agent.archived',
      title: ar ? `أُرشف ${a.name}: ${o.move ? 'انتقلت أهدافه إلى سُلّم' : 'أهدافه متوقفة'}` : `${a.name} was archived: ${o.move ? 'its goals moved to Sullam' : 'its goals are paused'}`,
      body: ar
        ? `${titles}. ${o.move ? 'تعمل باسم سُلّم' : 'لا تعمل حتى تشغّلها'}، وتبقى محصورة في أدوات ${a.name}.`
        : `${titles}. ${o.move ? 'They run as Sullam' : 'They do not run until you turn them on'}, still limited to ${a.name}’s tools.`,
      href: '#/agent',
      attention: false,
      data: { agentId: a.id, goals: goals.map((g) => g.id), moved: !!o.move },
    });
  }
  changed(a.user_id);
  return { goals };
}

/** What the Ledger says about an archived agent's goals. */
export const movedText = (goals: MovedGoal[], moved: boolean) =>
  goals.length ? `; ${goals.length === 1 ? 'its goal' : 'its goals'} ${moved ? `moved to Sullam` : `${goals.length === 1 ? 'is' : 'are'} paused`}, keeping its tool list: ${goals.map((g) => g.title).join(', ')}` : '';

/** What a ticket freezes about its agent. Tools: the goal's list narrowed by the agent's, never widened. */
/**
 * Tools no wider than `within` (#226): the tools the work that handed this over may use, where it has a list.
 * Null tools are every tool, so they become `within`; nothing left is update_plan alone, as in mandateAgent.
 */
export function narrowTools(tools: string[] | null, within: string[] | null | undefined): string[] | null {
  if (!within?.length) return tools;
  const out = (tools ?? within).filter((t) => within.includes(t));
  return out.length ? out : ['update_plan'];
}

export function mandateAgent(a: AgentRow, goalTools: string[] | null): { agent: MandateAgent; tools: string[] | null } {
  const tools = a.tools?.length && goalTools?.length ? goalTools.filter((t) => a.tools!.includes(t)) : goalTools?.length ? goalTools : a.tools?.length ? a.tools : null;
  return { agent: { id: a.id, name: a.name, instructions: a.instructions, aliasId: a.alias_id, tools: a.tools }, tools: tools && !tools.length ? ['update_plan'] : tools };
}

// ---- the journal ---------------------------------------------------------------------------------------
// A line keeps the class of the work that wrote it, as a memory note does: a run reads only lines at or below its
// own class, for someone whose clearance covers them. Lines kept before take the highest class of their
// conversation and its work (Internal when neither is known).
const RANK_SQL = (col: string) => `CASE ${col} WHEN 'secret' THEN 3 WHEN 'confidential' THEN 2 WHEN 'internal' THEN 1 WHEN 'public' THEN 0 ELSE -1 END`;
export const JOURNAL_CLASS_BACKFILL = `UPDATE resident_journal SET data_class = COALESCE((
  SELECT c FROM (
    SELECT data_class AS c, ${RANK_SQL('data_class')} AS r FROM threads WHERE threads.id = resident_journal.thread_id
    UNION ALL SELECT data_class, ${RANK_SQL('data_class')} FROM jobs WHERE resident_journal.thread_id IS NOT NULL AND jobs.thread_id = resident_journal.thread_id
    UNION ALL SELECT j.data_class, ${RANK_SQL('j.data_class')} FROM resident_tickets t JOIN jobs j ON j.id = t.job_id WHERE t.id = resident_journal.ticket_id
  ) WHERE r >= 1 ORDER BY r DESC LIMIT 1
), 'internal');`;
registerMigration('323_journal_class', `ALTER TABLE resident_journal ADD COLUMN data_class TEXT NOT NULL DEFAULT 'internal';\n${JOURNAL_CLASS_BACKFILL}`);
/** The class of the work a line comes from: its conversation and that conversation's work, and the run's own. */
export function workClass(threadId?: string | null, jobId?: string | null): DataClass {
  const found: (string | null)[] = [];
  if (threadId) found.push(...all<{ c: string | null }>('SELECT data_class AS c FROM threads WHERE id = ? UNION ALL SELECT data_class FROM jobs WHERE thread_id = ?', threadId, threadId).map((r) => r.c));
  if (jobId) found.push(get<{ c: string | null }>('SELECT data_class AS c FROM jobs WHERE id = ?', jobId)?.c ?? null);
  return highestClass(found);
}
/** The classes a run at `at` may read, for someone cleared to `clearance`. */
const readable = (at: DataClass, clearance: string) => DATA_CLASSES.filter((c) => classRank(c) <= classRank(at) && ownCleared({ clearance: clearance as DataClass }, c));
const inList = (cs: string[]) => `(${cs.map(() => '?').join(',')})`;
const journal = (r: any): JournalRow | undefined => (r ? hydrate<JournalRow>(r) : undefined);
export const getEntry = (id: string) => journal(get('SELECT * FROM resident_journal WHERE id = ?', id));
export const openEntries = (agentId: string, limit = JOURNAL.open, classes: string[] = [...DATA_CLASSES]) => all(`SELECT * FROM resident_journal WHERE agent_id = ? AND status = 'open' AND data_class IN ${inList(classes)} ORDER BY COALESCE(due_at, created_at) LIMIT ?`, agentId, ...classes, limit).map((r) => journal(r)!);
export const recentDone = (agentId: string, limit = JOURNAL.briefDid, classes: string[] = [...DATA_CLASSES]) => all(`SELECT * FROM resident_journal WHERE agent_id = ? AND kind = 'did' AND data_class IN ${inList(classes)} ORDER BY created_at DESC LIMIT ?`, agentId, ...classes, limit).map((r) => journal(r)!);
export const countOpen = (agentId: string) => get<{ n: number }>("SELECT COUNT(*) AS n FROM resident_journal WHERE agent_id = ? AND status = 'open'", agentId)?.n ?? 0;
export const listEntries = (agentId: string, limit = 60) => all('SELECT * FROM resident_journal WHERE agent_id = ? ORDER BY created_at DESC LIMIT ?', agentId, limit).map((r) => journal(r)!);

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

export const countPending = (agentId: string) => get<{ n: number }>("SELECT COUNT(*) AS n FROM resident_journal WHERE agent_id = ? AND status = 'pending'", agentId)?.n ?? 0;

/**
 * Adds a line to an agent's journal. `pending`: the work that wrote it read outside text, so the line waits
 * for the person (Keep or Drop on the agent's page) and no run sees it until then, as a memory note does.
 */
export function addEntry(p: { userId: string; agentId: string; kind: JournalKind; text: string; ticketId?: string | null; threadId?: string | null; dueAt?: string | null; pending?: boolean; dataClass?: DataClass | string | null }): JournalRow {
  const text = clip(p.text.replace(/\s+/g, ' ').trim(), JOURNAL.text);
  const open = p.kind !== 'did';
  if (p.pending && countPending(p.agentId) >= JOURNAL.pending) throw new AgentError(`${JOURNAL.pending} lines already wait for the person in this journal. Tell them to look at the assistant's page.`);
  if (open && !p.pending && countOpen(p.agentId) >= JOURNAL.open) throw new AgentError(`The journal has ${JOURNAL.open} open items. Close some first.`);
  const id = uid('jr_');
  const at = now();
  run(
    'INSERT INTO resident_journal (id, user_id, agent_id, kind, text, ticket_id, thread_id, due_at, status, created_at, closed_at, data_class) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
    id,
    p.userId,
    p.agentId,
    p.kind,
    text,
    p.ticketId ?? null,
    p.threadId ?? null,
    p.dueAt ?? null,
    p.pending ? 'pending' : open ? 'open' : 'closed',
    at,
    open || p.pending ? null : at,
    highestClass([p.dataClass, workClass(p.threadId)]),
  );
  // Records of finished work are kept to a fixed number per agent; open items are never dropped.
  run(
    "DELETE FROM resident_journal WHERE agent_id = ? AND status = 'closed' AND id NOT IN (SELECT id FROM resident_journal WHERE agent_id = ? AND status = 'closed' ORDER BY created_at DESC LIMIT ?)",
    p.agentId,
    p.agentId,
    JOURNAL.kept,
  );
  changed(p.userId);
  return getEntry(id)!;
}

/** The person keeps a waiting line: it becomes an open item (or a note) that the next run reads. */
export function keepEntry(id: string) {
  const e = getEntry(id);
  if (!e || e.status !== 'pending') return undefined;
  if (countOpen(e.agent_id) >= JOURNAL.open) throw new AgentError(`The journal has ${JOURNAL.open} open items. Close some first.`);
  run("UPDATE resident_journal SET status = 'open' WHERE id = ?", id);
  changed(e.user_id);
  return getEntry(id);
}

/** The person drops a waiting line. */
export function dropEntry(id: string) {
  const e = getEntry(id);
  if (!e || e.status !== 'pending') return false;
  run('DELETE FROM resident_journal WHERE id = ?', id);
  changed(e.user_id);
  return true;
}

export function closeEntry(id: string) {
  const e = getEntry(id);
  if (!e || e.status === 'closed') return e;
  run("UPDATE resident_journal SET status = 'closed', closed_at = ? WHERE id = ?", now(), id);
  changed(e.user_id);
  return getEntry(id);
}

/**
 * The journal as the agent reads it at the start of a run: open items (oldest due first), then the last
 * few things it did. Written by the agent itself, so it is given as data, not as instructions.
 */
export function journalBrief(agentId: string, at: DataClass = 'internal', clearance: string = 'internal'): string {
  // Only lines at or below the run's class, within the person's clearance (Internal when not said).
  const classes = readable(at, clearance);
  const open = openEntries(agentId, JOURNAL.briefOpen, classes);
  const did = recentDone(agentId, JOURNAL.briefDid, classes);
  if (!open.length && !did.length) return '';
  const day = (s: string) => s.slice(0, 16).replace('T', ' ');
  const lines: string[] = [];
  if (open.length) lines.push('Open items (close them with agent_journal when they are done):', ...open.map((e) => `- [${e.id}] ${e.kind}${e.due_at ? `, due ${day(e.due_at)}` : ''}: ${e.text}`));
  if (did.length) lines.push('Done lately:', ...did.map((e) => `- ${day(e.created_at)}: ${e.text}`));
  return clip(lines.join('\n'), JOURNAL.briefChars);
}
