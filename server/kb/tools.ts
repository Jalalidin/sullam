// Agent tools for the Library. All read-only. Every passage returned is cited (so the answer can
// say [n] and open the exact place) and raises the conversation's data class to the passage's.
import { outsideHead } from '../agent/outside.ts';
import { hasUnsure, UNSURE_NOTE } from './figures.ts';
import { registerTool, type ToolContext } from '../agent/tools.ts';
import { cutText } from '../agent/text.ts';
import type { DataClass } from '../config.ts';
import { pickPassages, relevant, searchForThread, searchImages, passageText, type Hit } from './search.ts';
import { matchWindow } from './text.ts';
import { readDocument } from './api.ts';
import { addGap } from './gaps.ts';
import { getJob, threadClass } from '../agent/store.ts';
import { highestClass } from '../agent/clearance.ts';
import { isPersonal } from '../workspace.ts';
import { TWIN_AR, TWIN_EN } from './retire.ts';
import { definitionsFor } from './clauses.ts';
import { chunksOf, docById, docTitle, docs, userMaySee, versionLabel } from './store.ts';

// The library tools are offered once the library holds something this person may see.
const hasDocs = (u: Parameters<typeof userMaySee>[0], kind?: string) => {
  for (const d of docs().values()) if ((!kind || d.kind === kind) && userMaySee(u, d)) return true;
  return false;
};

const clip = (s: string, n: number) => {
  const one = s.replace(/\s*\n\s*/g, ' ').trim();
  return one.length > n ? cutText(one, n - 1).trimEnd() + '…' : one;
};

const oneLine = (s: string) => s.replace(/\s*\n\s*/g, ' ').trim();

/** The part of a passage the question matched (the whole passage when it fits), on one line, with … where text was left out. */
function shownText(h: Hit, q: string, n: number) {
  const text = passageText(h);
  const w = matchWindow(text, q, n);
  return { text: `${w.start > 0 ? '… ' : ''}${oneLine(w.text)}${w.end < text.length ? ' …' : ''}`, cut: w.cut };
}

// What search_knowledge sends the model: whole passages up to this many characters each, within this many
// in all (a passage is about 1,100; six whole ones are about 6,600, under read_source's 9,000), and the
// place matched in a longer one. Measured on 13 Dec: with the first 700 characters only, the fee asked for
// reached the model for 8 of 14 articles of a regulation; the rest sat later in the right passage.
const PASSAGE_MAX = 1600;
const PASSAGES_MAX = 12000;
// Relevant passages looked at before places are given out, so the result can say how many were left out.
const POOL = 40;

const href = (docId: string, chunkId: string) => `#/library/doc/${docId}?chunk=${encodeURIComponent(chunkId)}`;

/** Cites a passage; the snippet under the answer is the part the question matched, not the passage's opening. */
function cite(ctx: ToolContext, h: Hit, q = '') {
  ctx.touchClass(h.doc.classification as DataClass);
  return ctx.cite({
    docId: h.doc.id,
    chunkId: h.chunk.id,
    title: docTitle(h.doc),
    locator: h.chunk.label,
    snippet: shownText(h, q, 240).text,
    version: h.doc.version ?? undefined,
    classification: h.doc.classification,
    url: href(h.doc.id, h.chunk.id),
  });
}

const docCount = (hits: Hit[]) => new Set(hits.map((h) => h.doc.id)).size;
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;


/**
 * A Library document filed from a web link or kept from a chat attachment was written by someone else, so
 * reading it is outside text (server/agent/outside.ts). Documents from the pack or added in the Library are
 * the organisation's own.
 */
function filedFromOutside(ids: unknown[]): string | null {
  for (const id of new Set(ids)) {
    const d = typeof id === 'string' ? docById(id) : undefined;
    const src = d?.meta?.source;
    if (!d || !src) continue;
    let from = 'kept from a chat attachment';
    try {
      if (src.finalUrl || src.url) from = `from ${new URL(src.finalUrl || src.url).hostname.replace(/^www\./, '')}`;
    } catch {
      from = 'from a web link';
    }
    return `the Library document “${d.title.slice(0, 60)}” (${from})`;
  }
  return null;
}

