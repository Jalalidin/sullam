// The phone button at the top right (Home and conversations): starts a call, or brings the call that is
// on forward. Hidden where calls are switched off.
import { useApi } from '../lib/api.ts';
import { useI18n } from '../lib/i18n.tsx';
import { cx, Icon } from '../ui/index.tsx';
import { useCall } from './call.ts';
import { talk } from './start.ts';

export function CallButton({ className }: { className?: string }) {
  const { t } = useI18n();
  const s = useCall();
  const cfg = useApi<{ enabled: boolean }>('voice');
  if (cfg.data?.enabled === false) return null;
  const on = s.status !== 'idle';
  return (
    <button
      type="button"
      className={cx('btn icon ghost call-btn', on && 'on', className)}
      // Inside the tap: a phone only lets sound start here (voice/audio.ts).
      onClick={() => talk()}
      aria-label={on ? t('Show the call', 'عرض المكالمة') : t('Call Sullam', 'اتصل بسُلّم')}
      title={on ? t('Show the call', 'عرض المكالمة') : t('Call: talk with Sullam out loud', 'اتصال: تحدّث مع سُلّم بصوت مسموع')}
    >
      <Icon name={on ? 'audio-lines' : 'phone'} />
      {on && <span className="dot live call-btn-dot" aria-hidden />}
    </button>
  );
}
