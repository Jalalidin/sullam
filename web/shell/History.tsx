// The sidebar's list wherever the page has none of its own: the person's assistants, their projects, the
// tasks handed to Sullam, then the conversation history (pinned first, then today, the last week and older). Chats
// in a project are listed in the project, not here.
import { useEffect, useMemo, useRef, useState } from 'react';
import { useApi, useEvents, useOnReconnect } from '../lib/api.ts';
import { useI18n } from '../lib/i18n.tsx';
import { Link, type Route } from '../lib/router.tsx';
import { useSession } from '../lib/session.tsx';
import { api } from '../lib/api.ts';
import { navigate } from '../lib/router.tsx';
import { cx, Dropdown, Icon, LoadError, type MenuItem, toastError } from '../ui/index.tsx';
import { ArchivedChats, archiveChat, chatsChanged, deleteChat, importedLabel, restoreChat, useLongPress } from './chats.tsx';
import { MoveToProject, NameField, ProjectsGroup, projectsChanged } from './Projects.tsx';
import { HISTORY, TASK_LIST, dropRow, keepLists, patchRows, readLists, type RowLike } from '../lib/thread-rows.ts';
import { AgentsGroup } from './Agents.tsx';
import { useWorkMode } from './workMode.ts';

interface ThreadItem {
  id: string;
  title: string;
  pinned: number;
  updated_at: string;
  desk_id: string | null;
  last_status: string | null;
  /** Answers that came after the person last had it open. */
  unread?: number;
  /** branch: a copy of another conversation that continues on its own. */
  kind?: 'chat' | 'branch' | 'side' | 'task' | 'meeting' | 'agent';
  /** Brought in from another assistant's export (Settings → General → Bring your chats). */
  imported_from?: 'chatgpt' | 'claude' | 'sullam' | null;
  /** Found by a search among what the person archived (#779). */
  inArchive?: boolean;
}
// How many tasks the sidebar lists before "All", which opens the rest (up to 40) in place.
const TASKS = 5;
const TASK_RULE = TASK_LIST(40);
type Lists = { threads: ThreadItem[]; tasks: ThreadItem[] };

