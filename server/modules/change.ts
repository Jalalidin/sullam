// Changing an installed app (issue 696): preview the difference, move records only when each
// removed status says where they go, keep the earlier manifest, and pause what the change breaks.
import { createHash } from 'node:crypto';
import { getUserById } from '../auth.ts';
import { classRank, config } from '../config.ts';
import { listConnectors } from '../connectors/store.ts';
import { all, P, tx } from '../db.ts';
import { listDesks } from '../desks/store.ts';
import { pluralForm } from '../fill.ts';
import { listImports } from '../imports/store.ts';
import { record as ledger } from '../ledger.ts';
import { notify } from '../notify.ts';
import type { User } from '../policy.ts';
import { countByStatus, listRecords, updateRecord } from '../records.ts';
import { listReviews } from '../reviews/store.ts';
import { getRoutine, listRoutineRows, saveRoutine } from '../routines/store.ts';
import type { RoutineDef } from '../routines/types.ts';
import { loadPack } from '../seed/pack.ts';
import { publish } from '../events.ts';
import { detectStatusField, getEntity, getField, normalizeManifest, slug, type Bi, type FieldDef, type Manifest } from './manifest.ts';
import { addNoteAs, getModule, listModules, stageManifest, toolNamesFor, uninstall, updateRecordAs, type Actor } from './registry.ts';
import { deleteHold, holdsFor, insertHold, insertModuleVersion, moduleVersions, saveModuleRow } from './store.ts';
import { registerModuleTools } from './tools.ts';

export class ChangeError extends Error {
  status: number;
  body: Record<string, unknown>;
  constructor(status: number, body: Record<string, unknown>) {
    super(typeof body.error === 'string' ? body.error : 'This change cannot be published.');
    this.status = status;
    this.body = body;
  }
}

export interface ChangeLine {
  en: string;
  ar: string;
  kind: string;
  widening?: boolean;
}

export interface StatusMove {
  entity: string;
  field: string;
  id: string;
  label: Bi;
  count: number;
  mapped: boolean;
  target?: string;
  /** Options the records can move to, so the page can offer them (issue 696). */
  choices?: { id: string; en: string; ar?: string }[];
  allowNote?: boolean;
}

export interface NamedDep {
  id: string;
  name: Bi;
  owner?: string;
}

export interface ChangePlan {
  canPublish: boolean;
  same: boolean;
  lines: ChangeLine[];
  workflows: NamedDep[];
  statuses: StatusMove[];
  next: Manifest;
}

const INDIC = '٠١٢٣٤٥٦٧٨٩';
const indic = (s: string) => s.replace(/\d/g, (d) => INDIC[Number(d)] || d);

/** "37 records" / "٣٧ سجلًّا", with Arabic's four counted forms (issue 696, issue 556). */
function arRecords(n: number) {
  return indic(pluralForm(n, ['# سجل', '# سجلان', '# سجلات', '# سجلًّا']));
}
function enRecords(n: number) {
  return `${n} ${n === 1 ? 'record' : 'records'}`;
}

function stable(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(stable);
  if (v && typeof v === 'object') {
    const o: Record<string, unknown> = {};
    for (const k of Object.keys(v as object).sort()) o[k] = stable((v as Record<string, unknown>)[k]);
    return o;
  }
  return v;
}

/** Same hash for a manifest however its keys were ordered when it was last saved. */
export function manifestHash(m: unknown) {
  return createHash('sha256').update(JSON.stringify(stable(m))).digest('hex');
}

function lacksArabic(b: Bi | undefined) {
  return !b?.ar || !b.ar.trim();
}

/** A new label, or one whose English changed, with no Arabic. An old label that already had none is left. */
function arabicMissing(old: Bi | undefined, next: Bi | undefined, lines: ChangeLine[]) {
  if (!next || !lacksArabic(next)) return;
  if (old && old.en === next.en) return;
  lines.push({ en: `Arabic is missing: ${next.en}`, ar: `ينقص النص العربي: ${next.en}`, kind: 'arabic' });
}

function aclWidened(oldAcl: string[] | null, nextAcl: string[] | null) {
  if (!oldAcl || !oldAcl.length) return false;
  if (!nextAcl || !nextAcl.length || nextAcl.includes('all')) return true;
  const had = new Set(oldAcl);
  return nextAcl.some((p) => !had.has(p));
}

