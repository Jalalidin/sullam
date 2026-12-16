// Desk tools for chat. desk_draft lets anyone on the Licensing desk ask for a decision in plain
// words ("Draft a decision for TL-2026-0411"); the draft lands in the same review queue as the
// desk's own runs. send_letter queues the letter for an accepted draft, and always needs a person.
import { contactOf } from '../modules/contact.ts';
import { registerTool, type ToolContext } from '../agent/tools.ts';
import { canSee, rungRank, RUNG_LABEL, type User } from '../policy.ts';
import type { DataClass } from '../config.ts';
import { getRecord, type RecordRow } from '../records.ts';
import { resolveRecord, updateRecordAs } from '../modules/registry.ts';
import { publish } from '../events.ts';
import * as St from './store.ts';
import { applyDecision, assigneeLabel, blockedReason, createDecisionReview, decideFor, editReview, isMember, mayDecideReview, skillLessons } from './engine.ts';
import { DECISION_LABEL } from './renewal.ts';
import { getJob } from '../agent/store.ts';

const TASK = 'renewal-decision';
const isAdmin = (u: User) => u.roles.includes('admin');
/** Answer in the language the request was written in; fall back to the person's own setting. */
const arabicFor = (ctx: ToolContext) => {
  const prompt = ctx.jobId ? getJob(ctx.jobId)?.prompt : undefined;
  return prompt && /\p{L}/u.test(prompt) ? /[\u0600-\u06FF]/.test(prompt) : ctx.user.locale === 'ar';
};

function renewalTask() {
  const t = St.findTask(TASK);
  const d = t ? St.getDesk(t.desk_id) : undefined;
  return t && d ? { t, d } : null;
}

function findRenewal(user: User, ref: string): RecordRow | { error: string } {
  const r = resolveRecord(ref.trim(), { module: 'licensing', entity: 'application' }) || resolveRecord(ref.trim());
  if (!r || !canSee(user, r.classification, r.acl)) return { error: `No application "${ref}" that ${user.name} can open.` };
  if (r.module !== 'licensing' || r.entity !== 'application') return { error: `${r.title} is not a licence application.` };
  if (r.data?.kind !== 'renewal') return { error: `${r.title} is a ${String(r.data?.kind || 'new').replace(/_/g, ' ')} application. This desk drafts decisions for renewals only; new licences are still at the Watch rung.` };
  return r;
}

/** The pending decision for a record, a review id, or a reference. */
function pendingReviewOf(user: User, idOrRef: string) {
  const key = String(idOrRef || '').trim();
  if (key.startsWith('rv_')) return St.getReview(key);
  const rec = getRecord(key) || resolveRecord(key, { module: 'licensing', entity: 'application' }) || resolveRecord(key);
  if (!rec || !canSee(user, rec.classification, rec.acl)) return undefined;
  return St.pendingReviewFor(TASK, rec.id) || St.pendingReviewFor('draft-replies', rec.id);
}

const reviewHref = (deskId: string, id: string) => `#/desk/${deskId}/reviews?review=${id}`;

