// Knowledge feature (Library): tables, pack seeding, REST under /api/library, agent tools and the
// ⌘K "documents" provider.
import path from 'node:path';
import fs from 'node:fs';
import type { Feature } from '../feature.ts';
import { config } from '../config.ts';
import { run, setSetting } from '../db.ts';
import { record } from '../ledger.ts';
import { registerSearchProvider, type SearchHit } from '../search.ts';
import type { User } from '../policy.ts';
import { canManageGaps, openGapCount, seedGaps } from './gaps.ts';
import { docIdFor, familyOf, ingest, mediaOffReason } from './ingest.ts';
import { SpeechError } from './transcribe.ts';
import { router } from './routes.ts';
import { relevant, resetSearch, search, warmUp } from './search.ts';
import { collectionAr, docs, ensureCollection, invalidate, statusOf, userMaySee, versionLabel, type DocRow } from './store.ts';
import { today } from './text.ts';
import { registerKnowledgeTools } from './tools.ts';

const KIND_ICON: Record<string, string> = {
  md: 'file-text',
  txt: 'file-text',
  docx: 'file-text',
  pdf: 'file-text',
  odt: 'file-text',
  rtf: 'file-text',
  html: 'globe',
  eml: 'mail',
  json: 'file-json',
  pptx: 'presentation',
  csv: 'file-spreadsheet',
  xlsx: 'file-spreadsheet',
  vtt: 'captions',
  image: 'image',
  audio: 'mic',
  video: 'mic',
};

/** YAML may give dates as Date objects or strings; the library stores YYYY-MM-DD. */
const isoDate = (v: any): string | null => {
  if (!v) return null;
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  const m = String(v).match(/^\d{4}-\d{2}-\d{2}/);
  return m ? m[0] : null;
};

const titleFor = (u: User, d: DocRow) => (u.locale === 'ar' ? d.title_ar || d.title : d.title);
const collectionFor = (u: User, d: DocRow) => (u.locale === 'ar' ? collectionAr(d.collection) : d.collection);
const langFor = (u: User, d: DocRow) => (!d.lang ? null : u.locale === 'ar' ? (d.lang === 'ar' ? 'العربية' : 'الإنجليزية') : d.lang === 'ar' ? 'Arabic' : 'English');

function docHit(user: User, d: DocRow): SearchHit {
  return {
    kind: 'document',
    id: d.id,
    title: titleFor(user, d),
    subtitle: [collectionFor(user, d), versionLabel(d.version), langFor(user, d)].filter(Boolean).join(' · '),
    href: `#/library/doc/${d.id}`,
    icon: KIND_ICON[d.kind] || 'file-text',
    badge: d.classification === 'confidential' || d.classification === 'secret' ? d.classification : undefined,
  };
}

function documentsProvider(user: User, q: string, limit: number): Promise<SearchHit[]> | SearchHit[] {
  if (!q.trim()) {
    const hits: SearchHit[] = [];
    if (canManageGaps(user)) {
      const n = openGapCount(user);
      if (n)
        hits.push({
          kind: 'action',
          id: 'library-gaps',
          title: user.locale === 'ar' ? `أسئلة بلا مصدر في المكتبة: ${n}` : `${n} unanswered ${n === 1 ? 'question' : 'questions'} in the library`,
          subtitle: user.locale === 'ar' ? 'أضف مستندًا أو أغلق الفجوة' : 'Add a source or close the gap',
          href: '#/library?tab=gaps',
          icon: 'message-circle-question',
          attention: true,
        });
    }
    const day = today();
    // One language per pair: the person's own language when both exist.
    const recent = [...docs().values()]
      .filter((d) => userMaySee(user, d) && statusOf(d, day) === 'current' && (!d.pair_id || !d.lang || d.lang === (user.locale || 'en')))
      .sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)) || String(b.valid_from || '').localeCompare(String(a.valid_from || '')))
      .slice(0, Math.max(0, Math.min(4, limit - hits.length)));
    for (const d of recent) hits.push(docHit(user, d));
    return hits;
  }
  // Only passages that answer the words, by the Library's own test (issue 727): a made-up word finds the nearest
  // passages, and listing them as matches hid that nothing matched.
  return search(user, q, { k: limit * 2, perDoc: 1, mode: 'hybrid' }).then((r) =>
    r.hits.filter(relevant).slice(0, limit).map((h) => ({
      ...docHit(user, h.doc),
      id: h.chunk.id,
      subtitle: [collectionFor(user, h.doc), versionLabel(h.doc.version), h.chunk.label].filter(Boolean).join(' · '),
      href: `#/library/doc/${h.doc.id}?chunk=${encodeURIComponent(h.chunk.id)}`,
      score: h.score,
    })),
  );
}

