// The register of AI uses (issue 279): one row for each desk task, workflow, outside agent and kind of standing
// goal, built on every read from what Sullam already keeps (desks, workflows, outside agents, goals, jobs and the
// ledger), so it is always in step and nothing is copied. The register itself holds only what an administrator
// adds: a purpose, an accountable owner, a risk tier, review dates and a status (in review, approved, retired).
// Every change to those is a register.changed line in the ledger naming who and why. Nothing here blocks a use:
// a retired use keeps working until someone turns it off where it lives.
// /api/admin/register: administrators and auditors read and export it; only administrators change it.
// The export holds no message text: no prompt, answer, goal brief or conversation, only names and the facts below.
import { Hono, type Context } from 'hono';
import { all, get, run, now, registerMigration, tx, P, J } from '../db.ts';
import { freshBody, listPeople, requirePerm, type AppEnv } from '../auth.ts';
import { can, RUNG_LABEL, type Rung } from '../policy.ts';
import { classRank, DATA_CLASSES, type DataClass } from '../config.ts';
import { record } from '../ledger.ts';
import { publish } from '../events.ts';
import { getTool } from '../agent/tools.ts';
import { getInitiative } from '../initiative.ts';
import { listDesks, listTasks } from '../desks/store.ts';
import { listRoutineRows } from '../routines/store.ts';
import { listAgents } from '../agents/store.ts';

registerMigration(
  '250_ai_register',
  `
CREATE TABLE ai_register (
  key TEXT PRIMARY KEY, name_json TEXT, purpose TEXT NOT NULL DEFAULT '', purpose_ar TEXT NOT NULL DEFAULT '',
  owner TEXT, tier TEXT, status TEXT NOT NULL DEFAULT 'review', reviewed_on TEXT, review_due TEXT,
  updated_by TEXT, updated_at TEXT
);
`,
);

type Bi = { en: string; ar: string };
export type UseKind = 'task' | 'routine' | 'agent' | 'goals';
/** person: Watch or Suggest, a person does the work · approve: Draft, a person approves each step · after: Act and report. */
export type Oversight = 'person' | 'approve' | 'after';
export type Tier = 'low' | 'medium' | 'high';
export type RegStatus = 'review' | 'approved' | 'retired';
export type Flag = 'no_purpose' | 'no_owner' | 'review_overdue' | 'tier_below';
export const TIERS: Tier[] = ['low', 'medium', 'high'];
export const STATUSES: RegStatus[] = ['review', 'approved', 'retired'];

interface Person {
  id: string;
  name: string;
  name_ar: string | null;
}

/** What an administrator added for one use. */
interface Entry {
  key: string;
  name: Bi | null;
  purpose: string;
  purpose_ar: string;
  owner: string | null;
  tier: Tier | null;
  status: RegStatus;
  reviewed_on: string | null;
  review_due: string | null;
  updated_by: string | null;
  updated_at: string | null;
}

export interface Use {
  key: string;
  kind: UseKind;
  name: Bi;
  where: Bi | null;
  state: Bi | null;
  /** The desk task, workflow or agent is no longer in Sullam; the register keeps what was added for it. */
  gone: boolean;
  owner: Person | null;
  /** Who owns it where it lives (the desk's owner, the workflow's owner, who added the agent). */
  derivedOwner: Person | null;
  oversight: Oversight;
  rung: Rung | null;
  /** Tools, systems and agents it may use, in plain words. */
  mayUse: Bi[];
  /** Tools its work has called. */
  tools: string[];
  /** Models its work has used. */
  models: string[];
  /** The same models by alias id, and the outside agents its work handed a task to, for the records of processing (server/admin/processing.ts). */
  aliasIds: string[];
  agentIds: string[];
  highestClass: DataClass | null;
  jobs: number;
  firstUsed: string | null;
  lastUsed: string | null;
  suggested: { tier: Tier; reasons: Bi[] };
  purpose: string;
  purpose_ar: string;
  tier: Tier | null;
  status: RegStatus;
  reviewedOn: string | null;
  reviewDue: string | null;
  updatedBy: Person | null;
  updatedAt: string | null;
  flags: Flag[];
}