export function registerDeskTools() {
  registerTool({
    name: 'desk_draft',
    title: { en: 'Draft a renewal decision', ar: 'صياغة قرار تجديد' },
    description:
      'Check one trade licence renewal (by reference, e.g. TL-2026-0411) against the current policy and draft the decision and bilingual letter. ' +
      'The draft goes to the desk review queue for a person; nothing is sent. Returns the decision line, then "---", then the letter.',
    parameters: { type: 'object', properties: { ref: { type: 'string', description: 'Application reference, e.g. TL-2026-0411' } }, required: ['ref'] },
    // Drafting into the review queue changes nothing outside Sullam, so it works from Suggest up.
    risk: 'own',
    source: 'desk',
    moduleId: 'licensing',
    available: () => !!renewalTask(),
    guard: (_a, ctx) => {
      const x = renewalTask();
      if (!x) return 'No desk handles renewal decisions in this workspace.';
      if (!isMember(ctx.user, x.d) && !isAdmin(ctx.user)) return `Only members of the ${x.d.name.en} can ask for drafts.`;
      if (x.t.rung === 'watch') return `“${x.t.name.en}” is at the Watch rung, so Sullam only observes it.`;
      return null;
    },
    preview: (a) => `Draft the decision for ${a?.ref ?? 'the application'}`,
    handler: async (args, ctx: ToolContext) => {
      const x = renewalTask()!;
      const found = findRenewal(ctx.user, String(args?.ref || ''));
      if ('error' in found) return { content: found.error, summary: found.error, isError: true };
      const rec = found;
      ctx.touchClass(rec.classification as DataClass);
      const r = decideFor(rec, skillLessons(x.d.id, x.t.id));
      const rv = createDecisionReview(ctx.user, x.d, rec, r, { jobId: ctx.jobId ?? null, by: ctx.user.id });
      ctx.cite({ recordId: rec.id, title: `${rec.title} · ${rec.data?.business_name || ''}`.trim(), url: `#/record/${rec.id}`, classification: rec.classification });
      for (const s of rv.sources || []) ctx.cite(s);

      const saved = rungRank(x.t.rung) >= rungRank('draft');
      if (saved) {
        try {
          updateRecordAs({ kind: 'agent', user: ctx.user, jobId: ctx.jobId ?? null }, rec.id, { draft_decision: r.decision, draft_letter: r.letter.en, status: 'drafted' }, { note: 'Draft decision saved by Sullam' });
        } catch {
          /* the review queue still has the draft */
        }
      }
      publish('global', 'desk.changed', { deskId: x.d.id });
      const ar = arabicFor(ctx);
      const who = assigneeLabel(rv.assignee);
      const where = ar
        ? `حُفظت المسودة في قائمة المراجعة لدى ${who.ar}${saved ? ' وعلى السجل' : ''}. لم يُرسل أي شيء. [فتح في المراجعات](${reviewHref(x.d.id, rv.id)})`
        : `Saved in the review queue for ${who.en}${saved ? ' and on the record' : ''}. Nothing was sent. [Open in Reviews](${reviewHref(x.d.id, rv.id)})`;
      const rungNote = ar ? `الدرجة الحالية: ${RUNG_LABEL[x.t.rung].ar}` : `Task rung: ${RUNG_LABEL[x.t.rung].en}`;
      const head = `**${ar ? r.head.ar : r.head.en}** (${rec.title})\n\n${where}\n${rungNote}`;
      return {
        content: `${head}\n---\n${ar ? r.letter.ar : r.letter.en}`,
        summary: `${DECISION_LABEL[r.decision].en} · ${rec.title}${r.needsSectionHead ? ' · needs Section Head sign-off' : ''}`,
        data: {
          reviewId: rv.id,
          recordId: rec.id,
          decision: r.decision,
          href: reviewHref(x.d.id, rv.id),
          summary: { en: `${DECISION_LABEL[r.decision].en} · ${rec.title}`, ar: `${DECISION_LABEL[r.decision].ar} · ${rec.title}` },
        },
      };
    },
  });

  registerTool({
    name: 'send_letter',
    title: { en: 'Send the decision letter', ar: 'إرسال خطاب القرار' },
    description:
      'Accept the pending draft for a record (or review id) and queue its letter to the applicant. Always needs a person to approve. ' +
      'Conditional approvals also need the Section Head’s sign-off first.',
    parameters: { type: 'object', properties: { id: { type: 'string', description: 'Record id, reference (TL-2026-0411) or review id' } }, required: ['id'] },
    risk: 'external',
    alwaysApprove: true,
    source: 'desk',
    moduleId: 'licensing',
    available: () => !!St.findTask(TASK) || !!St.findTask('draft-replies'),
    guard: (a, ctx) => {
      const rv = pendingReviewOf(ctx.user, a?.id);
      if (!rv) return `There is no draft waiting for ${a?.id ?? 'that record'}. Draft the decision first.`;
      if (rv.status !== 'pending') return 'This draft has already been decided.';
      if (!mayDecideReview(ctx.user, rv)) return `${blockedReason(ctx.user, rv).en} It is waiting in the review queue.`;
      return null;
    },
    preview: (a, ctx) => {
      const rv = pendingReviewOf(ctx.user, a?.id);
      const rec = rv?.record_id ? getRecord(rv.record_id) : undefined;
      const c = contactOf(rec);
      if (!rv) {
        const id = a?.id ?? 'that record';
        return { en: `Send the letter for ${id}`, ar: `إرسال الخطاب الخاص بـ ${id}` };
      }
      const to = `${c.name ? ` to ${c.name}` : ''}${c.email ? ` (${c.email})` : ''}`;
      const toAr = `${c.name ? ` إلى ${c.name}` : ''}${c.email ? ` (${c.email})` : ''}`;
      return { en: `Send the ${rv.ref} letter${to}`, ar: `إرسال خطاب ${rv.ref}${toAr}` };
    },
    // The approval card shows the letter in both languages and lets the approver edit it first.
    draft: (a, ctx) => {
      const rv = pendingReviewOf(ctx.user, a?.id);
      if (!rv || rv.status !== 'pending') return null;
      const rec = rv.record_id ? getRecord(rv.record_id) : undefined;
      const c = contactOf(rec);
      const to = c.email || c.name || null;
      const subject = rv.kind === 'reply' ? `Re: ${rv.head || rv.ref}` : `${rv.ref} · ${DECISION_LABEL[rv.decision as keyof typeof DECISION_LABEL]?.en || rv.decision}`;
      const subjectAr = rv.kind === 'reply' ? `رد: ${rv.head_ar || rv.head || rv.ref}` : `${rv.ref} · ${DECISION_LABEL[rv.decision as keyof typeof DECISION_LABEL]?.ar || rv.decision}`;
      return {
        to: to ? String(to) : null,
        subject,
        subject_ar: subjectAr,
        // The letter is about the record: its card is marked at least the record's class.
        dataClass: rec?.classification || null,
        body: rv.letter_en || rv.letter_ar || '',
        body_ar: rv.letter_en ? rv.letter_ar || null : null,
        editable: rv.letter_en && rv.letter_ar ? ['body', 'body_ar'] : ['body'],
      };
    },
    handler: async (args, ctx) => {
      const rv = pendingReviewOf(ctx.user, args?.id);
      if (!rv || rv.status !== 'pending') return { content: 'The draft is no longer waiting; nothing was queued.', summary: 'Nothing to send', isError: true };
      // Send what the person approved. Their edits go through the desk's edit path, so it learns from them.
      const ap = ctx.approved;
      const mapped = ap && !rv.letter_en ? { letter_ar: ap.draft.body } : ap ? { letter_en: ap.draft.body, ...(rv.letter_ar ? { letter_ar: ap.draft.body_ar ?? rv.letter_ar } : {}) } : null;
      // Who approved this very letter on its card, if anyone did. The second check or "similar actions" lets it go
      // without a person seeing it, so an AI label (server/labels.ts) then names no reviewer.
      const reviewedBy = ctx.personApproved ? ctx.approvedBy || null : null;
      const done = ap?.edited && mapped ? editReview(ctx.user, rv.id, mapped, { jobId: ctx.jobId ?? null, via: 'chat', reviewedBy }).review : applyDecision(ctx.user, rv, 'accepted', { en: rv.letter_en || '', ar: rv.letter_ar || '' }, { jobId: ctx.jobId ?? null, via: 'chat', reviewedBy });
      const ar = arabicFor(ctx);
      const content = ar
        ? `وُضع خطاب ${done.ref} في صندوق الصادر. لا يوجد اتصال بريد صادر في هذا التثبيت، لذا ينتظر الخطاب في صندوق الصادر لدى ${St.getDesk(rv.desk_id)?.name.ar}. [عرض صندوق الصادر](#/desk/${rv.desk_id}/deploy)`
        : `Queued in the outbox: the ${done.ref} letter. This installation has no outgoing mail connection, so it waits in the ${St.getDesk(rv.desk_id)?.name.en} outbox. [View the outbox](#/desk/${rv.desk_id}/deploy)`;
      return {
        content,
        summary: `Queued ${done.ref} in the outbox${ap?.edited ? ', as edited by the approver' : ''} (no mail connection)`,
        data: { reviewId: done.id, ref: done.ref, edited: !!ap?.edited, summary: { en: `Queued ${done.ref} in the outbox${ap?.edited ? ' (edited)' : ''}`, ar: `أُضيف ${done.ref} إلى صندوق الصادر${ap?.edited ? ' (بعد التعديل)' : ''}` } },
      };
    },
  });
}
