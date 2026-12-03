// Settings → Tools and access, in the Mac app only: what macOS allows Sullam (stage 10). macOS decides
// about the microphone (and, later, calendars, other apps and the screen) for the whole app, and only the
// person can change that, in System Settings. This card shows what macOS says, offers macOS's own
// question when it has never been asked, a way to try the microphone, and whether the app's signature
// lets macOS remember these answers after an update.
import { useEffect, useRef, useState } from 'react';
import { useI18n } from '../../lib/i18n.tsx';
import { desktop, type MacAccess, type PrivacyState } from '../../lib/desktop.ts';
import { Badge, Icon, Spinner, toast } from '../../ui/index.tsx';
import { MicError, openMic, type Mic } from '../../voice/capture.ts';
import { micHelp } from '../../voice/mic-help.ts';

/** Only in the Mac app's main window, and only when the app is new enough to say. */
export const showMacAccess = () => !!desktop?.privacy && desktop.platform === 'darwin' && desktop.window !== 'quick' && desktop.mode !== 'welcome';

export function MacAccessCard() {
  const { t } = useI18n();
  const [s, setS] = useState<PrivacyState | null>(null);
  const [busy, setBusy] = useState(false);
  const read = () =>
    desktop?.privacy
      ?.get()
      .then((v) => v && setS(v))
      .catch(() => {});
  useEffect(() => {
    void read();
    // Back from System Settings: what macOS says may have changed.
    const again = () => document.visibilityState === 'visible' && void read();
    document.addEventListener('visibilitychange', again);
    window.addEventListener('focus', again);
    return () => {
      document.removeEventListener('visibilitychange', again);
      window.removeEventListener('focus', again);
    };
  }, []);
  if (!s) return null;

  const run = async (fn: () => Promise<PrivacyState | null> | undefined) => {
    setBusy(true);
    try {
      const v = await fn();
      if (v) setS(v);
    } finally {
      setBusy(false);
    }
  };
  const mic = s.microphone;
  const word: Record<MacAccess, [string, 'ok' | 'attention' | 'danger' | 'info']> = {
    granted: [t('Allowed', 'مسموح'), 'ok'],
    'not-determined': [t('Not asked yet', 'لم يُسأل بعد'), 'attention'],
    denied: [t('Blocked in System Settings', 'محظور في إعدادات النظام'), 'danger'],
    restricted: [t('Limited by this Mac', 'مقيّد على هذا الماك'), 'danger'],
    unknown: [t('macOS did not say', 'لم يُخبر macOS'), 'info'],
  };
  const sign = s.signing;
  return (
    <section className="card set-card">
      <div className="set-row">
        <div className="set-txt">
          <b>{t('What macOS allows Sullam', 'ما يسمح به macOS لسُلّم')}</b>
          <span>{t('macOS decides these for the whole app. You change them in System Settings.', 'يقرّرها macOS للتطبيق كله. وتغيّرها أنت من إعدادات النظام.')}</span>
        </div>
      </div>
      <div className="set-row">
        <div className="set-txt">
          <b className="row gap-4">
            <Icon name="mic" size={15} />
            {t('Microphone', 'الميكروفون')} <Badge tone={word[mic][1]}>{word[mic][0]}</Badge>
          </b>
          <span>{t('For dictation, calls and meetings. Sullam listens only while one of them is on.', 'للإملاء والمكالمات والاجتماعات. لا يستمع سُلّم إلا أثناء أحدها.')}</span>
          <MicTest />
        </div>
        <div className="row wrap justify-end set-keys">
          {busy && <Spinner />}
          {mic === 'not-determined' && (
            <button type="button" className="btn sm primary" disabled={busy} onClick={() => void run(() => desktop?.privacy?.ask('microphone'))}>
              {t('Allow', 'سماح')}
            </button>
          )}
          {(mic === 'denied' || mic === 'restricted' || mic === 'unknown') && (
            <button type="button" className="btn sm" onClick={() => desktop?.privacy?.open('microphone')}>
              <Icon name="external-link" size={14} />
              {t('Open settings', 'فتح الإعدادات')}
            </button>
          )}
          {s.canReset && mic !== 'not-determined' && (
            <button
              type="button"
              className="btn sm ghost"
              disabled={busy}
              title={t('macOS forgets its answer for Sullam and asks again', 'ينسى macOS إجابته لسُلّم ويسأل من جديد')}
              onClick={() =>
                void run(async () => {
                  const v = await desktop?.privacy?.reset('microphone');
                  if (v?.microphone === 'granted') toast(t('The microphone is allowed.', 'الميكروفون مسموح.'));
                  return v ?? null;
                })
              }
            >
              {t('Ask again', 'اسأل من جديد')}
            </button>
          )}
        </div>
      </div>
      <div className="set-row">
        <div className="set-txt">
          <b className="row gap-4">
            <Icon name="badge-check" size={15} />
            {t('App signature', 'توقيع التطبيق')}{' '}
            {sign.kind === 'certificate' ? (
              <Badge tone="ok">{sign.signer || t('Signed', 'موقّع')}</Badge>
            ) : sign.kind === 'adhoc' ? (
              <Badge tone="attention">{t('This build only', 'لهذا الإصدار فقط')}</Badge>
            ) : sign.kind === 'dev' ? (
              <Badge tone="info">{t('Development', 'نسخة تطوير')}</Badge>
            ) : (
              <Badge tone="danger">{t('Not signed', 'غير موقّع')}</Badge>
            )}
          </b>
          <span>
            {sign.kind === 'certificate'
              ? t('macOS keeps what you allowed when Sullam is updated.', 'يحتفظ macOS بما سمحت به عند تحديث سُلّم.')
              : sign.kind === 'adhoc'
                ? t('macOS treats each update as a new app and forgets what you allowed. Create the certificate “Sullam Local Signing” once in Keychain Access (Certificate Assistant → Create a Certificate, Code Signing, Self-Signed Root); the next update keeps your choices.', 'يعامل macOS كل تحديث كتطبيق جديد وينسى ما سمحت به. أنشئ الشهادة «Sullam Local Signing» مرة واحدة في «الوصول إلى سلسلة المفاتيح» (مساعد الشهادات ← إنشاء شهادة، توقيع الشيفرة، جذر موقّع ذاتيًا)؛ ويحتفظ التحديث التالي باختياراتك.')
                : sign.kind === 'dev'
                  ? t('Running from the source folder.', 'يعمل من مجلد المصدر.')
                  : t('macOS may refuse to remember any permission.', 'قد يرفض macOS تذكّر أي إذن.')}
          </span>
        </div>
      </div>
    </section>
  );
}

