// Settings → Governance → Privacy records (issue 283): a record of processing and an impact-assessment draft for
// each use in the register of AI uses (Register.tsx). Sullam fills what it knows from live settings (the kinds of
// data each use has handled, the models and connections its work reached and where they run, the security
// settings); an administrator writes what only a person can say (the organisation's details, the lawful basis,
// the people concerned, how long data is kept, the grounds for sending data abroad, and the judgement headings of
// the assessment). A blank required field shows as "To complete". Saving makes a dated, numbered version that an
// administrator signs off and anyone who opens this page can export. Everything here is a draft for the DPO and
// not legal advice; each change, version, sign-off and export is kept in the activity record with who did it.
import { Fragment, useEffect, useState, type ReactNode } from 'react';
import { api, useApi } from '../../lib/api.ts';
import { textLang, useI18n } from '../../lib/i18n.tsx';
import { Badge, Dropdown, ErrorNote, Icon, Loading, Modal, RelTime, Seg, Spinner, Switch, confirmDialog, toast, toastError } from '../../ui/index.tsx';
import { CardHead, Head, personName, useLive, type Bi2 } from './shared.tsx';

type Country = 'AE' | 'SA' | 'other';
type Regime = 'uae' | 'difc' | 'adgm' | 'ksa';
type FieldId = 'use' | 'purposes' | 'basis' | 'subjects' | 'categories' | 'recipients' | 'transfers' | 'retention' | 'measures' | 'oversight' | 'period' | 'assessment';
type HeadingId = 'description' | 'purposes' | 'basis' | 'data' | 'recipients' | 'technology' | 'why' | 'measures' | 'necessity' | 'proportionality' | 'risks' | 'mitigation';
interface Person {
  id: string;
  name: string;
  name_ar?: string;
}
interface Profile {
  legalName: string;
  legalName_ar: string;
  contact: string;
  contact_ar: string;
  country: Country | '';
  countryOther: string;
  countryOther_ar: string;
  regimes: Regime[];
}
interface Field {
  id: FieldId;
  lines: Bi2[];
  todo: boolean;
  from: 'sullam' | 'person' | 'both';
}
interface Recipient {
  key: string;
  what: Bi2;
  name: Bi2;
  where: Bi2;
  abroad: 'no' | 'yes' | 'unknown';
  ground: Bi2 | null;
}
interface Rec {
  key: string;
  name: Bi2;
  kind: Bi2;
  where: Bi2 | null;
  fields: Field[];
  todo: FieldId[];
  recipients: Recipient[];
  ended: boolean;
  endedOn: string | null;
  keepUntil: string | null;
  assessment: { needed: boolean; triggers: string[]; headings: { id: HeadingId; judgement: boolean; lines: Bi2[] }[] };
}
interface Drafts {
  day: string;
  home: Bi2;
  profile: { legalName: Bi2 | null; contact: Bi2 | null; country: Bi2 | null; regimes: Bi2[]; todo: string[] };
  measures: Bi2[];
  records: Rec[];
}
interface Version {
  version: number;
  madeAt: string;
  madeBy: Person | null;
  note: string;
  signedAt: string | null;
  signedBy: Person | null;
  signedNote: string;
  records: number;
  assessments: number;
  toComplete: number;
}
interface View {
  drafts: Drafts;
  profile: Profile;
  canEdit: boolean;
  versions: Version[];
  today: string;
  note: Bi2;
}
type TextField = 'basis' | 'subjects' | 'categories' | 'retention' | 'necessity' | 'proportionality' | 'risks' | 'mitigation';
type Fields = Record<TextField | `${TextField}_ar`, string> & { special: 'yes' | 'no' | ''; endedOn: string };
interface Change {
  seq: number;
  at: string;
  by: Person;
  summary: string;
}

