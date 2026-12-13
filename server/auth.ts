// Sessions and the signed-in user. Client SSO (OIDC) lives in admin/identity.ts and calls
// createSession() after it has verified the ID token.
import type { Context, MiddlewareHandler } from 'hono';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import crypto from 'node:crypto';
import { config, isLoopbackName, DATA_CLASSES, type DataClass } from './config.ts';
import { db, all, get, run, now, uid, hydrate, J, getSetting, setSetting, registerMigration } from './db.ts';
import { can, type User } from './policy.ts';

// door: how the request reached the desktop app's server (see server/phone/door.ts); unset on a team server.
// device: the paired phone a session belongs to.
export type AppEnv = { Variables: { user: User; session?: string; door?: 'local' | 'phone'; device?: string } };

// On an installation whose public address is https the session cookie carries the __Host- prefix: the
// browser then keeps it only for this exact host, sent over https to the whole site, and refuses one
// set by a neighbouring address under the same domain. Plain http (a computer on the local network,
// the desktop app on this computer) keeps the plain name, which is all a browser allows there.
const HTTPS = config.server.publicUrl.startsWith('https:');
const OLD_COOKIE = 'sullam_session';
const COOKIE = HTTPS ? '__Host-sullam_session' : OLD_COOKIE;
// Sessions made before the prefix came in are carried over once, under the new name. Sessions made
// since (the first new one records when) are only ever accepted under it.
const HOST_SINCE = 'session_cookie_host_since';
const DAY = 24 * 3600 * 1000;
// A phone's session rides on every request over the network, so it is short; the phone renews it
// quietly from its device credential, which only ever travels to the renewal address.
const PHONE_SESSION_HOURS = 24;

export function toUser(row: any): User {
  const r = hydrate(row);
  return {
    id: r.id,
    email: r.email,
    name: r.name,
    name_ar: r.name_ar,
    title: r.title,
    title_ar: r.title_ar,
    roles: r.roles || [],
    groups: r.groups || [],
    clearance: r.clearance || 'internal',
    locale: r.locale || 'en',
  };
}

export function getUserById(id: string): User | undefined {
  const row = get('SELECT * FROM users WHERE id = ?', id);
  return row ? toUser(row) : undefined;
}

// ---- who is still here, and who may act on whom ----------------------------------------------
// A removed person's row stays, so past work keeps a name (getUserById still finds it). So does a person an
// administrator switched off (#414): they keep their roles and can be switched on again. Anything that lets a
// person in, or acts for them, asks for the active person instead: a new way in cannot then forget to.
registerMigration('236_user_disabled', 'ALTER TABLE users ADD COLUMN disabled_at TEXT; ALTER TABLE users ADD COLUMN disabled_by TEXT;');
// A token may have an end: after it, it lets nothing in, and it is removed (#202). Tokens made before have none.
registerMigration('320_api_token_expiry', 'ALTER TABLE api_tokens ADD COLUMN expires_at TEXT;');
/** Whether a token row may still be used: it has no end, or its end has not come. */
export const tokenLive = (t: { expires_at?: string | null }) => !t.expires_at || t.expires_at > now();
/** When this server started: a temporary token made before it belongs to work that cannot still be running. */
const STARTED_AT = now();

/**
 * What the database keeps of a session: a hash of the cookie's value, as for API tokens. The database, or a backup
 * of it, holds nothing that works as a cookie. Everything on the server (the request's session, a live stream's,
 * single sign-on's link) uses this key; only the cookie carries the value itself.
 */
export const sessionKey = (raw: string) => crypto.createHash('sha256').update(raw).digest('hex');
// Sessions made before were hashed where they stand, so nobody is signed out by the change.
db.function('sullam_session_key', { deterministic: true }, (raw) => sessionKey(String(raw)));
registerMigration(
  '319_sessions_hashed',
  'UPDATE sessions SET id = sullam_session_key(id);',
);

/** False for a person who was removed or is switched off. */
export const isActive = (row: { source?: string | null; disabled_at?: string | null } | null | undefined) => !!row && row.source !== 'removed' && !row.disabled_at;

