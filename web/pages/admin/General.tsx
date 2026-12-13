// Settings → General: the things one person sets for themself. Language, light or dark, their chats from
// another assistant (ChatImport.tsx), and their account (password, signing out). On the desktop app, the
// quick-ask window is switched here too.
import { useEffect, useState } from 'react';
import { useI18n } from '../../lib/i18n.tsx';
import { useSession } from '../../lib/session.tsx';
import { api, useApi } from '../../lib/api.ts';
import { Avatar, Icon, RelTime, Seg, Switch, confirmDialog, openSheet, toast, toastError } from '../../ui/index.tsx';
import { ChangePassword } from '../../shell/ChangePassword.tsx';
import { Head } from './shared.tsx';
import { useLeave } from '../../shell/leave.ts';
import { openCapabilities } from '../../shell/Capabilities.tsx';
import { openShortcuts } from '../../shell/Shortcuts.tsx';
import { NoticeLang, NoticeText } from '../../shell/AiNotice.tsx';
import { BringChatsCard } from './ChatImport.tsx';

interface QuickAsk {
  enabled: boolean;
  shortcut: string;
  /** False when another app already holds the shortcut, so pressing it does nothing here. */
  registered: boolean;
}
// The desktop app's own bridge (desktop/preload.cjs). A browser has none.
const bridge = (): { quickAsk?: { get: () => Promise<QuickAsk>; set: (p: Partial<QuickAsk>) => Promise<QuickAsk> } } | undefined => (window as any).sullamDesktop;

