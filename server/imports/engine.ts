// Previewing, committing and hand-matching imports. A preview changes nothing; commit adds the
// lines, links each matched line to its record and applies the definition's changes to that record
// (e.g. a cleared cheque). Lines Sullam could not match wait for a person, who picks the record from
// ranked suggestions. Every commit and hand match is in the ledger.
import { sampleName } from '../pack-files.ts';
import { can, canSee, type User } from '../policy.ts';
import { createRecord, getRecord, listRecords, type RecordRow } from '../records.ts';
import { record as ledger } from '../ledger.ts';
import { canWrite, entityFor, isInstalled, updateRecordAs, validate, ValidationError, type Actor } from '../modules/registry.ts';
import { formatValue, getField, type Bi, type EntityDef } from '../modules/manifest.ts';
import { matches } from '../modules/dashboard-def.ts';
import { localToday } from '../modules/compute.ts';
import { deleteFile, saveFile } from '../modules/store.ts';
import { encodingNote, ImportFileError, parseFile, type ParsedLine } from './parse.ts';
import { dropStalePreviews, getImport, getRun, importsFor, insertRun, markCommitted, recentRuns } from './store.ts';
import { createdWorkflows } from '../routines/store.ts';
import type { ImportDef, LineStatus, MatchRule } from './types.ts';

/** A refusal, in English (the message) and Arabic; details are the rows behind it, in both languages too. */
export class ImportError extends Error {
  ar: string;
  status: number;
  details?: string[];
  detailsAr?: string[];
  constructor(message: string, ar: string, status = 400, details?: string[], detailsAr?: string[]) {
    super(message);
    this.ar = ar;
    this.status = status;
    this.details = details;
    this.detailsAr = detailsAr;
  }
}

// ---- placeholders and comparison -----------------------------------------------------------------
function lookup(key: string, data: Record<string, any>) {
  if (key === 'today') return localToday();
  return key.split('.').reduce<any>((o, k) => (o == null ? undefined : o[k]), data);
}
/** "{{field}}" keeps the value's type; text with placeholders becomes text. */
export function fillValue(v: any, data: Record<string, any>): any {
  if (typeof v !== 'string') return v;
  const whole = /^\{\{\s*([\w.]+)\s*\}\}$/.exec(v);
  if (whole) return lookup(whole[1], data) ?? null;
  return v.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_, k) => String(lookup(k, data) ?? ''));
}
const fillAll = (o: Record<string, any>, data: Record<string, any>) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, fillValue(v, data)]));

const numeric = (v: any) => (typeof v === 'number' ? v : typeof v === 'string' && /^-?[\d,]+(\.\d+)?$/.test(v.trim()) ? Number(v.replace(/,/g, '')) : NaN);
export function same(a: any, b: any) {
  if (a == null || b == null || a === '' || b === '') return false;
  const x = numeric(a), y = numeric(b);
  if (Number.isFinite(x) && Number.isFinite(y)) return Math.abs(x - y) < 0.005;
  return String(a).trim().toLowerCase() === String(b).trim().toLowerCase();
}

const plain = (v: any) =>
  String(v ?? '')
    .toLowerCase()
    .replace(/\b(l\.?l\.?c|pjsc|fze|est|co)\b\.?/g, '')
    .replace(/[^a-z0-9\u0600-\u06ff]+/g, '');
/** Close but not equal, for ranking suggestions: a name that contains the other, or an amount within 10%. */
export function near(a: any, b: any) {
  if (a == null || b == null || a === '' || b === '' || same(a, b)) return false;
  const x = numeric(a), y = numeric(b);
  if (Number.isFinite(x) && Number.isFinite(y)) return x > 0 && y > 0 && Math.abs(x - y) / Math.max(x, y) <= 0.1;
  const p = plain(a), q = plain(b);
  return p.length >= 4 && q.length >= 4 && (p.includes(q) || q.includes(p));
}

