// Outside systems from the pack's connectors/ folder: a ledger, a payment gateway, a portal. Each
// operation can be simulated (the default, for demos and testing before the real system is ready)
// or live. Live calls go through the egress check and read their secret from the environment.
// See docs/PACK_FORMAT.md ("Connected systems").
import type { Bi } from '../modules/manifest.ts';
import { DATA_CLASSES, type DataClass } from '../config.ts';

export const CONNECTOR_KINDS = ['rest', 'soap', 'file', 'portal', 'other'] as const;
export const OP_RISKS = ['read', 'write', 'external'] as const;
export const RISK_FROM = ['method', 'words', 'file', 'admin'] as const;
export type RiskFrom = (typeof RISK_FROM)[number];
export const AUTH_TYPES = ['none', 'bearer', 'basic', 'header'] as const;
export type OpRisk = (typeof OP_RISKS)[number];
export const CASE_OPS = ['eq', 'neq', 'empty', 'not_empty', 'gt', 'lt', 'in', 'not_in', 'contains', 'starts_with'] as const;
export const INBOUND_ACTIONS = ['create', 'update', 'upsert'] as const;

/** A simulated answer that depends on the record or the input: the first case that matches answers. */
export interface SimCase {
  label?: Bi;
  when: { field: string; op: (typeof CASE_OPS)[number]; value?: any }[]; // field: "x" (record), "record.x" or "input.x"
  response?: any;
  fail?: Bi; // the system refuses with this message
  delay_ms?: number;
}

/** A message an outside system sends in (an application submitted, a payment made). */
export interface InboundDef {
  id: string;
  name: Bi;
  description?: Bi;
  target: { module: string; entity: string };
  action: (typeof INBOUND_ACTIONS)[number]; // create a record, update the matching one, or either
  find?: { field: string; value: string }; // update/upsert: the record whose field equals this ({{payload.x}})
  data: Record<string, any>; // fields to write, from {{payload.x}}, {{today}}, {{seq:n}}
  translate?: Translate; // the system's codes for a field's own values ({ esign_status: { SIGNED: signed } })
  sample: any; // what the Test button sends
}
/** Per field, an outside system's value → the list's value; "*" catches any other value (null leaves the field out). */
export type Translate = Record<string, Record<string, any>>;

export interface OperationDef {
  id: string;
  name: Bi;
  description?: Bi;
  risk: OpRisk;
  /**
   * Why it has that risk, for a system connected from its API description: its HTTP method, words in its name
   * that say it changes something, the description itself, or an administrator. riskSuggested: a looser risk a
   * description fetched from a link gave it, which counts once an administrator accepts it.
   */
  riskFrom?: RiskFrom;
  riskSuggested?: OpRisk;
  agent: boolean; // Sullam's agent may call it (risk rules still apply)
  method: string;
  path: string;
  input?: { module: string; entity: string }; // the record the call is about
  request: any; // JSON template ({{record.x}}, {{input.x}}, {{today}})
  body?: string; // raw body template (SOAP envelopes)
  simulate: { delay_ms: number; response: any; fail_when?: { field: string; empty?: boolean; message: Bi }; cases: SimCase[] };
  save: Record<string, any>; // fields set on the record from {{response.x}}
  translate?: Translate; // applied to `save` before it is written
  saveOnError: Record<string, any>; // fields set on the record when the call fails ({{error}})
  params: { id: string; type: ParamType; description: string; required?: boolean; enum?: string[] }[];
  headers?: Record<string, string>; // extra headers for this call ({{uuid}}, {{user.login}})
  prune?: boolean; // leave values nobody gave out of the request (systems connected from an API description)
}
export const PARAM_TYPES = ['string', 'number', 'boolean', 'object', 'array'] as const;
export type ParamType = (typeof PARAM_TYPES)[number];
/** Systems that wrap every answer ({ success, message, data }): the call fails when `ok` is false and answers with `data`. */
export interface Envelope {
  ok?: string;
  data?: string;
  message?: string;
}
export interface ConnectorDef {
  id: string;
  name: Bi;
  description?: Bi;
  kind: (typeof CONNECTOR_KINDS)[number];
  icon: string;
  mode: 'simulate' | 'live';
  /**
   * The most sensitive class a live call may send (max_class in a pack, or what an administrator set):
   * Internal unless raised. Work or a record above it is refused before anything is sent.
   */
  maxClass: DataClass;
  baseUrl?: string;
  /** sealedFor: the address (scheme, host and port) a typed key belongs to; the key is sent nowhere else. */
  auth: { type: (typeof AUTH_TYPES)[number]; secret?: string; sealed?: string; sealedFor?: string; user?: string; header?: string };
  headers?: Record<string, string>; // sent with every call ({{user.login}}, {{user.id}}, {{uuid}})
  envelope?: Envelope;
  source: 'pack' | 'user'; // user: an administrator connected it from its API description
  /** "May only read": every operation that changes stays off, and Sullam gets no tool for it. */
  readOnly?: boolean;
  specUrl?: string;
  addedBy?: string;
  addedAt?: string;
  operations: OperationDef[];
  inbound: InboundDef[];
  inboundSecret?: string; // env var holding the key outside systems send in x-sullam-key
  runAs?: string; // persona whose authority received messages use
}

