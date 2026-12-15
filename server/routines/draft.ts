// "Describe a routine" → a draft definition a person reviews. A connected model writes JSON; with the
// built-in demo model (or none) English and Arabic keyword rules find the list, the trigger, the check
// and the steps, in the order the description mentions them.
import { workingWeek } from '../calendar.ts';
import { TIME_ZONE } from '../resident/when.ts';
import { orgName } from '../modules/contact.ts';
import { getSetting } from '../db.ts';
import { complete } from '../providers/router.ts';
import { installedModules } from '../modules/registry.ts';
import { pickModel, type ModelInfo } from '../modules/builder.ts';
import type { DataClass } from '../config.ts';
import type { EntityDef, FieldDef, Manifest } from '../modules/manifest.ts';
import { describeConditions, describeStep, describeTrigger, type DEntity } from './describe.ts';
import { lint, normalizeConditions, normalizeSteps, normalizeTrigger, serverCtx } from './define.ts';
import { listTemplates } from './templates.ts';
import { deskMap } from './store.ts';
import { money } from './steps.ts';
import type { Bi, Condition, Step, Trigger } from './types.ts';

export interface RoutineDraft {
  def: { name: Bi; description: Bi; desk_id: string | null; trigger: Trigger; check: Condition[]; steps: Step[] };
  sentences: { trigger: Bi; check: Bi | null; steps: Bi[] };
  model: ModelInfo;
  notes: Bi[];
}

const AR = /[؀-ۿ]/;
const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/[ً-ْـ]/g, '') // Arabic diacritics and tatweel
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي');

/** Position of the first match of any pattern, or -1. */
function at(text: string, patterns: (RegExp | string)[]) {
  let best = -1;
  for (const p of patterns) {
    const i = typeof p === 'string' ? text.indexOf(norm(p)) : text.search(p);
    if (i >= 0 && (best < 0 || i < best)) best = i;
  }
  return best;
}

// ---- clauses --------------------------------------------------------------------------------------
// "When a cheque bounces, draft the notice and tell the section head": the first clause names the
// list and the event, and conditions come from it or from an "if …" clause, never from the actions.
// A comma or full stop inside a number ("AED 5,000", "Section 4.2") does not end a clause.
const CLAUSE = /[,.](?=\s|$)|[،;؛]|\bthen\b|\sثم\s/;
function clauses(text: string) {
  const parts = text.split(CLAUSE);
  const first = parts[0] || '';
  const conds = parts.slice(1).filter((p) => /^\s*(?:and\s+)?(?:only\s+)?(?:if|unless|provided|as long as)\b|^\s*و?(?:اذا|ان كان|في حال|شرط)/.test(p));
  return { first, end: first.length, cond: [first, ...conds].join(' , ') };
}

// ---- which list ----------------------------------------------------------------------------------
function findEntity(text: string, first = ''): { m: Manifest; e: EntityDef } | null {
  let best: { m: Manifest; e: EntityDef; score: number } | null = null;
  for (const mod of installedModules()) {
    for (const e of mod.manifest.entities) {
      const words = [e.label.en, e.plural.en, e.label.ar, e.plural.ar, e.id, ...(e.keywords || [])].filter(Boolean).map((w) => norm(String(w)));
      let score = 0;
      for (const w of words) {
        const stem = w.replace(/(ies|s)$/, '');
        // A word in the first clause counts three times: "When a cheque bounces … to the investor" is about cheques.
        if (stem.length >= 3 && text.includes(stem)) score += (w.length >= 6 ? 3 : 2) * (first.includes(stem) ? 3 : 1);
      }
      if (text.includes(norm(mod.manifest.name.en)) || (mod.manifest.name.ar && text.includes(norm(mod.manifest.name.ar)))) score += 1;
      if (score && (!best || score > best.score)) best = { m: mod.manifest, e, score };
    }
  }
  return best ? { m: best.m, e: best.e } : null;
}

// Option words too common to mean anything without their field ("missing", "valid", "new"…).
const GENERIC = new Set(['missing', 'valid', 'expired', 'pass', 'fail', 'none', 'other', 'new', 'yes', 'no', 'email', 'phone', 'portal', 'open', 'closed', 'done', 'low', 'high', 'medium']);

function optionIn(text: string, f: FieldDef | undefined, after = 0, strict = false) {
  const fieldNamed = !!f && [f.label.en, f.label.ar || ''].map(norm).some((w) => w.length >= 3 && text.includes(w));
  let best: { id: string; i: number } | null = null;
  for (const o of f?.options || []) {
    // "In review" also matches "under review" and "being reviewed" style wording.
    const variants = [o.en, o.ar, o.id.replace(/_/g, ' ')].flatMap((l) => {
      const m = l && norm(l).match(/^(?:in|under|being) (.+)$/);
      return m ? [l, `in ${m[1]}`, `under ${m[1]}`, `being ${m[1]}`] : [l];
    });
    for (const label of variants) {
      if (!label || label.length < 3) continue;
      if (strict && !fieldNamed && (GENERIC.has(norm(label)) || (!label.includes(' ') && label.length < 4) || /^(غير|لا|جديد)/.test(norm(label)))) continue;
      const i = text.indexOf(norm(label), after);
      if (i >= 0 && (!best || i < best.i)) best = { id: o.id, i };
    }
  }
  return best;
}

