// Desks storage: desks and their tasks (each with a rung on the Trust Ladder), review items the
// agent drafted, edit signals people left, lessons learned from those signals, test runs and the
// outbox of letters waiting to be sent by a person.
import { registerMigration, all, get, run, now, uid, J, hydrate } from '../db.ts';
import type { Rung } from '../policy.ts';
import type { Citation } from '../agent/tools.ts';
import { highestClass } from '../agent/clearance.ts';

registerMigration(
  '090_desks',
  `
CREATE TABLE desks (
  id TEXT PRIMARY KEY, name_json TEXT, description_json TEXT, owner TEXT, members_json TEXT, module TEXT,
  inbox_json TEXT, collections_json TEXT, starters_json TEXT, rules_json TEXT, sort INTEGER DEFAULT 0
);
CREATE TABLE desk_tasks (
  desk_id TEXT NOT NULL, id TEXT NOT NULL, name_json TEXT, description_json TEXT, rung TEXT, ladder_json TEXT,
  approvals_json TEXT, history_json TEXT, safety_json TEXT, sort INTEGER DEFAULT 0, updated_at TEXT,
  PRIMARY KEY (desk_id, id)
);
CREATE TABLE desk_reviews (
  id TEXT PRIMARY KEY, desk_id TEXT, task_id TEXT, kind TEXT, record_id TEXT, ref TEXT, job_id TEXT,
  decision TEXT, head TEXT, head_ar TEXT, letter_en TEXT, letter_ar TEXT, status TEXT NOT NULL,
  assignee TEXT, decided_by TEXT, decided_at TEXT, edited_en TEXT, edited_ar TEXT, note TEXT,
  shadow_json TEXT, checks_json TEXT, sources_json TEXT, meta_json TEXT, created_at TEXT, created_by TEXT
);
CREATE INDEX desk_reviews_status ON desk_reviews(desk_id, status);
CREATE TABLE desk_signals (
  id TEXT PRIMARY KEY, desk_id TEXT, task_id TEXT, case_ref TEXT, by TEXT, at TEXT, kind TEXT,
  before TEXT, after TEXT, note TEXT, pattern TEXT, review_id TEXT, lesson_id TEXT
);
CREATE TABLE desk_lessons (
  id TEXT PRIMARY KEY, desk_id TEXT, task_id TEXT, key TEXT, text_json TEXT, why_json TEXT, signals_json TEXT,
  status TEXT NOT NULL, required INTEGER DEFAULT 2, test_json TEXT, approvals_json TEXT, canary_json TEXT,
  effect_json TEXT, proposed_by TEXT, created_at TEXT, updated_at TEXT, activated_at TEXT
);
CREATE TABLE desk_test_runs (
  id TEXT PRIMARY KEY, desk_id TEXT, task_id TEXT, lesson_id TEXT, job_id TEXT, kind TEXT, at TEXT, by TEXT, result_json TEXT
);
CREATE TABLE desk_outbox (
  id TEXT PRIMARY KEY, desk_id TEXT, record_id TEXT, ref TEXT, to_name TEXT, to_address TEXT, subject TEXT,
  body TEXT, lang TEXT, status TEXT, queued_by TEXT, queued_at TEXT, review_id TEXT, job_id TEXT
);
`,
);

