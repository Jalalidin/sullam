// Projects: one person's named groups of chats, files and standing instructions.
// The chats are ordinary threads (threads.project_id); the files are Library documents, linked here.
import { all, get, run, tx, uid, now, registerMigration } from '../db.ts';
import { getThread, rowChanged, type ThreadListRow } from '../agent/store.ts';

registerMigration(
  '101_projects',
  `
CREATE TABLE projects (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  name TEXT NOT NULL,
  instructions TEXT,
  archived INTEGER DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX projects_user ON projects(user_id, archived, updated_at);
CREATE TABLE project_docs (
  project_id TEXT NOT NULL,
  doc_id TEXT NOT NULL,
  added_at TEXT NOT NULL,
  PRIMARY KEY (project_id, doc_id)
);
`,
);

export interface ProjectRow {
  id: string;
  user_id: string;
  name: string;
  instructions: string | null;
  archived: number;
  created_at: string;
  updated_at: string;
}
export type ProjectListRow = ProjectRow & { chats: number; files: number };

export const NAME_MAX = 80;
export const INSTRUCTIONS_MAX = 4000;
/** Chat kinds a project holds. Tasks stay under Agent; side chats follow their conversation. */
export const PROJECT_KINDS = ['chat', 'branch'] as const;

const counts = `(SELECT COUNT(*) FROM threads t WHERE t.project_id = p.id AND t.archived = 0 AND t.kind IN ('chat', 'branch')) AS chats,
  (SELECT COUNT(*) FROM project_docs d WHERE d.project_id = p.id) AS files`;

export function listProjects(userId: string, opts: { archived?: boolean } = {}) {
  const which = opts.archived ? '' : ' AND p.archived = 0';
  return all<ProjectListRow>(`SELECT p.*, ${counts} FROM projects p WHERE p.user_id = ?${which} ORDER BY p.archived, p.updated_at DESC`, userId);
}

export const getProject = (id: string) => get<ProjectRow>('SELECT * FROM projects WHERE id = ?', id);

/** The person's own project, or nothing: every route and hook goes through this check. */
export function ownProject(userId: string, id: string) {
  const p = getProject(id);
  return p && p.user_id === userId ? p : undefined;
}
/** The person's own project that is not archived: the only kind new chats and files go into. */
export function openProject(userId: string, id: string) {
  const p = ownProject(userId, id);
  return p && !p.archived ? p : undefined;
}

export function createProject(userId: string, name: string): ProjectRow {
  const id = uid('pj_');
  const at = now();
  run('INSERT INTO projects (id, user_id, name, instructions, archived, created_at, updated_at) VALUES (?, ?, ?, NULL, 0, ?, ?)', id, userId, name, at, at);
  return getProject(id)!;
}

export function updateProject(id: string, patch: { name?: string; instructions?: string | null; archived?: boolean }) {
  const p = getProject(id);
  if (!p) return undefined;
  run(
    'UPDATE projects SET name = ?, instructions = ?, archived = ?, updated_at = ? WHERE id = ?',
    patch.name ?? p.name,
    patch.instructions === undefined ? p.instructions : patch.instructions,
    patch.archived === undefined ? p.archived : patch.archived ? 1 : 0,
    now(),
    id,
  );
  return getProject(id)!;
}

const touch = (id: string) => run('UPDATE projects SET updated_at = ? WHERE id = ?', now(), id);

/** A project's chats, pinned first, then newest, shaped like the history's rows. */
export function projectThreads(projectId: string, limit = 200) {
  return all<ThreadListRow>(
    `SELECT t.*, (SELECT status FROM jobs j WHERE j.thread_id = t.id ORDER BY created_at DESC LIMIT 1) AS last_status,
            (SELECT id FROM jobs j WHERE j.thread_id = t.id ORDER BY created_at DESC LIMIT 1) AS last_job
     FROM threads t WHERE t.project_id = ? AND t.archived = 0 AND t.kind IN ('chat', 'branch') ORDER BY t.pinned DESC, t.updated_at DESC LIMIT ?`,
    projectId,
    limit,
  );
}

/** Put a chat into a project, or take it out (null). Its side chats go with it, so they read the same instructions. */
export function setThreadProject(threadId: string, projectId: string | null) {
  const before = getThread(threadId)?.project_id ?? null;
  tx(() => {
    run('UPDATE threads SET project_id = ? WHERE id = ?', projectId, threadId);
    run("UPDATE threads SET project_id = ? WHERE parent_id = ? AND kind = 'side'", projectId, threadId);
  });
  if (projectId) touch(projectId);
  if (before && before !== projectId) touch(before);
  // It leaves the history list (or comes back to it).
  rowChanged(threadId);
}

export const projectDocIds = (projectId: string) => all<{ doc_id: string }>('SELECT doc_id FROM project_docs WHERE project_id = ? ORDER BY added_at DESC', projectId).map((r) => r.doc_id);

export function linkDoc(projectId: string, docId: string) {
  run('INSERT OR IGNORE INTO project_docs (project_id, doc_id, added_at) VALUES (?, ?, ?)', projectId, docId, now());
  touch(projectId);
}
/** Takes a file out of the project. The document itself stays in the Library. */
export function unlinkDoc(projectId: string, docId: string) {
  run('DELETE FROM project_docs WHERE project_id = ? AND doc_id = ?', projectId, docId);
  touch(projectId);
}

/** The project a conversation belongs to, when it is its owner's. */
export function threadProject(threadId: string, userId: string) {
  const t = getThread(threadId);
  if (!t?.project_id || t.user_id !== userId) return undefined;
  return ownProject(userId, t.project_id);
}
