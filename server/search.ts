// Global search (the ⌘K palette and the agent's "find anything" tool). Each feature registers a
// provider; results are merged by kind. Providers must apply the user's access rules themselves.
import type { User } from './policy.ts';

export interface SearchHit {
  kind: 'chat' | 'project' | 'desk' | 'document' | 'record' | 'routine' | 'job' | 'person' | 'module' | 'action' | 'skill';
  id: string;
  title: string;
  subtitle?: string;
  href: string; // in-app hash route, e.g. #/library/doc/<id>
  icon?: string; // lucide icon name
  badge?: string;
  attention?: boolean; // shown under "Needs attention"
  score?: number;
}

type Provider = (user: User, q: string, limit: number) => Promise<SearchHit[]> | SearchHit[];
export type SearchKind = SearchHit['kind'];
const providers: { id: string; fn: Provider; kinds?: SearchKind[] }[] = [];

/**
 * `kinds` names what a provider can return, so a search for one kind skips the others. A provider that does
 * not say runs for every kind and its other hits are dropped.
 */
export function registerSearchProvider(id: string, fn: Provider, kinds?: SearchKind[]) {
  const i = providers.findIndex((p) => p.id === id);
  if (i >= 0) providers.splice(i, 1);
  providers.push({ id, fn, kinds });
}

export async function searchAll(user: User, q: string, limit = 8): Promise<SearchHit[]> {
  return (await searchKinds(user, q, { limit })).hits;
}

/**
 * At most `limit` hits of each kind, or of `kind` alone, and the kinds that had more than that (issue 728):
 * each provider is asked for one more than it shows, so the palette can offer "See all" only where there is
 * something further to see.
 */
export async function searchKinds(user: User, q: string, o: { limit?: number; kind?: SearchKind } = {}): Promise<{ hits: SearchHit[]; more: SearchKind[] }> {
  const limit = Math.max(1, o.limit || 8);
  const asked = o.kind ? providers.filter((p) => !p.kinds || p.kinds.includes(o.kind!)) : providers;
  const out = await Promise.all(
    asked.map(async (p) => {
      try {
        return await p.fn(user, q, limit + 1);
      } catch (e) {
        console.warn('[search]', p.id, (e as Error).message);
        return [];
      }
    }),
  );
  const hits: SearchHit[] = [];
  const shown = new Map<SearchKind, number>();
  const more = new Set<SearchKind>();
  for (const h of out.flat()) {
    if (o.kind && h.kind !== o.kind) continue;
    const n = shown.get(h.kind) || 0;
    if (n >= limit) {
      more.add(h.kind);
      continue;
    }
    shown.set(h.kind, n + 1);
    hits.push(h);
  }
  return { hits, more: [...more] };
}
