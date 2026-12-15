// Settings → Tools and access, one person's Sullam on a Mac (stage 13): how freely Sullam acts on this Mac.
// Off: no commands. Ask every time: every command and change waits for you. Free: reads, edits Sullam can put
// back and commands in its box run without asking; deleting, sending, installing, system settings and
// anything outside the box still ask, and in a conversation that read outside text (a web page, an email)
// Sullam asks again. Raised on the Mac only; off works from the phone too. While it is on, the home folder
// is open to Sullam; the folders macOS guards (Desktop, Documents, Downloads, iCloud Drive) are checked
// here at the Mac, so macOS asks now and not in the middle of a task. Using apps on the screen (stage 14) is
// switched on here too, with macOS's own questions for Accessibility and Screen Recording, and how far Sullam
// may go in the person's own Safari and Chrome (stage 16): look only, ask each step, or free on sites they allow.
import { useState } from 'react';
import { api, onPhone, useApi, useEvents } from '../../lib/api.ts';
import { useI18n } from '../../lib/i18n.tsx';
import { useSession } from '../../lib/session.tsx';
import { Badge, Icon, Seg, Spinner, toastError } from '../../ui/index.tsx';

type Level = 'off' | 'ask' | 'free';
type Folder = { id: string; en: string; ar: string; state: 'allowed' | 'denied' | 'unchecked' };
type Browser = 'look' | 'ask' | 'free';
type Kept = { id: string; command: string; folder: string; status: 'running' | 'ended'; ports: string[] };
type Screen = { on: boolean; accessibility: 'granted' | 'off'; recording: 'granted' | 'off'; using: string | null; browser?: Browser };

