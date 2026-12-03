// Projects in the sidebar and the conversation menu. A project is one person's named group of chats
// and files, with instructions Sullam follows in every chat in it (server/projects). The project pages
// themselves are in pages/projects.
import { useEffect, useRef, useState } from 'react';
import { api, useApi } from '../lib/api.ts';
import { useI18n } from '../lib/i18n.tsx';
import { Link, navigate, type Route } from '../lib/router.tsx';
import { confirmDialog, cx, Dropdown, Icon, Loading, Modal, Spinner, toast, toastError } from '../ui/index.tsx';

export interface ProjectBrief {
  id: string;
  name: string;
  archived: boolean;
  updated_at: string;
  chats: number;
  files: number;
}

export const NAME_MAX = 80;
// How many projects the sidebar lists before "All".
const SHOWN = 5;

/** Says a project was made, renamed, archived or changed its chats, so every list reloads. */
export const projectsChanged = () => window.dispatchEvent(new Event('sullam:projects'));

/** The person's projects (`archived` adds the archived ones); reloads when a project or a chat changes. */
export function useProjects(opts: { archived?: boolean; enabled?: boolean } = {}) {
  const s = useApi<{ projects: ProjectBrief[] }>(opts.enabled === false ? null : `projects${opts.archived ? '?archived=1' : ''}`);
  const reload = s.reload;
  useEffect(() => {
    const on = () => void reload(true);
    window.addEventListener('sullam:projects', on);
    window.addEventListener('sullam:threads', on);
    return () => {
      window.removeEventListener('sullam:projects', on);
      window.removeEventListener('sullam:threads', on);
    };
  }, [reload]);
  return s;
}

export async function createProject(name: string) {
  const r = await api<{ project: ProjectBrief }>('projects', { body: { name } });
  projectsChanged();
  return r.project;
}

export async function renameProject(id: string, name: string) {
  await api(`projects/${id}`, { method: 'PATCH', body: { name } });
  projectsChanged();
}

type T = (en: string, ar: string) => string;

/** Archives after a confirm. Nothing is removed: the chats and files stay, and the project can be restored. */
export async function archiveProject(p: { id: string; name: string }, t: T) {
  const ok = await confirmDialog({
    title: t(`Archive “${p.name}”?`, `أرشفة «${p.name}»؟`),
    body: t('It leaves the sidebar. Its chats and files stay, and you can restore it from All projects.', 'سيُزال من الشريط الجانبي. تبقى محادثاته وملفاته، ويمكنك استعادته من «كل المشاريع».'),
    confirm: t('Archive', 'أرشفة'),
  });
  if (!ok) return false;
  await api(`projects/${p.id}`, { method: 'PATCH', body: { archived: true } });
  projectsChanged();
  toast(t('Project archived', 'أُرشف المشروع'), { action: { label: t('Undo', 'تراجع'), onClick: () => void restoreProject(p.id, t) } });
  return true;
}

export async function restoreProject(id: string, t: T) {
  await api(`projects/${id}`, { method: 'PATCH', body: { archived: false } });
  projectsChanged();
  toast(t('Project restored', 'استُعيد المشروع'), { tone: 'ok' });
}

/** A one-line name box: Enter or leaving the box saves, Escape cancels. An empty name cancels. */
export function NameField({ initial = '', onDone, label, className }: { initial?: string; onDone: (name: string | null) => void; label: string; className?: string }) {
  const [v, setV] = useState(initial);
  // Enter saves and the box goes away, which can also blur it: save once.
  const done = useRef(false);
  const finish = (name: string | null) => {
    if (done.current) return;
    done.current = true;
    const next = name?.replace(/\s+/g, ' ').trim() || null;
    onDone(next && next !== initial ? next : null);
  };
  return (
    <input
      className={cx('input', className)}
      autoFocus
      dir="auto"
      value={v}
      maxLength={NAME_MAX}
      placeholder={label}
      aria-label={label}
      onChange={(e) => setV(e.target.value)}
      onFocus={(e) => e.currentTarget.select()}
      onBlur={() => finish(v)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          finish(v);
        }
        if (e.key === 'Escape') {
          e.preventDefault();
          finish(null);
        }
      }}
    />
  );
}

