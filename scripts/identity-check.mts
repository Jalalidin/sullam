// Leavers and the way back in (#414, #415, #340):
//   - a person can be switched off, and switched on again: no session, token, persona, password or single
//     sign-on of theirs lets them in while off, and nothing is sent to them;
//   - a person who signs in with single sign-on can be removed, and a removed or switched-off person is
//     refused by single sign-on too, whether found by their link or by their email;
//   - a sign-in that does not say which groups the person is in lowers nobody: what they had is kept, it is
//     written to the ledger, and administrators hear of it once a day;
//   - an administrator who is switched off does not count as "another admin";
//   - SULLAM_AUTH_MODE=oidc closes password sign-in only while single sign-on is on, and single sign-on is
//     not turned on unless Sullam can read the provider;
//   - the server's command line (npm run admin) gets people back in, and refuses to run on a folder it
//     should not touch.
// Usage: SULLAM_DEMO_FAST=1 node --import tsx scripts/identity-check.mts
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { bootKit } from './kit.mts';

const k = await bootKit();
const { app, dir, check, raw } = k;
const { all, get, getSetting, setSetting } = await import('../server/db.ts');
const { config } = await import('../server/config.ts');
const { getActiveUser, getUserById, isActive, newApiToken, otherActiveAdmins } = await import('../server/auth.ts');
const { tokenAuth } = await import('../server/integrations/store.ts');
const { loginRules, passwordProblem, reserveTry, setPassword, signInWays } = await import('../server/signin.ts');
const { DEFAULT_OIDC, getOidc, groupsNotSaid, matchUser } = await import('../server/admin/identity.ts');
const { disablePerson, enablePerson } = await import('../server/admin/access.ts');
const { notify } = await import('../server/notify.ts');
const { verifyChain } = await import('../server/ledger.ts');
const { MARKER } = await import('../server/backup-restore.ts');

const ADMIN = 'u_aisha'; // platform admin, cleared to Secret, the pack's only one
const SARA = 'u_sara';
const NOURA = 'u_noura';
const SYSTEM = { id: 'system', name: 'The check', system: true };
const ISS = 'https://idp.example';
const count = (sql: string, ...p: any[]) => Number(get<any>(sql, ...p)?.n || 0);
const lines = (action: string, subject?: string) => all<any>(`SELECT * FROM ledger WHERE action = ?${subject ? ' AND subject = ?' : ''} ORDER BY seq`, ...(subject ? [action, subject] : [action]));
const emailOf = (id: string) => getUserById(id)!.email!;

/** A request with a cookie (or a bearer token) of our own, so a signed-out person is not served from the kit's cache. */
async function call(auth: { cookie?: string; bearer?: string } | null, method: string, p: string, body?: any) {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (auth?.cookie) headers.cookie = auth.cookie;
  if (auth?.bearer) headers.authorization = `Bearer ${auth.bearer}`;
  const res = await app.fetch(new Request('http://x' + p, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }));
  return { status: res.status, body: (await res.json().catch(() => null)) as any, cookie: (res.headers.get('set-cookie') || '').split(';')[0] };
}
const persona = (id: string) => call(null, 'POST', '/api/auth/demo', { userId: id });
const byPassword = (email: string, password: string) => call(null, 'POST', '/api/auth/login', { email, password });
const whoIs = async (auth: { cookie?: string; bearer?: string }) => (await call(auth, 'GET', '/api/me')).body?.user?.id || null;

/** The server's command line, run as a separate process against this data folder. */
function cli(args: string[], env: Record<string, string> = {}) {
  const r = spawnSync(process.execPath, ['--import', 'tsx', 'server/admin/cli.ts', ...args], { env: { ...process.env, ...env }, encoding: 'utf8', timeout: 90_000 });
  return { code: r.status, out: r.stdout || '', err: r.stderr || '' };
}
const tempPassword = (out: string) => /^ {4}([a-z2-9]{4}(?:-[a-z2-9]{4}){3})$/m.exec(out)?.[1] || '';

// ---- a refused password is explained (#451) ------------------------------------------------------------------
{
  const asked = await raw(ADMIN, 'POST', '/api/admin/users', { name: 'Maitha Example', email: `maitha.${Date.now()}@wadialnoor.example`, roles: ['staff'], clearance: 'internal', password: 'Maitha Example 2026' });
  check('an administrator adding someone is told why their password is refused, in English and Arabic', asked.status === 400 && /your name/.test(asked.body?.error || '') && /اسمكم/.test(asked.body?.error_ar || ''), asked.body);
}

