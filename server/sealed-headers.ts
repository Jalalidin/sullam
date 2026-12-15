// Custom headers often carry a key (an X-API-Key), so they are kept sealed like tokens (#131): for connectors,
// model connections and outside agents. A value stored before then (plain JSON) still reads, and is sealed once
// at start by a migration in each store (sealStoredHeaders).
import { all, run, P } from './db.ts';
import { seal, unseal } from './config.ts';

type Headers = Record<string, string>;

/** What is stored for a set of headers: sealed, or null for none. */
export function sealHeaders(h: Headers | null | undefined): string | null {
  return h == null ? null : seal(JSON.stringify(h));
}

/** The headers a stored value holds, sealed or (from before #131) plain. */
export function openHeaders<T>(stored: string | null | undefined, fallback: T): Headers | T {
  if (!stored) return fallback;
  if (stored.startsWith('v1:')) return (JSON.parse(unseal(stored) || 'null') as Headers | null) ?? fallback;
  return P<Headers | T>(stored, fallback) ?? fallback;
}

/** Seals the headers a table still keeps plainly. Run once, as a migration. */
export function sealStoredHeaders(table: 'mcp_servers' | 'connections' | 'outside_agents') {
  for (const r of all<{ id: string; h: string }>(`SELECT id, headers_json AS h FROM ${table} WHERE headers_json IS NOT NULL AND headers_json NOT LIKE 'v1:%'`)) {
    run(`UPDATE ${table} SET headers_json = ? WHERE id = ?`, sealHeaders(P<Headers | null>(r.h, null)), r.id);
  }
}
