// HTTP API for routines (mounted at /api/routines). Everything needs a session except the webhook,
// which checks the routine's own secret token instead.
import crypto from 'node:crypto';
import { Hono, type Context } from 'hono';
import { freshBody, requireUser, type AppEnv } from '../auth.ts';
import { getSetting, now } from '../db.ts';
import { workCalendar } from '../calendar.ts';
import { publish } from '../events.ts';
import { can, ROLE_INFO, type User } from '../policy.ts';
import { record as ledger } from '../ledger.ts';
import { getRecord } from '../records.ts';
import { installedModules, people, resolveRecord, actorName } from '../modules/registry.ts';
import { canSee } from '../policy.ts';
import { slug } from '../modules/manifest.ts';
import { BriefClassError, briefClass } from '../modules/builder.ts';
import { describeChain } from './describe.ts';
import { bi, lint, normalizeConditions, normalizeSteps, normalizeTrigger, serverCtx } from './define.ts';
import { draftRoutine, sentencesFor } from './draft.ts';
import { decide, impactOf, nextRunAt, refreshSchedules, runNow, sampleRecord, skipWait, startRun } from './engine.ts';
import { approvalView, dutiesReasonMissing, dutyReport, isApproverOf } from './approval.ts';
import { StepError } from './steps.ts';
import { deleteRoutine, deskMap, getRoutine, getRun, hookToken, insertRoutine, listRoutineRows, listRuns, rotateHookToken, runStats, saveRoutine, tokenMatches, waitingRuns, type RunRow } from './store.ts';
import { listTemplates } from './templates.ts';
import { listConnectors } from '../connectors/store.ts';
import type { Bi, RoutineDef } from './types.ts';

export interface DeskInfo {
  name?: Bi;
  owner?: string;
  members?: string[];
  module?: string;
  entity?: string;
}
export const desks = () => deskMap();

// ---- permissions ----------------------------------------------------------------------------------
const inDesk = (user: User, deskId: string | null) => !!deskId && (user.groups.includes(deskId) || !!desks()[deskId]?.members?.includes(user.id) || desks()[deskId]?.owner === user.id);
export function canView(user: User, d: RoutineDef) {
  return can(user, 'admin') || can(user, 'ledger.read') || d.owner === user.id || inDesk(user, d.desk_id) || (!d.desk_id && d.owner === user.id);
}
export function canEdit(user: User, d: RoutineDef) {
  if (user.roles.length && user.roles.every((r) => r === 'auditor')) return false;
  return can(user, 'admin') || d.owner === user.id || (user.roles.includes('desk_owner') && inDesk(user, d.desk_id));
}
const canPublish = (user: User, d: Pick<RoutineDef, 'desk_id'>) => can(user, 'admin') || (can(user, 'routine.publish') && (!d.desk_id || inDesk(user, d.desk_id)));

// ---- shapes ---------------------------------------------------------------------------------------
const nameOf = (id: string): Bi => {
  const p = people().get(id);
  return p ? { en: p.name, ar: p.name_ar || p.name } : { en: actorName(id, 'en'), ar: actorName(id, 'ar') };
};

function brief(d: RoutineDef, user: User) {
  const ctx = serverCtx();
  const s = sentencesFor(d);
  return {
    id: d.id,
    name: d.name,
    description: d.description ?? null,
    status: d.status,
    desk_id: d.desk_id,
    desk: d.desk_id ? desks()[d.desk_id]?.name || { en: d.desk_id } : null,
    owner: { id: d.owner, name: nameOf(d.owner) },
    trigger: d.trigger,
    triggerText: s.trigger,
    checkText: s.check,
    chain: { en: describeChain(d.steps, ctx, d.trigger, 'en'), ar: describeChain(d.steps, ctx, d.trigger, 'ar') },
    stepCount: d.steps.length,
    stats: runStats(d.id),
    nextRun: d.status === 'live' ? nextRunAt(d.id) : null,
    source: d.source,
    version: d.version,
    faces: d.faces,
    published_by: d.published_by ? { id: d.published_by, name: nameOf(d.published_by) } : null,
    published_at: d.published_at,
    updated_at: d.updated_at,
    canEdit: canEdit(user, d),
    canPublish: canPublish(user, d),
  };
}

