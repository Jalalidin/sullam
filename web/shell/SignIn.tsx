// Sign-in. One card, shaped like the account choosers people already know. A working installation asks
// for a work email and password (or the organisation's single sign-on). A demonstration lists its sample
// people instead, and the desktop app lists an owner who chose to have no password.
import { errorText } from '../lib/errors.ts';
import { useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { api, useApi } from '../lib/api.ts';
import { useI18n } from '../lib/i18n.tsx';
import { rememberAccount, useSession } from '../lib/session.tsx';
import { Avatar, cx, Icon, Mark, Spinner, toastError } from '../ui/index.tsx';
import { Hero } from './Hero.tsx';
import './setup.css';

const LAST = 'sullam.lastPersona';
const KNOWN = 'sullam.accounts';

interface Known {
  id: string;
  at: number;
}

/** Accounts used on this computer, newest first. A fresh demo install starts with three people already listed. */
function loadKnown(people: Persona[], seed: boolean): Known[] {
  let list: Known[] = [];
  try {
    list = JSON.parse(localStorage.getItem(KNOWN) || '[]');
  } catch {
    list = [];
  }
  if (!Array.isArray(list)) list = [];
  if (!list.length && people.length && seed) {
    const last = localStorage.getItem(LAST);
    // The last person, then the first people the installation lists.
    const ids = [last, ...people.map((p) => p.id)].filter((x, i, a): x is string => !!x && a.indexOf(x) === i && people.some((p) => p.id === x)).slice(0, 3);
    list = ids.map((id, i) => ({ id, at: Date.now() - (i + 1) * 3.6e6 * (i ? 20 : 2) }));
    localStorage.setItem(KNOWN, JSON.stringify(list));
  }
  return list.filter((k) => people.some((p) => p.id === k.id)).sort((a, b) => b.at - a.at);
}

export function SignIn() {
  const { me, reload } = useSession();
  const { t, tx, lang, setLang } = useI18n();
  // open: people who sign in by choosing their name. demo: this is a demonstration with sample people.
  const open = !!me?.signIn?.personas;
  const demo = !!me?.demo && open;
  const password = !!me?.signIn?.password;
  const sso = !!me?.sso?.enabled;
  const { data, error, reload: reloadPeople } = useApi<{ personas: Persona[] }>(open ? 'auth/personas' : null);
  const people = data?.personas || [];
  const [known, setKnown] = useState<Known[]>([]);
  const [step, setStep] = useState<'choose' | 'other'>('choose');
  const [busy, setBusy] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const b = me?.branding || {};
  const org = lang === 'ar' ? b.orgName_ar || me?.tenant?.name_ar : b.orgName || me?.tenant?.name;
  // A client product built on Sullam (theme.product in pack.yaml) leads with its own name.
  const own = !!b.productName && b.productName !== 'Sullam';
  // One person's own assistant has no organisation or administrator to name.
  const solo = me?.workspace?.kind === 'personal' && !own;
  const product = own ? (lang === 'ar' ? b.productName_ar || b.productName : b.productName) : t('Sullam', 'سُلّم');

  useEffect(() => {
    if (!data) return;
    // Outside a demonstration every open account is listed: there are only the people of this computer.
    const k = demo ? loadKnown(people, true) : people.map((p, i) => ({ id: p.id, at: loadKnown(people, false).find((x) => x.id === p.id)?.at ?? Date.now() - (i + 1) * 864e5 }));
    setKnown(k);
    if (!k.length) setStep('other');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data]);

  const go = async (p: Persona) => {
    setBusy(p.id);
    try {
      localStorage.removeItem('sullam.lang');
      rememberAccount(p.id);
      await api('auth/demo', { body: { userId: p.id } });
      await reload();
    } catch (e) {
      toastError(e);
      setBusy(null);
    }
  };
  const forget = (id: string) => {
    const next = known.filter((k) => k.id !== id);
    setKnown(next);
    localStorage.setItem(KNOWN, JSON.stringify(next));
    if (!next.length) {
      setEditing(false);
      setStep('other');
    }
  };
  const knownPeople = known.map((k) => ({ k, p: people.find((x) => x.id === k.id)! })).filter((x) => x.p);
  const choosing = open && step === 'choose' && knownPeople.length > 0;

  return (
    <div className="signin">
      <section className="signin-art">
        <div className="row gap-12" style={{ position: 'relative' }}>
          <span className={cx('logo', own && b.logoText && 'logo-text')}>{own && b.logoText ? b.logoText : <Mark size={30} />}</span>
          <div>
            <div style={{ fontWeight: 600, letterSpacing: '0.02em' }}>{product}</div>
            <div className="tiny org">
              {!solo && org}
              {own && b.showPoweredBy !== false && <span className="powered"> · {t('powered by Sullam', 'بتقنية سُلّم')}</span>}
            </div>
          </div>
        </div>
        <Hero local={(me?.workspace?.kind === 'personal' || (!!me?.desktop && me?.workspace?.kind !== 'team')) && !demo} tagline={b.tagline ? tx(b.tagline) : undefined} lead={b.lead ? tx(b.lead) : undefined} />
      </section>

      <section className="signin-panel">
        <div className="signin-top">
          <button className="btn sm ghost" onClick={() => setLang(lang === 'ar' ? 'en' : 'ar')}>
            <Icon name="languages" />
            {lang === 'ar' ? 'English' : 'العربية'}
          </button>
        </div>
        <div className="signin-card" key={choosing ? 'choose' : 'other'}>
          <span className="signin-mark">
            <Mark size={28} />
          </span>
          {open && error && !data ? (
            <div className="col" style={{ gap: 10 }}>
              <h2>{t('Sullam is not answering', 'سُلّم لا يستجيب')}</h2>
              <p className="signin-org">{t('The list of accounts could not be loaded. Check that the server is running, then try again.', 'تعذّر تحميل قائمة الحسابات. تأكدوا أن الخادم يعمل ثم أعيدوا المحاولة.')}</p>
              <button className="btn primary lg signin-btn" onClick={() => reloadPeople()}>
                <Icon name="refresh-cw" />
                {t('Try again', 'إعادة المحاولة')}
              </button>
            </div>
          ) : !data && open ? (
            <div className="col" style={{ gap: 10 }}>
              <div className="skeleton signin-skel" />
              <div className="skeleton signin-skel" />
            </div>
          ) : choosing ? (
            <>
              <h2>{editing ? t('Remove an account', 'إزالة حساب') : t('Choose an account', 'اختر حسابًا')}</h2>
              <p className="signin-org">
                {editing ? t('Only removes it from this computer.', 'يزيله من هذا الجهاز فقط.') : t(`to continue to ${product}`, `للمتابعة إلى ${product}`)}
                {!editing && org && !solo && (
                  <>
                    {' · '}
                    <b>{org}</b>
                  </>
                )}
              </p>
              <div className="acct-list" role="list">
                {knownPeople.map(({ k, p }) => (
                  <AccountRow key={p.id} p={p} at={k.at} busy={busy === p.id} disabled={!!busy} editing={editing} onPick={() => go(p)} onForget={() => forget(p.id)} />
                ))}
                {!editing && (demo || password || sso) && (
                  <button type="button" className="acct-item other" onClick={() => setStep('other')} disabled={!!busy}>
                    <span className="acct-blank">
                      <Icon name="circle-user-round" size={20} />
                    </span>
                    <span className="acct-who">
                      <b>{t('Use another account', 'استخدام حساب آخر')}</b>
                    </span>
                  </button>
                )}
              </div>
              {demo && (
                <div className="signin-links">
                  <button type="button" className="link-btn" onClick={() => setEditing((e) => !e)}>
                    {editing ? t('Done', 'تم') : t('Remove an account', 'إزالة حساب')}
                  </button>
                </div>
              )}
            </>
          ) : (
            <OtherAccount people={people} demo={demo} password={password && !demo} sso={sso} org={org} busy={busy} onPick={go} onSignedIn={reload} onBack={knownPeople.length ? () => setStep('choose') : undefined} />
          )}
          {demo && (
            <p className="signin-note">
              <Icon name="info" size={13} />
              {t('Demonstration installation. All people, records and documents are fictional.', 'نسخة تجريبية. جميع الأشخاص والسجلات والمستندات خيالية.')}
            </p>
          )}
        </div>
        {solo ? (
          me?.desktop && <p className="tiny muted signin-foot">{t('Your chats and files stay on this computer.', 'تبقى محادثاتك وملفاتك على هذا الحاسوب.')}</p>
        ) : (
          <p className="tiny muted signin-foot">
            {t('Installed for', 'مثبّت لدى')} {org}. {t('Your administrator controls sign-in, models and data rules.', 'يتحكم مسؤول النظام في تسجيل الدخول والنماذج وقواعد البيانات.')}
          </p>
        )}
      </section>
    </div>
  );
}

interface Persona {
  id: string;
  name: string;
  name_ar?: string;
  email?: string;
  title?: string;
  title_ar?: string;
  roles?: string[];
  clearance?: string;
  locale?: string;
}

function ago(at: number, lang: 'en' | 'ar') {
  const h = Math.max(0, (Date.now() - at) / 3.6e6);
  if (h < 1) return lang === 'ar' ? 'الآن' : 'Just now';
  if (h < 24) return lang === 'ar' ? 'اليوم' : 'Today';
  const d = Math.round(h / 24);
  if (d <= 1) return lang === 'ar' ? 'أمس' : 'Yesterday';
  return lang === 'ar' ? `قبل ${d} أيام` : `${d} days ago`;
}

function AccountRow({ p, at, busy, disabled, editing, onPick, onForget }: { p: Persona; at: number; busy: boolean; disabled: boolean; editing: boolean; onPick: () => void; onForget: () => void }) {
  const { t, lang } = useI18n();
  const name = lang === 'ar' ? p.name_ar || p.name : p.name;
  const title = lang === 'ar' ? p.title_ar || p.title : p.title;
  return (
    <div className={cx('acct-item', editing && 'editing')} role="listitem">
      <button type="button" className="acct-main" onClick={editing ? onForget : onPick} disabled={disabled} title={title}>
        <Avatar name={p.name} id={p.id} size="lg" />
        <span className="acct-who">
          <b>{name}</b>
          <span dir="ltr" className="acct-mail">
            {p.email || title}
          </span>
        </span>
        {busy ? (
          <Spinner />
        ) : editing ? (
          <span className="acct-remove" aria-label={t('Remove', 'إزالة')}>
            <Icon name="circle-minus" size={18} />
          </span>
        ) : (
          <span className="acct-meta">{ago(at, lang)}</span>
        )}
      </button>
    </div>
  );
}

/** Email and password for an account created here. */
function PasswordForm({ primary, onSignedIn, onBack }: { primary: boolean; onSignedIn: () => Promise<void>; onBack?: () => void }) {
  const { t } = useI18n();
  // One person's own Sullam has no workplace and no administrator to ask.
  const personal = useSession().me?.workspace?.kind === 'personal';
  const [email, setEmail] = useState('');
  const [pw, setPw] = useState('');
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const first = useRef<HTMLInputElement>(null);
  useEffect(() => {
    first.current?.focus();
  }, []);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!email.trim() || !pw) return setErr(t('Enter your email and password.', 'أدخل بريدك وكلمة المرور.'));
    setBusy(true);
    setErr(null);
    try {
      localStorage.removeItem('sullam.lang');
      await api('auth/login', { body: { email: email.trim(), password: pw } });
      await onSignedIn();
    } catch (e2) {
      setErr(errorText(e2));
      setBusy(false);
    }
  };
  return (
    <form className="signin-form" onSubmit={submit}>
      <div className="signin-email">
        <label className="signin-label" htmlFor="signin-email">
          {personal ? t('Email', 'البريد الإلكتروني') : t('Work email', 'بريد العمل')}
        </label>
        <input ref={first} id="signin-email" className={cx('input lg', err && 'bad')} type="email" name="username" autoComplete="username" dir="ltr" spellCheck={false} value={email} onChange={(e) => (setEmail(e.target.value), setErr(null))} />
      </div>
      <div className="signin-email">
        <label className="signin-label" htmlFor="signin-password">
          {t('Password', 'كلمة المرور')}
        </label>
        <div className="signin-pw">
          <input id="signin-password" className={cx('input lg', err && 'bad')} type={show ? 'text' : 'password'} name="password" autoComplete="current-password" dir="ltr" value={pw} onChange={(e) => (setPw(e.target.value), setErr(null))} />
          <button type="button" className="signin-eye" onClick={() => setShow((s) => !s)} aria-label={show ? t('Hide password', 'إخفاء كلمة المرور') : t('Show password', 'إظهار كلمة المرور')} aria-pressed={show}>
            <Icon name={show ? 'eye-off' : 'eye'} size={17} />
          </button>
        </div>
        {err && (
          <span className="signin-err" role="alert">
            {err}
          </span>
        )}
      </div>
      <div className="signin-actions">
        {onBack ? (
          <button type="button" className="btn ghost" onClick={onBack}>
            <Icon name="arrow-left" className="flip-rtl" />
            {t('Back', 'رجوع')}
          </button>
        ) : (
          <span />
        )}
        <button type="submit" className={cx('btn', primary && 'primary')} disabled={busy}>
          {busy ? <Spinner /> : null}
          {t('Sign in', 'دخول')}
        </button>
      </div>
      {!personal && <p className="tiny muted signin-forgot">{t('Forgot your password? Ask your administrator for a new one.', 'نسيت كلمة المرور؟ اطلب من مسؤول النظام كلمة جديدة.')}</p>}
    </form>
  );
}

