// The proactive engine. It runs each check on its own schedule and soon after the work changes,
// stores what it found, acts where the guard allows (drafting, never sending), pushes the urgent
// things within each person's daily budget and quiet hours, and sends a weekday morning briefing.
import { plainError } from '../errors.ts';
import { contactOf } from '../modules/contact.ts';
import { Cron } from 'croner';
import { workingWeek } from '../calendar.ts';
import { localToDate, TIME_ZONE } from '../resident/when.ts';
import { now, run } from '../db.ts';
import { publish, subscribe } from '../events.ts';
import { record as ledger } from '../ledger.ts';
import { notify } from '../notify.ts';
import { getUserById, listPeople } from '../auth.ts';
import { getRecord, getRecordFor } from '../records.ts';
import type { User } from '../policy.ts';
import { entityFor, namer, updateRecordAs } from '../modules/registry.ts';
import { formatValue, getField } from '../modules/manifest.ts';
import { insertNote, insertOutbox, type OutboxRow } from '../modules/store.ts';
import { discardOutboxDraft, editOutboxDraft, getOutboxItem } from '../modules/outbox.ts';
import { DraftError, changedWords } from '../drafts.ts';
import { fill, getTemplate, templateVars } from '../routines/templates.ts';
import { applyLetterLessons } from '../desks/letters.ts';
import * as St from '../desks/store.ts';
import { isMember, runTask, DeskError } from '../desks/engine.ts';
import { evaluate, readsOneRecord } from './checks.ts';
import { guard, guardFor, stopActive } from './guard.ts';
import { addDays, dubaiDate } from './dates.ts';
import {
  delivered,
  findingByFingerprint,
  getCheck,
  getFinding,
  getSettings,
  insertFeedback,
  insertFinding,
  insertGrant,
  listChecks,
  listFindings,
  markDelivered,
  pushesSince,
  refreshFinding,
  saveCheck,
  saveLastRun,
  updateFinding,
} from './store.ts';
import { ACTION_RISK, type ActionTaken, type Bi, type Candidate, type CheckDef, type CheckResult, type FindingRow, type GuardResult, type Settings } from './types.ts';
import { briefingFor, mutedFor, tuningSuggestions } from './briefing.ts';
import { deskOn, levelFor, selfImproving } from '../initiative.ts';

type Lang = 'en' | 'ar';

export class ProactiveError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}
const fail = (status: number, msg: string): never => {
  throw new ProactiveError(status, msg);
};

const actorOf = (def: CheckDef) => `proactive:${def.id}`;
const isAdmin = (u: User) => u.roles.includes('admin');
const changed = (checkId: string | null, extra: any = {}) => publish('global', 'proactive.changed', { checkId, ...extra });

const EVERY: Record<string, number> = { m: 60_000, h: 3_600_000, d: 86_400_000 };
export function everyMs(every: string) {
  const m = String(every || '').match(/^(\d+)\s*(m|h|d)$/);
  return m ? Math.max(1, Number(m[1])) * EVERY[m[2]] : EVERY.h;
}

// ---- running checks ------------------------------------------------------------------------------
export interface RunOutcome {
  check: string;
  ran: boolean;
  skipped?: Bi;
  result?: CheckResult;
  created?: number;
  error?: string;
}

/** Runs one check. A dry run evaluates and returns what it would raise, and writes nothing. `records` limits a watch about one record to those records; a watch about the whole list still reads its list. */
export function runCheck(id: string, o: { dry?: boolean; today?: string; manual?: boolean; records?: string[] } = {}): RunOutcome {
  const row = getCheck(id) || fail(404, 'No such check.');
  const s = getSettings();
  if (!o.dry) {
    if (s.mode === 'off') return { check: id, ran: false, skipped: { en: 'Proactive help is off for this installation', ar: 'المساعدة الاستباقية متوقفة في هذا التثبيت' } };
    if (!deskOn(row.desk_id)) return { check: id, ran: false, skipped: { en: 'Proactive help is off for this desk', ar: 'المساعدة الاستباقية متوقفة لهذا المكتب' } };
    if (!row.enabled && !o.manual) return { check: id, ran: false, skipped: { en: 'This check is switched off', ar: 'هذا الفحص متوقف' } };
  }
  const at = now();
  const one = !!(o.records && o.records.length && readsOneRecord(row.def.kind));
  let result: CheckResult;
  try {
    result = evaluate(row.def, o.today, one ? { records: o.records } : undefined);
  } catch (e) {
    const error = (e as Error).message;
    if (!o.dry) saveLastRun(id, { at, looked: 0, found: 0, quiet: [], error });
    return { check: id, ran: false, error };
  }
  if (o.dry) return { check: id, ran: true, result };
  const created = store(row.def, result, s, one ? o.records : undefined);
  saveLastRun(id, { at, looked: result.looked, found: result.found.length, quiet: result.quiet.slice(0, 60), quietCount: result.quietCount ?? result.quiet.length, ...(result.cut ? { cut: result.cut } : {}) });
  return { check: id, ran: true, result, created };
}

