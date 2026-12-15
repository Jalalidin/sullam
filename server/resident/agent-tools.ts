// The assistant's own hands on the roster: see the person's agents, make a new one when a job needs a
// standing owner, hand a request to the agent that owns it, and pause or archive one. This is what lets
// Sullam "create bots itself" (docs/RESEARCH_NOTES.md §15), within rules the person keeps:
//
//   - A cap. Only so many agents are on at once (prefs.maxAgents); a paused or archived one frees its place.
//   - One job each. An agent is made with the single job it owns, in a line; the roster every agent sees
//     is what stops two of them doing the same work.
//   - Asking. By default a card shows the new agent (name, job, instructions) and one tap makes it. The
//     person may choose "without asking": then it is made within the cap and they are told, with Undo.
//     When the conversation has read outside content (a web page, a connector, a system) it always asks:
//     a page must not be able to plant a standing agent.
//   - Never wider. An agent the assistant makes gets at most the tools of the work that made it, and no
//     "always allow" of its own.
//   - No chains. Work that was itself handed over cannot hand over again, and one piece of work hands
//     over at most three requests.
import { registerTool, type ToolContext } from '../agent/tools.ts';
import * as A from '../agent/store.ts';
import { jobDataClass } from '../agent/harness.ts';
import { all } from '../db.ts';
import { publish } from '../events.ts';
import { record } from '../ledger.ts';
import { notify } from '../notify.ts';
import { AgentError, agentCap, agentRoom, archiveAgent, getAgent, insertAgent, listAgents, listRoster, movedText, pauseAgent, updateAgent, type MovedGoal } from './agents.ts';
import { getPrefs } from './prefs.ts';
import { submit } from './router.ts';
import * as R from './store.ts';
import { ticketForJob } from './store.ts';
import { agentOfJob, outsideInThread } from './tools.ts';
import { markOutside, outsideSources } from '../agent/outside.ts';
import { onSettled } from './worker.ts';
import { syncSchedules } from './schedule.ts';
import type { AgentRow, When } from './types.ts';

const clip = (s: unknown, n: number) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
const MADE_PER_DAY = 3;
const HANDED_PER_JOB = 3;

/** Agents the assistant made for this person in the last day. */
const madeLately = (userId: string) => all("SELECT id FROM resident_agents WHERE user_id = ? AND made_by = 'assistant' AND created_at >= ?", userId, new Date(Date.now() - 86400_000).toISOString()).length;

/** The roster as every agent reads it: who owns which job. */
export function rosterLines(userId: string, me?: string): string[] {
  return listRoster(userId).map((a) => {
    const job = a.is_default ? 'coordinates the others and takes anything nobody owns' : a.purpose || clip(a.instructions, 100) || 'no job written yet';
    return `- ${a.name}${a.id === me ? ' (you)' : ''}: ${job}${a.status === 'paused' ? ' [paused]' : ''}`;
  });
}

function find(userId: string, ref: unknown, paused = false): AgentRow | undefined {
  const q = String(ref ?? '').trim().replace(/^@/, '').toLowerCase();
  if (!q) return undefined;
  return (paused ? listRoster(userId) : listAgents(userId)).find((a) => a.id === q || a.name.toLowerCase() === q);
}

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
/** The schedule the model asked for, checked; null when it gave none; a sentence when it is wrong. */
function readWhen(a: any): When | null | string {
  const kind = String(a?.when || '').trim();
  if (!kind) return null;
  const at = String(a?.at || '').trim();
  if (kind === 'every_few_hours') {
    const hours = Number(a?.hours);
    return [1, 2, 3, 4, 6, 12].includes(hours) ? { kind: 'every', hours } : 'For every_few_hours, hours must be 1, 2, 3, 4, 6 or 12.';
  }
  if (!['daily', 'weekdays', 'weekly'].includes(kind)) return 'when must be daily, weekdays, weekly or every_few_hours.';
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(at)) return 'Give at as a time like 08:30.';
  if (kind === 'weekly') {
    const day = Number(a?.weekday);
    return Number.isInteger(day) && day >= 0 && day <= 6 ? { kind: 'weekly', at, day } : 'For weekly, weekday must be 0 (Sunday) to 6 (Saturday).';
  }
  return { kind: kind as 'daily' | 'weekdays', at };
}
const whenWords = (w: When) => (w.kind === 'every' ? `every ${w.hours} ${w.hours === 1 ? 'hour' : 'hours'}` : w.kind === 'daily' ? `every day at ${w.at}` : w.kind === 'weekdays' ? `on weekdays at ${w.at}` : `every ${DAYS[w.day ?? 0]} at ${w.at}`);

