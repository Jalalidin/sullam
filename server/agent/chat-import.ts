// Bring your chats (#275): a person's conversations from ChatGPT or Claude, from the export those apps give
// them (a .zip, or the conversations.json inside it), become conversations of theirs in Sullam, found by
// search like any other. And the other way: all of a person's own conversations in one file, in a shape
// this importer reads, so they can be brought into another Sullam.
//
// What comes in is text written somewhere else, so it is handled as data from start to end:
// - it is stored as the importing person's own conversations and nobody else's (an administrator does not
//   open them either), at the data class they choose: the one their attachments get unless they raise it,
//   never above their own clearance. threadDataClasses reads that class, so search_chats, read_chat, a
//   call, a summary and the work that continues one are raised to it;
// - only what the person and the assistant said, along the branch the conversation ended on: no system
//   text, no tool calls or results, no files, no hidden or reasoning parts;
// - nothing in it is a request: no work starts, no approval is asked, no memory note is made from it. In the
//   model's view it is background in a block of its own (upkeep.ts importedBlock); a conversation that holds
//   it counts as having read outside text (outside.ts), so what would stand after it waits for the person;
//   the memory review skips it (memory/dream.ts) and its addresses are not taken as the person's ask.
// The file is read defensively: within a size limit of its own (maxChatImportMb, 50 MB unless set, never
// above the upload limit, and checked on its route instead of it), unknown fields ignored, a conversation that cannot be
// read is skipped and counted, never the reason the whole import fails. One person brings in or removes one
// import at a time, and it is written and removed a part at a time, so a large export does not hold the
// database for everyone else.
import crypto from 'node:crypto';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import JSZip from 'jszip';
import { requireUser, type AppEnv } from '../auth.ts';
import { classRank, config, DATA_CLASSES, type DataClass } from '../config.ts';
import { all, get, J, now, run, tx, uid } from '../db.ts';
import { publish } from '../events.ts';
import { record } from '../ledger.ts';
import type { User } from '../policy.ts';
import { removeThreadFiles } from '../attachments/service.ts';
import { isPersonal } from '../workspace.ts';
import * as S from './store.ts';

/** How much one file may bring in. A conversation past a limit is cut or skipped; the import goes on. */
export const IMPORT_LIMITS = {
  /** Conversations in one file. */
  conversations: 20_000,
  /** Messages kept from one conversation (the first ones along its branch). */
  messages: 5_000,
  /** Nodes or messages read from one conversation, every branch counted. */
  nodes: 50_000,
  /** Characters kept from one message. */
  chars: 100_000,
  /** Messages brought in by one file, all conversations together. */
  total: 500_000,
  title: 120,
  /** Conversations written in one transaction (fewer when they hold chunkMessages messages); other work runs between parts. */
  chunk: 200,
  chunkMessages: 20_000,
};

export class ChatImportError extends Error {
  /** The same message in Arabic. */
  ar: string;
  status: 400 | 403 | 404 | 409 | 413;
  constructor(message: string, ar: string, status: 400 | 403 | 404 | 409 | 413 = 400) {
    super(message);
    this.ar = ar;
    this.status = status;
  }
}
const MB = 1024 * 1024;
/** The largest export one import reads, in MB, unzipped size included: config.maxChatImportMb (50 MB unless set), never above the upload limit. */
const limitMb = () => Math.min(config.maxChatImportMb, config.maxUploadMb);
const maxImportBytes = () => limitMb() * MB;
const mbText = () => String(Math.round(limitMb() * 10) / 10);
const NOT_EXPORT = () => new ChatImportError('This file is not a ChatGPT or Claude export. Choose the .zip the app sent you, or the conversations file inside it.', 'هذا الملف ليس تصديرًا من ChatGPT أو Claude. اختر ملف ‎.zip‎ الذي أرسله التطبيق، أو ملف المحادثات الذي بداخله.');
const TOO_LARGE = () => new ChatImportError(`The file is larger than ${mbText()} MB, the most one import reads.`, `الملف أكبر من ${mbText()} ميغابايت، وهو أكثر ما يقرؤه استيراد واحد.`, 413);
/** Refused while another import of the person's is coming in, or one is being removed. */
const busy = (userId: string) =>
  removing.has(userId)
    ? new ChatImportError('An import of yours is still being removed. Try again when it is done.', 'ما زال أحد استيراداتك قيد الإزالة. حاول مرة أخرى عند انتهاء ذلك.', 409)
    : new ChatImportError('Your other import is still being brought in. Try again when it is done.', 'ما زال استيرادك الآخر قيد الإحضار. حاول مرة أخرى عند انتهائه.', 409);