export function History({ route }: { route: Route }) {
  const { t } = useI18n();
  const { me } = useSession();
  const userId = me?.user?.id;
  const loaded = useApi<{ threads: ThreadItem[] }>(`threads?limit=${HISTORY.limit}&projects=none`);
  const { error, reload } = loaded;
  // Tasks the agent works on by itself have their own group above the chats.
  const tasks = useApi<{ threads: ThreadItem[] }>(`threads?kind=task&limit=${TASK_RULE.limit}`);
  // The lists as they were last drawn on this device, shown at once until the first load is in.
  const [kept] = useState(() => readLists<Lists>(userId));
  const data = useMemo(() => loaded.data ?? (kept ? { threads: kept.threads } : undefined), [loaded.data, kept]);
  const taskRows = tasks.data?.threads ?? kept?.tasks ?? [];
  useEffect(() => {
    if (loaded.data && tasks.data) keepLists(userId, { threads: loaded.data.threads, tasks: tasks.data.threads });
  }, [userId, loaded.data, tasks.data]);
  // Both lists again, once, after things settle: on a new live line, or when a line left a full list (one
  // further down now belongs in it).
  const again = useRef<ReturnType<typeof setTimeout>>(undefined);
  const reloadSoon = () => {
    clearTimeout(again.current);
    again.current = setTimeout(() => {
      reload(true);
      tasks.reload(true);
    }, 300);
  };
  useEffect(() => () => clearTimeout(again.current), []);
  const [allTasks, setAllTasks] = useState(false);
  // In Chat (desktop app) the assistants and their tasks are left out (shell/workMode.ts).
  const chat = useWorkMode() === 'chat';
  const [q, setQ] = useState('');
  // Which chats to show: all, or only those waiting for the person, still working, or not yet read.
  const [only, setOnly] = useState<'all' | 'needs' | 'working' | 'unread'>('all');
  const [renaming, setRenaming] = useState<string | null>(null);
  const [moving, setMoving] = useState<ThreadItem | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const personal = me?.workspace?.kind === 'personal';
  // The filter also finds what was said (stage 7E): conversations whose messages mention the words, with the
  // passage that matched; titles are matched here as before.
  const [said, setSaid] = useState<{ q: string; hits: (Pick<ThreadItem, 'id' | 'title' | 'kind' | 'updated_at' | 'imported_from'> & { archived?: boolean; snippet: string })[] } | null>(null);
  useEffect(() => {
    const term = q.trim();
    if (term.length < 2) return void setSaid(null);
    const id = setTimeout(() => {
      api<{ hits: NonNullable<typeof said>['hits'] }>(`threads/search?q=${encodeURIComponent(term)}`)
        .then((r) => setSaid({ q: term, hits: r.hits }))
        .catch(() => {});
    }, 220);
    return () => clearTimeout(id);
  }, [q]);
  const snippets = useMemo(() => new Map(said && said.q === q.trim() ? said.hits.map((h) => [h.id, nearMatch(h.snippet, q)] as const) : []), [said, q]);
  // One conversation's line changed: it is put in place in each list (thread-rows.ts). Work going on in a
  // conversation changes its line only when it starts, waits or ends, so the lists are not loaded again.
  const patch = (change: (list: ThreadItem[], rule: typeof HISTORY) => { list: ThreadItem[]; short: boolean }) => {
    const apply = (rule: typeof HISTORY) => (d: { threads: ThreadItem[] } | undefined) => {
      if (!d) return d!;
      const r = change(d.threads, rule);
      if (r.short) reloadSoon();
      return r.list === d.threads ? d : { ...d, threads: r.list };
    };
    loaded.setData(apply(HISTORY));
    tasks.setData(apply(TASK_RULE));
  };
  useEvents(
    [`user:${userId}`],
    (ev) => {
      if (ev.type === 'thread.row') patch((list, rule) => patchRows(list, ev.data as RowLike, rule));
      else if (ev.type === 'thread.deleted') patch((list, rule) => dropRow(list, ev.data?.id, rule));
      // Many at once (chats brought in, or an import removed): both lists are read again, once.
      else if (ev.type === 'threads.changed') reloadSoon();
    },
    !!userId,
  );
  // On the live line (when it first comes up, and after a drop): what changed before is read once. Changes
  // made on this page (rename, pin, archive, branch, a move) come back as thread.row or thread.deleted, and
  // many at once (an import) as threads.changed.
  useOnReconnect(reloadSoon);
  const current = route.path.startsWith('/chat/') || route.path.startsWith('/meeting/') ? route.parts[1] : null;

  const groups = useMemo(() => {
    const list = (data?.threads || []).filter((th) => (!q || th.title.toLowerCase().includes(q.toLowerCase()) || snippets.has(th.id)) && (only === 'all' || stateOf(th) === only));
    const day = 86400000;
    const startToday = new Date().setHours(0, 0, 0, 0);
    const g: { id: string; label: string; items: ThreadItem[] }[] = [
      { id: 'pinned', label: t('Pinned', 'المثبّتة'), items: [] },
      { id: 'today', label: t('Today', 'اليوم'), items: [] },
      { id: 'week', label: t('Previous 7 days', 'آخر 7 أيام'), items: [] },
      { id: 'older', label: t('Older', 'أقدم'), items: [] },
    ];
    for (const th of list) {
      const at = new Date(th.updated_at).getTime();
      if (th.pinned) g[0].items.push(th);
      else if (at >= startToday) g[1].items.push(th);
      else if (at >= startToday - 7 * day) g[2].items.push(th);
      else g[3].items.push(th);
    }
    // Conversations further back than the list goes, found by what was said in them.
    if (q && only === 'all' && said && said.q === q.trim()) {
      const listed = new Set((data?.threads || []).map((th) => th.id));
      g.push({ id: 'said', label: t('Further back', 'أقدم من ذلك'), items: said.hits.filter((h) => !listed.has(h.id) && !h.archived).map(({ archived, ...h }) => ({ ...h, pinned: 0, desk_id: null, last_status: null })) });
      // What the person archived, found by its words, in a group of its own with Restore in its menu (#779).
      g.push({ id: 'archived', label: t('Archived', 'المؤرشفة'), items: said.hits.filter((h) => !listed.has(h.id) && h.archived).map(({ archived, ...h }) => ({ ...h, inArchive: true, pinned: 0, desk_id: null, last_status: null })) });
    }
    return g.filter((x) => x.items.length);
  }, [data, q, t, only, snippets, said]);
  const counts = useMemo(() => {
    const c = { needs: 0, working: 0, unread: 0 };
    for (const th of data?.threads || []) {
      const s = stateOf(th);
      if (s) c[s]++;
    }
    return c;
  }, [data]);

  const taskList = taskRows;
  const rename = async (th: ThreadItem, title: string | null) => {
    setRenaming(null);
    if (!title) return;
    try {
      await api(`threads/${th.id}`, { method: 'PATCH', body: { title } });
      chatsChanged();
    } catch (e) {
      toastError(e);
    }
  };
  const pin = async (th: ThreadItem) => {
    await api(`threads/${th.id}`, { method: 'PATCH', body: { pinned: !th.pinned } });
    chatsChanged();
  };
  // Leaving the conversation on screen when it goes: there is nothing left there to read.
  const gone = (th: ThreadItem) => current === th.id && navigate('/');
  const restore = async (th: ThreadItem) => {
    if (!(await restoreChat(th, t))) return;
    setSaid((s) => s && { ...s, hits: s.hits.map((h) => (h.id === th.id ? { ...h, archived: false } : h)) });
  };
  const menu = (th: ThreadItem): MenuItem[] =>
    th.inArchive
      ? [
          { icon: <Icon name="archive-restore" />, label: t('Restore', 'استعادة'), onClick: () => void restore(th) },
          ...(th.kind === 'meeting' ? [] : [{ icon: <Icon name="trash-2" />, label: t('Delete', 'حذف'), danger: true, onClick: async () => (await deleteChat(th, t, personal)) && gone(th) }]),
        ]
      : [
    { icon: <Icon name="pencil-line" />, label: t('Rename', 'إعادة التسمية'), onClick: () => setRenaming(th.id) },
    ...(th.kind === 'task' ? [] : [{ icon: <Icon name={th.pinned ? 'pin-off' : 'pin'} />, label: th.pinned ? t('Unpin', 'إلغاء التثبيت') : t('Pin', 'تثبيت'), onClick: () => void pin(th) }]),
    ...(th.kind === 'chat' || th.kind === 'branch' ? [{ icon: <Icon name="folder" />, label: t('Move to a project…', 'نقل إلى مشروع…'), onClick: () => setMoving(th) }] : []),
    { divider: true },
    { icon: <Icon name="archive" />, label: t('Archive', 'أرشفة'), onClick: async () => (await archiveChat(th, t)) && gone(th) },
    ...(th.kind === 'meeting' ? [] : [{ icon: <Icon name="trash-2" />, label: t('Delete', 'حذف'), danger: true, onClick: async () => (await deleteChat(th, t, personal)) && gone(th) }]),
        ];
  const row = (th: ThreadItem, icon: React.ReactNode) =>
    renaming === th.id ? (
      <NameField key={th.id} className="side-name" initial={th.title} label={t('Name of the chat', 'اسم المحادثة')} onDone={(n) => void rename(th, n)} />
    ) : (
      <ChatRow key={th.id} th={th} on={current === th.id} icon={icon} status={status(th)} items={menu(th)} snippet={q && !th.title.toLowerCase().includes(q.toLowerCase()) ? snippets.get(th.id) : undefined} />
    );
  const status = (th: ThreadItem) => {
    const s = stateOf(th);
    return (
      <>
        {s === 'needs' && <span className="dot accent" title={t('Waiting for you', 'بانتظارك')} />}
        {s === 'working' && <span className="dot live" title={t('Working', 'قيد العمل')} />}
        {s === 'unread' && <span className="side-unread" title={t('A new answer you have not read', 'إجابة جديدة لم تقرأها')} />}
      </>
    );
  };

  return (
    <div className="side-body side-history">
      {!chat && <AgentsGroup route={route} />}
      <ProjectsGroup route={route} />
      {!chat && taskList.length > 0 && (
        <div className="side-group side-tasks">
          <div className="caps">
            <span className="grow">{t('Tasks', 'المهام')}</span>
            {taskList.length > TASKS && (
              <button type="button" className="side-all" onClick={() => setAllTasks(!allTasks)} aria-expanded={allTasks}>
                {allTasks ? t('Less', 'أقل') : t('All', 'الكل')}
              </button>
            )}
          </div>
          {(allTasks ? taskList : taskList.slice(0, TASKS)).map((th) => row({ ...th, kind: 'task' }, <Icon name="bot" />))}
        </div>
      )}
      {counts.needs + counts.working + counts.unread > 0 && (
        <div className="side-states" role="group" aria-label={t('Show', 'عرض')}>
          {(
            [
              ['all', t('All', 'الكل'), 0],
              ['needs', t('Needs you', 'بانتظارك'), counts.needs],
              ['working', t('Working', 'قيد العمل'), counts.working],
              ['unread', t('Unread', 'غير مقروءة'), counts.unread],
            ] as const
          )
            .filter(([id, , n]) => id === 'all' || n > 0 || only === id)
            .map(([id, label, n]) => (
              <button key={id} type="button" className={cx('side-state', only === id && 'on')} aria-pressed={only === id} onClick={() => setOnly(only === id ? 'all' : id)}>
                {label}
                {n > 0 && <span className="side-state-n">{n}</span>}
              </button>
            ))}
        </div>
      )}
      {(data?.threads.length || 0) > 12 && <input className="input side-filter" type="search" placeholder={t('Search chats', 'البحث في المحادثات')} aria-label={t('Search chats: titles and what was said', 'البحث في المحادثات: العناوين وما قيل فيها')} value={q} onChange={(e) => setQ(e.target.value)} />}
      {groups.map((g) => (
        <div key={g.id} className="side-group">
          <div className="caps">{g.label}</div>
          {g.items.map((th) => row(th, th.pinned ? <Icon name="pin" /> : th.kind === 'branch' ? <Icon name="git-branch" /> : th.kind === 'meeting' ? <Icon name="users" /> : th.imported_from ? <Icon name="import" /> : null))}
        </div>
      ))}
      {error && !data && <LoadError compact error={error} onRetry={reload} />}
      {data && !data.threads.length && <p className="side-empty">{t('Your chats will be listed here.', 'ستظهر محادثاتك هنا.')}</p>}
      {data && !!data.threads.length && !groups.length && <p className="side-empty">{t('No chat matches.', 'لا توجد محادثة مطابقة.')}</p>}
      {data && (
        <button type="button" className="side-item side-chat side-archived" onClick={() => setShowArchived(true)}>
          <Icon name="archive" />
          <span className="label">{t('Archived', 'المؤرشفة')}</span>
        </button>
      )}
      <ArchivedChats open={showArchived} onClose={() => setShowArchived(false)} personal={personal} />
      {moving && (
        <MoveToProject
          open
          onClose={() => setMoving(null)}
          threadId={moving.id}
          current={null}
          onMoved={() => {
            setMoving(null);
            chatsChanged();
            projectsChanged();
          }}
        />
      )}
    </div>
  );
}

