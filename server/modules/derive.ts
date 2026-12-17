// Calculated fields and reference numbers, applied on every record write (records.ts setDeriver).
// A formula can read a linked record's fields ("contract.rate"); when that record changes, the
// records that read it are recalculated and the change is kept in their history. A summary field
// (rollup) reads the records that link to it ("an opportunity's bids"); when one of them is added,
// changed or removed, the record it links to is recalculated the same way.
import { all, getSetting, setSetting } from '../db.ts';
import { getRecord, setDeriver, updateRecord, type RecordRow } from '../records.ts';
import { compiled, evaluate, heldParam, localToday, type Value } from './compute.ts';
import { TIME_ZONE } from '../resident/when.ts';
import { cmp, matches, type Cond } from './dashboard-def.ts';
import { getEntity, NUMBER_TOKEN, numberFieldTokens, type EntityDef, type FieldDef, type Manifest, type RollupDef } from './manifest.ts';

let manifests: () => Manifest[] = () => [];

// Reference numbers use the office clock (issue 743). A record made at 01:30 on 1 January is numbered in
// the new year when that clock is Asia/Dubai, even if the process clock is UTC.
const YEAR_TOKENS = ['YYYY', 'YY', 'HYYYY'];

function dayParts(d: Date): Record<string, string> {
  const g = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(d).map((p) => [p.type, p.value]));
  const hijri = new Intl.DateTimeFormat('en-u-ca-islamic-umalqura-nu-latn', { timeZone: TIME_ZONE, year: 'numeric' }).formatToParts(d).find((p) => p.type === 'year')?.value || '';
  return { YYYY: g.year, YY: g.year.slice(2), MM: g.month, DD: g.day, HYYYY: hijri };
}

/** A field's value as it goes into a number: its text, trimmed, at most 40 characters. */
const fieldText = (v: unknown) => (v == null ? '' : String(v).trim().slice(0, 40));

/**
 * "INV-{YYYY}-{seq:5}" → "INV-2026-00042". {YYYY}, {YY}, {MM} and {DD} are the day on the office clock, {HYYYY} its
 * Umm al-Qura year, and {name} the value in `fields` (the record's own fields the pattern reads). Any other
 * {name} stays as written.
 */
export function renderNumber(format: string, seq: number, d = new Date(), fields: Record<string, string> = {}) {
  const day = dayParts(d);
  return format.replace(NUMBER_TOKEN, (all, name: string, w?: string) =>
    name === 'seq' ? String(seq).padStart(Number(w) || 0, '0') : !w && Object.hasOwn(day, name) ? day[name] : !w && Object.hasOwn(fields, name) ? fields[name] : all,
  );
}

/** A pattern for numbers made from `format`: tokens in `fixed` must have that value, other date tokens any. */
function numberPattern(format: string, fixed: Record<string, string>) {
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const width: Record<string, number> = { YYYY: 4, HYYYY: 4, YY: 2, MM: 2, DD: 2 };
  let src = '';
  let at = 0;
  for (const m of format.matchAll(NUMBER_TOKEN)) {
    src += esc(format.slice(at, m.index));
    at = m.index! + m[0].length;
    const name = m[1];
    if (name === 'seq') src += '(\\d+)';
    else if (m[2]) src += esc(m[0]);
    else if (Object.hasOwn(fixed, name)) src += esc(fixed[name]);
    else if (width[name]) src += `\\d{${width[name]}}`;
    else src += esc(m[0]);
  }
  return new RegExp(`^${src + esc(format.slice(at))}$`);
}

/** The highest number already given for this pattern: in records still here, and in the counter (so a deleted record's is not reused). */
function highest(key: string, re: RegExp, module: string, entity: string, f: FieldDef) {
  let max = Number(getSetting(key, 0)) || 0;
  for (const r of all<any>('SELECT json_extract(data_json, ?) AS v FROM records WHERE module = ? AND entity = ?', `$.${f.id}`, module, entity)) {
    const m = r.v != null ? re.exec(String(r.v)) : null;
    if (m) max = Math.max(max, Number(m[1]));
  }
  return max;
}

/**
 * Next number for an autonumber field: never reuses one, and continues after imported values. A pattern with
 * a year ({YYYY}, {YY} or {HYYYY}) starts again each year unless the field says `restart: never`, and a
 * pattern that reads a field ("{dept}/{YYYY}/{seq:4}") keeps one sequence for each value of it.
 */
