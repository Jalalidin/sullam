// REST for attachments: /api/attachments/... Every route works on the caller's own attachments.
import { plainError } from '../errors.ts';
import fs from 'node:fs';
import path from 'node:path';
import { Hono } from 'hono';
import { requireUser, type AppEnv } from '../auth.ts';
import { classRank, DATA_CLASSES, type DataClass } from '../config.ts';
import { MIME, parseCsvRows } from '../kb/ingest.ts';
import { readWorkbook } from '../kb/formats.ts';
import { sendFile } from '../files.ts';
import { canUpload, fileIntoLibrary } from '../kb/routes.ts';
import { docSummary } from '../kb/store.ts';
import { embedOrigins, frameAncestors } from '../embed.ts';
import { isArabicText } from '../kb/text.ts';
import * as S from './service.ts';
import { record } from '../ledger.ts';

export const router = new Hono<AppEnv>();
router.use('*', requireUser);

const fail = (c: any, e: unknown) => {
  if (e instanceof S.AttachError) return c.json({ error: e.message }, e.status);
  console.warn('[attachments]', e);
  return c.json({ error: plainError(e, undefined, 'attachments') }, 500);
};

/** One or more files in "file" fields. Each is read on its own; one bad file does not stop the others. */
router.post('/', async (c) => {
  const u = c.get('user');
  const body = await c.req.parseBody({ all: true }).catch(() => null);
  const raw = body?.file;
  const files = (Array.isArray(raw) ? raw : raw ? [raw] : []).filter((f): f is File => typeof f !== 'string');
  if (!files.length) return c.json({ error: 'Choose a file to attach.' }, 400);
  if (files.length > S.MAX_PER_MESSAGE) return c.json({ error: `Attach at most ${S.MAX_PER_MESSAGE} files at a time.` }, 400);
  // The class the person gives the files as they attach them, and the conversation they go into: each file is
  // read only by engines allowed the higher of the two.
  let cls: DataClass;
  try {
    cls = S.chosenClass(u, typeof body?.classification === 'string' ? body.classification : null);
  } catch (e) {
    return fail(c, e);
  }
  const readAt = S.readClass(u, cls, typeof body?.threadId === 'string' ? body.threadId : null);
  const attachments: S.AttachmentBrief[] = [];
  const errors: { name: string; error: string }[] = [];
  let status = 422;
  for (const f of files) {
    try {
      if (f.size > S.MAX_FILE) throw new S.AttachError(`Files must be ${S.MAX_FILE / 1024 / 1024} MB or smaller.`, 413);
      attachments.push(S.attachmentBrief(await S.addFile(u, { name: f.name, type: f.type, buf: Buffer.from(await f.arrayBuffer()) }, undefined, { classification: cls, readAt })));
    } catch (e) {
      if (!(e instanceof S.AttachError)) return fail(c, e);
      status = e.status;
      errors.push({ name: f.name, error: e.message });
    }
  }
  if (!attachments.length) return c.json({ error: errors[0].error, errors }, status as any);
  return c.json({ attachment: attachments[0], attachments, errors });
});

router.post('/link', async (c) => {
  const b = await c.req.json().catch(() => ({}));
  try {
    return c.json({ attachment: S.attachmentBrief(await S.addLink(c.get('user'), b.url)) });
  } catch (e) {
    return fail(c, e);
  }
});

router.post('/text', async (c) => {
  const b = await c.req.json().catch(() => ({}));
  try {
    return c.json({ attachment: S.attachmentBrief(await S.addText(c.get('user'), b.text, b.name)) });
  } catch (e) {
    return fail(c, e);
  }
});

router.post('/library', async (c) => {
  const b = await c.req.json().catch(() => ({}));
  try {
    return c.json({ attachment: S.attachmentBrief(S.addLibrary(c.get('user'), b.docId)) });
  } catch (e) {
    return fail(c, e);
  }
});

const missing = (c: any) => c.json({ error: 'This attachment does not exist or is not yours.' }, 404);

/** The brief and the readable parts, for the preview sheet. */
router.get('/:id', (c) => {
  const u = c.get('user');
  const a = S.attachmentFor(u, c.req.param('id'));
  if (!a) return missing(c);
  const parts = S.partsOf(u, a);
  const limit = Math.min(400, Number(c.req.query('limit')) || 120);
  return c.json({
    attachment: S.attachmentBrief(a),
    parts: parts.slice(0, limit).map((p) => ({ part: p.part, label: p.label, heading: p.heading, text: p.text.length > 6000 ? p.text.slice(0, 5999) + '…' : p.text, href: p.href ?? null })),
    total: parts.length,
    canAddToLibrary: a.kind !== 'library' && canUpload(u),
    // A file Sullam made for this person: they may mark it more or less sensitive (lower than its work asks why).
    canClassify: a.user_id === u.id && !!a.meta?.made && !a.message_id,
  });
});

