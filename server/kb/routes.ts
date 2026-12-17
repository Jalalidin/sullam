// REST for the Library screen: /api/library/...
import { plainError } from '../errors.ts';
import fs from 'node:fs';
import path from 'node:path';
import { Hono } from 'hono';
import { freshBody, mustStillAct, requirePerm, requireUser, type AppEnv } from '../auth.ts';
import { config, classRank, DATA_CLASSES, type DataClass } from '../config.ts';
import { getSetting, run, uid } from '../db.ts';
import { publish } from '../events.ts';
import { record } from '../ledger.ts';
import type { User } from '../policy.ts';
import { addGap, canManageGaps, listGaps, openGapCount, resolveGap } from './gaps.ts';
import { clauseIndex } from './clauses.ts';
import { ingest, kindOf, MIME, parseFile, relinkFamily, TIMED_KINDS, unsupportedReason } from './ingest.ts';
import { ffmpeg, ocrLanguages, readingSettings, saveReadingSettings, SPEECH_MODELS, tesseractInstalled, type ReadingSettings } from './reading.ts';
import { builtinSpeech } from './transcribe.ts';
import { route, seesImages } from '../providers/router.ts';
import { listAliases } from '../providers/store.ts';
import { sendFile } from '../files.ts';
import { decodeEntities } from './formats.ts';
import { fetchLink, extFor, LinkError } from '../attachments/fetchLink.ts';
import { afterIngest, embedderStatus, relevant, search, searchImages, toResult } from './search.ts';
import {
  WITHDRAWN_AR,
  WITHDRAWN_EN,
  aboveClearance,
  applyChoice,
  cancelCandidates,
  changeDocumentAccess,
  cleanAcl,
  cleanClass,
  mayRetire,
  noteOpenTwins,
  recordAccess,
  recordChoice,
  recordWithdrawal,
  withdrawDocument,
} from './retire.ts';
import { chunksOf, docById, docs, docSummary, listCollections, personBrief, principalOptions, statusOf, userMaySee, whoCanSee } from './store.ts';
import { slug, today } from './text.ts';

export const router = new Hono<AppEnv>();
router.use('*', requireUser);

/** The largest file the Library takes. The request around it is limited to this, and the form, in server/app.ts. */
export const LIBRARY_MAX = 25 * 1024 * 1024;
const UPLOAD_ROLES = ['admin', 'desk_owner', 'section_head', 'officer', 'security_admin'];
export const canUpload = (u: User) => u.roles.some((r) => UPLOAD_ROLES.includes(r));
const passages = (n = 0) => `${n} ${n === 1 ? 'passage' : 'passages'}`;

export function filePathOf(d: { source: string; path: string | null }) {
  if (!d.path) return null;
  return d.source === 'pack' ? path.join(config.packDir, 'library', d.path) : d.path;
}

/** Example searches for an empty search box: question headings from current documents, in the person's language. */
function suggestions(u: User, visible: ReturnType<typeof docs> extends Map<any, infer D> ? D[] : never) {
  const day = today();
  const lang = u.locale === 'ar' ? 'ar' : 'en';
  const current = visible.filter((d) => statusOf(d, day) === 'current' && (d.lang || 'en') === lang && d.kind !== 'image');
  const strip = (h: string) => h.replace(/^[\d٠-٩]+(\.[\d٠-٩]+)*\.?\s+/, '').trim();
  const out: string[] = [];
  for (const d of current) {
    for (const ch of chunksOf(d.id)) {
      const h = ch.heading ? strip(ch.heading) : '';
      if (h && /[?؟]$/.test(h) && h.length <= 70 && !out.includes(h)) out.push(h);
    }
  }
  // Spread across topics rather than the first few questions of one FAQ.
  const step = Math.max(1, Math.floor(out.length / 4));
  return out.filter((_, i) => i % step === 0).slice(0, 4);
}

router.get('/collections', (c) => {
  const u = c.get('user');
  const visible = [...docs().values()].filter((d) => userMaySee(u, d));
  return c.json({
    collections: listCollections(u),
    totals: {
      documents: visible.length,
      images: visible.filter((d) => d.kind === 'image').length,
      gaps: openGapCount(u),
      passages: visible.reduce((n, d) => n + (d.meta?.passages || 0), 0),
    },
    index: embedderStatus(),
    today: today(),
    canUpload: canUpload(u),
    canManageGaps: canManageGaps(u),
    suggestions: suggestions(u, visible),
  });
});

