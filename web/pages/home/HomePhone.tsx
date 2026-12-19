// Home under the message box (stage 8A on the Mac; the phone had it first): what needs you, with Approve and
// Decline right there; today's meetings and reminders, with the Mac's own calendar, reminders and unread mail
// when they are switched on (round 15); what is working now; answers that came while you were
// away, with their first words; your agents; and, on a phone, your recent chats (the Mac has them in the
// sidebar). Only your own things, each section only when it has something: a quiet day shows nothing here.
// Two columns from 980px. It is a glance, not a feed: everything is elsewhere in the app too.
import { Fragment, useEffect, useState } from 'react';
import { api, useApi, useEvents } from '../../lib/api.ts';
import { useI18n } from '../../lib/i18n.tsx';
import { Link, useRoute } from '../../lib/router.tsx';
import { scrollBehavior } from '../../lib/viewport.ts';
import { useSession } from '../../lib/session.tsx';
import { cx, Icon, RelTime, toastError } from '../../ui/index.tsx';
import { ApprovalCard, QuestionCard } from '../../agent/parts.tsx';
import { OneAtATime } from '../../agent/OneAtATime.tsx';
import type { NeedItem } from '../../agent/needs.ts';
import { useSummary } from '../../lib/summary.ts';
import { AgentFace, agentHref, agentName, type AgentBrief } from '../../shell/Agents.tsx';
import type { Approval, Question } from '../../agent/useJob.ts';

interface AgentInfo extends AgentBrief {
  open: number;
  last: { text: string; at: string } | null;
}
interface Resident {
  needs: { approvals: (Approval & { jobTitle: string; threadId: string | null })[]; questions: (Question & { jobTitle: string; threadId: string | null })[] };
  agents: AgentInfo[];
}
interface Today {
  events: { id: string; at: string; title: string; threadId: string | null }[];
  reminders: { id: string; text: string; at: string; status: 'pending' | 'sent' }[];
  running: { id: string; title: string; threadId: string; status: string; at: string }[];
  finished: { id: string; title: string; kind: string; at: string; said: string; failed: boolean }[];
  /** Today on this Mac (Calendar, Reminders, Mail), when switched on: timed items have at. */
  mac?: { at?: string; text: string; kind?: 'event' | 'reminder' | 'mail' }[];
}
interface Chat {
  id: string;
  title: string;
  updated_at: string;
  last_status: string | null;
  unread?: number;
  kind?: string;
}

const SHOWN_NEEDS = 3;
const GLANCE_KEY = 'sullam.homeGlance';

/** Whether Home had something to show last time, so the page starts in the right shape (Home.tsx). */
export function hadGlance(): boolean {
  try {
    return localStorage.getItem(GLANCE_KEY) === '1';
  } catch {
    return false;
  }
}

