// After a restore (backup-restore.ts swaps the database while Sullam is stopped), what was taken away since the
// backup stays taken away, and the record says what the restore rolled back. The database the restore replaced
// is kept as a "before restore" backup; it is only read here, never changed.
//
// Taken away since the backup, and kept that way: every signed-in session (everyone signs in again), API tokens,
// paired phones, notification subscriptions, Telegram links, workflow web addresses, passwords (each person keeps
// the one they last chose), people removed or switched off, and an emergency stop that is on. What the restore
// gives back instead (a clearance or role changed since, a person who joined since) is listed in the record and
// told to the administrators, for them to set again. Memory notes forgotten since the backup stay forgotten
// (restore-carry.ts: features add what they keep away).
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { all, db, get, getSetting, now, P, run, setSetting } from './db.ts';
import { endAccess, markRemoved } from './admin/access.ts';
import { rotateHookToken } from './routines/store.ts';
import { carries } from './restore-carry.ts';

type Row = Record<string, any>;
type Who = { id: string; name: string };

export interface Carried {
  sessions: number;
  tokens: number;
  phones: number;
  subscriptions: number;
  telegram: number;
  passwords: number;
  webAddresses: number;
  removed: Who[];
  disabled: Who[];
  emergencyStop: boolean;
  /** Memory notes forgotten since the backup, forgotten again. */
  forgotten: number;
}

export interface RolledBack {
  count: number;
  since: string | null;
  until: string | null;
  /** The last entry of the record the restore replaced: its place and hash, to compare with the kept copy. */
  head: { seq: number; hash: string } | null;
  actions: Record<string, number>;
  /** The newest of the entries rolled back (the rest are in the kept copy). */
  entries: { seq: number; at: string; actor: string | null; action: string; summary: string | null }[];
}

/** A person whose access the restore set back: what changed since the backup, which the restore undid. */
export interface Undone extends Who {
  what: string[];
}

export interface AfterRestore {
  carried: Carried;
  rolledBack: RolledBack | null;
  undone: Undone[];
  /** The replaced copy could not be read: only the sessions were ended. */
  unread: boolean;
}

const ENTRIES_KEPT = 500;

/** A query on the kept copy; a table or column it does not have (an older version) gives nothing. */
const from = (d: DatabaseSync, sql: string, ...args: any[]): Row[] => {
  try {
    return d.prepare(sql).all(...args) as Row[];
  } catch {
    return [];
  }
};
const roles = (r: Row | undefined) => P<string[]>(r?.roles_json, []).slice().sort();

