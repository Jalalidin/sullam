// Sign-off steps: who is asked, who may decide now, and the card an approver sees. The engine
// records decisions and escalations (engine.ts decide/escalate); a missed deadline escalates to
// someone else and never approves by itself. Sullam drafts and checks; a person always decides.
import { getActiveUser, getUserById } from '../auth.ts';
import { all, P } from '../db.ts';
import { notify, resolveTargets } from '../notify.ts';
import { canSee, type User } from '../policy.ts';
import { getRecord, type RecordRow } from '../records.ts';
import { entityFor, installedModules, namer, personName } from '../modules/registry.ts';
import { formatValue, getField, type EntityDef } from '../modules/manifest.ts';
import { deskMap, listRoutineRows, liveWaitingRuns, recentLiveRuns, type RunRow } from './store.ts';
import { longDate } from './templates.ts';
import { localToDate, TIME_ZONE } from '../resident/when.ts';
import type { ApprovalMode, ApprovalState, Bi, Condition, RoutineDef, Step } from './types.ts';

/** The person-type field that says who handles a record (assigned_to, assignee, owner…). */
export function assigneeField(ent?: EntityDef) {
  const users = (ent?.fields || []).filter((f) => f.type === 'user');
  return users.find((f) => /assign|officer|owner|handler/.test(f.id)) || users[0];
}

/** Approver targets → user ids in order (a sequence keeps it), only people allowed to see the record. */
export function approverIds(targets: string[] | string | undefined, def: Pick<RoutineDef, 'owner' | 'desk_id'>, rec: RecordRow | null): string[] {
  const list = Array.isArray(targets) ? targets : targets ? [targets] : [];
  const ent = rec ? entityFor(rec.module, rec.entity) : undefined;
  const out: string[] = [];
  for (const t of list) {
    let ids: string[];
    // An owner who left is not asked: the desk's owner answers for the workflow instead.
    if (t === 'owner') ids = getActiveUser(def.owner) ? [def.owner] : [deskMap()[def.desk_id || '']?.owner].filter((id): id is string => !!id);
    else if (t === 'assignee') {
      const f = assigneeField(ent);
      const v = f && rec ? rec.data[f.id] : null;
      ids = v ? [String(v)] : [];
    } else ids = resolveTargets(t);
    for (const id of ids) {
      // Only people who can still sign in are asked to sign off.
      const u = getActiveUser(id);
      if (u && (!rec || canSee(u, rec.classification, rec.acl)) && !out.includes(id)) out.push(id);
    }
  }
  return out;
}

/** A sign-off that reads a money field. An empty card covers the record's amounts, the same as boundFields. */
export function stepReadsMoney(step: Step, ent: EntityDef | undefined): boolean {
  if (step.type !== 'approval' || !ent) return false;
  const ids = new Set<string>([...(step.show || []), ...(step.when || []).map((c) => c.field)]);
  if (!step.show?.length) for (const f of ent.fields) if (f.type === 'money') ids.add(f.id);
  return [...ids].some((id) => getField(ent, id)?.type === 'money');
}

/**
 * Four-eyes applies when the step says so, and by default when it reads a money field and does not
 * say otherwise. An explicit false turns it off (a saved workflow then needs a reason).
 */
export function dutiesOn(step: Step, rec: RecordRow | null): boolean {
  if (step.type !== 'approval') return false;
  if (step.maker_checker === true) return true;
  if (step.maker_checker === false) return false;
  return stepReadsMoney(step, rec ? entityFor(rec.module, rec.entity) : undefined);
}

/** A payment sign-off saved with the rule off and no reason. Pack files are not checked here. */
export function dutiesReasonMissing(trigger: { module?: string; entity?: string }, steps: Step[]): boolean {
  const ent = trigger.module && trigger.entity ? entityFor(trigger.module, trigger.entity) : undefined;
  return steps.some((s) => s.type === 'approval' && s.maker_checker === false && !String(s.maker_checker_reason || '').trim() && stepReadsMoney(s, ent));
}

/** People who approved an earlier step of this run, so they are not asked again. */
export function earlierApprovers(run: { def: { steps: Step[] }; steps: { data?: ApprovalState }[] } | null | undefined, index: number): string[] {
  if (!run) return [];
  const ids: string[] = [];
  for (let j = 0; j < index && j < run.steps.length; j++) {
    if (run.def.steps[j]?.type !== 'approval') continue;
    for (const v of run.steps[j]?.data?.votes || []) if (v.decision === 'approve') ids.push(v.by);
  }
  return ids;
}