export function runAll(o: { manual?: boolean } = {}) {
  return listChecks().map((c) => {
    try {
      return runCheck(c.id, o);
    } catch (e) {
      console.warn('[proactive]', c.id, (e as Error).message);
      return { check: c.id, ran: false, error: plainError(e, 'This check could not run.') } as RunOutcome;
    }
  });
}

/** Upserts findings by fingerprint. Done and dismissed findings never reopen; what is no longer true expires. `records` expires only findings for those records, so a run for one change leaves the others. */
function store(def: CheckDef, res: CheckResult, s: Settings, records?: string[]) {
  let created = 0;
  let touched = false;
  const seen = new Set<string>();
  const limit = records?.length ? new Set(records) : null;
  for (const c of res.found) {
    seen.add(c.fingerprint);
    const cur = findingByFingerprint(def.id, c.fingerprint);
    if (cur) {
      if (cur.status === 'open') refreshFinding(cur.id, c);
      else if (cur.status === 'expired') {
        refreshFinding(cur.id, c);
        updateFinding(cur.id, { status: 'open' });
        touched = true;
      }
      continue;
    }
    create(def, c, s);
    created++;
  }
  for (const f of listFindings("check_id = ? AND status = 'open'", def.id)) {
    if (seen.has(f.fingerprint)) continue;
    if (limit && (!f.record_id || !limit.has(f.record_id))) continue;
    updateFinding(f.id, { status: 'expired', resolvedBy: actorOf(def) });
    touched = true;
  }
  if (created || touched) changed(def.id);
  return created;
}

const DECIDED: Record<GuardResult['decision'], string> = { allow: 'guard.allowed', approve: 'guard.held', deny: 'guard.denied' };

function create(def: CheckDef, c: Candidate, s: Settings) {
  const act = c.action || null;
  const withAct = { ...def, action: act || undefined };
  // notify: tell people; the action (if any) is theirs to take.
  if (!act || def.mode === 'notify') {
    const g = act ? guardFor(withAct, s) : null;
    const f = insertFinding(def, c, 'noticed', g);
    ledger({ actor: actorOf(def), actorType: 'agent', action: 'proactive.noticed', subject: f.id, deskId: def.desk, summary: `${who(def)} noticed: ${c.title.en}.`, data: { checkId: def.id, recordId: c.recordId ?? null, audience: c.audience } });
    push(f, s);
    return f;
  }
  const g = guardFor(withAct, s)!;
  const f = insertFinding(def, c, g.decision === 'approve' ? 'proposed' : 'noticed', g);
  return decide(def, f, g, s);
}

/** Acts on a finding where the guard allows it, records the decision and pushes it if urgent. */
function decide(def: CheckDef, f: FindingRow, g: GuardResult, s: Settings) {
  const act = f.action!;
  let decision = g.decision;
  let summary: string;
  if (g.decision === 'allow') {
    try {
      const done = perform(f, def, null, s);
      f = updateFinding(f.id, done.patch)!;
      summary = `${who(def)}: ${f.title.en}. ${done.taken?.what.en || 'Done'}.${f.guard?.step === 'send' && f.guard.decision !== 'allow' ? ` Sending held: ${f.guard.reason.en}.` : ''}`;
    } catch (e) {
      // It could not act after all (for example the desk task is at Watch): ask instead.
      decision = 'approve';
      f = updateFinding(f.id, { stage: 'proposed', guard: { ...g, decision: 'approve', by: 'ladder', reason: { en: `Sullam could not do this on its own: ${(e as Error).message}`, ar: `تعذّر على سُلّم تنفيذ ذلك بنفسه: ${(e as Error).message}` } } })!;
      summary = `${who(def)}: ${f.title.en}. Could not act on its own (${(e as Error).message}); waiting for a person.`;
    }
  } else if (g.decision === 'approve') summary = `${who(def)}: ${f.title.en}. Proposed “${act.label.en}”, waiting for a person: ${g.reason.en}.`;
  else summary = `${who(def)}: ${f.title.en}. Did not act: ${g.reason.en}.`;
  ledger({ actor: actorOf(def), actorType: 'agent', action: DECIDED[decision], subject: f.id, deskId: def.desk, summary, data: { checkId: def.id, recordId: f.record_id, risk: g.risk, by: g.by, stage: f.stage } });
  push(f, s);
  return f;
}

/**
 * After the initiative changes: open findings that have not been acted on take the new guard. A
 * proposal that is now allowed (back to Autonomous) is done as if it had just been found.
 */
