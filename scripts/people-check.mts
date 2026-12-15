// People, sign-in and admin rights: the rules every route about a person shares.
//   - who may act on whom: the actor's clearance is at least the target's (mayActOn, refuseActOn);
//   - who is still here: a removed person keeps a name for the record and nothing else (getActiveUser);
//   - ending a person's access in one place (endAccess, removePerson): sessions, phones, notifications, the
//     Telegram link, API tokens, the workflows they published and Sullam's own work for them;
//   - which computer a request came from, believing a proxy's word only for a proxy the installation names;
//   - wrong tries counted before the check and kept in the database (reserveTry).
// Usage: SULLAM_DEMO_FAST=1 node --import tsx scripts/people-check.mts
import { bootKit } from './kit.mts';

const k = await bootKit();
const { check, raw, login } = k;
const { all, get, run, uid, now, getSetting, setSetting } = await import('../server/db.ts');
const { seal } = await import('../server/config.ts');
const { mayActOn, getActiveUser, getUserById, isActive, endSessions, onSessionsEnded, clientAddress, newApiToken, upsertUser, sessionKey } = await import('../server/auth.ts');
const { refuseActOn, endAccess, endedWords, removePerson } = await import('../server/admin/access.ts');
const { reserveTry, clearTries, clearLoginTries } = (await import('../server/signin.ts')) as any as typeof import('../server/signin.ts');
const Rt = await import('../server/routines/store.ts');
const Res = await import('../server/resident/store.ts');
const { keepSub, subsOf } = await import('../server/push/store.ts');

const count = (sql: string, ...p: any[]) => Number(get<any>(sql, ...p)?.n || 0);

// ---- who may act on whom ---------------------------------------------------------------------------
{
  const at = (clearance: string) => ({ clearance, name: 'Someone' });
  check('equal clearance may act', mayActOn(at('internal'), at('internal')) && mayActOn(at('secret'), at('secret')));
  check('higher clearance may act on lower', mayActOn(at('secret'), at('internal')) && mayActOn(at('confidential'), at('public')));
  check('lower clearance may not act on higher', !mayActOn(at('internal'), at('confidential')) && !mayActOn(at('internal'), at('secret')) && !mayActOn(at('confidential'), at('secret')));
  check('the same rule for a data class', mayActOn(at('confidential'), 'confidential') && !mayActOn(at('internal'), 'secret'));
  check('an unknown target class counts as the highest', !mayActOn(at('confidential'), 'top-secret') && mayActOn(at('secret'), 'top-secret') && !mayActOn(at('confidential'), null));
  check('an unknown or missing clearance may act on nothing', !mayActOn(at('made-up'), 'public') && !mayActOn(null, 'public') && !mayActOn({}, 'public'));
  check('no refusal when the rule passes', refuseActOn(at('secret') as any, at('internal') as any) === null);
  const no = refuseActOn(at('internal') as any, { clearance: 'secret', name: 'Huda Example' } as any);
  check('the refusal names the person, both clearances and who can do it, in English', !!no && /Huda Example/.test(no.error) && /Secret/.test(no.error) && /Internal/.test(no.error) && /Ask an administrator cleared to Secret/.test(no.error), no);
  check('…and in Arabic', !!no && /Huda Example/.test(no.error_ar) && /سري للغاية/.test(no.error_ar) && /داخلي/.test(no.error_ar), no);
  const named = refuseActOn(at('internal') as any, { clearance: 'secret', name: 'Huda Example', name_ar: 'هدى مثال' } as any);
  check('…with the person\'s Arabic name where they have one', !!named && /هدى مثال/.test(named.error_ar) && !/Huda/.test(named.error_ar) && /Huda Example/.test(named.error), named);
  const data = refuseActOn(at('internal') as any, 'confidential');
  check('the refusal for data names the class in both languages', !!data && /Confidential/.test(data.error) && /سري/.test(data.error_ar), data);
}

// ---- which computer a request came from ----------------------------------------------------------------
{
  check('no connection (a check, the app itself) is "local"', clientAddress(undefined, '203.0.113.9', []) === 'local');
  check('the connection\'s own address is the client', clientAddress('198.51.100.7', undefined, []) === '198.51.100.7');
  check('a forwarded address is not believed from just anyone', clientAddress('198.51.100.7', '203.0.113.9', []) === '198.51.100.7' && clientAddress('198.51.100.7', '203.0.113.9', ['10.0.0.1']) === '198.51.100.7');
  check('…but is from a proxy the installation names', clientAddress('10.0.0.1', '203.0.113.9', ['10.0.0.1']) === '203.0.113.9');
  check('"loopback" names a proxy on this computer, IPv4-in-IPv6 included', clientAddress('127.0.0.1', '203.0.113.9', ['loopback']) === '203.0.113.9' && clientAddress('::ffff:127.0.0.1', '203.0.113.9', ['loopback']) === '203.0.113.9' && clientAddress('::1', '203.0.113.9', ['loopback']) === '203.0.113.9');
  check('the address is read from the right: what the client wrote first is ignored', clientAddress('10.0.0.1', '192.0.2.50, 203.0.113.9', ['10.0.0.1']) === '203.0.113.9');
  check('…past a second trusted proxy', clientAddress('10.0.0.1', '203.0.113.9, 10.0.0.2', ['10.0.0.1', '10.0.0.2']) === '203.0.113.9');
  check('a trusted proxy that passes nothing usable counts as the client itself', clientAddress('10.0.0.1', '', ['10.0.0.1']) === '10.0.0.1' && clientAddress('10.0.0.1', '<script>', ['10.0.0.1']) === '10.0.0.1');
}

// ---- single sign-on gives no more than its editor may -------------------------------------------------------
{
  const add = (name: string, roles: string[], clearance: string) => upsertUser({ name, email: `${uid('p')}@example.org`, roles, groups: [], clearance: clearance as any, source: 'local' });
  const sec = add('Asma Example', ['security_admin'], 'internal'); // manages people, not a platform admin
  const plat = add('Yaqoub Example', ['admin'], 'confidential'); // a platform admin below the highest clearance
  const put = (who: string, body: any) => raw(who, 'PUT', '/api/admin/identity', body);
  const saved = async () => (await raw('u_aisha', 'GET', '/api/admin/identity')).body?.config;
  const ar = (r: any) => /[\u0600-\u06FF]/.test(r.body?.error_ar || '');

  const dflt = await put(sec.id, { defaultClearance: 'secret' });
  check('a default clearance above the editor\'s own is refused, in English and Arabic', dflt.status === 400 && /up to your own \(Internal\)/.test(dflt.body?.error || '') && ar(dflt) && (await saved()).defaultClearance === 'internal', dflt.body);
  const rule = await put(sec.id, { rules: [{ group: 'g-staff', roles: ['officer'], clearance: 'secret' }] });
  check('…and so is a group rule above it', rule.status === 400 && /not Secret/.test(rule.body?.error || '') && ar(rule) && !(await saved()).rules.length, rule.body);
  const role = await put(sec.id, { rules: [{ group: 'g-staff', roles: ['admin', 'security_admin'], clearance: 'internal' }] });
  check('a rule giving the platform admin role is refused to someone who is not one', role.status === 400 && /Only a platform admin/.test(role.body?.error || '') && ar(role), role.body);
  const fine = await put(sec.id, { defaultClearance: 'public', rules: [{ group: 'g-staff', roles: ['officer'], clearance: 'internal' }] });
  check('rules within the editor\'s own rights are saved', fine.status === 200 && (await saved()).rules.length === 1, fine.body);

  // A Secret platform admin sets more; the others may still change the rest without lowering it.
  const top = await put('u_aisha', { rules: [{ group: 'g-staff', roles: ['officer'], clearance: 'internal' }, { group: 'g-it', roles: ['admin'], clearance: 'secret' }] });
  check('a platform admin cleared to Secret can give Secret and the admin role', top.status === 200, top.body);
  const kept = await put(sec.id, { label: 'Staff sign-in', rules: [...(await saved()).rules, { group: 'g-front', roles: ['staff'], clearance: 'public' }] });
  check('an editor below that can still save the rest, the higher rule left as it was', kept.status === 200 && (await saved()).rules.length === 3 && (await saved()).label === 'Staff sign-in', kept.body);
  const renamed = await put(sec.id, { rules: (await saved()).rules.map((r: any) => (r.group === 'g-it' ? { ...r, group: 'g-*' } : r)) });
  check('…but not move that rule to other groups', renamed.status === 400, renamed.body);

  // Another provider or client decides who can become anyone here.
  const told = count("SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND title LIKE '%changed single sign-on%'", plat.id);
  const iss = await put(plat.id, { issuer: 'https://id.example.org/realms/staff', clientId: 'sullam' });
  check('…setting the first provider is open to the editor', iss.status === 200, iss.body);
  const moved = await put(plat.id, { issuer: 'https://login.example.net/realms/other' });
  check('pointing it at another provider needs a platform admin cleared to Secret', moved.status === 400 && /cleared to Secret/.test(moved.body?.error || '') && ar(moved) && (await saved()).issuer === 'https://id.example.org/realms/staff', moved.body);
  const client = await put(sec.id, { clientId: 'another-client' });
  check('…and so does another client id', client.status === 400 && (await saved()).clientId === 'sullam', client.body);
  const before = count("SELECT COUNT(*) AS n FROM ledger WHERE action = 'identity.sso.widened'");
  const ok = await put('u_aisha', { issuer: 'https://login.example.net/realms/other' });
  const line = all<any>("SELECT summary, data_json FROM ledger WHERE action = 'identity.sso.widened' ORDER BY seq DESC LIMIT 1")[0];
  check('a platform admin cleared to Secret can, and the record keeps before and after', ok.status === 200 && count("SELECT COUNT(*) AS n FROM ledger WHERE action = 'identity.sso.widened'") === before + 1 && /issuer https:\/\/id\.example\.org\/realms\/staff → https:\/\/login\.example\.net\/realms\/other/.test(line?.summary || '') && JSON.parse(line?.data_json || '{}').before?.issuer === 'https://id.example.org/realms/staff', line?.summary);
  check('…and the other platform admins are told', count("SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND title LIKE '%changed single sign-on%'", plat.id) > told);
  const widen = await put('u_aisha', { rules: [...(await saved()).rules, { group: 'g-heads', roles: ['director'], clearance: 'confidential' }] });
  const wline = all<any>("SELECT summary FROM ledger WHERE action = 'identity.sso.widened' ORDER BY seq DESC LIMIT 1")[0]?.summary || '';
  check('a rule that gives more is written down too', widen.status === 200 && /group "g-heads" gives director/.test(wline) && /clearance confidential/.test(wline), wline);
  await put('u_aisha', { issuer: '', clientId: '', rules: [], defaultClearance: 'internal', label: '' });
}

