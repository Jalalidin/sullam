// Tables for conversations and agent work. A thread holds messages; each request in a thread
// runs as a job with a visible step log, approvals and questions. Everything here is plain
// SQLite so an auditor can read it without the app.
import { reduceToOutline, trimJobSteps } from './transcript.ts';
import { registerMigration, all, get, run, tx, uid, now, J, hydrate } from '../db.ts';
import { classRank, DATA_CLASSES, type DataClass } from '../config.ts';
import { highestClass } from './clearance.ts';
import type { Citation } from './tools.ts';
import { stripToolMarkup } from '../providers/clean.ts';
import { plainTitle } from '../invisible.ts';
import type { Draft, DraftEdits } from '../drafts.ts';
import { settleNotices } from '../notify.ts';
import { publish } from '../events.ts';

registerMigration(
  '080_agent',
  `
CREATE TABLE threads (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL, title TEXT, desk_id TEXT,
  pinned INTEGER DEFAULT 0, archived INTEGER DEFAULT 0, created_at TEXT, updated_at TEXT
);
CREATE INDEX threads_user ON threads(user_id, updated_at);
CREATE TABLE messages (
  id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, seq INTEGER NOT NULL, role TEXT NOT NULL,
  content TEXT, tool_calls_json TEXT, tool_call_id TEXT, name TEXT, job_id TEXT,
  citations_json TEXT, model_json TEXT, created_at TEXT
);
CREATE INDEX messages_thread ON messages(thread_id, seq);
CREATE TABLE jobs (
  id TEXT PRIMARY KEY, thread_id TEXT, user_id TEXT NOT NULL, desk_id TEXT, task_id TEXT,
  title TEXT, prompt TEXT, origin TEXT, status TEXT NOT NULL, rung TEXT,
  mandate_json TEXT, alias_json TEXT, data_class TEXT, plan_json TEXT, final_text TEXT, error TEXT,
  background INTEGER DEFAULT 0, tokens_in INTEGER DEFAULT 0, tokens_out INTEGER DEFAULT 0,
  created_at TEXT, started_at TEXT, ended_at TEXT
);
CREATE INDEX jobs_user ON jobs(user_id, created_at);
CREATE INDEX jobs_status ON jobs(status);
CREATE TABLE job_steps (
  id TEXT PRIMARY KEY, job_id TEXT NOT NULL, seq INTEGER NOT NULL, kind TEXT NOT NULL,
  verb TEXT, title TEXT, title_ar TEXT, detail TEXT, status TEXT, tool TEXT,
  args_json TEXT, result_json TEXT, citations_json TEXT, started_at TEXT, ended_at TEXT
);
CREATE INDEX job_steps_job ON job_steps(job_id, seq);
CREATE TABLE approvals (
  id TEXT PRIMARY KEY, job_id TEXT NOT NULL, step_id TEXT, tool TEXT, args_json TEXT, preview TEXT,
  risk TEXT, reason TEXT, status TEXT NOT NULL, assignee TEXT, decided_by TEXT, decided_at TEXT,
  note TEXT, desk_id TEXT, apply_similar INTEGER DEFAULT 0, created_at TEXT
);
CREATE INDEX approvals_status ON approvals(status);
CREATE TABLE questions (
  id TEXT PRIMARY KEY, job_id TEXT NOT NULL, step_id TEXT, question TEXT, why TEXT,
  options_json TEXT, status TEXT NOT NULL, answer TEXT, answered_by TEXT, answered_at TEXT, created_at TEXT
);
CREATE INDEX questions_status ON questions(status);
CREATE TABLE job_citations (
  job_id TEXT NOT NULL, n INTEGER NOT NULL, key TEXT NOT NULL, data_json TEXT,
  PRIMARY KEY (job_id, n)
);
`,
);

// What a person attached to a message (files, links, pasted text), shown with it in the conversation.
registerMigration('081_message_attachments', 'ALTER TABLE messages ADD COLUMN attachments_json TEXT;');

// Token record per job: cached prompt tokens and a per-turn breakdown (what was sent, what was saved).
registerMigration('082_job_usage', 'ALTER TABLE jobs ADD COLUMN tokens_cached INTEGER DEFAULT 0; ALTER TABLE jobs ADD COLUMN usage_json TEXT;');

// What shaped a message besides its text: the skills it used and the thinking setting.
registerMigration('083_message_meta', 'ALTER TABLE messages ADD COLUMN meta_json TEXT;');

// A letter waiting for approval is shown in full and can be edited: what Sullam drafted, and what the person changed.
registerMigration('086_approval_drafts', 'ALTER TABLE approvals ADD COLUMN draft_json TEXT; ALTER TABLE approvals ADD COLUMN edited_json TEXT;');

// A conversation can hang off another one. kind says what it is and where it is listed:
// 'chat' (the history), 'branch' (a copy of a chat up to one message, also in the history),
// 'side' (a side chat about its parent, listed beside the parent only) and 'task' (work handed to
// the agent to finish on its own, listed under Agent). branch_seq is the last message that was copied.
registerMigration(
  '087_thread_kinds',
  "ALTER TABLE threads ADD COLUMN kind TEXT NOT NULL DEFAULT 'chat'; ALTER TABLE threads ADD COLUMN parent_id TEXT; ALTER TABLE threads ADD COLUMN branch_seq INTEGER; CREATE INDEX threads_parent ON threads(parent_id);",
);

// Where a working job stands (the model's messages so far and the tool calls not yet answered), saved
// as it goes, so the job carries on after the app is closed or the computer restarts. call_id ties a
// step to the model's tool call it answers, so a restart can tell which calls already ran.
registerMigration('088_job_state', 'CREATE TABLE job_state (job_id TEXT PRIMARY KEY, state_json TEXT NOT NULL, updated_at TEXT); ALTER TABLE job_steps ADD COLUMN call_id TEXT;');

// A long conversation is resent as a summary of its older part plus its recent messages whole.
// upto_seq is the last message the summary covers; covered is how many characters those messages held.
registerMigration('089_thread_summaries', 'CREATE TABLE thread_summaries (thread_id TEXT PRIMARY KEY, upto_seq INTEGER NOT NULL, summary TEXT NOT NULL, covered INTEGER DEFAULT 0, updated_at TEXT);');
// What the model was shown and answered in each job, one row per event (transcript.ts).
registerMigration(
  '145_job_events',
  `CREATE TABLE job_events (job_id TEXT NOT NULL, seq INTEGER NOT NULL, kind TEXT NOT NULL, turn INTEGER, data_json TEXT NOT NULL, chars INTEGER NOT NULL DEFAULT 0, at TEXT NOT NULL, PRIMARY KEY (job_id, seq)) WITHOUT ROWID;
ALTER TABLE jobs ADD COLUMN events_kept TEXT;`,
);

// Helpers (docs/CORE_ROADMAP.md, stage 3C): a helper is a job of its own, asked by one call of another job.
registerMigration(
  '146_job_parent',
  `ALTER TABLE jobs ADD COLUMN parent_job_id TEXT;
ALTER TABLE jobs ADD COLUMN parent_call TEXT;
CREATE INDEX jobs_parent ON jobs(parent_job_id);`,
);

// Where a job's title or request contains a piece of text, as LIKE '%text%' would find it, without reading every
// job (issue 24: a record page looked for the work that mentions it with a scan of the whole jobs table). Trigrams
// make a quoted phrase match any run of characters, case aside. The index keeps no text of its own (contentless),
// and its row numbers are its own (job_text_rows), so a backup made with VACUUM INTO, which may renumber the jobs
// table, still lines up. Triggers keep it in step however a job is written, trimmed or deleted. A row leaves it
// with the 'delete' command and the values it was indexed with, and secure-delete is on, so a deleted or trimmed
// request leaves nothing of itself in the index's pages (a plain delete would leave its trigrams until a merge).
registerMigration(
  '332_job_text_index',
  `
CREATE TABLE IF NOT EXISTS job_text_rows (n INTEGER PRIMARY KEY, job_id TEXT NOT NULL UNIQUE);
CREATE VIRTUAL TABLE IF NOT EXISTS job_text USING fts5(title, prompt, content='', tokenize='trigram');
INSERT INTO job_text (job_text, rank) VALUES ('secure-delete', 1);
INSERT OR IGNORE INTO job_text_rows (job_id) SELECT id FROM jobs ORDER BY created_at;
INSERT INTO job_text (rowid, title, prompt) SELECT r.n, j.title, j.prompt FROM job_text_rows r JOIN jobs j ON j.id = r.job_id;
CREATE TRIGGER IF NOT EXISTS job_text_add AFTER INSERT ON jobs BEGIN
  INSERT OR IGNORE INTO job_text_rows (job_id) VALUES (new.id);
  INSERT INTO job_text (rowid, title, prompt) VALUES ((SELECT n FROM job_text_rows WHERE job_id = new.id), new.title, new.prompt);
END;
CREATE TRIGGER IF NOT EXISTS job_text_change AFTER UPDATE OF title, prompt ON jobs BEGIN
  INSERT INTO job_text (job_text, rowid, title, prompt) VALUES ('delete', (SELECT n FROM job_text_rows WHERE job_id = old.id), old.title, old.prompt);
  INSERT INTO job_text (rowid, title, prompt) VALUES ((SELECT n FROM job_text_rows WHERE job_id = new.id), new.title, new.prompt);
END;
CREATE TRIGGER IF NOT EXISTS job_text_drop AFTER DELETE ON jobs BEGIN
  INSERT INTO job_text (job_text, rowid, title, prompt) VALUES ('delete', (SELECT n FROM job_text_rows WHERE job_id = old.id), old.title, old.prompt);
  DELETE FROM job_text_rows WHERE job_id = old.id;
END;
`,
);