/** Platform administrators who can still sign in, leaving one person out: the last one may not be taken away. */
export const otherActiveAdmins = (exceptId: string) =>
  all<{ id: string }>("SELECT id FROM users WHERE id != ? AND roles_json LIKE '%\"admin\"%' AND source != 'removed' AND disabled_at IS NULL", exceptId).length;

/** The person, unless they were removed or switched off. For sign-in, tokens, phones, notifications and work done in their name. */
export function getActiveUser(id: string): User | undefined {
  const row = get<any>('SELECT * FROM users WHERE id = ?', id);
  return isActive(row) ? toUser(row) : undefined;
}

/**
 * The one rule for acting on a person or on data: the actor's clearance is at least the target's. Changing,
 * signing out, removing or acting as someone cleared higher, and reading what is classed higher, all ask this.
 * A target class Sullam does not know counts as the highest, and an unknown clearance as the lowest.
 */
export function mayActOn(actor: { clearance?: DataClass | string | null } | null | undefined, target: { clearance?: DataClass | string | null } | DataClass | string | null | undefined): boolean {
  const of = (v: unknown) => DATA_CLASSES.indexOf(v as DataClass);
  const targetClass = target && typeof target === 'object' ? target.clearance : target;
  const need = of(targetClass) < 0 ? DATA_CLASSES.length - 1 : of(targetClass);
  return !!actor && of(actor.clearance) >= need;
}

export function listUsers(): any[] {
  return all('SELECT * FROM users ORDER BY name').map(hydrate);
}

/** People only: integration accounts are left out (they never sign in or get assigned work). */
export function listPeople(): any[] {
  return listUsers().filter((u) => !(u.roles || []).includes('service') && u.source !== 'removed');
}

export function upsertUser(u: Partial<User> & { id?: string; email?: string; name: string; source?: string; external_id?: string; title?: string; title_ar?: string }) {
  const existing = u.id ? get('SELECT id FROM users WHERE id = ?', u.id) : u.email ? get('SELECT id FROM users WHERE email = ?', u.email) : undefined;
  const id = (existing as any)?.id || u.id || uid('u_');
  if (existing) {
    run(
      'UPDATE users SET email=COALESCE(?,email), name=?, name_ar=COALESCE(?,name_ar), title=COALESCE(?,title), title_ar=COALESCE(?,title_ar), roles_json=COALESCE(?,roles_json), groups_json=COALESCE(?,groups_json), clearance=COALESCE(?,clearance), last_seen=? WHERE id=?',
      u.email ?? null,
      u.name,
      u.name_ar ?? null,
      u.title ?? null,
      u.title_ar ?? null,
      u.roles ? J(u.roles) : null,
      u.groups ? J(u.groups) : null,
      u.clearance ?? null,
      now(),
      id,
    );
  } else {
    run(
      'INSERT INTO users (id, email, name, name_ar, title, title_ar, roles_json, groups_json, clearance, locale, source, external_id, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',
      id,
      u.email ?? null,
      u.name,
      u.name_ar ?? null,
      u.title ?? null,
      u.title_ar ?? null,
      J(u.roles || ['staff']),
      J(u.groups || []),
      u.clearance || 'internal',
      u.locale || 'en',
      u.source || 'local',
      u.external_id ?? null,
      now(),
    );
  }
  return getUserById(id)!;
}

// Said once per run: a Secure cookie set on a page that reached Sullam over plain http, from another computer.
let warnedSecureOverHttp = false;
/** Whether this request reached Sullam over https: straight, or through a proxy that says so in x-forwarded-proto. */
const overHttps = (c: Context) => new URL(c.req.url).protocol === 'https:' || (c.req.header('x-forwarded-proto') || '').split(',')[0].trim().toLowerCase() === 'https';

function warnSecureOverHttp(c: Context) {
  if (warnedSecureOverHttp) return;
  const url = new URL(c.req.url);
  const proto = (c.req.header('x-forwarded-proto') || '').split(',')[0].trim();
  // Browsers keep a Secure cookie on http only for localhost; a proxy that serves https says so in x-forwarded-proto.
  if (url.protocol !== 'http:' || proto === 'https' || isLoopbackName(url.hostname)) return;
  warnedSecureOverHttp = true;
  console.warn(
    `[sullam] warning: someone signed in over plain http (${url.host}), but the public address ${config.server.publicUrl} is https, so the sign-in cookie is marked Secure. ` +
      'If people open Sullam over plain http, their browser drops it and they land back on the sign-in page: open Sullam at its https address, or set SULLAM_PUBLIC_URL (server.publicUrl) to the http address people use. ' +
      'If a proxy in front serves https, all is well; have it send x-forwarded-proto: https and this warning goes away.',
  );
}

