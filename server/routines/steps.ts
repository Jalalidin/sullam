// Runs one routine step. Live steps act under the owner's authority (named as the routine) and leave
// a ledger entry for every side effect. Dry steps change nothing and say what they would do.
import { getRecord, listRecords, type RecordRow } from '../records.ts';
import { record as ledger } from '../ledger.ts';
import { notify, resolveTargets } from '../notify.ts';
import { getSetting } from '../db.ts';
import { getUserById } from '../auth.ts';
import { canSee, recordHeld, ROLE_INFO } from '../policy.ts';
import type { User } from '../policy.ts';
import { classRank } from '../config.ts';
import { startJob, type StartedJob } from '../agent/api.ts';
import { listTools } from '../agent/tools.ts';
import { cutText } from '../agent/text.ts';
import { egressCheck, egressFetch } from '../integrations/egress.ts';
import { addNoteAs, createRecordAs, entityFor, manifestFor, namer, personName, subtitleOf, updateRecordAs, validate, type Actor } from '../modules/registry.ts';
import { insertOutbox } from '../modules/store.ts';
import { contactOf, orgName } from '../modules/contact.ts';
import { formatValue, getEntity, getField, moneyText, pick, toneOf, type EntityDef } from '../modules/manifest.ts';
import { pickModel } from '../modules/builder.ts';
import { complete, route } from '../providers/router.ts';
import { both, describeConditions, duration, enCount, arCount, waitMs, type Lang } from './describe.ts';
import { toDEntity } from './define.ts';
import { addWorkingDays, fill, getTemplate, letterValue, longDate, RESPOND_WORKING_DAYS } from './templates.ts';
import { addWorkingDays as addWorkingDaysOn } from '../calendar.ts';
import { deskMap, getRun, runsForRecord } from './store.ts';
import { addTableVars } from '../modules/tables.ts';
import { applyLetterLessons } from '../desks/letters.ts';
import { approverIds, assigneeField, dutiesOn, earlierApprovers, makersOf, notifyApprovers } from './approval.ts';
import { evaluate as evalFormula, localToday, parseFormula } from '../modules/compute.ts';
import { callOperation, fill as deepFill } from '../connectors/engine.ts';
import { getConnector } from '../connectors/store.ts';
import type { ApprovalState, Bi, CheckResult, Condition, RoutineDef, Step, StepResult, StepStatus } from './types.ts';

export interface StepCtx {
  def: RoutineDef;
  runId: string;
  index: number;
  dry: boolean;
  record: RecordRow | null;
  owner: User;
  actor: Actor;
  vars: Record<string, any>;
  startedAt: string;
}

export interface StepOutcome {
  status: StepStatus;
  summary: Bi;
  detail?: Bi | null;
  preview?: StepResult['preview'];
  data?: any;
  stop?: boolean; // end the run here (a check that did not pass)
  waitUntil?: string;
  hold?: boolean; // waiting with no timer: only a person's answer continues the run
  vars?: Record<string, any>;
}

/** A failure the person can read in both languages. */
export class StepError extends Error {
  ar: string;
  constructor(en: string, ar: string) {
    super(en);
    this.ar = ar;
  }
}

