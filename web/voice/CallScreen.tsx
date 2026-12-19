// The call, bigger than a bar. Full screen: who you are talking to, the presence, what is being said
// (two lines) under one line of what the other side said last, the work going on behind the call, and
// four controls. Beside: the presence and the words
// in a strip, with the conversation still in view. Both step down a size with the chevron, Esc, or a
// swipe (down from the top of the full screen; up on the phone's strip); the presence itself
// interrupts Sullam when tapped while it speaks.
import { useEffect, useRef, useState, type FormEvent, type PointerEvent } from 'react';
import { onPhone, useApi } from '../lib/api.ts';
import { openPage } from '../lib/desktop.ts';
import { useI18n } from '../lib/i18n.tsx';
import { useNarrow } from '../lib/viewport.ts';
import { cx, Icon, Modal, Switch } from '../ui/index.tsx';
import { call, useCall, type CallState } from './call.ts';
import { CallAsk } from './CallAsk.tsx';
import { callMoment, Clock, tail } from './CallBar.tsx';
import { captionSource, earlierLine, type CaptionSource, type LastWords } from './captions.ts';
import { setCuesOn, useCuesOn } from './cues.ts';
import { useLook } from './look.ts';
import { askingText } from './mic-help.ts';
import { LookPicker } from './LookPicker.tsx';
import { Presence } from './presence/Presence.tsx';
import { setCallView, stepCallDown, type CallView } from './view.ts';
import './callscreen.css';

const engineName = (s: CallState, t: (en: string, ar: string) => string) =>
  s.engine === 'xai' ? 'Grok' : s.engine === 'gemini' ? 'Gemini' : s.engine === 'local' ? (onPhone() ? t('On your Mac', 'على الماك') : t('On this computer', 'على هذا الحاسوب')) : '';

/** The two caption lines: what Sullam is saying, else what was heard, else the moment in words (captionSource picks). */
function caption(s: CallState, t: (en: string, ar: string) => string, last: LastWords, source: CaptionSource): { text: string; who: 'sullam' | 'you' | 'state' } {
  if (s.status === 'connecting') return { text: s.asking ? askingText(t) : t('Connecting…', 'جارٍ الاتصال…'), who: 'state' };
  if (s.paused) return { text: t('Paused while Sullam is in the background', 'متوقّف مؤقتًا بينما سُلّم في الخلفية'), who: 'state' };
  if (source === 'said') return { text: tail(s.said || last.sullam, 120), who: 'sullam' };
  if (source === 'heard') return { text: tail(s.heard, 120), who: 'you' };
  if (s.muted) return { text: t('Muted. Sullam cannot hear you.', 'مكتوم. لا يسمعك سُلّم.'), who: 'state' };
  if (s.status === 'thinking') return { text: t('Thinking…', 'يفكّر…'), who: 'state' };
  return { text: t('Listening', 'يستمع'), who: 'state' };
}

/** What each side said last, and which came later. The voices clear their words between turns, so they are kept
 *  here for the call. */
function useLastWords(s: CallState): LastWords {
  const last = useRef({ you: '', sullam: '', youN: 0, sullamN: 0, n: 0, since: 0, heard: '', said: '' });
  const l = last.current;
  if (l.since !== s.startedAt) Object.assign(l, { you: '', sullam: '', youN: 0, sullamN: 0, n: 0, since: s.startedAt, heard: '', said: '' });
  // Counted on each change, so the same words said again in a later turn still count as newer.
  if (s.heard.trim() && s.heard !== l.heard) Object.assign(l, { you: s.heard, youN: ++l.n });
  if (s.said.trim() && s.said !== l.said) Object.assign(l, { sullam: s.said, sullamN: ++l.n });
  l.heard = s.heard;
  l.said = s.said;
  return l;
}

/** Whether `on` has held for `ms`. */
function useSettled(on: boolean, ms: number) {
  const [settled, setSettled] = useState(false);
  useEffect(() => {
    setSettled(false);
    if (!on) return;
    const id = window.setTimeout(() => setSettled(true), ms);
    return () => window.clearTimeout(id);
  }, [on, ms]);
  return on && settled;
}

/** A vertical swipe on the call: down from the top of the full screen makes it smaller; on the phone's
 *  strip under the top bar, up tucks it into the bar and down opens it full screen. */