// ---- wrong tries: counted before the check, kept in the database ------------------------------------------
{
  const slow = () => new Promise<boolean>((r) => setTimeout(() => r(false), 30));
  // Sixty wrong tries sent together: each takes its slot before its check starts.
  let checked = 0;
  const together = await Promise.all(
    Array.from({ length: 60 }, async () => {
      const slot = reserveTry([{ key: 't:together' }]);
      if (slot.wait) return 'refused';
      checked++;
      slot.done(await slow());
      return 'checked';
    }),
  );
  check('sixty wrong tries sent together: five are checked, the rest refused', checked === 5 && together.filter((x) => x === 'refused').length === 55, { checked });
  const after = reserveTry([{ key: 't:together' }]);
  check('…and the next try waits about a minute, right answer or not', after.wait > 50_000 && after.wait <= 60_000, after.wait);
  check('the count is in the database, so a restart keeps it', count("SELECT n FROM signin_tries WHERE key = 't:together'") === 5);

  // One at a time: four wrong, then a right one forgives.
  for (let i = 0; i < 4; i++) reserveTry([{ key: 't:forgive' }]).done(false);
  const fifth = reserveTry([{ key: 't:forgive' }]);
  check('four wrong tries leave a fifth', fifth.wait === 0);
  fifth.done(true);
  check('a right answer forgets the wrong ones', count("SELECT COUNT(*) AS n FROM signin_tries WHERE key = 't:forgive'") === 0 && reserveTry([{ key: 't:forgive' }]).wait === 0);
  clearTries('t:forgive');

  // Two keys for one try: the account's own count is forgiven by a right answer, the client's is only not added to.
  for (let i = 0; i < 3; i++) reserveTry([{ key: 't:acct' }, { key: 't:client', max: 20, forgive: false }]).done(false);
  reserveTry([{ key: 't:acct' }, { key: 't:client', max: 20, forgive: false }]).done(true);
  check('a count across accounts is kept when one account signs in', count("SELECT COUNT(*) AS n FROM signin_tries WHERE key = 't:acct'") === 0 && count("SELECT n FROM signin_tries WHERE key = 't:client'") === 3);
  // A wait under any key refuses the try, and nothing is counted while waiting.
  for (let i = 0; i < 17; i++) reserveTry([{ key: `t:acct${i}` }, { key: 't:client', max: 20, forgive: false }]).done(false);
  const spray = reserveTry([{ key: 't:another' }, { key: 't:client', max: 20, forgive: false }]);
  check('twenty wrong tries from one client across many accounts: the next waits', spray.wait > 0 && count("SELECT n FROM signin_tries WHERE key = 't:client'") === 20, spray.wait);
  check('…and a refused try is not counted anywhere', count("SELECT COUNT(*) AS n FROM signin_tries WHERE key = 't:another'") === 0);

  // The wait: one minute at the limit, doubling with each further wrong try, to fifteen minutes.
  const waits: number[] = [];
  for (let i = 0; i < 11; i++) {
    run("UPDATE signin_tries SET until = ? WHERE key = 't:grow'", Date.now() - 1); // as if the wait were over
    const s = reserveTry([{ key: 't:grow' }]);
    s.done(false);
    waits.push(Math.round((Number(get<any>("SELECT until FROM signin_tries WHERE key = 't:grow'")?.until || 0) - Date.now()) / 60_000));
  }
  check('the wait is 1 minute at five wrong tries, doubles, and stops at 15', waits.slice(0, 4).every((w) => w <= 0) && waits.slice(4).join(',') === '1,2,4,8,15,15,15', waits);
  // Once the wait is over, one try at a time.
  run("UPDATE signin_tries SET until = ? WHERE key = 't:grow'", Date.now() - 1);
  const one = reserveTry([{ key: 't:grow' }]);
  const two = reserveTry([{ key: 't:grow' }]);
  check('after a wait, tries go one at a time', one.wait === 0 && two.wait > 0);
  one.done(false);
  const started = (() => {
    for (let i = 0; i < 4; i++) reserveTry([{ key: 't:start' }]).done(false);
    return reserveTry([{ key: 't:start' }]).done(false);
  })();
  check('the try that starts a wait says so, once', started.join() === 't:start' && reserveTry([{ key: 't:start' }]).wait > 0, started);
  // Forgotten a quarter of an hour after the last wrong try.
  run("UPDATE signin_tries SET last_at = ?, until = 0 WHERE key = 't:acct0'", Date.now() - 16 * 60_000);
  check('wrong tries are forgotten after fifteen quiet minutes', reserveTry([{ key: 't:acct0' }]).wait === 0 && count("SELECT COUNT(*) AS n FROM signin_tries WHERE key = 't:acct0'") === 0);
  // Forgetting from outside: one count, or an account's from every client and from anywhere, and no other account's.
  const keys = ['t:old', 'login:t@example.org|203.0.113.9', 'login:t@example.org|local', 'login:t@example.org', 'login:t@example.orgx|local'];
  for (const key of keys) for (let i = 0; i < 5; i++) reserveTry([{ key }]).done(false);
  clearTries('t:old');
  clearLoginTries?.('t@example.org');
  const left = all<any>("SELECT key FROM signin_tries WHERE key = 't:old' OR key LIKE 'login:t@%'").map((r) => r.key);
  check('clearTries forgets one count; clearLoginTries an account\'s from everywhere, and no other\'s', JSON.stringify(left) === JSON.stringify(['login:t@example.orgx|local']), left);
  run("DELETE FROM signin_tries WHERE key LIKE 'login:t@%'");
  run("DELETE FROM signin_tries WHERE key LIKE 't:%'");
}