// ---- a person who could pass for another --------------------------------------------------------------------
{
  const pw = 'copper kettle river lantern 2026';
  const stamp = Date.now();
  const add = (body: any) => raw(ADMIN, 'POST', '/api/admin/users', { roles: ['staff'], clearance: 'internal', password: pw, ...body });
  const zw = await add({ name: 'Hessa Example', email: `hessa\u200b.${stamp}@wadialnoor.example` });
  check('an email with a character nobody sees is refused, with the character named, in English and Arabic', zw.status === 400 && /U\+200B/.test(zw.body?.error || '') && /لا يُرى/.test(zw.body?.error_ar || ''), zw.body);
  const turned = await add({ name: 'Hessa \u202eelpmaxE', email: `hessa.t.${stamp}@wadialnoor.example` });
  check('so is a name holding one', turned.status === 400 && /U\+202E/.test(turned.body?.error || ''), turned.body);
  const mixed = await add({ name: 'Hessa Example', email: `h\u0435ssa.${stamp}@wadialnoor.example` });
  check('an email mixing Latin letters with Cyrillic ones that look the same is refused', mixed.status === 400 && /Cyrillic/.test(mixed.body?.error || ''), mixed.body);
  const wide = await add({ name: 'Hessa Example', email: emailOf(NOURA).replace(/^n/, '\uff4e') });
  check('a full-width spelling of an address already here is that address', wide.status === 400 && /already has that email/.test(wide.body?.error || ''), wide.body);
  const twinName = getUserById(ADMIN)!.name;
  const twin = await add({ name: `  ${twinName.toUpperCase()} `, email: `twin.${stamp}@wadialnoor.example` });
  check('adding someone with the name of a person already here asks first, and says who it is', twin.status === 409 && twin.body?.sameName?.some((p: any) => p.email === emailOf(ADMIN)) && /يوجد هنا/.test(twin.body?.error_ar || ''), twin.body);
  check('…and nobody is added until the administrator answers', !get('SELECT 1 FROM users WHERE email = ?', `twin.${stamp}@wadialnoor.example`));
  const yes = await add({ name: twinName, email: `twin.${stamp}@wadialnoor.example`, sameNameOk: true });
  check('…then the second person is added once they say it is someone else', yes.status === 200 && yes.body?.user?.name === twinName, yes.body);
  // Wherever someone is picked, the two are told apart by their email; everyone else is listed by name only.
  // The list is kept for ten seconds, so the person just added may take that long to appear in it.
  let listed: any[] = [];
  for (let i = 0; i < 30; i++) {
    listed = ((await raw(NOURA, 'GET', '/api/modules/people')).body?.people || []) as any[];
    if (listed.filter((p) => p.name === twinName).length === 2) break;
    await new Promise((r) => setTimeout(r, 500));
  }
  const same = listed.filter((p) => p.name === twinName);
  check('the people picker gives the email of each of two people whose names read the same', same.length === 2 && same.some((p) => p.email === emailOf(ADMIN)) && same.some((p) => p.email === `twin.${stamp}@wadialnoor.example`), same);
  check('…and no email for anyone else', listed.filter((p) => p.name !== twinName).every((p) => !('email' in p)), listed.filter((p) => p.email && p.name !== twinName));
  const em = `ren\u00e9.${stamp}@wadialnoor.example`;
  const rene = await add({ name: 'Rene Example', email: em.normalize('NFD') });
  const apart = await byPassword(em.normalize('NFD'), pw);
  const together = await byPassword(em, pw);
  const capitals = await byPassword(em.toUpperCase(), pw);
  check('an address is kept in one spelling, and the person signs in whichever way the accent is typed', rene.status === 200 && rene.body?.user?.email === em && apart.status === 200 && together.status === 200 && capitals.status === 200, { added: rene.body?.user?.email, apart: apart.status, together: together.status, capitals: capitals.status });
  const { validate } = await import('../server/modules/registry.ts');
  const form = { id: 'applications', fields: [{ id: 'applicant_email', type: 'email', label: { en: 'Applicant email', ar: 'البريد الإلكتروني لمقدم الطلب' } }] } as any;
  const field = validate('licensing', form, { applicant_email: 'a.alkaabi@mail.example\u202e' }, true);
  check("a record's email field holding a character nobody sees is refused", field.errors[0]?.field === 'applicant_email' && /U\+202E/.test(field.errors[0]?.en || ''), field);
  check('…while an ordinary one is kept', validate('licensing', form, { applicant_email: ' a.alkaabi@mail.example ' }, true).data.applicant_email === 'a.alkaabi@mail.example');
}

