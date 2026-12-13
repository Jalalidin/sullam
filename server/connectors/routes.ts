// /api/connectors: connected systems for admins (mode, operations, recent calls) and a test call.
// Live systems only accept test calls that read.
import { Hono, type Context } from 'hono';
import { requirePerm, type AppEnv } from '../auth.ts';
import { ValidationError } from '../modules/registry.ts';
import { egressCheck, egressFetch } from '../integrations/egress.ts';
import { entityFor } from '../modules/registry.ts';
import { actorName } from '../modules/registry.ts';
import crypto from 'node:crypto';
import { callOperation, ConnectorError, inboundSample, opLabel, receiveInbound } from './engine.ts';
import { callCounts, deleteConnector, getConnector, listConnectors, rawConnector, recentCalls, setConnectorCeiling, upsertConnector } from './store.ts';
import { registerConnectorTools, toolName } from './tools.ts';
import { fromOpenApi, parseSpec, SpecError } from './openapi.ts';
import { assertEgress, EgressError } from '../integrations/egress.ts';
import { DATA_CLASSES, seal, type DataClass } from '../config.ts';
import { record as ledger } from '../ledger.ts';
import { listTools } from '../agent/tools.ts';
import { publicBase } from '../integrations/common.ts';
import { OP_RISKS, originOf, type ConnectorDef, type OpRisk } from './types.ts';

type Handler = (c: Context<AppEnv>) => any;
const h = (fn: Handler) => async (c: Context<AppEnv>) => {
  try {
    return c.json(await fn(c));
  } catch (e) {
    if (e instanceof ConnectorError) return c.json({ error: e.message, ...(e.ar ? { error_ar: e.ar } : {}), ...(e.more || {}) }, e.status as any);
    if (e instanceof ValidationError) return c.json({ error: e.message, errors: e.errors }, 400);
    if (e instanceof SpecError || e instanceof EgressError) return c.json({ error: e.message }, 400);
    throw e;
  }
};

/** The extra values an operation reads ({{input.x}} in its request, body or simulated cases), so the Test form can ask for them. */
function inputKeys(o: ConnectorDef['operations'][number]) {
  const text = JSON.stringify([o.path, o.request ?? null, o.body ?? null, o.simulate ?? null]);
  const used = [...new Set([...text.matchAll(/\binput\.([A-Za-z0-9_]+)/g)].map((m) => m[1]))];
  const described = new Map(o.params.map((p) => [p.id, p.description]));
  return [...new Set([...o.params.map((p) => p.id), ...used])].slice(0, 8).map((id) => ({ id, hint: described.get(id) || null }));
}

function view(d: ConnectorDef) {
  return {
    id: d.id,
    name: d.name,
    description: d.description || null,
    kind: d.kind,
    icon: d.icon,
    mode: d.mode,
    maxClass: d.maxClass,
    host: d.baseUrl ? egressCheck(d.baseUrl).host : null,
    egress: d.baseUrl ? egressCheck(d.baseUrl) : null,
    secret: d.auth.type === 'none' ? null : { name: d.auth.secret || null, set: !!(d.auth.sealed || (d.auth.secret && process.env[d.auth.secret])), typed: !!d.auth.sealed },
    source: d.source,
    specUrl: d.specUrl || null,
    addedAt: d.addedAt || null,
    wrapped: !!d.envelope,
    counts: callCounts(d.id),
    readOnly: !!d.readOnly,
    operations: d.operations.map((o) => ({ id: o.id, name: o.name, description: o.description || null, risk: o.risk, riskFrom: o.riskFrom || null, riskSuggested: o.riskSuggested || null, agent: o.agent, tool: o.agent ? toolName(d.id, o.id) : null, input: o.input ? { ...o.input, label: entityFor(o.input.module, o.input.entity)?.label || { en: o.input.entity } } : null, method: o.method, scenarios: o.simulate.cases.map((x) => x.label).filter(Boolean), inputs: inputKeys(o) })),
    inbound: d.inbound.map((m) => ({ id: m.id, name: m.name, description: m.description || null, action: m.action, target: { ...m.target, label: entityFor(m.target.module, m.target.entity)?.label || { en: m.target.entity } }, path: `/api/inbound/${d.id}/${m.id}` })),
    inboundKey: d.inbound.length ? { name: d.inboundSecret || null, set: !!(d.inboundSecret && process.env[d.inboundSecret]) } : null,
    recent: recentCalls(d.id).map((c) => ({ id: c.id, at: c.at, operation: opLabel(d.id, c.operation).operation, inbound: c.operation.startsWith('in:'), ok: !!c.ok, ms: c.ms, error: c.error, record: c.record_id, byName: { en: actorName(c.by, 'en'), ar: actorName(c.by, 'ar') } })),
  };
}

