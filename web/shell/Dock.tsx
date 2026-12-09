// The right-hand panel beside the page (shell/panel.ts holds its state). Three tabs:
//   Work       the plan, steps, approvals and proof behind one answer
//   Side chat  a chat about the conversation on screen: it reads that conversation and the person's
//              memory, and nothing said in it is added to the conversation
//   Files      what the conversation has gathered: attachments and the sources its answers used
// Side chat and Files appear only while a conversation is on screen.
import '../agent/agent.css';
import '../pages/home/home.css';
import { useMemo } from 'react';
import { api, useApi, useEvents } from '../lib/api.ts';
import { useI18n } from '../lib/i18n.tsx';
import { navigate } from '../lib/router.tsx';
import { useMedia } from '../lib/viewport.ts';
import { useSession } from '../lib/session.tsx';
import type { AttachmentBrief, Citation } from '../lib/types.ts';
import { cx, Icon, Loading, ErrorNote, RelTime, Seg, toastError } from '../ui/index.tsx';
import { JobPanel } from '../agent/JobPanel.tsx';
import { Composer } from '../agent/Composer.tsx';
import { CitationList } from '../agent/parts.tsx';
import { FileTile, attKind, openAttachment, useAttText } from '../agent/attachments.tsx';
import { ChatPage } from '../pages/home/Chat.tsx';
import { closeDock, openDock, useAsksInChat, useDock, type DockTab } from './panel.ts';

export function Dock() {
  const { t } = useI18n();
  const dock = useDock();
  // A step or question that waits is answered in the chat beside this panel when that chat shows it. Under
  // 1121px the panel lies over the page (styles/shell.css), so there the cards stay here.
  const shownInChat = useAsksInChat(dock.jobId);
  const over = useMedia('(max-width: 1120px)');
  const asksInChat = useMemo(() => new Set(over ? [] : shownInChat.split(' ').filter(Boolean)), [shownInChat, over]);
  const tabs: { id: DockTab; label: string; icon: string }[] = [
    { id: 'work', label: t('Work', 'العمل'), icon: 'list-checks' },
    ...(dock.threadId
      ? ([
          { id: 'side', label: t('Side chat', 'محادثة جانبية'), icon: 'messages-square' },
          { id: 'files', label: t('Files', 'الملفات'), icon: 'folder-open' },
        ] as const)
      : []),
  ];
  return (
    <div className="dock">
      <div className="dock-head">
        {tabs.length > 1 ? (
          <Seg className="dock-tabs" options={tabs} value={dock.tab} onChange={(tab) => openDock(tab)} />
        ) : (
          <b className="dock-title">
            <Icon name="list-checks" />
            {t('Work', 'العمل')}
          </b>
        )}
        <span className="grow" />
        <button className="btn icon sm ghost" onClick={closeDock} title={t('Close the panel', 'إغلاق اللوحة')} aria-label={t('Close the panel', 'إغلاق اللوحة')}>
          <Icon name="x" />
        </button>
      </div>
      <div className="dock-body">
        {dock.tab === 'side' && dock.threadId ? (
          <SideChats key={dock.threadId} threadId={dock.threadId} sideId={dock.sideId} />
        ) : dock.tab === 'files' && dock.threadId ? (
          <ThreadFiles key={dock.threadId} threadId={dock.threadId} />
        ) : dock.jobId ? (
          <JobPanel key={dock.jobId} jobId={dock.jobId} embedded asksInChat={asksInChat} />
        ) : (
          <div className="dock-intro">
            <Icon name="list-checks" />
            <b>{t('Nothing is open here yet', 'لا شيء مفتوح هنا بعد')}</b>
            <p>{t('When Sullam works on an answer, its plan, steps and approvals are shown here.', 'حين يعمل سُلّم على إجابة، تظهر هنا خطته وخطواته وطلبات الموافقة.')}</p>
          </div>
        )}
      </div>
    </div>
  );
}

interface SideItem {
  id: string;
  title: string;
  updated_at: string;
  last_status: string | null;
}

