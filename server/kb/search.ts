// Hybrid search: keyword (SQLite FTS5, BM25) + meaning (vector cosine), merged with Reciprocal
// Rank Fusion. Access (canSee), validity on a date, collection and desk filters are applied
// before ranking, and the word weights of the meaning score and of coverage are worked out over
// the documents the person may see. The keyword score itself is FTS5's, over the whole index.
import fs from 'node:fs';
import path from 'node:path';
import { all, run, getSetting } from '../db.ts';
import { config } from '../config.ts';
import type { User } from '../policy.ts';
import { HASH_DIM, HASH_MODEL, cosine, fromBlob, hashEmbed, loadImageModel, loadTextModel, toBlob, type EmbedderInfo, type LocalImageModel, type LocalTextModel } from './embed.ts';
import { embedTextOf } from './ingest.ts';
import { expand } from './lexicon.ts';
import { chunks, docs, docTitle, MD_KINDS, statusOf, TABLE_KINDS, userMaySee, validOn, type ChunkRow, type DocRow } from './store.ts';
import { ftsQuery, highlight, normalizeText, plain, terms, today, tokenizeWithPos, type Seg } from './text.ts';
import type { Passage, SearchOptions } from './types.ts';

const RRF_K = 60;
// Minimum cosine for a meaning-only match to count. Below this the hash embedding is noise.
const HASH_FLOOR = 0.16;
const LOCAL_FLOOR = 0.3;
// Weight of the built-in embedding's ranking in hybrid fusion (keyword ranking weighs 1).
const HASH_WEIGHT = 0.6;
// Count questions ("how many", "كم", "عدد"), matched on normalised text.
const COUNT_INTENT = /\b(how many|how much|number of|count of|total|totals|statistics|figures)\b|(?:^|[\s،؟?])(كم|عدد|اجمالي|مجموع|احصاء|احصاءات|احصائيات)(?=$|[\s،؟?])/;
const TABLE_LIFT = 1.12;
// "What does the AR Policy say about…": passages from the document the person named come first.
const NAMED_LIFT = 1.6;

// ---- embedders ---------------------------------------------------------------------------

const hashInfo: EmbedderInfo = { id: HASH_MODEL, name: 'Built-in offline embeddings', kind: 'hash', dims: HASH_DIM, status: 'ready' };
let local: LocalTextModel | null = null;
let localInfo: EmbedderInfo | null = null;
let localReady = false;
let imageModel: LocalImageModel | null = null;
let imageInfo: EmbedderInfo | null = null;

export function embedderStatus() {
  return { active: localReady && localInfo ? localInfo : hashInfo, local: localInfo, image: imageInfo, fallback: hashInfo };
}

const activeModelId = () => (localReady && localInfo ? localInfo.id : HASH_MODEL);

/** The local text model in use for meaning, or null while only the built-in embeddings are ready. */
export const localModelId = () => (localReady && localInfo && local ? localInfo.id : null);

/** Vectors from the local text model for other parts of Sullam (memory, stage 4A); null when none is ready. */
export async function embedTexts(texts: string[], as: 'query' | 'passage'): Promise<{ model: string; vecs: Float32Array[] } | null> {
  const model = localModelId();
  if (!model || !texts.length) return null;
  return { model, vecs: await local!.embed(texts, as) };
}

/** Loads optional local models (if their files exist) and indexes passages in the background. */
export async function warmUp() {
  try {
    local = await loadTextModel();
    if (local) {
      localInfo = { ...local.info, status: 'indexing' };
      await embedMissing();
      localInfo = { ...local.info, status: 'ready' };
      localReady = true;
      vecCache.clear();
      console.log(`[library] meaning search uses ${local.info.name}`);
    }
  } catch (e) {
    localInfo = localInfo ? { ...localInfo, status: 'failed', note: (e as Error).message } : null;
    console.warn('[library] local text model not used:', (e as Error).message);
  }
  try {
    imageModel = await loadImageModel();
    if (imageModel) {
      imageInfo = { ...imageModel.info, status: 'indexing' };
      await embedImagesMissing();
      imageInfo = { ...imageModel.info, status: 'ready' };
    }
  } catch (e) {
    imageModel = null;
    imageInfo = null;
    console.warn('[library] local image model not used:', (e as Error).message);
  }
}

