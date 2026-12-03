// Train tab: how people's edits turn into lessons. Repeated edits (signals) are grouped by what they
// changed; three similar edits make Sullam propose a lesson. A lesson is tested on the sealed and
// safety sets, approved by two named people, checked in shadow on recent cases, and only then goes
// live. Every step is visible here and only the buttons the current person may use are shown.
import { useState, type ReactNode } from 'react';
import { api } from '../../lib/api.ts';
import { useI18n } from '../../lib/i18n.tsx';
import { Link, setQuery, type Route } from '../../lib/router.tsx';
import { useSession } from '../../lib/session.tsx';
import { openJob } from '../../shell/panel.ts';
import { Avatar, Badge, Empty, Icon, RelTime, Seg, Spinner, cx, toast, toastError } from '../../ui/index.tsx';
import { DeskModal, DiffView, LessonBadge, SPLIT, lineDiff, patternText, peopleOf, type Bi, type DeskView, type Lesson, type Score, type Signal, type TestCaseResult } from './shared.tsx';

const PROPOSE_AT = 3; // similar citation edits before Sullam proposes a lesson (engine rule)

export function TrainTab({ view, route, reload }: { view: DeskView; route: Route; reload: () => void }) {
  const lessonId = route.query.get('lesson');
  if (lessonId) {
    const l = view.lessons.find((x) => x.id === lessonId);
    return <LessonDetail lesson={l} id={lessonId} view={view} reload={reload} />;
  }
  return <TrainOverview view={view} />;
}

// ---- overview -----------------------------------------------------------------------------------
function TrainOverview({ view }: { view: DeskView }) {
  const { t, num } = useI18n();
  const order = ['approving', 'proposed', 'shadow', 'testing', 'paused', 'failed', 'active', 'rejected'];
  const lessons = [...view.lessons].sort((a, b) => order.indexOf(a.status) - order.indexOf(b.status) || b.updated_at.localeCompare(a.updated_at));
  return (
    <div className="desk-train">
      <div className="desk-train-main">
        <section>
          <div className="section-title">
            <h2>{t('Lessons', 'الدروس')}</h2>
            <span className="caps">{t('Tested, approved by two people, then live', 'تُختبر ويعتمدها شخصان ثم تُفعَّل')}</span>
          </div>
          {lessons.length ? (
            <div className="desk-lessons stagger">
              {lessons.map((l) => (
                <LessonCard key={l.id} l={l} view={view} />
              ))}
            </div>
          ) : (
            <div className="card">
              <Empty icon="lightbulb" title={t('No lessons yet', 'لا توجد دروس بعد')}>
                {t(`When ${PROPOSE_AT} people's edits make the same change, Sullam proposes a lesson here.`, `عندما تتكرر التعديلات نفسها ${num(PROPOSE_AT)} مرات يقترح سُلّم درسًا هنا.`)}
              </Empty>
            </div>
          )}
        </section>
        <Signals view={view} />
      </div>
      <aside className="desk-train-side">
        <HowItWorks />
        <Rules view={view} />
      </aside>
    </div>
  );
}

function lessonNo(view: DeskView, id: string) {
  const order = [...view.lessons].sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));
  return order.findIndex((x) => x.id === id) + 1 || 1;
}

function LessonName({ view, id, className }: { view: DeskView; id: string; className?: string }) {
  const { t, num } = useI18n();
  const n = lessonNo(view, id);
  return <span className={className}>{t(`Lesson ${n}`, `الدرس ${num(n)}`)}</span>;
}

function LessonCard({ l, view }: { l: Lesson; view: DeskView }) {
  const { t, tx, num } = useI18n();
  const task = view.tasks.find((x) => x.id === l.task_id);
  const needsMe = l.can.approve || l.can.canary || (l.can.test && l.status === 'proposed');
  const s = l.test?.sealed;
  return (
    <Link to={`/desk/${view.desk.id}/train?lesson=${l.id}`} className={cx('card desk-lesson-card', needsMe && 'attention', l.status === 'rejected' && 'dim')}>
      <div className="desk-lesson-card-top">
        <LessonName view={view} id={l.id} className="tiny muted" />
        <LessonBadge status={l.status} />
        {needsMe && (
          <Badge tone="attention" icon="hand">
            {l.can.approve ? t('Your approval', 'بانتظار اعتمادك') : l.can.canary ? t('Run the shadow check', 'شغّل فحص الظل') : t('Test it', 'اختبره')}
          </Badge>
        )}
        <span className="grow" />
        {task && <span className="tiny muted ellipsis">{tx(task.name)}</span>}
      </div>
      <h3 className="desk-lesson-text">{tx(l.text)}</h3>
      {l.why && <p className="small muted">{tx(l.why)}</p>}
      <MiniSteps l={l} />
      <div className="desk-lesson-card-foot">
        <span>
          <Icon name="git-commit-horizontal" size={13} />
          {t(`${l.signals.length} edits`, `${num(l.signals.length)} تعديلات`)}
        </span>
        {s && (
          <span>
            <Icon name="flask-conical" size={13} />
            {l.test?.labels ? t('Corrected', 'المصحّحة') : t('Sealed', 'المختومة')} <b className="desk-num">{num(s.before)}</b>
            <Icon name="arrow-right" size={12} className="flip-rtl" />
            <b className="desk-num">{num(s.after)}</b>
            <span className="muted" dir="ltr">/{num(s.total)}</span>
          </span>
        )}
        {['approving', 'shadow', 'active'].includes(l.status) && (
          <span>
            <Icon name="user-check" size={13} />
            {t(`${l.approvals.length} of ${l.required || 2} approvals`, `${num(l.approvals.length)} من ${num(l.required || 2)} موافقات`)}
          </span>
        )}
        {l.canary && l.status !== 'active' && (
          <span>
            <Icon name="eye" size={13} />
            {t(`Shadow ${l.canary.seen}/${l.canary.total}`, `الظل ${num(l.canary.seen)}/${num(l.canary.total)}`)}
          </span>
        )}
        {l.activated_at && (
          <span>
            <Icon name="circle-check" size={13} />
            {t('Live', 'مفعّل')} <RelTime at={l.activated_at} />
          </span>
        )}
      </div>
    </Link>
  );
}

