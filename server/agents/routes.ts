// /api/agents (admin): outside agents Sullam's agent may hand sub-tasks to. Tokens and header values
// are never sent back to the browser; local agents can only be picked from what IT declared.
import { plainError } from '../errors.ts';
import { Hono, type Context } from 'hono';
import { config, DATA_CLASSES, type DataClass } from '../config.ts';
import { actStatus, freshBody, requirePerm, type AppEnv } from '../auth.ts';
import { ROLE_INFO, type Risk } from '../policy.ts';
import { record } from '../ledger.ts';
import { publish } from '../events.ts';
import { FriendlyError } from '../providers/http.ts';
import { egressCheck } from '../integrations/egress.ts';
import { packDesks } from '../integrations/common.ts';
import { PRESETS } from './presets.ts';
import { checkTemplate, DEFAULT_TEMPLATE, TEMPLATE_VARS } from './webhook.ts';
import { KIND_LABEL, downloadSpec, localDecl, reach, refreshAgent, testAgent, toolNameFor, unpinnedNpx } from './run.ts';
import { AGENT_KINDS, agentTokenHint, deleteAgent, getAgent, listAgents, saveAgent, setAgentState, type AgentConfig, type AgentKind, type OutsideAgent } from './store.ts';

class BadRequest extends Error {}
const str = (v: any, max = 200) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
/** The body, and then the administrator asked about again (freshBody): a change acts on who they are when it arrives. */
const json = (c: Context) => freshBody(c as Context<AppEnv>);
const fail = (c: Context, e: unknown) => {
  const changed = actStatus(e);
  if (changed) return c.json({ error: (e as Error).message, error_ar: (e as { ar?: string }).ar }, changed);
  return c.json({ error: plainError(e, undefined, `${c.req.method} ${c.req.path}`) }, e instanceof BadRequest || e instanceof FriendlyError ? 400 : 500);
};

const RISKS: Risk[] = ['read', 'draft', 'write', 'external'];
const BAD_HEADERS = new Set(['host', 'content-length', 'content-type', 'accept', 'connection', 'transfer-encoding', 'cookie']);

function changed(actor: string, action: string, subject: string, summary: string, data: any = {}) {
  record({ actor, actorType: 'user', action, subject, summary, data });
  publish('global', 'agents.changed', { action, subject });
}

/** The ledger line for an admin's OK to download an adapter through npx. */
function noteDownload(actor: string, a: OutsideAgent) {
  const decl = localDecl(a.config.localId);
  if (!decl?.download || a.config.allowDownload !== downloadSpec(decl)) return;
  record({ actor, actorType: 'user', action: 'agents.download_allowed', subject: a.id, summary: `Agreed that Sullam may download ${decl.download.package} ${decl.download.version} from npm to start ${a.name}.`, data: { package: decl.download.package, version: decl.download.version } });
}

function view(a: OutsideAgent) {
  const decl = a.kind === 'acp' ? localDecl(a.config.localId) : undefined;
  return {
    id: a.id,
    name: a.name,
    kind: a.kind,
    kindLabel: KIND_LABEL[a.kind],
    url: a.kind === 'acp' ? '' : a.url,
    reach: reach(a),
    local: decl ? { id: decl.id, name: decl.name, command: [decl.command.split('/').pop(), ...decl.args.map((x) => x.split('/').pop())].join(' '), download: decl.download ? { ...decl.download, allowed: a.config.allowDownload === downloadSpec(decl) } : null } : null,
    enabled: a.enabled,
    residency: a.residency,
    maxClass: a.maxClass,
    desks: a.desks,
    roles: a.roles,
    risk: a.risk,
    askFirst: a.askFirst,
    timeoutS: a.timeoutS,
    description: a.description,
    config: { bodyTemplate: a.config.bodyTemplate, responsePath: a.config.responsePath, method: a.config.method, model: a.config.model, shareLibrary: !!a.config.shareLibrary, skillId: a.config.skillId, preset: a.config.preset, allowDownload: a.config.allowDownload },
    status: a.status,
    card: a.card ? { name: a.card.name, description: a.card.description, version: a.card.version, skills: (a.card.skills || []).slice(0, 12).map((s: any) => ({ id: s.id, name: s.name })) } : null,
    hasToken: a.hasToken,
    tokenHint: agentTokenHint(a.id),
    headerNames: Object.keys(a.headers || {}),
    toolName: toolNameFor(a),
    createdAt: a.createdAt,
    updatedAt: a.updatedAt,
  };
}

