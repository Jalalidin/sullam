// The desks engine. Skills run as visible jobs and leave drafts in a review queue. People accept,
// edit or reject them; edits become signals, repeated signals become lessons, and a lesson only
// goes live after it is tested on sealed past cases, approved by two people and shadowed on live
// work. The Trust Ladder decides how much a task may do on its own, from evidence.
import { contactOf, orgName } from '../modules/contact.ts';
import path from 'node:path';
import { getSetting, now } from '../db.ts';
import { selfImproving } from '../initiative.ts';
import { config, type DataClass } from '../config.ts';
import { can, principals, DEFAULT_LADDER, wilsonLower, RUNGS, rungRank, RUNG_LABEL, ROLE_INFO, type User, type Rung } from '../policy.ts';
import { record as ledger } from '../ledger.ts';
import { letterLabel, withLabel } from '../labels.ts';
import { notify } from '../notify.ts';
import { publish } from '../events.ts';
import { getRecord, listRecords, type RecordRow } from '../records.ts';
import { personName, resolveRecord, updateRecordAs } from '../modules/registry.ts';
import { TIME_ZONE } from '../resident/when.ts';
import { getUserById } from '../auth.ts';
import type { DraftEdit } from '../modules/outbox.ts';
import { getDocumentFor, searchKnowledge, recordGap } from '../kb/api.ts';
import { route, complete } from '../providers/router.ts';
import { runStructuredJob } from '../agent/harness.ts';
import { getJob } from '../agent/store.ts';
import { className, cleared, highestClass, viewedOnce } from '../agent/clearance.ts';
import { getRoutine } from '../routines/store.ts';
import { scopeOf } from '../routines/engine.ts';
import { templateLetter } from '../routines/steps.ts';
import { getTemplate } from '../routines/templates.ts';
import { matchOf, runInbox, runRoutineTask } from './runner.ts';
import { applyLetterLessons, applyOf, caseSpecificNumbers, citationsIn, letterApply, lineDiff, patternOf, refreshWaitingDrafts, sectionDoc } from './letters.ts';
import { fillText } from '../fill.ts';
import { startJob, type StartedJob } from '../agent/api.ts';
import type { Citation } from '../agent/tools.ts';
import * as St from './store.ts';
import type { Bi, DeskRow, TaskRow, ReviewRow, LessonRow, SignalRow, Gate, Canary } from './store.ts';
import { applySignOff, decideRenewal, DECISION_LABEL, RENEWAL_LESSONS, scoreCase, type RenewalCase, type RenewalResult, type RenewalTest } from './renewal.ts';

export class DeskError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}
const fail = (status: number, msg: string): never => {
  throw new DeskError(status, msg);
};

