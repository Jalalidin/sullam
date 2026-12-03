// How much initiative Sullam takes on this installation. sullam.config.yaml sets the most it may ever
// do (the ceiling); admins choose within that and can switch it off desk by desk; each person chooses
// how much of it reaches them. Desks, proactive checks and the shell all read it from here.
import { config } from './config.ts';
import { getSetting, setSetting } from './db.ts';

export type Initiative = 'off' | 'suggest' | 'autonomous';
export const INITIATIVES: Initiative[] = ['off', 'suggest', 'autonomous'];
export const initiativeRank = (m: Initiative) => INITIATIVES.indexOf(m);

/** all: briefing and urgent pings. briefing: the morning briefing only. off: nothing proactive. */
export type Level = 'all' | 'briefing' | 'off';
export const LEVELS: Level[] = ['all', 'briefing', 'off'];

interface Stored {
  mode?: Initiative;
  selfImprove?: boolean;
  desksOff?: string[];
}

export interface InitiativeState {
  mode: Initiative; // what Sullam does now: the admins' choice, never above the ceiling
  chosen: Initiative;
  ceiling: Initiative;
  selfImprove: boolean;
  selfImproveChosen: boolean;
  selfImproveAllowed: boolean;
  desksOff: string[];
}

const KEY = 'initiative';
const PREFS = 'initiative.prefs';

function stored(): Stored {
  const s = getSetting<Stored | null>(KEY, null);
  if (s) return s;
  // Earlier versions kept a single on/off switch with the proactive settings.
  const old = getSetting<{ enabled?: boolean } | null>('proactive.settings', null);
  if (old?.enabled !== false) return {};
  setSetting(KEY, { mode: 'off' });
  return { mode: 'off' };
}

export function getInitiative(): InitiativeState {
  const s = stored();
  const ceiling = config.proactivity.mode;
  const chosen = INITIATIVES.includes(s.mode as Initiative) ? (s.mode as Initiative) : ceiling;
  const mode = initiativeRank(chosen) > initiativeRank(ceiling) ? ceiling : chosen;
  const allowed = config.proactivity.selfImprove;
  const selfImproveChosen = s.selfImprove ?? true;
  return { mode, chosen, ceiling, selfImprove: allowed && selfImproveChosen, selfImproveChosen, selfImproveAllowed: allowed, desksOff: [...new Set(s.desksOff || [])] };
}

/** Stores the admins' choice. Callers check it against the ceiling first. */
export function saveInitiative(patch: Stored) {
  setSetting(KEY, { ...stored(), ...patch });
  return getInitiative();
}

export const selfImproving = () => getInitiative().selfImprove;
export const deskOn = (deskId: string, st: InitiativeState = getInitiative()) => st.mode !== 'off' && !st.desksOff.includes(deskId);

const prefs = () => getSetting<Record<string, Level>>(PREFS, {}) || {};
export function levelFor(userId: string): Level {
  const p = prefs()[userId];
  return LEVELS.includes(p) ? p : 'all';
}
export function setLevel(userId: string, level: Level) {
  setSetting(PREFS, { ...prefs(), [userId]: level });
}
