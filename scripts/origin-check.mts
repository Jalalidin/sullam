// Where a change comes from, on a team server whose public address is https: a change signed by the
// session cookie is taken only from Sullam's own pages, not from a system listed in SULLAM_EMBED_ORIGINS
// (the embedded panel's own requests are same-origin and pass), programs with a token are unaffected,
// single sign-on finishes only in the browser that started it, and the session cookie carries the __Host-
// prefix (a session from before the prefix moves over once, and signing out there ends it).
// Usage: node --import tsx scripts/origin-check.mts
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SignJWT, exportJWK, generateKeyPair } from 'jose';

const PUBLIC = 'https://sullam.example.org';
const HOST = 'sullam.example.org';
const EMBED = 'https://leasing.example.org';
const IDP = 'https://idp.example.org';
process.env.SULLAM_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'sullam-origin-data-'));
process.env.SULLAM_PACK_DIR = 'packs/starter';
process.env.SULLAM_DEMO_FAST ??= '1';
process.env.SULLAM_PUBLIC_URL = PUBLIC;
process.env.SULLAM_EMBED_ORIGINS = EMBED;
process.env.SULLAM_SETUP_CODE = 'origin-check-code'; // a public address: the first run asks for the code
delete process.env.SULLAM_DESKTOP;
delete process.env.SULLAM_LAUNCH_TOKEN;
delete process.env.SULLAM_AUTH_MODE;

const { boot } = await import('../server/boot.ts');
const app = await boot({ quiet: true });
const { get, run } = await import('../server/db.ts');
const { newApiToken, writeAllowed, sessionKey } = await import('../server/auth.ts');
const { setKv } = await import('../server/admin/store.ts');

