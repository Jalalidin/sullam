// /api/models: the composer's model list, admin CRUD for connections and aliases, "Test
// connection", "List models", the routing preview and each person's own AI accounts.
// Keys are accepted on write and never returned; the browser sees a masked hint.
import { plainError } from '../errors.ts';
import { factsFor, setAdminFacts, snapshotDate } from './facts.ts';
import { Hono, type Context } from 'hono';
import dns from 'node:dns/promises';
import { actStatus, freshBody, mustStillAct, requirePerm, requireUser, type AppEnv } from '../auth.ts';
import { can, type User } from '../policy.ts';
import { classRank, DATA_CLASSES, type DataClass } from '../config.ts';
import { all, setSetting } from '../db.ts';
import { notify } from '../notify.ts';
import { record } from '../ledger.ts';
import { publish } from '../events.ts';
import { CLASS_INFO, PRESETS, PROVIDERS, PURPOSE_INFO, RESIDENCY_INFO, providerInfo, resolveBaseUrl } from './catalog.ts';
import { route } from './router.ts';
import { RESIDENCY_CEILING, PERSONAL_CEILING, deleteAlias, deleteConnection, getAlias, getConnection, listAliases, listConnections, listPersonalAliases, saveAlias, saveConnection } from './store.ts';
import { BUILTIN_CONNECTION, DEFAULT_ALIAS, availableFor, classAtMost, connectionMap, getModelsPolicy, listModelsFor, routingPreview, safeAlias, safeConnection, testConnection, type ModelsPolicy } from './service.ts';
import { isLocalHost, personalUrlProblem } from '../integrations/egress.ts';
import { checkCustomExtra } from './custom.ts';
import { hasUserinfo } from './http.ts';
import type { Alias, Connection, ProviderKind, Residency } from './types.ts';

const KINDS = new Set(PROVIDERS.map((p) => p.kind));
const RESIDENCIES = new Set(Object.keys(RESIDENCY_INFO));
const PURPOSES = new Set(Object.keys(PURPOSE_INFO));

class BadRequest extends Error {
  constructor(
    message: string,
    public ar?: string,
    public extra?: Record<string, any>,
  ) {
    super(message);
  }
}
/** The connection or model name is cleared above the person changing it: answered 403. */
class AboveOwn extends BadRequest {}

const classWords = (c: DataClass) => ({ en: CLASS_INFO[c]?.label.en || c, ar: CLASS_INFO[c]?.label.ar || c });
/**
 * A model may be let take work up to the clearance of the person setting it up, as a person may be given clearance
 * only up to the giver's own: otherwise someone could send work above their clearance to an address they read.
 */
function notAbove(me: User, asked: DataClass, what: 'connection' | 'model') {
  if (classRank(asked) <= classRank(me.clearance)) return;
  const mine = classWords(me.clearance);
  throw new BadRequest(
    `You can let a ${what === 'connection' ? 'connection' : 'model name'} take work up to your own clearance (${mine.en}). Ask an administrator cleared to ${classWords(asked).en}.`,
    `يمكنكم السماح ${what === 'connection' ? 'لاتصال' : 'لاسم نموذج'} بتلقّي عمل حتى مستوى اطلاعكم («${mine.ar}»). اطلبوا ذلك من مسؤول مخوّل بمستوى «${classWords(asked).ar}».`,
  );
}
/** Changing or removing a connection or model name that takes work above one's own clearance is refused. */
function mayChange(me: User, maxClass: DataClass, name: string) {
  if (classRank(maxClass) <= classRank(me.clearance)) return;
  const was = classWords(maxClass);
  const mine = classWords(me.clearance);
  throw new AboveOwn(
    `${name} takes work up to ${was.en}, above your own clearance (${mine.en}). Ask an administrator cleared to ${was.en}.`,
    `يتلقّى ${name} عملًا حتى مستوى «${was.ar}»، وهو أعلى من مستوى اطلاعكم («${mine.ar}»). اطلبوا ذلك من مسؤول مخوّل بمستوى «${was.ar}».`,
  );
}
const str = (v: any, max = 500) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

