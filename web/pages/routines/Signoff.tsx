// The sign-off card: what is being approved, who answers (and in what order), the deadline and,
// for the people asked, Approve / Decline. Used on the record page and in a workflow run. Sullam
// prepares the facts; a person decides. A missed deadline escalates and never approves by itself.
import { useEffect, useState } from 'react';
import { api } from '../../lib/api.ts';
import { useI18n } from '../../lib/i18n.tsx';
import { Avatar, Icon, RelTime, Spinner, cx, toast, toastError } from '../../ui/index.tsx';
import type { ApprovalMode, ApprovalView } from './shared.tsx';
import './signoff.css';

export const MODE_TEXT: Record<ApprovalMode, { en: string; ar: string; icon: string }> = {
  any: { en: 'Any one of them', ar: 'أيٌّ منهم', icon: 'user-check' },
  all: { en: 'Everyone', ar: 'الجميع', icon: 'users' },
  sequence: { en: 'In turn', ar: 'بالتتابع', icon: 'list-checks' },
};

const fmt = (iso: string, lang: string) =>
  new Date(iso).toLocaleString(lang === 'ar' ? 'ar-AE-u-nu-latn' : 'en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

function span(ms: number, t: (en: string, ar?: string) => string) {
  const h = Math.round(Math.abs(ms) / 36e5);
  if (h < 1) return t(`${Math.max(1, Math.round(Math.abs(ms) / 6e4))} min`, `${Math.max(1, Math.round(Math.abs(ms) / 6e4))} دقيقة`);
  if (h < 48) return t(`${h}h`, `${h} ساعة`);
  return t(`${Math.round(h / 24)} days`, `${Math.round(h / 24)} أيام`);
}

/** Time used before the deadline: green until half, violet to the deadline, red once late. */
export function SlaBar({ from, due }: { from: string; due: string }) {
  const { t, lang } = useI18n();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const i = setInterval(() => setNow(Date.now()), 60000);
    return () => clearInterval(i);
  }, []);
  const a = new Date(from).getTime();
  const b = new Date(due).getTime();
  const used = b > a ? (now - a) / (b - a) : 1;
  const late = now > b;
  const tone = late ? 'danger' : used >= 0.5 ? 'attention' : 'ok';
  return (
    <div className={cx('so-sla', tone)}>
      <div className="so-sla-track" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(Math.min(1, used) * 100)} aria-label={t('Time used', 'الوقت المستهلك')}>
        <span style={{ width: `${Math.min(100, Math.max(3, used * 100))}%` }} />
        <i style={{ insetInlineStart: '50%' }} />
        <i style={{ insetInlineStart: '75%' }} />
      </div>
      <div className="so-sla-text tiny">
        <Icon name={late ? 'triangle-alert' : 'alarm-clock'} size={12} />
        {late ? t(`Late by ${span(now - b, t)}`, `متأخر ${span(now - b, t)}`) : t(`${span(b - now, t)} left`, `بقي ${span(b - now, t)}`)}
        <span className="muted">· {t('due', 'الموعد')} {fmt(due, lang)}</span>
      </div>
    </div>
  );
}

function Chain({ v }: { v: ApprovalView }) {
  const { t, tx } = useI18n();
  return (
    <ol className={cx('so-chain', v.mode)} aria-label={t('Who signs off', 'من يعتمد')}>
      {(v.earlier || []).map((p, i) => (
        <li key={`d-${p.by.id}-${i}`} className="ok" title={t('Signed off at an earlier step', 'اعتمد في خطوة سابقة')}>
          <span className="so-person">
            <Avatar name={tx(p.by.name)} id={p.by.id} size="sm" />
            <span className="so-person-mark" aria-hidden>
              <Icon name="check" size={9} strokeWidth={3} />
            </span>
            <span className="small">{tx(p.by.name)}</span>
          </span>
          <Icon name="chevron-right" size={12} className="so-chain-arrow" />
        </li>
      ))}
      {v.approvers.map((p, i) => {
        const st = p.decided === 'approve' ? 'ok' : p.decided === 'reject' ? 'no' : p.now ? 'now' : 'later';
        return (
          <li key={p.id} className={st}>
            {v.mode === 'sequence' && i > 0 && <Icon name="chevron-right" size={12} className="so-chain-arrow" />}
            <span className="so-person">
              <Avatar name={tx(p.name)} id={p.id} size="sm" />
              <span className="so-person-mark" aria-hidden>
                {st === 'ok' ? <Icon name="check" size={9} strokeWidth={3} /> : st === 'no' ? <Icon name="x" size={9} strokeWidth={3} /> : null}
              </span>
              <span className="small">{tx(p.name)}</span>
            </span>
          </li>
        );
      })}
      {v.escalated?.to.map((p) => (
        <li key={`e-${p.id}`} className="now esc">
          <Icon name="corner-down-right" size={12} className="so-chain-arrow" />
          <span className="so-person">
            <Avatar name={tx(p.name)} id={p.id} size="sm" />
            <span className="small">{tx(p.name)}</span>
            <span className="so-esc-tag tiny">{t('escalated', 'صُعّد')}</span>
          </span>
        </li>
      ))}
    </ol>
  );
}