export function afterRestore(keptFile: string): AfterRestore {
  const carried: Carried = { sessions: 0, tokens: 0, phones: 0, subscriptions: 0, telegram: 0, passwords: 0, webAddresses: 0, removed: [], disabled: [], emergencyStop: false, forgotten: 0 };
  // First, and whatever else happens: nobody stays signed in across a restore.
  carried.sessions = Number(run('DELETE FROM sessions').changes);
  run('DELETE FROM oidc_states');

  let kept: DatabaseSync | null = null;
  try {
    if (fs.existsSync(keptFile)) kept = new DatabaseSync(keptFile, { readOnly: true });
  } catch {
    kept = null;
  }
  if (!kept) return { carried, rolledBack: null, undone: [], unread: true };
  try {
    const then = new Map(from(kept, 'SELECT * FROM users').map((r) => [r.id as string, r]));

    // People removed or switched off since the backup stay so; everything that let them in ends again.
    for (const h of all<Row>('SELECT * FROM users')) {
      const t = then.get(h.id);
      if (!t) continue;
      if (t.source === 'removed' && h.source !== 'removed') {
        markRemoved(h.id);
        endAccess(h.id, { reach: 'leave' });
        carried.removed.push({ id: h.id, name: h.name });
      } else if (t.disabled_at && !h.disabled_at && h.source !== 'removed') {
        run('UPDATE users SET disabled_at = ?, disabled_by = ? WHERE id = ?', t.disabled_at, t.disabled_by ?? null, h.id);
        endAccess(h.id, { reach: 'leave' });
        carried.disabled.push({ id: h.id, name: h.name });
      }
    }

    // Passwords: each person keeps the one they last chose, so one changed since the backup does not work again.
    const pw = new Map(from(kept, 'SELECT * FROM user_secrets').map((r) => [r.user_id as string, r]));
    const here = new Map(all<Row>("SELECT id, source FROM users WHERE source IS NOT 'removed'").map((r) => [r.id as string, r]));
    for (const s of all<Row>('SELECT * FROM user_secrets')) {
      if (!here.has(s.user_id) || !then.has(s.user_id)) continue;
      const t = pw.get(s.user_id);
      if (!t) {
        run('DELETE FROM user_secrets WHERE user_id = ?', s.user_id);
        carried.passwords++;
      } else if (t.password_hash !== s.password_hash || Number(t.must_change) !== Number(s.must_change)) {
        run('UPDATE user_secrets SET password_hash = ?, set_at = ?, set_by = ?, must_change = ? WHERE user_id = ?', t.password_hash, t.set_at, t.set_by ?? null, Number(t.must_change) || 0, s.user_id);
        carried.passwords++;
      }
    }
    for (const [id, t] of pw) {
      if (!here.has(id) || get('SELECT 1 AS x FROM user_secrets WHERE user_id = ?', id)) continue;
      run('INSERT INTO user_secrets (user_id, password_hash, set_at, set_by, must_change) VALUES (?, ?, ?, ?, ?)', id, t.password_hash, t.set_at, t.set_by ?? null, Number(t.must_change) || 0);
      carried.passwords++;
    }

    // API tokens: only a token the replaced copy still had, unchanged, goes on working.
    const tokens = new Map(from(kept, 'SELECT id, token_hash, scopes_json FROM api_tokens').map((r) => [`${r.id}|${r.token_hash}`, r]));
    for (const r of all<Row>('SELECT id, token_hash, scopes_json FROM api_tokens')) {
      const t = tokens.get(`${r.id}|${r.token_hash}`);
      if (!t) {
        run('DELETE FROM api_tokens WHERE id = ?', r.id);
        carried.tokens++;
      } else if (t.scopes_json !== r.scopes_json) run('UPDATE api_tokens SET scopes_json = ? WHERE id = ?', t.scopes_json, r.id);
    }

    // Paired phones and notification subscriptions: only those the replaced copy still had.
    const phones = new Set(from(kept, 'SELECT id, secret_hash FROM phone_devices WHERE revoked_at IS NULL').map((r) => `${r.id}|${r.secret_hash}`));
    for (const d of all<Row>('SELECT id, secret_hash FROM phone_devices WHERE revoked_at IS NULL'))
      if (!phones.has(`${d.id}|${d.secret_hash}`)) {
        run('UPDATE phone_devices SET revoked_at = ? WHERE id = ?', now(), d.id);
        carried.phones++;
      }
    const subs = new Set(from(kept, 'SELECT id, endpoint FROM push_subs').map((r) => `${r.id}|${r.endpoint}`));
    for (const s of all<Row>('SELECT id, endpoint FROM push_subs'))
      if (!subs.has(`${s.id}|${s.endpoint}`)) {
        run('DELETE FROM push_subs WHERE id = ?', s.id);
        carried.subscriptions++;
      }

    // Telegram links (resident/telegram.ts keeps one per person under this key): only one the replaced copy had.
    const links = new Map(from(kept, "SELECT key, value_json FROM settings WHERE key LIKE 'resident.telegram.%'").map((r) => [r.key as string, P<Row | null>(r.value_json, null)]));
    for (const r of all<Row>("SELECT key, value_json FROM settings WHERE key LIKE 'resident.telegram.%'")) {
      const h = P<Row | null>(r.value_json, null);
      if (!h) continue;
      const t = links.get(r.key);
      if (!t || t.token !== h.token || (t.chatId ?? null) !== (h.chatId ?? null)) {
        setSetting(r.key, null);
        carried.telegram++;
      }
    }

    // Workflow web addresses: the secret each had last; one deleted since gets a new one, so its old address starts nothing.
    const hooks = new Map(from(kept, 'SELECT id, hook_token_sealed FROM routines').map((r) => [r.id as string, r.hook_token_sealed ?? null]));
    for (const r of all<Row>('SELECT id, hook_token_sealed FROM routines')) {
      if (!hooks.has(r.id)) {
        rotateHookToken(r.id);
        carried.webAddresses++;
      } else if (hooks.get(r.id) !== (r.hook_token_sealed ?? null)) {
        run('UPDATE routines SET hook_token_sealed = ? WHERE id = ?', hooks.get(r.id), r.id);
        carried.webAddresses++;
      }
    }

    // An emergency stop that is on stays on.
    const stop = P<Row | null>(from(kept, "SELECT value_json FROM settings WHERE key = 'emergency_stop'")[0]?.value_json, null);
    if (stop?.active && !getSetting<Row>('emergency_stop', { active: false })?.active) {
      setSetting('emergency_stop', stop);
      carried.emergencyStop = true;
    }

    // What features keep away themselves (restore-carry.ts): memory notes forgotten since the backup.
    for (const carry of carries) {
      try {
        carried.forgotten += carry(kept).forgotten || 0;
      } catch (e) {
        console.error('[sullam] after the restore, a feature could not keep what it took away:', (e as Error).message);
      }
    }

    // What the restore gave back, for the administrators to set again if they meant it.
    const undone: Undone[] = [];
    const now_ = new Map(all<Row>('SELECT * FROM users').map((r) => [r.id as string, r]));
    for (const [id, h] of now_) {
      const t = then.get(id);
      if (!t || h.source === 'removed') continue;
      const what: string[] = [];
      if (roles(t).join(',') !== roles(h).join(',')) what.push(`roles back to ${roles(h).join(', ') || 'none'} (were ${roles(t).join(', ') || 'none'})`);
      if (t.clearance !== h.clearance) what.push(`clearance back to ${h.clearance} (was ${t.clearance})`);
      if (!t.disabled_at && h.disabled_at) what.push('switched off again (had been switched on)');
      if (what.length) undone.push({ id, name: h.name, what });
    }
    for (const [id, t] of then) if (!now_.has(id) && t.source !== 'removed') undone.push({ id, name: t.name, what: ['joined after the backup, and is gone with it'] });

    return { carried, rolledBack: rolledBack(kept), undone, unread: false };
  } finally {
    kept.close();
  }
}

