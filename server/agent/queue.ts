// Messages a person sends while Sullam is still working in the conversation. They wait here, on the
// server (not in the browser tab), until the work reaches its next step (mode 'steer': the words join
// the work in hand) or ends (mode 'after': they start the next piece of work). 'now' is "Stop and send
// now": the work in hand is stopped and this message goes first. A conversation never has two pieces
// of work at once (harness.ts, startChatJob). 'held': the work stopped or failed before reaching it, so it
// waits for the person to send it or take it back. See docs/CORE_ROADMAP.md, stage 2A.
import { all, get, registerMigration, run, uid } from '../db.ts';
import type { StartJobInput } from './api.ts';

registerMigration(
  '144_thread_queue',
  `CREATE TABLE thread_queue (id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, user_id TEXT NOT NULL, mode TEXT NOT NULL, input_json TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'waiting', job_id TEXT, created_at TEXT NOT NULL, settled_at TEXT);
CREATE INDEX thread_queue_open ON thread_queue(thread_id, status, created_at);`,
);

export type QueueMode = 'steer' | 'after' | 'now' | 'held';
export type QueueStatus = 'waiting' | 'steered' | 'started' | 'withdrawn';

export interface QueueRow {
  id: string;
  thread_id: string;
  user_id: string;
  mode: QueueMode;
  input: StartJobInput;
  status: QueueStatus;
  job_id: string | null;
  created_at: string;
  settled_at: string | null;
}

/** What the conversation page shows for a waiting message. */
export interface QueueItem {
  id: string;
  mode: QueueMode;
  text: string;
  files: number;
  created_at: string;
}

/** At most this many messages wait in one conversation. */
export const QUEUE_MAX = 5;

const read = (r: any): QueueRow => ({ ...r, input: JSON.parse(r.input_json) });

export function enqueue(threadId: string, userId: string, mode: QueueMode, input: StartJobInput): QueueRow {
  const id = uid('q_');
  run('INSERT INTO thread_queue (id, thread_id, user_id, mode, input_json, created_at) VALUES (?,?,?,?,?,?)', id, threadId, userId, mode, JSON.stringify(input), new Date().toISOString());
  return getQueued(id)!;
}

export const getQueued = (id: string): QueueRow | undefined => {
  const r = get<any>('SELECT * FROM thread_queue WHERE id = ?', id);
  return r ? read(r) : undefined;
};

/** Waiting messages in the order they go: "send now" first, then as they were sent. */
export const waiting = (threadId: string): QueueRow[] =>
  all<any>("SELECT * FROM thread_queue WHERE thread_id = ? AND status = 'waiting' ORDER BY CASE mode WHEN 'now' THEN 0 ELSE 1 END, created_at, rowid", threadId).map(read);

export const settle = (id: string, status: Exclude<QueueStatus, 'waiting'>, jobId: string | null = null) =>
  run("UPDATE thread_queue SET status = ?, job_id = COALESCE(?, job_id), settled_at = ? WHERE id = ? AND status = 'waiting'", status, jobId, new Date().toISOString(), id);

export const setMode = (id: string, mode: QueueMode) => run("UPDATE thread_queue SET mode = ? WHERE id = ? AND status = 'waiting'", mode, id);

/**
 * The work in a conversation stopped or failed: what the person sent meanwhile is held, not started on
 * its own. Not after "Stop and send now" (the rest follow that message as planned), and not what other
 * programs sent. Returns how many were held.
 */
export function holdWaiting(threadId: string) {
  const items = waiting(threadId);
  if (items.some((q) => q.mode === 'now')) return 0;
  let n = 0;
  for (const q of items)
    if (q.mode !== 'held' && (!q.input.origin || q.input.origin === 'chat')) {
      setMode(q.id, 'held');
      n++;
    }
  return n;
}

/** Conversations with messages still waiting (looked at once the app has started). */
export const threadsWaiting = () => all<{ thread_id: string; newest: string }>("SELECT thread_id, MAX(created_at) AS newest FROM thread_queue WHERE status = 'waiting' GROUP BY thread_id");

export const queueView = (threadId: string): QueueItem[] =>
  waiting(threadId).map((q) => ({ id: q.id, mode: q.mode, text: (q.input.display || q.input.prompt || '').slice(0, 600), files: q.input.attachments?.length || 0, created_at: q.created_at }));

/** A message waiting with only words: such messages, one after another, go together as one. */
export const wordsOnly = (q: QueueRow) =>
  !q.input.attachments?.length && !q.input.mandate?.skills?.length && !q.input.secondOpinion && !q.input.continueOf && !q.input.editOf && !q.input.mandate?.web && !q.input.mandate?.spoken;

export const dropThreadQueue = (threadIds: string[]) => {
  if (threadIds.length) run(`DELETE FROM thread_queue WHERE thread_id IN (${threadIds.map(() => '?').join(',')})`, ...threadIds);
};
