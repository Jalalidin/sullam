// In-app notifications ("Needs you" bell). Any feature calls notify(); the browser hears it live
// on the user:<id> topic. Targets can be a user id or a principal such as role:section_head.
//
// notify() is also the one door through which Sullam reaches out (the Mac's banner, the phone's
// notification, Telegram). Every notification is written to the bell at once, without a sound; whether
// it also reaches out now, waits for quiet hours to end, or stays in the bell is decided by one rule
// (setReachRule, server/resident/reach.ts), and the channels that carry it register with onPush.
import { registerMigration, all, get, run, now, uid, J, hydrate } from './db.ts';
import { publish } from './events.ts';

registerMigration(
  '005_notifications',
  `
CREATE TABLE notifications (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL, kind TEXT NOT NULL, title TEXT NOT NULL, body TEXT,
  href TEXT, attention INTEGER NOT NULL DEFAULT 0, data_json TEXT, created_at TEXT, read_at TEXT
);
CREATE INDEX notifications_user ON notifications(user_id, read_at);
`,
);
// push_state: sent (it reached out), held (waiting for quiet hours to end), dropped (read or over the
// day's number before it could go). refs_json: what each channel sent, so it can be changed later.
registerMigration('137_reach_notices', 'ALTER TABLE notifications ADD COLUMN push_state TEXT; ALTER TABLE notifications ADD COLUMN refs_json TEXT;');
// push_reason: why it went, waited or stayed in the bell (round 19): asked, needs, within, cap, quiet,
// night, read, summary, gone. So "why didn't you tell me?" has an answer.
registerMigration('271_reach_reason', 'ALTER TABLE notifications ADD COLUMN push_reason TEXT;');

export interface NotifyInput {
  kind: string; // approval | question | job.done | job.failed | routine | lesson | rung | digest | info
  title: string;
  body?: string;
  href?: string; // in-app hash route
  attention?: boolean; // true = shows under "Needs you"
  push?: boolean; // false keeps an attention item from reaching out; true lets any item reach out
  /** The person asked for this themself a moment ago (a chat they started): it may come through quiet hours. */
  asked?: boolean;
  data?: any;
}

/** A notification as the channels see it. */
export interface NoticeRow {
  id: string;
  user_id: string;
  kind: string;
  title: string;
  body?: string | null;
  href?: string | null;
  attention: boolean;
  data?: any;
  created_at: string;
}
export type Reach = 'now' | 'hold' | 'silent';
/** The rule's answer, with its reason when it gives one. */
export type Reached = Reach | { reach: Reach; reason: string };
type Rule = (userId: string, n: NotifyInput, wants: boolean, at: Date) => Reached;
const reachOf = (r: Reached): { reach: Reach; reason: string | null } => (typeof r === 'string' ? { reach: r, reason: null } : r);
let rule: Rule | null = null;
/** The rule that decides whether a notification reaches out now, later, or stays in the bell. */
export const setReachRule = (r: Rule) => void (rule = r);
/** What a channel outside Sullam may show: the words, or a fixed line when they stay inside (round 19). */
export interface Preview {
  title: string;
  body: string;
  hidden: boolean;
}
let previewer: ((row: NoticeRow) => Preview) | null = null;
/** The one rule for what leaves Sullam's own screen (server/resident/preview.ts). */
export const setPreviewRule = (p: (row: NoticeRow) => Preview) => void (previewer = p);
export function previewFor(row: NoticeRow): Preview {
  try {
    if (previewer) return previewer(row);
  } catch (e) {
    // When the rule cannot be read, nothing is told: a fixed line.
    console.warn('[notify] preview', (e as Error).message);
    return { title: 'Sullam', body: '', hidden: true };
  }
  return { title: row.title, body: row.body ?? '', hidden: false };
}
type Channel = (row: NoticeRow) => void | Promise<void>;
const channels: Channel[] = [];
/** A way of reaching the person (Telegram, the phone's notifications). Called for what goes out. */
export const onPush = (fn: Channel) => void channels.push(fn);
/** Hands a notification to every channel. The Mac's own banner hears the event instead. */
export function pushOut(row: NoticeRow) {
  publish(`user:${row.user_id}`, 'notification.push', { ...row, preview: previewFor(row) });
  for (const fn of channels) Promise.resolve(fn(row)).catch((e) => console.warn('[notify] channel', (e as Error).message));
}
/** Something that only reaches out and has no row in the bell (a summary of what waited). */
export function pushOnly(userId: string, n: NotifyInput) {
  const at = new Date();
  const { reach } = reachOf(rule ? rule(userId, { ...n, push: true }, true, at) : 'now');
  if (reach !== 'now') return false;
  pushOut({ id: uid('push_'), user_id: userId, kind: n.kind, title: n.title, body: n.body ?? null, href: n.href ?? null, attention: !!n.attention, data: n.data ?? null, created_at: at.toISOString() });
  return true;
}
/** Remembers what a channel sent for a notification (its message id), to change it when it is answered. */
export function keepRef(id: string, channel: string, ref: any) {
  const r = get<{ refs_json: string | null }>('SELECT refs_json FROM notifications WHERE id = ?', id);
  if (!r) return;
  const refs = { ...(r.refs_json ? JSON.parse(r.refs_json) : {}), [channel]: ref };
  run('UPDATE notifications SET refs_json = ? WHERE id = ?', J(refs), id);
}
export const refsOf = (id: string): Record<string, any> => {
  const r = get<{ refs_json: string | null }>('SELECT refs_json FROM notifications WHERE id = ?', id);
  return r?.refs_json ? JSON.parse(r.refs_json) : {};
};

