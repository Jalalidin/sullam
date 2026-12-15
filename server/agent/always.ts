// "Always allow": what the person chose to stop being asked about. Kept per person as a list of tool
// names (only tools marked remember, such as run_code), ladder rows ("@change_files", "@connectors") and,
// for a connector's tool, the identity of the server it belongs to (ToolDef.grant), so a permission given
// for one server's tool never covers another's. Settings → Permissions shows the ladder, "What Sullam may
// do on its own".
import { all, getSetting, setSetting, setSettingIf, settingRev } from '../db.ts';
import { classRank, type DataClass } from '../config.ts';
import { macLevel } from '../mac/level.ts';
import { getTool, listTools, type Place, type ToolDef } from './tools.ts';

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

/**
 * What a standing permission for one tool is stored under: its name, or the identity the tool declares
 * (ToolDef.grant: a connector's tool is its server's id and the server's own name for it). A name can come
 * to mean another tool, when a server is removed and one with the same name is added; an identity cannot.
 */
export const grantId = (tool: string) => getTool(tool)?.grant || tool;

/** What "Always allow" on an approval card stores: the whole row for file changes, otherwise the one tool. */
export const alwaysKey = (tool: string) => (FILE_TOOLS.has(tool) ? '@change_files' : BROWSER_ACT.has(tool) ? '@browser_act' : grantId(tool));

/** The tool a stored permission is for, by its name or by the identity it is stored under. */
export function grantTool(key: string): ToolDef | undefined {
  return getTool(key) || (key.includes(':') ? listTools((t) => t.grant === key)[0] : undefined);
}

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
 * Tools that act on this Mac (stage 13). After a conversation read outside text no standing permission
 * covers any tool that changes something, and no card there offers one (server/agent/toolrun.ts,
 * decisions.ts); these were the first that rule was made for, and Settings names them.
 */
export const MAC_ACTING = new Set(['run_command', 'mac_open', 'mac_script', 'trash_file']);

