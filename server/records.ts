// Generic record store for every module (licensing cases, inquiries, CRM accounts, ...).
// Modules describe their entities in a manifest; records are rows with JSON data. Every change
// is versioned in record_history and announced on the event bus so routines and desks can react.
import { registerMigration, all, get, run, now, uid, J, P } from './db.ts';
import { publish } from './events.ts';
import { canSee, principals, type User } from './policy.ts';
import { classRank, DATA_CLASSES, type DataClass } from './config.ts';
import { fold, foldValues } from './fold.ts';

registerMigration(
  '020_records',
  `
CREATE TABLE records (
  id TEXT PRIMARY KEY, module TEXT NOT NULL, entity TEXT NOT NULL, title TEXT, status TEXT,
  data_json TEXT NOT NULL DEFAULT '{}', classification TEXT NOT NULL DEFAULT 'internal', acl_json TEXT,
  version INTEGER NOT NULL DEFAULT 1, created_at TEXT, updated_at TEXT, created_by TEXT, updated_by TEXT
);
CREATE INDEX records_me ON records(module, entity, status);
CREATE TABLE record_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT, record_id TEXT NOT NULL, version INTEGER NOT NULL, at TEXT NOT NULL,
  by TEXT, by_type TEXT, job_id TEXT, change_json TEXT, note TEXT
);
CREATE INDEX record_history_rec ON record_history(record_id);
`,
);

// A record made with an Idempotency-Key (issue 732): the same person sending the same request again within a day gets
// the record the first one made, not a second one. Kept per person: one person's key says nothing about another's.
registerMigration(
  '335_record_create_keys',
  `CREATE TABLE IF NOT EXISTS record_create_keys (user_id TEXT NOT NULL, key TEXT NOT NULL, request TEXT NOT NULL, record_id TEXT NOT NULL, at TEXT NOT NULL, PRIMARY KEY (user_id, key));
CREATE INDEX IF NOT EXISTS record_create_keys_at ON record_create_keys(at);`,
);
const KEY_HOURS = 24;
/** What this person's key made, if they sent it within the last day: the request's fingerprint and the record. */
export function madeWithKey(userId: string, key: string): { request: string; record_id: string } | undefined {
  run('DELETE FROM record_create_keys WHERE at < ?', new Date(Date.now() - KEY_HOURS * 3_600_000).toISOString());
  return get<{ request: string; record_id: string }>('SELECT request, record_id FROM record_create_keys WHERE user_id = ? AND key = ?', userId, key);
}
export const keepKey = (userId: string, key: string, request: string, recordId: string) =>
  run('INSERT OR REPLACE INTO record_create_keys (user_id, key, request, record_id, at) VALUES (?, ?, ?, ?, ?)', userId, key, request, recordId, now());

// What a list's search box matches: the title and every value, folded (server/fold.ts), so مستشفي الهدي finds
// مستشفى الهدى and 44712 finds ٤٤٧١٢ (issue 395). Kept on every write; existing records are folded here once.
registerMigration('328_records_search_text', () => {
  run('ALTER TABLE records ADD COLUMN search_text TEXT');
  foldMissing();
});

/** Folds the records that have no search text yet (those from before it, or written by hand). Returns how many. */
export function foldMissing() {
  let n = 0;
  for (;;) {
    const rows = all<{ id: string; title: string | null; data_json: string }>('SELECT id, title, data_json FROM records WHERE search_text IS NULL LIMIT 2000');
    if (!rows.length) return n;
    for (const r of rows) run('UPDATE records SET search_text = ? WHERE id = ?', foldValues(r.title, P(r.data_json, {})), r.id);
    n += rows.length;
  }
}

export interface RecordRow {
  id: string;
  module: string;
  entity: string;
  title: string;
  status: string | null;
  data: Record<string, any>;
  classification: DataClass;
  acl: string[] | null;
  version: number;
  created_at: string;
  updated_at: string;
  created_by?: string;
  updated_by?: string;
}

export interface EntityMeta {
  titleField?: string;
  statusField?: string;
  classification?: DataClass;
  acl?: string[];
  fields?: Record<string, { type: string; options?: string[] }>; // what a list can be sorted by, and a choice's order
}

// Modules register entity metadata here so the store can derive titles and defaults.
const entityMeta = new Map<string, EntityMeta>();
export function setEntityMeta(module: string, entity: string, meta: EntityMeta) {
  entityMeta.set(`${module}.${entity}`, meta);
}
export function getEntityMeta(module: string, entity: string): EntityMeta {
  return entityMeta.get(`${module}.${entity}`) || {};
}

