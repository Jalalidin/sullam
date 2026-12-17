// HTTP API for the Apps area.
//   /api/modules/...  catalogue, install/uninstall, builder drafts, records of one entity
//   /api/records/...  one record: detail, update, notes, custom actions, files
import { plainError } from '../errors.ts';
import fs from 'node:fs';
import path from 'node:path';
import { Hono, type Context } from 'hono';
import { freshBody, requireUser, requirePerm, type AppEnv } from '../auth.ts';
import { all, get } from '../db.ts';
import { can, canSee, type User } from '../policy.ts';
import { record as ledger } from '../ledger.ts';
import { sendFile } from '../files.ts';
import { MIME } from '../kb/ingest.ts';
import { getRecordFor, listRecords, recordHistory, countRecords, countByStatus, VersionConflict, madeWithKey, keepKey, type RecordRow } from '../records.ts';
import { createHash } from 'node:crypto';
import { formatValue, getEntity, getField, normalizeManifest, pick, toneOf, type EntityDef, type Manifest } from './manifest.ts';
import {
  conflictAnswer,
  listModules,
  getModule,
  install,
  uninstall,
  upsertModule,
  toolNamesFor,
  people,
  actorName,
  canWrite,
  createRecordAs,
  updateRecordAs,
  addNoteAs,
  recordExtras,
  namer,
  duplicatesOf,
  mergeRecords,
  MergeError,
  isOneOf,
  entityFor,
  ValidationError,
  eraseRecordAs,
  eraseFieldAs,
  type Actor,
} from './registry.ts';
import { listNotes, listOutbox, saveFile, getFile, saveDraft, getDraft, markDraftInstalled, setSamples, type ModuleRow } from './store.ts';
import { BriefClassError, briefClass, draftManifest } from './builder.ts';
import { computeDashboard, sourceResolver } from './dashboard.ts';
import { actionShape, runCustomAction, customToolName } from './tools.ts';
import { seedInstall } from './seeding.ts';
import { discardOutboxDraft, editOutboxDraft, getOutboxItem, outboxEditable, queueOutboxDraft } from './outbox.ts';
import { DraftError } from '../drafts.ts';
import { canViewJob } from '../agent/harness.ts';
import { jobsMentioning } from '../agent/store.ts';
import { ProactiveError, approveFinding, discardFindingDraft, editFindingDraft, mayEditDraft } from '../proactive/engine.ts';
import { getFinding } from '../proactive/store.ts';
import type { OutboxRow } from './store.ts';
import { nameKey, plainName } from '../invisible.ts';
import { ChangeError, confirmedUninstall, dependentsOf, hasDependents, previewChange, publishChange, resumeUninstallHolds, rollbackChange, uninstallOffers, updateFromPack } from './change.ts';

const PROTECTED = new Set(['core', 'industry']);

function fail(c: Context, e: unknown, status = 400) {
  if (e instanceof ValidationError) return c.json({ error: e.message, errors: e.errors }, 400);
  return c.json({ error: plainError(e, undefined, `${c.req.method} ${c.req.path}`) }, status as any);
}

const userActor = (user: User): Actor => ({ kind: 'user', user });
const bothNames = (by: string | null | undefined) => ({ en: actorName(by, 'en'), ar: actorName(by, 'ar') });

function summary(row: ModuleRow, user: User) {
  const m = row.manifest;
  const entities = m.entities.map((e) => {
    const visible = canSee(user, e.classification, e.acl);
    return {
      id: e.id,
      label: e.label,
      plural: e.plural,
      icon: e.icon || null,
      classification: e.classification,
      visible,
      statusField: e.statusField || null,
      // Only the records this reader may see (issue 23): a count of hidden ones would say they exist.
      count: visible ? countRecords(m.id, e.id, undefined, user) : null,
    };
  });
  return {
    id: m.id,
    name: m.name,
    description: m.description || null,
    icon: m.icon,
    category: m.category,
    section: m.section || null,
    source: row.source,
    version: m.version,
    installed: row.installed,
    installedAt: row.installed_at,
    installedBy: row.installed_by ? bothNames(row.installed_by) : null,
    uninstallable: !PROTECTED.has(m.category),
    access: entities.some((e) => e.visible),
    archived: row.installed ? 0 : (get<any>('SELECT COUNT(*) AS n FROM records WHERE module = ?', m.id)?.n as number) || 0,
    entities,
    tools: toolNamesFor(m),
    actions: m.tools.map((t) => ({ id: t.id, title: t.title, risk: t.risk, entity: t.entity })),
  };
}

function slimRecord(r: RecordRow) {
  return { id: r.id, title: r.title, status: r.status, data: r.data, classification: r.classification, version: r.version, created_at: r.created_at, updated_at: r.updated_at, updated_by: r.updated_by };
}

