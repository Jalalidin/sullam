// Client SSO with OpenID Connect: authorization code flow with PKCE (S256), state and nonce,
// ID token checked against the issuer's published keys (jose). People are matched by
// issuer+subject, then by verified email; otherwise created when the admin allows it.
// Group-to-role rules give new SSO users their roles and clearance.
import { clearGrants, narrowed } from '../agent/always.ts';
import { plainError } from '../errors.ts';
import crypto from 'node:crypto';
import { Hono, type Context } from 'hono';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import { createRemoteJWKSet, customFetch, jwtVerify } from 'jose';
import { config, DATA_CLASSES, classRank, type DataClass } from '../config.ts';
import { all, get, run, now, J, P, getSetting, setSetting } from '../db.ts';
import { actStatus, createSession, freshBody, getUserById, isActive, mayActOn, mustStillAct, otherActiveAdmins, requirePerm, upsertUser, type AppEnv } from '../auth.ts';
import { notify } from '../notify.ts';
import { ROLE_INFO, type User } from '../policy.ts';
import { CLASS_INFO } from '../providers/catalog.ts';
import { record } from '../ledger.ts';
import { publish } from '../events.ts';
import { assertEgress, egressFetch as checkedFetch } from '../integrations/egress.ts';
import { fetchJson, describeError, trimSlash } from '../providers/http.ts';
import { getKv, setKv, getKvSecret, secretHint } from './store.ts';

export interface RoleRule {
  group: string; // exact group name, case-insensitive; a trailing * matches a prefix
  roles: string[];
  clearance?: DataClass | null;
}

export interface Discovery {
  ok: boolean;
  at: string;
  error?: string;
  issuer?: string;
  authorization_endpoint?: string;
  token_endpoint?: string;
  jwks_uri?: string;
  userinfo_endpoint?: string;
  end_session_endpoint?: string;
  pkce?: boolean;
}

export interface OidcConfig {
  enabled: boolean;
  label: string;
  label_ar: string;
  issuer: string;
  clientId: string;
  scopes: string;
  authMethod: 'client_secret_post' | 'client_secret_basic' | 'none';
  groupsClaim: string; // dotted path, e.g. groups or realm_access.roles
  rules: RoleRule[];
  defaultRoles: string[];
  defaultClearance: DataClass;
  autoCreate: boolean;
  syncRoles: boolean; // people created by SSO get their roles from groups at every sign-in
  domains: string; // comma-separated email domains allowed to sign in; blank allows any
  // Use the email a sign-in says even when the provider does not say it checked it (some never send email_verified):
  // to link it to an account already in Sullam, and for the allowed domains. Off: only an email the provider says it
  // checked links or passes the domains.
  trustEmail: boolean;
  discovery?: Discovery | null;
}

const KEY = 'oidc';
const STATE_TTL_MS = 10 * 60 * 1000;

export const DEFAULT_OIDC: OidcConfig = {
  enabled: false,
  label: 'Sign in with your organisation account',
  label_ar: 'تسجيل الدخول بحساب المؤسسة',
  issuer: '',
  clientId: '',
  scopes: 'openid profile email',
  authMethod: 'client_secret_post',
  groupsClaim: 'groups',
  rules: [],
  defaultRoles: ['staff'],
  defaultClearance: 'internal',
  autoCreate: true,
  syncRoles: true,
  domains: '',
  trustEmail: false,
  discovery: null,
};

export const getOidc = (): OidcConfig => ({ ...DEFAULT_OIDC, ...getKv<Partial<OidcConfig>>(KEY, {}) });
export const redirectUri = () => `${trimSlash(config.server.publicUrl)}/api/auth/oidc/callback`;
export const ssoReady = (c: OidcConfig) => c.enabled && !!c.issuer && !!c.clientId && config.auth.mode !== 'demo';

/** What the sign-in screen may know: only whether to show the button and its label. */
function publishSsoPublic(c: OidcConfig) {
  setSetting('sso_public', { enabled: ssoReady(c), label: c.label || DEFAULT_OIDC.label, label_ar: c.label_ar || DEFAULT_OIDC.label_ar });
}

// ---- discovery and keys ----------------------------------------------------

const discoveryCache = new Map<string, { at: number; doc: Discovery }>();
const jwksCache = new Map<string, ReturnType<typeof createRemoteJWKSet>>();

export function clearIdentityCaches() {
  discoveryCache.clear();
  jwksCache.clear();
}

/** fetch for jose that honours the egress rule. */
const egressFetch = (url: string, init: RequestInit) => {
  assertEgress(url);
  return checkedFetch(url, init);
};