/** "bounces", "is approved", "يرتجع": a status named in the first clause, as the option or its verb form. */
function statusIn(clause: string, f: FieldDef | undefined) {
  const direct = optionIn(clause, f, 0, true);
  if (direct) return direct;
  let best: { id: string; i: number } | null = null;
  for (const o of f?.options || []) {
    const stems: RegExp[] = [];
    for (const l of [o.en, o.id.replace(/_/g, ' ')]) {
      const w = norm(l || '');
      const stem = w.replace(/(?:ed|d)$/, '');
      if (!w.includes(' ') && stem.length >= 4 && stem !== w && !GENERIC.has(w)) stems.push(new RegExp(`\\b${stem}\\w*`));
    }
    // Arabic participles: "مرتجع" (returned) matches "يرتجع" and "ارتجع".
    const ar = norm(o.ar || '');
    if (/^م\S{4,}$/.test(ar)) stems.push(new RegExp(ar.slice(1)));
    for (const re of stems) {
      const i = clause.search(re);
      if (i >= 0 && (!best || i < best.i)) best = { id: o.id, i };
    }
  }
  return best;
}

// ---- numbers and durations ------------------------------------------------------------------------
const WORDS: Record<string, number> = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, ten: 10, fourteen: 14, thirty: 30 };
const num = (s: string) => (/^\d+$/.test(s) ? Number(s) : WORDS[s] ?? 1);

function findWait(text: string): { i: number; days?: number; hours?: number } | null {
  const en = text.match(/\b(?:wait|after|give (?:it|them))\s+(?:for\s+)?(\d+|a|an|one|two|three|four|five|six|seven|ten|fourteen|thirty)\s*(?:working\s+)?(day|week|hour)s?/);
  if (en) {
    const n = num(en[1]);
    return { i: en.index!, ...(en[2] === 'hour' ? { hours: n } : { days: en[2] === 'week' ? n * 7 : n }) };
  }
  const ar = text.match(/(?:انتظر|انتظار|بعد|امهل)\s*(?:مده\s*)?(\d+)?\s*(يومين|اسبوعين|ايام|يوما|يوم|اسبوع|اسابيع|ساعات|ساعه)/);
  if (ar) {
    const n = ar[1] ? Number(ar[1]) : 1;
    const unit = ar[2];
    if (/ساع/.test(unit)) return { i: ar.index!, hours: n };
    if (unit === 'يومين') return { i: ar.index!, days: 2 };
    if (unit === 'اسبوعين') return { i: ar.index!, days: 14 };
    return { i: ar.index!, days: /اسبوع|اسابيع/.test(unit) ? n * 7 : n };
  }
  return null;
}

// ---- schedules ------------------------------------------------------------------------------------
// Arabic day names also appear without the article ("كل يوم أحد"); JS \b does not work with Arabic.
const DOW: [RegExp, number][] = [
  [/sunday|الاحد|يوم احد/, 0],
  [/monday|الاثنين|يوم اثنين/, 1],
  [/tuesday|الثلاثاء|يوم ثلاثاء/, 2],
  [/wednesday|الاربعاء|يوم اربعاء/, 3],
  [/thursday|الخميس|يوم خميس/, 4],
  [/friday|الجمعه|يوم جمعه/, 5],
  [/saturday|السبت|يوم سبت/, 6],
];

export function findSchedule(text: string): string | null {
  const recurring = /\bevery\b|\beach (?:day|week|month|morning|monday|sunday)|\bdaily\b|\bweekly\b|\bmonthly\b|كل يوم|كل اسبوع|كل شهر|يوميا|اسبوعيا|شهريا|اسبوعي|يومي|شهري|كل صباح|صباح كل/;
  if (!recurring.test(text)) return null;
  let h = 7;
  let m = 0;
  const t = text.match(/\bat\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/) || text.match(/الساعه\s*(\d{1,2})(?::(\d{2}))?\s*(صباحا|مساء)?/);
  if (t) {
    h = Number(t[1]) % 24;
    m = t[2] ? Number(t[2]) : 0;
    if ((t[3] === 'pm' || t[3] === 'مساء') && h < 12) h += 12;
  }
  const days = DOW.filter(([re]) => re.test(text)).map(([, d]) => d);
  if (/working day|weekday|business day|ايام العمل|يوم عمل/.test(text)) return `${m} ${h} * * ${workingWeek().cron}`;
  if (days.length) return `${m} ${h} * * ${days.join(',')}`;
  if (/monthly|every month|كل شهر|شهري/.test(text)) return `${m} ${h} 1 * *`;
  if (/weekly|every week|كل اسبوع|اسبوعي/.test(text)) return `${m} ${h} * * ${workingWeek().first}`;
  return `${m} ${h} * * *`;
}

