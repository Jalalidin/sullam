// "Always allow": what the person chose to stop being asked about. Kept per person as a list of tool
// names (only tools marked remember, such as run_code or one connector tool) and ladder rows ("@change_files",
// "@connectors"). Settings → Permissions shows the ladder, "What Sullam may do on its own".
import { getSetting, setSetting, setSettingIf, settingRev } from '../db.ts';
import { macLevel } from '../mac/level.ts';
import { getTool, type Place } from './tools.ts';

const key = (userId: string) => `tools.always.${userId}`;
const askKey = (userId: string) => `tools.ask.${userId}`;

/** One row of the ladder. read_folders and send_outside are fixed: sharing a folder is its permission, and sending always asks. */
export type LadderId = 'read_folders' | 'change_files' | 'run_code' | 'web' | 'connectors' | 'send_outside';
export const LADDER: LadderId[] = ['read_folders', 'change_files', 'run_code', 'web', 'connectors', 'send_outside'];
const FIXED: Partial<Record<LadderId, 'always' | 'ask'>> = { read_folders: 'always', send_outside: 'ask' };
const FILE_TOOLS = new Set(['write_file', 'move_file', 'save_file', 'copy_file']);
const WEB_TOOLS = new Set(['web_search', 'read_page', 'browser_open', 'browser_read', 'browser_screenshot', 'browser_back', 'browser_wait']);
/** Acting in Sullam's browser (stage 5D): one "Always allow on <site>" covers clicking, typing, choosing and keys there. */
export const BROWSER_ACT = new Set(['browser_click', 'browser_type', 'browser_select', 'browser_press']);

/** The ladder row a tool belongs to, or null for a tool the ladder does not set. */
export function rungOf(tool: string): LadderId | null {
  if (FILE_TOOLS.has(tool)) return 'change_files';
  if (tool === 'run_code') return 'run_code';
  if (WEB_TOOLS.has(tool)) return 'web';
  const t = getTool(tool);
  if (t?.risk === 'external') return 'send_outside';
  if (t?.source === 'mcp') return 'connectors';
  return null;
}

/** What "Always allow" on an approval card stores: the whole row for file changes, otherwise the one tool. */
export const alwaysKey = (tool: string) => (FILE_TOOLS.has(tool) ? '@change_files' : BROWSER_ACT.has(tool) ? '@browser_act' : tool);

export function alwaysAllowed(userId: string): string[] {
  const v = getSetting<unknown>(key(userId), []);
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
}

/** "Always allow" for one place only: the tool (or its ladder row), then the place, e.g. "read_page#site:u.ae". */
export const placeKey = (base: string, p: Pick<Place, 'kind' | 'scope'>) => `${base}#${p.kind}:${p.scope}`;

/** Whether a place covers what a call touches: a site and its subdomains; a folder and everything under it; a command that starts with these words. */
export function covers(kind: Place['kind'], scope: string, value: string) {
  if (kind === 'site') return value === scope || value.endsWith(`.${scope}`);
  if (kind === 'command') return value === scope || value.startsWith(`${scope} `);
  return value === scope || value.startsWith(scope.endsWith('/') ? scope : `${scope}/`);
}

/** Rows that "Free" on this Mac turns on (stage 13), unless the person set the row back to asking. */
const FREE_ROWS: LadderId[] = ['change_files', 'run_code'];
const askedRows = (userId: string) => {
  const v = getSetting<unknown>(askKey(userId), []);
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
};
const freeRow = (userId: string, row: LadderId | null) => !!row && FREE_ROWS.includes(row) && macLevel(userId) === 'free' && !askedRows(userId).includes(`@${row}`);

/**
 * Tools that act on this Mac (stage 13): after a conversation read outside text, no standing permission
 * covers them there, and no card there offers one. Elsewhere a person's own "Always allow" (a connector,
 * a site in Sullam's browser) keeps counting: they chose it for that place knowing what it reads.
 */
export const MAC_ACTING = new Set(['run_command', 'mac_open', 'mac_script', 'trash_file']);
/** Allowed only because "Free" on this Mac turns the row on, not by the person's own choice. */
export function allowedByLevelOnly(userId: string, tool: string) {
  const row = rungOf(tool);
  return freeRow(userId, row) && !alwaysAllowed(userId).includes(tool) && !(row && alwaysAllowed(userId).includes(`@${row}`));
}

