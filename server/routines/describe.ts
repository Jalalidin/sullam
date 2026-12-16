// Plain-language sentences for routines, in English and Arabic: "When an application is added",
// "Site plan is missing", "Draft “Request for a Missing Site Plan” to the applicant → Wait 5 days".
// Pure TypeScript with no Node imports: the server and the web editor both use it.
import { cronDays, DEFAULT_WEEKEND, daysText, workingDaysCron, workingWeekText } from '../workweek.ts';
import type { Bi, Condition, Step, Trigger } from './types.ts';

export type Lang = 'en' | 'ar';

export interface DField {
  id: string;
  type: string;
  label: Bi;
  options?: { id: string; en: string; ar?: string }[];
  module?: string; // ref fields: the list they point to
  entity?: string;
}
export interface DEntity {
  label: Bi;
  plural: Bi;
  statusField?: string | null;
  fields: DField[];
  link?: (refField: string) => DEntity | undefined; // the list a ref field points to, for "contract.fine" conditions
}
export interface DescribeCtx {
  entity(module?: string, entity?: string): DEntity | undefined;
  person?(id: string): Bi | undefined;
  template?(id: string): Bi | undefined;
  system?(connector: string, operation: string): { system: Bi; operation: Bi; mode: 'simulate' | 'live' } | undefined;
  group?(id: string): Bi | undefined; // pack.yaml groups: how a group reads in a sentence
  weekend?: number[]; // the working calendar's weekend (0 = Sunday), for "every working day"
}

const L = (b: Bi | string | undefined | null, lang: Lang) => (b == null ? '' : typeof b === 'string' ? b : lang === 'ar' ? b.ar || b.en : b.en);
export const both = (fn: (lang: Lang) => string): Bi => ({ en: fn('en'), ar: fn('ar') });
/** "{{fee_aed}}" reads as "[Fee]" in a sentence; the run fills in the real value. */
function labelled(text: string, ent: DEntity | undefined, lang: Lang) {
  return String(text || '').replace(/\{\{\s*([\w.]+)\s*\}\}/g, (m, id) => {
    const f = fieldOf(ent, id);
    return f ? `[${L(f.label, lang)}]` : id === 'title' || id === 'ref' ? (lang === 'ar' ? '[المرجع]' : '[Reference]') : m;
  });
}

const short = (s: string, n = 70) => {
  const t = String(s || '').replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n - 1).trimEnd() + '…' : t;
};
const lower = (s: string) => (s && !/^[A-Z]{2,}/.test(s) ? s.charAt(0).toLowerCase() + s.slice(1) : s);
const article = (s: string) => (/^[aeiou]/i.test(s) ? `an ${s}` : `a ${s}`);

