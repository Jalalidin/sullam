// One conversation: messages, the work behind each answer (one quiet line: the step in hand while
// it runs, "Worked for 12s · 6 steps" afterwards), approvals and questions as cards, and cited sources.
import { errorText } from '../../lib/errors.ts';
import { Fragment, memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode, type RefObject } from 'react';
import { api, ApiError, useApi, useEvents, useOnReconnect } from '../../lib/api.ts';
import { useI18n, isArabic, textLang } from '../../lib/i18n.tsx';
import { firstWords, takeJustSent } from '../../lib/speed.ts';
import { LiveText } from './live-text.ts';
import { Link, navigate } from '../../lib/router.tsx';
import { useSession } from '../../lib/session.tsx';
import { KeptCommands } from './KeptCommands.tsx';
import type { AttachmentBrief, Citation } from '../../lib/types.ts';
import { readWhen, sourceEntries } from '../../lib/sources.ts';
import { SelectionAsk, quoted } from '../../agent/SelectionAsk.tsx';
import { openJob, useOpenJob, openDock, closeDock, useDock, setDockThread, releaseDockThread, setSideOpen, askKey, showAsksInChat } from '../../shell/panel.ts';
import { useWorkMode } from '../../shell/workMode.ts';
import { scrollBehavior, useNarrow } from '../../lib/viewport.ts';
import { CallButton } from '../../voice/CallButton.tsx';
import { cx, Icon, Empty, Loading, Markdown, CopyButton, ShareButton, Badge, Spinner, Elapsed, Dropdown, Seg, toast, confirmDialog, type MenuItem, toastError } from '../../ui/index.tsx';
import { Composer, type ComposerHandle, type QueueItem, type ThreadMode } from '../../agent/Composer.tsx';
import { effortLabel, type AliasOpt, type Effort } from '../../agent/composer-menus.tsx';
import { useJob, isActive, stopJob, type Approval, type JobBrief, type Question } from '../../agent/useJob.ts';
import { useActLevel } from '../../agent/useActLevel.ts';
import { ApprovalCard, AssumedAnswer, PlanList, QuestionCard, StepLog, TurnOutcomes, openCitations, useStepText, jobStatusLabel, type TurnOutcome } from '../../agent/parts.tsx';
import { MadeFiles, MessageAttachments } from '../../agent/attachments.tsx';
import { ConnectModel, nameList, stillChecking } from '../../shell/ConnectModel.tsx';
import { forSpeech } from '../../voice/speech.ts';
import { MoveToProject, projectsChanged, useProjects } from '../../shell/Projects.tsx';
import { archiveChat, deleteChat, importedLabel } from '../../shell/chats.tsx';
import { NoticeCards, type Notice } from '../../agent/NoticeCards.tsx';

interface Message {
  id: string;
  seq: number;
  role: 'user' | 'assistant';
  content: string;
  job_id: string | null;
  citations: (Citation & { n: number })[] | null;
  model: { id?: string; name: string; model: string; kind: string; reason?: string } | null;
  attachments?: AttachmentBrief[] | null;
  meta?: {
    skills?: { id: string; slug: string; name: { en: string; ar: string }; icon: string }[];
    effort?: string;
    /** The work stopped at its step limit. */
    limit?: boolean;
    /** In Chat, the request needs Work: the answer offers to continue there (round 18). */
    offerWork?: boolean;
    /** Thumbs up or down from the person, with what they said should be different. */
    rating?: { v: 'up' | 'down'; note?: string };
    /** This message replaced an earlier one: the archived copy that keeps the conversation as it was. */
    edited?: { earlier: string | null };
    /** The same question asked again of another AI plan. */
    secondOpinion?: { aliasId: string; name: string };
    /** Said out loud in a call (server/voice/call.ts). */
    voice?: boolean;
    /** Sent while Sullam was working, and added to that work at its next step. */
    steer?: boolean;
    /** Questions the person might ask next (stage 7C); empty when none came. */
    next?: string[];
    /** What shaped the answer (stage 7D, server/agent/harness.ts shapedBy); sent to the owner only. */
    used?: Shaped;
    /** Work an agent did on its own, posted into its conversation (server/resident/agent-chat.ts). */
    run?: RunMeta;
    /** An agent's first words in its own conversation. */
    greeting?: boolean;
  } | null;
  created_at: string;
}
type Job = JobBrief & { steps: number; live: boolean; /** Answer text written so far, sent when the page loads mid-answer. */ partial?: string; /** The model turn that text belongs to. */ partialTurn?: number; /** What the model has thought so far, likewise. */ thought?: string; /** What the turn left running: an assistant made without asking, a mission. */ outcomes?: TurnOutcome[] };
/** chat: an ordinary conversation. branch: a copy that continues on its own. side: a chat about another conversation. task: handed to the agent. */
type ThreadKind = 'chat' | 'branch' | 'side' | 'task' | 'meeting' | 'agent' | 'agent_chat';
/** A run an agent did on its own: what started it, where the work itself is, and how it ended. */
interface RunMeta {
  ticket: string;
  thread: string | null;
  title: string;
  source: 'goal' | 'watch' | 'phone' | 'manual' | 'long';
  status?: string;
  note?: { en: string; ar: string } | null;
  /** Tried again or set aside: it asks for nothing more. */
  settled?: boolean;
}
/**
 * An agent's own page (pages/agent) shows its conversation here, with its own top bar in place of the
 * conversation's, its name in the message box, and nothing opening beside the chat by itself.
 */
export interface AgentSlot {
  head: ReactNode;
  placeholder: string;
  note: ReactNode;
}
interface ThreadData {
  thread: { id: string; title: string; desk_id: string | null; pinned: number; user_id: string; kind: ThreadKind; parent_id: string | null; branch_seq: number | null; /** Set on a copy kept from before an edit. */ version_of?: string | null; /** The project it sits in (server/projects). */ project_id: string | null; /** Brought in from another assistant's export, or a branch of such a conversation. */ imported_from?: string | null; /** Chat or Work (round 18); Work for conversations from before. */ mode?: ThreadMode };
  /** The conversation this one was branched from, or is a side chat of. */
  parent?: { id: string; title: string; kind: ThreadKind } | null;
  sides?: { id: string }[];
  messages: Message[];
  jobs: Job[];
  approvals: Approval[];
  questions: Question[];
  /** Messages sent while Sullam was working, waiting for its next step or its answer (server/agent/queue.ts). */
  queue?: QueueItem[];
  /** What this conversation read from outside (server/agent/outside.ts): Sullam asks more here. */
  outside?: string[];
  /** A long conversation comes a page at a time: the first message's place here, and whether earlier ones exist. */
  from?: number | null;
  more?: boolean;
  /** The request that opened the conversation, when it is on an earlier page. */
  firstAsk?: string | null;
}
interface Shaped {
  skills?: { id?: string; slug: string; name: { en: string; ar?: string } }[];
  notes?: number;
  recalled?: string[];
  chats?: { id: string; title: string }[];
  searched?: boolean;
}

/** One exchange: a message, the work it started and the answer. */
interface Block {
  user?: Message;
  job?: Job;
  answer?: Message;
}

const NONE: never[] = [];
// While an answer is still being written its sources are not known yet, so every [n] shows as a
// chip; the finished message then keeps the ones that exist. This stops lines re-wrapping at the end.
const LIVE_CITES = 99;

// ---- the answer being written ------------------------------------------------------------------------
// Pieces collect in LiveText (live-text.ts) and reach the screen at most once per frame; only the answer
// being written listens (by job id), so the rest of the page stays still.
const noSub = () => () => {};
function useLiveText(live: LiveText, jobId: string | null | undefined) {
  const subscribe = useCallback((fn: () => void) => (jobId ? live.subscribe(jobId, fn) : noSub()), [live, jobId]);
  return useSyncExternalStore(subscribe, () => (jobId ? live.get(jobId) : ''));
}

/** The last sentence the model is thinking, while it thinks; empty once it writes or when it shows none. */
function useLiveThought(live: LiveText, jobId: string | null | undefined) {
  const subscribe = useCallback((fn: () => void) => (jobId ? live.subscribe(jobId, fn) : noSub()), [live, jobId]);
  return useSyncExternalStore(subscribe, () => {
    if (!jobId) return '';
    const all = live.thought(jobId).replace(/\s+/g, ' ').trim();
    if (!all) return '';
    const parts = all.split(/(?<=[.!?؟])\s+/);
    const last = parts.length > 1 && parts[parts.length - 1].length < 20 ? parts[parts.length - 2] : parts[parts.length - 1];
    return last.length > 140 ? `…${last.slice(-140)}` : last;
  });
}

/** Whether the answer of this job has started to arrive. Re-renders only when that changes. */
function useLiveStarted(live: LiveText, jobId: string | null | undefined) {
  const subscribe = useCallback((fn: () => void) => (jobId ? live.subscribe(jobId, fn) : noSub()), [live, jobId]);
  // A short remark before a tool call is not the answer yet, so the steps stay until real text builds up.
  return useSyncExternalStore(subscribe, () => (jobId ? live.get(jobId).trim().length >= 60 : false));
}

// ---- loading the conversation ------------------------------------------------------------------------
/** Reuses the rows already on screen wherever the server sent the same thing again, so they do not re-render. */
function keep<T extends { id: string }>(prev: T[] | undefined, next: T[]): T[] {
  if (!prev) return next;
  const by = new Map(prev.map((x) => [x.id, x]));
  let same = prev.length === next.length;
  const out = next.map((x, i) => {
    const p = by.get(x.id);
    const row = p && JSON.stringify(p) === JSON.stringify(x) ? p : x;
    if (row !== prev[i]) same = false;
    return row;
  });
  return same ? prev : out;
}
const same = <T,>(a: T, b: T): T => (JSON.stringify(a) === JSON.stringify(b) ? a : b);
const merge = (prev: ThreadData | undefined, next: ThreadData): ThreadData => ({
  thread: prev && JSON.stringify(prev.thread) === JSON.stringify(next.thread) ? prev.thread : next.thread,
  parent: prev ? same(prev.parent, next.parent) : next.parent,
  sides: prev ? same(prev.sides, next.sides) : next.sides,
  messages: keep(prev?.messages, next.messages),
  jobs: keep(prev?.jobs, next.jobs),
  approvals: keep(prev?.approvals, next.approvals),
  questions: keep(prev?.questions, next.questions),
  queue: prev ? same(prev.queue, next.queue) : next.queue,
  outside: prev ? same(prev.outside, next.outside) : next.outside,
  from: next.from,
  more: next.more,
  firstAsk: next.firstAsk,
});

/**
 * Like useApi, but keeps the HTTP status of a failure (0 when the server was not reached). The answer
 * being written is seeded with what the server had written of it, and pieces that waited for the load
 * go on top once it is in (`live.settle`).
 */
function useThread(id: string, live: LiveText, onPartial?: (jobId: string) => void, onThought?: (jobId: string, text: string) => void) {
  const [data, setData] = useState<ThreadData>();
  const [error, setError] = useState<{ status: number; text: string }>();
  const [loading, setLoading] = useState(true);
  const seq = useRef(0);
  // Where the page shown starts: later loads ask for everything from there, so a message never drops out
  // between an earlier page and the newest one. null until the first load says.
  const from = useRef<number | null>(null);
  const onPartialRef = useRef(onPartial);
  onPartialRef.current = onPartial;
  const onThoughtRef = useRef(onThought);
  onThoughtRef.current = onThought;
  const reload = useCallback(
    async (silent = false, before?: number) => {
      const my = ++seq.current;
      if (!silent) setLoading(true);
      try {
        const q = before != null ? `?before=${before}` : from.current != null ? `?from=${from.current}` : '';
        const d = await api<ThreadData>(`threads/${id}${q}`);
        if (my !== seq.current) return;
        if (d.from != null) from.current = d.from;
        for (const j of d.jobs) {
          if (j.live) live.seed(j.id, j.partial || '', j.partialTurn);
          if (j.partial) onPartialRef.current?.(j.id);
          if (j.thought) onThoughtRef.current?.(j.id, j.thought);
          delete j.partial; // it changes on every load and is not part of the row
          delete j.partialTurn;
          delete j.thought;
        }
        live.settle();
        setData((prev) => merge(prev, d));
        setError(undefined);
      } catch (e) {
        if (my === seq.current) {
          live.settle(false);
          setError({ status: e instanceof ApiError ? e.status : 0, text: errorText(e) });
        }
      } finally {
        if (my === seq.current) setLoading(false);
      }
    },
    [id, live],
  );
  useEffect(() => {
    from.current = null;
    reload();
  }, [reload]);
  // Pieces of the answer were missed (a dropped line, a page opened mid-answer): load it all again, quietly.
  useEffect(() => {
    live.onGap = () => void reload(true);
    return () => {
      live.onGap = null;
    };
  }, [live, reload]);
  /** The page before the one shown (the reload asks from further back, so the two join without a gap). */
  const loadEarlier = useCallback(() => (from.current != null ? reload(true, from.current) : Promise.resolve()), [reload]);
  /** The whole conversation on screen, for printing it. */
  const loadAll = useCallback(() => {
    from.current = 0;
    return reload(true);
  }, [reload]);
  return { data, error, loading, reload, setData, loadEarlier, loadAll };
}