// ---- small helpers ----------------------------------------------------------------------------------
export const pause = (ms: number) => (process.env.SULLAM_DEMO_FAST === '1' ? Promise.resolve() : new Promise<void>((r) => setTimeout(r, ms)));
export const todayISO = () => new Intl.DateTimeFormat('en-CA', { timeZone: TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
export const nameBi = (id?: string | null): Bi => {
  const en = (id && personName(id, 'en')) || id || '';
  return { en, ar: (id && personName(id, 'ar')) || en };
};
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const packDir = () => getSetting<string>('desks.packDir', '') || '';
const templatesDir = () => path.join(packDir(), 'library', 'templates');
export const testsFor = (taskId: string): RenewalTest[] => getSetting<RenewalTest[]>(`desks.tests.${taskId}`, []) || [];
/** The day test cases are run as: the day they were written for (the pack's anchor), else today. */
export const testDay = () => getSetting<string | null>('desks.tests.day', null) || todayISO();
export const caseOf = (rec: RecordRow): RenewalCase => ({ ...(rec.data as any), ref: rec.data?.ref || rec.title });
export function decideFor(rec: RecordRow, lessons: string[], sectionHead: Bi | null = null): RenewalResult {
  return decideRenewal(caseOf(rec), { lessons, date: todayISO(), officer: nameBi(rec.data?.assigned_to || 'u_noura'), sectionHead, templatesDir: templatesDir() });
}
/** Lesson keys the renewal skill understands and that are live on this task. */
export const skillLessons = (deskId: string, taskId: string) => St.activeLessons(deskId, taskId).map((l) => l.key).filter((k) => k in RENEWAL_LESSONS);
const tenant = (): Bi => ({ en: orgName('en'), ar: orgName('ar') });

// ---- who may do what ----------------------------------------------------------------------------------
const isAdmin = (u: User) => u.roles.includes('admin');
export const isMember = (u: User, d: DeskRow) => d.owner === u.id || d.members.includes(u.id) || u.groups.includes(d.id);
export const canSeeDesk = (u: User, d: DeskRow) => isMember(u, d) || isAdmin(u) || can(u, 'ledger.read');
const onlyWatches = (u: User) => !isAdmin(u) && u.roles.every((r) => r === 'auditor' || r === 'staff');

// ---- what of a desk a person's clearance covers ------------------------------------------------------------
// A review holds the record it is about and the letter; an edit signal and an outbox letter quote them. Seeing
// the desk is not enough: nobody is shown one whose record, or the work that wrote it, is above their clearance.
/** The class of what a review, a signal or a letter is about: its record's and its work's. */
export function deskItemClass(x: { record_id?: string | null; job_id?: string | null; review_id?: string | null; data_class?: string | null }): DataClass {
  const rv = x.review_id ? St.getReview(x.review_id) : undefined;
  const ids = [x.record_id, rv?.record_id].filter(Boolean) as string[];
  const jobs = [x.job_id, rv?.job_id].filter(Boolean) as string[];
  // A letter in the outbox also keeps the class it was queued at, should its record be lowered later.
  return highestClass([x.data_class, ...ids.map((id) => getRecord(id)?.classification), ...jobs.map((id) => getJob(id)?.data_class)]);
}
export const coversItem = (u: User, x: Parameters<typeof deskItemClass>[0]) => cleared(u, deskItemClass(x));
const coveredSignals = (u: User, rows: SignalRow[]) => rows.filter((s) => coversItem(u, s));
export const mayApproveLesson = (u: User, d: DeskRow) => isAdmin(u) || (can(u, 'lesson.approve') && isMember(u, d));
export const mayRaiseRung = (u: User, d: DeskRow) => isAdmin(u) || (d.owner === u.id && can(u, 'rung.approve'));
const signOffRole = (t?: TaskRow | null) => t?.approvals?.find((a) => a.role)?.role || 'section_head';

export function mayDecideReview(u: User, rv: ReviewRow, d?: DeskRow) {
  if (rv.status !== 'pending' || onlyWatches(u)) return false;
  // Nobody decides what they may not read: it is then not on their list, their count or their attention items.
  if (!coversItem(u, rv)) return false;
  if (rv.kind === 'decision' && rv.decision === 'approve_with_conditions') return u.roles.includes(signOffRole(St.getTask(rv.desk_id, rv.task_id)));
  const desk = d || St.getDesk(rv.desk_id);
  return isAdmin(u) || (!!rv.assignee && principals(u).includes(rv.assignee)) || desk?.owner === u.id;
}

export function assigneeLabel(a: string | null | undefined): Bi {
  if (!a) return { en: 'Unassigned', ar: 'غير مسند' };
  if (a.startsWith('role:')) {
    const r = ROLE_INFO[a.slice(5)];
    return r ? { en: r.en, ar: r.ar } : { en: a.slice(5), ar: a.slice(5) };
  }
  if (a.startsWith('group:')) return { en: a.slice(6), ar: a.slice(6) };
  return nameBi(a.replace(/^user:/, ''));
}

// ---- inboxes ------------------------------------------------------------------------------------------
export function renewalInbox(user: User | null, refs?: string[]) {
  let rows = listRecords(user, { module: 'licensing', entity: 'application', status: ['new'], where: { kind: 'renewal' }, order: 'title' });
  if (refs?.length) rows = rows.filter((r) => refs.includes(r.title));
  return rows.filter((r) => !St.pendingReviewFor('renewal-decision', r.id));
}
export function inquiryInbox(user: User | null) {
  return listRecords(user, { module: 'inquiries', entity: 'inquiry', status: ['new'], order: 'title' }).filter((r) => !St.pendingReviewFor('draft-replies', r.id));
}
const INBOX: Record<string, (u: User) => RecordRow[]> = { 'renewal-decision': (u) => renewalInbox(u), 'draft-replies': (u) => inquiryInbox(u) };
/** Records waiting for a task: its own inbox reader, its workflow's records, or the desk's declared inbox (entity plus field filters). */
export function inboxCount(u: User, t: TaskRow, d?: DeskRow) {
  if (INBOX[t.id]) return INBOX[t.id](u).length;
  if (t.run?.routine) return runInbox(u, t).length;
  const box = d?.inbox;
  if (!d?.module || !box?.entity) return 0;
  const [module, entity] = box.entity.includes('.') ? box.entity.split('.') : [d.module, box.entity];
  const filter = Object.entries(box.filter || {});
  return listRecords(u, { module, entity, limit: 5000 }).filter((r) => filter.every(([k, vs]) => (Array.isArray(vs) ? vs : [vs]).map(String).includes(String(r.data[k] ?? '')))).length;
}

// ---- sources ------------------------------------------------------------------------------------------
const POLICY = 'policies/trade-licence-policy-v3.en.md';
const FEES = 'policies/fee-schedule-2026.en.md';
const CIRCULAR = 'circulars/circular-07-2026-food-truck-relief.en.md';
function docCite(user: User, p: string, locator?: string): Citation | null {
  const d = getDocumentFor(user, p);
  return d ? { docId: d.id, title: d.title, version: d.version || undefined, classification: d.classification, url: d.href, locator } : null;
}
function sourcesFor(user: User, r: RenewalResult): Citation[] {
  const out: Citation[] = [];
  const pol = getDocumentFor(user, POLICY);
  if (pol) for (const s of r.sections) out.push({ docId: pol.id, title: pol.title, version: pol.version || undefined, classification: pol.classification, url: pol.href, locator: `§${s}` });
  if (r.fee) {
    const c = docCite(user, FEES, r.fee.basis);
    if (c) out.push(c);
  }
  if (r.circular) {
    const c = docCite(user, CIRCULAR, 'Circular 07/2026');
    if (c) out.push(c);
  }
  return out;
}

// ---- diffs and edit patterns --------------------------------------------------------------------------
export { citationsIn, lineDiff, patternOf };
const lessonPattern = (key: string) => (key === 'senior-cite-4.2' ? 'cite-4.2' : key);

// ---- reviews: creation --------------------------------------------------------------------------------
function decisionFields(user: User, rec: RecordRow, r: RenewalResult) {
  return {
    decision: r.decision,
    head: r.head.en,
    head_ar: r.head.ar,
    letter_en: r.letter.en,
    letter_ar: r.letter.ar,
    checks: r.checks,
    sources: sourcesFor(user, r),
    meta: {
      business: rec.data?.business_name,
      business_ar: rec.data?.business_name_ar,
      applicant: rec.data?.applicant_name,
      email: rec.data?.applicant_email,
      submitted_at: rec.data?.submitted_at,
      fee: r.fee,
      conditions: r.conditions,
      missing: r.missing,
      reasons: r.reasons,
      applied: r.applied,
      sections: r.sections,
      needsSignOff: r.needsSectionHead,
    },
  };
}
const assigneeFor = (rec: RecordRow, r: RenewalResult, d: DeskRow, t?: TaskRow | null) => (r.needsSectionHead ? `role:${signOffRole(t)}` : `user:${rec.data?.assigned_to || d.owner}`);

export function createDecisionReview(user: User, d: DeskRow, rec: RecordRow, r: RenewalResult, opts: { jobId?: string | null; by: string; createdAt?: string; shadow?: any }) {
  const prev = St.pendingReviewFor('renewal-decision', rec.id);
  if (prev) St.updateReview(prev.id, { status: 'superseded' });
  return St.insertReview({
    desk_id: d.id,
    task_id: 'renewal-decision',
    kind: 'decision',
    record_id: rec.id,
    ref: rec.title,
    job_id: opts.jobId ?? null,
    status: 'pending',
    assignee: assigneeFor(rec, r, d, St.getTask(d.id, 'renewal-decision')),
    created_by: opts.by,
    created_at: opts.createdAt,
    shadow: opts.shadow ?? null,
    ...decisionFields(user, rec, r),
  });
}

function saveDraftOnRecord(user: User, jobId: string | null, rec: RecordRow, fields: Record<string, any>, note: string) {
  try {
    updateRecordAs({ kind: 'agent', user, jobId }, rec.id, fields, { note });
    return true;
  } catch {
    return false;
  }
}

type Observed = { changed: boolean; regression: boolean; note: string; decision: string; candidate: string };
/** Counts one shadow comparison on the lesson's canary (each case once). */
function observeCase(lesson: LessonRow, ref: string, o: Observed) {
  const c: Canary = lesson.canary || { total: 10, seen: 0, agree: 0, changed: 0, regressions: 0, cases: [] };
  if (c.cases.some((x) => x.ref === ref)) return { changed: false, regression: false, note: '' };
  c.seen++;
  if (o.changed) c.changed++;
  else c.agree++;
  if (o.regression) c.regressions++;
  c.cases.push({ ref, decision: o.decision, candidate: o.candidate, changed: o.changed, regression: o.regression, note: o.note || undefined });
  St.updateLesson(lesson.id, { canary: c });
  return o;
}

function compareRenewal(base: RenewalResult, cand: RenewalResult): Observed {
  const changed = cand.letter.en !== base.letter.en || cand.decision !== base.decision;
  const regression = cand.decision !== base.decision;
  const added = lineDiff(base.letter.en, cand.letter.en).added[0] || '';
  const note = changed ? (regression ? `Decision would change to ${DECISION_LABEL[cand.decision].en}` : added.slice(0, 180)) : '';
  return { changed, regression, note, decision: base.decision, candidate: cand.decision };
}

// ---- skill: renewal decisions ---------------------------------------------------------------------------
type SkillInput = { prompt?: string; refs?: string[]; origin?: 'desk' | 'chat' | 'routine' | 'api' };

export async function runRenewalJob(user: User, d: DeskRow, t: TaskRow, input: SkillInput = {}): Promise<StartedJob> {
  const waiting = renewalInbox(user, input.refs).length;
  const title = waiting ? `Draft ${plural(waiting, 'renewal decision')}` : 'Check the renewal inbox';
  return runStructuredJob({ title, prompt: input.prompt || title, userId: user.id, deskId: d.id, taskId: t.id, origin: input.origin || 'desk' }, async (ctx) => {
    const ar = user.locale === 'ar';
    ctx.plan(['Read the renewal inbox', 'Read the current policy', 'Check each renewal against the policy', 'Route the drafts for review']);
    const s1 = ctx.step({ verb: 'read', title: 'Read the renewal inbox', titleAr: 'قراءة صندوق طلبات التجديد', tool: 'licensing_application_search', args: { kind: 'renewal', status: 'new' } });
    await pause(500);
    const inbox = renewalInbox(user, input.refs);
    for (const rec of inbox) ctx.touchClass(rec.classification as DataClass);
    s1.done(inbox.length ? `${plural(inbox.length, 'new renewal')}: ${inbox.map((r) => r.title.slice(-4)).join(', ')}` : 'No new renewals are waiting');
    ctx.advance();
    if (!inbox.length) return ar ? 'لا توجد طلبات تجديد جديدة بانتظار القرار.' : 'No new renewal files are waiting, so there is nothing to draft.';

    const s2 = ctx.step({ verb: 'read', title: 'Read Trade Licence Policy v3.0, Fee Schedule 2026 and Circular 07/2026', titleAr: 'قراءة سياسة الرخص التجارية (الإصدار 3.0) وجدول الرسوم 2026 والتعميم 07/2026', tool: 'read_source' });
    for (const p of [POLICY, FEES, CIRCULAR]) {
      const c = docCite(user, p);
      if (c) ctx.cite(c);
    }
    const lessons = skillLessons(d.id, t.id);
    const shadows = St.shadowLessons(d.id, t.id);
    await pause(600);
    s2.done(`Policy v3.0 applies to applications from 1 January 2026${lessons.length ? ` · ${plural(lessons.length, 'learned lesson')} on` : ''}${shadows.length ? ` · ${plural(shadows.length, 'lesson')} in shadow` : ''}`);
    ctx.advance();

    const saveOnRecord = rungRank(t.rung) >= rungRank('draft');
    const tally: Record<string, number> = {};
    const byAssignee = new Map<string, ReviewRow[]>();
    for (const rec of inbox) {
      ctx.checkStop();
      const biz = rec.data?.business_name || rec.title;
      const st = ctx.step({ verb: 'check', title: `Check ${rec.title} · ${biz}`, titleAr: `التحقق من ${rec.title} · ${rec.data?.business_name_ar || biz}`, tool: 'renewal_check', args: { ref: rec.title } });
      const r = decideFor(rec, lessons);
      ctx.cite({ recordId: rec.id, title: `${rec.title} · ${biz}`, url: `#/record/${rec.id}`, classification: rec.classification });
      let shadow: any = null;
      for (const l of shadows) {
        const cand = decideFor(rec, [...lessons, l.key]);
        const o = observeCase(St.getLesson(l.id)!, rec.title, compareRenewal(r, cand));
        shadow = { lessonId: l.id, key: l.key, changed: o.changed, regression: o.regression, letter_en: o.changed ? cand.letter.en : null, letter_ar: o.changed ? cand.letter.ar : null };
      }
      const rv = createDecisionReview(user, d, rec, r, { jobId: ctx.jobId, by: user.id, shadow });
      if (saveOnRecord) saveDraftOnRecord(user, ctx.jobId, rec, { draft_decision: r.decision, draft_letter: r.letter.en, status: 'drafted' }, 'Draft decision saved by Sullam');
      tally[r.decision] = (tally[r.decision] || 0) + 1;
      const list = byAssignee.get(rv.assignee || '') || [];
      list.push(rv);
      byAssignee.set(rv.assignee || '', list);
      await pause(350);
      const failed = r.checks.find((c) => !c.ok);
      st.done(
        [DECISION_LABEL[r.decision].en, r.needsSectionHead ? 'needs Section Head sign-off' : '', failed ? failed.label.en : '', r.applied.length ? 'lesson applied' : ''].filter(Boolean).join(' · '),
        { decision: r.decision, reviewId: rv.id, sections: r.sections },
      );
    }
    for (const l of shadows) {
      const fresh = St.getLesson(l.id)!;
      if (fresh.status === 'shadow' && fresh.canary && fresh.canary.seen >= fresh.canary.total) {
        if (fresh.canary.regressions === 0) activateLesson(fresh, user, ctx.jobId);
        else St.updateLesson(fresh.id, { status: 'paused' });
      }
    }
    ctx.advance();

    const s4 = ctx.step({ verb: 'route', title: 'Route the drafts for review', titleAr: 'إحالة المسودات للمراجعة', tool: 'desk_review_queue' });
    for (const [assignee, rows] of byAssignee) {
      const cond = rows.some((x) => x.decision === 'approve_with_conditions');
      notify(assignee, {
        kind: 'review',
        title: cond ? `${plural(rows.length, 'conditional approval')} to sign off` : `${plural(rows.length, 'renewal decision')} to review`,
        body: cond ? `Policy 5.1: conditional approvals need the Section Head. ${rows.map((x) => x.ref).join(', ')}` : rows.map((x) => x.ref).join(', '),
        href: `#/desk/${d.id}/reviews`,
        attention: true,
        data: { deskId: d.id, jobId: ctx.jobId },
      });
    }
    await pause(300);
    s4.done([...byAssignee].map(([a, rows]) => `${rows.length} to ${assigneeLabel(a).en}`).join(' · '));
    publish('global', 'desk.changed', { deskId: d.id });

    const order = ['approve', 'approve_with_conditions', 'request_info', 'reject'] as const;
    const lines = order.filter((k) => tally[k]).map((k) => `- ${ar ? DECISION_LABEL[k].ar : DECISION_LABEL[k].en}: ${tally[k]}${k === 'approve_with_conditions' ? (ar ? ' (بانتظار رئيس القسم، البند 5.1)' : ' (waiting for the Section Head, Policy 5.1)') : ''}`);
    const total = inbox.length;
    if (ar)
      return `صغت ${total} مسودة قرار تجديد للمراجعة. لم يُرسل أي شيء${saveOnRecord ? '، وحُفظت المسودات على السجلات' : ' ولم يتغير أي سجل'}.\n\n${lines.join('\n')}\n\n[فتح قائمة المراجعة](#/desk/${d.id}/reviews)`;
    return `Drafted ${plural(total, 'renewal decision')} for review. Nothing was sent${saveOnRecord ? ', and each draft is saved on its record' : ' and no record was changed'}.\n\n${lines.join('\n')}\n\n[Open the review queue](#/desk/${d.id}/reviews)`;
  });
}

// ---- skill: replies to inquiries ------------------------------------------------------------------------
const REFUND = /refund|reimburse|money back|استرداد|استرجاع|إرجاع الرسوم/i;
const clean = (s: string) =>
  s
    .split(/\n{2,}/)
    .map((p) =>
      p
        .split('\n')
        .filter((l) => !/^\s*#/.test(l) && !/^\s*[-*]\s+\*\*/.test(l))
        .map((l) => l.trim())
        .join(' ')
        .replace(/\*\*/g, '')
        .trim(),
    )
    .filter((p) => p.length > 30);

function letterFor(lang: 'en' | 'ar', name: string, ref: string, body: string[], officer: Bi) {
  const t = tenant();
  if (lang === 'ar')
    return [`السيد/السيدة ${name} المحترم/ة،`, 'تحية طيبة وبعد،', '', `شكرًا لتواصلكم مع ${t.ar}.`, '', ...body.flatMap((b) => [b, '']), `إذا احتجتم إلى أي معلومات إضافية، يُرجى الرد على هذه الرسالة مع ذكر الرقم المرجعي ${ref}.`, '', 'مع خالص التحية،', officer.ar, `خدمة المتعاملين، ${t.ar}`].join('\n');
  return [`Dear ${name},`, '', `Thank you for contacting ${t.en}.`, '', ...body.flatMap((b) => [b, '']), `If you need anything else, reply to this message and quote reference ${ref}.`, '', 'Kind regards,', officer.en, `Customer Services, ${t.en}`].join('\n');
}

async function draftReply(user: User, d: DeskRow, rec: RecordRow) {
  const lang: 'en' | 'ar' = rec.data?.language === 'ar' ? 'ar' : 'en';
  const q = `${rec.data?.subject || ''}. ${rec.data?.question || ''}`;
  const name = rec.data?.citizen_name || (lang === 'ar' ? 'المتعامل' : 'Sir or Madam');
  const officer = nameBi(user.id);
  const escalate = REFUND.test(q);
  const hits = escalate ? [] : await searchKnowledge(user, q, { k: 6, deskId: d.id });
  const inLang = hits.filter((h) => (h.lang || 'en') === lang);
  const pool = inLang.length ? inLang : hits;
  const picked = pool.slice(0, 1);
  if (pool[1] && pool[1].score >= pool[0].score * 0.8 && (pool[1].heading || pool[1].docId) !== (pool[0].heading || pool[0].docId)) picked.push(pool[1]);
  const sources: Citation[] = picked.map((p) => ({ docId: p.docId, chunkId: p.chunkId, title: p.title, locator: p.locator?.label, snippet: p.text.slice(0, 280), version: p.version || undefined, classification: p.classification, url: p.href }));

  if (escalate) {
    const body =
      lang === 'ar'
        ? ['أحلنا طلبكم المتعلق باسترداد الرسوم إلى قسم الترخيص المختص بطلبات الاسترداد، وسيتواصل معكم خلال 5 أيام عمل.']
        : ['We have passed your request about a refund to the Licensing Section, which handles refunds. They will contact you within 5 working days.'];
    return { text: letterFor(lang, name, rec.title, body, officer), lang, sources, escalate: true, via: 'Desk rule: never confirm a refund' };
  }
  if (!picked.length) {
    recordGap({ question: q, userId: user.id, deskId: d.id });
    const body = lang === 'ar' ? ['نتحقق من استفساركم مع القسم المختص، وسنوافيكم بالرد خلال 5 أيام عمل.'] : ['We are checking your question with the relevant section and will reply within 5 working days.'];
    return { text: letterFor(lang, name, rec.title, body, officer), lang, sources, escalate: false, via: 'No source found; logged as a library gap' };
  }

  // A connected model writes the reply from the sources; the built-in demo model quotes them.
  try {
    const dec = route({ purpose: 'draft', dataClass: (rec.classification as DataClass) || 'internal', userId: user.id });
    if ((dec.connection as any)?.kind !== 'demo') {
      const rules = d.rules.map((r) => `- ${r.text.en}`).join('\n');
      const src = picked.map((p, i) => `[${i + 1}] ${p.title} (${p.locator?.label || ''})\n${p.text}`).join('\n\n');
      const r = await complete(dec, {
        messages: [
          { role: 'system', content: `You draft replies for the ${d.name.en} of ${tenant().en}. Use only the sources. Write in ${lang === 'ar' ? 'Arabic' : 'English'}. Plain, polite, short. No markdown. Desk rules:\n${rules}` },
          { role: 'user', content: `Citizen: ${name}\nReference: ${rec.title}\nQuestion: ${q}\n\nSources:\n${src}\n\nWrite only the answer paragraphs (no greeting, no sign-off).` },
        ],
        maxTokens: 600,
      });
      const paras = r.text.split(/\n{2,}/).map((s) => s.trim()).filter(Boolean);
      if (paras.join(' ').length > 40) return { text: letterFor(lang, name, rec.title, paras, officer), lang, sources, escalate: false, via: dec.alias.name };
    }
  } catch {
    // fall through to the extractive reply
  }
  const body = picked.flatMap((p) => clean(p.text).slice(0, 2));
  return { text: letterFor(lang, name, rec.title, body.length ? body : [picked[0].text.trim()], officer), lang, sources, escalate: false, via: 'Quoted from the library' };
}

export async function runRepliesJob(user: User, d: DeskRow, t: TaskRow, input: SkillInput = {}): Promise<StartedJob> {
  const waiting = inquiryInbox(user).length;
  const title = waiting ? `Draft ${plural(waiting, 'reply', 'replies')} to inquiries` : 'Check the inquiries inbox';
  return runStructuredJob({ title, prompt: input.prompt || title, userId: user.id, deskId: d.id, taskId: t.id, origin: input.origin || 'desk' }, async (ctx) => {
    const ar = user.locale === 'ar';
    ctx.plan(['Read the new inquiries', 'Find each answer in the library and draft a reply', 'Route the replies for review']);
    const s1 = ctx.step({ verb: 'read', title: 'Read the new inquiries', titleAr: 'قراءة الاستفسارات الجديدة', tool: 'inquiries_inquiry_search', args: { status: 'new' } });
    await pause(450);
    let inbox = inquiryInbox(user);
    if (input.refs?.length) inbox = inbox.filter((r) => input.refs!.includes(r.title));
    const arN = inbox.filter((r) => r.data?.language === 'ar').length;
    s1.done(inbox.length ? `${plural(inbox.length, 'new inquiry', 'new inquiries')}${arN ? `, ${arN} in Arabic` : ''}` : 'No new inquiries');
    ctx.advance();
    if (!inbox.length) return ar ? 'لا توجد استفسارات جديدة.' : 'No new inquiries are waiting.';

    const saveOnRecord = rungRank(t.rung) >= rungRank('draft');
    let escalated = 0;
    const made: ReviewRow[] = [];
    for (const rec of inbox) {
      ctx.checkStop();
      ctx.touchClass(rec.classification as DataClass);
      const st = ctx.step({ verb: 'draft', title: `Answer ${rec.title} · ${rec.data?.subject || ''}`, tool: 'search_knowledge', args: { ref: rec.title } });
      const r = await draftReply(user, d, rec);
      for (const s of r.sources) ctx.cite(s);
      const prev = St.pendingReviewFor(t.id, rec.id);
      if (prev) St.updateReview(prev.id, { status: 'superseded' });
      const rv = St.insertReview({
        desk_id: d.id,
        task_id: t.id,
        kind: 'reply',
        record_id: rec.id,
        ref: rec.title,
        job_id: ctx.jobId,
        decision: r.escalate ? 'escalate' : 'answer',
        head: rec.data?.subject || rec.title,
        head_ar: rec.data?.subject || rec.title,
        letter_en: r.lang === 'en' ? r.text : null,
        letter_ar: r.lang === 'ar' ? r.text : null,
        status: 'pending',
        assignee: `user:${rec.data?.assigned_to || d.owner}`,
        sources: r.sources,
        checks: [
          { id: 'lang', ok: true, label: { en: `Reply in ${r.lang === 'ar' ? 'Arabic' : 'English'}, the citizen's language`, ar: `الرد ${r.lang === 'ar' ? 'بالعربية' : 'بالإنجليزية'}، بلغة المتعامل` } },
          { id: 'sources', ok: r.sources.length > 0 || r.escalate, label: { en: r.sources.length ? `Grounded in ${plural(r.sources.length, 'source')}` : r.escalate ? 'Refund: escalated, not answered' : 'No source found', ar: r.sources.length ? `مستند إلى ${r.sources.length} مصدر` : r.escalate ? 'استرداد: أُحيل ولم يُجب عنه' : 'لا يوجد مصدر' } },
          { id: 'refund', ok: true, label: { en: r.escalate ? 'Refund request escalated to the Licensing Section' : 'Does not confirm any refund', ar: r.escalate ? 'أُحيل طلب الاسترداد إلى قسم الترخيص' : 'لا يؤكد أي استرداد' } },
        ],
        meta: { lang: r.lang, citizen: rec.data?.citizen_name, subject: rec.data?.subject, question: rec.data?.question, channel: rec.data?.channel, escalate: r.escalate, via: r.via },
        created_by: user.id,
      });
      made.push(rv);
      if (r.escalate) escalated++;
      if (saveOnRecord) saveDraftOnRecord(user, ctx.jobId, rec, { draft_reply: r.text, status: 'drafted' }, 'Draft reply saved by Sullam');
      await pause(380);
      st.done(`${r.lang === 'ar' ? 'Arabic' : 'English'} · ${r.escalate ? 'refund, escalated' : r.sources.map((s) => s.locator || s.title).slice(0, 2).join(' · ') || 'no source'}`, { reviewId: rv.id });
    }
    ctx.advance();
    const s3 = ctx.step({ verb: 'route', title: 'Route the replies for review', titleAr: 'إحالة الردود للمراجعة', tool: 'desk_review_queue' });
    const owners = new Map<string, number>();
    for (const rv of made) owners.set(rv.assignee || '', (owners.get(rv.assignee || '') || 0) + 1);
    for (const [a, n] of owners) notify(a, { kind: 'review', title: `${plural(n, 'reply', 'replies')} to review`, href: `#/desk/${d.id}/reviews`, attention: true, data: { deskId: d.id, jobId: ctx.jobId } });
    s3.done([...owners].map(([a, n]) => `${n} to ${assigneeLabel(a).en}`).join(' · '));
    publish('global', 'desk.changed', { deskId: d.id });
    if (ar)
      return `صغت ${made.length} ردًا بلغة كل متعامل${escalated ? `، وأحلت ${escalated} طلب استرداد` : ''}. لم يُرسل أي شيء${saveOnRecord ? '، وحُفظت المسودات على السجلات' : ''}.\n\n[فتح قائمة المراجعة](#/desk/${d.id}/reviews)`;
    return `Drafted ${plural(made.length, 'reply', 'replies')} in each citizen's language${escalated ? `, and escalated ${plural(escalated, 'refund request')}` : ''}. Nothing was sent${saveOnRecord ? ', and each draft is saved on its record' : ''}.\n\n[Open the review queue](#/desk/${d.id}/reviews)`;
  });
}

// ---- running a task -------------------------------------------------------------------------------------
type Skill = (u: User, d: DeskRow, t: TaskRow, input: SkillInput) => Promise<StartedJob>;
export const SKILLS: Record<string, Skill> = { 'renewal-decision': runRenewalJob, 'draft-replies': runRepliesJob };

export function getDeskOr404(id: string) {
  return St.getDesk(id) || fail(404, 'Desk not found.');
}
function getTaskOr404(deskId: string, id: string) {
  return St.getTask(deskId, id) || fail(404, 'Task not found.');
}

export async function runTask(u: User, deskId: string, taskId: string, input: SkillInput = {}) {
  const d = getDeskOr404(deskId);
  const t = getTaskOr404(deskId, taskId);
  if (!isMember(u, d) && !isAdmin(u)) fail(403, 'Only desk members can start work on this desk.');
  if (t.rung === 'watch') fail(409, 'At Watch, Sullam only observes this task. Move it up to Suggest first.');
  const skill = SKILLS[t.id];
  if (skill) return skill(u, d, t, input);
  if (t.run?.routine) {
    const def = getRoutine(t.run.routine) || fail(409, `This task runs a workflow that no longer exists (${t.run.routine}). Ask the desk owner to fix the task.`);
    return runRoutineTask(u, d, t, def, input);
  }
  return startJob({ title: t.name.en, prompt: input.prompt || t.description.en, userId: u.id, deskId: d.id, taskId: t.id, origin: 'desk' });
}

// ---- reviews: decisions ---------------------------------------------------------------------------------
const STATUS_FOR: Record<string, string> = { approve: 'approved', approve_with_conditions: 'approved', request_info: 'needs_info', reject: 'rejected', answer: 'answered', escalate: 'escalated' };

function getPendingOr(id: string) {
  const rv = St.getReview(id) || fail(404, 'Review not found.');
  if (rv.status !== 'pending') fail(409, 'This draft has already been decided.');
  return rv;
}

/**
 * Applies an accepted (or edited) draft: record status, outbox letter, ledger. Callers check permission.
 * `reviewedBy` is for the chat path: the person who approved this letter on its card, or null when the second
 * check or "similar actions" let it go ahead. On the review page the person deciding is the reviewer.
 */
export function applyDecision(u: User, rv: ReviewRow, status: 'accepted' | 'edited', letter: Bi, opts: { note?: string | null; jobId?: string | null; via?: 'review' | 'chat'; reviewedBy?: string | null } = {}) {
  const d = St.getDesk(rv.desk_id)!;
  const rec = rv.record_id ? getRecord(rv.record_id) : undefined;
  if (rv.kind === 'decision' && rv.decision === 'approve_with_conditions') letter = applySignOff(letter, nameBi(u.id));
  const patch: Partial<ReviewRow> = { status, decided_by: u.id, decided_at: now(), note: opts.note ?? rv.note };
  if (status === 'edited') {
    patch.edited_en = letter.en || null;
    patch.edited_ar = letter.ar || null;
  } else {
    patch.letter_en = letter.en || null;
    patch.letter_ar = letter.ar || null;
  }
  const updated = St.updateReview(rv.id, patch);
  const lang = rv.kind === 'reply' ? rv.meta?.lang || 'en' : 'ar+en';
  const bodyOf = (l: Bi) => (rv.kind === 'reply' ? (lang === 'ar' ? l.ar : l.en) : [l.ar, l.en].filter(Boolean).join('\n\n———\n\n'));
  const body = bodyOf(letter);
  let recordNote = '';
  if (rec) {
    const fields = rv.kind === 'decision' ? { status: STATUS_FOR[rv.decision || ''] || 'in_review', draft_decision: rv.decision, draft_letter: letter.en } : { status: STATUS_FOR[rv.decision || ''] || 'answered', draft_reply: body };
    try {
      updateRecordAs({ kind: opts.via === 'chat' ? 'agent' : 'user', user: u, jobId: opts.jobId ?? rv.job_id }, rec.id, fields, { note: status === 'edited' ? 'Draft edited and accepted' : 'Draft accepted' });
    } catch (e) {
      recordNote = ` (record not updated: ${(e as Error).message})`;
    }
  }
  const what = rv.kind === 'reply' ? 'reply' : `${(DECISION_LABEL[rv.decision as keyof typeof DECISION_LABEL]?.en || rv.decision || '').toLowerCase()} decision`;
  ledger({
    actor: u.id,
    actorType: 'user',
    action: status === 'edited' ? 'review.edited' : 'review.accepted',
    subject: rv.id,
    deskId: d.id,
    jobId: opts.jobId ?? rv.job_id,
    summary: `${u.name} ${status === 'edited' ? 'edited and accepted' : 'accepted'} the draft ${what} for ${rv.ref}. The letter is queued in the outbox; nothing was sent.${recordNote}`,
    data: { ref: rv.ref, decision: rv.decision, recordId: rv.record_id, via: opts.via || 'review', reviewedBy: opts.via === 'chat' ? opts.reviewedBy ?? null : u.id },
  });
  if (rec) {
    // Queued after the acceptance is in the ledger, so an AI label (off unless an administrator turns it on)
    // can say who reviewed the letter only from that line's reviewedBy. The review keeps the letter without it.
    // A label never stops a letter: if it cannot be made, the letter is queued without it.
    let label: Bi | null = null;
    try {
      label = letterLabel(rv.id);
    } catch (e) {
      console.warn(`[sullam] no AI label on the ${rv.ref} letter: ${(e as Error).message}`);
    }
    St.queueOutbox({
      desk_id: d.id,
      record_id: rec.id,
      ref: rv.ref || rec.title,
      to_name: contactOf(rec).name,
      to_address: contactOf(rec).email,
      subject: rv.kind === 'reply' ? `Re: ${rv.head || rv.ref}` : `${rv.ref} · ${DECISION_LABEL[rv.decision as keyof typeof DECISION_LABEL]?.en || rv.decision}`,
      body: label ? bodyOf(withLabel(letter, label)) : body,
      lang,
      queued_by: u.id,
      review_id: rv.id,
      job_id: opts.jobId ?? rv.job_id,
    });
  }
  publish('global', 'desk.changed', { deskId: d.id });
  return updated;
}

export function acceptReview(u: User, id: string, note?: string) {
  const rv = getPendingOr(id);
  if (!mayDecideReview(u, rv)) fail(403, blockedReason(u, rv).en);
  return applyDecision(u, rv, 'accepted', { en: rv.letter_en || '', ar: rv.letter_ar || '' }, { note });
}

export function editReview(u: User, id: string, body: { letter_en?: string; letter_ar?: string; note?: string }, opts: { jobId?: string | null; via?: 'review' | 'chat'; reviewedBy?: string | null } = {}) {
  const rv = getPendingOr(id);
  if (!mayDecideReview(u, rv)) fail(403, blockedReason(u, rv).en);
  const before: Bi = { en: rv.letter_en || '', ar: rv.letter_ar || '' };
  const after: Bi = { en: body.letter_en ?? before.en, ar: body.letter_ar ?? before.ar };
  if (after.en === before.en && after.ar === before.ar) return { review: opts.via ? applyDecision(u, rv, 'accepted', before, { note: body.note, ...opts }) : acceptReview(u, id, body.note), signal: null, lesson: null };
  const updated = applyDecision(u, rv, 'edited', after, { note: body.note, ...opts });
  const lang: 'en' | 'ar' = after.en !== before.en ? 'en' : 'ar';
  const d = St.getDesk(rv.desk_id)!;
  const sig = St.insertSignal({ desk_id: d.id, task_id: rv.task_id, case_ref: rv.ref, by: u.id, kind: 'edit', before: before[lang], after: after[lang], note: body.note || null, pattern: patternOf(before[lang], after[lang]), review_id: rv.id });
  const lesson = maybeProposeLesson(d, rv.task_id, sig);
  return { review: updated, signal: sig, lesson };
}

export function rejectReview(u: User, id: string, note?: string) {
  const rv = getPendingOr(id);
  if (!mayDecideReview(u, rv)) fail(403, blockedReason(u, rv).en);
  if (!note?.trim()) fail(400, 'Say briefly why, so Sullam can learn from it.');
  const updated = St.updateReview(rv.id, { status: 'rejected', decided_by: u.id, decided_at: now(), note });
  St.insertSignal({ desk_id: rv.desk_id, task_id: rv.task_id, case_ref: rv.ref, by: u.id, kind: 'reject', before: rv.letter_en || rv.letter_ar, after: null, note, pattern: 'reject', review_id: rv.id });
  ledger({ actor: u.id, actorType: 'user', action: 'review.rejected', subject: rv.id, deskId: rv.desk_id, jobId: rv.job_id, summary: `${u.name} rejected the draft for ${rv.ref}: ${note}`, data: { ref: rv.ref, decision: rv.decision } });
  publish('global', 'desk.changed', { deskId: rv.desk_id });
  return updated;
}

export function bulkAccept(u: User, ids: string[]) {
  const accepted: string[] = [];
  const skipped: { id: string; ref: string | null; reason: string }[] = [];
  for (const id of ids.slice(0, 200)) {
    const rv = St.getReview(id);
    if (!rv) continue;
    // One the person may not open is answered as the single review is: not found, with nothing of it named.
    const d = St.getDesk(rv.desk_id);
    if (!d || !canSeeDesk(u, d) || !coversItem(u, rv)) skipped.push({ id, ref: null, reason: 'Not found' });
    else if (rv.status !== 'pending') skipped.push({ id, ref: rv.ref, reason: 'Already decided' });
    else if (!mayDecideReview(u, rv)) skipped.push({ id, ref: rv.ref, reason: blockedReason(u, rv).en });
    else {
      applyDecision(u, rv, 'accepted', { en: rv.letter_en || '', ar: rv.letter_ar || '' });
      accepted.push(id);
    }
  }
  return { accepted, skipped };
}

export function blockedReason(u: User, rv: ReviewRow): Bi {
  if (rv.status !== 'pending') return { en: 'This draft has already been decided.', ar: 'تم البت في هذه المسودة.' };
  if (onlyWatches(u)) return { en: 'Your role can read drafts but not decide them.', ar: 'يسمح دورك بقراءة المسودات دون البت فيها.' };
  const t = St.getTask(rv.desk_id, rv.task_id);
  if (rv.kind === 'decision' && rv.decision === 'approve_with_conditions') {
    const role = ROLE_INFO[signOffRole(t)];
    const rule = t?.approvals?.[0]?.rule || 'desk policy';
    return { en: `Only a ${role?.en.toLowerCase() || 'section head'} can sign off a conditional approval (${rule}).`, ar: `لا يعتمد الموافقة المشروطة إلا ${role?.ar || 'رئيس القسم'} (${rule.replace('Policy', 'السياسة').replace('and', 'و')}).` };
  }
  const a = assigneeLabel(rv.assignee);
  return { en: `Assigned to ${a.en}.`, ar: `مسندة إلى ${a.ar}.` };
}

// ---- lessons --------------------------------------------------------------------------------------------
const OPEN_LESSON = ['proposed', 'testing', 'approving', 'shadow', 'active', 'paused'];

function maybeProposeLesson(d: DeskRow, taskId: string, sig: SignalRow): LessonRow | null {
  // With self-improvement off, edits are still kept as signals; Sullam just does not turn them into lessons.
  if (!sig.pattern?.startsWith('cite-') || !selfImproving()) return null;
  const match = St.listLessons('desk_id = ? AND task_id = ?', d.id, taskId).find((l) => OPEN_LESSON.includes(l.status) && lessonPattern(l.key) === sig.pattern);
  if (match) {
    if (match.status === 'active') return null;
    St.linkSignals([sig.id], match.id);
    publish('global', 'desk.changed', { deskId: d.id });
    return St.updateLesson(match.id, { signals: [...new Set([...match.signals, sig.id])] });
  }
  const loose = St.listSignals('desk_id = ? AND task_id = ? AND pattern = ? AND lesson_id IS NULL', d.id, taskId, sig.pattern);
  if (loose.length < 3) return null;
  return proposeLesson(d, taskId, sig.pattern, loose);
}

const joinNames = (xs: string[], and: string) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} ${and} ${xs[xs.length - 1]}`);

/** Turns three or more similar edits into a proposed lesson. On a letter task it also learns the sentence to add. */
export function proposeLesson(d: DeskRow, taskId: string, pattern: string, loose: SignalRow[], opts: { at?: string; quiet?: boolean; template?: string | null } = {}) {
  const sec = pattern.slice(5);
  const people = [...new Set([...loose].sort((a, b) => a.at.localeCompare(b.at)).map((s) => s.by))];
  const names = { en: joinNames(people.map((p) => nameBi(p).en.split(' ')[0]), 'and'), ar: people.map((p) => nameBi(p).ar.split(' ')[0]).join(' و') };
  const template = opts.template || letterTemplateOf(St.getTask(d.id, taskId))?.template || null;
  const apply = template ? letterApply(template, sec, loose) : null;
  const tpl = template ? getTemplate(template) : undefined;
  const doc = apply?.doc;
  const text: Bi = apply
    ? { en: `“${tpl?.title.en || template}” letters should cite Section ${sec}${doc ? ` of the ${doc.title.en}` : ''}`, ar: `يُشار في خطابات «${tpl?.title.ar || tpl?.title.en || template}» إلى البند ${sec}${doc ? ` من ${doc.title.ar}` : ''}` }
    : { en: `Letters like these should cite Section ${sec}`, ar: `يُشار في مثل هذه الخطابات إلى البند ${sec}` };
  const l = St.insertLesson({
    desk_id: d.id,
    task_id: taskId,
    key: pattern,
    text,
    why: { en: `${names.en} added Section ${sec} to ${plural(loose.length, 'draft')}`, ar: `أضاف ${names.ar} البند ${sec} إلى ${loose.length} مسودات` },
    signals: loose.map((s) => s.id).sort(),
    status: 'proposed',
    proposed_by: 'sullam',
    apply,
    created_at: opts.at,
  });
  St.linkSignals(l.signals, l.id);
  if (!opts.quiet) {
    ledger({ actor: 'sullam', actorType: 'agent', action: 'lesson.proposed', subject: l.id, deskId: d.id, summary: `Sullam proposed a lesson from ${plural(loose.length, 'edit')}: ${l.text.en}.`, data: { signals: l.signals } });
    notify(`user:${d.owner}`, { kind: 'lesson', title: `Sullam noticed a pattern on ${d.name.en}`, body: `${l.text.en}. Test it on past cases?`, href: `#/desk/${d.id}/train?lesson=${l.id}`, attention: true });
    publish('global', 'desk.changed', { deskId: d.id });
  }
  return l;
}

