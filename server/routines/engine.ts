// The routine engine. Record events, schedules, webhooks and "Run now" start runs; steps run in order
// under the owner's authority; waits are stored with a resume time and picked up by a ticker, so they
// survive a restart. Emergency stop skips new runs and halts a live run before its next side effect.
// Sign-off steps wait for a person: decide() records the answer, and a missed deadline escalates.
import { ensureDatedFormulasFresh } from '../modules/derive.ts';
import { Cron } from 'croner';
import { subscribe, publish, type BusEvent } from '../events.ts';
import { getSetting, now } from '../db.ts';
import { getActiveUser, getUserById } from '../auth.ts';
import { ownBlocked } from '../usage/store.ts';
import { record as ledger } from '../ledger.ts';
import { notify } from '../notify.ts';
import { getRecord, getRecordFor, listRecords, recordHistory, type RecordRow } from '../records.ts';
import { can, canSee, type User } from '../policy.ts';
import { actorName, addNoteAs, entityFor, personName, updateRecordAs, ValidationError, type Actor } from '../modules/registry.ts';
import { activeRunFor, claimEscalation, claimWaitingRun, createRun, dueRuns, getRoutine, getRun, interruptedRuns, listRoutineRows, listRuns, liveWaitingRuns, runsForRecord, saveRun, type RunRow } from './store.ts';
import { localOf, previousSlot, TIME_ZONE } from '../resident/when.ts';
import { evaluate, executeStep, handleFailure, money, seriesValue, StepError, type StepOutcome } from './steps.ts';
import { localToday } from '../modules/compute.ts';
import { describeConditions, duration } from './describe.ts';
import { toDEntity } from './define.ts';
import { approverIds, assigneeField, changedSince, deciders, notifyApprovers, seenOf, waitingApproval } from './approval.ts';
import { SIDE_EFFECT_STEPS, type ApprovalState, type Bi, type RoutineDef, type StepResult } from './types.ts';

// A chain across records (statement → cheque cleared → invoice settled → case closed) needs four; a routine
// never triggers itself and keeps one live run per record, so five is a backstop against loops, not a limit.
const MAX_DEPTH = 5;
const TICK_MS = 20_000;

let unsub: (() => void) | null = null;
let ticker: ReturnType<typeof setInterval> | null = null;
const crons = new Map<string, Cron>();
const executing = new Set<string>(); // run ids in progress in this process
const depthOf = new Map<string, Map<string, number>>(); // "routine:<id>" → run id → depth

const stopState = () => {
  const s = getSetting<any>('emergency_stop', { active: false });
  return s?.active ? s : null;
};
const stopReason = (s: any): Bi => ({
  en: `Emergency stop is on${s?.reason ? ` (${s.reason})` : ''}.`,
  ar: `إيقاف الطوارئ مفعّل${s?.reason ? ` (${s.reason})` : ''}.`,
});

function asError(e: unknown): Bi {
  if (e instanceof StepError) return { en: e.message, ar: e.ar };
  if (e instanceof ValidationError) return { en: e.errors.map((x) => x.en).join(' '), ar: e.errors.map((x) => x.ar || x.en).join(' ') };
  const msg = (e as Error)?.message || String(e);
  return { en: msg, ar: `حدث خطأ: ${msg}` };
}

// Any signed-in user can subscribe to routine:<id>, so events carry ids and states only. Step
// results (letters, field values) are read through GET /api/routines/runs/:id, which checks access.
function emit(run: RunRow, type: string, extra: any = {}) {
  publish(`routine:${run.routine_id}`, type, { runId: run.id, status: run.status, mode: run.mode, recordId: run.record_id, ...extra });
}

function routineLedger(def: RoutineDef, action: string, summary: string, run: RunRow, data: any = {}) {
  ledger({
    actor: `routine:${def.id}`,
    actorType: 'system',
    action,
    subject: run.record_id || def.id,
    deskId: def.desk_id,
    summary: `Workflow “${def.name.en}” ${summary}`,
    data: { runId: run.id, routineId: def.id, authority: def.owner, ...data },
  });
}

// ---- lifecycle ------------------------------------------------------------------------------------
export function startEngine() {
  stopEngine();
  for (const r of interruptedRuns()) {
    const i = r.steps.findIndex((s) => !s.finished_at);
    if (i >= 0) r.steps[i] = { ...r.steps[i], status: 'failed', finished_at: now() };
    r.status = 'failed';
    r.error = { en: 'The server restarted while this run was working, so it was stopped.', ar: 'أُعيد تشغيل الخادم أثناء هذا التشغيل، فتوقف.' };
    r.finished_at = now();
    saveRun(r);
  }
  unsub = subscribe(['records'], onRecordEvent);
  refreshSchedules();
  ticker = setInterval(() => void tick().catch((e) => console.warn('[routines] tick', (e as Error).message)), TICK_MS);
  ticker.unref?.();
}

export function stopEngine() {
  unsub?.();
  unsub = null;
  if (ticker) clearInterval(ticker);
  ticker = null;
  for (const c of crons.values()) c.stop();
  crons.clear();
  executing.clear();
  depthOf.clear();
}

/** Registers croner jobs for live schedule routines, then records the one slot missed while Sullam was off. */
export function refreshSchedules() {
  for (const c of crons.values()) c.stop();
  crons.clear();
  for (const r of listRoutineRows()) {
    if (r.status !== 'live' || r.trigger.type !== 'schedule' || !r.trigger.cron) continue;
    try {
      const job = new Cron(r.trigger.cron, { timezone: TIME_ZONE, protect: true, unref: true }, () => {
        const cur = getRoutine(r.id);
        if (cur?.status === 'live') void runSchedule(cur).catch((e) => console.warn('[routines] schedule', cur.id, (e as Error).message));
      });
      crons.set(r.id, job);
    } catch (e) {
      console.warn('[routines] bad schedule', r.id, (e as Error).message);
    }
  }
  catchUpSchedules();
}

function slotLabel(slot: Date): string {
  const l = localOf(slot);
  return `${l.date} ${l.time}`;
}

