// Settings → Reaching you: the one rule for when Sullam reaches out (server/resident/reach.ts), in plain
// words, with its settings: quiet hours, the day's number, how long a request from work nobody watches
// waits, what a lock screen shows; today's count; and each way Sullam can reach this person.
import { useEffect, useState } from 'react';
import { api, useApi } from '../../lib/api.ts';
import { useI18n } from '../../lib/i18n.tsx';
import { Link } from '../../lib/router.tsx';
import { useSession } from '../../lib/session.tsx';
import { pushState, sendTest, turnOff, turnOn, type PushState } from '../../lib/push.ts';
import { Icon, Loading, LoadError, Seg, Spinner, Switch, toast, toastError } from '../../ui/index.tsx';
import { Head } from './shared.tsx';
import { History } from '../agent/history.tsx';
import { blockedText } from '../agent/reach.tsx';

interface ReachState {
  prefs: { quiet: { on: boolean; from: string; to: string }; dailyCap: number; lapseHours: number; hideDetails: boolean; review?: { on: boolean; day: number; at: string } };
  today: { sent: number; cap: number; held: number; quietNow: boolean };
  channels: { mac: boolean; telegram: { bot: string; paired: boolean; forward: boolean } | null; telegramBlocked?: string | null; telegramWhy?: 'off' | 'closed' | null; phones?: number };
  chatApps?: { value: ChatApps; mayChange: boolean };
}
type ChatApps = 'off' | 'internal' | 'confidential';

const LAPSE = [4, 12, 24, 0];
const DAYS: [string, string][] = [
  ['Sunday', 'الأحد'],
  ['Monday', 'الاثنين'],
  ['Tuesday', 'الثلاثاء'],
  ['Wednesday', 'الأربعاء'],
  ['Thursday', 'الخميس'],
  ['Friday', 'الجمعة'],
  ['Saturday', 'السبت'],
];

