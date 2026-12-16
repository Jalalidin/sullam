// Tables for routines and their runs. A run keeps a snapshot of the definition it started with,
// its per-step results and, while waiting, the time to resume (so waits survive a restart).
import crypto from 'node:crypto';
import { registerMigration, all, get, run, now, uid, J, P, getSetting } from '../db.ts';
import { seal, unseal } from '../config.ts';
import type { Bi, CheckResult, Condition, RoutineDef, RoutineStatus, RunStatus, Step, StepResult, Trigger } from './types.ts';
import type { DeskInfo } from './routes.ts';

registerMigration(
  '050_routines',
  `
CREATE TABLE routines (
  id TEXT PRIMARY KEY, name_json TEXT NOT NULL, description_json TEXT, desk_id TEXT, owner TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft', trigger_json TEXT NOT NULL, check_json TEXT, steps_json TEXT NOT NULL,
  faces_json TEXT, hook_token_sealed TEXT, version INTEGER NOT NULL DEFAULT 1, source TEXT,
  published_by TEXT, published_at TEXT, created_by TEXT, created_at TEXT, updated_at TEXT
);
CREATE TABLE routine_runs (
  id TEXT PRIMARY KEY, routine_id TEXT NOT NULL, version INTEGER, def_json TEXT NOT NULL, trigger_json TEXT,
  record_id TEXT, mode TEXT NOT NULL, status TEXT NOT NULL, check_json TEXT, steps_json TEXT, cursor INTEGER DEFAULT 0,
  resume_at TEXT, vars_json TEXT, depth INTEGER DEFAULT 0, actor TEXT, error TEXT, started_at TEXT, finished_at TEXT
);
CREATE INDEX routine_runs_routine ON routine_runs(routine_id, started_at);
CREATE INDEX routine_runs_wait ON routine_runs(status, resume_at);
CREATE INDEX routine_runs_record ON routine_runs(record_id);
`,
);

function toRoutine(r: any): RoutineDef {
  return {
    id: r.id,
    name: P(r.name_json, { en: r.id }),
    description: P(r.description_json, null),
    desk_id: r.desk_id,
    owner: r.owner,
    status: r.status,
    trigger: P(r.trigger_json, { type: 'manual' }),
    check: P(r.check_json, []),
    steps: P(r.steps_json, []),
    faces: P(r.faces_json, []),
    version: r.version,
    source: r.source,
    published_by: r.published_by,
    published_at: r.published_at,
    created_at: r.created_at,
    updated_at: r.updated_at,
  };
}

export function listRoutineRows(): RoutineDef[] {
  return all('SELECT * FROM routines ORDER BY created_at').map(toRoutine);
}
/** Live workflows that start when a record of this list is created (what an import's preview names). */
export function createdWorkflows(module: string, entity: string): Pick<RoutineDef, 'id' | 'name'>[] {
  return listRoutineRows()
    .filter((d) => d.status === 'live' && d.trigger.type === 'event' && d.trigger.module === module && d.trigger.entity === entity && (d.trigger.on || 'created') === 'created')
    .map((d) => ({ id: d.id, name: d.name }));
}
export function getRoutine(id: string): RoutineDef | undefined {
  const r = get('SELECT * FROM routines WHERE id = ?', id);
  return r ? toRoutine(r) : undefined;
}

/** `at` backdates a routine loaded from a pack to when it was published. */
export function insertRoutine(d: Omit<RoutineDef, 'version' | 'created_at' | 'updated_at'> & { created_by?: string }, at = now()) {
  run(
    'INSERT INTO routines (id, name_json, description_json, desk_id, owner, status, trigger_json, check_json, steps_json, faces_json, hook_token_sealed, version, source, published_by, published_at, created_by, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,1,?,?,?,?,?,?)',
    d.id,
    J(d.name),
    J(d.description ?? null),
    d.desk_id,
    d.owner,
    d.status,
    J(d.trigger),
    J(d.check || []),
    J(d.steps || []),
    J(d.faces || []),
    seal(newToken()),
    d.source,
    d.published_by,
    d.published_at,
    d.created_by || d.owner,
    at,
    at,
  );
  return getRoutine(d.id)!;
}

export function saveRoutine(id: string, patch: { name?: any; description?: any; desk_id?: string | null; trigger?: Trigger; check?: Condition[]; steps?: Step[]; faces?: string[]; status?: RoutineStatus; owner?: string; published_by?: string | null; published_at?: string | null }, bumpVersion = true) {
  const cur = getRoutine(id);
  if (!cur) throw new Error('Workflow not found.');
  const next = { ...cur, ...patch };
  run(
    'UPDATE routines SET name_json=?, description_json=?, desk_id=?, owner=?, status=?, trigger_json=?, check_json=?, steps_json=?, faces_json=?, version=?, published_by=?, published_at=?, updated_at=? WHERE id=?',
    J(next.name),
    J(next.description ?? null),
    next.desk_id,
    next.owner,
    next.status,
    J(next.trigger),
    J(next.check || []),
    J(next.steps || []),
    J(next.faces || []),
    cur.version + (bumpVersion ? 1 : 0),
    next.published_by,
    next.published_at,
    now(),
    id,
  );
  return getRoutine(id)!;
}

