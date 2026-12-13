// The phones that asked for notifications: one row per subscription, tied to the paired phone it came
// from, so removing the phone removes its notifications too.
import { all, get, now, registerMigration, run, uid } from '../db.ts';
import type { Subscription } from './send.ts';

registerMigration(
  '139_push',
  `
CREATE TABLE push_subs (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL, device_id TEXT, endpoint TEXT NOT NULL UNIQUE, p256dh TEXT NOT NULL,
  auth TEXT NOT NULL, created_at TEXT NOT NULL, last_ok TEXT, fails INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX push_subs_user ON push_subs(user_id);
`,
);

export interface PushSub extends Subscription {
  id: string;
  user_id: string;
  device_id: string | null;
  created_at: string;
  last_ok: string | null;
  fails: number;
}

export const subsOf = (userId: string) => all<PushSub>('SELECT * FROM push_subs WHERE user_id = ? ORDER BY created_at', userId);
export const subsOfDevice = (deviceId: string) => all<PushSub>('SELECT * FROM push_subs WHERE device_id = ?', deviceId);
/** True when this person gets notifications on a phone (Telegram then leaves them to it). */
export const hasPushSubs = (userId: string) => !!get('SELECT 1 FROM push_subs WHERE user_id = ? LIMIT 1', userId);

export function keepSub(userId: string, deviceId: string | null, s: Subscription) {
  const was = get<PushSub>('SELECT * FROM push_subs WHERE endpoint = ?', s.endpoint);
  if (was) {
    run('UPDATE push_subs SET user_id = ?, device_id = ?, p256dh = ?, auth = ?, fails = 0 WHERE id = ?', userId, deviceId, s.p256dh, s.auth, was.id);
    return was.id;
  }
  // One subscription per phone: a new one replaces what that phone had.
  if (deviceId) run('DELETE FROM push_subs WHERE device_id = ?', deviceId);
  const id = uid('psub_');
  run('INSERT INTO push_subs (id, user_id, device_id, endpoint, p256dh, auth, created_at) VALUES (?,?,?,?,?,?,?)', id, userId, deviceId, s.endpoint, s.p256dh, s.auth, now());
  return id;
}
export const dropSub = (id: string) => run('DELETE FROM push_subs WHERE id = ?', id);
export const dropDeviceSubs = (deviceId: string) => run('DELETE FROM push_subs WHERE device_id = ?', deviceId);
/** Every phone's notifications for one person, when their access ends. */
export const dropSubsOf = (userId: string) => Number(run('DELETE FROM push_subs WHERE user_id = ?', userId).changes);
export const dropEndpoint = (userId: string, endpoint: string) => run('DELETE FROM push_subs WHERE user_id = ? AND endpoint = ?', userId, endpoint);
export const markOk = (id: string) => run('UPDATE push_subs SET last_ok = ?, fails = 0 WHERE id = ?', now(), id);
export const markFail = (id: string) => run('UPDATE push_subs SET fails = fails + 1 WHERE id = ?', id);
