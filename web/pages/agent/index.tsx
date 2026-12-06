// An agent (/agent for the first one, /agent/:id for the others): its own conversation and nothing else.
// The person hands it work there, and what it does on its own (a routine, something it watches, the
// phone, a hand-over) shows there too, live while it works and then as its report. Its name at the top
// opens its details beside the conversation (pane.tsx); ?tab= opens them on one part, for older links.
import './agent.css';
import '../../agent/agent.css';
import '../home/home.css';
import { useEffect, useState } from 'react';
import type { AreaDef, PageRoute } from '../../lib/area.ts';
import { AREA } from '../../routes.tsx';
import { useApi } from '../../lib/api.ts';
import { useI18n } from '../../lib/i18n.tsx';
import { Link, navigate, setQuery, type Route } from '../../lib/router.tsx';
import { cx, Icon, LoadError, Loading } from '../../ui/index.tsx';
import { ChatPage } from '../home/Chat.tsx';
import { setSideOpen } from '../../shell/panel.ts';
import { useAgentStatus } from '../../shell/agentStatus.ts';
import { AgentFace, agentHref, agentName, useAgents, type AgentBrief } from '../../shell/Agents.tsx';
import { AgentPane, PARTS, type Part } from './pane.tsx';

export const area: AreaDef = { ...AREA.agent };

export const routes: PageRoute[] = [
  { path: '/agent', area: 'agent', flush: true, render: (_p, route) => <AgentPage id={null} route={route} /> },
  { path: '/agent/:id', area: 'agent', flush: true, render: (p, route) => <AgentPage key={p.id} id={p.id!} route={route} /> },
];

function AgentPage({ id, route }: { id: string | null; route: Route }) {
  const { t } = useI18n();
  const agents = useAgents();
  const thread = route.query.get('thread');
  const asked = route.query.get('tab');
  const part = (PARTS as readonly string[]).includes(asked || '') ? (asked as Part) : null;
  const list = agents.data?.agents;
  const a = list && (thread ? list.find((x) => x.threadId === thread) : id ? list.find((x) => x.id === id) : list.find((x) => x.is_default));
  // Reached through its conversation (/chat/:id sends it here): the agent's own address.
  useEffect(() => {
    if (thread && a) navigate(agentHref(a) + (part ? `?tab=${part}` : ''), { replace: true });
  }, [thread, a, part]);
  const chat = useApi<{ threadId: string }>(a ? `resident/agents/${a.id}/chat` : null);
  const [open, setOpen] = useState(!!part);
  useEffect(() => {
    if (part) setOpen(true);
  }, [part]);
  const close = () => {
    setOpen(false);
    if (part) setQuery('tab', null);
  };
  useEffect(() => {
    if (!open) return;
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && !e.defaultPrevented && !document.querySelector('.modal') && close();
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  });

  if (agents.error) return <div className="page">{<LoadError error={agents.error} onRetry={agents.reload} />}</div>;
  if (!list) return <div className="page"><Loading lines={4} /></div>;
  if (!a) {
    // An archived agent: its conversation stays, to read.
    if (thread) return <ChatPage key={thread} id={thread} agent={{ head: <Head onMenu />, placeholder: t('This assistant is archived', 'هذا المساعد مؤرشف'), note: t('This assistant is archived. What it said stays here to read.', 'هذا المساعد مؤرشف. يبقى ما قاله هنا للقراءة.') }} />;
    return (
      <div className="page">
        <p className="muted">{t('This assistant is no longer here.', 'لم يعد هذا المساعد موجودًا.')}</p>
      </div>
    );
  }
  const threadId = chat.data?.threadId || a.threadId;
  const name = agentName(a, t);
  return (
    <div className={cx('agp', open && 'open')}>
      <div className="agp-main">
        {threadId ? (
          <ChatPage
            key={threadId}
            id={threadId}
            agent={{
              head: <Head a={a} open={open} onToggle={() => (open ? close() : setOpen(true))} onMenu />,
              placeholder: t(`Message ${name}`, `راسل ${name}`),
              note: <Note a={a} />,
            }}
          />
        ) : chat.error ? (
          <div className="page">
            <LoadError error={chat.error} onRetry={chat.reload} />
          </div>
        ) : (
          <div className="page">
            <Loading lines={3} />
          </div>
        )}
      </div>
      {open && threadId && <AgentPane a={a} threadId={threadId} part={part} onClose={close} />}
    </div>
  );
}

/** The agent's name in the middle of the top, which opens its details; on a phone, the menu too. */
function Head({ a, open, onToggle, onMenu }: { a?: AgentBrief; open?: boolean; onToggle?: () => void; onMenu?: boolean }) {
  const { t } = useI18n();
  return (
    <div className="topbar agp-top">
      {onMenu && (
        <button className="btn icon ghost topbar-menu" onClick={() => setSideOpen(true)} aria-label={t('Menu', 'القائمة')}>
          <Icon name="panel-left" className="flip-rtl" />
        </button>
      )}
      {a && onToggle && (
        <button type="button" className={cx('agp-pill', open && 'on')} onClick={onToggle} aria-expanded={!!open} aria-controls="agent-pane" title={open ? t('Hide the details', 'إخفاء التفاصيل') : t('Details', 'التفاصيل')}>
          <AgentFace a={a} size={22} />
          <span className="ellipsis" dir="auto">
            {agentName(a, t)}
          </span>
          <Icon name="chevron-down" size={14} className="agp-pill-chev" />
        </button>
      )}
    </div>
  );
}

/** Under the box: what the agent may do without the person, or why it is not working on its own now. */
function Note({ a }: { a: AgentBrief }) {
  const { t } = useI18n();
  const s = useAgentStatus().data;
  if (a.status === 'paused')
    return (
      <>
        <Icon name="pause" size={12} /> {t('Paused. It answers you here but starts nothing on its own.', 'متوقف مؤقتًا. يرد عليك هنا لكنه لا يبدأ شيئًا بنفسه.')}
      </>
    );
  if (s?.ownPaused)
    return (
      <>
        <Icon name="pause" size={12} /> {t('Today’s limit for work it starts on its own is reached. That waits until midnight; it still answers you here.', 'بلغ عمله الذاتي حدّه اليومي، فينتظر حتى منتصف الليل. ويبقى يرد عليك هنا.')}{' '}
        <Link to="/settings/usage">{t('Usage', 'الاستخدام')}</Link>
      </>
    );
  if (a.is_default && s?.paused)
    return (
      <>
        <Icon name="pause" size={12} /> {t('Paused. Nothing starts on its own until you resume it in the details.', 'متوقف مؤقتًا. لن يبدأ شيء بنفسه حتى تستأنفه من التفاصيل.')}
      </>
    );
  return (
    <>
      <Icon name="shield-check" size={12} /> {t('It works on its own and asks you before it sends or changes anything.', 'يعمل وحده ويستأذنك قبل أن يرسل أو يغيّر أي شيء.')}
    </>
  );
}