/** The last person who changed each money or bank-details field, when that person is a real user. */
function lastDutyEditors(rec: RecordRow): string[] {
  const ent = entityFor(rec.module, rec.entity);
  const watch = new Set((ent?.fields || []).filter((f) => f.type === 'money' || f.sensitive).map((f) => f.id));
  if (!watch.size) return [];
  const last = new Map<string, string>();
  for (const r of all<{ by: string | null; change_json: string }>('SELECT by, change_json FROM record_history WHERE record_id = ? ORDER BY version', rec.id)) {
    for (const k of Object.keys(P(r.change_json, {}))) if (watch.has(k) && r.by) last.set(k, r.by);
  }
  return [...last.values()];
}

/**
 * Who already took part, so they cannot sign this step. Only real users count: a seeded record's
 * "system" and a pack run's "pack" are not people.
 */
export function makersOf(triggerBy: string | null | undefined, rec: RecordRow | null, earlier: string[] = []): string[] {
  const ids = new Set<string>();
  const add = (id: unknown) => {
    const s = typeof id === 'string' ? id : '';
    if (s && getUserById(s)) ids.add(s);
  };
  add(triggerBy);
  add(rec?.created_by);
  if (rec) {
    const ent = entityFor(rec.module, rec.entity);
    for (const f of ent?.fields || []) if (f.type === 'user' && f.beneficiary) add(rec.data[f.id]);
    for (const id of lastDutyEditors(rec)) add(id);
  }
  for (const id of earlier) add(id);
  return [...ids];
}

/** Who may answer right now: the approvers still to answer (or this level of a sequence), plus anyone it was escalated to. */
export function deciders(st: ApprovalState): string[] {
  const voted = new Set(st.votes.map((v) => v.by));
  const base = st.mode === 'sequence' ? st.approvers.slice(st.level, st.level + 1) : st.approvers;
  return [...new Set([...base, ...(st.escalated?.to || [])])].filter((id) => !voted.has(id));
}

const nameBi = (id: string): Bi => ({ en: personName(id, 'en') || id, ar: personName(id, 'ar') || personName(id, 'en') || id });

/** The waiting approval of a run, if its current step is one. */
export function waitingApproval(run: RunRow): { index: number; step: Step; state: ApprovalState } | null {
  if (run.status !== 'waiting') return null;
  const i = run.cursor - 1;
  const step = run.def.steps[i];
  const res = run.steps[i];
  if (step?.type !== 'approval' || res?.status !== 'waiting' || !res.data?.approvers) return null;
  return { index: i, step, state: res.data as ApprovalState };
}

export function approvalTitle(def: RoutineDef, step: Step): Bi {
  return step.label?.en ? step.label : def.name;
}

/** The fields the approver sees, formatted for both languages. */
export function shownFields(step: Step, rec: RecordRow | null): { id: string; label: Bi; value: Bi }[] {
  if (!rec) return [];
  const ent = entityFor(rec.module, rec.entity);
  return (step.show || [])
    .map((id): { id: string; label: Bi; value: Bi } | null => {
      const f = ent ? getField(ent, id) : undefined;
      if (!f) return null;
      const v = rec.data[id];
      // Dates read as people write them ("1 Dec 2026"), not as stored.
      const show = (l: 'en' | 'ar') => (f.type === 'date' && /^\d{4}-\d{2}-\d{2}/.test(String(v ?? '')) ? longDate(localToDate(`${String(v).slice(0, 10)}T12:00`)!, l) : formatValue(f, v, l, namer(l)));
      const en = show('en') || '—';
      return { id, label: f.label as Bi, value: { en, ar: show('ar') || en } };
    })
    .filter((x): x is { id: string; label: Bi; value: Bi } => !!x);
}

/**
 * The fields a sign-off covers: those on its card and those its conditions read; where the card shows no
 * field, the record's amounts (its money fields). When one of them changes afterwards, the sign-off is void
 * (engine.ts voidSignoffs).
 */
