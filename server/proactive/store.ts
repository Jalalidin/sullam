// Tables for proactive Sullam: the checks it runs, what it found, people's feedback, standing grants
// ("always do this") and which pushes went out, so nobody is told the same thing twice.
import { registerMigration, all, get, run, now, uid, J, hydrate, getSetting, setSetting } from '../db.ts';
import type { Risk } from '../policy.ts';
import { config } from '../config.ts';
import { getInitiative } from '../initiative.ts';
import { DEFAULT_SETTINGS, type TunableSettings, type ActionTaken, type Candidate, type CheckDef, type CheckRow, type FindingRow, type FindingStatus, type GuardResult, type LastRun, type Settings, type Stage } from './types.ts';

registerMigration(
  '100_proactive',
  `
CREATE TABLE watch_checks (
  id TEXT PRIMARY KEY, desk_id TEXT, def_json TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT, updated_by TEXT, last_run_at TEXT, last_json TEXT
);
CREATE TABLE findings (
  id TEXT PRIMARY KEY, check_id TEXT NOT NULL, desk_id TEXT, fingerprint TEXT NOT NULL, subject TEXT,
  kind TEXT, severity TEXT, mode TEXT, status TEXT NOT NULL DEFAULT 'open', stage TEXT NOT NULL DEFAULT 'noticed',
  title_json TEXT, why_json TEXT, evidence_json TEXT, cite_json TEXT, action_json TEXT, guard_json TEXT,
  confidence REAL, audience_json TEXT, record_id TEXT, metric REAL, data_json TEXT, actions_json TEXT,
  created_at TEXT, updated_at TEXT, seen_at TEXT, resolved_at TEXT, resolved_by TEXT
);
CREATE UNIQUE INDEX findings_fp ON findings(check_id, fingerprint);
CREATE INDEX findings_status ON findings(status, stage);
CREATE TABLE proactive_feedback (
  id TEXT PRIMARY KEY, finding_id TEXT, check_id TEXT NOT NULL, subject TEXT, user_id TEXT NOT NULL,
  kind TEXT NOT NULL, metric REAL, until TEXT, at TEXT NOT NULL
);
CREATE INDEX proactive_feedback_user ON proactive_feedback(user_id, check_id);
CREATE TABLE guard_grants (
  id TEXT PRIMARY KEY, check_id TEXT NOT NULL, user_id TEXT NOT NULL, risk TEXT NOT NULL, created_at TEXT, created_by TEXT
);
CREATE TABLE proactive_deliveries (
  finding_id TEXT NOT NULL, user_id TEXT NOT NULL, channel TEXT NOT NULL, at TEXT NOT NULL,
  PRIMARY KEY (finding_id, user_id, channel)
);
`,
);

// ---- settings ---------------------------------------------------------------------------------
const SETTINGS_KEY = 'proactive.settings';
const tunable = (): TunableSettings => {
  const s = getSetting<Partial<TunableSettings>>(SETTINGS_KEY, {}) || {};
  return { budget: s.budget ?? DEFAULT_SETTINGS.budget, quiet: { ...DEFAULT_SETTINGS.quiet, ...(s.quiet || {}) }, briefing: s.briefing || DEFAULT_SETTINGS.briefing };
};
/** The tunable settings plus the installation's initiative and cap, which admins cannot raise here. */
export function getSettings(): Settings {
  const mode = getInitiative().mode;
  return { ...tunable(), enabled: mode !== 'off', mode, cap: config.proactivity.cap, capNote: config.proactivity.capNote };
}
export function saveSettings(patch: Partial<TunableSettings>) {
  const cur = tunable();
  setSetting(SETTINGS_KEY, { budget: patch.budget ?? cur.budget, quiet: patch.quiet || cur.quiet, briefing: patch.briefing || cur.briefing });
  return getSettings();
}

