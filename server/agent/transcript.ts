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
import { createHash } from 'node:crypto';
import { all, get, run } from '../db.ts';
import { classRank, config, type DataClass } from '../config.ts';
import type { ChatMessage } from '../providers/types.ts';
import { viewOf, type EventKind, type JobEvent } from './transcript-view.ts';
import { getTool } from './tools.ts';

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

/** What an outline keeps of a tool's input: its size and a short fingerprint (the same input twice shows the same one), never its words. */
const inputOutline = (args: unknown) => {
  const json = JSON.stringify(args ?? {});
  return { chars: json.length, hash: createHash('sha256').update(json).digest('hex').slice(0, 12) };
};

const outlineOf = (m: ChatMessage) => ({
  role: m.role,
  chars: typeof m.content === 'string' ? m.content.length : JSON.stringify(m.content).length,
  ...(m.toolCalls?.length ? { toolCalls: m.toolCalls.map((c) => ({ id: c.id, name: c.name, input: inputOutline(c.arguments) })) } : {}),
  ...(m.toolCallId ? { toolCallId: m.toolCallId, name: m.name } : {}),
  ...(m.isError ? { isError: true } : {}),
});

/** Keeps what was done (who said what, tool names, sizes) without what was read or written, nor what a tool was given. */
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

// ---- steps of old work ------------------------------------------------------------------------------
// A step's input and result go when its work is trimmed (server/resident/upkeep.ts) or when its conversation is
// deleted and the work stays (a team installation). Its title and its one-line summary stay, so the work log still
// says what was done, except where they quote the words the step was given to save, write or send (a note, a
// file's text, a message): those lines say only which tool ran.

/** Tools whose result is kept whole: the undo data of a file change. */
export const KEEP_RESULT = ['write_file', 'move_file', 'copy_file', 'trash_file'];
/** The inputs that carry words to save, write or send, rather than a name, a place or a search. */
const WORD_KEYS = new Set(['text', 'content', 'body', 'html', 'markdown', 'instructions', 'question', 'message', 'note', 'notes', 'reply', 'draft', 'why', 'description', 'summary', 'answer', 'prompt']);
const flat = (s: string) => s.replace(/\s+/g, ' ').trim();
function givenWords(args: unknown, depth = 0, under = false, out: string[] = []): string[] {
  if (depth > 4 || args == null) return out;
  if (typeof args === 'string') {
    const w = flat(args);
    if (under && w.length >= 6) out.push(w.slice(0, 24));
  } else if (Array.isArray(args)) for (const v of args) givenWords(v, depth + 1, under, out);
  else if (typeof args === 'object') for (const [k, v] of Object.entries(args)) givenWords(v, depth + 1, under || WORD_KEYS.has(k.toLowerCase()), out);
  return out;
}
const quotes = (line: string | null | undefined, words: string[]) => !!line && words.some((w) => flat(line).includes(w));
const parse = (s: string | null) => {
  try {
    return s == null ? null : JSON.parse(s);
  } catch {
    return undefined;
  }
};

/** What a step keeps once its details are cleared. */
export function trimmedStep(s: { tool: string | null; title: string; title_ar: string | null; detail: string | null; args_json: string | null; result_json: string | null }) {
  const words = givenWords(parse(s.args_json));
  const t = s.tool ? getTool(s.tool) : undefined;
  const named = quotes(s.title, words) || quotes(s.title_ar, words);
  const title = named ? t?.title.en || s.tool || 'A step' : s.title;
  const title_ar = named ? t?.title.ar || null : s.title_ar;
  // Who approved it stays; what it then said about the words does not.
  const lead = s.detail?.match(/^((Approved|Allowed)[^·]*|.+ did this step themselves)( · |$)/)?.[1]?.trim() || null;
  let detail = quotes(s.detail, words) ? lead : s.detail;
  if (detail && detail.length > 501) detail = `${detail.slice(0, 500)}…`;
  let result_json: string | null;
  if (s.tool && KEEP_RESULT.includes(s.tool)) result_json = s.result_json;
  else if (s.result_json == null) result_json = null;
  else {
    const r = parse(s.result_json);
    const summary = r && typeof r === 'object' ? r.summary : undefined;
    const said = typeof summary === 'string' ? [summary] : summary && typeof summary === 'object' ? [summary.en, summary.ar] : [];
    result_json = summary != null && !said.some((x) => quotes(x, words)) ? JSON.stringify({ summary, trimmed: 1 }) : JSON.stringify({ trimmed: 1 });
  }
  return { title, title_ar, detail, args_json: null, result_json };
}

/** Clears the details of a step (above). */
export function trimStep(id: string) {
  const s = get<any>('SELECT tool, title, title_ar, detail, args_json, result_json FROM job_steps WHERE id = ?', id);
  if (!s) return;
  const n = trimmedStep(s);
  run('UPDATE job_steps SET title = ?, title_ar = ?, detail = ?, args_json = ?, result_json = ? WHERE id = ?', n.title, n.title_ar, n.detail, n.args_json, n.result_json, id);
}

/** Clears the details of every step of finished work (a deleted conversation's, kept on a team installation). */
export const trimJobSteps = (jobId: string) => {
  for (const r of all<{ id: string }>('SELECT s.id FROM job_steps s JOIN jobs j ON j.id = s.job_id WHERE s.job_id = ? AND j.ended_at IS NOT NULL', jobId)) trimStep(r.id);
};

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