// ---- 1. switching a person off, and on again (#414) ----------------------------------------------------------
{
  const signedIn = await persona(SARA);
  check('Sara signs in as a persona to begin with', signedIn.status === 200 && (await whoIs({ cookie: signedIn.cookie })) === SARA, signedIn);
  await setPassword(SARA, 'sara-password-check-1', 'system');
  const apiToken = newApiToken(SARA, 'check', ['api', 'mcp']).token;
  check('…and her API token works', (await whoIs({ bearer: apiToken })) === SARA && !!tokenAuth(`Bearer ${apiToken}`, 'mcp'));

  const off = await raw(ADMIN, 'POST', `/api/admin/users/${SARA}/disable`);
  check('an administrator switches her off', off.status === 200 && off.body?.ok === true && /1 session/.test(off.body?.ended) && /API token/.test(off.body?.ended), off.body);
  check('she is not active, and the row stays', !getActiveUser(SARA) && !!getUserById(SARA) && !!get<any>('SELECT disabled_at FROM users WHERE id = ?', SARA)?.disabled_at);
  check('her open session lets nothing in', (await whoIs({ cookie: signedIn.cookie })) === null);
  check('her API token lets nothing in', (await whoIs({ bearer: apiToken })) === null && !tokenAuth(`Bearer ${apiToken}`, 'mcp'));
  const kept = newApiToken(SARA, 'kept', ['api', 'mcp']).token;
  check('…nor does a token that is still in the table (MCP, A2A and the REST API)', (await whoIs({ bearer: kept })) === null && !tokenAuth(`Bearer ${kept}`, 'mcp'));
  const asPersona = await persona(SARA);
  check('she cannot sign in as a persona', asPersona.status === 403 && !asPersona.cookie.includes('='), asPersona);
  const right = await byPassword(emailOf(SARA), 'sara-password-check-1');
  check('the right password is refused, in English and Arabic', right.status === 403 && /switched off/.test(right.body?.error) && /موقوف/.test(right.body?.error_ar || ''), right.body);
  const wrong = await byPassword(emailOf(SARA), 'not-her-password-at-all');
  check('a wrong password gets the usual answer, so it says nothing about the account', wrong.status === 401 && !/switched off/.test(wrong.body?.error), wrong.body);

  const listed = (await raw(ADMIN, 'GET', '/api/admin/users')).body?.users?.find((u: any) => u.id === SARA);
  check('People shows her as switched off, by whom and when', !!listed?.disabled?.at && /Aisha/.test(listed?.disabled?.by || ''), listed?.disabled);
  const notesBefore = count('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ?', SARA);
  notify(`user:${SARA}`, { kind: 'info', title: 'To a switched-off person', body: 'x', href: '#/' });
  notify('role:officer', { kind: 'info', title: 'To every officer', body: 'x', href: '#/' });
  check('nothing is sent to her, directly or by role', count('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ?', SARA) === notesBefore);
  check('…while other officers still hear', count("SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND title = 'To every officer'", NOURA) === 1);
  const line = lines('identity.user.disabled', SARA).at(-1);
  check('the ledger says who switched her off and what ended', !!line && line.actor === ADMIN && /switched Sara .*off/.test(line.summary) && /Ended:/.test(line.summary), line);

  const twice = await raw(ADMIN, 'POST', `/api/admin/users/${SARA}/disable`);
  check('switching off twice is refused', twice.status === 400, twice.body);
  const self = await raw(ADMIN, 'POST', `/api/admin/users/${ADMIN}/disable`);
  check('nobody switches themselves off', self.status === 400 && /yourself/.test(self.body?.error), self.body);
  const notAdmin = await raw(NOURA, 'POST', `/api/admin/users/${SARA}/enable`);
  check('a person without the identity permission cannot switch anyone on', notAdmin.status === 403, notAdmin.status);

  const on = await raw(ADMIN, 'POST', `/api/admin/users/${SARA}/enable`);
  check('an administrator switches her on again', on.status === 200 && !!getActiveUser(SARA), on.body);
  check('…written to the ledger', lines('identity.user.enabled', SARA).at(-1)?.actor === ADMIN);
  check('she signs in again (persona and password)', (await persona(SARA)).status === 200 && (await byPassword(emailOf(SARA), 'sara-password-check-1')).status === 200);
  check('what was ended stays ended: the old session does not come back', (await whoIs({ cookie: signedIn.cookie })) === null);
  const again = await raw(ADMIN, 'POST', `/api/admin/users/${SARA}/enable`);
  check('switching on someone who is not off is refused', again.status === 400, again.body);
}