/** Five seconds of the microphone, with a meter: the plainest way to see that macOS lets sound through. */
function MicTest() {
  const { t } = useI18n();
  const [state, setState] = useState<'idle' | 'on' | 'heard' | 'done'>('idle');
  const [level, setLevel] = useState(0);
  const mic = useRef<Mic | null>(null);
  const timers = useRef<number[]>([]);
  const stop = () => {
    mic.current?.stop();
    mic.current = null;
    timers.current.forEach((x) => clearTimeout(x));
    timers.current = [];
  };
  useEffect(() => stop, []);
  const start = async () => {
    if (state === 'on') return;
    setState('on');
    setLevel(0);
    let heard = false;
    let peak = 0;
    try {
      mic.current = await openMic(
        (x) => {
          let sum = 0;
          for (let i = 0; i < x.length; i++) sum += x[i] * x[i];
          const rms = Math.sqrt(sum / Math.max(1, x.length));
          peak = Math.max(rms, peak * 0.9);
          if (rms > 0.02) heard = true;
        },
        {
          onSilent: () => {
            stop();
            setState('idle');
            const h = micHelp('silent', t);
            toast(h.text, { tone: 'danger', action: h.action || undefined });
          },
        },
      );
    } catch (e) {
      setState('idle');
      const h = micHelp(e instanceof MicError ? e.kind : 'failed', t);
      toast(h.text, { tone: 'danger', action: h.action || undefined });
      return;
    }
    const tick = window.setInterval(() => {
      setLevel(Math.min(1, Math.sqrt(peak) * 2.4));
      if (heard) setState('heard');
    }, 80);
    timers.current.push(tick as unknown as number);
    timers.current.push(
      window.setTimeout(() => {
        clearInterval(tick);
        stop();
        setLevel(0);
        setState(heard ? 'done' : 'idle');
        if (!heard) toast(t('Sullam heard nothing loud enough. Speak closer to the microphone and try again.', 'لم يسمع سُلّم شيئًا بصوت كافٍ. تحدّث أقرب إلى الميكروفون وحاول مجددًا.'));
      }, 5000),
    );
  };
  return (
    <span className="row gap-4 wrap">
      <button type="button" className="btn sm ghost" onClick={() => void start()} disabled={state === 'on' || state === 'heard'}>
        <Icon name="audio-lines" size={14} />
        {state === 'on' || state === 'heard' ? t('Say something…', 'قل شيئًا…') : t('Try the microphone', 'جرّب الميكروفون')}
      </button>
      {(state === 'on' || state === 'heard') && (
        <span className="set-progress grow" aria-hidden>
          <span style={{ width: `${Math.round(level * 100)}%` }} />
        </span>
      )}
      {(state === 'heard' || state === 'done') && <span className="small">{t('Sullam hears you.', 'سُلّم يسمعك.')}</span>}
    </span>
  );
}