export function Reach() {
  const { t, num } = useI18n();
  const personal = useSession().me?.workspace?.kind === 'personal';
  const q = useApi<ReachState>('resident/reach/state');
  const d = q.data;
  const save = async (patch: Record<string, unknown>) => {
    try {
      await api('resident/prefs', { method: 'PATCH', body: patch });
      await q.reload(true);
    } catch (e) {
      toastError(e);
    }
  };
  const setApps = async (value: ChatApps) => {
    try {
      await api('resident/reach/chat-apps', { method: 'PUT', body: { value } });
      await q.reload(true);
    } catch (e) {
      toastError(e);
    }
  };
  if (!d)
    return (
      <>
        <Head id="reach" />
        <section className="card set-card">{q.error ? <LoadError error={q.error} onRetry={q.reload} /> : <Loading lines={4} />}</section>
      </>
    );
  const p = d.prefs;
  const tg = d.channels.telegram;
  const wider = d.chatApps?.value === 'confidential';
  return (
    <>
      <Head id="reach" />
      <div className="set-list">
        <section className="card set-card">
          <div className="reach-rule">
            <b>{t('How Sullam reaches you', 'كيف يصل إليك سُلّم')}</b>
            <ol>
              <li>{t('Everything goes to Updates (the bell) at once, without a sound.', 'كل شيء يذهب إلى التنبيهات (الجرس) فورًا ودون صوت.')}</li>
              <li>{t('It reaches out (a banner on this Mac, your phone, Telegram) only outside quiet hours.', 'لا يتواصل معك (تنبيه على هذا الجهاز، هاتفك، تيليجرام) إلا خارج ساعات الهدوء.')}</li>
              <li>{t('What needs your OK or your answer always comes, and so does what can’t wait. Everything else stops after the day’s number.', 'ما يحتاج موافقتك أو إجابتك يصل دائمًا، وكذلك ما لا يحتمل الانتظار. وما عداه يتوقف بعد العدد اليومي.')}</li>
              <li>{t('In quiet hours only what you asked for in the last 30 minutes comes through, and what can’t wait under a rule of yours marked “even at night”, when it has a time Sullam can check. The rest waits; afterwards up to three things come one by one, more as one summary.', 'في ساعات الهدوء لا يصل إلا ما طلبته في آخر 30 دقيقة، وما لا يحتمل الانتظار بقاعدة لك معلّمة «حتى ليلًا» حين يكون له وقت يتحقق منه سُلّم. وينتظر الباقي؛ ثم يصل حتى ثلاثة أمور واحدًا تلو الآخر، وأكثر من ذلك في ملخص واحد.')}</li>
              <li>{t('Each morning the brief says what needs you, what was checked and is quiet, and what was set aside. On a quiet day it stays in Updates. Anything for today still unopened four waking hours later reaches you once more.', 'كل صباح يذكر الموجز ما يحتاجك، وما فُحص ولا جديد فيه، وما تُرك جانبًا. وفي اليوم الهادئ يبقى في التنبيهات. وما كان لليوم ولم يُفتح بعد أربع ساعات يقظة يصلك مرة أخرى.')}</li>
              <li>{t('Answer on one device and the others stop asking.', 'أجب من جهاز واحد فتتوقف البقية عن السؤال.')}</li>
            </ol>
            <span className="tiny muted">
              {d.today.quietNow ? t('Quiet hours now. ', 'ساعات الهدوء الآن. ') : ''}
              {t(`Today: ${num(d.today.sent)} of ${num(d.today.cap)} sent`, `اليوم: أُرسل ${num(d.today.sent)} من ${num(d.today.cap)}`)}
              {d.today.held ? t(`, ${num(d.today.held)} waiting for quiet hours to end.`, `، و${num(d.today.held)} بانتظار انتهاء ساعات الهدوء.`) : '.'}
            </span>
          </div>
        </section>

        <section className="card set-card">
          <div className="set-row">
            <div className="set-txt">
              <b>{t('Quiet hours', 'ساعات الهدوء')}</b>
              <span>{t('Nothing reaches out then. Times on this Mac’s clock.', 'لا يصل شيء خلالها. بتوقيت هذا الجهاز.')}</span>
            </div>
            <Switch on={p.quiet.on} onChange={(v) => void save({ quiet: { ...p.quiet, on: v } })} label={t('Quiet hours', 'ساعات الهدوء')} />
          </div>
          {p.quiet.on && (
            <div className="set-row reach-times">
              <Icon name="moon" size={15} className="muted" />
              <input className="input" type="time" value={p.quiet.from} onChange={(e) => e.target.value && void save({ quiet: { ...p.quiet, from: e.target.value } })} aria-label={t('From', 'من')} dir="ltr" />
              <span className="muted">{t('to', 'إلى')}</span>
              <input className="input" type="time" value={p.quiet.to} onChange={(e) => e.target.value && void save({ quiet: { ...p.quiet, to: e.target.value } })} aria-label={t('To', 'إلى')} dir="ltr" />
            </div>
          )}
          <div className="set-row">
            <div className="set-txt">
              <b>{t('Most a day', 'الحد اليومي')}</b>
              <span>{t('Reports, reminders, the morning brief and failures, everywhere together. Requests for your OK do not count.', 'التقارير والتذكيرات وموجز الصباح والإخفاقات، في كل مكان معًا. لا تُحتسب طلبات موافقتك.')}</span>
            </div>
            <input className="input reach-num" type="number" min={1} max={50} value={p.dailyCap} onChange={(e) => Number(e.target.value) >= 1 && Number(e.target.value) <= 50 && void save({ dailyCap: Number(e.target.value) })} aria-label={t('Most a day', 'الحد اليومي')} dir="ltr" />
          </div>
          <div className="set-row">
            <div className="set-txt">
              <b>{t('Requests wait', 'مدة انتظار الطلبات')}</b>
              <span>{t('When work you are not watching (an agent, a task in the background) needs your OK and nobody answers, it counts as “not done” after this long, outside quiet hours. You are told quietly.', 'حين يحتاج عمل لا تتابعه (مساعد، أو مهمة في الخلفية) موافقتك ولا يجيب أحد، يُحتسب «لم يُنفَّذ» بعد هذه المدة، خارج ساعات الهدوء. ويُبلغك بهدوء.')}</span>
            </div>
            <select className="select" value={p.lapseHours} onChange={(e) => void save({ lapseHours: Number(e.target.value) })} aria-label={t('Requests wait', 'مدة انتظار الطلبات')}>
              {LAPSE.map((h) => (
                <option key={h} value={h}>
                  {h ? t(`${h} hours`, `${num(h)} ساعة`) : t('Until answered', 'حتى تتم الإجابة')}
                </option>
              ))}
            </select>
          </div>
          <div className="set-row">
            <div className="set-txt">
              <b>{t('Hide details outside Sullam', 'إخفاء التفاصيل خارج سُلّم')}</b>
              <span>
                {/* With chat apps allowed up to Confidential, Telegram holds back only Secret work's words. */}
                {personal
                  ? wider
                    ? t('On the lock screen, the Mac’s banner and Telegram: a fixed line (“Needs your OK”, “A report is ready”) instead of what it says. Sensitive work always shows only that line on the lock screen and the banner; on Telegram, your most private work does.', 'على شاشة القفل وإشعار Mac وتيليجرام: سطر ثابت («يحتاج موافقتك»، «تقرير جاهز») بدلًا من محتواه. العمل الحساس لا يظهر منه إلا هذا السطر دائمًا على شاشة القفل والإشعار، وعلى تيليجرام أكثر أعمالك خصوصية.')
                    : t('On the lock screen, the Mac’s banner and Telegram: a fixed line (“Needs your OK”, “A report is ready”) instead of what it says. Sensitive work always shows only that line.', 'على شاشة القفل وإشعار Mac وتيليجرام: سطر ثابت («يحتاج موافقتك»، «تقرير جاهز») بدلًا من محتواه. العمل الحساس لا يظهر منه إلا هذا السطر دائمًا.')
                  : wider
                    ? t('On the lock screen, the Mac’s banner and Telegram: a fixed line (“Needs your OK”, “A report is ready”) instead of what it says. Work that is Confidential or above always shows only that line on the lock screen and the banner; on Telegram, Secret work does.', 'على شاشة القفل وإشعار Mac وتيليجرام: سطر ثابت («يحتاج موافقتك»، «تقرير جاهز») بدلًا من محتواه. العمل المصنّف «سرية» أو أعلى لا يظهر منه إلا هذا السطر دائمًا على شاشة القفل والإشعار، وعلى تيليجرام العمل المصنّف «سرية للغاية».')
                    : t('On the lock screen, the Mac’s banner and Telegram: a fixed line (“Needs your OK”, “A report is ready”) instead of what it says. Work that is Confidential or above always shows only that line.', 'على شاشة القفل وإشعار Mac وتيليجرام: سطر ثابت («يحتاج موافقتك»، «تقرير جاهز») بدلًا من محتواه. العمل المصنّف «سرية» أو أعلى لا يظهر منه إلا هذا السطر دائمًا.')}
              </span>
            </div>
            <Switch on={p.hideDetails} onChange={(v) => void save({ hideDetails: v })} label={t('Hide details outside Sullam', 'إخفاء التفاصيل خارج سُلّم')} />
          </div>
          {p.review && (
            <>
              <div className="set-row">
                <div className="set-txt">
                  <b>{t('Weekly review', 'المراجعة الأسبوعية')}</b>
                  <span>{t('Once a week, in Updates: what Sullam told you and how much was useful, what it set aside, what it asked your OK for, and any rule it offers. Nothing changes until you tap Apply.', 'مرة في الأسبوع، في التنبيهات: ما أبلغك به سُلّم وكم كان مفيدًا، وما تركه جانبًا، وما طلب موافقتك عليه، وأي قاعدة يقترحها. لا يتغير شيء حتى تضغط «طبّق».')}</span>
                </div>
                <Switch on={p.review.on} onChange={(v) => void save({ review: { ...p.review, on: v } })} label={t('Weekly review', 'المراجعة الأسبوعية')} />
              </div>
              {p.review.on && (
                <div className="set-row reach-times">
                  <Icon name="calendar-check" size={15} className="muted" />
                  <select className="select" value={p.review.day} onChange={(e) => void save({ review: { ...p.review, day: Number(e.target.value) } })} aria-label={t('Day', 'اليوم')}>
                    {DAYS.map(([en, ar], i) => (
                      <option key={en} value={i}>
                        {t(en, ar)}
                      </option>
                    ))}
                  </select>
                  <input className="input" type="time" value={p.review.at} onChange={(e) => e.target.value && void save({ review: { ...p.review, at: e.target.value } })} aria-label={t('Time', 'الوقت')} dir="ltr" />
                </div>
              )}
            </>
          )}
        </section>

        <Rules />

        <History />

        <section className="card set-card">
          <ThisPhone phones={d.channels.phones || 0} onChange={() => void q.reload(true)} />
          <div className="set-row">
            <Icon name="monitor" size={18} className="muted" />
            <div className="set-txt">
              <b>{t('This Mac', 'هذا الجهاز')}</b>
              <span>{d.channels.mac ? t('A banner when Sullam is not in front.', 'تنبيه حين لا يكون سُلّم في المقدمة.') : t('Only in Updates: this is not the Mac app.', 'في التنبيهات فقط: هذا ليس تطبيق الجهاز.')}</span>
            </div>
          </div>
          <div className="set-row">
            <Icon name="send" size={18} className="muted" />
            <div className="set-txt">
              <b>{t('Telegram', 'تيليجرام')}</b>
              <span>{d.channels.telegramBlocked ? blockedText(t, d.channels.telegramWhy, d.channels.telegramBlocked) : tg?.paired ? (tg.forward ? t(`On, through @${tg.bot}.`, `مفعّل عبر ‎@${tg.bot}.`) : t(`Paired with @${tg.bot}, but not sending.`, `مقترن بـ ‎@${tg.bot} لكنه لا يرسل.`)) : t('Not set up.', 'غير مُعدّ.')}</span>
            </div>
            {(!d.channels.telegramBlocked || tg) && (
              <Link to="/agent?tab=phone" className="btn sm">
                {tg?.paired || d.channels.telegramBlocked ? t('Change', 'تغيير') : t('Set up', 'إعداد')}
              </Link>
            )}
          </div>
          {d.chatApps && (d.chatApps.mayChange || d.chatApps.value !== 'off') && <ChatAppsRow apps={d.chatApps} personal={personal} onChange={setApps} />}
        </section>
      </div>
    </>
  );
}

