// Public face of the knowledge layer. The agent harness, desks and routines import only this
// file. The Library build replaces the bodies; the signatures stay as they are.
import type { User } from '../policy.ts';
import type { Passage, SearchOptions } from './types.ts';
import { search, toPassage } from './search.ts';
import { chunksOf, docTitle, MD_KINDS, resolveDoc, statusOf, userMaySee, type ChunkRow } from './store.ts';
import { addGap } from './gaps.ts';
import { plain } from './text.ts';

export interface DocInfo {
  id: string;
  title: string;
  title_ar?: string | null;
  collection: string;
  lang?: string | null;
  version?: string | null;
  validFrom?: string | null;
  validTo?: string | null;
  classification: string;
  kind: string; // md | txt | pdf | docx | csv | vtt | image | audio | video
  href: string; // #/library/doc/<id>
}

/** Hybrid search over documents the user may see and that are valid on opts.asOf (default today). */
export async function searchKnowledge(user: User, q: string, opts: SearchOptions = {}): Promise<Passage[]> {
  const r = await search(user, q, { ...opts, k: opts.k || 6 });
  return r.hits.map(toPassage);
}

/**
 * Document metadata if the user may see it. Accepts a document id, a family key such as
 * "request-site-plan" (current version, in the user's language) or a pack path.
 */
export function getDocumentFor(user: User, docId: string): DocInfo | undefined {
  const d = resolveDoc(docId, user.locale);
  if (!d || !userMaySee(user, d)) return undefined;
  return {
    id: d.id,
    title: d.title,
    title_ar: d.title_ar,
    collection: d.collection,
    lang: d.lang,
    version: d.version,
    validFrom: d.valid_from,
    validTo: d.valid_to,
    classification: d.classification,
    kind: d.kind,
    href: `#/library/doc/${d.id}`,
  };
}

/** Records a question the knowledge base could not answer (Library → Gaps). */
export function recordGap(g: { question: string; userId: string; deskId?: string | null; jobId?: string | null; note?: string }): void {
  addGap(g);
}

export interface DocSection {
  doc: DocInfo & { status: string };
  title: string; // in the document's language
  passages: { chunkId: string; label: string; heading: string | null; text: string; href: string }[];
  text: string; // the passages joined, plain text
}

/**
 * Text of a document or one section of it (e.g. "4.2", "§4.2" or "00:12:31"), if the user may see it.
 * Routines use it for letter templates; the read_source tool uses it for the agent.
 */
export function readDocument(user: User, docId: string, section?: string | null): DocSection | undefined {
  const d = resolveDoc(docId, user.locale);
  if (!d || !userMaySee(user, d)) return undefined;
  const all = chunksOf(d.id).filter((c) => c.text.trim());
  let picked: ChunkRow[] = all;
  const s = (section || '').trim().replace(/^§\s*/, '').replace(/^(section|sec\.?|البند)\s*/i, '');
  if (s) {
    picked = all.filter((c) => c.section === s || (c.section || '').startsWith(s + '.') || c.label === s || c.label === `§${s}` || (c.heading || '').toLowerCase().startsWith(s.toLowerCase()));
    if (!picked.length && /^\d{1,2}:\d{2}(:\d{2})?$/.test(s)) {
      // A transcript time: the cue group that covers it, else the last one that started before it.
      const secs = s.split(':').map(Number).reduce((a, x) => a * 60 + x, 0);
      const timed = all.filter((c) => c.t != null && c.t_end != null);
      const at = timed.find((c) => c.t! <= secs && c.t_end! >= secs) || [...timed].reverse().find((c) => c.t! <= secs);
      picked = at ? [at] : [];
    }
  }
  const text = (c: ChunkRow) => (MD_KINDS.has(d.kind) ? plain(c.text) : c.text);
  const passages = picked.map((c) => ({ chunkId: c.id, label: c.label, heading: c.heading, text: text(c), href: `#/library/doc/${d.id}?chunk=${encodeURIComponent(c.id)}` }));
  return {
    doc: { ...getDocumentFor(user, d.id)!, status: statusOf(d) },
    title: docTitle(d),
    passages,
    text: passages.map((p) => p.text).join('\n\n'),
  };
}