/** Embeds passages that have no vector for the local model yet (startup and after uploads). */
export async function embedMissing() {
  if (!local) return;
  const id = local.info.id;
  const todo = all<any>(
    `SELECT c.n, c.heading, c.text, d.kind, CASE WHEN d.lang = 'ar' THEN COALESCE(d.title_ar, d.title) ELSE d.title END AS title,
            CASE WHEN d.lang = 'ar' THEN d.title ELSE d.title_ar END AS title_alt FROM kb_chunks c JOIN kb_documents d ON d.id = c.doc_id
     WHERE c.searchable = 1 AND NOT EXISTS (SELECT 1 FROM kb_vectors v WHERE v.chunk_n = c.n AND v.model = ?)`,
    id,
  );
  for (let i = 0; i < todo.length; i += 16) {
    const batch = todo.slice(i, i + 16);
    const vecs = await local.embed(
      batch.map((c) => embedTextOf(c, c.kind).slice(0, 2000)),
      'passage',
    );
    batch.forEach((c, j) => run('INSERT OR REPLACE INTO kb_vectors (chunk_n, model, vec) VALUES (?,?,?)', c.n, id, toBlob(vecs[j])));
  }
  if (todo.length) vecCache.clear();
}

async function embedImagesMissing() {
  if (!imageModel) return;
  const id = imageModel.info.id;
  const todo = all<any>(
    `SELECT c.n, d.path, d.source FROM kb_chunks c JOIN kb_documents d ON d.id = c.doc_id
     WHERE d.kind = 'image' AND NOT EXISTS (SELECT 1 FROM kb_vectors v WHERE v.chunk_n = c.n AND v.model = ?)`,
    id,
  );
  for (const c of todo) {
    const file = c.source === 'pack' ? path.join(config.packDir, 'library', c.path) : c.path;
    if (!fs.existsSync(file)) continue;
    const v = await imageModel.embedImage(file);
    run('INSERT OR REPLACE INTO kb_vectors (chunk_n, model, vec) VALUES (?,?,?)', c.n, id, toBlob(v));
  }
  if (todo.length) vecCache.clear();
}

/** Called after an upload: brings optional model vectors up to date without blocking the request. */
export function afterIngest() {
  idfCache = null;
  vecCache.clear();
  if (local) embedMissing().catch((e) => console.warn('[library] embedding failed:', e.message));
  if (imageModel) embedImagesMissing().catch((e) => console.warn('[library] image embedding failed:', e.message));
}

export function resetSearch() {
  idfCache = null;
  vecCache.clear();
}

// ---- caches ------------------------------------------------------------------------------

const vecCache = new Map<string, Map<number, Float32Array>>();
function vectors(model: string): Map<number, Float32Array> {
  let m = vecCache.get(model);
  if (!m) {
    m = new Map(all<any>('SELECT chunk_n, vec FROM kb_vectors WHERE model = ?', model).map((r) => [r.chunk_n, fromBlob(r.vec)]));
    vecCache.set(model, m);
  }
  return m;
}

