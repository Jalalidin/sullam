// Proactive Sullam: checks that watch the work, notice what matters and speak up or act on their own,
// inside the guard. A check comes from the pack (watch/<desk>.yaml) and is stored so admins can tune it.
import type { Risk, Rung } from '../policy.ts';
import type { Initiative } from '../initiative.ts';

export interface Bi {
  en: string;
  ar: string;
}

/** notify: tell people. ask: propose one action and wait for a yes. do: act within its autonomy, then report. */
export type Mode = 'notify' | 'ask' | 'do';
export const MODES: Mode[] = ['notify', 'ask', 'do'];

export type Kind = 'deadline' | 'sla' | 'missing_field' | 'stale_review' | 'expiring' | 'volume' | 'new_items';
export const KINDS: Kind[] = ['deadline', 'sla', 'missing_field', 'stale_review', 'expiring', 'volume', 'new_items'];

export type ActionType = 'draft_message' | 'run_task' | 'open_review' | 'close_record';
/** What each action risks, in Trust Ladder terms. Sending a drafted message is a separate, external step. */
export const ACTION_RISK: Record<ActionType, Risk> = { draft_message: 'draft', run_task: 'draft', open_review: 'read', close_record: 'write' };
export const ACTION_TYPES = Object.keys(ACTION_RISK) as ActionType[];

export type Severity = 'low' | 'normal' | 'high';

export interface ActionDef {
  type: ActionType;
  label: Bi;
  template?: string; // library/templates/<id>.<lang>.md
  text?: Bi; // message text when there is no template
  subject?: Bi;
  vars?: { en?: Record<string, string>; ar?: Record<string, string> };
  task?: string; // desk task for run_task
  refs?: { match: Record<string, any> }; // which of the found records the task should take
  status?: string; // close_record
}

export interface SeedFeedback {
  by: string;
  answer: 'not_now' | 'never' | 'useful';
  at: string;
  until?: string;
  metric?: number;
  subject?: string;
}

export interface CheckDef {
  id: string;
  desk: string;
  name: Bi;
  kind: Kind;
  entity?: string; // module.entity
  params: Record<string, any>;
  every: string; // 15m | 1h | 1d
  mode: Mode;
  autonomy: Rung;
  severity: Severity;
  audience: string[]; // assignee | owner | members | reviewer | u_x | role:x | group:x
  say?: Bi; // headline template; {{var}} and {{n|one|many}} (see docs/PACK_FORMAT.md, "Wording")
  why?: Bi; // the sentence under the headline
  say_after?: Bi; // headline once the date has passed (deadline, expiring)
  why_after?: Bi;
  offer?: Bi; // sla: the sentence offering the action for some of the records
  feedback?: SeedFeedback[]; // earlier answers people gave, seeded with the pack (history for tuning)
  cite?: Bi & { doc?: string };
  except?: { field: string; matches: string; reason: Bi }[];
  action?: ActionDef;
  after?: ActionDef; // once a deadline has passed
  tune?: { param: string; step: number; max: number };
}

export interface CheckRow {
  id: string;
  desk_id: string;
  def: CheckDef;
  enabled: number;
  updated_at: string;
  updated_by: string | null;
  last_run_at: string | null;
  last: LastRun | null;
}

export interface LastRun {
  at: string;
  looked: number;
  found: number;
  quiet: Quiet[];
  /** Every row kept quiet. `quiet` holds the reasons a screen keeps, which can be fewer. */
  quietCount?: number;
  error?: string;
  /** The run stopped at its limit: it read this many records of the list's whole number. */
  cut?: { read: number; of: number };
}

export interface Evidence {
  label: Bi;
  href?: string;
  recordId?: string;
  highlight?: boolean;
}

/** Something a check decided not to raise, and why. Shown in the heartbeat and in a dry run. */
export interface Quiet {
  subject: string;
  recordId?: string;
  reason: Bi;
}

/** What a check produced on one run, before the engine stores it as a finding. */
export interface Candidate {
  fingerprint: string;
  subject: string; // record id, review id, or "*" for a group
  title: Bi;
  why: Bi;
  evidence: Evidence[];
  severity: Severity;
  audience: string[]; // user ids
  action?: (ActionDef & { refList?: string[]; href?: string }) | null;
  recordId?: string | null;
  metric?: number | null;
  confidence: number; // 1 = a rule; lower = a pattern
  data?: any;
}

export interface CheckResult {
  found: Candidate[];
  quiet: Quiet[];
  /** Every row kept quiet. `quiet` holds the reasons a screen keeps. */
  quietCount?: number;
  looked: number;
  cut?: { read: number; of: number };
}

export type Stage = 'noticed' | 'proposed' | 'drafted' | 'queued' | 'started' | 'closed' | 'done';
export type FindingStatus = 'open' | 'done' | 'dismissed' | 'expired';

export interface GuardResult {
  decision: 'allow' | 'approve' | 'deny';
  reason: Bi;
  step: 'act' | 'send';
  risk: Risk;
  by?: 'stop' | 'off' | 'cap' | 'initiative' | 'ladder' | 'mode' | 'grant';
  next?: GuardResult; // what happens at the following step, e.g. sending a drafted message
}

export interface ActionTaken {
  at: string;
  by: string; // proactive:<check> or a user id
  what: Bi;
  outboxId?: string;
  jobId?: string;
  threadId?: string;
}

export interface FindingRow {
  id: string;
  check_id: string;
  desk_id: string;
  fingerprint: string;
  subject: string;
  kind: Kind;
  severity: Severity;
  mode: Mode;
  status: FindingStatus;
  stage: Stage;
  title: Bi;
  why: Bi;
  evidence: Evidence[];
  cite: (Bi & { doc?: string }) | null;
  action: Candidate['action'];
  guard: GuardResult | null;
  confidence: number;
  audience: string[];
  record_id: string | null;
  metric: number | null;
  data: any;
  actions: ActionTaken[];
  created_at: string;
  updated_at: string;
  seen_at: string | null;
  resolved_at: string | null;
  resolved_by: string | null;
}

/** Admins tune the budget and briefing time. Quiet hours are each person's own (Settings → Reaching you,
 *  server/resident/reach.ts). Mode and cap come from the installation (initiative.ts, config). */
export interface Settings {
  enabled: boolean; // mode !== 'off'
  mode: Initiative;
  cap: 'suggest' | 'draft'; // the most Sullam may do on its own, whatever a check says
  capNote: Bi;
  budget: number; // pushes per person per day
  briefing: string; // weekday morning digest time
}
export type TunableSettings = Pick<Settings, 'budget' | 'briefing'>;

export const DEFAULT_SETTINGS: TunableSettings = {
  budget: 3,
  briefing: '07:30',
};
