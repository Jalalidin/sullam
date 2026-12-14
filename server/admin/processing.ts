// Records of processing and impact assessments (issue 283). For each use in the register of AI uses
// (register.ts) Sullam drafts a record of processing in the order of SDAIA's records guideline (purposes, lawful
// basis, the people the data is about, the kinds of personal data, recipients, transfers outside the home country
// with their ground, how long it is kept, security measures), and an impact-assessment draft under the headings of
// the Saudi Implementing Regulation, Art. 25(2), and UAE Federal Decree-Law 45/2021, Art. 21(3). What Sullam knows
// is filled from live settings on every read; what only a person can say (the lawful basis, the people concerned,
// how long data is kept, and the judgement headings: necessity, proportionality, risks and how to address them) is
// written by an administrator, and a blank required field shows as "to complete". Sullam never fills a judgement.
//
// Every output says it is a draft for the DPO and not legal advice, and none says the organisation complies.
// Saving the drafts makes a dated, numbered version that is kept; each version saved, each change and each
// sign-off is a line in the ledger naming who, and so is each export (by version, format and language). A record
// stays listed for five years after its processing ends; the saved versions keep it after that too.
// /api/admin/processing: administrators and auditors read and export; only administrators change or sign off.
// No record holds message text, a file name or a person's name: only names of uses, models and connections, the
// facts below and what an administrator wrote into the record's own fields.
import { Hono, type Context } from 'hono';
import { all, get, run, now, registerMigration, tx, getSetting, setSetting, P, J } from '../db.ts';
import { config, classRank, type DataClass } from '../config.ts';
import { freshBody, listPeople, requirePerm, type AppEnv } from '../auth.ts';
import { can } from '../policy.ts';
import { record, verifyChain } from '../ledger.ts';
import { publish } from '../events.ts';
import { signInWays } from '../signin.ts';
import { getTool } from '../agent/tools.ts';
import { getAlias, getConnection, listConnections, RESIDENCY_CEILING } from '../providers/store.ts';
import type { Residency } from '../providers/types.ts';
import { getAgent } from '../agents/store.ts';
import { getServer } from '../integrations/store.ts';
import { listConnectors } from '../connectors/store.ts';
import { makeDocx } from '../create/docx.ts';
import { getOidc, ssoReady } from './identity.ts';
import { CLASS_TEXT, KIND_TEXT, OVERSIGHT_TEXT, isDate, listUses, type Use } from './register.ts';

registerMigration(
  '260_processing_records',
  `
CREATE TABLE processing_records (key TEXT PRIMARY KEY, fields_json TEXT NOT NULL DEFAULT '{}', updated_by TEXT, updated_at TEXT);
CREATE TABLE processing_grounds (key TEXT PRIMARY KEY, ground TEXT NOT NULL DEFAULT '', ground_ar TEXT NOT NULL DEFAULT '', updated_by TEXT, updated_at TEXT);
CREATE TABLE processing_versions (
  version INTEGER PRIMARY KEY, made_at TEXT NOT NULL, made_by TEXT NOT NULL, note TEXT NOT NULL DEFAULT '', content_json TEXT NOT NULL,
  signed_by TEXT, signed_at TEXT, signed_note TEXT
);
`,
);

export type Bi = { en: string; ar: string };
type Lang = 'en' | 'ar';
const today = () => now().slice(0, 10);

/** On every output, in both languages. */
export const DRAFT_NOTE: Bi = { en: 'Draft for the DPO; not legal advice.', ar: 'مسودة لمسؤول حماية البيانات، وليست استشارة قانونية.' };
/** What a blank required field shows. */
export const TO_COMPLETE: Bi = { en: 'To complete', ar: 'يُستكمل' };
const FOR_DPO: Bi = { en: '[For the DPO to write]', ar: '[يكتبه مسؤول حماية البيانات]' };
/** Blanks for counsel, in [brackets], as in the AI-use notice (notice.ts). */
export const COUNSEL: Record<'regimes' | 'headings' | 'basis', Bi> = {
  regimes: { en: '[Counsel: confirm which of these laws apply to this organisation, and whether any other does.]', ar: '[للمستشار القانوني: أكّدوا أيّ هذه الأنظمة ينطبق على الجهة، وهل ينطبق غيرها.]' },
  headings: {
    en: '[Counsel: confirm these headings against Art. 25(2) of the Saudi Implementing Regulation of the PDPL, Art. 21(3) of UAE Federal Decree-Law 45/2021, and any executive regulations or other law that applies.]',
    ar: '[للمستشار القانوني: طابقوا هذه العناوين مع المادة 25(2) من اللائحة التنفيذية لنظام حماية البيانات الشخصية في السعودية، والمادة 21(3) من المرسوم بقانون اتحادي رقم 45 لسنة 2021 في الإمارات، وأي لائحة تنفيذية أو نظام آخر ينطبق.]',
  },
  basis: { en: '[Counsel: confirm the lawful basis for each purpose.]', ar: '[للمستشار القانوني: أكّدوا الأساس النظامي لكل غرض.]' },
};

// ---- the organisation ---------------------------------------------------------------------------------------
export type Country = 'AE' | 'SA' | 'other';
export const COUNTRIES: Country[] = ['AE', 'SA', 'other'];
const COUNTRY_TEXT: Record<Exclude<Country, 'other'>, Bi> = { AE: { en: 'the UAE', ar: 'الإمارات' }, SA: { en: 'Saudi Arabia', ar: 'السعودية' } };
export type Regime = 'uae' | 'difc' | 'adgm' | 'ksa';
export const REGIMES: Regime[] = ['uae', 'difc', 'adgm', 'ksa'];
export const REGIME_TEXT: Record<Regime, Bi> = {
  uae: { en: 'UAE federal law (Federal Decree-Law 45/2021)', ar: 'القانون الاتحادي في الإمارات (المرسوم بقانون اتحادي رقم 45 لسنة 2021)' },
  difc: { en: 'DIFC (Data Protection Law 2020 and Regulation 10)', ar: 'مركز دبي المالي العالمي (قانون حماية البيانات 2020 واللائحة 10)' },
  adgm: { en: 'ADGM (Data Protection Regulations 2021)', ar: 'سوق أبوظبي العالمي (لوائح حماية البيانات 2021)' },
  ksa: { en: 'Saudi Arabia (Personal Data Protection Law and its Implementing Regulation)', ar: 'السعودية (نظام حماية البيانات الشخصية ولائحته التنفيذية)' },
};

export interface Profile {
  legalName: string;
  legalName_ar: string;
  /** A role and a shared address, not a person's name: it goes into every export. */
  contact: string;
  contact_ar: string;
  country: Country | '';
  countryOther: string;
  countryOther_ar: string;
  regimes: Regime[];
}
const NO_PROFILE: Profile = { legalName: '', legalName_ar: '', contact: '', contact_ar: '', country: '', countryOther: '', countryOther_ar: '', regimes: [] };
export const getProfile = (): Profile => ({ ...NO_PROFILE, ...(getSetting<Partial<Profile>>('privacy_profile', {}) || {}) });

/** Two texts as one, each language falling back to the other; null when both are empty. */
const both = (en: string, ar: string): Bi | null => (en.trim() || ar.trim() ? { en: en.trim() || ar.trim(), ar: ar.trim() || en.trim() } : null);

/** The home country in words: "outside the UAE". */
function homeOf(p: Profile): Bi | null {
  if (p.country === 'AE' || p.country === 'SA') return COUNTRY_TEXT[p.country];
  if (p.country === 'other') return both(p.countryOther, p.countryOther_ar);
  return null;
}
const HOME_UNSET: Bi = { en: 'the home country', ar: 'الدولة' };

