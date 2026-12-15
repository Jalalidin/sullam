// start_mission: the agent starts a mission itself from a chat (server/agent/missions.ts). A mission is long
// work (long.ts) with terms the model drafts from what the person asked; the code holds every part to them.
// At "Act and report" it starts without a card and the chat shows "Mission started · Stop"; at Draft the
// person is asked first. Only from the person's own chat, and never from inside other long work.
import { registerTool, type ToolContext } from '../agent/tools.ts';
import * as A from '../agent/store.ts';
import { jobDataClass } from '../agent/harness.ts';
import { outsideInThread } from '../agent/outside.ts';
import { readTerms, termsLines } from '../agent/missions.ts';
import { LongError, startLong } from './long.ts';
import { longPartMinutes } from './long-store.ts';
import { MISSION_MAX_HOURS } from './types.ts';

const clip = (s: unknown, n: number) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);

/** Why starting this mission needs the person's OK now, or null. */
function asksToStart(a: any, ctx: ToolContext): string | null {
  const hours = hoursOf(a);
  if (outsideInThread(ctx.threadId, ctx.jobId)) return `This conversation read outside content, so ${ctx.acting ? 'the second check looks at' : 'you decide'} whether this mission starts.`;
  if (ctx.acting) return null;
  return `Sullam asks before it starts a mission that works by itself for up to ${hours} hours.`;
}
const hoursOf = (a: any) => {
  const h = Number(a?.hours);
  return Number.isFinite(h) && h >= 0.5 ? Math.min(MISSION_MAX_HOURS, Math.round(h * 2) / 2) : 8;
};

/** The person's own words in the chat: what the mission is judged against. Never Sullam's or a program's, and never text brought in from another assistant's export. */
function wordsOf(threadId: string | null | undefined): string[] {
  if (!threadId) return [];
  return A.listMessages(threadId)
    .filter((m) => m.role === 'user' && !m.meta?.from && !m.meta?.imported && m.content.trim())
    .slice(-3)
    .map((m) => m.content.trim().slice(0, 1500));
}

export function registerMissionTools() {
  registerTool({
    name: 'start_mission',
    title: { en: 'Start a mission', ar: 'بدء مهمة' },
    description:
      'Start a mission: work that carries on by itself for hours or days, in parts of about 20 minutes, with a progress note between parts, until it is done or its time runs out. Use it when the person asks for something that should keep going on its own (apply for jobs, go through many items, keep at a search), instead of doing a few steps and stopping. Write the terms from what the person said; they can only narrow it: done_when (what finished means), sites (the only sites it may act on; reading other pages stays open), may (which outside steps a second check may allow in their place: send, upload, grant; leave one out to keep it for the person), per_day (most sends a day). After it starts, tell the person in one or two lines what it will do and that the report comes back to this chat; do not do the mission’s work here yourself.',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'A short name for the mission.' },
        goal: { type: 'string', description: 'What the mission is to do, in full, as a brief for someone who has not seen this chat.' },
        done_when: { type: 'array', items: { type: 'string' }, description: 'What finished means, one point each.' },
        sites: { type: 'array', items: { type: 'string' }, description: 'The only sites it may act on, e.g. example.com. Leave empty only when the request names no site.' },
        may: { type: 'array', items: { type: 'string', enum: ['send', 'upload', 'grant'] }, description: 'Which outside steps the second check may allow in the person’s place.' },
        per_day: { type: 'integer', description: 'The most steps that send in one day.' },
        hours: { type: 'number', description: `How long it may run in all, from 0.5 to ${MISSION_MAX_HOURS} hours.` },
      },
      required: ['title', 'goal'],
    },
    risk: 'write',
    source: 'core',
    asks: asksToStart,
    check: (_a, ctx) => !!ctx.acting,
    promptNote: () =>
      'When the person asks for work that should keep going by itself for hours or days (applying for jobs, going through many items, keeping at a search), start a mission with start_mission instead of doing a few steps and stopping. Its terms come from what they said and can only narrow it.',
    preview: (a) => `Start the mission “${clip(a?.title, 80)}” for up to ${hoursOf(a)} hours`,
    handler: async (args, ctx) => {
      const job = ctx.jobId ? A.getJob(ctx.jobId) : null;
      if (!job || job.origin !== 'chat' || job.mandate?.long || job.parent_job_id) return { content: 'A mission starts only from a chat with the person, not from other work.', isError: true };
      const words = wordsOf(ctx.threadId);
      if (!words.length) return { content: 'There is nothing the person wrote in this chat to start a mission from.', isError: true };
      const goal = String(args?.goal ?? '').trim().slice(0, 4000);
      if (goal.length < 8) return { content: 'Say in goal what the mission is to do.', isError: true };
      const terms = readTerms(args);
      const hours = hoursOf(args);
      // "Act and report" only when this step itself was judged at that level, in the person's own chat.
      const level = ctx.acting ? 'act' : 'draft';
      try {
        const l = startLong({ userId: ctx.user.id, brief: goal, title: clip(args?.title, 120) || undefined, hours, mission: { terms, words, level, originThread: ctx.threadId ?? null, dataClass: jobDataClass(ctx) } });
        const lines = termsLines(terms);
        return {
          content: [
            `Mission started: “${l.title}”, for up to ${hours} hours, in parts of about ${Math.max(1, Math.round(longPartMinutes()))} minutes, at ${level === 'act' ? '“Act and report”: it goes on without asking, a second check looks at each step that sends, and what only the person can do is left for them' : 'Draft: the person approves each step that changes or sends something'}.`,
            `Terms:\n${lines.map((x) => `- ${x}`).join('\n')}`,
            'The person can follow and stop it on the Agent page, and its report comes back to this chat. Tell them so in one or two lines. Do not do the mission’s work here.',
          ].join('\n\n'),
          summary: `Mission started · up to ${hours} h`,
          data: { missionId: l.id, title: l.title, level, direct: !ctx.personApproved },
        };
      } catch (e) {
        if (e instanceof LongError) return { content: `The mission did not start: ${e.message}`, isError: true };
        throw e;
      }
    },
  });
}
