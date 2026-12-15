// Who may open a conversation that is not their own, and the record that they did (#14). The rule is the one
// work follows (jobAccess in harness.ts): an administrator may read another person's conversation only when
// their clearance covers what it holds, and each reading is written to the activity record. A conversation
// brought in from another assistant's export stays its owner's alone. The conversation's page, its side chats,
// its files, the files attached in it and its live stream all ask here.
import { getUserById } from '../auth.ts';
import { can, type User } from '../policy.ts';
import { classRank, DATA_CLASSES } from '../config.ts';
import { CLASS_AR, className, cleared, ownCleared, viewedOnce } from './clearance.ts';
import { threadClass, type ThreadRow } from './store.ts';

/**
 *   own    it is theirs, and their clearance as it is now covers it (ownCleared).
 *   class  … also its owner when their clearance was lowered below what it holds.
 *   view   it is someone else's, they are an administrator, and their clearance covers its class.
 *   class  the same administrator when their clearance does not cover it: nothing of it is shown.
 *   null   everyone else, and every administrator for a conversation brought in from an export.
 */
export function threadAccess(user: User, t: Pick<ThreadRow, 'id' | 'user_id' | 'imported_from'>): 'own' | 'view' | 'class' | null {
  if (t.user_id === user.id) return ownCleared(user, threadClass(t.id)) ? 'own' : 'class';
  if (t.imported_from || !can(user, 'admin')) return null;
  return cleared(user, threadClass(t.id)) ? 'view' : 'class';
}

/** Whether the person may read the conversation (its owner, or an administrator cleared for it). */
export const mayReadThread = (user: User, t: Pick<ThreadRow, 'id' | 'user_id' | 'imported_from'>) => {
  const a = threadAccess(user, t);
  return a === 'own' || a === 'view';
};

/**
 * Someone other than its owner opened a conversation (its page, its files, an attachment in it, its live
 * stream): written to the activity record once for that person, that conversation and that day. The line names
 * whose conversation and its class, never its title or what was said.
 */
export function noteThreadViewed(user: Pick<User, 'id' | 'name'>, t: Pick<ThreadRow, 'id' | 'user_id' | 'kind'>) {
  if (t.user_id === user.id) return;
  const cls = threadClass(t.id);
  viewedOnce({
    user,
    action: 'thread.viewed',
    subject: t.id,
    summary: `${user.name} opened a conversation of ${getUserById(t.user_id)?.name || 'another person'} (${className(cls)})`,
    data: { dataClass: cls, kind: t.kind, owner: t.user_id },
  });
}

/** Whether one of the person's own conversations holds more than their clearance now covers (see ownCleared). */
export const ownLocked = (user: Pick<User, 'clearance'>, threadId: string) => classRank(user.clearance) < classRank(DATA_CLASSES[DATA_CLASSES.length - 1]) && !ownCleared(user, threadClass(threadId));

/**
 * The title a list shows for one of the person's own conversations: its own, or, when their clearance no longer
 * covers what it holds, a plain line naming its class (a written title can carry what was read).
 */
export function listedTitle(user: Pick<User, 'clearance' | 'locale'>, t: { id: string; title: string }): string {
  if (!ownLocked(user, t.id)) return t.title;
  const c = threadClass(t.id);
  return user.locale === 'ar' ? `محادثة بتصنيف «${CLASS_AR[c]}»` : `A ${className(c)} conversation`;
}

/** The refusal for someone whose clearance does not cover the conversation, in their language. */
export const aboveClearance = (u: Pick<User, 'locale'>) => (u.locale === 'ar' ? 'مستوى اطلاعك لا يغطي ما تحويه هذه المحادثة.' : 'Your clearance does not cover what this conversation holds.');