export function reconsider() {
  const s = getSettings();
  const checks = new Map(listChecks().map((c) => [c.id, c.def]));
  let n = 0;
  for (const f of listFindings("status = 'open' AND stage IN ('noticed','proposed')")) {
    const def = checks.get(f.check_id);
    if (!def || !f.action || f.actions.length) continue;
    const g = guardFor({ ...def, action: f.action }, s);
    if (!g || (g.decision === f.guard?.decision && g.by === f.guard?.by)) continue;
    n++;
    if (f.mode !== 'notify' && g.decision === 'allow') decide(def, f, g, s);
    else updateFinding(f.id, { guard: g, stage: f.mode !== 'notify' && g.decision === 'approve' ? 'proposed' : f.stage });
  }
  if (n) changed(null);
  return n;
}

const who = (def: CheckDef) => `Sullam (watching “${def.name.en}”)`;

// ---- acting -----------------------------------------------------------------------------------
interface Performed {
  patch: Parameters<typeof updateFinding>[1];
  taken?: ActionTaken;
}

/** Does the finding's action. `user` is the person who approved it, or null when Sullam acts on its own. */
function perform(f: FindingRow, def: CheckDef, user: User | null, s: Settings): Performed {
  const act = f.action;
  if (!act) return { patch: { seen: true } };
  const by = user ? user.id : actorOf(def);
  switch (act.type) {
    case 'draft_message': {
      const taken = draftFor(f, def, user);
      // The draft is done; what is left is the send step, which the cap holds.
      return { patch: { stage: 'drafted', guard: guard({ ...def, action: act }, s, 'send'), addAction: taken }, taken };
    }
    case 'run_task': {
      const desk = St.getDesk(def.desk) || fail(404, 'Desk not found.');
      const runner = user || getUserById(desk.owner) || fail(409, 'The desk has no owner to act for.');
      // runTask is async; the job is visible in Activity at once, and the finding is updated when it starts.
      const label = act.label;
      // A card about one record runs the task for that record only.
      const one = !act.refList?.length && f.record_id ? getRecord(f.record_id) : undefined;
      const refList = act.refList?.length ? act.refList : one ? [String(one.data.ref || one.title)] : undefined;
      const pending: ActionTaken = { at: now(), by, what: { en: `Started “${label.en}”${refList?.length ? ` for ${refList.join(', ')}` : ''}`, ar: `بدأ «${label.ar}»${refList?.length ? ` بشأن ${refList.join('، ')}` : ''}` } };
      runTask(runner, def.desk, act.task!, { refs: refList })
        .then((j) => {
          const cur = getFinding(f.id);
          if (!cur) return;
          const actions = cur.actions.map((a) => (a.at === pending.at && a.by === pending.by ? { ...a, jobId: j.jobId, threadId: j.threadId } : a));
          run('UPDATE findings SET actions_json = ? WHERE id = ?', JSON.stringify(actions), f.id);
          changed(f.check_id, { findingId: f.id });
        })
        .catch((e) => console.warn('[proactive] run_task', def.id, (e as Error).message));
      return { patch: { stage: 'started', status: 'done', resolvedBy: by, addAction: pending }, taken: pending };
    }
    case 'close_record': {
      if (!user) fail(409, 'Closing a record needs a person.');
      const rec = (f.record_id && getRecordFor(user!, f.record_id)) || fail(404, 'Record not found.');
      updateRecordAs({ kind: 'user', user: user! }, rec.id, { status: act.status }, { note: `Approved from Sullam's briefing: ${def.name.en}` });
      const e = entityFor(rec.module, rec.entity);
      const sf = e ? getField(e, 'status') : undefined;
      const stName: Bi = { en: formatValue(sf, act.status, 'en'), ar: formatValue(sf, act.status, 'ar') };
      insertNote({
        recordId: rec.id,
        body: `${user!.name} closed this from Sullam's briefing: ${f.why.en}`,
        bodyAr: `أغلق ${user!.name_ar || user!.name} هذا الطلب من موجز سُلّم: ${f.why.ar}`,
        by: actorOf(def),
        byType: 'agent',
      });
      const taken: ActionTaken = { at: now(), by, what: { en: `Set the status to ${stName.en}`, ar: `عُيّنت الحالة إلى «${stName.ar}»` } };
      return { patch: { stage: 'closed', status: 'done', resolvedBy: by, addAction: taken }, taken };
    }
    case 'open_review':
    default:
      return { patch: { seen: true } };
  }
}

