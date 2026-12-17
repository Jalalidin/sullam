// Apps (modules): manifests from the client pack, the catalogue and the AI builder; generated agent
// tools; generic records UI API. See docs/MODULES_ROUTINES.md.
import type { Feature } from '../feature.ts';
import './store.ts';
import { loadModules, clearModules, upsertModule, getModule } from './registry.ts';
import { modulesRouter, recordsRouter } from './routes.ts';
import { registerModuleSearch } from './search.ts';
import { catalogueTemplates } from './builder.ts';
import { setSamples } from './store.ts';
import { seedPackRecords } from './seeding.ts';
import { Cron } from 'croner';
import { TIME_ZONE } from '../resident/when.ts';
import { ensureDatedFormulasFresh, recalculateLinked } from './derive.ts';
import { parametersRouter, resetParameters } from '../parameters.ts';

let dailyRefresh: Cron | null = null;

export const feature: Feature = {
  id: 'modules',
  register(api) {
    api.route('/modules', modulesRouter);
    api.route('/records', recordsRouter);
    api.route('/parameters', parametersRouter);
  },
  seed(pack) {
    // Client apps: core and industry apps arrive installed; add-ons (such as the CRM) wait in the catalogue.
    // All apps first, so links between apps resolve whatever order the records arrive in.
    const rows = pack.modules.map((raw, i) => upsertModule(raw, 'pack', { installed: (raw?.category || 'addon') !== 'addon', by: 'system', sort: i }));
    for (const row of rows) if (row.installed) seedPackRecords(pack, row.manifest);
    // Repeat until nothing changes, so chains (invoice → contract → investor) settle in any order.
    for (let pass = 0; pass < 4 && recalculateLinked() > 0; pass++);
    catalogueTemplates().forEach((tpl, i) => {
      if (getModule(tpl.id)) return;
      const row = upsertModule({ ...tpl.manifest, version: '1.0.0' }, 'catalogue', { installed: false, category: 'template', sort: 100 + i });
      setSamples(row.id, tpl.samples);
    });
  },
  start() {
    loadModules();
    registerModuleSearch();
    // Days late, days to expiry and other today()-based figures: once a day, and now if the server slept.
    dailyRefresh?.stop();
    dailyRefresh = new Cron('1 0 * * *', { timezone: TIME_ZONE, protect: true, unref: true }, () => {
      try {
        ensureDatedFormulasFresh();
      } catch (e) {
        console.warn('[modules] daily refresh', (e as Error).message);
      }
    });
    ensureDatedFormulasFresh();
  },
  reset() {
    clearModules();
    resetParameters();
  },
};
