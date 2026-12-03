// Settings → Tools and access, the folders part, and the plus menu's "Add a folder".
//   GET    /api/folders        the folders this person shared, and whether this installation can share any
//   POST   /api/folders        share a folder: { path } (the desktop app's folder picker gives it)
//   PATCH  /api/folders/:id    { canWrite } or { name }
//   DELETE /api/folders/:id    stop sharing it (the folder and its files stay as they are)
//   POST   /api/folders/peek   { path }: the file's text now, for the "before" side of an approval card
//   POST   /api/folders/locate { path }: where a file in a shared folder is on disk, for "Show in Finder"
//   POST   /api/folders/undo   { stepId }: put back what a finished write_file, move_file, copy_file or trash_file step changed
import { plainError } from '../errors.ts';
import fs from 'node:fs';
import path from 'node:path';
import { Hono } from 'hono';
import { requireUser, type AppEnv } from '../auth.ts';
import { config } from '../config.ts';
import { uid } from '../db.ts';
import { getJob, getStep, updateStep } from '../agent/store.ts';
import { record } from '../ledger.ts';
import { looksLikeText } from '../kb/formats.ts';
import { FolderError, grantable, holdsKey, resolvePath } from './access.ts';
import { addGrant, getGrant, listGrants, removeGrant, renameGrant, setGrantWrite } from './store.ts';
import { foldersOn, plannedMove } from './tools.ts';

export const foldersRouter = new Hono<AppEnv>();
foldersRouter.use('*', requireUser);

const view = (userId: string) => ({
  available: foldersOn(),
  folders: listGrants(userId).map((g) => ({ id: g.id, name: g.name, path: g.path, canWrite: g.can_write, added: g.created_at })),
});
const err = (e: unknown) => (e instanceof FolderError ? { error: e.message, status: e.status } : null);

foldersRouter.get('/', (c) => c.json(view(c.get('user').id)));

foldersRouter.post('/', async (c) => {
  const u = c.get('user');
  if (!foldersOn()) return c.json({ error: 'Folders on a computer can be shared in the Sullam desktop app only.' }, 400);
  const b = (await c.req.json().catch(() => ({}))) as any;
  let g;
  let fresh = true;
  try {
    const p = grantable(String(b?.path || ''));
    fresh = !listGrants(u.id).some((x) => x.path === p.path);
    const taken = new Set(listGrants(u.id).filter((x) => x.path !== p.path).map((x) => x.name.toLowerCase()));
    let name = p.name;
    for (let i = 2; taken.has(name.toLowerCase()); i++) name = `${p.name} ${i}`;
    g = addGrant(u.id, p.path, name);
  } catch (e) {
    const x = err(e);
    if (x) return c.json({ error: x.error }, x.status as 400);
    throw e;
  }
  // Sharing a folder that is already shared changes nothing, so it is not recorded again.
  if (fresh) record({ actor: u.id, actorType: 'user', action: 'folder.shared', subject: g.id, summary: `${u.name} shared the folder "${g.name}" with Sullam`, data: { name: g.name } });
  return c.json({ ...view(u.id), added: g.id });
});

foldersRouter.patch('/:id', async (c) => {
  const u = c.get('user');
  const g = getGrant(u.id, c.req.param('id'));
  if (!g) return c.json({ error: 'No such shared folder.' }, 404);
  const b = (await c.req.json().catch(() => ({}))) as any;
  if (typeof b?.canWrite === 'boolean' && b.canWrite !== g.can_write) {
    setGrantWrite(u.id, g.id, b.canWrite);
    record({ actor: u.id, actorType: 'user', action: 'folder.changed', subject: g.id, summary: `${u.name} ${b.canWrite ? 'allowed Sullam to change files (with approval) in' : 'made read-only'} "${g.name}"`, data: { canWrite: b.canWrite } });
  }
  if (typeof b?.name === 'string') {
    const name = b.name.replace(/[/\\\u0000-\u001f]/g, '').trim().slice(0, 60);
    if (!name) return c.json({ error: 'Give the folder a name.' }, 400);
    if (listGrants(u.id).some((x) => x.id !== g.id && x.name.toLowerCase() === name.toLowerCase())) return c.json({ error: 'Another shared folder already has that name.' }, 409);
    renameGrant(u.id, g.id, name);
  }
  return c.json(view(u.id));
});

