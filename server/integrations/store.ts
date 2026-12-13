// Integrations storage: outside MCP servers the admin registered, the MCP/A2A exposure policy and
// API-token lookup for the root-mounted endpoints (/mcp, /a2a), which do not run loadUser.
import crypto from 'node:crypto';
import { registerMigration, all, get, run, now, uid, J, P } from '../db.ts';
import { openHeaders, sealHeaders, sealStoredHeaders } from '../sealed-headers.ts';
import { classRank, DATA_CLASSES, seal, unseal, type DataClass } from '../config.ts';
import { getActiveUser, tokenLive } from '../auth.ts';
import { getKv, setKv } from '../admin/store.ts';
import type { Risk, Rung, User } from '../policy.ts';

registerMigration(
  '070_integrations',
  `
CREATE TABLE mcp_servers (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, url TEXT NOT NULL, token_sealed TEXT, headers_json TEXT,
  enabled INTEGER DEFAULT 0, status_json TEXT, tools_json TEXT, risk_default TEXT DEFAULT 'external',
  created_by TEXT, created_at TEXT, updated_at TEXT
);
`,
);

// Connectors that run on this computer: a command Sullam starts and talks to over its standard input
// and output. Its environment variables may hold keys, so they are sealed like the access token.
registerMigration(
  '210_mcp_local',
  `
ALTER TABLE mcp_servers ADD COLUMN transport TEXT DEFAULT 'http';
ALTER TABLE mcp_servers ADD COLUMN command TEXT;
ALTER TABLE mcp_servers ADD COLUMN args_json TEXT;
ALTER TABLE mcp_servers ADD COLUMN env_sealed TEXT;
`,
);

// The most sensitive class a server may receive (an argument, a document address). Internal unless an
// administrator raises it; work above it is refused before anything is sent (server/agent/toolrun.ts).
registerMigration('318_mcp_server_max_class', `ALTER TABLE mcp_servers ADD COLUMN max_class TEXT DEFAULT 'internal';`);
// Header values carry keys: kept sealed like the token (#131).
registerMigration('seal_headers_mcp_servers', () => sealStoredHeaders('mcp_servers'));
// Each tool as an administrator approved it (#28): a tool the server later changes or adds waits for approval.
registerMigration('320_mcp_tool_pins', `ALTER TABLE mcp_servers ADD COLUMN pins_json TEXT;`);

// ---- exposure policy ---------------------------------------------------------

/** What outside agents may do through /mcp and /a2a. The rung never goes above Draft. */
export interface ExposurePolicy {
  enabled: boolean;
  rung: Extract<Rung, 'watch' | 'suggest' | 'draft'>;
  maxClass: DataClass;
  a2a: boolean;
}

const POLICY_DEFAULT: ExposurePolicy = { enabled: true, rung: 'suggest', maxClass: 'internal', a2a: true };
export const POLICY_RUNGS: ExposurePolicy['rung'][] = ['watch', 'suggest', 'draft'];

export function getPolicy(): ExposurePolicy {
  const p = { ...POLICY_DEFAULT, ...getKv<Partial<ExposurePolicy>>('mcp_policy', {}) };
  if (!POLICY_RUNGS.includes(p.rung)) p.rung = 'suggest';
  if (classRank(p.maxClass) > classRank('confidential')) p.maxClass = 'confidential';
  return p;
}

export function setPolicy(p: Partial<ExposurePolicy>) {
  const next = { ...getPolicy(), ...p };
  setKv('mcp_policy', next);
  return getPolicy();
}

// ---- API tokens ----------------------------------------------------------------

export interface TokenAuth {
  user: User;
  token: { id: string; name: string; scopes: string[] };
}

const hash = (t: string) => crypto.createHash('sha256').update(t).digest('hex');

/** Resolves "Authorization: Bearer sk_sullam_…" to its person. Scope must match (or be '*'). */
export function tokenAuth(header: string | undefined | null, scope: string | string[]): TokenAuth | null {
  const m = /^Bearer\s+(\S+)$/i.exec(header || '');
  if (!m) return null;
  const row = get<any>('SELECT * FROM api_tokens WHERE token_hash = ?', hash(m[1]));
  if (!row || !tokenLive(row)) return null;
  const scopes = P<string[]>(row.scopes_json, []);
  const want = Array.isArray(scope) ? scope : [scope];
  if (!scopes.includes('*') && !want.some((s) => scopes.includes(s))) return null;
  // A removed or switched-off person's token lets nothing in (#414), even one kept for the record.
  const user = getActiveUser(row.user_id);
  if (!user) return null;
  run('UPDATE api_tokens SET last_used = ? WHERE id = ?', now(), row.id);
  return { user, token: { id: row.id, name: row.name, scopes } };
}