export function createSession(c: Context, userId: string, via = 'demo', deviceId?: string) {
  // Every way in checks first and says why in its own words; this is the last guard, for a way in that forgot.
  if (!getActiveUser(userId)) throw new Error('This account cannot sign in.');
  const raw = crypto.randomBytes(24).toString('base64url');
  const id = sessionKey(raw);
  const phone = c.get('door') === 'phone';
  const seconds = phone ? PHONE_SESSION_HOURS * 3600 : 7 * 24 * 3600;
  if (HTTPS) hostSince();
  run('INSERT INTO sessions (id, user_id, created_at, expires_at, via, device_id) VALUES (?,?,?,?,?,?)', id, userId, now(), new Date(Date.now() + seconds * 1000).toISOString(), via, deviceId ?? null);
  putSessionCookie(c, raw, seconds, phone);
  markSeen(userId);
  return id;
}

function putSessionCookie(c: Context, id: string, seconds: number, phone: boolean) {
  // Secure whenever the page is served over https (the session cookie never travels in clear): always
  // on the phone door, and on an installation whose public address is https. The phone's is Strict as
  // well: its pages are public and every call is to this same site, so nothing is lost.
  // A request that arrived over https gets a Secure cookie too, whatever the public address says (#199). A proxy
  // that claims https for a plain http browser only keeps that browser's own cookie from coming back.
  const secure = phone || HTTPS || overHttps(c);
  if (HTTPS && !phone) warnSecureOverHttp(c);
  setCookie(c, COOKIE, id, { httpOnly: true, sameSite: phone ? 'Strict' : 'Lax', path: '/', maxAge: seconds, secure });
}

// Whatever holds something open for a signed-in person (a live stream) is told when their sessions end.
type SessionsEnded = (userId: string, keep: string | null) => void;
const enders: SessionsEnded[] = [];
export const onSessionsEnded = (fn: SessionsEnded) => void enders.push(fn);

/**
 * Ends a person's sessions: all of them, or all but `keep` (their own, when they sign out everywhere else).
 * Every place that signs a person out goes through here, so what rides on a session ends with it.
 */
export function endSessions(userId: string, keep: string | null = null): number {
  const n = keep ? run('DELETE FROM sessions WHERE user_id = ? AND id != ?', userId, keep).changes : run('DELETE FROM sessions WHERE user_id = ?', userId).changes;
  for (const fn of enders) {
    try {
      fn(userId, keep);
    } catch (e) {
      console.error('[sullam] ending sessions:', e);
    }
  }
  return Number(n);
}

/**
 * Whether something a person opened on a session (a live stream) may go on: the session is still there and
 * not expired, the person can still sign in, and their roles and clearance are what they were when it
 * opened. Without a session (an API token), the person alone is asked.
 */
export function stillFor(sessionId: string | undefined, opened: Pick<User, 'id' | 'roles' | 'clearance'>): boolean {
  if (sessionId) {
    const s = get<{ user_id: string; expires_at: string }>('SELECT user_id, expires_at FROM sessions WHERE id = ?', sessionId);
    if (!s || s.user_id !== opened.id || s.expires_at <= now()) return false;
  }
  const u = getActiveUser(opened.id);
  const same = (a: string[], b: string[]) => a.length === b.length && [...a].sort().join() === [...b].sort().join();
  return !!u && u.clearance === opened.clearance && same(u.roles, opened.roles);
}

/** The person acting signed out, or lost access, while their request was arriving: answered 401. */
export class ActorChanged extends Error {
  readonly ar = 'تغيّرت صلاحياتكم أثناء وصول هذا الطلب. سجّلوا الدخول من جديد وتحقّقوا قبل أن تحاولوا مرة أخرى.';
  constructor() {
    super('Your access changed while this request was arriving. Sign in again and check before you try again.');
  }
}
/** The body of a request took too long to arrive: answered 408. */
export class BodyTooSlow extends Error {
  readonly ar = 'استغرق وصول الطلب وقتًا طويلًا. حاولوا مرة أخرى.';
  constructor() {
    super('The request took too long to arrive. Try again.');
  }
}
let bodyWaitMs = 10_000;
/** For checks: how long freshBody waits for a body. */
export const setBodyWaitForTests = (ms: number) => void (bodyWaitMs = ms);