function useSwipe(onDown: () => void, onUp?: () => void) {
  const start = useRef<{ y: number; at: number } | null>(null);
  return {
    onPointerDown: (e: PointerEvent) => {
      if ((e.target as HTMLElement).closest('button, input')) return;
      // Held, so the release is seen even when the finger (or mouse) ends up outside the call.
      (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
      start.current = { y: e.clientY, at: performance.now() };
    },
    onPointerUp: (e: PointerEvent) => {
      const s = start.current;
      start.current = null;
      if (!s) return;
      const dy = e.clientY - s.y;
      const v = Math.abs(dy) / Math.max(1, performance.now() - s.at);
      const far = Math.abs(dy) > 90 || (Math.abs(dy) > 30 && v > 0.6);
      if (far && dy > 0) onDown();
      else if (far && onUp) onUp();
    },
    onPointerCancel: () => {
      start.current = null;
    },
  };
}

function WorkChip({ s, onAsk }: { s: CallState; onAsk: () => void }) {
  const { t, lang } = useI18n();
  if (s.waiting && s.jobId)
    return (
      <button type="button" className="call-chip needs" onClick={onAsk}>
        <Icon name="hand" size={15} />
        <span>{s.waiting === 'question' ? t('Needs you · Answer', 'بانتظارك · أجب') : t('Needs you · Review', 'بانتظارك · راجِع')}</span>
        <Icon name="chevron-right" size={15} />
      </button>
    );
  if (!s.jobId) return <span className="call-chip-space" />;
  const step = (lang === 'ar' ? s.workAr || s.work : s.work) || t('Working on it', 'يعمل على ذلك');
  return (
    <button type="button" className="call-chip" onClick={() => s.threadId && openPage(`/chat/${s.threadId}`)}>
      <span className="dot live" aria-hidden />
      <span className="ellipsis">{step}</span>
    </button>
  );
}

export function CallScreen({ view }: { view: Exclude<CallView, 'bar'> }) {
  const s = useCall();
  const { t } = useI18n();
  const look = useLook();
  const [typing, setTyping] = useState(false);
  const [text, setText] = useState('');
  const [asking, setAsking] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const drag = useSwipe(stepCallDown);
  const narrow = useNarrow();
  // The phone's strip sits under the top bar: up tucks it away, down brings the call forward.
  const stripDrag = useSwipe(() => setCallView('full'), () => setCallView('bar'));
  const full = view === 'full';
  const [stage, setStage] = useState(240);

  // The presence's size: as big as fits, smaller while typing (the keyboard takes the bottom half).
  useEffect(() => {
    const fit = () => {
      const w = window.innerWidth;
      const h = window.visualViewport?.height || window.innerHeight;
      if (!full) return setStage(w <= 720 ? 72 : 184);
      setStage(Math.round(typing ? Math.min(120, h * 0.18) : Math.min(w * 0.64, h * 0.34, 280)));
    };
    fit();
    window.addEventListener('resize', fit);
    window.visualViewport?.addEventListener('resize', fit);
    return () => {
      window.removeEventListener('resize', fit);
      window.visualViewport?.removeEventListener('resize', fit);
    };
  }, [full, typing]);

  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !asking && !choosing) stepCallDown();
    };
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  }, [asking, choosing]);
  useEffect(() => {
    if (typing) input.current?.focus();
  }, [typing]);
  // A decision arriving opens the sheet once, with a soft sound (call.ts): the person can still close it.
  const waitingRef = useRef(s.waiting);
  useEffect(() => {
    if (s.waiting && !waitingRef.current && full) setAsking(true);
    waitingRef.current = s.waiting;
  }, [s.waiting, full]);

  const send = (e: FormEvent) => {
    e.preventDefault();
    if (call.say(text)) setText('');
  };
  const last = useLastWords(s);
  const settled = useSettled(s.status === 'listening', 1000);
  const shown = useRef<CaptionSource>('state');
  const source = captionSource(s.status, s, last, settled, shown.current);
  shown.current = source;
  const cap = caption(s, t, last, source);
  const before = s.status === 'connecting' || s.paused ? null : earlierLine(cap.who, last);
  const engine = engineName(s, t);
  const free = s.engine === 'gemini' && /review/i.test(s.note || '');
  const presence = (
    <Presence
      look={look}
      size={stage}
      source="call"
      label={s.status === 'speaking' ? t('Tap to interrupt', 'اضغط للمقاطعة') : t(`${s.name}, in a call`, `${s.name}، في مكالمة`)}
      onTap={s.status === 'speaking' ? call.interrupt : full ? undefined : () => setCallView('full')}
    />
  );

  if (!full)
    return (
      <div className="call-beside" role="group" aria-label={t(`Call with ${s.name}`, `مكالمة مع ${s.name}`)} {...(narrow ? stripDrag : drag)}>
        {presence}
        <div className="call-beside-text">
          <span className="sr-only" role="status">
            {callMoment(s, t)}
          </span>
          <span className="call-who">
            {s.name}
            <span className="call-engine">
              {' · '}
              <Clock from={s.startedAt} />
            </span>
          </span>
          <span className={cx('call-beside-line', cap.who)} role="region" aria-label={t('Captions', 'الترجمة النصية')} dir="auto">
            {cap.text}
          </span>
          {(s.waiting || s.jobId) && <WorkChip s={s} onAsk={() => setAsking(true)} />}
        </div>
        <div className="call-beside-actions">
          <button type="button" className={cx('btn icon', s.muted ? 'call-muted' : 'ghost')} onClick={call.toggleMute} aria-pressed={s.muted} aria-label={s.muted ? t('Unmute', 'إلغاء الكتم') : t('Mute', 'كتم')}>
            <Icon name={s.muted ? 'mic-off' : 'mic'} />
          </button>
          <button type="button" className="btn icon ghost" onClick={() => setCallView('full')} aria-label={t('Full screen', 'ملء الشاشة')} title={t('Full screen', 'ملء الشاشة')}>
            <Icon name="maximize-2" />
          </button>
          <button type="button" className="btn icon danger solid" onClick={call.end} aria-label={t('End the call', 'إنهاء المكالمة')} title={t('End the call', 'إنهاء المكالمة')}>
            <Icon name="phone-off" />
          </button>
        </div>
        {asking && s.jobId && <CallAsk jobId={s.jobId} onClose={() => setAsking(false)} />}
      </div>
    );

  return (
    <div className={cx('call-screen', typing && 'typing')} role="dialog" aria-modal="true" aria-label={t(`Call with ${s.name}`, `مكالمة مع ${s.name}`)}>
      <div className="call-top" {...drag}>
        <button type="button" className="btn icon ghost" onClick={stepCallDown} aria-label={t('Make the call smaller', 'تصغير المكالمة')} title={t('Smaller', 'أصغر')}>
          <Icon name="chevron-down" />
        </button>
        <div className="call-title">
          <b>{s.name}</b>
          <span>
            <Clock from={s.startedAt} />
            {engine && <> · {engine}</>}
          </span>
        </div>
        {s.threadId ? (
          <button
            type="button"
            className="btn icon ghost"
            onClick={() => {
              setCallView('beside');
              openPage(`/chat/${s.threadId}`);
            }}
            aria-label={t('Open the conversation', 'فتح المحادثة')}
            title={t('Open the conversation', 'فتح المحادثة')}
          >
            <Icon name="message-square" />
          </button>
        ) : (
          <span className="call-top-space" />
        )}
      </div>

      <div className="call-stage">{presence}</div>

      <span className="sr-only" role="status">
        {callMoment(s, t)}
      </span>
      <div className="call-captions" role="region" aria-label={t('Captions', 'الترجمة النصية')}>
        {/* The label in the page's direction, the words in their own: an English line on an Arabic screen keeps its "?" at the end. */}
        <div className={cx('call-caption-before', !before && 'empty')}>
          {before && (
            <>
              <b>{before.who === 'you' ? t('You', 'أنت') : <bdi>{s.name}</bdi>}</b> <bdi>{tail(before.text, 90)}</bdi>
            </>
          )}
        </div>
        <div className={cx('call-caption', cap.who)} dir="auto">
          {cap.text}
        </div>
      </div>
      {free && <div className="call-note">{t('Google may review this call (free Gemini key).', 'قد تراجع Google هذه المكالمة (مفتاح Gemini مجاني).')}</div>}
      {s.fellBack && !free && (
        <div className="call-note">
          {s.engine === 'gemini'
            ? t('Grok Voice did not connect, so this call uses Gemini.', 'لم يتصل صوت Grok، لذا تستخدم هذه المكالمة Gemini.')
            : t('Realtime voice is not available right now, so this call uses the voice on your Mac.', 'الصوت الفوري غير متاح الآن، لذا تستخدم هذه المكالمة صوت الماك.')}
        </div>
      )}
      {s.basic && !s.fellBack && (
        <div className="call-note">
          {s.basic === 'coming'
            ? t('Basic voice for now. Sullam’s natural voice is on its way and takes over from your next call.', 'صوت أساسي الآن. صوت سُلّم الطبيعي في الطريق، ويُستخدم من مكالمتك التالية.')
            : t('Basic voice. Sullam’s natural voice, free and on your Mac, is in Settings → Voice.', 'صوت أساسي. صوت سُلّم الطبيعي، مجاني وعلى الماك، في الإعدادات ← الصوت.')}
        </div>
      )}

      <div className="call-interrupt">
        {s.status === 'speaking' && (
          <button type="button" className="btn ghost" onClick={call.interrupt}>
            <Icon name="hand" />
            {t('Interrupt', 'مقاطعة')}
          </button>
        )}
      </div>
      <div className="call-work">
        <WorkChip s={s} onAsk={() => setAsking(true)} />
      </div>
      <div className="grow" />

      {typing && (
        <form className="call-type" onSubmit={send}>
          <input ref={input} className="input" value={text} onChange={(e) => setText(e.target.value)} placeholder={t(`Type to ${s.name}…`, `اكتب إلى ${s.name}…`)} dir="auto" enterKeyHint="send" aria-label={t('Type instead of talking', 'اكتب بدل الكلام')} />
          <button type="submit" className="btn primary icon" disabled={!text.trim()} aria-label={t('Send', 'إرسال')}>
            <Icon name="arrow-up" />
          </button>
        </form>
      )}

      <div className="call-controls">
        <button type="button" className={cx('call-round', s.muted && 'on')} onClick={call.toggleMute} aria-pressed={s.muted}>
          <Icon name={s.muted ? 'mic-off' : 'mic'} size={22} />
          <span>{s.muted ? t('Unmute', 'إلغاء الكتم') : t('Mute', 'كتم')}</span>
        </button>
        <button type="button" className={cx('call-round', typing && 'on')} onClick={() => setTyping((v) => !v)} aria-pressed={typing}>
          <Icon name="keyboard" size={22} />
          <span>{t('Type', 'اكتب')}</span>
        </button>
        <button type="button" className="call-round" onClick={() => setChoosing(true)}>
          <Icon name="sparkles" size={22} />
          <span>{t('Look', 'المظهر')}</span>
        </button>
        <button type="button" className="call-round end" onClick={call.end}>
          <Icon name="phone-off" size={22} />
          <span>{t('End', 'إنهاء')}</span>
        </button>
      </div>

      {s.needsTap && (
        <button type="button" className="call-resume" onClick={call.resume}>
          <Icon name="play" />
          {t('Tap to continue the call', 'اضغط لمتابعة المكالمة')}
        </button>
      )}
      {asking && s.jobId && <CallAsk jobId={s.jobId} onClose={() => setAsking(false)} />}
      {choosing && (
        <Modal open onClose={() => setChoosing(false)} title={t('How Sullam looks in a call', 'مظهر سُلّم في المكالمة')}>
          <LookPicker />
        </Modal>
      )}
    </div>
  );
}

