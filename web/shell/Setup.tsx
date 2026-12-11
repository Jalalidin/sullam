// First run. Nobody can sign in yet, so the first person to open the app says who it is for: just
// themselves, or a team or organisation they name. Either way they become its first administrator.
// They can also load the sample organisation to look around first. The second step connects a model,
// so the first question already gets a real answer; for one person a pasted key is connected right there,
// without leaving setup. A last step, shown only where there is something to
// switch on and this person may, says what Sullam may use (its own browser, this Mac's apps).
// Also here: the screen that asks for a new password after an administrator set a temporary one.
import { errorText } from '../lib/errors.ts';
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { api, useApi } from '../lib/api.ts';
import { useI18n } from '../lib/i18n.tsx';
import { navigate } from '../lib/router.tsx';
import { useSession } from '../lib/session.tsx';
import { desktop } from '../lib/desktop.ts';
import { Badge, cx, Icon, Mark, Spinner, toast } from '../ui/index.tsx';
import { ConnectModel, nameList, stillChecking } from './ConnectModel.tsx';
import { Hero } from './Hero.tsx';
import { useReady } from './useReady.ts';
import './setup.css';

/** The picture beside each thing Sullam may use, by its id (server/agent/ready.ts). */
const READY_ICON: Record<string, string> = { browser: 'globe', commands: 'square-terminal', screen: 'monitor', calendar: 'calendar', reminders: 'alarm-clock', contacts: 'contact', notes: 'notebook', mail: 'mail' };
/** How setup ends: on a Settings page when the model step asked for one, and with a word about what was connected. */
interface Ending {
  to?: string;
  say?: string;
}

interface SetupInfo {
  needed: boolean;
  code: boolean;
  /** True on this computer (the desktop app): one person can start with a name alone. */
  passwordOptional: boolean;
  sample: boolean;
  /** This computer's account name, offered as the person's name. */
  suggestedName?: string;
}

/** The two-panel frame the sign-in page uses, so first run and sign-in read as one product. */
function Frame({ children, foot, local }: { children: ReactNode; foot?: ReactNode; local: boolean }) {
  const { t, lang, setLang } = useI18n();
  return (
    <div className="signin">
      <section className="signin-art">
        <div className="row gap-12" style={{ position: 'relative' }}>
          <span className="logo">
            <Mark size={30} />
          </span>
          <div style={{ fontWeight: 600, letterSpacing: '0.02em' }}>{t('Sullam', 'سُلّم')}</div>
        </div>
        <Hero local={local} />
      </section>
      <section className="signin-panel">
        <div className="signin-top">
          <button className="btn sm ghost" onClick={() => setLang(lang === 'ar' ? 'en' : 'ar')}>
            <Icon name="languages" />
            {lang === 'ar' ? 'English' : 'العربية'}
          </button>
        </div>
        {children}
        {foot && <p className="tiny muted signin-foot">{foot}</p>}
      </section>
    </div>
  );
}

export function PasswordInput({ id, value, onChange, autoComplete, bad, autoFocus }: { id: string; value: string; onChange: (v: string) => void; autoComplete: string; bad?: boolean; autoFocus?: boolean }) {
  const { t } = useI18n();
  const [show, setShow] = useState(false);
  return (
    <div className="signin-pw">
      <input id={id} className={cx('input lg', bad && 'bad')} type={show ? 'text' : 'password'} autoComplete={autoComplete} dir="ltr" value={value} autoFocus={autoFocus} onChange={(e) => onChange(e.target.value)} />
      <button type="button" className="signin-eye" onClick={() => setShow((s) => !s)} aria-label={show ? t('Hide password', 'إخفاء كلمة المرور') : t('Show password', 'إظهار كلمة المرور')} aria-pressed={show}>
        <Icon name={show ? 'eye-off' : 'eye'} size={17} />
      </button>
    </div>
  );
}