router.get('/documents', (c) => {
  const u = c.get('user');
  const q = c.req.query();
  const asOf = today();
  let list = [...docs().values()].filter((d) => userMaySee(u, d) && !d.withdrawn_at);
  if (q.needsMatch === '1') list = list.filter((d) => d.needs_match);
  if (q.collection) list = list.filter((d) => d.collection.toLowerCase() === q.collection.toLowerCase());
  if (q.kind) list = list.filter((d) => q.kind.split(',').includes(d.kind));
  if (q.lang) list = list.filter((d) => d.lang === q.lang);
  if (q.desk) list = list.filter((d) => d.desk === q.desk);
  if (q.status) list = list.filter((d) => statusOf(d, asOf) === q.status);
  if (q.q) {
    const needle = q.q.toLowerCase();
    list = list.filter((d) => d.title.toLowerCase().includes(needle) || (d.title_ar || '').includes(q.q));
  }
  const order = (d: any) => (statusOf(d, asOf) === 'current' ? 0 : 1);
  list.sort((a, b) => a.collection.localeCompare(b.collection) || order(a) - order(b) || a.family.localeCompare(b.family) || String(a.lang).localeCompare(String(b.lang)) || String(b.valid_from).localeCompare(String(a.valid_from)));
  return c.json({ documents: list.map((d) => docSummary(d, asOf)) });
});

router.get('/documents/:id', (c) => {
  const u = c.get('user');
  const d = docById(c.req.param('id'));
  if (!d || !userMaySee(u, d)) return c.json({ error: 'This document does not exist or you do not have access to it.' }, 404);
  // The file and its passages are gone. The page says so, and does not repeat the text (issue 488).
  if (d.withdrawn_at) return c.json({ withdrawn: true, document: { ...docSummary(d), notice: { en: WITHDRAWN_EN, ar: WITHDRAWN_AR } }, passages: [] });
  const asOf = today();
  const family = [...docs().values()].filter((o) => o.family === d.family && userMaySee(u, o));
  const versions = family
    .map((o) => ({ ...docSummary(o, asOf), isThis: o.id === d.id }))
    .sort((a, b) => String(b.validFrom || '').localeCompare(String(a.validFrom || '')) || String(a.lang).localeCompare(String(b.lang)));
  const supersededBy = d.superseded_by ? docById(d.superseded_by) : undefined;
  const pair = d.pair_id ? docById(d.pair_id) : undefined;
  const meta = { ...d.meta };
  const passages = chunksOf(d.id).map((ch) => ({
    id: ch.id,
    ord: ch.ord,
    section: ch.section,
    heading: ch.heading,
    level: ch.level,
    head: !!ch.head,
    label: ch.label,
    page: ch.page,
    t: ch.t,
    tEnd: ch.t_end,
    speaker: ch.speaker,
    text: ch.text,
  }));
  // Rebuilt from the passages this reader can already see (issue 452).
  const clauses = clauseIndex(passages);
  return c.json({
    document: {
      ...docSummary(d, asOf),
      meta: {
        ...(d.kind === 'csv' ? { columns: meta.columns, rows: meta.rows, totalRows: meta.totalRows } : TIMED_KINDS.has(d.kind) ? { cues: meta.cues, notes: meta.notes, duration: meta.duration, speakers: meta.speakers } : { pages: meta.pages }),
        // Machine-read text: which engine read it and how sure it was, so people check before quoting.
        ...(meta.ocr ? { ocr: meta.ocr } : {}),
        ...(meta.speech ? { speech: meta.speech, media: meta.media } : {}),
        // And what a workbook left out: rows past the limit (in each sheet's rowsRead), hidden sheets, formulas with no value (issue 222).
        ...(d.kind === 'xlsx' ? { sheets: meta.sheets, columns: meta.columns, rows: meta.rows, totalRows: meta.totalRows, hiddenSheets: meta.hiddenSheets, formulas: meta.formulas } : {}),
        ...(d.kind === 'pptx' ? { slides: meta.slides } : {}),
        // What an Office file hides from its reader, labelled in its text (#383).
        ...(meta.hidden ? { hidden: meta.hidden } : {}),
        ...(d.kind === 'eml' ? { mail: meta.mail } : {}),
        ...(d.kind === 'html' ? { pageTitle: meta.pageTitle, description: meta.description } : {}),
        // Where it came from: a web address, or "a conversation" (the attachment id itself stays private).
        ...(meta.source?.url ? { source: meta.source } : meta.source?.attachment ? { source: { attachment: true } } : {}),
      },
      fileUrl: `/api/library/file/${d.id}`,
      sha256: d.sha256,
      createdBy: d.created_by ? personBrief(d.created_by) : null,
      createdAt: d.created_at,
    },
    passages,
    ...(clauses.clauses.length ? { clauses } : {}),
    versions,
    supersededBy: supersededBy && userMaySee(u, supersededBy) ? docSummary(supersededBy, asOf) : null,
    pair: pair && userMaySee(u, pair) ? docSummary(pair, asOf) : null,
    access: whoCanSee(d),
    index: embedderStatus().active,
  });
});