/** The Side chat tab: the open side chat, or the earlier ones and a box that starts a new one. */
function SideChats({ threadId, sideId }: { threadId: string; sideId: string | null }) {
  const { t } = useI18n();
  const { me } = useSession();
  const { data, reload } = useApi<{ sides: SideItem[] }>(`threads/${threadId}/sides`);
  useEvents([`user:${me?.user?.id}`], (ev) => {
    if (ev.type.startsWith('job.')) reload(true);
  });
  const sides = data?.sides || [];

  if (sideId) {
    const open = sides.find((s) => s.id === sideId);
    // Kept as a chat of its own: it joins the history, and still reads the conversation it came from.
    const keep = async () => {
      try {
        await api(`threads/${sideId}`, { method: 'PATCH', body: { kind: 'chat' } });
        window.dispatchEvent(new Event('sullam:threads'));
        navigate(`/chat/${sideId}`);
      } catch (e) {
        toastError(e);
      }
    };
    return (
      <div className="dock-side">
        <div className="dock-sub">
          <button className="btn icon sm ghost" onClick={() => openDock('side', { sideId: null })} title={t('Side chats', 'المحادثات الجانبية')} aria-label={t('Back to the side chats', 'العودة إلى المحادثات الجانبية')}>
            <Icon name="arrow-left" className="flip-rtl" />
          </button>
          <b className="grow ellipsis" dir="auto">
            {open?.title || t('Side chat', 'محادثة جانبية')}
          </b>
          <button className="btn icon sm ghost" onClick={keep} title={t('Keep as a chat of its own', 'الاحتفاظ بها كمحادثة مستقلة')} aria-label={t('Keep as a chat of its own', 'الاحتفاظ بها كمحادثة مستقلة')}>
            <Icon name="arrow-up-right" className="flip-rtl" />
          </button>
        </div>
        <ChatPage key={sideId} id={sideId} variant="side" />
      </div>
    );
  }

  return (
    <div className="dock-side">
      <div className="dock-scroll">
        <div className="dock-intro">
          <Icon name="messages-square" />
          <b>{t('Ask on the side', 'اسأل على الهامش')}</b>
          <p>{t('A side chat reads this conversation and your memory. What you say here stays out of the main chat.', 'تقرأ المحادثة الجانبية هذه المحادثة وذاكرتك، ولا يُضاف ما تقوله هنا إلى المحادثة الرئيسية.')}</p>
        </div>
        {sides.length > 0 && (
          <div className="dock-list">
            <div className="caps">{t('Earlier side chats', 'محادثات جانبية سابقة')}</div>
            {sides.map((s) => (
              <button key={s.id} className="dock-row" onClick={() => openDock('side', { sideId: s.id })}>
                <Icon name="messages-square" />
                <span className="grow ellipsis" dir="auto">
                  {s.title}
                </span>
                {s.last_status === 'waiting' && <span className="dot accent" title={t('Waiting for you', 'بانتظارك')} />}
                {(s.last_status === 'running' || s.last_status === 'queued') && <span className="dot live" title={t('Working', 'قيد العمل')} />}
                <RelTime at={s.updated_at} className="tiny muted" />
              </button>
            ))}
          </div>
        )}
      </div>
      <div className="dock-foot">
        <Composer
          compact
          sideOf={threadId}
          placeholder={t('Ask about this conversation…', 'اسأل عن هذه المحادثة…')}
          onSent={(r) => {
            reload(true);
            openDock('side', { sideId: r.threadId });
          }}
        />
      </div>
    </div>
  );
}

/** The Files tab: what the person attached to the conversation, and the sources its answers used. */
export function ThreadFiles({ threadId }: { threadId: string }) {
  const { t, num } = useI18n();
  const text = useAttText();
  const { data, error, loading, reload } = useApi<{ attachments: AttachmentBrief[]; sources: Citation[] }>(`threads/${threadId}/files`);
  useEvents([`thread:${threadId}`], (ev) => {
    if (ev.type === 'message.added') reload(true);
  });
  if (loading && !data) return <div className="dock-scroll"><Loading lines={4} /></div>;
  if (error && !data) return <div className="dock-scroll"><ErrorNote error={error} onRetry={() => reload()} /></div>;
  const files = data?.attachments || [];
  const sources = (data?.sources || []).map((s, i) => ({ ...s, n: i + 1 }));
  if (!files.length && !sources.length)
    return (
      <div className="dock-intro">
        <Icon name="folder-open" />
        <b>{t('Nothing gathered yet', 'لم يُجمع شيء بعد')}</b>
        <p>{t('Files and links you attach, and the sources Sullam reads for its answers, are listed here.', 'تُدرج هنا الملفات والروابط التي ترفقها، والمصادر التي يقرؤها سُلّم لإجاباته.')}</p>
      </div>
    );
  return (
    <div className="dock-scroll">
      {files.length > 0 && (
        <section className="dock-list">
          <div className="caps">{t(`Attached · ${num(files.length)}`, `المرفقات · ${num(files.length)}`)}</div>
          {files.map((a) => (
            <button key={a.id} className={cx('dock-row', 'dock-file')} onClick={() => openAttachment(a.id)}>
              <FileTile kind={attKind(a)} size="sm" />
              <span className="grow dock-file-txt">
                <span className="ellipsis" dir="auto">
                  {a.kind === 'link' ? a.title || a.name : a.name}
                </span>
                <span className="tiny muted ellipsis" dir="auto">
                  {text(a, true)}
                </span>
              </span>
            </button>
          ))}
        </section>
      )}
      {sources.length > 0 && (
        <section className="dock-list">
          <div className="caps">{t(`Sources · ${num(sources.length)}`, `المصادر · ${num(sources.length)}`)}</div>
          <CitationList citations={sources} />
        </section>
      )}
    </div>
  );
}