interface Rule {
  id: string;
  text: string;
  effect: 'loud' | 'quiet';
  night: boolean;
  status: 'on' | 'proposed' | 'off';
  why: string | null;
  goalTitle: string | null;
}
type Sorting = 'on' | 'shadow' | 'off';

/** The person's own rules for what reaches them, in their words (round 19), and whether sorting is on. */
function Rules() {
  const { t } = useI18n();
  const q = useApi<{ rules: Rule[]; sorting: Sorting }>('resident/rules');
  const [text, setText] = useState('');
  const [effect, setEffect] = useState<'loud' | 'quiet'>('loud');
  const [night, setNight] = useState(false);
  const [busy, setBusy] = useState(false);
  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await fn();
      await q.reload(true);
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };
  const add = () =>
    act(async () => {
      await api('resident/rules', { body: { text, effect, night: effect === 'loud' && night } });
      setText('');
      setNight(false);
    });
  const d = q.data;
  return (
    <section className="card set-card">
      <div className="set-row">
        <div className="set-txt">
          <b>{t('Sorting what your goals find', 'فرز ما تجده أهدافك')}</b>
          <span>{t('Before work starts, each new thing gets a level: can’t wait, today, can wait, or set aside. Words like “urgent” in a message do not make it urgent.', 'قبل بدء العمل يأخذ كل جديد مستوى: لا يحتمل الانتظار، اليوم، يحتمل الانتظار، أو جانبًا. كلمات مثل «عاجل» في رسالة لا تجعلها عاجلة.')}</span>
        </div>
        {d && (
          <Seg<Sorting>
            options={[
              { id: 'on', label: t('On', 'مفعّل') },
              { id: 'shadow', label: t('Only note it', 'سجّل فقط') },
              { id: 'off', label: t('Off', 'متوقف') },
            ]}
            value={d.sorting}
            onChange={(v) => void act(() => api('resident/prefs', { method: 'PATCH', body: { sorting: v } }))}
          />
        )}
      </div>
      {d?.sorting === 'shadow' && <span className="tiny muted">{t('Everything is still worked on as before; the history says what sorting would have done.', 'يُعمل على كل شيء كما كان؛ ويذكر السجل ما كان الفرز سيفعله.')}</span>}
      <div className="set-row">
        <div className="set-txt">
          <b>{t('Your rules', 'قواعدك')}</b>
          <span>{t('In your own words. Only a rule marked “even at night” comes through quiet hours, and only for something with a time Sullam can check.', 'بكلماتك. لا تتجاوز ساعات الهدوء إلا قاعدة معلّمة «حتى ليلًا»، ولشيء له وقت يتحقق منه سُلّم فقط.')}</span>
        </div>
      </div>
      {q.error && <LoadError error={q.error} onRetry={q.reload} />}
      {d?.rules.map((r) => (
        <div className="set-row" key={r.id}>
          <Icon name={r.effect === 'loud' ? 'bell' : 'moon'} size={15} className="muted" />
          <div className="set-txt">
            <b dir="auto">{r.text}</b>
            <span>
              {r.effect === 'loud' ? t('Tell me more', 'أخبرني أكثر') : t('Tell me less', 'أخبرني أقل')}
              {r.night ? t(' · even at night', ' · حتى ليلًا') : ''}
              {r.goalTitle ? t(` · for ${r.goalTitle}`, ` · لـ ${r.goalTitle}`) : ''}
              {r.status === 'proposed' ? t(' · offered, not in use until you apply it', ' · مقترحة، لا تُستعمل حتى تطبّقها') : ''}
            </span>
          </div>
          {r.status === 'proposed' && (
            <button className="btn sm primary" disabled={busy} onClick={() => void act(() => api(`resident/rules/${r.id}`, { method: 'PATCH', body: { status: 'on' } }))}>
              {t('Apply', 'تطبيق')}
            </button>
          )}
          <button className="btn sm ghost" disabled={busy} onClick={() => void act(() => api(`resident/rules/${r.id}`, { method: 'DELETE' }))}>
            {r.status === 'proposed' ? t('Keep as is', 'أبقِ كما هو') : t('Remove', 'إزالة')}
          </button>
        </div>
      ))}
      <div className="set-row">
        <input className="input" dir="auto" value={text} maxLength={300} onChange={(e) => setText(e.target.value)} placeholder={effect === 'loud' ? t('Mail from my director', 'بريد من مديري') : t('Newsletters and offers', 'النشرات والعروض')} aria-label={t('A new rule', 'قاعدة جديدة')} />
        <select className="select" value={effect} onChange={(e) => setEffect(e.target.value as 'loud' | 'quiet')} aria-label={t('What it does', 'ما تفعله')}>
          <option value="loud">{t('Tell me more', 'أخبرني أكثر')}</option>
          <option value="quiet">{t('Tell me less', 'أخبرني أقل')}</option>
        </select>
        {effect === 'loud' && (
          <label className="row gap-4 small">
            <Switch on={night} onChange={setNight} label={t('Even at night', 'حتى ليلًا')} />
            <span>{t('Even at night', 'حتى ليلًا')}</span>
          </label>
        )}
        <button className="btn sm" disabled={busy || text.trim().length < 3} onClick={() => void add()}>
          {t('Add', 'إضافة')}
        </button>
      </div>
    </section>
  );
}

