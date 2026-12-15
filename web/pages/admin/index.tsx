// Settings: one list (in the sidebar on wide screens, chips on narrow ones) and one page per section.
// One person's own assistant lists six sections first and folds the rest under "Advanced"; a team sees
// every section it may open, in groups.
// It opens for everyone; each section checks its own permission, so a person without an
// administrator's role sees their own settings and nothing else. Skills, Memory and the Ledger are
// pages of their own that the list points at. /admin/... is where these pages used to live.
import './admin.css';
import { lazy, Suspense, useEffect, useState, type ComponentType, type ReactNode } from 'react';
import type { AreaDef, PageRoute } from '../../lib/area.ts';
import { AREA } from '../../routes.tsx';
import { useI18n } from '../../lib/i18n.tsx';
import { Link, type Route } from '../../lib/router.tsx';
import { useSession } from '../../lib/session.tsx';
import { Empty, Icon, Spinner, cx } from '../../ui/index.tsx';
import { GROUPS, SECTIONS, demoOnly, sectionHref, useSections, type SectionDef } from './shared.tsx';
// Each section is its own download, fetched the first time someone opens it: most people never
// open most of them, so the app they load stays smaller.
const page = <K extends string>(load: () => Promise<Record<K, ComponentType<any>>>, name: K) => lazy(() => load().then((m) => ({ default: m[name] as ComponentType<{ route: Route }> })));
const PAGES: Record<string, ComponentType<{ route: Route }>> = {
  general: page(() => import('./General.tsx'), 'General'),
  overview: page(() => import('./Overview.tsx'), 'Overview'),
  models: page(() => import('./Models.tsx'), 'Models'),
  reading: page(() => import('./Reading.tsx'), 'Reading'),
  tools: page(() => import('./Tools.tsx'), 'Tools'),
  integrations: page(() => import('./Integrations.tsx'), 'Integrations'),
  systems: page(() => import('./Systems.tsx'), 'Systems'),
  agents: page(() => import('./OutsideAgents.tsx'), 'OutsideAgents'),
  tokens: page(() => import('./Tokens.tsx'), 'Tokens'),
  phone: page(() => import('./Phone.tsx'), 'Phone'),
  reach: page(() => import('./Reach.tsx'), 'Reach'),
  usage: page(() => import('./Usage.tsx'), 'Usage'),
  parameters: page(() => import('./Parameters.tsx'), 'Parameters'),
  identity: page(() => import('./Identity.tsx'), 'Identity'),
  users: page(() => import('./People.tsx'), 'People'),
  branding: page(() => import('./Branding.tsx'), 'Branding'),
  notice: page(() => import('./Notice.tsx'), 'Notice'),
  register: page(() => import('./Register.tsx'), 'Register'),
  privacy: page(() => import('./Privacy.tsx'), 'Privacy'),
  proactive: page(() => import('./Proactivity.tsx'), 'Proactivity'),
  incidents: page(() => import('./Incidents.tsx'), 'Incidents'),
  emergency: page(() => import('./Safety.tsx'), 'Emergency'),
  reset: page(() => import('./Safety.tsx'), 'Reset'),
  me: page(() => import('./MyAccounts.tsx'), 'MyAccounts'),
  backups: page(() => import('./Backups.tsx'), 'Backups'),
  voice: page(() => import('./Voice.tsx'), 'Voice'),
};

/** The section in the address; with none, General (an old /admin link opens the overview for administrators). */
function useCurrent(route: Route) {
  const { can, me } = useSession();
  const asked = route.parts[1];
  // Skills, Memory and the Ledger are pages of their own: the list marks them while they are open.
  const linked = SECTIONS.find((s) => s.href && s.href === route.path);
  if (linked) return linked;
  // Demo-only sections do not exist on a real installation, even by address.
  if (asked) return SECTIONS.find((s) => !s.href && s.id === asked && (me?.demo || !demoOnly(s.id))) || null;
  if (route.parts[0] === 'admin' && can('admin')) return SECTIONS.find((s) => s.id === 'overview')!;
  return SECTIONS[0];
}

function SettingsSidebar({ route }: { route: Route }) {
  const { t, tx } = useI18n();
  const { me } = useSession();
  const allowed = useSections();
  const current = useCurrent(route);
  const stopped = !!me?.emergency?.active;
  const item = (s: SectionDef) => (
    <Link key={s.id} to={sectionHref(s)} className={cx('side-item', current?.id === s.id && 'on')} aria-current={current?.id === s.id ? 'page' : undefined}>
      <Icon name={s.icon} />
      <span className="label">{tx(s.label)}</span>
      {s.id === 'emergency' && stopped && <span className="admin-side-pip" title={t('Emergency stop is on', 'الإيقاف الطارئ مفعّل')} />}
    </Link>
  );
  const head = (
    <div className="side-head">
      <h2>{t('Settings', 'الإعدادات')}</h2>
    </div>
  );
  if (me?.workspace?.kind === 'personal')
    return (
      <>
        {head}
        <SoloList allowed={allowed} current={current} item={item} route={route} />
      </>
    );
  const groups = (Object.keys(GROUPS) as SectionDef['group'][]).map((g) => ({ g, items: allowed.filter((s) => s.group === g) })).filter((x) => x.items.length);
  return (
    <>
      {head}
      <div className="side-body">
        {groups.map(({ g, items }) => (
          <div key={g} className="side-group">
            <div className="caps">{tx(GROUPS[g])}</div>
            {items.map(item)}
          </div>
        ))}
      </div>
    </>
  );
}