registerMigration('091_desk_task_run', 'ALTER TABLE desk_tasks ADD COLUMN run_json TEXT;');
// A letter waiting in a desk's outbox keeps the class it was queued at: the highest of its record's and the work's
// (queueOutbox). Letters from before take the class their record and work have now.
registerMigration('325_desk_outbox_class', () => {
  run("ALTER TABLE desk_outbox ADD COLUMN data_class TEXT NOT NULL DEFAULT 'internal'");
  // On a new installation the records and jobs tables may come later; there is nothing to fill in then.
  const have = (t: string) => !!get("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?", t);
  if (have('records') && have('jobs'))
    run(`UPDATE desk_outbox SET data_class = COALESCE((
        SELECT c FROM (
          SELECT classification AS c FROM records WHERE records.id = desk_outbox.record_id
          UNION ALL SELECT data_class FROM jobs WHERE jobs.id = desk_outbox.job_id
        ) WHERE c IN ('public','internal','confidential','secret')
        ORDER BY CASE c WHEN 'secret' THEN 3 WHEN 'confidential' THEN 2 WHEN 'internal' THEN 1 ELSE 0 END DESC LIMIT 1
      ), 'internal')`);
});
registerMigration('092_desk_icon', 'ALTER TABLE desks ADD COLUMN icon TEXT;');
registerMigration('093_desk_lesson_apply', 'ALTER TABLE desk_lessons ADD COLUMN apply_json TEXT;');

export interface Bi {
  en: string;
  ar: string;
}
export interface DeskRule {
  id: string;
  text: Bi;
  origin: 'person' | 'lesson';
  by?: string;
  lesson_id?: string;
}
export interface DeskRow {
  id: string;
  name: Bi;
  description: Bi;
  owner: string;
  members: string[];
  module: string | null;
  /** A lucide icon name from the pack; the app falls back to a briefcase. */
  icon?: string | null;
  inbox: { entity?: string; filter?: Record<string, string[]> } | null;
  collections: string[];
  starters: Bi[];
  rules: DeskRule[];
  sort: number;
}
export interface Gate {
  min_cases: number;
  min_accept: number;
  min_lower?: number;
  safety?: number;
  allowed?: boolean;
  note?: string;
}
/** A task that runs a configured workflow on the records waiting for it (see docs/PACK_FORMAT.md). */
export interface TaskRun {
  routine: string;
  match?: Record<string, any>;
  starter?: Bi;
}
export interface TaskRow {
  desk_id: string;
  id: string;
  name: Bi;
  description: Bi;
  rung: Rung;
  ladder: Partial<Record<'suggest' | 'draft' | 'act', Gate>>;
  approvals: { when?: string; role?: string; rule?: string }[];
  history: { reviewed?: number; accepted?: number; edited?: number; rejected?: number; safety?: { passed: number; total: number }; weeks?: { week: string; reviewed: number; accepted: number }[] } | null;
  safety: { passed: number; total: number; at?: string; source?: string } | null;
  run?: TaskRun | null;
  sort: number;
  updated_at: string | null;
}
export type ReviewStatus = 'pending' | 'accepted' | 'edited' | 'rejected' | 'superseded';
export interface ReviewRow {
  id: string;
  desk_id: string;
  task_id: string;
  kind: 'decision' | 'reply' | 'briefing';
  record_id: string | null;
  ref: string | null;
  job_id: string | null;
  decision: string | null;
  head: string | null;
  head_ar: string | null;
  letter_en: string | null;
  letter_ar: string | null;
  status: ReviewStatus;
  assignee: string | null;
  decided_by: string | null;
  decided_at: string | null;
  edited_en: string | null;
  edited_ar: string | null;
  note: string | null;
  shadow: any;
  checks: { id: string; ok: boolean; section?: string; label: Bi }[] | null;
  sources: Citation[] | null;
  meta: any;
  created_at: string;
  created_by: string | null;
}
export interface SignalRow {
  id: string;
  desk_id: string;
  task_id: string;
  case_ref: string | null;
  by: string;
  at: string;
  kind: string;
  before: string | null;
  after: string | null;
  note: string | null;
  pattern: string | null;
  review_id: string | null;
  lesson_id: string | null;
}
export type LessonStatus = 'proposed' | 'testing' | 'approving' | 'shadow' | 'active' | 'rejected' | 'failed' | 'paused';
export interface Canary {
  total: number;
  seen: number;
  agree: number;
  changed: number;
  regressions: number;
  cases: { ref: string; decision: string; candidate: string; changed: boolean; regression: boolean; note?: string }[];
}
export interface LessonRow {
  id: string;
  desk_id: string;
  task_id: string;
  key: string;
  text: Bi;
  why: Bi | null;
  signals: string[];
  status: LessonStatus;
  required: number;
  test: any;
  approvals: { by: string; at: string; note?: string }[];
  canary: Canary | null;
  effect: any;
  /** What the lesson changes when live, for lessons that are not built into a skill (e.g. a letter sentence). */
  apply?: any;
  proposed_by: string | null;
  created_at: string;
  updated_at: string;
  activated_at: string | null;
}

