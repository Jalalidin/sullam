// Model connections and aliases. API keys are sealed at rest (config.seal) and only
// unsealed in memory when a call is made. Rows with an owner are a person's own
// connection ("My AI accounts"): never used by automatic routing, capped at internal data.
import { registerMigration, all, get, run, now, uid, J, P, getSetting, setSetting } from '../db.ts';
import { seal, unseal, classRank, type DataClass } from '../config.ts';
import type { Alias, Connection, ProviderAdapter, ProviderKind, Residency } from './types.ts';
import { scrubUserinfo } from './http.ts';
import { openHeaders, sealHeaders, sealStoredHeaders } from '../sealed-headers.ts';

registerMigration(
  '010_models',
  `
CREATE TABLE connections (
  id TEXT PRIMARY KEY, kind TEXT NOT NULL, name TEXT NOT NULL, base_url TEXT, api_key_sealed TEXT,
  headers_json TEXT, residency TEXT NOT NULL DEFAULT 'global-cloud', max_class TEXT NOT NULL DEFAULT 'internal',
  enabled INTEGER NOT NULL DEFAULT 1, extra_json TEXT, status_json TEXT, created_at TEXT, updated_at TEXT
);
CREATE TABLE aliases (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, purpose TEXT NOT NULL, connection_id TEXT NOT NULL, model TEXT NOT NULL,
  max_class TEXT NOT NULL DEFAULT 'internal', is_default INTEGER NOT NULL DEFAULT 0, fallback_alias_id TEXT,
  sort INTEGER DEFAULT 0, created_at TEXT
);
`,
);

registerMigration(
  '011_models_personal',
  `
ALTER TABLE connections ADD COLUMN owner TEXT;
ALTER TABLE aliases ADD COLUMN owner TEXT;
CREATE INDEX connections_owner ON connections(owner);
CREATE INDEX aliases_owner ON aliases(owner);
`,
);
// Header values carry keys: kept sealed like the API key (#131).
registerMigration('seal_headers_connections', () => sealStoredHeaders('connections'));
registerMigration('012_connection_name_ar', 'ALTER TABLE connections ADD COLUMN name_ar TEXT;');

/** Personal connections may never receive more than this. */
export const PERSONAL_CEILING: DataClass = 'internal';

/** Highest data class each residency may receive unless an admin lowers it. */
export const RESIDENCY_CEILING: Record<Residency, DataClass> = {
  'on-box': 'secret',
  'client-network': 'secret',
  'in-country-cloud': 'confidential',
  'global-cloud': 'internal',
};

const adapters = new Map<ProviderKind, ProviderAdapter>();
export function registerAdapter(a: ProviderAdapter) {
  adapters.set(a.kind, a);
}
export function getAdapter(kind: ProviderKind): ProviderAdapter | undefined {
  return adapters.get(kind);
}
export function listAdapters() {
  return [...adapters.values()].map((a) => ({ kind: a.kind, label: a.label, embeds: !!a.embed }));
}

function toConnection(r: any, withKey = true): Connection & { status?: any; hasKey?: boolean } {
  return {
    id: r.id,
    kind: r.kind,
    name: r.name,
    name_ar: r.name_ar ?? null,
    baseUrl: r.base_url ? scrubUserinfo(r.base_url) : r.base_url,
    apiKey: withKey ? unseal(r.api_key_sealed) : null,
    hasKey: !!r.api_key_sealed,
    headers: openHeaders(r.headers_json, null),
    residency: r.residency,
    maxClass: r.max_class,
    enabled: !!r.enabled,
    extra: P(r.extra_json, null),
    status: P(r.status_json, null),
    owner: r.owner ?? null,
  };
}

export function getConnection(id: string) {
  const r = get('SELECT * FROM connections WHERE id = ?', id);
  return r ? toConnection(r) : undefined;
}
/** Organisation connections by default; pass an owner id for that person's own, or 'all'. */
export function listConnections(withKeys = false, owner: string | 'all' | null = null) {
  const rows = owner === 'all' ? all('SELECT * FROM connections ORDER BY created_at') : owner ? all('SELECT * FROM connections WHERE owner = ? ORDER BY created_at', owner) : all('SELECT * FROM connections WHERE owner IS NULL ORDER BY created_at');
  return rows.map((r) => toConnection(r, withKeys));
}

/** The key itself never leaves the server; screens get this hint instead. */
export function keyHint(id: string): string {
  const r = get<any>('SELECT api_key_sealed FROM connections WHERE id = ?', id);
  const k = r?.api_key_sealed ? unseal(r.api_key_sealed) : null;
  if (!k) return '';
  return k.length <= 10 ? '••••' : `${k.slice(0, 3)}…${k.slice(-4)}`;
}

