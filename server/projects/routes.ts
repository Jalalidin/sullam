// REST for projects: /api/projects. Every project belongs to one person; nobody else sees it.
import { Hono } from 'hono';
import { requireUser, type AppEnv } from '../auth.ts';
import { docById, docSummary, userMaySee } from '../kb/store.ts';
import { getThread } from '../agent/store.ts';
import * as P from './store.ts';

export const router = new Hono<AppEnv>();
router.use('*', requireUser);

const body = async (c: any) => (await c.req.json().catch(() => ({}))) as Record<string, any>;
const nameOf = (v: unknown) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, P.NAME_MAX);
const notFound = (c: any) => c.json({ error: 'Project not found' }, 404);
const brief = (p: P.ProjectRow) => ({ id: p.id, name: p.name, archived: !!p.archived, updated_at: p.updated_at });

router.get('/', (c) => {
  const u = c.get('user');
  const rows = P.listProjects(u.id, { archived: c.req.query('archived') === '1' });
  return c.json({ projects: rows.map((p) => ({ ...brief(p), chats: p.chats, files: p.files })) });
});

router.post('/', async (c) => {
  const u = c.get('user');
  const name = nameOf((await body(c)).name);
  if (!name) return c.json({ error: 'Give the project a name.' }, 400);
  return c.json({ project: brief(P.createProject(u.id, name)) });
});

/** The files of a project this person may still see, newest first. */
function files(u: any, projectId: string) {
  return P.projectDocIds(projectId)
    .map((id) => docById(id))
    .filter((d): d is NonNullable<typeof d> => !!d && userMaySee(u, d))
    .map((d) => docSummary(d));
}

router.get('/:id', (c) => {
  const u = c.get('user');
  const p = P.ownProject(u.id, c.req.param('id'));
  if (!p) return notFound(c);
  return c.json({ project: { ...brief(p), instructions: p.instructions || '' }, chats: P.projectThreads(p.id), files: files(u, p.id) });
});

router.patch('/:id', async (c) => {
  const u = c.get('user');
  const p = P.ownProject(u.id, c.req.param('id'));
  if (!p) return notFound(c);
  const b = await body(c);
  const name = b.name === undefined ? undefined : nameOf(b.name);
  if (name === '') return c.json({ error: 'Give the project a name.' }, 400);
  let instructions: string | null | undefined;
  if (b.instructions !== undefined) {
    instructions = String(b.instructions ?? '').trim();
    if (instructions.length > P.INSTRUCTIONS_MAX) return c.json({ error: `Instructions are ${P.INSTRUCTIONS_MAX.toLocaleString('en')} characters at most.` }, 400);
    instructions ||= null;
  }
  const next = P.updateProject(p.id, { name, instructions, archived: b.archived === undefined ? undefined : !!b.archived })!;
  return c.json({ project: { ...brief(next), instructions: next.instructions || '' } });
});

// Files: Library documents linked to the project. Removing one leaves the document in the Library.
router.post('/:id/docs', async (c) => {
  const u = c.get('user');
  const p = P.openProject(u.id, c.req.param('id'));
  if (!p) return notFound(c);
  const ids: string[] = (await body(c).then((b) => (Array.isArray(b.docIds) ? b.docIds : [b.docId]))).filter(Boolean).map(String).slice(0, 50);
  if (!ids.length) return c.json({ error: 'Choose a document.' }, 400);
  for (const id of ids) {
    const d = docById(id);
    if (!d || !userMaySee(u, d)) return c.json({ error: 'Document not found' }, 404);
  }
  for (const id of ids) P.linkDoc(p.id, id);
  return c.json({ files: files(u, p.id) });
});

router.delete('/:id/docs/:docId', (c) => {
  const u = c.get('user');
  const p = P.ownProject(u.id, c.req.param('id'));
  if (!p) return notFound(c);
  P.unlinkDoc(p.id, c.req.param('docId'));
  return c.json({ files: files(u, p.id) });
});

// Moving a chat in or out. Only chats and branches: tasks stay under Agent, side chats follow their conversation.
const movable = (u: { id: string }, threadId: string) => {
  const t = getThread(threadId);
  return t && t.user_id === u.id && (P.PROJECT_KINDS as readonly string[]).includes(t.kind) ? t : undefined;
};

router.put('/:id/threads/:threadId', (c) => {
  const u = c.get('user');
  const p = P.openProject(u.id, c.req.param('id'));
  if (!p) return notFound(c);
  const t = movable(u, c.req.param('threadId'));
  if (!t) return c.json({ error: 'Conversation not found' }, 404);
  P.setThreadProject(t.id, p.id);
  return c.json({ thread: getThread(t.id), project: brief(p) });
});

router.delete('/:id/threads/:threadId', (c) => {
  const u = c.get('user');
  const p = P.ownProject(u.id, c.req.param('id'));
  if (!p) return notFound(c);
  const t = movable(u, c.req.param('threadId'));
  if (!t || t.project_id !== p.id) return c.json({ error: 'Conversation not found' }, 404);
  P.setThreadProject(t.id, null);
  return c.json({ thread: getThread(t.id) });
});