const DAY = 86_400_000;
const L = (b: Bi | string | undefined | null, lang: Lang) => (b == null ? '' : typeof b === 'string' ? b : lang === 'ar' ? b.ar || b.en : b.en);
const clip = (s: string, n: number) => (s.length > n ? cutText(s, n - 1).trimEnd() + '…' : s);
/** A notification is plain text: a table becomes one line per row ("CHQ-2026-0407 · Qamar Print House · 33,000"). */
const TABLE_LINE = /^\s*\|.*\|\s*$/;
const plainNote = (s: string) => {
  const lines = s.split('\n');
  if (!lines.some((l) => TABLE_LINE.test(l))) return s;
  const out: string[] = [];
  lines.forEach((l, i) => {
    if (!l.trim()) return;
    if (!TABLE_LINE.test(l)) return void out.push(l.replace(/\*\*|__|`/g, '').replace(/:$/, '.').trim());
    const rule = (x?: string) => !!x && /^\s*\|[\s|:-]+\|\s*$/.test(x);
    if (rule(l) || rule(lines[i + 1])) return; // the heading row and the rule under it
    out.push(l.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim()).filter((c) => c && c !== '–').join(' · '));
  });
  return out.join('\n');
};
const isTrue = (v: any) => v === true || v === 1 || v === 'true' || v === 'yes';
const isEmpty = (v: any) => v == null || v === '' || (Array.isArray(v) && !v.length);
export const money = (n: number, lang: Lang) => moneyText(n, lang);

// ---- schedules ----------------------------------------------------------------------------------
/** 'YYYY-MM-DD' plus n months, keeping the day where the month allows it (31 Jan + 1 = 28/29 Feb). */
export function addMonths(iso: string, n: number) {
  const [y, m, d] = iso.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1 + n, 1));
  const last = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate();
  t.setUTCDate(Math.min(d, last));
  return t.toISOString().slice(0, 10);
}
/** A schedule value: '=formula' (round(annual_rent / 4, 2)), '{{field}}' (keeps its type), text with {{x}}, or as is. */
export function seriesValue(v: any, vars: Record<string, any>): any {
  if (typeof v !== 'string') return v;
  if (v.startsWith('=')) {
    try {
      return evalFormula(parseFormula(v.slice(1)), (path) => path.reduce<any>((o, k) => (o == null ? undefined : o[k]), vars));
    } catch (e) {
      throw new StepError(`The formula “${v}” could not be worked out: ${(e as Error).message}`, `تعذر حساب الصيغة «${v}».`);
    }
  }
  return deepFill(v, vars);
}

// ---- conditions ---------------------------------------------------------------------------------
function valueOf(rec: RecordRow, field: string) {
  if (field === 'created_at' || field === 'updated_at') return rec[field];
  if (field === 'title') return rec.title;
  return rec.data[field];
}

function sameValue(f: EntityDef['fields'][number] | undefined, v: any, want: any) {
  if (f?.type === 'boolean') return isTrue(v) === isTrue(want);
  if (Array.isArray(v)) return v.map(String).includes(String(want));
  if (f?.type === 'number' || f?.type === 'money') return v != null && v !== '' && Number(v) === Number(want);
  if (String(v ?? '') === String(want ?? '')) return true;
  // People type labels ("In review") as often as ids ("in_review").
  const o = f?.options?.find((x) => x.id === v);
  const w = String(want ?? '').trim().toLowerCase();
  return !!o && (o.en.toLowerCase() === w || (o.ar || '') === String(want));
}

const asTime = (v: any) => (v == null || v === '' ? NaN : Date.parse(String(v)));
function startOfToday() {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** The record and list a condition reads: its own, or the one a ref field points to ("contract.returned_cheque_fine"). */
function resolveField(rec: RecordRow | null, ent: EntityDef | undefined, field: string): { rec: RecordRow | null; ent?: EntityDef; field: string } {
  if (!rec || !field.includes('.') || (ent && getField(ent, field))) return { rec, ent, field };
  const [head, ...rest] = field.split('.');
  const lf = ent ? getField(ent, head) : undefined;
  if (lf?.type !== 'ref' || !lf.entity) return { rec, ent, field };
  const id = rec.data[head];
  return resolveField(id ? getRecord(String(id)) || null : null, entityFor(lf.module || rec.module, lf.entity), rest.join('.'));
}

export function testCondition(c: Condition, rec: RecordRow, ent?: EntityDef): boolean {
  const r = resolveField(rec, ent, c.field);
  // No linked record: only "is empty" holds.
  if (!r.rec) return c.op === 'empty';
  if (r.rec !== rec) return testCondition({ ...c, field: r.field }, r.rec, r.ent);
  const f = ent ? getField(ent, c.field) : undefined;
  const v = valueOf(rec, c.field);
  switch (c.op) {
    case 'eq':
      return sameValue(f, v, c.value);
    case 'neq':
      return !sameValue(f, v, c.value);
    case 'empty':
      return f?.type === 'boolean' ? !isTrue(v) : isEmpty(v);
    case 'not_empty':
      return f?.type === 'boolean' ? isTrue(v) : !isEmpty(v);
    case 'gt':
    case 'lt': {
      if (isEmpty(v)) return false;
      const dated = f?.type === 'date' || f?.type === 'datetime' || /_at$/.test(c.field);
      const a = dated ? asTime(v) : Number(v);
      const b = dated ? asTime(c.value) : Number(c.value);
      if (!Number.isFinite(a) || !Number.isFinite(b)) return false;
      return c.op === 'gt' ? a > b : a < b;
    }
    case 'contains': {
      const w = String(c.value ?? '').toLowerCase();
      return Array.isArray(v) ? v.some((x) => String(x).toLowerCase().includes(w)) : String(v ?? '').toLowerCase().includes(w);
    }
    case 'starts_with': {
      const w = String(c.value ?? '').toLowerCase();
      return String(v ?? '').toLowerCase().startsWith(w);
    }
    case 'in':
    case 'not_in': {
      const list = Array.isArray(c.value) ? c.value : String(c.value ?? '').split(',');
      const hit = list.some((w: any) => sameValue(f, v, String(w).trim()));
      return c.op === 'in' ? hit : !hit;
    }
    case 'within_days': {
      const t = asTime(v);
      if (!Number.isFinite(t)) return false;
      // A plain date parses as UTC midnight, so count it from today's date the same way; otherwise a date
      // exactly N days ahead falls a few hours outside "within N days" east of Greenwich.
      const diff = t - (/^\d{4}-\d{2}-\d{2}$/.test(String(v)) ? Date.parse(localToday()) : startOfToday());
      return diff >= 0 && diff <= (Number(c.value) || 0) * DAY;
    }
    case 'older_than_days': {
      const t = asTime(v);
      if (!Number.isFinite(t)) return false;
      // A plain date counts whole days from today's date (N days after it, all day long), instead of
      // flipping at UTC midnight, which is 4 am in Dubai.
      if (/^\d{4}-\d{2}-\d{2}$/.test(String(v))) return Date.parse(localToday()) - t >= (Number(c.value) || 0) * DAY;
      return Date.now() - t > (Number(c.value) || 0) * DAY;
    }
  }
  return false;
}

function shown(f: EntityDef['fields'][number] | undefined, v: any, lang: Lang) {
  if (f?.type === 'boolean') return isTrue(v) ? (lang === 'ar' ? 'نعم' : 'yes') : lang === 'ar' ? 'لا' : 'no';
  const s = formatValue(f, v, lang, namer(lang));
  return s ? clip(s, 60) : lang === 'ar' ? 'فارغ' : 'empty';
}

export function evaluate(conds: Condition[] | undefined, rec: RecordRow | null, ent?: EntityDef): CheckResult {
  const list = conds || [];
  if (!list.length) return { passed: true, items: [] };
  const dent = toDEntity(ent, rec?.module);
  const items = list.map((c) => {
    const r = resolveField(rec, ent, c.field);
    const f = r.ent ? getField(r.ent, r.field) : undefined;
    return {
      field: c.field,
      ok: rec ? testCondition(c, rec, ent) : false,
      actual: r.rec ? both((l) => shown(f, valueOf(r.rec!, r.field), l)) : { en: 'no record', ar: 'لا يوجد سجل' },
      text: both((l) => describeConditions([c], dent, l, { money: (n) => money(n, l) })),
    };
  });
  return { passed: items.every((i) => i.ok), items };
}

// ---- helpers ------------------------------------------------------------------------------------
const entityOf = (rec: RecordRow | null) => (rec ? entityFor(rec.module, rec.entity) : undefined);

/** A wait's length with '{{field}}' values read from the record; working days become calendar days. */
function waitFor(s: Step, ctx: StepCtx): Pick<Step, 'days' | 'hours' | 'minutes' | 'working_days'> {
  const rec = ctx.record ? getRecord(ctx.record.id) || null : null;
  const vars: Record<string, any> = { ...ctx.vars, ...(rec?.data || {}), today: localToday() };
  const n = (v: any) => {
    const x = Number(typeof v === 'string' ? seriesValue(v, vars) : v);
    if (typeof v === 'string' && !(x >= 0)) throw new StepError(`The wait reads its length from “${v.replace(/[{}\s]/g, '')}”, which is empty or not a number.`, 'تقرأ خطوة الانتظار مدتها من حقل فارغ أو ليس رقمًا.');
    return Math.max(0, x || 0);
  };
  const wd = n(s.working_days);
  const today = localToday();
  // Working days count on the pack's calendar; the wait ends at the same time of day.
  const extra = wd ? daysBetweenIso(today, addWorkingDaysOn(today, wd)) : 0;
  return { days: n(s.days) + extra, hours: n(s.hours), minutes: n(s.minutes), ...(wd ? { working_days: wd } : {}) };
}
const daysBetweenIso = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / DAY);

function needRecord(ctx: StepCtx): RecordRow {
  const rec = ctx.record ? getRecord(ctx.record.id) : undefined;
  if (!rec) throw new StepError('This step works on a record, and this run has none.', 'تعمل هذه الخطوة على سجل، ولا يوجد سجل في هذا التشغيل.');
  return rec;
}

function log(ctx: StepCtx, action: string, summary: string, data: any = {}, subject?: string) {
  ledger({
    actor: `routine:${ctx.def.id}`,
    actorType: 'system',
    action,
    subject: subject || ctx.record?.id || ctx.def.id,
    deskId: ctx.def.desk_id,
    summary: `Workflow “${ctx.def.name.en}” (authority: ${ctx.owner.name}) ${summary}`,
    data: { runId: ctx.runId, routineId: ctx.def.id, authority: ctx.owner.id, ...data },
  });
}


function namesOf(ids: string[], lang: Lang) {
  const names = ids.map((id) => personName(id, lang) || id);
  if (names.length <= 3) return names.join(lang === 'ar' ? ' و' : names.length === 2 ? ' and ' : ', ');
  const rest = names.length - 2;
  return lang === 'ar' ? `${names.slice(0, 2).join('، ')} و${rest === 1 ? 'شخص آخر' : rest === 2 ? 'شخصين آخرين' : `${rest} آخرين`}` : `${names.slice(0, 2).join(', ')} and ${rest} others`;
}

/** Resolves a notify/remind target to users, keeping only people allowed to see the record. */
function recipients(to: string | undefined, ctx: StepCtx, fallback: 'assignee' | 'owner'): { users: User[]; note: Bi | null } {
  const list = (to || '').split(',').map((t) => t.trim()).filter(Boolean);
  if (list.length > 1) {
    // Several recipients: everyone once, in order; the first note (e.g. nobody assigned) is kept.
    const parts = list.map((t) => recipients(t, ctx, fallback));
    const seen = new Set<string>();
    return { users: parts.flatMap((p) => p.users).filter((u) => !seen.has(u.id) && !!seen.add(u.id)), note: parts.find((p) => p.note)?.note || null };
  }
  const target = list[0] || fallback;
  const ent = entityOf(ctx.record);
  let ids: string[];
  let note: Bi | null = null;
  if (target === 'owner') ids = [ctx.def.owner];
  else if (target === 'assignee') {
    const f = assigneeField(ent);
    const v = f && ctx.record ? getRecord(ctx.record.id)?.data[f.id] : null;
    ids = v ? [String(v)] : [ctx.def.owner];
    if (!v) note = { en: 'No one is assigned, so the workflow owner was used.', ar: 'لا يوجد موظف مكلَّف، لذا وُجّه إلى مالك سير العمل.' };
  } else ids = resolveTargets(target);
  const rec = ctx.record;
  const users = ids.map((id) => getUserById(id)).filter((u): u is User => !!u && (!rec || canSee(u, rec.classification, rec.acl)));
  return { users, note };
}

/**
 * A template filled for a record exactly as a workflow would, before any desk lessons (used to test them).
 * `at` dates it: a printed document's copies keep the date of its original (issue 740).
 */
export function templateLetter(template: string, rec: RecordRow, owner: User, at?: Date) {
  const tpl = getTemplate(template);
  if (!tpl) return null;
  const ent = entityFor(rec.module, rec.entity);
  const vars = { en: messageVars(rec, ent, 'en', owner, {}, at), ar: messageVars(rec, ent, 'ar', owner, {}, at) };
  const en = letterText(tpl.en || tpl.ar || '', vars.en, 'en');
  const ar = letterText(tpl.ar || tpl.en || '', vars.ar, 'ar');
  return { title: tpl.title, en: en.text, ar: ar.text, approver: (vars.en.approver_id as string | undefined) || null, awaitingApproval: en.pending || ar.pending };
}

/**
 * Who signed this record off: the person whose approval settled a workflow's sign-off step on it, the latest
 * one that still counts (an edit to what they saw voids it). Null while nobody has, or while another sign-off
 * on it is still waiting (issue 739).
 */
export function signedOffBy(recordId: string): { id: string; at: string } | null {
  let best: { id: string; at: string } | null = null;
  const runs = runsForRecord(recordId, 50);
  // A sign-off still waiting (the Director's after the Section Head's, say): the record is not approved yet.
  if (runs.some((r) => r.status === 'waiting' && r.steps.some((res, j) => r.def.steps[j]?.type === 'approval' && res?.status === 'waiting'))) return null;
  for (const r of runs)
    r.steps.forEach((res, j) => {
      if (r.def.steps[j]?.type !== 'approval' || res?.status !== 'done') return;
      for (const v of (res.data as ApprovalState | undefined)?.votes || [])
        if (v.decision === 'approve' && !v.void && (!best || v.at > best.at)) best = { id: v.by, at: v.at };
    });
  return best;
}

/** Values a letter gets besides the record's fields and {{table.<id>}}: what a pack's templates may use. */
export const LETTER_VALUES = ['title', 'id', 'officer_name', 'approver_name', 'approver_title', 'section_head_name', 'date', 'respond_by', 'today', 'org_name', 'org_name_ar'];
const APPROVER_LINE = /^.*\{\{\s*(approver_name|approver_title|section_head_name)\s*\}\}.*$/gm;
/** The approver line of a letter nobody has signed off yet. */
export const AWAITING_APPROVAL: { en: string; ar: string } = { en: 'Approved by: awaiting approval', ar: 'اعتمده: بانتظار الاعتماد' };

/**
 * A template filled for a letter. While nobody has signed the record off, the line naming the approver says so
 * in words, so no {{approver_name}} or a name picked by role reaches a letter.
 */
export function letterText(text: string, vars: Record<string, any>, lang: Lang) {
  const pending = !vars.approver_name && APPROVER_LINE.test(text);
  APPROVER_LINE.lastIndex = 0;
  return { text: fill(pending ? text.replace(APPROVER_LINE, AWAITING_APPROVAL[lang]) : text, vars), pending };
}

/** Values for {{placeholders}}: every field formatted for the reader, plus dates and names. Earlier steps'
 * answers (run variables) come first, so a field of the same name wins; bilingual ones read in `lang`. */
function messageVars(rec: RecordRow | null, ent: EntityDef | undefined, lang: Lang, owner: User, runVars: Record<string, any> = {}, at = new Date()) {
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(runVars)) out[k] = v && typeof v === 'object' && 'en' in v && typeof v.en === 'string' ? (lang === 'ar' && v.ar) || v.en : v;
  if (rec) {
    for (const [k, v] of Object.entries(rec.data)) {
      const f = ent ? getField(ent, k) : undefined;
      out[k] = letterValue(f, v, lang, namer(lang));
    }
    out.title = rec.title;
    out.id = rec.id;
    addTableVars(out, rec, ent, lang, owner);
  }
  const af = assigneeField(ent);
  const officer = (af && rec?.data[af.id]) || owner.id;
  out.officer_name = personName(String(officer), lang) || owner.name;
  // The approver is whoever signed this record off, with the job title from their own profile; never the first
  // person of a role by name (issue 739). {{section_head_name}} is the older name for {{approver_name}}.
  const signer = rec ? signedOffBy(rec.id) : null;
  const who = signer ? getUserById(signer.id) : undefined;
  if (signer && who) {
    out.approver_id = signer.id;
    out.approver_name = out.section_head_name = personName(signer.id, lang) || who.name;
    const role = who.roles.map((r) => ROLE_INFO[r]).find(Boolean);
    out.approver_title = (lang === 'ar' ? who.title_ar || who.title : who.title) || (role ? role[lang] : '');
  }
  out.date = longDate(at, lang);
  out.respond_by = longDate(addWorkingDays(at, RESPOND_WORKING_DAYS), lang);
  out.today = at.toISOString().slice(0, 10);
  return out;
}

function recipientOf(to: string | undefined, rec: RecordRow, ent?: EntityDef) {
  const t = to || 'applicant';
  if (t.includes('@')) return { addr: t, name: t };
  const fields = ent?.fields || [];
  if (t === 'applicant' || t === 'citizen' || t === 'customer' || t === 'contact') {
    const email = fields.find((f) => f.type === 'email' && f.id.includes(t));
    const c = contactOf(rec, ent);
    const addr = (email ? String(rec.data[email.id] || '') : '') || c.email || '';
    return { addr: addr || null, name: c.name || addr || t };
  }
  const v = rec.data[t];
  return { addr: v ? String(v) : null, name: v ? String(v) : t };
}

function plainMessage(rec: RecordRow, ent: EntityDef | undefined, name: string, owner: User) {
  const label = ent ? ent.label : { en: 'request', ar: 'طلب' };
  const st = ent?.statusField ? getField(ent, ent.statusField) : undefined;
  const status = (l: Lang) => (st ? formatValue(st, rec.data[st.id], l) : '');
  return {
    en: `Dear ${name},\n\nWe are writing about your ${label.en.toLowerCase()} ${rec.title}.${status('en') ? ` Its current status is “${status('en')}”.` : ''} If you have any questions, reply to this message and quote the reference.\n\n${owner.name}\n${orgName('en')}`,
    ar: `السيد/السيدة ${name}،\n\nنكتب إليكم بشأن ${label.ar || label.en} رقم ${rec.title}.${status('ar') ? ` وحالته الحالية «${status('ar')}».` : ''} لأي استفسار، يُرجى الرد على هذه الرسالة مع ذكر الرقم المرجعي.\n\n${owner.name_ar || owner.name}\n${orgName('ar')}`,
  };
}

/** Composes the message: the template, else the step's own text, else a connected model, else a plain letter. */
async function composeMessage(s: Step, rec: RecordRow, ent: EntityDef | undefined, ctx: StepCtx, name: string) {
  const vars = { en: messageVars(rec, ent, 'en', ctx.owner, ctx.vars), ar: messageVars(rec, ent, 'ar', ctx.owner, ctx.vars) };
  if (s.template) {
    const tpl = getTemplate(s.template);
    if (!tpl) throw new StepError(`The template “${s.template}” is not in the library.`, `النموذج «${s.template}» غير موجود في المكتبة.`);
    const l = applyLetterLessons(s.template, { en: letterText(tpl.en || tpl.ar || '', vars.en, 'en').text, ar: letterText(tpl.ar || tpl.en || '', vars.ar, 'ar').text });
    const n = l.applied.length;
    return {
      subject: `${tpl.title.en} · ${rec.title}`,
      en: l.en,
      ar: l.ar,
      lessons: l.applied,
      source: {
        en: `the template “${tpl.title.en}”${n ? ` and ${n === 1 ? 'a desk lesson' : `${n} desk lessons`}` : ''}`,
        ar: `النموذج «${tpl.title.ar || tpl.title.en}»${n ? ` و${n === 1 ? 'درس من المكتب' : `${n} دروس من المكتب`}` : ''}`,
      },
    };
  }
  const subject = `${ent?.label.en || 'Record'} ${rec.title}`;
  if (s.text) {
    const t = typeof s.text === 'string' ? { en: s.text } : s.text;
    return { subject, en: fill(t.en || t.ar || '', vars.en), ar: fill(t.ar || t.en || '', vars.ar), source: { en: 'the workflow text', ar: 'نص سير العمل' } };
  }
  const base = plainMessage(rec, ent, name, ctx.owner);
  if (!ctx.dry) {
    const { d, info } = pickModel(rec.classification as any);
    if (d && info.kind === 'model') {
      try {
        const facts = Object.entries(vars.en)
          .filter(([k, v]) => v != null && v !== '' && !['id', 'today'].includes(k))
          .map(([k, v]) => `${k}: ${clip(String(v), 200)}`)
          .join('\n');
        const r = await complete(d, {
          messages: [
            { role: 'system', content: `You write short, polite letters for ${orgName('en')}. Return the English letter, then a line with only "---", then the same letter in Modern Standard Arabic. No other text.` },
            { role: 'user', content: `Write to ${name} about ${ent?.label.en || 'their request'} ${rec.title}.\n${facts}` },
          ],
          maxTokens: 900,
        });
        const [en, ar] = r.text.split(/\n-{3,}\n/);
        if (en?.trim() && ar?.trim()) return { subject, en: en.trim(), ar: ar.trim(), source: { en: info.name, ar: info.name } };
      } catch {
        /* the plain letter below is the fallback */
      }
    }
  }
  return { subject, ...base, source: { en: 'a plain letter', ar: 'رسالة عامة' } };
}

// ---- built-in digest (used when no agent answer is available) ------------------------------------
export function digestScope(def: RoutineDef): { module: string; entity: string } | null {
  if (def.trigger.module && def.trigger.entity) return { module: def.trigger.module, entity: def.trigger.entity };
  const desks = deskMap();
  const d = def.desk_id ? desks[def.desk_id] : null;
  return d?.module && d?.entity ? { module: d.module, entity: d.entity } : null;
}

export function builtInDigest(def: RoutineDef, user: User): { en: string; ar: string; count: number; records: { id: string; title: string }[] } {
  const scope = digestScope(def);
  const ent = scope ? entityFor(scope.module, scope.entity) : undefined;
  if (!scope || !ent) throw new StepError('There is no installed list for this workflow to summarise.', 'لا توجد قائمة مثبتة يلخصها سير العمل هذا.');
  const sf = ent.statusField ? getField(ent, ent.statusField) : undefined;
  const open = (sf?.options || []).filter((o) => ['info', 'accent', 'attention'].includes(toneOf(o.id, o.tone)));
  const recs = listRecords(user, { module: scope.module, entity: scope.entity, status: open.length ? open.map((o) => o.id) : null, limit: 2000 });
  const dateField = ent.fields.find((f) => f.type === 'date' && /submit|receiv|open|start/.test(f.id)) || ent.fields.find((f) => f.type === 'date');
  const when = (r: RecordRow) => String((dateField && r.data[dateField.id]) || r.created_at);
  const oldest = [...recs].sort((a, b) => when(a).localeCompare(when(b))).slice(0, 5);
  const today = new Date();
  const counts = (lang: Lang) =>
    open
      .map((o) => ({ o, n: recs.filter((r) => r.status === o.id).length }))
      .filter((x) => x.n)
      .map((x) => `${lang === 'ar' ? x.o.ar || x.o.en : x.o.en}: ${x.n}`)
      .join(lang === 'ar' ? '، ' : ', ');
  const age = (r: RecordRow) => Math.max(0, Math.floor((today.getTime() - Date.parse(when(r))) / DAY));
  const line = (r: RecordRow, lang: Lang) => {
    const sub = subtitleOf(ent, r, lang);
    const st = sf ? formatValue(sf, r.status, lang) : '';
    const n = age(r);
    const ago = lang === 'ar' ? `منذ ${arCount(n, 'day')}` : `${enCount(n, 'day')} old`;
    return `• ${r.title}${sub ? ` · ${sub}` : ''} · ${st} · ${ago}`;
  };
  const plural = ent.plural;
  const en = [
    `${plural.en}: summary for ${longDate(today, 'en')}`,
    '',
    recs.length ? `${recs.length} open. ${counts('en')}.` : `No open ${plural.en.toLowerCase()}.`,
    ...(oldest.length ? ['', 'Oldest open files:', ...oldest.map((r) => line(r, 'en'))] : []),
    '',
    'Built-in summary from the list (no model was used).',
  ].join('\n');
  const ar = [
    `${pick(plural, 'ar')}: ملخص بتاريخ ${longDate(today, 'ar')}`,
    '',
    recs.length ? `عدد المفتوح: ${recs.length}. ${counts('ar')}.` : `لا توجد ${pick(plural, 'ar')} مفتوحة.`,
    ...(oldest.length ? ['', 'أقدم الملفات المفتوحة:', ...oldest.map((r) => line(r, 'ar'))] : []),
    '',
    'ملخص مدمج من القائمة (دون استخدام نموذج).',
  ].join('\n');
  return { en, ar, count: recs.length, records: oldest.map((r) => ({ id: r.id, title: r.title })) };
}

/**
 * Whether what an "Ask Sullam" step writes can reach anyone but the workflow's owner: it is kept on a record, the run
 * is on one, or another step can act on it or tell someone else. Then the step reads only the notes shared with
 * everyone, never the owner's own memory or earlier conversations (#834). A task a person scheduled for themselves
 * (ask, then tell the owner, as schedule_task makes it) still reads theirs.
 */
export function reachesOthers(def: Pick<RoutineDef, 'owner' | 'steps'>, s: Step, onRecord: boolean): boolean {
  if (onRecord || s.write_to) return true;
  const toOwner = (to?: string) => !to || to === 'owner' || to === def.owner;
  return def.steps.some((o) => o !== s && !(o.type === 'wait' || (o.type === 'run_agent' && !o.write_to) || ((o.type === 'notify' || o.type === 'remind') && toOwner(o.to))));
}

function promptFor(s: Step, rec: RecordRow | null, ent: EntityDef | undefined) {
  if (!rec) return s.prompt || '';
  const facts = Object.entries(rec.data)
    .filter(([, v]) => v != null && v !== '')
    .map(([k, v]) => {
      const f = ent ? getField(ent, k) : undefined;
      return `- ${f?.label.en || k}: ${clip(formatValue(f, v, 'en', namer('en')) || String(v), 300)}`;
    })
    .join('\n');
  return `${s.prompt}\n\nRecord: ${ent?.label.en || 'Record'} ${rec.title} (id ${rec.id}, ${rec.module}.${rec.entity}).\n${facts}`;
}

/**
 * The built-in demo model answers with a record summary plus cited library passages. For reply fields the
 * routine turns that into a short letter in the citizen's language, keeping the [n] markers for the officer.
 */
function assembleReply(answer: string, rec: RecordRow): { text: string; cited: number } {
  const lines = answer.split('\n');
  const bullets: string[] = [];
  let inLib = false;
  for (const l of lines) {
    if (/^(from the library:|من المكتبة:)/i.test(l.trim())) {
      inLib = true;
      continue;
    }
    if (inLib && /^\s*[-•]\s+/.test(l)) bullets.push(l.trim().replace(/^[-•]\s+/, '- '));
    else if (inLib && l.trim()) inLib = false;
  }
  const d = rec.data || {};
  const ar = d.language === 'ar';
  const name = (ar ? contactOf(rec).name_ar : contactOf(rec).name).trim();
  const subject = String(d.subject || rec.title).trim();
  const ref = String(d.ref || rec.title).trim();
  const head = ar ? `${name ? `السيد/السيدة ${name} المحترم/ة،` : 'تحية طيبة،'}\n\nشكرًا لتواصلكم بشأن «${subject}».` : `Dear ${name || 'Sir or Madam'},\n\nThank you for your message about “${subject}”.`;
  const body = bullets.length
    ? (ar ? 'استنادًا إلى إرشاداتنا المنشورة:' : 'Based on our published guidance:') + '\n\n' + bullets.join('\n')
    : ar
      ? `استلمنا رسالتكم برقم مرجعي ${ref}، وسيراجعه أحد الموظفين ويرد عليكم في أقرب وقت.`
      : `We have received your message under reference ${ref}. An officer will review it and reply to you shortly.`;
  const close = ar
    ? `لأي استفسار إضافي، يُرجى الرد على هذه الرسالة مع ذكر الرقم المرجعي ${ref}.\n\nمع التحية،\nخدمة المتعاملين\n${orgName('ar')}`
    : `If you need anything further, please reply to this message quoting reference ${ref}.\n\nKind regards,\nCustomer Service\n${orgName('en')}`;
  return { text: `${head}\n\n${body}\n\n${close}`, cited: bullets.length };
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T | 'timeout'> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => resolve('timeout'), ms);
    t.unref?.();
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e) => {
        clearTimeout(t);
        reject(e);
      },
    );
  });
}

const asBi = (v: any): Bi => (v == null ? { en: '' } : typeof v === 'string' ? { en: v, ar: v } : { en: String(v.en ?? ''), ar: String(v.ar ?? v.en ?? '') });

/** Which kind of model the owner's background agent would use (the built-in demo model writes thin summaries). */
function agentModelKind(owner: User, dataClass: string): 'demo' | 'model' | 'none' {
  try {
    return route({ purpose: 'agent', dataClass: dataClass as any, userId: owner.id }).connection.kind === 'demo' ? 'demo' : 'model';
  } catch {
    return 'none';
  }
}

// ---- the steps ----------------------------------------------------------------------------------
/**
 * A failed step's on_fail plan, before the run stops or carries on: set a field on the record and tell the
 * people named ({{error}} in the text is the reason). Returns what was done, for the step's detail line.
 */
export function handleFailure(s: Step, ctx: StepCtx, error: Bi): Bi | null {
  const f = s.on_fail;
  if (!f || ctx.dry) return null;
  const rec = ctx.record ? getRecord(ctx.record.id) || null : null;
  const done: Bi[] = [];
  if (f.set && rec) {
    const value = seriesValue(f.set.value, { ...ctx.vars, ...rec.data, error: error.en, title: rec.title, today: localToday() });
    try {
      updateRecordAs(ctx.actor, rec.id, { [f.set.field]: value }, { note: `Workflow: ${ctx.def.name.en} (after a failed step)` });
      const fd = entityOf(rec) ? getField(entityOf(rec)!, f.set.field) : undefined;
      done.push({ en: `set ${fd ? L(fd.label, 'en') : f.set.field} to ${shown(fd, value, 'en')}`, ar: `عُيّن «${fd ? L(fd.label, 'ar') : f.set.field}» إلى «${shown(fd, value, 'ar')}»` });
    } catch (e) {
      done.push({ en: `could not set ${f.set.field}: ${(e as Error).message}`, ar: `تعذر تعيين ${f.set.field}` });
    }
  }
  if (f.notify) {
    const { users } = recipients(f.notify, ctx, 'owner');
    const ent = entityOf(rec);
    const text = f.text ? asBi(f.text) : { en: '{{error}}', ar: '{{error}}' };
    const vars = { en: messageVars(rec, ent, 'en', ctx.owner, { ...ctx.vars, error }), ar: messageVars(rec, ent, 'ar', ctx.owner, { ...ctx.vars, error }) };
    for (const u of users) {
      const ar = u.locale === 'ar';
      notify(u.id, {
        kind: 'routine',
        title: ar ? `تعذرت خطوة في «${L(ctx.def.name, 'ar')}»${rec ? `: ${rec.title}` : ''}` : `A step in “${ctx.def.name.en}” failed${rec ? `: ${rec.title}` : ''}`,
        body: clip(fill(ar ? text.ar || text.en : text.en, ar ? vars.ar : vars.en), 4000),
        href: rec ? `#/record/${rec.id}` : `#/routines/${ctx.def.id}?run=${ctx.runId}`,
        attention: true,
        data: { routineId: ctx.def.id, runId: ctx.runId, recordId: rec?.id ?? null },
      });
    }
    if (users.length) done.push({ en: `told ${namesOf(users.map((u) => u.id), 'en')}`, ar: `أُبلغ ${namesOf(users.map((u) => u.id), 'ar')}` });
  }
  const carry = f.then === 'continue' ? { en: 'the workflow carried on', ar: 'واصل سير العمل' } : { en: 'the workflow stopped', ar: 'توقف سير العمل' };
  const all = [...done, carry];
  log(ctx, 'routine.failure_handled', `handled a failed step ${ctx.index + 1} (${s.type}): ${all.map((d) => d.en).join('; ')}.`, { step: ctx.index, then: f.then }, rec?.id);
  return { en: `After the failure: ${all.map((d) => d.en).join('; ')}.`, ar: `بعد التعذر: ${all.map((d) => d.ar).join('؛ ')}.` };
}

