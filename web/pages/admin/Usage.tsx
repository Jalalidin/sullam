// Settings → Usage: how much Sullam asked of the AI accounts today and this week, split into what you
// asked for and what Sullam did by itself, by account and by purpose, with the daily limits and a monthly
// spending limit in dollars (server/usage).
// The counts are Sullam's own; a plan's real allowance is the provider's, and the two can differ. The
// cost is an estimate at list prices (server/providers/facts.ts), in dollars with the dirham beside it.
import { api, useApi } from '../../lib/api.ts';
import { useI18n } from '../../lib/i18n.tsx';
import { Icon, Loading, LoadError, Meter, Seg, toastError } from '../../ui/index.tsx';
import { Head } from './shared.tsx';

interface UsageData {
  today: { you: number; own: number; total: number };
  limits: { own: number; all: number; monthUsd: number };
  ownPaused: boolean;
  resetsAt: string;
  week: { day: string; you: number; own: number }[];
  accounts: { account: string; name: string; model: string; requests: number; tokens_in: number; tokens_out: number; tokens_cached: number; cost_micro: number; unpriced: number; billing: 'metered' | 'plan' | 'none' }[];
  what: { what: string; source: 'you' | 'own'; requests: number }[];
  plans: { account: string; name: string; at: string; message: string }[];
  other: number;
  /** Millionths of a US dollar, estimated at list prices when each request was made. */
  cost: { today: number; week: number; unpricedToday: number; unpricedWeek: number };
  /** This calendar month's priced requests, in millionths of a dollar, and whether its limit is reached. */
  month: { cost: number; reached: boolean; warnAt: number };
  aedPerUsd: number;
}

const OWN = [100, 300, 1000, 0];
const ALL = [0, 300, 1000, 3000];
const MONTH_USD = [0, 10, 25, 50, 100];