export function deleteRoutine(id: string) {
  run('DELETE FROM routine_runs WHERE routine_id = ?', id);
  run('DELETE FROM routines WHERE id = ?', id);
}

// ---- webhook tokens -----------------------------------------------------------------------------
const newToken = () => 'rt_' + crypto.randomBytes(18).toString('base64url');
export function hookToken(id: string) {
  return unseal(get<any>('SELECT hook_token_sealed FROM routines WHERE id = ?', id)?.hook_token_sealed) || null;
}
export function rotateHookToken(id: string) {
  const t = newToken();
  run('UPDATE routines SET hook_token_sealed = ? WHERE id = ?', seal(t), id);
  return t;
}
export function tokenMatches(id: string, token: string) {
  const t = hookToken(id);
  if (!t || !token || t.length !== token.length) return false;
  return crypto.timingSafeEqual(Buffer.from(t), Buffer.from(token));
}

// ---- runs -----------------------------------------------------------------------------------------
export interface RunRow {
  id: string;
  routine_id: string;
  version: number;
  def: RoutineDef;
  trigger: any;
  record_id: string | null;
  mode: 'live' | 'dry';
  status: RunStatus;
  check: CheckResult | null;
  steps: StepResult[];
  cursor: number;
  resume_at: string | null;
  vars: Record<string, any>;
  depth: number;
  actor: string;
  error: Bi | null;
  started_at: string;
  finished_at: string | null;
}

// Errors are stored as {en, ar} JSON; plain text from older rows still reads.
const errorOf = (s: any): Bi | null => {
  if (!s) return null;
  const v = P<any>(s, null);
  return v && typeof v === 'object' && v.en ? v : { en: String(s) };
};

const toRun = (r: any): RunRow => ({
  id: r.id,
  routine_id: r.routine_id,
  version: r.version,
  def: P(r.def_json),
  trigger: P(r.trigger_json, null),
  record_id: r.record_id,
  mode: r.mode,
  status: r.status,
  check: P(r.check_json, null),
  steps: P(r.steps_json, []),
  cursor: r.cursor || 0,
  resume_at: r.resume_at,
  vars: P(r.vars_json, {}),
  depth: r.depth || 0,
  actor: r.actor,
  error: errorOf(r.error),
  started_at: r.started_at,
  finished_at: r.finished_at,
});

export function createRun(r: { routine: RoutineDef; trigger: any; recordId: string | null; mode: 'live' | 'dry'; depth: number; actor: string; vars?: any }): RunRow {
  const id = uid('run_');
  run(
    'INSERT INTO routine_runs (id, routine_id, version, def_json, trigger_json, record_id, mode, status, steps_json, cursor, vars_json, depth, actor, started_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    id,
    r.routine.id,
    r.routine.version,
    J(r.routine),
    J(r.trigger),
    r.recordId,
    r.mode,
    'running',
    J([]),
    0,
    J(r.vars || {}),
    r.depth,
    r.actor,
    now(),
  );
  return getRun(id)!;
}

export function getRun(id: string): RunRow | undefined {
  const r = get('SELECT * FROM routine_runs WHERE id = ?', id);
  return r ? toRun(r) : undefined;
}

/** A finished run written as-is (pack history). Times must already be ISO strings in UTC. */
export function insertPastRun(r: Omit<RunRow, 'cursor' | 'resume_at' | 'depth' | 'error'>) {
  run(
    'INSERT INTO routine_runs (id, routine_id, version, def_json, trigger_json, record_id, mode, status, check_json, steps_json, cursor, resume_at, vars_json, depth, actor, error, started_at, finished_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,NULL,?,0,?,NULL,?,?)',
    r.id,
    r.routine_id,
    r.version,
    J(r.def),
    J(r.trigger),
    r.record_id,
    r.mode,
    r.status,
    J(r.check),
    J(r.steps),
    r.steps.length,
    J(r.vars),
    r.actor,
    r.started_at,
    r.finished_at,
  );
}

export function saveRun(r: RunRow) {
  run(
    'UPDATE routine_runs SET status=?, check_json=?, steps_json=?, cursor=?, resume_at=?, vars_json=?, error=?, finished_at=? WHERE id=?',
    r.status,
    J(r.check),
    J(r.steps),
    r.cursor,
    r.resume_at,
    J(r.vars),
    r.error ? J(r.error) : null,
    r.finished_at,
    r.id,
  );
}

/**
 * Takes a waiting run so that this caller alone carries it on: it moves to running only if it still waits at
 * the same step. A copy read earlier, or a second timer, then cannot run its steps again. True when taken.
 */
export function claimWaitingRun(id: string, cursor: number): boolean {
  return Number(run("UPDATE routine_runs SET status = 'running' WHERE id = ? AND status = 'waiting' AND cursor = ?", id, cursor).changes) === 1;
}

