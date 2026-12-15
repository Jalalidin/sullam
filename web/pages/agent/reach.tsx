// Reach on the phone: a Telegram bot the person makes for themselves. Sullam talks to it from this
// computer; it answers only the one chat that sent the pairing code. Messages pass through Telegram.
import { useState, type ReactNode } from 'react';
import { api } from '../../lib/api.ts';
import { useI18n } from '../../lib/i18n.tsx';
import { Icon, RelTime, Switch, confirmDialog, toastError } from '../../ui/index.tsx';

export interface Telegram {
  bot: string;
  name: string;
  paired: boolean;
  chatName: string | null;
  /** The Telegram username of whoever sent the code, and when. */
  chatUsername?: string | null;
  pairedAt?: string | null;
  pairCode: string | null;
  pairUntil: string | null;
  /** Set when the code was cancelled after too many wrong ones. */
  pairCancelled?: string | null;
  forward: boolean;
  connectedAt: string;
  listening: boolean;
}

/** A handle or command kept left to right inside an Arabic sentence. */
const Ltr = ({ children }: { children: ReactNode }) => <bdi dir="ltr">{children}</bdi>;

/** Why Telegram cannot be used here, in the language the page is shown in; the server's own words otherwise. */
export function blockedText(t: (en: string, ar: string) => string, why: 'off' | 'closed' | null | undefined, said?: string | null): string {
  if (why === 'off') return t('Chat apps are turned off for everyone here, so Telegram cannot be used.', 'تطبيقات المحادثة متوقفة للجميع هنا، لذلك لا يمكن استخدام تيليجرام.');
  if (why === 'closed') return t('Sullam is set to call only addresses inside your network, so Telegram cannot be used here.', 'سُلّم مضبوط على ألا يتصل إلا بعناوين داخل شبكتك، لذلك لا يمكن استخدام تيليجرام هنا.');
  return said || '';
}