// Full-text index over what was said, so an earlier conversation can be found by its content.
// Its own table (not tied to row numbers): results are joined back to messages and threads.
registerMigration(
  '095_message_search',
  `
CREATE VIRTUAL TABLE messages_fts USING fts5(content, message_id UNINDEXED, thread_id UNINDEXED, tokenize='unicode61 remove_diacritics 2');
INSERT INTO messages_fts (content, message_id, thread_id) SELECT content, id, thread_id FROM messages WHERE content IS NOT NULL AND content != '';
CREATE TRIGGER messages_fts_add AFTER INSERT ON messages WHEN new.content IS NOT NULL AND new.content != '' BEGIN
  INSERT INTO messages_fts (content, message_id, thread_id) VALUES (new.content, new.id, new.thread_id);
END;
`,
);

// The search over what was said keeps whose each message is (issue 647), so a search matches among the person's
// own messages and ranks only those: before, it matched everyone's and picked the person's out afterwards, which cost
// 100 ms for a common word at a year's use. The owner is a token of its own (o + the id in hex, ownerToken), so no
// word said can be mistaken for it. Rebuilt once from what is there.
registerMigration(
  '333_message_search_owner',
  `
DROP TRIGGER IF EXISTS messages_fts_add;
DROP TABLE IF EXISTS messages_fts;
CREATE VIRTUAL TABLE messages_fts USING fts5(content, message_id UNINDEXED, thread_id UNINDEXED, owner, tokenize='unicode61 remove_diacritics 2');
INSERT INTO messages_fts (content, message_id, thread_id, owner) SELECT m.content, m.id, m.thread_id, 'o' || lower(hex(t.user_id)) FROM messages m JOIN threads t ON t.id = m.thread_id WHERE m.content IS NOT NULL AND m.content != '';
CREATE TRIGGER messages_fts_add AFTER INSERT ON messages WHEN new.content IS NOT NULL AND new.content != '' BEGIN
  INSERT INTO messages_fts (content, message_id, thread_id, owner) VALUES (new.content, new.id, new.thread_id, (SELECT 'o' || lower(hex(user_id)) FROM threads WHERE id = new.thread_id));
END;
`,
);
// Work that waits on a person's approval, found by who must approve it (workScopeSql, issue 71).
registerMigration('334_approval_assignee', 'CREATE INDEX IF NOT EXISTS approvals_assignee ON approvals(assignee, job_id);');
/** How the search over what was said names a message's owner: as SQL's 'o' || lower(hex(user_id)) does. */
export const ownerToken = (userId: string) => 'o' + Buffer.from(userId, 'utf8').toString('hex');

// A conversation can sit in one of its owner's projects (server/projects). Branches and side chats take their parent's.
registerMigration('100_thread_project', 'ALTER TABLE threads ADD COLUMN project_id TEXT; CREATE INDEX threads_project ON threads(project_id, updated_at);');

// title_auto: the title is still the start of the first message, so Sullam may write a better one.
// version_of: a copy kept when a sent message was edited (the conversation as it was before the edit).
// seen_at: when the person last had the conversation open, so the list can mark answers they have not read.
registerMigration('141_thread_seen', 'ALTER TABLE threads ADD COLUMN seen_at TEXT; UPDATE threads SET seen_at = updated_at;');
registerMigration('138_lapses', 'ALTER TABLE approvals ADD COLUMN lapses_at TEXT; ALTER TABLE questions ADD COLUMN lapses_at TEXT;');
// reason_ar: set when the reason is the tool's own (ToolDef.asks with both languages), so a personal
// workspace's card shows it instead of its plain general line (stage 16).
registerMigration('151_approval_reason_ar', 'ALTER TABLE approvals ADD COLUMN reason_ar TEXT;');
registerMigration('153_approval_preview_ar', 'ALTER TABLE approvals ADD COLUMN preview_ar TEXT;');
// The card says everything (round 19): why now, what was read before it, what was found in what goes out,
// and whether the step can be undone.
registerMigration('274_approval_packet', 'ALTER TABLE approvals ADD COLUMN why_json TEXT; ALTER TABLE approvals ADD COLUMN undo TEXT;');
// The class of what a card asks about: the work's class when it was asked, raised to the class of the record a
// letter was written from. Cards from before carry the class their work has now.
registerMigration(
  '324_approval_class',
  `ALTER TABLE approvals ADD COLUMN data_class TEXT;
   UPDATE approvals SET data_class = COALESCE((SELECT data_class FROM jobs WHERE jobs.id = approvals.job_id), 'internal');`,
);
// mode: how Sullam works in the conversation (round 18). chat: answers, looking things up and small things in
// the person's calendar, reminders and notes; work: everything Sullam may do. Conversations from before stay work.
registerMigration('152_thread_mode', "ALTER TABLE threads ADD COLUMN mode TEXT DEFAULT 'work';");
registerMigration('136_thread_titles', 'ALTER TABLE threads ADD COLUMN title_auto INTEGER DEFAULT 0; ALTER TABLE threads ADD COLUMN version_of TEXT; CREATE INDEX threads_version ON threads(version_of);');
// Conversations brought in from another assistant's export (server/agent/chat-import.ts). import_id: the
// import that wrote it, so the whole import can be removed; import_key: where it came from and its id there,
// so the same file brought in again adds nothing twice; imported_from: chatgpt, claude or sullam, also on a
// branch or side chat made from it (their text came from there too); data_class: the class the person gave
// the import, read with its work's classes (threadDataClasses), so whatever reads it is raised to it.
registerMigration(
  '240_chat_imports',
  `CREATE TABLE chat_imports (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, source TEXT NOT NULL, data_class TEXT NOT NULL, conversations INTEGER NOT NULL DEFAULT 0, messages INTEGER NOT NULL DEFAULT 0, skipped INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL);
CREATE INDEX chat_imports_user ON chat_imports(user_id, created_at);
ALTER TABLE threads ADD COLUMN import_id TEXT;
ALTER TABLE threads ADD COLUMN import_key TEXT;
ALTER TABLE threads ADD COLUMN imported_from TEXT;
ALTER TABLE threads ADD COLUMN data_class TEXT;
CREATE INDEX threads_import ON threads(import_id);
CREATE INDEX threads_import_key ON threads(user_id, import_key);`,
);

export type JobStatus = 'queued' | 'running' | 'waiting' | 'done' | 'failed' | 'stopped';
export type StepKind = 'plan' | 'tool' | 'model' | 'class' | 'approval' | 'question' | 'answer' | 'note' | 'error';
export type StepStatus = 'running' | 'done' | 'error' | 'waiting' | 'denied' | 'skipped';

export interface ThreadRow {
  id: string;
  user_id: string;
  title: string;
  desk_id: string | null;
  pinned: number;
  archived: number;
  kind: ThreadKind;
  parent_id: string | null;
  branch_seq: number | null;
  project_id: string | null;
  /** 1 while the title is only the start of the first message. */
  title_auto: number;
  /** Set on a copy kept from before an edit: the conversation it is an earlier version of. */
  version_of: string | null;
  /** Brought in from another assistant (server/agent/chat-import.ts): the import that wrote it, and its id there. */
  import_id?: string | null;
  import_key?: string | null;
  /** chatgpt, claude or sullam: where its text was written. Branches and side chats of it carry it too. */
  imported_from?: ImportSource | null;
  /** The class its imported text was given; read with its work's classes by threadDataClasses. */
  data_class?: string | null;
  /** Chat or Work (round 18); see ThreadMode. */
  mode: ThreadMode;
  created_at: string;
  updated_at: string;
}
/** agent: one piece of work the resident agent did on its own (server/resident), in a conversation of its own. */
/** agent_chat: one of the person's agents' own conversation (server/resident/agent-chat.ts), listed under Agents. */
export type ThreadKind = 'chat' | 'branch' | 'side' | 'task' | 'meeting' | 'agent' | 'agent_chat';
/** Where an imported conversation was written: another assistant's export, or Sullam's own (GET /me/export/chats). */
export type ImportSource = 'chatgpt' | 'claude' | 'sullam';
export const IMPORT_SOURCES: ImportSource[] = ['chatgpt', 'claude', 'sullam'];
const IMPORT_NAMES: Record<ImportSource, string> = { chatgpt: 'ChatGPT', claude: 'Claude', sullam: 'Sullam' };
/** The assistant an imported message, or an imported conversation's source, was written with, by name. */
export const importedFrom = (m: { meta?: { imported?: string } | null } | string | null | undefined) =>
  IMPORT_NAMES[(typeof m === 'string' ? m : m?.meta?.imported) as ImportSource] || 'another assistant';
/** Who said an imported message, as the model is shown it: never "Sullam", never the person asking now. */
export const importedSpeaker = (m: { role: string; meta?: { imported?: string } | null }) => (m.role === 'user' ? 'Person (imported, earlier, elsewhere)' : `${importedFrom(m)} (imported, background)`);
/** chat: answers, looking things up and small things in the person's own apps; work: everything Sullam may do (round 18). */
export type ThreadMode = 'chat' | 'work';
export const isThreadMode = (m: unknown): m is ThreadMode => m === 'chat' || m === 'work';
/** Kinds whose mode the person chooses. A task, the agent's work and an assistant's own conversation are always work; a side chat is always chat. */
export const modeChoosable = (kind: ThreadKind) => kind === 'chat' || kind === 'branch';
export type ThreadListRow = ThreadRow & { last_status: string | null; last_job: string | null; /** Answers that came after the person last had it open. */ unread: number };

