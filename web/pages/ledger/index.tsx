// Ledger: the hash-chained audit trail of every action by people and agents.
import './ledger.css';
import type { AreaDef, PageRoute } from '../../lib/area.ts';
import { AREA } from '../../routes.tsx';
import { LedgerPage } from './Ledger.tsx';

// Rail details (label, icon, order) are listed once in web/routes.tsx.
export const area: AreaDef = AREA.ledger;

export const routes: PageRoute[] = [{ path: '/ledger', area: 'ledger', render: (_p, route) => <LedgerPage route={route} /> }];