let failures = 0;
function check(label: string, ok: boolean, extra?: any) {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${!ok && extra !== undefined ? '  ' + JSON.stringify(extra).slice(0, 700) : ''}`);
}

type Jar = Record<string, string>;
type Reply = { status: number; body: any; text: string; headers: Headers; cookies: string[] };
/** One request. Headers given as '' are left out, the way a program or an older browser sends them. */
async function send(headers: Record<string, string>, jar: Jar | null, method: string, p: string, body?: any): Promise<Reply> {
  const cookie = jar ? Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ') : '';
  const all: Record<string, string> = { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...(cookie ? { cookie } : {}), ...headers };
  for (const k of Object.keys(all)) if (all[k] === '') delete all[k];
  const res = await app.fetch(new Request('http://x' + p, { method, headers: all, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body), redirect: 'manual' }));
  const cookies = res.headers.getSetCookie();
  // Keep what the server set, as a browser would (a cleared cookie comes back with Max-Age=0).
  if (jar)
    for (const line of cookies) {
      const [pair] = line.split(';');
      const [k, ...v] = pair.split('=');
      if (/max-age=0/i.test(line) || v.join('=') === '') delete jar[k.trim()];
      else jar[k.trim()] = v.join('=');
    }
  const text = await res.text();
  let parsed: any = null;
  try {
    parsed = JSON.parse(text);
  } catch {
    /* not JSON */
  }
  return { status: res.status, body: parsed, text, headers: res.headers, cookies };
}
/** Sullam's own page in a browser. */
const page = (jar: Jar | null, method: string, p: string, body?: any, extra: Record<string, string> = {}) =>
  send({ host: HOST, ...(method === 'GET' ? { 'sec-fetch-site': 'none' } : { origin: PUBLIC, 'sec-fetch-site': 'same-origin' }), ...extra }, jar, method, p, body);
const flags = (line?: string) => (line || '').split(';').slice(1).map((s) => s.trim().toLowerCase());
const userByEmail = (email: string) => get<any>('SELECT id FROM users WHERE lower(email) = ?', email);

// ---- the rule itself ------------------------------------------------------------------------------
{
  const t = [PUBLIC];
  check('same origin passes', writeAllowed({ site: 'same-origin', origin: PUBLIC, host: HOST }, t));
  check('a request the person started passes', writeAllowed({ site: 'none', host: HOST }, t));
  check('a neighbouring site is refused', !writeAllowed({ site: 'same-site', origin: 'https://wiki.example.org', host: HOST }, t));
  check('another site is refused', !writeAllowed({ site: 'cross-site', origin: 'https://elsewhere.example.net', host: HOST }, t));
  check('an embedding system is refused like any other site', !writeAllowed({ site: 'same-site', origin: EMBED, host: HOST }, t) && !writeAllowed({ origin: EMBED, host: HOST }, t));
  check('without Sec-Fetch-Site, Origin must match the host or the public address', writeAllowed({ origin: 'http://localhost:5173', host: 'localhost:5173' }, t) && writeAllowed({ origin: PUBLIC, host: '10.0.0.5:4310' }, t) && !writeAllowed({ origin: 'https://wiki.example.org', host: HOST }, t));
  check('an opaque origin ("null") is refused', !writeAllowed({ origin: 'null', host: HOST }, t));
  check('a request with neither header (a program) passes', writeAllowed({ host: HOST }, t));
}

// ---- first run, and the cookie --------------------------------------------------------------------
const admin: Jar = {};
const SETUP = { kind: 'team', name: 'First Admin', email: 'admin@example.org', org: 'Example Org', password: 'Quiet-River-Lantern-42', code: 'origin-check-code' };
{
  const away = await send({ host: HOST, origin: 'https://wiki.example.org', 'sec-fetch-site': 'same-site' }, {}, 'POST', '/api/setup', SETUP);
  const still = await page(null, 'GET', '/api/setup');
  check('first-run setup from another site is refused, and nothing is set up', away.status === 403 && !away.cookies.length && still.body?.needed === true, [away.status, still.body]);
  check('…with the reason in English and Arabic', typeof away.body?.error === 'string' && typeof away.body?.error_ar === 'string', away.body);
}
const setup = await page(admin, 'POST', '/api/setup', SETUP);
check('first-run setup from Sullam\'s own page works', setup.status === 200 && !!setup.body?.user?.id, setup);
const ADMIN = setup.body?.user?.id;
{
  const line = setup.cookies.find((c) => c.startsWith('__Host-sullam_session='));
  const f = flags(line);
  check('on https the session cookie is __Host-sullam_session: Secure, HttpOnly, Path=/, no Domain', !!line && f.includes('secure') && f.includes('httponly') && f.includes('path=/') && !f.some((x) => x.startsWith('domain=')), setup.cookies);
  check('…and nothing under the old name', !setup.cookies.some((c) => c.startsWith('sullam_session=')), setup.cookies);
}

// ---- changes signed by the session cookie ---------------------------------------------------------
const NEW = (email: string) => ({ name: 'New Person', email, password: 'Copper-Kettle-Morning-7', roles: ['admin'] });
{
  const sibling = await send({ host: HOST, origin: 'https://wiki.example.org', 'sec-fetch-site': 'same-site' }, admin, 'POST', '/api/admin/users', NEW('a@example.org'));
  check('a page on a neighbouring site cannot add a person with the admin\'s cookie', sibling.status === 403 && !userByEmail('a@example.org'), sibling);
  const other = await send({ host: HOST, origin: 'https://elsewhere.example.net', 'sec-fetch-site': 'cross-site' }, admin, 'POST', '/api/admin/users', NEW('b@example.org'));
  check('…nor a page on another site', other.status === 403 && !userByEmail('b@example.org'), other);
  const older = await send({ host: HOST, origin: 'https://wiki.example.org' }, admin, 'POST', '/api/admin/users', NEW('c@example.org'));
  check('…nor one from a browser that sends Origin only', older.status === 403 && !userByEmail('c@example.org'), older);
  const opaque = await send({ host: HOST, origin: 'null' }, admin, 'POST', '/api/admin/users', NEW('d@example.org'));
  check('…nor one from a sandboxed frame or a file (Origin: null)', opaque.status === 403 && !userByEmail('d@example.org'), opaque);
  const chat = await send({ host: HOST, origin: 'https://elsewhere.example.net', 'sec-fetch-site': 'cross-site' }, admin, 'POST', '/api/chat', { prompt: 'Hello' });
  check('…nor start work in the admin\'s name', chat.status === 403, chat);
  const plain = await page(admin, 'POST', '/api/admin/users', JSON.stringify(NEW('e@example.org')), { 'content-type': 'text/plain;charset=UTF-8' });
  check('a plain-text body is refused with 415, and nothing is added', plain.status === 415 && !userByEmail('e@example.org'), plain);
  const form = await page(admin, 'POST', '/api/admin/users', 'name=x', { 'content-type': 'application/x-www-form-urlencoded' });
  check('…and so is a form body', form.status === 415, form);
  const own = await page(admin, 'POST', '/api/admin/users', NEW('f@example.org'));
  check('Sullam\'s own page adds the person', own.status === 200 && !!userByEmail('f@example.org'), own);
  const read = await send({ host: HOST, origin: 'https://elsewhere.example.net', 'sec-fetch-site': 'cross-site' }, admin, 'GET', '/api/me');
  check('reading is unchanged (a link from elsewhere still opens Sullam)', read.status === 200 && read.body?.user?.id === ADMIN, read.status);
  const embed = await send({ host: HOST, origin: EMBED, 'sec-fetch-site': 'same-site' }, admin, 'PATCH', '/api/me/prefs', { answerLength: 'short' });
  const embedOld = await send({ host: HOST, origin: EMBED }, admin, 'PATCH', '/api/me/prefs', { answerLength: 'short' });
  check('a page of a system listed in SULLAM_EMBED_ORIGINS cannot make a change with the cookie', embed.status === 403 && embedOld.status === 403, [embed.status, embedOld.status]);
  // The embedded panel is Sullam's own page inside the frame: its requests are same-origin, whatever page holds it.
  const frame = await send({ host: HOST, origin: PUBLIC, 'sec-fetch-site': 'same-origin', 'sec-fetch-dest': 'empty' }, admin, 'PATCH', '/api/me/prefs', { answerLength: 'short' });
  check('the embedded panel itself still makes changes (same origin)', frame.status === 200, frame);
  const proxy = await send({ host: '10.0.0.5:4310', origin: PUBLIC }, admin, 'PATCH', '/api/me/prefs', { answerLength: 'short' });
  check('behind a proxy that rewrites the host, the public address counts as Sullam', proxy.status === 200, proxy);
  const dev = await send({ host: 'localhost:5173', origin: 'http://localhost:5173', 'sec-fetch-site': 'same-origin' }, admin, 'PATCH', '/api/me/prefs', { answerLength: 'short' });
  check('the development server (Vite on 5173, same origin) works', dev.status === 200, dev);
  const program = await send({ host: HOST }, admin, 'PATCH', '/api/me/prefs', { answerLength: 'balanced' });
  check('a program holding the cookie (no Origin, no Sec-Fetch-Site) is unaffected', program.status === 200, program);
  const { token } = newApiToken(ADMIN, 'origin check', ['api']);
  const viaToken = await send({ host: HOST, origin: 'https://elsewhere.example.net', 'sec-fetch-site': 'cross-site', authorization: `Bearer ${token}` }, null, 'PATCH', '/api/me/prefs', { answerLength: 'detailed' });
  check('a caller with an API token is unaffected', viaToken.status === 200, viaToken);
}

// ---- signing in --------------------------------------------------------------------------------------
{
  const away: Jar = {};
  const fromAway = await send({ host: HOST, origin: 'https://elsewhere.example.net', 'sec-fetch-site': 'cross-site' }, away, 'POST', '/api/auth/login', { email: SETUP.email, password: SETUP.password });
  check('signing in from another site\'s page is refused, with no cookie', fromAway.status === 403 && !fromAway.cookies.length, fromAway);
  const here: Jar = {};
  const fromHere = await page(here, 'POST', '/api/auth/login', { email: SETUP.email, password: SETUP.password });
  check('signing in on Sullam\'s own page works', fromHere.status === 200 && !!here['__Host-sullam_session'], fromHere);
}

// ---- sessions from before the prefix ------------------------------------------------------------------
{
  const old = crypto.randomBytes(24).toString('base64url');
  run('INSERT INTO sessions (id, user_id, created_at, expires_at, via) VALUES (?,?,?,?,?)', sessionKey(old), ADMIN, '2026-01-01T00:00:00.000Z', new Date(Date.now() + 3600_000).toISOString(), 'password');
  const jar: Jar = { sullam_session: old };
  const me = await page(jar, 'GET', '/api/me');
  check('a session from before the prefix still works under the old name', me.body?.user?.id === ADMIN, me.body);
  check('…and moves to the new name', jar['__Host-sullam_session'] === old && !('sullam_session' in jar), jar);
  const again = await page(jar, 'GET', '/api/me');
  check('…and keeps working there', again.body?.user?.id === ADMIN, again.body);
  const planted = await page({ sullam_session: admin['__Host-sullam_session'] }, 'GET', '/api/me');
  check('a session made since is not accepted under the old name (a neighbouring site could set that one)', planted.status === 200 && planted.body?.user === null, planted.body);
  const old2 = crypto.randomBytes(24).toString('base64url');
  run('INSERT INTO sessions (id, user_id, created_at, expires_at, via) VALUES (?,?,?,?,?)', sessionKey(old2), ADMIN, '2026-01-01T00:00:00.000Z', new Date(Date.now() + 3600_000).toISOString(), 'password');
  const leaving: Jar = { sullam_session: old2 };
  const out = await page(leaving, 'POST', '/api/auth/logout', {});
  check('signing out on the request that still carries the old name ends that session too', out.status === 200 && !get('SELECT 1 FROM sessions WHERE id = ?', sessionKey(old2)) && !leaving['__Host-sullam_session'] && !leaving.sullam_session, { status: out.status, jar: Object.keys(leaving) });
}

// ---- single sign-on ---------------------------------------------------------------------------------
{
  const { publicKey, privateKey } = await generateKeyPair('RS256', { extractable: true });
  const jwk = { ...(await exportJWK(publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' };
  // A stand-in identity provider: the code it hands back is the nonce of the sign-in, so its token matches.
  const realFetch = globalThis.fetch;
  const reply = (body: any) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  globalThis.fetch = (async (input: any, init?: any) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (!url.startsWith(IDP)) return realFetch(input, init);
    if (url === `${IDP}/.well-known/openid-configuration`)
      return reply({ issuer: IDP, authorization_endpoint: `${IDP}/authorize`, token_endpoint: `${IDP}/token`, jwks_uri: `${IDP}/jwks`, code_challenge_methods_supported: ['S256'] });
    if (url === `${IDP}/jwks`) return reply({ keys: [jwk] });
    if (url === `${IDP}/token`) {
      const nonce = new URLSearchParams(String(init?.body || '')).get('code') || '';
      const idToken = await new SignJWT({ nonce, email: 'sso.person@example.org', email_verified: true, name: 'SSO Person' })
        .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
        .setIssuer(IDP)
        .setAudience('sullam-web')
        .setSubject('person-1')
        .setIssuedAt()
        .setExpirationTime('5m')
        .sign(privateKey);
      return reply({ id_token: idToken, token_type: 'Bearer' });
    }
    return new Response('not found', { status: 404 });
  }) as typeof fetch;
  setKv('oidc', { enabled: true, issuer: IDP, clientId: 'sullam-web', authMethod: 'none', autoCreate: true });

  /** Starts a sign-in in a browser; answers where the identity provider would send that browser back. */
  const start = async (jar: Jar) => {
    const r = await page(jar, 'GET', '/api/auth/oidc/start');
    const to = new URL(r.headers.get('location') || `${IDP}/none`);
    return { r, back: `/api/auth/oidc/callback?code=${encodeURIComponent(to.searchParams.get('nonce') || '')}&state=${encodeURIComponent(to.searchParams.get('state') || '')}` };
  };

  const mine: Jar = {};
  const a = await start(mine);
  const mark = a.r.cookies.find((c) => c.startsWith('__Host-sullam_oidc='));
  const f = flags(mark);
  check('starting single sign-on leaves a short-lived mark in this browser: __Host-, Secure, HttpOnly, Lax', a.r.status === 302 && !!mark && f.includes('secure') && f.includes('httponly') && f.includes('samesite=lax') && f.includes('path=/') && f.some((x) => x.startsWith('max-age=')), a.r.cookies);
  const done = await page(mine, 'GET', a.back);
  check('the same browser finishes signing in', done.status === 302 && !!mine['__Host-sullam_session'] && !mine['__Host-sullam_oidc'], { status: done.status, text: done.text.slice(0, 200), jar: Object.keys(mine) });
  const who = await page(mine, 'GET', '/api/me');
  check('…as the person the provider named', who.body?.user?.email === 'sso.person@example.org', who.body?.user);

  const theirs: Jar = {};
  const b = await start(theirs);
  const victim: Jar = {};
  const elsewhere = await page(victim, 'GET', b.back);
  check('the return opened in a browser that did not start the sign-in is refused, with no session', elsewhere.status === 403 && !victim['__Host-sullam_session'] && /another browser/.test(elsewhere.text), { status: elsewhere.status, jar: Object.keys(victim) });
  const own: Jar = {};
  await start(own);
  const c = await start(theirs);
  const crossed = await page(own, 'GET', c.back);
  check('…even when that browser has a sign-in of its own under way', crossed.status === 403 && !own['__Host-sullam_session'], { status: crossed.status, jar: Object.keys(own) });
  globalThis.fetch = realFetch;
}

// ---- "Active today" follows use, not sign-in (#683) -------------------------------------------------------
// A session lasts seven days. A person who signed in three days ago and opens Sullam today is active today.
{
  const { markSeen } = (await import('../server/auth.ts')) as any;
  const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();
  const seen = (id: string) => get<any>('SELECT last_seen FROM users WHERE id = ?', id)?.last_seen as string | null;
  const person = (id: string, name: string) => {
    run("INSERT INTO users (id, email, name, roles_json, groups_json, clearance, locale, source, created_at, last_seen) VALUES (?, ?, ?, '[]', '[]', 'internal', 'en', 'local', ?, ?)", id, `${id}@sullam.example.org`, name, daysAgo(30), daysAgo(3));
    const sid = `sess-${id}`;
    run('INSERT INTO sessions (id, user_id, created_at, expires_at, via) VALUES (?, ?, ?, ?, ?)', sessionKey(sid), id, daysAgo(3), new Date(Date.now() + 4 * 86_400_000).toISOString(), 'local');
    return { '__Host-sullam_session': sid } as Jar;
  };
  const activeToday = () => get<any>("SELECT COUNT(*) AS n FROM users WHERE last_seen > ?", daysAgo(1)).n as number;

  const jar = person('u_seen_1', 'Reem Test');
  const before = activeToday();
  const me = await page(jar, 'GET', '/api/me');
  check('a person with a three-day-old session who opens Sullam today is active today', me.status === 200 && activeToday() === before + 1 && Date.now() - Date.parse(seen('u_seen_1') || '') < 60_000, { status: me.status, before, after: activeToday(), seen: seen('u_seen_1') });

  // Not written again on every request: once every few minutes for each person.
  const first = seen('u_seen_1');
  await new Promise((r) => setTimeout(r, 15));
  await page(jar, 'GET', '/api/me');
  check('it is written once every few minutes, not on every request', seen('u_seen_1') === first && typeof markSeen === 'function' && markSeen('u_seen_1', Date.now() + 60_000) === false && markSeen('u_seen_1', Date.now() + 6 * 60_000) === true, { first, again: seen('u_seen_1') });

  // An open tab left alone keeps its stream of live updates going: that is not the person using Sullam.
  const idle = person('u_seen_2', 'Idle Test');
  const stream = await app.fetch(new Request(`${PUBLIC}/api/events`, { headers: { cookie: `__Host-sullam_session=${idle['__Host-sullam_session']}`, host: HOST, 'x-forwarded-proto': 'https' } }));
  await stream.body?.cancel().catch(() => {});
  check('the stream of live updates alone does not count as use', stream.status === 200 && Date.now() - Date.parse(seen('u_seen_2') || '') > 2 * 86_400_000, { status: stream.status, seen: seen('u_seen_2') });

  // A program with a token is not a person at work.
  const robot = 'u_seen_3';
  person(robot, 'Token Test');
  const tok = newApiToken(robot, 'check');
  const viaToken = await app.fetch(new Request(`${PUBLIC}/api/me`, { headers: { authorization: `Bearer ${tok.token ?? tok}`, host: HOST, 'x-forwarded-proto': 'https' } }));
  check('a program with a token does not count as the person being active', viaToken.status === 200 && Date.now() - Date.parse(seen(robot) || '') > 2 * 86_400_000, { status: viaToken.status, seen: seen(robot) });
}

console.log(failures ? `\n${failures} check(s) failed.` : '\nAll origin checks passed.');
process.exit(failures ? 1 : 0);