// ---- plain words (the screen keeps its own copy in web/pages/admin/Register.tsx) -------------------------------
export const OVERSIGHT_TEXT: Record<Oversight, Bi> = {
  person: { en: 'A person does the work', ar: 'يؤدي شخص العمل' },
  approve: { en: 'A person approves each step', ar: 'يوافق شخص على كل خطوة' },
  after: { en: 'Sullam acts, a person reviews afterwards', ar: 'يتصرف سُلّم ويراجع شخص بعد ذلك' },
};
export const TIER_TEXT: Record<Tier, Bi> = { low: { en: 'Low', ar: 'منخفض' }, medium: { en: 'Medium', ar: 'متوسط' }, high: { en: 'High', ar: 'مرتفع' } };
export const STATUS_TEXT: Record<RegStatus, Bi> = { review: { en: 'In review', ar: 'قيد المراجعة' }, approved: { en: 'Approved', ar: 'معتمد' }, retired: { en: 'Retired', ar: 'خارج الخدمة' } };
export const FLAG_TEXT: Record<Flag, Bi> = {
  no_purpose: { en: 'No purpose recorded', ar: 'لم يُسجَّل غرض' },
  no_owner: { en: 'No owner', ar: 'بلا مالك' },
  review_overdue: { en: 'Review overdue', ar: 'المراجعة متأخرة' },
  tier_below: { en: 'Risk tier below the suggestion', ar: 'مستوى الخطورة أدنى من المقترح' },
};
export const CLASS_TEXT: Record<DataClass, Bi> = { public: { en: 'Public', ar: 'عام' }, internal: { en: 'Internal', ar: 'داخلي' }, confidential: { en: 'Confidential', ar: 'سري' }, secret: { en: 'Secret', ar: 'سري للغاية' } };
export const KIND_TEXT: Record<UseKind, Bi> = { task: { en: 'Desk task', ar: 'مهمة مكتب' }, routine: { en: 'Workflow', ar: 'مسار عمل' }, agent: { en: 'Outside agent', ar: 'وكيل خارجي' }, goals: { en: 'Standing goals', ar: 'أهداف دائمة' } };
const AGENT_KIND: Record<string, Bi> = {
  acp: { en: 'Local agent', ar: 'وكيل محلي' },
  a2a: { en: 'A2A agent', ar: 'وكيل A2A' },
  http: { en: 'Workflow webhook', ar: 'خطاف مسار عمل' },
  'openai-agent': { en: 'Agent gateway', ar: 'بوابة وكيل' },
};
type GoalKind = 'schedule' | 'folder' | 'tool';
const GOAL_KINDS: GoalKind[] = ['schedule', 'folder', 'tool'];
const GOAL_TEXT: Record<GoalKind, Bi> = {
  schedule: { en: 'Goals that run on a schedule', ar: 'أهداف تعمل وفق جدول' },
  folder: { en: 'Goals that watch a shared folder', ar: 'أهداف تراقب مجلدًا مشتركًا' },
  tool: { en: 'Goals that watch mail, a calendar or another connection', ar: 'أهداف تراقب البريد أو التقويم أو اتصالًا آخر' },
};
const GOAL_SQL: Record<GoalKind, string> = {
  schedule: "(g.watch_json IS NULL OR json_extract(g.watch_json, '$.kind') NOT IN ('folder', 'tool'))",
  folder: "json_extract(g.watch_json, '$.kind') = 'folder'",
  tool: "json_extract(g.watch_json, '$.kind') = 'tool'",
};
const REASON = {
  alone: { en: 'Acts without a person approving first', ar: 'يتصرف دون أن يوافق شخص أولًا' },
  outside: { en: 'Sends information outside the organisation', ar: 'يرسل معلومات إلى خارج الجهة' },
  seen: (c: DataClass) => ({ en: `Has handled ${CLASS_TEXT[c].en} information`, ar: `تعامل مع معلومات من فئة «${CLASS_TEXT[c].ar}»` }),
  may: (c: DataClass) => ({ en: `May be sent ${CLASS_TEXT[c].en} information`, ar: `قد تُرسل إليه معلومات من فئة «${CLASS_TEXT[c].ar}»` }),
};

const RUNG_OVERSIGHT: Record<Rung, Oversight> = { watch: 'person', suggest: 'person', draft: 'approve', act: 'after' };
const today = () => now().slice(0, 10);
export const isDate = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s + 'T00:00:00Z')) && new Date(s + 'T00:00:00Z').toISOString().slice(0, 10) === s;
const higher = (a: DataClass | null, b: DataClass | null) => (!a ? b : !b ? a : classRank(b) > classRank(a) ? b : a);
const uniq = <T,>(xs: T[], key: (x: T) => string = (x) => String(x)) => {
  const seen = new Set<string>();
  return xs.filter((x) => (seen.has(key(x)) ? false : (seen.add(key(x)), true)));
};

// ---- what the work has done ------------------------------------------------------------------------------
interface Facts {
  jobs: number;
  firstUsed: string | null;
  lastUsed: string | null;
  highestClass: DataClass | null;
  models: string[];
  /** The model names (aliases) its work went to, by id: the records of processing find each one's connection. */
  aliasIds: string[];
  /** Outside agents its work handed a task to, from the ledger. */
  agentIds: string[];
  tools: string[];
}
const NO_FACTS: Facts = { jobs: 0, firstUsed: null, lastUsed: null, highestClass: null, models: [], aliasIds: [], agentIds: [], tools: [] };

