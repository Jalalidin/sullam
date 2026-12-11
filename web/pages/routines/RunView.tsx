// One run, step by step (dry runs, live runs and history), and the run-history drawer.
import { useEffect, useRef, useState } from 'react';
import { api, useApi, useEvents } from '../../lib/api.ts';
import { useI18n, textLang } from '../../lib/i18n.tsx';
import { Link } from '../../lib/router.tsx';
import { scrollBehavior } from '../../lib/viewport.ts';
import { openJob } from '../../shell/panel.ts';
import { Empty, Icon, Loading, LoadError, RelTime, Seg, cx, openSheet, toast, toastError } from '../../ui/index.tsx';
import { Markdown } from '../../ui/markdown.tsx';
import { SignoffCard } from './Signoff.tsx';
import { RunBadge, STEP_STATUS, STEP_TEXT, useRunCause, type Bi, type RunView, type StepResult } from './shared.tsx';

/** A drafted letter or message: subject, recipient and the body in either language. */
function Preview({ p }: { p: NonNullable<StepResult['preview']> }) {
  const { t, lang } = useI18n();
  // A one-language text (a model digest) is stored in both slots; offer the switch only when they differ.
  const hasAr = !!p.body_ar && p.body_ar !== p.body;
  const [l, setL] = useState<'en' | 'ar'>(lang === 'ar' && hasAr ? 'ar' : 'en');
  const [open, setOpen] = useState(false);
  const body = l === 'ar' && hasAr ? p.body_ar! : p.body || '';
  // An answer with a table is shown as one; letters and messages stay exactly as written.
  const rich = /^\s*\|.*\|\s*$/m.test(body);
  return (
    <div className="rt-preview">
      {(p.subject || p.to || hasAr) && (
        <div className="rt-preview-head">
          <Icon name="mail" size={14} />
          <div className="grow">
            {p.subject && <div className="rt-preview-subj">{p.subject}</div>}
            {p.to && (
              <div className="tiny muted">
                {t('To', 'إلى')} <span className="rt-ltr">{p.to}</span>
              </div>
            )}
          </div>
          {hasAr && (
            <Seg
              className="rt-seg-xs"
              value={l}
              onChange={setL}
              options={[
                { id: 'en', label: 'EN' },
                { id: 'ar', label: 'ع' },
              ]}
            />
          )}
        </div>
      )}
      {body && (
        <>
          {rich ? (
            <div className={cx('rt-preview-body rich', !open && 'clamp')}>
              <Markdown text={body} />
            </div>
          ) : (
            <div className={cx('rt-preview-body', !open && 'clamp')} {...textLang(body)}>
              {body}
            </div>
          )}
          <button type="button" className="rt-linkbtn tiny" onClick={() => setOpen(!open)}>
            {open ? t('Show less', 'عرض أقل') : t('Show the whole text', 'عرض النص كاملًا')}
          </button>
        </>
      )}
    </div>
  );
}

function StepRow({ s, index }: { s: StepResult; index: number }) {
  const { t, tx, duration } = useI18n();
  const st = STEP_STATUS[s.status] || STEP_STATUS.done;
  return (
    <li className={cx('rt-res-step', st.cls)} style={{ animationDelay: `${Math.min(index, 6) * 30}ms` }}>
      <span className={cx('rt-res-dot', st.cls)} title={t(st.en, st.ar)}>
        <Icon name={st.icon} size={13} />
      </span>
      <div className="grow">
        <div className="rt-res-top">
          <span className="rt-res-type">
            <Icon name={STEP_TEXT[s.type]?.icon || 'circle'} size={13} />
            {t(STEP_TEXT[s.type]?.en || s.type, STEP_TEXT[s.type]?.ar)}
          </span>
          <span className="rt-res-status">{t(st.en, st.ar)}</span>
          {s.ms > 0 && <span className="tiny muted rt-ltr">{s.ms < 1000 ? `${s.ms} ms` : s.ms < 60_000 ? `${(s.ms / 1000).toFixed(1)} s` : duration(s.ms)}</span>}
        </div>
        <div className="rt-res-sum">{tx(s.summary)}</div>
        {s.detail && <div className="small subtle rt-res-detail">{tx(s.detail)}</div>}
        {s.preview && (s.preview.body || s.preview.subject) && <Preview p={s.preview} />}
        {s.data?.jobId && (
          <button type="button" className="rt-linkbtn tiny" onClick={() => openJob(s.data.jobId)}>
            <Icon name="square-arrow-out-up-right" size={12} className="flip-rtl" />
            {t('Open the Sullam job', 'فتح مهمة سُلّم')}
          </button>
        )}
      </div>
    </li>
  );
}

/**
 * The check, then each step. reveal=true shows steps one at a time (dry runs), so people can follow
 * what the routine would do. upcoming lists the steps still ahead of a waiting run.
 */
