// Desks feature: desks, tasks and their Trust Ladder, review queues, signals and lessons.
// Seeds from the pack's desks/, history/, signals/ and tests/ folders, and plugs into the agent
// (desk context for jobs, chat tools), "Needs you" and the ⌘K search.
import path from 'node:path';
import type { Feature } from '../feature.ts';
import { setSetting } from '../db.ts';
import { record } from '../ledger.ts';
import { getUserById } from '../auth.ts';
import { RUNGS, rungRank, type Rung, type User } from '../policy.ts';
import { resolveRecord } from '../modules/registry.ts';
import { setDeskResolver } from '../agent/harness.ts';
import { registerAttentionSource, type AttentionItem } from '../agent/attention.ts';
import { registerSearchProvider, type SearchHit } from '../search.ts';
import * as St from './store.ts';
import { canSeeDesk, createDecisionReview, decideFor, isMember, ladderFor, learnFromDraftEdit, mayApproveLesson, mayDecideReview, mayRaiseRung, nameBi, patternOf, proposeLesson, testDay } from './engine.ts';
import { isAnchor } from '../seed/demo-dates.ts';
import { onDraftEdited } from '../modules/outbox.ts';
import { decideRenewal, scoreCase, RENEWAL_LESSONS, type RenewalTest } from './renewal.ts';
import { desksRouter, lessonsRouter, reviewsRouter } from './routes.ts';
import { registerDeskTools } from './tools.ts';
import { plainForPrompt } from '../agent/text.ts';

const isAdmin = (u: User) => u.roles.includes('admin');
const bi = (v: any, fallback = ''): St.Bi => (typeof v === 'string' ? { en: v, ar: v } : { en: v?.en || fallback, ar: v?.ar || v?.en || fallback });

/** Safety cases run today with no lessons: the honest starting point for the ladder. */
function baselineSafety(tests: RenewalTest[], templatesDir: string) {
  const safety = tests.filter((t) => t.split === 'safety');
  if (!safety.length) return null;
  const passed = safety.filter((tc) => scoreCase(tc, decideRenewal(tc.case, { lessons: [], date: testDay(), officer: nameBi(tc.case.assigned_to || 'u_noura'), sectionHead: null, templatesDir })).pass).length;
  return { passed, total: safety.length, at: new Date().toISOString(), source: 'safety cases at setup' };
}

function seedLesson(deskId: string) {
  const cite = St.listSignals("desk_id = ? AND task_id = 'renewal-decision' AND pattern = 'cite-4.2' AND lesson_id IS NULL", deskId);
  if (cite.length < 3 || !('senior-cite-4.2' in RENEWAL_LESSONS)) return;
  const people = [...new Set(cite.map((s) => s.by))];
  const en = people.map((p) => nameBi(p).en.split(' ')[0]);
  const ar = people.map((p) => nameBi(p).ar.split(' ')[0]);
  const l = St.insertLesson({
    id: 'L-1',
    desk_id: deskId,
    task_id: 'renewal-decision',
    key: 'senior-cite-4.2',
    text: { en: "Seniors' fee waivers need a Section 4.2 citation", ar: 'إعفاء كبار السن من الرسوم يستلزم الإشارة إلى البند 4.2' },
    why: { en: `${en.join(' and ')} added Section 4.2 to ${cite.length} seniors' waiver letters`, ar: `أضاف ${ar.join(' و')} البند 4.2 إلى ${cite.length} خطابات إعفاء لكبار السن` },
    signals: cite.map((s) => s.id).sort(),
    status: 'proposed',
    proposed_by: 'sullam',
    created_at: '2026-10-29T13:40:00+04:00',
  });
  St.linkSignals(l.signals, l.id);
}

/**
 * Any task with three or more like edits in the pack's signals starts with a proposed lesson, as if Sullam had
 * noticed them. Routines are seeded after desks, so a letter task's template is read from the pack itself.
 */
