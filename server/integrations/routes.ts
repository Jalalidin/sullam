// /api/integrations (admin): what outside agents may do through /mcp and /a2a, the API tokens they
// use, and outside MCP servers whose tools Sullam's agent can use.
import { suggestionsFor } from './suggested.ts';
import { plainError } from '../errors.ts';
import { Hono, type Context } from 'hono';
import { config, DATA_CLASSES, classRank, type DataClass } from '../config.ts';
import { actStatus, freshBody, getUserById, newApiToken, requirePerm, type AppEnv } from '../auth.ts';
import { refuseAndRecord } from '../admin/access.ts';
import { RUNG_LABEL, type Risk } from '../policy.ts';
import { record } from '../ledger.ts';
import { notify } from '../notify.ts';
import { dropGrantsFor } from '../agent/always.ts';
import { publish } from '../events.ts';
import { FriendlyError } from '../providers/http.ts';
import { egressCheck } from './egress.ts';
import { exposedTools, MCP_VERSIONS } from './mcp.ts';
import { A2A_VERSION } from './a2a.ts';
import { publicBase } from './common.ts';
import { connectServer, decideTools, disconnectServer, grantFor, localConnectorsAllowed, localToolName, refreshServer, remoteRisk, startSignIn, toolReview, useSdk } from './mcpClient.ts';
import { forgetSignIn, signInState } from './mcpAuth.ts';
import { joinCommand, splitCommand } from './stdio.ts';
import {
  deleteServer,
  deleteToken,
  getPolicy,
  getServer,
  getTokenRow,
  listServers,
  listTokens,
  POLICY_RUNGS,
  saveServer,
  setPolicy,
  tokenHintFor,
  type ExposurePolicy,
  type McpServer,
} from './store.ts';

class BadRequest extends Error {}
const str = (v: any, max = 200) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
/** The body, and then the administrator asked about again (freshBody): a change acts on who they are when it arrives. */
const json = (c: Context) => freshBody(c as Context<AppEnv>);
const fail = (c: Context, e: unknown) => {
  const changed = actStatus(e);
  if (changed) return c.json({ error: (e as Error).message, error_ar: (e as { ar?: string }).ar }, changed);
  return c.json({ error: plainError(e, undefined, `${c.req.method} ${c.req.path}`) }, e instanceof BadRequest || e instanceof FriendlyError ? 400 : 500);
};

const TOKEN_SCOPES = ['mcp', 'a2a'];
const RISKS: Risk[] = ['read', 'draft', 'write', 'external'];
const BAD_HEADERS = new Set(['host', 'content-length', 'content-type', 'accept', 'connection', 'transfer-encoding', 'mcp-session-id', 'mcp-protocol-version']);

function changed(actor: string, action: string, subject: string, summary: string, data: any = {}) {
  record({ actor, actorType: 'user', action, subject, summary, data });
  publish('global', 'integrations.changed', { action, subject });
}

const ON_THIS_COMPUTER = 'Runs on this computer';

/** A server's tools by every name a grant may be stored under: their names before and after a change, and their identity. */
const serverGrants = (prev: McpServer, saved: McpServer) => [...prev.tools, ...saved.tools].flatMap((t) => [localToolName(prev, t.name), localToolName(saved, t.name), grantFor(saved, t.name)]);

/** Never sends tokens, header values or environment values to the browser. */
function serverView(s: McpServer) {
  const local = s.transport === 'stdio';
  // Tools the server changed or added since they were approved wait for an administrator (#28).
  const { offered, held } = toolReview(s);
  return {
    id: s.id,
    name: s.name,
    transport: s.transport,
    url: s.url,
    command: local ? joinCommand([s.command, ...s.args]) : '',
    envNames: s.envNames,
    host: local ? ON_THIS_COMPUTER : egressCheck(s.url).host,
    egress: local ? { ok: localConnectorsAllowed(), host: '', reason: localConnectorsAllowed() ? ON_THIS_COMPUTER : 'Connectors that run on this computer are switched off here.' } : egressCheck(s.url),
    enabled: s.enabled,
    status: s.status,
    // Signing in (OAuth): who signed in and when; never a token. Only for outside servers on the library.
    signIn: !local && useSdk() ? { ...signInState(s.id), needed: s.status?.signIn === 'needed' } : null,
    riskDefault: s.riskDefault,
    maxClass: s.maxClass,
    hasToken: s.hasToken,
    tokenHint: tokenHintFor(s.id),
    headerNames: Object.keys(s.headers || {}),
    tools: s.tools.filter((t) => offered.has(t.name)).map((t) => ({ name: t.name, localName: localToolName(s, t.name), title: t.title || t.annotations?.title || t.name, description: t.description || '', risk: remoteRisk(s, t) })),
    review: held.map(({ hash: _hash, ...h }) => ({ ...h, title: h.after.title || h.name, localName: localToolName(s, h.name) })),
    createdAt: s.createdAt,
    updatedAt: s.updatedAt,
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

/** Environment variables for a local connector: NAME → value. Values are sealed when saved. */
function readEnv(v: any): Record<string, string> | null | undefined {
  if (v === undefined) return undefined;
  if (v === null) return null;
  if (typeof v !== 'object' || Array.isArray(v)) throw new BadRequest('env must be an object of NAME → value.');
  const out: Record<string, string> = {};
  for (const [k, val] of Object.entries(v).slice(0, 40)) {
    const name = k.trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]{0,100}$/.test(name)) throw new BadRequest(`"${k}" is not a variable name.`);
    out[name] = String(val ?? '').slice(0, 4000);
  }
  return out;
}

