// Reading the best few results of a search at once, side by side, so the model has the pages' own words
// in the same step as the results and seldom needs a second step to read them. A page that takes longer
// than a few seconds is left out; the result's own extract stands in for it. Pages read here are kept in
// memory for an hour (public pages only: nothing is written to disk and nothing becomes an attachment).
import type { User } from '../policy.ts';
import { fetchLink, LinkError } from '../attachments/fetchLink.ts';
import { pickParts, type ReadPart } from '../attachments/service.ts';
import { parseFile } from '../kb/ingest.ts';

const KEEP_MS = 3_600_000;
const MAX_KEPT = 100;
/** Larger pages (long PDFs) are left to read_page, which reads them whole. */
const MAX_BYTES = 3 * 1024 * 1024;

interface Kept {
  at: number;
  title: string;
  parts: ReadPart[];
}
const kept = new Map<string, Kept>();
export const clearPageCache = () => kept.clear();

const ext = (contentType: string) => (/pdf/i.test(contentType) ? 'pdf' : /html|xml/i.test(contentType) ? 'html' : /^text\//i.test(contentType) || /json/i.test(contentType) ? 'txt' : '');

async function load(u: User, url: string, signal: AbortSignal): Promise<Kept | null> {
  const was = kept.get(url);
  if (was && Date.now() - was.at < KEEP_MS) return was;
  const got = await fetchLink(url, signal);
  const kind = ext(got.contentType || '');
  if (!kind || got.body.length > MAX_BYTES) return null;
  const parsed = await parseFile(`page.${kind}`, got.body, { lang: 'en', title: '', classification: 'public', createdBy: u.id } as any, { sniff: true });
  const parts: ReadPart[] = parsed.chunks
    .filter((c: any) => c.searchable !== false && c.text?.trim())
    .map((c: any, i: number) => ({ part: i, label: c.label, heading: c.heading ?? null, text: String(c.text) }));
  if (!parts.length) return null;
  const k: Kept = { at: Date.now(), title: String(parsed.meta?.pageTitle || ''), parts };
  kept.set(url, k);
  if (kept.size > MAX_KEPT) kept.delete(kept.keys().next().value!);
  return k;
}

export interface QuickPage {
  url: string;
  title: string;
  /** The parts that match the question best, joined, at most `budget` characters. */
  text: string;
}

/**
 * The parts of a page that match `query`, read within `ms`. Null when the page is slow, too large, not
 * text, or refused (the same address rules as read_page: no internal hosts).
 */
export async function quickRead(u: User, url: string, query: string, opts: { signal?: AbortSignal; ms?: number; budget?: number } = {}): Promise<QuickPage | null> {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), opts.ms ?? 4000);
  const onOuter = () => ac.abort();
  opts.signal?.addEventListener('abort', onOuter, { once: true });
  try {
    const page = await Promise.race([load(u, url, ac.signal), new Promise<null>((r) => ac.signal.addEventListener('abort', () => r(null), { once: true }))]);
    if (!page) return null;
    const budget = opts.budget ?? 1600;
    const picked = pickParts(page.parts, query, budget * 1.4);
    // The opening part is often the page's menu or title block: the parts that match come first.
    const text = picked
      .map((p) => p.text.replace(/\s+/g, ' ').trim())
      .filter(Boolean)
      .join(' … ');
    return text ? { url, title: page.title, text: text.length > budget ? `${text.slice(0, budget - 1).trimEnd()}…` : text } : null;
  } catch (e) {
    if (e instanceof LinkError) return null;
    return null;
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener('abort', onOuter);
  }
}