/** Fills the action's template (or inline text) and files it as a draft in the record's outbox. Never sends. */
function draftFor(f: FindingRow, def: CheckDef, user: User | null): ActionTaken {
  const act = f.action!;
  const rec = (f.record_id && getRecord(f.record_id)) || fail(404, 'Record not found.');
  const t = act.template ? getTemplate(act.template) : undefined;
  if (act.template && !t) fail(409, `The template “${act.template}” is not in the library.`);
  const varsFor = (l: Lang) => {
    const base: Record<string, any> = { ...templateVars(rec, l, undefined, entityFor(rec.module, rec.entity), namer(l)), ...(act.vars?.[l] || {}) };
    // Action vars may themselves use placeholders, e.g. "The certificate on file is {{civil_defence_cert}}".
    for (const [k, v] of Object.entries(base)) if (typeof v === 'string' && v.includes('{{')) base[k] = fill(v, base);
    return base;
  };
  const en = varsFor('en');
  const ar = varsFor('ar');
  const learned = applyLetterLessons(act.template, { en: fill(t ? t.en || '' : act.text?.en || '', en).trim(), ar: fill(t ? t.ar || '' : act.text?.ar || '', ar).trim() });
  const body = learned.en;
  const bodyAr = learned.ar || null;
  const subject = act.subject ? fill(act.subject.en, en) : `${t?.title.en || act.label.en}: ${en.ref || rec.title}`;
  const subjectAr = act.subject ? fill(act.subject.ar, ar) : `${t?.title.ar || act.label.ar}: ${ar.ref || rec.title}`;
  const contact = contactOf(rec);
  const to = contact.email;
  const by = actorOf(def);
  const out = insertOutbox({
    record_id: rec.id,
    module: rec.module,
    tool: by,
    kind: 'message',
    to_addr: to,
    subject,
    body,
    body_ar: bodyAr,
    status: 'draft',
    by,
    by_type: 'agent',
    run_id: null,
    job_id: null,
    data: { template: act.template || null, checkId: def.id, findingId: f.id, subject_ar: subjectAr, approvedBy: user?.id || null, ...(learned.applied.length ? { lessons: learned.applied } : {}) },
  });
  const toText = to || contact.name || 'the contact on file';
  insertNote({
    recordId: rec.id,
    body: `Sullam drafted “${subject}” to ${toText} for review because ${lowerFirst(f.title.en)}. It has not been sent.${user ? ` Approved by ${user.name}.` : ''}`,
    bodyAr: `صاغ سُلّم «${subjectAr}» إلى ${toText} للمراجعة، والسبب: ${f.title.ar}. لم تُرسل.${user ? ` بموافقة ${user.name_ar || user.name}.` : ''}`,
    by,
    byType: 'agent',
  });
  ledger({
    actor: by,
    actorType: 'agent',
    action: 'proactive.drafted',
    subject: rec.id,
    deskId: def.desk,
    summary: `${who(def)} drafted “${subject}” to ${toText} for ${rec.title} (not sent).${user ? ` Approved by ${user.name}.` : ''}`,
    data: { findingId: f.id, outboxId: out.id, template: act.template || null, authority: user?.id || null },
  });
  return { at: now(), by: user ? user.id : by, what: { en: `Drafted “${subject}” to ${toText}. Not sent`, ar: `صيغت «${subjectAr}» إلى ${toText}، ولم تُرسل` }, outboxId: out.id };
}
const lowerFirst = (s: string) => (/^[A-Z][a-z]/.test(s) ? s[0].toLowerCase() + s.slice(1) : s);

// ---- people's answers ---------------------------------------------------------------------------
function findingFor(user: User, id: string) {
  const f = getFinding(id) || fail(404, 'Nothing found with that id.');
  const desk = St.getDesk(f.desk_id);
  const mine = f.audience.includes(user.id) || (desk && isMember(user, desk)) || isAdmin(user);
  if (!mine) fail(403, 'This is not on your desks.');
  if (f.record_id && !getRecordFor(user, f.record_id)) fail(403, 'You cannot open the record this is about.');
  return f;
}

/** The outbox draft a finding produced, if it still exists. */
export function draftOf(f: FindingRow): OutboxRow | undefined {
  const outboxId = [...f.actions].reverse().find((a) => a.outboxId)?.outboxId;
  return outboxId ? getOutboxItem(outboxId) : undefined;
}
const asProactive = <T>(fn: () => T): T => {
  try {
    return fn();
  } catch (e) {
    if (e instanceof DraftError) fail(e.status, e.message);
    throw e;
  }
};
/** Desk members (and admins) may change Sullam's drafts for their desk while they are still drafts. */
export function mayEditDraft(user: User, f: FindingRow) {
  const desk = St.getDesk(f.desk_id);
  return f.status === 'open' && f.stage === 'drafted' && (isAdmin(user) || (!!desk && isMember(user, desk)));
}
function openDraft(user: User, id: string) {
  const f = findingFor(user, id);
  if (f.status !== 'open' || f.stage !== 'drafted') fail(409, 'This is no longer a draft waiting for approval.');
  if (!mayEditDraft(user, f)) fail(403, 'Only desk members can change this draft.');
  const item = draftOf(f) || fail(409, 'The draft is no longer in the outbox.');
  if (item.status !== 'draft') fail(409, 'The draft has already been queued or cancelled.');
  return { f, item };
}