/** The latest slot before now, once, and only when an earlier run does not already cover it. */
function catchUpSchedules() {
  for (const r of listRoutineRows()) {
    try {
      if (r.status !== 'live' || r.trigger.type !== 'schedule' || !r.trigger.cron) continue;
      const slot = previousSlot(r.trigger.cron);
      if (!slot) continue;
      const slotIso = slot.toISOString();
      if (r.published_at && r.published_at > slotIso) continue;
      const runs = listRuns(r.id, 40);
      if (!runs.length) continue;
      if (runs.some((run) => run.started_at >= slotIso || run.trigger?.due === slotIso)) continue;
      const due = slotLabel(slot);
      const ar = getUserById(r.owner)?.locale === 'ar';
      if (r.trigger.catchUp) {
        const ran = slotLabel(new Date());
        void runSchedule(r, slotIso).catch((e) => console.warn('[routines] catch-up', r.id, (e as Error).message));
        notify(r.owner, {
          kind: 'routine',
          title: ar ? `تشغيل متأخر: ${r.name.ar || r.name.en}` : `Ran late: ${r.name.en}`,
          body: ar ? `شُغّل عند ${ran}، وكان موعده ${due}.` : `Ran at ${ran}, was due ${due}.`,
          href: `#/routines/${r.id}`,
          attention: false,
          data: { routineId: r.id, due: slotIso },
        });
        continue;
      }
      const run = createRun({ routine: r, trigger: { type: 'schedule', cron: r.trigger.cron, due: slotIso }, recordId: null, mode: 'live', depth: 0, actor: r.owner });
      const error = { en: `Missed while Sullam was off. It was due at ${due}.`, ar: `فات أثناء توقف سُلّم. كان موعده ${due}.` };
      finish(run, 'skipped', error);
      notify(r.owner, {
        kind: 'routine',
        title: ar ? `فات موعد: ${r.name.ar || r.name.en}` : `Missed: ${r.name.en}`,
        body: ar ? error.ar! : error.en,
        href: `#/routines/${r.id}?run=${run.id}`,
        attention: true,
        data: { routineId: r.id, runId: run.id, due: slotIso },
      });
    } catch (e) {
      console.warn('[routines] catch-up', r.id, (e as Error).message);
    }
  }
}

export const nextRunAt = (id: string) => crons.get(id)?.nextRun()?.toISOString() ?? null;

const EACH_MAX = 500;
/** One scheduled slot: a single run, or with `each` one run per record that passes the check (oldest first). A due time marks a catch-up of a slot that already passed. Exported for tests. */
export async function runSchedule(def: RoutineDef, missedAt?: string): Promise<RunRow[]> {
  const trigger = { type: 'schedule', cron: def.trigger.cron, ...(missedAt ? { due: missedAt, late: true } : {}) };
  // An early-morning workflow may fire before the nightly refresh: read today's figures, not yesterday's.
  ensureDatedFormulasFresh();
  const sc = def.trigger.each ? scopeOf(def) : null;
  if (!sc?.ent) return [await (await startRun(def, { trigger, mode: 'live' })).done];
  const owner = getActiveUser(def.owner);
  if (!owner) return [await (await startRun(def, { trigger, mode: 'live' })).done];
  const due = listRecords(owner, { module: sc.module, entity: sc.entity, order: 'created', limit: 5000 })
    .filter((r) => !activeRunFor(def.id, r.id) && evaluate(def.check, r, sc.ent).passed)
    .slice(0, EACH_MAX);
  const out: RunRow[] = [];
  for (const rec of due) out.push(await (await startRun(def, { trigger: { ...trigger, each: true }, recordId: rec.id, mode: 'live' })).done);
  return out;
}

let ticking: Promise<void> | null = null; // the round under way
let again: Promise<void> | null = null; // one more round, after it

/**
 * One round of due waits and late sign-offs. Rounds never overlap: a call while one is under way gets one
 * more round after it, shared by every call meanwhile, so nothing due by then is missed and a slow step
 * cannot pile up rounds. Exported so tests need not wait for the timer.
 */
export function tick(): Promise<void> {
  if (!ticking) {
    ticking = tickRound().finally(() => {
      ticking = null;
    });
    return ticking;
  }
  again ??= ticking
    .catch(() => {})
    .then(() => {
      again = null;
      return tick();
    });
  return again;
}

async function tickRound() {
  for (const listed of dueRuns()) {
    if (executing.has(listed.id)) continue;
    // The list was read when the round began, and an earlier run in it may have worked for minutes. Read this
    // one again: someone may have skipped its wait, answered its sign-off or seen it finish meanwhile.
    const r = getRun(listed.id);
    if (!r || r.status !== 'waiting' || !r.resume_at || r.resume_at > now()) continue;
    // A sign-off past its deadline is escalated, never approved by the clock.
    if (waitingApproval(r)) {
      try {
        escalate(r);
      } catch (e) {
        console.warn('[routines] escalate', r.id, (e as Error).message);
      }
      continue;
    }
    const cur = getRoutine(r.routine_id);
    if (cur && cur.status !== 'live') continue; // paused or back in draft: keep waiting
    await resumeRun(r).catch((e) => console.warn('[routines] resume', r.id, (e as Error).message));
  }
}

// ---- record events --------------------------------------------------------------------------------
function matches(def: RoutineDef, on: string, data: any) {
  const t = def.trigger;
  if (t.on === 'created' || !t.on) return on === 'created';
  if (on !== 'updated') return false;
  const diff = data?.diff || {};
  // `to` narrows a field change to one new value (settle → release).
  if (t.on === 'updated') return t.field ? t.field in diff && (!t.to || String(diff[t.field]?.to) === t.to) : Object.keys(diff).length > 0;
  const sf = entityFor(t.module!, t.entity!)?.statusField || 'status';
  if (!(sf in diff)) return false;
  return !t.to || String(diff[sf].to) === t.to;
}