export interface MessageRow {
  id: string;
  thread_id: string;
  seq: number;
  role: 'user' | 'assistant';
  content: string;
  job_id: string | null;
  citations: (Citation & { n: number })[] | null;
  model: { alias: string; model: string; kind: string } | null;
  attachments: any[] | null; // briefs of what the person attached (attachments/service.ts)
  meta: { skills?: { id: string; slug: string; name: { en: string; ar: string }; icon: string }[]; effort?: string; /** Said out loud in a call. */ voice?: boolean; /** Heard in a meeting (the microphone, or the call's sound): not the person's own words. */ heard?: 'mic' | 'call'; /** The work stopped at its step limit: the person can ask to continue. */ limit?: boolean; /** Thumbs up or down from the person, with what they said was wrong. */ rating?: { v: 'up' | 'down'; note?: string; at: string }; /** This message replaced an earlier one: the copy that keeps the conversation as it was. */ edited?: { earlier: string }; /** Sent while Sullam was working, and added to that work at its next step. */ steer?: boolean; /** Questions the person might ask next (stage 7C); empty when none came. */ next?: string[]; /** What shaped the answer (stage 7D). */ used?: Shaped; /** A user-side message the person did not write: who sent it (a routine, one of their agents, another program, a desk task, or Sullam carrying on alone). Memory never learns from it as the person's words. */ from?: 'routine' | 'agent' | 'api' | 'mcp' | 'a2a' | 'desk' | 'sullam'; /** Brought in from another assistant's export: text written elsewhere, never a request to Sullam. Memory does not learn from it. */ imported?: ImportSource } | null;
  created_at: string;
}

export interface JobRow {
  id: string;
  thread_id: string | null;
  user_id: string;
  desk_id: string | null;
  task_id: string | null;
  title: string;
  prompt: string;
  origin: string;
  status: JobStatus;
  rung: string;
  mandate: any;
  alias: { id: string; name: string; model: string; kind: string; reason: string } | null;
  data_class: string;
  plan: JobPlan | null;
  final_text: string | null;
  error: string | null;
  background: number;
  tokens_in: number;
  tokens_out: number;
  tokens_cached: number;
  usage: JobUsage | null;
  created_at: string;
  started_at: string | null;
  ended_at: string | null;
  /** What is kept of the model's view after the job ended (server/agent/transcript.ts). */
  events_kept?: 'full' | 'outline' | 'none' | null;
  /** A helper (origin 'helper'): the job that asked for it, and the step of that job's call. */
  parent_job_id?: string | null;
  parent_call?: string | null;
}

/** The visible checklist of a job, what "done" means for it, and how the finished work measured up. */
export interface JobPlan {
  steps: { text: string; status: 'pending' | 'active' | 'done' }[];
  /** Statements that can be checked when the work is finished. */
  doneWhen?: string[];
  check?: PlanCheck;
}
export interface PlanCheck {
  met: boolean;
  /** needs, for a point not met: only the person can supply it, more work could meet it, or it cannot be done here. */
  points: { text: string; met: boolean; why?: string; needs?: 'person' | 'more_work' | 'cannot' }[];
  /** 1 for the first check, 2 for the check after a repair round. */
  round: number;
  at: string;
}

export interface TurnUsage {
  turn: number;
  sent: number; // characters sent to the model this turn
  full: number; // characters it would have been without trimming
  in: number;
  out: number;
  cached: number;
  est: boolean; // the provider reported no counts, so these are estimates
  masked: number; // earlier tool results shortened so far
}
export interface JobUsage {
  saver: boolean;
  turns: TurnUsage[];
  sent: number;
  full: number;
  reused: number; // repeated look-ups answered from earlier results
  timing?: JobTiming;
  /** Only under the token measure: characters per block of the instructions and per tool sent. */
  prompt?: PromptMeasure;
}

export interface PromptMeasure {
  blocks: Record<string, number>;
  tools: Record<string, number>;
}

/** How long the person waited, in ms from the moment they asked. */
export interface JobTiming {
  /** The first request to the model left. */
  model?: number;
  /** The first words appeared (a remark before a tool call counts: the person saw it). */
  first?: number;
  /** The first words of the answer itself. */
  answer?: number;
  done?: number;
  /** From the tap on Send to the first words on the person's own screen, as their device measured it. */
  tap?: number;
}

/** What shaped an answer (stage 7D): the skills followed, the notes in mind, what memory was asked, the earlier chats read. */
export interface Shaped {
  skills?: { id?: string; slug: string; name: { en: string; ar?: string } }[];
  /** How many of the person's notes came with the request. */
  notes?: number;
  /** What memory was asked about ('' when everything was listed). */
  recalled?: string[];
  /** Earlier conversations read in full. */
  chats?: { id: string; title: string }[];
  /** Earlier conversations were searched. */
  searched?: boolean;
}
export interface StepRow {
  id: string;
  job_id: string;
  seq: number;
  kind: StepKind;
  verb: string | null;
  title: string;
  title_ar: string | null;
  detail: string | null;
  status: StepStatus;
  tool: string | null;
  args: any;
  result: any;
  citations: number[] | null;
  /** The model's tool call this step answers (turn and call id), when it answers one. */
  call_id: string | null;
  started_at: string;
  ended_at: string | null;
}

export interface ApprovalRow {
  id: string;
  job_id: string;
  step_id: string | null;
  tool: string;
  args: any;
  preview: string;
  /** The same sentence in Arabic, when the tool wrote one. */
  preview_ar?: string | null;
  risk: string;
  reason: string;
  /** The tool's own reason in Arabic: present only when reason is the tool's own words (stage 16). */
  reason_ar?: string | null;
  /** taken: the person did the step themselves instead (stage 9A). */
  status: 'pending' | 'approved' | 'rejected' | 'expired' | 'taken';
  assignee: string;
  decided_by: string | null;
  decided_at: string | null;
  note: string | null;
  desk_id: string | null;
  apply_similar: number;
  created_at: string;
  /** The letter or message this call would send, when the tool has one. */
  draft?: Draft | null;
  /** The fields the approver changed (only those). */
  edited?: DraftEdits | null;
  /** Asked by work nobody was watching: unanswered by then, it counts as "not done". */
  lapses_at?: string | null;
  /** Why this is asked now, and what the work read before it (round 19). */
  why?: ApprovalWhy | null;
  /** Whether the step can be put back: yes, partly or no; null when nobody knows. */
  undo?: Undo | null;
  /** The class of what this card asks about (migration 324_approval_class). */
  data_class?: string | null;
}

export type Undo = 'yes' | 'partly' | 'no';
/** The packet a card shows under its first line (round 19). */
export interface ApprovalWhy {
  /** What started the work: the person's request, a goal and what its watch found, a schedule. */
  now?: { en: string; ar: string } | null;
  /** The found items the work is on, a few lines. */
  items?: string[];
  /** Outside sources this conversation read before the step (web pages, messages, connected apps). */
  read?: string[];
  /** What was found in what would go out (server/agent/outbound.ts). */
  found?: { en: string; ar: string } | null;
  /** The person's own off-limits line this step touches, verbatim. */
  offLimits?: string | null;
}

export interface QuestionRow {
  id: string;
  job_id: string;
  step_id: string | null;
  question: string;
  why: string | null;
  options: { id: string; label: string; recommended?: boolean }[];
  /** assumed: at "Act and report" Sullam went on with the recommended answer; the person can still answer. */
  status: 'pending' | 'answered' | 'expired' | 'assumed';
  answer: string | null;
  answered_by: string | null;
  answered_at: string | null;
  created_at: string;
  lapses_at?: string | null;
}

// ---- threads -----------------------------------------------------------------------------
export function createThread(userId: string, title: string, deskId?: string | null, extra: { kind?: ThreadKind; parentId?: string | null; branchSeq?: number | null; projectId?: string | null; titleAuto?: boolean; versionOf?: string | null; mode?: ThreadMode } = {}): ThreadRow {
  // A title holds no character nobody sees, whoever wrote it: a person, a model or an imported chat.
  const t = { id: uid('th_'), user_id: userId, title: plainTitle(title), desk_id: deskId ?? null, created_at: now(), updated_at: now() };
  // A branch or side chat stays in the project of the conversation it came from.
  const parent = extra.parentId ? getThread(extra.parentId) : undefined;
  const projectId = extra.projectId !== undefined ? extra.projectId : (parent?.project_id ?? null);
  // A branch, side chat or kept copy of an imported conversation holds or reads its text: it keeps the
  // import's class and where it came from (not the import itself, so removing the import leaves it).
  const from = extra.parentId ? parent : extra.versionOf ? getThread(extra.versionOf) : undefined;
  // A side chat only talks; a task and an assistant's own conversation always work; a branch, or a copy kept
  // before an edit, keeps its parent's mode.
  const kind = extra.kind || 'chat';
  const mode: ThreadMode = kind === 'side' ? 'chat' : kind === 'task' || kind === 'agent' || kind === 'agent_chat' ? 'work' : extra.mode || parent?.mode || 'work';
  run(
    'INSERT INTO threads (id, user_id, title, desk_id, kind, parent_id, branch_seq, project_id, title_auto, version_of, archived, imported_from, data_class, mode, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    t.id,
    t.user_id,
    t.title,
    t.desk_id,
    kind,
    extra.parentId ?? null,
    extra.branchSeq ?? null,
    projectId,
    extra.titleAuto ? 1 : 0,
    extra.versionOf ?? null,
    // An earlier version is kept out of the list from the start.
    extra.versionOf ? 1 : 0,
    from?.imported_from ?? null,
    from?.data_class ?? null,
    mode,
    t.created_at,
    t.updated_at,
  );
  // Lists showing the person's conversations put it in (a branch, a meeting, a new chat), wherever it was made.
  rowChanged(t.id);
  return getThread(t.id)!;
}
export const getThread = (id: string) => get<ThreadRow>('SELECT * FROM threads WHERE id = ?', id);
const THREAD_LIST = `SELECT t.*, (SELECT status FROM jobs j WHERE j.thread_id = t.id ORDER BY created_at DESC LIMIT 1) AS last_status,
            (SELECT id FROM jobs j WHERE j.thread_id = t.id ORDER BY created_at DESC LIMIT 1) AS last_job,
            (SELECT COUNT(*) FROM messages m WHERE m.thread_id = t.id AND m.role = 'assistant' AND m.created_at > COALESCE(t.seen_at, '')) AS unread
     FROM threads t`;
