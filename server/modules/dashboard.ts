// Dashboard views: totals, ratios and simple charts over an app's records, declared in the manifest
// (views[].type = dashboard). Every number is computed from records the viewer may see, and each
// card and bar can open the matching list. The agent reads the same figures through a tool.
import type { User } from '../policy.ts';
import { canSee } from '../policy.ts';
import { listRecords, type RecordRow } from '../records.ts';
import { localToday } from './compute.ts';
import { cmp, DAY, dayOf, empty, matches, type Agg, type Cond, type DashboardDef, type Measure } from './dashboard-def.ts';
import { formatValue, getField, optionOf, toneOf, type Bi, type EntityDef, type FieldDef, type Manifest } from './manifest.ts';

export * from './dashboard-def.ts';

function aggregate(rows: RecordRow[], agg: Agg, field?: string) {
  if (agg === 'count' || !field) return rows.length;
  const xs = rows.map((r) => Number(r.data[field])).filter((n) => Number.isFinite(n));
  if (!xs.length) return 0;
  if (agg === 'sum') return xs.reduce((a, b) => a + b, 0);
  if (agg === 'avg') return xs.reduce((a, b) => a + b, 0) / xs.length;
  return agg === 'min' ? Math.min(...xs) : Math.max(...xs);
}

export interface Source {
  module: string;
  entity: EntityDef;
}
type Resolve = (from: string | undefined) => Source | undefined;

/** List filters for the matching table, when the conditions are simple choices (eq / in). */
function linkFor(src: Source, where: Cond[] = []) {
  const q = new URLSearchParams();
  for (const c of where) {
    const f = getField(src.entity, c.field);
    if (!f || !['select', 'status', 'user', 'boolean'].includes(f.type) || !['eq', 'in'].includes(c.op)) continue;
    const vals = Array.isArray(c.value) ? c.value : [c.value];
    if (c.field === src.entity.statusField) q.set('status', vals.join(','));
    else if (vals.length === 1) q.set(`f.${c.field}`, String(vals[0]));
  }
  const qs = q.toString();
  return `/apps/${src.module}/${src.entity.id}?view=table${qs ? `&${qs}` : ''}`;
}