// ---- an administrator's edit acts on people as they are when it arrives, not when it began ---------------
{
  const A = (await import('../server/auth.ts')) as any;
  /** A session of its own for someone who is not a sample person. */
  const sessionFor = (id: string) => {
    const sid = uid('s_');
    run('INSERT INTO sessions (id, user_id, created_at, expires_at, via) VALUES (?,?,?,?,?)', sessionKey(sid), id, now(), new Date(Date.now() + 3600_000).toISOString(), 'password');
    return `sullam_session=${sid}`;
  };
  /** A request whose body arrives only when `send` is called, as over a slow connection. */
  const slow = async (cookie: string, method: string, path: string, body: any, type = 'application/json') => {
    let push: (() => void) | null = null;
    const bytes = new TextEncoder().encode(typeof body === 'string' ? body : JSON.stringify(body));
    const stream = new ReadableStream<Uint8Array>({ start: (ctl) => void (push = () => (ctl.enqueue(bytes), ctl.close())) });
    // Its length is said up front, as a browser says it, so nothing reads the body before the route does.
    const answer = Promise.resolve(k.app.fetch(new Request('http://x' + path, { method, headers: { cookie, 'content-type': type, 'content-length': String(bytes.length) }, body: stream, duplex: 'half' } as any))).then(async (r) => ({ status: r.status, body: (await r.json().catch(() => null)) as any }));
    await new Promise((ok) => setTimeout(ok, 30)); // its headers are read and it waits for the body
    const hung = new Promise<{ status: string; body: null }>((ok) => setTimeout(() => ok({ status: 'still waiting', body: null }), 3000));
    return { send: () => (push?.(), Promise.race([answer, hung])), answer: () => Promise.race([answer, hung]) };
  };
  const made: string[] = [];
  const admin = (name: string) => upsertUser({ name, email: `${uid('a')}@example.org`, roles: ['admin'], groups: [], clearance: 'secret', source: 'local' });
  const officer = (name: string) => upsertUser({ name, email: `${uid('o')}@example.org`, roles: ['officer'], groups: [], clearance: 'confidential', source: 'local' });
  const keep = <T extends { id: string }>(u: T) => (made.push(u.id), u);
  const rolesOf = (id: string) => getUserById(id)!.roles.slice().sort();

  // A role taken away while another administrator's edit of the same person is on its way does not come back.
  const t = keep(officer('Lubna Example'));
  const b = keep(admin('Majid Example'));
  await raw('u_aisha', 'PATCH', `/api/admin/users/${t.id}`, { roles: ['officer', 'admin'] });
  const edit = await slow(sessionFor(b.id), 'PATCH', `/api/admin/users/${t.id}`, { clearance: 'secret' });
  const demoted = await raw('u_aisha', 'PATCH', `/api/admin/users/${t.id}`, { roles: ['officer'] });
  const late = await edit.send();
  const line = all<any>("SELECT summary, data_json FROM ledger WHERE action = 'identity.user.updated' AND subject = ? AND actor = ? ORDER BY seq DESC LIMIT 1", t.id, b.id)[0];
  check('an edit that arrives after a role was taken away does not give the role back', demoted.status === 200 && late.status === 200 && JSON.stringify(rolesOf(t.id)) === '["officer"]' && getUserById(t.id)!.clearance === 'secret', { late: late.status, roles: rolesOf(t.id) });
  check('…and its record line starts from the person as they were when it arrived', !!line && !/roles/.test(line.summary) && JSON.stringify(JSON.parse(line.data_json).before.roles) === '["officer"]', line);

  // An administrator removed while their edit is on its way: it does not complete with their old rights.
  const c2 = keep(admin('Nadia Example'));
  const k2 = keep(officer('Omar Example'));
  const grant = await slow(sessionFor(c2.id), 'PATCH', `/api/admin/users/${k2.id}`, { roles: ['officer', 'admin'] });
  const removed = await raw('u_aisha', 'DELETE', `/api/admin/users/${c2.id}`);
  const after = await grant.send();
  check('an administrator removed while their edit was on its way: it is refused (401), in English and Arabic', removed.status === 200 && after.status === 401 && !!after.body?.error_ar && !rolesOf(k2.id).includes('admin'), { removed: removed.status, after, roles: rolesOf(k2.id) });

  // An administrator who loses the role while setting someone's password: nothing is set.
  const c3 = keep(admin('Qasim Example'));
  const p3 = keep(officer('Rana Example'));
  const reset = await slow(sessionFor(c3.id), 'POST', `/api/admin/users/${p3.id}/password`, { password: 'Slow-Harbour-Lantern-61' });
  await raw('u_aisha', 'PATCH', `/api/admin/users/${c3.id}`, { roles: ['officer'] });
  const resetAfter = await reset.send();
  check('an administrator demoted while setting a password: refused, and no password is set', resetAfter.status === 401 && !get<any>('SELECT 1 AS x FROM user_secrets WHERE user_id = ?', p3.id), resetAfter);

  // A body that never arrives is not waited for.
  A.setBodyWaitForTests?.(200);
  const stuck = await slow(sessionFor(keep(admin('Salim Example')).id), 'PATCH', `/api/admin/users/${keep(officer('Tahani Example')).id}`, { clearance: 'secret' });
  const gaveUp = await stuck.answer();
  A.setBodyWaitForTests?.(10_000);
  check('an edit whose body never arrives is given up on (408)', gaveUp.status === 408, gaveUp);
  // Every other change only an administrator may make: its body arrives first, and then the administrator is asked about again.
  const labelsBefore = JSON.stringify(getSetting('ai_labels', null));
  const adminOnly: [string, string, any, string?][] = [
    ['POST', '/api/connectors/discover', {}],
    ['POST', '/api/connectors', {}],
    ['PATCH', '/api/connectors/no-such-system', { readOnly: false }],
    ['PUT', '/api/connectors/no-such-system/ceiling', { maxClass: 'internal' }],
    ['POST', '/api/connectors/no-such-system/op/test', {}],
    ['POST', '/api/connectors/no-such-system/inbound/m/test', {}],
    ['PUT', '/api/library/reading', {}],
    ['POST', '/api/library/reading/try', '--b\r\nContent-Disposition: form-data; name="file"; filename="scan.pdf"\r\nContent-Type: application/pdf\r\n\r\n%PDF-1.4\r\n--b--\r\n', 'multipart/form-data; boundary=b'],
    ['PUT', '/api/admin/notice', { en: 'A late notice.', ar: 'إشعار متأخر.' }],
    ['PUT', '/api/admin/notice/labels', { docx: true, letters: true }],
    ['POST', '/api/agents', {}],
    ['PUT', '/api/agents/no-such-agent', {}],
    ['POST', '/api/agents/no-such-agent/enable', { enabled: true }],
    ['PUT', '/api/admin/processing/profile', {}],
    ['PUT', '/api/admin/processing/records/no-such-use', {}],
    ['PUT', '/api/admin/processing/grounds/conn:no-such-system', {}],
    ['POST', '/api/admin/processing/versions', {}],
    ['POST', '/api/admin/processing/versions/9999/signoff', {}],
    ['PUT', '/api/integrations/policy', {}],
    ['POST', '/api/integrations/tokens', { name: 'Late token Example', scopes: ['mcp'] }],
    ['POST', '/api/integrations/servers', {}],
    ['PUT', '/api/integrations/servers/no-such-server', {}],
    ['POST', '/api/integrations/servers/no-such-server/tools/review', {}],
    ['PUT', '/api/admin/register/no-such-use', {}],
    ['PATCH', '/api/proactive/settings', {}],
    ['PATCH', '/api/proactive/checks/no-such-check', {}],
    ['POST', '/api/modules/drafts/no-such-draft/install', {}],
    // …and those that ask for the administrator role in the route itself
    ['POST', '/api/workspace', { kind: 'team' }],
    ['POST', '/api/admin/identity/check', { issuer: '' }],
    ['POST', '/api/admin/identity/map', { groups: [] }],
    ['PUT', '/api/memory/brief', { scope: 'shared', text: 'A late shared brief.' }],
    ['PUT', '/api/resident/reach/chat-apps', { value: 'off' }],
    ['PUT', '/api/web', {}],
    ['POST', '/api/code', {}],
    ['PUT', '/api/browser/settings', {}],
    ['PUT', '/api/browser/prepare-only', {}],
    ['PUT', '/api/voice', {}],
    ['POST', '/api/skills', { shared: true, name: 'A late shared skill' }],
    ['POST', '/api/skills/import', '--b\r\nContent-Disposition: form-data; name="shared"\r\n\r\n1\r\n--b\r\nContent-Disposition: form-data; name="file"; filename="SKILL.md"\r\nContent-Type: text/markdown\r\n\r\n# A late skill\r\n--b--\r\n', 'multipart/form-data; boundary=b'],
    ['PUT', '/api/routines/no-such-workflow', {}],
    ['POST', '/api/routines/no-such-workflow/status', { status: 'live' }],
    ['PUT', '/api/mac/access', { kind: 'calendar', on: true }],
  ];
  const notRefused: any[] = [];
  for (const [method, path, body, type] of adminOnly) {
    const a = keep(admin('Wafa Example'));
    const req = await slow(sessionFor(a.id), method, path, body, type);
    await raw('u_aisha', 'PATCH', `/api/admin/users/${a.id}`, { roles: ['officer'] });
    const r = await req.send();
    if (r.status !== 401 || !r.body?.error_ar) notRefused.push({ method, path, status: r.status, error: r.body?.error });
  }
  check('every change only an administrator may make: refused (401, in English and Arabic) when they lost the role while it was on its way', notRefused.length === 0, notRefused);
  check('…and nothing was changed: the AI labels are as they were and no token was made', JSON.stringify(getSetting('ai_labels', null)) === labelsBefore && !get<any>("SELECT 1 AS x FROM api_tokens WHERE name = 'Late token Example'"), { labels: getSetting('ai_labels', null) });
  // The people made here leave again, so the sections after this one find the demonstration as it was.
  for (const id of made) run("UPDATE users SET source = 'removed', email = NULL, roles_json = '[]', clearance = 'public' WHERE id = ?", id);
  run(`DELETE FROM sessions WHERE user_id IN (${made.map(() => '?').join(',')})`, ...made);
}

// ---- password sign-in: counted before the check, per client, per account and across accounts -------------
{
  const S = (await import('../server/signin.ts')) as any;
  const { setPassword } = S;
  const LOGIN_ACCOUNT_MAX: number = S.LOGIN_ACCOUNT_MAX ?? 25;
  const LOGIN_CLIENT_MAX: number = S.LOGIN_CLIENT_MAX ?? 20;
  const pw = 'Kestrel-meadow-42-lantern';
  const acct = upsertUser({ name: 'Mona Signin', email: 'mona.signin@example.org', roles: ['officer'], groups: [], clearance: 'internal', source: 'local' });
  await setPassword(acct.id, pw, 'system');
  /** A request from a client at this address. */
  const from = async (ip: string, path: string, body: any, cookie = '') => {
    const res = await k.app.fetch(new Request('http://x' + path, { method: 'POST', headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) }, body: JSON.stringify(body) }), { incoming: { socket: { remoteAddress: ip } } } as any);
    return { status: res.status, body: (await res.json().catch(() => null)) as any, cookie: (res.headers.get('set-cookie') || '').split(';')[0] };
  };
  const signIn = (ip: string, email: string, password: string) => from(ip, '/api/auth/login', { email, password });
  const tally = (xs: { status: number }[]) => xs.reduce<Record<number, number>>((t, x) => ((t[x.status] = (t[x.status] || 0) + 1), t), {});
  run('DELETE FROM signin_tries');

  const together = await Promise.all(Array.from({ length: 60 }, () => signIn('203.0.113.10', acct.email!, 'not-the-password')));
  check('sixty wrong passwords sent together from one client: five are checked, the rest wait', JSON.stringify(tally(together)) === JSON.stringify({ 401: 5, 429: 55 }), tally(together));
  const right = await signIn('203.0.113.10', acct.email!, pw);
  check('…then even the right password waits there, saying so in English and Arabic', right.status === 429 && right.body?.retryInS > 0 && /Too many wrong tries/.test(right.body?.error) && /محاولات/.test(right.body?.error_ar || ''), right);
  const elsewhere = await signIn('198.51.100.20', acct.email!, pw);
  check('…while the owner signs in from another client', elsewhere.status === 200 && elsewhere.body?.user?.id === acct.id, elsewhere.status);

  run('DELETE FROM signin_tries');
  for (let i = 0; i < LOGIN_ACCOUNT_MAX; i++) await signIn(`192.0.2.${i + 1}`, acct.email!, 'wrong-again');
  const paused = await signIn('198.51.100.21', acct.email!, pw);
  const pauseLine = all<any>("SELECT summary FROM ledger WHERE action = 'session.tries_paused' AND subject = ?", acct.id);
  check(`${LOGIN_ACCOUNT_MAX} wrong passwords for one account from many clients: it waits a minute, and the record says so`, paused.status === 429 && paused.body?.retryInS <= 60 && pauseLine.length === 1, { status: paused.status, retry: paused.body?.retryInS, pauseLine });

  run('DELETE FROM signin_tries');
  const spray: number[] = [];
  for (let i = 0; i <= LOGIN_CLIENT_MAX; i++) spray.push((await signIn('203.0.113.66', `nobody${i}@example.org`, 'Summer-2026-guess')).status);
  const sprayLine = all<any>("SELECT summary FROM ledger WHERE action = 'session.tries_paused' AND subject = '203.0.113.66'");
  check(`one client trying a password on many accounts waits after ${LOGIN_CLIENT_MAX}, and the record says so`, spray.slice(0, LOGIN_CLIENT_MAX).every((x) => x === 401) && spray[LOGIN_CLIENT_MAX] === 429 && sprayLine.length === 1, { spray, sprayLine });

  run('DELETE FROM signin_tries');
  const changes = await Promise.all(Array.from({ length: 30 }, () => from('198.51.100.20', '/api/me/password', { current: 'not-it', next: 'Another-long-pass-77' }, elsewhere.cookie)));
  check('thirty wrong current passwords sent together: five are checked, the rest wait', JSON.stringify(tally(changes)) === JSON.stringify({ 400: 5, 429: 25 }), tally(changes));
  run('DELETE FROM signin_tries');
}