// ---- /api/modules -------------------------------------------------------------------------------
export const modulesRouter = new Hono<AppEnv>();
modulesRouter.use('*', requireUser);

modulesRouter.get('/', (c) => {
  const user = c.get('user');
  const rows = listModules().map((r) => summary(r, user));
  return c.json({ installed: rows.filter((r) => r.installed), available: rows.filter((r) => !r.installed), canInstall: can(user, 'modules.install') });
});

modulesRouter.get('/people', (c) => {
  const list = [...people().values()].filter((p) => !p.service);
  // Two people whose names read the same (in English or in Arabic) are told apart by their email wherever
  // someone is picked; everyone else is listed by name only.
  const keys = (p: any) => new Set([p.name, p.name_ar].filter(Boolean).map((n: string) => nameKey(n)).filter(Boolean));
  const count = new Map<string, number>();
  for (const p of list) for (const k of keys(p)) count.set(k, (count.get(k) || 0) + 1);
  const twins = list.filter((p) => [...keys(p)].some((k) => (count.get(k) || 0) > 1)).map((p) => p.id);
  const email = new Map(twins.length ? all<{ id: string; email: string }>(`SELECT id, email FROM users WHERE id IN (${twins.map(() => '?').join(',')})`, ...twins).map((r) => [r.id, r.email]) : []);
  return c.json({
    people: list.map((p) => ({ id: p.id, name: p.name, name_ar: p.name_ar || null, title: p.title || null, title_ar: p.title_ar || null, ...(email.get(p.id) ? { email: email.get(p.id) } : {}) })),
  });
});

modulesRouter.post('/draft', async (c) => {
  const user = c.get('user');
  const body = await c.req.json().catch(() => ({}));
  try {
    // Drafted only by a model allowed the brief's class (briefClass), which the draft keeps for its activity line.
    const dataClass = briefClass(user, body.dataClass, String(body.prompt || ''));
    const d = await draftManifest(String(body.prompt || ''), dataClass);
    const id = saveDraft(String(body.prompt || ''), d.manifest, { model: d.model, samples: d.samples, notes: d.notes, preset: d.preset, dataClass }, user.id);
    return c.json({ draftId: id, manifest: d.manifest, model: d.model, notes: d.notes, samples: Object.fromEntries(Object.entries(d.samples).map(([k, v]) => [k, v.length])), tools: toolNamesFor(d.manifest) });
  } catch (e) {
    return fail(c, e, e instanceof BriefClassError ? e.status : 400);
  }
});

modulesRouter.post('/drafts/:id/install', requirePerm('modules.install'), async (c) => {
  const body = await freshBody(c);
  const user = c.get('user');
  const draft = getDraft(c.req.param('id'));
  if (!draft) return c.json({ error: 'This draft no longer exists.' }, 404);
  if (draft.installed_module) return c.json({ error: 'This draft is already installed.', module: draft.installed_module }, 409);
  try {
    let manifest: Manifest = draft.manifest;
    if (body.manifest) manifest = normalizeManifest({ ...body.manifest, id: draft.manifest.id }, { category: 'custom' });
    if (getModule(manifest.id)) return c.json({ error: `An app with the id “${manifest.id}” already exists.` }, 409);
    const samples = (draft.model?.samples || {}) as Record<string, any[]>;
    const row = upsertModule(manifest, 'builder', { installed: false, by: user.id, sort: 200, category: 'custom' });
    setSamples(row.id, samples);
    markDraftInstalled(draft.id, row.id);
    const model = draft.model?.model;
    ledger({
      actor: user.id,
      actorType: 'user',
      action: 'module.created',
      subject: row.id,
      summary: `${user.name} created the ${manifest.name.en} app from a description (drafted by ${model?.name || 'built-in rules'}).`,
      // The line keeps the brief, so it is read at the brief's class (ledger-view.ts); a draft saved before has none.
      data: { draftId: draft.id, prompt: draft.prompt, model, entities: manifest.entities.map((e) => e.id), ...(draft.model?.dataClass ? { dataClass: draft.model.dataClass } : {}) },
    });
    const r = install(row.id, user, (m) => seedInstall(m, user.id));
    return c.json({ module: summary(r.row, user), seeded: r.seeded });
  } catch (e) {
    return fail(c, e);
  }
});

/**
 * An app's definition as one reader gets it. A list closed to them (by its class or its access list) keeps its name,
 * as the app list shows it; how it is built is left out: its fields and their choices, views, documents, rules,
 * contact and access list, and the actions on it.
 */
