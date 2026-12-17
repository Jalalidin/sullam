// Module manifests: the readable description of an app (entities, fields, views, custom tools).
// Pack YAML, the AI module builder and the catalogue all pass through normalizeManifest(), so the
// rest of the platform only ever sees one clean shape.
import type { DataClass } from '../config.ts';
import type { Risk } from '../policy.ts';
import { compiled, FormulaError } from './compute.ts';
import { AGGS, normalizeDashboard, toConds, type Agg, type Cond, type DashboardDef } from './dashboard-def.ts';
import { toneOf, type Tone } from './tone.ts';

export { toneOf, type Tone };

export interface Bi {
  en: string;
  ar?: string;
}

export type FieldType =
  | 'text'
  | 'longtext'
  | 'number'
  | 'money'
  | 'date'
  | 'datetime'
  | 'boolean'
  | 'select'
  | 'multiselect'
  | 'status'
  | 'email'
  | 'phone'
  | 'url'
  | 'user'
  | 'person'
  | 'ref'
  | 'file'
  | 'autonumber';

export const FIELD_TYPES: FieldType[] = ['text', 'longtext', 'number', 'money', 'date', 'datetime', 'boolean', 'select', 'multiselect', 'status', 'email', 'phone', 'url', 'user', 'person', 'ref', 'file', 'autonumber'];


export interface FieldOption {
  id: string;
  en: string;
  ar?: string;
  tone?: Tone;
}

export interface FieldDef {
  id: string;
  type: FieldType;
  label: Bi;
  required?: boolean;
  unique?: boolean; // no two records in the list may share a non-empty value (one close per period)
  editors?: string[]; // only these people change it by hand ("user:u_x", "group:archive", "role:admin"); workflows are free
  /** A user field naming the person the record is for. They cannot sign off a payment on it (issue 436). */
  beneficiary?: boolean;
  /** Bank details and the like. The last person who changed it cannot sign off a payment on this record. */
  sensitive?: boolean;
  notice?: boolean; // a remark: shown, never blocking, on this record and on the records that link to it
  options?: FieldOption[];
  entity?: string; // ref target entity
  module?: string; // ref target module, when it is another app ("entity: contracts.contract")
  currency?: string; // money
  compute?: string; // formula (see compute.ts); the field is then read-only and kept up to date
  rollup?: RollupDef; // a summary of the records that link here (count of bids, sum of invoices)
  format?: string; // autonumber pattern, e.g. "INV-{YYYY}-{seq:5}"
  start?: number; // autonumber first number
  restart?: 'yearly' | 'never'; // autonumber: a pattern with a year starts again at `start` each year unless 'never'
  help?: Bi;
  /** Written by people outside the organisation (a citizen's question, an applicant's description): reading it is outside text. */
  outside?: boolean;
  /** The least and greatest value it may hold (issue 755): a number for number and money, a day or "today" for a date. */
  min?: number | string;
  max?: number | string;
  /** The longest text it takes, in characters. A text field without one takes 500. */
  maxLength?: number;
  /** A date field this date cannot come before (a lease that ends before the application was made). */
  after?: string;
}

/**
 * A summary field: count, sum, smallest or largest value over the records in another list that link
 * to this one, e.g. an opportunity's number of bids or a contract's open balance. `where` narrows the
 * records; a value written "{{field}}" is this record's own field (the bids at the top rate).
 */
export interface RollupDef {
  module?: string; // the other list's app, when it is not this one
  entity: string;
  link?: string; // the ref field on those records that points here; none = the whole list (a period's unposted invoices)
  agg: Agg;
  field?: string; // the value summed; count needs none
  where: Cond[];
}

/**
 * The fields of a list that people outside the organisation write, so that reading them is outside text
 * (server/agent/outside.ts): every typed field when the list says `outside: true`, none when it says false,
 * else the fields marked `outside: true`. A list that marks nothing counts its text fields, so a new app is
 * held to the safe side until its author says which fields are the organisation's own.
 */
export function outsideFields(e: Pick<EntityDef, 'fields' | 'outside'>): FieldDef[] {
  const typed = e.fields.filter((f) => !isAutomatic(f));
  if (e.outside === false) return [];
  if (e.outside === true) return typed;
  const marked = e.fields.filter((f) => f.outside !== undefined);
  return marked.length ? marked.filter((f) => f.outside === true) : typed.filter((f) => f.type === 'text' || f.type === 'longtext');
}

