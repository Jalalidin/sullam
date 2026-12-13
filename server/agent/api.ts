// Thin contract so other features (routines, desks, MCP, A2A) can start agent work without
// importing the harness. The harness calls setJobStarter() when it loads.
import type { Rung } from '../policy.ts';
import type { Effort } from '../providers/effort.ts';
import type { ThreadMode } from './store.ts';
import type { DataClass } from '../config.ts';

export interface StartJobInput {
  title: string;
  prompt: string;
  userId: string; // whose authority the job runs under
  deskId?: string | null;
  taskId?: string | null; // desk task id, sets the rung
  threadId?: string | null; // continue an existing thread
  origin?: 'chat' | 'routine' | 'desk' | 'api' | 'mcp' | 'a2a' | 'agent'; // agent: the resident agent (server/resident)
  aliasId?: string | null; // model alias chosen by the person, if any
  /**
   * Limits set by the person or routine: rung override (never above the task rung), tool allow-list,
   * time budget, how hard the model should think, and the skills (saved instructions) the person chose.
   * Kept on the job, so the ledger shows exactly which instructions a job ran under.
   */
  mandate?: { rung?: Rung; tools?: string[]; maxMinutes?: number; note?: string; /** The API token an outside agent used (server/integrations/common.ts): only it reads this work back or continues it. */ token?: string; effort?: Effort; skills?: SkillBrief[]; /** Work handed over to finish alone: a longer turn budget and a closing report. */ autonomous?: boolean; /** Asked out loud in a call: the answer will be heard, so it is short and plain. */ spoken?: boolean; /** Heard in a meeting, through the microphone or the call's sound: not the person's own words (agent/addresses.ts). */ heard?: 'mic' | 'call'; /** The original request, when this job carries on earlier work. */ goal?: string; /** One of the person's agents (server/resident/agents.ts): its name, standing instructions and journal. */ agent?: AgentBrief; /** One part of long work: it saves a progress note and stops when its time is up. */ long?: { id: string; part: number; endsAt: string }; /** The person switched on "Web": the web is searched before the model starts. */ web?: boolean; /** Asked in the Sullam window on this Mac, not from the phone (stage 14): screen control may start. */ atMac?: boolean; /** The desktop app's Chat tab: answers only, from what Sullam already holds (toolrun.ts chatMandate). */ chatOnly?: boolean; /** The conversation is in Chat mode (round 18): looking up and small things only (toolrun.ts chatTool). */ chat?: boolean; /** A task that carried on by itself after its step limit: how many times, and its plan steps done before. */ cont?: number; contDone?: number; contStall?: number; /** What started work Sullam began alone (a goal, what its watch found), for the card's "Why now" (round 19). */ started?: { why: string; items?: string[] }; /** What this work writes reaches people other than the person it runs as (a workflow's step on a record, or one a later step passes on): their own memory and conversations stay out of it (#834). */ forOthers?: boolean };
  /** Carry on the job that stopped at its step limit: same mandate, plan and finish line. */
  continueOf?: string | null;
  /** What the person typed, when the prompt was built from a skill's template. Shown as their message. */
  display?: string;
  /** The same question asked again of another AI plan: shown as a "Second opinion" line, not a new message. */
  secondOpinion?: { aliasId: string; name: string };
  background?: boolean; // run without a person watching (routines)
  /** The work starts at least this sensitive: the class of the work that handed it on (a hand-over, a mission). */
  dataClass?: DataClass | null;
  attachments?: string[]; // ids from /api/attachments, read with the prompt
  /** Start a side chat about this conversation: it reads the conversation, and adds nothing to it. */
  sideOf?: string | null;
  /** Start a task: a conversation of its own, listed under Agent, that works in the background until it is done. */
  task?: boolean;
  /** A new conversation starts in this mode (round 18); left out, Work. An existing one keeps its own. */
  mode?: ThreadMode;
  /** A new conversation goes into this project of the person's (checked by the caller). */
  projectId?: string | null;
  /**
   * The person edited this sent message: it and what followed are replaced by the new turn. The
   * conversation as it was is kept as an archived copy.
   */
  editOf?: string | null;
  /**
   * Sullam is already working in this conversation (docs/CORE_ROADMAP.md, stage 2A):
   * steer: the words join the work in hand at its next step (a typed message's default);
   * after: they wait and start the next piece of work when this one ends (forced for files, skills,
   *   another model, a second opinion, "Continue");
   * stop: the work in hand is stopped and this starts at once;
   * reject: refused (a voice call; other apps and agents);
   * wait: this starts when the work in hand ends (a part of an agent's long work).
   */
  whenBusy?: 'steer' | 'after' | 'stop' | 'reject' | 'wait';
  /** The prompt is fixed words from Sullam ("Do it anyway"), not the person's: never read as theirs by the second check or memory. */
  fixedWords?: boolean;
  /**
   * Where this request's words came from, when someone other than the person wrote them or could have: an
   * outside agent, a record filled in from outside, a conversation that had read outside text. Each is
   * recorded as outside text read by the job before its first step (server/agent/outside.ts), so standing
   * permissions do not apply in it and what would stand after it waits for the person.
   */
  outside?: string[];
  /**
   * After a restart the job carries on where it stopped (every kind of work, docs/CORE_ROADMAP.md stage
   * 2C), unless its starter waits for its answer in memory and cannot pick it up again: 'stop'.
   */
  onRestart?: 'resume' | 'stop';
}

