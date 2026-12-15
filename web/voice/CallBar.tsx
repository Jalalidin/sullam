// The call in progress, as one row: who has the floor, the words, the work, and the controls.
// Inside a message box it sits at the top of the box; anywhere else it floats at the foot of the window.
import { useEffect, useState } from 'react';
import { onPhone } from '../lib/api.ts';
import { useI18n } from '../lib/i18n.tsx';
import { openPage } from '../lib/desktop.ts';
import { cx, Icon, Spinner } from '../ui/index.tsx';
import { call, useCall, useCallDocked, type CallProblem, type CallState } from './call.ts';
import type { MicError } from './capture.ts';
import { askingText, micHelp } from './mic-help.ts';
import { Presence } from './presence/Presence.tsx';
import { bringCallForward, useCallView } from './view.ts';
import './call.css';

export function Clock({ from }: { from: number }) {
  const [, tick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(timer);
  }, []);
  const secs = Math.max(0, Math.floor((Date.now() - from) / 1000));
  return <span className="call-time mono">{`${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`}</span>;
}

/** The end of a long line, from a word boundary: the newest words are the ones that matter. */
export const tail = (s: string, max = 150) => {
  if (s.length <= max) return s;
  const cut = s.slice(-max);
  return `…${cut.slice(cut.indexOf(' ') + 1)}`;
};

function problemText(p: CallProblem, detail: string, t: (en: string, ar: string) => string): [string, string | null] {
  if (p.startsWith('mic-')) return [micHelp(p.slice(4) as MicError['kind'], t).text, null];
  switch (p) {
    case 'off':
      return [t('Voice calls are switched off. Switch them on under Settings → General.', 'المكالمات الصوتية متوقفة. شغّلها من الإعدادات ← عام.'), '/settings/general'];
    case 'none':
      return [t('A call needs a realtime voice. Add an xAI (Grok) or Gemini key under Settings → AI models.', 'تحتاج المكالمة إلى صوت فوري. أضف مفتاح xAI (Grok) أو Gemini من الإعدادات ← نماذج الذكاء الاصطناعي.'), '/settings/models?add=1'];
    case 'no-local':
      return [t('A call on this computer needs its speech model. Turn it on under Settings → Reading files.', 'تحتاج المكالمة على هذا الحاسوب إلى نموذج الكلام. شغّله من الإعدادات ← قراءة الملفات.'), '/settings/reading'];
    case 'held':
      return [t('This chat holds material the realtime voice may not receive. Start the call from a new chat.', 'تحتوي هذه المحادثة على مواد لا يجوز أن يتلقاها الصوت الفوري. ابدأ المكالمة من محادثة جديدة.'), null];
    case 'reload':
      return [t('The voice for calls was set up after this page was opened. Reload once, then call again.', 'تم إعداد صوت المكالمات بعد فتح هذه الصفحة. أعد التحميل مرة واحدة ثم اتصل من جديد.'), 'reload'];
    case 'lost':
      return [`${t('The call was lost.', 'انقطعت المكالمة.')} ${detail}`.trim(), null];
    default:
      // The server's words when the realtime service turned the key down (server/voice/call.ts).
      return [`${t('The call could not start.', 'تعذّر بدء المكالمة.')} ${detail}`.trim(), /refused the key/.test(detail) ? '/settings/models' : null];
  }
}

