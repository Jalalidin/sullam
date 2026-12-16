// Routine definitions. Pure types: imported by the server engine and by the web editor.

export interface Bi {
  en: string;
  ar?: string;
}

export type RoutineStatus = 'draft' | 'live' | 'paused';
export type TriggerType = 'event' | 'schedule' | 'webhook' | 'manual';
export type RecordEvent = 'created' | 'updated' | 'status_changed';

export interface Trigger {
  type: TriggerType;
  module?: string;
  entity?: string;
  on?: RecordEvent;
  to?: string; // status_changed: only when the new state is this one; updated + field: only when the field becomes this value
  field?: string; // updated: only when this field changes
  cron?: string; // five cron parts, in the office time zone
  /** Run the one missed slot when Sullam starts. Otherwise that slot is recorded and the owner is told. */
  catchUp?: boolean;
  each?: boolean; // schedule with module/entity: run once for every record that passes the check
}

export type Op = 'eq' | 'neq' | 'empty' | 'not_empty' | 'gt' | 'lt' | 'contains' | 'starts_with' | 'in' | 'not_in' | 'within_days' | 'older_than_days';
export const OPS: Op[] = ['eq', 'neq', 'empty', 'not_empty', 'gt', 'lt', 'contains', 'starts_with', 'in', 'not_in', 'within_days', 'older_than_days'];

export interface Condition {
  field: string;
  op: Op;
  value?: any;
}

export type StepType = 'check' | 'approval' | 'set_field' | 'add_note' | 'draft_message' | 'wait' | 'remind' | 'notify' | 'run_agent' | 'create_record' | 'create_series' | 'update_related' | 'call_system' | 'webhook';
export const STEP_TYPES: StepType[] = ['check', 'approval', 'set_field', 'add_note', 'draft_message', 'wait', 'remind', 'notify', 'run_agent', 'create_record', 'create_series', 'update_related', 'call_system', 'webhook'];
/** Steps that change something; Emergency stop halts a live run before any of these. */
export const SIDE_EFFECT_STEPS = new Set<StepType>(['approval', 'set_field', 'add_note', 'draft_message', 'remind', 'notify', 'run_agent', 'create_record', 'create_series', 'update_related', 'call_system', 'webhook']);

/** any: the first person to answer decides · all: everyone must approve · sequence: one after another. */
export type ApprovalMode = 'any' | 'all' | 'sequence';
export const APPROVAL_MODES: ApprovalMode[] = ['any', 'all', 'sequence'];

export interface Step {
  id: string;
  type: StepType;
  label?: Bi; // optional custom wording; otherwise generated
  when?: Condition[]; // any step: run it only when these hold, otherwise go on to the next step
  // check
  conditions?: Condition[];
  // set_field (target: a reference field, so the linked record is changed instead)
  field?: string;
  value?: any;
  target?: string;
  // add_note / notify / draft_message free text
  text?: Bi | string;
  // draft_message
  to?: string; // applicant | citizen | <field id> | <address>; notify/remind: u_x, role:x, group:x, assignee, owner
  template?: string;
  write_to?: string; // draft_message / run_agent: record field that receives the text
  // wait: a number, or '{{field}}' read from the record when the step runs
  days?: number | string;
  hours?: number | string;
  minutes?: number | string;
  working_days?: number | string; // counted on the pack's calendar (weekend and public holidays)
  // notify
  title?: Bi | string;
  content?: string; // name of a variable produced earlier (e.g. digest)
  // run_agent
  prompt?: string;
  always?: boolean; // run_agent: ask Sullam even when only the built-in model is connected (tasks people schedule from a conversation)
  may_change?: boolean; // run_agent: the work may change things, each change asked for as usual; otherwise it only reads and answers
  outside?: string[]; // run_agent: what the conversation that set this step up had read from outside; each run starts marked with it
  task?: string;
  output?: string; // run_agent / call_system / create_record: a name for the answer or new record, used later as {{name}} or {{name.path}}
  // create_record / create_series
  module?: string;
  entity?: string;
  data?: Record<string, any>;
  // create_series: one record per period, linked back to the record that started the run
  count?: number | string; // a number or '{{field}}'
  start?: string; // first due date: 'YYYY-MM-DD' or '{{field}}'
  every_months?: number;
  link?: string; // field on each new record that points to the trigger record
  // update_related: the records in module.entity whose `link` points to this record, filtered by
  // `conditions`, get the values in `data` (each change fires its own workflows)
  // call_system
  connector?: string;
  operation?: string;
  input?: Record<string, any>; // the operation's params: values, '{{field}}' or '=formula' (a journal's amount)
  // webhook
  url?: string;
  method?: string;
  // approval (a person signs off; a timeout escalates and never approves by itself)
  approvers?: string[]; // role:x, group:x, u_x, assignee, owner
  mode?: ApprovalMode;
  min?: number; // any: how many must approve ("any 2 of 3"); a decline still ends the run
  sla_hours?: number;
  escalate_to?: string;
  show?: string[]; // fields the approver sees on the sign-off card
  require_comment?: boolean; // approving needs a comment too (declining always does)
  maker_checker?: boolean; // four-eyes on a payment: left out when true, off when false, on for a money step when omitted (issue 436)
  maker_checker_reason?: string; // why it is off; a payment sign-off saved without one is refused
  on_reject?: { field: string; value: any } | null;
  // any step: what happens when it fails (without it the run stops and the workflow owner is told)
  on_fail?: OnFail;
}

/** A step's failure plan: set a field, tell people ({{error}} holds the reason), then stop or carry on. */
export interface OnFail {
  then: 'stop' | 'continue';
  notify?: string;
  text?: Bi;
  set?: { field: string; value: any };
}

/** A waiting approval step keeps this in its result's data. */
export interface ApprovalState {
  approvers: string[]; // user ids, in order for a sequence
  mode: ApprovalMode;
  min?: number; // any: approvals needed before it is settled (default 1)
  level: number; // sequence: who decides now
  votes: {
    by: string;
    decision: 'approve' | 'reject';
    comment?: string;
    at: string;
    on_behalf?: string[];
    /** The values the approver saw, of the fields the sign-off covers (approval.ts boundFields). */
    seen?: Record<string, any>;
    /** Set when one of those values changed afterwards: who changed which, and when. The sign-off no longer counts. */
    void?: { at: string; by: string; fields: string[] };
  }[];
  asked_at: string;
  due_at: string | null;
  escalated: { to: string[]; at: string } | null;
  makers?: string[]; // four-eyes: who already took part, so may not decide
}

export interface RoutineDef {
  id: string;
  name: Bi;
  description?: Bi | null;
  desk_id: string | null;
  owner: string;
  status: RoutineStatus;
  trigger: Trigger;
  check: Condition[];
  steps: Step[];
  faces: string[];
  version: number;
  source: 'pack' | 'user' | 'draft';
  published_by: string | null;
  published_at: string | null;
  created_at: string;
  updated_at: string;
}

export type RunStatus = 'running' | 'waiting' | 'done' | 'failed' | 'skipped' | 'stopped';
export type StepStatus = 'done' | 'skipped' | 'failed' | 'waiting' | 'stopped' | 'not_run' | 'would' | 'rejected';

export interface StepResult {
  index: number;
  type: StepType;
  status: StepStatus;
  summary: Bi;
  detail?: Bi | null;
  preview?: { subject?: string; to?: string; body?: string; body_ar?: string } | null;
  started_at: string;
  finished_at: string;
  ms: number;
  data?: any;
}

export interface CheckResult {
  passed: boolean;
  items: { field: string; ok: boolean; actual: Bi; text: Bi }[];
}