function definitionFor(m: Manifest, user: User): Manifest {
  const closed = new Set(m.entities.filter((e) => !canSee(user, e.classification, e.acl)).map((e) => e.id));
  if (!closed.size) return m;
  return {
    ...m,
    entities: m.entities.map((e) => (closed.has(e.id) ? { id: e.id, label: e.label, plural: e.plural, icon: e.icon, titleField: '', classification: e.classification, acl: null, fields: [], views: [], events: [] } : e)),
    tools: m.tools.filter((t) => !closed.has(t.entity)),
  };
}

modulesRouter.get('/:id', (c) => {
  const user = c.get('user');
  const row = getModule(c.req.param('id'));
  if (!row) return c.json({ error: 'No such app.' }, 404);
  const m = row.manifest;
  return c.json({
    module: summary(row, user),
    manifest: definitionFor(m, user),
    entities: m.entities.map((e) => ({
      id: e.id,
      canWrite: row.installed && canWrite(user, e.classification, e.acl),
      statusCounts: row.installed && canSee(user, e.classification, e.acl) ? countByStatus(m.id, e.id, user) : {},
    })),
  });
});

modulesRouter.post('/:id/install', requirePerm('modules.install'), async (c) => {
  const user = c.get('user');
  const body = await c.req.json().catch(() => ({}));
  try {
    const r = install(c.req.param('id'), user, (m) => seedInstall(m, user.id));
    if (body.resume) {
      resumeUninstallHolds(r.row.id);
      return c.json({ module: summary(r.row, user), seeded: r.seeded, restored: r.restored, resumed: true, resume: [] });
    }
    return c.json({ module: summary(r.row, user), seeded: r.seeded, restored: r.restored, resume: uninstallOffers(r.row.id) });
  } catch (e) {
    return fail(c, e);
  }
});

modulesRouter.post('/:id/uninstall', requirePerm('modules.install'), async (c) => {
  const user = c.get('user');
  const body = await c.req.json().catch(() => ({}));
  const row = getModule(c.req.param('id'));
  if (!row) return c.json({ error: 'No such app.' }, 404);
  if (PROTECTED.has(row.manifest.category)) return c.json({ error: 'Core apps from the client pack cannot be uninstalled here.' }, 400);
  try {
    const deps = dependentsOf(row.id);
    // A removal that other things use waits until the person confirms (issue 696).
    if (hasDependents(deps) && !body.confirm) return c.json({ needsConfirm: true, dependents: deps }, 409);
    const done = body.confirm ? confirmedUninstall(row.id, user) : uninstall(row.id, user);
    return c.json({ module: summary(done, user) });
  } catch (e) {
    return fail(c, e);
  }
});

function changeFail(c: Context, e: unknown) {
  if (e instanceof ChangeError) return c.json(e.body, e.status as any);
  return fail(c, e);
}

modulesRouter.post('/:id/preview', requirePerm('modules.install'), async (c) => {
  const body = await c.req.json().catch(() => ({}));
  try {
    return c.json(previewChange(c.req.param('id'), body.manifest, body.mappings || {}));
  } catch (e) {
    return changeFail(c, e);
  }
});

modulesRouter.post('/:id/publish', requirePerm('modules.install'), async (c) => {
  const user = c.get('user');
  const body = await c.req.json().catch(() => ({}));
  try {
    return c.json(publishChange(c.req.param('id'), user, body.manifest, body.mappings || {}));
  } catch (e) {
    return changeFail(c, e);
  }
});

modulesRouter.post('/:id/rollback', requirePerm('modules.install'), async (c) => {
  const user = c.get('user');
  const body = await c.req.json().catch(() => ({}));
  try {
    return c.json(rollbackChange(c.req.param('id'), user, { restore: body.restore === true }));
  } catch (e) {
    return changeFail(c, e);
  }
});

modulesRouter.post('/:id/update-from-pack', requirePerm('modules.install'), async (c) => {
  const user = c.get('user');
  const body = await c.req.json().catch(() => ({}));
  try {
    return c.json(updateFromPack(c.req.param('id'), user, { apply: body.apply === true, mappings: body.mappings || {} }));
  } catch (e) {
    return changeFail(c, e);
  }
});

modulesRouter.get('/:id/dependents', requirePerm('modules.install'), (c) => {
  const row = getModule(c.req.param('id'));
  if (!row) return c.json({ error: 'No such app.' }, 404);
  return c.json({ dependents: dependentsOf(row.id) });
});