/**
 * The organisation's rule for chat apps (Telegram): an administrator chooses it here; everyone else reads what
 * it lets Telegram carry. Words of work above the limit go there only as a fixed line; Secret work's never do.
 */
function ChatAppsRow({ apps, personal, onChange }: { apps: { value: ChatApps; mayChange: boolean }; personal: boolean; onChange: (v: ChatApps) => void }) {
  const { t } = useI18n();
  const said: Record<ChatApps, string> = personal
    ? {
        off: t('Off: Telegram cannot be connected, and nothing is sent there.', 'متوقفة: لا يمكن ربط تيليجرام، ولا يُرسل إليه شيء.'),
        internal: t('Telegram gets the words of everyday work. For sensitive work it gets only a fixed line.', 'يصل إلى تيليجرام نص العمل اليومي. أما العمل الحساس فلا يصله منه إلا سطر ثابت.'),
        confidential: t('Telegram gets the words of sensitive work too, but never of your most private work.', 'يصل إلى تيليجرام نص العمل الحساس أيضًا، ولكن ليس نص أكثر أعمالك خصوصية أبدًا.'),
      }
    : {
        off: t('Off: no one can connect Telegram, and nothing is sent there.', 'متوقفة: لا يستطيع أحد ربط تيليجرام، ولا يُرسل إليه شيء.'),
        internal: t('Telegram gets the words of work up to Internal. For Confidential and Secret work it gets only a fixed line.', 'يصل إلى تيليجرام نص العمل حتى «داخلية». أما العمل المصنّف «سرية» أو «سرية للغاية» فلا يصله منه إلا سطر ثابت.'),
        confidential: t('Telegram gets the words of work up to Confidential. For Secret work it gets only a fixed line.', 'يصل إلى تيليجرام نص العمل حتى «سرية». أما العمل المصنّف «سرية للغاية» فلا يصله منه إلا سطر ثابت.'),
      };
  const label = personal ? t('Chat apps', 'تطبيقات المحادثة') : t('Chat apps for everyone', 'تطبيقات المحادثة للجميع');
  return (
    <div className="set-row">
      <Icon name="messages-square" size={18} className="muted" />
      <div className="set-txt">
        <b>{label}</b>
        <span>{said[apps.value]}</span>
      </div>
      {apps.mayChange && (
        <select className="select" value={apps.value} onChange={(e) => onChange(e.target.value as ChatApps)} aria-label={label}>
          <option value="off">{t('Off', 'متوقفة')}</option>
          <option value="internal">{personal ? t('On, not sensitive work', 'مفعّلة، دون العمل الحساس') : t('On, up to Internal', 'مفعّلة، حتى «داخلية»')}</option>
          <option value="confidential">{personal ? t('On, sensitive work too', 'مفعّلة، مع العمل الحساس') : t('On, up to Confidential', 'مفعّلة، حتى «سرية»')}</option>
        </select>
      )}
    </div>
  );
}

