// Contract for app areas. Each folder web/pages/<area>/index.tsx exports `area` and `routes`.
// The shell builds the sidebar and routing from these.
import type { ComponentType, ReactNode } from 'react';
import type { Bi } from './i18n.tsx';
import type { Route } from './router.tsx';

export type Params = Record<string, string | undefined>;

export interface AreaDef {
  id: string;
  label: Bi;
  icon: string; // lucide kebab-case name
  href: string; // where the sidebar link goes
  order: number; // position among the sidebar links (lower first)
  /**
   * Where the area is reached from. Home has none: it is "New chat" and the history.
   * - primary: a sidebar link for everyone.
   * - team: a sidebar link once it has something to show (a team workspace, a first desk, an installed app).
   * - settings: listed in Settings, never in the sidebar links.
   */
  nav?: 'primary' | 'team' | 'settings';
  perm?: string; // only shown when the user has this permission (see server/policy.ts)
  /** The area's own list, shown in the sidebar under the links in place of the history. */
  Sidebar?: ComponentType<{ route: Route }>;
  /** Count next to the sidebar link (e.g. items needing the user). */
  badgeKey?: string; // key in /api/activity/summary counts
}

export interface PageRoute {
  path: string; // matchPath pattern, e.g. '/library/doc/:id'
  area: string; // AreaDef.id that lights up in the sidebar
  render: (params: Params, route: Route) => ReactNode;
  sidebar?: boolean; // false hides the whole sidebar on this page (a document reader)
  flush?: boolean; // page manages its own scrolling (chat, split views)
}