export function HomePhone({ wide = false, onContent }: { wide?: boolean; onContent?: (has: boolean) => void }) {
  const { t, num, lang } = useI18n();
  const route = useRoute();
  const { me } = useSession();
  const page = useApi<Resident>('resident');
  const summary = useSummary();
  const [oneByOne, setOneByOne] = useState(false);
  const today = useApi<Today>('resident/today');
  const chats = useApi<{ threads: Chat[] }>(wide ? null : 'threads?limit=6&projects=none');
  useEvents(me?.user ? [`user:${me.user.id}`] : null, (ev) => {
    // thread.row is for the sidebar's list: what it says also comes as job.updated or thread.changed.
    if ((/^(approval|question|threads?|job|reminder|notice|notification)\./.test(ev.type) && ev.type !== 'thread.row') || ev.type === 'job.done') {
      void page.reload(true);
      void today.reload(true);
      if (!wide) void chats.reload(true);
    }
  });
  const d = page.data;
  const td = today.data;
  // A job-limit toast opens this section (issue 675). It only exists once today's list has arrived.
  useEffect(() => {
    if (route.query.get('at') !== 'working-now') return;
    document.getElementById('working-now')?.scrollIntoView({ behavior: scrollBehavior(), block: 'start' });
  }, [route, td?.running.length]);
  // Everything waiting on this person, not only the agent's: the sheet that goes through it one at a time.
  const allNeeds = (summary.needsYou || []) as NeedItem[];
  const needs = d ? [...d.needs.approvals.map((a) => ({ kind: 'approval' as const, a })), ...d.needs.questions.map((q) => ({ kind: 'question' as const, q }))] : [];
  const agents = (d?.agents || []).filter((a) => a.status === 'on');
  const shownThreads = new Set([...(td?.running || []).map((j) => j.threadId), ...(td?.finished || []).map((f) => f.id)]);
  const list = (chats.data?.threads || []).filter((c) => !shownThreads.has(c.id)).slice(0, 5);
  // Sullam's own and the Mac's, in time order; the Mac's items without a time (all day, overdue, unread mail) last.
  const macItems = td?.mac || [];
  const dayItems = [
    ...[...(td?.events || []).map((e) => ({ kind: 'event' as const, at: e.at, e })), ...(td?.reminders || []).map((r) => ({ kind: 'reminder' as const, at: r.at, r })), ...macItems.filter((m) => m.at).map((m, i) => ({ kind: 'mac' as const, at: m.at!, m, key: `mac${i}` }))].sort((a, b) => a.at.localeCompare(b.at)),
    ...macItems.filter((m) => !m.at).map((m, i) => ({ kind: 'mac' as const, at: '', m, key: `macx${i}` })),
  ];
  const has = needs.length + dayItems.length + (td?.running.length || 0) + (td?.finished.length || 0) + agents.length + list.length > 0;
  const loaded = !!d && !!td && (wide || !!chats.data);
  useEffect(() => {
    if (!loaded) return;
    try {
      localStorage.setItem(GLANCE_KEY, has ? '1' : '0');
    } catch {
      /* private browsing: the page starts centred */
    }
    onContent?.(has);
  }, [loaded, has, onContent]);
  // The sheet outlives the section that opened it: answering the last card empties the section, and Home with it.
  const sheet = oneByOne && <OneAtATime items={allNeeds} onClose={() => setOneByOne(false)} />;
  if (!loaded || !has) return sheet || null;

  const time = (iso: string) => new Date(iso).toLocaleTimeString(lang === 'ar' ? 'ar-AE' : 'en-GB', { hour: '2-digit', minute: '2-digit' });
  // The Mac's lines come in English; the unread count and "Overdue" are said in the page's language.
  const macText = (m: NonNullable<Today['mac']>[number]) => {
    const unread = m.kind === 'mail' ? Number(/^(\d+)/.exec(m.text)?.[1] || 0) : 0;
    if (unread) return t(unread === 1 ? '1 unread email' : `${num(unread)} unread emails`, unread === 1 ? 'رسالة واحدة غير مقروءة' : `${num(unread)} رسائل غير مقروءة`);
    return m.text.replace(/^Overdue: /, '').replace(/ \(all day\)$/, '');
  };
  const done = async (id: string) => {
    try {
      await api(`resident/reminders/${id}/done`, { body: {} });
      void today.reload(true);
    } catch (e) {
      toastError(e);
    }
  };

  const needsSec = needs.length > 0 && (
    <section className="hp-sec">
      <div className="hp-head">
        <h2>
          {t('Needs you', 'بانتظارك')}
          <span className="hp-count">{num(needs.length)}</span>
        </h2>
        <span className="hp-head-acts">
          {allNeeds.length > 1 && (
            <button type="button" className="hp-all" onClick={() => setOneByOne(true)}>
              {t('One at a time', 'واحدًا تلو الآخر')}
            </button>
          )}
          {needs.length > SHOWN_NEEDS && (
            <Link to="/activity?tab=needs" className="hp-all">
              {t(`All ${needs.length}`, `الكل ${needs.length}`)}
            </Link>
          )}
        </span>
      </div>
      {needs.slice(0, SHOWN_NEEDS).map((n) =>
        n.kind === 'approval' ? (
          <div key={n.a.id} className="hp-need">
            {n.a.threadId ? (
              <Link to={`/chat/${n.a.threadId}`} className="hp-from ellipsis">
                {n.a.jobTitle}
              </Link>
            ) : (
              <span className="hp-from ellipsis">{n.a.jobTitle}</span>
            )}
            <ApprovalCard a={n.a} onDone={() => void page.reload(true)} />
          </div>
        ) : (
          <div key={n.q.id} className="hp-need">
            <span className="hp-from ellipsis">{n.q.jobTitle}</span>
            <QuestionCard q={n.q} onDone={() => void page.reload(true)} />
          </div>
        ),
      )}
    </section>
  );

  const todaySec = dayItems.length > 0 && (
    <section className="hp-sec">
      <div className="hp-head">
        <h2>{t('Today', 'اليوم')}</h2>
        <Link to="/agent?tab=reminders" className="hp-all">
          {t('Reminders', 'التذكيرات')}
        </Link>
      </div>
      <div className="hp-list">
        {dayItems.map((x) =>
          x.kind === 'mac' ? (
            <div key={x.key} className="hp-row">
              <span className="hp-ico" aria-hidden>
                <Icon name={x.m.kind === 'mail' ? 'mail' : x.m.kind === 'reminder' ? 'alarm-clock' : 'calendar-clock'} size={16} />
              </span>
              <span className="hp-txt">
                <b className="ellipsis" dir="auto">
                  {macText(x.m)}
                </b>
                <span>{x.at ? <span dir="ltr">{time(x.at)}</span> : x.m.kind === 'mail' ? t('Mail on this Mac', 'البريد على هذا الـMac') : /^Overdue: /.test(x.m.text) ? t('Overdue', 'متأخر') : / \(all day\)$/.test(x.m.text) ? t('All day', 'طوال اليوم') : t('Today', 'اليوم')}</span>
              </span>
            </div>
          ) : x.kind === 'event' ? (
            <Link key={x.e.id} to={x.e.threadId ? `/chat/${x.e.threadId}` : '/agent?tab=reminders'} className="hp-row">
              <span className="hp-ico" aria-hidden>
                <Icon name="calendar-clock" size={16} />
              </span>
              <span className="hp-txt">
                <b className="ellipsis" dir="auto">
                  {x.e.title}
                </b>
                <span dir="ltr" className="hp-time">
                  {time(x.e.at)}
                </span>
              </span>
            </Link>
          ) : (
            <div key={x.r.id} className="hp-row">
              <span className={cx('hp-ico', x.r.status === 'sent' && 'due')} aria-hidden>
                <Icon name="alarm-clock" size={16} />
              </span>
              <span className="hp-txt">
                <b className="ellipsis" dir="auto">
                  {x.r.text}
                </b>
                <span>{x.r.status === 'sent' ? t('Due, not done yet', 'حان موعده ولم يُنجز بعد') : <span dir="ltr">{time(x.r.at)}</span>}</span>
              </span>
              <button type="button" className="btn sm ghost" onClick={() => void done(x.r.id)} aria-label={t(`Mark done: ${x.r.text}`, `تعليم كمنجز: ${x.r.text}`)}>
                <Icon name="check" size={14} />
                {t('Done', 'تم')}
              </button>
            </div>
          ),
        )}
      </div>
    </section>
  );

  const runningSec = (td?.running.length || 0) > 0 && (
    <section className="hp-sec" id="working-now">
      <div className="hp-head">
        <h2>
          {t('Working now', 'يعمل الآن')}
          <span className="hp-count">{num(td!.running.length)}</span>
        </h2>
      </div>
      <div className="hp-list">
        {td!.running.map((j) => (
          <Link key={j.id} to={`/chat/${j.threadId}`} className="hp-row">
            <span className="hp-ico" aria-hidden>
              <span className={cx('dot', j.status === 'waiting' ? 'accent' : 'live')} />
            </span>
            <span className="hp-txt">
              <b className="ellipsis" dir="auto">
                {j.title}
              </b>
              <span>{j.status === 'waiting' ? t('Waiting for you', 'بانتظارك') : j.status === 'queued' ? t('Up next', 'التالي') : <RelTime at={j.at} />}</span>
            </span>
          </Link>
        ))}
      </div>
    </section>
  );

  const awaySec = (td?.finished.length || 0) > 0 && (
    <section className="hp-sec">
      <div className="hp-head">
        <h2>{t('While you were away', 'أثناء غيابك')}</h2>
      </div>
      <div className="hp-list">
        {td!.finished.map((f) => (
          <Link key={f.id} to={`/chat/${f.id}`} className="hp-row">
            <span className={cx('hp-ico', f.failed && 'bad')} aria-hidden>
              <Icon name={f.failed ? 'circle-x' : f.kind === 'task' || f.kind === 'agent' ? 'bot' : 'message-circle'} size={16} />
            </span>
            <span className="hp-txt">
              <b className="ellipsis hp-bold" dir="auto">
                {f.title}
              </b>
              <span className="ellipsis" dir="auto">
                {f.failed ? t('It stopped before the end. Open it to see why.', 'توقف قبل النهاية. افتحه لترى السبب.') : f.said || <RelTime at={f.at} />}
              </span>
            </span>
            <span className="side-unread" />
          </Link>
        ))}
      </div>
    </section>
  );

  const agentsSec = agents.length > 0 && (
    <section className="hp-sec">
      <div className="hp-head">
        <h2>
          {t('Your assistants', 'مساعدوك')}
          <span className="hp-count">{num(agents.length)}</span>
        </h2>
        <Link to="/agent" className="hp-all">
          {t('All', 'الكل')}
        </Link>
      </div>
      <div className="hp-list">
        {agents.map((a) => {
          const line = a.open > 0 ? t('Working now', 'يعمل الآن') : a.last ? a.last.text : a.purpose || t('Nothing yet', 'لا شيء بعد');
          // Its conversation, where its work and reports are.
          return (
            <Link key={a.id} to={agentHref(a)} className="hp-row">
              <span className="hp-av" aria-hidden>
                <AgentFace a={a} size={36} />
              </span>
              <span className="hp-txt">
                <b className="ellipsis">{agentName(a, t)}</b>
                <span className={cx('ellipsis', a.open > 0 && 'hp-live')} dir="auto">
                  {line}
                </span>
              </span>
              {a.open === 0 && a.last && <RelTime at={a.last.at} className="tiny muted" />}
            </Link>
          );
        })}
      </div>
    </section>
  );

  const recentSec = !wide && list.length > 0 && (
    <section className="hp-sec">
      <div className="hp-head">
        <h2>{t('Recent', 'الأخيرة')}</h2>
      </div>
      <div className="hp-list">
        {list.map((c) => {
          const state = c.last_status === 'waiting' ? 'needs' : c.last_status === 'running' || c.last_status === 'queued' ? 'working' : (c.unread || 0) > 0 ? 'unread' : null;
          return (
            <Link key={c.id} to={c.kind === 'meeting' ? `/meeting/${c.id}` : `/chat/${c.id}`} className="hp-row">
              <span className="hp-ico" aria-hidden>
                <Icon name={c.kind === 'meeting' ? 'users' : 'message-circle'} size={16} />
              </span>
              <span className="hp-txt">
                <b className={cx('ellipsis', state === 'unread' && 'hp-bold')} dir="auto">
                  {c.title}
                </b>
                <span className="tiny muted">{state === 'needs' ? t('Waiting for you', 'بانتظارك') : state === 'working' ? t('Working', 'قيد العمل') : <RelTime at={c.updated_at} />}</span>
              </span>
              {state === 'needs' && <span className="dot accent" />}
              {state === 'working' && <span className="dot live" />}
              {state === 'unread' && <span className="side-unread" />}
            </Link>
          );
        })}
      </div>
    </section>
  );

  // Wide: what needs you and the day on the left, the work and your assistants on the right.
  if (wide) {
    const left = [needsSec, todaySec].filter(Boolean);
    const right = [runningSec, awaySec, agentsSec].filter(Boolean);
    return (
      <div className={cx('hp wide', (!left.length || !right.length) && 'one')}>
        {left.length > 0 && <div className="hp-col">{left.map((x, i) => <Fragment key={i}>{x}</Fragment>)}</div>}
        {right.length > 0 && <div className="hp-col">{right.map((x, i) => <Fragment key={i}>{x}</Fragment>)}</div>}
      </div>
    );
  }
  return (
    <div className="hp">
      {sheet}
      {todaySec}
      {needsSec}
      {runningSec}
      {awaySec}
      {agentsSec}
      {recentSec}
    </div>
  );
}