/**
 * The posted manifest, forced to this app's id and category. A list the reader was not shown
 * (no fields) is kept as stored, so posting the page's copy back cannot wipe it.
 */
function prepare(stored: Manifest, raw: any): Manifest {
  const posted = Array.isArray(raw?.entities) ? raw.entities : [];
  const send: any[] = [];
  const keep = new Set<string>();
  for (const e of posted) {
    const id = slug(e?.id);
    const fields = Array.isArray(e?.fields) ? e.fields : [];
    if (!id || !fields.length) {
      if (id) keep.add(id);
      continue;
    }
    send.push(e);
  }
  const next = normalizeManifest({ ...raw, id: stored.id, entities: send.length ? send : stored.entities }, { category: stored.category });
  const have = new Set(next.entities.map((e) => e.id));
  for (const e of stored.entities) {
    const mentioned = posted.some((x: any) => slug(x?.id) === e.id);
    if (have.has(e.id) || (mentioned && !keep.has(e.id))) continue;
    next.entities.push(e);
    have.add(e.id);
  }
  const kept = new Set(next.entities.filter((e) => stored.entities.includes(e)).map((e) => e.id));
  for (const t of stored.tools) if (kept.has(t.entity) && !next.tools.some((x) => x.id === t.id)) next.tools.push(t);
  return next;
}

function collectFields(node: unknown, out: Set<string>) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const x of node) collectFields(x, out);
    return;
  }
  for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
    if (k === 'field' && typeof v === 'string' && v) out.add(v);
    else collectFields(v, out);
  }
}

/** Entities of this app the workflow reads. Empty means it touches the app without naming a list. */
function touchedEntities(d: RoutineDef, moduleId: string): Set<string> | null {
  const ents = new Set<string>();
  let touch = false;
  if (d.trigger?.module === moduleId) {
    touch = true;
    if (d.trigger.entity) ents.add(d.trigger.entity);
  }
  for (const s of d.steps || []) {
    if (s.module === moduleId) {
      touch = true;
      if (s.entity) ents.add(s.entity);
    }
  }
  return touch ? ents : null;
}

function removedFields(old: Manifest, next: Manifest) {
  const map = new Map<string, Set<string>>();
  for (const e of old.entities) {
    const n = getEntity(next, e.id);
    const gone = new Set(e.fields.map((f) => f.id).filter((id) => !n || !getField(n, id)));
    if (gone.size) map.set(e.id, gone);
  }
  return map;
}

function usesRemoved(d: RoutineDef, moduleId: string, removed: Map<string, Set<string>>) {
  const ents = touchedEntities(d, moduleId);
  if (!ents) return false;
  const used = new Set<string>();
  collectFields(d, used);
  const pool = new Set<string>();
  const ids = ents.size ? [...ents] : [...removed.keys()];
  for (const id of ids) for (const f of removed.get(id) || []) pool.add(f);
  for (const f of used) if (pool.has(f)) return true;
  return false;
}

function usesMissing(d: RoutineDef, moduleId: string, m: Manifest) {
  const ents = touchedEntities(d, moduleId);
  if (!ents) return false;
  const used = new Set<string>();
  collectFields(d, used);
  const ids = ents.size ? [...ents] : m.entities.map((e) => e.id);
  for (const f of used) {
    const present = ids.some((id) => {
      const e = getEntity(m, id);
      return !!e && !!getField(e, f);
    });
    if (!present) return true;
  }
  return false;
}

function brokenWorkflows(moduleId: string, removed: Map<string, Set<string>>, liveOnly: boolean) {
  const out: RoutineDef[] = [];
  for (const d of listRoutineRows()) {
    if (liveOnly && d.status !== 'live') continue;
    if (d.status === 'draft') continue;
    if (usesRemoved(d, moduleId, removed)) out.push(d);
  }
  return out;
}

function targetOk(target: string | undefined, field: FieldDef | undefined) {
  if (!target) return false;
  if (target === 'note') return !field || !field.required;
  return !!field?.options?.some((o) => o.id === target);
}

