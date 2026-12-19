// Needs you, the parts that need no page: what one line is, its icon, and where going through them one at a time
// moves next (OneAtATime.tsx, the Activity page, Home on a phone).

/** One line of Needs you, as the activity summary sends it (server/agent/attention.ts). */
export interface NeedItem {
  id: string;
  kind: string;
  title: string;
  titleAr?: string;
  detail?: string;
  detailAr?: string;
  href: string;
  at: string;
  jobId?: string | null;
  from?: string;
  fromAr?: string;
  count?: number;
}

const NEED_ICON: Record<string, string> = { approval: 'shield-check', signoff: 'stamp', proactive: 'radar', question: 'message-circle-question', review: 'file-pen-line', lesson: 'graduation-cap', rung: 'chevrons-up', gap: 'circle-help' };
export const needIcon = (kind: string) => NEED_ICON[kind] || 'bell';

/** Where to go after `at` once `done` holds what was answered: the next one still waiting, after it and then from
 *  the top; null when nothing is left. */
export function nextWaiting(ids: string[], at: number, done: ReadonlySet<string>): number | null {
  for (let k = 1; k <= ids.length; k++) {
    const i = (at + k) % ids.length;
    if (!done.has(ids[i])) return i;
  }
  return null;
}
