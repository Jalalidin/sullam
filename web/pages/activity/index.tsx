// Activity: what agents are doing now, what they did, and what is waiting on people.
// ?job=<id> opens that job in the live panel; ?tab= picks running, needs or history.
import './activity.css';
import '../../agent/agent.css';
import type { AreaDef, PageRoute } from '../../lib/area.ts';
import { AREA } from '../../routes.tsx';
import { ActivityPage } from './Activity.tsx';

// Rail details (label, icon, order) are listed once in web/routes.tsx.
export const area: AreaDef = AREA.activity;

export const routes: PageRoute[] = [{ path: '/activity', area: 'activity', render: (_p, route) => <ActivityPage route={route} /> }];
