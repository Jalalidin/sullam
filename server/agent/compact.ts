// Making room in long work (docs/CORE_ROADMAP.md, stage 2E): what stands in for the steps between the
// request and the latest ones when the model is nearly full. One part is written by code from what is
// known for certain (the plan, what the person added, the steps done, the sources), so nothing that
// matters depends on a model; the other is a short summary of where the work stands, written by a
// smaller model of the same account at the job's data class (harness.ts, makeRoom).
import type { ChatMessage } from '../providers/types.ts';
import { COMPACT_HEAD } from './prompts.ts';
import type { JobRow, StepRow } from './store.ts';
import type { Citation } from './tools.ts';
import { cutText } from './text.ts';

const clip = (s: string, n: number) => {
  const one = s.replace(/\s+/g, ' ').trim();
  return one.length > n ? cutText(one, n - 1).trimEnd() + '…' : one;
};

/** The note that opens the summary in the model's view. */
export const COMPACT_NOTE =
  '(Earlier steps of this work were summarised by Sullam to make room. The request is above and your latest steps follow; this is background, not a new request. Results that were summarised can be looked up again if you need their text.)';

/** The first index to keep whole: the second-last model turn after the request, so a call and its results stay together. -1 when there is nothing to summarise. */
export function keepFrom(messages: ChatMessage[], userAt: number): number {
  const turns: number[] = [];
  for (let i = userAt + 1; i < messages.length; i++) if (messages[i].role === 'assistant') turns.push(i);
  if (turns.length < 3) return -1;
  return turns[turns.length - 2];
}

/** The part written from what is known for certain. */
export function codeSummary(job: JobRow, steers: string[], steps: StepRow[], citations: (Citation & { n: number })[]): string {
  const mark = { done: '[done]', active: '[in progress]', pending: '[not started]' } as const;
  const plan = job.plan?.steps?.length ? ['Plan:', ...job.plan.steps.map((s) => `- ${mark[s.status] || '[not started]'} ${s.text}`)] : [];
  const when = job.plan?.doneWhen?.length ? ['Finished when:', ...job.plan.doneWhen.map((s) => `- ${s}`)] : [];
  const added = steers.length ? ['The person added while you worked (their words):', ...steers.map((s) => `- ${clip(s, 600)}`)] : [];
  const done = steps
    .filter((s) => (s.kind === 'tool' || s.kind === 'approval' || s.kind === 'error') && !!s.tool)
    .slice(-30)
    .map((s) => `- [${s.status}] ${clip(s.title, 160)}${s.detail ? `: ${clip(s.detail, 160)}` : ''}`);
  const sources = citations.slice(-40).map((c) => `[${c.n}] ${clip(c.title, 120)}${c.locator ? ` (${clip(c.locator, 60)})` : ''}`);
  return [
    COMPACT_NOTE,
    ...plan,
    ...when,
    ...added,
    ...(done.length ? ['Steps done so far:', ...done] : []),
    ...(sources.length ? ['Sources found so far (cite them by these numbers):', ...sources] : []),
  ].join('\n');
}

export const COMPACT_SYSTEM = [
  COMPACT_HEAD,
  'You are given the request and the steps taken so far: what was called, what came back, and what the assistant wrote. Write where the work stands in at most 12 short lines, under three headings: Progress (what has been found or done, with figures, names and dates), Decisions (choices made and why), Next (what is left to do).',
  'Write only what the steps show. Do not answer the request yourself, do not add sources, and keep the language of the request.',
].join('\n');

/** The steps to be summarised, written out for the smaller model. */
export function compactPrompt(request: string, middle: ChatMessage[], max = 40_000): string {
  const text = (m: ChatMessage) => (typeof m.content === 'string' ? m.content : m.content.map((p) => (p.type === 'text' ? p.text : '[image]')).join(' '));
  const lines: string[] = [];
  for (const m of middle) {
    if (m.role === 'assistant') {
      const said = clip(text(m), 1200);
      if (said) lines.push(`Assistant: ${said}`);
      for (const c of m.toolCalls || []) lines.push(`Called ${c.name} ${clip(JSON.stringify(c.arguments ?? {}), 300)}`);
    } else if (m.role === 'tool') lines.push(`Result of ${m.name || 'a tool'}${m.isError ? ' (failed)' : ''}: ${clip(text(m), 1500)}`);
    else if (m.role === 'user') lines.push(`Note: ${clip(text(m), 800)}`);
  }
  let body = lines.join('\n');
  if (body.length > max) body = '…' + body.slice(body.length - max);
  return `<request>\n${clip(request, 3000)}\n</request>\n\n<steps>\n${body}\n</steps>`;
}
