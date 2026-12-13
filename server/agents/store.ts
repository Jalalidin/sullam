// Outside agents: other agents Sullam's agent can hand a sub-task to. Four kinds:
//   acp           a program on this server that speaks the Agent Client Protocol (Claude Code, Codex,
//                 Gemini CLI, Goose, OpenCode…). Declared by IT in sullam.config.yaml; admins only pick one.
//   a2a           another organisation's (or another Sullam's) A2A agent, by its URL.
//   http          a workflow webhook (n8n, Dify, Flowise, an in-house service) with a body template.
//   openai-agent  an agent gateway with an OpenAI-style chat endpoint (OpenClaw, Hermes Agent, LiteLLM…).
// Every call goes through policy like any other tool; tokens are sealed and never sent to the browser.
import { registerMigration, all, get, run, now, uid, J, P } from '../db.ts';
import { seal, unseal, type DataClass } from '../config.ts';
import type { Risk } from '../policy.ts';
import { openHeaders, sealHeaders, sealStoredHeaders } from '../sealed-headers.ts';

registerMigration(
  '110_outside_agents',
  `
CREATE TABLE outside_agents (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL, url TEXT, token_sealed TEXT, headers_json TEXT,
  config_json TEXT, enabled INTEGER DEFAULT 0, residency TEXT DEFAULT 'cloud', max_class TEXT DEFAULT 'internal',
  desks_json TEXT, roles_json TEXT, risk TEXT, ask_first INTEGER DEFAULT 0, timeout_s INTEGER DEFAULT 120,
  description TEXT, status_json TEXT, card_json TEXT, created_by TEXT, created_at TEXT, updated_at TEXT
);
`,
);
// Header values carry keys: kept sealed like the token (#131).
registerMigration('seal_headers_outside_agents', () => sealStoredHeaders('outside_agents'));

export type AgentKind = 'acp' | 'a2a' | 'http' | 'openai-agent';
export const AGENT_KINDS: AgentKind[] = ['acp', 'a2a', 'http', 'openai-agent'];
export type Residency = 'on-premises' | 'cloud';

export interface AgentConfig {
  localId?: string; // acp: which declared local agent
  bodyTemplate?: string; // http: JSON with {{task}}, {{context}}, {{user}}, {{job}}
  responsePath?: string; // http: where the answer is, e.g. "answer" or "data.outputs.text"
  method?: 'POST' | 'PUT';
  model?: string; // openai-agent: the model name the gateway expects
  shareLibrary?: boolean; // acp: let the agent search Sullam's library (as the person) while it works
  skillId?: string; // a2a: which skill to ask for
  preset?: string;
  allowDownload?: string; // acp: the exact "package@version" an admin agreed Sullam may download through npx
}

export interface AgentStatus {
  ok: boolean;
  at: string;
  message: string;
  latencyMs?: number;
  version?: string;
}

export interface OutsideAgent {
  id: string;
  name: string;
  kind: AgentKind;
  url: string;
  headers: Record<string, string>;
  config: AgentConfig;
  enabled: boolean;
  residency: Residency;
  maxClass: DataClass;
  desks: string[]; // empty: every desk and plain chat
  roles: string[]; // empty: everyone who can use the agent
  risk: Risk;
  askFirst: boolean;
  timeoutS: number;
  description: string;
  status: AgentStatus | null;
  card: any;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
  hasToken: boolean;
}

function toAgent(r: any): OutsideAgent {
  return {
    id: r.id,
    name: r.name,
    kind: r.kind,
    url: r.url || '',
    headers: openHeaders(r.headers_json, {}),
    config: P(r.config_json, {}) || {},
    enabled: !!r.enabled,
    residency: r.residency === 'on-premises' ? 'on-premises' : 'cloud',
    maxClass: (r.max_class || 'internal') as DataClass,
    desks: P(r.desks_json, []) || [],
    roles: P(r.roles_json, []) || [],
    risk: (r.risk || 'external') as Risk,
    askFirst: !!r.ask_first,
    timeoutS: Number(r.timeout_s) || 120,
    description: r.description || '',
    status: P(r.status_json, null),
    card: P(r.card_json, null),
    createdBy: r.created_by,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    hasToken: !!r.token_sealed,
  };
}

export const listAgents = () => all<any>('SELECT * FROM outside_agents ORDER BY created_at').map(toAgent);
export function getAgent(id: string) {
  const r = get<any>('SELECT * FROM outside_agents WHERE id = ?', id);
  return r ? toAgent(r) : undefined;
}

export function agentToken(id: string): string | null {
  const r = get<any>('SELECT token_sealed FROM outside_agents WHERE id = ?', id);
  try {
    return r?.token_sealed ? unseal(r.token_sealed) : null;
  } catch {
    return null;
  }
}

export function agentTokenHint(id: string) {
  const t = agentToken(id);
  return t ? (t.length <= 10 ? '••••' : `${t.slice(0, 3)}…${t.slice(-3)}`) : '';
}

export type AgentInput = Omit<OutsideAgent, 'id' | 'status' | 'card' | 'createdAt' | 'updatedAt' | 'hasToken' | 'createdBy' | 'enabled'> & {
  id?: string;
  enabled?: boolean;
  token?: string | null; // a new value seals it, null clears it, undefined keeps the stored one
  createdBy?: string;
};

export function saveAgent(a: AgentInput) {
  const prev = a.id ? get<any>('SELECT * FROM outside_agents WHERE id = ?', a.id) : undefined;
  const id = prev?.id || a.id || uid('agt_');
  const sealed = a.token === undefined ? (prev?.token_sealed ?? null) : a.token ? seal(a.token) : null;
  const t = now();
  const cols = [a.name, a.kind, a.url, sealed, sealHeaders(a.headers), J(a.config), a.residency, a.maxClass, J(a.desks), J(a.roles), a.risk, a.askFirst ? 1 : 0, a.timeoutS, a.description];
  if (prev) {
    run(
      'UPDATE outside_agents SET name=?, kind=?, url=?, token_sealed=?, headers_json=?, config_json=?, residency=?, max_class=?, desks_json=?, roles_json=?, risk=?, ask_first=?, timeout_s=?, description=?, enabled=?, updated_at=? WHERE id=?',
      ...cols,
      (a.enabled ?? !!prev.enabled) ? 1 : 0,
      t,
      id,
    );
  } else {
    run(
      'INSERT INTO outside_agents (name, kind, url, token_sealed, headers_json, config_json, residency, max_class, desks_json, roles_json, risk, ask_first, timeout_s, description, enabled, id, created_by, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
      ...cols,
      a.enabled ? 1 : 0,
      id,
      a.createdBy || null,
      t,
      t,
    );
  }
  return getAgent(id)!;
}

export function setAgentState(id: string, patch: { enabled?: boolean; status?: AgentStatus | null; card?: any }) {
  const cur = getAgent(id);
  if (!cur) return;
  run(
    'UPDATE outside_agents SET enabled=?, status_json=?, card_json=?, updated_at=? WHERE id=?',
    (patch.enabled ?? cur.enabled) ? 1 : 0,
    J(patch.status === undefined ? cur.status : patch.status),
    J(patch.card === undefined ? cur.card : patch.card),
    now(),
    id,
  );
}

export const deleteAgent = (id: string) => run('DELETE FROM outside_agents WHERE id = ?', id);