// ---- desks and tasks --------------------------------------------------------------------------------
export function insertDesk(d: DeskRow) {
  run(
    'INSERT OR REPLACE INTO desks (id, name_json, description_json, owner, members_json, module, icon, inbox_json, collections_json, starters_json, rules_json, sort) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
    d.id, J(d.name), J(d.description), d.owner, J(d.members), d.module, d.icon || null, J(d.inbox), J(d.collections), J(d.starters), J(d.rules), d.sort,
  );
}
export const listDesks = () => all('SELECT * FROM desks ORDER BY sort, id').map((r) => hydrate<DeskRow>(r));
export function getDesk(id: string): DeskRow | undefined {
  const r = get('SELECT * FROM desks WHERE id = ?', id);
  return r ? hydrate<DeskRow>(r) : undefined;
}
export function saveDeskRules(id: string, rules: DeskRule[]) {
  run('UPDATE desks SET rules_json = ? WHERE id = ?', J(rules), id);
}

export function insertTask(t: TaskRow) {
  run(
    'INSERT OR REPLACE INTO desk_tasks (desk_id, id, name_json, description_json, rung, ladder_json, approvals_json, history_json, safety_json, run_json, sort, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
    t.desk_id, t.id, J(t.name), J(t.description), t.rung, J(t.ladder), J(t.approvals), J(t.history), J(t.safety), J(t.run ?? null), t.sort, t.updated_at || now(),
  );
}
export const listTasks = (deskId: string) => all('SELECT * FROM desk_tasks WHERE desk_id = ? ORDER BY sort, id', deskId).map((r) => hydrate<TaskRow>(r));
export function getTask(deskId: string, id: string): TaskRow | undefined {
  const r = get('SELECT * FROM desk_tasks WHERE desk_id = ? AND id = ?', deskId, id);
  return r ? hydrate<TaskRow>(r) : undefined;
}
export function findTask(taskId: string): TaskRow | undefined {
  const r = get('SELECT * FROM desk_tasks WHERE id = ?', taskId);
  return r ? hydrate<TaskRow>(r) : undefined;
}
export function setTaskRung(deskId: string, id: string, rung: Rung) {
  run('UPDATE desk_tasks SET rung = ?, updated_at = ? WHERE desk_id = ? AND id = ?', rung, now(), deskId, id);
}
export function setTaskSafety(deskId: string, id: string, safety: TaskRow['safety']) {
  run('UPDATE desk_tasks SET safety_json = ?, updated_at = ? WHERE desk_id = ? AND id = ?', J(safety), now(), deskId, id);
}