function diffLines(old: Manifest, next: Manifest, mappings: Record<string, string>) {
  const lines: ChangeLine[] = [];
  const statuses: StatusMove[] = [];
  arabicMissing(old.name, next.name, lines);
  const oldEntities = new Map(old.entities.map((e) => [e.id, e]));
  const nextEntities = new Map(next.entities.map((e) => [e.id, e]));
  for (const e of next.entities) {
    const prev = oldEntities.get(e.id);
    if (!prev) {
      lines.push({ en: `List added: ${e.plural.en}`, ar: `قائمة مضافة: ${e.plural.ar || e.plural.en}`, kind: 'entity' });
      arabicMissing(undefined, e.label, lines);
      arabicMissing(undefined, e.plural, lines);
    } else {
      arabicMissing(prev.label, e.label, lines);
      arabicMissing(prev.plural, e.plural, lines);
      if (classRank(e.classification) < classRank(prev.classification) || aclWidened(prev.acl, e.acl)) {
        lines.push({
          en: `Who can see ${e.plural.en} was widened.`,
          ar: `اتسع من يرى «${e.plural.ar || e.plural.en}».`,
          kind: 'access',
          widening: true,
        });
      }
    }
    const oldFields = new Map((prev?.fields || []).map((f) => [f.id, f]));
    for (const f of e.fields) {
      const was = oldFields.get(f.id);
      if (!was) lines.push({ en: `Field added: ${f.label.en}`, ar: `حقل مضاف: ${f.label.ar || f.label.en}`, kind: 'field' });
      else if (was.type !== f.type) lines.push({ en: `Field changed: ${f.label.en} was ${was.type} and is now ${f.type}.`, ar: `تغيّر الحقل «${f.label.ar || f.label.en}»: كان ${was.type} وصار ${f.type}.`, kind: 'field' });
      arabicMissing(was?.label, f.label, lines);
      const oldOpts = new Map((was?.options || []).map((o) => [o.id, o]));
      for (const o of f.options || []) arabicMissing(oldOpts.get(o.id) ? { en: oldOpts.get(o.id)!.en, ar: oldOpts.get(o.id)!.ar } : undefined, { en: o.en, ar: o.ar }, lines);
    }
    for (const f of prev?.fields || []) {
      if (!getField(e, f.id)) lines.push({ en: `Field removed: ${f.label.en}`, ar: `حقل محذوف: ${f.label.ar || f.label.en}`, kind: 'field' });
    }
  }
  for (const e of old.entities) if (!nextEntities.has(e.id)) lines.push({ en: `List removed: ${e.plural.en}`, ar: `قائمة محذوفة: ${e.plural.ar || e.plural.en}`, kind: 'entity' });

  for (const e of old.entities) {
    const sf = detectStatusField(e);
    const field = sf ? getField(e, sf) : undefined;
    if (!sf || !field?.options?.length) continue;
    const ne = getEntity(next, e.id);
    const nf = ne && sf ? getField(ne, sf) : undefined;
    const keep = new Set((nf?.options || []).map((o) => o.id));
    const counts = countByStatus(old.id, e.id);
    for (const o of field.options) {
      if (keep.has(o.id)) continue;
      const count = Number(counts[o.id] || 0);
      const target = mappings[`${e.id}.${o.id}`];
      const mapped = count === 0 || targetOk(target, nf);
      const choices = (nf?.options || []).map((c) => ({ id: c.id, en: c.en, ar: c.ar || c.en }));
      statuses.push({
        entity: e.id,
        field: sf,
        id: o.id,
        label: { en: o.en, ar: o.ar || o.en },
        count,
        mapped,
        choices,
        allowNote: !nf || !nf.required,
        ...(target ? { target } : {}),
      });
      lines.push({
        en: `Status removed: ${o.en}, ${enRecords(count)}`,
        ar: `حالة محذوفة: ${o.ar || o.en}، ${arRecords(count)}`,
        kind: 'status',
      });
    }
  }

  const oldTools = new Set(old.tools.map((t) => t.id));
  const nextTools = new Set(next.tools.map((t) => t.id));
  for (const t of next.tools) {
    if (!oldTools.has(t.id)) lines.push({ en: `Tool added: ${t.title.en}`, ar: `أداة مضافة: ${t.title.ar || t.title.en}`, kind: 'tool' });
    arabicMissing(old.tools.find((x) => x.id === t.id)?.title, t.title, lines);
  }
  for (const t of old.tools) if (!nextTools.has(t.id)) lines.push({ en: `Tool removed: ${t.title.en}`, ar: `أداة محذوفة: ${t.title.ar || t.title.en}`, kind: 'tool' });

  const removed = removedFields(old, next);
  const workflows = brokenWorkflows(old.id, removed, false).map((d) => ({ id: d.id, name: d.name, owner: d.owner }));
  const blocked = statuses.some((s) => s.count > 0 && !s.mapped) || lines.some((l) => l.kind === 'arabic');
  return { lines, statuses, workflows, removed, canPublish: !blocked };
}

