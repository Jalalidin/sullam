// The module registry: which apps exist, which are installed, and the one place record writes go
// through when a person, the agent or a routine changes module data (validation + ledger).
import { all, get, getSetting } from '../db.ts';
import { nameProblem } from '../invisible.ts';
import { record as ledger } from '../ledger.ts';
import { publish } from '../events.ts';
import { canSee, principals, type User } from '../policy.ts';
import { createRecord, updateRecord, getRecord, getRecordFor, setEntityMeta, countRecords, VersionConflict, eraseRecordRows, eraseFieldValue, type RecordRow } from '../records.ts';
import { normalizeManifest, getEntity, getField, formatValue, optionOf, pick, isAutomatic, type Bi, type Manifest, type EntityDef, type FieldDef } from './manifest.ts';
import { enableDerivedFields } from './derive.ts';
import { matches } from './dashboard-def.ts';
import { dbModules, dbModule, saveModuleRow, setInstalled, insertNote, eraseRecordExtras, scrubRecordText, deleteFile, type ModuleRow } from './store.ts';
import { registerModuleTools, unregisterModuleTools } from './tools.ts';
import { TIME_ZONE } from '../resident/when.ts';

const known = new Map<string, ModuleRow>();
enableDerivedFields(() => [...known.values()].map((r) => r.manifest));

/** Loads every module row from the database and activates the installed ones. Idempotent. */
export function loadModules() {
  known.clear();
  for (const row of dbModules()) {
    try {
      row.manifest = normalizeManifest(row.manifest, { category: row.manifest?.category });
    } catch (e) {
      console.warn('[modules] skipped', row.id, (e as Error).message);
      continue;
    }
    known.set(row.id, row);
    describeEntities(row.manifest);
    if (row.installed) registerModuleTools(row.manifest);
    else unregisterModuleTools(row.id);
  }
}

export function clearModules() {
  for (const id of known.keys()) unregisterModuleTools(id);
  known.clear();
}

/**
 * Puts a manifest in memory so the next record write is checked against it.
 * Does not save it and does not register tools: a change that fails puts the previous one back (issue 696).
 */
export function stageManifest(m: Manifest) {
  const row = known.get(m.id);
  if (!row) throw new Error('This app is not in the catalogue.');
  row.manifest = m;
  row.version = m.version;
  row.category = m.category;
  describeEntities(m);
  return row;
}

// Entity metadata is set for every known module, installed or not, so archived records keep titles.
function describeEntities(m: Manifest) {
  for (const e of m.entities)
    setEntityMeta(m.id, e.id, {
      titleField: e.titleField,
      statusField: e.statusField,
      classification: e.classification,
      acl: e.acl ?? undefined,
      fields: Object.fromEntries(e.fields.map((f) => [f.id, { type: f.type, ...((f.type === 'select' || f.type === 'status') && f.options?.length ? { options: f.options.map((o) => o.id) } : {}) }])),
    });
}

export const listModules = () => [...known.values()].sort((a, b) => a.sort - b.sort);
export const getModule = (id: string) => known.get(id);
export const installedModules = () => listModules().filter((m) => m.installed);
export const isInstalled = (id: string) => !!known.get(id)?.installed;

export function manifestFor(module: string): Manifest | undefined {
  return known.get(module)?.manifest;
}
export function entityFor(module: string, entity: string): EntityDef | undefined {
  const m = manifestFor(module);
  return m ? getEntity(m, entity) : undefined;
}

/** Registers a manifest (pack, catalogue or builder). Installed modules get their tools at once. */
export function upsertModule(raw: any, source: ModuleRow['source'], opts: { installed: boolean; by?: string; sort?: number; category?: Manifest['category'] }) {
  const m = normalizeManifest(raw, opts.category ? { category: opts.category } : {});
  saveModuleRow(m, source, opts.installed, opts.by, opts.sort ?? 0);
  const row = dbModule(m.id)!;
  row.manifest = m;
  known.set(m.id, row);
  describeEntities(m);
  if (row.installed) registerModuleTools(m);
  return row;
}

export function install(id: string, by: User, seedRecords?: (m: Manifest) => number) {
  const row = known.get(id);
  if (!row) throw new Error('This app is not in the catalogue.');
  if (row.installed) return { row, seeded: 0, restored: 0 };
  setInstalled(id, true, by.id);
  row.installed = true;
  row.installed_at = new Date().toISOString();
  row.installed_by = by.id;
  row.uninstalled_at = null;
  describeEntities(row.manifest);
  registerModuleTools(row.manifest);
  const restored = (get<any>('SELECT COUNT(*) AS n FROM records WHERE module = ?', id)?.n as number) || 0;
  const seeded = restored ? 0 : seedRecords?.(row.manifest) || 0;
  const tools = toolNamesFor(row.manifest);
  ledger({
    actor: by.id,
    actorType: 'user',
    action: 'module.installed',
    subject: id,
    summary: `${by.name} installed the ${row.manifest.name.en} app${seeded ? ` with ${seeded} sample records` : restored ? ` and restored ${restored} archived records` : ''}. Sullam gained ${tools.length} tools.`,
    data: { version: row.manifest.version, source: row.source, seeded, restored, tools },
  });
  publish('global', 'modules.changed', { id, installed: true });
  return { row, seeded, restored };
}

