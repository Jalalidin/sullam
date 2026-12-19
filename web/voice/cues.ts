// What a call sounds and feels like from moment to moment, so it can be followed without looking at the
// screen: a short sound, and in the iPhone app a tap, when the line is up, when Sullam first hears you
// speak, when work needs you, when you mute or unmute, and when the call ends or fails. Speaking has no
// cue: Sullam's voice is the cue. Every cue is quiet and short, and one switch on this device turns them
// all off (Settings → Voice).
import { useSyncExternalStore } from 'react';
import type { CallState } from './call.ts';

export type Cue = 'connecting' | 'ready' | 'heard' | 'notice' | 'mute' | 'unmute' | 'end' | 'problem';

/** The tap each cue makes in the iPhone app: a firmer one for "needs you", a warning when the call failed. */
export const CUE_TAP: Record<Cue, 'light' | 'success' | 'warning'> = {
  connecting: 'light',
  ready: 'light',
  heard: 'light',
  notice: 'success',
  mute: 'light',
  unmute: 'light',
  end: 'light',
  problem: 'warning',
};

type Moment = Pick<CallState, 'status' | 'heard' | 'waiting' | 'muted'>;

/** The cues a change of the call's state brings, at most one of each. Starting and ending are cued where they
 *  happen (audio.ts and call.ts), because the sound is made or released there. */
export function cuesFor(prev: Moment, next: Moment): Cue[] {
  if (prev.status === 'idle' || next.status === 'idle') return [];
  const out: Cue[] = [];
  if (prev.status === 'connecting' && next.status !== 'connecting') out.push('ready');
  // Once a turn: the first words of what the person says (a realtime voice writes them as they come).
  if (!prev.heard.trim() && next.heard.trim()) out.push('heard');
  if (!prev.waiting && next.waiting) out.push('notice');
  if (prev.muted !== next.muted) out.push(next.muted ? 'mute' : 'unmute');
  return out;
}

const KEY = 'sullam.call.cues';
let on = (() => {
  try {
    return localStorage.getItem(KEY) !== 'off';
  } catch {
    return true;
  }
})();
const subs = new Set<() => void>();

export const cuesOn = () => on;
export function setCuesOn(v: boolean) {
  on = v;
  try {
    localStorage.setItem(KEY, v ? 'on' : 'off');
  } catch {
    /* this visit only */
  }
  for (const fn of subs) fn();
}
export const useCuesOn = () =>
  useSyncExternalStore(
    (fn) => {
      subs.add(fn);
      return () => {
        subs.delete(fn);
      };
    },
    () => on,
    () => on,
  );