function HowItWorks() {
  const { t, num } = useI18n();
  const steps: [string, string, string][] = [
    ['pencil-line', t('People edit drafts', 'يعدّل الموظفون المسودات'), t('Each edit is kept as a signal, with who made it and why.', 'يُحفظ كل تعديل كإشارة مع اسم صاحبه وسببه.')],
    ['lightbulb', t('Patterns become lessons', 'تتحول الأنماط إلى دروس'), t(`${PROPOSE_AT} similar edits and Sullam proposes a lesson in plain words.`, `بعد ${num(PROPOSE_AT)} تعديلات متشابهة يقترح سُلّم درسًا بعبارة واضحة.`)],
    ['flask-conical', t('Tested on sealed cases', 'يُختبر على حالات مختومة'), t('Before and after scores on cases Sullam never learns from.', 'نتائج قبل وبعد على حالات لا يتعلم منها سُلّم.')],
    ['users', t('Two people approve', 'يعتمده شخصان'), t('Then a shadow check on recent cases before it goes live.', 'ثم فحص ظل على حالات حديثة قبل تفعيله.')],
  ];
  return (
    <div className="card pad desk-how">
      <div className="caps">{t('How Sullam learns', 'كيف يتعلّم سُلّم')}</div>
      <ol>
        {steps.map(([icon, title, body]) => (
          <li key={icon}>
            <span className="desk-how-ico">
              <Icon name={icon} size={14} />
            </span>
            <div>
              <b>{title}</b>
              <div className="small muted">{body}</div>
            </div>
          </li>
        ))}
      </ol>
    </div>
  );
}