// ---- what an administrator writes for one record ----------------------------------------------------------
export const TEXT_FIELDS = [
  'basis',
  'basis_ar',
  'subjects',
  'subjects_ar',
  'categories',
  'categories_ar',
  'retention',
  'retention_ar',
  'necessity',
  'necessity_ar',
  'proportionality',
  'proportionality_ar',
  'risks',
  'risks_ar',
  'mitigation',
  'mitigation_ar',
] as const;
type TextField = (typeof TEXT_FIELDS)[number];
export type Fields = Record<TextField, string> & { special: 'yes' | 'no' | ''; endedOn: string };
const NO_FIELDS = (): Fields => ({ ...(Object.fromEntries(TEXT_FIELDS.map((f) => [f, ''])) as Record<TextField, string>), special: '', endedOn: '' });
const fieldsOf = (r: any): Fields => ({ ...NO_FIELDS(), ...(P<Partial<Fields>>(r?.fields_json, {}) || {}) });
const savedFields = () => new Map(all<any>('SELECT key, fields_json FROM processing_records').map((r) => [r.key as string, fieldsOf(r)]));
export const getFields = (key: string) => fieldsOf(get<any>('SELECT fields_json FROM processing_records WHERE key = ?', key));
const savedGrounds = () => new Map(all<any>('SELECT key, ground, ground_ar FROM processing_grounds').map((r) => [r.key as string, both(r.ground || '', r.ground_ar || '')]));

// ---- recipients and transfers -------------------------------------------------------------------------------
/** Inside the home country, outside it, or not recorded. */
export type Abroad = 'no' | 'yes' | 'unknown';
export interface Recipient {
  /** conn:<id>, agent:<id>, mcp:<id>, system:<id>: what a recorded ground is kept against. */
  key: string;
  what: Bi;
  /** In both languages: a name an administrator gave is the same in each. */
  name: Bi;
  where: Bi;
  abroad: Abroad;
  ground: Bi | null;
}

const PLACE: Record<Residency, (home: Bi) => Bi> = {
  'on-box': () => ({ en: 'On this server', ar: 'على هذا الخادم' }),
  'client-network': () => ({ en: 'Inside your network', ar: 'داخل شبكتكم' }),
  'in-country-cloud': (h) => ({ en: `Cloud in ${h.en}`, ar: `سحابة داخل ${h.ar}` }),
  'global-cloud': (h) => ({ en: `Cloud outside ${h.en}`, ar: `سحابة خارج ${h.ar}` }),
};
const NOT_RECORDED = (h: Bi): Bi => ({ en: `Outside the organisation; whether it runs in ${h.en} is not recorded`, ar: `خارج الجهة؛ ولم يُسجَّل هل يعمل داخل ${h.ar}` });
const WHAT: Record<'model' | 'agent' | 'mcp' | 'system', Bi> = {
  model: { en: 'AI model', ar: 'نموذج ذكاء اصطناعي' },
  agent: { en: 'Outside agent', ar: 'وكيل خارجي' },
  mcp: { en: 'Connector', ar: 'موصل' },
  system: { en: 'Connected system', ar: 'نظام مرتبط' },
};
/** A name an administrator gave, or a host: the same in both languages. */
const same = (s: string): Bi => ({ en: s, ar: s });
const hostOf = (u?: string | null) => {
  try {
    return u ? new URL(u).host : '';
  } catch {
    return '';
  }
};

/** The models, agents, connectors and systems a use's work has reached, with where each runs. */
export function recipientsOf(u: Use, home: Bi, grounds: Map<string, Bi | null>): Recipient[] {
  const out = new Map<string, Omit<Recipient, 'ground'>>();
  for (const id of u.aliasIds) {
    const alias = getAlias(id);
    const conn = alias ? getConnection(alias.connectionId) : undefined;
    if (!conn) continue;
    // A person's own AI account is named by its kind, never by the name its owner gave it.
    const name: Bi = conn.owner ? { en: `A person's own AI account (${conn.kind})`, ar: `حساب ذكاء اصطناعي خاص بشخص (${conn.kind})` } : same(conn.name);
    out.set(`conn:${conn.id}`, { key: `conn:${conn.id}`, what: WHAT.model, name, where: PLACE[conn.residency](home), abroad: conn.residency === 'global-cloud' ? 'yes' : 'no' });
  }
  const agentIds = new Set<string>(u.agentIds);
  if (u.kind === 'agent') agentIds.add(u.key.slice('agent:'.length));
  const connectors = new Map(listConnectors().map((c) => [c.id, c]));
  for (const t of u.tools) {
    const def = getTool(t);
    const mod = def?.moduleId || '';
    if (mod.startsWith('agent:')) agentIds.add(mod.slice('agent:'.length));
    else if (mod.startsWith('mcp:')) {
      const s = getServer(mod.slice('mcp:'.length));
      if (!s) continue;
      const local = s.transport === 'stdio';
      const host = hostOf(s.url);
      out.set(`mcp:${s.id}`, { key: `mcp:${s.id}`, what: WHAT.mcp, name: local ? same(s.name) : { en: `${s.name} (${host || 'outside'})`, ar: `${s.name} (${host || 'خارجي'})` }, where: local ? { en: 'On this computer', ar: 'على هذا الحاسوب' } : NOT_RECORDED(home), abroad: local ? 'no' : 'unknown' });
    } else if (def?.source === 'system') {
      const c = [...connectors.values()].find((x) => t.startsWith(`system_${x.id}_`));
      if (!c) continue;
      const simulated = c.mode === 'simulate';
      out.set(`system:${c.id}`, {
        key: `system:${c.id}`,
        what: WHAT.system,
        // A connector's Arabic name is optional; without one, its English name stands in both.
        name: { en: c.name.en, ar: c.name.ar || c.name.en },
        where: simulated ? { en: 'Simulated in Sullam; nothing leaves this server', ar: 'محاكاة داخل سُلّم؛ لا يغادر شيء هذا الخادم' } : NOT_RECORDED(home),
        abroad: simulated ? 'no' : 'unknown',
      });
    }
  }
  for (const id of agentIds) {
    const a = getAgent(id);
    if (!a) continue;
    const inside = a.kind === 'acp' ? { en: 'On this server', ar: 'على هذا الخادم' } : a.residency === 'on-premises' ? { en: 'Inside your network', ar: 'داخل شبكتكم' } : null;
    out.set(`agent:${a.id}`, { key: `agent:${a.id}`, what: WHAT.agent, name: same(a.kind === 'acp' ? a.name : `${a.name}${hostOf(a.url) ? ` (${hostOf(a.url)})` : ''}`), where: inside || NOT_RECORDED(home), abroad: inside ? 'no' : 'unknown' });
  }
  return [...out.values()].map((r) => ({ ...r, ground: grounds.get(r.key) || null }));
}

const NO_GROUND: Bi = { en: 'no ground recorded', ar: 'لم يُسجَّل سند' };
/** One model a use's work called, by its alias. A person's own AI account is named by its kind and model, never by the name its owner gave it. */
const modelText = (id: string): Bi => {
  const alias = getAlias(id);
  if (!alias) return { en: 'A model since removed', ar: 'نموذج أُزيل لاحقًا' };
  const conn = getConnection(alias.connectionId);
  if (alias.owner || conn?.owner) {
    // Its connection may have been deleted since, and its kind with it.
    const kind: Bi = conn?.kind ? same(conn.kind) : { en: 'unknown kind', ar: 'نوع غير معروف' };
    return { en: `A person's own AI account (${kind.en}) · ${alias.model}`, ar: `حساب ذكاء اصطناعي خاص بشخص (${kind.ar}) · ${alias.model}` };
  }
  return { en: `${alias.name} (${alias.model})`, ar: `${alias.name} (${alias.model})` };
};

/** One transfer in words: "Model X (Cloud outside the UAE): ground …" or "…: no ground recorded". */
export const transferText = (r: Recipient): Bi => {
  const g = r.ground || NO_GROUND;
  return { en: `${r.name.en} (${r.where.en}): ${r.abroad === 'unknown' ? 'check where it runs; ' : ''}${g.en}`, ar: `${r.name.ar} (${r.where.ar}): ${r.abroad === 'unknown' ? 'تحقّقوا من مكان عمله؛ ' : ''}${g.ar}` };
};

