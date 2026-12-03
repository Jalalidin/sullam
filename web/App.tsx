import { useEffect } from 'react';
import { onPhone } from './lib/api.ts';
import { I18nProvider, useI18n } from './lib/i18n.tsx';
import { SessionProvider, useSession } from './lib/session.tsx';
import { Shell } from './shell/Shell.tsx';
import { SignIn } from './shell/SignIn.tsx';
import { NewPassword, Setup } from './shell/Setup.tsx';
import { Pair } from './shell/Pair.tsx';
import { Mark, ToastHost, ConfirmHost } from './ui/index.tsx';
import { useRoute } from './lib/router.tsx';
import { desktop } from './lib/desktop.ts';
import { Quick } from './shell/Quick.tsx';

export function App() {
  return (
    <I18nProvider>
      <SessionProvider>
        <Root />
      </SessionProvider>
    </I18nProvider>
  );
}

function Root() {
  const { me, loading, reload } = useSession();
  const { setLang, t } = useI18n();
  const route = useRoute();
  // First visit as a person: open in their own language (the demo opens in Arabic for Noura).
  useEffect(() => {
    const loc = me?.user?.locale;
    if (loc && !localStorage.getItem('sullam.lang')) setLang(loc === 'ar' ? 'ar' : 'en');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [me?.user?.id]);

  // Not reached: try again by itself when the network or the app comes back, as well as on the button.
  const down = !loading && !me;
  useEffect(() => {
    if (!down) return;
    const again = () => document.visibilityState === 'visible' && void reload();
    window.addEventListener('online', again);
    document.addEventListener('visibilitychange', again);
    return () => {
      window.removeEventListener('online', again);
      document.removeEventListener('visibilitychange', again);
    };
  }, [down, reload]);

  // The desktop app's quick-ask window shows the composer alone, whatever else is true.
  if (desktop?.window === 'quick' || route.path === '/quick') return <Quick />;
  if (loading)
    return (
      <div style={{ height: '100dvh', display: 'grid', placeItems: 'center', color: 'var(--ink-3)' }}>
        <Mark size={34} />
      </div>
    );
  // The server could not be reached at all: say so instead of showing a sign-in page that cannot work.
  // On the owner's phone the server is their Mac, and there are three everyday reasons.
  if (!me)
    return onPhone() ? (
      <div className="app-down" role="alert">
        <Mark size={34} />
        <b>{t("Can't reach your Mac", 'تعذّر الوصول إلى الماك')}</b>
        <span>{t('Sullam runs on your Mac. One of these is usually why:', 'يعمل سُلّم على الماك. السبب عادةً أحد هذه:')}</span>
        <ul className="app-down-why">
          <li>{t('Tailscale is off on this phone', 'Tailscale متوقف على هذا الهاتف')}</li>
          <li>{t('Your Mac is asleep or switched off', 'الماك في وضع السكون أو مطفأ')}</li>
          <li>{t('Sullam is closed on your Mac', 'سُلّم مغلق على الماك')}</li>
        </ul>
        <button className="btn primary lg" onClick={() => reload()}>
          {t('Try again', 'إعادة المحاولة')}
        </button>
      </div>
    ) : (
      <div className="app-down" role="alert">
        <Mark size={34} />
        <b>{t('Sullam is not answering', 'سُلّم لا يستجيب')}</b>
        <span>{t('Check your connection, or that the server is running.', 'تحققوا من الاتصال أو من أن الخادم يعمل.')}</span>
        <button className="btn primary" onClick={() => reload()}>
          {t('Try again', 'إعادة المحاولة')}
        </button>
      </div>
    );
  // A phone that is not paired has one thing to do; the Mac's ways of signing in are not for it.
  if (!me.user && me.door === 'phone')
    return (
      <>
        <Pair />
        <ToastHost />
      </>
    );
  if (!me.user)
    return (
      <>
        {me.setupNeeded ? <Setup /> : <SignIn />}
        <ToastHost />
        <ConfirmHost />
      </>
    );
  if (me.mustChangePassword) return <NewPassword />;
  return <Shell />;
}
