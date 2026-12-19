// The one composer used on Home and in conversations. Ask answers from sources and changes
// nothing; Work may draft and prepare, and still asks a person before anything is sent or changed.
// The microphone types what is said into the box (dictation.tsx). Files, photos, screenshots, voice
// notes, links, pasted text and Library documents can ride along;
// "/" adds a skill, "@" mentions a record, document, desk or person. The "+" menu stays short: pasting
// a link or long text and typing "@" or "/" work without it. Unsent text is kept per conversation.
import { errorText } from '../lib/errors.ts';
import { newHeld, outboxOf, saveOutbox, type Held } from '../lib/outbox.ts';
import { useEffect, useImperativeHandle, useRef, useState, type ClipboardEvent, type KeyboardEvent, type Ref, type SyntheticEvent } from 'react';
import { contextNote } from '../lib/embed.ts';
import { api, ApiError, hub, useApi, useEvents } from '../lib/api.ts';
import { useI18n } from '../lib/i18n.tsx';
import { navigate, sendDone } from '../lib/router.tsx';
import { useSession } from '../lib/session.tsx';
import { desktop, inQuick } from '../lib/desktop.ts';
import { useWorkMode } from '../shell/workMode.ts';
import { refreshSummary } from '../lib/summary.ts';
import { ACCEPT, LIMITS } from '../lib/files.ts';
import type { AttachmentBrief, DataClass, SearchHit } from '../lib/types.ts';
import { setJustSent, started, tapped } from '../lib/speed.ts';
import { cx, Icon, Spinner, toast, toastError } from '../ui/index.tsx';
import { toWavFile } from '../voice/wav.ts';
import { LibraryPicker, LinkDialog, TrayChip, type TrayItem } from './attachments.tsx';
import { DictationBar, DictationMarks, openReadingSettings, unavailable, useDictation } from './dictation.tsx';
import { call, dockCall, TALK_EVENT, useCall } from '../voice/call.ts';
import { setCallContext, talk as startTalk } from '../voice/start.ts';
import { useNarrow } from '../lib/viewport.ts';
import { CallBar } from '../voice/CallBar.tsx';
import { captureScreen, filterSkills, MentionMenu, ModelPicker, PlusMenu, RecordingBar, SkillMenu, TaskDialog, triggerAt, useMentionHits, useVoiceNote, type AliasOpt, type Effort, type SkillView } from './composer-menus.tsx';

export type Mode = 'ask' | 'work';
/** How Sullam works in a conversation (round 18): Chat answers and does small things; Work has everything. */
export type ThreadMode = 'chat' | 'work';
const KEY = 'sullam.composer';
const MAX_SKILLS = 3;

interface Prefs {
  mode: Mode;
  deskId: string | null;
  aliasId: string | null;
  /** The thinking level picked for each model; a model without a pick uses its provider's default. */
  efforts: Record<string, Effort>;
  /** Quick: the account's small model at its lightest level. Thinking: the model and level as chosen. Unset: Quick on the phone, Thinking elsewhere. */
  speed?: 'quick' | 'think';
}
const URL_ONLY = /^https?:\/\/[^\s]+$/i;
const REF = /^[A-Z]{2,6}-\d{4}-\d{3,6}/;
let seq = 0;
const nextKey = () => `t${Date.now().toString(36)}${++seq}`;
const DEFAULTS: Prefs = { mode: 'work', deskId: null, aliasId: null, efforts: {} };

const load = (): Prefs => {
  try {
    const p = { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) || '{}') };
    return { mode: p.mode, deskId: p.deskId, aliasId: p.aliasId, efforts: p.efforts && typeof p.efforts === 'object' ? p.efforts : {}, speed: p.speed === 'quick' || p.speed === 'think' ? p.speed : undefined };
  } catch {
    return DEFAULTS;
  }
};

/** Model names that say "the small, quick one" (as server/providers/router.ts SMALL_MODEL). */
const SMALL = /haiku|mini|flash|fast|lite|nano|small/i;
/**
 * What Quick means for the model in the box: the small model of the same account at its lightest level,
 * or, when the account has none, the same model at its lightest level. Null when there is nothing quicker.
 */
export function quickOf(a: AliasOpt | undefined, choosable: AliasOpt[]): { alias: AliasOpt; effort: Effort | null } | null {
  if (!a || a.kind === 'demo') return null;
  const small = (x: AliasOpt) => SMALL.test(`${x.model || ''} ${x.label || ''}`);
  const sib = small(a) ? a : choosable.find((x) => x.id !== a.id && x.kind === a.kind && x.personal === a.personal && x.connectionName === a.connectionName && small(x));
  const use = sib || a;
  const lightest = use.effort?.levels[0] ?? null;
  if (!sib && (!use.effort || lightest === effortOf(use))) return null;
  return { alias: use, effort: lightest };
}
const effortOf = (a: AliasOpt) => a.effort?.default ?? null;

// Unsent text, kept per conversation (and one for a new conversation) so it survives navigation.
const DRAFTS = 'sullam.drafts';
const MAX_DRAFTS = 30;
type Drafts = Record<string, { text: string; at: number }>;
const readDrafts = (): Drafts => {
  try {
    const d = JSON.parse(localStorage.getItem(DRAFTS) || '{}');
    return d && typeof d === 'object' ? d : {};
  } catch {
    return {};
  }
};
const loadDraft = (key: string) => {
  const d = readDrafts()[key];
  return typeof d?.text === 'string' ? d.text : '';
};
const saveDraft = (key: string, text: string) => {
  try {
    const all = readDrafts();
    if (text.trim()) all[key] = { text: text.slice(0, 20000), at: Date.now() };
    else delete all[key];
    const newest = Object.entries(all)
      .sort((a, b) => (b[1]?.at || 0) - (a[1]?.at || 0))
      .slice(0, MAX_DRAFTS);
    localStorage.setItem(DRAFTS, JSON.stringify(Object.fromEntries(newest)));
  } catch {
    /* storage is full or blocked: the draft is simply not kept */
  }
};

type Trigger = NonNullable<ReturnType<typeof triggerAt>>;

export interface SendOpts {
  continueOf?: string;
  secondOpinion?: { aliasId: string };
  /** The sent message this one replaces: it and what followed leave the conversation (kept as an archived copy). */
  editOf?: string;
  /** With editOf: what was attached to the message being replaced stays attached. */
  attachments?: string[];
  /** A message kept while the Mac could not be reached, tried again: if it fails again it is kept again. */
  retry?: boolean;
  /** With retry: the kept message itself, so a second failure puts it back where it was. */
  heldOf?: Held;
  /** Switches the conversation to this mode with the message ("Continue in Work", round 18). */
  mode?: ThreadMode;
}
export interface ComposerHandle {
  /** Sends `prompt` as a new turn with the mode and model chosen in the box. What is typed there stays.
   * `continueOf`: the job that stopped at its step limit; the new turn carries on with its plan.
   * `secondOpinion`: ask the same question of another model (`aliasId`) instead of the one in the box. */
  resend: (prompt: string, skillIds?: string[], opts?: SendOpts) => Promise<boolean>;
  /** Puts `text` in the box and the cursor after it, replacing what was typed. */
  fill: (text: string) => void;
  /** Adds `text` under what is typed, after a blank line (something shared from another app), and puts the
   *  cursor after it. What is typed stays; the same text twice is not added again. */
  add: (text: string) => void;
  /** Adds files to the message, as if they were chosen with the + button (something shared from another app). */
  attach: (files: File[]) => void;
}

/** Fired with { text } to type a request into the main message box and open its file picker. */
export const PICK_FILES_EVENT = 'sullam:pick-files';