export function General() {
  const { t, tx, lang, setLang } = useI18n();
  const { me, themeChoice, setTheme, reload } = useSession();
  const leaving = useLeave();
  const user = me!.user!;
  const name = lang === 'ar' ? user.name_ar || user.name : user.name;
  const personal = me?.workspace?.kind === 'personal';
  const org = personal ? '' : tx({ en: me?.branding?.orgName, ar: me?.branding?.orgName_ar }, me?.tenant?.name);
  // A password exists only where people sign in with one: not on a sample installation, not with single sign-on alone.
  // A password is set and changed on the Mac itself, never from a paired phone.
  const password = !me?.demo && me?.door !== 'phone' && (me?.signIn?.password || me?.hasPassword || me?.desktop);
  const changePassword = () =>
    openSheet({
      title: me?.hasPassword ? t('Change password', 'تغيير كلمة المرور') : t('Set a password', 'تعيين كلمة مرور'),
      width: 440,
      render: () => <ChangePassword has={!!me?.hasPassword} onDone={reload} />,
    });
  // Single sign-on links to an account with a password only when its owner, signed in with that password, asks.
  const sso = !!me?.signIn?.sso && !me?.demo && me?.door !== 'phone' && (me?.ssoLinked || me?.hasPassword);
  const [linking, setLinking] = useState(false);
  const linkSso = async () => {
    setLinking(true);
    try {
      const r = await api<{ url: string }>('auth/oidc/link', { body: {} });
      window.location.assign(r.url);
    } catch (e) {
      setLinking(false);
      toastError(e);
    }
  };

  return (
    <>
      <Head id="general" />
      <div className="set-list">
        <section className="card set-card">
          <div className="set-row">
            <div className="set-txt">
              <b>{t('Language', 'اللغة')}</b>
              <span>{t('Sullam answers in the language you write in; this sets the menus.', 'يجيب سُلّم باللغة التي تكتب بها؛ وهذا يحدد لغة القوائم.')}</span>
            </div>
            <Seg
              value={lang}
              onChange={(v) => setLang(v)}
              options={[
                { id: 'en', label: 'English' },
                { id: 'ar', label: 'العربية' },
              ]}
            />
          </div>
          <div className="set-row">
            <div className="set-txt">
              <b>{t('Appearance', 'المظهر')}</b>
              <span>{t('Follow this device as it changes, or always light or dark.', 'اتبع هذا الجهاز عند تغيّره، أو فاتح دائمًا أو داكن دائمًا.')}</span>
            </div>
            <Seg
              value={themeChoice}
              onChange={(v) => setTheme(v)}
              options={[
                { id: 'system', label: t('System', 'النظام'), icon: 'monitor' },
                { id: 'light', label: t('Light', 'فاتح'), icon: 'sun' },
                { id: 'dark', label: t('Dark', 'داكن'), icon: 'moon' },
              ]}
            />
          </div>
        </section>

        <PlaceCard />

        <BringChatsCard />

        <section className="card set-card">
          <div className="set-row">
            <div className="set-txt">
              <b>{t('What Sullam can do', 'ما يستطيع سُلّم فعله')}</b>
              <span>{t('What it can reach, make and do by itself, as it is set up for you now.', 'ما يستطيع الوصول إليه وإنشاءه وفعله وحده، كما هو مُعدّ لك الآن.')}</span>
            </div>
            <button className="btn" onClick={openCapabilities}>
              <Icon name="sparkles" />
              {t('See it', 'اعرضه')}
            </button>
          </div>
          <div className="set-row">
            <div className="set-txt">
              <b>{t('Keyboard shortcuts', 'اختصارات لوحة المفاتيح')}</b>
              <span>{t('Press ? anywhere you are not typing.', 'اضغط ? في أي مكان لا تكتب فيه.')}</span>
            </div>
            <button className="btn" onClick={openShortcuts}>
              <Icon name="keyboard" />
              {t('Show', 'عرض')}
            </button>
          </div>
        </section>

        <NoticeCard />

        <QuickAskCard />

        <section className="card set-card">
          <div className="set-row">
            <Avatar name={user.name} id={user.id} />
            <div className="set-txt">
              <b className="ellipsis">{name}</b>
              <span className="ellipsis" dir="auto">
                {[user.email, org].filter(Boolean).join(' · ')}
              </span>
            </div>
            <button className="btn" onClick={leaving.leave}>
              <Icon name="log-out" />
              {leaving.label}
            </button>
          </div>
          {password && (
            <div className="set-row">
              <div className="set-txt">
                <b>{t('Password', 'كلمة المرور')}</b>
                <span>
                  {me?.hasPassword
                    ? t('Changing it signs out your other devices.', 'تغييرها يسجّل الخروج من أجهزتك الأخرى.')
                    : personal
                      ? t('None yet. Set one before anyone else uses Sullam on this computer or another one.', 'لا توجد بعد. عيّن واحدة قبل أن يستخدم أحد غيرك سُلّم على هذا الحاسوب أو غيره.')
                      : t('None yet. Set one before other people or other computers use this installation.', 'لا توجد بعد. عيّن واحدة قبل أن يستخدم هذا التثبيت أشخاص أو أجهزة أخرى.')}
                </span>
              </div>
              <button className="btn" onClick={changePassword}>
                <Icon name="key-round" />
                {me?.hasPassword ? t('Change password', 'تغيير كلمة المرور') : t('Set a password', 'تعيين كلمة مرور')}
              </button>
            </div>
          )}
          <OwnTokens />
          {sso && (
            <div className="set-row">
              <div className="set-txt">
                <b>{t('Single sign-on', 'الدخول الموحّد')}</b>
                <span>
                  {me?.ssoLinked
                    ? t('Linked: you can also sign in with your organisation account.', 'مرتبط: يمكنك الدخول أيضًا بحساب المؤسسة.')
                    : t('Link your organisation account to sign in with it as well as your password.', 'اربط حساب المؤسسة لتدخل به إلى جانب كلمة المرور.')}
                </span>
              </div>
              {!me?.ssoLinked && (
                <button className="btn" onClick={linkSso} disabled={linking}>
                  <Icon name="link" />
                  {t('Link single sign-on', 'ربط الدخول الموحّد')}
                </button>
              )}
            </div>
          )}
        </section>
      </div>
    </>
  );
}


interface OwnToken {
  id: string;
  name: string;
  scopes: string[];
  createdAt: string;
  lastUsed: string | null;
  expiresAt: string | null;
}