function words(s: CallState, t: (en: string, ar: string) => string, lang: string): [string, string] {
  if (s.status === 'connecting') return s.asking ? [t('Allow the microphone', 'اسمح بالميكروفون'), askingText(t)] : [t('Connecting…', 'جارٍ الاتصال…'), ''];
  if (s.waiting === 'approval') return [t('Needs you', 'بانتظارك'), t('A decision is waiting in the chat. Sullam carries on when you choose.', 'هناك قرار بانتظارك في المحادثة. يكمل سُلّم عند اختيارك.')];
  if (s.waiting === 'question') return [t('Needs you', 'بانتظارك'), t('A question is waiting in the chat.', 'هناك سؤال بانتظارك في المحادثة.')];
  if (s.status === 'speaking') return [s.name, tail(s.said)];
  if (s.status === 'thinking') return [t('Working', 'يعمل'), (lang === 'ar' ? s.workAr || s.work : s.work) || t('Thinking…', 'يفكّر…')];
  if (s.muted) return [t('Muted', 'مكتوم'), t('Sullam cannot hear you until you unmute.', 'لا يسمعك سُلّم حتى تلغي الكتم.')];
  return [t('Listening', 'يستمع'), s.heard ? tail(s.heard) : t('Just talk. Sullam answers out loud.', 'تحدّث فحسب، وسيجيبك سُلّم بصوت مسموع.')];
}

/** The call's state in a word or two, for the screen reader's live region (the bar, beside and full screen).
 *  It speaks only when something changes that the person cannot hear for themselves: connecting, the microphone
 *  to allow, paused, a decision or question waiting, muted. Speaking, thinking and listening come and go with
 *  every exchange and Sullam's own voice already tells them; read out, they would talk over it, and the speakers
 *  can carry the screen reader into the microphone. So all three are the same steady words, said once. The clock
 *  and the words said and heard show outside the region. */
export function callMoment(s: CallState, t: (en: string, ar: string) => string): string {
  if (s.status === 'connecting') return s.asking ? t('Allow the microphone', 'اسمح بالميكروفون') : t('Connecting…', 'جارٍ الاتصال…');
  if (s.paused) return t('Paused', 'متوقّف مؤقتًا');
  if (s.waiting) return t('Needs you', 'بانتظارك');
  if (s.muted) return t('Muted', 'مكتوم');
  return t('In the call', 'في المكالمة');
}

