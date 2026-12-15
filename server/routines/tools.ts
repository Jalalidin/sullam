// schedule_task: Sullam sets up its own background run when a person asks for one in a conversation
// ("every morning at 7, check the bounced cheques and tell me"). It becomes an ordinary scheduled
// workflow the person owns (ask Sullam, then notify them), so it shows under Workflows, can be paused
// or edited there, runs with that person's access and never does more than suggest: anything that
// would change a system still waits for their approval.
import { registerTool } from '../agent/tools.ts';
import { outsideSources } from '../agent/outside.ts';
import { workingWeek } from '../calendar.ts';
import { record as ledger } from '../ledger.ts';
import { publish } from '../events.ts';
import { normalizeSteps, normalizeTrigger } from './define.ts';
import { describeCron } from './describe.ts';
import { nextRunAt, refreshSchedules } from './engine.ts';
import { getRoutine, insertRoutine, listRoutineRows } from './store.ts';
import { TIME_ZONE } from '../resident/when.ts';

const DAYS: Record<string, number> = { sunday: 0, monday: 1, tuesday: 2, wednesday: 3, thursday: 4, friday: 5, saturday: 6 };

/** "every weekday at 8:30", "daily 07:00", "every Monday at 9am", "every hour" or five cron parts → cron in the office time zone. */
export function cronFrom(input: string): string | null {
  const s = String(input || '').trim().toLowerCase();
  if (/^[\d*\/,\-]+(\s+[\d*\/,\-]+){4}$/.test(s)) return s;
  if (/\b(every|each)\s+hour|hourly\b/.test(s)) return '0 * * * *';
  const half = /\bevery\s+(\d{1,2})\s*(min|minutes)\b/.exec(s);
  if (half) return `*/${Math.max(5, Math.min(59, Number(half[1])))} * * * *`;
  let hour = /\bmorning\b/.test(s) ? 7 : /\bnoon\b|\bmidday\b/.test(s) ? 12 : /\bafternoon\b/.test(s) ? 15 : /\bevening\b/.test(s) ? 18 : /\bnight\b/.test(s) ? 21 : 7;
  let minute = 0;
  const at = /\b(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\b(?!\s*(?:day|days|min|minutes|hours?))/.exec(s.replace(/\bevery\s+\d+\b/, ''));
  if (at && (at[2] || at[3] || /\bat\s+\d/.test(s))) {
    hour = Number(at[1]) % 24;
    minute = Number(at[2] || 0) % 60;
    if (at[3] === 'pm' && hour < 12) hour += 12;
    if (at[3] === 'am' && hour === 12) hour = 0;
  }
  const day = Object.keys(DAYS).find((d) => s.includes(d) || new RegExp(`\\b${d.slice(0, 3)}\\b`).test(s));
  const dow = day ? String(DAYS[day]) : /\bweekday|working day|work day\b/.test(s) ? workingWeek().cron : /\bweekly|every week\b/.test(s) ? String(workingWeek().first) : '*';
  const dom = /\bmonthly|every month\b/.test(s) ? '1' : '*';
  if (!/\b(every|each|daily|weekly|monthly|morning|evening|night|noon|afternoon|weekday)\b/.test(s) && !day) return null;
  return `${minute} ${hour} ${dom} * ${dom === '1' ? '*' : dow}`;
}

const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40) || 'task';