/** Throws ActorChanged when the person acting no longer has the session, roles and clearance the request began with. */
export function mustStillAct(c: Context<AppEnv>) {
  const me = c.get('user');
  if (me && !stillFor(c.get('session'), me)) throw new ActorChanged();
}

/**
 * A request's JSON body (an empty object when there is none), for a route that changes who may do what. A body
 * can take long to arrive, so it is given at most ten seconds, and then the person acting is asked about again:
 * a request that began before they were signed out, removed or given other roles or clearance does not then
 * complete with what they had.
 */
export async function freshBody(c: Context<AppEnv>): Promise<any> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, no) => (timer = setTimeout(() => no(new BodyTooSlow()), bodyWaitMs)));
  try {
    const body = await Promise.race([c.req.json().catch(() => ({})), late]);
    mustStillAct(c);
    return body;
  } finally {
    clearTimeout(timer);
  }
}
/** The answer's status for the errors above. */
export const actStatus = (e: unknown): 401 | 408 | null => (e instanceof ActorChanged ? 401 : e instanceof BodyTooSlow ? 408 : null);

/**
 * Removes expired sessions; run at start and every few hours so the table does not grow forever. Tokens past their
 * end go too, and temporary ones (made for one piece of work, deleted when it ends) that were made before this
 * server started: a stop or a crash in between left them behind.
 */
export function pruneSessions() {
  run('DELETE FROM api_tokens WHERE expires_at IS NOT NULL AND expires_at <= ?', now());
  run("DELETE FROM api_tokens WHERE name LIKE 'Temporary:%' AND created_at < ?", STARTED_AT);
  return run('DELETE FROM sessions WHERE expires_at < ?', now()).changes;
}

export function destroySession(c: Context) {
  // loadUser has read the session, under the old name too when it carried that over on this request.
  const raw = getCookie(c, COOKIE);
  const id = c.get('session') ?? (raw ? sessionKey(raw) : undefined);
  if (id) run('DELETE FROM sessions WHERE id = ?', id);
  deleteCookie(c, COOKIE, { path: '/', secure: HTTPS || overHttps(c) });
  if (COOKIE !== OLD_COOKIE) deleteCookie(c, OLD_COOKIE, { path: '/' });
}

/** When the __Host- name came in on this installation: every session made since has only that name. */
function hostSince(): string {
  let since = getSetting<string>(HOST_SINCE);
  if (!since) setSetting(HOST_SINCE, (since = now()));
  return since;
}

/**
 * The session id this request carries. Under the old name (before the __Host- prefix) only a session
 * made before the prefix came in counts, and it moves to the new name; anything else under the old
 * name could have been planted by a neighbouring address, so it is ignored.
 */
function sessionId(c: Context): { id?: string; carried: boolean } {
  const id = getCookie(c, COOKIE);
  if (id || COOKIE === OLD_COOKIE) return { id, carried: false };
  const old = getCookie(c, OLD_COOKIE);
  return { id: old, carried: !!old };
}

function userFromToken(header?: string | null): User | undefined {
  if (!header?.startsWith('Bearer ')) return undefined;
  const token = header.slice(7).trim();
  const hash = crypto.createHash('sha256').update(token).digest('hex');
  const t = get<any>('SELECT * FROM api_tokens WHERE token_hash = ?', hash);
  if (!t || !tokenLive(t)) return undefined;
  // Only tokens granted the api (or *) scope may call the REST API; /mcp and /a2a check their own scopes.
  const scopes: string[] = JSON.parse(t.scopes_json || '[]');
  if (!scopes.includes('api') && !scopes.includes('*')) return undefined;
  run('UPDATE api_tokens SET last_used = ? WHERE id = ?', now(), t.id);
  return getActiveUser(t.user_id);
}