/** The entries of the replaced record that the restored one does not have. */
function rolledBack(kept: DatabaseSync): RolledBack {
  // The newest entry both records share: usually the restored copy's last one.
  const at = kept.prepare('SELECT hash FROM ledger WHERE seq = ?');
  let common = 0;
  for (const r of db.prepare('SELECT seq, hash FROM ledger ORDER BY seq DESC').iterate() as Iterable<Row>) {
    if ((at.get(r.seq) as Row | undefined)?.hash === r.hash) {
      common = Number(r.seq);
      break;
    }
  }
  const count = Number(from(kept, 'SELECT COUNT(*) AS n FROM ledger WHERE seq > ?', common)[0]?.n) || 0;
  const span = from(kept, 'SELECT MIN(at) AS since, MAX(at) AS until FROM ledger WHERE seq > ?', common)[0] || {};
  const head = from(kept, 'SELECT seq, hash FROM ledger ORDER BY seq DESC LIMIT 1')[0];
  const actions: Record<string, number> = {};
  for (const r of from(kept, 'SELECT action, COUNT(*) AS n FROM ledger WHERE seq > ? GROUP BY action ORDER BY n DESC', common)) actions[r.action] = Number(r.n);
  const entries = from(kept, 'SELECT seq, at, actor, action, summary FROM ledger WHERE seq > ? ORDER BY seq DESC LIMIT ?', common, ENTRIES_KEPT)
    .reverse()
    .map((r) => ({ seq: Number(r.seq), at: r.at, actor: r.actor ?? null, action: r.action, summary: r.summary ?? null }));
  return { count, since: count ? span.since : null, until: count ? span.until : null, head: head ? { seq: Number(head.seq), hash: head.hash } : null, actions, entries };
}

/** The record's words for what a restore kept taken away, rolled back and undid. */
export function restoreWords(a: AfterRestore): string {
  const c = a.carried;
  const n = (k: number, one: string, many = `${one}s`) => (k ? `${k} ${k === 1 ? one : many}` : '');
  const names = (w: Who[]) => w.map((p) => p.name).join(', ');
  const parts: string[] = [];
  const rb = a.rolledBack;
  if (rb?.count)
    parts.push(
      `${n(rb.count, 'activity entry', 'activity entries')} made since the backup ${rb.count === 1 ? 'was' : 'were'} rolled back (${rb.since?.slice(0, 16).replace('T', ' ')} to ${rb.until?.slice(0, 16).replace('T', ' ')} UTC; the replaced record ended at entry ${rb.head?.seq}, hash ${rb.head?.hash.slice(0, 16)}).`,
    );
  parts.push(`Everyone signs in again${c.sessions ? ` (${n(c.sessions, 'session')} ended)` : ''}.`);
  if (a.unread) parts.push('The replaced copy could not be read, so nothing else taken away since the backup could be kept away: check people, tokens and phones.');
  const away = [n(c.tokens, 'API token'), n(c.phones, 'paired phone'), n(c.subscriptions, 'notification subscription'), n(c.telegram, 'Telegram link'), n(c.webAddresses, 'workflow web address', 'workflow web addresses'), n(c.passwords, 'password')].filter(Boolean);
  if (away.length) parts.push(`Kept as they were before the restore: ${away.join(', ')}.`);
  if (c.removed.length) parts.push(`Still removed: ${names(c.removed)}.`);
  if (c.disabled.length) parts.push(`Still switched off: ${names(c.disabled)}.`);
  if (c.emergencyStop) parts.push('The emergency stop stays on.');
  if (c.forgotten) parts.push(`Still forgotten: ${n(c.forgotten, 'memory note')}.`);
  if (a.undone.length) parts.push(`Undone by the restore: ${a.undone.map((u) => `${u.name}, ${u.what.join(' and ')}`).join('; ')}.`);
  return parts.join(' ');
}