// ---- people ---------------------------------------------------------------------------------------
function findTarget(text: string, from: number, deskGroup: string | null): string | null {
  const tail = text.slice(from, from + 120);
  // The first person named after the verb wins, so "the section head, or the director if late" asks the section head.
  const sh = tail.search(/section head|head of section|manager|رئيس القسم|رئيسه القسم|رؤساء الاقسام/);
  const dir = tail.search(/\bdirector\b|المدير|مدير الاداره/);
  if (dir >= 0 && (sh < 0 || dir < sh)) return 'role:director';
  if (sh >= 0) return 'role:section_head';
  if (/officer|assignee|assigned|case worker|الموظف|المكلف/.test(tail)) return 'assignee';
  if (/\badmins?\b|مسؤول المنصه/.test(tail)) return 'role:admin';
  if ((/\bteam\b|\bdesk\b|الفريق|المكتب/.test(tail)) && deskGroup) return `group:${deskGroup}`;
  if (/\bme\b|\bowner\b|المالك/.test(tail)) return 'owner';
  return null;
}

/** The desk whose inbox shows this list, else the first desk on its module. */
function deskFor(module: string | undefined, entity?: string): string | null {
  const desks = Object.entries(deskMap()).filter(([, d]) => d?.module === module);
  return (entity && desks.find(([, d]) => d?.entity === entity)?.[0]) || desks[0]?.[0] || null;
}

/** Who a drafted letter goes to: the person the description names, as the list's email field when it has one. */
function recipientFor(text: string, e: EntityDef | undefined) {
  if (/citizen|متعامل/.test(text)) return 'citizen';
  if (/applicant|مقدم الطلب/.test(text)) return 'applicant';
  for (const f of (e?.fields || []).filter((x) => x.type === 'email')) {
    const who = [f.label.en.replace(/\s*e-?mail(?: address)?\s*/i, ' '), (f.label.ar || '').replace(/(?:البريد الالكتروني|البريد الإلكتروني|بريد)\s*/, '')]
      .map((w) => norm(w).trim().replace(/^ال/, ''))
      .filter((w) => w.length >= 3);
    if (who.some((w) => text.includes(w.replace(/s$/, '')))) return f.id;
  }
  if (/customer|tenant|عميل|مستاجر/.test(text)) return 'customer';
  const c = e?.contact?.email && e.fields.find((f) => f.id === e.contact!.email);
  return c ? c.id : e?.contact?.email ? 'contact' : 'applicant';
}

// Words that say nothing about which template is meant.
const TPL_STOP = new Set(['letter', 'letters', 'template', 'message', 'email', 'draft', 'with', 'from', 'your', 'this', 'that', 'for', 'and', 'the', 'خطاب', 'رساله', 'نموذج', 'مسوده']);
const words = (s: string) => norm(s).split(/[^a-z0-9\u0600-\u06ff]+/).filter((w) => w.length >= 4 && !TPL_STOP.has(w));
/** The template whose title and id share the most words with what to draft (twice) and the rest of the description. */
function pickTemplate(text: string, from: number) {
  const span = text.slice(from, from + 80);
  let best: { id: string; score: number } | null = null;
  for (const t of listTemplates()) {
    const ws = new Set([...words(t.title.en), ...words(t.title.ar || ''), ...words(t.id.replace(/-/g, ' '))]);
    let score = 0;
    for (const w of ws) {
      const stem = w.replace(/(?:ies|es|s)$/, '');
      if (stem.length < 4) continue;
      if (span.includes(stem)) score += 2;
      else if (text.includes(stem)) score += 1;
    }
    // One generic word ("request", "notice") is not enough to pick a letter.
    if (score >= 3 && (!best || score > best.score)) best = { id: t.id, score };
  }
  return best ? { id: best.id } : null;
}

