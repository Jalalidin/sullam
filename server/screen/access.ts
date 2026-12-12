// Whether Sullam may use apps on this Mac's screen (stage 14): the person's switch, and what macOS says
// about Accessibility (using apps) and Screen Recording (pictures of a window). The switch is turned on at
// the Mac, with macOS's own question, and off from anywhere. What macOS says is asked of the helper and
// kept for a minute, so offering the tools costs nothing on each turn.
import { getSetting, setSetting } from '../db.ts';
import { helperOn, mac } from '../mac/helper.ts';
import { macActOn, macLevel } from '../mac/level.ts';
import type { BrowserMode } from './rules.ts';

export interface ScreenMacos {
  accessibility: 'granted' | 'off';
  screen: 'granted' | 'off';
  locked: boolean;
  front: string;
}

const key = (userId: string) => `mac.screen.${userId}`;
/** Where using apps on the screen can be offered at all: the Mac app with its helper, one person's workspace. */
export const screenAvailable = () => macActOn() && helperOn();
export const screenSwitch = (userId: string) => screenAvailable() && getSetting<boolean>(key(userId), false) === true;
export const setScreenSwitch = (userId: string, on: boolean) => setSetting(key(userId), on);

/** How far Sullam may go in the person's own Safari or Chrome (stage 16). Raised at the Mac only (door.ts). */
export const BROWSER_MODES: BrowserMode[] = ['look', 'ask', 'free'];
export function ownBrowserMode(userId: string): BrowserMode {
  const v = getSetting<string>(`mac.browser.${userId}`, 'look');
  return BROWSER_MODES.includes(v as BrowserMode) ? (v as BrowserMode) : 'look';
}
export const setOwnBrowserMode = (userId: string, mode: BrowserMode) => setSetting(`mac.browser.${userId}`, mode);

let cache: { at: number; s: ScreenMacos } | null = null;
let asking: Promise<ScreenMacos | null> | null = null;

/** What macOS says now (fresh), or from the last minute. Null when the helper could not answer. */
export async function screenMacos(fresh = false): Promise<ScreenMacos | null> {
  if (!screenAvailable()) return null;
  if (!fresh && cache && Date.now() - cache.at < 60_000) return cache.s;
  if (!asking)
    asking = mac<ScreenMacos>('screen.status', {}, 8000)
      .then((s) => ((cache = { at: Date.now(), s }), s))
      .catch(() => null)
      .finally(() => (asking = null));
  return asking;
}

/** Whether the screen tools are offered to this person: switched on, acting on the Mac not off, macOS allowing it. */
export function screenUsable(userId: string): boolean {
  if (!screenSwitch(userId) || macLevel(userId) === 'off') return false;
  if (!cache || Date.now() - cache.at > 60_000) void screenMacos();
  return cache?.s.accessibility === 'granted';
}

/** For checks. */
export const forgetScreenMacos = () => void (cache = null);
