#!/usr/bin/env node
// Checks any client pack the way the server will read it: every file parses, the server's own
// readers accept each definition, and every cross-reference resolves (fields, lists, people, roles,
// library documents, connected systems, icons). The demo story itself is tested by check-pack.mjs.
// Usage: node scripts/lint-pack.mts [packDir …]   (default: packs/demo-municipal)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// The readers share modules with the store, which opens a database on import: give it a scratch one.
process.env.SULLAM_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'sullam-lint-'));
const { normalizeManifest, numberFieldTokens } = await import('../server/modules/manifest.ts');
const { matches } = await import('../server/modules/dashboard-def.ts');
const { formulaInputs, parseFormula } = await import('../server/modules/compute.ts');
const { normalizeImport } = await import('../server/imports/types.ts');
const { normalizeReview } = await import('../server/reviews/types.ts');
const { normalizeConnector, mergeConnectorParts } = await import('../server/connectors/types.ts');
const { mergeLibraryManifests } = await import('../server/seed/pack.ts');
const { STEP_TYPES } = await import('../server/routines/types.ts');
const { messageSection } = await import('../server/routines/templates.ts');
const { unknownPlaceholders } = await import('../server/documents/index.ts');
const { ROLE_INFO } = await import('../server/policy.ts');
const { parseParameters } = await import('../server/parameters.ts');
const { KINDS, MODES, ACTION_TYPES } = await import('../server/proactive/types.ts');

const ICONS = new Set([...fs.readFileSync(path.join(ROOT, 'web/ui/icon-set.ts'), 'utf8').matchAll(/^\s+'([a-z0-9-]+)': /gm)].map((m) => m[1]));
const hasArabic = (s: any) => /[\u0600-\u06FF]/.test(String(s || ''));
const bi = (o: any) => !!o && typeof o.en === 'string' && !!o.en.trim() && hasArabic(o.ar);
const walk = (dir: string): string[] => (fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)])) : []);
// JSON with object keys sorted, so two definitions compare by content rather than key order.
const stable = (v: any): string => JSON.stringify(v, (_k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => a.localeCompare(b))) : x));
const isDate = (s: any) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s));

