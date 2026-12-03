// Notifications on the owner's phone (server/push): the encryption checked against RFC 8291's own example
// and by an independent receiver; a stand-in push service that decrypts what arrives and checks the
// signature, audience and expiry; only a paired phone, through the phone door, can turn them on; other
// hosts are refused; the one rule applies (quiet hours hold them); "Hide details" shows a fixed line; a
// subscription the service says is gone is dropped; removing the phone removes its notifications.
// Usage: SULLAM_DEMO_FAST=1 node --import tsx scripts/push-check.mts
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const PORT = '47412';
const LAUNCH = 'test-launch-' + crypto.randomBytes(8).toString('hex');
const HOST = 'mac.tail-test.ts.net';
process.env.SULLAM_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'sullam-push-data-'));
process.env.SULLAM_PACK_DIR = 'packs/starter';
process.env.SULLAM_DEMO_FAST ??= '1';
process.env.SULLAM_DESKTOP = '1';
process.env.SULLAM_HOST = '127.0.0.1';
process.env.PORT = PORT;
process.env.SULLAM_PUBLIC_URL = `http://127.0.0.1:${PORT}`;
process.env.SULLAM_LAUNCH_TOKEN = LAUNCH;
process.env.SULLAM_PHONE_HOST = HOST;
process.env.SULLAM_PUSH_TEST_HOSTS = '127.0.0.1';
for (const k of ['SULLAM_REACH_TICK_MS', 'SULLAM_LAPSE_TICK_MS', 'SULLAM_REMIND_TICK_MS']) process.env[k] = '3600000';

// ---- a stand-in push service ------------------------------------------------------------------------------
const got: { path: string; headers: http.IncomingHttpHeaders; body: Buffer }[] = [];
let answer = 201;
const svc = http.createServer((req, res) => {
  const parts: Buffer[] = [];
  req.on('data', (c) => parts.push(c));
  req.on('end', () => {
    got.push({ path: req.url || '', headers: req.headers, body: Buffer.concat(parts) });
    res.writeHead(answer);
    res.end();
  });
});
await new Promise<void>((r) => svc.listen(0, '127.0.0.1', () => r()));
const SVC = `http://127.0.0.1:${(svc.address() as any).port}`;

const { boot } = await import('../server/boot.ts');
const app = await boot({ quiet: true });
const { encrypt, endpointAllowed } = await import('../server/push/send.ts');
const { subsOf } = await import('../server/push/store.ts');
const { notify } = await import('../server/notify.ts');
const { flush } = await import('../server/resident/reach.ts');
const { localOf } = await import('../server/resident/when.ts');
const { importJWK, jwtVerify, decodeProtectedHeader } = await import('jose');