function runView(r: RunRow, user: User) {
  const rec = r.record_id ? getRecord(r.record_id) : undefined;
  const visible = rec && canSee(user, rec.classification, rec.acl);
  return {
    id: r.id,
    routine_id: r.routine_id,
    version: r.version,
    mode: r.mode,
    status: r.status,
    trigger: r.trigger,
    record: rec ? (visible ? { id: rec.id, title: rec.title, module: rec.module, entity: rec.entity } : { id: null, title: '•••', hidden: true }) : null,
    check: visible || !rec ? r.check : null,
    steps: visible || !rec ? r.steps : r.steps.map((s) => ({ ...s, preview: null, detail: null })),
    cursor: r.cursor,
    resume_at: r.resume_at,
    error: r.error,
    started_at: r.started_at,
    finished_at: r.finished_at,
    by: r.trigger?.by ? { id: r.trigger.by, name: nameOf(r.trigger.by) } : null,
    // The check did not match: nothing happened, the UI hides these by default.
    notApplicable: r.status === 'skipped' && !r.error,
    approval: r.mode === 'live' ? approvalView(r, user) : null,
  };
}

function fail(c: Context, e: unknown, status = 400) {
  if (e instanceof StepError) return c.json({ error: e.message, error_ar: e.ar }, status as any);
  return c.json({ error: (e as Error)?.message || String(e) }, status as any);
}

/** Schedules follow the change, and open lists (sidebar, list page) refresh. */
function changed(id: string) {
  refreshSchedules();
  publish('global', 'routines.changed', { id });
}

/** The body, and then the person acting asked about again (freshBody): a change acts on who they are when it arrives. */
const body = async (c: Context) => (await freshBody(c as Context<AppEnv>)) as any;

const DUTIES_OFF = new StepError('A payment sign-off with the four-eyes rule turned off needs a reason.', 'إيقاف قاعدة الاعتماد المزدوج في اعتماد يتعلق بمبلغ يحتاج إلى سبب.');

/** The reason for turning the rule off is kept in the activity record, once per distinct reason. */
function noteDutiesOff(me: User, d: RoutineDef, before: RoutineDef['steps'] = []) {
  const had = new Set(before.filter((s) => s.type === 'approval' && s.maker_checker === false).map((s) => s.maker_checker_reason || ''));
  for (const s of d.steps) {
    if (s.type !== 'approval' || s.maker_checker !== false) continue;
    const reason = String(s.maker_checker_reason || '').trim();
    if (!reason || had.has(reason)) continue;
    ledger({ actor: me.id, actorType: 'user', action: 'routine.duties_off', subject: d.id, deskId: d.desk_id, summary: reason, data: { reason } });
  }
}

function uniqueRoutineId(name: string) {
  const base = slug(name).replace(/_/g, '-').slice(0, 40) || 'routine';
  let id = base;
  for (let n = 2; getRoutine(id); n++) id = `${base}-${n}`;
  return id;
}

/** Normalises editor input; throws plain-language errors. */
function parseDef(b: any, cur?: RoutineDef) {
  const out: Partial<RoutineDef> = {};
  if (b.name !== undefined) {
    out.name = bi(b.name);
    if (!out.name.en.trim() && !out.name.ar?.trim()) throw new Error('Give the workflow a name.');
    if (!out.name.en.trim()) out.name.en = out.name.ar!;
  }
  if (b.description !== undefined) out.description = b.description ? bi(b.description) : null;
  if (b.desk_id !== undefined) out.desk_id = b.desk_id ? String(b.desk_id) : null;
  if (b.trigger !== undefined) out.trigger = normalizeTrigger(b.trigger);
  if (b.check !== undefined) out.check = normalizeConditions(b.check);
  if (b.steps !== undefined) out.steps = normalizeSteps(b.steps);
  if (b.faces !== undefined) out.faces = Array.isArray(b.faces) ? b.faces.map(String) : [];
  if (!cur && !out.trigger) throw new Error('Choose what starts the workflow.');
  return out;
}

// ---- router ---------------------------------------------------------------------------------------
export const routinesRouter = new Hono<AppEnv>();