modulesRouter.get('/:m/:e/records', (c) => {
  const user = c.get('user');
  const row = getModule(c.req.param('m'));
  const e = row && getEntity(row.manifest, c.req.param('e'));
  if (!row || !e) return c.json({ error: 'No such list.' }, 404);
  if (!row.installed) return c.json({ error: 'This app is not installed.' }, 404);
  const q = c.req.query();
  const where: Record<string, any> = {};
  for (const [k, v] of Object.entries(q)) {
    if (!k.startsWith('f.') || v === '') continue;
    const f = getField(e, k.slice(2));
    if (!f) continue;
    where[f.id] = f.type === 'boolean' ? v === 'true' : f.type === 'number' || f.type === 'money' ? Number(v) : v;
  }
  const status = q.status ? q.status.split(',').filter(Boolean) : null;
  // One more than asked for is read, so the page can say plainly when a long list was cut short.
  const limit = Math.min(Math.max(Number(q.limit) || 2000, 1), 5000);
  const found = listRecords(user, { module: row.id, entity: e.id, q: q.q || null, status, where, limit: limit + 1, order: (q.order as any) || 'updated' });
  const records = found.slice(0, limit);
  return c.json({ records: records.map(slimRecord), total: records.length, more: found.length > limit, canWrite: canWrite(user, e.classification, e.acl), refs: refTitles(user, e, records) });
});

modulesRouter.get('/:m/:e/dashboard/:view', (c) => {
  const user = c.get('user');
  const row = getModule(c.req.param('m'));
  const e = row && getEntity(row.manifest, c.req.param('e'));
  const v = e?.views.find((x) => x.id === c.req.param('view') && x.type === 'dashboard');
  if (!row || !e || !v?.dashboard) return c.json({ error: 'No such overview.' }, 404);
  if (!row.installed) return c.json({ error: 'This app is not installed.' }, 404);
  if (!canSee(user, e.classification, e.acl)) return c.json({ error: 'Your access does not include this overview.' }, 403);
  return c.json(computeDashboard(user, v.dashboard, sourceResolver(row.manifest, e.id, (id) => (getModule(id)?.installed ? getModule(id)!.manifest : undefined))));
});

modulesRouter.post('/:m/:e/records', async (c) => {
  const user = c.get('user');
  const body = await c.req.json().catch(() => ({}));
  const data = body.data && typeof body.data === 'object' ? body.data : body;
  // An Idempotency-Key (issue 732): the same request sent again, by a retry or a second tap, answers with the record
  // the first one made. Looked up and kept with no wait between them and the create, so two at once cannot both make one.
  const key = c.req.header('idempotency-key');
  if (key !== undefined && !/^[\x21-\x7e]{1,255}$/.test(key))
    return c.json({ error: 'An Idempotency-Key is 1 to 255 letters, digits or signs, with no spaces.', error_ar: 'مفتاح منع التكرار من 1 إلى 255 حرفًا أو رقمًا أو رمزًا، بلا مسافات.' }, 400);
  const request = key ? createHash('sha256').update(JSON.stringify([c.req.param('m'), c.req.param('e'), data])).digest('hex') : '';
  const before = key ? madeWithKey(user.id, key) : undefined;
  if (before) {
    const made = getRecordFor(user, before.record_id);
    if (before.request !== request)
      return c.json(
        {
          error: made ? `This Idempotency-Key was already used for a different request, which made ${made.title}.` : 'This Idempotency-Key was already used for a different request.',
          error_ar: made ? `استُخدم مفتاح منع التكرار هذا لطلب آخر، أنشأ ${made.title}.` : 'استُخدم مفتاح منع التكرار هذا لطلب آخر.',
          ...(made ? { record: { id: made.id, title: made.title } } : {}),
        },
        422,
      );
    if (!made) return c.json({ error: 'The record this request made is no longer there.', error_ar: 'السجل الذي أنشأه هذا الطلب لم يعد موجودًا.' }, 404);
    c.header('Idempotent-Replayed', 'true');
    return c.json({ record: slimRecord(made) });
  }
  try {
    const r = createRecordAs(userActor(user), c.req.param('m'), c.req.param('e'), data);
    if (key) keepKey(user.id, key, request, r.id);
    return c.json({ record: slimRecord(r) });
  } catch (e) {
    return fail(c, e);
  }
});

/** Titles of linked records shown in a list, so tables read "LTL-2210-2025-001" rather than an id. */
function refTitles(user: User, e: EntityDef, records: RecordRow[]) {
  const ids = new Set<string>();
  for (const f of e.fields) if (f.type === 'ref') for (const r of records) if (r.data[f.id]) ids.add(String(r.data[f.id]));
  if (!ids.size) return {};
  const out: Record<string, string> = {};
  const list = [...ids];
  for (let i = 0; i < list.length; i += 400) {
    const chunk = list.slice(i, i + 400);
    for (const t of all<any>(`SELECT id, title, classification, acl_json FROM records WHERE id IN (${chunk.map(() => '?').join(',')})`, ...chunk))
      if (canSee(user, t.classification, t.acl_json ? JSON.parse(t.acl_json) : null)) out[t.id] = t.title;
  }
  return out;
}