/** Saves a person's edits to one of Sullam's drafts without approving it. */
export function editFindingDraft(user: User, id: string, edits: unknown) {
  const { f, item } = openDraft(user, id);
  const { fields } = asProactive(() => editOutboxDraft(user, item, edits, { deskId: f.desk_id }));
  if (!fields.length) return f;
  const res = updateFinding(f.id, { seen: true, addAction: { at: now(), by: user.id, what: { en: `Edited ${changedWords(fields)} of the draft. Not sent`, ar: `عُدّل ${changedWords(fields, 'ar')} في المسودة، ولم تُرسل` }, outboxId: item.id } });
  changed(f.check_id, { findingId: f.id });
  return res;
}

/** A person decides Sullam's draft should not go out: it is cancelled and the card closes for good. */
export function discardFindingDraft(user: User, id: string) {
  const { f, item } = openDraft(user, id);
  asProactive(() => discardOutboxDraft(user, item));
  const what = { en: `Discarded the draft “${item.subject}”. It will not be sent`, ar: `أُلغيت المسودة «${item.data?.subject_ar || item.subject}»، ولن تُرسل` };
  const res = updateFinding(f.id, { status: 'dismissed', resolvedBy: user.id, addAction: { at: now(), by: user.id, what, outboxId: item.id } });
  ledger({ actor: user.id, actorType: 'user', action: 'proactive.discarded', subject: f.id, deskId: f.desk_id, summary: `${user.name} discarded Sullam's draft “${item.subject}”: ${f.title.en}.`, data: { checkId: f.check_id, recordId: f.record_id, outboxId: item.id } });
  changed(f.check_id, { findingId: f.id });
  return res;
}

/** A person says yes. Drafted → queued in the outbox; proposed → Sullam does it now on their authority. */
export async function approveFinding(user: User, id: string, o: { always?: boolean; edits?: unknown } = {}) {
  const f = findingFor(user, id);
  if (f.status !== 'open') fail(409, 'This has already been dealt with.');
  if (stopActive()) fail(409, 'The emergency stop is on, so nothing can be approved from here until it is lifted.');
  if (!deskOn(f.desk_id)) fail(409, 'Proactive help is off here, so its cards cannot be approved. Do the work from the record instead.');
  const def = getCheck(f.check_id)?.def || fail(404, 'The check behind this has been removed.');
  const desk = St.getDesk(f.desk_id);
  if (!isAdmin(user) && !(desk && isMember(user, desk))) fail(403, 'Only desk members can approve this.');
  const s = getSettings();
  const act = f.action || fail(409, 'There is nothing to approve here.');
  let res: FindingRow | undefined;
  let what: Bi;
  let edited = false;

  if (f.stage === 'drafted') {
    let item = draftOf(f);
    if (!item) fail(409, 'The draft is no longer in the outbox.');
    if (item!.status !== 'draft') fail(409, 'The draft has already been queued or cancelled.');
    // What the person approves is what goes out: their last edits are saved before it is queued.
    const fields = asProactive(() => editOutboxDraft(user, item!, o.edits, { deskId: f.desk_id, quiet: true })).fields;
    item = getOutboxItem(item!.id)!;
    edited = fields.length > 0;
    const subjAr = item.data?.subject_ar || item.subject;
    run('UPDATE record_outbox SET status = ? WHERE id = ?', 'queued', item.id);
    publish('records', 'record.outbox', { recordId: f.record_id, id: item.id, status: 'queued' });
    insertNote({
      recordId: f.record_id!,
      body: `${user.name} ${edited ? `edited ${changedWords(fields)} of “${item.subject}”, approved it` : `approved “${item.subject}”`} and queued it. This installation has no outbound mail connector, so it is held in the outbox until one is connected.`,
      bodyAr: `${edited ? `عدّل ${user.name_ar || user.name} ${changedWords(fields, 'ar')} في «${subjAr}» ثم اعتمده` : `اعتمد ${user.name_ar || user.name} «${subjAr}»`} ووضعه في قائمة الإرسال. لا يوجد في هذا التثبيت موصل بريد صادر، لذا يبقى في صندوق الصادر حتى يُربط موصل.`,
      by: user.id,
      byType: 'user',
    });
    what = edited
      ? { en: `Edited, approved and queued “${item.subject}”; held in the outbox (no mail connector)`, ar: `عُدّلت «${subjAr}» واعتُمدت ووُضعت في قائمة الإرسال؛ وهي محفوظة في صندوق الصادر (لا يوجد موصل بريد)` }
      : { en: `Approved and queued “${item.subject}”; held in the outbox (no mail connector)`, ar: `اعتُمدت «${subjAr}» ووُضعت في قائمة الإرسال؛ وهي محفوظة في صندوق الصادر (لا يوجد موصل بريد)` };
    res = updateFinding(f.id, { stage: 'queued', status: 'done', resolvedBy: user.id, addAction: { at: now(), by: user.id, what, outboxId: item.id } });
  } else {
    if (o.edits && Object.keys(o.edits as object).length) fail(409, 'There is no draft to edit yet. Approve first and Sullam will draft it.');
    if (act.type === 'open_review') fail(409, 'Open the sign-off to decide it.');
    let done: Performed;
    try {
      done = perform(f, def, user, s);
    } catch (e) {
      if (e instanceof DeskError) fail(e.status, e.message);
      throw e;
    }
    what = done.taken?.what || act.label;
    res = updateFinding(f.id, done.patch);
  }

  let granted = false;
  if (o.always && f.stage === 'proposed') {
    const g = guard({ ...def, action: act }, s, 'act');
    if (g.decision !== 'deny' && g.by !== 'cap' && g.by !== 'initiative') {
      insertGrant(def.id, user.id, ACTION_RISK[act.type], user.id);
      granted = true;
      ledger({ actor: user.id, actorType: 'user', action: 'proactive.granted', subject: def.id, deskId: def.desk, summary: `${user.name} chose “Always do this” for “${def.name.en}”: Sullam may now ${act.label.en.toLowerCase()} on its own (${ACTION_RISK[act.type]} risk, never past the client's cap).`, data: { risk: ACTION_RISK[act.type] } });
    }
  }
  ledger({ actor: user.id, actorType: 'user', action: 'proactive.approved', subject: f.id, deskId: f.desk_id, summary: `${user.name} approved “${act.label.en}” from Sullam's briefing: ${f.title.en}. ${what.en}.`, data: { checkId: f.check_id, recordId: f.record_id, stage: res?.stage, always: granted, edited } });
  changed(f.check_id, { findingId: f.id });
  return { finding: res, granted };
}

