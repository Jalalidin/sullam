// What the model was shown and what it answered, kept as a log that is only ever added to (one row per
// event). Where a working job stands after a restart is read from here (with the small control state in
// job_state); after it ends the rows stay, so the work can be replayed exactly and used to measure
// Sullam. See docs/CORE_ROADMAP.md, stage 2B.
//
// Events:
//   start   the opening of the model's view: instructions, the conversation so far, the request
//   msg     one message added to the view (the model's turn, a tool's result, a note from Sullam or the person)
//   mask    earlier tool results shortened to a one-line note (token saving)
//   compact the model was nearly full: a stretch of the view replaced by a summary (making room)
//   rewind  the app restarted: events after `to` belonged to work that was cut off and is done again
//   end     how the job ended
// The view is a pure fold over the events (viewOf). After the job ends, sensitive work keeps an outline
// only (keepTranscripts), and every transcript is cut to an outline after the step-detail days.
import { all, get, run } from '../db.ts';
import { classRank, config, type DataClass } from '../config.ts';
import type { ChatMessage } from '../providers/types.ts';
import { viewOf, type EventKind, type JobEvent } from './transcript-view.ts';

export { viewOf, type EventKind, type JobEvent };

// The table is made in store.ts, after the jobs table it adds a column to.


/** Adds one event and returns its number. */
export function appendEvent(jobId: string, kind: EventKind, turn: number | null, data: unknown): number {
  const json = JSON.stringify(data);
  const seq = (get<{ s: number | null }>('SELECT MAX(seq) AS s FROM job_events WHERE job_id = ?', jobId)?.s ?? 0) + 1;
  run('INSERT INTO job_events (job_id, seq, kind, turn, data_json, chars, at) VALUES (?,?,?,?,?,?,?)', jobId, seq, kind, turn, json, json.length, new Date().toISOString());
  return seq;
}

export const listEvents = (jobId: string): JobEvent[] =>
  all<any>('SELECT seq, kind, turn, data_json, at FROM job_events WHERE job_id = ? ORDER BY seq', jobId).map((r) => ({ seq: r.seq, kind: r.kind, turn: r.turn, data: JSON.parse(r.data_json), at: r.at }));

export const lastSeq = (jobId: string) => get<{ s: number | null }>('SELECT MAX(seq) AS s FROM job_events WHERE job_id = ?', jobId)?.s ?? 0;

export const viewAt = (jobId: string, upTo: number) => viewOf(listEvents(jobId), upTo);

/** After a restart: what was added after the last saved point is set aside, and the log says so. */
export function rewind(jobId: string, to: number) {
  if (lastSeq(jobId) > to) appendEvent(jobId, 'rewind', null, { to });
}

// ---- after the job ----------------------------------------------------------------------------------

const outlineOf = (m: ChatMessage) => ({
  role: m.role,
  chars: typeof m.content === 'string' ? m.content.length : JSON.stringify(m.content).length,
  ...(m.toolCalls?.length ? { toolCalls: m.toolCalls.map((c) => ({ id: c.id, name: c.name, arguments: c.arguments })) } : {}),
  ...(m.toolCallId ? { toolCallId: m.toolCallId, name: m.name } : {}),
  ...(m.isError ? { isError: true } : {}),
});

/** Keeps what was done (who said what, tool names and their input, sizes) without what was read or written. */
export function reduceToOutline(jobId: string) {
  for (const e of listEvents(jobId)) {
    let data: any = null;
    if (e.kind === 'start') data = { userAt: e.data.userAt, messages: (e.data.messages as ChatMessage[]).map(outlineOf), outline: true };
    else if (e.kind === 'msg') data = { ...outlineOf(e.data), outline: true };
    else if (e.kind === 'end') data = { status: e.data.status, outline: true };
    else if (e.kind === 'compact') data = { from: e.data.from, to: e.data.to, userAt: e.data.userAt, replacement: (e.data.replacement as ChatMessage[]).map(outlineOf), outline: true };
    if (data) {
      const json = JSON.stringify(data);
      run('UPDATE job_events SET data_json = ?, chars = ? WHERE job_id = ? AND seq = ?', json, json.length, jobId, e.seq);
    }
  }
  run("UPDATE jobs SET events_kept = 'outline' WHERE id = ?", jobId);
}

/**
 * The job ended. The log says how; then, by the installation's rule, the full record stays (work up to
 * Internal, or everything), becomes an outline (Confidential and above), or goes (none).
 */
export function endEvents(jobId: string, status: string, dataClass: DataClass, final?: string | null) {
  if (!lastSeq(jobId)) return;
  appendEvent(jobId, 'end', null, { status, ...(final ? { final } : {}) });
  const keep = config.agentLoop.keepTranscripts;
  if (keep === 'none') {
    run('DELETE FROM job_events WHERE job_id = ?', jobId);
    run("UPDATE jobs SET events_kept = 'none' WHERE id = ?", jobId);
  } else if (keep === 'internal' && classRank(dataClass) >= classRank('confidential')) reduceToOutline(jobId);
  else run("UPDATE jobs SET events_kept = 'full' WHERE id = ?", jobId);
}

/** Full records of work that ended before `before` become outlines (with the step details, after 30 days). */
export function trimEvents(before: string): number {
  let n = 0;
  for (let round = 0; round < 200; round++) {
    const ids = all<{ id: string }>("SELECT id FROM jobs WHERE events_kept = 'full' AND ended_at IS NOT NULL AND ended_at < ? LIMIT 100", before);
    if (!ids.length) break;
    for (const j of ids) reduceToOutline(j.id);
    n += ids.length;
  }
  return n;
}

export const dropEvents = (jobId: string) => run('DELETE FROM job_events WHERE job_id = ?', jobId);