export function uninstall(id: string, by: User) {
  const row = known.get(id);
  if (!row) throw new Error('This app is not in the catalogue.');
  if (!row.installed) return row;
  setInstalled(id, false, by.id);
  row.installed = false;
  row.uninstalled_at = new Date().toISOString();
  unregisterModuleTools(id);
  const kept = (get<any>('SELECT COUNT(*) AS n FROM records WHERE module = ?', id)?.n as number) || 0;
  ledger({
    actor: by.id,
    actorType: 'user',
    action: 'module.uninstalled',
    subject: id,
    summary: `${by.name} uninstalled the ${row.manifest.name.en} app. ${kept} records were archived, not deleted; its agent tools were removed.`,
    data: { kept },
  });
  publish('global', 'modules.changed', { id, installed: false });
  return row;
}

export function toolNamesFor(m: Manifest) {
  const names: string[] = [];
  for (const e of m.entities) {
    for (const op of ['search', 'get', 'create', 'update']) names.push(`${m.id}_${e.id}_${op}`);
    if (e.views.some((v) => v.type === 'dashboard')) names.push(`${m.id}_${e.id}_dashboard`);
  }
  for (const t of m.tools) names.push(t.id);
  return names;
}

// ---- people -----------------------------------------------------------------------------------
let peopleCache: { at: number; map: Map<string, { id: string; name: string; name_ar?: string; title?: string; title_ar?: string; service?: boolean }> } | null = null;
export function people() {
  if (!peopleCache || Date.now() - peopleCache.at > 10_000) {
    const map = new Map<string, any>();
    for (const u of all<any>('SELECT id, name, name_ar, title, title_ar, roles_json FROM users ORDER BY name')) {
      const { roles_json, ...p } = u;
      map.set(u.id, { ...p, service: String(roles_json || '').includes('"service"') });
    }
    peopleCache = { at: Date.now(), map };
  }
  return peopleCache.map;
}
export const personName = (id: string, lang: 'en' | 'ar' = 'en') => {
  const p = people().get(id);
  return p ? (lang === 'ar' ? p.name_ar || p.name : p.name) : undefined;
};

/** Names for user and ref fields, used by formatValue(). */
export function namer(lang: 'en' | 'ar' = 'en') {
  return (id: string) => personName(id, lang) || getRecord(id)?.title || undefined;
}

// ---- record helpers ---------------------------------------------------------------------------
/** The field a record shows as its name beside the reference, in the reader's language, the other when that one is empty (issue 588). */
export function subtitleFieldFor(e: EntityDef, r: { data: Record<string, any> }, lang: 'en' | 'ar' = 'en') {
  if (!e.subtitleField || !e.subtitleFieldAr) return e.subtitleField;
  const has = (id: string) => r.data[id] != null && String(r.data[id]).trim() !== '';
  const [first, other] = lang === 'ar' ? [e.subtitleFieldAr, e.subtitleField] : [e.subtitleField, e.subtitleFieldAr];
  return has(first) || !has(other) ? first : other;
}

export function subtitleOf(e: EntityDef, r: RecordRow, lang: 'en' | 'ar' = 'en') {
  if (!e.subtitleField) return '';
  const id = subtitleFieldFor(e, r, lang)!;
  return formatValue(getField(e, id), r.data[id], lang, namer(lang));
}
export function statusLabel(e: EntityDef, r: RecordRow, lang: 'en' | 'ar' = 'en') {
  if (!e.statusField) return '';
  return formatValue(getField(e, e.statusField), r.data[e.statusField], lang);
}

export function canWrite(user: User, cls: string, acl: string[] | null | undefined) {
  if (!canSee(user, cls, acl)) return false;
  // Auditors read everything and change nothing.
  return !(user.roles.length && user.roles.every((r) => r === 'auditor'));
}

/** Finds a record by id, or by its title/reference inside one entity (or any installed entity). */
export function resolveRecord(idOrRef: string, scope?: { module: string; entity: string }): RecordRow | undefined {
  const key = String(idOrRef || '').trim();
  if (!key) return undefined;
  const byId = getRecord(key);
  if (byId && (!scope || (byId.module === scope.module && byId.entity === scope.entity))) return byId;
  const where = scope ? 'module = ? AND entity = ? AND ' : '';
  const params = scope ? [scope.module, scope.entity] : [];
  const row = get<any>(`SELECT id FROM records WHERE ${where}(title = ? COLLATE NOCASE) LIMIT 1`, ...params, key);
  return row ? getRecord(row.id) : undefined;
}

// ---- validation -------------------------------------------------------------------------------
export interface FieldError {
  field: string;
  en: string;
  ar: string;
  /** The record that already holds this value, when the writer may open it (issue 732). */
  record?: { id: string; title: string };
}

/** Today on the office clock, as a date field holds it. */
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());

/** A text field without its own maxLength takes this many characters; a long text field this many. */
const TEXT_MAX = 500;
const LONGTEXT_MAX = 50_000;