export function PhoneCard({ telegram, blocked, why, onChange }: { telegram: Telegram | null; blocked?: string | null; why?: 'off' | 'closed' | null; onChange: () => void }) {
  const { t } = useI18n();
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState('');
  const act = async (what: string, path: string, body: any = {}) => {
    setBusy(what);
    try {
      await api(`resident/reach/telegram${path}`, { body });
      onChange();
      return true;
    } catch (e) {
      toastError(e);
      return false;
    } finally {
      setBusy('');
    }
  };
  const connect = async () => {
    if (await act('connect', '', { token: token.trim() })) setToken('');
  };
  const off = async () => {
    const ok = await confirmDialog({ title: t('Disconnect Telegram?', 'فصل تيليجرام؟'), body: t('Sullam forgets the bot and stops answering it. The bot stays in your Telegram until you delete it there.', 'ينسى سُلّم البوت ويتوقف عن الرد عليه. ويبقى البوت في تيليجرام حتى تحذفه من هناك.'), confirm: t('Disconnect', 'فصل') });
    if (ok) await act('off', '/off');
  };

  return (
    <section className="ag2-section">
      <div className="ag2-section-head">
        <h2>{t('On your phone', 'على هاتفك')}</h2>
      </div>
      <div className="card pad ag2-phone">
        <span className="ag2-phone-ico" aria-hidden>
          <Icon name="send" size={18} />
        </span>
        {blocked ? (
          // The outbound rule, or chat apps turned off for everyone, keeps Telegram out: say which, and offer only
          // what still makes sense.
          <div className="ag2-phone-body">
            <b>{t('Telegram is not available here', 'تيليجرام غير متاح هنا')}</b>
            <p className="small muted">{blockedText(t, why, blocked)}</p>
            {telegram && (
              <div className="ag2-phone-row">
                <button className="btn sm ghost" disabled={!!busy} onClick={off}>
                  <Icon name="unplug" />
                  {t('Disconnect', 'فصل')}
                </button>
              </div>
            )}
          </div>
        ) : !telegram ? (
          <div className="ag2-phone-body">
            <b>{t('Talk to your assistant from Telegram', 'تحدّث إلى مساعدك من تيليجرام')}</b>
            <p className="small muted">{t('Ask it things on the go, get its reports, and approve or decline with a tap.', 'اسأله وأنت في الطريق، واستلم تقاريره، ووافق أو ارفض بلمسة.')}</p>
            <ol className="ag2-steps small">
              <li>
                {t('In Telegram, open', 'في تيليجرام، افتح')} <Ltr>@BotFather</Ltr> {t('and send', 'وأرسل')} <Ltr>/newbot</Ltr>.
              </li>
              <li>{t('Give the bot any name. BotFather replies with a token.', 'سمِّ البوت أي اسم، وسيرد BotFather برمز.')}</li>
              <li>{t('Paste the token here.', 'الصق الرمز هنا.')}</li>
            </ol>
            <div className="ag2-phone-row">
              <input className="input" type="password" dir="ltr" autoComplete="off" spellCheck={false} value={token} onChange={(e) => setToken(e.target.value)} placeholder="123456789:AA…" aria-label={t('Bot token', 'رمز البوت')} />
              <button className="btn primary" disabled={!token.trim() || !!busy} onClick={connect}>
                {t('Connect', 'اتصال')}
              </button>
            </div>
            <p className="tiny muted ag2-form-note">
              <Icon name="info" size={12} />
              {t('Messages to and from the bot pass through Telegram. The token is kept sealed on this computer.', 'الرسائل من البوت وإليه تمر عبر تيليجرام. ويُحفظ الرمز مختومًا على هذا الحاسوب.')}
            </p>
          </div>
        ) : !telegram.paired ? (
          <div className="ag2-phone-body">
            <b>
              {t('One more step: send this code to', 'خطوة أخيرة: أرسل هذا الرمز إلى')} <Ltr>@{telegram.bot}</Ltr>
            </b>
            {telegram.pairCode ? (
              <>
                <div className="ag2-code" dir="ltr">
                  {telegram.pairCode}
                </div>
                <p className="small muted">
                  <a href={`https://t.me/${telegram.bot}?start=${telegram.pairCode}`} target="_blank" rel="noreferrer">
                    {t('Open the bot in Telegram', 'افتح البوت في تيليجرام')}
                  </a>
                  {' · '}
                  {t('The code works until', 'يعمل الرمز حتى')} <RelTime at={telegram.pairUntil} />
                </p>
              </>
            ) : telegram.pairCancelled ? (
              <p className="small ag2-err">
                <Icon name="triangle-alert" size={12} />
                {t('The code was cancelled after five wrong codes were sent to the bot. Ask for a new one to pair.', 'أُلغي الرمز بعد إرسال خمسة رموز خاطئة إلى البوت. اطلب رمزًا جديدًا للربط.')}
              </p>
            ) : (
              <p className="small muted">{t('The code ran out.', 'انتهت صلاحية الرمز.')}</p>
            )}
            <div className="ag2-phone-row">
              <button className="btn sm" disabled={!!busy} onClick={() => act('pair', '/pair')}>
                <Icon name="refresh-cw" />
                {t('New code', 'رمز جديد')}
              </button>
              <button className="btn sm ghost" disabled={!!busy} onClick={off}>
                {t('Cancel', 'إلغاء')}
              </button>
            </div>
            <p className="tiny muted">{t('Only the chat that sends the code is answered. Anyone else who finds the bot is ignored.', 'لا يُجاب إلا المحادثة التي ترسل الرمز. ويُتجاهل أي شخص آخر يجد البوت.')}</p>
          </div>
        ) : (
          <div className="ag2-phone-body">
            <b>
              {t(`Connected to ${telegram.chatName || 'your chat'} through`, `متصل بـ${telegram.chatName || 'محادثتك'} عبر`)} <Ltr>@{telegram.bot}</Ltr>
            </b>
            {(telegram.chatUsername || telegram.pairedAt) && (
              <p className="small muted">
                {telegram.chatUsername && (
                  <>
                    {t('Telegram account', 'حساب تيليجرام')} <Ltr>@{telegram.chatUsername}</Ltr>
                  </>
                )}
                {telegram.chatUsername && telegram.pairedAt && ' · '}
                {telegram.pairedAt && (
                  <>
                    {t('paired', 'رُبط')} <RelTime at={telegram.pairedAt} />
                  </>
                )}
              </p>
            )}
            {!telegram.listening && (
              <p className="tiny ag2-err">
                <Icon name="triangle-alert" size={12} />
                {t('Not reaching Telegram right now. It tries again on its own.', 'لا يصل إلى تيليجرام الآن، وسيعيد المحاولة وحده.')}
              </p>
            )}
            <p className="small muted">
              {t('Send it a message to ask anything. These work there too:', 'أرسل إليه رسالة لتسأل أي شيء. وتعمل هناك أيضًا:')} <Ltr>/status</Ltr> <Ltr>/pause</Ltr> <Ltr>/resume</Ltr>
            </p>
            <label className="ag2-check">
              <Switch on={telegram.forward} onChange={(v) => act('forward', '/forward', { on: v })} disabled={!!busy} label={t('Send reports and requests to my phone', 'أرسل التقارير والطلبات إلى هاتفي')} />
              <span>
                <b>{t('Send reports and requests to my phone', 'أرسل التقارير والطلبات إلى هاتفي')}</b>
                <span className="tiny muted">{t('Reports, approvals, questions and anything that did not finish.', 'التقارير والموافقات والأسئلة وكل ما لم يكتمل.')}</span>
              </span>
            </label>
            <div className="ag2-phone-row">
              <button className="btn sm ghost" disabled={!!busy} onClick={off}>
                <Icon name="unplug" />
                {t('Disconnect', 'فصل')}
              </button>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
