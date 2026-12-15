// Helpers (docs/CORE_ROADMAP.md, stage 3C): for work that splits into independent parts, the job asks up
// to six helpers that work at the same time. Each helper is a job of its own (origin 'helper', no
// conversation, the Watch rung) with the asking job's reading tools, a few turns and five minutes; it never
// asks anyone anything (harness.ts, startHelper). Their findings come back as one tool result, with their
// sources renumbered as the asking job's own, and the asking job takes on the highest data class any
// helper read. After a restart the call is made again and the helpers that had finished are reused.
import { registerTool, type ToolContext, type ToolResult } from './tools.ts';
import { HELPER_CHARS, HELPER_MINUTES, haltJob, helperTools, helpersAtOnce, sideStep, startHelper, toolProgress } from './harness.ts';
import { asksFirst } from './always.ts';
import * as S from './store.ts';
import { config, type DataClass } from '../config.ts';
import { record as ledger } from '../ledger.ts';
import { cutText } from './text.ts';

/** At most this many helpers in one call, and in one piece of work. */
export const MAX_HELPERS = 6;
export const HELPERS_PER_JOB = 12;

interface Task {
  task: string;
  title: string;
}

const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim();
const cut = (s: string, n: number) => (s.length > n ? cutText(s, n - 1).trimEnd() + '…' : s);

function tasksOf(args: any): Task[] {
  const raw: any[] = Array.isArray(args?.tasks) ? args.tasks : [];
  return raw
    .map((t) => (typeof t === 'string' ? { task: t, title: '' } : { task: String(t?.task ?? ''), title: String(t?.title ?? '') }))
    .map((t) => ({ task: cutText(t.task.trim(), 4000), title: cut(oneLine(t.title) || oneLine(t.task), 90) }))
    .filter((t) => t.task);
}

const MARKS = /\[(\d+(?:\s*[,،]\s*\d+)*)\]/g;

/** The source numbers a text cites, as [1], [2][3] or [1, 4]. */
export function citedIn(text: string): Set<number> {
  const out = new Set<number>();
  for (const m of text.matchAll(MARKS)) for (const x of m[1].split(/\s*[,،]\s*/)) out.add(Number(x));
  return out;
}

/** A helper's [n] become the asking job's numbers; a number the helper never got from a tool is dropped. */
export function renumber(text: string, map: Map<number, number>): string {
  return text
    .replace(MARKS, (_m, list: string) => {
      const ns = list
        .split(/\s*[,،]\s*/)
        .map((x) => map.get(Number(x)))
        .filter((n): n is number => n != null);
      return [...new Set(ns)].map((n) => `[${n}]`).join('');
    })
    .replace(/[ \t]+([.,;:،؛])/g, '$1');
}

const STATE = {
  starting: { en: 'Starting', ar: 'يبدأ' },
  waiting: { en: 'Waiting its turn', ar: 'ينتظر دوره' },
  working: { en: 'Working', ar: 'يعمل' },
  before: { en: 'Finished before the restart', ar: 'انتهى قبل إعادة التشغيل' },
} as const;

const STATUS = {
  done: { en: 'Finished', ar: 'انتهى' },
  failed: { en: 'Could not finish', ar: 'تعذّر إنهاؤه' },
  stopped: { en: 'Stopped', ar: 'أُوقف' },
} as const;

