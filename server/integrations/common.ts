// Shared by the MCP endpoint and the A2A endpoint: pack desks, public links and the
// "hand work to Sullam's agent" path that both protocols use.
import { config, classRank, type DataClass } from '../config.ts';
import { get, getSetting } from '../db.ts';
import { loadPack } from '../seed/pack.ts';
import { startJob } from '../agent/api.ts';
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

/** A job the person behind the token started. Answers above the exposure ceiling stay in Sullam. */
export function ownJob(jobId: string, user: User): JobView | null {
  let j: any;
  try {
    j = get<any>('SELECT * FROM jobs WHERE id = ? AND user_id = ?', jobId, user.id);
  } catch {
    return null; // the agent feature is not installed
  }
  if (!j) return null;
  const dataClass = (j.data_class || 'internal') as DataClass;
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

/** True when the thread belongs to this person (so an outside agent may continue it). */
export function ownThread(threadId: string | null | undefined, user: User): boolean {
  if (!threadId) return false;
  try {
    return !!get<any>('SELECT 1 AS ok FROM jobs WHERE thread_id = ? AND user_id = ? LIMIT 1', threadId, user.id);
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
  waitMs: number;
}) {
  const policy = getPolicy();
  if (emergencyOn()) throw new HandoffError('Emergency stop is on in Sullam. No new agent work can start.');
  const prompt = (input.prompt || '').trim();
  if (!prompt) throw new HandoffError('Say what you need: the prompt is empty.');
  const deskId = input.deskId || null;
  if (deskId && !packDesks().some((d) => d.id === deskId)) throw new HandoffError(`Unknown desk "${deskId}". Known desks: ${packDesks().map((d) => d.id).join(', ') || 'none'}.`);
  let started;
  try {
    started = await startJob({
      title: (input.title || '').trim() || prompt.slice(0, 90),
      prompt: prompt.slice(0, 8000),
      userId: input.user.id,
      deskId,
      threadId: ownThread(input.threadId, input.user) ? input.threadId : null,
      origin: input.origin,
      background: true,
      mandate: { rung: policy.rung, note: `Started by an outside agent via ${input.origin.toUpperCase()} (token "${input.tokenName}").` },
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
  const view = ownJob(started.jobId, input.user);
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