function onRecordEvent(ev: BusEvent) {
  const [module, entity, on] = ev.type.split('.');
  if (on !== 'created' && on !== 'updated') return;
  const rec = ev.data?.record as RecordRow | undefined;
  if (!rec) return;
  // A past record brought in by an import is not new work: nothing starts on it (issue 787).
  if (on === 'created' && ev.data?.noWorkflows) return;
  const by = String(ev.data?.by || '');
  // A sign-off covers the figures its approver saw: an edit to one of them voids it (before any new run starts).
  if (on === 'updated') checkSignoffs(rec.id, new Set(Object.keys(ev.data?.diff || {})));
  // A write made by a routine run carries that run's depth into the runs it starts.
  const parent = by.startsWith('routine:') ? Math.max(1, ...(depthOf.get(by)?.values() || [1])) : 0;
  for (const def of listRoutineRows()) {
    if (def.status !== 'live' || def.trigger.type !== 'event') continue;
    if (def.trigger.module !== module || def.trigger.entity !== entity) continue;
    if (by === `routine:${def.id}`) continue; // never trigger itself
    if (!matches(def, on, ev.data)) continue;
    if (activeRunFor(def.id, rec.id)) continue; // one live run per record at a time
    if (parent + 1 > MAX_DEPTH) {
      console.warn(`[routines] ${def.id} not started: chain deeper than ${MAX_DEPTH}`);
      continue;
    }
    // Start after the write that triggered it has returned (no nested runs inside another run's write).
    setImmediate(() => {
      if (activeRunFor(def.id, rec.id)) return;
      startRun(def, { trigger: { type: 'event', event: ev.type, by }, recordId: rec.id, mode: 'live', depth: parent + 1 })
        .then((s) => s.done)
        .catch((e) => console.warn('[routines] start', def.id, (e as Error).message));
    });
  }
}

// ---- runs -----------------------------------------------------------------------------------------
export interface StartOpts {
  trigger: any;
  recordId?: string | null;
  mode: 'live' | 'dry';
  depth?: number;
  vars?: Record<string, any>;
}

function finish(run: RunRow, status: RunRow['status'], error?: Bi | null) {
  run.status = status;
  if (error !== undefined) run.error = error;
  run.resume_at = null;
  run.finished_at = now();
  saveRun(run);
  emit(run, 'run.finished');
  publish('global', 'routine.run.finished', { routineId: run.routine_id, runId: run.id, status, mode: run.mode, recordId: run.record_id });
  return run;
}

// ---- when the owner may no longer act ---------------------------------------------------------------
// A workflow acts under the authority of the person who published it (its owner). Once they leave (removed
// or switched off) or lose the right to publish, nothing starts or goes on in their name: runs are skipped
// or stopped with the reason, and a desk owner who publishes the workflow again takes it over.

/**
 * Whether a workflow does more than a person's own task: a task set up from a chat only asks Sullam as its
 * owner and tells its owner, which anyone may have; anything else needed the right to publish.
 */
export const needsPublisher = (def: Pick<RoutineDef, 'steps'>) => def.steps.some((s: any) => !(s.type === 'run_agent' || (s.type === 'notify' && s.to === 'owner')));

/** Why the workflow may not act in its owner's name now; null while it may (or when the owner row is gone). */
export function ownerGone(def: Pick<RoutineDef, 'owner' | 'steps'>): Bi | null {
  const row = getUserById(def.owner);
  if (!row) return null; // "no longer exists" is said where the owner is read
  const ar = row.name_ar || row.name;
  if (!getActiveUser(def.owner))
    return {
      en: `${row.name} no longer has access to Sullam, so the workflow does not act in their name. A desk owner can publish it again to take it over.`,
      ar: `لم يعد لدى ${ar} وصول إلى سُلّم، لذا لا يعمل سير العمل باسمه. يمكن لمالك المكتب نشره من جديد ليتولاه.`,
    };
  if (needsPublisher(def) && !can(row, 'admin') && !can(row, 'routine.publish'))
    return {
      en: `${row.name} no longer holds the right to publish workflows, so the workflow does not act in their name. A desk owner can publish it again to take it over.`,
      ar: `لم يعد ${ar} مخوَّلًا بنشر مسارات العمل، لذا لا يعمل سير العمل باسمه. يمكن لمالك المكتب نشره من جديد ليتولاه.`,
    };
  return null;
}

/** Ends a run that waited, without its remaining steps, saying why. */
function stopFor(run: RunRow, why: Bi) {
  markRest(run, run.cursor);
  finish(run, 'stopped', why);
  if (run.mode === 'live') routineLedger(run.def, 'routine.run.stopped', `stopped: ${why.en}`, run, { owner: run.def.owner });
  return run;
}

/**
 * A person left (removed or switched off): their own waiting runs stop, since going on would act in their
 * name, and a sign-off waiting for them in someone else's run is passed on, so it does not wait for nobody.
 * Returns how many of each.
 */
export function settleRunsOf(userId: string): { stopped: number; passedOn: number } {
  let stopped = 0;
  let passedOn = 0;
  for (const listed of liveWaitingRuns()) {
    if (executing.has(listed.id)) continue;
    const r = getRun(listed.id);
    if (!r || r.status !== 'waiting') continue;
    if (r.def.owner === userId) {
      const gone = ownerGone(r.def);
      if (gone) {
        stopFor(r, gone);
        stopped++;
      }
      continue;
    }
    const w = waitingApproval(r);
    if (!w || !deciders(w.state).includes(userId)) continue;
    const st = w.state;
    const rec = r.record_id ? getRecord(r.record_id) || null : null;
    // Whoever the step escalates to, or else the workflow's owner, answers in their place.
    const already = new Set([...deciders(st), ...st.votes.map((v) => v.by)]);
    const to = approverIds(w.step.escalate_to ? [w.step.escalate_to] : ['owner'], r.def, rec).filter((id) => id !== userId && !already.has(id) && !(st.makers || []).includes(id));
    st.escalated = { to: [...(st.escalated?.to || []), ...to], at: now() };
    r.steps[w.index] = { ...r.steps[w.index], data: st, summary: waitingSummary(st) };
    saveRun(r);
    if (to.length) notifyApprovers(to, { def: r.def, step: w.step, rec, runId: r.id, dueAt: null, reason: 'escalated', from: [userId] });
    routineLedger(r.def, 'routine.signoff_escalated', to.length ? `sign-off waiting for ${names([userId], 'en')}, who left; passed to ${names(to, 'en')}.` : `sign-off waiting for ${names([userId], 'en')}, who left; no one to pass it to.`, r, { step: w.index, late: [userId], to, left: true });
    publish('global', 'routine.signoff', { routineId: r.routine_id, runId: r.id, recordId: r.record_id });
    passedOn++;
  }
  return { stopped, passedOn };
}

/**
 * Starts a run. The returned promise resolves once the run is created and its first check is known;
 * `done` resolves when the run finishes, starts waiting, or stops.
 */