function Rules({ view }: { view: DeskView }) {
  const { t, tx } = useI18n();
  const rules = view.desk.rules || [];
  const nameOf = (id?: string) => view.desk.memberNames.find((m) => m.id === id)?.name;
  return (
    <section>
      <div className="section-title">
        <h2>{t('Desk rules', 'قواعد المكتب')}</h2>
        <span className="caps">{t('Sullam always follows these', 'يلتزم بها سُلّم دائمًا')}</span>
      </div>
      {rules.length ? (
        <ul className="card desk-rules">
          {rules.map((r) => {
            const by = nameOf(r.by);
            return (
              <li key={r.id}>
                <span className={cx('desk-rule-ico', r.origin)}>
                  <Icon name={r.origin === 'lesson' ? 'lightbulb' : 'user-pen'} size={14} />
                </span>
                <div className="grow">
                  <div dir="auto">{tx(r.text)}</div>
                  <div className="tiny muted">
                    {r.origin === 'lesson' ? (
                      <>
                        {t('From lesson', 'من الدرس')}{' '}
                        <Link to={`/desk/${view.desk.id}/train?lesson=${r.lesson_id}`} className="mono">
                          {r.lesson_id}
                        </Link>
                        {by && <> · {t(`made live by ${by.en}`, `فعّله ${by.ar}`)}</>}
                      </>
                    ) : by ? (
                      t(`Set by ${by.en}`, `وضعها ${by.ar}`)
                    ) : (
                      t('Set by a person', 'وضعها موظف')
                    )}
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="small muted">{t('No rules on this desk yet.', 'لا توجد قواعد لهذا المكتب بعد.')}</p>
      )}
    </section>
  );
}

// ---- signals ------------------------------------------------------------------------------------
function Signals({ view }: { view: DeskView }) {
  const { t, tx, num, lang } = useI18n();
  const groups = new Map<string, Signal[]>();
  for (const s of view.signals) {
    const k = `${s.task_id}|${s.pattern || s.kind}`;
    groups.set(k, [...(groups.get(k) || []), s]);
  }
  const list = [...groups.entries()].sort((a, b) => b[1].length - a[1].length || b[1][0].at.localeCompare(a[1][0].at));
  return (
    <section>
      <div className="section-title">
        <h2>{t('Signals', 'الإشارات')}</h2>
        <span className="caps">{t('Edits and rejections people made', 'تعديلات الموظفين وحالات الرفض')}</span>
      </div>
      {!list.length ? (
        <div className="card">
          <Empty icon="git-commit-horizontal" title={t('No signals yet', 'لا توجد إشارات بعد')}>
            {t('Edit or reject a draft in Reviews and it shows here.', 'عدّل مسودة أو ارفضها في المراجعات لتظهر هنا.')}
          </Empty>
        </div>
      ) : (
        <div className="desk-signal-groups">
          {list.map(([k, sigs]) => {
            const p = sigs[0].pattern;
            const task = view.tasks.find((x) => x.id === sigs[0].task_id);
            const lessonId = sigs.find((s) => s.lesson_id)?.lesson_id;
            const lesson = lessonId ? view.lessons.find((l) => l.id === lessonId) : undefined;
            const loose = sigs.filter((s) => !s.lesson_id).length;
            const cite = !!p?.startsWith('cite-');
            return (
              <div key={k} className="card desk-signal-group">
                <div className="desk-signal-head">
                  <span className={cx('desk-signal-ico', p === 'reject' && 'reject', cite && 'cite')}>
                    <Icon name={p === 'reject' ? 'circle-x' : cite ? 'quote' : 'pencil-line'} size={14} />
                  </span>
                  <div className="grow">
                    <b>{patternText(p, lang)}</b>
                    <div className="tiny muted">
                      {task ? tx(task.name) : sigs[0].task_id} · {t(`${sigs.length} ${sigs.length === 1 ? 'signal' : 'signals'}`, `${num(sigs.length)} إشارات`)}
                    </div>
                  </div>
                  {lesson ? (
                    <Link to={`/desk/${view.desk.id}/train?lesson=${lesson.id}`} className="desk-signal-lesson">
                      <Icon name="lightbulb" size={13} />
                      <LessonName view={view} id={lesson.id} />
                      <LessonBadge status={lesson.status} />
                    </Link>
                  ) : cite ? (
                    <span className="desk-signal-count" title={t('A lesson is proposed at three similar edits.', 'يُقترح درس عند ثلاثة تعديلات متشابهة.')}>
                      <span className="desk-dots" aria-hidden>
                        {Array.from({ length: PROPOSE_AT }).map((_, i) => (
                          <i key={i} className={cx(i < loose && 'on')} />
                        ))}
                      </span>
                      {t(`${Math.min(loose, PROPOSE_AT)} of ${PROPOSE_AT} similar edits`, `${num(Math.min(loose, PROPOSE_AT))} من ${num(PROPOSE_AT)} تعديلات متشابهة`)}
                    </span>
                  ) : (
                    <span className="tiny muted">{p === 'reject' ? t('Kept as reasons', 'محفوظة كأسباب') : t('Kept as examples', 'محفوظة كأمثلة')}</span>
                  )}
                </div>
                <ul className="desk-signal-list">
                  {sigs.slice(0, 6).map((s) => (
                    <SignalRow key={s.id} s={s} />
                  ))}
                </ul>
                {sigs.length > 6 && <p className="tiny muted desk-signal-more">{t(`and ${sigs.length - 6} more`, `و${num(sigs.length - 6)} غيرها`)}</p>}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

function SignalRow({ s }: { s: Signal }) {
  const { t, tx } = useI18n();
  const [open, setOpen] = useState(false);
  const hasDiff = s.kind === 'edit' && (s.before || s.after);
  return (
    <li className="desk-signal">
      <div className="desk-signal-row">
        <Avatar name={s.byName?.en || s.by} id={s.by} size="sm" />
        <div className="grow">
          <div className="small">
            <b>{s.byName ? tx(s.byName) : s.by}</b> {s.case_ref && <span className="mono muted">{s.case_ref}</span>} · <RelTime at={s.at} className="muted" />
          </div>
          {s.note && (
            <div className="small desk-signal-note" dir="auto">
              “{s.note}”
            </div>
          )}
        </div>
        {hasDiff && (
          <button type="button" className="btn sm ghost" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
            <Icon name={open ? 'chevron-up' : 'chevron-down'} />
            {open ? t('Hide', 'إخفاء') : t('Change', 'التعديل')}
          </button>
        )}
      </div>
      {open && hasDiff && <DiffView diff={lineDiff(s.before, s.after)} compact />}
    </li>
  );
}

// ---- one lesson ---------------------------------------------------------------------------------
type StepState = 'done' | 'current' | 'running' | 'failed' | 'todo';

function stepsFor(l: Lesson): StepState[] {
  const st = l.status;
  if (st === 'active') return ['done', 'done', 'done', 'done', 'done'];
  if (st === 'shadow') return ['done', 'done', 'done', 'current', 'todo'];
  if (st === 'paused') return ['done', 'done', 'done', 'failed', 'todo'];
  if (st === 'approving') return ['done', 'done', 'current', 'todo', 'todo'];
  if (st === 'testing') return ['done', 'running', 'todo', 'todo', 'todo'];
  if (st === 'failed') return ['done', 'failed', 'todo', 'todo', 'todo'];
  if (st === 'rejected') {
    const at = l.canary ? 3 : l.test ? 2 : 1;
    return [0, 1, 2, 3, 4].map((i) => (i < at ? 'done' : i === at ? 'failed' : 'todo'));
  }
  return ['done', 'current', 'todo', 'todo', 'todo'];
}

const STEP_LABEL: Bi[] = [
  { en: 'Proposed', ar: 'اقتُرح' },
  { en: 'Tested', ar: 'اختُبر' },
  { en: 'Approved by two', ar: 'اعتمده شخصان' },
  { en: 'Shadow check', ar: 'فحص الظل' },
  { en: 'Live', ar: 'مفعّل' },
];

function MiniSteps({ l }: { l: Lesson }) {
  const { tx } = useI18n();
  const s = stepsFor(l);
  const cur = s.findIndex((x) => x !== 'done');
  return (
    <div className="desk-ministeps" aria-label={cur >= 0 ? tx(STEP_LABEL[cur]) : tx(STEP_LABEL[4])}>
      {s.map((x, i) => (
        <i key={i} className={x} title={tx(STEP_LABEL[i])} />
      ))}
    </div>
  );
}

function Stepper({ l }: { l: Lesson }) {
  const { t, tx, num, date } = useI18n();
  const s = stepsFor(l);
  const req = l.required || 2;
  const sub = (i: number): ReactNode => {
    if (i === 0) return date(l.created_at, { day: 'numeric', month: 'short' });
    if (i === 1) {
      if (l.status === 'testing') return t('Running now', 'يجري الآن');
      if (l.status === 'failed') return t('Did not pass', 'لم ينجح');
      return l.test ? t(`${l.test.sealed.before}→${l.test.sealed.after} of ${l.test.sealed.total}`, `${num(l.test.sealed.before)}←${num(l.test.sealed.after)} من ${num(l.test.sealed.total)}`) : t('Not yet', 'لم يبدأ');
    }
    if (i === 2) return t(`${l.approvals.length} of ${req}`, `${num(l.approvals.length)} من ${num(req)}`);
    if (i === 3) return l.canary ? t(`${l.canary.seen} of ${l.canary.total} cases`, `${num(l.canary.seen)} من ${num(l.canary.total)} حالات`) : t('After approval', 'بعد الاعتماد');
    return l.activated_at ? date(l.activated_at, { day: 'numeric', month: 'short' }) : t('No regressions', 'دون تراجع');
  };
  return (
    <ol className="desk-stepper" aria-label={t('Lesson progress', 'مراحل الدرس')}>
      {s.map((x, i) => (
        <li key={i} className={x} aria-current={x === 'current' || x === 'running' ? 'step' : undefined}>
          <span className="desk-step-dot">
            {x === 'done' ? <Icon name="check" size={13} /> : x === 'failed' ? <Icon name={l.status === 'paused' ? 'pause' : 'x'} size={13} /> : x === 'running' ? <Spinner className="desk-mini-spin" /> : <span>{num(i + 1)}</span>}
          </span>
          <span className="desk-step-label">{tx(STEP_LABEL[i])}</span>
          <span className="desk-step-sub">{sub(i)}</span>
        </li>
      ))}
    </ol>
  );
}

function LessonDetail({ lesson: l, id, view, reload }: { lesson?: Lesson; id: string; view: DeskView; reload: () => void }) {
  const { t, tx, num } = useI18n();
  const { me } = useSession();
  const [busy, setBusy] = useState<string | null>(null);
  const [rejecting, setRejecting] = useState(false);
  const [note, setNote] = useState('');
  const back = (
    <button type="button" className="desk-crumb desk-back" onClick={() => setQuery('lesson', null, false)}>
      <Icon name="arrow-left" size={13} className="flip-rtl" />
      {t('All lessons and signals', 'كل الدروس والإشارات')}
    </button>
  );
  if (!l)
    return (
      <div>
        {back}
        <div className="card">
          <Empty icon="lightbulb" title={t(`Lesson ${id} is not on this desk`, `الدرس ${id} ليس في هذا المكتب`)} />
        </div>
      </div>
    );

  const task = view.tasks.find((x) => x.id === l.task_id);
  const req = l.required || 2;
  const myId = me?.user?.id;
  const person = peopleOf(view);

  const post = async (what: 'test' | 'canary' | 'approve' | 'reject') => {
    setBusy(what);
    try {
      if (what === 'test' || what === 'canary') {
        const r = await api<{ jobId: string }>(`lessons/${l.id}/${what}`, { body: {} });
        openJob(r.jobId);
        toast(
          what === 'test'
            ? l.plan
              ? t(`Testing on ${l.plan.edited} letters people corrected and ${l.plan.others} other letters. Each step shows in the live panel.`, `يجري الاختبار على ${num(l.plan.edited)} خطابات صحّحها الموظفون و${num(l.plan.others)} خطابات أخرى. تظهر كل خطوة في اللوحة المباشرة.`)
              : t(`Testing on ${task?.tests.sealed ?? ''} sealed and ${task?.tests.safety ?? ''} safety cases. Each step shows in the live panel.`, `يجري الاختبار على ${num(task?.tests.sealed ?? 0)} حالة مختومة و${num(task?.tests.safety ?? 0)} حالة سلامة. تظهر كل خطوة في اللوحة المباشرة.`)
            : t('Comparing recent cases with and without the lesson. Nothing changes unless there are no regressions.', 'تجري مقارنة الحالات الحديثة مع الدرس ودونه، ولن يتغير شيء ما لم يخلُ الفحص من أي تراجع.'),
          { tone: 'ok' },
        );
      } else if (what === 'approve') {
        const r = await api<{ lesson: Lesson }>(`lessons/${l.id}/approve`, { body: {} });
        toast(
          r.lesson.status === 'shadow'
            ? t('Approved. With two approvals the lesson now runs in shadow: it is compared on recent cases and changes nothing yet.', 'تم الاعتماد. باكتمال الموافقتين يعمل الدرس الآن في وضع الظل: يُقارَن على حالات حديثة دون أن يغيّر شيئًا بعد.')
            : t('Approved. A second person must approve before the lesson moves on.', 'تم الاعتماد. يلزم اعتماد شخص ثانٍ قبل أن ينتقل الدرس إلى المرحلة التالية.'),
          { tone: 'ok' },
        );
      } else {
        await api(`lessons/${l.id}/reject`, { body: { note: note.trim() || undefined } });
        setRejecting(false);
        toast(t('Lesson rejected. It will not be used, and the reason is in the Ledger.', 'رُفض الدرس، ولن يُستخدم. والسبب مسجّل في السجل الموثّق.'), { tone: 'ok' });
      }
      reload();
    } catch (e) {
      toastError(e);
      reload();
    } finally {
      setBusy(null);
    }
  };

  const anyAction = l.can.test || l.can.approve || l.can.canary || l.can.reject;
  const slots = Array.from({ length: req }).map((_, i) => l.approvalNames[i] || null);
  const ownerApproved = l.approvals.some((a) => a.by === view.desk.owner);
  const firstEmpty = slots.findIndex((x) => !x);

  return (
    <div className="desk-lesson">
      {back}
      <header className="card desk-lesson-head">
        <div className="row wrap gap-4">
          <LessonName view={view} id={l.id} className="small muted" />
          <LessonBadge status={l.status} />
          {task && <span className="tiny muted">{tx(task.name)}</span>}
        </div>
        <h2 className="desk-lesson-title">{tx(l.text)}</h2>
        {l.why && <p className="muted">{tx(l.why)}</p>}
        {l.plan && (
          <figure className="desk-lesson-adds">
            <figcaption className="tiny muted">{l.status === 'active' ? t('Every new letter now carries this sentence:', 'يتضمن كل خطاب جديد الآن هذه الجملة:') : t('When live, every new letter carries this sentence:', 'عند التفعيل، يتضمن كل خطاب جديد هذه الجملة:')}</figcaption>
            <blockquote dir="auto">{tx(l.plan.line)}</blockquote>
            {l.plan.doc && (
              <span className="tiny muted row gap-4">
                <Icon name="book-open" size={12} />
                {tx(l.plan.doc.title)}
              </span>
            )}
          </figure>
        )}
        <p className="tiny muted">
          {l.proposed_by === 'sullam' ? t('Proposed by Sullam from people’s edits', 'اقترحه سُلّم من تعديلات الموظفين') : t('Proposed by a person', 'اقترحه موظف')} · <RelTime at={l.created_at} />
        </p>
        <Stepper l={l} />
      </header>

      {l.status === 'failed' && (
        <div className="desk-banner danger">
          <Icon name="circle-x" />
          <div>
            <b>{t('The lesson did not pass its test.', 'لم ينجح الدرس في الاختبار.')}</b>
            <div className="small">{t('At least one case got worse, so it will not go live. It can be tested again after a change.', 'ساءت حالة واحدة على الأقل، لذلك لن يُفعَّل. يمكن اختباره مجددًا بعد تعديله.')}</div>
          </div>
        </div>
      )}
      {l.status === 'paused' && (
        <div className="desk-banner danger">
          <Icon name="circle-pause" />
          <div>
            <b>{t('Paused: the shadow check found a regression.', 'متوقف مؤقتًا: كشف فحص الظل عن تراجع.')}</b>
            <div className="small">{t('Nothing changed in live work. Review the cases below before testing again.', 'لم يتغير شيء في العمل الفعلي. راجع الحالات أدناه قبل إعادة الاختبار.')}</div>
          </div>
        </div>
      )}
      {l.status === 'rejected' && (
        <div className="desk-banner lock">
          <Icon name="circle-x" />
          <div>
            <b>{t('Rejected. This lesson is not used.', 'مرفوض. لا يُستخدم هذا الدرس.')}</b>
          </div>
        </div>
      )}

      {anyAction && l.status !== 'rejected' && (
        <div className="desk-lesson-actions">
          {l.can.test && (
            <button className="btn primary" disabled={!!busy} onClick={() => post('test')}>
              {busy === 'test' ? <Spinner /> : <Icon name="flask-conical" />}
              {l.test ? t('Test again on past cases', 'إعادة الاختبار على حالات سابقة') : t('Test on past cases', 'اختبار على حالات سابقة')}
            </button>
          )}
          {l.can.approve && (
            <button className="btn primary" disabled={!!busy} onClick={() => post('approve')}>
              {busy === 'approve' ? <Spinner /> : <Icon name="user-check" />}
              {l.approvals.length ? t('Give the second approval', 'تقديم الموافقة الثانية') : t('Approve lesson', 'اعتماد الدرس')}
            </button>
          )}
          {l.can.canary && (
            <button className="btn primary" disabled={!!busy} onClick={() => post('canary')}>
              {busy === 'canary' ? <Spinner /> : <Icon name="eye" />}
              {l.plan ? t('Run the shadow check on the next letters', 'تشغيل فحص الظل على الخطابات التالية') : t(`Run the shadow check on ${l.canary?.total || 10} recent cases`, `تشغيل فحص الظل على ${num(l.canary?.total || 10)} حالات حديثة`)}
            </button>
          )}
          {l.status === 'approving' && l.approvedByMe && !l.can.approve && (
            <span className="small row" style={{ gap: 6 }}>
              <Icon name="circle-check" size={15} style={{ color: 'var(--ok)' }} />
              {t(`You approved (${num(l.approvals.length)} of ${num(l.required || 2)}). Waiting for a second person.`, `اعتمدتَ الدرس (${num(l.approvals.length)} من ${num(l.required || 2)}). بانتظار شخص ثانٍ.`)}
            </span>
          )}
          <div className="grow" />
          {l.can.reject && (
            <button className="btn danger" disabled={!!busy} onClick={() => setRejecting(true)}>
              <Icon name="x" />
              {t('Reject lesson', 'رفض الدرس')}
            </button>
          )}
        </div>
      )}
      {!anyAction && ['proposed', 'approving', 'shadow', 'failed', 'paused'].includes(l.status) && (
        <p className="small muted desk-lesson-who">
          <Icon name="info" size={13} />
          {view.me.member || view.me.canRun
            ? l.status === 'approving' && l.approvedByMe
              ? t('You approved this lesson. A second person must approve it.', 'لقد اعتمدت هذا الدرس، ويلزم اعتماد شخص ثانٍ.')
              : t('Approvals come from the desk owner, a section head on this desk or an administrator.', 'يعتمد الدروسَ مالكُ المكتب أو رئيس قسم عضو فيه أو مسؤول النظام.')
            : t('You can read lessons on this desk but not change them.', 'يمكنك الاطلاع على دروس هذا المكتب دون تغييرها.')}
        </p>
      )}

      <div className="desk-lesson-grid">
        <section className="card pad desk-lesson-test">
          <div className="desk-sub-head">
            <h3>{t('Test before and after', 'الاختبار قبل وبعد')}</h3>
            {l.test?.jobId && (
              <button className="btn sm ghost" onClick={() => openJob(l.test!.jobId)}>
                <Icon name="list-tree" />
                {t('Steps', 'الخطوات')}
              </button>
            )}
          </div>
          {l.test ? (
            <>
              <p className="tiny muted">
                {t('Run by', 'شغّله')} {tx(person(l.test.by))} · <RelTime at={l.test.at} />
              </p>
              <ScoreBlock split={l.test.labels?.sealed || 'sealed'} score={l.test.sealed} />
              <ScoreBlock split={l.test.labels?.safety || 'safety'} score={l.test.safety} />
              <div className="desk-bsw">
                <span className="ok">
                  <b className="desk-num">{num(l.test.better)}</b> {t('better', 'تحسّنت')}
                </span>
                <span>
                  <b className="desk-num">{num(l.test.same)}</b> {t('same', 'بلا تغيير')}
                </span>
                <span className={l.test.worse ? 'bad' : undefined}>
                  <b className="desk-num">{num(l.test.worse)}</b> {t('worse', 'ساءت')}
                </span>
              </div>
            </>
          ) : (
            <Empty icon="flask-conical" title={l.status === 'testing' ? t('Testing now', 'يجري الاختبار الآن') : t('Not tested yet', 'لم يُختبر بعد')}>
              {l.plan
                ? t(`It will write ${l.plan.edited} letters people corrected and ${l.plan.others} other letters, with and without the lesson.`, `سيكتب ${num(l.plan.edited)} خطابات صحّحها الموظفون و${num(l.plan.others)} خطابات أخرى، مع الدرس ودونه.`)
                : task && t(`It will run on ${task.tests.sealed} sealed and ${task.tests.safety} safety cases, with and without the lesson.`, `سيُشغَّل على ${num(task.tests.sealed)} حالة مختومة و${num(task.tests.safety)} حالة سلامة، مع الدرس ودونه.`)}
            </Empty>
          )}
        </section>

        <section className="card pad desk-lesson-approvals">
          <div className="desk-sub-head">
            <h3>{t('Approvals', 'الموافقات')}</h3>
            <span className="tiny muted">{t(`${l.approvals.length} of ${req} · two different people`, `${num(l.approvals.length)} من ${num(req)} · شخصان مختلفان`)}</span>
          </div>
          <ol className="desk-approvals">
            {slots.map((a, i) => {
              // An empty slot names who is expected: the desk owner first, then any other approver.
              const expectOwner = !a && !ownerApproved && i === firstEmpty;
              return (
                <li key={i} className={cx(a ? 'done' : 'wait')}>
                  {a ? <Avatar name={a.name.en} id={a.by} /> : expectOwner ? <Avatar name={view.desk.ownerName.en} id={view.desk.owner} className="desk-ghost-av" /> : <span className="desk-empty-av"><Icon name="user" size={15} /></span>}
                  <div className="grow">
                    {a ? (
                      <>
                        <b>
                          {tx(a.name)} {a.by === myId && <span className="badge outline">{t('You', 'أنت')}</span>}
                        </b>
                        <div className="tiny muted">
                          <Icon name="check" size={11} /> {t('Approved', 'اعتمد')} · <RelTime at={a.at} />
                        </div>
                        {a.note && (
                          <div className="small" dir="auto">
                            “{a.note}”
                          </div>
                        )}
                      </>
                    ) : (
                      <>
                        <b>{expectOwner ? tx(view.desk.ownerName) : i === 0 ? t('First approver', 'المعتمد الأول') : t('Second approver', 'المعتمد الثاني')}</b>
                        <div className="tiny muted">
                          {l.status === 'approving' ? t('Waiting', 'بانتظار الاعتماد') : l.status === 'rejected' ? t('Not needed', 'لم يعد مطلوبًا') : t('After the test passes', 'بعد نجاح الاختبار')}
                          {' · '}
                          {expectOwner ? t('desk owner', 'مالك المكتب') : t('section head on the desk or administrator', 'رئيس قسم في المكتب أو مسؤول النظام')}
                        </div>
                      </>
                    )}
                  </div>
                  <span className={cx('desk-approval-state', a ? 'ok' : l.status === 'approving' ? 'wait' : '')}>{a ? <Icon name="circle-check" size={18} /> : <Icon name="hourglass" size={16} />}</span>
                </li>
              );
            })}
          </ol>
        </section>
      </div>

      {(l.canary || l.effect) && <ShadowBlock l={l} />}

      {!!l.test?.cases.length && <ChangedCases cases={l.test.cases} />}

      <section>
        <div className="section-title">
          <h2>{t('The edits behind this lesson', 'التعديلات التي بُني عليها الدرس')}</h2>
          <span className="caps">{t(`${l.signalRows.length} signals`, `${num(l.signalRows.length)} إشارات`)}</span>
        </div>
        <ul className="card desk-signal-list flat">
          {l.signalRows.map((s) => (
            <SignalRow key={s.id} s={s} />
          ))}
        </ul>
      </section>

      <DeskModal
        open={rejecting}
        onClose={() => setRejecting(false)}
        title={t('Reject this lesson?', 'رفض هذا الدرس؟')}
        footer={
          <>
            <button className="btn ghost" onClick={() => setRejecting(false)}>
              {t('Cancel', 'إلغاء')}
            </button>
            <button className="btn danger solid" disabled={!!busy} onClick={() => post('reject')}>
              {busy === 'reject' ? <Spinner /> : <Icon name="x" />}
              {t('Reject lesson', 'رفض الدرس')}
            </button>
          </>
        }
      >
        <p className="small muted mb-8">{t('Sullam stops proposing it. Your reason is written to the Ledger.', 'يتوقف سُلّم عن اقتراحه، ويُسجَّل السبب في السجل الموثّق.')}</p>
        <textarea className="textarea" rows={3} value={note} onChange={(e) => setNote(e.target.value)} placeholder={t('Why? (optional)', 'لماذا؟ (اختياري)')} dir="auto" autoFocus />
      </DeskModal>
    </div>
  );
}

/** One score as two rows of cells: passing cases before and after the lesson. */
function ScoreBlock({ split, score }: { split: string; score: Score }) {
  const { t, tx, num } = useI18n();
  const meta = SPLIT[split] || SPLIT.sealed;
  const gained = score.after - score.before;
  const cells = (n: number, after?: boolean) => (
    <span className="desk-cells" aria-hidden>
      {Array.from({ length: score.total }).map((_, i) => (
        <i key={i} className={cx(i < n && 'on', after && i >= score.before && i < n && 'new', after && i >= n && i < score.before && 'lost')} />
      ))}
    </span>
  );
  return (
    <div className={cx('desk-score', split === 'others' ? 'safety' : split === 'edited' ? 'sealed' : split)}>
      <div className="desk-score-head">
        <b>{tx(meta)}</b>
        <span className="tiny muted">{tx(meta.help)}</span>
      </div>
      <div className="desk-score-big" aria-label={t(`${score.before} to ${score.after} of ${score.total} passed`, `من ${score.before} إلى ${score.after} من ${score.total} ناجحة`)}>
        <span className="desk-num before">{num(score.before)}</span>
        <Icon name="arrow-right" size={18} className="flip-rtl" />
        <span className={cx('desk-num after', score.after === score.total && 'full')}>{num(score.after)}</span>
        <span className="muted">{t(`of ${score.total}`, `من ${num(score.total)}`)}</span>
        {gained !== 0 && <span className={cx('desk-gain', gained < 0 && 'bad')}>{gained > 0 ? `+${num(gained)}` : num(gained)}</span>}
      </div>
      <div className="desk-cells-rows">
        <span className="tiny muted">{t('Before', 'قبل')}</span>
        {cells(score.before)}
        <span className="tiny muted">{t('After', 'بعد')}</span>
        {cells(score.after, true)}
      </div>
    </div>
  );
}

function ShadowBlock({ l }: { l: Lesson }) {
  const { t, num } = useI18n();
  const c = l.canary;
  const e = l.effect;
  return (
    <section className="card pad desk-shadow">
      <div className="desk-sub-head">
        <h3>{l.status === 'active' ? t('Shadow check passed, now live', 'اجتاز فحص الظل وأصبح مفعّلًا') : t('Shadow check', 'فحص الظل')}</h3>
        <span className="tiny muted">
          {l.status === 'active'
            ? t('Checked on recent cases with and without the lesson before it went live.', 'فُحص على حالات حديثة مع الدرس ودونه قبل تفعيله.')
            : t('Recent cases decided with and without the lesson; nothing changes during the check.', 'حالات حديثة تُقرَّر مع الدرس ودونه، ولا يتغير شيء أثناء الفحص.')}
        </span>
      </div>
      {c && (
        <>
          <div className="desk-canary" role="list">
            {Array.from({ length: c.total }).map((_, i) => {
              const x = c.cases[i];
              return (
                <span key={i} role="listitem" className={cx('desk-canary-cell', !x && 'todo', x?.regression && 'bad', x?.changed && !x.regression && 'changed')} title={x ? `${x.ref}${x.note ? ` · ${x.note}` : ''}` : t('Not yet seen', 'لم تُفحص بعد')}>
                  {x ? <span className="mono">{x.ref.slice(-4)}</span> : <span>·</span>}
                </span>
              );
            })}
          </div>
          <div className="desk-bsw">
            <span>
              <b className="desk-num">{num(c.seen)}</b> {t(`of ${c.total} seen`, `من ${num(c.total)} فُحصت`)}
            </span>
            <span>
              <b className="desk-num">{num(c.seen - c.changed - c.regressions)}</b> {t('same result', 'النتيجة نفسها')}
            </span>
            <span className="accent">
              <b className="desk-num">{num(c.changed)}</b> {t('letter improved', 'تحسّن الخطاب')}
            </span>
            <span className={c.regressions ? 'bad' : undefined}>
              <b className="desk-num">{num(c.regressions)}</b> {t('regressions', 'حالات تراجع')}
            </span>
          </div>
          {c.cases.some((x) => x.changed && x.note) && (
            <ul className="desk-canary-notes">
              {c.cases
                .filter((x) => x.changed && x.note)
                .map((x) => (
                  <li key={x.ref} className={x.regression ? 'bad' : undefined}>
                    <span className="mono tiny">{x.ref}</span>
                    <span className="small" dir="auto">
                      {x.note}
                    </span>
                  </li>
                ))}
            </ul>
          )}
        </>
      )}
      {e && l.status === 'active' && (
        <div className="desk-effect">
          {e.safety?.after && (
            <div>
              <span className="caps">{t('Safety cases on the task', 'حالات السلامة في المهمة')}</span>
              <div className="desk-effect-v">
                <span className="desk-num">
                  {num(e.safety.before?.passed)}/{num(e.safety.before?.total)}
                </span>
                <Icon name="arrow-right" size={14} className="flip-rtl" />
                <span className="desk-num after">
                  {num(e.safety.after.passed)}/{num(e.safety.after.total)}
                </span>
              </div>
            </div>
          )}
          {e.sealed && (
            <div>
              <span className="caps">{t('Sealed set', 'المجموعة المختومة')}</span>
              <div className="desk-effect-v">
                <span className="desk-num">
                  {num(e.sealed.before)}/{num(e.sealed.total)}
                </span>
                <Icon name="arrow-right" size={14} className="flip-rtl" />
                <span className="desk-num after">
                  {num(e.sealed.after)}/{num(e.sealed.total)}
                </span>
              </div>
            </div>
          )}
          <div>
            <span className="caps">{t('Now a desk rule', 'أصبح قاعدة للمكتب')}</span>
            <div className="small">{t('Waiting drafts were updated to follow it.', 'حُدّثت المسودات المنتظرة لتلتزم به.')}</div>
          </div>
        </div>
      )}
    </section>
  );
}

function ChangedCases({ cases }: { cases: TestCaseResult[] }) {
  const { t, num, lang } = useI18n();
  const [show, setShow] = useState<'en' | 'ar'>(lang);
  return (
    <section>
      <div className="section-title">
        <h2>{t('Cases the lesson changed', 'الحالات التي غيّرها الدرس')}</h2>
        <Seg value={show} onChange={setShow} options={[{ id: 'en', label: 'English' }, { id: 'ar', label: 'العربية' }]} className="desk-seg-sm" />
      </div>
      <div className="card desk-cases">
        {cases.map((c) => (
          <details key={c.id} className="desk-case">
            <summary>
              <span className="mono small">{c.ref}</span>
              <span className="grow ellipsis" dir="auto">
                {(lang === 'ar' && c.business_ar) || c.business}
              </span>
              <Badge tone="outline">{t(SPLIT[c.split]?.en || c.split, SPLIT[c.split]?.ar)}</Badge>
              <span className="desk-case-pf">
                <PassMark pass={c.before.pass} />
                <Icon name="arrow-right" size={12} className="flip-rtl" />
                <PassMark pass={c.after.pass} />
              </span>
            </summary>
            <div className="desk-case-body">
              {c.before.problems.length > 0 && (
                <p className="small">
                  <span className="muted">{t('Problem before: ', 'المشكلة قبل الدرس: ')}</span>
                  {c.before.problems.join(' · ')}
                </p>
              )}
              {c.after.problems.length > 0 && (
                <p className="small desk-bad-text">
                  <span className="muted">{t('Problem after: ', 'المشكلة بعد الدرس: ')}</span>
                  {c.after.problems.join(' · ')}
                </p>
              )}
              <DiffView diff={show === 'ar' ? c.diffAr : c.diff} compact />
            </div>
          </details>
        ))}
      </div>
      <p className="tiny muted mt-8">{t(`Showing ${cases.length} cases whose letter or result changed. All other cases gave the same result.`, `تظهر ${num(cases.length)} حالات تغيّر خطابها أو نتيجتها، وأعطت بقية الحالات النتيجة نفسها.`)}</p>
    </section>
  );
}

function PassMark({ pass }: { pass: boolean }) {
  const { t } = useI18n();
  return (
    <span className={cx('desk-pass', pass ? 'ok' : 'bad')}>
      <Icon name={pass ? 'check' : 'x'} size={12} />
      {pass ? t('Pass', 'ناجحة') : t('Fail', 'غير ناجحة')}
    </span>
  );
}
