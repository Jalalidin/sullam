// Desks area: every desk the user can see (/desks) and one desk with its four tabs
// (/desk/:id/:tab?): Reviews, Train, Test and Deploy. The sidebar lists the user's desks with the
// drafts waiting for them, and the open desk's tabs so the phone drawer can reach them too.
import './desks.css';
import type { AreaDef, PageRoute } from '../../lib/area.ts';
import { AREA } from '../../routes.tsx';
import { useI18n } from '../../lib/i18n.tsx';
import { Link, type Route } from '../../lib/router.tsx';
import { useSession } from '../../lib/session.tsx';
import { Icon, LoadError, cx } from '../../ui/index.tsx';
import { DeskPage, TABS } from './DeskPage.tsx';
import { DesksList } from './DesksList.tsx';
import { deskIcon, useDeskList, type DeskBrief } from './shared.tsx';

function DesksSidebar({ route }: { route: Route }) {
  const { t, tx, num } = useI18n();
  const s = useDeskList();
  const admin = useSession().hasRole('admin');
  const desks = s.data?.desks || [];
  // Desks with drafts waiting for this person count as theirs, e.g. an administrator's sign-offs.
  const mine = desks.filter((d) => d.member || d.forMe > 0);
  const others = desks.filter((d) => !d.member && !d.forMe);
  const openId = route.parts[0] === 'desk' ? route.parts[1] : undefined;
  const openTab = route.parts[2] || 'reviews';

  const item = (d: DeskBrief) => {
    const on = openId === d.id;
    return (
      <div key={d.id}>
        <Link to={`/desk/${d.id}`} className={cx('side-item', on && 'on')}>
          <Icon name={deskIcon(d)} />
          <span className="label">{tx(d.name)}</span>
          {d.forMe > 0 ? (
            <span className="desks-side-count" title={t(`${d.forMe} waiting for you`, `${d.forMe} بانتظارك`)}>
              {num(d.forMe)}
            </span>
          ) : d.pending > 0 ? (
            <span className="meta" title={t(`${d.pending} waiting for review`, `${d.pending} بانتظار المراجعة`)}>
              {num(d.pending)}
            </span>
          ) : null}
        </Link>
        {on && (
          <div className="desks-side-tabs">
            {TABS.map((tb) => (
              <Link key={tb.id} to={`/desk/${d.id}/${tb.id}`} className={cx('desks-side-tab', openTab === tb.id && 'on')}>
                <Icon name={tb.icon} size={14} />
                {t(tb.en, tb.ar)}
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
        <h2>{t('Desks', 'المكاتب')}</h2>
      </div>
      <div className="side-body">
        <div className="side-group">
          <Link to="/desks" className={cx('side-item', route.path === '/desks' && 'on')}>
            <Icon name="layout-grid" />
            <span className="label">{t('All desks', 'كل المكاتب')}</span>
            {s.data && <span className="meta">{num(desks.length)}</span>}
          </Link>
        </div>
        {mine.length > 0 && (
          <div className="side-group">
            <div className="caps">{t('Your desks', 'مكاتبك')}</div>
            {mine.map(item)}
          </div>
        )}
        {others.length > 0 && (
          <div className="side-group">
            <div className="caps">
              {admin ? (
                t('Other desks', 'مكاتب أخرى')
              ) : (
                <>
                  <Icon name="eye" size={12} />
                  {t('Read only', 'للاطلاع فقط')}
                </>
              )}
            </div>
            {others.map(item)}
          </div>
        )}
        {!s.data && !s.error && [0, 1, 2].map((i) => <div key={i} className="skeleton desks-side-skel" />)}
        {s.error && !s.data && <LoadError compact error={s.error} onRetry={s.reload} />}
        {s.data && !desks.length && <p className="small muted desks-side-empty">{t('You are not on any desk yet.', 'لست عضوًا في أي مكتب بعد.')}</p>}
      </div>
    </>
  );
}

// Rail details (label, icon, order) are listed once in web/routes.tsx.
export const area: AreaDef = { ...AREA.desks, Sidebar: DesksSidebar };

export const routes: PageRoute[] = [
  { path: '/desks', area: 'desks', render: () => <DesksList /> },
  { path: '/desk/:id/:tab?', area: 'desks', render: (p, r) => <DeskPage key={p.id} id={p.id!} tab={p.tab} route={r} /> },
];
