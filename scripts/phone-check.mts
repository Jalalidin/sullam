// Phone access, end to end, on a server started the way the desktop app starts it: the two doors
// (this computer and the owner's phone through Tailscale), pairing by a code from the Mac, the device
// credential and its one-day sessions, revoking, and the rule that a phone can use Sullam but only the
// Mac can widen what it may do or who may get in.
// Usage: node --import tsx scripts/phone-check.mts
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const PORT = '47411';
const LAUNCH = 'test-launch-' + crypto.randomBytes(8).toString('hex');
const HOST = 'mac.tail-test.ts.net';
process.env.SULLAM_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'sullam-phone-data-'));
process.env.SULLAM_PACK_DIR = 'packs/starter';
process.env.SULLAM_DEMO_FAST ??= '1';
process.env.SULLAM_DESKTOP = '1';
process.env.SULLAM_HOST = '127.0.0.1';
process.env.PORT = PORT;
process.env.SULLAM_PUBLIC_URL = `http://127.0.0.1:${PORT}`;
process.env.SULLAM_LAUNCH_TOKEN = LAUNCH;
process.env.SULLAM_PHONE_HOST = HOST;

const { boot } = await import('../server/boot.ts');
const app = await boot({ quiet: true });
const { all, get, run } = await import('../server/db.ts');
const { newApiToken } = await import('../server/auth.ts');
const { pairingCodeForTest } = await import('../server/phone/index.ts');