// ---- a live stream ends with the session it lives on ------------------------------------------------------
{
  const { publish } = await import('../server/events.ts');
  /** A session of its own each time, so one person can have several. */
  const signIn = async (id: string) => {
    const r = await k.app.fetch(new Request('http://x/api/auth/demo', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ userId: id }) }));
    return (r.headers.get('set-cookie') || '').split(';')[0];
  };
  const as = (cookie: string, method: string, p: string, body?: any) => k.app.fetch(new Request('http://x' + p, { method, headers: { cookie, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }));
  /** A live stream as its person hears it; `over` once the server has closed it. */
  const listen = async (cookie: string) => {
    const ctl = new AbortController();
    const res = await k.app.fetch(new Request('http://x/api/events', { headers: { cookie }, signal: ctl.signal }));
    const reader = res.body!.getReader();
    let said = '';
    let over = false;
    let reading: Promise<ReadableStreamReadResult<Uint8Array>> | null = null;
    const read = async (until: (s: string) => boolean, ms: number) => {
      for (const end = Date.now() + ms; !until(said) && !over && Date.now() < end; ) {
        reading ||= reader.read();
        const r = await Promise.race([reading, new Promise<null>((ok) => setTimeout(() => ok(null), 50))]);
        if (!r) continue;
        reading = null;
        if (r.done) over = true;
        else said += new TextDecoder().decode(r.value);
      }
    };
    await read((s) => /event: ready/.test(s), 3000);
    return {
      hears: async (word: string) => (await read((s) => s.includes(word), 1500), said.includes(word)),
      closes: async () => (await read(() => false, 1500), over),
      stop: () => (ctl.abort(), reader.cancel().catch(() => {})),
    };
  };
  const person = (name: string) => upsertUser({ name, email: `${uid('s')}@example.org`, roles: ['staff'], groups: [], clearance: 'internal', source: 'local' });
  let n = 0;
  const say = () => {
    const word = `said-${++n}`;
    publish('global', 'check.said', { word });
    return word;
  };
  const PW = 'Quiet-River-Lantern-42';

  const one = person('Sumaya Example');
  const s1 = await listen(await signIn(one.id));
  check('a live stream hears what is said', await s1.hears(say()));
  await raw('u_aisha', 'POST', `/api/admin/users/${one.id}/signout`);
  const w1 = say();
  check('signing a person out closes their live stream at once, and nothing more reaches it', (await s1.closes()) && !(await s1.hears(w1)));

  const two = person('Fatma Example');
  const s2 = await listen(await signIn(two.id));
  await raw('u_aisha', 'DELETE', `/api/admin/users/${two.id}`);
  check('…and so does removing them', (await s2.closes()) && !(await s2.hears(say())));

  const three = person('Ghanim Example');
  const s3 = await listen(await signIn(three.id));
  const reset = await raw('u_aisha', 'POST', `/api/admin/users/${three.id}/password`, { password: PW });
  check('…and an administrator setting a new password for them', reset.status === 200 && (await s3.closes()), reset.status);

  // Their own new password signs them out everywhere else: the stream on the session they used goes on.
  const four = person('Hind Example');
  const here = await signIn(four.id);
  const kept = await listen(here);
  const other = await listen(await signIn(four.id));
  const own = await as(here, 'POST', '/api/me/password', { next: PW });
  const w4 = say();
  check('choosing a new password closes their streams elsewhere, not the one where they chose it', own.status === 200 && (await other.closes()) && (await kept.hears(w4)), own.status);
  kept.stop();

  // What they may hear changes: the stream closes before its next event, and the page opens a new one.
  const five = person('Ibrahim Example');
  const s5 = await listen(await signIn(five.id));
  await raw('u_aisha', 'PATCH', `/api/admin/users/${five.id}`, { clearance: 'public' });
  const w5 = say();
  check('a change of clearance closes the stream before anything more is sent on it', !(await s5.hears(w5)) && (await s5.closes()));
  const six = person('Jawaher Example');
  const s6 = await listen(await signIn(six.id));
  await raw('u_aisha', 'PATCH', `/api/admin/users/${six.id}`, { roles: ['officer'] });
  check('…and so does a change of role', !(await s6.hears(say())) && (await s6.closes()));

  // Signing out of one session closes the stream on it at its next event or ping.
  const seven = person('Khawla Example');
  const mine = await signIn(seven.id);
  const s7 = await listen(mine);
  await as(mine, 'POST', '/api/auth/logout');
  check('signing out closes the stream on that session', !(await s7.hears(say())) && (await s7.closes()));
}

// ---- who is still here, and ending a person's access ----------------------------------------------------
const admin = getUserById('u_khalid') || (all<any>("SELECT id FROM users WHERE roles_json LIKE '%\"admin\"%'")[0] && getUserById(all<any>("SELECT id FROM users WHERE roles_json LIKE '%\"admin\"%'")[0].id))!;
const person = (name: string, clearance = 'confidential') => upsertUser({ name, email: `${uid('p')}@example.org`, roles: ['desk_owner'], groups: ['licensing'], clearance: clearance as any, source: 'local' });
/** One of everything that lets a person in or acts for them. */
function give(u: { id: string }) {
  const sid = uid('s_');
  run('INSERT INTO sessions (id, user_id, created_at, expires_at, via) VALUES (?,?,?,?,?)', sid, u.id, now(), new Date(Date.now() + 3600_000).toISOString(), 'password');
  run('INSERT INTO sessions (id, user_id, created_at, expires_at, via) VALUES (?,?,?,?,?)', uid('s_'), u.id, now(), new Date(Date.now() + 3600_000).toISOString(), 'password');
  const device = uid('ph_');
  run('INSERT INTO phone_devices (id, user_id, name, kind, secret_hash, created_at) VALUES (?,?,?,?,?,?)', device, u.id, 'Phone', 'browser', 'not-a-real-hash', now());
  run('INSERT INTO sessions (id, user_id, created_at, expires_at, via, device_id) VALUES (?,?,?,?,?,?)', uid('s_'), u.id, now(), new Date(Date.now() + 3600_000).toISOString(), 'phone', device);
  keepSub(u.id, device, { endpoint: `https://push.example.org/${uid()}`, p256dh: 'k', auth: 'a' } as any);
  setSetting(`resident.telegram.${u.id}`, { token: seal('123:made-up'), bot: { id: 1, username: 'example_bot' }, chatId: 555, connectedAt: now() });
  newApiToken(u.id, 'A program', ['api']);
  run('INSERT INTO user_secrets (user_id, password_hash, set_at, set_by) VALUES (?,?,?,?)', u.id, 'scrypt$1$1$1$AAAA$AAAA', now(), u.id);
  const live = Rt.insertRoutine({ id: uid('rt_'), name: { en: 'Weekly reminder', ar: 'تذكير أسبوعي' }, desk_id: null, owner: u.id, status: 'live', trigger: { type: 'webhook' }, check: [], steps: [], faces: [], source: 'user', published_by: u.id, published_at: now() } as any).id;
  const draft = Rt.insertRoutine({ id: uid('rt_'), name: { en: 'A draft', ar: 'مسودة' }, desk_id: null, owner: u.id, status: 'draft', trigger: { type: 'manual' }, check: [], steps: [], faces: [], source: 'user', published_by: null, published_at: null } as any).id;
  const hook = Rt.rotateHookToken(live);
  const goal = Res.insertGoal({ userId: u.id, title: 'Morning summary', brief: 'Summarise what is new.', when: { kind: 'daily', at: '07:30' } as any });
  return { sid, device, live, draft, hook, goal: goal.id };
}
const has = (u: { id: string }) => ({
  sessions: count('SELECT COUNT(*) AS n FROM sessions WHERE user_id = ?', u.id),
  phones: count('SELECT COUNT(*) AS n FROM phone_devices WHERE user_id = ? AND revoked_at IS NULL', u.id),
  subs: subsOf(u.id).length,
  telegram: !!getSetting(`resident.telegram.${u.id}`, null),
  tokens: count('SELECT COUNT(*) AS n FROM api_tokens WHERE user_id = ?', u.id),
  password: count('SELECT COUNT(*) AS n FROM user_secrets WHERE user_id = ?', u.id),
});