export function isAlwaysAllowed(userId: string, tool: string, place?: Place | null) {
  const list = alwaysAllowed(userId);
  if (list.includes(tool)) return true;
  const row = rungOf(tool);
  if (row && !FIXED[row] && (list.includes(`@${row}`) || freeRow(userId, row))) return true;
  if (!place || (row && FIXED[row] === 'ask')) return false;
  return list.some((k) => {
    const m = k.match(/^([^#]+)#(site|folder|command|app):(.+)$/);
    return !!m && (m[1] === tool || m[1] === alwaysKey(tool) || (!!row && m[1] === `@${row}`)) && m[2] === place.kind && covers(place.kind, m[3], place.value);
  });
}

// ---- the organisation's rules ---------------------------------------------------------------------------
// An administrator can say, for everyone, that a kind of action is never done or always asked about,
// optionally on one site. These come before anyone's own "Always allow" and cannot be loosened by it.
export interface OrgRule {
  /** A tool name, or a ladder row as "@change_files", "@run_code", "@web", "@connectors". */
  tool: string;
  site?: string;
  effect: 'deny' | 'ask';
  note?: string;
}
const POLICY = 'tools.policy';
export const orgRules = (): OrgRule[] => {
  const v = getSetting<unknown>(POLICY, []);
  return Array.isArray(v) ? (v as OrgRule[]).filter((r) => r && typeof r.tool === 'string' && (r.effect === 'deny' || r.effect === 'ask')) : [];
};
export const setOrgRules = (rules: OrgRule[]) => setSetting(POLICY, rules);
/** The rules' revision: sent back with a change so one made meanwhile by someone else is not overwritten. */
export const orgRulesRev = () => settingRev(POLICY);
/** Saves the rules unless they changed since `rev`; false when they did. */
export const setOrgRulesIf = (rules: OrgRule[], rev: string) => setSettingIf(POLICY, rules, rev);

/** The organisation's rule for this call, if any; "never" wins over "always ask". */
export function orgRule(tool: string, place?: Place | null): OrgRule | null {
  const row = rungOf(tool);
  const hits = orgRules().filter((r) => (r.tool === tool || r.tool === alwaysKey(tool) || (!!row && r.tool === `@${row}`)) && (!r.site || (place?.kind === 'site' && covers('site', r.site.toLowerCase().replace(/^www\./, ''), place.value))));
  return hits.find((r) => r.effect === 'deny') || hits.find((r) => r.effect === 'ask') || null;
}

export function setAlwaysAllowed(userId: string, tool: string, on: boolean) {
  const now = alwaysAllowed(userId).filter((t) => t !== tool);
  setSetting(key(userId), on ? [...now, tool] : now);
}

/** Reading tools the person asked to be asked about first (today: searching the web). */
export function asksFirst(userId: string, tool: string) {
  if (rungOf(tool) !== 'web') return false;
  const v = getSetting<unknown>(askKey(userId), []);
  return Array.isArray(v) && v.includes('@web');
}

export function ladderView(userId: string) {
  const list = alwaysAllowed(userId);
  return LADDER.map((id) => {
    const fixed = FIXED[id];
    const state: 'always' | 'ask' = fixed || (id === 'web' ? (asksFirst(userId, 'web_search') ? 'ask' : 'always') : list.includes(id === 'run_code' ? 'run_code' : `@${id}`) || freeRow(userId, id) ? 'always' : 'ask');
    return { id, state, fixed: !!fixed, ...(freeRow(userId, id) ? { fromLevel: true } : {}) };
  });
}

/** Sets one ladder row. Fixed rows cannot be changed. */
export function setLadder(userId: string, id: LadderId, state: 'always' | 'ask') {
  if (!LADDER.includes(id) || FIXED[id]) throw new Error('This one cannot be changed.');
  if (id === 'web') {
    const v = getSetting<unknown>(askKey(userId), []);
    const now = (Array.isArray(v) ? v : []).filter((x) => x !== '@web');
    setSetting(askKey(userId), state === 'ask' ? [...now, '@web'] : now);
    return;
  }
  setAlwaysAllowed(userId, id === 'run_code' ? 'run_code' : `@${id}`, state === 'always');
  // Under "Free" on this Mac a row it turns on is set back to asking by remembering the choice.
  if (FREE_ROWS.includes(id)) {
    const now = askedRows(userId).filter((x) => x !== `@${id}`);
    setSetting(askKey(userId), state === 'ask' ? [...now, `@${id}`] : now);
  }
}