const label = (e: EntityDef | undefined, lang: 'en' | 'ar', fb: string) => (e ? (lang === 'ar' ? e.label.ar || e.label.en : e.label.en) : fb);
function describe(e: EntityDef | undefined, want: Record<string, any>, lang: 'en' | 'ar') {
  return Object.entries(want)
    .map(([k, v]) => {
      const f = e && getField(e, k);
      const name = f ? (lang === 'ar' ? f.label.ar || f.label.en : f.label.en).toLowerCase() : k;
      return `${name} ${f ? formatValue(f, v, lang) : String(v ?? '')}`;
    })
    .join(lang === 'ar' ? '، ' : ', ');
}

// ---- matching ----------------------------------------------------------------------------------------
export interface Outcome {
  status: LineStatus | 'duplicate';
  rule?: string;
  target?: { id: string; title: string };
  reason: Bi;
  candidates?: number;
}

/** Matches lines for one person (they only match records they may see), remembering what is taken.
 *  A record is taken once per link field, so a cheque can have its deposit line and its return line. */
class Matcher {
  private rows = new Map<string, RecordRow[]>();
  private taken = new Map<string, number>(); // link:target id → row in this file
  private linked = new Set<string>(); // link:target id that earlier imports already matched
  private seen = new Set<string>(); // unique values earlier in this file
  private known = new Set<string>(); // unique values already imported
  constructor(private def: ImportDef, private user: User) {
    const lines = listRecords(null, { module: def.module, entity: def.entity, limit: 100_000 });
    const links = [...new Set(def.match.map((r) => r.link).filter(Boolean) as string[])];
    for (const l of lines) {
      for (const k of links) if (l.data[k]) this.linked.add(`${k}:${l.data[k]}`);
      if (def.unique && l.data[def.unique] != null) this.known.add(String(l.data[def.unique]).trim().toLowerCase());
    }
  }
  records(module: string, entity: string) {
    const key = `${module}.${entity}`;
    if (!this.rows.has(key)) this.rows.set(key, listRecords(this.user, { module, entity, limit: 100_000 }));
    return this.rows.get(key)!;
  }
  isLinked(id: string, link?: string) {
    return this.linked.has(`${link || ''}:${id}`);
  }
  outcome(line: ParsedLine): Outcome {
    const def = this.def;
    if (def.unique && line.data[def.unique] != null) {
      const key = String(line.data[def.unique]).trim().toLowerCase();
      if (this.known.has(key) || this.seen.has(key)) {
        const f = entityFor(def.module, def.entity) && getField(entityFor(def.module, def.entity)!, def.unique);
        const name = f ? f.label : { en: def.unique, ar: def.unique };
        return { status: 'duplicate', reason: { en: `Already imported (same ${name.en.toLowerCase()}).`, ar: `مستورد من قبل (نفس «${name.ar || name.en}»).` } };
      }
      this.seen.add(key);
    }
    const rule = def.match.find((r) => matches(line.data, r.when));
    // A line waits for a match only when someone can give it one: by a rule, or by hand with a rule that says where
    // to look and what to link (as the record page's "Match by hand" needs). Otherwise it comes in as it is (#1058).
    const byHand = def.match.some((r) => r.find && r.link);
    if (!rule && !def.match.length) return { status: 'skipped', reason: { en: 'This import brings lines in as they are: it matches them to no other record.', ar: 'يُدخل هذا الاستيراد البنود كما هي، ولا يربطها بسجلات أخرى.' } };
    if (!rule && !byHand) return { status: 'skipped', reason: { en: 'No rule covers this kind of line, so it comes in as it is.', ar: 'لا تشمل أي قاعدة هذا النوع من البنود، فيُدخل كما هو.' } };
    if (!rule) return { status: 'unmatched', reason: { en: 'Sullam has no rule for this kind of line.', ar: 'لا توجد لدى سُلّم قاعدة لهذا النوع من البنود.' } };
    if (rule.status === 'skipped') return { status: 'skipped', rule: rule.id, reason: rule.reason || { en: 'Nothing to match for this kind of line.', ar: 'لا يلزم ربط هذا النوع من البنود.' } };
    if (!rule.find && !byHand) return { status: 'skipped', rule: rule.id, reason: { en: 'This rule does not say where to look, so the line comes in as it is.', ar: 'لا تحدد هذه القاعدة أين يُبحث، فيُدخل البند كما هو.' } };
    if (!rule.find) return { status: 'unmatched', rule: rule.id, reason: { en: 'This rule does not say where to look.', ar: 'لا تحدد هذه القاعدة أين يُبحث.' } };
    const want = fillAll(rule.find.where, line.data);
    const te = entityFor(rule.find.module, rule.find.entity);
    const fits = this.records(rule.find.module, rule.find.entity).filter((r) => Object.entries(want).every(([k, v]) => same(r.data[k], v)));
    const key = (id: string) => `${rule.link || ''}:${id}`;
    const free = fits.filter((r) => !this.linked.has(key(r.id)) && !this.taken.has(key(r.id)));
    if (free.length === 1) {
      this.taken.set(key(free[0].id), line.n);
      return {
        status: 'matched',
        rule: rule.id,
        target: { id: free[0].id, title: free[0].title },
        reason: { en: `Matched to ${label(te, 'en', 'record')} ${free[0].title}.`, ar: `رُبط بـ${label(te, 'ar', 'السجل')} ${free[0].title}.` },
      };
    }
    if (free.length > 1)
      return { status: 'unmatched', rule: rule.id, candidates: free.length, reason: { en: `${free.length} records fit equally well. Pick the right one.`, ar: `${free.length} سجلات مطابقة بالقدر نفسه. اختر الصحيح.` } };
    if (fits.length) {
      const row = this.taken.get(key(fits[0].id));
      return row
        ? { status: 'unmatched', rule: rule.id, reason: { en: `Its ${label(te, 'en', 'record').toLowerCase()} ${fits[0].title} was already matched to row ${row} of this file.`, ar: `${label(te, 'ar', 'السجل')} ${fits[0].title} مرتبط بالسطر ${row} من هذا الملف.` } }
        : { status: 'unmatched', rule: rule.id, reason: { en: `Its ${label(te, 'en', 'record').toLowerCase()} ${fits[0].title} was matched by an earlier import.`, ar: `${label(te, 'ar', 'السجل')} ${fits[0].title} مرتبط باستيراد سابق.` } };
    }
    return {
      status: 'unmatched',
      rule: rule.id,
      reason: { en: `No ${label(te, 'en', 'record').toLowerCase()} with ${describe(te, want, 'en')}.`, ar: `لا يوجد ${label(te, 'ar', 'سجل')} بـ${describe(te, want, 'ar')}.` },
    };
  }
}

