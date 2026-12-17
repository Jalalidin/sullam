// What Sullam knows about a model: how much it can hold (its context window), how much it can write in
// one reply, whether it sees images, calls tools and reasons, and its list price. Used to size work to
// the model (docs/CORE_ROADMAP.md, stage 2E), to choose the smaller model of an account, and to show the
// cost of what was asked on Settings → Usage.
//
// Where a fact comes from, first match wins:
//   admin      set by an administrator in Settings → Models, for any model (a private or local one too)
//   learned    a lower ceiling learned when a provider said a request was too long (only ever lowers)
//   provider   what the provider's own model list said (a vLLM server's max_model_len, Anthropic's list)
//   catalogue  the bundled snapshot of models.dev (model-facts.json, made by `npm run models:facts`)
//   family     a newer model of a family the snapshot knows: its size and abilities, never its price
//   default    a cautious guess, marked unknown
import fs from 'node:fs';
import path from 'node:path';
import { all, get, registerMigration, run } from '../db.ts';
import type { Connection, ModelInfo, ProviderKind, RouteDecision } from './types.ts';
import { keepsThinking } from './anthropic.ts';
import { claudeThinking } from './effort.ts';

registerMigration(
  '142_model_facts',
  `CREATE TABLE model_facts (connection_id TEXT NOT NULL, model TEXT NOT NULL, source TEXT NOT NULL, facts_json TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY (connection_id, model, source));`,
);

export interface Price {
  /** US dollars per million tokens. */
  in: number;
  out: number;
  cacheRead?: number;
  cacheWrite?: number;
}

export type Billing = 'metered' | 'plan' | 'none';
export type FactSource = 'admin' | 'learned' | 'provider' | 'catalogue' | 'family' | 'default';

export interface ModelFacts {
  contextWindow: number; // tokens the model can hold, what it is sent and what it writes together
  maxOutput: number; // tokens it can write in one reply
  vision: boolean;
  tools: boolean;
  reasoning: boolean;
  price: Price | null; // null: not known, or not charged per request (see billing)
  /** How requests are paid for: per token, through a person's plan, or not at all (a model on this computer). */
  billing: Billing;
  /** The vendor binds the model's thinking to the conversation before it, so earlier turns must be resent unchanged. */
  appendOnly: boolean;
  known: boolean; // false: the size is a cautious default, and the price is not known
  source: FactSource;
}

/** What an administrator can set (and what a provider's list or an error can teach). */
export interface FactsPatch {
  contextWindow?: number;
  maxOutput?: number;
  vision?: boolean;
  price?: Price | null;
  /** The admin was told once that this server kept less than the estimate. Not a size. */
  told?: boolean;
  /** The largest window the server reported (Ollama's context_length), beside the size it keeps. */
  maxContext?: number;
}

// ---- the bundled snapshot -----------------------------------------------------------------------------

type Row = (number | null)[]; // [context, output, flags, in, out, cacheRead, cacheWrite]; flags 1 vision, 2 tools, 4 reasoning
interface Snapshot {
  fetched: string;
  groups: Record<string, Record<string, Row>>;
}
let snap: Snapshot | null = null;
const canonIndex = new Map<string, Map<string, Row>>();
function snapshot(): Snapshot {
  if (snap) return snap;
  try {
    snap = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, 'model-facts.json'), 'utf8')) as Snapshot;
  } catch {
    snap = { fetched: '', groups: {} };
  }
  for (const [g, rows] of Object.entries(snap.groups)) {
    const idx = new Map<string, Row>();
    for (const [id, row] of Object.entries(rows)) if (!idx.has(canon(id))) idx.set(canon(id), row);
    canonIndex.set(g, idx);
  }
  return snap;
}
/** The date the bundled snapshot was made, for the Models page. */
export const snapshotDate = () => snapshot().fetched;

/**
 * One name for one model, however a vendor spells it: "global.anthropic.claude-sonnet-5-5",
 * "anthropic/claude-sonnet-5-5", "claude-sonnet-4-5@20250929", "models/gemini-3.8-flash",
 * "anthropic.claude-haiku-4-5-20251001-v1:0" and "qwen3:8b" become the plain id.
 */