/** A local connector: one command line (split like a terminal would, without running a shell) or command + args. */
function readLocal(body: any, prev?: McpServer) {
  if (!localConnectorsAllowed()) throw new BadRequest('Connectors that run on this computer are available in the Sullam desktop app.');
  const name = str(body.name, 60) || prev?.name || '';
  if (!name) throw new BadRequest('Give the connector a name.');
  let parts: string[];
  try {
    parts =
      Array.isArray(body.args) && typeof body.command === 'string'
        ? [str(body.command, 1000), ...body.args.slice(0, 60).map((a: any) => String(a ?? '').slice(0, 2000))]
        : typeof body.command === 'string' && body.command.trim()
        ? splitCommand(body.command.trim().slice(0, 8000))
        : prev
        ? [prev.command, ...prev.args]
        : [];
  } catch (e) {
    throw new BadRequest((e as Error).message);
  }
  if (!parts[0]) throw new BadRequest('Enter the command that starts the connector, e.g. npx -y <package>.');
  const riskDefault = body.riskDefault === undefined ? prev?.riskDefault : (body.riskDefault as Risk);
  if (riskDefault && !RISKS.includes(riskDefault)) throw new BadRequest('riskDefault must be read, draft, write or external.');
  return { name, url: '', transport: 'stdio' as const, command: parts[0], args: parts.slice(1), env: readEnv(body.env), riskDefault, maxClass: readClass(body, prev), token: null };
}

/** The most sensitive class the server may receive: Internal unless an administrator raises it. */
function readClass(body: any, prev?: McpServer): DataClass {
  const v = body.maxClass === undefined ? prev?.maxClass || 'internal' : body.maxClass;
  if (!DATA_CLASSES.includes(v)) throw new BadRequest('maxClass must be public, internal or confidential.');
  // As for outside agents: Secret material never leaves Sullam through an integration.
  if (classRank(v) > classRank('confidential')) throw new BadRequest('Secret material never leaves Sullam through an integration, so a server can be cleared for Confidential at most.');
  return v;
}

function readServer(body: any, prev?: McpServer) {
  if (body.transport === 'stdio' || (body.transport === undefined && prev?.transport === 'stdio')) return readLocal(body, prev);
  const name = str(body.name, 60) || prev?.name || '';
  const url = str(body.url, 500) || prev?.url || '';
  if (!name) throw new BadRequest('Give the server a name.');
  if (!url) throw new BadRequest('Enter the server address.');
  const v = egressCheck(url);
  if (!v.ok) throw new BadRequest(v.reason);
  const riskDefault = body.riskDefault === undefined ? prev?.riskDefault : (body.riskDefault as Risk);
  if (riskDefault && !RISKS.includes(riskDefault)) throw new BadRequest('riskDefault must be read, draft, write or external.');
  const token = body.token === undefined ? undefined : body.token === null || body.token === '' ? null : str(body.token, 4000);
  return { name, url, transport: 'http' as const, riskDefault, maxClass: readClass(body, prev), token, headers: readHeaders(body.headers) };
}

const whereText = (s: McpServer) => {
  if (s.transport !== 'stdio') return egressCheck(s.url).host;
  const cmd = joinCommand([s.command, ...s.args]);
  return `on this computer: ${cmd.length > 160 ? cmd.slice(0, 159) + '…' : cmd}`;
};