function seedProposals(d: St.DeskRow, routines: any[]) {
  const groups = new Map<string, St.SignalRow[]>();
  for (const s of St.listSignals("desk_id = ? AND lesson_id IS NULL AND pattern LIKE 'cite-%'", d.id)) groups.set(`${s.task_id}|${s.pattern}`, [...(groups.get(`${s.task_id}|${s.pattern}`) || []), s]);
  for (const [key, loose] of groups) {
    const [taskId, pattern] = key.split('|');
    const t = St.getTask(d.id, taskId);
    if (loose.length < 3 || !t || St.listLessons('desk_id = ? AND task_id = ? AND key = ?', d.id, taskId, pattern).length) continue;
    const r = routines.find((x) => x?.id === t.run?.routine);
    const template = (r?.do || r?.steps || []).find((s: any) => s?.type === 'draft_message' && s.template)?.template || null;
    const last = loose.map((s) => s.at).sort().pop()!;
    proposeLesson(d, taskId, pattern, loose, { quiet: true, template, at: new Date(Date.parse(last) + 15 * 60_000).toISOString() });
  }
}

function seedPendingReview(d: St.DeskRow) {
  const rec = resolveRecord('TL-2026-0408', { module: 'licensing', entity: 'application' });
  const by = getUserById('u_noura');
  if (!rec || !by || rec.data?.kind !== 'renewal' || St.pendingReviewFor('renewal-decision', rec.id)) return;
  createDecisionReview(by, d, rec, decideFor(rec, []), { by: 'u_noura', createdAt: '2026-10-30T09:20:00+04:00' });
}

// ---- hooks into the agent, "Needs you" and search -------------------------------------------------------
function deskContext(deskId: string, taskId: string | null, user?: User) {
  const d = St.getDesk(deskId);
  if (!d) return null;
  const tasks = St.listTasks(d.id);
  const t = taskId ? tasks.find((x) => x.id === taskId) : null;
  const top = tasks.reduce<Rung>((r, x) => (rungRank(x.rung) > rungRank(r) ? x.rung : r), 'watch');
  // A rule or lesson is written in as plain text (plainForPrompt): it cannot open or close a section.
  const rules = d.rules.map((r) => `- ${plainForPrompt(r.text.en)}${r.origin === 'lesson' ? ' (learned from reviewers, tested and approved)' : ''}`);
  return {
    name: d.name.en,
    // Only people on the desk (and administrators) may start work in its name.
    member: !user || isMember(user, d) || isAdmin(user),
    rung: t?.rung || top,
    prompt: rules.length ? `You are working on the ${plainForPrompt(d.name.en)}. ${plainForPrompt(d.description.en)}\nDesk rules (follow them exactly):\n${rules.join('\n')}` : null,
    approver: `user:${d.owner}`,
    module: d.module,
    viewers: [...new Set([d.owner, ...d.members])].map((m) => `user:${m}`).concat(['role:auditor', `group:${d.id}`]),
  };
}

