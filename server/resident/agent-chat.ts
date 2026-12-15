// Each of the person's agents has one conversation of its own (a thread of kind agent_chat). The person
// talks to the agent there, and what the agent does on its own shows there too: a run from a goal, a
// watcher, the phone or a hand-over still works in a conversation of its own (worker.ts), and is posted
// into the agent's conversation as one message that points at that work. It shows the work live, then
// the report. A check that found nothing leaves no trace. The message is the agent's, so the next
// thing the person asks there can build on it.
import { publish } from '../events.ts';
import { get, now, registerMigration, run } from '../db.ts';
import { getUserById } from '../auth.ts';
import * as A from '../agent/store.ts';
import type { AgentBrief } from '../agent/api.ts';
import { changed } from './store.ts';
import { defaultAgent, getAgent, journalBrief, DEFAULT_NAME } from './agents.ts';
import type { AgentRow, TicketRow } from './types.ts';

registerMigration(
  '230_agent_chat',
  `
ALTER TABLE resident_agents ADD COLUMN thread_id TEXT;
ALTER TABLE resident_agents ADD COLUMN pic TEXT;
ALTER TABLE resident_agents ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0;
CREATE INDEX resident_agents_thread ON resident_agents(thread_id);
`,
);

/** What a run posted into the agent's conversation carries, besides the job it points at. */
export interface RunMeta {
  ticket: string;
  /** The conversation the work itself happened in. */
  thread: string | null;
  title: string;
  source: TicketRow['source'];
  /** Set when the run has ended. */
  status?: TicketRow['status'];
  note?: { en: string; ar: string } | null;
  /** A run that did not finish, tried again or set aside: it no longer asks for anything. */
  settled?: boolean;
}

/** The agent whose own conversation this is. */
export function agentOfThread(threadId: string | null | undefined): AgentRow | undefined {
  if (!threadId) return undefined;
  const r = get<{ id: string }>('SELECT id FROM resident_agents WHERE thread_id = ?', threadId);
  return r ? getAgent(r.id) : undefined;
}

const isArabic = (userId: string) => getUserById(userId)?.locale === 'ar';