foldersRouter.delete('/:id', (c) => {
  const u = c.get('user');
  const g = getGrant(u.id, c.req.param('id'));
  if (!g) return c.json({ error: 'No such shared folder.' }, 404);
  removeGrant(u.id, g.id);
  record({ actor: u.id, actorType: 'user', action: 'folder.unshared', subject: g.id, summary: `${u.name} stopped sharing the folder "${g.name}" with Sullam`, data: { name: g.name } });
  return c.json(view(u.id));
});

foldersRouter.post('/peek', async (c) => {
  const u = c.get('user');
  const b = (await c.req.json().catch(() => ({}))) as any;
  try {
    const r = resolvePath(u, b?.path);
    if (!r.stat) return c.json({ shown: r.shown, exists: false });
    if (!r.stat.isFile()) return c.json({ shown: r.shown, exists: true, folder: true });
    if (r.stat.size > 400_000) return c.json({ shown: r.shown, exists: true, size: r.stat.size, large: true });
    const buf = fs.readFileSync(r.abs);
    if (holdsKey(buf.subarray(0, 4096)) || !looksLikeText(buf)) return c.json({ shown: r.shown, exists: true, size: r.stat.size, binary: true });
    return c.json({ shown: r.shown, exists: true, size: r.stat.size, name: path.basename(r.abs), text: buf.toString('utf8') });
  } catch (e) {
    const x = err(e);
    if (x) return c.json({ error: x.error }, x.status as 400);
    throw e;
  }
});

foldersRouter.post('/locate', async (c) => {
  const u = c.get('user');
  const b = (await c.req.json().catch(() => ({}))) as any;
  try {
    const r = resolvePath(u, b?.path);
    return c.json({ shown: r.shown, abs: r.abs, exists: !!r.stat });
  } catch (e) {
    const x = err(e);
    if (x) return c.json({ error: x.error }, x.status as 400);
    throw e;
  }
});

