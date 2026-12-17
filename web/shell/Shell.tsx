// The app frame: one sidebar, the main column and the side panel (work, side chat, files).
// Areas register themselves in routes.tsx; this file only arranges them.
import { Component, Suspense, lazy, useEffect, useMemo, useRef, useState, type ComponentType, type LazyExoticComponent, type ReactNode } from 'react';
import { Sidebar, rememberPlace } from './Sidebar.tsx';
import { EMBED } from '../lib/embed.ts';
import { EmbedBar } from './Embed.tsx';
import { areaView, loadArea, resolve } from '../routes.tsx';
import { useRoute, navigate, Link, usePageName } from '../lib/router.tsx';
import { useI18n } from '../lib/i18n.tsx';
import { useSession } from '../lib/session.tsx';
import { api, hub, useApi, useEvents, useLiveStatus, NETWORK_ERROR, UNAUTHORIZED_EVENT } from '../lib/api.ts';
import { useSummary } from '../lib/summary.ts';
import { cx, Icon, SheetHost, ToastHost, ConfirmHost, Empty, LoadError, Spinner, toast, toastError, Badge, Cls, RelTime, useLayer } from '../ui/index.tsx';
import { CallLayer } from '../voice/CallLayer.tsx';
import { CallButton } from '../voice/CallButton.tsx';
import { useDock, closeDock, usePalette, setPalette, useSideOpen, setSideOpen, useSideCollapsed, toggleSide, setSideDrawer } from './panel.ts';
import { desktop } from '../lib/desktop.ts';
import { useNarrow } from '../lib/viewport.ts';
import { listenToPhoneApp, offerShare, phoneApp, safeAppPath, sharedFiles } from '../lib/phone.ts';
import { talk } from '../voice/start.ts';
import { TabBar, TAB_PATHS } from './TabBar.tsx';
import { ShortcutsHost, openShortcuts } from './Shortcuts.tsx';
import { AiNotice } from './AiNotice.tsx';

/** React.lazy that fetches again after a failure instead of remembering it. Call it while rendering. */
function onDemand<P>(load: () => Promise<ComponentType<P>>): () => LazyExoticComponent<ComponentType<P>> {
  let C: LazyExoticComponent<ComponentType<P>> | null = null;
  return () =>
    (C ||= lazy(() =>
      load().then(
        (c) => ({ default: c }),
        (e) => {
          C = null;
          throw e;
        },
      ),
    ));
}
// Opened on demand, so their code stays out of the first load.
const commandPalette = onDemand(() => import('./CommandPalette.tsx').then((m) => m.CommandPalette));
const sidePanel = onDemand(() => import('./Dock.tsx').then((m) => m.Dock));

