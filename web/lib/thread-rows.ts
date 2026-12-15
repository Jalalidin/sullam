// The sidebar's lists, kept up to date one line at a time. The server says when a conversation's line
// changes (thread.row: a message, a title, a pin, work that started or ended); the line is put in place
// here, in the order the server lists them (pinned first, then newest), instead of loading both lists
// again. The lists last drawn are kept on this device, so the sidebar shows them at once on opening.

export interface RowLike {
  id: string;
  title: string;
  pinned: number;
  updated_at: string;
  kind?: string;
  archived?: number;
  project_id?: string | null;
}

/** Which conversations a list holds, and how many it shows (as the server's query for it). */
export interface ListRule {
  kinds: string[];
  /** Only chats that are not in a project (they are listed under their project). */
  loose?: boolean;
  limit: number;
}
export const HISTORY: ListRule = { kinds: ['chat', 'branch', 'meeting'], loose: true, limit: 80 };
export const TASK_LIST = (limit: number): ListRule => ({ kinds: ['task'], limit });

export const belongs = (row: RowLike, rule: ListRule) => !row.archived && rule.kinds.includes(row.kind || 'chat') && !(rule.loose && row.project_id);

/** Pinned first, then the most recently changed (ORDER BY pinned DESC, updated_at DESC). */
const before = (a: RowLike, b: RowLike) => (a.pinned ? 1 : 0) - (b.pinned ? 1 : 0) || (a.updated_at > b.updated_at ? 1 : a.updated_at < b.updated_at ? -1 : 0);

/**
 * Puts one changed line into a list. `short`: a line left a full list, so one the list did not hold may
 * now belong in it (the caller loads the list again for that).
 */
export function patchRows<T extends RowLike>(list: T[], row: RowLike, rule: ListRule): { list: T[]; short: boolean } {
  const i = list.findIndex((x) => x.id === row.id);
  const had = i >= 0 ? list[i] : null;
  const rest = i >= 0 ? [...list.slice(0, i), ...list.slice(i + 1)] : list.slice();
  if (!belongs(row, rule)) return had ? { list: rest, short: list.length >= rule.limit } : { list, short: false };
  const next = { ...(had || {}), ...row } as T;
  let at = rest.findIndex((x) => before(next, x) > 0);
  if (at < 0) at = rest.length;
  // Further down than a full list goes: the server would not list it either.
  if (at >= rule.limit) return had ? { list: rest, short: true } : { list, short: false };
  rest.splice(at, 0, next);
  return { list: rest.slice(0, rule.limit), short: false };
}

/** A conversation deleted for good leaves every list. */
export function dropRow<T extends RowLike>(list: T[], id: string, rule: ListRule): { list: T[]; short: boolean } {
  const next = list.filter((x) => x.id !== id);
  return next.length === list.length ? { list, short: false } : { list: next, short: list.length >= rule.limit };
}

// ---- the lists last drawn, kept on this device --------------------------------------------------------
const PREFIX = 'sullam.sidebar.';

export function readLists<T>(userId: string | null | undefined): T | null {
  if (!userId) return null;
  try {
    const v = JSON.parse(localStorage.getItem(PREFIX + userId) || 'null');
    return v && typeof v === 'object' ? (v as T) : null;
  } catch {
    return null;
  }
}

export function keepLists(userId: string | null | undefined, lists: unknown) {
  if (!userId) return;
  try {
    localStorage.setItem(PREFIX + userId, JSON.stringify(lists));
  } catch {
    /* storage is full or blocked: the sidebar simply waits for its first load next time */
  }
}

/** Signing out: the titles of this person's chats do not stay behind on the device. */
export function forgetLists() {
  try {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const k = localStorage.key(i);
      if (k?.startsWith(PREFIX)) localStorage.removeItem(k);
    }
  } catch {
    /* nothing kept */
  }
}
