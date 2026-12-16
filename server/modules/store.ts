// Tables for the Apps area: installed module manifests, builder drafts, and the record extras
// the generic record store does not keep (notes, outbox items, uploaded files).
import fs from 'node:fs';
import path from 'node:path';
import { registerMigration, all, get, run, now, uid, J, P } from '../db.ts';
import { config } from '../config.ts';
import { publish } from '../events.ts';
import type { Manifest } from './manifest.ts';
import { highestClass } from '../agent/clearance.ts';

registerMigration(
  '040_modules',
  `
CREATE TABLE modules (
  id TEXT PRIMARY KEY, version TEXT, source TEXT NOT NULL, category TEXT, manifest_json TEXT NOT NULL,
  installed INTEGER NOT NULL DEFAULT 0, installed_at TEXT, installed_by TEXT, uninstalled_at TEXT,
  sort INTEGER DEFAULT 0, created_at TEXT, updated_at TEXT
);
CREATE TABLE module_drafts (
  id TEXT PRIMARY KEY, prompt TEXT, manifest_json TEXT, model_json TEXT, created_by TEXT, created_at TEXT, installed_module TEXT
);
CREATE TABLE record_notes (
  id TEXT PRIMARY KEY, record_id TEXT NOT NULL, body TEXT NOT NULL, body_ar TEXT, by TEXT, by_type TEXT,
  at TEXT NOT NULL, run_id TEXT, job_id TEXT
);
CREATE INDEX record_notes_rec ON record_notes(record_id);
CREATE TABLE record_outbox (
  id TEXT PRIMARY KEY, record_id TEXT NOT NULL, module TEXT, tool TEXT, kind TEXT, to_addr TEXT, subject TEXT,
  body TEXT, body_ar TEXT, status TEXT NOT NULL, by TEXT, by_type TEXT, at TEXT, run_id TEXT, job_id TEXT, data_json TEXT
);
CREATE INDEX record_outbox_rec ON record_outbox(record_id);
CREATE TABLE record_files (id TEXT PRIMARY KEY, name TEXT, mime TEXT, size INTEGER, path TEXT, by TEXT, at TEXT);
`,
);

// A message waiting in a record's outbox keeps the class it was written at: the highest of its record's and its
// work's (insertOutbox). Messages from before take the class their record and work have now.
registerMigration('326_record_outbox_class', () => {
  run("ALTER TABLE record_outbox ADD COLUMN data_class TEXT NOT NULL DEFAULT 'internal'");
  // On a new installation the records and jobs tables may come later; there is nothing to fill in then.
  const have = (t: string) => !!get("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?", t);
  if (have('records') && have('jobs'))
    run(`UPDATE record_outbox SET data_class = COALESCE((
        SELECT c FROM (
          SELECT classification AS c FROM records WHERE records.id = record_outbox.record_id
          UNION ALL SELECT data_class FROM jobs WHERE jobs.id = record_outbox.job_id
        ) WHERE c IN ('public','internal','confidential','secret')
        ORDER BY CASE c WHEN 'secret' THEN 3 WHEN 'confidential' THEN 2 WHEN 'internal' THEN 1 ELSE 0 END DESC LIMIT 1
      ), 'internal')`);
});

// Sample records a catalogue or builder app brings with it, seeded on first install.
registerMigration('041_modules_samples', `ALTER TABLE modules ADD COLUMN samples_json TEXT;`);

export function setSamples(id: string, samples: Record<string, any[]> | null) {
  run('UPDATE modules SET samples_json = ? WHERE id = ?', J(samples), id);
}
export function getSamples(id: string): Record<string, any[]> | null {
  return P(get<any>('SELECT samples_json FROM modules WHERE id = ?', id)?.samples_json, null);
}

export interface ModuleRow {
  id: string;
  version: string;
  source: 'pack' | 'builder' | 'catalogue';
  category: string;
  manifest: Manifest;
  installed: boolean;
  installed_at: string | null;
  installed_by: string | null;
  uninstalled_at: string | null;
  sort: number;
}

