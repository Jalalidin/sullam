// The one sidebar. Top to bottom: Sullam (its presence), New chat, Search, a few links, then the
// chat history, and the account at the bottom. A page with a list of its own (the library's
// collections, a desk's tabs) shows that list where the history is. Settings pages show the
// settings list and a way back instead of the links.
import { Suspense, useEffect, useState, type ReactNode } from 'react';
import { AREAS, areaView, loadArea, type AreaInfo } from '../routes.tsx';
import { Link, navigate, type Route } from '../lib/router.tsx';
import { useI18n } from '../lib/i18n.tsx';
import { useSession } from '../lib/session.tsx';
import { useApi } from '../lib/api.ts';
import { cx, Icon, Avatar, Dropdown, type MenuItem } from '../ui/index.tsx';
import { useLeave } from './leave.ts';
import { setPalette, toggleSide } from './panel.ts';
import { PresenceButton } from './Presence.tsx';
import { History } from './History.tsx';
import { useAgentStatus } from './agentStatus.ts';

/** The links under New chat and Search: only what this person has something to open in. */
export function useNavAreas(): AreaInfo[] {
  const { me, can } = useSession();
  const w = me?.workspace;
  const personal = w?.kind === 'personal';
  return AREAS.filter((a) => {
    if (a.perm && !can(a.perm)) return false;
    // One person's workflows are in the Agent page's list with their goals (stage 8B); the page stays at /routines.
    if (a.id === 'routines' && personal) return false;
    if (a.nav === 'primary') return true;
    if (a.nav !== 'team') return false;
    if (!personal) return true;
    // One person's own assistant starts with chat, the agent and the library. Desks and Apps
    // appear with the first desk and the first installed app; activity is behind the bell and Search.
    if (a.id === 'desks') return !!w?.desks;
    if (a.id === 'apps') return !!w?.apps;
    return false;
  });
}

/** Already on the new-chat screen, the link changes nothing, so "New chat" puts the cursor in its box. */
function focusNewChat() {
  requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>('.home-hero .ag-composer textarea')?.focus());
}

// Where "Back" in Settings returns to: the last page that was not a settings page.
let lastPlace = '/';
export function rememberPlace(route: Route, area: AreaInfo | undefined) {
  if (area && area.nav !== 'settings') lastPlace = route.path + (route.query.toString() ? `?${route.query.toString()}` : '');
}

export function Sidebar({ route, area, counts, bell, onBell, hidden, fallback }: { route: Route; area?: AreaInfo; counts: Record<string, number>; bell: boolean; onBell: () => void; hidden: boolean; fallback: (children: ReactNode) => ReactNode }) {
  const { t, tx } = useI18n();
  const links = useNavAreas();
  const settings = area?.nav === 'settings';
  // The page's own list: the settings list for every settings page, else the area's sidebar (home has the history).
  const own = settings ? areaView('admin') : area?.sidebar && area.id !== 'home' ? areaView(area.id) : null;
  const unread = counts.unread || 0;
  // Fetch an area's code while the pointer is on its way, so the page opens at once.
  const warm = (id: string) => () => void loadArea(id).catch(() => {});
  // On a phone the menu starts closed: its lists are read the first time it opens, not while the app starts.
  const [opened, setOpened] = useState(!hidden);
  useEffect(() => {
    if (!hidden) setOpened(true);
  }, [hidden]);

  return (
    <aside className={cx('side', settings && 'side-settings')} aria-label={t('Sidebar', 'الشريط الجانبي')} inert={hidden ? true : undefined}>
      <div className="side-top">
        <PresenceButton />
        <button className="side-toggle" onClick={toggleSide} title={t('Hide sidebar (⌘\\)', 'إخفاء الشريط الجانبي (⌘\\)')} aria-label={t('Hide sidebar', 'إخفاء الشريط الجانبي')}>
          <Icon name="panel-left-close" className="flip-rtl" />
        </button>
      </div>

      {settings ? (
        <nav className="side-nav" aria-label={t('Settings', 'الإعدادات')}>
          <Link to={lastPlace} className="side-item side-back">
            <Icon name="arrow-left" className="flip-rtl" />
            <span className="label">{t('Back', 'رجوع')}</span>
          </Link>
        </nav>
      ) : (
        <nav className="side-nav" aria-label={t('Main', 'الرئيسية')}>
          <Link to="/?focus=1" className="side-item side-new" onClick={focusNewChat} onPointerEnter={warm('home')} onFocus={warm('home')}>
            <Icon name="square-pen" />
            <span className="label">{t('New chat', 'محادثة جديدة')}</span>
          </Link>
          <button className="side-item side-search" onClick={() => setPalette(true)}>
            <Icon name="search" />
            <span className="label">{t('Search', 'بحث')}</span>
            <span className="meta side-kbd" dir="ltr">
              ⌘K
            </span>
          </button>
          {links.map((a) => {
            const n = (a.badgeKey && counts[a.badgeKey]) || 0;
            const on = area?.id === a.id;
            if (a.id === 'agent') return <AgentLink key={a.id} a={a} on={on} warm={warm(a.id)} />;
            return (
              <Link key={a.id} to={a.href} className={cx('side-item', on && 'on')} aria-current={on ? 'page' : undefined} onPointerEnter={warm(a.id)} onFocus={warm(a.id)}>
                <Icon name={a.icon} />
                <span className="label">{tx(a.label)}</span>
                {n > 0 && <span className={cx('side-count', a.badgeKey === 'needsYou' && 'attn')}>{n > 99 ? '99+' : n}</span>}
              </Link>
            );
          })}
        </nav>
      )}

      <div className="side-inner">{!opened ? null : own ? fallback(<Suspense fallback={null}><own.Sidebar route={route} /></Suspense>) : <History route={route} />}</div>

      <div className="side-foot">
        <MeMenu />
        <button className={cx('side-icon', bell && 'on')} onClick={onBell} title={t('Updates', 'التنبيهات')} aria-label={t('Updates', 'التنبيهات')} aria-haspopup="dialog" aria-expanded={bell}>
          <Icon name="bell" />
          {unread > 0 && <span className="pip">{unread > 99 ? '99+' : unread}</span>}
        </button>
      </div>
    </aside>
  );
}