/** Whether a record holds text written outside the organisation: one of its outside fields has a value. */
export const holdsOutsideText = (e: Pick<EntityDef, 'fields' | 'outside'>, data: Record<string, any>) =>
  outsideFields(e).some((f) => data?.[f.id] != null && String(data[f.id]).trim() !== '');

/** Fields Sullam fills in itself: people and the agent never type them. */
/** Tokens a number pattern fills from the date (the office clock; HYYYY is the Umm al-Qura year). Any other {name} is a field of the record. */
export const NUMBER_DATE_TOKENS = ['YYYY', 'YY', 'HYYYY', 'MM', 'DD'];
export const NUMBER_TOKEN = /\{([A-Za-z_][A-Za-z0-9_]*)(?::(\d+))?\}/g;
/** The fields a number pattern reads, such as "dept" in "{dept}/{YYYY}/{seq:4}". */
export const numberFieldTokens = (format: string) => [...format.matchAll(NUMBER_TOKEN)].map((m) => m[1]).filter((n) => n !== 'seq' && !NUMBER_DATE_TOKENS.includes(n));

export const isAutomatic = (f: FieldDef) => !!f.compute || !!f.rollup || f.type === 'autonumber';

export interface ViewDef {
  id: string;
  type: 'table' | 'board' | 'form' | 'detail' | 'dashboard';
  label: Bi;
  columns?: string[];
  groupBy?: string;
  fields?: string[];
  default?: boolean; // opens first
  dashboard?: DashboardDef;
}

export interface EntityDef {
  id: string;
  label: Bi;
  plural: Bi;
  icon?: string;
  titleField: string;
  subtitleField?: string;
  /** Shown in place of subtitleField in Arabic when the record holds it: `subtitleField: { en, ar }`, or the
   *  field named like it with `_ar` after (issue 588). Either one stands in when the other is empty. */
  subtitleFieldAr?: string;
  statusField?: string;
  keywords?: string[]; // words people use for this list ("cheque", "شيك"), for search and the workflow drafter
  contact?: { email?: string; name?: string }; // who letters about a record go to
  classification: DataClass;
  acl: string[] | null;
  fields: FieldDef[];
  views: ViewDef[];
  events: string[];
  related?: { sort?: string; order: 'asc' | 'desc'; show?: string; rank?: boolean }; // how this list reads on a linked record's page
  documents?: DocumentDef[]; // printable documents filled from a record (tax invoice, award letter, certificate)
  tables?: TableDef[]; // lists of linked records a letter or document can print as {{table.<id>}}
  freeze?: Cond[]; // while these hold (a closed period), calculated fields keep their last values
  flow?: FlowDef; // the status moves people may make by hand; workflows make the rest
  merge?: MergeDef; // duplicates of one party or plot can be merged into a surviving record
  /** true: every field is written outside the organisation; false: none is. Left out, see outsideFields. */
  outside?: boolean;
}

/**
 * Merging duplicates: two records are suggested as the same thing when any `match` field holds the same
 * value (an Emirates ID, a trade licence). Only `by` may merge. Every link to the duplicate moves to the
 * survivor, the duplicate is kept as "merged into" it and both ids stay traceable.
 */
export interface MergeDef {
  match: string[];
  by: string[];
}

/**
 * The status moves a person (or Sullam for a person) may make by hand: from a status, the statuses it may
 * go to. A status with an empty list is moved only by workflows (a write-off after its approvals); one not
 * listed moves freely. `start` limits the statuses a person may create a record in. Workflows and
 * connected systems are not limited: their own steps and approvals are the control.
 */
export interface FlowDef {
  start?: string[];
  moves: Record<string, string[]>;
  locks?: { to: string[]; when: Cond[] }[]; // statuses only a workflow sets on matching records (a credit memo's approval)
}

/**
 * A table of the records in another list that link to this one (an investor's invoices and receipts on a
 * statement of account). Letters and documents print it with {{table.<id>}}: localised headers, values
 * as people read them, optional totals, and only the rows the reader may see.
 */
export interface TableDef {
  id: string;
  module?: string; // the other list's app, when it is not this one
  entity: string;
  link: string; // the ref field on those records that points here
  where: Cond[]; // a value written "{{field}}" is this record's own field
  sort?: string;
  order: 'asc' | 'desc';
  columns: string[];
  totals?: string[]; // number or money columns added up in a last row
  limit: number;
  empty?: Bi; // printed when there are no rows (default "None.")
}