/** The original bytes. Only images, PDFs and text open in the browser; anything else downloads. */
router.get('/:id/file', (c) => {
  const u = c.get('user');
  const a = S.attachmentFor(u, c.req.param('id'));
  if (!a) return missing(c);
  const p = S.fileOf(a);
  if (!p || !fs.existsSync(p)) return c.json({ error: 'The original file is missing.' }, 410);
  const ext = path.extname(p).toLowerCase();
  const image = a.doc_kind === 'image';
  const mime = MIME[ext] || 'application/octet-stream';
  const media = a.doc_kind === 'audio' || a.doc_kind === 'video';
  const inline = !c.req.query('download') && (image || media || ext === '.pdf' || mime.startsWith('text/') || ext === '.json');
  const type = image || media || ext === '.pdf' ? mime : mime.startsWith('text/') || ext === '.json' ? 'text/plain; charset=utf-8' : mime;
  const name = a.kind === 'link' || a.kind === 'text' ? `${a.name.replace(/[\\/:*?"<>|]+/g, ' ').trim()}${ext}` : a.name;
  // A file saved from a chat is written in the activity record (issue 399), as one saved from the Library is: who,
  // which file, its kind and class, never its name or content. Opening it in the page is not, nor a later part.
  const range = c.req.header('range');
  if (!inline && c.req.method === 'GET' && (!range || /^bytes=0-/.test(range)))
    record({ actor: u.id, actorType: 'user', action: 'attachment.downloaded', subject: a.id, summary: `${u.name} downloaded a file from a chat`, data: { kind: a.doc_kind || a.kind, dataClass: a.classification, own: a.user_id === u.id } });
  return sendFile(c.req.raw, p, { type, name, inline });
});

/** A web page or drawing Sullam made, shown inside the chat in a locked frame: its own scripts may run
 *  (a chart, a small calculator), but it has no origin, no network, no cookies and cannot leave the frame. */
router.get('/:id/view', (c) => {
  const u = c.get('user');
  const a = S.attachmentFor(u, c.req.param('id'));
  if (!a) return missing(c);
  const p = S.fileOf(a);
  if (!p || !fs.existsSync(p)) return c.json({ error: 'The original file is missing.' }, 410);
  const ext = path.extname(p).toLowerCase();
  if (ext !== '.html' && ext !== '.htm' && ext !== '.svg') return c.json({ error: 'Only web pages and drawings open here.' }, 415);
  if (fs.statSync(p).size > 5 * 1024 * 1024) return c.json({ error: 'This file is too large to show here; save it and open it.' }, 413);
  const svg = ext === '.svg';
  const csp = [
    "default-src 'none'",
    svg ? null : "script-src 'unsafe-inline'",
    "style-src 'unsafe-inline'",
    'img-src data: blob:',
    'font-src data:',
    'media-src data: blob:',
    svg ? 'sandbox' : 'sandbox allow-scripts',
    embedOrigins().length ? frameAncestors() : "frame-ancestors 'self'",
  ]
    .filter(Boolean)
    .join('; ');
  const headers: Record<string, string> = {
    'content-type': svg ? 'image/svg+xml' : 'text/html; charset=utf-8',
    'content-security-policy': csp,
    'cache-control': 'private, max-age=300',
    'cross-origin-resource-policy': 'same-origin',
  };
  // The page itself is framed by Sullam's own window only (securityHeaders keeps this instead of DENY).
  if (!embedOrigins().length) headers['x-frame-options'] = 'SAMEORIGIN';
  return new Response(fs.readFileSync(p), { headers });
});

