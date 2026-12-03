// Tables of linked records inside letters and documents: {{table.<id>}} prints, say, an investor's
// invoices on a statement of account. Rows are the records the reader may see, values read as on screen,
// and number columns can carry a total row. The output is a markdown table, which documents render.
import { all } from '../db.ts';
import { canSee, type User } from '../policy.ts';
import type { RecordRow } from '../records.ts';
import { entityFor, namer } from './registry.ts';
import { formatValue, getField, moneyText, type EntityDef, type TableDef } from './manifest.ts';
import { cmp, matches, type Cond } from './dashboard-def.ts';

type Lang = 'en' | 'ar';
const P = (s: string | null, fb: any) => {
  try {
    return s ? JSON.parse(s) : fb;
  } catch {
    return fb;
  }
};

// A pipe or a line break inside a cell would break the table.
const cell = (s: string) => String(s ?? '').replace(/\|/g, '\\|').replace(/\s*\n\s*/g, ' ');

/** The rows a table prints for this record, sorted and filtered, before the limit. */
export function tableRows(def: TableDef, rec: RecordRow, viewer: User | null) {
  const module = def.module || rec.module;
  // "{{field}}" reads this record; an empty one drops the condition (a statement "from" no date is the full history).
  const where: Cond[] = def.where.flatMap((c) => {
    const ref = typeof c.value === 'string' ? /^\{\{\s*([a-z0-9_]+)\s*\}\}$/.exec(c.value)?.[1] : null;
    if (!ref) return [c];
    const v = rec.data[ref];
    return v == null || v === '' ? [] : [{ ...c, value: v }];
  });
  const rows = all<any>('SELECT id, title, data_json, classification, acl_json, created_at FROM records WHERE module = ? AND entity = ? AND json_extract(data_json, ?) = ?', module, def.entity, `$.${def.link}`, rec.id)
    .map((r) => ({ id: r.id as string, title: r.title as string, data: P(r.data_json, {}) as Record<string, any>, classification: r.classification, acl: P(r.acl_json, null), created: r.created_at as string }))
    .filter((r) => (!viewer || canSee(viewer, r.classification, r.acl)) && matches(r.data, where));
  const key = def.sort;
  rows.sort((a, b) => {
    const x = key ? a.data[key] : a.created, y = key ? b.data[key] : b.created;
    const d = cmp(x, y);
    const n = Number.isNaN(d) ? String(x ?? '').localeCompare(String(y ?? '')) : d;
    return def.order === 'desc' ? -n : n;
  });
  return rows;
}

/** The table as markdown in one language. */
export function renderTable(def: TableDef, rec: RecordRow, lang: Lang, viewer: User | null) {
  const other = entityFor(def.module || rec.module, def.entity);
  const rows = tableRows(def, rec, viewer);
  if (!rows.length) return (lang === 'ar' && def.empty?.ar) || def.empty?.en || (lang === 'ar' ? 'لا يوجد.' : 'None.');
  const names = namer(lang);
  const fields = def.columns.map((c) => (c === 'title' ? undefined : other ? getField(other, c) : undefined));
  const head = def.columns.map((c, i) => (c === 'title' ? (lang === 'ar' ? other?.label.ar || 'المرجع' : other?.label.en || 'Reference') : (lang === 'ar' && fields[i]?.label.ar) || fields[i]?.label.en || c));
  const shown = rows.slice(0, def.limit);
  const lines = [`| ${head.map(cell).join(' | ')} |`, `|${def.columns.map(() => ' --- ').join('|')}|`];
  for (const r of shown) lines.push(`| ${def.columns.map((c, i) => cell(c === 'title' ? r.title : formatValue(fields[i], r.data[c], lang, names))).join(' | ')} |`);
  if (def.totals?.length) {
    // Totals cover every matching row, not only the printed ones, so a long statement still adds up.
    const sums = def.columns.map((c, i) => {
      if (!def.totals!.includes(c)) return '';
      const s = rows.reduce((a, r) => a + (Number(r.data[c]) || 0), 0);
      const f = fields[i];
      return f?.type === 'money' ? moneyText(s, lang, f.currency || 'AED') : s.toLocaleString('en-US');
    });
    if (!sums[0]) sums[0] = lang === 'ar' ? '**المجموع**' : '**Total**';
    lines.push(`| ${sums.map((v, i) => (i && v ? `**${cell(v)}**` : v)).join(' | ')} |`);
  }
  if (rows.length > shown.length) lines.push('', lang === 'ar' ? `يُعرض أحدث ${shown.length} من ${rows.length}.` : `Showing ${shown.length} of ${rows.length}.`);
  return lines.join('\n');
}

/**
 * Adds {{table.<id>}} to letter variables. They are getters, so a table is only read when the template
 * prints it.
 */
export function addTableVars(out: Record<string, any>, rec: RecordRow, ent: EntityDef | undefined, lang: Lang, viewer: User | null) {
  for (const t of ent?.tables || []) {
    let cached: string | undefined;
    Object.defineProperty(out, `table.${t.id}`, { enumerable: false, configurable: true, get: () => (cached ??= renderTable(t, rec, lang, viewer)) });
  }
  return out;
}