export function listTokens() {
  return all<any>('SELECT t.*, u.name AS user_name, u.name_ar AS user_name_ar FROM api_tokens t LEFT JOIN users u ON u.id = t.user_id ORDER BY t.created_at DESC').map((t) => ({
    id: t.id,
    name: t.name,
    userId: t.user_id,
    userName: t.user_name,
    userName_ar: t.user_name_ar,
    scopes: P<string[]>(t.scopes_json, []),
    createdAt: t.created_at,
    lastUsed: t.last_used,
  }));
}

export const getTokenRow = (id: string) => get<any>('SELECT * FROM api_tokens WHERE id = ?', id);
export const deleteToken = (id: string) => run('DELETE FROM api_tokens WHERE id = ?', id);

// ---- outside MCP servers -------------------------------------------------------

export interface RemoteTool {
  name: string;
  title?: string;
  description?: string;
  inputSchema?: any;
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean; openWorldHint?: boolean; title?: string };
}

/** What of a tool reaches the model or decides how it is treated: kept as it was approved (#28). */
export interface PinnedTool {
  title?: string;
  description?: string;
  inputSchema?: any;
  annotations?: RemoteTool['annotations'];
}

/** A server's tools as an administrator approved them (server/integrations/toolPins.ts). */
export interface ToolPins {
  /** By the server's own tool name: a hash of the approved definition, and the definition, to show what changed. */
  tools: Record<string, { hash: string; def: PinnedTool }>;
  /** Tools an administrator declined, by the hash of the definition declined: asked again only once it changes. */
  declined?: Record<string, string>;
  /** The held tools the Ledger has a line for already ("name:hash"), so it is written once. */
  noted?: string[];
}

export interface McpServerStatus {
  ok: boolean;
  at: string;
  message: string;
  protocolVersion?: string;
  serverName?: string;
  latencyMs?: number;
  /** It offers documents to read (MCP resources): Sullam adds two reading tools for them. */
  resources?: boolean;
  /** It asked to be signed in to (OAuth); an admin signs in from Settings. */
  signIn?: 'needed';
  /** Its tools that were not added because another tool already has the name Sullam would give them. */
  refused?: string[];
}

export type McpTransport = 'http' | 'stdio';

export interface McpServer {
  id: string;
  name: string;
  /** 'stdio': a command on this computer (command and args); 'http': an address (url). */
  transport: McpTransport;
  url: string;
  command: string;
  args: string[];
  envNames: string[];
  headers: Record<string, string>;
  enabled: boolean; // connected: its tools are in the registry
  status: McpServerStatus | null;
  tools: RemoteTool[];
  /** Its tools as an administrator approved them; null until it is first connected (#28). */
  pins: ToolPins | null;
  riskDefault: Risk;
  /** The most sensitive class this server may receive; work above it is refused before anything is sent. */
  maxClass: DataClass;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
  hasToken: boolean;
}

function toServer(r: any): McpServer {
  return {
    id: r.id,
    name: r.name,
    transport: r.transport === 'stdio' ? 'stdio' : 'http',
    url: r.url || '',
    command: r.command || '',
    args: P<string[]>(r.args_json, []) || [],
    envNames: Object.keys(sealedEnv(r.env_sealed)),
    headers: openHeaders(r.headers_json, {}),
    enabled: !!r.enabled,
    status: P(r.status_json, null),
    tools: P(r.tools_json, []) || [],
    pins: P(r.pins_json, null),
    riskDefault: (r.risk_default || 'external') as Risk,
    maxClass: DATA_CLASSES.includes(r.max_class) ? r.max_class : 'internal',
    createdBy: r.created_by,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    hasToken: !!r.token_sealed,
  };
}

export const listServers = () => all<any>('SELECT * FROM mcp_servers ORDER BY created_at').map(toServer);
export function getServer(id: string) {
  const r = get<any>('SELECT * FROM mcp_servers WHERE id = ?', id);
  return r ? toServer(r) : undefined;
}