export function isAlwaysAllowed(userId: string, tool: string, place?: Place | null) {
  const row = rungOf(tool);
  // Sending outside always asks. That comes first: a grant given while the tool was rated lower (a connector
  // whose risk an administrator raised since) does not cover it now (#434).
  if (row && FIXED[row] === 'ask') return false;
  const list = alwaysAllowed(userId);
  // A tool with an identity of its own is covered only under that identity, never under its name.
  const id = grantId(tool);
  if (list.includes(id)) return true;
  if (row && !FIXED[row] && (list.includes(`@${row}`) || freeRow(userId, row))) return true;
  if (!place) return false;
  return list.some((k) => {
    const m = k.match(/^([^#]+)#(site|folder|command|app):(.+)$/);
    return !!m && (m[1] === id || m[1] === alwaysKey(tool) || (!!row && m[1] === `@${row}`)) && m[2] === place.kind && covers(place.kind, m[3], place.value);
  });
}

/** Whether the person's permission for this call is for its place only (that site, that folder), not for the tool everywhere. */
export const allowedInPlaceOnly = (userId: string, tool: string, place?: Place | null) => !!place && isAlwaysAllowed(userId, tool, place) && !isAlwaysAllowed(userId, tool);

// ---- permissions stored under a tool's name, from before tools had identities -----------------------------
const ADOPTED = 'tools.identity_adopted';
/**
 * Once, at the first start after tools got identities: a permission stored under a connector tool's name
 * moves to the identity of the tool that has that name now, and one whose tool is not connected is dropped
 * (the person is asked once more). Later starts change nothing, so a server added afterwards can never
 * pick up a permission by taking a name. `names` are the tools connected now: name → identity.
 */
export function adoptGrants(names: Map<string, string>, isOurs: (name: string) => boolean = (n) => n.startsWith('mcp_')) {
  if (getSetting<boolean>(ADOPTED, false)) return 0;
  let moved = 0;
  for (const row of all<{ key: string }>("SELECT key FROM settings WHERE key LIKE 'tools.always.%'")) {
    const list = getSetting<unknown>(row.key, []);
    if (!Array.isArray(list)) continue;
    const next: string[] = [];
    for (const k of list) {
      if (typeof k !== 'string') continue;
      const at = k.indexOf('#');
      const base = at < 0 ? k : k.slice(0, at);
      if (!isOurs(base)) next.push(k);
      else if (names.has(base)) {
        next.push(`${names.get(base)}${at < 0 ? '' : k.slice(at)}`);
        moved++;
      }
    }
    if (JSON.stringify(next) !== JSON.stringify(list)) setSetting(row.key, [...new Set(next)]);
  }
  setSetting(ADOPTED, true);
  return moved;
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

/**
 * A rule the organisation set for one tool by a name that can change (a connector tool's name follows its
 * server's display name) moves to what the tool is: `from` maps such names to the identity to keep.
 */
export function moveOrgRules(from: Record<string, string>) {
  const rules = orgRules();
  if (!rules.some((r) => from[r.tool] && from[r.tool] !== r.tool)) return;
  setOrgRules(rules.map((r) => (from[r.tool] ? { ...r, tool: from[r.tool] } : r)));
}
/** Saves the rules unless they changed since `rev`; false when they did. */
export const setOrgRulesIf = (rules: OrgRule[], rev: string) => setSettingIf(POLICY, rules, rev);

/** The organisation's rule for this call, if any; "never" wins over "always ask". */
export function orgRule(tool: string, place?: Place | null): OrgRule | null {
  const row = rungOf(tool);
  const hits = orgRules().filter((r) => (r.tool === tool || r.tool === alwaysKey(tool) || (!!row && r.tool === `@${row}`)) && (!r.site || (place?.kind === 'site' && covers('site', r.site.toLowerCase().replace(/^www\./, ''), place.value))));
  return hits.find((r) => r.effect === 'deny') || hits.find((r) => r.effect === 'ask') || null;
}

/**
 * The "never" rule for everyone that covers a tool everywhere (one with no site), if any (#791). Such a tool is
 * not offered at all: not to the model, not in "What Sullam can do". A rule for one site, and an "ask" rule,
 * leave it offered; the site check and the card handle those.
 */
export function orgNever(tool: string): OrgRule | null {
  const r = orgRule(tool, null);
  return r?.effect === 'deny' && !r.site ? r : null;
}

/** Of the rows given (row → the tool it stands for, where that tool is there at all), those a "never" rule switches off, with its note. */
export function switchedOff(rows: Record<string, string>, present: (tool: string) => boolean): Record<string, { note: string | null }> {
  const out: Record<string, { note: string | null }> = {};
  for (const [row, tool] of Object.entries(rows)) {
    const r = present(tool) ? orgNever(tool) : null;
    if (r) out[row] = { note: r.note?.trim() || null };
  }
  return out;
}

/**
 * The stored permission a name from Settings stands for: the key as given, or the same under the identity of
 * the tool that has that name now (a connector's tool is stored under its server's identity).
 */
export function storedGrant(userId: string, given: string): string | null {
  const list = alwaysAllowed(userId);
  if (list.includes(given)) return given;
  const at = given.indexOf('#');
  const k = grantId(at < 0 ? given : given.slice(0, at)) + (at < 0 ? '' : given.slice(at));
  return list.includes(k) ? k : null;
}

export function setAlwaysAllowed(userId: string, tool: string, on: boolean) {
  const now = alwaysAllowed(userId).filter((t) => t !== tool);
  setSetting(key(userId), on ? [...now, tool] : now);
}

// ---- when what a grant was given for changes (#434) -------------------------------------------------------
// A grant is the person's answer to the tool and the access they had when they gave it. When an administrator
// raises a connector's risk, or narrows what a person may do, the grants given before are taken away: the person
// is asked again, on the card, and may give them again where the card still offers it.

/** What a stored grant is for: the name or identity before any "#place" (a ladder row starts with "@"). */
const grantBase = (k: string) => k.split('#')[0];

/**
 * Takes these tools' "Always allow" from everyone, for one place too. Returns the people who had one. A tool
 * is named by its name or its identity (ToolDef.grant); a name is also taken as the identity it has now.
 */
export function dropGrantsFor(tools: Iterable<string>, prefix?: string): string[] {
  const names = new Set([...tools].flatMap((t) => [t, grantId(t)]));
  if (!names.size && !prefix) return [];
  // prefix: every identity that starts with it too (all of one server's tools, those it no longer lists included).
  const hit = (g: string) => names.has(grantBase(g)) || (!!prefix && grantBase(g).startsWith(prefix));
  const people: string[] = [];
  for (const { key: k } of all<{ key: string }>("SELECT key FROM settings WHERE key LIKE 'tools.always.%'")) {
    const userId = k.slice('tools.always.'.length);
    const before = alwaysAllowed(userId);
    const after = before.filter((g) => !hit(g));
    if (after.length === before.length) continue;
    setSetting(k, after);
    people.push(userId);
  }
  return people;
}

/** Takes away every "Always allow" a person gave, their ladder rows included. Returns how many there were. */
export function clearGrants(userId: string): number {
  const n = alwaysAllowed(userId).length;
  if (n) setSetting(key(userId), []);
  return n;
}

/** Whether a change of roles or clearance takes anything away: a role dropped, or a lower clearance. */
export function narrowed(before: { roles: string[]; clearance: DataClass | string }, after: { roles: string[]; clearance: DataClass | string }) {
  return before.roles.some((r) => !after.roles.includes(r)) || classRank(after.clearance) < classRank(before.clearance);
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