export function nextNumber(module: string, entity: string, f: FieldDef, data: Record<string, any> = {}, at = new Date()) {
  const format = f.format || '{seq:6}';
  const ids = new Set((entityOf(module, entity)?.fields || []).map((x) => x.id));
  const day = dayParts(at);
  const fields: Record<string, string> = {};
  for (const n of numberFieldTokens(format)) if (ids.has(n)) fields[n] = fieldText(data[n]);
  const yearly = f.restart !== 'never' && [...format.matchAll(NUMBER_TOKEN)].some((m) => YEAR_TOKENS.includes(m[1]) && !m[2]);
  const fixed: Record<string, string> = { ...fields };
  if (yearly) for (const n of YEAR_TOKENS) if (format.includes(`{${n}}`)) fixed[n] = day[n];
  // One counter for each year and field value. A pattern with neither keeps the single counter it always had.
  const legacy = `autonumber:${module}.${entity}.${f.id}`;
  const scope = Object.keys(fixed)
    .sort()
    .map((n) => `${n}=${fixed[n]}`)
    .join('|');
  const key = scope ? `${legacy}|${scope}` : legacy;
  let max = highest(key, numberPattern(format, fixed), module, entity, f);
  // Before #743 one counter ran on across years. The first number after the upgrade carries it on when the
  // highest number given so far is from this year, so a number given and then deleted is not given again.
  if (yearly && getSetting(key) == null && getSetting(legacy) != null) {
    const anyYear = numberPattern(format, fields);
    let top: { n: number; v: string } | undefined;
    for (const r of all<any>('SELECT json_extract(data_json, ?) AS v FROM records WHERE module = ? AND entity = ?', `$.${f.id}`, module, entity)) {
      const m = r.v != null ? anyYear.exec(String(r.v)) : null;
      if (m && (!top || Number(m[1]) > top.n)) top = { n: Number(m[1]), v: String(r.v) };
    }
    if (top && numberPattern(format, fixed).test(top.v)) max = Math.max(max, Number(getSetting(legacy, 0)) || 0);
  }
  const n = Math.max(max + 1, f.start ?? 1);
  setSetting(key, n);
  return renderNumber(format, n, at, fields);
}

function entityOf(module: string, entity: string): EntityDef | undefined {
  const m = manifests().find((x) => x.id === module);
  return m ? getEntity(m, entity) : undefined;
}

function cast(f: FieldDef, v: Value): any {
  if (v == null) return null;
  switch (f.type) {
    case 'money':
      return typeof v === 'number' && Number.isFinite(v) ? Math.round((v + Number.EPSILON) * 100) / 100 : null;
    case 'number':
      return typeof v === 'number' && Number.isFinite(v) ? Math.round((v + Number.EPSILON) * 1e6) / 1e6 : null;
    case 'date':
      return typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : null;
    case 'boolean':
      return !!v;
    default:
      return String(v);
  }
}

/** The records in another list that link to `id` through the summary's link field (all of them without a link). */
function linkedRows(module: string, r: RollupDef, id: string): Record<string, any>[] {
  const rows = r.link
    ? all<any>('SELECT data_json FROM records WHERE module = ? AND entity = ? AND json_extract(data_json, ?) = ?', r.module || module, r.entity, `$.${r.link}`, id)
    : all<any>('SELECT data_json FROM records WHERE module = ? AND entity = ?', r.module || module, r.entity);
  return rows.map((x) => {
    try {
      return JSON.parse(x.data_json) || {};
    } catch {
      return {};
    }
  });
}

