// Connected-system definitions (seeded from the pack) and a log of every call made to them.
import { registerMigration, all, get, run, now, uid, J, P, getSetting, setSetting } from '../db.ts';
import { DATA_CLASSES, type DataClass } from '../config.ts';
import { normalizeConnector, type ConnectorDef } from './types.ts';

registerMigration(
  '122_connectors',
  `CREATE TABLE connector_defs (id TEXT PRIMARY KEY, def_json TEXT NOT NULL, updated_at TEXT);
   CREATE TABLE connector_calls (
     id TEXT PRIMARY KEY, connector TEXT NOT NULL, operation TEXT NOT NULL, mode TEXT NOT NULL, record_id TEXT, by TEXT NOT NULL,
     by_type TEXT NOT NULL, at TEXT NOT NULL, ms INTEGER, ok INTEGER NOT NULL, request_json TEXT, response_json TEXT, error TEXT, seq INTEGER
   );
   CREATE INDEX connector_calls_record ON connector_calls (record_id, at);
   CREATE INDEX connector_calls_conn ON connector_calls (connector, at);`,
);

let cache: Map<string, ConnectorDef> | null = null;
export function upsertConnector(raw: any) {
  const def = normalizeConnector(raw);
  run('INSERT INTO connector_defs (id, def_json, updated_at) VALUES (?,?,?) ON CONFLICT(id) DO UPDATE SET def_json = excluded.def_json, updated_at = excluded.updated_at', def.id, J(raw), now());
  cache = null;
  return def;
}
export function listConnectors(): ConnectorDef[] {
  if (!cache) {
    cache = new Map();
    for (const r of all<any>('SELECT id, def_json FROM connector_defs ORDER BY id'))
      try {
        cache.set(r.id, withCeiling(normalizeConnector(P(r.def_json))));
      } catch (e) {
        console.warn('[connectors] unusable definition', r.id, (e as Error).message);
      }
  }
  return [...cache.values()];
}
export const getConnector = (id: string) => listConnectors().find((c) => c.id === id);

// What an administrator set as the most sensitive class each system may receive. Kept apart from the
// definition, so it holds for a pack's systems too and stays when the pack is loaded again.
const CEILINGS = 'connector_ceilings';
function withCeiling(def: ConnectorDef): ConnectorDef {
  const set = getSetting<Record<string, DataClass>>(CEILINGS, {})?.[def.id];
  return set && DATA_CLASSES.includes(set) ? { ...def, maxClass: set } : def;
}
export function setConnectorCeiling(id: string, maxClass: DataClass) {
  setSetting(CEILINGS, { ...(getSetting<Record<string, DataClass>>(CEILINGS, {}) || {}), [id]: maxClass });
  cache = null;
}
/** The definition as it was saved (a pack's file, or what an administrator connected). */
export const rawConnector = (id: string): any | null => P(get<any>('SELECT def_json FROM connector_defs WHERE id = ?', id)?.def_json) || null;
export function deleteConnector(id: string) {
  run('DELETE FROM connector_defs WHERE id = ?', id);
  cache = null;
}
export function clearConnectorCache() {
  cache = null;
}

export interface CallRow {
  id: string;
  connector: string;
  operation: string;
  mode: string;
  record_id: string | null;
  by: string;
  by_type: string;
  at: string;
  ms: number | null;
  ok: number;
  request: any;
  response: any;
  error: string | null;
  seq: number | null;
}
const hydrate = (r: any): CallRow => ({ ...r, request: P(r.request_json), response: P(r.response_json) });
export function nextSeq(connector: string) {
  return ((get<any>('SELECT MAX(seq) AS n FROM connector_calls WHERE connector = ?', connector)?.n as number) || 0) + 1;
}
export function insertCall(c: Omit<CallRow, 'id' | 'at'> & { at?: string }) {
  const id = uid('call_');
  run(
    'INSERT INTO connector_calls (id, connector, operation, mode, record_id, by, by_type, at, ms, ok, request_json, response_json, error, seq) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    id, c.connector, c.operation, c.mode, c.record_id, c.by, c.by_type, c.at || now(), c.ms, c.ok, J(c.request), J(c.response), c.error, c.seq,
  );
  return id;
}
export const callsFor = (recordId: string, limit = 12) => all<any>('SELECT * FROM connector_calls WHERE record_id = ? ORDER BY at DESC LIMIT ?', recordId, limit).map(hydrate);
export const recentCalls = (connector: string, limit = 8) => all<any>('SELECT * FROM connector_calls WHERE connector = ? ORDER BY at DESC LIMIT ?', connector, limit).map(hydrate);
export function callCounts(connector: string) {
  const since = new Date(Date.now() - 30 * 86_400_000).toISOString();
  const r = get<any>('SELECT COUNT(*) AS n, SUM(ok) AS ok, MAX(at) AS last FROM connector_calls WHERE connector = ? AND at >= ?', connector, since);
  return { calls: Number(r?.n || 0), ok: Number(r?.ok || 0), last: r?.last || null };
}