/** The jobs a use ran (ids from `idsSql`): how often, how lately, the highest data class, the models and the tools. */
function facts(idsSql: string, ...params: any[]): Facts {
  const rows = all<any>(
    `SELECT data_class, created_at, json_extract(alias_json, '$.id') AS alias_id, json_extract(alias_json, '$.name') AS alias, json_extract(alias_json, '$.model') AS model FROM jobs WHERE id IN (${idsSql})`,
    ...params,
  );
  if (!rows.length) return NO_FACTS;
  let highestClass: DataClass | null = null;
  let firstUsed: string | null = null;
  let lastUsed: string | null = null;
  for (const r of rows) {
    if (DATA_CLASSES.includes(r.data_class)) highestClass = higher(highestClass, r.data_class);
    if (r.created_at && (!lastUsed || r.created_at > lastUsed)) lastUsed = r.created_at;
    if (r.created_at && (!firstUsed || r.created_at < firstUsed)) firstUsed = r.created_at;
  }
  const models = uniq(rows.filter((r) => r.alias || r.model).map((r) => (r.alias && r.model && r.alias !== r.model ? `${r.alias} (${r.model})` : r.alias || r.model))).sort();
  const aliasIds = uniq(rows.filter((r) => r.alias_id).map((r) => String(r.alias_id))).sort();
  const tools = all<any>(`SELECT DISTINCT tool FROM job_steps WHERE job_id IN (${idsSql}) AND kind IN ('tool', 'approval') AND tool IS NOT NULL AND tool != '' ORDER BY tool LIMIT 40`, ...params).map((r) => r.tool as string);
  const agentIds = all<any>(`SELECT DISTINCT subject FROM ledger WHERE action = 'agents.delegated' AND job_id IN (${idsSql}) ORDER BY subject`, ...params).map((r) => r.subject as string);
  return { jobs: rows.length, firstUsed, lastUsed, highestClass, models, aliasIds, agentIds, tools };
}

/** A tool its work called that reaches outside the organisation (send a reply, call an outside agent). */
const reachesOut = (tools: string[]) => tools.some((t) => getTool(t)?.risk === 'external');

/** The tier the facts point to, and why: each reason raises it one step; Secret information is High by itself. */
export function suggestTier(f: { seen: DataClass | null; may?: DataClass | null; outside: boolean; alone: boolean }): { tier: Tier; reasons: Bi[] } {
  const reasons: Bi[] = [];
  const conf = classRank('confidential');
  if (f.seen && classRank(f.seen) >= conf) reasons.push(REASON.seen(f.seen));
  else if (f.may && classRank(f.may) >= conf) reasons.push(REASON.may(f.may));
  if (f.outside) reasons.push(REASON.outside);
  if (f.alone) reasons.push(REASON.alone);
  const secret = (f.seen || f.may) && classRank(higher(f.seen, f.may ?? null)!) >= classRank('secret');
  return { tier: secret || reasons.length >= 2 ? 'high' : reasons.length === 1 ? 'medium' : 'low', reasons };
}

// ---- the uses, as Sullam keeps them ------------------------------------------------------------------------
interface Found {
  key: string;
  kind: UseKind;
  name: Bi;
  where: Bi | null;
  state: Bi | null;
  derivedOwner: string | null;
  oversight: Oversight;
  rung: Rung | null;
  mayUse: Bi[];
  facts: Facts;
  may?: DataClass | null;
  outside: boolean;
}

const plain = (s: string): Bi => ({ en: s, ar: s });
const hostOf = (u?: string | null) => {
  try {
    return u ? new URL(u).host : '';
  } catch {
    return '';
  }
};

function deskTasks(agentsOn: ReturnType<typeof listAgents>): Found[] {
  const out: Found[] = [];
  const flows = new Map(listRoutineRows().map((r) => [r.id, r]));
  for (const d of listDesks()) {
    // Outside agents this desk's work may hand a task to: those limited to it, and those open to every desk.
    const agents = agentsOn.filter((a) => !a.desks.length || a.desks.includes(d.id));
    for (const t of listTasks(d.id)) {
      const rung = (t.rung || 'watch') as Rung;
      const f = facts('SELECT id FROM jobs WHERE desk_id = ? AND task_id = ?', d.id, t.id);
      const wf = t.run?.routine ? flows.get(t.run.routine) : undefined;
      const mayUse: Bi[] = [
        ...(t.run?.routine ? [{ en: `Workflow “${wf?.name.en || t.run.routine}”`, ar: `مسار العمل «${wf?.name.ar || wf?.name.en || t.run.routine}»` }] : []),
        ...agents.map((a) => ({ en: `Outside agent ${a.name}`, ar: `الوكيل الخارجي ${a.name}` })),
        ...f.tools.map(plain),
      ];
      out.push({
        key: `task:${d.id}:${t.id}`,
        kind: 'task',
        name: { en: t.name?.en || t.id, ar: t.name?.ar || t.name?.en || t.id },
        where: { en: d.name?.en || d.id, ar: d.name?.ar || d.name?.en || d.id },
        state: RUNG_LABEL[rung] || null,
        derivedOwner: d.owner || null,
        oversight: RUNG_OVERSIGHT[rung] || 'person',
        rung,
        mayUse: uniq(mayUse, (x) => x.en),
        facts: f,
        outside: reachesOut(f.tools),
      });
    }
  }
  return out;
}