const retired = (c: any, d: ReturnType<typeof docById>) => {
  if (!d) return c.json({ error: 'This document does not exist or you do not have access to it.', error_ar: 'هذا المستند غير موجود أو ليست لديك صلاحية الاطلاع عليه.' }, 404);
  if (!mayRetire(c.get('user'), d))
    return c.json(
      {
        error: d.source === 'upload' ? 'Only the person who added this document, or an administrator, can change it.' : 'A document that came with the pack stays with the pack.',
        error_ar: d.source === 'upload' ? 'لا يغيّر هذا المستند إلا من أضافه أو أحد المسؤولين.' : 'المستند الذي جاء مع الحزمة يبقى مع الحزمة.',
      },
      403,
    );
  return null;
};

/** Who can see an uploaded document, and its class, without uploading it again (issue 488). */
router.patch('/documents/:id', async (c) => {
  const u = c.get('user');
  const d = docById(c.req.param('id'));
  const denied = retired(c, d);
  if (denied) return denied;
  const b = await c.req.json().catch(() => ({}));
  const classification = b.classification === undefined ? d!.classification : cleanClass(b.classification);
  if (!classification) return c.json({ error: 'That classification is not one Sullam uses.', error_ar: 'هذا التصنيف ليس من التصنيفات التي يستخدمها سُلّم.' }, 400);
  if (aboveClearance(u, classification)) return c.json({ error: `You cannot file a document above your own clearance (${u.clearance}).`, error_ar: `لا يمكنك حفظ مستند أعلى من تصريحك (${u.clearance}).` }, 403);
  const acl = b.acl === undefined ? d!.acl : cleanAcl(b.acl);
  if (!acl || !acl.length) return c.json({ error: 'Say who can see this document.', error_ar: 'حدّدوا من يمكنه الاطلاع على هذا المستند.' }, 400);
  const saved = changeDocumentAccess(d!, { classification, acl });
  recordAccess(u, saved.id, { classification: saved.classification, acl: saved.acl });
  publish('global', 'library.changed', { docId: saved.id });
  return c.json({ document: docSummary(saved) });
});

/** Drops the file, the passages and the search rows. A citation opened later says the document was withdrawn (issue 488). */
router.delete('/documents/:id', (c) => {
  const u = c.get('user');
  const d = docById(c.req.param('id'));
  // A second withdraw is a no-op. Someone who cannot see the document learns nothing about it.
  if (d?.withdrawn_at) {
    if (!userMaySee(u, d)) return c.json({ error: 'This document does not exist or you do not have access to it.', error_ar: 'هذا المستند غير موجود أو ليست لديك صلاحية الاطلاع عليه.' }, 404);
    return c.json({ withdrawn: true });
  }
  const denied = retired(c, d);
  if (denied) return denied;
  withdrawDocument(d!, u.id);
  recordWithdrawal(u, d!.id);
  publish('global', 'library.changed', { docId: d!.id });
  return c.json({ withdrawn: true });
});

/**
 * The uploader's choice when a new file names an earlier circular (issue 483).
 * `end` closes that circular, `version` makes this file its next version, `ignore` changes nothing.
 */