export function canon(model: string): string {
  let m = model.trim().toLowerCase();
  m = m.replace(/^(models\/|publishers\/[\w-]+\/models\/)/, '');
  m = m.replace(/^(global|us|eu|apac|jp|au|ca|us-gov)\./, '');
  m = m.replace(/^(anthropic|openai|meta|mistral|amazon|cohere|deepseek|qwen|google|xai|moonshotai|writer)[./]/, '');
  m = m.replace(/@[\w.-]+$/, '');
  m = m.replace(/(-v?\d+)?:\d+$/, '').replace(/-v\d+$/, '');
  m = m.replace(/:latest$/, '');
  return m;
}

// Which of the snapshot's vendors to look in first, for each kind of connection.
const GROUPS: Partial<Record<ProviderKind, string[]>> = {
  anthropic: ['anthropic'],
  'anthropic-compatible': ['anthropic', 'openrouter'],
  openai: ['openai'],
  'azure-openai': ['azure', 'openai'],
  'chatgpt-plan': ['openai'],
  gemini: ['google'],
  vertex: ['google-vertex', 'google-vertex-anthropic', 'google'],
  xai: ['xai'],
  bedrock: ['amazon-bedrock', 'anthropic', 'openai'],
  'openai-compatible': ['openrouter', 'mistral', 'groq', 'deepseek', 'cerebras', 'ollama-cloud'],
};
// A plan reached through its tool on this computer: the tool says whose models they are.
const PLAN_GROUPS: [RegExp, string][] = [
  [/claude|opus|sonnet|haiku|fable/i, 'anthropic'],
  [/gpt|codex|^o\d/i, 'openai'],
  [/grok/i, 'xai'],
  [/gemini/i, 'google'],
];

function groupsFor(kind: ProviderKind, model: string): string[] {
  const own = kind === 'cli-plan' ? PLAN_GROUPS.filter(([re]) => re.test(model)).map(([, g]) => g) : GROUPS[kind] || [];
  return [...new Set([...own, ...Object.keys(snapshot().groups)])];
}

function fromRow(row: Row, source: FactSource): Omit<ModelFacts, 'billing' | 'appendOnly'> {
  const [context, output, flags, pin, pout, cr, cw] = row;
  const f = flags || 0;
  return {
    contextWindow: context || DEFAULT.contextWindow,
    maxOutput: output || Math.min(DEFAULT.maxOutput, context || DEFAULT.maxOutput),
    vision: !!(f & 1),
    tools: !!(f & 2),
    reasoning: !!(f & 4),
    price: source !== 'family' && pin != null && pout != null ? { in: pin, out: pout, ...(cr != null ? { cacheRead: cr } : {}), ...(cw != null ? { cacheWrite: cw } : {}) } : null,
    known: source !== 'family',
    source,
  };
}

