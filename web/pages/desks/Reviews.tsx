// Reviews tab: the drafts waiting for a person. Wide screens show the list and the open draft side
// by side; narrow screens open the draft in a sheet. A draft can be accepted, edited (the edit
// becomes a signal Sullam learns from) or rejected with a reason. Nothing is ever sent from here:
// accepted letters are queued in the outbox.
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { api, useApi, useEvents } from '../../lib/api.ts';
import { useI18n } from '../../lib/i18n.tsx';
import { navigate, setQuery, type Route } from '../../lib/router.tsx';
import { useSession } from '../../lib/session.tsx';
import { openJob } from '../../shell/panel.ts';
import { Badge, Empty, ErrorNote, Icon, Loading, RelTime, Seg, Spinner, closeSheet, confirmDialog, cx, openSheet, toast, toastError } from '../../ui/index.tsx';
import {
  DecisionBadge,
  DiffView,
  ReviewStatusBadge,
  Sources,
  StarterButton,
  lineDiff,
  patternText,
  useWidth,
  type Bi,
  type DeskView,
  type Lesson,
  type Review,
  type ReviewDetailData,
} from './shared.tsx';

type Filter = 'all' | 'mine' | 'others';

/** Title of a draft in the reader's language: business for decisions, subject for replies. */
function useReviewTitle() {
  const { lang } = useI18n();
  return (r: Review) => (r.kind === 'reply' ? r.meta?.subject || r.head || r.ref : (lang === 'ar' && r.meta?.business_ar) || r.meta?.business || r.ref) || '';
}