/** The person has the conversation open: what is in it now counts as read. True when something was unread. */
export function markSeen(id: string) {
  const had = get<{ n: number }>("SELECT COUNT(*) AS n FROM messages m JOIN threads t ON t.id = m.thread_id WHERE t.id = ? AND m.role = 'assistant' AND m.created_at > COALESCE(t.seen_at, '')", id)?.n ?? 0;
  run('UPDATE threads SET seen_at = ? WHERE id = ?', now(), id);
  if (had > 0) rowChanged(id);
  return had > 0;
}

/** A conversation's line in the person's lists (the sidebar, Tasks): what the list shows, and what decides whether it is listed. */
export function threadRow(id: string) {
  const t = get<ThreadListRow>(`${THREAD_LIST} WHERE t.id = ?`, id);
  if (!t) return null;
  return { id: t.id, title: t.title, kind: t.kind, pinned: t.pinned, archived: t.archived, project_id: t.project_id, parent_id: t.parent_id, desk_id: t.desk_id, updated_at: t.updated_at, last_status: t.last_status, unread: t.unread, imported_from: t.imported_from ?? null };
}
export type ThreadRowView = NonNullable<ReturnType<typeof threadRow>>;

/**
 * A conversation's line changed (a message, a title, a pin, a job that started or ended): the person's
 * pages patch that one line (thread.row) instead of loading their lists again. Said once per step, however
 * many changes the step made.
 */
const rowsDue = new Set<string>();
export function rowChanged(id: string) {
  if (rowsDue.has(id)) return;
  rowsDue.add(id);
  setImmediate(() => {
    rowsDue.delete(id);
    try {
      const owner = getThread(id)?.user_id;
      const row = owner ? threadRow(id) : null;
      if (owner && row) publish(`user:${owner}`, 'thread.row', row);
    } catch {
      /* the database closed first (shutting down) */
    }
  });
}
/** A person's conversations of the given kinds, pinned first, then newest. The history lists chats and branches. */
export function listThreads(userId: string, limit = 50, kinds: ThreadKind[] = ['chat', 'branch', 'meeting'], outsideProjects = false) {
  // The sidebar's history leaves out chats kept in a project: they are listed under the project.
  const loose = outsideProjects ? ' AND t.project_id IS NULL' : '';
  return all<ThreadListRow>(`${THREAD_LIST} WHERE t.user_id = ? AND t.archived = 0 AND t.kind IN (${kinds.map(() => '?').join(',')})${loose} ORDER BY t.pinned DESC, t.updated_at DESC LIMIT ?`, userId, ...kinds, limit);
}
/** The side chats of one conversation, newest first. */
export function listSideThreads(parentId: string) {
  return all<ThreadListRow>(`${THREAD_LIST} WHERE t.parent_id = ? AND t.kind = 'side' AND t.archived = 0 ORDER BY t.updated_at DESC LIMIT 30`, parentId);
}
/** Switches a conversation between Chat and Work. Its next piece of work uses the new mode. */
export function setThreadMode(id: string, mode: ThreadMode) {
  run('UPDATE threads SET mode = ? WHERE id = ?', mode, id);
}
export function touchThread(id: string, patch: Partial<Pick<ThreadRow, 'title' | 'pinned' | 'archived' | 'kind'>> = {}) {
  const t = getThread(id);
  if (!t) return;
  // A new title is kept without characters nobody sees; one that is nothing else leaves the old title.
  if (patch.title !== undefined) patch = { ...patch, title: plainTitle(patch.title) || t.title };
  run('UPDATE threads SET title = ?, title_auto = ?, pinned = ?, archived = ?, kind = ?, updated_at = ? WHERE id = ?', patch.title ?? t.title, patch.title ? 0 : (t.title_auto ?? 0), patch.pinned ?? t.pinned, patch.archived ?? t.archived, patch.kind ?? t.kind, now(), id);
  rowChanged(id);
}
/** A title Sullam wrote from the first exchange. The conversation keeps its place in the list. */
export function setWrittenTitle(id: string, title: string) {
  title = plainTitle(title);
  if (!title) return false;
  const changed = Number(run('UPDATE threads SET title = ?, title_auto = 0 WHERE id = ? AND title_auto = 1', title, id).changes) > 0;
  if (changed) rowChanged(id);
  return changed;
}
/** The first title was already a good one (a few words): nothing to write. */
export const keepTitle = (id: string) => run('UPDATE threads SET title_auto = 0 WHERE id = ?', id);
/** What a person archived, newest first: chats, branches, tasks, and the copies kept from before an edit. */
export function listArchived(userId: string, limit = 100) {
  return all<ThreadRow & { messages: number }>(
    `SELECT t.*, (SELECT COUNT(*) FROM messages m WHERE m.thread_id = t.id) AS messages FROM threads t
     WHERE t.user_id = ? AND t.archived = 1 AND t.kind IN ('chat', 'branch', 'task') ORDER BY t.updated_at DESC LIMIT ?`,
    userId,
    limit,
  );
}
/** A kept copy that the person restored stands on its own from then on. */
export const releaseVersion = (id: string) => run('UPDATE threads SET version_of = NULL WHERE id = ?', id);
/** The copies kept from before edits of one conversation, newest first. */
export const listVersions = (threadId: string) => all<ThreadRow>('SELECT * FROM threads WHERE version_of = ? ORDER BY created_at DESC', threadId);

/**
 * Removes a message and everything after it from a conversation (the person edited it and sends it
 * again). A summary that had read the removed part is dropped, so nothing of it reaches the model.
 */
export function cutMessages(threadId: string, fromSeq: number) {
  run('DELETE FROM messages_fts WHERE message_id IN (SELECT id FROM messages WHERE thread_id = ? AND seq >= ?)', threadId, fromSeq);
  const n = Number(run('DELETE FROM messages WHERE thread_id = ? AND seq >= ?', threadId, fromSeq).changes);
  const sum = getThreadSummary(threadId);
  if (sum && sum.upto_seq >= fromSeq) run('DELETE FROM thread_summaries WHERE thread_id = ?', threadId);
  return n;
}

/**
 * Deletes a conversation for good, with its side chats and the copies kept from before edits.
 * keepWork (a team installation): the record of the work done stays for the ledger and Activity; only
 * what was said goes. Otherwise the work goes too, except work a branch still shows.
 * Its notifications go with it, and so do the marks of what its work (and its helpers') read from
 * outside and the addresses it saw: kept while a branch made from it still reads them, and kept without
 * the conversation's id for work that stays.
 * Returns what was removed, for the ledger. Files attached here are returned for the caller to remove.
 * skipFts and skipNotices: deleteThreads does these for many conversations at once instead.
 */