export function Usage() {
  const { t, num, rel, lang, money } = useI18n();
  const q = useApi<UsageData>('usage');
  const d = q.data;
  const save = async (patch: Partial<UsageData['limits']>) => {
    try {
      await api('usage/limits', { method: 'PATCH', body: patch });
      await q.reload(true);
    } catch (e) {
      toastError(e);
    }
  };
  if (!d)
    return (
      <>
        <Head id="usage" />
        <section className="card set-card">{q.error ? <LoadError error={q.error} onRetry={q.reload} /> : <Loading lines={4} />}</section>
      </>
    );
  const WHAT: Record<string, [string, string]> = {
    chat: ['Your chats', 'محادثاتك'],
    title: ['Naming chats', 'تسمية المحادثات'],
    'follow-up': ['Suggesting what to ask next', 'اقتراح ما تسأله بعد ذلك'],
    summary: ['Folding long chats', 'تلخيص المحادثات الطويلة'],
    check: ['Checking work before it is done', 'التحقق من العمل قبل إنهائه'],
    noticing: ['Noticing meetings and reminders', 'ملاحظة المواعيد والتذكيرات'],
    sorting: ['Sorting what your goals find', 'فرز ما تجده أهدافك'],
    memory: ['Tidying memory', 'ترتيب الذاكرة'],
    meeting: ['Meeting notes', 'ملاحظات الاجتماعات'],
    agent: ['Your assistants, on their own', 'مساعدوك، من تلقاء أنفسهم'],
    routine: ['Workflows', 'سير العمل'],
    desk: ['Desks', 'المكاتب'],
    mcp: ['Other apps asking Sullam', 'تطبيقات أخرى تسأل سُلّم'],
    a2a: ['Other agents asking Sullam', 'وكلاء آخرون يسألون سُلّم'],
  };
  const whatName = (w: string) => (WHAT[w] ? t(WHAT[w][0], WHAT[w][1]) : w);
  // An estimate in dollars, with the dirham at its fixed rate; amounts under a cent are not shown as 0.
  const usd = (micro: number) => {
    const v = micro / 1e6;
    return v > 0 && v < 0.01 ? t('under USD 0.01', 'أقل من 0.01 دولار أمريكي') : money(v, 'USD');
  };
  const aed = (micro: number) => {
    const v = (micro / 1e6) * d.aedPerUsd;
    return v > 0 && v < 0.01 ? t('under AED 0.01', 'أقل من 0.01 درهم') : money(v, 'AED');
  };
  const priceOf = (a: UsageData['accounts'][number]) =>
    a.billing === 'plan' ? t('part of your plan', 'ضمن اشتراكك') : a.billing === 'none' ? t('no charge per request', 'دون رسوم لكل طلب') : a.unpriced === a.requests ? t('price not known', 'السعر غير معروف') : usd(a.cost_micro);
  // Only plans and models on this computer so far: there is nothing to price.
  const metered = d.accounts.some((a) => a.billing === 'metered') || d.cost.week > 0 || d.cost.unpricedWeek > 0;
  const ownMax = d.limits.own || Math.max(d.today.own, 1);
  const allMax = d.limits.all || Math.max(d.today.total, 1);
  const peak = Math.max(1, ...d.week.map((w) => w.you + w.own));
  const dayName = (day: string) => new Intl.DateTimeFormat(lang === 'ar' ? 'ar-AE' : 'en-GB', { weekday: 'narrow' }).format(new Date(`${day}T12:00:00`));
  const reset = new Intl.DateTimeFormat(lang === 'ar' ? 'ar-AE-u-nu-latn' : 'en-GB', { hour: '2-digit', minute: '2-digit' }).format(new Date(d.resetsAt));
  return (
    <>
      <Head id="usage" />
      <div className="set-list">
        <section className="card set-card">
          {d.month.reached ? (
            <div className="usage-paused">
              <Icon name="pause" size={14} />
              {t('This month’s spending limit is reached. New chats and Sullam’s own work wait for the 1st, or raise the limit below.', 'بلغت حد الإنفاق لهذا الشهر. تنتظر المحادثات الجديدة وعمل سُلّم الذاتي حتى أول الشهر، أو ارفع الحد أدناه.')}
            </div>
          ) : (
            d.ownPaused && (
              <div className="usage-paused">
                <Icon name="pause" size={14} />
                {t('Sullam’s own work is paused until midnight. Your chats go on.', 'عمل سُلّم الذاتي متوقف حتى منتصف الليل. محادثاتك مستمرة.')}
              </div>
            )
          )}
          <div className="usage-meter">
            <div className="usage-line">
              <b>{t('Sullam’s own work today', 'عمل سُلّم الذاتي اليوم')}</b>
              <span className="usage-num">{d.limits.own ? t(`${num(d.today.own)} of ${num(d.limits.own)}`, `${num(d.today.own)} من ${num(d.limits.own)}`) : num(d.today.own)}</span>
            </div>
            <Meter value={d.today.own} max={ownMax} tone={d.ownPaused ? 'attention' : undefined} label={t('Sullam’s own work today', 'عمل سُلّم الذاتي اليوم')} />
            <span className="tiny muted">{t('Assistants on their own, noticing, tidying memory, scheduled workflows.', 'المساعدون من تلقاء أنفسهم، والملاحظة، وترتيب الذاكرة، وسير العمل المجدول.')}</span>
          </div>
          <div className="usage-meter">
            <div className="usage-line">
              <b>{t('Everything today', 'كل شيء اليوم')}</b>
              <span className="usage-num">{d.limits.all ? t(`${num(d.today.total)} of ${num(d.limits.all)}`, `${num(d.today.total)} من ${num(d.limits.all)}`) : t(`${num(d.today.total)} requests`, `${num(d.today.total)} طلبًا`)}</span>
            </div>
            <Meter value={d.today.total} max={allMax} label={t('Everything today', 'كل شيء اليوم')} />
            <span className="tiny muted">{t(`Yours ${num(d.today.you)}, Sullam’s own ${num(d.today.own)}. Counts start again at ${reset}.`, `لك ${num(d.today.you)}، ولسُلّم ${num(d.today.own)}. يبدأ العد من جديد عند ${reset}.`)}</span>
          </div>
          <div className="usage-week" aria-label={t('The last seven days', 'آخر سبعة أيام')}>
            {d.week.map((w) => (
              <div key={w.day} className="usage-day" title={`${w.day}: ${w.you + w.own}`}>
                <div className="usage-bar">
                  <i className="own" style={{ height: `${(w.own / peak) * 100}%` }} />
                  <i style={{ height: `${(w.you / peak) * 100}%` }} />
                </div>
                <span className="tiny muted">{dayName(w.day)}</span>
              </div>
            ))}
          </div>
        </section>

        <section className="card set-card">
          <div className="set-row">
            <div className="set-txt">
              <b>{t('Limit for Sullam’s own work', 'حد عمل سُلّم الذاتي')}</b>
              <span>{t('Requests a day. At the limit, new work it would start by itself waits for tomorrow; your chats and work you asked for go on.', 'طلبات في اليوم. عند الحد، ينتظر العمل الذي يبدؤه بنفسه حتى الغد؛ وتستمر محادثاتك والعمل الذي طلبته.')}</span>
            </div>
            <Seg<string> value={String(d.limits.own)} onChange={(v) => void save({ own: Number(v) })} options={OWN.map((n) => ({ id: String(n), label: n ? num(n) : t('None', 'بلا حد') }))} />
          </div>
          <div className="set-row">
            <div className="set-txt">
              <b>{t('Limit for everything', 'الحد لكل شيء')}</b>
              <span>{t('Requests a day, yours included. At the limit, new chats wait for tomorrow.', 'طلبات في اليوم، بما فيها طلباتك. عند الحد، تنتظر المحادثات الجديدة حتى الغد.')}</span>
            </div>
            <Seg<string> value={String(d.limits.all)} onChange={(v) => void save({ all: Number(v) })} options={ALL.map((n) => ({ id: String(n), label: n ? num(n) : t('None', 'بلا حد') }))} />
          </div>
        </section>

        <section className="card set-card">
          <div className="usage-meter">
            <div className="usage-line">
              <b>{t('Estimated cost', 'التكلفة التقديرية')}</b>
              <span className="usage-num">{metered ? usd(d.cost.today) : '—'}</span>
            </div>
            <span className="tiny muted">
              {metered
                ? t(`Today ${aed(d.cost.today)}. The last seven days ${usd(d.cost.week)} (${aed(d.cost.week)}).`, `اليوم ${aed(d.cost.today)}. آخر سبعة أيام ${usd(d.cost.week)} (${aed(d.cost.week)}).`)
                : t('Today’s requests went through your plan or a model on this computer: nothing is charged per request.', 'مرّت طلبات اليوم عبر اشتراكك أو نموذج على هذا الحاسوب: لا رسوم لكل طلب.')}
              {d.cost.unpricedWeek ? t(` ${num(d.cost.unpricedWeek)} requests to models whose price Sullam does not know are not included; set it in Settings → Models.`, ` لا يشمل ذلك ${num(d.cost.unpricedWeek)} طلبًا لنماذج لا يعرف سُلّم سعرها؛ حدّده من الإعدادات ← النماذج.`) : ''}
            </span>
          </div>
          {d.limits.monthUsd > 0 && (
            <div className="usage-meter">
              <div className="usage-line">
                <b>{t('This month', 'هذا الشهر')}</b>
                <span className="usage-num">{t(`${usd(d.month.cost)} of ${money(d.limits.monthUsd, 'USD')}`, `${usd(d.month.cost)} من ${money(d.limits.monthUsd, 'USD')}`)}</span>
              </div>
              <Meter value={d.month.cost} max={d.limits.monthUsd * 1e6} tone={d.month.cost >= d.limits.monthUsd * 1e6 * d.month.warnAt ? 'attention' : undefined} label={t('Spending this month', 'الإنفاق هذا الشهر')} />
            </div>
          )}
          <div className="set-row">
            <div className="set-txt">
              <b>{t('Monthly spending limit, in US dollars', 'حد الإنفاق الشهري، بالدولار الأمريكي')}</b>
              <span>{t(`For models paid per request, estimated. You are told at ${Math.round(d.month.warnAt * 100)}%; at the limit, new chats and Sullam’s own work wait for the 1st. Plans and models on this computer do not count.`, `للنماذج المدفوعة لكل طلب، تقديريًا. يصلك تنبيه عند ${Math.round(d.month.warnAt * 100)}%؛ وعند الحد تنتظر المحادثات الجديدة وعمل سُلّم الذاتي حتى أول الشهر. لا تُحتسب الاشتراكات ولا النماذج على هذا الحاسوب.`)}</span>
            </div>
            <Seg<string>
              value={String(d.limits.monthUsd)}
              onChange={(v) => void save({ monthUsd: Number(v) })}
              options={[...new Set([...MONTH_USD, d.limits.monthUsd])].sort((a, b) => a - b).map((n) => ({ id: String(n), label: n ? num(n) : t('None', 'بلا حد') }))}
            />
          </div>
          <div className="usage-list">
            <b>{t('Today, by account', 'اليوم، حسب الحساب')}</b>
            {d.accounts.length ? (
              d.accounts.map((a) => (
                <div key={`${a.account}|${a.model}`} className="usage-row usage-acct">
                  <span className="grow ellipsis">
                    {a.name} <span className="muted">· {a.model}</span>
                  </span>
                  <span className="usage-num">{t(`${num(a.requests)} · ${num(a.tokens_in + a.tokens_out)} tokens`, `${num(a.requests)} · ${num(a.tokens_in + a.tokens_out)} رمزًا`)}</span>
                  <span className="usage-cost tiny muted">{priceOf(a)}</span>
                </div>
              ))
            ) : (
              <span className="tiny muted">{t('Nothing asked today yet.', 'لم يُطلب شيء اليوم بعد.')}</span>
            )}
          </div>
          {d.what.length > 0 && (
            <div className="usage-list">
              <b>{t('Today, by what it was for', 'اليوم، حسب الغرض')}</b>
              {d.what.map((w) => (
                <div key={`${w.what}|${w.source}`} className="usage-row">
                  <span className="grow ellipsis">
                    {whatName(w.what)} <span className="muted">· {w.source === 'own' ? t('Sullam’s own', 'ذاتي') : t('yours', 'لك')}</span>
                  </span>
                  <span className="usage-num">{num(w.requests)}</span>
                </div>
              ))}
            </div>
          )}
          {d.plans.map((p) => (
            <div key={p.account} className="usage-plan tiny">
              <Icon name="circle-alert" size={13} />
              {t(`${p.name} said its usage limit was reached, ${rel(p.at)}.`, `قال ${p.name} إن حد الاستخدام بلغ، ${rel(p.at)}.`)}
            </div>
          ))}
          <p className="tiny muted usage-note">
            {t('These are Sullam’s own counts. Your plan’s allowance is set by its provider and may count differently. Costs are estimates at list prices; your bill may differ. Web searches and calls with the Grok or Gemini voice are not counted here.', 'هذه أعداد سُلّم نفسه. يحدد مزوّد اشتراكك حدّه وقد يحسبه بطريقة مختلفة. التكاليف تقديرية بحسب الأسعار المعلنة، وقد تختلف فاتورتك. لا تُحتسب هنا عمليات البحث في الويب ولا المكالمات بصوت Grok أو Gemini.')}
            {d.other ? t(` ${num(d.other)} more today were not tied to one person (desks, workflows’ letters, reading scans).`, ` و${num(d.other)} طلبًا آخر اليوم لم يرتبط بشخص (المكاتب، رسائل سير العمل، قراءة المسوحات).`) : ''}
          </p>
        </section>
      </div>
    </>
  );
}