const CHANGES = new Set(['set_field', 'add_note', 'create_record', 'create_series', 'update_related', 'call_system', 'webhook']);
const ROUTINE_STATE: Record<string, Bi> = { draft: { en: 'Not published', ar: 'غير منشور' }, live: { en: 'Running', ar: 'يعمل' }, paused: { en: 'Paused', ar: 'متوقف مؤقتًا' } };

function routines(desks: Map<string, Bi>): Found[] {
  return listRoutineRows().map((r) => {
    const steps = r.steps || [];
    const types = new Set(steps.map((s) => s.type));
    // A workflow that changes records or calls a system with no sign-off step acts on its own; one with a
    // sign-off, or that only drafts for a person, has a person approve; one that only checks, waits and tells
    // people leaves the work to them.
    const acts = steps.some((s) => CHANGES.has(s.type));
    const oversight: Oversight = acts && !types.has('approval') ? 'after' : acts || types.has('approval') || types.has('draft_message') ? 'approve' : 'person';
    const mayUse: Bi[] = [];
    for (const s of steps) {
      if (s.type === 'call_system' && s.connector) mayUse.push({ en: `Connected system ${s.connector}`, ar: `النظام المرتبط ${s.connector}` });
      else if (s.type === 'webhook') mayUse.push({ en: `Web address ${hostOf(s.url) || s.url || ''}`.trim(), ar: `عنوان ويب ${hostOf(s.url) || s.url || ''}`.trim() });
      else if (s.type === 'run_agent') mayUse.push({ en: 'Sullam, at Suggest at most', ar: 'سُلّم، بمستوى «الاقتراح» كحد أقصى' });
      else if (s.type === 'draft_message') mayUse.push({ en: 'Drafts messages for a person to send', ar: 'يصوغ رسائل يرسلها شخص' });
      else if (s.type === 'notify' || s.type === 'remind') mayUse.push({ en: 'Tells people in Sullam', ar: 'يبلغ الأشخاص داخل سُلّم' });
      else if (CHANGES.has(s.type)) mayUse.push({ en: 'Changes records', ar: 'يغيّر السجلات' });
    }
    // Sullam's work for a workflow is found through the ledger line the run_agent step writes.
    const f = facts("SELECT json_extract(data_json, '$.jobId') FROM ledger WHERE action = 'routine.job_started' AND json_extract(data_json, '$.routineId') = ?", r.id);
    return {
      key: `routine:${r.id}`,
      kind: 'routine' as const,
      name: { en: r.name?.en || r.id, ar: r.name?.ar || r.name?.en || r.id },
      where: (r.desk_id && desks.get(r.desk_id)) || { en: 'Workflows', ar: 'مسارات العمل' },
      state: ROUTINE_STATE[r.status] || null,
      derivedOwner: r.owner || null,
      oversight,
      rung: null,
      mayUse: uniq([...mayUse, ...f.tools.map(plain)], (x) => x.en),
      facts: f,
      outside: types.has('webhook') || reachesOut(f.tools),
    };
  });
}

function outsideAgents(list: ReturnType<typeof listAgents>): Found[] {
  return list.map((a) => {
    // Without "ask first", a call that reads only needs no one; a draft is reviewed; a change or a call outside
    // is allowed by itself at Act and report, so the register shows the most it may do.
    const oversight: Oversight = a.askFirst || a.risk === 'draft' ? 'approve' : a.risk === 'read' ? 'person' : 'after';
    const kind = AGENT_KIND[a.kind] || plain(a.kind);
    const host = a.kind === 'acp' ? null : hostOf(a.url);
    const f = facts("SELECT job_id FROM ledger WHERE action = 'agents.delegated' AND subject = ? AND job_id IS NOT NULL", a.id);
    return {
      key: `agent:${a.id}`,
      kind: 'agent' as const,
      name: plain(a.name),
      where: { en: `Outside agents · ${kind.en}`, ar: `الوكلاء الخارجيون · ${kind.ar}` },
      state: a.enabled ? { en: 'On', ar: 'مفعّل' } : { en: 'Off', ar: 'متوقف' },
      derivedOwner: a.createdBy || null,
      oversight,
      rung: null,
      mayUse: [host ? { en: `${kind.en} at ${host}`, ar: `${kind.ar} على ${host}` } : { en: `${kind.en} on this server`, ar: `${kind.ar} على هذا الخادم` }],
      facts: f,
      may: a.maxClass,
      outside: a.risk === 'external' || (a.kind !== 'acp' && a.residency === 'cloud'),
    };
  });
}

