// Reading, checking and confirming documents. Reading saves the files and suggests values; nothing
// is created until a person confirms each document. Checks run again on confirm, so what the person
// saw is what is recorded, and accepting a document that fails a blocking check needs a reason.
import path from 'node:path';
import { canSee, type User } from '../policy.ts';
import { getRecord, listRecords, type RecordRow } from '../records.ts';
import { record as ledger } from '../ledger.ts';
import { addNoteAs, canWrite, createRecordAs, entityFor, isInstalled, validate, type Actor } from '../modules/registry.ts';
import { formatValue, getField, type Bi } from '../modules/manifest.ts';
import { matches } from '../modules/dashboard-def.ts';
import { getFile, saveFile } from '../modules/store.ts';
import { fillValue, same } from '../imports/engine.ts';
import { parseDate, parseNumber } from '../imports/parse.ts';
import { recognize, ocrEnabled } from '../kb/ocr.ts';
import { parseFile } from '../kb/ingest.ts';
import { insertSignal } from '../desks/store.ts';
import { getDocumentFor, readDocument } from '../kb/api.ts';
import { packSample, sampleName } from '../pack-files.ts';
import { getReviewDef, reviewsFor } from './store.ts';
import type { CheckDef, ReviewDef } from './types.ts';

export const MAX_REVIEW_BYTES = 20 * 1024 * 1024;
const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.tif', '.tiff']);