/**
 * Takes a sign-off's passed deadline so that it is escalated once: only if the run still waits at the same step
 * with the same deadline (a person's answer clears or moves it). The run keeps waiting. True when taken.
 */
export function claimEscalation(id: string, cursor: number, resumeAt: string | null): boolean {
  return Number(run("UPDATE routine_runs SET resume_at = NULL WHERE id = ? AND status = 'waiting' AND cursor = ? AND resume_at IS ?", id, cursor, resumeAt).changes) === 1;
}

export function listRuns(routineId: string, limit = 30): RunRow[] {
  return all('SELECT * FROM routine_runs WHERE routine_id = ? ORDER BY started_at DESC LIMIT ?', routineId, limit).map(toRun);
}
/** Recent live runs, newest first, for the separation-of-duties report (issue 436). */
export function recentLiveRuns(limit = 300): RunRow[] {
  return all("SELECT * FROM routine_runs WHERE mode = 'live' AND status IN ('waiting','done','failed','stopped') ORDER BY started_at DESC LIMIT ?", limit).map(toRun);
}
export function runsForRecord(recordId: string, limit = 20): RunRow[] {
  return all("SELECT * FROM routine_runs WHERE record_id = ? AND mode = 'live' AND NOT (status = 'skipped' AND error IS NULL) ORDER BY started_at DESC LIMIT ?", recordId, limit).map(toRun);
}
/** Runs whose wait or deadline has passed, the longest overdue first. */
export function dueRuns(): RunRow[] {
  return all("SELECT * FROM routine_runs WHERE status = 'waiting' AND resume_at <= ? ORDER BY resume_at", now()).map(toRun);
}
export function waitingRuns(routineId: string): RunRow[] {
  return all("SELECT * FROM routine_runs WHERE routine_id = ? AND status = 'waiting' ORDER BY resume_at", routineId).map(toRun);
}
/** Live runs waiting on a person or a timer, across all routines (sign-offs for "Needs you"). */
export function liveWaitingRuns(): RunRow[] {
  return all("SELECT * FROM routine_runs WHERE status = 'waiting' AND mode = 'live' ORDER BY started_at").map(toRun);
}
export function interruptedRuns(): RunRow[] {
  return all("SELECT * FROM routine_runs WHERE status = 'running'").map(toRun);
}
/** A live run of this routine for this record that has not finished (so one record never gets two). */
export function activeRunFor(routineId: string, recordId: string) {
  return get<any>("SELECT id FROM routine_runs WHERE routine_id = ? AND record_id = ? AND mode = 'live' AND status IN ('running','waiting') LIMIT 1", routineId, recordId)?.id as string | undefined;
}

/** Live runs only: last run, counts and success rate (skipped runs did not apply, so they do not count). */
export function runStats(routineId: string) {
  const rows = all<any>("SELECT status, COUNT(*) AS n FROM routine_runs WHERE routine_id = ? AND mode = 'live' GROUP BY status", routineId);
  const by: Record<string, number> = Object.fromEntries(rows.map((r) => [r.status, r.n]));
  const finished = (by.done || 0) + (by.failed || 0) + (by.stopped || 0);
  // Runs whose check did not apply (skipped, no reason) are noise for "last run".
  const last = get<any>("SELECT id, status, started_at, finished_at, error FROM routine_runs WHERE routine_id = ? AND mode = 'live' AND NOT (status = 'skipped' AND error IS NULL) ORDER BY started_at DESC LIMIT 1", routineId);
  if (last) last.error = errorOf(last.error);
  const na = get<any>("SELECT COUNT(*) AS n FROM routine_runs WHERE routine_id = ? AND mode = 'live' AND status = 'skipped' AND error IS NULL", routineId);
  return {
    total: Object.values(by).reduce((a, b) => a + b, 0),
    done: by.done || 0,
    failed: by.failed || 0,
    skipped: by.skipped || 0,
    notApplicable: na?.n || 0,
    waiting: by.waiting || 0,
    running: by.running || 0,
    stopped: by.stopped || 0,
    successRate: finished ? (by.done || 0) / finished : null,
    last: last || null,
  };
}

// ---- desks ----------------------------------------------------------------------------------------
/**
 * Desk owners, members and inbox lists. Reads the Desks area's table when it exists, so an owner
 * changed there is the one who can publish here; falls back to the pack copy saved at seed time.
 */
export function deskMap(): Record<string, DeskInfo> {
  const fromPack = getSetting<Record<string, DeskInfo>>('routines.desks', {});
  let rows: any[] = [];
  try {
    rows = all('SELECT id, name_json, owner, members_json, module, inbox_json FROM desks');
  } catch {
    return fromPack; // Desks area not installed
  }
  const out = { ...fromPack };
  for (const r of rows) {
    const prev = out[r.id] || {};
    const inbox = P<{ entity?: string } | null>(r.inbox_json, null);
    out[r.id] = { name: P<Bi | null>(r.name_json, null) || prev.name, owner: r.owner || prev.owner, members: P<string[]>(r.members_json, prev.members || []), module: r.module || prev.module, entity: inbox?.entity || prev.entity };
  }
  return out;
}
