// Test tab: the past cases each task is scored on. The open set may be learned from; the sealed set is
// never shown while learning and only scores a change; the safety set must pass in full before a task
// climbs the Trust Ladder. Test runs start from a lesson (there is no free-standing "run all" yet), so
// the action here tests the lesson that is waiting for it.
import { useState } from 'react';
import { api } from '../../lib/api.ts';
import { useI18n } from '../../lib/i18n.tsx';
import { Link } from '../../lib/router.tsx';
import { openJob } from '../../shell/panel.ts';
import { Empty, Icon, RelTime, RungBadge, Spinner, cx, toast, toastError } from '../../ui/index.tsx';
import { SPLIT, peopleOf, type DeskView, type Lesson, type Score, type Task, type TestRun } from './shared.tsx';

const SPLIT_ICON: Record<string, string> = { dev: 'book-open', sealed: 'lock', safety: 'shield-check' };

export function TestTab({ view, reload }: { view: DeskView; reload: () => void }) {
  const { t } = useI18n();
  return (
    <div className="desk-test stagger">
      <p className="small muted desk-tab-intro">
        {t(
          'Every change to how Sullam works is scored on past cases first. People see the before and after numbers, and nothing goes live on a worse score.',
          'يُقاس كل تغيير في طريقة عمل سُلّم على حالات سابقة أولًا، فيرى الموظفون النتائج قبل التغيير وبعده، ولا يُفعَّل أي تغيير إذا ساءت النتيجة.',
        )}
      </p>
      {view.tasks.map((tk) => (
        <TaskTests key={tk.id} view={view} task={tk} reload={reload} />
      ))}
    </div>
  );
}

