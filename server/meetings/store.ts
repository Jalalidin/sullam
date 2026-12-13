// Meetings: Sullam listens in on a meeting, keeps its transcript and writes its notes. A meeting is
// a conversation (threads.kind = 'meeting') with the same id, so everything asked during it lives in
// that conversation and every answer there can read the transcript.
import { registerMigration, all, get, run, now, uid, J, P } from '../db.ts';

registerMigration(
  '220_meetings',
  `
CREATE TABLE meetings (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL, title TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'live',
  started_at TEXT NOT NULL, ended_at TEXT, consent_at TEXT, computer_sound INTEGER DEFAULT 0,
  summary TEXT, decisions_json TEXT, actions_json TEXT, wrap TEXT, wrap_error TEXT,
  notes_lines INTEGER DEFAULT 0, notes_edited INTEGER DEFAULT 0, updated_at TEXT
);
CREATE INDEX meetings_user ON meetings(user_id, started_at);
CREATE TABLE meeting_lines (
  id TEXT PRIMARY KEY, meeting_id TEXT NOT NULL, seq INTEGER NOT NULL, at_ms INTEGER NOT NULL,
  text TEXT NOT NULL, lang TEXT, asked INTEGER DEFAULT 0, edited INTEGER DEFAULT 0, created_at TEXT
);
CREATE INDEX meeting_lines_meeting ON meeting_lines(meeting_id, seq);
`,
);

// Where a line was heard: the microphone in the room, this computer's sound (an online call: anyone on it), or
// typed by the person. Lines from before this was kept have none.
registerMigration('312_meeting_line_heard', `ALTER TABLE meeting_lines ADD COLUMN heard TEXT`);
export type Heard = 'mic' | 'call' | 'typed';

export type MeetingStatus = 'live' | 'ended';
/** Writing the notes: null when nothing is running, 'writing' while the model works. */
export type WrapState = null | 'writing';

export interface ActionItem {
  id: string;
  text: string;
  owner: string;
  due: string;
  done: boolean;
}

export interface MeetingRow {
  id: string;
  user_id: string;
  title: string;
  status: MeetingStatus;
  started_at: string;
  ended_at: string | null;
  consent_at: string | null;
  computer_sound: number;
  summary: string | null;
  decisions_json: string | null;
  actions_json: string | null;
  wrap: WrapState;
  wrap_error: string | null;
  /** How many transcript lines the notes were written from; the person's own edits since are kept. */
  notes_lines: number;
  notes_edited: number;
  updated_at: string;
}

export interface LineRow {
  id: string;
  meeting_id: string;
  seq: number;
  at_ms: number;
  text: string;
  lang: string | null;
  asked: number;
  edited: number;
  heard: Heard | null;
  created_at: string;
}

export function createMeeting(m: { id: string; userId: string; title: string; computerSound: boolean }): MeetingRow {
  const at = now();
  run(
    'INSERT INTO meetings (id, user_id, title, status, started_at, consent_at, computer_sound, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    m.id,
    m.userId,
    m.title,
    'live',
    at,
    at,
    m.computerSound ? 1 : 0,
    at,
  );
  return getMeeting(m.id)!;
}

export const getMeeting = (id: string) => get<MeetingRow>('SELECT * FROM meetings WHERE id = ?', id);

export function listMeetings(userId: string, limit = 50) {
  return all<MeetingRow & { lines: number }>(
    'SELECT m.*, (SELECT COUNT(*) FROM meeting_lines l WHERE l.meeting_id = m.id) AS lines FROM meetings m JOIN threads t ON t.id = m.id WHERE m.user_id = ? AND t.archived = 0 ORDER BY m.started_at DESC LIMIT ?',
    userId,
    limit,
  );
}

export function updateMeeting(id: string, patch: Partial<{ title: string; status: MeetingStatus; ended_at: string | null; summary: string | null; decisions: string[]; actions: ActionItem[]; wrap: WrapState; wrap_error: string | null; computer_sound: boolean; notes_lines: number; notes_edited: boolean }>) {
  const m = getMeeting(id);
  if (!m) return undefined;
  run(
    'UPDATE meetings SET title = ?, status = ?, ended_at = ?, summary = ?, decisions_json = ?, actions_json = ?, wrap = ?, wrap_error = ?, computer_sound = ?, notes_lines = ?, notes_edited = ?, updated_at = ? WHERE id = ?',
    patch.title ?? m.title,
    patch.status ?? m.status,
    patch.ended_at !== undefined ? patch.ended_at : m.ended_at,
    patch.summary !== undefined ? patch.summary : m.summary,
    patch.decisions ? J(patch.decisions) : m.decisions_json,
    patch.actions ? J(patch.actions) : m.actions_json,
    patch.wrap !== undefined ? patch.wrap : m.wrap,
    patch.wrap_error !== undefined ? patch.wrap_error : m.wrap_error,
    patch.computer_sound !== undefined ? (patch.computer_sound ? 1 : 0) : m.computer_sound,
    patch.notes_lines ?? m.notes_lines,
    patch.notes_edited !== undefined ? (patch.notes_edited ? 1 : 0) : m.notes_edited,
    now(),
    id,
  );
  return getMeeting(id)!;
}

export const listLines = (meetingId: string) => all<LineRow>('SELECT * FROM meeting_lines WHERE meeting_id = ? ORDER BY seq', meetingId);
export const getLine = (id: string) => get<LineRow>('SELECT * FROM meeting_lines WHERE id = ?', id);

export function addLine(l: { meetingId: string; text: string; lang: string | null; atMs: number; asked: boolean; heard: Heard }): LineRow {
  const seq = (get<{ n: number }>('SELECT MAX(seq) AS n FROM meeting_lines WHERE meeting_id = ?', l.meetingId)?.n ?? 0) + 1;
  const id = uid('ml_');
  run('INSERT INTO meeting_lines (id, meeting_id, seq, at_ms, text, lang, asked, heard, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)', id, l.meetingId, seq, Math.max(0, Math.round(l.atMs)), l.text, l.lang, l.asked ? 1 : 0, l.heard, now());
  run('UPDATE meetings SET updated_at = ? WHERE id = ?', now(), l.meetingId);
  return getLine(id)!;
}

export function editLine(id: string, text: string) {
  if (!text) run('DELETE FROM meeting_lines WHERE id = ?', id);
  else run('UPDATE meeting_lines SET text = ?, edited = 1 WHERE id = ?', text, id);
  return getLine(id);
}

export const decisionsOf = (m: MeetingRow) => P<string[]>(m.decisions_json, []) || [];
export const actionsOf = (m: MeetingRow) => P<ActionItem[]>(m.actions_json, []) || [];
