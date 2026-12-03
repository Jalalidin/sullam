// Apps area: installed apps and the catalogue (/apps), one app's lists (/apps/:module/:entity?)
// and the record page (/record/:id). The sidebar lists installed apps and their lists.
import './apps.css';
import type { AreaDef, PageRoute } from '../../lib/area.ts';
import { AREA } from '../../routes.tsx';
import { useI18n } from '../../lib/i18n.tsx';
import { Link, navigate, type Route } from '../../lib/router.tsx';
import { Icon, LoadError, cx } from '../../ui/index.tsx';
import { AppsHome } from './AppsHome.tsx';
import { ModulePage } from './ModulePage.tsx';
import { RecordPage } from './RecordPage.tsx';
import { DocumentPage } from './DocumentPage.tsx';
import { bySection, useModules, type ModuleSummary } from './shared.tsx';

function AppsSidebar({ route }: { route: Route }) {
  const { t, tx, num } = useI18n();
  const s = useModules();
  const d = s.data;
  const [, mod, ent] = route.parts[0] === 'apps' ? route.parts : [];
  const installed = (d?.installed || []).filter((m) => m.access);
  const groups = bySection(installed);
  const renderModule = (m: ModuleSummary) => {
    const open = mod === m.id;
    const ents = m.entities.filter((e) => e.visible);
    const total = ents.reduce((n, e) => n + (e.count || 0), 0);
    return (
      <div key={m.id}>
        <Link to={`/apps/${m.id}`} className={cx('side-item', open && (!ent || ents.length === 1) && 'on')}>
          <Icon name={m.icon} />
          <span className="label">{tx(m.name)}</span>
          <span className="meta">{num(total)}</span>
        </Link>
        {open && ents.length > 1 && (
          <div className="apps-side-sub">
            {ents.map((e, i) => (
              <Link key={e.id} to={`/apps/${m.id}/${e.id}`} className={cx('side-item', (ent ? ent === e.id : i === 0) && 'on')}>
                <Icon name={e.icon || 'table-2'} />
                <span className="label">{tx(e.plural)}</span>
                <span className="meta">{num(e.count || 0)}</span>
              </Link>
            ))}
          </div>
        )}
      </div>
    );
  };
  return (
    <>
      <div className="side-head">
        <h2>{t('Apps', 'التطبيقات')}</h2>
        <button
          className="btn icon sm ghost"
          onClick={() => {
            navigate('/apps');
            setTimeout(() => document.querySelector<HTMLTextAreaElement>('.apps-builder textarea')?.focus(), 80);
          }}
          title={t('Describe a new app', 'صِف تطبيقًا جديدًا')}
          aria-label={t('Describe a new app', 'صِف تطبيقًا جديدًا')}
        >
          <Icon name="sparkles" />
        </button>
      </div>
      <div className="side-body">
        <div className="side-group">
          <Link to="/apps" className={cx('side-item', route.path === '/apps' && 'on')}>
            <Icon name="layout-grid" />
            <span className="label">{t('All apps', 'كل التطبيقات')}</span>
            {d && <span className="meta">{num(d.installed.length)}</span>}
          </Link>
        </div>
        {!d && (
          <div className="side-group">
            <div className="caps">{t('Installed', 'المثبّتة')}</div>
            {s.error ? <LoadError compact error={s.error} onRetry={s.reload} /> : [0, 1, 2].map((i) => <div key={i} className="skeleton apps-side-skel" />)}
          </div>
        )}
        {groups.map((g, gi) => (
          <div className="side-group" key={gi}>
            <div className="caps">{g.label ? tx(g.label) : t('Installed', 'المثبّتة')}</div>
            {g.mods.map(renderModule)}
          </div>
        ))}
        {d && d.available.length > 0 && (
          <div className="side-group">
            <div className="caps">{t('Catalogue', 'الكتالوج')}</div>
            {d.available.slice(0, 6).map((m) => (
              <Link key={m.id} to={d.canInstall ? `/apps?install=${m.id}` : '/apps'} className="side-item apps-side-avail">
                <Icon name={m.icon} />
                <span className="label">{tx(m.name)}</span>
                {d.canInstall && <Icon name="plus" className="apps-side-plus" />}
              </Link>
            ))}
          </div>
        )}
      </div>
    </>
  );
}

// Rail details (label, icon, order) are listed once in web/routes.tsx.
export const area: AreaDef = { ...AREA.apps, Sidebar: AppsSidebar };

export const routes: PageRoute[] = [
  { path: '/apps', area: 'apps', render: (_, r) => <AppsHome route={r} /> },
  { path: '/apps/:module/:entity?', area: 'apps', render: (p, r) => <ModulePage key={p.module} moduleId={p.module!} entityId={p.entity} route={r} /> },
  { path: '/record/:id', area: 'apps', render: (p) => <RecordPage key={p.id} id={p.id!} /> },
  { path: '/record/:id/doc/:doc', area: 'apps', render: (p) => <DocumentPage key={`${p.id}/${p.doc}`} id={p.id!} doc={p.doc!} /> },
];