// Apps fill in calculated fields and reference numbers here (see modules/derive.ts), so every
// write path (people, the agent, workflows, imports, sample data) gets the same values.
type Deriver = (module: string, entity: string, data: Record<string, any>, creating: boolean, id?: string) => Record<string, any>;
// before: the data before an update (null for a new record); gone: the record was deleted.
type AfterWrite = (record: RecordRow, changed: string[], before?: Record<string, any> | null, gone?: boolean) => void;
let deriver: Deriver | null = null;
let afterWrite: AfterWrite | null = null;
export function setDeriver(fn: Deriver | null, after?: AfterWrite | null) {
  deriver = fn;
  afterWrite = after ?? null;
}

function toRecord(r: any): RecordRow {
  return {
    id: r.id,
    module: r.module,
    entity: r.entity,
    title: r.title,
    status: r.status,
    data: P(r.data_json, {}),
    classification: r.classification,
    acl: P(r.acl_json, null),
    version: r.version,
    created_at: r.created_at,
    updated_at: r.updated_at,
    created_by: r.created_by,
    updated_by: r.updated_by,
  };
}

export function getRecord(id: string): RecordRow | undefined {
  const r = get('SELECT * FROM records WHERE id = ?', id);
  return r ? toRecord(r) : undefined;
}

/** Returns the record only if this user may see it. */
export function getRecordFor(user: User, id: string): RecordRow | undefined {
  const r = getRecord(id);
  return r && canSee(user, r.classification, r.acl) ? r : undefined;
}

export interface RecordQuery {
  module: string;
  entity: string;
  status?: string[] | null;
  where?: Record<string, any>; // exact match on data fields
  q?: string | null; // text match on title and data
  limit?: number;
  offset?: number;
  order?: string; // 'updated' (default), 'created', 'title', or a field and a direction: 'fee_aed:desc'
}

/**
 * A list's order. A field and a direction ("submitted_at:asc") sort by its value (#756): numbers as numbers, days
 * as days, text without regard to case, a choice in the order of its options. Empty values come last either way,
 * and the id breaks ties so a record is on exactly one page.
 */
function orderBy(query: RecordQuery): { sql: string; params: any[] } {
  const o = String(query.order || 'updated');
  if (o === 'title') return { sql: 'title ASC, id ASC', params: [] };
  if (o === 'created') return { sql: 'created_at DESC, id DESC', params: [] };
  const m = /^([a-z0-9_]+):(asc|desc)$/.exec(o);
  const f = m ? getEntityMeta(query.module, query.entity).fields?.[m[1]] : undefined;
  if (!m || !f) return { sql: 'updated_at DESC, id DESC', params: [] };
  const dir = m[2] === 'desc' ? 'DESC' : 'ASC';
  const path = `$.${m[1]}`;
  const empty = "(json_extract(data_json, ?) IS NULL OR json_extract(data_json, ?) = '') ASC";
  if (f.options?.length)
    return {
      sql: `${empty}, CASE json_extract(data_json, ?) ${f.options.map(() => 'WHEN ? THEN ?').join(' ')} ELSE ? END ${dir}, id ASC`,
      params: [path, path, path, ...f.options.flatMap((id, i) => [id, i]), f.options.length],
    };
  const value = f.type === 'number' || f.type === 'money' ? 'CAST(json_extract(data_json, ?) AS REAL)' : 'json_extract(data_json, ?) COLLATE NOCASE';
  return { sql: `${empty}, ${value} ${dir}, id ASC`, params: [path, path, path] };
}

/**
 * The records a person may see, as SQL: canSee's rule (the class within their clearance, then an access list that
 * names them, one of their groups or roles, or is empty). Applied before LIMIT and in counts, so a page is full,
 * "more" is right and a count is what the reader may see (issue 23). canSee still runs on every row read.
 */