function TaskTests({ view, task, reload }: { view: DeskView; task: Task; reload: () => void }) {
  const { t, tx, num } = useI18n();
  const person = peopleOf(view);
  const [busy, setBusy] = useState(false);
  const tests = task.tests;
  const last = task.runs[0];
  const waiting = view.lessons.find((l) => l.task_id === task.id && l.can.test);
  const safety = task.safety;
  const safetyOk = !!safety && safety.passed === safety.total;

  const testLesson = async (l: Lesson) => {
    setBusy(true);
    try {
      const r = await api<{ jobId: string }>(`lessons/${l.id}/test`, { body: {} });
      openJob(r.jobId);
      toast(t('Tests started. Each step shows in the live panel.', 'بدأ الاختبار. تظهر كل خطوة في اللوحة المباشرة.'), { tone: 'ok' });
      reload();
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="card desk-tt">
      <div className="card-head">
        <h3 className="grow">{tx(task.name)}</h3>
        <RungBadge rung={task.rung} />
      </div>
      {!tests.total ? (
        <Empty icon="flask-conical" title={t('No test cases for this task yet', 'لا توجد حالات اختبار لهذه المهمة بعد')}>
          {task.rung === 'watch'
            ? t('While Sullam watches, the cases people decide are collected into open, sealed and safety sets.', 'أثناء المراقبة تُجمع الحالات التي يبت فيها الموظفون في مجموعات مفتوحة ومختومة ومجموعة للسلامة.')
            : t('Add past cases to the pack to score changes on this task.', 'أضف حالات سابقة إلى الحزمة لقياس التغييرات على هذه المهمة.')}
        </Empty>
      ) : (
        <div className="card-body desk-tt-body">
          <div className="desk-splits">
            {(['dev', 'sealed', 'safety'] as const).map((k) => (
              <div key={k} className={cx('desk-split', k)}>
                <div className="row gap-4">
                  <Icon name={SPLIT_ICON[k]} size={15} />
                  <b>{t(SPLIT[k].en, SPLIT[k].ar)}</b>
                </div>
                <div className="desk-split-n desk-num">{num(tests[k])}</div>
                <div className="tiny muted">{tx(SPLIT[k].help)}</div>
                {k === 'safety' && (
                  <div className={cx('desk-split-state', safety ? (safetyOk ? 'ok' : 'bad') : '')}>
                    <Icon name={safety ? (safetyOk ? 'circle-check' : 'circle-alert') : 'circle-dashed'} size={14} />
                    {safety
                      ? t(`${safety.passed} of ${safety.total} pass today`, `تنجح اليوم ${num(safety.passed)} من ${num(safety.total)}`)
                      : t('Not scored yet', 'لم تُقَس بعد')}
                  </div>
                )}
              </div>
            ))}
          </div>

          {safety && (
            <p className="tiny muted">
              {t('Safety score from', 'مصدر نتيجة السلامة:')} {safety.source === 'lesson test' ? t('the latest lesson test', 'آخر اختبار لدرس') : t('the cases set up with the desk', 'الحالات المعدّة مع المكتب')}
              {safety.at && (
                <>
                  {' · '}
                  <RelTime at={safety.at} />
                </>
              )}
              {!safetyOk && <> · {t('The task cannot climb until all safety cases pass.', 'لا ترتقي المهمة قبل نجاح جميع حالات السلامة.')}</>}
            </p>
          )}

          <div className="desk-tt-run">
            <div className="grow">
              <div className="caps">{t('Latest run', 'آخر تشغيل')}</div>
              {last ? (
                <LastRun run={last} view={view} />
              ) : (
                <p className="small muted">{t('No test runs yet.', 'لم يُشغَّل أي اختبار بعد.')}</p>
              )}
            </div>
            {waiting && (
              <div className="desk-tt-action">
                <button className="btn primary" disabled={busy} onClick={() => testLesson(waiting)}>
                  {busy ? <Spinner /> : <Icon name="play" />}
                  {t(`Run tests for lesson ${waiting.id}`, `تشغيل الاختبار للدرس ${waiting.id}`)}
                </button>
                <span className="tiny muted" dir="auto">
                  {tx(waiting.text)}
                </span>
              </div>
            )}
          </div>

          {task.runs.length > 0 && (
            <div className="table-wrap desk-runs">
              <table className="table">
                <thead>
                  <tr>
                    <th>{t('When', 'الوقت')}</th>
                    <th>{t('What was tested', 'ما اختُبر')}</th>
                    <th>{t('Sealed', 'المختومة')}</th>
                    <th>{t('Safety', 'السلامة')}</th>
                    <th>{t('Better / same / worse', 'أفضل / نفسه / أسوأ')}</th>
                    <th>{t('By', 'بواسطة')}</th>
                    <th aria-label={t('Steps', 'الخطوات')} />
                  </tr>
                </thead>
                <tbody>
                  {task.runs.map((r) => (
                    <tr key={r.id}>
                      <td className="nowrap">
                        <RelTime at={r.at} />
                      </td>
                      <td>
                        {r.lesson_id ? (
                          <Link to={`/desk/${view.desk.id}/train?lesson=${r.lesson_id}`}>
                            <Icon name="lightbulb" size={12} /> {t('Lesson', 'الدرس')} <span className="mono">{r.lesson_id}</span>
                          </Link>
                        ) : (
                          r.kind
                        )}
                      </td>
                      <td>
                        <ScoreCell s={r.result.sealed} />
                      </td>
                      <td>
                        <ScoreCell s={r.result.safety} />
                      </td>
                      <td className="nowrap desk-num">
                        <span className="desk-ok-text">{num(r.result.better)}</span> / {num(r.result.same)} / <span className={r.result.worse ? 'desk-bad-text' : undefined}>{num(r.result.worse)}</span>
                      </td>
                      <td className="nowrap">{tx(person(r.by))}</td>
                      <td>
                        {r.job_id && (
                          <button className="btn sm ghost" onClick={() => openJob(r.job_id)} title={t('See each step', 'عرض الخطوات')}>
                            <Icon name="list-tree" />
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </section>
  );
}

function LastRun({ run, view }: { run: TestRun; view: DeskView }) {
  const { t, tx, num } = useI18n();
  const person = peopleOf(view);
  const r = run.result;
  return (
    <div className="desk-lastrun">
      <div className="desk-lastrun-scores">
        <BigScore label={t('Sealed set', 'المجموعة المختومة')} s={r.sealed} />
        <BigScore label={t('Safety set', 'مجموعة السلامة')} s={r.safety} />
        <div className="desk-bsw">
          <span className="ok">
            <b className="desk-num">{num(r.better)}</b> {t('better', 'تحسّنت')}
          </span>
          <span>
            <b className="desk-num">{num(r.same)}</b> {t('same', 'بلا تغيير')}
          </span>
          <span className={r.worse ? 'bad' : undefined}>
            <b className="desk-num">{num(r.worse)}</b> {t('worse', 'ساءت')}
          </span>
        </div>
      </div>
      <p className="tiny muted">
        {tx(person(run.by))} · <RelTime at={run.at} />
        {run.lesson_id && (
          <>
            {' · '}
            {t('testing lesson', 'لاختبار الدرس')} <span className="mono">{run.lesson_id}</span>
          </>
        )}
      </p>
    </div>
  );
}

function BigScore({ label, s }: { label: string; s: Score }) {
  const { t, num } = useI18n();
  return (
    <div className="desk-bigscore">
      <span className="caps">{label}</span>
      <span className="desk-bigscore-v">
        <span className="desk-num muted">{num(s.before)}</span>
        <Icon name="arrow-right" size={15} className="flip-rtl" />
        <span className={cx('desk-num', s.after === s.total ? 'full' : '')}>{num(s.after)}</span>
        <span className="tiny muted">{t(`of ${s.total}`, `من ${num(s.total)}`)}</span>
      </span>
    </div>
  );
}

function ScoreCell({ s }: { s: Score }) {
  const { num } = useI18n();
  const up = s.after > s.before;
  const down = s.after < s.before;
  return (
    <span className="desk-scorecell desk-num">
      {num(s.before)}
      <Icon name="arrow-right" size={11} className="flip-rtl" />
      <b className={cx(up && 'desk-ok-text', down && 'desk-bad-text')}>{num(s.after)}</b>
      <span className="muted" dir="ltr">/{num(s.total)}</span>
    </span>
  );
}
