// Settings → AI notice (issue 291): the organisation's "How we use AI" notice in English and Arabic, who has read
// the version in force, and the optional labels on what Sullam writes. Publishing a changed text makes a new
// version that everyone is shown at their next sign-in (shell/AiNotice.tsx); each person's acknowledgement is
// kept in the activity record. The labels are off until turned on here, and never change who must agree to
// anything before it goes out.
import { useEffect, useState } from 'react';
import { api, useApi } from '../../lib/api.ts';
import { useI18n } from '../../lib/i18n.tsx';
import { NoticeText } from '../../shell/AiNotice.tsx';
import { ErrorNote, Icon, Loading, RelTime, Seg, Spinner, Switch, confirmDialog, toast, toastError } from '../../ui/index.tsx';
import { CardHead, Head, personName, useLive } from './shared.tsx';

type Bi = { en: string; ar: string };
interface Labels {
  docx: boolean;
  docxLang: 'auto' | 'en' | 'ar';
  letters: boolean;
  text: Bi;
  reviewed: Bi;
}
interface Reader {
  id: string;
  name: string;
  name_ar?: string;
  acceptedAt: string | null;
}
interface NoticeView {
  notice: { version: number; en: string; ar: string; at: string } | null;
  starter: Bi;
  /** The starting text's blanks in [brackets]; a notice that still holds one cannot be published. */
  blanks: string[];
  people: Reader[];
  labels: Labels;
  labelDefaults: Labels;
}

export function Notice() {
  const v = useApi<NoticeView>('admin/notice');
  useLive(['notice.published'], () => v.reload(true));
  const d = v.data;
  return (
    <div className="admin-stack">
      <Head id="notice" />
      <ErrorNote error={v.error} onRetry={() => v.reload()} />
      {!d ? (
        !v.error && (
          <div className="card pad">
            <Loading lines={4} />
          </div>
        )
      ) : (
        <>
          <NoticeEditor view={d} onPublished={(r) => v.setData({ ...d, ...r })} />
          {d.notice && <Readers version={d.notice.version} people={d.people} />}
          <LabelsCard labels={d.labels} onSaved={(labels) => v.setData({ ...d, labels })} />
        </>
      )}
    </div>
  );
}

