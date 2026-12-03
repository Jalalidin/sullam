// Dashboard definitions and record conditions. Pure (no records, no server state), so the web app and
// the import/review engines can share them; the figures themselves are computed in dashboard.ts.
import { localToday } from './compute.ts';
import type { Bi } from './manifest.ts';

export type Agg = 'count' | 'sum' | 'avg' | 'min' | 'max';
export interface Cond {
  field: string;
  op: 'eq' | 'neq' | 'in' | 'not_in' | 'empty' | 'not_empty' | 'gt' | 'gte' | 'lt' | 'lte';
  value?: any;
}
export interface Measure {
  from?: string; // "<entity>" or "<module>.<entity>"; default: the view's entity
  agg: Agg;
  field?: string;
  where?: Cond[];
}
export interface CardDef extends Measure {
  id: string;
  label: Bi;
  hint?: Bi;
  format?: 'number' | 'money' | 'percent';
  tone?: string;
  ratio?: { num: Measure; den: Measure };
}
export interface ChartDef extends Measure {
  id: string;
  label: Bi;
  type: 'bars' | 'months' | 'buckets' | 'top';
  groupBy?: string; // bars
  date?: string; // months
  months?: number;
  bands?: number[]; // buckets: upper bounds in days or units
  value?: string; // buckets/months/bars: the field summed (agg sum) — alias of field
  sort?: string; // top
  limit?: number; // top
  columns?: string[]; // top
  format?: 'number' | 'money' | 'percent';
}
export interface DashboardDef {
  cards: CardDef[];
  charts: ChartDef[];
}

export const AGGS: Agg[] = ['count', 'sum', 'avg', 'min', 'max'];
export const COND_OPS = ['eq', 'neq', 'in', 'not_in', 'empty', 'not_empty', 'gt', 'gte', 'lt', 'lte'];
export const CHART_TYPES = ['bars', 'months', 'buckets', 'top'];

const bi = (v: any, fb = ''): Bi => (v == null ? { en: fb } : typeof v === 'string' ? { en: v } : { en: String(v.en ?? fb), ...(v.ar ? { ar: String(v.ar) } : {}) });
/** Conditions as a list [{field, op, value}] or a map {field: value | [values]}. */
// A list of {field, op, value}, one such condition on its own, or a map {field: value | [values]}.
export const toConds = (w: any): Cond[] =>
  (Array.isArray(w) ? w : w && typeof w === 'object' && typeof w.field === 'string' && 'op' in w ? [w] : w && typeof w === 'object' ? Object.entries(w).map(([field, value]) => (Array.isArray(value) ? { field, op: 'in', value } : { field, op: 'eq', value })) : [])
    .map((c: any) => ({ field: String(c.field), op: COND_OPS.includes(c.op) ? c.op : 'eq', ...(c.value !== undefined ? { value: c.value } : {}) }))
    .filter((c: Cond) => c.field);
const measure = (m: any): Measure => ({ ...(m?.from ? { from: String(m.from) } : {}), agg: AGGS.includes(m?.agg) ? m.agg : m?.field || m?.value ? 'sum' : 'count', ...(m?.field || m?.value ? { field: String(m.field || m.value) } : {}), where: toConds(m?.where) });

/** Clean dashboard definition from a manifest view (lenient: unknown keys are dropped). */
export function normalizeDashboard(v: any): DashboardDef {
  const cards: CardDef[] = (Array.isArray(v?.cards) ? v.cards : []).map((c: any, i: number) => ({
    id: String(c.id || `card_${i + 1}`),
    label: bi(c.label, c.id || 'Total'),
    ...(c.hint ? { hint: bi(c.hint) } : {}),
    ...measure(c),
    ...(c.format ? { format: c.format } : {}),
    ...(c.tone ? { tone: String(c.tone) } : {}),
    ...(c.ratio ? { ratio: { num: measure(c.ratio.num), den: measure(c.ratio.den) }, format: c.format || 'percent' } : {}),
  }));
  const charts: ChartDef[] = (Array.isArray(v?.charts) ? v.charts : []).map((c: any, i: number) => ({
    id: String(c.id || `chart_${i + 1}`),
    label: bi(c.label, c.id || 'Chart'),
    type: CHART_TYPES.includes(c.type) ? c.type : c.date ? 'months' : c.bands ? 'buckets' : c.sort ? 'top' : 'bars',
    ...measure(c),
    ...(c.groupBy ? { groupBy: String(c.groupBy) } : {}),
    ...(c.date ? { date: String(c.date) } : {}),
    ...(c.months ? { months: Math.max(1, Math.min(36, Number(c.months) || 12)) } : {}),
    ...(Array.isArray(c.bands) ? { bands: c.bands.map(Number).filter(Number.isFinite).sort((a: number, b: number) => a - b) } : {}),
    ...(c.sort ? { sort: String(c.sort), limit: Math.max(1, Math.min(20, Number(c.limit) || 5)) } : {}),
    ...(Array.isArray(c.columns) ? { columns: c.columns.map(String) } : {}),
    ...(c.format ? { format: c.format } : {}),
  }));
  return { cards, charts };
}

// ---- conditions ------------------------------------------------------------------------------------
export const DAY = 86_400_000;
export const dayOf = (s: string) => Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10));
/** "today", "today+30", "today-3" or a literal. */
function resolveValue(v: any) {
  const m = typeof v === 'string' ? /^today(?:([+-])(\d+))?$/.exec(v.trim()) : null;
  if (!m) return v;
  const t = dayOf(localToday()) + (m[1] === '-' ? -1 : 1) * Number(m[2] || 0) * DAY;
  return new Date(t).toISOString().slice(0, 10);
}
export const empty = (v: any) => v == null || v === '' || (Array.isArray(v) && !v.length);
export function cmp(a: any, b: any) {
  const da = typeof a === 'string' && /^\d{4}-\d{2}-\d{2}/.test(a);
  const db = typeof b === 'string' && /^\d{4}-\d{2}-\d{2}/.test(b);
  if (da && db) return dayOf(a) - dayOf(b);
  const x = Number(a), y = Number(b);
  return Number.isFinite(x) && Number.isFinite(y) ? x - y : NaN;
}
export function matches(data: Record<string, any>, list: Cond[] = []) {
  return list.every((c) => {
    const v = data[c.field];
    const want = Array.isArray(c.value) ? c.value.map(resolveValue) : resolveValue(c.value);
    switch (c.op) {
      case 'eq':
        return typeof want === 'boolean' ? !!v === want : String(v ?? '') === String(want ?? '');
      case 'neq':
        return typeof want === 'boolean' ? !!v !== want : String(v ?? '') !== String(want ?? '');
      case 'in':
        return (Array.isArray(want) ? want : String(want).split(',')).map((x: any) => String(x).trim()).includes(String(v ?? ''));
      case 'not_in':
        return !(Array.isArray(want) ? want : String(want).split(',')).map((x: any) => String(x).trim()).includes(String(v ?? ''));
      case 'empty':
        return empty(v) || v === false;
      case 'not_empty':
        return !empty(v) && v !== false;
      default: {
        if (empty(v)) return false;
        const d = cmp(v, want);
        if (Number.isNaN(d)) return false;
        return c.op === 'gt' ? d > 0 : c.op === 'gte' ? d >= 0 : c.op === 'lt' ? d < 0 : d <= 0;
      }
    }
  });
}