/** The agent's link: a dot for what it is doing and a count of what needs you. */
function AgentLink({ a, on, warm }: { a: AreaInfo; on: boolean; warm: () => void }) {
  const { t, tx } = useI18n();
  const { data: s } = useAgentStatus();
  const state = s?.state || 'idle';
  const title =
    state === 'needs' ? t(`Needs you: ${s!.needsYou}`, `يحتاجك: ${s!.needsYou}`) : state === 'working' ? t(`Working: ${s!.current || ''}`, `يعمل: ${s!.current || ''}`) : state === 'paused' ? t('Paused', 'متوقف مؤقتًا') : state === 'off' ? t('Off', 'متوقف') : s?.goals ? t('Watching', 'يراقب') : t('No goals yet', 'لا أهداف بعد');
  return (
    <Link to={a.href} className={cx('side-item', on && 'on')} aria-current={on ? 'page' : undefined} onPointerEnter={warm} onFocus={warm} title={title}>
      <span className={cx('side-agent', `is-${state}`, !!s?.goals && 'has-goals')}>
        <Icon name={a.icon} />
        <span className="side-agent-dot" aria-hidden />
      </span>
      <span className="label">{tx(a.label)}</span>
      {!!s?.needsYou && <span className="side-count attn">{s.needsYou > 99 ? '99+' : s.needsYou}</span>}
    </Link>
  );
}

/** The account at the foot of the sidebar: Settings first, then language, theme and signing out. */
function MeMenu() {
  const { t, tx, lang, setLang } = useI18n();
  const { me, theme, setTheme, switchUser } = useSession();
  const leaving = useLeave();
  const user = me!.user!;
  const name = lang === 'ar' ? user.name_ar || user.name : user.name;
  const title = lang === 'ar' ? user.title_ar || user.title : user.title;
  const org = me?.workspace?.kind === 'personal' ? '' : tx({ en: me?.branding?.orgName, ar: me?.branding?.orgName_ar }, me?.tenant?.name);
  // Viewing as another sample person exists only on a demonstration installation.
  const { data } = useApi<{ personas: any[] }>(me?.demo && me.authMode !== 'oidc' && me.door !== 'phone' ? 'auth/personas' : null);
  const items: MenuItem[] = [
    { label: t('Settings', 'الإعدادات'), icon: <Icon name="settings" />, onClick: () => navigate('/settings') },
    { divider: true },
    { label: lang === 'ar' ? 'English' : 'العربية', icon: <Icon name="languages" />, onClick: () => setLang(lang === 'ar' ? 'en' : 'ar') },
    { label: theme === 'dark' ? t('Light theme', 'المظهر الفاتح') : t('Dark theme', 'المظهر الداكن'), icon: <Icon name={theme === 'dark' ? 'sun' : 'moon'} />, onClick: () => setTheme(theme === 'dark' ? 'light' : 'dark') },
  ];
  const others = me?.demo ? (data?.personas || []).filter((p) => p.id !== user.id) : [];
  if (others.length) {
    items.push({ divider: true }, { heading: t('View as (demo)', 'العرض بصفة (تجريبي)') });
    for (const p of others)
      items.push({
        label: (
          <span className="row grow">
            <span className="grow ellipsis">{lang === 'ar' ? p.name_ar || p.name : p.name}</span>
            <span className="tiny muted ellipsis" style={{ maxWidth: 110 }}>
              {tx(me?.roles?.[p.roles?.[0]] as any, p.roles?.[0])}
            </span>
          </span>
        ),
        icon: <Avatar name={p.name} id={p.id} size="sm" />,
        onClick: () => switchUser(p.id),
      });
  }
  items.push({ divider: true }, { label: leaving.label, icon: <Icon name="log-out" className="flip-rtl" />, onClick: leaving.leave });
  const second = [title, org].filter(Boolean).join(' · ');
  return (
    <Dropdown
      up
      align="start"
      className="me-menu"
      items={items}
      trigger={(open, toggle) => (
        <button className={cx('side-me', open && 'on')} onClick={toggle} aria-label={t('Account', 'الحساب')} aria-haspopup="menu" aria-expanded={open}>
          <Avatar name={user.name} id={user.id} size="sm" />
          <span className="side-me-txt">
            <b className="ellipsis">{name}</b>
            {second && <span className="ellipsis">{second}</span>}
          </span>
          <Icon name="chevrons-up-down" />
        </button>
      )}
    />
  );
}
