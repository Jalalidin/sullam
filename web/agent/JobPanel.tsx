// Live job panel (right column): what the agent planned, every step it took, anything waiting
// on a person, the sources it used and a proof-of-work export. A Stop control is always visible
// while the job runs.
import { errorText } from '../lib/errors.ts';
import './agent.css';
import { useState } from 'react';
import { useApi } from '../lib/api.ts';
import { useI18n } from '../lib/i18n.tsx';
import { Link } from '../lib/router.tsx';
import { askKey, closeJob } from '../shell/panel.ts';
import { cx, Icon, Tabs, Loading, ErrorNote, Elapsed, Markdown, CopyButton, Spinner, confirmDialog, toastError } from '../ui/index.tsx';
import { useJob, isActive, stopJob } from './useJob.ts';
import { BrowserView } from './BrowserView.tsx';
import { ApprovalCard, CitationList, JobFacts, JobStatusBadge, PlanList, QuestionCard, StepLog, openCitations } from './parts.tsx';

/**
 * `embedded`: shown inside the side panel, whose own header has the close button.
 * `asksInChat`: the waiting cards (by askKey) that the chat beside the panel already shows. For those the
 * panel says so in one line instead of showing the same card a second time. Left out, every card is shown here.
 */
export function JobPanel({ jobId, embedded, asksInChat }: { jobId: string; embedded?: boolean; asksInChat?: ReadonlySet<string> }) {
  const { t, num, rel } = useI18n();
  const { data, error, loading, reload } = useJob(jobId);
  const [tab, setTab] = useState('work');
  const [stopping, setStopping] = useState(false);

  const job = data?.job;
  const active = isActive(job?.status);
  const waiting = [...(data?.approvals || []).filter((a) => a.status === 'pending'), ...(data?.questions || []).filter((q) => q.status === 'pending')];
  // What waits and is not on show in the chat beside the panel: those cards are shown here.
  const hereA = (data?.approvals || []).filter((a) => a.status === 'pending' && !asksInChat?.has(askKey('approval', a.id)));
  const hereQ = (data?.questions || []).filter((q) => q.status === 'pending' && !asksInChat?.has(askKey('question', q.id)));
  const inChat = waiting.length - hereA.length - hereQ.length;

  const stop = async () => {
    const ok = await confirmDialog({
      title: t('Stop this job?', 'إيقاف هذه المهمة؟'),
      body: t('Sullam stops at once. Anything already done stays recorded; nothing further happens.', 'يتوقف سُلّم فورًا. يبقى ما تم تنفيذه مسجّلًا، ولن يحدث شيء بعد ذلك.'),
      confirm: t('Stop now', 'أوقف الآن'),
      danger: true,
    });
    if (!ok) return;
    setStopping(true);
    try {
      await stopJob(jobId);
    } catch (e) {
      toastError(e);
    } finally {
      setStopping(false);
    }
  };

  return (
    <div className={cx('ag-panel', embedded && 'embedded')}>
      <div className="ag-panel-head">
        <div className="grow">
          <div className="row gap-4" style={{ gap: 8 }}>
            {job ? <JobStatusBadge status={job.status} /> : <span className="caps">{t('Job', 'مهمة')}</span>}
            {job?.started_at && <Elapsed from={job.started_at} to={job.ended_at} />}
          </div>
          <h2 className="ag-panel-title" dir="auto">
            {job?.title || ' '}
          </h2>
          {job && (
            <div className="tiny muted">
              {job.user_name && t(`For ${job.user_name}`, `لصالح ${job.user_name}`)} · {rel(job.created_at)}
            </div>
          )}
        </div>
        {job?.thread_id && !location.hash.includes(job.thread_id) && (
          <Link to={`/chat/${job.thread_id}`} className="btn icon sm ghost" title={t('Open the conversation', 'افتح المحادثة')} aria-label={t('Open the conversation', 'افتح المحادثة')}>
            <Icon name="messages-square" />
          </Link>
        )}
        {!embedded && (
          <button className="btn icon sm ghost" onClick={closeJob} aria-label={t('Close', 'إغلاق')}>
            <Icon name="x" />
          </button>
        )}
      </div>

      {active && (
        <div className="ag-stopbar">
          <span className="grow small">{job?.status === 'waiting' ? t('Paused until a person answers.', 'متوقف مؤقتًا حتى يرد شخص.') : t('Working now. You can stop it at any time.', 'يعمل الآن. يمكنك إيقافه في أي وقت.')}</span>
          <button className="btn sm danger" onClick={stop} disabled={stopping}>
            {stopping ? <Spinner /> : <Icon name="octagon-x" />}
            {t('Stop', 'إيقاف')}
          </button>
        </div>
      )}

      <Tabs
        className="ag-tabs"
        value={tab}
        onChange={setTab}
        tabs={[
          { id: 'work', label: t('Steps', 'الخطوات'), count: waiting.length, attention: true },
          { id: 'sources', label: t('Sources', 'المصادر'), count: data?.citations.length },
          { id: 'proof', label: t('Proof', 'الإثبات') },
        ]}
      />

      <div className="ag-panel-body">
        {loading && !data ? (
          <Loading lines={5} />
        ) : error ? (
          <ErrorNote error={error} onRetry={() => reload()} />
        ) : !data || !job ? null : tab === 'work' ? (
          <div className="col gap-12">
            {job.plan?.steps?.length ? (
              <section>
                <div className="caps mb-8">{t('Plan', 'الخطة')}</div>
                <PlanList plan={job.plan} />
              </section>
            ) : null}
            {/* Watching the work in Sullam's browser (stage 9A), while it works there. */}
            {active && data.steps.some((x) => x.tool?.startsWith('browser_')) && !data.approvals.some((x) => x.status === 'pending' && x.tool.startsWith('browser_')) && <BrowserView jobId={job.id} live />}
            {inChat > 0 && (
              <div className="ag-waiting" role="status">
                <Icon name="hourglass" size={14} />
                {data.approvals.some((a) => a.status === 'pending' && a.canDecide) || data.questions.some((q) => q.status === 'pending' && q.canAnswer !== false)
                  ? t('Waiting for your answer in the chat', 'بانتظار إجابتك في المحادثة')
                  : t('Waiting for a person', 'بانتظار شخص')}
              </div>
            )}
            {hereA.length + hereQ.length > 0 && (
              <section className="col gap-12">
                {hereA.map((a) => <ApprovalCard key={a.id} a={a} onDone={() => reload(true)} />)}
                {hereQ.map((q) => <QuestionCard key={q.id} q={q} onDone={() => reload(true)} />)}
              </section>
            )}
            <section>
              <div className="caps mb-8">{t(`Steps · ${num(data.steps.length)}`, `الخطوات · ${num(data.steps.length)}`)}</div>
              {data.steps.length ? <StepLog steps={data.steps} citations={data.citations} ownerId={job.user_id} jobId={job.id} /> : <div className="muted small">{t('Starting…', 'جارٍ البدء…')}</div>}
            </section>
            {data.approvals.some((a) => a.status !== 'pending') && (
              <section className="col gap-12">
                <div className="caps">{t('Decisions', 'القرارات')}</div>
                {data.approvals.filter((a) => a.status !== 'pending').map((a) => <ApprovalCard key={a.id} a={a} />)}
              </section>
            )}
            {job.error && job.status === 'failed' && <ErrorNote error={errorText(job.error)} />}
            {job.final_text && !active && (
              <section>
                <div className="caps mb-8">{t('Result', 'النتيجة')}</div>
                <div className="ag-result">
                  <Markdown text={job.final_text} citeCount={data.citations.length} onCite={(n) => openCitations(data.citations, n)} />
                </div>
              </section>
            )}
          </div>
        ) : tab === 'sources' ? (
          <CitationList citations={data.citations} />
        ) : (
          <Proof jobId={jobId} done={!active} />
        )}
      </div>

      {job && (
        <div className="ag-panel-foot">
          <JobFacts job={job} />
          {/* How long it took and what it cost in tokens: behind "Details", closed until asked for. */}
          {(job.usage?.timing?.first != null || job.tokens_in + job.tokens_out > 0 || !!job.tokens_cached || (!!job.usage && job.usage.full > job.usage.sent)) && (
            <details className="ag-more">
              <summary>{t('Details', 'التفاصيل')}</summary>
              <div className="ag-facts">
                {job.usage?.timing?.first != null && (
                  <span className="mono" title={t('From the moment you asked: the first words, and the whole answer. “On your screen” is measured by the device you asked from.', 'منذ لحظة السؤال: أول الكلمات، ثم الإجابة كاملة. «على شاشتك» يقيسه الجهاز الذي سألت منه.')}>
                    {t(`First words ${secs(job.usage.timing.first)}`, `أول الكلمات ${secs(job.usage.timing.first)}`)}
                    {job.usage.timing.tap != null && t(` · on your screen ${secs(job.usage.timing.tap)}`, ` · على شاشتك ${secs(job.usage.timing.tap)}`)}
                    {job.usage.timing.done != null && t(` · done ${secs(job.usage.timing.done)}`, ` · اكتمل ${secs(job.usage.timing.done)}`)}
                  </span>
                )}
                {job.tokens_in + job.tokens_out > 0 && (
                  <span className="mono" title={t('Model tokens in / out', 'رموز النموذج الداخلة / الخارجة') + (job.usage?.est ? t(' (estimated: the model reported none)', ' (تقديري: لم يبلغ النموذج عن العدد)') : '')}>
                    {t(`${job.usage?.est ? '≈' : ''}${num(job.tokens_in)} tokens in · ${num(job.tokens_out)} out`, `${job.usage?.est ? '≈' : ''}${num(job.tokens_in)} رمزًا داخلًا · ${num(job.tokens_out)} خارجًا`)}
                  </span>
                )}
                {!!job.tokens_cached && (
                  <span className="mono" title={t('Prompt tokens the model read from its cache, at a fraction of the price', 'رموز قرأها النموذج من ذاكرته المؤقتة بجزء من السعر')}>
                    {t(`${num(job.tokens_cached)} cached`, `${num(job.tokens_cached)} من الذاكرة المؤقتة`)}
                  </span>
                )}
                {job.usage && job.usage.full > job.usage.sent && (
                  <span
                    className="ag-saved"
                    title={t(
                      `Sent ${num(job.usage.sent)} characters to the model instead of ${num(job.usage.full)}: older tool results and history were shortened${job.usage.reused ? `, ${job.usage.reused} repeated look-up(s) reused` : ''}.`,
                      `أُرسل ${num(job.usage.sent)} حرفًا إلى النموذج بدلًا من ${num(job.usage.full)}: اختُصرت نتائج الأدوات والمحادثة الأقدم${job.usage.reused ? `، وأعيد استخدام ${job.usage.reused} بحث مكرر` : ''}.`,
                    )}
                  >
                    <Icon name="leaf" />
                    {t(`${num(1 - job.usage.sent / job.usage.full, { style: 'percent' })} fewer tokens`, `رموز أقل بنسبة ${num(1 - job.usage.sent / job.usage.full, { style: 'percent' })}`)}
                  </span>
                )}
              </div>
            </details>
          )}
        </div>
      )}
    </div>
  );
}