/** The API tokens that act as this person (issue 202): shown only when there are any, each with a way to end it. */
function OwnTokens() {
  const { t } = useI18n();
  const v = useApi<{ tokens: OwnToken[] }>('me/tokens');
  const [busy, setBusy] = useState('');
  const list = v.data?.tokens || [];
  if (!list.length) return null;
  const end = async (x: OwnToken) => {
    const ok = await confirmDialog({
      title: t(`End “${x.name}”?`, `إنهاء «${x.name}»؟`),
      body: t('The program that uses it can no longer act as you. This cannot be undone: an administrator can make a new one.', 'لن يعود البرنامج الذي يستخدمه قادرًا على العمل باسمكم. لا يمكن التراجع عن هذا، ويمكن للمسؤول إنشاء رمز جديد.'),
      confirm: t('End it', 'إنهاؤه'),
      danger: true,
    });
    if (!ok) return;
    setBusy(x.id);
    try {
      await api(`me/tokens/${x.id}`, { method: 'DELETE' });
      toast(t('Token ended.', 'انتهى الرمز.'), { tone: 'ok' });
      v.reload(true);
    } catch (e) {
      toastError(e);
    } finally {
      setBusy('');
    }
  };
  return (
    <div className="set-row own-tokens">
      <div className="set-txt">
        <b>{t('Programs that act as you', 'برامج تعمل باسمكم')}</b>
        <span>{t('API tokens an administrator made for you. A program with one can do what you can.', 'رموز API أنشأها المسؤول لكم. البرنامج الذي يحمل أحدها يستطيع ما تستطيعونه.')}</span>
        <ul className="own-token-list">
          {list.map((x) => (
            <li key={x.id}>
              <div className="own-token-txt">
                <b>{x.name}</b>
                <span className="small muted">
                  {x.scopes.join(' · ')} · {t('made', 'أُنشئ')} <RelTime at={x.createdAt} /> · {x.lastUsed ? <>{t('last used', 'آخر استخدام')} <RelTime at={x.lastUsed} /></> : t('never used', 'لم يُستخدم')}
                  {x.expiresAt ? <> · {t('ends', 'ينتهي')} <RelTime at={x.expiresAt} /></> : null}
                </span>
              </div>
              <button className="btn sm" onClick={() => end(x)} disabled={busy === x.id}>
                {t('End', 'إنهاء')}
              </button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

/** The organisation's AI-use notice, kept here to read again once it has been published (shell/AiNotice.tsx). */
function NoticeCard() {
  const { t, num, date } = useI18n();
  const { me } = useSession();
  const n = me?.aiNotice;
  if (!n) return null;
  const open = () => openSheet({ title: t('How this organisation uses AI', 'كيف تستخدم هذه الجهة الذكاء الاصطناعي'), width: 640, render: () => <NoticeSheet /> });
  return (
    <section className="card set-card">
      <div className="set-row">
        <div className="set-txt">
          <b>{t('How this organisation uses AI', 'كيف تستخدم هذه الجهة الذكاء الاصطناعي')}</b>
          <span>
            {n.accepted && n.acceptedAt
              ? t(`Version ${n.version}. You read it on ${date(n.acceptedAt)}.`, `الإصدار ${num(n.version)}. قرأته في ${date(n.acceptedAt)}.`)
              : t(`Version ${n.version}. You have not read it yet.`, `الإصدار ${num(n.version)}. لم تقرأه بعد.`)}
          </span>
        </div>
        <button className="btn" onClick={open}>
          <Icon name="info" />
          {t('Read it', 'اقرأه')}
        </button>
      </div>
    </section>
  );
}

function NoticeSheet() {
  const { lang } = useI18n();
  const { me } = useSession();
  const [shown, setShown] = useState<'en' | 'ar'>(lang);
  const n = me?.aiNotice;
  if (!n) return null;
  return (
    <div className="col gap-12">
      <NoticeLang value={shown} onChange={setShown} />
      <NoticeText notice={n} lang={shown} />
    </div>
  );
}

/** Desktop app only: the small window that opens over any app to ask Sullam something. */
function QuickAskCard() {
  const { t } = useI18n();
  const [q, setQ] = useState<QuickAsk | null>(null);
  const api = bridge()?.quickAsk;
  useEffect(() => {
    api?.get().then(setQ).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  if (!api || !q) return null;
  const set = (p: Partial<QuickAsk>) => api.set(p).then(setQ).catch(() => {});
  return (
    <section className="card set-card">
      <div className="set-row">
        <div className="set-txt">
          <b>{t('Quick ask', 'السؤال السريع')}</b>
          <span>{t('A small window over whatever you are doing. Type, press Enter, and the chat opens in Sullam.', 'نافذة صغيرة فوق ما تعمل عليه. اكتب واضغط Enter فتُفتح المحادثة في سُلّم.')}</span>
        </div>
        <Switch on={q.enabled} onChange={(v) => set({ enabled: v })} label={t('Quick ask', 'السؤال السريع')} />
      </div>
      {q.enabled && (
        <div className="set-row">
          <div className="set-txt">
            <b>{t('Shortcut', 'الاختصار')}</b>
            <span>
              {q.registered
                ? t('Works from any app while Sullam is running.', 'يعمل من أي تطبيق ما دام سُلّم يعمل.')
                : t('Another app is using this shortcut. Choose a different one.', 'تطبيق آخر يستخدم هذا الاختصار. اختر غيره.')}
            </span>
          </div>
          <select className="select" value={q.shortcut} onChange={(e) => set({ shortcut: e.target.value })} aria-label={t('Shortcut', 'الاختصار')} dir="ltr">
            {SHORTCUTS.map((s) => (
              <option key={s.id} value={s.id}>
                {s.label}
              </option>
            ))}
          </select>
        </div>
      )}
    </section>
  );
}

// Combinations other assistants and launchers on a Mac do not use by default.
const mac = typeof navigator !== 'undefined' && /Mac/.test(navigator.platform || navigator.userAgent);
const SHORTCUTS = [
  { id: 'Alt+Shift+Space', label: mac ? '⌥ ⇧ Space' : 'Alt + Shift + Space' },
  { id: 'Control+Shift+Space', label: mac ? '⌃ ⇧ Space' : 'Ctrl + Shift + Space' },
  { id: 'CommandOrControl+Shift+K', label: mac ? '⌘ ⇧ K' : 'Ctrl + Shift + K' },
  { id: 'Alt+Shift+S', label: mac ? '⌥ ⇧ S' : 'Alt + Shift + S' },
];

/**
 * How answers come: where the person is, so "the weather", "near me" and local prices are answered for there;
 * whether a question about something current is searched on the web before the model starts; and whether
 * questions to ask next are suggested under the newest answer (stage 7C).
 */
function PlaceCard() {
  const { t } = useI18n();
  const prefs = useApi<{ place?: string; followUps?: boolean; searchFirst?: boolean; answerLength?: 'short' | 'balanced' | 'detailed' }>('me/prefs');
  const followUps = prefs.data?.followUps !== false;
  const searchFirst = prefs.data?.searchFirst !== false;
  const length = prefs.data?.answerLength || 'short';
  const setLength = async (next: 'short' | 'balanced' | 'detailed') => {
    const before = prefs.data || {};
    prefs.setData({ ...before, answerLength: next });
    try {
      await api('me/prefs', { method: 'PATCH', body: { answerLength: next } });
    } catch (e) {
      prefs.setData(before);
      toastError(e);
    }
  };
  const setFollowUps = async (on: boolean) => {
    try {
      await api('me/prefs', { method: 'PATCH', body: { followUps: on } });
      prefs.setData({ ...(prefs.data || {}), followUps: on });
    } catch (e) {
      toastError(e);
    }
  };
  const setSearchFirst = async (on: boolean) => {
    try {
      await api('me/prefs', { method: 'PATCH', body: { searchFirst: on } });
      prefs.setData({ ...(prefs.data || {}), searchFirst: on });
    } catch (e) {
      toastError(e);
    }
  };
  const [place, setPlace] = useState<string | null>(null);
  const saved = prefs.data?.place || '';
  const value = place ?? saved;
  const save = async () => {
    const next = value.replace(/\s+/g, ' ').trim().slice(0, 80);
    if (next === saved) return;
    try {
      await api('me/prefs', { method: 'PATCH', body: { place: next } });
      prefs.setData({ ...(prefs.data || {}), place: next });
      setPlace(null);
      toast(next ? t(`Sullam answers local questions for ${next}.`, `يجيب سُلّم عن الأسئلة المحلية لـ ${next}.`) : t('No place set.', 'لم يُحدَّد مكان.'));
    } catch (e) {
      toastError(e);
    }
  };
  return (
    <section className="card set-card">
      <div className="set-row">
        <div className="set-txt">
          <b>{t('Where you are', 'أين أنت')}</b>
          <span>{t('A city, for the weather, prices and anything “near me”. It goes to the model with your questions.', 'مدينة، للطقس والأسعار وكل ما هو «قريب مني». تُرسل إلى النموذج مع أسئلتك.')}</span>
        </div>
        <input
          className="input set-place"
          dir="auto"
          maxLength={80}
          value={value}
          placeholder={t('e.g. Dubai', 'مثل دبي')}
          aria-label={t('Where you are', 'أين أنت')}
          disabled={!prefs.data && !prefs.error}
          onChange={(e) => setPlace(e.target.value)}
          onBlur={() => void save()}
          onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
        />
      </div>
      <div className="set-row">
        <div className="set-txt">
          <b>{t('Answer length', 'طول الإجابة')}</b>
          <span>
            {length === 'short'
              ? t('Short and clear, longer only when the question needs it.', 'قصيرة وواضحة، وأطول فقط حين يحتاج السؤال إلى ذلك.')
              : length === 'balanced'
                ? t('The answer first, then the main details.', 'الإجابة أولًا، ثم أهم التفاصيل.')
                : t('Full explanations, with reasons and examples.', 'شرح كامل، مع الأسباب والأمثلة.')}
          </span>
        </div>
        <Seg<'short' | 'balanced' | 'detailed'>
          value={length}
          onChange={(v) => void setLength(v)}
          options={[
            { id: 'short', label: t('Short', 'قصيرة') },
            { id: 'balanced', label: t('Balanced', 'متوازنة') },
            { id: 'detailed', label: t('Detailed', 'مفصّلة') },
          ]}
        />
      </div>
      <div className="set-row">
        <div className="set-txt">
          <b>{t('Search the web first', 'البحث في الويب أولًا')}</b>
          <span>
            {searchFirst
              ? t('For news, prices and anything current, Sullam searches with the words of your question before the model starts, and the step says so.', 'للأخبار والأسعار وكل ما هو جارٍ، يبحث سُلّم بكلمات سؤالك قبل أن يبدأ النموذج، وتذكر الخطوة ذلك.')
              : t('Off: the model decides whether to search. “Web” on a message still searches first.', 'متوقف: يقرر النموذج هل يبحث. ويبقى «الويب» في الرسالة يبحث أولًا.')}
          </span>
        </div>
        <Switch on={searchFirst} onChange={(on) => void setSearchFirst(on)} disabled={!prefs.data && !prefs.error} label={t('Search the web first', 'البحث في الويب أولًا')} />
      </div>
      <div className="set-row">
        <div className="set-txt">
          <b>{t('Suggest what to ask next', 'اقتراح ما تسأله بعد ذلك')}</b>
          <span>{t('Up to three questions under the newest answer, written by your account’s small model.', 'حتى ثلاثة أسئلة تحت أحدث إجابة، يكتبها النموذج الصغير في حسابك.')}</span>
        </div>
        <Switch on={followUps} onChange={(on) => void setFollowUps(on)} disabled={!prefs.data && !prefs.error} label={t('Suggest what to ask next', 'اقتراح ما تسأله بعد ذلك')} />
      </div>
    </section>
  );
}