export function seenFinding(user: User, id: string) {
  const f = findingFor(user, id);
  return updateFinding(f.id, { seen: true });
}

const briefingInstant = (day: string, s: Settings) => localToDate(`${day}T${s.briefing}:00`)!.toISOString();

/** useful: noted · not_now: hidden until tomorrow's briefing · never: never again for this subject (or this check, for a group). */
export function feedbackFinding(user: User, id: string, kind: string) {
  if (!['useful', 'not_now', 'never'].includes(kind)) fail(400, 'Say useful, not_now or never.');
  const f = findingFor(user, id);
  const s = getSettings();
  const until = kind === 'not_now' ? briefingInstant(addDays(dubaiDate(), 1), s) : null;
  const fb = insertFeedback({ finding_id: f.id, check_id: f.check_id, subject: f.subject, user_id: user.id, kind: kind as any, metric: f.metric, until });
  updateFinding(f.id, { seen: true });
  const def = getCheck(f.check_id)?.def;
  const words: Record<string, string> = { useful: 'found this useful', not_now: 'said “Not now”', never: f.subject === '*' ? 'said “Never for this” (mutes the whole check for them)' : 'said “Never for this”' };
  ledger({ actor: user.id, actorType: 'user', action: 'proactive.feedback', subject: f.id, deskId: f.desk_id, summary: `${user.name} ${words[kind]} on “${f.title.en}”${def ? ` (${def.name.en})` : ''}.`, data: { kind, metric: f.metric, until } });
  changed(f.check_id, { findingId: f.id, userId: user.id });
  return fb;
}

// ---- tuning -----------------------------------------------------------------------------------
export function applyTuning(user: User, checkId: string) {
  if (!selfImproving()) fail(409, 'Self-improvement is off, so Sullam does not suggest tuning.');
  const sug = tuningSuggestions().find((t) => t.checkId === checkId) || fail(409, 'There is no tuning suggestion for this check right now.');
  const row = getCheck(checkId)!;
  const def = { ...row.def, params: { ...row.def.params, [sug.param]: sug.to } };
  saveCheck(checkId, { def }, user.id);
  ledger({ actor: user.id, actorType: 'user', action: 'proactive.tuned', subject: checkId, deskId: def.desk, summary: `${user.name} raised “${def.name.en}” ${sug.param} from ${sug.from} to ${sug.to}, after ${sug.count} “Not now” or “Never” answers. ${sug.note.en}`, data: { param: sug.param, from: sug.from, to: sug.to } });
  changed(checkId);
  return getCheck(checkId);
}

// ---- telling people ---------------------------------------------------------------------------
const dayStart = () => localToDate(`${dubaiDate()}T00:00`)!.toISOString();