// The server keeps the same words (server/admin/processing.ts).
const FIELD: Record<FieldId, Bi2> = {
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
const HEADING: Record<HeadingId, Bi2> = {
  description: { en: 'The processing: what it is, its scope and context', ar: 'المعالجة: ماهيتها ونطاقها وسياقها' },
  purposes: { en: 'Purposes of the processing', ar: 'أغراض المعالجة' },
  basis: { en: 'Lawful basis', ar: 'الأساس النظامي' },
  data: { en: 'Personal data and the people it is about', ar: 'البيانات الشخصية وأصحابها' },
  recipients: { en: 'Recipients and transfers outside the country', ar: 'الجهات المستلمة والنقل إلى خارج الدولة' },
  technology: { en: 'Technology used and automated steps', ar: 'التقنية المستخدمة والخطوات الآلية' },
  why: { en: 'Why an assessment is indicated', ar: 'سبب الحاجة إلى التقييم' },
  measures: { en: 'Security measures in place', ar: 'التدابير الأمنية القائمة' },
  necessity: { en: 'Necessity of the processing for its purposes', ar: 'ضرورة المعالجة لأغراضها' },
  proportionality: { en: 'Proportionality of the processing to its purposes', ar: 'تناسب المعالجة مع أغراضها' },
  risks: { en: 'Risks to the people the data is about, including to its privacy and confidentiality', ar: 'المخاطر على أصحاب البيانات، ومنها المخاطر على خصوصيتها وسريتها' },
  mitigation: { en: 'Measures to address the risks', ar: 'التدابير المقترحة لمعالجة المخاطر' },
};
const PROFILE_FIELD: Record<string, Bi2> = {
  legalName: { en: 'Legal name', ar: 'الاسم النظامي' },
  contact: { en: 'Privacy contact', ar: 'جهة التواصل بشأن الخصوصية' },
  country: { en: 'Home country', ar: 'دولة المقر' },
  regimes: { en: 'Laws that may apply', ar: 'الأنظمة التي قد تنطبق' },
};
const REGIME: Record<Regime, Bi2> = {
  uae: { en: 'UAE federal law (Federal Decree-Law 45/2021)', ar: 'القانون الاتحادي في الإمارات (المرسوم بقانون اتحادي رقم 45 لسنة 2021)' },
  difc: { en: 'DIFC (Data Protection Law 2020 and Regulation 10)', ar: 'مركز دبي المالي العالمي (قانون حماية البيانات 2020 واللائحة 10)' },
  adgm: { en: 'ADGM (Data Protection Regulations 2021)', ar: 'سوق أبوظبي العالمي (لوائح حماية البيانات 2021)' },
  ksa: { en: 'Saudi Arabia (Personal Data Protection Law and its Implementing Regulation)', ar: 'السعودية (نظام حماية البيانات الشخصية ولائحته التنفيذية)' },
};
const TO_COMPLETE: Bi2 = { en: 'To complete', ar: 'يُستكمل' };

export function Privacy() {
  const { t, tx, num } = useI18n();
  const v = useApi<View>('admin/processing');
  useLive(['processing.changed', 'register.changed'], () => v.reload(true));
  const [show, setShow] = useState<'all' | 'todo' | 'assess'>('all');
  const [open, setOpen] = useState<string | null>(null);
  const d = v.data;
  const records = d?.drafts.records || [];
  const todo = records.filter((r) => r.todo.length);
  const assess = records.filter((r) => r.assessment.needed);
  const list = show === 'todo' ? todo : show === 'assess' ? assess : records;
  const current = open ? records.find((r) => r.key === open) : undefined;
  return (
    <div className="admin-stack">
      <Head id="privacy" />
      <ErrorNote error={v.error} onRetry={() => v.reload()} />
      {!d ? (
        !v.error && (
          <div className="card pad">
            <Loading lines={5} />
          </div>
        )
      ) : (
        <>
          <section className="card pad">
            <div className="row wrap gap-8">
              <Badge tone="attention" icon="triangle-alert">
                {tx(d.note)}
              </Badge>
              <span className="small muted">
                {t(
                  'Sullam fills what it knows from its settings and never says that the organisation complies. Counsel and the DPO check every record before it is used.',
                  'يملأ سُلّم ما يعرفه من إعداداته، ولا يقول أبدًا إن الجهة ممتثلة. يراجع المستشار القانوني ومسؤول حماية البيانات كل سجل قبل استخدامه.',
                )}
              </span>
            </div>
          </section>
          <ProfileCard view={d} onSaved={() => v.reload(true)} />
          <section className="card">
            <CardHead
              icon="file-lock-2"
              title={t('Records of processing', 'سجلات المعالجة')}
              sub={t(
                `${records.length} records, one for each use in AI uses; ${todo.length} have fields to complete; ${assess.length} may need an impact assessment.`,
                `السجلات: ${num(records.length)}، سجل لكل استخدام في «استخدامات الذكاء الاصطناعي»؛ منها ${num(todo.length)} فيه حقول تُستكمل، و${num(assess.length)} قد يحتاج إلى تقييم أثر.`,
              )}
              extra={
                <Seg
                  value={show}
                  onChange={setShow}
                  options={[
                    { id: 'all', label: t('All', 'الكل') },
                    { id: 'todo', label: t(`To complete (${todo.length})`, `يُستكمل (${num(todo.length)})`) },
                    { id: 'assess', label: t(`Assessment indicated (${assess.length})`, `يحتاج إلى تقييم (${num(assess.length)})`) },
                  ]}
                />
              }
            />
            {list.length === 0 ? (
              <p className="card-body small muted">
                {show === 'all'
                  ? t('There are no uses in AI uses yet, so there is nothing to record.', 'لا توجد استخدامات في «استخدامات الذكاء الاصطناعي» بعد، فلا شيء يُسجَّل.')
                  : show === 'todo'
                    ? t('Every record has its required fields.', 'لكل سجل حقوله المطلوبة.')
                    : t('The facts Sullam holds indicate no impact assessment. The DPO decides.', 'لا تشير الوقائع المتوفرة لدى سُلّم إلى الحاجة إلى تقييم أثر. والقرار لمسؤول حماية البيانات.')}
              </p>
            ) : (
              <div className="scroll-x">
                <table className="table admin-table">
                  <thead>
                    <tr>
                      <th>{t('Use', 'الاستخدام')}</th>
                      <th>{t('To complete', 'يُستكمل')}</th>
                      <th className="admin-hide-sm">{t(`Outside ${d.drafts.home.en}`, `خارج ${d.drafts.home.ar}`)}</th>
                      <th className="admin-hide-xs">{t('Impact assessment', 'تقييم الأثر')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {list.map((r) => {
                      const out = r.recipients.filter((x) => x.abroad !== 'no');
                      return (
                        <tr key={r.key} className={r.ended ? 'off' : undefined}>
                          <td>
                            <button type="button" className="admin-person-open" onClick={() => setOpen(r.key)}>
                              <span className="col gap-4 min-w0">
                                <b {...textLang(tx(r.name))}>{tx(r.name)}</b>
                                <span className="small muted">
                                  {tx(r.kind)}
                                  {r.where ? ` · ${tx(r.where)}` : ''}
                                  {r.ended ? ` · ${t('Ended', 'انتهت')}` : ''}
                                </span>
                              </span>
                            </button>
                          </td>
                          <td className="small">{r.todo.length ? r.todo.map((f) => tx(FIELD[f])).join(t(', ', '، ')) : <span className="muted">{t('Nothing', 'لا شيء')}</span>}</td>
                          <td className="small admin-hide-sm">
                            {out.length ? (
                              <span className="col gap-4">
                                {out.map((x) => (
                                  <span key={x.key}>
                                    <bdi {...textLang(tx(x.name))}>{tx(x.name)}</bdi>
                                    {x.ground ? '' : ` · ${t('no ground recorded', 'لم يُسجَّل سند')}`}
                                  </span>
                                ))}
                              </span>
                            ) : (
                              <span className="muted">{t('None recorded', 'لم يُسجَّل أي نقل')}</span>
                            )}
                          </td>
                          <td className="small admin-hide-xs">{r.assessment.needed ? <Badge tone="attention">{t('Indicated', 'مطلوب')}</Badge> : <span className="muted">{t('Not indicated', 'غير مطلوب')}</span>}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>
          <TransfersCard view={d} onSaved={() => v.reload(true)} />
          <MeasuresCard view={d} />
          <VersionsCard view={d} onChanged={() => v.reload(true)} />
        </>
      )}
      {d && current && <RecordDialog rec={current} view={d} onClose={() => setOpen(null)} onSaved={() => v.reload(true)} />}
    </div>
  );
}

/** The organisation: its legal name, who to contact about privacy, its home country and the laws the administrator says may apply. */
function ProfileCard({ view, onSaved }: { view: View; onSaved: () => void }) {
  const { t, tx } = useI18n();
  const [form, setForm] = useState<Profile>(view.profile);
  const [busy, setBusy] = useState(false);
  useEffect(() => setForm(view.profile), [JSON.stringify(view.profile)]);
  const set = (p: Partial<Profile>) => setForm({ ...form, ...p });
  const dirty = JSON.stringify(form) !== JSON.stringify(view.profile);
  const p = view.drafts.profile;
  const save = async () => {
    setBusy(true);
    try {
      await api('admin/processing/profile', { method: 'PUT', body: form });
      onSaved();
      toast(t('Saved, with your name, in the activity record.', 'حُفظ، مع اسمك، في سجل النشاط.'), { tone: 'ok' });
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };
  const shown = (b: Bi2 | null) => (b ? <span {...textLang(tx(b))}>{tx(b)}</span> : <Badge tone="attention">{tx(TO_COMPLETE)}</Badge>);
  return (
    <section className="card">
      <CardHead icon="building-2" title={t('The organisation', 'الجهة')} sub={t('These details open every export.', 'تأتي هذه البيانات في أول كل ملف يُصدَّر.')} />
      <div className="card-body">
        {view.canEdit ? (
          <div className="admin-form">
            <label className="field">
              <span className="label">{t('Legal name, in English', 'الاسم النظامي بالإنجليزية')}</span>
              <input className="input" dir="ltr" lang="en" value={form.legalName} maxLength={300} onChange={(e) => set({ legalName: e.target.value })} />
            </label>
            <label className="field">
              <span className="label">{t('Legal name, in Arabic', 'الاسم النظامي بالعربية')}</span>
              <input className="input" dir="rtl" lang="ar" value={form.legalName_ar} maxLength={300} onChange={(e) => set({ legalName_ar: e.target.value })} />
            </label>
            <label className="field">
              <span className="label">{t('Privacy contact, in English', 'جهة التواصل بشأن الخصوصية بالإنجليزية')}</span>
              <input className="input" dir="ltr" lang="en" value={form.contact} maxLength={300} onChange={(e) => set({ contact: e.target.value })} />
              <span className="hint">{t('A role and a shared address, such as the privacy office and its mailbox, not a person’s name: it goes into every export.', 'منصب وعنوان مشترك، مثل مكتب الخصوصية وبريده، وليس اسم شخص: فهو يأتي في كل ملف يُصدَّر.')}</span>
            </label>
            <label className="field">
              <span className="label">{t('Privacy contact, in Arabic', 'جهة التواصل بشأن الخصوصية بالعربية')}</span>
              <input className="input" dir="rtl" lang="ar" value={form.contact_ar} maxLength={300} onChange={(e) => set({ contact_ar: e.target.value })} />
            </label>
            <label className="field">
              <span className="label">{t('Home country', 'دولة المقر')}</span>
              <select className="select" value={form.country} onChange={(e) => set({ country: e.target.value as Country | '' })}>
                <option value="">{t('Not chosen yet', 'لم تُختر بعد')}</option>
                <option value="AE">{t('The UAE', 'الإمارات')}</option>
                <option value="SA">{t('Saudi Arabia', 'السعودية')}</option>
                <option value="other">{t('Another country', 'دولة أخرى')}</option>
              </select>
              <span className="hint">{t('A model in the cloud outside this country is listed as a transfer.', 'يُدرج النموذج العامل في سحابة خارج هذه الدولة على أنه نقل.')}</span>
            </label>
            {form.country === 'other' ? (
              <div className="field">
                <span className="label">{t('Which country', 'أي دولة')}</span>
                <div className="col gap-8">
                  <input className="input" dir="ltr" lang="en" aria-label={t('Country, in English', 'الدولة بالإنجليزية')} value={form.countryOther} maxLength={300} onChange={(e) => set({ countryOther: e.target.value })} />
                  <input className="input" dir="rtl" lang="ar" aria-label={t('Country, in Arabic', 'الدولة بالعربية')} value={form.countryOther_ar} maxLength={300} onChange={(e) => set({ countryOther_ar: e.target.value })} />
                </div>
              </div>
            ) : (
              <span />
            )}
            <div className="field span2">
              <span className="label">{t('Laws that may apply (counsel confirms)', 'الأنظمة التي قد تنطبق (يؤكدها المستشار القانوني)')}</span>
              <div className="col">
                {(Object.keys(REGIME) as Regime[]).map((r) => (
                  <div key={r} className="admin-switch-row">
                    <Switch on={form.regimes.includes(r)} onChange={(on) => set({ regimes: on ? [...form.regimes, r] : form.regimes.filter((x) => x !== r) })} label={tx(REGIME[r])} />
                    <span className="grow" {...textLang(tx(REGIME[r]))}>
                      {tx(REGIME[r])}
                    </span>
                  </div>
                ))}
              </div>
            </div>
            <div className="span2 row gap-8">
              <span className="grow" />
              <button className="btn ghost" onClick={() => setForm(view.profile)} disabled={busy || !dirty}>
                {t('Discard', 'تجاهل')}
              </button>
              <button className="btn primary" onClick={save} disabled={busy || !dirty}>
                {busy && <Spinner />}
                {t('Save', 'حفظ')}
              </button>
            </div>
          </div>
        ) : (
          <dl className="kv m-0">
            <dt>{tx(PROFILE_FIELD.legalName)}</dt>
            <dd>{shown(p.legalName)}</dd>
            <dt>{tx(PROFILE_FIELD.contact)}</dt>
            <dd>{shown(p.contact)}</dd>
            <dt>{tx(PROFILE_FIELD.country)}</dt>
            <dd>{shown(p.country)}</dd>
            <dt>{tx(PROFILE_FIELD.regimes)}</dt>
            <dd>{p.regimes.length ? p.regimes.map((r) => tx(r)).join(t('; ', '؛ ')) : <Badge tone="attention">{tx(TO_COMPLETE)}</Badge>}</dd>
          </dl>
        )}
      </div>
    </section>
  );
}

/** Each recipient that may be outside the home country, with the ground recorded for sending data to it. */
function TransfersCard({ view, onSaved }: { view: View; onSaved: () => void }) {
  const { t } = useI18n();
  const seen = new Map<string, Recipient>();
  for (const r of view.drafts.records) for (const x of r.recipients) if (x.abroad !== 'no' && !seen.has(x.key)) seen.set(x.key, x);
  const list = [...seen.values()];
  const home = view.drafts.home;
  return (
    <section className="card">
      <CardHead
        icon="globe"
        title={t(`Transfers outside ${home.en}`, `النقل إلى خارج ${home.ar}`)}
        sub={t('Models in the cloud outside the home country, and outside agents, connectors and systems whose place is not recorded. Each needs a ground; counsel confirms it.', 'النماذج العاملة في سحابة خارج دولة المقر، والوكلاء الخارجيون والموصلات والأنظمة التي لم يُسجَّل مكان عملها. يحتاج كل منها إلى سند يؤكده المستشار القانوني.')}
      />
      {list.length === 0 ? (
        <p className="card-body small muted">{t('No use has sent work outside the home country so far.', 'لم يُرسل أي استخدام عملًا إلى خارج دولة المقر حتى الآن.')}</p>
      ) : (
        <div className="card-body col gap-16">
          {list.map((x) => (
            <GroundRow key={x.key} r={x} edit={view.canEdit} onSaved={onSaved} />
          ))}
        </div>
      )}
    </section>
  );
}

function GroundRow({ r, edit, onSaved }: { r: Recipient; edit: boolean; onSaved: () => void }) {
  const { t, tx } = useI18n();
  const [en, setEn] = useState(r.ground?.en || '');
  const [ar, setAr] = useState(r.ground?.ar || '');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    setEn(r.ground?.en || '');
    setAr(r.ground?.ar || '');
  }, [r.ground?.en, r.ground?.ar]);
  const dirty = en !== (r.ground?.en || '') || ar !== (r.ground?.ar || '');
  const save = async () => {
    setBusy(true);
    try {
      await api(`admin/processing/grounds/${encodeURIComponent(r.key)}`, { method: 'PUT', body: { ground: en, ground_ar: ar } });
      onSaved();
      toast(t('Saved, with your name, in the activity record.', 'حُفظ، مع اسمك، في سجل النشاط.'), { tone: 'ok' });
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="col gap-8">
      <span className="row wrap gap-8">
        <b>
          <bdi {...textLang(tx(r.name))}>{tx(r.name)}</bdi>
        </b>
        <span className="small muted">
          {tx(r.what)} · {tx(r.where)}
        </span>
      </span>
      {edit ? (
        <div className="admin-form">
          <label className="field">
            <span className="label">{t('Ground, in English', 'السند بالإنجليزية')}</span>
            <input className="input" dir="ltr" lang="en" value={en} maxLength={1000} placeholder={t('For example: standard contract clauses for transfers', 'مثال: بنود تعاقدية نموذجية للنقل')} onChange={(e) => setEn(e.target.value)} />
          </label>
          <label className="field">
            <span className="label">{t('Ground, in Arabic', 'السند بالعربية')}</span>
            <input className="input" dir="rtl" lang="ar" value={ar} maxLength={1000} onChange={(e) => setAr(e.target.value)} />
          </label>
          <div className="span2 row gap-8">
            <span className="grow" />
            <button className="btn" onClick={save} disabled={busy || !dirty}>
              {busy && <Spinner />}
              {t('Save the ground', 'حفظ السند')}
            </button>
          </div>
        </div>
      ) : (
        <span className="small">{r.ground ? <span {...textLang(tx(r.ground))}>{tx(r.ground)}</span> : <Badge tone="attention">{t('No ground recorded', 'لم يُسجَّل سند')}</Badge>}</span>
      )}
    </div>
  );
}

/** What the live settings say about keeping data safe, as it goes into each record. */
function MeasuresCard({ view }: { view: View }) {
  const { t, tx } = useI18n();
  return (
    <section className="card">
      <CardHead icon="shield-check" title={t('Security measures', 'التدابير الأمنية')} sub={t('Read from the settings each time this page opens.', 'تُقرأ من الإعدادات في كل مرة تُفتح فيها هذه الصفحة.')} />
      <ul className="card-body small col gap-8 m-0">
        {view.drafts.measures.map((m, i) => (
          <li key={i} {...textLang(tx(m))}>
            {tx(m)}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Saved versions: each is dated and numbered, signed off once by a named administrator, and exported by anyone here. */
function VersionsCard({ view, onChanged }: { view: View; onChanged: () => void }) {
  const { t, num, lang } = useI18n();
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const make = async () => {
    const ok = await confirmDialog({
      title: t('Save the records as a new version?', 'حفظ السجلات في إصدار جديد؟'),
      body: t('The records and assessments are kept exactly as they are now, with today’s date and your name. A saved version is never changed.', 'تُحفظ السجلات والتقييمات كما هي الآن، مع تاريخ اليوم واسمك. لا يتغير الإصدار المحفوظ أبدًا.'),
      confirm: t('Save version', 'حفظ الإصدار'),
    });
    if (!ok) return;
    setBusy(true);
    try {
      await api('admin/processing/versions', { method: 'POST', body: { note } });
      setNote('');
      onChanged();
      toast(t('Saved as a new version.', 'حُفظ في إصدار جديد.'), { tone: 'ok' });
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };
  const sign = async (v: Version) => {
    const ok = await confirmDialog({
      title: t(`Sign off version ${v.version}?`, `اعتماد الإصدار ${num(v.version)}؟`),
      body: t(
        `Your name goes into the activity record as the person who signed it off.${v.toComplete ? ` It still has ${v.toComplete} fields to complete.` : ''}`,
        `يُسجَّل اسمك في سجل النشاط بصفتك من اعتمده.${v.toComplete ? ` وما زال فيه ${num(v.toComplete)} من الحقول التي تُستكمل.` : ''}`,
      ),
      confirm: t('Sign off', 'اعتماد'),
    });
    if (!ok) return;
    try {
      await api(`admin/processing/versions/${v.version}/signoff`, { method: 'POST', body: {} });
      onChanged();
      toast(t('Signed off, with your name, in the activity record.', 'اعتُمد، مع اسمك، في سجل النشاط.'), { tone: 'ok' });
    } catch (e) {
      toastError(e);
    }
  };
  return (
    <section className="card">
      <CardHead icon="history" title={t('Versions', 'الإصدارات')} sub={t('Export a saved version as a Word document, a spreadsheet or a data file, in English or Arabic. Each export is kept in the activity record.', 'صدّروا إصدارًا محفوظًا مستند Word أو جدولًا أو ملف بيانات، بالعربية أو الإنجليزية. يُحفظ كل تصدير في سجل النشاط.')} />
      <div className="card-body col gap-16">
        {view.canEdit && (
          <div className="row wrap gap-8">
            <input className="input grow" {...textLang(note, lang === 'ar' ? 'rtl' : 'ltr')} value={note} maxLength={500} placeholder={t('A note for this version (optional)', 'ملاحظة لهذا الإصدار (اختيارية)')} aria-label={t('A note for this version', 'ملاحظة لهذا الإصدار')} onChange={(e) => setNote(e.target.value)} />
            <button className="btn primary" onClick={make} disabled={busy}>
              {busy ? <Spinner /> : <Icon name="save" />}
              {t('Save as a new version', 'حفظ في إصدار جديد')}
            </button>
          </div>
        )}
        {view.versions.length === 0 ? (
          <p className="small muted m-0">{view.canEdit ? t('No version saved yet. Save one to export it.', 'لم يُحفظ أي إصدار بعد. احفظوا إصدارًا لتصديره.') : t('No version saved yet. An administrator saves one, then you can export it.', 'لم يُحفظ أي إصدار بعد. يحفظه المسؤول، ثم يمكنك تصديره.')}</p>
        ) : (
          view.versions.map((v) => (
            <div key={v.version} className="row wrap gap-8">
              <span className="col gap-4 grow min-w0">
                <b>{t(`Version ${v.version}`, `الإصدار ${num(v.version)}`)}</b>
                <span className="small muted">
                  <RelTime at={v.madeAt} />
                  {v.madeBy ? (
                    <>
                      {' · '}
                      <bdi>{personName(lang, v.madeBy)}</bdi>
                    </>
                  ) : null}
                  {' · '}
                  {t(`${v.records} records, ${v.assessments} assessments indicated, ${v.toComplete} fields to complete`, `السجلات: ${num(v.records)}، التقييمات المطلوبة: ${num(v.assessments)}، الحقول التي تُستكمل: ${num(v.toComplete)}`)}
                </span>
                {v.note && (
                  <span className="small" {...textLang(v.note)}>
                    {v.note}
                  </span>
                )}
                {v.signedAt ? (
                  <span className="small">
                    <Badge tone="ok" icon="check">
                      {t('Signed off', 'معتمد')}
                    </Badge>{' '}
                    <RelTime at={v.signedAt} />
                    {v.signedBy ? (
                      <>
                        {' · '}
                        <bdi>{personName(lang, v.signedBy)}</bdi>
                      </>
                    ) : null}
                  </span>
                ) : (
                  <span className="small muted">{t('Not signed off yet', 'لم يُعتمد بعد')}</span>
                )}
              </span>
              {view.canEdit && !v.signedAt && (
                <button className="btn" onClick={() => sign(v)}>
                  <Icon name="signature" />
                  {t('Sign off', 'اعتماد')}
                </button>
              )}
              <ExportMenu version={v.version} />
            </div>
          ))
        )}
      </div>
    </section>
  );
}

/** One saved version as a file, in either language. */
function ExportMenu({ version }: { version: number }) {
  const { t } = useI18n();
  const save = (format: 'docx' | 'csv' | 'json', lang: 'en' | 'ar') => {
    const a = document.createElement('a');
    a.href = `/api/admin/processing/versions/${version}/export?format=${format}&lang=${lang}`;
    a.download = '';
    a.click();
    toast(t('The version is being saved to your Downloads.', 'يُحفظ الإصدار في التنزيلات.'));
  };
  return (
    <Dropdown
      trigger={(open, toggle) => (
        <button type="button" className="btn" onClick={toggle} aria-expanded={open} aria-haspopup="menu">
          <Icon name="download" />
          {t('Export', 'تصدير')}
        </button>
      )}
      items={[
        { label: t('Word document, English', 'مستند Word بالإنجليزية'), icon: <Icon name="file-text" />, onClick: () => save('docx', 'en') },
        { label: t('Word document, Arabic', 'مستند Word بالعربية'), icon: <Icon name="file-text" />, onClick: () => save('docx', 'ar') },
        { label: t('Spreadsheet (CSV), English', 'جدول (CSV) بالإنجليزية'), icon: <Icon name="download" />, onClick: () => save('csv', 'en') },
        { label: t('Spreadsheet (CSV), Arabic', 'جدول (CSV) بالعربية'), icon: <Icon name="download" />, onClick: () => save('csv', 'ar') },
        { label: t('Data file (JSON), English', 'ملف بيانات (JSON) بالإنجليزية'), icon: <Icon name="file-json" />, onClick: () => save('json', 'en') },
        { label: t('Data file (JSON), Arabic', 'ملف بيانات (JSON) بالعربية'), icon: <Icon name="file-json" />, onClick: () => save('json', 'ar') },
      ]}
    />
  );
}

const EDITS: { id: TextField; label: Bi2; rows: number }[] = [
  { id: 'basis', label: FIELD.basis, rows: 2 },
  { id: 'subjects', label: FIELD.subjects, rows: 2 },
  { id: 'categories', label: { en: 'Kinds of personal data, beyond what Sullam suggests', ar: 'فئات البيانات الشخصية، إضافة إلى ما يقترحه سُلّم' }, rows: 2 },
  { id: 'retention', label: FIELD.retention, rows: 2 },
];
const JUDGEMENTS: TextField[] = ['necessity', 'proportionality', 'risks', 'mitigation'];

/** One use's record and assessment draft: what Sullam filled, what an administrator writes, and every change. */
function RecordDialog({ rec, view, onClose, onSaved }: { rec: Rec; view: View; onClose: () => void; onSaved: () => void }) {
  const { t, tx, lang } = useI18n();
  const h = useApi<{ record: Rec; fields: Fields; history: Change[] }>(`admin/processing/records/${encodeURIComponent(rec.key)}`, [rec.key]);
  const [form, setForm] = useState<Fields | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (h.data) setForm(h.data.fields);
  }, [h.data]);
  const base = h.data?.fields;
  const dirty = !!form && !!base && JSON.stringify(form) !== JSON.stringify(base);
  const set = (p: Partial<Fields>) => form && setForm({ ...form, ...p });
  const edit = view.canEdit;
  const save = async () => {
    if (!form || !base) return;
    setBusy(true);
    try {
      const body: Record<string, string> = {};
      for (const k of Object.keys(form) as (keyof Fields)[]) if (form[k] !== base[k]) body[k] = form[k];
      await api(`admin/processing/records/${encodeURIComponent(rec.key)}`, { method: 'PUT', body });
      h.reload(true);
      onSaved();
      toast(t('Saved, with your name, in the activity record.', 'حُفظ، مع اسمك، في سجل النشاط.'), { tone: 'ok' });
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };
  const lines = (xs: Bi2[]) =>
    xs.length > 1 ? (
      <ul className="m-0 col gap-4">
        {xs.map((x, i) => (
          <li key={i} {...textLang(tx(x))}>
            {tx(x)}
          </li>
        ))}
      </ul>
    ) : xs.length ? (
      <span {...textLang(tx(xs[0]))}>{tx(xs[0])}</span>
    ) : null;
  const pair = (id: TextField, label: Bi2, rows: number) =>
    form && (
      <Fragment key={id}>
        <label className="field">
          <span className="label">{t(`${label.en}, in English`, `${label.ar} بالإنجليزية`)}</span>
          <textarea className="textarea" dir="ltr" lang="en" rows={rows} maxLength={2000} value={form[id]} onChange={(e) => set({ [id]: e.target.value } as Partial<Fields>)} />
        </label>
        <label className="field">
          <span className="label">{t(`${label.en}, in Arabic`, `${label.ar} بالعربية`)}</span>
          <textarea className="textarea" dir="rtl" lang="ar" rows={rows} maxLength={2000} value={form[`${id}_ar`]} onChange={(e) => set({ [`${id}_ar`]: e.target.value } as Partial<Fields>)} />
        </label>
      </Fragment>
    );
  return (
    <Modal
      open
      wide
      onClose={onClose}
      title={<span {...textLang(tx(rec.name))}>{tx(rec.name)}</span>}
      footer={
        edit ? (
          <>
            <span className="grow" />
            <button className="btn ghost" onClick={() => base && setForm(base)} disabled={busy || !dirty}>
              {t('Discard', 'تجاهل')}
            </button>
            <button className="btn primary" onClick={save} disabled={busy || !dirty}>
              {busy && <Spinner />}
              {t('Save', 'حفظ')}
            </button>
          </>
        ) : undefined
      }
    >
      <div className="col gap-16">
        <p className="small muted m-0">{tx(view.note)}</p>
        <h3 className="small m-0">{t('Record of processing', 'سجل المعالجة')}</h3>
        <dl className="kv m-0">
          {rec.fields.map((f) => (
            <FieldRow key={f.id} f={f} label={f.id === 'measures' ? FIELD.measures : FIELD[f.id]} lines={f.id === 'measures' ? view.drafts.measures : f.lines} render={lines} />
          ))}
        </dl>
        {edit && form && (
          <div className="admin-form">
            <p className="small muted m-0 span2">{t('The purpose is written in AI uses. Sullam suggests the kinds of data from what each use has handled; add to them here.', 'يُكتب الغرض في «استخدامات الذكاء الاصطناعي». يقترح سُلّم فئات البيانات مما تعامل معه كل استخدام؛ أضيفوا إليها هنا.')}</p>
            {EDITS.map((e) => pair(e.id, e.label, e.rows))}
            <label className="field">
              <span className="label">{t('Special categories of personal data, such as health', 'فئات خاصة من البيانات الشخصية، مثل الصحة')}</span>
              <select className="select" value={form.special} onChange={(e) => set({ special: e.target.value as Fields['special'] })}>
                <option value="">{t('Not known yet', 'غير معروف بعد')}</option>
                <option value="yes">{t('Yes, included', 'نعم، مشمولة')}</option>
                <option value="no">{t('No', 'لا')}</option>
              </select>
            </label>
            <label className="field">
              <span className="label">{t('Processing ended on', 'انتهت المعالجة في')}</span>
              <input className="input" type="date" value={form.endedOn} max={view.today} onChange={(e) => set({ endedOn: e.target.value })} />
              <span className="hint">{t('The record is kept for five years after this date.', 'يُحتفظ بالسجل خمس سنوات بعد هذا التاريخ.')}</span>
            </label>
          </div>
        )}

        <h3 className="small m-0">{t('Impact assessment draft', 'مسودة تقييم الأثر')}</h3>
        <p className="small m-0">{rec.assessment.needed ? <Badge tone="attention">{t('Indicated by the facts Sullam holds', 'مطلوب بحسب الوقائع المتوفرة لدى سُلّم')}</Badge> : <span className="muted">{t('Not indicated by the facts Sullam holds. The DPO decides.', 'غير مطلوب بحسب الوقائع المتوفرة لدى سُلّم. والقرار لمسؤول حماية البيانات.')}</span>}</p>
        <dl className="kv m-0">
          {rec.assessment.headings
            .filter((x) => !x.judgement)
            .map((x) => (
              <FieldRow key={x.id} label={HEADING[x.id]} lines={x.lines} render={lines} />
            ))}
        </dl>
        {edit && form ? (
          <div className="admin-form">
            <p className="small muted m-0 span2">{t('These are for the DPO to write. Sullam leaves them empty.', 'يكتب هذه مسؤول حماية البيانات. ويتركها سُلّم فارغة.')}</p>
            {JUDGEMENTS.map((j) => pair(j, HEADING[j as HeadingId], 3))}
          </div>
        ) : (
          <dl className="kv m-0">
            {rec.assessment.headings
              .filter((x) => x.judgement)
              .map((x) => (
                <FieldRow key={x.id} label={HEADING[x.id]} lines={x.lines} render={lines} empty={t('For the DPO to write', 'يكتبه مسؤول حماية البيانات')} />
              ))}
          </dl>
        )}

        <div className="col gap-4">
          <h3 className="small">{t('Changes', 'التغييرات')}</h3>
          {!h.data ? (
            <Loading lines={2} />
          ) : h.data.history.length === 0 ? (
            <p className="small muted m-0">{t('Nothing has been written for this record yet.', 'لم يُكتب شيء لهذا السجل بعد.')}</p>
          ) : (
            <div className="col gap-12">
              {h.data.history.map((c) => (
                <div key={c.seq} className="small">
                  <span className="row wrap gap-4">
                    <b>
                      <bdi>{personName(lang, c.by)}</bdi>
                    </b>
                    <span className="muted">
                      <RelTime at={c.at} />
                    </span>
                  </span>
                  <span className="block" dir="ltr" lang="en">
                    {c.summary}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </Modal>
  );
}

function FieldRow({ f, label, lines, render, empty }: { f?: Field; label: Bi2; lines: Bi2[]; render: (xs: Bi2[]) => ReactNode; empty?: string }) {
  const { tx } = useI18n();
  return (
    <>
      <dt>{tx(label)}</dt>
      <dd>{f?.todo ? <Badge tone="attention">{tx(TO_COMPLETE)}</Badge> : lines.length ? render(lines) : <span className="muted">{empty || '—'}</span>}</dd>
    </>
  );
}
