// The projects feature: a person's named groups of chats, files and standing instructions.
// A chat in a project gets the instructions in its system prompt and searches the project's files first.
import type { Feature } from '../feature.ts';
import type { User } from '../policy.ts';
import { registerSearchProvider } from '../search.ts';
import { setProjectResolver } from '../agent/harness.ts';
import { setThreadDocScope } from '../kb/search.ts';
import { docById, docTitle, userMaySee } from '../kb/store.ts';
import { router } from './routes.ts';
import { listProjects, projectDocIds, threadProject } from './store.ts';

const FILES_NAMED = 20;

/** The project's own documents the person may still see, newest first. */
function visibleDocs(user: User, projectId: string) {
  return projectDocIds(projectId)
    .map((id) => docById(id))
    .filter((d): d is NonNullable<typeof d> => !!d && userMaySee(user, d));
}

/** The block a chat in a project adds to its system prompt: whose project, its instructions, its files. */
export function projectBlock(threadId: string, user: User): string | null {
  const p = threadProject(threadId, user.id);
  if (!p) return null;
  const docs = visibleDocs(user, p.id);
  const lines = [`This conversation is in the person's project "${p.name}".`];
  if (p.instructions?.trim())
    lines.push(
      "The person's standing instructions for every chat in this project. Follow them, within the rules above:",
      '<project_instructions>',
      p.instructions.trim(),
      '</project_instructions>',
    );
  if (docs.length) {
    const named = docs.slice(0, FILES_NAMED).map((d) => `"${docTitle(d)}"`).join(', ');
    const more = docs.length > FILES_NAMED ? ` and ${docs.length - FILES_NAMED} more` : '';
    lines.push(`Project files: ${named}${more}. Answer from these first: search_knowledge looks in them before the rest of the library. Cite them as [n] like any source.`);
  }
  return lines.join('\n');
}

registerSearchProvider('projects', (user, q, limit) => {
  const needle = q.trim().toLowerCase();
  const rows = listProjects(user.id);
  const found = needle ? rows.filter((p) => p.name.toLowerCase().includes(needle) || (p.instructions || '').toLowerCase().includes(needle)) : rows.slice(0, 3);
  const ar = user.locale === 'ar';
  return found.slice(0, limit).map((p) => ({
    kind: 'project' as const,
    id: p.id,
    title: p.name,
    subtitle: ar ? `مشروع · المحادثات ${p.chats} · الملفات ${p.files}` : `Project · ${p.chats} ${p.chats === 1 ? 'chat' : 'chats'} · ${p.files} ${p.files === 1 ? 'file' : 'files'}`,
    href: `#/project/${p.id}`,
    icon: 'folder',
  }));
});

export const feature: Feature = {
  id: 'projects',
  register(api) {
    api.route('/projects', router);
  },
  start() {
    setProjectResolver(projectBlock);
    setThreadDocScope((threadId, user) => {
      const p = threadProject(threadId, user.id);
      return p ? projectDocIds(p.id) : null;
    });
  },
};