let failures = 0;
function check(label: string, ok: boolean, extra?: any) {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${!ok && extra !== undefined ? '  ' + JSON.stringify(extra).slice(0, 700) : ''}`);
}

type Jar = Record<string, string>;
type Reply = { status: number; body: any; text: string; headers: Headers; cookies: string[] };
async function send(headers: Record<string, string>, jar: Jar | null, method: string, p: string, body?: any): Promise<Reply> {
  const cookie = jar ? Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ') : '';
  const res = await app.fetch(
    new Request('http://x' + p, {
      method,
      headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...(cookie ? { cookie } : {}), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );
  const cookies = res.headers.getSetCookie();
  // Keep what the server set, as a browser would (a cleared cookie comes back with Max-Age=0).
  if (jar)
    for (const line of cookies) {
      const [pair] = line.split(';');
      const [k, ...v] = pair.split('=');
      if (/max-age=0/i.test(line) || v.join('=') === '') delete jar[k.trim()];
      else jar[k.trim()] = v.join('=');
    }
  const sse = (res.headers.get('content-type') || '').includes('text/event-stream');
  if (sse) void res.body?.cancel();
  const text = sse ? '' : await res.text();
  let parsed: any = null;
  try {
    parsed = JSON.parse(text);
  } catch {
    /* not JSON */
  }
  return { status: res.status, body: parsed, text, headers: res.headers, cookies };
}
/** The Sullam window on this computer. */
const mac = (jar: Jar | null, method: string, p: string, body?: any, extra: Record<string, string> = {}) => send({ host: `127.0.0.1:${PORT}`, 'x-sullam-launch': LAUNCH, ...extra }, jar, method, p, body);
/** The phone, as `tailscale serve` passes it on. */
const phone = (jar: Jar | null, method: string, p: string, body?: any, extra: Record<string, string> = {}) =>
  send({ host: HOST, 'x-forwarded-proto': 'https', 'tailscale-user-login': 'owner@example.com', ...(method === 'GET' ? {} : { origin: `https://${HOST}` }), ...extra }, jar, method, p, body);
const flags = (line?: string) => (line || '').split(';').slice(1).map((s) => s.trim().toLowerCase()).sort();

// ---- first run on the Mac -------------------------------------------------------------------------
const macJar: Jar = {};
const setup = await mac(macJar, 'POST', '/api/setup', { kind: 'personal', name: 'Owner' });
check('the owner sets Sullam up on the Mac', setup.status === 200 && !!setup.body?.user?.id, setup);
const OWNER = setup.body.user.id;

// ---- the door -------------------------------------------------------------------------------------
{
  const other = await send({ host: 'evil.example' }, null, 'GET', '/api/health');
  check('another host is refused', other.status === 403, other.text);
  const plain = await send({ host: HOST }, null, 'GET', '/');
  check('the phone host without https in front is refused', plain.status === 403, plain.text);
  const funnel = await phone(null, 'GET', '/', undefined, { 'tailscale-funnel-request': '?1' });
  check('a request that came through Funnel (the public internet) is refused', funnel.status === 403, funnel.text);
  const shell = await phone(null, 'GET', '/');
  check('the phone door serves the app shell, with strict transport security', shell.status !== 403 && (shell.headers.get('strict-transport-security') || '').includes('max-age='), { status: shell.status });
  const macShell = await mac(null, 'GET', '/');
  check('the Mac door (plain http on this computer) sends no strict transport security', !macShell.headers.get('strict-transport-security'));
  const mcp = await phone(null, 'POST', '/mcp', {}, { authorization: 'Bearer anything' });
  const back = await phone(null, 'GET', '/auth/callback?code=x');
  const card = await phone(null, 'GET', '/.well-known/agent-card.json');
  check('MCP, A2A discovery and the sign-in return page are not on the phone door', mcp.status === 404 && back.status === 404 && card.status === 404, [mcp.status, back.status, card.status]);
  const me = await phone(null, 'GET', '/api/me');
  check('an unpaired phone learns the product name and nothing else', me.status === 200 && me.body?.user === null && me.body?.door === 'phone' && !('tenant' in me.body) && !('examples' in me.body) && !('signIn' in me.body) && !('roles' in me.body), me.body);
  const launch = await phone(null, 'GET', `/?launch=${LAUNCH}`);
  check('the launch token does nothing on the phone door', !launch.cookies.some((c) => c.startsWith('sullam_launch')) && launch.status !== 302, launch.cookies);
  const data = await phone(null, 'GET', '/api/threads', undefined, { 'x-sullam-launch': LAUNCH, cookie: `sullam_launch=${LAUNCH}` });
  check('an unpaired phone gets no data, even holding the launch token', data.status === 401 && data.body?.pair === true, data);
  const personas = await phone(null, 'GET', '/api/auth/personas');
  const demo = await phone(null, 'POST', '/api/auth/demo', { userId: OWNER });
  check('the passwordless owner sign-in is not reachable from an unpaired phone', personas.status === 401 && demo.status === 401 && !demo.cookies.length, [personas.status, demo.status]);
}

// ---- pairing --------------------------------------------------------------------------------------
const phoneJar: Jar = {};
let deviceId = '';
let secret = '';
{
  const fromPhone = await phone(null, 'POST', '/api/phone/pair-code');
  check('a pairing code cannot be made from the phone door', fromPhone.status === 401, fromPhone);

  const made = await mac(macJar, 'POST', '/api/phone/pair-code');
  check('the Mac makes a six-digit code that lasts ten minutes', made.status === 200 && /^\d{6}$/.test(made.body?.code) && Date.parse(made.body.until) - Date.now() > 9 * 60_000, made);
  const wrong = made.body.code === '000000' ? '111111' : '000000';
  const tries: number[] = [];
  for (let i = 0; i < 5; i++) tries.push((await phone({}, 'POST', '/api/phone/pair', { code: wrong })).status);
  check('five wrong codes are each refused', tries.every((s) => s === 403), tries);
  check('…and the fifth cancels the code on the Mac', pairingCodeForTest() === null);
  const sixth = await phone({}, 'POST', '/api/phone/pair', { code: made.body.code });
  check('…after which even the right code waits', sixth.status === 429 && sixth.body?.retryInS > 0, sixth);

  const second = await mac(macJar, 'POST', '/api/phone/pair-code');
  const realNow = Date.now;
  Date.now = () => realNow() + 11 * 60_000;
  const late = await phone({}, 'POST', '/api/phone/pair', { code: second.body.code });
  Date.now = realNow;
  check('a code is refused after its ten minutes', late.status === 403 && late.body?.pair === true, late);

  const third = await mac(macJar, 'POST', '/api/phone/pair-code');
  const noOrigin = await send({ host: HOST, 'x-forwarded-proto': 'https', origin: 'https://evil.example' }, {}, 'POST', '/api/phone/pair', { code: third.body.code });
  check('a pairing sent from another site is refused before the code is looked at', noOrigin.status === 403 && pairingCodeForTest() === third.body.code, noOrigin);

  const paired = await phone(phoneJar, 'POST', '/api/phone/pair', { code: third.body.code, name: 'Test iPhone', kind: 'homescreen' });
  check('the right code pairs the phone as the person who made it', paired.status === 200 && paired.body?.user?.id === OWNER && paired.body?.device?.kind === 'homescreen', paired);
  deviceId = paired.body?.device?.id || '';
  const deviceCookie = paired.cookies.find((c) => c.startsWith('sullam_device='));
  const sessionCookie = paired.cookies.find((c) => c.startsWith('sullam_session='));
  check('the device credential is HttpOnly, Secure, Strict, for a year, and only sent to /api/phone', JSON.stringify(flags(deviceCookie)) === JSON.stringify(['httponly', 'max-age=31536000', 'path=/api/phone', 'samesite=strict', 'secure']), flags(deviceCookie));
  check('the phone session is HttpOnly, Secure, Strict and lasts one day', JSON.stringify(flags(sessionCookie)) === JSON.stringify(['httponly', 'max-age=86400', 'path=/', 'samesite=strict', 'secure']), flags(sessionCookie));
  secret = (phoneJar.sullam_device || '').split('.').slice(1).join('.');
  const row = get<any>('SELECT * FROM phone_devices WHERE id = ?', deviceId);
  check('the Mac keeps only a hash of the credential', !!secret && row?.secret_hash === crypto.createHash('sha256').update(secret).digest('hex') && !JSON.stringify(row).includes(secret));
  const ledger = all<any>("SELECT * FROM ledger WHERE action LIKE 'phone.%'");
  check('pairing is in the ledger, without the code or the credential', ledger.some((l) => l.action === 'phone.paired' && l.subject === deviceId) && !JSON.stringify(ledger).includes(secret) && !JSON.stringify(ledger).includes(third.body.code), ledger.map((l) => l.action));
  const again = await phone({}, 'POST', '/api/phone/pair', { code: third.body.code });
  check('a code works once', again.status === 403, again);
}

// ---- sessions -------------------------------------------------------------------------------------
{
  const me = await phone(phoneJar, 'GET', '/api/me');
  check('the paired phone is signed in as the owner, and knows it is a phone', me.body?.user?.id === OWNER && me.body?.door === 'phone', me.body?.user);
  const events = await phone(phoneJar, 'GET', '/api/events');
  check('the paired phone can open the live event stream', events.status === 200 && (events.headers.get('content-type') || '').includes('text/event-stream'), events.status);

  const macOnPhone = await phone({ sullam_session: macJar.sullam_session }, 'GET', '/api/me');
  check("the Mac's own session is useless on the phone door", macOnPhone.body?.user === null, macOnPhone.body);
  const phoneOnMac = await mac({ sullam_session: phoneJar.sullam_session }, 'GET', '/api/me');
  check("a phone's session is useless on the Mac door", phoneOnMac.status === 200 && phoneOnMac.body?.user === null, phoneOnMac.body);

  const token = newApiToken(OWNER, 'test', ['api']).token;
  const bearer = await phone(null, 'GET', '/api/threads', undefined, { authorization: `Bearer ${token}` });
  check('an API token is not accepted on the phone door', bearer.status === 401, bearer);

  const before = phoneJar.sullam_session;
  const renewed = await phone(phoneJar, 'POST', '/api/phone/session');
  check('the phone renews its session from the device credential', renewed.status === 200 && renewed.body?.user?.id === OWNER && !!phoneJar.sullam_session && phoneJar.sullam_session !== before, renewed);

  const evil = await send({ host: HOST, 'x-forwarded-proto': 'https', origin: 'https://evil.example' }, phoneJar, 'POST', '/api/phone/session');
  check('a change sent from another site is refused', evil.status === 403, evil);

  const otherAccount = await phone({ sullam_device: phoneJar.sullam_device }, 'POST', '/api/phone/session', undefined, { 'tailscale-user-login': 'someone-else@example.com' });
  check('the credential does not work from another Tailscale account', otherAccount.status === 401 && otherAccount.body?.pair === true, otherAccount);

  const forged = await phone({ sullam_device: `${deviceId}.${'A'.repeat(43)}` }, 'POST', '/api/phone/session');
  check('a made-up credential is refused', forged.status === 401, forged);

  // Wrong credentials and wrong codes are counted apart, per device and per client: neither holds up pairing,
  // nor a phone that holds the right credential.
  for (let i = 0; i < 8; i++) await phone({ sullam_device: `ph_fake${i % 2}.${'B'.repeat(43)}` }, 'POST', '/api/phone/session');
  for (let i = 0; i < 6; i++) await phone({ sullam_device: `${deviceId}.${'C'.repeat(43)}` }, 'POST', '/api/phone/session');
  const junked = await phone({ sullam_device: `${deviceId}.${'C'.repeat(43)}` }, 'POST', '/api/phone/session');
  check('wrong credentials naming one device wait after five', junked.status === 429 && junked.body?.retryInS > 0, junked.status);
  const noted = all<any>("SELECT summary FROM ledger WHERE action = 'phone.refused' AND subject = ? AND summary LIKE '%tried five times%'", deviceId);
  check('…and the record says so, once', noted.length === 1, noted);
  const still = await phone(phoneJar, 'POST', '/api/phone/session');
  check('…while the phone holding the right credential still renews its session', still.status === 200 && still.body?.user?.id === OWNER, still);
  const code2 = await mac(macJar, 'POST', '/api/phone/pair-code');
  const second = await phone({}, 'POST', '/api/phone/pair', { code: code2.body.code, name: 'Second phone' });
  check('…and a second phone still pairs after them', second.status === 200 && !!second.body?.device?.id, second);
  const code3 = await mac(macJar, 'POST', '/api/phone/pair-code');
  const wrongCode = code3.body.code === '000000' ? '111111' : '000000';
  const codes: number[] = [];
  for (let i = 0; i < 10; i++) codes.push((await phone({}, 'POST', '/api/phone/pair', { code: wrongCode })).status);
  const afterCodes = await phone(phoneJar, 'POST', '/api/phone/session');
  check('ten wrong pairing codes from one client wait after five, and the paired phone still renews its session', codes.slice(0, 5).every((x) => x === 403) && codes.slice(5).every((x) => x === 429) && afterCodes.status === 200, { codes, renew: afterCodes.status });
  await mac(macJar, 'DELETE', `/api/phone/devices/${second.body?.device?.id}`);
}

// ---- only the Mac can widen access ------------------------------------------------------------------
{
  const macOnly: [string, string, any?][] = [
    ['GET', '/api/auth/personas'],
    ['POST', '/api/auth/demo', { userId: OWNER }],
    ['POST', '/api/auth/login', { email: 'a@b.c', password: 'x' }],
    ['POST', '/api/setup', { kind: 'personal', name: 'Other' }],
    ['POST', '/api/setup/sample'],
    ['POST', '/api/me/password', { next: 'a-long-new-password' }],
    ['POST', '/api/workspace', { kind: 'team' }],
    ['POST', '/api/admin/users', { name: 'New person', email: 'new@example.com' }],
    ['PUT', '/api/admin/branding', { accent: '#1f4e79' }],
    ['POST', '/api/admin/reset'],
    ['POST', '/api/folders', { path: '/tmp' }],
    ['POST', '/api/folders/peek', { path: '/' }],
    ['POST', '/api/accounts/chatgpt/start'],
    ['POST', '/api/accounts/tools/codex/signin'],
    ['POST', '/api/agents', { name: 'x', command: '/bin/sh' }],
    ['POST', '/api/models/connections', { kind: 'openai', name: 'x' }],
    ['POST', '/api/models/mine', { kind: 'openai', name: 'x' }],
    ['PUT', '/api/models/policy', {}],
    ['POST', '/api/integrations/tokens', { name: 'x' }],
    ['POST', '/api/integrations/servers', { name: 'x', command: '/bin/sh' }],
    ['POST', '/api/integrations/servers/mcp_none/signin'],
    ['PUT', '/api/browser/settings', { mode: 'act' }],
    ['POST', '/api/admin/backups'],
    ['POST', '/api/admin/backups/sullam-20260101-000000000-daily.db/restore'],
    ['POST', '/api/connectors', { name: 'x' }],
    ['PUT', '/api/web', { provider: 'brave' }],
    ['POST', '/api/resident/reach/telegram', { token: 'x' }],
    ['POST', '/api/always/ladder', { id: 'write_files', state: 'always' }],
    ['POST', '/api/approvals/ap_none', { decision: 'approve', always: true }],
    ['GET', '/api/phone'],
    ['POST', '/api/phone/pair-code'],
    ['DELETE', `/api/phone/devices/${deviceId}`],
    ['PUT', '/api/phone/door', { host: null }],
    // The apps on this Mac (stage 11): macOS asks at the Mac.
    ['POST', '/api/mac/allow', { kind: 'calendar' }],
    ['PUT', '/api/mac/access', { kind: 'notes', on: true }],
    ['POST', '/api/mac/open', { pane: 'calendar' }],
    ['PUT', '/api/mac/level', { level: 'free' }],
    // How far Sullam goes in the person's own work, and allowing what the second check refused.
    ['PUT', '/api/act/level', { level: 'act' }],
    ['POST', '/api/reviews/rev_none/overrule'],
    ['POST', '/api/ready/browser'],
    ['POST', '/api/browser/window'],
    // Taking a site off "prepare only" lets Sullam do more there.
    ['PUT', '/api/browser/prepare-only', { sites: [] }],
    // The person's own browser (stage 16): letting Sullam act on its pages is raised at the Mac.
    ['PUT', '/api/mac/screen/browser', { mode: 'free' }],
    ['PUT', '/api/mac/screen/browser', { mode: 'ask' }],
    // What is off limits (round 19): taking a line away lets Sullam do more.
    ['PUT', '/api/act/offlimits', { lines: [] }],
  ];
  const leaked: string[] = [];
  for (const [method, p, body] of macOnly) {
    const r = await phone(phoneJar, method, p, body, method === 'GET' ? {} : {});
    if (r.status !== 403 || r.body?.macOnly !== true) leaked.push(`${method} ${p} → ${r.status}`);
  }
  check(`a paired phone is refused all ${macOnly.length} things only the Mac may do`, leaked.length === 0, leaked);

  // A card in a chat that switches something on (server/agent/ready.ts) is the Mac's to say yes to; anyone may say no.
  const { insertApproval } = await import('../server/agent/store.ts');
  const card = insertApproval({ job_id: 'job_none', step_id: null, tool: 'request_capability', args: { id: 'browser' }, preview: 'Switch on the browser', risk: 'write', reason: 'Switches on the browser.', assignee: `user:${OWNER}`, desk_id: null } as any);
  const yes = await phone(phoneJar, 'POST', `/api/approvals/${card.id}`, { decision: 'approve' });
  check('a phone cannot say yes to a card that switches something on', yes.status === 403 && yes.body?.macOnly === true, yes);
  const no = await phone(phoneJar, 'POST', `/api/approvals/${card.id}`, { decision: 'reject' });
  check('…but it can say no', !(no.status === 403 && no.body?.macOnly === true), no);

  const use: [string, string, any?][] = [
    ['GET', '/api/threads'],
    ['GET', '/api/approvals'],
    ['GET', '/api/always'],
    ['POST', '/api/always/ladder', { id: 'write_files', state: 'ask' }],
    ['POST', '/api/approvals/ap_none', { decision: 'approve' }],
    ['PATCH', '/api/me/prefs', { phoneTest: true }],
    ['PUT', '/api/mac/access', { kind: 'notes', on: false }],
    ['PUT', '/api/mac/level', { level: 'off' }],
    ['PUT', '/api/act/level', { level: 'draft' }],
    ['GET', '/api/act/level'],
    ['GET', '/api/act/offlimits'],
    ['GET', '/api/act/never'],
    ['GET', '/api/reviews'],
    ['GET', '/api/ready'],
    ['PUT', '/api/mac/screen/browser', { mode: 'look' }],
    // Commands kept running (stage 17): seen and stopped from the phone.
    ['GET', '/api/mac/commands'],
    ['POST', '/api/mac/commands/c0/stop'],
    ['GET', '/api/mac'],
    ['PUT', '/api/browser/prepare-only', { sites: ['indeed.com', 'linkedin.com', 'jobs.example'] }],
  ];
  const blocked: string[] = [];
  for (const [method, p, body] of use) {
    const r = await phone(phoneJar, method, p, body);
    if (r.status === 403 && r.body?.macOnly) blocked.push(`${method} ${p}`);
    if (r.status === 401) blocked.push(`${method} ${p} → 401`);
  }
  check('…and is not refused the everyday ones: reading, approving, going back to "ask every time", adding a "prepare only" site', blocked.length === 0, blocked);

  // A step on the screen is approved at the Mac, where the person watches; declining works from the phone.
  const S = await import('../server/agent/store.ts');
  const job = S.insertJob({ user_id: OWNER, title: 'Screen', prompt: 'Screen', origin: 'chat', rung: 'act', mandate: { atMac: true } } as any);
  const ap = S.insertApproval({ job_id: job.id, step_id: null, tool: 'screen_act', args: { action: 'press', item: 1 }, preview: 'Press 1 on github.com in Google Chrome', risk: 'write', reason: 'x', assignee: `user:${OWNER}`, desk_id: null, draft: null } as any);
  const yep = await phone(phoneJar, 'POST', `/api/approvals/${ap.id}`, { decision: 'approve' });
  const nope = await phone(phoneJar, 'POST', `/api/approvals/${ap.id}`, { decision: 'reject' });
  check('a screen step cannot be approved from the phone, but can be declined there', yep.status === 403 && yep.body?.macOnly === true && !(nope.status === 403 && nope.body?.macOnly), [yep.status, yep.body, nope.status]);

  const stop = await phone(phoneJar, 'POST', '/api/admin/emergency', { active: true, reason: 'test from the phone' });
  check('the emergency stop can be turned on from the phone', stop.status === 200 && stop.body?.state?.active === true, stop);
  const release = await phone(phoneJar, 'POST', '/api/admin/emergency', { active: false });
  check('…but only the Mac can release it', release.status === 403 && release.body?.macOnly === true, release);
  const noCode = await mac(macJar, 'POST', '/api/phone/pair-code');
  check('no phone is paired while the stop is on', noCode.status === 409, noCode);
  const still = await phone(phoneJar, 'GET', '/api/me');
  check('…and a phone already paired keeps working, to watch', still.body?.user?.id === OWNER);
  const released = await mac(macJar, 'POST', '/api/admin/emergency', { active: false });
  check('the Mac releases the stop', released.status === 200 && released.body?.state?.active === false, released);
}

// ---- the Mac's list, and revoking -------------------------------------------------------------------
{
  const list = await mac(macJar, 'GET', '/api/phone');
  check('Settings on the Mac lists the paired phone, its address and no code', list.body?.on === true && list.body?.url === `https://${HOST}` && list.body?.devices?.length === 1 && list.body.devices[0].name === 'Test iPhone' && list.body.pairing === null && !JSON.stringify(list.body).includes(secret), list.body);

  // A second phone, left unused for longer than the limit.
  const code = (await mac(macJar, 'POST', '/api/phone/pair-code')).body.code;
  const idleJar: Jar = {};
  const idle = await phone(idleJar, 'POST', '/api/phone/pair', { code, name: 'Old phone' });
  run('UPDATE phone_devices SET last_seen = ? WHERE id = ?', new Date(Date.now() - 91 * 24 * 3600_000).toISOString(), idle.body.device.id);
  const stale = await phone({ sullam_device: idleJar.sullam_device }, 'POST', '/api/phone/session');
  check('a phone unused for 91 days has to pair again', stale.status === 401 && stale.body?.pair === true && !!get<any>('SELECT revoked_at FROM phone_devices WHERE id = ?', idle.body.device.id)?.revoked_at, stale);

  const gone = await mac(macJar, 'DELETE', `/api/phone/devices/${deviceId}`);
  check('the Mac removes a phone', gone.status === 200, gone);
  const after = await phone({ sullam_session: phoneJar.sullam_session }, 'GET', '/api/threads');
  check('…its session stops on the very next request', after.status === 401, after);
  const renew = await phone({ sullam_device: phoneJar.sullam_device }, 'POST', '/api/phone/session');
  check('…and its credential can no longer make one', renew.status === 401 && renew.body?.pair === true, renew);
  const sessions = get<any>('SELECT COUNT(*) AS n FROM sessions WHERE device_id = ?', deviceId);
  check('…with nothing of it left in the session table', sessions?.n === 0, sessions);
}

// ---- the door itself ----------------------------------------------------------------------------------
{
  // The window's page holds the launch token only as an httpOnly cookie; the app itself sends the header.
  const first = await send({ host: `127.0.0.1:${PORT}` }, null, 'GET', `/?launch=${LAUNCH}`);
  const launchCookie = (first.cookies.find((c) => c.startsWith('sullam_launch=')) || '').split(';')[0];
  const byPage = await send({ host: `127.0.0.1:${PORT}`, cookie: `${launchCookie}; sullam_session=${macJar.sullam_session}` }, null, 'PUT', '/api/phone/door', { host: 'evil.ts.net' });
  check('a page in the window cannot point the phone door somewhere else', byPage.status === 403, byPage);
  const bad = await mac(null, 'PUT', '/api/phone/door', { host: 'not a host' });
  check('the door refuses something that is not a machine name', bad.status === 400, bad);
  const off = await mac(null, 'PUT', '/api/phone/door', { host: null });
  check('the app turns phone access off', off.status === 200 && off.body?.host === null, off);
  const closed = await phone(null, 'GET', '/api/me');
  check('…and the phone door is closed at once', closed.status === 403, closed.text);
  const noCode = await mac(macJar, 'POST', '/api/phone/pair-code');
  check('…with no pairing while it is off', noCode.status === 409, noCode);
  const on = await mac(null, 'PUT', '/api/phone/door', { host: 'Other-Mac.Tail-Test.ts.net.' });
  const open = await send({ host: 'other-mac.tail-test.ts.net', 'x-forwarded-proto': 'https' }, null, 'GET', '/api/me');
  const old = await phone(null, 'GET', '/api/me');
  check('the app turns it on under a new name, and only that name answers', on.body?.host === 'other-mac.tail-test.ts.net' && open.body?.door === 'phone' && old.status === 403, [on.body, open.status, old.status]);
  const log = all<any>("SELECT action FROM ledger WHERE action LIKE 'phone.access.%' ORDER BY seq").map((l) => l.action);
  check('turning it off and on is in the ledger', JSON.stringify(log) === JSON.stringify(['phone.access.off', 'phone.access.on']), log);
}

// ---- the files a phone installs from -------------------------------------------------------------------
{
  const pub = (f: string) => path.join(process.cwd(), 'web/public', f);
  const manifest = JSON.parse(fs.readFileSync(pub('manifest.json'), 'utf8'));
  check('the manifest makes Sullam a full-screen app at the site root', manifest.display === 'standalone' && manifest.start_url === '/' && manifest.scope === '/', manifest);
  const icons: string[] = (manifest.icons || []).map((i: any) => i.src);
  check('every icon the manifest names exists, and one may be cropped to any shape', icons.length >= 3 && icons.every((src) => fs.existsSync(pub(src))) && manifest.icons.some((i: any) => i.purpose === 'maskable'), icons);
  check('the Home Screen icon for iPhone exists', fs.existsSync(pub('apple-touch-icon.png')));
  const html = fs.readFileSync(path.join(process.cwd(), 'web/index.html'), 'utf8');
  check('the page names the manifest, the touch icon and the full-screen mode', /rel="manifest"[^>]*crossorigin="use-credentials"/.test(html) && html.includes('apple-touch-icon') && html.includes('apple-mobile-web-app-capable') && html.includes('viewport-fit=cover'));
  const sw = fs.readFileSync(pub('sw.js'), 'utf8');
  check('the service worker leaves /api alone and stores only the app shell', /pathname\.startsWith\('\/api\/'\)\) return;/.test(sw) && /request\.method !== 'GET'\) return;/.test(sw) && !/cache\.(put|add)\([^)]*api/.test(sw));
  // This test server has no web build to serve, so a file the door lets through comes back as the
  // framework's own "404 Not Found"; one the door stops comes back as the door's "Not found." or a 403.
  const door = { host: 'other-mac.tail-test.ts.net', 'x-forwarded-proto': 'https' };
  const stopped: string[] = [];
  for (const f of ['manifest.json', 'sw.js', 'theme.js', 'apple-touch-icon.png', 'icon-192.png', 'icon-maskable-512.png', 'favicon.svg', 'assets/index-abc.js']) {
    const r = await send(door, null, 'GET', `/${f}`);
    if (r.status === 403 || r.text === 'Not found.') stopped.push(`${f} → ${r.status}`);
  }
  check('the phone door lets an unpaired phone load the install files', stopped.length === 0, stopped);
  const other = await send(door, null, 'GET', '/embed-panel.html');
  const env = await send(door, null, 'GET', '/.env');
  check('…and nothing else outside /api', other.text === 'Not found.' && env.text === 'Not found.', [other.status, env.status]);
}

console.log(failures ? `\n${failures} check(s) failed` : '\nAll phone checks passed');
process.exit(failures ? 1 : 0);
