// Live view of one job: loads /api/jobs/:id once, then applies job:<id> events so steps,
// approvals and questions appear the moment the harness records them.
import { useCallback } from 'react';
import { api, useApi, useEvents, useOnReconnect } from '../lib/api.ts';
import type { Citation } from '../lib/types.ts';

export type JobStatus = 'queued' | 'running' | 'waiting' | 'done' | 'failed' | 'stopped';

export interface Step {
  id: string;
  seq: number;
  kind: 'plan' | 'tool' | 'model' | 'class' | 'approval' | 'question' | 'answer' | 'note' | 'error';
  verb: string | null;
  title: string;
  title_ar: string | null;
  detail: string | null;
  status: 'running' | 'done' | 'error' | 'waiting' | 'denied' | 'skipped';
  tool: string | null;
  args: any;
  result: any;
  citations: number[] | null;
  started_at: string;
  ended_at: string | null;
}

export interface Approval {
  id: string;
  job_id: string;
  step_id: string | null;
  tool: string;
  args: any;
  preview: string;
  /** The same sentence in Arabic, when the tool wrote one (issue 56). */
  preview_ar?: string | null;
  risk: string;
  reason: string;
  /** The tool's own reason in Arabic, set only when reason is the tool's own words (stage 16). */
  reason_ar?: string | null;
  /** taken: the person did the step themselves (stage 9A). */
  status: 'pending' | 'approved' | 'rejected' | 'expired' | 'taken';
  assignee: string;
  assigneeName?: string;
  decided_by: string | null;
  decidedByName?: string | null;
  decided_at: string | null;
  note: string | null;
  canDecide?: boolean;
  /** Set when the card is assigned to this person but their clearance does not cover the work: why its details are not shown. */
  below?: { en: string; ar: string } | null;
  /** The person may do this step themselves in Sullam's browser window (stage 9A). */
  canTakeOver?: boolean;
  /** The card may offer "Always allow" (a tool such as run_code, asked of the person whose work it is). */
  remember?: boolean;
  /** "Also allow any later <tool> in this job" may be offered: never for a send or anything that reaches outside (round 19). */
  similar?: boolean;
  /** The tool's own name, for what that box covers (#57). */
  toolTitle?: { en: string; ar: string } | null;
  /** The class of what the card asks about: the work's, or the record's a letter was written from when higher. */
  data_class?: string | null;
  /** A step only the person may do (paying): no Approve, only "I'll do it myself" or Decline (round 19). */
  personDoes?: string | null;
  /** "Always allow" can cover only the place this action touches: "in Documents/Reports", "on u.ae". */
  place?: { en: string; ar: string } | null;
  created_at: string;
  /** Asked by work nobody was watching: unanswered by then, it counts as "not done". */
  lapses_at?: string | null;
  /** The letter this call would send; a person may edit it before approving. */
  draft?: { to: string | null; subject?: string | null; subject_ar?: string | null; body: string; body_ar?: string | null; editable: ('subject' | 'subject_ar' | 'body' | 'body_ar')[] } | null;
  /** The fields the approver changed. */
  edited?: Partial<Record<'subject' | 'subject_ar' | 'body' | 'body_ar', string>> | null;
  /** Why now, what the work read before it, and what held it for the person (round 19). */
  why?: { now?: { en: string; ar: string } | null; items?: string[]; read?: string[]; found?: { en: string; ar: string } | null; offLimits?: string | null } | null;
  /** Whether the step can be put back once done. */
  undo?: 'yes' | 'partly' | 'no' | null;
}

export interface Question {
  id: string;
  job_id: string;
  question: string;
  why: string | null;
  options: { id: string; label: string; recommended?: boolean }[];
  /** 'assumed': Sullam went on with the suggested answer and said so; the person can still change it. */
  status: 'pending' | 'answered' | 'expired' | 'assumed';
  answer: string | null;
  canAnswer?: boolean;
  /** An assumed answer this person may still change. */
  canChange?: boolean;
  created_at: string;
}

export interface JobBrief {
  id: string;
  title: string;
  status: JobStatus;
  origin: string;
  desk_id: string | null;
  task_id: string | null;
  thread_id: string | null;
  user_id: string;
  user_name?: string;
  user_name_ar?: string;
  rung: string;
  data_class: string;
  alias: { id: string; name: string; model: string; kind: string; reason: string } | null;
  plan: {
    steps: { text: string; status: 'pending' | 'active' | 'done' }[];
    /** What has to be true when the work is finished, as the agent stated it. */
    doneWhen?: string[];
    /** The check made before the work was reported done. */
    check?: { met: boolean; points: { text: string; met: boolean; why?: string }[]; round: number; at: string };
  } | null;
  error: string | null;
  created_at: string;
  started_at: string | null;
  ended_at: string | null;
  tokens_in: number;
  tokens_out: number;
  tokens_cached?: number;
  usage?: { saver: boolean; sent: number; full: number; reused: number; turns: number; est: boolean; timing?: JobTiming } | null;
  prompt?: string;
  final_text?: string | null;
  live?: boolean;
  steps?: number;
}

export interface JobDetail {
  job: JobBrief & { parent_job_id?: string | null };
  steps: Step[];
  /** The helpers this work asked for (stage 3C); each line in the step log opens its steps. */
  helpers?: { id: string; title: string; status: JobStatus; data_class: string; call: string | null; error: string | null; started_at: string | null; ended_at: string | null }[];
  citations: (Citation & { n: number })[];
  approvals: Approval[];
  questions: Question[];
}

/** How long the person waited, in ms from asking (server/agent/store.ts JobTiming). */
export interface JobTiming {
  model?: number;
  first?: number;
  answer?: number;
  done?: number;
  tap?: number;
}

export const isActive = (s?: string | null) => s === 'queued' || s === 'running' || s === 'waiting';

/** Stops a running job at once. What it already did stays in the ledger. */
export const stopJob = (jobId: string) => api(`jobs/${jobId}/stop`, { method: 'POST' });

function upsert<T extends { id: string }>(list: T[], row: T, sort?: (a: T, b: T) => number) {
  const i = list.findIndex((x) => x.id === row.id);
  const next = i >= 0 ? list.map((x, k) => (k === i ? { ...x, ...row } : x)) : [...list, row];
  return sort ? next.sort(sort) : next;
}

export function useJob(jobId: string | null) {
  const state = useApi<JobDetail>(jobId ? `jobs/${jobId}` : null, [jobId]);
  const { setData, reload } = state;
  const refresh = useCallback(() => reload(true), [reload]);
  useOnReconnect(refresh);
  useEvents(
    jobId ? [`job:${jobId}`] : [],
    (ev) => {
      if (ev.type === 'job.step') setData((d) => (d ? { ...d, steps: upsert(d.steps, ev.data, (a, b) => a.seq - b.seq) } : d!));
      else if (ev.type === 'job.updated' || ev.type === 'job.done') {
        setData((d) => (d ? { ...d, job: { ...d.job, ...ev.data } } : d!));
        // Final text, citations and decided approvals arrive with the finished job.
        if (ev.type === 'job.done' || !isActive(ev.data?.status)) refresh();
      } else if (ev.type.startsWith('approval.') || ev.type.startsWith('question.') || ev.type === 'subscribed') refresh();
    },
    !!jobId,
  );
  return state;
}