function cleanExtra(v: any): Record<string, any> {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
  const out: Record<string, any> = {};
  for (const [k, val] of Object.entries(v)) {
    if (!/^[a-zA-Z][a-zA-Z0-9_]{0,40}$/.test(k)) continue;
    if (typeof val === 'string') {
      // Request templates are longer than any other setting.
      if (val.trim()) out[k] = val.trim().slice(0, k.endsWith('Template') ? 4000 : 500);
    } else if (typeof val === 'boolean' || typeof val === 'number') out[k] = val;
    else if (Array.isArray(val)) out[k] = val.filter((x) => typeof x === 'string').slice(0, 50);
  }
  return out;
}

function cleanHeaders(v: any): Record<string, string> | null {
  if (!v || typeof v !== 'object') return null;
  const out: Record<string, string> = {};
  for (const [k, val] of Object.entries(v)) if (/^[A-Za-z0-9-]{1,60}$/.test(k) && typeof val === 'string') out[k] = val.slice(0, 2000);
  return Object.keys(out).length ? out : null;
}

/** Validates a connection draft from the browser, merged onto the stored row when editing. */
function readConnection(body: any, existing?: Connection, me?: User): Partial<Connection> & { kind: ProviderKind; name: string; apiKey?: string | null; keepKey?: boolean } {
  const kind = (body.kind ?? existing?.kind) as ProviderKind;
  if (!KINDS.has(kind)) throw new BadRequest('Unknown provider kind.');
  const info = providerInfo(kind)!;
  if (!existing && !info.addable) throw new BadRequest('This provider is built in and cannot be added again.');
  const name = str(body.name ?? existing?.name, 80) || info.label;
  const baseUrl = body.baseUrl !== undefined ? str(body.baseUrl, 400) : existing?.baseUrl || '';
  if (baseUrl && !/^https?:\/\//i.test(baseUrl)) throw new BadRequest('The address must start with http:// or https://');
  if (baseUrl && hasUserinfo(baseUrl)) throw new BadRequest('Leave the user name and password out of the address. Put the key in the Key field, or a header under Headers.');
  if (info.baseUrlRequired && !baseUrl) throw new BadRequest('This provider needs an address.');
  const residency = (body.residency ?? existing?.residency ?? info.residency) as Residency;
  if (!RESIDENCIES.has(residency)) throw new BadRequest('Unknown residency.');
  let maxClass = (body.maxClass ?? existing?.maxClass ?? info.maxClass) as DataClass;
  if (!DATA_CLASSES.includes(maxClass)) throw new BadRequest('Unknown data class.');
  maxClass = classAtMost(maxClass, RESIDENCY_CEILING[residency]);
  if (me) {
    // Asked for above one's own clearance: refused, with why. Left to the provider's default: kept within it.
    if (body.maxClass !== undefined) notAbove(me, maxClass, 'connection');
    maxClass = classAtMost(maxClass, me.clearance);
  }
  const extra = body.extra !== undefined ? cleanExtra(body.extra) : existing?.extra || {};
  for (const f of info.fields) if (f.required && !extra[f.id]) throw new BadRequest(`${f.label.en} is required.`);
  if (kind === 'custom-http') {
    const problem = checkCustomExtra(extra);
    if (problem) throw new BadRequest(problem);
  }
  const apiKey = str(body.apiKey, 8000);
  if (!existing && info.key === 'required' && !apiKey) throw new BadRequest('This provider needs a key.');
  return {
    id: existing?.id,
    kind,
    name,
    baseUrl: baseUrl || null,
    residency,
    maxClass,
    enabled: body.enabled !== undefined ? body.enabled !== false : (existing?.enabled ?? true),
    extra,
    headers: body.headers !== undefined ? cleanHeaders(body.headers) : existing?.headers || null,
    apiKey: apiKey || null,
    keepKey: body.clearKey ? false : true,
  };
}

function readAlias(body: any, existing?: Alias, owner?: string | null, me?: User): Partial<Alias> & { name: string; purpose: Alias['purpose']; connectionId: string; model: string } {
  const name = str(body.name ?? existing?.name, 60);
  if (!name) throw new BadRequest('Give the model a name people will recognise.');
  const purpose = (body.purpose ?? existing?.purpose ?? 'agent') as Alias['purpose'];
  if (!PURPOSES.has(purpose)) throw new BadRequest('Unknown purpose.');
  const connectionId = str(body.connectionId ?? existing?.connectionId, 80);
  const conn = getConnection(connectionId);
  if (!conn || (conn.owner || null) !== (owner ?? null)) throw new BadRequest('Choose a connection.');
  const model = str(body.model ?? existing?.model, 200);
  if (!model) throw new BadRequest('Type the model id (or use List models).');
  let maxClass = (body.maxClass ?? existing?.maxClass ?? conn.maxClass) as DataClass;
  if (!DATA_CLASSES.includes(maxClass)) throw new BadRequest('Unknown data class.');
  maxClass = classAtMost(maxClass, conn.maxClass);
  if (me) {
    if (body.maxClass !== undefined) notAbove(me, maxClass, 'model');
    maxClass = classAtMost(maxClass, me.clearance);
  }
  const fallbackAliasId = body.fallbackAliasId !== undefined ? str(body.fallbackAliasId, 80) || null : (existing?.fallbackAliasId ?? null);
  if (fallbackAliasId && (fallbackAliasId === existing?.id || !getAlias(fallbackAliasId))) throw new BadRequest('Choose a different fallback.');
  return { id: existing?.id, name, purpose, connectionId, model, maxClass, isDefault: body.isDefault !== undefined ? !!body.isDefault : !!existing?.isDefault, fallbackAliasId, owner: owner ?? null };
}

// A body is waited for at most ten seconds, and then the person sending it is asked about again: a change begun
// before they were signed out, removed or given other roles or clearance does not complete with what they had.
const json = (c: Context) => freshBody(c as Context<AppEnv>);
const fail = (c: Context, e: unknown) => {
  const changed = actStatus(e);
  if (changed) return c.json({ error: (e as Error).message, error_ar: (e as { ar: string }).ar }, changed);
  return c.json(
    { error: plainError(e, undefined, `${c.req.method} ${c.req.path}`), ...(e instanceof BadRequest ? { ...(e.ar ? { error_ar: e.ar } : {}), ...(e.extra || {}) } : {}) },
    e instanceof AboveOwn ? 403 : e instanceof BadRequest ? 400 : 500,
  );
};

/**
 * A model said to run on this server or inside the network whose address Sullam cannot place there (a public
 * name, or one that points outside): its host, which the person saving it must type to confirm. Null when the
 * address is inside, or nothing about where it runs changed.
 */
async function outsideHost(draft: Pick<Connection, 'kind' | 'baseUrl' | 'extra' | 'residency'>, existing?: Connection): Promise<string | null> {
  if (draft.residency !== 'on-box' && draft.residency !== 'client-network') return null;
  const url = resolveBaseUrl(draft as Connection);
  if (!url) return null;
  if (existing && existing.residency === draft.residency && resolveBaseUrl(existing) === url) return null;
  let host = '';
  try {
    host = new URL(url).hostname.replace(/^\[|\]$/g, '').toLowerCase();
  } catch {
    return null;
  }
  if (isLocalHost(host)) return null;
  // A name: inside when every address it points at is.
  if (!/^[\d.]+$/.test(host) && !host.includes(':')) {
    try {
      const addrs = await Promise.race([dns.lookup(host, { all: true }), new Promise<never>((_, no) => setTimeout(() => no(new Error('slow')), 1500).unref())]);
      if (addrs.length && addrs.every((a) => isLocalHost(a.address))) return null;
    } catch {
      /* not resolved here: it cannot be placed inside */
    }
  }
  return host;
}
const RESIDENCY_WORDS: Record<string, { en: string; ar: string }> = { 'on-box': { en: 'on this server', ar: 'على هذا الخادم' }, 'client-network': { en: 'inside your network', ar: 'داخل شبكتكم' } };
/** Throws unless the host is confirmed (typed) in the request; answers the host when it was. */
function confirmedOutside(body: any, host: string | null, residency: Residency): string | null {
  if (!host) return null;
  if (typeof body.confirmAddress === 'string' && body.confirmAddress.trim().toLowerCase() === host) return host;
  const w = RESIDENCY_WORDS[residency];
  throw new BadRequest(
    `${host} is not on this server or inside your network, as far as Sullam can tell, yet the model is said to run ${w.en}. Where a model runs decides the most sensitive work it may take. If it really runs there, type ${host} to confirm.`,
    `لا يبدو أن ${host} على هذا الخادم أو داخل شبكتكم، مع أن النموذج موصوف بأنه يعمل ${w.ar}. ومكان عمل النموذج يحدّد أعلى فئة بيانات يجوز أن يتلقاها. إن كان يعمل هناك فعلًا فاكتبوا ${host} للتأكيد.`,
    { confirmAddress: host },
  );
}

/** Which model takes Secret work, for each purpose: noted before and after each change by an administrator. */
function secretRoutes(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const purpose of Object.keys(PURPOSE_INFO)) {
    try {
      const d = route({ purpose: purpose as Alias['purpose'], dataClass: 'secret' });
      out[purpose] = `${d.alias.name} (${d.model}) on ${d.connection.name}, ${resolveBaseUrl(d.connection) || 'built in'}`;
    } catch {
      out[purpose] = 'none';
    }
  }
  return out;
}
const defaultAlias = () => listAliases().find((a) => a.isDefault && !a.owner) || null;

