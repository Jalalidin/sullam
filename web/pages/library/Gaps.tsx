// Gaps: questions Sullam could not answer from the sources the asker may see. Closing one usually
// means adding the missing source, which links the new document to the question in the Ledger.
import { useState } from 'react';
import { api, useApi, useEvents } from '../../lib/api.ts';
import { useI18n } from '../../lib/i18n.tsx';
import { Link } from '../../lib/router.tsx';
import { Avatar, Badge, Empty, ErrorNote, Icon, Loading, RelTime, Seg, confirmDialog, cx, toast, toastError } from '../../ui/index.tsx';
import { openUpload } from './Upload.tsx';
import { personName, type LibraryMeta, type Person } from './shared.tsx';

interface Gap {
  id: string;
  question: string;
  note?: string | null;
  count: number;
  status: 'open' | 'resolved';
  deskId?: string | null;
  desk?: { en: string; ar: string } | null;
  jobId?: string | null;
  createdAt: string;
  lastAt: string;
  askedBy?: Person | null;
  askers: Person[];
  resolvedAt?: string | null;
  resolvedBy?: Person | null;
  resolution?: string | null;
  docId?: string | null;
  canClose: boolean;
}

export function GapsPanel({ meta }: { meta?: LibraryMeta }) {
  const { t, num } = useI18n();
  const [status, setStatus] = useState<'open' | 'resolved'>('open');
  const gaps = useApi<{ gaps: Gap[]; canManage: boolean }>(`library/gaps?status=${status}`, [status]);
  useEvents(['global'], (ev) => ev.type === 'library.gap' && gaps.reload(true));

  const list = gaps.data?.gaps || [];
  return (
    <div className="col gap-12">
      <div className="row between wrap">
        <p className="small muted" style={{ maxWidth: '62ch' }}>
          {t(
            'When Sullam cannot answer from the sources a person may see, it says so and the question lands here. Add the missing source, or close the question if no source is needed.',
            'عندما يتعذّر على سُلّم الإجابة من المصادر المتاحة للشخص، يصرّح بذلك ويُدرج السؤال هنا. أضف المصدر الناقص، أو أغلق السؤال إن لم يلزم مصدر.',
          )}
        </p>
        <Seg
          value={status}
          onChange={setStatus}
          options={[
            { id: 'open', label: t('Open', 'مفتوحة') },
            { id: 'resolved', label: t('Resolved', 'مغلقة') },
          ]}
        />
      </div>
      {gaps.error && !gaps.data ? (
        <ErrorNote error={gaps.error} onRetry={() => gaps.reload()} />
      ) : gaps.loading && !gaps.data ? (
        <div className="card pad">
          <Loading lines={4} />
        </div>
      ) : !list.length ? (
        <div className="card">
          <Empty icon={status === 'open' ? 'circle-check' : 'message-circle-question'} title={status === 'open' ? t('No unanswered questions', 'لا توجد أسئلة بلا إجابة') : t('Nothing resolved yet', 'لم يُغلق شيء بعد')}>
            {status === 'open'
              ? t('Every question asked so far found a source. Questions the library cannot answer will appear here.', 'وجدت كل الأسئلة حتى الآن مصدرًا. ستظهر هنا الأسئلة التي لا تجيب عنها المكتبة.')
              : t('Closed questions and the documents that answered them appear here.', 'تظهر هنا الأسئلة المغلقة والمستندات التي أجابت عنها.')}
          </Empty>
        </div>
      ) : (
        <div className="col gap-12 stagger">
          {list.map((g) => (
            <GapCard key={g.id} g={g} meta={meta} onChange={() => gaps.reload(true)} />
          ))}
          <p className="tiny muted">{t(`${list.length} shown`, `المعروض: ${num(list.length)}`)}</p>
        </div>
      )}
    </div>
  );
}

function GapCard({ g, meta, onChange }: { g: Gap; meta?: LibraryMeta; onChange: () => void }) {
  const { t, tx, num, lang } = useI18n();
  const [busy, setBusy] = useState(false);
  const asker = g.askedBy;
  const others = g.askers.filter((p) => p.id !== asker?.id);

  const resolve = async () => {
    const ok = await confirmDialog({
      title: t('Close this question?', 'إغلاق هذا السؤال؟'),
      body: (
        <div className="col gap-8">
          <p dir="auto">«{g.question}»</p>
          <p className="small muted">{t('Use this when no new source is needed. Closing it is recorded.', 'استخدم هذا عندما لا يلزم مصدر جديد. يُسجَّل الإغلاق.')}</p>
        </div>
      ),
      confirm: t('Mark resolved', 'تعليم كمحلول'),
    });
    if (!ok) return;
    setBusy(true);
    try {
      await api(`library/gaps/${g.id}/resolve`, { body: {} });
      toast(t('Question closed.', 'أُغلق السؤال.'), { tone: 'ok' });
      onChange();
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <article className={cx('card lib-gap', g.status === 'open' && 'open')}>
      <div className="lib-gap-main">
        <span className="lib-gap-icon" aria-hidden>
          <Icon name={g.status === 'open' ? 'message-circle-question' : 'circle-check'} size={18} />
        </span>
        <div className="grow col gap-8 min-w0">
          <h3 className="lib-gap-q" dir="auto">
            {g.question}
          </h3>
          <div className="row wrap gap-12 small muted">
            {asker && (
              <span className="row gap-4">
                <Avatar name={asker.name} id={asker.id} size="sm" />
                {personName(asker, lang)}
                {others.length > 0 && t(` and ${others.length} more`, ` و${num(others.length)} آخرون`)}
              </span>
            )}
            {g.desk && (
              <span className="row gap-4">
                <Icon name="layout-grid" size={13} />
                {tx(g.desk)}
              </span>
            )}
            <span className="row gap-4">
              <Icon name="clock" size={13} />
              <RelTime at={g.lastAt} />
            </span>
            {g.count > 1 && <Badge tone="attention">{t(`Asked ${g.count} times`, `سُئل ${num(g.count)} مرات`)}</Badge>}
          </div>
          {g.note && g.status === 'open' && <p className="tiny muted">{g.note}</p>}
          {g.status === 'resolved' && (
            <p className="small">
              {g.docId ? (
                <>
                  {t('Answered by adding', 'أُجيب بإضافة')}{' '}
                  <Link to={`/library/doc/${g.docId}`}>{g.resolution?.replace(/^Answered by "(.*)"$/, '$1') || t('a document', 'مستند')}</Link>
                </>
              ) : (
                t('Closed without a new source', 'أُغلق دون مصدر جديد')
              )}
              {g.resolvedBy && (
                <span className="muted">
                  {' · '}
                  {personName(g.resolvedBy, lang)} · <RelTime at={g.resolvedAt} />
                </span>
              )}
            </p>
          )}
        </div>
      </div>
      {g.status === 'open' && (
        <div className="lib-gap-actions">
          {meta?.canUpload && (
            <button className="btn sm primary" onClick={() => openUpload({ meta, gap: { id: g.id, question: g.question } })}>
              <Icon name="file-plus-2" />
              {t('Add a document', 'إضافة مستند')}
            </button>
          )}
          {g.canClose && (
            <button className="btn sm" onClick={resolve} disabled={busy}>
              <Icon name="check" />
              {t('Mark resolved', 'تعليم كمحلول')}
            </button>
          )}
        </div>
      )}
    </article>
  );
}