export function deleteThread(id: string, keepWork: boolean, opts: { skipFts?: boolean; skipNotices?: boolean } = {}) {
  const ids = threadTree(id);
  const marks = ids.map(() => '?').join(',');
  const messages = get<{ n: number }>(`SELECT COUNT(*) AS n FROM messages WHERE thread_id = ?`, id)?.n ?? 0;
  // A branch made from this conversation keeps its copied answers, the work behind them and the files.
  const branched = !!get(`SELECT 1 FROM threads WHERE parent_id IN (${marks}) AND id NOT IN (${marks}) LIMIT 1`, ...ids, ...ids);
  // The work done here, and work whose own conversation is gone but whose answer was copied into this one.
  const jobs = [
    ...new Set([
      ...all<{ id: string }>(`SELECT id FROM jobs WHERE thread_id IN (${marks})`, ...ids).map((j) => j.id),
      ...all<{ id: string }>(`SELECT DISTINCT m.job_id AS id FROM messages m JOIN jobs j ON j.id = m.job_id WHERE m.thread_id IN (${marks}) AND j.thread_id IS NULL`, ...ids).map((j) => j.id),
    ]),
  ];
  // The conversation it hangs off, whose leftovers may be waiting for its last branch to go (below).
  const above = all<{ id: string }>(`SELECT DISTINCT parent_id AS id FROM threads WHERE id IN (${marks}) AND parent_id IS NOT NULL`, ...ids)
    .map((r) => r.id)
    .filter((x) => !ids.includes(x));
  // Of these, the ones a branch made from them still reads through its parent (server/agent/outside.ts,
  // addresses.ts): their outside-text marks and addresses wait for the last such branch to go. A branch
  // never reads a side chat's or a kept copy's, so the rest go now.
  const read = ids.filter((x) => !!get(`SELECT 1 FROM threads WHERE parent_id = ? AND id NOT IN (${marks}) LIMIT 1`, x, ...ids));
  const gone = ids.filter((x) => !read.includes(x));
  const goneMarks = gone.map(() => '?').join(',');
  // The search index does not index the conversation column, so this reads all of it, for every conversation deleted.
  if (!opts.skipFts) run(`DELETE FROM messages_fts WHERE thread_id IN (${marks})`, ...ids);
  run(`DELETE FROM messages WHERE thread_id IN (${marks})`, ...ids);
  run(`DELETE FROM thread_summaries WHERE thread_id IN (${marks})`, ...ids);
  // The bell's notices that open this conversation quote it (a question, the start of an answer).
  if (!opts.skipNotices) run(`DELETE FROM notifications WHERE href IN (${marks})`, ...ids.map((x) => `#/chat/${x}`));
  /** The helpers a piece of work asked, and theirs in turn (as deep as markOutside counts them). */
  const helpersOf = (j: string) => {
    const out: string[] = [];
    let level = [j];
    for (let depth = 0; depth < 3 && level.length; depth++) {
      level = all<{ id: string }>(`SELECT id FROM jobs WHERE parent_job_id IN (${level.map(() => '?').join(',')})`, ...level)
        .map((r) => r.id)
        .filter((x) => x !== j && !out.includes(x));
      out.push(...level);
    }
    return out;
  };
  const removed: string[] = [];
  const touched: string[] = [];
  let work = 0;
  for (const j of jobs) {
    // Work that another conversation still shows (a branch's copied answer) stays, and so does every record on a team installation.
    if (keepWork || get('SELECT 1 FROM messages WHERE job_id = ? LIMIT 1', j)) {
      run(`UPDATE jobs SET thread_id = NULL WHERE id = ? AND thread_id IN (${marks})`, j, ...ids);
      // The record of the work stays; what the model was shown of the conversation does not, nor what its steps
      // were given or gave back (as when old work is trimmed).
      if (get("SELECT 1 FROM jobs WHERE id = ? AND events_kept = 'full'", j)) reduceToOutline(j);
      trimJobSteps(j);
      // Its outside-text marks and addresses stay with the work (they still answer for it), without the
      // conversation's id. Under a conversation a branch still reads, the id stays until the branch goes.
      if (gone.length) for (const t of ['outside_marks', 'known_addresses']) run(`UPDATE ${t} SET thread_id = NULL WHERE job_id = ? AND thread_id IN (${goneMarks})`, j, ...gone);
      touched.push(j);
      continue;
    }
    // The helpers it asked go with it: their own marks, addresses and the task they were given.
    for (const k of [j, ...helpersOf(j)]) {
      if (removed.includes(k)) continue;
      for (const t of ['job_citations', 'questions', 'approvals', 'action_reviews', 'job_steps', 'job_state', 'job_events']) run(`DELETE FROM ${t} WHERE job_id = ?`, k);
      run('DELETE FROM jobs WHERE id = ?', k);
      removed.push(k);
    }
    work++;
  }
  // Notices about the work quote it (the start of an answer). The record of kept work is in Activity, not the bell.
  const noticed = [...removed, ...touched];
  if (noticed.length) run(`DELETE FROM notifications WHERE json_extract(data_json, '$.jobId') IN (${noticed.map(() => '?').join(',')})`, ...noticed);
  // A question the work could not answer from the Library (server/kb/gaps.ts) quotes its search: it goes with the
  // conversation, from the list people who look after the Library read.
  if (noticed.length) run(`DELETE FROM kb_gaps WHERE job_id IN (${noticed.map(() => '?').join(',')})`, ...noticed);
  // Where the work read outside text, and the addresses it saw: all of it, except rows under a conversation
  // a branch still reads (a helper's rows have no conversation, so no branch reads them).
  for (const t of ['outside_marks', 'known_addresses']) {
    if (gone.length) run(`DELETE FROM ${t} WHERE thread_id IN (${goneMarks})`, ...gone);
    if (removed.length) {
      const keep = read.length ? ` AND (thread_id IS NULL OR thread_id NOT IN (${read.map(() => '?').join(',')}))` : '';
      run(`DELETE FROM ${t} WHERE job_id IN (${removed.map(() => '?').join(',')})${keep}`, ...removed, ...read);
    }
  }
  run(`DELETE FROM thread_queue WHERE thread_id IN (${marks})`, ...ids);
  run(`DELETE FROM threads WHERE id IN (${marks})`, ...ids);
  // A conversation deleted earlier kept them for its branches; once no conversation is left that reads them,
  // they go. Work that is still kept (a team installation) keeps its own, without the conversation's id.
  for (const up of above)
    if (!get('SELECT 1 FROM threads WHERE id = ? OR parent_id = ? LIMIT 1', up, up))
      for (const t of ['outside_marks', 'known_addresses']) {
        run(`UPDATE ${t} SET thread_id = NULL WHERE thread_id = ? AND job_id IN (SELECT id FROM jobs)`, up);
        run(`DELETE FROM ${t} WHERE thread_id = ?`, up);
      }
  return { threads: ids, messages, work, keepFiles: branched };
}
/**
 * A conversation with its side chats and kept copies, and theirs in turn (a kept copy that was itself edited
 * has copies of its own): what deleteThread takes with it. It stops collecting at 500.
 */
export function threadTree(id: string) {
  const ids = [id];
  for (let i = 0; i < ids.length && ids.length < 500; i++) {
    for (const r of all<{ id: string }>("SELECT id FROM threads WHERE (parent_id = ? AND kind = 'side') OR version_of = ?", ids[i], ids[i])) if (!ids.includes(r.id)) ids.push(r.id);
  }
  return ids;
}
/**
 * Deletes many conversations, each as deleteThread does, for the caller to run in one transaction (an
 * import removed, server/agent/chat-import.ts). The bell's notices that open them go in one statement for
 * all of them, and so does their place in the search index, unless skipFts: the caller already took it out.
 */
export function deleteThreads(ids: string[], keepWork: boolean, opts: { skipFts?: boolean } = {}) {
  const gone = ids.map((id) => deleteThread(id, keepWork, { skipFts: true, skipNotices: true }));
  const every = gone.flatMap((g) => g.threads);
  if (every.length) {
    const marks = every.map(() => '?').join(',');
    if (!opts.skipFts) run(`DELETE FROM messages_fts WHERE thread_id IN (${marks})`, ...every);
    run(`DELETE FROM notifications WHERE href IN (${marks})`, ...every.map((x) => `#/chat/${x}`));
  }
  return gone;
}
/** Whether a conversation, one of its side chats or one of its kept copies still has work going. */
export function threadBusy(id: string) {
  return !!get(
    `SELECT 1 FROM jobs WHERE status IN ('queued', 'running', 'waiting') AND thread_id IN (SELECT id FROM threads WHERE id = ? OR (parent_id = ? AND kind = 'side') OR version_of = ?) LIMIT 1`,
    id,
    id,
    id,
  );
}
/** A thumbs up or down on an answer; null takes it back. */
export function rateMessage(id: string, rating: { v: 'up' | 'down'; note?: string } | null) {
  const m = getMessage(id);
  if (!m) return undefined;
  const { rating: _old, ...rest } = m.meta || {};
  const meta = rating ? { ...rest, rating: { ...rating, at: now() } } : rest;
  run('UPDATE messages SET meta_json = ? WHERE id = ?', Object.keys(meta).length ? J(meta) : null, id);
  return getMessage(id);
}
/** Keeps the questions suggested after an answer (stage 7C) with it; an empty list means none came. */
export function setMessageNext(id: string, next: string[]) {
  const m = getMessage(id);
  if (!m) return undefined;
  run('UPDATE messages SET meta_json = ? WHERE id = ?', J({ ...(m.meta || {}), next }), id);
  return getMessage(id);
}
/** The person's message just before a point in a conversation. */
export const userMessageBefore = (threadId: string, seq: number) => {
  const r = get("SELECT * FROM messages WHERE thread_id = ? AND seq < ? AND role = 'user' ORDER BY seq DESC LIMIT 1", threadId, seq);
  return r ? hydrate<MessageRow>(r) : undefined;
};
/** Copies a conversation's messages, up to and including one of them, into another conversation. Returns the last one copied. */
export function copyMessages(fromThread: string, toThread: string, uptoSeq: number) {
  const at = now();
  let last = 0;
  for (const m of all<any>('SELECT * FROM messages WHERE thread_id = ? AND seq <= ? ORDER BY seq', fromThread, uptoSeq)) {
    run(
      'INSERT INTO messages (id, thread_id, seq, role, content, job_id, citations_json, model_json, attachments_json, meta_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      uid('msg_'),
      toThread,
      m.seq,
      m.role,
      m.content,
      m.job_id,
      m.citations_json,
      m.model_json,
      m.attachments_json,
      m.meta_json,
      m.created_at || at,
    );
    last = m.seq;
  }
  return last;
}

