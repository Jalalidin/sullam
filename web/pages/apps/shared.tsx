// Shared pieces for the Apps area: manifest shapes, the installed-apps list, people names and
// status tones. Tones come from the same rules as the server, so states read alike everywhere.
import { useEffect, useState } from 'react';
import { api, useApi, useEvents } from '../../lib/api.ts';
import { useI18n, type Bi as BiText } from '../../lib/i18n.tsx';
import { toneOf } from '../../../server/modules/tone.ts';
import './apps.css';

export interface Bi {
  en: string;
  ar?: string;
}
export type Tone = 'accent' | 'attention' | 'ok' | 'danger' | 'info' | 'neutral';
export interface FieldOption {
  id: string;
  en: string;
  ar?: string;
  tone?: Tone;
}
export interface FieldDef {
  id: string;
  type: string;
  label: Bi;
  required?: boolean;
  options?: FieldOption[];
  entity?: string;
  module?: string;
  currency?: string;
  compute?: string;
  rollup?: { module?: string; entity: string; link?: string; agg: string; field?: string };
  format?: string;
  help?: Bi;
  editors?: string[]; // only these people change it by hand: "user:u_x", "group:g", "role:r"
  notice?: boolean; // a remark, shown on this record and the records that link to it
  /** Limits the server holds every write to (issue 755); the form stops text at maxLength. */
  min?: number | string;
  max?: number | string;
  maxLength?: number;
  after?: string;
}

/** Whether a signed-in person may change a protected field by hand (the server checks again). */
export const mayEdit = (f: FieldDef, u: { id: string; groups: string[]; roles: string[] } | null | undefined) =>
  !f.editors?.length || (!!u && f.editors.some((p) => p === 'all' || p === `user:${u.id}` || u.groups.some((g) => p === `group:${g}`) || u.roles.some((r) => p === `role:${r}`)));

/** Fields Sullam fills in (formulas, summaries and reference numbers); forms show them read-only. */
export const isAutomatic = (f: FieldDef) => !!f.compute || !!f.rollup || f.type === 'autonumber';
export interface ViewDef {
  id: string;
  type: 'table' | 'board' | 'form' | 'detail' | 'dashboard';
  label: Bi;
  columns?: string[];
  groupBy?: string;
  fields?: string[];
  default?: boolean;
}
export interface EntityDef {
  id: string;
  label: Bi;
  plural: Bi;
  icon?: string;
  titleField: string;
  subtitleField?: string;
  /** Shown in place of subtitleField in Arabic, when the record holds it (issue 588). */
  subtitleFieldAr?: string;
  statusField?: string;
  classification: string;
  acl: string[] | null;
  fields: FieldDef[];
  views: ViewDef[];
}
export interface Manifest {
  id: string;
  version: string;
  name: Bi;
  description?: Bi;
  icon: string;
  category: string;
  entities: EntityDef[];
  tools: { id: string; entity: string; risk: string; title: Bi }[];
}
export interface ModuleSummary {
  id: string;
  name: Bi;
  description: Bi | null;
  icon: string;
  category: string;
  section: Bi | null;
  source: string;
  version: string;
  installed: boolean;
  installedAt: string | null;
  installedBy: Bi | null;
  uninstallable: boolean;
  access: boolean;
  archived: number;
  entities: { id: string; label: Bi; plural: Bi; icon: string | null; classification: string; visible: boolean; statusField: string | null; count: number | null }[];
  tools: string[];
  actions: { id: string; title: Bi; risk: string; entity: string }[];
}
export interface RecordSlim {
  id: string;
  title: string;
  status: string | null;
  data: Record<string, any>;
  classification: string;
  version: number;
  created_at: string;
  updated_at: string;
  updated_by: string | null;
}
export interface ModulesList {
  installed: ModuleSummary[];
  available: ModuleSummary[];
  canInstall: boolean;
}

export const field = (e: EntityDef | undefined, id: string | undefined) => (e && id ? e.fields.find((f) => f.id === id) : undefined);

/** The field a record shows as its name beside the reference, in the reader's language, the other when that one is empty (issue 588). */
export function subtitleFor(e: EntityDef, r: { data: Record<string, any> }, lang: string) {
  const en = field(e, e.subtitleField);
  const ar = field(e, e.subtitleFieldAr);
  if (!en || !ar) return en;
  const has = (f: FieldDef) => r.data[f.id] != null && String(r.data[f.id]).trim() !== '';
  const [first, other] = lang === 'ar' ? [ar, en] : [en, ar];
  return has(first) || !has(other) ? first : other;
}

/** A column that shows the name in either language is headed without "(English)" or "(بالعربية)" after it. */
export function shownLabel(e: EntityDef, f: FieldDef): Bi {
  if (f.id !== e.subtitleField || !e.subtitleFieldAr) return f.label;
  const bare = (s?: string) => (s || '').replace(/\s*\((?:in )?(?:English|Arabic)\)\s*$|\s*\((?:بال)?(?:إنجليزية|انجليزية|عربية)\)\s*$/i, '').trim();
  return { en: bare(f.label.en) || f.label.en, ar: bare(f.label.ar) || f.label.ar };
}
export const option = (f: FieldDef | undefined, v: any) => f?.options?.find((o) => o.id === v);
export const toneFor = (f: FieldDef | undefined, v: any): Tone => {
  const o = option(f, v);
  return o ? (toneOf(o.id, o.tone) as Tone) : 'neutral';
};
/** Badge class for a tone ("neutral" uses the plain badge). */
export const badgeTone = (t: Tone) => (t === 'neutral' ? undefined : t);