// How rare each word is, for the built-in embedding and for coverage. Worked out over the documents the person
// may see only: a document they may not see must not move their numbers (whether a passage "answers", how a
// question weighs its words), or the numbers would tell which words restricted documents hold. The counts are
// kept for the whole Library and for each document, and the person's are the whole less the documents they may
// not see (usually few).
type Counts = { df: Map<string, number>; n: number };
let idfCache: (Counts & { byDoc: Map<string, Counts> }) | null = null;
function corpus() {
  if (!idfCache) {
    const all: Counts = { df: new Map(), n: 0 };
    const byDoc = new Map<string, Counts>();
    for (const c of chunks().values()) {
      if (!c.searchable) continue;
      let d = byDoc.get(c.doc_id);
      if (!d) byDoc.set(c.doc_id, (d = { df: new Map(), n: 0 }));
      all.n++;
      d.n++;
      for (const t of new Set(terms(`${c.heading || ''} ${c.text}`))) {
        all.df.set(t, (all.df.get(t) || 0) + 1);
        d.df.set(t, (d.df.get(t) || 0) + 1);
      }
    }
    idfCache = { ...all, byDoc };
  }
  return idfCache;
}
export function idf(user: User): (t: string) => number {
  const c = corpus();
  const seen: Counts[] = [];
  const hidden: Counts[] = [];
  for (const [id, counts] of c.byDoc) {
    const d = docs().get(id);
    (d && userMaySee(user, d) ? seen : hidden).push(counts);
  }
  // Add up whichever side is shorter.
  const fromSeen = seen.length < hidden.length;
  const sum = (list: Counts[], t?: string) => list.reduce((a, x) => a + (t === undefined ? x.n : x.df.get(t) || 0), 0);
  const n = fromSeen ? sum(seen) : c.n - sum(hidden);
  const memo = new Map<string, number>();
  return (t) => {
    let w = memo.get(t);
    if (w === undefined) {
      const df = fromSeen ? sum(seen, t) : (c.df.get(t) || 0) - sum(hidden, t);
      memo.set(t, (w = Math.log(1 + (n + 1) / (df + 0.5))));
    }
    return w;
  };
}

// ---- search ------------------------------------------------------------------------------

export interface Hit {
  chunk: ChunkRow;
  doc: DocRow;
  bm25?: number;
  keywordRank?: number;
  vector?: number;
  vectorRank?: number;
  related?: boolean; // keyword match came through related words, not the words typed
  table?: boolean; // lifted because the question asks for a number and this is table data
  named?: boolean; // lifted because the question names this document (its title or a short name)
  coverage?: number; // share of the query's meaning-bearing words found in the passage (IDF-weighted, 0-1)
  own?: boolean; // one of the chat's project files, kept at a lower bar (searchForThread)
  matched?: string[]; // query words found in the passage, its heading or its document title
  score: number;
  rank: number;
}

export interface SearchRun {
  hits: Hit[];
  asOf: string;
  mode: 'hybrid' | 'keyword' | 'semantic';
  model: EmbedderInfo;
  took: number;
  considered: number; // documents the person may see that matched the filters
  related: string[]; // related words the built-in search added (empty with a local model)
}

export interface SearchOpts extends SearchOptions {
  kinds?: string[]; // only these document kinds (e.g. ['image'])
  excludeKinds?: string[];
  perDoc?: number; // passages per document (default 3)
  docId?: string | null; // search inside one document
  docIds?: string[] | null; // search inside these documents only (a project's files)
}

/** Which documents a conversation searches first (its project's files). Filled in by the projects feature. */
type ThreadDocScope = (threadId: string, user: User) => string[] | null;
let threadDocScope: ThreadDocScope | null = null;
export function setThreadDocScope(fn: ThreadDocScope) {
  threadDocScope = fn;
}

/**
 * Search for a conversation: when it sits in a project, the project's files are searched first and
 * their passages lead; the rest of the library fills the remaining places, with nothing listed twice.
 */
export async function searchForThread(user: User, q: string, o: SearchOpts, threadId?: string | null): Promise<SearchRun> {
  const first = threadId && threadDocScope ? threadDocScope(threadId, user) : null;
  if (!first?.length) return search(user, q, o);
  const k = Math.max(1, Math.min(50, o.k || 8));
  const own = await search(user, q, { ...o, docIds: first });
  // The person put these files in the project, so a passage that matches the question in meaning is
  // kept even below the library-wide bar. Measured on 15 Nov: a related question in other words scores
  // 0.33 to 0.43 with the local model and 0.32 to 0.37 with the built-in one; unrelated ones at most 0.25.
  const bar = embedderStatus().active.kind === 'local' ? 0.33 : 0.3;
  const mine = own.hits.filter((h) => relevant(h) || (h.vector ?? 0) >= bar).map((h) => ({ ...h, own: true }));
  if (mine.length >= k) return { ...own, hits: mine.slice(0, k) };
  const rest = await search(user, q, o);
  const seen = new Set(mine.map((h) => h.chunk.id));
  return { ...rest, hits: [...mine, ...rest.hits.filter((h) => !seen.has(h.chunk.id))].slice(0, k), took: own.took + rest.took };
}