/** The scheme, host and port of an address ("https://erp.example:8443"); null when it is not an address. */
export function originOf(url?: string | null): string | null {
  try {
    const o = url ? new URL(url).origin : null;
    return o && o !== 'null' ? o : null;
  } catch {
    return null;
  }
}

const bi = (v: any, fb = ''): Bi => (v == null ? { en: fb } : typeof v === 'string' ? { en: v } : { en: String(v.en ?? fb), ...(v.ar ? { ar: String(v.ar) } : {}) });
const target = (s: any) => {
  const p = String(s || '').split('.');
  return p.length > 1 ? { module: p[0], entity: p.slice(1).join('.') } : undefined;
};
const ID = /^[a-z][a-z0-9_]*$/;
const strMap = (o: any): Record<string, string> | undefined => {
  if (!o || typeof o !== 'object' || Array.isArray(o)) return undefined;
  const out = Object.fromEntries(Object.entries<any>(o).filter(([k, v]) => /^[A-Za-z0-9-]+$/.test(k) && v != null).map(([k, v]) => [k, String(v)]));
  return Object.keys(out).length ? out : undefined;
};
const translateOf = (t: any): Translate | undefined => {
  if (!t || typeof t !== 'object') return undefined;
  const out = Object.fromEntries(Object.entries<any>(t).filter(([, v]) => v && typeof v === 'object' && !Array.isArray(v)).map(([k, v]) => [k, { ...v }]));
  return Object.keys(out).length ? out : undefined;
};

/** Connectors named here (comma-separated ids) run live even if the pack says simulate. */
const liveOverride = () => new Set((process.env.SULLAM_LIVE_CONNECTORS || '').split(',').map((s) => s.trim()).filter(Boolean));

/**
 * A pack may add operations and messages to a system from other files ("connectors/payments.permits.yaml"
 * with extends: payments), so each business line keeps its own calls next to its own workflows. The
 * parts are appended to the system they extend; a part whose system is missing is reported.
 */
export function mergeConnectorParts(raws: any[]): { merged: any[]; orphans: any[] } {
  const bases = raws.filter((r) => r && !r.extends).map((r) => ({ ...r, operations: [...(r.operations || [])], inbound: [...(r.inbound || [])] }));
  const byId = new Map(bases.map((b) => [String(b.id), b]));
  const orphans: any[] = [];
  for (const part of raws.filter((r) => r?.extends)) {
    const b = byId.get(String(part.extends));
    if (!b) {
      orphans.push(part);
      continue;
    }
    b.operations.push(...(part.operations || []));
    b.inbound.push(...(part.inbound || []));
  }
  return { merged: bases, orphans };
}