// Webhook: another system starts a live routine. No session; the routine's secret token is required.
routinesRouter.post('/:id/hook', async (c) => {
  const d = getRoutine(c.req.param('id'));
  const token = c.req.query('token') || c.req.header('x-sullam-token') || '';
  if (!d || !tokenMatches(d.id, token)) return c.json({ error: 'Unknown workflow or wrong token.' }, 404);
  if (d.status !== 'live') return c.json({ error: 'This workflow is not live.' }, 409);
  if (d.trigger.type !== 'webhook' && !d.faces.includes('api')) return c.json({ error: 'This workflow does not accept web calls.' }, 403);
  const b = await body(c);
  let recordId: string | null = null;
  if (b.recordId || b.ref) {
    const scope = d.trigger.module && d.trigger.entity ? { module: d.trigger.module, entity: d.trigger.entity } : undefined;
    const rec = resolveRecord(String(b.recordId || b.ref), scope);
    if (!rec) return c.json({ error: 'Record not found.' }, 404);
    recordId = rec.id;
  }
  const caller = c.req.header('user-agent')?.slice(0, 80) || 'unknown';
  const { run } = await startRun(d, { trigger: { type: 'webhook', caller }, recordId, mode: 'live', vars: b.vars && typeof b.vars === 'object' ? { payload: b.vars } : {} });
  ledger({ actor: `routine:${d.id}`, actorType: 'system', action: 'routine.webhook_received', subject: d.id, deskId: d.desk_id, summary: `Workflow “${d.name.en}” was started by a web call${recordId ? ` for ${getRecord(recordId)?.title}` : ''}.`, data: { runId: run.id, caller } });
  return c.json({ runId: run.id, status: run.status }, 202);
});

routinesRouter.use('*', requireUser);

routinesRouter.get('/', (c) => {
  const me = c.get('user');
  const list = listRoutineRows().filter((d) => canView(me, d));
  const order = { live: 0, paused: 1, draft: 2 } as const;
  list.sort((a, b) => order[a.status] - order[b.status] || a.name.en.localeCompare(b.name.en));
  return c.json({ routines: list.map((d) => brief(d, me)), canCreate: !(me.roles.length && me.roles.every((r) => r === 'auditor')), emergency: getSetting<any>('emergency_stop', { active: false }) });
});

routinesRouter.get('/meta', (c) => {
  const me = c.get('user');
  const entities = installedModules().flatMap((m) =>
    m.manifest.entities
      .filter((e) => canSee(me, e.classification, e.acl))
      .map((e) => ({ module: m.id, moduleName: m.manifest.name, entity: e.id, label: e.label, plural: e.plural, statusField: e.statusField || null, fields: e.fields.map((f) => ({ id: f.id, type: f.type, label: f.label, options: f.options, ...(f.type === 'ref' ? { module: f.module || m.id, entity: f.entity } : {}) })) })),
  );
  const d = desks();
  return c.json({
    entities,
    templates: listTemplates().map((t) => ({ id: t.id, title: t.title })),
    roles: Object.entries(ROLE_INFO).map(([id, r]) => ({ id, label: { en: r.en, ar: r.ar } })),
    desks: Object.entries(d)
      .filter(([id]) => can(me, 'admin') || inDesk(me, id) || can(me, 'ledger.read'))
      .map(([id, x]) => ({ id, name: x.name || { en: id }, module: x.module || null, entity: x.entity || null })),
    people: [...people().values()].map((p) => ({ id: p.id, name: { en: p.name, ar: p.name_ar || p.name } })),
    egressAllowed: getSetting<boolean>('routines.webhooks.allowEgress', false),
    systems: listConnectors().map((d) => ({ id: d.id, name: d.name, mode: d.mode, icon: d.icon, operations: d.operations.map((o) => ({ id: o.id, name: o.name, risk: o.risk, input: o.input || null })) })),
    groups: getSetting<Record<string, any>>('groups', {}),
    weekend: workCalendar().weekend,
  });
});

routinesRouter.post('/draft', async (c) => {
  const b = await body(c);
  try {
    // Drafted only by a model allowed the brief's class (briefClass).
    const text = String(b.text || '');
    return c.json(await draftRoutine(text, briefClass(c.get('user'), b.dataClass, text)));
  } catch (e) {
    return fail(c, e, e instanceof BriefClassError ? e.status : 400);
  }
});