let failures = 0;
function check(label: string, ok: boolean, extra?: any) {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${!ok && extra !== undefined ? '  ' + JSON.stringify(extra).slice(0, 700) : ''}`);
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(fn: () => T | undefined | null | false, ms = 8000): Promise<T | null> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = fn();
    if (v) return v;
    await sleep(20);
  }
  return null;
}
const b64u = (b: Buffer) => b.toString('base64url');
const unb = (s: string) => Buffer.from(s, 'base64url');

// ---- 1. The encryption, against RFC 8291 Appendix A --------------------------------------------------------
{
  const plain = unb('V2hlbiBJIGdyb3cgdXAsIEkgd2FudCB0byBiZSBhIHdhdGVybWVsb24');
  const asPrivate = 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw';
  const asPublic = 'BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8';
  const uaPublic = 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4';
  const auth = 'BTBZMqHH6r4Tts7J_aSIgg';
  const salt = unb('DGv6ra1nlYgDCS1FRnbzlw');
  const out = encrypt(plain, uaPublic, auth, { asPrivate, salt });
  const head = out.body.subarray(0, 86);
  const cipher = out.body.subarray(86);
  check('RFC 8291 example: the header is salt, record size 4096, the sender’s key', b64u(head.subarray(0, 16)) === 'DGv6ra1nlYgDCS1FRnbzlw' && head.readUInt32BE(16) === 4096 && head[20] === 65 && b64u(head.subarray(21)) === asPublic, b64u(head));
  check('RFC 8291 example: the ciphertext matches byte for byte', b64u(cipher) === '8pfeW0KbunFT06SuDKoJH9Ql87S1QUrdirN6GcG7sFz1y1sqLgVi1VhjVkHsUoEsbI_0LpXMuGvnzQ', b64u(cipher));
}

/** The phone's side, written apart from the sender's code: decrypts an aes128gcm body for one key pair. */
function receive(body: Buffer, ua: crypto.ECDH, auth: Buffer) {
  const salt = body.subarray(0, 16);
  const idlen = body[20];
  const asPublic = body.subarray(21, 21 + idlen);
  const data = body.subarray(21 + idlen);
  const secret = ua.computeSecret(asPublic);
  const ikm = Buffer.from(crypto.hkdfSync('sha256', secret, auth, Buffer.concat([Buffer.from('WebPush: info\0'), ua.getPublicKey(), asPublic]), 32));
  const cek = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  const d = crypto.createDecipheriv('aes-128-gcm', cek, nonce);
  d.setAuthTag(data.subarray(data.length - 16));
  const padded = Buffer.concat([d.update(data.subarray(0, data.length - 16)), d.final()]);
  let end = padded.length - 1;
  while (end >= 0 && padded[end] === 0) end--;
  if (padded[end] !== 2) throw new Error('not the last record');
  return padded.subarray(0, end);
}
const phoneKey = crypto.createECDH('prime256v1');
phoneKey.generateKeys();
const phoneAuth = crypto.randomBytes(16);
{
  const msg = Buffer.from(JSON.stringify({ hello: 'سُلّم', n: 42 }));
  const out = encrypt(msg, b64u(phoneKey.getPublicKey()), b64u(phoneAuth));
  check('an independent receiver reads what was encrypted for it', receive(out.body, phoneKey, phoneAuth).equals(msg));
  check('each message has its own salt and sender key', !encrypt(msg, b64u(phoneKey.getPublicKey()), b64u(phoneAuth)).salt.equals(out.salt));
}

// ---- the Mac and a paired phone (as in phone-check.mts) ---------------------------------------------------
type Jar = Record<string, string>;
async function send(headers: Record<string, string>, jar: Jar | null, method: string, p: string, body?: any) {
  const cookie = jar ? Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ') : '';
  const res = await app.fetch(new Request('http://x' + p, { method, headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...(cookie ? { cookie } : {}), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) }));
  if (jar)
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
    /* not JSON */
  }
  return { status: res.status, body: parsed };
}
const mac = (jar: Jar | null, method: string, p: string, body?: any) => send({ host: `127.0.0.1:${PORT}`, 'x-sullam-launch': LAUNCH }, jar, method, p, body);
const phone = (jar: Jar | null, method: string, p: string, body?: any) => send({ host: HOST, 'x-forwarded-proto': 'https', 'tailscale-user-login': 'owner@example.com', ...(method === 'GET' ? {} : { origin: `https://${HOST}` }) }, jar, method, p, body);

const macJar: Jar = {};
const setup = await mac(macJar, 'POST', '/api/setup', { kind: 'personal', name: 'Owner' });
const OWNER = setup.body?.user?.id as string;
await mac(macJar, 'PATCH', '/api/resident/prefs', { quiet: { on: false }, dailyCap: 50 });
const code = (await mac(macJar, 'POST', '/api/phone/pair-code')).body.code;
const phoneJar: Jar = {};
const paired = await phone(phoneJar, 'POST', '/api/phone/pair', { code, name: 'Test iPhone', kind: 'homescreen' });
const deviceId = paired.body?.device?.id as string;
check('a phone is paired for these checks', paired.status === 200 && !!deviceId, paired);

const sub = { endpoint: `${SVC}/push/abc`, keys: { p256dh: b64u(phoneKey.getPublicKey()), auth: b64u(phoneAuth) } };

// ---- 2. Who may turn them on ------------------------------------------------------------------------------
{
  const st = await mac(macJar, 'GET', '/api/push');
  check('on the Mac, notifications are not offered for this browser', st.status === 200 && st.body.available === false && unb(st.body.publicKey).length === 65, st.body);
  const fromMac = await mac(macJar, 'POST', '/api/push/subscribe', sub);
  check('they cannot be turned on from the Mac door', fromMac.status === 403);
  const evil = await phone(phoneJar, 'POST', '/api/push/subscribe', { ...sub, endpoint: 'https://evil.example/push/1' });
  check('an address that is not a push service is refused', evil.status === 400 && !endpointAllowed('https://evil.example/x') && endpointAllowed('https://web.push.apple.com/abc') && !endpointAllowed('http://web.push.apple.com/abc'));
  const badKeys = await phone(phoneJar, 'POST', '/api/push/subscribe', { ...sub, keys: { p256dh: 'short', auth: 'x' } });
  check('keys that cannot be used are refused', badKeys.status === 400);
  const ok = await phone(phoneJar, 'POST', '/api/push/subscribe', sub);
  const now = await phone(phoneJar, 'GET', '/api/push');
  check('the paired phone turns them on', ok.status === 200 && now.body.available === true && now.body.subscribed === true && subsOf(OWNER).length === 1);
}

// ---- 3. What arrives ---------------------------------------------------------------------------------------
{
  got.length = 0;
  notify(`user:${OWNER}`, { kind: 'approval', title: 'Approve: Send the invoice to Hessa', body: 'It goes outside Sullam.', attention: true, href: '#/chat/th_x' });
  const req = await until(() => got[0]);
  check('a request reaches the push service', !!req && req.path === '/push/abc');
  check('sent as aes128gcm, urgent, with a time to live', req?.headers['content-encoding'] === 'aes128gcm' && req?.headers.urgency === 'high' && Number(req?.headers.ttl) > 0, req?.headers);
  const auth = String(req?.headers.authorization || '');
  const m = auth.match(/^vapid t=([^,]+), k=(.+)$/);
  let claims: any = null;
  if (m) {
    const k = unb(m[2]);
    const key = await importJWK({ kty: 'EC', crv: 'P-256', x: b64u(k.subarray(1, 33)), y: b64u(k.subarray(33)) }, 'ES256');
    claims = (await jwtVerify(m[1], key).catch(() => null))?.payload ?? null;
    check('signed with ES256 by this installation’s key', decodeProtectedHeader(m[1]).alg === 'ES256' && m[2] === (await mac(macJar, 'GET', '/api/push')).body.publicKey);
  }
  check('the token names the push service, has a contact, and expires within a day', claims?.aud === SVC && typeof claims?.sub === 'string' && claims.exp > Date.now() / 1000 && claims.exp <= Date.now() / 1000 + 24 * 3600, claims);
  const payload = req ? JSON.parse(receive(req.body, phoneKey, phoneAuth).toString()) : null;
  check('the phone reads one line: what needs its OK, where a tap goes, the number on the icon', payload?.title === 'Needs your OK' && payload?.body === 'Send the invoice to Hessa' && payload?.href === '#/chat/th_x' && payload?.badge >= 1 && typeof payload?.id === 'string', payload);

  await mac(macJar, 'PATCH', '/api/resident/prefs', { hideDetails: true });
  got.length = 0;
  notify(`user:${OWNER}`, { kind: 'agent.report', title: 'Bank statement: three payments due', body: 'Rent, phone, school.', push: true });
  const hidden = await until(() => got[0]);
  const hp = hidden ? JSON.parse(receive(hidden.body, phoneKey, phoneAuth).toString()) : null;
  check('"Hide details": the lock screen gets a fixed line, not what it says', hp?.title === 'Sullam' && hp?.body === 'A report is ready' && !JSON.stringify(hp).includes('Bank'), hp);
  await mac(macJar, 'PATCH', '/api/resident/prefs', { hideDetails: false });

  const hm = (ms: number) => localOf(new Date(Date.now() + ms)).time;
  await mac(macJar, 'PATCH', '/api/resident/prefs', { quiet: { on: true, from: hm(-3_600_000), to: hm(3_600_000) } });
  got.length = 0;
  notify(`user:${OWNER}`, { kind: 'agent.report', title: 'Night report', push: true });
  await sleep(300);
  check('in quiet hours nothing is sent to the phone', got.length === 0);
  flush(new Date(Date.now() + 2 * 3_600_000));
  check('when they end, it is', !!(await until(() => got[0])));
  await mac(macJar, 'PATCH', '/api/resident/prefs', { quiet: { on: false } });

  got.length = 0;
  const test = await phone(phoneJar, 'POST', '/api/push/test');
  const tp = got[0] ? JSON.parse(receive(got[0].body, phoneKey, phoneAuth).toString()) : null;
  check('"Test" from the phone sends one now', test.status === 200 && /Notifications work on this phone/.test(tp?.body || ''), { test: test.body, tp });
}

// ---- 4. Gone, removed, off -----------------------------------------------------------------------------------
{
  answer = 410;
  got.length = 0;
  notify(`user:${OWNER}`, { kind: 'question', title: 'Which one?', attention: true });
  await until(() => got[0]);
  check('a subscription the service says is gone is dropped', !!(await until(() => subsOf(OWNER).length === 0)));
  answer = 201;
  await phone(phoneJar, 'POST', '/api/push/subscribe', sub);
  const off = await phone(phoneJar, 'POST', '/api/push/unsubscribe', { endpoint: sub.endpoint });
  check('the phone can turn them off', off.status === 200 && subsOf(OWNER).length === 0);
  await phone(phoneJar, 'POST', '/api/push/subscribe', sub);
  const gone = await mac(macJar, 'DELETE', `/api/phone/devices/${deviceId}`);
  check('removing the phone on the Mac removes its notifications', gone.status === 200 && subsOf(OWNER).length === 0, gone);
}

svc.close();
console.log(failures ? `\n${failures} push check(s) failed` : '\nAll push checks passed');
process.exit(failures ? 1 : 0);
