// Home is a new chat: Sullam's greeting, one composer and a few suggestions. What is running and what
// is waiting for a person live on the Activity page; one quiet line here says when there is something.
// In the desktop app's Chat tab, Home is only the new chat: none of the work, and no suggestion that starts some.
import { useEffect, useRef, useState } from 'react';
import { api, onPhone, useApi } from '../../lib/api.ts';
import { useI18n } from '../../lib/i18n.tsx';
import { Link, navigate, sendAsked, type Route } from '../../lib/router.tsx';
import { useExamples, useSession } from '../../lib/session.tsx';
import { useSummary, refreshSummary } from '../../lib/summary.ts';
import { pushState, turnOn, type PushState } from '../../lib/push.ts';
import { useNarrow } from '../../lib/viewport.ts';
import { SHARE_IN_EVENT, takeShare } from '../../lib/phone.ts';
import { HomePhone, hadGlance } from './HomePhone.tsx';
import { GetStartedMine } from './GetStarted.tsx';
import { openJob } from '../../shell/panel.ts';
import { cx, Icon, Seg, Spinner, toast, toastError } from '../../ui/index.tsx';
import { Composer, PICK_FILES_EVENT, type ComposerHandle, type ThreadMode } from '../../agent/Composer.tsx';
import { TALK_EVENT } from '../../voice/call.ts';
import { talk as startTalk } from '../../voice/start.ts';
import { Orb } from '../../shell/Presence.tsx';
import { stillChecking } from '../../shell/ConnectModel.tsx';
import { chatOnlyBody, useWorkMode } from '../../shell/workMode.ts';
import type { SkillView } from '../../agent/composer-menus.tsx';

type Bi = { en?: string; ar?: string };
interface Starter {
  text: Bi;
  run?: { deskId: string; taskId: string };
  prompt?: Bi;
  href?: string;
  /** call: starts a voice call. file: types the request and opens the file picker first. */
  action?: 'call' | 'file';
}
interface DeskBrief {
  id: string;
  name: Bi;
  member: boolean;
  starters: Starter[];
}

/** Puts the cursor in the new-chat box. */
function focusNewChat() {
  document.querySelector<HTMLTextAreaElement>('.home .ag-composer textarea')?.focus();
}

