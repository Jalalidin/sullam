// One project: a box to start a chat in it, its chats, its files and the instructions Sullam follows
// in every chat in it. Archived projects are read-only until restored.
import { errorText } from '../../lib/errors.ts';
import { useEffect, useRef, useState } from 'react';
import { api, useApi, useEvents } from '../../lib/api.ts';
import { useI18n } from '../../lib/i18n.tsx';
import { Link, navigate } from '../../lib/router.tsx';
import { useSession } from '../../lib/session.tsx';
import { ACCEPT, LIMITS, whyNot } from '../../lib/files.ts';
import type { DataClass } from '../../lib/types.ts';
import { Composer } from '../../agent/Composer.tsx';
import { FileTile, LibraryPicker } from '../../agent/attachments.tsx';
import { archiveProject, NameField, projectsChanged, renameProject, restoreProject } from '../../shell/Projects.tsx';
import { Cls, cx, Dropdown, Empty, Icon, LoadError, Loading, PageHead, RelTime, Spinner, toast, toastError } from '../../ui/index.tsx';

interface ProjectFull {
  id: string;
  name: string;
  archived: boolean;
  updated_at: string;
  instructions: string;
}
interface ChatRow {
  id: string;
  title: string;
  pinned: number;
  kind: string;
  updated_at: string;
  last_status: string | null;
}
interface FileDoc {
  id: string;
  title: string;
  title_ar: string | null;
  kind: string;
  collection: string;
  classification: DataClass;
}
interface ProjectData {
  project: ProjectFull;
  chats: ChatRow[];
  files: FileDoc[];
}

export const INSTRUCTIONS_MAX = 4000;