// ---- /api/records ---------------------------------------------------------------------------------
export const recordsRouter = new Hono<AppEnv>();
recordsRouter.use('*', requireUser);

// A record file's type comes from its name, never from what the uploader's browser claimed.
const typeOfName = (name: string) => MIME[path.extname(name).toLowerCase()] || 'application/octet-stream';
// The record's file fields that hold this file. Its id written in a text field, or anywhere else, is not one.
const holdsFile = (r: RecordRow, id: string) =>
  (entityFor(r.module, r.entity)?.fields || []).some((f) => f.type === 'file' && [r.data?.[f.id]].flat().some((v) => (v && typeof v === 'object' ? v.id : v) === id));

recordsRouter.post('/files', async (c) => {
  const user = c.get('user');
  const body = await c.req.parseBody().catch(() => ({}) as any);
  const f = (body as any).file;
  if (!f || typeof f === 'string') return c.json({ error: 'Choose a file to upload.' }, 400);
  if (f.size > 15 * 1024 * 1024) return c.json({ error: 'Files are limited to 15 MB in this demo.' }, 400);
  // The name is kept as it reads: without the characters nobody sees, so its order and its type are what show.
  const name = plainName(f.name || '') || 'file';
  const saved = saveFile(name, typeOfName(name), new Uint8Array(await f.arrayBuffer()), user.id);
  return c.json({ file: saved });
});

recordsRouter.get('/files/:id', (c) => {
  const user = c.get('user');
  const file = getFile(c.req.param('id'));
  if (!file) return c.json({ error: 'File not found.' }, 404);
  const owners = all<any>('SELECT id FROM records WHERE data_json LIKE ?', `%${file.id}%`);
  const uploader = get<any>('SELECT by FROM record_files WHERE id = ?', file.id)?.by;
  const allowed = uploader === user.id || owners.some((r) => {
    const rec = getRecordFor(user, r.id);
    return !!rec && holdsFile(rec, file.id);
  });
  if (!allowed || !fs.existsSync(file.path)) return c.json({ error: 'File not found.' }, 404);
  // The type comes from the name (files kept before this may still hold a claimed one); sendFile opens only a short list inline.
  return sendFile(c.req.raw, file.path, { type: typeOfName(file.name), name: file.name, inline: true });
});

function hasTable(name: string) {
  return !!get("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?", name);
}

/** Agent jobs that touched or mention this record. The jobs table belongs to the agent area, so it is read defensively. */
/** Work linked to a record (through the activity record, a change, a note or a mention): only work the reader may open. */
function linkedJobs(r: RecordRow, user: User) {
  const found = new Map<string, { at: string; via: string }>();
  const add = (id: string | null, at: string, via: string) => {
    if (!id) return;
    const cur = found.get(id);
    if (!cur || cur.at < at) found.set(id, { at, via });
  };
  for (const x of all<any>('SELECT job_id, MAX(at) AS at FROM ledger WHERE subject = ? AND job_id IS NOT NULL GROUP BY job_id', r.id)) add(x.job_id, x.at, 'ledger');
  for (const x of all<any>('SELECT job_id, MAX(at) AS at FROM record_history WHERE record_id = ? AND job_id IS NOT NULL GROUP BY job_id', r.id)) add(x.job_id, x.at, 'change');
  for (const x of all<any>('SELECT job_id, MAX(at) AS at FROM record_notes WHERE record_id = ? AND job_id IS NOT NULL GROUP BY job_id', r.id)) add(x.job_id, x.at, 'note');
  const info = new Map<string, any>();
  if (hasTable('jobs')) {
    try {
      // Work whose title or request names the record, by its id or its title, from the jobs' text index (issue 24):
      // a scan of every job's text took longer the more work the installation had done.
      const mentions = jobsMentioning([r.id, ...(r.title && r.title.length >= 5 ? [r.title] : [])], 20);
      const ids = [...new Set([...found.keys(), ...mentions])];
      if (ids.length) for (const j of all<any>(`SELECT * FROM jobs WHERE id IN (${ids.map(() => '?').join(',')})`, ...ids)) info.set(j.id, j);
      for (const id of mentions) if (info.has(id)) add(id, info.get(id).created_at || '', 'mention');
    } catch (e) {
      console.warn('[modules] linked jobs', (e as Error).message);
    }
  }
  return [...found.entries()]
    // A record can be shared with people who may not open the work that touched it: its title is the start of
    // what was asked, and its owner is named, so work the reader may not open is left out, not shown greyed.
    .filter(([id]) => info.has(id) && canViewJob(user, info.get(id)))
    .map(([id, v]) => {
      const j = info.get(id);
      return { id, at: v.at || j?.created_at || null, via: v.via, title: j?.title || null, status: j?.status || null, user: j?.user_id ? bothNames(j.user_id) : null };
    })
    .sort((a, b) => String(b.at).localeCompare(String(a.at)))
    .slice(0, 12);
}