export function RunSteps({ run, reveal, upcoming }: { run: RunView; reveal?: boolean; upcoming?: Bi[] }) {
  const { t, tx, date } = useI18n();
  const total = run.steps.length;
  const [shown, setShown] = useState(reveal ? 0 : total);
  const seen = useRef(run.id);
  useEffect(() => {
    if (!reveal) {
      setShown(total);
      return;
    }
    if (seen.current !== run.id) {
      seen.current = run.id;
      setShown(0);
    }
    const i = setInterval(() => setShown((n) => (n >= total ? n : n + 1)), 360);
    return () => clearInterval(i);
  }, [reveal, total, run.id]);
  const done = shown >= total;
  const later = run.status === 'waiting' || run.status === 'running' ? (upcoming || []).slice(run.steps.length) : [];
  return (
    <div className="rt-res">
      {run.record?.hidden && <p className="small muted">{t('This run touched a record you cannot open, so its details are hidden.', 'تعامل هذا التشغيل مع سجل لا تملك صلاحية فتحه، لذا أُخفيت تفاصيله.')}</p>}
      {run.check && run.check.items.length > 0 && (
        <div className={cx('rt-res-check', run.check.passed ? 'ok' : 'no')}>
          <div className="rt-res-check-head">
            <Icon name={run.check.passed ? 'list-checks' : 'list-x'} size={15} />
            <b>{run.check.passed ? t('The check passed', 'تحقّقت الشروط') : t('The check did not pass, so nothing else ran', 'لم تتحقق الشروط، فلم تُنفَّذ أي خطوة أخرى')}</b>
          </div>
          <ul>
            {run.check.items.map((c, i) => (
              <li key={i} className={c.ok ? 'ok' : 'no'}>
                <Icon name={c.ok ? 'check' : 'x'} size={13} />
                <span className="grow">{tx(c.text)}</span>
                <span className="tiny muted">
                  {t('now', 'حاليًا')}: {tx(c.actual)}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {total > 0 && (
        <ol className="rt-res-steps">
          {run.steps.slice(0, shown).map((s, i) => (
            <StepRow key={`${s.index}-${i}`} s={s} index={reveal ? 0 : i} />
          ))}
          {!done && (
            <li className="rt-res-step pending">
              <span className="rt-res-dot">
                <span className="spinner rt-mini-spin" />
              </span>
              <span className="small muted">{t('Working out the next step…', 'جارٍ تحديد الخطوة التالية…')}</span>
            </li>
          )}
          {done &&
            later.map((s, i) => (
              <li key={`u${i}`} className="rt-res-step later">
                <span className="rt-res-dot skip">
                  <Icon name="circle-dashed" size={13} />
                </span>
                <div className="grow">
                  <div className="rt-res-top">
                    <span className="rt-res-status">{i === 0 && run.resume_at ? t(`Next, on ${date(run.resume_at, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}`, `التالي، في ${date(run.resume_at, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}`) : t('Later', 'لاحقًا')}</span>
                  </div>
                  <div className="rt-res-sum muted">{tx(s)}</div>
                </div>
              </li>
            ))}
        </ol>
      )}
      {done && run.error && (
        <div className="rt-res-error">
          <Icon name="triangle-alert" size={15} />
          <span>{tx(run.error)}</span>
        </div>
      )}
    </div>
  );
}

/** A compact header for a run: status, record, cause and time. */
/** listed: false for a workflow with no list, so a run without a record shows no "Whole list" label. */
export function RunLine({ run, compact, listed = true }: { run: RunView; compact?: boolean; listed?: boolean }) {
  const { t, duration } = useI18n();
  const cause = useRunCause();
  return (
    <div className={cx('rt-run-line', compact && 'compact')}>
      <RunBadge run={run} />
      {run.mode === 'dry' && <span className="rt-dry-tag">{t('Dry run', 'تجريبي')}</span>}
      {run.record ? <span className="rt-run-rec">{run.record.hidden ? '•••' : run.record.title}</span> : listed && <span className="rt-run-rec whole">{t('Whole list', 'القائمة كاملة')}</span>}
      {!compact && <span className="tiny muted rt-run-cause">{cause(run)}</span>}
      <span className="grow" />
      <span className="tiny muted rt-run-when">
        <RelTime at={run.started_at} />
        {run.finished_at && ` · ${duration(new Date(run.finished_at).getTime() - new Date(run.started_at).getTime())}`}
      </span>
    </div>
  );
}

// ---- history drawer -----------------------------------------------------------------------------
function History({ routineId, focus, canEdit, upcoming }: { routineId: string; focus?: string; canEdit: boolean; upcoming?: Bi[] }) {
  const { t } = useI18n();
  const [mode, setMode] = useState<'all' | 'live' | 'dry'>('all');
  const [showNa, setShowNa] = useState(false);
  const [open, setOpen] = useState<string | null>(focus || null);
  const s = useApi<{ runs: RunView[] }>(`routines/${routineId}/runs?limit=60${mode === 'all' ? '' : `&mode=${mode}`}`, [mode]);
  useEvents([`routine:${routineId}`], (ev) => {
    if (ev.type === 'run.finished' || ev.type === 'run.waiting' || ev.type === 'run.started' || ev.type === 'step.finished') s.reload(true);
  });
  useEffect(() => {
    if (!focus || !s.data) return;
    const run = s.data.runs.find((r) => r.id === focus);
    if (run?.notApplicable) setShowNa(true);
    setTimeout(() => document.getElementById(`run-${focus}`)?.scrollIntoView({ block: 'nearest', behavior: scrollBehavior() }), 60);
  }, [focus, !!s.data]);
  const runs = s.data?.runs || [];
  const na = runs.filter((r) => r.notApplicable).length;
  const list = runs.filter((r) => showNa || !r.notApplicable || r.id === focus);
  const skip = async (r: RunView) => {
    try {
      await api(`routines/runs/${r.id}/skip-wait`, { method: 'POST' });
      toast(t('The wait was skipped; the workflow carries on now.', 'تُخطّي الانتظار، ويتابع سير العمل الآن.'), { tone: 'ok' });
      s.reload(true);
    } catch (e) {
      toastError(e);
    }
  };
  return (
    <div className="rt-history">
      <div className="rt-history-bar">
        <Seg
          value={mode}
          onChange={setMode}
          options={[
            { id: 'all', label: t('All', 'الكل') },
            { id: 'live', label: t('Live', 'فعلي') },
            { id: 'dry', label: t('Dry runs', 'تجريبي') },
          ]}
        />
        {na > 0 && (
          <label className="rt-check-label small">
            <input type="checkbox" className="check" checked={showNa} onChange={(e) => setShowNa(e.target.checked)} />
            {t(`Show ${na} that did not apply`, `عرض ${na} لم ينطبق عليها`)}
          </label>
        )}
      </div>
      {s.error && !s.data ? <LoadError error={s.error} onRetry={s.reload} /> : s.loading && !s.data && <Loading lines={5} />}
      {s.data && list.length === 0 && (
        <Empty icon="history" title={t('No runs yet', 'لا توجد عمليات تشغيل بعد')}>
          {na > 0 ? t('Every recent record was checked and none matched.', 'فُحصت كل السجلات الأخيرة ولم يطابق أيٌّ منها.') : t('Runs appear here as soon as the workflow starts.', 'تظهر عمليات التشغيل هنا فور بدء سير العمل.')}
        </Empty>
      )}
      <ul className="rt-history-list">
        {list.map((r) => {
          const isOpen = open === r.id;
          return (
            <li key={r.id} id={`run-${r.id}`} className={cx('rt-history-item', isOpen && 'open', r.id === focus && 'focus')}>
              <button type="button" className="rt-history-head" onClick={() => setOpen(isOpen ? null : r.id)} aria-expanded={isOpen}>
                <RunLine run={r} />
                <Icon name="chevron-down" size={15} className="rt-chev" />
              </button>
              {isOpen && (
                <div className="rt-history-body rise">
                  {r.approval && <SignoffCard v={r.approval} compact onDone={() => s.reload(true)} />}
                  <RunSteps run={r} upcoming={upcoming} />
                  <div className="row wrap rt-history-actions">
                    {r.record?.id && (
                      <Link to={`/record/${r.record.id}`} className="btn sm ghost">
                        <Icon name="file-text" />
                        {t('Open the record', 'فتح السجل')}
                      </Link>
                    )}
                    {r.status === 'waiting' && canEdit && !r.approval && (
                      <button type="button" className="btn sm" onClick={() => skip(r)}>
                        <Icon name="fast-forward" className="flip-rtl" />
                        {t('Skip the wait', 'تخطّي الانتظار')}
                      </button>
                    )}
                    <span className="grow" />
                    <span className="tiny muted rt-ltr">
                      {t('Version', 'الإصدار')} {r.version}
                    </span>
                  </div>
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export function openRunHistory(o: { routineId: string; title: string; focus?: string; canEdit: boolean; upcoming?: Bi[]; t: (en: string, ar?: string) => string }) {
  openSheet({
    width: 620,
    title: (
      <div>
        <div className="caps">{o.t('Run history', 'سجل التشغيل')}</div>
        <div className="rt-sheet-title">{o.title}</div>
      </div>
    ),
    render: () => <History routineId={o.routineId} focus={o.focus} canEdit={o.canEdit} upcoming={o.upcoming} />,
  });
}
