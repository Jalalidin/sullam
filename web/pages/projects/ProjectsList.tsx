// All of a person's projects, open ones first, then the archived ones with a way to restore them.
import { useEffect, useState } from 'react';
import { useI18n } from '../../lib/i18n.tsx';
import { Link, navigate, setQuery, type Route } from '../../lib/router.tsx';
import { createProject, NameField, restoreProject, useProjects, type ProjectBrief } from '../../shell/Projects.tsx';
import { Empty, Icon, LoadError, Loading, PageHead, RelTime, toastError } from '../../ui/index.tsx';

export function ProjectsList({ route }: { route: Route }) {
  const { t } = useI18n();
  const { data, error, reload } = useProjects({ archived: true });
  const [adding, setAdding] = useState(false);
  // "New project" in the ⌘K palette opens this page with ?new=1: the name box opens at once.
  const asked = route.query.get('new') === '1';
  useEffect(() => {
    if (!asked) return;
    setAdding(true);
    setQuery('new', null);
  }, [asked]);
  const open = (data?.projects || []).filter((p) => !p.archived);
  const archived = (data?.projects || []).filter((p) => p.archived);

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

  const counts = (p: ProjectBrief) =>
    [t(`${p.chats} ${p.chats === 1 ? 'chat' : 'chats'}`, `${p.chats} محادثة`), t(`${p.files} ${p.files === 1 ? 'file' : 'files'}`, `${p.files} ملف`)].join(' · ');

  return (
    <div className="page narrow pj-page">
      <PageHead
        title={t('Projects', 'المشاريع')}
        sub={t('Keep related chats and files together, with instructions Sullam follows in each chat.', 'اجمع المحادثات والملفات المترابطة معًا، مع تعليمات يتبعها سُلّم في كل محادثة.')}
        actions={
          // While there are none, the empty state carries the one "New project" button.
          !(data && !data.projects.length) && (
            <button className="btn primary" onClick={() => setAdding(true)}>
              <Icon name="folder-plus" />
              {t('New project', 'مشروع جديد')}
            </button>
          )
        }
      />
      {adding && <NameField className="pj-new" label={t('Project name', 'اسم المشروع')} onDone={add} />}
      {!data ? (
        error ? <LoadError error={error} onRetry={reload} /> : <Loading lines={4} />
      ) : !data.projects.length ? (
        !adding && (
          <Empty
            icon="folder"
            title={t('No projects yet', 'لا مشاريع بعد')}
            action={
              <button className="btn primary" onClick={() => setAdding(true)}>
                <Icon name="folder-plus" />
                {t('New project', 'مشروع جديد')}
              </button>
            }
          >
            {t('A project keeps chats about one piece of work together, with its files and instructions.', 'يجمع المشروع المحادثات عن عمل واحد، مع ملفاته وتعليماته.')}
          </Empty>
        )
      ) : (
        <>
          {open.length > 0 && (
            <ul className="pj-list">
              {open.map((p) => (
                <li key={p.id}>
                  <Link to={`/project/${p.id}`} className="pj-row">
                    <span className="pj-tile">
                      <Icon name="folder" size={17} />
                    </span>
                    <span className="grow col pj-row-txt">
                      <b className="ellipsis" dir="auto">
                        {p.name}
                      </b>
                      <span className="small muted">{counts(p)}</span>
                    </span>
                    <RelTime at={p.updated_at} className="tiny muted" />
                  </Link>
                </li>
              ))}
            </ul>
          )}
          {archived.length > 0 && (
            <>
              <div className="pj-sec">
                <h2>{t('Archived', 'المؤرشفة')}</h2>
                <span className="pj-count">{archived.length}</span>
              </div>
              <ul className="pj-list archived">
                {archived.map((p) => (
                  <li key={p.id} className="pj-row-wrap">
                    <Link to={`/project/${p.id}`} className="pj-row">
                      <span className="pj-tile">
                        <Icon name="archive" size={17} />
                      </span>
                      <span className="grow col pj-row-txt">
                        <b className="ellipsis" dir="auto">
                          {p.name}
                        </b>
                        <span className="small muted">{counts(p)}</span>
                      </span>
                    </Link>
                    <button className="btn sm" onClick={() => void restoreProject(p.id, t)}>
                      <Icon name="archive-restore" />
                      {t('Restore', 'استعادة')}
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}
        </>
      )}
    </div>
  );
}