export function HomePage({ route }: { route: Route }) {
  const { t, tx, lang, num } = useI18n();
  const { me } = useSession();
  // Under the box: what needs you, today, the work and your agents (HomePhone.tsx), on the phone and on the
  // Mac (stage 8A). With nothing to show the box stays in the middle; Home remembers which it was last time,
  // so the page does not jump when the glance arrives.
  const narrow = useNarrow();
  const [glance, setGlance] = useState(hadGlance);
  const chat = useWorkMode() === 'chat';
  const examples = useExamples();
  const summary = useSummary();
  const desks = useApi<{ desks: DeskBrief[] }>('desks');
  const skills = useApi<{ skills: SkillView[] }>('skills');
  const user = me!.user!;
  const first = (lang === 'ar' ? user.name_ar || user.name : user.name).split(' ')[0];
  const hour = new Date().getHours();
  const hello = hour < 12 ? t('Good morning', 'صباح الخير') : hour < 17 ? t('Good afternoon', 'مساء الخير') : t('Good evening', 'مساء الخير');

  const needCount = summary.counts.needsYou || 0;
  const runCount = summary.counts.running || 0;
  const myDesks = (desks.data?.desks || []).filter((d) => d.member);
  const starters: (Starter & { desk?: DeskBrief })[] = myDesks.flatMap((d) => d.starters.filter((s) => !chat || (!s.run && !s.href)).map((s) => ({ ...s, desk: d })));
  const prompt = route.query.get('prompt');
  // Sent at once only when a click inside Sullam asked for it; from the address alone it waits in the box.
  const autoSend = sendAsked(prompt);
  // Counts up when a model is connected from this page, so the box below starts again with it chosen.
  const [modelRound, setModelRound] = useState(0);
  // Chat or Work for the conversation started here: Chat unless the link asks for Work (round 18).
  const [mode, setMode] = useState<ThreadMode>(() => (route.query.get('mode') === 'work' ? 'work' : 'chat'));

  // With a keyboard, the cursor is in the box as soon as Home opens. A touch screen waits for a tap,
  // so the on-screen keyboard does not cover the page.
  const typing = typeof window !== 'undefined' && window.matchMedia('(hover: hover) and (pointer: fine)').matches;
  useEffect(() => {
    if (typing || route.query.get('focus') === '1') focusNewChat();
  }, [route, typing]);

  // The menu-bar icon and the quick-ask box open Home with ?talk=1. An address can come from anywhere, so
  // it does not start a call by itself: Sullam asks, and the call starts from that press.
  const talk = route.query.get('talk') === '1';
  useEffect(() => {
    if (!talk) return;
    navigate('/', { replace: true });
    toast(t('Start a call with Sullam?', 'هل تبدأ مكالمة مع سُلّم؟'), { action: { label: t('Start the call', 'ابدأ المكالمة'), onClick: () => window.dispatchEvent(new Event(TALK_EVENT)) } });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [talk]);

  // Shared into Sullam from another app (the iPhone app's share sheet): it waits in this box with its files,
  // and is sent only when the person sends it. Taken when Home opens, or at once if Home is already open.
  const box = useRef<ComposerHandle>(null);
  useEffect(() => {
    const take = () => {
      const s = box.current && takeShare();
      if (!s) return;
      // Added to what is already in the box, like the files: sharing twice, or into a message being
      // written, loses nothing, and each piece can be taken out again.
      if (s.text) box.current!.add(s.text);
      if (s.files.length) box.current!.attach(s.files);
    };
    take();
    window.addEventListener(SHARE_IN_EVENT, take);
    return () => window.removeEventListener(SHARE_IN_EVENT, take);
  }, []);

  const runStarter = async (s: Starter & { desk?: DeskBrief }) => {
    if (s.href) return navigate(s.href.replace(/^#/, ''));
    // Inside the tap: a phone only lets a call's sound start there (voice/audio.ts).
    if (s.action === 'call') return startTalk();
    if (s.action === 'file') return void window.dispatchEvent(new CustomEvent(PICK_FILES_EVENT, { detail: { text: tx(s.prompt || s.text).replace(/…$/, '') } }));
    if (s.run) {
      try {
        const r = await api<{ jobId: string; threadId: string }>(`desks/${s.run.deskId}/tasks/${s.run.taskId}/run`, { body: {} });
        openJob(r.jobId);
        refreshSummary();
        toast(t('Started. Follow the work in the panel; drafts land in the desk’s review queue.', 'بدأ العمل. تابع الخطوات في اللوحة، وستصل المسودات إلى قائمة المراجعة في المكتب.'), {
          action: { label: t('Open desk', 'فتح المكتب'), onClick: () => navigate(`/desk/${s.run!.deskId}/reviews`) },
        });
      } catch (e) {
        toastError(e);
      }
      return;
    }
    const text = tx(s.prompt || s.text);
    try {
      // A desk's starter is the desk's work; any other starts in the mode chosen above the box. From the
      // desktop app's Chat tab it is answered only (chatOnlyBody), and the conversation it starts is a Chat one.
      const r = await api<{ threadId: string }>('chat', { body: { prompt: text, deskId: s.desk?.id || null, ...(s.desk ? {} : { mode: chat ? 'chat' : mode }), ...chatOnlyBody() } });
      navigate(`/chat/${r.threadId}`);
    } catch (e) {
      toastError(e);
    }
  };

  // One row of suggestions: this person's desk starters or the installation's examples, then their most
  // used skills to fill it. One person without desks sees five examples (a call and a file among them).
  const solo = me?.workspace?.kind === 'personal' && !starters.length;
  const room = solo ? 5 : 4;
  const pills = (starters.length ? starters : examples.ask.map((g) => ({ text: g, prompt: g, action: g.action }) as Starter & { desk?: DeskBrief })).slice(0, solo ? 5 : 3);
  const topSkills = (skills.data?.skills || [])
    .filter((s) => s.enabled && (!s.desk_id || myDesks.some((d) => d.id === s.desk_id)))
    .sort((a, b) => b.uses - a.uses)
    .slice(0, Math.max(0, room - pills.length));

  // The box, and the suggestions under it. On a phone both sit at the bottom, where the thumb is and where a
  // conversation's reply box is: the suggestions as one row over the box, the box resting as one pill, above
  // the tab bar (quick chat). The greeting and the lists scroll above them.
  const composer = (
    <Composer
      key={`${prompt || 'home'}:${modelRound}`}
      control={box}
      compact={narrow}
      mode={chat ? 'chat' : mode}
      placeholder={
        !chat && mode === 'work'
          ? narrow
            ? t('What should Sullam do?', 'ماذا تريد من سُلّم أن يفعل؟')
            : t('What should Sullam do? It can use your files, apps and commands, and asks before changing anything.', 'ماذا تريد من سُلّم أن يفعل؟ يمكنه استخدام ملفاتك وتطبيقاتك والأوامر، ويستأذنك قبل أي تغيير.')
          : undefined
      }
      autoFocus={!!prompt}
      initial={prompt || undefined}
      initialSkill={route.query.get('skill')}
      autoSend={autoSend}
      onSent={(r) => {
        // Drop the prompt from history so going back does not fill the box again.
        if (prompt) navigate('/', { replace: true });
        navigate(`/chat/${r.threadId}`);
      }}
    />
  );
  const pillRow = (
    <div className="home-pills stagger">
      {pills.map((s, i) => (
        <button key={`s${i}`} className={cx('home-pill', (s.run || s.href) && 'live')} onClick={() => runStarter(s)} title={s.desk ? tx(s.desk.name) : undefined}>
          <Icon name={s.href ? 'stamp' : s.run ? 'play' : s.action === 'call' ? 'audio-lines' : s.action === 'file' ? 'paperclip' : 'sparkle'} size={14} />
          <span className="ellipsis" dir="auto">
            {tx(s.text)}
          </span>
        </button>
      ))}
      {topSkills.map((s) => (
        <button key={s.id} className="home-pill skill" onClick={() => navigate(`/?skill=${s.id}&focus=1`)} title={tx(s.description)}>
          <Icon name={s.icon} size={14} />
          <b dir="ltr">/{s.slug}</b>
          <span className="ellipsis">{tx(s.name)}</span>
        </button>
      ))}
    </div>
  );

  return (
    <div className={cx('page home', glance && !chat && 'has-glance', narrow && 'docked')}>
      <section className={cx('home-hero', modelRound > 0 && 'settled')}>
        <h1 className="home-hello">
          <Orb state={chat ? 'watching' : runCount ? 'working' : needCount ? 'waiting' : 'watching'} size={44} className="home-orb" />
          <span>
            {hello}
            {t(',', '،')} <em>{first}</em>
          </span>
        </h1>
        {chat ? null : needCount > 0 ? (
          <Link to="/activity?tab=needs" className="home-status attn">
            <span className="dot accent" />
            {t(`${num(needCount)} ${needCount === 1 ? 'thing needs' : 'things need'} you`, `${num(needCount)} ${needCount === 1 ? 'أمر ينتظرك' : 'أمور تنتظرك'}`)}
            <Icon name="arrow-right" size={13} />
          </Link>
        ) : runCount > 0 ? (
          <Link to="/activity" className="home-status">
            <span className="dot live" />
            {t(`Working on ${num(runCount)} ${runCount === 1 ? 'task' : 'tasks'}`, `يعمل على ${num(runCount)} ${runCount === 1 ? 'مهمة' : 'مهام'}`)}
            <Icon name="arrow-right" size={13} />
          </Link>
        ) : null}
        {/* Chat or Work (round 18): Chat answers and does small things; Work uses files, apps and commands.
            Not in the desktop app's Chat tab, where every message is answered only: the tab is the choice there. */}
        {!chat && (
          <Seg
            className="home-mode"
            options={[
              { id: 'chat', label: t('Chat', 'دردشة'), icon: 'message-circle' },
              { id: 'work', label: t('Work', 'عمل'), icon: 'list-checks' },
            ]}
            value={mode}
            onChange={setMode}
          />
        )}
        {!narrow && composer}
        {!narrow && pillRow}
        <ModelSetup onConnected={() => setModelRound((n) => n + 1)} />
        <GetStartedMine />
        <PushAsk />
      </section>
      {!chat && <HomePhone wide={!narrow} onContent={setGlance} />}
      {narrow && (
        <div className="home-dock">
          {pillRow}
          {composer}
        </div>
      )}
    </div>
  );
}

const PUSH_ASKED = 'sullam.pushAsked';
/**
 * Once, on the phone: an offer to turn notifications on (a phone only asks for permission from a tap).
 * Gone once answered or put away; Settings → Reaching you has the switch for good.
 */
function PushAsk() {
  const { t } = useI18n();
  const { me } = useSession();
  const [state, setState] = useState<PushState | null>(null);
  const [gone, setGone] = useState(() => {
    try {
      return localStorage.getItem(PUSH_ASKED) === '1';
    } catch {
      return true;
    }
  });
  useEffect(() => {
    if (me?.door === 'phone' && !gone) void pushState().then(setState);
  }, [me?.door, gone]);
  if (me?.door !== 'phone' || gone || (state !== 'off' && state !== 'install-first')) return null;
  const done = () => {
    try {
      localStorage.setItem(PUSH_ASKED, '1');
    } catch {
      /* private browsing: asked again next time */
    }
    setGone(true);
  };
  return (
    <div className="home-push">
      <Icon name="bell-ring" size={16} />
      <span className="grow">{state === 'install-first' ? t('Add Sullam to your Home Screen to get notifications when it needs you.', 'أضف سُلّم إلى الشاشة الرئيسية لتصلك الإشعارات حين يحتاجك.') : t('Get a notification when Sullam needs you or finishes.', 'استلم إشعارًا حين يحتاجك سُلّم أو ينتهي.')}</span>
      {state === 'off' && (
        <button type="button" className="btn sm primary" onClick={() => void turnOn().then((s) => (setState(s), s !== 'off' && done()))}>
          {t('Turn on', 'تفعيل')}
        </button>
      )}
      <button type="button" className="btn icon sm ghost" onClick={done} aria-label={t('Not now', 'ليس الآن')}>
        <Icon name="x" size={14} />
      </button>
    </div>
  );
}

interface ReadyTool {
  id: string;
  name: string;
  verified: boolean;
  installed: boolean;
  signedIn: boolean | null;
  connection: { id: string } | null;
}
interface UseReady {
  ok: boolean;
  aliasId: string;
  results: { id: string; name: string; plan: string; ok: boolean; error: string }[];
  pending?: { plan: string }[];
}

/**
 * Under the suggestions while no model is connected. When AI tools the person already signed in to are
 * on this computer, one button starts using them; otherwise one line points at Settings.
 */
function ModelSetup({ onConnected }: { onConnected: () => void }) {
  const { t, lang } = useI18n();
  const { me, can } = useSession();
  // A demonstration arrives with its own model, so it never asks.
  const s = useApi<{ steps: { model: boolean } }>(me?.user && !me.demo ? 'setup/status' : null);
  const needs = !!s.data && !s.data.steps.model;
  const tools = useApi<{ allowed: boolean; tools: ReadyTool[] }>(needs ? 'accounts/tools' : null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<UseReady['results']>([]);
  if (!needs) return null;
  const ready = (tools.data?.tools || []).filter((x) => x.verified && x.installed && x.signedIn === true && !x.connection);
  const settings = can('admin') ? '/settings/models' : '/settings/me';

  const useThem = async () => {
    setBusy(true);
    setFailed([]);
    try {
      const r = await api<UseReady>('accounts/tools/use-ready', { body: {} });
      setFailed(r.results.filter((x) => !x.ok));
      if (r.ok) {
        // The box remembers the chosen model on this device; start it on the one that just answered.
        try {
          const prefs = JSON.parse(localStorage.getItem('sullam.composer') || '{}');
          localStorage.setItem('sullam.composer', JSON.stringify({ ...prefs, aliasId: r.aliasId || null }));
        } catch {
          /* storage is off: the box falls back to the first of the person's own models */
        }
        const names = r.results.filter((x) => x.ok).map((x) => x.plan);
        toast(
          <>
            {t('Connected: ', 'تم الربط: ')}
            <span className="home-connect-names">{list(names, lang)}</span>
            {t('. Pick a model in the box.', '. اختر النموذج من مربع الكتابة.')}
            {stillChecking((r.pending || []).map((x) => x.plan), lang, t)}
          </>,
        );
        onConnected();
        await s.reload(true);
      }
      await tools.reload(true);
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };

  // On the phone the tools are still the Mac's: "here" and "this computer" would point at the phone.
  const mac = onPhone();
  if (ready.length || busy || failed.length)
    return (
      <div className="home-connect">
        <span className="home-connect-ico">{busy ? <Spinner /> : <Icon name="cpu" size={18} />}</span>
        <div className="home-connect-txt">
          <b>{busy ? t('Asking each one for a first answer…', 'نطلب من كل أداة إجابة أولى…') : ready.length ? (mac ? t('Use the AI you already have on your Mac', 'استخدم الذكاء الاصطناعي الموجود على الماك') : t('Use the AI you already have on this computer', 'استخدم الذكاء الاصطناعي الموجود على هذا الحاسوب')) : t('Some tools could not answer', 'تعذّر على بعض الأدوات الإجابة')}</b>
          {ready.length > 0 && (
            <span>
              <span className="home-connect-names">{list(ready.map((x) => x.name), lang)}</span>
              {t(
                ` ${ready.length === 1 ? 'is' : 'are'} signed in ${mac ? 'on your Mac' : 'here'}. Sullam runs ${ready.length === 1 ? 'it' : 'them'} for you with ${ready.length === 1 ? 'its' : 'their'} own sign-in, and never reads the sign-in files.`,
                `: تسجيل الدخول موجود ${mac ? 'على الماك' : 'هنا'}. يشغّلها سُلّم لك بتسجيل دخولها نفسه ولا يقرأ ملفاته أبدًا.`,
              )}
            </span>
          )}
          {failed.map((f) => (
            <span key={f.id} className="home-connect-err" dir="auto">
              {f.error || t(`${f.name} could not answer.`, `تعذّر على ${f.name} الإجابة.`)}
            </span>
          ))}
        </div>
        <div className="home-connect-act">
          {ready.length > 0 && (
            <button className="btn primary sm" onClick={useThem} disabled={busy}>
              {ready.length === 1 ? t('Use it', 'استخدمها') : t('Use them', 'استخدمها')}
            </button>
          )}
          <Link to={settings} className="home-connect-more">
            {t('Other ways', 'طرق أخرى')}
            <Icon name="arrow-right" size={13} />
          </Link>
        </div>
      </div>
    );
  return (
    <p className="home-hint">
      <Icon name="cpu" size={14} />
      <span>{t('No model is connected yet, so answers are passages from your documents.', 'لم يُربط نموذج بعد، لذلك تأتي الإجابات مقاطع من مستنداتك.')}</span>
      <Link to={can('admin') ? '/settings/models' : '/settings/me'}>
        {t('Connect a model', 'اربط نموذجًا')}
        <Icon name="arrow-right" size={13} />
      </Link>
    </p>
  );
}

/** "A, B and C" in the page's language. */
function list(names: string[], lang: 'en' | 'ar') {
  const and = lang === 'ar' ? ' و' : ' and ';
  const sep = lang === 'ar' ? '، ' : ', ';
  return names.length <= 1 ? names[0] || '' : `${names.slice(0, -1).join(sep)}${and}${names[names.length - 1]}`;
}