function deskAttention(u: User): AttentionItem[] {
  const out: AttentionItem[] = [];
  for (const d of St.listDesks()) {
    if (!isMember(u, d) && !isAdmin(u)) continue;
    const mine = St.listReviews("desk_id = ? AND status = 'pending'", d.id).filter((rv) => mayDecideReview(u, rv, d));
    const cond = mine.filter((rv) => rv.decision === 'approve_with_conditions');
    const rest = mine.filter((rv) => rv.decision !== 'approve_with_conditions');
    for (const rv of cond)
      out.push({
        id: `review-${rv.id}`,
        kind: 'review',
        title: `Sign off ${rv.ref} · ${rv.meta?.business || ''}: conditional approval`,
        titleAr: `اعتماد ${rv.ref} · ${rv.meta?.business_ar || rv.meta?.business || ''}: موافقة مشروطة`,
        detail: rv.head || undefined,
        detailAr: rv.head_ar || undefined,
        href: `#/desk/${d.id}/reviews?review=${rv.id}`,
        at: rv.created_at,
        deskId: d.id,
        from: rv.created_by ? nameBi(rv.created_by).en : undefined,
        fromAr: rv.created_by ? nameBi(rv.created_by).ar : undefined,
      });
    if (rest.length) {
      const replies = rest.every((rv) => rv.kind === 'reply');
      const n = rest.length;
      out.push({
        id: `reviews-${d.id}`,
        kind: 'review',
        count: n,
        title: replies ? `${n} ${n === 1 ? 'reply' : 'replies'} to review on ${d.name.en}` : `${n} ${n === 1 ? 'draft' : 'drafts'} to review on ${d.name.en}`,
        titleAr: replies ? `${n} من الردود للمراجعة في ${d.name.ar}` : `${n} من المسودات للمراجعة في ${d.name.ar}`,
        detail: rest.slice(0, 4).map((rv) => rv.ref).join(', ') + (n > 4 ? '…' : ''),
        href: `#/desk/${d.id}/reviews`,
        at: rest[0].created_at,
        deskId: d.id,
      } as AttentionItem);
    }
    for (const l of St.listLessons("desk_id = ? AND status IN ('proposed','approving','shadow')", d.id)) {
      const href = `#/desk/${d.id}/train?lesson=${l.id}`;
      if (l.status === 'proposed' && isMember(u, d))
        out.push({ id: `lesson-${l.id}`, kind: 'lesson', title: `Sullam noticed a pattern: ${l.text.en}`, titleAr: `لاحظ سُلّم نمطًا: ${l.text.ar}`, detail: `${l.why?.en || ''}. Test it on past cases?`, detailAr: `${l.why?.ar || ''}. هل نختبره على حالات سابقة؟`, href, at: l.created_at, deskId: d.id, from: 'Sullam', fromAr: 'سُلّم' });
      if (l.status === 'approving' && mayApproveLesson(u, d) && !l.approvals.some((a) => a.by === u.id))
        out.push({ id: `lesson-${l.id}`, kind: 'lesson', title: `Approve the lesson: ${l.text.en}`, titleAr: `اعتماد الدرس: ${l.text.ar}`, detail: `${l.approvals.length} of ${l.required || 2} approvals`, detailAr: `${l.approvals.length} من ${l.required || 2} موافقات`, href, at: l.updated_at, deskId: d.id });
      if (l.status === 'shadow' && d.owner === u.id)
        out.push({ id: `lesson-${l.id}`, kind: 'lesson', title: `Shadow check waiting: ${l.text.en}`, titleAr: `فحص الظل بانتظار التشغيل: ${l.text.ar}`, detail: `${l.canary?.seen || 0} of ${l.canary?.total || 10} cases compared`, href, at: l.updated_at, deskId: d.id });
    }
    if (mayRaiseRung(u, d))
      for (const t of St.listTasks(d.id)) {
        const lad = ladderFor(d, t);
        if (lad.ready && lad.next)
          out.push({ id: `rung-${d.id}-${t.id}`, kind: 'rung', title: `“${t.name.en}” is ready for ${RUNG_TITLE[lad.next].en}`, titleAr: `«${t.name.ar}» جاهزة لدرجة ${RUNG_TITLE[lad.next].ar}`, detail: lad.checks.map((c) => c.en).join(' · '), href: `#/desk/${d.id}/deploy`, at: t.updated_at || new Date().toISOString(), deskId: d.id });
      }
  }
  return out;
}
const RUNG_TITLE: Record<Rung, St.Bi> = { watch: { en: 'Watch', ar: 'مراقبة' }, suggest: { en: 'Suggest', ar: 'اقتراح' }, draft: { en: 'Draft', ar: 'مسودة' }, act: { en: 'Act and report', ar: 'تنفيذ وإبلاغ' } };

function deskSearch(u: User, q: string, limit: number): SearchHit[] {
  const ar = u.locale === 'ar';
  const visible = St.listDesks().filter((d) => canSeeDesk(u, d));
  const hits: SearchHit[] = [];
  const needle = q.trim().toLowerCase();
  if (!needle) {
    for (const d of visible) {
      const n = St.listReviews("desk_id = ? AND status = 'pending'", d.id).filter((rv) => mayDecideReview(u, rv, d)).length;
      if (n) hits.push({ kind: 'desk', id: `desk-${d.id}-reviews`, title: ar ? `${n} من المسودات بانتظارك في ${d.name.ar}` : `${n} ${n === 1 ? 'draft' : 'drafts'} waiting for you on ${d.name.en}`, subtitle: ar ? 'المراجعات' : 'Reviews', href: `#/desk/${d.id}/reviews`, icon: 'inbox', attention: true });
    }
    return hits.slice(0, limit);
  }
  const has = (b: St.Bi | null | undefined) => !!b && (b.en.toLowerCase().includes(needle) || b.ar.includes(q.trim()));
  for (const d of visible) {
    const tasks = St.listTasks(d.id);
    const task = tasks.find((t) => has(t.name));
    if (has(d.name) || has(d.description) || task)
      hits.push({ kind: 'desk', id: d.id, title: ar ? d.name.ar : d.name.en, subtitle: task ? (ar ? task.name.ar : task.name.en) : `${tasks.length} ${ar ? 'مهام' : tasks.length === 1 ? 'task' : 'tasks'}`, href: `#/desk/${d.id}`, icon: 'briefcase' });
    for (const l of St.listLessons('desk_id = ?', d.id))
      if (has(l.text) || has(l.why))
        hits.push({ kind: 'desk', id: l.id, title: ar ? l.text.ar : l.text.en, subtitle: `${ar ? 'درس' : 'Lesson'} · ${l.status} · ${ar ? d.name.ar : d.name.en}`, href: `#/desk/${d.id}/train?lesson=${l.id}`, icon: 'lightbulb' });
  }
  return hits.slice(0, limit);
}