// ---- permissions -------------------------------------------------------------------------------------
function usable(def: ImportDef | undefined, user: User): ImportDef {
  if (!def) throw new ImportError('This import does not exist.', 'هذا الاستيراد غير موجود.', 404);
  const e = entityFor(def.module, def.entity);
  if (!e || !isInstalled(def.module)) throw new ImportError('The app this import fills is not installed.', 'التطبيق الذي يملؤه هذا الاستيراد غير مثبّت.', 409);
  if (!canWrite(user, e.classification, e.acl)) throw new ImportError(`${user.name} cannot add ${e.plural.en.toLowerCase()}.`, `لا صلاحية لدى ${user.name} لإضافة «${e.plural.ar || e.plural.en}».`, 403);
  if (def.roles && !user.roles.some((r) => def.roles!.includes(r)) && !can(user, 'admin')) throw new ImportError(`Only ${def.roles.join(', ')} may run this import.`, `لا يشغّل هذا الاستيراد إلا ${def.roles.join('، ')}.`, 403);
  return def;
}
export function importsForUser(user: User, module: string, entity: string) {
  return importsFor(module, entity).filter((d) => {
    try {
      usable(d, user);
      return true;
    } catch {
      return false;
    }
  });
}

const COUNT_KEYS = ['matched', 'unmatched', 'skipped', 'duplicate'] as const;
function countOf(outcomes: Outcome[], ignored: number) {
  const c: Record<string, number> = { total: outcomes.length, ignored };
  for (const k of COUNT_KEYS) c[k] = outcomes.filter((o) => o.status === k).length;
  return c;
}