export interface ParsedMessage {
  role: 'user' | 'assistant';
  text: string;
  at: string | null;
}
export interface ParsedChat {
  /** Where it came from and its id there: the same conversation brought in again is known by it. */
  key: string;
  title: string;
  created: string | null;
  updated: string | null;
  /** From Sullam's own export only: how sensitive the conversation was where it came from. It is not brought in lower. */
  dataClass?: DataClass;
  messages: ParsedMessage[];
}
export interface ParsedExport {
  source: S.ImportSource;
  chats: ParsedChat[];
  /** Conversations in the file that could not be read, or held nothing said by the person or the assistant. */
  skipped: number;
}

const isObj = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown) => (typeof v === 'string' ? v : '');
const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
/** Text as it is kept: no NUL characters (SQLite and the search index stop at them), one kind of line break. */
const clean = (s: string) => s.replace(/\u0000/g, '').replace(/\r\n?/g, '\n').trim();
const MIN_DATE = Date.UTC(2000, 0, 1);
/** A date from an export: seconds (ChatGPT), milliseconds or ISO text (Claude, Sullam). Null when it is not one. */
export function isoOf(v: unknown): string | null {
  let ms: number;
  if (typeof v === 'number' && Number.isFinite(v)) ms = v < 1e11 ? v * 1000 : v;
  else if (typeof v === 'string' && v.trim()) ms = Date.parse(v);
  else return null;
  if (!Number.isFinite(ms) || ms < MIN_DATE || ms > Date.now() + 86400_000) return null;
  return new Date(ms).toISOString();
}
/** A key for a conversation the export gives no id for, from what it holds. */
const keyFrom = (title: string, created: string | null, first: string) => crypto.createHash('sha256').update(`${title}\n${created}\n${first}`).digest('hex').slice(0, 24);

// ---- ChatGPT -------------------------------------------------------------------------------------------
// A conversation is a tree: mapping holds every message by id, each with its parent and children (an edited
// question or a regenerated answer starts a branch). current_node is where the person left it; the branch
// they saw is the path from there up to the root.

function chatgptMessage(m: unknown): ParsedMessage | null {
  if (!isObj(m)) return null;
  const role = isObj(m.author) ? m.author.role : null;
  // system and tool messages, and anything else, stay behind.
  if (role !== 'user' && role !== 'assistant') return null;
  const meta = isObj(m.metadata) ? m.metadata : {};
  if (meta.is_visually_hidden_from_conversation || meta.is_user_system_message) return null;
  // An assistant message addressed to a tool (the browser, code) is a call, not something said.
  if (typeof m.recipient === 'string' && m.recipient !== 'all') return null;
  const content = isObj(m.content) ? m.content : null;
  // Text only: code, its output, browsing, reasoning and the person's custom instructions stay behind.
  if (!content || (content.content_type !== 'text' && content.content_type !== 'multimodal_text')) return null;
  // A picture's part is an object (an image stub with a pointer to a file that is not in the export).
  const parts = Array.isArray(content.parts) ? content.parts.filter((p: unknown): p is string => typeof p === 'string') : [];
  const text = clean(parts.join('\n'));
  if (!text) return null;
  return { role, text: cut(text, IMPORT_LIMITS.chars), at: isoOf(m.create_time) };
}

function chatgptChat(c: Record<string, any>): ParsedChat | null {
  const mapping = c.mapping;
  if (!isObj(mapping)) return null;
  const ids = Object.keys(mapping);
  if (!ids.length || ids.length > IMPORT_LIMITS.nodes) return null;
  const node = (id: unknown) => (typeof id === 'string' && Object.hasOwn(mapping, id) && isObj(mapping[id]) ? mapping[id] : null);
  let leaf: string | null = node(c.current_node) ? c.current_node : null;
  if (!leaf) {
    // No current node: from the root, the newest child each time.
    let at = ids.find((id) => node(id) && !node(node(id)!.parent)) ?? null;
    const seen = new Set<string>();
    while (at && !seen.has(at)) {
      seen.add(at);
      const kids: string[] = Array.isArray(node(at)!.children) ? node(at)!.children.filter((k: unknown) => !!node(k)) : [];
      if (!kids.length) break;
      at = kids[kids.length - 1];
    }
    leaf = at;
  }
  const path: Record<string, any>[] = [];
  const seen = new Set<string>();
  for (let at: unknown = leaf; typeof at === 'string' && node(at) && !seen.has(at); at = node(at)!.parent) {
    seen.add(at);
    path.push(node(at)!);
  }
  path.reverse();
  const messages: ParsedMessage[] = [];
  for (const n of path) {
    const m = chatgptMessage(n.message);
    if (m) messages.push(m);
    if (messages.length >= IMPORT_LIMITS.messages) break;
  }
  const title = clean(str(c.title));
  const created = isoOf(c.create_time);
  const id = str(c.conversation_id) || str(c.id);
  return { key: `chatgpt:${id ? id.slice(0, 200) : keyFrom(title, created, messages[0]?.text || '')}`, title, created, updated: isoOf(c.update_time), messages };
}

