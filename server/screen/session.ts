// One screen session at a time (stage 14): Sullam may see and use one app, for one task, while the person
// watches. It begins when the person allows the app (screen_read's approval card) and ends with the task,
// after 15 minutes without a step or 30 in all, when the screen locks, or when the person presses Esc or
// Stop (the app's small always-on-top panel, Settings, or stopping the task from the phone). While it
// lasts the app shows that panel ("Sullam is using Numbers"); the server tells it over the parent port.
import { getJob } from '../agent/store.ts';
import { record } from '../ledger.ts';
import { mac } from '../mac/helper.ts';
import { onApp, toApp } from '../parent.ts';

export interface Item {
  path: string;
  role: string;
  label: string;
  value?: string;
  state?: string[];
  frame?: number[];
  /** On a page in a browser (stage 16), not the browser's own bars. */
  web?: boolean;
  /** The address of the frame it is in, when that is not the page's own. */
  in?: string;
  /** A link's address. */
  href?: string;
}

export interface ScreenSession {
  id: string;
  userId: string;
  jobId: string;
  threadId: string | null;
  bundle: string;
  app: string;
  started: number;
  last: number;
  /** The numbers the model knows, by item: kept from reading to reading while the item stays. */
  items: Map<number, Item>;
  next: number;
  window: string;
  /** The window's frame in points, and the last picture's size in pixels, for a click at a point in it. */
  frame: number[];
  picture: { width: number; height: number } | null;
  /** In a browser: the address of the page in front at the last reading ('' when it could not be read). */
  page: string;
  /** The helper asked a Chromium browser for its page tree, so it is handed back at the end. */
  enhanced: boolean;
}

/**
 * What one task did with web pages (stage 16), kept across its sessions: the sites the person allowed for
 * acting in their own browser, and the sites Sullam read there. Nothing outlives the task.
 */
interface TaskWeb {
  allowed: Set<string>;
  read: Set<string>;
  at: number;
}
const tasks = new Map<string, TaskWeb>();
function taskWeb(jobId: string): TaskWeb {
  let t = tasks.get(jobId);
  if (!t) {
    if (tasks.size > 50) for (const [id, w] of tasks) if (Date.now() - w.at > 86_400_000 || !['queued', 'running', 'waiting'].includes(getJob(id)?.status || '')) tasks.delete(id);
    tasks.set(jobId, (t = { allowed: new Set(), read: new Set(), at: Date.now() }));
  }
  return t;
}
export const siteAllowed = (jobId: string, site: string) => !!site && !!tasks.get(jobId)?.allowed.has(site);
export const allowSite = (jobId: string, site: string) => void (site && taskWeb(jobId).allowed.add(site));
export const noteSiteRead = (jobId: string, site: string) => void (site && taskWeb(jobId).read.add(site));
/** The sites this task read in a browser on the screen, newest last. */
export const sitesRead = (jobId: string | null | undefined) => (jobId ? [...(tasks.get(jobId)?.read || [])] : []);

const IDLE_MS = () => Number(process.env.SULLAM_SCREEN_IDLE_MS || 15 * 60_000);
const MAX_MS = () => Number(process.env.SULLAM_SCREEN_MAX_MS || 30 * 60_000);

let current: ScreenSession | null = null;
/** Work in which the person stopped Sullam using the screen: it does not start again there. */
const stopped = new Map<string, string>();
let seq = 0;

export const activeSession = () => (expire(), current);

/** This work's session, for this app when one is named. */
export function sessionFor(jobId: string | null | undefined, bundle?: string): ScreenSession | null {
  expire();
  if (!current || !jobId || current.jobId !== jobId) return null;
  return !bundle || current.bundle === bundle ? current : null;
}

export const stoppedIn = (jobId: string | null | undefined) => (jobId ? stopped.get(jobId) || null : null);

export function begin(s: { userId: string; jobId: string; threadId: string | null; bundle: string; app: string }): ScreenSession {
  expire();
  if (current && current.jobId !== s.jobId) throw new Error(`Sullam is using ${current.app} for another task; that ends first.`);
  if (current) end('it moved to another app');
  const now = Date.now();
  current = { ...s, id: `scr_${++seq}`, started: now, last: now, items: new Map(), next: 1, window: '', frame: [0, 0, 0, 0], picture: null, page: '', enhanced: false };
  toApp({ t: 'screen', op: 'begin', app: s.app, minutes: Math.round(MAX_MS() / 60_000) });
  record({ actor: s.userId, actorType: 'user', action: 'screen.started', subject: s.bundle, jobId: s.jobId, summary: `Sullam started using ${s.app} on this Mac, allowed by the person`, data: { app: s.app, bundle: s.bundle } });
  return current;
}

export function touch(s: ScreenSession) {
  s.last = Date.now();
}

/** Ends the session. `byPerson`: the person stopped it, so this work does not start it again. */
export function end(why: string, byPerson = false) {
  const s = current;
  if (!s) return;
  current = null;
  if (byPerson) stopped.set(s.jobId, why);
  toApp({ t: 'screen', op: 'end' });
  // A Chromium browser asked for its page tree gets it back: the setting slows every tab while on.
  if (s.enhanced) void mac('screen.release', { bundle: s.bundle }, 8000).catch(() => {});
  const minutes = Math.max(1, Math.round((Date.now() - s.started) / 60_000));
  record({ actor: s.userId, actorType: 'user', action: 'screen.ended', subject: s.bundle, jobId: s.jobId, summary: `Sullam stopped using ${s.app} after ${minutes} min: ${why}`, data: { app: s.app, bundle: s.bundle, why, byPerson } });
}

function expire() {
  const s = current;
  if (!s) return;
  const now = Date.now();
  if (now - s.started >= MAX_MS()) return end(`${Math.round(MAX_MS() / 60_000)} minutes passed`);
  if (now - s.last >= IDLE_MS()) return end(`${Math.round(IDLE_MS() / 60_000)} minutes without a step`);
  const job = getJob(s.jobId);
  if (!job || !['queued', 'running', 'waiting'].includes(job.status)) end('the task ended');
}

// Esc, the panel's Stop button or a locked screen, from the app.
onApp((m) => {
  if (m?.t !== 'screen' || m.op !== 'stop') return;
  end(m.why === 'lock' ? 'the screen locked' : m.why === 'esc' ? 'the person pressed Esc' : 'the person pressed Stop', m.why !== 'lock');
});
setInterval(expire, 5_000).unref();