export async function executeStep(s: Step, ctx: StepCtx): Promise<StepOutcome> {
  const would = (en: string, ar: string, extra: Partial<StepOutcome> = {}): StepOutcome => ({ status: 'would', summary: { en, ar }, ...extra });
  switch (s.type) {
    case 'check': {
      const rec = needRecord(ctx);
      const res = evaluate(s.conditions, rec, entityOf(rec));
      if (!res.passed) {
        const failed = both((l) => res.items.filter((i) => !i.ok).map((i) => `${L(i.text, l)} (${L(i.actual, l)})`).join(l === 'ar' ? '، ' : '; '));
        return { status: 'skipped', stop: true, summary: { en: `Stopped here. Not met: ${failed.en}`, ar: `توقف هنا لعدم تحقق الشرط: ${failed.ar}` }, data: res };
      }
      return { status: 'done', summary: { en: 'Condition met, continuing', ar: 'تحقق الشرط، وتستمر الخطوات' }, data: res };
    }

    case 'set_field': {
      const start = needRecord(ctx);
      let rec = start;
      if (s.target) {
        const via = getField(entityOf(start)!, s.target);
        const linked = via?.type === 'ref' && start.data[s.target] ? getRecord(String(start.data[s.target])) : undefined;
        const vl = (l: Lang) => (via ? L(via.label, l) : s.target!);
        if (!linked) return { status: ctx.dry ? 'would' : 'skipped', summary: { en: `No linked ${vl('en').toLowerCase()}, so nothing to change`, ar: `لا يوجد «${vl('ar')}» مرتبط، فلا شيء يتغير` } };
        rec = linked;
      }
      const ent = entityOf(rec);
      const f = ent ? getField(ent, s.field!) : undefined;
      if (typeof s.value === 'string' && (s.value.includes('{{') || s.value.startsWith('='))) s = { ...s, value: seriesValue(s.value, { ...ctx.vars, ...start.data, title: start.title, record_id: start.id, today: localToday() }) };
      const to = (l: Lang) => shown(f, s.value, l);
      const label = (l: Lang) => (f ? L(f.label, l) : s.field!);
      const from = (l: Lang) => shown(f, rec.data[s.field!], l);
      if (JSON.stringify(rec.data[s.field!] ?? null) === JSON.stringify(s.value ?? null)) return { status: ctx.dry ? 'would' : 'done', summary: { en: `${label('en')} is already ${to('en')}`, ar: `«${label('ar')}» قيمته «${to('ar')}» بالفعل` } };
      if (ctx.dry) {
        if (ent) {
          const { errors } = validate(rec.module, ent, { [s.field!]: s.value }, true, rec.data);
          if (errors.length) throw new StepError(`Would fail: ${errors[0].en}`, `ستفشل: ${errors[0].ar}`);
        }
        return would(`Would set ${label('en')} to ${to('en')} (now ${from('en')})`, `ستعيّن «${label('ar')}» إلى «${to('ar')}» (القيمة الحالية «${from('ar')}»)`);
      }
      updateRecordAs(ctx.actor, rec.id, { [s.field!]: s.value }, { note: `Workflow: ${ctx.def.name.en}` });
      const on = rec.id !== start.id ? { en: ` on ${rec.title}`, ar: ` في ${rec.title}` } : { en: '', ar: '' };
      return { status: 'done', summary: { en: `Set ${label('en')} to ${to('en')}${on.en}`, ar: `عُيّن «${label('ar')}» إلى «${to('ar')}»${on.ar}` }, data: { recordId: rec.id, from: rec.data[s.field!] ?? null, to: s.value } };
    }

    case 'add_note': {
      const rec = needRecord(ctx);
      const t = asBi(s.text);
      const ent = entityOf(rec);
      const en = fill(t.en, messageVars(rec, ent, 'en', ctx.owner, ctx.vars)).trim();
      const ar = fill(t.ar || '', messageVars(rec, ent, 'ar', ctx.owner, ctx.vars)).trim() || null;
      const preview = { body: en, body_ar: ar || undefined };
      if (ctx.dry) return would(`Would add a note to ${rec.title}`, `ستضيف ملاحظة إلى ${rec.title}`, { preview });
      const note = addNoteAs(ctx.actor, rec.id, en, ar);
      return { status: 'done', summary: { en: `Added a note to ${rec.title}`, ar: `أُضيفت ملاحظة إلى ${rec.title}` }, preview, data: { noteId: note.id } };
    }

    case 'draft_message': {
      const rec = needRecord(ctx);
      const ent = entityOf(rec);
      const who = recipientOf(s.to, rec, ent);
      const msg = await composeMessage(s, rec, ent, ctx, who.name);
      const toText = who.addr || who.name;
      const preview = { subject: msg.subject, to: toText, body: msg.en, body_ar: msg.ar };
      if (ctx.dry) return would(`Would draft a message to ${toText} from ${msg.source.en} (not sent)`, `ستصوغ رسالة إلى ${toText} من ${msg.source.ar} (دون إرسال)`, { preview });
      const out = insertOutbox({
        record_id: rec.id,
        module: rec.module,
        tool: `routine:${ctx.def.id}`,
        kind: 'message',
        to_addr: who.addr,
        subject: msg.subject,
        body: msg.en,
        body_ar: msg.ar,
        status: 'draft',
        by: `routine:${ctx.def.id}`,
        by_type: 'system',
        run_id: ctx.runId,
        job_id: null,
        data: { template: s.template || null, routineId: ctx.def.id, ...((msg as any).lessons?.length ? { lessons: (msg as any).lessons } : {}) },
      });
      log(ctx, 'routine.message_drafted', `drafted “${msg.subject}” to ${toText} for review (not sent).`, { outboxId: out.id, template: s.template || null });
      if (s.write_to) updateRecordAs(ctx.actor, rec.id, { [s.write_to]: msg.en }, { note: `Workflow: ${ctx.def.name.en}` });
      return {
        status: 'done',
        summary: { en: `Drafted a message to ${toText} for review. Not sent`, ar: `صيغت رسالة إلى ${toText} بانتظار المراجعة، ولم تُرسل` },
        preview,
        data: { outboxId: out.id },
      };
    }

    case 'approval': {
      const rec = ctx.record ? getRecord(ctx.record.id) || null : null;
      const run = getRun(ctx.runId);
      const makers = dutiesOn(s, rec) ? makersOf(run?.trigger?.by, rec, earlierApprovers(run, ctx.index)) : [];
      let ids = approverIds(s.approvers, ctx.def, rec).filter((id) => !makers.includes(id));
      // Four-eyes: when everyone who could sign already took part, the escalation group signs instead.
      if (!ids.length && makers.length && s.escalate_to) ids = approverIds([s.escalate_to], ctx.def, rec).filter((id) => !makers.includes(id));
      if (!ids.length && makers.length) throw new StepError('The people who could sign this off already took part in it, and nobody may approve their own part. Add another approver or an escalation.', 'من يمكنهم اعتماد هذا الطلب شاركوا فيه أصلًا، ولا يجوز لأحد اعتماد ما شارك فيه. أضف معتمدًا آخر أو جهة تصعيد.');
      if (!ids.length) throw new StepError('Nobody who may see this record was found to sign it off. Check the approvers.', 'لم يُعثر على شخص مخوَّل بالاطلاع على هذا السجل لاعتماده. راجع المعتمدين.');
      const mode = s.mode || 'any';
      const first = mode === 'sequence' ? ids.slice(0, 1) : ids;
      const sla = Number(s.sla_hours) || 0;
      // "Any 2 of 3": never ask for more approvals than there are people to give them.
      const min = mode === 'any' && (s.min || 0) > 1 ? Math.min(s.min!, ids.length) : 0;
      const how = (l: Lang) =>
        min > 1 ? (l === 'ar' ? ` (يكفي اعتماد ${min} منهم)` : ` (any ${min} of them)`) : mode === 'all' ? (l === 'ar' ? ' (موافقة الجميع)' : ' (everyone must approve)') : mode === 'sequence' && ids.length > 1 ? (l === 'ar' ? ' (بالتتابع)' : ' (one after another)') : ids.length > 1 ? (l === 'ar' ? ' (يكفي رد أحدهم)' : ' (any one of them)') : '';
      const within = (l: Lang) => (sla ? (l === 'ar' ? ` خلال ${arCount(sla, 'hour')}` : ` within ${enCount(sla, 'hour')}`) : '');
      if (ctx.dry) return would(`Would ask ${namesOf(ids, 'en')} to sign off${how('en')}${within('en')}`, `ستطلب اعتماد ${namesOf(ids, 'ar')}${how('ar')}${within('ar')}`);
      const at = new Date();
      const due = sla ? new Date(at.getTime() + sla * 3_600_000).toISOString() : null;
      const state: ApprovalState = { approvers: ids, mode, ...(min > 1 ? { min } : {}), level: 0, votes: [], asked_at: at.toISOString(), due_at: due, escalated: null, ...(makers.length ? { makers } : {}) };
      notifyApprovers(first, { def: ctx.def, step: s, rec, runId: ctx.runId, dueAt: due, reason: 'ask' });
      log(ctx, 'routine.signoff_requested', `asked ${namesOf(first, 'en')} to sign off${rec ? ` ${rec.title}` : ''}${due ? ` by ${due}` : ''}.`, { approvers: ids, mode, due_at: due });
      return {
        status: 'waiting',
        hold: !due,
        waitUntil: due || undefined,
        summary: { en: `Waiting for sign-off from ${namesOf(first, 'en')}`, ar: `بانتظار اعتماد ${namesOf(first, 'ar')}` },
        data: state,
      };
    }

    case 'wait': {
      const w = waitFor(s, ctx);
      if (ctx.dry) return would(`Would wait ${duration(w, 'en')}, then continue`, `ستنتظر ${duration(w, 'ar')} ثم تتابع`);
      const until = new Date(Date.now() + waitMs(w));
      return {
        status: 'waiting',
        waitUntil: until.toISOString(),
        summary: { en: `Waiting ${duration(w, 'en')}, until ${longDate(until, 'en')}`, ar: `في الانتظار ${duration(w, 'ar')} حتى ${longDate(until, 'ar')}` },
      };
    }

    case 'remind': {
      const rec = needRecord(ctx);
      const ent = entityOf(rec);
      const still = evaluate(ctx.def.check, rec, ent);
      if (!still.passed) {
        const changed = both((l) => still.items.filter((i) => !i.ok).map((i) => `${L(i.text, l)} (${L(i.actual, l)})`).join(l === 'ar' ? '، ' : '; '));
        return { status: ctx.dry ? 'would' : 'skipped', summary: { en: `No reminder needed: it no longer applies. Not met: ${changed.en}`, ar: `لا حاجة إلى تذكير، فلم يعد الشرط قائمًا: ${changed.ar}` }, data: still };
      }
      const { users, note } = recipients(s.to, ctx, 'assignee');
      if (!users.length) throw new StepError('Nobody who can see this record was found to remind.', 'لم يُعثر على شخص مخوَّل بالاطلاع على هذا السجل لتذكيره.');
      const reason = both((l) => describeConditions(ctx.def.check, toDEntity(ent, ctx.record?.module), l, { money: (n) => money(n, l) }) || (l === 'ar' ? 'ما زال بحاجة إلى متابعة' : 'It still needs attention'));
      const since = Math.max(0, Math.round((Date.now() - Date.parse(ctx.startedAt)) / DAY));
      const ids = users.map((u) => u.id);
      if (ctx.dry) return would(`Would remind ${namesOf(ids, 'en')}`, `ستذكّر ${namesOf(ids, 'ar')}`, { detail: note });
      const extra = asBi(s.text);
      for (const u of users) {
        const ar = u.locale === 'ar';
        notify(u.id, {
          kind: 'routine',
          title: ar ? `تذكير: ${rec.title} ما زال بحاجة إلى متابعة` : `Reminder: ${rec.title} still needs attention`,
          body: ar
            ? `${L(reason, 'ar')}. بدأ سير العمل «${L(ctx.def.name, 'ar')}» ${since ? `قبل ${arCount(since, 'day')}` : 'اليوم'}.${extra.ar ? ` ${extra.ar}` : ''}`
            : `${reason.en}. The workflow “${ctx.def.name.en}” started ${since ? enCount(since, 'day') + ' ago' : 'today'}.${extra.en ? ` ${extra.en}` : ''}`,
          href: `#/record/${rec.id}`,
          attention: true,
          data: { routineId: ctx.def.id, runId: ctx.runId, recordId: rec.id },
        });
      }
      log(ctx, 'routine.reminded', `reminded ${namesOf(ids, 'en')} about ${rec.title}.`, { to: ids });
      return { status: 'done', summary: { en: `Reminded ${namesOf(ids, 'en')}`, ar: `جرى تذكير ${namesOf(ids, 'ar')}` }, detail: note, data: { to: ids } };
    }

    case 'notify': {
      const { users, note } = recipients(s.to, ctx, 'owner');
      if (!users.length) throw new StepError('Nobody was found to notify.', 'لم يُعثر على أحد لإشعاره.');
      const rec = ctx.record ? getRecord(ctx.record.id) || null : null;
      const ent = entityOf(rec);
      const content = s.content ? ctx.vars[s.content] : null;
      const text = content ? asBi(content) : asBi(s.text);
      const vars = { en: messageVars(rec, ent, 'en', ctx.owner, ctx.vars), ar: messageVars(rec, ent, 'ar', ctx.owner, ctx.vars) };
      const title = s.title ? asBi(s.title) : rec ? { en: `${ctx.def.name.en}: ${rec.title}`, ar: `${L(ctx.def.name, 'ar')}: ${rec.title}` } : { en: ctx.def.name.en, ar: L(ctx.def.name, 'ar') };
      const body = { en: fill(text.en || '', vars.en), ar: fill(text.ar || text.en || '', vars.ar) };
      const ids = users.map((u) => u.id);
      const preview = { subject: title.en, to: namesOf(ids, 'en'), body: body.en, body_ar: body.ar };
      if (ctx.dry) return would(`Would notify ${namesOf(ids, 'en')}`, `ستُشعر ${namesOf(ids, 'ar')}`, { preview, detail: note });
      const kind = s.content === 'digest' || content?.digest ? 'digest' : 'routine';
      for (const u of users) {
        const ar = u.locale === 'ar';
        notify(u.id, {
          kind,
          title: fill(ar ? title.ar || title.en : title.en, ar ? vars.ar : vars.en),
          body: clip(plainNote(ar ? body.ar || body.en : body.en), 4000),
          href: rec ? `#/record/${rec.id}` : `#/routines/${ctx.def.id}?run=${ctx.runId}`,
          attention: kind !== 'digest',
          data: { routineId: ctx.def.id, runId: ctx.runId, recordId: rec?.id ?? null },
        });
      }
      log(ctx, 'routine.notified', `notified ${namesOf(ids, 'en')}${s.content ? ` with the ${s.content}` : ''}.`, { to: ids, kind });
      return { status: 'done', summary: { en: `Notified ${namesOf(ids, 'en')}`, ar: `جرى إشعار ${namesOf(ids, 'ar')}` }, preview, detail: note, data: { to: ids } };
    }

    case 'run_agent': {
      const rec = ctx.record ? getRecord(ctx.record.id) || null : null;
      const ent = entityOf(rec);
      const short = clip(s.prompt || '', 90);
      // A summary of the list stands in for Sullam only when the workflow has a list; otherwise Sullam answers itself.
      const listed = !!ctx.def.trigger.module && !!ctx.def.trigger.entity;
      const digestFallback = (why: Bi): StepOutcome => {
        const d = builtInDigest(ctx.def, ctx.owner);
        return {
          status: ctx.dry ? 'would' : 'done',
          summary: ctx.dry ? { en: `Would prepare the summary (${d.count} open)`, ar: `ستُعدّ الملخص (المفتوح: ${d.count})` } : { en: `Prepared the built-in summary (${d.count} open)`, ar: `أُعدّ الملخص المدمج (المفتوح: ${d.count})` },
          detail: why,
          preview: { body: d.en, body_ar: d.ar },
          vars: { [s.output!]: { en: d.en, ar: d.ar, digest: true } },
          data: { builtIn: true, records: d.records },
        };
      };
      if (ctx.dry) {
        if (s.output && listed) return digestFallback({ en: `Live runs ask Sullam: “${short}”. The dry run shows the built-in summary instead.`, ar: `في التشغيل الفعلي يُكلَّف سُلّم: «${short}». ويعرض التشغيل التجريبي الملخص المدمج بدلًا من ذلك.` });
        return would(`Would ask Sullam in the background: “${short}”`, `ستكلّف سُلّم في الخلفية: «${short}»`, { detail: { en: `Runs with ${ctx.owner.name}'s access, at the “suggest” level at most.`, ar: `يعمل بصلاحيات ${ctx.owner.name_ar || ctx.owner.name} وبمستوى «الاقتراح» كحد أقصى.` } });
      }
      if (rec && classRank(rec.classification) > classRank(ctx.owner.clearance)) throw new StepError('The workflow owner is not cleared for this record.', 'مالك سير العمل غير مخوَّل بالاطلاع على هذا السجل.');
      // Summaries: with only the demo model connected, the list-based summary reads better than a model answer.
      if (s.output && listed && !s.write_to && !s.always && agentModelKind(ctx.owner, 'internal') !== 'model')
        return digestFallback({ en: 'Only the built-in demo model is connected, so the summary was built from the list. Connect a model for a written briefing.', ar: 'النموذج التجريبي المدمج هو المتصل فقط، لذا أُعدّ الملخص من القائمة مباشرة. اربط نموذجًا للحصول على إحاطة مكتوبة.' });
      // What the request carries from outside: a record's fields (a person's question, what a connected system
      // sent in), and what the conversation that set the step up had read. Named by the record's id, not its title.
      const outside = [...(s.outside || []), ...(rec ? [`the record ${rec.id} (${ent?.label.en || rec.entity})`] : [])];
      let job: StartedJob;
      try {
        job = await startJob({
          title: `${ctx.def.name.en}${rec ? `: ${rec.title}` : ''}`,
          prompt: promptFor(s, rec, ent),
          userId: ctx.owner.id,
          deskId: ctx.def.desk_id,
          origin: 'routine',
          background: true,
          ...(outside.length ? { outside } : {}),
          // Answer only: the reading tools and nothing else, unless the step says the work may change things.
          mandate: {
            rung: 'suggest',
            maxMinutes: 10,
            ...(reachesOthers(ctx.def, s, !!rec) ? { forOthers: true } : {}),
            note: s.may_change ? `Workflow “${ctx.def.name.en}”: each change waits for approval.` : `Workflow “${ctx.def.name.en}”: answer only; the workflow saves the result.`,
            ...(s.may_change ? {} : { tools: listTools((t) => t.risk === 'read').map((t) => t.name) }),
          },
          // The run waits for this answer to save it; after a restart that run is gone, so the job stops too.
          ...(s.output || s.write_to ? { onRestart: 'stop' as const } : {}),
        });
      } catch (e) {
        if (s.output && listed) return digestFallback({ en: `Sullam could not start (${(e as Error).message}), so the built-in summary was used.`, ar: 'تعذر تشغيل سُلّم، فاستُخدم الملخص المدمج.' });
        throw new StepError(`Sullam could not start: ${(e as Error).message}`, 'تعذر تشغيل سُلّم.');
      }
      log(ctx, 'routine.job_started', `asked Sullam in the background: “${short}”.`, { jobId: job.jobId }, rec?.id);
      if (!s.output && !s.write_to) return { status: 'done', summary: { en: 'Started Sullam in the background', ar: 'بدأ سُلّم العمل في الخلفية' }, data: { jobId: job.jobId, threadId: job.threadId } };
      const res = await withTimeout(job.done, 10 * 60_000);
      const text = res !== 'timeout' && res.status === 'done' ? res.text.trim() : '';
      if (!text) {
        const why = res === 'timeout' ? 'did not finish within 10 minutes' : `ended as “${res.status}”`;
        if (s.output && listed) return { ...digestFallback({ en: `Sullam ${why}, so the built-in summary was used.`, ar: 'لم يُكمل سُلّم العمل، فاستُخدم الملخص المدمج.' }), data: { jobId: job.jobId, builtIn: true } };
        throw new StepError(`Sullam ${why}. Open the job to see why.`, 'لم يُكمل سُلّم العمل. افتح المهمة لمعرفة السبب.');
      }
      let saved = text;
      let assembled: { text: string; cited: number } | null = null;
      if (s.write_to && rec && /reply|response|letter|message/.test(s.write_to) && agentModelKind(ctx.owner, rec.classification) === 'demo') {
        assembled = assembleReply(text, rec);
        saved = assembled.text;
      }
      if (s.write_to && rec) updateRecordAs({ ...ctx.actor, jobId: job.jobId }, rec.id, { [s.write_to]: saved }, { note: `Workflow: ${ctx.def.name.en}` });
      const f = s.write_to && ent ? getField(ent, s.write_to) : undefined;
      return {
        status: 'done',
        summary: f ? { en: `Sullam answered; saved in ${f.label.en}`, ar: `أجاب سُلّم، وحُفظت الإجابة في «${L(f.label, 'ar')}»` } : { en: 'Sullam answered', ar: 'أجاب سُلّم' },
        detail: assembled
          ? { en: `Built-in demo model: the reply was assembled from ${assembled.cited} cited passage(s). Connect a model for a written reply.`, ar: `النموذج التجريبي المدمج: جُمع الرد من ${assembled.cited} مقتطف/مقتطفات موثقة. اربط نموذجًا للحصول على رد مكتوب.` }
          : undefined,
        preview: { body: saved },
        vars: s.output ? { [s.output]: { en: text, ar: text, digest: s.output === 'digest' } } : undefined,
        data: { jobId: job.jobId, threadId: job.threadId },
      };
    }

    case 'create_record': {
      const m = manifestFor(s.module!);
      const e = m ? getEntity(m, s.entity!) : undefined;
      if (!m || !e) throw new StepError('The list for the new record is not installed.', 'القائمة المطلوبة للسجل الجديد غير مثبتة.');
      const rec = ctx.record ? getRecord(ctx.record.id) || null : null;
      const raw: Record<string, any> = { ...ctx.vars, ...(rec?.data || {}), title: rec?.title || '', record_id: rec?.id || '', today: localToday() };
      const data = Object.fromEntries(Object.entries(s.data || {}).map(([k, v]) => [k, seriesValue(v, raw)]));
      const { errors } = validate(m.id, e, data, false);
      if (errors.length) throw new StepError(`The new ${e.label.en.toLowerCase()} is not valid: ${errors[0].en}`, `السجل الجديد غير صالح: ${errors[0].ar}`);
      if (ctx.dry) return would(`Would create ${/^[aeiou]/i.test(e.label.en) ? 'an' : 'a'} ${e.label.en.toLowerCase()}`, `ستُنشئ سجلًا جديدًا في «${pick(e.plural, 'ar')}»`, { preview: { body: JSON.stringify(data, null, 2) } });
      const created = createRecordAs(ctx.actor, m.id, e.id, data, { note: `Workflow: ${ctx.def.name.en}` });
      // output: later steps read the new record as {{name.id}}, {{name.title}} or {{name.<field>}}.
      const vars = s.output ? { [s.output]: { id: created.id, title: created.title, ...(getRecord(created.id)?.data || data) } } : undefined;
      return { status: 'done', summary: { en: `Created ${e.label.en.toLowerCase()} ${created.title}`, ar: `أُنشئ السجل ${created.title} في «${pick(e.plural, 'ar')}»` }, data: { recordId: created.id }, vars };
    }

    case 'create_series': {
      const rec = needRecord(ctx);
      const m = manifestFor(s.module!);
      const e = m ? getEntity(m, s.entity!) : undefined;
      const lf = e ? getField(e, s.link!) : undefined;
      if (!m || !e) throw new StepError('The list for the schedule is not installed.', 'القائمة المطلوبة للجدول غير مثبتة.');
      if (lf?.type !== 'ref') throw new StepError(`“${s.link}” is not a link field on ${e.plural.en.toLowerCase()}.`, `«${s.link}» ليس حقل ربط.`);
      const plural = (l: Lang) => L(e.plural, l);
      const existing = listRecords(null, { module: m.id, entity: e.id, where: { [s.link!]: rec.id }, limit: 500 });
      if (existing.length) return { status: ctx.dry ? 'would' : 'skipped', summary: { en: `${rec.title} already has ${existing.length} ${plural('en').toLowerCase()}, so none were added`, ar: `لدى ${rec.title} ${existing.length} من «${plural('ar')}» بالفعل، فلم يُضف شيء` } };
      const base: Record<string, any> = { ...ctx.vars, ...rec.data, id: rec.id, title: rec.title, record_id: rec.id, today: localToday() };
      const count = Math.round(Number(seriesValue(s.count, base)));
      if (!(count > 0 && count <= 240)) throw new StepError(`The schedule needs between 1 and 240 ${plural('en').toLowerCase()}; it worked out as “${seriesValue(s.count, base) ?? 'empty'}”.`, 'يجب أن يكون عدد بنود الجدول بين 1 و240.');
      const first = String(seriesValue(s.start || '{{today}}', base) || '');
      if (!/^\d{4}-\d{2}-\d{2}/.test(first)) throw new StepError(`The schedule needs a start date; “${s.start}” is empty on ${rec.title}.`, 'يحتاج الجدول إلى تاريخ بدء.');
      const rows = Array.from({ length: count }, (_, i) => {
        const vars = { ...base, parent: base, n: i + 1, count, due: addMonths(first.slice(0, 10), i * (s.every_months || 1)) };
        const data: Record<string, any> = Object.fromEntries(Object.entries(s.data || {}).map(([k, v]) => [k, seriesValue(v, vars)]));
        data[s.link!] = rec.id;
        return data;
      });
      for (const [i, d] of rows.entries()) {
        const { errors } = validate(m.id, e, d, false);
        if (errors.length) throw new StepError(`Item ${i + 1} of the schedule is not valid: ${errors[0].en}`, `البند ${i + 1} من الجدول غير صالح: ${errors[0].ar}`);
      }
      const dates = rows.map((r) => Object.values(r).find((v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v))).filter(Boolean) as string[];
      const span = dates.length ? { en: `, ${longDate(new Date(dates[0]), 'en')} to ${longDate(new Date(dates[dates.length - 1]), 'en')}`, ar: `، من ${longDate(new Date(dates[0]), 'ar')} إلى ${longDate(new Date(dates[dates.length - 1]), 'ar')}` } : { en: '', ar: '' };
      const preview = { body: rows.slice(0, 3).map((r) => JSON.stringify(r)).join('\n') + (rows.length > 3 ? `\n… ${rows.length - 3} more` : '') };
      if (ctx.dry) return would(`Would create ${count} ${plural('en').toLowerCase()} for ${rec.title}${span.en}`, `ستُنشئ ${count} من «${plural('ar')}» لـ ${rec.title}${span.ar}`, { preview });
      const ids = rows.map((d) => createRecordAs(ctx.actor, m.id, e.id, d, { note: `Workflow: ${ctx.def.name.en}` }).id);
      log(ctx, 'routine.series_created', `created ${count} ${plural('en').toLowerCase()} for ${rec.title}${span.en}.`, { count, ids: ids.slice(0, 50) }, rec.id);
      return { status: 'done', summary: { en: `Created ${count} ${plural('en').toLowerCase()}${span.en}`, ar: `أُنشئ ${count} من «${plural('ar')}»${span.ar}` }, preview, data: { count, recordIds: ids } };
    }

    case 'update_related': {
      const rec = needRecord(ctx);
      const m = manifestFor(s.module || rec.module);
      const e = m ? getEntity(m, s.entity!) : undefined;
      if (!m || !e) throw new StepError('The linked list is not installed.', 'القائمة المرتبطة غير مثبتة.');
      const plural = (l: Lang) => L(e.plural, l).toLowerCase();
      const vars = { ...ctx.vars, ...rec.data, title: rec.title, record_id: rec.id, today: localToday() };
      const data: Record<string, any> = Object.fromEntries(Object.entries(s.data || {}).map(([k, v]) => [k, seriesValue(v, vars)]));
      const { errors } = validate(m.id, e, data, true);
      if (errors.length) throw new StepError(`The new values are not valid: ${errors[0].en}`, `القيم الجديدة غير صالحة: ${errors[0].ar}`);
      const linked = listRecords(null, { module: m.id, entity: e.id, where: { [s.link!]: rec.id }, limit: 500 });
      const picked = linked.filter((r) => evaluate(s.conditions, r, e).passed);
      const todo = picked.filter((r) => Object.entries(data).some(([k, v]) => JSON.stringify(r.data[k] ?? null) !== JSON.stringify(v ?? null)));
      const changes = (l: Lang) => Object.entries(data).map(([k, v]) => { const f = getField(e, k); return `${f ? L(f.label, l) : k} → ${shown(f, v, l)}`; }).join(l === 'ar' ? '، ' : ', ');
      const names = todo.slice(0, 6).map((r) => r.title).join(', ') + (todo.length > 6 ? ` … ${todo.length - 6} more` : '');
      if (!todo.length) return { status: ctx.dry ? 'would' : 'skipped', summary: { en: picked.length ? `All ${picked.length} matching ${plural('en')} already have ${changes('en')}` : `No linked ${plural('en')} match, so nothing changed`, ar: picked.length ? `كل السجلات المطابقة (${picked.length}) لديها هذه القيم بالفعل` : `لا توجد سجلات مرتبطة مطابقة في «${plural('ar')}»، فلم يتغير شيء` } };
      if (ctx.dry) return would(`Would update ${todo.length} of ${linked.length} linked ${plural('en')}: ${changes('en')}`, `ستحدّث ${todo.length} من ${linked.length} في «${plural('ar')}»: ${changes('ar')}`, { preview: { body: names } });
      const ids: string[] = [];
      for (const r of todo) ids.push(updateRecordAs(ctx.actor, r.id, data, { note: `Workflow: ${ctx.def.name.en}` }).record.id);
      log(ctx, 'routine.related_updated', `updated ${todo.length} linked ${plural('en')} of ${rec.title} (${changes('en')}).`, { count: todo.length, ids: ids.slice(0, 50), set: data }, rec.id);
      return { status: 'done', summary: { en: `Updated ${todo.length} linked ${plural('en')}: ${changes('en')}`, ar: `حُدّث ${todo.length} من «${plural('ar')}»: ${changes('ar')}` }, preview: { body: names }, data: { count: todo.length, recordIds: ids } };
    }

    case 'call_system': {
      const rec = ctx.record ? getRecord(ctx.record.id) || null : null;
      const def = getConnector(s.connector!);
      const op = def?.operations.find((o) => o.id === s.operation);
      if (!def || !op) throw new StepError(`“${s.connector} · ${s.operation}” is not a connected system here.`, 'النظام المطلوب غير مرتبط في هذا التثبيت.');
      const name = (l: Lang) => `${L(def.name, l)} · ${L(op.name, l)}`;
      const sim = { en: def.mode === 'simulate' ? ' (simulated)' : '', ar: def.mode === 'simulate' ? ' (محاكاة)' : '' };
      const held = def.mode === 'live' && rec ? recordHeld(rec.classification, def.maxClass, def.name) : null;
      if (ctx.dry) return would(`Would call ${name('en')}${sim.en}${rec ? ` for ${rec.title}` : ''}${held ? ' (it would be held)' : ''}`, `ستستدعي ${name('ar')}${sim.ar}${rec ? ` لـ ${rec.title}` : ''}${held ? ' (وسيُحجز الطلب)' : ''}`, held ? { detail: held } : undefined);
      let res: Awaited<ReturnType<typeof callOperation>>;
      try {
        const vars = { ...ctx.vars, ...(rec?.data || {}), title: rec?.title, record_id: rec?.id, today: localToday() };
        const input = s.input ? Object.fromEntries(Object.entries(s.input).map(([k, v]) => [k, seriesValue(v, vars)])) : undefined;
        // An operation without its own record (a GL journal) is still logged on the record the workflow runs on.
        res = await callOperation(ctx.actor, def.id, op.id, { record: rec?.id ?? null, ...(input ? { input } : {}) });
      } catch (e) {
        throw new StepError(`${name('en')}: ${(e as Error).message}`, `${name('ar')}: ${(e as { ar?: string }).ar || 'تعذر الاستدعاء.'}`);
      }
      if (!res.ok) throw new StepError(`${name('en')} failed: ${res.error}`, `فشل ${name('ar')}: ${res.error}`);
      const saved = res.saved.length ? { en: `; saved ${res.saved.join(', ')}`, ar: `؛ حُفظ ${res.saved.join('، ')}` } : { en: '', ar: '' };
      // output: later steps read the answer as {{name.path}} (a note, a message, a field value or a formula).
      const kept = s.output ? { en: ` and kept the answer as “${s.output}”`, ar: ` واحتُفظ بالرد باسم «${s.output}»` } : { en: '', ar: '' };
      return { status: 'done', summary: { en: `Called ${name('en')}${sim.en}${saved.en}${kept.en}`, ar: `جرى استدعاء ${name('ar')}${sim.ar}${saved.ar}${kept.ar}` }, preview: { body: JSON.stringify(res.response, null, 2).slice(0, 2000) }, data: { callId: res.callId, ms: res.ms, saved: res.saved }, vars: s.output ? { [s.output]: res.response } : undefined };
    }

    case 'webhook': {
      const rec = ctx.record ? getRecord(ctx.record.id) || null : null;
      const method = s.method || 'POST';
      const payload = {
        routine: ctx.def.id,
        run: ctx.runId,
        at: new Date().toISOString(),
        record: rec ? { id: rec.id, module: rec.module, entity: rec.entity, title: rec.title, status: rec.status, data: rec.data } : null,
      };
      const body = JSON.stringify(payload, null, 2);
      const eg = egressCheck(s.url);
      const allowed = getSetting<boolean>('routines.webhooks.allowEgress', false);
      const host = eg.host || s.url || '';
      const preview = { subject: `${method} ${s.url}`, to: host, body };
      // The same rule as a connected system (server/policy.ts): a workflow's web call carries Internal at most.
      let why: Bi | null = rec ? recordHeld(rec.classification, 'internal', { en: 'web calls', ar: 'استدعاءات الويب' }) : null;
      if (!why && !allowed) why = { en: 'Outbound web calls are turned off for workflows on this installation, so the request was only recorded.', ar: 'استدعاءات الويب الصادرة متوقفة للإجراءات في هذا التثبيت، لذا سُجّل الطلب فقط.' };
      else if (!why && !eg.ok) why = { en: eg.reason, ar: 'العنوان خارج نطاق الشبكة المسموح به لهذا التثبيت.' };
      if (ctx.dry) return would(`Would send ${method} to ${host}${why ? ' (it would be held)' : ''}`, `سترسل ${method} إلى ${host}${why ? ' (وسيُحجز الطلب)' : ''}`, { preview, detail: why });
      if (why) {
        log(ctx, 'routine.webhook_held', `held a ${method} to ${host}: ${why.en}`, { url: s.url, method, request: payload });
        return { status: 'skipped', summary: { en: `Held: the ${method} to ${host} was not sent`, ar: `حُجز الطلب: لم يُرسل ${method} إلى ${host}` }, detail: why, preview };
      }
      const res = await egressFetch(String(s.url), { method, headers: { 'content-type': 'application/json', 'x-sullam-routine': ctx.def.id }, body, signal: AbortSignal.timeout(10_000) }).catch((e) => {
        throw new StepError(`Could not reach ${host}: ${(e as Error).message}`, `تعذر الوصول إلى ${host}.`);
      });
      log(ctx, 'routine.webhook_sent', `sent a ${method} to ${host} (HTTP ${res.status}).`, { url: s.url, method, status: res.status });
      if (!res.ok) throw new StepError(`${host} answered HTTP ${res.status}.`, `ردّ ${host} برمز HTTP ${res.status}.`);
      return { status: 'done', summary: { en: `Sent ${method} to ${host} (HTTP ${res.status})`, ar: `أُرسل ${method} إلى ${host} (HTTP ${res.status})` }, preview };
    }
  }
  throw new StepError(`Unknown step type “${(s as Step).type}”.`, 'نوع خطوة غير معروف.');
}
