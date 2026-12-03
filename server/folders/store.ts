// Folders on this computer that a person shared with Sullam. A grant is per person; it holds the
// folder's real path (symbolic links resolved when it was added) and whether files there may be
// changed. Changing a file still needs that person's approval every time, like any other change.
import { db, now, registerMigration, uid } from '../db.ts';

registerMigration(
  '200_folder_grants',
  `CREATE TABLE folder_grants (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    path TEXT NOT NULL,
    name TEXT NOT NULL,
    can_write INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    UNIQUE (user_id, path)
  );`,
);

export interface Grant {
  id: string;
  user_id: string;
  path: string;
  name: string;
  can_write: boolean;
  created_at: string;
}

const row = (r: any): Grant => ({ ...r, can_write: !!r.can_write });

export const listGrants = (userId: string): Grant[] => (db.prepare('SELECT * FROM folder_grants WHERE user_id = ? ORDER BY name COLLATE NOCASE').all(userId) as any[]).map(row);

export function getGrant(userId: string, id: string): Grant | null {
  const r = db.prepare('SELECT * FROM folder_grants WHERE id = ? AND user_id = ?').get(id, userId);
  return r ? row(r) : null;
}

/** Adds the folder, or returns the grant that already covers exactly this path. */
export function addGrant(userId: string, p: string, name: string): Grant {
  const had = db.prepare('SELECT * FROM folder_grants WHERE user_id = ? AND path = ?').get(userId, p);
  if (had) return row(had);
  const g = { id: uid('fg_'), user_id: userId, path: p, name, can_write: 1, created_at: now() };
  db.prepare('INSERT INTO folder_grants (id, user_id, path, name, can_write, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(g.id, g.user_id, g.path, g.name, g.can_write, g.created_at);
  return row(g);
}

export const setGrantWrite = (userId: string, id: string, on: boolean) => db.prepare('UPDATE folder_grants SET can_write = ? WHERE id = ? AND user_id = ?').run(on ? 1 : 0, id, userId);
export const renameGrant = (userId: string, id: string, name: string) => db.prepare('UPDATE folder_grants SET name = ? WHERE id = ? AND user_id = ?').run(name, id, userId);
/** Stops sharing the folder. The folder and its files are not touched. */
export const removeGrant = (userId: string, id: string) => db.prepare('DELETE FROM folder_grants WHERE id = ? AND user_id = ?').run(id, userId);