/**
 * A push for urgent findings only: high severity, within the installation's daily budget, once. Each
 * person's own quiet hours and day's number then apply, as to everything else (server/resident/reach.ts).
 */
function push(f: FindingRow, s: Settings) {
  if (f.severity !== 'high' || !f.audience.length || !deskOn(f.desk_id)) return;
  const since = dayStart();
  for (const id of f.audience) {
    if (levelFor(id) !== 'all' || delivered(f.id, id, 'push') || delivered(f.id, id, 'bell') || pushesSince(id, since) >= s.budget) continue;
    const u = getUserById(id);
    if (!u || (f.record_id && !getRecordFor(u, f.record_id)) || mutedFor(u, f)) continue;
    const l: Lang = u.locale === 'ar' ? 'ar' : 'en';
    const [row] = notify(id, { kind: 'proactive', title: f.title[l], body: f.why[l], href: '#/', push: true, data: { findingId: f.id, checkId: f.check_id } });
    // Sent or waiting for quiet hours to end: a push, counted in the budget. Kept in the bell only (the
    // person's day's number was reached): marked so it is not written again, and not counted as a push.
    markDelivered(f.id, id, row && (row.push || row.held) ? 'push' : 'bell');
  }
}

/** The weekday morning digest: one notification per person with anything worth their time. */
export function sendBriefings() {
  let sent = 0;
  if (getSettings().mode === 'off') return sent;
  for (const row of listPeople()) {
    const u = getUserById(row.id);
    if (!u || levelFor(u.id) === 'off') continue;
    const b = briefingFor(u);
    const n = b.ask.length + b.done.length + b.notify.length;
    if (!n) continue;
    const ar = u.locale === 'ar';
    const parts = ar
      ? [b.ask.length && `${b.ask.length} بانتظار موافقتك`, b.done.length && `${b.done.length} أنجزها سُلّم`, b.notify.length && `${b.notify.length} للاطلاع`]
      : [b.ask.length && `${b.ask.length} need your OK`, b.done.length && `${b.done.length} done for you`, b.notify.length && `${b.notify.length} to know`];
    notify(u.id, { kind: 'digest', title: ar ? `موجز الصباح: ${parts.filter(Boolean).join('، ')}` : `Morning briefing: ${parts.filter(Boolean).join(', ')}`, href: '#/', data: { briefing: true } });
    for (const f of [...b.ask, ...b.done, ...b.notify]) markDelivered(f.id, u.id, 'briefing');
    sent++;
  }
  return sent;
}

// ---- scheduling -------------------------------------------------------------------------------
let ticker: NodeJS.Timeout | null = null;
let debounce: NodeJS.Timeout | null = null;
let unsub: (() => void) | null = null;
let briefingCron: Cron | null = null;

// Runs from the schedule and from changes go through one queue (issue 393): one check at a time, with a turn
// of the event loop between checks so requests are answered, never two sweeps at once. A change re-runs only the
// checks that read its list, on the records that changed when the watch is about one record, and a check a change
// ran less than SULLAM_PROACTIVE_GAP_MS ago (30 s) waits out the rest of the gap, so a burst of edits costs one run
// of each check it touches. The queue starts on a later turn, so a request that asks for a run can answer first.
const gapMs = () => Math.max(0, Number(process.env.SULLAM_PROACTIVE_GAP_MS ?? 30_000) || 0);
interface Queued {
  manual?: boolean;
  records?: string[]; // absent: read the whole list
}
const queued = new Map<string, Queued>(); // ready to run, in order
const waiting = new Set<string>(); // touched by a change, waiting for the debounce or the gap
const waitingRecords = new Map<string, Set<string> | null>(); // null: the change named no record, so read the list
const ranFromChange = new Map<string, number>();
let draining = false;
let drainSoon: NodeJS.Immediate | null = null;

function enqueue(id: string, o: Queued = {}) {
  const prev = queued.get(id);
  if (!prev) {
    queued.set(id, { manual: o.manual, records: o.records ? [...o.records] : undefined });
    return;
  }
  if (o.manual) prev.manual = true;
  // A run of the whole list covers any records already waiting. A record named later widens a partial run.
  if (!o.records || !prev.records) prev.records = undefined;
  else for (const r of o.records) if (!prev.records.includes(r)) prev.records.push(r);
}

async function drain() {
  if (draining) return;
  draining = true;
  try {
    while (queued.size) {
      const id = queued.keys().next().value as string;
      const job = queued.get(id)!;
      queued.delete(id);
      try {
        runCheck(id, { manual: job.manual, records: job.records });
      } catch (e) {
        console.warn('[proactive]', id, (e as Error).message);
      }
      await new Promise((r) => setImmediate(r));
    }
  } finally {
    draining = false;
    if (queued.size) scheduleDrain();
  }
}