/** Resolves the user from the session cookie or an API token. Does not reject. */
// ---- when a person was last here ----------------------------------------------------------
// The overview's "active today" follows use, not sign-in: a session lasts seven days, so a person who signed
// in on Sunday and works every day would stop counting on Monday. A request made with the person's session
// writes the time, once every few minutes for each person. Two things are not use: the stream of live
// updates, which an open tab left alone keeps going, and a program with a token.
const SEEN_EVERY_MS = 5 * 60_000;
const seenAt = new Map<string, number>();
/** Notes that the person is here now. False when it was noted in the last few minutes. */
export function markSeen(userId: string, at = Date.now()) {
  if (at - (seenAt.get(userId) ?? 0) < SEEN_EVERY_MS) return false;
  seenAt.set(userId, at);
  run('UPDATE users SET last_seen = ? WHERE id = ?', new Date(at).toISOString(), userId);
  return true;
}
const NOT_USE = new Set(['/api/events']);

export const loadUser: MiddlewareHandler<AppEnv> = async (c, next) => {
  const { id: sid, carried } = sessionId(c);
  const door = c.get('door');
  let user: User | undefined;
  if (sid) {
    const s = get<any>('SELECT * FROM sessions WHERE id = ?', sessionKey(sid));
    // A session stays on the door it was made at: a phone's is useless on this computer and the
    // other way round. Revoking a phone deletes its sessions, so the next request is already refused.
    const fits = door === 'phone' ? !!s?.device_id : door === 'local' ? !s?.device_id : true;
    const welcome = !carried || (!!s && s.created_at < hostSince());
    if (s && s.expires_at > now() && fits && welcome) {
      if (carried) {
        putSessionCookie(c, sid, Math.max(1, Math.floor((Date.parse(s.expires_at) - Date.now()) / 1000)), !!s.device_id);
        deleteCookie(c, OLD_COOKIE, { path: '/' });
      }
      user = getActiveUser(s.user_id);
      c.set('session', s.id);
      if (s.device_id) c.set('device', s.device_id);
      if (user && !NOT_USE.has(c.req.path)) markSeen(user.id);
    }
  }
  // An API token is for programs on this computer or on a team server, never for the phone door.
  if (!user && door !== 'phone') user = userFromToken(c.req.header('authorization'));
  if (user) c.set('user', user);
  await next();
};

// ---- where a write came from ---------------------------------------------------------------
// A browser sends the session cookie with a request that another site's page makes, so a page could
// make a signed-in person's browser change things here. Browsers say where each request came from
// (Sec-Fetch-Site, Origin) and no page can change either, so a write is accepted only from Sullam's own
// pages. A system allowed to embed Sullam (SULLAM_EMBED_ORIGINS) is not one of them: the panel's requests
// come from the frame's own document, which is Sullam's, so they are same-origin whatever page holds it.
const SAFE = /^(GET|HEAD|OPTIONS)$/;
// These make a session, so they are checked without one: nobody can sign someone else's browser in.
const STARTS_SESSION = /^\/api\/(auth\/(login|demo)|setup(\/sample)?)$/;
// Bodies a page on another site can send without asking the browser first. Sullam's own pages send
// JSON, files (multipart) or recordings (octet-stream), never these. The third such body, multipart, is
// not refused here: uploads need it, from Sullam's pages and from programs holding the cookie (server/app.ts
// takes it only on the routes that take files, and refuses it on every other one). So this rule adds
// something only for a request that says nothing of where it came from (no Sec-Fetch-Site, no Origin);
// every other request from another site is already refused by where it came from.
const PLAIN_BODY = new Set(['text/plain', 'application/x-www-form-urlencoded']);

/** Sullam's own public address, the only origin trusted by name (a proxy in front may change the Host). */
const trustedOrigins = () => {
  try {
    return [new URL(config.server.publicUrl).origin.toLowerCase()];
  } catch {
    return []; // no usable public address: same-origin requests still pass by Host
  }
};

/**
 * Whether a write came from a page allowed to make it. Same origin, a request the person started
 * themselves (Sec-Fetch-Site: none) or the public address pass. A request
 * with neither header did not come from a web page (a program, a check) or comes from a browser too
 * old to say; the cookie's SameSite rule still applies to it.
 */