routinesRouter.post('/', async (c) => {
  const me = c.get('user');
  if (me.roles.length && me.roles.every((r) => r === 'auditor')) return c.json({ error: 'Auditors can read workflows but not create them.' }, 403);
  const b = await body(c);
  try {
    const p = parseDef(b);
    if (p.desk_id && !can(me, 'admin') && !inDesk(me, p.desk_id)) return c.json({ error: 'You can only add workflows to your own desk.' }, 403);
    if (dutiesReasonMissing(p.trigger!, p.steps || [])) throw DUTIES_OFF;
    const d = insertRoutine({
      id: uniqueRoutineId(p.name?.en || 'routine'),
      name: p.name || { en: 'New workflow', ar: 'إجراء جديد' },
      description: p.description ?? null,
      desk_id: p.desk_id ?? null,
      owner: me.id,
      status: 'draft',
      trigger: p.trigger!,
      check: p.check || [],
      steps: p.steps || [],
      faces: p.faces || ['chat', 'table'],
      source: b.drafted ? 'draft' : 'user',
      published_by: null,
      published_at: null,
      created_by: me.id,
    });
    ledger({ actor: me.id, actorType: 'user', action: 'routine.created', subject: d.id, deskId: d.desk_id, summary: `${me.name} created the workflow “${d.name.en}” as a draft.`, data: { steps: d.steps.length } });
    noteDutiesOff(me, d);
    changed(d.id);
    return c.json({ routine: brief(d, me) }, 201);
  } catch (e) {
    return fail(c, e);
  }
});

routinesRouter.get('/runs/:runId', (c) => {
  const me = c.get('user');
  const r = getRun(c.req.param('runId'));
  const d = r && getRoutine(r.routine_id);
  if (!r || !d || !(canView(me, d) || isApproverOf(me, r))) return c.json({ error: 'Run not found.' }, 404);
  return c.json({ run: runView(r, me) });
});

// A person's answer to a sign-off. Only the people asked (or escalated to) may answer; Sullam never does.
routinesRouter.post('/runs/:runId/decide', async (c) => {
  const me = c.get('user');
  const r = getRun(c.req.param('runId'));
  const d = r && getRoutine(r.routine_id);
  if (!r || !d || !(canView(me, d) || isApproverOf(me, r))) return c.json({ error: 'Run not found.' }, 404);
  const b = await body(c);
  if (b.decision !== 'approve' && b.decision !== 'reject') return c.json({ error: 'Answer with approve or reject.' }, 400);
  try {
    const done = decide(r.id, me, b.decision, b.comment);
    await Promise.race([done, new Promise((res) => setTimeout(res, 1500))]);
    return c.json({ run: runView(getRun(r.id)!, me) });
  } catch (e) {
    const status = e instanceof StepError && /not one of the people|someone else must sign/.test(e.message) ? 403 : e instanceof StepError && /no longer waiting/.test(e.message) ? 409 : 400;
    return fail(c, e, status);
  }
});

routinesRouter.post('/runs/:runId/skip-wait', async (c) => {
  const me = c.get('user');
  const r = getRun(c.req.param('runId'));
  const d = r && getRoutine(r.routine_id);
  if (!r || !d || !canView(me, d)) return c.json({ error: 'Run not found.' }, 404);
  if (!canEdit(me, d)) return c.json({ error: 'Only the workflow owner or a desk owner can skip a wait.' }, 403);
  try {
    const done = skipWait(r.id, me);
    // Return once the next steps have started; the page follows the rest live.
    await Promise.race([done, new Promise((res) => setTimeout(res, 1500))]);
    return c.json({ run: runView(getRun(r.id)!, me) });
  } catch (e) {
    return fail(c, e);
  }
});