export function CallBar({ floating }: { floating?: boolean }) {
  const s = useCall();
  const view = useCallView();
  const { t, lang } = useI18n();
  const go = openPage;
  // A bigger view of the call is showing it (CallLayer): the box keeps only problems.
  if (s.status !== 'idle' && view !== 'bar') return null;

  if (s.status === 'idle') {
    if (!s.problem) return null;
    const [text, settings] = problemText(s.problem, s.detail, t);
    const mic = s.problem.startsWith('mic-') ? micHelp(s.problem.slice(4) as MicError['kind'], t) : null;
    return (
      <div className={cx('call-bar problem', floating && 'floating')} role="alert">
        <Icon name="mic-off" size={17} className="call-problem-ico" />
        <span className="grow call-problem-text" dir="auto">
          {text}
        </span>
        {mic?.action && (
          <button
            type="button"
            className="btn sm"
            onClick={() => {
              call.dismiss();
              mic.action!.onClick();
            }}
          >
            {mic.action.label}
          </button>
        )}
        {settings && (
          <button
            type="button"
            className="btn sm"
            onClick={() => {
              call.dismiss();
              // What is typed in the message box is kept as a draft, so a reload loses nothing.
              if (settings === 'reload') window.location.reload();
              else go(settings);
            }}
          >
            {settings === 'reload' ? t('Reload', 'إعادة التحميل') : t('Open settings', 'فتح الإعدادات')}
          </button>
        )}
        <button type="button" className="btn sm ghost icon" onClick={call.dismiss} aria-label={t('Close', 'إغلاق')} title={t('Close', 'إغلاق')}>
          <Icon name="x" />
        </button>
      </div>
    );
  }

  const [who, line] = words(s, t, lang);
  // Which service hears the call is always shown: the sound leaves this computer for it.
  const engine = s.engine === 'xai' ? 'Grok' : s.engine === 'gemini' ? 'Gemini' : s.engine === 'local' ? (onPhone() ? t("On your Mac", "على الماك") : t('On this computer', 'على هذا الحاسوب')) : '';
  // The server's reason when the realtime service turned the key down (server/voice/call.ts, liveToken).
  const keyRefused = !s.note && /refused the key/.test(s.fellBack);
  // Why a better voice was passed over, in the words of the voice that took its place.
  const passedOver = !s.fellBack
    ? ''
    : s.engine === 'gemini'
      ? t('Grok Voice did not connect, so this call uses Gemini.', 'لم يتصل صوت Grok، لذا تستخدم هذه المكالمة Gemini.')
      : keyRefused
        ? t('The realtime voice key was refused, so this call uses the voice on this computer.', 'رُفض مفتاح الصوت الفوري، لذا تستخدم هذه المكالمة صوت هذا الحاسوب.')
        : t('Realtime voice is not available right now, so this call uses the voice on this computer.', 'الصوت الفوري غير متاح الآن، لذا تستخدم هذه المكالمة صوت هذا الحاسوب.');
  return (
    <div className={cx('call-bar', s.status, s.waiting && 'waiting', floating && 'floating')} role="group" aria-label={t(`Call with ${s.name}`, `مكالمة مع ${s.name}`)}>
      {s.status === 'connecting' ? (
        <Spinner className="call-spin" />
      ) : (
        // The presence at its smallest; a tap shows the call bigger.
        <Presence look="ladder" size={34} source="call" onTap={bringCallForward} label={t('Show the call bigger', 'عرض المكالمة أكبر')} />
      )}
      <div className="call-text">
        <span className="sr-only" role="status">
          {callMoment(s, t)}
        </span>
        <span className="call-who">
          {who}
          {engine && <span className="call-engine"> · {engine}</span>}
        </span>
        {line && (
          <span className="call-line" dir="auto">
            {line}
          </span>
        )}
        {(s.fellBack || s.note) && (
          <span className="call-note" dir="auto" title={s.fellBack || s.note}>
            {s.note || passedOver}
          </span>
        )}
      </div>
      <Clock from={s.startedAt} />
      {keyRefused && (
        <button type="button" className="btn sm ghost" onClick={() => go('/settings/models')} title={t('Check the realtime voice key', 'تحقّق من مفتاح الصوت الفوري')}>
          {t('Check key', 'تحقّق من المفتاح')}
        </button>
      )}
      {floating && s.threadId && (
        <button type="button" className="btn sm ghost call-open" onClick={() => go(`/chat/${s.threadId}`)}>
          {t('Open chat', 'فتح المحادثة')}
        </button>
      )}
      {s.status === 'speaking' && (
        <button type="button" className="btn sm ghost" onClick={call.interrupt} title={t('Stop speaking and listen to me', 'توقّف عن الكلام واستمع إليّ')}>
          <Icon name="hand" />
          <span className="call-wide">{t('Interrupt', 'مقاطعة')}</span>
        </button>
      )}
      <button
        type="button"
        className={cx('btn sm icon', s.muted ? 'call-muted' : 'ghost')}
        onClick={call.toggleMute}
        aria-pressed={s.muted}
        aria-label={s.muted ? t('Unmute the microphone', 'إلغاء كتم الميكروفون') : t('Mute the microphone', 'كتم الميكروفون')}
        title={s.muted ? t('Unmute', 'إلغاء الكتم') : t('Mute', 'كتم')}
      >
        <Icon name={s.muted ? 'mic-off' : 'mic'} />
      </button>
      <button type="button" className="btn sm danger solid call-end" onClick={call.end} title={t('End the call', 'إنهاء المكالمة')}>
        <Icon name="phone-off" />
        <span className="call-wide">{t('End', 'إنهاء')}</span>
      </button>
    </div>
  );
}

/** For the app shell: the call follows the person to pages that have no message box of their own. */
export function FloatingCall() {
  const s = useCall();
  const docked = useCallDocked();
  if (docked || (s.status === 'idle' && !s.problem)) return null;
  return <CallBar floating />;
}