{
  // Signing someone out everywhere: every way of being signed in, and nothing that works for them.
  const u = person('Salma Example');
  const mine = give(u);
  const told: [string, string | null][] = [];
  onSessionsEnded((id, keep) => void told.push([id, keep]));
  const ended = endAccess(u.id, { reach: 'signout' });
  const left = has(u);
  check('signing out everywhere ends sessions, phones, notifications and the Telegram link', left.sessions === 0 && left.phones === 0 && left.subs === 0 && !left.telegram, left);
  check('…says what it ended', ended.sessions === 2 && ended.phones === 1 && ended.telegram === true, ended);
  check('…tells whoever holds something open for them', told.some(([id, keep]) => id === u.id && keep === null), told);
  check('…and leaves their tokens, password, workflows and goals alone', left.tokens === 1 && left.password === 1 && Rt.getRoutine(mine.live)?.status === 'live' && Res.getGoal(mine.goal)?.status === 'on' && Rt.tokenMatches(mine.live, mine.hook));

  // Their own "sign out everywhere else" keeps the session they are using.
  const keep = uid('s_');
  run('INSERT INTO sessions (id, user_id, created_at, expires_at, via) VALUES (?,?,?,?,?)', keep, u.id, now(), new Date(Date.now() + 3600_000).toISOString(), 'password');
  run('INSERT INTO sessions (id, user_id, created_at, expires_at, via) VALUES (?,?,?,?,?)', uid('s_'), u.id, now(), new Date(Date.now() + 3600_000).toISOString(), 'password');
  check('ending all but one session keeps that one', endSessions(u.id, keep) === 1 && !!get('SELECT 1 FROM sessions WHERE id = ?', keep) && has(u).sessions === 1);
}

{
  // Leaving: that, and what acts for them.
  const u = person('Rashid Example');
  const mine = give(u);
  const ended = endAccess(u.id, { reach: 'leave' });
  const left = has(u);
  check('leaving ends every way in and their API tokens', left.sessions === 0 && left.phones === 0 && left.subs === 0 && !left.telegram && left.tokens === 0, left);
  check('…pauses the workflows they published, and only those', Rt.getRoutine(mine.live)?.status === 'paused' && Rt.getRoutine(mine.draft)?.status === 'draft' && ended.workflows.length === 1 && ended.workflows[0].name === 'Weekly reminder', ended.workflows);
  check('…and the workflow\'s old web address secret no longer matches', !Rt.tokenMatches(mine.live, mine.hook) && !!Rt.hookToken(mine.live));
  check('…switches off Sullam\'s own work for them', Res.isPaused(u.id) && Res.getGoal(mine.goal)?.status === 'off' && ended.goals === 1 && !Res.liveGoals().some((g: any) => g.user_id === u.id));
  check('the summary for the record lists each thing once', /2 sessions/.test(endedWords(ended)) && /1 paired phone/.test(endedWords(ended)) && /the Telegram link/.test(endedWords(ended)) && /1 API token/.test(endedWords(ended)) && /1 live workflow paused \(“Weekly reminder”\)/.test(endedWords(ended)) && /1 goal switched off/.test(endedWords(ended)), endedWords(ended));
  check('…and is empty when nothing was ended', endedWords(endAccess(u.id, { reach: 'leave' })) === '');
  check('a person whose access ended this way is still a person here', isActive(get('SELECT * FROM users WHERE id = ?', u.id)) && !!getActiveUser(u.id) && has(u).password === 1);
}

{
  // Removing a person: leaving for good.
  const u = person('Dana Example', 'secret');
  const mine = give(u);
  run('UPDATE users SET external_id = ? WHERE id = ?', 'https://id.example.org|dana', u.id);
  const before = count("SELECT COUNT(*) AS n FROM ledger WHERE action = 'identity.user.removed'");
  removePerson(u, admin);
  const row = get<any>('SELECT * FROM users WHERE id = ?', u.id);
  const left = has(u);
  check('a removed person has no way in left', left.sessions === 0 && left.phones === 0 && left.subs === 0 && !left.telegram && left.tokens === 0 && left.password === 0, left);
  check('…no role, no group, the lowest clearance, and a free email', row.source === 'removed' && row.roles_json === '[]' && row.groups_json === '[]' && row.clearance === 'public' && row.email === null, row);
  check('…their single sign-on link stays on the row, so that identity is still known as removed', row.external_id === 'https://id.example.org|dana');
  check('…their workflows are paused and their goals off', Rt.getRoutine(mine.live)?.status === 'paused' && Res.getGoal(mine.goal)?.status === 'off');
  check('they keep a name for the record', getUserById(u.id)?.name === 'Dana Example');
  check('…but are not an active person', !isActive(row) && getActiveUser(u.id) === undefined && getActiveUser('u_nobody') === undefined);
  const lines = all<any>("SELECT * FROM ledger WHERE action = 'identity.user.removed' AND subject = ?", u.id);
  check('one line in the record says who removed them and what was ended', lines.length === 1 && count("SELECT COUNT(*) AS n FROM ledger WHERE action = 'identity.user.removed'") === before + 1 && lines[0].actor === admin.id && /removed Dana Example/.test(lines[0].summary) && /Weekly reminder/.test(lines[0].summary) && /2 sessions/.test(lines[0].summary), lines.map((l) => l.summary));
}