export async function startRun(def: RoutineDef, o: StartOpts): Promise<{ run: RunRow; done: Promise<RunRow> }> {
  const run = createRun({ routine: def, trigger: o.trigger, recordId: o.recordId ?? null, mode: o.mode, depth: o.depth || 0, actor: def.owner, vars: o.vars });
  const settled = (r: RunRow) => ({ run: r, done: Promise.resolve(r) });
  const owner = getUserById(def.owner);
  if (!owner) {
    finish(run, 'failed', { en: 'The workflow owner no longer exists. Ask a desk owner to publish it again.', ar: 'مالك سير العمل لم يعد موجودًا. اطلب من مالك المكتب نشره من جديد.' });
    return settled(run);
  }
  const gone = ownerGone(def);
  if (gone) {
    finish(run, 'skipped', gone);
    if (o.mode === 'live') routineLedger(def, 'routine.run.skipped', `did not run: ${gone.en}`, run, { owner: def.owner });
    return settled(run);
  }
  if (o.mode === 'live') {
    const es = stopState();
    if (es) {
      finish(run, 'skipped', stopReason(es));
      routineLedger(def, 'routine.run.skipped', `did not run: emergency stop is on.`, run, { reason: es.reason || null });
      return settled(run);
    }
  }
  // A workflow that started by itself (its schedule, a record changing) is Sullam's own work: it waits for
  // tomorrow once its owner's limit for the day is reached. One run by hand still goes.
  const limited = o.mode === 'live' && o.trigger.type !== 'manual' ? ownBlocked(owner.id) : null;
  if (limited) {
    finish(run, 'skipped', limited);
    routineLedger(def, 'routine.run.skipped', `did not run: ${limited.en}.`, run, {});
    return settled(run);
  }
  const rec = run.record_id ? getRecord(run.record_id) || null : null;
  if (run.record_id && !rec) {
    finish(run, 'failed', { en: 'The record no longer exists.', ar: 'السجل لم يعد موجودًا.' });
    return settled(run);
  }
  if (rec && !canSee(owner, rec.classification, rec.acl)) {
    finish(run, 'skipped', { en: `${owner.name} is not cleared for this record, so the workflow did not act on it.`, ar: `${owner.name_ar || owner.name} غير مخوَّل بالاطلاع على هذا السجل، لذا لم يعمل سير العمل عليه.` });
    if (o.mode === 'live') routineLedger(def, 'routine.run.skipped', `did not run on a record its owner may not see.`, run, { classification: rec.classification });
    return settled(run);
  }
  const ent = def.trigger.module && def.trigger.entity ? entityFor(def.trigger.module, def.trigger.entity) : rec ? entityFor(rec.module, rec.entity) : undefined;
  run.check = evaluate(def.check, rec, ent);
  if (!run.check.passed) {
    // Not applicable to this record: recorded in history, no ledger entry (nothing happened).
    finish(run, 'skipped', null);
    return settled(run);
  }
  saveRun(run);
  emit(run, 'run.started');
  const done = continueRun(run);
  return { run, done };
}

async function continueRun(run: RunRow): Promise<RunRow> {
  if (executing.has(run.id)) return run;
  // A run that waited (a timer, a sign-off) goes on in its owner's name only while they may still act.
  const gone = ownerGone(run.def);
  if (gone) return stopFor(run, gone);
  executing.add(run.id);
  const def = run.def;
  const dry = run.mode === 'dry';
  const owner = getUserById(def.owner)!;
  const actor: Actor = { kind: 'routine', user: owner, runId: run.id, routineId: def.id, routineName: def.name.en };
  const key = `routine:${def.id}`;
  if (!depthOf.has(key)) depthOf.set(key, new Map());
  depthOf.get(key)!.set(run.id, Math.max(1, run.depth));
  try {
    for (let i = run.cursor; i < def.steps.length; i++) {
      const s = def.steps[i];
      // "Only when": a step whose conditions do not hold is passed over, and the run goes on.
      if (s.when?.length) {
        const rec = run.record_id ? getRecord(run.record_id) || null : null;
        const ent = rec ? entityFor(rec.module, rec.entity) : undefined;
        const w = evaluate(s.when, rec, ent);
        if (!w.passed) {
          const at = now();
          const cond = (l: 'en' | 'ar') => describeConditions(s.when, toDEntity(ent, rec?.module), l, { money: (n) => money(n, l) });
          run.steps[i] = { index: i, type: s.type, status: 'skipped', summary: { en: `Not needed: only when ${cond('en').replace(/^[A-Z](?=[a-z])/, (c) => c.toLowerCase())}`, ar: `غير مطلوبة: فقط عندما ${cond('ar')}` }, started_at: at, finished_at: at, ms: 0, data: w };
          run.cursor = i + 1;
          emit(run, 'step.finished', { index: i, stepStatus: 'skipped' });
          saveRun(run);
          continue;
        }
      }
      if (!dry && SIDE_EFFECT_STEPS.has(s.type)) {
        const es = stopState();
        if (es) {
          const at = now();
          run.steps[i] = { index: i, type: s.type, status: 'stopped', summary: { en: 'Not done: emergency stop is on', ar: 'لم تُنفذ: إيقاف الطوارئ مفعّل' }, detail: stopReason(es), started_at: at, finished_at: at, ms: 0 };
          markRest(run, i + 1);
          routineLedger(def, 'routine.run.stopped', `stopped before step ${i + 1} (${s.type}): emergency stop is on.`, run, { step: i, reason: es.reason || null });
          return finish(run, 'stopped', stopReason(es));
        }
      }
      const startedAt = now();
      const t0 = Date.now();
      emit(run, 'step.started', { index: i, type: s.type });
      let out: StepOutcome;
      const sctx = { def, runId: run.id, index: i, dry, record: run.record_id ? getRecord(run.record_id) || null : null, owner, actor, vars: run.vars, startedAt: run.started_at };
      try {
        out = await executeStep(s, sctx);
      } catch (e) {
        out = { status: 'failed', summary: asError(e) };
      }
      // A step with on_fail sets its field and tells its people first; "continue" then carries on.
      const handled = out.status === 'failed' && s.on_fail ? handleFailure(s, sctx, out.summary) : null;
      const res: StepResult = { index: i, type: s.type, status: out.status, summary: out.summary, detail: handled ?? out.detail ?? null, preview: out.preview ?? null, started_at: startedAt, finished_at: out.status === 'waiting' ? '' : now(), ms: Date.now() - t0, data: out.data };
      run.steps[i] = res;
      if (out.vars) Object.assign(run.vars, out.vars);
      run.cursor = i + 1;
      emit(run, 'step.finished', { index: i, stepStatus: res.status });
      if (out.status === 'failed' && s.on_fail?.then === 'continue') {
        run.vars.error = out.summary;
        if (!dry) routineLedger(def, 'routine.step.failed_continued', `step ${i + 1} (${s.type}) failed and the workflow carried on: ${out.summary.en}`, run, { step: i });
        saveRun(run);
        continue;
      }
      if (out.status === 'failed') {
        markRest(run, i + 1);
        finish(run, 'failed', out.summary);
        if (!dry) {
          routineLedger(def, 'routine.run.failed', `failed at step ${i + 1} (${s.type}): ${out.summary.en}`, run, { step: i });
          const ar = owner.locale === 'ar';
          notify(owner.id, {
            kind: 'routine',
            title: ar ? `تعذر إكمال سير العمل «${def.name.ar || def.name.en}»` : `Workflow “${def.name.en}” could not finish`,
            body: ar ? out.summary.ar || out.summary.en : out.summary.en,
            href: `#/routines/${def.id}?run=${run.id}`,
            attention: true,
            data: { routineId: def.id, runId: run.id },
          });
        }
        return run;
      }
      if (out.stop) {
        markRest(run, i + 1);
        return finish(run, 'done', null);
      }
      if (out.status === 'waiting') {
        run.status = 'waiting';
        run.resume_at = out.hold ? null : out.waitUntil || now();
        saveRun(run);
        emit(run, 'run.waiting', { resumeAt: run.resume_at });
        publish('global', 'routine.run.waiting', { routineId: run.routine_id, runId: run.id, mode: run.mode, recordId: run.record_id });
        return run;
      }
      saveRun(run);
    }
    return finish(run, 'done', null);
  } finally {
    executing.delete(run.id);
    depthOf.get(key)?.delete(run.id);
  }
}

