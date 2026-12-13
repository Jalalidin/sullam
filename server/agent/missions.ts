// Missions: long work (server/resident/long.ts) that the person asked for in a chat and that carries on by
// itself under written terms. The model drafts the terms from the person's request; Sullam's code holds every
// part of the mission to them, and they can only narrow what may happen, never widen it:
//
//   sites      the only sites the browser may act on (reading stays open)
//   may        which kinds of outside step the second check may allow in the person's place (send, upload,
//              grant); a kind left out goes to the person. Paying, signing in, deleting, giving someone access
//              and approving or merging are the person's own whatever the terms say (server/agent/words.ts).
//   perDay     the most steps that send in one day, counted here, not by the model
//   doneWhen   what "finished" means, for the check that judges a claim of being finished
//
// At "Act and report" a step that would wait for the person is parked instead: written down for them, and
// the mission goes on with the rest. The person's own words, kept when the mission started, are what the
// second check judges each step against (server/agent/reviewer.ts).
//
// This file holds the rules; the missions themselves are stored with long work, which registers itself here.
import * as S from './store.ts';

export type MayKind = 'send' | 'upload' | 'grant';
export const MAY_KINDS: MayKind[] = ['send', 'upload', 'grant'];

export interface MissionTerms {
  doneWhen: string[];
  sites: string[];
  may: MayKind[];
  perDay: number | null;
}

export interface Parked {
  what: string;
  why: string;
  site?: string | null;
  jobId?: string | null;
  at: string;
}

export interface Mission {
  id: string;
  userId: string;
  title: string;
  /** The person's own messages from the chat it started in. */
  words: string[];
  terms: MissionTerms;
  /** The level it was started at: "act" only when the person's own chat was at "Act and report". */
  level: 'act' | 'draft';
}

interface Source {
  /** A mission that is still running or waiting, or null. */
  get(id: string): Mission | null;
  /** Whether this long work is a mission at all, running or ended. */
  isMission(id: string): boolean;
  park(id: string, item: Omit<Parked, 'at'>): void;
  /** Steps that sent something today. */
  sentToday(id: string): number;
  countSent(id: string): void;
}
let source: Source | null = null;
export const setMissionSource = (s: Source | null) => void (source = s);

/** The mission a job is part of: only a part of long work that is a mission, and only its owner's. */
export function missionOf(job: { user_id: string; mandate?: any } | null | undefined): Mission | null {
  const id = job?.mandate?.long?.id;
  if (!id || !source) return null;
  try {
    const m = source.get(String(id));
    return m && m.userId === job!.user_id ? m : null;
  } catch {
    return null;
  }
}
export const missionOfJob = (jobId: string | null | undefined) => (jobId ? missionOf(S.getJob(jobId)) : null);
/** The mission a job was part of, its id, whether or not it still runs, or null. */
export function missionIdOfJob(jobId: string | null | undefined): string | null {
  const job = jobId ? S.getJob(jobId) : null;
  const id = job?.mandate?.long?.id;
  try {
    return id && source?.isMission(String(id)) ? String(id) : null;
  } catch {
    return null;
  }
}
/** Whether a mission is still running or waiting (not stopped, finished or out of time). */
export const missionLive = (id: string) => {
  try {
    return !!source?.get(id);
  } catch {
    return false;
  }
};

/** Writes a step down for the person instead of waiting for them. */
export function parkFor(m: Mission, item: Omit<Parked, 'at'>) {
  source?.park(m.id, item);
}
export const sentToday = (m: Mission) => source?.sentToday(m.id) ?? 0;
export const countSent = (m: Mission) => source?.countSent(m.id);

// ---- the terms ----------------------------------------------------------------------------------------
const clean = (s: unknown, n: number) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
const HOST = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

/** A site as the terms keep it: the host alone, lower case, without "www.". Null when it is not one. */
export function siteOf(raw: unknown): string | null {
  let s = String(raw ?? '').trim().toLowerCase();
  if (!s) return null;
  try {
    if (/^[a-z][a-z0-9+.-]*:\/\//.test(s)) s = new URL(s).hostname;
  } catch {
    return null;
  }
  s = s.replace(/\/.*$/, '').replace(/:\d+$/, '').replace(/^www\./, '').replace(/\.$/, '');
  return HOST.test(s) ? s : null;
}

/** Reads terms as the model wrote them. What cannot be read is left out, which only narrows further. */
export function readTerms(a: any): MissionTerms {
  const list = (v: unknown) => (Array.isArray(v) ? v : typeof v === 'string' && v.trim() ? [v] : []);
  const doneWhen = list(a?.done_when ?? a?.doneWhen).map((x) => clean(x, 200)).filter(Boolean).slice(0, 8);
  const sites = [...new Set(list(a?.sites).map(siteOf).filter((x): x is string => !!x))].slice(0, 12);
  const may = [...new Set(list(a?.may).map((x) => clean(x, 12).toLowerCase()))].filter((x): x is MayKind => (MAY_KINDS as string[]).includes(x));
  const n = Math.round(Number(a?.per_day ?? a?.perDay));
  return { doneWhen, sites, may, perDay: Number.isFinite(n) && n >= 1 ? Math.min(50, n) : null };
}

/** Whether a host is one of the mission's sites (a sub-domain of one counts). No sites listed: any. */
export function siteAllowed(t: MissionTerms, host: string) {
  if (!t.sites.length) return true;
  const h = siteOf(host);
  return !!h && t.sites.some((s) => h === s || h.endsWith(`.${s}`));
}

const KIND_WORDS: Record<MayKind, string> = { send: 'send or submit (forms, applications, messages)', upload: 'upload a file', grant: 'accept terms or let an app into an account' };
/** What no terms let the second check allow (server/agent/words.ts, server/browser/tools.ts CHECKABLE). */
const PERSON_OWN = 'Always the person’s own: pay, sign in, delete, give someone access, approve or merge';
/** The terms in plain lines, for the model, the second check and the person. */
export function termsLines(t: MissionTerms): string[] {
  return [
    t.doneWhen.length ? `Done when: ${t.doneWhen.join('; ')}` : 'Done when: what the person asked for is met',
    t.sites.length ? `Acts only on: ${t.sites.join(', ')} (reading other pages is fine)` : 'Acts on: any site the person’s request calls for',
    t.may.length ? `The second check may allow: ${t.may.map((k) => KIND_WORDS[k]).join('; ')}` : 'The second check may allow nothing outside: every step that sends, uploads or accepts is left to the person',
    t.perDay ? `At most ${t.perDay} step${t.perDay === 1 ? '' : 's'} that send${t.perDay === 1 ? 's' : ''} a day` : 'No daily limit beyond the work itself',
    PERSON_OWN,
  ];
}

/**
 * What kind of outside step a call is, for the terms: what the browser said it would do (its own reading of the
 * button), else "send" for anything that reaches outside. `ownKind`: the tool sets riskyKind itself (the browser's
 * acting tools, in their fix); from any other tool riskyKind is only the model's word, so it is not believed.
 */
export function stepKind(args: any, outside: boolean, ownKind: boolean): MayKind | null {
  const k = ownKind ? args?.riskyKind : null;
  if (k === 'send' || k === 'upload' || k === 'grant') return k;
  return outside ? 'send' : null;
}

export const parkedText = (why: string) => `Parked for the person: ${why} It is written down for them, and nobody waits on it. Do not try it another way. Carry on with the rest of the mission, and note it in save_progress.`;
