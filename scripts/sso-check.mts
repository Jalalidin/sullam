// Single sign-on and the accounts already in Sullam: a first sign-in joins an existing account by email only when
// the identity provider says it checked that email (or an administrator chose to trust what it sends), never an
// account with a password or administrator rights, and never by making a second account under the same email.
// Those accounts are linked by their owner, signed in with their password, from Settings → General. A stand-in
// identity provider signs the tokens; the sign-in runs from start to return as a browser makes it.
// Usage: node --import tsx scripts/sso-check.mts
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SignJWT, exportJWK, generateKeyPair } from 'jose';

const PUBLIC = 'https://sullam.example.org';
const HOST = 'sullam.example.org';
const IDP = 'https://idp.example.org';
process.env.SULLAM_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'sullam-sso-data-'));
process.env.SULLAM_PACK_DIR = 'packs/starter';
process.env.SULLAM_DEMO_FAST ??= '1';
process.env.SULLAM_PUBLIC_URL = PUBLIC;
process.env.SULLAM_SETUP_CODE = 'sso-check-code';
delete process.env.SULLAM_DESKTOP;
delete process.env.SULLAM_LAUNCH_TOKEN;
delete process.env.SULLAM_AUTH_MODE;
delete process.env.SULLAM_EMBED_ORIGINS;

const { boot } = await import('../server/boot.ts');
const app = await boot({ quiet: true });
const { all, get, run } = await import('../server/db.ts');
const { upsertUser } = await import('../server/auth.ts');
const { setPassword } = await import('../server/signin.ts');
const { setKv, getKv } = await import('../server/admin/store.ts');