function markRest(run: RunRow, from: number) {
  const at = now();
  for (let j = from; j < run.def.steps.length; j++) {
    const s = run.def.steps[j];
    run.steps[j] = { index: j, type: s.type, status: 'not_run', summary: { en: 'Not run', ar: 'لم تُنفذ' }, started_at: at, finished_at: at, ms: 0 };
  }
}

/** Ends a wait and carries on with the next step. */
async function resumeRun(r: RunRow, skippedBy?: User): Promise<RunRow> {
  // Only a person's answer (decide) moves a run past a sign-off; neither the clock nor a skip does.
  if (waitingApproval(r)) throw new StepError('A sign-off is answered by the people asked, not skipped.', 'يُجيب عن الاعتماد من طُلب منهم ذلك، ولا يمكن تخطيه.');
  // Take it first: if it no longer waits at this step, another round or a person carried it on already.
  if (!claimWaitingRun(r.id, r.cursor)) throw new StepError('This run is not waiting.', 'هذا التشغيل ليس في حالة انتظار.');
  const i = r.cursor - 1;
  const w = r.steps[i];
  const step = r.def.steps[i];
  if (w && w.status === 'waiting' && step) {
    const at = now();
    r.steps[i] = {
      ...w,
      status: 'done',
      summary: skippedBy ? { en: `Wait skipped by ${skippedBy.name}`, ar: `تخطّى ${skippedBy.name_ar || skippedBy.name} الانتظار` } : { en: `Waited ${duration(step, 'en')}`, ar: `انتهى انتظار ${duration(step, 'ar')}` },
      finished_at: at,
      ms: Date.now() - Date.parse(w.started_at),
    };
  }
  r.status = 'running';
  r.resume_at = null;
  saveRun(r);
  emit(r, 'run.resumed', { index: i });
  return continueRun(r);
}

export async function skipWait(runId: string, by: User) {
  const r = getRun(runId);
  if (!r || r.status !== 'waiting') throw new StepError('This run is not waiting.', 'هذا التشغيل ليس في حالة انتظار.');
  if (executing.has(r.id)) throw new StepError('This run is already continuing.', 'هذا التشغيل يتابع بالفعل.');
  if (waitingApproval(r)) throw new StepError('A sign-off is answered by the people asked, not skipped.', 'يُجيب عن الاعتماد من طُلب منهم ذلك، ولا يمكن تخطيه.');
  routineLedger(r.def, 'routine.wait_skipped', `wait skipped by ${by.name}.`, r, { by: by.id });
  return resumeRun(r, by);
}

// ---- sign-offs ------------------------------------------------------------------------------------
const nm = (id: string, lang: 'en' | 'ar') => personName(id, lang) || personName(id, 'en') || id;
const names = (ids: string[], lang: 'en' | 'ar') => ids.map((id) => nm(id, lang)).join(lang === 'ar' ? ' و' : ids.length === 2 ? ' and ' : ', ');

type Stale = { step: number; vote: ApprovalState['votes'][number]; changes: ReturnType<typeof changedSince>; by: string };

/**
 * Approvals given in this run whose figures are no longer what the approver saw. A change the workflow's own
 * steps made does not count (a later step may set the amount); one made by anyone else does. `only`: the
 * fields an edit just changed. Who changed it is read from the record's history (by default, the system).
 */
function staleSignoffs(r: RunRow, rec: RecordRow, only?: Set<string>): Stale[] {
  const out: Stale[] = [];
  let history: ReturnType<typeof recordHistory> | null = null;
  const self = `routine:${r.routine_id}`;
  r.steps.forEach((res, j) => {
    if (r.def.steps[j]?.type !== 'approval') return;
    for (const vote of (res?.data as ApprovalState | undefined)?.votes || []) {
      if (vote.decision !== 'approve' || !vote.seen || vote.void) continue;
      let changes = changedSince(vote.seen, rec, only);
      if (!changes.length) continue;
      history ??= recordHistory(rec.id);
      const later = history.filter((h: any) => String(h.at) >= vote.at); // the same millisecond counts: a step may follow the answer at once
      const touched = (id: string) => later.filter((h: any) => id in (h.change || {}));
      // Left out: a field only this workflow changed since the sign-off.
      changes = changes.filter((c) => {
        const t = touched(c.id);
        return !t.length || t.some((h: any) => h.by !== self);
      });
      if (!changes.length) continue;
      const by = later.find((h: any) => h.by !== self && changes.some((c) => c.id in (h.change || {})))?.by || 'system';
      out.push({ step: j, vote, changes, by: String(by) });
    }
  });
  return out;
}