export async function discover(issuer: string, fresh = false): Promise<Discovery> {
  const iss = trimSlash(issuer.trim());
  const hit = discoveryCache.get(iss);
  if (!fresh && hit && Date.now() - hit.at < STATE_TTL_MS) return hit.doc;
  try {
    if (!/^https?:\/\//i.test(iss)) throw new Error('The issuer must be an http(s) address.');
    const d = await fetchJson<any>(`${iss}/.well-known/openid-configuration`, { label: 'Identity provider', timeoutMs: 10_000 });
    const missing = ['authorization_endpoint', 'token_endpoint', 'jwks_uri'].filter((k) => typeof d[k] !== 'string');
    if (missing.length) throw new Error(`The discovery document is missing ${missing.join(', ')}.`);
    if (trimSlash(String(d.issuer || '')) !== iss) throw new Error(`The provider calls itself "${d.issuer}", not "${iss}". Use exactly that issuer.`);
    const methods: string[] | undefined = Array.isArray(d.code_challenge_methods_supported) ? d.code_challenge_methods_supported : undefined;
    const doc: Discovery = {
      ok: true,
      at: now(),
      issuer: d.issuer,
      authorization_endpoint: d.authorization_endpoint,
      token_endpoint: d.token_endpoint,
      jwks_uri: d.jwks_uri,
      userinfo_endpoint: d.userinfo_endpoint,
      end_session_endpoint: d.end_session_endpoint,
      pkce: methods ? methods.includes('S256') : undefined,
    };
    discoveryCache.set(iss, { at: Date.now(), doc });
    return doc;
  } catch (e) {
    return { ok: false, at: now(), error: describeError(e, 'Identity provider') };
  }
}

function keysFor(jwksUri: string) {
  let k = jwksCache.get(jwksUri);
  if (!k) {
    k = createRemoteJWKSet(new URL(jwksUri), { [customFetch]: egressFetch, timeoutDuration: 10_000 });
    jwksCache.set(jwksUri, k);
  }
  return k;
}

// ---- mapping ---------------------------------------------------------------

export function claimPath(obj: any, path: string): any {
  return path.split('.').reduce((o, k) => (o && typeof o === 'object' ? o[k] : undefined), obj);
}

export function groupsFrom(claims: any, path: string): string[] {
  const v = claimPath(claims, path || 'groups');
  if (Array.isArray(v)) return v.filter((x) => typeof x === 'string' || typeof x === 'number').map(String);
  if (typeof v === 'string') return v.split(/[\s,]+/).filter(Boolean);
  return [];
}

/**
 * Whether the token said which groups the person is in (#340). Microsoft Entra leaves the claim out for someone
 * in more than 200 groups and marks the token instead (an "overage": _claim_names, hasgroups); a token without the
 * claim at all says nothing either. "Not said" is not "in no group": nobody is lowered for it.
 */
export function groupsNotSaid(claims: any, path: string): false | 'overage' | 'missing' {
  const v = claimPath(claims, path || 'groups');
  if (v !== undefined && v !== null) return false;
  const names = claims?._claim_names;
  if ((names && typeof names === 'object' && (names.groups || names[path])) || claims?.hasgroups === true || claims?.hasgroups === 'true') return 'overage';
  return 'missing';
}

const matches = (rule: string, group: string) => {
  const r = rule.trim().toLowerCase();
  const g = group.toLowerCase();
  return r.endsWith('*') ? g.startsWith(r.slice(0, -1)) : r === g;
};

/** Roles and clearance for a list of groups: matched rules combine, the highest clearance wins. */
export function mapGroups(c: Pick<OidcConfig, 'rules' | 'defaultRoles' | 'defaultClearance'>, groups: string[]) {
  const hit = c.rules.filter((r) => r.group && groups.some((g) => matches(r.group, g)));
  const roles = [...new Set(hit.flatMap((r) => r.roles).filter((r) => ROLE_INFO[r]))];
  const clearances = hit.map((r) => r.clearance).filter((x): x is DataClass => !!x && DATA_CLASSES.includes(x));
  const clearance = clearances.length ? clearances.reduce((a, b) => (classRank(b) > classRank(a) ? b : a)) : c.defaultClearance;
  return { roles: roles.length ? roles : c.defaultRoles.filter((r) => ROLE_INFO[r]), clearance, matched: hit.map((r) => r.group) };
}

// ---- admin settings ---------------------------------------------------------

class BadRequest extends Error {
  constructor(
    message: string,
    public ar?: string,
  ) {
    super(message);
  }
}
/** The settings changed while this save was being checked: answered 409, and nothing is saved. */
class Changed extends BadRequest {
  constructor() {
    super('Someone changed the sign-in settings while this was being checked. Look at them again, then save.', 'غيّر أحدهم إعدادات الدخول أثناء التحقق من هذا الحفظ. راجعوها من جديد ثم احفظوا.');
  }
}
const str = (v: any, max = 300) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

function readConfig(body: any, prev: OidcConfig): OidcConfig {
  const next: OidcConfig = { ...prev };
  if (body.enabled !== undefined) next.enabled = !!body.enabled;
  for (const k of ['label', 'label_ar', 'clientId', 'scopes', 'groupsClaim', 'domains'] as const) if (body[k] !== undefined) next[k] = str(body[k]);
  if (body.issuer !== undefined) {
    const iss = trimSlash(str(body.issuer, 400));
    if (iss && !/^https?:\/\/[^\s/]+/i.test(iss)) throw new BadRequest('The issuer must be an http(s) address, e.g. https://id.example/realms/staff');
    if (iss !== prev.issuer) next.discovery = null;
    next.issuer = iss;
  }
  if (body.authMethod !== undefined) {
    if (!['client_secret_post', 'client_secret_basic', 'none'].includes(body.authMethod)) throw new BadRequest('Unknown client authentication.');
    next.authMethod = body.authMethod;
  }
  if (!/\bopenid\b/.test(next.scopes)) next.scopes = `openid ${next.scopes}`.trim();
  if (body.autoCreate !== undefined) next.autoCreate = !!body.autoCreate;
  if (body.syncRoles !== undefined) next.syncRoles = !!body.syncRoles;
  if (body.trustEmail !== undefined) next.trustEmail = !!body.trustEmail;
  if (body.defaultClearance !== undefined) {
    if (!DATA_CLASSES.includes(body.defaultClearance)) throw new BadRequest('Unknown clearance.');
    next.defaultClearance = body.defaultClearance;
  }
  if (body.defaultRoles !== undefined) next.defaultRoles = (Array.isArray(body.defaultRoles) ? body.defaultRoles : []).filter((r: any) => typeof r === 'string' && ROLE_INFO[r] && r !== 'admin');
  if (!next.defaultRoles.length) next.defaultRoles = ['staff'];
  if (body.rules !== undefined) {
    if (!Array.isArray(body.rules)) throw new BadRequest('Rules must be a list.');
    next.rules = body.rules.slice(0, 100).map((r: any) => ({
      group: str(r?.group, 200),
      roles: (Array.isArray(r?.roles) ? r.roles : []).filter((x: any) => typeof x === 'string' && ROLE_INFO[x]),
      clearance: DATA_CLASSES.includes(r?.clearance) ? r.clearance : null,
    })).filter((r: RoleRule) => r.group);
  }
  if (next.enabled && (!next.issuer || !next.clientId)) throw new BadRequest('Add the issuer and client id before turning sign-in on.');
  return next;
}

// What single sign-on gives a person who signs in is held to the same limits as giving it by hand in
// Admin → People: no clearance above the editor's own, and the platform admin role only from a platform
// admin. Settings saved earlier by someone with more rights stay as they are; only what changes is checked.
// Pointing sign-in at another provider (issuer or client id) decides who can become anyone here, so only a
// platform admin with the highest clearance does it, and the other administrators are told.

const TOP = DATA_CLASSES[DATA_CLASSES.length - 1];
const label = (c: DataClass | string) => CLASS_INFO[c as DataClass]?.label || { en: String(c), ar: String(c) };

/** Throws when `next` gives more than `me` may give, in a part that changed from `prev`. */
function withinEditorsRights(me: User, prev: OidcConfig, next: OidcConfig) {
  const mine = label(me.clearance);
  const tooHigh = (c: DataClass) =>
    new BadRequest(
      `Single sign-on can give clearance up to your own (${mine.en}), not ${label(c).en}. Ask an administrator cleared to ${label(c).en}.`,
      `يمنح الدخول الموحّد تصريحًا حتى مستوى تصريحكم («${mine.ar}»)، لا «${label(c).ar}». اطلبوا ذلك من مسؤول يحمل تصريح «${label(c).ar}».`,
    );
  if (next.defaultClearance !== prev.defaultClearance && !mayActOn(me, next.defaultClearance)) throw tooHigh(next.defaultClearance);
  const before = new Map(prev.rules.map((r) => [r.group, r]));
  for (const r of next.rules) {
    const was = before.get(r.group);
    if (r.clearance && r.clearance !== was?.clearance && !mayActOn(me, r.clearance)) throw tooHigh(r.clearance);
    if (r.roles.includes('admin') && !was?.roles.includes('admin') && !me.roles.includes('admin'))
      throw new BadRequest('Only a platform admin can give the platform admin role, here as in Admin → People.', 'لا يمنح دور مسؤول المنصة إلا مسؤولُ منصة، هنا كما في صفحة الأشخاص.');
  }
  const moved = (next.issuer !== prev.issuer && !!prev.issuer) || (next.clientId !== prev.clientId && !!prev.clientId);
  if (moved && !(me.roles.includes('admin') && me.clearance === TOP))
    throw new BadRequest(
      `Only a platform admin cleared to ${label(TOP).en} can point single sign-on at another provider or client.`,
      `لا يوجّه الدخول الموحّد إلى مزوّد أو عميل آخر إلا مسؤولُ منصة يحمل تصريح «${label(TOP).ar}».`,
    );
}

/** Rules that now give more than before: a new admin role, or a higher clearance, for a group or by default. */
function raised(prev: OidcConfig, next: OidcConfig) {
  const before = new Map(prev.rules.map((r) => [r.group, r]));
  const out: string[] = [];
  if (classRank(next.defaultClearance) > classRank(prev.defaultClearance)) out.push(`default clearance ${prev.defaultClearance} → ${next.defaultClearance}`);
  if (next.trustEmail && !prev.trustEmail) out.push('an email the provider did not say it checked now links to the account with that email');
  for (const r of next.rules) {
    const was = before.get(r.group);
    const more = r.roles.filter((x) => !was?.roles.includes(x));
    if (more.length) out.push(`group "${r.group}" gives ${more.join(', ')}`);
    if (r.clearance && classRank(r.clearance) > classRank(was?.clearance || DATA_CLASSES[0])) out.push(`group "${r.group}" gives clearance ${r.clearance}`);
  }
  return out;
}

function adminView() {
  const c = getOidc();
  return {
    config: c,
    hasSecret: !!getKvSecret(KEY),
    secretHint: secretHint(KEY),
    redirectUri: redirectUri(),
    authMode: config.auth.mode,
    ready: ssoReady(c),
    roles: Object.entries(ROLE_INFO).map(([id, r]) => ({ id, en: r.en, ar: r.ar })),
    ssoUsers: (get<any>("SELECT COUNT(*) AS n FROM users WHERE source = 'oidc' OR external_id IS NOT NULL")?.n as number) || 0,
    lastSignIn: get<any>("SELECT at, summary FROM ledger WHERE action = 'session.started' AND data_json LIKE '%\"via\":\"oidc\"%' ORDER BY seq DESC LIMIT 1") || null,
  };
}

/** Said when single sign-on closes password sign-in: the way back in when the provider stops answering. */
const RECOVERY = {
  en: 'Password sign-in is now closed. If the identity provider stops answering, run "npm run admin -- disable-sso" on the server to open it again.',
  ar: 'أُغلق الدخول بكلمة المرور. إن توقّف مزوّد الهوية عن الاستجابة، شغّلوا الأمر "npm run admin -- disable-sso" على الخادم لفتحه من جديد.',
};

export function identityAdminRoutes() {
  const r = new Hono<AppEnv>();
  r.use('*', requirePerm('identity'));

  r.get('/', (c) => c.json(adminView()));

  r.put('/', async (c) => {
    try {
      const body = await freshBody(c);
      const prev = getOidc();
      const next = readConfig(body, prev);
      const u = c.get('user');
      withinEditorsRights(u, prev, next);
      const secret = body.clearSecret ? null : str(body.clientSecret, 4000) || undefined;
      if (next.enabled && next.authMethod !== 'none' && !secret && (secret === null || !getKvSecret(KEY))) throw new BadRequest('Add the client secret, or choose "Public client (PKCE only)".');
      // Turning single sign-on on, or pointing it at another provider, first reads that provider (#415): a
      // mistyped or unreachable issuer would otherwise be saved and, with SULLAM_AUTH_MODE=oidc, lock everyone out.
      if (next.enabled && (!prev.enabled || next.issuer !== prev.issuer)) {
        const d = await discover(next.issuer, true);
        if (!d.ok) throw new BadRequest(`Single sign-on stays off: Sullam could not read the identity provider at ${next.issuer}. ${d.error || ''}`.trim());
        next.discovery = d;
        // Reading the provider took a moment: the editor, and the settings this change was made against, must
        // still be as they were, or nothing is saved.
        mustStillAct(c);
        if (JSON.stringify(getOidc()) !== JSON.stringify(prev)) throw new Changed();
      }
      setKv(KEY, next, secret);
      publishSsoPublic(next);
      const what = prev.enabled !== next.enabled ? (next.enabled ? 'Turned on' : 'Turned off') : 'Updated';
      record({
        actor: u.id,
        actorType: 'user',
        action: 'identity.sso.updated',
        subject: 'oidc',
        summary: `${what} single sign-on${next.issuer ? ` (${new URL(next.issuer).host})` : ''}${secret ? ', new client secret' : ''}; ${next.rules.length} group rules.`,
        data: { enabled: next.enabled, issuer: next.issuer, clientId: next.clientId, rules: next.rules.length, autoCreate: next.autoCreate },
      });
      // Who can become whom: another provider, or rules that give more, is written down before and after, and
      // every other administrator is told.
      const moved = next.issuer !== prev.issuer || next.clientId !== prev.clientId;
      const more = raised(prev, next);
      if ((moved && (prev.issuer || prev.clientId)) || more.length) {
        const changes = [...(next.issuer !== prev.issuer ? [`issuer ${prev.issuer || '(none)'} → ${next.issuer || '(none)'}`] : []), ...(next.clientId !== prev.clientId ? [`client id ${prev.clientId || '(none)'} → ${next.clientId || '(none)'}`] : []), ...more];
        record({
          actor: u.id,
          actorType: 'user',
          action: 'identity.sso.widened',
          subject: 'oidc',
          summary: `${u.name} changed who single sign-on lets in, and as what: ${changes.join('; ')}.`,
          data: { before: { issuer: prev.issuer, clientId: prev.clientId, defaultClearance: prev.defaultClearance, rules: prev.rules }, after: { issuer: next.issuer, clientId: next.clientId, defaultClearance: next.defaultClearance, rules: next.rules } },
        });
        for (const a of all<any>("SELECT id, locale FROM users WHERE id != ? AND roles_json LIKE '%\"admin\"%' AND source != 'removed' AND disabled_at IS NULL", u.id)) {
          const ar = a.locale === 'ar';
          notify(a.id, {
            kind: 'info',
            title: ar ? `غيّر ${u.name_ar || u.name} إعدادات الدخول الموحّد` : `${u.name} changed single sign-on`,
            body: changes.join('; '),
            href: '#/settings/identity',
            attention: true,
          });
        }
      }
      publish('global', 'sso.changed', { enabled: ssoReady(next) });
      // With password sign-in closed while single sign-on is on, say how to get back in if the provider fails.
      const closesPasswords = ssoReady(next) && !prev.enabled && config.auth.mode === 'oidc';
      return c.json({ ...adminView(), ...(closesPasswords ? { recovery: RECOVERY } : {}) });
    } catch (e) {
      const ar = (e as { ar?: string } | null)?.ar;
      return c.json({ error: plainError(e, undefined, 'sign-in settings'), ...(ar ? { error_ar: ar } : {}) }, actStatus(e) ?? (e instanceof Changed ? 409 : e instanceof BadRequest ? 400 : 500));
    }
  });

  /** Reads the provider's discovery document. Saves the result when it is the saved issuer. */
  r.post('/check', async (c) => {
    const body = await freshBody(c);
    const issuer = trimSlash(str(body.issuer, 400) || getOidc().issuer);
    if (!issuer) return c.json({ ok: false, at: now(), error: 'Type the issuer address first.' });
    const d = await discover(issuer, true);
    mustStillAct(c); // reading the provider waits too
    // The settings as they are once the provider has answered: a save made meanwhile is kept, not overwritten.
    const saved = getOidc();
    if (issuer === saved.issuer) setKv(KEY, { ...saved, discovery: d });
    return c.json(d);
  });

  /** "Try it": which roles and clearance a list of groups would get. */
  r.post('/map', async (c) => {
    const body = await freshBody(c);
    const saved = getOidc();
    const groups = Array.isArray(body.groups) ? body.groups.map(String) : String(body.groups || '').split(/[\s,]+/).filter(Boolean);
    const cfg = body.rules ? readConfig({ rules: body.rules, defaultRoles: body.defaultRoles, defaultClearance: body.defaultClearance, enabled: false }, saved) : saved;
    return c.json(mapGroups(cfg, groups));
  });

  return r;
}

// ---- the sign-in flow ---------------------------------------------------------

const b64url = (b: Buffer) => b.toString('base64url');
const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!);