// ---- Claude (and Sullam's own export, which has the same shape) -----------------------------------------
// A conversation lists its messages in chat_messages, each with a sender (human or assistant) and its text,
// in parts (content) or whole (text). Newer exports keep every branch, each message naming its parent: the
// branch kept is the one that ends with the newest message.

function claudeMessage(m: Record<string, any>): ParsedMessage | null {
  const role = m.sender === 'human' ? 'user' : m.sender === 'assistant' ? 'assistant' : null;
  if (!role) return null;
  // The text parts only: tool calls, their results and thinking stay behind.
  const parts = Array.isArray(m.content) ? m.content.filter((p: unknown) => isObj(p) && p.type === 'text' && typeof p.text === 'string') : [];
  const text = clean(parts.length ? parts.map((p: any) => p.text).join('\n\n') : str(m.text));
  if (!text) return null;
  return { role, text: cut(text, IMPORT_LIMITS.chars), at: isoOf(m.created_at) };
}

function claudeChat(c: Record<string, any>, source: S.ImportSource): ParsedChat | null {
  if (!Array.isArray(c.chat_messages) || c.chat_messages.length > IMPORT_LIMITS.nodes) return null;
  let list: Record<string, any>[] = c.chat_messages.filter(isObj);
  const byId = new Map<string, Record<string, any>>(list.filter((m) => typeof m.uuid === 'string').map((m) => [m.uuid as string, m] as [string, Record<string, any>]));
  if (list.some((m) => typeof m.parent_message_uuid === 'string' && byId.has(m.parent_message_uuid))) {
    const parents = new Set(list.map((m) => m.parent_message_uuid).filter((x) => typeof x === 'string'));
    const leaves = list.filter((m) => typeof m.uuid === 'string' && !parents.has(m.uuid));
    const leaf = leaves.reduce<Record<string, any> | null>((a, b) => (!a || str(b.created_at) >= str(a.created_at) ? b : a), null);
    const path: Record<string, any>[] = [];
    const seen = new Set<string>();
    for (let m = leaf; m && !seen.has(m.uuid); m = byId.get(str(m.parent_message_uuid)) ?? null) {
      seen.add(m.uuid);
      path.push(m);
    }
    list = path.reverse();
  }
  const messages: ParsedMessage[] = [];
  for (const m of list) {
    const p = claudeMessage(m);
    if (p) messages.push(p);
    if (messages.length >= IMPORT_LIMITS.messages) break;
  }
  const title = clean(str(c.name));
  const created = isoOf(c.created_at);
  const id = str(c.uuid);
  const dataClass = source === 'sullam' && DATA_CLASSES.includes(c.data_class) ? (c.data_class as DataClass) : undefined;
  return { key: `${source}:${id ? id.slice(0, 200) : keyFrom(title, created, messages[0]?.text || '')}`, title, created, updated: isoOf(c.updated_at), ...(dataClass ? { dataClass } : {}), messages };
}

/**
 * The conversations in an export, whichever app it came from: ChatGPT's (each with a mapping), Claude's
 * (each with chat_messages) or Sullam's own (sullam_chats, with Claude's shape inside). Anything else is
 * refused with a plain message. A conversation that cannot be read is skipped and counted.
 */
