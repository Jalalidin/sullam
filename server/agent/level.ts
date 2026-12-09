// How far Sullam goes in a person's own chats and tasks: "draft" (it prepares; a person approves what
// changes things or leaves) or "act" (it acts and reports afterwards, and a second check looks at each step
// that reaches outside: server/agent/reviewer.ts). One setting per person.
// Offered in a personal workspace; an organisation sets the ceiling (agentLoop.actCeiling). Raised at the
// computer Sullam runs on only (server/phone/door.ts), lowered from anywhere, and lowering it counts from
// the very next step of work already running (server/agent/toolrun.ts).
// While no second check is registered the level reads as "draft" whatever was chosen: nothing acts unchecked.
import { config } from '../config.ts';
import { getSetting, setSetting } from '../db.ts';
import { isPersonal } from '../workspace.ts';

export type ActLevel = 'draft' | 'act';
const key = (userId: string) => `act.level.${userId}`;

let ready: ((userId: string) => boolean) | null = null;
/** The second check says whether it can run for a person; until one does, nobody's work reaches "act". */
export const setSecondCheck = (fn: ((userId: string) => boolean) | null) => {
  ready = fn;
};
export const secondCheckOn = (userId: string) => {
  try {
    return !!ready?.(userId);
  } catch {
    return false;
  }
};

/** Where "Act and report" can be offered at all. */
export const actOffered = () => (config.agentLoop.actCeiling ?? (isPersonal() ? 'act' : 'draft')) === 'act';
/** What the person chose, whether or not it can apply yet. */
export const chosenLevel = (userId: string): ActLevel => (actOffered() && getSetting<string>(key(userId), 'draft') === 'act' ? 'act' : 'draft');
/** The level this person's own chats and tasks run at now. */
export const actLevel = (userId: string): ActLevel => (chosenLevel(userId) === 'act' && secondCheckOn(userId) ? 'act' : 'draft');
export const setActLevel = (userId: string, level: ActLevel) => setSetting(key(userId), level);

/** What Settings and the composer show. */
export const levelView = (userId: string) => ({ offered: actOffered(), chosen: chosenLevel(userId), level: actLevel(userId), secondCheck: secondCheckOn(userId) });