router.post('/documents/:id/choice', async (c) => {
  const u = c.get('user');
  const newer = docById(c.req.param('id'));
  const denied = retired(c, newer);
  if (denied) return denied;
  const b = await c.req.json().catch(() => ({}));
  const choice = b.choice === 'version' || b.choice === 'end' || b.choice === 'ignore' ? b.choice : null;
  if (!choice) return c.json({ error: 'Choose whether this replaces the earlier document, ends it, or is not the same document.', error_ar: 'اختاروا: هل يحل هذا محل المستند السابق، أم ينهيه، أم أنه ليس المستند نفسه.' }, 400);
  const older = docById(String(b.candidateId || ''));
  if (!older || older.id === newer!.id || !userMaySee(u, older)) return c.json({ error: 'The earlier document was not found.', error_ar: 'لم يُعثر على المستند السابق.' }, 404);
  applyChoice(newer!, older, choice);
  recordChoice(u, newer!.id, older.id, choice);
  publish('global', 'library.changed', { docId: newer!.id });
  return c.json({ ok: true });
});

router.post('/search', async (c) => {
  const u = c.get('user');
  const b = await c.req.json().catch(() => ({}));
  const q = String(b.q || '').trim().slice(0, 400);
  const mode = ['hybrid', 'keyword', 'semantic'].includes(b.mode) ? b.mode : 'hybrid';
  const opts = { mode, collection: b.collection || null, asOf: b.asOf || null, deskId: b.desk || null, k: Math.min(40, Number(b.k) || 20) };
  const r = b.images ? await searchImages(u, q, opts) : await search(u, q, { ...opts, excludeKinds: b.kind === 'text' ? ['image'] : undefined });
  return c.json({
    q,
    mode: r.mode,
    asOf: r.asOf,
    took: r.took,
    model: { id: r.model.id, name: r.model.name, kind: r.model.kind },
    considered: r.considered,
    documents: new Set(r.hits.map((h) => h.doc.id)).size,
    // Same test the agent uses before it answers: does any passage cover the question?
    answered: b.images ? r.hits.length > 0 : r.hits.some(relevant),
    results: r.hits.map((h) => toResult(h, q, r.asOf)),
  });
});

router.get('/principals', (c) => c.json(principalOptions()));