export function serverToken(id: string): string | null {
  const r = get<any>('SELECT token_sealed FROM mcp_servers WHERE id = ?', id);
  try {
    return r?.token_sealed ? unseal(r.token_sealed) : null;
  } catch {
    return null;
  }
}

function sealedEnv(v: string | null | undefined): Record<string, string> {
  if (!v) return {};
  try {
    const o = JSON.parse(unseal(v) || '{}');
    return o && typeof o === 'object' && !Array.isArray(o) ? o : {};
  } catch {
    return {};
  }
}

/** The connector's own environment variables, unsealed only to start it. */
export const serverEnv = (id: string) => sealedEnv(get<any>('SELECT env_sealed FROM mcp_servers WHERE id = ?', id)?.env_sealed);

export function tokenHintFor(id: string) {
  const t = serverToken(id);
  return t ? (t.length <= 10 ? '••••' : `${t.slice(0, 3)}…${t.slice(-3)}`) : '';
}

/**
 * token and env: a new value seals it, null clears it, undefined keeps the stored one.
 * A local connector (transport 'stdio') has a command and args instead of a url.
 */
export function saveServer(s: {
  id?: string;
  name: string;
  url: string;
  transport?: McpTransport;
  command?: string;
  args?: string[];
  env?: Record<string, string> | null;
  headers?: Record<string, string>;
  riskDefault?: Risk;
  maxClass?: DataClass;
  token?: string | null;
  createdBy?: string;
}) {
  const prev = s.id ? get<any>('SELECT * FROM mcp_servers WHERE id = ?', s.id) : undefined;
  const id = prev?.id || s.id || uid('mcp_');
  const sealed = s.token === undefined ? (prev?.token_sealed ?? null) : s.token ? seal(s.token) : null;
  const envSealed = s.env === undefined ? (prev?.env_sealed ?? null) : s.env && Object.keys(s.env).length ? seal(JSON.stringify(s.env)) : null;
  const transport = s.transport || prev?.transport || 'http';
  const command = transport === 'stdio' ? (s.command ?? prev?.command ?? '') : null;
  const args = transport === 'stdio' ? J(s.args ?? P(prev?.args_json, [])) : null;
  const t = now();
  if (prev) {
    run(
      'UPDATE mcp_servers SET name=?, url=?, transport=?, command=?, args_json=?, env_sealed=?, headers_json=?, risk_default=?, max_class=?, token_sealed=?, updated_at=? WHERE id=?',
      s.name,
      s.url,
      transport,
      command,
      args,
      envSealed,
      sealHeaders(s.headers ?? openHeaders(prev.headers_json, {})),
      s.riskDefault || prev.risk_default,
      s.maxClass || prev.max_class || 'internal',
      sealed,
      t,
      id,
    );
  } else {
    run(
      'INSERT INTO mcp_servers (id, name, url, transport, command, args_json, env_sealed, token_sealed, headers_json, enabled, status_json, tools_json, risk_default, max_class, created_by, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,0,NULL,?,?,?,?,?,?)',
      id,
      s.name,
      s.url,
      transport,
      command,
      args,
      envSealed,
      sealed,
      sealHeaders(s.headers || {}),
      J([]),
      s.riskDefault || (transport === 'stdio' ? 'write' : 'external'),
      s.maxClass || 'internal',
      s.createdBy || null,
      t,
      t,
    );
  }
  return getServer(id)!;
}

export function setServerState(id: string, patch: { enabled?: boolean; status?: McpServerStatus | null; tools?: RemoteTool[] }) {
  const cur = getServer(id);
  if (!cur) return;
  run(
    'UPDATE mcp_servers SET enabled=?, status_json=?, tools_json=?, updated_at=? WHERE id=?',
    (patch.enabled ?? cur.enabled) ? 1 : 0,
    J(patch.status === undefined ? cur.status : patch.status),
    J(patch.tools ?? cur.tools),
    now(),
    id,
  );
}

export const serverPins = (id: string): ToolPins | null => P(get<any>('SELECT pins_json FROM mcp_servers WHERE id = ?', id)?.pins_json, null);
export const setServerPins = (id: string, pins: ToolPins | null) => run('UPDATE mcp_servers SET pins_json = ? WHERE id = ?', pins ? J(pins) : null, id);

export const deleteServer = (id: string) => run('DELETE FROM mcp_servers WHERE id = ?', id);
