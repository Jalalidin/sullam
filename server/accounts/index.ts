// Accounts feature: "Continue with ChatGPT" (a person's own ChatGPT plan) and the AI tools already
// installed on this computer (desktop app only). Each person's choices stay theirs: plan use is a
// personal model capped at Internal data, and tools on the computer keep their own sign-in.
import { plainError } from '../errors.ts';
import { Hono } from 'hono';
import type { Feature } from '../feature.ts';
import { requireUser, type AppEnv } from '../auth.ts';
import { config } from '../config.ts';
import { can } from '../policy.ts';
import { record } from '../ledger.ts';
import { publish } from '../events.ts';
import { PERSONAL_CEILING, registerAdapter, deleteConnection, getConnection, listConnections, listPersonalAliases, saveAlias, saveConnection } from '../providers/store.ts';
import { getModelsPolicy, testConnection } from '../providers/service.ts';
import { TOOL_DRIVERS, startToolSignIn, toolDriver, toolModels, toolSignInState, toolStatus, type ToolDriver, type ToolStatus } from '../providers/cli.ts';
import { listAgents } from '../agents/store.ts';
import { AGENT_NAME, USAGE_URL, callbackUri, chatgptPlanAdapter, finishSignIn, getAttempt, hostId, signOut, startSignIn } from './chatgpt.ts';

registerAdapter(chatgptPlanAdapter);

const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);