router.post('/upload', async (c) => {
  const u = c.get('user');
  if (!canUpload(u)) return c.json({ error: 'Your role cannot add documents to the library.' }, 403);
  const body = await c.req.parseBody().catch(() => null);
  const file = body?.file as File | undefined;
  if (!file || typeof file === 'string') return c.json({ error: 'Choose a file to upload.' }, 400);
  if (file.size > LIBRARY_MAX) return c.json({ error: 'Files must be 25 MB or smaller.' }, 413);
  const kind = kindOf(file.name);
  if (!kind) return c.json({ error: unsupportedReason(file.name) }, 415);

  const str = (k: string) => (typeof body?.[k] === 'string' ? (body[k] as string).trim() : '');
  const date = (k: string) => (/^\d{4}-\d{2}-\d{2}$/.test(str(k)) ? str(k) : null);
  const classification = (DATA_CLASSES as string[]).includes(str('classification')) ? (str('classification') as DataClass) : 'internal';
  if (classRank(classification) > classRank(u.clearance)) return c.json({ error: `You cannot file a document above your own clearance (${u.clearance}).` }, 403);
  let acl: string[] = [];
  try {
    acl = str('acl').startsWith('[') ? JSON.parse(str('acl')) : str('acl').split(',').map((s) => s.trim()).filter(Boolean);
  } catch {
    return c.json({ error: 'The access list could not be read.' }, 400);
  }
  acl = acl.filter((p) => p === 'all' || /^(group|role|user):[\w.-]+$/.test(p));
  if (!acl.length) acl = ['all'];
  const title = str('title') || path.basename(file.name, path.extname(file.name)).replace(/[._-]+/g, ' ');
  const collection = str('collection') || (kind === 'image' ? 'Images' : 'Guides');
  const lang = str('lang') === 'ar' ? 'ar' : 'en';
  const supersedes = str('supersedes') ? docById(str('supersedes')) : undefined;
  if (str('supersedes') && (!supersedes || !userMaySee(u, supersedes))) return c.json({ error: 'The document to replace was not found.' }, 404);
  // The other language of a document already in the library, joined without closing either (issue 483).
  const pairWith = str('pairWith') ? docById(str('pairWith')) : undefined;
  if (str('pairWith') && (!pairWith || !userMaySee(u, pairWith) || pairWith.withdrawn_at)) return c.json({ error: 'The document to pair with was not found.', error_ar: 'لم يُعثر على المستند الذي يُقرن به.' }, 404);
  let validFrom = date('validFrom');
  const validTo = date('validTo');
  if (validFrom && validTo && validTo < validFrom) return c.json({ error: 'The end date is before the start date.' }, 400);
  if (supersedes && !validFrom) validFrom = today();

  const dir = path.join(config.dataDir, 'files', 'library');
  fs.mkdirSync(dir, { recursive: true });
  const stored = path.join(dir, `${uid()}-${slug(path.basename(file.name, path.extname(file.name)))}${path.extname(file.name).toLowerCase()}`);
  fs.writeFileSync(stored, Buffer.from(await file.arrayBuffer()));

  let doc;
  try {
    doc = await ingest({
      title,
      title_ar: str('title_ar') || null,
      collection,
      lang,
      version: str('version') || null,
      validFrom,
      validTo,
      classification,
      acl,
      owner: u.id,
      desk: str('desk') || supersedes?.desk || null,
      source: 'upload',
      file: stored,
      fileName: file.name,
      family: supersedes?.family || pairWith?.family,
      caption: str('caption') || null,
      tags: str('tags') ? str('tags').split(',').map((s) => s.trim()).filter(Boolean) : [],
      createdBy: u.id,
    });
  } catch (e) {
    fs.rmSync(stored, { force: true });
    return c.json({ error: `The file could not be read. ${plainError(e, 'It may be damaged, or in a format Sullam does not read.', 'library upload')}` }, 422);
  }

  // A new version closes the old one the day before it starts.
  if (supersedes && validFrom && (!supersedes.valid_to || supersedes.valid_to >= validFrom)) {
    const prev = new Date(validFrom + 'T00:00:00Z');
    prev.setUTCDate(prev.getUTCDate() - 1);
    run('UPDATE kb_documents SET valid_to = ?, updated_at = ? WHERE id = ?', prev.toISOString().slice(0, 10), new Date().toISOString(), supersedes.id);
    relinkFamily(supersedes.family);
  }
  noteOpenTwins(doc.family);
  afterIngest();

  const fresh = docById(doc.id)!;
  const opening = chunksOf(fresh.id)
    .slice(0, 4)
    .map((ch) => ch.text)
    .join('\n');
  const candidates = cancelCandidates(opening, u, fresh.id);
  record({
    actor: u.id,
    actorType: 'user',
    action: 'library.document.added',
    subject: fresh.id,
    deskId: fresh.desk,
    summary: supersedes
      ? `${u.name} added version ${fresh.version || 'new'} of "${fresh.title}" (replaces ${supersedes.version ? 'version ' + supersedes.version : 'the previous version'}), ${fresh.classification}, ${passages(fresh.meta?.passages)} indexed.`
      : `${u.name} added "${fresh.title}" to ${fresh.collection} (${fresh.classification}), ${passages(fresh.meta?.passages)} indexed.`,
    data: { file: file.name, size: file.size, sha256: fresh.sha256, acl: fresh.acl, classification: fresh.classification, supersedes: supersedes?.id ?? null, validFrom, validTo },
  });
  publish('global', 'library.changed', { docId: fresh.id });

  const gapId = str('gapId');
  if (gapId) resolveGap(u, gapId, { docId: fresh.id, note: `Answered by "${fresh.title}"` });
  return c.json({ document: docSummary(fresh), cancelCandidates: candidates });
});

/**
 * Files a stored original into the Library and records it. Used for imported links and for chat
 * attachments a person decides to keep; the upload route above handles versions itself.
 */