function lookup(kind: ProviderKind, model: string): ReturnType<typeof fromRow> | null {
  const s = snapshot();
  const raw = model.trim().toLowerCase();
  const c = canon(model);
  for (const g of groupsFor(kind, model)) {
    const row = s.groups[g]?.[raw] || canonIndex.get(g)?.get(c);
    if (row) return fromRow(row, 'catalogue');
  }
  // A variant of a listed model ("grok-4.7-build-fast" beside "grok-4.7"), or a newer model of a known
  // family ("gemini-3.8-pro" when only "gemini-3.1-pro-preview" is listed): the family's size and
  // abilities, newest first, but no price and still marked unknown.
  for (let base = c.replace(/-[a-z]+$/, ''); base.includes('-') && base !== c; base = base.replace(/-[^-]+$/, '')) {
    for (const g of groupsFor(kind, model).slice(0, 3)) {
      const row = canonIndex.get(g)?.get(base);
      if (row) return fromRow(row, 'family');
    }
    if (!/-[a-z]+$/.test(base)) break;
  }
  const stem = c.replace(/-?\d+([.-]\d+)*(-preview|-latest|-exp)?(?=(-|$))/g, '#').replace(/#+/g, '#');
  if (!stem.replace(/#/g, '')) return null;
  for (const g of groupsFor(kind, model).slice(0, 3)) {
    const rows = Object.entries(s.groups[g] || {}).filter(([id]) => canon(id).replace(/-?\d+([.-]\d+)*(-preview|-latest|-exp)?(?=(-|$))/g, '#').replace(/#+/g, '#') === stem);
    if (rows.length) return fromRow(rows.sort(([a], [b]) => b.localeCompare(a, 'en', { numeric: true }))[0][1], 'family');
  }
  return null;
}

// ---- what was learned or set here -------------------------------------------------------------------

const DEFAULT = { contextWindow: 16_000, maxOutput: 4_000 };
const cache = new Map<string, ModelFacts>();

function stored(connectionId: string, model: string): Partial<Record<'admin' | 'learned' | 'provider', FactsPatch>> {
  const rows = all<{ source: 'admin' | 'learned' | 'provider'; facts_json: string }>('SELECT source, facts_json FROM model_facts WHERE connection_id = ? AND model = ?', connectionId, model);
  return Object.fromEntries(rows.map((r) => [r.source, JSON.parse(r.facts_json)]));
}

function billingOf(conn: Pick<Connection, 'kind' | 'residency'>): Billing {
  if (conn.kind === 'cli-plan' || conn.kind === 'chatgpt-plan') return 'plan';
  if (conn.kind === 'demo' || conn.residency === 'on-box') return 'none';
  return 'metered';
}

/** Everything known about one model on one connection. Cheap: resolved once and kept until a fact changes. */
export function factsFor(conn: Pick<Connection, 'id' | 'kind' | 'residency'> & { extra?: Connection['extra'] }, model: string): ModelFacts {
  const key = `${conn.id}|${model}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const own = stored(conn.id, model);
  const base = conn.kind === 'demo' ? { contextWindow: 200_000, maxOutput: 8_000, vision: false, tools: true, reasoning: false, price: null, known: true, source: 'catalogue' as const } : lookup(conn.kind, model);
  let f: ModelFacts = {
    ...(base || { ...DEFAULT, vision: false, tools: true, reasoning: false, price: null, known: false, source: 'default' as const }),
    billing: billingOf(conn),
    appendOnly: false,
  };
  // The provider's own list is right for this account (a smaller window, a local server's setting); it
  // wins where the catalogue does not know the model or says more.
  const listed = own.provider?.contextWindow;
  if (listed && (f.source !== 'catalogue' || listed < f.contextWindow)) f = { ...f, contextWindow: listed, known: true, source: f.source === 'catalogue' ? 'catalogue' : 'provider' };
  if (own.learned?.contextWindow && own.learned.contextWindow < f.contextWindow) f = { ...f, contextWindow: own.learned.contextWindow, source: 'learned' };
  if (own.admin) {
    const a = own.admin;
    f = {
      ...f,
      ...(a.contextWindow ? { contextWindow: a.contextWindow } : {}),
      ...(a.maxOutput ? { maxOutput: a.maxOutput } : {}),
      ...(a.vision != null ? { vision: a.vision } : {}),
      ...(a.price !== undefined ? { price: a.price } : {}),
      known: true,
      source: 'admin',
    };
  }
  if (f.billing !== 'metered') f = { ...f, price: null };
  f.maxOutput = Math.min(f.maxOutput, f.contextWindow);
  // Claude's thinking is sent back within a job (stage 2D) and is bound to the conversation it was written
  // in: such a conversation must only grow (no shortening of earlier results, the same tools every turn).
  // Not for a Claude model that does not think here (Opus 4.5 and older: Sullam asks for no thinking).
  f.appendOnly = f.reasoning && keepsThinking(conn, model) && claudeThinking(model) !== 'off';
  cache.set(key, f);
  return f;
}

export const contextWindow = (d: Pick<RouteDecision, 'connection' | 'model'>) => factsFor(d.connection, d.model).contextWindow;

/**
 * What one request cost, in millionths of a US dollar, at the price known when it was made. Input counts
 * the whole prompt; the part read from the cache and the part written to it are priced at their own rates.
 * Null when the price is not known or the request is not charged per token.
 */
export function costMicro(f: Pick<ModelFacts, 'price' | 'billing'>, u: { in: number; out: number; cached?: number; cacheWrite?: number }): number | null {
  if (f.billing !== 'metered' || !f.price) return null;
  const p = f.price;
  const cached = Math.max(0, u.cached || 0);
  const write = Math.max(0, u.cacheWrite || 0);
  const plain = Math.max(0, u.in - cached - write);
  // A token at $1 per million is one millionth of a dollar: tokens × price per million = micro-dollars.
  return Math.round(plain * p.in + cached * (p.cacheRead ?? p.in) + write * (p.cacheWrite ?? p.in) + Math.max(0, u.out) * p.out);
}

function save(connectionId: string, model: string, source: 'admin' | 'learned' | 'provider', facts: FactsPatch) {
  run(
    'INSERT INTO model_facts (connection_id, model, source, facts_json, updated_at) VALUES (?,?,?,?,?) ON CONFLICT(connection_id, model, source) DO UPDATE SET facts_json = excluded.facts_json, updated_at = excluded.updated_at',
    connectionId,
    model,
    source,
    JSON.stringify(facts),
    new Date().toISOString(),
  );
  for (const k of cache.keys()) if (k.startsWith(`${connectionId}|`)) cache.delete(k);
}

function learnedRow(connectionId: string, model: string): FactsPatch {
  const r = get<{ facts_json: string }>("SELECT facts_json FROM model_facts WHERE connection_id = ? AND model = ? AND source = 'learned'", connectionId, model);
  if (!r) return {};
  try {
    const j = JSON.parse(r.facts_json);
    return j && typeof j === 'object' ? j : {};
  } catch {
    return {};
  }
}

/** A learned ceiling keeps what was already learned (that the admin was told). A later save must not wipe it. */
function saveLearned(connectionId: string, model: string, patch: FactsPatch) {
  save(connectionId, model, 'learned', { ...learnedRow(connectionId, model), ...patch });
}

/** A provider said a request was too long: what was sent is more than the model holds. Only ever lowers. */
export function noteOverflow(conn: Pick<Connection, 'id' | 'kind' | 'residency'>, model: string, sentTokens: number) {
  const now = factsFor(conn, model).contextWindow;
  const ceiling = Math.floor(sentTokens * 0.9);
  if (ceiling >= 1000 && ceiling < now) saveLearned(conn.id, model, { contextWindow: ceiling });
}

/**
 * The server counted far fewer tokens than the estimate, so later requests use that size.
 * True only the first time, so the admin is told once.
 */
export function noteSilentCut(conn: Pick<Connection, 'id' | 'kind' | 'residency'>, model: string, kept: number): boolean {
  const prev = learnedRow(conn.id, model);
  const fresh = !prev.told;
  const now = factsFor(conn, model).contextWindow;
  const lower = kept >= 1000 && kept < now;
  if (lower) saveLearned(conn.id, model, { contextWindow: Math.floor(kept), told: true });
  else if (fresh) saveLearned(conn.id, model, { told: true });
  return fresh && lower;
}

/** The sizes a provider's own model list gave ("List models", a connection test). */
export function noteListed(connectionId: string, models: ModelInfo[]) {
  for (const m of models) if (m.contextWindow && m.contextWindow >= 1000) save(connectionId, m.id, 'provider', { contextWindow: m.contextWindow });
}

/** An administrator's facts for a model; null clears them, so the catalogue or the provider decides again. */
export function setAdminFacts(connectionId: string, model: string, facts: FactsPatch | null) {
  if (facts) save(connectionId, model, 'admin', facts);
  else {
    run("DELETE FROM model_facts WHERE connection_id = ? AND model = ? AND source = 'admin'", connectionId, model);
    for (const k of cache.keys()) if (k.startsWith(`${connectionId}|`)) cache.delete(k);
  }
}

export const adminFacts = (connectionId: string, model: string): FactsPatch | null => {
  const r = get<{ facts_json: string }>("SELECT facts_json FROM model_facts WHERE connection_id = ? AND model = ? AND source = 'admin'", connectionId, model);
  return r ? JSON.parse(r.facts_json) : null;
};

/** For the checks: forget what was resolved, so changed rows are read again. */
export const resetFactsCache = () => cache.clear();