// ---- when an impact assessment is indicated -------------------------------------------------------------------
export type Trigger = 'sensitive' | 'new' | 'automated';
export const TRIGGER_TEXT: Record<Trigger, Bi> = {
  sensitive: { en: 'It handles sensitive personal data', ar: 'يعالج بيانات شخصية حساسة' },
  new: { en: 'It is a newly adopted technology (first used within the last year, or not used yet)', ar: 'تقنية حديثة الاعتماد (استُخدمت أول مرة خلال السنة الأخيرة، أو لم تُستخدم بعد)' },
  automated: { en: 'Sullam acts on its own, with a person reviewing afterwards: a decision based on automated processing', ar: 'يتصرف سُلّم وحده ويراجع شخص بعد ذلك: قرار قائم على معالجة آلية' },
};

/**
 * The cases the issue names (Saudi Implementing Regulation Art. 25; UAE Art. 21 for new technology): sensitive data
 * (Confidential or Secret seen, or an administrator says special categories are involved), a newly adopted
 * technology (first used less than a year before `day`, or not used yet), and acting before a person approves.
 * Counsel may add others; this lists only what Sullam can tell from its own facts.
 */
export function triggersOf(f: { highestClass: DataClass | null; special: 'yes' | 'no' | ''; firstUsed: string | null; oversight: Use['oversight'] }, day: string): Trigger[] {
  const out: Trigger[] = [];
  if (f.special === 'yes' || (f.highestClass && classRank(f.highestClass) >= classRank('confidential'))) out.push('sensitive');
  const yearAgo = `${Number(day.slice(0, 4)) - 1}${day.slice(4, 10)}`;
  if (!f.firstUsed || f.firstUsed.slice(0, 10) > yearAgo) out.push('new');
  if (f.oversight === 'after') out.push('automated');
  return out;
}

// ---- keeping records ----------------------------------------------------------------------------------------
/** Records are kept for five years after the processing ends (Saudi Implementing Regulation Art. 33). */
export const KEEP_YEARS = 5;
export function keepUntil(ended: string | null): string | null {
  if (!ended || !isDate(ended)) return null;
  const md = ended.slice(5, 10) === '02-29' ? '02-28' : ended.slice(5, 10);
  return `${Number(ended.slice(0, 4)) + KEEP_YEARS}-${md}`;
}

/** The day a use was marked retired in the register, from its ledger line. */
const retiredOn = (key: string) =>
  (get<any>("SELECT at FROM ledger WHERE action = 'register.changed' AND subject = ? AND json_extract(data_json, '$.after.status') = 'retired' ORDER BY seq DESC LIMIT 1", key)?.at as string | undefined)?.slice(0, 10) ||
  null;

// ---- the records --------------------------------------------------------------------------------------------
export type FieldId = 'use' | 'purposes' | 'basis' | 'subjects' | 'categories' | 'recipients' | 'transfers' | 'retention' | 'measures' | 'oversight' | 'period' | 'assessment';
/** In the order of SDAIA's records guideline, then what Sullam adds. */
export const FIELD_ORDER: FieldId[] = ['use', 'purposes', 'basis', 'subjects', 'categories', 'recipients', 'transfers', 'retention', 'measures', 'oversight', 'period', 'assessment'];
export const FIELD_TEXT: Record<FieldId, Bi> = {
  use: { en: 'Processing activity', ar: 'نشاط المعالجة' },
  purposes: { en: 'Purposes', ar: 'الأغراض' },
  basis: { en: 'Lawful basis', ar: 'الأساس النظامي' },
  subjects: { en: 'People the data is about', ar: 'فئات أصحاب البيانات' },
  categories: { en: 'Kinds of personal data', ar: 'فئات البيانات الشخصية' },
  recipients: { en: 'Recipients', ar: 'الجهات المستلمة' },
  transfers: { en: 'Transfers outside the home country, with their ground', ar: 'النقل إلى خارج الدولة وسنده' },
  retention: { en: 'How long the data is kept', ar: 'مدة الاحتفاظ بالبيانات' },
  measures: { en: 'Security measures', ar: 'التدابير الأمنية' },
  oversight: { en: 'How a person checks it', ar: 'كيف يتحقق منه شخص' },
  period: { en: 'Processing period', ar: 'مدة المعالجة' },
  assessment: { en: 'Impact assessment', ar: 'تقييم الأثر' },
};
/** A field left blank here shows as "to complete". */
const REQUIRED: FieldId[] = ['purposes', 'basis', 'subjects', 'retention'];

export interface Field {
  id: FieldId;
  lines: Bi[];
  /** Blank and required: shown as "to complete". */
  todo: boolean;
  /** sullam: read from live settings; person: written by an administrator; both: suggested, then added to. */
  from: 'sullam' | 'person' | 'both';
}

export type HeadingId = 'description' | 'purposes' | 'basis' | 'data' | 'recipients' | 'technology' | 'why' | 'measures' | 'necessity' | 'proportionality' | 'risks' | 'mitigation';
export const HEADINGS: { id: HeadingId; judgement: boolean; title: Bi }[] = [
  { id: 'description', judgement: false, title: { en: 'The processing: what it is, its scope and context', ar: 'المعالجة: ماهيتها ونطاقها وسياقها' } },
  { id: 'purposes', judgement: false, title: { en: 'Purposes of the processing', ar: 'أغراض المعالجة' } },
  { id: 'basis', judgement: false, title: { en: 'Lawful basis', ar: 'الأساس النظامي' } },
  { id: 'data', judgement: false, title: { en: 'Personal data and the people it is about', ar: 'البيانات الشخصية وأصحابها' } },
  { id: 'recipients', judgement: false, title: { en: 'Recipients and transfers outside the country', ar: 'الجهات المستلمة والنقل إلى خارج الدولة' } },
  { id: 'technology', judgement: false, title: { en: 'Technology used and automated steps', ar: 'التقنية المستخدمة والخطوات الآلية' } },
  { id: 'why', judgement: false, title: { en: 'Why an assessment is indicated', ar: 'سبب الحاجة إلى التقييم' } },
  { id: 'measures', judgement: false, title: { en: 'Security measures in place', ar: 'التدابير الأمنية القائمة' } },
  { id: 'necessity', judgement: true, title: { en: 'Necessity of the processing for its purposes', ar: 'ضرورة المعالجة لأغراضها' } },
  { id: 'proportionality', judgement: true, title: { en: 'Proportionality of the processing to its purposes', ar: 'تناسب المعالجة مع أغراضها' } },
  { id: 'risks', judgement: true, title: { en: 'Risks to the people the data is about, including to its privacy and confidentiality', ar: 'المخاطر على أصحاب البيانات، ومنها المخاطر على خصوصيتها وسريتها' } },
  { id: 'mitigation', judgement: true, title: { en: 'Measures to address the risks', ar: 'التدابير المقترحة لمعالجة المخاطر' } },
];
export const JUDGEMENT = HEADINGS.filter((h) => h.judgement).map((h) => h.id) as ('necessity' | 'proportionality' | 'risks' | 'mitigation')[];

export interface Heading {
  id: HeadingId;
  judgement: boolean;
  lines: Bi[];
}
export interface ProcessingRecord {
  key: string;
  name: Bi;
  kind: Bi;
  where: Bi | null;
  fields: Field[];
  todo: FieldId[];
  recipients: Recipient[];
  ended: boolean;
  endedOn: string | null;
  keepUntil: string | null;
  assessment: { needed: boolean; triggers: Trigger[]; headings: Heading[] };
}

