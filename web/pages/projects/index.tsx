// Projects area: the list of projects (/projects) and one project (/project/:id). The sidebar keeps the
// chat history, with the Projects group at its top (shell/Projects.tsx).
import './projects.css';
import '../../agent/agent.css';
import type { AreaDef, PageRoute } from '../../lib/area.ts';
import { AREA } from '../../routes.tsx';
import { ProjectsList } from './ProjectsList.tsx';
import { ProjectPage } from './ProjectPage.tsx';

export const area: AreaDef = { ...AREA.projects };

export const routes: PageRoute[] = [
  { path: '/projects', area: 'projects', render: (_p, route) => <ProjectsList route={route} /> },
  { path: '/project/:id', area: 'projects', render: (p) => <ProjectPage key={p.id} id={p.id!} /> },
];
