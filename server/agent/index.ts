// The agent feature: conversations, jobs, the harness loop, approvals and questions.
import type { Feature } from '../feature.ts';
import { registerSearchProvider } from '../search.ts';
import { registerTopicGuard, registerTopicView } from '../events.ts';
import { getUserById } from '../auth.ts';
import type { User } from '../policy.ts';
import { DATA_CLASSES } from '../config.ts';
import { all } from '../db.ts';
import { router } from './routes.ts';
import { chatImportRouter } from './chat-import.ts';
import { registerCoreTools } from './core-tools.ts';
import { registerHelperTool } from './helpers.ts';
import { registerReadyTool } from './ready.ts';
import { resetHarness, canViewJob, noteJobViewed, planResume, resumePlanned, workScopeSql } from './harness.ts';
import { getJob, getThread, searchMessages, type JobRow } from './store.ts';
import { mayReadThread, noteThreadViewed, ownLocked } from './threadAccess.ts';
import './store.ts';

// Live job and conversation events follow the same access rules as the REST endpoints.
registerTopicGuard('job:', (u, id) => {
  const j = getJob(id);
  const user = getUserById(u.id);
  if (!j || !user || !canViewJob(user, j)) return false;
  // Following someone else's work as it happens is a reading of it, written like one.
  noteJobViewed(user, j);
  return true;
});
// Asked again for every event: work that rises above a listener's clearance while they follow it, or a
// listener whose clearance or part in it changed, is sent nothing more. Its owner hears all of it.
registerTopicView('job:', (u, id) => {
  if (getJob(id)?.user_id === u.id) return null;
  return (ev) => {
    const j = getJob(id);
    const user = getUserById(u.id);
    return j && user && canViewJob(user, j) ? ev : null;
  };
});
// A conversation follows the REST route's rule (threadAccess): its owner, or an administrator cleared for what
// it holds, and following someone else's conversation live is a reading of it, written like one. A conversation
// brought in from another assistant's export is its owner's alone.
registerTopicGuard('thread:', (u, id) => {
  const t = getThread(id);
  const user = getUserById(u.id);
  if (!t || !user || !mayReadThread(user, t)) return false;
  noteThreadViewed(user, t);
  return true;
});
// Asked again for every event: a conversation that rises above a listener's clearance while they follow it, or a
// listener whose clearance or role changed, is sent nothing more. Its owner hears all of it.
registerTopicView('thread:', (u, id) => {
  // Its owner hears all of it, unless their clearance is lowered meanwhile below what it holds.
  if (getThread(id)?.user_id === u.id && getUserById(u.id)?.clearance === DATA_CLASSES[DATA_CLASSES.length - 1]) return null;
  return (ev) => {
    const t = getThread(id);
    const user = getUserById(u.id);
    return t && user && mayReadThread(user, t) ? ev : null;
  };
});

registerSearchProvider('chats', (user, q, limit) => {
  const like = `%${q.replace(/[%_]/g, '')}%`;
  // Side chats belong to the conversation they were asked beside, so they are found there, not here.
  // With words, what the person archived is found too, after the rest and marked so (#779), but not the copies kept
  // from before an edit, which repeat their conversation. Without words, only the recent ones in the list.
  const rows = q
    ? all<any>("SELECT id, title, updated_at, kind, archived FROM threads WHERE user_id = ? AND (archived = 0 OR version_of IS NULL) AND kind != 'side' AND title LIKE ? ORDER BY archived, updated_at DESC LIMIT ?", user.id, like, limit)
    : all<any>("SELECT id, title, updated_at, kind, archived FROM threads WHERE user_id = ? AND archived = 0 AND kind != 'side' ORDER BY updated_at DESC LIMIT ?", user.id, Math.min(limit, 5));
  const shelved = user.locale === 'ar' ? 'مؤرشفة' : 'Archived';
  const icon = (kind: string) => (kind === 'task' || kind === 'agent' ? 'bot' : kind === 'branch' ? 'git-branch' : kind === 'meeting' ? 'users' : 'message-square');
  // A meeting opens on its own page: the transcript beside the conversation.
  const href = (id: string, kind: string) => (kind === 'meeting' ? `#/meeting/${id}` : `#/chat/${id}`);
  // A conversation that holds more than the person's clearance now covers is not found by its words or title.
  const found = rows.filter((r) => !ownLocked(user, r.id)).map((r) => ({ kind: 'chat' as const, id: r.id, title: r.title, subtitle: r.updated_at.slice(0, 10), href: href(r.id, r.kind), icon: icon(r.kind), ...(r.archived ? { badge: shelved } : {}) }));
  // Then conversations whose messages mention it, with the words around the match.
  if (q.trim().length >= 2 && found.length < limit) {
    const have = new Set(found.map((f) => f.id));
    for (const h of searchMessages(user.id, q, { limit, prefix: true, archived: true })) {
      if (found.length >= limit) break;
      if (have.has(h.thread_id) || ownLocked(user, h.thread_id)) continue;
      found.push({ kind: 'chat' as const, id: h.thread_id, title: h.title, subtitle: h.snippets[0]?.text || h.updated_at.slice(0, 10), href: href(h.thread_id, h.kind), icon: icon(h.kind), ...(h.archived ? { badge: shelved } : {}) });
    }
  }
  return found;
}, ['chat']);