export function boundFields(step: Step, rec: RecordRow | null): string[] {
  if (!rec) return [];
  const ent = entityFor(rec.module, rec.entity);
  const ids = new Set<string>([...(step.show || []), ...(step.when || []).map((c) => c.field)]);
  if (!step.show?.length) for (const f of ent?.fields || []) if (f.type === 'money') ids.add(f.id);
  return [...ids].filter((id) => !!id && (!ent || !!getField(ent, id)));
}

/** The values of those fields as the approver sees them now, kept with the sign-off. */
export function seenOf(step: Step, rec: RecordRow | null): Record<string, any> {
  return Object.fromEntries(boundFields(step, rec).map((id) => [id, rec!.data[id] ?? null]));
}

const numeric = (v: any) => (typeof v === 'number' || (typeof v === 'string' && v.trim() !== '')) && Number.isFinite(Number(v));
const same = (a: any, b: any) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null) || (numeric(a) && numeric(b) && Number(a) === Number(b));

/** Fields a sign-off covered whose value is no longer what the approver saw, each with its label and both values in words. */
export function changedSince(seen: Record<string, any>, rec: RecordRow, only?: Set<string>): { id: string; label: Bi; from: Bi; to: Bi }[] {
  const ent = entityFor(rec.module, rec.entity);
  const out: { id: string; label: Bi; from: Bi; to: Bi }[] = [];
  for (const id of Object.keys(seen)) {
    if (only && !only.has(id)) continue;
    if (same(seen[id], rec.data[id])) continue;
    const f = ent ? getField(ent, id) : undefined;
    const say = (v: any, l: 'en' | 'ar') => (v === null || v === undefined || v === '' ? '—' : formatValue(f, v, l, namer(l)) || String(v));
    const label: Bi = f ? { en: f.label.en, ar: f.label.ar || f.label.en } : { en: id, ar: id };
    out.push({ id, label, from: { en: say(seen[id], 'en'), ar: say(seen[id], 'ar') }, to: { en: say(rec.data[id], 'en'), ar: say(rec.data[id], 'ar') } });
  }
  return out;
}

export interface ApprovalView {
  runId: string;
  routineId: string;
  routineName: Bi;
  index: number;
  title: Bi;
  mode: ApprovalMode;
  /** Approvals needed when it is "any N of them" (absent: one is enough). */
  min: number | null;
  approvers: { id: string; name: Bi; decided: 'approve' | 'reject' | null; now: boolean }[];
  waitingFor: { id: string; name: Bi }[];
  votes: { by: { id: string; name: Bi }; decision: 'approve' | 'reject'; comment: string | null; at: string; onBehalf: Bi[] }[];
  askedAt: string;
  dueAt: string | null;
  escalated: { to: { id: string; name: Bi }[]; at: string } | null;
  fields: { id: string; label: Bi; value: Bi }[];
  record: { id: string; title: string } | null;
  /** The person handling the case, whose work waits on this sign-off. */
  handler: { id: string; name: Bi } | null;
  canDecide: boolean;
  /** People who signed off at earlier steps of the same run (Section Head before Director). */
  earlier: { by: { id: string; name: Bi }; at: string; comment: string | null }[];
  /** Why this step applies, from its conditions: "Amount is above AED 50,000". */
  because: Bi | null;
  /** Approving needs a comment as well (the step's require_comment). */
  requireComment: boolean;
  /** Four-eyes rule: people who already took part may not sign this off. */
  makerChecker: boolean;
}

/** Approvals already given at earlier sign-off steps of the run, in order. */
function earlierSignoffs(run: RunRow, index: number): ApprovalView['earlier'] {
  const out: ApprovalView['earlier'] = [];
  for (let j = 0; j < index; j++) {
    if (run.def.steps[j]?.type !== 'approval') continue;
    const st = run.steps[j]?.data as ApprovalState | undefined;
    for (const v of st?.votes || []) if (v.decision === 'approve') out.push({ by: { id: v.by, name: nameBi(v.by) }, at: v.at, comment: v.comment || null });
  }
  return out;
}

const OP_WORD: Partial<Record<Condition['op'], Bi>> = { gt: { en: 'is above', ar: 'يتجاوز' }, lt: { en: 'is below', ar: 'أقل من' }, eq: { en: 'is', ar: 'هو' } };