// ---- the rules ------------------------------------------------------------------------------------
export function draftByRules(input: string): Omit<RoutineDraft, 'model' | 'sentences'> {
  const raw = String(input || '').trim();
  const text = norm(raw);
  const notes: Bi[] = [];
  const cl = clauses(text);
  const found = findEntity(text, cl.first);
  const e = found?.e;
  const module = found?.m.id;
  const desk = deskFor(module, e?.id);
  const sf = e?.statusField ? e.fields.find((f) => f.id === e.statusField) : undefined;

  // When
  let trigger: any;
  const cron = findSchedule(text);
  // Arabic allows words between the verb and "إلى": "ينتقل طلب الترخيص إلى …".
  const toMatch = text.match(/(?:moves? to|changes? to|is set to|becomes|is marked(?: as)?|goes to|(?:تنتقل|ينتقل|تتحول|يتحول)[^،.]{0,30}?الي|تصبح|يصبح)\s*/);
  if (cron) trigger = { type: 'schedule', cron, ...(e ? { module, entity: e.id } : {}) };
  else if (/webhook|another system|external system|api call|نظام اخر|نظام خارجي/.test(text)) trigger = { type: 'webhook', ...(e ? { module, entity: e.id } : {}) };
  else if (e && toMatch) {
    const o = optionIn(text, sf, toMatch.index! + toMatch[0].length - 1);
    trigger = { type: 'event', module, entity: e.id, on: 'status_changed', ...(o ? { to: o.id } : {}) };
  } else if (e && /^\s*(?:when|whenever|once|as soon as|if|عندما|عند|حين|اذا|متي)/.test(cl.first) && statusIn(cl.first, sf)) {
    trigger = { type: 'event', module, entity: e.id, on: 'status_changed', to: statusIn(cl.first, sf)!.id };
  } else if (e && /\bis updated\b|\bis edited\b|عند تعديل|عند تحديث/.test(text)) trigger = { type: 'event', module, entity: e.id, on: 'updated' };
  else if (e) trigger = { type: 'event', module, entity: e.id, on: 'created' };
  else {
    trigger = { type: 'manual' };
    notes.push({ en: 'No installed list was recognised, so this workflow runs only when someone starts it. Pick the list in the editor.', ar: 'لم يُتعرّف على قائمة مثبتة، لذا يعمل سير العمل هذا عند تشغيله يدويًا فقط. اختر القائمة من المحرر.' });
  }

  // Check
  const check: Condition[] = [];
  if (e && trigger.type === 'event') {
    const negative = /missing|without|lacks?|\bno\b|not attached|absent|not provided|بدون|بلا|ناقص|غير مرفق|لا يوجد|دون|ينقص/;
    for (const f of e.fields.filter((x) => x.type === 'boolean')) {
      const base = [f.label.en.replace(/\s+(attached|requested|included|provided|received)$/i, ''), (f.label.ar || '').replace(/\s*(مرفق|مرفقة|مطلوب)$/, '')].map(norm).filter((w) => w.length >= 3);
      const i = at(cl.cond, base);
      if (i < 0) continue;
      const around = cl.cond.slice(Math.max(0, i - 25), i + base[0].length + 25);
      check.push({ field: f.id, op: 'eq', value: !negative.test(around) });
    }
    for (const f of e.fields.filter((x) => x.type === 'select' && x.id !== e.statusField)) {
      const o = optionIn(cl.cond, f, 0, true);
      if (!o) continue;
      const opt = f.options!.find((x) => x.id === o.id)!;
      if (/^(new|none|other)\b/.test(norm(opt.en)) || /^(جديد|لا يوجد|اخري)/.test(norm(opt.ar || ''))) continue;
      check.push({ field: f.id, op: 'eq', value: o.id });
    }
    const amount = cl.cond.match(/(?:over|more than|above|exceeds?|greater than|اكثر من|يزيد علي|تتجاوز|يتجاوز)\s*(?:aed|درهم)?\s*([\d,.]+)\s*(k|m\b|thousand|million|الف|مليون)?/);
    const moneyField = e.fields.find((f) => f.type === 'money') || e.fields.find((f) => f.type === 'number');
    const isAge = amount && /^\s*(?:working\s+)?(?:days?|يوما|ايام|يوم)/.test(cl.cond.slice(amount.index! + amount[0].length));
    if (amount && moneyField && !isAge) {
      const mult = /k|thousand|الف/.test(amount[2] || '') ? 1e3 : /m|million|مليون/.test(amount[2] || '') ? 1e6 : 1;
      check.push({ field: moneyField.id, op: 'gt', value: Number(amount[1].replace(/,/g, '')) * mult });
    }
    const older = cl.cond.match(/(?:older than|more than|over|longer than|اكثر من)\s*(\d+)\s*(?:working\s+)?(?:days?|يوما|ايام|يوم)/);
    const dated = e.fields.find((f) => (f.type === 'date' || f.type === 'datetime') && /submit|receiv|open|creat/.test(f.id));
    if (older) check.push({ field: dated?.id || 'created_at', op: 'older_than_days', value: Number(older[1]) });
    const within = cl.cond.match(/(?:within|in the next|due in|خلال)\s*(\d+)\s*(?:days?|يوما|ايام)/);
    const due = e.fields.find((f) => f.type === 'date' && /renew|expir|due|end|deadline/.test(f.id));
    if (within && due) check.push({ field: due.id, op: 'within_days', value: Number(within[1]) });
  }

  // Do (ordered by where the description mentions each action)
  const hits: { i: number; step: any }[] = [];
  const add = (i: number, step: any) => {
    if (i >= 0) hits.push({ i, step });
  };
  const ask = at(text, [/\bask sullam\b/, /\bhave sullam\b/, /\blet sullam\b/, /\bsullam (?:to )?(?:draft|write|prepare|summari[sz]e)/, /\buse (?:the )?ai\b/, 'سلم']);
  // The draft phrase ends at what is drafted, so "draft a payment reminder" is one step and "draft the request, then remind" two.
  const draftRe = [/\b(?:draft|write|prepare|compose|send)\b[^.]{0,40}?\b(?:letter|reply|message|email|response|request|notice|notification|reminder|warning)\w*/, /\b(?:request|ask (?:them|the applicant|the investor|the customer) for) (?:it|them|the|a)\b/, /(?:صغ|صياغه|اكتب|اعد|جهز|ارسل)[^.]{0,30}?(?:خطاب|رساله|رد|طلب|اشعار|تذكير|انذار)\S*/];
  const dm = draftRe.map((re) => text.match(re)).filter((m): m is RegExpMatchArray => !!m).sort((a, b) => a.index! - b.index!)[0];
  const draftAt = dm ? dm.index! : -1;
  const draftEnd = dm ? dm.index! + dm[0].length : -1;
  const replyField = e?.fields.find((f) => f.type === 'longtext' && /draft|reply|letter|response/.test(f.id));
  const summaryAt = at(text, [/\bsummar(?:y|ise|ize)\b/, /\bdigest\b/, /\breport\b/, /\boverview\b/, 'ملخص', 'تلخيص', 'تقرير']);
  const digest = trigger.type === 'schedule' && summaryAt >= 0;
  const arabic = AR.test(raw);
  const replyWhat = (f: FieldDef) => f.label.en.replace(/^draft\s+/i, '').toLowerCase();
  // "a summary of overdue invoices" summarises the overdue ones, not every open one.
  const focusOpt = digest && sf ? optionIn(text, sf, 0, true) : null;
  const focus = focusOpt ? sf!.options!.find((o) => o.id === focusOpt.id) : undefined;
  const focusAr = focus ? (norm(focus.ar || '').startsWith('ال') ? focus.ar : `ال${focus.ar || focus.en}`) : 'المفتوحة';
  if (digest) {
    const prompt = arabic
      ? `لخّص ${e ? e.plural.ar || e.plural.en : 'الأعمال'} ${focusAr}: العدد حسب الحالة، وأقدم الملفات، وما يقترب من مهلة الخدمة، مع ذكر أرقام السجلات. اكتب بالعربية مع فقرة موجزة بالإنجليزية.`
      : `Summarise the ${focus ? focus.en.toLowerCase() : 'open'} ${e ? e.plural.en.toLowerCase() : 'work'}: counts by status, the oldest files and anything close to its service level. Cite record references. Write in English with an Arabic summary paragraph.`;
    add(summaryAt, { type: 'run_agent', prompt, output: 'digest' });
    add(summaryAt + 1, { type: 'notify', to: findTarget(text, 0, desk) || 'owner', content: 'digest' });
  } else if (ask >= 0 || (draftAt >= 0 && replyField && /reply|response|رد/.test(text.slice(draftAt, draftAt + 60)))) {
    const prompt = replyField
      ? arabic
        ? `صغ ${replyField.label.ar || replyField.label.en} لهذا ${e?.label.ar || 'السجل'} من المصادر المعتمدة فقط، مع ذكر البنود المستند إليها.`
        : `Draft a ${replyWhat(replyField)} to this ${e?.label.en.toLowerCase() || 'record'} using approved sources only, and cite the sections used.`
      : raw;
    add(ask >= 0 ? ask : draftAt, {
      type: 'run_agent',
      prompt,
      ...(replyField ? { write_to: replyField.id } : {}),
    });
  } else if (draftAt >= 0) {
    const tpl = pickTemplate(text, draftAt);
    add(draftAt, { type: 'draft_message', to: recipientFor(text, e), ...(tpl ? { template: tpl.id } : {}) });
  }
  const w = findWait(text);
  if (w) add(w.i, { type: 'wait', ...(w.days ? { days: w.days } : {}), ...(w.hours ? { hours: w.hours } : {}) });
  const remindAt = at(text, [/\bremind\b/, /\bfollow up\b/, /\bnudge\b/, /\bchase\b/, 'ذكر', 'تذكير']);
  const inDraft = draftAt >= 0 && remindAt >= draftAt && remindAt < draftEnd;
  if (remindAt >= 0 && !inDraft) add(remindAt, { type: 'remind', to: findTarget(text, remindAt, desk) || 'assignee' });
  const notifyAt = digest ? -1 : at(text, [/\bnotify\b/, /\balert\b/, /\binform\b/, /\btell\b/, /\blet [a-z ]{2,20} know\b/, 'اشعر', 'ابلغ', 'نبه']);
  if (notifyAt >= 0)
    add(notifyAt, { type: 'notify', to: findTarget(text, notifyAt, desk) || 'owner', text: { en: `${e ? e.label.en : 'Record'} {{title}} needs your attention.`, ar: `${e ? e.label.ar || e.label.en : 'السجل'} {{title}} بحاجة إلى اطلاعك.` } });
  if (sf && e) {
    const tail = text.slice(cl.end);
    const set = tail.match(/(?:\bmark(?: it)?(?: as)?\b|set (?:the )?status to|move (?:it )?to|change (?:the )?status to|غير الحاله الي|اجعل الحاله|انقله الي|حول الحاله الي)\s*/);
    if (set) {
      const o = optionIn(text, sf, cl.end + set.index! + set[0].length - 1);
      if (o) add(cl.end + set.index!, { type: 'set_field', field: sf.id, value: o.id });
    }
  }
  const noteAt = at(text, [/\badd (?:a )?note\b/, /\bleave (?:a )?note\b/, /\bnote that\b/, /\bflag\b/, 'اضف ملاحظه', 'سجل ملاحظه']);
  if (noteAt >= 0) {
    const quoted = raw.match(/[“"«]([^”"»]{4,300})[”"»]/);
    add(noteAt, { type: 'add_note', text: quoted ? (AR.test(quoted[1]) ? { en: quoted[1], ar: quoted[1] } : { en: quoted[1] }) : { en: 'Flagged by a workflow for review.', ar: 'نبّه إليه أحد مسارات العمل للمراجعة.' } });
  }
  // Sign-off: a person approves; a late answer escalates and never approves by itself.
  const signAt = at(text, [/\bsign[- ]?off\b/, /\bsigns? off\b/, /\bfor (?:their |his |her )?approval\b/, /\bto approve\b/, /\bapproved by\b/, /\bneeds? (?:the )?[a-z ]{0,24}approval\b/, 'اعتماد', 'يعتمد', 'لاعتماد', 'موافقه رئيس', 'موافقه المدير']);
  if (signAt >= 0) {
    const sla = text.slice(signAt).match(/(?:within|in)\s+(\d+)\s*(?:working\s+)?(hours?|days?)/) || text.slice(signAt).match(/خلال\s*(\d+)\s*(ساعات|ساعه|ايام|يوما|يوم)/);
    const hours = sla ? Number(sla[1]) * (/hour|ساع/.test(sla[2]) ? 1 : 24) : undefined;
    const esc = text.slice(signAt).match(/escalat\w*\s+(?:it\s+)?to|otherwise (?:ask|send it to|go to)|or (?:else )?(?:it goes|send it) to|صعد|تصعيد|يحال الي|والا الي/);
    const escAt = esc ? signAt + esc.index! : -1;
    // The approver is named around the verb ("ask the section head to sign off", "اطلب اعتماد رئيس القسم"), before any escalation.
    const near = text.slice(Math.max(0, signAt - 40), escAt > signAt ? escAt : signAt + 80);
    const approver = findTarget(near, 0, desk) || 'role:section_head';
    const escalateTo = esc ? findTarget(text, escAt + esc[0].length, desk) : null;
    // Facts the approver weighs; a yes/no flag the workflow already checked adds nothing.
    const shown = (e?.fields || []).filter((f) => f.type !== 'boolean' && (f.type === 'money' || (/reason|amount|fee|kind|type/.test(f.id) || /(^|_)age$/.test(f.id)))).slice(0, 4).map((f) => f.id);
    add(signAt, {
      type: 'approval',
      approvers: [approver],
      mode: 'any',
      ...(hours ? { sla_hours: hours } : {}),
      ...(escalateTo && escalateTo !== approver ? { escalate_to: escalateTo } : hours ? { escalate_to: approver === 'role:director' ? 'owner' : 'role:director' } : {}),
      ...(shown.length ? { show: shown } : {}),
    });
    if (hours && !(escalateTo && escalateTo !== approver)) notes.push({ en: 'A deadline needs someone to escalate to, so a late sign-off goes to the Director. Change it in the step.', ar: 'تحتاج المهلة إلى جهة تصعيد، لذا يُحال الاعتماد المتأخر إلى المدير. يمكنك تغييرها في الخطوة.' });
  }
  const url = raw.match(/https?:\/\/[^\s"'<>]+/);
  if (url) add(Math.max(0, text.indexOf(norm(url[0]))), { type: 'webhook', url: url[0].replace(/[.,;]$/, ''), method: 'POST' });

  hits.sort((a, b) => a.i - b.i);
  const recognised = hits.length > 0;
  let steps = normalizeSteps(hits.map((x) => x.step));
  // A reminder only makes sense after a pause.
  const r = steps.findIndex((s) => s.type === 'remind');
  // "Remind them after 3 days" names the pause after the reminder.
  if (r >= 0 && !steps.slice(0, r).some((s) => s.type === 'wait') && steps[r + 1]?.type === 'wait') [steps[r], steps[r + 1]] = [steps[r + 1], steps[r]];
  else if (r >= 0 && !steps.slice(0, r).some((s) => s.type === 'wait')) {
    steps.splice(r, 0, ...normalizeSteps([{ type: 'wait', days: 3 }]));
    notes.push({ en: 'Added a 3-day wait before the reminder. Change it if you need a different pause.', ar: 'أُضيف انتظار مدته 3 أيام قبل التذكير، ويمكنك تعديله.' });
  }
  if (!steps.length) {
    steps = normalizeSteps([{ type: 'notify', to: 'owner', text: { en: `${e ? e.label.en : 'Record'} {{title}} needs your attention.`, ar: `${e ? e.label.ar || e.label.en : 'السجل'} {{title}} بحاجة إلى اطلاعك.` } }]);
    notes.push({ en: 'No action was recognised, so the draft only notifies you. Add the steps you need.', ar: 'لم يُتعرّف على أي إجراء، لذا تكتفي المسودة بإشعارك. أضف الخطوات التي تحتاجها.' });
  }
  if (check.some((c) => c.op === 'older_than_days')) notes.push({ en: 'Age checks count calendar days, not working days.', ar: 'تُحسب المدة بالأيام التقويمية لا بأيام العمل.' });

  const t = normalizeTrigger(trigger);
  const clip = (s: string) => (s.length > 70 ? s.slice(0, 69).trimEnd() + '…' : s);
  const sentence = raw.split(/(?<=[.!?؟])\s/)[0].replace(/[.!?؟]$/, '');
  const auto = nameFor(t, steps, focus ? { en: focus.en.toLowerCase(), ar: focusAr } : undefined);
  // A short description makes a good name; a long one reads badly in lists, and an unrecognised one
  // describes something the draft does not do, so both use the generated name.
  const name: Bi = !recognised || sentence.length > 48 ? auto : arabic ? { en: auto.en, ar: clip(sentence) } : { en: clip(sentence.charAt(0).toUpperCase() + sentence.slice(1)), ar: auto.ar };
  return { def: { name, description: arabic ? { en: raw, ar: raw } : { en: raw }, desk_id: desk, trigger: t, check: normalizeConditions(check), steps }, notes };
}

/** A short name in both languages from the trigger and the main step (the person can rename it). */
function nameFor(t: Trigger, steps: Step[], focus?: Bi): Bi {
  const ctx = serverCtx();
  const ent: DEntity | undefined = ctx.entity(t.module, t.entity);
  const plural = ent ? ent.plural : { en: 'records', ar: 'السجلات' };
  const main = steps.find((s) => s.type !== 'wait' && s.type !== 'check') || steps[0];
  const cadence = (lang: 'en' | 'ar') => {
    const p = String(t.cron || '').split(/\s+/);
    if (p[2] && p[2] !== '*') return lang === 'ar' ? 'الشهري' : 'Monthly';
    if (p[4] && p[4] !== '*' && p[4] !== workingWeek().cron) return lang === 'ar' ? 'الأسبوعي' : 'Weekly';
    return lang === 'ar' ? 'اليومي' : 'Daily';
  };
  const pl = plural.ar || plural.en;
  if (main?.type === 'run_agent' && main.output) return { en: `${cadence('en')} summary of ${focus?.en || 'open'} ${plural.en.toLowerCase()}`, ar: `الملخص ${cadence('ar')} ${pl.startsWith('ال') ? `لل${pl.slice(2)}` : `لـ${pl}`} ${focus?.ar || 'المفتوحة'}` };
  const f = main?.type === 'run_agent' && main.write_to ? ent?.fields.find((x) => x.id === main.write_to) : undefined;
  if (f && ent) return { en: `${f.label.en} for every new ${ent.label.en.toLowerCase()}`, ar: `${f.label.ar || f.label.en} لكل ${ent.label.ar || ent.label.en} جديد` };
  if (main?.type === 'approval') return { en: `Sign-off for ${plural.en.toLowerCase()}`, ar: `اعتماد ${pl}` };
  if (main?.type === 'notify' || main?.type === 'remind') {
    const when = { en: describeTrigger(t, ctx, 'en'), ar: describeTrigger(t, ctx, 'ar') };
    if (t.type === 'manual') return { en: 'On-demand alert', ar: 'تنبيه عند الطلب' };
    return { en: `Alert ${when.en.charAt(0).toLowerCase() + when.en.slice(1)}`, ar: `تنبيه ${when.ar}` };
  }
  const clip = (s: string) => (s.length > 70 ? s.slice(0, 69).trimEnd() + '…' : s);
  return { en: clip(describeStep(main, ctx, t, 'en').replace(/[“”«»]/g, '')), ar: clip(describeStep(main, ctx, t, 'ar').replace(/[“”«»]/g, '')) };
}

// ---- model path -----------------------------------------------------------------------------------
function schemaPrompt() {
  const lists = installedModules()
    .flatMap((m) =>
      m.manifest.entities.map(
        (e) => `${m.id}.${e.id} (${e.label.en}; status field: ${e.statusField || 'none'}): ` + e.fields.map((f) => `${f.id}:${f.type}${f.options ? `[${f.options.map((o) => o.id).join('|')}]` : ''}`).join(', '),
      ),
    )
    .join('\n');
  const tpls = listTemplates()
    .map((t) => `${t.id} (${t.title.en})`)
    .join(', ');
  const week = workingWeek();
  return `You turn a description of a workplace automation into JSON for ${orgName('en')}. Return one JSON object only:
{"name":{"en":"","ar":""},"trigger":{"type":"event|schedule|webhook|manual","module":"","entity":"","on":"created|updated|status_changed","to":"<status id>","cron":"m h dom mon dow"},
"check":[{"field":"","op":"eq|neq|empty|not_empty|gt|lt|contains|in|within_days|older_than_days","value":""}],
"steps":[{"type":"set_field","field":"","value":""},{"type":"add_note","text":{"en":"","ar":""}},{"type":"draft_message","to":"applicant|citizen|<email field>","template":"<template id>"},{"type":"wait","days":3},{"type":"remind","to":"assignee"},{"type":"notify","to":"owner|assignee|role:section_head|group:<desk>","content":"digest"},{"type":"run_agent","prompt":"","write_to":"<longtext field>","output":"digest"},{"type":"webhook","url":"https://..."},{"type":"approval","approvers":["role:section_head"],"mode":"any|all|sequence","sla_hours":8,"escalate_to":"role:director","show":["<field>"]}]}
Any step except check may carry "when":[<conditions>] to run only for some records. A sign-off (approval) is answered by people only; a missed deadline escalates and never approves.
Lists and fields:
${lists}
Message templates: ${tpls}
Use only these ids. Schedules are in the office time zone (${TIME_ZONE}). Working days are ${week.text.en}: "every working day" or "weekdays" is day-of-week ${week.cron}, and "every week" is day ${week.first}. Arabic must be natural Modern Standard Arabic.`;
}

function firstJson(text: string) {
  const s = text.indexOf('{');
  const e = text.lastIndexOf('}');
  if (s < 0 || e <= s) throw new Error('no JSON object');
  return JSON.parse(text.slice(s, e + 1));
}

export function sentencesFor(def: { trigger: Trigger; check: Condition[]; steps: Step[] }): RoutineDraft['sentences'] {
  const ctx = serverCtx();
  const ent = ctx.entity(def.trigger.module, def.trigger.entity);
  const fmt = (lang: 'en' | 'ar') => ({ money: (n: number) => money(n, lang) });
  return {
    trigger: { en: describeTrigger(def.trigger, ctx, 'en'), ar: describeTrigger(def.trigger, ctx, 'ar') },
    check: def.check.length ? { en: describeConditions(def.check, ent, 'en', fmt('en')), ar: describeConditions(def.check, ent, 'ar', fmt('ar')) } : null,
    steps: def.steps.map((s) => ({ en: describeStep(s, ctx, def.trigger, 'en', fmt('en')), ar: describeStep(s, ctx, def.trigger, 'ar', fmt('ar')) })),
  };
}

export async function draftRoutine(input: string, dataClass: DataClass = 'internal'): Promise<RoutineDraft> {
  const text = String(input || '').trim();
  if (text.length < 6) throw new Error('Describe the workflow in a sentence first.');
  const { d, info } = pickModel(dataClass);
  let out: Omit<RoutineDraft, 'model' | 'sentences'> | null = null;
  let model = info;
  if (d && info.kind === 'model') {
    try {
      const r = await complete(d, { messages: [{ role: 'system', content: schemaPrompt() }, { role: 'user', content: text }], maxTokens: 1500 });
      const raw = firstJson(r.text);
      const trigger = normalizeTrigger(raw.trigger || {});
      const def = { trigger, check: normalizeConditions(raw.check), steps: normalizeSteps(raw.steps) };
      const issues = lint(def);
      if (!def.steps.length || issues.length) throw new Error(issues[0]?.en || 'no steps');
      const name: Bi = { en: String(raw.name?.en || text.slice(0, 60)), ...(raw.name?.ar ? { ar: String(raw.name.ar) } : {}) };
      out = { def: { name, description: { en: text }, desk_id: deskFor(trigger.module, trigger.entity), ...def }, notes: [] };
    } catch (e) {
      out = draftByRules(text);
      out.notes.unshift({ en: `The model's answer could not be used (${(e as Error).message}); built-in rules drafted this instead.`, ar: 'تعذر استخدام إجابة النموذج، فصاغت القواعد المدمجة هذه المسودة بدلًا منها.' });
      model = { kind: 'rules', name: 'Built-in rules', reason: `Fallback after ${info.name}` };
    }
  }
  out ||= draftByRules(text);
  for (const issue of lint(out.def)) out.notes.push(issue);
  return { ...out, sentences: sentencesFor(out.def), model };
}