function failPage(c: Context, en: string, ar: string, status: 400 | 403 | 502 = 400) {
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Sign-in did not complete</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#fafafa;color:#171717;font:16px/1.5 system-ui,sans-serif}main{max-width:34rem;margin:1.5rem;padding:2rem;background:#fff;border:1px solid #e5e5e5;border-radius:14px}h1{font-size:1.3rem;margin:0 0 .5rem}p{margin:.4rem 0;color:#525252}.ar{direction:rtl;text-align:right;margin-top:1.2rem;padding-top:1rem;border-top:1px solid #e5e5e5}a{display:inline-block;margin-top:1.2rem;color:#171717;font-weight:600}</style></head>
<body><main><h1>Sign-in did not complete</h1><p>${esc(en)}</p><div class="ar" lang="ar"><h1>لم يكتمل تسجيل الدخول</h1><p>${esc(ar)}</p></div><a href="/">Back to sign-in · العودة إلى تسجيل الدخول</a></main></body></html>`;
  return c.html(html, status);
}

// The browser that starts a sign-in keeps a mark of its state in a short-lived cookie, and the return
// is accepted only in that browser. Without it, someone could start a sign-in, sign in as themselves
// and send the return address to someone else, whose browser would then be signed in to their account.
// Lax, because the return is a top-level visit from the identity provider. __Host- on https, as the
// session cookie (server/auth.ts).
const SIGNIN_HTTPS = () => config.server.publicUrl.startsWith('https:');
const signinCookie = () => (SIGNIN_HTTPS() ? '__Host-sullam_oidc' : 'sullam_oidc');
const stateMark = (state: string) => crypto.createHash('sha256').update(state).digest('base64url');
const sameMark = (a: string, b: string) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

const safeReturn = (v: string | undefined) => (v && /^\/(?!\/)[\w\-./?=&%#]*$/.test(v) ? v : '/');

export function oidcAuthRoutes() {
  const r = new Hono<AppEnv>();

  /** A sign-in at the provider, tied to this browser; `link` when someone signed in is linking their account. */
  const begin = (c: Context<AppEnv>, authorize: string, returnTo: string, link?: { user: string; session: string }) => {
    const cfg = getOidc();
    run('DELETE FROM oidc_states WHERE created_at < ?', new Date(Date.now() - STATE_TTL_MS).toISOString());
    const state = b64url(crypto.randomBytes(24));
    const nonce = b64url(crypto.randomBytes(24));
    const verifier = b64url(crypto.randomBytes(48));
    const challenge = b64url(crypto.createHash('sha256').update(verifier).digest());
    run('INSERT INTO oidc_states (state, verifier, nonce, return_to, created_at, link_user, link_session) VALUES (?,?,?,?,?,?,?)', state, verifier, nonce, returnTo, now(), link?.user ?? null, link?.session ?? null);
    setCookie(c, signinCookie(), stateMark(state), { httpOnly: true, secure: SIGNIN_HTTPS(), sameSite: 'Lax', path: '/', maxAge: STATE_TTL_MS / 1000 });
    const url = new URL(authorize);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('client_id', cfg.clientId);
    url.searchParams.set('redirect_uri', redirectUri());
    url.searchParams.set('scope', cfg.scopes);
    url.searchParams.set('state', state);
    url.searchParams.set('nonce', nonce);
    url.searchParams.set('code_challenge', challenge);
    url.searchParams.set('code_challenge_method', 'S256');
    if (c.req.query('lang') === 'ar') url.searchParams.set('ui_locales', 'ar en');
    return url.toString();
  };

  r.get('/start', async (c) => {
    const cfg = getOidc();
    if (!ssoReady(cfg)) return failPage(c, 'Single sign-on is not turned on for this installation.', 'تسجيل الدخول الموحّد غير مفعّل في هذا التثبيت.', 403);
    const d = await discover(cfg.issuer);
    if (!d.ok || !d.authorization_endpoint) return failPage(c, d.error || 'The identity provider could not be reached.', 'تعذّر الوصول إلى مزوّد الهوية. يرجى المحاولة لاحقًا أو التواصل مع مسؤول المنصة.', 502);
    return c.redirect(begin(c, d.authorization_endpoint, safeReturn(c.req.query('return'))), 302);
  });

  // Someone signed in with their password links their single sign-on account to the account they are in: the
  // way in for an account a sign-in never becomes by email alone (one with a password or administrator rights).
  // A write from Sullam's own page (the origin rule), so no other site can start it for them.
  r.post('/link', async (c) => {
    const u = c.get('user');
    const sid = c.get('session');
    const cfg = getOidc();
    const no = (en: string, ar: string, status: 400 | 401 | 403 | 502 = 400) => c.json({ error: en, error_ar: ar }, status);
    if (!u || !sid) return no('Sign in first.', 'سجّلوا الدخول أولًا.', 401);
    if (!ssoReady(cfg)) return no('Single sign-on is not turned on for this installation.', 'تسجيل الدخول الموحّد غير مفعّل في هذا التثبيت.', 403);
    if (get<any>('SELECT via FROM sessions WHERE id = ?', sid)?.via !== 'password')
      return no('Sign out, sign in again with your password, then link single sign-on.', 'سجّلوا الخروج ثم ادخلوا بكلمة المرور من جديد، ثم اربطوا الدخول الموحّد.', 403);
    if (get<any>('SELECT external_id FROM users WHERE id = ?', u.id)?.external_id)
      return no('Your account is already linked to a single sign-on account. Ask the platform admin to change it.', 'حسابكم مرتبط بحساب دخول موحّد. اطلبوا من مسؤول المنصة تغييره.');
    const d = await discover(cfg.issuer);
    if (!d.ok || !d.authorization_endpoint) return no(d.error || 'The identity provider could not be reached.', 'تعذّر الوصول إلى مزوّد الهوية. يرجى المحاولة لاحقًا أو التواصل مع مسؤول المنصة.', 502);
    return c.json({ url: begin(c, d.authorization_endpoint, '/settings/general', { user: u.id, session: sid }) });
  });

  r.get('/callback', async (c) => {
    const q = c.req.query();
    const st = q.state ? get<any>('SELECT * FROM oidc_states WHERE state = ?', q.state) : undefined;
    if (st) run('DELETE FROM oidc_states WHERE state = ?', q.state); // single use
    const mark = getCookie(c, signinCookie()) || '';
    deleteCookie(c, signinCookie(), { path: '/', secure: SIGNIN_HTTPS() });
    if (q.error) return failPage(c, `The identity provider said: ${q.error_description || q.error}.`, 'رفض مزوّد الهوية الطلب. حاولوا مرة أخرى أو تواصلوا مع مسؤول المنصة.', 403);
    if (!st || Date.now() - Date.parse(st.created_at) > STATE_TTL_MS) return failPage(c, 'This sign-in link has expired or was already used. Start again.', 'انتهت صلاحية رابط تسجيل الدخول أو استُخدم من قبل. ابدؤوا من جديد.');
    if (!sameMark(mark, stateMark(st.state)))
      return failPage(c, 'This sign-in was started in another browser or tab. Start again here.', 'بدأ تسجيل الدخول هذا في متصفح أو علامة تبويب أخرى. ابدؤوا من جديد هنا.', 403);
    if (!q.code) return failPage(c, 'The identity provider did not return a code.', 'لم يُرجع مزوّد الهوية رمز التفويض.');
    // A link returns to the browser session that started it, still signed in as the same person.
    if (st.link_user && (c.get('session') !== st.link_session || c.get('user')?.id !== st.link_user))
      return failPage(c, 'You are no longer signed in as the person who started linking. Sign in with your password and start again.', 'لم تعودوا مسجّلين بحساب الشخص الذي بدأ الربط. سجّلوا الدخول بكلمة المرور وابدؤوا من جديد.', 403);
    const cfg = getOidc();
    if (!ssoReady(cfg)) return failPage(c, 'Single sign-on was turned off.', 'تم إيقاف تسجيل الدخول الموحّد.', 403);
    try {
      const d = await discover(cfg.issuer);
      if (!d.ok || !d.token_endpoint || !d.jwks_uri) throw new Error(d.error || 'Discovery failed.');

      // Exchange the code (PKCE verifier proves this server started the flow).
      const form = new URLSearchParams({ grant_type: 'authorization_code', code: q.code, redirect_uri: redirectUri(), code_verifier: st.verifier });
      const headers: Record<string, string> = { 'content-type': 'application/x-www-form-urlencoded' };
      const secret = getKvSecret(KEY) || '';
      if (cfg.authMethod === 'client_secret_basic') headers.authorization = `Basic ${Buffer.from(`${encodeURIComponent(cfg.clientId)}:${encodeURIComponent(secret)}`).toString('base64')}`;
      else {
        form.set('client_id', cfg.clientId);
        if (cfg.authMethod === 'client_secret_post') form.set('client_secret', secret);
      }
      const tok = await fetchJson<any>(d.token_endpoint, { method: 'POST', headers, body: form.toString(), label: 'Identity provider', timeoutMs: 15_000 });
      if (typeof tok.id_token !== 'string') throw new Error('The identity provider did not return an ID token. Check that the "openid" scope is allowed.');

      const { payload } = await jwtVerify(tok.id_token, keysFor(d.jwks_uri), { issuer: d.issuer, audience: cfg.clientId, clockTolerance: 60 });
      if (payload.nonce !== st.nonce) throw new Error('The ID token does not belong to this sign-in (nonce mismatch).');
      if (Array.isArray(payload.aud) && payload.aud.length > 1 && payload.azp !== cfg.clientId) throw new Error('The ID token was issued to another application.');
      let claims: Record<string, any> = { ...payload };

      // Groups or email often live only in userinfo.
      if (d.userinfo_endpoint && typeof tok.access_token === 'string' && (!claimPath(claims, cfg.groupsClaim) || !claims.email)) {
        try {
          const info = await fetchJson<any>(d.userinfo_endpoint, { headers: { authorization: `Bearer ${tok.access_token}` }, label: 'Identity provider', timeoutMs: 10_000 });
          if (info?.sub === payload.sub) claims = { ...info, ...claims }; // the signed token wins on conflicts
        } catch {
          /* the ID token is enough to sign in */
        }
      }

      if (st.link_user) {
        linkAccount(cfg, c.get('user')!, String(payload.iss), String(payload.sub), claims);
        return c.redirect(`/#${st.return_to || '/'}`, 302);
      }
      const user = matchUser(cfg, String(payload.iss), String(payload.sub), claims);
      createSession(c, user.id, 'oidc');
      record({ actor: user.id, actorType: 'user', action: 'session.started', subject: user.id, summary: `${user.name} signed in with single sign-on.`, data: { via: 'oidc', issuer: payload.iss } });
      return c.redirect(`/#${st.return_to || '/'}`, 302);
    } catch (e) {
      const err = e as any;
      if (err instanceof SignInRefused) return failPage(c, err.message, err.ar, 403);
      const msg = err?.code?.startsWith?.('ERR_J') ? `The ID token could not be verified (${err.code}: ${err.message}).` : describeError(e, 'Identity provider');
      record({ actor: 'system', actorType: 'system', action: 'session.sso_failed', subject: 'oidc', summary: `Single sign-on failed: ${msg.slice(0, 200)}` });
      return failPage(c, msg, 'تعذّر التحقق من تسجيل الدخول. حاولوا مرة أخرى أو تواصلوا مع مسؤول المنصة.', 502);
    }
  });

  return r;
}

