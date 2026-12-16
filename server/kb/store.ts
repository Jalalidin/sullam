// Library tables and document access. Documents keep every version (a family groups versions of
// one document); passages (chunks) carry locators so citations open the exact place.
import { registerMigration, all, get, run, getSetting, P } from '../db.ts';
import { canSee, ROLE_INFO, type User } from '../policy.ts';
import { listPeople, toUser } from '../auth.ts';
import type { DataClass } from '../config.ts';
import { today } from './text.ts';

registerMigration(
  '030_kb',
  `
CREATE TABLE kb_collections (id TEXT PRIMARY KEY, name_ar TEXT, icon TEXT, sort INTEGER NOT NULL DEFAULT 100);
CREATE TABLE kb_documents (
  id TEXT PRIMARY KEY, family TEXT NOT NULL, title TEXT NOT NULL, title_ar TEXT, collection TEXT NOT NULL,
  kind TEXT NOT NULL, lang TEXT, version TEXT, valid_from TEXT, valid_to TEXT,
  classification TEXT NOT NULL DEFAULT 'internal', acl_json TEXT, owner TEXT, desk TEXT,
  pair_id TEXT, superseded_by TEXT, source TEXT NOT NULL DEFAULT 'pack', path TEXT, file_name TEXT,
  mime TEXT, size INTEGER, sha256 TEXT, caption TEXT, tags_json TEXT, meta_json TEXT,
  created_by TEXT, created_at TEXT, updated_at TEXT
);
CREATE INDEX kb_documents_family ON kb_documents(family);
CREATE INDEX kb_documents_collection ON kb_documents(collection);
CREATE TABLE kb_chunks (
  n INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, doc_id TEXT NOT NULL, ord INTEGER NOT NULL,
  section TEXT, heading TEXT, level INTEGER, head INTEGER NOT NULL DEFAULT 0, label TEXT NOT NULL,
  page INTEGER, t REAL, t_end REAL, speaker TEXT, text TEXT NOT NULL, searchable INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX kb_chunks_doc ON kb_chunks(doc_id, ord);
CREATE VIRTUAL TABLE kb_fts USING fts5(title, heading, body, tokenize = "unicode61 remove_diacritics 2 tokenchars '.'");
CREATE TABLE kb_vectors (chunk_n INTEGER NOT NULL, model TEXT NOT NULL, vec BLOB NOT NULL, PRIMARY KEY (chunk_n, model));
CREATE TABLE kb_gaps (
  id TEXT PRIMARY KEY, question TEXT NOT NULL, norm TEXT NOT NULL, user_id TEXT, desk_id TEXT, job_id TEXT, note TEXT,
  count INTEGER NOT NULL DEFAULT 1, askers_json TEXT, status TEXT NOT NULL DEFAULT 'open',
  created_at TEXT NOT NULL, last_at TEXT NOT NULL, resolved_at TEXT, resolved_by TEXT, resolution TEXT, doc_id TEXT
);
CREATE INDEX kb_gaps_status ON kb_gaps(status, last_at);
`,
);

export type Kind = 'md' | 'txt' | 'pdf' | 'docx' | 'odt' | 'rtf' | 'html' | 'eml' | 'json' | 'pptx' | 'csv' | 'xlsx' | 'vtt' | 'image' | 'audio' | 'video';
/** Kinds whose passages are Markdown (shown formatted, indexed without the markup). */
export const MD_KINDS: ReadonlySet<string> = new Set(['md', 'docx', 'odt', 'html', 'eml']);
/** Kinds whose passages are table rows. */
export const TABLE_KINDS: ReadonlySet<string> = new Set(['csv', 'xlsx']);
export type DocStatus = 'current' | 'superseded' | 'expired' | 'upcoming';

registerMigration(
  '335_library_retire',
  `ALTER TABLE kb_documents ADD COLUMN withdrawn_at TEXT;
   ALTER TABLE kb_documents ADD COLUMN withdrawn_by TEXT;
   ALTER TABLE kb_documents ADD COLUMN needs_match INTEGER NOT NULL DEFAULT 0;`,
);