export async function fileIntoLibrary(
  u: User,
  o: { src: string; fileName: string; title: string; title_ar?: string | null; collection: string; lang: 'en' | 'ar'; classification: DataClass; acl: string[]; desk?: string | null; meta?: Record<string, any>; how: string },
) {
  if (classRank(o.classification) > classRank(u.clearance)) throw new Error(`You cannot file a document above your own clearance (${u.clearance}).`);
  const dir = path.join(config.dataDir, 'files', 'library');
  fs.mkdirSync(dir, { recursive: true });
  const ext = path.extname(o.src).toLowerCase();
  const stored = path.join(dir, `${uid()}-${slug(o.title)}${ext}`);
  fs.copyFileSync(o.src, stored);
  let doc;
  try {
    doc = await ingest({
      title: o.title,
      title_ar: o.title_ar || null,
      collection: o.collection,
      lang: o.lang,
      classification: o.classification,
      acl: o.acl.length ? o.acl : ['all'],
      owner: u.id,
      desk: o.desk || null,
      source: 'upload',
      file: stored,
      fileName: o.fileName,
      createdBy: u.id,
      meta: o.meta,
    });
  } catch (e) {
    fs.rmSync(stored, { force: true });
    throw e;
  }
  afterIngest();
  const fresh = docById(doc.id)!;
  record({
    actor: u.id,
    actorType: 'user',
    action: 'library.document.added',
    subject: fresh.id,
    deskId: fresh.desk,
    summary: `${u.name} added "${fresh.title}" to ${fresh.collection} ${o.how} (${fresh.classification}), ${passages(fresh.meta?.passages)} indexed.`,
    data: { file: o.fileName, size: fresh.size, sha256: fresh.sha256, acl: fresh.acl, classification: fresh.classification, source: o.meta?.source ?? null },
  });
  publish('global', 'library.changed', { docId: fresh.id });
  return fresh;
}