/** After an edit: the latest live run of each workflow on this record, waiting, working or finished, is checked. */
function checkSignoffs(recordId: string, only: Set<string>, tries = 0) {
  if (!only.size) return;
  const seen = new Set<string>();
  for (const r of runsForRecord(recordId, 50)) {
    if (seen.has(r.routine_id)) continue;
    seen.add(r.routine_id);
    if (!['waiting', 'running', 'done'].includes(r.status)) continue;
    // A run in the middle of a step is checked once it has paused or finished.
    if (executing.has(r.id)) {
      if (tries < 100) setTimeout(() => checkSignoffs(recordId, only, tries + 1), 100);
      continue;
    }
    const rec = getRecord(recordId);
    if (!rec) return;
    const stale = staleSignoffs(r, rec, only);
    if (stale.length) voidSignoffs(r, rec, stale);
  }
}

/**
 * Marks those sign-offs void, says what changed on the record and in the Ledger, ends the run if it was still
 * going, and starts the workflow again for the record while it is live. Returns what changed, in words.
 */
function voidSignoffs(r: RunRow, rec: RecordRow, stale: Stale[]): Bi {
  const at = now();
  const by = stale[0].by;
  for (const s of stale) s.vote.void = { at, by, fields: s.changes.map((c) => c.id) };
  const changes = new Map<string, Stale['changes'][number]>();
  for (const s of stale) for (const c of s.changes) if (!changes.has(c.id)) changes.set(c.id, c);
  const list = [...changes.values()];
  const signers = [...new Set(stale.map((s) => s.vote.by))];
  const who = (l: 'en' | 'ar') => actorName(by, l) || by;
  const said: Bi = {
    en: `${list.map((c) => `${c.label.en} changed from ${c.from.en} to ${c.to.en}`).join('; ')} by ${who('en')} after ${names(signers, 'en')} signed off.`,
    ar: `${list.map((c) => `تغيّر ${c.label.ar} من ${c.from.ar} إلى ${c.to.ar}`).join('؛ ')} بواسطة ${who('ar')} بعد أن اعتمده ${names(signers, 'ar')}.`,
  };
  const cur = getRoutine(r.routine_id);
  const again = !!cur && cur.status === 'live';
  const next: Bi = again ? { en: 'The sign-off starts again.', ar: 'ويبدأ الاعتماد من جديد.' } : { en: 'The workflow is not live, so the sign-off does not start again.', ar: 'سير العمل غير مفعّل، لذا لا يبدأ الاعتماد من جديد.' };
  if (r.status === 'waiting' || r.status === 'running') stopFor(r, { en: `Sign-off voided: ${said.en}`, ar: `أُلغي الاعتماد: ${said.ar}` });
  else saveRun(r);
  ledger({
    actor: by,
    actorType: by.startsWith('routine:') || by.startsWith('system') ? 'system' : 'user',
    action: 'routine.signoff_voided',
    subject: rec.id,
    deskId: r.def.desk_id,
    summary: `Sign-off of “${r.def.name.en}” for ${rec.title} voided: ${said.en} ${next.en}`,
    data: { runId: r.id, routineId: r.def.id, fields: list.map((c) => ({ id: c.id, from: c.from.en, to: c.to.en })), signers, by },
  });
  const owner = getUserById(r.def.owner);
  if (owner) {
    const actor: Actor = { kind: 'routine', user: owner, runId: r.id, routineId: r.def.id, routineName: r.def.name.en };
    try {
      addNoteAs(actor, rec.id, `Sign-off voided (${r.def.name.en}): ${said.en} ${next.en}`, `أُلغي الاعتماد (${r.def.name.ar || r.def.name.en}): ${said.ar} ${next.ar}`);
    } catch (e) {
      console.warn('[routines] voided note', r.id, (e as Error).message);
    }
  }
  publish('global', 'routine.signoff', { routineId: r.routine_id, runId: r.id, recordId: r.record_id });
  if (again)
    setImmediate(() => {
      if (activeRunFor(cur!.id, rec.id)) return;
      startRun(cur!, { trigger: { type: 'event', event: 'signoff.voided', by }, recordId: rec.id, mode: 'live', depth: 1 })
        .then((s) => s.done)
        .catch((e) => console.warn('[routines] start again', cur!.id, (e as Error).message));
    });
  return said;
}

function waitingSummary(st: ApprovalState): Bi {
  const who = deciders(st);
  const got = st.votes.filter((v) => v.decision === 'approve').length;
  if (st.min && st.min > 1) return { en: `${got} of ${st.min} approvals; waiting for ${names(who, 'en')}`, ar: `${got} من ${st.min} موافقات، بانتظار ${names(who, 'ar')}` };
  return { en: `Waiting for sign-off from ${names(who, 'en')}`, ar: `بانتظار اعتماد ${names(who, 'ar')}` };
}

/** The deadline passed: hand the sign-off to the escalation contact (once) and keep waiting for a person. */
function escalate(r: RunRow) {
  const w = waitingApproval(r)!;
  // Take the deadline first, so a sign-off is escalated once and one a person answered meanwhile is left alone.
  // At most once: if anything below fails, the deadline is already taken and the timer does not try again.
  if (!claimEscalation(r.id, r.cursor, r.resume_at)) return;
  const st = w.state;
  r.resume_at = null; // escalation happens once; after that only a person's answer continues the run
  if (st.escalated) {
    saveRun(r);
    return;
  }
  const rec = r.record_id ? getRecord(r.record_id) || null : null;
  const late = deciders(st);
  const to = approverIds(w.step.escalate_to ? [w.step.escalate_to] : [], r.def, rec).filter((id) => !late.includes(id) && !(w.state.makers || []).includes(id));
  st.escalated = { to, at: now() };
  const res = r.steps[w.index];
  if (to.length) {
    notifyApprovers(to, { def: r.def, step: w.step, rec, runId: r.id, dueAt: null, reason: 'escalated', from: late });
    for (const id of late) {
      const u = getUserById(id);
      const ar = u?.locale === 'ar';
      notify(id, {
        kind: 'signoff',
        title: ar ? `تجاوز الموعد: أُحيل الاعتماد إلى ${names(to, 'ar')}` : `Overdue: sign-off passed to ${names(to, 'en')}`,
        body: rec ? `${ar ? r.def.name.ar || r.def.name.en : r.def.name.en} · ${rec.title}` : r.def.name.en,
        href: rec ? `#/record/${rec.id}` : `#/routines/${r.def.id}?run=${r.id}`,
        attention: false,
        data: { routineId: r.def.id, runId: r.id },
      });
    }
  } else {
    notify(r.def.owner, {
      kind: 'signoff',
      title: `Overdue sign-off: ${r.def.name.en}${rec ? ` · ${rec.title}` : ''}`,
      body: `Still waiting for ${names(late, 'en')}. This workflow has no one to escalate to, so it keeps waiting.`,
      href: rec ? `#/record/${rec.id}` : `#/routines/${r.def.id}?run=${r.id}`,
      attention: true,
      data: { routineId: r.def.id, runId: r.id },
    });
  }
  r.steps[w.index] = {
    ...res,
    data: st,
    summary: to.length
      ? { en: `Overdue with ${names(late, 'en')}; passed to ${names(to, 'en')}`, ar: `تجاوز الموعد لدى ${names(late, 'ar')}، وأُحيل إلى ${names(to, 'ar')}` }
      : { en: `Overdue with ${names(late, 'en')}; still waiting`, ar: `تجاوز الموعد لدى ${names(late, 'ar')}، وما زال بالانتظار` },
  };
  saveRun(r);
  routineLedger(r.def, 'routine.signoff_escalated', to.length ? `sign-off overdue with ${names(late, 'en')}; passed to ${names(to, 'en')}.` : `sign-off overdue with ${names(late, 'en')}; no one to escalate to.`, r, { step: w.index, late, to });
  emit(r, 'signoff.escalated', { index: w.index });
  publish('global', 'routine.signoff', { routineId: r.routine_id, runId: r.id, recordId: r.record_id });
}

