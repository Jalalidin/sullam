// The Agent (/agent): Sullam working for this person on its own, between conversations. Top to bottom:
// what it is doing now (with a pause), what needs the person (approvals and questions inline, work that
// did not finish), a box to hand it a task, what it is working on, its standing goals, reach on the
// phone, and what it did lately. Each piece of work opens as a conversation (/chat/:id).
import './agent.css';
import '../../agent/agent.css';
import { useState } from 'react';
import type { AreaDef, PageRoute } from '../../lib/area.ts';
import { AREA } from '../../routes.tsx';
import { api, useApi, useEvents } from '../../lib/api.ts';
import { useI18n } from '../../lib/i18n.tsx';
import { Link, navigate, useRoute } from '../../lib/router.tsx';
import { useSession } from '../../lib/session.tsx';
import { cx, Icon, LoadError, Loading, RelTime, Spinner, tabArrows, toast, toastError } from '../../ui/index.tsx';
import { Composer } from '../../agent/Composer.tsx';
import { ApprovalCard, QuestionCard } from '../../agent/parts.tsx';
import type { Approval, Question } from '../../agent/useJob.ts';
import { Orb } from '../../shell/Presence.tsx';
import { agentEvent, orbFor, type AgentStatus } from '../../shell/agentStatus.ts';
import { GoalList, statusText, type Goal, type Template, type Ticket } from './goals.tsx';
import { PhoneCard, type Telegram } from './reach.tsx';
import { AgentList, useAgentName, type AgentInfo } from './agents.tsx';
import { LongWorkCard } from './long.tsx';
import { ConcernsCard } from './concerns.tsx';
import { NoticingCard } from './noticing.tsx';
import { RemindersCard } from './reminders.tsx';

export const area: AreaDef = { ...AREA.agent };

export const routes: PageRoute[] = [{ path: '/agent', area: 'agent', render: () => <AgentPage /> }];

type About = { ticket: string | null; jobTitle: string; threadId: string | null };
interface PageData {
  /** Today's limit for Sullam's own work is reached (Settings → Usage). */
  ownPaused?: boolean;
  status: AgentStatus;
  needs: { approvals: (Approval & About)[]; questions: (Question & About)[] };
  agents: AgentInfo[];
  maxAgents: number;
  agentCap?: { min: number; max: number };
  makeAgents?: 'ask' | 'free';
  goals: Goal[];
  tickets: Ticket[];
  failed: Ticket[];
  reach: { telegram: Telegram | null };
  templates: Template[];
}

/** A task handed over from the box (a conversation of kind "task"). */
interface Task {
  id: string;
  title: string;
  updated_at: string;
  last_status: string | null;
  plan: { done: number; total: number } | null;
}