export function parseExport(data: unknown): ParsedExport {
  let source: S.ImportSource | null = null;
  let items: unknown[];
  if (isObj(data) && data.sullam_chats != null && Array.isArray(data.conversations)) {
    source = 'sullam';
    items = data.conversations;
  } else if (Array.isArray(data)) items = data;
  else throw NOT_EXPORT();
  if (!items.length) throw new ChatImportError('There are no conversations in this file.', 'لا توجد محادثات في هذا الملف.');
  if (items.length > IMPORT_LIMITS.conversations)
    throw new ChatImportError(`The file has more than ${IMPORT_LIMITS.conversations.toLocaleString('en')} conversations, more than one import can bring in.`, `في الملف أكثر من ${IMPORT_LIMITS.conversations.toLocaleString('en')} محادثة، وهذا أكثر مما يحمله استيراد واحد.`, 413);
  if (!source) {
    const sample = items.slice(0, 50).filter(isObj);
    const gpt = sample.filter((c) => isObj(c.mapping)).length;
    const claude = sample.filter((c) => Array.isArray(c.chat_messages)).length;
    if (!gpt && !claude) throw NOT_EXPORT();
    source = gpt >= claude ? 'chatgpt' : 'claude';
  }
  const chats: ParsedChat[] = [];
  let skipped = 0;
  let total = 0;
  for (const c of items) {
    let chat: ParsedChat | null = null;
    try {
      chat = isObj(c) ? (source === 'chatgpt' ? chatgptChat(c) : claudeChat(c, source)) : null;
    } catch {
      chat = null; // something unexpected inside one conversation: that one is skipped
    }
    if (!chat || !chat.messages.length || total + chat.messages.length > IMPORT_LIMITS.total) {
      skipped++;
      continue;
    }
    total += chat.messages.length;
    chats.push(chat);
  }
  return { source, chats, skipped };
}

/** The conversations file inside an export's zip, read a piece at a time and stopped at the import's size limit. */
async function fromZip(buf: Buffer): Promise<string> {
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(buf);
  } catch {
    throw NOT_EXPORT();
  }
  const entry = Object.values(zip.files)
    .filter((f) => !f.dir && /(^|\/)conversations\.json$/i.test(f.name) && !/(^|\/)__MACOSX\//.test(f.name))
    .sort((a, b) => a.name.split('/').length - b.name.split('/').length)[0];
  if (!entry) throw new ChatImportError('There is no conversations file in this zip. Choose the export ChatGPT or Claude sent you.', 'لا يوجد ملف محادثات في هذا الملف المضغوط. اختر التصدير الذي أرسله إليك ChatGPT أو Claude.');
  // An early refusal only: _data is JSZip's own, not part of its interface, and may go in a later version.
  // The real guard is the byte count on the stream below.
  const declared = Number((entry as any)._data?.uncompressedSize);
  if (Number.isFinite(declared) && declared > maxImportBytes()) throw TOO_LARGE();
  // What the zip says about its size is not trusted: the inflating stops at the limit whatever it said.
  const chunks: Buffer[] = [];
  let size = 0;
  await new Promise<void>((resolve, reject) => {
    const s = entry.nodeStream('nodebuffer');
    s.on('data', (d: Buffer) => {
      size += d.length;
      if (size > maxImportBytes()) {
        s.pause();
        (s as any).destroy?.();
        reject(TOO_LARGE());
        return;
      }
      chunks.push(d);
    });
    s.on('end', () => resolve());
    s.on('error', () => reject(NOT_EXPORT()));
  });
  return Buffer.concat(chunks).toString('utf8');
}

/** What an uploaded file holds: a zip's conversations file, or the file itself, as JSON. */
export async function readExport(buf: Buffer): Promise<unknown> {
  if (buf.length > maxImportBytes()) throw TOO_LARGE();
  const zip = buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04;
  const text = (zip ? await fromZip(buf) : buf.toString('utf8')).replace(/^﻿/, '');
  try {
    return JSON.parse(text);
  } catch {
    throw NOT_EXPORT();
  }
}

// ---- writing it ------------------------------------------------------------------------------------------

export interface ChatImportRow {
  id: string;
  user_id: string;
  source: S.ImportSource;
  data_class: DataClass;
  conversations: number;
  messages: number;
  skipped: number;
  created_at: string;
}
export interface ImportOutcome {
  /** The import written, or null when nothing in the file was new. */
  import: ChatImportRow | null;
  source: S.ImportSource;
  added: number;
  messages: number;
  /** Conversations already here from an earlier import (or, from a Sullam export, still here as they were). */
  already: number;
  skipped: number;
  /** From a Sullam export: conversations more sensitive than the person's clearance, left out. */
  above: number;
}

/** The class an import gets unless the person raises it: their attachments' (internal, or lower with a lower clearance). */
export const defaultImportClass = (u: User): DataClass => (classRank(u.clearance) < classRank('internal') ? u.clearance : 'internal');

