// The first screen on a phone that is not paired yet. Sullam runs on the owner's Mac; this phone
// becomes a second screen onto it once it has typed the six digits the Mac shows (Settings → Phone).
// In Safari the screen first says how to put Sullam on the Home Screen, because the app installed
// there is a separate place from the browser and is the one that should be paired.
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ApiError, api } from '../lib/api.ts';
import { useI18n } from '../lib/i18n.tsx';
import { useSession } from '../lib/session.tsx';
import { inApp, phoneKind, phoneName } from '../lib/phone.ts';
import { Icon, Mark, Spinner } from '../ui/index.tsx';
import './pair.css';

export function Pair() {
  const { t, lang, setLang } = useI18n();
  const { reload } = useSession();
  // Opened in the browser: suggest the Home Screen first, unless the person chose to stay here.
  const [here, setHere] = useState(inApp());
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (here) input.current?.focus();
  }, [here]);

  const pair = async (digits: string) => {
    if (busy || digits.length !== 6) return;
    setBusy(true);
    setError('');
    try {
      await api('phone/pair', { body: { code: digits, name: phoneName(), kind: phoneKind() } });
      await reload();
    } catch (e) {
      const wait = e instanceof ApiError && e.status === 429;
      setError(
        e instanceof ApiError && e.status === 0
          ? t("Can't reach your Mac. Check that Tailscale is on, on this phone and on the Mac.", 'تعذّر الوصول إلى الماك. تأكدوا من تشغيل Tailscale على هذا الهاتف وعلى الماك.')
          : wait
            ? t('Too many wrong codes. Wait a minute, then make a new code on your Mac.', 'رموز خاطئة كثيرة. انتظروا دقيقة ثم أنشئوا رمزًا جديدًا على الماك.')
            : t('That code is not right, or it has run out. Make a new one on your Mac.', 'الرمز غير صحيح أو انتهت مدته. أنشئوا رمزًا جديدًا على الماك.'),
      );
      setCode('');
      input.current?.focus();
    } finally {
      setBusy(false);
    }
  };
  const typed = (v: string) => {
    const digits = v.replace(/\D/g, '').slice(0, 6);
    setCode(digits);
    setError('');
    if (digits.length === 6) void pair(digits);
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void pair(code);
  };

  return (
    <div className="pair">
      <button className="btn ghost sm pair-lang" onClick={() => setLang(lang === 'ar' ? 'en' : 'ar')}>
        <Icon name="languages" size={15} />
        {lang === 'ar' ? 'English' : 'العربية'}
      </button>
      <div className="pair-card">
        <span className="signin-mark">
          <Mark size={28} />
        </span>
        {here ? (
          <form onSubmit={submit} className="pair-form">
            <h1>{t('Pair this phone', 'ربط هذا الهاتف')}</h1>
            <p>{t('On your Mac, open Sullam, then Settings, then Phone, and choose “Show a code”.', 'على الماك، افتحوا سُلّم ثم الإعدادات ثم الهاتف، واختاروا «عرض رمز».')}</p>
            <label className="pair-code">
              <span className="sr-only">{t('Six-digit code', 'رمز من ستة أرقام')}</span>
              <input
                ref={input}
                value={code}
                onChange={(e) => typed(e.target.value)}
                inputMode="numeric"
                pattern="[0-9]*"
                autoComplete="one-time-code"
                enterKeyHint="done"
                maxLength={6}
                dir="ltr"
                placeholder="000000"
                aria-invalid={!!error}
                disabled={busy}
              />
            </label>
            {error && (
              <div className="pair-error" role="alert">
                {error}
              </div>
            )}
            <button className="btn primary lg" type="submit" disabled={busy || code.length !== 6}>
              {busy ? <Spinner /> : null}
              {t('Pair', 'ربط')}
            </button>
          </form>
        ) : (
          <div className="pair-form">
            <h1>{t('Add Sullam to your Home Screen', 'أضيفوا سُلّم إلى الشاشة الرئيسية')}</h1>
            <p>{t('It then opens like an app, full screen, and that is where you pair it.', 'عندها يُفتح كتطبيق بملء الشاشة، ومن هناك يتم الربط.')}</p>
            <ol className="pair-steps">
              <li>
                <Icon name="share" size={18} />
                <span>{t('Tap Share at the bottom of Safari.', 'اضغطوا «مشاركة» في أسفل Safari.')}</span>
              </li>
              <li>
                <Icon name="square-plus" size={18} />
                <span>{t('Choose “Add to Home Screen”.', 'اختاروا «إضافة إلى الشاشة الرئيسية».')}</span>
              </li>
              <li>
                <Icon name="smartphone" size={18} />
                <span>{t('Open Sullam from the Home Screen.', 'افتحوا سُلّم من الشاشة الرئيسية.')}</span>
              </li>
            </ol>
            <button className="btn ghost" onClick={() => setHere(true)}>
              {t('Use it in the browser instead', 'استخدامه في المتصفح بدلًا من ذلك')}
            </button>
          </div>
        )}
      </div>
      <p className="pair-foot">{t('Sullam stays on your Mac. This phone reaches it privately through Tailscale.', 'يبقى سُلّم على الماك. يصل إليه هذا الهاتف بشكل خاص عبر Tailscale.')}</p>
    </div>
  );
}