/** count / sum / avg / min / max over the linked records that pass `where` ("{{field}}" = this record's field). */
export function rollupValue(module: string, r: RollupDef, id: string | undefined, self: Record<string, any>): Value {
  const where: Cond[] = r.where.map((c) => {
    const fill = (v: any) => (typeof v === 'string' ? (/^\{\{\s*([a-z0-9_]+)\s*\}\}$/.exec(v)?.[1] ?? null) : null);
    const ref = Array.isArray(c.value) ? null : fill(c.value);
    return ref ? { ...c, value: self[ref] ?? null } : c;
  });
  const rows = id || !r.link ? linkedRows(module, r, id || '').filter((d) => matches(d, where)) : [];
  if (r.agg === 'count') return rows.length;
  const vals = rows.map((d) => d[r.field!]).filter((v) => v != null && v !== '');
  if (r.agg === 'sum' || r.agg === 'avg') {
    const nums = vals.map(Number).filter(Number.isFinite);
    const sum = nums.reduce((a, b) => a + b, 0);
    return r.agg === 'sum' ? sum : nums.length ? sum / nums.length : null;
  }
  if (!vals.length) return null;
  return vals.reduce((best, v) => {
    const d = cmp(v, best);
    return Number.isNaN(d) ? best : (r.agg === 'max' ? d > 0 : d < 0) ? v : best;
  });
}

/** Fills reference numbers (new records only) and recalculates every formula and summary, in field order. */
export function derive(module: string, entity: string, input: Record<string, any>, creating: boolean, id?: string) {
  const e = entityOf(module, entity);
  if (!e || !e.fields.some((f) => f.compute || f.rollup || f.type === 'autonumber')) return input;
  const data = { ...input };
  // A frozen record (a closed period) keeps the figures it had when it closed. One created already
  // frozen (history brought in) keeps the figures it brings and works out only the missing ones.
  const frozen = !!e.freeze?.length && matches(data, e.freeze);
  if (frozen && !creating) return data;
  if (creating) for (const f of e.fields) if (f.type === 'autonumber' && (data[f.id] == null || data[f.id] === '')) data[f.id] = nextNumber(module, entity, f, data);
  const linked = new Map<string, RecordRow | undefined>();
  const look = (path: string[]): Value | undefined => {
    let rec: Record<string, any> = data;
    let ent: EntityDef | undefined = e;
    for (let i = 0; i < path.length - 1; i++) {
      const f = ent?.fields.find((x) => x.id === path[i]);
      const id = rec[path[i]];
      if (!f || f.type !== 'ref' || !id) return null;
      if (!linked.has(id)) linked.set(id, getRecord(String(id)));
      const r = linked.get(id);
      if (!r) return null;
      rec = r.data;
      ent = entityOf(r.module, r.entity);
    }
    const v = rec[path[path.length - 1]];
    return v === undefined ? null : (v as Value);
  };
  for (const f of e.fields) {
    if (!f.compute && !f.rollup) continue;
    if (frozen && data[f.id] != null && data[f.id] !== '') continue;
    if (!creating && f.compute && data[f.id] != null && data[f.id] !== '' && heldParam(f.compute, data)) continue;
    try {
      data[f.id] = f.rollup ? cast(f, rollupValue(module, f.rollup, id, data)) : cast(f, evaluate(compiled(f.compute!), look));
    } catch {
      data[f.id] = null;
    }
  }
  return data;
}

/** The summary fields anywhere that read records of this list: [module, entity, field]. */
function rollupsReading(module: string, entity: string) {
  const out: { module: string; entity: string; f: FieldDef }[] = [];
  for (const m of manifests())
    for (const e of m.entities) for (const f of e.fields) if (f.rollup && (f.rollup.module || m.id) === module && f.rollup.entity === entity) out.push({ module: m.id, entity: e.id, f });
  return out;
}

// A whole-list summary (a period's unposted memos) stays live while this many records or fewer hold it;
// a longer list is recalculated when each record is saved and overnight, not on every write.
const LIVE_WHOLE_LIST = 50;

let refreshing = 0;
/** After a linked record is added, changed or removed, recalculates the records whose summaries read it. */
function refreshRollups(rec: RecordRow, changed: string[], before: Record<string, any> | null, gone: boolean) {
  if (refreshing > 4) return;
  const parents = new Set<string>();
  for (const { module, entity, f } of rollupsReading(rec.module, rec.entity)) {
    const r = f.rollup!;
    const reads = new Set([...(r.link ? [r.link] : []), ...(r.field ? [r.field] : []), ...r.where.map((c) => c.field)]);
    if (!gone && before && !changed.some((k) => reads.has(k))) continue;
    if (!r.link) {
      // Frozen holders (a closed period) keep their figures, so only the open ones are recalculated.
      const e = entityOf(module, entity);
      const rows = all<any>('SELECT id, data_json FROM records WHERE module = ? AND entity = ? ORDER BY updated_at DESC LIMIT ?', module, entity, LIVE_WHOLE_LIST + 1);
      if (rows.length > LIVE_WHOLE_LIST) continue;
      for (const row of rows) if (row.id !== rec.id && !(e?.freeze?.length && matches(JSON.parse(row.data_json || '{}'), e.freeze))) parents.add(row.id);
      continue;
    }
    for (const id of [rec.data[r.link], before?.[r.link]]) if (id && typeof id === 'string') parents.add(id);
  }
  if (!parents.size) return;
  refreshing++;
  try {
    for (const id of parents) {
      if (!getRecord(id)) continue;
      updateRecord(id, {}, { by: 'system', byType: 'system', note: `Recalculated after ${rec.title} ${gone ? 'was removed' : 'changed'}` });
    }
  } finally {
    refreshing--;
  }
}