export function Shell() {
  const route = useRoute();
  const { t, tx } = useI18n();
  const { me, themeChoice, reload } = useSession();
  const summary = useSummary();
  const dock = useDock();
  const palette = usePalette();
  const sideOpen = useSideOpen();
  const sideCollapsed = useSideCollapsed();
  const [bell, setBell] = useState(false);
  const [tries, setTries] = useState(0);

  const resolved = useMemo(() => resolve(route), [route.path]);
  const area = resolved?.area;
  // A page that needs the whole width (a document reader) keeps the sidebar as a drawer.
  const drawer = resolved?.page.sidebar === false;
  useEffect(() => setSideDrawer(drawer), [drawer]);
  useEffect(() => rememberPlace(route, area), [route, area]);
  const flush = !!resolved?.page.flush;
  const view = area ? areaView(area.id) : null;
  const CommandPalette = commandPalette();
  const Dock = sidePanel();

  // Tab title: "<page> · <product>". The page is its heading when it has a plain one, else the area.
  const pageName = usePageName();
  const product = tx({ en: me?.branding?.productName, ar: me?.branding?.productName_ar }) || t('Sullam', 'سُلّم');
  const pageLabel = pageName || (area ? tx(area.label) : t('Page not found', 'الصفحة غير موجودة'));
  useTitle(pageLabel && pageLabel !== product ? `${pageLabel} · ${product}` : product);

  // On a phone or a narrow window the job panel lies over the page, so going to another area closes it.
  const areaId = area?.id;
  const firstArea = useRef(true);
  useEffect(() => {
    if (firstArea.current) {
      firstArea.current = false;
      return;
    }
    if (window.matchMedia('(max-width: 980px)').matches) closeDock();
  }, [areaId]);

  // A new page starts at the top with focus on it; changing only the query (a tab, a filter) keeps both.
  const firstPath = useRef(true);
  useEffect(() => {
    if (firstPath.current) {
      firstPath.current = false;
      return;
    }
    const main = document.getElementById('main');
    if (!main) return;
    main.scrollTo(0, 0);
    // Focus that the page placed itself (a composer, a search box) stays where it is.
    if (!main.contains(document.activeElement)) (main.querySelector<HTMLElement>('.page-head h1') || main).focus({ preventScroll: true });
  }, [route.path]);

  // The session ended on the server (401 on any request): check again, which shows the sign-in screen.
  useEffect(() => {
    const on = () => void reload();
    window.addEventListener(UNAUTHORIZED_EVENT, on);
    return () => window.removeEventListener(UNAUTHORIZED_EVENT, on);
  }, [reload]);
  // Leaving the shell (signed out): stop the live connection and its retries.
  useEffect(() => () => hub.close(), []);

  // ⌘K / Ctrl+K opens the palette anywhere; "/" too when not typing.
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      const typing = /^(INPUT|TEXTAREA|SELECT)$/.test((e.target as HTMLElement)?.tagName) || (e.target as HTMLElement)?.isContentEditable;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPalette(!palette);
      } else if ((e.metaKey || e.ctrlKey) && e.key === '\\') {
        e.preventDefault();
        toggleSide();
      } else if (e.key === '/' && !typing && !palette) {
        e.preventDefault();
        setPalette(true);
      } else if (e.key === '?' && !typing && !palette && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        openShortcuts();
      }
    };
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  }, [palette]);

  // Close the mobile drawer when the route changes.
  useEffect(() => setSideOpen(false), [route.path]);

  // The iPhone app (ios/, docs/PHONE.md): Talk from the Action button, the Lock Screen, Control Center or
  // Siri starts the call at once (the app lets sound start without a tap); a page it names opens; what was
  // shared from another app waits in a new chat's box, and nothing is sent until the person sends it.
  useEffect(
    () =>
      listenToPhoneApp((e) => {
        if (e.kind === 'talk') talk();
        else if (e.kind === 'open' && safeAppPath(e.path)) navigate(e.path);
        else if (e.kind === 'share') {
          const text = [e.text, e.url].filter((x): x is string => typeof x === 'string' && !!x.trim()).join('\n\n');
          offerShare({ text, files: sharedFiles(e.files) });
          navigate('/');
        }
      }),
    [],
  );

  // Emergency stop, branding, a new AI-use notice and role or clearance changes reach every open tab at once. A
  // first desk or a first installed app adds its link to the sidebar.
  useEvents(['global', `user:${me?.user?.id}`], (ev) => {
    if (ev.type === 'emergency.changed' || ev.type === 'branding.changed' || ev.type === 'notice.published' || ev.type === 'me.changed' || ev.type === 'modules.changed') reload();
    else if (ev.type === 'desk.changed' && !me?.workspace?.desks) reload();
  });

  const counts = summary.counts || {};
  // On a phone the four main places get a tab bar at the bottom (TabBar.tsx says where it is not shown).
  const narrow = useNarrow();
  const tabs = narrow && !EMBED && TAB_PATHS.has(route.path);
  const unread = counts.unread || 0;

  // Desktop app: the Dock badge is what needs this person, and the window chrome follows the theme.
  useEffect(() => desktop?.setBadge(counts.needsYou || 0), [counts.needsYou]);
  // The phone's Home Screen icon carries the same number, and so does the iPhone app's (only there is phoneApp).
  useEffect(() => {
    phoneApp?.setBadge?.(counts.needsYou || 0);
    if (me?.door !== 'phone') return;
    const nav = navigator as Navigator & { setAppBadge?: (n: number) => Promise<void>; clearAppBadge?: () => Promise<void> };
    void (counts.needsYou ? nav.setAppBadge?.(counts.needsYou) : nav.clearAppBadge?.())?.catch(() => {});
  }, [counts.needsYou, me?.door]);
  // The Mac app's own parts (title bar, menus, the window behind the page) follow the same choice.
  useEffect(() => desktop?.setTheme(themeChoice), [themeChoice]);
  // …and its menus and menu-bar icon speak the page's language and list what this workspace shows.
  const { lang } = useI18n();
  const personalWs = me?.workspace?.kind === 'personal';
  useEffect(() => desktop?.setUi?.({ lang, personal: personalWs }), [lang, personalWs]);
  // A banner on the Mac only for what the one rule lets reach out (main.mjs also skips it while Sullam is in
  // front). A reminder that comes due while Sullam is in front shows here instead.
  useEvents([`user:${me?.user?.id}`], (ev) => {
    // Answered or read anywhere: a banner still showing on the Mac goes away.
    if (ev.type === 'notification.read') {
      desktop?.closeNotice?.(ev.data?.id ?? null);
      if (me?.door === 'phone') void import('../lib/push.ts').then((m) => m.closeShown(ev.data?.id ?? null)).catch(() => {});
      return;
    }
    const n = ev.data || {};
    // The one rule (server/resident/reach.ts) said it reaches out now, or something that waited goes out now.
    // The banner shows the words the server chose for it (resident/outside.ts): with "Hide details", or for
    // Confidential work, only what kind of thing it is.
    if (ev.type === 'notification.banner') {
      if (desktop) desktop.notify({ id: n.id, title: n.title, body: n.body, href: typeof n.href === 'string' ? n.href.replace(/^#/, '') : undefined });
      return;
    }
    if (ev.type === 'notification' && (n.kind === 'reminder' || n.kind === 'brief') && document.hasFocus()) toast(`${n.title}: ${String(n.body || '').split('\n')[0]}`);
  });
  const hidden = drawer || sideCollapsed;

  return (
    <div className={cx('app', drawer && 'side-drawer', !drawer && sideCollapsed && 'side-collapsed', dock.open && 'with-panel', sideOpen && 'side-open', tabs && 'with-tabs')}>
      <div className="banner-slot">{me?.emergency?.active && <EmergencyBanner />}</div>

      <Sidebar
        route={route}
        area={area}
        counts={counts}
        bell={bell}
        onBell={() => setBell((b) => !b)}
        hidden={hidden && !sideOpen}
        // The column is already reserved; a failed load is reported once, in the page.
        fallback={(children) => <Boundary key={`${area?.id}:${tries}`}>{children}</Boundary>}
      />
      <main className={cx('main', flush && 'flush')} id="main" tabIndex={-1}>
        {EMBED && <EmbedBar />}
        <div className="mobile-bar">
          <button className="btn icon ghost" onClick={() => setSideOpen(!sideOpen)} aria-label={t('Menu', 'القائمة')} aria-expanded={sideOpen}>
            <Icon name="panel-left" />
          </button>
          <b className="grow ellipsis">{pageLabel}</b>
          <CallButton />
          <button className="btn icon ghost" onClick={() => setBell((b) => !b)} aria-label={t('Updates', 'التنبيهات')} style={{ position: 'relative' }}>
            <Icon name="bell" />
            {unread > 0 && <span className="dot accent" style={{ position: 'absolute', top: 7, insetInlineEnd: 7 }} />}
          </button>
          <button className="btn icon ghost" onClick={() => navigate('/?focus=1')} aria-label={t('New chat', 'محادثة جديدة')}>
            <Icon name="square-pen" />
          </button>
        </div>
        {resolved && area && view ? (
          <PageBoundary key={`${area.id}:${tries}`} area={area.id} onLoaded={() => setTries((n) => n + 1)}>
            <Suspense fallback={<PageWait />}>
              <view.Page path={resolved.page.path} params={resolved.params} route={route} />
            </Suspense>
          </PageBoundary>
        ) : (
          <div className="page narrow">
            <Empty icon="map-pinned" title={t('This page does not exist', 'هذه الصفحة غير موجودة')} action={<Link to="/" className="btn">{t('Go home', 'العودة للرئيسية')}</Link>}>
              <span className="mono">{route.path}</span>
            </Empty>
          </div>
        )}
      </main>
      {tabs && <TabBar path={route.path} needs={counts.needsYou || 0} />}

      {/* After the page on purpose: in the desktop window a later box wins over the title strip it sits on, so these take clicks. */}
      {hidden && (
        <div className="side-reveal">
          <button onClick={toggleSide} title={t('Show sidebar (⌘\\)', 'إظهار الشريط الجانبي (⌘\\)')} aria-label={t('Show sidebar', 'إظهار الشريط الجانبي')}>
            <Icon name="panel-left-open" />
          </button>
          <button onClick={() => navigate('/?focus=1')} title={t('New chat', 'محادثة جديدة')} aria-label={t('New chat', 'محادثة جديدة')}>
            <Icon name="square-pen" />
          </button>
        </div>
      )}

      {dock.open && (
        <aside className="panel" aria-label={t('Side panel', 'اللوحة الجانبية')}>
          <Boundary key={`${dock.tab}:${dock.jobId}:${dock.sideId}:${tries}`} fallback={(e) => <LoadError error={loadMessage(e, t)} onRetry={() => setTries((n) => n + 1)} />}>
            <Suspense fallback={<PageWait />}>
              <Dock />
            </Suspense>
          </Boundary>
        </aside>
      )}

      {sideOpen && <div className="side-scrim" onClick={() => setSideOpen(false)} />}
      {bell && <Notifications onClose={() => setBell(false)} />}
      {palette && (
        <Boundary
          onError={() => {
            setPalette(false);
            toast(t('Search did not open. Check your connection and try again.', 'تعذّر فتح البحث. تحقّق من اتصالك ثم أعد المحاولة.'), { tone: 'danger' });
          }}
        >
          <Suspense fallback={null}>
            <CommandPalette />
          </Suspense>
        </Boundary>
      )}
      <ConnectionBar phone={me?.door === 'phone'} />
      <ShortcutsHost />
      <SheetHost />
      <AiNotice />
      <CallLayer />
      <ToastHost />
      <ConfirmHost />
    </div>
  );
}

/** Keeps the tab title on the page. session.tsx writes the title too when branding or theme change. */
function useTitle(title: string) {
  useEffect(() => {
    const apply = () => {
      if (document.title !== title) document.title = title;
    };
    apply();
    const el = document.querySelector('title');
    if (!el) return;
    const mo = new MutationObserver(apply);
    mo.observe(el, { childList: true, characterData: true, subtree: true });
    return () => mo.disconnect();
  }, [title]);
}

/** Shown while a page's code is fetched: the frame stays put and a spinner appears only if it takes a while. */
function PageWait() {
  const { t } = useI18n();
  return (
    <div className="page-wait" role="status" aria-label={t('Loading', 'جارٍ التحميل')}>
      <Spinner />
    </div>
  );
}

/** Catches a part of the screen that failed to load or to render, so the rest of the app keeps working. */
class Boundary extends Component<{ children: ReactNode; fallback?: (error: Error) => ReactNode; onError?: (error: Error) => void }, { error: Error | null }> {
  state: { error: Error | null } = { error: null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  componentDidCatch(error: Error) {
    this.props.onError?.(error);
  }
  render() {
    return this.state.error ? (this.props.fallback?.(this.state.error) ?? null) : this.props.children;
  }
}

// How browsers word a code file that could not be fetched.
const FETCH_FAILED = /dynamically imported module|importing a module script|failed to fetch|load failed|error loading/i;
const loadMessage = (e: Error, t: (en: string, ar: string) => string) =>
  FETCH_FAILED.test(e?.message || '') ? NETWORK_ERROR : t('Something went wrong while showing this. Try again.', 'حدث خطأ أثناء عرض هذا المحتوى. أعد المحاولة.');

/**
 * A page whose code file is gone was almost always updated while this window was open. Sullam tries once by
 * itself (the retry loads a fresh copy of the app when the server answers); only then does it ask the person.
 */
function PageFailed({ e, retry }: { e: Error; retry: () => Promise<void> }) {
  const { t } = useI18n();
  useEffect(() => {
    if (!FETCH_FAILED.test(e?.message || '')) return;
    try {
      if (Date.now() - Number(sessionStorage.getItem('sullam.refetched') || 0) < 60_000) return;
      sessionStorage.setItem('sullam.refetched', String(Date.now()));
    } catch {
      return;
    }
    void retry();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <div className="page narrow">
      <LoadError error={loadMessage(e, t)} onRetry={retry} />
    </div>
  );
}

/** A page that fails to load or render says so, with Retry, instead of taking the whole app down. */
function PageBoundary({ area, onLoaded, children }: { area: string; onLoaded: () => void; children: ReactNode }) {
  const { t } = useI18n();
  const retry = async () => {
    try {
      await loadArea(area);
    } catch {
      // After an update the files of the older version are gone; a fresh copy of the app has the new ones.
      if (navigator.onLine && (await fetch('/', { cache: 'no-store' }).then((r) => r.ok, () => false))) window.location.reload();
      return;
    }
    onLoaded();
  };
  return (
    <Boundary
      fallback={(e) => <PageFailed e={e} retry={retry} />}
    >
      {children}
    </Boundary>
  );
}

/**
 * The live connection to Sullam has been down for a few seconds: say so, keep trying, and offer to try now.
 * When it comes back the bar says so briefly and the pages reload what they missed (useOnReconnect).
 */
function ConnectionBar({ phone }: { phone: boolean }) {
  const { t } = useI18n();
  const live = useLiveStatus();
  const [show, setShow] = useState<'down' | 'back' | null>(null);
  useEffect(() => {
    if (!live.up) {
      const id = setTimeout(() => setShow('down'), 4000);
      return () => clearTimeout(id);
    }
    setShow((s) => (s ? 'back' : null));
  }, [live.up]);
  useEffect(() => {
    if (show !== 'back') return;
    const id = setTimeout(() => setShow(null), 2500);
    return () => clearTimeout(id);
  }, [show]);
  if (!show) return null;
  const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
  const text =
    show === 'back'
      ? t('Connected again.', 'عاد الاتصال.')
      : offline
        ? t('No internet connection. Sullam keeps trying.', 'لا يوجد اتصال بالإنترنت. يواصل سُلّم المحاولة.')
        : phone
          ? t('Can’t reach your Mac. Trying again…', 'تعذّر الوصول إلى جهاز الماك. نحاول من جديد…')
          : t('Connection lost. Trying again…', 'انقطع الاتصال. نحاول من جديد…');
  return (
    <div className={cx('conn-bar', show === 'back' && 'back')} role="status" aria-live="polite">
      {show === 'back' ? <Icon name="check" /> : <Spinner />}
      <span>{text}</span>
      {show === 'down' && (
        <button className="btn sm" onClick={() => hub.reconnectNow()}>
          {t('Try now', 'حاول الآن')}
        </button>
      )}
    </div>
  );
}

function EmergencyBanner() {
  const { t, rel } = useI18n();
  const { me, can } = useSession();
  const e = me!.emergency;
  return (
    <div className="estop" role="alert">
      <Icon name="octagon-x" />
      <span>
        {t('Emergency stop is on. Agents can only read; nothing is drafted, changed or sent.', 'الإيقاف الطارئ مفعّل. يمكن للوكلاء القراءة فقط، ولا تتم أي صياغة أو تعديل أو إرسال.')}
        {e.reason ? ` — ${e.reason}` : ''}
        {e.at ? <span style={{ opacity: 0.8, fontWeight: 400 }}> · {rel(e.at)}</span> : null}
      </span>
      {can('emergency') && (
        <Link to="/settings/emergency" className="btn sm">
          {t('Review', 'مراجعة')}
        </Link>
      )}
    </div>
  );
}

const KIND_ICON: Record<string, string> = {
  approval: 'shield-check',
  signoff: 'stamp',
  question: 'message-circle-question',
  'job.done': 'circle-check',
  'job.failed': 'circle-x',
  routine: 'workflow',
  lesson: 'graduation-cap',
  rung: 'chevrons-up',
  digest: 'newspaper',
  info: 'info',
};

function Notifications({ onClose }: { onClose: () => void }) {
  const { t } = useI18n();
  const { me } = useSession();
  const { data, error, reload, setData } = useApi<{ items: any[]; unread: number }>('notifications');
  const ref = useRef<HTMLDivElement>(null);
  useLayer(ref, true, onClose);
  useEvents([`user:${me!.user!.id}`], (ev) => {
    if (ev.type === 'notification') setData((d) => ({ items: [ev.data, ...(d?.items || [])], unread: (d?.unread || 0) + 1 }));
    if (ev.type === 'notification.read') reload(true);
  });
  const items = data?.items || [];
  const mark = async (n: any, outcome: 'useful' | 'not_useful') => {
    try {
      await api(`resident/outcome/${n.id}`, { body: { outcome } });
      setData((d) => ({ items: (d?.items || []).map((x) => (x.id === n.id ? { ...x, data: { ...(x.data || {}), outcome } } : x)), unread: d?.unread || 0 }));
    } catch (e) {
      toastError(e);
    }
  };
  const open = async (n: any) => {
    if (!n.read_at) api('notifications/read', { body: { id: n.id } }).catch(() => {});
    onClose();
    if (n.href) navigate(n.href.replace(/^#/, ''));
  };
  return (
    <>
      <div style={{ position: 'fixed', inset: 0, zIndex: 47 }} onMouseDown={onClose} />
      <div ref={ref} className="popover ntf-pop" role="dialog" aria-modal="true" aria-label={t('Notifications', 'الإشعارات')} tabIndex={-1}>
        <div className="popover-head">
          <b className="grow">{t('Updates', 'التنبيهات')}</b>
          {!!data?.unread && (
            <button
              className="btn sm ghost"
              onClick={async () => {
                await api('notifications/read', { body: {} });
                reload(true);
              }}
            >
              {t('Mark all read', 'تعليم الكل كمقروء')}
            </button>
          )}
        </div>
        <div className="popover-body">
          {error && !data && <LoadError error={error} onRetry={() => reload()} />}
          {!items.length && !(error && !data) && <Empty icon="bell-off" title={t('Nothing new', 'لا جديد')} />}
          {items.map((n) => (
            <div key={n.id} className={cx('ntf', !n.read_at && 'unread')} onClick={() => open(n)} role="button" tabIndex={0} onKeyDown={(e) => e.key === 'Enter' && open(n)}>
              <span className={cx('ico', n.attention && 'attention')}>
                <Icon name={KIND_ICON[n.kind] || 'bell'} />
              </span>
              <div className="grow">
                <div className="row" style={{ alignItems: 'baseline' }}>
                  <b className="grow small">{n.title}</b>
                  <RelTime at={n.created_at} className="tiny muted" />
                </div>
                {n.body && <div className="small muted ntf-body">{n.body}</div>}
                {n.attention && !n.read_at && <Badge tone="attention" className="mt-8">{t('Needs you', 'بانتظارك')}</Badge>}
                {/* Something a watch found and Sullam told (round 19): was it worth it? Sullam learns in the open from this. */}
                {!!n.data?.events && (
                  <div className="ntf-outcome row gap-8 mt-8" onClick={(e) => e.stopPropagation()}>
                    {n.data.outcome ? (
                      <span className="tiny muted">{n.data.outcome === 'useful' ? t('You marked it useful', 'علّمته مفيدًا') : t('You marked it not useful', 'علّمته غير مفيد')}</span>
                    ) : (
                      (['useful', 'not_useful'] as const).map((o) => (
                        <button key={o} type="button" className="btn sm ghost" onClick={() => void mark(n, o)}>
                          <Icon name={o === 'useful' ? 'thumbs-up' : 'thumbs-down'} size={13} />
                          {o === 'useful' ? t('Useful', 'مفيد') : t('Not useful', 'غير مفيد')}
                        </button>
                      ))
                    )}
                  </div>
                )}
              </div>
            </div>
          ))}
        </div>
        <Link to="/activity" className="ntf-all" onClick={onClose}>
          <Icon name="activity" size={14} />
          {t('See all activity', 'عرض كل النشاط')}
          <Icon name="arrow-right" size={13} />
        </Link>
      </div>
    </>
  );
}

// Re-exported so pages can show classification next to titles without another import.
export { Cls, toast };