export type { Effort };
export interface AgentBrief {
  id: string;
  name: string;
  instructions?: string;
  /** The agent's journal as read when the job started: its own notes, given as data. */
  journal?: string;
}
export interface SkillBrief {
  id: string;
  slug: string;
  name: { en: string; ar: string };
  icon: string;
  instructions: string;
  /** The skill's other files (stage 4B), read with read_skill_file. */
  files?: string[];
}

export interface StartedJob {
  jobId: string;
  threadId: string;
  /** Resolves when the job ends; value is the final answer text (or empty). */
  done: Promise<{ status: string; text: string }>;
  /**
   * The message waits for the work already going on in the conversation (jobId is that work). `done`
   * then resolves with status 'steered' when the words joined that work, 'withdrawn' when the person took
   * them back, or the result of the work they started afterwards.
   */
  queued?: { id: string; mode: 'steer' | 'after' | 'now' };
}

/** The person's default agent (server/resident), for work handed over as a task without one named. */
type AgentResolver = (userId: string) => AgentBrief | null;
let agentResolver: AgentResolver | null = null;
export function setAgentResolver(fn: AgentResolver) {
  agentResolver = fn;
}
/** Which of the person's agents owns a conversation (its own conversation), and the model it uses. */
type ChatAgentResolver = (threadId: string, userId: string) => { agent: AgentBrief; aliasId: string | null } | null;
let chatAgentResolver: ChatAgentResolver | null = null;
export function setChatAgentResolver(fn: ChatAgentResolver) {
  chatAgentResolver = fn;
}
export function chatAgent(threadId: string, userId: string) {
  try {
    return chatAgentResolver?.(threadId, userId) ?? null;
  } catch {
    return null;
  }
}
export function defaultAgentBrief(userId: string): AgentBrief | null {
  try {
    return agentResolver?.(userId) ?? null;
  } catch {
    return null;
  }
}

type Starter = (input: StartJobInput) => Promise<StartedJob>;
let starter: Starter | null = null;

export function setJobStarter(fn: Starter) {
  starter = fn;
}

/**
 * Background a conversation brings to every job in it, added to the instructions: a meeting's
 * transcript, for example. Features add a reader; each returns nothing for conversations not theirs.
 */
type ContextReader = (threadId: string, userId: string) => string | undefined;
const readers: ContextReader[] = [];
export function addThreadContext(fn: ContextReader) {
  readers.push(fn);
}
export function threadContext(threadId: string, userId: string): string | undefined {
  const parts = readers.map((fn) => fn(threadId, userId)).filter((x): x is string => !!x);
  return parts.length ? parts.join('\n\n') : undefined;
}

export async function startJob(input: StartJobInput): Promise<StartedJob> {
  if (!starter) throw new Error('The agent harness is not loaded.');
  return starter(input);
}
