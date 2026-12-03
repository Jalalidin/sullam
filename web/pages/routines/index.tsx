// Routines area: the list (/routines) and one routine (/routines/:id). The list page carries its own
// filters (state, desk, last run failed, waiting mid-way); the sidebar keeps the conversations.
import './routines.css';
import type { AreaDef, PageRoute } from '../../lib/area.ts';
import { AREA } from '../../routes.tsx';
import { RoutineDetail } from './RoutineDetail.tsx';
import { RoutinesList } from './RoutinesList.tsx';

// Rail details (label, icon, order) are listed once in web/routes.tsx.
export const area: AreaDef = { ...AREA.routines };

export const routes: PageRoute[] = [
  { path: '/routines', area: 'routines', render: (_, r) => <RoutinesList route={r} /> },
  { path: '/routines/:id', area: 'routines', render: (p, r) => <RoutineDetail key={p.id} id={p.id!} route={r} /> },
];
