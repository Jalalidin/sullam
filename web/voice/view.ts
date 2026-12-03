// How the call in progress is shown, chosen by the person and remembered on this device:
//   bar    — one row (inside the message box, or floating at the foot of the window)
//   beside — the presence and the words in a strip, with the conversation still in view
//   full   — the whole screen (the phone's default)
import { useSyncExternalStore } from 'react';

export type CallView = 'bar' | 'beside' | 'full';
const KEY = 'sullam.call.view';
const narrow = () => typeof window !== 'undefined' && !!window.matchMedia?.('(max-width: 720px)').matches;

let view: CallView = (() => {
  try {
    const v = localStorage.getItem(KEY);
    if (v === 'bar' || v === 'beside' || v === 'full') return v;
  } catch {
    /* no storage: the default */
  }
  return narrow() ? 'full' : 'beside';
})();
/** The bigger view the person last used, for "bring the call forward". */
let roomy: CallView = view === 'bar' ? (narrow() ? 'full' : 'beside') : view;
const subs = new Set<() => void>();

export function setCallView(v: CallView) {
  if (v === view) return;
  view = v;
  if (v !== 'bar') roomy = v;
  try {
    localStorage.setItem(KEY, v);
  } catch {
    /* remembered for this visit only */
  }
  for (const fn of subs) fn();
}
export const getCallView = () => view;
/** Show the call bigger: the last roomy view, or the screen's default. */
export const bringCallForward = () => setCallView(roomy);
/** One step smaller: full → beside → bar. */
export const stepCallDown = () => setCallView(view === 'full' ? 'beside' : 'bar');

export const useCallView = () =>
  useSyncExternalStore(
    (fn) => {
      subs.add(fn);
      return () => {
        subs.delete(fn);
      };
    },
    () => view,
    () => view,
  );