export function normalizeConnector(raw: any): ConnectorDef {
  const id = String(raw?.id || '');
  if (!ID.test(id)) throw new Error(`a connected system needs an id of lowercase letters, digits and _ (got “${id}”)`);
  const ops: OperationDef[] = (raw.operations || []).map((o: any, i: number) => {
    const oid = String(o?.id || '');
    if (!ID.test(oid)) throw new Error(`connected system “${id}”: operation ${i + 1} needs an id of lowercase letters, digits and _`);
    const risk: OpRisk = OP_RISKS.includes(o.risk) ? o.risk : 'write';
    return {
      id: oid,
      name: bi(o.name, oid.replace(/_/g, ' ')),
      ...(o.description ? { description: bi(o.description) } : {}),
      risk,
      ...(RISK_FROM.includes(o.risk_from) ? { riskFrom: o.risk_from } : {}),
      ...(OP_RISKS.includes(o.risk_suggested) && o.risk_suggested !== risk ? { riskSuggested: o.risk_suggested } : {}),
      // "May only read" keeps every operation that changes off, whatever the stored switch says.
      agent: o.agent === true && !(raw.read_only === true && risk !== 'read'),
      method: String(o.method || (risk === 'read' ? 'GET' : 'POST')).toUpperCase(),
      path: String(o.path || ''),
      ...(target(o.input) ? { input: target(o.input) } : {}),
      request: o.request ?? {},
      ...(typeof o.body === 'string' ? { body: o.body } : {}),
      simulate: {
        delay_ms: Math.max(0, Math.min(5000, Number(o.simulate?.delay_ms ?? 400))),
        response: o.simulate?.response ?? { status: 'OK' },
        ...(o.simulate?.fail_when?.field ? { fail_when: { field: String(o.simulate.fail_when.field), empty: o.simulate.fail_when.empty !== false, message: bi(o.simulate.fail_when.message, 'The system refused the request.') } } : {}),
        cases: (Array.isArray(o.simulate?.cases) ? o.simulate.cases : []).map((c: any, j: number) => {
          const when = (Array.isArray(c?.when) ? c.when : c?.when ? [c.when] : []).map((w: any) => {
            if (!w?.field) throw new Error(`connected system “${id}”: ${oid} case ${j + 1} needs a field in each condition`);
            const op = CASE_OPS.includes(w.op) ? w.op : 'eq';
            return { field: String(w.field), op, ...(w.value !== undefined ? { value: w.value } : {}) };
          });
          if (!when.length) throw new Error(`connected system “${id}”: ${oid} case ${j + 1} needs “when”`);
          if (c.response === undefined && !c.fail) throw new Error(`connected system “${id}”: ${oid} case ${j + 1} needs a response or fail`);
          return { when, ...(c.label ? { label: bi(c.label) } : {}), ...(c.response !== undefined ? { response: c.response } : {}), ...(c.fail ? { fail: bi(c.fail) } : {}), ...(c.delay_ms != null ? { delay_ms: Math.max(0, Math.min(5000, Number(c.delay_ms))) } : {}) };
        }),
      },
      save: { ...(o.save || {}) },
      ...(translateOf(o.translate) ? { translate: translateOf(o.translate) } : {}),
      saveOnError: { ...(o.save_on_error || {}) },
      params: Object.entries<any>(o.params || {}).map(([pid, p]) => ({
        id: pid,
        type: (p?.type === 'integer' ? 'number' : PARAM_TYPES.includes(p?.type) ? p.type : 'string') as ParamType,
        description: String(p?.description || pid),
        ...(p?.required ? { required: true } : {}),
        ...(Array.isArray(p?.enum) && p.enum.length ? { enum: p.enum.map(String).slice(0, 40) } : {}),
      })),
      ...(strMap(o.headers) ? { headers: strMap(o.headers) } : {}),
      ...(o.prune ? { prune: true } : {}),
    };
  });
  const inbound: InboundDef[] = (raw.inbound || []).map((m: any, i: number) => {
    const mid = String(m?.id || '');
    if (!ID.test(mid)) throw new Error(`connected system “${id}”: message ${i + 1} needs an id of lowercase letters, digits and _`);
    const t = target(m.target || m.creates || m.updates);
    if (!t) throw new Error(`connected system “${id}”: message ${mid} needs a target list (module.entity)`);
    const action = INBOUND_ACTIONS.includes(m.action) ? m.action : m.updates ? 'update' : 'create';
    const find = m.find?.field ? { field: String(m.find.field), value: String(m.find.value ?? '') } : undefined;
    if (action !== 'create' && !find) throw new Error(`connected system “${id}”: message ${mid} updates records, so it needs find: { field, value }`);
    return { id: mid, name: bi(m.name, mid.replace(/_/g, ' ')), ...(m.description ? { description: bi(m.description) } : {}), target: t, action, ...(find ? { find } : {}), data: { ...(m.data || m.map || {}) }, ...(translateOf(m.translate) ? { translate: translateOf(m.translate) } : {}), sample: m.sample ?? {} };
  });
  const mode = liveOverride().has(id) ? 'live' : raw.mode === 'live' ? 'live' : 'simulate';
  const at = raw.auth || {};
  return {
    id,
    name: bi(raw.name, id),
    ...(raw.description ? { description: bi(raw.description) } : {}),
    kind: CONNECTOR_KINDS.includes(raw.kind) ? raw.kind : 'rest',
    icon: String(raw.icon || 'plug'),
    mode,
    // Secret material never leaves Sullam through an integration: Confidential at most.
    maxClass: DATA_CLASSES.includes(raw.max_class) && raw.max_class !== 'secret' ? raw.max_class : raw.max_class === 'secret' ? 'confidential' : 'internal',
    ...(raw.base_url ? { baseUrl: String(raw.base_url).replace(/\/+$/, '') } : {}),
    auth: { type: AUTH_TYPES.includes(at.type) ? at.type : 'none', ...(at.secret ? { secret: String(at.secret) } : {}), ...(at.sealed ? { sealed: String(at.sealed) } : {}), ...(at.sealed && at.sealed_for ? { sealedFor: String(at.sealed_for) } : {}), ...(at.user ? { user: String(at.user) } : {}), ...(at.header ? { header: String(at.header) } : {}) },
    ...(strMap(raw.headers) ? { headers: strMap(raw.headers) } : {}),
    ...(raw.envelope && typeof raw.envelope === 'object' ? { envelope: { ...(raw.envelope.ok ? { ok: String(raw.envelope.ok) } : {}), ...(raw.envelope.data ? { data: String(raw.envelope.data) } : {}), ...(raw.envelope.message ? { message: String(raw.envelope.message) } : {}) } } : {}),
    source: raw.source === 'user' ? 'user' : 'pack',
    ...(raw.read_only === true ? { readOnly: true } : {}),
    ...(raw.spec_url ? { specUrl: String(raw.spec_url) } : {}),
    ...(raw.added_by ? { addedBy: String(raw.added_by) } : {}),
    ...(raw.added_at ? { addedAt: String(raw.added_at) } : {}),
    operations: ops,
    inbound,
    ...(raw.inbound_secret ? { inboundSecret: String(raw.inbound_secret) } : {}),
    ...(raw.run_as ? { runAs: String(raw.run_as) } : {}),
  };
}