function scheduleDrain() {
  if (draining || drainSoon) return;
  drainSoon = setImmediate(() => {
    drainSoon = null;
    void drain();
  });
}

/** Puts checks in the queue to run soon, one at a time; a check already queued keeps its place. The drain starts on a later turn. */
export function queueChecks(ids: string[], o: Queued = {}) {
  for (const id of ids) enqueue(id, o);
  scheduleDrain();
}

/** How many checks are queued and have not started. A request uses this to show it answered first. */
export function queueDepth() {
  return queued.size;
}

function due() {
  const t = Date.now();
  queueChecks(listChecks().filter((c) => c.enabled && !(c.last_run_at && t - Date.parse(c.last_run_at) < everyMs(c.def.every))).map((c) => c.id));
}

/** The lists a change touched: "<module>.<entity>", "<module>.*" when only the app is known, or "*" for all. */
function touched(ev: { topic: string; type: string; data?: any }): string | null {
  if (ev.type === 'job.done') return '*';
  if (ev.topic !== 'records') return null;
  if (ev.type === 'records.seeded') return ev.data?.module ? `${ev.data.module}.*` : '*';
  if (ev.type.startsWith('record.')) {
    const rec = ev.data?.recordId ? getRecord(ev.data.recordId) : undefined;
    return rec ? `${rec.module}.${rec.entity}` : '*';
  }
  const [module, entity] = ev.type.split('.');
  return module && entity ? `${module}.${entity}` : '*';
}

function readsFrom(def: CheckDef, list: string) {
  if (list === '*' || !def.entity) return true; // a check that names no list may read any
  return list.endsWith('.*') ? String(def.entity).startsWith(list.slice(0, -1)) : def.entity === list;
}

/** Flushes the waiting checks in ms, or sooner if a flush is already due sooner. A later change never pushes it back. */
let flushAt = 0;
function flushSoon(ms: number) {
  const at = Date.now() + ms;
  if (debounce && flushAt <= at) return;
  if (debounce) clearTimeout(debounce);
  flushAt = at;
  debounce = setTimeout(flushWaiting, ms);
  debounce.unref();
}

function flushWaiting() {
  debounce = null;
  const t = Date.now();
  let next = Infinity;
  const ready: string[] = [];
  for (const id of waiting) {
    const left = (ranFromChange.get(id) || 0) + gapMs() - t;
    if (left > 0) next = Math.min(next, left);
    else ready.push(id);
  }
  for (const id of ready) {
    waiting.delete(id);
    ranFromChange.set(id, t);
    const recs = waitingRecords.get(id);
    waitingRecords.delete(id);
    enqueue(id, recs ? { records: [...recs] } : {});
  }
  if (ready.length) scheduleDrain();
  if (next < Infinity) flushSoon(next);
}

export function scheduleBriefing() {
  briefingCron?.stop();
  const [hh, mm] = getSettings().briefing.split(':').map(Number);
  briefingCron = new Cron(`${mm || 0} ${hh || 7} * * ${workingWeek().cron}`, { timezone: TIME_ZONE, protect: true, unref: true }, () => {
    try {
      sendBriefings();
    } catch (e) {
      console.warn('[proactive] briefing', (e as Error).message);
    }
  });
}

export function startEngine() {
  stopEngine();
  ticker = setInterval(due, 60_000);
  ticker.unref();
  // Re-run soon after the work changes: a record moves, a note or draft lands, a job finishes. Only the checks
  // that read the changed list run, two seconds after the first change and no closer together than the gap.
  // A watch about one record is given the records that changed. A change that names no record, or every list,
  // still reads the whole list.
  unsub = subscribe(['*'], (ev) => {
    const list = touched(ev);
    if (!list) return;
    const ids = listChecks().filter((c) => readsFrom(c.def, list)).map((c) => c.id);
    if (!ids.length) return;
    const id = list === '*' || ev.type === 'records.seeded' ? null : ev.data?.record?.id || ev.data?.recordId;
    const records = typeof id === 'string' && id ? [id] : null;
    for (const checkId of ids) {
      waiting.add(checkId);
      if (!records) waitingRecords.set(checkId, null);
      else if (waitingRecords.get(checkId) !== null) {
        const cur = waitingRecords.get(checkId);
        if (cur) for (const r of records) cur.add(r);
        else waitingRecords.set(checkId, new Set(records));
      }
    }
    flushSoon(2000);
  });
  scheduleBriefing();
}

export function stopEngine() {
  if (ticker) clearInterval(ticker);
  if (debounce) clearTimeout(debounce);
  unsub?.();
  briefingCron?.stop();
  waiting.clear();
  waitingRecords.clear();
  queued.clear();
  if (drainSoon) clearImmediate(drainSoon);
  drainSoon = null;
  draining = false;
  ticker = debounce = null;
  unsub = null;
  briefingCron = null;
}
