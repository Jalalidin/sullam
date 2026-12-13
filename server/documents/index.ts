// Printable documents: a library template filled with one record (tax invoice, award letter, certificate),
// shown side by side in English and Arabic and printed from the browser. Each print is written to the
// ledger, so a reprint reads as copy 2 and the issuing person and date stay on record.
import { Hono } from 'hono';
import type { Feature } from '../feature.ts';
import { requireUser, type AppEnv } from '../auth.ts';
import { all, getSetting } from '../db.ts';
import { record as ledger } from '../ledger.ts';
import { getRecordFor, type RecordRow } from '../records.ts';
import type { User } from '../policy.ts';
import { entityFor, personName, registerRecordExtra } from '../modules/registry.ts';
import { formatValue, getField, type DocumentDef, type EntityDef } from '../modules/manifest.ts';
import { orgName } from '../modules/contact.ts';
import { normalizeConditions } from '../routines/define.ts';
import { evaluate, LETTER_VALUES, templateLetter } from '../routines/steps.ts';
import { getTemplate, longDate } from '../routines/templates.ts';
import type { Bi } from '../routines/types.ts';

/** Documents this record can print now: those whose conditions hold. */
export function documentsFor(rec: RecordRow, ent?: EntityDef) {
  const e = ent || entityFor(rec.module, rec.entity);
  return (e?.documents || []).filter((d) => !d.when || evaluate(normalizeConditions(d.when), rec, e).passed);
}

function issues(recId: string, docId: string) {
  return all<any>("SELECT at, actor, data_json FROM ledger WHERE action = 'document.issued' AND subject = ? ORDER BY seq", recId)
    .map((r) => ({ at: r.at, by: r.actor, data: JSON.parse(r.data_json || '{}') }))
    .filter((r) => r.data.doc === docId);
}

/** Each print with when it was made and who made it, named in both languages, for the copy line on a reprint (issue 740). */
const printed = (list: ReturnType<typeof issues>) =>
  list.map((x) => ({ ...x, on: { en: longDate(new Date(x.at), 'en'), ar: longDate(new Date(x.at), 'ar') }, by_name: { en: personName(x.by, 'en') || x.by, ar: personName(x.by, 'ar') || personName(x.by, 'en') || x.by } }));

/** Which side of a bilingual sheet the Arabic is on: the organisation's choice, not the screen's (issue 742). */
const arabicSide = (): 'right' | 'left' => (getSetting<Record<string, any>>('branding', {})?.letterArabicSide === 'left' ? 'left' : 'right');

function numberOf(rec: RecordRow, ent: EntityDef | undefined, d: DocumentDef) {
  const f = d.number && ent ? getField(ent, d.number) : undefined;
  const v = f ? rec.data[f.id] : null;
  return v != null && v !== '' ? String(formatValue(f!, v, 'en')) : rec.title;
}

// Names for the values the desks' and workflows' letters are given, which a record does not have.
const VALUE_LABEL: Record<string, Bi> = {
  approval: { en: 'Approval', ar: 'الاعتماد' },
  conditions: { en: 'Conditions', ar: 'الشروط' },
  fee_line: { en: 'Fee', ar: 'الرسوم' },
  policy_refs: { en: 'Policy references', ar: 'المراجع من السياسات' },
  missing_items: { en: 'Missing items', ar: 'النواقص' },
  reasons: { en: 'Reasons', ar: 'الأسباب' },
  appeal_by: { en: 'Appeal deadline', ar: 'آخر موعد للتظلم' },
};
const HOLE = /\{\{\s*([\w.]+)\s*\}\}/g;
const holes = (text: string) => [...text.matchAll(HOLE)].map((m) => m[1].replace(/^record\./, ''));

/** What a document could not fill, named for the reader: the entity's field label, else a known value, else its key. */
function missingOf(ent: EntityDef | undefined, keys: string[]) {
  return [...new Set(keys)].map((id) => {
    const f = ent ? getField(ent, id) : undefined;
    const label = f ? { en: f.label.en, ar: f.label.ar || f.label.en } : VALUE_LABEL[id] || { en: id.replace(/_/g, ' '), ar: id.replace(/_/g, ' ') };
    return { id, label };
  });
}

/**
 * Placeholders in a document's template that nothing fills: neither a field of its list, nor a value Sullam
 * gives every letter, nor one of the list's tables. The pack checker refuses such a document (issue 741).
 */
export function unknownPlaceholders(ent: EntityDef, text: string) {
  const ok = (k: string) => !!getField(ent, k) || LETTER_VALUES.includes(k) || (k.startsWith('table.') && (ent.tables || []).some((t) => `table.${t.id}` === k));
  return [...new Set(holes(text))].filter((k) => !ok(k));
}