// ---- 2. single sign-on: removing a person, and refusing removed and switched-off people (#414) --------------------
const RULES = [
  { group: 'g-officers', roles: ['officer'], clearance: 'confidential' as const },
  { group: 'g-admins', roles: ['admin'], clearance: 'secret' as const },
];
const cfg = { ...DEFAULT_OIDC, enabled: true, issuer: ISS, clientId: 'sullam', rules: RULES };
const refusal = (fn: () => any) => {
  try {
    fn();
    return null;
  } catch (e: any) {
    return { message: String(e?.message), ar: String(e?.ar || '') };
  }
};
{
  const layla = matchUser(cfg, ISS, 'sub-layla', { email: 'layla@wadialnoor.example', name: 'Layla Check', groups: ['g-officers'] });
  check('single sign-on creates a person from the groups', layla.roles.includes('officer') && layla.clearance === 'confidential' && get<any>('SELECT source FROM users WHERE id = ?', layla.id)?.source === 'oidc');
  const gone = await raw(ADMIN, 'DELETE', `/api/admin/users/${layla.id}`);
  check('a person who signs in with single sign-on can be removed', gone.status === 200 && gone.body?.ok === true && get<any>('SELECT source FROM users WHERE id = ?', layla.id)?.source === 'removed', gone.body);
  const back = refusal(() => matchUser(cfg, ISS, 'sub-layla', { email: 'layla@wadialnoor.example', name: 'Layla Check', groups: ['g-officers'] }));
  check('…and single sign-on does not let her back in', !!back && /removed/.test(back.message) && /أُزيل/.test(back.ar), back);
  check('…nor quietly make her a new account', count("SELECT COUNT(*) AS n FROM users WHERE lower(email) = 'layla@wadialnoor.example'") === 0);
  check('the refused try is in the ledger', lines('session.refused', layla.id).length === 1);

  const hamad = matchUser(cfg, ISS, 'sub-hamad', { email: 'hamad@wadialnoor.example', name: 'Hamad Check', groups: ['g-officers'] });
  const off = await raw(ADMIN, 'POST', `/api/admin/users/${hamad.id}/disable`);
  const no = refusal(() => matchUser(cfg, ISS, 'sub-hamad', { email: 'hamad@wadialnoor.example', name: 'Hamad Check', groups: ['g-officers'] }));
  check('a switched-off person is refused by single sign-on', off.status === 200 && !!no && /switched off/.test(no.message) && /موقوف/.test(no.ar), { off: off.body, no });

  disablePerson(getUserById(NOURA)!, SYSTEM);
  const byEmail = refusal(() => matchUser(cfg, ISS, 'sub-noura-new', { email: emailOf(NOURA), email_verified: true, name: 'Noura', groups: ['g-officers'] }));
  check('…also when found by email, and the sign-in account is not linked to her', !!byEmail && /switched off/.test(byEmail.message) && !get<any>('SELECT external_id FROM users WHERE id = ?', NOURA)?.external_id, byEmail);
  enablePerson(getUserById(NOURA)!, SYSTEM);
}

