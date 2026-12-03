// Printable documents: a library template filled with one record (tax invoice, award letter, certificate),
// shown side by side in English and Arabic and printed from the browser. Each print is written to the
// ledger, so a reprint reads as copy 2 and the issuing person and date stay on record.
import { Hono } from 'hono';
import type { Feature } from '../feature.ts';
import { requireUser, type AppEnv } from '../auth.ts';
import { all } from '../db.ts';
import { record as ledger } from '../ledger.ts';
import { getRecordFor, type RecordRow } from '../records.ts';
import type { User } from '../policy.ts';
import { entityFor, registerRecordExtra } from '../modules/registry.ts';
import { formatValue, getField, type DocumentDef, type EntityDef } from '../modules/manifest.ts';
import { orgName } from '../modules/contact.ts';
import { normalizeConditions } from '../routines/define.ts';
import { evaluate, templateLetter } from '../routines/steps.ts';
import { getTemplate } from '../routines/templates.ts';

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

function numberOf(rec: RecordRow, ent: EntityDef | undefined, d: DocumentDef) {
  const f = d.number && ent ? getField(ent, d.number) : undefined;
  const v = f ? rec.data[f.id] : null;
  return v != null && v !== '' ? String(formatValue(f!, v, 'en')) : rec.title;
}

function filled(user: User, rec: RecordRow, d: DocumentDef) {
  const ent = entityFor(rec.module, rec.entity);
  const tpl = getTemplate(d.template);
  const letter = tpl ? templateLetter(d.template, rec, user) : null;
  if (!tpl || !letter) return null;
  const org = { en: orgName('en'), ar: orgName('ar') };
  const put = (t: string) => t.replace(/\{\{\s*org_name\s*\}\}/g, org.en).replace(/\{\{\s*org_name_ar\s*\}\}/g, org.ar);
  return {
    id: d.id,
    title: d.title,
    layout: d.layout,
    number: numberOf(rec, ent, d),
    org,
    en: d.layout === 'ar' ? null : put(letter.en),
    ar: d.layout === 'en' ? null : put(letter.ar),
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
  return c.json({ document: doc, issued: issues(rec.id, d.id) });
});

router.post('/:record/:doc/issue', (c) => {
  const user = c.get('user');
  const rec = getRecordFor(user, c.req.param('record'));
  if (!rec) return c.json({ error: 'Record not found.' }, 404);
  const d = documentsFor(rec).find((x) => x.id === c.req.param('doc'));
  if (!d) return c.json({ error: 'This document is not available for this record yet.' }, 404);
  const copy = issues(rec.id, d.id).length + 1;
  ledger({
    actor: user.id,
    actorType: 'user',
    action: 'document.issued',
    subject: rec.id,
    summary: `${user.name} printed “${d.title.en}” for ${rec.title}${copy > 1 ? ` (copy ${copy})` : ''}.`,
    data: { doc: d.id, template: d.template, copy, number: numberOf(rec, entityFor(rec.module, rec.entity), d) },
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