/** The class asked for, if it is one the person may give: never above their own clearance. */
export function importClass(u: User, asked: unknown): DataClass {
  if (asked == null || asked === '') return defaultImportClass(u);
  if (!DATA_CLASSES.includes(asked as DataClass)) throw new ChatImportError('Choose how sensitive these conversations are.', 'اختر درجة حساسية هذه المحادثات.');
  if (classRank(asked as DataClass) > classRank(u.clearance)) throw new ChatImportError(`You cannot mark something above your own clearance (${u.clearance}).`, 'لا يمكنك تصنيف شيء أعلى من صلاحيتك.', 403);
  return asked as DataClass;
}

/** People whose import is being read, written or removed now: one at a time each (a second answers 409). */
export const importsRunning = new Set<string>();
/** Of those, the people whose import is being removed (only for what the 409 says). */
const removing = new Set<string>();
/** Lets other work run between the parts of a large import. */
const breathe = () => new Promise<void>((resolve) => setImmediate(resolve));

/**
 * Some conversations with the side chats and kept copies a delete takes with each (deleteThread), and
 * theirs in turn: `tree`, for the statement that follows.
 */
const treeOf = (roots: string) => `WITH RECURSIVE tree(id) AS (
  ${roots}
  UNION SELECT t.id FROM threads t JOIN tree ON t.parent_id = tree.id AND t.kind = 'side'
  UNION SELECT t.id FROM threads t JOIN tree ON t.version_of = tree.id)`;
/** Those of one import (its id, the person's id), and of one conversation. */
const IMPORT_TREE = treeOf('SELECT id FROM threads WHERE import_id = ? AND user_id = ?');
const THREAD_TREE = treeOf('SELECT ?');
/** Entries of the search index taken out in one transaction when an import goes. */
const INDEX_PART = 2_000;

/**
 * Takes out what an import wrote, each conversation as a delete does, a part at a time (IMPORT_LIMITS.chunk
 * conversations or chunkMessages messages) with other work let in between, so that thousands of
 * conversations do not hold Sullam still while they go. A conversation where Sullam started work, or
 * something was said, after the removal began stays as it is, with its place in the search index.
 */
async function dropImport(userId: string, importId: string, keepWork: boolean) {
  // Anything said after this point was said while the import was being removed.
  const mark = get<{ n: number | null }>('SELECT MAX(rowid) AS n FROM messages')?.n ?? 0;
  // The search index does not index its conversation column, so deleteThread reads the whole index for each
  // conversation it deletes. Here it is read once, for all of them, and their entries go a part at a time.
  const indexed = all<{ r: number }>(`${IMPORT_TREE} SELECT rowid AS r FROM messages_fts WHERE thread_id IN (SELECT id FROM tree)`, importId, userId).map((x) => x.r);
  for (let i = 0; i < indexed.length; i += INDEX_PART) {
    const part = indexed.slice(i, i + INDEX_PART);
    run(`DELETE FROM messages_fts WHERE rowid IN (${part.map(() => '?').join(',')})`, ...part);
    await breathe();
  }
  const threads = all<{ id: string; n: number }>('SELECT t.id, (SELECT COUNT(*) FROM messages m WHERE m.thread_id = t.id) AS n FROM threads t WHERE t.import_id = ? AND t.user_id = ?', importId, userId);
  // Used since the removal began (work going, or something said in it, its side chats or kept copies).
  const usedSince = (id: string) =>
    S.threadBusy(id) || !!get("SELECT 1 FROM messages m JOIN threads x ON x.id = m.thread_id WHERE m.rowid > ? AND (x.id = ? OR (x.parent_id = ? AND x.kind = 'side') OR x.version_of = ?) LIMIT 1", mark, id, id, id);
  const kept: string[] = [];
  let removed = 0;
  let files = 0;
  for (let i = 0; i < threads.length; ) {
    const part: string[] = [];
    for (let size = 0; i < threads.length && part.length < IMPORT_LIMITS.chunk && (!part.length || size + threads[i].n <= IMPORT_LIMITS.chunkMessages); i++) {
      part.push(threads[i].id);
      size += threads[i].n;
    }
    const gone = tx(() => {
      const these = part.filter((id) => {
        if (!usedSince(id)) return true;
        kept.push(id);
        // Back in the search index: what was said there before the removal began.
        run(`${THREAD_TREE} INSERT INTO messages_fts (content, message_id, thread_id) SELECT content, id, thread_id FROM messages WHERE thread_id IN (SELECT id FROM tree) AND rowid <= ? AND content IS NOT NULL AND content != ''`, id, mark);
        return false;
      });
      return S.deleteThreads(these, keepWork, { skipFts: true });
    });
    removed += gone.length;
    if (!keepWork) for (const g of gone) if (!g.keepFiles) files += removeThreadFiles(g.threads);
    if (i < threads.length) await breathe();
  }
  return { removed, kept, files };
}