function deskCollections(deskId: string): string[] | null {
  const map = getSetting<Record<string, string[]>>('kb.deskCollections', {});
  return map[deskId] || null;
}

function allowedDocs(user: User, o: SearchOpts, asOf: string): Map<string, DocRow> {
  const out = new Map<string, DocRow>();
  const deskCols = o.deskId ? deskCollections(o.deskId) : null;
  for (const d of docs().values()) {
    if (!userMaySee(user, d)) continue;
    if (d.withdrawn_at) continue;
    if (!validOn(d, asOf)) continue;
    if (o.collection && d.collection.toLowerCase() !== o.collection.toLowerCase()) continue;
    if (o.deskId && !(d.desk === o.deskId || (deskCols && deskCols.includes(d.collection)))) continue;
    if (o.kinds && !o.kinds.includes(d.kind)) continue;
    if (o.excludeKinds && o.excludeKinds.includes(d.kind)) continue;
    if (o.docId && d.id !== o.docId) continue;
    if (o.docIds && !o.docIds.includes(d.id)) continue;
    out.set(d.id, d);
  }
  return out;
}

function normaliseDate(s?: string | null) {
  if (!s) return today();
  const m = String(s).match(/^\d{4}-\d{2}-\d{2}/);
  return m ? m[0] : today();
}

