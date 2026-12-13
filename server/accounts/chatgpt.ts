// "Continue with ChatGPT": a person uses their own ChatGPT plan for their own work in Sullam, following
// OpenAI's Sign in with ChatGPT guide for locally hosted apps. Authorization Code with PKCE in the system
// browser, a loopback callback on 127.0.0.1, an ID token checked against OpenAI's keys, and the
// chatgpt.tokens.use.direct scope before any inference. Tokens are sealed in the person's connection row,
// refreshed one at a time and revoked on sign-out. Plan use is a personal account: capped at Internal data
// and never picked by automatic routing.
import crypto from 'node:crypto';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { config } from '../config.ts';
import { getSetting, setSetting } from '../db.ts';
import { record } from '../ledger.ts';
import { publish } from '../events.ts';
import { assertEgress, egressFetch, EgressError } from '../integrations/egress.ts';
import { FriendlyError, ProviderHttpError, guardStream, httpError } from '../providers/http.ts';
import { PLAN_ERRORS, planErrorCode, responsesStream, type WireOpts } from '../providers/openai.ts';
import { PERSONAL_CEILING, getConnection, listPersonalAliases, saveAlias, saveConnection } from '../providers/store.ts';
import type { Connection, ModelInfo, ProviderAdapter } from '../providers/types.ts';

export const ISSUER = 'https://auth.openai.com';
const AUTHORIZE = `${ISSUER}/api/accounts/authorize`;
const TOKEN = `${ISSUER}/api/accounts/oauth/token`;
const RESOURCE = 'https://api.openai.com/v1';
const PLAN_SCOPE = 'chatgpt.tokens.use.direct';
const SCOPES = `openid profile email offline_access resource.invoke ${PLAN_SCOPE}`;
const DYNAMIC = 'dynamic_agent_client';
export const AGENT_NAME = 'Sullam';
export const USAGE_URL = 'https://chatgpt.com/settings/usage';
const DEFAULT_MODEL = 'gpt-6.1-sol';

const jwks = createRemoteJWKSet(new URL(`${ISSUER}/.well-known/jwks.json`));
const b64url = (b: Buffer) => b.toString('base64url');
const random = () => b64url(crypto.randomBytes(32));

/** What is sealed in the connection row: the credential record from OpenAI's guide, plus our expiry time. */
export interface PlanCreds {
  email: string;
  issuer: string;
  subject: string;
  client_id: string;
  ext_agent_host_id: string;
  id_token: string;
  access_token: string;
  refresh_token: string;
  token_type: string;
  expires_at: number; // ms
  scopes: string[];
  saved_at: string;
}

/** One stable, opaque id for this installation, chosen before its first sign-in and kept for its lifetime. */
export function hostId(): string {
  let id = getSetting<string | null>('chatgpt_host_id', null);
  if (!id) {
    id = `urn:uuid:${crypto.randomUUID()}`;
    setSetting('chatgpt_host_id', id);
  }
  return id;
}

export const callbackUri = () => `http://127.0.0.1:${config.server.port}/auth/callback`;

// ---- sign-in attempts ----------------------------------------------------------

export interface Attempt {
  userId: string;
  verifier: string;
  nonce: string;
  clientId: string; // DYNAMIC for a new registration, else the account's issued id
  connectionId: string | null; // set when signing an existing account in again
  redirectUri: string;
  at: number;
  status: 'waiting' | 'done' | 'declined' | 'failed';
  message?: string;
  result?: { connectionId: string; email: string; first: boolean; plan: boolean };
}
const attempts = new Map<string, Attempt>();
const ATTEMPT_MS = 15 * 60_000;
function prune() {
  for (const [k, a] of attempts) if (Date.now() - a.at > ATTEMPT_MS) attempts.delete(k);
}
export const getAttempt = (state: string, userId: string) => {
  const a = attempts.get(state);
  return a && a.userId === userId ? a : undefined;
};