/** A printable document: a library template filled with the record, in one or both languages. */
export interface DocumentDef {
  id: string;
  title: Bi;
  template: string; // library/templates/<id>.<en|ar>.md
  layout: 'bilingual' | 'en' | 'ar';
  number?: string; // the field printed as the document's number (default: the record's title)
  when?: any[]; // conditions (as in a workflow's check); read by the documents feature
}

export interface ActionDef {
  id: string;
  entity: string;
  risk: Risk;
  title: Bi;
  description?: Bi;
  alwaysApprove?: boolean;
}

export type ModuleCategory = 'core' | 'industry' | 'addon' | 'custom' | 'template';

export interface Manifest {
  id: string;
  version: string;
  name: Bi;
  description?: Bi;
  icon: string;
  category: ModuleCategory;
  section?: Bi; // optional heading the app is listed under in navigation ("Land investment (ADS)")
  entities: EntityDef[];
  tools: ActionDef[];
}

const CLASSES: DataClass[] = ['public', 'internal', 'confidential', 'secret'];
const RISKS: Risk[] = ['read', 'draft', 'write', 'external'];

export const slug = (s: string) =>
  String(s || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40);

function bi(v: any, fallback = ''): Bi {
  if (v == null) return { en: fallback };
  if (typeof v === 'string') return { en: v };
  return { en: String(v.en ?? v.ar ?? fallback), ...(v.ar ? { ar: String(v.ar) } : {}) };
}


/** "user:u_x", "group:archive", "role:admin" or "all", checked once when the manifest is read. */
export function principalList(raw: any, at: string): string[] {
  const list = (Array.isArray(raw) ? raw : [raw]).map((x: any) => String(x ?? '').trim()).filter(Boolean);
  const bad = list.find((x: string) => x !== 'all' && !/^(user|group|role):[a-z0-9_]+$/.test(x));
  if (bad) throw new Error(`${at}: "${bad}" is not a person, group or role (write user:<id>, group:<id> or role:<id>).`);
  if (!list.length) throw new Error(`${at}: name at least one person, group or role.`);
  return list;
}

