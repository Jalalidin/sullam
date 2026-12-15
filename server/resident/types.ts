// The resident agent: Sullam working for one person on its own, between conversations. Shaped on the
// super-agent pattern: one router takes every input (a goal's schedule, a watcher, a message from the
// phone, "run now") and only dispatches; each worker runs one ticket in a conversation of its own under a
// mandate that cannot change once the ticket exists; a watchdog stops work that stalls, loops or runs over
// its time; and only what needs the person reaches them.
import type { MissionTerms, Parked } from '../agent/missions.ts';
import type { Rung } from '../policy.ts';
import type { DataClass } from '../config.ts';

export interface Bi {
  en: string;
  ar: string;
}

/** When a goal runs. `watch`: whenever its watcher finds something new. Times are this computer's local time. */
export type WhenKind = 'manual' | 'every' | 'daily' | 'weekdays' | 'weekly' | 'watch';
export interface When {
  kind: WhenKind;
  hours?: number; // every: 1, 2, 3, 4, 6 or 12
  at?: string; // daily, weekdays, weekly: HH:MM
  day?: number; // weekly: 0 = Sunday … 6 = Saturday
}

/**
 * What a goal watches. folder: files added or changed in a folder the person shared. tool: new items in what a
 * reading tool returns (a connection's mail, calendar or anything else), checked every few minutes.
 */
export type Watch = { kind: 'folder'; grantId: string; sub?: string; minutes?: number } | { kind: 'tool'; tool: string; args?: Record<string, unknown>; minutes?: number; label?: string };

export type GoalStatus = 'on' | 'off' | 'archived';

/**
 * One of the person's agents: a name, the one job it owns, standing instructions, a model and a tool
 * list. Every person starts with one (the default, which coordinates the others); more can be added,
 * by the person or by the assistant, up to the person's cap (prefs.maxAgents). What is known about the
 * person is shared by all of them; each keeps notes and a journal of its own.
 */
export interface AgentRow {
  id: string;
  user_id: string;
  name: string;
  instructions: string;
  alias_id: string | null; // null: the person's default model
  tools: string[] | null; // allow-list; null = every tool the person has
  is_default: number;
  /** paused: its goals wait and no work goes to it; it keeps its notes and frees its place under the cap. */
  status: 'on' | 'paused' | 'archived';
  /** The one job this agent owns, in a line. Shown in the roster the other agents see. */
  purpose: string;
  /** Who made it: the person, or the assistant (after the person's OK, or freely when they chose that). */
  made_by: 'person' | 'assistant';
  /** The conversation it was made in, when the assistant made it. */
  made_in: string | null;
  /** Its own conversation (agent-chat.ts), made the first time it is opened or does something. */
  thread_id?: string | null;
  /** Its picture: a shape and a tone, "shape:tone" (web/ui/agent-pic.tsx). Null: one is chosen from its id. */
  pic?: string | null;
  /** Listed first under Agents. */
  pinned?: number;
  created_at: string;
  updated_at: string;
}
/** How many agents may be on at once: the default, and the range the person may set. */
export const AGENT_CAP = { default: 8, min: 2, max: 12 };

/** did: a record of finished work. promise, open: something to come back to, until closed. note: kept for later runs. */
export type JournalKind = 'did' | 'promise' | 'open' | 'note';
export interface JournalRow {
  id: string;
  user_id: string;
  agent_id: string;
  kind: JournalKind;
  text: string;
  ticket_id: string | null;
  thread_id: string | null;
  due_at: string | null;
  /** pending: written after the work read outside text; the person keeps or drops it (its runs do not see it). */
  status: 'open' | 'closed' | 'pending';
  /** The class of the work that wrote it: only runs at that class or above, for someone cleared to it, read it. */
  data_class: string;
  created_at: string;
  closed_at: string | null;
}

/** The agent a ticket runs as, frozen with the mandate. */
export interface MandateAgent {
  id: string;
  name: string;
  instructions: string;
  aliasId: string | null;
  tools: string[] | null;
}

export interface GoalRow {
  id: string;
  user_id: string;
  agent_id: string | null; // null: the default agent
  title: string;
  brief: string; // what to achieve, in the person's words
  when: When;
  watch: Watch | null;
  tools: string[] | null; // allow-list; null = every tool the person has
  max_minutes: number;
  quiet: number; // 1 = say nothing when there is nothing to report
  /** 1 = what its watch finds is sorted first (sort.ts): only what matters starts work. On for new watch goals. */
  sorted: number;
  status: GoalStatus;
  version: number; // goes up on every change; tickets keep the version they were made from
  created_at: string;
  updated_at: string;
  last_run_at: string | null;
  last_ticket: string | null;
}

