// Shared by the MCP endpoint and the A2A endpoint: pack desks, public links and the
// "hand work to Sullam's agent" path that both protocols use.
import { config, classRank, type DataClass } from '../config.ts';
import { get, getSetting } from '../db.ts';
import { loadPack } from '../seed/pack.ts';
import { startJob } from '../agent/api.ts';
import { threadDataClasses } from '../agent/store.ts';
import { trimSlash } from '../providers/http.ts';
import type { User } from '../policy.ts';
import { getPolicy } from './store.ts';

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

export class HandoffError extends Error {}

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
}) {
  const policy = getPolicy();
  if (emergencyOn()) throw new HandoffError('Emergency stop is on in Sullam. No new agent work can start.');
  const prompt = (input.prompt || '').trim();
  if (!prompt) throw new HandoffError('Say what you need: the prompt is empty.');
  const deskId = input.deskId || null;
  if (deskId && !packDesks().some((d) => d.id === deskId)) throw new HandoffError(`Unknown desk "${deskId}". Known desks: ${packDesks().map((d) => d.id).join(', ') || 'none'}.`);
  // A conversation id the token was not given (the person's own conversation, another token's, or none at all)
  // is refused, never swapped for a new conversation.
  if (input.threadId && !ownThread(input.threadId, input.user, input.tokenId))
    throw new HandoffError(`Unknown contextId "${String(input.threadId).slice(0, 80)}": it is not a conversation this token started. Send no contextId to start a new one.`);
  let started;
  try {
    started = await startJob({
      title: (input.title || '').trim() || prompt.slice(0, 90),
      prompt: prompt.slice(0, 8000),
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
    throw new HandoffError((e as Error).message);
  }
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
  };
}
