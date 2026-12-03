// Library area: search and browsing (/library, with its collections as chips on the page) and the
// document viewer (/library/doc/:id, full width so the text, outline and access panel fit side by side).
import './library.css';
import type { AreaDef, PageRoute } from '../../lib/area.ts';
import { AREA } from '../../routes.tsx';
import { DocPage } from './DocPage.tsx';
import { LibraryPage } from './LibraryPage.tsx';

// Rail details (label, icon, order) are listed once in web/routes.tsx.
export const area: AreaDef = { ...AREA.library };

export const routes: PageRoute[] = [
  { path: '/library', area: 'library', render: (_, r) => <LibraryPage route={r} /> },
  { path: '/library/doc/:id', area: 'library', sidebar: false, render: (p, r) => <DocPage id={p.id!} route={r} /> },
];