export function planChange(moduleId: string, raw: any, mappings: Record<string, string> = {}): ChangePlan {
  const row = getModule(moduleId);
  if (!row) throw new ChangeError(404, { error: 'No such app.' });
  const next = prepare(row.manifest, raw);
  const diff = diffLines(row.manifest, next, mappings);
  const same = manifestHash(row.manifest) === manifestHash(next);
  return { canPublish: same || diff.canPublish, same, lines: same ? [] : diff.lines, workflows: same ? [] : diff.workflows, statuses: same ? [] : diff.statuses, next };
}

function bodyOf(plan: ChangePlan) {
  return { canPublish: plan.canPublish, same: plan.same, lines: plan.lines, workflows: plan.workflows, statuses: plan.statuses.map(({ target: _t, ...s }) => s) };
}

export function previewChange(moduleId: string, raw: any, mappings: Record<string, string> = {}) {
  return bodyOf(planChange(moduleId, raw, mappings));
}

const actorFor = (user: User): Actor => ({ kind: 'system', user, systemId: 'app-update', systemName: 'App update' });

function pauseNotice(d: RoutineDef, moduleId: string, why: 'field' | 'uninstall', appName: Bi) {
  const en = why === 'field' ? `${d.name.en} was paused because a field it uses was removed.` : `${d.name.en} was paused because ${appName.en} was removed.`;
  const ar = why === 'field' ? `أُوقف سير العمل «${d.name.ar || d.name.en}» لأن حقلاً يستخدمه حُذف.` : `أُوقف سير العمل «${d.name.ar || d.name.en}» لأن «${appName.ar || appName.en}» أُزيل.`;
  const arabic = (getUserById(d.owner)?.locale || '').toLowerCase().startsWith('ar');
  notify(d.owner, {
    kind: 'module.paused',
    title: arabic ? ar : en,
    body: arabic ? en : ar,
    href: `#/routines/${d.id}`,
    attention: true,
    data: { en, ar, routineId: d.id, moduleId },
  });
}

function pauseBroken(moduleId: string, removed: Map<string, Set<string>>, appName: Bi) {
  for (const d of listRoutineRows()) {
    if (d.status !== 'live' || !usesRemoved(d, moduleId, removed)) continue;
    saveRoutine(d.id, { status: 'paused' }, false);
    insertHold(moduleId, d.id, 'field');
    pauseNotice(d, moduleId, 'field', appName);
  }
}

function moveRecords(moduleId: string, statuses: StatusMove[], user: User) {
  const actor = actorFor(user);
  let moved = 0;
  for (const s of statuses) {
    if (!s.count || !s.target || !s.mapped) continue;
    const recs = listRecords(null, { module: moduleId, entity: s.entity, status: [s.id], limit: Math.max(s.count, 1) });
    const nextEnt = getEntity(getModule(moduleId)!.manifest, s.entity);
    const field = nextEnt ? getField(nextEnt, s.field) : undefined;
    for (const rec of recs) {
      if (s.target === 'note') {
        addNoteAs(actor, rec.id, `Status was ${s.label.en}.`, `كانت الحالة ${s.label.ar || s.label.en}.`);
        if (field) updateRecordAs(actor, rec.id, { [s.field]: null });
        else updateRecord(rec.id, { [s.field]: null }, { by: 'system:app-update', byType: 'system' });
      } else updateRecordAs(actor, rec.id, { [s.field]: s.target });
      moved++;
    }
  }
  return moved;
}