export function computeDashboard(user: User, def: DashboardDef, resolve: Resolve) {
  const cache = new Map<string, RecordRow[]>();
  const rowsOf = (src: Source) => {
    const key = `${src.module}.${src.entity.id}`;
    if (!cache.has(key)) cache.set(key, canSee(user, src.entity.classification, src.entity.acl) ? listRecords(user, { module: src.module, entity: src.entity.id, limit: 20000 }) : []);
    return cache.get(key)!;
  };
  const currencyOf = (src: Source, field?: string) => (field ? getField(src.entity, field)?.currency : undefined);
  const measureOf = (m: Measure) => {
    const src = resolve(m.from);
    if (!src) return { value: 0, src: undefined, rows: [] as RecordRow[] };
    const rows = rowsOf(src).filter((r) => matches(r.data, m.where));
    return { value: aggregate(rows, m.agg, m.field), src, rows };
  };
  const cards = def.cards.map((c) => {
    if (c.ratio) {
      const n = measureOf(c.ratio.num), d = measureOf(c.ratio.den);
      return { id: c.id, label: c.label, hint: c.hint || null, format: 'percent', value: d.value ? n.value / d.value : null, tone: c.tone || null, link: null, currency: null };
    }
    const x = measureOf(c);
    const f = x.src && c.field ? getField(x.src.entity, c.field) : undefined;
    const format = c.format || (f?.type === 'money' ? 'money' : 'number');
    return { id: c.id, label: c.label, hint: c.hint || null, format, value: x.value, count: x.rows.length, tone: c.tone || null, link: x.src ? linkFor(x.src, c.where) : null, currency: format === 'money' ? currencyOf(x.src!, c.field) || 'AED' : null };
  });
  const charts = def.charts.map((c) => {
    const x = measureOf({ ...c, agg: 'count' });
    const src = x.src;
    const base = { id: c.id, label: c.label, type: c.type, format: c.format || (src && c.field && getField(src.entity, c.field)?.type === 'money' ? 'money' : 'number'), currency: src ? currencyOf(src, c.field) || null : null };
    if (!src) return { ...base, series: [] };
    const val = (rows: RecordRow[]) => aggregate(rows, c.agg, c.field);
    if (c.type === 'top') {
      const sf = c.sort || c.field || src.entity.titleField;
      const rows = [...x.rows].sort((a, b) => cmp(b.data[sf], a.data[sf]) || 0).slice(0, c.limit || 5);
      const cols = (c.columns || []).map((id) => getField(src.entity, id)).filter(Boolean) as FieldDef[];
      return { ...base, columns: cols.map((f) => ({ id: f.id, label: f.label, type: f.type, currency: f.currency || null })), rows: rows.map((r) => ({ id: r.id, title: r.title, data: Object.fromEntries(cols.map((f) => [f.id, r.data[f.id] ?? null])), status: r.status })), series: [] };
    }
    if (c.type === 'months') {
      const df = c.date || src.entity.fields.find((f) => f.type === 'date')?.id || '';
      const n = c.months || 12;
      const now = new Date(dayOf(localToday()));
      const keys: string[] = [];
      for (let i = n - 1; i >= 0; i--) {
        const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1));
        keys.push(d.toISOString().slice(0, 7));
      }
      const by = new Map<string, RecordRow[]>(keys.map((k) => [k, []]));
      for (const r of x.rows) {
        const k = String(r.data[df] || '').slice(0, 7);
        if (by.has(k)) by.get(k)!.push(r);
      }
      const label = (k: string) => {
        const d = new Date(`${k}-01T00:00:00Z`);
        return { en: d.toLocaleString('en-GB', { month: 'short', year: '2-digit', timeZone: 'UTC' }), ar: d.toLocaleString('ar-AE-u-nu-latn', { month: 'short', year: '2-digit', timeZone: 'UTC' }) };
      };
      return { ...base, series: keys.map((k) => ({ key: k, label: label(k), value: val(by.get(k)!), count: by.get(k)!.length })) };
    }
    if (c.type === 'buckets') {
      const bf = c.groupBy || '';
      const f = getField(src.entity, bf);
      const bands = c.bands?.length ? c.bands : [0, 30, 60, 90];
      const today = dayOf(localToday());
      const metric = (r: RecordRow) => {
        const v = r.data[bf];
        if (empty(v)) return null;
        if (f?.type === 'date' || (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v))) return Math.round((today - dayOf(String(v))) / DAY);
        const n = Number(v);
        return Number.isFinite(n) ? n : null;
      };
      const groups: { key: string; label: Bi; rows: RecordRow[]; tone: string }[] = [];
      const tones = ['ok', 'info', 'attention', 'attention', 'danger', 'danger'];
      bands.forEach((b, i) => {
        const lo = i === 0 ? null : bands[i - 1];
        const label = i === 0 ? (b <= 0 ? { en: 'Not yet due', ar: 'لم يحن موعده' } : { en: `Up to ${b}`, ar: `حتى ${b}` }) : { en: `${lo! + 1}–${b}`, ar: `${lo! + 1}–${b}` };
        groups.push({ key: `b${i}`, label, rows: [], tone: tones[Math.min(i, tones.length - 1)] });
      });
      groups.push({ key: `b${bands.length}`, label: { en: `${bands[bands.length - 1]}+`, ar: `أكثر من ${bands[bands.length - 1]}` }, rows: [], tone: 'danger' });
      for (const r of x.rows) {
        const m = metric(r);
        if (m == null) continue;
        let i = bands.findIndex((b) => m <= b);
        if (i < 0) i = bands.length;
        groups[i].rows.push(r);
      }
      return { ...base, unit: f?.type === 'date' ? 'days' : null, series: groups.map((g) => ({ key: g.key, label: g.label, value: val(g.rows), count: g.rows.length, tone: g.tone })) };
    }
    // bars: one bar per choice (options keep their order) or per linked record / person.
    const gf = getField(src.entity, c.groupBy || src.entity.statusField || '');
    const by = new Map<string, RecordRow[]>();
    for (const r of x.rows) {
      const raw = gf ? r.data[gf.id] : null;
      for (const k of Array.isArray(raw) ? raw : [raw ?? '']) {
        if (!by.has(String(k))) by.set(String(k), []);
        by.get(String(k))!.push(r);
      }
    }
    const order = gf?.options?.map((o) => o.id) || [...by.keys()].sort();
    const keys = [...order.filter((k) => by.has(k)), ...[...by.keys()].filter((k) => !order.includes(k))];
    const series = keys.map((k) => {
      const o = optionOf(gf, k);
      const label = o ? { en: o.en, ar: o.ar || o.en } : { en: k ? formatValue(gf, k, 'en') : 'Not set', ar: k ? formatValue(gf, k, 'ar') : 'غير محدد' };
      return { key: k, label, value: val(by.get(k)!), count: by.get(k)!.length, tone: o ? toneOf(o.id, o.tone) : 'neutral', link: gf && ['select', 'status'].includes(gf.type) && k ? linkFor(src, [{ field: gf.id, op: 'eq', value: k }]) : null };
    });
    if (!gf?.options) series.sort((a, b) => b.value - a.value);
    return { ...base, series: series.slice(0, 12) };
  });
  return { cards, charts, at: new Date().toISOString() };
}

/** The figures as short text for the agent (one line per card, a few lines per chart). */
export function dashboardText(d: ReturnType<typeof computeDashboard>) {
  const fmt = (v: any, format: string, currency?: string | null) =>
    v == null ? '—' : format === 'percent' ? `${(v * 100).toFixed(1)}%` : format === 'money' ? `${currency || 'AED'} ${Number(v).toLocaleString('en-US', { maximumFractionDigits: 0 })}` : Number(v).toLocaleString('en-US', { maximumFractionDigits: 1 });
  const lines = d.cards.map((c: any) => `${c.label.en}: ${fmt(c.value, c.format, c.currency)}${c.count != null && c.format !== 'number' ? ` (${c.count} records)` : ''}`);
  for (const c of d.charts as any[]) {
    if (c.type === 'top') lines.push(`${c.label.en}: ${c.rows.map((r: any) => r.title).join(', ') || 'none'}`);
    else lines.push(`${c.label.en}: ${c.series.map((s: any) => `${s.label.en} ${fmt(s.value, c.format, c.currency)}`).join('; ') || 'no data'}`);
  }
  return lines.join('\n');
}

/** Resolver for "<entity>" / "<module>.<entity>" against the installed apps. */
export function sourceResolver(m: Manifest, defaultEntity: string, manifestFor: (id: string) => Manifest | undefined): Resolve {
  return (from) => {
    const [a, b] = String(from || defaultEntity).split('.');
    const mod = b ? manifestFor(a) : m;
    const ent = mod?.entities.find((e) => e.id === (b || a));
    return mod && ent ? { module: mod.id, entity: ent } : undefined;
  };
}