export class ReviewError extends Error {
  status: number;
  details?: string[];
  constructor(message: string, status = 400, details?: string[]) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

// ---- permissions -------------------------------------------------------------------------------------
function usable(def: ReviewDef | undefined, user: User, parentId: string) {
  if (!def) throw new ReviewError('This document check does not exist.', 404);
  const parent = getRecord(String(parentId || ''));
  if (!parent || !canSee(user, parent.classification, parent.acl)) throw new ReviewError('This record is not available.', 404);
  if (parent.module !== def.parent.module || parent.entity !== def.parent.entity) throw new ReviewError('This document check does not apply to this record.', 400);
  const ce = entityFor(def.creates.module, def.creates.entity);
  if (!ce || !isInstalled(def.creates.module)) throw new ReviewError('The app these documents go into is not installed.', 409);
  if (!canWrite(user, ce.classification, ce.acl)) throw new ReviewError(`${user.name} cannot add ${ce.plural.en.toLowerCase()}.`, 403);
  return { def, parent, ce };
}
/** One of the pack's sample files for a check this person can run on the record, for walk-throughs. */
export async function reviewSample(user: User, id: string, parentId: string, n: number) {
  const def = getReviewDef(id);
  usable(def, user, parentId);
  const rel = def!.samples?.[n];
  return rel ? packSample(rel) : null;
}
/** Document checks this person can run on one record, for the record page. */
export function reviewsExtra(user: User, rec: RecordRow) {
  const list = reviewsFor(rec.module, rec.entity).filter((d) => {
    try {
      usable(d, user, rec.id);
      return true;
    } catch {
      return false;
    }
  });
  if (!list.length) return undefined;
  return list.map((d) => {
    const ce = entityFor(d.creates.module, d.creates.entity)!;
    const names = (d.samples || []).map(sampleName);
    const samples = names.every(Boolean) ? (names as string[]) : [];
    return { id: d.id, name: d.name, description: d.description || null, button: d.button || d.name, accept: d.accept.join(','), maxFiles: d.maxFiles, creates: ce.plural, open: d.children ? openChildren(d, user, rec).length : null, samples };
  });
}

// ---- reading -----------------------------------------------------------------------------------------
async function readText(buf: Buffer, name: string, user: User, cls: any): Promise<{ text: string; engine: string | null; confidence: number | null; note?: string }> {
  const ext = path.extname(name).toLowerCase();
  if (IMAGE_EXT.has(ext)) {
    if (!ocrEnabled()) return { text: '', engine: null, confidence: null, note: 'Text recognition is switched off (Settings → Reading files), so type the values from the scan.' };
    const r = await recognize(buf, { dataClass: cls, userId: user.id });
    return r ? { text: r.text, engine: r.engine, confidence: r.confidence, ...(r.note ? { note: r.note } : {}) } : { text: '', engine: null, confidence: null };
  }
  const parsed = await parseFile(name, buf, { title: path.basename(name), classification: cls, createdBy: user.id });
  const text = parsed.chunks.map((c) => [c.heading, c.text].filter(Boolean).join('\n')).join('\n\n');
  const ocr = (parsed.meta as any)?.ocr;
  return { text, engine: ocr?.engine || (ext === '.pdf' ? 'PDF text' : 'File text'), confidence: ocr?.confidence ?? null };
}

const tidy = (s: string) => s.replace(/\s+/g, ' ').trim();
/** Values the definition's patterns find in the text. Missing values stay null for the person to fill. */
export function extract(def: ReviewDef, text: string) {
  const out: Record<string, any> = {};
  for (const f of def.read) {
    let raw: string | null = null;
    let hit = false;
    for (const p of f.patterns) {
      const m = p.exec(text);
      if (!m) continue;
      hit = true;
      raw = m.groups?.v ?? m[1] ?? m[0];
      break;
    }
    if (f.type === 'boolean') out[f.id] = hit;
    else if (raw == null) out[f.id] = null;
    else if (f.type === 'number') out[f.id] = parseNumber(tidy(raw)) ?? null;
    else if (f.type === 'date') out[f.id] = parseDate(tidy(raw), f.date_format || 'DD/MM/YYYY', false);
    else out[f.id] = tidy(raw);
  }
  return out;
}

/** Fields typed or corrected by a person, coerced to the definition's types. */
function cleanFields(def: ReviewDef, input: Record<string, any> = {}) {
  const out: Record<string, any> = {};
  for (const f of def.read) {
    const v = input[f.id];
    if (f.type === 'boolean') out[f.id] = v === true || v === 'true' || v === 'yes';
    else if (v == null || v === '') out[f.id] = null;
    else if (f.type === 'number') out[f.id] = typeof v === 'number' ? v : parseNumber(String(v)) ?? null;
    else if (f.type === 'date') out[f.id] = /^\d{4}-\d{2}-\d{2}$/.test(String(v)) ? String(v) : parseDate(String(v), f.date_format || 'DD/MM/YYYY', false);
    else out[f.id] = tidy(String(v)).slice(0, 500);
  }
  return out;
}

// ---- pairing with the right item ----------------------------------------------------------------------
const day = (s: any) => (s ? Date.parse(String(s).slice(0, 10) + 'T00:00:00Z') : NaN);
const gapDays = (a: any, b: any) => Math.round(Math.abs(day(a) - day(b)) / 86_400_000);

/** Items under the record that still need a document (none accepted for them yet). */
function openChildren(def: ReviewDef, user: User, parent: RecordRow) {
  const ch = def.children;
  if (!ch) return [];
  const kids = listRecords(user, { module: ch.module, entity: ch.entity, limit: 100_000 }).filter((r) => r.data[ch.link] === parent.id && matches(r.data, ch.where));
  const c = def.creates;
  if (!c.child) return kids;
  const done = new Set(
    listRecords(null, { module: c.module, entity: c.entity, limit: 100_000 })
      .filter((r) => r.data[c.child!] && matches(r.data, c.active))
      .map((r) => String(r.data[c.child!])),
  );
  return kids.filter((k) => !done.has(k.id));
}

function pairChild(def: ReviewDef, fields: Record<string, any>, kids: RecordRow[], taken: Set<string>) {
  const mc = def.matchChild;
  const ch = def.children;
  if (!mc || !ch?.date || !mc.date) return null;
  const d = fields[mc.date];
  if (!d) return null;
  const amount = mc.amount ? fields[mc.amount] : null;
  const fit = kids
    .filter((k) => !taken.has(k.id) && k.data[ch.date!] && gapDays(k.data[ch.date!], d) <= mc.days)
    .map((k) => ({ k, gap: gapDays(k.data[ch.date!], d), exact: amount != null && ch.amount ? same(k.data[ch.amount], amount) : false }))
    .sort((a, b) => Number(b.exact) - Number(a.exact) || a.gap - b.gap);
  return fit[0]?.k || null;
}

// ---- checks ------------------------------------------------------------------------------------------
interface Ctx {
  doc: Record<string, any>;
  child: RecordRow | null;
  parent: RecordRow;
}
function valueAt(def: ReviewDef, p: string | undefined, ctx: Ctx): any {
  if (!p) return undefined;
  const parts = p.split('.');
  const rec = (r: RecordRow | null, keys: string[]): any => {
    if (!r) return undefined;
    if (!keys.length || keys[0] === 'title') return keys.length ? r.title : r.id;
    const v = r.data[keys[0]];
    if (keys.length === 1) return v;
    const ref = typeof v === 'string' ? getRecord(v) : undefined;
    return rec(ref || null, keys.slice(1));
  };
  if (parts[0] === 'child') return rec(ctx.child, parts.slice(1));
  if (parts[0] === 'parent') return rec(ctx.parent, parts.slice(1));
  if (parts[0] === 'doc') return ctx.doc[parts.slice(1).join('.')];
  if (def.read.some((f) => f.id === p)) return ctx.doc[p];
  return p; // a literal, e.g. "of: 0"
}
const empty = (v: any) => v == null || v === '' || (typeof v === 'number' && !Number.isFinite(v));
function bigrams(s: string) {
  const t = s.toLowerCase().replace(/\b(llc|l\.l\.c|ltd|co|company|est|establishment|the)\b/g, '').replace(/[^\p{L}\p{N}]+/gu, '');
  const out: string[] = [];
  for (let i = 0; i < t.length - 1; i++) out.push(t.slice(i, i + 2));
  return out;
}
export function similarity(a: string, b: string) {
  const x = bigrams(a), y = bigrams(b);
  if (!x.length || !y.length) return a.trim().toLowerCase() === b.trim().toLowerCase() ? 1 : 0;
  const pool = new Map<string, number>();
  for (const g of y) pool.set(g, (pool.get(g) || 0) + 1);
  let hit = 0;
  for (const g of x) {
    const n = pool.get(g) || 0;
    if (n) {
      hit++;
      pool.set(g, n - 1);
    }
  }
  return (2 * hit) / (x.length + y.length);
}

export interface CheckResult {
  id: string;
  label: Bi;
  severity: 'block' | 'warn';
  ok: boolean | null; // null: Sullam could not tell, so a person checks it by eye
  detail: Bi;
  cite: (Bi & { href?: string | null }) | null;
}

function readLabel(def: ReviewDef, p: string | undefined): Bi {
  const f = def.read.find((x) => x.id === (p || '').replace(/^doc\./, ''));
  return f ? f.label : { en: (p || '').split('.').pop()!.replace(/_/g, ' ') };
}
const fmt = (v: any) => (typeof v === 'number' ? v.toLocaleString('en-US', { maximumFractionDigits: 2 }) : String(v ?? ''));

function runCheck(def: ReviewDef, k: CheckDef, ctx: Ctx, batch: Record<string, any>[], selfIndex: number): CheckResult {
  const base = { id: k.id, label: k.label, severity: k.severity, cite: k.cite ? { en: k.cite.en, ...(k.cite.ar ? { ar: k.cite.ar } : {}) } : null };
  const a = valueAt(def, k.field, ctx);
  const b = valueAt(def, k.of, ctx);
  const name = readLabel(def, k.field);
  const unread: CheckResult = { ...base, ok: null, detail: { en: `Sullam could not read the ${name.en.toLowerCase()}. Check it on the scan.`, ar: `تعذّرت قراءة «${name.ar || name.en}». تحقق منه في الصورة.` } };
  const res = (ok: boolean, en: string, ar: string): CheckResult => ({ ...base, ok, detail: { en, ar } });
  switch (k.type) {
    case 'exists':
      return empty(a) ? res(false, `No ${name.en.toLowerCase()} found.`, `لم يُعثر على «${name.ar || name.en}».`) : res(true, `${name.en}: ${fmt(a)}.`, `${name.ar || name.en}: ${fmt(a)}.`);
    case 'truthy':
      return a ? res(true, `${name.en}: yes.`, `${name.ar || name.en}: نعم.`) : res(false, `${name.en}: not found.`, `${name.ar || name.en}: غير موجود.`);
    case 'falsy':
      return a ? res(false, `${name.en}: found.`, `${name.ar || name.en}: موجود.`) : res(true, `${name.en}: none.`, `${name.ar || name.en}: لا يوجد.`);
    case 'equals':
      if (empty(a)) return unread;
      if (empty(b)) return { ...base, ok: null, detail: { en: 'Nothing to compare it with yet.', ar: 'لا يوجد ما يُقارن به بعد.' } };
      return same(a, b) ? res(true, `${fmt(a)} matches.`, `${fmt(a)} مطابق.`) : res(false, `${fmt(a)} on the document, ${fmt(b)} expected.`, `${fmt(a)} في المستند، والمتوقع ${fmt(b)}.`);
    case 'within_days': {
      if (empty(a)) return unread;
      if (empty(b)) return { ...base, ok: null, detail: { en: 'No matching item to compare the date with.', ar: 'لا يوجد بند مطابق لمقارنة التاريخ.' } };
      const g = gapDays(a, b);
      const days = k.days ?? 15;
      return g <= days ? res(true, `${g} ${g === 1 ? 'day' : 'days'} from ${fmt(b)} (limit ${days}).`, `${g} يوم من ${fmt(b)} (الحد ${days}).`) : res(false, `${g} days from ${fmt(b)}, more than ${days}.`, `${g} يومًا من ${fmt(b)}، أكثر من ${days}.`);
    }
    case 'similar': {
      if (empty(a)) return unread;
      if (empty(b)) return { ...base, ok: null, detail: { en: 'Nothing to compare it with.', ar: 'لا يوجد ما يُقارن به.' } };
      const s = similarity(String(a), String(b));
      const min = k.min ?? 0.8;
      const pct = Math.round(s * 100);
      return s >= min ? res(true, `“${fmt(a)}” matches “${fmt(b)}” (${pct}%).`, `«${fmt(a)}» يطابق «${fmt(b)}» (${pct}%).`) : res(false, `“${fmt(a)}” does not match “${fmt(b)}” (${pct}%).`, `«${fmt(a)}» لا يطابق «${fmt(b)}» (${pct}%).`);
    }
    case 'one_of': {
      if (empty(a)) return unread;
      const text = ` ${String(a).toUpperCase().replace(/[^\p{L}\p{N}]+/gu, ' ')} `;
      const hit = (k.values || []).find((v) => text.includes(` ${v.toUpperCase()} `));
      return hit ? res(true, `${hit} is allowed.`, `${hit} مسموح.`) : res(false, `“${fmt(a)}” is not one of ${(k.values || []).join(', ')}.`, `«${fmt(a)}» ليس من ${(k.values || []).join('، ')}.`);
    }
    case 'unique': {
      const keys = k.fields?.length ? k.fields : [k.field || ''];
      const c = def.creates;
      const want = Object.fromEntries(keys.map((f) => [f, ctx.doc[c.fields[f] || f]]));
      if (Object.values(want).some(empty)) return { ...unread, detail: { en: 'Sullam needs every value to check for an earlier copy.', ar: 'يلزم كل القيم للتحقق من وجود نسخة سابقة.' } };
      const prior = listRecords(null, { module: c.module, entity: c.entity, limit: 100_000 }).find((r) => keys.every((f) => same(r.data[f], want[f])));
      if (prior) return res(false, `Already registered as ${prior.title}.`, `مسجل من قبل برقم ${prior.title}.`);
      const twin = batch.findIndex((d, i) => i !== selfIndex && keys.every((f) => same(d[c.fields[f] || f], want[f])));
      if (twin >= 0) return res(false, `Same as document ${twin + 1} in this upload.`, `مطابق للمستند ${twin + 1} في هذا التحميل.`);
      return res(true, 'Not registered before.', 'غير مسجل من قبل.');
    }
  }
}

/** The rule a check cites, opened at its section when the person may read that document. */
function withHref(user: User, k: CheckDef, r: CheckResult): CheckResult {
  if (!r.cite || !k.cite?.doc) return r;
  const sec = k.cite.section ? readDocument(user, k.cite.doc, k.cite.section)?.passages[0]?.href : null;
  return { ...r, cite: { ...r.cite, href: sec || getDocumentFor(user, k.cite.doc)?.href || null } };
}

function verdict(checks: CheckResult[]) {
  if (checks.some((c) => c.ok === false && c.severity === 'block')) return 'fail';
  if (checks.some((c) => c.ok === false || c.ok === null)) return 'look';
  return 'pass';
}

// ---- assessing a set of documents ----------------------------------------------------------------------
interface DocIn {
  fileId: string;
  fields?: Record<string, any>;
  child?: string | null; // a person's choice; undefined lets Sullam pair it
}
function childView(def: ReviewDef, r: RecordRow | null) {
  if (!r) return null;
  const ch = def.children!;
  const e = entityFor(ch.module, ch.entity);
  const f = (k?: string) => (k && e ? formatValue(getField(e, k), r.data[k], 'en') : null);
  return { id: r.id, title: r.title, date: ch.date ? r.data[ch.date] ?? null : null, dateText: f(ch.date), amount: ch.amount ? r.data[ch.amount] ?? null : null, amountText: f(ch.amount) };
}

function assessAll(def: ReviewDef, user: User, parent: RecordRow, docs: DocIn[]) {
  const kids = openChildren(def, user, parent);
  const taken = new Set<string>();
  const fields = docs.map((d) => cleanFields(def, d.fields));
  // People's choices first, then Sullam pairs the rest.
  const chosen = docs.map((d) => {
    if (d.child === undefined) return undefined;
    if (!d.child) return null;
    const k = kids.find((x) => x.id === d.child) || null;
    if (k) taken.add(k.id);
    return k;
  });
  return docs.map((d, i) => {
    const child = chosen[i] !== undefined ? chosen[i]! : pairChild(def, fields[i], kids, taken);
    if (child) taken.add(child.id);
    const ctx: Ctx = { doc: fields[i], child, parent };
    const checks = def.checks.map((k) => withHref(user, k, runCheck(def, k, ctx, fields, i)));
    return { fileId: d.fileId, fields: fields[i], child: childView(def, child), paired: chosen[i] === undefined && !!child, checks, verdict: verdict(checks) };
  });
}

function ownFile(user: User, fileId: string) {
  const f = getFile(String(fileId || ''));
  if (!f) throw new ReviewError('A document is no longer available. Upload it again.', 404);
  const by = (f as any).by;
  if (by && by !== user.id) throw new ReviewError('Only the person who uploaded a document can confirm it.', 403);
  return f;
}

function header(def: ReviewDef, user: User, parent: RecordRow) {
  return {
    id: def.id,
    name: def.name,
    parent: { id: parent.id, title: parent.title },
    fields: def.read.map((f) => ({ id: f.id, label: f.label, type: f.type })),
    children: def.children ? { label: entityFor(def.children.module, def.children.entity)?.label || { en: def.children.entity }, options: openChildren(def, user, parent).map((r) => childView(def, r)) } : null,
  };
}

export async function read(user: User, defId: string, parentId: string, files: { name: string; type?: string; buf: Buffer }[]) {
  const { def, parent } = usable(getReviewDef(defId), user, parentId);
  if (!files.length) throw new ReviewError('Choose at least one document.');
  if (files.length > def.maxFiles) throw new ReviewError(`Upload at most ${def.maxFiles} documents at a time.`);
  for (const f of files) {
    const ext = path.extname(f.name).toLowerCase();
    if (!def.accept.includes(ext)) throw new ReviewError(`${f.name}: only ${def.accept.join(', ')} files can be checked here.`, 415);
    if (f.buf.byteLength > MAX_REVIEW_BYTES) throw new ReviewError(`${f.name} is larger than 20 MB.`, 413);
  }
  const readings: { file: ReturnType<typeof saveFile>; fields: Record<string, any>; excerpt: string; engine: string | null; confidence: number | null; note: string | null }[] = [];
  for (const f of files) {
    const saved = saveFile(f.name, f.type || 'application/octet-stream', new Uint8Array(f.buf), user.id);
    let r: Awaited<ReturnType<typeof readText>>;
    try {
      r = await readText(f.buf, f.name, user, parent.classification);
    } catch (e) {
      r = { text: '', engine: null, confidence: null, note: `Sullam could not read this file: ${(e as Error).message}` };
    }
    readings.push({ file: saved, fields: extract(def, r.text), excerpt: r.text.slice(0, 1200), engine: r.engine, confidence: r.confidence, note: r.note || null });
  }
  const assessed = assessAll(def, user, parent, readings.map((x) => ({ fileId: x.file.id, fields: x.fields })));
  return {
    ...header(def, user, parent),
    docs: readings.map((x, i) => ({ ...assessed[i], file: x.file, excerpt: x.excerpt, engine: x.engine, confidence: x.confidence, note: x.note, read: { ...x.fields } })),
  };
}

export function assess(user: User, defId: string, parentId: string, docs: DocIn[]) {
  const { def, parent } = usable(getReviewDef(defId), user, parentId);
  for (const d of docs) ownFile(user, d.fileId);
  return { ...header(def, user, parent), docs: assessAll(def, user, parent, docs) };
}

interface Decision extends DocIn {
  accept: boolean;
  reason?: string;
}

export function confirm(user: User, defId: string, parentId: string, docs: Decision[]) {
  const { def, parent, ce } = usable(getReviewDef(defId), user, parentId);
  if (!docs?.length) throw new ReviewError('There is nothing to confirm.');
  const files = docs.map((d) => ownFile(user, d.fileId));
  const assessed = assessAll(def, user, parent, docs);
  const c = def.creates;
  const problems: string[] = [];
  const writes: { i: number; data: Record<string, any> }[] = [];
  docs.forEach((d, i) => {
    const a = assessed[i];
    if (!d.accept) return;
    const failed = a.checks.filter((k) => k.ok === false && k.severity === 'block');
    if (failed.length && !String(d.reason || '').trim()) problems.push(`${files[i].name}: say why you accept it although “${failed[0].label.en}” failed.`);
    const child = a.child ? getRecord(a.child.id)! : null;
    const vars = { doc: a.fields, child: child ? { ...child.data, id: child.id, title: child.title } : {}, parent: { ...parent.data, id: parent.id, title: parent.title } };
    const input: Record<string, any> = {};
    for (const [k, v] of Object.entries(c.set)) input[k] = fillValue(v, vars);
    for (const [to, from] of Object.entries(c.fields)) if (a.fields[from] != null) input[to] = a.fields[from];
    if (c.file) input[c.file] = { id: files[i].id, name: files[i].name, size: files[i].size, mime: files[i].mime };
    if (c.parent) input[c.parent] = parent.id;
    if (c.child && child) input[c.child] = child.id;
    const { data, errors } = validate(c.module, ce, input, false);
    if (errors.length) problems.push(`${files[i].name}: ${errors.map((x) => x.en).join(' ')}`);
    else writes.push({ i, data });
  });
  if (problems.length) throw new ReviewError(`Nothing was saved: ${problems.length === 1 ? 'one document needs' : `${problems.length} documents need`} attention.`, 422, problems);
  const actor: Actor = { kind: 'user', user };
  const created: { id: string; title: string; titleLabel?: Bi; file: string; overridden: boolean }[] = [];
  // Named by what the title is (e.g. "Deposit no."), so a new register number is not mistaken for the number read off the document.
  const titleLabel = ce.titleField ? getField(ce, ce.titleField)?.label : undefined;
  for (const w of writes) {
    const d = docs[w.i];
    const a = assessed[w.i];
    const failed = a.checks.filter((k) => k.ok === false && k.severity === 'block');
    const rec = createRecordAs(actor, c.module, c.entity, w.data, { note: `Accepted from ${files[w.i].name} after Sullam's document check${failed.length ? ` (overridden: ${String(d.reason).trim()})` : ''}.` });
    created.push({ id: rec.id, title: rec.title, titleLabel, file: files[w.i].name, overridden: !!failed.length });
    if (failed.length) {
      const reason = String(d.reason).trim().slice(0, 500);
      ledger({
        actor: user.id,
        actorType: 'user',
        action: 'review.override',
        subject: rec.id,
        summary: `${user.name} accepted ${files[w.i].name} as ${ce.label.en.toLowerCase()} ${rec.title} although ${failed.map((k) => `“${k.label.en}”`).join(', ')} failed: ${reason}`,
        data: { review: def.id, parent: parent.id, checks: failed.map((k) => k.id), reason, cite: failed.map((k) => k.cite?.en).filter(Boolean) },
      });
      if (def.desk && def.task) for (const k of failed) insertSignal({ desk_id: def.desk, task_id: def.task, case_ref: parent.title, by: user.id, kind: 'override', pattern: k.id, note: reason });
    }
  }
  const rejected = docs.map((d, i) => ({ d, i })).filter((x) => !x.d.accept);
  for (const { d, i } of rejected) {
    const failed = assessed[i].checks.filter((k) => k.ok === false);
    const why = String(d.reason || '').trim() || failed.map((k) => k.label.en).join(', ') || 'no reason given';
    ledger({
      actor: user.id,
      actorType: 'user',
      action: 'review.rejected',
      subject: parent.id,
      summary: `${user.name} rejected ${files[i].name} for ${parent.title}: ${why}.`,
      data: { review: def.id, fileId: files[i].id, checks: failed.map((k) => k.id) },
    });
    addNoteAs(actor, parent.id, `Rejected ${files[i].name} at the document check: ${why}.`, `رُفض المستند ${files[i].name} عند الفحص: ${why}.`);
  }
  ledger({
    actor: user.id,
    actorType: 'user',
    action: 'review.confirmed',
    subject: parent.id,
    summary: `${user.name} checked ${docs.length} ${docs.length === 1 ? 'document' : 'documents'} for ${parent.title}: ${created.length} accepted${created.some((x) => x.overridden) ? ` (${created.filter((x) => x.overridden).length} with a reason)` : ''}, ${rejected.length} rejected.`,
    data: { review: def.id, created: created.map((x) => x.id), rejected: rejected.length },
  });
  return { created, rejected: rejected.length, list: `/apps/${c.module}/${c.entity}` };
}
