// Who may use the apps on this Mac, which of them are switched on, and what macOS says about each (stage 11).
// The Mac's apps belong to one macOS user, so one person per installation has them: the owner of a
// personal workspace, or the administrator at the Mac who switched them on in a team workspace (nobody
// else is offered the tools). A tool never makes macOS ask: when macOS has not been asked, or said no,
// the tool answers with where to allow it, because the person may be asking from their phone. Only the
// Allow button in Sullam on the Mac shows macOS's question.
import { getSetting, setSetting } from '../db.ts';
import { MacError, helperOn, mac, scriptOn, type MacKind } from './helper.ts';

export const KINDS: MacKind[] = ['calendar', 'reminders', 'contacts', 'notes', 'mail'];
export const helperKinds = new Set<MacKind>(['calendar', 'reminders', 'contacts']);

interface Access {
  userId: string | null;
  on: MacKind[];
  /** Notes and Mail have no status macOS reports without asking: what happened the last time Sullam asked each. */
  scripts: Partial<Record<'notes' | 'mail', 'granted' | 'denied'>>;
}
const KEY = 'mac.access';
export const getAccess = (): Access => {
  const a = getSetting<Partial<Access> & { notes?: 'granted' | 'denied' | null }>(KEY, {});
  return { userId: a.userId ?? null, on: a.on ?? [], scripts: { ...(a.notes ? { notes: a.notes } : {}), ...(a.scripts || {}) } };
};
const save = (a: Access) => setSetting(KEY, a);

export const kindOn = (kind: MacKind) => (helperKinds.has(kind) ? helperOn() : scriptOn());
/** This person has this app switched on (and the Mac app can reach it). */
export function macFor(userId: string, kind: MacKind) {
  const a = getAccess();
  return a.userId === userId && a.on.includes(kind) && kindOn(kind);
}
export function setOn(userId: string, kind: MacKind, on: boolean): { error?: string } {
  const a = getAccess();
  if (on && a.userId && a.userId !== userId && a.on.length) return { error: 'The apps on this Mac are already connected for another person. They switch them off first.' };
  const next = on ? [...new Set([...(a.userId === userId ? a.on : []), kind])] : a.on.filter((k) => k !== kind);
  save({ ...a, userId: next.length ? userId : null, on: next });
  return {};
}
/** What the app said the last time Sullam asked it (Notes, Mail). */
export function noteScript(kind: 'notes' | 'mail', state: 'granted' | 'denied') {
  const a = getAccess();
  if (a.scripts[kind] !== state) save({ ...a, scripts: { ...a.scripts, [kind]: state } });
}

export type MacStatus = 'granted' | 'not_determined' | 'denied' | 'restricted' | 'write_only' | 'unknown' | 'unavailable';
let cached: { at: number; s: Record<string, MacStatus> } | null = null;
/** What macOS says for each app, without asking the person (a few seconds' cache). */
export async function statusAll(fresh = false): Promise<Record<MacKind, MacStatus>> {
  let s: Record<string, MacStatus> = {};
  if (helperOn()) {
    if (!fresh && cached && Date.now() - cached.at < 4000) s = cached.s;
    else
      try {
        s = await mac('status', {}, 8000);
        cached = { at: Date.now(), s };
      } catch {
        s = { calendar: 'unknown', reminders: 'unknown', contacts: 'unknown' };
      }
  }
  const scripted = (k: 'notes' | 'mail'): MacStatus => {
    const v = getAccess().scripts[k];
    return !scriptOn() ? 'unavailable' : v === 'granted' ? 'granted' : v === 'denied' ? 'denied' : 'not_determined';
  };
  return {
    calendar: helperOn() ? s.calendar || 'unknown' : 'unavailable',
    reminders: helperOn() ? s.reminders || 'unknown' : 'unavailable',
    contacts: helperOn() ? s.contacts || 'unknown' : 'unavailable',
    notes: scripted('notes'),
    mail: scripted('mail'),
  };
}
export const forget = () => (cached = null);

export const APP_NAME: Record<MacKind, string> = { calendar: 'Calendar', reminders: 'Reminders', contacts: 'Contacts', notes: 'Notes', mail: 'Mail' };
const PANE_NAME: Record<MacKind, string> = { calendar: 'Calendars', reminders: 'Reminders', contacts: 'Contacts', notes: 'Automation', mail: 'Automation' };

/** What to tell the model (and through it the person) when an app cannot be used now. */
export function blockedText(e: unknown, kind: MacKind): string {
  const app = APP_NAME[kind];
  const code = e instanceof MacError ? e.code : 'internal';
  if (code === 'not_determined') return `Sullam may not use ${app} on this Mac yet. On the Mac, open Sullam → Settings → Connections → This Mac and press Allow next to ${app}; macOS asks once.`;
  if (code === 'denied' || code === 'restricted') return `macOS does not let Sullam use ${app}. On the Mac, allow Sullam in System Settings → Privacy & Security → ${PANE_NAME[kind]}, then try again.`;
  if (code === 'write_only') return `macOS lets Sullam only add to ${app}, not read it. Give Sullam full access in System Settings → Privacy & Security → ${PANE_NAME[kind]}.`;
  if (code === 'timeout') return `${app} on the Mac did not answer in time. If macOS is asking something on the Mac's screen, it needs an answer there.`;
  if (code === 'app_not_running') return `${app} is not open on the Mac.`;
  if (code === 'unavailable') return `${app} on this Mac can be used only in the Sullam app on a Mac.`;
  // The app did answer, only with more than can be used: its own message says so and what to ask for instead.
  if (code === 'too_large') return (e as Error).message;
  return `${app} on this Mac did not answer: ${(e as Error)?.message || 'unknown error'}`;
}