/** A work email, or the organisation's single sign-on. In a demo the email box suggests people from the directory. */
function OtherAccount({ people, demo, password, sso, org, busy, onPick, onSignedIn, onBack }: { people: Persona[]; demo: boolean; password: boolean; sso: boolean; org?: string; busy: string | null; onPick: (p: Persona) => void; onSignedIn: () => Promise<void>; onBack?: () => void }) {
  const { t, lang } = useI18n();
  const { me } = useSession();
  const [email, setEmail] = useState('');
  const [open, setOpen] = useState(false);
  const [hi, setHi] = useState(0);
  const [err, setErr] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const name = (p: Persona) => (lang === 'ar' ? p.name_ar || p.name : p.name);
  const matches = useMemo(() => {
    const q = email.trim().toLowerCase();
    if (!demo) return [];
    return people.filter((p) => !q || (p.email || '').toLowerCase().includes(q) || p.name.toLowerCase().includes(q) || (p.name_ar || '').includes(email.trim())).slice(0, 6);
  }, [email, people, demo]);
  useEffect(() => {
    setHi(0);
  }, [email]);
  useEffect(() => {
    if (demo) input.current?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const submit = (e?: FormEvent) => {
    e?.preventDefault();
    const q = email.trim().toLowerCase();
    if (!q) return setErr(t('Enter your work email.', 'أدخل بريد العمل.'));
    const exact = people.find((p) => (p.email || '').toLowerCase() === q) || (matches.length === 1 ? matches[0] : undefined);
    if (exact) return onPick(exact);
    if (sso) {
      window.location.href = `/api/auth/oidc/start?login_hint=${encodeURIComponent(q)}`;
      return;
    }
    setErr(t(`No account with that email in ${org || 'this organisation'}.`, `لا يوجد حساب بهذا البريد في ${org || 'هذه الجهة'}.`));
  };
  const onKey = (e: KeyboardEvent) => {
    if (!open || !matches.length) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      setHi((n) => (n + (e.key === 'ArrowDown' ? 1 : matches.length - 1)) % matches.length);
    } else if (e.key === 'Enter' && email.trim() && !matches.some((p) => (p.email || '').toLowerCase() === email.trim().toLowerCase())) {
      e.preventDefault();
      onPick(matches[hi]);
    } else if (e.key === 'Escape') setOpen(false);
  };

  return (
    <>
      <h2>{t('Sign in', 'تسجيل الدخول')}</h2>
      <p className="signin-org">{t(`with your ${org || 'organisation'} account`, `بحساب ${org || 'جهتك'}`)}</p>
      {sso && (
        <>
          <a className="btn primary lg signin-btn" href="/api/auth/oidc/start">
            <Icon name="key-round" />
            {lang === 'ar' ? me?.sso?.label_ar || 'الدخول بحساب المؤسسة' : me?.sso?.label || 'Continue with single sign-on'}
          </a>
          {(demo || password) && (
            <div className="signin-or">
              <span>{t('or', 'أو')}</span>
            </div>
          )}
        </>
      )}
      {password && <PasswordForm primary={!sso} onSignedIn={onSignedIn} onBack={onBack} />}
      {demo && (
        <form className="signin-form" onSubmit={submit} autoComplete="off">
          <div className={cx('signin-email', open && matches.length > 0 && 'open')}>
            <label className="signin-label" htmlFor="signin-email">
              {t('Work email', 'بريد العمل')}
            </label>
            <input
              ref={input}
              id="signin-email"
              className={cx('input lg', err && 'bad')}
              type="text"
              inputMode="email"
              dir="ltr"
              spellCheck={false}
              value={email}
              placeholder={`name@${people[0]?.email?.split('@')[1] || 'organisation.gov'}`}
              onChange={(e) => {
                setEmail(e.target.value);
                setErr(null);
                setOpen(true);
              }}
              onFocus={() => setOpen(true)}
              onBlur={() => setTimeout(() => setOpen(false), 120)}
              onKeyDown={onKey}
              aria-autocomplete="list"
              aria-expanded={open && matches.length > 0}
            />
            {open && matches.length > 0 && (
              <div className="signin-suggest" role="listbox" aria-label={t('Directory', 'الدليل')} onMouseDown={(e) => e.preventDefault()}>
                <div className="signin-suggest-head">{t('Directory · demo', 'الدليل · تجريبي')}</div>
                {matches.map((p, i) => (
                  <button key={p.id} type="button" role="option" aria-selected={i === hi} className={cx('acct-row', i === hi && 'hi')} onMouseMove={() => setHi(i)} onClick={() => onPick(p)}>
                    <Avatar name={p.name} id={p.id} size="sm" />
                    <span className="acct-who">
                      <b>{name(p)}</b>
                      <span dir="ltr">{p.email}</span>
                    </span>
                  </button>
                ))}
              </div>
            )}
            {err && <span className="signin-err">{err}</span>}
          </div>
          <div className="signin-actions">
            {onBack ? (
              <button type="button" className="btn ghost" onClick={onBack}>
                <Icon name="arrow-left" className="flip-rtl" />
                {t('Back', 'رجوع')}
              </button>
            ) : (
              <span />
            )}
            <button type="submit" className={cx('btn', !sso && 'primary')} disabled={!!busy}>
              {busy ? <Spinner /> : null}
              {t('Next', 'التالي')}
            </button>
          </div>
        </form>
      )}
      {!demo && !sso && !password && <p className="muted small">{t('Sign-in is not set up yet. Ask your administrator.', 'لم يُعدّ تسجيل الدخول بعد. تواصل مع مسؤول النظام.')}</p>}
    </>
  );
}