/** Why making an agent needs the person's OK now, or null when they said it does not. */
function asksToMake(_args: unknown, ctx: ToolContext): string | null {
  // At "Act and report" the second check decides this in the person's place (madeByCheck below).
  if (outsideInThread(ctx.threadId, ctx.jobId)) return `This conversation read outside content (the web, a connected app or a system), so ${ctx.acting ? 'the second check looks at' : 'you decide'} whether a new agent is made.`;
  // "Act and report": made directly; the person is told at once and can undo it.
  if (ctx.acting) return null;
  return getPrefs(ctx.user.id).makeAgents === 'free' ? null : 'Sullam asks before it adds an agent. You can let it add them without asking on the Agent page.';
}

export function registerAgentTools() {
  registerTool({
    name: 'list_agents',
    title: { en: 'Look at your assistants', ar: 'عرض مساعديك' },
    description: "List the person's agents: each one's name, the job it owns, whether it is on or paused, and how many more could be added. Use it before handing work over or proposing a new agent.",
    parameters: { type: 'object', properties: {} },
    risk: 'read',
    outside: false, // the person's own assistants
    source: 'core',
    preview: () => 'Looked at your agents',
    // The roster rides with the tool, so whoever may use it already knows who owns what.
    promptNote: (u) => {
      const lines = rosterLines(u.id);
      if (lines.length < 2) return `The person has one agent so far (${lines.length ? listRoster(u.id)[0].name : 'Sullam'}). For a job to be done regularly or watched over time, you may offer to make an agent that owns it (create_agent, up to ${agentCap(u.id)} agents).`;
      return [
        "The person's agents and the one job each owns:",
        ...lines.slice(0, 12),
        `When a request belongs to another agent's job, hand it over with hand_to_agent instead of doing it yourself. When a recurring job has no owner, you may offer to make an agent for it with create_agent (${agentRoom(u.id)} of ${agentCap(u.id)} places free). Never make one for a single task.`,
      ].join('\n');
    },
    handler: async (_args, ctx) => {
      const me = agentOfJob(ctx.user.id, ctx.jobId);
      const lines = rosterLines(ctx.user.id, me.id);
      return { content: [...lines, '', `${agentRoom(ctx.user.id)} of ${agentCap(ctx.user.id)} places are free.`].join('\n'), summary: `${lines.length} ${lines.length === 1 ? 'agent' : 'agents'}`, data: { agents: listRoster(ctx.user.id).map((a) => ({ id: a.id, name: a.name, job: a.purpose, status: a.status })) } };
    },
  });

  registerTool({
    name: 'create_agent',
    title: { en: 'Add an assistant', ar: 'إضافة مساعد' },
    description:
      'Make a new agent that owns one standing job for the person (for example "watch my inbox and tell me each morning what matters"). Only for work that recurs or needs watching over time, never for a single task, and only when no existing agent owns that job (see list_agents). Give a short name, the job in one line, and instructions the agent will follow every time. When the job should run on a schedule, give when and at too: the agent then starts by itself at that time. Without a schedule the agent does nothing on its own until it is handed work or given a goal, and you must say so plainly.',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'A short name, one or two words.' },
        job: { type: 'string', description: 'The one job it owns, in a line of at most 120 characters.' },
        instructions: { type: 'string', description: 'What it should do every time, how, and what to report. A few sentences.' },
        when: { type: 'string', enum: ['daily', 'weekdays', 'weekly', 'every_few_hours'], description: 'Optional: when it runs by itself.' },
        at: { type: 'string', description: 'For daily, weekdays and weekly: the time, as HH:MM in the person\u2019s time.' },
        weekday: { type: 'integer', description: 'For weekly: 0 is Sunday, 6 is Saturday.' },
        hours: { type: 'integer', description: 'For every_few_hours: 1, 2, 3, 4, 6 or 12.' },
      },
      required: ['name', 'job'],
    },
    risk: 'write',
    asks: asksToMake,
    // After outside content, at "Act and report", the second check may answer in the person's place.
    check: (_a, ctx) => !!ctx.acting,
    source: 'core',
    preview: (a) => {
      const w = readWhen(a);
      return `Add an agent called “${clip(a?.name, 40)}”: ${clip(a?.job, 120)}${w && typeof w !== 'string' ? ` It runs ${whenWords(w)}.` : ''}`;
    },
    handler: async (args, ctx) => {
      const name = clip(args?.name, 40).replace(/^@+/, '');
      const job = clip(args?.job, 160);
      if (!name || /[\n@]/.test(name)) return { content: 'Give the agent a short name without @.', isError: true };
      if (job.length < 8) return { content: 'Say in one line which job this agent owns.', isError: true };
      const when = readWhen(args);
      if (typeof when === 'string') return { content: when, isError: true };
      if (when && R.listGoals(ctx.user.id).length >= 40) return { content: 'The person already has 40 goals, so this agent cannot be given a schedule. Make it without one, or tell them.', isError: true };
      if (madeLately(ctx.user.id) >= MADE_PER_DAY) return { content: `You have already made ${MADE_PER_DAY} agents for this person today. Do not make more; use the ones they have, or tell them they can add one themselves on the Agent page.`, isError: true };
      // Never wider than the work that made it.
      const tools = ((ctx.jobId ? (A.getJob(ctx.jobId)?.mandate as any)?.tools : null) as string[] | null) || null;
      try {
        const a = insertAgent({ userId: ctx.user.id, name, purpose: job, instructions: clip(args?.instructions, 4000), tools, madeBy: 'assistant', madeIn: ctx.threadId || null });
        record({ actor: ctx.user.id, actorType: 'agent', action: 'agent.created', subject: a.id, jobId: ctx.jobId, summary: `Sullam added the agent ${a.name}: ${job}`, data: { by: 'assistant', asked: !!ctx.personApproved } });
        // Made without a card: the person is told at once and can undo it there.
        if (!ctx.personApproved) notify(`user:${ctx.user.id}`, { kind: 'agent.made', title: `Sullam added an assistant: ${a.name}`, body: job, href: `#/agent/${a.id}`, attention: false, data: { agentId: a.id } });
        // Its schedule is a goal of its own, which the person can change or switch off on the Agent page.
        if (when) {
          R.insertGoal({ userId: ctx.user.id, agentId: a.id, title: job.slice(0, 120), brief: clip(args?.instructions, 4000) || job, when, watch: null, tools: null, maxMinutes: 20, quiet: false });
          syncSchedules();
        }
        publish(`user:${ctx.user.id}`, 'agent.changed', { id: a.id });
        const runs = when
          ? `It runs ${whenWords(when)}; tell the person that time, and that they can change it on the Agent page.`
          : 'It has NO schedule: it does nothing on its own until it is handed work or given a goal. Say exactly that, do not say it "starts" at any time, and tell the person they can add a goal for it on the Agent page.';
        return { content: `${a.name} now exists and owns: ${job}. ${runs} ${agentRoom(ctx.user.id)} places are left.`, summary: `${a.name}: ${job}`, data: { id: a.id, name: a.name, scheduled: !!when, direct: !ctx.personApproved } };
      } catch (e) {
        if (e instanceof AgentError) return { content: `${e.message} Tell the person; do not try another name to get around the limit.`, isError: true };
        throw e;
      }
    },
  });

  registerTool({
    name: 'hand_to_agent',
    title: { en: 'Hand it to an assistant', ar: 'تسليمها إلى مساعد' },
    description: "Give a request to the agent that owns that job. It works on its own in the background with its own instructions and notes, and its report comes back to this conversation when it is done. Write the whole request with every detail the person gave: the other agent does not see this conversation.",
    parameters: {
      type: 'object',
      properties: {
        agent: { type: 'string', description: "The agent's name, as list_agents gives it." },
        request: { type: 'string', description: 'The whole request, self-contained.' },
        title: { type: 'string', description: 'A few words to name the work.' },
      },
      required: ['agent', 'request'],
    },
    risk: 'own',
    source: 'core',
    preview: (a) => `Hand to ${clip(a?.agent, 40)}: ${clip(a?.title || a?.request, 70)}`,
    handler: async (args, ctx) => {
      const me = agentOfJob(ctx.user.id, ctx.jobId);
      const to = find(ctx.user.id, args?.agent);
      const request = String(args?.request || '').trim().slice(0, 4000);
      if (!to) {
        const paused = find(ctx.user.id, args?.agent, true);
        return { content: paused ? `${paused.name} is paused. Tell the person; they can turn it on again on the Agent page.` : `No agent of theirs is called “${clip(args?.agent, 40)}”. Use list_agents.`, isError: true };
      }
      if (to.id === me.id) return { content: 'That is you. Do the work yourself.', isError: true };
      if (request.length < 8) return { content: 'Write the whole request.', isError: true };
      const mine = ctx.jobId ? ticketForJob(ctx.jobId) : undefined;
      if (mine?.mandate.from) return { content: 'This work was itself handed over, so it cannot be handed on. Finish it, or say in your report what is left for the person.', isError: true };
      const handed = ctx.jobId ? A.listSteps(ctx.jobId).filter((s: any) => s.tool === 'hand_to_agent' && s.status === 'done').length : 0;
      if (handed >= HANDED_PER_JOB) return { content: `You have handed over ${HANDED_PER_JOB} requests in this piece of work, which is the limit.`, isError: true };
      // What this conversation read from outside goes with the request: the other agent's work is held as this one is.
      const outside = outsideSources(ctx.threadId, ctx.jobId);
      // Never wider than the work that hands it over, as with an agent it makes.
      const within = ((ctx.jobId ? (A.getJob(ctx.jobId)?.mandate as any)?.tools : null) as string[] | null) || null;
      const r = submit({ userId: ctx.user.id, source: 'manual', within, why: `Handed over by ${me.name}`, dataClass: jobDataClass(ctx), brief: request, title: clip(args?.title, 120) || request.slice(0, 80), agentId: to.id, from: ctx.threadId ? { threadId: ctx.threadId, agent: me.name } : undefined, outside });
      if ('skipped' in r) return { content: `${to.name} could not take it: ${r.skipped.en}.`, isError: true };
      return { content: `Handed to ${to.name}. Its report will arrive in this conversation when it is done. Tell the person in one line and do not do the same work yourself.`, summary: `${to.name}: ${r.ticket.title}`, data: { ticketId: r.ticket.id, agentId: to.id } };
    },
  });

  registerTool({
    name: 'change_agent',
    title: { en: 'Change an assistant', ar: 'تعديل مساعد' },
    description: "Pause, turn on, archive or rewrite one of the person's agents, when they ask for it. The first agent cannot be paused or archived.",
    parameters: {
      type: 'object',
      properties: {
        agent: { type: 'string', description: "The agent's name." },
        action: { type: 'string', enum: ['pause', 'resume', 'archive', 'edit'] },
        job: { type: 'string', description: 'For edit: the job it owns, in one line.' },
        instructions: { type: 'string', description: 'For edit: its instructions, in full.' },
      },
      required: ['agent', 'action'],
    },
    risk: 'write',
    // Stopping or rewriting a standing agent is the person's decision every time.
    asks: (_a, ctx) => (ctx.acting ? 'Changing one of your agents: the second check looks at whether you asked for it.' : 'Changing one of your agents is always your decision.'),
    check: (_a, ctx) => !!ctx.acting,
    source: 'core',
    preview: (a) => `${({ pause: 'Pause', resume: 'Turn on', archive: 'Archive', edit: 'Rewrite' } as Record<string, string>)[String(a?.action)] || 'Change'} the agent ${clip(a?.agent, 40)}`,
    handler: async (args, ctx) => {
      const a = find(ctx.user.id, args?.agent, true);
      if (!a) return { content: `No agent of theirs is called “${clip(args?.agent, 40)}”.`, isError: true };
      const action = String(args?.action || '');
      let moved: MovedGoal[] = [];
      try {
        if (action === 'pause' || action === 'resume') {
          if (a.is_default) return { content: 'The first agent stays on.', isError: true };
          pauseAgent(a.id, action === 'pause');
        } else if (action === 'archive') {
          // Its goals keep its tool list and are paused (#654); the person is told which.
          const r = archiveAgent(a.id);
          if (!r) return { content: 'The first agent cannot be archived.', isError: true };
          moved = r.goals;
        } else if (action === 'edit') {
          if (args?.job === undefined && args?.instructions === undefined) return { content: 'Give the new job or the new instructions.', isError: true };
          updateAgent(a.id, { ...(args?.job !== undefined ? { purpose: clip(args.job, 160) } : {}), ...(args?.instructions !== undefined ? { instructions: String(args.instructions).trim().slice(0, 4000) } : {}) });
        } else return { content: 'action must be pause, resume, archive or edit.', isError: true };
      } catch (e) {
        if (e instanceof AgentError) return { content: e.message, isError: true };
        throw e;
      }
      syncSchedules();
      record({ actor: ctx.user.id, actorType: 'agent', action: `agent.${action === 'edit' ? 'changed' : action === 'resume' ? 'resumed' : `${action}d`}`, subject: a.id, jobId: ctx.jobId, summary: `Sullam ${action === 'edit' ? 'rewrote' : `${action}d`} the agent ${a.name} at the person's request${movedText(moved, false)}` });
      publish(`user:${ctx.user.id}`, 'agent.changed', { id: a.id });
      return { content: `Done: ${a.name} (${action}).${moved.length ? ` Its goals are paused, keeping its tools: ${moved.map((g) => g.title).join(', ')}.` : ''}`, summary: `${a.name}: ${action}` };
    },
  });

  // Work that was handed over reports back to the conversation it came from.
  onSettled((t) => {
    const from = t.mandate.from;
    if (!from?.threadId || !['done', 'failed', 'stopped'].includes(t.status)) return;
    const thread = A.getThread(from.threadId);
    if (!thread || thread.user_id !== t.user_id) return;
    const who = getAgent(t.agent_id || t.mandate.agent?.id || '')?.name || 'The agent';
    const body = t.status === 'done' ? String(t.report || '').trim().slice(0, 1800) || 'Done, with nothing to report.' : `It did not finish (${t.note?.en || t.status}).`;
    const link = t.thread_id ? `\n\n[Open ${who}'s work](#/chat/${t.thread_id})` : '';
    // The report carries what the handed-over work read: the conversation is at least that sensitive from now on.
    if (t.job_id) A.raiseThreadClass(thread.id, A.getJob(t.job_id)?.data_class);
    const msg = A.addMessage({ threadId: thread.id, role: 'assistant', content: `**${who}** on “${t.title}”:\n\n${body}${link}`, meta: { agent: { id: t.agent_id, name: who }, ticketId: t.id } as any });
    // A report written after reading outside text brings that text into the conversation it lands in.
    if (t.job_id) for (const src of outsideSources(null, t.job_id)) markOutside({ id: `${t.job_id}:report`, thread_id: thread.id }, src);
    publish(`thread:${thread.id}`, 'message.added', msg);
  });
}