export interface DocRow {
  id: string;
  family: string;
  title: string;
  title_ar: string | null;
  collection: string;
  kind: Kind;
  lang: string | null;
  version: string | null;
  valid_from: string | null;
  valid_to: string | null;
  classification: DataClass;
  acl: string[];
  owner: string | null;
  desk: string | null;
  pair_id: string | null;
  superseded_by: string | null;
  /** Set when the file, passages and search rows were removed (issue 488). The row stays for citations. */
  withdrawn_at: string | null;
  withdrawn_by: string | null;
  /** A later version exists in the other language and this one was left as it is (issue 483). */
  needs_match: number;
  source: 'pack' | 'upload';
  path: string | null;
  file_name: string | null;
  mime: string | null;
  size: number | null;
  sha256: string | null;
  caption: string | null;
  tags: string[];
  meta: any;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface ChunkRow {
  n: number;
  id: string;
  doc_id: string;
  ord: number;
  section: string | null;
  heading: string | null;
  level: number | null;
  head: number;
  label: string;
  page: number | null;
  t: number | null;
  t_end: number | null;
  speaker: string | null;
  text: string;
  searchable: number;
}

export function toDoc(r: any): DocRow {
  return {
    ...r,
    acl: P(r.acl_json, []) || [],
    tags: P(r.tags_json, []) || [],
    meta: P(r.meta_json, {}) || {},
  };
}

// Small in-memory caches; the library is read far more often than it changes.
let docCache: Map<string, DocRow> | null = null;
let chunkCache: Map<number, ChunkRow> | null = null;

export function invalidate() {
  docCache = null;
  chunkCache = null;
}

export function docs(): Map<string, DocRow> {
  if (!docCache) docCache = new Map(all('SELECT * FROM kb_documents').map((r) => [r.id, toDoc(r)]));
  return docCache;
}

export function chunks(): Map<number, ChunkRow> {
  if (!chunkCache) chunkCache = new Map(all<ChunkRow>('SELECT * FROM kb_chunks ORDER BY doc_id, ord').map((r) => [r.n, r]));
  return chunkCache;
}

export const docById = (id: string) => docs().get(id);
export const chunksOf = (docId: string) => all<ChunkRow>('SELECT * FROM kb_chunks WHERE doc_id = ? ORDER BY ord', docId);
export const chunkById = (id: string) => get<ChunkRow>('SELECT * FROM kb_chunks WHERE id = ?', id);

export const userMaySee = (user: User, d: DocRow) => canSee(user, d.classification, d.acl);

export function validOn(d: DocRow, asOf: string) {
  return (!d.valid_from || d.valid_from <= asOf) && (!d.valid_to || d.valid_to >= asOf);
}

export function statusOf(d: DocRow, asOf = today()): DocStatus {
  if (d.valid_from && d.valid_from > asOf) return 'upcoming';
  if (d.valid_to && d.valid_to < asOf) return d.superseded_by ? 'superseded' : 'expired';
  return 'current';
}

/** "v3.0" for numbered versions; edition labels such as "07/2026" or "2026-10" stay as written. */
export const versionLabel = (v?: string | null) => (!v ? '' : /^\d{1,3}(\.\d+)*$/.test(v) ? `v${v}` : v);

/** Collection name in Arabic, if the library knows one. */
export function collectionAr(id: string) {
  return get<{ name_ar: string | null }>('SELECT name_ar FROM kb_collections WHERE id = ?', id)?.name_ar || id;
}

/** Title in the document's own language (citations quote the passage in that language). */
export const docTitle = (d: DocRow) => (d.lang === 'ar' ? d.title_ar || d.title : d.title);

/** Shown on a document whose other language has a later version (issue 483). */
export const TWIN_NOTICE = { en: 'A newer version exists in the other language.', ar: 'يوجد إصدار أحدث باللغة الأخرى.' };

/** Lighter shape used in lists and search results. */
export function docSummary(d: DocRow, asOf = today()) {
  return {
    id: d.id,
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
    owner: d.owner ? personBrief(d.owner) : null,
    desk: d.desk,
    pairId: d.pair_id,
    supersededBy: d.superseded_by,
    needsMatch: !!d.needs_match,
    withdrawn: !!d.withdrawn_at,
    ...(d.needs_match ? { twinNotice: TWIN_NOTICE } : {}),
    source: d.source,
    caption: d.caption,
    tags: d.tags,
    size: d.size,
    mime: d.mime,
    fileName: d.file_name,
    width: d.meta?.width ?? null,
    height: d.meta?.height ?? null,
    passages: d.meta?.passages ?? null,
    updatedAt: d.updated_at,
    href: `#/library/doc/${d.id}`,
  };
}

/**
 * Finds a document by id, or by a friendlier key: the family ("request-site-plan") or the pack
 * path. Families resolve to the current version in the preferred language.
 */
export function resolveDoc(key: string, prefLang?: string | null): DocRow | undefined {
  const k = (key || '').trim().replace(/^#?\/?library\/doc\//, '').split('?')[0];
  const all = docs();
  if (all.has(k)) return all.get(k);
  const list = [...all.values()];
  const byPath = list.find((d) => d.path === k);
  if (byPath) return byPath;
  const fam = list.filter((d) => d.family === k || d.family.endsWith('/' + k));
  if (!fam.length) return undefined;
  const day = today();
  const score = (d: DocRow) => (statusOf(d, day) === 'current' ? 2 : 0) + (d.lang === prefLang ? 1 : 0);
  return fam.sort((a, b) => score(b) - score(a) || String(b.valid_from || '').localeCompare(String(a.valid_from || '')))[0];
}

// ---- collections -------------------------------------------------------------------------

const COLLECTION_META: Record<string, { ar: string; icon: string; sort: number }> = {
  Policies: { ar: 'السياسات', icon: 'scale', sort: 10 },
  Circulars: { ar: 'التعاميم', icon: 'megaphone', sort: 20 },
  Templates: { ar: 'النماذج', icon: 'file-pen-line', sort: 30 },
  Guides: { ar: 'الأدلة', icon: 'book-open', sort: 40 },
  Inspections: { ar: 'التفتيش', icon: 'clipboard-check', sort: 50 },
  Meetings: { ar: 'الاجتماعات', icon: 'audio-lines', sort: 60 },
  Datasets: { ar: 'البيانات', icon: 'table-2', sort: 70 },
  Internal: { ar: 'وثائق داخلية', icon: 'lock', sort: 80 },
  Images: { ar: 'الصور', icon: 'image', sort: 90 },
};

export function ensureCollection(id: string, meta?: { ar?: string; icon?: string; sort?: number }) {
  const known = COLLECTION_META[id];
  run(
    `INSERT INTO kb_collections (id, name_ar, icon, sort) VALUES (?,?,?,?)
     ON CONFLICT(id) DO UPDATE SET name_ar = COALESCE(excluded.name_ar, name_ar), icon = COALESCE(excluded.icon, icon), sort = COALESCE(excluded.sort, sort)`,
    id,
    meta?.ar ?? known?.ar ?? null,
    meta?.icon ?? known?.icon ?? 'folder',
    meta?.sort ?? known?.sort ?? 100,
  );
}

export function listCollections(user: User) {
  const day = today();
  const visible = [...docs().values()].filter((d) => userMaySee(user, d));
  return all<any>('SELECT * FROM kb_collections ORDER BY sort, id').map((c) => {
    const mine = visible.filter((d) => d.collection === c.id);
    return {
      id: c.id,
      name: { en: c.id, ar: c.name_ar || c.id },
      icon: c.icon || 'folder',
      count: mine.length,
      current: mine.filter((d) => statusOf(d, day) === 'current').length,
    };
  });
}

// ---- people and access -------------------------------------------------------------------

export function personBrief(id: string) {
  const u = get<any>('SELECT id, name, name_ar, title, title_ar FROM users WHERE id = ?', id);
  return u ? { id: u.id, name: u.name, name_ar: u.name_ar, title: u.title, title_ar: u.title_ar } : { id, name: id, name_ar: null, title: null, title_ar: null };
}

type Bi = { en: string; ar: string };

const CLASS_TEXT: Record<string, Bi> = {
  public: { en: 'Public', ar: 'عام' },
  internal: { en: 'Internal', ar: 'داخلي' },
  confidential: { en: 'Confidential', ar: 'سري' },
  secret: { en: 'Secret', ar: 'سري للغاية' },
};

// Common group ids that are not desks; desk teams get their names from the pack.
const GROUP_TEXT: Record<string, Bi> = {
  it: { en: 'IT team', ar: 'فريق تقنية المعلومات' },
  audit: { en: 'Internal audit team', ar: 'فريق التدقيق الداخلي' },
  legal: { en: 'Legal team', ar: 'الفريق القانوني' },
  finance: { en: 'Finance team', ar: 'الفريق المالي' },
  hr: { en: 'HR team', ar: 'فريق الموارد البشرية' },
};

/** Plain-language name for an ACL principal. Group names come from the pack's desks. */
export function principalLabel(p: string): Bi {
  if (p === 'all') return { en: 'Everyone in the organisation', ar: 'جميع موظفي الجهة' };
  const [kind, id] = p.split(':');
  if (kind === 'group') {
    const labels = getSetting<Record<string, Bi>>('kb.groupLabels', {});
    if (labels[id]) return labels[id];
    if (GROUP_TEXT[id]) return GROUP_TEXT[id];
    const name = id.length <= 3 ? id.toUpperCase() : id.charAt(0).toUpperCase() + id.slice(1);
    return { en: `${name} team`, ar: `فريق «${name}»` };
  }
  if (kind === 'role') {
    const r = ROLE_INFO[id];
    return r ? { en: `Anyone with the ${r.en.toLowerCase()} role`, ar: `كل من لديه دور ${r.ar}` } : { en: `Role: ${id}`, ar: `الدور: ${id}` };
  }
  if (kind === 'user') {
    const u = personBrief(id);
    return { en: u.name, ar: u.name_ar || u.name };
  }
  return { en: p, ar: p };
}

function matches(u: User, p: string) {
  if (p === 'all') return true;
  const [kind, id] = p.split(':');
  return (kind === 'group' && u.groups.includes(id)) || (kind === 'role' && u.roles.includes(id)) || (kind === 'user' && u.id === id);
}

/** "Who can see this", resolved to rules and named people, including who is kept out and why. */
export function whoCanSee(d: DocRow) {
  const rows = listPeople();
  const titleAr = new Map<string, string | null>(rows.map((r) => [r.id, r.title_ar ?? null]));
  const users = rows.map(toUser);
  const acl = d.acl.length ? d.acl : ['all'];
  const rules = acl.map((p) => {
    const members = users.filter((u) => matches(u, p));
    return { principal: p, kind: p === 'all' ? 'all' : p.split(':')[0], label: principalLabel(p), members: members.length, allowed: members.filter((u) => canSee(u, d.classification, d.acl)).length };
  });
  const people: any[] = [];
  const blocked: any[] = [];
  for (const u of users) {
    const via = acl.find((p) => matches(u, p));
    const brief = { id: u.id, name: u.name, name_ar: u.name_ar ?? null, title: u.title ?? null, title_ar: titleAr.get(u.id) ?? null, clearance: u.clearance };
    if (canSee(u, d.classification, d.acl)) people.push({ ...brief, via });
    else blocked.push({ ...brief, reason: via ? 'clearance' : 'not_listed' });
  }
  return {
    classification: d.classification,
    classLabel: CLASS_TEXT[d.classification] || { en: d.classification, ar: d.classification },
    rules,
    people,
    blocked,
  };
}

/** Options for the "Who can see this" picker on upload. */
export function principalOptions() {
  const users = listPeople().map(toUser);
  const groups = [...new Set(users.flatMap((u) => u.groups))].sort();
  const roles = [...new Set(users.flatMap((u) => u.roles))].sort();
  return {
    groups: groups.map((g) => ({ id: `group:${g}`, label: principalLabel(`group:${g}`), members: users.filter((u) => u.groups.includes(g)).length })),
    roles: roles.map((r) => ({ id: `role:${r}`, label: principalLabel(`role:${r}`), members: users.filter((u) => u.roles.includes(r)).length })),
    people: users.map((u) => ({ id: `user:${u.id}`, label: { en: u.name, ar: u.name_ar || u.name }, title: u.title, clearance: u.clearance })),
  };
}
