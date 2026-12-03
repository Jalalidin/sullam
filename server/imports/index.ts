// Imports: files (bank statements, register exports) read into an app's list, with each line matched
// to the record it belongs to. Definitions come from the pack's imports/ folder.
import type { Feature } from '../feature.ts';
import { registerRecordExtra } from '../modules/registry.ts';
import { record as ledger } from '../ledger.ts';
import { clearImportCache, upsertImport } from './store.ts';
import { lineExtra } from './engine.ts';
import { importsRouter } from './routes.ts';

export const feature: Feature = {
  id: 'imports',
  register(api) {
    api.route('/imports', importsRouter);
    registerRecordExtra('importLine', lineExtra);
  },
  seed(pack) {
    let n = 0;
    for (const raw of pack.imports || []) {
      try {
        upsertImport(raw);
        n++;
      } catch (e) {
        console.warn('[imports] skipped', raw?.id, (e as Error).message);
      }
    }
    if (n) ledger({ actor: 'system', actorType: 'system', action: 'imports.seeded', subject: 'imports', summary: `Set up ${n} file ${n === 1 ? 'import' : 'imports'}.` });
  },
  reset() {
    clearImportCache();
  },
};