export function MacActCard() {
  const { t, lang } = useI18n();
  const v = useApi<{ act: { level: Level; folders?: Folder[]; apps?: { app: string; state: 'allowed' | 'blocked' }[]; running?: Kept[] } | null; screen: Screen | null }>('mac');
  const { me } = useSession();
  // Commands kept running start and end on their own: the list follows them (stage 17).
  useEvents(me?.user?.id ? [`user:${me.user.id}`] : null, (ev) => {
    if (ev.type === 'commands.changed') v.reload(true);
  });
  const [checking, setChecking] = useState(false);
  const act = v.data?.act;
  if (!act) return null;
  const set = async (level: Level) => {
    try {
      await api('mac/level', { method: 'PUT', body: { level } });
      v.reload(true);
      window.dispatchEvent(new Event('sullam:ladder'));
    } catch (e) {
      toastError(e);
    }
  };
  const check = async () => {
    setChecking(true);
    try {
      await api('mac/folders/check', { method: 'POST' });
      v.reload(true);
    } catch (e) {
      toastError(e);
    } finally {
      setChecking(false);
    }
  };
  const openFiles = () => void api('mac/open', { method: 'POST', body: { pane: 'files' } }).catch(toastError);
  const openAutomation = () => void api('mac/open', { method: 'POST', body: { pane: 'automation' } }).catch(toastError);
  const openPane = (pane: 'accessibility' | 'screen') => void api('mac/open', { method: 'POST', body: { pane } }).catch(toastError);
  const screen = v.data?.screen;
  const screenCall = async (path: string, init: { method: string; body?: unknown }) => {
    try {
      await api(path, init);
      v.reload(true);
    } catch (e) {
      toastError(e);
    }
  };
  const granted: Record<'granted' | 'off', [string, 'ok' | 'attention']> = { granted: [t('Allowed', 'مسموح'), 'ok'], off: [t('Not allowed yet', 'غير مسموح بعد'), 'attention'] };
  const apps = act.apps || [];
  const running = (act.running || []).filter((c) => c.status === 'running');
  const phone = onPhone();
  const folders = act.folders || [];
  const unchecked = folders.some((f) => f.state === 'unchecked');
  const denied = folders.some((f) => f.state === 'denied');
  const stateWord: Record<Folder['state'], [string, 'ok' | 'danger' | 'attention']> = {
    allowed: [t('Allowed', 'مسموح'), 'ok'],
    denied: [t('Blocked', 'محظور'), 'danger'],
    unchecked: [t('Not checked', 'لم يُفحص'), 'attention'],
  };
  const browserLines: Record<Browser, string> = {
    look: t('In Safari, Chrome and other browsers Sullam only looks and scrolls.', 'في Safari وChrome والمتصفحات الأخرى ينظر سُلّم ويمرّر فقط.'),
    ask: t('In Safari and Chrome Sullam may press and type on the page in front, asking you at each step. Never the address bar, passwords, card numbers or codes, or banking and payment sites.', 'في Safari وChrome يمكن لسُلّم الضغط والكتابة في الصفحة الظاهرة، ويسألك عند كل خطوة. لا يلمس أبداً شريط العنوان ولا كلمات المرور ولا أرقام البطاقات أو الرموز ولا مواقع البنوك والدفع.'),
    free: t('In Safari and Chrome, on a site you allow for the task, Sullam follows links, presses ordinary buttons and types your own words. Paying, sending, signing in, deleting and text it wrote still ask. Never the address bar, passwords, card numbers or codes, or banking and payment sites.', 'في Safari وChrome، وفي موقع تسمح به للمهمة، يفتح سُلّم الروابط ويضغط الأزرار العادية ويكتب كلماتك أنت. ويبقى الدفع والإرسال والدخول والحذف والنص الذي كتبه بسؤالك. لا يلمس أبداً شريط العنوان ولا كلمات المرور ولا أرقام البطاقات أو الرموز ولا مواقع البنوك والدفع.'),
  };
  const lines: Record<Level, string> = {
    off: t('Sullam runs no commands on this Mac and reaches only the folders you shared.', 'لا يشغّل سُلّم أوامر على هذا الماك ولا يصل إلا إلى المجلدات التي شاركتها.'),
    ask: t('Sullam may run commands and reach your home folder; each command and each change waits for your OK, showing exactly what happens.', 'يمكن لسُلّم تشغيل الأوامر والوصول إلى مجلد المنزل؛ وكلّ أمر وكلّ تغيير ينتظر موافقتك ويعرض ما سيحدث بالضبط.'),
    free: t('Sullam works on its own: reading your files, editing what it can put back, and commands in its closed box (no internet, no other apps, no secret files). It asks before deleting, sending, installing, changing system settings or leaving the box, and asks again in a conversation that read a web page or an email.', 'يعمل سُلّم وحده: قراءة ملفاتك، وتعديل ما يستطيع إرجاعه، والأوامر داخل صندوقه المغلق (بلا إنترنت ولا تطبيقات أخرى ولا ملفات سرية). ويسأل قبل الحذف أو الإرسال أو التثبيت أو تغيير إعدادات النظام أو الخروج من الصندوق، ويسأل من جديد في محادثة قرأت صفحة ويب أو رسالة بريد.'),
  };
  return (
    <section className="card set-card">
      <div className="set-row">
        <div className="set-txt">
          <b>{t('How freely Sullam acts on this Mac', 'مدى حرية سُلّم في العمل على هذا الماك')}</b>
          <span>{lines[act.level]}</span>
        </div>
        <Seg<Level>
          value={act.level}
          onChange={(l) => void set(l)}
          options={[
            { id: 'off', label: t('Off', 'متوقف') },
            ...(!phone || act.level !== 'off' ? [{ id: 'ask' as Level, label: t('Ask every time', 'اسأل كل مرة') }, { id: 'free' as Level, label: t('Free', 'حر') }] : []),
          ]}
        />
      </div>
      {act.level !== 'off' && folders.length > 0 && (
        <div className="set-row">
          <div className="set-txt">
            <b>{t('Your home folder', 'مجلد المنزل')}</b>
            <span>
              {t(
                'Sullam can find and read your files, and change them as set above. Keys, passwords, shell history, your Library and apps stay closed. macOS guards these folders and asks once for each:',
                'يستطيع سُلّم إيجاد ملفاتك وقراءتها وتغييرها كما حُدّد أعلاه. تبقى المفاتيح وكلمات المرور وسجل الأوامر ومكتبتك والتطبيقات مغلقة. يحمي macOS هذه المجلدات ويسأل مرة واحدة لكلٍّ منها:',
              )}
            </span>
            <span className="row wrap gap-12">
              {folders.map((f) => (
                <span key={f.id} className="row gap-4">
                  {lang === 'ar' ? f.ar : f.en} <Badge tone={stateWord[f.state][1]}>{stateWord[f.state][0]}</Badge>
                </span>
              ))}
            </span>
          </div>
          {!phone && (
            <div className="row wrap justify-end set-keys">
              {checking && <Spinner />}
              {denied && (
                <button type="button" className="btn sm" onClick={openFiles}>
                  <Icon name="external-link" size={14} />
                  {t('Open settings', 'فتح الإعدادات')}
                </button>
              )}
              {unchecked && (
                <button type="button" className="btn sm primary" disabled={checking} onClick={() => void check()}>
                  {t('Check folders', 'افحص المجلدات')}
                </button>
              )}
            </div>
          )}
        </div>
      )}
      {act.level !== 'off' && apps.length > 0 && (
        <div className="set-row">
          <div className="set-txt">
            <b>{t('Apps Sullam scripted', 'التطبيقات التي شغّل فيها سُلّم سكربتات')}</b>
            <span>{t('macOS asks once for each app Sullam sends AppleScript to. What it said last:', 'يسأل macOS مرة واحدة عن كل تطبيق يرسل إليه سُلّم AppleScript. آخر ما قاله:')}</span>
            <span className="row wrap gap-12">
              {apps.map((a) => (
                <span key={a.app} className="row gap-4">
                  {a.app} <Badge tone={a.state === 'allowed' ? 'ok' : 'danger'}>{a.state === 'allowed' ? t('Allowed', 'مسموح') : t('Blocked', 'محظور')}</Badge>
                </span>
              ))}
            </span>
          </div>
          {!phone && apps.some((a) => a.state === 'blocked') && (
            <div className="row wrap justify-end set-keys">
              <button type="button" className="btn sm" onClick={openAutomation}>
                <Icon name="external-link" size={14} />
                {t('Open settings', 'فتح الإعدادات')}
              </button>
            </div>
          )}
        </div>
      )}
      {act.level !== 'off' && screen && (
        <div className="set-row">
          <div className="set-txt">
            <b>{t('Using apps on the screen', 'استخدام التطبيقات على الشاشة')}</b>
            <span>
              {t(
                'In a chat you start here, Sullam can look at an app and press, type and scroll in it, after you allow that app for the task. A panel on top says which app; Esc or Stop ends it. Never System Settings, password managers, banking apps or password fields. You give the OK for its steps here, at the Mac.',
                'في محادثة تبدؤها هنا، يستطيع سُلّم النظر إلى تطبيق والضغط والكتابة والتمرير فيه بعد أن تسمح بذلك التطبيق للمهمة. تُظهر لوحة في الأعلى اسم التطبيق، وينهيها Esc أو زر الإيقاف. لا يستخدم أبداً إعدادات النظام ولا مديري كلمات المرور ولا تطبيقات البنوك ولا حقول كلمات المرور. وتُعتمد خطواته هنا على الماك.',
              )}
            </span>
            {screen.on && (
              <span className="row wrap gap-12">
                <span className="row gap-4">
                  {t('Accessibility', 'تسهيلات الاستخدام')} <Badge tone={granted[screen.accessibility][1]}>{granted[screen.accessibility][0]}</Badge>
                </span>
                <span className="row gap-4">
                  {t('Screen Recording (pictures)', 'تسجيل الشاشة (الصور)')} <Badge tone={granted[screen.recording][1]}>{granted[screen.recording][0]}</Badge>
                </span>
                {screen.using && (
                  <span className="row gap-4">
                    {t('In use now:', 'قيد الاستخدام الآن:')} <b>{screen.using}</b>
                  </span>
                )}
              </span>
            )}
          </div>
          <div className="row wrap justify-end set-keys">
            {screen.using && (
              <button type="button" className="btn sm" onClick={() => void screenCall('mac/screen/stop', { method: 'POST' })}>
                {t('Stop', 'إيقاف')}
              </button>
            )}
            {!phone && !screen.on && (
              <button type="button" className="btn sm primary" onClick={() => void screenCall('mac/screen/allow', { method: 'POST', body: { kind: 'accessibility' } })}>
                {t('Allow', 'السماح')}
              </button>
            )}
            {!phone && screen.on && screen.accessibility !== 'granted' && (
              <button type="button" className="btn sm" onClick={() => openPane('accessibility')}>
                <Icon name="external-link" size={14} />
                {t('Open settings', 'فتح الإعدادات')}
              </button>
            )}
            {!phone && screen.on && screen.accessibility === 'granted' && screen.recording !== 'granted' && (
              <button type="button" className="btn sm" onClick={() => void screenCall('mac/screen/allow', { method: 'POST', body: { kind: 'screen' } })}>
                {t('Allow pictures', 'السماح بالصور')}
              </button>
            )}
            {screen.on && (
              <button type="button" className="btn sm" onClick={() => void screenCall('mac/screen', { method: 'PUT', body: { on: false } })}>
                {t('Turn off', 'إيقاف التشغيل')}
              </button>
            )}
          </div>
        </div>
      )}
      {running.length > 0 && (
        <div className="set-row">
          <div className="set-txt">
            <b>{t('Running now', 'يعمل الآن')}</b>
            <span>{t('Commands Sullam keeps running for you, in its closed box: each stops after four hours, when Sullam quits, or with Stop.', 'أوامر يُبقيها سُلّم تعمل لك داخل صندوقه المغلق: يتوقف كلٌّ منها بعد أربع ساعات، أو عند إغلاق سُلّم، أو بزر الإيقاف.')}</span>
            {running.map((c) => (
              <span key={c.id} className="row wrap gap-12">
                <code dir="ltr" className="ellipsis">{c.command}</code>
                <span className="muted">{c.ports[0] ? `http://${c.ports[0]}` : c.folder}</span>
                <button type="button" className="btn sm" onClick={() => void screenCall(`mac/commands/${encodeURIComponent(c.id)}/stop`, { method: 'POST' })}>
                  {t('Stop', 'إيقاف')}
                </button>
              </span>
            ))}
          </div>
        </div>
      )}
      {act.level !== 'off' && screen?.on && (
        <div className="set-row">
          <div className="set-txt">
            <b>{t('Your own browser', 'متصفحك')}</b>
            <span>{browserLines[screen.browser || 'look']}</span>
          </div>
          <Seg<Browser>
            value={screen.browser || 'look'}
            onChange={(mode) => void screenCall('mac/screen/browser', { method: 'PUT', body: { mode } })}
            options={[
              { id: 'look', label: t('Look only', 'النظر فقط') },
              ...(!phone || screen.browser === 'ask' ? [{ id: 'ask' as Browser, label: t('Ask each step', 'اسأل كل خطوة') }] : []),
              ...(!phone || screen.browser === 'free' ? [{ id: 'free' as Browser, label: t('Free', 'حر') }] : []),
            ]}
          />
        </div>
      )}
    </section>
  );
}
