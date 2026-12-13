// Calling an outside system. Simulated calls wait a moment and answer from the pack's template, so a
// workflow can be shown end to end before the real system is connected; live calls pass the egress
// check, carry the secret from the environment and time out. Either way the call is logged, the
// ledger says who called what for which record, and values from the answer can be saved on it.
import { maskSecrets } from '../secrets.ts';
import { plainError } from '../errors.ts';
import { getRecord, listRecords, type RecordRow } from '../records.ts';
import { getUserById } from '../auth.ts';
import { record as ledger } from '../ledger.ts';
import { canSee, recordHeld, type User } from '../policy.ts';
import { actorBy, canWrite, createRecordAs, entityFor, resolveRecord, updateRecordAs, ValidationError, type Actor } from '../modules/registry.ts';
import { localToday } from '../modules/compute.ts';
import crypto from 'node:crypto';
import { unseal } from '../config.ts';
import { assertEgress, EgressError, egressFetch } from '../integrations/egress.ts';
import { callsFor, getConnector, insertCall, nextSeq } from './store.ts';
import type { Bi } from '../modules/manifest.ts';
import { originOf, type ConnectorDef, type InboundDef, type OperationDef, type SimCase, type Translate } from './types.ts';

export class ConnectorError extends Error {
  status: number;
  /** The same sentence in Arabic, and anything else the answer should carry, when the refusal is shown on a page. */
  ar?: string;
  more?: Record<string, any>;
  /** The message carries the system's own words from its answer, so it is outside text (server/agent/outside.ts). */
  said?: boolean;
  constructor(message: string, status = 400, ar?: string, more?: Record<string, any>) {
    super(message);
    this.status = status;
    this.ar = ar;
    this.more = more;
  }
}

const LIVE_TIMEOUT_MS = 15_000;
const MAX_RESPONSE_CHARS = 200_000;

// ---- templates ---------------------------------------------------------------------------------------
function lookup(path: string, vars: Record<string, any>) {
  if (path === 'today') return localToday();
  if (path === 'now') return new Date().toISOString();
  return path.split('.').reduce<any>((o, k) => (o == null ? undefined : o[k]), vars);
}
/** Fills {{x.y}} in strings, objects and arrays. A string that is only "{{x}}" keeps x's type. */
export function fill(v: any, vars: Record<string, any>, pad?: (k: string, s: string) => string): any {
  if (typeof v === 'string') {
    const whole = /^\{\{\s*([\w.]+)(?::(\d+))?\s*\}\}$/.exec(v);
    if (whole && !whole[2]) return lookup(whole[1], vars) ?? null;
    return v.replace(/\{\{\s*([\w.]+)(?::(\d+))?\s*\}\}/g, (_, k, w) => {
      const s = String(lookup(k, vars) ?? '');
      return w ? s.padStart(Number(w), '0') : pad ? pad(k, s) : s;
    });
  }
  if (Array.isArray(v)) return v.map((x) => fill(x, vars, pad));
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fill(x, vars, pad)]));
  return v;
}
const xmlEscape = (s: string) => s.replace(/[<>&'"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' })[c]!);

/** The leaf elements of an XML answer as a flat object, so {{response.InvoiceNumber}} works for SOAP. */
export function xmlLeaves(xml: string) {
  const out: Record<string, string> = {};
  for (const m of xml.matchAll(/<(?:[\w-]+:)?([\w-]+)(?:\s[^>]*)?>([^<]*)<\/(?:[\w-]+:)?\1>/g)) if (!(m[1] in out)) out[m[1]] = m[2].trim();
  return out;
}