function filled(user: User, rec: RecordRow, d: DocumentDef) {
  const ent = entityFor(rec.module, rec.entity);
  const tpl = getTemplate(d.template);
  // The document is dated when its original was printed, so every copy says the same; until then, today, as a draft.
  const original = issues(rec.id, d.id)[0];
  const at = original ? new Date(original.at) : new Date();
  const letter = tpl ? templateLetter(d.template, rec, user, at) : null;
  if (!tpl || !letter) return null;
  const org = { en: orgName('en'), ar: orgName('ar') };
  const put = (t: string) => t.replace(/\{\{\s*org_name\s*\}\}/g, org.en).replace(/\{\{\s*org_name_ar\s*\}\}/g, org.ar);
  const en = d.layout === 'ar' ? null : put(letter.en);
  const ar = d.layout === 'en' ? null : put(letter.ar);
  // Left unfilled, or nobody has signed the record off: the sheet names them and printing an original waits.
  const missing = missingOf(ent, [...(letter.awaitingApproval ? ['approval'] : []), ...holes(en || ''), ...holes(ar || '')]);
  return {
    id: d.id,
    title: d.title,
    layout: d.layout,
    number: numberOf(rec, ent, d),
    date: { at: at.toISOString(), en: longDate(at, 'en'), ar: longDate(at, 'ar'), draft: !original },
    arabicSide: arabicSide(),
    org,
    en,
    ar,
    missing,
    approver: letter.approver,
    record: { id: rec.id, title: rec.title, module: rec.module, entity: rec.entity, label: ent?.label || null },
  };
}

const router = new Hono<AppEnv>();
router.use('*', requireUser);

router.get('/:record/:doc', (c) => {
  const user = c.get('user');
  const rec = getRecordFor(user, c.req.param('record'));
  if (!rec) return c.json({ error: 'This record does not exist, or your access does not include it.' }, 404);
  const d = documentsFor(rec).find((x) => x.id === c.req.param('doc'));
  if (!d) return c.json({ error: 'This document is not available for this record yet.', error_ar: 'هذا المستند غير متاح لهذا السجل بعد.' }, 404);
  const doc = filled(user, rec, d);
  if (!doc) return c.json({ error: `The template “${d.template}” is not in the library.`, error_ar: `النموذج «${d.template}» غير موجود في المكتبة.` }, 422);
  return c.json({ document: doc, issued: printed(issues(rec.id, d.id)) });
});

router.post('/:record/:doc/issue', async (c) => {
  const user = c.get('user');
  const rec = getRecordFor(user, c.req.param('record'));
  if (!rec) return c.json({ error: 'Record not found.', error_ar: 'السجل غير موجود.' }, 404);
  const d = documentsFor(rec).find((x) => x.id === c.req.param('doc'));
  if (!d) return c.json({ error: 'This document is not available for this record yet.', error_ar: 'هذا المستند غير متاح لهذا السجل بعد.' }, 404);
  const doc = filled(user, rec, d);
  if (!doc) return c.json({ error: `The template “${d.template}” is not in the library.`, error_ar: `النموذج «${d.template}» غير موجود في المكتبة.` }, 422);
  // A sheet with empty places prints only with the person's reason, which goes in the Ledger beside it.
  const body = (await c.req.json().catch(() => ({}))) as any;
  const reason = typeof body?.reason === 'string' ? body.reason.trim().slice(0, 500) : '';
  if (doc.missing.length && reason.length < 3) {
    const names = (l: 'en' | 'ar') => doc.missing.map((m) => m.label[l] || m.label.en).join(l === 'ar' ? '، ' : ', ');
    return c.json(
      {
        error: `Not printed: ${doc.missing.length === 1 ? 'one place is' : `${doc.missing.length} places are`} still empty (${names('en')}). Fill them, or give the reason to print it as it is.`,
        error_ar: `لم يُطبع: ما زالت في المستند مواضع فارغة (${names('ar')}). املأها، أو اذكر سبب طباعته كما هو.`,
        missing: doc.missing,
      },
      409,
    );
  }
  const copy = issues(rec.id, d.id).length + 1;
  const empty = doc.missing.map((m) => m.label.en).join(', ');
  ledger({
    actor: user.id,
    actorType: 'user',
    action: 'document.issued',
    subject: rec.id,
    summary: `${user.name} printed “${d.title.en}” for ${rec.title}${copy > 1 ? ` (copy ${copy})` : ''}.${doc.missing.length ? ` Printed with ${empty} empty, because: ${reason}` : ''}`,
    data: { doc: d.id, template: d.template, copy, number: doc.number, approver: doc.approver, ...(doc.missing.length ? { missing: doc.missing.map((m) => m.id), reason } : {}) },
  });
  return c.json({ copy });
});

export const feature: Feature = {
  id: 'documents',
  register(api) {
    api.route('/documents', router);
    registerRecordExtra('documents', (_user, rec) =>
      documentsFor(rec).map((d) => ({ id: d.id, title: d.title, layout: d.layout, issued: issues(rec.id, d.id).length })),
    );
  },
};