export const feature: Feature = {
  id: 'desks',

  register(api) {
    api.route('/desks', desksRouter);
    api.route('/reviews', reviewsRouter);
    api.route('/lessons', lessonsRouter);
    registerDeskTools();
  },

  seed(pack) {
    setSetting('desks.packDir', pack.dir);
    for (const [key, rows] of Object.entries(pack.tests || {})) setSetting(`desks.tests.${key}`, rows);
    // The day the test cases were written for: they are run as on that day (engine.ts testDay).
    setSetting('desks.tests.day', isAnchor(pack.meta?.demo?.anchor) ? pack.meta.demo.anchor : null);
    const templatesDir = path.join(pack.dir, 'library', 'templates');
    let tasks = 0;
    (pack.desks || []).forEach((raw: any, i: number) => {
      if (!raw?.id) return;
      const d: St.DeskRow = {
        id: raw.id,
        name: bi(raw.name, raw.id),
        description: bi(raw.description),
        owner: raw.owner,
        members: raw.members || [],
        module: raw.module || null,
        icon: typeof raw.icon === 'string' ? raw.icon : null,
        inbox: raw.inbox || null,
        collections: raw.collections || [],
        starters: (raw.starters || []).map((s: any) => bi(s)),
        rules: (raw.rules || []).map((r: any, j: number) => ({ id: r.id || `r${j + 1}`, text: bi(r.text), origin: r.origin || 'person', by: r.by })),
        sort: raw.sort ?? i,
      };
      St.insertDesk(d);
      (raw.tasks || []).forEach((t: any, j: number) => {
        const tests = (pack.tests?.[t.id] || []) as RenewalTest[];
        St.insertTask({
          desk_id: d.id,
          id: t.id,
          name: bi(t.name, t.id),
          description: bi(t.description),
          rung: RUNGS.includes(t.rung) ? t.rung : 'watch',
          ladder: t.ladder || {},
          approvals: t.approvals || [],
          history: pack.history?.[t.id] || null,
          safety: t.id === 'renewal-decision' && tests.length ? baselineSafety(tests, templatesDir) : null,
          run: t.run?.routine ? { routine: String(t.run.routine), match: t.run.match || undefined, starter: t.run.starter ? bi(t.run.starter) : undefined } : null,
          sort: j,
          updated_at: null,
        });
        tasks++;
      });
      for (const s of pack.signals?.[d.id] || [])
        St.insertSignal({ id: s.id, desk_id: d.id, task_id: s.task, case_ref: s.case_ref, by: s.by, at: s.at, kind: s.kind || 'edit', before: s.before, after: s.after, note: s.note, pattern: patternOf(s.before, s.after) });
      if (St.getTask(d.id, 'renewal-decision')) {
        seedLesson(d.id);
        seedPendingReview(d);
      }
      seedProposals(d, pack.routines || []);
    });
    record({ actor: 'system', actorType: 'system', action: 'desks.seeded', subject: 'desks', summary: `Set up ${pack.desks?.length || 0} desks with ${tasks} tasks, their review history and test cases.` });
  },

  start() {
    setDeskResolver((deskId, taskId, user) => deskContext(deskId, taskId, user));
    onDraftEdited(learnFromDraftEdit);
    registerAttentionSource('desks', deskAttention);
    registerSearchProvider('desks', deskSearch);
  },
};