/**
 * After an administrator's change to models: a new default is recorded with what it was before, and a change
 * to which model takes Secret work is recorded and told to every other administrator cleared to Secret.
 */
function noteRouting(me: User, before: { secret: Record<string, string>; def: Alias | null }) {
  const def = defaultAlias();
  if ((def?.id || null) !== (before.def?.id || null))
    record({
      actor: me.id,
      actorType: 'user',
      action: 'models.default.changed',
      subject: def?.id || 'none',
      summary: `${me.name} made "${def?.name || 'none'}" the default model, instead of "${before.def?.name || 'none'}".`,
      data: { before: before.def ? { id: before.def.id, name: before.def.name, model: before.def.model } : null, after: def ? { id: def.id, name: def.name, model: def.model } : null },
    });
  const now = secretRoutes();
  const moved = Object.keys(now).filter((p) => now[p] !== before.secret[p]);
  if (!moved.length) return;
  const lines = moved.map((p) => `${PURPOSE_INFO[p]?.en || p}: ${before.secret[p]} → ${now[p]}`);
  record({ actor: me.id, actorType: 'user', action: 'models.secret_route.changed', subject: 'secret', summary: `${me.name} changed which model takes Secret work. ${lines.join('; ')}.`, data: { before: before.secret, after: now } });
  for (const a of all<any>("SELECT id, locale FROM users WHERE id != ? AND roles_json LIKE '%\"admin\"%' AND clearance = 'secret' AND source != 'removed' AND disabled_at IS NULL", me.id)) {
    const ar = a.locale === 'ar';
    notify(a.id, {
      kind: 'info',
      title: ar ? `غيّر ${me.name_ar || me.name} النموذج الذي يتلقّى العمل السري` : `${me.name} changed which model takes Secret work`,
      body: lines.join('\n'),
      href: '#/settings/models',
      attention: true,
    });
  }
}