/** Builds the authorize URL for a new account, or for signing an existing one in again. */
export function startSignIn(userId: string, existing?: Connection | null): { url: string; state: string } {
  prune();
  assertEgress(AUTHORIZE);
  const verifier = random();
  const state = random();
  const nonce = random();
  const extra = existing?.extra || {};
  const clientId: string = existing && extra.clientId ? extra.clientId : DYNAMIC;
  const q = new URLSearchParams({
    client_id: clientId,
    response_type: 'code',
    redirect_uri: callbackUri(),
    scope: SCOPES,
    resource: RESOURCE,
    state,
    nonce,
    code_challenge_method: 'S256',
    code_challenge: b64url(crypto.createHash('sha256').update(verifier).digest()),
    ext_agent_host_id: hostId(),
  });
  if (clientId === DYNAMIC) q.set('agent_name_hint', AGENT_NAME);
  else {
    const old = readCreds(existing!);
    if (old?.id_token) q.set('id_token_hint', old.id_token);
    if (extra.email) q.set('login_hint', extra.email);
    // Turning plan use on after an earlier "no" asks for consent again; ordinary sign-ins do not.
    if (extra.plan === false) q.set('prompt', 'consent');
  }
  attempts.set(state, { userId, verifier, nonce, clientId, connectionId: existing?.id || null, redirectUri: callbackUri(), at: Date.now(), status: 'waiting' });
  return { url: `${AUTHORIZE}?${q}`, state };
}