// One person holding two duties on a payment. Registered before /:id so "conflicts" is not read as an id.
routinesRouter.get('/conflicts', (c) => {
  const me = c.get('user');
  if (!can(me, 'admin') && !can(me, 'ledger.read')) return c.json({ error: 'You cannot see this report.', error_ar: 'لا يمكنك الاطلاع على هذا التقرير.' }, 403);
  const report = dutyReport();
  const runs = report.runs.filter((hit) => {
    const d = getRoutine(hit.routineId);
    if (!d || !canView(me, d)) return false;
    const recId = hit.record.startsWith('#/record/') ? hit.record.slice('#/record/'.length) : '';
    if (!recId) return true;
    const rec = getRecord(recId);
    return !!rec && canSee(me, rec.classification, rec.acl);
  });
  return c.json({ runs, people: report.people });
});

routinesRouter.get('/:id', (c) => {
  const me = c.get('user');
  const d = getRoutine(c.req.param('id'));
  if (!d || !canView(me, d)) return c.json({ error: 'Workflow not found.' }, 404);
  const editor = canEdit(me, d);
  const sample = d.trigger.module ? sampleRecord(d, me) : undefined;
  return c.json({
    routine: { ...brief(d, me), check: d.check, steps: d.steps, sentences: sentencesFor(d) },
    issues: lint(d),
    runs: listRuns(d.id, 30).map((r) => runView(r, me)),
    waiting: waitingRuns(d.id).map((r) => runView(r, me)),
    hook: editor ? { url: `/api/routines/${d.id}/hook`, token: hookToken(d.id), accepts: d.trigger.type === 'webhook' || d.faces.includes('api') } : null,
    sample: sample ? { id: sample.id, title: sample.title } : null,
    impact: impactOf(d, me),
  });
});

routinesRouter.put('/:id', async (c) => {
  const b = await body(c);
  const me = c.get('user');
  const d = getRoutine(c.req.param('id'));
  if (!d || !canView(me, d)) return c.json({ error: 'Workflow not found.' }, 404);
  if (!canEdit(me, d)) return c.json({ error: 'Only the workflow owner or a desk owner can change it.' }, 403);
  try {
    const p = parseDef(b, d);
    if (p.desk_id && p.desk_id !== d.desk_id && !can(me, 'admin') && !inDesk(me, p.desk_id)) return c.json({ error: 'You can only move workflows to your own desk.' }, 403);
    if (dutiesReasonMissing(p.trigger || d.trigger, p.steps || d.steps)) throw DUTIES_OFF;
    // A live routine acts under its publisher's authority; edits by someone who cannot publish send it back to draft.
    const demote = d.status === 'live' && !canPublish(me, { desk_id: p.desk_id ?? d.desk_id });
    // A live routine keeps running its current version unless the edit is complete and valid.
    if (d.status === 'live' && !demote) {
      const issues = lint({ ...d, ...p } as RoutineDef);
      if (issues.length) return c.json({ error: issues[0].en, error_ar: issues[0].ar, issues, kept: 'live' }, 400);
    }
    const next = saveRoutine(d.id, { ...p, ...(demote ? { status: 'draft' as const } : {}) });
    ledger({ actor: me.id, actorType: 'user', action: 'routine.updated', subject: d.id, deskId: next.desk_id, summary: `${me.name} changed the workflow “${next.name.en}” (version ${next.version})${demote ? '; it went back to draft until a desk owner publishes it' : ''}.`, data: { fields: Object.keys(p), demoted: demote } });
    if (p.steps) noteDutiesOff(me, next, d.steps);
    changed(d.id);
    return c.json({ routine: brief(getRoutine(d.id)!, me), demoted: demote, issues: lint(getRoutine(d.id)!) });
  } catch (e) {
    return fail(c, e);
  }
});

