// The phone's four main places in a floating pill at the bottom: Chats, Agent, Activity and Library.
// Shown on those four pages only, on a narrow screen only. Never in a conversation, in Settings or
// while the keyboard is up: there the message box and the keyboard own the bottom edge. The menu keeps
// everything else (docs/DESIGN_SYSTEM.md §12).
import { useI18n } from '../lib/i18n.tsx';
import { Link } from '../lib/router.tsx';
import { cx, Icon } from '../ui/index.tsx';

const TABS = [
  { id: 'home', href: '/', icon: 'message-square', en: 'Chats', ar: 'المحادثات' },
  { id: 'agent', href: '/agent', icon: 'bot', en: 'Assistant', ar: 'المساعد' },
  { id: 'activity', href: '/activity', icon: 'activity', en: 'Activity', ar: 'النشاط' },
  { id: 'library', href: '/library', icon: 'library-big', en: 'Library', ar: 'المكتبة' },
] as const;

/** The pages that show the tab bar. */
export const TAB_PATHS: ReadonlySet<string> = new Set(TABS.map((x) => x.href));

export function TabBar({ path, needs }: { path: string; needs: number }) {
  const { t, num } = useI18n();
  return (
    <nav className="tabbar" aria-label={t('Main places', 'الأماكن الرئيسية')}>
      {TABS.map((x) => {
        const on = path === x.href;
        return (
          <Link key={x.id} to={x.href} className={cx('tabbar-item', on && 'on')} aria-current={on ? 'page' : undefined}>
            <span className="tabbar-ico">
              <Icon name={x.icon} size={20} />
              {x.id === 'activity' && needs > 0 && <span className="tabbar-count">{needs > 99 ? '99+' : num(needs)}</span>}
            </span>
            <span className="tabbar-label">{t(x.en, x.ar)}</span>
          </Link>
        );
      })}
    </nav>
  );
}