async function tokenCall(form: Record<string, string>): Promise<any> {
  assertEgress(TOKEN);
  let res: Response;
  try {
    res = await egressFetch(TOKEN, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' }, body: new URLSearchParams(form), signal: AbortSignal.timeout(20_000) });
  } catch (e) {
    if (e instanceof EgressError) throw e;
    throw new FriendlyError(`Could not reach ChatGPT sign-in: ${(e as Error).message}`);
  }
  const text = await res.text();
  let j: any = null;
  try {
    j = JSON.parse(text);
  } catch {
    /* not JSON */
  }
  if (!res.ok) {
    const err = new FriendlyError(`ChatGPT sign-in refused the request (HTTP ${res.status}${j?.error ? `, ${j.error}` : ''}).`);
    (err as any).code = j?.error || '';
    (err as any).status = res.status;
    throw err;
  }
  return j || {};
}

/** The loopback callback. Returns the sentence shown on the page the system browser lands on. */
export async function finishSignIn(params: URLSearchParams): Promise<{ ok: boolean; message: string }> {
  const state = params.get('state') || '';
  const a = attempts.get(state);
  if (!a || a.status !== 'waiting' || Date.now() - a.at > ATTEMPT_MS) return { ok: false, message: 'This sign-in link has expired or was already used. Start again from Sullam.' };
  const fail = (status: Attempt['status'], message: string) => {
    a.status = status;
    a.message = message;
    publish(`user:${a.userId}`, 'accounts.chatgpt', { state, status });
    return { ok: false, message };
  };
  if (params.get('error')) return fail('declined', params.get('error') === 'access_denied' ? 'You did not allow Sullam to use your ChatGPT plan. Nothing was saved.' : `ChatGPT sign-in stopped: ${params.get('error')}.`);
  const code = params.get('code');
  if (!code) return fail('failed', 'ChatGPT did not send a sign-in code.');
  // A new registration receives its own client id; signing in again must come back with the same one.
  const returned = params.get('client_id');
  let clientId = a.clientId;
  if (clientId === DYNAMIC) {
    if (!returned || returned === DYNAMIC) return fail('failed', 'ChatGPT did not finish registering Sullam. Try again.');
    clientId = returned;
  } else if (returned && returned !== clientId) return fail('failed', 'ChatGPT answered for a different registration. Nothing was changed.');

  try {
    const t = await tokenCall({ grant_type: 'authorization_code', client_id: clientId, code, code_verifier: a.verifier, redirect_uri: a.redirectUri, resource: RESOURCE });
    if (!t.id_token || !t.access_token) return fail('failed', 'ChatGPT did not return the expected tokens.');
    const { payload } = await jwtVerify(t.id_token, jwks, { issuer: ISSUER, audience: clientId, clockTolerance: 5 });
    if (payload.nonce !== a.nonce) return fail('failed', 'The sign-in answer did not match this attempt. Nothing was saved.');
    const subject = String(payload.sub || '');
    const email = String(payload.email || '');
    const prev = a.connectionId ? getConnection(a.connectionId) : undefined;
    if (prev && prev.extra?.subject && prev.extra.subject !== subject) return fail('failed', `That was a different ChatGPT account than ${prev.extra.email || 'the one saved'}. Nothing was changed.`);
    const scopes = String(t.scope || '').split(/\s+/).filter(Boolean);
    const plan = scopes.includes(PLAN_SCOPE);
    const creds: PlanCreds = {
      email,
      issuer: ISSUER,
      subject,
      client_id: clientId,
      ext_agent_host_id: hostId(),
      id_token: t.id_token,
      access_token: t.access_token,
      refresh_token: t.refresh_token || '',
      token_type: t.token_type || 'Bearer',
      expires_at: Date.now() + (Number(t.expires_in) || 3600) * 1000,
      scopes,
      saved_at: new Date().toISOString(),
    };
    let model = prev?.extra?.model || DEFAULT_MODEL;
    if (plan && !prev) model = (await planModels(creds.access_token).catch(() => []))[0]?.id || model;
    const conn = saveConnection({
      id: prev?.id,
      kind: 'chatgpt-plan',
      name: `ChatGPT · ${email || 'account'}`,
      apiKey: JSON.stringify(creds),
      residency: 'global-cloud',
      maxClass: PERSONAL_CEILING,
      enabled: plan,
      owner: a.userId,
      extra: { ...(prev?.extra || {}), clientId, email, subject, plan, model, signedOut: false, needsSignIn: false, welcomed: prev?.extra?.welcomed === true },
    });
    if (!listPersonalAliases(a.userId).some((x) => x.connectionId === conn.id)) saveAlias({ name: `ChatGPT plan · ${model}`, purpose: 'agent', connectionId: conn.id, model, maxClass: PERSONAL_CEILING, owner: a.userId });
    a.status = 'done';
    a.result = { connectionId: conn.id, email, first: !prev?.extra?.welcomed && plan, plan };
    record({
      actor: a.userId,
      actorType: 'user',
      action: plan ? 'models.personal.chatgpt_plan' : 'models.personal.chatgpt_no_plan',
      subject: conn.id,
      summary: plan ? `Signed in with ChatGPT (${email}); their plan may answer their own requests, up to ${PERSONAL_CEILING} data.` : `Signed in with ChatGPT (${email}) without allowing plan use; nothing will be sent to it.`,
      data: { hostId: hostId() },
    });
    publish(`user:${a.userId}`, 'accounts.chatgpt', { state, status: 'done' });
    publish(`user:${a.userId}`, 'models.changed', { action: 'personal.added' });
    return { ok: true, message: plan ? `Signed in as ${email}. Return to Sullam to continue.` : `Signed in as ${email}, but plan use was not allowed. Return to Sullam to choose.` };
  } catch (e) {
    return fail('failed', e instanceof FriendlyError ? e.message : `The sign-in could not be checked: ${(e as Error).message}`);
  }
}

// ---- tokens --------------------------------------------------------------------

export function readCreds(conn: Pick<Connection, 'apiKey'>): PlanCreds | null {
  try {
    return conn.apiKey ? (JSON.parse(conn.apiKey) as PlanCreds) : null;
  } catch {
    return null;
  }
}

const SIGN_IN_AGAIN = 'Your ChatGPT sign-in has ended. Sign in again in My AI accounts.';
const TERMINAL = /invalid_grant|invalid_refresh_token|token_expired|refresh_token_expired|refresh_token_invalidated|refresh_token_reused|invalid_client/;

function endSession(conn: Connection, why: string) {
  saveConnection({ ...conn, apiKey: null, keepKey: false, enabled: false, extra: { ...(conn.extra || {}), needsSignIn: true } });
  record({ actor: conn.owner || 'system', actorType: 'system', action: 'models.personal.chatgpt_ended', subject: conn.id, summary: `ChatGPT sign-in for ${conn.extra?.email || 'an account'} ended (${why}); the person must sign in again.` });
  if (conn.owner) publish(`user:${conn.owner}`, 'models.changed', { action: 'personal.updated' });
}

// Two jobs refreshing at once would race OpenAI's rotating refresh token, so refreshes are serialised.
const refreshing = new Map<string, Promise<PlanCreds>>();
async function refresh(id: string): Promise<PlanCreds> {
  const conn = getConnection(id);
  const creds = conn && readCreds(conn);
  if (!conn || !creds?.refresh_token) throw new FriendlyError(SIGN_IN_AGAIN);
  try {
    const t = await tokenCall({ grant_type: 'refresh_token', client_id: creds.client_id, refresh_token: creds.refresh_token, resource: RESOURCE });
    const next: PlanCreds = {
      ...creds,
      access_token: t.access_token,
      refresh_token: t.refresh_token || creds.refresh_token,
      expires_at: Date.now() + (Number(t.expires_in) || 3600) * 1000,
      scopes: t.scope ? String(t.scope).split(/\s+/).filter(Boolean) : creds.scopes,
      saved_at: new Date().toISOString(),
    };
    saveConnection({ ...conn, apiKey: JSON.stringify(next) });
    return next;
  } catch (e) {
    const code = (e as any).code || '';
    if (TERMINAL.test(code)) {
      endSession(conn, code);
      throw new FriendlyError(SIGN_IN_AGAIN);
    }
    // A network hiccup or a 5xx keeps the session; the current token may still have a few minutes.
    if (creds.expires_at > Date.now() + 15_000) return creds;
    throw e;
  }
}

export async function planToken(conn: Connection): Promise<string> {
  const creds = readCreds(conn);
  if (!creds?.access_token) throw new FriendlyError(SIGN_IN_AGAIN);
  if (!creds.scopes.includes(PLAN_SCOPE)) throw new FriendlyError('Plan use is not allowed for this ChatGPT account. Turn it on in My AI accounts.');
  if (creds.expires_at - Date.now() > 5 * 60_000) return creds.access_token;
  let p = refreshing.get(conn.id);
  if (!p) {
    p = refresh(conn.id).finally(() => refreshing.delete(conn.id));
    refreshing.set(conn.id, p);
  }
  return (await p).access_token;
}

/** Sign-out: revoke the renewable session at OpenAI, then forget the tokens (the registration stays). */
export async function signOut(conn: Connection): Promise<{ revoked: boolean }> {
  const creds = readCreds(conn);
  let revoked = !creds?.refresh_token;
  if (creds?.refresh_token) {
    try {
      const disco = await egressFetch(`${ISSUER}/.well-known/openid-configuration`, { signal: AbortSignal.timeout(10_000) }).then((r) => r.json());
      const url = String(disco?.revocation_endpoint || '');
      if (url.startsWith(ISSUER)) {
        for (let i = 0; i < 3 && !revoked; i++) {
          const res = await egressFetch(url, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token: creds.refresh_token, token_type_hint: 'refresh_token', client_id: creds.client_id }), signal: AbortSignal.timeout(10_000) }).catch(() => null);
          if (res?.ok) revoked = true;
          else if (res && res.status < 500) break;
          else await new Promise((r) => setTimeout(r, 500 * 2 ** i));
        }
      }
    } catch {
      /* reported below as not confirmed */
    }
  }
  saveConnection({ ...conn, apiKey: null, keepKey: false, enabled: false, extra: { ...(conn.extra || {}), signedOut: true } });
  return { revoked };
}