function NoticeEditor({ view, onPublished }: { view: NoticeView; onPublished: (r: Pick<NoticeView, 'notice' | 'people'>) => void }) {
  const { t, num, date } = useI18n();
  const base = view.notice || view.starter;
  const [form, setForm] = useState<Bi>({ en: base.en, ar: base.ar });
  const [preview, setPreview] = useState<'en' | 'ar' | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => setForm({ en: base.en, ar: base.ar }), [base.en, base.ar]);
  const n = view.notice;
  const next = (n?.version || 0) + 1;
  const changed = !n || form.en.trim() !== n.en || form.ar.trim() !== n.ar;
  const left = (view.blanks || []).filter((b) => form.en.includes(b) || form.ar.includes(b));
  const ready = !!form.en.trim() && !!form.ar.trim() && changed && left.length === 0;

  const publish = async () => {
    const ok = await confirmDialog({
      title: t(`Publish version ${next} of the notice?`, `نشر الإصدار ${num(next)} من الإشعار؟`),
      body: t('Everyone who signs in will be shown it and asked to read it, including people who read an earlier version.', 'سيُعرض على كل من يسجّل الدخول ويُطلب منه قراءته، ومنهم من قرأ إصدارًا سابقًا.'),
      confirm: t('Publish', 'نشر'),
    });
    if (!ok) return;
    setBusy(true);
    try {
      const r = await api<Pick<NoticeView, 'notice' | 'people'>>('admin/notice', { method: 'PUT', body: form });
      onPublished(r);
      toast(t('Published. Everyone will see it at their next sign-in.', 'نُشر. سيراه الجميع عند تسجيل دخولهم التالي.'), { tone: 'ok' });
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="card">
      <CardHead
        icon="megaphone"
        title={t('How we use AI', 'كيف نستخدم الذكاء الاصطناعي')}
        sub={
          n
            ? t(`Version ${n.version}, published ${date(n.at)}.`, `الإصدار ${num(n.version)}، نُشر في ${date(n.at)}.`)
            : t('Nothing is published yet, so nobody is shown a notice.', 'لم يُنشر شيء بعد، لذلك لا يُعرض إشعار على أحد.')
        }
      />
      <div className="card-body col gap-12">
        {!n && (
          <p className="small muted">
            {t(
              'Below is a starting text in plain words, with blanks in [brackets]. Fill them in, and have your legal adviser and a native Arabic reader check both languages before you publish.',
              'فيما يلي نص أولي بكلمات بسيطة، فيه فراغات بين [قوسين]. املؤوها، واطلبوا من مستشاركم القانوني ومن قارئ لغته الأم العربية مراجعة اللغتين قبل النشر.',
            )}
          </p>
        )}
        <label className="field">
          <span className="label">{t('In English', 'بالإنجليزية')}</span>
          <textarea className="textarea admin-notice-input" dir="ltr" lang="en" value={form.en} onChange={(e) => setForm({ ...form, en: e.target.value })} maxLength={8000} />
        </label>
        <label className="field">
          <span className="label">{t('In Arabic', 'بالعربية')}</span>
          <textarea className="textarea admin-notice-input" dir="rtl" lang="ar" value={form.ar} onChange={(e) => setForm({ ...form, ar: e.target.value })} maxLength={8000} />
        </label>
        <span className="hint">{t('Headings with #, lists with -. Both languages are needed.', 'العناوين بعلامة #، والقوائم بعلامة -. اللغتان مطلوبتان.')}</span>
        {left.length > 0 && (
          <p className="small muted" role="status">
            {t(
              `Fill in the blanks in [brackets] before you publish. ${left.length} left.`,
              `املؤوا الفراغات بين [قوسين] قبل النشر. المتبقي: ${num(left.length)}.`,
            )}
          </p>
        )}
        {preview && <NoticeText notice={form} lang={preview} />}
      </div>
      <div className="card-foot">
        <button className="btn ghost" onClick={() => setPreview(preview === 'en' ? null : 'en')} aria-pressed={preview === 'en'}>
          <Icon name="eye" />
          {t('Preview English', 'معاينة الإنجليزية')}
        </button>
        <button className="btn ghost" onClick={() => setPreview(preview === 'ar' ? null : 'ar')} aria-pressed={preview === 'ar'}>
          <Icon name="eye" />
          {t('Preview Arabic', 'معاينة العربية')}
        </button>
        <span className="grow" />
        <button className="btn primary" onClick={publish} disabled={busy || !ready}>
          {busy ? <Spinner /> : <Icon name="send" />}
          {n ? t(`Publish version ${next}`, `نشر الإصدار ${num(next)}`) : t('Publish', 'نشر')}
        </button>
      </div>
    </section>
  );
}

