// How sensitive a brief or a note is: a small menu beside a send button (the workflow and app designers) or on a
// memory note. Only classes within the person's clearance can be chosen; higher ones go only to models allowed
// them. In a one-person workspace at Internal it shows as a quiet shield, as the class mark does elsewhere.
import { useI18n } from '../lib/i18n.tsx';
import { useSession } from '../lib/session.tsx';
import type { DataClass } from '../lib/types.ts';
import { Cls, cx, Dropdown, Icon, type MenuItem } from './index.tsx';

const CLASSES: DataClass[] = ['internal', 'confidential', 'secret'];
const RANK: Record<string, number> = { public: 0, internal: 1, confidential: 2, secret: 3 };

/** hint: the line under the classes, saying what the class does here (by default: which model drafts it). */
export function ClassPick({ value, onChange, disabled, up, hint }: { value: DataClass; onChange: (c: DataClass) => void; disabled?: boolean; up?: boolean; hint?: string }) {
  const { t } = useI18n();
  const me = useSession()?.me;
  const mine = RANK[me?.user?.clearance || 'internal'] ?? 1;
  const quiet = me?.workspace?.kind === 'personal' && value === 'internal';
  const items: MenuItem[] = [
    { heading: t('How sensitive is this?', 'ما درجة حساسية هذا؟') },
    ...CLASSES.map((c) => ({ label: <Cls c={c} always />, icon: <Icon name={c === value ? 'check' : 'circle-dashed'} />, disabled: RANK[c] > mine, onClick: () => onChange(c) })),
    { heading: hint ?? t('Only a model allowed that class drafts it.', 'لا يصوغه إلا نموذج مسموح له بهذا التصنيف.') },
  ];
  return (
    <Dropdown
      align="start"
      up={up}
      items={items}
      trigger={(_, toggle) => (
        <button type="button" className={cx('btn ghost sm class-pick', quiet && 'quiet')} onClick={toggle} disabled={disabled} title={t('How sensitive this is', 'درجة حساسية هذا')} aria-label={t('How sensitive this is', 'درجة حساسية هذا')}>
          {quiet ? <Icon name="shield" size={14} /> : <Cls c={value} always />}
          <Icon name="chevron-down" size={12} />
        </button>
      )}
    />
  );
}