/** "Thu 12 Nov, 07:30" in the installation's time zone. */
const whenText = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString('en-GB', { timeZone: TIME_ZONE, weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
};

export function registerRoutineTools() {
  registerTool({
    name: 'schedule_task',
    title: { en: 'Schedule a background task', ar: 'جدولة مهمة في الخلفية' },
    description:
      'Set up a task Sullam runs by itself on a schedule and reports back on (for example every morning at 7). Use it when the person asks for something to happen regularly or later. Give a short title, when it runs, and the instructions to follow on each run, written so they make sense on their own.',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'A short name for the task, e.g. “Morning cheque brief”.' },
        schedule: { type: 'string', description: 'When it runs: plain words (“every weekday at 7:30”, “every Monday at 9”, “every hour”) or five cron parts, in the office time zone.' },
        instructions: { type: 'string', description: 'What Sullam should do on each run, as one self-contained request.' },
      },
      required: ['title', 'schedule', 'instructions'],
    },
    risk: 'write',
    source: 'core',
    // A task that runs by itself is set up only with an OK. After outside text in the conversation that OK is
    // the person's, or at "Act and report" the second check's, and the card says what was read.
    asks: (_a, ctx) => {
      const from = outsideSources(ctx.threadId, ctx.jobId).slice(0, 3).join(', ');
      if (from)
        return ctx.acting
          ? { en: `This conversation read outside text (${from}), so the second check looks at whether this task is set up.`, ar: `قرأت هذه المحادثة نصًا من الخارج (${from})، لذا ينظر الفحص الثاني في إعداد هذه المهمة.` }
          : { en: `This conversation read outside text (${from}), so you decide whether this task is set up.`, ar: `قرأت هذه المحادثة نصًا من الخارج (${from})، لذا تقرر أنت إعداد هذه المهمة.` };
      if (ctx.acting) return null;
      return { en: 'A task that runs by itself on a schedule is set up only with your OK.', ar: 'لا تُعَدّ مهمة تعمل وحدها في موعد محدد إلا بموافقتك.' };
    },
    check: (_a, ctx) => !!ctx.acting,
    preview: (a) => `Set up “${String(a?.title || 'a task')}” to run ${describeCron(cronFrom(String(a?.schedule || '')) || '', 'en', workingWeek().weekend).replace(/^./, (c) => c.toLowerCase())}: ${String(a?.instructions || '').slice(0, 200)}`,
    handler: async (args, ctx) => {
      const title = String(args?.title || '').trim().slice(0, 80) || 'Scheduled task';
      const instructions = String(args?.instructions || '').trim();
      const cron = cronFrom(String(args?.schedule || ''));
      if (!instructions) return { content: 'The task needs instructions: what should happen on each run?', isError: true };
      if (!cron) return { content: `“${args?.schedule}” is not a schedule I can read. Say it like “every weekday at 7:30” or “every Monday at 9”.`, isError: true };
      const mine = listRoutineRows().filter((r) => r.owner === ctx.user.id && r.trigger.type === 'schedule' && r.source === 'user');
      if (mine.length >= 25) return { content: 'You already have 25 scheduled tasks. Pause or delete one under Workflows first.', isError: true };
      let id = `task-${slug(title)}`;
      for (let n = 2; getRoutine(id); n++) id = `task-${slug(title)}-${n}`;
      // Each run starts marked with what this conversation had read from outside, so its notes, addresses and
      // steps are held as they would be here.
      const outside = outsideSources(ctx.threadId, ctx.jobId);
      const d = insertRoutine({
        id,
        name: { en: title },
        description: { en: `Scheduled from a conversation. Each run asks Sullam: “${instructions.slice(0, 300)}”` },
        desk_id: ctx.deskId || null,
        owner: ctx.user.id,
        status: 'live',
        trigger: normalizeTrigger({ type: 'schedule', cron }),
        check: [],
        steps: normalizeSteps([
          { id: 'ask', type: 'run_agent', prompt: instructions, output: 'result', always: true, may_change: true, ...(outside.length ? { outside } : {}) },
          { id: 'tell', type: 'notify', to: 'owner', title: { en: title }, content: 'result' },
        ]),
        faces: ['chat'],
        source: 'user',
        published_by: ctx.user.id,
        published_at: new Date().toISOString(),
        created_by: ctx.user.id,
      });
      refreshSchedules();
      publish('global', 'routines.changed', { id: d.id });
      const when = describeCron(cron, 'en', workingWeek().weekend);
      const next = nextRunAt(d.id);
      ledger({ actor: ctx.user.id, actorType: 'agent', action: 'routine.scheduled', subject: d.id, deskId: d.desk_id, jobId: ctx.jobId ?? null, summary: `Sullam set up the background task “${title}” for ${ctx.user.name}: ${when.replace(/^./, (c) => c.toLowerCase())}.`, data: { cron, next } });
      return {
        content: `Scheduled “${title}”: ${when.replace(/^./, (c) => c.toLowerCase())}${next ? ` (next run ${whenText(next)})` : ''}. Each run uses ${ctx.user.name}'s access, changes nothing without approval, and sends the result as a notification. It is listed under Workflows as “${title}” (id ${d.id}), where it can be run now, paused or changed.`,
        summary: `Scheduled “${title}” · ${when}`,
        data: { routineId: d.id, cron, next, href: `#/routines/${d.id}` },
      };
    },
  });
}
