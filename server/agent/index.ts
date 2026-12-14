// The agent feature: conversations, jobs, the harness loop, approvals and questions.
import type { Feature } from '../feature.ts';
import { registerSearchProvider } from '../search.ts';
import { registerTopicGuard, registerTopicView } from '../events.ts';
import { getUserById } from '../auth.ts';
import { DATA_CLASSES } from '../config.ts';
import { all } from '../db.ts';
import { router } from './routes.ts';
import { chatImportRouter } from './chat-import.ts';
import { registerCoreTools } from './core-tools.ts';
import { registerHelperTool } from './helpers.ts';
import { registerReadyTool } from './ready.ts';
import { resetHarness, canViewJob, noteJobViewed, planResume, resumePlanned } from './harness.ts';
import { getJob, getThread, searchMessages } from './store.ts';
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
});

registerSearchProvider('jobs', (user, q, limit) => {
  if (!q) return [];
  const like = `%${q.replace(/[%_]/g, '')}%`;
  const rows = all<any>("SELECT id FROM jobs WHERE title LIKE ? AND origin != 'chat' ORDER BY created_at DESC LIMIT ?", like, limit * 3);
  return rows
    .map((r) => getJob(r.id)!)
    .filter((j) => j && canViewJob(user, j))
    .slice(0, limit)
    .map((j) => ({ kind: 'job' as const, id: j.id, title: j.title, subtitle: `${j.status} · ${j.created_at.slice(0, 10)}`, href: j.thread_id && j.user_id === user.id ? `#/chat/${j.thread_id}` : `#/activity?job=${j.id}`, icon: 'activity' }));
});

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