export const connectorsRouter = new Hono<AppEnv>();
connectorsRouter.use('*', requirePerm('admin'));
connectorsRouter.get(
  '/',
  h(() => ({
    connectors: listConnectors().map(view),
    live: listConnectors().filter((d) => d.mode === 'live').length,
    // The same operations, offered to other AI tools over MCP under the same approvals.
    mcp: { url: `${publicBase()}/mcp`, tools: listTools((t) => t.source === 'system').length },
  })),
);
// ---- connecting a system from its API description --------------------------------------------------
const MAX_SPEC_CHARS = 3_000_000;
/** The description an administrator pasted, or the one at the address they gave (through the egress check). */
async function specFrom(b: any): Promise<{ doc: any; specUrl?: string }> {
  const text = typeof b?.text === 'string' ? b.text.trim() : '';
  if (text) return { doc: parseSpec(text.slice(0, MAX_SPEC_CHARS)) };
  const url = String(b?.url || '').trim();
  if (!/^https?:\/\//i.test(url)) throw new SpecError('Give the address of the system’s API description (https://…/openapi.json), or paste the description.');
  assertEgress(url);
  let res: Response;
  try {
    res = await egressFetch(url, { headers: { accept: 'application/json, application/yaml, text/yaml, */*;q=0.5' }, redirect: 'error', signal: AbortSignal.timeout(10_000) });
  } catch (e) {
    if (e instanceof EgressError) throw new SpecError(e.message);
    throw new SpecError(`Nothing answered at ${new URL(url).host}: ${(e as Error).name === 'TimeoutError' ? 'no answer within 10 seconds' : (e as Error).message}.`);
  }
  if (!res.ok) throw new SpecError(`${new URL(url).host} answered ${res.status} for the API description.`);
  return { doc: parseSpec((await res.text()).slice(0, MAX_SPEC_CHARS)), specUrl: url };
}
const preview = (raw: any) => ({
  id: raw.id,
  name: raw.name,
  description: raw.description || null,
  baseUrl: raw.base_url || null,
  egress: raw.base_url ? egressCheck(raw.base_url) : null,
  auth: raw.auth?.type || 'none',
  authHeader: raw.auth?.header || null,
  wrapped: !!raw.envelope,
  operations: (raw.operations as any[]).map((o) => ({ id: o.id, name: o.name, description: o.description || null, method: o.method, path: String(o.path).replace(/\{\{input\.([a-z0-9_]+)\}\}/g, '{$1}'), risk: o.risk, riskFrom: o.risk_from || null, riskSuggested: o.risk_suggested || null, tag: o.tag || null, params: Object.keys(o.params || {}).length })),
});
// ---- what each operation is taken to do -------------------------------------------------------------
const RISK_WORDS: Record<OpRisk, string> = { read: 'reads', write: 'changes data', external: 'reaches people outside' };
const opName = (o: any) => (typeof o?.name === 'string' ? o.name : o?.name?.en || o?.id);
/** What an administrator set an operation to (read, write or external), by operation id. */
function riskChoices(v: unknown): Record<string, OpRisk> {
  if (!v || typeof v !== 'object') return {};
  for (const r of Object.values(v)) if (!OP_RISKS.includes(r as OpRisk)) throw new ConnectorError('Each operation reads, changes data or reaches people outside: read, write or external.', 400, 'كل عملية إما تقرأ أو تغيّر البيانات أو تصل إلى جهات خارجية: read أو write أو external.');
  return v as Record<string, OpRisk>;
}
/** Sets what an administrator chose, accepting or setting aside a suggestion; returns each risk that changed. */
function applyRisk(ops: any[], set: Record<string, OpRisk>) {
  const changes: { op: string; name: string; from: OpRisk; to: OpRisk }[] = [];
  for (const o of ops) {
    const to = set[o.id];
    if (!to) continue;
    if (o.risk !== to) changes.push({ op: o.id, name: opName(o), from: o.risk, to });
    o.risk = to;
    o.risk_from = 'admin';
    delete o.risk_suggested;
  }
  return changes;
}
const changedText = (changes: { name: string; from: OpRisk; to: OpRisk }[]) => changes.map((c) => `${c.name} now ${RISK_WORDS[c.to]} (was: ${RISK_WORDS[c.from]})`).join('; ');

/**
 * The connection a description with the same short name would replace: its name, where it is now, and whether
 * the new address is another one (scheme, host or port). A key on file belongs to the address it was typed for.
 */
function existingFor(taken: ConnectorDef, newBase?: string | null) {
  const from = originOf(taken.baseUrl);
  return {
    id: taken.id,
    name: taken.name,
    baseUrl: taken.baseUrl || null,
    key: !!taken.auth.sealed,
    moves: !!newBase && originOf(newBase) !== from,
  };
}
connectorsRouter.post(
  '/discover',
  h(async (c) => {
    const b = await c.req.json().catch(() => ({}));
    const { doc, specUrl } = await specFrom(b);
    const d = fromOpenApi(doc, { specUrl, baseUrl: b.baseUrl || undefined, name: b.name || undefined, id: b.id || undefined });
    const taken = getConnector(d.raw.id);
    return { ...preview(d.raw), title: d.title, version: d.version, skipped: d.skipped, exists: taken ? taken.source : null, existing: taken?.source === 'user' ? existingFor(taken, d.raw.base_url) : null };
  }),
);
connectorsRouter.post(
  '/',
  h(async (c) => {
    const b = await c.req.json().catch(() => ({}));
    const { doc, specUrl } = await specFrom(b);
    const d = fromOpenApi(doc, { specUrl, baseUrl: b.baseUrl || undefined, name: b.name || undefined, id: b.id || undefined });
    const raw = d.raw;
    const taken = getConnector(raw.id);
    if (taken && taken.source !== 'user') throw new ConnectorError(`“${raw.id}” is one of this installation’s own systems. Give the new one another short name.`, 409);
    if (!raw.base_url) throw new ConnectorError('The description does not say where the system is. Add its address.', 400);
    assertEgress(raw.base_url);
    const to = originOf(raw.base_url);
    if (!to) throw new ConnectorError('The address of the system is not a web address (https://…).', 400, 'عنوان النظام ليس عنوان ويب (https://…).');
    // A description with the same short name replaces the connection only when the administrator says so.
    const from = taken ? originOf(taken.baseUrl) : null;
    if (taken && b.replace !== true) {
      const nameAr = taken.name.ar || taken.name.en;
      throw new ConnectorError(
        `“${taken.name.en}” is already connected (${taken.baseUrl || 'no address'}). Confirm that you are replacing it${from !== to ? ` with the system at ${raw.base_url}` : ''}, or give the new one another name.`,
        409,
        `«${nameAr}» مرتبط من قبل (${taken.baseUrl || 'بلا عنوان'}). أكّد أنك تستبدله${from !== to ? ` بالنظام الموجود على ${raw.base_url}` : ''}، أو أعطِ النظام الجديد اسمًا آخر.`,
        { existing: existingFor(taken, raw.base_url) },
      );
    }
    // Which operations Sullam may use: reading by default; an administrator can also allow the ones that change things.
    const allow: string[] | null = Array.isArray(b.allow) ? b.allow.map(String) : null;
    for (const o of raw.operations) o.agent = allow ? allow.includes(o.id) : true;
    // What the administrator set each operation to while connecting (accepting a suggestion is one of these),
    // and "may only read": every operation that changes stays off.
    const changes = applyRisk(raw.operations, riskChoices(b.risk));
    if (b.readOnly === true) raw.read_only = true;
    if (raw.read_only) for (const o of raw.operations) if (o.risk !== 'read') o.agent = false;
    if (b.authType && ['none', 'bearer', 'basic', 'header'].includes(b.authType)) raw.auth = { ...raw.auth, type: b.authType };
    const key = typeof b.key === 'string' ? b.key.trim() : '';
    const oldAuth = taken ? rawConnector(raw.id)?.auth : null;
    const old = oldAuth?.sealed || null;
    if (raw.auth.type !== 'none') {
      if (key) raw.auth.sealed = seal(key);
      else if (old) {
        // The key on file belongs to the address it was typed for. Another scheme, host or port asks for it again.
        const home = oldAuth.sealed_for ? String(oldAuth.sealed_for) : from;
        if (home !== to)
          throw new ConnectorError(
            `${raw.name} was at ${home || 'no address'} and would now be at ${to}. The key on file is only used for the address it was typed for, so type the key for the new address.`,
            409,
            `كان ${raw.name} على ${home || 'بلا عنوان'} وسيصبح على ${to}. المفتاح المحفوظ لا يُستخدم إلا للعنوان الذي أُدخل من أجله، فأدخل مفتاح العنوان الجديد.`,
            { existing: existingFor(taken!, raw.base_url) },
          );
        raw.auth.sealed = old;
      } else throw new ConnectorError(`${raw.name} asks for a key. Paste the key this server should use.`, 400);
      raw.auth.sealed_for = to;
      if (raw.auth.type === 'basic' && b.user) raw.auth.user = String(b.user);
    }
    const user = c.get('user');
    raw.added_by = user.id;
    raw.added_at = new Date().toISOString();
    const def = upsertConnector(raw);
    registerConnectorTools();
    const reads = def.operations.filter((o) => o.agent && o.risk === 'read').length;
    const writes = def.operations.filter((o) => o.agent && o.risk !== 'read').length;
    const may =
      `Sullam may use ${reads} ${reads === 1 ? 'operation that reads' : 'operations that read'} and ${writes} that ${writes === 1 ? 'changes' : 'change'} it, each under the trust rules.` +
      (def.readOnly ? ' This connection may only read: every operation that changes is off.' : '') +
      (changes.length ? ` Set by ${user.name}: ${changedText(changes)}.` : '');
    const newHost = new URL(def.baseUrl!).host;
    if (taken) {
      // A replaced connection: where it was, where it is now, and whether its key was typed again.
      const oldHost = taken.baseUrl ? new URL(taken.baseUrl).host : null;
      const moved = from !== to;
      const keyTyped = !!key && raw.auth.type !== 'none';
      const where = moved ? `its address was ${from || 'not set'} (${oldHost || 'no host'}) and is now ${to} (${newHost})` : `its address stays ${to} (${newHost})`;
      const keyNote = raw.auth.type === 'none' ? 'it uses no key' : keyTyped ? 'a new key was typed' : 'the key on file was kept';
      ledger({ actor: user.id, actorType: 'user', action: 'system.reconnected', subject: def.id, summary: `${user.name} connected ${def.name.en} again, replacing the earlier connection: ${where}; ${keyNote}. ${may}`, data: { connector: def.id, operations: def.operations.length, reads, writes, specUrl: specUrl || null, oldHost, newHost, oldAddress: from, newAddress: to, moved, keyTyped } });
    } else ledger({ actor: user.id, actorType: 'user', action: 'system.connected', subject: def.id, summary: `${user.name} connected ${def.name.en} (${newHost}): ${may}`, data: { connector: def.id, operations: def.operations.length, reads, writes, specUrl: specUrl || null, newHost } });
    return { connector: view(def), skipped: d.skipped };
  }),
);
// Which operations Sullam may use, for a system an administrator connected.
connectorsRouter.patch(
  '/:id',
  h(async (c) => {
    const id = c.req.param('id') as string;
    const d = getConnector(id);
    const raw = rawConnector(id);
    if (!d || !raw || d.source !== 'user') throw new ConnectorError('Only a system connected from here can be changed from here.', 409);
    const b = await c.req.json().catch(() => ({}));
    const agent = b.agent && typeof b.agent === 'object' ? b.agent : {};
    // What an operation is taken to do, as the administrator sets it; then "may only read".
    const changes = applyRisk(raw.operations, riskChoices(b.risk));
    const wasReadOnly = raw.read_only === true;
    if (typeof b.readOnly === 'boolean') {
      if (b.readOnly) raw.read_only = true;
      else delete raw.read_only;
    }
    const readOnly = raw.read_only === true;
    if (readOnly) {
      const wants = raw.operations.filter((o: any) => o.risk !== 'read' && agent[o.id] === true);
      if (wants.length) {
        const names = wants.map(opName).join(', ');
        throw new ConnectorError(`${d.name.en} may only read, so ${names} cannot be turned on. Lift “May only read” first, or mark the operation as one that reads.`, 409, `${d.name.ar || d.name.en} يقرأ فقط، لذا لا يمكن تشغيل ${names}. ارفع «يقرأ فقط» أولًا، أو علّم العملية بأنها تقرأ.`);
      }
    }
    for (const o of raw.operations) if (o.id in agent) o.agent = agent[o.id] === true;
    if (readOnly) for (const o of raw.operations) if (o.risk !== 'read') o.agent = false;
    const def = upsertConnector(raw);
    registerConnectorTools();
    const user = c.get('user');
    if (changes.length) ledger({ actor: user.id, actorType: 'user', action: 'system.risk_changed', subject: id, summary: `${user.name} changed what ${changes.length === 1 ? 'an operation' : `${changes.length} operations`} of ${def.name.en} ${changes.length === 1 ? 'is' : 'are'} taken to do: ${changedText(changes)}.`, data: { connector: id, changes } });
    const turned = readOnly !== wasReadOnly ? (readOnly ? ' It may only read now: every operation that changes is off.' : ' It may change things again; nothing was turned on by itself.') : '';
    if (Object.keys(agent).length || turned) ledger({ actor: user.id, actorType: 'user', action: 'system.changed', subject: id, summary: `${user.name} changed which operations of ${def.name.en} Sullam may use.${turned}`, data: { connector: id, agent, readOnly } });
    return { connector: view(def) };
  }),
);
// The most sensitive class a system may receive, for a pack's systems and connected ones alike.
connectorsRouter.put(
  '/:id/ceiling',
  h(async (c) => {
    const id = c.req.param('id') as string;
    const d = getConnector(id);
    if (!d) throw new ConnectorError(`There is no connected system “${id}”.`, 404);
    const b = await c.req.json().catch(() => ({}));
    const to = b?.maxClass as DataClass;
    if (!DATA_CLASSES.includes(to)) throw new ConnectorError('maxClass must be public, internal or confidential.', 400, 'يجب أن يكون التصنيف عامًا أو داخليًا أو سريًا.');
    // As for outside agents and MCP servers: Secret material never leaves Sullam through an integration.
    if (to === 'secret') throw new ConnectorError('Secret material never leaves Sullam through an integration, so a system can be cleared for Confidential at most.', 400, 'لا تغادر المواد السرية للغاية سُلّم عبر أي تكامل، لذا أقصى ما يُسمح به للنظام هو «سري».');
    setConnectorCeiling(id, to);
    registerConnectorTools();
    const user = c.get('user');
    ledger({ actor: user.id, actorType: 'user', action: 'system.ceiling_changed', subject: id, summary: `${user.name} cleared ${d.name.en} for ${to} material (was ${d.maxClass}).`, data: { connector: id, from: d.maxClass, to } });
    return { connector: view(getConnector(id)!) };
  }),
);
connectorsRouter.delete(
  '/:id',
  h((c) => {
    const id = c.req.param('id') as string;
    const d = getConnector(id);
    if (!d || d.source !== 'user') throw new ConnectorError('Only a system connected from here can be removed from here.', 409);
    deleteConnector(id);
    registerConnectorTools();
    const user = c.get('user');
    ledger({ actor: user.id, actorType: 'user', action: 'system.disconnected', subject: id, summary: `${user.name} disconnected ${d.name.en}. Its call history stays in the ledger.`, data: { connector: id } });
    return { ok: true };
  }),
);
connectorsRouter.post(
  '/:id/:op/test',
  h(async (c) => {
    const d = getConnector(c.req.param('id') as string);
    const op = d?.operations.find((o) => o.id === c.req.param('op'));
    if (!d || !op) throw new ConnectorError('There is no such operation.', 404);
    if (d.mode === 'live' && op.risk !== 'read') throw new ConnectorError(`${d.name.en} is live, so only operations that read can be tested from here.`, 409);
    const b = await c.req.json().catch(() => ({}));
    return callOperation({ kind: 'user', user: c.get('user') }, d.id, op.id, { record: b.record || null, input: b.input || {} });
  }),
);

// An administrator sends a message's sample (or an edited copy) as if the outside system had sent it.
connectorsRouter.get(
  '/:id/inbound/:msg/sample',
  h((c) => {
    const d = getConnector(c.req.param('id') as string);
    const m = d?.inbound.find((x) => x.id === c.req.param('msg'));
    if (!d || !m) throw new ConnectorError('There is no such message.', 404);
    return { sample: inboundSample(d, m) };
  }),
);
connectorsRouter.post(
  '/:id/inbound/:msg/test',
  h(async (c) => {
    const d = getConnector(c.req.param('id') as string);
    const m = d?.inbound.find((x) => x.id === c.req.param('msg'));
    if (!d || !m) throw new ConnectorError('There is no such message.', 404);
    const b = await c.req.json().catch(() => ({}));
    const payload = b.payload && typeof b.payload === 'object' ? b.payload : inboundSample(d, m);
    return { payload, ...receiveInbound(d.id, m.id, payload, { test: true, by: c.get('user') }) };
  }),
);

// Messages from outside systems. No session: the system sends the key named by inbound_secret in the
// x-sullam-key header. A system without a key set on the server accepts nothing from outside.
export const inboundRouter = new Hono<AppEnv>();
const sameKey = (a: string, b: string) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};
inboundRouter.post(
  '/:id/:msg',
  h(async (c) => {
    const d = getConnector(c.req.param('id') as string);
    const m = d?.inbound.find((x) => x.id === c.req.param('msg'));
    const expected = d?.inboundSecret ? process.env[d.inboundSecret] || '' : '';
    const given = c.req.header('x-sullam-key') || '';
    if (!d || !m || !expected || !given || !sameKey(given, expected)) throw new ConnectorError('Unknown message or wrong key.', 404);
    const len = Number(c.req.header('content-length') || 0);
    if (len > 256_000) throw new ConnectorError('The message is too large.', 413);
    const b = await c.req.json().catch(() => null);
    if (!b || typeof b !== 'object') throw new ConnectorError('Send the message as a JSON object.');
    const r = receiveInbound(d.id, m.id, b);
    if (!r.ok) c.status(422);
    return { ok: r.ok, action: r.action, record: r.record?.title || null, error: r.error };
  }),
);