/** A value outside the limits its field sets (issue 755): a number's range, a date's earliest and latest day, a text's length. */
function limitError(f: FieldDef, v: any): { en: string; ar: string } | null {
  const en = f.label.en;
  const ar = f.label.ar || f.label.en;
  if (typeof v === 'number') {
    if (typeof f.min === 'number' && v < f.min) return { en: `${en} cannot be less than ${f.min}.`, ar: `لا يمكن أن تقل قيمة «${ar}» عن ${f.min}.` };
    if (typeof f.max === 'number' && v > f.max) return { en: `${en} cannot be more than ${f.max}.`, ar: `لا يمكن أن تزيد قيمة «${ar}» على ${f.max}.` };
    return null;
  }
  if (f.type === 'date' && typeof v === 'string') {
    const lo = f.min === 'today' ? today() : f.min;
    const hi = f.max === 'today' ? today() : f.max;
    if (typeof lo === 'string' && v < lo) return f.min === 'today' ? { en: `${en} cannot be in the past.`, ar: `لا يمكن أن يكون «${ar}» في الماضي.` } : { en: `${en} cannot be before ${lo}.`, ar: `لا يمكن أن يكون «${ar}» قبل ${lo}.` };
    if (typeof hi === 'string' && v > hi) return f.max === 'today' ? { en: `${en} cannot be in the future.`, ar: `لا يمكن أن يكون «${ar}» في المستقبل.` } : { en: `${en} cannot be after ${hi}.`, ar: `لا يمكن أن يكون «${ar}» بعد ${hi}.` };
    return null;
  }
  if (typeof v === 'string') {
    const max = f.maxLength ?? (f.type === 'text' ? TEXT_MAX : f.type === 'longtext' ? LONGTEXT_MAX : undefined);
    const n = [...v].length;
    if (max && n > max) return { en: `${en} is too long: ${n} characters, at most ${max}.`, ar: `«${ar}» أطول مما يجب: ${n} حرفًا، والحد ${max}.` };
  }
  return null;
}

function coerce(module: string, f: FieldDef, v: any): { value?: any; error?: Omit<FieldError, 'field'> } {
  const r = coerceType(module, f, v);
  const over = r.value != null && !r.error ? limitError(f, r.value) : null;
  return over ? { error: over } : r;
}

function coerceType(module: string, f: FieldDef, v: any): { value?: any; error?: Omit<FieldError, 'field'> } {
  if (v === undefined) return {};
  // Only spaces is no value: a required field is then missing, not filled with blanks (issue 755).
  if (v === null || v === '' || (typeof v === 'string' && !v.trim())) return { value: null };
  const bad = (en: string, ar: string) => ({ error: { en, ar } });
  switch (f.type) {
    case 'number':
    case 'money': {
      const n = typeof v === 'number' ? v : Number(String(v).replace(/[,\s]|AED|درهم/gi, ''));
      return Number.isFinite(n) ? { value: n } : bad(`${f.label.en} must be a number.`, `يجب أن تكون قيمة «${f.label.ar || f.label.en}» رقمًا.`);
    }
    case 'boolean':
      if (typeof v === 'boolean') return { value: v };
      if (/^(true|yes|1|y|نعم)$/i.test(String(v))) return { value: true };
      if (/^(false|no|0|n|لا)$/i.test(String(v))) return { value: false };
      return bad(`${f.label.en} must be yes or no.`, `يجب أن تكون قيمة «${f.label.ar || f.label.en}» نعم أو لا.`);
    case 'select':
    case 'status': {
      const s = String(v).trim();
      const o = optionOf(f, s) || f.options?.find((x) => x.en.toLowerCase() === s.toLowerCase() || x.ar === s);
      return o ? { value: o.id } : bad(`${f.label.en} cannot be “${s}”.`, `القيمة «${s}» غير متاحة في «${f.label.ar || f.label.en}».`);
    }
    case 'multiselect': {
      const list = Array.isArray(v) ? v : String(v).split(',');
      const out: string[] = [];
      for (const x of list) {
        const r = coerceType(module, { ...f, type: 'select' }, x);
        if (r.error) return r;
        if (r.value) out.push(r.value);
      }
      return { value: out };
    }
    case 'date': {
      const s = String(v).trim().slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(Date.parse(s))) return bad(`${f.label.en} must be a date (YYYY-MM-DD).`, `يجب أن تكون قيمة «${f.label.ar || f.label.en}» تاريخًا.`);
      // 2026-02-31 parses as 3 March: a day the calendar does not have is refused, not moved (issue 755).
      if (new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) !== s) return bad(`${f.label.en}: ${s} is not a day on the calendar.`, `«${f.label.ar || f.label.en}»: ${s} ليس يومًا في التقويم.`);
      return { value: s };
    }
    case 'datetime':
      return Number.isNaN(Date.parse(String(v))) ? bad(`${f.label.en} must be a date and time.`, `يجب أن تكون قيمة «${f.label.ar || f.label.en}» تاريخًا ووقتًا.`) : { value: String(v) };
    case 'email': {
      const s = String(v).trim();
      // An address holding a character nobody sees could pass for another one on a card or in a letter.
      const hidden = nameProblem(s);
      if (hidden) return bad(`${f.label.en} holds a character nobody sees (${hidden.char}).`, `في «${f.label.ar || f.label.en}» حرف لا يُرى (${hidden.char}).`);
      return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(s) ? { value: s } : bad(`${f.label.en} is not an email address.`, `«${f.label.ar || f.label.en}» ليس بريدًا إلكترونيًا صحيحًا.`);
    }
    case 'user':
    case 'person': {
      const s = String(v).trim().replace(/^user:/, '');
      if (people().has(s)) return { value: s };
      const p = [...people().values()].find((u) => u.name.toLowerCase() === s.toLowerCase() || u.name_ar === s);
      return p ? { value: p.id } : bad(`No person called “${s}”.`, `لا يوجد شخص باسم «${s}».`);
    }
    case 'ref': {
      const r = resolveRecord(String(v), { module: f.module || module, entity: f.entity! });
      return r ? { value: r.id } : bad(`${f.label.en}: “${v}” was not found.`, `«${f.label.ar || f.label.en}»: لم يُعثر على «${v}».`);
    }
    case 'file':
      return { value: typeof v === 'object' ? { id: v.id, name: v.name, size: v.size, mime: v.mime } : String(v) };
    default:
      return { value: String(v) };
  }
}