/**
 * Writes the conversations of a parsed export as the person's own: each as a conversation of theirs with
 * its title and dates from the export, and its messages in order, marked as imported. A conversation
 * already brought in (the same id from the same app) is left as it is, so the same file brought in twice
 * adds nothing. It is written a part at a time (IMPORT_LIMITS.chunk), with other work let in between; if a
 * part fails, what this import wrote is taken out again. Starts no work and asks nothing: it only stores
 * what was said.
 */
export async function importChats(u: User, parsed: ParsedExport, dataClass: DataClass): Promise<ImportOutcome> {
  const have = new Set(all<{ import_key: string }>('SELECT import_key FROM threads WHERE user_id = ? AND import_key IS NOT NULL', u.id).map((r) => r.import_key));
  // From Sullam's own export, a conversation of this person's that is still here is not brought in again.
  const stillHere = (key: string) => key.startsWith('sullam:') && !!get('SELECT 1 FROM threads WHERE id = ? AND user_id = ?', key.slice(7), u.id);
  // Each conversation's class: the one chosen, or the one it had in the Sullam it came from if that is higher.
  const classOf = (c: ParsedChat) => (c.dataClass && classRank(c.dataClass) > classRank(dataClass) ? c.dataClass : dataClass);
  const fresh: ParsedChat[] = [];
  let already = 0;
  let above = 0;
  for (const c of parsed.chats) {
    if (have.has(c.key) || stillHere(c.key)) {
      already++;
      continue;
    }
    // Never held above what the person may hold, and never brought in lower than it was.
    if (classRank(classOf(c)) > classRank(u.clearance)) {
      above++;
      continue;
    }
    have.add(c.key);
    fresh.push(c);
  }
  const base = { source: parsed.source, already, skipped: parsed.skipped, above };
  if (!fresh.length) return { ...base, import: null, added: 0, messages: 0 };
  const id = uid('ci_');
  const at = now();
  const messages = fresh.reduce((n, c) => n + c.messages.length, 0);
  const meta = J({ imported: parsed.source });
  const write = (c: ParsedChat) => {
    const tid = uid('th_');
    const created = c.created || c.messages[0].at || at;
    const updated = c.updated || c.messages[c.messages.length - 1].at || created;
    // Its own title, or else the start of what the person first said, as a new conversation is named.
    const first = c.messages.find((m) => m.role === 'user') || c.messages[0];
    const title = cut((c.title || first.text).replace(/\s+/g, ' ').trim(), c.title ? IMPORT_LIMITS.title : 70);
    // Seen as of now: what was said there is not a new answer waiting to be read.
    run(
      "INSERT INTO threads (id, user_id, title, kind, title_auto, archived, import_id, import_key, imported_from, data_class, created_at, updated_at, seen_at) VALUES (?, ?, ?, 'chat', 0, 0, ?, ?, ?, ?, ?, ?, ?)",
      tid,
      u.id,
      title,
      id,
      c.key,
      parsed.source,
      classOf(c),
      created,
      updated,
      at > updated ? at : updated,
    );
    let seq = 0;
    let when = created;
    for (const m of c.messages) {
      when = m.at || when;
      run('INSERT INTO messages (id, thread_id, seq, role, content, meta_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)', uid('msg_'), tid, ++seq, m.role, m.text, meta, when);
    }
  };
  run('INSERT INTO chat_imports (id, user_id, source, data_class, conversations, messages, skipped, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', id, u.id, parsed.source, dataClass, fresh.length, messages, parsed.skipped, at);
  try {
    let part: ParsedChat[] = [];
    let size = 0;
    for (const [i, c] of fresh.entries()) {
      part.push(c);
      size += c.messages.length;
      if (part.length < IMPORT_LIMITS.chunk && size < IMPORT_LIMITS.chunkMessages && i < fresh.length - 1) continue;
      const these = part;
      tx(() => these.forEach(write));
      part = [];
      size = 0;
      if (i < fresh.length - 1) await breathe();
    }
  } catch (e) {
    // Half an import is not left behind: what it wrote so far goes, and the person can try again.
    const left = await dropImport(u.id, id, false);
    if (!left.kept.length) run('DELETE FROM chat_imports WHERE id = ?', id);
    throw e;
  }
  // The record says that it happened, from where and how much: never a title or a word of what was said.
  record({
    actor: u.id,
    actorType: 'user',
    action: 'chats.imported',
    subject: id,
    summary: `${u.name} brought in ${fresh.length === 1 ? '1 conversation' : `${fresh.length} conversations`} from ${S.importedFrom(parsed.source)}`,
    data: { source: parsed.source, conversations: fresh.length, messages, already, skipped: parsed.skipped, above, dataClass },
  });
  // One word to the person's open pages that their list changed, not one per conversation (there may be thousands).
  publish(`user:${u.id}`, 'threads.changed', { import: id });
  return { ...base, import: getImport(u.id, id)!, added: fresh.length, messages };
}

