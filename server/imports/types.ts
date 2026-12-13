// Import definitions from the pack's imports/ folder: how to read a file (bank statement, register
// export, price list), how to sort its lines and how to match each line to an existing record.
// See docs/PACK_FORMAT.md ("Imports").
import type { Bi } from '../modules/manifest.ts';
import { toConds, type Cond } from '../modules/dashboard-def.ts';

export type ColumnType = 'text' | 'number' | 'date' | 'datetime';
/** The decimal sign a file's numbers use; the other one separates thousands. */
export type Decimal = '.' | ',';
export const COLUMN_TYPES: ColumnType[] = ['text', 'number', 'date', 'datetime'];
/** Values the status field on an imported line takes. */
export const LINE_STATUSES = ['matched', 'matched_by_hand', 'unmatched', 'skipped'] as const;
export type LineStatus = (typeof LINE_STATUSES)[number];

export interface ColumnDef {
  from: string[]; // header names that hold this field (first found wins)
  type: ColumnType;
  date_format?: string; // e.g. DD/MM/YYYY HH:mm
}
export interface Pattern {
  field: string;
  re: RegExp;
  source: string;
}
export interface ClassifyRule extends Pattern {
  type: string;
  label?: Bi;
  when: Cond[];
}
export interface MatchRule {
  id: string;
  label?: Bi;
  when: Cond[];
  status?: 'skipped';
  reason?: Bi; // why lines of this kind are skipped
  find?: { module: string; entity: string; where: Record<string, string> };
  link?: string; // ref field on the line that points at the record found
  then: { set: Record<string, any> }[]; // changes made to the record found
  suggest: string[]; // fields that make a record worth suggesting when nothing matches exactly
  hint: Record<string, string>; // extra values used only to rank suggestions, e.g. investor_name: "{{sender}}"
  note?: Bi; // written to the record found, with {{placeholders}} from the line
}
export interface ImportDef {
  id: string;
  name: Bi;
  description?: Bi;
  module: string;
  entity: string;
  format: 'auto' | 'csv' | 'xlsx';
  header: string[]; // the header row is the first row that has all of these
  columns: Record<string, ColumnDef>;
  dateFormat: string;
  decimal: Decimal; // "." (1,234.50) or "," (1.234,50); default "."
  skip: Pattern[];
  classify: ClassifyRule[];
  typeField?: string;
  statusField?: string;
  noteField?: string; // text field on the line that says why it matched or not
  batchField?: string; // text field on the line that holds the file name
  unique?: string; // field that identifies a line; repeats are not imported again
  amount?: string; // field shown as the line's amount in previews (e.g. deposit)
  preview: string[];
  match: MatchRule[];
  roles?: string[]; // who may import; default anyone who can add lines
  runWorkflows: boolean; // run_workflows: true when the lines are new work; default false, they are past records
  sample?: string; // a file in the pack (e.g. demo/files/statement.csv) offered as "Use the sample file"
}

const bi = (v: any, fb = ''): Bi => (v == null ? { en: fb } : typeof v === 'string' ? { en: v } : { en: String(v.en ?? fb), ...(v.ar ? { ar: String(v.ar) } : {}) });
const biOpt = (v: any): Bi | undefined => (v == null ? undefined : bi(v));
const target = (s: any, fallbackModule: string) => {
  const parts = String(s || '').split('.');
  return parts.length > 1 ? { module: parts[0], entity: parts.slice(1).join('.') } : { module: fallbackModule, entity: parts[0] };
};
function regex(src: any, where: string): RegExp {
  try {
    return new RegExp(String(src), 'i');
  } catch (e) {
    throw new Error(`${where}: the pattern does not work (${(e as Error).message}).`);
  }
}