/** The kinds of personal data the data classes suggest; an administrator adds to them. */
export function suggestedCategories(highest: DataClass | null, special: 'yes' | 'no' | ''): Bi[] {
  const out: Bi[] = [{ en: 'Work details of the staff who use it (name, role, work email)', ar: 'بيانات العمل للموظفين الذين يستخدمونه (الاسم والمنصب والبريد الإلكتروني للعمل)' }];
  const r = highest ? classRank(highest) : -1;
  if (r >= classRank('internal')) out.push({ en: 'Everyday work information, which may name or describe people', ar: 'معلومات العمل اليومي، وقد تسمّي أشخاصًا أو تصفهم' });
  if (r >= classRank('confidential')) out.push({ en: `Personal data in cases, files and decisions in progress (data class ${CLASS_TEXT.confidential.en})`, ar: `بيانات شخصية في المعاملات والملفات والقرارات قيد الإعداد (فئة البيانات «${CLASS_TEXT.confidential.ar}»)` });
  if (r >= classRank('secret')) out.push({ en: `The most sensitive material (data class ${CLASS_TEXT.secret.en})`, ar: `أكثر المواد حساسية (فئة البيانات «${CLASS_TEXT.secret.ar}»)` });
  if (special === 'yes') out.push({ en: 'Special categories of personal data, such as health (an administrator says so)', ar: 'فئات خاصة من البيانات الشخصية، مثل الصحة (بحسب ما ذكره المسؤول)' });
  else if (special === '' && r >= classRank('confidential'))
    out.push({ en: '[Check whether special categories, such as health, religion or criminal records, are included]', ar: '[تحقّقوا هل تشمل فئات خاصة، مثل الصحة أو الدين أو السوابق الجنائية]' });
  return out;
}

/** What Sullam's live settings say about keeping data safe, in plain words, as of `day`. */
export function securityMeasures(home: Bi, day: string): Bi[] {
  const out: Bi[] = [];
  out.push(
    config.egress === 'local-only'
      ? { en: 'Outgoing connections: local only. Sullam reaches this server and the addresses listed in its settings, and nothing else.', ar: 'الاتصالات الخارجة: محلية فقط. يصل سُلّم إلى هذا الخادم والعناوين المدرجة في إعداداته، ولا شيء غير ذلك.' }
      : { en: 'Outgoing connections: open. Sullam may reach the internet where a person or a setting allows it.', ar: 'الاتصالات الخارجة: مفتوحة. يجوز لسُلّم الوصول إلى الإنترنت حيث يسمح بذلك شخص أو إعداد.' },
  );
  const C = (c: DataClass) => CLASS_TEXT[c];
  const ceil = (r: Residency) => C(RESIDENCY_CEILING[r]);
  out.push({
    en: `Each piece of work goes only to models allowed its data class: on this server or inside your network up to ${ceil('on-box').en}, cloud in ${home.en} up to ${ceil('in-country-cloud').en}, cloud outside ${home.en} up to ${ceil('global-cloud').en}.`,
    ar: `لا يُرسل أي عمل إلا إلى نماذج مسموح لها بفئة بياناته: على هذا الخادم أو داخل شبكتكم حتى «${ceil('on-box').ar}»، وفي سحابة داخل ${home.ar} حتى «${ceil('in-country-cloud').ar}»، وفي سحابة خارج ${home.ar} حتى «${ceil('global-cloud').ar}».`,
  });
  for (const c of listConnections(false, null).filter((x) => x.enabled)) {
    const p = PLACE[c.residency](home);
    out.push({ en: `${c.name} (${p.en}): at most ${C(c.maxClass).en}`, ar: `${c.name} (${p.ar}): حتى «${C(c.maxClass).ar}» كحد أقصى` });
  }
  out.push({ en: `A person's own AI account receives at most ${C('internal').en} information.`, ar: `لا يتلقى حساب الذكاء الاصطناعي الخاص بشخص أكثر من معلومات «${C('internal').ar}».` });
  const chain = verifyChain();
  out.push(
    chain.ok
      ? { en: `Any later change to the activity record would show as a break in its chain of fingerprints, checked on ${day}: ${chain.checked} entries, unbroken.`, ar: `أي تغيير لاحق في سجل النشاط يظهر انقطاعًا في سلسلة بصماته، التي فُحصت في ${day}: عدد قيوده ${chain.checked}، ولم تنقطع.` }
      : { en: `The activity record's chain of fingerprints was checked on ${day} and is broken at entry ${chain.brokenAt}. [Find out why before relying on it.]`, ar: `فُحصت سلسلة بصمات سجل النشاط في ${day} ووُجد انقطاع عند القيد ${chain.brokenAt}. [اعرفوا السبب قبل الاعتماد عليه.]` },
  );
  const oidc = getOidc();
  const ways = signInWays();
  if (ssoReady(oidc)) out.push({ en: `Sign-in: the organisation's single sign-on (${hostOf(oidc.issuer) || oidc.issuer})${ways.password ? ', or a password' : ''}.`, ar: `تسجيل الدخول: الدخول الموحّد لدى الجهة (${hostOf(oidc.issuer) || oidc.issuer})${ways.password ? '، أو كلمة مرور' : ''}.` });
  else if (ways.password) out.push({ en: 'Sign-in: a password for each person.', ar: 'تسجيل الدخول: كلمة مرور لكل شخص.' });
  if (ways.personas) out.push({ en: 'Sign-in on this demonstration: choosing a name, with no password.', ar: 'تسجيل الدخول في هذا العرض: باختيار الاسم دون كلمة مرور.' });
  if (!ssoReady(oidc) && !ways.password && !ways.personas) out.push({ en: 'Sign-in: [no way to sign in is set up yet]', ar: 'تسجيل الدخول: [لم تُضبط بعد أي طريقة لتسجيل الدخول]' });
  out.push({ en: 'A person approves before Sullam sends, pays, deletes or changes anything outside, unless a use is set to act and report (see how a person checks each use).', ar: 'يوافق شخص قبل أن يرسل سُلّم أو يدفع أو يحذف أو يغيّر أي شيء خارجه، ما لم يُضبط الاستخدام على «التصرف ثم الإبلاغ» (انظروا كيف يتحقق شخص من كل استخدام).' });
  return out;
}

const SEE_MEASURES: Bi = { en: 'See "Security measures" for the whole organisation.', ar: 'انظروا «التدابير الأمنية» للجهة كلها.' };