function visibleSql(user: User): { sql: string; params: any[] } {
  const cls = "COALESCE(NULLIF(classification, ''), 'internal')"; // canSee reads a missing class as internal…
  const allowed = DATA_CLASSES.filter((c) => classRank(c) <= classRank(user.clearance));
  const mine = principals(user);
  return {
    sql:
      `(${cls} IN (${allowed.map(() => '?').join(',')}) OR ${cls} NOT IN (${DATA_CLASSES.map(() => '?').join(',')}))` + // …and one it does not know as public
      // CASE, so a list that is not JSON is never handed to json_each (P reads it as no list, which canSee lets by).
      ` AND (CASE WHEN acl_json IS NULL OR NOT json_valid(acl_json) THEN 1 WHEN json_type(acl_json) <> 'array' OR json_array_length(acl_json) = 0 THEN 1` +
      ` ELSE EXISTS (SELECT 1 FROM json_each(records.acl_json) WHERE json_each.value IN (${mine.map(() => '?').join(',')})) END)`,
    params: [...allowed, ...DATA_CLASSES, ...mine],
  };
}

export function listRecords(user: User | null, query: RecordQuery): RecordRow[] {
  const where = ['module = ?', 'entity = ?'];
  const params: any[] = [query.module, query.entity];
  if (user) {
    const v = visibleSql(user);
    where.push(v.sql);
    params.push(...v.params);
  }
  if (query.status?.length) {
    where.push(`status IN (${query.status.map(() => '?').join(',')})`);
    params.push(...query.status);
  }
  const q = query.q ? fold(query.q).trim() : '';
  if (q) {
    where.push('(instr(search_text, ?) > 0 OR (search_text IS NULL AND (title LIKE ? OR data_json LIKE ?)))');
    params.push(q, `%${query.q}%`, `%${query.q}%`);
  }
  for (const [k, v] of Object.entries(query.where || {})) {
    where.push(`json_extract(data_json, ?) = ?`);
    params.push(`$.${k}`, typeof v === 'boolean' ? (v ? 1 : 0) : v);
  }
  // The id breaks ties, so a record is on exactly one page however many share a title, a time or a value.
  const order = orderBy(query);
  const rows = all(`SELECT * FROM records WHERE ${where.join(' AND ')} ORDER BY ${order.sql} LIMIT ? OFFSET ?`, ...params, ...order.params, query.limit ?? 500, query.offset ?? 0).map(toRecord);
  return user ? rows.filter((r) => canSee(user, r.classification, r.acl)) : rows;
}

/** How many records of a list are at each status; with a reader, only those they may see (issue 23). */
export function countByStatus(module: string, entity: string, user?: User | null): Record<string, number> {
  const params: any[] = [module, entity];
  let sql = 'SELECT status, COUNT(*) AS n FROM records WHERE module = ? AND entity = ?';
  if (user) {
    const v = visibleSql(user);
    sql += ` AND ${v.sql}`;
    params.push(...v.params);
  }
  return Object.fromEntries(all<any>(`${sql} GROUP BY status`, ...params).map((r) => [r.status ?? '', r.n]));
}

/** How many records a list holds; with a reader, only those they may see. */
export function countRecords(module: string, entity: string, status?: string[], user?: User | null) {
  const params: any[] = [module, entity];
  let sql = 'SELECT COUNT(*) AS n FROM records WHERE module = ? AND entity = ?';
  if (status?.length) {
    sql += ` AND status IN (${status.map(() => '?').join(',')})`;
    params.push(...status);
  }
  if (user) {
    const v = visibleSql(user);
    sql += ` AND ${v.sql}`;
    params.push(...v.params);
  }
  return (get<any>(sql, ...params)?.n as number) || 0;
}

function deriveTitle(module: string, entity: string, data: any, fallback?: string) {
  const m = getEntityMeta(module, entity);
  const v = m.titleField ? data[m.titleField] : data.ref || data.name || data.title || data.subject;
  return String(v ?? fallback ?? '').slice(0, 200);
}
function deriveStatus(module: string, entity: string, data: any) {
  const f = getEntityMeta(module, entity).statusField || 'status';
  return data[f] != null ? String(data[f]) : null;
}

export interface WriteMeta {
  by: string; // user id, agent id or 'system'
  byType?: 'user' | 'agent' | 'system';
  jobId?: string | null;
  note?: string;
  silent?: boolean; // seed loading: no events
  noWorkflows?: boolean; // a past record brought in by an import: its created event starts no workflow
  rewrite?: boolean; // seed loading: correct stored values in place, without a new version
  expectVersion?: number; // the version the writer read: a field someone changed since is not overwritten (VersionConflict)
  at?: string; // seed loading: when the record really arrived (ISO, in the past)
}

