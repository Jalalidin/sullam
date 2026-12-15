// Web search through a model's own search. Each provider runs the search its own way (a server tool on
// the API, or the search switch of the provider's own installed tool); all of them get the same short
// instruction and answer in the same small JSON shape, which this file reads back. Where the provider
// also lists the pages it really found, results are checked against that list, so a link the model
// made up never reaches the person.
import { cutText } from '../agent/text.ts';

export interface WebHit {
  title: string;
  url: string;
  snippet?: string;
  /** When the page was published or last changed, as the source said it. */
  age?: string;
}

export interface WebSearchOut {
  hits: WebHit[];
  /** Two or three sentences on what the results say. */
  summary?: string;
  queries?: string[];
}

export type Recency = 'day' | 'week' | 'month' | 'year';
export const RECENCY: Recency[] = ['day', 'week', 'month', 'year'];

export interface WebSearchOpts {
  count: number;
  /** Only pages on this site, e.g. "who.int". */
  site?: string;
  /** Only pages from the past day, week, month or year. */
  recency?: Recency;
  signal?: AbortSignal;
}

export const SEARCH_SYSTEM =
  'You run web searches for an assistant app. Search the web for the request, open nothing else, then reply with JSON only and no other text, in this shape: ' +
  '{"summary": "two or three sentences on what the results say, with dates where they matter", "results": [{"title": "page title", "url": "https://...", "snippet": "one or two sentences from that page", "published": "date if the page shows one"}]}. ' +
  'Use only pages this search actually found. Best results first.';

export function searchPrompt(query: string, o: WebSearchOpts): string {
  return [`Search the web for: ${query}`, o.site ? `Only pages on ${o.site}.` : '', o.recency ? `Only pages from the past ${o.recency}.` : '', `List up to ${o.count} results.`].filter(Boolean).join('\n');
}

const clip = (s: string, n: number) => (s.length > n ? cutText(s, n - 1).trimEnd() + '…' : s);
const str = (v: unknown) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '');

/** One way of writing an address, so the same page found twice counts once. */
export function sameUrl(raw: string): string {
  try {
    const u = new URL(raw);
    u.hash = '';
    for (const k of [...u.searchParams.keys()]) if (/^(utm_|fbclid|gclid|ref$|ref_src)/i.test(k)) u.searchParams.delete(k);
    return `${u.hostname.replace(/^www\./, '').toLowerCase()}${u.pathname.replace(/\/+$/, '')}${u.search}`;
  } catch {
    return raw;
  }
}
const hostOf = (raw: string) => {
  try {
    return new URL(raw).hostname.replace(/^www\./, '').toLowerCase();
  } catch {
    return '';
  }
};
const isWeb = (raw: string) => /^https?:\/\/[^\s/]+\.[^\s]+/i.test(raw);

/** The last JSON object in a reply that has a results list (models sometimes write a sentence first). */
function lastJson(text: string): any {
  const t = text.replace(/```(?:json)?/gi, '');
  for (let end = t.lastIndexOf('}'); end > 0; end = t.lastIndexOf('}', end - 1)) {
    for (let start = t.lastIndexOf('{', end); start >= 0; start = t.lastIndexOf('{', start - 1)) {
      try {
        const j = JSON.parse(t.slice(start, end + 1));
        if (j && typeof j === 'object' && Array.isArray(j.results)) return j;
      } catch {
        /* keep looking */
      }
      if (end - start > 60_000) break;
    }
  }
  return null;
}

/**
 * Reads a model's reply into results. `found` is what the provider says the search returned (empty when
 * it does not say); `hosts` are sites the provider cited without a usable address (Google's redirect links).
 */
export function readSearchReply(text: string, found: WebHit[], count: number, hosts: string[] = []): WebSearchOut {
  const j = lastJson(text || '');
  const known = new Map(found.filter((h) => isWeb(h.url)).map((h) => [sameUrl(h.url), h]));
  const knownHosts = new Set([...[...known.values()].map((h) => hostOf(h.url)), ...hosts.map((h) => h.replace(/^www\./, '').toLowerCase())].filter(Boolean));
  const hits: WebHit[] = [];
  const seen = new Set<string>();
  const add = (h: WebHit) => {
    const k = sameUrl(h.url);
    if (!isWeb(h.url) || seen.has(k) || hits.length >= count) return;
    seen.add(k);
    hits.push({ title: clip(h.title || hostOf(h.url), 200), url: h.url, ...(h.snippet ? { snippet: clip(h.snippet, 400) } : {}), ...(h.age ? { age: clip(h.age, 40) } : {}) });
  };
  for (const r of Array.isArray(j?.results) ? j.results : []) {
    const url = str(r?.url);
    if (!isWeb(url)) continue;
    const was = known.get(sameUrl(url));
    // With a list from the provider, a page must be on it, or at least on a site the search returned.
    if ((known.size || knownHosts.size) && !was && !knownHosts.has(hostOf(url))) continue;
    add({ title: str(r?.title) || was?.title || '', url, snippet: str(r?.snippet) || was?.snippet, age: str(r?.published) || was?.age });
  }
  for (const h of known.values()) add(h);
  // No JSON and no list: take the links written in the reply.
  if (!hits.length && !known.size)
    for (const m of (text || '').matchAll(/\[([^\]]{1,200})\]\((https?:\/\/[^)\s]+)\)|(https?:\/\/[^\s)\]"'<>]+)/g)) add({ title: m[1] || '', url: (m[2] || m[3]).replace(/[.,;:]+$/, '') });
  const summary = str(j?.summary) || (j ? '' : clip(str((text || '').replace(/\{[\s\S]*\}/g, '')), 600));
  return { hits, ...(summary ? { summary: clip(summary, 900) } : {}) };
}
