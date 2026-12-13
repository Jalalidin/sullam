// Shared by the MCP endpoint and the A2A endpoint: pack desks, public links and the
// "hand work to Sullam's agent" path that both protocols use.
import { config, classRank, type DataClass } from '../config.ts';
import { all, get, getSetting, registerMigration, run } from '../db.ts';
import { loadPack } from '../seed/pack.ts';
import { startJob } from '../agent/api.ts';
import { threadDataClasses } from '../agent/store.ts';
import { trimSlash } from '../providers/http.ts';
import type { User } from '../policy.ts';
import { getPolicy } from './store.ts';
import { looksTechnical } from '../errors.ts';
import crypto from 'node:crypto';

export const publicBase = () => trimSlash(config.server.publicUrl);
export const tenantName = () => getSetting<any>('tenant', config.tenant)?.name || config.tenant.name;
export const emergencyOn = () => !!getSetting<any>('emergency_stop', { active: false })?.active;

export interface PackDesk {
  id: string;
  name: { en: string; ar?: string };
  description?: { en: string; ar?: string };
  module?: string;
  tasks?: { id: string; name: { en: string; ar?: string }; description?: { en: string; ar?: string }; rung?: string }[];
  starters?: { en: string; ar?: string }[];
}

let desks: PackDesk[] | null = null;
/** Desks from the client pack. Read once; the desks feature may not be installed. */
export function packDesks(): PackDesk[] {
  if (!desks) {
    try {
      desks = (loadPack(config.packDir).desks || []).filter((d: any) => d?.id && d?.name);
    } catch {
      desks = [];
    }
  }
  return desks!;
}
export const clearDeskCache = () => {
  desks = null;
};

export const jobLink = (jobId: string, threadId?: string | null) => (threadId ? `${publicBase()}/#/chat/${threadId}` : `${publicBase()}/#/activity?job=${jobId}`);

export interface JobView {
  id: string;
  threadId: string | null;
  title: string;
  status: string;
  dataClass: DataClass;
  answer: string | null;
  error: string | null;
  createdAt: string;
  endedAt: string | null;
  link: string;
  withheld: boolean;
}

const FINAL = new Set(['done', 'failed', 'stopped']);
export const isFinal = (status: string) => FINAL.has(status);

/**
 * Work an outside agent started with this token: handOff writes the token's id into the job's mandate. The
 * person's own work in Sullam, and work another token started, are not the agent's to read or continue.
 */
function byToken(j: { origin?: string; mandate_json?: string | null } | undefined, tokenId: string) {
  if (!j || (j.origin !== 'mcp' && j.origin !== 'a2a')) return false;
  try {
    return JSON.parse(j.mandate_json || '{}')?.token === tokenId;
  } catch {
    return false;
  }
}

/**
 * A job this token started for the person behind it. Answers above the exposure ceiling stay in Sullam,
 * and so does one whose conversation holds anything above it: a later turn can draw on all of it.
 */
export function ownJob(jobId: string, user: User, tokenId: string): JobView | null {
  let j: any;
  try {
    j = get<any>('SELECT * FROM jobs WHERE id = ? AND user_id = ?', jobId, user.id);
  } catch {
    return null; // the agent feature is not installed
  }
  if (!byToken(j, tokenId)) return null;
  const classes = [(j.data_class || 'internal') as DataClass, ...((j.thread_id ? threadDataClasses(j.thread_id) : []) as DataClass[])];
  const dataClass = classes.reduce((top, c) => (classRank(c) > classRank(top) ? c : top));
  const withheld = classRank(dataClass) > classRank(getPolicy().maxClass);
  return {
    id: j.id,
    threadId: j.thread_id || null,
    title: j.title,
    status: j.status,
    dataClass,
    answer: withheld ? null : j.final_text || null,
    error: j.error || null,
    createdAt: j.created_at,
    endedAt: j.ended_at || null,
    link: jobLink(j.id, j.thread_id),
    withheld,
  };
}

/**
 * Browsers may call /mcp and /a2a only from Sullam's own origin (the DNS-rebinding guard from the MCP spec).
 * An agent calling from a program sends no Origin.
 */