export function ProjectPage({ id }: { id: string }) {
  const { t } = useI18n();
  const { me } = useSession();
  const { data, error, reload, setData } = useApi<ProjectData>(`projects/${id}`);
  const [renaming, setRenaming] = useState(false);
  // A chat that starts, finishes or is renamed anywhere changes this list.
  useEvents([`user:${me?.user?.id}`], (ev) => {
    // thread.row is for the sidebar's list: what it says also comes as job.updated or thread.changed.
    if (ev.type.startsWith('job.') || (ev.type.startsWith('thread') && ev.type !== 'thread.row')) void reload(true);
  });
  useEffect(() => {
    const on = () => void reload(true);
    window.addEventListener('sullam:projects', on);
    window.addEventListener('sullam:threads', on);
    return () => {
      window.removeEventListener('sullam:projects', on);
      window.removeEventListener('sullam:threads', on);
    };
  }, [reload]);

  if (!data) {
    if (error)
      return (
        <div className="page pj-page">
          {/not found/i.test(error) ? (
            <Empty
              icon="folder"
              title={t('This project is not here', 'هذا المشروع غير موجود')}
              action={
                <Link to="/projects" className="btn">
                  {t('All projects', 'كل المشاريع')}
                </Link>
              }
            />
          ) : (
            <LoadError error={error} onRetry={reload} />
          )}
        </div>
      );
    return (
      <div className="page pj-page">
        <Loading lines={4} />
      </div>
    );
  }

  const p = data.project;
  const rename = async (name: string | null) => {
    setRenaming(false);
    if (!name) return;
    try {
      await renameProject(p.id, name);
      setData((d) => ({ ...d!, project: { ...d!.project, name } }));
    } catch (e) {
      toastError(e);
    }
  };

  return (
    <div className="page pj-page">
      <PageHead
        eyebrow={
          <Link to="/projects" className="pj-crumb">
            <Icon name={p.archived ? 'archive' : 'folder'} size={13} />
            {p.archived ? t('Archived project', 'مشروع مؤرشف') : t('Project', 'مشروع')}
          </Link>
        }
        title={renaming ? <NameField className="pj-rename" initial={p.name} label={t('Project name', 'اسم المشروع')} onDone={rename} /> : p.name}
        actions={
          <Dropdown
            items={[
              ...(!p.archived ? [{ icon: <Icon name="pencil-line" />, label: t('Rename', 'إعادة التسمية'), onClick: () => setRenaming(true) }, { divider: true }] : []),
              p.archived
                ? { icon: <Icon name="archive-restore" />, label: t('Restore', 'استعادة'), onClick: () => void restoreProject(p.id, t) }
                : { icon: <Icon name="archive" />, label: t('Archive', 'أرشفة'), onClick: () => void archiveProject(p, t), danger: true },
            ]}
            trigger={(open, toggle) => (
              <button className={cx('btn icon ghost', open && 'on')} onClick={toggle} aria-label={t('Project options', 'خيارات المشروع')} aria-expanded={open} aria-haspopup="menu">
                <Icon name="ellipsis" />
              </button>
            )}
          />
        }
      />

      {p.archived ? (
        <div className="pj-archived">
          <Icon name="archive" size={16} />
          <span className="grow">{t('This project is archived. Its chats and files are kept. Restore it to start new chats here.', 'هذا المشروع مؤرشف. محادثاته وملفاته محفوظة. استعده لبدء محادثات جديدة فيه.')}</span>
          <button className="btn sm" onClick={() => void restoreProject(p.id, t)}>
            <Icon name="archive-restore" />
            {t('Restore', 'استعادة')}
          </button>
        </div>
      ) : (
        <div className="pj-compose">
          <Composer
            projectId={p.id}
            talk={false}
            placeholder={t(`New chat in ${p.name}…`, `محادثة جديدة في ${p.name}…`)}
            onSent={(r) => {
              projectsChanged();
              navigate(`/chat/${r.threadId}`);
            }}
          />
        </div>
      )}

      <div className="pj-wrap">
      <div className="pj-grid">
        <section className="pj-main" aria-labelledby="pj-chats">
          <div className="pj-sec">
            <h2 id="pj-chats">{t('Chats', 'المحادثات')}</h2>
            <span className="pj-count">{data.chats.length}</span>
          </div>
          {data.chats.length ? (
            <ul className="pj-chats">
              {data.chats.map((c) => (
                <li key={c.id}>
                  <Link to={`/chat/${c.id}`} className="pj-chat">
                    <Icon name={c.pinned ? 'pin' : c.kind === 'branch' ? 'git-branch' : 'message-square'} size={15} />
                    <span className="grow ellipsis" dir="auto">
                      {c.title}
                    </span>
                    {c.last_status === 'waiting' && <span className="dot accent" title={t('Waiting for you', 'بانتظارك')} />}
                    {(c.last_status === 'running' || c.last_status === 'queued') && <span className="dot live" title={t('Working', 'قيد العمل')} />}
                    <RelTime at={c.updated_at} className="tiny muted pj-when" />
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <p className="pj-none">
              {p.archived
                ? t('No chats in this project.', 'لا محادثات في هذا المشروع.')
                : t('Chats you start here stay in this project. You can also move a chat in from its ⋯ menu.', 'تبقى المحادثات التي تبدؤها هنا في هذا المشروع. ويمكنك نقل محادثة إليه من قائمة ⋯ فيها.')}
            </p>
          )}
        </section>

        <aside className="pj-side">
          <Instructions key={p.id + p.instructions} project={p} onSaved={(instructions) => setData((d) => ({ ...d!, project: { ...d!.project, instructions } }))} />
          <Files project={p} files={data.files} onChange={(files) => setData((d) => ({ ...d!, files }))} />
        </aside>
      </div>
      </div>
    </div>
  );
}

/** The project's standing instructions: Sullam reads them in every chat in the project. */
function Instructions({ project, onSaved }: { project: ProjectFull; onSaved: (text: string) => void }) {
  const { t } = useI18n();
  const [v, setV] = useState(project.instructions);
  const [busy, setBusy] = useState(false);
  const dirty = v.trim() !== project.instructions.trim();
  const save = async () => {
    setBusy(true);
    try {
      const r = await api<{ project: ProjectFull }>(`projects/${project.id}`, { method: 'PATCH', body: { instructions: v } });
      toast(t('Saved. Every chat in this project follows them from its next message.', 'حُفظت. تتبعها كل محادثة في هذا المشروع من رسالتها التالية.'), { tone: 'ok' });
      onSaved(r.project.instructions);
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className={cx('pj-card', dirty && 'dirty')}>
      <div className="pj-card-head">
        <span className="pj-tile">
          <Icon name="notebook-pen" size={17} />
        </span>
        <div>
          <h2>{t('Instructions', 'التعليمات')}</h2>
          <p className="small muted">{t('Sullam follows these in every chat in this project.', 'يتبعها سُلّم في كل محادثة في هذا المشروع.')}</p>
        </div>
      </div>
      <textarea
        className="input pj-instructions"
        dir="auto"
        value={v}
        readOnly={project.archived}
        maxLength={INSTRUCTIONS_MAX}
        aria-label={t('Instructions', 'التعليمات')}
        onChange={(e) => setV(e.target.value)}
        placeholder={t('What this project is about, the tone to write in, what to always check…', 'موضوع هذا المشروع، والأسلوب المطلوب، وما يجب التحقق منه دائمًا…')}
      />
      {dirty && (
        <div className="pj-card-foot">
          <span className="small muted">
            {v.length.toLocaleString('en')} / {INSTRUCTIONS_MAX.toLocaleString('en')}
          </span>
          <span className="grow" />
          <button className="btn ghost sm" onClick={() => setV(project.instructions)} disabled={busy}>
            {t('Cancel', 'إلغاء')}
          </button>
          <button className="btn primary sm" onClick={save} disabled={busy}>
            {busy ? <Spinner /> : <Icon name="check" />}
            {t('Save', 'حفظ')}
          </button>
        </div>
      )}
    </section>
  );
}

/** The project's files: Library documents Sullam searches first in its chats. Removing one leaves it in the Library. */
function Files({ project, files, onChange }: { project: ProjectFull; files: FileDoc[]; onChange: (files: FileDoc[]) => void }) {
  const { t, tx, lang } = useI18n();
  const { me } = useSession();
  const meta = useApi<{ canUpload?: boolean }>('library/collections');
  const [picking, setPicking] = useState(false);
  const [uploading, setUploading] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const canUpload = !!meta.data?.canUpload;
  const titleOf = (d: FileDoc) => (lang === 'ar' ? d.title_ar || d.title : d.title);

  const link = async (docIds: string[]) => {
    const r = await api<{ files: FileDoc[] }>(`projects/${project.id}/docs`, { body: { docIds } });
    onChange(r.files);
    projectsChanged();
  };
  const add = async (docIds: string[]) => {
    try {
      await link(docIds);
      const one = docIds.length === 1;
      toast(t(`${one ? 'File added' : `${docIds.length} files added`}. Sullam searches ${one ? 'it' : 'them'} first in this project.`, `${one ? 'أُضيف الملف' : `أُضيفت ${docIds.length} ملفات`}. يبحث ${one ? 'فيه' : 'فيها'} سُلّم أولًا في هذا المشروع.`), { tone: 'ok' });
    } catch (e) {
      toastError(e);
    }
  };
  const remove = async (d: FileDoc) => {
    try {
      const r = await api<{ files: FileDoc[] }>(`projects/${project.id}/docs/${d.id}`, { method: 'DELETE' });
      onChange(r.files);
      projectsChanged();
      toast(t('Removed from the project. It stays in the Library.', 'أُزيل من المشروع. يبقى في المكتبة.'), { action: { label: t('Undo', 'تراجع'), onClick: () => void link([d.id]).catch(() => {}) } });
    } catch (e) {
      toastError(e);
    }
  };
  // Uploaded files go to the Library visible to this person only, then into the project.
  const upload = async (list: FileList | null) => {
    const chosen = [...(list || [])].slice(0, LIMITS.perMessage);
    if (input.current) input.current.value = '';
    if (!chosen.length) return;
    setUploading(true);
    const ids: string[] = [];
    for (const f of chosen) {
      const why = whyNot(f.name);
      if (why) {
        toast(`${f.name}: ${tx(why)}`, { tone: 'danger' });
        continue;
      }
      if (f.size > LIMITS.fileMb * 1024 * 1024) {
        toast(t(`${f.name} is over ${LIMITS.fileMb} MB.`, `حجم ${f.name} يتجاوز ${LIMITS.fileMb} ميغابايت.`), { tone: 'danger' });
        continue;
      }
      const form = new FormData();
      form.set('file', f);
      form.set('title', f.name.replace(/\.[^.]+$/, '') || f.name);
      form.set('collection', 'Projects');
      form.set('lang', lang);
      form.set('classification', 'internal');
      form.set('acl', JSON.stringify([`user:${me?.user?.id}`]));
      try {
        const r = await api<{ document: { id: string } }>('library/upload', { body: form });
        ids.push(r.document.id);
      } catch (e) {
        toast(`${f.name}: ${errorText(e)}`, { tone: 'danger' });
      }
    }
    if (ids.length) await add(ids);
    setUploading(false);
  };

  return (
    <section className="pj-card">
      <div className="pj-card-head">
        <span className="pj-tile">
          <Icon name="files" size={17} />
        </span>
        <div className="grow">
          <h2>{t('Files', 'الملفات')}</h2>
          <p className="small muted">{t('Sullam answers from these first in this project’s chats.', 'يجيب سُلّم منها أولًا في محادثات هذا المشروع.')}</p>
        </div>
      </div>
      {files.length ? (
        <ul className="pj-files">
          {files.map((d) => (
            <li key={d.id} className="pj-file">
              <FileTile kind={d.kind} size="sm" />
              <Link to={`/library/doc/${d.id}`} className="grow ellipsis small" dir="auto">
                {titleOf(d)}
              </Link>
              <Cls c={d.classification} />
              {!project.archived && (
                <button className="btn icon sm ghost pj-file-x" onClick={() => remove(d)} title={t('Remove from the project', 'إزالة من المشروع')} aria-label={t(`Remove ${titleOf(d)} from the project`, `إزالة ${titleOf(d)} من المشروع`)}>
                  <Icon name="x" />
                </button>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="pj-none small">{t('No files yet. Add documents for Sullam to answer from.', 'لا ملفات بعد. أضف مستندات ليجيب سُلّم منها.')}</p>
      )}
      {!project.archived && (
        <div className="pj-card-foot">
          {canUpload && (
            <>
              <button className="btn sm" onClick={() => input.current?.click()} disabled={uploading}>
                {uploading ? <Spinner /> : <Icon name="upload" />}
                {uploading ? t('Adding…', 'جارٍ الإضافة…') : t('Upload', 'رفع')}
              </button>
              <input ref={input} type="file" multiple hidden accept={ACCEPT} onChange={(e) => void upload(e.target.files)} />
            </>
          )}
          <button className="btn sm" onClick={() => setPicking(true)} disabled={uploading}>
            <Icon name="library-big" />
            {t('Add from Library', 'إضافة من المكتبة')}
          </button>
        </div>
      )}
      <LibraryPicker
        open={picking}
        onClose={() => setPicking(false)}
        room={50}
        title={t('Add files from the Library', 'إضافة ملفات من المكتبة')}
        action={(n) => (n ? t(`Add ${n}`, `إضافة ${n}`) : t('Add', 'إضافة'))}
        onPick={(docs) => {
          const fresh = docs.map((d) => d.id).filter((x) => !files.some((f) => f.id === x));
          if (fresh.length) void add(fresh);
          else toast(t('Already in this project.', 'موجود في هذا المشروع بالفعل.'));
        }}
      />
    </section>
  );
}
