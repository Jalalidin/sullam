// Upload sheet: add a document (or a new version of one) with its classification, audience and
// validity, from a file or from a web link. The server indexes it before answering, so it is
// searchable the moment this closes.
import { errorText } from '../../lib/errors.ts';
import { useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import { api, useApi } from '../../lib/api.ts';
import { useI18n, isArabic } from '../../lib/i18n.tsx';
import { navigate } from '../../lib/router.tsx';
import { useUser } from '../../lib/session.tsx';
import type { DataClass } from '../../lib/types.ts';
import { ACCEPT, FORMATS_TEXT, LIMITS, kindOfName, whyNot } from '../../lib/files.ts';
import { Field, Icon, Seg, closeSheet, cx, openSheet, toast } from '../../ui/index.tsx';
import { KindTile, fileSize, useCount, versionLabel, uiTitle, type DocSummary, type LibraryMeta } from './shared.tsx';

interface CancelCandidate {
  id: string;
  title: string;
  number: string;
  year: string;
}
interface Filed {
  document: DocSummary;
  cancelCandidates: CancelCandidate[];
}

const CLASSES: DataClass[] = ['public', 'internal', 'confidential', 'secret'];
const CLASS_TEXT: Record<DataClass, { en: string; ar: string; hint: { en: string; ar: string } }> = {
  public: { en: 'Public', ar: 'عام', hint: { en: 'Can be shared with anyone outside the organisation.', ar: 'يمكن مشاركته مع أي جهة خارج المؤسسة.' } },
  internal: { en: 'Internal', ar: 'داخلي', hint: { en: 'Staff only.', ar: 'للموظفين فقط.' } },
  confidential: { en: 'Confidential', ar: 'سري', hint: { en: 'Named teams with confidential clearance.', ar: 'فرق محددة لديها تصريح سري.' } },
  secret: { en: 'Secret', ar: 'سري للغاية', hint: { en: 'Only people with secret clearance.', ar: 'فقط من لديهم تصريح سري للغاية.' } },
};

interface Principals {
  groups: { id: string; label: { en: string; ar: string }; members: number }[];
  roles: { id: string; label: { en: string; ar: string }; members: number }[];
  people: { id: string; label: { en: string; ar: string }; title?: string; clearance: string }[];
}

export interface UploadOptions {
  meta?: LibraryMeta;
  collection?: string | null;
  gap?: { id: string; question: string } | null;
  replaces?: DocSummary | null;
}

export function openUpload(o: UploadOptions = {}) {
  openSheet({ title: <UploadTitle o={o} />, width: 600, render: () => <UploadForm o={o} /> });
}

function UploadTitle({ o }: { o: UploadOptions }) {
  const { t } = useI18n();
  return (
    <div className="col gap-4">
      <b className="fs-read">{o.replaces ? t('Add a new version', 'إضافة إصدار جديد') : t('Add to the library', 'إضافة إلى المكتبة')}</b>
      <span className="tiny muted">{t('Indexed for keyword and meaning search as soon as it is added.', 'يُفهرس للبحث بالكلمات والمعنى فور إضافته.')}</span>
    </div>
  );
}

function UploadForm({ o }: { o: UploadOptions }) {
  const { t, tx, lang, num } = useI18n();
  const count = useCount();
  const me = useUser();
  const principals = useApi<Principals>('library/principals');
  const [source, setSource] = useState<'file' | 'link'>('file');
  const [url, setUrl] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [drag, setDrag] = useState(false);
  const [title, setTitle] = useState(o.replaces?.title || '');
  const [titleAr, setTitleAr] = useState(o.replaces?.title_ar || '');
  const [collection, setCollection] = useState(o.replaces?.collection || o.collection || '');
  const [docLang, setDocLang] = useState<'en' | 'ar'>((o.replaces?.lang as any) || lang);
  const [cls, setCls] = useState<DataClass>(o.replaces?.classification || 'internal');
  const [acl, setAcl] = useState<string[]>(['all']);
  const [validFrom, setValidFrom] = useState('');
  const [validTo, setValidTo] = useState('');
  const [version, setVersion] = useState('');
  const [replaces, setReplaces] = useState(o.replaces?.id || '');
  const [pairWith, setPairWith] = useState('');
  const [filed, setFiled] = useState<Filed | null>(null);
  const [caption, setCaption] = useState('');
  const [tags, setTags] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const errorRef = useRef<HTMLDivElement>(null);
  // The form is longer than a phone. The error lives in the bar that stays on screen (issue 689).
  useEffect(() => {
    if (!error) return;
    errorRef.current?.focus({ preventScroll: true });
  }, [error]);

  const kind = file ? kindOfName(file.name) : undefined;
  const why = file ? whyNot(file.name) : null;
  const fromLink = source === 'link';
  const isImage = !fromLink && kind === 'image';
  const linkOk = /^(https?:\/\/)?[\w-]+(\.[\w-]+)+(:\d+)?(\/\S*)?$/i.test(url.trim());
  const clearance = CLASSES.indexOf(me.clearance);
  const sameCollection = useApi<{ documents: DocSummary[] }>(collection ? `library/documents?collection=${encodeURIComponent(collection)}` : null, [collection]);
  const replaceable = (sameCollection.data?.documents || []).filter((d) => d.status !== 'superseded' && d.kind !== 'image');

  const pick = (f: File | null | undefined) => {
    if (!f) return;
    setError('');
    setFile(f);
    const base = f.name.replace(/\.[^.]+$/, '').replace(/[._-]+/g, ' ').replace(/\b(en|ar)$/i, '').trim();
    if (!title && !titleAr) {
      if (isArabic(base)) {
        setTitleAr(base);
        setDocLang('ar');
      } else setTitle(base.charAt(0).toUpperCase() + base.slice(1));
    }
    if (!collection && kindOfName(f.name) === 'image') setCollection('Images');
    if (/\.ar\.[a-z]+$/i.test(f.name)) setDocLang('ar');
  };
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDrag(false);
    pick(e.dataTransfer.files?.[0]);
  };

  const toggle = (p: string) => {
    if (p === 'all') return setAcl(['all']);
    setAcl((cur) => {
      const rest = cur.filter((x) => x !== 'all');
      const next = rest.includes(p) ? rest.filter((x) => x !== p) : [...rest, p];
      return next.length ? next : ['all'];
    });
  };

  const audience = useMemo(() => {
    if (acl.includes('all')) return t('Everyone in the organisation', 'جميع موظفي الجهة');
    const all = [...(principals.data?.groups || []), ...(principals.data?.roles || []), ...(principals.data?.people || [])];
    return acl.map((p) => tx(all.find((x) => x.id === p)?.label || p)).join(t(', ', '، '));
  }, [acl, principals.data, lang]);

  const importLink = async () => {
    if (!linkOk) return setError(t('Paste a full web address, e.g. https://example.com/guide', 'الصق عنوانًا كاملًا، مثل https://example.com/guide'));
    const u = /^https?:\/\//i.test(url.trim()) ? url.trim() : `https://${url.trim()}`;
    setBusy(true);
    setError('');
    try {
      const r = await api<{ document: DocSummary }>('library/import-link', {
        body: { url: u, title: title.trim() || undefined, title_ar: titleAr.trim() || undefined, collection: collection.trim() || 'Guides', lang: docLang, classification: cls, acl },
      });
      closeSheet();
      toast(
        <span>
          <b>{uiTitle(r.document, lang)}</b> {t(`was read from the link and is in the library. ${count(r.document.passages ?? 0, 'passage')} indexed.`, `قُرئ من الرابط وأُضيف إلى المكتبة. فُهرس ${count(r.document.passages ?? 0, 'passage')}.`)}
        </span>,
        { tone: 'ok' },
      );
      navigate(`/library/doc/${r.document.id}`);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const submit = async () => {
    if (fromLink) return importLink();
    if (!file) return setError(t('Choose a file first.', 'اختر ملفًا أولًا.'));
    if (!kind) return setError(why ? tx(why) : t('This file type is not supported.', 'نوع الملف غير مدعوم.'));
    if (!title.trim() && !titleAr.trim()) return setError(t('Give the document a title.', 'أدخل عنوانًا للمستند.'));
    if (validFrom && validTo && validTo < validFrom) return setError(t('The end date is before the start date.', 'تاريخ الانتهاء يسبق تاريخ البدء.'));
    const f = new FormData();
    f.set('file', file);
    f.set('title', title.trim() || titleAr.trim());
    if (titleAr.trim()) f.set('title_ar', titleAr.trim());
    f.set('collection', collection.trim() || (isImage ? 'Images' : 'Guides'));
    f.set('lang', docLang);
    f.set('classification', cls);
    f.set('acl', JSON.stringify(acl));
    if (validFrom) f.set('validFrom', validFrom);
    if (validTo) f.set('validTo', validTo);
    if (version.trim()) f.set('version', version.trim());
    if (replaces) f.set('supersedes', replaces);
    // The other language, joined without closing either (issue 483).
    if (pairWith && !replaces) f.set('pairWith', pairWith);
    if (caption.trim()) f.set('caption', caption.trim());
    if (tags.trim()) f.set('tags', tags.trim());
    if (o.gap) f.set('gapId', o.gap.id);
    setBusy(true);
    setError('');
    try {
      const r = await api<{ document: DocSummary; cancelCandidates?: CancelCandidate[] }>('library/upload', { body: f });
      // A circular named by number stays as it is until the person chooses (issue 483).
      if (r.cancelCandidates?.length) {
        setFiled({ document: r.document, cancelCandidates: r.cancelCandidates });
        return;
      }
      closeSheet();
      toast(
        <span>
          <b>{uiTitle(r.document, lang)}</b> {t(`is in the library. ${count(r.document.passages ?? 0, 'passage')} indexed.`, `أُضيف إلى المكتبة. فُهرس ${count(r.document.passages ?? 0, 'passage')}.`)}
        </span>,
        { tone: 'ok' },
      );
      navigate(`/library/doc/${r.document.id}`);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const collections = o.meta?.collections || [];
  if (filed) return <ChoiceStep filed={filed} />;
  return (
    <div className="lib-upload col gap-16">
      {o.gap && (
        <div className="card pad tint row top gap-12">
          <Icon name="message-circle-question" style={{ color: 'var(--attention)', marginTop: 2 }} />
          <div className="grow">
            <div className="tiny muted">{t('This answers the question', 'هذا يجيب عن السؤال')}</div>
            <div dir="auto">«{o.gap.question}»</div>
          </div>
        </div>
      )}

      {!o.replaces && (
        <Seg
          className="lib-source"
          value={source}
          onChange={(v) => {
            setSource(v);
            setError('');
            if (v === 'link' && cls === 'internal') setCls('public');
          }}
          options={[
            { id: 'file', label: t('From a file', 'من ملف'), icon: 'upload' },
            { id: 'link', label: t('From a link', 'من رابط'), icon: 'link' },
          ]}
        />
      )}

      {fromLink ? (
        <div className="lib-link col">
          <div className="lib-link-in">
            <Icon name="globe" size={16} />
            <input className="input" dir="ltr" type="url" inputMode="url" autoFocus placeholder="https://www.example.com/handbook.pdf" value={url} onChange={(e) => setUrl(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && submit()} />
          </div>
          <span className="tiny muted">
            {t(`A web page, PDF or other document up to ${LIMITS.linkMb} MB. Sullam keeps a copy and records where and when it was read. The title comes from the page unless you set one.`, `صفحة ويب أو PDF أو مستند آخر حتى ${LIMITS.linkMb} م.ب. يحتفظ سُلّم بنسخة ويسجّل مصدرها ووقت قراءتها. يُؤخذ العنوان من الصفحة ما لم تحدده.`)}
          </span>
        </div>
      ) : (
      <label
        className={cx('lib-drop', drag && 'drag', file && 'has')}
        onDragOver={(e) => {
          e.preventDefault();
          setDrag(true);
        }}
        onDragLeave={() => setDrag(false)}
        onDrop={onDrop}
      >
        <input ref={input} type="file" accept={ACCEPT} hidden onChange={(e) => pick(e.target.files?.[0])} />
        {file ? (
          <>
            <KindTile kind={kind || 'txt'} size="lg" />
            <div className="grow">
              <div className="ellipsis" style={{ fontWeight: 600 }}>
                {file.name}
              </div>
              <div className={cx('tiny', kind ? 'muted' : 'lib-why')}>
                {fileSize(file.size, lang)} · {kind ? t('Ready to index', 'جاهز للفهرسة') : why ? tx(why) : t('Not a supported type', 'نوع غير مدعوم')}
              </div>
            </div>
            <span className="btn sm">{t('Change', 'تغيير')}</span>
          </>
        ) : (
          <>
            <Icon name="upload" size={22} />
            <div>
              <b>{t('Drop a file here or choose one', 'أسقط ملفًا هنا أو اختر ملفًا')}</b>
              <div className="tiny muted">{t(`${FORMATS_TEXT.en}, up to ${LIMITS.fileMb} MB.`, `${FORMATS_TEXT.ar}، حتى ${LIMITS.fileMb} م.ب.`)}</div>
            </div>
          </>
        )}
      </label>
      )}

      <div className="grid c2">
        <Field label={t('Title in English', 'العنوان بالإنجليزية')}>
          <input className="input" dir="ltr" value={title} placeholder={fromLink ? t('Taken from the page if empty', 'يُؤخذ من الصفحة إن تُرك فارغًا') : undefined} onChange={(e) => setTitle(e.target.value)} />
        </Field>
        <Field label={t('Title in Arabic', 'العنوان بالعربية')}>
          <input className="input" dir="rtl" value={titleAr} onChange={(e) => setTitleAr(e.target.value)} />
        </Field>
      </div>

      <div className="grid c2">
        <Field label={t('Collection', 'المجموعة')}>
          <input className="input" list="lib-collections" value={collection} placeholder={isImage ? 'Images' : 'Guides'} onChange={(e) => setCollection(e.target.value)} />
          <datalist id="lib-collections">
            {collections.map((c) => (
              <option key={c.id} value={c.id}>
                {tx(c.name)}
              </option>
            ))}
          </datalist>
        </Field>
        <Field label={t('Language of the document', 'لغة المستند')}>
          <Seg
            value={docLang}
            onChange={setDocLang}
            options={[
              { id: 'en', label: t('English', 'الإنجليزية') },
              { id: 'ar', label: t('Arabic', 'العربية') },
            ]}
          />
        </Field>
      </div>

      <Field label={t('Classification', 'التصنيف')} hint={tx(CLASS_TEXT[cls].hint)}>
        <div className="lib-cls-pick">
          {CLASSES.map((c, i) => (
            <button key={c} type="button" className={cx('lib-cls-opt', c, cls === c && 'on')} disabled={i > clearance} onClick={() => setCls(c)} title={i > clearance ? t('Above your clearance', 'أعلى من تصريحك') : undefined}>
              {i > clearance && <Icon name="lock" size={12} />}
              {tx(CLASS_TEXT[c])}
            </button>
          ))}
        </div>
      </Field>

      <Field label={t('Who can see it', 'من يمكنه الاطلاع')} hint={<span>{t('Visible to:', 'متاح لـ:')} {audience}</span>}>
        <div className="lib-acl">
          <button type="button" className={cx('lib-chip', acl.includes('all') && 'on')} onClick={() => toggle('all')}>
            <Icon name="users" size={13} />
            {t('Everyone', 'الجميع')}
          </button>
          {(principals.data?.groups || []).map((g) => (
            <button key={g.id} type="button" className={cx('lib-chip', acl.includes(g.id) && 'on')} onClick={() => toggle(g.id)}>
              {tx(g.label)}
            </button>
          ))}
          {(principals.data?.roles || []).map((r) => (
            <button key={r.id} type="button" className={cx('lib-chip', 'role', acl.includes(r.id) && 'on')} onClick={() => toggle(r.id)}>
              {tx(r.label)}
            </button>
          ))}
        </div>
      </Field>

      {!fromLink && (
      <div className="grid c3">
        <Field label={t('In force from', 'يسري من')}>
          <input className="input" type="date" value={validFrom} onChange={(e) => setValidFrom(e.target.value)} />
        </Field>
        <Field label={t('Until (optional)', 'حتى (اختياري)')}>
          <input className="input" type="date" value={validTo} onChange={(e) => setValidTo(e.target.value)} />
        </Field>
        <Field label={t('Version', 'الإصدار')}>
          <input className="input" dir="ltr" value={version} placeholder="4.0" onChange={(e) => setVersion(e.target.value)} />
        </Field>
      </div>
      )}

      {!isImage && !fromLink && (
        <Field label={t('Replaces (optional)', 'يحل محل (اختياري)')} hint={replaces ? t('The old version stays readable, marked superseded, and leaves default search the day before this one starts.', 'يبقى الإصدار القديم متاحًا للقراءة مع وسمه بأنه ملغى، ويخرج من البحث الافتراضي في اليوم السابق لسريان هذا الإصدار.') : undefined}>
          <select
            className="select"
            value={replaces}
            onChange={(e) => {
              setReplaces(e.target.value);
              if (e.target.value) setPairWith('');
            }}
            disabled={!collection}
          >
            <option value="">{collection ? t('Nothing, this is a new document', 'لا شيء، هذا مستند جديد') : t('Choose a collection first', 'اختر مجموعة أولًا')}</option>
            {replaceable.map((d) => (
              <option key={d.id} value={d.id}>
                {uiTitle(d, lang)} {versionLabel(d.version)} {d.lang ? `(${d.lang === 'ar' ? t('Arabic', 'العربية') : t('English', 'الإنجليزية')})` : ''}
              </option>
            ))}
            {o.replaces && !replaceable.some((d) => d.id === o.replaces!.id) && <option value={o.replaces.id}>{uiTitle(o.replaces, lang)}</option>}
          </select>
        </Field>
      )}

      {!isImage && !fromLink && (
        <Field label={t('Other language of (optional)', 'اللغة الأخرى لـ (اختياري)')} hint={pairWith ? t('The two stay in search. The older one says a newer version exists in the other language.', 'يبقيان في البحث. ويذكر الأقدم أن إصدارًا أحدث موجود باللغة الأخرى.') : undefined}>
          <select
            className="select"
            value={pairWith}
            onChange={(e) => {
              setPairWith(e.target.value);
              if (e.target.value) setReplaces('');
            }}
            disabled={!collection || !!replaces}
          >
            <option value="">{replaces ? t('A new version replaces, it does not translate', 'الإصدار الجديد يحل محل السابق، ولا يترجمه') : collection ? t('Not a translation of another document', 'ليست ترجمة لمستند آخر') : t('Choose a collection first', 'اختر مجموعة أولًا')}</option>
            {replaceable.filter((d) => d.id !== replaces).map((d) => (
              <option key={d.id} value={d.id}>
                {uiTitle(d, lang)} {versionLabel(d.version)} {d.lang ? `(${d.lang === 'ar' ? t('Arabic', 'العربية') : t('English', 'الإنجليزية')})` : ''}
              </option>
            ))}
          </select>
        </Field>
      )}

      {isImage && (
        <div className="grid c2">
          <Field label={t('Caption (searched)', 'الوصف (يُبحث فيه)')}>
            <input className="input" dir="auto" value={caption} onChange={(e) => setCaption(e.target.value)} placeholder={t('What the image shows', 'ما الذي تظهره الصورة')} />
          </Field>
          <Field label={t('Tags', 'الوسوم')}>
            <input className="input" dir="auto" value={tags} onChange={(e) => setTags(e.target.value)} placeholder={t('signage, shop front', 'لافتة، واجهة')} />
          </Field>
        </div>
      )}

      <div className="lib-upload-foot">
        {error && (
          <div className="lib-error row gap-12" role="alert" tabIndex={-1} ref={errorRef}>
            <Icon name="triangle-alert" />
            <span className="grow">{error}</span>
          </div>
        )}
        <span className="tiny muted grow">{fromLink ? t('Recorded with the address and a fingerprint of what was read.', 'يُسجَّل مع العنوان وبصمة ما قُرئ.') : t('Recorded with a fingerprint of the file.', 'يُسجَّل مع بصمة الملف.')}</span>
        <button className="btn" type="button" onClick={closeSheet}>
          {t('Cancel', 'إلغاء')}
        </button>
        <button className="btn primary" type="button" onClick={submit} disabled={busy || (fromLink ? !linkOk : !file || !kind)}>
          {busy ? <span className="spinner" /> : <Icon name={fromLink ? 'globe' : 'file-plus-2'} />}
          {busy ? (fromLink ? t('Reading the page…', 'جارٍ قراءة الصفحة…') : t('Indexing…', 'جارٍ الفهرسة…')) : fromLink ? t('Import into the library', 'استيراد إلى المكتبة') : t('Add to library', 'إضافة إلى المكتبة')}
        </button>
      </div>
    </div>
  );
}

/** Nothing is closed until the person chooses. Leaving the rest as they are records no choice (issue 483). */
function ChoiceStep({ filed }: { filed: Filed }) {
  const { t, lang } = useI18n();
  const [left, setLeft] = useState(filed.cancelCandidates);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const choose = async (candidateId: string, choice: 'end' | 'version' | 'ignore') => {
    setBusy(candidateId);
    setError('');
    try {
      await api(`library/documents/${encodeURIComponent(filed.document.id)}/choice`, { body: { candidateId, choice } });
      setLeft((cur) => cur.filter((c) => c.id !== candidateId));
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy('');
    }
  };
  const done = () => {
    closeSheet();
    navigate(`/library/doc/${filed.document.id}`);
  };
  return (
    <div className="lib-upload col gap-16">
      <div className="card pad col gap-4">
        <b dir="auto">{uiTitle(filed.document, lang)}</b>
        <p className="small">{t('This names an earlier circular. Nothing changes until you choose.', 'هذا يذكر تعميمًا سابقًا. لا يتغير شيء حتى تختار.')}</p>
      </div>
      {left.map((c) => (
        <div key={c.id} className="card pad col gap-12">
          <div dir="auto">
            <b>{c.title}</b>
          </div>
          <div className="tiny muted" dir="ltr">
            {c.number} / {c.year}
          </div>
          <div className="row wrap gap-8">
            <button className="btn sm" type="button" disabled={!!busy} onClick={() => choose(c.id, 'end')}>
              {t('End the earlier circular', 'إنهاء التعميم السابق')}
            </button>
            <button className="btn sm" type="button" disabled={!!busy} onClick={() => choose(c.id, 'version')}>
              {t('Make this a new version of it', 'اجعل هذا إصدارًا جديدًا منه')}
            </button>
            <button className="btn sm" type="button" disabled={!!busy} onClick={() => choose(c.id, 'ignore')}>
              {t('Not the same document', 'ليس المستند نفسه')}
            </button>
          </div>
        </div>
      ))}
      {!left.length && <p className="small">{t('Saved. The earlier documents are as you left them.', 'تم الحفظ. والمستندات السابقة كما تركتها.')}</p>}
      {error && (
        <div className="lib-error row gap-12" role="alert">
          <Icon name="triangle-alert" />
          <span className="grow">{error}</span>
        </div>
      )}
      <div className="lib-upload-foot">
        <span className="grow" />
        <button className="btn primary" type="button" onClick={done}>
          {left.length ? t('Leave the rest as they are', 'اترك الباقي كما هو') : t('Open the document', 'فتح المستند')}
        </button>
      </div>
    </div>
  );
}

function AccessTitle() {
  const { t } = useI18n();
  return <b className="fs-read">{t('Change access', 'تغيير الاطلاع')}</b>;
}

/** Who can see an uploaded document, and its class, without uploading it again (issue 488). */
export function openChangeAccess(doc: DocSummary, rules: { principal: string }[]) {
  openSheet({ title: <AccessTitle />, width: 600, render: () => <AccessForm doc={doc} rules={rules} /> });
}

function AccessForm({ doc, rules }: { doc: DocSummary; rules: { principal: string }[] }) {
  const { t, tx, lang } = useI18n();
  const me = useUser();
  const principals = useApi<Principals>('library/principals');
  const start = rules.map((r) => r.principal).filter(Boolean);
  const [cls, setCls] = useState<DataClass>(doc.classification);
  const [acl, setAcl] = useState<string[]>(start.length ? start : ['all']);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const clearance = CLASSES.indexOf(me.clearance);
  const toggle = (p: string) => {
    if (p === 'all') return setAcl(['all']);
    setAcl((cur) => {
      const rest = cur.filter((x) => x !== 'all');
      const next = rest.includes(p) ? rest.filter((x) => x !== p) : [...rest, p];
      return next.length ? next : ['all'];
    });
  };
  const audience = useMemo(() => {
    if (acl.includes('all')) return t('Everyone in the organisation', 'جميع موظفي الجهة');
    const all = [...(principals.data?.groups || []), ...(principals.data?.roles || []), ...(principals.data?.people || [])];
    return acl.map((p) => tx(all.find((x) => x.id === p)?.label || p)).join(t(', ', '، '));
  }, [acl, principals.data, lang]);
  const save = async () => {
    setBusy(true);
    setError('');
    try {
      await api(`library/documents/${encodeURIComponent(doc.id)}`, { method: 'PATCH', body: { classification: cls, acl } });
      closeSheet();
      toast(t('Who can see it was saved.', 'حُفظ من يمكنه الاطلاع.'));
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="lib-upload col gap-16">
      <p className="small" dir="auto">
        {uiTitle(doc, lang)}
      </p>
      <Field label={t('Classification', 'التصنيف')} hint={tx(CLASS_TEXT[cls].hint)}>
        <div className="lib-cls-pick">
          {CLASSES.map((c, i) => (
            <button key={c} type="button" className={cx('lib-cls-opt', c, cls === c && 'on')} disabled={i > clearance} onClick={() => setCls(c)} title={i > clearance ? t('Above your clearance', 'أعلى من تصريحك') : undefined}>
              {i > clearance && <Icon name="lock" size={12} />}
              {tx(CLASS_TEXT[c])}
            </button>
          ))}
        </div>
      </Field>
      <Field label={t('Who can see it', 'من يمكنه الاطلاع')} hint={<span>{t('Visible to:', 'متاح لـ:')} {audience}</span>}>
        <div className="lib-acl">
          <button type="button" className={cx('lib-chip', acl.includes('all') && 'on')} onClick={() => toggle('all')}>
            <Icon name="users" size={13} />
            {t('Everyone', 'الجميع')}
          </button>
          {(principals.data?.groups || []).map((g) => (
            <button key={g.id} type="button" className={cx('lib-chip', acl.includes(g.id) && 'on')} onClick={() => toggle(g.id)}>
              {tx(g.label)}
            </button>
          ))}
          {(principals.data?.roles || []).map((r) => (
            <button key={r.id} type="button" className={cx('lib-chip', 'role', acl.includes(r.id) && 'on')} onClick={() => toggle(r.id)}>
              {tx(r.label)}
            </button>
          ))}
          {(principals.data?.people || []).map((p) => (
            <button key={p.id} type="button" className={cx('lib-chip', acl.includes(p.id) && 'on')} onClick={() => toggle(p.id)}>
              {tx(p.label)}
            </button>
          ))}
        </div>
      </Field>
      <div className="lib-upload-foot">
        {error && (
          <div className="lib-error row gap-12" role="alert">
            <Icon name="triangle-alert" />
            <span className="grow">{error}</span>
          </div>
        )}
        <span className="grow" />
        <button className="btn" type="button" onClick={closeSheet}>
          {t('Cancel', 'إلغاء')}
        </button>
        <button className="btn primary" type="button" onClick={save} disabled={busy}>
          {busy ? <span className="spinner" /> : <Icon name="shield" />}
          {t('Save', 'حفظ')}
        </button>
      </div>
    </div>
  );
}