export function originOk(origin: string | undefined | null, requestUrl: string) {
  if (!origin) return true;
  try {
    const o = new URL(origin).origin;
    return o === new URL(publicBase()).origin || o === new URL(requestUrl).origin;
  } catch {
    return false;
  }
}

export class HandoffError extends Error {
  constructor(
    message: string,
    /** For the caller's program: the limit and what was received, say. */
    public data?: Record<string, unknown>,
  ) {
    super(message);
  }
}

/** The most an outside agent's request may hold, in characters (#821). More is refused, never cut. */
export const PROMPT_LIMIT = 8000;
const n = (x: number) => x.toLocaleString('en');

/**
 * A failure inside Sullam, as opposed to a sentence written for the caller ("you already have 3 jobs working",
 * "unknown desk"): a database or system error (by its code), a runtime error (by its class), or text that
 * reads as technical. An outside agent never sees its text (internalError).
 */
export function insideFailure(e: unknown): boolean {
  const x = e as { name?: unknown; code?: unknown; message?: unknown } | null;
  const name = String(x?.name ?? '');
  return /^(?:ERR_|SQLITE)/.test(String(x?.code ?? '')) || (!!name && name !== 'Error') || looksTechnical(String(x?.message ?? e ?? ''));
}

/** What an outside agent is told about a failure inside Sullam: a reference to quote. The failure itself goes to the server log under that reference. */
export function internalError(e: unknown, where: string): string {
  const ref = crypto.randomUUID().replace(/-/g, '').slice(0, 8);
  console.error(`[sullam] ${where}: internal error, reference ${ref}:`, e);
  return `Internal error in Sullam (reference ${ref}). The administrator can find it in the server log.`;
}

/** The A2A states a task list may be narrowed to, as Sullam's job statuses (anything else is working). */
const STATES: Record<string, string[] | 'working'> = {
  completed: ['done'],
  failed: ['failed'],
  canceled: ['stopped'],
  submitted: ['queued'],
  // Waiting for a person in Sullam (an approval or a question): the caller cannot give that input itself.
  'input-required': ['waiting'],
  input_required: ['waiting'],
  working: 'working',
};

/**
 * One page of the work this token handed in over one protocol, newest first: an outside agent finds a task
 * again. `after` is the page token Sullam gave with the previous page; an unknown one is refused.
 */
export function tokenJobs(user: User, tokenId: string, origin: 'mcp' | 'a2a', o: { contextId?: string | null; state?: string | null; size: number; after?: string | null }) {
  const where = ["user_id = ?", 'origin = ?', "json_extract(mandate_json, '$.token') = ?"];
  const args: any[] = [user.id, origin, tokenId];
  if (o.contextId) where.push('thread_id = ?'), args.push(o.contextId);
  const st = o.state ? STATES[o.state.toLowerCase().replace(/^task_state_/, '').replace('cancelled', 'canceled')] : undefined;
  if (o.state && !st) throw new HandoffError(`Unknown status "${o.state.slice(0, 40)}".`);
  if (st === 'working') where.push("status NOT IN ('done','failed','stopped','queued','waiting')");
  else if (st) where.push(`status IN (${st.map(() => '?').join(',')})`), args.push(...st);
  let total = 0;
  let rows: { id: string; created_at: string; rowid: number }[] = [];
  try {
    total = get<{ n: number }>(`SELECT COUNT(*) AS n FROM jobs WHERE ${where.join(' AND ')}`, ...args)?.n || 0;
    const page = [...where];
    const pageArgs = [...args];
    if (o.after) {
      let at: [string, number];
      try {
        at = JSON.parse(Buffer.from(o.after, 'base64url').toString('utf8'));
        if (typeof at?.[0] !== 'string' || !Number.isInteger(at?.[1])) throw new Error('bad');
      } catch {
        throw new HandoffError('Unknown pageToken: send the nextPageToken Sullam gave, or none for the first page.');
      }
      page.push('(created_at < ? OR (created_at = ? AND rowid < ?))');
      pageArgs.push(at[0], at[0], at[1]);
    }
    rows = all<any>(`SELECT id, created_at, rowid FROM jobs WHERE ${page.join(' AND ')} ORDER BY created_at DESC, rowid DESC LIMIT ?`, ...pageArgs, o.size + 1);
  } catch (e) {
    if (e instanceof HandoffError || !/no such table/i.test(String((e as Error)?.message))) throw e;
    return { jobs: [] as JobView[], total: 0, next: '' }; // the agent feature is not installed
  }
  const more = rows.length > o.size;
  const shown = rows.slice(0, o.size);
  const last = shown[shown.length - 1];
  return {
    jobs: shown.map((r) => ownJob(r.id, user, tokenId)).filter((v): v is JobView => !!v),
    total,
    next: more && last ? Buffer.from(JSON.stringify([last.created_at, last.rowid])).toString('base64url') : '',
  };
}

