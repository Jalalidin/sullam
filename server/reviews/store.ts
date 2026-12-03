// Document check definitions, seeded from the pack.
import { registerMigration, all, run, now, J, P } from '../db.ts';
import { normalizeReview, type ReviewDef } from './types.ts';

registerMigration('121_reviews', `CREATE TABLE review_defs (id TEXT PRIMARY KEY, def_json TEXT NOT NULL, updated_at TEXT);`);

let cache: Map<string, ReviewDef> | null = null;
export function upsertReview(raw: any) {
  const def = normalizeReview(raw);
  run('INSERT INTO review_defs (id, def_json, updated_at) VALUES (?,?,?) ON CONFLICT(id) DO UPDATE SET def_json = excluded.def_json, updated_at = excluded.updated_at', def.id, J(raw), now());
  cache = null;
  return def;
}
export function listReviews(): ReviewDef[] {
  if (!cache) {
    cache = new Map();
    for (const r of all<any>('SELECT id, def_json FROM review_defs ORDER BY id'))
      try {
        cache.set(r.id, normalizeReview(P(r.def_json)));
      } catch (e) {
        console.warn('[reviews] unusable definition', r.id, (e as Error).message);
      }
  }
  return [...cache.values()];
}
export const getReviewDef = (id: string) => listReviews().find((d) => d.id === id);
export const reviewsFor = (module: string, entity: string) => listReviews().filter((d) => d.parent.module === module && d.parent.entity === entity);
export function clearReviewCache() {
  cache = null;
}