/** A message sent while Sullam was working, waiting on the server (server/agent/queue.ts). */
export interface QueueItem {
  id: string;
  /** steer: joins the work at its next step; after: starts when the work ends; now: stopping the work to send it; held: the work stopped or failed first, so it waits for the person. */
  mode: 'steer' | 'after' | 'now' | 'held';
  text: string;
  files: number;
  created_at: string;
}

export function Composer({
  threadId,
  deskId: fixedDesk,
  autoFocus,
  initial,
  initialSkill,
  autoSend,
  busy: externalBusy,
  onStop,
  onSent,
  onSending,
  compact,
  control,
  sideOf,
  task,
  projectId,
  placeholder: ownPlaceholder,
  talk,
  queue,
  waitsOnYou,
  mode: newMode,
}: {
  threadId?: string;
  /** A first message sent from here starts a side chat about this conversation. */
  sideOf?: string;
  /** A first message sent from here is a task: Sullam works on it in the background and reports back. */
  task?: boolean;
  /** A first message sent from here starts a chat in this project (its instructions and files apply). */
  projectId?: string;
  /** Shown in the empty box in place of the usual hint. */
  placeholder?: string;
  deskId?: string | null;
  autoFocus?: boolean;
  initial?: string;
  initialSkill?: string | null;
  autoSend?: boolean;
  busy?: boolean;
  /** While `busy`, the Send button becomes Stop and calls this. */
  onStop?: () => void | Promise<void>;
  onSent?: (r: { threadId: string; jobId: string; queued?: { id: string; mode: string } }) => void;
  /** Told the moment a message leaves (so the page can show it at once), and with null if it did not reach Sullam. */
  onSending?: (text: string | null) => void;
  compact?: boolean;
  control?: Ref<ComposerHandle>;
  /** Offers the voice call here. On by default in the main message box; off in side chats and task boxes. */
  talk?: boolean;
  /** Messages sent while Sullam works in this conversation, waiting on the server. */
  queue?: QueueItem[];
  /** The work in this conversation is waiting for the person's answer (an approval or a question). */
  waitsOnYou?: boolean;
  /** The mode a conversation started here begins in (round 18); Chat unless chosen. */
  mode?: ThreadMode;
}) {
  const { t, tx, lang } = useI18n();
  const [prefs, setPrefs] = useState<Prefs>(load);
  // Chat (desktop app only, shell/workMode.ts): Sullam answers and changes nothing.
  const chatOnly = useWorkMode() === 'chat';
  const draftKey = threadId || (sideOf ? `side:${sideOf}` : task ? 'task' : projectId ? `project:${projectId}` : 'new');
  const [text, setText] = useState(() => initial || loadDraft(draftKey));
  const [sending, setSending] = useState(false);
  // Read by the retry of held messages, whose timer outlives a render.
  const sendingRef = useRef(false);
  sendingRef.current = sending;
  // A held message just went through: the next held one goes at once.
  const sentHeld = useRef(false);
  const heldTrying = useRef<string | null>(null);
  const [heldKick, setHeldKick] = useState(0);
  const [stopping, setStopping] = useState(false);
  const ref = useRef<HTMLTextAreaElement>(null);
  const tray = useTray(() => threadId || null);
  const [dialog, setDialog] = useState<'link' | 'library' | 'task' | null>(null);
  // "Work on it in the background": the next new conversation from this box becomes a task, listed
  // under Tasks, that Sullam carries on by itself and reports back from. Only a new conversation can.
  const [bg, setBg] = useState(false);
  // "Search the web": the next message is searched before the model starts. Off again once it is sent.
  const [web, setWeb] = useState(false);
  // Messages sent when the Mac could not be reached wait here, in order, and go as soon as it answers;
  // they are kept on this device too, so closing the app does not lose them (round 15, lib/outbox.ts).
  // One sent while Sullam works goes at once and waits on the server (`queue`).
  const [held, setHeldList] = useState<Held[]>(() => outboxOf(draftKey));
  const setHeld = (fn: (now: Held[]) => Held[]) =>
    setHeldList((now) => {
      const next = fn(now);
      saveOutbox(draftKey, next);
      return next;
    });
  // Another conversation in the same box: its own held messages.
  useEffect(() => setHeldList(outboxOf(draftKey)), [draftKey]);
  const canBg = !threadId && !sideOf && !task;
  const [linkHint, setLinkHint] = useState<string | null>(null);
  const [drag, setDrag] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const photoInput = useRef<HTMLInputElement>(null);
  const desks = useApi<{ desks: { id: string; name: any; member: boolean }[] }>('desks');
  const models = useApi<{ aliases: AliasOpt[]; picker: boolean; personal: boolean }>('models/available');
  // A model connected while this box is open (the card under an offline answer, Settings in another
  // window) is offered here at once, and the next message uses it.
  const { me } = useSession();
  useEvents(me?.user ? ['global', `user:${me.user.id}`] : null, (ev) => {
    if (ev.type !== 'models.changed') return;
    models.reload(true);
    setPrefs(load());
  }, !!me?.user);
  const skillList = useApi<{ skills: SkillView[] }>('skills');
  const [skills, setSkills] = useState<SkillView[]>([]);
  // The "/" or "@" being typed, and which row of its menu is highlighted.
  const [trig, setTrig] = useState<Trigger | null>(null);
  const [sel, setSel] = useState(0);
  const dismissed = useRef<number | null>(null);
  // What the microphone can do here; `convert` means recordings are turned into plain sound in the page.
  // `stream`: Grok types it as it is said; `ok`: the speech model on this computer can.
  const speech = useApi<{ ok: boolean; reason?: string; convert?: boolean; stream?: { engine: string } | null }>('dictate');
  const convert = !!speech.data?.convert;
  /** Attaches files; where the server has no converter, recordings become plain sound first. `cls`: marked sensitive first. */
  const attach = async (files: File[], cls?: DataClass) => {
    if (!convert) return tray.addFiles(files, cls);
    tray.addFiles(await Promise.all(files.map((f) => (/^audio\//.test(f.type) || /\.(m4a|mp3|ogg|oga|opus|webm|aac|flac|weba)$/i.test(f.name) ? toWavFile(f, LIMITS.fileMb) : f))), cls);
  };
  // A file marked sensitive before it is chosen is read only by engines allowed its class (classes within the
  // person's clearance, above Internal).
  const nextClass = useRef<DataClass | undefined>(undefined);
  const sensitive = (['confidential', 'secret'] as DataClass[]).filter((c) => SENSITIVE_RANK[c] <= (SENSITIVE_RANK[(me?.user?.clearance || 'internal') as DataClass] ?? 1));
  const voice = useVoiceNote((f) => void attach([f]));
  const dict = useDictation({
    el: () => ref.current,
    apply: (next, caret, end) => {
      const el = ref.current;
      if (el) {
        // The box is written at once, so the next words find the text they follow. A selection the person made stays.
        el.value = next;
        el.setSelectionRange(caret, end ?? caret);
        if ((end ?? caret) >= next.length) el.scrollTop = el.scrollHeight;
      }
      setText(next);
      keepDraft(next);
    },
    thread: () => threadId || null,
  });
  const dictate = () => {
    if (speech.data && !speech.data.ok && !speech.data.stream) {
      const [message, settings] = unavailable(speech.data.reason, t);
      return toast(message, { tone: 'danger', action: settings ? { label: t('Open settings', 'فتح الإعدادات'), onClick: openReadingSettings } : undefined });
    }
    setTrig(null);
    void dict.start({ stream: !!speech.data?.stream, local: !!speech.data?.ok });
  };

  // The voice call. It belongs to the window, not to this box, so it carries on from page to page;
  // the main message box shows it and holds the button that starts it.
  const canTalk = talk ?? (!sideOf && !task);
  const narrow = useNarrow();
  const voiceCfg = useApi<{ enabled: boolean }>(canTalk ? 'voice' : null);
  const inCall = useCall();
  const calling = inCall.status !== 'idle';
  useEffect(() => (canTalk && !inQuick ? dockCall() : undefined), [canTalk]);
  const [talkAsked, setTalkAsked] = useState(false);
  useEffect(() => {
    if (!canTalk || inQuick) return;
    const on = () => setTalkAsked(true);
    window.addEventListener(TALK_EVENT, on);
    return () => window.removeEventListener(TALK_EVENT, on);
  }, [canTalk]);
  // A suggestion such as "Summarise a file…" types its request into the main box and opens the picker.
  useEffect(() => {
    if (!canTalk || inQuick) return;
    const on = (e: Event) => {
      const said = (e as CustomEvent<{ text?: string }>).detail?.text;
      if (said) setText(said);
      fileInput.current?.click();
    };
    window.addEventListener(PICK_FILES_EVENT, on);
    return () => window.removeEventListener(PICK_FILES_EVENT, on);
  }, [canTalk]);

  const save = (p: Partial<Prefs>) => {
    const next = { ...prefs, ...p };
    setPrefs(next);
    localStorage.setItem(KEY, JSON.stringify(next));
  };

  const myDesks = (desks.data?.desks || []).filter((d) => d.member);
  const deskId = fixedDesk !== undefined ? fixedDesk : myDesks.some((d) => d.id === prefs.deskId) ? prefs.deskId : null;
  const desk = myDesks.find((d) => d.id === deskId);
  const aliases = models.data?.aliases || [];
  const choosable = aliases.filter((a) => models.data?.picker || a.personal || a.isDefault);
  // With no real model set up for the organisation, a person's own account is the starting choice rather than the offline sample.
  const standard = choosable.find((a) => a.isDefault);
  const own = choosable.find((a) => a.personal);
  const alias = choosable.find((a) => a.id === prefs.aliasId) || (standard?.kind === 'demo' && own ? own : standard) || choosable[0];
  // This box says which conversation and model a call started now belongs to (voice/start.ts).
  useEffect(() => {
    if (canTalk && !inQuick) setCallContext({ threadId: threadId || null, aliasId: alias?.id || null, lang });
  }, [canTalk, threadId, alias?.id, lang]);
  // Inside the tap (a phone only lets sound start there). A call already on is brought forward: only
  // the red End button ends a call.
  const talkNow = () => {
    // From the quick-ask box the call happens in the main window, which stays open.
    if (inQuick) return desktop?.quick?.open('/?talk=1');
    setTrig(null);
    setCallContext({ threadId: threadId || null, aliasId: alias?.id || null, lang });
    startTalk();
  };
  // Asked for from Home's address or the menu-bar icon: start once the models are known, so the call uses the chosen one.
  useEffect(() => {
    if (!talkAsked || (!models.data && !models.error)) return;
    setTalkAsked(false);
    if (call.get().status === 'idle') talkNow();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [talkAsked, models.data, models.error]);
  const spec = alias?.effort || null;
  const picked = alias ? prefs.efforts[alias.id] : undefined;
  const effort: Effort | null = spec ? (picked && spec.levels.includes(picked) ? picked : spec.default) : null;
  // Quick: the same account's small model (Haiku beside Sonnet), or the same model at its lightest level.
  const quick = quickOf(alias, choosable);
  const speed = prefs.speed ?? (me?.door === 'phone' ? 'quick' : 'think');
  const fast = speed === 'quick' && !!quick;
  const useAlias = fast ? quick!.alias : alias;
  const useEffort = fast ? quick!.effort : effort;
  // The model is made ready while the person types (a plan reached through its own tool starts its process ahead).
  const warmed = useRef<{ key: string; at: number } | null>(null);
  const warmUp = () => {
    if (!useAlias || useAlias.kind !== 'cli-plan') return;
    const key = `${useAlias.id}|${useEffort || ''}`;
    if (warmed.current && warmed.current.key === key && Date.now() - warmed.current.at < 60_000) return;
    warmed.current = { key, at: Date.now() };
    void api('chat/warm', { body: { aliasId: useAlias.isDefault ? null : useAlias.id, effort: useEffort || undefined } }).catch(() => {});
  };
  const usable = (skillList.data?.skills || []).filter((s) => s.enabled && !skills.some((x) => x.id === s.id));

  // Grow with the text, up to a limit. Measured again after the first paint: a box measured before its
  // page has laid out reads as one character wide and grows to the limit.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const fit = () => {
      el.style.height = 'auto';
      el.style.height = `${Math.min(el.scrollHeight, compact ? 200 : 260)}px`;
    };
    fit();
    const id = requestAnimationFrame(fit);
    return () => cancelAnimationFrame(id);
  }, [text, compact]);

  useEffect(() => {
    if (autoFocus) ref.current?.focus();
  }, [autoFocus]);

  // ?skill=… from the Skills page and search: start with that skill chosen.
  const skillOnce = useRef<string | null>(null);
  useEffect(() => {
    if (!initialSkill || skillOnce.current === initialSkill || !skillList.data) return;
    skillOnce.current = initialSkill;
    const s = skillList.data.skills.find((x) => x.id === initialSkill || x.slug === initialSkill);
    if (s?.enabled) addSkill(s);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialSkill, skillList.data]);

  // The draft is written a moment after typing stops, and at once when the box goes away.
  const draft = useRef<{ key: string; text: string | null; timer?: ReturnType<typeof setTimeout> }>({ key: draftKey, text: null });
  draft.current.key = draftKey;
  const flushDraft = () => {
    const d = draft.current;
    clearTimeout(d.timer);
    if (d.text !== null) saveDraft(d.key, d.text);
    d.text = null;
  };
  const keepDraft = (value: string) => {
    const d = draft.current;
    d.text = value;
    clearTimeout(d.timer);
    d.timer = setTimeout(flushDraft, 300);
  };
  useEffect(() => {
    window.addEventListener('pagehide', flushDraft);
    return () => {
      window.removeEventListener('pagehide', flushDraft);
      flushDraft();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const ready = tray.items.filter((i) => i.state === 'ready' && i.a);
  const pending = tray.items.some((i) => i.state === 'uploading' || i.state === 'reading');

  /** Sends what is in the box, or `override` (a starter prompt, or a message sent again) without touching the box. */
  const send = async (override?: string, overrideSkills?: string[], opts?: SendOpts): Promise<boolean> => {
    const prompt = (override ?? text).trim();
    const own = override === undefined;
    const skillIds = own ? skills.map((s) => s.id) : overrideSkills || [];
    if ((!prompt && !(own && ready.length) && !skillIds.length) || sending || (own && pending) || voice.state === 'recording' || (own && dict.active)) return false;
    // Plain words typed during a call, in the call's own conversation (or a new one), are said to Sullam
    // in the call and answered out loud. Files and skills go as an ordinary message.
    const inThisCall = calling && (!threadId || call.get().threadId === threadId);
    if (own && inThisCall && prompt && !ready.length && !skillIds.length && call.say(prompt)) {
      setText('');
      return true;
    }
    setSending(true);
    tapped();
    // The message shows and the box empties at once; if it does not reach Sullam, the words come back.
    onSending?.(prompt);
    if (own) {
      setText('');
      setLinkHint(null);
      setTrig(null);
    }
    try {
      const r = await api<{ threadId: string; jobId: string; queued?: { id: string; mode: string } }>('chat', {
        body: {
          // Inside another system's page, a new conversation starts with what the person has on screen.
          prompt: threadId ? prompt : prompt + contextNote(),
          threadId: threadId || null,
          sideOf: (!threadId && sideOf) || undefined,
          task: (!threadId && (task || (canBg && bg && !chatOnly))) || undefined,
          // Chat or Work: a new conversation starts in the mode chosen; "Continue in Work" switches with its message.
          // From the desktop app's Chat tab (chatOnly) a new conversation is a Chat one and none is switched to Work.
          mode: chatOnly ? (threadId ? undefined : 'chat') : threadId ? opts?.mode : newMode || 'chat',
          projectId: (!threadId && projectId) || undefined,
          deskId: deskId || null,
          aliasId: opts?.secondOpinion?.aliasId || (useAlias && !useAlias.isDefault ? useAlias.id : null),
          secondOpinion: (threadId && opts?.secondOpinion && true) || undefined,
          ...(chatOnly ? { rung: 'watch', chatOnly: true } : {}),
          web: web || undefined,
          // The thinking level belongs to the model in the box; another model starts at its own default.
          effort: (!opts?.secondOpinion && useEffort) || undefined,
          skills: skillIds.length ? skillIds : undefined,
          attachments: own && ready.length ? ready.map((i) => i.a!.id) : opts?.attachments?.length ? opts.attachments : undefined,
          continueOf: (threadId && opts?.continueOf) || undefined,
          editOf: (threadId && opts?.editOf) || undefined,
        },
      });
      // A held message leaves the list only once the Mac has it; the next one then goes at once.
      if (opts?.heldOf) {
        const id = opts.heldOf.id;
        setHeld((now) => now.filter((x) => x.id !== id));
        sentHeld.current = true;
        setHeldKick((k) => k + 1);
      }
      if (!r.queued) started(r.jobId);
      if (!threadId) setJustSent(r.threadId, prompt);
      if (!own && prompt === text.trim()) {
        setText('');
        setLinkHint(null);
        setTrig(null);
      }
      if (own) {
        tray.clear();
        setSkills([]);
        setBg(false);
        setWeb(false);
        draft.current.text = '';
        flushDraft();
      }
      refreshSummary();
      skillList.reload(true);
      if (onSent) onSent(r);
      else navigate(`/chat/${r.threadId}`);
      return true;
    } catch (e) {
      onSending?.(null);
      // The Mac could not be reached: the words are kept and sent as soon as it answers again, in the
      // order they were written. A held message tried again simply stays where it is.
      if (e instanceof ApiError && e.status === 0 && prompt && !ready.length && !skillIds.length && (own || opts?.heldOf)) {
        if (own) {
          setText('');
          // Not the box's saved draft as well, or reopening the app would offer it twice.
          draft.current.text = '';
          flushDraft();
          setHeld((now) => [...now, newHeld(prompt)]);
        }
        return false;
      }
      // Refused for another reason: a held message leaves the list and its words come back to the box.
      if (opts?.heldOf) {
        const id = opts.heldOf.id;
        setHeld((now) => now.filter((x) => x.id !== id));
        setText((now) => (now.trim() ? `${now}\n${prompt}` : prompt));
      }
      if (own) setText((now) => (now.trim() ? now : prompt));
      // The job limit names the work already going, and the button opens it (issue 675).
      const jobsFull = e instanceof ApiError && e.data?.code === 'jobs-full';
      toastError(e, jobsFull ? { action: { label: t('Working now', 'يعمل الآن'), onClick: () => navigate('/?at=working-now') } } : undefined);
      return false;
    } finally {
      setSending(false);
    }
  };
  const sendRef = useRef(send);
  sendRef.current = send;
  // A waiting message: taken back into the box with its files, skills and Web switch, or sent now (the work in hand stops first).
  const takeBack = async (q: QueueItem) => {
    try {
      const r = await api<{ text: string; attachments?: AttachmentBrief[]; skills?: string[]; web?: boolean }>(`threads/${threadId}/queue/${q.id}`, { method: 'DELETE' });
      setText((now) => (now.trim() ? `${now}\n${r.text}` : r.text));
      if (r.attachments?.length) tray.addReady(r.attachments);
      for (const id of r.skills || []) {
        const s = skillList.data?.skills.find((x) => x.id === id);
        if (s) addSkill(s);
      }
      if (r.web) setWeb(true);
      ref.current?.focus();
    } catch (e) {
      toastError(e);
    }
  };
  const sendNow = async (q: QueueItem) => {
    try {
      await api(`threads/${threadId}/queue/${q.id}`, { body: { mode: 'now' } });
    } catch (e) {
      toastError(e);
    }
  };
  // Kept while the Mac could not be reached: tried again when the network or the live line comes back,
  // and every few seconds meanwhile.
  useEffect(() => {
    if (!held.length) {
      sentHeld.current = false;
      return;
    }
    const h = held[0];
    let gone = false;
    // Always the newest send (an older one may still think a message is going), one try at a time.
    const again = () => {
      if (gone || sendingRef.current || heldTrying.current === h.id) return;
      heldTrying.current = h.id;
      void sendRef.current(h.text, undefined, { retry: true, heldOf: h }).finally(() => {
        if (heldTrying.current === h.id) heldTrying.current = null;
      });
    };
    const timer = window.setInterval(again, 15_000);
    // The one before it just went through: the Mac is there, so the next goes at once, in order.
    if (sentHeld.current) {
      sentHeld.current = false;
      window.setTimeout(again, 300);
    }
    window.addEventListener('online', again);
    const off = hub.onReady(again);
    return () => {
      gone = true;
      window.clearInterval(timer);
      window.removeEventListener('online', again);
      off();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [held[0]?.id, heldKick]);

  useImperativeHandle(control, () => ({
    resend: (prompt, skillIds, opts) => send(prompt, skillIds, opts),
    fill: (value) => {
      setText(value);
      requestAnimationFrame(() => {
        const el = ref.current;
        if (!el) return;
        el.focus();
        el.setSelectionRange(value.length, value.length);
      });
    },
    add: (value) => {
      const more = value.trim();
      if (!more) return;
      const now = ref.current?.value ?? text;
      const next = !now.trim() ? more : now.trimEnd().endsWith(more) ? now : `${now.trimEnd()}\n\n${more}`;
      setText(next);
      requestAnimationFrame(() => {
        const el = ref.current;
        if (!el) return;
        el.focus();
        el.setSelectionRange(next.length, next.length);
      });
    },
    attach: (files) => void attach(files),
  }));

  const stop = async () => {
    if (!onStop || stopping) return;
    setStopping(true);
    try {
      await onStop();
    } catch (e) {
      toastError(e);
      setStopping(false);
    }
  };
  // The spinner on Stop clears when the reply ends (or after a few seconds if it somehow does not).
  useEffect(() => {
    if (!stopping) return;
    if (!externalBusy) {
      setStopping(false);
      return;
    }
    const timer = setTimeout(() => setStopping(false), 5000);
    return () => clearTimeout(timer);
  }, [stopping, externalBusy]);

  // A request a click inside Sullam asked to send (askNow in lib/router.tsx), never one from the address alone.
  const sentOnce = useRef(false);
  useEffect(() => {
    if (autoSend && initial && !sentOnce.current && desks.data && models.data) {
      sentOnce.current = true;
      sendDone();
      send(initial);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoSend, initial, desks.data, models.data]);

  // Files dropped anywhere on the page join this message.
  const addFilesRef = useRef(attach);
  addFilesRef.current = attach;
  useEffect(() => {
    let depth = 0;
    const hasFiles = (e: DragEvent) => !!e.dataTransfer && Array.from(e.dataTransfer.types).includes('Files');
    const enter = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      depth++;
      setDrag(true);
    };
    const over = (e: DragEvent) => {
      if (hasFiles(e)) e.preventDefault();
    };
    const leave = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      depth = Math.max(0, depth - 1);
      if (!depth) setDrag(false);
    };
    const drop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth = 0;
      setDrag(false);
      void addFilesRef.current(Array.from(e.dataTransfer!.files));
      ref.current?.focus();
    };
    window.addEventListener('dragenter', enter);
    window.addEventListener('dragover', over);
    window.addEventListener('dragleave', leave);
    window.addEventListener('drop', drop);
    return () => {
      window.removeEventListener('dragenter', enter);
      window.removeEventListener('dragover', over);
      window.removeEventListener('dragleave', leave);
      window.removeEventListener('drop', drop);
    };
  }, []);

  // Pasted screenshots and files attach; very long text becomes an attachment; a lone link offers to be read.
  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const files = Array.from(e.clipboardData.files || []);
    if (files.length) {
      e.preventDefault();
      const stamp = new Date().toTimeString().slice(0, 8).replace(/:/g, '');
      void attach(files.map((f, i) => (/^image\.\w+$/i.test(f.name) ? new File([f], `${t('Screenshot', 'لقطة شاشة')} ${stamp}${i ? `-${i + 1}` : ''}.${f.type.split('/')[1] || 'png'}`, { type: f.type }) : f)));
      return;
    }
    const s = e.clipboardData.getData('text/plain');
    if (s.length > LIMITS.longPaste) {
      e.preventDefault();
      tray.addText(s);
      toast(t('Long text attached as “Pasted text”, so your message stays readable.', 'أُرفق النص الطويل باسم «نص ملصق» ليبقى سؤالك واضحًا.'));
      return;
    }
    if (URL_ONLY.test(s.trim())) setLinkHint(s.trim());
  };
  useEffect(() => {
    if (linkHint && !text.includes(linkHint)) setLinkHint(null);
  }, [text, linkHint]);

  // ---- "/" and "@" -------------------------------------------------------------------------------------
  const track = (el: HTMLTextAreaElement) => {
    const tr = el.selectionStart === el.selectionEnd ? triggerAt(el.value, el.selectionStart) : null;
    if (!tr || tr.start === dismissed.current) {
      if (!tr) dismissed.current = null;
      setTrig(null);
      return;
    }
    setTrig((cur) => {
      if (!cur || cur.kind !== tr.kind || cur.query !== tr.query) setSel(0);
      return tr;
    });
  };
  const onCaret = (e: SyntheticEvent<HTMLTextAreaElement>) => track(e.currentTarget);
  const skillHits = trig?.kind === 'skill' ? filterSkills(usable, trig.query, lang).slice(0, 8) : [];
  const mention = useMentionHits(trig?.kind === 'mention' ? trig.query : null);
  const mentionHits = mention.hits.filter((h) => h.kind !== 'desk' || (fixedDesk === undefined && myDesks.some((d) => d.id === h.id)));
  const menuLen = trig?.kind === 'skill' ? skillHits.length : trig?.kind === 'mention' ? mentionHits.length : 0;
  const menuOpen = !!trig && (trig.kind === 'skill' ? !!skillList.data : true);

  /** Replaces the "/query" or "@query" being typed with `insert`, and puts the caret after it. */
  const replaceToken = (insert: string) => {
    const el = ref.current;
    if (!trig || !el) return;
    const end = trig.start + 1 + trig.query.length;
    const next = text.slice(0, trig.start) + insert + text.slice(end);
    setText(next);
    keepDraft(next);
    setTrig(null);
    const caret = trig.start + insert.length;
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(caret, caret);
    });
  };
  const addSkill = (s: SkillView) => {
    setSkills((list) => {
      if (list.some((x) => x.id === s.id)) return list;
      if (list.length >= MAX_SKILLS) {
        toast(t(`Use at most ${MAX_SKILLS} skills in one message.`, `يمكن استخدام ${MAX_SKILLS} مهارات كحدّ أقصى في الرسالة.`), { tone: 'danger' });
        return list;
      }
      return [...list, s];
    });
    // A desk skill brings its desk along when the person works there and has not picked another.
    if (s.desk_id && fixedDesk === undefined && !deskId && myDesks.some((d) => d.id === s.desk_id)) save({ deskId: s.desk_id });
  };
  const pickSkill = (s: SkillView) => {
    replaceToken('');
    addSkill(s);
  };
  const pickMention = (h: SearchHit) => {
    if (h.kind === 'document') {
      replaceToken('');
      tray.addLibrary(h.id, h.title);
    } else if (h.kind === 'desk') {
      replaceToken('');
      save({ deskId: h.id });
    } else if (h.kind === 'record') replaceToken(`${h.title.match(REF)?.[0] || h.title} `);
    else replaceToken(`@${h.title} `);
  };
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    // While dictating, Enter keeps the words and stops listening; the next Enter sends. (Escape: dictation.tsx.)
    if (dict.active && e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void dict.finish();
      return;
    }
    if (menuOpen && trig) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        if (menuLen) setSel((n) => (n + (e.key === 'ArrowDown' ? 1 : menuLen - 1)) % menuLen);
        return;
      }
      if ((e.key === 'Enter' || e.key === 'Tab') && !e.shiftKey && !e.nativeEvent.isComposing) {
        if (menuLen) {
          e.preventDefault();
          if (trig.kind === 'skill') pickSkill(skillHits[Math.min(sel, menuLen - 1)]);
          else pickMention(mentionHits[Math.min(sel, menuLen - 1)]);
          return;
        }
        if (e.key === 'Tab') return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        dismissed.current = trig.start;
        setTrig(null);
        return;
      }
    }
    if (e.key === 'Backspace' && !text && skills.length) {
      setSkills((list) => list.slice(0, -1));
      return;
    }
    // Enter sends and Shift+Enter adds a line. A touch keyboard has no Shift+Enter, so there Enter
    // adds a line and the Send button sends. Cmd/Ctrl+Enter sends everywhere.
    if (e.key === 'Enter' && !e.nativeEvent.isComposing && (e.metaKey || e.ctrlKey || (!e.shiftKey && !touch))) {
      e.preventDefault();
      send();
      return;
    }
    // Cmd/Ctrl+U adds files, as in ChatGPT and Claude.
    if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'u') {
      e.preventDefault();
      if (room > 0) fileInput.current?.click();
    }
  };

  const shoot = async () => {
    try {
      const f = await captureScreen(`${t('Screenshot', 'لقطة شاشة')} ${new Date().toTimeString().slice(0, 8).replace(/:/g, '')}.png`);
      if (f) tray.addFiles([f]);
    } catch {
      /* the person cancelled the picker */
    }
  };

  const room = LIMITS.perMessage - tray.items.filter((i) => i.state !== 'error').length;
  const canShoot = typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getDisplayMedia;
  const touch = typeof window !== 'undefined' && !!window.matchMedia?.('(pointer: coarse)').matches;
  // The skills people use most come first in the "+" menu; "/" still finds all of them.
  const topSkills = [...usable].sort((x, y) => y.uses - x.uses).slice(0, 6);
  const workflowHref = `/routines${text.trim() ? `?describe=${encodeURIComponent(text.trim())}` : ''}`;
  const busy = sending || externalBusy;
  const pickFiles = (input: HTMLInputElement) => {
    const cls = nextClass.current;
    nextClass.current = undefined;
    void attach(Array.from(input.files || []), cls);
    input.value = '';
  };
  // While Sullam works here a message may still be sent: it waits on the server and joins the work at
  // its next step, or (with files or a skill) starts when the work ends.
  const canHold = !!threadId && externalBusy && !sending && (!!text.trim() || ready.length > 0 || skills.length > 0) && !pending;
  const canSend = ((!!text.trim() || ready.length > 0 || skills.length > 0) && !busy && !pending && !dict.active) || (canHold && !dict.active);
  // On a phone the empty box offers Talk where Send will be; Send comes back as soon as there is something to send.
  const talkPill = narrow && canTalk && !inQuick && voiceCfg.data?.enabled !== false && !calling && !canSend && !(externalBusy && onStop) && !busy;
  const placeholder =
    skills.length && !text
      ? skills[0].example
        ? t(`Add details, e.g. ${skills[0].example}`, `أضف التفاصيل، مثل ${skills[0].example}`)
        : t('Add details, or just send', 'أضف التفاصيل أو أرسل مباشرة')
      : ready.length && !text
        ? t('Say what you need, or just send for a summary', 'اكتب ما تحتاجه، أو أرسل للحصول على ملخص')
        : chatOnly
          ? t('Ask a question. Answers cite the Library and records.', 'اطرح سؤالًا. تستشهد الإجابات بالمكتبة والسجلات.')
          : ownPlaceholder
            ? ownPlaceholder
            : threadId
              ? // On a phone the reply box is a narrow pill, where the long hint would be cut off.
                narrow && compact
                ? t('Reply…', 'ردّ…')
                : t('Reply, or ask for the next step…', 'ردّ أو اطلب الخطوة التالية…')
              : // Home's box on a phone rests as the same narrow pill (Home.tsx).
                narrow && compact
                ? t('Ask anything', 'اسأل عن أي شيء')
                : t('Ask anything. Type / for skills, @ to mention', 'اسأل عن أي شيء. اكتب / للمهارات و@ للإشارة');
  // The compact box sits at the foot of a conversation (and of Home on a phone), so its menus open upwards;
  // Home's box on a computer sits near the top of the page, so they open downwards and never run off the screen.
  const popUp = !!compact;
  // On a phone the reply box rests as one pill (+, the field, the microphone, Talk or Send) while it is
  // empty and nothing is chosen for it; tapping into the field opens the full box (agent.css). A call that
  // could not start shows its reason in the box (CallBar), which needs the full box's width.
  const one = narrow && !!compact && !text && !calling && !(canTalk && !inQuick && inCall.problem) && !skills.length && !tray.items.length && !linkHint && !held.length && !queue?.length && !web && !(canBg && bg) && !chatOnly && !(fixedDesk === undefined && desk) && voice.state !== 'recording' && !dict.active;
  return (
    <div className={cx('ag-composer', compact && 'compact', one && 'one', chatOnly && 'ask', drag && 'dragging', voice.state === 'recording' && 'recording', dict.active && 'dictating')}>
      {canTalk && !inQuick && <CallBar />}
      {menuOpen && trig?.kind === 'skill' && <SkillMenu items={skillHits} sel={sel} setSel={setSel} onPick={pickSkill} up={popUp} query={trig.query} />}
      {menuOpen && trig?.kind === 'mention' && <MentionMenu hits={mentionHits} busy={mention.busy} sel={sel} setSel={setSel} onPick={pickMention} up={popUp} query={trig.query} />}
      {skills.length > 0 && (
        <div className="cm-skills">
          {skills.map((s) => (
            <span key={s.id} className="cm-skill" title={tx(s.description)}>
              <Icon name={s.icon} size={14} />
              <b dir="ltr">/{s.slug}</b>
              <span className="ellipsis">{tx(s.name)}</span>
              <button type="button" onClick={() => setSkills((list) => list.filter((x) => x.id !== s.id))} aria-label={t('Remove skill', 'إزالة المهارة')}>
                <Icon name="x" size={12} />
              </button>
            </span>
          ))}
        </div>
      )}
      {(tray.items.length > 0 || linkHint) && (
        <div className="att-tray">
          {tray.items.map((i) => (
            <TrayChip key={i.key} item={i} up={compact} onRemove={() => tray.remove(i.key)} onUpdate={(a) => tray.patch(i.key, { a })} />
          ))}
          {linkHint && (
            <div className="att-hint">
              <Icon name="link" size={14} />
              <span className="ellipsis grow" dir="ltr">
                {linkHint.replace(/^https?:\/\//i, '')}
              </span>
              <button
                type="button"
                className="btn sm"
                onClick={() => {
                  tray.addLink(linkHint);
                  setLinkHint(null);
                }}
              >
                <Icon name="book-open-text" />
                {t('Read this link', 'اقرأ هذا الرابط')}
              </button>
              <button type="button" className="btn icon sm ghost" onClick={() => setLinkHint(null)} aria-label={t('Dismiss', 'إغلاق')}>
                <Icon name="x" />
              </button>
            </div>
          )}
        </div>
      )}
      <textarea
        ref={ref}
        rows={1}
        value={text}
        dir="auto"
        onChange={(e) => {
          setText(e.target.value);
          keepDraft(e.target.value);
          track(e.target);
        }}
        onKeyDown={onKey}
        onKeyUp={(e) => !['ArrowDown', 'ArrowUp', 'Enter', 'Tab', 'Escape'].includes(e.key) && onCaret(e)}
        onClick={onCaret}
        onBlur={() => setTrig(null)}
        onFocus={warmUp}
        onPaste={onPaste}
        placeholder={placeholder}
        aria-label={t('Message', 'الرسالة')}
        enterKeyHint={touch ? 'enter' : 'send'}
        aria-expanded={menuOpen}
        aria-autocomplete="list"
      />
      {dict.active && <DictationMarks d={dict} el={ref.current} />}
      {threadId &&
        (queue || []).map((q) => (
          <div key={q.id} className={cx('ag-held', 'queued', q.mode)} role="status">
            <Icon name={q.mode === 'now' ? 'send' : q.mode === 'held' ? 'circle-pause' : 'clock'} size={14} />
            <span className="grow ellipsis" dir="auto">
              {q.mode === 'now'
                ? t(`Sending now: “${q.text}”`, `يُرسل الآن: «${q.text}»`)
                : q.mode === 'held'
                  ? t(`Not sent, because the work stopped${q.files ? ` (with ${q.files === 1 ? 'a file' : `${q.files} files`})` : ''}: “${q.text}”`, `لم تُرسل لأن العمل توقّف${q.files ? ` (مع ${q.files === 1 ? 'ملف' : `${q.files} ملفات`})` : ''}: «${q.text}»`)
                  : q.mode === 'steer'
                  ? waitsOnYou
                    ? t(`After your answer above: “${q.text}”`, `بعد إجابتك أعلاه: «${q.text}»`)
                    : t(`Sullam reads this at its next step: “${q.text}”`, `يقرؤها سُلّم في خطوته التالية: «${q.text}»`)
                  : t(`Sends when Sullam finishes${q.files ? ` (with ${q.files === 1 ? 'a file' : `${q.files} files`})` : ''}: “${q.text}”`, `يُرسل حين ينتهي سُلّم${q.files ? ` (مع ${q.files === 1 ? 'ملف' : `${q.files} ملفات`})` : ''}: «${q.text}»`)}
            </span>
            {q.mode !== 'now' && (
              <button type="button" className="btn sm ghost" onClick={() => void sendNow(q)}>
                {q.mode === 'held' ? t('Send now', 'أرسل الآن') : t('Stop and send now', 'أوقف وأرسل الآن')}
              </button>
            )}
            {q.mode !== 'now' && (
              <button type="button" className="btn icon sm ghost" aria-label={t('Take it back into the box', 'أعده إلى المربع')} onClick={() => void takeBack(q)}>
                <Icon name="x" size={13} />
              </button>
            )}
          </div>
        ))}
      {held.length > 0 && (
        <div className={cx('ag-held', 'offline')} role="status">
          <Icon name="unplug" size={14} />
          <span className="grow ellipsis" dir="auto">
            {held.length === 1
              ? t(`Not sent yet: your Mac cannot be reached. It goes as soon as it can: “${held[0].text}”`, `لم يُرسل بعد: لا يمكن الوصول إلى جهازك. يُرسل حالما يمكن: «${held[0].text}»`)
              : t(`${held.length} messages not sent yet: your Mac cannot be reached. They go in order as soon as it can, first “${held[0].text}”`, `${held.length} رسائل لم تُرسل بعد: لا يمكن الوصول إلى جهازك. تُرسل بالترتيب حالما يمكن، أولها «${held[0].text}»`)}
          </span>
          <button
            type="button"
            className="btn icon sm ghost"
            aria-label={held.length === 1 ? t('Do not send it; put it back in the box', 'لا ترسله؛ أعده إلى المربع') : t('Do not send them; put them back in the box', 'لا ترسلها؛ أعدها إلى المربع')}
            onClick={() => {
              const words = held.map((h) => h.text).join('\n');
              setText((now) => (now.trim() ? `${now}\n${words}` : words));
              setHeld(() => []);
            }}
          >
            <Icon name="x" size={13} />
          </button>
        </div>
      )}
      {voice.state === 'recording' ? (
        <RecordingBar secs={voice.secs} level={voice.level} onStop={voice.stop} onCancel={voice.cancel} />
      ) : dict.active ? (
        <DictationBar d={dict} />
      ) : (
        <div className="ag-composer-bar">
          <PlusMenu
            up={popUp}
            full={room <= 0}
            touch={touch}
            canShoot={canShoot}
            skills={topSkills}
            desks={fixedDesk === undefined ? myDesks : null}
            deskId={deskId}
            canRunDesk={fixedDesk !== undefined || myDesks.length > 0}
            background={canBg && !chatOnly ? bg : null}
            onBackground={setBg}
            web={web}
            onWeb={setWeb}
            onFiles={() => ((nextClass.current = undefined), fileInput.current?.click())}
            sensitive={sensitive}
            onSensitive={(c) => ((nextClass.current = c), fileInput.current?.click())}
            onPhoto={() => photoInput.current?.click()}
            onLibrary={() => setDialog('library')}
            onVoice={voice.start}
            onSkill={(id) => {
              const s = usable.find((x) => x.id === id);
              if (s) addSkill(s);
              ref.current?.focus();
            }}
            onDesk={(id) => save({ deskId: id })}
            onLink={() => setDialog('link')}
            onShot={shoot}
            onTask={() => setDialog('task')}
            onWorkflow={() => navigate(workflowHref)}
          />
          <input ref={fileInput} type="file" multiple accept={ACCEPT} hidden onChange={(e) => pickFiles(e.target)} />
          <input ref={photoInput} type="file" accept="image/*" capture="environment" hidden onChange={(e) => pickFiles(e.target)} />
          {web && (
            <span className="ag-desk" title={t('Sullam searches the web before it answers this message.', 'يبحث سُلّم في الويب قبل أن يجيب عن هذه الرسالة.')}>
              <Icon name="globe" size={14} />
              <span className="ellipsis">{t('Web', 'الويب')}</span>
              <button type="button" onClick={() => setWeb(false)} aria-label={t('Do not search the web first', 'لا تبحث في الويب أولًا')}>
                <Icon name="x" size={12} />
              </button>
            </span>
          )}
          {canBg && bg && (
            <span className="ag-desk" title={t('Sullam works on this by itself and tells you when it is done. It is listed under Tasks.', 'يعمل سُلّم على هذا وحده ويخبرك حين ينتهي. تجدها تحت المهام.')}>
              <Icon name="bot" size={14} />
              <span className="ellipsis">{t('In the background', 'في الخلفية')}</span>
              <button type="button" onClick={() => setBg(false)} aria-label={t('Answer here instead', 'أجب هنا بدلًا من ذلك')}>
                <Icon name="x" size={12} />
              </button>
            </span>
          )}
          {fixedDesk === undefined && desk && (
            <span className="ag-desk" title={t('This work belongs to this desk. Change it from +.', 'يتبع هذا العمل لهذا المكتب. غيّره من +.')}>
              <Icon name="briefcase-business" size={14} />
              <span className="ellipsis">{tx(desk.name)}</span>
              <button type="button" onClick={() => save({ deskId: null })} aria-label={t('Work without a desk', 'العمل دون مكتب')}>
                <Icon name="x" size={12} />
              </button>
            </span>
          )}
          <span className="grow" />
          {models.data && (
            <ModelPicker
              aliases={aliases}
              picker={!!models.data.picker}
              personal={!!models.data.personal}
              current={alias}
              effort={effort}
              quick={quick ? { on: fast, alias: quick.alias, onChange: (on) => save({ speed: on ? 'quick' : 'think' }) } : null}
              onAlias={(id) => save({ aliasId: id, speed: 'think' })}
              onEffort={(e) => alias && save({ efforts: { ...prefs.efforts, [alias.id]: e }, speed: 'think' })}
              up={popUp}
            />
          )}
          <button
            type="button"
            className="ag-mic"
            // The box keeps its caret, so the words go where the person was typing.
            onMouseDown={(e) => e.preventDefault()}
            onClick={dictate}
            disabled={calling}
            aria-label={t('Dictate', 'إملاء')}
            title={calling ? t('You are in a call: just talk', 'أنت في مكالمة: تحدّث فحسب') : t('Dictate: speak instead of typing', 'الإملاء: تحدّث بدل الكتابة')}
          >
            <Icon name="mic" size={17} />
          </button>
          {canTalk && voiceCfg.data?.enabled !== false && !talkPill && !(narrow && !calling) && (
            <button
              type="button"
              className={cx('ag-mic ag-talk', calling && 'on')}
              onClick={talkNow}
              aria-pressed={calling}
              aria-label={calling ? t('Show the call', 'عرض المكالمة') : t('Talk to Sullam', 'تحدّث مع سُلّم')}
              title={calling ? t('Show the call', 'عرض المكالمة') : t('Talk: a spoken conversation with Sullam', 'تحدّث: محادثة صوتية مع سُلّم')}
            >
              <Icon name="audio-lines" size={17} />
            </button>
          )}
          {talkPill ? (
            <button type="button" className="btn primary ag-talk-pill" onClick={talkNow} aria-label={t('Talk to Sullam', 'تحدّث مع سُلّم')}>
              <Icon name="audio-lines" size={17} />
              {t('Talk', 'تحدّث')}
            </button>
          ) : externalBusy && onStop && !sending && !text.trim() ? (
            <button type="button" className="btn primary icon ag-send ag-stop" onClick={stop} disabled={stopping} aria-label={t('Stop', 'إيقاف')} title={t('Stop this reply', 'إيقاف هذا الرد')}>
              {stopping ? <Spinner /> : <span className="ag-stop-sq" aria-hidden />}
            </button>
          ) : (
            <button
              type="button"
              className="btn primary icon ag-send"
              onClick={() => send()}
              disabled={!canSend}
              aria-label={t('Send', 'إرسال')}
              title={pending ? t('Waiting for attachments to finish', 'بانتظار اكتمال المرفقات') : canSend ? t('Send', 'إرسال') : t('Write a message first', 'اكتب رسالة أولًا')}
            >
              {busy && !canHold ? <Spinner /> : <Icon name="arrow-up" />}
            </button>
          )}
        </div>
      )}
      {drag && (
        <div className="att-drop" aria-hidden>
          <div className="att-drop-box">
            <span className="att-drop-ico">
              <Icon name="paperclip" size={24} />
            </span>
            <b>{t('Drop to attach', 'أفلت للإرفاق')}</b>
            <span className="small muted">{t(`PDF, Word, Excel, PowerPoint, email, audio, web pages, text and images · up to ${LIMITS.fileMb} MB each`, `PDF وWord وExcel وPowerPoint والبريد والصوت وصفحات الويب والنصوص والصور · حتى ${LIMITS.fileMb} م.ب لكل ملف`)}</span>
          </div>
        </div>
      )}
      <LinkDialog open={dialog === 'link'} onClose={() => setDialog(null)} onAdd={tray.addLink} />
      <LibraryPicker open={dialog === 'library'} onClose={() => setDialog(null)} room={Math.max(0, room)} onPick={(docs) => docs.forEach((d) => tray.addLibrary(d.id, lang === 'ar' ? d.title_ar || d.title : d.title))} />
      <TaskDialog open={dialog === 'task'} onClose={() => setDialog(null)} />
    </div>
  );
}

/** The attachments waiting to go with the next message. Files upload one by one so each shows its own progress and error. */
const SENSITIVE_RANK: Record<DataClass, number> = { public: 0, internal: 1, confidential: 2, secret: 3 };

/** `thread`: the conversation the files go into; each is read at no lower a class than it. */
function useTray(thread: () => string | null) {
  const { t } = useI18n();
  const [items, setItems] = useState<TrayItem[]>([]);
  const live = useRef(items);
  live.current = items;
  const xhrs = useRef(new Map<string, XMLHttpRequest>());

  const patch = (key: string, p: Partial<TrayItem>) => setItems((list) => list.map((i) => (i.key === key ? { ...i, ...p } : i)));
  const room = () => LIMITS.perMessage - live.current.filter((i) => i.state !== 'error').length;
  const full = () => toast(t(`Attach at most ${LIMITS.perMessage} things to one message.`, `يمكن إرفاق ${LIMITS.perMessage} عناصر كحدّ أقصى في الرسالة الواحدة.`), { tone: 'danger' });

  const upload = (key: string, file: File, cls?: DataClass) => {
    patch(key, { state: 'uploading', progress: 0, error: undefined, retry: undefined });
    const xhr = new XMLHttpRequest();
    xhrs.current.set(key, xhr);
    const fail = (msg: string) => patch(key, { state: 'error', error: msg, retry: () => upload(key, file, cls) });
    xhr.upload.onprogress = (e) => e.lengthComputable && patch(key, { progress: e.loaded / e.total });
    xhr.upload.onload = () => patch(key, { state: 'reading', progress: 1 });
    xhr.onload = () => {
      xhrs.current.delete(key);
      let d: any = null;
      try {
        d = JSON.parse(xhr.responseText);
      } catch {
        /* not JSON */
      }
      if (xhr.status < 300 && d?.attachment) patch(key, { state: 'ready', a: d.attachment as AttachmentBrief });
      // The server's own words, in Arabic too when it gave them (a file over the limit, say).
      else fail(d?.error ? errorText(new ApiError(d.error, xhr.status, d)) : xhr.statusText || t('The upload failed.', 'تعذّر الرفع.'));
    };
    xhr.onerror = () => {
      xhrs.current.delete(key);
      fail(t('The connection dropped. Try again.', 'انقطع الاتصال. حاول مرة أخرى.'));
    };
    xhr.open('POST', '/api/attachments');
    const fd = new FormData();
    fd.append('file', file, file.name);
    if (cls) fd.append('classification', cls);
    const t0 = thread();
    if (t0) fd.append('threadId', t0);
    xhr.send(fd);
  };

  const addFiles = (files: File[], cls?: DataClass) => {
    if (!files.length) return;
    let left = room();
    const add: TrayItem[] = [];
    const start: [string, File][] = [];
    for (const f of files) {
      if (left <= 0) {
        full();
        break;
      }
      const key = nextKey();
      const thumb = /^image\/(png|jpe?g|gif|webp)$/.test(f.type) ? URL.createObjectURL(f) : undefined;
      if (f.size > LIMITS.fileMb * 1024 * 1024) {
        add.push({ key, name: f.name, source: 'file', state: 'error', error: t(`Larger than ${LIMITS.fileMb} MB. Share a smaller copy or the part you need.`, `أكبر من ${LIMITS.fileMb} م.ب. شارك نسخة أصغر أو الجزء الذي تحتاجه.`) });
        if (thumb) URL.revokeObjectURL(thumb);
        continue;
      }
      if (!f.size) {
        add.push({ key, name: f.name, source: 'file', state: 'error', error: t('This file is empty.', 'هذا الملف فارغ.') });
        continue;
      }
      add.push({ key, name: f.name, source: 'file', state: 'uploading', progress: 0, thumb });
      start.push([key, f]);
      left--;
    }
    setItems((list) => [...list, ...add]);
    start.forEach(([k, f]) => upload(k, f, cls));
  };

  /** Links, pasted text and Library documents: one request each, read on the server. */
  const addVia = (name: string, source: TrayItem['source'], path: string, body: any) => {
    if (room() <= 0) return full();
    const key = nextKey();
    const run = async () => {
      patch(key, { state: 'reading', error: undefined, retry: undefined });
      try {
        const r = await api<{ attachment: AttachmentBrief }>(path, { body });
        patch(key, { state: 'ready', a: r.attachment, name: r.attachment.name });
      } catch (e) {
        patch(key, { state: 'error', error: errorText(e), retry: run });
      }
    };
    setItems((list) => [...list, { key, name, source, state: 'reading' }]);
    run();
  };
  const addLink = (url: string) => addVia(url.replace(/^https?:\/\//i, '').replace(/\/$/, ''), 'link', 'attachments/link', { url });
  const addText = (text: string, name?: string) => addVia(name || t('Pasted text', 'نص ملصق'), 'text', 'attachments/text', { text, name });
  const addLibrary = (docId: string, title: string) => addVia(title, 'library', 'attachments/library', { docId });

  const drop = (i: TrayItem) => {
    if (i.thumb) URL.revokeObjectURL(i.thumb);
  };
  const remove = (key: string) => {
    const i = live.current.find((x) => x.key === key);
    if (!i) return;
    xhrs.current.get(key)?.abort();
    xhrs.current.delete(key);
    drop(i);
    if (i.a) api(`attachments/${i.a.id}`, { method: 'DELETE' }).catch(() => {});
    setItems((list) => list.filter((x) => x.key !== key));
  };
  const clear = () => {
    live.current.forEach(drop);
    setItems([]);
  };
  /** Already on the server (a waiting message taken back): shown ready, nothing sent again. */
  const addReady = (list: AttachmentBrief[]) => {
    const add: TrayItem[] = list.slice(0, Math.max(0, room())).map((a) => ({ key: nextKey(), name: a.name, source: a.kind, state: 'ready', a }));
    if (add.length < list.length) full();
    if (add.length) setItems((l) => [...l, ...add]);
  };
  useEffect(() => () => live.current.forEach(drop), []);

  return { items, patch, addFiles, addLink, addText, addLibrary, addReady, remove, clear };
}
