// Pack parameters: the figures a rule depends on that the client changes without a new release (a
// longest licence term, a late-fee rate). pack.yaml declares them; formulas read them with param('id').
//   parameters:
//     - { id: licence_max_years, label: { en: …, ar: … }, type: number, value: 3, min: 1, max: 10,
//         unit: years, editors: [group:licensing], refresh: { status: [submitted, under_review] } }
// Only the named editors change a value, always with a basis; the change goes to the ledger and the
// records that read it are worked out again (only those matching `refresh`, so closed cases keep theirs).
import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { Hono } from 'hono';
import { requireUser, type AppEnv } from './auth.ts';
import { config } from './config.ts';
import { all, getSetting, setSetting } from './db.ts';
import { record as ledger } from './ledger.ts';
import { publish } from './events.ts';
import { updateRecord } from './records.ts';
import type { User } from './policy.ts';
import { setParamResolver, setParamScope, type Value } from './modules/compute.ts';
import { toConds, matches, type Cond } from './modules/dashboard-def.ts';
import { principalList, type Bi } from './modules/manifest.ts';
import { installedModules, isOneOf, personName, principalNames } from './modules/registry.ts';
import { recalculateLinked } from './modules/derive.ts';

export interface ParamDef {
  id: string;
  label: Bi;
  help?: Bi;
  type: 'number' | 'text' | 'boolean';
  value: Value;
  min?: number;
  max?: number;
  unit?: Bi;
  editors: string[];
  refresh: Cond[];
}
interface Change {
  value: Value;
  from: Value;
  by: string;
  at: string;
  basis: string;
}

export class ParamError extends Error {
  constructor(public status: number, en: string, public ar: string) {
    super(en);
  }
}

const bi = (v: any, fallback: string): Bi => (v && typeof v === 'object' ? { en: String(v.en ?? fallback), ...(v.ar ? { ar: String(v.ar) } : {}) } : { en: String(v ?? fallback) });

/** Reads pack.yaml's parameters block; a malformed entry stops the pack loading with a plain message. */
export function parseParameters(raw: any): ParamDef[] {
  const seen = new Set<string>();
  return (Array.isArray(raw) ? raw : []).map((p: any, i: number) => {
    const id = String(p?.id ?? '').trim();
    if (!/^[a-z][a-z0-9_]*$/.test(id)) throw new Error(`parameters[${i}] needs an id in lower_snake_case.`);
    if (seen.has(id)) throw new Error(`Parameter "${id}" is declared twice.`);
    seen.add(id);
    const type = (['number', 'text', 'boolean'].includes(p.type) ? p.type : 'number') as ParamDef['type'];
    const def: ParamDef = { id, label: bi(p.label, id), type, value: null, editors: principalList(p.editors, `Parameter "${id}" editors`), refresh: toConds(p.refresh) };
    if (p.help) def.help = bi(p.help, '');
    if (p.unit) def.unit = bi(p.unit, '');
    if (type === 'number') {
      if (p.min != null) def.min = Number(p.min);
      if (p.max != null) def.max = Number(p.max);
    }
    const err = valueError(def, p.value);
    if (err) throw new Error(`Parameter "${id}": ${err.en}`);
    def.value = cast(def, p.value);
    return def;
  });
}

const cast = (d: ParamDef, v: any): Value => (d.type === 'number' ? Number(v) : d.type === 'boolean' ? v === true || v === 'true' : String(v ?? ''));
function valueError(d: ParamDef, v: any): { en: string; ar: string } | null {
  if (v == null || v === '') return { en: 'a value is required.', ar: 'القيمة مطلوبة.' };
  if (d.type === 'number') {
    const n = Number(v);
    if (!Number.isFinite(n)) return { en: 'the value must be a number.', ar: 'يجب أن تكون القيمة رقمًا.' };
    if (d.min != null && n < d.min) return { en: `the value must be at least ${d.min}.`, ar: `يجب ألا تقل القيمة عن ${d.min}.` };
    if (d.max != null && n > d.max) return { en: `the value must be at most ${d.max}.`, ar: `يجب ألا تزيد القيمة على ${d.max}.` };
  }
  if (d.type === 'boolean' && ![true, false, 'true', 'false'].includes(v)) return { en: 'the value must be yes or no.', ar: 'يجب أن تكون القيمة نعم أو لا.' };
  return null;
}

let defs: ParamDef[] | null = null;
export function parameterDefs(): ParamDef[] {
  if (defs) return defs;
  const f = path.join(config.packDir, 'pack.yaml');
  const raw = fs.existsSync(f) ? YAML.parse(fs.readFileSync(f, 'utf8'))?.parameters : null;
  return (defs = parseParameters(raw));
}
export const resetParameters = () => {
  defs = null;
};