routinesRouter.post('/:id/status', async (c) => {
  const { status } = await body(c);
  const me = c.get('user');
  const d = getRoutine(c.req.param('id'));
  if (!d || !canView(me, d)) return c.json({ error: 'Workflow not found.' }, 404);
  if (!['live', 'paused', 'draft'].includes(status)) return c.json({ error: 'Status must be live, paused or draft.' }, 400);
  if (status === d.status) return c.json({ routine: brief(d, me) });
  if (status === 'live') {
    if (!canPublish(me, d)) return c.json({ error: 'Only a desk owner can publish a workflow. It will act under their authority.', error_ar: 'لا ينشر سير العمل إلا مالك المكتب، إذ يعمل بصلاحياته.' }, 403);
    const issues = lint(d);
    if (issues.length) return c.json({ error: issues[0].en, error_ar: issues[0].ar, issues }, 400);
    const at = now();
    saveRoutine(d.id, { status: 'live', owner: me.id, published_by: me.id, published_at: at }, false);
    ledger({ actor: me.id, actorType: 'user', action: 'routine.published', subject: d.id, deskId: d.desk_id, summary: `${me.name} published the workflow “${d.name.en}” (version ${d.version}). It now acts under ${me.name}'s authority.`, data: { version: d.version, previousOwner: d.owner } });
  } else {
    if (!canEdit(me, d)) return c.json({ error: 'Only the workflow owner or a desk owner can change it.' }, 403);
    saveRoutine(d.id, { status }, false);
    ledger({ actor: me.id, actorType: 'user', action: status === 'paused' ? 'routine.paused' : 'routine.unpublished', subject: d.id, deskId: d.desk_id, summary: `${me.name} ${status === 'paused' ? 'paused' : 'moved back to draft'} the workflow “${d.name.en}”.`, data: { from: d.status } });
  }
  changed(d.id);
  return c.json({ routine: brief(getRoutine(d.id)!, me) });
});

routinesRouter.delete('/:id', (c) => {
  const me = c.get('user');
  const d = getRoutine(c.req.param('id'));
  if (!d || !canView(me, d)) return c.json({ error: 'Workflow not found.' }, 404);
  if (!canEdit(me, d)) return c.json({ error: 'Only the workflow owner or a desk owner can delete it.' }, 403);
  if (d.status === 'live') return c.json({ error: 'Pause the workflow before deleting it.', error_ar: 'أوقف سير العمل مؤقتًا قبل حذفه.' }, 409);
  deleteRoutine(d.id);
  ledger({ actor: me.id, actorType: 'user', action: 'routine.deleted', subject: d.id, deskId: d.desk_id, summary: `${me.name} deleted the workflow “${d.name.en}”.`, data: { version: d.version } });
  changed(d.id);
  return c.json({ ok: true });
});

routinesRouter.post('/:id/run', async (c) => {
  const me = c.get('user');
  const d = getRoutine(c.req.param('id'));
  if (!d || !canView(me, d)) return c.json({ error: 'Workflow not found.' }, 404);
  const b = await body(c);
  const dry = b.dry !== false;
  if (!dry && !canEdit(me, d)) return c.json({ error: 'Only the workflow owner or a desk owner can run it for real. Try a dry run.', error_ar: 'لا يشغّل سير العمل فعليًا إلا مالكه أو مالك المكتب. جرّب التشغيل التجريبي.' }, 403);
  try {
    const res = await runNow(d, { recordId: b.recordId ? String(b.recordId) : null, dry, by: me });
    if (!dry) await Promise.race([res.done, new Promise((r) => setTimeout(r, 400))]);
    return c.json({ run: runView(getRun(res.run.id)!, me), impact: res.impact });
  } catch (e) {
    return fail(c, e);
  }
});

routinesRouter.get('/:id/runs', (c) => {
  const me = c.get('user');
  const d = getRoutine(c.req.param('id'));
  if (!d || !canView(me, d)) return c.json({ error: 'Workflow not found.' }, 404);
  const limit = Math.min(200, Number(c.req.query('limit')) || 50);
  const mode = c.req.query('mode');
  const runs = listRuns(d.id, limit * 2).filter((r) => !mode || r.mode === mode);
  return c.json({ runs: runs.slice(0, limit).map((r) => runView(r, me)) });
});

routinesRouter.post('/:id/token', (c) => {
  const me = c.get('user');
  const d = getRoutine(c.req.param('id'));
  if (!d || !canView(me, d)) return c.json({ error: 'Workflow not found.' }, 404);
  if (!canEdit(me, d)) return c.json({ error: 'Only the workflow owner or a desk owner can change the token.' }, 403);
  const token = rotateHookToken(d.id);
  ledger({ actor: me.id, actorType: 'user', action: 'routine.token_rotated', subject: d.id, deskId: d.desk_id, summary: `${me.name} issued a new web address token for “${d.name.en}”. The old one stopped working.`, data: { fingerprint: crypto.createHash('sha256').update(token).digest('hex').slice(0, 8) } });
  return c.json({ token });
});