export function createRecord(
  input: { module: string; entity: string; data: Record<string, any>; id?: string; classification?: DataClass; acl?: string[] | null },
  meta: WriteMeta,
): RecordRow {
  const em = getEntityMeta(input.module, input.entity);
  const id = input.id || uid('rec_');
  if (deriver) input = { ...input, data: deriver(input.module, input.entity, input.data, true, id) };
  const at = meta.at || now();
  const title = deriveTitle(input.module, input.entity, input.data, id);
  run(
    'INSERT INTO records (id, module, entity, title, status, data_json, search_text, classification, acl_json, version, created_at, updated_at, created_by, updated_by) VALUES (?,?,?,?,?,?,?,?,?,1,?,?,?,?)',
    id,
    input.module,
    input.entity,
    title,
    deriveStatus(input.module, input.entity, input.data),
    J(input.data),
    foldValues(title, input.data),
    input.classification || em.classification || 'internal',
    J(input.acl ?? em.acl ?? null),
    at,
    at,
    meta.by,
    meta.by,
  );
  run('INSERT INTO record_history (record_id, version, at, by, by_type, job_id, change_json, note) VALUES (?,?,?,?,?,?,?,?)', id, 1, at, meta.by, meta.byType || 'user', meta.jobId || null, J({ created: input.data }), meta.note || null);
  const rec = getRecord(id)!;
  if (!meta.silent) publish('records', `${input.module}.${input.entity}.created`, { record: rec, by: meta.by, byType: meta.byType || 'user', jobId: meta.jobId, ...(meta.noWorkflows ? { noWorkflows: true } : {}) });
  // Sample data is recalculated in one pass after loading (modules/index.ts), not record by record.
  if (!meta.silent) afterWrite?.(rec, Object.keys(input.data), null);
  return rec;
}

/** Applies a partial update to record data. Returns the new record and the field-level diff. */
/** A field someone changed after the version a save was based on, with its value now and who changed it last. */
export interface StaleField {
  field: string;
  value: any;
  by: string | null;
  at: string;
}

/**
 * A save from a form or a tool that read the record at an older version and would change again a field someone
 * changed since (#536). Fields nobody else touched are not a conflict: a form sends only what it changed.
 */
export class VersionConflict extends Error {
  version: number;
  fields: StaleField[];
  constructor(version: number, fields: StaleField[]) {
    super(`This record changed after it was read: ${fields.map((f) => f.field).join(', ')} (now version ${version}).`);
    this.version = version;
    this.fields = fields;
  }
}

/** The fields of `patch` that changed after `version` and that the patch would change again. */
export function staleFields(cur: RecordRow, version: number, patch: Record<string, any>): StaleField[] {
  if (!Number.isFinite(version) || cur.version <= version) return [];
  const last = new Map<string, { by: string | null; at: string }>();
  for (const r of all<any>('SELECT at, by, change_json FROM record_history WHERE record_id = ? AND version > ? ORDER BY version', cur.id, version))
    for (const k of Object.keys(P(r.change_json, {}))) last.set(k, { by: r.by, at: r.at });
  return Object.keys(patch)
    .filter((k) => last.has(k) && JSON.stringify(patch[k] ?? null) !== JSON.stringify(cur.data[k] ?? null))
    .map((k) => ({ field: k, value: cur.data[k] ?? null, ...last.get(k)! }));
}

export function updateRecord(id: string, patch: Record<string, any>, meta: WriteMeta) {
  const cur = getRecord(id);
  if (!cur) throw new Error(`Record ${id} not found`);
  if (meta.expectVersion != null) {
    const stale = staleFields(cur, meta.expectVersion, patch);
    if (stale.length) throw new VersionConflict(cur.version, stale);
  }
  const diff: Record<string, { from: any; to: any }> = {};
  const data = deriver ? deriver(cur.module, cur.entity, { ...cur.data, ...patch }, false, id) : { ...cur.data, ...patch };
  for (const k of new Set([...Object.keys(patch), ...Object.keys(data)])) if (JSON.stringify(cur.data[k] ?? null) !== JSON.stringify(data[k] ?? null)) diff[k] = { from: cur.data[k] ?? null, to: data[k] ?? null };
  if (!Object.keys(diff).length) return { record: cur, diff };
  const title = deriveTitle(cur.module, cur.entity, data, cur.title);
  if (meta.rewrite) {
    run('UPDATE records SET data_json=?, title=?, status=?, search_text=? WHERE id=?', J(data), title, deriveStatus(cur.module, cur.entity, data), foldValues(title, data), id);
    return { record: getRecord(id)!, diff };
  }
  const version = cur.version + 1;
  const at = now();
  run(
    'UPDATE records SET data_json=?, title=?, status=?, search_text=?, version=?, updated_at=?, updated_by=? WHERE id=?',
    J(data),
    title,
    deriveStatus(cur.module, cur.entity, data),
    foldValues(title, data),
    version,
    at,
    meta.by,
    id,
  );
  run('INSERT INTO record_history (record_id, version, at, by, by_type, job_id, change_json, note) VALUES (?,?,?,?,?,?,?,?)', id, version, at, meta.by, meta.byType || 'user', meta.jobId || null, J(diff), meta.note || null);
  const record = getRecord(id)!;
  if (!meta.silent) publish('records', `${cur.module}.${cur.entity}.updated`, { record, diff, by: meta.by, byType: meta.byType || 'user', jobId: meta.jobId });
  afterWrite?.(record, Object.keys(diff), cur.data);
  return { record, diff };
}

