// Document checks: scans uploaded on a record are read, paired with the item they pay or prove, checked
// against the policy and accepted or rejected by a person. Definitions come from the pack's reviews/.
import type { Feature } from '../feature.ts';
import { registerRecordExtra } from '../modules/registry.ts';
import { record as ledger } from '../ledger.ts';
import { clearReviewCache, upsertReview } from './store.ts';
import { reviewsExtra } from './engine.ts';
import { reviewsRouter } from './routes.ts';

export const feature: Feature = {
  id: 'reviews',
  register(api) {
    api.route('/reviews', reviewsRouter);
    registerRecordExtra('reviews', reviewsExtra);
  },
  seed(pack) {
    let n = 0;
    for (const raw of pack.reviews || []) {
      try {
        upsertReview(raw);
        n++;
      } catch (e) {
        console.warn('[reviews] skipped', raw?.id, (e as Error).message);
      }
    }
    if (n) ledger({ actor: 'system', actorType: 'system', action: 'reviews.seeded', subject: 'reviews', summary: `Set up ${n} document ${n === 1 ? 'check' : 'checks'}.` });
  },
  reset() {
    clearReviewCache();
  },
};