// "Put it back" on a step in the work log. A changed file gets the version from before Sullam's change (the
// version there now is kept as well, so nothing is lost); a moved file goes back where it was; a copy is
// taken away into Sullam's keeping; a file in the Trash comes back where it was. Each step once.
const UNDOABLE = new Set(['write_file', 'move_file', 'copy_file', 'trash_file']);
foldersRouter.post('/undo', async (c) => {
  const u = c.get('user');
  const b = (await c.req.json().catch(() => ({}))) as any;
  const step = getStep(String(b?.stepId || ''));
  const job = step ? getJob(step.job_id) : null;
  if (!step || !job || job.user_id !== u.id) return c.json({ error: 'No such change.' }, 404);
  if (step.status !== 'done' || !UNDOABLE.has(String(step.tool))) return c.json({ error: 'Only a finished change to a file can be put back.' }, 400);
  const res = step.result || {};
  const data = res.data || {};
  if (res.undone) return c.json({ error: 'This change was already put back.', undone: res.undone }, 409);
  const undoDir = path.join(config.dataDir, 'folder-undo');
  let shown = '';
  try {
    if (step.tool === 'write_file') {
      const kept = typeof data.kept === 'string' ? path.resolve(data.kept) : '';
      if (!kept) return c.json({ error: 'Sullam made this file, so there is no earlier version to put back.' }, 409);
      if (!kept.startsWith(undoDir + path.sep) || !fs.existsSync(kept)) return c.json({ error: 'Sullam no longer keeps the earlier version of this file.' }, 410);
      const r = resolvePath(u, data.file?.shown, { write: true });
      if (r.abs !== data.file?.path) return c.json({ error: `${r.shown} is no longer the file Sullam changed.` }, 409);
      fs.mkdirSync(path.dirname(r.abs), { recursive: true });
      if (r.stat?.isFile()) fs.writeFileSync(path.join(undoDir, `${uid()}-${path.basename(r.abs)}`), fs.readFileSync(r.abs));
      const tmp = path.join(path.dirname(r.abs), `.${path.basename(r.abs)}.sullam-${uid()}`);
      try {
        fs.copyFileSync(kept, tmp);
        fs.renameSync(tmp, r.abs);
      } catch (e) {
        fs.rmSync(tmp, { force: true });
        return c.json({ error: `Could not put back ${r.shown}. ${plainError(e, 'Try again.', 'folder undo')}` }, 500);
      }
      shown = r.shown;
    } else if (step.tool === 'copy_file') {
      const r = resolvePath(u, data.file?.shown, { write: true });
      if (r.abs !== data.file?.path || !r.stat) return c.json({ error: `${r.shown} is no longer where Sullam put the copy.` }, 409);
      // Taken away, not deleted: the copy goes into Sullam's keeping, in case it was changed since.
      const away = path.join(undoDir, `${uid()}-${path.basename(r.abs)}`);
      fs.mkdirSync(undoDir, { recursive: true });
      try {
        fs.renameSync(r.abs, away);
      } catch (e: any) {
        if (e?.code !== 'EXDEV') return c.json({ error: `Could not take away ${r.shown}. ${plainError(e, 'Try again.', 'folder undo')}` }, 500);
        fs.cpSync(r.abs, away, { recursive: true, verbatimSymlinks: true });
        fs.rmSync(r.abs, { recursive: true });
      }
      shown = r.shown;
    } else if (step.tool === 'trash_file') {
      const trashed = typeof data.trashed === 'string' ? data.trashed : '';
      const back = resolvePath(u, data.file?.shown, { write: true });
      if (!trashed || back.abs !== data.file?.path) return c.json({ error: 'Open the Trash in Finder and choose Put Back.' }, 409);
      if (back.stat) return c.json({ error: `Something is at ${back.shown} again; open the Trash in Finder and choose Put Back, or rename it first.` }, 409);
      try {
        fs.mkdirSync(path.dirname(back.abs), { recursive: true });
        fs.renameSync(trashed, back.abs);
      } catch (e: any) {
        const why = e?.code === 'ENOENT' ? 'It is no longer in the Trash.' : 'macOS keeps Sullam out of the Trash: open the Trash in Finder and choose Put Back.';
        return c.json({ error: why }, 409);
      }
      shown = back.shown;
    } else {
      if (!data.from?.shown || !data.file?.shown) return c.json({ error: 'This move was made by an earlier version of Sullam and cannot be put back here.' }, 409);
      const m = plannedMove({ user: u }, { from: data.file.shown, to: data.from.shown });
      if (typeof m === 'string') return c.json({ error: m }, 409);
      if (m.from.abs !== data.file.path) return c.json({ error: `${m.from.shown} is no longer the file Sullam moved.` }, 409);
      fs.mkdirSync(path.dirname(m.to), { recursive: true });
      try {
        fs.renameSync(m.from.abs, m.to);
      } catch (e: any) {
        if (e?.code !== 'EXDEV') return c.json({ error: `Could not move ${m.from.shown} back: ${e?.message}` }, 500);
        fs.cpSync(m.from.abs, m.to, { recursive: true, errorOnExist: true, force: false });
        fs.rmSync(m.from.abs, { recursive: true });
      }
      shown = m.toShown;
    }
  } catch (e) {
    const x = err(e);
    if (x) return c.json({ error: x.error }, x.status as 400);
    throw e;
  }
  const undone = new Date().toISOString();
  updateStep(step.id, { result: { ...res, undone } });
  record({ actor: u.id, actorType: 'user', action: 'folder.undo', subject: step.id, summary: `${u.name} put back ${shown}`, data: { tool: step.tool, shown, jobId: job.id } });
  return c.json({ ok: true, shown, undone });
});