/** One conversation in the list: a link, with its menu on the "more" button, a right-click or a long press. */
/** What a chat in the list is waiting on: the person, Sullam still at work, or an answer not yet read. */
function stateOf(th: ThreadItem): 'needs' | 'working' | 'unread' | null {
  if (th.last_status === 'waiting') return 'needs';
  if (th.last_status === 'running' || th.last_status === 'queued') return 'working';
  return (th.unread || 0) > 0 ? 'unread' : null;
}

function ChatRow({ th, on, icon, status, items, snippet }: { th: ThreadItem; on: boolean; icon: React.ReactNode; status: React.ReactNode; items: MenuItem[]; snippet?: string }) {
  const { t } = useI18n();
  const hold = useLongPress((el) => el.parentElement?.querySelector<HTMLButtonElement>('.side-proj-btn')?.click());
  const from = th.imported_from ? importedLabel(th.imported_from, t) : '';
  return (
    <div className="side-proj side-row">
      <Link to={th.kind === 'meeting' ? `/meeting/${th.id}` : `/chat/${th.id}`} className={cx('side-item side-chat', on && 'on')} aria-current={on ? 'page' : undefined} title={from || undefined} {...hold}>
        {icon}
        <span className="label" dir="auto">
          {th.title}
          {from && <span className="sr-only"> ({from})</span>}
          {snippet && (
            <small className="side-snip" dir="auto">
              {snippet}
            </small>
          )}
        </span>
        {status}
      </Link>
      <span className="side-proj-more">
        <Dropdown
          items={items}
          trigger={(open, toggle) => (
            <button type="button" className={cx('side-proj-btn', open && 'on')} onClick={toggle} aria-label={t(`Options for ${th.title}`, `خيارات ${th.title}`)} aria-expanded={open} aria-haspopup="menu">
              <Icon name="ellipsis" size={14} />
            </button>
          )}
        />
      </span>
    </div>
  );
}

/** The passage from a little before the first word searched for, so the match shows in one short line. */
function nearMatch(snippet: string, q: string): string {
  // Source numbers ([10]) say nothing out of their answer.
  const text = snippet.replace(/^…\s*/, '').replace(/\s?(?:\[\d{1,3}\])+/g, '');
  const words = (q.normalize('NFKC').match(/[\p{L}\p{N}]+/gu) || []).filter((w) => w.length > 1);
  const lower = text.toLowerCase();
  const at = Math.min(...words.map((w) => lower.indexOf(w.toLowerCase())).filter((i) => i >= 0), Infinity);
  if (!Number.isFinite(at) || at < 16) return text;
  const from = text.lastIndexOf(' ', at - 8);
  return `…${text.slice(from > 0 ? from : at - 8)}`;
}