// ---- the routes that act on a person ask the clearance rule first ---------------------------------------
{
  const add = (name: string, roles: string[], clearance: string) => upsertUser({ name, email: `${uid('p')}@example.org`, roles, groups: [], clearance: clearance as any, source: 'local' });
  const low = add('Layla Example', ['admin'], 'internal'); // a platform admin cleared to Internal
  const lowSec = add('Faisal Example', ['security_admin'], 'internal'); // manages people, not a platform admin
  const peer = add('Hind Example', ['officer'], 'internal');
  const below = add('Majid Example', ['staff'], 'public');
  const above = add('Reem Example', ['officer'], 'confidential');
  const top = add('Zayd Example', ['admin', 'security_admin'], 'secret');
  const refusals = () => count("SELECT COUNT(*) AS n FROM ledger WHERE action = 'identity.refused'");
  const rowOf = (u: { id: string }) => get<any>('SELECT roles_json, clearance, source FROM users WHERE id = ?', u.id);
  const secret = (u: { id: string }) => get<any>('SELECT password_hash FROM user_secrets WHERE user_id = ?', u.id)?.password_hash;
  const session = (u: { id: string }) => run('INSERT INTO sessions (id, user_id, created_at, expires_at, via) VALUES (?,?,?,?,?)', uid('s_'), u.id, now(), new Date(Date.now() + 3600_000).toISOString(), 'password');
  const sessions = (u: { id: string }) => count('SELECT COUNT(*) AS n FROM sessions WHERE user_id = ?', u.id);
  const tokens = (u: { id: string }) => count('SELECT COUNT(*) AS n FROM api_tokens WHERE user_id = ?', u.id);
  const PW = 'A-temporary-pass-41';
  const refused = (r: any, who: string) => r.status === 403 && new RegExp(who).test(r.body?.error || '') && new RegExp(who).test(r.body?.error_ar || '') && /Ask an administrator cleared to/.test(r.body.error) && /[\u0600-\u06FF]/.test(r.body.error_ar);

  // Each way of acting on a person, tried by an administrator cleared below them.
  for (const [who, target] of [
    ['Zayd Example', top],
    ['Reem Example', above],
  ] as const) {
    session(target);
    const before = { row: rowOf(target), secret: secret(target), sessions: sessions(target), tokens: tokens(target), refusals: refusals() };
    const pw = await raw(low.id, 'POST', `/api/admin/users/${target.id}/password`, { password: PW });
    check(`a new password for ${who} (cleared above) is refused, in English and Arabic`, refused(pw, who) && secret(target) === before.secret, pw.body);
    const lower = await raw(low.id, 'PATCH', `/api/admin/users/${target.id}`, { clearance: 'internal' });
    check(`…so is lowering their clearance`, refused(lower, who) && rowOf(target).clearance === before.row.clearance, lower.body);
    const roles = await raw(low.id, 'PATCH', `/api/admin/users/${target.id}`, { roles: ['staff'] });
    check(`…changing their roles`, refused(roles, who) && rowOf(target).roles_json === before.row.roles_json, roles.body);
    const out = await raw(low.id, 'POST', `/api/admin/users/${target.id}/signout`);
    check(`…signing them out`, refused(out, who) && sessions(target) === before.sessions, out.body);
    const gone = await raw(low.id, 'DELETE', `/api/admin/users/${target.id}`);
    check(`…removing them`, refused(gone, who) && rowOf(target).source === 'local', gone.body);
    const token = await raw(low.id, 'POST', '/api/integrations/tokens', { name: 'A program', userId: target.id });
    check(`…and making an API token that acts as them`, refused(token, who) && !token.body?.token && tokens(target) === before.tokens, token.body);
    check(`each of the six refusals is a line in the record`, refusals() === before.refusals + 6, refusals() - before.refusals);
  }
  {
    const line = all<any>("SELECT * FROM ledger WHERE action = 'identity.refused' AND subject = ? ORDER BY seq", top.id)[0];
    check('the line names who tried, whom, and that nothing changed', !!line && line.actor === low.id && /Layla Example tried to set a new password for Zayd Example/.test(line.summary) && /Nothing was changed/.test(line.summary), line?.summary);
    const sec = await raw(lowSec.id, 'POST', `/api/admin/users/${above.id}/signout`);
    check('the rule holds for anyone who manages people, not only platform admins', refused(sec, 'Reem Example'), sec.body);
  }

  // The same administrator can still help people at or below their own clearance.
  for (const [who, target] of [
    ['an equal', peer],
    ['someone below', below],
  ] as const) {
    session(target);
    const pw = await raw(low.id, 'POST', `/api/admin/users/${target.id}/password`, { password: PW });
    check(`a new password for ${who} still works`, pw.status === 200 && !!secret(target), pw.body);
    session(target);
    const out = await raw(low.id, 'POST', `/api/admin/users/${target.id}/signout`);
    check(`…signing them out`, out.status === 200 && sessions(target) === 0, out.body);
    const roles = await raw(low.id, 'PATCH', `/api/admin/users/${target.id}`, { roles: ['officer', 'desk_owner'] });
    check(`…changing their roles`, roles.status === 200 && rowOf(target).roles_json === '["officer","desk_owner"]', roles.body);
    const token = await raw(low.id, 'POST', '/api/integrations/tokens', { name: 'A program', userId: target.id });
    check(`…a token that acts as them`, token.status === 200 && !!token.body?.token, token.status);
  }
  {
    const raise = await raw(low.id, 'PATCH', `/api/admin/users/${peer.id}`, { clearance: 'confidential' });
    check('granting a clearance above your own is still refused, now in Arabic too', raise.status === 400 && /up to your own/.test(raise.body?.error || '') && /[\u0600-\u06FF]/.test(raise.body?.error_ar || '') && rowOf(peer).clearance === 'internal', raise.body);
    const down = await raw(low.id, 'PATCH', `/api/admin/users/${peer.id}`, { clearance: 'public' });
    check('lowering an equal is allowed', down.status === 200 && rowOf(peer).clearance === 'public', down.body);
    const gone = await raw(low.id, 'DELETE', `/api/admin/users/${below.id}`);
    check('removing someone below is allowed', gone.status === 200 && rowOf(below).source === 'removed', gone.body);
    const mine = await raw(low.id, 'POST', '/api/integrations/tokens', { name: 'My own program' });
    check('a token for yourself is allowed', mine.status === 200 && !!mine.body?.token, mine.status);
  }

  // An administrator cleared to Secret can do all of it.
  {
    session(above);
    const pw = await raw(top.id, 'POST', `/api/admin/users/${above.id}/password`, { password: PW });
    const out = await raw(top.id, 'POST', `/api/admin/users/${above.id}/signout`);
    const lower = await raw(top.id, 'PATCH', `/api/admin/users/${above.id}`, { clearance: 'internal', roles: ['staff'] });
    const gone = await raw(top.id, 'DELETE', `/api/admin/users/${above.id}`);
    check('an administrator cleared to Secret can reset, sign out, change and remove the same person', pw.status === 200 && out.status === 200 && lower.status === 200 && gone.status === 200, [pw.status, out.status, lower.status, gone.status]);
  }

  // Someone must be left who can grant Secret again.
  {
    const others = all<any>("SELECT id, roles_json FROM users WHERE clearance = 'secret' AND source IS NOT 'removed' AND id != ?", top.id).filter((u) => JSON.parse(u.roles_json).includes('admin'));
    check('the demonstration starts with one other platform admin cleared to Secret', others.length === 1 && others[0].id === 'u_aisha', others);
    const one = await raw(top.id, 'PATCH', '/api/admin/users/u_aisha', { clearance: 'confidential' });
    check('with two platform admins cleared to Secret, one may lower the other', one.status === 200 && rowOf({ id: 'u_aisha' }).clearance === 'confidential', one.body);
    const last = (r: any) => r.status === 400 && /last platform admin cleared to Secret/.test(r.body?.error || '') && /سري للغاية/.test(r.body?.error_ar || '');
    const self = await raw(top.id, 'PATCH', `/api/admin/users/${top.id}`, { clearance: 'confidential' });
    check('the last one cannot lower their own clearance, with the reason in English and Arabic', last(self) && rowOf(top).clearance === 'secret', self.body);
    const keeper = add('Nawal Example', ['security_admin'], 'secret'); // cleared to Secret, manages people, not a platform admin
    const lowered = await raw(keeper.id, 'PATCH', `/api/admin/users/${top.id}`, { clearance: 'internal' });
    check('…nor can anyone else lower it', last(lowered) && rowOf(top).clearance === 'secret', lowered.body);
    // A second platform admin cleared to Secret, who then tries to take the role from the last one after losing their own clearance.
    const second = add('Badr Example', ['admin'], 'secret');
    const role = await raw(second.id, 'PATCH', `/api/admin/users/${top.id}`, { roles: ['staff'] });
    check('with another one in place, the role can be taken away', role.status === 200 && rowOf(top).roles_json === '["staff"]', role.body);
    const own = await raw(second.id, 'PATCH', `/api/admin/users/${second.id}`, { clearance: 'internal' });
    check('…and that one is now the last, and stays', last(own) && rowOf(second).clearance === 'secret', own.body);
    const same = await raw(second.id, 'PATCH', `/api/admin/users/${second.id}`, { clearance: 'secret' });
    check('saving the last one unchanged is not refused', same.status === 200, same.body);
    // Put the demonstration's own administrator back for the checks that follow.
    const back = await raw(second.id, 'PATCH', '/api/admin/users/u_aisha', { clearance: 'secret' });
    check('a platform admin cleared to Secret can grant Secret again', back.status === 200 && rowOf({ id: 'u_aisha' }).clearance === 'secret', back.body);
  }
}

// ---- a person who left: nothing goes on in their name, and nothing waits for them ----------------------
{
  const E = await import('../server/routines/engine.ts');
  const { approverIds } = await import('../server/routines/approval.ts');
  const { disablePerson } = await import('../server/admin/access.ts');
  const { listening, startPoller } = await import('../server/resident/telegram.ts');
  const { submit } = await import('../server/resident/router.ts');
  const deskOwner = Rt.deskMap().licensing?.owner;
  check('the demonstration\'s licensing desk has an owner to hand work to', !!deskOwner && deskOwner !== 'u_nobody', deskOwner);
  const flow = (owner: string, name: string, steps: any[], trigger: any = { type: 'manual' }, status = 'live') =>
    Rt.insertRoutine({ id: uid('rt_'), name: { en: name, ar: name }, desk_id: 'licensing', owner, status, trigger, check: [], steps, faces: [], source: 'user', published_by: owner, published_at: now() } as any);
  const signoff = (approvers: string[]) => [{ type: 'approval', approvers }];
  const tellOthers = [{ type: 'notify', to: 'role:director', title: { en: 'Update' }, content: 'Done.' }]; // needs the right to publish
  const notes = (u: string, like: string) => count('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND title LIKE ?', u, like);

  // Before: a person with the right to publish, a waiting run of theirs, and a sign-off of someone else's that waits for them.
  const p = person('Hamdan Example');
  const own = flow(p.id, 'Permit reminder', signoff(['owner']));
  const timed = flow(p.id, 'Nightly digest', [], { type: 'schedule', cron: '0 3 * * *' });
  const theirs = (await (await E.startRun(own, { trigger: { type: 'manual' }, mode: 'live' })).done) as any;
  check('their own run waits for their sign-off', theirs.status === 'waiting', theirs.status);
  const other = flow(deskOwner!, 'Fee check', signoff([p.id]));
  const asked = (await (await E.startRun(other, { trigger: { type: 'manual' }, mode: 'live' })).done) as any;
  check('another workflow waits for their sign-off', asked.status === 'waiting', asked.status);
  const told = notes(deskOwner!, 'Workflow paused:%');

  removePerson(p, admin);
  const stopped = Rt.getRun(theirs.id)!;
  check('removing them stops their waiting run, saying why', stopped.status === 'stopped' && /no longer has access/.test(stopped.error?.en || '') && /لم يعد لدى/.test(stopped.error?.ar || ''), { status: stopped.status, error: stopped.error });
  const passed = Rt.getRun(asked.id)!;
  const st = (passed.steps[0] as any)?.data;
  check('…passes the sign-off that waited for them to the workflow\'s owner, who is told', passed.status === 'waiting' && (st?.escalated?.to || []).includes(deskOwner) && notes(deskOwner!, '%Fee check%') > 0, st?.escalated);
  const moved = all<any>("SELECT summary, data_json FROM ledger WHERE action = 'routine.signoff_escalated' AND subject = ?", other.id).filter((l) => JSON.parse(l.data_json || '{}').runId === asked.id);
  check('…which the record says', moved.length === 1 && /who left; passed to/.test(moved[0].summary), moved.map((l) => l.summary));
  check('…pauses their workflows and tells the desk\'s owner', Rt.getRoutine(own.id)?.status === 'paused' && Rt.getRoutine(timed.id)?.status === 'paused' && notes(deskOwner!, 'Workflow paused:%') === told + 2);
  const line = all<any>("SELECT summary FROM ledger WHERE action = 'identity.user.removed' AND subject = ?", p.id)[0]?.summary || '';
  check('…in one line of the record', /2 live workflows paused/.test(line) && /1 waiting run stopped/.test(line) && /1 sign-off passed on/.test(line), line);
  const answer = await E.decide(asked.id, getUserById(deskOwner!)!, 'approve').catch((e: Error) => e);
  check('the person it was passed to can answer it', !(answer instanceof Error) && (answer as any).status === 'done', answer instanceof Error ? answer.message : (answer as any).status);

  // A path that forgot to pause: a run started anyway does not act in their name.
  const slot = await E.runSchedule(Rt.getRoutine(timed.id)!);
  check('a scheduled slot of theirs is skipped, saying why', slot.length === 1 && slot[0].status === 'skipped' && /no longer has access/.test(slot[0].error?.en || ''), slot.map((r: any) => [r.status, r.error?.en]));
  const again = (await (await E.startRun(Rt.getRoutine(own.id)!, { trigger: { type: 'webhook' }, mode: 'live' })).done) as any;
  check('…and so is a web call', again.status === 'skipped', again.status);
  check('nobody who left is asked to sign off', approverIds([p.id], { owner: deskOwner!, desk_id: 'licensing' }, null).length === 0);
  check('…and "the owner" of a workflow whose owner left is the desk\'s owner', approverIds(['owner'], { owner: p.id, desk_id: 'licensing' }, null).join() === deskOwner);

  // Switched off is the same; losing the right to publish stops runs too.
  const q = person('Shamsa Example');
  const qFlow = flow(q.id, 'Daily list', []);
  disablePerson(q, admin);
  const off = (await (await E.startRun(qFlow, { trigger: { type: 'manual' }, mode: 'live' })).done) as any;
  check('a switched-off owner\'s run is skipped', off.status === 'skipped' && Rt.getRoutine(qFlow.id)?.status === 'paused', off.status);
  const r2 = person('Obaid Example');
  const rFlow = flow(r2.id, 'Weekly list', tellOthers);
  run("UPDATE users SET roles_json = '[\"staff\"]' WHERE id = ?", r2.id);
  const lowered = (await (await E.startRun(rFlow, { trigger: { type: 'manual' }, mode: 'live' })).done) as any;
  check('an owner who no longer holds the right to publish: their run is skipped, saying why', lowered.status === 'skipped' && /right to publish/.test(lowered.error?.en || ''), lowered.error);
  // A task of their own, set up from a chat (ask Sullam, tell me), needs no right to publish and keeps running.
  const own2 = flow(r2.id, 'My morning brief', [{ type: 'run_agent', prompt: 'Brief me.', output: 'result' }, { type: 'notify', to: 'owner', title: { en: 'Brief' }, content: 'result' }]);
  const gate = E.ownerGone(Rt.getRoutine(own2.id)!);
  check('…but a task of their own from a chat is not held back', gate === null, gate);

  // Taking away the right to publish, from Admin → People, pauses what they published.
  const s3 = person('Mahra Example');
  const sFlow = flow(s3.id, 'Monthly list', tellOthers);
  const keep = flow(s3.id, 'Kept draft', [], { type: 'manual' }, 'draft');
  const toldBefore = notes(deskOwner!, 'Workflow paused:%');
  const demote = await raw('u_aisha', 'PATCH', `/api/admin/users/${s3.id}`, { roles: ['officer'] });
  const said = all<any>("SELECT summary FROM ledger WHERE action = 'identity.user.updated' AND subject = ?", s3.id)[0]?.summary || '';
  check('losing the right to publish pauses their live workflows, says so and tells the desk\'s owner', demote.status === 200 && Rt.getRoutine(sFlow.id)?.status === 'paused' && Rt.getRoutine(keep.id)?.status === 'draft' && /live workflow was paused \(“Monthly list”\)/.test(said) && notes(deskOwner!, 'Workflow paused:%') === toldBefore + 1, { status: demote.status, said });
  const r4 = person('Saeed Example');
  const kept = flow(r4.id, 'Still live', tellOthers);
  const same = await raw('u_aisha', 'PATCH', `/api/admin/users/${r4.id}`, { roles: ['desk_owner', 'officer'] });
  check('…and keeping it leaves them live', same.status === 200 && Rt.getRoutine(kept.id)?.status === 'live', same.status);
  const s5 = person('Latifa Example');
  const task = flow(s5.id, 'My daily list', [{ type: 'run_agent', prompt: 'List what is due.', output: 'result' }, { type: 'notify', to: 'owner', title: { en: 'Due' }, content: 'result' }]);
  const desk = flow(s5.id, 'Desk follow-up', tellOthers);
  await raw('u_aisha', 'PATCH', `/api/admin/users/${s5.id}`, { roles: ['officer'] });
  check('…and a task of their own from a chat keeps running', Rt.getRoutine(task.id)?.status === 'live' && Rt.getRoutine(desk.id)?.status === 'paused');

  // Their phone link and Sullam's own work for them.
  setSetting(`resident.telegram.${p.id}`, { token: seal('123:made-up'), bot: { id: 1, username: 'example_bot' }, chatId: 555, connectedAt: now() });
  startPoller(p.id);
  check('their Telegram bot is not listened to, even with a link a path forgot to clear', !listening(p.id));
  setSetting(`resident.telegram.${p.id}`, null);
  const ticket = submit({ userId: p.id, source: 'goal' as any, why: 'Weekdays at 07:30', title: 'Summary', brief: 'Summarise what is new.' });
  check('nothing of Sullam\'s own work starts for them', 'skipped' in ticket, ticket);
}