// ---- 3. groups the sign-in did not say (#340) --------------------------------------------------------------------
{
  check('groups said, even none, are said', groupsNotSaid({ groups: ['a'] }, 'groups') === false && groupsNotSaid({ groups: [] }, 'groups') === false && groupsNotSaid({ realm_access: { roles: [] } }, 'realm_access.roles') === false);
  check('Entra\'s overage marks are "not said"', groupsNotSaid({ _claim_names: { groups: 'src1' } }, 'groups') === 'overage' && groupsNotSaid({ hasgroups: true }, 'groups') === 'overage' && groupsNotSaid({ hasgroups: 'true' }, 'groups') === 'overage');
  check('a token with no groups claim is "not said"', groupsNotSaid({ email: 'x@y' }, 'groups') === 'missing' && groupsNotSaid({ groups: ['a'] }, 'roles') === 'missing');

  const claims = (extra: any) => ({ email: 'reem@wadialnoor.example', name: 'Reem Check', ...extra });
  const reem = matchUser(cfg, ISS, 'sub-reem', claims({ groups: ['g-officers'] }));
  const admins = all<any>("SELECT id FROM users WHERE roles_json LIKE '%\"admin\"%' AND source != 'removed' AND disabled_at IS NULL").map((r) => r.id);
  const notices = () => count(`SELECT COUNT(*) AS n FROM notifications WHERE title LIKE '%groups could not be read%' AND user_id IN (${admins.map(() => '?').join(',')})`, ...admins);

  const over = matchUser(cfg, ISS, 'sub-reem', claims({ _claim_names: { groups: 'src1' }, _claim_sources: { src1: { endpoint: 'https://graph.example/x' } } }));
  check('an overage keeps her roles and clearance', over.roles.includes('officer') && over.clearance === 'confidential', { roles: over.roles, clearance: over.clearance });
  const unread = lines('identity.sso.groups_unread', reem.id);
  check('…and says so in the ledger', unread.length === 1 && /too many groups/.test(unread[0].summary) && JSON.parse(unread[0].data_json).outcome === 'kept', unread);
  check('…and tells each administrator once', notices() === admins.length && admins.length >= 1, { notices: notices(), admins });
  const href = get<any>("SELECT href FROM notifications WHERE title LIKE '%groups could not be read%' LIMIT 1")?.href;
  check('…pointing at the sign-in settings', href === '#/settings/identity', href);

  const flagged = matchUser(cfg, ISS, 'sub-reem', claims({ hasgroups: true }));
  const missing = matchUser(cfg, ISS, 'sub-reem', claims({}));
  check('hasgroups and a missing claim keep them too', flagged.clearance === 'confidential' && missing.roles.includes('officer') && missing.clearance === 'confidential');
  check('every such sign-in is written down, but administrators hear once a day', lines('identity.sso.groups_unread', reem.id).length === 3 && notices() === admins.length);

  const none = matchUser(cfg, ISS, 'sub-reem', claims({ groups: [] }));
  check('a token that says "no groups" still lowers her, as before', !none.roles.includes('officer') && none.roles.includes('staff') && none.clearance === 'internal', { roles: none.roles, clearance: none.clearance });
  const up = matchUser(cfg, ISS, 'sub-reem', claims({ groups: ['g-officers'] }));
  check('groups that are said still set roles, as before', up.roles.includes('officer') && up.clearance === 'confidential' && lines('identity.sso.groups_unread', reem.id).length === 3);

  const fresh = matchUser(cfg, ISS, 'sub-new-overage', { email: 'salem@wadialnoor.example', name: 'Salem Check', hasgroups: true });
  const freshLine = lines('identity.sso.groups_unread', fresh.id)[0];
  check('a new person whose groups are not said gets the defaults, written down', fresh.roles.join() === 'staff' && fresh.clearance === 'internal' && JSON.parse(freshLine?.data_json || '{}').outcome === 'defaults', freshLine);

  const noRules = { ...cfg, rules: [] };
  const before = count("SELECT COUNT(*) AS n FROM ledger WHERE action = 'identity.sso.groups_unread'");
  matchUser(noRules, ISS, 'sub-no-rules', { email: 'mona@wadialnoor.example', name: 'Mona Check' });
  check('without group rules, groups do not matter and nothing is written', count("SELECT COUNT(*) AS n FROM ledger WHERE action = 'identity.sso.groups_unread'") === before);
}

// ---- 4. a switched-off administrator is not "another admin" -----------------------------------------------------
{
  const ssoAdmin = matchUser(cfg, ISS, 'sub-boss', { email: 'boss@wadialnoor.example', name: 'Boss Check', groups: ['g-admins'] });
  check('single sign-on makes an administrator from the groups', ssoAdmin.roles.includes('admin'));
  check('two active administrators count each other', otherActiveAdmins(ADMIN) >= 1 && otherActiveAdmins(ssoAdmin.id) >= 1);
  disablePerson(getUserById(ADMIN)!, SYSTEM);
  check('with Aisha switched off, the single sign-on admin is the only one', otherActiveAdmins(ssoAdmin.id) === 0);
  const kept = matchUser(cfg, ISS, 'sub-boss', { email: 'boss@wadialnoor.example', name: 'Boss Check', groups: ['g-officers'] });
  check('…so losing the group does not take away the last admin who can sign in', kept.roles.includes('admin'), kept.roles);
  enablePerson(getUserById(ADMIN)!, SYSTEM);
  const dropped = matchUser(cfg, ISS, 'sub-boss', { email: 'boss@wadialnoor.example', name: 'Boss Check', groups: ['g-officers'] });
  check('with Aisha back, the provider\'s word holds again', !dropped.roles.includes('admin'), dropped.roles);
}

// ---- 5. which ways of signing in are open (#415) -----------------------------------------------------------------
const mode = config.auth.mode;
{
  (config.auth as any).mode = 'oidc';
  setSetting('sso_public', { enabled: false, label: 'x', label_ar: 'x' });
  check('SULLAM_AUTH_MODE=oidc with single sign-on not on: password sign-in is open', signInWays().password === true);
  check('…so the first administrator of a new install can sign in', (await byPassword(emailOf(SARA), 'sara-password-check-1')).status === 200);
  setSetting('sso_public', { enabled: true, label: 'x', label_ar: 'x' });
  const closed = await byPassword(emailOf(SARA), 'sara-password-check-1');
  check('with single sign-on on, password sign-in is closed', signInWays().password === false && closed.status === 403, closed.body);
  (config.auth as any).mode = 'password';
  check('SULLAM_AUTH_MODE=password keeps password sign-in open whatever single sign-on does', signInWays().password === true);
  (config.auth as any).mode = mode;
  setSetting('sso_public', { enabled: false, label: 'x', label_ar: 'x' });
}