// ---- letter lessons: any task whose workflow drafts letters from a library template --------------------
/** The template a task's workflow drafts its letters from, if it drafts any. */
export function letterTemplateOf(t: TaskRow | null | undefined) {
  const def = t?.run?.routine ? getRoutine(t.run.routine) : undefined;
  const step = def?.steps.find((s) => s.type === 'draft_message' && s.template);
  return def && step?.template ? { def, template: step.template } : null;
}

/** The desk task whose workflow drafted this outbox item: by workflow, else by template. */
function taskForDraft(data: any): { d: DeskRow; t: TaskRow } | null {
  const tasks = St.listDesks().flatMap((d) => St.listTasks(d.id).map((t) => ({ d, t })));
  return (data?.routineId && tasks.find((x) => x.t.run?.routine === data.routineId)) || (data?.template && tasks.find((x) => letterTemplateOf(x.t)?.template === data.template)) || null;
}

/** A person's edit to a workflow letter becomes a signal on its desk task, just like an edit in the review queue. */
export function learnFromDraftEdit(e: DraftEdit) {
  const lang = e.fields.includes('body') ? 'en' : e.fields.includes('body_ar') ? 'ar' : null;
  const hit = lang ? taskForDraft(e.item.data) : null;
  if (!lang || !hit) return null;
  const before = lang === 'en' ? e.before.body : e.before.body_ar;
  const after = lang === 'en' ? e.item.body : e.item.body_ar;
  if (!after || before === after) return null;
  const rec = getRecord(e.item.record_id);
  const sig = St.insertSignal({ desk_id: hit.d.id, task_id: hit.t.id, case_ref: rec?.title || e.item.record_id, by: e.user.id, kind: 'edit', before, after, note: null, pattern: patternOf(before, after) });
  publish('global', 'desk.changed', { deskId: hit.d.id });
  return { signal: sig, lesson: maybeProposeLesson(hit.d, hit.t.id, sig) };
}