// The page still works for everyone else.
{
  await login('u_noura');
  const me = await raw('u_noura', 'GET', '/api/me');
  check('someone else is still signed in', me.status === 200 && me.body?.user?.id === 'u_noura', me.status);
}

// ---- nobody raises their own access, and the others hear of every change ----------------------------------
{
  const sessionFor = (id: string) => {
    const sid = uid('s_');
    run('INSERT INTO sessions (id, user_id, created_at, expires_at, via) VALUES (?,?,?,?,?)', sessionKey(sid), id, now(), new Date(Date.now() + 3600_000).toISOString(), 'password');
    return `sullam_session=${sid}`;
  };
  const as = async (id: string, method: string, path: string, body?: any) => {
    const r = await k.app.fetch(new Request('http://x' + path, { method, headers: { cookie: sessionFor(id), 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }));
    return { status: r.status, body: (await r.json().catch(() => null)) as any };
  };
  const made: string[] = [];
  const person = (name: string, roles: string[], clearance: string) => {
    const u = upsertUser({ name, email: `${uid('p')}@example.org`, roles, groups: [], clearance: clearance as any, source: 'local' });
    made.push(u.id);
    return u;
  };
  const rolesOf = (id: string) => getUserById(id)!.roles.slice().sort();
  const told = (id: string, like: string) => all<any>('SELECT title FROM notifications WHERE user_id = ? AND title LIKE ?', id, like).length;

  const sec = person('Shamma Example', ['security_admin'], 'confidential');
  const self = await as(sec.id, 'PATCH', `/api/admin/users/${sec.id}`, { roles: ['security_admin', 'director', 'desk_owner'] });
  check('a security administrator cannot give themselves approval roles: 403, in English and Arabic', self.status === 403 && !!self.body?.error_ar && JSON.stringify(rolesOf(sec.id)) === '["security_admin"]', { self, roles: rolesOf(sec.id) });
  const swap = await as(sec.id, 'PATCH', `/api/admin/users/${sec.id}`, { roles: ['director'] });
  check('…nor swap their role for one', swap.status === 403 && JSON.stringify(rolesOf(sec.id)) === '["security_admin"]', swap.status);

  const top = person('Yousef Example', ['admin', 'auditor'], 'secret');
  const more = await as(top.id, 'PATCH', `/api/admin/users/${top.id}`, { roles: ['admin', 'auditor', 'director'] });
  check('a platform admin cannot add a role to themselves either', more.status === 403 && !rolesOf(top.id).includes('director'), more.status);
  const less = await as(top.id, 'PATCH', `/api/admin/users/${top.id}`, { roles: ['admin'] });
  const lower = await as(top.id, 'PATCH', `/api/admin/users/${top.id}`, { clearance: 'confidential' });
  check('…and can still lower their own roles and clearance', less.status === 200 && JSON.stringify(rolesOf(top.id)) === '["admin"]' && lower.status === 200 && getUserById(top.id)!.clearance === 'confidential', { less: less.status, lower: lower.status });

  const officer = person('Rawda Example', ['officer'], 'internal');
  const before = told('u_aisha', `%changed Rawda Example's access%`);
  const grant = await as(sec.id, 'PATCH', `/api/admin/users/${officer.id}`, { roles: ['officer', 'section_head'] });
  check('granting a role to someone else still works', grant.status === 200 && rolesOf(officer.id).includes('section_head'), grant.status);
  check('…and every other administrator and security administrator hears of it, not the one who did it', told('u_aisha', `%changed Rawda Example's access%`) === before + 1 && told(top.id, `%changed Rawda Example's access%`) === 1 && told(sec.id, `%changed Rawda Example's access%`) === 0, { aisha: told('u_aisha', '%Rawda%'), top: told(top.id, '%Rawda%'), sec: told(sec.id, '%Rawda%') });
  // A name nobody here has: a second person of one name asks first (identity-check).
  const add = await as(sec.id, 'POST', '/api/admin/users', { name: 'Wadha Example', email: `${uid('m')}@example.org`, roles: ['director'], clearance: 'internal', password: 'copper kettle river lantern 2026' });
  if (add.body?.user?.id) made.push(add.body.user.id);
  check('a person added is told to the others too', add.status === 200 && told('u_aisha', '%added Wadha Example%') === 1 && told(sec.id, '%added Wadha Example%') === 0, { add: add.status, aisha: told('u_aisha', '%Wadha%') });

  for (const id of made) {
    run("UPDATE users SET source = 'removed', roles_json = '[]' WHERE id = ?", id);
    run('DELETE FROM sessions WHERE user_id = ?', id);
  }
}

// ---- live streams: entries reach only the people they are about, and one person holds at most 20 -----------
{
  const { record } = await import('../server/ledger.ts');
  const signIn = async (id: string) => {
    const r = await k.app.fetch(new Request('http://x/api/auth/demo', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ userId: id }) }));
    return (r.headers.get('set-cookie') || '').split(';')[0];
  };
  const listen = async (cookie: string) => {
    const ctl = new AbortController();
    const res = await k.app.fetch(new Request('http://x/api/events', { headers: { cookie }, signal: ctl.signal }));
    const reader = res.body!.getReader();
    let said = '';
    let over = false;
    let reading: Promise<ReadableStreamReadResult<Uint8Array>> | null = null;
    const read = async (until: (s: string) => boolean, ms: number) => {
      for (const end = Date.now() + ms; !until(said) && !over && Date.now() < end; ) {
        reading ||= reader.read();
        const r = await Promise.race([reading, new Promise<null>((ok) => setTimeout(() => ok(null), 50))]);
        if (!r) continue;
        reading = null;
        if (r.done) over = true;
        else said += new TextDecoder().decode(r.value);
      }
    };
    await read((s) => /event: ready/.test(s), 3000);
    return {
      hears: async (word: string) => (await read((s) => s.includes(word), 1000), said.includes(word)),
      closes: async () => (await read(() => false, 600), over),
      stop: () => (ctl.abort(), reader.cancel().catch(() => {})),
    };
  };

  const noura = await listen(await signIn('u_noura'));
  record({ actor: 'u_khalid', actorType: 'user', action: 'check.someone_else', summary: 'Someone else did something.' });
  check('someone who does not read the whole record hears nothing of a new entry about someone else', !(await noura.hears('check.someone_else')));
  record({ actor: 'u_noura', actorType: 'user', action: 'check.her_own', summary: 'She did something.' });
  check('…and hears that one about them was added', await noura.hears('check.her_own'));
  noura.stop();

  const cookie = await signIn('u_noura');
  const open: Awaited<ReturnType<typeof listen>>[] = [];
  for (let i = 0; i < 21; i++) open.push(await listen(cookie));
  const oldest = await open[0].closes();
  const next = await open[1].closes();
  const newest = await open[20].closes();
  check('a 21st live stream for one person closes their oldest, and the rest stay open', oldest && !next && !newest, { oldest, next, newest });
  for (const l of open) l.stop();
}

