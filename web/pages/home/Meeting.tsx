// A meeting: Sullam listens in the room (and to this computer's sound when the person shares it),
// keeps the transcript, answers questions about it while the meeting runs, and writes the notes when
// it ends. The meeting is a conversation: everything asked about it sits beside the transcript.
import { errorText } from '../../lib/errors.ts';
import './meeting.css';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { api, useApi, useEvents } from '../../lib/api.ts';
import { useI18n } from '../../lib/i18n.tsx';
import { Link, navigate, setPageName } from '../../lib/router.tsx';
import { useSession } from '../../lib/session.tsx';
import { cx, Icon, Loading, Spinner, Badge, Seg, Empty, Elapsed, Dropdown, Cls, toast, confirmDialog, toastError } from '../../ui/index.tsx';
import type { DataClass } from '../../lib/types.ts';
import { ChatPage } from './Chat.tsx';
import { Listener } from '../../voice/listen.ts';
import { MicError, openMic, shareComputerSound, canShareComputerSound, type Mic } from '../../voice/capture.ts';
import { micHelp } from '../../voice/mic-help.ts';
import { openReadingSettings, unavailable } from '../../agent/dictation.tsx';
import { askFromLine, clock, type Heard } from './meeting-words.ts';
import { chatOnlyBody } from '../../shell/workMode.ts';
import { setSideOpen } from '../../shell/panel.ts';

interface Line {
  id: string;
  at: number;
  text: string;
  lang: string | null;
  asked: boolean;
  edited: boolean;
  heard?: Heard | null;
}
interface ActionItem {
  id: string;
  text: string;
  owner: string;
  due: string;
  done: boolean;
}
interface Meeting {
  id: string;
  title: string;
  status: 'live' | 'ended';
  startedAt: string;
  endedAt: string | null;
  computerSound: boolean;
  dataClass: DataClass;
  summary: string;
  decisions: string[];
  actions: ActionItem[];
  wrap: null | 'writing';
  wrapError: string | null;
  notesLines: number;
  notesEdited: boolean;
  lines?: Line[];
  lineCount?: number;
}

// A meeting is at least Internal, and never above the person's own clearance.
const MEETING_CLASSES: DataClass[] = ['internal', 'confidential', 'secret'];
const CLASS_WORD: Record<string, [string, string]> = { internal: ['Internal', 'داخلي'], confidential: ['Confidential', 'سري'], secret: ['Secret', 'سري للغاية'] };
const classWord = (c: string, t: T) => t(...(CLASS_WORD[c] || [c, c]));
const mayChoose = (clearance: string | undefined) => MEETING_CLASSES.filter((c) => MEETING_CLASSES.indexOf(c) <= Math.max(0, MEETING_CLASSES.indexOf((clearance || 'internal') as DataClass)));

// The computer's sound shared on the start screen goes with the person to the meeting page.
let handoff: { id: string; sound: MediaStream | null } | null = null;

export function MeetingPage({ id }: { id: string }) {
  return id === 'new' ? <StartMeeting /> : <MeetingRoom key={id} id={id} />;
}