/**
 * Checks and converts what a person, a workflow, an import or the assistant writes to a record. `cur` is the record's
 * data before a partial change, so a date that may not come before another is checked against the value it keeps.
 */
export function validate(module: string, e: EntityDef, input: Record<string, any>, partial: boolean, cur?: Record<string, any>) {
  const data: Record<string, any> = {};
  const errors: FieldError[] = [];
  for (const [k, v] of Object.entries(input || {})) {
    const f = getField(e, k);
    if (!f || isAutomatic(f)) continue; // unknown keys are ignored, never stored; Sullam fills calculated fields
    const r = coerce(module, f, v);
    if (r.error) errors.push({ field: k, ...r.error });
    else if (r.value !== undefined) data[k] = r.value;
  }
  for (const f of e.fields) {
    if (isAutomatic(f)) continue;
    const missing = data[f.id] == null || data[f.id] === '';
    // A value that was given and refused already has its message; "is required" after it would say it twice (issue 790).
    if (f.required && missing && (!partial || f.id in data) && !errors.some((x) => x.field === f.id))
      errors.push({ field: f.id, en: `${f.label.en} is required.`, ar: `حقل «${f.label.ar || f.label.en}» مطلوب.` });
  }
  // A date that cannot come before another (a lease ending before the application), on the values the record will hold.
  const after = { ...(cur || {}), ...data };
  for (const f of e.fields) {
    const other = f.after ? getField(e, f.after) : undefined;
    if (!other || !(f.id in data || other.id in data) || errors.some((x) => x.field === f.id || x.field === other.id)) continue;
    const a = after[f.id];
    const b = after[other.id];
    if (typeof a === 'string' && typeof b === 'string' && a < b)
      errors.push({ field: f.id in data ? f.id : other.id, en: `${f.label.en} (${a}) cannot be before ${other.label.en} (${b}).`, ar: `لا يمكن أن يكون «${f.label.ar || f.label.en}» (${a}) قبل «${other.label.ar || other.label.en}» (${b}).` });
  }
  return { data, errors };
}

/** Values a unique field already holds on another record in the same list, with that record when the writer may see it. */
function duplicateErrors(module: string, e: EntityDef, data: Record<string, any>, selfId = '', user?: User) {
  const errors: FieldError[] = [];
  for (const f of e.fields) {
    const v = data[f.id];
    if (!f.unique || v === '' || (typeof v !== 'string' && typeof v !== 'number')) continue;
    const hit = get<any>('SELECT id FROM records WHERE module = ? AND entity = ? AND json_extract(data_json, ?) = ? AND id != ? LIMIT 1', module, e.id, `$.${f.id}`, v, selfId);
    if (!hit) continue;
    const other = user ? getRecord(hit.id) : undefined;
    const open = other && canSee(user!, other.classification, other.acl) ? { record: { id: other.id, title: other.title } } : {};
    errors.push({ field: f.id, en: `${/^[aeiou]/i.test(e.label.en) ? 'An' : 'A'} ${e.label.en.toLowerCase()} with ${f.label.en} “${v}” already exists.`, ar: `يوجد بالفعل سجل «${e.label.ar || e.label.en}» بقيمة «${v}» في حقل «${f.label.ar || f.label.en}».`, ...open });
  }
  return errors;
}

/** A status a person may not set by hand (see FlowDef): workflows and connected systems are not limited. */
function flowErrors(a: Actor, e: EntityDef, data: Record<string, any>, from?: string | null, cur: Record<string, any> = {}) {
  const sf = e.statusField;
  if (!e.flow || !sf || (a.kind !== 'user' && a.kind !== 'agent') || !(sf in data)) return [];
  const to = data[sf];
  const f = getField(e, sf)!;
  const name = (id: string, l: 'en' | 'ar') => {
    const o = f.options?.find((x) => x.id === id);
    return (l === 'ar' ? o?.ar : undefined) || o?.en || id;
  };
  const list = (ids: string[], l: 'en' | 'ar') => ids.map((x) => name(x, l)).join(l === 'ar' ? '، ' : ', ');
  const lock = to !== from && e.flow.locks?.find((l) => l.to.includes(to) && matches({ ...cur, ...data }, l.when));
  if (lock) return [{ field: sf, en: `${name(to, 'en')} is set only by its workflow for this ${e.label.en.toLowerCase()}, not by hand.`, ar: `لا تُضبط الحالة «${name(to, 'ar')}» لهذا السجل إلا عبر سير العمل، لا يدويًا.` }];
  if (from == null) {
    const start = e.flow.start;
    if (!start || start.includes(to)) return [];
    return [{ field: sf, en: `A new ${e.label.en.toLowerCase()} starts as ${list(start, 'en')}, not ${name(to, 'en')}.`, ar: `يبدأ السجل الجديد في «${e.label.ar || e.label.en}» بحالة ${list(start, 'ar')}، لا «${name(to, 'ar')}».` }];
  }
  const allowed = e.flow.moves[from];
  if (to === from || !allowed || allowed.includes(to)) return [];
  return [
    allowed.length
      ? { field: sf, en: `${name(from, 'en')} can move by hand only to ${list(allowed, 'en')}; ${name(to, 'en')} is set by its workflow.`, ar: `لا تنتقل الحالة «${name(from, 'ar')}» يدويًا إلا إلى ${list(allowed, 'ar')}؛ أما «${name(to, 'ar')}» فيضبطها سير العمل.` }
      : { field: sf, en: `${name(from, 'en')} is moved only by its workflow, not by hand.`, ar: `لا تتغير الحالة «${name(from, 'ar')}» إلا عبر سير العمل، لا يدويًا.` },
  ];
}