// Erasure (issue 577): an administrator who may see the record erases it, or one field's value, for good, saying why.
// Who may see it is asked first, then whether they are an administrator, and only then what the request says.
function eraser(c: any): { user: User; r: RecordRow; res?: undefined } | { res: Response } {
  const user = c.get('user');
  const r = getRecordFor(user, c.req.param('id'));
  if (!r) return { res: c.json({ error: 'Record not found.', error_ar: 'السجل غير موجود.' }, 404) };
  if (!can(user, 'admin')) return { res: c.json({ error: 'Only an administrator can erase a record or its values.', error_ar: 'لا يمحو السجل أو قيمه إلا مسؤول.' }, 403) };
  return { user, r };
}
const whyErased = (b: any) => (typeof b?.reason === 'string' ? b.reason.trim().slice(0, 300) : '');
const NO_REASON = { error: 'Say in a few words why it is erased, such as the request it answers.', error_ar: 'اذكر بكلمات قليلة سبب المحو، مثل الطلب الذي يستجيب له.' };
recordsRouter.delete('/:id', async (c) => {
  const a = eraser(c);
  if (a.res) return a.res;
  const reason = whyErased(await c.req.json().catch(() => ({})));
  if (reason.length < 3) return c.json(NO_REASON, 400);
  return c.json({ ok: true, ...eraseRecordAs(a.user, a.r.id, reason) });
});
recordsRouter.post('/:id/erase-field', async (c) => {
  const a = eraser(c);
  if (a.res) return a.res;
  const b = await c.req.json().catch(() => ({}));
  const field = entityFor(a.r.module, a.r.entity)?.fields.find((f) => f.id === b?.field);
  if (!field) return c.json({ error: 'This list has no such field.', error_ar: 'لا يوجد هذا الحقل في هذه القائمة.' }, 400);
  const reason = whyErased(b);
  if (reason.length < 3) return c.json(NO_REASON, 400);
  const done = eraseFieldAs(a.user, a.r.id, field, reason);
  return c.json({ ok: true, cleared: done?.cleared ?? 0, record: done ? slimRecord(done.record) : null });
});