// ---- preview -------------------------------------------------------------------------------------------
export async function preview(user: User, importId: string, file: { name: string; type?: string; buf: Buffer }) {
  const def = usable(getImport(importId), user);
  for (const id of dropStalePreviews()) deleteFile(id);
  let parsed;
  try {
    parsed = await parseFile(def, file.name, file.buf);
  } catch (e) {
    if (e instanceof ImportFileError) throw new ImportError(e.message, e.ar, 422, e.details, e.detailsAr);
    throw e;
  }
  const m = new Matcher(def, user);
  const outcomes = parsed.lines.map((l) => m.outcome(l));
  const counts = countOf(outcomes, parsed.skipped);
  if (parsed.unreadable.length) counts.unreadable = parsed.unreadable.length;
  // The checks confirm runs, run now, so a line it would refuse is marked here and not found after (issue 790).
  const { problems } = checkLines(def, file.name, parsed.lines, outcomes);
  const refusedAt = new Map(problems.map((p) => [p.row, p] as const));
  if (problems.length) counts.refused = problems.length;
  const saved = saveFile(file.name, file.type || 'text/csv', new Uint8Array(file.buf), user.id);
  const runId = insertRun({ import_id: def.id, file_name: file.name, file_id: saved.id, by: user.id, lines: parsed.lines, counts });
  return {
    runId,
    file: file.name,
    import: { id: def.id, name: def.name },
    counts,
    preview: def.preview,
    amount: def.amount || null,
    typeField: def.typeField || null,
    // How a text file was read, when it was not UTF-8, and the cells whose letters were lost (issue 788).
    encoding: encodingNote(parsed.encoding),
    unreadable: parsed.unreadable.slice(0, 20),
    // What confirming starts: by default nothing, since the lines are past records (issue 787).
    workflows: { run: def.runWorkflows, list: createdWorkflows(def.module, def.entity) },
    refused: problems.slice(0, 20),
    lines: parsed.lines.slice(0, 1000).map((l, i) => {
      const p = refusedAt.get(l.n);
      return { n: l.n, data: l.data, type: l.type, ...outcomes[i], ...(p ? { refused: { en: p.en, ar: p.ar } } : {}) };
    }),
  };
}

/** Each line as confirm will write it, or why confirm will refuse it. Preview and confirm both run this. */
function checkLines(def: ImportDef, fileName: string, lines: ParsedLine[], outcomes: Outcome[]) {
  const e = entityFor(def.module, def.entity)!;
  const writes: { line: ParsedLine; o: Outcome; rule?: MatchRule; data: Record<string, any> }[] = [];
  const problems: { row: number; en: string; ar: string }[] = [];
  lines.forEach((line, i) => {
    const o = outcomes[i];
    if (o.status === 'duplicate') return;
    const rule = def.match.find((x) => x.id === o.rule);
    const input: Record<string, any> = { ...line.data };
    if (def.statusField) input[def.statusField] = o.status;
    if (def.noteField) input[def.noteField] = o.reason.en;
    if (def.batchField) input[def.batchField] = fileName;
    if (o.target && rule?.link) input[rule.link] = o.target.id;
    const { data, errors } = validate(def.module, e, input, false);
    if (errors.length) problems.push({ row: line.n, en: errors.map((x) => x.en).join(' '), ar: errors.map((x) => x.ar || x.en).join(' ') });
    else writes.push({ line, o, rule, data });
  });
  return { writes, problems };
}