// ---- reviews ----------------------------------------------------------------------------------------
export function insertReview(r: Partial<ReviewRow> & { desk_id: string; task_id: string; kind: ReviewRow['kind'] }): ReviewRow {
  const id = r.id || uid('rv_');
  run(
    `INSERT INTO desk_reviews (id, desk_id, task_id, kind, record_id, ref, job_id, decision, head, head_ar, letter_en, letter_ar, status, assignee,
      decided_by, decided_at, edited_en, edited_ar, note, shadow_json, checks_json, sources_json, meta_json, created_at, created_by)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    id, r.desk_id, r.task_id, r.kind, r.record_id ?? null, r.ref ?? null, r.job_id ?? null, r.decision ?? null, r.head ?? null, r.head_ar ?? null,
    r.letter_en ?? null, r.letter_ar ?? null, r.status || 'pending', r.assignee ?? null, r.decided_by ?? null, r.decided_at ?? null,
    r.edited_en ?? null, r.edited_ar ?? null, r.note ?? null, J(r.shadow), J(r.checks), J(r.sources), J(r.meta), r.created_at || now(), r.created_by ?? null,
  );
  return getReview(id)!;
}
export function getReview(id: string): ReviewRow | undefined {
  const r = get('SELECT * FROM desk_reviews WHERE id = ?', id);
  return r ? hydrate<ReviewRow>(r) : undefined;
}
export function updateReview(id: string, patch: Partial<ReviewRow>) {
  const cols: string[] = [];
  const vals: any[] = [];
  for (const [k, v] of Object.entries(patch)) {
    if (['shadow', 'checks', 'sources', 'meta'].includes(k)) {
      cols.push(`${k}_json = ?`);
      vals.push(J(v));
    } else {
      cols.push(`${k} = ?`);
      vals.push(v ?? null);
    }
  }
  if (cols.length) run(`UPDATE desk_reviews SET ${cols.join(', ')} WHERE id = ?`, ...vals, id);
  return getReview(id)!;
}
export function listReviews(where = '1=1', ...params: any[]): ReviewRow[] {
  return all(`SELECT * FROM desk_reviews WHERE ${where} ORDER BY created_at DESC, ref`, ...params).map((r) => hydrate<ReviewRow>(r));
}
export function pendingReviewFor(taskId: string, recordId: string) {
  return listReviews("task_id = ? AND record_id = ? AND status = 'pending'", taskId, recordId)[0];
}
export function reviewCounts(deskId: string, taskId: string) {
  const rows = all<{ status: string; n: number }>('SELECT status, COUNT(*) AS n FROM desk_reviews WHERE desk_id = ? AND task_id = ? GROUP BY status', deskId, taskId);
  const c: Record<string, number> = {};
  for (const r of rows) c[r.status] = Number(r.n);
  return c;
}

// ---- signals and lessons ----------------------------------------------------------------------------
export function insertSignal(s: Partial<SignalRow> & { desk_id: string; task_id: string; by: string; kind: string }): SignalRow {
  const id = s.id || uid('sg_');
  run(
    'INSERT INTO desk_signals (id, desk_id, task_id, case_ref, by, at, kind, before, after, note, pattern, review_id, lesson_id) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',
    id, s.desk_id, s.task_id, s.case_ref ?? null, s.by, s.at || now(), s.kind, s.before ?? null, s.after ?? null, s.note ?? null, s.pattern ?? null, s.review_id ?? null, s.lesson_id ?? null,
  );
  return get<SignalRow>('SELECT * FROM desk_signals WHERE id = ?', id)!;
}
export const listSignals = (where = '1=1', ...params: any[]) => all<SignalRow>(`SELECT * FROM desk_signals WHERE ${where} ORDER BY at DESC`, ...params);
export function linkSignals(ids: string[], lessonId: string) {
  for (const id of ids) run('UPDATE desk_signals SET lesson_id = ? WHERE id = ?', lessonId, id);
}

export function insertLesson(l: Partial<LessonRow> & { desk_id: string; task_id: string; key: string; text: Bi }): LessonRow {
  const id = l.id || uid('ls_');
  const at = l.created_at || now();
  run(
    `INSERT INTO desk_lessons (id, desk_id, task_id, key, text_json, why_json, signals_json, status, required, test_json, approvals_json, canary_json, effect_json, apply_json, proposed_by, created_at, updated_at, activated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    id, l.desk_id, l.task_id, l.key, J(l.text), J(l.why), J(l.signals || []), l.status || 'proposed', l.required ?? 2, J(l.test), J(l.approvals || []), J(l.canary), J(l.effect), J(l.apply ?? null),
    l.proposed_by ?? null, at, at, l.activated_at ?? null,
  );
  return getLesson(id)!;
}
export function getLesson(id: string): LessonRow | undefined {
  const r = get('SELECT * FROM desk_lessons WHERE id = ?', id);
  return r ? hydrate<LessonRow>(r) : undefined;
}
export function updateLesson(id: string, patch: Partial<LessonRow>) {
  const cols: string[] = ['updated_at = ?'];
  const vals: any[] = [now()];
  for (const [k, v] of Object.entries(patch)) {
    if (['text', 'why', 'signals', 'test', 'approvals', 'canary', 'effect', 'apply'].includes(k)) {
      cols.push(`${k}_json = ?`);
      vals.push(J(v));
    } else {
      cols.push(`${k} = ?`);
      vals.push(v ?? null);
    }
  }
  run(`UPDATE desk_lessons SET ${cols.join(', ')} WHERE id = ?`, ...vals, id);
  return getLesson(id)!;
}
export function listLessons(where = '1=1', ...params: any[]): LessonRow[] {
  return all(`SELECT * FROM desk_lessons WHERE ${where} ORDER BY created_at DESC`, ...params).map((r) => hydrate<LessonRow>(r));
}
export const activeLessons = (deskId: string, taskId?: string | null) =>
  taskId ? listLessons("desk_id = ? AND task_id = ? AND status = 'active'", deskId, taskId) : listLessons("desk_id = ? AND status = 'active'", deskId);
export const shadowLessons = (deskId: string, taskId: string) => listLessons("desk_id = ? AND task_id = ? AND status = 'shadow'", deskId, taskId);

// ---- test runs and outbox ---------------------------------------------------------------------------
export function insertTestRun(t: { desk_id: string; task_id: string; lesson_id?: string | null; job_id?: string | null; kind: string; by: string; result: any }) {
  const id = uid('tr_');
  run('INSERT INTO desk_test_runs (id, desk_id, task_id, lesson_id, job_id, kind, at, by, result_json) VALUES (?,?,?,?,?,?,?,?,?)', id, t.desk_id, t.task_id, t.lesson_id ?? null, t.job_id ?? null, t.kind, now(), t.by, J(t.result));
  return id;
}
export const listTestRuns = (deskId: string, taskId: string, limit = 10) =>
  all('SELECT * FROM desk_test_runs WHERE desk_id = ? AND task_id = ? ORDER BY at DESC LIMIT ?', deskId, taskId, limit).map((r) => hydrate<any>(r));

export interface OutboxRow {
  id: string;
  desk_id: string;
  record_id: string;
  ref: string;
  to_name: string;
  to_address: string | null;
  subject: string;
  body: string;
  lang: string;
  status: string;
  queued_by: string;
  queued_at: string;
  review_id: string | null;
  job_id: string | null;
  /** The class the letter was queued at: the highest of its record's and its work's (325_desk_outbox_class). */
  data_class: string;
}
export function queueOutbox(o: Omit<OutboxRow, 'id' | 'queued_at' | 'status' | 'data_class'> & { status?: string }) {
  const id = uid('ob_');
  const cls = highestClass([
    o.record_id ? get<{ classification: string }>('SELECT classification FROM records WHERE id = ?', o.record_id)?.classification : null,
    o.job_id ? get<{ data_class: string }>('SELECT data_class FROM jobs WHERE id = ?', o.job_id)?.data_class : null,
  ]);
  run(
    'INSERT INTO desk_outbox (id, desk_id, record_id, ref, to_name, to_address, subject, body, lang, status, queued_by, queued_at, review_id, job_id, data_class) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    id, o.desk_id, o.record_id, o.ref, o.to_name, o.to_address, o.subject, o.body, o.lang, o.status || 'queued', o.queued_by, now(), o.review_id, o.job_id, cls,
  );
  return get<OutboxRow>('SELECT * FROM desk_outbox WHERE id = ?', id)!;
}
export const listOutbox = (deskId: string, limit = 20) => all<OutboxRow>('SELECT * FROM desk_outbox WHERE desk_id = ? ORDER BY queued_at DESC LIMIT ?', deskId, limit);