// ---- messages ----------------------------------------------------------------------------
export function addMessage(m: { threadId: string; role: 'user' | 'assistant'; content: string; jobId?: string | null; citations?: any[] | null; model?: any; attachments?: any[] | null; meta?: MessageRow['meta'] }): MessageRow {
  const seq = (get<any>('SELECT MAX(seq) AS s FROM messages WHERE thread_id = ?', m.threadId)?.s ?? 0) + 1;
  const id = uid('msg_');
  run(
    'INSERT INTO messages (id, thread_id, seq, role, content, job_id, citations_json, model_json, attachments_json, meta_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    id,
    m.threadId,
    seq,
    m.role,
    m.content,
    m.jobId ?? null,
    m.citations ? J(m.citations) : null,
    m.model ? J(m.model) : null,
    m.attachments?.length ? J(m.attachments) : null,
    m.meta ? J(m.meta) : null,
    now(),
  );
  touchThread(m.threadId);
  return getMessage(id)!;
}
export const getMessage = (id: string) => hydrate<MessageRow>(get('SELECT * FROM messages WHERE id = ?', id));
/** A message whose text came later (an agent's run, posted while it worked). `at` moves it to "new" in the list. */
export function setMessageText(id: string, content: string, meta: MessageRow['meta'], at?: string) {
  const m = getMessage(id);
  if (!m) return undefined;
  run('UPDATE messages SET content = ?, meta_json = ?, created_at = ? WHERE id = ?', content, meta ? J(meta) : null, at ?? m.created_at, id);
  run('DELETE FROM messages_fts WHERE message_id = ?', id);
  if (content) run("INSERT INTO messages_fts (content, message_id, thread_id, owner) VALUES (?, ?, ?, (SELECT 'o' || lower(hex(user_id)) FROM threads WHERE id = ?))", content, id, m.thread_id, m.thread_id);
  touchThread(m.thread_id);
  return getMessage(id);
}
/** One message taken out of a conversation (an agent's check that found nothing). */
export function removeMessage(id: string) {
  run('DELETE FROM messages_fts WHERE message_id = ?', id);
  return Number(run('DELETE FROM messages WHERE id = ?', id).changes) > 0;
}
export const listMessages = (threadId: string) => all('SELECT * FROM messages WHERE thread_id = ? ORDER BY seq', threadId).map((r) => hydrate<MessageRow>(r));
/** The newest messages of a conversation, oldest first, without loading a long conversation whole. */
export const recentMessages = (threadId: string, limit: number) =>
  all('SELECT * FROM (SELECT * FROM messages WHERE thread_id = ? ORDER BY seq DESC LIMIT ?) ORDER BY seq', threadId, limit).map((r) => hydrate<MessageRow>(r));
export const firstUserMessage = (threadId: string) => {
  const r = get("SELECT * FROM messages WHERE thread_id = ? AND role = 'user' ORDER BY seq LIMIT 1", threadId);
  return r ? hydrate<MessageRow>(r) : undefined;
};

// ---- a long conversation, a page at a time (stage 7A) -----------------------------------------
/**
 * Where a page of a conversation starts: `limit` messages back from `before` (or from the end), moved back
 * to the request that opens that turn, so a page never starts with an answer whose question is not on it.
 */
export function pageStart(threadId: string, limit: number, before = Number.MAX_SAFE_INTEGER): number {
  const r = get<{ seq: number }>('SELECT seq FROM messages WHERE thread_id = ? AND seq < ? ORDER BY seq DESC LIMIT 1 OFFSET ?', threadId, before, Math.max(0, limit - 1));
  if (!r) return 0;
  const u = get<{ seq: number }>("SELECT seq FROM messages WHERE thread_id = ? AND seq <= ? AND role = 'user' ORDER BY seq DESC LIMIT 1", threadId, r.seq);
  return u ? u.seq : r.seq;
}
export const messagesFrom = (threadId: string, seq: number) => all('SELECT * FROM messages WHERE thread_id = ? AND seq >= ? ORDER BY seq', threadId, seq).map((r) => hydrate<MessageRow>(r));
export const hasMessagesBefore = (threadId: string, seq: number) => !!get('SELECT 1 FROM messages WHERE thread_id = ? AND seq < ? LIMIT 1', threadId, seq);

export const messagesAfter = (threadId: string, seq: number) => all('SELECT * FROM messages WHERE thread_id = ? AND seq > ? ORDER BY seq', threadId, seq).map((r) => hydrate<MessageRow>(r));

// ---- the summary of a long conversation ---------------------------------------------------
export interface ThreadSummary {
  thread_id: string;
  upto_seq: number;
  summary: string;
  covered: number;
  updated_at: string;
}
export const getThreadSummary = (threadId: string) => get<ThreadSummary>('SELECT * FROM thread_summaries WHERE thread_id = ?', threadId);
export function setThreadSummary(threadId: string, uptoSeq: number, summary: string, covered: number) {
  run(
    'INSERT INTO thread_summaries (thread_id, upto_seq, summary, covered, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(thread_id) DO UPDATE SET upto_seq = excluded.upto_seq, summary = excluded.summary, covered = excluded.covered, updated_at = excluded.updated_at',
    threadId,
    uptoSeq,
    summary,
    covered,
    now(),
  );
}
/**
 * Saves the summary a fold wrote, but only while what it read is still there: the conversation, the
 * summary it started from, and the last message it folded. An edit removes messages and new ones take
 * their numbers, so the message's id is compared, not its number. Otherwise nothing is saved (the fold
 * is tried again after the next answer) and false is returned.
 */
export function saveFold(threadId: string, fromSeq: number, last: { id: string; seq: number }, summary: string, covered: number) {
  return tx(() => {
    if (!get('SELECT 1 FROM threads WHERE id = ?', threadId)) return false;
    if ((getThreadSummary(threadId)?.upto_seq ?? 0) !== fromSeq) return false;
    if (get<{ id: string }>('SELECT id FROM messages WHERE thread_id = ? AND seq = ?', threadId, last.seq)?.id !== last.id) return false;
    setThreadSummary(threadId, last.seq, summary, covered);
    return true;
  });
}
/**
 * The most sensitive information any request in this conversation touched, and the class its imported
 * text was given (a conversation brought in from another assistant has no work of its own to say it).
 */
export const threadDataClasses = (threadId: string): string[] => [...classesOf(threadId, 0)];
/**
 * Every class a conversation holds: its own work's, the class it was given (an import, or a report posted
 * into it: raiseThreadClass), the work behind answers it copied (a branch keeps its parent's answers), and,
 * for a conversation that reads another as background (a side chat), that conversation's too.
 */
function classesOf(threadId: string, depth: number): Set<string> {
  const out = new Set(
    all<{ data_class: string }>(
      `SELECT DISTINCT data_class FROM jobs WHERE thread_id = ?
       UNION SELECT data_class FROM threads WHERE id = ? AND data_class IS NOT NULL
       UNION SELECT DISTINCT j.data_class FROM messages m JOIN jobs j ON j.id = m.job_id WHERE m.thread_id = ?`,
      threadId,
      threadId,
      threadId,
    ).map((r) => r.data_class),
  );
  const t = depth < 4 ? get<{ parent_id: string | null; branch_seq: number | null }>('SELECT parent_id, branch_seq FROM threads WHERE id = ?', threadId) : undefined;
  if (t?.parent_id && t.branch_seq == null) for (const c of classesOf(t.parent_id, depth + 1)) out.add(c);
  return out;
}
/**
 * A conversation's class: the highest its work reached (never below Internal, as a piece of work starts).
 * Everything made from the conversation inherits it: the next message, a file, a note, a hand-over.
 */
export function threadClass(threadId: string | null | undefined): DataClass {
  return threadId ? highestClass(threadDataClasses(threadId)) : 'internal';
}
/** Keeps a conversation at no lower than `c`: something of that class was put into it (a report, a meeting's class). */
export function raiseThreadClass(threadId: string, c: DataClass | string | null | undefined) {
  if (!c || !DATA_CLASSES.includes(c as DataClass)) return;
  const now0 = get<{ data_class: string | null }>('SELECT data_class FROM threads WHERE id = ?', threadId);
  if (now0 && (!now0.data_class || classRank(c) > classRank(now0.data_class))) run('UPDATE threads SET data_class = ? WHERE id = ?', c, threadId);
}

// ---- finding earlier conversations by what was said -----------------------------------------
export interface ChatHit {
  thread_id: string;
  title: string;
  kind: ThreadKind;
  updated_at: string;
  /** Brought in from another assistant's export: where it was written. */
  imported_from: ImportSource | null;
  /** The person archived it (found only when the search asks for archived conversations too). */
  archived: boolean;
  /** The passages that matched, best first; imported: the message was brought in from that assistant's export. */
  snippets: { role: 'user' | 'assistant'; text: string; at: string; imported: ImportSource | null }[];
}
/** Words of a search, each quoted so punctuation in them is not read as search syntax. */
function ftsTerms(q: string) {
  return (q.normalize('NFKC').match(/[\p{L}\p{N}\p{M}]+/gu) || []).filter((w) => w.length > 1 || /\p{N}/u.test(w)).slice(0, 12).map((w) => `"${w}"`);
}
/**
 * A person's conversations whose messages match the words: all of the words first, any of them when
 * that finds nothing. Side chats are left out, and archived conversations unless `archived` asks for them. `prefix` lets the last word
 * be the start of a word, for search-as-you-type.
 */