/** The sidebar's Projects group, above the chat history. */
export function ProjectsGroup({ route }: { route: Route }) {
  const { t } = useI18n();
  const { data } = useProjects();
  const [adding, setAdding] = useState(false);
  const [renaming, setRenaming] = useState<string | null>(null);
  if (!data) return null;
  const list = data.projects;
  const current = route.path.startsWith('/project/') ? route.parts[1] : null;

  const add = async (name: string | null) => {
    setAdding(false);
    if (!name) return;
    try {
      const p = await createProject(name);
      navigate(`/project/${p.id}`);
    } catch (e) {
      toastError(e);
    }
  };
  const rename = async (id: string, name: string | null) => {
    setRenaming(null);
    if (!name) return;
    try {
      await renameProject(id, name);
    } catch (e) {
      toastError(e);
    }
  };
  const archive = async (p: ProjectBrief) => {
    if ((await archiveProject(p, t)) && current === p.id) navigate('/projects');
  };

  return (
    <div className="side-group side-projects">
      {/* With no projects yet, the lone "New project" row below says enough without a heading. */}
      {list.length > 0 && (
        <div className="caps">
          <span className="grow">{t('Projects', 'المشاريع')}</span>
          {list.length > SHOWN && (
            <Link to="/projects" className="side-all">
              {t('All', 'الكل')}
            </Link>
          )}
          <button type="button" className="side-add" onClick={() => setAdding(true)} title={t('New project', 'مشروع جديد')} aria-label={t('New project', 'مشروع جديد')}>
            <Icon name="plus" size={14} />
          </button>
        </div>
      )}
      {adding ? (
        <NameField className="side-name" label={t('Project name', 'اسم المشروع')} onDone={add} />
      ) : (
        !list.length && (
          <button type="button" className="side-item side-chat" onClick={() => setAdding(true)}>
            <Icon name="folder-plus" />
            <span className="label">{t('New project', 'مشروع جديد')}</span>
          </button>
        )
      )}
      {list.slice(0, SHOWN).map((p) =>
        renaming === p.id ? (
          <NameField key={p.id} className="side-name" initial={p.name} label={t('Project name', 'اسم المشروع')} onDone={(n) => rename(p.id, n)} />
        ) : (
          <div key={p.id} className="side-proj">
            <Link to={`/project/${p.id}`} className={cx('side-item side-chat', current === p.id && 'on')} aria-current={current === p.id ? 'page' : undefined}>
              <Icon name={current === p.id ? 'folder-open' : 'folder'} />
              <span className="label" dir="auto">
                {p.name}
              </span>
            </Link>
            <span className="side-proj-more">
              <Dropdown
                items={[
                  { icon: <Icon name="pencil-line" />, label: t('Rename', 'إعادة التسمية'), onClick: () => setRenaming(p.id) },
                  { divider: true },
                  { icon: <Icon name="archive" />, label: t('Archive', 'أرشفة'), onClick: () => void archive(p), danger: true },
                ]}
                trigger={(open, toggle) => (
                  <button type="button" className={cx('side-proj-btn', open && 'on')} onClick={toggle} aria-label={t(`Options for ${p.name}`, `خيارات ${p.name}`)} aria-expanded={open} aria-haspopup="menu">
                    <Icon name="ellipsis" size={14} />
                  </button>
                )}
              />
            </span>
          </div>
        ),
      )}
    </div>
  );
}

/** Moves a conversation into one of the person's projects, or into a new one named here. */
export function MoveToProject({ open, onClose, threadId, current, onMoved }: { open: boolean; onClose: () => void; threadId: string; current: string | null; onMoved: (project: ProjectBrief) => void }) {
  const { t } = useI18n();
  const { data, error } = useProjects({ enabled: open });
  const [busy, setBusy] = useState<string | null>(null);
  const [naming, setNaming] = useState(false);
  useEffect(() => {
    if (open) setNaming(false);
  }, [open]);
  const move = async (p: ProjectBrief) => {
    setBusy(p.id);
    try {
      await api(`projects/${p.id}/threads/${threadId}`, { method: 'PUT' });
      projectsChanged();
      toast(t(`Moved to ${p.name}`, `نُقلت إلى ${p.name}`), { tone: 'ok' });
      onMoved(p);
      onClose();
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(null);
    }
  };
  const fresh = async (name: string | null) => {
    setNaming(false);
    if (!name) return;
    try {
      const p = await createProject(name);
      await move({ ...p, chats: 0, files: 0 });
    } catch (e) {
      toastError(e);
    }
  };
  const list = (data?.projects || []).filter((p) => p.id !== current);
  return (
    <Modal open={open} onClose={onClose} icon={<Icon name="folder" />} title={t('Move to a project', 'نقل إلى مشروع')}>
      <div className="col pj-move">
        <p className="small muted">
          {t('The chat follows the project’s instructions and reads its files first from the next message.', 'تتبع المحادثة تعليمات المشروع وتقرأ ملفاته أولًا بدءًا من الرسالة التالية.')}
        </p>
        {!data && !error ? (
          <Loading lines={3} />
        ) : (
          <ul className="pj-move-list">
            {list.map((p) => (
              <li key={p.id}>
                <button type="button" className="pj-move-item" onClick={() => move(p)} disabled={!!busy}>
                  {busy === p.id ? <Spinner /> : <Icon name="folder" />}
                  <span className="grow ellipsis" dir="auto">
                    {p.name}
                  </span>
                  <span className="tiny muted">{t(`${p.chats} ${p.chats === 1 ? 'chat' : 'chats'}`, `${p.chats} محادثة`)}</span>
                </button>
              </li>
            ))}
            <li>
              {naming ? (
                <NameField className="pj-move-name" label={t('Project name', 'اسم المشروع')} onDone={fresh} />
              ) : (
                <button type="button" className="pj-move-item" onClick={() => setNaming(true)} disabled={!!busy}>
                  <Icon name="folder-plus" />
                  <span className="grow">{t('New project…', 'مشروع جديد…')}</span>
                </button>
              )}
            </li>
          </ul>
        )}
      </div>
    </Modal>
  );
}