// ---- who may call ------------------------------------------------------------------------------------
function whoName(a: Actor) {
  if (a.kind === 'routine') return `Workflow “${a.routineName || a.routineId}”`;
  if (a.kind === 'system') return a.systemName || a.systemId || 'An outside system';
  if (a.kind === 'agent') return `Sullam for ${a.user.name}`;
  return a.user.name;
}
function recordFor(a: Actor, op: OperationDef, idOrRef?: string | null): RecordRow | null {
  if (!op.input) return idOrRef ? getRecord(idOrRef) || null : null;
  if (!idOrRef) throw new ConnectorError(`Say which ${entityFor(op.input.module, op.input.entity)?.label.en.toLowerCase() || 'record'} this is for.`);
  const rec = resolveRecord(String(idOrRef), op.input);
  if (!rec || !canSee(a.user, rec.classification, rec.acl)) throw new ConnectorError(`No ${entityFor(op.input.module, op.input.entity)?.label.en.toLowerCase() || 'record'} “${idOrRef}” that ${a.user.name} can see.`, 404);
  if (rec.module !== op.input.module || rec.entity !== op.input.entity) throw new ConnectorError('This operation is not for that kind of record.');
  if (op.risk !== 'read' && !canWrite(a.user, rec.classification, rec.acl)) throw new ConnectorError(`${a.user.name} cannot act on ${rec.title}.`, 403);
  return rec;
}