export function deleteRecord(id: string, meta: WriteMeta) {
  const cur = getRecord(id);
  if (!cur) return;
  run('DELETE FROM records WHERE id = ?', id);
  run('INSERT INTO record_history (record_id, version, at, by, by_type, job_id, change_json, note) VALUES (?,?,?,?,?,?,?,?)', id, cur.version + 1, now(), meta.by, meta.byType || 'user', meta.jobId || null, J({ deleted: true }), meta.note || null);
  publish('records', `${cur.module}.${cur.entity}.deleted`, { record: cur, by: meta.by });
  afterWrite?.(cur, Object.keys(cur.data), cur.data, true);
}

/**
 * Erasure (issue 577). eraseRecordRows takes a record and its history out for good. eraseFieldValue takes one field's
 * value out of the record and out of every line of its history, the line that made it included, and returns the
 * values the field ever held, so what was written about the record elsewhere can be cleared of them too.
 */
export function eraseRecordRows(id: string) {
  run('DELETE FROM record_create_keys WHERE record_id = ?', id);
  run('DELETE FROM record_history WHERE record_id = ?', id);
  run('DELETE FROM records WHERE id = ?', id);
}
export function eraseFieldValue(id: string, field: string, by: string): { values: any[]; record: RecordRow } | null {
  const cur = getRecord(id);
  if (!cur) return null;
  const values: any[] = [cur.data[field]];
  for (const r of all<any>('SELECT id, change_json FROM record_history WHERE record_id = ?', id)) {
    const ch: Record<string, any> = P(r.change_json, {});
    let hit = false;
    if (ch.created && typeof ch.created === 'object' && field in ch.created) {
      values.push(ch.created[field]);
      delete ch.created[field];
      hit = true;
    }
    if (field in ch && field !== 'created') {
      values.push(ch[field]?.from, ch[field]?.to);
      ch[field] = { from: null, to: null, erased: true };
      hit = true;
    }
    if (hit) run('UPDATE record_history SET change_json = ? WHERE id = ?', J(ch), r.id);
  }
  // A create key keeps a hash of what was sent, the erased value included: it goes too, so a retry makes a new record.
  run('DELETE FROM record_create_keys WHERE record_id = ?', id);
  const data = { ...cur.data };
  delete data[field];
  // A title made from the erased field is not kept: the record is then named by its id.
  const title = deriveTitle(cur.module, cur.entity, data, '') || cur.id;
  const version = cur.version + 1;
  const at = now();
  run('UPDATE records SET data_json=?, title=?, status=?, search_text=?, version=?, updated_at=?, updated_by=? WHERE id=?', J(data), title, deriveStatus(cur.module, cur.entity, data), foldValues(title, data), version, at, by, id);
  run('INSERT INTO record_history (record_id, version, at, by, by_type, job_id, change_json, note) VALUES (?,?,?,?,?,?,?,?)', id, version, at, by, 'user', null, J({ [field]: { from: null, to: null, erased: true } }), null);
  return { values: values.filter((v) => v != null && v !== ''), record: getRecord(id)! };
}

export function recordHistory(id: string) {
  return all('SELECT * FROM record_history WHERE record_id = ? ORDER BY version DESC', id).map((r: any) => ({ ...r, change: P(r.change_json, {}) }));
}

export function deleteModuleRecords(module: string) {
  run('DELETE FROM record_history WHERE record_id IN (SELECT id FROM records WHERE module = ?)', module);
  run('DELETE FROM records WHERE module = ?', module);
}