// ---- 6. single sign-on is turned on only after the provider answers (#415) ------------------------------------
let provider: http.Server | null = null;
{
  // Aisha was switched off and on in section 4, which ended her sessions: sign her in afresh.
  const aisha = { cookie: (await persona(ADMIN)).cookie };
  const raw = (_: string, method: string, p: string, body?: any) => call(aisha, method, p, body);
  const closedPort = await new Promise<number>((r) => {
    const s = http.createServer().listen(0, '127.0.0.1', () => {
      const p = (s.address() as any).port;
      s.close(() => r(p));
    });
  });
  const bad = await raw(ADMIN, 'PUT', '/api/admin/identity', { enabled: true, issuer: `http://127.0.0.1:${closedPort}`, clientId: 'sullam', clientSecret: 'a-client-secret' });
  check('an issuer that does not answer is refused', bad.status === 400 && /stays off/.test(bad.body?.error), bad.body);
  check('…and nothing is turned on', getOidc().enabled === false && getSetting<any>('sso_public', {})?.enabled !== true);

  provider = http.createServer((req, res) => {
    const base = `http://127.0.0.1:${(provider!.address() as any).port}`;
    if (req.url === '/.well-known/openid-configuration') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ issuer: base, authorization_endpoint: `${base}/auth`, token_endpoint: `${base}/token`, jwks_uri: `${base}/jwks`, code_challenge_methods_supported: ['S256'] }));
    } else res.writeHead(404).end();
  });
  await new Promise<void>((r) => provider!.listen(0, '127.0.0.1', () => r()));
  const issuer = `http://127.0.0.1:${(provider.address() as any).port}`;
  (config.auth as any).mode = 'oidc';
  const good = await raw(ADMIN, 'PUT', '/api/admin/identity', { enabled: true, issuer, clientId: 'sullam', clientSecret: 'a-client-secret' });
  check('an issuer that answers turns single sign-on on, with what it read', good.status === 200 && getOidc().enabled === true && getOidc().discovery?.ok === true && getSetting<any>('sso_public', {})?.enabled === true, good.body);
  check('…and, with password sign-in now closed, says how to get back in', /disable-sso/.test(good.body?.recovery?.en || '') && /disable-sso/.test(good.body?.recovery?.ar || ''), good.body?.recovery);
  const relabel = await raw(ADMIN, 'PUT', '/api/admin/identity', { label: 'Staff sign-in' });
  check('saving other settings later does not repeat the warning', relabel.status === 200 && !relabel.body?.recovery, relabel.body);
}