// ---- start --------------------------------------------------------------------------------------
function StartMeeting() {
  const { t, dateTime } = useI18n();
  const [title, setTitle] = useState('');
  const [told, setTold] = useState(false);
  const [sound, setSound] = useState(false);
  const [cls, setCls] = useState<DataClass>('internal');
  const [busy, setBusy] = useState(false);
  const me = useSession().me;
  // One person's own assistant shows no classification scheme here; the meeting page can still raise it.
  const classes = me?.workspace?.kind === 'personal' ? [] : mayChoose(me?.user?.clearance);
  const speech = useApi<{ ok: boolean; reason?: string }>('dictate');
  const voice = useApi<{ name?: string }>('voice');
  const recent = useApi<{ meetings: Meeting[] }>('meetings');
  const name = voice.data?.name || 'Sullam';
  const noSpeech = speech.data && !speech.data.ok ? unavailable(speech.data.reason, t)[0] : null;
  const heading = t('Start a meeting', 'بدء اجتماع');
  useEffect(() => {
    setPageName(heading);
    return () => setPageName('');
  }, [heading]);

  const start = async () => {
    if (!told || busy) return;
    setBusy(true);
    let shared: MediaStream | null = null;
    // Asked first, while the click still counts: the browser only offers sharing right after one.
    if (sound) {
      try {
        shared = await shareComputerSound();
        if (!shared) toast(t('No sound was shared, so Sullam hears the microphone only.', 'لم يُشارَك أي صوت، لذلك يسمع سُلّم الميكروفون فقط.'));
      } catch (e) {
        toast(e instanceof MicError && e.kind === 'denied' ? t('Sharing was turned down, so Sullam hears the microphone only.', 'رُفضت المشاركة، لذلك يسمع سُلّم الميكروفون فقط.') : t('This computer’s sound could not be shared. Sullam hears the microphone only.', 'تعذّرت مشاركة صوت هذا الجهاز. يسمع سُلّم الميكروفون فقط.'));
      }
    }
    try {
      const r = await api<{ meeting: Meeting }>('meetings', { body: { title: title.trim(), consent: true, computerSound: !!shared, dataClass: cls } });
      handoff = { id: r.meeting.id, sound: shared };
      navigate(`/meeting/${r.meeting.id}`);
    } catch (e) {
      shared?.getTracks().forEach((tr) => tr.stop());
      toastError(e);
      setBusy(false);
    }
  };

  return (
    <div className="mt-start">
      <form
        className="mt-start-card"
        onSubmit={(e) => {
          e.preventDefault();
          void start();
        }}
      >
        <span className="mt-start-icon" aria-hidden>
          <Icon name="users" size={20} />
        </span>
        <h1>{t('Start a meeting', 'بدء اجتماع')}</h1>
        <p className="muted">
          {t(
            `Sullam listens and keeps the transcript. Ask it anything while the meeting runs, by typing or by saying “${name}, …”. When it ends you get a summary, decisions and action items, all editable.`,
            `يستمع سُلّم ويحتفظ بالنص. اسأله ما شئت أثناء الاجتماع كتابةً أو بقول «يا ${name}، …». وعند انتهائه تحصل على ملخص وقرارات ومهام، وكلها قابلة للتعديل.`,
          )}
        </p>
        <label className="mt-field">
          <span>{t('Name', 'الاسم')}</span>
          <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} placeholder={t('Weekly planning (optional)', 'تخطيط الأسبوع (اختياري)')} maxLength={120} autoFocus />
        </label>
        {classes.length > 1 && (
          <div className="mt-field">
            <span id="mt-class-label">{t('Class', 'التصنيف')}</span>
            <div role="group" aria-labelledby="mt-class-label">
              <Seg value={cls} onChange={setCls} options={classes.map((c) => ({ id: c, label: classWord(c, t) }))} />
            </div>
            <span className="muted small">
              {t('Only models allowed to see this class hear it, write its notes and answer in it. It can be raised later, not lowered.', 'لا يسمعه ولا يكتب ملاحظاته ولا يجيب فيه إلا نموذج مسموح له بهذا التصنيف. يمكن رفعه لاحقًا لا خفضه.')}
            </span>
          </div>
        )}
        {noSpeech && (
          <div className="mt-note" role="status">
            <Icon name="info" size={16} />
            <span className="grow">{t('Words can be typed into the transcript, but Sullam cannot hear yet.', 'يمكن كتابة النص يدويًا، لكن سُلّم لا يسمع بعد.')} {noSpeech}</span>
            <button type="button" className="btn sm" onClick={openReadingSettings}>
              {t('Open settings', 'فتح الإعدادات')}
            </button>
          </div>
        )}
        <label className="mt-check">
          <input type="checkbox" checked={told} onChange={(e) => setTold(e.target.checked)} />
          <span>
            <b>{t('I have told everyone here they are being transcribed.', 'أبلغت جميع الحاضرين بأن الاجتماع يُفرَّغ نصيًا.')}</b>
            <small>{t('Sullam keeps the words, never the sound.', 'يحتفظ سُلّم بالكلمات، لا بالصوت.')}</small>
          </span>
        </label>
        {canShareComputerSound() && (
          <label className="mt-check">
            <input type="checkbox" checked={sound} onChange={(e) => setSound(e.target.checked)} />
            <span>
              <b>{t('Also hear this computer’s sound', 'الاستماع أيضًا إلى صوت هذا الجهاز')}</b>
              <small>{t('For an online call. You choose what to share; only its sound is used.', 'لمكالمة عبر الإنترنت. أنت تختار ما تشاركه، ويُستخدم صوته فقط.')}</small>
            </span>
          </label>
        )}
        <div className="mt-start-go">
          <button type="submit" className="btn primary" disabled={!told || busy} title={told ? undefined : t('Confirm that everyone was told first.', 'أكّد أولًا أن الجميع أُبلغوا.')}>
            {busy ? <Spinner /> : <Icon name="mic" />}
            {t('Start', 'ابدأ')}
          </button>
        </div>
      </form>
      {!!recent.data?.meetings.length && (
        <section className="mt-recent" aria-label={t('Earlier meetings', 'اجتماعات سابقة')}>
          <div className="caps">{t('Earlier meetings', 'اجتماعات سابقة')}</div>
          {recent.data.meetings.slice(0, 6).map((m) => (
            <Link key={m.id} to={`/meeting/${m.id}`} className="mt-recent-row">
              <Icon name="users" size={16} />
              <span className="grow ellipsis" dir="auto">
                {m.title}
              </span>
              <Cls c={m.dataClass} />
              {m.status === 'live' && <Badge tone="ok">{t('Open', 'جارٍ')}</Badge>}
              <span className="muted small">{dateTime(m.startedAt)}</span>
            </Link>
          ))}
        </section>
      )}
    </div>
  );
}

// ---- the meeting --------------------------------------------------------------------------------
type Hearing = 'off' | 'starting' | 'on';