/** Settings: the same picker, previewed from a recorded exchange. */
export function LookCard() {
  const { t } = useI18n();
  const cfg = useApi<{ enabled: boolean }>('voice');
  if (cfg.data?.enabled === false) return null;
  return (
    <section className="card set-card">
      <div className="set-row">
        <div className="set-txt">
          <b>{t('How Sullam looks in a call', 'مظهر سُلّم في المكالمة')}</b>
          <span>{t('Each moves with a recorded conversation. Your choice is kept on this device.', 'كلٌّ يتحرّك مع محادثة مسجّلة. يُحفظ اختيارك على هذا الجهاز.')}</span>
        </div>
      </div>
      <LookPicker size={88} />
    </section>
  );
}

/** Settings: the call's sounds, and its taps in the iPhone app (cues.ts), on or off for this device. */
export function CuesCard() {
  const { t } = useI18n();
  const on = useCuesOn();
  const cfg = useApi<{ enabled: boolean }>('voice');
  if (cfg.data?.enabled === false) return null;
  return (
    <section className="card set-card">
      <div className="set-row">
        <div className="set-txt">
          <b>{t('Sounds and vibration during a call', 'الأصوات والاهتزاز أثناء المكالمة')}</b>
          <span>
            {t(
              'A short, quiet sound, and a tap in the iPhone app, when the call connects, when Sullam starts hearing you, when something needs you, when you mute and when the call ends. Kept on this device.',
              'صوت قصير هادئ، واهتزاز في تطبيق iPhone، عند اتصال المكالمة، وحين يبدأ سُلّم بسماعك، وحين يحتاجك أمر، وعند كتم الصوت، وعند انتهاء المكالمة. يُحفظ على هذا الجهاز.',
            )}
          </span>
        </div>
        <Switch on={on} onChange={setCuesOn} label={t('Sounds and vibration during a call', 'الأصوات والاهتزاز أثناء المكالمة')} />
      </div>
    </section>
  );
}