recordsRouter.get('/:id', (c) => {
  const user = c.get('user');
  const r = getRecordFor(user, c.req.param('id'));
  if (!r) return c.json({ error: 'This record does not exist, or your access does not include it.' }, 404);
  const row = getModule(r.module);
  const m = row?.manifest;
  const e = m && getEntity(m, r.entity);
  if (!row || !m || !e) return c.json({ error: 'This record belongs to an app that is no longer known.' }, 404);

  const refs: Record<string, any> = {};
  for (const f of e.fields) {
    if (f.type !== 'ref' || !r.data[f.id]) continue;
    const t = getRecordFor(user, String(r.data[f.id]));
    const tm = t && getModule(t.module)?.manifest;
    refs[f.id] = t ? { id: t.id, title: t.title, entity: (tm && getEntity(tm, t.entity)?.label) || null } : null;
  }
  // Records anywhere that link here: the same app first, then other installed apps.
  const related: any[] = [];
  const others = [row, ...listModules().filter((x) => x.id !== row.id && x.installed)];
  for (const om of others)
    for (const other of om.manifest.entities) {
      if (!canSee(user, other.classification, other.acl)) continue;
      for (const f of other.fields) {
        if (f.type !== 'ref' || f.entity !== e.id || (f.module || om.id) !== m.id) continue;
        // In number order: records made together (a contract's instalments) share a timestamp.
        const items = listRecords(user, { module: om.id, entity: other.id, where: { [f.id]: r.id }, limit: 50, order: 'title' });
        // A list can say how it reads here: bids by score with their rank, instalments by due date.
        const rel = other.related;
        if (rel?.sort) {
          const key = (x: any) => x.data?.[rel.sort!];
          const num = (v: any) => (typeof v === 'number' ? v : v != null && v !== '' && !Number.isNaN(Number(v)) ? Number(v) : null);
          items.sort((a, b) => {
            const x = key(a);
            const y = key(b);
            if (x == null || x === '') return 1;
            if (y == null || y === '') return -1;
            const c = num(x) != null && num(y) != null ? num(x)! - num(y)! : String(x).localeCompare(String(y));
            return rel.order === 'desc' ? -c : c;
          });
        }
        const showF = rel?.show ? getField(other, rel.show) : undefined;
        let rank = 0;
        const sf = other.statusField ? getField(other, other.statusField) : undefined;
        const state = (v: any) => {
          const o = sf?.options?.find((x) => x.id === v);
          return o ? { en: o.en, ar: o.ar || o.en, tone: toneOf(o.id, o.tone) } : null;
        };
        related.push({
          module: om.id,
          entity: other.id,
          field: f.id,
          label: other.plural,
          app: om.id !== m.id ? om.manifest.name : null,
          statusField: other.statusField || null,
          ...(showF ? { showLabel: showF.label } : {}),
          items: items.map((x) => {
            const v = showF ? x.data?.[showF.id] : undefined;
            const has = v != null && v !== '';
            return {
              id: x.id,
              title: x.title,
              status: x.status,
              state: state(x.status),
              updated_at: x.updated_at,
              ...(showF && has ? { shown: { en: formatValue(showF, v, 'en', namer('en')), ar: formatValue(showF, v, 'ar', namer('ar')) } } : {}),
              ...(rel?.rank && x.data?.[rel.sort!] != null && x.data?.[rel.sort!] !== '' ? { rank: ++rank } : {}),
            };
          }),
        });
      }
    }
  // A merged duplicate stays for the trail but is read-only: changes go to the record it was merged into.
  const writable = row.installed && canWrite(user, r.classification, r.acl) && !r.data._merged_into;
  return c.json({
    record: slimRecord(r),
    createdBy: bothNames(r.created_by),
    updatedBy: bothNames(r.updated_by),
    module: { id: m.id, name: m.name, icon: m.icon, installed: row.installed },
    entity: e,
    canWrite: writable,
    // An administrator may erase the record, or one field's value, for good (issue 577).
    canErase: can(user, 'admin'),
    actions: m.tools
      .filter((t) => t.entity === e.id)
      .map((t) => {
        const s = actionShape(m, t);
        return { id: t.id, toolName: customToolName(m, t), title: t.title, risk: t.risk, param: s.param, draftField: s.draftField || null, hasText: !!(s.draftField && r.data[s.draftField]), to: s.recipient(r) };
      }),
    history: recordHistory(r.id).map((h: any) => ({ version: h.version, at: h.at, by: h.by, byType: h.by_type, byName: bothNames(h.by), jobId: h.job_id, change: h.change, note: h.note })),
    notes: listNotes(r.id).map((n) => ({ ...n, byName: bothNames(n.by) })),
    outbox: listOutbox(r.id).map((o) => outboxView(user, o, writable)),
    refs,
    related,
    jobs: linkedJobs(r, user),
    ...recordExtras(user, r),
  });
});

recordsRouter.patch('/:id', async (c) => {
  const user = c.get('user');
  const r = getRecordFor(user, c.req.param('id'));
  if (!r) return c.json({ error: 'Record not found.' }, 404);
  const body = await c.req.json().catch(() => ({}));
  // The version the form opened (#536): a field someone else changed since then is not overwritten, and the save
  // is answered 409 with who changed it, when and its value now. A save without one (scripts) goes ahead as before.
  if (body.version !== undefined && !(Number.isInteger(body.version) && body.version > 0))
    return c.json({ error: 'The version is the whole number the record had when it was opened.', error_ar: 'الإصدار هو الرقم الصحيح الذي كان للسجل عند فتحه.' }, 400);
  try {
    const { record, diff } = updateRecordAs(userActor(user), r.id, body.patch || body.data || {}, { version: body.version });
    return c.json({ record: slimRecord(record), changed: Object.keys(diff) });
  } catch (e) {
    if (e instanceof VersionConflict) return c.json(conflictAnswer(e, entityFor(r.module, r.entity)), 409);
    return fail(c, e);
  }
});

// Possible duplicates (same Emirates ID, same trade licence) and merging one into the record kept.
recordsRouter.get('/:id/duplicates', (c) => {
  const user = c.get('user');
  const r = getRecordFor(user, c.req.param('id'));
  if (!r) return c.json({ error: 'Record not found.' }, 404);
  const e = entityFor(r.module, r.entity);
  return c.json({ canMerge: !!e?.merge && isOneOf(user, e.merge.by), candidates: duplicatesOf(user, r) });
});

recordsRouter.post('/:id/merge', async (c) => {
  const user = c.get('user');
  const body = await c.req.json().catch(() => ({}));
  try {
    const out = mergeRecords(userActor(user), c.req.param('id'), String(body.into || ''), String(body.basis || ''));
    return c.json({ survivor: slimRecord(out.survivor), moved: out.moved, count: out.count });
  } catch (e) {
    if (e instanceof MergeError) return c.json({ error: e.message, ar: e.ar }, e.status);
    return fail(c, e);
  }
});