// ---- commit --------------------------------------------------------------------------------------------
export function commit(user: User, runId: string, opts: { unreadable?: string } = {}) {
  const r = getRun(runId);
  if (!r) throw new ImportError('This preview has expired. Choose the file again.', 'انتهت صلاحية هذه المعاينة. اختر الملف مرة أخرى.', 404);
  if (r.status !== 'preview') throw new ImportError('This file was already imported.', 'استُورد هذا الملف من قبل.', 409);
  if (r.by !== user.id) throw new ImportError('Only the person who read the file can import it.', 'لا يستورد الملف إلا من قرأه.', 403);
  // Cells whose letters were lost are imported only when the person says so, after seeing them in the preview.
  const lost = Number(r.counts.unreadable) || 0;
  if (lost && opts.unreadable !== 'import')
    throw new ImportError(
      `${lost === 1 ? '1 cell' : `${lost} cells`} of this file cannot be read, so nothing was imported. Save the file again as "CSV UTF-8", or import it as it is.`,
      `${lost === 1 ? 'خلية واحدة' : lost === 2 ? 'خليتان' : `${lost} خلايا`} في هذا الملف لا تُقرأ، فلم يُستورد شيء. احفظ الملف مرة أخرى بصيغة «CSV UTF-8»، أو استورده كما هو.`,
      409,
    );
  const def = usable(getImport(r.import_id), user);
  const e = entityFor(def.module, def.entity)!;
  const lines = r.lines as ParsedLine[];
  const m = new Matcher(def, user);
  const outcomes = lines.map((l) => m.outcome(l));
  // Check every line before writing any, so a bad file leaves nothing half-imported.
  const { writes, problems } = checkLines(def, r.file_name, lines, outcomes);
  if (problems.length)
    throw new ImportError(
      `Nothing was imported: ${problems.length} ${problems.length === 1 ? 'line has' : 'lines have'} a problem.`,
      `لم يُستورد شيء، ففي ${problems.length} من البنود مشكلة.`,
      422,
      problems.slice(0, 20).map((p) => `Row ${p.row}: ${p.en}`),
      problems.slice(0, 20).map((p) => `السطر ${p.row}: ${p.ar}`),
    );
  const actor: Actor = { kind: 'user', user };
  const created: RecordRow[] = [];
  const updated: string[] = [];
  const note = `Imported from ${r.file_name}`;
  // Changes to one record are merged in file order and applied once, so a cheque deposited and
  // returned on the same statement goes straight to its final state.
  const changes = new Map<string, { set: Record<string, any>; notes: string[] }>();
  for (const w of writes) {
    const rec = createRecord({ module: def.module, entity: def.entity, data: w.data }, { by: user.id, byType: 'user', note, noWorkflows: !def.runWorkflows });
    created.push(rec);
    if (w.o.status === 'matched' && w.o.target && w.rule) {
      const vars = { ...w.line.data, line: { title: rec.title, file: r.file_name } };
      const c = changes.get(w.o.target.id) || { set: {}, notes: [] };
      for (const t of w.rule.then) Object.assign(c.set, fillAll(t.set, vars));
      c.notes.push(w.rule.note ? fillValue(w.rule.note.en, vars) : `Matched to ${e.label.en.toLowerCase()} ${rec.title} from ${r.file_name}.`);
      changes.set(w.o.target.id, c);
    }
  }
  for (const [id, c] of changes) {
    if (!Object.keys(c.set).length) continue;
    try {
      updateRecordAs(actor, id, c.set, { note: c.notes.join(' ') });
      updated.push(id);
    } catch (err) {
      console.warn('[imports] could not update', id, err instanceof ValidationError ? err.errors : (err as Error).message);
    }
  }
  const counts = countOf(outcomes, r.counts.ignored || 0);
  if (lost) counts.unreadable = lost;
  markCommitted(r.id, counts);
  ledger({
    actor: user.id,
    actorType: 'user',
    action: 'import.committed',
    subject: r.id,
    summary: `${user.name} imported ${created.length} ${e.plural.en.toLowerCase()} from ${r.file_name}: ${counts.matched} matched, ${counts.unmatched} waiting for a match, ${counts.skipped} not to match${counts.duplicate ? `, ${counts.duplicate} already imported` : ''}.${def.runWorkflows ? '' : ' They are past records: no workflow was started for them.'}${lost ? ` ${lost} ${lost === 1 ? 'cell' : 'cells'} could not be read and ${lost === 1 ? 'was' : 'were'} imported as ${lost === 1 ? 'it was' : 'they were'}, as ${user.name} chose.` : ''}`,
    data: { import: def.id, file: r.file_name, fileId: r.file_id, counts, updated: [...new Set(updated)].length, workflows: def.runWorkflows, ...(lost ? { unreadable: lost } : {}) },
  });
  return { runId: r.id, counts, created: created.length, updated: [...new Set(updated)].length, list: `/apps/${def.module}/${def.entity}` };
}