async function askHelpers(args: any, ctx: ToolContext): Promise<ToolResult> {
  const asked = tasksOf(args);
  if (!asked.length) return { content: 'Give at least one task, each with everything the helper needs to know.', isError: true };
  const parentId = ctx.jobId;
  if (!parentId) return { content: 'Helpers can only be asked for by work in progress.', isError: true };
  // The call's own step: after a restart the same call finds the helpers it already asked.
  const stepId = (ctx as any).stepId as string | undefined;
  const call = stepId ? S.getStep(stepId)?.call_id ?? null : null;
  const earlier = call ? S.listHelpers(parentId, call) : [];
  // Helpers of this call that finished before a restart are reused, each for the same task once.
  const reuse = earlier.filter((h) => h.status === 'done');
  const reused = new Set<string>();
  const left = Math.max(0, HELPERS_PER_JOB - (S.listHelpers(parentId).length - earlier.length));
  if (!left) return { content: `This work has already asked for ${HELPERS_PER_JOB} helpers, the most one piece of work may. Carry on with your own tools.`, isError: true };
  const tools = helperTools(ctx);
  if (!tools.length) return { content: 'There are no reading tools a helper could use here. Do the work yourself.', isError: true };
  const list = asked.slice(0, Math.min(MAX_HELPERS, left));
  const dropped = asked.length - list.length;
  const N = list.length;
  const atOnce = Math.min(N, helpersAtOnce(ctx));

  const lines = list.map((t, i) => sideStep(ctx, { verb: 'helper', title: `Helper ${i + 1}: ${t.title}`, titleAr: `مساعد ${i + 1}: ${t.title}` }));
  const state = (i: number, s: { en: string; ar: string }, job?: string) => lines[i]?.set({ detail: s.en, result: { summary: s, data: job ? { helperJob: job } : null } });
  list.forEach((_t, i) => state(i, i < atOnce ? STATE.starting : STATE.waiting));
  const rows: (S.JobRow | null)[] = new Array(N).fill(null);
  const running = new Set<string>();
  let stopped = false;
  const stop = () => {
    stopped = true;
    for (const id of running) haltJob(id, 'the main work');
  };
  ctx.signal?.addEventListener('abort', stop, { once: true });
  let next = 0;
  let finished = 0;
  const progress = () => toolProgress(ctx, `${finished} of ${N} helper${N === 1 ? '' : 's'} finished`, `انتهى ${finished} من ${N}`);
  progress();

  const worker = async () => {
    while (next < N && !stopped) {
      const i = next++;
      const t = list[i];
      const line = lines[i];
      const before = reuse.find((h) => h.prompt === t.task && !reused.has(h.id));
      let row: S.JobRow;
      if (before) {
        reused.add(before.id);
        row = before;
        state(i, STATE.before, row.id);
      } else {
        const run = startHelper(ctx, { task: t.task, title: t.title, n: i + 1, of: N, call, tools });
        running.add(run.jobId);
        state(i, STATE.working, run.jobId);
        // Its own clock stops it at HELPER_MINUTES; this is the backstop if a model never answers.
        const timer = setTimeout(() => haltJob(run.jobId, 'its time limit'), (HELPER_MINUTES + 1) * 60_000);
        try {
          row = await run.done;
        } finally {
          clearTimeout(timer);
          running.delete(run.jobId);
        }
      }
      rows[i] = row;
      finished++;
      const sources = S.listCitations(row.id).length;
      const how = STATUS[row.status as keyof typeof STATUS] || STATUS.stopped;
      const src = { en: sources ? ` · ${sources} source${sources === 1 ? '' : 's'}` : '', ar: sources ? ` · ${sources} ${sources === 1 ? 'مصدر' : 'مصادر'}` : '' };
      const why = row.status === 'failed' && row.error ? `: ${cut(oneLine(row.error), 160)}` : '';
      line?.set({
        status: row.status === 'done' ? 'done' : row.status === 'failed' ? 'error' : 'skipped',
        detail: `${how.en}${src.en}${why}`,
        result: { summary: { en: `${how.en}${src.en}${why}`, ar: `${how.ar}${src.ar}${why}` }, data: { helperJob: row.id } },
      });
      progress();
    }
  };
  try {
    await Promise.all(Array.from({ length: atOnce }, worker));
  } finally {
    ctx.signal?.removeEventListener('abort', stop);
  }
  if (ctx.signal?.aborted) return { content: 'Stopped before the helpers finished.', isError: true };

  // Their findings, each in its share of the room, with sources renumbered as this job's own.
  const share = Math.floor(HELPER_CHARS / N);
  const parts: string[] = [];
  let sources = 0;
  for (let i = 0; i < N; i++) {
    const row = rows[i];
    const t = list[i];
    if (!row) {
      parts.push(`Helper ${i + 1} of ${N}: ${t.title} (not started)`);
      continue;
    }
    ctx.touchClass(row.data_class as DataClass);
    // Only the sources its findings cite come up with them: a helper counts every search hit and page part
    // it saw, and those stay in its own steps.
    const text = (row.final_text || '').trim();
    const used = citedIn(text);
    const map = new Map<number, number>();
    for (const { n, ...c } of S.listCitations(row.id)) if (used.has(n)) map.set(n, ctx.cite(c));
    sources += map.size;
    const head = `Helper ${i + 1} of ${N}: ${t.title}${row.status === 'done' ? '' : row.status === 'failed' ? ` (could not finish${row.error ? `: ${cut(oneLine(row.error), 200)}` : ''})` : ' (stopped before it finished)'}`;
    const body = renumber(text, map) || '(no findings)';
    parts.push(`${head}\n${cut(body, Math.max(200, share - head.length - 1))}`);
  }
  const done = rows.filter((r) => r?.status === 'done').length;
  const user = ctx.user;
  const parent = S.getJob(parentId);
  ledger({
    actor: user.id,
    actorType: 'agent',
    action: 'job.helpers',
    subject: parentId,
    deskId: parent?.desk_id ?? null,
    jobId: parentId,
    summary: `Sullam for ${user.name}: asked ${N} helper${N === 1 ? '' : 's'}, ${done} finished`,
    data: { helpers: rows.map((r, i) => ({ id: r?.id ?? null, title: list[i].title, status: r?.status ?? 'not started', dataClass: r?.data_class ?? null })), ...(dropped ? { notGiven: dropped } : {}) },
  });
  const extra = dropped ? `\n(${dropped} more task${dropped === 1 ? ' was' : 's were'} not given to a helper: at most ${MAX_HELPERS} at a time and ${HELPERS_PER_JOB} in one piece of work. Do ${dropped === 1 ? 'it' : 'them'} yourself if needed.)` : '';
  return {
    content: `Findings from ${N} helper${N === 1 ? '' : 's'}. Their sources are numbered as this job's own: cite them as [n]. The helpers did not see this conversation or each other's work, so check the findings against each other before you answer.${extra}\n\n${parts.join('\n\n')}`,
    summary: `${done} of ${N} helper${N === 1 ? '' : 's'} finished${sources ? ` · ${sources} source${sources === 1 ? '' : 's'}` : ''}`,
    data: {
      summary: { en: `${done} of ${N} helper${N === 1 ? '' : 's'} finished${sources ? ` · ${sources} source${sources === 1 ? '' : 's'}` : ''}`, ar: `انتهى ${done} من ${N}${sources ? ` · ${sources} ${sources === 1 ? 'مصدر' : 'مصادر'}` : ''}` },
      helpers: rows.map((r, i) => ({ jobId: r?.id ?? null, title: list[i].title, status: r?.status ?? 'not started' })),
    },
  };
}

