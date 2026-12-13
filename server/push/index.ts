// Notifications on the owner's phone: Web Push to the Sullam app on its Home Screen, with no Telegram and
// no Apple account. The phone asks for them from a tap (web/lib/push.ts); what reaches out (the one rule,
// server/resident/reach.ts) is sent to each subscription, encrypted to the phone (send.ts).
//   GET  /api/push              whether this phone can, the public key, and whether it already does
//   POST /api/push/subscribe    keep this phone's subscription (from the phone door, a paired phone only)
//   POST /api/push/unsubscribe  forget it
//   POST /api/push/test         send one to this phone now
// What a lock screen shows is one line; with "Hide details", or for confidential work, a fixed line.
import { Hono } from 'hono';
import type { Feature } from '../feature.ts';
import { getActiveUser, getUserById, requireUser, type AppEnv } from '../auth.ts';
import { classRank } from '../config.ts';
import { get } from '../db.ts';
import { record } from '../ledger.ts';
import { onPush, type NoticeRow } from '../notify.ts';
import { onPhone } from '../phone/door.ts';
import * as A from '../agent/store.ts';
import { getPrefs } from '../resident/prefs.ts';
import { endpointAllowed, sendPush, vapid } from './send.ts';
import { dropDeviceSubs, dropEndpoint, dropSub, keepSub, markFail, markOk, subsOf, subsOfDevice } from './store.ts';

const ar = (userId: string) => getUserById(userId)?.locale === 'ar';
const T = (userId: string, en: string, arText: string) => (ar(userId) ? arText : en);
const line = (s: string | null | undefined, n: number) => {
  const t = String(s || '').replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t;
};

/** A line that says what kind of thing it is and nothing more, for a lock screen that should not tell. */
function fixedLine(n: NoticeRow) {
  const u = n.user_id;
  switch (n.kind) {
    case 'approval':
      return T(u, 'Needs your OK', 'يحتاج موافقتك');
    case 'question':
      return T(u, 'A question for you', 'سؤال لك');
    case 'agent.long':
      return T(u, 'Long work needs you', 'عمل طويل يحتاجك');
    case 'reminder':
      return T(u, 'A reminder', 'تذكير');
    case 'agent.report':
    case 'job.done':
      return T(u, 'A report is ready', 'تقرير جاهز');
    case 'job.failed':
      return T(u, 'Something did not finish', 'لم يكتمل أمر ما');
    default:
      return T(u, 'Something new in Sullam', 'جديد في سُلّم');
  }
}

/** What the phone shows: a title, one line, where a tap goes, and the number on the app's icon. */
export function payloadFor(n: NoticeRow) {
  const job = n.data?.jobId ? A.getJob(n.data.jobId) : undefined;
  const hidden = getPrefs(n.user_id).hideDetails || (!!job && classRank(job.data_class as any) >= classRank('confidential'));
  const badge = get<{ n: number }>('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND attention = 1 AND read_at IS NULL', n.user_id)?.n ?? 0;
  const needs = n.kind === 'approval' || n.kind === 'question';
  const title = hidden ? 'Sullam' : needs ? fixedLine(n) : line(n.title, 80);
  const body = hidden ? fixedLine(n) : needs ? line(n.title.replace(/^Approve:\s*/, ''), 160) : line(n.body || '', 160);
  return { id: n.id, kind: n.kind, title, body, href: n.href || '#/', badge };
}

// Everything that reaches out goes to each of this person's phones.
onPush(async (n) => {
  const subs = subsOf(n.user_id);
  // Nothing reaches the phone of someone who left, even a subscription a path forgot to drop.
  if (!subs.length || !getActiveUser(n.user_id)) return;
  const payload = payloadFor(n);
  const urgency = n.kind === 'approval' || n.kind === 'question' ? 'high' : 'normal';
  await Promise.all(
    subs.map(async (s) => {
      const r = await sendPush(s, payload, { urgency });
      if (r.ok) return markOk(s.id);
      if (r.gone) {
        dropSub(s.id);
        record({ actor: 'system', actorType: 'system', action: 'push.dropped', subject: s.id, summary: `A phone's notifications were turned off by its push service (${r.status || 'refused'}).` });
      } else markFail(s.id);
    }),
  );
});

const router = new Hono<AppEnv>();
router.use('*', requireUser);
const phoneOnly = (c: any) => onPhone(c) && !!c.get('device');

router.get('/', (c) => {
  const device = c.get('device') as string | undefined;
  return c.json({ available: phoneOnly(c), publicKey: vapid().publicKey, subscribed: !!device && subsOfDevice(device).length > 0 });
});

router.post('/subscribe', async (c) => {
  if (!phoneOnly(c)) return c.json({ error: 'Turn notifications on from Sullam on your phone.' }, 403);
  const u = c.get('user');
  const b = await c.req.json().catch(() => ({}) as any);
  const endpoint = String(b?.endpoint || '');
  const p256dh = String(b?.keys?.p256dh || '');
  const auth = String(b?.keys?.auth || '');
  if (!endpointAllowed(endpoint)) return c.json({ error: 'That is not a push service Sullam sends to.' }, 400);
  if (Buffer.from(p256dh, 'base64url').length !== 65 || Buffer.from(auth, 'base64url').length < 16) return c.json({ error: 'The phone sent keys Sullam cannot use.' }, 400);
  const device = c.get('device') as string;
  const fresh = !subsOfDevice(device).length;
  keepSub(u.id, device, { endpoint, p256dh, auth });
  if (fresh) record({ actor: u.id, actorType: 'user', action: 'push.subscribed', subject: device, summary: `${u.name} turned on notifications on a phone` });
  return c.json({ ok: true, subscribed: true });
});

router.post('/unsubscribe', async (c) => {
  const u = c.get('user');
  const b = await c.req.json().catch(() => ({}) as any);
  const device = c.get('device') as string | undefined;
  if (b?.endpoint) dropEndpoint(u.id, String(b.endpoint));
  else if (device) dropDeviceSubs(device);
  record({ actor: u.id, actorType: 'user', action: 'push.unsubscribed', subject: device || u.id, summary: `${u.name} turned off notifications on a phone` });
  return c.json({ ok: true, subscribed: false });
});

router.post('/test', async (c) => {
  if (!phoneOnly(c)) return c.json({ error: 'Send a test from Sullam on your phone.' }, 403);
  const u = c.get('user');
  const subs = subsOfDevice(c.get('device') as string);
  if (!subs.length) return c.json({ error: 'Notifications are not on for this phone.' }, 409);
  const results = await Promise.all(subs.map((s) => sendPush(s, { id: `test_${Date.now()}`, kind: 'test', title: 'Sullam', body: T(u.id, 'Notifications work on this phone.', 'الإشعارات تعمل على هذا الهاتف.'), href: '#/settings/reach', badge: 0 }, { urgency: 'high' })));
  const failed = results.find((r) => !r.ok) as Extract<(typeof results)[number], { ok: false }> | undefined;
  return failed ? c.json({ error: `The push service said: ${failed.error}` }, 502) : c.json({ ok: true });
});

export const feature: Feature = {
  id: 'push',
  register(api) {
    api.route('/push', router);
  },
};