function adminList() {
  const conns = connectionMap(null);
  const aliases = listAliases().map((a) => safeAlias(a, conns));
  const counts = new Map<string, number>();
  for (const a of aliases) counts.set(a.connectionId, (counts.get(a.connectionId) || 0) + 1);
  return {
    connections: listConnections(false, null).map((c) => ({ ...safeConnection(c), aliases: counts.get(c.id) || 0 })),
    aliases,
    policy: getModelsPolicy(),
    personalCount: listConnections(false, 'all').filter((c) => c.owner).length,
    factsDate: snapshotDate(),
  };
}

function changed(userId: string, action: string, subject: string, summary: string, data?: any) {
  record({ actor: userId, actorType: 'user', action, subject, summary, data });
  publish('global', 'models.changed', { action, subject });
}

/** Admin or the owner of a personal connection. */
function mayUse(c: Context<AppEnv>, conn: Connection | undefined) {
  const u = c.get('user');
  if (!conn) return false;
  return conn.owner ? conn.owner === u.id : can(u, 'models');
}

export function modelRoutes() {
  const r = new Hono<AppEnv>();
  /** Around an administrator's change: what the default and the Secret route were, then noteRouting. */
  const watched = async (c: Context<AppEnv>, next: () => Promise<void>) => {
    const me = c.get('user');
    const before = { secret: secretRoutes(), def: defaultAlias() };
    await next();
    if (me && c.res.status < 300) noteRouting(me, before);
  };

  // ---- everyone -----------------------------------------------------------
  r.get('/available', requireUser, (c) => c.json(availableFor(c.get('user').id)));

  r.get('/catalog', requireUser, (c) =>
    c.json({
      providers: PROVIDERS,
      presets: PRESETS,
      residency: RESIDENCY_INFO,
      classes: CLASS_INFO,
      purposes: PURPOSE_INFO,
      ceilings: RESIDENCY_CEILING,
      personalCeiling: PERSONAL_CEILING,
    }),
  );

  // ---- admin: connections and aliases ------------------------------------
  r.get('/admin', requirePerm('models'), (c) => c.json(adminList()));
  r.get('/routing', requirePerm('models'), (c) => c.json({ purpose: 'agent', rows: routingPreview((c.req.query('purpose') as any) || 'agent') }));

  r.put('/policy', requirePerm('models'), async (c) => {
    const body = await json(c);
    const next: ModelsPolicy = { ...getModelsPolicy() };
    if (typeof body.userPicker === 'boolean') next.userPicker = body.userPicker;
    if (typeof body.personalKeys === 'boolean') next.personalKeys = body.personalKeys;
    if (typeof body.planSignIn === 'boolean') next.planSignIn = body.planSignIn;
    if (typeof body.showThinking === 'boolean') next.showThinking = body.showThinking;
    setSetting('models_policy', next);
    changed(c.get('user').id, 'models.policy.changed', 'models_policy', `Model choices: picker ${next.userPicker ? 'on' : 'off'}, personal accounts ${next.personalKeys ? 'allowed' : 'off'}, own subscriptions ${next.planSignIn ? 'allowed' : 'off'}, thinking ${next.showThinking ? 'shown' : 'not shown'}.`, next);
    return c.json({ policy: next });
  });

  r.post('/connections', requirePerm('models'), watched, async (c) => {
    try {
      const me = c.get('user');
      const body = await json(c);
      const draft = readConnection(body, undefined, me);
      if (body.alias?.maxClass !== undefined && DATA_CLASSES.includes(body.alias.maxClass)) notAbove(me, body.alias.maxClass, 'model');
      const outside = confirmedOutside(body, await outsideHost(draft as Connection), draft.residency!);
      mustStillAct(c); // looking the address up waits too
      const conn = saveConnection(draft);
      let alias: Alias | undefined;
      if (body.alias?.model || body.alias?.name) alias = saveAlias(readAlias({ ...body.alias, connectionId: conn.id }, undefined, null, me));
      changed(me.id, 'models.connection.added', conn.id, `Connected ${conn.name} (${conn.kind}, ${conn.residency.replace(/-/g, ' ')}, up to ${conn.maxClass}).${outside ? ` It is said to run ${RESIDENCY_WORDS[conn.residency].en} at ${outside}, which Sullam cannot place there; ${me.name} confirmed it by typing the address.` : ''}`, { kind: conn.kind, residency: conn.residency, maxClass: conn.maxClass, alias: alias?.id, isDefault: alias?.isDefault === true, ...(outside ? { outsideConfirmed: outside } : {}) });
      return c.json({ connection: safeConnection(getConnection(conn.id)!), alias }, 201);
    } catch (e) {
      return fail(c, e);
    }
  });

  r.patch('/connections/:id', requirePerm('models'), watched, async (c) => {
    const existing = getConnection(c.req.param('id'));
    if (!existing || existing.owner) return c.json({ error: 'Not found.' }, 404);
    try {
      const me = c.get('user');
      mayChange(me, existing.maxClass, existing.name);
      const body = await json(c);
      if (existing.id === BUILTIN_CONNECTION && body.enabled === false && !listAliases().some((a) => a.connectionId !== BUILTIN_CONNECTION)) throw new BadRequest('The built-in model is the only one connected; add another before turning it off.');
      const draft = readConnection(body, existing, me);
      const outside = confirmedOutside(body, await outsideHost(draft as Connection, existing), draft.residency!);
      mustStillAct(c);
      const conn = saveConnection(draft);
      const what = body.enabled !== undefined && Object.keys(body).length === 1 ? (conn.enabled ? 'Turned on' : 'Turned off') : 'Updated';
      changed(me.id, 'models.connection.updated', conn.id, `${what} ${conn.name}${body.apiKey ? ' (new key)' : ''}.${outside ? ` It is said to run ${RESIDENCY_WORDS[conn.residency].en} at ${outside}, which Sullam cannot place there; ${me.name} confirmed it by typing the address.` : ''}`, { residency: conn.residency, maxClass: conn.maxClass, enabled: conn.enabled, ...(outside ? { outsideConfirmed: outside } : {}) });
      return c.json({ connection: safeConnection(getConnection(conn.id)!) });
    } catch (e) {
      return fail(c, e);
    }
  });

  r.delete('/connections/:id', requirePerm('models'), watched, (c) => {
    const existing = getConnection(c.req.param('id'));
    if (!existing || existing.owner) return c.json({ error: 'Not found.' }, 404);
    try {
      mayChange(c.get('user'), existing.maxClass, existing.name);
    } catch (e) {
      return fail(c, e);
    }
    if (existing.id === BUILTIN_CONNECTION) return c.json({ error: 'The built-in model cannot be removed. You can turn it off once another model is connected.' }, 400);
    deleteConnection(existing.id);
    changed(c.get('user').id, 'models.connection.removed', existing.id, `Removed ${existing.name} and its model names.`);
    return c.json({ ok: true });
  });

  r.post('/connections/:id/test', requireUser, async (c) => {
    const conn = getConnection(c.req.param('id'));
    if (!mayUse(c, conn)) return c.json({ error: 'Not found.' }, 404);
    const body = await json(c);
    return c.json(await testConnection(conn!, str(body.model, 200) || undefined, { tools: body.tools !== false }));
  });

  r.get('/connections/:id/models', requireUser, async (c) => {
    const conn = getConnection(c.req.param('id'));
    if (!mayUse(c, conn)) return c.json({ error: 'Not found.' }, 404);
    return c.json(await listModelsFor(conn!));
  });

  /** Test or list models for settings that are not saved yet (the add/edit sheet). */
  r.post('/draft/:op{test|models}', requireUser, async (c) => {
    const u = c.get('user');
    const body = await json(c);
    try {
      const existing = body.id ? getConnection(str(body.id, 80)) : undefined;
      if (body.id && !mayUse(c, existing)) return c.json({ error: 'Not found.' }, 404);
      const info = providerInfo(body.kind);
      if (!can(u, 'models') && !(info?.personal && (!existing || existing.owner === u.id))) return c.json({ error: 'Your role cannot do this (models).' }, 403);
      const draft = readConnection({ ...body, apiKey: body.apiKey || 'draft' }, undefined);
      // People testing their own account may only reach public addresses; IT may test anything egress allows.
      const bad = !can(u, 'models') && draft.baseUrl ? await personalUrlProblem(draft.baseUrl) : null;
      if (bad) throw new BadRequest(bad);
      const conn: Connection = { ...(draft as Connection), id: existing?.id || 'draft', apiKey: str(body.apiKey, 8000) || existing?.apiKey || null, enabled: true };
      if (c.req.param('op') === 'models') return c.json(await listModelsFor(conn, false));
      return c.json(await testConnection(conn, str(body.model, 200) || undefined, { save: false, tools: body.tools !== false }));
    } catch (e) {
      return fail(c, e);
    }
  });

  /**
   * An administrator's facts for one model: how much it holds, how much it writes, whether it sees images,
   * its price per million tokens. { clear: true } goes back to what the catalogue or the provider says.
   */
  r.put('/facts', requirePerm('models'), async (c) => {
    const b = await json(c);
    const conn = getConnection(str(b.connectionId, 80));
    const model = str(b.model, 200);
    if (!conn || conn.owner || !model) return c.json({ error: 'Not found.' }, 404);
    const whole = (v: any, lo: number, hi: number) => (v == null || v === '' ? undefined : Number.isInteger(Number(v)) && Number(v) >= lo && Number(v) <= hi ? Number(v) : NaN);
    const money = (v: any) => (v == null || v === '' ? undefined : Number(v) >= 0 && Number(v) <= 10_000 ? Number(v) : NaN);
    if (b.clear) {
      setAdminFacts(conn.id, model, null);
      changed(c.get('user').id, 'models.facts.cleared', conn.id, `Cleared the size and price set for ${model} on ${conn.name}.`, { model });
      return c.json({ ok: true });
    }
    const contextWindow = whole(b.contextWindow, 1000, 100_000_000);
    const maxOutput = whole(b.maxOutput, 100, 10_000_000);
    const pin = money(b.price?.in);
    const pout = money(b.price?.out);
    if ([contextWindow, maxOutput, pin, pout].some((v) => Number.isNaN(v))) return c.json({ error: 'Sizes are whole numbers of tokens (at least 1,000 it can hold, 100 it can write); prices are dollars per million tokens.' }, 400);
    if ((pin == null) !== (pout == null)) return c.json({ error: 'Give both prices, for what is sent and for what is written, or neither.' }, 400);
    const facts = { ...(contextWindow ? { contextWindow } : {}), ...(maxOutput ? { maxOutput } : {}), ...(typeof b.vision === 'boolean' ? { vision: b.vision } : {}), ...(pin != null ? { price: { in: pin, out: pout! } } : {}) };
    setAdminFacts(conn.id, model, facts);
    changed(c.get('user').id, 'models.facts.set', conn.id, `Set the size and price of ${model} on ${conn.name}.`, { model, ...facts });
    return c.json({ ok: true, facts: factsFor(conn, model) });
  });

  r.post('/aliases', requirePerm('models'), watched, async (c) => {
    try {
      const a = saveAlias(readAlias(await json(c), undefined, null, c.get('user')));
      changed(c.get('user').id, 'models.alias.added', a.id, `Added model name "${a.name}" → ${a.model}${a.isDefault ? ' (default)' : ''}.`, a);
      return c.json({ alias: a }, 201);
    } catch (e) {
      return fail(c, e);
    }
  });

  r.patch('/aliases/:id', requirePerm('models'), watched, async (c) => {
    const existing = getAlias(c.req.param('id'));
    if (!existing || existing.owner) return c.json({ error: 'Not found.' }, 404);
    try {
      mayChange(c.get('user'), existing.maxClass, `"${existing.name}"`);
      const body = await json(c);
      if (existing.isDefault && body.isDefault === false) throw new BadRequest('Make another model the default instead.');
      const a = saveAlias(readAlias(body, existing, null, c.get('user')));
      changed(c.get('user').id, 'models.alias.updated', a.id, `Updated model name "${a.name}" → ${a.model}${a.isDefault ? ' (default)' : ''}.`, a);
      return c.json({ alias: a });
    } catch (e) {
      return fail(c, e);
    }
  });

  r.delete('/aliases/:id', requirePerm('models'), watched, (c) => {
    const existing = getAlias(c.req.param('id'));
    if (!existing || existing.owner) return c.json({ error: 'Not found.' }, 404);
    try {
      mayChange(c.get('user'), existing.maxClass, `"${existing.name}"`);
    } catch (e) {
      return fail(c, e);
    }
    if (existing.id === DEFAULT_ALIAS || existing.isDefault) return c.json({ error: 'This is the default model. Make another model the default first.' }, 400);
    deleteAlias(existing.id);
    changed(c.get('user').id, 'models.alias.removed', existing.id, `Removed model name "${existing.name}".`);
    return c.json({ ok: true });
  });

  // ---- My AI accounts ------------------------------------------------------
  const personalKinds = PROVIDERS.filter((p) => p.personal).map((p) => p.kind);

  r.get('/mine', requireUser, (c) => {
    const u = c.get('user');
    const conns = connectionMap(u.id);
    return c.json({
      policy: getModelsPolicy(),
      kinds: personalKinds,
      ceiling: PERSONAL_CEILING,
      // ChatGPT plan sign-ins are listed by /api/accounts, with their own sign-in controls.
      accounts: listConnections(false, u.id).filter((conn) => conn.kind !== 'chatgpt-plan' && conn.kind !== 'cli-plan').map((conn) => ({ ...safeConnection(conn), aliases: listPersonalAliases(u.id).filter((a) => a.connectionId === conn.id).map((a) => safeAlias(a, conns)) })),
    });
  });

  r.post('/mine', requireUser, async (c) => {
    const u = c.get('user');
    if (!getModelsPolicy().personalKeys) return c.json({ error: 'Your administrator has turned off personal AI accounts.' }, 403);
    try {
      const body = await json(c);
      if (!personalKinds.includes(body.kind)) throw new BadRequest('This provider is not available for personal accounts.');
      const info = providerInfo(body.kind)!;
      const model = str(body.model, 200);
      if (!model) throw new BadRequest('Choose the model you want to use.');
      const url = str(body.baseUrl, 400) || info.baseUrl || '';
      let local = false;
      try {
        local = isLocalHost(new URL(url).hostname);
      } catch {
        /* readConnection reports a bad address */
      }
      const draft = readConnection({ ...body, residency: local ? 'client-network' : 'global-cloud', maxClass: PERSONAL_CEILING, extra: { ...cleanExtra(body.extra), model } });
      const bad = draft.baseUrl ? await personalUrlProblem(draft.baseUrl) : null;
      if (bad) throw new BadRequest(bad);
      const conn = saveConnection({ ...draft, owner: u.id });
      const alias = saveAlias({ name: str(body.name, 60) || `${info.label} · ${model}`, purpose: 'agent', connectionId: conn.id, model, maxClass: PERSONAL_CEILING, owner: u.id });
      record({ actor: u.id, actorType: 'user', action: 'models.personal.added', subject: conn.id, summary: `${u.name} added a personal ${info.label} account (up to ${PERSONAL_CEILING} data).`, data: { kind: conn.kind, alias: alias.id } });
      publish(`user:${u.id}`, 'models.changed', { action: 'personal.added' });
      return c.json({ connection: safeConnection(getConnection(conn.id)!), alias }, 201);
    } catch (e) {
      return fail(c, e);
    }
  });

  r.patch('/mine/:id', requireUser, async (c) => {
    const u = c.get('user');
    const existing = getConnection(c.req.param('id'));
    if (!existing || existing.owner !== u.id) return c.json({ error: 'Not found.' }, 404);
    try {
      const body = await json(c);
      const model = str(body.model, 200);
      const next = readConnection({ name: body.name, apiKey: body.apiKey, enabled: body.enabled, baseUrl: body.baseUrl, extra: model ? { ...(existing.extra || {}), model } : undefined }, existing);
      const bad = next.baseUrl && next.baseUrl !== existing.baseUrl ? await personalUrlProblem(next.baseUrl) : null;
      if (bad) throw new BadRequest(bad);
      const conn = saveConnection(next);
      if (model || body.name) {
        for (const a of listPersonalAliases(u.id).filter((x) => x.connectionId === conn.id)) saveAlias({ ...a, name: str(body.name, 60) || a.name, model: model || a.model });
      }
      publish(`user:${u.id}`, 'models.changed', { action: 'personal.updated' });
      return c.json({ connection: safeConnection(getConnection(conn.id)!) });
    } catch (e) {
      return fail(c, e);
    }
  });

  r.delete('/mine/:id', requireUser, (c) => {
    const u = c.get('user');
    const existing = getConnection(c.req.param('id'));
    if (!existing || existing.owner !== u.id) return c.json({ error: 'Not found.' }, 404);
    deleteConnection(existing.id);
    record({ actor: u.id, actorType: 'user', action: 'models.personal.removed', subject: existing.id, summary: `${u.name} removed a personal ${providerInfo(existing.kind)?.label || existing.kind} account.` });
    publish(`user:${u.id}`, 'models.changed', { action: 'personal.removed' });
    return c.json({ ok: true });
  });

  return r;
}

export { classRank };
