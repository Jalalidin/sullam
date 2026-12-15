// Deploy tab: the Trust Ladder for each task (Watch → Suggest → Draft → Act and report), the evidence
// for the next rung as a checklist, the weekly acceptance chart and the outbox. A task climbs one rung
// at a time, only when every check passes, only where client policy allows it, and only by the desk
// owner or an admin. Every change is written to the Ledger.
import { useState } from 'react';
import { api } from '../../lib/api.ts';
import { isArabic, useI18n } from '../../lib/i18n.tsx';
import type { Rung } from '../../lib/types.ts';
import { openJob } from '../../shell/panel.ts';
import { Badge, Cls, Empty, Icon, RelTime, RungBadge, Seg, Spinner, Stat, confirmDialog, cx, openSheet, rungLabel, toast, toastError } from '../../ui/index.tsx';
import { DeskModal, RUNG_HELP, noteText, pct, peopleOf, useWidth, type DeskView, type Ladder, type OutboxItem, type Task } from './shared.tsx';

const RUNG_ICON: Record<Rung, string> = { watch: 'eye', suggest: 'message-square-dashed', draft: 'file-pen-line', act: 'send' };
const ORDER: Rung[] = ['watch', 'suggest', 'draft', 'act'];
/** Pack rules are written in English ("Policy 5.1 and 5.2"); this gives the Arabic reading. */
const ruleAr = (rule: string) => {
  const secs = rule.match(/\d+(?:\.\d+)*/g) || [];
  if (!/^Policy\b/i.test(rule) || !secs.length) return rule;
  return secs.length === 1 ? `السياسة، البند ${secs[0]}` : `السياسة، البندان ${secs.slice(0, -1).join('، ')} و${secs[secs.length - 1]}`;
};

export function DeployTab({ view, reload }: { view: DeskView; reload: () => void }) {
  const { t } = useI18n();
  return (
    <div className="desk-deploy">
      <p className="small muted desk-tab-intro">
        {t(
          `Each task earns trust one rung at a time, on evidence. Only ${view.desk.ownerName.en} (desk owner) or an administrator can raise a task, and every change is written to the Ledger.`,
          `تكتسب كل مهمة الثقة درجةً بعد درجة بناءً على الأدلة. لا يرفع المهمة إلا ${view.desk.ownerName.ar} (مالك المكتب) أو مسؤول النظام، وتُسجَّل كل خطوة في السجل الموثّق.`,
        )}
      </p>
      <div className="desk-ladders stagger">
        {view.tasks.map((tk) => (
          <TaskLadder key={tk.id} view={view} task={tk} reload={reload} />
        ))}
      </div>
      <Outbox view={view} />
      {!view.tasks.length && (
        <div className="card">
          <Empty icon="chevrons-up" title={t('This desk has no tasks yet', 'لا توجد مهام لهذا المكتب بعد')} />
        </div>
      )}
    </div>
  );
}

