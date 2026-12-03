// Import definitions (from the pack) and import runs (each preview, and what was committed).
import { registerMigration, all, get, run, now, uid, J, P } from '../db.ts';
import { normalizeImport, type ImportDef } from './types.ts';

registerMigration(
  '120_imports',
  `
CREATE TABLE import_defs (id TEXT PRIMARY KEY, def_json TEXT NOT NULL, updated_at TEXT);
CREATE TABLE import_runs (
  id TEXT PRIMARY KEY, import_id TEXT NOT NULL, file_name TEXT, file_id TEXT, by TEXT, at TEXT,
  status TEXT NOT NULL, lines_json TEXT, counts_json TEXT, committed_at TEXT
);
CREATE INDEX import_runs_imp ON import_runs(import_id, at);
`,
);

let cache: Map<string, ImportDef> | null = null;

export function upsertImport(raw: any) {
  const def = normalizeImport(raw); // throws before anything is stored
  run('INSERT INTO import_defs (id, def_json, updated_at) VALUES (?,?,?) ON CONFLICT(id) DO UPDATE SET def_json = excluded.def_json, updated_at = excluded.updated_at', def.id, J(raw), now());
  cache = null;
  return def;
}

export function listImports(): ImportDef[] {
  if (!cache) {
    cache = new Map();
    for (const r of all<any>('SELECT id, def_json FROM import_defs ORDER BY id')) {
      try {
        cache.set(r.id, normalizeImport(P(r.def_json)));
      } catch (e) {
        console.warn('[imports] unusable definition', r.id, (e as Error).message);
      }
    }
  }
  return [...cache.values()];
}
export const getImport = (id: string) => (listImports(), cache!.get(id));
export const importsFor = (module: string, entity: string) => listImports().filter((d) => d.module === module && d.entity === entity);
export function clearImportCache() {
  cache = null;
}

export interface RunRow {
  id: string;
  import_id: string;
  file_name: string;
  file_id: string | null;
  by: string;
  at: string;
  status: 'preview' | 'committed';
  lines: any[];
  counts: Record<string, number>;
  committed_at: string | null;
}
const toRun = (r: any): RunRow => ({ ...r, lines: P(r.lines_json, []), counts: P(r.counts_json, {}) });

export function insertRun(r: { import_id: string; file_name: string; file_id: string | null; by: string; lines: any[]; counts: Record<string, number> }) {
  const id = uid('imp_');
  run('INSERT INTO import_runs (id, import_id, file_name, file_id, by, at, status, lines_json, counts_json) VALUES (?,?,?,?,?,?,?,?,?)', id, r.import_id, r.file_name, r.file_id, r.by, now(), 'preview', J(r.lines), J(r.counts));
  return id;
}
/** Previews nobody confirmed within a day. Returns their stored files so the caller can delete them. */
export function dropStalePreviews(): string[] {
  const cutoff = new Date(Date.now() - 86_400_000).toISOString();
  const files = all<any>("SELECT file_id FROM import_runs WHERE status = 'preview' AND at < ? AND file_id IS NOT NULL", cutoff).map((r) => r.file_id as string);
  run("DELETE FROM import_runs WHERE status = 'preview' AND at < ?", cutoff);
  return files;
}
export function getRun(id: string) {
  const r = get('SELECT * FROM import_runs WHERE id = ?', id);
  return r ? toRun(r) : undefined;
}
export function markCommitted(id: string, counts: Record<string, number>) {
  run("UPDATE import_runs SET status = 'committed', committed_at = ?, counts_json = ?, lines_json = NULL WHERE id = ?", now(), J(counts), id);
}
export function recentRuns(importId: string, limit = 5) {
  return all<any>("SELECT id, import_id, file_name, by, at, counts_json, committed_at FROM import_runs WHERE import_id = ? AND status = 'committed' ORDER BY committed_at DESC LIMIT ?", importId, limit).map((r) => ({ ...r, counts: P(r.counts_json, {}) }));
}