/** A person, group or role as people read it: "Khalid Al Nuaimi", "Legal Affairs". */
export function principalName(p: string, lang: 'en' | 'ar' = 'en') {
  if (p === 'all') return lang === 'ar' ? 'الجميع' : 'everyone';
  const [kind, id] = [p.slice(0, p.indexOf(':')), p.slice(p.indexOf(':') + 1)];
  if (kind === 'user') return personName(id, lang) || id;
  if (kind === 'group') {
    const g = getSetting<Record<string, Bi>>('groups', {})?.[id];
    return (g && (lang === 'ar' ? g.ar || g.en : g.en)) || id;
  }
  return lang === 'ar' ? `أصحاب دور ${id}` : `the ${id} role`;
}
export const principalNames = (list: string[], lang: 'en' | 'ar' = 'en') => {
  const n = list.map((p) => principalName(p, lang));
  return lang === 'ar' ? n.join(' أو ') : n.length > 1 ? `${n.slice(0, -1).join(', ')} or ${n[n.length - 1]}` : n[0] || '';
};
export const isOneOf = (user: User, list: string[] | undefined) => {
  if (!list?.length) return true;
  const mine = new Set(principals(user));
  return list.some((p) => mine.has(p));
};

/** A field only named people may change by hand (an archive correction); workflows and systems are not limited. */
function editorErrors(a: Actor, e: EntityDef, data: Record<string, any>, cur: Record<string, any> | null) {
  if (a.kind !== 'user' && a.kind !== 'agent') return [];
  const out: FieldError[] = [];
  for (const f of e.fields) {
    if (!f.editors || !(f.id in data)) continue;
    const after = data[f.id] ?? null;
    if (cur ? JSON.stringify(cur[f.id] ?? null) === JSON.stringify(after) : after === null || after === '') continue;
    if (isOneOf(a.user, f.editors)) continue;
    out.push({ field: f.id, en: `Only ${principalNames(f.editors, 'en')} may change ${f.label.en}.`, ar: `لا يغيّر «${f.label.ar || f.label.en}» إلا ${principalNames(f.editors, 'ar')}.` });
  }
  return out;
}

export class ValidationError extends Error {
  errors: FieldError[];
  constructor(errors: FieldError[]) {
    super(errors.map((e) => e.en).join(' '));
    this.errors = errors;
  }
}

// ---- writes -----------------------------------------------------------------------------------
/** Who is changing a record. Routines act under their owner's authority but are named as themselves. */
export interface Actor {
  kind: 'user' | 'agent' | 'routine' | 'system';
  user: User; // whose authority
  jobId?: string | null;
  runId?: string | null;
  routineId?: string;
  routineName?: string;
  systemId?: string; // kind system: the connected system that sent a message ("tamm")
  systemName?: string;
}

/** Who a write is recorded as: a person, Sullam for a person, a workflow or an outside system. */
export function actorBy(a: Actor) {
  if (a.kind === 'routine') return { by: `routine:${a.routineId}`, byType: 'system' as const };
  if (a.kind === 'system') return { by: `system:${a.systemId}`, byType: 'system' as const };
  return { by: a.user.id, byType: a.kind === 'agent' ? ('agent' as const) : ('user' as const) };
}

function writeMeta(a: Actor, note?: string) {
  return {
    ...actorBy(a),
    jobId: a.jobId ?? null,
    note,
  };
}
function ledgerActor(a: Actor) {
  const { by, byType } = actorBy(a);
  return { actor: by, actorType: byType };
}
function who(a: Actor) {
  if (a.kind === 'routine') return `Workflow “${a.routineName || a.routineId}” (authority: ${a.user.name})`;
  if (a.kind === 'system') return `${a.systemName || a.systemId} (message received; authority: ${a.user.name})`;
  if (a.kind === 'agent') return `Sullam for ${a.user.name}`;
  return a.user.name;
}

export function createRecordAs(a: Actor, module: string, entity: string, input: Record<string, any>, opts: { note?: string } = {}) {
  const m = manifestFor(module);
  const e = m && getEntity(m, entity);
  if (!m || !e || !isInstalled(module)) throw new Error('This app is not installed.');
  if (!canWrite(a.user, e.classification, e.acl)) throw new Error(`${a.user.name} cannot add ${e.plural.en.toLowerCase()}.`);
  const { data, errors } = validate(module, e, input, false);
  if (!errors.length) errors.push(...editorErrors(a, e, data, null), ...flowErrors(a, e, data), ...duplicateErrors(module, e, data, '', a.user));
  if (errors.length) throw new ValidationError(errors);
  const rec = createRecord({ module, entity, data }, writeMeta(a, opts.note));
  ledger({
    ...ledgerActor(a),
    action: 'record.created',
    subject: rec.id,
    jobId: a.jobId,
    summary: `${who(a)} created ${e.label.en} ${rec.title}.`,
    data: { module, entity, runId: a.runId ?? undefined, authority: a.user.id },
  });
  return rec;
}

/**
 * Changes fields on a record. `version` is the version the person or tool read: a field changed by someone else
 * since then is not overwritten, and the save is refused with a VersionConflict (409, see conflictAnswer). Without
 * it, as scripts and imports write, the save goes ahead.
 */