/** Standing goals, one row per kind: each person's goals are their own, so their titles and briefs are not listed. */
function goalKinds(): Found[] {
  const rung: Rung = getInitiative().mode === 'suggest' ? 'suggest' : 'draft';
  const out: Found[] = [];
  for (const k of GOAL_KINDS) {
    const goals = all<any>(`SELECT g.user_id, g.tools_json, g.watch_json FROM resident_goals g WHERE g.status != 'archived' AND ${GOAL_SQL[k]}`);
    if (!goals.length) continue;
    const people = new Set(goals.map((g) => g.user_id)).size;
    const mayUse: Bi[] = [];
    if (goals.some((g) => !P(g.tools_json, null))) mayUse.push({ en: 'Every tool its person has', ar: 'كل أداة لدى صاحبه' });
    for (const g of goals) for (const t of (P<string[] | null>(g.tools_json, null) || [])) mayUse.push(plain(t));
    if (k === 'folder') mayUse.push({ en: 'Folders people shared with Sullam', ar: 'مجلدات شاركها أصحابها مع سُلّم' });
    if (k === 'tool')
      for (const g of goals) {
        const w = P<any>(g.watch_json, null);
        if (w?.tool) mayUse.push(plain(String(w.tool)));
      }
    const f = facts(`SELECT t.job_id FROM resident_tickets t JOIN resident_goals g ON g.id = t.goal_id WHERE t.job_id IS NOT NULL AND ${GOAL_SQL[k]}`);
    out.push({
      key: `goals:${k}`,
      kind: 'goals',
      name: GOAL_TEXT[k],
      where: KIND_TEXT.goals,
      state: { en: `${goals.length} ${goals.length === 1 ? 'goal' : 'goals'}, ${people} ${people === 1 ? 'person' : 'people'}`, ar: `الأهداف: ${goals.length}، الأشخاص: ${people}` },
      derivedOwner: null,
      oversight: RUNG_OVERSIGHT[rung],
      rung,
      mayUse: uniq([...mayUse, ...f.tools.map(plain)], (x) => x.en),
      facts: f,
      outside: reachesOut(f.tools),
    });
  }
  return out;
}

// ---- the register -------------------------------------------------------------------------------------------
const entryOf = (r: any): Entry => ({
  key: r.key,
  name: P(r.name_json, null),
  purpose: r.purpose || '',
  purpose_ar: r.purpose_ar || '',
  owner: r.owner || null,
  tier: TIERS.includes(r.tier) ? r.tier : null,
  status: STATUSES.includes(r.status) ? r.status : 'review',
  reviewed_on: r.reviewed_on || null,
  review_due: r.review_due || null,
  updated_by: r.updated_by || null,
  updated_at: r.updated_at || null,
});
const entries = () => new Map(all<any>('SELECT * FROM ai_register').map((r) => [r.key as string, entryOf(r)]));
const getEntry = (key: string) => {
  const r = get<any>('SELECT * FROM ai_register WHERE key = ?', key);
  return r ? entryOf(r) : null;
};

const blank = (key: string): Entry => ({ key, name: null, purpose: '', purpose_ar: '', owner: null, tier: null, status: 'review', reviewed_on: null, review_due: null, updated_by: null, updated_at: null });

function toUse(f: Found, e: Entry, people: Map<string, Person>, gone = false): Use {
  const derivedOwner = f.derivedOwner ? people.get(f.derivedOwner) || null : null;
  // An owner the administrator named counts; if that person has left, the use has no owner until a new one is named.
  const owner = e.owner ? people.get(e.owner) || null : derivedOwner;
  const suggested = suggestTier({ seen: f.facts.highestClass, may: f.may, outside: f.outside, alone: f.oversight === 'after' });
  const flags: Flag[] = [];
  if (e.status !== 'retired' && !gone) {
    if (!e.purpose.trim() && !e.purpose_ar.trim()) flags.push('no_purpose');
    if (!owner) flags.push('no_owner');
    if (e.review_due && e.review_due < today()) flags.push('review_overdue');
    if (e.tier && TIERS.indexOf(e.tier) < TIERS.indexOf(suggested.tier)) flags.push('tier_below');
  }
  return {
    key: f.key,
    kind: f.kind,
    name: f.name,
    where: f.where,
    state: f.state,
    gone,
    owner,
    derivedOwner,
    oversight: f.oversight,
    rung: f.rung,
    mayUse: f.mayUse,
    tools: f.facts.tools,
    models: f.facts.models,
    aliasIds: f.facts.aliasIds,
    agentIds: f.facts.agentIds,
    highestClass: f.facts.highestClass,
    jobs: f.facts.jobs,
    firstUsed: f.facts.firstUsed,
    lastUsed: f.facts.lastUsed,
    suggested,
    purpose: e.purpose,
    purpose_ar: e.purpose_ar,
    tier: e.tier,
    status: e.status,
    reviewedOn: e.reviewed_on,
    reviewDue: e.review_due,
    updatedBy: e.updated_by ? people.get(e.updated_by) || { id: e.updated_by, name: e.updated_by, name_ar: null } : null,
    updatedAt: e.updated_at,
    flags,
  };
}