const toModule = (r: any): ModuleRow => ({
  id: r.id,
  version: r.version,
  source: r.source,
  category: r.category,
  manifest: P(r.manifest_json),
  installed: !!r.installed,
  installed_at: r.installed_at,
  installed_by: r.installed_by,
  uninstalled_at: r.uninstalled_at,
  sort: r.sort || 0,
});

export function dbModules(): ModuleRow[] {
  return all('SELECT * FROM modules ORDER BY sort, created_at').map(toModule);
}
export function dbModule(id: string): ModuleRow | undefined {
  const r = get('SELECT * FROM modules WHERE id = ?', id);
  return r ? toModule(r) : undefined;
}
export function saveModuleRow(m: Manifest, source: ModuleRow['source'], installed: boolean, by?: string | null, sort = 0) {
  const at = now();
  const existing = dbModule(m.id);
  if (existing) {
    run('UPDATE modules SET version=?, category=?, manifest_json=?, updated_at=? WHERE id=?', m.version, m.category, J(m), at, m.id);
  } else {
    run(
      'INSERT INTO modules (id, version, source, category, manifest_json, installed, installed_at, installed_by, sort, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
      m.id,
      m.version,
      source,
      m.category,
      J(m),
      installed ? 1 : 0,
      installed ? at : null,
      installed ? by || 'system' : null,
      sort,
      at,
      at,
    );
  }
}
export function setInstalled(id: string, installed: boolean, by: string) {
  if (installed) run('UPDATE modules SET installed=1, installed_at=?, installed_by=?, uninstalled_at=NULL WHERE id=?', now(), by, id);
  else run('UPDATE modules SET installed=0, uninstalled_at=? WHERE id=?', now(), id);
}

// Earlier copies of an installed app, and workflows paused because a change or a removal broke them (issue 696).
registerMigration(
  '336_module_versions',
  `
CREATE TABLE module_versions (
  id TEXT PRIMARY KEY, module_id TEXT NOT NULL, version TEXT, manifest_json TEXT NOT NULL,
  hash TEXT NOT NULL, seq INTEGER NOT NULL, created_at TEXT NOT NULL, created_by TEXT
);
CREATE INDEX module_versions_mod ON module_versions(module_id, seq);
CREATE TABLE module_holds (
  id TEXT PRIMARY KEY, module_id TEXT NOT NULL, routine_id TEXT NOT NULL, reason TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX module_holds_one ON module_holds(module_id, routine_id, reason);
`,
);

export interface ModuleVersionRow {
  version: string;
  manifest_json: string;
  hash: string;
  seq: number;
  created_at: string;
}

/** Remembers a manifest when it is not already the latest copy of this app. Returns its hash. */
export function insertModuleVersion(moduleId: string, version: string, manifest: Manifest, hash: string, by: string) {
  const latest = get<{ hash: string; seq: number }>('SELECT hash, seq FROM module_versions WHERE module_id = ? ORDER BY seq DESC LIMIT 1', moduleId);
  if (latest?.hash === hash) return hash;
  run(
    'INSERT INTO module_versions (id, module_id, version, manifest_json, hash, seq, created_at, created_by) VALUES (?,?,?,?,?,?,?,?)',
    uid('mv_'),
    moduleId,
    version,
    J(manifest),
    hash,
    (latest?.seq || 0) + 1,
    now(),
    by,
  );
  return hash;
}
export function moduleVersions(moduleId: string): ModuleVersionRow[] {
  return all<ModuleVersionRow>('SELECT version, manifest_json, hash, seq, created_at FROM module_versions WHERE module_id = ? ORDER BY seq', moduleId);
}

