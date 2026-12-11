// How long a toast stays, and the countdown that closes it (overlays.tsx). The countdown runs only while
// nothing holds it: a pointer over the toast, focus inside it, or the window in the background. A toast
// with an action ("Undo", "Open settings") gets at least ten seconds, so a person on the keyboard or a
// screen reader has time to reach its button. No React here, so scripts/toast-check.mts can run it.

export const TOAST_MS = { plain: 4200, danger: 7000, action: 10_000 } as const;
/** What is left after a hold ends is never less than this, so a toast does not vanish the moment it is let go. */
export const TOAST_MIN_LEFT = 1200;

/** How long a toast stays: what its caller asked for, or 4.2 s (7 s for a failure), and never under 10 s with an action. */
export function toastMs(opts: { tone?: 'danger' | 'ok'; action?: unknown; ms?: number }) {
  const ms = opts.ms || (opts.tone === 'danger' ? TOAST_MS.danger : TOAST_MS.plain);
  return opts.action ? Math.max(ms, TOAST_MS.action) : ms;
}

export type ToastHold = 'pointer' | 'focus' | 'away';
export interface Clock {
  now: () => number;
  later: (fn: () => void, ms: number) => unknown;
  cancel: (timer: unknown) => void;
}
const realClock: Clock = {
  now: () => Date.now(),
  later: (fn, ms) => setTimeout(fn, ms),
  cancel: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
};

/**
 * Counts `ms` down and then calls `done`, once. Any hold pauses it; when the last hold ends it goes on with
 * what was left (at least TOAST_MIN_LEFT). `stop` ends it without calling `done`.
 */
export function countdown(ms: number, done: () => void, clock: Clock = realClock) {
  const holds = new Set<ToastHold>();
  let left = ms;
  let started = 0;
  let timer: unknown;
  let over = false;
  const run = () => {
    started = clock.now();
    timer = clock.later(() => {
      over = true;
      done();
    }, left);
  };
  const pause = () => {
    clock.cancel(timer);
    left = Math.max(TOAST_MIN_LEFT, left - (clock.now() - started));
  };
  run();
  return {
    hold(why: ToastHold, on: boolean) {
      if (over || holds.has(why) === on) return;
      const was = holds.size > 0;
      if (on) holds.add(why);
      else holds.delete(why);
      if (!was && holds.size) pause();
      else if (was && !holds.size) run();
    },
    stop() {
      over = true;
      clock.cancel(timer);
    },
  };
}