let failed = 0;
for (const arg of process.argv.slice(2).length ? process.argv.slice(2) : ['packs/demo-municipal']) {
  const PACK = path.resolve(ROOT, arg);
  const errors: string[] = [];
  let checks = 0;
  const ok = (cond: any, msg: string) => {
    checks++;
    if (!cond) errors.push(msg);
    return !!cond;
  };
  const rel = (p: string) => path.relative(PACK, p);
  const files: Record<string, any> = {};
  for (const f of walk(PACK)) {
    const ext = path.extname(f);
    if (!['.yaml', '.yml', '.json', '.jsonl'].includes(ext)) continue;
    try {
      const text = fs.readFileSync(f, 'utf8');
      files[rel(f)] = ext === '.jsonl' ? text.split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l)) : ext === '.json' ? JSON.parse(text) : YAML.parse(text, { strict: true, uniqueKeys: true });
    } catch (e) {
      ok(false, `${rel(f)}: does not parse (${(e as Error).message})`);
    }
  }
  const under = (dir: string) => Object.entries(files).filter(([p]) => p.startsWith(dir + '/') && !p.slice(dir.length + 1).includes('/'));

  // ---- pack.yaml: tenant and people ----
  const pack = files['pack.yaml'] || {};
  // The working calendar behind "N working days" (server/calendar.ts).
  if (pack.calendar !== undefined && ok(pack.calendar && typeof pack.calendar === 'object', 'pack.yaml: calendar must be a map')) {
    const cal = pack.calendar;
    for (const k of Object.keys(cal)) ok(['weekend', 'holidays'].includes(k), `pack.yaml: calendar has an unknown key "${k}"`);
    ok(cal.weekend === undefined || (Array.isArray(cal.weekend) && cal.weekend.length < 7 && cal.weekend.every((d: any) => ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'].includes(String(d)))), 'pack.yaml: calendar.weekend lists days as sun … sat');
    for (const h of cal.holidays || []) {
      const d = String(h?.date ?? h);
      ok(/^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(d)), `pack.yaml: calendar holiday ${d} must be YYYY-MM-DD`);
      ok(typeof h !== 'object' || bi(h.name), `pack.yaml: calendar holiday ${d} needs a name in en and ar`);
    }
  }
  // The day the sample data was written for; its dates follow today from there (server/seed/demo-dates.ts).
  if (pack.demo !== undefined && ok(pack.demo && typeof pack.demo === 'object', 'pack.yaml: demo must be a map')) {
    for (const k of Object.keys(pack.demo)) ok(k === 'anchor', `pack.yaml: demo has an unknown key "${k}"`);
    const a = String(pack.demo.anchor ?? '');
    ok(/^\d{4}-\d{2}-\d{2}$/.test(a) && new Date(a + 'T00:00:00Z').toISOString().slice(0, 10) === a, `pack.yaml: demo.anchor ${a || '(missing)'} must be a real date, YYYY-MM-DD in quotes`);
  }
  ok(pack.id && bi({ en: pack.tenant?.name, ar: pack.tenant?.name_ar }), 'pack.yaml: needs id and tenant name / name_ar');
  const personas: any[] = pack.personas || [];
  const PEOPLE = new Set(personas.map((p) => p.id));
  const SERVICE = new Set(personas.filter((p) => (p.roles || []).includes('service')).map((p) => p.id));
  // A demonstration pack ships sample people. A pack for a real organisation ships none: the first
  // administrator is created on first run and adds everyone else.
  const sample = !!pack.demo || personas.length > 0;
  ok(PEOPLE.size === personas.length, 'pack.yaml: persona ids must be unique');
  ok(!pack.demo || personas.length > 0, 'pack.yaml: a demonstration pack needs at least one sample person');
  for (const p of personas) {
    ok(/^u_[a-z0-9_]+$/.test(p.id || ''), `pack.yaml: persona id ${p.id} must look like u_name`);
    ok(p.name && hasArabic(p.name_ar) && p.title && hasArabic(p.title_ar), `pack.yaml: ${p.id} needs name, name_ar, title, title_ar`);
    ok((p.roles || []).every((r: string) => r in ROLE_INFO), `pack.yaml: ${p.id} has an unknown role (${(p.roles || []).filter((r: string) => !(r in ROLE_INFO))})`);
    ok(['public', 'internal', 'confidential', 'secret'].includes(p.clearance), `pack.yaml: ${p.id} clearance`);
    ok(!(p.roles || []).includes('service') || p.roles.length === 1, `pack.yaml: ${p.id} is an integration account (service), so it cannot hold a person's role too`);
    ok(['en', 'ar'].includes(p.locale), `pack.yaml: ${p.id} locale must be en or ar`);
    ok(/^[^@\s]+@[a-z0-9.-]+\.example$/.test(p.email || ''), `pack.yaml: ${p.id} email must use a .example domain (fictional people only)`);
  }
  ok(!sample || personas.some((p) => (p.roles || []).includes('admin')), 'pack.yaml: someone needs the admin role');
  // Examples are what the client sees on Home and in the workflow builder: both languages, short enough to read.
  const ex = pack.examples;
  if (ex !== undefined && ok(ex && typeof ex === 'object' && !Array.isArray(ex), 'pack.yaml: examples must be a map')) {
    for (const k of Object.keys(ex)) ok(['ask', 'routines', 'routine_hint', 'step_prompt', 'reference'].includes(k), `pack.yaml: examples has an unknown key "${k}"`);
    for (const [i, q] of (ex.ask || []).entries()) ok(bi(q) && q.en.length <= 120, `pack.yaml: examples.ask[${i}] needs en and ar, at most 120 characters`);
    ok((ex.ask || []).length <= 6 && (ex.routines || []).length <= 6, 'pack.yaml: at most 6 examples.ask and 6 examples.routines are shown');
    for (const [i, r] of (ex.routines || []).entries()) ok(bi(r) && bi(r.short) && r.short.en.length <= 48, `pack.yaml: examples.routines[${i}] needs en and ar, and a short en/ar label of at most 48 characters`);
    for (const [i, r] of (ex.routines || []).entries())
      if (r?.cron !== undefined || r?.prompt !== undefined)
        ok(typeof r.cron === 'string' && r.cron.trim().split(/\s+/).length === 5 && typeof r.prompt === 'string' && r.prompt.trim().length > 0 && r.prompt.length <= 600, `pack.yaml: examples.routines[${i}] template needs both a five-part cron and a prompt of at most 600 characters`);
    for (const k of ['routine_hint', 'step_prompt']) if (ex[k] !== undefined) ok(bi(ex[k]), `pack.yaml: examples.${k} needs en and ar`);
    if (ex.reference !== undefined) ok(typeof ex.reference === 'string' && /^[A-Za-z0-9][A-Za-z0-9-]{2,39}$/.test(ex.reference), 'pack.yaml: examples.reference must be a record reference such as TL-2026-0408');
  }
  const target = (t: any) => typeof t === 'string' && (['assignee', 'owner'].includes(t) || PEOPLE.has(t) || (t.startsWith('role:') && personas.some((p) => (p.roles || []).includes(t.slice(5)))) || (t.startsWith('group:') && personas.some((p) => (p.groups || []).includes(t.slice(6)))));
  // "user:u_x", "group:g", "role:r" or "all": who may change a protected field, merge records or set a parameter.
  const principal = (t: any) => t === 'all' || (typeof t === 'string' && (t.startsWith('user:') ? PEOPLE.has(t.slice(5)) : target(t)));

  // Parameters (server/parameters.ts): figures formulas read with param('id') and named people change.
  let PARAMS = new Set<string>();
  try {
    const list = parseParameters(pack.parameters);
    PARAMS = new Set(list.map((d: any) => d.id));
    for (const [i, raw] of (Array.isArray(pack.parameters) ? pack.parameters : []).entries()) {
      ok(bi(raw.label) && (!raw.help || bi(raw.help)) && (!raw.unit || bi(raw.unit)), `pack.yaml: parameters[${i}] label, help and unit need en and ar`);
      ok(list[i].editors.every(principal), `pack.yaml: parameter ${list[i].id} editors must be people, groups or roles that exist`);
    }
  } catch (e) {
    ok(false, `pack.yaml: ${(e as Error).message}`);
  }

  // ---- modules: the server's reader, then references across apps ----
  const mods: Record<string, any> = {};
  for (const [p, raw] of under('modules')) {
    try {
      const m = normalizeManifest(raw);
      mods[m.id] = { m, raw };
      // The server saves the clean definition and reads it again at every start: it must read back unchanged.
      let again: any;
      try {
        again = normalizeManifest(JSON.parse(JSON.stringify(m)));
      } catch (e) {
        again = { error: (e as Error).message };
      }
      ok(stable(again) === stable(m), `${p}: the saved app definition does not read back the same after a restart${again?.error ? ` (${again.error})` : ''}`);
      ok(bi(m.name), `${p}: name needs en and ar`);
      ok(ICONS.has(m.icon), `${p}: icon ${m.icon} is not in the app`);
    } catch (e) {
      ok(false, `${p}: ${(e as Error).message}`);
    }
  }
  const ent = (mod?: string, e?: string) => (mod && e ? mods[mod]?.m.entities.find((x: any) => x.id === e) : undefined);
  const entOf = (dotted?: string, fallback?: string) => {
    const [a, b] = String(dotted || '').split('.');
    return b ? ent(a, b) : ent(fallback, a);
  };
  const field = (e: any, id?: string) => e?.fields.find((f: any) => f.id === id);
  for (const { m, raw } of Object.values(mods)) {
    for (const [i, e] of m.entities.entries()) {
      const where = `modules/${m.id}: ${e.id}`;
      const rawE = raw.entities[i];
      ok(bi(e.label) && bi(e.plural), `${where}: label/plural need en and ar`);
      ok(!e.icon || ICONS.has(e.icon), `${where}: icon ${e.icon} is not in the app`);
      if (e.merge) ok(e.merge.by.every(principal) && e.merge.match.every((id: string) => !field(e, id)?.compute), `${where}: merge must name people, groups or roles that exist, and match on fields people type`);
      // A reference that names the record is what people, letters and tools find it by: two records must not share one (issue 732).
      const title = field(e, e.titleField);
      if (title && /^(ref|reference|tag)$|_(ref|no|number)$/.test(title.id) && !title.compute) ok(title.unique === true, `${where}.${title.id}: the title field is a reference, so it must be unique: true`);
      for (const [j, f] of e.fields.entries()) {
        const rf = rawE.fields[j];
        ok(bi(f.label), `${where}.${f.id}: label needs en and ar`);
        if (rf.type === 'ref') ok(f.type === 'ref' && (f.module ? ent(f.module, f.entity) : ent(m.id, f.entity)), `${where}.${f.id}: links to ${rf.entity}, which is not in this pack`);
        if (f.options) ok(f.options.length && f.options.every((o: any) => o.en && hasArabic(o.ar)), `${where}.${f.id}: options need en and ar`);
        if (f.unique) ok(!f.compute && !f.rollup && ['text', 'email', 'phone', 'number', 'date', 'url'].includes(f.type), `${where}.${f.id}: unique suits a typed text, number or date field, not a calculated one`);
        if (f.editors) ok(f.editors.every(principal) && !f.compute && !f.rollup, `${where}.${f.id}: editors must be people, groups or roles that exist, on a field people type`);
        if (f.notice) ok(['text', 'longtext'].includes(f.type), `${where}.${f.id}: a remark (notice) must be a text field`);
        if (f.type === 'autonumber') for (const n of numberFieldTokens(f.format || '')) ok(['text', 'select'].includes(field(e, n)?.type), `${where}.${f.id}: {${n}} in the number pattern must be a text or choice field of this list, or one of {YYYY} {YY} {HYYYY} {MM} {DD} {seq}`);
        if (f.compute) for (const [, id] of f.compute.matchAll(/\bparam\(\s*['"]([^'"]*)['"]\s*\)/g)) ok(PARAMS.has(id), `${where}.${f.id}: reads param('${id}'), which pack.yaml does not declare`);
        if (f.compute) {
          // Each name a formula reads must be a field here, or a field of the record a link points to.
          for (const p of formulaInputs(parseFormula(f.compute))) {
            let at = e;
            let good = true;
            for (const [k, part] of p.entries()) {
              const ff = field(at, part);
              if (!ff) good = false;
              else if (k < p.length - 1) at = ff.type === 'ref' ? ent(ff.module || m.id, ff.entity) : (good = false);
              if (!good) break;
            }
            ok(good, `${where}.${f.id}: the formula reads “${p.join('.')}”, which is not a field`);
          }
        }
        if (f.rollup) {
          // A summary reads another list through its link field, which must point back here.
          const r = f.rollup;
          const src = ent(r.module || m.id, r.entity);
          const link = r.link ? field(src, r.link) : null;
          if (ok(src, `${where}.${f.id}: the summary reads ${r.module ? r.module + '.' : ''}${r.entity}, which is not a list here`)) {
            if (r.link) ok(link?.type === 'ref' && (link.module || r.module || m.id) === m.id && link.entity === e.id, `${where}.${f.id}: ${r.entity}.${r.link} must be a link to ${e.id}`);
            if (r.field) ok(field(src, r.field), `${where}.${f.id}: ${r.entity} has no field ${r.field}`);
            if (['sum', 'avg'].includes(r.agg)) ok(['number', 'money'].includes(field(src, r.field)?.type), `${where}.${f.id}: ${r.agg} needs a number or money field`);
            for (const c of r.where) {
              ok(field(src, c.field), `${where}.${f.id}: the summary filters on ${c.field}, which ${r.entity} does not have`);
              const own = typeof c.value === 'string' ? /^\{\{\s*([a-z0-9_]+)\s*\}\}$/.exec(c.value)?.[1] : null;
              if (own) ok(e.fields.findIndex((x: any) => x.id === own) > -1 && e.fields.findIndex((x: any) => x.id === own) < j, `${where}.${f.id}: {{${own}}} must be a field listed before it`);
            }
          }
        }
      }
      for (const v of e.views) {
        if (rawE.views?.find((x: any) => x.id === v.id)?.columns) ok(rawE.views.find((x: any) => x.id === v.id).columns.every((c: string) => field(e, c)), `${where}: view ${v.id} lists unknown columns`);
        if (v.groupBy) ok(field(e, v.groupBy), `${where}: view ${v.id} groups by an unknown field`);
        if (!v.dashboard) continue;
        const measures = [...(v.dashboard.cards || []), ...(v.dashboard.charts || [])].flatMap((w: any) => (w.ratio ? [w, w.ratio.num, w.ratio.den] : [w]));
        for (const w of measures) {
          const from = w.from || w.source;
          const src = from ? entOf(from, m.id) : e;
          ok(src, `${where}: dashboard ${v.id} reads ${from}, which is not a list here`);
          for (const k of ['field', 'groupBy', 'date', 'sort']) if (w[k]) ok(field(src, w[k]) || ['created_at', 'updated_at'].includes(w[k]), `${where}: dashboard ${v.id} uses unknown field ${w[k]}`);
          for (const c of w.where || []) ok(field(src, c.field) || c.field === 'status', `${where}: dashboard ${v.id} filters on unknown field ${c.field}`);
        }
      }
      // Printable documents: the template exists in both languages and the conditions name real fields.
      for (const d of e.documents || []) {
        ok(bi(d.title), `${where}: document ${d.id} needs a title in en and ar`);
        ok(['en', 'ar'].every((l) => fs.existsSync(path.join(PACK, 'library', 'templates', `${d.template}.${l}.md`))), `${where}: document ${d.id} uses template ${d.template}, which needs library/templates/${d.template}.en.md and .ar.md`);
        for (const c of d.when || []) ok(field(e, c.field) || c.field === 'status', `${where}: document ${d.id} checks unknown field ${c.field}`);
        // Every placeholder must be filled from the record or by Sullam, or it would print as {{…}} (issue 741).
        for (const l of ['en', 'ar']) {
          const tp = path.join(PACK, 'library', 'templates', `${d.template}.${l}.md`);
          const left = fs.existsSync(tp) ? unknownPlaceholders(e, messageSection(fs.readFileSync(tp, 'utf8'))) : [];
          ok(!left.length, `${where}: document ${d.id}: template ${d.template}.${l}.md uses ${left.map((k) => `{{${k}}}`).join(', ')}, which ${e.id} does not have and Sullam does not fill`);
        }
      }
      for (const c of e.freeze || []) ok(field(e, c.field), `${where}: freezes on ${c.field}, which is not a field`);
      // Tables of linked records printed in letters and documents as {{table.<id>}}.
      for (const t of e.tables || []) {
        const src = ent(t.module || m.id, t.entity);
        if (!ok(src, `${where}: table ${t.id} reads ${t.module ? t.module + '.' : ''}${t.entity}, which is not a list here`)) continue;
        const link = field(src, t.link);
        ok(link?.type === 'ref' && (link.module || t.module || m.id) === m.id && link.entity === e.id, `${where}: table ${t.id}: ${t.entity}.${t.link} must be a link to ${e.id}`);
        for (const c of t.columns) ok(c === 'title' || field(src, c), `${where}: table ${t.id} shows ${c}, which ${t.entity} does not have`);
        for (const c of t.totals || []) ok(['number', 'money'].includes(field(src, c)?.type), `${where}: table ${t.id} totals ${c}, which is not a number or money field`);
        if (t.sort) ok(field(src, t.sort), `${where}: table ${t.id} sorts by ${t.sort}, which ${t.entity} does not have`);
        for (const c of t.where) {
          ok(field(src, c.field), `${where}: table ${t.id} filters on ${c.field}, which ${t.entity} does not have`);
          const own = typeof c.value === 'string' ? /^\{\{\s*([a-z0-9_]+)\s*\}\}$/.exec(c.value)?.[1] : null;
          if (own) ok(field(e, own), `${where}: table ${t.id}: {{${own}}} is not a field of ${e.id}`);
        }
        if (t.empty) ok(bi(t.empty), `${where}: table ${t.id}: the empty text needs en and ar`);
      }
      // A document's template may only print tables this list defines.
      for (const d of e.documents || [])
        for (const l of ['en', 'ar']) {
          const tp = path.join(PACK, 'library', 'templates', `${d.template}.${l}.md`);
          const text = fs.existsSync(tp) ? fs.readFileSync(tp, 'utf8') : '';
          for (const [, tid] of text.matchAll(/\{\{\s*table\.([a-z0-9_]+)\s*\}\}/g)) ok((e.tables || []).some((t: any) => t.id === tid), `${where}: document ${d.id} prints {{table.${tid}}}, which ${e.id} does not define`);
        }
    }
  }

  // ---- records ----
  const ids = new Map<string, string>(); // _id → "module.entity"
  for (const [p, rows] of under('records')) for (const r of Array.isArray(rows) ? rows : []) if (r?._id) ok(!ids.has(r._id) && ids.set(r._id, path.basename(p, '.json').split('.').slice(0, 2).join('.')), `${p}: _id ${r._id} is used twice`);
  const taken = new Set<string>(); // "module.entity.field=value" for unique fields
  for (const [p, rows] of under('records')) {
    const [mod, en] = path.basename(p, '.json').split('.');
    const e = ent(mod, en);
    if (!ok(e && Array.isArray(rows), `${p}: no list ${mod}.${en}, or not a JSON array`)) continue;
    for (const [i, r] of rows.entries()) {
      const at = `${p}[${r._id || i}]`;
      for (const [k, v] of Object.entries<any>(r)) {
        if (k.startsWith('_')) continue;
        const f = field(e, k);
        if (!ok(f, `${at}: unknown field ${k}`)) continue;
        if (v == null || v === '') continue;
        // History brought in already frozen (a closed period) may carry its own figures.
        if ((f.compute || f.rollup) && !(e.freeze?.length && matches(r, e.freeze))) ok(false, `${at}: ${k} is calculated, so the pack must not set it`);
        if (f.type === 'select' || f.type === 'status') ok(f.options.some((o: any) => o.id === v), `${at}: ${k} = ${v} is not an option`);
        if (f.type === 'multiselect') ok(Array.isArray(v) && v.every((x) => f.options.some((o: any) => o.id === x)), `${at}: ${k} has values that are not options`);
        if (f.type === 'date') ok(isDate(v), `${at}: ${k} must be YYYY-MM-DD`);
        if (f.type === 'number' || f.type === 'money') ok(typeof v === 'number' && Number.isFinite(v), `${at}: ${k} must be a number`);
        if (f.type === 'boolean') ok(typeof v === 'boolean', `${at}: ${k} must be true or false`);
        if (f.type === 'ref') ok(ids.get(v) === `${f.module || mod}.${f.entity}`, `${at}: ${k} = ${v} is not a ${f.module || mod}.${f.entity} record`);
        if (f.type === 'user' || f.type === 'person') ok(PEOPLE.has(v), `${at}: ${k} = ${v} is not a persona`);
      }
      for (const f of e.fields) if (f.required && !f.compute && !f.rollup && f.type !== 'autonumber') ok(r[f.id] != null && r[f.id] !== '', `${at}: required field ${f.id} is empty`);
      for (const f of e.fields.filter((x: any) => x.unique && r[x.id] != null && r[x.id] !== '')) {
        const key = `${mod}.${en}.${f.id}=${r[f.id]}`;
        ok(!taken.has(key) && taken.add(key), `${at}: ${f.id} = ${r[f.id]} is already used, and the field is unique`);
      }
    }
  }

  // ---- library ----
  // library/manifest.yaml plus optional parts (library/manifest.<part>.yaml), joined like the server does.
  const libParts = Object.keys(files).filter((p) => /^library\/manifest(\.[\w-]+)?\.ya?ml$/.test(p)).sort((a, b) => a.length - b.length || a.localeCompare(b));
  const lib = mergeLibraryManifests(libParts.map((p) => files[p]));
  const DOCS = new Set<string>((lib.files || []).map((f: any) => f.path));
  for (const f of lib.files || []) {
    ok(fs.existsSync(path.join(PACK, 'library', f.path)), `library/manifest.yaml: ${f.path} does not exist`);
    ok(f.title && f.collection && ['public', 'internal', 'confidential', 'secret'].includes(f.classification), `library/manifest.yaml: ${f.path} needs title, collection and classification`);
    if (f.aliases !== undefined) ok(Array.isArray(f.aliases) && f.aliases.length <= 8 && f.aliases.every((a: any) => typeof a === 'string' && a.trim().length >= 2), `library/manifest.yaml: ${f.path} aliases must be a list of up to 8 names`);
    if (f.pair && f.aliases) ok(DOCS.has(f.pair), `library/manifest.yaml: ${f.path} pairs with ${f.pair}, which is not in the manifest`);
  }
  for (const [i, g] of (lib.synonyms || []).entries()) ok(Array.isArray(g) && g.length >= 2 && g.every((w: any) => typeof w === 'string' && w.trim()), `library/manifest.yaml: synonyms[${i}] must list at least two words`);
  const cite = (c: any, at: string) => {
    if (!c) return;
    ok(bi(c), `${at}: the citation needs en and ar`);
    if (c.doc) ok(DOCS.has(c.doc), `${at}: cites ${c.doc}, which is not in the library manifest`);
  };

  // ---- desks ----
  const DESKS = new Map<string, any>();
  for (const [p, d] of under('desks')) {
    DESKS.set(d.id, d);
    ok(path.basename(p).replace(/\.ya?ml$/, '') === d.id && bi(d.name) && bi(d.description), `${p}: id must match the file name; name and description need en and ar`);
    ok(PEOPLE.has(d.owner) && (d.members || []).every((u: string) => PEOPLE.has(u)), `${p}: owner and members must be personas`);
    ok(![d.owner, ...(d.members || [])].some((u: string) => SERVICE.has(u)), `${p}: an integration account cannot own or work at a desk`);
    ok(!d.module || mods[d.module], `${p}: module ${d.module} is not in this pack`);
    if (d.inbox) {
      const e = ent(d.module, d.inbox.entity);
      ok(e, `${p}: inbox list ${d.inbox.entity} is not in ${d.module}`);
      for (const [k, v] of Object.entries<any>(d.inbox.filter || {})) {
        const f = field(e, k);
        ok(f, `${p}: inbox filters on unknown field ${k}`);
        if (f?.options) ok([].concat(v).every((x) => f.options.some((o: any) => o.id === x)), `${p}: inbox filter ${k} has values that are not options`);
      }
    }
    for (const t of d.tasks || []) ok(t.id && bi(t.name) && ['watch', 'suggest', 'draft', 'act'].includes(t.rung), `${p}: task ${t.id} needs id, bilingual name and a rung`);
    for (const s of d.starters || []) ok(bi(s), `${p}: starters need en and ar`);
    for (const r of d.rules || []) ok(r.id && bi(r.text), `${p}: rule ${r.id} needs en and ar`);
  }
  const task = (desk: string, t: string) => DESKS.get(desk)?.tasks?.some((x: any) => x.id === t);
  for (const [p, rows] of under('tests')) ok(task(rows[0]?.desk || [...DESKS.keys()].find((d) => task(d, path.basename(p, '.jsonl'))) || '', path.basename(p, '.jsonl')), `${p}: no desk task called ${path.basename(p, '.jsonl')}`);
  for (const [p] of under('history')) ok([...DESKS.keys()].some((d) => task(d, path.basename(p, '.json'))), `${p}: no desk task called ${path.basename(p, '.json')}`);
  for (const [p, rows] of under('signals')) {
    const desk = path.basename(p, '.json');
    if (!ok(DESKS.has(desk), `${p}: no desk called ${desk}`) || !ok(Array.isArray(rows), `${p}: must be a list of corrections`)) continue;
    const seen = new Set<string>();
    for (const sg of rows) {
      const at = `${p}: ${sg?.id || '(no id)'}`;
      ok(sg?.id && !seen.has(sg.id), `${at}: needs a unique id`);
      seen.add(sg?.id);
      ok(task(desk, sg?.task), `${at}: ${sg?.task} is not a task on ${desk}`);
      ok(PEOPLE.has(sg?.by), `${at}: by must be a persona`);
      ok(typeof sg?.at === 'string' && !Number.isNaN(Date.parse(sg.at)), `${at}: at must be a date and time`);
      ok(typeof sg?.before === 'string' && typeof sg?.after === 'string' && sg.before !== sg.after, `${at}: before and after must be different texts`);
    }
  }

  // ---- connected systems ----
  const SYSTEMS = new Map<string, any>();
  // A file with extends: <system> adds operations and messages to that system (one system, many files).
  const connFiles = under('connectors');
  for (const [p, r] of connFiles) if (r?.extends) ok(connFiles.some(([, b]) => b && !b.extends && b.id === r.extends), `${p}: adds to system ${r.extends}, which this pack does not define`);
  const systemFiles = mergeConnectorParts(connFiles.map(([, r]) => r)).merged.map((raw) => {
    const files = connFiles.filter(([, r]) => r?.id === raw.id || r?.extends === raw.id).map(([p]) => p);
    return [files.join(' + '), raw] as [string, any];
  });
  for (const [p, raw] of systemFiles) {
    try {
      const c = normalizeConnector(raw);
      for (const list of [c.operations, c.inbound]) {
        const seen = new Set<string>();
        for (const x of list) ok(!seen.has(x.id) && !!seen.add(x.id), `${p}: ${x.id} is defined twice`);
      }
      SYSTEMS.set(c.id, c);
      ok(bi(c.name) && ICONS.has(c.icon), `${p}: name needs en and ar; icon ${c.icon} must be in the app`);
      ok(c.mode === 'simulate' || c.baseUrl, `${p}: a live system needs base_url`);
      for (const o of c.operations) {
        const e = o.input ? ent(o.input.module, o.input.entity) : undefined;
        ok(bi(o.name), `${p}: ${o.id} name needs en and ar`);
        ok(!o.input || e, `${p}: ${o.id} is about ${o.input?.module}.${o.input?.entity}, which is not a list here`);
        for (const k of [...Object.keys(o.save), ...Object.keys(o.saveOnError)]) ok(field(e, k), `${p}: ${o.id} saves to unknown field ${k}`);
        ok(!Object.keys(o.save).length && !Object.keys(o.saveOnError).length || o.input, `${p}: ${o.id} saves values but is not about a record (input)`);
        for (const [k, table] of Object.entries<any>(o.translate || {})) {
          ok(k in o.save, `${p}: ${o.id} translates ${k}, which it does not save`);
          const f = field(e, k);
          if (f?.options) for (const v of Object.values(table)) ok(v === null || f.options.some((x: any) => x.id === v), `${p}: ${o.id} translates ${k} to ${v}, which is not an option`);
        }
        for (const [j, cs] of o.simulate.cases.entries()) {
          ok(!cs.label || bi(cs.label), `${p}: ${o.id} case ${j + 1} label needs en and ar`);
          ok(!cs.fail || bi(cs.fail), `${p}: ${o.id} case ${j + 1} fail message needs en and ar`);
          for (const w of cs.when) if (!w.field.startsWith('input.')) ok(e && field(e, w.field.replace(/^record\./, '')), `${p}: ${o.id} case ${j + 1} reads unknown field ${w.field}`);
        }
      }
      ok(!c.inbound.length || PEOPLE.has(c.runAs), `${p}: a system that sends messages in needs run_as (a persona)`);
      for (const m of c.inbound) {
        const e = ent(m.target.module, m.target.entity);
        ok(bi(m.name) && (!m.description || bi(m.description)), `${p}: message ${m.id} name/description need en and ar`);
        if (!ok(e, `${p}: message ${m.id} targets ${m.target.module}.${m.target.entity}, which is not a list here`)) continue;
        for (const k of Object.keys(m.data)) ok(field(e, k) && !field(e, k)?.compute && !field(e, k)?.rollup && field(e, k)?.type !== 'autonumber', `${p}: message ${m.id} writes ${k}, which is not a field it can set`);
        ok(!m.find || field(e, m.find.field), `${p}: message ${m.id} finds records by unknown field ${m.find?.field}`);
        for (const [k, table] of Object.entries<any>(m.translate || {})) {
          ok(k in m.data, `${p}: message ${m.id} translates ${k}, which it does not write`);
          const f = field(e, k);
          if (f?.options) for (const v of Object.values(table)) ok(v === null || f.options.some((x: any) => x.id === v), `${p}: message ${m.id} translates ${k} to ${v}, which is not an option`);
        }
        ok(m.sample && typeof m.sample === 'object' && Object.keys(m.sample).length, `${p}: message ${m.id} needs a sample for its Test button`);
      }
    } catch (e) {
      ok(false, `${p}: ${(e as Error).message}`);
    }
  }

  // ---- routines ----
  // Triggers come as "module.entity.on" or as { module, entity, on }; both are valid (see define.ts).
  function trigger(r: any) {
    const w = r.when || {};
    const ev = w.type === 'event' && w.event ? String(w.event).split('.') : [];
    const [m, en, on] = ev.length ? ev : [w.module, w.entity, w.type === 'event' ? w.on || 'created' : undefined];
    return { e: m && en ? ent(m, en) : undefined, on, ev: [m, en] as string[] };
  }
  for (const [p, r] of under('routines')) {
    ok(path.basename(p).replace(/\.ya?ml$/, '') === r.id && bi(r.name) && (!r.desk || DESKS.has(r.desk)) && ['draft', 'live', 'paused'].includes(r.status), `${p}: id/name/desk/status`);
    const { e, on, ev } = trigger(r);
    if (r.when?.type === 'event') {
      ok(e && ['created', 'updated', 'status_changed'].includes(on), `${p}: unknown event ${r.when.event || [r.when.module, r.when.entity, r.when.on].join('.')}`);
      // “to” narrows a status change, or a watched field (on: updated + field) to one new value.
      if (r.when.to && on === 'updated' && r.when.field) {
        const f = field(e, r.when.field);
        const to = String(r.when.to);
        ok(f && (f.options ? f.options.some((o: any) => o.id === to) : f.type === 'boolean' ? ['true', 'false'].includes(to) : true), `${p}: “to” ${to} is not a value of ${r.when.field}`);
      } else if (r.when.to) ok(on === 'status_changed' && field(e, e?.statusField || 'status')?.options?.some((o: any) => o.id === r.when.to), `${p}: “to” must be a status option and needs on: status_changed`);
      if (r.when.field) ok(on === 'updated' && field(e, r.when.field), `${p}: “field” must be a field and needs on: updated`);
    }
    else ok(['schedule', 'manual', 'webhook'].includes(r.when?.type), `${p}: when must be event, schedule, manual or webhook`);
    if (r.when?.each || r.when?.for_each) ok(r.when.type === 'schedule' && e, `${p}: “each” needs a schedule with module and entity`);
    // A condition may read a field on a linked record ("contract.returned_cheque_fine").
    const readable = (id: string) => {
      if (field(e, id) || ['created_at', 'updated_at'].includes(id)) return true;
      const [head, tail] = String(id).split('.', 2);
      const via = tail ? field(e, head) : null;
      return via?.type === 'ref' && !!field(ent(via.module || ev[0], via.entity), tail);
    };
    for (const c of r.check || []) ok(readable(c.field), `${p}: check on unknown field ${c.field}`);
    for (const [i, s] of (r.do || []).entries()) {
      const at = `${p}: step ${i + 1} (${s.type})`;
      if (!ok(STEP_TYPES.includes(s.type), `${at}: unknown step type`)) continue;
      for (const c of s.when || []) ok(readable(c.field), `${at}: “when” on unknown field ${c.field}`);
      if (s.type === 'set_field') {
        const via = s.target ? field(e, s.target) : null;
        const on = s.target ? (via?.type === 'ref' ? ent(via.module || ev[0], via.entity) : undefined) : e;
        ok(!s.target || on, `${at}: target ${s.target} is not a link field`);
        const f = field(on, s.field);
        ok(f, `${at}: unknown field ${s.field}`);
        if (f?.options && typeof s.value === 'string' && !s.value.includes('{{') && !s.value.startsWith('=')) ok(f.options.some((o: any) => o.id === s.value), `${at}: ${s.value} is not an option of ${s.field}`);
      }
      if (s.type === 'create_record' || s.type === 'create_series') {
        const te = ent(s.module, s.entity);
        if (ok(te, `${at}: ${s.module}.${s.entity} is not a list here`)) for (const k of Object.keys(s.data || {})) ok(field(te, k), `${at}: sets unknown field ${k}`);
        if (s.type === 'create_series') {
          const lf = field(te, s.link);
          ok(lf?.type === 'ref' && lf.entity === ev[1] && (lf.module || s.module) === ev[0], `${at}: link ${s.link} must point back to ${ev[0]}.${ev[1]}`);
          ok(typeof s.count === 'number' || (typeof s.count === 'string' && (s.count.startsWith('=') || field(e, s.count.replace(/[{}\s]/g, '')))), `${at}: count must be a number, a formula or a field`);
          if (typeof s.start === 'string' && s.start !== '{{today}}') ok(field(e, s.start.replace(/[{}\s]/g, ''))?.type === 'date', `${at}: start must be a date field`);
        }
        for (const v of Object.values<any>(s.data || {})) if (typeof v === 'string' && v.startsWith('=')) ok((() => { try { return parseFormula(v.slice(1)); } catch { return false; } })(), `${at}: the formula ${v} cannot be read`);
      }
      if (s.type === 'update_related') {
        const te = ent(s.module || ev[0], s.entity);
        if (ok(te, `${at}: ${s.module || ev[0]}.${s.entity} is not a list here`)) {
          const lf = field(te, s.link);
          ok(lf?.type === 'ref' && lf.entity === ev[1] && (lf.module || s.module || ev[0]) === ev[0], `${at}: link ${s.link} must point back to ${ev[0]}.${ev[1]}`);
          const set = s.set ?? s.data ?? {};
          ok(Object.keys(set).length, `${at}: sets nothing`);
          for (const [k, v] of Object.entries<any>(set)) {
            const f = field(te, k);
            if (!ok(f, `${at}: sets unknown field ${k}`)) continue;
            ok(!f.compute && !f.rollup && f.type !== 'autonumber', `${at}: ${k} is calculated by Sullam and cannot be set`);
            if (f.options && typeof v === 'string' && !v.includes('{{') && !v.startsWith('=')) ok(f.options.some((o: any) => o.id === v), `${at}: ${v} is not an option of ${k}`);
          }
          for (const c of s.where ?? s.conditions ?? []) {
            const f = field(te, c.field);
            if (!ok(f, `${at}: filter on unknown field ${c.field}`)) continue;
            if (f.options && c.op === 'eq' && typeof c.value === 'string') ok(f.options.some((o: any) => o.id === c.value), `${at}: filter value ${c.value} is not an option of ${c.field}`);
          }
        }
      }
      if (s.type === 'call_system') {
        const c = SYSTEMS.get(s.connector);
        const o = c?.operations.find((x: any) => x.id === s.operation);
        ok(o, `${at}: ${s.connector} · ${s.operation} is not a connected system here`);
        if (o?.input) ok(o.input.module === ev[0] && o.input.entity === ev[1], `${at}: ${s.operation} is about ${o.input.module}.${o.input.entity}, not the record that starts the workflow`);
      }
      if (s.type === 'approval') {
        ok((s.approvers || []).length && s.approvers.every(target), `${at}: approvers must be people, roles or groups that exist`);
        ok(!s.escalate_to || target(s.escalate_to), `${at}: escalate_to does not exist`);
        ok(s.min === undefined || (Number.isInteger(s.min) && s.min >= 2 && (s.mode || 'any') === 'any'), `${at}: min is a whole number of 2 or more, and only fits mode any`);
        for (const f of s.show || []) ok(field(e, f), `${at}: shows unknown field ${f}`);
        ok(s.require_comment === undefined || typeof s.require_comment === 'boolean', `${at}: require_comment is true or false`);
        ok(s.maker_checker === undefined || typeof s.maker_checker === 'boolean', `${at}: maker_checker is true or false`);
      }
      if (s.type === 'wait')
        for (const k of ['days', 'hours', 'minutes', 'working_days']) {
          const v = s[k];
          if (typeof v === 'string') ok(/^\{\{\s*[a-z0-9_]+\s*\}\}$/.test(v) && ['number', 'money'].includes(field(e, v.replace(/[{}\s]/g, ''))?.type), `${at}: ${k} reads ${v}, which must be a number field of the record`);
          else ok(v === undefined || (typeof v === 'number' && v > 0), `${at}: ${k} must be a positive number or {{field}}`);
        }
      if (s.type === 'notify') for (const t of Array.isArray(s.to) ? s.to : s.to ? [s.to] : []) ok(target(t), `${at}: ${t} does not exist`);
      if (s.type === 'remind') ok(!s.to || target(s.to), `${at}: ${s.to} does not exist`);
      if (s.output) ok(/^[a-z][a-z0-9_]*$/.test(s.output) && !field(e, s.output), `${at}: output ${s.output} must be a plain name that is not also a field`);
      if (s.on_fail) {
        const f = s.on_fail;
        ok(s.type !== 'check' && (!f.then || ['stop', 'continue'].includes(f.then)), `${at}: on_fail.then is stop or continue (and a check cannot fail)`);
        ok(!f.notify || target(f.notify), `${at}: on_fail.notify ${f.notify} does not exist`);
        ok(!f.text || typeof f.text === 'string' || bi(f.text), `${at}: on_fail.text needs en and ar`);
        if (f.set) {
          const sf = field(e, f.set.field);
          ok(sf && !sf.compute && !sf.rollup, `${at}: on_fail.set ${f.set.field} is not a field it can set`);
          if (sf?.options && typeof f.set.value === 'string' && !f.set.value.includes('{{') && !f.set.value.startsWith('=')) ok(sf.options.some((o: any) => o.id === f.set.value), `${at}: on_fail.set ${f.set.value} is not an option of ${f.set.field}`);
        }
      }
    }
  }

  // ---- desk tasks that run a workflow ----
  const ROUTINES = new Map(under('routines').map(([, r]) => [r.id, r]));
  for (const d of DESKS.values())
    for (const t of d.tasks || []) {
      if (!t.run) continue;
      const at = `desks/${d.id}.yaml: task ${t.id}`;
      const r = ROUTINES.get(t.run.routine);
      if (!ok(r, `${at}: runs ${t.run.routine}, which is not a workflow here`)) continue;
      ok(!r.desk || r.desk === d.id, `${at}: runs ${r.id}, which belongs to the ${r.desk} desk`);
      const { e } = trigger(r);
      ok(!t.run.match || e, `${at}: match needs a workflow that works on a list`);
      for (const [k, v] of Object.entries<any>(t.run.match || {})) {
        const f = field(e, k);
        ok(f, `${at}: match on unknown field ${k}`);
        if (f?.options && v !== null && v !== '*') ok([].concat(v).every((x) => f.options.some((o: any) => o.id === x)), `${at}: match ${k} has values that are not options`);
      }
      ok(!t.run.starter || (bi(t.run.starter) && /\{\{\s*n\b/.test(t.run.starter.en)), `${at}: starter needs en and ar, and should say how many with {{n}}`);
    }

  // ---- watch ----
  const WATCH_IDS = new Set<string>();
  const KIND_FIELDS: Record<string, string[]> = { sla: ['from_field'], expiring: ['field'], volume: ['field'] };
  const tplExists = (id: string) => ['en', 'ar'].every((l) => fs.existsSync(path.join(PACK, 'library', 'templates', `${id}.${l}.md`)));
  const holes = (t: any) => [...String(t || '').matchAll(/\{\{\s*([a-z_]+)\s*\}\}/g)].map((m) => m[1]);
  for (const [p, w] of under('watch')) {
    ok(DESKS.has(w.desk), `${p}: unknown desk ${w.desk}`);
    ok(Array.isArray(w.checks) && w.checks.length, `${p}: needs checks`);
    const tasks = new Set((DESKS.get(w.desk)?.tasks || []).map((t: any) => t.id));
    for (const c of w.checks || []) {
      const at = `${p}: ${c.id}`;
      ok(/^[a-z0-9-]+$/.test(c.id || '') && !WATCH_IDS.has(c.id), `${at}: id must be unique kebab-case`);
      WATCH_IDS.add(c.id);
      ok(bi(c.name) && KINDS.includes(c.kind) && MODES.includes(c.mode), `${at}: name, kind and mode`);
      ok(['watch', 'suggest', 'draft', 'act'].includes(c.autonomy), `${at}: autonomy must be a Trust Ladder rung`);
      ok(['low', 'normal', 'high'].includes(c.severity), `${at}: severity must be low, normal or high`);
      ok(/^\d+(m|h|d)$/.test(c.every || ''), `${at}: every looks like 15m, 1h or 1d`);
      ok(Array.isArray(c.audience) && c.audience.length && c.audience.every((a: string) => ['owner', 'members', 'assignee', 'reviewer'].includes(a) || (a.startsWith('user:') && PEOPLE.has(a.slice(5))) || target(a)), `${at}: audience is owner, members, assignee, reviewer, user:<persona>, role:x or group:x`);
      if (c.mode === 'do') ok(['draft', 'act'].includes(c.autonomy), `${at}: mode do needs autonomy draft or act, or it can never act`);
      for (const k of ['say', 'why', 'say_after', 'why_after', 'offer']) if (c[k]) ok(bi(c[k]), `${at}: ${k} needs en and ar`);
      cite(c.cite, at);
      // stale_review watches sign-offs, not a list
      const e = c.kind === 'stale_review' ? null : entOf(c.entity);
      if (c.kind === 'stale_review') ok(c.params?.pending_days > 0, `${at}: pending_days must be above 0`);
      else ok(e, `${at}: ${c.entity} is not a list here`);
      for (const [k, v] of Object.entries<any>(e ? c.params?.match || {} : {})) {
        const f = field(e, k);
        if (!ok(f, `${at}: matches on unknown field ${k}`)) continue;
        if (f.options && v !== null && v !== '*') ok([].concat(v).every((x) => f.options.some((o: any) => o.id === x)), `${at}: ${k} has values that are not options`);
        if (f.type === 'boolean') ok(typeof v === 'boolean', `${at}: match ${k} must be true or false`);
      }
      for (const k of KIND_FIELDS[c.kind] || []) ok(field(e, c.params?.[k]) || ['created_at', 'updated_at'].includes(c.params?.[k]), `${at}: params.${k} must name a field (got ${c.params?.[k]})`);
      if (c.kind === 'deadline' || c.kind === 'sla') ok(Number.isInteger(c.params?.working_days) && c.params.working_days > 0, `${at}: params.working_days must be a whole number of days`);
      if (c.kind === 'expiring') ok(Number.isInteger(c.params?.within_days), `${at}: params.within_days must be a whole number (negative: days after)`);
      if (c.params?.skip_if_review) ok(tasks.has(c.params.skip_if_review), `${at}: skip_if_review must be a task on ${w.desk}`);
      for (const x of c.except || []) {
        let re = true;
        try { new RegExp(x.matches, 'i'); } catch { re = false; }
        ok(field(e, x.field) && bi(x.reason) && x.matches && re, `${at}: each except needs a field, a valid pattern in matches and a reason in en and ar`);
      }
      if (c.except) ok(['deadline', 'missing_field', 'expiring'].includes(c.kind), `${at}: except only applies to watches about one record (deadline, missing_field, expiring)`);
      if (c.tune) ok(typeof c.params?.[c.tune.param] === 'number' && c.tune.step > 0 && c.tune.max > c.params[c.tune.param], `${at}: tune.param must be a numeric param below tune.max`);
      for (const [which, a] of [['action', c.action], ['after', c.after]] as const) {
        if (!a) continue;
        ok(ACTION_TYPES.includes(a.type) && bi(a.label), `${at}: ${which} needs a known type and a label in en and ar`);
        if (a.type === 'run_task') ok(tasks.has(a.task), `${at}: ${which}.task ${a.task} is not a task on ${w.desk}`);
        if (a.type === 'open_review') ok(c.kind === 'stale_review' && c.mode === 'notify', `${at}: open_review only fits stale_review, with mode notify`);
        if (a.type === 'close_record') ok(field(e, e?.statusField || 'status')?.options?.some((o: any) => o.id === a.status), `${at}: ${which} closes to ${a.status}, which is not a status`);
        if (a.type === 'draft_message') {
          ok(a.template ? tplExists(a.template) : bi(a.text) && bi(a.subject), `${at}: draft_message needs a library template in en and ar, or text and subject in en and ar`);
          // The Arabic text may use the _ar form of a field, e.g. {{investor_name_ar}}.
          if (!a.template && a.text) ok(holes(a.text.ar).every((v) => holes(a.text.en).includes(v.replace(/_ar$/, ''))) && holes(a.text.en).every((v) => holes(a.text.ar).some((x) => x.replace(/_ar$/, '') === v)), `${at}: en and ar text must use the same placeholders`);
        }
      }
    }
  }

  // ---- imports ----
  for (const [p, raw] of under('imports')) {
    try {
      const d = normalizeImport(raw);
      const e = ent(d.module, d.entity);
      if (!ok(e, `${p}: ${d.module}.${d.entity} is not a list here`)) continue;
      ok(bi(d.name), `${p}: name needs en and ar`);
      ok(raw.decimal == null || ['.', ','].includes(String(raw.decimal).trim()), `${p}: decimal must be "." or "," (write it in quotes)`);
      for (const k of Object.keys(d.columns)) ok(field(e, k), `${p}: column ${k} is not a field`);
      for (const k of [d.typeField, d.statusField, d.noteField, d.batchField, d.unique, d.amount].filter(Boolean)) ok(field(e, k), `${p}: ${k} is not a field`);
      if (d.sample) ok(!path.isAbsolute(d.sample) && !d.sample.split(/[\\/]/).includes('..') && fs.existsSync(path.join(PACK, d.sample)), `${p}: the sample file ${d.sample} is not in the pack`);
      for (const m of d.match) {
        if (!m.find) continue;
        const fe = ent(m.find.module, m.find.entity);
        ok(fe, `${p}: rule ${m.id} looks in ${m.find.module}.${m.find.entity}, which is not a list here`);
        for (const k of Object.keys(m.find.where)) ok(field(fe, k), `${p}: rule ${m.id} matches on unknown field ${k}`);
        if (m.link) ok(field(e, m.link)?.type === 'ref', `${p}: rule ${m.id} links through ${m.link}, which is not a link field`);
        for (const t of m.then) for (const k of Object.keys(t.set)) ok(field(fe, k), `${p}: rule ${m.id} sets unknown field ${k}`);
        for (const k of m.suggest) ok(field(fe, k) && (k in m.find.where || k in m.hint), `${p}: rule ${m.id} suggests by ${k}, which is neither matched on nor given a value`);
        for (const k of Object.keys(m.hint)) ok(field(fe, k), `${p}: rule ${m.id} ranks suggestions by unknown field ${k}`);
        // Placeholders read the imported line: they must name one of its fields.
        const used = JSON.stringify([m.find.where, m.hint, m.then, m.note || '']).match(/\{\{\s*[\w.]+\s*\}\}/g) || [];
        for (const u of used) {
          const k = u.replace(/[{}\s]/g, '');
          ok(k.startsWith('line.') || field(e, k), `${p}: rule ${m.id} uses {{${k}}}, which is not a field of the imported line`);
        }
      }
    } catch (e) {
      ok(false, `${p}: ${(e as Error).message}`);
    }
  }

  // ---- document checks ----
  for (const [p, raw] of under('reviews')) {
    try {
      const d = normalizeReview(raw);
      const pe = ent(d.parent.module, d.parent.entity);
      const ce = d.children ? ent(d.children.module, d.children.entity) : undefined;
      const ne = ent(d.creates.module, d.creates.entity);
      ok(pe && ne && (!d.children || ce), `${p}: parent, children and creates must be lists here`);
      ok(bi(d.name), `${p}: name needs en and ar`);
      if (d.children) ok(field(ce, d.children.link)?.type === 'ref', `${p}: children.link ${d.children.link} is not a link field`);
      for (const k of [d.creates.file, d.creates.parent, d.creates.child].filter(Boolean)) ok(field(ne, k), `${p}: creates uses unknown field ${k}`);
      for (const k of [...Object.keys(d.creates.fields), ...Object.keys(d.creates.set)]) ok(field(ne, k), `${p}: creates sets unknown field ${k}`);
      for (const v of Object.values(d.creates.fields)) ok(d.read.some((r) => r.id === v), `${p}: creates copies ${v}, which is not read from the document`);
      const READ = new Set(d.read.map((r) => r.id));
      for (const c of d.checks) {
        ok(bi(c.label), `${p}: check ${c.id} label needs en and ar`);
        const resolves = (x?: string) => !x || READ.has(x) || (x.startsWith('child.') && field(ce, x.slice(6))) || (x.startsWith('parent.') && (field(pe, x.split('.')[1]) || x.split('.').length > 2));
        if (c.field) ok(resolves(c.field), `${p}: check ${c.id} reads ${c.field}, which is neither read nor a field`);
        if (c.of && /^(child|parent)\./.test(c.of)) ok(resolves(c.of), `${p}: check ${c.id} compares with ${c.of}, which is not a field`);
        for (const k of c.fields || []) ok(field(ne, k), `${p}: check ${c.id} uses unknown field ${k}`);
        cite(c.cite, `${p}: check ${c.id}`);
      }
      ok(!d.desk || DESKS.has(d.desk), `${p}: unknown desk ${d.desk}`);
      ok(!d.task || (d.desk && task(d.desk, d.task)), `${p}: task ${d.task} is not a task of desk ${d.desk}`);
      for (const s of d.samples || []) {
        ok(!path.isAbsolute(s) && !s.split(/[\\/]/).includes('..') && fs.existsSync(path.join(PACK, s)), `${p}: the sample file ${s} is not in the pack`);
        ok(d.accept.includes(path.extname(s).toLowerCase()), `${p}: the sample file ${s} is not an accepted type (${d.accept.join(', ')})`);
      }
    } catch (e) {
      ok(false, `${p}: ${(e as Error).message}`);
    }
  }

  // ---- skills: saved instructions people call with "/" ----
  const SKILL_KEYS = new Set(['name', 'description', 'icon', 'desk', 'owner', 'roles', 'prompt', 'example', 'enabled']);
  const slugs = new Set<string>();
  // A folder with a SKILL.md is a skill in the open format (stage 4B), checked as Sullam reads it.
  const { parseSkillMd, readSkillFolder } = await import('../server/skills/package.ts');
  const { skillFolders } = await import('../server/seed/pack.ts');
  const skillDirs = skillFolders(path.join(PACK, 'skills'));
  for (const d of skillDirs) {
    const at = rel(path.join(d, 'SKILL.md'));
    const f = readSkillFolder(d);
    const p = 'error' in f ? f : parseSkillMd(f.md, f.folder);
    if (ok(!('error' in p), `${at}: ${'error' in p ? p.error : ''}`) && !('error' in p)) {
      ok(!slugs.has(p.slug), `${at}: the name ${p.slug} is used twice`);
      slugs.add(p.slug);
      ok(p.instructions.length <= 20000, `${at}: instructions must be at most 20,000 characters`);
    }
  }
  for (const f of walk(path.join(PACK, 'skills')).filter((f) => f.endsWith('.md') && !skillDirs.some((d) => f.startsWith(d + path.sep)))) {
    const at = rel(f);
    const slug = path.basename(f, '.md');
    const m = fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, '').match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
    if (!ok(m, `${at}: needs YAML front matter between --- lines, then the instructions`)) continue;
    let sk: any;
    try {
      sk = YAML.parse(m![1], { strict: true, uniqueKeys: true }) || {};
    } catch (e) {
      ok(false, `${at}: front matter does not parse (${(e as Error).message})`);
      continue;
    }
    const body = m![2].trim();
    ok(/^[a-z0-9][a-z0-9-]{1,31}$/.test(slug) && !slugs.has(slug), `${at}: the file name is the slug: 2-32 lowercase letters, digits or dashes, unique`);
    slugs.add(slug);
    for (const k of Object.keys(sk)) ok(SKILL_KEYS.has(k), `${at}: unknown key "${k}"`);
    ok(bi(sk.name) && bi(sk.description), `${at}: name and description need en and ar`);
    ok(!sk.desk || DESKS.has(sk.desk), `${at}: unknown desk ${sk.desk}`);
    ok(!sk.owner || PEOPLE.has(sk.owner), `${at}: owner must be a persona`);
    ok(!sk.prompt || (bi(sk.prompt) && sk.prompt.en.includes('{input}') && sk.prompt.ar.includes('{input}')), `${at}: prompt needs en and ar, each with {input}`);
    ok(body.length >= 40 && body.length <= 4000, `${at}: instructions must be 40-4,000 characters`);
  }

  // ---- demo/answers.yaml: prepared wording for the offline model ----
  const answers = files['demo/answers.yaml']?.answers;
  if (files['demo/answers.yaml'] && ok(Array.isArray(answers), 'demo/answers.yaml: needs an "answers" list')) {
    const docIds = new Set([...DOCS].map((d) => path.basename(d).replace(/\.[^.]+$/, '').replace(/\./g, '-')));
    const refs = new Set<string>(ids.keys());
    for (const [p, list] of under('records')) if (Array.isArray(list)) for (const r of list) for (const k of ['ref', 'number']) if (r[k]) refs.add(String(r[k]));
    const seen = new Set<string>();
    answers.forEach((a: any, i: number) => {
      const at = `demo/answers.yaml[${a?.id || i}]`;
      for (const k of Object.keys(a || {})) ok(['id', 'match', 'steps', 'tools', 'needs', 'answer'].includes(k), `${at}: unknown key "${k}"`);
      ok(/^[a-z0-9-]{3,48}$/.test(a?.id || '') && !seen.has(a.id), `${at}: id must be 3-48 lowercase letters, digits or dashes, unique`);
      seen.add(a?.id);
      ok(Array.isArray(a?.match) && a.match.length >= 2 && a.match.every((x: any) => typeof x === 'string' && x.trim().length >= 3), `${at}: match needs at least two phrases`);
      ok(Array.isArray(a?.tools) && a.tools.length, `${at}: tools needs at least one tool, so the answer rests on real sources`);
      for (const t of a?.tools || []) {
        ok(['lookup_record', 'search_knowledge', 'read_source'].includes(t?.name), `${at}: tool ${t?.name} is not allowed (read-only tools only)`);
        if (t?.name === 'lookup_record') ok(refs.has(t.args?.ref), `${at}: lookup_record ${t.args?.ref} is not a seeded record`);
        if (t?.name === 'read_source') ok(docIds.has(t.args?.doc_id), `${at}: read_source ${t.args?.doc_id} is not a library document`);
      }
      ok(typeof a?.answer?.en === 'string' && a.answer.en.trim() && (a.answer.ar === undefined || hasArabic(a.answer.ar)), `${at}: answer needs en text, and ar in Arabic if given`);
      const specs = new Set<string>();
      for (const l of ['en', 'ar']) {
        const text = a?.answer?.[l] || '';
        ok(!/\[\d+\]/.test(text) && !/\{(?!cite:[^{}]+\})/.test(text), `${at}: answer.${l} must use well-formed {cite:…} markers, not [n]`);
        for (const mm of text.matchAll(/\{cite:([^}]+)\}/g)) specs.add(mm[1]);
      }
      ok(specs.size > 0, `${at}: the answer must cite at least one source`);
      for (const n of a?.needs || []) ok(specs.has(n), `${at}: needs "${n}" is not cited in the answer`);
    });
  }

  // ---- icons named anywhere in the pack ----
  for (const f of walk(PACK).filter((f) => /\.(ya?ml|json|md)$/.test(f))) for (const m of fs.readFileSync(f, 'utf8').matchAll(/\bicon["']?\s*:\s*["']?([a-z0-9-]+)/g)) ok(ICONS.has(m[1]), `icons: ${rel(f)} names “${m[1]}”, which the app does not carry (run scripts/gen-icons.mts)`);

  const name = path.relative(ROOT, PACK);
  const count = (d: string) => under(d).length;
  console.log(`${name}: ${Object.keys(mods).length} apps, ${ids.size} records, ${DOCS.size} documents, ${DESKS.size} desks, ${count('routines')} workflows, ${count('watch')} watch files, ${count('imports')} imports, ${count('reviews')} document checks, ${SYSTEMS.size} systems, ${slugs.size} skills, ${answers?.length || 0} prepared answers`);
  if (errors.length) {
    failed++;
    console.error(`FAIL: ${errors.length} of ${checks} checks failed`);
    for (const e of errors.slice(0, 80)) console.error('  - ' + e);
  } else console.log(`OK: all ${checks} checks passed\n`);
}
process.exit(failed ? 1 : 0);