/**
 * One person's own Settings: six things first, the rest folded under "Advanced" (open while one of them
 * is), and last the way to share Sullam with a team, which brings back the team's pages.
 */
function SoloList({ allowed, current, item, route }: { allowed: SectionDef[]; current: SectionDef | null; item: (s: SectionDef) => ReactNode; route: Route }) {
  const { t } = useI18n();
  const main = allowed.filter((s) => s.solo.tier === 'main');
  const more = allowed.filter((s) => s.solo.tier !== 'main');
  const inMore = !!current && more.some((s) => s.id === current.id);
  const [open, setOpen] = useState(inMore);
  useEffect(() => {
    if (inMore) setOpen(true);
  }, [inMore]);
  const team = route.path === '/settings/branding';
  return (
    <div className="side-body">
      <div className="side-group">{main.map(item)}</div>
      {more.length > 0 && (
        <div className="side-group">
          <button type="button" className="side-item side-more" aria-expanded={open} onClick={() => setOpen(!open)}>
            <Icon name={open ? 'chevron-down' : 'chevron-right'} />
            <span className="label">{t('Advanced', 'متقدّم')}</span>
          </button>
          {open && more.map(item)}
        </div>
      )}
      <div className="side-group side-team">
        <Link to="/settings/branding" className={cx('side-item', team && 'on')} aria-current={team ? 'page' : undefined}>
          <Icon name="users-round" />
          <span className="label">{t('Use Sullam with a team', 'استخدم سُلّم مع فريق')}</span>
        </Link>
      </div>
    </div>
  );
}

function Chips({ current }: { current: string }) {
  const { t, tx } = useI18n();
  const { me } = useSession();
  const allowed = useSections();
  const solo = me?.workspace?.kind === 'personal';
  // One person's narrow list: the six main sections, the open one, and "Advanced" for the rest.
  const [more, setMore] = useState(false);
  if (allowed.length < 2) return null;
  const shown = solo && !more ? allowed.filter((s) => s.solo.tier === 'main' || s.id === current) : allowed;
  return (
    <nav className="admin-chips" aria-label={t('Settings sections', 'أقسام الإعدادات')}>
      {shown.map((s) => (
        <Link key={s.id} to={sectionHref(s)} className={cx('admin-chip', s.id === current && 'on')}>
          <Icon name={s.icon} />
          {tx(s.label)}
        </Link>
      ))}
      {solo && shown.length < allowed.length && (
        <button type="button" className="admin-chip" onClick={() => setMore(true)}>
          <Icon name="ellipsis" />
          {t('Advanced', 'متقدّم')}
        </button>
      )}
    </nav>
  );
}

function SettingsPage({ route }: { route: Route }) {
  const { t, tx } = useI18n();
  const { can } = useSession();
  const def = useCurrent(route);
  if (!def)
    return (
      <div className="page narrow">
        <Empty icon="map-pinned" title={t('There is no such settings page', 'لا توجد صفحة إعدادات بهذا الاسم')} action={<Link to="/settings" className="btn">{t('Back to Settings', 'العودة إلى الإعدادات')}</Link>} />
      </div>
    );
  if (def.perm && !can(def.perm))
    return (
      <div className="page narrow">
        <Chips current={def.id} />
        <Empty
          icon="lock"
          title={t(`${tx(def.label)} is for administrators`, `${tx(def.label)} مخصّصة للمسؤولين`)}
          action={
            <Link to="/settings" className="btn">
              <Icon name="settings-2" />
              {t('Your settings', 'إعداداتك')}
            </Link>
          }
        >
          {t('Your role does not include this. Ask a platform admin if you need it.', 'دورك لا يشمل هذا. اطلب ذلك من مسؤول المنصة إن احتجت إليه.')}
        </Empty>
      </div>
    );
  const Page = PAGES[def.id];
  return (
    <div className="page admin-page" key={def.id}>
      <Chips current={def.id} />
      <Suspense fallback={<div className="admin-loading"><Spinner /></div>}>
        <Page route={route} />
      </Suspense>
    </div>
  );
}

// Label, icon and order are listed once in web/routes.tsx.
export const area: AreaDef = { ...AREA.admin, Sidebar: SettingsSidebar };

export const routes: PageRoute[] = [
  { path: '/settings/:section?', area: 'admin', render: (_, r) => <SettingsPage route={r} /> },
  { path: '/admin/:section?', area: 'admin', render: (_, r) => <SettingsPage route={r} /> },
];