export function updateRecordAs(a: Actor, id: string, input: Record<string, any>, opts: { note?: string; version?: number } = {}) {
  const cur = getRecord(id);
  if (!cur) throw new Error('Record not found.');
  const e = entityFor(cur.module, cur.entity);
  if (!e || !isInstalled(cur.module)) throw new Error('This app is not installed, so its records are read-only.');
  if (!canWrite(a.user, cur.classification, cur.acl)) throw new Error(`${a.user.name} cannot change this record.`);
  const { data, errors } = validate(cur.module, e, input, true, cur.data);
  if (cur.data._merged_into && (a.kind === 'user' || a.kind === 'agent')) throw new Error(`${cur.title} was merged into another record; change that record instead.`);
  if (!errors.length) errors.push(...editorErrors(a, e, data, cur.data), ...flowErrors(a, e, data, e.statusField ? (cur.data[e.statusField] ?? '') : '', cur.data), ...duplicateErrors(cur.module, e, data, id, a.user));
  if (errors.length) throw new ValidationError(errors);
  const { record, diff } = updateRecord(id, data, { ...writeMeta(a, opts.note), ...(Number.isFinite(opts.version) ? { expectVersion: opts.version } : {}) });
  const keys = Object.keys(diff);
  if (keys.length) {
    // The fields that changed, never their values: the record keeps its own history, and a Ledger line, which
    // cannot be changed afterwards, must not keep a number or a name typed into a field.
    const parts = keys.map((k) => getField(e, k)?.label.en || k);
    ledger({
      ...ledgerActor(a),
      action: 'record.updated',
      subject: id,
      jobId: a.jobId,
      summary: `${who(a)} updated ${record.title}: ${parts.join(', ')}.`,
      data: { module: cur.module, entity: cur.entity, fields: keys, runId: a.runId ?? undefined, authority: a.user.id },
    });
  }
  return { record, diff };
}

/**
 * A stale save as the record route answers it, with status 409: for each field, who changed it, when and its value
 * now, in English and Arabic, in the shape of a field error so a form shows it beside the field (#536).
 */
export function conflictAnswer(err: VersionConflict, e: EntityDef | undefined) {
  const errors = err.fields.map((x) => {
    const label = (e && getField(e, x.field)?.label) || { en: x.field, ar: x.field };
    const by = { en: actorName(x.by, 'en'), ar: actorName(x.by, 'ar') };
    return {
      field: x.field,
      conflict: true,
      value: x.value,
      by,
      at: x.at,
      en: `${by.en} changed ${label.en} after you opened this record.`,
      ar: `غيّر ${by.ar} «${label.ar || label.en}» بعد أن فتحت هذا السجل.`,
    };
  });
  return { error: errors.map((x) => x.en).join(' '), version: err.version, errors };
}

export function addNoteAs(a: Actor, recordId: string, body: string, bodyAr?: string | null) {
  const cur = getRecord(recordId);
  if (!cur) throw new Error('Record not found.');
  if (!canSee(a.user, cur.classification, cur.acl)) throw new Error(`${a.user.name} cannot open this record.`);
  // A note is a change to the working record that everyone who opens it reads: it needs write access, as an edit
  // does, so an auditor (who reads everything and changes nothing) cannot leave one (issue 534).
  if (!canWrite(a.user, cur.classification, cur.acl)) throw new Error('Your role can read this record but not add notes to it.');
  const text = String(body || '').trim();
  if (!text) throw new Error('The note is empty.');
  const meta = writeMeta(a);
  const note = insertNote({ recordId, body: text, bodyAr: bodyAr || null, by: meta.by, byType: meta.byType, runId: a.runId, jobId: a.jobId });
  ledger({
    ...ledgerActor(a),
    action: 'record.note_added',
    subject: recordId,
    jobId: a.jobId,
    summary: `${who(a)} added a note to ${cur.title}.`,
    data: { noteId: note.id, runId: a.runId ?? undefined },
  });
  return note;
}

export function countsFor(m: Manifest) {
  return Object.fromEntries(m.entities.map((e) => [e.id, countRecords(m.id, e.id)]));
}

// ---- hooks other areas use to enrich the record page ------------------------------------------
type ActorNamer = (by: string, lang: 'en' | 'ar') => string | undefined;
const actorNamers: ActorNamer[] = [];
/** Routines register a namer so "routine:<id>" shows as the routine's name in history and notes. */
export function registerActorNamer(fn: ActorNamer) {
  actorNamers.push(fn);
}
export function actorName(by: string | null | undefined, lang: 'en' | 'ar' = 'en') {
  if (!by) return '';
  for (const fn of actorNamers) {
    const n = fn(by, lang);
    if (n) return n;
  }
  if (by === 'system') return lang === 'ar' ? 'النظام' : 'System';
  return personName(by, lang) || by;
}

type RecordExtra = (user: User, record: RecordRow) => any;
const extras = new Map<string, RecordExtra>();
/** Adds a named section to GET /api/records/:id (e.g. routines adds "runs"). */
export function registerRecordExtra(key: string, fn: RecordExtra) {
  extras.set(key, fn);
}
export function recordExtras(user: User, record: RecordRow) {
  const out: Record<string, any> = {};
  for (const [k, fn] of extras) {
    try {
      out[k] = fn(user, record);
    } catch (e) {
      console.warn('[modules] record extra', k, (e as Error).message);
    }
  }
  return out;
}

export { pick };