export async function search(user: User, q: string, o: SearchOpts = {}): Promise<SearchRun> {
  const t0 = performance.now();
  const asOf = normaliseDate(o.asOf);
  const mode = o.mode || 'hybrid';
  const k = Math.max(1, Math.min(50, o.k || 8));
  const allowed = allowedDocs(user, o, asOf);
  const cs = chunks();
  const model = embedderStatus().active;
  const empty = (): SearchRun => ({ hits: [], asOf, mode, model, took: Math.round(performance.now() - t0), considered: allowed.size, related: [] });
  if (!q.trim() || !allowed.size) return empty();

  const pool = new Map<number, Hit>();
  const take = (n: number) => {
    const c = cs.get(n);
    if (!c || !c.searchable || !allowed.has(c.doc_id)) return null;
    let h = pool.get(n);
    if (!h) pool.set(n, (h = { chunk: c, doc: allowed.get(c.doc_id)!, score: 0, rank: 0 }));
    return h;
  };

  const mid = activeModelId();
  const builtIn = mid === HASH_MODEL || !local;
  // Related words only help the built-in embeddings; a real model already knows them.
  const rel = builtIn ? expand(q) : { same: [], other: [], matched: [] };
  const used = new Set<string>();

  if (mode !== 'semantic') {
    const fts = (expr: string | null) => {
      if (!expr) return [];
      try {
        // The 400 best are counted among the passages the person may see: others take no places.
        const out: any[] = [];
        for (const r of all<any>('SELECT rowid AS n, bm25(kb_fts, 0.6, 1.8, 1.0) AS s FROM kb_fts WHERE kb_fts MATCH ? ORDER BY s', expr)) {
          const c = cs.get(r.n);
          if (!c || !c.searchable || !allowed.has(c.doc_id)) continue;
          out.push(r);
          if (out.length >= 400) break;
        }
        return out;
      } catch {
        return [];
      }
    };
    let rank = 0;
    for (const r of fts(ftsQuery(q))) {
      const h = take(r.n);
      if (!h) continue;
      h.bm25 = Math.round(-r.s * 100) / 100;
      h.keywordRank = ++rank;
    }
    // Few direct matches: try related words (both languages), ranked after the direct ones.
    const extra = [...rel.same, ...rel.other];
    if (rank < 5 && extra.length) {
      for (const r of fts(ftsQuery(extra.join(' ')))) {
        const h = take(r.n);
        if (!h || h.keywordRank) continue;
        h.bm25 = Math.round(-r.s * 50) / 100; // half weight: the person did not type these words
        h.keywordRank = ++rank;
        h.related = true;
      }
      if (rank) extra.forEach((w) => used.add(w));
    }
  }

  if (mode !== 'keyword') {
    let qv: Float32Array;
    if (builtIn) {
      const w = idf(user);
      qv = hashEmbed(q, w);
      const mix = (words: string[], weight: number) => {
        if (!words.length) return;
        const v = hashEmbed(words.join(' '), w);
        for (let i = 0; i < qv.length; i++) qv[i] += weight * v[i];
        words.forEach((x) => used.add(x));
      };
      mix(rel.same, 0.5);
      mix(rel.other, 0.45);
      let norm = 0;
      for (let i = 0; i < qv.length; i++) norm += qv[i] * qv[i];
      norm = Math.sqrt(norm) || 1;
      for (let i = 0; i < qv.length; i++) qv[i] /= norm;
    } else qv = (await local!.embed([q], 'query'))[0];
    const floor = mid === HASH_MODEL ? HASH_FLOOR : LOCAL_FLOOR;
    const vs = vectors(mid);
    const scored: { n: number; s: number }[] = [];
    for (const [n, v] of vs) {
      const c = cs.get(n);
      if (!c || !allowed.has(c.doc_id)) continue;
      const s = cosine(qv, v);
      if (s >= floor) scored.push({ n, s });
    }
    scored.sort((a, b) => b.s - a.s);
    let rank = 0;
    for (const { n, s } of scored.slice(0, 200)) {
      const h = take(n);
      if (!h) continue;
      h.vector = Math.round(s * 1000) / 1000;
      h.vectorRank = ++rank;
    }
  }

  // Weighted Reciprocal Rank Fusion, scaled so a passage first in every list scores 1. The
  // built-in embedding is weaker than BM25, so its list counts for less; a real model counts fully.
  const wk = mode === 'semantic' ? 0 : 1;
  const wv = mode === 'keyword' ? 0 : builtIn && mode === 'hybrid' ? HASH_WEIGHT : 1;
  const best = (wk + wv) / (RRF_K + 1);
  for (const h of pool.values()) {
    const s = (h.keywordRank ? wk / (RRF_K + h.keywordRank) : 0) + (h.vectorRank ? wv / (RRF_K + h.vectorRank) : 0);
    h.score = Math.round((s / best) * 1000) / 1000;
  }
  // "How many…" questions are answered by tables more often than by prose: small, visible lift.
  if (COUNT_INTENT.test(normalizeText(q))) {
    for (const h of pool.values()) {
      if (!TABLE_KINDS.has(h.doc.kind) || !h.keywordRank) continue;
      h.score = Math.min(1, Math.round(h.score * TABLE_LIFT * 1000) / 1000);
      h.table = true;
    }
  }
  const named = namedFamilies(q);
  if (named.size) {
    for (const h of pool.values()) {
      if (!named.has(h.doc.family) || !(h.keywordRank || h.vectorRank)) continue;
      h.score = Math.min(1, Math.round(h.score * NAMED_LIFT * 1000) / 1000);
      h.named = true;
    }
  }
  const perDoc = o.perDoc ?? 3;
  const counts = new Map<string, number>();
  const out: Hit[] = [];
  for (const h of [...pool.values()].sort((a, b) => b.score - a.score || Number(!!b.named) - Number(!!a.named) || (b.bm25 || 0) - (a.bm25 || 0))) {
    const c = counts.get(h.doc.id) || 0;
    if (c >= perDoc) continue;
    counts.set(h.doc.id, c + 1);
    out.push(h);
    if (out.length >= k) break;
  }
  out.forEach((h, i) => (h.rank = i + 1));
  measureCoverage(q, out, idf(user));
  return { hits: out, asOf, mode, model, took: Math.round(performance.now() - t0), considered: allowed.size, related: [...used].slice(0, 12) };
}

