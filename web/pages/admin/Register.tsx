// Settings → AI uses (issue 279): the register of every place Sullam does work, one row for each desk task,
// workflow, outside agent and kind of standing goal. What Sullam knows about each use is worked out every time
// (who owns it where it lives, how closely a person checks it, the highest data class its work has seen, the
// models and tools it has used); an administrator adds the purpose, an accountable owner, a risk tier, review dates
// and a status. Each change is kept in the activity record with who made it and why. Auditors read it all and
// export it, but change nothing. Nothing here stops a use from working.
import { useEffect, useState } from 'react';
import { api, useApi } from '../../lib/api.ts';
import { textLang, useI18n } from '../../lib/i18n.tsx';
import { Badge, Cls, Dropdown, ErrorNote, Icon, Loading, Modal, RelTime, Seg, Spinner, toast, toastError } from '../../ui/index.tsx';
import { CardHead, Head, personName, useLive, type Bi2 } from './shared.tsx';

type Oversight = 'person' | 'approve' | 'after';
type Tier = 'low' | 'medium' | 'high';
type RegStatus = 'review' | 'approved' | 'retired';
type Flag = 'no_purpose' | 'no_owner' | 'review_overdue' | 'tier_below';
type Kind = 'task' | 'routine' | 'agent' | 'goals';
interface Person {
  id: string;
  name: string;
  name_ar?: string;
}
interface Use {
  key: string;
  kind: Kind;
  name: Bi2;
  where: Bi2 | null;
  state: Bi2 | null;
  gone: boolean;
  owner: Person | null;
  derivedOwner: Person | null;
  oversight: Oversight;
  mayUse: Bi2[];
  tools: string[];
  models: string[];
  highestClass: string | null;
  jobs: number;
  lastUsed: string | null;
  suggested: { tier: Tier; reasons: Bi2[] };
  purpose: string;
  purpose_ar: string;
  tier: Tier | null;
  status: RegStatus;
  reviewedOn: string | null;
  reviewDue: string | null;
  updatedBy: Person | null;
  updatedAt: string | null;
  flags: Flag[];
}
interface View {
  uses: Use[];
  canEdit: boolean;
  today: string;
  people: Person[];
}
interface Change {
  seq: number;
  at: string;
  by: Person;
  summary: string;
  reason: string;
}

const KIND: Record<Kind, Bi2> = { task: { en: 'Desk task', ar: 'مهمة مكتب' }, routine: { en: 'Workflow', ar: 'مسار عمل' }, agent: { en: 'Outside agent', ar: 'وكيل خارجي' }, goals: { en: 'Standing goals', ar: 'أهداف دائمة' } };
const OVERSIGHT: Record<Oversight, Bi2> = {
  person: { en: 'A person does the work', ar: 'يؤدي شخص العمل' },
  approve: { en: 'A person approves each step', ar: 'يوافق شخص على كل خطوة' },
  after: { en: 'Sullam acts, a person reviews afterwards', ar: 'يتصرف سُلّم ويراجع شخص بعد ذلك' },
};
const TIER: Record<Tier, Bi2> = { low: { en: 'Low', ar: 'منخفض' }, medium: { en: 'Medium', ar: 'متوسط' }, high: { en: 'High', ar: 'مرتفع' } };
const STATUS: Record<RegStatus, Bi2> = { review: { en: 'In review', ar: 'قيد المراجعة' }, approved: { en: 'Approved', ar: 'معتمد' }, retired: { en: 'Retired', ar: 'خارج الخدمة' } };
const FLAG: Record<Flag, Bi2> = {
  no_purpose: { en: 'No purpose recorded', ar: 'لم يُسجَّل غرض' },
  no_owner: { en: 'No owner', ar: 'بلا مالك' },
  review_overdue: { en: 'Review overdue', ar: 'المراجعة متأخرة' },
  tier_below: { en: 'Risk tier below the suggestion', ar: 'مستوى الخطورة أدنى من المقترح' },
};