export function Setup() {
  const { reload } = useSession();
  const { t, tx, lang } = useI18n();
  const info = useApi<SetupInfo>('setup');
  const [step, setStep] = useState<'choose' | 'personal' | 'form' | 'sample' | 'model' | 'ready'>('choose');
  // What can be switched on here. Read once the person is signed in, which is from the model step on.
  const ready = useReady(step === 'model' || step === 'ready');
  // Kept while the last step is on screen.
  const [ending, setEnding] = useState<Ending>({});
  // Kept for step 2, which comes after the form is gone.
  const [kind, setKind] = useState<'personal' | 'team'>('personal');
  const [signIn, setSignIn] = useState(false);
  const [org, setOrg] = useState('');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [pw, setPw] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const first = useRef<HTMLInputElement>(null);
  const d = info.data;
  // On this computer Sullam is one person's assistant first: setup opens on their name, and a team or
  // the sample data are links under it. A server asks who the installation is for.
  const local = d ? d.passwordOptional : !!desktop;
  const start = local ? 'personal' : 'choose';

  const personal = step === 'personal';
  // On this computer one person can start with a name alone; a server always needs a sign-in.
  const needsSignIn = !personal || !d?.passwordOptional || signIn;
  useEffect(() => {
    if (!d?.passwordOptional) return;
    setStep((s) => (s === 'choose' ? 'personal' : s));
    if (d.suggestedName) setName((n) => n || d.suggestedName!);
  }, [d?.passwordOptional, d?.suggestedName]);
  useEffect(() => {
    if (step === 'form' || step === 'personal') first.current?.focus();
  }, [step]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!personal && !org.trim()) return setErr(t('Enter the name of your team or organisation.', 'أدخلوا اسم فريقكم أو جهتكم.'));
    if (!name.trim()) return setErr(t('Enter your name.', 'أدخلوا اسمكم.'));
    if (needsSignIn && !email.trim()) return setErr(t('Enter your email.', 'أدخلوا بريدكم الإلكتروني.'));
    if (needsSignIn && (pw || !d?.passwordOptional) && pw.length < 10) return setErr(t('Use at least 10 characters for the password.', 'استخدموا 10 أحرف على الأقل لكلمة المرور.'));
    setBusy(true);
    setErr(null);
    try {
      await api('setup', { body: { kind: personal ? 'personal' : 'team', org: personal ? '' : org.trim(), name: name.trim(), email: needsSignIn ? email.trim() : '', password: needsSignIn ? pw : '', code: code.trim(), locale: lang } });
      // Signed in from here on. The app opens once a model is connected, or the step is skipped.
      setKind(personal ? 'personal' : 'team');
      setBusy(false);
      setStep('model');
    } catch (e2) {
      setErr(errorText(e2));
      setBusy(false);
    }
  };
  // Leaves setup: the app opens.
  const finish = (end: Ending) => {
    if (end.say) toast(end.say, { tone: 'ok' });
    if (end.to) navigate(end.to, { replace: true });
    void reload();
  };
  // After the model step: what Sullam may use, where there is something to switch on and this person may.
  const next = async (end: Ending) => {
    const v = await ready.read();
    if (!v?.canSwitch || !v.capabilities.length) return finish(end);
    setEnding(end);
    setStep('ready');
  };
  const loadSample = async () => {
    setStep('sample');
    setErr(null);
    try {
      await api('setup/sample', { body: {} });
      await reload();
    } catch (e2) {
      setErr(errorText(e2));
      setStep(start);
    }
  };

  return (
    <Frame local={local} foot={t('You can change everything later in Settings.', 'يمكن تغيير كل شيء لاحقًا من الإعدادات.')}>
      <div className={cx('signin-card', (step === 'model' || step === 'ready') && 'wide')} key={step}>
        <span className="signin-mark">
          <Mark size={28} />
        </span>
        {info.error && !d ? (
          <>
            <h2>{t('Sullam is not answering', 'سُلّم لا يستجيب')}</h2>
            <p className="signin-org">{t('Check that the server is running, then try again.', 'تأكدوا أن الخادم يعمل ثم أعيدوا المحاولة.')}</p>
            <button className="btn primary lg signin-btn" onClick={() => info.reload()}>
              <Icon name="refresh-cw" />
              {t('Try again', 'إعادة المحاولة')}
            </button>
          </>
        ) : !d ? (
          <div className="col" style={{ gap: 10 }}>
            <div className="skeleton signin-skel" />
            <div className="skeleton signin-skel" />
          </div>
        ) : step === 'sample' ? (
          <div className="setup-wait" role="status">
            <Spinner />
            <h2>{t('Loading the sample organisation', 'جارٍ تحميل الجهة النموذجية')}</h2>
            <p className="signin-org">{t('Reading its documents and records. About 20 seconds.', 'تُقرأ مستنداتها وسجلاتها. نحو 20 ثانية.')}</p>
          </div>
        ) : step === 'model' ? (
          <>
            <h2>{kind === 'personal' ? t('Connect the AI you use', 'اربط الذكاء الاصطناعي الذي تستخدمه') : t('Connect a model', 'اربط نموذجًا')}</h2>
            <p className="signin-org">
              {kind === 'personal'
                ? t('Step 2 of 2. Sullam thinks with it. You can add more later.', 'الخطوة 2 من 2. به يفكّر سُلّم، ويمكنك إضافة غيره لاحقًا.')
                : t('Step 2 of 2. This is what Sullam thinks with. A tool on this computer is yours alone; an API key serves everyone.', 'الخطوة 2 من 2. هذا ما يفكّر به سُلّم. الأداة على هذا الحاسوب لك وحدك، ومفتاح API يخدم الجميع.')}
            </p>
            <ConnectModel
              variant="setup"
              admin
              keyHere={kind === 'personal'}
              go={(to) => void next({ to })}
              onConnected={(plans, pending) => void next({ say: t(`Connected: ${nameList(plans, lang)}. Ask your first question.`, `تم الربط: ${nameList(plans, lang)}. اطرح سؤالك الأول.`) + stillChecking(pending, lang, t) })}
              onSkip={() => void next({})}
            />
          </>
        ) : step === 'ready' ? (
          <>
            <h2>{t('What Sullam may use', 'ما يجوز لسُلّم استخدامه')}</h2>
            <p className="signin-org">{t('Nothing here is needed to start. Switch on what you want. You can change each one later in Settings.', 'لا شيء هنا لازم للبدء. فعّل ما تريد، ويمكنك تغيير كل واحد لاحقًا من الإعدادات.')}</p>
            <div className="cando">
              <section>
                <ul>
                  {(ready.view?.capabilities || []).map((c) => (
                    <li key={c.id} className="cando-row">
                      <span className="cando-ico" aria-hidden>
                        <Icon name={READY_ICON[c.id] || 'settings-2'} size={15} />
                      </span>
                      <span className="grow">
                        <b>{tx(c.name)}</b>
                        {/* The server says what it adds in English only. */}
                        <span className="tiny muted">
                          {t('Sullam could then', 'يستطيع سُلّم عندها:')} <bdi dir="ltr">{c.adds}</bdi>
                        </span>
                        {ready.failed[c.id] !== undefined && (
                          <span className="signin-err" role="alert" dir="auto">
                            {errorText(ready.failed[c.id])}
                          </span>
                        )}
                      </span>
                      {c.on ? (
                        <Badge tone="ok" icon="check">
                          {t('On', 'مفعّل')}
                        </Badge>
                      ) : (
                        <button type="button" className="btn sm" disabled={!!ready.busy} onClick={() => void ready.switchOn(c.id)}>
                          {ready.busy === c.id ? <Spinner /> : null}
                          {t('Switch on', 'تفعيل')}
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              </section>
            </div>
            {(ready.view?.capabilities || []).some((c) => !c.on && c.id !== 'browser' && c.id !== 'commands') && <p className="tiny muted">{t('For some of these, your Mac asks you in a window of its own.', 'في بعضها يسألك الماك في نافذة خاصة به.')}</p>}
            <button type="button" className="btn primary lg signin-btn" onClick={() => finish(ending)}>
              {t('Continue', 'متابعة')}
            </button>
          </>
        ) : step === 'choose' ? (
          <>
            <h2>{t('Welcome to Sullam', 'مرحبًا بكم في سُلّم')}</h2>
            <p className="signin-org">{t('This installation is new. Who is it for?', 'هذه نسخة جديدة. لمن هي؟')}</p>
            <div className="setup-choices">
              <button type="button" className="setup-choice primary" onClick={() => setStep('personal')}>
                <span className="setup-choice-icon">
                  <Icon name="user" size={20} />
                </span>
                <span className="setup-choice-text">
                  <b>{t('Just for me', 'لي وحدي')}</b>
                  <span>{t('Your own assistant. Takes 1 minute: your name, then connect a model.', 'مساعدكم الخاص. دقيقة واحدة: اسمكم ثم ربط نموذج.')}</span>
                </span>
                <Icon name="arrow-right" />
              </button>
              <button type="button" className="setup-choice" onClick={() => setStep('form')}>
                <span className="setup-choice-icon">
                  <Icon name="building-2" size={20} />
                </span>
                <span className="setup-choice-text">
                  <b>{t('For my team or organisation', 'لفريقي أو جهتي')}</b>
                  <span>{t('Starts empty. You name it, then add people, systems and workflows.', 'يبدأ فارغًا. تسمّونه ثم تضيفون الأشخاص والأنظمة ومسارات العمل.')}</span>
                </span>
                <Icon name="arrow-right" />
              </button>
              {d.sample && (
                <button type="button" className="setup-choice" onClick={loadSample}>
                  <span className="setup-choice-icon">
                    <Icon name="flask-conical" size={20} />
                  </span>
                  <span className="setup-choice-text">
                    <b>{t('Look around with sample data', 'استكشاف ببيانات نموذجية')}</b>
                    <span>{t('A fictional organisation with people, records and documents. You can start for real later.', 'جهة خيالية بأشخاصها وسجلاتها ومستنداتها. ويمكن البدء الفعلي لاحقًا.')}</span>
                  </span>
                  <Icon name="arrow-right" />
                </button>
              )}
            </div>
            {err && (
              <span className="signin-err" role="alert">
                {err}
              </span>
            )}
          </>
        ) : (
          <>
            <h2>{personal ? (local ? t('Welcome to Sullam', 'مرحبًا بك في سُلّم') : t('Your own Sullam', 'سُلّم الخاص بكم')) : t('Set up Sullam', 'إعداد سُلّم')}</h2>
            <p className="signin-org">
              {personal
                ? t('Step 1 of 2: your name. Then connect the AI you use.', 'الخطوة 1 من 2: اسمك، ثم اربط الذكاء الاصطناعي الذي تستخدمه.')
                : t('You become the first administrator. Step 1 of 2.', 'ستكونون أول مسؤول للنظام. الخطوة 1 من 2.')}
            </p>
            <form className="signin-form" onSubmit={submit}>
              {!personal && (
                <div className="signin-email">
                  <label className="signin-label" htmlFor="setup-org">
                    {t('Team or organisation', 'الفريق أو الجهة')}
                  </label>
                  <input ref={first} id="setup-org" className="input lg" autoComplete="organization" value={org} onChange={(e) => setOrg(e.target.value)} />
                </div>
              )}
              <div className="signin-email">
                <label className="signin-label" htmlFor="setup-name">
                  {personal ? t('Your name', 'اسمك') : t('Your name', 'اسمكم')}
                </label>
                <input ref={personal ? first : undefined} id="setup-name" className="input lg" autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} />
                {personal && <span className="tiny muted">{t('What Sullam calls you.', 'ما يناديك به سُلّم.')}</span>}
              </div>
              {needsSignIn ? (
                <>
                  <div className="signin-email">
                    <label className="signin-label" htmlFor="setup-email">
                      {personal ? t('Email', 'البريد الإلكتروني') : t('Work email', 'بريد العمل')}
                    </label>
                    <input id="setup-email" className="input lg" type="email" autoComplete="username" dir="ltr" spellCheck={false} value={email} onChange={(e) => setEmail(e.target.value)} />
                  </div>
                  <div className="signin-email">
                    <label className="signin-label" htmlFor="setup-password">
                      {t('Password', 'كلمة المرور')}
                      {d.passwordOptional && <span className="muted"> · {t('optional', 'اختيارية')}</span>}
                    </label>
                    <PasswordInput id="setup-password" value={pw} onChange={setPw} autoComplete="new-password" />
                    <span className="tiny muted">
                      {d.passwordOptional
                        ? t('At least 10 characters. Leave it empty to open Sullam on this computer without one.', '10 أحرف على الأقل. اتركوها فارغة لفتح سُلّم على هذا الجهاز دون كلمة مرور.')
                        : t('At least 10 characters.', '10 أحرف على الأقل.')}
                    </span>
                  </div>
                </>
              ) : (
                <button type="button" className="setup-more" onClick={() => setSignIn(true)}>
                  <Icon name="lock" size={14} />
                  {t('Add an email and password', 'إضافة بريد وكلمة مرور')}
                  <span className="muted"> · {t('optional', 'اختياري')}</span>
                </button>
              )}
              {d.code && (
                <div className="signin-email">
                  <label className="signin-label" htmlFor="setup-code">
                    {t('Setup code', 'رمز الإعداد')}
                  </label>
                  <input id="setup-code" className="input lg" dir="ltr" autoComplete="off" spellCheck={false} value={code} onChange={(e) => setCode(e.target.value)} />
                  <span className="tiny muted">{t('Printed in the server log when Sullam starts. It proves you run this server.', 'يُطبع في سجل الخادم عند تشغيل سُلّم. يثبت أنكم من يدير هذا الخادم.')}</span>
                </div>
              )}
              {err && (
                <span className="signin-err" role="alert">
                  {err}
                </span>
              )}
              <div className="signin-actions">
                {!(personal && local) && (
                  <button type="button" className="btn ghost" onClick={() => (setErr(null), setStep(start))} disabled={busy}>
                    <Icon name="arrow-left" />
                    {t('Back', 'رجوع')}
                  </button>
                )}
                <button type="submit" className={cx('btn primary', personal && local && 'grow')} disabled={busy}>
                  {busy ? <Spinner /> : null}
                  {personal ? t('Continue', 'متابعة') : t('Create and continue', 'إنشاء ومتابعة')}
                </button>
              </div>
            </form>
            {personal && local && (
              <div className="setup-other">
                <button type="button" className="setup-link" onClick={() => (setErr(null), setStep('form'))} disabled={busy}>
                  <Icon name="building-2" size={14} />
                  {t('Set up for a team instead', 'الإعداد لفريق بدلًا من ذلك')}
                </button>
                {d.sample && (
                  <button type="button" className="setup-link" onClick={loadSample} disabled={busy}>
                    <Icon name="flask-conical" size={14} />
                    {t('Look around with sample data', 'استكشاف ببيانات نموذجية')}
                  </button>
                )}
                {desktop?.mode === 'local' && (
                  <button type="button" className="setup-link" onClick={() => desktop?.chooseServer()} disabled={busy}>
                    <Icon name="server" size={14} />
                    {t('Use my organisation’s server', 'استخدام خادم جهتي')}
                  </button>
                )}
              </div>
            )}
          </>
        )}
      </div>
    </Frame>
  );
}

/** Signed in with a temporary password: choose your own before anything else. */
export function NewPassword() {
  const { me, reload, signOut } = useSession();
  const { t } = useI18n();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (next.length < 10) return setErr(t('Use at least 10 characters.', 'استخدموا 10 أحرف على الأقل.'));
    setBusy(true);
    setErr(null);
    try {
      await api('me/password', { body: { current, next } });
      await reload();
    } catch (e2) {
      setErr(errorText(e2));
      setBusy(false);
    }
  };
  return (
    <Frame local={false}>
      <div className="signin-card">
        <span className="signin-mark">
          <Mark size={28} />
        </span>
        <h2>{t('Choose your password', 'اختاروا كلمة المرور')}</h2>
        <p className="signin-org">{t(`${me?.user?.name || ''}, your administrator gave you a temporary password. Replace it to continue.`, `${me?.user?.name || ''}، أعطاكم المسؤول كلمة مرور مؤقتة. استبدلوها للمتابعة.`)}</p>
        <form className="signin-form" onSubmit={submit}>
          <div className="signin-email">
            <label className="signin-label" htmlFor="np-current">
              {t('Temporary password', 'كلمة المرور المؤقتة')}
            </label>
            <PasswordInput id="np-current" value={current} onChange={setCurrent} autoComplete="current-password" autoFocus />
          </div>
          <div className="signin-email">
            <label className="signin-label" htmlFor="np-next">
              {t('New password', 'كلمة المرور الجديدة')}
            </label>
            <PasswordInput id="np-next" value={next} onChange={setNext} autoComplete="new-password" />
            <span className="tiny muted">{t('At least 10 characters.', '10 أحرف على الأقل.')}</span>
          </div>
          {err && (
            <span className="signin-err" role="alert">
              {err}
            </span>
          )}
          <div className="signin-actions">
            <button type="button" className="btn ghost" onClick={() => signOut()} disabled={busy}>
              {t('Sign out', 'خروج')}
            </button>
            <button type="submit" className="btn primary" disabled={busy}>
              {busy ? <Spinner /> : null}
              {t('Save and continue', 'حفظ ومتابعة')}
            </button>
          </div>
        </form>
      </div>
    </Frame>
  );
}