/** Who has read the version in force, people who have not first. Only administrators see this page. */
function Readers({ version, people }: { version: number; people: Reader[] }) {
  const { t, num, lang } = useI18n();
  const read = people.filter((p) => p.acceptedAt).length;
  return (
    <section className="card">
      <CardHead
        icon="users-round"
        title={t(`Who has read version ${version}`, `من قرأ الإصدار ${num(version)}`)}
        sub={t(`${read} of ${people.length} people have read it.`, `قرأه ${num(read)} من ${num(people.length)} شخصًا.`)}
      />
      <div className="scroll-x">
        <table className="table admin-table">
          <thead>
            <tr>
              <th>{t('Person', 'الشخص')}</th>
              <th>{t('Read', 'القراءة')}</th>
            </tr>
          </thead>
          <tbody>
            {people.map((p) => (
              <tr key={p.id}>
                <td>
                  <bdi>{personName(lang, p)}</bdi>
                </td>
                <td className="small">
                  {p.acceptedAt ? (
                    <span className="row gap-4">
                      <Icon name="circle-check" size={13} className="ok-text" />
                      <RelTime at={p.acceptedAt} />
                    </span>
                  ) : (
                    <span className="row gap-4 muted">
                      <Icon name="clock" size={13} />
                      {t('Not yet', 'ليس بعد')}
                    </span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

/** Lines that say a Word file or a desk letter was prepared with AI help. Off until turned on. */
function LabelsCard({ labels, onSaved }: { labels: Labels; onSaved: (l: Labels) => void }) {
  const { t } = useI18n();
  const [form, setForm] = useState<Labels>(labels);
  const [busy, setBusy] = useState(false);
  useEffect(() => setForm(labels), [labels]);
  const dirty = JSON.stringify(form) !== JSON.stringify(labels);
  const set = (p: Partial<Labels>) => setForm({ ...form, ...p });
  const save = async () => {
    setBusy(true);
    try {
      const r = await api<{ labels: Labels }>('admin/notice/labels', { method: 'PUT', body: form });
      onSaved(r.labels);
      toast(t('Labels saved.', 'حُفظت الوسوم.'), { tone: 'ok' });
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="card">
      <CardHead
        icon="tag"
        title={t('Labels on what Sullam writes', 'وسوم على ما يكتبه سُلّم')}
        sub={t('Off unless you turn them on. A label adds a line; it never changes who must agree before something goes out.', 'متوقفة ما لم تشغّلوها. يضيف الوسم سطرًا، ولا يغيّر أبدًا من يجب أن يوافق قبل أن يخرج أي شيء.')}
      />
      <div className="card-body col gap-16">
        <div className="set-row">
          <div className="set-txt">
            <b>{t('Word files', 'ملفات Word')}</b>
            <span>{t('A line in the footer of each page, and the same words in the document properties.', 'سطر في تذييل كل صفحة، والكلمات نفسها في خصائص المستند.')}</span>
          </div>
          <Switch on={form.docx} onChange={(docx) => set({ docx })} label={t('Word files', 'ملفات Word')} />
        </div>
        {form.docx && (
          <div className="field">
            <span className="label">{t('Language of the Word label', 'لغة وسم ملفات Word')}</span>
            <Seg
              value={form.docxLang}
              onChange={(docxLang) => set({ docxLang })}
              options={[
                { id: 'auto', label: t('The document’s own', 'لغة المستند') },
                { id: 'en', label: 'English' },
                { id: 'ar', label: 'العربية' },
              ]}
            />
          </div>
        )}
        <div className="set-row">
          <div className="set-txt">
            <b>{t('Desk letters', 'خطابات المكاتب')}</b>
            <span>{t('A closing line on letters put in the outbox. “Reviewed by” is added only when the activity record shows that a person accepted that letter.', 'سطر ختامي على الخطابات الموضوعة في صندوق الصادر. ولا تُضاف «راجعه» إلا حين يُظهر سجل النشاط أن شخصًا قبِل ذلك الخطاب.')}</span>
          </div>
          <Switch on={form.letters} onChange={(letters) => set({ letters })} label={t('Desk letters', 'خطابات المكاتب')} />
        </div>
        <div className="admin-form">
          <label className="field">
            <span className="label">{t('The line, in English', 'السطر بالإنجليزية')}</span>
            <input className="input" dir="ltr" lang="en" value={form.text.en} onChange={(e) => set({ text: { ...form.text, en: e.target.value } })} maxLength={300} />
          </label>
          <label className="field">
            <span className="label">{t('The line, in Arabic', 'السطر بالعربية')}</span>
            <input className="input" dir="rtl" lang="ar" value={form.text.ar} onChange={(e) => set({ text: { ...form.text, ar: e.target.value } })} maxLength={300} />
          </label>
          <label className="field">
            <span className="label">{t('After a person’s review, in English', 'بعد مراجعة شخص، بالإنجليزية')}</span>
            <input className="input" dir="ltr" lang="en" value={form.reviewed.en} onChange={(e) => set({ reviewed: { ...form.reviewed, en: e.target.value } })} maxLength={300} />
          </label>
          <label className="field">
            <span className="label">{t('After a person’s review, in Arabic', 'بعد مراجعة شخص، بالعربية')}</span>
            <input className="input" dir="rtl" lang="ar" value={form.reviewed.ar} onChange={(e) => set({ reviewed: { ...form.reviewed, ar: e.target.value } })} maxLength={300} />
          </label>
          <span className="hint span2">{t('{name} becomes the name of the person who accepted the letter. An empty line goes back to the standard wording.', 'يحلّ اسم الشخص الذي قبِل الخطاب محلّ {name}. والسطر الفارغ يعود إلى الصياغة المعتادة.')}</span>
        </div>
      </div>
      {dirty && (
        <div className="card-foot">
          <span className="grow" />
          <button className="btn ghost" onClick={() => setForm(labels)} disabled={busy}>
            {t('Discard', 'تجاهل')}
          </button>
          <button className="btn primary" onClick={save} disabled={busy}>
            {busy && <Spinner />}
            {t('Save labels', 'حفظ الوسوم')}
          </button>
        </div>
      )}
    </section>
  );
}