/**
 * A person's answer to a waiting sign-off. Approving settles it (any), counts towards everyone (all)
 * or moves to the next person (sequence); declining needs a reason and ends the run. Someone it was
 * escalated to decides on behalf of those who did not answer.
 */
export async function decide(runId: string, by: User, decision: 'approve' | 'reject', comment?: string | null): Promise<RunRow> {
  // No claim is taken here: from getRun to continueRun nothing is awaited, so in one process the timer's
  // escalate and resume cannot come in between. An await added before continueRun needs a claim like resumeRun's.
  const r = getRun(runId);
  const w = r && waitingApproval(r);
  if (!r || !w) throw new StepError('This sign-off is no longer waiting for an answer.', 'لم يعد هذا الاعتماد بانتظار رد.');
  if (executing.has(r.id)) throw new StepError('This run is already continuing.', 'هذا التشغيل يتابع بالفعل.');
  const st = w.state;
  const now_ = deciders(st);
  if (st.makers?.includes(by.id)) throw new StepError('You already took part in this request, so someone else must sign it off.', 'سبق أن شاركت في هذا الطلب، فيجب أن يعتمده شخص آخر.');
  if (!now_.includes(by.id)) throw new StepError('You are not one of the people asked to sign this off right now.', 'لست ممن طُلب منهم اعتماد هذا الطلب الآن.');
  const reason = String(comment || '').trim().slice(0, 2000);
  if (decision === 'reject' && !reason) throw new StepError('Say why you are declining, so the officer can explain it.', 'اذكر سبب الرفض ليتمكن الموظف من توضيحه.');
  if (decision === 'approve' && !reason && r.def.steps[w.index]?.require_comment) throw new StepError('This sign-off needs a comment: say what you checked.', 'يتطلب هذا الاعتماد تعليقًا: اذكر ما تحققت منه.');
  const rec = r.record_id ? getRecord(r.record_id) || null : null;
  // An earlier sign-off in this run whose figures changed since (a change no event announced, such as a
  // recalculation) does not count towards this answer: it is void and the sign-off starts again.
  const stale = rec ? staleSignoffs(r, rec) : [];
  if (stale.length) {
    const said = voidSignoffs(r, rec!, stale);
    throw new StepError(`This sign-off is no longer waiting for an answer: ${said.en} It starts again.`, `لم يعد هذا الاعتماد بانتظار رد: ${said.ar} ويبدأ من جديد.`);
  }
  const pending = st.mode === 'sequence' ? st.approvers.slice(st.level, st.level + 1) : st.approvers.filter((id) => !st.votes.some((v) => v.by === id));
  const onBehalf = !st.approvers.includes(by.id) ? pending : [];
  const at = now();
  st.votes.push({ by: by.id, decision, ...(reason ? { comment: reason } : {}), at, ...(onBehalf.length ? { on_behalf: onBehalf } : {}), ...(rec ? { seen: seenOf(w.step, rec) } : {}) });
  const res = r.steps[w.index];
  const what = `“${r.def.name.en}”${rec ? ` for ${rec.title}` : ''}`;
  const behalf = onBehalf.length ? ` on behalf of ${names(onBehalf, 'en')}` : '';
  ledger({
    actor: by.id,
    actorType: 'user',
    action: decision === 'approve' ? 'routine.signoff_approved' : 'routine.signoff_declined',
    subject: rec?.id || r.def.id,
    deskId: r.def.desk_id,
    summary: decision === 'approve' ? `${by.name} approved ${what}${behalf}.` : `${by.name} declined ${what}${behalf}: ${reason}`,
    data: { runId: r.id, routineId: r.def.id, step: w.index, comment: reason || null, onBehalf },
  });

  const finishStep = (status: 'done' | 'rejected', summary: Bi) => {
    r.steps[w.index] = { ...res, status, summary, data: st, finished_at: at, ms: Date.now() - Date.parse(res.started_at) };
  };
  const approvedBy = () => {
    const ids = st.votes.filter((v) => v.decision === 'approve').map((v) => v.by);
    return { en: `Approved by ${names(ids, 'en')}${behalf}`, ar: `اعتمده ${names(ids, 'ar')}${onBehalf.length ? ` نيابةً عن ${names(onBehalf, 'ar')}` : ''}` };
  };

  if (decision === 'reject') {
    finishStep('rejected', { en: `Declined by ${by.name}: ${reason}`, ar: `رفضه ${by.name_ar || by.name}: ${reason}` });
    markRest(r, w.index + 1);
    const owner = getUserById(r.def.owner);
    if (rec && owner) {
      const actor: Actor = { kind: 'routine', user: owner, runId: r.id, routineId: r.def.id, routineName: r.def.name.en };
      try {
        addNoteAs(actor, rec.id, `Sign-off declined by ${by.name}: ${reason}`, `رفض ${by.name_ar || by.name} الاعتماد: ${reason}`);
        if (w.step.on_reject?.field) {
          // The value may be a formula or a {{field}}, worked out on the record as it is now.
          const v = w.step.on_reject.value;
          const value = typeof v === 'string' && (v.startsWith('=') || v.includes('{{')) ? seriesValue(v, { ...r.vars, ...rec.data, title: rec.title, record_id: rec.id, today: localToday() }) : v;
          updateRecordAs(actor, rec.id, { [w.step.on_reject.field]: value }, { note: `Workflow: ${r.def.name.en}` });
        }
      } catch (e) {
        console.warn('[routines] decline follow-up', r.id, (e as Error).message);
      }
      // The person handling the case hears the decision and the reason.
      const f = assigneeField(entityFor(rec.module, rec.entity));
      const handler = f ? String(rec.data[f.id] || '') : '';
      const tell = handler && handler !== by.id ? handler : r.def.owner !== by.id ? r.def.owner : '';
      if (tell) {
        const u = getUserById(tell);
        const ar = u?.locale === 'ar';
        notify(tell, {
          kind: 'signoff',
          title: ar ? `رُفض الاعتماد: ${rec.title}` : `Sign-off declined: ${rec.title}`,
          body: ar ? `${by.name_ar || by.name}: ${reason}` : `${by.name}: ${reason}`,
          href: `#/record/${rec.id}`,
          attention: true,
          data: { routineId: r.def.id, runId: r.id, recordId: rec.id },
        });
      }
    }
    publish('global', 'routine.signoff', { routineId: r.routine_id, runId: r.id, recordId: r.record_id });
    return finish(r, 'done', null);
  }

  // Approved: is the step settled?
  const approvals = st.votes.filter((v) => v.decision === 'approve').length;
  let settled = (st.mode === 'any' && approvals >= (st.min || 1)) || onBehalf.length > 0;
  if (st.mode === 'all' && !settled) settled = st.approvers.every((id) => st.votes.some((v) => v.by === id && v.decision === 'approve'));
  if (st.mode === 'sequence' && !settled) {
    st.level += 1;
    settled = st.level >= st.approvers.length;
    if (!settled) {
      const next = st.approvers.slice(st.level, st.level + 1);
      const sla = Number(w.step.sla_hours) || 0;
      st.due_at = sla ? new Date(Date.now() + sla * 3_600_000).toISOString() : null;
      st.escalated = null;
      r.resume_at = st.due_at;
      notifyApprovers(next, { def: r.def, step: w.step, rec, runId: r.id, dueAt: st.due_at, reason: 'next' });
    }
  }
  if (!settled) {
    r.steps[w.index] = { ...res, data: st, summary: waitingSummary(st) };
    saveRun(r);
    emit(r, 'signoff.progress', { index: w.index });
    publish('global', 'routine.signoff', { routineId: r.routine_id, runId: r.id, recordId: r.record_id });
    return r;
  }
  finishStep('done', approvedBy());
  // Later steps can stamp who signed off and what they said: {{approved_by}}, {{approval_comment}}.
  r.vars = { ...(r.vars || {}), approved_by: by.id, approval_comment: reason || '' };
  r.status = 'running';
  r.resume_at = null;
  saveRun(r);
  emit(r, 'run.resumed', { index: w.index });
  publish('global', 'routine.signoff', { routineId: r.routine_id, runId: r.id, recordId: r.record_id });
  return continueRun(r);
}

