// The routine as three cards that read as sentences: When → Check → Do. Waits sit between the
// steps as pauses, so "draft a letter → wait 3 days → remind the officer" reads like a timeline.
import type { ReactNode } from 'react';
import { useI18n } from '../../lib/i18n.tsx';
import { Icon, cx } from '../../ui/index.tsx';
import { STEP_TEXT, routineIcon, type StepType, type Trigger } from './shared.tsx';

export interface FlowProps {
  trigger: Trigger;
  when: string;
  check: string | null;
  steps: { type: StepType; text: string }[];
  whenExtra?: ReactNode;
  checkExtra?: ReactNode;
  doExtra?: ReactNode;
  className?: string;
}

export function FlowLabel({ kind, icon }: { kind: 'when' | 'check' | 'do'; icon: string }) {
  const { t } = useI18n();
  const text = kind === 'when' ? t('When', 'عندما') : kind === 'check' ? t('Check', 'بشرط') : t('Do', 'نفّذ');
  return (
    <div className="rt-card-label">
      <span className={cx('rt-card-ico', kind === 'check' ? 'cond' : kind)}>
        <Icon name={icon} size={15} />
      </span>
      <span className="caps">{text}</span>
    </div>
  );
}

export function Chain({ steps }: { steps: { type: StepType; text: string }[] }) {
  const { t } = useI18n();
  if (!steps.length) return <p className="small muted">{t('No steps yet.', 'لا توجد خطوات بعد.')}</p>;
  return (
    <ol className="rt-chain">
      {steps.map((s, i) => (
        <li key={i} className={cx('rt-chain-step', s.type)}>
          <span className={cx('rt-step-ico', s.type)} title={t(STEP_TEXT[s.type]?.en || s.type, STEP_TEXT[s.type]?.ar)}>
            <Icon name={STEP_TEXT[s.type]?.icon || 'circle'} size={s.type === 'wait' ? 13 : 15} />
          </span>
          <span className="rt-chain-text">{s.text}</span>
        </li>
      ))}
    </ol>
  );
}

export function Flow({ trigger, when, check, steps, whenExtra, checkExtra, doExtra, className }: FlowProps) {
  const { t } = useI18n();
  const noCheck = trigger.module ? t('No conditions: it acts on every matching record.', 'بلا شروط: يعمل على كل سجل مطابق.') : t('No conditions: it runs every time.', 'بلا شروط: يعمل في كل مرة.');
  return (
    <div className={cx('rt-flow', className)}>
      <section className="rt-card when">
        <FlowLabel kind="when" icon={routineIcon(trigger)} />
        <p className="rt-sentence">{when}</p>
        {whenExtra}
      </section>
      {/* No conditions on a timed workflow says nothing, so the card is left out; on a record
          trigger it still says that every matching record counts. */}
      {(check || checkExtra || trigger.module) && (
        <section className="rt-card cond">
          <FlowLabel kind="check" icon="list-checks" />
          <p className={cx('rt-sentence', !check && 'none')}>{check || noCheck}</p>
          {checkExtra}
        </section>
      )}
      <section className="rt-card do">
        <FlowLabel kind="do" icon="play" />
        <Chain steps={steps} />
        {doExtra}
      </section>
    </div>
  );
}