export function saveConnection(c: Partial<Connection> & { kind: ProviderKind; name: string; apiKey?: string | null; keepKey?: boolean }) {
  const id = c.id || uid('conn_');
  const existing = get<any>('SELECT * FROM connections WHERE id = ?', id);
  const sealed = c.apiKey ? seal(c.apiKey) : existing && c.keepKey !== false ? existing.api_key_sealed : null;
  const owner = existing ? existing.owner : (c.owner ?? null);
  const nameAr = c.name_ar !== undefined ? c.name_ar || null : (existing?.name_ar ?? null);
  let maxClass = c.maxClass || existing?.max_class || 'internal';
  if (owner && classRank(maxClass) > classRank(PERSONAL_CEILING)) maxClass = PERSONAL_CEILING;
  if (existing) {
    run(
      'UPDATE connections SET kind=?, name=?, name_ar=?, base_url=?, api_key_sealed=?, headers_json=?, residency=?, max_class=?, enabled=?, extra_json=?, updated_at=? WHERE id=?',
      c.kind,
      c.name,
      nameAr,
      c.baseUrl ? scrubUserinfo(c.baseUrl) : null,
      sealed,
      sealHeaders(c.headers ?? null),
      c.residency || existing.residency,
      maxClass,
      c.enabled === false ? 0 : 1,
      J(c.extra ?? null),
      now(),
      id,
    );
  } else {
    run(
      'INSERT INTO connections (id, kind, name, name_ar, base_url, api_key_sealed, headers_json, residency, max_class, enabled, extra_json, owner, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
      id,
      c.kind,
      c.name,
      nameAr,
      c.baseUrl ? scrubUserinfo(c.baseUrl) : null,
      sealed,
      sealHeaders(c.headers ?? null),
      c.residency || 'global-cloud',
      maxClass,
      c.enabled === false ? 0 : 1,
      J(c.extra ?? null),
      owner,
      now(),
      now(),
    );
  }
  return getConnection(id)!;
}

export interface ConnectionStatus {
  ok: boolean;
  message: string;
  at?: string;
  latencyMs?: number;
  models?: number;
  model?: string;
  tools?: boolean | null; // true: a tool call came back in the probe; false: none; null: not checked
  /** This server refuses a system message: the instructions go in the first user message. */
  foldSystem?: boolean;
  /** The long context probe: the server kept the start of the prompt, or it did not. */
  context?: 'ok' | 'cut';
  /** Tokens the server keeps, when the probe or /api/show said. */
  kept?: number;
}
export function setConnectionStatus(id: string, status: ConnectionStatus) {
  if (status.message) status = { ...status, message: scrubUserinfo(status.message) };
  const prev = P<ConnectionStatus | null>(get<any>('SELECT status_json FROM connections WHERE id = ?', id)?.status_json, null);
  run('UPDATE connections SET status_json = ? WHERE id = ?', J({ ...(prev || {}), ...status, at: status.at || now() }), id);
}

/** Merges one learnt fact (tools, folding the system message) without wiping ok or the last message. No row: nothing is written. */
export function patchConnectionStatus(id: string, patch: Partial<ConnectionStatus>) {
  const row = get<any>('SELECT status_json FROM connections WHERE id = ?', id);
  if (!row) return;
  const prev = P<ConnectionStatus | null>(row.status_json, null) || { ok: false, message: '' };
  const next: ConnectionStatus = { ...prev, ...patch, at: now() };
  if (next.message) next.message = scrubUserinfo(next.message);
  run('UPDATE connections SET status_json = ? WHERE id = ?', J(next), id);
}

/**
 * Up to 0.9.2 an address could be saved with a user name and password in it. No call to it ever worked
 * (fetch refuses such an address), but the password sat in the database unsealed and fetch's error
 * repeated it into the connection's test result, the job's error and the chat. Run once at start:
 * the address keeps everything but the user name and password, and those error texts lose them too.
 */