// ---- the call ----------------------------------------------------------------------------------------
async function live(def: ConnectorDef, op: OperationDef, vars: Record<string, any>, request: any) {
  if (!def.baseUrl) throw new ConnectorError(`${def.name.en} has no address set. Add base_url to its definition.`, 409);
  const url = def.baseUrl + fill(op.path, vars, (_, s) => encodeURIComponent(s));
  assertEgress(url);
  const headers: Record<string, string> = { accept: 'application/json, text/xml;q=0.9, */*;q=0.5' };
  // The system's own headers (who is acting, a key that makes a repeated request harmless).
  for (const [k, v] of Object.entries({ ...(def.headers || {}), ...(op.headers || {}) })) {
    const val = String(fill(v, vars) ?? '').replace(/[\r\n]/g, ' ').trim();
    if (val) headers[k.toLowerCase()] = val;
  }
  if (def.auth.type !== 'none') {
    // A key an administrator typed in is kept sealed in the definition; a pack names an environment variable.
    const secret = (def.auth.sealed ? unseal(def.auth.sealed) : null) || (def.auth.secret ? process.env[def.auth.secret] : undefined);
    if (!secret) throw new ConnectorError(`The secret for ${def.name.en} (${def.auth.secret || 'not named'}) is not set on this server.`, 409);
    // A key goes to the system's own address and nowhere else: the one a typed key was typed for.
    const own = originOf(def.baseUrl);
    const home = def.auth.sealed && def.auth.sealedFor ? def.auth.sealedFor : own;
    if (!own || own !== home) throw new ConnectorError(`The key for ${def.name.en} was typed for ${home}, and the system is now set to ${own || 'another address'}. The key was not sent. Connect the system again and type its key.`, 409);
    if (originOf(url) !== own) throw new ConnectorError(`${op.name.en} is not under ${def.name.en}’s own address (${own}), so it was not called and the key was not sent.`, 409);
    if (def.auth.type === 'bearer') headers.authorization = `Bearer ${secret}`;
    else if (def.auth.type === 'basic') headers.authorization = `Basic ${Buffer.from(`${def.auth.user || ''}:${secret}`).toString('base64')}`;
    else headers[(def.auth.header || 'x-api-key').toLowerCase()] = secret;
  }
  let body: string | undefined;
  let target = url;
  if (op.body != null) {
    body = fill(op.body, vars, (_, s) => xmlEscape(s));
    headers['content-type'] = def.kind === 'soap' ? 'text/xml; charset=utf-8' : 'text/plain; charset=utf-8';
  } else if (op.method === 'GET' || op.method === 'DELETE') {
    const q = new URLSearchParams(Object.entries(request || {}).filter(([, v]) => v != null && v !== '').map(([k, v]) => [k, String(v)]));
    if ([...q].length) target += (target.includes('?') ? '&' : '?') + q;
  } else {
    body = JSON.stringify(op.prune ? pruned(request ?? {}) : (request ?? {}));
    headers['content-type'] = 'application/json';
  }
  const res = await egressFetch(target, { method: op.method, headers, body, redirect: 'error', signal: AbortSignal.timeout(LIVE_TIMEOUT_MS) });
  const text = (await res.text()).slice(0, MAX_RESPONSE_CHARS);
  let parsed: any;
  if ((res.headers.get('content-type') || '').includes('json')) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = { text };
    }
  } else parsed = /^\s*</.test(text) ? xmlLeaves(text) : { text };
  if (!res.ok) {
    const own = parsed?.message || parsed?.detail || parsed?.title;
    const err = new ConnectorError(maskSecrets(`${def.name.en} answered ${res.status} ${res.statusText}${own ? `: ${String(own).slice(0, 300)}` : ''}.`), 502);
    err.said = !!own;
    throw err;
  }
  return unwrapped(def, parsed);
}
/** Values nobody gave stay out of the request, so the system applies its own defaults. */
const pruned = (o: any) => (o && typeof o === 'object' && !Array.isArray(o) ? Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null && v !== undefined && v !== '')) : o);
/** A system that wraps its answers says no with ok: false inside a 200; that is a refusal, not an answer. */
function unwrapped(def: ConnectorDef, parsed: any) {
  const env = def.envelope;
  if (!env || !parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return parsed;
  if (env.ok && parsed[env.ok] === false) throw new ConnectorError(maskSecrets(`${def.name.en} refused: ${String(parsed[env.message || 'message'] || 'no reason given').slice(0, 300)}`), 502);
  return env.data && env.data in parsed ? parsed[env.data] : parsed;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Swaps an outside system's codes for the list's own values; "*" catches any other value. */
function translated(data: Record<string, any>, t?: Translate) {
  if (!t) return data;
  const out = { ...data };
  for (const [k, table] of Object.entries(t)) {
    if (!(k in out)) continue;
    const key = String(out[k] ?? '');
    if (Object.hasOwn(table, key)) out[k] = table[key];
    else if (Object.hasOwn(table, '*')) out[k] = table['*'];
  }
  return out;
}

const DATE = /^\d{4}-\d{2}-\d{2}/;
/** gt / lt: two dates compare as dates (so "{{today}}" works), anything else as numbers. */
function before(a: any, b: any) {
  return DATE.test(String(a)) && DATE.test(String(b)) ? String(a).slice(0, 10) < String(b).slice(0, 10) : Number(a) < Number(b);
}
/** One condition of a simulated case, read from the record ("x", "record.x") or the input ("input.x"). */
function caseHolds(w: SimCase['when'][number], vars: Record<string, any>) {
  const v = lookup(/^(record|input)\./.test(w.field) ? w.field : `record.${w.field}`, vars);
  const want = typeof w.value === 'string' && w.value.includes('{{') ? fill(w.value, vars) : w.value;
  const empty = v == null || v === '' || (Array.isArray(v) && !v.length);
  const same = (x: any) => String(v ?? '') === String(x ?? '');
  switch (w.op) {
    case 'empty':
      return empty;
    case 'not_empty':
      return !empty;
    case 'neq':
      return !same(want);
    case 'gt':
      return !empty && before(want, v);
    case 'lt':
      return !empty && before(v, want);
    case 'in':
    case 'not_in': {
      const hit = (Array.isArray(want) ? want : String(want ?? '').split(',')).some((x: any) => same(String(x).trim()));
      return w.op === 'in' ? hit : !hit;
    }
    case 'contains':
      return String(v ?? '').toLowerCase().includes(String(want ?? '').toLowerCase());
    case 'starts_with':
      return String(v ?? '').toLowerCase().startsWith(String(want ?? '').toLowerCase());
    default:
      return same(want);
  }
}
/** The simulated case that answers this call, if any (the first whose conditions all hold). */
export function pickCase(op: OperationDef, vars: Record<string, any>) {
  return op.simulate.cases.find((c) => c.when.every((w) => caseHolds(w, vars)));
}

export interface CallResult {
  callId: string;
  ok: boolean;
  mode: 'simulate' | 'live';
  ms: number;
  response: any;
  saved: string[];
  record: { id: string; title: string } | null;
  error?: string;
  /** The error carries the system's own words (its answer's message), so it is outside text. */
  said?: boolean;
  scenario?: Bi; // the simulated case that answered
}

export async function callOperation(a: Actor, connectorId: string, opId: string, args: { record?: string | null; input?: Record<string, any> } = {}): Promise<CallResult> {
  const def = getConnector(connectorId);
  if (!def) throw new ConnectorError(`There is no connected system “${connectorId}”.`, 404);
  const op = def.operations.find((o) => o.id === opId);
  if (!op) throw new ConnectorError(`${def.name.en} has no operation “${opId}”.`, 404);
  const rec = recordFor(a, op, args.record);
  // A record more sensitive than the system is cleared for stays in Sullam, whoever asks (a person, a
  // workflow, Sullam), as a web call holds a Confidential record. Nothing is sent; the Ledger says why.
  const held = def.mode === 'live' && rec ? recordHeld(rec.classification, def.maxClass, def.name) : null;
  if (held && rec) {
    const { by, byType } = actorBy(a);
    ledger({ actor: by, actorType: byType, action: 'system.held', subject: rec.id, jobId: a.jobId, summary: `${whoName(a)} asked to call ${def.name.en} · ${op.name.en} for ${rec.title}; nothing was sent. ${held.en}`, data: { connector: def.id, operation: op.id, class: rec.classification, ceiling: def.maxClass } });
    throw new ConnectorError(`Held: ${rec.title} was not sent. ${held.en} An administrator can change what ${def.name.en} is cleared for.`, 403, `محجوز: لم يُرسل ${rec.title}. ${held.ar} ويمكن للمسؤول تغيير ما هو مسموح لـ${def.name.ar || def.name.en}.`);
  }
  const seq = nextSeq(def.id);
  const email = String((a.user as any).email || '');
  // A person without an email (a personal installation) is named to the system by their name, not by an internal id.
  const nameLogin = a.user.name.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '.').replace(/^\.+|\.+$/g, '');
  const vars: Record<string, any> = { record: rec ? { ...rec.data, id: rec.id, title: rec.title } : {}, input: args.input || {}, seq, uuid: crypto.randomUUID(), user: { id: a.user.id, name: a.user.name, email, login: email.split('@')[0] || nameLogin || a.user.id.replace(/^u_/, '') } };
  const request = fill(op.request, vars);
  const t0 = Date.now();
  let response: any;
  let error: string | null = null;
  let said = false;
  let hit: SimCase | undefined;
  try {
    if (def.mode === 'live') response = await live(def, op, vars, request);
    else {
      hit = pickCase(op, vars);
      if (process.env.SULLAM_DEMO_FAST !== '1') await sleep(hit?.delay_ms ?? op.simulate.delay_ms);
      const fw = op.simulate.fail_when;
      // fail_when names a field of the record ("customer_no"); "record.x" and "input.x" also work.
      const v = fw ? lookup(/^(record|input)\./.test(fw.field) ? fw.field : `record.${fw.field}`, vars) : undefined;
      if (fw && (fw.empty ? v == null || v === '' : !!v)) {
        hit = undefined;
        throw new ConnectorError(String(fill(fw.message.en, vars)), 502);
      }
      if (hit?.fail) throw new ConnectorError(String(fill(hit.fail.en, { ...vars, request })), 502);
      response = fill(hit?.response ?? op.simulate.response, { ...vars, request });
    }
  } catch (e) {
    error = e instanceof EgressError ? e.message : (e as Error).name === 'TimeoutError' ? `${def.name.en} did not answer within ${LIVE_TIMEOUT_MS / 1000} seconds.` : (e as Error).message;
    said = e instanceof ConnectorError && !!e.said;
  }
  const ms = Date.now() - t0;
  const { by, byType } = actorBy(a);
  const callId = insertCall({ connector: def.id, operation: op.id, mode: def.mode, record_id: rec?.id || null, by, by_type: byType, ms, ok: error ? 0 : 1, request, response: response ?? null, error, seq });
  const what = `${def.name.en} · ${op.name.en}${rec ? ` for ${rec.title}` : ''}${def.mode === 'simulate' ? ' (simulated)' : ''}`;
  const actorType = byType;
  if (error) {
    // The failure is kept on the record too, so a list, a watch or a person can follow it up.
    if (rec && Object.keys(op.saveOnError).length) updateRecordAs(a, rec.id, fill(op.saveOnError, { ...vars, request, error }), { note: `${def.name.en}: ${op.name.en} failed.` });
    ledger({ actor: by, actorType, action: 'system.failed', subject: rec?.id || def.id, jobId: a.jobId, summary: `${whoName(a)} called ${what}, which failed: ${error}`, data: { connector: def.id, operation: op.id, callId, mode: def.mode } });
    return { callId, ok: false, mode: def.mode, ms, response: null, saved: [], record: rec ? { id: rec.id, title: rec.title } : null, error, ...(said ? { said } : {}), ...(hit?.label ? { scenario: hit.label } : {}) };
  }
  let saved: string[] = [];
  if (rec && Object.keys(op.save).length) {
    const patch = translated(fill(op.save, { ...vars, request, response }), op.translate);
    const { diff } = updateRecordAs(a, rec.id, patch, { note: `${def.name.en}: ${op.name.en}${def.mode === 'simulate' ? ' (simulated)' : ''}.` });
    saved = Object.keys(diff);
  }
  const ref = Object.values(response && typeof response === 'object' ? response : {}).find((v) => typeof v === 'string' && /[A-Z]{2,}[-/]?\d{3,}/.test(v)) as string | undefined;
  ledger({ actor: by, actorType, action: 'system.called', subject: rec?.id || def.id, jobId: a.jobId, summary: `${whoName(a)} called ${what}${ref ? `: ${ref}` : ''}.`, data: { connector: def.id, operation: op.id, callId, mode: def.mode, ms, saved } });
  return { callId, ok: true, mode: def.mode, ms, response, saved, record: rec ? { id: rec.id, title: rec.title } : null, ...(hit?.label ? { scenario: hit.label } : {}) };
}

// ---- messages from outside systems -----------------------------------------------------------------
export interface InboundResult {
  callId: string;
  ok: boolean;
  action: 'created' | 'updated' | null;
  record: { id: string; title: string } | null;
  saved: string[];
  error?: string;
}
const dropEmpty = (o: Record<string, any>) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== null && v !== ''));