function MeetingRoom({ id }: { id: string }) {
  const { t, duration } = useI18n();
  const me = useSession().me;
  const personal = me?.workspace?.kind === 'personal';
  const { data, error, status, loading, reload, setData } = useApi<{ meeting: Meeting }>(`meetings/${id}`);
  const voice = useApi<{ name?: string }>('voice');
  const m = data?.meeting;
  const lines = m?.lines || [];
  const live = m?.status === 'live';
  const [hear, setHear] = useState<Hearing>('off');
  const [interim, setInterim] = useState('');
  const [level, setLevel] = useState(0);
  const [tab, setTab] = useState<'meeting' | 'ask'>('meeting');
  const [title, setTitle] = useState<string | null>(null);
  const keepTitle = useRef(false);
  const run = useRef<{ mic: Mic | null; listener: Listener; stopped: boolean; failedAt: number; sound: boolean } | null>(null);
  // Requests heard through this computer's sound: anyone on the call may have said them, so each waits for a tap.
  const [waiting, setWaiting] = useState<{ id: string; request: string }[]>([]);
  const drop = (lineId: string) => setWaiting((w) => w.filter((x) => x.id !== lineId));
  const startedAt = useRef(0);
  startedAt.current = m ? Date.parse(m.startedAt) : 0;
  const name = useRef('Sullam');
  name.current = voice.data?.name || 'Sullam';
  const scroller = useRef<HTMLDivElement>(null);
  // The window's title names the meeting.
  useEffect(() => {
    if (m?.title) setPageName(m.title);
    return () => setPageName('');
  }, [m?.title]);
  const atBottom = useRef(true);

  const patch = (p: Partial<Meeting>) => setData((d) => (d ? { meeting: { ...d.meeting, ...p, lines: p.lines ?? d.meeting.lines } } : (d as any)));
  const upsert = (l: Line | { id: string; removed: true }) =>
    setData((d) => {
      if (!d) return d as any;
      const cur = d.meeting.lines || [];
      if ('removed' in l) return { meeting: { ...d.meeting, lines: cur.filter((x) => x.id !== l.id) } };
      const at = cur.findIndex((x) => x.id === l.id);
      return { meeting: { ...d.meeting, lines: at >= 0 ? cur.map((x) => (x.id === l.id ? l : x)) : [...cur, l] } };
    });

  useEvents([`thread:${id}`], (ev) => {
    if (ev.type === 'meeting.updated') patch(ev.data);
    else if (ev.type === 'meeting.line') upsert(ev.data);
  });

  /** Asks in the meeting's conversation; `heard` when the request was spoken there rather than tapped or typed. */
  const ask = async (prompt: string, heard?: 'mic' | 'call') => {
    try {
      await api('chat', { body: { threadId: id, prompt, heard, ...chatOnlyBody() } });
      setTab('ask');
    } catch (e) {
      toastError(e);
    }
  };

  const addLine = async (text: string, lang: string | null, spoken: boolean) => {
    // The microphone hears the room; with this computer's sound shared it hears the call too, mixed in.
    const heard: Heard = !spoken ? 'typed' : run.current?.sound ? 'call' : 'mic';
    const asked = askFromLine(text, name.current, heard);
    try {
      const r = await api<{ line: Line }>(`meetings/${id}/lines`, { body: { text, lang, at: startedAt.current ? Date.now() - startedAt.current : undefined, asked: !!asked, heard } });
      upsert(r.line);
      if (asked?.tap) setWaiting((w) => [...w, { id: r.line.id, request: asked.request }]);
      else if (asked) void ask(asked.request, 'mic');
    } catch (e) {
      toastError(e);
    }
  };

  const stopHearing = () => {
    const r = run.current;
    run.current = null;
    if (r) {
      r.stopped = true;
      r.listener.stop();
      r.mic?.stop();
    }
    setHear('off');
    setInterim('');
    setLevel(0);
  };

  const startHearing = async (sound: MediaStream | null) => {
    if (run.current) return;
    setHear('starting');
    const r = { mic: null as Mic | null, stopped: false, failedAt: 0, listener: null as unknown as Listener, sound: !!sound };
    run.current = r;
    const quit = (message: string, settings: boolean | { label: string; onClick: () => void } | null = false) => {
      sound?.getTracks().forEach((tr) => tr.stop());
      if (run.current === r) stopHearing();
      toast(message, { tone: 'danger', action: settings === true ? { label: t('Open settings', 'فتح الإعدادات'), onClick: openReadingSettings } : settings || undefined });
    };
    // The speech model loads before the first words, so nothing said at the start is lost.
    // The speech is as sensitive as the meeting: only a speech model approved for its class hears it.
    const ready = await api<{ ok: boolean; reason?: string; error?: string }>(`dictate/ready?thread=${encodeURIComponent(id)}`, { method: 'POST' }).catch((e) => ({ ok: false, reason: 'failed', error: errorText(e) }));
    if (r.stopped) return sound?.getTracks().forEach((tr) => tr.stop());
    if (!ready.ok) {
      if (ready.reason === 'none' && m && m.dataClass !== 'internal')
        return quit(
          t(
            `No speech model allowed to hear ${classWord(m.dataClass, t)} meetings is set up. Type lines into the transcript, or ask an administrator to add one that runs on this computer.`,
            `لا يوجد نموذج كلام مسموح له بسماع اجتماعات «${classWord(m.dataClass, t)}». اكتب الأسطر في النص، أو اطلب من المسؤول إضافة نموذج يعمل على هذا الجهاز.`,
          ),
          true,
        );
      const [msg, settings] = unavailable(ready.reason, t);
      return quit(ready.reason === 'failed' && ready.error ? ready.error : msg, settings);
    }
    r.listener = new Listener({
      interim: (text) => !r.stopped && setInterim(text),
      utterance: (text, lang) => {
        if (r.stopped) return;
        setInterim('');
        if (text) void addLine(text, lang, true);
      },
      level: (v) => !r.stopped && setLevel(v),
      speaking: () => {},
      failed: (message) => {
        // Listening goes on; a failing speech model is said once every half minute, not on every line.
        if (Date.now() - r.failedAt < 30_000) return;
        r.failedAt = Date.now();
        toast(message, { tone: 'danger' });
      },
    }, () => id);
    try {
      r.mic = await openMic((s) => r.listener.feed(s), { extra: sound });
      if (r.stopped) return r.mic.stop();
      setHear('on');
    } catch (e) {
      const h = micHelp(e instanceof MicError ? e.kind : 'failed', t);
      quit(h.text, h.action);
    }
  };

  // Sound shared on the start screen is used at once; otherwise listening starts when the person asks.
  useEffect(() => {
    if (handoff?.id === id) {
      const h = handoff;
      handoff = null;
      void startHearing(h.sound);
    }
    return () => stopHearing();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  // A meeting ended elsewhere (another window) stops listening here too.
  useEffect(() => {
    if (m && !live && run.current) stopHearing();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [live]);

  // The newest words stay in view while the person is at the bottom of the transcript.
  useEffect(() => {
    const el = scroller.current;
    if (el && atBottom.current) el.scrollTop = el.scrollHeight;
  }, [lines.length, interim]);

  /** Opens listening from a click, asking for the computer's sound first while the click still counts. */
  const listen = async () => {
    let sound: MediaStream | null = null;
    if (m?.computerSound && canShareComputerSound()) sound = await shareComputerSound().catch(() => null);
    await startHearing(sound);
  };

  const end = async () => {
    stopHearing();
    try {
      const r = await api<{ meeting: Meeting }>(`meetings/${id}/end`, { method: 'POST' });
      patch(r.meeting);
      setTab('meeting');
    } catch (e) {
      toastError(e);
    }
  };

  const resume = async () => {
    let sound: MediaStream | null = null;
    if (m?.computerSound && canShareComputerSound()) sound = await shareComputerSound().catch(() => null);
    try {
      const r = await api<{ meeting: Meeting }>(`meetings/${id}/resume`, { method: 'POST' });
      patch(r.meeting);
      await startHearing(sound);
    } catch (e) {
      sound?.getTracks().forEach((tr) => tr.stop());
      toastError(e);
    }
  };

  const save = async (p: Partial<Pick<Meeting, 'title' | 'summary' | 'decisions' | 'actions'>>) => {
    patch(p);
    try {
      const r = await api<{ meeting: Meeting }>(`meetings/${id}`, { method: 'PATCH', body: p });
      patch(r.meeting);
      if (p.title) window.dispatchEvent(new Event('sullam:threads'));
    } catch (e) {
      toastError(e);
      void reload(true);
    }
  };

  // The class goes up only: every later question, what is heard and the notes follow it.
  const raise = async (c: DataClass) => {
    const ok = await confirmDialog({
      title: t(`Make this meeting ${classWord(c, t)}?`, `جعل هذا الاجتماع «${classWord(c, t)}»؟`),
      body: t(
        'From now on only models allowed to see it hear the meeting, write its notes and answer in it. It cannot be lowered again.',
        'من الآن لا يسمع الاجتماع ولا يكتب ملاحظاته ولا يجيب فيه إلا نموذج مسموح له بهذا التصنيف، ولا يمكن خفضه بعد ذلك.',
      ),
      confirm: t('Raise it', 'ارفعه'),
    });
    if (!ok) return;
    try {
      const r = await api<{ meeting: Meeting }>(`meetings/${id}`, { method: 'PATCH', body: { dataClass: c } });
      patch(r.meeting);
    } catch (e) {
      toastError(e);
    }
  };

  const writeNotes = async () => {
    if (m?.notesEdited && (m.summary || m.decisions.length || m.actions.length)) {
      const ok = await confirmDialog({
        title: t('Write the notes again?', 'كتابة الملاحظات من جديد؟'),
        body: t('Sullam writes the summary, decisions and action items again from the whole transcript. Your changes to them are replaced.', 'يكتب سُلّم الملخص والقرارات والمهام من جديد من النص كاملًا، وتُستبدل تعديلاتك عليها.'),
        confirm: t('Write again', 'اكتبها من جديد'),
      });
      if (!ok) return;
    }
    try {
      const r = await api<{ meeting: Meeting }>(`meetings/${id}/notes`, { method: 'POST' });
      patch(r.meeting);
    } catch (e) {
      toastError(e);
    }
  };

  const editLine = async (lineId: string, text: string) => {
    try {
      const r = await api<{ line: Line | null }>(`meetings/${id}/lines/${lineId}`, { method: 'PATCH', body: { text } });
      upsert(r.line || { id: lineId, removed: true });
    } catch (e) {
      toastError(e);
    }
  };

  const archive = async () => {
    if (!(await confirmDialog({ title: t('Archive this meeting?', 'أرشفة هذا الاجتماع؟'), body: personal ? t('It leaves your list. Nothing in it is deleted.', 'سيُزال من قائمتك، ولا يُحذف شيء منه.') : t('It leaves your list. Its transcript, notes and ledger entries stay.', 'سيُزال من قائمتك، ويبقى نصه وملاحظاته وقيوده في السجل.'), confirm: t('Archive', 'أرشفة') }))) return;
    stopHearing();
    await api(`threads/${id}`, { method: 'PATCH', body: { archived: true } });
    window.dispatchEvent(new Event('sullam:threads'));
    toast(t('Archived', 'تمت الأرشفة'));
    navigate('/');
  };

  if (loading && !data) {
    return (
      <div className="page narrow">
        <Loading lines={5} />
      </div>
    );
  }
  if (!m) {
    return (
      <div className="page narrow">
        <Empty
          icon={status === 403 ? 'lock' : 'users'}
          title={status === 403 ? t('This meeting is above your clearance', 'هذا الاجتماع فوق مستوى اطلاعك') : t('Meeting not found', 'الاجتماع غير موجود')}
          action={<Link to="/meeting/new" className="btn">{t('Start a meeting', 'بدء اجتماع')}</Link>}>
          {error}
        </Empty>
      </div>
    );
  }

  const notesText = meetingText(m, t);
  const hasNotes = !!(m.summary || m.decisions.length || m.actions.length);
  const stale = hasNotes && lines.length > m.notesLines && !live && m.wrap !== 'writing';
  const quick: [string, string][] = live
    ? [
        [t('Summary so far', 'ملخص حتى الآن'), t('Summarise the meeting so far in a few short points.', 'لخّص الاجتماع حتى الآن في نقاط قصيرة.')],
        [t('Decisions', 'القرارات'), t('List the decisions made so far.', 'اذكر القرارات المتخذة حتى الآن.')],
        [t('Action items', 'المهام'), t('List the action items so far: who does what, by when.', 'اذكر المهام حتى الآن: من يفعل ماذا ومتى.')],
        [t('Start a document', 'ابدأ مستندًا'), t('Start a document from this meeting: a short write-up of the discussion so far, saved as a file I can edit.', 'ابدأ مستندًا من هذا الاجتماع: عرض موجز للنقاش حتى الآن، محفوظ كملف يمكنني تعديله.')],
      ]
    : [
        [t('Follow-up email', 'رسالة متابعة'), t('Draft a short follow-up email to the people in the meeting with the summary, decisions and action items.', 'اكتب مسودة رسالة متابعة قصيرة للحاضرين فيها الملخص والقرارات والمهام.')],
        [t('Start a document', 'ابدأ مستندًا'), t('Write up this meeting as a document I can edit: the discussion, decisions and action items.', 'اكتب هذا الاجتماع في مستند يمكنني تعديله: النقاش والقرارات والمهام.')],
        [t('Open questions', 'أسئلة مفتوحة'), t('What was left open or unanswered in this meeting?', 'ما الذي بقي مفتوحًا أو دون إجابة في هذا الاجتماع؟')],
      ];

  return (
    <div className="mt">
      <header className="mt-head">
        {/* On a narrow screen this is the only bar at the top, so it opens the menu (styles/phone.css). */}
        <button type="button" className="btn icon ghost topbar-menu" onClick={() => setSideOpen(true)} aria-label={t('Menu', 'القائمة')}>
          <Icon name="panel-left" />
        </button>
        <span className={cx('mt-state', live && hear === 'on' && 'on')} aria-hidden>
          <Icon name={live ? (hear === 'on' ? 'mic' : 'mic-off') : 'users'} size={16} />
          {live && hear === 'on' && <span className="mt-level" style={{ transform: `scale(${1 + Math.min(1, level * 4) * 0.6})` }} />}
        </span>
        <input
          className="mt-title"
          dir="auto"
          value={title ?? m.title}
          aria-label={t('Meeting name', 'اسم الاجتماع')}
          onChange={(e) => setTitle(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
            if (e.key === 'Escape') ((keepTitle.current = true), (e.target as HTMLInputElement).blur());
          }}
          onBlur={() => {
            const next = (title ?? '').trim();
            setTitle(null);
            if (!keepTitle.current && next && next !== m.title) void save({ title: next });
            keepTitle.current = false;
          }}
        />
        <ClassMenu c={m.dataClass} quiet={personal && m.dataClass === 'internal'} up={mayChoose(me?.user?.clearance).filter((x) => MEETING_CLASSES.indexOf(x) > MEETING_CLASSES.indexOf(m.dataClass))} onRaise={(c) => void raise(c)} />
        {/* The live region holds the state word only; the clock beside it would be read out every second. */}
        <span className="mt-when muted small">
          <span role="status">
            {live ? (
              hear === 'on' ? (
                t('Listening', 'يستمع')
              ) : hear === 'starting' ? (
                t('Getting ready…', 'جارٍ التجهيز…')
              ) : (
                t('Not listening', 'لا يستمع')
              )
            ) : (
              <>
                {t('Ended', 'انتهى')} · {duration(Date.parse(m.endedAt || m.startedAt) - Date.parse(m.startedAt))}
              </>
            )}
          </span>
          {live && hear === 'on' && (
            <>
              {' · '}
              <Elapsed from={m.startedAt} />
            </>
          )}
        </span>
        <div className="mt-actions">
          {live && hear === 'on' && (
            <button className="btn sm" onClick={stopHearing} title={t('Stop listening for now; the meeting stays open', 'أوقف الاستماع مؤقتًا، ويبقى الاجتماع مفتوحًا')}>
              <Icon name="pause" />
              <span className="mt-hide-sm">{t('Pause', 'إيقاف مؤقت')}</span>
            </button>
          )}
          {live && hear !== 'on' && (
            <button className="btn sm" disabled={hear === 'starting'} onClick={() => void listen()}>
              {hear === 'starting' ? <Spinner /> : <Icon name="mic" />}
              {t('Listen', 'استمع')}
            </button>
          )}
          {live && (
            <button className="btn sm primary" onClick={() => void end()}>
              <Icon name="square" />
              {t('End meeting', 'إنهاء الاجتماع')}
            </button>
          )}
          {!live && (
            <button className="btn sm" onClick={() => void resume()} title={t('Carry on listening and add to this transcript', 'تابع الاستماع وأضف إلى هذا النص')}>
              <Icon name="mic" />
              <span className="mt-hide-sm">{t('Resume', 'استئناف')}</span>
            </button>
          )}
          <Dropdown
            trigger={(open, toggle) => (
              <button className={cx('btn icon sm ghost', open && 'on')} onClick={toggle} aria-label={t('Meeting options', 'خيارات الاجتماع')} aria-expanded={open} title={t('More', 'المزيد')}>
                <Icon name="ellipsis" />
              </button>
            )}
            items={[
              { icon: <Icon name="copy" />, label: t('Copy notes and transcript', 'نسخ الملاحظات والنص'), onClick: () => void navigator.clipboard?.writeText(notesText).then(() => toast(t('Copied', 'تم النسخ'), { tone: 'ok' })) },
              { icon: <Icon name="download" />, label: t('Download as a file', 'تنزيل كملف'), onClick: () => download(`${m.title}.md`, notesText) },
              ...(hasNotes && !live ? [{ icon: <Icon name="refresh-cw" />, label: t('Write the notes again', 'كتابة الملاحظات من جديد'), onClick: () => void writeNotes() }] : []),
              { divider: true },
              { icon: <Icon name="archive" />, label: t('Archive', 'أرشفة'), onClick: () => void archive(), danger: true },
            ]}
          />
        </div>
      </header>
      {live && (
        <div className="mt-consent">
          <Icon name="info" size={14} />
          {t('Everyone here should know they are being transcribed. Only the words are kept.', 'ينبغي أن يعلم كل الحاضرين أن الاجتماع يُفرَّغ نصيًا. تُحفظ الكلمات فقط.')}
        </div>
      )}
      <Seg
        className="mt-tabs"
        value={tab}
        onChange={setTab}
        options={[
          { id: 'meeting', label: t('Meeting', 'الاجتماع'), icon: 'users' },
          { id: 'ask', label: t('Ask Sullam', 'اسأل سُلّم'), icon: 'message-square' },
        ]}
      />
      <div className="mt-body">
        <div
          className={cx('mt-main', tab === 'meeting' && 'shown')}
          ref={scroller}
          onScroll={(e) => {
            const el = e.currentTarget;
            atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
          }}
        >
          <div className="mt-col">
            {(!live || hasNotes || m.wrap || m.wrapError) && (
              <section className="mt-notes" aria-label={t('Notes', 'الملاحظات')}>
                <h2>{t('Notes', 'الملاحظات')}</h2>
                {m.wrap === 'writing' && (
                  <div className="mt-writing" role="status">
                    <Spinner />
                    {t('Writing the notes from the transcript…', 'تُكتب الملاحظات من النص…')}
                  </div>
                )}
                {m.wrapError && m.wrap !== 'writing' && (
                  <div className="mt-note">
                    <Icon name="info" size={16} />
                    <span className="grow">{wrapErrorText(m.wrapError, t, m.dataClass)}</span>
                    {lines.length > 0 && (
                      <button className="btn sm" onClick={() => void writeNotes()}>
                        {t('Try again', 'حاول مجددًا')}
                      </button>
                    )}
                  </div>
                )}
                {stale && (
                  <div className="mt-note">
                    <Icon name="info" size={16} />
                    <span className="grow">{t('The transcript has grown since these notes were written.', 'زاد النص منذ كتابة هذه الملاحظات.')}</span>
                    <button className="btn sm" onClick={() => void writeNotes()}>
                      {t('Write them again', 'اكتبها من جديد')}
                    </button>
                  </div>
                )}
                <label className="mt-label" htmlFor={`mt-sum-${id}`}>
                  {t('Summary', 'الملخص')}
                </label>
                <AutoText id={`mt-sum-${id}`} value={m.summary} placeholder={t('Write a summary…', 'اكتب ملخصًا…')} onSave={(summary) => void save({ summary })} />
                <div className="mt-label">{t('Decisions', 'القرارات')}</div>
                <EditList items={m.decisions} onSave={(decisions) => void save({ decisions })} add={t('Add a decision', 'إضافة قرار')} />
                <div className="mt-label">{t('Action items', 'المهام')}</div>
                <ActionList items={m.actions} onSave={(actions) => void save({ actions })} />
              </section>
            )}
            <section className="mt-transcript" aria-label={t('Transcript', 'النص')}>
              <h2>
                {t('Transcript', 'النص')}
                {lines.length > 0 && <span className="muted small"> · {lines.length}</span>}
              </h2>
              {!lines.length && !interim && (
                <p className="muted small mt-empty">
                  {live
                    ? hear === 'on'
                      ? t(`Listening. Words appear here as people speak. Say “${name.current}, …” to ask something.`, `يستمع. تظهر الكلمات هنا أثناء الحديث. قل «يا ${name.current}، …» لتسأل.`)
                      : t('Not listening. Press Listen, or type a line below.', 'لا يستمع. اضغط «استمع» أو اكتب سطرًا أدناه.')
                    : t('Nothing was heard in this meeting.', 'لم يُسمع شيء في هذا الاجتماع.')}
                </p>
              )}
              <ol className="mt-lines">
                {lines.map((l) => (
                  <LineItem key={l.id} l={l} onSave={(text) => void editLine(l.id, text)} />
                ))}
                {interim && (
                  <li className="mt-line interim" aria-live="off">
                    <span className="mt-at">{clock(Date.now() - startedAt.current)}</span>
                    <span className="mt-text" dir="auto">
                      {interim}
                    </span>
                  </li>
                )}
              </ol>
              {waiting.map((w) => (
                <div key={w.id} className="mt-wait" role="group" aria-label={t('A request heard from the call', 'طلب سُمع من المكالمة')}>
                  <Icon name="headphones" className="mt-wait-icon" />
                  <div className="mt-wait-text">
                    <b dir="auto">{w.request}</b>
                    <small className="muted">
                      {t('Heard through this computer’s sound, so anyone on the call may have said it. It runs only if you say so.', 'سُمع عبر صوت هذا الجهاز، فقد يكون قائله أي شخص في المكالمة. لا يُنفَّذ إلا إذا وافقت.')}
                    </small>
                  </div>
                  <div className="mt-wait-do">
                    <button className="btn sm primary" onClick={() => (drop(w.id), void ask(w.request, 'call'))}>
                      {t('Run it', 'نفّذه')}
                    </button>
                    <button className="btn sm" onClick={() => drop(w.id)}>
                      {t('Ignore', 'تجاهل')}
                    </button>
                  </div>
                </div>
              ))}
              {live && <AddLine onAdd={(text) => void addLine(text, null, false)} />}
            </section>
          </div>
        </div>
        <aside className={cx('mt-side', tab === 'ask' && 'shown')} aria-label={t('Ask Sullam about this meeting', 'اسأل سُلّم عن هذا الاجتماع')}>
          <div className="mt-quick">
            {quick.map(([label, prompt]) => (
              <button key={label} className="mt-chip" onClick={() => void ask(prompt)}>
                {label}
              </button>
            ))}
          </div>
          <div className="mt-chat">
            <ChatPage id={id} variant="side" />
          </div>
        </aside>
      </div>
    </div>
  );
}

// ---- pieces -------------------------------------------------------------------------------------
type T = (en: string, ar: string) => string;

/** The meeting's class; a menu to raise it when the person may. */
function ClassMenu({ c, up, quiet, onRaise }: { c: DataClass; up: DataClass[]; quiet?: boolean; onRaise: (c: DataClass) => void }) {
  const { t } = useI18n();
  if (!up.length)
    return (
      <span className="mt-class">
        <Cls c={c} />
      </span>
    );
  return (
    <span className="mt-class">
      <Dropdown
      trigger={(open, toggle) =>
        quiet ? (
          <button className={cx('btn icon sm ghost', open && 'on')} onClick={toggle} aria-expanded={open} aria-label={t('Limit which models may hear this meeting', 'حدّد النماذج التي يجوز لها سماع هذا الاجتماع')} title={t('Limit which models may hear this meeting', 'حدّد النماذج التي يجوز لها سماع هذا الاجتماع')}>
            <Icon name="shield" />
          </button>
        ) : (
          <button className={cx('btn sm ghost', open && 'on')} onClick={toggle} aria-expanded={open} aria-label={t(`Class: ${classWord(c, t)}. Raise it`, `التصنيف: ${classWord(c, t)}. ارفعه`)}>
            <Cls c={c} always />
            <Icon name="chevron-down" size={14} />
          </button>
        )
      }
      items={up.map((x) => ({ label: t(`Raise to ${classWord(x, t)}`, `رفع إلى «${classWord(x, t)}»`), icon: <Icon name="lock" />, onClick: () => onRaise(x) }))}
      />
    </span>
  );
}

function wrapErrorText(msg: string, t: T, c: DataClass) {
  if (msg.startsWith('No model is approved for'))
    return t(
      `No model allowed to see ${classWord(c, t)} meetings is set up, so the transcript was not sent. Write the notes yourself, or ask an administrator to connect a model that runs on this computer or in the country.`,
      `لا يوجد نموذج مسموح له باجتماعات «${classWord(c, t)}»، لذلك لم يُرسَل النص. اكتب الملاحظات بنفسك، أو اطلب من المسؤول ربط نموذج يعمل على هذا الجهاز أو داخل الدولة.`,
    );
  if (msg.startsWith('Nothing was heard')) return t('Nothing was heard, so there are no notes to write.', 'لم يُسمع شيء، لذلك لا توجد ملاحظات.');
  if (msg.startsWith('Writing the notes stopped')) return t('Writing the notes stopped when Sullam closed. Try again.', 'توقفت كتابة الملاحظات عند إغلاق سُلّم. حاول مجددًا.');
  if (msg.startsWith('The model did not return notes')) return t('The model did not return notes. Try again, or write them yourself.', 'لم يُرجع النموذج ملاحظات. حاول مجددًا أو اكتبها بنفسك.');
  return msg;
}

/** The meeting as plain text: notes first, then the transcript. Used for copy and download. */
function meetingText(m: Meeting, t: T) {
  const L: string[] = [`# ${m.title}`, ''];
  if (m.summary) L.push(`## ${t('Summary', 'الملخص')}`, '', m.summary, '');
  if (m.decisions.length) L.push(`## ${t('Decisions', 'القرارات')}`, '', ...m.decisions.map((d) => `- ${d}`), '');
  if (m.actions.length) L.push(`## ${t('Action items', 'المهام')}`, '', ...m.actions.map((a) => `- [${a.done ? 'x' : ' '}] ${a.text}${a.owner ? ` (${a.owner})` : ''}${a.due ? `, ${a.due}` : ''}`), '');
  L.push(`## ${t('Transcript', 'النص')}`, '', ...(m.lines || []).map((l) => `[${clock(l.at)}] ${l.text}`));
  return L.join('\n');
}

function download(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/markdown;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name.replace(/[\\/:*?"<>|]+/g, ' ').trim() || 'meeting.md';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** A text area that grows with its text and saves when the person leaves it; Esc puts it back. */
function AutoText({ id, value, placeholder, onSave }: { id?: string; value: string; placeholder: string; onSave: (v: string) => void }) {
  const [v, setV] = useState<string | null>(null);
  const cancel = useRef(false);
  const ref = useGrow(v ?? value);
  return (
    <textarea
      id={id}
      ref={ref}
      className="input mt-area"
      dir="auto"
      rows={2}
      value={v ?? value}
      placeholder={placeholder}
      onChange={(e) => setV(e.target.value)}
      onKeyDown={(e) => e.key === 'Escape' && ((cancel.current = true), e.currentTarget.blur())}
      onBlur={() => {
        if (!cancel.current && v !== null && v !== value) onSave(v);
        cancel.current = false;
        setV(null);
      }}
    />
  );
}

function EditList({ items, onSave, add }: { items: string[]; onSave: (list: string[]) => void; add: string }) {
  const { t } = useI18n();
  const [draft, setDraft] = useState('');
  return (
    <ul className="mt-list">
      {items.map((d, i) => (
        <li key={`${i}:${d}`} className="mt-list-row">
          <span className="mt-bullet" aria-hidden />
          <Cell value={d} label={t('Decision', 'قرار')} onSave={(v) => onSave(v ? items.map((x, j) => (j === i ? v : x)) : items.filter((_, j) => j !== i))} />
          <button className="btn icon sm ghost" onClick={() => onSave(items.filter((_, j) => j !== i))} aria-label={t('Remove', 'إزالة')} title={t('Remove', 'إزالة')}>
            <Icon name="x" />
          </button>
        </li>
      ))}
      <li className="mt-list-row">
        <Icon name="plus" size={14} className="mt-add-icon" />
        <input
          className="mt-cell"
          dir="auto"
          value={draft}
          placeholder={add}
          aria-label={add}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && draft.trim()) {
              onSave([...items, draft.trim()]);
              setDraft('');
            }
          }}
          onBlur={() => {
            if (draft.trim()) {
              onSave([...items, draft.trim()]);
              setDraft('');
            }
          }}
        />
      </li>
    </ul>
  );
}

function ActionList({ items, onSave }: { items: ActionItem[]; onSave: (list: ActionItem[]) => void }) {
  const { t } = useI18n();
  const [draft, setDraft] = useState('');
  const put = (i: number, p: Partial<ActionItem>) => onSave(items.map((x, j) => (j === i ? { ...x, ...p } : x)));
  const addOne = () => {
    if (!draft.trim()) return;
    onSave([...items, { id: '', text: draft.trim(), owner: '', due: '', done: false }]);
    setDraft('');
  };
  return (
    <ul className="mt-list">
      {items.map((a, i) => (
        <li key={a.id || i} className={cx('mt-list-row mt-action', a.done && 'done')}>
          <input type="checkbox" checked={a.done} onChange={(e) => put(i, { done: e.target.checked })} aria-label={t('Done', 'تمت')} />
          <Cell value={a.text} label={t('Action item', 'مهمة')} onSave={(v) => (v ? put(i, { text: v }) : onSave(items.filter((_, j) => j !== i)))} />
          <Cell value={a.owner} small label={t('Who', 'من')} placeholder={t('Who', 'من')} onSave={(v) => put(i, { owner: v })} />
          <Cell value={a.due} small label={t('When', 'متى')} placeholder={t('When', 'متى')} onSave={(v) => put(i, { due: v })} />
          <button className="btn icon sm ghost" onClick={() => onSave(items.filter((_, j) => j !== i))} aria-label={t('Remove', 'إزالة')} title={t('Remove', 'إزالة')}>
            <Icon name="x" />
          </button>
        </li>
      ))}
      <li className="mt-list-row">
        <Icon name="plus" size={14} className="mt-add-icon" />
        <input
          className="mt-cell"
          dir="auto"
          value={draft}
          placeholder={t('Add an action item', 'إضافة مهمة')}
          aria-label={t('Add an action item', 'إضافة مهمة')}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && addOne()}
          onBlur={addOne}
        />
      </li>
    </ul>
  );
}

/** One editable text in a list: it wraps when long, saves when the person leaves it or presses Enter; Esc puts it back. */
function Cell({ value, label, placeholder, small, onSave }: { value: string; label: string; placeholder?: string; small?: boolean; onSave: (v: string) => void }) {
  const [v, setV] = useState<string | null>(null);
  const cancel = useRef(false);
  const ref = useGrow(v ?? value);
  return (
    <textarea
      ref={ref}
      rows={1}
      className={cx('mt-cell', small && 'small')}
      dir="auto"
      value={v ?? value}
      placeholder={placeholder}
      aria-label={label}
      onChange={(e) => setV(e.target.value.replace(/\s*\n\s*/g, ' '))}
      onKeyDown={(e) => {
        if (e.key === 'Enter') (e.preventDefault(), e.currentTarget.blur());
        if (e.key === 'Escape') ((cancel.current = true), e.currentTarget.blur());
      }}
      onBlur={() => {
        if (!cancel.current && v !== null && v.trim() !== value) onSave(v.trim());
        cancel.current = false;
        setV(null);
      }}
    />
  );
}

/** Keeps a text area as tall as its text, where the browser cannot do it by itself. */
const GROWS = typeof CSS !== 'undefined' && CSS.supports?.('field-sizing', 'content');
function useGrow(text: string) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || GROWS) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight + 2}px`;
  }, [text]);
  return ref;
}

function LineItem({ l, onSave }: { l: Line; onSave: (text: string) => void }) {
  const { t } = useI18n();
  const [edit, setEdit] = useState<string | null>(null);
  const cancel = useRef(false);
  return (
    <li className={cx('mt-line', l.asked && 'asked')}>
      <span className="mt-at">{clock(l.at)}</span>
      {edit === null ? (
        <button className="mt-text" dir="auto" onClick={() => setEdit(l.text)} title={t('Correct this line', 'صحّح هذا السطر')}>
          {l.heard === 'call' && (
            <span className="mt-call" title={t('Heard through this computer’s sound: anyone on the call', 'سُمع عبر صوت هذا الجهاز: أي شخص في المكالمة')}>
              <Icon name="headphones" size={13} />
              <span className="sr-only">{t('From the call:', 'من المكالمة:')}</span>
            </span>
          )}
          {l.asked && (
            <Badge tone="info" icon="sparkles" className="mt-asked">
              {t('Asked', 'سؤال')}
            </Badge>
          )}
          {l.text}
        </button>
      ) : (
        <textarea
          className="input mt-edit"
          dir="auto"
          autoFocus
          value={edit}
          rows={Math.min(6, Math.max(1, Math.ceil(edit.length / 70)))}
          aria-label={t('Correct this line', 'صحّح هذا السطر')}
          onChange={(e) => setEdit(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) (e.preventDefault(), (e.target as HTMLTextAreaElement).blur());
            if (e.key === 'Escape') ((cancel.current = true), e.currentTarget.blur());
          }}
          onBlur={() => {
            if (!cancel.current && edit !== null && edit.trim() !== l.text) onSave(edit.trim());
            cancel.current = false;
            setEdit(null);
          }}
        />
      )}
    </li>
  );
}

function AddLine({ onAdd }: { onAdd: (text: string) => void }) {
  const { t } = useI18n();
  const [v, setV] = useState('');
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!v.trim()) return;
    onAdd(v.trim());
    setV('');
  };
  return (
    <form className="mt-addline" onSubmit={submit}>
      <input className="input" dir="auto" value={v} onChange={(e) => setV(e.target.value)} placeholder={t('Type a line into the transcript…', 'اكتب سطرًا في النص…')} aria-label={t('Type a line into the transcript', 'اكتب سطرًا في النص')} />
      <button type="submit" className="btn sm" disabled={!v.trim()}>
        {t('Add', 'إضافة')}
      </button>
    </form>
  );
}