function recordOf(u: Use, f: Fields, home: Bi, grounds: Map<string, Bi | null>, measures: Bi[], day: string): ProcessingRecord {
  const recipients = recipientsOf(u, home, grounds);
  const abroad = recipients.filter((r) => r.abroad !== 'no');
  const purpose = both(u.purpose, u.purpose_ar);
  const basis = both(f.basis, f.basis_ar);
  const subjects = both(f.subjects, f.subjects_ar);
  const retention = both(f.retention, f.retention_ar);
  const extra = both(f.categories, f.categories_ar);
  const categories = [...suggestedCategories(u.highestClass, f.special), ...(extra ? [extra] : [])];
  // The processing ended on the date an administrator gave, else the day the use was retired in the register;
  // a use no longer in Sullam has ended, on a date not recorded.
  const endedOn = (f.endedOn && isDate(f.endedOn) ? f.endedOn : null) || (u.status === 'retired' ? retiredOn(u.key) : null);
  const ended = !!endedOn || u.status === 'retired' || u.gone;
  const triggers = triggersOf({ highestClass: u.highestClass, special: f.special, firstUsed: u.firstUsed, oversight: u.oversight }, day);
  const where = u.where && u.kind !== 'goals' ? u.where : null;
  const useLine: Bi = { en: `${u.name.en} · ${KIND_TEXT[u.kind].en}${where ? ` · ${where.en}` : ''}`, ar: `${u.name.ar} · ${KIND_TEXT[u.kind].ar}${where ? ` · ${where.ar}` : ''}` };
  const period: Bi = ended
    ? endedOn
      ? { en: `Ended on ${endedOn}; keep this record until ${keepUntil(endedOn)}`, ar: `انتهت في ${endedOn}؛ يُحتفظ بهذا السجل حتى ${keepUntil(endedOn)}` }
      : { en: 'Ended; the end date is not recorded, so the record is kept until one is', ar: 'انتهت؛ ولم يُسجَّل تاريخ انتهائها، فيُحتفظ بالسجل إلى أن يُسجَّل' }
    : u.firstUsed
      ? { en: `Running, first used on ${u.firstUsed.slice(0, 10)}, ${u.jobs} ${u.jobs === 1 ? 'time' : 'times'} so far`, ar: `جارية، استُخدمت أول مرة في ${u.firstUsed.slice(0, 10)}، وعدد مرات الاستخدام حتى الآن ${u.jobs}` }
      : { en: 'Not used yet', ar: 'لم تُستخدم بعد' };
  const assessmentLine: Bi = triggers.length
    ? { en: `Indicated: ${triggers.map((t) => TRIGGER_TEXT[t].en).join('; ')}`, ar: `مطلوب: ${triggers.map((t) => TRIGGER_TEXT[t].ar).join('؛ ')}` }
    : { en: 'Not indicated by the facts Sullam holds', ar: 'غير مطلوب بحسب الوقائع المتوفرة لدى سُلّم' };
  const recipientLines = recipients.map((r) => ({ en: `${r.what.en}: ${r.name.en} (${r.where.en})`, ar: `${r.what.ar}: ${r.name.ar} (${r.where.ar})` }));
  const fields: Field[] = [
    { id: 'use', lines: [useLine], todo: false, from: 'sullam' },
    { id: 'purposes', lines: purpose ? [purpose] : [], todo: !purpose, from: 'person' },
    { id: 'basis', lines: basis ? [basis] : [], todo: !basis, from: 'person' },
    { id: 'subjects', lines: subjects ? [subjects] : [], todo: !subjects, from: 'person' },
    { id: 'categories', lines: categories, todo: false, from: extra ? 'both' : 'sullam' },
    { id: 'recipients', lines: recipientLines.length ? recipientLines : [{ en: 'None recorded yet', ar: 'لم يُسجَّل أي منها بعد' }], todo: false, from: 'sullam' },
    { id: 'transfers', lines: abroad.length ? abroad.map(transferText) : [{ en: 'None recorded', ar: 'لم يُسجَّل أي نقل' }], todo: false, from: abroad.some((r) => r.ground) ? 'both' : 'sullam' },
    { id: 'retention', lines: retention ? [retention] : [], todo: !retention, from: 'person' },
    { id: 'measures', lines: [SEE_MEASURES], todo: false, from: 'sullam' },
    { id: 'oversight', lines: [OVERSIGHT_TEXT[u.oversight]], todo: false, from: 'sullam' },
    { id: 'period', lines: [period], todo: false, from: f.endedOn ? 'both' : 'sullam' },
    { id: 'assessment', lines: [assessmentLine], todo: false, from: 'sullam' },
  ];
  const line = (id: FieldId) => fields.find((x) => x.id === id)!;
  const shown = (id: FieldId) => (line(id).todo ? [TO_COMPLETE] : line(id).lines);
  const judge = (k: (typeof JUDGEMENT)[number]) => {
    const v = both(f[k], f[`${k}_ar` as TextField]);
    return v ? [v] : [];
  };
  // Built from the aliases, not from the names the jobs kept: a personal alias carries the name its owner gave it.
  const models = [...new Map(u.aliasIds.map(modelText).map((b) => [b.en, b])).values()];
  const tech: Bi[] = [
    { en: `Models: ${models.length ? models.map((b) => b.en).join(', ') : 'none used yet'}`, ar: `النماذج: ${models.length ? models.map((b) => b.ar).join('، ') : 'لم يُستخدم أي نموذج بعد'}` },
    { en: `Tools its work called: ${u.tools.length ? u.tools.join(', ') : 'none yet'}`, ar: `الأدوات التي استدعاها عمله: ${u.tools.length ? u.tools.join('، ') : 'لا شيء بعد'}` },
    OVERSIGHT_TEXT[u.oversight],
  ];
  const headings: Heading[] = HEADINGS.map((h) => ({
    id: h.id,
    judgement: h.judgement,
    lines:
      h.id === 'description'
        ? [useLine, period, ...(u.highestClass ? [{ en: `Highest data class its work has handled: ${CLASS_TEXT[u.highestClass].en}`, ar: `أعلى فئة بيانات تعامل معها عمله: «${CLASS_TEXT[u.highestClass].ar}»` }] : [])]
        : h.id === 'purposes'
          ? shown('purposes')
          : h.id === 'basis'
            ? shown('basis')
            : h.id === 'data'
              ? [...line('categories').lines, ...shown('subjects').map((s) => ({ en: `People: ${s.en}`, ar: `الأشخاص: ${s.ar}` }))]
              : h.id === 'recipients'
                ? [...line('recipients').lines, ...line('transfers').lines.map((s) => ({ en: `Outside ${home.en}: ${s.en}`, ar: `خارج ${home.ar}: ${s.ar}` }))]
                : h.id === 'technology'
                  ? tech
                  : h.id === 'why'
                    ? [assessmentLine]
                    : h.id === 'measures'
                      ? measures
                      : judge(h.id as (typeof JUDGEMENT)[number]),
  }));
  return {
    key: u.key,
    name: u.name,
    kind: KIND_TEXT[u.kind],
    where,
    fields,
    todo: fields.filter((x) => x.todo).map((x) => x.id),
    recipients,
    ended,
    endedOn,
    keepUntil: keepUntil(endedOn),
    assessment: { needed: triggers.length > 0, triggers, headings },
  };
}

export interface ProfileView {
  legalName: Bi | null;
  contact: Bi | null;
  country: Bi | null;
  regimes: Bi[];
  todo: ('legalName' | 'contact' | 'country' | 'regimes')[];
}
export function profileView(p: Profile): ProfileView {
  const v: ProfileView = { legalName: both(p.legalName, p.legalName_ar), contact: both(p.contact, p.contact_ar), country: homeOf(p), regimes: p.regimes.filter((r) => REGIMES.includes(r)).map((r) => REGIME_TEXT[r]), todo: [] };
  if (!v.legalName) v.todo.push('legalName');
  if (!v.contact) v.todo.push('contact');
  if (!v.country) v.todo.push('country');
  if (!v.regimes.length) v.todo.push('regimes');
  return v;
}

export interface Drafts {
  generatedAt: string;
  day: string;
  profile: ProfileView;
  home: Bi;
  measures: Bi[];
  records: ProcessingRecord[];
}

/**
 * Every record and assessment as of now, one for each use in the register. A record whose processing ended
 * more than five years ago leaves the list (a saved version still holds it); one with no end date stays.
 */
export function buildDrafts(day = today()): Drafts {
  const p = getProfile();
  const home = homeOf(p) || HOME_UNSET;
  const fields = savedFields();
  const grounds = savedGrounds();
  const measures = securityMeasures(home, day);
  const records = listUses()
    .map((u) => recordOf(u, fields.get(u.key) || NO_FIELDS(), home, grounds, measures, day))
    .filter((r) => !r.keepUntil || r.keepUntil >= day);
  return { generatedAt: now(), day, profile: profileView(p), home, measures, records };
}

// ---- exports ------------------------------------------------------------------------------------------------
export interface VersionMeta {
  version: number;
  madeAt: string;
  signedAt: string | null;
}
const pick = (b: Bi | null | undefined, lang: Lang) => (b ? b[lang] || b.en : '');
const pickAll = (xs: Bi[], lang: Lang) => xs.map((x) => pick(x, lang));
const TITLE: Bi = { en: 'Records of processing and impact assessments', ar: 'سجلات المعالجة وتقييمات الأثر' };
const versionLine = (m: VersionMeta, exportedOn: string): Bi => ({
  en: `Version ${m.version}, saved on ${m.madeAt.slice(0, 10)}; exported on ${exportedOn}. ${m.signedAt ? `Signed off on ${m.signedAt.slice(0, 10)}.` : 'Not signed off yet.'}`,
  ar: `الإصدار ${m.version}، حُفظ في ${m.madeAt.slice(0, 10)}؛ وصُدّر في ${exportedOn}. ${m.signedAt ? `اعتُمد في ${m.signedAt.slice(0, 10)}.` : 'لم يُعتمد بعد.'}`,
});

