// Connected systems: the organisation's ledger, payment gateway, portals and registers, simulated
// until they are connected for real. Workflows call them with the call_system step; operations
// marked agent: true are tools for Sullam's agent.
import type { Feature } from '../feature.ts';
import { registerRecordExtra } from '../modules/registry.ts';
import { record as ledger } from '../ledger.ts';
import { clearConnectorCache, getConnector, upsertConnector } from './store.ts';
import { systemsExtra } from './engine.ts';
import { connectorsRouter, inboundRouter } from './routes.ts';
import { registerActorNamer } from '../modules/registry.ts';
import { registerConnectorTools, unregisterConnectorTools } from './tools.ts';

export const feature: Feature = {
  id: 'connectors',
  register(api) {
    api.route('/connectors', connectorsRouter);
    api.route('/inbound', inboundRouter);
    // "system:tamm" in history and notes reads as the system's name.
    registerActorNamer((by, lang) => {
      if (!by.startsWith('system:')) return undefined;
      const d = getConnector(by.slice(7));
      return d ? (lang === 'ar' ? d.name.ar || d.name.en : d.name.en) : undefined;
    });
    registerRecordExtra('systems', systemsExtra);
  },
  seed(pack) {
    let n = 0;
    for (const raw of pack.connectors || []) {
      try {
        upsertConnector(raw);
        n++;
      } catch (e) {
        console.warn('[connectors] skipped', raw?.id, (e as Error).message);
      }
    }
    if (n) ledger({ actor: 'system', actorType: 'system', action: 'connectors.seeded', subject: 'connectors', summary: `Set up ${n} connected ${n === 1 ? 'system' : 'systems'}.` });
  },
  start() {
    registerConnectorTools();
  },
  reset() {
    unregisterConnectorTools();
    clearConnectorCache();
  },
};