export function publishChange(moduleId: string, user: User, raw: any, mappings: Record<string, string> = {}) {
  const row = getModule(moduleId);
  if (!row) throw new ChangeError(404, { error: 'No such app.' });
  if (!row.installed) throw new ChangeError(409, { error: 'This app is not installed.' });
  const plan = planChange(moduleId, raw, mappings);
  if (!plan.canPublish) {
    throw new ChangeError(409, {
      error: 'Each removed status needs a place for its records before this change can be published.',
      error_ar: 'كل حالة محذوفة تحتاج إلى مكان لسجلاتها قبل نشر هذا التغيير.',
      ...bodyOf(plan),
    });
  }
  if (plan.same) return { ok: true, same: true, version: row.manifest.version, moved: 0 };
  const old = row.manifest;
  const fromHash = manifestHash(old);
  const toHash = manifestHash(plan.next);
  stageManifest(plan.next);
  let committed = false;
  try {
    const moved = tx(() => {
      const removed = removedFields(old, plan.next);
      pauseBroken(moduleId, removed, plan.next.name);
      const n = moveRecords(moduleId, plan.statuses, user);
      insertModuleVersion(moduleId, old.version, old, fromHash, user.id);
      insertModuleVersion(moduleId, plan.next.version, plan.next, toHash, user.id);
      saveModuleRow(plan.next, row.source, row.installed, row.installed_by, row.sort);
      ledger({
        actor: user.id,
        actorType: 'user',
        action: 'module.updated',
        subject: moduleId,
        summary: `${user.name} updated ${plan.next.name.en} from ${old.version} to ${plan.next.version}.`,
        data: { fromVersion: old.version, toVersion: plan.next.version, fromHash, toHash, moved: n },
      });
      return n;
    });
    committed = true;
    if (row.installed) registerModuleTools(plan.next);
    publish('global', 'modules.changed', { id: moduleId, installed: true });
    return { ok: true, version: plan.next.version, moved, tools: toolNamesFor(plan.next) };
  } catch (e) {
    if (!committed) stageManifest(old);
    throw e;
  }
}

function restoreMoved(moduleId: string, user: User) {
  const actor = actorFor(user);
  const rows = all<{ record_id: string; change_json: string }>(
    `SELECT h.record_id AS record_id, h.change_json AS change_json FROM record_history h
     JOIN records r ON r.id = h.record_id
     WHERE r.module = ? AND h.by = 'system:app-update'
       AND h.version = (SELECT MAX(version) FROM record_history WHERE record_id = h.record_id)`,
    moduleId,
  );
  for (const row of rows) {
    const change = P<Record<string, any>>(row.change_json, {});
    const patch: Record<string, any> = {};
    for (const [k, v] of Object.entries(change)) {
      if (k === 'created' || k === 'deleted') continue;
      if (v && typeof v === 'object' && 'from' in v) patch[k] = v.from;
    }
    if (Object.keys(patch).length) updateRecordAs(actor, row.record_id, patch);
  }
}

function resumeFieldHolds(moduleId: string, manifest: Manifest) {
  for (const h of holdsFor(moduleId, 'field')) {
    const r = getRoutine(h.routine_id);
    if (!r) {
      deleteHold(h.id);
      continue;
    }
    if (usesMissing(r, moduleId, manifest)) continue;
    if (r.status === 'paused') saveRoutine(r.id, { status: 'live' }, false);
    deleteHold(h.id);
  }
}

export function rollbackChange(moduleId: string, user: User, opts: { restore?: boolean } = {}) {
  const row = getModule(moduleId);
  if (!row) throw new ChangeError(404, { error: 'No such app.' });
  const versions = moduleVersions(moduleId);
  const cur = manifestHash(row.manifest);
  let idx = -1;
  for (let i = versions.length - 1; i >= 0; i--) if (versions[i].hash === cur) idx = i;
  if (idx < 1) throw new ChangeError(409, { error: 'There is no earlier version to put back.', error_ar: 'لا توجد نسخة سابقة لإعادتها.' });
  const prev = versions[idx - 1];
  const next = normalizeManifest(JSON.parse(prev.manifest_json), { category: row.manifest.category });
  const old = row.manifest;
  const fromVersion = old.version;
  stageManifest(next);
  let committed = false;
  try {
    tx(() => {
      if (opts.restore) restoreMoved(moduleId, user);
      saveModuleRow(next, row.source, row.installed, row.installed_by, row.sort);
      resumeFieldHolds(moduleId, next);
      ledger({
        actor: user.id,
        actorType: 'user',
        action: 'module.rolled_back',
        subject: moduleId,
        summary: `${user.name} put ${next.name.en} back to ${next.version}.`,
        data: { fromVersion, toVersion: next.version, fromHash: cur, toHash: prev.hash },
      });
    });
    committed = true;
    if (row.installed) registerModuleTools(next);
    publish('global', 'modules.changed', { id: moduleId, installed: row.installed });
    return { ok: true, version: next.version, tools: toolNamesFor(next) };
  } catch (e) {
    if (!committed) stageManifest(old);
    throw e;
  }
}