/** A spreadsheet as a table for the preview: the first rows and columns of each sheet, as text. */
const TABLE = { sheets: 12, rows: 300, cols: 40, bytes: 20 * 1024 * 1024 };
router.get('/:id/table', async (c) => {
  const u = c.get('user');
  const a = S.attachmentFor(u, c.req.param('id'));
  if (!a) return missing(c);
  const p = S.fileOf(a);
  if (!p || !fs.existsSync(p)) return c.json({ error: 'The original file is missing.' }, 410);
  const ext = path.extname(p).toLowerCase();
  if (!['.xlsx', '.csv', '.tsv'].includes(ext)) return c.json({ error: 'Only spreadsheets open as a table.' }, 415);
  if (fs.statSync(p).size > TABLE.bytes) return c.json({ error: 'This spreadsheet is too large to show here; save it and open it.' }, 413);
  try {
    const raw =
      ext === '.xlsx'
        ? // Numbers as the file shows them ("AED 45,000", "15/12/2026"), as a person reads them in Excel (#641).
          (await readWorkbook(fs.readFileSync(p), { maxRows: TABLE.rows + 1, shown: true })).sheets
        : [{ name: a.name, rows: parseCsvRows(fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, ''), ext === '.tsv' ? '\t' : ',') }];
    let more = raw.length > TABLE.sheets;
    const sheets = raw.slice(0, TABLE.sheets).map((sh) => {
      const width = Math.max(0, ...sh.rows.map((r) => r.length));
      if (sh.rows.length > TABLE.rows || width > TABLE.cols) more = true;
      const rows = sh.rows.slice(0, TABLE.rows).map((r) => {
        const row = r.slice(0, TABLE.cols).map((x) => String(x ?? '').slice(0, 500));
        while (row.length < Math.min(width, TABLE.cols)) row.push('');
        return row;
      });
      return { name: sh.name, rows, rtl: isArabicText(rows.slice(0, 30).flat().join(' ')) };
    });
    return c.json({ sheets, more });
  } catch (e) {
    return c.json({ error: `This spreadsheet could not be read. ${plainError(e, 'It may be damaged or protected.', 'spreadsheet')}` }, 422);
  }
});

router.patch('/:id', async (c) => {
  const u = c.get('user');
  const a = S.attachmentFor(u, c.req.param('id'), { read: false });
  if (!a || a.user_id !== u.id) return missing(c);
  const b = await c.req.json().catch(() => ({}));
  if (!(DATA_CLASSES as string[]).includes(b.classification)) return c.json({ error: `classification must be one of ${DATA_CLASSES.join(', ')}` }, 400);
  try {
    return c.json({ attachment: S.attachmentBrief(await S.setAttachmentClass(u, a, b.classification as DataClass, b.reason)) });
  } catch (e) {
    return fail(c, e);
  }
});

router.delete('/:id', (c) => {
  const u = c.get('user');
  const a = S.attachmentFor(u, c.req.param('id'), { read: false });
  if (!a) return missing(c);
  try {
    S.removeAttachment(u, a);
    return c.json({ ok: true });
  } catch (e) {
    return fail(c, e);
  }
});

/** Files an attachment into the Library so others can find it (with the access the person chooses). */
router.post('/:id/to-library', async (c) => {
  const u = c.get('user');
  const a = S.attachmentFor(u, c.req.param('id'), { read: false });
  if (!a || a.user_id !== u.id) return missing(c);
  if (a.kind === 'library') return c.json({ error: 'This is already in the Library.' }, 400);
  if (!canUpload(u)) return c.json({ error: 'Your role cannot add documents to the library.' }, 403);
  const src = S.fileOf(a);
  if (!src || !fs.existsSync(src)) return c.json({ error: 'The original file is missing.' }, 410);
  const b = await c.req.json().catch(() => ({}));
  // Something above Internal is filed for the person alone unless they choose everyone; it keeps its class.
  const access = b.access === 'me' || b.access === 'all' ? b.access : classRank((a.classification as DataClass) || 'internal') > classRank('internal') ? 'me' : 'all';
  const acl = access === 'me' ? [`user:${u.id}`] : ['all'];
  // The file's own language, not the person's: an English workbook filed by an Arabic speaker stays English.
  const sample = S.partsOf(u, a).slice(0, 5).map((p) => p.text).join(' ').slice(0, 4000);
  const lang = b.lang === 'ar' || b.lang === 'en' ? b.lang : sample.trim() ? (isArabicText(sample) ? 'ar' : 'en') : u.locale === 'ar' ? 'ar' : 'en';
  try {
    const doc = await fileIntoLibrary(u, {
      src,
      fileName: a.kind === 'file' ? a.name : `${a.name}${a.ext || ''}`,
      title: String(b.title || a.title || a.name.replace(/\.[a-z0-9]{2,5}$/i, '')).trim().slice(0, 160),
      collection: String(b.collection || (a.kind === 'link' ? 'Guides' : a.doc_kind === 'image' ? 'Images' : 'Guides')),
      lang,
      classification: a.classification as DataClass,
      acl,
      meta: a.final_url ? { source: { url: a.url, finalUrl: a.final_url, fetchedAt: a.meta?.fetchedAt, contentType: a.meta?.contentType } } : { source: { attachment: a.id } },
      how: a.kind === 'link' ? `from the link ${a.meta?.host || a.final_url}` : 'from a chat attachment',
    });
    return c.json({ document: docSummary(doc) });
  } catch (e) {
    return c.json({ error: `The file could not be added. ${plainError(e, 'Try again.', 'attachment')}` }, 422);
  }
});