/** Notifications on the phone this page is open on; elsewhere, how many phones have them. */
function ThisPhone({ phones, onChange }: { phones: number; onChange: () => void }) {
  const { t, num } = useI18n();
  const { me } = useSession();
  const here = me?.door === 'phone';
  const [state, setState] = useState<PushState | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (here) void pushState().then(setState);
  }, [here]);
  const flip = async (on: boolean) => {
    setBusy(true);
    try {
      const next = on ? await turnOn() : await turnOff();
      setState(next);
      if (on && next === 'denied') toast(t('Notifications are blocked for Sullam in this phone’s settings.', 'الإشعارات محظورة لسُلّم في إعدادات هذا الهاتف.'), { tone: 'danger' });
      onChange();
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };
  const test = async () => {
    setBusy(true);
    try {
      await sendTest();
      toast(t('Sent. It should arrive in a moment.', 'أُرسل. سيصل بعد لحظة.'));
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };
  if (!here)
    return (
      <div className="set-row">
        <Icon name="smartphone" size={18} className="muted" />
        <div className="set-txt">
          <b>{t('Your phone', 'هاتفك')}</b>
          <span>{phones ? t(`Notifications on ${num(phones)} ${phones === 1 ? 'phone' : 'phones'}.`, `الإشعارات مفعّلة على ${num(phones)} ${phones === 1 ? 'هاتف' : 'هواتف'}.`) : t('Turn them on from Sullam on your phone, in this same page.', 'فعّلها من سُلّم على هاتفك، في هذه الصفحة نفسها.')}</span>
        </div>
      </div>
    );
  const words: Record<PushState, string> = {
    on: t('On. Approvals and questions come even when Sullam is closed.', 'مفعّلة. تصل الموافقات والأسئلة حتى حين يكون سُلّم مغلقًا.'),
    off: t('Off. Turn on to hear from Sullam when it is closed.', 'متوقفة. فعّلها لتصلك أخبار سُلّم حين يكون مغلقًا.'),
    denied: t('Blocked in this phone’s settings (Settings → Notifications → Sullam).', 'محظورة في إعدادات الهاتف (الإعدادات ← الإشعارات ← سُلّم).'),
    'install-first': t('Add Sullam to your Home Screen first (Share → Add to Home Screen), then open it from there.', 'أضف سُلّم إلى الشاشة الرئيسية أولًا (مشاركة ← إضافة إلى الشاشة الرئيسية)، ثم افتحه من هناك.'),
    unsupported: t('This browser cannot receive notifications.', 'لا يستطيع هذا المتصفح استقبال الإشعارات.'),
  };
  return (
    <div className="set-row">
      <Icon name="smartphone" size={18} className="muted" />
      <div className="set-txt">
        <b>{t('This phone', 'هذا الهاتف')}</b>
        <span>{state ? words[state] : t('Checking…', 'جارٍ التحقق…')}</span>
      </div>
      {state === 'on' && (
        <button type="button" className="btn sm ghost" onClick={() => void test()} disabled={busy}>
          {t('Test', 'اختبار')}
        </button>
      )}
      {busy ? <Spinner /> : (state === 'on' || state === 'off') && <Switch on={state === 'on'} onChange={(v) => void flip(v)} label={t('Notifications on this phone', 'الإشعارات على هذا الهاتف')} />}
    </div>
  );
}

