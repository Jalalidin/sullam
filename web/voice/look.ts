// Which presence look the person chose. Kept on this device for now; the agent's own record keeps it
// once each agent has its own call identity.
import { useSyncExternalStore } from 'react';
import { DEFAULT_LOOK, isLook, type Look } from './presence/types.ts';

const KEY = 'sullam.call.look';
let look: Look = (() => {
  try {
    const v = localStorage.getItem(KEY);
    if (isLook(v)) return v;
  } catch {
    /* no storage */
  }
  return DEFAULT_LOOK;
})();
const subs = new Set<() => void>();
export function setLook(l: Look) {
  look = l;
  try {
    localStorage.setItem(KEY, l);
  } catch {
    /* this visit only */
  }
  for (const fn of subs) fn();
}
export const useLook = () =>
  useSyncExternalStore(
    (fn) => {
      subs.add(fn);
      return () => {
        subs.delete(fn);
      };
    },
    () => look,
    () => look,
  );