/** The step's own conditions in words, when every one of them can be said plainly. */
function becauseOf(step: Step, rec: RecordRow | null): Bi | null {
  const ent = rec ? entityFor(rec.module, rec.entity) : undefined;
  if (!ent || !step.when?.length) return null;
  const parts = step.when.map((c) => {
    const f = getField(ent, c.field);
    const w = OP_WORD[c.op];
    if (!f || !w) return null;
    const val = (l: 'en' | 'ar') => formatValue(f, c.value, l, namer(l)) || String(c.value);
    return { en: `${f.label.en} ${w.en} ${val('en')}`, ar: `${f.label.ar || f.label.en} ${w.ar} ${val('ar')}` };
  });
  if (parts.some((x) => !x)) return null;
  const ok = parts as Bi[];
  return { en: ok.map((x) => x.en).join(' and '), ar: ok.map((x) => x.ar).join(' و') };
}

export function approvalView(run: RunRow, user: User): ApprovalView | null {
  const w = waitingApproval(run);
  if (!w) return null;
  const rec = run.record_id ? getRecord(run.record_id) || null : null;
  if (rec && !canSee(user, rec.classification, rec.acl)) return null;
  const now = deciders(w.state);
  const decidedBy = new Map(w.state.votes.map((v) => [v.by, v.decision] as const));
  return {
    runId: run.id,
    routineId: run.routine_id,
    routineName: run.def.name,
    index: w.index,
    title: approvalTitle(run.def, w.step),
    mode: w.state.mode,
    min: w.state.min && w.state.min > 1 ? w.state.min : null,
    approvers: w.state.approvers.map((id) => ({ id, name: nameBi(id), decided: decidedBy.get(id) || null, now: now.includes(id) })),
    waitingFor: now.map((id) => ({ id, name: nameBi(id) })),
    votes: w.state.votes.map((v) => ({ by: { id: v.by, name: nameBi(v.by) }, decision: v.decision, comment: v.comment || null, at: v.at, onBehalf: (v.on_behalf || []).map(nameBi) })),
    askedAt: w.state.asked_at,
    dueAt: w.state.due_at,
    escalated: w.state.escalated ? { to: w.state.escalated.to.map((id) => ({ id, name: nameBi(id) })), at: w.state.escalated.at } : null,
    fields: shownFields(w.step, rec),
    record: rec ? { id: rec.id, title: rec.title } : null,
    handler: handlerOf(rec),
    canDecide: now.includes(user.id) && !(w.state.makers || []).includes(user.id),
    earlier: earlierSignoffs(run, w.index),
    because: becauseOf(w.step, rec),
    requireComment: !!w.step.require_comment,
    makerChecker: dutiesOn(w.step, rec),
  };
}

function handlerOf(rec: RecordRow | null) {
  const f = rec ? assigneeField(entityFor(rec.module, rec.entity)) : undefined;
  const id = f && rec ? String(rec.data[f.id] || '') : '';
  return id && getUserById(id) ? { id, name: nameBi(id) } : null;
}

/** Live sign-offs: the ones this person can answer now, or all of them on one record. */
export function signoffsFor(user: User, recordId?: string): ApprovalView[] {
  const out: ApprovalView[] = [];
  for (const r of liveWaitingRuns()) {
    if (recordId && r.record_id !== recordId) continue;
    const v = approvalView(r, user);
    // On a record page everyone who may see the record sees the sign-off's progress.
    if (v && (v.canDecide || recordId)) out.push(v);
  }
  return out;
}

export interface DutyHit {
  id: string;
  record: string;
  person: string;
  routineId: string;
  name: Bi;
}
export interface DutyPerson {
  id: string;
  href: string;
  name: Bi;
}

const nameOfId = (id: string): Bi => ({ en: personName(id, 'en') || id, ar: personName(id, 'ar') || personName(id, 'en') || id });

/**
 * Where one person held two duties on a payment: they approved and also raised it, are named on it,
 * changed the amount or the bank details, or approved an earlier step. And people who can both edit
 * those fields and sign off a live payment workflow.
 */