export function insertHold(moduleId: string, routineId: string, reason: 'field' | 'uninstall') {
  const existing = get('SELECT id FROM module_holds WHERE module_id = ? AND routine_id = ? AND reason = ?', moduleId, routineId, reason);
  if (existing) return;
  run('INSERT INTO module_holds (id, module_id, routine_id, reason, created_at) VALUES (?,?,?,?,?)', uid('mh_'), moduleId, routineId, reason, now());
}
export function holdsFor(moduleId: string, reason?: 'field' | 'uninstall'): { id: string; routine_id: string; reason: string }[] {
  return reason
    ? all('SELECT id, routine_id, reason FROM module_holds WHERE module_id = ? AND reason = ? ORDER BY created_at', moduleId, reason)
    : all('SELECT id, routine_id, reason FROM module_holds WHERE module_id = ? ORDER BY created_at', moduleId);
}
export function deleteHold(id: string) {
  run('DELETE FROM module_holds WHERE id = ?', id);
}

// ---- notes ------------------------------------------------------------------------------------
export interface NoteRow {
  id: string;
  record_id: string;
  body: string;
  body_ar: string | null;
  by: string;
  by_type: string;
  at: string;
  run_id: string | null;
  job_id: string | null;
}
export function insertNote(n: { recordId: string; body: string; bodyAr?: string | null; by: string; byType: string; runId?: string | null; jobId?: string | null; at?: string }): NoteRow {
  const id = uid('note_');
  run('INSERT INTO record_notes (id, record_id, body, body_ar, by, by_type, at, run_id, job_id) VALUES (?,?,?,?,?,?,?,?,?)', id, n.recordId, n.body, n.bodyAr ?? null, n.by, n.byType, n.at || now(), n.runId ?? null, n.jobId ?? null);
  const row = get<NoteRow>('SELECT * FROM record_notes WHERE id = ?', id)!;
  publish('records', 'record.note', { recordId: n.recordId, note: { id, by: n.by, at: row.at } });
  return row;
}
export function listNotes(recordId: string): NoteRow[] {
  return all<NoteRow>('SELECT * FROM record_notes WHERE record_id = ? ORDER BY at DESC', recordId);
}

// ---- outbox -----------------------------------------------------------------------------------
export interface OutboxRow {
  id: string;
  record_id: string;
  module: string;
  tool: string;
  kind: string; // message | letter | reply | webhook
  to_addr: string | null;
  subject: string | null;
  body: string | null;
  body_ar: string | null;
  status: 'draft' | 'queued' | 'sent' | 'cancelled';
  by: string;
  by_type: string;
  at: string;
  run_id: string | null;
  job_id: string | null;
  data: any;
  /** The class the message was written at: the highest of its record's and its work's (326_record_outbox_class). */
  data_class: string;
}
export function insertOutbox(o: Omit<OutboxRow, 'id' | 'at' | 'data' | 'data_class'> & { data?: any }): OutboxRow {
  const id = uid('out_');
  const cls = highestClass([
    get<{ classification: string }>('SELECT classification FROM records WHERE id = ?', o.record_id)?.classification,
    o.job_id ? get<{ data_class: string }>('SELECT data_class FROM jobs WHERE id = ?', o.job_id)?.data_class : null,
  ]);
  run(
    'INSERT INTO record_outbox (id, record_id, module, tool, kind, to_addr, subject, body, body_ar, status, by, by_type, at, run_id, job_id, data_json, data_class) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    id,
    o.record_id,
    o.module,
    o.tool,
    o.kind,
    o.to_addr,
    o.subject,
    o.body,
    o.body_ar,
    o.status,
    o.by,
    o.by_type,
    now(),
    o.run_id,
    o.job_id,
    J(o.data ?? null),
    cls,
  );
  publish('records', 'record.outbox', { recordId: o.record_id, id, status: o.status });
  return listOutbox(o.record_id).find((x) => x.id === id)!;
}
export function listOutbox(recordId: string): OutboxRow[] {
  return all('SELECT * FROM record_outbox WHERE record_id = ? ORDER BY at DESC', recordId).map((r: any) => ({ ...r, data: P(r.data_json) }));
}