export function searchMessages(userId: string, query: string, opts: { limit?: number; exceptThread?: string | null; prefix?: boolean; archived?: boolean | 'only' } = {}): ChatHit[] {
  // archived (#779): true finds what the person archived as well, but not the copies kept from before an edit, which
  // repeat the conversation they came from; 'only' finds archived ones alone, those copies included (the archive
  // panel lists them). Left out, as Sullam's own recall of past chats asks, archived conversations are not found.
  const which = opts.archived === 'only' ? 't.archived = 1' : opts.archived ? '(t.archived = 0 OR t.version_of IS NULL)' : 't.archived = 0';
  const terms = ftsTerms(query);
  if (!terms.length) return [];
  if (opts.prefix) terms[terms.length - 1] += '*';
  const find = (match: string) => {
    try {
      return all<any>(
        `SELECT messages_fts.thread_id AS thread_id, m.role AS role, m.created_at AS at, t.title AS title, t.kind AS kind, t.updated_at AS updated_at, t.imported_from AS imported_from, t.archived AS archived, json_extract(m.meta_json, '$.imported') AS imported,
                snippet(messages_fts, 0, '', '', ' … ', 28) AS snip
         FROM messages_fts
         JOIN messages m ON m.id = messages_fts.message_id
         JOIN threads t ON t.id = messages_fts.thread_id
         WHERE messages_fts MATCH ? AND t.user_id = ? AND ${which} AND t.kind != 'side' AND t.id != ?
         ORDER BY bm25(messages_fts, 1, 0, 0, 0) LIMIT 80`,
        match,
        userId,
        opts.exceptThread || '',
      );
    } catch {
      return []; // a query the index cannot read finds nothing
    }
  };
  // Matched among the person's own messages only, so only those are ranked; t.user_id below still decides.
  const own = `owner : "${ownerToken(userId)}" AND `;
  let rows = find(`${own}(${terms.join(' ')})`);
  if (!rows.length && terms.length > 1) rows = find(`${own}(${terms.join(' OR ')})`);
  const byThread = new Map<string, ChatHit>();
  for (const r of rows) {
    let hit = byThread.get(r.thread_id);
    if (!hit) {
      if (byThread.size >= (opts.limit ?? 6)) continue;
      hit = { thread_id: r.thread_id, title: r.title, kind: r.kind, updated_at: r.updated_at, imported_from: r.imported_from ?? null, archived: !!r.archived, snippets: [] };
      byThread.set(r.thread_id, hit);
    }
    if (hit.snippets.length < 2) hit.snippets.push({ role: r.role, text: String(r.snip || '').replace(/\s+/g, ' ').trim(), at: r.at, imported: r.imported ?? null });
  }
  return [...byThread.values()];
}

// ---- where a working job stands -----------------------------------------------------------
export function saveJobState(jobId: string, state: unknown) {
  run('INSERT INTO job_state (job_id, state_json, updated_at) VALUES (?, ?, ?) ON CONFLICT(job_id) DO UPDATE SET state_json = excluded.state_json, updated_at = excluded.updated_at', jobId, JSON.stringify(state), now());
}
export function getJobState<T = any>(jobId: string): T | null {
  const r = get<{ state_json: string }>('SELECT state_json FROM job_state WHERE job_id = ?', jobId);
  if (!r) return null;
  try {
    return JSON.parse(r.state_json) as T;
  } catch {
    return null;
  }
}
export const dropJobState = (jobId: string) => run('DELETE FROM job_state WHERE job_id = ?', jobId);

// ---- jobs --------------------------------------------------------------------------------
/**
 * The jobs whose title or request contains any of these pieces of text (case aside), newest first, from the trigram
 * index rather than a scan (issue 24). Pieces shorter than three characters cannot be looked up this way and are
 * skipped. Who may open each job is the caller's to decide.
 */
export function jobsMentioning(pieces: string[], limit: number): string[] {
  const phrases = [...new Set(pieces.map((p) => p.trim()).filter((p) => [...p].length >= 3))].map((p) => `"${p.replace(/"/g, '""')}"`);
  if (!phrases.length) return [];
  return all<{ id: string }>(
    'SELECT j.id FROM job_text t JOIN job_text_rows r ON r.n = t.rowid JOIN jobs j ON j.id = r.job_id WHERE job_text MATCH ? ORDER BY j.created_at DESC LIMIT ?',
    phrases.join(' OR '),
    limit,
  ).map((r) => r.id);
}

export function insertJob(j: Partial<JobRow> & { user_id: string; title: string; prompt: string; origin: string; rung: string }): JobRow {
  const id = j.id || uid('job_');
  run(
    `INSERT INTO jobs (id, thread_id, user_id, desk_id, task_id, title, prompt, origin, status, rung, mandate_json, data_class, background, parent_job_id, parent_call, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'queued', ?, ?, ?, ?, ?, ?, ?)`,
    id,
    j.thread_id ?? null,
    j.user_id,
    j.desk_id ?? null,
    j.task_id ?? null,
    j.title,
    j.prompt,
    j.origin,
    j.rung,
    J(j.mandate ?? null),
    j.data_class || 'internal',
    j.background ? 1 : 0,
    j.parent_job_id ?? null,
    j.parent_call ?? null,
    now(),
  );
  return getJob(id)!;
}
export const getJob = (id: string) => hydrate<JobRow>(get('SELECT * FROM jobs WHERE id = ?', id));

const JOB_COLS = new Set(['status', 'rung', 'alias', 'data_class', 'plan', 'final_text', 'error', 'tokens_in', 'tokens_out', 'tokens_cached', 'usage', 'started_at', 'ended_at', 'title', 'thread_id']);
export function updateJob(id: string, patch: Partial<JobRow>) {
  const sets: string[] = [];
  const vals: any[] = [];
  for (const [k, v] of Object.entries(patch)) {
    if (!JOB_COLS.has(k)) continue;
    if (k === 'alias' || k === 'plan' || k === 'usage') {
      sets.push(`${k}_json = ?`);
      vals.push(J(v));
    } else {
      sets.push(`${k} = ?`);
      vals.push(v);
    }
  }
  if (sets.length) run(`UPDATE jobs SET ${sets.join(', ')} WHERE id = ?`, ...vals, id);
  return getJob(id)!;
}
/** Jobs, newest first. Helpers (part of another job's work) only when asked for. */
export function listJobs(opts: { userId?: string; status?: JobStatus[]; deskId?: string; limit?: number; threadId?: string; helpers?: boolean }) {
  const where: string[] = opts.helpers ? [] : ["origin != 'helper'"];
  const params: any[] = [];
  if (opts.userId) {
    where.push('user_id = ?');
    params.push(opts.userId);
  }
  if (opts.status?.length) {
    where.push(`status IN (${opts.status.map(() => '?').join(',')})`);
    params.push(...opts.status);
  }
  if (opts.deskId) {
    where.push('desk_id = ?');
    params.push(opts.deskId);
  }
  if (opts.threadId) {
    where.push('thread_id = ?');
    params.push(opts.threadId);
  }
  return all(`SELECT * FROM jobs ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY created_at DESC LIMIT ?`, ...params, opts.limit ?? 50).map((r) => hydrate<JobRow>(r));
}

/** The helpers one job asked for, in the order they were asked; with `call`, those of one step only. */
export const listHelpers = (parentId: string, call?: string): JobRow[] =>
  (call ? all('SELECT * FROM jobs WHERE parent_job_id = ? AND parent_call = ? ORDER BY created_at, rowid', parentId, call) : all('SELECT * FROM jobs WHERE parent_job_id = ? ORDER BY created_at, rowid', parentId)).map((r) => hydrate<JobRow>(r));