const COLUMNS: [string, Bi][] = [
  ['version', { en: 'Version', ar: 'الإصدار' }],
  ['version_date', { en: 'Version date', ar: 'تاريخ الإصدار' }],
  ['note', { en: 'Note', ar: 'ملاحظة' }],
  ['key', { en: 'Key', ar: 'المعرّف' }],
  ['name', { en: 'Use', ar: 'الاستخدام' }],
  ['kind', { en: 'Kind', ar: 'النوع' }],
  ['where', { en: 'Where', ar: 'المكان' }],
  ...FIELD_ORDER.filter((f) => f !== 'use').map((f) => [f, FIELD_TEXT[f]] as [string, Bi]),
  ['keep_until', { en: 'Keep this record until', ar: 'يُحتفظ بالسجل حتى' }],
  ['to_complete', { en: 'To complete', ar: 'يُستكمل' }],
];

/** One record for the files, in one language. */
export function exportRecord(r: ProcessingRecord, d: Pick<Drafts, 'measures'>, m: VersionMeta, lang: Lang) {
  const out: Record<string, unknown> = { version: m.version, version_date: m.madeAt.slice(0, 10), note: pick(DRAFT_NOTE, lang), key: r.key, name: pick(r.name, lang), kind: pick(r.kind, lang), where: pick(r.where, lang) };
  for (const f of r.fields) if (f.id !== 'use') out[f.id] = f.id === 'measures' ? pickAll(d.measures, lang) : f.todo ? pick(TO_COMPLETE, lang) : pickAll(f.lines, lang);
  out.keep_until = r.keepUntil || '';
  out.to_complete = r.todo.map((id) => pick(FIELD_TEXT[id], lang));
  return out;
}

const csvCell = (v: unknown, lang: Lang) => {
  let s = Array.isArray(v) ? v.join(lang === 'ar' ? '؛ ' : '; ') : String(v ?? '');
  s = s.replace(/\r?\n/g, ' ');
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
};

export function exportCsv(d: Drafts, m: VersionMeta, lang: Lang) {
  const head = COLUMNS.map(([, h]) => csvCell(h[lang], lang)).join(',');
  const rows = d.records.map((r) => {
    const x = exportRecord(r, d, m, lang);
    return COLUMNS.map(([k]) => csvCell(x[k], lang)).join(',');
  });
  return '﻿' + [head, ...rows].join('\r\n') + '\r\n';
}

export function exportJson(d: Drafts, m: VersionMeta, lang: Lang, exportedOn: string) {
  return {
    title: pick(TITLE, lang),
    note: pick(DRAFT_NOTE, lang),
    version: m.version,
    version_date: m.madeAt.slice(0, 10),
    exported_on: exportedOn,
    signed_off_on: m.signedAt ? m.signedAt.slice(0, 10) : null,
    lang,
    organisation: {
      legal_name: pick(d.profile.legalName, lang) || pick(TO_COMPLETE, lang),
      privacy_contact: pick(d.profile.contact, lang) || pick(TO_COMPLETE, lang),
      home_country: pick(d.profile.country, lang) || pick(TO_COMPLETE, lang),
      laws_that_may_apply: d.profile.regimes.length ? pickAll(d.profile.regimes, lang) : pick(TO_COMPLETE, lang),
      counsel: pick(COUNSEL.regimes, lang),
    },
    security_measures: pickAll(d.measures, lang),
    columns: Object.fromEntries(COLUMNS.map(([k, h]) => [k, h[lang]])),
    records: d.records.map((r) => ({
      ...exportRecord(r, d, m, lang),
      impact_assessment: {
        indicated: r.assessment.needed,
        why: r.assessment.triggers.map((t) => pick(TRIGGER_TEXT[t], lang)),
        counsel: pick(COUNSEL.headings, lang),
        headings: r.assessment.headings.map((h) => ({ id: h.id, heading: pick(HEADINGS.find((x) => x.id === h.id)!.title, lang), for_the_dpo: h.judgement, text: pickAll(h.lines, lang) })),
      },
    })),
  };
}