/**
 * An outside system tells us something: an application was submitted, a payment was made. The message
 * creates a record or updates the matching one under the system's own name (with the authority of the
 * person named in run_as), so workflows that watch that list start as if someone had typed it in.
 */
export function receiveInbound(connectorId: string, msgId: string, payload: any, opts: { test?: boolean; by?: User } = {}): InboundResult {
  const def = getConnector(connectorId);
  if (!def) throw new ConnectorError(`There is no connected system “${connectorId}”.`, 404);
  const msg = def.inbound.find((m) => m.id === msgId);
  if (!msg) throw new ConnectorError(`${def.name.en} sends no message “${msgId}”.`, 404);
  const runAs = (def.runAs && getUserById(def.runAs)) || opts.by;
  if (!runAs) throw new ConnectorError(`${def.name.en} has no run_as person, so its messages cannot be accepted.`, 409);
  const a: Actor = { kind: 'system', user: runAs, systemId: def.id, systemName: def.name.en };
  const ent = entityFor(msg.target.module, msg.target.entity);
  const label = ent?.label.en.toLowerCase() || 'record';
  const seq = nextSeq(def.id);
  const body = payload && typeof payload === 'object' ? payload : {};
  const vars = { payload: body, seq, today: localToday(), now: new Date().toISOString() };
  const t0 = Date.now();
  let rec: RecordRow | null = null;
  let action: InboundResult['action'] = null;
  let saved: string[] = [];
  let error: string | null = null;
  const note = `${def.name.en}: ${msg.name.en}${opts.test ? ' (test message)' : ''}.`;
  try {
    if (!ent) throw new ConnectorError(`The ${msg.target.module}.${msg.target.entity} list is not installed.`, 409);
    const data = dropEmpty(translated(fill(msg.data, vars), msg.translate));
    let existing: RecordRow | null = null;
    let key: any = null;
    if (msg.find) {
      key = fill(msg.find.value, vars);
      if (key == null || key === '') throw new ConnectorError(`The message has no value for ${msg.find.field}.`);
      existing = listRecords(null, { module: msg.target.module, entity: msg.target.entity, where: { [msg.find.field]: key }, limit: 1 })[0] || null;
    }
    if (existing) {
      const r = updateRecordAs(a, existing.id, data, { note });
      rec = r.record;
      saved = Object.keys(r.diff);
      action = 'updated';
    } else if (msg.action === 'update') throw new ConnectorError(`No ${label} has ${msg.find!.field} “${key}”.`, 404);
    else {
      rec = createRecordAs(a, msg.target.module, msg.target.entity, data, { note });
      saved = Object.keys(data);
      action = 'created';
    }
  } catch (e) {
    error = e instanceof ValidationError ? e.errors.map((x) => x.en).join(' ') : plainError(e, undefined, 'connector record');
  }
  const ms = Date.now() - t0;
  const by = `system:${def.id}`;
  const callId = insertCall({ connector: def.id, operation: `in:${msg.id}`, mode: def.mode, record_id: rec?.id || null, by, by_type: 'system', ms, ok: error ? 0 : 1, request: body, response: error ? null : { action, record: rec?.title, saved }, error, seq });
  const what = `${def.name.en} sent “${msg.name.en}”${opts.test ? ` (a test message sent by ${opts.by?.name || 'an administrator'})` : ''}`;
  ledger({
    actor: by,
    actorType: 'system',
    action: error ? 'system.message_refused' : 'system.message_received',
    subject: rec?.id || def.id,
    summary: error ? `${what}, which was refused: ${error}` : `${what}: ${action} ${ent?.label.en || 'record'} ${rec?.title}.`,
    data: { connector: def.id, message: msg.id, callId, test: !!opts.test, action },
  });
  return { callId, ok: !error, action, record: rec ? { id: rec.id, title: rec.title } : null, saved, ...(error ? { error } : {}) };
}
/** The sample a message's Test button sends, with {{seq}} and {{today}} filled so each test is new. */
export function inboundSample(def: ConnectorDef, msg: InboundDef) {
  return fill(msg.sample, { seq: nextSeq(def.id), today: localToday() });
}

// ---- views ---------------------------------------------------------------------------------------------
export function opLabel(connector: string, op: string) {
  const d = getConnector(connector);
  if (op.startsWith('in:')) {
    const m = d?.inbound.find((x) => x.id === op.slice(3));
    return { system: d?.name || { en: connector }, operation: m?.name || { en: op.slice(3) }, icon: d?.icon || 'plug', inbound: true };
  }
  const o = d?.operations.find((x) => x.id === op);
  return { system: d?.name || { en: connector }, operation: o?.name || { en: op }, icon: d?.icon || 'plug', inbound: false };
}
/** What the record page shows: the calls made to outside systems about this record. */
export function systemsExtra(user: User, rec: RecordRow) {
  const calls = callsFor(rec.id);
  if (!calls.length) return undefined;
  return calls.map((c) => ({ id: c.id, at: c.at, ok: !!c.ok, mode: c.mode, ms: c.ms, error: c.error, ...opLabel(c.connector, c.operation), response: c.ok ? c.response : null }));
}
