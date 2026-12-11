// How long a toast stays (web/ui/toast-timer.ts), on a pretend clock: a plain toast 4.2 s and a failure 7 s, one
// with an action ("Undo") at least 10 s; pointing at it, focusing inside it or leaving the window holds it, and
// it goes on with what was left once the last hold ends. No page needed.
// Usage: node --import tsx scripts/toast-check.mts
import { TOAST_MIN_LEFT, countdown, toastMs, type Clock } from '../web/ui/toast-timer.ts';

let failed = 0;
const check = (name: string, ok: boolean, detail?: unknown) => {
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail === undefined ? '' : `  ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`}`);
};

// A clock that moves only when told to.
function pretendClock() {
  let now = 0;
  let next = 1;
  const due = new Map<number, { at: number; fn: () => void }>();
  const clock: Clock = {
    now: () => now,
    later: (fn, ms) => {
      due.set(next, { at: now + ms, fn });
      return next++;
    },
    cancel: (id) => void due.delete(id as number),
  };
  const pass = (ms: number) => {
    const end = now + ms;
    for (;;) {
      const first = [...due.entries()].sort((a, b) => a[1].at - b[1].at)[0];
      if (!first || first[1].at > end) break;
      due.delete(first[0]);
      now = first[1].at;
      first[1].fn();
    }
    now = end;
  };
  return { clock, pass };
}
const undo = { label: 'Undo', onClick: () => {} };

// ---- how long ---------------------------------------------------------------------------------------------------
check('a plain toast stays 4.2 s', toastMs({}) === 4200, toastMs({}));
check('a failure stays 7 s', toastMs({ tone: 'danger' }) === 7000, toastMs({ tone: 'danger' }));
check('a toast with an action stays 10 s', toastMs({ action: undo }) === 10_000, toastMs({ action: undo }));
check('a failure with an action stays 10 s', toastMs({ tone: 'danger', action: undo }) === 10_000, toastMs({ tone: 'danger', action: undo }));
check('a shorter time asked for a toast with an action still gives 10 s', toastMs({ action: undo, ms: 6000 }) === 10_000, toastMs({ action: undo, ms: 6000 }));
check('a longer time asked for is kept', toastMs({ action: undo, ms: 15_000 }) === 15_000 && toastMs({ ms: 6000 }) === 6000);

// ---- the countdown ------------------------------------------------------------------------------------------------
{
  const { clock, pass } = pretendClock();
  let gone = 0;
  countdown(toastMs({ action: undo }), () => gone++, clock);
  pass(9_999);
  check('a toast with an action is still there after 9.999 s', gone === 0);
  pass(1);
  check('and closes at 10 s, once', gone === 1, gone);
  pass(20_000);
  check('it never closes twice', gone === 1, gone);
}
{
  const { clock, pass } = pretendClock();
  let gone = 0;
  const c = countdown(10_000, () => gone++, clock);
  pass(3000);
  c.hold('away', true); // the window loses focus
  pass(60_000);
  check('nothing closes while the window is in the background', gone === 0);
  c.hold('away', false); // back
  pass(6999);
  check('back in the window, the 7 s that were left start again', gone === 0);
  pass(1);
  check('and then it closes', gone === 1, gone);
}
{
  const { clock, pass } = pretendClock();
  let gone = 0;
  const c = countdown(10_000, () => gone++, clock);
  c.hold('away', true); // shown while the window was already in the background
  pass(30_000);
  check('a toast that appears while the window is in the background waits for it', gone === 0);
  c.hold('away', false);
  pass(9_999);
  check('and then gets its whole 10 s', gone === 0);
  pass(1);
  check('closing at the end of them', gone === 1, gone);
}
{
  const { clock, pass } = pretendClock();
  let gone = 0;
  const c = countdown(10_000, () => gone++, clock);
  pass(2000);
  c.hold('focus', true); // Tab into the toast
  c.hold('away', true); // then leave the window
  c.hold('away', false); // come back: focus is still inside
  pass(60_000);
  check('one hold ending does not start the countdown while another still holds it', gone === 0);
  c.hold('focus', false);
  pass(7999);
  check('when the last hold ends, what was left runs on', gone === 0);
  pass(1);
  check('and the toast closes', gone === 1, gone);
}
{
  const { clock, pass } = pretendClock();
  let gone = 0;
  const c = countdown(4200, () => gone++, clock);
  pass(4100);
  c.hold('pointer', true);
  pass(10_000);
  c.hold('pointer', false);
  pass(TOAST_MIN_LEFT - 1);
  check(`after a hold near the end, at least ${TOAST_MIN_LEFT / 1000} s are left`, gone === 0);
  pass(1);
  check('then it closes', gone === 1, gone);
}
{
  const { clock, pass } = pretendClock();
  let gone = 0;
  const c = countdown(4200, () => gone++, clock);
  c.hold('pointer', true);
  c.hold('pointer', true); // the same hold twice is one hold
  c.hold('pointer', false);
  pass(4200);
  check('the same hold given twice is let go by one end', gone === 1, gone);
}
{
  const { clock, pass } = pretendClock();
  let gone = 0;
  const c = countdown(4200, () => gone++, clock);
  c.stop(); // closed with ×, or the page went away
  c.hold('away', true);
  c.hold('away', false);
  pass(20_000);
  check('a stopped countdown never closes the toast again', gone === 0, gone);
}

console.log(failed ? `\n${failed} check(s) failed` : '\nAll toast checks passed');
process.exit(failed ? 1 : 0);