// ---- matching by hand ---------------------------------------------------------------------------------
function lineContext(user: User, lineId: string) {
  const line = getRecord(lineId);
  if (!line || !canSee(user, line.classification, line.acl)) throw new ImportError('This line is not available.', 'هذا البند غير متاح.', 404);
  const def = importsFor(line.module, line.entity)[0];
  if (!def) throw new ImportError('This record did not come from an import.', 'لم يأتِ هذا السجل من استيراد.', 404);
  const rules = def.match.filter((x) => x.find && x.link);
  const own = rules.find((x) => matches(line.data, x.when));
  return { line, def, rules: own ? [own, ...rules.filter((x) => x !== own)] : rules, own };
}

const ruleView = (r: MatchRule) => {
  const te = entityFor(r.find!.module, r.find!.entity);
  return { id: r.id, label: r.label || (te ? te.label : { en: r.find!.entity }), entity: te?.label || { en: r.find!.entity } };
};

/** Records worth suggesting for an unmatched line, best first, with the fields that agree. */
export function candidates(user: User, lineId: string, ruleId?: string | null, q?: string | null) {
  const { line, def, rules, own } = lineContext(user, lineId);
  const rule = (ruleId && rules.find((x) => x.id === ruleId)) || rules[0];
  if (!rule) return { rules: [], items: [] };
  const te = entityFor(rule.find!.module, rule.find!.entity);
  const want = { ...fillAll(rule.find!.where, line.data), ...fillAll(rule.hint, line.data) };
  const m = new Matcher(def, user);
  const keys = rule.suggest.length ? rule.suggest : Object.keys(want);
  const text = String(q || '').trim().toLowerCase();
  const items = m
    .records(rule.find!.module, rule.find!.entity)
    .filter((r) => !m.isLinked(r.id, rule.link))
    .map((r) => {
      const agree = keys.filter((k) => same(r.data[k], want[k]));
      const close = keys.filter((k) => near(r.data[k], want[k]));
      return { r, agree, close, score: agree.length + close.length / 2 };
    })
    .filter((x) => (text ? x.r.title.toLowerCase().includes(text) || JSON.stringify(x.r.data).toLowerCase().includes(text) : x.score > 0))
    .sort((a, b) => b.score - a.score || a.r.title.localeCompare(b.r.title))
    .slice(0, 8)
    .map(({ r, agree, close }) => ({
      id: r.id,
      title: r.title,
      fields: Object.keys(want).map((k) => {
        const f = te && getField(te, k);
        return { id: k, label: f?.label || { en: k }, value: f ? formatValue(f, r.data[k], 'en') : String(r.data[k] ?? ''), same: agree.includes(k) || same(r.data[k], want[k]), close: close.includes(k) || near(r.data[k], want[k]) };
      }),
    }));
  return { rule: rule.id, own: own?.id || null, rules: rules.map(ruleView), want: Object.entries(want).map(([k, v]) => ({ id: k, label: (te && getField(te, k)?.label) || { en: k }, value: te && getField(te, k) ? formatValue(getField(te, k), v, 'en') : String(v ?? '') })), items };
}