/** Apps a pack lists under a heading (its business line), grouped in the order each heading first appears. */
export function bySection(mods: ModuleSummary[]) {
  const groups: { label: Bi | null; mods: ModuleSummary[] }[] = [];
  for (const m of mods) {
    const g = groups.find((x) => (x.label?.en || '') === (m.section?.en || ''));
    if (g) g.mods.push(m);
    else groups.push({ label: m.section || null, mods: [m] });
  }
  return groups;
}

/** The list of apps, refreshed live when one is installed or removed anywhere. */
export function useModules() {
  const s = useApi<ModulesList>('modules');
  useEvents(['global'], (ev) => {
    if (ev.type === 'modules.changed') s.reload(true);
  });
  return s;
}

// People (for user/person fields). Loaded once and shared.
// `email` comes only for someone whose name reads the same as another person's, to tell the two apart.
type Person = { id: string; name: string; name_ar: string | null; title: string | null; title_ar: string | null; email?: string };
let peopleCache: Person[] | null = null;
let peopleLoad: Promise<Person[]> | null = null;
export function usePeople() {
  const [list, setList] = useState<Person[] | null>(peopleCache);
  useEffect(() => {
    if (peopleCache) return;
    peopleLoad ||= api<{ people: Person[] }>('modules/people')
      .then((r) => (peopleCache = r.people))
      .catch(() => (peopleCache = []));
    peopleLoad.then(setList);
  }, []);
  const { lang } = useI18n();
  const name = (id: string | null | undefined) => {
    if (!id) return '';
    const p = list?.find((x) => x.id === id);
    return p ? (lang === 'ar' ? p.name_ar || p.name : p.name) : id;
  };
  /** The email of someone whose name reads the same as another person's, or ''. */
  const email = (id: string | null | undefined) => (id ? list?.find((x) => x.id === id)?.email || '' : '');
  /** The name as a person is picked: with their email when someone else's name reads the same. */
  const label = (id: string | null | undefined) => (email(id) ? `${name(id)} · ${email(id)}` : name(id));
  return { list: list || [], name, label, email };
}

export const SOURCE_TEXT: Record<string, { en: string; ar: string; icon: string }> = {
  pack: { en: 'Client pack', ar: 'حزمة الجهة', icon: 'package' },
  catalogue: { en: 'Sullam catalogue', ar: 'كتالوج سُلّم', icon: 'store' },
  builder: { en: 'Built from a description', ar: 'أُنشئ من وصف', icon: 'sparkles' },
  installed: { en: 'Installed', ar: 'مثبّت', icon: 'package-check' },
};

export const TYPE_TEXT: Record<string, { en: string; ar: string; icon: string }> = {
  text: { en: 'Text', ar: 'نص', icon: 'type' },
  longtext: { en: 'Long text', ar: 'نص طويل', icon: 'align-left' },
  number: { en: 'Number', ar: 'رقم', icon: 'hash' },
  money: { en: 'Money', ar: 'مبلغ', icon: 'banknote' },
  date: { en: 'Date', ar: 'تاريخ', icon: 'calendar' },
  datetime: { en: 'Date and time', ar: 'تاريخ ووقت', icon: 'calendar-clock' },
  boolean: { en: 'Yes / no', ar: 'نعم / لا', icon: 'toggle-left' },
  select: { en: 'Choice', ar: 'اختيار', icon: 'list' },
  multiselect: { en: 'Choices', ar: 'اختيارات', icon: 'list-checks' },
  status: { en: 'Status', ar: 'حالة', icon: 'milestone' },
  email: { en: 'Email', ar: 'بريد إلكتروني', icon: 'at-sign' },
  phone: { en: 'Phone', ar: 'هاتف', icon: 'phone' },
  url: { en: 'Link', ar: 'رابط', icon: 'link' },
  user: { en: 'Person', ar: 'شخص', icon: 'user' },
  person: { en: 'Person', ar: 'شخص', icon: 'user' },
  ref: { en: 'Link to record', ar: 'ربط بسجل', icon: 'link-2' },
  file: { en: 'File', ar: 'ملف', icon: 'paperclip' },
  autonumber: { en: 'Reference number', ar: 'رقم مرجعي', icon: 'hash' },
};

export const RISK_TEXT: Record<string, { en: string; ar: string; tone: 'info' | 'accent' | 'attention' | 'danger' }> = {
  read: { en: 'Reads', ar: 'قراءة', tone: 'info' },
  draft: { en: 'Drafts', ar: 'صياغة', tone: 'accent' },
  write: { en: 'Changes records', ar: 'يعدّل السجلات', tone: 'attention' },
  external: { en: 'Reaches outside · always asks', ar: 'يتواصل خارجيًا · يطلب الموافقة دائمًا', tone: 'danger' },
};

/** Entity label helper: "Application" / "Applications" in the current language. */
export function useLabels() {
  const { tx } = useI18n();
  return { one: (e: { label: BiText }) => tx(e.label), many: (e: { plural: BiText }) => tx(e.plural) };
}