export function ReviewsTab({ view, route, reload }: { view: DeskView; route: Route; reload: () => void }) {
  const { t, num } = useI18n();
  const title = useReviewTitle();
  const [ref, width] = useWidth<HTMLDivElement>();
  const selId = route.query.get('review');
  const pending = view.reviews;
  // A side pane only when there is something to open in it.
  const split = width >= 940 && (pending.length > 0 || view.decided.length > 0);
  const decidable = pending.filter((r) => r.canDecide);
  const waiting = pending.filter((r) => !r.canDecide);
  const [filter, setFilter] = useState<Filter>('all');
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [bulkBusy, setBulkBusy] = useState(false);
  const shown = filter === 'mine' ? decidable : filter === 'others' ? waiting : pending;

  // Keep the selection to drafts that are still pending and still the person's to decide.
  useEffect(() => {
    setPicked((p) => new Set([...p].filter((id) => decidable.some((r) => r.id === id))));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view.reviews]);

  const all = useMemo(() => [...pending, ...view.decided], [pending, view.decided]);
  const paneId = split ? selId || shown[0]?.id || null : null;
  const open = (id: string) => setQuery('review', id, true);

  // After a decision, move to the next draft in the list so a reviewer can keep going.
  const afterDecision = (id: string) => {
    const i = shown.findIndex((r) => r.id === id);
    const next = i >= 0 ? shown[i + 1] || shown[i - 1] : undefined;
    reload();
    if (split) setQuery('review', next?.id ?? null, true);
  };

  // Narrow screens: a selected draft opens in a sheet; the query is cleared so it does not reopen.
  useEffect(() => {
    if (!width || split || !selId) return;
    const r = all.find((x) => x.id === selId);
    openSheet({
      width: 760,
      title: <SheetTitle r={r} title={r ? title(r) : ''} />,
      render: () => (
        <ReviewDetail
          id={selId}
          lessons={view.lessons}
          onDecided={() => {
            closeSheet();
            reload();
          }}
        />
      ),
    });
    setQuery('review', null, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [width, split, selId]);

  const bulk = async () => {
    const ids = [...picked];
    if (!ids.length) return;
    const cond = pending.filter((r) => picked.has(r.id) && r.decision === 'approve_with_conditions').length;
    const ok = await confirmDialog({
      title: t(`Accept ${ids.length} ${ids.length === 1 ? 'draft' : 'drafts'} as written?`, `قبول ${num(ids.length)} من المسودات كما هي؟`),
      body: (
        <ul className="desk-confirm-list">
          <li>
            <Icon name="inbox" size={15} />
            {t('Each letter is queued in the outbox. Nothing is sent.', 'يُوضع كل خطاب في صندوق الصادر، ولن يُرسل شيء.')}
          </li>
          <li>
            <Icon name="scroll-text" size={15} />
            {t('Each acceptance is written to the Ledger under your name.', 'يُسجَّل كل قبول في السجل الموثّق باسمك.')}
          </li>
          {cond > 0 && (
            <li>
              <Icon name="signature" size={15} />
              {t(`${cond} ${cond === 1 ? 'is a conditional approval' : 'are conditional approvals'}; accepting signs them off in your name.`, `منها ${num(cond)} موافقة مشروطة، وقبولها يعني اعتمادها باسمك.`)}
            </li>
          )}
        </ul>
      ),
      confirm: t(`Accept ${ids.length}`, `قبول ${num(ids.length)}`),
    });
    if (!ok) return;
    setBulkBusy(true);
    try {
      const r = await api<{ accepted: string[]; skipped: { id: string; ref: string | null; reason: string }[] }>('reviews/bulk-accept', { body: { ids } });
      const skipped = r.skipped.length;
      toast(
        skipped
          ? t(`Accepted ${r.accepted.length}. ${skipped} skipped: ${r.skipped.map((x) => x.ref).join(', ')}.`, `قُبلت ${num(r.accepted.length)}، وتُخطّيت ${num(skipped)}: ${r.skipped.map((x) => x.ref).join('، ')}.`)
          : t(`Accepted ${r.accepted.length}. The letters are queued in the outbox; nothing was sent.`, `قُبلت ${num(r.accepted.length)}. الخطابات في صندوق الصادر، ولم يُرسل شيء.`),
        { tone: 'ok', action: { label: t('Outbox', 'الصادر'), onClick: () => navigate(`/desk/${view.desk.id}/deploy`) } },
      );
      setPicked(new Set());
      if (selId && r.accepted.includes(selId)) setQuery('review', null, true);
      reload();
    } catch (e) {
      toastError(e);
    } finally {
      setBulkBusy(false);
    }
  };

  const allPicked = decidable.length > 0 && shown.filter((r) => r.canDecide).every((r) => picked.has(r.id));
  const toggleAll = () => setPicked(allPicked ? new Set() : new Set(shown.filter((r) => r.canDecide).map((r) => r.id)));

  return (
    <div ref={ref} className={cx('desk-reviews', split && 'split')}>
      <div className="desk-reviews-main">
        {view.starters.length > 0 && (
          <div className="desk-starters">
            <div className="caps">
              <Icon name="sparkles" size={12} />
              {t('Sullam suggests', 'يقترح سُلّم')}
            </div>
            <div className="desk-starters-row">
              {view.starters.slice(0, 3).map((s, i) => (
                <StarterButton key={i} s={s} deskId={view.desk.id} />
              ))}
            </div>
          </div>
        )}

        <div className="desk-toolbar">
          <label className={cx('desk-checkall', !decidable.length && 'disabled')}>
            <input type="checkbox" className="desk-check" checked={allPicked} disabled={!decidable.length} onChange={toggleAll} aria-label={t('Select all you can decide', 'تحديد كل ما يمكنك البت فيه')} />
          </label>
          <Seg<Filter>
            value={filter}
            onChange={setFilter}
            options={[
              { id: 'all', label: `${t('All', 'الكل')} · ${num(pending.length)}` },
              { id: 'mine', label: `${t('Yours to decide', 'لقرارك')} · ${num(decidable.length)}` },
              ...(waiting.length ? [{ id: 'others' as Filter, label: `${t('Waiting on others', 'بانتظار غيرك')} · ${num(waiting.length)}` }] : []),
            ]}
          />
          <div className="grow" />
          {picked.size > 0 && (
            <>
              <button className="btn sm ghost" onClick={() => setPicked(new Set())}>
                {t('Clear', 'إلغاء التحديد')}
              </button>
              <button className="btn primary" onClick={bulk} disabled={bulkBusy}>
                {bulkBusy ? <Spinner /> : <Icon name="check-check" />}
                {t(`Accept ${picked.size}`, `قبول ${num(picked.size)}`)}
              </button>
            </>
          )}
        </div>

        {shown.length === 0 ? (
          <div className="card">
            <Empty icon="inbox" title={pending.length ? t('Nothing here for this filter', 'لا شيء ضمن هذا التصنيف') : t('No drafts waiting for review', 'لا توجد مسودات بانتظار المراجعة')}>
              {view.me.canRun && view.tasks.some((tk) => tk.hasSkill && tk.rung !== 'watch')
                ? t('Run a task above and Sullam will draft the next batch for review.', 'شغّل إحدى المهام أعلاه ليصوغ سُلّم الدفعة التالية للمراجعة.')
                : t('New drafts appear here as soon as Sullam prepares them.', 'تظهر المسودات الجديدة هنا فور إعدادها.')}
            </Empty>
          </div>
        ) : (
          <div className="card desk-rv-list" role="listbox" aria-label={t('Drafts waiting for review', 'مسودات بانتظار المراجعة')}>
            {shown.map((r) => (
              <ReviewRow
                key={r.id}
                r={r}
                title={title(r)}
                on={paneId === r.id}
                picked={picked.has(r.id)}
                onPick={(v) =>
                  setPicked((p) => {
                    const n = new Set(p);
                    if (v) n.add(r.id);
                    else n.delete(r.id);
                    return n;
                  })
                }
                onOpen={() => open(r.id)}
              />
            ))}
          </div>
        )}

        <DecidedList view={view} onOpen={open} paneId={paneId} />
      </div>

      {split && (
        <aside className="desk-pane" aria-label={t('Draft', 'المسودة')}>
          {paneId ? (
            <ReviewDetail key={paneId} id={paneId} lessons={view.lessons} onDecided={afterDecision} />
          ) : (
            <div className="card">
              <Empty icon="mouse-pointer-click" title={t('Choose a draft', 'اختر مسودة')}>
                {t('Its letter, sources and checks open here.', 'يظهر هنا خطابها ومصادرها ونتائج التحقق.')}
              </Empty>
            </div>
          )}
        </aside>
      )}
    </div>
  );
}

function SheetTitle({ r, title }: { r?: Review; title: string }) {
  const { t } = useI18n();
  return (
    <div className="desk-sheet-title">
      <span className="caps">{r?.status && r.status !== 'pending' ? t('Decided draft', 'مسودة تم البت فيها') : t('Draft for review', 'مسودة للمراجعة')}</span>
      <div className="row gap-4">
        {r?.ref && <span className="mono small">{r.ref}</span>}
        <b className="ellipsis" dir="auto">
          {title}
        </b>
      </div>
    </div>
  );
}

function ReviewRow({ r, title, on, picked, onPick, onOpen }: { r: Review; title: string; on: boolean; picked: boolean; onPick: (v: boolean) => void; onOpen: () => void }) {
  const { t, tx, date } = useI18n();
  const signOff = r.decision === 'approve_with_conditions';
  const m = r.meta || {};
  return (
    <div
      className={cx('desk-rv', on && 'on', !r.canDecide && 'blocked', picked && 'picked')}
      role="option"
      aria-selected={on}
      tabIndex={0}
      onClick={onOpen}
      onKeyDown={(e) => {
        if (e.key === 'Enter') onOpen();
        if (e.key === ' ' && r.canDecide) {
          e.preventDefault();
          onPick(!picked);
        }
      }}
    >
      <label className="desk-rv-check" onClick={(e) => e.stopPropagation()} title={r.canDecide ? t('Select', 'تحديد') : tx(r.blocked)}>
        {r.canDecide ? <input type="checkbox" className="desk-check" checked={picked} onChange={(e) => onPick(e.target.checked)} aria-label={t(`Select ${r.ref}`, `تحديد ${r.ref}`)} /> : <Icon name="lock" size={14} />}
      </label>
      <div className="grow desk-rv-body">
        <div className="desk-rv-top">
          <span className="mono desk-ref">{r.ref}</span>
          <span className="desk-rv-title" dir="auto">
            {title}
          </span>
        </div>
        <div className="desk-rv-meta">
          {r.kind === 'reply' ? (
            <>
              <span dir="auto">{m.citizen}</span>
              <span className="badge mono desk-lang">{m.lang === 'ar' ? 'ع' : 'EN'}</span>
              {m.channel && <span>{m.channel}</span>}
            </>
          ) : (
            <>
              <span dir="auto">{m.applicant}</span>
              {m.submitted_at && <span>{t(`Submitted ${date(m.submitted_at, { day: 'numeric', month: 'short' })}`, `قُدّم في ${date(m.submitted_at, { day: 'numeric', month: 'short' })}`)}</span>}
            </>
          )}
          {!r.canDecide && r.blocked && <span className="desk-rv-waiting">{t(`Waiting for ${r.assigneeName.en}`, `بانتظار ${r.assigneeName.ar}`)}</span>}
        </div>
        <div className="desk-rv-tags">
          {signOff && r.canDecide && (
            <Badge tone="attention" icon="signature">
              {t('Your sign-off', 'يحتاج اعتمادك')}
            </Badge>
          )}
          {m.applied?.length > 0 && !m.refreshed && (
            <Badge tone="accent" icon="lightbulb">
              {t('Lesson applied', 'طُبّق درس')}
            </Badge>
          )}
          {m.refreshed && (
            <Badge tone="accent" icon="refresh-cw">
              {t('Updated by a lesson', 'حدّثه درس')}
            </Badge>
          )}
          {r.shadow?.changed && (
            <Badge tone={r.shadow.regression ? 'danger' : 'info'} icon="eye">
              {r.shadow.regression ? t('Shadow: decision differs', 'الظل: القرار مختلف') : t('Shadow: letter differs', 'الظل: الخطاب مختلف')}
            </Badge>
          )}
          {m.escalate && (
            <Badge tone="info" icon="forward">
              {t('Refund: escalated', 'استرداد: أُحيل')}
            </Badge>
          )}
        </div>
      </div>
      <div className="desk-rv-end">
        <DecisionBadge decision={r.decision} />
        <RelTime at={r.created_at} className="tiny muted" />
      </div>
    </div>
  );
}

function DecidedList({ view, onOpen, paneId }: { view: DeskView; onOpen: (id: string) => void; paneId: string | null }) {
  const { t, tx } = useI18n();
  const title = useReviewTitle();
  const [more, setMore] = useState(false);
  const list = more ? view.decided : view.decided.slice(0, 8);
  if (!view.decided.length) return null;
  return (
    <section className="desk-decided">
      <div className="section-title">
        <h2>{t('Recently decided', 'تم البت فيها مؤخرًا')}</h2>
        <span className="caps">{t('Letters wait in the outbox', 'الخطابات في صندوق الصادر')}</span>
      </div>
      <div className="card desk-rv-list">
        {list.map((r) => (
          <button key={r.id} type="button" className={cx('desk-done', paneId === r.id && 'on')} onClick={() => onOpen(r.id)}>
            <ReviewStatusBadge status={r.status} />
            <span className="mono desk-ref">{r.ref}</span>
            <span className="grow ellipsis" dir="auto">
              {title(r)}
            </span>
            {r.note && (
              <span className="desk-done-note ellipsis" dir="auto" title={r.note}>
                “{r.note}”
              </span>
            )}
            <span className="tiny muted nowrap">
              {r.decidedByName ? tx(r.decidedByName) : ''} · <RelTime at={r.decided_at} />
            </span>
          </button>
        ))}
      </div>
      {view.decided.length > 8 && (
        <button className="btn sm ghost mt-8" onClick={() => setMore((m) => !m)}>
          {more ? t('Show fewer', 'عرض أقل') : t(`Show all ${view.decided.length}`, `عرض الكل (${view.decided.length})`)}
        </button>
      )}
    </section>
  );
}

// ---- the draft itself -------------------------------------------------------------------------
const REJECT_REASONS: Bi[] = [
  { en: 'The fee is wrong', ar: 'الرسوم غير صحيحة' },
  { en: 'Wrong policy section cited', ar: 'البند المستشهد به غير صحيح' },
  { en: 'A document is still missing', ar: 'ما زال أحد المستندات ناقصًا' },
  { en: 'The decision does not fit this case', ar: 'القرار لا يناسب هذه الحالة' },
];

/** Policy section numbers in a letter, so the cited ones stand out (versions and amounts are skipped). */
function LetterText({ text, sections }: { text: string; sections: Set<string> }) {
  const parts = text.split(/(\d{1,2}\.\d{1,2}(?:\([a-z]\))?)/g);
  return (
    <>
      {parts.map((p, i) => {
        if (i % 2 === 0) return p;
        const prev = parts[i - 1] || '';
        const isVersion = /(v|version\s|الإصدار\s|[\d,])$/i.test(prev);
        const sec = p.replace(/\(.\)$/, '');
        return !isVersion && sections.has(sec) ? (
          <mark key={i} className="desk-cite-mark">
            {p}
          </mark>
        ) : (
          p
        );
      })}
    </>
  );
}

export function ReviewDetail({ id, lessons, onDecided }: { id: string; lessons?: Lesson[]; onDecided: (id: string) => void }) {
  const { t, tx, lang, date, num } = useI18n();
  const { me } = useSession();
  const s = useApi<ReviewDetailData>(`reviews/${encodeURIComponent(id)}`, [id]);
  const [boxRef, boxW] = useWidth<HTMLDivElement>();
  const wide = boxW >= 620;
  const [mode, setMode] = useState<'view' | 'edit' | 'reject'>('view');
  const [show, setShow] = useState<'both' | 'en' | 'ar' | null>(null);
  const [en, setEn] = useState('');
  const [ar, setAr] = useState('');
  const [note, setNote] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState<string | null>(null);

  // A lesson going live can rewrite a waiting draft; keep the open one current.
  useEvents(['global'], (ev) => {
    if (ev.type === 'desk.changed' && mode === 'view' && (!ev.data?.deskId || ev.data.deskId === s.data?.desk.id)) s.reload(true);
  });

  if (!s.data) return <div ref={boxRef}>{s.error ? <ErrorNote error={s.error} onRetry={() => s.reload()} /> : <Loading lines={6} />}</div>;
  const r = s.data.review;
  const rec = s.data.record;
  const m = r.meta || {};
  const decided = r.status !== 'pending';
  const hasEn = !!r.letter_en;
  const hasAr = !!r.letter_ar;
  const both = hasEn && hasAr;
  const view = show && (show !== 'both' || wide) ? show : both ? (wide ? 'both' : lang) : hasAr ? 'ar' : 'en';
  const finalEn = r.status === 'edited' ? r.edited_en || r.letter_en : r.letter_en;
  const finalAr = r.status === 'edited' ? r.edited_ar || r.letter_ar : r.letter_ar;
  const sections = new Set<string>([...(m.sections || []), ...(r.checks || []).map((c) => c.section).filter(Boolean)] as string[]);
  const signOff = r.decision === 'approve_with_conditions';
  const lessonText = (key: string) => {
    const l = lessons?.find((x) => x.key === key);
    return l ? tx(l.text) : key;
  };

  const act = async (what: 'accept' | 'edit' | 'reject') => {
    setBusy(what);
    try {
      if (what === 'accept') {
        await api(`reviews/${r.id}/accept`, { body: {} });
        toast(
          signOff
            ? t(`Signed off ${r.ref}. The letter is queued in the outbox with your name; nothing was sent.`, `اعتُمد ${r.ref}. الخطاب في صندوق الصادر باسمك، ولم يُرسل شيء.`)
            : t(`Accepted ${r.ref}. The letter is queued in the outbox; nothing was sent.`, `قُبل ${r.ref}. الخطاب في صندوق الصادر، ولم يُرسل شيء.`),
          { tone: 'ok' },
        );
      } else if (what === 'edit') {
        const res = await api<ReviewDetailData>(`reviews/${r.id}/edit`, { body: { letter_en: hasEn ? en : undefined, letter_ar: hasAr ? ar : undefined, note: note.trim() || undefined } });
        const sig = res.signal;
        const lesson = res.lesson;
        const noted = sig?.pattern && sig.pattern !== 'wording' ? t(` Sullam noted the edit: ${patternText(sig.pattern, 'en')}.`, ` سجّل سُلّم التعديل: ${patternText(sig.pattern, 'ar')}.`) : '';
        toast(t(`Edited and accepted ${r.ref}. The letter is queued in the outbox.`, `عُدّل ${r.ref} وقُبل. الخطاب في صندوق الصادر.`) + noted, {
          tone: 'ok',
          ms: lesson ? 9000 : undefined,
          action: lesson ? { label: t('See the lesson', 'عرض الدرس'), onClick: () => navigate(`/desk/${r.desk_id}/train?lesson=${lesson.id}`) } : undefined,
        });
        if (lesson) toast(t(`This edit matches earlier ones. Lesson ${lesson.id}: ${lesson.text.en}`, `هذا التعديل يطابق تعديلات سابقة. الدرس ${lesson.id}: ${lesson.text.ar}`), { ms: 9000 });
      } else {
        await api(`reviews/${r.id}/reject`, { body: { note: reason.trim() } });
        toast(t(`Rejected ${r.ref}. Your reason is kept so Sullam can learn from it.`, `رُفض ${r.ref}. حُفظ السبب ليتعلّم منه سُلّم.`), { tone: 'ok' });
      }
      setMode('view');
      onDecided(r.id);
    } catch (e) {
      toastError(e);
      s.reload(true);
    } finally {
      setBusy(null);
    }
  };

  const startEdit = () => {
    setEn(r.letter_en || '');
    setAr(r.letter_ar || '');
    setNote('');
    setMode('edit');
  };
  const editChanged = (hasEn && en !== (r.letter_en || '')) || (hasAr && ar !== (r.letter_ar || ''));

  const letter = (lng: 'en' | 'ar', text: string | null) =>
    text ? (
      <div className="desk-letter-col" key={lng}>
        <div className="desk-letter-lang caps">{lng === 'en' ? t('English', 'الإنجليزية') : t('Arabic', 'العربية')}</div>
        {mode === 'edit' && !decided ? (
          <textarea className="textarea desk-letter-edit" dir={lng === 'ar' ? 'rtl' : 'ltr'} lang={lng} value={lng === 'en' ? en : ar} onChange={(e) => (lng === 'en' ? setEn(e.target.value) : setAr(e.target.value))} rows={16} aria-label={lng === 'en' ? t('English letter', 'الخطاب بالإنجليزية') : t('Arabic letter', 'الخطاب بالعربية')} />
        ) : (
          <div className="desk-letter" dir={lng === 'ar' ? 'rtl' : 'ltr'} lang={lng}>
            <LetterText text={text} sections={sections} />
          </div>
        )}
      </div>
    ) : null;

  return (
    <div ref={boxRef} className="desk-detail">
      <header className="desk-detail-head">
        <div className="grow">
          <div className="row wrap gap-4">
            <span className="mono desk-ref">{r.ref}</span>
            {decided ? <ReviewStatusBadge status={r.status} /> : <DecisionBadge decision={r.decision} />}
            {decided && <DecisionBadge decision={r.decision} />}
          </div>
          <h2 className="desk-detail-title" dir="auto">
            {r.kind === 'reply' ? m.subject || r.head : (lang === 'ar' && m.business_ar) || m.business || r.ref}
          </h2>
          {r.kind === 'decision' && (r.head || r.head_ar) && <p className="desk-detail-head-line">{lang === 'ar' ? r.head_ar || r.head : r.head}</p>}
        </div>
      </header>

      {r.blocked && !decided && (
        <div className="desk-banner lock">
          <Icon name="lock" />
          <div>
            <b>{t('You can read this draft but not decide it.', 'يمكنك قراءة هذه المسودة دون البت فيها.')}</b>
            <div className="small">{tx(r.blocked)}</div>
          </div>
        </div>
      )}

      {decided && (
        <div className={cx('desk-banner', r.status === 'rejected' ? 'danger' : 'ok')}>
          <Icon name={r.status === 'rejected' ? 'circle-x' : 'circle-check'} />
          <div>
            <b>
              {r.status === 'rejected'
                ? t(`Rejected by ${r.decidedByName?.en || ''}`, `رفضها ${r.decidedByName?.ar || ''}`)
                : r.status === 'edited'
                  ? t(`Edited and accepted by ${r.decidedByName?.en || ''}`, `عدّلها وقبلها ${r.decidedByName?.ar || ''}`)
                  : t(`Accepted by ${r.decidedByName?.en || ''}`, `قبلها ${r.decidedByName?.ar || ''}`)}{' '}
              · <RelTime at={r.decided_at} />
            </b>
            {r.note && (
              <div className="small" dir="auto">
                “{r.note}”
              </div>
            )}
            {r.status !== 'rejected' && <div className="small">{t('The letter is queued in the outbox. Nothing was sent.', 'الخطاب في صندوق الصادر، ولم يُرسل شيء.')}</div>}
          </div>
        </div>
      )}

      {!decided && r.shadow && (
        <div className={cx('desk-banner', r.shadow.regression ? 'danger' : 'info')}>
          <Icon name="eye" />
          <div className="grow">
            <b>
              {r.shadow.changed
                ? r.shadow.regression
                  ? t('A lesson in shadow would change this decision.', 'سيغيّر درس في وضع الظل هذا القرار.')
                  : t('A lesson in shadow would change this letter.', 'سيغيّر درس في وضع الظل هذا الخطاب.')
                : t('A lesson in shadow agrees with this draft.', 'يتفق درس في وضع الظل مع هذه المسودة.')}
            </b>
            <div className="small">{t(`${lessonText(r.shadow.key)}. Shadow lessons change nothing until they go live.`, `${lessonText(r.shadow.key)}. لا تغيّر دروس الظل شيئًا قبل تفعيلها.`)}</div>
            {r.shadow.changed && <DiffView diff={lang === 'ar' && r.shadow.letter_ar ? lineDiff(r.letter_ar, r.shadow.letter_ar) : lineDiff(r.letter_en, r.shadow.letter_en)} />}
          </div>
        </div>
      )}

      {!decided && m.refreshed && (
        <details className="desk-banner accent">
          <summary>
            <Icon name="refresh-cw" />
            <span>
              <b>{t('Updated when a lesson went live', 'حُدّثت عند تفعيل درس')}</b> · <RelTime at={m.refreshed.at} />
              <span className="small muted"> {t('Show what changed', 'عرض التغييرات')}</span>
            </span>
          </summary>
          <DiffView diff={lineDiff(m.refreshed.before, r.letter_en)} />
        </details>
      )}

      <div className={cx('desk-detail-grid', wide && 'wide')}>
        <dl className="kv desk-facts">
          {r.kind === 'reply' ? (
            <>
              <dt>{t('From', 'من')}</dt>
              <dd dir="auto">{m.citizen}</dd>
              <dt>{t('Channel', 'القناة')}</dt>
              <dd>{m.channel || '—'}</dd>
              <dt>{t('Language', 'اللغة')}</dt>
              <dd>{m.lang === 'ar' ? t('Arabic', 'العربية') : t('English', 'الإنجليزية')}</dd>
            </>
          ) : (
            <>
              <dt>{t('Applicant', 'مقدّم الطلب')}</dt>
              <dd dir="auto">{m.applicant || '—'}</dd>
              <dt>{t('Submitted', 'تاريخ التقديم')}</dt>
              <dd>{date(m.submitted_at)}</dd>
              {m.fee && (
                <>
                  <dt>{t('Fee', 'الرسوم')}</dt>
                  <dd>{tx(m.fee)}</dd>
                </>
              )}
            </>
          )}
          <dt>{t('Decided by', 'يبت فيها')}</dt>
          <dd>{tx(r.assigneeName)}</dd>
          <dt>{t('Drafted', 'الصياغة')}</dt>
          <dd>
            {r.createdByName ? t(`For ${r.createdByName.en}`, `لصالح ${r.createdByName.ar}`) : ''} · <RelTime at={r.created_at} />
            {m.via && <div className="tiny muted">{t(`Written by: ${m.via}`, `الكاتب: ${m.via}`)}</div>}
          </dd>
          {(rec || r.job_id) && (
            <>
              <dt>{t('Open', 'فتح')}</dt>
              <dd className="row wrap gap-4">
                {rec && (
                  <a className="btn sm" href={`#/record/${rec.id}`}>
                    <Icon name="file-text" />
                    {t('Record', 'السجل')}
                  </a>
                )}
                {r.job_id && (
                  <button className="btn sm" onClick={() => openJob(r.job_id)}>
                    <Icon name="list-tree" />
                    {t('How it was drafted', 'خطوات الصياغة')}
                  </button>
                )}
              </dd>
            </>
          )}
        </dl>

        {!!r.checks?.length && (
          <div className="desk-checks">
            <div className="caps">{t('Checks against policy', 'التحقق وفق السياسة')}</div>
            <ul>
              {r.checks.map((c) => (
                <li key={c.id} className={c.ok ? 'ok' : 'bad'}>
                  <Icon name={c.ok ? 'check' : 'x'} size={14} />
                  <span className="grow">{tx(c.label)}</span>
                  {c.section && <span className="badge mono" dir="ltr">§{c.section}</span>}
                </li>
              ))}
            </ul>
            {m.applied?.length > 0 && (
              <p className="tiny desk-applied">
                <Icon name="lightbulb" size={12} />
                {t('Lesson applied: ', 'درس مطبّق: ')}
                {m.applied.map(lessonText).join(' · ')}
              </p>
            )}
          </div>
        )}
      </div>

      {r.kind === 'reply' && m.question && (
        <blockquote className="desk-question" dir="auto">
          {m.question}
        </blockquote>
      )}

      <BiList title={t('Conditions in the letter', 'الشروط الواردة في الخطاب')} items={m.conditions} icon="list-checks" />
      <BiList title={t('Information requested', 'المعلومات المطلوبة')} items={m.missing} icon="file-question" />
      <BiList title={t('Reasons', 'الأسباب')} items={m.reasons} icon="circle-alert" />

      <section className="desk-letter-wrap">
        <div className="desk-sub-head">
          <h3>
            {decided ? t('Final letter', 'الخطاب النهائي') : mode === 'edit' ? t('Edit the letter', 'تعديل الخطاب') : r.kind === 'reply' ? t('Drafted reply', 'الرد المقترح') : t('Drafted letter', 'الخطاب المقترح')}
          </h3>
          {both && mode !== 'edit' && (
            <Seg
              value={view}
              onChange={(x) => setShow(x)}
              options={[...(wide ? [{ id: 'both' as const, label: t('Side by side', 'جنبًا إلى جنب'), icon: 'columns-2' }] : []), { id: 'en' as const, label: 'English' }, { id: 'ar' as const, label: 'العربية' }]}
            />
          )}
        </div>
        <div className={cx('desk-letters', (view === 'both' || mode === 'edit') && both && wide && 'two')}>
          {mode === 'edit'
            ? [letter('en', r.letter_en), letter('ar', r.letter_ar)]
            : view === 'both'
              ? [letter('en', finalEn), letter('ar', finalAr)]
              : view === 'ar'
                ? letter('ar', finalAr)
                : letter('en', finalEn)}
        </div>
        {r.status === 'edited' && (
          <details className="desk-changes">
            <summary>{t('What the reviewer changed', 'ما عدّله المراجع')}</summary>
            <DiffView diff={lineDiff(r.letter_en, r.edited_en || r.letter_en)} />
            {r.edited_ar && <DiffView diff={lineDiff(r.letter_ar, r.edited_ar)} />}
          </details>
        )}
      </section>

      <section>
        <div className="desk-sub-head">
          <h3>{t('Sources', 'المصادر')}</h3>
          <span className="tiny muted">{t('Opens the full document at the exact passage', 'يفتح المستند كاملًا عند الفقرة نفسها')}</span>
        </div>
        <Sources sources={r.sources} />
      </section>

      {!decided && r.canDecide && (
        <div className="desk-actions">
          {mode === 'view' && (
            <>
              <button className="btn primary" onClick={() => act('accept')} disabled={!!busy}>
                {busy === 'accept' ? <Spinner /> : <Icon name={signOff ? 'signature' : 'check'} />}
                {signOff ? t('Sign off and accept', 'اعتماد وقبول') : t('Accept', 'قبول')}
              </button>
              <button className="btn" onClick={startEdit} disabled={!!busy}>
                <Icon name="pencil-line" />
                {t('Edit', 'تعديل')}
              </button>
              <div className="grow" />
              <button className="btn danger" onClick={() => setMode('reject')} disabled={!!busy}>
                <Icon name="x" />
                {t('Reject', 'رفض')}
              </button>
            </>
          )}
          {mode === 'edit' && (
            <div className="col grow">
              <input className="input" value={note} onChange={(e) => setNote(e.target.value)} placeholder={t('What did you change? (optional, helps Sullam learn)', 'ما الذي عدّلته؟ (اختياري، يساعد سُلّم على التعلّم)')} dir="auto" />
              <div className="row wrap">
                <button className="btn primary" onClick={() => act('edit')} disabled={!!busy || !editChanged}>
                  {busy === 'edit' ? <Spinner /> : <Icon name="check" />}
                  {t('Save edit and accept', 'حفظ التعديل والقبول')}
                </button>
                <button className="btn ghost" onClick={() => setMode('view')} disabled={!!busy}>
                  {t('Cancel', 'إلغاء')}
                </button>
                <span className="tiny muted grow">{editChanged ? t('Your edit becomes a signal Sullam learns from.', 'يصبح تعديلك إشارة يتعلّم منها سُلّم.') : t('Change the text to save an edit.', 'غيّر النص لحفظ التعديل.')}</span>
              </div>
            </div>
          )}
          {mode === 'reject' && (
            <div className="col grow">
              <label className="label" htmlFor={`rj-${r.id}`}>
                {t('Why reject this draft? Sullam learns from the reason.', 'لماذا ترفض هذه المسودة؟ يتعلّم سُلّم من السبب.')}
              </label>
              <div className="desk-chips">
                {REJECT_REASONS.map((x) => (
                  <button key={x.en} type="button" className="desk-chip" onClick={() => setReason(tx(x))}>
                    {tx(x)}
                  </button>
                ))}
              </div>
              <textarea id={`rj-${r.id}`} className="textarea" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} dir="auto" autoFocus />
              <div className="row wrap">
                <button className="btn danger solid" onClick={() => act('reject')} disabled={!!busy || !reason.trim()}>
                  {busy === 'reject' ? <Spinner /> : <Icon name="x" />}
                  {t('Reject draft', 'رفض المسودة')}
                </button>
                <button className="btn ghost" onClick={() => setMode('view')} disabled={!!busy}>
                  {t('Cancel', 'إلغاء')}
                </button>
              </div>
            </div>
          )}
        </div>
      )}
      {!decided && !r.canDecide && me?.user && (
        <p className="tiny muted desk-read-only">
          <Icon name="eye" size={12} />
          {t(`Only ${r.assigneeName.en} can decide this draft.`, `لا يبت في هذه المسودة إلا ${r.assigneeName.ar}.`)} {num(r.checks?.filter((c) => c.ok).length || 0)}/{num(r.checks?.length || 0)} {t('checks passed.', 'من نتائج التحقق ناجحة.')}
        </p>
      )}
    </div>
  );
}

function BiList({ title, items, icon }: { title: ReactNode; items?: Bi[]; icon: string }) {
  const { tx } = useI18n();
  if (!items?.length) return null;
  return (
    <section className="desk-bilist">
      <div className="caps">
        <Icon name={icon} size={12} />
        {title}
      </div>
      <ol>
        {items.map((x, i) => (
          <li key={i}>{tx(x)}</li>
        ))}
      </ol>
    </section>
  );
}
