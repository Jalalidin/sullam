// What one person set for their agent beyond goals: noticing, where meetings go, the background model, what
// may be added without asking, and how Sullam reaches them (quiet hours, the day's number, how long a
// request waits, what a lock screen shows; the rule itself is in reach.ts).
import { getSetting, setSetting } from '../db.ts';
import { getModelsPolicy, availableFor } from '../providers/service.ts';
import { changed } from './store.ts';

export type CalendarTarget = 'auto' | 'apple' | 'ics' | `tool:${string}`;
export type AutoKind = 'event' | 'goal';

export interface Prefs {
  /** Read what the person writes for meetings, things to do and routines, and offer them. */
  noticing: boolean;
  /** The model for noticing and checks; null picks a small one of those the person may use. */
  backgroundAlias: string | null;
  calendar: CalendarTarget;
  /** Apple Calendar: which calendar; null is the first one that can be written to. */
  appleCalendar: string | null;
  /** Kinds the person said may be added without asking (with Undo). Offered after 3 approvals. */
  always: Partial<Record<AutoKind, boolean>>;
  approvals: Partial<Record<AutoKind, number>>;
  /** Nothing reaches out during these hours (it waits); outside them, all but requests stop after the day's number. */
  quiet: { on: boolean; from: string; to: string };
  dailyCap: number;
  /** A request from work nobody is watching waits this many hours outside quiet hours, then counts as "not done". 0: it waits. */
  lapseHours: number;
  /** A lock screen shows a fixed line ("Needs your OK") instead of what the notification says. */
  hideDetails: boolean;
  /** Once a morning: today's meetings, reminders, replies still owed and what waits for an OK. */
  brief: { on: boolean; at: string };
  /** How many agents may be on at once (AGENT_CAP). A paused or archived agent does not count. */
  maxAgents: number;
  /** ask: the assistant shows a card before it makes an agent. free: it makes one within the cap and says so, with Undo. */
  makeAgents: 'ask' | 'free';
  /** Sorting what a watch finds before work starts (sort.ts): on, shadow (logged as "would be", delivery
   *  unchanged) or off. Unset: shadow for people who had watches before round 19, on for everyone else. */
  sorting?: 'on' | 'shadow' | 'off';
  /** Once a week, in Updates (review.ts): what was told and how useful, what was set aside, what was asked,
   *  and the rules Sullam offers. day: 0 Sunday to 6 Saturday, on this Mac's clock. */
  review: { on: boolean; day: number; at: string };
}

export const DEFAULTS: Prefs = {
  noticing: true,
  backgroundAlias: null,
  calendar: 'auto',
  appleCalendar: null,
  always: {},
  approvals: {},
  quiet: { on: true, from: '22:00', to: '07:00' },
  dailyCap: 12,
  lapseHours: 12,
  hideDetails: false,
  brief: { on: true, at: '07:30' },
  maxAgents: 8,
  makeAgents: 'ask',
  review: { on: true, day: 5, at: '16:00' },
};
/** How many times the person adds one kind before Sullam offers to stop asking. */
export const ALWAYS_AFTER = 3;

const key = (userId: string) => `resident.prefs.${userId}`;
export function getPrefs(userId: string): Prefs {
  const p = getSetting<Partial<Prefs>>(key(userId), {});
  return { ...DEFAULTS, ...p, always: { ...(p.always || {}) }, approvals: { ...(p.approvals || {}) }, quiet: { ...DEFAULTS.quiet, ...(p.quiet || {}) }, brief: { ...DEFAULTS.brief, ...(p.brief || {}) }, review: { ...DEFAULTS.review, ...(p.review || {}) } };
}
export function setPrefs(userId: string, patch: Partial<Prefs>): Prefs {
  const next = { ...getPrefs(userId), ...patch };
  setSetting(key(userId), next);
  changed(userId);
  return next;
}

/** Counts one approval of a kind; says whether "Always" should now be offered. */
export function countApproval(userId: string, kind: AutoKind): boolean {
  const p = getPrefs(userId);
  const n = (p.approvals[kind] || 0) + 1;
  setPrefs(userId, { approvals: { ...p.approvals, [kind]: n } });
  return n >= ALWAYS_AFTER && !p.always[kind];
}

// ---- the background model ----------------------------------------------------------------------------
const SMALL = /haiku|mini|flash|fast|lite|nano|small/i;
/** The models the person may pick, as the chat's picker offers them. */
function choosable(userId: string) {
  const av = availableFor(userId);
  return av.aliases.filter((a) => av.picker || a.personal || a.isDefault);
}
/**
 * The alias for noticing and checks: the person's choice while it is still theirs to use, else a small model
 * among those they may pick (it costs less and answers sooner), else null for the usual route.
 */
export function backgroundAlias(userId: string): string | null {
  const list = choosable(userId);
  const chosen = getPrefs(userId).backgroundAlias;
  if (chosen && list.some((a) => a.id === chosen)) return chosen;
  const small = list.find((a) => !a.isDefault && a.kind !== 'demo' && SMALL.test(`${a.label || ''} ${a.model || ''}`));
  return small?.id ?? null;
}
export const backgroundOptions = (userId: string) => ({ auto: backgroundAlias(userId), picker: getModelsPolicy().userPicker });

/** At most two background calls at once, for everyone: noticing and checks never crowd out the person's work. */
const MAX_BG = 2;
let busy = 0;
const waiting: (() => void)[] = [];
export async function withBackground<T>(fn: () => Promise<T>): Promise<T> {
  if (busy >= MAX_BG) await new Promise<void>((r) => waiting.push(r));
  busy++;
  try {
    return await fn();
  } finally {
    busy--;
    waiting.shift()?.();
  }
}
export const backgroundBusy = () => ({ busy, waiting: waiting.length });