export function scrubStoredUserinfo() {
  if (getSetting('scrubbed_userinfo', false)) return;
  const hit = (t: unknown): t is string => typeof t === 'string' && /:\/\/[^\s/?#@"'<>]+@/.test(t);
  for (const r of all<any>("SELECT id, base_url, status_json FROM connections WHERE base_url LIKE '%@%' OR status_json LIKE '%@%'")) {
    if (hit(r.base_url) || hit(r.status_json)) run('UPDATE connections SET base_url = ?, status_json = ? WHERE id = ?', r.base_url ? scrubUserinfo(r.base_url) : r.base_url, r.status_json ? scrubUserinfo(r.status_json) : r.status_json, r.id);
  }
  // fetch's own words for it; nothing else Sullam writes contains them.
  const like = '%includes credentials%';
  for (const [table, key, col] of [['messages', 'id', 'content'], ['jobs', 'id', 'error'], ['job_steps', 'id', 'detail']] as const) {
    for (const r of all<any>(`SELECT ${key} AS k, ${col} AS v FROM ${table} WHERE ${col} LIKE ?`, like)) if (hit(r.v)) run(`UPDATE ${table} SET ${col} = ? WHERE ${key} = ?`, scrubUserinfo(r.v), r.k);
  }
  setSetting('scrubbed_userinfo', true);
}

export function deleteConnection(id: string) {
  const wasDefault = !!get("SELECT 1 FROM aliases WHERE connection_id = ? AND is_default = 1 AND owner IS NULL AND purpose = 'agent' LIMIT 1", id);
  for (const a of all<any>('SELECT id FROM aliases WHERE connection_id = ?', id)) deleteAlias(a.id);
  run('DELETE FROM connections WHERE id = ?', id);
  // Removing the default model (one connected from an environment key is made the default) hands "Auto" back to the
  // built-in offline model (service.ts DEFAULT_ALIAS), so the composer always has a default to offer.
  if (wasDefault && !get("SELECT 1 FROM aliases WHERE purpose = 'agent' AND is_default = 1 AND owner IS NULL LIMIT 1"))
    run("UPDATE aliases SET is_default = 1 WHERE id = 'al_auto' AND owner IS NULL");
}

function toAlias(r: any): Alias {
  return {
    id: r.id,
    name: r.name,
    purpose: r.purpose,
    connectionId: r.connection_id,
    model: r.model,
    maxClass: r.max_class,
    isDefault: !!r.is_default,
    fallbackAliasId: r.fallback_alias_id,
    owner: r.owner ?? null,
  };
}
/** Organisation aliases only: these are what automatic routing may choose from. */
export function listAliases(): Alias[] {
  return all('SELECT * FROM aliases WHERE owner IS NULL ORDER BY sort, created_at').map(toAlias);
}
export function listPersonalAliases(userId: string): Alias[] {
  return all('SELECT * FROM aliases WHERE owner = ? ORDER BY created_at, rowid', userId).map(toAlias);
}
export function getAlias(id: string): Alias | undefined {
  const r = get('SELECT * FROM aliases WHERE id = ?', id);
  return r ? toAlias(r) : undefined;
}
export function saveAlias(a: Partial<Alias> & { name: string; purpose: Alias['purpose']; connectionId: string; model: string }) {
  const id = a.id || uid('al_');
  const exists = get<any>('SELECT id, owner FROM aliases WHERE id = ?', id);
  const owner = exists ? exists.owner : (a.owner ?? null);
  const isDefault = !owner && !!a.isDefault; // a personal alias is never the organisation default
  let maxClass = a.maxClass || 'internal';
  if (owner && classRank(maxClass) > classRank(PERSONAL_CEILING)) maxClass = PERSONAL_CEILING;
  if (isDefault) run('UPDATE aliases SET is_default = 0 WHERE purpose = ? AND owner IS NULL', a.purpose);
  if (exists)
    run(
      'UPDATE aliases SET name=?, purpose=?, connection_id=?, model=?, max_class=?, is_default=?, fallback_alias_id=? WHERE id=?',
      a.name,
      a.purpose,
      a.connectionId,
      a.model,
      maxClass,
      isDefault ? 1 : 0,
      a.fallbackAliasId ?? null,
      id,
    );
  else
    run(
      'INSERT INTO aliases (id, name, purpose, connection_id, model, max_class, is_default, fallback_alias_id, owner, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
      id,
      a.name,
      a.purpose,
      a.connectionId,
      a.model,
      maxClass,
      isDefault ? 1 : 0,
      a.fallbackAliasId ?? null,
      owner,
      now(),
    );
  return getAlias(id)!;
}
export function deleteAlias(id: string) {
  run('UPDATE aliases SET fallback_alias_id = NULL WHERE fallback_alias_id = ?', id);
  run('DELETE FROM aliases WHERE id = ?', id);
}

/** The class an alias can actually receive: the stricter of alias, connection and residency ceiling. */
export function effectiveClass(alias: Alias, conn: Connection): DataClass {
  const ceiling = RESIDENCY_CEILING[conn.residency] || 'internal';
  const ranks = [classRank(alias.maxClass), classRank(conn.maxClass), classRank(ceiling)];
  if (alias.owner || conn.owner) ranks.push(classRank(PERSONAL_CEILING));
  return (['public', 'internal', 'confidential', 'secret'] as DataClass[])[Math.min(...ranks)];
}