const peopleMap = () => new Map<string, Person>(listPeople().map((u) => [u.id, { id: u.id, name: u.name, name_ar: u.name_ar || null }]));

/** Every use, in the order: desk tasks, workflows, outside agents, standing goals; then uses no longer in Sullam. */
export function listUses(): Use[] {
  const people = peopleMap();
  const saved = entries();
  const agentList = listAgents();
  const desks = new Map(listDesks().map((d) => [d.id, { en: d.name?.en || d.id, ar: d.name?.ar || d.name?.en || d.id }]));
  const found = [...deskTasks(agentList.filter((a) => a.enabled)), ...routines(desks), ...outsideAgents(agentList), ...goalKinds()];
  const here = new Set(found.map((f) => f.key));
  const uses = found.map((f) => toUse(f, saved.get(f.key) || blank(f.key), people));
  // Kept so what was recorded about it is not lost from the list; the ledger keeps every change anyway.
  for (const e of saved.values()) {
    if (here.has(e.key)) continue;
    const kind = e.key.split(':')[0] as UseKind;
    const gone: Found = { key: e.key, kind: KIND_TEXT[kind] ? kind : 'task', name: e.name || plain(e.key), where: KIND_TEXT[kind] || null, state: { en: 'No longer in Sullam', ar: 'لم يعد موجودًا في سُلّم' }, derivedOwner: null, oversight: 'person', rung: null, mayUse: [], facts: NO_FACTS, outside: false };
    uses.push(toUse(gone, e, people, true));
  }
  return uses;
}

// ---- the export ---------------------------------------------------------------------------------------------
type Lang = 'en' | 'ar';
const HEAD: [string, Bi][] = [
  ['key', { en: 'Key', ar: 'المعرّف' }],
  ['kind', { en: 'Kind', ar: 'النوع' }],
  ['name', { en: 'Name', ar: 'الاسم' }],
  ['where', { en: 'Where', ar: 'المكان' }],
  ['state', { en: 'State', ar: 'الحالة التشغيلية' }],
  ['owner', { en: 'Owner', ar: 'المالك' }],
  ['purpose', { en: 'Purpose', ar: 'الغرض' }],
  ['purpose_other', { en: 'Purpose (Arabic)', ar: 'الغرض (بالإنجليزية)' }],
  ['oversight', { en: 'Oversight', ar: 'الإشراف' }],
  ['highest_class', { en: 'Highest data class seen', ar: 'أعلى فئة بيانات تعامل معها' }],
  ['models', { en: 'Models used', ar: 'النماذج المستخدمة' }],
  ['may_use', { en: 'May use', ar: 'يجوز له استخدام' }],
  ['tools', { en: 'Tools used', ar: 'الأدوات المستخدمة' }],
  ['times_used', { en: 'Times used', ar: 'مرات الاستخدام' }],
  ['last_used', { en: 'Last used', ar: 'آخر استخدام' }],
  ['risk_tier', { en: 'Risk tier', ar: 'مستوى الخطورة' }],
  ['suggested_tier', { en: 'Suggested tier', ar: 'المستوى المقترح' }],
  ['suggested_because', { en: 'Why suggested', ar: 'سبب الاقتراح' }],
  ['status', { en: 'Status', ar: 'الحالة' }],
  ['last_review', { en: 'Last review', ar: 'آخر مراجعة' }],
  ['next_review', { en: 'Next review', ar: 'المراجعة التالية' }],
  ['flags', { en: 'Needs attention', ar: 'يحتاج إلى انتباه' }],
];

const personIn = (p: Person | null, lang: Lang) => (p ? (lang === 'ar' ? p.name_ar || p.name : p.name) : '');

/** One use for the export, in one language: names, ids and facts only. */
export function exportRow(u: Use, lang: Lang) {
  const w = (b: Bi | null | undefined) => (b ? b[lang] || b.en : '');
  return {
    key: u.key,
    kind: w(KIND_TEXT[u.kind]),
    name: w(u.name),
    where: w(u.where),
    state: w(u.state),
    owner: personIn(u.owner, lang),
    purpose: lang === 'ar' ? u.purpose_ar || u.purpose : u.purpose || u.purpose_ar,
    purpose_other: lang === 'ar' ? (u.purpose_ar ? u.purpose : '') : u.purpose ? u.purpose_ar : '',
    oversight: w(OVERSIGHT_TEXT[u.oversight]),
    highest_class: u.highestClass ? w(CLASS_TEXT[u.highestClass]) : '',
    models: u.models,
    may_use: u.mayUse.map(w),
    tools: u.tools,
    times_used: u.jobs,
    last_used: u.lastUsed || '',
    risk_tier: u.tier ? w(TIER_TEXT[u.tier]) : '',
    suggested_tier: w(TIER_TEXT[u.suggested.tier]),
    suggested_because: u.suggested.reasons.map(w),
    status: w(STATUS_TEXT[u.status]),
    last_review: u.reviewedOn || '',
    next_review: u.reviewDue || '',
    flags: u.flags.map((f) => w(FLAG_TEXT[f])),
  };
}