class SignInRefused extends Error {
  constructor(
    message: string,
    public ar: string,
  ) {
    super(message);
  }
}

function displayName(claims: any) {
  const full = [claims.given_name, claims.family_name].filter(Boolean).join(' ');
  return String(claims.name || full || claims.preferred_username || claims.email || 'New user').slice(0, 120);
}

/** Finds or creates the person behind a verified ID token. */
/** The email a sign-in says, lower-cased, and whether it may link to an account already in Sullam. */
function emailOf(cfg: OidcConfig, claims: any) {
  const email = typeof claims.email === 'string' ? claims.email.trim().toLowerCase() : '';
  // The provider says it checked the address (some send it as text), or the administrator chose to trust what it sends.
  const checked = !!email && (claims.email_verified === true || claims.email_verified === 'true' || (cfg.trustEmail && claims.email_verified !== false && claims.email_verified !== 'false'));
  return { email, checked };
}

/**
 * Only the allowed email domains sign in, when some are set, and only on an email the provider says it checked (or,
 * when the administrator chose to trust what it sends, one it does not say it left unchecked): the rule for linking.
 */
function withinDomains(cfg: OidcConfig, claims: any) {
  const { email, checked } = emailOf(cfg, claims);
  const domains = cfg.domains
    .split(',')
    .map((s) => s.trim().toLowerCase().replace(/^@/, ''))
    .filter(Boolean);
  if (!domains.length) return;
  const en = domains.map((d) => '@' + d).join(', ');
  const ar = domains.map((d) => '@' + d).join('، ');
  if (!domains.some((d) => email.endsWith(`@${d}`))) throw new SignInRefused(`Only ${en} accounts may sign in here.`, `يُسمح بتسجيل الدخول لحسابات ${ar} فقط.`);
  if (!checked)
    throw new SignInRefused(
      `Only ${en} accounts may sign in here, and your sign-in service did not say it checked your email. Ask the platform admin.`,
      `يُسمح بتسجيل الدخول لحسابات ${ar} فقط، ولم تذكر خدمة الدخول أنها تحقّقت من بريدكم. تواصلوا مع مسؤول المنصة.`,
    );
}