// ---- remarks (CMN-010 style): shown, never blocking --------------------------------------------
/** The remarks on a record and on the records it links to (a plot's and a party's remarks on a contract). */
export function noticesFor(user: User, r: RecordRow) {
  const out: { from: { id: string; title: string; entity: Bi } | null; field: Bi; text: string }[] = [];
  const add = (rec: RecordRow, e: EntityDef, from: boolean) => {
    for (const f of e.fields) {
      const v = rec.data[f.id];
      if (f.notice && typeof v === 'string' && v.trim()) out.push({ from: from ? { id: rec.id, title: rec.title, entity: e.label } : null, field: f.label, text: v.trim() });
    }
  };
  const e = entityFor(r.module, r.entity);
  if (!e) return out;
  add(r, e, false);
  const seen = new Set([r.id]);
  for (const f of e.fields) {
    const id = f.type === 'ref' ? r.data[f.id] : null;
    if (!id || seen.has(String(id))) continue;
    seen.add(String(id));
    const t = getRecordFor(user, String(id));
    const te = t && entityFor(t.module, t.entity);
    if (t && te?.fields.some((x) => x.notice)) add(t, te, true);
  }
  return out;
}
registerRecordExtra('notices', noticesFor);

// ---- merging duplicates (CMN-003/004 style) ----------------------------------------------------
const norm = (v: any) => (v == null ? '' : String(v).trim().toLowerCase().replace(/[\s-]+/g, ''));

/** Records in the same list that share a match value with this one (an Emirates ID, a trade licence). */
export function duplicatesOf(user: User, r: RecordRow) {
  const e = entityFor(r.module, r.entity);
  if (!e?.merge || r.data._merged_into) return [];
  const mine = e.merge.match.map((k) => [k, norm(r.data[k])] as const).filter(([, v]) => v);
  if (!mine.length) return [];
  const others = all<any>('SELECT id FROM records WHERE module = ? AND entity = ? AND id != ?', r.module, r.entity, r.id);
  const out: { id: string; title: string; matched: { field: string; label: Bi; value: string }[] }[] = [];
  for (const { id } of others) {
    const o = getRecordFor(user, id);
    if (!o || o.data._merged_into) continue;
    const matched = mine.filter(([k, v]) => norm(o.data[k]) === v).map(([k]) => ({ field: k, label: getField(e, k)!.label, value: String(o.data[k]) }));
    if (matched.length) out.push({ id: o.id, title: o.title, matched });
  }
  return out;
}

// ---- erasure (issue 577) -------------------------------------------------------------------------
/** The stored files a record's file fields hold. */
const filesOf = (e: EntityDef | undefined, data: Record<string, any>) =>
  (e?.fields || []).filter((f) => f.type === 'file').flatMap((f) => [data[f.id]].flat().map((v) => (v && typeof v === 'object' ? v.id : v)).filter((v): v is string => typeof v === 'string' && !!v));
const textOf = (values: any[]): string[] => values.flat().flatMap((v) => (typeof v === 'string' || typeof v === 'number' ? [String(v)] : v && typeof v === 'object' && typeof v.name === 'string' ? [v.name] : []));
/**
 * A record erased for good, by an administrator who may see it (the route checks both): the record, its history, its
 * notes, its messages and its files. The activity record keeps a line saying a record of this list was erased, by
 * whom and why, with no value from it; its earlier lines name it by its title and which fields changed, never values.
 */
export function eraseRecordAs(user: User, id: string, reason: string) {
  const cur = getRecord(id);
  if (!cur) return null;
  const e = entityFor(cur.module, cur.entity);
  const files = filesOf(e, cur.data);
  eraseRecordExtras(id, files);
  eraseRecordRows(id);
  ledger({ actor: user.id, actorType: 'user', action: 'record.erased', subject: id, summary: `${user.name} erased a record from ${e?.plural.en || cur.entity}.`, data: { module: cur.module, entity: cur.entity, classification: cur.classification, reason, files: files.length } });
  publish('records', `${cur.module}.${cur.entity}.deleted`, { record: { id, module: cur.module, entity: cur.entity }, by: user.id });
  return { files: files.length };
}
/**
 * One field's value erased: from the record, from every line of its history, and from its notes and messages wherever
 * a value it held was written out. A file field's files are deleted. The record keeps a history line saying the field
 * was erased, and the activity record a line saying so, with no value.
 */
export function eraseFieldAs(user: User, id: string, field: FieldDef, reason: string) {
  const cur = getRecord(id);
  if (!cur) return null;
  const e = entityFor(cur.module, cur.entity);
  const r = eraseFieldValue(id, field.id, user.id);
  if (!r) return null;
  if (field.type === 'file') for (const f of filesOf(e, { [field.id]: r.values })) deleteFile(f);
  const cleared = scrubRecordText(id, textOf(r.values));
  ledger({ actor: user.id, actorType: 'user', action: 'record.field_erased', subject: id, summary: `${user.name} erased the value of ${field.label.en} on a record of ${e?.plural.en || cur.entity}.`, data: { module: cur.module, entity: cur.entity, field: field.id, reason, cleared } });
  publish('records', `${cur.module}.${cur.entity}.updated`, { record: r.record, diff: { [field.id]: { erased: true } }, by: user.id, byType: 'user' });
  return { record: r.record, cleared };
}

export class MergeError extends Error {
  ar: string;
  status: 400 | 404;
  constructor(en: string, ar: string, status: 400 | 404 = 400) {
    super(en);
    this.ar = ar;
    this.status = status;
  }
}

/**
 * Merges a duplicate into the surviving record: every stored link to the duplicate, in any installed app,
 * moves to the survivor; the duplicate is kept, marked "merged into" (and Merged when its list has that
 * status) and read-only; both ids stay on the survivor's trail. Only the people the list names may merge.
 */
