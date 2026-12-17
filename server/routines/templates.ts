// Message templates from the client pack (library/templates/<id>.<en|ar>.md). draft_message fills the
// "Message text" section with the record's fields, so routine drafts are deterministic and reviewable.
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.ts';
import { readLibraryManifest } from '../seed/pack.ts';
import { formatValue, getField, moneyText, type EntityDef, type FieldDef } from '../modules/manifest.ts';
import type { Bi } from './types.ts';
import { addWorkingDays as addWorkingDaysOn } from '../calendar.ts';
import { localToDate, TIME_ZONE } from '../resident/when.ts';

export interface Template {
  id: string;
  title: Bi;
  en?: string;
  ar?: string;
}

let cache: { at: number; list: Template[] } | null = null;

/** The letter text of a template file: its third section ("## 3 …"), or the whole file without its title. */
export function messageSection(md: string) {
  const lines = md.replace(/\r/g, '').split('\n');
  const start = lines.findIndex((l) => /^##\s*3\b/.test(l));
  if (start < 0) return lines.filter((l) => !/^#\s/.test(l)).join('\n').trim();
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((l) => /^##\s/.test(l));
  return (end < 0 ? rest : rest.slice(0, end)).join('\n').trim();
}

export function listTemplates(): Template[] {
  if (cache && Date.now() - cache.at < 60_000) return cache.list;
  const dir = path.join(config.packDir, 'library', 'templates');
  const titles = new Map<string, Bi>();
  try {
    const man = readLibraryManifest(config.packDir);
    for (const f of man.files || []) {
      const m = String(f.path || '').match(/^templates\/(.+?)\.(en|ar)\.md$/);
      if (m && !titles.has(m[1])) titles.set(m[1], { en: String(f.title || m[1]).replace(/^Template:\s*/i, ''), ar: String(f.title_ar || f.title || m[1]).replace(/^نموذج:\s*/, '') });
    }
  } catch {
    /* a pack without a library manifest still works */
  }
  const byId = new Map<string, Template>();
  for (const f of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
    const m = f.match(/^(.+?)\.(en|ar)\.md$/);
    if (!m) continue;
    const t = byId.get(m[1]) || { id: m[1], title: titles.get(m[1]) || { en: m[1].replace(/-/g, ' ') } };
    t[m[2] as 'en' | 'ar'] = messageSection(fs.readFileSync(path.join(dir, f), 'utf8'));
    byId.set(m[1], t);
  }
  cache = { at: Date.now(), list: [...byId.values()].sort((a, b) => a.id.localeCompare(b.id)) };
  return cache.list;
}

export const getTemplate = (id: string) => listTemplates().find((t) => t.id === id);

/** Working days an applicant has to reply to a request for information; the desks' letters use the same. */
export const RESPOND_WORKING_DAYS = 15;

/** Adds n working days, skipping the working calendar's weekend and holidays. */
export function addWorkingDays(from: Date, n: number) {
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' }).format(from);
  // Noon on the office clock, so the long date never slips a day.
  return localToDate(`${addWorkingDaysOn(day, n)}T12:00`)!;
}

export function longDate(d: Date, lang: 'en' | 'ar') {
  return new Intl.DateTimeFormat(lang === 'ar' ? 'ar-AE-u-nu-latn' : 'en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: TIME_ZONE }).format(d);
}

/** Replaces {{placeholders}} with record fields and a few computed values ({{gis.finding}} reads into an
 * earlier step's answer). Unknown placeholders stay visible. */
export function fill(text: string, vars: Record<string, any>) {
  return String(text || '').replace(/\{\{\s*([\w.]+)\s*\}\}/g, (all, key) => {
    const k = String(key).replace(/^record\./, '');
    const v = k in vars ? vars[k] : k.split('.').reduce<any>((o, p) => (o == null ? undefined : o[p]), vars);
    return v == null || v === '' || typeof v === 'object' ? all : String(v);
  });
}

/** How a field reads inside a letter: long dates, money with two decimals, choices by their label. */
export function letterValue(f: FieldDef | undefined, v: any, lang: 'en' | 'ar', names?: (id: string) => string | undefined) {
  if (v == null || v === '' || !f || f.type === 'text' || f.type === 'longtext') return v;
  if (f.type === 'date' && /^\d{4}-\d{2}-\d{2}/.test(String(v))) return longDate(localToDate(`${String(v).slice(0, 10)}T12:00`)!, lang);
  if (f.type === 'money') return moneyText(Number(v), lang, f.currency || 'AED', true);
  return formatValue(f, v, lang, names);
}

/** A record's fields as letter text. Without the entity, values stay as stored. */
export function recordVars(record: { title: string; data: Record<string, any> } | null | undefined, lang: 'en' | 'ar', ent?: EntityDef, names?: (id: string) => string | undefined) {
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(record?.data || {})) out[k] = ent ? letterValue(getField(ent, k), v, lang, names) : v;
  out.title = record?.title || '';
  return out;
}

export function templateVars(record: { title: string; data: Record<string, any> } | null, lang: 'en' | 'ar', respondDays = RESPOND_WORKING_DAYS, ent?: EntityDef, names?: (id: string) => string | undefined) {
  const today = new Date();
  return {
    ...recordVars(record, lang, ent, names),
    date: longDate(today, lang),
    respond_by: longDate(addWorkingDays(today, respondDays), lang),
  };
}