/** A cell a spreadsheet would read as a formula starts with an apostrophe instead. */
const cell = (v: unknown, lang: Lang) => {
  let s = Array.isArray(v) ? v.join(lang === 'ar' ? '؛ ' : '; ') : String(v ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
};

export function exportCsv(uses: Use[], lang: Lang) {
  const head = HEAD.map(([, h]) => cell(h[lang], lang)).join(',');
  const rows = uses.map((u) => {
    const r = exportRow(u, lang) as Record<string, unknown>;
    return HEAD.map(([k]) => cell(r[k], lang)).join(',');
  });
  return '﻿' + [head, ...rows].join('\r\n') + '\r\n';
}

// ---- routes -------------------------------------------------------------------------------------------------
/** The body, and then the administrator asked about again (freshBody): a change acts on who they are when it arrives. */
const json = (c: Context) => freshBody(c as Context<AppEnv>);
const str = (v: any, max: number) => (typeof v === 'string' ? v.replace(/\r\n?/g, '\n').trim().slice(0, max) : '');
const bad = (c: Context, en: string, ar: string, status: 400 | 404 = 400) => c.json({ error: en, error_ar: ar }, status);

function history(key: string) {
  const people = peopleMap();
  return all<any>("SELECT seq, at, actor, summary, data_json FROM ledger WHERE action = 'register.changed' AND subject = ? ORDER BY seq DESC LIMIT 50", key).map((r) => {
    const d = P<any>(r.data_json, {}) || {};
    return { seq: r.seq, at: r.at, by: people.get(r.actor) || { id: r.actor, name: r.actor, name_ar: null }, summary: r.summary, reason: d.reason || '', before: d.before || null, after: d.after || null };
  });
}

/** Mounted at /api/admin/register. */
export function registerRoutes() {
  const r = new Hono<AppEnv>();
  // Administrators and auditors may open it (an administrator passes every permission).
  r.use('*', requirePerm('ledger.read'));

  r.get('/', (c) => {
    const me = c.get('user');
    const edit = can(me, 'admin');
    return c.json({
      uses: listUses(),
      canEdit: edit,
      today: today(),
      people: edit ? [...peopleMap().values()].sort((a, b) => a.name.localeCompare(b.name)) : [],
    });
  });

  r.get('/export', (c) => {
    const lang: Lang = c.req.query('lang') === 'ar' ? 'ar' : 'en';
    const format = c.req.query('format') === 'json' ? 'json' : 'csv';
    const uses = listUses();
    const name = `sullam-ai-uses-${today()}-${lang}.${format}`;
    c.header('Content-Disposition', `attachment; filename="${name}"`);
    c.header('Cache-Control', 'no-store');
    if (format === 'json') {
      c.header('Content-Type', 'application/json; charset=utf-8');
      return c.body(JSON.stringify({ generated_at: now(), lang, columns: Object.fromEntries(HEAD.map(([k, h]) => [k, h[lang]])), uses: uses.map((u) => exportRow(u, lang)) }, null, 2));
    }
    c.header('Content-Type', 'text/csv; charset=utf-8');
    return c.body(exportCsv(uses, lang));
  });

  r.get('/:key', (c) => {
    const key = c.req.param('key');
    const use = listUses().find((u) => u.key === key);
    if (!use) return bad(c, 'There is no such use in the register.', 'لا يوجد هذا الاستخدام في السجل.', 404);
    return c.json({ use, history: history(key) });
  });

  // Only an administrator changes what the register says. A change to the tier, the status or the owner says why.
  r.put('/:key', requirePerm('admin'), async (c) => {
    const b = await json(c);
    const me = c.get('user');
    const key = c.req.param('key');
    const use = listUses().find((u) => u.key === key);
    if (!use) return bad(c, 'There is no such use in the register.', 'لا يوجد هذا الاستخدام في السجل.', 404);
    const before = getEntry(key) || blank(key);
    const next: Entry = { ...before };
    if (b.purpose !== undefined) next.purpose = str(b.purpose, 1000);
    if (b.purpose_ar !== undefined) next.purpose_ar = str(b.purpose_ar, 1000);
    if (b.owner !== undefined) {
      const id = str(b.owner, 120);
      if (id && !peopleMap().has(id)) return bad(c, 'Choose a person who can sign in to Sullam as the owner.', 'اختاروا مالكًا من الأشخاص الذين يستطيعون تسجيل الدخول إلى سُلّم.');
      next.owner = id || null;
    }
    if (b.tier !== undefined) {
      if (b.tier !== null && b.tier !== '' && !TIERS.includes(b.tier)) return bad(c, 'Choose Low, Medium or High.', 'اختاروا منخفضًا أو متوسطًا أو مرتفعًا.');
      next.tier = b.tier || null;
    }
    if (b.status !== undefined) {
      if (!STATUSES.includes(b.status)) return bad(c, 'Choose In review, Approved or Retired.', 'اختاروا «قيد المراجعة» أو «معتمد» أو «خارج الخدمة».');
      next.status = b.status;
    }
    for (const [field, k] of [['reviewedOn', 'reviewed_on'], ['reviewDue', 'review_due']] as const) {
      if (b[field] === undefined) continue;
      const v = str(b[field], 10);
      if (v && !isDate(v)) return bad(c, 'A review date must be a real date.', 'يجب أن يكون تاريخ المراجعة تاريخًا صحيحًا.');
      next[k] = v || null;
    }
    // Approving a use is a review: its last review is today, unless the administrator gave the date.
    if (next.status === 'approved' && before.status !== 'approved' && b.reviewedOn === undefined) next.reviewed_on = today();
    if (next.reviewed_on && next.review_due && next.review_due < next.reviewed_on) return bad(c, 'The next review comes after the last one.', 'يجب أن تأتي المراجعة التالية بعد المراجعة الأخيرة.');
    if (next.status === 'approved' && (!(next.purpose || next.purpose_ar) || !(next.owner ? peopleMap().has(next.owner) : use.derivedOwner) || !next.tier))
      return bad(c, 'Write its purpose, name an owner and choose a risk tier before you mark it approved.', 'اكتبوا غرضه وحدّدوا مالكه واختاروا مستوى الخطورة قبل اعتماده.');

    const FIELDS = ['purpose', 'purpose_ar', 'owner', 'tier', 'status', 'reviewed_on', 'review_due'] as const;
    const changed = FIELDS.filter((f) => (before[f] ?? null) !== (next[f] ?? null));
    if (!changed.length) return c.json({ use, history: history(key) });
    const reason = str(b.reason, 500);
    if (!reason && changed.some((f) => f === 'tier' || f === 'status' || f === 'owner'))
      return bad(c, 'Say why, in a few words. It is kept in the activity record with your name.', 'اذكروا السبب في كلمات قليلة. يُحفظ في سجل النشاط مع اسمكم.');

    const people = peopleMap();
    const who = (id: string | null) => (id ? people.get(id)?.name || id : 'nobody');
    const words: Record<(typeof FIELDS)[number], (e: Entry) => string> = {
      purpose: (e) => (e.purpose ? `“${e.purpose.slice(0, 80)}”` : 'none'),
      purpose_ar: (e) => (e.purpose_ar ? 'written' : 'none'),
      owner: (e) => who(e.owner),
      tier: (e) => (e.tier ? TIER_TEXT[e.tier].en : 'not rated'),
      status: (e) => STATUS_TEXT[e.status].en.toLowerCase(),
      reviewed_on: (e) => e.reviewed_on || 'none',
      review_due: (e) => e.review_due || 'none',
    };
    const LABEL: Record<(typeof FIELDS)[number], string> = { purpose: 'purpose', purpose_ar: 'Arabic purpose', owner: 'owner', tier: 'risk tier', status: 'status', reviewed_on: 'last review', review_due: 'next review' };
    const parts = changed.map((f) => `${LABEL[f]} ${words[f](before)} → ${words[f](next)}`);
    tx(() => {
      const at = now();
      run(
        `INSERT INTO ai_register (key, name_json, purpose, purpose_ar, owner, tier, status, reviewed_on, review_due, updated_by, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)
         ON CONFLICT(key) DO UPDATE SET name_json = excluded.name_json, purpose = excluded.purpose, purpose_ar = excluded.purpose_ar, owner = excluded.owner, tier = excluded.tier,
         status = excluded.status, reviewed_on = excluded.reviewed_on, review_due = excluded.review_due, updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
        key,
        J(use.name),
        next.purpose,
        next.purpose_ar,
        next.owner,
        next.tier,
        next.status,
        next.reviewed_on,
        next.review_due,
        me.id,
        at,
      );
      const pick = (e: Entry) => Object.fromEntries(FIELDS.map((f) => [f, e[f] ?? null]));
      record({
        actor: me.id,
        actorType: 'user',
        action: 'register.changed',
        subject: key,
        summary: `${me.name} changed “${use.name.en}” in the register of AI uses: ${parts.join('; ')}.${reason ? ` Why: ${reason}` : ''}`,
        data: { key, kind: use.kind, before: pick(before), after: pick(next), reason },
      });
    });
    publish('global', 'register.changed', { key });
    const after = listUses().find((u) => u.key === key)!;
    return c.json({ use: after, history: history(key) });
  });

  return r;
}