export const getImport = (userId: string, id: string) => get<ChatImportRow>('SELECT * FROM chat_imports WHERE id = ? AND user_id = ?', id, userId);
/** A person's imports, newest first, with how many of their conversations are still here. */
export const listImports = (userId: string) =>
  all<ChatImportRow & { left: number }>('SELECT i.*, (SELECT COUNT(*) FROM threads t WHERE t.import_id = i.id) AS left FROM chat_imports i WHERE i.user_id = ? ORDER BY i.created_at DESC', userId);

/**
 * "Remove this import": every conversation that import wrote goes, as a delete does (with what was done in
 * them since); a branch made from one stays. Refused while Sullam works in one of them, and while another
 * import of the person's comes in or goes (409). It goes a part at a time (dropImport); a conversation
 * used meanwhile stays, and the import with it, to be removed again later.
 */
export async function removeImport(u: User, id: string) {
  const imp = getImport(u.id, id);
  if (!imp) throw new ChatImportError('That import is not here any more.', 'لم يعد هذا الاستيراد موجودًا.', 404);
  // Not while one of theirs is still being written (it could be this one, half written) or removed.
  if (importsRunning.has(u.id)) throw busy(u.id);
  const ids = all<{ id: string }>('SELECT id FROM threads WHERE import_id = ? AND user_id = ?', id, u.id).map((r) => r.id);
  if (ids.some((t) => S.threadBusy(t)))
    throw new ChatImportError('Sullam is still working in one of these conversations. Stop it first, then remove the import.', 'ما زال سُلّم يعمل في إحدى هذه المحادثات. أوقفه أولًا ثم أزل الاستيراد.', 409);
  const keepWork = !isPersonal();
  importsRunning.add(u.id);
  removing.add(u.id);
  try {
    const r = await dropImport(u.id, id, keepWork);
    if (!r.kept.length) run('DELETE FROM chat_imports WHERE id = ?', id);
    // One word to the person's open pages, as after an import, not one per conversation.
    publish(`user:${u.id}`, 'threads.changed', { import: id });
    record({ actor: u.id, actorType: 'user', action: 'chats.import_removed', subject: id, summary: `${u.name} removed ${r.removed === 1 ? '1 conversation' : `${r.removed} conversations`} brought in from ${S.importedFrom(imp.source)}`, data: { source: imp.source, conversations: r.removed, kept: r.kept.length, files: r.files } });
    return { removed: r.removed, kept: r.kept.length, threads: ids.filter((t) => !r.kept.includes(t)) };
  } finally {
    importsRunning.delete(u.id);
    removing.delete(u.id);
  }
}

// ---- the other way: a person's own conversations, in one file ---------------------------------------------

/**
 * Every conversation of the person's except side chats (they belong to their conversation), in the shape
 * parseExport reads (Claude's, under sullam_chats), newest first. A conversation whose work handled more
 * than the person's clearance now allows is left out and counted. Nobody else's conversations are read.
 */