// ---- 7. the server's command line (#415) -------------------------------------------------------------------------
{
  const help = cli(['help']);
  check('help lists the commands', help.code === 0 && /reset-password/.test(help.out) && /disable-sso/.test(help.out), help);
  const unknown = cli(['make-me-admin']);
  check('an unknown command is refused', unknown.code === 1 && /no command/.test(unknown.err), unknown);

  const list = cli(['list'], { SULLAM_AUTH_MODE: 'oidc' });
  check('list shows people, administrators and the sign-in state', list.code === 0 && list.out.includes(emailOf(ADMIN)) && /platform admin/.test(list.out) && /single sign-on on/.test(list.out) && /password sign-in closed/.test(list.out), list);

  const before = await persona(NOURA);
  const reset = cli(['reset-password', emailOf(NOURA)], { SULLAM_AUTH_MODE: 'oidc' });
  const pw = tempPassword(reset.out);
  check('reset-password prints a temporary password', reset.code === 0 && pw.length === 19, reset);
  check('…says password sign-in is closed while single sign-on is on, and how to open it', /disable-sso/.test(reset.out), reset.out);
  check('…and ends her open sessions', (await whoIs({ cookie: before.cookie })) === null);
  const resetLine = lines('identity.password.reset', NOURA).at(-1);
  check('…written to the ledger as done at the server', resetLine?.actor === 'system' && JSON.parse(resetLine?.data_json || '{}').source === 'cli', resetLine);

  const sso = cli(['disable-sso'], { SULLAM_AUTH_MODE: 'oidc' });
  (config.auth as any).mode = 'oidc';
  check('disable-sso turns single sign-on off', sso.code === 0 && getOidc().enabled === false && getSetting<any>('sso_public', {})?.enabled === false, sso);
  check('…which opens password sign-in even in oidc mode', signInWays().password === true);
  const withTemp = await byPassword(emailOf(NOURA), pw);
  check('…and the temporary password works, asking for a new one', withTemp.status === 200 && withTemp.body?.mustChangePassword === true, withTemp.body);
  check('the provider settings are kept for later', getOidc().issuer.startsWith('http://127.0.0.1:') && getOidc().clientId === 'sullam');
  check('disable-sso is in the ledger', JSON.parse(lines('identity.sso.updated').at(-1)?.data_json || '{}').source === 'cli');
  check('running it again says it is already off', cli(['disable-sso']).out.includes('already off'));
  (config.auth as any).mode = mode;

  disablePerson(getUserById(SARA)!, SYSTEM);
  const offReset = cli(['reset-password', emailOf(SARA)]);
  check('reset-password refuses a switched-off person and says how to switch them on', offReset.code === 1 && /switched off/.test(offReset.err) && /enable/.test(offReset.err), offReset);
  const enable = cli(['enable', emailOf(SARA).toUpperCase()]);
  check('enable switches her on (the email in any case)', enable.code === 0 && !!getActiveUser(SARA), enable);
  check('…written to the ledger as done at the server', lines('identity.user.enabled', SARA).at(-1)?.actor === 'system');

  // Wrong passwords counted as signing in counts them: for her account from two clients, and from anywhere.
  const sara = emailOf(SARA).toLowerCase();
  for (const from of ['local', '203.0.113.9']) for (let i = 0; i < 12; i++) {
    const s = reserveTry(loginRules(sara, from));
    if (!s.wait) s.done(false);
  }
  const saraWaits = () => Number(get<any>('SELECT MAX(until) AS u FROM signin_tries WHERE key = ? OR substr(key, 1, ?) = ?', `login:${sara}`, `login:${sara}|`.length, `login:${sara}|`)?.u || 0) > Date.now();
  check('too many wrong passwords make her wait', saraWaits());
  const unlock = cli(['unlock', emailOf(SARA)]);
  check('unlock ends the wait, from every client', unlock.code === 0 && !saraWaits() && lines('identity.signin.unlocked', SARA).length === 1, unlock);

  const made = cli(['create-admin', 'ops@wadialnoor.example', 'Ops', 'Person']);
  const ops = get<any>("SELECT * FROM users WHERE email = 'ops@wadialnoor.example'");
  check('create-admin adds a platform admin cleared to the top', made.code === 0 && !!ops && JSON.parse(ops.roles_json).includes('admin') && ops.clearance === 'secret' && ops.source === 'local' && ops.name === 'Ops Person', { made, ops });
  const opsIn = await byPassword('ops@wadialnoor.example', tempPassword(made.out));
  check('…who signs in with the printed password and chooses their own', opsIn.status === 200 && opsIn.body?.mustChangePassword === true, opsIn.body);
  // Until then, the session made with the temporary password reads who it is, chooses the new one, or signs out.
  const onTemp = { cookie: opsIn.cookie };
  const held = await call(onTemp, 'GET', '/api/threads');
  const heldWrite = await call(onTemp, 'POST', '/api/chat', { prompt: 'Hello' });
  check('…and until then the temporary password opens nothing else, saying why in both languages', held.status === 403 && heldWrite.status === 403 && held.body?.mustChangePassword === true && /new password first/.test(held.body?.error || '') && /كلمة مرور جديدة/.test(held.body?.error_ar || ''), { held, heldWrite: heldWrite.status });
  check('…though it can read who it is', (await whoIs(onTemp)) === ops?.id);
  const chose = await call(onTemp, 'POST', '/api/me/password', { current: tempPassword(made.out), next: 'harbour lantern seventeen walnut' });
  const after = await call(onTemp, 'GET', '/api/threads');
  check('…and choose a new password, after which the rest opens', chose.status === 200 && after.status === 200, { chose, after: after.status });
  check('…written to the ledger', JSON.parse(lines('identity.user.added', ops?.id).at(-1)?.data_json || '{}').source === 'cli');
  const taken = cli(['create-admin', emailOf(ADMIN)]);
  check('create-admin refuses an email someone has', taken.code === 1 && /already has this email/.test(taken.err), taken);
  const nobody = cli(['reset-password', 'nobody@wadialnoor.example']);
  check('reset-password names an unknown email', nobody.code === 1 && /Nobody here has the email/.test(nobody.err), nobody);
  const service = all<any>("SELECT email FROM users WHERE roles_json LIKE '%\"service\"%' AND email IS NOT NULL")[0];
  if (service) check('an integration account is not reset', cli(['reset-password', service.email]).code === 1);

  check('the ledger chain holds across both processes', verifyChain().ok === true);

  fs.writeFileSync(path.join(dir, MARKER), '{}');
  const waiting = cli(['list']);
  check('it will not run while a restore waits for the next start', waiting.code === 1 && /restore is waiting/.test(waiting.err), waiting);
  fs.rmSync(path.join(dir, MARKER));

  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'sullam-cli-empty-'));
  const nowhere = cli(['list'], { SULLAM_DATA_DIR: empty });
  check('it names a data folder that holds no Sullam', nowhere.code === 1 && /no Sullam data folder/.test(nowhere.err) && !fs.existsSync(path.join(empty, 'sullam.db')), nowhere);
  const old = fs.mkdtempSync(path.join(os.tmpdir(), 'sullam-cli-old-'));
  const oldDb = new DatabaseSync(path.join(old, 'sullam.db'));
  oldDb.exec('CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT)');
  oldDb.close();
  const older = cli(['list'], { SULLAM_DATA_DIR: old });
  check('it asks for one start with this version on an older folder', older.code === 1 && /Start Sullam once/.test(older.err), older);
  fs.rmSync(empty, { recursive: true, force: true });
  fs.rmSync(old, { recursive: true, force: true });
}