export function writeAllowed(r: { site?: string; origin?: string; host?: string }, trusted: string[]): boolean {
  const origin = (r.origin || '').trim().toLowerCase();
  if (origin && trusted.includes(origin)) return true;
  const site = (r.site || '').trim().toLowerCase();
  if (site) return site === 'same-origin' || site === 'none';
  if (!origin) return true;
  try {
    return new URL(origin).host === (r.host || '').trim().toLowerCase();
  } catch {
    return false; // "null": a sandboxed frame, a file, or a redirect from elsewhere
  }
}

/** Refuses a write signed by the session cookie (or one that signs in) unless it came from Sullam's own pages. Token callers pass. */
export const sameOriginWrites: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (SAFE.test(c.req.method)) return next();
  if (!c.get('session') && !STARTS_SESSION.test(c.req.path)) return next();
  const h = (name: string) => c.req.header(name) || '';
  const host = h('host') || new URL(c.req.url).host;
  if (!writeAllowed({ site: h('sec-fetch-site'), origin: h('origin'), host }, trustedOrigins()))
    return c.json({ error: 'That request did not come from Sullam, so nothing was changed. Reload the page and try again.', error_ar: 'لم يصدر هذا الطلب من سُلّم، فلم يتغيّر شيء. أعيدوا تحميل الصفحة وحاولوا مرة أخرى.' }, 403);
  if (PLAIN_BODY.has(h('content-type').split(';')[0].trim().toLowerCase()))
    return c.json({ error: 'Send this as JSON.', error_ar: 'أرسلوا هذا بصيغة JSON.' }, 415);
  await next();
};

// ---- which computer a request came from ------------------------------------------------------
// Sign-in tries are counted for each client as well as for each account (server/signin.ts). The client is
// the address the connection came from. Behind a proxy that is the proxy for everyone, so the address the
// proxy passes on (X-Forwarded-For) is believed, but only from a proxy named in SULLAM_TRUSTED_PROXIES
// (trustedProxies in the config file): anyone else could write whatever they liked in that header.
const plainAddress = (a: string) => a.trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/^::ffff:(?=\d+\.)/, '');
const isProxy = (address: string, trusted: string[]) => trusted.some((t) => (t === 'loopback' ? isLoopbackName(address) : plainAddress(t) === address));

/** The client's address as far as it can be trusted, or 'local' when the request did not come over the network (a check, the app itself). */
export function clientAddress(socketAddress: string | null | undefined, forwardedFor: string | null | undefined, trusted: string[] = config.trustedProxies): string {
  const direct = plainAddress(socketAddress || '');
  if (!direct) return 'local';
  if (!isProxy(direct, trusted)) return direct;
  // The proxy appends who it heard from: read from the right, past any further trusted proxies.
  const hops = (forwardedFor || '').split(',').map(plainAddress).filter(Boolean);
  while (hops.length && isProxy(hops[hops.length - 1], trusted)) hops.pop();
  const client = hops.pop();
  return client && /^[0-9a-f.:]{2,45}$/.test(client) ? client : direct;
}

/** The client this request came from (see clientAddress). */
export function clientOf(c: Context): string {
  const socket = (c.env as any)?.incoming?.socket?.remoteAddress as string | undefined;
  return clientAddress(socket, c.req.header('x-forwarded-for'));
}

export const requireUser: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (!c.get('user')) return c.json({ error: 'Sign in first.' }, 401);
  await next();
};

export function requirePerm(permission: string): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const u = c.get('user');
    if (!u) return c.json({ error: 'Sign in first.' }, 401);
    if (!can(u, permission)) return c.json({ error: `Your role cannot do this (${permission}).` }, 403);
    await next();
  };
}

export function newApiToken(userId: string, name: string, scopes: string[] = ['mcp'], o: { expiresInMs?: number } = {}) {
  const token = 'sk_sullam_' + crypto.randomBytes(24).toString('base64url');
  const hash = crypto.createHash('sha256').update(token).digest('hex');
  const id = uid('tok_');
  const expires = o.expiresInMs ? new Date(Date.now() + o.expiresInMs).toISOString() : null;
  run('INSERT INTO api_tokens (id, name, token_hash, user_id, scopes_json, created_at, expires_at) VALUES (?,?,?,?,?,?,?)', id, name, hash, userId, J(scopes), now(), expires);
  return { id, token };
}