// ---- run now / dry run ---------------------------------------------------------------------------
export function scopeOf(def: RoutineDef) {
  const t = def.trigger;
  return t.module && t.entity ? { module: t.module, entity: t.entity, ent: entityFor(t.module, t.entity) } : null;
}

const RECORD_STEPS = new Set(['check', 'set_field', 'add_note', 'draft_message', 'remind']);
export const needsRecord = (def: RoutineDef) => def.trigger.type === 'event' || def.check.length > 0 || def.steps.some((s) => RECORD_STEPS.has(s.type));

/** Latest record (visible to the person) that passes the routine's check. */
export function sampleRecord(def: RoutineDef, user: User): RecordRow | undefined {
  const sc = scopeOf(def);
  if (!sc?.ent) return undefined;
  const recent = listRecords(user, { module: sc.module, entity: sc.entity, order: 'updated', limit: 300 });
  return recent.find((r) => evaluate(def.check, r, sc.ent).passed) || (def.check.length ? undefined : recent[0]);
}

/** How many of the latest 50 records the check would let through. */
export function impactOf(def: RoutineDef, user: User) {
  const sc = scopeOf(def);
  if (!sc?.ent) return null;
  const recent = listRecords(user, { module: sc.module, entity: sc.entity, order: 'created', limit: 50 });
  return { matched: recent.filter((r) => evaluate(def.check, r, sc.ent).passed).length, of: recent.length };
}

export async function runNow(def: RoutineDef, o: { recordId?: string | null; dry: boolean; by: User }) {
  if (!o.dry && def.status === 'draft') throw new StepError('Publish this workflow before running it for real. A dry run works on drafts.', 'انشر سير العمل هذا قبل تشغيله فعليًا. يمكن إجراء تشغيل تجريبي على المسودات.');
  let rec: RecordRow | undefined;
  if (o.recordId) {
    rec = getRecordFor(o.by, o.recordId);
    if (!rec) throw new StepError('That record was not found, or you cannot open it.', 'لم يُعثر على السجل، أو لا تملك صلاحية فتحه.');
  } else if (needsRecord(def)) {
    rec = sampleRecord(def, o.by);
    if (!rec) throw new StepError('No record matches this workflow right now, so there is nothing to run it on.', 'لا يوجد سجل يطابق سير العمل هذا حاليًا، فلا شيء يُشغَّل عليه.');
  }
  const started = await startRun(def, { trigger: { type: 'manual', by: o.by.id, dry: o.dry }, recordId: rec?.id ?? null, mode: o.dry ? 'dry' : 'live' });
  if (!o.dry) {
    ledger({ actor: o.by.id, actorType: 'user', action: 'routine.run_requested', subject: def.id, deskId: def.desk_id, summary: `${o.by.name} ran “${def.name.en}”${rec ? ` on ${rec.title}` : ''}.`, data: { runId: started.run.id, recordId: rec?.id ?? null } });
    return { run: started.run, done: started.done, impact: null };
  }
  const run = await started.done;
  return { run, done: started.done, impact: impactOf(def, o.by) };
}
