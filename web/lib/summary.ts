// Counts that drive the sidebar badges and Home ("needs you", running jobs). One shared poll per tab,
// refreshed by live events so badges move the moment something changes.
import { useEffect, useSyncExternalStore } from 'react';
import { api, hub } from './api.ts';

export interface Summary {
  counts: Record<string, number>; // needsYou, running, approvals, questions, unread, ...
  [k: string]: any;
}

let value: Summary = { counts: {} };
const subs = new Set<() => void>();
let timer: any = null;
let started = false;

async function refresh() {
  try {
    value = await api<Summary>('activity/summary');
    subs.forEach((f) => f());
  } catch {
    /* summary is optional; badges stay empty */
  }
}
export function refreshSummary(delay = 150) {
  clearTimeout(timer);
  timer = setTimeout(refresh, delay);
}

function start() {
  if (started) return;
  started = true;
  refresh();
  hub.subscribe({
    topics: null,
    fn: (ev) => {
      if (/^(job|approval|question|notification|lesson|rung|routine)/.test(ev.type)) refreshSummary();
    },
  });
  hub.onReady(() => refreshSummary(0));
  setInterval(() => refreshSummary(0), 60000);
}

export function useSummary(): Summary {
  useEffect(start, []);
  return useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => subs.delete(f);
    },
    () => value,
  );
}
