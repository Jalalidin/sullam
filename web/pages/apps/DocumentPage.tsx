// A printable document for one record (tax invoice, award letter, certificate): an A4 sheet with the
// tenant's letterhead and the English and Arabic text side by side. Printing logs a copy in the ledger
// first, so the second print of the same document reads as copy 2.
import { useEffect, useMemo, useState } from 'react';
import { api, useApi } from '../../lib/api.ts';
import { useI18n } from '../../lib/i18n.tsx';
import { Link } from '../../lib/router.tsx';
import { useSession } from '../../lib/session.tsx';
import { Empty, Icon, Loading, Spinner, toast, toastError } from '../../ui/index.tsx';
import { renderMarkdown } from '../../ui/markdown.tsx';
import type { Bi } from './shared.tsx';

interface DocView {
  document: {
    id: string;
    title: { en: string; ar: string };
    layout: 'bilingual' | 'en' | 'ar';
    number: string;
    org: { en: string; ar: string };
    en: string | null;
    ar: string | null;
    record: { id: string; title: string; module: string; entity: string; label: Bi | null };
  };
  issued: { at: string; by: string; data: { copy?: number } }[];
}

function Column({ text, dir }: { text: string; dir: 'ltr' | 'rtl' }) {
  const html = useMemo(() => renderMarkdown(text), [text]);
  return <div className="md doc-col" dir={dir} lang={dir === 'rtl' ? 'ar' : 'en'} dangerouslySetInnerHTML={{ __html: html }} />;
}

export function DocumentPage({ id, doc }: { id: string; doc: string }) {
  const { t, tx, num, date } = useI18n();
  const { me } = useSession();
  const s = useApi<DocView>(`documents/${id}/${doc}`);
  const [busy, setBusy] = useState(false);

  // Only the sheet prints; the app shell is hidden by the print style while this page is open.
  useEffect(() => {
    document.body.classList.add('printing-doc');
    return () => document.body.classList.remove('printing-doc');
  }, []);

  if (s.error && !s.data)
    return (
      <div className="page narrow">
        <Empty
          icon="file-question"
          title={t('This document is not available', 'هذا المستند غير متاح')}
          action={
            <div className="row wrap" style={{ justifyContent: 'center' }}>
              <Link to={`/record/${id}`} className="btn">
                {t('Back to the record', 'العودة إلى السجل')}
              </Link>
              <button type="button" className="btn" onClick={() => s.reload()}>
                {t('Try again', 'إعادة المحاولة')}
              </button>
            </div>
          }
        >
          {s.error}
        </Empty>
      </div>
    );
  if (!s.data)
    return (
      <div className="page">
        <Loading lines={10} />
      </div>
    );

  const d = s.data.document;
  const copies = s.data.issued.length;
  const brand = me?.branding;
  const logo = brand?.logoText || (d.org.en || 'S').slice(0, 1);
  const today = new Date().toISOString();

  const print = async () => {
    setBusy(true);
    try {
      const r = await api<{ copy: number }>(`documents/${id}/${doc}/issue`, { method: 'POST', body: {} });
      await s.reload(true);
      toast(r.copy > 1 ? t(`Copy ${r.copy} logged. Opening the print dialog.`, `سُجّلت النسخة ${num(r.copy)}. يُفتح مربع الطباعة.`) : t('Logged as the original. Opening the print dialog.', 'سُجّلت كنسخة أصلية. يُفتح مربع الطباعة.'), { tone: 'ok' });
      setTimeout(() => window.print(), 150);
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="page wide doc-page">
      <div className="doc-bar">
        <Link to={`/record/${id}`} className="btn ghost sm">
          <Icon name="arrow-left" className="flip-rtl" />
          <bdi>{d.record.title}</bdi>
        </Link>
        <div className="grow doc-bar-title">
          <strong>{tx(d.title)}</strong>
          <span className="tiny muted">
            {copies ? t(`printed ${num(copies)}× · last ${date(s.data.issued[copies - 1].at)}`, `طُبع ${num(copies)} مرة · آخر مرة ${date(s.data.issued[copies - 1].at)}`) : t('not printed yet', 'لم يُطبع بعد')}
          </span>
        </div>
        <button className="btn primary" onClick={print} disabled={busy}>
          {busy ? <Spinner /> : <Icon name="printer" />}
          {t('Print', 'طباعة')}
        </button>
      </div>

      <article className={`doc-sheet ${d.layout}`} aria-label={tx(d.title)}>
        <header className="doc-head">
          <span className="doc-logo" aria-hidden="true">
            {logo}
          </span>
          <div className="doc-org">
            <strong>{d.org.en}</strong>
            <span className="tiny muted">{brand?.productName || ''}</span>
          </div>
          <div className="doc-org ar" dir="rtl" lang="ar">
            <strong>{d.org.ar}</strong>
          </div>
        </header>
        <div className="doc-title">
          {d.layout !== 'ar' && <h1>{d.title.en}</h1>}
          {d.layout !== 'en' && (
            <h1 dir="rtl" lang="ar">
              {d.title.ar}
            </h1>
          )}
        </div>
        <dl className="doc-meta">
          <div>
            <dt>{t('Number', 'الرقم')}</dt>
            <dd>
              <bdi>{d.number}</bdi>
            </dd>
          </div>
          <div>
            <dt>{t('Date', 'التاريخ')}</dt>
            <dd>{date(today, { day: '2-digit', month: 'short', year: 'numeric' })}</dd>
          </div>
          <div>
            <dt>{t('Copy', 'النسخة')}</dt>
            <dd>{copies ? t(`Copy ${num(copies + 1)}`, `نسخة ${num(copies + 1)}`) : t('Original', 'أصلية')}</dd>
          </div>
        </dl>
        <div className="doc-body">
          {d.en != null && <Column text={d.en} dir="ltr" />}
          {d.ar != null && <Column text={d.ar} dir="rtl" />}
        </div>
        <footer className="doc-foot tiny">
          <span>{t('Issued from the record', 'صادر من السجل')} <bdi>{d.record.title}</bdi></span>
          <span className="grow" />
          <span>{t('Every print is logged in the ledger.', 'تُسجَّل كل طباعة في السجل.')}</span>
        </footer>
      </article>
    </div>
  );
}