// ---- password hashes: today's cost, and an older one made again at the next sign-in (#198) ---------------------
{
  const crypto = await import('node:crypto');
  const { run } = await import('../server/db.ts');
  const { upsertUser } = await import('../server/auth.ts');
  const pw = 'cedar window ninety ferry';
  const u = upsertUser({ name: 'Hessa Example', email: `hessa.${Date.now()}@wadialnoor.example`, roles: ['staff'], groups: [], clearance: 'internal', source: 'local' });
  const stored = () => get<any>('SELECT password_hash, set_at, must_change FROM user_secrets WHERE user_id = ?', u.id);
  const costOf = (h?: string) => (h || '').split('$').slice(1, 4).join(',');
  await setPassword(u.id, pw, 'system');
  check("a new password is hashed at today's cost", costOf(stored()?.password_hash) === '32768,8,3', costOf(stored()?.password_hash));

  // As one made before: the same scrypt with a third of the work.
  const salt = crypto.randomBytes(16);
  const key = crypto.scryptSync(pw.normalize('NFKC'), salt, 64, { N: 32768, r: 8, p: 1, maxmem: 96 * 1024 * 1024 });
  run('UPDATE user_secrets SET password_hash = ?, set_at = ? WHERE user_id = ?', ['scrypt', 32768, 8, 1, salt.toString('base64'), key.toString('base64')].join('$'), '2026-01-02T03:04:05.000Z', u.id);
  const wrong = await byPassword(u.email!, 'not the password at all');
  check('a wrong password leaves an older hash as it is', wrong.status === 401 && costOf(stored()?.password_hash) === '32768,8,1');
  const first = await byPassword(u.email!, pw);
  const after = stored();
  check("the right password signs in, and the older hash is made again at today's cost", first.status === 200 && costOf(after?.password_hash) === '32768,8,3', { status: first.status, cost: costOf(after?.password_hash) });
  check('…keeping when the password was set and that it need not change', after?.set_at === '2026-01-02T03:04:05.000Z' && !after?.must_change, after && { set_at: after.set_at, must_change: after.must_change });
  check('…and the password goes on working', (await byPassword(u.email!, pw)).status === 200);
  run("UPDATE users SET source = 'removed', roles_json = '[]' WHERE id = ?", u.id);
}

// ---- what a password may be: not mostly what a guess tries first (#451) -------------------------------------
{
  const bob = { email: 'bob@x.test', name: 'Bob Staff' };
  const refused = ['1234567890a', 'aaaaaaaaab', 'qwerty12345', 'bob@x.test1', 'sullam12345', 'Password1!', 'Bob Staff 1', 'Welcome2026!', 'zxcvbnm2025'];
  const let_through = refused.filter((pw) => !passwordProblem(pw, bob));
  check('passwords made mostly of common words, keyboard runs, repeats, years or the person\'s own details are refused', let_through.length === 0, let_through);
  const org = getSetting<any>('branding', {})?.orgName || 'Wadi Al Noor';
  const orgPw = `${org} 2026!`;
  check("…and the organisation's name", /organisation/.test(passwordProblem(orgPw, bob)?.en || ''), { orgPw, said: passwordProblem(orgPw, bob) });
  const good = ['cedar window ninety ferry', 'Kestrel-meadow-42-lantern', 'x7#Kq9!mPz', 'copper kettle river lantern 2026'];
  check('a few unrelated words, or a random string, are fine', good.every((pw) => passwordProblem(pw, bob) === null), good.map((pw) => passwordProblem(pw, bob)));
}

provider?.close();
k.done('identity-check');