/** An account a sign-in may become only when its owner links it, signed in with their password (see /link). */
const ownerLinksOnly = (row: any) => P<string[]>(row.roles_json, []).some((r) => r === 'admin' || r === 'security_admin') || !!get('SELECT 1 FROM user_secrets WHERE user_id = ?', row.id);

export function matchUser(cfg: OidcConfig, iss: string, sub: string, claims: any) {
  const ext = `${iss}|${sub}`;
  withinDomains(cfg, claims);
  const { email, checked } = emailOf(cfg, claims);

  const groups = groupsFrom(claims, cfg.groupsClaim);
  const mapped = mapGroups(cfg, groups);
  const locale = typeof claims.locale === 'string' && claims.locale.toLowerCase().startsWith('ar') ? 'ar' : undefined;
  // Groups matter only when rules map them; then a token that does not say them changes nobody's access (#340).
  const notSaid = cfg.rules.length ? groupsNotSaid(claims, cfg.groupsClaim) : false;

  let row = get<any>('SELECT * FROM users WHERE external_id = ?', ext);
  refuseInactive(row);
  // A sign-in Sullam has not seen whose email is already an account's: it becomes that account only when the
  // provider says it checked the email, and never when the account has a password or administrator rights. It
  // never becomes a new account under the same email either (that would take the existing one over).
  if (!row && email) {
    const same = get<any>('SELECT * FROM users WHERE lower(email) = ?', email);
    refuseInactive(same);
    if (same?.external_id && same.external_id !== ext)
      throw new SignInRefused('This email is already linked to a different sign-in account. Ask the platform admin.', 'هذا البريد مرتبط بحساب دخول آخر. تواصلوا مع مسؤول المنصة.');
    if (same) {
      const why = !checked ? 'unchecked' : ownerLinksOnly(same) ? 'owner' : '';
      if (why) {
        record({
          actor: 'system',
          actorType: 'system',
          action: 'identity.link.refused',
          subject: same.id,
          summary:
            why === 'unchecked'
              ? `A single sign-on account with ${same.name}'s email was not linked to them: the identity provider did not say it checked the email.`
              : `A single sign-on account with ${same.name}'s email was not linked to them: an account with a password or administrator rights is linked only by its owner, signed in with their password.`,
          data: { via: 'oidc', issuer: iss, reason: why, emailVerified: claims.email_verified ?? null },
        });
        throw new SignInRefused(
          'Sullam already has an account with this email. To use single sign-on for it, sign in with your password, then choose “Link single sign-on” in Settings → General. Or ask the platform admin.',
          'لدى سُلّم حساب بهذا البريد. لاستخدام الدخول الموحّد معه، سجّلوا الدخول بكلمة المرور ثم اختاروا «ربط الدخول الموحّد» في الإعدادات ← عام، أو تواصلوا مع مسؤول المنصة.',
        );
      }
      run('UPDATE users SET external_id = ? WHERE id = ?', ext, same.id);
      record({ actor: 'system', actorType: 'system', action: 'identity.user.linked', subject: same.id, summary: `${same.name} was linked to their single sign-on account by ${claims.email_verified === true || claims.email_verified === 'true' ? 'verified' : 'trusted'} email.`, data: { issuer: iss, emailVerified: claims.email_verified ?? null } });
      row = get<any>('SELECT * FROM users WHERE id = ?', same.id);
    }
  }

  if (row) {
    if (row.source === 'oidc') {
      // People created by SSO follow the identity provider; others keep roles set in Sullam.
      const sets = ['name = ?', 'last_seen = ?'];
      const args: any[] = [displayName(claims), now()];
      if (email) sets.push('email = ?'), args.push(email);
      let lessAccess = false;
      if (notSaid && cfg.syncRoles) groupsNotRead(row, notSaid, cfg, 'kept');
      else if (cfg.syncRoles) {
        sets.push('roles_json = ?', 'groups_json = ?', 'clearance = ?');
        const keepAdmin = P<string[]>(row.roles_json, []).includes('admin') && !mapped.roles.includes('admin') && !otherActiveAdmins(row.id);
        const roles = keepAdmin ? [...mapped.roles, 'admin'] : mapped.roles;
        args.push(J(roles), J(groups), mapped.clearance);
        lessAccess = narrowed({ roles: P<string[]>(row.roles_json, []), clearance: row.clearance }, { roles, clearance: mapped.clearance });
      }
      run(`UPDATE users SET ${sets.join(', ')} WHERE id = ?`, ...args, row.id);
      // The identity provider gave less access than before: the "Always allow" choices given with more go (#434).
      const grants = lessAccess ? clearGrants(row.id) : 0;
      if (grants) record({ actor: 'system', actorType: 'system', action: 'tools.always.cleared', subject: row.id, summary: `${row.name} signed in with less access from single sign-on, so their ${grants} "Always allow" ${grants === 1 ? 'choice was' : 'choices were'} taken back.`, data: { grants } });
    }
    return getUserById(row.id)!;
  }

  if (!cfg.autoCreate) throw new SignInRefused(`There is no Sullam account for ${email || 'this person'} yet. Ask the platform admin to add you.`, 'لا يوجد حساب في سُلّم لهذا المستخدم بعد. اطلبوا من مسؤول المنصة إضافتكم.');
  const u = upsertUser({ name: displayName(claims), email: email || undefined, roles: mapped.roles, groups, clearance: mapped.clearance, locale, source: 'oidc', external_id: ext });
  record({ actor: 'system', actorType: 'system', action: 'identity.user.created', subject: u.id, summary: `${u.name} joined through single sign-on as ${mapped.roles.join(', ')} (clearance ${mapped.clearance}).`, data: { groups: groups.slice(0, 50), matched: mapped.matched } });
  if (notSaid) groupsNotRead(u, notSaid, cfg, 'defaults');
  return u;
}

