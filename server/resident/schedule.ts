// The clock: one croner job per goal that runs on a schedule, kept in step with the goals table. When it
// fires it only asks the router for a ticket; the router decides whether work may start.
import { Cron } from 'croner';
import * as R from './store.ts';
import { scheduled } from './router.ts';
import { cronOf, previousSlot, refreshTimeZone, TIME_ZONE } from './when.ts';

const clocks = new Map<string, { cron: Cron; pattern: string }>();
const ZONE_EVERY = 5 * 60_000;
let zoneTimer: NodeJS.Timeout | null = null;

/** The computer moved to another time zone: every clock is made again in the new one. */
export function checkZone() {
  if (!refreshTimeZone()) return false;
  for (const c of clocks.values()) c.cron.stop();
  clocks.clear();
  syncSchedules();
  return true;
}

/** Adds, changes and removes clocks so there is exactly one for each goal that is on and runs on a schedule. */
export function syncSchedules() {
  if (!zoneTimer) {
    zoneTimer = setInterval(() => {
      try {
        checkZone();
      } catch (e) {
        console.warn('[agent] time zone', (e as Error).message);
      }
    }, ZONE_EVERY);
    zoneTimer.unref();
  }
  const want = new Map<string, string>();
  for (const g of R.liveGoals()) {
    const p = cronOf(g.when);
    if (p) want.set(g.id, p);
  }
  for (const [id, c] of clocks) {
    if (want.get(id) === c.pattern) continue;
    c.cron.stop();
    clocks.delete(id);
  }
  for (const [id, pattern] of want) {
    if (clocks.has(id)) continue;
    try {
      const cron = new Cron(pattern, { timezone: TIME_ZONE, protect: true, unref: true }, () => {
        const g = R.getGoal(id);
        if (g && g.status === 'on') scheduled(g);
      });
      clocks.set(id, { cron, pattern });
    } catch (e) {
      console.warn('[agent] schedule', id, (e as Error).message);
    }
  }
  for (const id of want.keys()) {
    try {
      catchUpGoal(id);
    } catch (e) {
      console.warn('[agent] catch-up', id, (e as Error).message);
    }
  }
}

/** The latest slot before now, once, when an earlier ticket does not already cover it. A goal that has never run waits. */
function catchUpGoal(id: string) {
  const g = R.getGoal(id);
  if (!g || g.status !== 'on') return;
  const pattern = cronOf(g.when);
  if (!pattern) return;
  const slot = previousSlot(pattern);
  if (!slot) return;
  const slotIso = slot.toISOString();
  if (g.created_at > slotIso) return;
  if (R.openTicketFor(g.id)) return;
  const last = R.lastEndedFor(g.id);
  if (!last || last.created_at >= slotIso) return;
  scheduled(g, { due: slotIso });
}

export function nextFire(goalId: string) {
  return clocks.get(goalId)?.cron.nextRun()?.toISOString() ?? null;
}

export function stopSchedules() {
  for (const c of clocks.values()) c.cron.stop();
  clocks.clear();
  if (zoneTimer) clearInterval(zoneTimer);
  zoneTimer = null;
}
