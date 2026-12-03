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
const providers: { id: string; fn: Provider }[] = [];

export function registerSearchProvider(id: string, fn: Provider) {
  const i = providers.findIndex((p) => p.id === id);
  if (i >= 0) providers.splice(i, 1);
  providers.push({ id, fn });
}

export async function searchAll(user: User, q: string, limit = 8): Promise<SearchHit[]> {
  const out = await Promise.all(
    providers.map(async (p) => {
      try {
        return await p.fn(user, q, limit);
      } catch (e) {
        console.warn('[search]', p.id, (e as Error).message);
        return [];
      }
    }),
  );
  return out.flat();
}