export function Register() {
  const { t, tx, num, lang } = useI18n();
  const v = useApi<View>('admin/register');
  useLive(['register.changed'], () => v.reload(true));
  const [show, setShow] = useState<'all' | 'attention'>('all');
  const [open, setOpen] = useState<string | null>(null);
  const d = v.data;
  const uses = d?.uses || [];
  const attention = uses.filter((u) => u.flags.length);
  const list = show === 'attention' ? attention : uses;
  const current = open ? uses.find((u) => u.key === open) : undefined;
  return (
    <div className="admin-stack">
      <Head id="register" actions={<ExportMenu />} />
      <ErrorNote error={v.error} onRetry={() => v.reload()} />
      {!d ? (
        !v.error && (
          <div className="card pad">
            <Loading lines={5} />
          </div>
        )
      ) : (
        <section className="card">
          <CardHead
            icon="clipboard-list"
            title={t('Register of AI uses', 'سجل استخدامات الذكاء الاصطناعي')}
            sub={
              d.canEdit
                ? t(`${uses.length} uses; ${attention.length} need attention. Nothing here stops a use from working.`, `الاستخدامات: ${num(uses.length)}، منها ${num(attention.length)} يحتاج إلى انتباه. لا شيء هنا يوقف أي استخدام عن العمل.`)
                : t(`${uses.length} uses; ${attention.length} need attention. You can read and export the register; an administrator changes it.`, `الاستخدامات: ${num(uses.length)}، منها ${num(attention.length)} يحتاج إلى انتباه. يمكنك قراءة السجل وتصديره، ويغيّره المسؤول.`)
            }
            extra={
              <Seg
                value={show}
                onChange={setShow}
                options={[
                  { id: 'all', label: t('All', 'الكل') },
                  { id: 'attention', label: t(`Needs attention (${attention.length})`, `يحتاج إلى انتباه (${num(attention.length)})`) },
                ]}
              />
            }
          />
          {list.length === 0 ? (
            <p className="card-body small muted">{show === 'attention' ? t('Every use has a purpose, an owner and a review on time.', 'لكل استخدام غرض ومالك ومراجعة في موعدها.') : t('Sullam has no desk tasks, workflows, outside agents or standing goals yet.', 'لا توجد لدى سُلّم بعد مهام مكاتب أو مسارات عمل أو وكلاء خارجيون أو أهداف دائمة.')}</p>
          ) : (
            <div className="scroll-x">
              <table className="table admin-table">
                <thead>
                  <tr>
                    <th>{t('Use', 'الاستخدام')}</th>
                    <th>{t('Owner', 'المالك')}</th>
                    <th className="admin-hide-sm">{t('How a person checks it', 'كيف يتحقق منه شخص')}</th>
                    <th className="admin-hide-sm">{t('Highest data seen', 'أعلى بيانات تعامل معها')}</th>
                    <th>{t('Risk tier', 'مستوى الخطورة')}</th>
                    <th className="admin-hide-xs">{t('Status', 'الحالة')}</th>
                  </tr>
                </thead>
                <tbody>
                  {list.map((u) => (
                    <tr key={u.key} className={u.status === 'retired' || u.gone ? 'off' : undefined}>
                      <td>
                        <button type="button" className="admin-person-open" onClick={() => setOpen(u.key)}>
                          <span className="col gap-4 min-w0">
                            <b {...textLang(tx(u.name))}>{tx(u.name)}</b>
                            <span className="small muted">
                              {tx(KIND[u.kind])}
                              {u.where && u.kind !== 'goals' ? ` · ${tx(u.where)}` : ''}
                              {u.state ? ` · ${tx(u.state)}` : ''}
                            </span>
                          </span>
                        </button>
                        {u.flags.length > 0 && (
                          <div className="admin-rolechips mt-8">
                            {u.flags.map((f) => (
                              <Badge key={f} tone="attention">
                                {tx(FLAG[f])}
                              </Badge>
                            ))}
                          </div>
                        )}
                      </td>
                      <td className="small">{u.owner ? <bdi>{personName(lang, u.owner)}</bdi> : <span className="muted">{t('No owner', 'بلا مالك')}</span>}</td>
                      <td className="small admin-hide-sm">{tx(OVERSIGHT[u.oversight])}</td>
                      <td className="small admin-hide-sm">{u.highestClass ? <Cls c={u.highestClass} always /> : <span className="muted">{t('None yet', 'لا شيء بعد')}</span>}</td>
                      <td className="small">
                        <span className="col gap-4">
                          <span>{u.tier ? tx(TIER[u.tier]) : <span className="muted">{t('Not rated', 'غير مصنّف')}</span>}</span>
                          {u.tier !== u.suggested.tier && <span className="tiny muted">{t(`Suggested: ${TIER[u.suggested.tier].en}`, `المقترح: ${TIER[u.suggested.tier].ar}`)}</span>}
                        </span>
                      </td>
                      <td className="small admin-hide-xs">{tx(STATUS[u.status])}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}
      {d && current && <UseDialog use={current} view={d} onClose={() => setOpen(null)} onSaved={(u) => v.setData({ ...d, uses: d.uses.map((x) => (x.key === u.key ? u : x)) })} />}
    </div>
  );
}

/** The whole register as a file, in either language. Names and facts only: no message text. */
function ExportMenu() {
  const { t } = useI18n();
  const save = (format: 'csv' | 'json', lang: 'en' | 'ar') => {
    const a = document.createElement('a');
    a.href = `/api/admin/register/export?format=${format}&lang=${lang}`;
    a.download = '';
    a.click();
    toast(t('The register is being saved to your Downloads.', 'يُحفظ السجل في التنزيلات.'));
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
        { label: t('Spreadsheet (CSV), English', 'جدول (CSV) بالإنجليزية'), icon: <Icon name="download" />, onClick: () => save('csv', 'en') },
        { label: t('Spreadsheet (CSV), Arabic', 'جدول (CSV) بالعربية'), icon: <Icon name="download" />, onClick: () => save('csv', 'ar') },
        { label: t('Data file (JSON), English', 'ملف بيانات (JSON) بالإنجليزية'), icon: <Icon name="file-json" />, onClick: () => save('json', 'en') },
        { label: t('Data file (JSON), Arabic', 'ملف بيانات (JSON) بالعربية'), icon: <Icon name="file-json" />, onClick: () => save('json', 'ar') },
      ]}
    />
  );
}

interface Form {
  purpose: string;
  purpose_ar: string;
  owner: string;
  tier: Tier | '';
  status: RegStatus;
  reviewedOn: string;
  reviewDue: string;
  reason: string;
}
const formOf = (u: Use): Form => ({ purpose: u.purpose, purpose_ar: u.purpose_ar, owner: u.owner && u.owner.id !== u.derivedOwner?.id ? u.owner.id : '', tier: u.tier || '', status: u.status, reviewedOn: u.reviewedOn || '', reviewDue: u.reviewDue || '', reason: '' });

/** One use: what Sullam knows about it, what the register says, and every change to it. */
function UseDialog({ use, view, onClose, onSaved }: { use: Use; view: View; onClose: () => void; onSaved: (u: Use) => void }) {
  const { t, tx, num, lang, date } = useI18n();
  const h = useApi<{ use: Use; history: Change[] }>(`admin/register/${encodeURIComponent(use.key)}`, [use.key, use.updatedAt]);
  const [form, setForm] = useState<Form>(() => formOf(use));
  const [busy, setBusy] = useState(false);
  useEffect(() => setForm(formOf(use)), [use.key, use.updatedAt]);
  const set = (p: Partial<Form>) => setForm({ ...form, ...p });
  const base = formOf(use);
  const dirty = (Object.keys(base) as (keyof Form)[]).some((k) => k !== 'reason' && form[k] !== base[k]);
  const needsWhy = form.tier !== base.tier || form.status !== base.status || form.owner !== base.owner;
  const edit = view.canEdit;
  const list = (xs: string[]) => (xs.length ? xs.join(lang === 'ar' ? '، ' : ', ') : t('None yet', 'لا شيء بعد'));

  const save = async () => {
    setBusy(true);
    try {
      // Only what changed, so marking a use approved without a date given stamps today as its last review.
      const body: Record<string, unknown> = { reason: form.reason };
      for (const k of Object.keys(base) as (keyof Form)[]) if (k !== 'reason' && form[k] !== base[k]) body[k] = form[k] === '' && (k === 'owner' || k === 'tier') ? null : form[k];
      const r = await api<{ use: Use }>(`admin/register/${encodeURIComponent(use.key)}`, { method: 'PUT', body });
      onSaved(r.use);
      h.reload(true);
      toast(t('Saved, with your name, in the activity record.', 'حُفظ، مع اسمك، في سجل النشاط.'), { tone: 'ok' });
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open
      wide
      onClose={onClose}
      title={<span {...textLang(tx(use.name))}>{tx(use.name)}</span>}
      footer={
        edit && !use.gone ? (
          <>
            <span className="grow" />
            <button className="btn ghost" onClick={() => setForm(base)} disabled={busy || !dirty}>
              {t('Discard', 'تجاهل')}
            </button>
            <button className="btn primary" onClick={save} disabled={busy || !dirty || (needsWhy && !form.reason.trim())}>
              {busy && <Spinner />}
              {t('Save', 'حفظ')}
            </button>
          </>
        ) : undefined
      }
    >
      <div className="col gap-16">
        <dl className="kv m-0">
          <dt>{t('Kind', 'النوع')}</dt>
          <dd>
            {tx(KIND[use.kind])}
            {use.where ? ` · ${tx(use.where)}` : ''}
            {use.state ? ` · ${tx(use.state)}` : ''}
          </dd>
          <dt>{t('Owner where it lives', 'المالك حيث يعمل')}</dt>
          <dd>{use.derivedOwner ? <bdi>{personName(lang, use.derivedOwner)}</bdi> : <span className="muted">{t('Nobody', 'لا أحد')}</span>}</dd>
          <dt>{t('How a person checks it', 'كيف يتحقق منه شخص')}</dt>
          <dd>{tx(OVERSIGHT[use.oversight])}</dd>
          <dt>{t('Highest data seen', 'أعلى بيانات تعامل معها')}</dt>
          <dd>{use.highestClass ? <Cls c={use.highestClass} always /> : <span className="muted">{t('None yet', 'لا شيء بعد')}</span>}</dd>
          <dt>{t('Models used', 'النماذج المستخدمة')}</dt>
          <dd dir="ltr">{list(use.models)}</dd>
          <dt>{t('May use', 'يجوز له استخدام')}</dt>
          <dd>{list(use.mayUse.map((m) => tx(m)))}</dd>
          <dt>{t('Tools used', 'الأدوات المستخدمة')}</dt>
          <dd dir="ltr">{list(use.tools)}</dd>
          <dt>{t('Work done', 'العمل المنجز')}</dt>
          <dd>
            {t(`${use.jobs} ${use.jobs === 1 ? 'time' : 'times'}`, `${num(use.jobs)} مرة`)}
            {use.lastUsed && (
              <>
                {' · '}
                <RelTime at={use.lastUsed} />
              </>
            )}
          </dd>
          <dt>{t('Suggested risk tier', 'مستوى الخطورة المقترح')}</dt>
          <dd>
            <b>{tx(TIER[use.suggested.tier])}</b>
            {use.suggested.reasons.length ? ` · ${use.suggested.reasons.map((r) => tx(r)).join(lang === 'ar' ? '؛ ' : '; ')}` : ` · ${t('Nothing raises it', 'لا شيء يرفعه')}`}
          </dd>
        </dl>

        {edit && !use.gone ? (
          <div className="admin-form">
            <label className="field span2">
              <span className="label">{t('Purpose, in English', 'الغرض بالإنجليزية')}</span>
              <textarea className="textarea" dir="ltr" lang="en" rows={2} value={form.purpose} onChange={(e) => set({ purpose: e.target.value })} maxLength={1000} />
            </label>
            <label className="field span2">
              <span className="label">{t('Purpose, in Arabic', 'الغرض بالعربية')}</span>
              <textarea className="textarea" dir="rtl" lang="ar" rows={2} value={form.purpose_ar} onChange={(e) => set({ purpose_ar: e.target.value })} maxLength={1000} />
            </label>
            <label className="field">
              <span className="label">{t('Accountable owner', 'المالك المسؤول')}</span>
              <select className="select" value={form.owner} onChange={(e) => set({ owner: e.target.value })}>
                <option value="">{use.derivedOwner ? t(`The owner where it lives (${personName('en', use.derivedOwner)})`, `المالك حيث يعمل (${personName('ar', use.derivedOwner)})`) : t('Nobody yet', 'لا أحد بعد')}</option>
                {view.people.map((p) => (
                  <option key={p.id} value={p.id}>
                    {personName(lang, p)}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span className="label">{t('Risk tier', 'مستوى الخطورة')}</span>
              <select className="select" value={form.tier} onChange={(e) => set({ tier: e.target.value as Tier | '' })}>
                <option value="">{t('Not rated', 'غير مصنّف')}</option>
                {(['low', 'medium', 'high'] as Tier[]).map((x) => (
                  <option key={x} value={x}>
                    {tx(TIER[x])}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span className="label">{t('Status', 'الحالة')}</span>
              <select className="select" value={form.status} onChange={(e) => set({ status: e.target.value as RegStatus })}>
                {(['review', 'approved', 'retired'] as RegStatus[]).map((x) => (
                  <option key={x} value={x}>
                    {tx(STATUS[x])}
                  </option>
                ))}
              </select>
              <span className="hint">{t('Retired marks the use as no longer in use here. It does not switch it off.', 'يعني «خارج الخدمة» أن الاستخدام لم يعد مستخدمًا هنا، ولا يوقفه.')}</span>
            </label>
            <label className="field">
              <span className="label">{t('Last review', 'آخر مراجعة')}</span>
              <input className="input" type="date" value={form.reviewedOn} max="2100-12-31" onChange={(e) => set({ reviewedOn: e.target.value })} />
            </label>
            <label className="field">
              <span className="label">{t('Next review', 'المراجعة التالية')}</span>
              <input className="input" type="date" value={form.reviewDue} min={form.reviewedOn || undefined} max="2100-12-31" onChange={(e) => set({ reviewDue: e.target.value })} />
            </label>
            <label className="field span2">
              <span className="label">{needsWhy ? t('Why (needed for a change of owner, tier or status)', 'السبب (مطلوب عند تغيير المالك أو مستوى الخطورة أو الحالة)') : t('Why (optional)', 'السبب (اختياري)')}</span>
              <input className="input" {...textLang(form.reason, lang === 'ar' ? 'rtl' : 'ltr')} value={form.reason} onChange={(e) => set({ reason: e.target.value })} maxLength={500} />
            </label>
          </div>
        ) : (
          <dl className="kv m-0">
            <dt>{t('Purpose', 'الغرض')}</dt>
            <dd>
              {use.purpose || use.purpose_ar ? (
                <span className="col gap-4">
                  {use.purpose && <span {...textLang(use.purpose)}>{use.purpose}</span>}
                  {use.purpose_ar && <span {...textLang(use.purpose_ar, 'rtl')}>{use.purpose_ar}</span>}
                </span>
              ) : (
                <span className="muted">{t('No purpose recorded', 'لم يُسجَّل غرض')}</span>
              )}
            </dd>
            <dt>{t('Accountable owner', 'المالك المسؤول')}</dt>
            <dd>{use.owner ? <bdi>{personName(lang, use.owner)}</bdi> : <span className="muted">{t('No owner', 'بلا مالك')}</span>}</dd>
            <dt>{t('Risk tier', 'مستوى الخطورة')}</dt>
            <dd>{use.tier ? tx(TIER[use.tier]) : <span className="muted">{t('Not rated', 'غير مصنّف')}</span>}</dd>
            <dt>{t('Status', 'الحالة')}</dt>
            <dd>{tx(STATUS[use.status])}</dd>
            <dt>{t('Last review', 'آخر مراجعة')}</dt>
            <dd>{use.reviewedOn ? date(use.reviewedOn) : '—'}</dd>
            <dt>{t('Next review', 'المراجعة التالية')}</dt>
            <dd>{use.reviewDue ? date(use.reviewDue) : '—'}</dd>
          </dl>
        )}

        <div className="col gap-4">
          <h3 className="small">{t('Changes', 'التغييرات')}</h3>
          {!h.data ? (
            <Loading lines={2} />
          ) : h.data.history.length === 0 ? (
            <p className="small muted m-0">{t('Nothing has been recorded for this use yet.', 'لم يُسجَّل شيء لهذا الاستخدام بعد.')}</p>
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
