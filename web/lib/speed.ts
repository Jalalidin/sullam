// How long the person waited, measured on their own device: from the tap on Send to the first words of
// the answer on their screen. The job keeps it (POST jobs/:id/seen) and Proof shows it next to the
// server's own marks, so a slow answer on the phone can be told apart from a slow model.
import { api } from './api.ts';

const taps = new Map<string, number>();
let lastTap = 0;

/** The person pressed Send. */
export const tapped = () => {
  lastTap = performance.now();
};

/** The server answered the send with this job: its wait started at the last tap. */
export const started = (jobId: string) => {
  if (lastTap) taps.set(jobId, lastTap);
  lastTap = 0;
  // A job whose words never arrive here (another page took over) is forgotten after a while.
  setTimeout(() => taps.delete(jobId), 10 * 60_000);
};

/** The first words of this job reached the screen. Sent once. */
export function firstWords(jobId: string) {
  const at = taps.get(jobId);
  if (at == null) return;
  taps.delete(jobId);
  void api(`jobs/${jobId}/seen`, { body: { tap: Math.round(performance.now() - at) } }).catch(() => {});
}

// A new conversation opens on its own page: what was just sent there is shown at once while the page loads.
let justSent: { threadId: string; text: string } | null = null;
export const setJustSent = (threadId: string, text: string) => {
  justSent = { threadId, text };
};
export function takeJustSent(threadId: string) {
  if (justSent?.threadId !== threadId) return null;
  const t = justSent.text;
  justSent = null;
  return t;
}