export function mergeRecords(a: Actor, dupId: string, intoId: string, basis: string) {
  const dup = getRecordFor(a.user, dupId);
  const into = getRecordFor(a.user, intoId);
  // A record closed to the caller answers as a missing one does.
  if (!dup || !into) throw new MergeError('Both records must exist and be open to you.', 'يجب أن يكون السجلان موجودين ومتاحين لك.', 404);
  const e = entityFor(dup.module, dup.entity);
  if (!e?.merge) throw new MergeError(`${e?.plural.en || 'These records'} cannot be merged.`, 'لا يمكن دمج سجلات هذه القائمة.');
  if (dup.id === into.id || dup.module !== into.module || dup.entity !== into.entity) throw new MergeError('Pick another record of the same kind to keep.', 'اختر سجلًا آخر من النوع نفسه للإبقاء عليه.');
  if (dup.data._merged_into || into.data._merged_into) throw new MergeError('One of these records was already merged.', 'سبق دمج أحد هذين السجلين.');
  if (!isOneOf(a.user, e.merge.by)) throw new MergeError(`Only ${principalNames(e.merge.by, 'en')} may merge ${e.plural.en.toLowerCase()}.`, `لا يدمج «${e.plural.ar || e.plural.en}» إلا ${principalNames(e.merge.by, 'ar')}.`);
  const why = String(basis || '').trim();
  if (why.length < 5) throw new MergeError('Say why these are the same (the basis is kept with the merge).', 'اذكر سبب اعتبارهما سجلًا واحدًا (يُحفظ السبب مع الدمج).');
  const meta = { ...actorBy(a), jobId: a.jobId ?? null, note: `Merged ${dup.title} into ${into.title}: ${why}` };
  const moved: { module: string; entity: string; field: string; ids: string[] }[] = [];
  const follow: string[] = [];
  for (const row of known.values()) {
    if (!row.installed) continue;
    for (const oe of row.manifest.entities)
      for (const f of oe.fields) {
        if (f.type !== 'ref' || f.entity !== e.id || (f.module || row.id) !== dup.module) continue;
        const hits = all<any>('SELECT id FROM records WHERE module = ? AND entity = ? AND json_extract(data_json, ?) = ?', row.id, oe.id, `$.${f.id}`, dup.id).map((x) => x.id as string);
        if (!hits.length) continue;
        // A calculated link follows its source once that source has moved.
        if (f.compute) follow.push(...hits);
        else {
          for (const id of hits) updateRecord(id, { [f.id]: into.id }, meta);
          moved.push({ module: row.id, entity: oe.id, field: f.id, ids: hits });
        }
      }
  }
  for (const id of new Set(follow)) if (getRecord(id)) updateRecord(id, {}, meta);
  const at = new Date().toISOString();
  const sf = e.statusField ? getField(e, e.statusField) : undefined;
  const status = sf?.options?.some((o) => o.id === 'merged') ? { [sf.id]: 'merged' } : {};
  updateRecord(dup.id, { ...status, _merged_into: into.id }, meta);
  const trail = Array.isArray(into.data._merged_from) ? into.data._merged_from : [];
  updateRecord(into.id, { _merged_from: [...trail, { id: dup.id, title: dup.title, at, by: actorBy(a).by, basis: why }] }, meta);
  const count = moved.reduce((n, m) => n + m.ids.length, 0);
  const lists = moved.map((m) => `${m.ids.length} ${entityFor(m.module, m.entity)?.plural.en.toLowerCase() || m.entity}`).join(', ');
  insertNote({ recordId: into.id, body: `Merged ${dup.title} into this record (${count ? lists : 'nothing linked to it'}). Basis: ${why}`, bodyAr: `دُمج ${dup.title} في هذا السجل (نُقل ${count} من السجلات المرتبطة). السبب: ${why}`, by: meta.by, byType: meta.byType, runId: a.runId, jobId: a.jobId });
  insertNote({ recordId: dup.id, body: `Merged into ${into.title}. Everything linked here now links there. Basis: ${why}`, bodyAr: `دُمج في ${into.title}، ونُقلت إليه كل السجلات المرتبطة. السبب: ${why}`, by: meta.by, byType: meta.byType, runId: a.runId, jobId: a.jobId });
  ledger({
    ...ledgerActor(a),
    action: 'record.merged',
    subject: into.id,
    jobId: a.jobId,
    summary: `${who(a)} merged ${e.label.en} ${dup.title} into ${into.title}${count ? `, moving ${lists}` : ''}. Basis: ${why}`,
    data: { module: dup.module, entity: dup.entity, duplicate: dup.id, survivor: into.id, moved: moved.map((m) => ({ ...m, ids: m.ids.slice(0, 50) })), basis: why },
  });
  return { survivor: getRecord(into.id)!, duplicate: getRecord(dup.id)!, moved, count };
}

/** On a merged duplicate: the record it went into. On a survivor: the duplicates folded into it. */
registerRecordExtra('merge', (user, r) => {
  const into = r.data._merged_into ? getRecordFor(user, String(r.data._merged_into)) : null;
  const from = Array.isArray(r.data._merged_from) ? r.data._merged_from : [];
  if (!r.data._merged_into && !from.length) return null;
  return {
    into: r.data._merged_into ? { id: String(r.data._merged_into), title: into?.title ?? String(r.data._merged_into) } : null,
    from: from.map((x: any) => ({ id: x.id, title: x.title, at: x.at, basis: x.basis, byName: { en: actorName(x.by, 'en'), ar: actorName(x.by, 'ar') } })),
  };
});