// ---- sessions are kept by a hash of the cookie, as tokens are ------------------------------------------------
{
  const signIn = async (id: string) => {
    const r = await k.app.fetch(new Request('http://x/api/auth/demo', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ userId: id }) }));
    return (r.headers.get('set-cookie') || '').split(';')[0].split('=')[1] || '';
  };
  const meWith = async (value: string) => {
    const r = await k.app.fetch(new Request('http://x/api/me', { headers: { cookie: `sullam_session=${value}` } }));
    return ((await r.json().catch(() => null)) as any)?.user?.id ?? null;
  };
  const value = await signIn('u_sara');
  const rows = all<{ id: string }>('SELECT id FROM sessions WHERE user_id = ?', 'u_sara').map((r) => r.id);
  check('a new session is kept by the hash of its cookie, and the cookie itself is nowhere in the database', !!value && rows.includes(sessionKey(value)) && !rows.includes(value) && !get('SELECT 1 FROM sessions WHERE id = ?', value), { rows: rows.length });
  check('…the cookie works', (await meWith(value)) === 'u_sara');
  check('…and what the database holds does not work as a cookie', (await meWith(sessionKey(value))) === null);

  // A session from before the change: the migration hashes it where it stands, so its cookie goes on working.
  const before = uid('s_');
  run('INSERT INTO sessions (id, user_id, created_at, expires_at, via) VALUES (?,?,?,?,?)', before, 'u_sara', now(), new Date(Date.now() + 3600_000).toISOString(), 'password');
  const ran = !!get("SELECT 1 FROM _migrations WHERE id = '319_sessions_hashed'");
  run('UPDATE sessions SET id = sullam_session_key(id) WHERE id = ?', before);
  check('sessions made before the change are hashed where they stand, and their cookies keep working', ran && !get('SELECT 1 FROM sessions WHERE id = ?', before) && (await meWith(before)) === 'u_sara');

  const out = await k.app.fetch(new Request('http://x/api/auth/logout', { method: 'POST', headers: { cookie: `sullam_session=${value}`, 'content-type': 'application/json', origin: 'http://x' }, body: '{}' }));
  check('signing out removes the session it was made on', out.status === 200 && !get('SELECT 1 FROM sessions WHERE id = ?', sessionKey(value)) && (await meWith(value)) === null, { status: out.status });
  run('DELETE FROM sessions WHERE id = ?', sessionKey(before));
}

// ---- tokens with an end, and temporary ones left behind (#202) -----------------------------------------------
{
  const { tokenAuth } = await import('../server/integrations/store.ts');
  const { pruneSessions } = await import('../server/auth.ts');
  const whoBy = async (token: string) => {
    const r = await k.app.fetch(new Request('http://x/api/me', { headers: { authorization: `Bearer ${token}` } }));
    return ((await r.json().catch(() => null)) as any)?.user?.id ?? null;
  };
  const short = newApiToken('u_sara', 'Temporary: a check (job)', ['api', 'mcp'], { expiresInMs: 400 });
  check('a token with an end works until then, on the REST API and MCP', (await whoBy(short.token)) === 'u_sara' && !!tokenAuth(`Bearer ${short.token}`, 'mcp'));
  await new Promise((ok) => setTimeout(ok, 500));
  check('…and after its end lets nothing in', (await whoBy(short.token)) === null && !tokenAuth(`Bearer ${short.token}`, 'mcp'));

  const running = newApiToken('u_sara', 'Temporary: work running now', ['mcp']);
  const program = newApiToken('u_sara', 'A program', ['mcp']);
  const left = uid('tok_');
  run('INSERT INTO api_tokens (id, name, token_hash, user_id, scopes_json, created_at) VALUES (?,?,?,?,?,?)', left, 'Temporary: work from before a stop', uid('h'), 'u_sara', '["mcp"]', '2026-01-01T00:00:00.000Z');
  pruneSessions();
  const has = (id: string) => !!get('SELECT 1 FROM api_tokens WHERE id = ?', id);
  check('the clean-up removes tokens past their end and temporary ones made before this start, and keeps the rest', !has(short.id) && !has(left) && has(running.id) && has(program.id), { short: has(short.id), left: has(left), running: has(running.id), program: has(program.id) });
  run('DELETE FROM api_tokens WHERE id IN (?, ?)', running.id, program.id);
}

// ---- a sign-in that arrived over https gets a Secure cookie (#199) ---------------------------------------------
{
  const cookieOf = async (url: string, headers: Record<string, string> = {}) => {
    const r = await k.app.fetch(new Request(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify({ userId: 'u_sara' }) }));
    return r.headers.get('set-cookie') || '';
  };
  const direct = await cookieOf('https://sullam.example.test/api/auth/demo');
  const proxied = await cookieOf('http://127.0.0.1/api/auth/demo', { 'x-forwarded-proto': 'https' });
  const plain = await cookieOf('http://127.0.0.1/api/auth/demo');
  check('a sign-in over https, straight or through a proxy that says so, gets a Secure cookie; one over plain http does not', /;\s*Secure/i.test(direct) && /;\s*Secure/i.test(proxied) && /sullam_session=/.test(plain) && !/;\s*Secure/i.test(plain), { direct, proxied, plain });
}

// ---- a person sees and ends the tokens that act as them (#202) -------------------------------------------------
{
  const { tokenAuth } = await import('../server/integrations/store.ts');
  const fresh = async (id: string) => {
    const r = await k.app.fetch(new Request('http://x/api/auth/demo', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ userId: id }) }));
    return (r.headers.get('set-cookie') || '').split(';')[0];
  };
  const call = async (cookie: string, method: string, p: string, body?: any, headers: Record<string, string> = {}) => {
    const r = await k.app.fetch(new Request('http://x' + p, { method, headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) }));
    return { status: r.status, body: (await r.json().catch(() => null)) as any };
  };
  const aisha = await fresh('u_aisha');
  const sara = await fresh('u_sara');
  const toldSara = () => count("SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND href = '#/settings/general'", 'u_sara');
  const before = toldSara();
  const made = await call(aisha, 'POST', '/api/integrations/tokens', { name: 'Spreadsheet at the front desk', userId: 'u_sara', scopes: ['mcp'] });
  check('an administrator making a token that acts as someone else tells that person', made.status === 200 && toldSara() === before + 1, made);

  const someoneElse = newApiToken('u_aisha', 'An editor', ['mcp']);
  const program = newApiToken('u_sara', 'A program with REST access', ['api']);
  const list = await call(sara, 'GET', '/api/me/tokens');
  const ids: string[] = (list.body?.tokens || []).map((x: any) => x.id);
  check("a person sees the tokens that act as them, and nobody else's", list.status === 200 && ids.includes(made.body?.id) && ids.includes(program.id) && !ids.includes(someoneElse.id), list.body);
  const theirs = await call(sara, 'DELETE', `/api/me/tokens/${someoneElse.id}`);
  check("…cannot end someone else's", theirs.status === 404 && !!get('SELECT 1 FROM api_tokens WHERE id = ?', someoneElse.id), theirs);
  const byToken = await call('', 'GET', '/api/me/tokens', undefined, { authorization: `Bearer ${program.token}` });
  const endByToken = await call('', 'DELETE', `/api/me/tokens/${made.body?.id}`, undefined, { authorization: `Bearer ${program.token}` });
  check('…and a program with a token can neither read the list nor end one', byToken.status === 403 && endByToken.status === 403 && !!get('SELECT 1 FROM api_tokens WHERE id = ?', made.body?.id), { byToken, endByToken });
  const ended = await call(sara, 'DELETE', `/api/me/tokens/${made.body?.id}`);
  check(
    'ending their own token: it then lets nothing in, and the record says so',
    ended.status === 200 && !get('SELECT 1 FROM api_tokens WHERE id = ?', made.body?.id) && !tokenAuth(`Bearer ${made.body?.token}`, 'mcp') && count("SELECT COUNT(*) AS n FROM ledger WHERE action = 'integrations.token.revoked' AND subject = ?", made.body?.id) === 1,
    ended,
  );
  run('DELETE FROM api_tokens WHERE id IN (?, ?)', someoneElse.id, program.id);
}

k.done('people-check');