export function matchByHand(user: User, lineId: string, input: { targetId: string; rule?: string | null }) {
  const { line, def, rules } = lineContext(user, lineId);
  const sf = def.statusField;
  if (sf && line.data[sf] !== 'unmatched') throw new ImportError('This line is already matched or does not need a match.', 'هذا البند مربوط من قبل، أو لا يحتاج إلى ربط.', 409);
  const target = getRecord(String(input.targetId || ''));
  if (!target || !canSee(user, target.classification, target.acl)) throw new ImportError('That record is not available.', 'ذلك السجل غير متاح.', 404);
  const rule = rules.find((x) => (input.rule ? x.id === input.rule : x.find!.module === target.module && x.find!.entity === target.entity));
  if (!rule || rule.find!.module !== target.module || rule.find!.entity !== target.entity) throw new ImportError('This line cannot be matched to that kind of record.', 'لا يمكن ربط هذا البند بهذا النوع من السجلات.', 400);
  const m = new Matcher(def, user);
  if (m.isLinked(target.id, rule.link)) throw new ImportError(`${target.title} is already matched to another line.`, `«${target.title}» مربوط ببند آخر من قبل.`, 409);
  const actor: Actor = { kind: 'user', user };
  const e = entityFor(line.module, line.entity)!;
  const patch: Record<string, any> = { [rule.link!]: target.id };
  if (sf) patch[sf] = 'matched_by_hand';
  if (def.noteField) patch[def.noteField] = `Matched by hand by ${user.name}.`;
  updateRecordAs(actor, line.id, patch, { note: `Matched by hand to ${target.title}.` });
  const vars = { ...line.data, line: { title: line.title } };
  for (const t of rule.then) updateRecordAs(actor, target.id, fillAll(t.set, vars), { note: `Matched by hand to ${e.label.en.toLowerCase()} ${line.title} by ${user.name}.` });
  ledger({
    actor: user.id,
    actorType: 'user',
    action: 'import.matched_by_hand',
    subject: line.id,
    summary: `${user.name} matched ${e.label.en.toLowerCase()} ${line.title} to ${target.title} by hand.`,
    data: { import: def.id, rule: rule.id, target: target.id },
  });
  return { ok: true, line: getRecord(line.id), target: { id: target.id, title: target.title } };
}

/** What the record page shows for a line that came from an import. */
export function lineExtra(user: User, rec: RecordRow) {
  const def = importsFor(rec.module, rec.entity)[0];
  if (!def) return undefined;
  const status = def.statusField ? rec.data[def.statusField] : null;
  const e = entityFor(rec.module, rec.entity);
  return {
    import: def.id,
    name: def.name,
    status,
    note: def.noteField ? rec.data[def.noteField] || null : null,
    canMatch: status === 'unmatched' && !!e && canWrite(user, rec.classification, rec.acl) && def.match.some((x) => x.find && x.link),
  };
}

export function importView(def: ImportDef) {
  const e = entityFor(def.module, def.entity);
  return {
    id: def.id,
    name: def.name,
    description: def.description || null,
    target: { module: def.module, entity: def.entity, label: e?.plural || { en: def.entity } },
    statusField: def.statusField || null,
    typeField: def.typeField || null,
    // Whether any line can be matched to another record, by a rule or by hand: when none can, the page counts
    // lines, not matches (#1058).
    matches: def.match.some((r) => !!r.find),
    preview: def.preview,
    amount: def.amount || null,
    columns: Object.values(def.columns).map((c) => c.from[0]),
    accept: def.format === 'csv' ? '.csv,.txt' : def.format === 'xlsx' ? '.xlsx' : '.csv,.txt,.xlsx',
    recent: recentRuns(def.id),
    sample: sampleName(def.sample),
  };
}