// Arabic counted nouns: 1 → singular, 2 → dual, 3–10 → plural, 11+ → singular accusative.
const AR_UNITS: Record<string, [string, string, string, string]> = {
  day: ['يوم واحد', 'يومين', 'أيام', 'يومًا'],
  hour: ['ساعة واحدة', 'ساعتين', 'ساعات', 'ساعة'],
  minute: ['دقيقة واحدة', 'دقيقتين', 'دقائق', 'دقيقة'],
  record: ['سجل واحد', 'سجلين', 'سجلات', 'سجلًا'],
};
export function arCount(n: number, unit: keyof typeof AR_UNITS | string) {
  const u = AR_UNITS[unit] || AR_UNITS.day;
  if (n === 1) return u[0];
  if (n === 2) return u[1];
  if (n >= 3 && n <= 10) return `${n} ${u[2]}`;
  return `${n} ${u[3]}`;
}
export function enCount(n: number, unit: string) {
  return `${n} ${unit}${n === 1 ? '' : 's'}`;
}
export function duration(s: Pick<Step, 'days' | 'hours' | 'minutes' | 'working_days'>, lang: Lang) {
  const ar = lang === 'ar';
  // A resolved wait keeps working_days only to say it that way; its days already include them.
  if (Number(s.working_days) > 0) {
    const n = Number(s.working_days);
    return ar ? (n === 1 ? 'يوم عمل واحد' : n === 2 ? 'يومي عمل' : `${n} أيام عمل`) : `${n} working day${n === 1 ? '' : 's'}`;
  }
  const parts: string[] = [];
  for (const [k, unit] of [
    ['working_days', 'working day'],
    ['days', 'day'],
    ['hours', 'hour'],
    ['minutes', 'minute'],
  ] as const) {
    const v = s[k];
    const ref = typeof v === 'string' && /\{\{/.test(v) ? v.replace(/[{}\s]/g, '') : '';
    if (ref) parts.push(ar ? `المدة المحددة في «${ref}»` : `the ${unit}s in ${ref.replace(/_/g, ' ')}`);
    else if (k !== 'working_days' && Number(v) > 0) parts.push(ar ? arCount(Number(v), unit as 'day' | 'hour' | 'minute') : enCount(Number(v), unit as 'day' | 'hour' | 'minute'));
  }
  return parts.join(ar ? ' و' : ' and ') || (ar ? 'لحظة' : 'a moment');
}
export const waitMs = (s: Pick<Step, 'days' | 'hours' | 'minutes'>) => ((Number(s.days) || 0) * 86400 + (Number(s.hours) || 0) * 3600 + (Number(s.minutes) || 0) * 60) * 1000;

// ---- schedules -------------------------------------------------------------------------------
const DAYS_EN = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const DAYS_AR = ['أحد', 'اثنين', 'ثلاثاء', 'أربعاء', 'خميس', 'جمعة', 'سبت'];
const pad = (n: string | number) => String(n).padStart(2, '0');

export function cronValid(cron: string | undefined) {
  const p = String(cron || '').trim().split(/\s+/);
  return p.length === 5 && p.every((x) => /^[\d*\/,\-]+$/.test(x));
}

/** A cron day-of-week field as days 0–6 ("1-5", "0-4", "5,6", "MON-FRI"), or null when it cannot be read. */
function cronDowDays(dow: string): number[] | null {
  const names = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
  const v = dow.toUpperCase().replace(/[A-Z]{3}/g, (n) => String(names.indexOf(n)));
  if (!/^[0-7](-[0-7])?(,[0-7](-[0-7])?)*$/.test(v)) return null;
  const out = new Set<number>();
  for (const part of v.split(',')) {
    const [a, b = a] = part.split('-').map(Number);
    if (b < a) return null;
    for (let d = a; d <= b; d++) out.add(d % 7);
  }
  return [...out].sort((x, y) => x - y);
}

/** A schedule in words. `weekend` is the working calendar's (Saturday and Sunday unless the pack says otherwise). */
export function describeCron(cron: string | undefined, lang: Lang, weekend: number[] = DEFAULT_WEEKEND): string {
  const raw = String(cron || '').trim();
  const p = raw.split(/\s+/);
  const fallback = lang === 'ar' ? `وفق الجدول «${raw}»` : `On the schedule “${raw}”`;
  if (p.length !== 5) return fallback;
  const [m, h, dom, mon, dow] = p;
  const num = (x: string) => /^\d+$/.test(x);
  const every = m.match(/^\*\/(\d+)$/);
  if (every && h === '*' && dom === '*' && mon === '*' && dow === '*') {
    const n = Number(every[1]);
    return lang === 'ar' ? `كل ${arCount(n, 'minute')}`.replace('كل دقيقة واحدة', 'كل دقيقة') : `Every ${n} minutes`;
  }
  if (num(m) && h === '*' && dom === '*' && mon === '*' && dow === '*') return lang === 'ar' ? `كل ساعة عند الدقيقة ${pad(m)}` : `Every hour at :${pad(m)}`;
  if (!num(m) || !num(h) || mon !== '*') return fallback;
  const at = `${pad(h)}:${pad(m)}`;
  if (dom === '*' && dow === '*') return lang === 'ar' ? `كل يوم الساعة ${at}` : `Every day at ${at}`;
  const days = dom === '*' ? cronDowDays(dow) : null;
  if (days?.length === 7) return lang === 'ar' ? `كل يوم الساعة ${at}` : `Every day at ${at}`;
  if (days && cronDays(days) === workingDaysCron(weekend)) {
    return lang === 'ar' ? `كل يوم عمل (${workingWeekText('ar', weekend)}) الساعة ${at}` : `Every working day (${workingWeekText('en', weekend)}) at ${at}`;
  }
  // A run of days that is not the working week, such as Monday to Friday where the weekend is Friday and Saturday.
  if (days && dow.includes('-') && days.length > 2 && days.every((d, i) => i === 0 || d === days[i - 1] + 1)) {
    return lang === 'ar' ? `كل يوم ${daysText(days, 'ar')} الساعة ${at}` : `Every ${daysText(days, 'en')} at ${at}`;
  }
  if (days) {
    if (lang === 'ar') return `كل ${days.length === 1 ? 'يوم ' : ''}${days.map((d) => DAYS_AR[d]).join(' و')} الساعة ${at}`;
    const names = days.map((d) => DAYS_EN[d]);
    return `Every ${names.length > 1 ? names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1] : names[0]} at ${at}`;
  }
  if (num(dom) && dow === '*') return lang === 'ar' ? `في اليوم ${dom} من كل شهر الساعة ${at}` : `On day ${dom} of every month at ${at}`;
  return fallback;
}

// ---- triggers --------------------------------------------------------------------------------
/** Fields every record has; checks can read them (e.g. "added more than 5 days ago"). */
export const PSEUDO_FIELDS: DField[] = [
  { id: 'created_at', type: 'datetime', label: { en: 'Date added', ar: 'تاريخ الإضافة' } },
  { id: 'updated_at', type: 'datetime', label: { en: 'Last change', ar: 'تاريخ آخر تعديل' } },
];
function fieldOf(ent: DEntity | undefined, id: string | undefined): DField | undefined {
  const own = ent?.fields.find((f) => f.id === id) || PSEUDO_FIELDS.find((f) => f.id === id);
  if (own || !id?.includes('.') || !ent) return own;
  // A field on a linked record: "contract.returned_cheque_fine" reads as "Contract › Returned cheque fine".
  const [head, ...rest] = id.split('.');
  const hf = ent.fields.find((f) => f.id === head && f.type === 'ref');
  const tail = hf ? fieldOf(ent.link?.(head), rest.join('.')) : undefined;
  return hf && tail ? { ...tail, id, label: { en: `${L(hf.label, 'en')} › ${L(tail.label, 'en')}`, ar: `${L(hf.label, 'ar')} › ${L(tail.label, 'ar')}` } } : undefined;
}
function optLabel(f: DField | undefined, v: any, lang: Lang) {
  const o = f?.options?.find((x) => x.id === v);
  return o ? (lang === 'ar' ? o.ar || o.en : o.en) : String(v ?? '');
}
function entLabel(ent: DEntity | undefined, lang: Lang) {
  if (!ent) return lang === 'ar' ? 'سجل' : 'record';
  return lang === 'ar' ? L(ent.label, 'ar') : lower(L(ent.label, 'en'));
}

export function describeTrigger(t: Trigger | undefined, ctx: DescribeCtx, lang: Lang): string {
  if (!t) return '';
  const ar = lang === 'ar';
  switch (t.type) {
    case 'schedule': {
      const when = describeCron(t.cron, lang, ctx.weekend);
      if (!t.each) return when;
      const ent = ctx.entity(t.module, t.entity);
      return ar ? `${when}، لكل ${entLabel(ent, lang)} ينطبق عليه الشرط` : `${when}, for each ${entLabel(ent, lang)} that qualifies`;
    }
    case 'webhook':
      return ar ? 'عند استدعاء عنوان الويب الخاص بسير العمل هذا من نظام آخر' : "When another system calls this workflow's web address";
    case 'manual':
      return ar ? 'عند تشغيله يدويًا' : 'When someone runs it';
    default: {
      const ent = ctx.entity(t.module, t.entity);
      const name = entLabel(ent, lang);
      if (t.on === 'status_changed') {
        const sf = fieldOf(ent, ent?.statusField || 'status');
        if (t.to) return ar ? `عند انتقال ${name} إلى «${optLabel(sf, t.to, 'ar')}»` : `When ${article(name)} moves to ${optLabel(sf, t.to, 'en')}`;
        return ar ? `عند تغيّر حالة ${name}` : `When ${article(name)} changes status`;
      }
      if (t.on === 'updated') {
        const f = fieldOf(ent, t.field);
        if (f && t.to) return ar ? `عند تعيين «${L(f.label, 'ar')}» في ${name} إلى «${optLabel(f, t.to, 'ar')}»` : `When “${L(f.label, 'en')}” on ${article(name)} is set to ${optLabel(f, t.to, 'en')}`;
        if (f) return ar ? `عند تغيير «${L(f.label, 'ar')}» في ${name}` : `When “${L(f.label, 'en')}” changes on ${article(name)}`;
        return ar ? `عند تحديث ${name}` : `When ${article(name)} is updated`;
      }
      return ar ? `عند إضافة ${name}` : `When ${article(name)} is added`;
    }
  }
}

// ---- conditions ------------------------------------------------------------------------------
const isFalse = (v: any) => v === false || v === 'false' || v === 0 || v === 'no';
const isTrue = (v: any) => v === true || v === 'true' || v === 1 || v === 'yes';

export function describeCondition(c: Condition, ent: DEntity | undefined, lang: Lang, fmt?: { money?: (n: number) => string }): string {
  const ar = lang === 'ar';
  const f = fieldOf(ent, c.field);
  const label = f ? L(f.label, lang) : c.field;
  const val = (v: any) => (f?.type === 'money' && fmt?.money ? fmt.money(Number(v)) : f?.type === 'user' || f?.type === 'person' ? v : optLabel(f, v, lang));
  if (f?.type === 'boolean' && (c.op === 'eq' || c.op === 'neq')) {
    const negative = (c.op === 'eq' && isFalse(c.value)) || (c.op === 'neq' && isTrue(c.value));
    const enAttached = /\s+attached$/i.test(L(f.label, 'en'));
    if (ar) {
      const a = L(f.label, 'ar');
      if (/مرفق/.test(a)) return negative ? a.replace(/مرفق(ة)?/, 'غير مرفق$1') : a;
      return `${a}: ${negative ? 'لا' : 'نعم'}`;
    }
    if (enAttached) {
      const base = L(f.label, 'en').replace(/\s+attached$/i, '');
      return negative ? `${base} is missing` : `${base} is attached`;
    }
    return `${label}: ${negative ? 'no' : 'yes'}`;
  }
  switch (c.op) {
    case 'eq':
      return ar ? `${label}: ${val(c.value)}` : `${label} is ${val(c.value)}`;
    case 'neq':
      return ar ? `${label}: أي قيمة عدا «${val(c.value)}»` : `${label} is not ${val(c.value)}`;
    case 'empty':
      return ar ? `حقل «${label}» فارغ` : `${label} is empty`;
    case 'not_empty':
      return ar ? `حقل «${label}» مُعبّأ` : `${label} is filled in`;
    case 'gt':
      return ar ? `${label} أكبر من ${val(c.value)}` : `${label} is more than ${val(c.value)}`;
    case 'lt':
      return ar ? `${label} أقل من ${val(c.value)}` : `${label} is less than ${val(c.value)}`;
    case 'contains':
      return ar ? `يرد في «${label}» النص «${c.value}»` : `${label} contains “${c.value}”`;
    case 'starts_with':
      return ar ? `يبدأ «${label}» بـ«${c.value}»` : `${label} starts with “${c.value}”`;
    case 'not_in': {
      const vals = (Array.isArray(c.value) ? c.value : String(c.value || '').split(',')).map((v: any) => val(String(v).trim()));
      if (ar) return `${label}: ليس ${vals.join(' ولا ')}`;
      return `${label} is not ${vals.length > 1 ? vals.slice(0, -1).join(', ') + ' or ' + vals[vals.length - 1] : vals[0]}`;
    }
    case 'in': {
      const vals = (Array.isArray(c.value) ? c.value : String(c.value || '').split(',')).map((v: any) => val(String(v).trim()));
      if (ar) return `${label}: ${vals.join(' أو ')}`;
      return `${label} is ${vals.length > 1 ? vals.slice(0, -1).join(', ') + ' or ' + vals[vals.length - 1] : vals[0]}`;
    }
    case 'within_days':
      return ar ? `${label} خلال ${arCount(Number(c.value) || 0, 'day')}` : `${label} is within ${enCount(Number(c.value) || 0, 'day')}`;
    case 'older_than_days':
      return ar ? `مضى على «${label}» أكثر من ${arCount(Number(c.value) || 0, 'day')}` : `${label} was more than ${enCount(Number(c.value) || 0, 'day')} ago`;
    default:
      return `${label} ${c.op} ${c.value ?? ''}`;
  }
}

export function describeConditions(list: Condition[] | undefined, ent: DEntity | undefined, lang: Lang, fmt?: { money?: (n: number) => string }) {
  const parts = (list || []).map((c) => describeCondition(c, ent, lang, fmt));
  return parts.join(lang === 'ar' ? '، و' : ', and ');
}

// ---- steps -----------------------------------------------------------------------------------
const ROLE_PLURAL: Record<string, Bi> = {
  section_head: { en: 'section heads', ar: 'رؤساء الأقسام' },
  director: { en: 'the director', ar: 'المدير' },
  officer: { en: 'officers', ar: 'الموظفين' },
  desk_owner: { en: 'desk owners', ar: 'مالكي المكاتب' },
  admin: { en: 'platform admins', ar: 'مسؤولي المنصة' },
  auditor: { en: 'auditors', ar: 'المدققين' },
  security_admin: { en: 'security admins', ar: 'مسؤولي الأمن' },
};

export function describeTarget(to: string | undefined, ctx: DescribeCtx, lang: Lang, fallback: 'assignee' | 'owner' = 'assignee'): string {
  const ar = lang === 'ar';
  const list = (to || '').split(',').map((x) => x.trim()).filter(Boolean);
  if (list.length > 1) {
    const names = list.map((x) => describeTarget(x, ctx, lang, fallback));
    return ar ? names.join(' و') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
  }
  const t = list[0] || fallback;
  if (t === 'assignee') return ar ? 'الموظف المكلَّف' : 'the assigned officer';
  if (t === 'owner') return ar ? 'مالك سير العمل' : 'the workflow owner';
  if (t.startsWith('role:')) return L(ROLE_PLURAL[t.slice(5)], lang) || (ar ? `أصحاب دور ${t.slice(5)}` : `everyone with the ${t.slice(5)} role`);
  if (t.startsWith('group:')) return L(ctx.group?.(t.slice(6)), lang) || (ar ? `مجموعة ${t.slice(6)}` : `the ${t.slice(6)} group`);
  const p = ctx.person?.(t.replace(/^user:/, ''));
  return p ? L(p, lang) : t;
}

function recipient(to: string | undefined, ent: DEntity | undefined, lang: Lang) {
  const ar = lang === 'ar';
  if (!to || to === 'applicant') return ar ? 'مقدم الطلب' : 'the applicant';
  if (to === 'citizen') return ar ? 'المتعامل' : 'the citizen';
  if (to === 'customer') return ar ? 'العميل' : 'the customer';
  if (to === 'contact') return ar ? 'جهة الاتصال المسجلة' : 'the contact on file';
  const f = fieldOf(ent, to);
  if (!f) return to;
  // "Investor email" → "the investor", «بريد المستثمر» → «المستثمر».
  if (f.type === 'email') {
    const who = ar ? (f.label.ar || '').replace(/^(?:البريد الإلكتروني|البريد الالكتروني|بريد)\s*(?:لـ?)?/, '').trim() : f.label.en.replace(/\s*e-?mail(?: address)?\s*$/i, '').trim().toLowerCase();
    if (who) return ar ? who : `the ${who}`;
  }
  return L(f.label, lang);
}

const VAR_AR: Record<string, string> = { digest: 'الملخص', summary: 'الملخص', answer: 'الإجابة', report: 'التقرير' };

const MODE_TEXT: Record<string, Bi> = {
  any: { en: 'any one of them', ar: 'يكفي رد أحدهم' },
  all: { en: 'everyone must approve', ar: 'موافقة الجميع' },
  sequence: { en: 'one after another', ar: 'بالتتابع' },
};

/** Four-eyes is on when the step says so, and by default when the step reads a money field. */
export function approvalRuleOn(s: Step, ent?: { fields?: { id: string; type: string }[] }): boolean {
  if (s.type !== 'approval') return false;
  if (s.maker_checker === false) return false;
  if (s.maker_checker === true) return true;
  const fields = ent?.fields || [];
  const ids = new Set<string>([...(s.show || []), ...(s.when || []).map((c) => c.field)]);
  if (!s.show?.length) for (const f of fields) if (f.type === 'money') ids.add(f.id);
  return [...ids].some((id) => fields.some((f) => f.id === id && f.type === 'money'));
}

/** "Ask the section heads to sign off within 8 hours, then pass it to …" */
export function describeApproval(s: Step, ctx: DescribeCtx, lang: Lang, ent?: DEntity): string {
  const ar = lang === 'ar';
  const list = s.approvers || [];
  const parts = list.map((t) => describeTarget(t, ctx, lang, 'owner'));
  // "then" only when they answer in turn; otherwise "A, B and C" (everyone, or any N) or "A, B or C" (any one).
  const last = s.mode === 'sequence' ? (ar ? ' ثم ' : ' then ') : s.mode === 'any' && !((s.min || 0) > 1) ? (ar ? ' أو ' : ' or ') : ar ? ' و' : ' and ';
  const who = s.mode === 'sequence' ? parts.join(last) : parts.length > 1 ? `${parts.slice(0, -1).join(ar ? '، ' : ', ')}${last}${parts[parts.length - 1]}` : parts.join('');
  const many = list.length > 1 || list.some((t) => t.startsWith('role:') || t.startsWith('group:'));
  const quorum = s.mode === 'any' && (s.min || 0) > 1 ? (ar ? `يكفي اعتماد ${s.min} منهم` : `any ${s.min} of them`) : '';
  const how = quorum ? ` (${quorum})` : many && s.mode && (s.mode !== 'sequence' || list.length > 1) ? ` (${L(MODE_TEXT[s.mode], lang)})` : '';
  const sla = Number(s.sla_hours) || 0;
  const within = sla ? (ar ? ` خلال ${arCount(sla, 'hour')}` : ` within ${enCount(sla, 'hour')}`) : '';
  const esc = s.escalate_to ? (ar ? `، وإن تأخر يُحال إلى ${describeTarget(s.escalate_to, ctx, 'ar', 'owner')}` : `; if late, pass it to ${describeTarget(s.escalate_to, ctx, 'en', 'owner')}`) : '';
  const mc = approvalRuleOn(s, ent) ? (ar ? '، على ألا يعتمده من رفعه أو سُمّي فيه أو غيّر المبلغ أو بيانات الحساب أو اعتمد خطوة سابقة' : ', never by someone who raised it, is named on it, changed the amount or the bank details, or signed an earlier step') : '';
  return ar ? `طلب اعتماد ${who}${how}${mc}${within}${esc}` : `Ask ${who} to sign off${how}${mc}${within}${esc}`;
}

export function describeStep(s: Step, ctx: DescribeCtx, trigger: Trigger | undefined, lang: Lang, fmt?: { money?: (n: number) => string }): string {
  const base = describeStepOnly(s, ctx, trigger, lang, fmt) + describeExtras(s, ctx, trigger, lang);
  if (!s.when?.length) return base;
  const cond = describeConditions(s.when, ctx.entity(trigger?.module, trigger?.entity), lang, fmt);
  return lang === 'ar' ? `إذا ${cond}: ${base}` : `If ${lower(cond)}: ${lower(base)}`;
}

/** The kept answer (output) and the failure plan (on_fail), added to the step's sentence. */
function describeExtras(s: Step, ctx: DescribeCtx, trigger: Trigger | undefined, lang: Lang): string {
  const ar = lang === 'ar';
  let out = '';
  if (s.type === 'call_system' && s.output) out += ar ? `، مع الاحتفاظ بالرد باسم «${s.output}»` : `, keeping the answer as “${s.output}”`;
  if (s.type === 'create_record' && s.output) out += ar ? `، باسم «${s.output}»` : `, known as “${s.output}”`;
  const f = s.on_fail;
  if (!f) return out;
  const parts: string[] = [];
  if (f.notify) parts.push(ar ? `إبلاغ ${describeTarget(f.notify, ctx, lang, 'owner')}` : `tell ${describeTarget(f.notify, ctx, lang, 'owner')}`);
  if (f.set) {
    const fd = fieldOf(ctx.entity(trigger?.module, trigger?.entity), f.set.field);
    const v = fd?.type === 'boolean' ? (isTrue(f.set.value) ? (ar ? 'نعم' : 'yes') : ar ? 'لا' : 'no') : optLabel(fd, f.set.value, lang);
    const name = fd ? L(fd.label, lang) : f.set.field;
    parts.push(ar ? `تعيين «${name}» إلى «${v}»` : `set ${name} to ${v}`);
  }
  parts.push(f.then === 'continue' ? (ar ? 'ثم المتابعة' : 'carry on') : ar ? 'ثم إيقاف سير العمل' : 'stop the workflow');
  return out + (ar ? `. وعند التعذر: ${parts.join('، ')}` : `. If it fails: ${parts.join(', ')}`);
}

function describeStepOnly(s: Step, ctx: DescribeCtx, trigger: Trigger | undefined, lang: Lang, fmt?: { money?: (n: number) => string }): string {
  if (s.label && L(s.label, lang)) return L(s.label, lang);
  const ar = lang === 'ar';
  const ent = ctx.entity(trigger?.module, trigger?.entity);
  switch (s.type) {
    case 'approval':
      return describeApproval(s, ctx, lang, ent);
    case 'check':
      return ar ? `المتابعة فقط إذا: ${describeConditions(s.conditions, ent, lang, fmt)}` : `Continue only if ${lower(describeConditions(s.conditions, ent, lang, fmt))}`;
    case 'set_field': {
      const via = s.target ? fieldOf(ent, s.target) : undefined;
      const te = via ? ctx.entity(via.module || trigger?.module, via.entity) : undefined;
      const f = fieldOf(s.target ? te : ent, s.field);
      const raw = s.value === '{{today}}' ? (ar ? 'تاريخ اليوم' : "today's date") : null;
      const v = raw || (f?.type === 'boolean' ? (isTrue(s.value) ? (ar ? 'نعم' : 'yes') : ar ? 'لا' : 'no') : optLabel(f, s.value, lang));
      const name = f ? L(f.label, lang) : s.field;
      if (s.target) return ar ? `تعيين «${name}» في ${via ? `«${L(via.label, 'ar')}»` : 'السجل المرتبط'} إلى «${v}»` : `Set ${name} on the linked ${via ? lower(L(via.label, 'en')) : 'record'} to ${v}`;
      return ar ? `تعيين «${name}» إلى «${v}»` : `Set ${name} to ${v}`;
    }
    case 'add_note':
      return ar ? `إضافة ملاحظة: «${short(labelled(L(s.text as any, 'ar'), ent, 'ar'), 60)}»` : `Add a note: “${short(labelled(L(s.text as any, 'en'), ent, 'en'), 60)}”`;
    case 'draft_message': {
      const who = recipient(s.to, ent, lang);
      const tpl = s.template ? L(ctx.template?.(s.template), lang) || s.template : '';
      if (tpl) return ar ? `صياغة «${tpl}» إلى ${who}` : `Draft “${tpl}” to ${who}`;
      return ar ? `صياغة رسالة إلى ${who}` : `Draft a message to ${who}`;
    }
    case 'wait':
      return ar ? `الانتظار ${duration(s, 'ar')}` : `Wait ${duration(s, 'en')}`;
    case 'remind':
      return ar ? `تذكير ${describeTarget(s.to, ctx, 'ar')} إن ظل الشرط قائمًا` : `Remind ${describeTarget(s.to, ctx, 'en')} if it still applies`;
    case 'notify': {
      const who = describeTarget(s.to, ctx, lang, 'owner');
      if (s.content) return ar ? `إشعار ${who} ${VAR_AR[s.content] ? `ب${VAR_AR[s.content]}` : `بـ«${s.content}»`}` : `Notify ${who} with the ${s.content}`;
      return ar ? `إشعار ${who}` : `Notify ${who}`;
    }
    case 'run_agent': {
      const f = fieldOf(ent, s.write_to);
      const tail = f ? (ar ? ` ← حفظ النتيجة في «${L(f.label, 'ar')}»` : ` → save in ${L(f.label, 'en')}`) : s.output ? (ar ? ` ← الاحتفاظ بها باسم «${VAR_AR[s.output] || s.output}»` : ` → keep as the ${s.output}`) : '';
      // Quoting an English-only prompt inside an Arabic sentence breaks the text direction.
      if (ar && !/[\u0600-\u06FF]/.test(s.prompt || '')) return `تكليف سُلّم بمهمة تعليماتها مكتوبة بالإنجليزية${tail}`;
      return ar ? `تكليف سُلّم: «${short(s.prompt || '', 60)}»${tail}` : `Ask Sullam: “${short(s.prompt || '', 60)}”${tail}`;
    }
    case 'create_record': {
      const e2 = ctx.entity(s.module, s.entity);
      return ar ? `إنشاء ${e2 ? L(e2.label, 'ar') : 'سجل'} جديد` : `Create ${article(e2 ? lower(L(e2.label, 'en')) : 'record')}`;
    }
    case 'create_series': {
      const e2 = ctx.entity(s.module, s.entity);
      const what = e2 ? L(e2.plural, lang) : ar ? 'سجلات' : 'records';
      const n = typeof s.count === 'number' ? String(s.count) : labelled(String(s.count || ''), ent, lang);
      const every = (s.every_months || 1) === 1 ? (ar ? 'شهريًا' : 'monthly') : (s.every_months || 1) === 12 ? (ar ? 'سنويًا' : 'yearly') : ar ? `كل ${s.every_months} أشهر` : `every ${s.every_months} months`;
      return ar ? `إنشاء جدول ${what} (${n}، ${every})` : `Create the ${lower(what)} schedule (${n}, ${every})`;
    }
    case 'update_related': {
      const e2 = ctx.entity(s.module || trigger?.module, s.entity);
      const what = e2 ? L(e2.plural, lang) : ar ? 'السجلات المرتبطة' : 'linked records';
      const sets = Object.entries(s.data || {})
        .map(([k, v]) => {
          const f = fieldOf(e2, k);
          const shownV = typeof v === 'string' && v.includes('{{') ? labelled(v, ent, lang) : f?.type === 'boolean' ? (isTrue(v) ? (ar ? 'نعم' : 'yes') : ar ? 'لا' : 'no') : optLabel(f, v, lang);
          return `${f ? L(f.label, lang) : k} → ${shownV}`;
        })
        .join(ar ? '، ' : ', ');
      const which = s.conditions?.length ? (ar ? ` (${describeConditions(s.conditions, e2, 'ar')})` : ` where ${describeConditions(s.conditions, e2, 'en')}`) : '';
      return ar ? `تحديث «${what}» المرتبطة${which}: ${sets}` : `Update the linked ${lower(what)}${which}: ${sets}`;
    }
    case 'call_system': {
      const sys = ctx.system?.(s.connector || '', s.operation || '');
      const label = sys ? `${L(sys.system, lang)} · ${L(sys.operation, lang)}` : `${s.connector} · ${s.operation}`;
      const sim = sys?.mode === 'simulate' ? (ar ? ' (محاكاة)' : ' (simulated)') : '';
      return ar ? `استدعاء ${label}${sim}` : `Call ${label}${sim}`;
    }
    case 'webhook': {
      let host = s.url || '';
      try {
        host = new URL(String(s.url)).host;
      } catch {
        /* keep as typed */
      }
      return ar ? `إرسال البيانات إلى ${host || 'عنوان خارجي'} (خارج الجهة)` : `Send the data to ${host || 'an outside address'} (outside the organisation)`;
    }
    default:
      return s.type;
  }
}

export function describeChain(steps: Step[], ctx: DescribeCtx, trigger: Trigger | undefined, lang: Lang) {
  return steps.map((s) => describeStep(s, ctx, trigger, lang)).join(lang === 'ar' ? ' ← ' : ' → ');
}