/** True when this token started the conversation (its first work), so the outside agent may continue it. */
export function ownThread(threadId: string | null | undefined, user: User, tokenId: string): boolean {
  if (!threadId) return false;
  try {
    return byToken(get<any>('SELECT origin, mandate_json FROM jobs WHERE thread_id = ? AND user_id = ? ORDER BY created_at, rowid LIMIT 1', threadId, user.id), tokenId);
  } catch {
    return false;
  }
}

/** Starts an agent job for the token's person at the exposure rung and waits up to waitMs. */
// ---- a request sent again (#83) ----------------------------------------------------------------------
// An outside agent that stopped waiting sends the same request again. Its own id for the request (A2A's
// messageId, MCP start_job's request_id) names it for a day, per token: sent again, it is answered with the
// job it started, and nothing new starts.
registerMigration(
  '319_outside_requests',
  `
CREATE TABLE IF NOT EXISTS outside_requests (
  token_id TEXT NOT NULL, request_key TEXT NOT NULL, fingerprint TEXT NOT NULL, job_id TEXT, created_at TEXT NOT NULL,
  PRIMARY KEY (token_id, request_key)
);
CREATE INDEX IF NOT EXISTS outside_requests_at ON outside_requests(created_at);
`,
);
/** How long an outside agent's id names its request. */
const REPEAT_MS = 24 * 3600_000;
const KEY_MAX = 200;
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms).unref?.());

/**
 * The job an earlier request with this id started, or null once this request has claimed the id (then the
 * caller starts the work and fills the job in). The same id with other words is refused; an id another request
 * is still starting is waited for, a little.
 */
async function earlierJob(input: { user: User; tokenId: string }, key: string, keyName: string, fingerprint: string): Promise<JobView | null> {
  run('DELETE FROM outside_requests WHERE created_at < ?', new Date(Date.now() - REPEAT_MS).toISOString());
  for (let tries = 0; ; tries++) {
    const made = run('INSERT OR IGNORE INTO outside_requests (token_id, request_key, fingerprint, job_id, created_at) VALUES (?, ?, ?, NULL, ?)', input.tokenId, key, fingerprint, new Date().toISOString());
    if (Number(made.changes) > 0) return null;
    const row = get<{ fingerprint: string; job_id: string | null }>('SELECT fingerprint, job_id FROM outside_requests WHERE token_id = ? AND request_key = ?', input.tokenId, key);
    if (!row) continue; // the request that held it failed to start: this one may
    if (row.fingerprint !== fingerprint)
      throw new HandoffError(`${keyName} "${key}" was already used for a different message in the last 24 hours, so nothing was started. Use a new ${keyName} for new work.`);
    if (row.job_id) {
      const view = ownJob(row.job_id, input.user, input.tokenId);
      if (view) return view;
      run('DELETE FROM outside_requests WHERE token_id = ? AND request_key = ?', input.tokenId, key); // its job is gone
      continue;
    }
    if (tries >= 40) throw new HandoffError(`The request with ${keyName} "${key}" is still being started in Sullam. Send it again in a moment.`);
    await pause(250);
  }
}