export function registerHelperTool() {
  registerTool({
    name: 'ask_helpers',
    title: { en: 'Ask helpers', ar: 'الاستعانة بمساعدين' },
    description:
      'Ask helpers to work on independent parts of the request at the same time (1 to 6 tasks). Each helper only reads, with your reading tools, for a few steps, and returns its findings with sources. Use it when the work splits into parts that each need several look-ups, such as comparing several options or researching several questions; do quick look-ups yourself. Each task must stand alone: a helper does not see this conversation.',
    parameters: {
      type: 'object',
      properties: {
        tasks: {
          type: 'array',
          minItems: 1,
          maxItems: MAX_HELPERS,
          items: {
            type: 'object',
            properties: {
              title: { type: 'string', description: 'A few words for the step log, e.g. "Prices at supplier A".' },
              task: { type: 'string', description: 'Everything the helper needs: what to find, where to look, and what to bring back.' },
            },
            required: ['task'],
          },
        },
      },
      required: ['tasks'],
    },
    risk: 'read',
    outside: false, // a helper's own reading is marked on this work too (markOutside)
    source: 'core',
    available: () => config.agentLoop.helpers > 0,
    promptNote: () =>
      '- When the request splits into independent parts that each need several look-ups (several products, companies or places to research), call ask_helpers once with one task per part, then compare their findings and answer, citing [n].',
    preview: (a) => {
      const ts = tasksOf(a);
      return ts.length ? `Ask ${ts.length} helper${ts.length === 1 ? '' : 's'}: ${cut(ts.map((t) => t.title).join('; '), 200)}` : 'Ask helpers';
    },
    // A person who chose "Ask every time" for the web is asked once here; that approval covers every helper.
    asks: (_a, ctx) => (asksFirst(ctx.user.id, 'web_search') && helperTools(ctx).some((n) => n === 'web_search' || n === 'read_page') ? 'You asked Sullam to ask before it uses the web, and the helpers may search it. One approval covers all of them.' : null),
    handler: askHelpers,
  });
}