// ---- checks -----------------------------------------------------------------------------------
const toCheck = (r: any): CheckRow => hydrate<CheckRow>(r);
export function upsertCheck(def: CheckDef, by = 'pack') {
  run(
    `INSERT INTO watch_checks (id, desk_id, def_json, enabled, updated_at, updated_by) VALUES (?,?,?,1,?,?)
     ON CONFLICT(id) DO UPDATE SET desk_id = excluded.desk_id, def_json = excluded.def_json, updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
    def.id,
    def.desk,
    J(def),
    now(),
    by,
  );
}
export const listChecks = (): CheckRow[] => all('SELECT * FROM watch_checks ORDER BY desk_id, rowid').map(toCheck);
export function getCheck(id: string): CheckRow | undefined {
  const r = get('SELECT * FROM watch_checks WHERE id = ?', id);
  return r ? toCheck(r) : undefined;
}
export function saveCheck(id: string, patch: { def?: CheckDef; enabled?: boolean }, by: string) {
  const cur = getCheck(id);
  if (!cur) return undefined;
  run('UPDATE watch_checks SET def_json = ?, enabled = ?, updated_at = ?, updated_by = ? WHERE id = ?', J(patch.def || cur.def), patch.enabled == null ? cur.enabled : patch.enabled ? 1 : 0, now(), by, id);
  return getCheck(id);
}
export function saveLastRun(id: string, last: LastRun) {
  run('UPDATE watch_checks SET last_run_at = ?, last_json = ? WHERE id = ?', last.at, J(last), id);
}

// ---- findings ---------------------------------------------------------------------------------
const toFinding = (r: any): FindingRow => {
  const f = hydrate<any>(r);
  return { ...f, evidence: f.evidence || [], audience: f.audience || [], actions: f.actions || [] };
};
export function getFinding(id: string): FindingRow | undefined {
  const r = get('SELECT * FROM findings WHERE id = ?', id);
  return r ? toFinding(r) : undefined;
}
export function findingByFingerprint(checkId: string, fingerprint: string) {
  const r = get('SELECT * FROM findings WHERE check_id = ? AND fingerprint = ?', checkId, fingerprint);
  return r ? toFinding(r) : undefined;
}
export function listFindings(where = '1=1', ...params: any[]): FindingRow[] {
  return all(`SELECT * FROM findings WHERE ${where} ORDER BY created_at DESC`, ...params).map(toFinding);
}

export function insertFinding(def: CheckDef, c: Candidate, stage: Stage, guard: GuardResult | null, actions: ActionTaken[] = [], at = now()): FindingRow {
  const id = uid('fnd_');
  run(
    `INSERT INTO findings (id, check_id, desk_id, fingerprint, subject, kind, severity, mode, status, stage, title_json, why_json, evidence_json, cite_json,
      action_json, guard_json, confidence, audience_json, record_id, metric, data_json, actions_json, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,'open',?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    id,
    def.id,
    def.desk,
    c.fingerprint,
    c.subject,
    def.kind,
    c.severity,
    def.mode,
    stage,
    J(c.title),
    J(c.why),
    J(c.evidence),
    J(def.cite || null),
    J(c.action || null),
    J(guard),
    c.confidence,
    J(c.audience),
    c.recordId || null,
    c.metric ?? null,
    J(c.data ?? null),
    J(actions),
    at,
    at,
  );
  return getFinding(id)!;
}

/** Refreshes what a still-open finding says (counts and dates move) without touching its stage. */
export function refreshFinding(id: string, c: Candidate) {
  run(
    'UPDATE findings SET title_json = ?, why_json = ?, evidence_json = ?, severity = ?, audience_json = ?, metric = ?, data_json = ?, action_json = ?, updated_at = ? WHERE id = ?',
    J(c.title),
    J(c.why),
    J(c.evidence),
    c.severity,
    J(c.audience),
    c.metric ?? null,
    J(c.data ?? null),
    J(c.action || null),
    now(),
    id,
  );
}

export function updateFinding(id: string, patch: { stage?: Stage; status?: FindingStatus; guard?: GuardResult | null; action?: Candidate['action']; addAction?: ActionTaken; resolvedBy?: string | null; seen?: boolean }) {
  const f = getFinding(id);
  if (!f) return undefined;
  const at = now();
  const actions = patch.addAction ? [...f.actions, patch.addAction] : f.actions;
  const status = patch.status || f.status;
  const resolved = status !== 'open' && f.status === 'open';
  run(
    'UPDATE findings SET stage = ?, status = ?, guard_json = ?, action_json = ?, actions_json = ?, updated_at = ?, seen_at = COALESCE(seen_at, ?), resolved_at = ?, resolved_by = ? WHERE id = ?',
    patch.stage || f.stage,
    status,
    J(patch.guard === undefined ? f.guard : patch.guard),
    J(patch.action === undefined ? f.action : patch.action),
    J(actions),
    at,
    patch.seen ? at : null,
    resolved ? at : f.resolved_at,
    resolved ? (patch.resolvedBy ?? null) : f.resolved_by,
    id,
  );
  return getFinding(id);
}

// ---- feedback ---------------------------------------------------------------------------------
export interface FeedbackRow {
  id: string;
  finding_id: string | null;
  check_id: string;
  subject: string | null;
  user_id: string;
  kind: 'useful' | 'not_now' | 'never';
  metric: number | null;
  until: string | null;
  at: string;
}
export function insertFeedback(f: Omit<FeedbackRow, 'id' | 'at'> & { at?: string }) {
  const id = uid('fb_');
  run('INSERT INTO proactive_feedback (id, finding_id, check_id, subject, user_id, kind, metric, until, at) VALUES (?,?,?,?,?,?,?,?,?)', id, f.finding_id, f.check_id, f.subject, f.user_id, f.kind, f.metric, f.until, f.at || now());
  return get<FeedbackRow>('SELECT * FROM proactive_feedback WHERE id = ?', id)!;
}
export const listFeedback = (where = '1=1', ...params: any[]) => all<FeedbackRow>(`SELECT * FROM proactive_feedback WHERE ${where} ORDER BY at DESC`, ...params);

// ---- grants -----------------------------------------------------------------------------------
export interface GrantRow {
  id: string;
  check_id: string;
  user_id: string;
  risk: Risk;
  created_at: string;
  created_by: string;
}
export function insertGrant(checkId: string, userId: string, risk: Risk, by: string) {
  const cur = get<GrantRow>('SELECT * FROM guard_grants WHERE check_id = ? AND user_id = ? AND risk = ?', checkId, userId, risk);
  if (cur) return cur;
  const id = uid('grant_');
  run('INSERT INTO guard_grants (id, check_id, user_id, risk, created_at, created_by) VALUES (?,?,?,?,?,?)', id, checkId, userId, risk, now(), by);
  return get<GrantRow>('SELECT * FROM guard_grants WHERE id = ?', id)!;
}
export const listGrants = (where = '1=1', ...params: any[]) => all<GrantRow>(`SELECT * FROM guard_grants WHERE ${where} ORDER BY created_at DESC`, ...params);
export const deleteGrant = (id: string) => run('DELETE FROM guard_grants WHERE id = ?', id).changes > 0;

// ---- deliveries -------------------------------------------------------------------------------
export function delivered(findingId: string, userId: string, channel: string) {
  return !!get('SELECT 1 FROM proactive_deliveries WHERE finding_id = ? AND user_id = ? AND channel = ?', findingId, userId, channel);
}
export function markDelivered(findingId: string, userId: string, channel: string) {
  run('INSERT OR IGNORE INTO proactive_deliveries (finding_id, user_id, channel, at) VALUES (?,?,?,?)', findingId, userId, channel, now());
}
/** Pushes this person has had since the start of the given ISO instant. */
export function pushesSince(userId: string, since: string) {
  return get<{ n: number }>("SELECT COUNT(*) AS n FROM proactive_deliveries WHERE user_id = ? AND channel = 'push' AND at >= ?", userId, since)!.n;
}