export async function handOff(input: {
  user: User;
  prompt: string;
  title?: string;
  deskId?: string | null;
  threadId?: string | null;
  origin: 'mcp' | 'a2a';
  tokenName: string;
  tokenId: string;
  waitMs: number;
  /** The caller's own id for this request (A2A messageId, MCP request_id), and what it is called. */
  requestKey?: unknown;
  requestKeyName?: string;
}) {
  const policy = getPolicy();
  if (emergencyOn()) throw new HandoffError('Emergency stop is on in Sullam. No new agent work can start.');
  const prompt = (input.prompt || '').trim();
  if (!prompt) throw new HandoffError('Say what you need: the prompt is empty.');
  if (prompt.length > PROMPT_LIMIT)
    throw new HandoffError(`The request is ${n(prompt.length)} characters long; Sullam takes at most ${n(PROMPT_LIMIT)}, so nothing was started. Send a shorter request, or split it.`, {
      limit: PROMPT_LIMIT,
      received: prompt.length,
    });
  const deskId = input.deskId || null;
  if (deskId && !packDesks().some((d) => d.id === deskId)) throw new HandoffError(`Unknown desk "${deskId}". Known desks: ${packDesks().map((d) => d.id).join(', ') || 'none'}.`);
  // A conversation id the token was not given (the person's own conversation, another token's, or none at all)
  // is refused, never swapped for a new conversation.
  if (input.threadId && !ownThread(input.threadId, input.user, input.tokenId))
    throw new HandoffError(`Unknown contextId "${String(input.threadId).slice(0, 80)}": it is not a conversation this token started. Send no contextId to start a new one.`);
  const key = input.requestKey == null ? '' : String(input.requestKey).trim().slice(0, KEY_MAX);
  if (key) {
    const fingerprint = crypto.createHash('sha256').update(JSON.stringify([prompt, deskId, input.threadId || null])).digest('hex');
    const before = await earlierJob(input, key, input.requestKeyName || 'request id', fingerprint);
    if (before) {
      // Sent again: the job it started, waited for as the first request was.
      let view = before;
      const until = Date.now() + Math.max(0, input.waitMs);
      while (!isFinal(view.status) && Date.now() < until) {
        await pause(Math.min(250, until - Date.now()));
        view = ownJob(before.id, input.user, input.tokenId) || view;
      }
      return { jobId: view.id, threadId: view.threadId, link: view.link, status: view.status, answer: view.answer, withheld: view.withheld, dataClass: view.dataClass, repeat: true, requestKey: key };
    }
  }
  let started;
  try {
    started = await startJob({
      title: (input.title || '').trim() || prompt.slice(0, 90),
      prompt,
      userId: input.user.id,
      deskId,
      threadId: input.threadId || null,
      origin: input.origin,
      background: true,
      mandate: { rung: policy.rung, note: `Started by an outside agent via ${input.origin.toUpperCase()} (token "${input.tokenName}").`, token: input.tokenId },
      // The request is an outside agent's words: outside text from the first step, so no standing
      // permission of the person's covers a step that needs an OK, and the card says who sent it.
      outside: [`an outside agent (token "${input.tokenName}")`],
    });
  } catch (e) {
    // Nothing started: the id is free again.
    if (key) run('DELETE FROM outside_requests WHERE token_id = ? AND request_key = ? AND job_id IS NULL', input.tokenId, key);
    // A sentence for the caller passes; a failure inside Sullam is answered by the endpoint with a reference.
    if (insideFailure(e)) throw e;
    throw new HandoffError((e as Error).message);
  }
  if (key) run('UPDATE outside_requests SET job_id = ? WHERE token_id = ? AND request_key = ?', started.jobId, input.tokenId, key);
  // Never leave an unhandled rejection behind when we stop waiting.
  const done = started.done.catch(() => null);
  if (input.waitMs > 0) await Promise.race([done, new Promise((r) => setTimeout(r, input.waitMs).unref?.())]);
  const view = ownJob(started.jobId, input.user, input.tokenId);
  return {
    jobId: started.jobId,
    threadId: started.threadId || null,
    link: jobLink(started.jobId, started.threadId),
    status: view?.status || 'running',
    answer: view?.answer ?? null,
    withheld: view?.withheld ?? false,
    dataClass: view?.dataClass,
    repeat: false,
    requestKey: key || null,
  };
}