/** A clean definition from YAML. Throws with a plain message when something is unusable. */
export function normalizeImport(raw: any): ImportDef {
  if (!raw?.id) throw new Error('an import needs an id');
  if (!raw.target) throw new Error(`import “${raw.id}” needs a target (<app>.<list>)`);
  const t = target(raw.target, '');
  if (!t.module) throw new Error(`import “${raw.id}”: target must be <app>.<list>`);
  const columns: Record<string, ColumnDef> = {};
  for (const [field, c] of Object.entries<any>(raw.columns || {})) {
    const from = typeof c === 'string' ? [c] : Array.isArray(c?.from) ? c.from.map(String) : [String(c?.from ?? field)];
    const type = COLUMN_TYPES.includes(c?.type) ? c.type : 'text';
    columns[field] = { from, type, ...(c?.date_format ? { date_format: String(c.date_format) } : {}) };
  }
  if (!Object.keys(columns).length) throw new Error(`import “${raw.id}” has no columns`);
  const pat = (p: any, where: string): Pattern => ({ field: String(p.field || 'description'), re: regex(p.pattern, where), source: String(p.pattern) });
  const cls = raw.classify || {};
  const rules = Array.isArray(cls) ? cls : cls.rules || [];
  return {
    id: String(raw.id),
    name: bi(raw.name, raw.id),
    description: biOpt(raw.description),
    module: t.module,
    entity: t.entity,
    format: ['csv', 'xlsx'].includes(raw.format) ? raw.format : 'auto',
    header: (raw.header?.find || []).map(String),
    columns,
    dateFormat: String(raw.date_format || 'DD/MM/YYYY'),
    decimal: String(raw.decimal ?? '.').trim() === ',' ? ',' : '.',
    skip: (raw.skip || []).map((s: any, i: number) => pat(s, `import “${raw.id}” skip ${i + 1}`)),
    classify: rules.map((r: any, i: number) => ({ ...pat(r, `import “${raw.id}” classify ${r.type || i + 1}`), type: String(r.type), label: biOpt(r.label), when: toConds(r.when) })),
    typeField: cls.field || raw.type_field || undefined,
    statusField: raw.status_field || undefined,
    noteField: raw.note_field || undefined,
    batchField: raw.batch_field || undefined,
    unique: raw.unique || undefined,
    amount: raw.amount || undefined,
    preview: Array.isArray(raw.preview) ? raw.preview.map(String) : Object.keys(columns).slice(0, 4),
    match: (raw.match || []).map((m: any, i: number) => {
      const find = m.find ? { ...target(m.find.entity, t.module), where: Object.fromEntries(Object.entries(m.find.where || {}).map(([k, v]) => [k, String(v)])) } : undefined;
      return {
        id: String(m.id || `rule_${i + 1}`),
        label: biOpt(m.label),
        when: toConds(m.when),
        ...(m.status === 'skipped' ? { status: 'skipped' as const, reason: biOpt(m.reason) } : {}),
        ...(find ? { find } : {}),
        ...(m.link ? { link: String(m.link) } : {}),
        then: (m.then || []).filter((x: any) => x?.set).map((x: any) => ({ set: { ...x.set } })),
        // suggest: a list of find.where fields, or a map whose values are templates used only for ranking
        suggest: Array.isArray(m.suggest) ? m.suggest.map(String) : m.suggest && typeof m.suggest === 'object' ? Object.keys(m.suggest) : find ? Object.keys(find.where) : [],
        hint: m.suggest && typeof m.suggest === 'object' && !Array.isArray(m.suggest) ? Object.fromEntries(Object.entries<any>(m.suggest).filter(([, v]) => typeof v === 'string' && v.trim()).map(([k, v]) => [k, String(v)])) : {},
        note: biOpt(m.note),
      };
    }),
    runWorkflows: raw.run_workflows === true,
    ...(Array.isArray(raw.roles) && raw.roles.length ? { roles: raw.roles.map(String) } : {}),
    ...(raw.sample ? { sample: String(raw.sample) } : {}),
  };
}