export function updateFromPack(moduleId: string, user: User, body: { apply?: boolean; mappings?: Record<string, string> } = {}) {
  const row = getModule(moduleId);
  if (!row) throw new ChangeError(404, { error: 'No such app.' });
  const pack = loadPack(config.packDir);
  const raw = (pack.modules || []).find((m: any) => slug(m?.id) === moduleId);
  if (!raw) throw new ChangeError(404, { error: 'This app is not in the folder.' });
  const posted = { ...raw, id: row.manifest.id };
  const mappings = body.mappings || {};
  if (!body.apply) return previewChange(moduleId, posted, mappings);
  return publishChange(moduleId, user, posted, mappings);
}

export interface Dependents {
  workflows: NamedDep[];
  imports: NamedDep[];
  links: { app: string; entity: string; field: string; name: Bi }[];
  reviews: NamedDep[];
  connectors: NamedDep[];
  desks: NamedDep[];
}

export function dependentsOf(moduleId: string): Dependents {
  const workflows: NamedDep[] = [];
  for (const d of listRoutineRows()) if (touchedEntities(d, moduleId)) workflows.push({ id: d.id, name: d.name, owner: d.owner });
  const imports = listImports()
    .filter((i) => i.module === moduleId)
    .map((i) => ({ id: i.id, name: i.name }));
  const links: Dependents['links'] = [];
  for (const row of listModules()) {
    if (row.id === moduleId) continue;
    for (const e of row.manifest.entities) for (const f of e.fields) if (f.type === 'ref' && f.module === moduleId) links.push({ app: row.id, entity: e.id, field: f.id, name: f.label });
  }
  const reviews = listReviews()
    .filter((r) => r.parent?.module === moduleId || r.children?.module === moduleId || r.creates?.module === moduleId)
    .map((r) => ({ id: r.id, name: r.name }));
  const connectors = listConnectors()
    .filter((c) => c.operations.some((o) => o.input?.module === moduleId) || c.inbound.some((i) => i.target?.module === moduleId))
    .map((c) => ({ id: c.id, name: c.name }));
  const desks = listDesks()
    .filter((d) => d.module === moduleId)
    .map((d) => ({ id: d.id, name: d.name }));
  return { workflows, imports, links, reviews, connectors, desks };
}

export const hasDependents = (d: Dependents) => (['workflows', 'imports', 'links', 'reviews', 'connectors', 'desks'] as const).some((k) => d[k].length > 0);

export function pauseForUninstall(moduleId: string, user: User) {
  const row = getModule(moduleId);
  if (!row) return;
  for (const d of listRoutineRows()) {
    if (d.status !== 'live' || !touchedEntities(d, moduleId)) continue;
    saveRoutine(d.id, { status: 'paused' }, false);
    insertHold(moduleId, d.id, 'uninstall');
    pauseNotice(d, moduleId, 'uninstall', row.manifest.name);
  }
  void user;
}

export function uninstallOffers(moduleId: string): NamedDep[] {
  const out: NamedDep[] = [];
  for (const h of holdsFor(moduleId, 'uninstall')) {
    const r = getRoutine(h.routine_id);
    if (r) out.push({ id: r.id, name: r.name, owner: r.owner });
  }
  return out;
}

export function resumeUninstallHolds(moduleId: string) {
  for (const h of holdsFor(moduleId, 'uninstall')) {
    const r = getRoutine(h.routine_id);
    if (r) saveRoutine(r.id, { status: 'live' }, false);
    deleteHold(h.id);
  }
}

/** Pauses what uses the app, then uninstalls it, as one step. */
export function confirmedUninstall(moduleId: string, user: User) {
  tx(() => {
    pauseForUninstall(moduleId, user);
    uninstall(moduleId, user);
  });
  return getModule(moduleId)!;
}