/** After a record changes, recalculates records whose formulas read it through a link. */
function refreshDependents(rec: RecordRow, changed: string[], depth = 0) {
  if (depth > 2 || !changed.length) return;
  for (const m of manifests())
    for (const e of m.entities) {
      const viaFields = e.fields.filter((f) => f.type === 'ref' && f.entity === rec.entity && (f.module || m.id) === rec.module);
      if (!viaFields.length) continue;
      const reads = (via: string) => e.fields.some((f) => f.compute && new RegExp(`(^|[^A-Za-z0-9_.])${via}\\.(${changed.join('|')})\\b`).test(f.compute));
      for (const via of viaFields.filter((v) => reads(v.id))) {
        const rows = all<any>('SELECT id FROM records WHERE module = ? AND entity = ? AND json_extract(data_json, ?) = ?', m.id, e.id, `$.${via.id}`, rec.id);
        for (const r of rows) {
          const { record, diff } = updateRecord(r.id, {}, { by: 'system', byType: 'system', note: `Recalculated after ${rec.title} changed` });
          if (Object.keys(diff).length) refreshDependents(record, Object.keys(diff), depth + 1);
        }
      }
    }
}

/** Recalculates records whose formulas read linked records (after sample data, whose order is free). */
export function recalculateLinked(moduleId?: string) {
  let n = 0;
  for (const m of manifests()) {
    if (moduleId && m.id !== moduleId) continue;
    for (const e of m.entities) {
      if (!e.fields.some((f) => f.rollup || (f.compute && /[A-Za-z_]\.[A-Za-z_]/.test(f.compute)))) continue;
      for (const r of all<any>('SELECT id FROM records WHERE module = ? AND entity = ?', m.id, e.id)) {
        const { diff } = updateRecord(r.id, {}, { by: 'system', byType: 'system', silent: true, rewrite: true });
        if (Object.keys(diff).length) n++;
      }
    }
  }
  return n;
}

const READS_TODAY = /\btoday\s*\(/;
const REFRESHED = 'derive.refreshed_on';

/**
 * Formulas that read today() (days late, days to expiry) and summaries filtered by "today" go stale
 * overnight. This recalculates them in place, without a new version or events, then settles the
 * summaries that read them. Runs after midnight and before scheduled workflows on a new day.
 */
export function refreshDatedFormulas() {
  let n = 0;
  for (const m of manifests())
    for (const e of m.entities) {
      if (!e.fields.some((f) => f.compute && READS_TODAY.test(f.compute))) continue;
      for (const r of all<any>('SELECT id FROM records WHERE module = ? AND entity = ?', m.id, e.id)) {
        const { diff } = updateRecord(r.id, {}, { by: 'system', byType: 'system', silent: true, rewrite: true });
        if (Object.keys(diff).length) n++;
      }
    }
  for (let pass = 0; pass < 4 && recalculateLinked() > 0; pass++);
  setSetting(REFRESHED, localToday());
  return n;
}

/** Refreshes once per day: cheap to call before anything that reads dated figures. */
export function ensureDatedFormulasFresh() {
  if (getSetting<string>(REFRESHED, '') === localToday()) return 0;
  return refreshDatedFormulas();
}

/** Turns calculated fields on for the given apps (the registry passes its installed manifests). */
export function enableDerivedFields(list: () => Manifest[]) {
  manifests = list;
  setDeriver(derive, (rec, changed, before, gone) => {
    if (!gone) refreshDependents(rec, changed);
    refreshRollups(rec, changed, before ?? null, !!gone);
  });
}