recordsRouter.post('/:id/notes', async (c) => {
  const user = c.get('user');
  // A record closed to the caller answers as a missing one does; one they may only read is refused (issue 534).
  const r = getRecordFor(user, c.req.param('id'));
  if (!r) return c.json({ error: 'Record not found.' }, 404);
  if (!canWrite(user, r.classification, r.acl)) return c.json({ error: 'Your role can read this record but not add notes to it.' }, 403);
  const body = await c.req.json().catch(() => ({}));
  try {
    const note = addNoteAs(userActor(user), r.id, String(body.body || ''));
    return c.json({ note: { ...note, byName: bothNames(note.by) } });
  } catch (e) {
    return fail(c, e);
  }
});

// ---- outbox drafts: edit, approve into the queue, discard ---------------------------------------
/** Sullam's proactive drafts follow the briefing's rules (desk members, emergency stop); others need write access. */
function mayEditOutbox(user: User, o: OutboxRow, writable: boolean) {
  if (o.status !== 'draft') return false;
  const f = o.data?.findingId ? getFinding(o.data.findingId) : undefined;
  return f ? mayEditDraft(user, f) : writable;
}
function outboxView(user: User, o: OutboxRow, writable: boolean) {
  const ed = o.data?.edited;
  return { ...o, byName: bothNames(o.by), canEdit: mayEditOutbox(user, o, writable), editable: outboxEditable(o), edited: ed ? { ...ed, byName: bothNames(ed.by) } : null };
}
function outboxFail(c: Context, e: unknown) {
  if (e instanceof DraftError || e instanceof ProactiveError) return c.json({ error: e.message }, e.status as any);
  return fail(c, e);
}
/** The record and the draft on it, or an error response. */
function draftOn(c: Context<AppEnv>) {
  const user = c.get('user');
  const r = getRecordFor(user, c.req.param('id') as string);
  const o = r ? getOutboxItem(c.req.param('oid') as string) : undefined;
  if (!r || !o || o.record_id !== r.id) return { error: c.json({ error: 'Message not found.' }, 404) };
  const proactive = o.data?.findingId && getFinding(o.data.findingId) ? (o.data.findingId as string) : null;
  if (!proactive && !(getModule(r.module)?.installed && canWrite(user, r.classification, r.acl))) return { error: c.json({ error: `${user.name} cannot change messages on ${r.title}.` }, 403) };
  return { user, r, o, proactive };
}

recordsRouter.patch('/:id/outbox/:oid', async (c) => {
  const x = draftOn(c);
  if ('error' in x) return x.error;
  const b = await c.req.json().catch(() => ({}));
  try {
    if (x.proactive) editFindingDraft(x.user, x.proactive, b.edits);
    else editOutboxDraft(x.user, x.o, b.edits);
    return c.json({ outbox: outboxView(x.user, getOutboxItem(x.o.id)!, true) });
  } catch (e) {
    return outboxFail(c, e);
  }
});

recordsRouter.post('/:id/outbox/:oid/queue', async (c) => {
  const x = draftOn(c);
  if ('error' in x) return x.error;
  const b = await c.req.json().catch(() => ({}));
  try {
    if (x.proactive) await approveFinding(x.user, x.proactive, { edits: b.edits });
    else queueOutboxDraft(x.user, x.o, b.edits);
    return c.json({ outbox: outboxView(x.user, getOutboxItem(x.o.id)!, true) });
  } catch (e) {
    return outboxFail(c, e);
  }
});

recordsRouter.post('/:id/outbox/:oid/discard', async (c) => {
  const x = draftOn(c);
  if ('error' in x) return x.error;
  try {
    if (x.proactive) discardFindingDraft(x.user, x.proactive);
    else discardOutboxDraft(x.user, x.o);
    return c.json({ outbox: outboxView(x.user, getOutboxItem(x.o.id)!, true) });
  } catch (e) {
    return outboxFail(c, e);
  }
});

recordsRouter.post('/:id/actions/:tool', async (c) => {
  const user = c.get('user');
  const r = getRecordFor(user, c.req.param('id'));
  if (!r) return c.json({ error: 'Record not found.' }, 404);
  const row = getModule(r.module);
  const t = row?.manifest.tools.find((x) => x.id === c.req.param('tool') && x.entity === r.entity);
  if (!row || !t) return c.json({ error: 'This action does not exist for this record.' }, 404);
  if (!row.installed || !canWrite(user, r.classification, r.acl)) return c.json({ error: `${user.name} cannot do this on ${r.title}.` }, 403);
  const body = await c.req.json().catch(() => ({}));
  try {
    const out = runCustomAction(row.manifest, t, r, { body: body.text, to: body.to }, { user, byType: 'user' });
    return c.json({ outbox: out.item, to: out.to });
  } catch (e) {
    return fail(c, e);
  }
});

export { pick };