export function registerKnowledgeTools() {
  registerTool({
    name: 'search_knowledge',
    title: { en: 'Search the library', ar: 'البحث في المكتبة' },
    description:
      'Search the organisation library (policies, circulars, templates, guides, meeting transcripts, datasets) in English or Arabic. ' +
      'Returns numbered passages; cite them in your answer as [n]. Only documents valid today are searched unless as_of (YYYY-MM-DD) is given. ' +
      'The result says when a passage was cut or matching passages were left out; read those with read_source or ask again with a larger k. ' +
      'If nothing relevant comes back, say you cannot answer from the sources available.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'What to look for, in plain words (English or Arabic).' },
        k: { type: 'integer', minimum: 1, maximum: 12, description: 'How many passages to return (default 6).' },
        collection: { type: 'string', description: 'Optional collection, e.g. Policies, Circulars, Templates, Meetings.' },
        as_of: { type: 'string', description: 'Optional date YYYY-MM-DD: search the versions that were valid on that day.' },
      },
      required: ['query'],
    },
    usable: (u) => hasDocs(u),
    risk: 'read',
    outside: (_args, res) => filedFromOutside(((res.data?.passages || []) as any[]).map((p) => p.docId)),
    source: 'knowledge',
    preview: (a) => `Search the library for "${a?.query ?? ''}"`,
    handler: async (args, ctx) => {
      const query = String(args?.query || '').trim();
      if (!query) return { content: 'Give a query to search for.', summary: 'No query given', isError: true };
      // A chat in a project searches the project's files first, then the rest of the library.
      const k = Math.max(1, Math.min(12, Number(args?.k) || 6));
      const r = await searchForThread(ctx.user, query, { k: POOL, collection: args?.collection || null, asOf: args?.as_of || null, perDoc: POOL, deskId: null }, ctx.threadId);
      // Only passages that actually cover the question; a ranked list always has a "best" item.
      const pool = r.hits;
      const matching = pool.filter(relevant);
      // Two places per document while other documents match, then more from one that has them.
      const picked = pickPassages(matching, k);
      r.hits = picked.hits;
      if (!r.hits.length) {
        // The search words can quote what the work has read: the gap keeps that work's class (gaps.ts).
        const dataClass = highestClass([ctx.jobId ? getJob(ctx.jobId)?.data_class : null, ctx.threadId ? threadClass(ctx.threadId) : null]);
        addGap({ question: query, userId: ctx.user.id, deskId: ctx.deskId, jobId: ctx.jobId, dataClass, note: 'The agent found no source that answers this.' });
        // One person on their own has no library owner to tell: the question is kept on the Library's
        // list all the same, and the answer just says nothing was found.
        if (isPersonal())
          return {
            content: `No passages found for "${query}" in your documents (valid on ${r.asOf}). Say you cannot answer this from the documents; do not guess.`,
            summary: 'Found nothing in your documents',
            data: { summary: { en: 'Found nothing in your documents', ar: 'لم يُعثر على شيء في مستنداتك' }, asOf: r.asOf, passages: [] },
          };
        return {
          content: `No passages found for "${query}" in the documents you can see (valid on ${r.asOf}). Say you cannot answer this from the available sources; it has been logged as a library gap.`,
          summary: 'Found nothing; logged as a library gap',
          data: { summary: { en: 'Found nothing; logged as a library gap', ar: 'لم يُعثر على شيء؛ سُجّلت فجوة في المكتبة' }, asOf: r.asOf, passages: [] },
        };
      }
      const lines: string[] = [];
      const passages: any[] = [];
      const each = Math.max(600, Math.min(PASSAGE_MAX, Math.floor(PASSAGES_MAX / r.hits.length)));
      for (const h of r.hits) {
        const n = cite(ctx, h, query);
        const head = h.chunk.heading && h.chunk.label.startsWith('§') ? ` ${h.chunk.heading.replace(/^\d+(\.\d+)*\.?\s*/, '')}` : '';
        const ver = h.doc.version ? ` (${versionLabel(h.doc.version)})` : '';
        const s = shownText(h, query, each);
        const more = s.cut ? ` (passage continues; read all of it with read_source, doc_id "${h.doc.id}", section "${h.chunk.label}")` : '';
        lines.push(`[${n}] ${docTitle(h.doc)}${ver} · ${h.chunk.label}${head} — ${s.text}${more}`);
        passages.push({ n, docId: h.doc.id, chunkId: h.chunk.id, label: h.chunk.label, score: h.score, ...(s.cut ? { cut: true } : {}) });
      }
      // Say what matched and was not shown, so a list built from these passages is not taken as complete.
      // A full pool is often only weak matches at its end; a count is a lower bound only when the last one counted.
      const last = pool.length >= POOL ? pool[pool.length - 1] : null;
      const atLeast = last && relevant(last) ? 'at least ' : '';
      const titleOf = (id: string) => docTitle(pool.find((h) => h.doc.id === id)!.doc);
      const leftOut = [...picked.left].reduce((a, [, c]) => a + c, 0);
      if (leftOut) {
        const byDoc = [...picked.left].map(([id, c]) => `${atLeast}${plural(c, 'more matching passage', 'more matching passages')} in ${titleOf(id)} (doc_id "${id}")`);
        lines.push(`(Not shown: ${byDoc.join('; ')}. ${k < 12 ? 'Ask again with a larger k (up to 12), or read' : 'Read'} a document with read_source.)`);
      }
      // Passages of a document already shown that hold fewer of the question's words: a question that needs
      // several articles ("which categories pay more than AED 2,500?") often names words only one of them has.
      const shownDocs = new Set(r.hits.map((h) => h.doc.id));
      const weaker = new Map<string, number>();
      for (const h of pool) if (shownDocs.has(h.doc.id) && h.keywordRank && !relevant(h)) weaker.set(h.doc.id, (weaker.get(h.doc.id) || 0) + 1);
      for (const [id, c] of weaker)
        lines.push(`(Also in ${titleOf(id)}: ${last && shownDocs.has(last.doc.id) ? 'at least ' : ''}${plural(c, 'passage that matches', 'passages that match')} fewer of the question's words, not shown. Read it with read_source, doc_id "${id}", if the answer may be among them.)`);
      // A twin left behind when the other language moved on (issue 483). The answer the model writes can say so.
      if (r.hits.some((h) => h.doc.needs_match)) lines.push(`Note: ${TWIN_EN} ${TWIN_AR}`);
      const nd = docCount(r.hits);
      const summary = `Found ${plural(r.hits.length, 'passage', 'passages')} in ${plural(nd, 'document', 'documents')}${leftOut ? `; ${atLeast}${leftOut} more matched` : ''}`;
      return {
        content: `${outsideHead('the document library')}\n${lines.join('\n')}${lines.some(hasUnsure) ? `\n(${UNSURE_NOTE})` : ''}`,
        summary,
        data: {
          summary: { en: summary, ar: `وُجد ${r.hits.length} مقطعًا في ${nd} مستندًا${leftOut ? `، ولم يُعرض غيرها مما يطابق: ${atLeast ? 'على الأقل ' : ''}${leftOut}` : ''}` },
          asOf: r.asOf,
          model: r.model.name,
          passages,
          ...(leftOut ? { leftOut } : {}),
        },
      };
    },
  });

  registerTool({
    name: 'read_source',
    title: { en: 'Read a source', ar: 'قراءة مصدر' },
    description:
      'Read a library document, or one section of it, after search_knowledge found it. doc_id is the id from a citation link (#/library/doc/<id>). ' +
      'section is optional: a section number such as "4.2", or a time such as "00:12:31" for meeting transcripts.',
    parameters: {
      type: 'object',
      properties: {
        doc_id: { type: 'string', description: 'Document id from a search result.' },
        section: { type: 'string', description: 'Optional section number (e.g. 4.2) or transcript time (e.g. 00:12:31).' },
      },
      required: ['doc_id'],
    },
    usable: (u) => hasDocs(u),
    risk: 'read',
    outside: (_args, res) => filedFromOutside([res.data?.docId]),
    source: 'knowledge',
    preview: (a) => `Read ${a?.doc_id ?? 'a document'}${a?.section ? ` §${a.section}` : ''}`,
    handler: async (args, ctx) => {
      let key = String(args?.doc_id || '').trim();
      // Accept a title when the model passes one instead of an id.
      if (key && !readDocument(ctx.user, key)) {
        const low = key.toLowerCase();
        const byTitle = [...docs().values()].find((d) => userMaySee(ctx.user, d) && (d.title.toLowerCase() === low || (d.title_ar || '') === key));
        if (byTitle) key = byTitle.id;
      }
      const doc = readDocument(ctx.user, key, args?.section);
      if (!doc) return { content: `No document "${args?.doc_id}" is available to you. Use search_knowledge to find one.`, summary: 'Document not available', isError: true };
      ctx.touchClass(doc.doc.classification as DataClass);
      if (!doc.passages.length) return { content: `${doc.title} has no section "${args?.section}". Read it without a section to see its outline.`, summary: 'Section not found', isError: true };
      const shown = doc.passages.slice(0, 14);
      const lines: string[] = [];
      let used = 0;
      for (const p of shown) {
        if (used > 9000) break;
        const n = ctx.cite({ docId: doc.doc.id, chunkId: p.chunkId, title: doc.title, locator: p.label, snippet: clip(p.text, 240), version: doc.doc.version ?? undefined, classification: doc.doc.classification, url: p.href });
        // One passage asked for by name is given whole (search_knowledge points here for the rest of a cut one).
        const text = clip(p.text, shown.length === 1 ? 9000 : 1800);
        used += text.length;
        lines.push(`[${n}] ${p.label}${p.heading && !p.label.includes(p.heading) ? ` ${p.heading.replace(/^\d+(\.\d+)*\.?\s*/, '')}` : ''} — ${text}`);
      }
      const more = doc.passages.length - lines.length;
      // A clause that uses a defined term also gives the model the definition (issue 452).
      if (args?.section) {
        const defs = definitionsFor(
          chunksOf(doc.doc.id).map((c) => ({ label: c.label, heading: c.heading, text: c.text })),
          shown.map((p) => p.text).join('\n'),
        );
        for (const line of defs) lines.push(line);
      }
      const statusNote = doc.doc.status !== 'current' ? ` Note: this version is ${doc.doc.status} (valid ${doc.doc.validFrom || '…'} to ${doc.doc.validTo || '…'}).` : '';
      const head = `${doc.title}${doc.doc.version ? ` (${versionLabel(doc.doc.version)})` : ''}${statusNote}`;
      const where = args?.section ? `§${String(args.section).replace(/^§/, '')}` : 'whole document';
      const summary = `Read ${doc.doc.title}${args?.section ? ` ${where}` : ''}`;
      return {
        content: `${outsideHead('the document library')}\n${head}\n${lines.join('\n')}${more > 0 ? `\n(${more} more passages not shown; ask for a section.)` : ''}${lines.some(hasUnsure) ? `\n(${UNSURE_NOTE})` : ''}`,
        summary,
        data: { summary: { en: summary, ar: `قراءة ${doc.doc.title_ar || doc.doc.title}${args?.section ? ` ${where}` : ''}` }, docId: doc.doc.id },
      };
    },
  });

  registerTool({
    name: 'search_images',
    title: { en: 'Search images', ar: 'البحث في الصور' },
    description: 'Find images in the library (site photos, plans, signage) by describing them in English or Arabic. Returns numbered results with captions.',
    parameters: {
      type: 'object',
      properties: { query: { type: 'string', description: 'What the image shows.' }, k: { type: 'integer', minimum: 1, maximum: 12 } },
      required: ['query'],
    },
    usable: (u) => hasDocs(u, 'image'),
    risk: 'read',
    outside: (_args, res) => filedFromOutside(((res.data?.images || []) as any[]).map((h) => h.docId)),
    source: 'knowledge',
    preview: (a) => `Search images for "${a?.query ?? ''}"`,
    handler: async (args, ctx) => {
      const query = String(args?.query || '').trim();
      const r = await searchImages(ctx.user, query, { k: Math.min(12, Number(args?.k) || 6) });
      if (!r.hits.length) return { content: `No images match "${query}" in the library you can see.`, summary: 'No matching images', data: { summary: { en: 'No matching images', ar: 'لا توجد صور مطابقة' } } };
      const lines = r.hits.map((h) => {
        const n = cite(ctx, h);
        return `[${n}] ${docTitle(h.doc)} — ${clip(h.doc.caption || passageText(h), 200)} (${h.doc.collection})`;
      });
      const summary = `Found ${plural(r.hits.length, 'image', 'images')}`;
      return { content: lines.join('\n'), summary, data: { summary: { en: summary, ar: `وُجدت ${r.hits.length} صورة` }, images: r.hits.map((h) => ({ docId: h.doc.id, url: `/api/library/file/${h.doc.id}` })) } };
    },
  });
}

