// Attachments: files, web links, pasted text and Library documents a person adds to one chat
// message. They are not Library documents: nobody else can find them and they are not indexed for
// search. Their text is read once when they are added, so later questions do not parse them again.
import { registerMigration, all, get, run, uid, now, J, hydrate } from '../db.ts';

registerMigration(
  '085_attachments',
  `
CREATE TABLE attachments (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL, kind TEXT NOT NULL, name TEXT NOT NULL, ext TEXT, mime TEXT,
  size INTEGER DEFAULT 0, sha256 TEXT, path TEXT, url TEXT, final_url TEXT, title TEXT, doc_kind TEXT,
  chunks_json TEXT, meta_json TEXT, classification TEXT NOT NULL DEFAULT 'internal',
  thread_id TEXT, message_id TEXT, library_doc TEXT, created_at TEXT, used_at TEXT
);
CREATE INDEX attachments_user ON attachments(user_id, created_at);
CREATE INDEX attachments_thread ON attachments(thread_id);
`,
);

export type AttachmentKind = 'file' | 'link' | 'text' | 'library';

/** One readable part of an attachment: a page, a slide, a group of rows, a section. */
export interface Part {
  label: string;
  heading?: string | null;
  section?: string | null;
  page?: number | null;
  text: string;
}

export interface AttachmentRow {
  id: string;
  user_id: string;
  kind: AttachmentKind;
  name: string;
  ext: string | null;
  mime: string | null;
  size: number;
  sha256: string | null;
  path: string | null;
  url: string | null;
  final_url: string | null;
  title: string | null;
  doc_kind: string | null;
  chunks: Part[] | null;
  meta: Record<string, any> | null;
  classification: string;
  thread_id: string | null;
  message_id: string | null;
  library_doc: string | null;
  created_at: string;
  used_at: string | null;
}

export function insertAttachment(a: Omit<AttachmentRow, 'id' | 'created_at' | 'used_at' | 'thread_id' | 'message_id'>): AttachmentRow {
  const id = uid('att_');
  run(
    `INSERT INTO attachments (id, user_id, kind, name, ext, mime, size, sha256, path, url, final_url, title, doc_kind, chunks_json, meta_json, classification, library_doc, created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    id,
    a.user_id,
    a.kind,
    a.name,
    a.ext,
    a.mime,
    a.size,
    a.sha256,
    a.path,
    a.url,
    a.final_url,
    a.title,
    a.doc_kind,
    J(a.chunks),
    J(a.meta),
    a.classification,
    a.library_doc,
    now(),
  );
  return getAttachment(id)!;
}

export const getAttachment = (id: string) => hydrate<AttachmentRow>(get('SELECT * FROM attachments WHERE id = ?', id));
/** What was attached in a conversation and in the one it hangs off: a side chat or a branch can read its parent's files. */
export const threadAttachments = (threadId: string) =>
  all('SELECT * FROM attachments WHERE thread_id = ? OR thread_id = (SELECT parent_id FROM threads WHERE id = ?) ORDER BY created_at', threadId, threadId).map((r) => hydrate<AttachmentRow>(r));

/** Only what was attached or made in this very conversation (not its parent's). */
export const ownAttachments = (threadId: string) => all('SELECT * FROM attachments WHERE thread_id = ?', threadId).map((r) => hydrate<AttachmentRow>(r));
export function linkAttachment(id: string, threadId: string, messageId: string) {
  run('UPDATE attachments SET thread_id = ?, message_id = COALESCE(message_id, ?), used_at = ? WHERE id = ?', threadId, messageId, now(), id);
}
/** A page the assistant read during a chat: kept with the conversation, but not as something the person attached. */
export function attachToThread(id: string, threadId: string) {
  run('UPDATE attachments SET thread_id = COALESCE(thread_id, ?), used_at = ? WHERE id = ?', threadId, now(), id);
}
/** What was read from it again (at a higher class), replacing what was read before. */
export function setParts(id: string, docKind: string, chunks: Part[], meta: Record<string, any>) {
  run('UPDATE attachments SET doc_kind = ?, chunks_json = ?, meta_json = ? WHERE id = ?', docKind, J(chunks), J(meta), id);
  return getAttachment(id)!;
}
export function setClassification(id: string, c: string) {
  run('UPDATE attachments SET classification = ? WHERE id = ?', c, id);
  return getAttachment(id)!;
}
export const attachmentsMadeBy = (jobId: string) => all("SELECT * FROM attachments WHERE json_extract(meta_json, '$.madeBy') = ? ORDER BY created_at", jobId).map((r) => hydrate<AttachmentRow>(r));
/** Adds to what is kept about an attachment, e.g. where a made file was saved. */
export function mergeMeta(id: string, add: Record<string, any>) {
  const a = getAttachment(id);
  if (a) run('UPDATE attachments SET meta_json = ? WHERE id = ?', J({ ...(a.meta || {}), ...add }), id);
}
/** Files read from the person's folders that still have a copy in Sullam's data folder (round 15's sweep). */
export const localReadCopies = () => all("SELECT * FROM attachments WHERE kind = 'file' AND path IS NOT NULL AND json_extract(meta_json, '$.localPath') IS NOT NULL").map((r) => hydrate<AttachmentRow>(r));
export const clearPath = (id: string) => run('UPDATE attachments SET path = NULL WHERE id = ?', id);
export const deleteAttachmentRow =(id: string) => run('DELETE FROM attachments WHERE id = ?', id);