const OPEN = ['queued', 'running', 'waiting'];
/** The first line of a report as plain words, without the marks that make bold, headings or lists. */
const plainLine = (md: string) =>
  (md.split('\n').find((l) => l.trim()) || '')
    .replace(/^\s*(#{1,6}|[-*+>]|\d+[.)])\s+/, '')
    .replace(/(\*\*|\*|`)(.+?)\1/g, '$2')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .trim();

// Below the box and the work in hand, one place at a time: a link with ?tab= opens on it.
const TABS = ['goals', 'reminders', 'long', 'agents', 'recent'] as const;
type Tab = (typeof TABS)[number];

function AgentPage() {
  const { t } = useI18n();
  const { me } = useSession();
  const personal = me?.workspace?.kind === 'personal';
  const route = useRoute();
  const asked = route.query.get('tab') || '';
  const tab: Tab = (TABS as readonly string[]).includes(asked) ? (asked as Tab) : 'goals';
  const setTab = (x: Tab) => navigate(x === 'goals' ? '/agent' : `/agent?tab=${x}`, { replace: true });
  const page = useApi<PageData>('resident');
  const tasks = useApi<{ threads: Task[] }>('threads?kind=task&limit=40');
  useEvents(['global', `user:${me?.user?.id}`], (ev) => {
    // thread.row is for the sidebar's list: what it says also comes as job.updated or thread.changed.
    if (ev.type === 'thread.row' || (!agentEvent(ev.type) && !ev.type.startsWith('thread'))) return;
    page.reload(true);
    if (ev.type.startsWith('job.') || ev.type.startsWith('thread')) tasks.reload(true);
  });
  const reload = () => {
    page.reload(true);
    tasks.reload(true);
  };
  const d = page.data;
  if (!d) return <div className="page ag2-page">{page.error ? <LoadError error={page.error} onRetry={page.reload} /> : <Loading lines={5} />}</div>;

  const openTickets = d.tickets.filter((x) => OPEN.includes(x.status));
  const liveTasks = (tasks.data?.threads || []).filter((x) => x.last_status === 'running' || x.last_status === 'queued');
  // A waiting task whose approval or question is shown as a card above is not listed again.
  const carded = new Set([...d.needs.approvals, ...d.needs.questions].map((x) => x.threadId));
  const waitingTasks = (tasks.data?.threads || []).filter((x) => x.last_status === 'waiting' && !carded.has(x.id));
  const needs = d.needs.approvals.length + d.needs.questions.length + d.failed.length + waitingTasks.length;

  return (
    <div className="page ag2-page">
      <Head s={d.status} onChange={reload} />

      {needs > 0 && (
        <section className="ag2-section">
          <div className="ag2-section-head">
            <h2>
              {t('Needs you', 'يحتاجك')} <span className="ag2-n attn">{needs}</span>
            </h2>
          </div>
          <div className="ag2-needs">
            {d.needs.approvals.map((a) => (
              <div key={a.id} className="ag2-need">
                <From title={a.jobTitle} threadId={a.threadId} />
                <ApprovalCard a={a} onDone={reload} />
              </div>
            ))}
            {d.needs.questions.map((q) => (
              <div key={q.id} className="ag2-need">
                <From title={q.jobTitle} threadId={q.threadId} />
                <QuestionCard q={q} onDone={reload} />
              </div>
            ))}
            {d.failed.length + waitingTasks.length > 0 && (
              <div className="ag2-list">
                {d.failed.map((x) => (
                  <TicketRow key={x.id} x={x} onChange={reload} />
                ))}
                {waitingTasks.map((x) => (
                  <TaskRow key={x.id} task={x} />
                ))}
              </div>
            )}
          </div>
        </section>
      )}

      {d.ownPaused && (
        <div className="ag2-paused">
          <Icon name="pause" size={14} />
          <span className="grow">{t('Today’s limit for Sullam’s own work is reached. Its goals and watches wait until midnight; your chats and tasks go on.', 'بلغ عمل سُلّم الذاتي حدّه اليومي. تنتظر أهدافه ومراقباته حتى منتصف الليل؛ وتستمر محادثاتك ومهامك.')}</span>
          <Link to="/settings/usage" className="btn sm ghost">
            {t('Usage', 'الاستخدام')}
          </Link>
        </div>
      )}

      <ConcernsCard onChange={reload} />

      <section className="ag2-section ag2-ask">
        <Composer
          task
          placeholder={t('Hand it a task: describe the outcome you want…', 'سلّمه مهمة: صِف النتيجة التي تريدها…')}
          onSent={() => {
            // Handing over keeps you here: the task shows under Working now, and its row opens it.
            reload();
            toast(t('Handed over. It is under Working now.', 'تم التسليم. تجدها تحت «يعمل الآن».'), { tone: 'ok' });
          }}
        />
      </section>

      {openTickets.length + liveTasks.length > 0 && (
        <section className="ag2-section">
          <div className="ag2-section-head">
            <h2>{t('Working now', 'يعمل الآن')}</h2>
          </div>
          <div className="ag2-list">
            {openTickets.map((x) => (
              <TicketRow key={x.id} x={x} onChange={reload} />
            ))}
            {liveTasks.map((x) => (
              <TaskRow key={x.id} task={x} />
            ))}
          </div>
        </section>
      )}

      <div className="ag2-tabs" role="tablist" aria-label={t('The agent’s work', 'عمل الوكيل')} onKeyDown={tabArrows(TABS, tab, setTab)}>
        <div className="tabs">
          {(
            [
              ['goals', personal ? t('Runs by itself', 'يعمل وحده') : t('Goals', 'الأهداف')],
              ['reminders', t('Reminders', 'التذكيرات')],
              ['long', t('Long work', 'العمل الطويل')],
              ['agents', t('Agents', 'الوكلاء')],
              ['recent', t('Recent', 'الأخيرة')],
            ] as const
          ).map(([id, label]) => (
            <button key={id} type="button" role="tab" aria-selected={tab === id} tabIndex={tab === id ? 0 : -1} className={cx('tab', tab === id && 'on')} onClick={() => setTab(id)}>
              {label}
            </button>
          ))}
        </div>
      </div>

      <div className="ag2-tab-body" role="tabpanel">
        {tab === 'goals' && <GoalList goals={d.goals} templates={d.templates} agents={d.agents} onChange={reload} />}
        {tab === 'reminders' && (
          <>
            <RemindersCard />
            <NoticingCard />
          </>
        )}
        {tab === 'long' && <LongWorkCard agents={d.agents} />}
        {tab === 'agents' && (
          <>
            <AgentList agents={d.agents} max={d.maxAgents} cap={d.agentCap} makeAgents={d.makeAgents} onChange={reload} />
            <PhoneCard telegram={d.reach.telegram} onChange={reload} />
          </>
        )}
        {tab === 'recent' && <Recent tickets={d.tickets.filter((x) => !OPEN.includes(x.status) && !(x.settled === false && ['failed', 'stopped'].includes(x.status)))} tasks={(tasks.data?.threads || []).filter((x) => !['running', 'queued', 'waiting'].includes(x.last_status || ''))} onChange={reload} />}
      </div>
    </div>
  );
}

/** The orb, what the agent is doing in one line, and the pause. */
function Head({ s, onChange }: { s: AgentStatus; onChange: () => void }) {
  const { t, rel } = useI18n();
  const [busy, setBusy] = useState(false);
  const line =
    s.state === 'needs'
      ? t(`${s.needsYou} ${s.needsYou === 1 ? 'thing needs' : 'things need'} you`, `${s.needsYou} بانتظارك`)
      : s.state === 'working'
        ? t(`Working on ${s.current || 'a task'}${s.queued ? `, ${s.queued} more in line` : ''}`, `يعمل على ${s.current || 'مهمة'}${s.queued ? `، و${s.queued} في الانتظار` : ''}`)
        : s.paused
          ? t('Paused. It starts nothing on its own until you resume.', 'متوقف مؤقتًا. لن يبدأ شيئًا بنفسه حتى تستأنف.')
          : s.off
            ? t('Its own work is switched off. It still works when you run something.', 'عمله الذاتي متوقف، لكنه يعمل حين تشغّل شيئًا.')
            : s.next
              ? t(`Waiting. Next: ${s.next.title}, ${rel(s.next.at)}`, `في الانتظار. التالي: ${s.next.title}، ${rel(s.next.at)}`)
              : s.goals
                ? t(`Watching ${s.watching} ${s.watching === 1 ? 'thing' : 'things'} for you`, `يراقب لك ${s.watching}`)
                : t('Give it a standing goal, or hand it a task below.', 'أعطه هدفًا دائمًا، أو سلّمه مهمة أدناه.');
  const pause = async () => {
    setBusy(true);
    try {
      await api('resident/pause', { body: { on: !s.paused } });
      toast(s.paused ? t('Back at work', 'عاد إلى العمل') : t('Paused. Nothing starts on its own.', 'متوقف مؤقتًا. لن يبدأ شيء بنفسه.'));
      onChange();
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <header className="ag2-head">
      <Orb state={orbFor(s)} size={56} />
      <div className="ag2-head-txt">
        <h1>{t('Agent', 'الوكيل')}</h1>
        <p className={cx('ag2-line', s.state === 'needs' && 'attn')} title={line} dir="auto">
          {s.state === 'working' && <span className="dot live" aria-hidden />}
          <span className="ellipsis">{line}</span>
        </p>
      </div>
      {(s.goals > 0 || s.paused) && (
        <button className="btn sm" onClick={pause} disabled={busy}>
          <Icon name={s.paused ? 'play' : 'pause'} />
          {s.paused ? t('Resume', 'استئناف') : t('Pause', 'إيقاف مؤقت')}
        </button>
      )}
    </header>
  );
}

function From({ title, threadId }: { title: string; threadId: string | null }) {
  const { t } = useI18n();
  return (
    <div className="ag2-from tiny muted">
      <Icon name="bot" size={12} />
      {threadId ? (
        <Link to={`/chat/${threadId}`} dir="auto">
          {title}
        </Link>
      ) : (
        <span dir="auto">{title}</span>
      )}
      <span>· {t('from the agent', 'من الوكيل')}</span>
    </div>
  );
}

const ICON: Record<Ticket['status'], string> = {
  queued: 'clock',
  running: '',
  waiting: 'hourglass',
  done: 'circle-check',
  quiet: 'circle-dashed',
  failed: 'triangle-alert',
  stopped: 'octagon-x',
  skipped: 'circle-slash',
};

/** One piece of the agent's own work: from a goal, a watcher, the phone or a one-off request. */
function TicketRow({ x, onChange }: { x: Ticket; onChange: () => void }) {
  const { t, tx } = useI18n();
  const nameOf = useAgentName();
  const [busy, setBusy] = useState(false);
  const act = async (path: string) => {
    setBusy(true);
    try {
      const r = await api<{ ticket?: Ticket }>(`resident/tickets/${x.id}/${path}`, { body: {} });
      onChange();
      if (path === 'retry' && r.ticket) toast(t('Started again', 'بدأ من جديد'), { tone: 'ok' });
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };
  const open = OPEN.includes(x.status);
  const failed = !x.settled && (x.status === 'failed' || x.status === 'stopped');
  const sub = x.note ? tx(x.note) : x.report ? plainLine(x.report) : x.why;
  const body = (
    <>
      <span className={cx('ag2-row-ico', x.status)}>{x.status === 'running' ? <Spinner /> : <Icon name={ICON[x.status]} size={16} />}</span>
      <span className="ag2-row-txt">
        <b className="ellipsis" dir="auto">
          {x.title}
        </b>
        <span className="tiny muted ellipsis" dir="auto">
          {x.agent && x.agent.name !== 'Sullam' && `${nameOf(x.agent)} · `}
          {statusText(x.status, t)}
          {x.plan && ` · ${t(`${x.plan.done} of ${x.plan.total} steps`, `${x.plan.done} من ${x.plan.total} خطوات`)}`}
          {sub && ` · ${sub.replace(/^#+\s*/, '')}`}
        </span>
      </span>
    </>
  );
  return (
    <div className={cx('ag2-row', x.status)}>
      {x.thread_id ? (
        <Link to={`/chat/${x.thread_id}`} className="ag2-row-main">
          {body}
        </Link>
      ) : (
        <span className="ag2-row-main">{body}</span>
      )}
      {open && (
        <button className="btn sm ghost" disabled={busy} onClick={() => act('stop')}>
          {t('Stop', 'إيقاف')}
        </button>
      )}
      {failed && (
        <>
          <button className="btn sm" disabled={busy} onClick={() => act('retry')}>
            {t('Try again', 'أعد المحاولة')}
          </button>
          <button className="btn sm ghost" disabled={busy} onClick={() => act('settle')}>
            {t('Set aside', 'تجاهل')}
          </button>
        </>
      )}
      {!open && !failed && <RelTime at={x.ended_at || x.created_at} className="tiny muted ag2-when" />}
    </div>
  );
}

function TaskRow({ task }: { task: Task }) {
  const { t, num } = useI18n();
  const s = task.last_status;
  const live = s === 'running' || s === 'queued';
  return (
    <div className={cx('ag2-row', s || 'none')}>
      <Link to={`/chat/${task.id}`} className="ag2-row-main">
        <span className={cx('ag2-row-ico', s || 'none')}>{live ? <Spinner /> : <Icon name={s === 'waiting' ? 'hourglass' : s === 'done' ? 'circle-check' : s === 'failed' ? 'triangle-alert' : s === 'stopped' ? 'octagon-x' : 'circle-dashed'} size={16} />}</span>
        <span className="ag2-row-txt">
          <b className="ellipsis" dir="auto">
            {task.title}
          </b>
          <span className="tiny muted">
            {s === 'waiting' ? t('Waiting for your answer', 'بانتظار ردّك') : live ? t('Working', 'يعمل') : s === 'done' ? t('Done', 'تمّت') : s === 'failed' ? t('Did not finish', 'لم تكتمل') : s === 'stopped' ? t('Stopped', 'أُوقفت') : t('Not started', 'لم تبدأ')}
            {task.plan && ` · ${t(`${num(task.plan.done)} of ${num(task.plan.total)} steps`, `${num(task.plan.done)} من ${num(task.plan.total)} خطوات`)}`}
            {` · ${t('a task you handed over', 'مهمة سلّمتها')}`}
          </span>
        </span>
      </Link>
      <RelTime at={task.updated_at} className="tiny muted ag2-when" />
    </div>
  );
}

/** What the agent did lately, newest first. Runs that found nothing are folded into one line. */
function Recent({ tickets, tasks, onChange }: { tickets: Ticket[]; tasks: Task[]; onChange: () => void }) {
  const { t } = useI18n();
  const [quietOpen, setQuietOpen] = useState(false);
  const [all, setAll] = useState(false);
  const quiet = tickets.filter((x) => x.status === 'quiet' || x.status === 'skipped');
  const items = [
    ...tickets.filter((x) => x.status !== 'quiet' && x.status !== 'skipped').map((x) => ({ at: x.ended_at || x.created_at, el: <TicketRow key={x.id} x={x} onChange={onChange} /> })),
    ...(quietOpen ? quiet.map((x) => ({ at: x.ended_at || x.created_at, el: <TicketRow key={x.id} x={x} onChange={onChange} /> })) : []),
    ...tasks.map((x) => ({ at: x.updated_at, el: <TaskRow key={x.id} task={x} /> })),
  ].sort((a, b) => (a.at < b.at ? 1 : -1));
  if (!items.length && !quiet.length) return null;
  const shown = all ? items : items.slice(0, 12);
  return (
    <section className="ag2-section">
      <div className="ag2-section-head">
        <h2>{t('Lately', 'مؤخرًا')}</h2>
        {quiet.length > 0 && (
          <button className="btn sm ghost" onClick={() => setQuietOpen(!quietOpen)}>
            {quietOpen ? t('Hide quiet runs', 'إخفاء المرات الهادئة') : t(`${quiet.length} quiet ${quiet.length === 1 ? 'run' : 'runs'}, nothing new`, `${quiet.length} مرات هادئة، لا جديد`)}
          </button>
        )}
      </div>
      {shown.length > 0 && <div className="ag2-list">{shown.map((x) => x.el)}</div>}
      {items.length > shown.length && (
        <button className="btn sm ghost ag2-more" onClick={() => setAll(true)}>
          {t(`Show ${items.length - shown.length} more`, `عرض ${items.length - shown.length} أخرى`)}
        </button>
      )}
    </section>
  );
}