function normField(raw: any): FieldDef {
  const id = slug(raw?.id);
  if (!id) throw new Error('Every field needs an id.');
  let type = String(raw.type || 'text') as FieldType;
  if (!FIELD_TYPES.includes(type)) type = 'text';
  const f: FieldDef = { id, type, label: bi(raw.label, id) };
  if (raw.required) f.required = true;
  if (raw.unique) f.unique = true;
  if (raw.editors != null) f.editors = principalList(raw.editors, `Field "${id}" editors`);
  if (raw.beneficiary === true && type === 'user') f.beneficiary = true;
  if (raw.sensitive === true) f.sensitive = true;
  if (raw.notice) {
    if (!['text', 'longtext'].includes(type)) throw new Error(`Field "${id}": a remark (notice) is a text or long text field.`);
    f.notice = true;
  }
  if (raw.help) f.help = bi(raw.help);
  if (typeof raw.outside === 'boolean') f.outside = raw.outside;
  if (type === 'money') f.currency = raw.currency || 'AED';
  limitsOf(raw, f);
  if (type === 'ref') {
    const [a, b] = String(raw.entity || '').split('.');
    if (b) (f.module = slug(a)), (f.entity = slug(b));
    else {
      f.entity = slug(a);
      // A stored manifest keeps the other app in its own key; reading it again must not lose the link.
      if (raw.module) f.module = slug(raw.module);
    }
  }
  if (type === 'autonumber') {
    f.format = String(raw.format || '{seq:6}');
    if (!/\{seq(:\d+)?\}/.test(f.format)) throw new Error(`Field "${id}": the number pattern needs {seq}, for example "INV-{YYYY}-{seq:5}".`);
    f.start = Math.max(0, Math.floor(Number(raw.start) || 1));
    if (raw.restart != null) {
      if (raw.restart !== 'yearly' && raw.restart !== 'never') throw new Error(`Field "${id}": restart is "yearly" or "never".`);
      f.restart = raw.restart;
    }
  }
  if (raw.compute != null && raw.compute !== '' && type !== 'autonumber') {
    f.compute = String(raw.compute);
    try {
      compiled(f.compute);
    } catch (e) {
      throw new Error(`Field "${id}": ${e instanceof FormulaError ? e.message : 'the formula cannot be read.'}`);
    }
  }
  if (raw.rollup != null && type !== 'autonumber' && !f.compute) {
    const r = raw.rollup;
    // Pack YAML writes from: "<module>.<entity>"; the saved (already clean) form keeps module and entity.
    const [a, b] = r?.from ? String(r.from).split('.') : r?.entity ? (r.module ? [r.module, r.entity] : [r.entity]) : [];
    const agg = AGGS.includes(r?.agg) ? (r.agg as Agg) : r?.field ? 'sum' : 'count';
    if (!a) throw new Error(`Field "${id}": a summary needs from (the list it reads) and, unless it reads the whole list, link (its link field).`);
    if (agg !== 'count' && !slug(r?.field)) throw new Error(`Field "${id}": a ${agg} summary needs the field to ${agg === 'sum' ? 'add up' : 'read'}.`);
    if (!['number', 'money', 'date', 'boolean'].includes(type)) throw new Error(`Field "${id}": a summary is a number, money or date field.`);
    f.rollup = { ...(b ? { module: slug(a), entity: slug(b) } : { entity: slug(a) }), ...(slug(r.link || '') ? { link: slug(r.link) } : {}), agg, ...(r.field ? { field: slug(r.field) } : {}), where: toConds(r.where) };
  }
  if (type === 'select' || type === 'multiselect' || type === 'status') {
    const opts = Array.isArray(raw.options) ? raw.options : [];
    f.options = opts
      .map((o: any) => (typeof o === 'string' ? { id: slug(o), en: o } : { id: slug(o.id ?? o.en), en: String(o.en ?? o.id), ...(o.ar ? { ar: String(o.ar) } : {}), ...(o.tone ? { tone: o.tone } : {}) }))
      .filter((o: FieldOption) => o.id);
  }
  return f;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** A field's limits as the pack writes them, checked here so a mistaken limit stops the pack, not every save (issue 755). */
function limitsOf(raw: any, f: FieldDef) {
  const where = `Field "${f.id}"`;
  for (const k of ['min', 'max'] as const) {
    if (raw[k] == null || raw[k] === '') continue;
    if (f.type === 'number' || f.type === 'money') {
      const n = Number(raw[k]);
      if (!Number.isFinite(n)) throw new Error(`${where}: ${k} must be a number.`);
      f[k] = n;
    } else if (f.type === 'date') {
      const v = String(raw[k]).trim();
      if (v !== 'today' && !(DAY.test(v) && new Date(`${v}T00:00:00Z`).toISOString().startsWith(v))) throw new Error(`${where}: ${k} must be a day (YYYY-MM-DD) or today.`);
      f[k] = v;
    } else throw new Error(`${where}: ${k} is for number, money and date fields.`);
  }
  if (typeof f.min === 'number' && typeof f.max === 'number' && f.min > f.max) throw new Error(`${where}: min (${f.min}) is more than max (${f.max}).`);
  if (typeof f.min === 'string' && typeof f.max === 'string' && f.min !== 'today' && f.max !== 'today' && f.min > f.max) throw new Error(`${where}: min (${f.min}) is after max (${f.max}).`);
  if (raw.maxLength != null && raw.maxLength !== '') {
    const n = Number(raw.maxLength);
    if (!['text', 'longtext', 'email', 'phone', 'url'].includes(f.type)) throw new Error(`${where}: maxLength is for text fields.`);
    if (!Number.isInteger(n) || n < 1) throw new Error(`${where}: maxLength must be a whole number of characters.`);
    f.maxLength = n;
  }
  if (raw.after != null && raw.after !== '') {
    if (f.type !== 'date') throw new Error(`${where}: after is for date fields.`);
    f.after = slug(raw.after);
  }
}

/** The field that drives the board and the status stepper, if the entity has one. */
export function detectStatusField(e: { statusField?: string; fields: FieldDef[]; views?: ViewDef[] }): string | undefined {
  const has = (id?: string) => !!id && e.fields.some((f) => f.id === id && f.options?.length);
  if (has(e.statusField)) return e.statusField;
  const typed = e.fields.find((f) => f.type === 'status' && f.options?.length);
  if (typed) return typed.id;
  if (has('status')) return 'status';
  const board = e.views?.find((v) => v.type === 'board' && has(v.groupBy));
  return board?.groupBy;
}

function normEntity(raw: any, moduleClass: DataClass): EntityDef {
  const id = slug(raw?.id);
  if (!id) throw new Error('Every entity needs an id.');
  const fields: FieldDef[] = (Array.isArray(raw.fields) ? raw.fields : []).map(normField);
  const seen = new Set<string>();
  for (const f of fields) {
    if (seen.has(f.id)) throw new Error(`Field "${f.id}" appears twice in ${id}.`);
    seen.add(f.id);
  }
  for (const f of fields) {
    const other = f.after ? fields.find((x) => x.id === f.after) : undefined;
    if (f.after && (!other || other.type !== 'date' || other.id === f.id)) throw new Error(`Field "${f.id}": after names "${f.after}", which is not another date field of ${id}.`);
  }
  if (!fields.length) throw new Error(`Entity "${id}" has no fields.`);
  const views: ViewDef[] = (Array.isArray(raw.views) ? raw.views : []).map((v: any, i: number) => ({
    id: slug(v.id || `view_${i + 1}`),
    type: ['table', 'board', 'form', 'detail', 'dashboard'].includes(v.type) ? v.type : 'table',
    label: bi(v.label, v.id || 'View'),
    ...(Array.isArray(v.columns) ? { columns: v.columns.map(slug).filter((c: string) => seen.has(c)) } : {}),
    ...(v.groupBy ? { groupBy: slug(v.groupBy) } : {}),
    ...(Array.isArray(v.fields) ? { fields: v.fields.map(slug).filter((c: string) => seen.has(c)) } : {}),
    ...(v.default ? { default: true } : {}),
    ...(v.type === 'dashboard' ? { dashboard: normalizeDashboard(v.dashboard ?? v) } : {}),
  }));
  const titleField = seen.has(slug(raw.titleField)) ? slug(raw.titleField) : fields.find((f) => f.type === 'text')?.id || fields[0].id;
  const subRaw = raw.subtitleField && typeof raw.subtitleField === 'object' ? raw.subtitleField : { en: raw.subtitleField };
  const subtitleField = subRaw.en && seen.has(slug(subRaw.en)) ? slug(subRaw.en) : undefined;
  const subAr = subRaw.ar ? slug(subRaw.ar) : subtitleField ? `${subtitleField}_ar` : '';
  const subtitleFieldAr = subtitleField && subAr && subAr !== subtitleField && seen.has(subAr) ? subAr : undefined;
  const classification = CLASSES.includes(raw.classification) ? raw.classification : moduleClass;
  const ent: EntityDef = {
    id,
    label: bi(raw.label, id),
    plural: bi(raw.plural || raw.label, id),
    ...(raw.icon ? { icon: String(raw.icon) } : {}),
    titleField,
    ...(subtitleField ? { subtitleField } : {}),
    ...(subtitleFieldAr ? { subtitleFieldAr } : {}),
    ...(Array.isArray(raw.keywords) && raw.keywords.length ? { keywords: raw.keywords.map((k: any) => String(k).toLowerCase().trim()).filter(Boolean) } : {}),
    ...(raw.contact && typeof raw.contact === 'object'
      ? { contact: { ...(raw.contact.email && seen.has(slug(raw.contact.email)) ? { email: slug(raw.contact.email) } : {}), ...(raw.contact.name && seen.has(slug(raw.contact.name)) ? { name: slug(raw.contact.name) } : {}) } }
      : {}),
    classification,
    acl: Array.isArray(raw.acl) && raw.acl.length ? raw.acl.map(String) : null,
    fields,
    views,
    events: Array.isArray(raw.events) ? raw.events.map(String) : ['created', 'updated'],
    ...(typeof raw.outside === 'boolean' ? { outside: raw.outside } : {}),
  };
  // related: { sort: total_score, order: desc, show: total_score, rank: true } ranks bids on an opportunity.
  if (raw.related && typeof raw.related === 'object') {
    const sort = raw.related.sort && seen.has(slug(raw.related.sort)) ? slug(raw.related.sort) : undefined;
    const show = raw.related.show && seen.has(slug(raw.related.show)) ? slug(raw.related.show) : undefined;
    ent.related = { ...(sort ? { sort } : {}), order: raw.related.order === 'desc' ? 'desc' : 'asc', ...(show ? { show } : {}), ...(raw.related.rank === true && sort ? { rank: true } : {}) };
  }
  // documents: [{ id: tax_invoice, title, template: tax-invoice, layout: bilingual, when: [...] }]
  if (Array.isArray(raw.documents) && raw.documents.length) {
    const docs: DocumentDef[] = [];
    for (const d of raw.documents) {
      const did = slug(d?.id);
      if (!did) throw new Error(`Every document on ${id} needs an id.`);
      if (docs.some((x) => x.id === did)) throw new Error(`Document "${did}" appears twice on ${id}.`);
      const template = String(d.template || '').trim();
      if (!template) throw new Error(`Document "${did}" on ${id} needs a template from the library.`);
      const number = d.number ? slug(d.number) : undefined;
      if (number && !seen.has(number)) throw new Error(`Document "${did}" on ${id} prints the number from "${number}", which is not a field.`);
      docs.push({
        id: did,
        title: bi(d.title, did),
        template,
        layout: d.layout === 'en' || d.layout === 'ar' ? d.layout : 'bilingual',
        ...(number ? { number } : {}),
        ...(Array.isArray(d.when) && d.when.length ? { when: d.when } : {}),
      });
    }
    ent.documents = docs;
  }
  // freeze: { status: [closed] } keeps a closed period's figures as they were when it closed.
  const freeze = toConds(raw.freeze);
  if (freeze.length) {
    const bad = freeze.find((c) => !seen.has(c.field));
    if (bad) throw new Error(`${id} freezes its figures on "${bad.field}", which is not a field.`);
    ent.freeze = freeze;
  }
  // tables: [{ id: invoices, from: finance.invoice, link: investor, where: {...}, sort: due_date, columns: [...], totals: [amount] }]
  if (Array.isArray(raw.tables) && raw.tables.length) {
    const tables: TableDef[] = [];
    for (const t of raw.tables) {
      const tid = slug(t?.id);
      if (!tid) throw new Error(`Every table on ${id} needs an id.`);
      if (tables.some((x) => x.id === tid)) throw new Error(`Table "${tid}" appears twice on ${id}.`);
      const [a, b] = t.from ? String(t.from).split('.') : t.entity ? (t.module ? [t.module, t.entity] : [t.entity]) : [];
      if (!a || !slug(t.link)) throw new Error(`Table "${tid}" on ${id} needs from (the list that links here) and link (its link field).`);
      const columns = (Array.isArray(t.columns) ? t.columns : []).map((c: any) => slug(String(c))).filter(Boolean);
      if (!columns.length) throw new Error(`Table "${tid}" on ${id} needs at least one column.`);
      const totals = (Array.isArray(t.totals) ? t.totals : []).map((c: any) => slug(String(c))).filter(Boolean);
      const bad = totals.find((c: string) => !columns.includes(c));
      if (bad) throw new Error(`Table "${tid}" on ${id} totals "${bad}", which is not one of its columns.`);
      tables.push({
        id: tid,
        ...(b ? { module: slug(a), entity: slug(b) } : { entity: slug(a) }),
        link: slug(t.link),
        where: toConds(t.where),
        ...(t.sort ? { sort: slug(t.sort) } : {}),
        order: t.order === 'desc' ? 'desc' : 'asc',
        columns,
        ...(totals.length ? { totals } : {}),
        limit: Math.min(Math.max(Number(t.limit) || 50, 1), 500),
        ...(t.empty ? { empty: bi(t.empty, 'None.') } : {}),
      });
    }
    ent.tables = tables;
  }
  const sf = detectStatusField({ statusField: slug(raw.statusField || ''), fields, views });
  if (sf) ent.statusField = sf;
  // flow: { start: [draft], moves: { draft: [issued], written_off: [] } }
  if (raw.flow && typeof raw.flow === 'object') {
    if (!sf) throw new Error(`${id} has a flow but no status field.`);
    const known = new Set((fields.find((f) => f.id === sf)?.options || []).map((o) => o.id));
    const list = (v: any, at: string) => {
      const ids = (Array.isArray(v) ? v : []).map((x: any) => slug(String(x)));
      const bad = ids.find((x: string) => !known.has(x));
      if (bad) throw new Error(`${id} flow ${at}: "${bad}" is not a status.`);
      return ids;
    };
    const moves: Record<string, string[]> = {};
    for (const [from, to] of Object.entries<any>(raw.flow.moves || {})) moves[list([from], 'moves')[0]] = list(to, `moves.${from}`);
    const locks = (Array.isArray(raw.flow.locks) ? raw.flow.locks : []).map((l: any, i: number) => {
      const when = toConds(l?.when);
      const bad = when.find((c) => !seen.has(c.field));
      if (bad) throw new Error(`${id} flow locks[${i}]: "${bad.field}" is not a field.`);
      return { to: list(l?.to, `locks[${i}]`), when };
    });
    ent.flow = { ...(raw.flow.start ? { start: list(raw.flow.start, 'start') } : {}), moves, ...(locks.length ? { locks } : {}) };
  }
  // merge: { match: [emirates_id, trade_licence_no], by: [group:licensing] }
  if (raw.merge && typeof raw.merge === 'object') {
    const match = (Array.isArray(raw.merge.match) ? raw.merge.match : []).map((x: any) => slug(String(x)));
    if (!match.length) throw new Error(`${id} merge: name the fields that show two records are the same (match).`);
    const bad = match.find((x: string) => !seen.has(x));
    if (bad) throw new Error(`${id} merge: "${bad}" is not a field.`);
    ent.merge = { match, by: principalList(raw.merge.by, `${id} merge by`) };
  }
  // Every entity gets a table; entities with states also get a board.
  if (!views.some((v) => v.type === 'table'))
    views.unshift({ id: 'all', type: 'table', label: { en: `All ${ent.plural.en.toLowerCase()}`, ar: ent.plural.ar ? `جميع ${ent.plural.ar}` : undefined } as Bi, columns: fields.slice(0, 5).map((f) => f.id) });
  if (sf && !views.some((v) => v.type === 'board')) views.push({ id: 'board', type: 'board', label: { en: 'Board', ar: 'لوحة' }, groupBy: sf });
  for (const v of views) if (v.type === 'table' && !v.columns?.length) v.columns = fields.slice(0, 5).map((f) => f.id);
  return ent;
}

/** Validates and fills defaults. Throws an Error with a plain sentence when the manifest cannot work. */
export function normalizeManifest(raw: any, opts: { category?: ModuleCategory } = {}): Manifest {
  if (!raw || typeof raw !== 'object') throw new Error('The manifest is empty.');
  const id = slug(raw.id);
  if (!id || !/^[a-z]/.test(id)) throw new Error('The module needs an id that starts with a letter.');
  const moduleClass: DataClass = CLASSES.includes(raw.classification) ? raw.classification : 'internal';
  const entities: EntityDef[] = (Array.isArray(raw.entities) ? raw.entities : []).map((e: any) => normEntity(e, moduleClass));
  if (!entities.length) throw new Error('The module needs at least one entity.');
  const ids = new Set(entities.map((e) => e.id));
  for (const e of entities)
    for (const f of e.fields) {
      if (f.type !== 'ref') continue;
      if (f.module === id) delete f.module;
      // Links to another app are checked when records are saved (that app may be installed later).
      if (f.module && f.entity) continue;
      if (!f.entity || !ids.has(f.entity)) {
        // A reference to an entity this module does not have becomes plain text.
        f.type = 'text';
        delete f.entity;
        delete f.module;
      }
    }
  const category: ModuleCategory = opts.category || (['core', 'industry', 'addon', 'custom', 'template'].includes(raw.category) ? raw.category : 'addon');
  const tools: ActionDef[] = (Array.isArray(raw.tools) ? raw.tools : [])
    .map((t: any) => ({
      id: slug(t.id),
      entity: slug(t.entity || entities[0].id),
      risk: (RISKS.includes(t.risk) ? t.risk : 'write') as Risk,
      title: bi(t.title, t.id),
      ...(t.description ? { description: bi(t.description) } : {}),
      ...(t.alwaysApprove ? { alwaysApprove: true } : {}),
    }))
    .filter((t: ActionDef) => t.id && ids.has(t.entity));
  return {
    id,
    version: String(raw.version || '1.0.0'),
    name: bi(raw.name, id),
    ...(raw.description ? { description: bi(raw.description) } : {}),
    icon: String(raw.icon || 'blocks'),
    category,
    ...(raw.section ? { section: bi(raw.section) } : {}),
    entities,
    tools,
  };
}

// ---- helpers shared by tools, search, routines and the API -----------------------------------

export const pick = (v: Bi | undefined, lang: 'en' | 'ar' = 'en') => (v ? (lang === 'ar' ? v.ar || v.en : v.en || v.ar || '') : '');

export function getEntity(m: Manifest, entityId: string) {
  return m.entities.find((e) => e.id === entityId);
}
export function getField(e: EntityDef, fieldId: string) {
  return e.fields.find((f) => f.id === fieldId);
}
export function optionOf(f: FieldDef | undefined, value: any) {
  return f?.options?.find((o) => o.id === value);
}

// Arabic names for the currencies a client is likely to use; anything else keeps its code.
const CURRENCY_AR: Record<string, string> = { AED: 'درهم', SAR: 'ريال سعودي', QAR: 'ريال قطري', OMR: 'ريال عماني', KWD: 'دينار كويتي', BHD: 'دينار بحريني', USD: 'دولار أمريكي', EUR: 'يورو', GBP: 'جنيه إسترليني' };

/** An amount as text: "AED 28,350" in English, "28,350 درهم" in Arabic (Latin digits, as UAE government letters write them). */
export function moneyText(v: number, lang: 'en' | 'ar' = 'en', currency = 'AED', twoDecimals = false) {
  const n = Number(v).toLocaleString('en-US', twoDecimals ? { minimumFractionDigits: 2, maximumFractionDigits: 2 } : { maximumFractionDigits: 2 });
  return lang === 'ar' ? `${n} ${CURRENCY_AR[currency] || currency}` : `${currency} ${n}`;
}

/** A value as plain text, for agent tool output, search subtitles and routine sentences. */
export function formatValue(f: FieldDef | undefined, v: any, lang: 'en' | 'ar' = 'en', names?: (id: string) => string | undefined): string {
  if (v == null || v === '') return '';
  if (!f) return typeof v === 'object' ? JSON.stringify(v) : String(v);
  switch (f.type) {
    case 'boolean':
      return v ? (lang === 'ar' ? 'نعم' : 'Yes') : lang === 'ar' ? 'لا' : 'No';
    case 'select':
    case 'status': {
      const o = optionOf(f, v);
      return o ? (lang === 'ar' ? o.ar || o.en : o.en) : String(v);
    }
    case 'multiselect':
      return (Array.isArray(v) ? v : [v]).map((x) => formatValue({ ...f, type: 'select' }, x, lang)).join(', ');
    case 'money':
      return moneyText(Number(v), lang, f.currency || 'AED');
    case 'number':
      return Number(v).toLocaleString('en-US');
    case 'user':
    case 'person':
      return names?.(String(v)) || String(v);
    case 'ref':
      return names?.(String(v)) || String(v);
    case 'file':
      return typeof v === 'object' ? v.name || 'file' : String(v);
    case 'date':
      return String(v).slice(0, 10);
    default:
      return typeof v === 'object' ? JSON.stringify(v) : String(v);
  }
}

/** JSON Schema for one field, used to describe agent tool parameters. */
export function fieldSchema(f: FieldDef): any {
  const description = f.label.en + (f.help ? ` — ${f.help.en}` : '');
  switch (f.type) {
    case 'number':
    case 'money':
      return { type: 'number', description: f.type === 'money' ? `${description} (${f.currency || 'AED'})` : description };
    case 'boolean':
      return { type: 'boolean', description };
    case 'select':
    case 'status': {
      // The enum already lists the ids; spell out only labels that say more than the id (saves tokens every turn).
      const same = (o: { id: string; en: string }) => o.id.replace(/[_-]+/g, ' ').toLowerCase() === o.en.toLowerCase();
      const meaning = (f.options || []).filter((o) => !same(o)).map((o) => `${o.id} = ${o.en}`);
      return { type: 'string', enum: (f.options || []).map((o) => o.id), description: meaning.length ? `${description}. ${meaning.join('; ')}` : description };
    }
    case 'multiselect':
      return { type: 'array', items: { type: 'string', enum: (f.options || []).map((o) => o.id) }, description };
    case 'date':
      return { type: 'string', description: `${description} (YYYY-MM-DD)` };
    case 'datetime':
      return { type: 'string', description: `${description} (ISO 8601)` };
    case 'user':
    case 'person':
      return { type: 'string', description: `${description} (user id)` };
    case 'ref':
      return { type: 'string', description: `${description} (record id or reference of the linked ${f.module ? `${f.module} ` : ''}${f.entity})` };
    default:
      return { type: 'string', description };
  }
}