export const feature: Feature = {
  id: 'kb',

  register(api) {
    api.route('/library', router);
    registerKnowledgeTools();
    registerSearchProvider('documents', documentsProvider, ['document', 'action']);
  },

  async seed(pack) {
    const desks = (pack.desks || []).filter((d: any) => d?.id);
    setSetting('kb.groupLabels', Object.fromEntries(desks.map((d: any) => [d.id, { en: `${d.name?.en || d.id} team`, ar: `فريق ${d.name?.ar || d.name?.en || d.id}` }])));
    setSetting('kb.deskCollections', Object.fromEntries(desks.map((d: any) => [d.id, d.collections || []])));
    setSetting('kb.deskNames', Object.fromEntries(desks.map((d: any) => [d.id, { en: d.name?.en || d.id, ar: d.name?.ar || d.name?.en || d.id }])));

    const lib: any = pack.library || { files: [] };
    // Related words, and the short names people use for a document ("the AR Policy").
    setSetting('kb.synonyms', Array.isArray(lib.synonyms) ? lib.synonyms.filter(Array.isArray).map((g: any[]) => g.map(String)) : []);
    const aliases: Record<string, string[]> = {};
    for (const f of lib.files || []) if (f?.path && Array.isArray(f.aliases)) aliases[familyOf(f.path)] = [...new Set([...(aliases[familyOf(f.path)] || []), ...f.aliases.map(String)])];
    setSetting('kb.aliases', aliases);
    for (const c of lib.collections || []) if (c?.id) ensureCollection(c.id, { ar: c.name_ar ?? c.ar, icon: c.icon, sort: c.sort });
    for (const d of desks) for (const c of d.collections || []) ensureCollection(c);

    const base = path.join(pack.dir || config.packDir, 'library');
    const byPath = new Map<string, string>();
    let passages = 0;
    const failed: string[] = [];
    const skipped: string[] = [];
    for (const f of lib.files || []) {
      if (!f?.path) continue;
      const file = path.join(base, f.path);
      if (!fs.existsSync(file)) {
        failed.push(`${f.path} (missing)`);
        continue;
      }
      try {
        const d = await ingest({
          id: docIdFor(f.path),
          family: familyOf(f.path),
          title: String(f.title || path.basename(f.path)),
          title_ar: f.title_ar ?? null,
          collection: f.collection || 'Guides',
          lang: f.lang ?? null,
          version: f.version != null ? String(f.version) : null,
          validFrom: isoDate(f.valid_from),
          validTo: isoDate(f.valid_to),
          classification: f.classification || 'internal',
          acl: Array.isArray(f.acl) && f.acl.length ? f.acl.map(String) : ['all'],
          owner: f.owner ?? null,
          desk: f.desk ?? null,
          source: 'pack',
          file,
          relPath: f.path,
          fileName: path.basename(f.path),
          caption: f.caption ?? f.alt ?? null,
          tags: Array.isArray(f.tags) ? f.tags.map(String) : [],
          createdBy: f.owner ?? null,
        });
        byPath.set(f.path, d.id);
        passages += d.meta?.passages || 0;
      } catch (e) {
        // A recording on a server without speech to text is left out, not reported as broken.
        if (e instanceof SpeechError || (e as Error).message === mediaOffReason()) skipped.push(f.path);
        else failed.push(`${f.path} (${(e as Error).message})`);
      }
    }
    // Explicit language pairs from the manifest win over the version-based guess.
    for (const f of lib.files || []) {
      const a = byPath.get(f?.path);
      const b = f?.pair ? byPath.get(f.pair) : undefined;
      if (a && b) run('UPDATE kb_documents SET pair_id = ? WHERE id = ?', b, a);
    }
    invalidate();
    seedGaps(lib.gaps || []);
    if (failed.length) console.warn('[library] not indexed:', failed.join('; '));
    if (skipped.length) console.warn('[library] recordings left out (speech to text is not set up on this server):', skipped.join(', '));
    record({
      actor: 'system',
      actorType: 'system',
      action: 'library.indexed',
      subject: 'library',
      summary: `Indexed ${byPath.size} library documents (${passages} passages) for keyword and meaning search${failed.length ? `; ${failed.length} could not be read` : ''}${skipped.length ? `; ${skipped.length} recording${skipped.length === 1 ? '' : 's'} left out until speech to text is set up` : ''}.`,
      data: { documents: byPath.size, passages, failed, skipped },
    });
  },

  start() {
    // Optional local models load in the background; the built-in embeddings work immediately.
    warmUp().catch((e) => console.warn('[library] warm-up failed:', e.message));
  },

  reset() {
    invalidate();
    resetSearch();
  },
};