let failures = 0;
function check(label: string, ok: boolean, extra?: any) {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${!ok && extra !== undefined ? '  ' + JSON.stringify(extra).slice(0, 700) : ''}`);
}

type Jar = Record<string, string>;
type Reply = { status: number; body: any; text: string; location: string };
/** A request from Sullam's own page in a browser holding `jar`; `site` says where a write comes from. */
async function page(jar: Jar, method: string, p: string, body?: any, site = 'same-origin'): Promise<Reply> {
  const cookie = Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ');
  const headers: Record<string, string> = { host: HOST, ...(cookie ? { cookie } : {}), ...(method === 'GET' ? { 'sec-fetch-site': 'none' } : { origin: site === 'same-origin' ? PUBLIC : 'https://elsewhere.example.net', 'sec-fetch-site': site }) };
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await app.fetch(new Request('http://x' + p, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual' }));
  for (const line of res.headers.getSetCookie()) {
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
    /* a page, not JSON */
  }
  return { status: res.status, body: parsed, text, location: res.headers.get('location') || '' };
}
const SESSION = '__Host-sullam_session';

// ---- a stand-in identity provider: the code it hands back is the sign-in's nonce, the token says `said` --------
const { publicKey, privateKey } = await generateKeyPair('RS256', { extractable: true });
const jwk = { ...(await exportJWK(publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' };
let said: { sub: string; claims: Record<string, any> } = { sub: 'nobody', claims: {} };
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
    const idToken = await new SignJWT({ nonce, ...said.claims })
      .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
      .setIssuer(IDP)
      .setAudience('sullam-web')
      .setSubject(said.sub)
      .setIssuedAt()
      .setExpirationTime('5m')
      .sign(privateKey);
    return reply({ id_token: idToken, token_type: 'Bearer' });
  }
  return new Response('not found', { status: 404 });
}) as typeof fetch;
setKv('oidc', { ...getKv<any>('oidc', {}), enabled: true, issuer: IDP, clientId: 'sullam-web', authMethod: 'none', autoCreate: true });

/** Where the provider would send the browser back after the sign-in that `to` (its address) starts. */
const backFrom = (to: string) => {
  const u = new URL(to || `${IDP}/none`);
  return `/api/auth/oidc/callback?code=${encodeURIComponent(u.searchParams.get('nonce') || '')}&state=${encodeURIComponent(u.searchParams.get('state') || '')}`;
};
/** A whole single sign-on in a fresh browser, as the provider's person `sub` whose token says `claims`. */
async function ssoAs(sub: string, claims: Record<string, any>) {
  said = { sub, claims };
  const jar: Jar = {};
  const s = await page(jar, 'GET', '/api/auth/oidc/start');
  const back = await page(jar, 'GET', backFrom(s.location));
  const me = jar[SESSION] ? (await page(jar, 'GET', '/api/me')).body?.user : null;
  return { status: back.status, text: back.text, me, jar };
}
const PW = 'Copper-Harbour-Lantern-58';
const person = async (name: string, email: string, roles: string[], password: boolean) => {
  const u = upsertUser({ name, email, roles, groups: [], clearance: roles.includes('admin') ? 'secret' : 'internal', source: 'local' });
  if (password) await setPassword(u.id, PW, 'system');
  return u;
};
const linkOf = (id: string) => get<any>('SELECT external_id FROM users WHERE id = ?', id)?.external_id as string | null;
const lines = (action: string, subject: string) => all<any>('SELECT summary, data_json FROM ledger WHERE action = ? AND subject = ? ORDER BY seq', action, subject);

// ---- the administrator made at setup, with a password ---------------------------------------------------
const hala = await person('Hala Example', 'hala.admin@example.org', ['admin', 'security_admin'], true);
const noClaim = await ssoAs('idp-hala-1', { email: 'Hala.Admin@example.org', name: 'Hala' });
check('a token carrying the administrator\'s email but no email_verified is refused, and no session is made', noClaim.status === 403 && !noClaim.me && !noClaim.jar[SESSION] && !linkOf(hala.id), { status: noClaim.status, me: noClaim.me });
check('…the page says how to link instead, in English and Arabic', /Link single sign-on/.test(noClaim.text) && /ربط الدخول الموحّد/.test(noClaim.text), noClaim.text.slice(0, 300));
const refused = lines('identity.link.refused', hala.id);
check('…and the refusal is in the activity record, with why', refused.length === 1 && JSON.parse(refused[0].data_json).reason === 'unchecked', refused);
const verified = await ssoAs('idp-hala-2', { email: 'hala.admin@example.org', email_verified: true, name: 'Hala' });
check('even a checked email does not link an account with a password or administrator rights', verified.status === 403 && !verified.me && !linkOf(hala.id) && JSON.parse(lines('identity.link.refused', hala.id)[1]?.data_json || '{}').reason === 'owner', verified.status);

// ---- someone with neither, no password ---------------------------------------------------------------------
const jassim = await person('Jassim Example', 'jassim@example.org', ['staff'], false);
const unsaid = await ssoAs('idp-jassim', { email: 'jassim@example.org', name: 'Jassim' });
check('an account without a password is not joined on an email the provider did not say it checked', unsaid.status === 403 && !unsaid.me && !linkOf(jassim.id), unsaid.status);
const before = get<any>('SELECT roles_json, clearance, source FROM users WHERE id = ?', jassim.id);
const denied = await ssoAs('idp-jassim', { email: 'jassim@example.org', email_verified: false, name: 'Someone Else', groups: ['g'] });
const after = get<any>('SELECT name, roles_json, clearance, source FROM users WHERE id = ?', jassim.id);
check('an email the provider says it did not check makes no second account over the first, and changes nothing in it', denied.status === 403 && !denied.me && after.name === 'Jassim Example' && after.roles_json === before.roles_json && after.source === 'local' && (get<any>('SELECT COUNT(*) AS n FROM users WHERE lower(email) = ?', 'jassim@example.org')?.n as number) === 1, { denied: denied.status, after });
const linked = await ssoAs('idp-jassim', { email: 'jassim@example.org', email_verified: true, name: 'Jassim' });
check('a checked email still links such an account, and signs its person in', linked.status === 302 && linked.me?.id === jassim.id && linkOf(jassim.id) === `${IDP}|idp-jassim`, { status: linked.status, me: linked.me?.id });
const again = await ssoAs('idp-jassim', { email: 'jassim@example.org', name: 'Jassim' });
check('…and once linked, later sign-ins need no email at all', again.status === 302 && again.me?.id === jassim.id, again.status);
const fresh = await ssoAs('idp-new', { email: 'new.person@example.org', name: 'New Person' });
check('someone new is still made an account on their first sign-in', fresh.status === 302 && !!fresh.me && fresh.me.email === 'new.person@example.org', { status: fresh.status, text: fresh.text.slice(0, 200) });
const text = await person('Kholoud Example', 'kholoud@example.org', ['staff'], false);
const asText = await ssoAs('idp-kholoud', { email: 'kholoud@example.org', email_verified: 'true', name: 'Kholoud' });
check('a provider that says "true" as text is taken at its word', asText.status === 302 && asText.me?.id === text.id, asText.status);

// ---- an administrator may trust what the provider sends; it is written down and other admins are told ------
const bareJar: Jar = {};
const login = await page(bareJar, 'POST', '/api/auth/login', { email: 'hala.admin@example.org', password: PW });
check('the administrator signs in with their password', login.status === 200 && !!bareJar[SESSION], login.status);
const second = await person('Latifa Example', 'latifa.admin@example.org', ['admin'], true);
const trust = await page(bareJar, 'PUT', '/api/admin/identity', { trustEmail: true });
const widened = all<any>("SELECT summary FROM ledger WHERE action = 'identity.sso.widened' ORDER BY seq DESC LIMIT 1")[0];
const told = get<any>("SELECT title FROM notifications WHERE user_id = ? AND title LIKE '%single sign-on%' ORDER BY created_at DESC LIMIT 1", second.id);
check('trusting the provider\'s email is saved, recorded as letting more in, and other administrators hear of it', trust.status === 200 && trust.body?.config?.trustEmail === true && /did not say it checked/.test(widened?.summary || '') && !!told, { status: trust.status, widened, told });
const mona = await person('Mona Example', 'mona@example.org', ['staff'], false);
const trusted = await ssoAs('idp-mona', { email: 'mona@example.org', name: 'Mona' });
check('…then an email without email_verified links an account with no password', trusted.status === 302 && trusted.me?.id === mona.id, trusted.status);
const stillNot = await ssoAs('idp-hala-3', { email: 'hala.admin@example.org', name: 'Hala' });
check('…but never the administrator\'s', stillNot.status === 403 && !stillNot.me && !linkOf(hala.id), stillNot.status);
const plainNo = await ssoAs('idp-other', { email: 'latifa.admin@example.org', email_verified: false, name: 'Latifa' });
check('…nor an email the provider says it did not check', plainNo.status === 403 && !plainNo.me, plainNo.status);
await page(bareJar, 'PUT', '/api/admin/identity', { trustEmail: false });

// ---- allowed email domains: decided on an email the provider says it checked, as linking is -----------------
await page(bareJar, 'PUT', '/api/admin/identity', { domains: 'example.org' });
const domUnsaid = await ssoAs('idp-dom-unsaid', { email: 'dom.unsaid@example.org', name: 'Dom Unsaid' });
check('with allowed domains, an email the provider does not say it checked is refused, and no account is made', domUnsaid.status === 403 && !domUnsaid.me && !get<any>('SELECT 1 AS x FROM users WHERE lower(email) = ?', 'dom.unsaid@example.org'), domUnsaid.status);
check('…the page says why, in English and Arabic', /did not say it checked your email/.test(domUnsaid.text) && /لم تذكر خدمة الدخول/.test(domUnsaid.text), domUnsaid.text.slice(0, 300));
const domText = await ssoAs('idp-dom-text', { email: 'dom.text@example.org', email_verified: 'false', name: 'Dom Text' });
check('…and so is one it says it did not check, written as text', domText.status === 403 && !domText.me, domText.status);
const domOther = await ssoAs('idp-dom-other', { email: 'dom@elsewhere.example', email_verified: true, name: 'Dom Other' });
check('…and a checked email of another domain', domOther.status === 403 && !domOther.me, domOther.status);
const domOk = await ssoAs('idp-dom-ok', { email: 'dom.ok@example.org', email_verified: true, name: 'Dom Ok' });
check('…while a checked email of an allowed domain signs in', domOk.status === 302 && domOk.me?.email === 'dom.ok@example.org', domOk.status);
await page(bareJar, 'PUT', '/api/admin/identity', { trustEmail: true });
const domTrusted = await ssoAs('idp-dom-trusted', { email: 'dom.trusted@example.org', name: 'Dom Trusted' });
const domStillNo = await ssoAs('idp-dom-text', { email: 'dom.text@example.org', email_verified: 'false', name: 'Dom Text' });
check('trusting the provider\'s email lets an allowed domain in without email_verified, but not one it says it did not check', domTrusted.status === 302 && !!domTrusted.me && domStillNo.status === 403, { trusted: domTrusted.status, no: domStillNo.status });
await page(bareJar, 'PUT', '/api/admin/identity', { trustEmail: false, domains: '' });

// ---- the owner links their own account, signed in with their password --------------------------------------
const meBefore = (await page(bareJar, 'GET', '/api/me')).body;
check('the account page knows single sign-on is on and this account is not linked yet', meBefore?.signIn?.sso === true && meBefore?.ssoLinked === false, { sso: meBefore?.signIn, linked: meBefore?.ssoLinked });
const cross = await page(bareJar, 'POST', '/api/auth/oidc/link', {}, 'cross-site');
check('another site cannot start linking for them', cross.status === 403 && !cross.body?.url, cross.status);
said = { sub: 'idp-hala-own', claims: { email: 'hala@idp.example.org', name: 'Hala' } };
const begin = await page(bareJar, 'POST', '/api/auth/oidc/link', {});
check('signed in with their password, they start linking', begin.status === 200 && String(begin.body?.url || '').startsWith(`${IDP}/authorize`), begin);
const otherBrowser: Jar = {};
const wrongBrowser = await page(otherBrowser, 'GET', backFrom(begin.body?.url));
check('the return opened in another browser links nothing', wrongBrowser.status === 403 && !linkOf(hala.id), wrongBrowser.status);
const begin2 = await page(bareJar, 'POST', '/api/auth/oidc/link', {});
const done = await page(bareJar, 'GET', backFrom(begin2.body?.url));
check('the return in their own browser links their account and goes back to their settings', done.status === 302 && done.location === '/#/settings/general' && linkOf(hala.id) === `${IDP}|idp-hala-own`, { status: done.status, location: done.location, text: done.text.slice(0, 200) });
const own = lines('identity.user.linked', hala.id);
check('…and the record says they did it, signed in with their password', own.length === 1 && JSON.parse(own[0].data_json).via === 'password', own);
const nowSso = await ssoAs('idp-hala-own', { email: 'hala@idp.example.org', name: 'Hala' });
check('they can now sign in with single sign-on', nowSso.status === 302 && nowSso.me?.id === hala.id, nowSso.status);
const meAfter = (await page(bareJar, 'GET', '/api/me')).body;
check('…and the account page says it is linked', meAfter?.ssoLinked === true, meAfter?.ssoLinked);
const twice = await page(bareJar, 'POST', '/api/auth/oidc/link', {});
check('an account already linked is not linked again from here', twice.status === 400 && !!twice.body?.error_ar, twice);

// A link is finished only by the session that started it, still signed in.
const latifaJar: Jar = {};
await page(latifaJar, 'POST', '/api/auth/login', { email: 'latifa.admin@example.org', password: PW });
said = { sub: 'idp-latifa', claims: { email: 'latifa@idp.example.org', name: 'Latifa' } };
const started = await page(latifaJar, 'POST', '/api/auth/oidc/link', {});
await page(latifaJar, 'POST', '/api/auth/logout', {});
const late = await page(latifaJar, 'GET', backFrom(started.body?.url));
check('a link whose person signed out meanwhile is refused, and links nothing', late.status === 403 && !linkOf(second.id), late.status);
await page(latifaJar, 'POST', '/api/auth/login', { email: 'latifa.admin@example.org', password: PW });
said = { sub: 'idp-hala-own', claims: { email: 'hala@idp.example.org', name: 'Hala' } };
const taken = await page(latifaJar, 'POST', '/api/auth/oidc/link', {});
const takenBack = await page(latifaJar, 'GET', backFrom(taken.body?.url));
check('a single sign-on account that is already someone else\'s is not linked to another', takenBack.status === 403 && !linkOf(second.id) && linkOf(hala.id) === `${IDP}|idp-hala-own`, takenBack.status);
const ssoJar = nowSso.jar;
const fromSso = await page(ssoJar, 'POST', '/api/auth/oidc/link', {});
check('linking is started only from a session signed in with a password', fromSso.status === 403, fromSso.status);

globalThis.fetch = realFetch;
console.log(failures ? `${failures} check(s) failed` : 'sso-check: all passed');
process.exit(failures ? 1 : 0);