/** Resolves 'u_x', 'user:u_x', 'role:r', 'group:g' or 'all' to user ids. */
export function resolveTargets(target: string | string[]): string[] {
  const list = Array.isArray(target) ? target : [target];
  // Nobody removed or switched off is told anything: they cannot read it, and a role they kept is not a reason.
  const users = all<any>("SELECT id, roles_json, groups_json FROM users WHERE source IS NOT 'removed' AND disabled_at IS NULL").map(hydrate);
  const here = new Set(users.map((u) => u.id));
  const out = new Set<string>();
  for (const t of list) {
    if (!t) continue;
    if (t === 'all') users.forEach((u) => out.add(u.id));
    else if (t.startsWith('role:')) users.filter((u) => (u.roles || []).includes(t.slice(5))).forEach((u) => out.add(u.id));
    else if (t.startsWith('group:')) users.filter((u) => (u.groups || []).includes(t.slice(6))).forEach((u) => out.add(u.id));
    else if (here.has(t.replace(/^user:/, ''))) out.add(t.replace(/^user:/, ''));
  }
  return [...out];
}

export function notify(target: string | string[], n: NotifyInput) {
  const ids = resolveTargets(target);
  const when = new Date();
  const at = when.toISOString();
  // What wants to reach out: an attention item unless told not to, anything told to.
  const wants = n.push ?? !!n.attention;
  const created = ids.map((userId) => {
    const id = uid('ntf_');
    const { reach, reason } = reachOf(!wants ? 'silent' : rule ? rule(userId, n, wants, when) : 'now');
    const state = reach === 'now' ? 'sent' : reach === 'hold' ? 'held' : wants ? 'dropped' : null;
    run(
      'INSERT INTO notifications (id, user_id, kind, title, body, href, attention, data_json, created_at, push_state, push_reason) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
      id,
      userId,
      n.kind,
      n.title,
      n.body ?? null,
      n.href ?? null,
      n.attention ? 1 : 0,
      J(n.data ?? null),
      at,
      state,
      wants ? reason : null,
    );
    const { asked: _asked, ...rest } = n;
    const row = { id, user_id: userId, ...rest, attention: !!n.attention, created_at: at, read_at: null, push: reach === 'now', held: reach === 'hold' };
    // What the Mac's banner may show of it, when it reaches out.
    publish(`user:${userId}`, 'notification', reach === 'now' ? { ...row, preview: previewFor(row as NoticeRow) } : row);
    if (reach === 'now') for (const fn of channels) Promise.resolve(fn(row as NoticeRow)).catch((e) => console.warn('[notify] channel', (e as Error).message));
    return row;
  });
  return created;
}

export function listNotifications(userId: string, limit = 50) {
  return all('SELECT * FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT ?', userId, limit).map((r: any) => ({ ...hydrate(r), attention: !!r.attention }));
}

export function unreadCount(userId: string) {
  return (get<any>('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read_at IS NULL', userId)?.n as number) || 0;
}

/** A request that has been answered stops asking: its notices are marked read for everyone who received one. */
export function settleNotices(kind: string, key: string, value: string) {
  const rows = all<any>('SELECT id, user_id FROM notifications WHERE kind = ? AND read_at IS NULL AND json_extract(data_json, ?) = ?', kind, `$.${key}`, value);
  if (!rows.length) return;
  const at = now();
  for (const r of rows) run('UPDATE notifications SET read_at = ? WHERE id = ?', at, r.id);
  for (const r of rows) publish(`user:${r.user_id}`, 'notification.read', { id: r.id });
}

/** Told when the person opens one notification (not "Mark all read"): review.ts counts it as opened. */
type ReadHook = (userId: string, id: string) => void;
const readHooks: ReadHook[] = [];
export const onRead = (fn: ReadHook) => void readHooks.push(fn);

export function markRead(userId: string, id?: string) {
  if (id) run('UPDATE notifications SET read_at = ? WHERE id = ? AND user_id = ?', now(), id, userId);
  else run('UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL', now(), userId);
  publish(`user:${userId}`, 'notification.read', { id: id || null });
  if (id)
    for (const fn of readHooks)
      try {
        fn(userId, id);
      } catch (e) {
        console.warn('[notify] read', (e as Error).message);
      }
}