const changeOf = (id: string) => getSetting<Change | null>(`param.${id}`, null);
export function paramValue(id: string): Value {
  const d = parameterDefs().find((x) => x.id === id);
  if (!d) return null;
  const c = changeOf(id);
  return c ? c.value : d.value;
}
setParamResolver(paramValue);
setParamScope((id, data) => {
  const d = parameterDefs().find((x) => x.id === id);
  return !d || !d.refresh.length || matches(data, d.refresh);
});

const reads = (src: string | undefined, id: string) => !!src && new RegExp(`\\bparam\\(\\s*['"]${id}['"]\\s*\\)`).test(src);
/** Where a parameter is used: the calculated fields that read it. */
function usedBy(id: string) {
  const out: { module: string; entity: string; field: string; label: Bi; entityLabel: Bi }[] = [];
  for (const m of installedModules())
    for (const e of m.manifest.entities) for (const f of e.fields) if (reads(f.compute, id)) out.push({ module: m.id, entity: e.id, field: f.id, label: f.label, entityLabel: e.label });
  return out;
}

export function parameterView(user: User, d: ParamDef) {
  const c = changeOf(d.id);
  return {
    id: d.id,
    label: d.label,
    help: d.help ?? null,
    type: d.type,
    unit: d.unit ?? null,
    min: d.min ?? null,
    max: d.max ?? null,
    value: c ? c.value : d.value,
    default: d.value,
    canEdit: isOneOf(user, d.editors),
    editors: { en: principalNames(d.editors, 'en'), ar: principalNames(d.editors, 'ar') },
    lastChange: c ? { ...c, byName: { en: personName(c.by, 'en') || c.by, ar: personName(c.by, 'ar') || c.by } } : null,
    usedBy: usedBy(d.id),
  };
}

/** Changes a parameter: named editors only, with a basis. Returns how many records were worked out again. */
export function setParameter(user: User, id: string, value: any, basis: string) {
  const d = parameterDefs().find((x) => x.id === id);
  if (!d) throw new ParamError(404, 'No such parameter.', 'لا يوجد مُعامل بهذا الاسم.');
  if (!isOneOf(user, d.editors)) throw new ParamError(403, `Only ${principalNames(d.editors, 'en')} may change ${d.label.en}.`, `لا يغيّر «${d.label.ar || d.label.en}» إلا ${principalNames(d.editors, 'ar')}.`);
  const why = String(basis ?? '').trim();
  if (why.length < 5) throw new ParamError(400, 'Give the basis for the change (a decision, circular or memo).', 'اذكر سند التغيير (قرار أو تعميم أو مذكرة).');
  const err = valueError(d, value);
  if (err) throw new ParamError(400, `${d.label.en}: ${err.en}`, `${d.label.ar || d.label.en}: ${err.ar}`);
  const from = paramValue(id);
  const to = cast(d, value);
  if (from === to) return { parameter: parameterView(user, d), recalculated: 0 };
  setSetting(`param.${id}`, { value: to, from, by: user.id, at: new Date().toISOString(), basis: why } satisfies Change);
  const note = `${d.label.en}: ${from} → ${to} (${why})`;
  let recalculated = 0;
  for (const u of usedBy(id)) {
    for (const r of all<any>('SELECT id, data_json FROM records WHERE module = ? AND entity = ?', u.module, u.entity)) {
      if (d.refresh.length && !matches(JSON.parse(r.data_json || '{}'), d.refresh)) continue;
      const { diff } = updateRecord(r.id, {}, { by: user.id, byType: 'user', silent: true, note });
      if (Object.keys(diff).length) recalculated++;
    }
  }
  if (recalculated) for (let pass = 0; pass < 4 && recalculateLinked() > 0; pass++);
  ledger({ actor: user.id, actorType: 'user', action: 'parameter.changed', subject: `param:${id}`, summary: `${user.name} changed ${d.label.en} from ${from} to ${to}: ${why}`, data: { id, from, to, basis: why, recalculated } });
  publish('global', 'parameter.changed', { id, from, to });
  return { parameter: parameterView(user, d), recalculated };
}

export const parametersRouter = new Hono<AppEnv>();
parametersRouter.use('*', requireUser);
parametersRouter.get('/', (c) => c.json({ parameters: parameterDefs().map((d) => parameterView(c.get('user'), d)) }));
parametersRouter.patch('/:id', async (c) => {
  const b = (await c.req.json().catch(() => ({}))) as any;
  try {
    return c.json(setParameter(c.get('user'), c.req.param('id'), b?.value, b?.basis));
  } catch (e) {
    if (e instanceof ParamError) return c.json({ error: e.message, ar: e.ar }, e.status as any);
    throw e;
  }
});