/** The first thing an agent says in its own conversation: who it is and what it is for, then a question. */
export function greeting(a: AgentRow, ar: boolean): string {
  const said = (a.purpose || '').trim().replace(/[.。]+$/, '');
  // A job written as "Looks after the stalls" follows "My job:" in lower case; one that starts with a
  // name ("Mariam's inbox") or an acronym keeps its capital.
  const job = !ar && /^[A-Z][a-z]+s\b(?!['’])/.test(said) ? said[0].toLowerCase() + said.slice(1) : said;
  if (a.is_default) {
    return ar
      ? 'سلّمني أي عمل تريد إنجازه وسأعمل عليه وحدي. ما أفعله بنفسي يظهر هنا، وأستأذنك قبل أن أرسل أو أغيّر أي شيء. بماذا أبدأ؟'
      : 'Hand me anything you want done and I’ll work on it on my own. What I do by myself shows up here, and I ask before I send or change anything. What should I start with?';
  }
  if (job) return ar ? `أنا ${a.name}. عملي: ${job}. ما أفعله بنفسي يظهر هنا. بماذا أبدأ؟` : `I’m ${a.name}. My job: ${job}. What I do on my own shows up here. What should I start with?`;
  return ar ? `أنا ${a.name}. أخبرني ما العمل الذي أتولاه، وبماذا أبدأ.` : `I’m ${a.name}. Tell me what job I own, and what to start with.`;
}

/** The agent's own conversation, made the first time it is asked for, with the agent's greeting in it. */
export function agentChat(a: AgentRow): string {
  const have = a.thread_id ? A.getThread(a.thread_id) : undefined;
  if (have && have.user_id === a.user_id) return have.id;
  const title = a.is_default && a.name === DEFAULT_NAME ? (isArabic(a.user_id) ? 'سُلّم' : DEFAULT_NAME) : a.name;
  const t = A.createThread(a.user_id, title, null, { kind: 'agent_chat' });
  run('UPDATE resident_agents SET thread_id = ? WHERE id = ?', t.id, a.id);
  A.addMessage({ threadId: t.id, role: 'assistant', content: greeting(a, isArabic(a.user_id)), meta: { greeting: true } as any });
  changed(a.user_id);
  return t.id;
}

/** Renamed: its conversation carries the new name. */
export function renameAgentChat(a: AgentRow) {
  if (a.thread_id && A.getThread(a.thread_id)) A.touchThread(a.thread_id, { title: a.name });
}

/** A message typed in an agent's own conversation is worked on as that agent: its instructions, journal and model. */
export function chatAs(threadId: string | null | undefined, userId: string): { agent: AgentBrief; aliasId: string | null } | null {
  const a = agentOfThread(threadId);
  if (!a || a.user_id !== userId || a.status === 'archived') return null;
  return { agent: { id: a.id, name: a.name, instructions: a.instructions, journal: journalBrief(a.id) }, aliasId: a.alias_id };
}

/** The agent a run belongs to: the one in its mandate, else the person's first agent. */
function ownerOf(t: TicketRow): AgentRow {
  const a = getAgent(t.agent_id || t.mandate.agent?.id || '');
  return a && a.user_id === t.user_id && a.status !== 'archived' ? a : defaultAgent(t.user_id);
}

const runMessage = (threadId: string, jobId: string) => {
  const r = get<{ id: string }>('SELECT id FROM messages WHERE thread_id = ? AND job_id = ? ORDER BY seq DESC LIMIT 1', threadId, jobId);
  return r ? A.getMessage(r.id) : undefined;
};

function post(home: string, t: TicketRow, jobId: string, content: string, meta: RunMeta) {
  const msg = A.addMessage({ threadId: home, role: 'assistant', content, jobId, meta: { run: meta } as any });
  publish(`thread:${home}`, 'message.added', msg);
  publish(`user:${t.user_id}`, 'agent.changed');
  return msg;
}

/** Work long enough to be several parts reports once, at its end, in its own conversation (long.ts). */
const mirrored = (t: TicketRow) => !t.mandate.long;

/**
 * A run started: it shows in the agent's conversation at once, so the person sees it working there and
 * answers its questions there. A goal that keeps quiet still shows while it looks; if it finds nothing,
 * the message goes again when it ends.
 */
export function runStarted(t: TicketRow, jobId: string, threadId: string) {
  if (!mirrored(t)) return;
  try {
    const home = agentChat(ownerOf(t));
    if (runMessage(home, jobId)) return;
    post(home, t, jobId, '', { ticket: t.id, thread: threadId, title: t.title, source: t.source });
  } catch (e) {
    console.warn('[agent] posting a run', (e as Error).message);
  }
}

/** A run ended: its message gets the report, or goes when there was nothing to report. */
export function runSettled(t: TicketRow) {
  if (!mirrored(t) || !t.job_id || !['done', 'quiet', 'skipped', 'failed', 'stopped'].includes(t.status)) return;
  try {
    const a = ownerOf(t);
    const quiet = t.status === 'quiet' || t.status === 'skipped';
    const home = quiet ? a.thread_id : agentChat(a);
    if (!home) return;
    const had = runMessage(home, t.job_id);
    if (quiet) {
      if (had) {
        A.removeMessage(had.id);
        publish(`thread:${home}`, 'message.removed', { id: had.id });
      }
      return;
    }
    const job = A.getJob(t.job_id);
    const text = t.status === 'done' ? (job?.final_text || t.report || '').trim() : '';
    const meta: RunMeta = { ticket: t.id, thread: t.thread_id, title: t.title, source: t.source, status: t.status, note: t.note };
    if (!had) {
      post(home, t, t.job_id, text, meta);
      return;
    }
    // Ended after the person last looked: it counts as new in the list again.
    const msg = A.setMessageText(had.id, text, { ...(had.meta || {}), run: meta } as any, now());
    publish(`thread:${home}`, 'message.updated', msg);
    publish(`user:${t.user_id}`, 'agent.changed');
  } catch (e) {
    console.warn('[agent] posting a report', (e as Error).message);
  }
}

/** A run that did not finish was tried again or set aside: its message stops offering either. */
export function runSetAside(t: TicketRow) {
  if (!t.job_id) return;
  try {
    const home = ownerOf(t).thread_id;
    const had = home ? runMessage(home, t.job_id) : undefined;
    const run = (had?.meta as any)?.run as RunMeta | undefined;
    if (!had || !run || run.settled) return;
    const msg = A.setMessageText(had.id, had.content, { ...(had.meta || {}), run: { ...run, settled: true } } as any);
    publish(`thread:${home}`, 'message.updated', msg);
  } catch (e) {
    console.warn('[agent] setting a run aside', (e as Error).message);
  }
}