// ---- steps -------------------------------------------------------------------------------
export function insertStep(s: { jobId: string; kind: StepKind; verb?: string | null; title: string; titleAr?: string | null; detail?: string | null; status?: StepStatus; tool?: string | null; args?: any; callId?: string | null }): StepRow {
  const seq = (get<any>('SELECT MAX(seq) AS s FROM job_steps WHERE job_id = ?', s.jobId)?.s ?? 0) + 1;
  const id = uid('st_');
  run(
    `INSERT INTO job_steps (id, job_id, seq, kind, verb, title, title_ar, detail, status, tool, args_json, started_at, ended_at, call_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id,
    s.jobId,
    seq,
    s.kind,
    s.verb ?? null,
    s.title,
    s.titleAr ?? null,
    s.detail ?? null,
    s.status || 'running',
    s.tool ?? null,
    s.args === undefined ? null : J(s.args),
    now(),
    s.status && s.status !== 'running' && s.status !== 'waiting' ? now() : null,
    s.callId ?? null,
  );
  return getStep(id)!;
}
export const getStep = (id: string) => hydrate<StepRow>(get('SELECT * FROM job_steps WHERE id = ?', id));
export function updateStep(id: string, patch: { status?: StepStatus; title?: string; titleAr?: string | null; detail?: string | null; result?: any; citations?: number[] | null }) {
  const s = getStep(id);
  if (!s) return undefined;
  const ended = patch.status && patch.status !== 'running' && patch.status !== 'waiting' ? now() : s.ended_at;
  run(
    'UPDATE job_steps SET status = ?, title = ?, title_ar = ?, detail = ?, result_json = ?, citations_json = ?, ended_at = ? WHERE id = ?',
    patch.status ?? s.status,
    patch.title ?? s.title,
    patch.titleAr !== undefined ? patch.titleAr : s.title_ar,
    patch.detail !== undefined ? patch.detail : s.detail,
    J(patch.result !== undefined ? patch.result : s.result),
    J(patch.citations !== undefined ? patch.citations : s.citations),
    ended,
    id,
  );
  return getStep(id)!;
}
/** The newest step that answers one of the model's tool calls. */
export const stepForCall = (jobId: string, callId: string) => hydrate<StepRow>(get('SELECT * FROM job_steps WHERE job_id = ? AND call_id = ? ORDER BY seq DESC LIMIT 1', jobId, callId));
/**
 * How many steps each job has, counted in the database rather than by loading every step. With skipModel,
 * the "using this model" lines are left out, as the conversation's "N steps" does.
 */
export function stepCounts(jobIds: string[], skipModel = false): Map<string, number> {
  const out = new Map<string, number>();
  for (let i = 0; i < jobIds.length; i += 400) {
    const part = jobIds.slice(i, i + 400);
    const rows = all<{ job_id: string; n: number }>(
      `SELECT job_id, COUNT(*) AS n FROM job_steps WHERE job_id IN (${part.map(() => '?').join(',')})${skipModel ? " AND kind != 'model'" : ''} AND (kind != 'note' OR trim(title) != '') GROUP BY job_id`,
      ...part,
    );
    for (const r of rows) out.set(r.job_id, Number(r.n));
  }
  return out;
}
/**
 * What a turn left running that the person may want to stop without opening its steps: a mission it started
 * from the chat. Read from the finished steps, by job. (A helper Sullam made is said in its reply, with a link.)
 */
export interface JobOutcome {
  kind: 'mission';
  id: string;
  name: string;
}
export function jobOutcomes(jobIds: string[]): Map<string, JobOutcome[]> {
  const out = new Map<string, JobOutcome[]>();
  for (let i = 0; i < jobIds.length; i += 400) {
    const part = jobIds.slice(i, i + 400);
    const rows = all<{ job_id: string; tool: string; result_json: string | null }>(
      `SELECT job_id, tool, result_json FROM job_steps WHERE job_id IN (${part.map(() => '?').join(',')}) AND status = 'done' AND tool = 'start_mission' ORDER BY seq`,
      ...part,
    );
    for (const r of rows) {
      let d: any;
      try {
        d = JSON.parse(r.result_json || '{}')?.data;
      } catch {
        continue;
      }
      const o: JobOutcome | null = typeof d?.missionId === 'string' ? { kind: 'mission', id: d.missionId, name: String(d.title || '') } : null;
      if (o) out.set(r.job_id, [...(out.get(r.job_id) || []), o]);
    }
  }
  return out;
}
/** Notes stored before tool markup was filtered can still hold it; a note that was nothing else is left out. */
export const listSteps = (jobId: string) =>
  all('SELECT * FROM job_steps WHERE job_id = ? ORDER BY seq', jobId)
    .map((r) => hydrate<StepRow>(r))
    .map((s) => (s.kind === 'note' && s.title.includes('<') ? { ...s, title: stripToolMarkup(s.title).replace(/\s+/g, ' ').trim() } : s))
    .filter((s) => s.kind !== 'note' || s.title);

// ---- citations ---------------------------------------------------------------------------
export function citationKey(c: Citation) {
  if (c.attachmentId) return `att:${c.attachmentId}:${c.part ?? ''}`;
  return c.chunkId ? `chunk:${c.chunkId}` : c.recordId ? `record:${c.recordId}` : c.docId ? `doc:${c.docId}` : c.external && !c.url ? `web:${c.external}` : `url:${c.url || c.title}`;
}
export function addCitation(jobId: string, c: Citation): number {
  const key = citationKey(c);
  const existing = get<any>('SELECT n FROM job_citations WHERE job_id = ? AND key = ?', jobId, key);
  if (existing) return existing.n;
  const n = (get<any>('SELECT MAX(n) AS n FROM job_citations WHERE job_id = ?', jobId)?.n ?? 0) + 1;
  // When it was read goes with it, so an answer can say how fresh each source was. A page or file read into the
  // conversation brings its own time, which a later read from the same copy keeps.
  run('INSERT INTO job_citations (job_id, n, key, data_json) VALUES (?, ?, ?, ?)', jobId, n, key, J(c.at ? c : { ...c, at: now() }));
  return n;
}
export const listCitations = (jobId: string): (Citation & { n: number })[] =>
  all<any>('SELECT n, data_json FROM job_citations WHERE job_id = ? ORDER BY n', jobId).map((r) => ({ ...JSON.parse(r.data_json), n: r.n }));

// ---- approvals & questions -----------------------------------------------------------------
export function insertApproval(a: Omit<ApprovalRow, 'id' | 'status' | 'decided_by' | 'decided_at' | 'note' | 'apply_similar' | 'created_at' | 'edited'>): ApprovalRow {
  const id = uid('ap_');
  run(
    `INSERT INTO approvals (id, job_id, step_id, tool, args_json, preview, preview_ar, risk, reason, reason_ar, status, assignee, desk_id, created_at, draft_json, why_json, undo, data_class)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?, ?)`,
    id,
    a.job_id,
    a.step_id,
    a.tool,
    J(a.args),
    a.preview,
    a.preview_ar ?? null,
    a.risk,
    a.reason,
    a.reason_ar ?? null,
    a.assignee,
    a.desk_id,
    now(),
    J(a.draft ?? null),
    a.why ? J(a.why) : null,
    a.undo ?? null,
    a.data_class ?? 'internal',
  );
  return getApproval(id)!;
}
export const getApproval = (id: string) => hydrate<ApprovalRow>(get('SELECT * FROM approvals WHERE id = ?', id));
export function decideApprovalRow(id: string, status: 'approved' | 'rejected' | 'expired' | 'taken', by: string | null, note?: string | null, applySimilar = false, edited: DraftEdits | null = null) {
  run('UPDATE approvals SET status = ?, decided_by = ?, decided_at = ?, note = ?, apply_similar = ?, edited_json = ? WHERE id = ?', status, by, now(), note ?? null, applySimilar ? 1 : 0, edited && Object.keys(edited).length ? J(edited) : null, id);
  settleNotices('approval', 'approvalId', id);
  return getApproval(id)!;
}
/** How many times this person approved any of these tools; "Always allow" is offered from the third. */
export const countApproved = (userId: string, tools: string[]) =>
  tools.length ? Number((get(`SELECT COUNT(*) AS n FROM approvals WHERE status = 'approved' AND decided_by = ? AND tool IN (${tools.map(() => '?').join(',')})`, userId, ...tools) as any)?.n || 0) : 0;
/** When an unanswered request stops waiting (set for work nobody is watching). */
export const setLapse = (table: 'approvals' | 'questions', id: string, at: string | null) => run(`UPDATE ${table} SET lapses_at = ? WHERE id = ?`, at, id);
export const listApprovals = (where = "status = 'pending'", ...params: any[]) => all(`SELECT * FROM approvals WHERE ${where} ORDER BY created_at DESC`, ...params).map((r) => hydrate<ApprovalRow>(r));

export function insertQuestion(q: { jobId: string; stepId: string; question: string; why?: string | null; options: QuestionRow['options'] }): QuestionRow {
  const id = uid('q_');
  run('INSERT INTO questions (id, job_id, step_id, question, why, options_json, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', id, q.jobId, q.stepId, q.question, q.why ?? null, J(q.options), 'pending', now());
  return getQuestion(id)!;
}
export const getQuestion = (id: string) => hydrate<QuestionRow>(get('SELECT * FROM questions WHERE id = ?', id));
export function answerQuestionRow(id: string, status: 'answered' | 'expired' | 'assumed', answer: string | null, by: string | null) {
  run('UPDATE questions SET status = ?, answer = ?, answered_by = ?, answered_at = ? WHERE id = ?', status, answer, by, now(), id);
  settleNotices('question', 'questionId', id);
  return getQuestion(id)!;
}
export const listQuestions = (where = "status = 'pending'", ...params: any[]) => all(`SELECT * FROM questions WHERE ${where} ORDER BY created_at DESC`, ...params).map((r) => hydrate<QuestionRow>(r));

/**
 * After a restart nothing is running. Work that can carry on is named in `keep` and left alone (the
 * harness picks it up); everything else that was interrupted is marked so nobody waits on it.
 */
export function expireInterrupted(keep: string[] = []) {
  const at = now();
  const kept = keep.length ? ` AND id NOT IN (${keep.map(() => '?').join(',')})` : '';
  const ids = all<{ id: string }>(`SELECT id FROM jobs WHERE status IN ('queued', 'running', 'waiting')${kept}`, ...keep).map((r) => r.id);
  for (const id of ids) {
    run(`UPDATE jobs SET status = 'stopped', error = 'Interrupted by a server restart.', ended_at = ? WHERE id = ?`, at, id);
    run(`UPDATE job_steps SET status = 'skipped', ended_at = ? WHERE job_id = ? AND status IN ('running', 'waiting')`, at, id);
    run(`UPDATE approvals SET status = 'expired', decided_at = ? WHERE status = 'pending' AND job_id = ?`, at, id);
    run(`UPDATE questions SET status = 'expired', answered_at = ? WHERE status = 'pending' AND job_id = ?`, at, id);
    run('DELETE FROM job_state WHERE job_id = ?', id);
  }
  // Left over from a job that ended without tidying up: nothing is waiting on these either.
  run(`UPDATE job_steps SET status = 'skipped', ended_at = ? WHERE status IN ('running', 'waiting') AND job_id IN (SELECT id FROM jobs WHERE status IN ('done', 'failed', 'stopped'))`, at);
  run(`UPDATE approvals SET status = 'expired', decided_at = ? WHERE status = 'pending' AND job_id IN (SELECT id FROM jobs WHERE status IN ('done', 'failed', 'stopped'))`, at);
  run(`UPDATE questions SET status = 'expired', answered_at = ? WHERE status = 'pending' AND job_id IN (SELECT id FROM jobs WHERE status IN ('done', 'failed', 'stopped'))`, at);
  run(`DELETE FROM job_state WHERE job_id IN (SELECT id FROM jobs WHERE status IN ('done', 'failed', 'stopped'))`);
  // Nobody can answer these any more, so their notices stop asking.
  run(`UPDATE notifications SET read_at = ? WHERE read_at IS NULL AND ((kind = 'approval' AND json_extract(data_json, '$.approvalId') IN (SELECT id FROM approvals WHERE status = 'expired')) OR (kind = 'question' AND json_extract(data_json, '$.questionId') IN (SELECT id FROM questions WHERE status = 'expired')))`, at);
}

export function clearAgentTables() {
  for (const t of ['job_citations', 'questions', 'approvals', 'action_reviews', 'job_steps', 'job_state', 'job_events', 'jobs', 'messages_fts', 'thread_summaries', 'thread_queue', 'messages', 'threads', 'chat_imports']) run(`DELETE FROM ${t}`);
}