function readHeaders(v: any): Record<string, string> | undefined {
  if (v === undefined) return undefined;
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new BadRequest('headers must be an object of name → value.');
  const out: Record<string, string> = {};
  for (const [k, val] of Object.entries(v).slice(0, 10)) {
    const name = k.trim().toLowerCase();
    if (!/^[a-z0-9-]{1,60}$/.test(name) || BAD_HEADERS.has(name)) throw new BadRequest(`Header "${k}" cannot be set.`);
    out[name] = String(val ?? '').slice(0, 500);
  }
  return out;
}

const list = (v: any, ok: (s: string) => boolean) => (Array.isArray(v) ? [...new Set<string>(v.map(String).filter(ok))].slice(0, 30) : undefined);

function readAgent(b: any, prev?: OutsideAgent) {
  const kind = (b.kind ?? prev?.kind) as AgentKind;
  if (!AGENT_KINDS.includes(kind)) throw new BadRequest('kind must be acp, a2a, http or openai-agent.');
  if (prev && kind !== prev.kind) throw new BadRequest('The kind of an agent cannot change; add a new one instead.');
  const name = str(b.name, 60) || prev?.name || '';
  if (!name) throw new BadRequest('Give the agent a name.');
  const cfg: AgentConfig = { ...(prev?.config || {}) };
  let url = '';
  if (kind === 'acp') {
    const localId = str(b.localId ?? b.config?.localId, 60) || prev?.config.localId || '';
    if (!localDecl(localId)) throw new BadRequest(`Pick one of the local agents IT declared: ${config.agents.local.map((d) => d.id).join(', ') || 'none'}. New ones are added in sullam.config.yaml.`);
    cfg.localId = localId;
    // A tool on this computer that npx must download first: only with the admin's OK for this exact version.
    const spec = downloadSpec(localDecl(localId)!);
    if (spec && b.allowDownload === spec) cfg.allowDownload = spec;
  } else {
    url = str(b.url, 500) || prev?.url || '';
    if (!url) throw new BadRequest('Enter the agent’s address.');
    if (/<[^>]+>/.test(url)) throw new BadRequest('Replace the <placeholder> in the address.');
    const v = egressCheck(url);
    if (!v.ok) throw new BadRequest(v.reason);
  }
  const c = b.config || {};
  if (kind === 'http') {
    if (c.bodyTemplate !== undefined) cfg.bodyTemplate = str(c.bodyTemplate, 4000) || DEFAULT_TEMPLATE;
    const bad = checkTemplate(cfg.bodyTemplate || DEFAULT_TEMPLATE);
    if (bad) throw new BadRequest(bad);
    if (c.responsePath !== undefined) cfg.responsePath = str(c.responsePath, 120);
    if (c.method !== undefined) cfg.method = c.method === 'PUT' ? 'PUT' : 'POST';
  }
  if (kind === 'openai-agent' && c.model !== undefined) cfg.model = str(c.model, 120);
  if (kind === 'a2a' && c.skillId !== undefined) cfg.skillId = str(c.skillId, 120);
  if (kind === 'acp' && c.shareLibrary !== undefined) cfg.shareLibrary = !!c.shareLibrary;
  if (c.preset !== undefined) cfg.preset = str(c.preset, 40);

  const residency = b.residency === undefined ? prev?.residency || (kind === 'acp' ? 'on-premises' : 'cloud') : b.residency === 'on-premises' ? 'on-premises' : 'cloud';
  const maxClass = (b.maxClass ?? prev?.maxClass ?? (residency === 'on-premises' ? 'confidential' : 'internal')) as DataClass;
  if (!DATA_CLASSES.includes(maxClass) || maxClass === 'secret') throw new BadRequest('An outside agent can see at most Confidential.');
  if (residency === 'cloud' && maxClass === 'confidential' && b.confirmCloudConfidential !== true && prev?.maxClass !== 'confidential') {
    throw new BadRequest('Confidential information would leave the organisation. Confirm that this agent is approved for it.');
  }
  const risk = (b.risk ?? prev?.risk ?? (residency === 'on-premises' ? 'draft' : 'external')) as Risk;
  if (!RISKS.includes(risk)) throw new BadRequest('risk must be read, draft, write or external.');
  const deskIds = new Set(packDesks().map((d) => d.id));
  const timeoutS = Math.round(Number(b.timeoutS ?? prev?.timeoutS ?? 120));
  if (!Number.isFinite(timeoutS) || timeoutS < 5 || timeoutS > 900) throw new BadRequest('The time limit must be between 5 and 900 seconds.');
  return {
    name,
    kind,
    url,
    headers: readHeaders(b.headers) ?? prev?.headers ?? {},
    config: cfg,
    residency,
    maxClass,
    desks: list(b.desks, (d) => deskIds.has(d)) ?? prev?.desks ?? [],
    roles: list(b.roles, (r) => !!ROLE_INFO[r]) ?? prev?.roles ?? [],
    risk,
    askFirst: b.askFirst === undefined ? (prev?.askFirst ?? residency === 'cloud') : !!b.askFirst,
    timeoutS,
    description: (b.description === undefined ? prev?.description : str(b.description, 400)) || '',
    token: b.token === undefined ? undefined : b.token === null || b.token === '' ? null : str(b.token, 4000),
  } as const;
}