/** The page the system browser shows after ChatGPT sends the person back. No script: the CSP allows none inline. */
function callbackPage(ok: boolean, message: string) {
  const back = config.desktop ? `<a class="btn" href="sullam://open?to=%2Fadmin%2Fme">Return to Sullam · العودة إلى سُلّم</a>` : '';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Sullam · ChatGPT</title>
<style>
:root{color-scheme:light dark;--ink:#191919;--ink2:#666666;--paper:#fbfbfb;--card:#fff;--line:#e0e0e0;--ok:#191919;--bad:#b32322}
@media (prefers-color-scheme:dark){:root{--ink:#eeeeee;--ink2:#a0a0a0;--paper:#191919;--card:#1f1f1f;--line:#303030}}
body{margin:0;min-height:100vh;display:grid;place-items:center;background:var(--paper);color:var(--ink);font:15px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}
.card{width:min(440px,calc(100vw - 32px));background:var(--card);border:1px solid var(--line);border-radius:18px;padding:28px 28px 24px;box-shadow:0 12px 40px rgba(0,0,0,.08)}
.mark{width:40px;height:40px;border-radius:11px;display:grid;place-items:center;background:${ok ? 'var(--ok)' : 'var(--bad)'};color:#fff;font-size:20px;font-weight:700}
h1{font-size:19px;margin:16px 0 6px}p{margin:0;color:var(--ink2)}.ar{direction:rtl;margin-top:10px}
.btn{display:inline-block;margin-top:20px;padding:10px 16px;border-radius:10px;background:var(--ink);color:var(--paper);text-decoration:none;font-weight:600}
small{display:block;margin-top:14px;color:var(--ink2)}
</style></head><body><main class="card"><div class="mark">${ok ? '✓' : '!'}</div>
<h1>${ok ? 'You can close this tab' : 'ChatGPT sign-in did not finish'}</h1><p>${esc(message)}</p>
<p class="ar">${ok ? 'يمكنك إغلاق هذه الصفحة والعودة إلى سُلّم.' : 'لم يكتمل تسجيل الدخول بحساب ChatGPT. ابدأ من جديد من سُلّم.'}</p>
${back}<small>Sullam keeps your ChatGPT tokens on this computer, encrypted. Manage the app’s use of your plan at chatgpt.com/settings/usage.</small></main></body></html>`;
}

const planAllowed = () => {
  const p = getModelsPolicy();
  return p.personalKeys && p.planSignIn;
};

function accountView(c: any) {
  return {
    id: c.id,
    email: c.extra?.email || '',
    model: c.extra?.model || '',
    plan: c.extra?.plan === true,
    signedIn: !!c.hasKey,
    needsSignIn: !!c.extra?.needsSignIn,
    signedOut: !!c.extra?.signedOut,
    welcomed: c.extra?.welcomed === true,
    enabled: c.enabled,
  };
}

const planConn = (userId: string, tool: string) => listConnections(false, userId).find((x) => x.kind === 'cli-plan' && x.extra?.tool === tool);

/** One provider tool as My AI accounts shows it: installed, signed in, and whether this person uses it as a model. */
async function toolView(d: ToolDriver, userId: string, fresh = false) {
  const s = await toolStatus(d.id, fresh);
  const c = planConn(userId, d.id);
  // Asked from the tool only when it is there and signed in; the built-in list otherwise.
  const offered = s.installed && s.signedIn !== false ? await toolModels(d.id) : { models: d.models, defaultModel: d.defaultModel };
  return {
    id: d.id,
    name: d.name,
    vendor: d.vendor,
    plan: d.plan,
    verified: d.verified,
    signInCommand: [d.bins[0], ...d.signIn].join(' '),
    canSignIn: d.signIn.length > 0,
    models: offered.models,
    defaultModel: offered.defaultModel,
    installed: s.installed,
    signedIn: s.signedIn,
    account: s.account,
    planName: s.plan,
    version: s.version,
    detail: s.detail,
    signIn: toolSignInState(d.id),
    connection: c ? { id: c.id, model: c.extra?.model || offered.defaultModel, enabled: c.enabled, status: c.status || null } : null,
  };
}

/**
 * Starts (or refreshes) using a signed-in tool as this person's models: one connection, and one model
 * in the Ask box for each model the tool offers, the chosen one first. Then asks for one real answer.
 */
async function connectTool(u: { id: string; name: string }, d: ToolDriver, s: ToolStatus, wanted?: string) {
  const offered = await toolModels(d.id);
  const prev = planConn(u.id, d.id);
  const kept = typeof prev?.extra?.model === 'string' && offered.models.some((m) => m.id === prev.extra!.model) ? (prev.extra!.model as string) : '';
  const model = wanted || kept || offered.defaultModel;
  const conn = saveConnection({
    ...(prev || {}),
    id: prev?.id,
    kind: 'cli-plan',
    name: d.plan,
    baseUrl: d.host,
    residency: 'global-cloud',
    maxClass: PERSONAL_CEILING,
    enabled: true,
    owner: u.id,
    // Pictures reach the model only through a tool that takes them with a message (Claude Code, stage 7F).
    extra: { ...(prev?.extra || {}), tool: d.id, model, account: s.account || '', vision: !!d.pictures },
  });
  const mine = listPersonalAliases(u.id).filter((a) => a.connectionId === conn.id);
  let aliasId = '';
  for (const id of [model, ...offered.models.map((m) => m.id).filter((id) => id !== model)]) {
    const name = `${d.plan} · ${offered.models.find((m) => m.id === id)?.label || id}`;
    const had = mine.find((a) => a.model === id);
    const a = had ? saveAlias({ ...had, name }) : saveAlias({ name, purpose: 'agent', connectionId: conn.id, model: id, maxClass: PERSONAL_CEILING, owner: u.id });
    if (id === model) aliasId = a.id;
  }
  if (!prev) record({ actor: u.id, actorType: 'user', action: 'models.personal.added', subject: conn.id, summary: `${u.name} started using their ${d.plan} through ${d.name} on this computer (up to ${PERSONAL_CEILING} data).`, data: { kind: 'cli-plan', tool: d.id, model } });
  // One real answer, so the card can say "working" or show the tool's own reason.
  const test = await testConnection(getConnection(conn.id)!, model, { tools: false });
  return { ok: test.ok, error: test.error || '', latencyMs: test.latencyMs ?? null, aliasId, model, added: !prev, connectionId: conn.id };
}

function routes() {
  const r = new Hono<AppEnv>();
  r.use('*', requireUser);

  // ---- a plan through the provider's own tool on this computer --------------------
  r.get('/tools', async (c) => {
    const u = c.get('user');
    if (!planAllowed()) return c.json({ allowed: false, tools: [] });
    const fresh = c.req.query('fresh') === '1';
    return c.json({ allowed: true, tools: await Promise.all(TOOL_DRIVERS.map((d) => toolView(d, u.id, fresh))) });
  });

  r.post('/tools/:id/signin', async (c) => {
    const d = toolDriver(c.req.param('id'));
    if (!d) return c.json({ error: 'Not found.' }, 404);
    if (!planAllowed()) return c.json({ error: 'Using a subscription is turned off here. Ask your administrator.' }, 403);
    const res = startToolSignIn(d.id);
    if (!res.started) return c.json({ error: res.message }, 400);
    const u = c.get('user');
    record({ actor: u.id, actorType: 'user', action: 'models.personal.tool_signin_started', subject: d.id, summary: `${u.name} started signing in to ${d.name} on this computer.` });
    return c.json({ ok: true });
  });

  r.post('/tools/:id/use', async (c) => {
    const u = c.get('user');
    const d = toolDriver(c.req.param('id'));
    if (!d) return c.json({ error: 'Not found.' }, 404);
    if (!planAllowed()) return c.json({ error: 'Using a subscription is turned off here. Ask your administrator.' }, 403);
    const body = await c.req.json().catch(() => ({}));
    const s = await toolStatus(d.id, true);
    if (!s.installed) return c.json({ error: `${d.name} is not installed on this computer.` }, 400);
    if (s.signedIn === false) return c.json({ error: `${d.name} is signed out. Sign in first.` }, 400);
    const wanted = typeof body.model === 'string' && body.model.trim() ? body.model.trim().slice(0, 120) : undefined;
    const res = await connectTool(u, d, s, wanted);
    publish(`user:${u.id}`, 'models.changed', { action: res.added ? 'personal.added' : 'personal.updated' });
    return c.json({ ok: res.ok, error: res.error, latencyMs: res.latencyMs, aliasId: res.aliasId, tool: await toolView(d, u.id) });
  });

  // Every tool that is installed and signed in on this computer, in one step. Nothing is signed in or
  // installed here: a tool that is missing or signed out is simply left out of the answer.
  r.post('/tools/use-ready', async (c) => {
    const u = c.get('user');
    if (!planAllowed()) return c.json({ error: 'Using a subscription is turned off here. Ask your administrator.' }, 403);
    const checked = await Promise.all(TOOL_DRIVERS.filter((x) => x.verified).map(async (d) => ({ d, s: await toolStatus(d.id, true) })));
    const ready = checked.filter(({ s }) => s.installed && s.signedIn === true);
    if (!ready.length) return c.json({ error: 'No signed-in AI tool was found on this computer.' }, 400);
    type Result = { id: string; name: string; plan: string; ok: boolean; error?: string; latencyMs: number | null; aliasId: string };
    const done: Result[] = [];
    const runs = ready.map(async ({ d, s }): Promise<Result> => {
      const res = await connectTool(u, d, s).catch((e) => ({ ok: false, error: plainError(e, undefined, 'connect tool'), latencyMs: null, aliasId: '', model: '', added: false, connectionId: '' }));
      // A tool that could not answer is not left behind as models that fail; My AI accounts can add it again.
      if (!res.ok && res.added && res.connectionId) deleteConnection(res.connectionId);
      const r = { id: d.id, name: d.name, plan: d.plan, ok: res.ok, error: res.error, latencyMs: res.latencyMs, aliasId: res.aliasId };
      done.push(r);
      return r;
    });
    // The person can start as soon as the first tool in the usual order has really answered (or every
    // one before it failed). The slower ones join when their own first answer arrives, and the model list
    // refreshes then.
    let first: Result | undefined;
    for (const p of runs) if ((first = await p).ok) break;
    const results = [...done];
    const pending = ready.filter(({ d }) => !results.some((x) => x.id === d.id)).map(({ d }) => ({ id: d.id, name: d.name, plan: d.plan }));
    publish(`user:${u.id}`, 'models.changed', { action: 'personal.added' });
    if (pending.length) void Promise.all(runs).then(() => publish(`user:${u.id}`, 'models.changed', { action: 'personal.added' }));
    // The model a new chat starts with: the first tool that really answered.
    return c.json({ ok: !!first?.ok, aliasId: first?.ok ? first.aliasId : '', results, pending });
  });

  r.delete('/tools/:id', (c) => {
    const u = c.get('user');
    const d = toolDriver(c.req.param('id'));
    const conn = d ? planConn(u.id, d.id) : undefined;
    if (!d || !conn) return c.json({ error: 'Not found.' }, 404);
    deleteConnection(conn.id);
    // The tool stays signed in for the person's other work; Sullam only stops using it.
    record({ actor: u.id, actorType: 'user', action: 'models.personal.removed', subject: conn.id, summary: `${u.name} stopped using their ${d.plan} in Sullam. ${d.name} itself stays signed in on this computer.` });
    publish(`user:${u.id}`, 'models.changed', { action: 'personal.removed' });
    return c.json({ ok: true });
  });

  r.get('/', (c) => {
    const u = c.get('user');
    const agents = listAgents();
    return c.json({
      desktop: config.desktop,
      plan: { allowed: planAllowed(), usageUrl: USAGE_URL, agentName: AGENT_NAME, callback: callbackUri() },
      chatgpt: listConnections(false, u.id)
        .filter((x) => x.kind === 'chatgpt-plan')
        .map(accountView),
      thisComputer: config.agents.local
        .filter((d) => d.thisComputer)
        .map((d) => {
          const a = agents.find((x) => x.kind === 'acp' && x.config.localId === d.id);
          // A tool whose adapter npx must download first says which package and version, so the
          // person agrees to that exact download before Sullam starts it.
          const download = d.download ? { ...d.download, allowed: !!a && a.config.allowDownload === `${d.download.package}@${d.download.version}` } : null;
          return { id: d.id, name: d.name, description: d.description, signIn: d.signIn || '', download, agent: a ? { id: a.id, enabled: a.enabled, ok: a.status?.ok ?? null, message: a.status?.message || '' } : null };
        }),
      canManageAgents: can(u, 'admin'),
    });
  });

  r.post('/chatgpt/start', async (c) => {
    const u = c.get('user');
    if (!planAllowed()) return c.json({ error: 'Signing in with a ChatGPT plan is turned off here. Ask your administrator.' }, 403);
    const body = await c.req.json().catch(() => ({}));
    const existing = body.connectionId ? getConnection(String(body.connectionId)) : null;
    if (body.connectionId && (!existing || existing.owner !== u.id || existing.kind !== 'chatgpt-plan')) return c.json({ error: 'Not found.' }, 404);
    try {
      return c.json(startSignIn(u.id, existing));
    } catch (e) {
      return c.json({ error: plainError(e, undefined, 'account sign-in') }, 400);
    }
  });

  r.get('/chatgpt/attempt/:state', (c) => {
    const a = getAttempt(c.req.param('state'), c.get('user').id);
    if (!a) return c.json({ status: 'expired' });
    return c.json({ status: a.status, message: a.message || '', result: a.result || null });
  });

  r.post('/chatgpt/:id/welcomed', (c) => {
    const conn = getConnection(c.req.param('id'));
    if (!conn || conn.owner !== c.get('user').id || conn.kind !== 'chatgpt-plan') return c.json({ error: 'Not found.' }, 404);
    // Changes only the "seen the welcome" flag; the tokens are kept as they are.
    saveConnection({ ...conn, extra: { ...(conn.extra || {}), welcomed: true } });
    return c.json({ ok: true });
  });

  r.post('/chatgpt/:id/signout', async (c) => {
    const u = c.get('user');
    const conn = getConnection(c.req.param('id'));
    if (!conn || conn.owner !== u.id || conn.kind !== 'chatgpt-plan') return c.json({ error: 'Not found.' }, 404);
    const res = await signOut(conn);
    record({ actor: u.id, actorType: 'user', action: 'models.personal.chatgpt_signed_out', subject: conn.id, summary: `${u.name} signed out of ChatGPT (${conn.extra?.email || 'account'})${res.revoked ? '' : '; OpenAI did not confirm the session was revoked'}.` });
    publish(`user:${u.id}`, 'models.changed', { action: 'personal.updated' });
    return c.json(res);
  });

  r.delete('/chatgpt/:id', async (c) => {
    const u = c.get('user');
    const conn = getConnection(c.req.param('id'));
    if (!conn || conn.owner !== u.id || conn.kind !== 'chatgpt-plan') return c.json({ error: 'Not found.' }, 404);
    const res = conn.apiKey ? await signOut(conn) : { revoked: true };
    deleteConnection(conn.id);
    record({ actor: u.id, actorType: 'user', action: 'models.personal.removed', subject: conn.id, summary: `${u.name} removed their ChatGPT account (${conn.extra?.email || 'account'}) from Sullam.` });
    publish(`user:${u.id}`, 'models.changed', { action: 'personal.removed' });
    return c.json(res);
  });

  return r;
}

export const feature: Feature = {
  id: 'accounts',
  register(api) {
    api.route('/accounts', routes());
  },
  start() {
    if (config.desktop) hostId();
  },
  mountRoot(app) {
    app.get('/auth/callback', async (c) => {
      const res = await finishSignIn(new URL(c.req.url).searchParams);
      return c.html(callbackPage(res.ok, res.message), res.ok ? 200 : 400);
    });
  },
};