export function integrationRoutes() {
  const r = new Hono<AppEnv>();
  r.use('*', requirePerm('admin'));

  r.get('/info', (c) => {
    const me = c.get('user');
    const policy = getPolicy();
    const base = publicBase();
    return c.json({
      mcpUrl: `${base}/mcp`,
      a2aUrl: `${base}/a2a`,
      cardUrl: `${base}/.well-known/agent-card.json`,
      mcpVersions: [...MCP_VERSIONS],
      a2aVersion: A2A_VERSION,
      egress: config.egress,
      policy,
      rungs: POLICY_RUNGS.map((id) => ({ id, ...RUNG_LABEL[id] })),
      classes: DATA_CLASSES.filter((d) => classRank(d) <= classRank('confidential')),
      tools: exposedTools(me, policy).map(({ name, title, description, risk, decision, reason, builtin }) => ({ name, title, description, risk, decision, reason, builtin })),
    });
  });

  r.put('/policy', async (c) => {
    try {
      const b = await json(c);
      const patch: Partial<ExposurePolicy> = {};
      if (b.enabled !== undefined) patch.enabled = !!b.enabled;
      if (b.a2a !== undefined) patch.a2a = !!b.a2a;
      if (b.rung !== undefined) {
        if (!POLICY_RUNGS.includes(b.rung)) throw new BadRequest('Outside agents can work at Watch, Suggest or Draft, never Act.');
        patch.rung = b.rung;
      }
      if (b.maxClass !== undefined) {
        if (!DATA_CLASSES.includes(b.maxClass) || classRank(b.maxClass) > classRank('confidential')) throw new BadRequest('Outside agents can see at most Confidential.');
        patch.maxClass = b.maxClass as DataClass;
      }
      const next = setPolicy(patch);
      changed(
        c.get('user').id,
        'integrations.policy.changed',
        'mcp_policy',
        `Outside agents: ${next.enabled ? `on at ${RUNG_LABEL[next.rung].en}, up to ${next.maxClass}` : 'off'}; A2A ${next.a2a && next.enabled ? 'on' : 'off'}.`,
        next,
      );
      return c.json({ policy: next });
    } catch (e) {
      return fail(c, e);
    }
  });

  // ---- API tokens
  r.get('/tokens', (c) => c.json({ tokens: listTokens(), scopes: TOKEN_SCOPES }));

  r.post('/tokens', async (c) => {
    try {
      const me = c.get('user');
      const b = await json(c);
      const name = str(b.name, 60);
      if (!name) throw new BadRequest('Name the token after the tool that will use it, e.g. "Aisha’s IDE".');
      const scopes: string[] = Array.isArray(b.scopes) ? [...new Set<string>(b.scopes.map(String))] : ['mcp'];
      if (!scopes.length || scopes.some((s) => !TOKEN_SCOPES.includes(s))) throw new BadRequest('Scopes must be mcp and/or a2a.');
      const owner = getUserById(str(b.userId, 80) || me.id);
      if (!owner) throw new BadRequest('No such person.');
      // A token acts as its person, so it is made only for someone the administrator may act on.
      const above = refuseAndRecord(me, owner, 'create an API token acting as');
      if (above) return c.json(above, 403);
      const { id, token } = newApiToken(owner.id, name, scopes);
      changed(me.id, 'integrations.token.created', id, `Created API token "${name}" acting as ${owner.name} (${scopes.join(', ')}).`, { owner: owner.id, scopes });
      // The person it acts as hears of it, and finds it under Settings → General, where they may end it (#202).
      if (owner.id !== me.id) {
        const ar = owner.locale === 'ar';
        notify(owner.id, {
          kind: 'info',
          title: ar ? `أنشأ ${me.name_ar || me.name} رمز API يعمل باسمكم` : `${me.name} made an API token that acts as you`,
          body: ar ? `«${name}». تجدونه في الإعدادات ← عام، ويمكنكم إنهاؤه هناك.` : `"${name}". You find it under Settings → General, where you can end it.`,
          href: '#/settings/general',
        });
      }
      return c.json({ id, token, token_shown_once: true, tokens: listTokens() });
    } catch (e) {
      return fail(c, e);
    }
  });

  r.delete('/tokens/:id', (c) => {
    const row = getTokenRow(c.req.param('id'));
    if (!row) return c.json({ error: 'No such token.' }, 404);
    deleteToken(row.id);
    changed(c.get('user').id, 'integrations.token.revoked', row.id, `Revoked API token "${row.name}".`);
    return c.json({ ok: true, tokens: listTokens() });
  });

  // ---- outside MCP servers
  r.get('/servers', (c) => c.json({ servers: listServers().map(serverView), egress: config.egress, local: localConnectorsAllowed() }));

  r.get('/egress', (c) => c.json(egressCheck(c.req.query('url'))));
  // Suggested connectors (stage 12): one click fills the form; the person saves and signs in.
  r.get('/suggested', (c) => c.json({ suggested: suggestionsFor(listServers().map((s) => s.url || '').filter(Boolean)) }));

  r.post('/servers', async (c) => {
    try {
      const me = c.get('user');
      const s = readServer(await json(c));
      const saved = saveServer({ ...s, riskDefault: s.riskDefault || (s.transport === 'stdio' ? 'write' : 'external'), createdBy: me.id });
      changed(me.id, 'integrations.mcp_server.added', saved.id, `Added ${saved.transport === 'stdio' ? 'connector' : 'outside MCP server'} ${saved.name} (${whereText(saved)}).`, { url: saved.url || undefined, command: saved.transport === 'stdio' ? serverView(saved).command : undefined, env: saved.envNames, riskDefault: saved.riskDefault, maxClass: saved.maxClass });
      return c.json({ server: serverView(saved) });
    } catch (e) {
      return fail(c, e);
    }
  });

  r.put('/servers/:id', async (c) => {
    try {
      const b = await json(c);
      const prev = getServer(c.req.param('id'));
      if (!prev) return c.json({ error: 'No such server.' }, 404);
      const s = readServer(b, prev);
      const saved = saveServer({ id: prev.id, ...s });
      // A risk raised takes away the "Always allow" people gave its tools at the lower one (#434): they are
      // asked again, and a tool now rated "sends outside" asks every time.
      const raised = RISKS.indexOf(saved.riskDefault || 'external') > RISKS.indexOf(prev.riskDefault || 'external');
      // A new address (or program, for a connector on this computer) is another server (#130): what people
      // allowed on the old one does not carry over. A new name is the same server, and keeps it.
      const moved = prev.transport === 'stdio' ? prev.command !== saved.command || JSON.stringify(prev.args || []) !== JSON.stringify(saved.args || []) : prev.url !== saved.url;
      const people = raised || moved ? dropGrantsFor(serverGrants(prev, saved), grantFor(saved, '')) : [];
      refreshServer(saved.id);
      const gone = people.length ? ` Took back "Always allow" on its tools from ${people.length} ${people.length === 1 ? 'person' : 'people'}.` : '';
      const cleared = saved.maxClass !== prev.maxClass ? ` (cleared for ${prev.maxClass} → ${saved.maxClass})` : '';
      changed(c.get('user').id, 'integrations.mcp_server.updated', saved.id, `Updated ${saved.transport === 'stdio' ? 'connector' : 'outside MCP server'} ${saved.name}${s.token ? ' (new token)' : ''}${moved ? ` (new address: ${whereText(saved)})` : ''}${raised ? ` (risk ${prev.riskDefault} → ${saved.riskDefault})` : ''}${cleared}.${gone}`, { url: saved.url || undefined, command: saved.transport === 'stdio' ? serverView(saved).command : undefined, env: saved.envNames, riskDefault: saved.riskDefault, ...(raised ? { riskBefore: prev.riskDefault } : {}), ...(moved ? { moved: true } : {}), ...(raised || moved ? { grantsTakenFrom: people.length } : {}) });
      return c.json({ server: serverView(getServer(saved.id)!), grantsTakenFrom: people.length });
    } catch (e) {
      return fail(c, e);
    }
  });

  r.delete('/servers/:id', async (c) => {
    const s = getServer(c.req.param('id'));
    if (!s) return c.json({ error: 'No such server.' }, 404);
    await disconnectServer(s.id);
    forgetSignIn(s.id);
    // What people allowed on its tools goes with it (#130).
    const people = dropGrantsFor(serverGrants(s, s), grantFor(s, ''));
    deleteServer(s.id);
    const gone = people.length ? ` Took back "Always allow" on its tools from ${people.length} ${people.length === 1 ? 'person' : 'people'}.` : '';
    changed(c.get('user').id, 'integrations.mcp_server.removed', s.id, `Removed ${s.transport === 'stdio' ? 'connector' : 'outside MCP server'} ${s.name} and its tools.${gone}`, { grantsTakenFrom: people.length });
    return c.json({ ok: true, grantsTakenFrom: people.length });
  });

  r.post('/servers/:id/connect', async (c) => {
    try {
      const s = await connectServer(c.req.param('id'));
      const ok = !!s.status?.ok;
      const v = serverView(s);
      const waiting = v.review.filter((h) => !h.declined).length;
      changed(
        c.get('user').id,
        ok ? 'integrations.mcp_server.connected' : 'integrations.mcp_server.failed',
        s.id,
        ok ? `Connected ${s.name}: ${v.tools.length} tools now available to the agent${waiting ? `; ${waiting} wait for approval` : ''}.` : `Could not connect ${s.name}: ${s.status?.message}`,
        { tools: s.tools.map((t) => t.name), status: s.status },
      );
      return c.json({ ok, server: v });
    } catch (e) {
      return fail(c, e);
    }
  });

  // Tools a server changed or added since they were approved (#28): an administrator approves or declines them.
  r.post('/servers/:id/tools/review', async (c) => {
    try {
      const body = await json(c);
      const s = getServer(c.req.param('id'));
      if (!s) return c.json({ error: 'No such server.' }, 404);
      const names = Array.isArray(body.names) ? body.names.filter((n: unknown): n is string => typeof n === 'string').slice(0, 200) : [];
      if (!names.length) throw new BadRequest('names must list the tools to decide.');
      if (body.decision !== 'approve' && body.decision !== 'decline') throw new BadRequest('decision must be approve or decline.');
      const { done, grantsTaken } = decideTools(s.id, names, body.decision);
      if (!done.length) throw new BadRequest('None of these tools waits for approval.');
      const list = done.map((h) => h.name).join(', ');
      const gone = grantsTaken ? ` Took back "Always allow" on the old version from ${grantsTaken} ${grantsTaken === 1 ? 'person' : 'people'}.` : '';
      changed(
        c.get('user').id,
        body.decision === 'approve' ? 'integrations.mcp_tool_approved' : 'integrations.mcp_tool_declined',
        s.id,
        body.decision === 'approve'
          ? `Approved ${done.length} tool${done.length === 1 ? '' : 's'} from ${s.name} as ${done.length === 1 ? 'it' : 'they'} now ${done.length === 1 ? 'is' : 'are'}: ${list}.${gone}`
          : `Declined ${done.length} tool${done.length === 1 ? '' : 's'} from ${s.name}: ${list}. ${done.length === 1 ? 'It stays' : 'They stay'} off until ${s.name} changes ${done.length === 1 ? 'it' : 'them'} again.`,
        { tools: done.map((h) => ({ name: h.name, kind: h.kind, changes: h.changes, markers: h.markers })), grantsTakenFrom: grantsTaken },
      );
      return c.json({ ok: true, server: serverView(getServer(s.id)!), grantsTaken });
    } catch (e) {
      return fail(c, e);
    }
  });

  // Sign in to a server that asks for it: the address to open in the browser. The return comes to
  // /oauth/mcp/callback, which connects the server.
  r.post('/servers/:id/signin', async (c) => {
    const s = getServer(c.req.param('id'));
    if (!s) return c.json({ error: 'No such server.' }, 404);
    try {
      const url = await startSignIn(s.id, c.get('user').id);
      changed(c.get('user').id, 'integrations.mcp_server.signin_started', s.id, `Started signing in to ${s.name}.`, { host: egressCheck(s.url).host });
      return c.json({ url, server: serverView(getServer(s.id)!) });
    } catch (e) {
      return fail(c, e);
    }
  });

  r.post('/servers/:id/signout', async (c) => {
    const s = getServer(c.req.param('id'));
    if (!s) return c.json({ error: 'No such server.' }, 404);
    await disconnectServer(s.id);
    forgetSignIn(s.id);
    changed(c.get('user').id, 'integrations.mcp_server.signed_out', s.id, `Signed out of ${s.name}; Sullam forgot its sign-in and disconnected it.`);
    return c.json({ ok: true, server: serverView(getServer(s.id)!) });
  });

  r.post('/servers/:id/disconnect', async (c) => {
    const s = getServer(c.req.param('id'));
    if (!s) return c.json({ error: 'No such server.' }, 404);
    await disconnectServer(s.id);
    changed(c.get('user').id, 'integrations.mcp_server.disconnected', s.id, `Disconnected ${s.name}; its tools are no longer available.`);
    return c.json({ ok: true, server: serverView(getServer(s.id)!) });
  });

  return r;
}