// ---- the model adapter -----------------------------------------------------------

async function planModels(token: string): Promise<ModelInfo[]> {
  const url = `${RESOURCE}/models`;
  assertEgress(url);
  const res = await egressFetch(url, { headers: { authorization: `Bearer ${token}`, accept: 'application/json' }, signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw await httpError(res, 'ChatGPT plan');
  const j: any = await res.json();
  const rows: any[] = Array.isArray(j?.models) ? j.models : Array.isArray(j?.data) ? j.data : [];
  // The server's order is kept: it lists the account's preferred models first.
  return rows.filter((m) => !m.visibility || m.visibility === 'list').map((m) => ({ id: String(m.slug || m.id), label: m.display_name || undefined })).filter((m) => m.id);
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

export const chatgptPlanAdapter: ProviderAdapter = {
  kind: 'chatgpt-plan',
  label: 'ChatGPT plan',
  chat(conn, req) {
    return guardStream('ChatGPT plan', req.signal, async function* () {
      const token = await planToken(conn);
      const o: WireOpts = { url: `${RESOURCE}/responses`, headers: { authorization: `Bearer ${token}` }, label: 'ChatGPT plan', connId: conn.id, flavor: 'openai', keepReasoning: true, store: false, plan: true };
      // Temporary unavailability gets two bounded retries; every other plan error is explained, not retried.
      for (let attempt = 0; ; attempt++) {
        try {
          yield* responsesStream(req, o);
          return;
        } catch (e) {
          if (!(e instanceof ProviderHttpError)) throw e;
          const code = planErrorCode(e.body);
          if (e.status === 503 && attempt < 2) {
            await wait(1000 * 3 ** attempt);
            continue;
          }
          if (e.status === 401 && !code) throw new FriendlyError('ChatGPT did not accept this sign-in. Sign in again in My AI accounts.');
          throw new FriendlyError(code && PLAN_ERRORS[code] ? PLAN_ERRORS[code] : e.message);
        }
      }
    });
  },
  async listModels(conn) {
    return planModels(await planToken(conn));
  },
};