/** Links a single sign-on account to the account of the person signed in with their password, who started it. */
export function linkAccount(cfg: OidcConfig, me: User, iss: string, sub: string, claims: any) {
  const ext = `${iss}|${sub}`;
  withinDomains(cfg, claims);
  const other = get<any>('SELECT id FROM users WHERE external_id = ? AND id != ?', ext, me.id);
  if (other) throw new SignInRefused('That single sign-on account already belongs to someone else in Sullam. Ask the platform admin.', 'حساب الدخول الموحّد هذا مرتبط بشخص آخر في سُلّم. تواصلوا مع مسؤول المنصة.');
  const had = get<any>('SELECT external_id FROM users WHERE id = ?', me.id)?.external_id;
  if (had && had !== ext) throw new SignInRefused('Your account is already linked to a single sign-on account. Ask the platform admin to change it.', 'حسابكم مرتبط بحساب دخول موحّد. اطلبوا من مسؤول المنصة تغييره.');
  run('UPDATE users SET external_id = ? WHERE id = ?', ext, me.id);
  const { email } = emailOf(cfg, claims);
  record({ actor: me.id, actorType: 'user', action: 'identity.user.linked', subject: me.id, summary: `${me.name} linked their account to single sign-on${email ? ` (${email})` : ''}, signed in with their password.`, data: { via: 'password', issuer: iss, email: email || null } });
}

