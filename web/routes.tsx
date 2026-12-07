// Route registry. Areas and their URL patterns are listed once here, so the sidebar and the frame are
// known at once. Each area's pages, sidebar and styles live in pages/<area>/index.tsx and are
// fetched the first time the area is opened.
import { lazy, type ComponentType } from 'react';
import { matchPath, type Route } from './lib/router.tsx';
import type { AreaDef, PageRoute, Params } from './lib/area.ts';

type AreaModule = { area: AreaDef; routes: PageRoute[] };
/** An area as the sidebar lists it. `sidebar` says the area brings its own list for the sidebar. */
export type AreaInfo = Omit<AreaDef, 'Sidebar'> & { sidebar?: boolean };
/** A page before its code has loaded: the pattern and how the frame lays it out. */
export type PageInfo = Omit<PageRoute, 'render'>;

interface Entry {
  info: AreaInfo;
  /** URL patterns in matching order. Each must also appear, with its render, in the area's index.tsx. */
  pages: (string | Omit<PageInfo, 'area'>)[];
  load: () => Promise<AreaModule>;
}

const TABLE: Entry[] = [
  {
    info: { id: 'home', label: { en: 'Chat', ar: 'المحادثة' }, icon: 'message-square', href: '/', order: 0, sidebar: true },
    pages: ['/', { path: '/chat/:id', flush: true }, { path: '/meeting/:id', flush: true }],
    load: () => import('./pages/home/index.tsx'),
  },
  {
    // No sidebar link of its own: projects are listed at the top of the chat history.
    info: { id: 'projects', label: { en: 'Projects', ar: 'المشاريع' }, icon: 'folder', href: '/projects', order: 2 },
    pages: ['/projects', '/project/:id'],
    load: () => import('./pages/projects/index.tsx'),
  },
  {
    // The agents: Sullam working on its own between conversations. Each agent is one conversation
    // (/agent is the first one's, /agent/:id another's) with its details beside it on demand. No link
    // of its own: the agents are listed at the top of the sidebar's list (shell/Agents.tsx).
    info: { id: 'agent', label: { en: 'Assistant', ar: 'المساعد' }, icon: 'bot', href: '/agent', order: 3 },
    pages: [{ path: '/agent', flush: true }, { path: '/agent/:id', flush: true }],
    load: () => import('./pages/agent/index.tsx'),
  },
  {
    info: { id: 'desks', label: { en: 'Desks', ar: 'المكاتب' }, icon: 'briefcase-business', href: '/desks', order: 10, nav: 'team', badgeKey: 'reviews', sidebar: true },
    pages: ['/desks', '/desk/:id/:tab?'],
    load: () => import('./pages/desks/index.tsx'),
  },
  {
    info: { id: 'activity', label: { en: 'Activity', ar: 'النشاط' }, icon: 'activity', href: '/activity', order: 5, nav: 'team', badgeKey: 'needsYou' },
    pages: ['/activity'],
    load: () => import('./pages/activity/index.tsx'),
  },
  {
    info: { id: 'routines', label: { en: 'Workflows', ar: 'مسارات العمل' }, icon: 'workflow', href: '/routines', order: 30, nav: 'primary' },
    pages: ['/routines', '/routines/:id'],
    load: () => import('./pages/routines/index.tsx'),
  },
  {
    info: { id: 'skills', label: { en: 'Skills', ar: 'المهارات' }, icon: 'wand-sparkles', href: '/skills', order: 35, nav: 'settings' },
    pages: ['/skills'],
    load: () => import('./pages/skills/index.tsx'),
  },
  {
    info: { id: 'memory', label: { en: 'Memory', ar: 'الذاكرة' }, icon: 'brain', href: '/memory', order: 37, nav: 'settings' },
    pages: ['/memory'],
    load: () => import('./pages/memory/index.tsx'),
  },
  {
    info: { id: 'library', label: { en: 'Library', ar: 'المكتبة' }, icon: 'library-big', href: '/library', order: 20, nav: 'primary' },
    pages: ['/library', { path: '/library/doc/:id', sidebar: false }],
    load: () => import('./pages/library/index.tsx'),
  },
  {
    info: { id: 'apps', label: { en: 'Apps', ar: 'التطبيقات' }, icon: 'blocks', href: '/apps', order: 50, nav: 'team', sidebar: true },
    pages: ['/apps', '/apps/:module/:entity?', '/record/:id', '/record/:id/doc/:doc'],
    load: () => import('./pages/apps/index.tsx'),
  },
  {
    info: { id: 'ledger', label: { en: 'Ledger', ar: 'السجل' }, icon: 'scroll-text', href: '/ledger', order: 80, nav: 'settings' },
    pages: ['/ledger'],
    load: () => import('./pages/ledger/index.tsx'),
  },
  {
    info: { id: 'admin', label: { en: 'Settings', ar: 'الإعدادات' }, icon: 'settings', href: '/settings', order: 90, nav: 'settings', sidebar: true },
    // /admin/... is where these pages used to live; old links and bookmarks keep working.
    pages: ['/settings/:section?', '/admin/:section?'],
    load: () => import('./pages/admin/index.tsx'),
  },
];