/** Markdown with its marks taken as text, and, in Arabic, names, dates and numbers kept in their own order. */
const md = (s: string) => s.replace(/\r?\n/g, ' ').replace(/([\\`*_{}[\]()#+\-.!|>~])/g, '\\$1');
// In Arabic, each run of Latin letters and digits goes in a left-to-right isolate. A bracket inside an isolate is
// drawn left to right and not mirrored, so an isolate must hold both brackets of a pair or neither: a run is cut at
// every escaped bracket whose partner lies outside it, as in «(المرسوم ... لسنة 2021)» or «خاص بشخص (openai) · mine-1»,
// and that bracket stays outside the isolates, with its escape, where the right-to-left text mirrors it.
const ISO = (m: string) => (/[A-Za-z0-9]/.test(m) ? `⁨${m}⁩` : m);
const cut = (m: string) => {
  const opens: number[] = [];
  const lone: number[] = [];
  for (let i = 0; i < m.length; i++) {
    if (m[i] !== '\\') continue;
    const ch = m[++i];
    if (ch === '(') opens.push(i - 1);
    else if (ch === ')') {
      if (opens.length) opens.pop();
      else lone.push(i - 1);
    }
  }
  const at = [...lone, ...opens].sort((a, b) => a - b);
  let out = '';
  let from = 0;
  for (const p of at) {
    out += ISO(m.slice(from, p)) + m.slice(p, p + 2);
    from = p + 2;
  }
  return out + ISO(m.slice(from));
};
const iso = (s: string, lang: Lang) => (lang !== 'ar' || !/[A-Za-z0-9]/.test(s) ? s : s.replace(/([A-Za-z0-9][^؀-ۿ«»،؛]*[A-Za-z0-9)]|[A-Za-z0-9])/g, cut));
/** Plain text as Markdown for the Word file, isolated in Arabic. Exported for scripts/processing-check.mts. */
export const mdt = (s: string, lang: Lang) => iso(md(s), lang);

/** The Word file: the organisation, the security measures, each record as a table, then each assessment indicated. */
export function exportMarkdown(d: Drafts, m: VersionMeta, lang: Lang, exportedOn: string) {
  const w = (b: Bi | null | undefined) => mdt(pick(b, lang), lang);
  const L: string[] = [];
  L.push(`# ${w(TITLE)}`, '', `**${w(DRAFT_NOTE)}**`, '', w(versionLine(m, exportedOn)), '');
  const row = (label: Bi, value: string) => `| ${w(label)} | ${value} |`;
  const todo = mdt(pick(TO_COMPLETE, lang), lang);
  L.push(`## ${w({ en: 'The organisation', ar: 'الجهة' })}`, '', `| ${w({ en: 'Item', ar: 'البند' })} | ${w({ en: 'Entry', ar: 'القيد' })} |`, '| --- | --- |');
  L.push(row({ en: 'Legal name', ar: 'الاسم النظامي' }, w(d.profile.legalName) || todo));
  L.push(row({ en: 'Privacy contact', ar: 'جهة التواصل بشأن الخصوصية' }, w(d.profile.contact) || todo));
  L.push(row({ en: 'Home country', ar: 'دولة المقر' }, w(d.profile.country) || todo));
  L.push(row({ en: 'Laws that may apply', ar: 'الأنظمة التي قد تنطبق' }, d.profile.regimes.length ? d.profile.regimes.map((x) => w(x)).join(lang === 'ar' ? '؛ ' : '; ') : todo));
  L.push('', w(COUNSEL.regimes), '');
  L.push(`## ${w(FIELD_TEXT.measures)}`, '', ...d.measures.map((x) => `- ${w(x)}`), '');
  L.push(`## ${w({ en: 'Records of processing', ar: 'سجلات المعالجة' })}`, '', w(COUNSEL.basis), '');
  for (const r of d.records) {
    L.push(`### ${w(r.name)}`, '', `| ${w({ en: 'Field', ar: 'الحقل' })} | ${w({ en: 'Entry', ar: 'القيد' })} |`, '| --- | --- |');
    for (const f of r.fields) L.push(row(f.id === 'transfers' ? { en: `Transfers outside ${d.home.en}, with their ground`, ar: `النقل إلى خارج ${d.home.ar} وسنده` } : FIELD_TEXT[f.id], f.todo ? todo : f.lines.map((x) => w(x)).join(lang === 'ar' ? '؛ ' : '; ')));
    L.push('');
  }
  const needed = d.records.filter((r) => r.assessment.needed);
  L.push(`## ${w({ en: 'Impact assessments', ar: 'تقييمات الأثر' })}`, '', w(COUNSEL.headings), '');
  if (!needed.length) L.push(w({ en: 'The facts Sullam holds indicate no assessment. The DPO decides.', ar: 'لا تشير الوقائع المتوفرة لدى سُلّم إلى الحاجة إلى أي تقييم. والقرار لمسؤول حماية البيانات.' }), '');
  for (const r of needed) {
    L.push(`### ${w(r.name)}`, '');
    for (const h of r.assessment.headings) {
      L.push(`#### ${w(HEADINGS.find((x) => x.id === h.id)!.title)}`, '');
      if (h.judgement && !h.lines.length) L.push(w(FOR_DPO), '');
      else L.push(...h.lines.map((x) => `- ${w(x)}`), '');
    }
  }
  const not = d.records.filter((r) => !r.assessment.needed);
  if (not.length) L.push(`### ${w({ en: 'Uses for which the facts indicate no assessment', ar: 'استخدامات لا تشير الوقائع إلى حاجتها إلى تقييم' })}`, '', ...not.map((r) => `- ${w(r.name)}`), '');
  return L.join('\n');
}

export const exportDocx = (d: Drafts, m: VersionMeta, lang: Lang, exportedOn: string) => makeDocx(exportMarkdown(d, m, lang, exportedOn), { title: pick(TITLE, lang), rtl: lang === 'ar' });

// ---- versions -----------------------------------------------------------------------------------------------
interface VersionRow {
  version: number;
  made_at: string;
  made_by: string;
  note: string;
  content_json: string;
  signed_by: string | null;
  signed_at: string | null;
  signed_note: string | null;
}
const getVersion = (n: number) => get<VersionRow>('SELECT * FROM processing_versions WHERE version = ?', n);
const metaOf = (v: VersionRow): VersionMeta => ({ version: v.version, madeAt: v.made_at, signedAt: v.signed_at });

// ---- routes -------------------------------------------------------------------------------------------------
type Person = { id: string; name: string; name_ar: string | null };
const peopleMap = () => new Map<string, Person>(listPeople().map((u) => [u.id, { id: u.id, name: u.name, name_ar: u.name_ar || null }]));
/** The body, and then the administrator asked about again (freshBody): a change acts on who they are when it arrives. */
const json = (c: Context) => freshBody(c as Context<AppEnv>);
const str = (v: any, max: number) => (typeof v === 'string' ? v.replace(/\r\n?/g, '\n').trim().slice(0, max) : '');
const bad = (c: Context, en: string, ar: string, status: 400 | 404 | 409 = 400) => c.json({ error: en, error_ar: ar }, status);

function versions() {
  const people = peopleMap();
  const who = (id: string | null) => (id ? people.get(id) || { id, name: id, name_ar: null } : null);
  return all<any>('SELECT version, made_at, made_by, note, signed_by, signed_at, signed_note, json_extract(content_json, \'$.records\') AS records FROM processing_versions ORDER BY version DESC').map((v) => {
    const recs = P<any[]>(v.records, []) || [];
    return {
      version: v.version as number,
      madeAt: v.made_at as string,
      madeBy: who(v.made_by),
      note: v.note || '',
      signedAt: v.signed_at || null,
      signedBy: who(v.signed_by),
      signedNote: v.signed_note || '',
      records: recs.length,
      assessments: recs.filter((r) => r?.assessment?.needed).length,
      toComplete: recs.reduce((n, r) => n + (r?.todo?.length || 0), 0),
    };
  });
}

function changes(subject: string) {
  const people = peopleMap();
  return all<any>("SELECT seq, at, actor, summary FROM ledger WHERE action LIKE 'processing.%' AND subject = ? ORDER BY seq DESC LIMIT 50", subject).map((r) => ({
    seq: r.seq,
    at: r.at,
    by: people.get(r.actor) || { id: r.actor, name: r.actor, name_ar: null },
    summary: r.summary,
  }));
}

const FIELD_LABEL: Record<keyof Fields, string> = {
  basis: 'lawful basis',
  basis_ar: 'Arabic lawful basis',
  subjects: 'people the data is about',
  subjects_ar: 'Arabic people the data is about',
  categories: 'kinds of personal data',
  categories_ar: 'Arabic kinds of personal data',
  retention: 'how long it is kept',
  retention_ar: 'Arabic how long it is kept',
  necessity: 'necessity',
  necessity_ar: 'Arabic necessity',
  proportionality: 'proportionality',
  proportionality_ar: 'Arabic proportionality',
  risks: 'risks',
  risks_ar: 'Arabic risks',
  mitigation: 'measures to address the risks',
  mitigation_ar: 'Arabic measures to address the risks',
  special: 'special categories',
  endedOn: 'end of processing',
};

/** Mounted at /api/admin/processing. */
export function processingRoutes() {
  const r = new Hono<AppEnv>();
  // Administrators and auditors may open and export it (an administrator passes every permission).
  r.use('*', requirePerm('ledger.read'));

  r.get('/', (c) => {
    const me = c.get('user');
    const p = getProfile();
    return c.json({ drafts: buildDrafts(), profile: p, canEdit: can(me, 'admin'), versions: versions(), today: today(), note: DRAFT_NOTE });
  });

  r.get('/records/:key', (c) => {
    const key = c.req.param('key');
    const rec = buildDrafts().records.find((x) => x.key === key);
    if (!rec) return bad(c, 'There is no record for this use.', 'لا يوجد سجل لهذا الاستخدام.', 404);
    return c.json({ record: rec, fields: getFields(key), history: changes(key) });
  });

  r.get('/versions', (c) => c.json({ versions: versions() }));

  // A saved version as a file: Word, CSV or JSON, in English or Arabic. Each export is a line in the ledger, written
  // once the file is built, so a failed export is not logged. An export changes nothing, so nothing is published.
  r.get('/versions/:version/export', async (c) => {
    const me = c.get('user');
    const n = Number(c.req.param('version'));
    const v = Number.isInteger(n) ? getVersion(n) : undefined;
    if (!v) return bad(c, 'There is no such version.', 'لا يوجد هذا الإصدار.', 404);
    const lang: Lang = c.req.query('lang') === 'ar' ? 'ar' : 'en';
    const asked = c.req.query('format');
    const format = asked === 'json' ? 'json' : asked === 'csv' ? 'csv' : 'docx';
    const d = P<Drafts>(v.content_json, null as any);
    const m = metaOf(v);
    const day = today();
    const name = `sullam-privacy-records-v${v.version}-${v.made_at.slice(0, 10)}-${lang}.${format}`;
    const logged = () =>
      record({
        actor: me.id,
        actorType: 'user',
        action: 'processing.exported',
        subject: `version:${v.version}`,
        summary: `${me.name} exported version ${v.version} of the records of processing and impact assessments (${format === 'docx' ? 'Word' : format.toUpperCase()}, ${lang === 'ar' ? 'Arabic' : 'English'}).`,
        data: { version: v.version, format, lang, file: name },
      });
    c.header('Content-Disposition', `attachment; filename="${name}"`);
    c.header('Cache-Control', 'no-store');
    if (format === 'json') {
      const body = JSON.stringify(exportJson(d, m, lang, day), null, 2);
      logged();
      c.header('Content-Type', 'application/json; charset=utf-8');
      return c.body(body);
    }
    if (format === 'csv') {
      const body = exportCsv(d, m, lang);
      logged();
      c.header('Content-Type', 'text/csv; charset=utf-8');
      return c.body(body);
    }
    const buf = await exportDocx(d, m, lang, day);
    logged();
    c.header('Content-Type', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
    return c.body(new Uint8Array(buf));
  });

  // ---- only administrators below ----------------------------------------------------------------------------
  r.put('/profile', requirePerm('admin'), async (c) => {
    const b = await json(c);
    const me = c.get('user');
    const before = getProfile();
    const next: Profile = { ...before };
    for (const k of ['legalName', 'legalName_ar', 'contact', 'contact_ar', 'countryOther', 'countryOther_ar'] as const) if (b[k] !== undefined) next[k] = str(b[k], 300);
    if (b.country !== undefined) {
      if (b.country !== '' && !COUNTRIES.includes(b.country)) return bad(c, 'Choose the UAE, Saudi Arabia or another country.', 'اختاروا الإمارات أو السعودية أو دولة أخرى.');
      next.country = b.country;
    }
    if (b.regimes !== undefined) {
      if (!Array.isArray(b.regimes) || b.regimes.some((x: any) => !REGIMES.includes(x))) return bad(c, 'Choose the laws from the list.', 'اختاروا الأنظمة من القائمة.');
      next.regimes = REGIMES.filter((x) => b.regimes.includes(x));
    }
    if (next.country !== 'other') {
      next.countryOther = '';
      next.countryOther_ar = '';
    }
    const changed = (Object.keys(next) as (keyof Profile)[]).filter((k) => J(before[k]) !== J(next[k]));
    if (!changed.length) return c.json({ profile: next, drafts: buildDrafts() });
    tx(() => {
      setSetting('privacy_profile', next);
      record({
        actor: me.id,
        actorType: 'user',
        action: 'processing.changed',
        subject: 'profile',
        summary: `${me.name} changed the organisation's details for the records of processing: ${changed.join(', ')}.`,
        data: { before, after: next },
      });
    });
    publish('global', 'processing.changed', { key: 'profile' });
    return c.json({ profile: next, drafts: buildDrafts() });
  });

  r.put('/records/:key', requirePerm('admin'), async (c) => {
    const b = await json(c);
    const me = c.get('user');
    const key = c.req.param('key');
    const use = listUses().find((u) => u.key === key);
    if (!use) return bad(c, 'There is no record for this use.', 'لا يوجد سجل لهذا الاستخدام.', 404);
    const before = getFields(key);
    const next: Fields = { ...before };
    for (const f of TEXT_FIELDS) if (b[f] !== undefined) next[f] = str(b[f], 2000);
    if (b.special !== undefined) {
      if (!['yes', 'no', ''].includes(b.special)) return bad(c, 'Say yes, no or not yet known.', 'اختاروا نعم أو لا أو غير معروف بعد.');
      next.special = b.special;
    }
    if (b.endedOn !== undefined) {
      const v = str(b.endedOn, 10);
      if (v && (!isDate(v) || v > today())) return bad(c, 'The end of processing must be a real date, today or earlier.', 'يجب أن يكون تاريخ انتهاء المعالجة تاريخًا صحيحًا، اليوم أو قبله.');
      next.endedOn = v;
    }
    const changed = (Object.keys(next) as (keyof Fields)[]).filter((k) => (before[k] ?? '') !== (next[k] ?? ''));
    if (changed.length) {
      tx(() => {
        run(
          `INSERT INTO processing_records (key, fields_json, updated_by, updated_at) VALUES (?,?,?,?)
           ON CONFLICT(key) DO UPDATE SET fields_json = excluded.fields_json, updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
          key,
          J(next),
          me.id,
          now(),
        );
        record({
          actor: me.id,
          actorType: 'user',
          action: 'processing.changed',
          subject: key,
          summary: `${me.name} changed the record of processing for “${use.name.en}”: ${changed.map((k) => FIELD_LABEL[k]).join(', ')}.`,
          data: { key, before, after: next },
        });
      });
      publish('global', 'processing.changed', { key });
    }
    const rec = buildDrafts().records.find((x) => x.key === key) || null;
    return c.json({ record: rec, fields: getFields(key), history: changes(key) });
  });

  // The ground for sending data to a recipient outside the home country, kept against the recipient.
  r.put('/grounds/:key', requirePerm('admin'), async (c) => {
    const b = await json(c);
    const me = c.get('user');
    const key = c.req.param('key');
    if (!/^(conn|agent|mcp|system):[\w.-]{1,120}$/.test(key)) return bad(c, 'There is no such recipient.', 'لا توجد هذه الجهة المستلمة.', 404);
    const ground = str(b.ground, 1000);
    const ground_ar = str(b.ground_ar, 1000);
    const before = get<any>('SELECT ground, ground_ar FROM processing_grounds WHERE key = ?', key) || { ground: '', ground_ar: '' };
    if (before.ground === ground && before.ground_ar === ground_ar) return c.json({ ok: true });
    tx(() => {
      run(
        `INSERT INTO processing_grounds (key, ground, ground_ar, updated_by, updated_at) VALUES (?,?,?,?,?)
         ON CONFLICT(key) DO UPDATE SET ground = excluded.ground, ground_ar = excluded.ground_ar, updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
        key,
        ground,
        ground_ar,
        me.id,
        now(),
      );
      record({
        actor: me.id,
        actorType: 'user',
        action: 'processing.changed',
        subject: `ground:${key}`,
        summary: `${me.name} ${ground || ground_ar ? 'recorded' : 'cleared'} the ground for sending data outside the home country to ${key}.`,
        data: { key, before: { ground: before.ground, ground_ar: before.ground_ar }, after: { ground, ground_ar } },
      });
    });
    publish('global', 'processing.changed', { key });
    return c.json({ ok: true });
  });

  // Saving the drafts as they are now makes the next numbered, dated version. Versions are never changed or deleted.
  r.post('/versions', requirePerm('admin'), async (c) => {
    const b = await json(c);
    const me = c.get('user');
    const note = str(b.note, 500);
    const d = buildDrafts();
    const n = tx(() => {
      const next = ((get<any>('SELECT MAX(version) AS n FROM processing_versions')?.n as number) || 0) + 1;
      run('INSERT INTO processing_versions (version, made_at, made_by, note, content_json) VALUES (?,?,?,?,?)', next, d.generatedAt, me.id, note, J(d));
      const needed = d.records.filter((x) => x.assessment.needed).length;
      const todo = d.records.reduce((k, x) => k + x.todo.length, 0) + d.profile.todo.length;
      record({
        actor: me.id,
        actorType: 'user',
        action: 'processing.generated',
        subject: `version:${next}`,
        summary: `${me.name} saved version ${next} of the records of processing and impact assessments: ${d.records.length} records, ${needed} assessments indicated, ${todo} fields to complete.${note ? ` Note: ${note}` : ''}`,
        data: { version: next, records: d.records.length, assessments: needed, toComplete: todo, note },
      });
      return next;
    });
    publish('global', 'processing.changed', { version: n });
    return c.json({ version: n, versions: versions() });
  });

  // A named administrator signs off one version, once.
  r.post('/versions/:version/signoff', requirePerm('admin'), async (c) => {
    const b = await json(c);
    const me = c.get('user');
    const n = Number(c.req.param('version'));
    const v = Number.isInteger(n) ? getVersion(n) : undefined;
    if (!v) return bad(c, 'There is no such version.', 'لا يوجد هذا الإصدار.', 404);
    if (v.signed_at) return bad(c, 'This version is already signed off. Save a new version to sign off changes.', 'اعتُمد هذا الإصدار من قبل. احفظوا إصدارًا جديدًا لاعتماد التغييرات.', 409);
    const note = str(b.note, 500);
    const at = now();
    // Another administrator may have signed off between the read above and now: the ledger line is written
    // only when this request is the one that signed it.
    const signed = tx(() => {
      if (Number(run('UPDATE processing_versions SET signed_by = ?, signed_at = ?, signed_note = ? WHERE version = ? AND signed_at IS NULL', me.id, at, note, v.version).changes) !== 1) return false;
      record({
        actor: me.id,
        actorType: 'user',
        action: 'processing.signed',
        subject: `version:${v.version}`,
        summary: `${me.name} signed off version ${v.version} of the records of processing and impact assessments.${note ? ` Note: ${note}` : ''}`,
        data: { version: v.version, note },
      });
      return true;
    });
    if (!signed) return bad(c, 'This version is already signed off. Save a new version to sign off changes.', 'اعتُمد هذا الإصدار من قبل. احفظوا إصدارًا جديدًا لاعتماد التغييرات.', 409);
    publish('global', 'processing.changed', { version: v.version });
    return c.json({ versions: versions() });
  });

  return r;
}