/** Document families the question names by full title or by a short name from the manifest. */
function namedFamilies(q: string) {
  const words = (s: string) => ` ${normalizeText(s).replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `;
  const nq = words(q);
  const aliases = getSetting<Record<string, string[]>>('kb.aliases', {}) || {};
  const out = new Set<string>();
  for (const d of docs().values()) {
    const names = [d.title, d.title_ar || '', ...(aliases[d.family] || [])].map(words).filter((w) => w.trim().length >= 4);
    if (names.some((w) => nq.includes(w))) out.add(d.family);
  }
  return out;
}

/**
 * How much of the question a passage actually covers. Ranks are relative (something always comes
 * first), so the agent uses this absolute measure to tell "found it" from "nothing relevant".
 * Related words count half.
 */
function measureCoverage(q: string, hits: Hit[], w: (t: string) => number) {
  const qTerms = [...new Set(terms(q))];
  if (!qTerms.length) return;
  const total = qTerms.reduce((a, t) => a + w(t), 0);
  const words = new Map<string, string>();
  for (const t of tokenizeWithPos(q)) if (!words.has(t.norm)) words.set(t.norm, t.raw);
  // Related words stand in for the one query word they came from, at half weight.
  const stand = new Map<string, Set<string>>();
  for (const t of qTerms) {
    const e = expand(words.get(t) || t);
    stand.set(t, new Set(terms([...e.same, ...e.other].join(' '))));
  }
  for (const h of hits) {
    const have = new Set(terms(`${h.doc.title} ${h.doc.title_ar || ''} ${h.chunk.heading || ''} ${h.chunk.text}`));
    let got = 0;
    const matched: string[] = [];
    for (const t of qTerms) {
      if (have.has(t)) {
        got += w(t);
        matched.push(words.get(t) || t);
      } else if ([...stand.get(t)!].some((x) => have.has(x))) got += 0.5 * w(t);
    }
    h.coverage = Math.round(Math.min(1, got / total) * 100) / 100;
    h.matched = matched;
  }
}

/** Below this coverage, and without a strong meaning match, a passage does not answer the question. */
export const MIN_COVERAGE = 0.5;
export function relevant(h: Hit) {
  if (h.own) return true;
  const strongMeaning = embedderStatus().active.kind === 'local' ? (h.vector ?? 0) >= 0.55 : (h.vector ?? 0) >= 0.62;
  return (h.coverage ?? 1) >= MIN_COVERAGE || strongMeaning;
}

/**
 * The passages the agent is shown, from relevant passages in their ranked order: at most `perDoc` from
 * one document while others have places to fill, then, when places are left, more from the documents that
 * have them, so a question about one long regulation gets k of its articles rather than two. The Library
 * screen keeps its own 3 per document: there a person scans a list of documents, here the model needs
 * the passages. `left` counts, per document, the relevant passages that did not get a place.
 */
export function pickPassages(hits: Hit[], k: number, perDoc = 2): { hits: Hit[]; left: Map<string, number> } {
  const chosen = new Set<Hit>();
  const count = new Map<string, number>();
  for (const h of hits) {
    if (chosen.size >= k) break;
    const c = count.get(h.doc.id) || 0;
    if (c >= perDoc) continue;
    count.set(h.doc.id, c + 1);
    chosen.add(h);
  }
  for (const h of hits) {
    if (chosen.size >= k) break;
    chosen.add(h);
  }
  const left = new Map<string, number>();
  for (const h of hits) if (!chosen.has(h)) left.set(h.doc.id, (left.get(h.doc.id) || 0) + 1);
  return { hits: hits.filter((h) => chosen.has(h)), left };
}