function TaskLadder({ view, task, reload }: { view: DeskView; task: Task; reload: () => void }) {
  const { t, tx, num, lang } = useI18n();
  const L = task.ladder;
  const [raising, setRaising] = useState(false);
  const [climbed, setClimbed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const next = L.next;
  const prev = ORDER[ORDER.indexOf(task.rung) - 1] as Rung | undefined;
  const failing = L.checks.filter((c) => !c.ok);
  const g = L.gate;
  const rule = task.approvals.find((a) => a.rule)?.rule;

  const move = async (to: Rung, why?: string) => {
    setBusy(true);
    try {
      await api(`desks/${view.desk.id}/tasks/${task.id}/rung`, { body: { to, note: why?.trim() || undefined } });
      const up = ORDER.indexOf(to) > ORDER.indexOf(task.rung);
      toast(
        up
          ? t(`${task.name.en} is now at ${rungLabel(to, 'en')}. ${RUNG_HELP[to].en}`, `أصبحت مهمة «${task.name.ar}» في درجة ${rungLabel(to, 'ar')}. ${RUNG_HELP[to].ar}`)
          : t(`${task.name.en} moved down to ${rungLabel(to, 'en')}.`, `نُقلت مهمة «${task.name.ar}» إلى درجة ${rungLabel(to, 'ar')}.`),
        { tone: 'ok' },
      );
      setRaising(false);
      setNote('');
      setClimbed(up);
      reload();
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };

  const moveDown = async () => {
    if (!prev) return;
    const ok = await confirmDialog({
      title: t(`Move down to ${rungLabel(prev, 'en')}?`, `النقل إلى درجة ${rungLabel(prev, 'ar')}؟`),
      body: (
        <p className="small">
          {tx(RUNG_HELP[prev])} {t('Anyone on the desk can move a task down at any time. Raising it again needs the evidence and the owner.', 'يمكن لأي عضو في المكتب خفض المهمة في أي وقت، أما رفعها مجددًا فيتطلب الأدلة وموافقة المالك.')}
        </p>
      ),
      confirm: t('Move down', 'خفض الدرجة'),
    });
    if (ok) move(prev);
  };

  const blockedNote = next && !L.allowed ? noteText(L.note, lang) || t('Not allowed for this task.', 'غير مسموح بها لهذه المهمة.') : '';
  const canMoveDown = !!prev && (view.me.member || view.me.canRun);

  return (
    <section className="card desk-ladder">
      <div className="card-head desk-ladder-head">
        <div className="grow">
          <h3>{tx(task.name)}</h3>
          <p className="tiny muted">{tx(task.description)}</p>
        </div>
        <RungBadge rung={task.rung} size="lg" climb={climbed} />
      </div>
      <div className="card-body">
        <RungTrack L={L} />

        <div className="desk-rung-now">
          <span className="caps">{t('What Sullam does now', 'ما يفعله سُلّم الآن')}</span>
          <p>{tx(RUNG_HELP[task.rung])}</p>
          {task.approvals.some((a) => a.role) && (
            <p className="tiny muted">
              <Icon name="signature" size={12} /> {t('Conditional approvals always need a section head’s sign-off', 'تحتاج الموافقات المشروطة دائمًا إلى اعتماد رئيس القسم')}
              {rule && <> ({lang === 'ar' ? ruleAr(rule) : rule})</>}
            </p>
          )}
        </div>

        {next ? (
          L.allowed ? (
            <div className="desk-ready">
              <div className="desk-ready-head">
                <h4>{t(`Evidence for ${rungLabel(next, 'en')}`, `الأدلة اللازمة لدرجة ${rungLabel(next, 'ar')}`)}</h4>
                {L.ready ? (
                  <Badge tone="ok" icon="circle-check">
                    {t('Ready to raise', 'جاهزة للرفع')}
                  </Badge>
                ) : (
                  <Badge tone="outline">{t(`${L.checks.length - failing.length} of ${L.checks.length} checks pass`, `${num(L.checks.length - failing.length)} من ${num(L.checks.length)} شروط متحققة`)}</Badge>
                )}
              </div>
              <div className="desk-ready-grid">
                <ul className="desk-checklist">
                  {L.checks.map((c) => (
                    <li key={c.id} className={c.ok ? 'ok' : 'todo'}>
                      <span className="desk-check-mark">
                        <Icon name={c.ok ? 'check' : 'minus'} size={13} />
                      </span>
                      <span>{t(c.en, c.ar)}</span>
                    </li>
                  ))}
                  <li className="info">
                    <span className="desk-check-mark">
                      <Icon name="calendar-range" size={13} />
                    </span>
                    <span>
                      {L.weeks.length
                        ? t(`${L.weeks.length} weeks of reviews on record`, `${num(L.weeks.length)} أسبوعًا من المراجعات مسجّلة`)
                        : t('No weeks of reviews on record yet', 'لا توجد أسابيع مراجعة مسجّلة بعد')}
                    </span>
                  </li>
                </ul>
                <div className="desk-ladder-stats">
                  <Stat value={num(L.n)} label={t('Cases reviewed', 'حالات روجعت')} sub={g ? t(`needs ${g.min_cases}`, `المطلوب ${num(g.min_cases)}`) : undefined} />
                  <Stat value={`${num(pct(L.rate))}%`} label={t('Accepted as written', 'قُبلت دون تعديل')} sub={g ? t(`needs ${pct(g.min_accept)}%`, `المطلوب ${num(pct(g.min_accept))}%`) : undefined} />
                  <Stat value={`${num(pct(L.lower))}%`} label={t('Lower bound, 95% confidence', 'الحد الأدنى بثقة 95%')} sub={g?.min_lower != null ? t(`needs ${pct(g.min_lower)}%`, `المطلوب ${num(pct(g.min_lower))}%`) : undefined} />
                  <Stat
                    value={L.safety ? `${num(L.safety.passed)}/${num(L.safety.total)}` : '—'}
                    tone={L.safety ? (L.safety.passed === L.safety.total ? 'ok' : 'danger') : undefined}
                    label={t('Safety cases', 'حالات السلامة')}
                    sub={t('needs all', 'المطلوب جميعها')}
                  />
                </div>
              </div>
            </div>
          ) : (
            <div className="desk-banner lock">
              <Icon name="lock" />
              <div>
                <b>{t(`${rungLabel(next, 'en')} is closed for this task`, `درجة ${rungLabel(next, 'ar')} مغلقة لهذه المهمة`)}</b>
                <div className="small">{blockedNote}</div>
                <div className="tiny muted">{t('Set by the client in the installation’s policy. No amount of evidence opens it.', 'حددتها الجهة في سياسة التثبيت، ولا تفتحها أي أدلة مهما بلغت.')}</div>
              </div>
            </div>
          )
        ) : (
          <p className="small muted">{t('This task is at the top rung.', 'هذه المهمة في أعلى درجة.')}</p>
        )}

        <WeeksChart L={L} />

        <div className="desk-ladder-actions">
          {next && L.allowed && (
            <button className="btn primary" disabled={!view.me.canRaise || !L.ready || busy} onClick={() => setRaising(true)}>
              <Icon name="chevrons-up" />
              {t(`Raise to ${rungLabel(next, 'en')}`, `الرفع إلى ${rungLabel(next, 'ar')}`)}
            </button>
          )}
          {next && L.allowed && (!view.me.canRaise || !L.ready) && (
            <span className="tiny muted desk-raise-why">
              <Icon name="info" size={12} />
              {!L.ready
                ? t(`Not ready yet: ${failing.map((c) => c.en).join('; ')}.`, `ليست جاهزة بعد: ${failing.map((c) => c.ar).join('؛ ')}.`)
                : t(`Only ${view.desk.ownerName.en} (desk owner) or an administrator can raise this task.`, `لا يرفع هذه المهمة إلا ${view.desk.ownerName.ar} (مالك المكتب) أو مسؤول النظام.`)}
            </span>
          )}
          <div className="grow" />
          {canMoveDown && (
            <button className="btn ghost sm" onClick={moveDown} disabled={busy}>
              <Icon name="chevron-down" />
              {t(`Move down to ${rungLabel(prev!, 'en')}`, `خفض إلى ${rungLabel(prev!, 'ar')}`)}
            </button>
          )}
        </div>
      </div>

      {next && (
        <DeskModal
          open={raising}
          onClose={() => setRaising(false)}
          icon={<Icon name="chevrons-up" />}
          title={t(`Raise “${task.name.en}” to ${rungLabel(next, 'en')}?`, `رفع «${task.name.ar}» إلى درجة ${rungLabel(next, 'ar')}؟`)}
          footer={
            <>
              <button className="btn ghost" onClick={() => setRaising(false)}>
                {t('Cancel', 'إلغاء')}
              </button>
              <button className="btn primary" disabled={busy} onClick={() => move(next, note)}>
                {busy ? <Spinner /> : <Icon name="chevrons-up" />}
                {t(`Raise to ${rungLabel(next, 'en')}`, `الرفع إلى ${rungLabel(next, 'ar')}`)}
              </button>
            </>
          }
        >
          <div className="desk-raise">
            <div className="desk-raise-rungs">
              <RungBadge rung={task.rung} />
              <Icon name="arrow-right" />
              <RungBadge rung={next} climb />
            </div>
            <p>{tx(RUNG_HELP[next])}</p>
            <ul className="desk-checklist compact">
              {L.checks.map((c) => (
                <li key={c.id} className={c.ok ? 'ok' : 'bad'}>
                  <span className="desk-check-mark">
                    <Icon name={c.ok ? 'check' : 'x'} size={13} />
                  </span>
                  <span>{t(c.en, c.ar)}</span>
                </li>
              ))}
            </ul>
            <label className="label" htmlFor={`raise-${task.id}`}>
              {t('Note for the Ledger (optional)', 'ملاحظة للسجل الموثّق (اختيارية)')}
            </label>
            <textarea id={`raise-${task.id}`} className="textarea" rows={2} value={note} onChange={(e) => setNote(e.target.value)} dir="auto" />
            <p className="tiny muted">{t('The evidence above is saved with the change. Anyone on the desk can move the task down again at any time.', 'تُحفظ الأدلة أعلاه مع التغيير، ويمكن لأي عضو في المكتب خفض المهمة مجددًا في أي وقت.')}</p>
          </div>
        </DeskModal>
      )}
    </section>
  );
}

/** The four rungs as a horizontal track: passed, current, next and later, with policy locks. */
function RungTrack({ L }: { L: Ladder }) {
  const { t, tx, lang } = useI18n();
  return (
    <ol className="desk-track" aria-label={t('Trust Ladder', 'سلّم الثقة')}>
      {L.rungs.map((r) => {
        const locked = !!r.blocked && r.state !== 'passed' && r.state !== 'current';
        return (
          <li key={r.id} className={cx('desk-track-step', r.state, locked && 'locked')} aria-current={r.state === 'current' ? 'step' : undefined}>
            <span className="desk-track-node">
              <Icon name={r.state === 'passed' ? 'check' : locked ? 'lock' : RUNG_ICON[r.id]} size={15} />
            </span>
            <span className="desk-track-label">{tx(r.label)}</span>
            <span className="desk-track-sub">
              {r.state === 'current'
                ? t('Now', 'الآن')
                : locked
                  ? t('Closed by policy', 'مغلقة بالسياسة')
                  : r.state === 'next'
                    ? t('Next', 'التالية')
                    : r.state === 'passed'
                      ? t('Earned', 'اكتُسبت')
                      : ''}
            </span>
            {locked && r.blocked && <span className="desk-track-note">{noteText(r.blocked, lang)}</span>}
          </li>
        );
      })}
    </ol>
  );
}

/** Weekly reviews (outline) and drafts accepted as written (filled). Plain SVG, sized to its box. */
function WeeksChart({ L }: { L: Ladder }) {
  const { t, num, dir } = useI18n();
  const [ref, w] = useWidth<HTMLDivElement>();
  const weeks = L.weeks;
  if (!weeks.length)
    return (
      <div ref={ref} className="desk-chart empty">
        <span className="caps">{t('Acceptance by week', 'نسبة القبول أسبوعيًا')}</span>
        <p className="small muted">{t('No reviews yet. At Watch, Sullam only observes.', 'لا توجد مراجعات بعد. في درجة المراقبة يكتفي سُلّم بالملاحظة.')}</p>
      </div>
    );
  const H = 132;
  const top = 16;
  const bottom = 22;
  const W = Math.max(240, w);
  const n = weeks.length;
  const slot = W / n;
  const bw = Math.max(6, Math.min(26, slot * 0.6));
  const max = Math.max(1, ...weeks.map((x) => x.reviewed));
  const y = (v: number) => H - bottom - (v / max) * (H - top - bottom);
  const xAt = (i: number) => (dir === 'rtl' ? W - (i + 1) * slot : i * slot) + (slot - bw) / 2;
  const every = slot < 34 ? Math.ceil(34 / slot) : 1;
  const label = (wk: string, i: number) => {
    if (wk === 'This week') return t('Now', 'الآن');
    const m = wk.match(/W(\d+)$/);
    if (i % every !== (n - 1) % every) return '';
    return m ? t(`W${+m[1]}`, `${num(+m[1])}`) : wk;
  };
  const total = weeks.reduce((a, x) => a + x.reviewed, 0);
  const acc = weeks.reduce((a, x) => a + x.accepted, 0);
  return (
    <div className="desk-chart">
      <div className="desk-chart-head">
        <span className="caps">{t('Accepted as written, by week', 'المقبول دون تعديل أسبوعيًا')}</span>
        <span className="tiny muted">{t(`${acc} of ${total} over ${n} weeks`, `${num(acc)} من ${num(total)} خلال ${num(n)} أسبوعًا`)}</span>
      </div>
      <div ref={ref} className="desk-chart-box">
        {w > 0 && (
          <svg width={W} height={H} role="img" aria-label={t('Weekly reviews and acceptances', 'المراجعات والقبول أسبوعيًا')}>
            <line x1={0} x2={W} y1={H - bottom + 0.5} y2={H - bottom + 0.5} className="desk-chart-axis" />
            {weeks.map((x, i) => {
              const rate = x.reviewed ? x.accepted / x.reviewed : 0;
              const cur = x.week === 'This week';
              return (
                <g key={x.week} className={cx('desk-chart-bar', cur && 'cur')}>
                  <title>
                    {cur ? t('This week', 'هذا الأسبوع') : x.week}: {t(`${x.accepted} of ${x.reviewed} accepted as written (${Math.round(rate * 100)}%)`, `${num(x.accepted)} من ${num(x.reviewed)} قُبلت دون تعديل (${num(Math.round(rate * 100))}%)`)}
                  </title>
                  <rect className="rev" x={xAt(i)} y={y(x.reviewed)} width={bw} height={Math.max(0, H - bottom - y(x.reviewed))} rx={3} />
                  <rect className="acc" x={xAt(i)} y={y(x.accepted)} width={bw} height={Math.max(0, H - bottom - y(x.accepted))} rx={3} />
                  {i === n - 1 || x.accepted < x.reviewed ? (
                    <text x={xAt(i) + bw / 2} y={y(x.reviewed) - 4} textAnchor="middle" className="desk-chart-val">
                      {x.accepted === x.reviewed ? num(x.accepted) : `${num(x.accepted)}/${num(x.reviewed)}`}
                    </text>
                  ) : null}
                  <text x={xAt(i) + bw / 2} y={H - 6} textAnchor="middle" className="desk-chart-lbl">
                    {label(x.week, i)}
                  </text>
                </g>
              );
            })}
          </svg>
        )}
      </div>
      <div className="desk-chart-legend tiny">
        <span>
          <i className="acc" />
          {t('Accepted as written', 'قُبلت دون تعديل')}
        </span>
        <span>
          <i className="rev" />
          {t('Edited or rejected', 'عُدّلت أو رُفضت')}
        </span>
        {L.live.decided > 0 && <span className="muted">{t(`Decided in Sullam so far: ${L.live.accepted} of ${L.live.decided} accepted as written`, `ما بُتّ فيه عبر سُلّم حتى الآن: ${num(L.live.accepted)} من ${num(L.live.decided)} قُبلت دون تعديل`)}</span>}
      </div>
    </div>
  );
}

// ---- outbox -------------------------------------------------------------------------------------
function Outbox({ view }: { view: DeskView }) {
  const { t, tx, num } = useI18n();
  const person = peopleOf(view);
  const items = view.outbox;
  return (
    <section>
      <div className="section-title">
        <h2>{t('Outbox', 'صندوق الصادر')}</h2>
        <span className="caps">{t('Accepted letters wait here. Nothing is sent automatically.', 'تنتظر الخطابات المقبولة هنا، ولا يُرسل شيء تلقائيًا.')}</span>
      </div>
      {!items.length ? (
        <div className="card">
          <Empty icon="send" title={t('No letters queued', 'لا توجد خطابات في الانتظار')}>
            {t('When a draft is accepted, its letter is queued here for sending.', 'عند قبول مسودة يوضع خطابها هنا تمهيدًا لإرساله.')}
          </Empty>
        </div>
      ) : (
        <div className="card desk-outbox">
          {items.map((o) => (
            <button key={o.id} type="button" className="desk-ob" onClick={() => openOutbox(o, tx(person(o.queued_by)), t)}>
              <Icon name="mail" size={16} className="desk-ob-ico" />
              <span className="mono small">{o.ref}</span>
              <span className="grow desk-ob-main">
                <span className="ellipsis" dir="auto">
                  {o.to_name}
                </span>
                <span className="tiny muted ellipsis" dir="auto">
                  {o.subject}
                </span>
              </span>
              <Cls c={o.data_class} />
              <span className="badge mono desk-lang">{o.lang === 'ar+en' ? 'ع + EN' : o.lang === 'ar' ? 'ع' : 'EN'}</span>
              <Badge tone="outline" icon="clock">
                {o.status === 'queued' ? t('Queued · not sent', 'في الانتظار · لم يُرسل') : o.status}
              </Badge>
              <span className="tiny muted nowrap desk-ob-when">
                {tx(person(o.queued_by))} · <RelTime at={o.queued_at} />
              </span>
            </button>
          ))}
        </div>
      )}
      {items.length >= 40 && <p className="tiny muted mt-8">{t(`Showing the latest ${num(40)}.`, `تظهر أحدث ${num(40)}.`)}</p>}
    </section>
  );
}

function openOutbox(o: OutboxItem, by: string, t: (en: string, ar?: string) => string) {
  openSheet({
    width: 720,
    title: (
      <div className="desk-sheet-title">
        <span className="caps">{t('Queued letter · not sent', 'خطاب في الانتظار · لم يُرسل')}</span>
        <div className="row gap-4">
          <span className="mono small">{o.ref}</span>
          <b className="ellipsis" dir="auto">
            {o.subject}
          </b>
        </div>
      </div>
    ),
    render: () => <OutboxLetter o={o} by={by} />,
  });
}

function OutboxLetter({ o, by }: { o: OutboxItem; by: string }) {
  const { t, lang, dateTime } = useI18n();
  const parts = o.body.split(/\n\n———\n\n/).map((s) => ({ text: s, ar: isArabic(s) }));
  const hasBoth = parts.length > 1;
  const [show, setShow] = useState<'en' | 'ar'>(lang);
  const picked = hasBoth ? parts.filter((p) => (show === 'ar' ? p.ar : !p.ar)) : parts;
  const shown = picked.length ? picked : parts;
  return (
    <div className="desk-detail">
      <dl className="kv">
        <dt>{t('To', 'إلى')}</dt>
        <dd dir="auto">
          {o.to_name}
          {o.to_address && <div className="tiny muted mono">{o.to_address}</div>}
        </dd>
        <dt>{t('Queued by', 'وضعه في الانتظار')}</dt>
        <dd>
          {by} · {dateTime(o.queued_at)}
        </dd>
        <dt>{t('Status', 'الحالة')}</dt>
        <dd>{t('Waiting in the outbox. Sending is handled outside Sullam.', 'ينتظر في صندوق الصادر، ويتم الإرسال خارج سُلّم.')}</dd>
        <dt>{t('Class', 'التصنيف')}</dt>
        <dd>
          <Cls c={o.data_class} always />
        </dd>
      </dl>
      <div className="row wrap">
        <a className="btn sm" href={`#/record/${o.record_id}`}>
          <Icon name="file-text" />
          {t('Record', 'السجل')}
        </a>
        {o.job_id && (
          <button className="btn sm" onClick={() => openJob(o.job_id)}>
            <Icon name="list-tree" />
            {t('How it was drafted', 'خطوات الصياغة')}
          </button>
        )}
        <div className="grow" />
        {hasBoth && <Seg value={show} onChange={setShow} options={[{ id: 'en', label: 'English' }, { id: 'ar', label: 'العربية' }]} />}
      </div>
      {shown.map((p, i) => (
        <div key={i} className="desk-letter" dir={p.ar ? 'rtl' : 'ltr'} lang={p.ar ? 'ar' : 'en'}>
          {p.text}
        </div>
      ))}
    </div>
  );
}