// Work by its title (issues 71 and 647). canViewJob decides each piece, so what it turns down never takes the places
// of what it allows. The person's own work is read by its index on who made it, so it is always found however much
// else matches. Other people's work that the person could have a part in (workScopeSql) comes from the jobs' text
// index, newest first and at most the newest 2,000 that match, so a word in every title does not read them all.
// Fewer than three characters is too short for that index: then only the person's own work is searched.
const DEEPEST = 2000;
export function searchWork(user: User, q: string, limit: number) {
  const text = q.trim();
  if (!text) return [];
  const visible = (ids: { id: string }[]) => ids.map((r) => getJob(r.id)).filter((j): j is JobRow => !!j && canViewJob(user, j));
  const own = visible(all<{ id: string }>("SELECT id FROM jobs WHERE user_id = ? AND origin != 'chat' AND title LIKE ? ORDER BY created_at DESC LIMIT ?", user.id, `%${text.replace(/[%_]/g, '')}%`, limit));
  const others: JobRow[] = [];
  if ([...text].length >= 3) {
    const scope = workScopeSql(user);
    const page = limit * 3;
    for (let at = 0; others.length < limit && at < 5 * page; at += page) {
      const ids = all<{ id: string }>(
        `SELECT j.id FROM (SELECT rowid AS n FROM job_text WHERE job_text MATCH ? ORDER BY rowid DESC LIMIT ${DEEPEST}) m
         JOIN job_text_rows r ON r.n = m.n JOIN jobs j ON j.id = r.job_id
         WHERE j.user_id != ? AND j.origin != 'chat' AND ${scope.sql} ORDER BY m.n DESC LIMIT ? OFFSET ?`,
        `title : "${text.replace(/"/g, '""')}"`,
        user.id,
        ...scope.params,
        page,
        at,
      );
      others.push(...visible(ids).slice(0, limit - others.length));
      if (ids.length < page) break;
    }
  }
  const found = [...own, ...others].sort((a, b) => (b.created_at || '').localeCompare(a.created_at || '')).slice(0, limit);
  return found.map((j) => ({ kind: 'job' as const, id: j.id, title: j.title, subtitle: `${j.status} · ${j.created_at.slice(0, 10)}`, href: j.thread_id && j.user_id === user.id ? `#/chat/${j.thread_id}` : `#/activity?job=${j.id}`, icon: 'activity' }));
}
registerSearchProvider('jobs', searchWork, ['job']);

export const feature: Feature = {
  id: 'agent',
  register(api) {
    registerCoreTools();
    registerHelperTool();
    registerReadyTool();
    api.route('/', router);
    // Bring your chats (#275): a person's conversations from ChatGPT or Claude, and all of theirs as one file.
    api.route('/me', chatImportRouter);
  },
  start() {
    // Interrupted work that can carry on is kept; the rest is stopped so nobody waits on it.
    planResume();
  },
  ready() {
    resumePlanned();
  },
  reset() {
    resetHarness();
  },
};