/** Imports a web page or a file at a web address. The address goes through the same guard as chat links. */
router.post('/import-link', async (c) => {
  const u = c.get('user');
  if (!canUpload(u)) return c.json({ error: 'Your role cannot add documents to the library.' }, 403);
  const b = await c.req.json().catch(() => ({}));
  const url = String(b.url || '').trim();
  if (!url) return c.json({ error: 'Paste a web address first.' }, 400);
  const classification = (DATA_CLASSES as string[]).includes(b.classification) ? (b.classification as DataClass) : 'public';
  if (classRank(classification) > classRank(u.clearance)) return c.json({ error: `You cannot file a document above your own clearance (${u.clearance}).` }, 403);
  let acl: string[] = Array.isArray(b.acl) ? b.acl.map(String) : String(b.acl || '').split(',').map((s) => s.trim()).filter(Boolean);
  acl = acl.filter((p) => p === 'all' || /^(group|role|user):[\w.-]+$/.test(p));
  let got;
  try {
    got = await fetchLink(url);
  } catch (e) {
    if (e instanceof LinkError) return c.json({ error: e.message }, e.status as any);
    throw e;
  }
  const final = new URL(got.finalUrl);
  const ext = extFor(got.contentType, got.fileName);
  const fileName = got.fileName || `${slug(final.hostname + final.pathname)}${ext}`;
  if (!kindOf(`x${ext}`)) return c.json({ error: `This link returns a type the Library cannot read (${got.contentType || 'unknown'}). ${unsupportedReason(fileName)}` }, 415);
  const pageTitle = ext === '.html' ? decodeEntities(got.body.toString('utf8').match(/<title[^>]*>([^<]{1,300})<\/title>/i)?.[1] || '').replace(/\s+/g, ' ').trim() : '';
  const title = String(b.title || '').trim() || pageTitle || path.basename(fileName, path.extname(fileName)).replace(/[._-]+/g, ' ') || final.hostname;
  const tmp = path.join(config.dataDir, 'files', `import-${uid()}${ext}`);
  fs.mkdirSync(path.dirname(tmp), { recursive: true });
  fs.writeFileSync(tmp, got.body);
  try {
    const doc = await fileIntoLibrary(u, {
      src: tmp,
      fileName,
      title: title.slice(0, 160),
      title_ar: String(b.title_ar || '').trim() || null,
      collection: String(b.collection || 'Guides'),
      lang: b.lang === 'ar' ? 'ar' : 'en',
      classification,
      acl,
      desk: typeof b.desk === 'string' && b.desk ? b.desk : null,
      meta: { source: { url, finalUrl: got.finalUrl, fetchedAt: new Date().toISOString(), contentType: got.contentType } },
      how: `from ${final.hostname}`,
    });
    return c.json({ document: docSummary(doc) });
  } catch (e) {
    return c.json({ error: `The page could not be read. ${plainError(e, 'Check the address, then try again.', 'library link')}` }, 422);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
});

router.get('/gaps', (c) => {
  const u = c.get('user');
  const status = (['open', 'resolved', 'all'].includes(c.req.query('status') || '') ? c.req.query('status') : 'open') as any;
  return c.json({ gaps: listGaps(u, status), canManage: canManageGaps(u) });
});

/** A person logs a question the library could not answer (from an empty search). */
router.post('/gaps', async (c) => {
  const u = c.get('user');
  const b = await c.req.json().catch(() => ({}));
  const question = String(b.question || '').trim().slice(0, 500);
  if (question.length < 3) return c.json({ error: 'Write the question first.' }, 400);
  const desk = typeof b.desk === 'string' && b.desk ? b.desk : u.groups.find((g) => getSetting<Record<string, unknown>>('kb.deskNames', {})[g]) || null;
  const id = addGap({ question, userId: u.id, deskId: desk, note: 'Logged from a library search with no useful result.' });
  return c.json({ id });
});

router.post('/gaps/:id/resolve', async (c) => {
  const b = await c.req.json().catch(() => ({}));
  const r = resolveGap(c.get('user'), c.req.param('id'), { note: b.note, docId: b.docId });
  if ('error' in r) return c.json({ error: r.error }, r.status);
  return c.json(r);
});

/** Original file (images, PDFs, transcripts). Access is checked like every other read. */
router.get('/file/:id', (c) => {
  const u = c.get('user');
  const d = docById(c.req.param('id'));
  if (!d || !userMaySee(u, d)) return c.json({ error: 'This document does not exist or you do not have access to it.' }, 404);
  if (d.withdrawn_at) return c.json({ withdrawn: true, error: WITHDRAWN_EN, error_ar: WITHDRAWN_AR }, 410);
  const p = filePathOf(d);
  if (!p || !fs.existsSync(p)) return c.json({ error: 'The original file is missing.' }, 410);
  const ext = path.extname(p).toLowerCase();
  const texty = MIME[ext]?.startsWith('text/') || ext === '.json';
  const media = TIMED_KINDS.has(d.kind) && d.kind !== 'vtt';
  const type = d.kind === 'image' || ext === '.pdf' || media ? MIME[ext] : texty ? 'text/plain; charset=utf-8' : MIME[ext] || 'application/octet-stream';
  // Only images, PDFs, recordings and text open in the browser; Office files and the rest always download.
  const inline = !c.req.query('download') && (d.kind === 'image' || ext === '.pdf' || texty || media);
  // A file saved from the Library is written in the activity record (issue 399): who, which document and its class,
  // never its title or content. Opening it in the page is not, nor a later part of the same download.
  const range = c.req.header('range');
  if (!inline && c.req.method === 'GET' && (!range || /^bytes=0-/.test(range)))
    record({ actor: u.id, actorType: 'user', action: 'library.downloaded', subject: d.id, summary: `${u.name} downloaded a Library file`, data: { kind: d.kind, dataClass: d.classification } });
  return sendFile(c.req.raw, p, { type, name: d.file_name || path.basename(p), inline });
});

// ---- Settings → Reading files: how scans, photos of documents and recordings are read -------------

/** Which engine would read each data class now, or why none may. */
function readingRoutes(s: ReadingSettings) {
  const tryRoute = (purpose: 'vision' | 'transcribe', dataClass: DataClass, aliasId: string | null) => {
    try {
      const d = route({ aliasId, purpose, dataClass });
      if (purpose === 'vision' && !seesImages(d)) return { ok: false, name: d.alias.name, why: 'cannot read images' };
      return { ok: true, name: d.alias.name, residency: d.connection.residency };
    } catch {
      return { ok: false, name: null, why: 'no approved model' };
    }
  };
  return DATA_CLASSES.map((dc) => ({ dataClass: dc, vision: tryRoute('vision', dc, s.ocrAlias), transcribe: tryRoute('transcribe', dc, s.speechAlias) }));
}

function readingStatus() {
  const s = readingSettings();
  const aliases = listAliases().filter((a) => !a.owner);
  return {
    settings: s,
    // Switched off by the server's environment or config file: the screen shows it and does not offer to change it.
    locked: { ocr: config.reading.ocrOff, speech: config.reading.speechOff },
    ocr: { installed: tesseractInstalled(), languages: ocrLanguages() },
    speech: { ffmpeg: !!ffmpeg(), builtin: builtinSpeech(), known: SPEECH_MODELS.map((m) => m.name) },
    aliases: {
      vision: aliases.filter((a) => a.purpose === 'vision' || a.purpose === 'agent').map((a) => ({ id: a.id, name: a.name, purpose: a.purpose })),
      transcribe: aliases.filter((a) => a.purpose === 'transcribe').map((a) => ({ id: a.id, name: a.name, purpose: a.purpose })),
    },
    routes: readingRoutes(s),
  };
}

router.get('/reading', requirePerm('admin'), (c) => c.json(readingStatus()));

router.put('/reading', requirePerm('admin'), async (c) => {
  const b = await freshBody(c);
  const u = c.get('user');
  const before = readingSettings();
  const after = saveReadingSettings(b || {});
  const changed = (Object.keys(after) as (keyof ReadingSettings)[]).filter((k) => JSON.stringify(after[k]) !== JSON.stringify(before[k]));
  if (changed.length)
    record({
      actor: u.id,
      actorType: 'user',
      action: 'library.reading.changed',
      subject: 'kb.reading',
      summary: `${u.name} changed how files are read: ${changed.map((k) => `${k} ${JSON.stringify(before[k])} → ${JSON.stringify(after[k])}`).join(', ')}`,
      data: { before, after },
    });
  return c.json(readingStatus());
});

/** Reads one file the way the Library would, without filing it, so an admin can check an engine. */
router.post('/reading/try', requirePerm('admin'), async (c) => {
  const u = c.get('user');
  const body = await c.req.parseBody().catch(() => null);
  mustStillAct(c); // a file can take long to arrive: the administrator is asked about again
  const file = body?.file as File | undefined;
  if (!file || typeof file === 'string') return c.json({ error: 'Choose a file to try.' }, 400);
  if (file.size > LIBRARY_MAX) return c.json({ error: 'Files must be 25 MB or smaller.' }, 413);
  const kind = kindOf(file.name);
  if (!kind || !['pdf', 'image', 'audio', 'video'].includes(kind)) return c.json({ error: 'Try a scanned PDF, a photo of a document or a recording.' }, 415);
  const asked = typeof body?.classification === 'string' ? (body.classification as DataClass) : 'internal';
  const classification = DATA_CLASSES.includes(asked) && classRank(asked) <= classRank(u.clearance) ? asked : 'internal';
  const buf = Buffer.from(await file.arrayBuffer());
  const t0 = Date.now();
  try {
    const parsed = await parseFile(path.basename(file.name), buf, { lang: typeof body?.lang === 'string' && body.lang === 'ar' ? 'ar' : 'en', title: '', classification, createdBy: u.id });
    // An image's first passage is its file name; what was read starts after it.
    const read = kind === 'image' ? parsed.chunks.slice(1) : parsed.chunks;
    const m = parsed.meta;
    record({
      actor: u.id,
      actorType: 'user',
      action: 'library.reading.tried',
      subject: 'kb.reading',
      summary: `${u.name} tried reading "${path.basename(file.name)}" (${classification}) with ${m.ocr?.engine || m.speech?.engine || 'no engine'}`,
      data: { size: buf.length, classification, engine: m.ocr?.engine || m.speech?.engine || null, via: m.ocr?.via || m.speech?.via || null },
    });
    return c.json({
      kind,
      classification,
      ms: Date.now() - t0,
      ocr: m.ocr ?? null,
      speech: m.speech ?? null,
      duration: m.duration ?? null,
      pages: m.pages ?? null,
      passages: read.slice(0, 40).map((ch) => ({ label: ch.label, t: ch.t ?? null, text: ch.text.slice(0, 2000) })),
      more: Math.max(0, read.length - 40),
    });
  } catch (e) {
    return c.json({ error: plainError(e, 'This could not be read.', 'library read') }, 422);
  }
});