/** Fixed when the ticket is made; the worker reads it, nothing writes it again. */
export interface Mandate {
  v: 1;
  goal: string; // what to achieve
  title: string;
  why: string; // what started this ticket
  found?: string; // what the watcher found, for the worker to read
  /** The found items (resident_events) this ticket works on. */
  events?: string[];
  /** The highest level sorting gave them (sort.ts), when sorting is on for the goal. */
  level?: 'now' | 'today';
  /** One of them came under a loud rule of the person's marked "even at night", with a checked time. */
  night?: boolean;
  rung: Rung;
  tools: string[] | null;
  maxMinutes: number;
  quiet: boolean;
  source: { kind: TicketSource; goalId?: string | null; goalVersion?: number | null };
  /** Which agent does the work, with its instructions and model as they were when the ticket was made. */
  agent?: MandateAgent;
  /** One part of long work (server/resident/long.ts): which run, and which part. The note is read when the part starts. */
  long?: { id: string; part: number };
  /** Handed over by another agent: the conversation its report goes back to, and who handed it. */
  from?: { threadId: string; agent: string };
  /** The class of the work it was handed on from (a hand-over, a mission's chat): its work starts at least there. */
  dataClass?: DataClass;
  /** What the conversation that handed it over had read from outside: the work starts marked with it. */
  outside?: string[];
}

export type TicketSource = 'goal' | 'watch' | 'phone' | 'manual' | 'long';
export type TicketStatus = 'queued' | 'running' | 'waiting' | 'done' | 'quiet' | 'failed' | 'stopped' | 'skipped';
export const OPEN_TICKET: TicketStatus[] = ['queued', 'running', 'waiting'];

export interface TicketRow {
  id: string;
  user_id: string;
  goal_id: string | null;
  agent_id: string | null;
  source: TicketSource;
  title: string;
  mandate: Mandate;
  mandate_hash: string;
  status: TicketStatus;
  job_id: string | null;
  thread_id: string | null;
  attempt: number;
  report: string | null;
  /** Why the watchdog or the router stepped in, when it did. */
  note: Bi | null;
  /** The person has seen a failure and set it aside: it leaves Needs you. */
  settled: number;
  created_at: string;
  started_at: string | null;
  ended_at: string | null;
}

/**
 * Long work: one request worked on for hours, in parts of LONG_PART_MINUTES. Each part starts from the
 * progress note the last one saved. Two parts in a row that add nothing to "done" stop and ask the person.
 */
export interface ProgressNote {
  done: string[];
  next: string[];
  notes: string;
  finished: boolean;
  /** The finish check already sent a claim that the whole work is finished back once (stage 3B). */
  rechecked?: boolean;
  at: string | null;
}
export type LongStatus = 'running' | 'asking' | 'done' | 'stopped';
/** finished: the agent said the goal is met. time: its hours ran out. stuck: two parts without progress, then stopped. */
export type LongReason = 'finished' | 'time' | 'stuck' | 'person' | 'blocked';
/** A mission (server/agent/missions.ts): long work with written terms, started from a chat. */
export interface MissionPart {
  terms: MissionTerms;
  /** The person's own words from the chat it started in. */
  words: string[];
  level: 'act' | 'draft';
  /** The chat it started in: the closing report goes there too. */
  origin_thread: string | null;
  /** How sensitive that chat was when the mission started: every part starts at least there. */
  dataClass?: DataClass;
  parked: Parked[];
  sent: { day: string; n: number } | null;
}
export interface LongRow {
  id: string;
  user_id: string;
  agent_id: string | null;
  title: string;
  brief: string;
  status: LongStatus;
  reason: LongReason | null;
  hours: number;
  part: number; // parts started so far
  done_before: number; // items in "done" when the current part started
  streak: number; // parts in a row that added nothing
  note: ProgressNote;
  thread_id: string | null;
  last_ticket: string | null; // the last part whose end was handled
  asked_at: string | null;
  created_at: string;
  deadline_at: string;
  updated_at: string;
  ended_at: string | null;
  /** Set when this long work is a mission. */
  mission: MissionPart | null;
}
export const LONG_MAX_HOURS = 8;
/** A mission may run longer than other long work: days, within its daily limits. */
export const MISSION_MAX_HOURS = 72;