/** A wait in seconds with one decimal: "1.2 s". */
const secs = (ms: number) => `${(ms / 1000).toFixed(1)} s`;

function Proof({ jobId, done }: { jobId: string; done: boolean }) {
  const { t } = useI18n();
  const { data, loading, error, reload } = useApi<{ markdown: string }>(`jobs/${jobId}/proof`, [done]);
  return (
    <div className="col gap-12">
      <div className="ag-proof-intro small">
        <Icon name="file-check-2" />
        <span className="grow">{t('A plain record of this job: request, plan, every step, approvals, sources and the matching record entries with their chain check.', 'سجل واضح لهذه المهمة: الطلب والخطة وكل خطوة والموافقات والمصادر والقيود المطابقة مع التحقق من سلسلتها.')}</span>
      </div>
      <div className="row wrap">
        <a className="btn sm" href={`/api/jobs/${jobId}/proof?format=md`} download>
          <Icon name="download" />
          {t('Download (.md)', 'تنزيل (.md)')}
        </a>
        {data && <CopyButton icon text={data.markdown} />}
        <button className="btn sm ghost" onClick={() => reload()}>
          <Icon name="refresh-cw" />
          {t('Refresh', 'تحديث')}
        </button>
      </div>
      {loading && !data ? <Loading lines={6} /> : error ? <ErrorNote error={error} /> : data ? <Markdown className="ag-proof" text={data.markdown} autoDir={false} /> : null}
    </div>
  );
}