const byJob = <T extends { job_id: string }>(rows: T[] | undefined) => {
  const map = new Map<string, T[]>();
  for (const r of rows || []) map.set(r.job_id, [...(map.get(r.job_id) || []), r]);
  return map;
};

/** `variant="side"` is a side chat inside the right-hand panel: no top bar, a narrow column, nothing that opens the panel. */
export function ChatPage({ id, variant = 'page', agent }: { id: string; variant?: 'page' | 'side'; agent?: AgentSlot }) {
  const side = variant === 'side';
  const { t, tx, lang } = useI18n();
  const { me } = useSession();
  // The desktop app's Chat tab (shell/workMode.ts): every message from it is answered only.
  const chatTab = useWorkMode() === 'chat';
  const [live] = useState(() => new LiveText());
  const { data, error, loading, reload, setData, loadEarlier, loadAll } = useThread(
    id,
    live,
    (jobId) => firstWords(jobId),
    (jobId, text) => !live.thought(jobId) && live.think(jobId, text),
  );
  // The message just sent, shown at once until Sullam's own copy of it arrives.
  const [sending, setSending] = useState<string | null>(null);
  // A new conversation: what was sent from Home shows while the page loads.
  const [opening] = useState(() => takeJustSent(id));
  const desks = useApi<{ desks: { id: string; name: any }[] }>('desks');
  // The project's name for the header; only asked for when the chat is in one.
  const projects = useProjects({ enabled: !side && !!data?.thread.project_id });
  useEffect(() => () => live.dispose(), [live]);
  const composer = useRef<ComposerHandle>(null);
  // On a phone the title is a pill in the floating bar; tapping it opens the conversation's options.
  const moreBtn = useRef<HTMLButtonElement>(null);
  const [renaming, setRenaming] = useState(false);
  const [moving, setMoving] = useState(false);
  const openId = useOpenJob();
  const dock = useDock();
  const narrow = useNarrow();
  // The conversation on screen is the one the panel's Side chat and Files tabs are about.
  useEffect(() => {
    if (side) return;
    setDockThread(id);
    return () => {
      setTimeout(() => releaseDockThread(id), 0);
    };
  }, [id, side]);
  const refresh = useCallback(() => {
    reload(true);
  }, [reload]);
  useOnReconnect(refresh);
  // What the agent noticed in the person's messages (a meeting, a reminder, a routine), by the answer it follows.
  const notices = useApi<{ notices: Notice[] }>(side ? null : `resident/notices?thread=${id}`, [id]);
  const noticesByJob = useMemo(() => {
    const m = new Map<string, Notice[]>();
    for (const n of notices.data?.notices || []) if (n.job_id) m.set(n.job_id, [...(m.get(n.job_id) || []), n]);
    return m;
  }, [notices.data]);

  // Renamed, pinned or moved from the list beside it (shell/History.tsx): the page shows it at once.
  useEffect(() => {
    window.addEventListener('sullam:threads', refresh);
    return () => window.removeEventListener('sullam:threads', refresh);
  }, [refresh]);
  // An agent's runs work in conversations of their own: their progress is followed by job.
  const runJobs = useMemo(() => (data?.messages || []).filter((m) => m.meta?.run && m.job_id && !m.content).map((m) => `job:${m.job_id}`), [data?.messages]);
  useEvents([`thread:${id}`, ...runJobs], (ev) => {
    if (ev.type === 'message.updated') {
      setData((d) => (d ? { ...d, messages: d.messages.map((m) => (m.id === ev.data.id ? ev.data : m)) } : d));
      refresh();
    } else if (ev.type === 'message.removed') {
      setData((d) => (d ? { ...d, messages: d.messages.filter((m) => m.id !== ev.data.id) } : d));
    } else if (ev.type === 'message.added') {
      setData((d) => (d && !d.messages.some((m) => m.id === ev.data.id) ? { ...d, messages: [...d.messages, ev.data] } : d));
      if (ev.data.role === 'user') setSending(null);
      if (ev.data.role === 'assistant' && ev.data.job_id) live.clear(ev.data.job_id);
      refresh();
    } else if (ev.type === 'message.turn') {
      // Text written before a tool call was a working note: it leaves the answer area (clear).
      live.turn(ev.data.jobId, ev.data.turn, ev.data.clear);
    }
    else if (ev.type === 'message.delta') {
      live.push(ev.data.jobId, ev.data.delta, ev.data.at, ev.data.turn);
      firstWords(ev.data.jobId);
    }
    else if (ev.type === 'message.thinking') live.think(ev.data.jobId, ev.data.delta);
    else if (ev.type === 'job.updated') setData((d) => (d ? { ...d, jobs: d.jobs.some((j) => j.id === ev.data.id) ? d.jobs.map((j) => (j.id === ev.data.id ? { ...j, ...ev.data } : j)) : [...d.jobs, { ...ev.data, steps: 0, live: true }] } : d));
    // Added to the live line just now: what came before is read once.
    else if (ev.type.startsWith('approval.') || ev.type.startsWith('question.') || ev.type === 'subscribed') refresh();
    else if (ev.type === 'notice.changed') notices.reload(true);
    else if (ev.type === 'message.next') setData((d) => (d ? { ...d, messages: d.messages.map((m) => (m.id === ev.data.id ? { ...m, meta: { ...(m.meta || {}), next: ev.data.next } } : m)) } : d));
    else if (ev.type === 'message.rated') setData((d) => (d ? { ...d, messages: d.messages.map((m) => (m.id === ev.data.id ? { ...m, meta: { ...(m.meta || {}), rating: ev.data.rating || undefined } } : m)) } : d));
    // Messages waiting while Sullam works: the list as it is now.
    else if (ev.type === 'thread.queue') setData((d) => (d ? { ...d, queue: ev.data.items } : d));
    // A title Sullam wrote after the first answer.
    else if (ev.type === 'thread.renamed') setData((d) => (d ? { ...d, thread: { ...d.thread, title: ev.data.title } } : d));
  });

  // Follow the newest content while the person is at the bottom. Once they scroll up to read, leave
  // the view where it is and offer "Jump to latest" instead.
  const scroller = useRef<HTMLDivElement>(null);
  const column = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const lastTop = useRef(0);
  const [away, setAway] = useState(false);
  const onScroll = () => {
    const el = scroller.current;
    if (!el) return;
    const top = el.scrollTop;
    const gap = el.scrollHeight - top - el.clientHeight;
    if (top < lastTop.current - 1 && gap > 2) pinned.current = false;
    else if (gap < 24) pinned.current = true;
    lastTop.current = top;
    setAway(gap > 160);
  };
  const toBottom = useCallback((smooth = false) => {
    pinned.current = true;
    const el = scroller.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior: smooth ? scrollBehavior() : 'instant' });
  }, []);
  const ready = !!data;
  // A meeting's conversation opens on the meeting page, beside its transcript.
  const meeting = !side && data?.thread.kind === 'meeting';
  useEffect(() => {
    if (meeting) navigate(`/meeting/${id}`, { replace: true });
  }, [meeting, id]);
  // An agent's own conversation opens on the assistant's page, with its details beside it.
  const agentsOwn = !side && !agent && data?.thread.kind === 'agent_chat';
  useEffect(() => {
    if (agentsOwn) navigate(`/agent?thread=${id}`, { replace: true });
  }, [agentsOwn, id]);
  useEffect(() => {
    const el = scroller.current;
    const inner = column.current;
    if (!el || !inner) return;
    // Runs when the content or the viewport changes size (new tokens, images, a taller composer).
    const follow = () => {
      if (pinned.current) el.scrollTop = el.scrollHeight;
      else setAway(el.scrollHeight - el.scrollTop - el.clientHeight > 160);
    };
    follow();
    const ro = new ResizeObserver(follow);
    ro.observe(el);
    ro.observe(inner);
    return () => ro.disconnect();
  }, [ready]);

  // Earlier messages were put in above: the same ones stay under the eye (EarlierMessages).
  const keepFromBottom = useRef<number | null>(null);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (keepFromBottom.current == null || !el) return;
    el.scrollTop = el.scrollHeight - keepFromBottom.current;
    keepFromBottom.current = null;
  }, [data?.from]);
  const jobs = useMemo(() => new Map((data?.jobs || []).map((j) => [j.id, j])), [data?.jobs]);
  const approvals = useMemo(() => byJob(data?.approvals), [data?.approvals]);
  const questions = useMemo(() => byJob(data?.questions), [data?.questions]);
  // Group: each user message, then the work and answer for its job.
  const blocks = useMemo(() => {
    const out: Block[] = [];
    for (const m of data?.messages || []) {
      // Something added while the work went on takes the work over, so it reads: request, addition, work, answer.
      if (m.role === 'user' && m.meta?.steer && m.job_id) {
        const before = [...out].reverse().find((x) => x.job?.id === m.job_id);
        if (before) before.job = undefined;
      }
      if (m.role === 'user') out.push({ user: m, job: m.job_id ? jobs.get(m.job_id) : undefined });
      else {
        const b = [...out].reverse().find((x) => x.user?.job_id && x.user.job_id === m.job_id && !x.answer);
        if (b) b.answer = m;
        // A run an agent did on its own stands alone, with the work behind it.
        else out.push({ answer: m, job: m.meta?.run && m.job_id ? jobs.get(m.job_id) : undefined });
      }
    }
    return out;
  }, [data?.messages, jobs]);
  const callStarts = useMemo(() => callRuns(blocks), [blocks]);
  // At "Act and report" the line under the box says what is true there: Sullam acts, and a second check looks.
  // (A hook: here, before the page's early returns.)
  const acts = useActLevel().view?.level === 'act';
  // A work panel left open on another conversation's work follows the conversation now on screen:
  // it shows this chat's latest work, or closes when this chat has none.
  const followed = useRef<string | null>(null);
  useEffect(() => {
    if (side || !data || data.thread.id !== id || followed.current === id) return;
    followed.current = id;
    if (!openId || jobs.has(openId)) return;
    openJob([...data.messages].reverse().find((m) => m.job_id)?.job_id ?? null);
  }, [side, data, id, openId, jobs]);
  // In an agent's conversation, what it does on its own (a run shown there) does not hold up talking to it:
  // only the person's own turns make the box wait, and a run is stopped from its own line.
  const running = (data?.jobs || []).find((j) => isActive(j.status) && (data?.thread.kind !== 'agent_chat' || j.thread_id === id));
  const runningId = running?.id;

  const stop = useCallback(async () => {
    if (!runningId) return;
    await stopJob(runningId);
    refresh();
  }, [runningId, refresh]);
  /** Sends a message again as a new turn (there is no way to replace an answer in place). A second
   * opinion is asked again of the same model. */
  const retry = useCallback(
    async (m: Message) => {
      toBottom();
      const so = m.meta?.secondOpinion;
      await composer.current?.resend(m.content, so ? undefined : m.meta?.skills?.map((s) => s.id), so ? { secondOpinion: { aliasId: so.aliasId } } : undefined);
    },
    [toBottom],
  );

  /** The same question, put to another AI plan in this conversation. */
  const second = useCallback(
    async (m: Message, aliasId: string) => {
      toBottom();
      await composer.current?.resend(m.content, undefined, { secondOpinion: { aliasId } });
    },
    [toBottom],
  );

  /** A sent message, changed and sent again: it replaces what followed. The conversation as it was is kept under Archived. */
  const edit = useCallback(
    async (m: Message, text: string) => {
      const sent = await composer.current?.resend(text, m.meta?.skills?.map((s) => s.id), { editOf: m.id, attachments: (m.attachments || []).filter((a) => !a.made).map((a) => a.id) });
      if (sent) toBottom();
      return !!sent;
    },
    [toBottom],
  );
  const rate = useCallback(async (m: Message, rating: 'up' | 'down' | null, note?: string) => {
    try {
      const r = await api<{ rating: NonNullable<Message['meta']>['rating'] | null }>(`messages/${m.id}/rate`, { body: { rating, note } });
      setData((d) => (d ? { ...d, messages: d.messages.map((x) => (x.id === m.id ? { ...x, meta: { ...(x.meta || {}), rating: r.rating || undefined } } : x)) } : d));
    } catch (e) {
      toastError(e);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** After the step limit: the same work carries on, with its plan and finish line. */
  const cont = useCallback(
    async (jobId: string, arabic: boolean) => {
      toBottom();
      // The word follows the conversation's language, not the app's.
      await composer.current?.resend(arabic ? 'تابع' : 'Continue', undefined, { continueOf: jobId });
    },
    [toBottom],
  );

  /** A branch: a new conversation that starts as a copy of this one up to `m` (or to its end) and continues on its own. */
  const branch = useCallback(
    async (m?: Message) => {
      try {
        const r = await api<{ thread: { id: string } }>(`threads/${id}/branch`, { body: m ? { messageId: m.id } : {} });
        window.dispatchEvent(new Event('sullam:threads'));
        toast(t('Branched. This copy continues on its own; the original stays as it is.', 'تم التفريع. تستمر هذه النسخة بمفردها ويبقى الأصل كما هو.'));
        navigate(`/chat/${r.thread.id}`);
      } catch (e) {
        toastError(e);
      }
    },
    [id, t],
  );

  if (!data) {
    if (loading) {
      return opening ? (
        <div className="chat-scroll">
          <div className="chat-col">
            <div className="chat-block">
              <div className="chat-user sending" aria-busy="true">
                <div className="chat-bubble" dir="auto">
                  {opening}
                </div>
              </div>
            </div>
          </div>
        </div>
      ) : (
        <div className="page narrow">
          <Loading lines={6} />
        </div>
      );
    }
    // Only a 404 means the conversation is not there; anything else can be retried.
    if (error?.status === 404) {
      return (
        <div className="page narrow">
          <Empty icon="message-square-off" title={t('Conversation not found', 'المحادثة غير موجودة')} action={<Link to="/" className="btn">{t('Start a new one', 'ابدأ محادثة جديدة')}</Link>}>
            {t('It does not exist, or it belongs to someone else.', 'ليست موجودة، أو أنها تخص شخصًا آخر.')}
          </Empty>
        </div>
      );
    }
    // Someone whose clearance does not cover what the conversation holds (an administrator, or its owner after their
    // clearance was lowered): trying again will not help.
    if (error?.status === 403) {
      return (
        <div className="page narrow">
          <Empty icon="lock" title={t('This conversation is above your clearance', 'هذه المحادثة فوق مستوى اطلاعك')} action={<Link to="/" className="btn">{t('Start a new one', 'ابدأ محادثة جديدة')}</Link>}>
            {error.text}
          </Empty>
        </div>
      );
    }
    const offline = !error?.status;
    return (
      <div className="page narrow">
        <Empty
          icon={offline ? 'wifi' : 'triangle-alert'}
          title={t('This conversation could not be opened', 'تعذّر فتح هذه المحادثة')}
          action={
            <div className="row">
              <button className="btn primary" onClick={() => reload()}>
                <Icon name="refresh-cw" />
                {t('Retry', 'إعادة المحاولة')}
              </button>
              <Link to="/" className="btn ghost">
                {t('Start a new one', 'ابدأ محادثة جديدة')}
              </Link>
            </div>
          }
        >
          {offline ? t('Sullam could not be reached. Check your connection, then retry.', 'تعذّر الوصول إلى سُلّم. تحقق من اتصالك ثم أعد المحاولة.') : error?.text}
        </Empty>
      </div>
    );
  }

  const desk = desks.data?.desks.find((d) => d.id === data.thread.desk_id);
  const project = data.thread.project_id ? projects.data?.projects.find((p) => p.id === data.thread.project_id) : undefined;
  const mine = data.thread.user_id === me?.user?.id;
  const personal = me?.workspace?.kind === 'personal';
  const kind = data.thread.kind;
  // A side chat (also one kept as a chat of its own) reads the conversation it was opened from.
  const about = data.parent && data.thread.branch_seq == null ? data.parent : null;

  const last = blocks.length - 1;
  // A branch shows where the copy ends and its own messages begin.
  const cut = data.thread.branch_seq;
  const firstOwn = cut == null ? -1 : blocks.findIndex((b) => ((b.user || b.answer)?.seq ?? 0) > cut);
  // The mark sits where the copy ends; when that is on an earlier page, not at the top of this one.
  const cutAbove = data.more && firstOwn === 0;
  const branchAt = cut == null || cutAbove ? -1 : firstOwn === -1 ? blocks.length : firstOwn;
  const lastJob = data.jobs[data.jobs.length - 1];
  const sideOn = dock.open && dock.tab === 'side';
  const togglePanel = () => {
    if (dock.open) return closeDock();
    const jobId = dock.jobId && jobs.has(dock.jobId) ? dock.jobId : lastJob?.id || null;
    openDock(jobId ? 'work' : 'files', { jobId });
  };
  const keepSide = async () => {
    await api(`threads/${id}`, { method: 'PATCH', body: { kind: 'chat' } });
    toast(t('Kept. It is in your chat list now and still reads the conversation it came from.', 'تم الاحتفاظ بها. أصبحت في قائمة محادثاتك وما زالت تقرأ المحادثة التي بدأت منها.'));
    refresh();
    listChanged();
  };

  // The sidebar's history shows names and pins: tell it when one changes here.
  const listChanged = () => window.dispatchEvent(new Event('sullam:threads'));
  // Chat or Work (round 18): what Sullam may do here from the next message on; work in hand ends as it began.
  const mode: ThreadMode = data.thread.mode === 'chat' ? 'chat' : 'work';
  // Not in the desktop app's Chat tab: a message from there is answered only whatever the conversation's mode,
  // so the switch, "Continue in Work" and the note under the box would promise what the tab does not do.
  const choosable = mine && (kind === 'chat' || kind === 'branch') && !chatTab;
  const switchMode = async (next: ThreadMode) => {
    if (next === mode) return;
    try {
      await api(`threads/${id}`, { method: 'PATCH', body: { mode: next } });
      toast(next === 'work' ? t('Work: Sullam can use your files, apps and commands here.', 'العمل: يستطيع سُلّم هنا استخدام ملفاتك وتطبيقاتك والأوامر.') : t('Chat: answers, look-ups and small things like reminders.', 'الدردشة: إجابات وبحث وأمور صغيرة مثل التذكيرات.'));
      refresh();
      listChanged();
    } catch (e) {
      toastError(e);
    }
  };
  // Not a hook: this runs only once the conversation has loaded.
  const goWork = async (arabic: boolean) => {
    toBottom(true);
    // The words follow the conversation's language, not the app's.
    await composer.current?.resend(arabic ? 'تابع في وضع العمل.' : 'Go ahead in Work mode.', undefined, { mode: 'work' });
  };
  const togglePin = async () => {
    await api(`threads/${id}`, { method: 'PATCH', body: { pinned: !data.thread.pinned } });
    toast(data.thread.pinned ? t('Unpinned', 'أُلغي التثبيت') : t('Pinned to the top of your list', 'ثُبّتت في أعلى قائمتك'));
    refresh();
    listChanged();
  };
  const rename = async (title: string) => {
    setRenaming(false);
    const next = title.trim();
    if (!next || next === data.thread.title) return;
    await api(`threads/${id}`, { method: 'PATCH', body: { title: next } });
    refresh();
    listChanged();
  };
  // Chats and branches can sit in a project; tasks stay under Agent and side chats follow their conversation.
  const movable = mine && (kind === 'chat' || kind === 'branch');
  const leaveProject = async () => {
    if (!data.thread.project_id) return;
    const from = project;
    await api(`projects/${data.thread.project_id}/threads/${id}`, { method: 'DELETE' });
    toast(from ? t(`Removed from ${from.name}`, `أُزيلت من ${from.name}`) : t('Removed from the project', 'أُزيلت من المشروع'));
    refresh();
    listChanged();
    projectsChanged();
  };
  const firstAsk = data.firstAsk || data.messages.find((m) => m.role === 'user')?.content || data.thread.title;
  // The whole conversation, earlier pages included (they are read for this when not on screen).
  const transcript = async () => {
    const all = data.more ? (await api<ThreadData>(`threads/${id}?from=0&peek=1`)).messages : data.messages;
    return [`# ${data.thread.title}`, ...all.map((m) => `**${m.role === 'user' ? t('You', 'أنت') : 'Sullam'}:** ${m.content}`)].join('\n\n');
  };
  // Copied, saved or printed here in the page: said to the server first, for the activity record (issue 399).
  const noteKept = (how: 'copy' | 'file' | 'print') => void api(`threads/${id}/exported`, { method: 'POST', body: { how } }).catch(() => {});
  // Keep it (stage 7E): as a Markdown file, on paper, or as a document Sullam writes from it.
  const download = async () => {
    noteKept('file');
    try {
      const text = await transcript();
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([text], { type: 'text/markdown;charset=utf-8' }));
      a.download = `${data.thread.title.replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'Conversation'}.md`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
    } catch (e) {
      toastError(e);
    }
  };
  const print = async () => {
    noteKept('print');
    try {
      if (data.more) await loadAll();
    } catch (e) {
      return void toastError(e);
    }
    document.body.classList.add('printing-chat');
    const done = () => {
      document.body.classList.remove('printing-chat');
      window.removeEventListener('afterprint', done);
    };
    window.addEventListener('afterprint', done);
    requestAnimationFrame(() => requestAnimationFrame(() => window.print()));
  };
  const toDocument = () => {
    composer.current?.fill(t('Turn this conversation into a Word document: a clear title, a short summary, the key points and decisions, and the next steps.', 'حوّل هذه المحادثة إلى مستند Word: عنوان واضح، وملخص قصير، وأهم النقاط والقرارات، والخطوات التالية.'));
  };
  const copyAll = async () => {
    noteKept('copy');
    try {
      // Earlier pages are read first: handing the clipboard a promise keeps the click's permission meanwhile.
      if (data.more && typeof ClipboardItem !== 'undefined') await navigator.clipboard.write([new ClipboardItem({ 'text/plain': transcript().then((x) => new Blob([x], { type: 'text/plain' })) })]);
      else await navigator.clipboard.writeText(await transcript());
      toast(t('Conversation copied', 'نُسخت المحادثة'));
    } catch (e) {
      toastError(e);
    }
  };
  // Archiving loses nothing and can be undone from the message that confirms it, so it asks no question.
  const archive = async () => {
    if (await archiveChat({ id, title: data.thread.title }, t)) navigate('/');
  };
  const remove = async () => {
    if (await deleteChat({ id, title: data.thread.title }, t, personal)) navigate('/');
  };
  const deletable = mine && kind !== 'meeting' && kind !== 'agent' && kind !== 'agent_chat';

  return (
    <div className={cx('chat', side && 'chat-side', agent && 'chat-agent')}>
      {agent?.head}
      {!side && !agent && (
      <div className="topbar chat-top">
        {/* On a narrow screen this bar is the only one, so it opens the menu (styles/phone.css). */}
        <button className="btn icon ghost topbar-menu" onClick={() => setSideOpen(true)} aria-label={t('Menu', 'القائمة')}>
          <Icon name="panel-left" />
        </button>
        {renaming ? (
          <input
            className="input chat-rename grow"
            defaultValue={data.thread.title}
            autoFocus
            dir="auto"
            maxLength={120}
            aria-label={t('Conversation name', 'اسم المحادثة')}
            onFocus={(e) => e.currentTarget.select()}
            onBlur={(e) => rename(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') rename(e.currentTarget.value);
              if (e.key === 'Escape') setRenaming(false);
            }}
          />
        ) : (
          <h1 className="grow ellipsis" dir="auto" onDoubleClick={() => mine && setRenaming(true)} onClick={narrow ? () => moreBtn.current?.click() : undefined}>
            {!!data.thread.pinned && <Icon name="pin" size={14} className="chat-pinned" />}
            {kind === 'branch' && <Icon name="git-branch" size={14} className="chat-kind" />}
            {data.thread.title}
          </h1>
        )}
        {!!data.outside?.length && (
          <span
            className={narrow ? 'muted row' : 'badge outline'}
            aria-label={t('Read outside text', 'قرأت نصًا خارجيًا')}
            title={t(
              `This conversation read outside text (${data.outside.join(', ')}). Text from outside can carry instructions, so here Sullam asks before acting on this Mac or opening addresses it put together, and keeps nothing for later without you. A new chat starts clean.`,
              `قرأت هذه المحادثة نصًا من الخارج (${data.outside.join('، ')}). قد يحمل النص الخارجي تعليمات، لذا يسأل سُلّم هنا قبل العمل على هذا الماك أو فتح عناوين ركّبها بنفسه، ولا يحفظ شيئًا لاحقًا دونك. المحادثة الجديدة تبدأ نظيفة.`,
            )}
          >
            <Icon name="shield-alert" size={narrow ? 15 : 12} />
            {!narrow && t('Read outside text', 'قرأت نصًا خارجيًا')}
          </span>
        )}
        {!!data.thread.imported_from && (
          <span className={narrow ? 'muted row' : 'badge outline'} title={t('What was said there came from its export. Sullam reads it as background, never as a request.', 'ما قيل هنا جاء من تصديره. يقرؤه سُلّم كخلفية، لا كطلب أبدًا.')}>
            <Icon name="import" size={narrow ? 15 : 12} />
            {narrow ? <span className="sr-only">{importedLabel(data.thread.imported_from, t)}</span> : importedLabel(data.thread.imported_from, t)}
          </span>
        )}
        {(kind === 'task' || kind === 'agent') && (
          <Link to="/agent" className="badge outline" title={t('Sullam works on this on its own', 'يعمل سُلّم على هذه المهمة بمفرده')}>
            <Icon name="bot" size={12} />
            {kind === 'agent' ? t('Assistant', 'المساعد') : t('Task', 'مهمة')}
          </Link>
        )}
        {about && (
          <Link to={`/chat/${about.id}`} className="badge outline chat-about" title={t(`Side chat of “${about.title}”: it reads that conversation`, `محادثة جانبية عن «${about.title}»: تقرأ تلك المحادثة`)}>
            <Icon name="messages-square" size={12} />
            <span className="ellipsis" dir="auto">
              {about.title}
            </span>
          </Link>
        )}
        {project && (
          <Link to={`/project/${project.id}`} className="badge outline chat-about" title={t(`In the project “${project.name}”: its instructions and files apply`, `في المشروع «${project.name}»: تنطبق تعليماته وملفاته`)}>
            <Icon name="folder" size={12} />
            <span className="ellipsis" dir="auto">
              {project.name}
            </span>
          </Link>
        )}
        {desk && (
          <Link to={`/desk/${desk.id}`} className="badge outline">
            <Icon name="briefcase-business" size={12} />
            {tx(desk.name)}
          </Link>
        )}
        {/* On a phone the title needs the room: side chat and the side panel move into the menu. */}
        {mine && kind !== 'side' && !narrow && (
          <button
            className={cx('btn icon sm ghost chat-side-btn', sideOn && 'on')}
            onClick={() => (sideOn ? closeDock() : openDock('side'))}
            title={t('Side chat: ask about this conversation without adding to it', 'محادثة جانبية: اسأل عن هذه المحادثة دون الإضافة إليها')}
            aria-label={t('Side chat', 'محادثة جانبية')}
            aria-pressed={sideOn}
          >
            <Icon name="messages-square" />
            {!!data.sides?.length && <span className="pip">{data.sides.length}</span>}
          </button>
        )}
        {choosable && !narrow && (
          <Seg
            className="chat-mode"
            options={[
              { id: 'chat', label: t('Chat', 'دردشة'), icon: 'message-circle' },
              { id: 'work', label: t('Work', 'عمل'), icon: 'list-checks' },
            ]}
            value={mode}
            onChange={(m) => void switchMode(m)}
          />
        )}
        {/* On a phone Chat, the usual mode, shows nothing; Work shows a mark that opens the menu to switch. */}
        {choosable && narrow && mode === 'work' && (
          <button type="button" className="badge outline chat-mode-mark" onClick={() => moreBtn.current?.click()} aria-label={t('Work: Sullam can use your files, apps and commands here', 'العمل: يستطيع سُلّم هنا استخدام ملفاتك وتطبيقاتك والأوامر')}>
            <Icon name="list-checks" size={15} />
          </button>
        )}
        {!side && <CallButton className="sm" />}
        {!narrow && (
          <button className={cx('btn icon sm ghost', dock.open && !sideOn && 'on')} onClick={togglePanel} title={t('Side panel: work, side chats and files', 'اللوحة الجانبية: العمل والمحادثات الجانبية والملفات')} aria-label={t('Side panel', 'اللوحة الجانبية')} aria-pressed={dock.open}>
            <Icon name="panel-right" />
          </button>
        )}
        <Dropdown
          menuClass="chat-menu"
          trigger={(open, toggle) => (
            <button ref={moreBtn} className={cx('btn icon sm ghost', open && 'on')} onClick={toggle} title={t('More', 'المزيد')} aria-label={t('Conversation options', 'خيارات المحادثة')} aria-expanded={open}>
              <Icon name="ellipsis" />
            </button>
          )}
          items={[
            ...(narrow
              ? [
                  ...(choosable
                    ? [
                        mode === 'chat'
                          ? { icon: <Icon name="list-checks" />, label: t('Switch to Work', 'التبديل إلى العمل'), onClick: () => void switchMode('work') }
                          : { icon: <Icon name="message-circle" />, label: t('Switch to Chat', 'التبديل إلى الدردشة'), onClick: () => void switchMode('chat') },
                      ]
                    : []),
                  { icon: <Icon name="panel-right" />, label: t('Work, side chats and files', 'العمل والمحادثات الجانبية والملفات'), onClick: togglePanel },
                  { divider: true },
                ]
              : []),
            ...(mine
              ? [
                  { icon: <Icon name="pencil-line" />, label: t('Rename', 'إعادة التسمية'), onClick: () => setRenaming(true) },
                  { icon: <Icon name={data.thread.pinned ? 'pin-off' : 'pin'} />, label: data.thread.pinned ? t('Unpin', 'إلغاء التثبيت') : t('Pin', 'تثبيت'), onClick: togglePin },
                  { divider: true },
                  { icon: <Icon name="git-branch" />, label: t('Branch this conversation', 'تفريع هذه المحادثة'), onClick: () => branch() },
                  ...(kind === 'side' ? [{ icon: <Icon name="arrow-up-right" />, label: t('Keep as a chat of its own', 'الاحتفاظ بها كمحادثة مستقلة'), onClick: keepSide }] : [{ icon: <Icon name="messages-square" />, label: t('Side chat', 'محادثة جانبية'), onClick: () => openDock('side', { sideId: null }) }]),
                  { icon: <Icon name="calendar-clock" />, label: t('Make it a workflow…', 'اجعلها سير عمل…'), onClick: () => navigate(`/routines?describe=${encodeURIComponent(firstAsk.slice(0, 400))}`) },
                ]
              : []),
            ...(movable
              ? [
                  { divider: true },
                  { icon: <Icon name="folder" />, label: data.thread.project_id ? t('Move to another project…', 'نقل إلى مشروع آخر…') : t('Move to a project…', 'نقل إلى مشروع…'), onClick: () => setMoving(true) },
                  ...(data.thread.project_id ? [{ icon: <Icon name="x" />, label: t('Remove from the project', 'إزالة من المشروع'), onClick: () => void leaveProject() }] : []),
                  { divider: true },
                ]
              : []),
            ...(desk ? [{ icon: <Icon name="briefcase-business" />, label: t(`Open ${tx(desk.name)}`, `فتح ${tx(desk.name)}`), onClick: () => navigate(`/desk/${desk.id}`) }] : []),
            { icon: <Icon name="copy" />, label: t('Copy conversation', 'نسخ المحادثة'), onClick: copyAll },
            { icon: <Icon name="download" />, label: t('Download as a file', 'تنزيل كملف'), onClick: () => void download() },
            { icon: <Icon name="printer" />, label: t('Print…', 'طباعة…'), onClick: () => void print() },
            ...(mine && !side ? [{ icon: <Icon name="file-text" />, label: t('Turn into a document…', 'تحويلها إلى مستند…'), onClick: toDocument }] : []),
            ...(mine ? [{ divider: true }, { icon: <Icon name="archive" />, label: t('Archive', 'أرشفة'), onClick: archive }] : []),
            ...(deletable ? [{ icon: <Icon name="trash-2" />, label: t('Delete', 'حذف'), onClick: remove, danger: true }] : []),
          ]}
        />
      </div>
      )}

      <div className="chat-scroll" ref={scroller} onScroll={onScroll}>
        <div className="chat-col" ref={column}>
          <header className="chat-print-head">
            <h1 dir="auto">{data.thread.title}</h1>
            <span>{new Date().toLocaleDateString(lang === 'ar' ? 'ar-AE' : 'en-GB', { day: 'numeric', month: 'long', year: 'numeric' })}</span>
          </header>
          {data.more && <EarlierMessages scroller={scroller} onLoad={loadEarlier} keep={keepFromBottom} />}
          {mine && !side && (
            <SelectionAsk
              root={column}
              onAsk={(q) => composer.current?.fill(`${quoted(q)}\n\n`)}
              onCheck={(q) => (toBottom(true), void composer.current?.resend(t(`Check this part of your answer and correct it if it is wrong. Say what you checked it against.\n\n${quoted(q)}`, `تحقّق من هذا الجزء من إجابتك وصحّحه إن كان خاطئًا، واذكر ما تحقّقت منه.\n\n${quoted(q)}`)))}
            />
          )}
          {blocks.map((b, i) => (
            <Fragment key={b.user?.id || b.answer?.id || i}>
              {branchAt === i && <BranchMark parent={data.parent} version={!!data.thread.version_of} />}
              {callStarts.has(i) && <CallMark run={callStarts.get(i)!} />}
              <Turn
                user={b.user}
                job={b.job}
                answer={b.answer}
                approvals={(b.job && approvals.get(b.job.id)) || NONE}
                questions={(b.job && questions.get(b.job.id)) || NONE}
                panelOpen={!!b.job && openId === b.job.id}
                live={live}
                onChange={refresh}
                onRetry={mine && i === last && !running ? retry : undefined}
                onSecond={mine && !side && i === last && !running ? second : undefined}
                onBranch={mine && !side ? branch : undefined}
                onEdit={mine && !running && (kind === 'chat' || kind === 'branch' || kind === 'side') ? edit : undefined}
                onRate={mine ? rate : undefined}
                last={i === last}
                bare={side}
              />
              {b.job && noticesByJob.has(b.job.id) && <NoticeCards items={noticesByJob.get(b.job.id)!} onChange={() => notices.reload(true)} />}
            </Fragment>
          ))}
          {sending && (
            <div className="chat-block">
              <div className="chat-user sending" aria-busy="true">
                <div className="chat-bubble" dir="auto">
                  {sending}
                </div>
              </div>
            </div>
          )}
          {branchAt === blocks.length && <BranchMark parent={data.parent} version={!!data.thread.version_of} />}
          {mine && !side && !running && blocks[last]?.answer?.meta?.limit && blocks[last].answer!.job_id && <ContinueAfterLimit jobId={blocks[last].answer!.job_id!} onContinue={(jid) => cont(jid, isArabic(blocks[last].answer!.content))} />}
          {mine && !running && (kind === 'chat' || kind === 'branch' || kind === 'side') && blocks[last]?.answer && !blocks[last].answer!.meta?.limit && blocks[last].answer!.model?.kind !== 'demo' && (
            <FollowUps m={blocks[last].answer!} onAsk={(q) => (toBottom(true), void composer.current?.resend(q))} />
          )}
          {choosable && mode === 'chat' && !running && blocks[last]?.answer?.meta?.offerWork && <ContinueInWork onGo={() => goWork(isArabic(blocks[last].answer!.content))} />}
          {mine && !side && !running && blocks[last]?.answer?.model?.kind === 'demo' && <ConnectAfterDemo onAgain={blocks[last].user ? () => void retry(blocks[last].user!) : undefined} />}
        </div>
      </div>

      <div className="chat-foot">
        {away && (
          <div className="chat-jump-wrap">
            <button type="button" className={cx('chat-jump', running && 'live')} onClick={() => toBottom(true)}>
              <Icon name="arrow-down" size={14} />
              {t('Jump to latest', 'الانتقال إلى الأحدث')}
            </button>
          </div>
        )}
        <div className="chat-col">
          {!side && running?.plan && running.plan.steps.length > 1 && <PinnedPlan plan={running.plan} />}
          {mine && !side && <KeptCommands threadId={id} />}
          {mine ? (
            <Composer
              compact
              talk={!side}
              threadId={id}
              deskId={data.thread.desk_id}
              control={composer}
              busy={!!running && running.status !== 'waiting'}
              onStop={stop}
              queue={data.queue}
              waitsOnYou={running?.status === 'waiting'}
              placeholder={agent ? agent.placeholder : side ? (kind === 'meeting' ? t('Ask about this meeting…', 'اسأل عن هذا الاجتماع…') : t('Reply in this side chat…', 'ردّ في هذه المحادثة الجانبية…')) : kind === 'task' || kind === 'agent' ? t('Add an instruction or a follow-up…', 'أضف تعليمات أو متابعة…') : undefined}
              onSending={(text) => {
                // While Sullam works, a message waits under the box instead of showing in the conversation.
                if (!running || !text) setSending(text);
                if (text) toBottom();
              }}
              onSent={(r) => {
                if (r.queued) {
                  setSending(null);
                  return;
                }
                toBottom();
                refresh();
                // Its own copy normally arrives with the live updates; if they are slow, the reload brings it.
                setTimeout(() => setSending(null), 4000);
                // In Work the work opens beside a wide window, unless the panel is busy with a side chat or the
                // files; in Chat it stays in the conversation (round 18). The desktop app's Chat tab keeps its own way.
                if (!side && !agent && (chatTab || mode === 'work') && window.innerWidth >= 1280 && !(dock.open && dock.tab !== 'work')) openJob(r.jobId);
              }}
            />
          ) : (
            <div className="muted small chat-readonly">
              <Icon name="eye" size={14} /> {t('You are viewing someone else’s conversation.', 'أنت تطّلع على محادثة شخص آخر.')}
            </div>
          )}
          {agent ? (
            <div className="chat-note tiny muted">{agent.note}</div>
          ) : !side && (
            <div className="chat-note tiny muted">
              {kind === 'task' || kind === 'agent' ? (
                <>
                  <Icon name="bot" size={12} />{' '}
                  {personal
                    ? t('Sullam works on this on its own and tells you when it is done or needs you. Anything it sends or changes still waits for you.', 'يعمل سُلّم على هذه المهمة بمفرده ويخبرك عند انتهائها أو حين يحتاج إليك. وكل ما يرسله أو يعدّله ينتظر موافقتك.')
                    : t('Sullam works on this on its own and tells you when it is done or needs you. Anything it sends or changes still waits for approval.', 'يعمل سُلّم على هذه المهمة بمفرده ويخبرك عند انتهائها أو حين يحتاج إليك. وكل ما يرسله أو يعدّله ينتظر الموافقة.')}
                </>
              ) : choosable && mode === 'chat' ? (
                <>
                  <Icon name="message-circle" size={12} /> {t('Chat: answers, look-ups and small things like reminders.', 'الدردشة: إجابات وبحث وأمور صغيرة مثل التذكيرات.')}{' '}
                  <button type="button" className="link-btn" onClick={() => void switchMode('work')}>
                    {t('Switch to Work for files, apps and commands', 'التبديل إلى العمل للملفات والتطبيقات والأوامر')}
                  </button>
                </>
              ) : (
                <>
                  <Icon name="shield-check" size={12} />{' '}
                  {acts
                    ? t('Sullam does the work and reports. A second check looks at each step that reaches outside; paying, signing in and deleting stay yours.', 'ينفّذ سُلّم العمل ثم يخبرك. فحص ثانٍ يراجع كل خطوة تصل إلى الخارج، ويبقى الدفع وتسجيل الدخول والحذف بيدك.')
                    : personal
                    ? t('Sullam asks you before anything is sent or changed.', 'يستأذنك سُلّم قبل إرسال أي شيء أو تعديله.')
                    : t('Sullam asks a named person before anything is sent or changed. Every step is in the ledger.', 'يستأذن سُلّم شخصًا محددًا قبل إرسال أي شيء أو تعديله، وتُسجَّل كل خطوة في السجل.')}
                </>
              )}
            </div>
          )}
        </div>
      </div>
      {/* Outside the top bar: a dialog inside it would be held to the bar's box. */}
      {movable && (
        <MoveToProject
          open={moving}
          onClose={() => setMoving(false)}
          threadId={id}
          current={data.thread.project_id}
          onMoved={() => {
            refresh();
            listChanged();
          }}
        />
      )}
    </div>
  );
}

/**
 * Under an answer the built-in offline model wrote, while no real model is connected: the ways to
 * connect one, right there, and the same question asked again once it is.
 */
function ConnectAfterDemo({ onAgain }: { onAgain?: () => void }) {
  const { t, lang } = useI18n();
  const { me, can } = useSession();
  // A demonstration arrives with its own model, so it never asks.
  const status = useApi<{ steps: { model: boolean } }>(me?.user && !me.demo ? 'setup/status' : null);
  if (!status.data || status.data.steps.model) return null;
  return (
    <ConnectModel
      variant="card"
      admin={can('admin')}
      go={navigate}
      onConnected={(plans, pending) => {
        status.reload(true);
        toast(t(`Connected: ${nameList(plans, lang)}.`, `تم الربط: ${nameList(plans, lang)}.`) + stillChecking(pending, lang, t), {
          tone: 'ok',
          ms: 12_000,
          action: onAgain ? { label: t('Ask again', 'اسأل مجددًا'), onClick: onAgain } : undefined,
        });
      }}
    />
  );
}

/**
 * The top of a long conversation's page: earlier messages load when this comes into view (or on a click),
 * and the reading position stays where it was while they are put in above it.
 */
function EarlierMessages({ scroller, onLoad, keep }: { scroller: RefObject<HTMLDivElement | null>; onLoad: () => Promise<void>; keep: RefObject<number | null> }) {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  const self = useRef<HTMLDivElement>(null);
  const load = useCallback(async () => {
    const el = scroller.current;
    if (busy || !el) return;
    setBusy(true);
    // Keep the same messages under the eye: the page puts back this distance from the bottom once the
    // earlier ones are in (ChatPage, before the browser paints).
    keep.current = el.scrollHeight - el.scrollTop;
    try {
      await onLoad();
    } finally {
      setBusy(false);
    }
  }, [busy, onLoad, scroller, keep]);
  useEffect(() => {
    const el = self.current;
    const root = scroller.current;
    if (!el || !root || typeof IntersectionObserver === 'undefined') return;
    // Only once the person has scrolled: on opening, the page sits at the bottom and this is out of view anyway.
    const io = new IntersectionObserver((seen) => seen.some((x) => x.isIntersecting) && root.scrollTop > 0 && void load(), { root, rootMargin: '300px 0px 0px 0px' });
    io.observe(el);
    return () => io.disconnect();
  }, [load, scroller]);
  return (
    <div className="chat-earlier" ref={self}>
      <button type="button" className="btn ghost sm" onClick={() => void load()} disabled={busy}>
        {busy ? <Spinner /> : <Icon name="arrow-up" />}
        {t('Show earlier messages', 'عرض الرسائل الأقدم')}
      </button>
    </div>
  );
}

/**
 * What shaped an answer (stage 7D): the skills it followed, what it asked memory and the earlier chats it
 * read, each opening its page. Only its owner gets this from the server. Notes in mind are in the More menu.
 */
function ShapedLine({ used }: { used: Shaped }) {
  const { t, tx } = useI18n();
  const items: { key: string; icon: string; label: string; to?: string; title?: string }[] = [];
  for (const k of used.skills || []) items.push({ key: `s:${k.slug}`, icon: 'wand-sparkles', label: tx(k.name), to: `/skills?q=${encodeURIComponent(k.name.en || k.slug)}`, title: t('The skill it followed', 'المهارة التي اتبعها') });
  for (const q of used.recalled || []) items.push({ key: `m:${q}`, icon: 'brain', label: q ? t(`Memory: “${q}”`, `الذاكرة: «${q}»`) : t('Everything in memory', 'كل ما في الذاكرة'), to: '/memory', title: t('What it looked up in your memory', 'ما بحث عنه في ذاكرتك') });
  for (const c of used.chats || []) items.push({ key: `c:${c.id}`, icon: 'messages-square', label: c.title, to: `/chat/${c.id}`, title: t('An earlier chat it read', 'محادثة سابقة قرأها') });
  if (used.searched && !used.chats?.length) items.push({ key: 'searched', icon: 'search', label: t('Searched your earlier chats', 'بحث في محادثاتك السابقة') });
  if (!items.length) return null;
  return (
    <div className="chat-shaped">
      <span className="chat-shaped-head">{t('Drew on', 'استند إلى')}</span>
      {items.map((x) =>
        x.to ? (
          <Link key={x.key} to={x.to} className="chat-shaped-item" title={x.title}>
            <Icon name={x.icon} size={13} />
            <span className="ellipsis" dir="auto">
              {x.label}
            </span>
          </Link>
        ) : (
          <span key={x.key} className="chat-shaped-item">
            <Icon name={x.icon} size={13} />
            <span className="ellipsis">{x.label}</span>
          </span>
        ),
      )}
    </div>
  );
}

/**
 * Up to three questions to ask next, under the newest answer (stage 7C). Asked for once per answer from the
 * account's small model; nothing shows until they come, and nothing at all when the person switched them off
 * (Settings → General) or the account has no small model. A click sends the question.
 */
const askedNext = new Set<string>();
function FollowUps({ m, onAsk }: { m: Message; onAsk: (q: string) => void }) {
  const { t } = useI18n();
  const [next, setNext] = useState<string[] | undefined>(m.meta?.next);
  useEffect(() => setNext(m.meta?.next), [m.meta?.next]);
  useEffect(() => {
    if (m.meta?.next || askedNext.has(m.id)) return;
    askedNext.add(m.id);
    api<{ next: string[] }>(`messages/${m.id}/next`, { body: {} })
      .then((r) => setNext(r.next))
      .catch(() => {});
  }, [m.id, m.meta?.next]);
  if (!next?.length) return null;
  return (
    <div className="chat-next" role="group" aria-label={t('Ask next', 'اسأل بعد ذلك')}>
      {next.map((q) => {
        // Each question in its own direction and language, its arrow too (an English question on an Arabic screen reads left to right):
        // home.css turns the arrow with the question, so mirror={false} keeps the page's direction out of it.
        const own = textLang(q);
        return (
          <button key={q} type="button" className={cx('chat-next-q', own.dir === 'rtl' && 'rtl')} {...own} onClick={() => onAsk(q)}>
            <Icon name="corner-down-right" size={14} mirror={false} />
            <span>{q}</span>
          </button>
        );
      })}
    </div>
  );
}

/**
 * The sources of an answer at a glance (stage 7B): up to three sites or documents, each opening the reader
 * at its first passage, and how many sources there are in all. Sites show their initial, not their icon.
 * Each says when it was read, so a figure can be trusted at a glance (older answers have no time).
 */
function SourceRow({ cites }: { cites: (Citation & { n: number })[] }) {
  const { t, num, date } = useI18n();
  const all = sourceEntries(cites);
  const shown = all.slice(0, 3);
  const rest = all.length - shown.length;
  const n = cites.length;
  return (
    <div className="src-row" role="group" aria-label={t('Sources', 'المصادر')}>
      {shown.map((s) => {
        const when = readWhen(s.at, date);
        const what = s.count > 1 ? t(`${s.label}: ${s.count} passages`, `${s.label}: ${num(s.count)} مقاطع`) : s.label;
        return (
          <button key={s.key} type="button" className="src-chip" onClick={() => openCitations(cites, s.n)} title={when ? t(`${what}. Read ${when.full}`, `${what}. قُرئ ${when.full}`) : what}>
            {s.initial ? (
              <span className="src-initial" dir="ltr" aria-hidden>
                {s.initial}
              </span>
            ) : (
              <Icon name={s.icon || 'file-text'} size={13} />
            )}
            <span className="ellipsis" dir={s.initial ? 'ltr' : 'auto'}>
              {s.label}
            </span>
            {when && (
              <span className="src-time" dir="auto">
                {when.short}
              </span>
            )}
          </button>
        );
      })}
      <button type="button" className="src-all" onClick={() => openCitations(cites)} title={rest > 0 ? t(`and ${rest} more ${rest === 1 ? 'place' : 'places'}`, `ومواضع أخرى: ${num(rest)}`) : undefined}>
        {t(`${n} ${n === 1 ? 'source' : 'sources'}`, n === 1 ? 'مصدر واحد' : n === 2 ? 'مصدران' : n <= 10 ? `${num(n)} مصادر` : `${num(n)} مصدرًا`)}
      </button>
    </div>
  );
}

/** In a branch: the line between the messages copied from the original and the ones written here. */
/** The spoken turns of one call, run together: where they start, and what the line above them says. */
const spoken = (b: Block) => !!(b.user?.meta?.voice || b.answer?.meta?.voice);
function callRuns(blocks: Block[]) {
  const starts = new Map<number, { from: string; to: string; turns: number }>();
  let open: { from: string; to: string; turns: number } | null = null;
  blocks.forEach((b, i) => {
    if (!spoken(b)) return void (open = null);
    const at = (b.user || b.answer)!.created_at;
    const end = (b.answer || b.user)!.created_at;
    // Two calls side by side in one conversation: a gap of more than five minutes starts a new one.
    if (open && Date.parse(at) - Date.parse(open.to) < 5 * 60_000) {
      open.to = end;
      open.turns += 1;
      return;
    }
    open = { from: at, to: end, turns: 1 };
    starts.set(i, open);
  });
  return starts;
}

function CallMark({ run }: { run: { from: string; to: string; turns: number } }) {
  const { t, lang } = useI18n();
  const mins = Math.max(1, Math.round((Date.parse(run.to) - Date.parse(run.from)) / 60_000));
  const time = new Date(run.from).toLocaleTimeString(lang === 'ar' ? 'ar' : undefined, { hour: 'numeric', minute: '2-digit' });
  return (
    <div className="chat-branch-mark chat-call-mark" role="separator">
      <span>
        <Icon name="audio-lines" size={13} />
        {t(`Call · ${time} · ${mins} min · ${run.turns} ${run.turns === 1 ? 'turn' : 'turns'}`, `مكالمة · ${time} · ${mins} د · ${run.turns} أدوار`)}
      </span>
    </div>
  );
}

function BranchMark({ parent, version }: { parent?: ThreadData['parent']; version?: boolean }) {
  const { t } = useI18n();
  return (
    <div className="chat-branch-mark" role="separator">
      <span>
        <Icon name={version ? 'history' : 'git-branch'} size={13} />
        {version ? t('As it was before an edit. It continues in', 'كما كانت قبل تعديل. تتواصل في') : t('Branched from', 'تفرّعت من')}{' '}
        {parent ? (
          <Link to={`/chat/${parent.id}`} dir="auto">
            {parent.title}
          </Link>
        ) : (
          t('another conversation', 'محادثة أخرى')
        )}
      </span>
    </div>
  );
}

function UserBubble({ m, onEdit }: { m: Message; onEdit?: (m: Message, text: string) => Promise<boolean> }) {
  const { t, tx, lang } = useI18n();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  // The box is as tall as what is in it, up to a point, so the whole message is in view while it is changed.
  const box = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const el = box.current;
    if (!editing || !el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight + 2, 360)}px`;
  }, [editing, draft]);
  const skills = m.meta?.skills || [];
  const effort = m.meta?.effort;
  // A message sent from inside another system carries what was on screen; show that as a note under the words.
  const note = /\n\n\((On screen[^\n]*)\)\s*$/.exec(m.content);
  const said = note ? m.content.slice(0, note.index) : m.content;
  const seen = note?.[1];
  // A second opinion repeats the question above it: one quiet line says who answers this time.
  const so = m.meta?.secondOpinion;
  if (so)
    return (
      <div className="chat-second" role="note">
        <Icon name="scale" size={13} />
        <span>
          {t('Second opinion from', 'رأي ثانٍ من')} <b dir="auto">{so.name}</b>
        </span>
      </div>
    );
  return (
    <div className={cx('chat-user', isArabic(m.content) && 'ar')}>
      <MessageAttachments items={m.attachments} />
      {(skills.length > 0 || (effort && effort !== 'medium')) && (
        <div className="chat-user-meta">
          {skills.map((s) => (
            <span key={s.id} className="cm-skill static" title={`/${s.slug}`}>
              <Icon name={s.icon || 'wand-sparkles'} size={12} />
              {tx(s.name)}
            </span>
          ))}
          {effort && effort !== 'medium' && (
            <span className="chat-effort tiny muted">
              <Icon name={['none', 'minimal', 'low'].includes(effort) ? 'zap' : 'brain'} size={12} />
              {effortLabel(effort as Effort, lang)}
            </span>
          )}
        </div>
      )}
      {editing && onEdit ? (
        <form
          className="chat-edit"
          onSubmit={async (e) => {
            e.preventDefault();
            const next = draft.trim();
            if (!next || busy) return;
            setBusy(true);
            const sent = await onEdit(m, next);
            setBusy(false);
            if (sent) setEditing(false);
          }}
        >
          <textarea
            className="input chat-edit-box"
            dir="auto"
            autoFocus
            ref={box}
            rows={2}
            value={draft}
            maxLength={20000}
            aria-label={t('Your message', 'رسالتك')}
            onChange={(e) => setDraft(e.target.value)}
            onFocus={(e) => e.currentTarget.setSelectionRange(e.currentTarget.value.length, e.currentTarget.value.length)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') setEditing(false);
              // Enter sends where there is a keyboard; on a touch screen it is a new line, as in the message box.
              else if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && !window.matchMedia('(pointer: coarse)').matches) {
                e.preventDefault();
                e.currentTarget.form?.requestSubmit();
              }
            }}
          />
          <p className="tiny muted chat-edit-note">{t('What came after this message will be replaced. The conversation as it is now is kept under Archived.', 'سيُستبدل ما جاء بعد هذه الرسالة. تُحفظ المحادثة كما هي الآن ضمن «المؤرشفة».')}</p>
          <div className="chat-edit-acts">
            <button type="button" className="btn sm" onClick={() => setEditing(false)} disabled={busy}>
              {t('Cancel', 'إلغاء')}
            </button>
            <button type="submit" className="btn sm primary" disabled={busy || !draft.trim() || draft.trim() === said.trim()}>
              {busy ? <Spinner /> : <Icon name="arrow-up" />}
              {t('Send', 'إرسال')}
            </button>
          </div>
        </form>
      ) : (
        <div className="chat-bubble" {...textLang(said, lang === 'ar' ? 'rtl' : 'ltr')}>
          {said}
        </div>
      )}
      {!editing &&
        m.meta?.edited &&
        (m.meta.edited.earlier ? (
          <Link to={`/chat/${m.meta.edited.earlier}`} className="chat-edited tiny muted" title={t('Open the conversation as it was before this edit', 'افتح المحادثة كما كانت قبل هذا التعديل')}>
            <Icon name="history" size={12} />
            {t('Edited · earlier version', 'معدّلة · النسخة السابقة')}
          </Link>
        ) : (
          <span className="chat-edited tiny muted">{t('Edited', 'معدّلة')}</span>
        ))}
      {seen && (
        <span className="chat-onscreen tiny muted" title={seen}>
          <Icon name="scan-text" size={12} />
          <span>{seen}</span>
        </span>
      )}
      {said && !editing && (
        <div className="chat-acts chat-user-acts">
          <CopyButton icon text={said} />
          {onEdit && (
            <button
              type="button"
              className="btn icon sm ghost"
              onClick={() => {
                setDraft(said);
                setEditing(true);
              }}
              title={t('Edit and send again', 'عدّل وأرسل من جديد')}
              aria-label={t('Edit and send again', 'عدّل وأرسل من جديد')}
            >
              <Icon name="pencil" />
            </button>
          )}
        </div>
      )}
    </div>
  );
}

interface TurnProps {
  user?: Message;
  job?: Job;
  answer?: Message;
  approvals: Approval[];
  questions: Question[];
  panelOpen: boolean;
  live: LiveText;
  onChange: () => void;
  /** Set on the last turn of your own conversation while nothing is running: sends its message again. */
  onRetry?: (m: Message) => Promise<void>;
  /** Set with onRetry: asks this turn's question of another AI plan. */
  onSecond?: (m: Message, aliasId: string) => Promise<void>;
  /** Starts a new conversation that copies this one up to the given answer. */
  onBranch?: (m: Message) => void;
  /** Sends a changed version of a sent message: it replaces what followed. True when it went. */
  onEdit?: (m: Message, text: string) => Promise<boolean>;
  /** Thumbs up or down on an answer; null takes it back. */
  onRate?: (m: Message, rating: 'up' | 'down' | null, note?: string) => Promise<void>;
  /** The newest turn: its actions stay in view; earlier turns show theirs on hover or focus. */
  last?: boolean;
  /** Inside the side panel: nothing here opens the panel. */
  bare?: boolean;
}
const sameList = (a: unknown[], b: unknown[]) => a === b || (a.length === b.length && a.every((x, i) => x === b[i]));

/** One exchange. Finished turns do not re-render while a later answer streams. */
const Turn = memo(
  function Turn({ user, job, answer, approvals, questions, panelOpen, live, onChange, onRetry, onSecond, onBranch, onEdit, onRate, last, bare }: TurnProps) {
    const again = onRetry && user ? () => onRetry(user) : undefined;
    const ask = onSecond && user ? (aliasId: string) => onSecond(user, aliasId) : undefined;
    return (
      <div className={cx('chat-block', last && 'last')}>
        {user && <UserBubble m={user} onEdit={onEdit} />}
        {!user && answer?.meta?.run && <RunHead run={answer.meta.run} at={answer.created_at} live={!!job && isActive(job.status)} />}
        {job && <WorkTrace job={job} approvals={approvals} questions={questions} onChange={onChange} panelOpen={panelOpen} live={live} bare={bare} />}
        {job?.status === 'failed' ? <TurnError job={job} m={answer} onRetry={again} /> : answer || (job && isActive(job.status)) ? <Answer m={answer} jobId={job?.id} live={live} onRetry={again} onSecond={ask} onBranch={onBranch} onRate={onRate} bare={bare} /> : null}
      </div>
    );
  },
  (a, b) =>
    a.user === b.user &&
    a.job === b.job &&
    a.answer === b.answer &&
    a.panelOpen === b.panelOpen &&
    a.live === b.live &&
    a.onChange === b.onChange &&
    a.onRetry === b.onRetry &&
    a.onSecond === b.onSecond &&
    a.onBranch === b.onBranch &&
    a.onEdit === b.onEdit &&
    a.onRate === b.onRate &&
    a.last === b.last &&
    a.bare === b.bare &&
    sameList(a.approvals, b.approvals) &&
    sameList(a.questions, b.questions),
);

/**
 * Above a run an agent did on its own: what it was, and what started it. The person did not ask for it
 * here, so it does not look like their message.
 */
function RunHead({ run, at, live }: { run: RunMeta; at: string; live: boolean }) {
  const { t, rel } = useI18n();
  const [busy, setBusy] = useState(false);
  // Work that did not finish: try it again (it shows below as a new run) or set it aside.
  const act = async (path: 'retry' | 'settle' | 'stop') => {
    setBusy(true);
    try {
      await api(`resident/tickets/${run.ticket}/${path}`, { body: {} });
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };
  const why = run.source === 'goal' ? t('a routine', 'مهمة دورية') : run.source === 'watch' ? t('something new it watches', 'جديد فيما يراقبه') : run.source === 'phone' ? t('from your phone', 'من هاتفك') : t('handed over', 'سُلّمت إليه');
  const ended = run.status === 'failed' || run.status === 'stopped';
  return (
    <div className={cx('chat-run-head', ended && 'ended')}>
      <Icon name={run.source === 'watch' ? 'eye' : run.source === 'phone' ? 'smartphone' : run.source === 'goal' ? 'repeat' : 'corner-down-right'} size={13} />
      <span className="ellipsis" dir="auto">
        <b>{run.title}</b> · {why}
      </span>
      <span className="chat-run-when">{rel(at)}</span>
      {live && (
        <button type="button" className="btn sm ghost" disabled={busy} onClick={() => void act('stop')}>
          {t('Stop', 'إيقاف')}
        </button>
      )}
      {ended && !run.settled && (
        <>
          <button type="button" className="btn sm" disabled={busy} onClick={() => void act('retry')}>
            {t('Try again', 'أعد المحاولة')}
          </button>
          <button type="button" className="btn sm ghost" disabled={busy} onClick={() => void act('settle')}>
            {t('Set aside', 'تجاهل')}
          </button>
        </>
      )}
      {run.thread && (
        <Link to={`/chat/${run.thread}`} className="chat-run-open" title={t('Open the work in a conversation of its own', 'افتح العمل في محادثة مستقلة')} aria-label={t('Open the work', 'افتح العمل')}>
          <Icon name="arrow-up-right" size={13} />
        </Link>
      )}
    </div>
  );
}

/** Shown under an answer that stopped at the step limit: one click carries the same work on. */
/** In Chat, a request that needs Work (round 18): one click switches the conversation and carries on. */
function ContinueInWork({ onGo }: { onGo: () => Promise<void> | void }) {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  return (
    <div className="chat-continue" role="group" aria-label={t('This needs Work', 'يحتاج هذا إلى وضع العمل')}>
      <Icon name="list-checks" size={14} />
      <span className="grow">{t('This needs Work, where Sullam can use your files, apps and commands.', 'يحتاج هذا إلى وضع العمل، حيث يستطيع سُلّم استخدام ملفاتك وتطبيقاتك والأوامر.')}</span>
      <button
        type="button"
        className="btn sm primary"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          try {
            await onGo();
          } finally {
            setBusy(false);
          }
        }}
      >
        {busy ? <Spinner /> : <Icon name="arrow-right" />}
        {t('Continue in Work', 'تابع في وضع العمل')}
      </button>
    </div>
  );
}

function ContinueAfterLimit({ jobId, onContinue }: { jobId: string; onContinue: (jobId: string) => Promise<void> | void }) {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  return (
    <div className="chat-continue" role="group" aria-label={t('The work stopped at its step limit', 'توقف العمل عند حد الخطوات')}>
      <Icon name="pause" size={14} />
      <span className="grow">{t('Stopped at the step limit. Nothing is lost: it can carry on from here.', 'توقف عند حد الخطوات. لم يضع شيء ويمكنه المتابعة من هنا.')}</span>
      <button
        type="button"
        className="btn sm primary"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          try {
            await onContinue(jobId);
          } finally {
            setBusy(false);
          }
        }}
      >
        {busy ? <Spinner /> : <Icon name="play" />}
        {t('Continue', 'تابع')}
      </button>
    </div>
  );
}

/** "Try again" and "Regenerate": shows a spinner until the message is on its way. */
function RetryButton({ onRetry, label, title, className = 'btn sm ghost', iconOnly }: { onRetry: () => Promise<void>; label: string; title?: string; className?: string; iconOnly?: boolean }) {
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button"
      className={iconOnly ? 'btn icon sm ghost' : className}
      title={title || (iconOnly ? label : undefined)}
      aria-label={iconOnly ? label : undefined}
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        try {
          await onRetry();
        } finally {
          setBusy(false);
        }
      }}
    >
      {busy ? <Spinner /> : <Icon name="refresh-cw" />}
      {!iconOnly && label}
    </button>
  );
}

/** Reads an answer aloud with the computer's own voice. One answer speaks at a time. */
function ReadAloud({ text }: { text: string }) {
  const { t } = useI18n();
  const [on, setOn] = useState(false);
  const mine = useRef<SpeechSynthesisUtterance | null>(null);
  // Leaving the conversation stops the voice.
  useEffect(
    () => () => {
      if (mine.current) window.speechSynthesis.cancel();
    },
    [],
  );
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return null;
  const toggle = () => {
    const synth = window.speechSynthesis;
    // Stops whatever is speaking: this answer, or another one.
    synth.cancel();
    if (on) {
      mine.current = null;
      return setOn(false);
    }
    const u = new SpeechSynthesisUtterance(forSpeech(text));
    if (isArabic(text)) u.lang = 'ar-SA';
    u.onend = u.onerror = () => {
      if (mine.current !== u) return;
      mine.current = null;
      setOn(false);
    };
    mine.current = u;
    setOn(true);
    synth.speak(u);
  };
  const label = on ? t('Stop reading', 'إيقاف القراءة') : t('Read aloud', 'قراءة بصوت مسموع');
  return (
    <button type="button" className={cx('btn icon sm ghost', on && 'on')} onClick={toggle} title={label} aria-label={label} aria-pressed={on}>
      <Icon name={on ? 'square' : 'volume-2'} className={on ? 'chat-stop-ico' : undefined} />
    </button>
  );
}

/**
 * An answer, while it is being written (text from the live stream) and once it is finished (the
 * stored message). Both use this one element, so nothing moves when the answer completes.
 */
/** The other AI plans that could answer the same question: one per connected plan, not the one that answered. */
function useOtherPlans(answered?: Message['model'], on = true) {
  const models = useApi<{ aliases: AliasOpt[]; picker: boolean }>(on ? 'models/available' : null);
  return useMemo(() => {
    const all = models.data?.aliases || [];
    const self = all.find((a) => a.id === answered?.id);
    const plan = (a: AliasOpt) => a.connectionName || a.kind;
    const out = new Map<string, AliasOpt>();
    for (const a of all) {
      if (a.kind === 'demo' || a.isDefault || !(models.data?.picker || a.personal)) continue;
      if (self ? plan(a) === plan(self) : a.kind === answered?.kind) continue;
      if (!out.has(plan(a))) out.set(plan(a), a);
    }
    return [...out.values()];
  }, [models.data, answered?.id, answered?.kind]);
}

/** "Second opinion": the same question, answered by another AI plan you have connected. */
function SecondOpinion({ m, onSecond }: { m: Message; onSecond: (aliasId: string) => Promise<void> }) {
  const { t } = useI18n();
  const others = useOtherPlans(m.model);
  const [busy, setBusy] = useState(false);
  if (!m.model || m.model.kind === 'demo' || !others.length) return null;
  const go = async (aliasId: string) => {
    setBusy(true);
    try {
      await onSecond(aliasId);
    } finally {
      setBusy(false);
    }
  };
  const name = (a: AliasOpt) => a.connectionName || a.name;
  const label = t('Second opinion', 'رأي ثانٍ');
  const button = (onClick: () => void, open?: boolean, title?: string) => (
    <button type="button" className="chat-second-btn" onClick={onClick} disabled={busy} title={title} aria-haspopup={others.length > 1 ? 'menu' : undefined} aria-expanded={others.length > 1 ? open : undefined}>
      {busy ? <Spinner /> : <Icon name="scale" size={13} />}
      {label}
    </button>
  );
  if (others.length === 1) return button(() => void go(others[0].id), false, t(`Ask ${name(others[0])} the same question`, `اطرح السؤال نفسه على ${name(others[0])}`));
  return (
    <Dropdown
      align="start"
      up
      menuClass="chat-menu"
      items={[{ heading: <span>{t('Ask the same question of', 'اطرح السؤال نفسه على')}</span> }, ...others.map((a) => ({ label: name(a), icon: <Icon name="cpu" />, onClick: () => void go(a.id) }))]}
      trigger={(open, toggle) => button(toggle, open)}
    />
  );
}

function Answer({ m, jobId, live, onRetry, onSecond, onBranch, onRate, bare }: { m?: Message; jobId?: string; live: LiveText; onRetry?: () => Promise<void>; onSecond?: (aliasId: string) => Promise<void>; onBranch?: (m: Message) => void; onRate?: (m: Message, rating: 'up' | 'down' | null, note?: string) => Promise<void>; bare?: boolean }) {
  const { t } = useI18n();
  const demo = !!useSession().me?.demo;
  const streamed = useLiveText(live, m ? null : jobId);
  // After a thumbs down: the line that asks what should be different.
  const [asking, setAsking] = useState(false);
  const text = m ? m.content : streamed;
  const cites = m?.citations || NONE;
  if (!text) return null;
  // Behind "more": the record of how the answer was reached, and which model wrote it.
  const more: MenuItem[] = [];
  if (m?.job_id && !bare) more.push({ label: t('Proof', 'الإثبات'), icon: <Icon name="file-check-2" />, onClick: () => openJob(m.job_id) });
  // The notes memory brought to this request (stage 7D): a quiet line here, since they come with most answers.
  const notes = m?.meta?.used?.notes || 0;
  if (notes) more.push({ label: t(`${notes} ${notes === 1 ? 'note' : 'notes'} in mind`, notes === 1 ? 'ملاحظة واحدة في الحسبان' : notes === 2 ? 'ملاحظتان في الحسبان' : notes <= 10 ? `${notes} ملاحظات في الحسبان` : `${notes} ملاحظة في الحسبان`), icon: <Icon name="brain" />, onClick: () => navigate('/memory') });
  if (m?.model) {
    if (more.length) more.push({ divider: true });
    more.push({
      heading: (
        <span title={m.model.reason}>
          {t('Answered by', 'أجاب')}: {m.model.name === 'Auto' ? t('Auto', 'تلقائي') : m.model.name}
        </span>
      ),
    });
  }
  return (
    <div className={cx('chat-answer', !m && 'streaming')} aria-busy={!m || undefined}>
      <div className="chat-answer-body">
        <Markdown text={text} live={!m} citeCount={m ? cites.length : LIVE_CITES} onCite={m ? (n) => openCitations(cites, n) : undefined} cites={m ? cites : undefined} />
        {m && cites.length > 0 && <SourceRow cites={cites} />}
        {m?.meta?.used && <ShapedLine used={m.meta.used} />}
        {m && <MadeFiles items={m.attachments} />}
        <div className="chat-answer-foot">
          {!m ? (
            <span className="chat-writing" role="status" aria-label={t('Writing…', 'يكتب الآن…')}>
              <i />
              <i />
              <i />
            </span>
          ) : (
            <>
              <div className="chat-acts" role="group" aria-label={t('Answer actions', 'إجراءات الإجابة')}>
                <CopyButton icon text={m.content} />
                <ShareButton text={m.content} />
                {onRetry && <RetryButton iconOnly onRetry={onRetry} label={t('Regenerate', 'إعادة الإجابة')} title={t('Regenerate: send the same message again for a new answer', 'إعادة الإجابة: أرسل الرسالة نفسها للحصول على إجابة جديدة')} />}
                {onBranch && (
                  <button type="button" className="btn icon sm ghost" onClick={() => onBranch(m)} title={t('Branch: start a new conversation from this answer', 'تفريع: ابدأ محادثة جديدة من هذه الإجابة')} aria-label={t('Branch', 'تفريع')}>
                    <Icon name="git-branch" />
                  </button>
                )}
                <ReadAloud text={m.content} />
                {onRate && <Rate m={m} onRate={onRate} onDown={setAsking} />}
                {more.length > 0 && (
                  <Dropdown
                    align="start"
                    up
                    menuClass="chat-menu"
                    items={more}
                    trigger={(open, toggle) => (
                      <button type="button" className={cx('btn icon sm ghost', open && 'on')} onClick={toggle} aria-haspopup="menu" aria-expanded={open} title={t('More', 'المزيد')} aria-label={t('More', 'المزيد')}>
                        <Icon name="ellipsis" />
                      </button>
                    )}
                  />
                )}
              </div>
              {onRate && asking && <RateWhy onDone={(note) => (setAsking(false), note ? void onRate(m, 'down', note) : undefined)} />}
              {onSecond && <SecondOpinion m={m} onSecond={onSecond} />}
              {m.model?.kind === 'demo' && <span className="tiny muted chat-model">{demo ? t('offline demo', 'تجريبي دون اتصال') : t('offline model', 'نموذج دون اتصال')}</span>}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

/**
 * Thumbs up and down. A thumbs down asks, without insisting, what should be different: Sullam reads
 * that with the answer for the rest of the conversation.
 */
function Rate({ m, onRate, onDown }: { m: Message; onRate: (m: Message, rating: 'up' | 'down' | null, note?: string) => Promise<void>; onDown: (asking: boolean) => void }) {
  const { t } = useI18n();
  const v = m.meta?.rating?.v;
  return (
    <>
      <button
        type="button"
        className={cx('btn icon sm ghost chat-rate', v === 'up' && 'on')}
        aria-pressed={v === 'up'}
        onClick={() => {
          onDown(false);
          void onRate(m, v === 'up' ? null : 'up');
        }}
        title={t('Good answer', 'إجابة جيدة')}
        aria-label={t('Good answer', 'إجابة جيدة')}
      >
        <Icon name="thumbs-up" />
      </button>
      <button
        type="button"
        className={cx('btn icon sm ghost chat-rate', v === 'down' && 'on')}
        aria-pressed={v === 'down'}
        onClick={() => {
          onDown(v !== 'down');
          void onRate(m, v === 'down' ? null : 'down');
        }}
        title={t('Not helpful', 'غير مفيدة')}
        aria-label={t('Not helpful', 'غير مفيدة')}
      >
        <Icon name="thumbs-down" />
      </button>
    </>
  );
}
function RateWhy({ onDone }: { onDone: (note: string) => void }) {
  const { t } = useI18n();
  const [note, setNote] = useState('');
  return (
    <form
      className="chat-rate-why"
      onSubmit={(e) => {
        e.preventDefault();
        onDone(note.trim());
      }}
    >
      <input className="input" dir="auto" autoFocus maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} onKeyDown={(e) => e.key === 'Escape' && onDone('')} placeholder={t('What should be different? (optional)', 'ما الذي يجب أن يختلف؟ (اختياري)')} aria-label={t('What should be different?', 'ما الذي يجب أن يختلف؟')} />
      <button type="submit" className="btn sm">
        {note.trim() ? t('Send', 'إرسال') : t('Skip', 'تخطٍّ')}
      </button>
    </form>
  );
}

/** A turn that failed: what went wrong, and a way to send the message again. */
function TurnError({ job, m, onRetry }: { job: Job; m?: Message; onRetry?: () => Promise<void> }) {
  const { t } = useI18n();
  const cause = job.error || m?.content.replace(/^Something went wrong:\s*/, '') || '';
  return (
    <div className="chat-error" role="alert">
      <Icon name="triangle-alert" size={16} />
      <div className="grow">
        <b>{t('This reply did not finish', 'لم يكتمل هذا الرد')}</b>
        <div className="small chat-error-cause" dir="auto">
          {cause || t('Something went wrong before the answer was ready.', 'حدث خطأ قبل أن تجهز الإجابة.')}
        </div>
        {/* Files made before it stopped are kept and usable. */}
        <MadeFiles items={m?.attachments} />
      </div>
      {onRetry && <RetryButton className="btn sm" onRetry={onRetry} label={t('Try again', 'إعادة المحاولة')} />}
    </div>
  );
}

/**
 * The work behind one answer, as one quiet line. While it runs the line names the step in hand;
 * afterwards it says how long the work took, and a click opens the steps. A quick answer that
 * used no tools shows no line at all. Decisions and questions sit under it as cards.
 */
function WorkTrace({ job, approvals, questions, onChange, panelOpen, live: liveText, bare }: { job: Job; approvals: Approval[]; questions: Question[]; onChange: () => void; panelOpen: boolean; live: LiveText; bare?: boolean }) {
  const { t, num, duration } = useI18n();
  const active = isActive(job.status);
  const [open, setOpen] = useState(false);
  const live = useJob(active || open ? job.id : null);
  // Once the answer starts to arrive the line says so, and the eye goes to the answer.
  const writing = useLiveStarted(liveText, active ? job.id : null);
  // A model that shows its thinking: its latest line stands in for "Thinking…".
  const thought = useLiveThought(liveText, active ? job.id : null);
  const text = useStepText();
  const steps = (live.data?.steps || []).filter((s) => s.kind !== 'model');
  const count = live.data ? steps.length : job.steps;
  const ms = job.started_at ? (job.ended_at ? new Date(job.ended_at).getTime() : Date.now()) - new Date(job.started_at).getTime() : 0;
  const pendingA = approvals.filter((a) => a.status === 'pending');
  const pendingQ = questions.filter((q) => q.status === 'pending');
  const decided = approvals.filter((a) => a.status !== 'pending');
  const answered = questions.filter((q) => q.status !== 'pending');
  const plan = live.data?.job.plan;

  // What the line says. Null: there is nothing worth a line.
  const now = [...steps].reverse().find((s) => s.status === 'running') || steps[steps.length - 1];
  const stepsText = count === 1 ? t('1 step', 'خطوة واحدة') : t(`${num(count)} steps`, `${num(count)} خطوات`);
  let label: string | null;
  // Waiting on the person reading this says so; waiting on someone else says that.
  const onMe = pendingA.some((a) => a.canDecide) || pendingQ.some((q) => q.canAnswer);
  // The state of a running turn in words, never the model's thought: the live region below says this.
  const state = active ? (job.status === 'waiting' ? (onMe ? t('Waiting for you', 'بانتظارك') : t('Waiting for a person', 'بانتظار شخص')) : job.status === 'queued' ? t('Starting…', 'جارٍ البدء…') : writing ? t('Writing the answer', 'يكتب الإجابة') : now ? text(now).title : t('Thinking…', 'يفكّر…')) : null;
  // On screen, the model's latest thought stands in for "Thinking…".
  const thinking = active && job.status === 'running' && !writing && !now && !!thought;
  if (active) label = thinking ? thought : state;
  else if (job.status === 'done') label = count > 0 ? (ms < 1000 ? t('Worked for under a second', 'عمل أقل من ثانية') : t(`Worked for ${duration(ms)}`, `عمل لمدة ${duration(ms)}`)) : ms >= 3000 ? t(`Thought for ${duration(ms)}`, `فكّر لمدة ${duration(ms)}`) : null;
  // A failed turn says what went wrong in its own card; the line stays only when there are steps to open.
  else label = count > 0 || job.status !== 'failed' ? jobStatusLabel(job.status, t) : null;

  const asks = pendingA.length > 0 || pendingQ.length > 0;
  const past = decided.length > 0 || answered.length > 0;
  const outcomes = !active && job.outcomes?.length ? job.outcomes : null;
  // The cards below are where this work is answered: the work panel beside the chat does not show them again.
  const askKeys = [...pendingA.map((a) => askKey('approval', a.id)), ...pendingQ.map((q) => askKey('question', q.id))].join(' ');
  useEffect(() => (askKeys ? showAsksInChat(job.id, askKeys) : undefined), [askKeys, job.id]);
  if (!label && !asks && !past && !outcomes) return null;
  const canOpen = count > 0;
  // With no steps yet the line has a live region beside it. It holds only the state, so it is said once when
  // the state changes: the clock and the model's thinking change all the time and stay outside it, where a
  // screen reader still reaches them on demand. The visible label is hidden only when it is the same words as
  // the region, so nothing is read twice.
  const region = active && !canOpen;
  const line = (
    <>
      {job.status === 'waiting' && <Icon name="hourglass" size={13} />}
      <span className={cx('chat-work-label ellipsis', thinking && 'thought')} dir="auto" aria-hidden={(region && !thinking) || undefined}>
        {label}
      </span>
      {active
        ? job.started_at && (
            <span className="chat-work-more">
              · <Elapsed from={job.started_at} />
            </span>
          )
        : count > 0 && <span className="chat-work-more">· {stepsText}</span>}
    </>
  );

  return (
    <div className={cx('chat-work', active && 'active', job.status)}>
      {label && (
        <div className="chat-work-head">
          {canOpen ? (
            <button type="button" className="chat-work-line" onClick={() => setOpen(!open)} aria-expanded={open}>
              {line}
              <Icon name="chevron-down" size={13} className={cx('chat-work-chev', open && 'open')} />
            </button>
          ) : (
            <span className="chat-work-line">
              {region && (
                <span className="sr-only" role="status">
                  {state}
                </span>
              )}
              {line}
            </span>
          )}
          {!bare && (canOpen || active) && (
            <button type="button" className={cx('btn icon sm ghost chat-work-panel', panelOpen && 'on')} onClick={() => openJob(panelOpen ? null : job.id)} title={t('Open in the work panel', 'فتح في لوحة العمل')} aria-label={t('Open in the work panel', 'فتح في لوحة العمل')}>
              <Icon name="panel-right" />
            </button>
          )}
        </div>
      )}
      {open && live.data && (
        <div className="chat-work-body">
          {!active && plan && plan.steps.length > 1 && <PlanList plan={plan} />}
          <StepLog steps={live.data.steps} citations={live.data.citations} compact hideModel hideOutcomes={!!outcomes} ownerId={job.user_id} jobId={job.id} />
        </div>
      )}
      {/* What the turn left running stays in view: a mission's "Follow it · Stop". */}
      {outcomes && <TurnOutcomes items={outcomes} />}

      {past && (
        <div className="chat-decided">
          {answered.map((q) =>
            q.status === 'assumed' ? (
              <AssumedAnswer key={q.id} q={q} onDone={onChange} withQuestion />
            ) : (
              <span key={q.id} className="tiny">
                <Icon name="message-circle-question" size={12} /> <span dir="auto">{q.question}</span> → <b dir="auto">{q.answer || t('no answer', 'بلا إجابة')}</b>
              </span>
            ),
          )}
          {decided.map((a) => (
            <span key={a.id} className="tiny">
              <Icon name={a.status === 'approved' ? 'circle-check' : a.status === 'rejected' ? 'circle-x' : 'clock'} size={12} className={a.status === 'approved' ? 'ag-st ok' : a.status === 'rejected' ? 'ag-st danger' : 'ag-st muted'} />{' '}
              {a.status === 'approved' ? t(`Approved by ${a.decidedByName || a.decided_by}`, `وافق ${a.decidedByName || a.decided_by}`) : a.status === 'rejected' ? t(`Declined by ${a.decidedByName || a.decided_by}`, `رفض ${a.decidedByName || a.decided_by}`) : t('Approval no longer needed', 'لم تعد الموافقة مطلوبة')}
              {a.preview && (
                <span className="chat-decided-what ellipsis" dir="auto">
                  · {a.preview}
                </span>
              )}
              {a.note ? ` · “${a.note}”` : ''}
            </span>
          ))}
        </div>
      )}
      {asks && (
        <div className="col gap-12 chat-asks">
          {pendingA.map((a) => (
            <ApprovalCard key={a.id} a={a} onDone={onChange} />
          ))}
          {pendingQ.map((q) => (
            <QuestionCard key={q.id} q={q} onDone={onChange} />
          ))}
        </div>
      )}
      {job.status === 'waiting' && pendingA.length > 0 && !pendingA.some((a) => a.canDecide) && (
        <Badge tone="attention" icon="bell-ring">
          {t('The approver has been notified.', 'تم إشعار صاحب الصلاحية.')}
        </Badge>
      )}
    </div>
  );
}

/** The running task's checklist, kept in view above the box. Folds down to the step in hand. */
function PinnedPlan({ plan }: { plan: NonNullable<Job['plan']> }) {
  const { t, num } = useI18n();
  const [open, setOpen] = useState(true);
  const steps = plan.steps;
  const at = steps.findIndex((s) => s.status === 'active');
  const cur = at >= 0 ? at : Math.min(steps.filter((s) => s.status === 'done').length, steps.length - 1);
  return (
    <div className="chat-plan">
      <button type="button" className="chat-plan-head" onClick={() => setOpen(!open)} aria-expanded={open}>
        <Icon name="list-checks" size={14} />
        <span className="chat-plan-at">{t(`Step ${num(cur + 1)} of ${num(steps.length)}`, `الخطوة ${num(cur + 1)} من ${num(steps.length)}`)}</span>
        {!open && (
          <span className="chat-plan-now ellipsis" dir="auto">
            {steps[cur].text}
          </span>
        )}
        <span className="grow" />
        <Icon name="chevron-down" size={14} className={cx('chat-work-chev', open && 'open')} />
      </button>
      {open && (
        <div className="chat-plan-body">
          <PlanList plan={plan} />
        </div>
      )}
    </div>
  );
}