/** Sidebar details by area id; an area's index.tsx spreads its own entry into the `area` it exports. */
export const AREA: Record<string, AreaInfo> = Object.fromEntries(TABLE.map((e) => [e.info.id, e.info]));
export const AREAS: AreaInfo[] = TABLE.map((e) => e.info).sort((a, b) => a.order - b.order);
export const ROUTES: PageInfo[] = TABLE.flatMap((e) => e.pages.map((p) => ({ area: e.info.id, ...(typeof p === 'string' ? { path: p } : p) })));

export function resolve(route: Route): { page: PageInfo; params: Params; area: AreaInfo | undefined } | null {
  for (const page of ROUTES) {
    const params = matchPath(page.path, route.path);
    if (params) return { page, params, area: AREA[page.area] };
  }
  return null;
}

// ---- loading an area's code ------------------------------------------------
const modules = new Map<string, Promise<AreaModule>>();

/** Fetches an area's code once. A failed fetch is forgotten, so asking again tries again. */
export function loadArea(id: string): Promise<AreaModule> {
  let p = modules.get(id);
  if (!p) {
    const entry = TABLE.find((e) => e.info.id === id)!;
    p = entry.load().then((m) => {
      if ((import.meta as any).env?.DEV) check(entry, m);
      return m;
    });
    modules.set(id, p);
    p.catch(() => {
      modules.delete(id);
      views.delete(id);
    });
  }
  return p;
}

/** Development only: the table above and the area's own index.tsx must agree. */
function check(entry: Entry, m: AreaModule) {
  const mine = ROUTES.filter((r) => r.area === entry.info.id);
  const same = mine.length === m.routes.length && mine.every((r) => m.routes.some((x) => x.path === r.path && !!x.flush === !!r.flush && (x.sidebar !== false) === (r.sidebar !== false)));
  if (!same || !!m.area.Sidebar !== !!entry.info.sidebar) console.error(`routes.tsx and pages/${entry.info.id}/index.tsx list different pages or sidebar settings.`);
}

export interface AreaView {
  Page: ComponentType<{ path: string; params: Params; route: Route }>;
  Sidebar: ComponentType<{ route: Route }>;
}
const views = new Map<string, AreaView>();

/** The area's page and sidebar as lazy components; render them inside Suspense. */
export function areaView(id: string): AreaView {
  let v = views.get(id);
  if (!v) {
    v = {
      Page: lazy(async () => {
        const m = await loadArea(id);
        return { default: ({ path, params, route }: { path: string; params: Params; route: Route }) => m.routes.find((r) => r.path === path)?.render(params, route) ?? null };
      }),
      Sidebar: lazy(async () => {
        const m = await loadArea(id);
        return { default: m.area.Sidebar || (() => null) };
      }),
    };
    views.set(id, v);
  }
  return v;
}