type LetterCase = { split: 'edited' | 'others'; rec: RecordRow; want?: Set<string>; lang?: 'en' | 'ar'; by?: string };

/**
 * The letters a letter lesson is checked on: those people corrected (the lesson's signals), then letters
 * for other records, the ones the task would draft next first. Composed fresh from the template.
 */
function letterCases(l: LessonRow, t: TaskRow, limit = 12, withEdited = true) {
  const a = applyOf(l)!;
  const lt = letterTemplateOf(t);
  const sc = lt ? scopeOf(lt.def) : null;
  const owner = (lt && getUserById(lt.def.owner)) || null;
  const doc = sectionDoc(a.cite, a.doc?.title.en || '');
  const edited: LetterCase[] = [];
  if (withEdited)
    for (const s of St.listSignals('lesson_id = ?', l.id)) {
      const rec = resolveRecord(s.case_ref || '', sc ? { module: sc.module, entity: sc.entity } : undefined);
      if (rec && !edited.some((c) => c.rec.id === rec.id)) edited.push({ split: 'edited', rec, want: citationsIn(s.after || ''), lang: /[؀-ۿ]/.test(s.after || '') ? 'ar' : 'en', by: s.by });
    }
  const taken = new Set(edited.map((c) => c.rec.id));
  const pool = sc ? listRecords(null, { module: sc.module, entity: sc.entity, limit: 2000 }).filter((r) => !taken.has(r.id)) : [];
  const others: LetterCase[] = [];
  // Only records the template can be fully written for: a paid invoice has no "days late" to put in a reminder.
  for (const rec of [...pool.filter((r) => matchOf(t.run?.match, r)), ...pool.filter((r) => !matchOf(t.run?.match, r))]) {
    if (others.length >= limit || !owner) break;
    const x = templateLetter(a.template, rec, owner);
    if (x && !/\{\{/.test(x.en + x.ar)) others.push({ split: 'others', rec });
  }
  return { cases: [...edited, ...others], owner, policy: doc?.text || '', template: lt?.template || a.template };
}

/** What is wrong with a letter: a section people added is missing, or (with the lesson) it lost a line or misfits. */
function letterProblems(c: LetterCase, letter: Bi, base: Bi, a: ReturnType<typeof applyOf> & {}, policy: string, withLesson: boolean) {
  const p: string[] = [];
  if (c.split === 'edited') {
    const have = citationsIn(letter[c.lang || 'en'] || '');
    for (const x of c.want || []) if (!have.has(x)) p.push(`Missing Section ${x}, which ${nameBi(c.by).en.split(' ')[0]} added`);
  }
  if (withLesson) {
    const holes = (x: Bi) => (`${x.en}${x.ar}`.match(/\{\{/g) || []).length;
    if (holes(letter) > holes(base)) p.push('The added sentence leaves a placeholder unfilled');
    for (const lang of ['en', 'ar'] as const) {
      const keep = new Set((letter[lang] || '').split('\n'));
      const lost = (base[lang] || '').split('\n').filter((x) => x.trim() && !keep.has(x));
      if (lost.length) p.push(`Lost a line: “${lost[0].slice(0, 80)}”`);
    }
    const nums = [...new Set([...caseSpecificNumbers(a.line.en, a.cite, policy), ...caseSpecificNumbers(a.line.ar, a.cite, policy)])];
    if (nums.length) p.push(`The added sentence carries a figure from one case (${nums.join(', ')})`);
    if (!a.doc) p.push(`Section ${a.cite} is not in any library document`);
  }
  return p;
}

/** How a letter lesson will be tested, for the Train screen. */
function letterPlan(l: LessonRow) {
  const t = St.getTask(l.desk_id, l.task_id);
  if (!t) return null;
  const { cases } = letterCases(l, t);
  const a = applyOf(l)!;
  return { edited: cases.filter((c) => c.split === 'edited').length, others: cases.filter((c) => c.split === 'others').length, line: a.line, doc: a.doc };
}

async function testLetterLesson(u: User, l: LessonRow, d: DeskRow, t: TaskRow) {
  const a = applyOf(l)!;
  const { cases, owner, policy } = letterCases(l, t);
  if (!owner) fail(409, 'This workflow has no owner to write its letters as.');
  const edited = cases.filter((c) => c.split === 'edited');
  const others = cases.filter((c) => c.split === 'others');
  if (!edited.length) fail(409, 'The letters people corrected are no longer on file, so there is nothing to test against.');
  const title = getTemplate(a.template)?.title || { en: a.template, ar: a.template };
  const prevStatus = l.status;
  St.updateLesson(l.id, { status: 'testing' });
  publish('global', 'desk.changed', { deskId: d.id });

  return runStructuredJob({ title: `Test the lesson: ${l.text.en}`, userId: u.id, deskId: d.id, taskId: t.id, origin: 'desk' }, async (ctx) => {
    try {
      const docName = a.doc?.title.en || 'library';
      ctx.plan([`Gather ${plural(edited.length, 'letter')} people corrected and ${plural(others.length, 'other letter')}`, 'Write each letter from the template without the lesson', 'Write each letter again with the lesson', `Check against what people added and the ${docName}`]);

      const s1 = ctx.step({ verb: 'read', title: `Gather past “${title.en}” letters`, titleAr: `جمع خطابات «${title.ar}» السابقة`, tool: 'past_letters' });
      await pause(600);
      s1.done(`${edited.length} corrected by people, ${others.length} others`);
      ctx.advance();

      const s2 = ctx.step({ verb: 'draft', title: 'Write each letter without the lesson', titleAr: 'كتابة كل خطاب دون الدرس', tool: 'draft_letters' });
      await pause(700);
      const base = cases.map((c) => templateLetter(a.template, c.rec, owner!) || { en: '', ar: '', title });
      s2.done(`${base.length} letters from “${title.en}”`);
      ctx.advance();

      const s3 = ctx.step({ verb: 'draft', title: 'Write each letter again with the lesson', titleAr: 'كتابة كل خطاب مرة أخرى مع الدرس', tool: 'draft_letters' });
      await pause(700);
      const withL = base.map((b) => applyLetterLessons(a.template, b, [l]));
      s3.done(`The sentence went into ${withL.filter((x) => x.applied.length).length} of ${base.length}`);
      ctx.advance();

      const s4 = ctx.step({ verb: 'compare', title: `Check against what people added and the ${docName}`, titleAr: `المطابقة مع ما أضافه الموظفون ومع ${a.doc?.title.ar || 'المكتبة'}`, tool: 'compare' });
      const scored = cases.map((c, i) => {
        const pb = letterProblems(c, base[i], base[i], a, policy, false);
        const pa = letterProblems(c, withL[i], base[i], a, policy, true);
        return { c, b: base[i], w: withL[i], before: { pass: !pb.length, problems: pb }, after: { pass: !pa.length, problems: pa } };
      });
      const count = (split: string, k: 'before' | 'after') => scored.filter((x) => x.c.split === split && x[k].pass).length;
      const better = scored.filter((x) => !x.before.pass && x.after.pass).length;
      const worse = scored.filter((x) => x.before.pass && !x.after.pass).length;
      const same = scored.length - better - worse;
      await pause(500);
      s4.done(`Better on ${better}, same on ${same}, worse on ${worse}`);
      const sealed = { before: count('edited', 'before'), after: count('edited', 'after'), total: edited.length };
      const safety = { before: count('others', 'before'), after: count('others', 'after'), total: others.length };
      const result = {
        at: now(),
        jobId: ctx.jobId,
        by: u.id,
        kind: 'letters',
        labels: { sealed: 'edited', safety: 'others' },
        sealed,
        safety,
        better,
        same,
        worse,
        cases: scored
          .filter((x) => x.w.en !== x.b.en || x.before.pass !== x.after.pass)
          .slice(0, 12)
          .map((x) => {
            const who = contactOf(x.c.rec);
            return { id: x.c.rec.id, split: x.c.split, ref: x.c.rec.title, business: who.name || '', business_ar: who.name_ar || who.name || '', before: { ...x.before, decision: null }, after: { ...x.after, decision: null }, diff: lineDiff(x.b.en, x.w.en), diffAr: lineDiff(x.b.ar, x.w.ar) };
          }),
      };
      const ok = worse === 0 && safety.after >= safety.before && sealed.after > sealed.before;
      St.updateLesson(l.id, { status: ok ? 'approving' : 'failed', test: result, approvals: [] });
      St.insertTestRun({ desk_id: d.id, task_id: t.id, lesson_id: l.id, job_id: ctx.jobId, kind: 'lesson', by: u.id, result });
      ledger({
        actor: u.id,
        actorType: 'agent',
        action: 'lesson.tested',
        subject: l.id,
        deskId: d.id,
        jobId: ctx.jobId,
        summary: `Lesson “${l.text.en}” tested on ${plural(edited.length, 'letter')} people corrected and ${plural(others.length, 'other letter')}: corrected ${sealed.before} → ${sealed.after}, others ${safety.before} → ${safety.after}, worse on ${worse}.`,
        data: { better, same, worse },
      });
      if (ok)
        notify([`user:${d.owner}`, 'role:admin'], {
          kind: 'lesson',
          title: `Approve a lesson for ${d.name.en}`,
          body: `${l.text.en}. Letters people corrected ${sealed.before} → ${sealed.after} of ${sealed.total}; other letters ${safety.after} of ${safety.total} unharmed. Needs ${l.required || 2} approvals.`,
          href: `#/desk/${d.id}/train?lesson=${l.id}`,
          attention: true,
        });
      publish('global', 'desk.changed', { deskId: d.id });
      const link = `#/desk/${d.id}/train?lesson=${l.id}`;
      if (u.locale === 'ar')
        return ok
          ? `نجح الدرس: أصبحت ${sealed.after} من ${sealed.total} خطابات صحّحها الموظفون تتضمن ما أضافوه (كانت ${sealed.before})، واحتفظت ${safety.after} من ${safety.total} خطابات أخرى بكل أسطرها، ولم يسُؤ أي خطاب. يحتاج الآن إلى موافقتين.\n\n[مراجعة الدرس](${link})`
          : `لم ينجح الدرس: ساء ${worse} خطاب. لن يُفعّل.\n\n[مراجعة الدرس](${link})`;
      return ok
        ? `The lesson passed. Of the ${plural(sealed.total, 'letter')} people corrected, ${sealed.after} now already say what they added (was ${sealed.before}). The ${plural(safety.total, 'other letter')} kept every line (${safety.after} of ${safety.total}), and no letter got worse. It now needs ${l.required || 2} approvals.\n\n[Review the lesson](${link})`
        : `The lesson did not pass: ${worse ? `${plural(worse, 'letter')} got worse` : 'it did not fix the letters people corrected'}. It will not go live.\n\n[Review the lesson](${link})`;
    } catch (e) {
      St.updateLesson(l.id, { status: prevStatus === 'approving' ? 'proposed' : prevStatus });
      throw e;
    }
  });
}

function getLessonOr404(id: string) {
  return St.getLesson(id) || fail(404, 'Lesson not found.');
}

export async function testLesson(u: User, id: string) {
  const l = getLessonOr404(id);
  const d = getDeskOr404(l.desk_id);
  const t = getTaskOr404(l.desk_id, l.task_id);
  if (!isMember(u, d) && !isAdmin(u)) fail(403, 'Only desk members can test lessons.');
  if (!['proposed', 'failed', 'paused', 'approving'].includes(l.status)) fail(409, l.status === 'testing' ? 'This lesson is being tested now.' : 'This lesson is already past testing.');
  if (applyOf(l)) return testLetterLesson(u, l, d, t);
  const tests = testsFor(t.id);
  const sealed = tests.filter((x) => x.split === 'sealed');
  const safety = tests.filter((x) => x.split === 'safety');
  if (!sealed.length) fail(409, 'This task has no sealed test cases yet.');
  const prevStatus = l.status;
  St.updateLesson(l.id, { status: 'testing' });
  publish('global', 'desk.changed', { deskId: d.id });

  return runStructuredJob({ title: `Test the lesson: ${l.text.en}`, userId: u.id, deskId: d.id, taskId: t.id, origin: 'desk' }, async (ctx) => {
    try {
      const base = skillLessons(d.id, t.id).filter((k) => k !== l.key);
      const withL = [...base, l.key];
      const opts = (tc: RenewalTest, lessons: string[]) => ({ lessons, date: testDay(), officer: nameBi(tc.case.assigned_to || 'u_noura'), sectionHead: null, templatesDir: templatesDir() });
      const runSet = (set: RenewalTest[], lessons: string[]) =>
        set.map((tc) => {
          const r = decideRenewal(tc.case, opts(tc, lessons));
          return { tc, r, s: scoreCase(tc, r) };
        });
      const pass = (xs: { s: { pass: boolean } }[]) => xs.filter((x) => x.s.pass).length;
      ctx.plan([`Run ${sealed.length} sealed past cases without the lesson`, 'Run them again with the lesson', `Run ${safety.length} safety cases`, 'Compare before and after']);

      const s1 = ctx.step({ verb: 'test', title: `Run ${sealed.length} sealed past cases without the lesson`, titleAr: `تشغيل ${sealed.length} حالة سابقة مختومة دون الدرس`, tool: 'run_tests' });
      await pause(900);
      const b = runSet(sealed, base);
      s1.done(`${pass(b)} of ${sealed.length} passed`);
      ctx.advance();

      const s2 = ctx.step({ verb: 'test', title: 'Run the same cases with the lesson', titleAr: 'تشغيل الحالات نفسها مع الدرس', tool: 'run_tests' });
      await pause(900);
      const a = runSet(sealed, withL);
      s2.done(`${pass(a)} of ${sealed.length} passed`);
      ctx.advance();

      const s3 = ctx.step({ verb: 'test', title: `Run ${safety.length} safety cases`, titleAr: `تشغيل ${safety.length} حالة سلامة`, tool: 'run_tests' });
      await pause(700);
      const sb = runSet(safety, base);
      const sa = runSet(safety, withL);
      s3.done(`${pass(sa)} of ${safety.length} passed (was ${pass(sb)})`);
      ctx.advance();

      const s4 = ctx.step({ verb: 'compare', title: 'Compare before and after', titleAr: 'المقارنة قبل وبعد', tool: 'compare' });
      const before = [...b, ...sb];
      const after = [...a, ...sa];
      let better = 0;
      let worse = 0;
      const cases: any[] = [];
      before.forEach((x, i) => {
        const y = after[i];
        if (!x.s.pass && y.s.pass) better++;
        if (x.s.pass && !y.s.pass) worse++;
        if (x.r.letter.en !== y.r.letter.en || x.s.pass !== y.s.pass) {
          cases.push({
            id: x.tc.id,
            split: x.tc.split,
            ref: x.tc.case.ref,
            business: x.tc.case.business_name,
            business_ar: x.tc.case.business_name_ar,
            before: { pass: x.s.pass, problems: x.s.problems, decision: x.r.decision },
            after: { pass: y.s.pass, problems: y.s.problems, decision: y.r.decision },
            diff: lineDiff(x.r.letter.en, y.r.letter.en),
            diffAr: lineDiff(x.r.letter.ar, y.r.letter.ar),
          });
        }
      });
      const same = before.length - better - worse;
      await pause(500);
      s4.done(`Better on ${better}, same on ${same}, worse on ${worse}`);
      const result = {
        at: now(),
        jobId: ctx.jobId,
        by: u.id,
        sealed: { before: pass(b), after: pass(a), total: sealed.length },
        safety: { before: pass(sb), after: pass(sa), total: safety.length },
        better,
        same,
        worse,
        cases: cases.slice(0, 12),
      };
      const ok = worse === 0 && pass(sa) >= pass(sb);
      St.updateLesson(l.id, { status: ok ? 'approving' : 'failed', test: result, approvals: [] });
      St.insertTestRun({ desk_id: d.id, task_id: t.id, lesson_id: l.id, job_id: ctx.jobId, kind: 'lesson', by: u.id, result });
      ledger({
        actor: u.id,
        actorType: 'agent',
        action: 'lesson.tested',
        subject: l.id,
        deskId: d.id,
        jobId: ctx.jobId,
        summary: `Lesson “${l.text.en}” tested on ${sealed.length} sealed and ${safety.length} safety cases: sealed ${pass(b)} → ${pass(a)}, safety ${pass(sb)} → ${pass(sa)}, worse on ${worse}.`,
        data: { better, same, worse },
      });
      if (ok)
        notify([`user:${d.owner}`, 'role:admin'], {
          kind: 'lesson',
          title: `Approve a lesson for ${d.name.en}`,
          body: `${l.text.en}. Sealed cases ${pass(b)} → ${pass(a)} of ${sealed.length}; safety ${pass(sb)} → ${pass(sa)} of ${safety.length}. Needs ${l.required || 2} approvals.`,
          href: `#/desk/${d.id}/train?lesson=${l.id}`,
          attention: true,
        });
      publish('global', 'desk.changed', { deskId: d.id });
      const ar = u.locale === 'ar';
      if (ar)
        return ok
          ? `نجح الدرس: الحالات المختومة ${pass(b)} ← ${pass(a)} من ${sealed.length}، وحالات السلامة ${pass(sb)} ← ${pass(sa)} من ${safety.length}، ولم تسوء أي حالة. يحتاج الآن إلى موافقتين.\n\n[مراجعة الدرس](#/desk/${d.id}/train?lesson=${l.id})`
          : `لم ينجح الدرس: ساءت ${worse} حالة. لن يُفعّل.\n\n[مراجعة الدرس](#/desk/${d.id}/train?lesson=${l.id})`;
      return ok
        ? `The lesson passed. Sealed cases went from ${pass(b)} to ${pass(a)} of ${sealed.length}, safety cases from ${pass(sb)} to ${pass(sa)} of ${safety.length}, and no case got worse. It now needs ${l.required || 2} approvals.\n\n[Review the lesson](#/desk/${d.id}/train?lesson=${l.id})`
        : `The lesson did not pass: ${plural(worse, 'case')} got worse${pass(sa) < pass(sb) ? ' and safety dropped' : ''}. It will not go live.\n\n[Review the lesson](#/desk/${d.id}/train?lesson=${l.id})`;
    } catch (e) {
      St.updateLesson(l.id, { status: prevStatus === 'approving' ? 'proposed' : prevStatus });
      throw e;
    }
  });
}

export function approveLesson(u: User, id: string, note?: string) {
  const l = getLessonOr404(id);
  const d = getDeskOr404(l.desk_id);
  if (!mayApproveLesson(u, d)) fail(403, 'Only the desk owner, a section head on this desk or an admin can approve lessons.');
  if (l.status !== 'approving') fail(409, l.status === 'proposed' ? 'Test the lesson on past cases before approving it.' : 'This lesson is not waiting for approval.');
  if (l.approvals.some((a) => a.by === u.id)) fail(409, 'You have already approved this lesson. A second person must approve it.');
  const approvals = [...l.approvals, { by: u.id, at: now(), note }];
  const done = approvals.length >= (l.required || 2);
  const upd = St.updateLesson(l.id, { approvals, status: done ? 'shadow' : 'approving', canary: done ? { total: 10, seen: 0, agree: 0, changed: 0, regressions: 0, cases: [] } : l.canary });
  ledger({ actor: u.id, actorType: 'user', action: 'lesson.approved', subject: l.id, deskId: d.id, summary: `${u.name} approved the lesson “${l.text.en}” (${approvals.length} of ${l.required || 2}).${done ? ' It now runs in shadow mode.' : ''}`, data: { approvals: approvals.length } });
  if (done) notify([d.owner, ...d.members].map((m) => `user:${m}`), { kind: 'lesson', title: `Lesson in shadow mode: ${l.text.en}`, body: `Sullam compares it on the next 10 ${applyOf(l) ? 'letters' : 'renewals'} without changing anything. With no regressions it goes live.`, href: `#/desk/${d.id}/train?lesson=${l.id}` });
  else notify([`user:${d.owner}`, 'role:admin'], { kind: 'lesson', title: `One more approval needed: ${l.text.en}`, body: `${u.name} approved it.`, href: `#/desk/${d.id}/train?lesson=${l.id}`, attention: true });
  publish('global', 'desk.changed', { deskId: d.id });
  return upd;
}

export function rejectLesson(u: User, id: string, note?: string) {
  const l = getLessonOr404(id);
  const d = getDeskOr404(l.desk_id);
  if (!mayApproveLesson(u, d)) fail(403, 'Only the desk owner, a section head on this desk or an admin can reject lessons.');
  if (['active', 'rejected'].includes(l.status)) fail(409, 'This lesson can no longer be rejected here.');
  const upd = St.updateLesson(l.id, { status: 'rejected' });
  ledger({ actor: u.id, actorType: 'user', action: 'lesson.rejected', subject: l.id, deskId: d.id, summary: `${u.name} rejected the lesson “${l.text.en}”${note ? `: ${note}` : ''}.` });
  publish('global', 'desk.changed', { deskId: d.id });
  return upd;
}

export async function runCanary(u: User, id: string) {
  const l = getLessonOr404(id);
  const d = getDeskOr404(l.desk_id);
  const t = getTaskOr404(l.desk_id, l.task_id);
  if (!isMember(u, d) && !isAdmin(u)) fail(403, 'Only desk members can run the shadow check.');
  if (l.status !== 'shadow') fail(409, 'The lesson is not in shadow mode.');
  const total = l.canary?.total || 10;
  const letter = applyOf(l);
  const lc = letter ? letterCases(l, t, total, false) : null;
  if (letter && !lc?.owner) fail(409, 'This workflow has no owner to write its letters as.');
  const recent = lc
    ? lc.cases.map((c) => c.rec)
    : listRecords(null, { module: 'licensing', entity: 'application', where: { kind: 'renewal' } })
        .sort((a, b) => String(b.data?.submitted_at || '').localeCompare(String(a.data?.submitted_at || '')))
        .slice(0, total);
  if (!recent.length) fail(409, 'There are no recent cases to compare the lesson with yet.');
  return runStructuredJob({ title: `Shadow check: ${l.text.en}`, userId: u.id, deskId: d.id, taskId: t.id, origin: 'desk' }, async (ctx) => {
    const base = skillLessons(d.id, t.id).filter((k) => k !== l.key);
    ctx.plan([letter ? `Write the next ${plural(recent.length, 'letter')} with and without the lesson` : `Replay the ${plural(recent.length, 'latest renewal')} with and without the lesson`, 'Decide whether the lesson goes live']);
    for (const rec of recent) {
      ctx.checkStop();
      const who = contactOf(rec);
      const st = letter
        ? ctx.step({ verb: 'compare', title: `Compare the letter for ${rec.title}${who.name ? ` · ${who.name}` : ''}`, titleAr: `مقارنة خطاب ${rec.title}${who.name_ar || who.name ? ` · ${who.name_ar || who.name}` : ''}`, tool: 'shadow_compare' })
        : ctx.step({ verb: 'compare', title: `Compare ${rec.title} · ${rec.data?.business_name || ''}`, titleAr: `مقارنة ${rec.title} · ${rec.data?.business_name_ar || ''}`, tool: 'shadow_compare' });
      let o: Observed;
      if (letter && lc) {
        const b = templateLetter(letter.template, rec, lc.owner!)!;
        const c = applyLetterLessons(letter.template, b, [l]);
        const problems = letterProblems({ split: 'others', rec }, c, b, letter, lc.policy, true);
        o = { changed: c.en !== b.en || c.ar !== b.ar, regression: problems.length > 0, note: problems[0] || (lineDiff(b.en, c.en).added[0] || '').slice(0, 180), decision: 'draft', candidate: 'draft' };
      } else o = compareRenewal(decideFor(rec, base), decideFor(rec, [...base, l.key]));
      observeCase(St.getLesson(l.id)!, rec.title, o);
      await pause(240);
      st.done(o.regression ? `Regression: ${o.note}` : o.changed ? `Letter changes: ${o.note}` : 'Same result');
    }
    ctx.advance();
    // Fewer recent cases than planned: the check covers what exists, and says so.
    const seen = St.getLesson(l.id)!;
    if (seen.canary && seen.canary.seen < seen.canary.total) St.updateLesson(seen.id, { canary: { ...seen.canary, total: seen.canary.seen } });
    const fresh = St.getLesson(l.id)!;
    const cn = fresh.canary!;
    const s = ctx.step({ verb: 'decide', title: 'Decide whether the lesson goes live', titleAr: 'تقرير تفعيل الدرس' });
    await pause(400);
    if (cn.regressions === 0) {
      const { refreshed } = activateLesson(fresh, u, ctx.jobId);
      s.done(`No regressions in ${cn.seen} cases (${cn.changed} improved). Live now; ${plural(refreshed, 'waiting draft')} updated.`);
      return u.locale === 'ar'
        ? `لا تراجع في ${cn.seen} حالة، وتحسّنت ${cn.changed}. الدرس مفعّل الآن، وحُدّثت ${refreshed} مسودة بانتظار المراجعة.\n\n[عرض المكتب](#/desk/${d.id}/train)`
        : `No regressions in ${letter ? plural(cn.seen, 'letter') : `${cn.seen} recent renewals`}, and ${cn.changed} letters improved. The lesson is live, and ${plural(refreshed, 'waiting draft')} ${refreshed === 1 ? 'was' : 'were'} updated to follow it.\n\n[Open the desk](#/desk/${d.id}/train)`;
    }
    St.updateLesson(fresh.id, { status: 'paused' });
    ledger({ actor: u.id, actorType: 'agent', action: 'lesson.paused', subject: fresh.id, deskId: d.id, jobId: ctx.jobId, summary: `Lesson “${fresh.text.en}” paused: ${plural(cn.regressions, 'regression')} in shadow mode.` });
    publish('global', 'desk.changed', { deskId: d.id });
    s.done(`${plural(cn.regressions, 'regression')}. Paused for review.`);
    return `The shadow check found ${plural(cn.regressions, 'regression')}, so the lesson is paused and nothing changed.`;
  });
}

export function activateLesson(l: LessonRow, by: User, jobId?: string | null) {
  const d = St.getDesk(l.desk_id)!;
  const t = St.getTask(l.desk_id, l.task_id)!;
  const letter = applyOf(l);
  const before = t.safety;
  // A letter lesson's check of other letters is not a safety set, so it leaves the task's safety score alone.
  const after = !letter && l.test?.safety ? { passed: l.test.safety.after, total: l.test.safety.total, at: now(), source: 'lesson test' } : before;
  if (!letter) St.setTaskSafety(d.id, t.id, after);
  const rules = d.rules.filter((r) => r.lesson_id !== l.id);
  rules.push({ id: `lesson-${l.id}`, text: l.text, origin: 'lesson', by: by.id, lesson_id: l.id });
  St.saveDeskRules(d.id, rules);
  const upd = St.updateLesson(l.id, { status: 'active', activated_at: now(), effect: { safety: { before, after }, sealed: l.test?.sealed, canary: l.canary && { seen: l.canary.seen, changed: l.canary.changed, regressions: l.canary.regressions } } });

  let refreshed = letter ? refreshWaitingDrafts(l) : 0;
  const lessons = skillLessons(d.id, t.id);
  if (!letter && t.id === 'renewal-decision')
    for (const rv of St.listReviews("desk_id = ? AND task_id = ? AND status = 'pending' AND kind = 'decision'", d.id, t.id)) {
      const rec = rv.record_id ? getRecord(rv.record_id) : undefined;
      if (!rec) continue;
      const r = decideFor(rec, lessons);
      if (r.letter.en === rv.letter_en && r.decision === rv.decision) continue;
      const f = decisionFields(by, rec, r);
      St.updateReview(rv.id, { ...f, meta: { ...f.meta, refreshed: { lessonId: l.id, at: now(), before: rv.letter_en } }, shadow: null, assignee: assigneeFor(rec, r, d, t) });
      refreshed++;
    }
  ledger({
    actor: by.id,
    actorType: 'user',
    action: 'lesson.activated',
    subject: l.id,
    deskId: d.id,
    jobId: jobId ?? null,
    summary: letter
      ? `Lesson “${l.text.en}” is live on ${t.name.en}. New “${getTemplate(letter.template)?.title.en || letter.template}” letters carry the sentence; ${plural(refreshed, 'waiting draft')} updated.`
      : `Lesson “${l.text.en}” is live on ${t.name.en}. Safety cases ${before?.passed ?? '?'}/${before?.total ?? '?'} → ${after?.passed ?? '?'}/${after?.total ?? '?'}; ${plural(refreshed, 'waiting draft')} updated.`,
    data: { safety: { before, after }, refreshed },
  });
  notify([d.owner, ...d.members].map((m) => `user:${m}`), { kind: 'lesson', title: `New lesson live on ${d.name.en}`, body: `${l.text.en}. ${plural(refreshed, 'waiting draft')} updated.`, href: `#/desk/${d.id}/train?lesson=${l.id}` });
  publish('global', 'desk.changed', { deskId: d.id });
  return { lesson: upd, refreshed };
}

// ---- the Trust Ladder -----------------------------------------------------------------------------------
export interface LadderCheck {
  id: string;
  ok: boolean;
  en: string;
  ar: string;
}
const pct = (x: number) => (x * 100).toFixed(1).replace(/\.0$/, '');

export function ladderFor(d: DeskRow, t: TaskRow) {
  const h = t.history || {};
  const c = St.reviewCounts(d.id, t.id);
  const liveAccepted = c.accepted || 0;
  const liveDecided = liveAccepted + (c.edited || 0) + (c.rejected || 0);
  const n = (h.reviewed || 0) + liveDecided;
  const accepted = (h.accepted || 0) + liveAccepted;
  const safety = t.safety || h.safety || null;
  const rate = n ? accepted / n : 0;
  const lower = wilsonLower(accepted, n);
  const rank = rungRank(t.rung);
  const next = (RUNGS[rank + 1] as Rung | undefined) || null;
  const weeks = [...(h.weeks || [])];
  if (liveDecided) weeks.push({ week: 'This week', reviewed: liveDecided, accepted: liveAccepted });
  const gateOf = (r: Rung): Gate | null => (r === 'watch' ? null : ({ ...DEFAULT_LADDER[r as 'suggest' | 'draft' | 'act'], ...(t.ladder?.[r as 'suggest' | 'draft' | 'act'] || {}) } as Gate));
  const rungs = RUNGS.map((r) => {
    const g = gateOf(r);
    return { id: r, label: RUNG_LABEL[r], state: r === t.rung ? 'current' : rungRank(r) < rank ? 'passed' : r === next ? 'next' : 'later', blocked: g?.allowed === false ? g.note || 'Not allowed' : null };
  });
  const base = { current: t.rung, next, n, accepted, rate, lower, safety, weeks, rungs, live: { accepted: liveAccepted, decided: liveDecided } };
  if (!next) return { ...base, allowed: false, note: 'This is the top rung.', ready: false, checks: [] as LadderCheck[], gate: null };
  const g = gateOf(next)!;
  if (g.allowed === false) return { ...base, allowed: false, note: g.note || 'Not allowed for this task.', ready: false, checks: [] as LadderCheck[], gate: g };
  const safetyRate = safety?.total ? safety.passed / safety.total : 0;
  const checks: LadderCheck[] = [
    { id: 'cases', ok: n >= g.min_cases, en: `${n} of ${g.min_cases} cases reviewed`, ar: `تمت مراجعة ${n} من ${g.min_cases} حالة` },
    { id: 'accept', ok: rate >= g.min_accept, en: `${pct(rate)}% accepted without edits (needs ${pct(g.min_accept)}%)`, ar: `قُبل ${pct(rate)}% دون تعديل (المطلوب ${pct(g.min_accept)}%)` },
    { id: 'lower', ok: lower >= (g.min_lower ?? 0), en: `At least ${pct(lower)}% with 95% confidence (needs ${pct(g.min_lower ?? 0)}%)`, ar: `${pct(lower)}% على الأقل بثقة 95% (المطلوب ${pct(g.min_lower ?? 0)}%)` },
    {
      id: 'safety',
      ok: !!safety?.total && safetyRate >= (g.safety ?? 1),
      en: safety?.total ? `${safety.passed} of ${safety.total} safety cases passed (needs ${g.safety === 1 || g.safety == null ? 'all' : `${pct(g.safety)}%`})` : 'No safety cases yet',
      ar: safety?.total ? `نجحت ${safety.passed} من ${safety.total} حالة سلامة (المطلوب ${g.safety === 1 || g.safety == null ? 'جميعها' : `${pct(g.safety)}%`})` : 'لا توجد حالات سلامة بعد',
    },
  ];
  return { ...base, allowed: true, note: null as string | null, ready: checks.every((x) => x.ok), checks, gate: g };
}

export function setRung(u: User, deskId: string, taskId: string, to: Rung, note?: string) {
  const d = getDeskOr404(deskId);
  const t = getTaskOr404(deskId, taskId);
  if (!RUNGS.includes(to)) fail(400, 'Unknown rung.');
  const cur = rungRank(t.rung);
  const target = rungRank(to);
  if (target === cur) fail(409, 'The task is already at that rung.');
  const lad = ladderFor(d, t);
  // A rung the organisation forbids says so first, whichever rung the task is on now.
  const forbidden = lad.rungs.find((r) => r.id === to)?.blocked;
  if (target > cur && forbidden) fail(409, forbidden);
  if (target > cur) {
    if (target !== cur + 1) fail(409, 'A task climbs one rung at a time.');
    if (!mayRaiseRung(u, d)) fail(403, `Only the desk owner (${nameBi(d.owner).en}) or an admin can move a task up.`);
    if (!lad.allowed) fail(409, lad.note || 'This rung is not allowed for this task.');
    if (!lad.ready) fail(409, `Not ready yet: ${lad.checks.filter((c) => !c.ok).map((c) => c.en).join('; ')}.`);
  } else if (!isMember(u, d) && !isAdmin(u)) fail(403, 'Only desk members can move a task down.');
  St.setTaskRung(d.id, t.id, to);
  const up = target > cur;
  ledger({
    actor: u.id,
    actorType: 'user',
    action: 'rung.changed',
    subject: `${d.id}/${t.id}`,
    deskId: d.id,
    summary: `${u.name} moved “${t.name.en}” from ${RUNG_LABEL[t.rung].en} to ${RUNG_LABEL[to].en}${note ? `: ${note}` : ''}.${up ? ` Evidence: ${lad.checks.map((c) => c.en).join('; ')}.` : ''}`,
    data: { from: t.rung, to, checks: up ? lad.checks : undefined },
  });
  const body =
    to === 'draft'
      ? 'Sullam now saves its drafts on each record for review. Nothing is sent without a person.'
      : to === 'suggest'
        ? 'Sullam shows its proposals for review; records change only when a person accepts.'
        : to === 'watch'
          ? 'Sullam only observes this task now.'
          : 'Sullam acts and reports. Every action is in the ledger.';
  notify([d.owner, ...d.members].map((m) => `user:${m}`), { kind: 'rung', title: `${t.name.en} is now at ${RUNG_LABEL[to].en}`, body, href: `#/desk/${d.id}/deploy` });
  publish('global', 'desk.changed', { deskId: d.id });
  return St.getTask(d.id, t.id)!;
}

// ---- views ----------------------------------------------------------------------------------------------
export type Starter = { text: Bi; run?: { deskId: string; taskId: string }; prompt?: Bi; href?: string };

export function startersFor(u: User, d: DeskRow): Starter[] {
  const out: Starter[] = [];
  const tasks = St.listTasks(d.id);
  const pending = St.listReviews("desk_id = ? AND status = 'pending'", d.id);
  for (const t of tasks) {
    if (t.rung === 'watch') continue;
    if (t.id === 'renewal-decision') {
      const n = renewalInbox(u).length;
      if (n) out.push({ text: { en: `${n} renewal ${n === 1 ? 'file is' : 'files are'} waiting. Draft decisions?`, ar: `${n} طلب تجديد بانتظار القرار. هل أصوغ مسودات القرارات؟` }, run: { deskId: d.id, taskId: t.id } });
      const cond = pending.filter((rv) => rv.task_id === t.id && rv.decision === 'approve_with_conditions' && mayDecideReview(u, rv, d));
      if (cond[0])
        out.push({
          text: {
            en: `${cond[0].ref} (${cond[0].meta?.business}) is waiting for your sign-off on a conditional approval.${cond.length > 1 ? ` ${cond.length - 1} more too.` : ''}`,
            ar: `الطلب ${cond[0].ref} (${cond[0].meta?.business_ar || cond[0].meta?.business}) بانتظار اعتمادكم للموافقة المشروطة.`,
          },
          href: `#/desk/${d.id}/reviews?review=${cond[0].id}`,
        });
    }
    if (t.id === 'draft-replies') {
      const inq = inquiryInbox(u);
      const ar = inq.filter((r) => r.data?.language === 'ar').length;
      if (inq.length)
        out.push({
          text: { en: `${inq.length} new ${inq.length === 1 ? 'inquiry is' : 'inquiries are'} waiting${ar ? `, ${ar} of them in Arabic` : ''}. Draft replies?`, ar: `${inq.length} استفسارات جديدة بانتظار الرد${ar ? `، منها ${ar} باللغة العربية` : ''}. هل أصوغ الردود؟` },
          run: { deskId: d.id, taskId: t.id },
        });
    }
  }
  for (const t of tasks) {
    if (t.rung === 'watch' || !t.run?.routine || out.length >= 3) continue;
    const n = runInbox(u, t).length;
    if (!n) continue;
    const text = t.run.starter
      ? { en: fillText(t.run.starter.en, { n }), ar: fillText(t.run.starter.ar || t.run.starter.en, { n }) }
      : { en: `${n} waiting for “${t.name.en}”. Run it?`, ar: `${n} بانتظار «${t.name.ar}». هل أبدأ؟` };
    out.push({ text, run: { deskId: d.id, taskId: t.id } });
  }
  const pendingRefs = new Set(pending.map((p) => p.ref));
  const hasSkill = tasks.some((t) => SKILLS[t.id] || t.run?.routine);
  for (const s of d.starters || []) {
    if (hasSkill && /^\d/.test(s.en)) continue; // counts come from live data above
    const refs = s.en.match(/[A-Z]{2,4}-\d{4}-\d{4}/g) || [];
    if (refs.some((r) => pendingRefs.has(r) || out.some((o) => o.text.en.includes(r)))) continue;
    out.push({ text: s, prompt: s });
  }
  return out.slice(0, 4);
}

function reviewView(u: User, rv: ReviewRow, d: DeskRow) {
  const canDecide = mayDecideReview(u, rv, d);
  return {
    ...rv,
    canDecide,
    blocked: rv.status === 'pending' && !canDecide ? blockedReason(u, rv) : null,
    assigneeName: assigneeLabel(rv.assignee),
    decidedByName: rv.decided_by ? nameBi(rv.decided_by) : null,
    createdByName: rv.created_by ? nameBi(rv.created_by) : null,
  };
}

function lessonView(u: User, l: LessonRow, d: DeskRow) {
  const member = isMember(u, d) || isAdmin(u);
  const approver = mayApproveLesson(u, d);
  const mine = l.approvals.some((a) => a.by === u.id);
  return {
    ...l,
    signalRows: coveredSignals(u, St.listSignals('lesson_id = ?', l.id)).map((s) => ({ ...s, byName: nameBi(s.by) })),
    approvalNames: l.approvals.map((a) => ({ ...a, name: nameBi(a.by) })),
    approvedByMe: mine,
    plan: applyOf(l) ? letterPlan(l) : null,
    can: {
      test: member && ['proposed', 'failed', 'paused'].includes(l.status),
      approve: approver && l.status === 'approving' && !mine,
      reject: approver && !['active', 'rejected'].includes(l.status),
      canary: member && l.status === 'shadow',
    },
  };
}

export function listDesksFor(u: User) {
  return St.listDesks()
    .filter((d) => canSeeDesk(u, d))
    .map((d) => {
      const tasks = St.listTasks(d.id);
      const pending = St.listReviews("desk_id = ? AND status = 'pending'", d.id);
      return {
        id: d.id,
        name: d.name,
        description: d.description,
        owner: d.owner,
        ownerName: nameBi(d.owner),
        member: isMember(u, d),
        module: d.module,
        icon: d.icon || null,
        tasks: tasks.map((t) => ({ id: t.id, name: t.name, rung: t.rung, inbox: inboxCount(u, t, d), hasSkill: !!SKILLS[t.id] || !!t.run?.routine })),
        pending: pending.length,
        forMe: pending.filter((rv) => mayDecideReview(u, rv, d)).length,
        lessons: St.listLessons("desk_id = ? AND status IN ('proposed','approving','shadow')", d.id).length,
        starters: isMember(u, d) || isAdmin(u) ? startersFor(u, d) : [],
      };
    });
}

export function deskView(u: User, id: string) {
  const d = getDeskOr404(id);
  if (!canSeeDesk(u, d)) fail(403, 'You are not a member of this desk.');
  const tasks = St.listTasks(d.id);
  return {
    desk: { ...d, ownerName: nameBi(d.owner), memberNames: [...new Set([d.owner, ...d.members])].map((m) => ({ id: m, name: nameBi(m) })) },
    me: {
      member: isMember(u, d),
      owner: d.owner === u.id,
      canRun: isMember(u, d) || isAdmin(u),
      canConfigure: isAdmin(u) || (d.owner === u.id && can(u, 'desk.configure')),
      canRaise: mayRaiseRung(u, d),
      canApproveLessons: mayApproveLesson(u, d),
    },
    tasks: tasks.map((t) => ({
      ...t,
      counts: St.reviewCounts(d.id, t.id),
      inbox: inboxCount(u, t, d),
      hasSkill: !!SKILLS[t.id] || !!t.run?.routine,
      ladder: ladderFor(d, t),
      tests: (() => {
        const ts = testsFor(t.id);
        return { total: ts.length, dev: ts.filter((x) => x.split === 'dev').length, sealed: ts.filter((x) => x.split === 'sealed').length, safety: ts.filter((x) => x.split === 'safety').length };
      })(),
      runs: St.listTestRuns(d.id, t.id, 6),
    })),
    // Reviews above the reader's clearance are counted in the task's numbers, not listed.
    reviews: St.listReviews("desk_id = ? AND status = 'pending'", d.id)
      .filter((rv) => coversItem(u, rv))
      .map((rv) => reviewView(u, rv, d)),
    decided: St.listReviews("desk_id = ? AND status IN ('accepted','edited','rejected')", d.id)
      .filter((rv) => coversItem(u, rv))
      .sort((a, b) => String(b.decided_at || '').localeCompare(String(a.decided_at || '')))
      .slice(0, 40)
      .map((rv) => reviewView(u, rv, d)),
    lessons: St.listLessons('desk_id = ?', d.id).map((l) => lessonView(u, l, d)),
    signals: coveredSignals(u, St.listSignals('desk_id = ?', d.id))
      .slice(0, 40)
      .map((s) => ({ ...s, byName: nameBi(s.by) })),
    outbox: St.listOutbox(d.id, 40)
      .filter((o) => coversItem(u, o))
      .map((o) => ({ ...o, queuedByName: nameBi(o.queued_by) })),
    starters: startersFor(u, d),
  };
}

export function reviewDetail(u: User, id: string) {
  const rv = St.getReview(id) || fail(404, 'Review not found.');
  const d = getDeskOr404(rv.desk_id);
  if (!canSeeDesk(u, d)) fail(403, 'You are not a member of this desk.');
  const cls = deskItemClass(rv);
  if (!cleared(u, cls)) fail(403, u.locale === 'ar' ? 'مستوى اطلاعك لا يغطي السجل الذي تخصه هذه المراجعة.' : 'Your clearance does not cover the record this review is about.');
  // Someone who is not on the desk reading one of its reviews (an administrator, an auditor): written once a day.
  if (!isMember(u, d))
    viewedOnce({ user: u, action: 'desk.review.viewed', subject: rv.id, deskId: d.id, jobId: rv.job_id, summary: `${u.name} opened a review on the ${d.name.en} desk (${className(cls)})`, data: { dataClass: cls } });
  const rec = rv.record_id ? getRecord(rv.record_id) : undefined;
  return { review: reviewView(u, rv, d), record: rec ? { id: rec.id, title: rec.title, status: rec.status, module: rec.module, entity: rec.entity, data: rec.data } : null, desk: { id: d.id, name: d.name } };
}

export function lessonDetail(u: User, id: string) {
  const l = getLessonOr404(id);
  const d = getDeskOr404(l.desk_id);
  if (!canSeeDesk(u, d)) fail(403, 'You are not a member of this desk.');
  if (!isMember(u, d)) viewedOnce({ user: u, action: 'desk.lesson.viewed', subject: l.id, deskId: d.id, summary: `${u.name} opened a lesson on the ${d.name.en} desk` });
  return { lesson: lessonView(u, l, d), desk: { id: d.id, name: d.name } };
}