/** Image search: captions and tags through the same hybrid path, plus SigLIP when installed. */
export async function searchImages(user: User, q: string, o: SearchOpts = {}): Promise<SearchRun> {
  const run = await search(user, q, { ...o, kinds: ['image'], perDoc: 1, k: o.k || 12 });
  if (!imageModel || !q.trim()) return run;
  // Fuse in the image-tower ranking.
  const asOf = run.asOf;
  const allowed = allowedDocs(user, { ...o, kinds: ['image'] }, asOf);
  const qv = await imageModel.embedText(q);
  const vs = vectors(imageModel.info.id);
  const cs = chunks();
  const scored = [...vs]
    .map(([n, v]) => ({ n, s: cosine(qv, v), c: cs.get(n) }))
    .filter((x) => x.c && allowed.has(x.c.doc_id))
    .sort((a, b) => b.s - a.s);
  const byN = new Map(run.hits.map((h) => [h.chunk.n, h]));
  scored.forEach((x, i) => {
    let h = byN.get(x.n);
    if (!h) byN.set(x.n, (h = { chunk: x.c!, doc: allowed.get(x.c!.doc_id)!, score: 0, rank: 0 }));
    h.vector = Math.round(x.s * 1000) / 1000;
    h.vectorRank = i + 1;
    h.score = (h.keywordRank ? 1 / (RRF_K + h.keywordRank) : 0) + 1 / (RRF_K + i + 1);
  });
  const hits = [...byN.values()].sort((a, b) => b.score - a.score).slice(0, o.k || 12);
  hits.forEach((h, i) => (h.rank = i + 1));
  return { ...run, hits, model: imageInfo || run.model };
}

// ---- shapes ------------------------------------------------------------------------------

export function passageText(h: { chunk: ChunkRow; doc: DocRow }) {
  return MD_KINDS.has(h.doc.kind) ? plain(h.chunk.text) : h.chunk.text;
}

export function toPassage(h: Hit): Passage {
  const c = h.chunk;
  return {
    chunkId: c.id,
    docId: h.doc.id,
    title: docTitle(h.doc),
    collection: h.doc.collection,
    text: passageText(h),
    locator: { label: c.label, section: c.section ?? undefined, page: c.page ?? undefined, t: c.t ?? undefined },
    classification: h.doc.classification,
    version: h.doc.version,
    validFrom: h.doc.valid_from,
    validTo: h.doc.valid_to,
    lang: h.doc.lang,
    score: h.score,
    why: { bm25: h.bm25, vector: h.vector, rank: h.rank, keywordRank: h.keywordRank, vectorRank: h.vectorRank, related: h.related || undefined, table: h.table || undefined, coverage: h.coverage },
    heading: c.heading,
    kind: h.doc.kind,
    href: `#/library/doc/${h.doc.id}?chunk=${encodeURIComponent(c.id)}`,
  };
}

/** Result shape for the Library screen: passage, document facts and highlighted snippet. */
export function toResult(h: Hit, q: string, asOf: string) {
  const d = h.doc;
  const text = passageText(h);
  const snippet: Seg[] = highlight(text, q, 300);
  return {
    chunkId: h.chunk.id,
    docId: d.id,
    title: d.title,
    title_ar: d.title_ar,
    collection: d.collection,
    kind: d.kind,
    lang: d.lang,
    version: d.version,
    validFrom: d.valid_from,
    validTo: d.valid_to,
    status: statusOf(d, asOf),
    classification: d.classification,
    locator: { label: h.chunk.label, section: h.chunk.section, page: h.chunk.page, t: h.chunk.t },
    heading: h.chunk.heading,
    speaker: h.chunk.speaker,
    snippet,
    caption: d.caption,
    width: d.meta?.width ?? null,
    height: d.meta?.height ?? null,
    score: h.score,
    why: { bm25: h.bm25 ?? null, vector: h.vector ?? null, rank: h.rank, keywordRank: h.keywordRank ?? null, vectorRank: h.vectorRank ?? null, related: !!h.related, table: !!h.table, coverage: h.coverage ?? null, matched: h.matched ?? [] },
    href: `#/library/doc/${d.id}?chunk=${encodeURIComponent(h.chunk.id)}`,
  };
}