export function agentRoutes() {
  const r = new Hono<AppEnv>();
  r.use('*', requirePerm('admin'));

  r.get('/', (c) =>
    c.json({
      agents: listAgents().map(view),
      allowLocal: config.agents.allowLocal,
      local: config.agents.local.map((d) => ({ id: d.id, name: d.name, description: d.description, command: [d.command.split('/').pop(), ...d.args.map((x) => x.split('/').pop())].join(' '), added: listAgents().some((a) => a.config.localId === d.id), download: d.download || null, unpinned: unpinnedNpx(d), thisComputer: !!d.thisComputer })),
      desktop: config.desktop,
      egress: config.egress,
      desks: packDesks().map((d) => ({ id: d.id, name: d.name })),
      roles: Object.entries(ROLE_INFO).map(([id, x]) => ({ id, en: x.en, ar: x.ar })),
      templateVars: TEMPLATE_VARS,
      defaultTemplate: DEFAULT_TEMPLATE,
    }),
  );

  r.get('/presets', (c) => c.json({ presets: PRESETS }));

  r.post('/', async (c) => {
    try {
      const me = c.get('user');
      const b = await json(c);
      const a = readAgent(b);
      const saved = saveAgent({ ...a, enabled: false, createdBy: me.id });
      noteDownload(me.id, saved);
      changed(me.id, 'agents.added', saved.id, `Added outside agent ${saved.name} (${KIND_LABEL[saved.kind].en}, ${saved.residency}, up to ${saved.maxClass}).`, { kind: saved.kind, residency: saved.residency, maxClass: saved.maxClass, risk: saved.risk });
      return c.json({ agent: view(saved) });
    } catch (e) {
      return fail(c, e);
    }
  });

  r.put('/:id', async (c) => {
    try {
      const b = await json(c);
      const prev = getAgent(c.req.param('id'));
      if (!prev) return c.json({ error: 'No such agent.' }, 404);
      const a = readAgent(b, prev);
      const saved = saveAgent({ id: prev.id, ...a });
      if (saved.config.allowDownload !== prev.config.allowDownload) noteDownload(c.get('user').id, saved);
      refreshAgent(saved.id);
      const what = [a.token ? 'new token' : '', prev.maxClass !== saved.maxClass ? `data up to ${saved.maxClass}` : '', prev.risk !== saved.risk ? `risk ${saved.risk}` : ''].filter(Boolean).join(', ');
      changed(c.get('user').id, 'agents.updated', saved.id, `Updated outside agent ${saved.name}${what ? ` (${what})` : ''}.`, { maxClass: saved.maxClass, risk: saved.risk, desks: saved.desks, roles: saved.roles });
      return c.json({ agent: view(getAgent(saved.id)!) });
    } catch (e) {
      return fail(c, e);
    }
  });

  r.post('/:id/enable', async (c) => {
    const on = (await json(c)).enabled !== false;
    const a = getAgent(c.req.param('id'));
    if (!a) return c.json({ error: 'No such agent.' }, 404);
    setAgentState(a.id, { enabled: on });
    refreshAgent(a.id);
    changed(c.get('user').id, on ? 'agents.enabled' : 'agents.disabled', a.id, on ? `Switched on ${a.name}: Sullam's agent can now ask it.` : `Switched off ${a.name}.`);
    return c.json({ agent: view(getAgent(a.id)!) });
  });

  r.post('/:id/test', async (c) => {
    const a = getAgent(c.req.param('id'));
    if (!a) return c.json({ error: 'No such agent.' }, 404);
    const res = await testAgent(a, c.get('user'));
    changed(c.get('user').id, res.ok ? 'agents.tested' : 'agents.test_failed', a.id, res.ok ? `Tested ${a.name}: ${res.message}` : `Test of ${a.name} failed: ${res.message}`, { latencyMs: res.latencyMs });
    return c.json({ ...res, agent: view(getAgent(a.id)!) });
  });

  r.delete('/:id', (c) => {
    const a = getAgent(c.req.param('id'));
    if (!a) return c.json({ error: 'No such agent.' }, 404);
    deleteAgent(a.id);
    refreshAgent(a.id);
    changed(c.get('user').id, 'agents.removed', a.id, `Removed outside agent ${a.name}.`);
    return c.json({ ok: true });
  });

  return r;
}
