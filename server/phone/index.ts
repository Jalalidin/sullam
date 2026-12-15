// Sullam on the owner's phone. The Mac stays the one place Sullam runs; a paired phone is a second
// screen onto it, reaching this server through Tailscale (see door.ts for the two doors).
//
// Pairing: the Mac shows a six-digit code for ten minutes; the phone sends it once and gets a device
// credential. Only its hash is kept here. From then on the phone trades the credential for a one-day
// session whenever it needs one, until the owner revokes the phone on the Mac.
import crypto from 'node:crypto';
import { Hono, type Context } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import type { Feature } from '../feature.ts';
import { clientOf, createSession, getActiveUser, getUserById, requireUser, type AppEnv } from '../auth.ts';
import { all, get, getSetting, now, registerMigration, run, uid } from '../db.ts';
import { publish } from '../events.ts';
import { record } from '../ledger.ts';
import { notify } from '../notify.ts';
import { can } from '../policy.ts';
import { clearTries, clearTriesFrom, reserveTry } from '../signin.ts';
import { mePayload } from '../me.ts';
import { dropDeviceSubs } from '../push/store.ts';
import { launchTokenSet, localOnly, onPhone, phoneHostName, phoneOrigin, sameToken, setPhoneHost } from './door.ts';

registerMigration(
  '124_phone_devices',
  `
CREATE TABLE phone_devices (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL, name TEXT NOT NULL, kind TEXT NOT NULL, secret_hash TEXT NOT NULL,
  ts_login TEXT, created_at TEXT NOT NULL, last_seen TEXT, revoked_at TEXT
);
CREATE INDEX phone_devices_user ON phone_devices(user_id);
`,
);

const DEVICE_COOKIE = 'sullam_device';
const DEVICE_PATH = '/api/phone';
const YEAR_S = 365 * 24 * 3600;
const IDLE_DAYS = 90; // a phone that has not opened Sullam for this long pairs again
const PAIR_MINUTES = 10;
const PAIR_TRIES = 5;
// Wrong tries are counted apart for pairing codes (per client) and for device credentials (per device and per
// client), so one never holds up the other, and a phone that holds the right credential is never held up.
const PAIR_KEY = 'phone:pair:';
const DEVICE_KEY = 'phone:device:';
const FROM_KEY = 'phone:session-from:';
const KINDS = ['browser', 'homescreen', 'native'] as const;

