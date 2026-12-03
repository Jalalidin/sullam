// Who a record is addressed to, and who is writing. Letters, notes and outbox items use these instead of
// field names from one client's apps: the entity's `contact` (email and name fields) when the app names
// them, else its first email field and a name-like field; the organisation comes from the installed pack.
import { getSetting } from '../db.ts';
import { config } from '../config.ts';
import type { RecordRow } from '../records.ts';
import { getField, type EntityDef } from './manifest.ts';
import { entityFor } from './registry.ts';

type Lang = 'en' | 'ar';
const NAME_LIKE = /(applicant|citizen|customer|contact|investor|tenant|drawer|client)_?name$|^name$|_name$/;

export function contactOf(rec: Pick<RecordRow, 'module' | 'entity' | 'title' | 'data'> | null | undefined, e?: EntityDef) {
  if (!rec) return { email: null as string | null, name: '', name_ar: '' };
  const ent = e || entityFor(rec.module, rec.entity);
  const fields = ent?.fields || [];
  const emailId = (ent?.contact?.email && getField(ent, ent.contact.email)?.id) || fields.find((f) => f.type === 'email')?.id;
  const nameId = (ent?.contact?.name && getField(ent!, ent.contact.name)?.id) || fields.find((f) => (f.type === 'text' || f.type === 'ref') && NAME_LIKE.test(f.id) && !f.id.endsWith('_ar'))?.id;
  const email = emailId ? String(rec.data?.[emailId] || '') || null : null;
  const name = String((nameId && rec.data?.[nameId]) || rec.data?.applicant_name || rec.data?.citizen_name || '');
  const name_ar = String((nameId && rec.data?.[`${nameId}_ar`]) || name);
  return { email, name, name_ar };
}

/** "Mr X <x@y>" style text for notes: the name, else the address, else a plain word. */
export function contactText(rec: Parameters<typeof contactOf>[0], lang: Lang = 'en') {
  const c = contactOf(rec);
  return (lang === 'ar' ? c.name_ar : c.name) || c.email || (lang === 'ar' ? 'صاحب العلاقة' : 'the contact on file');
}

export function orgName(lang: Lang = 'en') {
  const t = getSetting<any>('tenant', config.tenant) || config.tenant;
  return lang === 'ar' ? t.name_ar || t.name || config.tenant.name_ar || config.tenant.name : t.name || config.tenant.name;
}
