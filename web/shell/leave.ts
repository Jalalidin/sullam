// Leaving Sullam on this device. On a computer that is signing out. A paired phone has no way to sign
// in again by itself, so there it means unpairing, and asks first.
import { useI18n } from '../lib/i18n.tsx';
import { useSession } from '../lib/session.tsx';
import { confirmDialog } from '../ui/index.tsx';

export function useLeave() {
  const { t } = useI18n();
  const { me, signOut } = useSession();
  const phone = me?.door === 'phone';
  return {
    label: phone ? t('Unpair this phone', 'إلغاء ربط هذا الهاتف') : t('Sign out', 'تسجيل الخروج'),
    leave: async () => {
      if (!phone) return signOut();
      const ok = await confirmDialog({
        title: t('Unpair this phone?', 'إلغاء ربط هذا الهاتف؟'),
        body: t('Sullam stops working here. To use it on this phone again, pair it from your Mac: Settings, then Phone.', 'يتوقف سُلّم عن العمل هنا. لاستخدامه على هذا الهاتف مجددًا، اربطوه من الماك: الإعدادات ثم الهاتف.'),
        confirm: t('Unpair', 'إلغاء الربط'),
        danger: true,
      });
      if (ok) await signOut();
    },
  };
}