export function exportChats(u: User) {
  const rows = all<S.ThreadRow & { project: string | null }>(
    "SELECT t.*, p.name AS project FROM threads t LEFT JOIN projects p ON p.id = t.project_id AND p.user_id = t.user_id WHERE t.user_id = ? AND t.kind != 'side' ORDER BY t.updated_at DESC, t.created_at DESC",
    u.id,
  );
  let leftOut = 0;
  const conversations: any[] = [];
  for (const t of rows) {
    const classes = S.threadDataClasses(t.id) as DataClass[];
    if (classes.some((c) => classRank(c) > classRank(u.clearance))) {
      leftOut++;
      continue;
    }
    const top = classes.reduce<DataClass | null>((a, c) => (!a || classRank(c) > classRank(a) ? c : a), null);
    const msgs = all<{ role: string; content: string; created_at: string }>(
      "SELECT role, content, created_at FROM messages WHERE thread_id = ? AND role IN ('user', 'assistant') AND content IS NOT NULL AND content != '' ORDER BY seq",
      t.id,
    );
    conversations.push({
      uuid: t.id,
      name: t.title,
      created_at: t.created_at,
      updated_at: t.updated_at,
      ...(t.project ? { project: t.project } : {}),
      ...(t.archived ? { archived: true } : {}),
      ...(t.imported_from ? { imported_from: t.imported_from } : {}),
      // So that bringing the file into another Sullam does not make the conversation less sensitive.
      ...(top ? { data_class: top } : {}),
      chat_messages: msgs.map((m) => ({ sender: m.role === 'user' ? 'human' : 'assistant', text: m.content, created_at: m.created_at })),
    });
  }
  record({ actor: u.id, actorType: 'user', action: 'chats.exported', subject: u.id, summary: `${u.name} downloaded ${conversations.length === 1 ? '1 conversation' : `${conversations.length} conversations`}`, data: { conversations: conversations.length, leftOut } });
  return { sullam_chats: 1, exported_at: now(), left_out: leftOut, conversations };
}

// ---- routes: /api/me/import/chats, /api/me/imports, /api/me/export/chats -------------------------------

export const chatImportRouter = new Hono<AppEnv>();
for (const p of ['/import/*', '/imports', '/imports/*', '/export/*']) chatImportRouter.use(p, requireUser);

const fail = (c: any, u: User, e: unknown) => {
  if (e instanceof ChatImportError) return c.json({ error: u.locale === 'ar' ? e.ar : e.message }, e.status);
  throw e;
};
const brief = (r: ChatImportRow & { left?: number }) => ({ id: r.id, source: r.source, dataClass: r.data_class, conversations: r.conversations, left: r.left ?? r.conversations, messages: r.messages, skipped: r.skipped, created_at: r.created_at });

/**
 * The request may be no larger than the import limit and a megabyte for the form's own parts, nor than the
 * upload limit, which it is checked in place of (server/app.ts). One that says its size is refused before it
 * is read; one sent in pieces without saying it is cut off once past it.
 */
const importBody = (c: any, next: () => Promise<void>) =>
  bodyLimit({ maxSize: Math.min(maxImportBytes() + MB, config.maxUploadMb * MB), onError: (cx) => fail(cx, cx.get('user'), TOO_LARGE()) })(c, next);

/** A ChatGPT or Claude export (file field "file"), and how sensitive it is (field "dataClass"). */
chatImportRouter.post('/import/chats', importBody, async (c) => {
  const u = c.get('user');
  // One at a time for each person: a second file waits until the first is in, or a removal is done (409).
  if (importsRunning.has(u.id)) return fail(c, u, busy(u.id));
  importsRunning.add(u.id);
  try {
    // A request sent in pieces that went past the limit (importBody) fails here, as it is read.
    const body = await c.req.parseBody().catch((e) => {
      if ((e as Error)?.name === 'BodyLimitError') throw TOO_LARGE();
      return null;
    });
    const f = body?.file;
    if (!f || typeof f === 'string') throw new ChatImportError('Choose the export file to bring in.', 'اختر ملف التصدير الذي تريد إحضاره.');
    if (f.size > maxImportBytes()) throw TOO_LARGE();
    const dataClass = importClass(u, body?.dataClass);
    const parsed = parseExport(await readExport(Buffer.from(await f.arrayBuffer())));
    const r = await importChats(u, parsed, dataClass);
    return c.json({ import: r.import ? brief(r.import) : null, source: r.source, added: r.added, messages: r.messages, already: r.already, skipped: r.skipped, above: r.above });
  } catch (e) {
    return fail(c, u, e);
  } finally {
    importsRunning.delete(u.id);
  }
});

chatImportRouter.get('/imports', (c) => c.json({ imports: listImports(c.get('user').id).map(brief) }));

chatImportRouter.delete('/imports/:id', async (c) => {
  const u = c.get('user');
  try {
    return c.json(await removeImport(u, c.req.param('id')));
  } catch (e) {
    return fail(c, u, e);
  }
});

/** All of the person's own conversations, as a file to keep or to bring into another Sullam. */
chatImportRouter.get('/export/chats', (c) => {
  const u = c.get('user');
  const body = JSON.stringify(exportChats(u));
  return c.body(body, 200, { 'content-type': 'application/json; charset=utf-8', 'content-disposition': `attachment; filename="sullam-chats-${now().slice(0, 10)}.json"`, 'cache-control': 'no-store' });
});