export function SignoffCard({ v, onDone, compact }: { v: ApprovalView; onDone?: () => void; compact?: boolean }) {
  const { t, tx } = useI18n();
  const [declining, setDeclining] = useState(false);
  const [note, setNote] = useState('');
  const [commenting, setCommenting] = useState(false);
  const [busy, setBusy] = useState<'' | 'approve' | 'reject'>('');
  const mode = MODE_TEXT[v.mode];
  const who = v.waitingFor.map((p) => tx(p.name)).join(v.min ? t(', ', '، ') : t(' or ', ' أو '));

  const answer = async (decision: 'approve' | 'reject') => {
    if (decision === 'reject' && !note.trim()) {
      setDeclining(true);
      return;
    }
    if (decision === 'approve' && v.requireComment && !note.trim()) {
      setCommenting(true);
      return;
    }
    setBusy(decision);
    try {
      await api(`routines/runs/${v.runId}/decide`, { body: { decision, comment: note.trim() || undefined } });
      toast(decision === 'approve' ? t('Signed off. The workflow carries on.', 'تم الاعتماد. يواصل سير العمل.') : t('Declined. The reason is noted on the record.', 'رُفض الطلب، وسُجّل السبب على السجل.'), { tone: 'ok' });
      setNote('');
      setDeclining(false);
      setCommenting(false);
      onDone?.();
    } catch (e) {
      toastError(e);
    } finally {
      setBusy('');
    }
  };

  return (
    <section className={cx('card so-card', v.canDecide && 'mine', v.escalated && 'escalated', compact && 'compact')} aria-label={tx(v.title)}>
      <div className="so-head">
        <span className="so-stamp" aria-hidden>
          <Icon name="stamp" size={18} />
        </span>
        <div className="grow">
          <div className="caps so-eyebrow">{v.canDecide ? t('Your sign-off', 'اعتمادك مطلوب') : t('Waiting for sign-off', 'بانتظار الاعتماد')}</div>
          <h3 className="so-title">{tx(v.title)}</h3>
          <div className="tiny muted">
            {t(`From the workflow “${tx(v.routineName)}”`, `من سير العمل «${tx(v.routineName)}»`)} · {t('asked', 'طُلب')} <RelTime at={v.askedAt} />
          </div>
        </div>
        <span className="so-mode tiny" title={t('How many need to sign off', 'عدد المعتمدين المطلوب')}>
          <Icon name={v.min ? 'users' : mode.icon} size={12} />
          {v.min ? t(`${v.approvers.filter((p) => p.decided === 'approve').length} of ${v.min} needed`, `${v.approvers.filter((p) => p.decided === 'approve').length} من ${v.min} مطلوبة`) : t(mode.en, mode.ar)}
        </span>
      </div>

      {v.fields.length > 0 && !compact && (
        <dl className="so-facts">
          {v.fields.map((f) => (
            <div key={f.id} className={cx(f.value.en.length > 48 && 'wide')}>
              <dt>{tx(f.label)}</dt>
              <dd>
                <bdi>{tx(f.value)}</bdi>
              </dd>
            </div>
          ))}
        </dl>
      )}

      {v.because && (
        <p className="so-why tiny">
          <Icon name="scale" size={12} />
          <span>
            {t('Needed because', 'مطلوب لأن')} <bdi>{tx(v.because)}</bdi>
            {v.earlier?.length ? t(`, after ${v.earlier.map((e) => e.by.name.en).join(', ')} signed off.`, `، بعد اعتماد ${v.earlier.map((e) => e.by.name.ar || e.by.name.en).join('، ')}.`) : '.'}
          </span>
        </p>
      )}

      {v.makerChecker && (
        <p className="so-why tiny">
          <Icon name="user-check" size={12} />
          <span>{t('Four-eyes rule: the person who raised this, the person it is for, anyone who changed the amount or the bank details, and anyone who signed an earlier step cannot approve it.', 'قاعدة الاعتماد المزدوج: لا يعتمد الطلب من رفعه، ولا صاحبه، ولا من غيّر المبلغ أو بيانات الحساب، ولا من اعتمد خطوة سابقة.')}</span>
        </p>
      )}

      <div className="so-mid">
        <Chain v={v} />
        {v.dueAt && <SlaBar from={v.escalated?.at || v.askedAt} due={v.dueAt} />}
      </div>

      {v.escalated && (
        <p className="so-note attention tiny">
          <Icon name="arrow-up-right" size={12} />
          {t(
            `The deadline passed, so Sullam asked ${v.escalated.to.map((p) => p.name.en).join(', ')} as well. Nothing was approved automatically.`,
            `انقضى الموعد، فطلب سُلّم أيضًا من ${v.escalated.to.map((p) => p.name.ar || p.name.en).join('، ')}. لم يُعتمد شيء تلقائيًا.`,
          )}
        </p>
      )}

      {v.votes.length > 0 && (
        <ul className="so-votes">
          {v.votes.map((x, i) => (
            <li key={i}>
              <Icon name={x.decision === 'approve' ? 'circle-check' : 'circle-x'} size={14} className={x.decision === 'approve' ? 'ok' : 'danger'} />
              <span className="small grow">
                <b>{tx(x.by.name)}</b> {x.decision === 'approve' ? t('signed off', 'اعتمد') : t('declined', 'رفض')}
                {x.onBehalf.length > 0 && <span className="muted"> {t('on behalf of', 'نيابةً عن')} {x.onBehalf.map((n) => tx(n)).join(', ')}</span>}
                {x.comment && <span className="so-vote-c">“{x.comment}”</span>}
              </span>
              <RelTime at={x.at} className="tiny muted nowrap" />
            </li>
          ))}
        </ul>
      )}

      {v.canDecide ? (
        <div className="so-act">
          {(declining || commenting) && (
            <textarea
              className={cx('textarea so-reason', (declining || v.requireComment) && !note.trim() && 'need')}
              rows={2}
              dir="auto"
              value={note}
              autoFocus
              onChange={(e) => setNote(e.target.value)}
              placeholder={declining ? t('Why are you declining? The person who prepared this will see it, and it is kept on the record.', 'لماذا ترفض؟ سيظهر السبب للموظف وفي السجل.') : v.requireComment ? t('What did you check? A comment is required to approve.', 'ما الذي تحققت منه؟ التعليق مطلوب للاعتماد.') : t('Add a comment (optional)', 'أضف تعليقًا (اختياري)')}
              aria-label={t('Comment', 'تعليق')}
            />
          )}
          <div className="row gap-8 wrap">
            {!declining && !commenting && (
              <button className="btn ghost sm" onClick={() => setCommenting(true)}>
                <Icon name="message-square-plus" />
                {t('Comment', 'تعليق')}
              </button>
            )}
            <span className="grow" />
            {declining && (
              <button className="btn sm" onClick={() => (setDeclining(false), setCommenting(false), setNote(''))} disabled={!!busy}>
                {t('Cancel', 'إلغاء')}
              </button>
            )}
            <button className="btn danger sm" onClick={() => answer('reject')} disabled={!!busy || (declining && !note.trim())}>
              {busy === 'reject' ? <Spinner /> : <Icon name="x" />}
              {declining ? t('Decline with this reason', 'ارفض مع هذا السبب') : t('Decline', 'رفض')}
            </button>
            {!declining && (
              <button className="btn primary sm" onClick={() => answer('approve')} disabled={!!busy || (commenting && v.requireComment && !note.trim())}>
                {busy === 'approve' ? <Spinner /> : <Icon name="check" />}
                {t('Approve', 'اعتماد')}
              </button>
            )}
          </div>
        </div>
      ) : (
        <p className="so-wait tiny muted">
          <Icon name="hourglass" size={12} />
          {who ? t(`Waiting for ${who}.`, `بانتظار ${who}.`) : t('Waiting for an answer.', 'بانتظار الرد.')} {t('Sullam never signs off by itself.', 'سُلّم لا يعتمد بنفسه أبدًا.')}
        </p>
      )}
    </section>
  );
}
