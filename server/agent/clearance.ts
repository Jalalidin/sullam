// Data class and clearance, in one place. A person reads something that is not their own only when their
// clearance covers its class, whatever their role or seat; and the reading is written to the activity record.
// Job detail, proof of work, conversations, the unanswered-questions list, the activity record and the live
// streams all ask here, so they cannot disagree.
//
// The other half of the rule is in store.ts (threadClass): a conversation's class is the highest its work
// reached, and everything made from the conversation inherits it.
import { classRank, DATA_CLASSES, type DataClass } from '../config.ts';
import { get } from '../db.ts';
import { record } from '../ledger.ts';
import type { User } from '../policy.ts';

/** A stored class as a class: anything unknown or missing counts as Internal, as a piece of work starts. */
export const asClass = (c: DataClass | string | null | undefined): DataClass => (DATA_CLASSES.includes(c as DataClass) ? (c as DataClass) : 'internal');

/** The highest of some classes, and never below `floor`. */
export function highestClass(classes: Iterable<DataClass | string | null | undefined>, floor: DataClass = 'internal'): DataClass {
  let top = floor;
  for (const c of classes) if (c && DATA_CLASSES.includes(c as DataClass) && classRank(c) > classRank(top)) top = c as DataClass;
  return top;
}

/** Whether a person's clearance covers a class. */
export const cleared = (user: Pick<User, 'clearance'>, c: DataClass | string | null | undefined) => classRank(asClass(c)) <= classRank(user.clearance);
/**
 * Whether the person's own conversation, work or file of this class is still theirs to read: their clearance, as
 * it is now, covers it. Everything starts Internal, so Internal and below always are; what closes is material
 * above Internal once their clearance is lowered below it. It stays for an administrator cleared to it.
 */
export const ownCleared = (user: Pick<User, 'clearance'>, c: DataClass | string | null | undefined) => classRank(asClass(c)) <= Math.max(classRank(user.clearance), classRank('internal'));

/** The class as people read it in a refusal or a neutral line: "Secret", "Confidential". */
export const className = (c: DataClass | string | null | undefined) => {
  const k = asClass(c);
  return k[0].toUpperCase() + k.slice(1);
};
export const CLASS_AR: Record<DataClass, string> = { public: 'عامة', internal: 'داخلية', confidential: 'سرية', secret: 'سرية للغاية' };

/**
 * Writes that someone read a thing that is not their own: once for each person, thing and day, so a page
 * that reloads does not fill the record. The line names the reader and the kind of thing, with its class;
 * never what it says.
 */
export function viewedOnce(e: { user: Pick<User, 'id' | 'name'>; action: string; subject: string; summary: string; jobId?: string | null; deskId?: string | null; data?: Record<string, unknown> }) {
  const day = new Date().toISOString().slice(0, 10);
  if (get('SELECT 1 FROM ledger WHERE action = ? AND actor = ? AND subject = ? AND at >= ? LIMIT 1', e.action, e.user.id, e.subject, `${day}T00:00:00.000Z`)) return false;
  record({ actor: e.user.id, actorType: 'user', action: e.action, subject: e.subject, jobId: e.jobId ?? null, deskId: e.deskId ?? null, summary: e.summary, data: e.data });
  return true;
}