/** A removed or switched-off person is refused, and the try is written down (#414). */
function refuseInactive(row: any) {
  if (!row || isActive(row)) return;
  const removed = row.source === 'removed';
  record({ actor: 'system', actorType: 'system', action: 'session.refused', subject: row.id, summary: `${row.name} tried to sign in with single sign-on, but ${removed ? 'was removed from Sullam' : 'is switched off'}.`, data: { via: 'oidc', removed } });
  throw removed
    ? new SignInRefused('This account was removed from Sullam. Ask the platform admin if that is a mistake.', 'أُزيل هذا الحساب من سُلّم. تواصلوا مع مسؤول المنصة إن كان ذلك خطأ.')
    : new SignInRefused('This account is switched off in Sullam. Ask the platform admin.', 'هذا الحساب موقوف في سُلّم. تواصلوا مع مسؤول المنصة.');
}

/**
 * The sign-in did not say which groups the person is in (#340). Nobody is lowered for it: a person Sullam knows
 * keeps what they had, a new one gets the defaults. It is written down each time, and administrators hear of it
 * once a day per person, with what to change at the provider.
 */
function groupsNotRead(person: { id: string; name: string }, why: 'overage' | 'missing', cfg: OidcConfig, outcome: 'kept' | 'defaults') {
  const claim = cfg.groupsClaim || 'groups';
  const cause = why === 'overage' ? 'the provider left them out because the person is in too many groups (Microsoft Entra does this above 200)' : `the sign-in carried no "${claim}" claim`;
  const result = outcome === 'kept' ? 'Their roles and clearance were kept as they were.' : `They were given the default roles (${cfg.defaultRoles.join(', ') || 'staff'}) and clearance (${cfg.defaultClearance}).`;
  record({ actor: 'system', actorType: 'system', action: 'identity.sso.groups_unread', subject: person.id, summary: `${person.name} signed in with single sign-on, but their groups could not be read: ${cause}. ${result}`, data: { why, claim, outcome } });
  const key = `sso.groups_unread.${person.id}`;
  const day = now().slice(0, 10);
  if (getSetting(key, '') === day) return;
  setSetting(key, day);
  notify('role:admin', {
    kind: 'info',
    title: `${person.name}'s groups could not be read at sign-in`,
    body: `${result} ${why === 'overage' ? 'For people in many groups, have the provider send app roles, or only the groups assigned to Sullam, and set the groups claim to match.' : `Check that the provider sends "${claim}" in the ID token or from userinfo.`}`,
    href: '#/settings/identity',
  });
}

/** Called by the admin feature on seed/reset so sso_public matches the stored config. */
export function syncSsoPublic() {
  publishSsoPublic(getOidc());
}