const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
const sameHex = (a: string, b: string) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
const str = (v: any, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const body = (c: Context) => c.req.json().catch(() => ({}) as any);
const stopped = () => !!getSetting<{ active?: boolean }>('emergency_stop', { active: false })?.active;

// ---- the code on the Mac's screen -------------------------------------------------------------
// One at a time, in memory only: quitting the app cancels it, and it is never written anywhere.
let pairing: { code: string; until: number; userId: string; wrong: number } | null = null;
const livePairing = () => (pairing && pairing.until > Date.now() ? pairing : (pairing = null));
const newCode = () => String(crypto.randomInt(100000, 1000000));

type Device = { id: string; user_id: string; name: string; kind: string; secret_hash: string; ts_login: string | null; created_at: string; last_seen: string | null; revoked_at: string | null };
const deviceView = (d: Device) => ({ id: d.id, name: d.name, kind: d.kind, account: d.ts_login, pairedAt: d.created_at, lastSeen: d.last_seen, owner: getUserById(d.user_id)?.name || '' });

function setDeviceCookie(c: Context, value: string) {
  // The long-lived secret is sent to the renewal address and nowhere else.
  setCookie(c, DEVICE_COOKIE, value, { httpOnly: true, secure: true, sameSite: 'Strict', path: DEVICE_PATH, maxAge: YEAR_S });
}
const clearDeviceCookie = (c: Context) => deleteCookie(c, DEVICE_COOKIE, { path: DEVICE_PATH, secure: true });

function revoke(d: Device, by: { id: string; name: string }, why: string) {
  run('UPDATE phone_devices SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL', now(), d.id);
  run('DELETE FROM sessions WHERE device_id = ?', d.id);
  // A removed phone gets no more notifications.
  dropDeviceSubs(d.id);
  record({ actor: by.id, actorType: 'user', action: 'phone.revoked', subject: d.id, summary: `${by.name} ${why} “${d.name}”.` });
  publish(`user:${d.user_id}`, 'phone.changed');
}

/**
 * Every phone one person paired, when their access ends (server/admin/access.ts): the device credentials stop
 * working and their notifications stop. The caller ends the sessions and writes the record.
 */
export function revokePhonesOf(userId: string): number {
  const rows = all<Device>('SELECT * FROM phone_devices WHERE user_id = ? AND revoked_at IS NULL', userId);
  for (const d of rows) {
    run('UPDATE phone_devices SET revoked_at = ? WHERE id = ?', now(), d.id);
    run('DELETE FROM sessions WHERE device_id = ?', d.id);
    dropDeviceSubs(d.id);
  }
  if (pairing?.userId === userId) pairing = null;
  if (rows.length) publish(`user:${userId}`, 'phone.changed');
  return rows.length;
}

const router = new Hono<AppEnv>();

// ---- on the Mac --------------------------------------------------------------------------------

/** Settings → Phone: whether the door is open, its address, the code being shown and the paired phones. */
router.get('/', localOnly, requireUser, (c) => {
  const u = c.get('user');
  const rows = all<Device>('SELECT * FROM phone_devices WHERE revoked_at IS NULL ORDER BY created_at DESC').filter((d) => d.user_id === u.id || can(u, 'admin'));
  const p = livePairing();
  return c.json({
    on: !!phoneHostName(),
    host: phoneHostName() || null,
    url: phoneOrigin() || null,
    pairing: p && p.userId === u.id ? { code: p.code, until: new Date(p.until).toISOString() } : null,
    devices: rows.map(deviceView),
    stopped: stopped(),
  });
});

router.post('/pair-code', localOnly, requireUser, (c) => {
  const u = c.get('user');
  if (!phoneHostName()) return c.json({ error: 'Turn phone access on first.' }, 409);
  if (stopped()) return c.json({ error: 'The emergency stop is on. Release it before pairing a phone.' }, 409);
  pairing = { code: newCode(), until: Date.now() + PAIR_MINUTES * 60_000, userId: u.id, wrong: 0 };
  // A fresh code is the owner's own act on the Mac, so earlier wrong tries no longer hold it up.
  clearTriesFrom(PAIR_KEY);
  publish(`user:${u.id}`, 'phone.changed');
  return c.json({ code: pairing.code, until: new Date(pairing.until).toISOString() });
});

router.delete('/pair-code', localOnly, requireUser, (c) => {
  if (pairing?.userId === c.get('user').id) pairing = null;
  publish(`user:${c.get('user').id}`, 'phone.changed');
  return c.json({ ok: true });
});

router.delete('/devices/:id', localOnly, requireUser, (c) => {
  const u = c.get('user');
  const d = get<Device>('SELECT * FROM phone_devices WHERE id = ? AND revoked_at IS NULL', c.req.param('id'));
  if (!d || (d.user_id !== u.id && !can(u, 'admin'))) return c.json({ error: 'That phone is not paired.' }, 404);
  revoke(d, u, 'removed the phone');
  return c.json({ ok: true });
});

router.post('/devices/revoke-all', localOnly, requireUser, (c) => {
  const u = c.get('user');
  const rows = all<Device>('SELECT * FROM phone_devices WHERE revoked_at IS NULL').filter((d) => d.user_id === u.id || can(u, 'admin'));
  for (const d of rows) revoke(d, u, 'removed the phone');
  return c.json({ ok: true, removed: rows.length });
});

/**
 * The desktop app tells the server which name the phone door answers on, after it has switched
 * `tailscale serve` on, and clears it when phone access goes off. Only the app itself can: it sends
 * the launch token as a header, which a page's own script cannot read (the cookie is httpOnly).
 */
router.put('/door', localOnly, async (c) => {
  if (!launchTokenSet() || !sameToken(c.req.header('x-sullam-launch'))) return c.json({ error: 'Only the Sullam app can change this.' }, 403);
  const b = await body(c);
  const host = b.host == null ? null : str(b.host, 253).toLowerCase().replace(/\.$/, '');
  if (host !== null && !/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(host)) return c.json({ error: 'That is not a machine name.' }, 400);
  const before = phoneHostName();
  setPhoneHost(host);
  if (!host) pairing = null;
  if (before !== phoneHostName()) {
    record({ actor: 'system', actorType: 'system', action: host ? 'phone.access.on' : 'phone.access.off', subject: 'phone', summary: host ? `Phone access was turned on at ${host}.` : 'Phone access was turned off.' });
    publish('global', 'phone.changed');
  }
  return c.json({ ok: true, host: phoneHostName() || null });
});

// ---- on the phone ------------------------------------------------------------------------------

const REFUSED = { error: 'That code is not right, or it has run out. Make a new one on your Mac: Settings, then Phone.', pair: true } as const;

/** The phone sends the code from the Mac's screen, once, and becomes a paired device. */
router.post('/pair', async (c) => {
  if (!onPhone(c)) return c.json({ error: 'Open this on your phone.' }, 400);
  if (stopped()) return c.json({ error: 'The emergency stop is on. Pairing is paused until it is released on your Mac.' }, 409);
  const slot = reserveTry([{ key: PAIR_KEY + clientOf(c) }]);
  if (slot.wait) return c.json({ error: `Too many wrong codes. Wait ${Math.ceil(slot.wait / 60_000)} minute${slot.wait > 60_000 ? 's' : ''}, then make a new code on your Mac.`, retryInS: Math.ceil(slot.wait / 1000) }, 429);
  const b = await body(c);
  const code = str(b.code, 12).replace(/\D/g, '');
  const p = livePairing();
  // One answer for a wrong code, an expired one and none at all, after the same comparison.
  const ok = sameHex(sha256(code), sha256(p?.code ?? '\0none'));
  slot.done(!!p && ok);
  if (!p || !ok) {
    if (p && ++p.wrong >= PAIR_TRIES) {
      pairing = null;
      record({ actor: 'system', actorType: 'system', action: 'phone.pair.failed', subject: 'phone', summary: `A pairing code was cancelled after ${PAIR_TRIES} wrong tries.` });
      publish(`user:${p.userId}`, 'phone.changed');
    }
    return c.json(REFUSED, 403);
  }
  pairing = null; // single use
  clearTriesFrom(PAIR_KEY);
  const user = getActiveUser(p.userId);
  if (!user) return c.json(REFUSED, 403);
  const id = uid('ph_');
  const secret = crypto.randomBytes(32).toString('base64url');
  const kind = (KINDS as readonly string[]).includes(b.kind) ? (b.kind as string) : 'browser';
  const name = str(b.name, 60) || 'iPhone';
  const login = str(c.req.header('tailscale-user-login'), 200) || null;
  run('INSERT INTO phone_devices (id, user_id, name, kind, secret_hash, ts_login, created_at, last_seen) VALUES (?,?,?,?,?,?,?,?)', id, user.id, name, kind, sha256(secret), login, now(), now());
  setDeviceCookie(c, `${id}.${secret}`);
  createSession(c, user.id, 'phone', id);
  record({ actor: user.id, actorType: 'user', action: 'phone.paired', subject: id, summary: `${user.name} paired a phone, “${name}”.`, data: { kind, account: login } });
  publish(`user:${user.id}`, 'phone.changed');
  notify(`user:${user.id}`, { kind: 'info', title: 'A phone was paired', body: `“${name}” can now use Sullam. Remove it in Settings, then Phone.`, href: '#/settings/phone', push: true });
  return c.json({ user, device: { id, name, kind } });
});

/** The phone trades its device credential for a fresh one-day session. */
router.post('/session', (c) => {
  if (!onPhone(c)) return c.json({ error: 'Open this on your phone.' }, 400);
  const refuse = () => {
    clearDeviceCookie(c);
    return c.json({ error: 'Pair this phone with your Mac again.', pair: true }, 401);
  };
  const raw = getCookie(c, DEVICE_COOKIE) || '';
  const dot = raw.indexOf('.');
  if (dot < 1) return c.json({ error: 'Pair this phone with your Mac first.', pair: true }, 401);
  const id = raw.slice(0, Math.min(dot, 64));
  const d = get<Device>('SELECT * FROM phone_devices WHERE id = ?', id);
  if (!d || !sameHex(sha256(raw.slice(dot + 1)), d.secret_hash)) {
    // Only a wrong credential is counted, under the device it names and the client it came from.
    const slot = reserveTry([{ key: DEVICE_KEY + id }, { key: FROM_KEY + clientOf(c), max: 20, forgive: false }]);
    if (slot.wait) return c.json({ error: 'Too many tries. Wait a few minutes.', retryInS: Math.ceil(slot.wait / 1000) }, 429);
    if (slot.done(false).includes(DEVICE_KEY + id) && d)
      record({ actor: 'system', actorType: 'system', action: 'phone.refused', subject: d.id, summary: `Wrong credentials for “${d.name}” were tried five times. The phone itself still signs in; the wrong ones wait.` });
    return refuse();
  }
  clearTries(DEVICE_KEY + id);
  if (d.revoked_at) return refuse();
  if (Date.parse(d.last_seen || d.created_at) < Date.now() - IDLE_DAYS * 24 * 3600_000) {
    run('UPDATE phone_devices SET revoked_at = ? WHERE id = ?', now(), d.id);
    record({ actor: 'system', actorType: 'system', action: 'phone.revoked', subject: d.id, summary: `“${d.name}” was removed after ${IDLE_DAYS} days without use.` });
    return refuse();
  }
  // The credential is tied to the Tailscale account it was paired from: copied to someone else's
  // device on the same tailnet, it does not work. (A check on top of the secret, not instead of it.)
  const login = str(c.req.header('tailscale-user-login'), 200) || null;
  if (d.ts_login && login && d.ts_login !== login) {
    record({ actor: 'system', actorType: 'system', action: 'phone.refused', subject: d.id, summary: `“${d.name}” was refused: it arrived from another Tailscale account.` });
    return refuse();
  }
  const user = getActiveUser(d.user_id);
  if (!user) return refuse();
  run('DELETE FROM sessions WHERE device_id = ? AND expires_at < ?', d.id, now());
  run('UPDATE phone_devices SET last_seen = ? WHERE id = ?', now(), d.id);
  setDeviceCookie(c, raw); // slides the year forward
  createSession(c, user.id, 'phone', d.id);
  // Everything the app asks /api/me for when it opens, so it needs no second request.
  return c.json({ user, me: mePayload(user, 'phone') });
});

/** "Unpair this phone", from the phone itself. */
router.post('/unpair', requireUser, (c) => {
  if (!onPhone(c)) return c.json({ error: 'Open this on your phone.' }, 400);
  const u = c.get('user');
  const d = get<Device>('SELECT * FROM phone_devices WHERE id = ?', c.get('device') || '');
  if (d) revoke(d, u, 'unpaired');
  clearDeviceCookie(c);
  deleteCookie(c, 'sullam_session', { path: '/', secure: true });
  return c.json({ ok: true });
});

export const feature: Feature = {
  id: 'phone',
  register(api) {
    api.route('/phone', router);
  },
  reset() {
    pairing = null;
  },
};

/** For tests: the code being shown, without going through the Mac's door. */
export const pairingCodeForTest = () => livePairing()?.code || null;