// ---- files ------------------------------------------------------------------------------------
const FILE_DIR = () => path.join(config.dataDir, 'files', 'records');
export function saveFile(name: string, mime: string, bytes: Uint8Array, by: string) {
  const id = uid('file_');
  fs.mkdirSync(FILE_DIR(), { recursive: true });
  const safe = name.replace(/[^\w.\- ]+/g, '_').slice(-120) || 'file';
  const p = path.join(FILE_DIR(), `${id}-${safe}`);
  fs.writeFileSync(p, bytes);
  run('INSERT INTO record_files (id, name, mime, size, path, by, at) VALUES (?,?,?,?,?,?,?)', id, name, mime, bytes.byteLength, p, by, now());
  return { id, name, mime, size: bytes.byteLength };
}
export function getFile(id: string) {
  return get<{ id: string; name: string; mime: string; size: number; path: string }>('SELECT * FROM record_files WHERE id = ?', id);
}
export function deleteFile(id: string) {
  const f = getFile(id);
  if (!f) return;
  fs.rmSync(f.path, { force: true });
  run('DELETE FROM record_files WHERE id = ?', id);
}

/** Erasure (issue 577): a record's notes, messages and files go with it. */
export function eraseRecordExtras(recordId: string, fileIds: string[]) {
  run('DELETE FROM record_notes WHERE record_id = ?', recordId);
  run('DELETE FROM record_outbox WHERE record_id = ?', recordId);
  for (const f of fileIds) deleteFile(f);
}
/** One field's erased values, taken out of what was written about the record: its notes and its messages. */
export function scrubRecordText(recordId: string, values: string[]) {
  const words = [...new Set(values.map((v) => v.trim()).filter((v) => v.length >= 3))].sort((a, b) => b.length - a.length);
  if (!words.length) return 0;
  const clear = (s: string | null) => (s == null ? s : words.reduce((x, w) => x.split(w).join('[erased]'), s));
  let changed = 0;
  for (const n of all<any>('SELECT id, body, body_ar FROM record_notes WHERE record_id = ?', recordId)) {
    const body = clear(n.body)!;
    const bodyAr = clear(n.body_ar);
    if (body !== n.body || bodyAr !== n.body_ar) changed += Number(run('UPDATE record_notes SET body = ?, body_ar = ? WHERE id = ?', body, bodyAr, n.id).changes);
  }
  for (const o of all<any>('SELECT id, to_addr, subject, body, body_ar, data_json FROM record_outbox WHERE record_id = ?', recordId)) {
    const next = [clear(o.to_addr), clear(o.subject), clear(o.body), clear(o.body_ar), clear(o.data_json)];
    if (next.some((v, i) => v !== [o.to_addr, o.subject, o.body, o.body_ar, o.data_json][i])) changed += Number(run('UPDATE record_outbox SET to_addr = ?, subject = ?, body = ?, body_ar = ?, data_json = ? WHERE id = ?', ...next, o.id).changes);
  }
  return changed;
}

// ---- drafts -----------------------------------------------------------------------------------
export function saveDraft(prompt: string, manifest: Manifest, model: any, by: string) {
  const id = uid('mdr_');
  run('INSERT INTO module_drafts (id, prompt, manifest_json, model_json, created_by, created_at) VALUES (?,?,?,?,?,?)', id, prompt, J(manifest), J(model), by, now());
  return id;
}
export function getDraft(id: string) {
  const r = get<any>('SELECT * FROM module_drafts WHERE id = ?', id);
  return r ? { id: r.id, prompt: r.prompt, manifest: P<Manifest>(r.manifest_json), model: P(r.model_json), created_by: r.created_by, installed_module: r.installed_module } : undefined;
}
export function markDraftInstalled(id: string, moduleId: string) {
  run('UPDATE module_drafts SET installed_module = ? WHERE id = ?', moduleId, id);
}