export function dutyReport(): { runs: DutyHit[]; people: DutyPerson[] } {
  const runs: DutyHit[] = [];
  const seenRun = new Set<string>();
  for (const run of recentLiveRuns()) {
    const rec = run.record_id ? getRecord(run.record_id) || null : null;
    const involved = new Set(makersOf(run.trigger?.by, rec));
    const signed = new Set<string>();
    for (const step of run.steps) {
      for (const v of (step.data as ApprovalState | undefined)?.votes || []) {
        if (v.decision !== 'approve') continue;
        const two = involved.has(v.by) || signed.has(v.by);
        signed.add(v.by);
        const key = `${run.id}:${v.by}`;
        if (!two || seenRun.has(key) || !getUserById(v.by)) continue;
        seenRun.add(key);
        runs.push({ id: run.id, record: rec ? `#/record/${rec.id}` : `#/routines/${run.routine_id}?run=${run.id}`, person: v.by, routineId: run.routine_id, name: nameOfId(v.by) });
      }
    }
  }
  const editors = new Set<string>();
  for (const mod of installedModules()) {
    for (const ent of mod.manifest.entities) {
      for (const f of ent.fields) {
        if (!(f.sensitive || f.type === 'money') || !f.editors?.length) continue;
        for (const id of resolveTargets(f.editors)) editors.add(id);
      }
    }
  }
  const approvers = new Set<string>();
  for (const d of listRoutineRows()) {
    if (d.status !== 'live') continue;
    const ent = d.trigger.module && d.trigger.entity ? entityFor(d.trigger.module, d.trigger.entity) : undefined;
    if (!d.steps.some((s) => stepReadsMoney(s, ent))) continue;
    for (const s of d.steps) {
      if (s.type !== 'approval') continue;
      for (const id of approverIds(s.approvers, d, null)) approvers.add(id);
    }
  }
  const people = [...editors].filter((id) => approvers.has(id)).map((id) => ({ id, href: '#/settings/users', name: nameOfId(id) }));
  return { runs, people };
}

/** Anyone asked to sign off a run (now or earlier) may open it, even outside the routine's desk. */
export function isApproverOf(user: User, run: RunRow) {
  return run.steps.some((s, i) => run.def.steps[i]?.type === 'approval' && s?.data && (s.data.approvers?.includes(user.id) || s.data.escalated?.to?.includes(user.id)));
}

const when = (iso: string, lang: 'en' | 'ar') =>
  new Date(iso).toLocaleString(lang === 'ar' ? 'ar-AE-u-nu-latn' : 'en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: TIME_ZONE });

/** Asks people to sign off: an attention notification that opens the record with the sign-off card. */
export function notifyApprovers(ids: string[], o: { def: RoutineDef; step: Step; rec: RecordRow | null; runId: string; dueAt: string | null; reason: 'ask' | 'next' | 'escalated'; from?: string[] }) {
  const title = approvalTitle(o.def, o.step);
  const fields = shownFields(o.step, o.rec);
  for (const id of ids) {
    const u = getUserById(id);
    if (!u) continue;
    const ar = u.locale === 'ar';
    const L = (b: Bi) => (ar ? b.ar || b.en : b.en);
    const what = o.rec ? `${L(title)} · ${o.rec.title}` : L(title);
    const facts = fields.map((f) => `${L(f.label)}: ${L(f.value)}`).join(' · ');
    const from = (o.from || []).map((x) => personName(x, ar ? 'ar' : 'en') || x).join(ar ? ' و' : ' and ');
    const lead =
      o.reason === 'escalated'
        ? ar
          ? `تجاوز الموعد دون رد${from ? ` من ${from}` : ''}، فأُحيل إليك. `
          : `Overdue${from ? ` with ${from}` : ''}, so it was passed to you. `
        : o.reason === 'next'
          ? ar
            ? 'وافق المستوى السابق، والقرار الآن لك. '
            : 'The previous level approved; it is your decision now. '
          : '';
    const due = o.dueAt ? (ar ? ` يُرجى الرد قبل ${when(o.dueAt, 'ar')}.` : ` Please answer by ${when(o.dueAt, 'en')}.`) : '';
    notify(id, {
      kind: 'signoff',
      title: ar ? `بانتظار اعتمادك: ${what}` : `Sign-off needed: ${what}`,
      body: `${lead}${facts}${due}`.trim(),
      href: o.rec ? `#/record/${o.rec.id}` : `#/routines/${o.def.id}?run=${o.runId}`,
      attention: true,
      data: { routineId: o.def.id, runId: o.runId, recordId: o.rec?.id ?? null },
    });
  }
}
