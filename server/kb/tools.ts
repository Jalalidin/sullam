// Agent tools for the Library. All read-only. Every passage returned is cited (so the answer can
// say [n] and open the exact place) and raises the conversation's data class to the passage's.
import { outsideHead } from '../agent/outside.ts';
import { registerTool, type ToolContext } from '../agent/tools.ts';
import { cutText } from '../agent/text.ts';
import type { DataClass } from '../config.ts';
import { relevant, searchForThread, searchImages, passageText, type Hit } from './search.ts';
import { readDocument } from './api.ts';
import { addGap } from './gaps.ts';
import { isPersonal } from '../workspace.ts';
import { docTitle, docs, userMaySee, versionLabel } from './store.ts';

// The library tools are offered once the library holds something this person may see.
const hasDocs = (u: Parameters<typeof userMaySee>[0], kind?: string) => {
  for (const d of docs().values()) if ((!kind || d.kind === kind) && userMaySee(u, d)) return true;
  return false;
};

const clip = (s: string, n: number) => {
  const one = s.replace(/\s*\n\s*/g, ' ').trim();
  return one.length > n ? cutText(one, n - 1).trimEnd() + '…' : one;
};

const href = (docId: string, chunkId: string) => `#/library/doc/${docId}?chunk=${encodeURIComponent(chunkId)}`;

function cite(ctx: ToolContext, h: Hit) {
  ctx.touchClass(h.doc.classification as DataClass);
  return ctx.cite({
    docId: h.doc.id,
    chunkId: h.chunk.id,
    title: docTitle(h.doc),
    locator: h.chunk.label,
    snippet: clip(passageText(h), 240),
    version: h.doc.version ?? undefined,
    classification: h.doc.classification,
    url: href(h.doc.id, h.chunk.id),
  });
}

const docCount = (hits: Hit[]) => new Set(hits.map((h) => h.doc.id)).size;
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function registerKnowledgeTools() {
  registerTool({
    name: 'search_knowledge',
    title: { en: 'Search the library', ar: 'البحث في المكتبة' },
    description:
      'Search the organisation library (policies, circulars, templates, guides, meeting transcripts, datasets) in English or Arabic. ' +
      'Returns numbered passages; cite them in your answer as [n]. Only documents valid today are searched unless as_of (YYYY-MM-DD) is given. ' +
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
    source: 'knowledge',
    preview: (a) => `Search the library for "${a?.query ?? ''}"`,
    handler: async (args, ctx) => {
      const query = String(args?.query || '').trim();
      if (!query) return { content: 'Give a query to search for.', summary: 'No query given', isError: true };
      // A chat in a project searches the project's files first, then the rest of the library.
      const r = await searchForThread(ctx.user, query, { k: Math.min(12, Number(args?.k) || 6), collection: args?.collection || null, asOf: args?.as_of || null, perDoc: 2, deskId: null }, ctx.threadId);
      // Only passages that actually cover the question; a ranked list always has a "best" item.
      r.hits = r.hits.filter(relevant);
      if (!r.hits.length) {
        addGap({ question: query, userId: ctx.user.id, deskId: ctx.deskId, jobId: ctx.jobId, note: 'The agent found no source that answers this.' });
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
      for (const h of r.hits) {
        const n = cite(ctx, h);
        const head = h.chunk.heading && h.chunk.label.startsWith('§') ? ` ${h.chunk.heading.replace(/^\d+(\.\d+)*\.?\s*/, '')}` : '';
        const ver = h.doc.version ? ` (${versionLabel(h.doc.version)})` : '';
        lines.push(`[${n}] ${docTitle(h.doc)}${ver} · ${h.chunk.label}${head} — ${clip(passageText(h), 700)}`);
        passages.push({ n, docId: h.doc.id, chunkId: h.chunk.id, label: h.chunk.label, score: h.score });
      }
      const nd = docCount(r.hits);
      const summary = `Found ${plural(r.hits.length, 'passage', 'passages')} in ${plural(nd, 'document', 'documents')}`;
      return {
        content: `${outsideHead('the document library')}\n${lines.join('\n')}`,
        summary,
        data: { summary: { en: summary, ar: `وُجد ${r.hits.length} مقطعًا في ${nd} مستندًا` }, asOf: r.asOf, model: r.model.name, passages },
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
        const text = clip(p.text, 1800);
        used += text.length;
        lines.push(`[${n}] ${p.label}${p.heading && !p.label.includes(p.heading) ? ` ${p.heading.replace(/^\d+(\.\d+)*\.?\s*/, '')}` : ''} — ${text}`);
      }
      const more = doc.passages.length - lines.length;
      const statusNote = doc.doc.status !== 'current' ? ` Note: this version is ${doc.doc.status} (valid ${doc.doc.validFrom || '…'} to ${doc.doc.validTo || '…'}).` : '';
      const head = `${doc.title}${doc.doc.version ? ` (${versionLabel(doc.doc.version)})` : ''}${statusNote}`;
      const where = args?.section ? `§${String(args.section).replace(/^§/, '')}` : 'whole document';
      const summary = `Read ${doc.doc.title}${args?.section ? ` ${where}` : ''}`;
      return {
        content: `${outsideHead('the document library')}\n${head}\n${lines.join('\n')}${more > 0 ? `\n(${more} more passages not shown; ask for a section.)` : ''}`,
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

