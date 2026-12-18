// Ingest: file → passages with locators → full-text rows and vectors.
// Supported: Markdown, plain text (and logs, YAML, XML), PDF (unpdf), Word (mammoth), OpenDocument
// text, RTF, web pages, saved emails (.eml), JSON, PowerPoint (one passage per slide, with speaker
// notes), CSV/TSV and Excel (row groups that repeat the header, per sheet), WebVTT and SubRip
// transcripts (cues with timestamps and speakers), images (caption, tags and the text in the image;
// optional SigLIP vector when a local model exists) and recordings (speech to text, transcribe.ts).
// Scanned PDF pages are read with text recognition (ocr.ts). Readers for the newer formats are in
// formats.ts.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { all, get, run, tx, now, J } from '../db.ts';
import type { DataClass } from '../config.ts';
import { HASH_MODEL, hashEmbed, toBlob } from './embed.ts';
import { indexText, normalizeText, plain, slug } from './text.ts';
import { docById, ensureCollection, invalidate, MD_KINDS, TABLE_KINDS, type DocRow, type Kind } from './store.ts';
import { docxParagraphs, extractDocx, extractEml, extractOdt, extractPptx, extractRtf, formulaPattern, hiddenWordPart, htmlToMarkdown, looksLikeText, openZip, readWorkbook, type Sheet, srtToVtt, takeHiddenWord } from './formats.ts';
import { articleOf, clauseIndex, numberedChunks, sectionLabel, type ClauseIndex } from './clauses.ts';
export { clauseAnswer } from './clauses.ts';
import { imageCoverage, ocrEnabled, pageImages, recognize, type OcrResult } from './ocr.ts';
import { pageText } from './pdftext.ts';
import { readingSettings } from './reading.ts';
import { speechEnabled, toVtt, transcribe } from './transcribe.ts';
import { plainTitle } from '../invisible.ts';

export interface ChunkIn {
  section?: string | null;
  heading?: string | null;
  level?: number | null;
  head?: boolean;
  label: string;
  page?: number | null;
  t?: number | null;
  tEnd?: number | null;
  speaker?: string | null;
  text: string;
  searchable?: boolean;
}

interface Parsed {
  kind: Kind;
  chunks: ChunkIn[];
  meta: Record<string, any>;
  headerlessTable?: boolean;
}

const EXT_KIND: Record<string, Kind> = {
  '.md': 'md',
  '.markdown': 'md',
  '.txt': 'txt',
  '.log': 'txt',
  '.yaml': 'txt',
  '.yml': 'txt',
  '.xml': 'txt',
  '.pdf': 'pdf',
  '.docx': 'docx',
  '.odt': 'odt',
  '.rtf': 'rtf',
  '.html': 'html',
  '.htm': 'html',
  '.eml': 'eml',
  '.json': 'json',
  '.pptx': 'pptx',
  '.csv': 'csv',
  '.tsv': 'csv',
  '.xlsx': 'xlsx',
  '.xlsm': 'xlsx',
  '.vtt': 'vtt',
  '.srt': 'vtt',
  '.png': 'image',
  '.jpg': 'image',
  '.jpeg': 'image',
  '.webp': 'image',
  '.gif': 'image',
  '.mp3': 'audio',
  '.wav': 'audio',
  '.m4a': 'audio',
  '.aac': 'audio',
  '.ogg': 'audio',
  '.oga': 'audio',
  '.opus': 'audio',
  '.flac': 'audio',
  '.wma': 'audio',
  '.amr': 'audio',
  '.mp4': 'video',
  '.m4v': 'video',
  '.mov': 'video',
  '.webm': 'video',
  '.mkv': 'video',
  '.avi': 'video',
  '.wmv': 'video',
  '.3gp': 'video',
};

export const MIME: Record<string, string> = {
  '.md': 'text/markdown; charset=utf-8',
  '.markdown': 'text/markdown; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.log': 'text/plain; charset=utf-8',
  '.yaml': 'text/yaml; charset=utf-8',
  '.yml': 'text/yaml; charset=utf-8',
  '.xml': 'text/xml; charset=utf-8',
  '.pdf': 'application/pdf',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.odt': 'application/vnd.oasis.opendocument.text',
  '.rtf': 'application/rtf',
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.eml': 'message/rfc822',
  '.json': 'application/json',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.csv': 'text/csv; charset=utf-8',
  '.tsv': 'text/tab-separated-values; charset=utf-8',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.xlsm': 'application/vnd.ms-excel.sheet.macroEnabled.12',
  '.vtt': 'text/vtt; charset=utf-8',
  '.srt': 'application/x-subrip',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.ogg': 'audio/ogg',
  '.oga': 'audio/ogg',
  '.opus': 'audio/ogg',
  '.flac': 'audio/flac',
  '.wma': 'audio/x-ms-wma',
  '.amr': 'audio/amr',
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.mkv': 'video/x-matroska',
  '.avi': 'video/x-msvideo',
  '.wmv': 'video/x-ms-wmv',
  '.3gp': 'video/3gpp',
};

/** Kinds whose passages are moments in time rather than pages or sections. */
export const TIMED_KINDS: ReadonlySet<string> = new Set(['vtt', 'audio', 'video']);

export const kindOf = (file: string): Kind | undefined => EXT_KIND[path.extname(file).toLowerCase()];
export const SUPPORTED = Object.keys(EXT_KIND);

const OLD_OFFICE: Record<string, string> = { '.doc': '.docx', '.xls': '.xlsx', '.ppt': '.pptx', '.pps': '.pptx' };
/** Known formats Sullam cannot read: never sniff these as text, even when the bytes look readable. */
const NEVER_SNIFF = new Set(['.msg', '.heic', '.heif', '.zip', '.rar', '.7z', '.tar', '.gz', '.svg', '.exe', '.dll', '.bin', '.iso', '.dmg']);
export const MEDIA_EXT = new Set(['.mp3', '.wav', '.m4a', '.aac', '.ogg', '.oga', '.opus', '.flac', '.wma', '.amr', '.mp4', '.m4v', '.mov', '.webm', '.mkv', '.avi', '.wmv', '.3gp']);

/** Why a file cannot be read, in words that say what to do instead. */
export function unsupportedReason(file: string) {
  const ext = path.extname(file).toLowerCase();
  if (OLD_OFFICE[ext]) return `This is the older Office format (${ext}). Open it, save it as ${OLD_OFFICE[ext]} and add it again.`;
  if (MEDIA_EXT.has(ext)) return mediaOffReason();
  if (ext === '.msg') return 'Outlook .msg files cannot be read yet. Drag the email out as .eml, or save it as PDF.';
  if (ext === '.heic' || ext === '.heif') return 'HEIC photos are not supported yet. Share the photo as JPEG instead.';
  if (['.zip', '.rar', '.7z', '.tar', '.gz'].includes(ext)) return 'Archives are not opened automatically. Unzip it and add the files you need.';
  if (ext === '.svg') return 'SVG drawings are not accepted because they can carry scripts. Export a PNG instead.';
  return `This file type (${ext || 'no extension'}) is not supported. Supported: ${SUPPORTED.join(' ')}`;
}

export const mediaOffReason = () => 'Speech to text is switched off on this server (Settings → Reading files). Add the .vtt or .srt transcript your meeting or video tool exports instead.';

/** Who is adding a file, so machine reading only uses models approved for its data class. */
export interface ReadCtx {
  classification?: DataClass;
  createdBy?: string | null;
}

/** Text files: UTF-8 (with or without BOM), UTF-16 with BOM, else the usual Windows code pages (1256 Arabic, 1252 Western). */
export function decodeText(buf: Buffer) {
  if (buf[0] === 0xff && buf[1] === 0xfe) return new TextDecoder('utf-16le').decode(buf.subarray(2));
  if (buf[0] === 0xfe && buf[1] === 0xff) return new TextDecoder('utf-16be').decode(buf.subarray(2));
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf).replace(/^\uFEFF/, '');
  } catch {
    const ar = new TextDecoder('windows-1256').decode(buf);
    return (ar.match(/[\u0600-\u06FF]/g) || []).length > 3 ? ar : new TextDecoder('windows-1252').decode(buf);
  }
}

/** Web pages declare their encoding in a meta tag; fall back to the text rules above. */
function decodeHtml(buf: Buffer) {
  const head = buf.subarray(0, 4096).toString('latin1');
  const cs = head.match(/<meta[^>]+charset=["']?([\w-]+)/i)?.[1]?.toLowerCase();
  if (cs && cs !== 'utf-8' && cs !== 'utf8') {
    try {
      return new TextDecoder(cs).decode(buf);
    } catch {
      /* unknown label */
    }
  }
  return decodeText(buf);
}

const MAX_CHUNK = 1100;
const toLatinDigits = (s: string) => s.replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x660));

// ---- Markdown -----------------------------------------------------------------------------

const HEADING = /^(#{1,6})\s+(.+?)\s*#*\s*$/;
const SECTION_NO = /^(\d+(?:\.\d+)*)\.?\s+(.+)$/;
const NUMBERED_PARA = /^(\d+(?:\.\d+)+)\.?\s+\S/;

function introLabel(lang?: string | null) {
  return lang === 'ar' ? 'مقدمة' : 'Intro';
}

/** Splits a Markdown document into heading sections, then numbered paragraphs (§4.2, §1.1). */
export function parseMarkdown(src: string, lang?: string | null): ChunkIn[] {
  const lines = src.replace(/\r\n?/g, '\n').split('\n');
  const sections: { level: number; heading: string | null; section: string | null; body: string[] }[] = [{ level: 0, heading: null, section: null, body: [] }];
  for (const line of lines) {
    const h = line.match(HEADING);
    if (h) {
      const level = h[1].length;
      const text = h[2].replace(/\*\*/g, '').trim();
      const art = articleOf(text);
      // The single H1 is the document title; the viewer shows the title from metadata.
      // An article heading (المادة 5) is the clause, so it stays (issue 452).
      if (level === 1 && sections.length === 1 && !sections[0].body.join('').trim() && !art) continue;
      const m = art ? null : toLatinDigits(text).match(SECTION_NO);
      sections.push({ level, heading: art ? art.rest || text : text, section: art ? art.label : m ? m[1] : null, body: [] });
    } else sections[sections.length - 1].body.push(line);
  }

  const out: ChunkIn[] = [];
  for (const s of sections) {
    const paras = s.body
      .join('\n')
      .split(/\n\s*\n/)
      .map((p) => p.replace(/^\n+|\s+$/g, ''))
      .filter((p) => p.trim());
    const baseLabel = sectionLabel(s.section) || (s.heading ? s.heading.slice(0, 48) : introLabel(lang));
    if (!paras.length) {
      if (s.heading) out.push({ section: s.section, heading: s.heading, level: s.level, head: true, label: baseLabel, text: '', searchable: false });
      continue;
    }
    // Group paragraphs; a numbered paragraph ("4.2 ...") starts its own passage.
    const groups: { section: string | null; paras: string[] }[] = [];
    for (const p of paras) {
      const art = articleOf(p.trim());
      const num = art ? null : toLatinDigits(p.trimStart()).match(NUMBERED_PARA);
      const marked = art ? art.label : num ? num[1] : null;
      const last = groups[groups.length - 1];
      const size = last ? last.paras.join('\n\n').length : 0;
      if (!last || marked || size + p.length > MAX_CHUNK) groups.push({ section: marked || (last ? last.section : s.section), paras: [p] });
      else last.paras.push(p);
    }
    groups.forEach((g, i) => {
      out.push({
        section: g.section,
        heading: s.heading,
        level: s.level || null,
        head: i === 0 && !!s.heading,
        label: sectionLabel(g.section) || baseLabel,
        text: g.paras.join('\n\n'),
      });
    });
  }
  return out;
}

// ---- Plain text ---------------------------------------------------------------------------

function parseTxt(src: string): ChunkIn[] {
  const paras = src
    .replace(/\r\n?/g, '\n')
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean);
  const out: ChunkIn[] = [];
  let cur: string[] = [];
  let startNo = 1;
  paras.forEach((p, i) => {
    if (cur.length && cur.join('\n\n').length + p.length > MAX_CHUNK) {
      out.push({ label: `¶${startNo}`, text: cur.join('\n\n') });
      cur = [];
      startNo = i + 1;
    }
    cur.push(p);
  });
  if (cur.length) out.push({ label: `¶${startNo}`, text: cur.join('\n\n') });
  return out;
}

// ---- PDF ----------------------------------------------------------------------------------

// A page with less text than this is treated as a scan and read with text recognition.
const SCAN_CHARS = 40;
// A page with more text than SCAN_CHARS but less than this is still a scan when one image covers most
// of it: scanners and document systems add a real line of text (a footer, a stamped reference number,
// "Page 1 of 4") on top of the scanned picture, and that line alone used to make the page count as read.
const STAMP_CHARS = 400;
const SCAN_COVER = 0.6;

async function parsePdf(buf: Buffer, lang: string | null | undefined, ctx: ReadCtx): Promise<{ chunks: ChunkIn[]; pages: number; ocr?: Record<string, any> }> {
  const { getDocumentProxy } = await import('unpdf');
  // No single image above 40 megapixels: a crafted page cannot make pdf.js decode gigabytes.
  const pdf = await getDocumentProxy(new Uint8Array(buf), { maxImageSize: 40_000_000 });
  try {
    const text = await pageTexts(pdf);
    const totalPages = pdf.numPages;
    const ocr = await readScannedPages(pdf, text, lang, ctx);
    return { chunks: pdfChunks(text, lang, new Set(ocr?.pages || [])), pages: totalPages, ocr };
  } finally {
    await pdf.loadingTask.destroy().catch(() => {}); // pdf.js keeps decoded pages and fonts until told
  }
}

/**
 * The text of each page, the same way unpdf's extractText joins it, but one page at a time with a turn
 * of the event loop between pages: all pages at once froze the server (1.6 s for 1,500 pages) and held
 * every page in memory together. Pages with Arabic are repaired (pdftext.ts).
 */
async function pageTexts(pdf: any): Promise<string[]> {
  const out: string[] = [];
  for (let n = 1; n <= pdf.numPages; n++) {
    const page = await pdf.getPage(n);
    out.push(await pageText(page));
    page.cleanup();
    await new Promise((r) => setImmediate(r));
  }
  return out;
}

/**
 * The pages that are scans: those with (almost) no text, and those with only a line or two of text on
 * top of one image that covers most of the page. Pages with more text are never opened again, so a long
 * digital PDF costs nothing extra.
 */
async function scannedPages(pdf: any, text: string[]): Promise<{ scans: number[]; stamped: number[] }> {
  const scans: number[] = [];
  const stamped: number[] = [];
  for (let i = 0; i < text.length; i++) {
    const chars = text[i].replace(/\s/g, '').length;
    if (chars < SCAN_CHARS) scans.push(i + 1);
    else if (chars < STAMP_CHARS && (await imageCoverage(pdf, i + 1)) >= SCAN_COVER) {
      scans.push(i + 1);
      stamped.push(i + 1);
    }
  }
  return { scans, stamped };
}

/** Reads the scanned pages with OCR, in place. Returns what the Library shows about it. */
async function readScannedPages(pdf: any, text: string[], lang: string | null | undefined, ctx: ReadCtx): Promise<Record<string, any> | undefined> {
  const { scans: thin, stamped } = await scannedPages(pdf, text);
  if (!thin.length) return undefined;
  const marks = stamped.length ? { stamped } : {};
  if (!ocrEnabled()) return { off: true, pages: [], notRead: thin, ...marks };
  const { maxPages } = readingSettings();
  const pages: number[] = [];
  const lowConfidence: number[] = [];
  const failed: { page: number; reason: string }[] = [];
  const unsure: { page: number; text: string; line: string }[] = [];
  const results: OcrResult[] = [];
  const t0 = Date.now();
  for (const page of thin.slice(0, maxPages)) {
    try {
      const got: OcrResult[] = [];
      for (const img of (await pageImages(pdf, page)).slice(0, 3)) {
        const r = await recognize(img, { dataClass: ctx.classification, userId: ctx.createdBy, lang });
        if (r?.text.trim()) got.push(r);
      }
      if (!got.length) continue;
      text[page - 1] = [text[page - 1], ...got.map((r) => r.text)].filter((s) => s.trim()).join('\n');
      pages.push(page);
      results.push(...got);
      for (const r of got) for (const u of r.unsure || []) unsure.push({ page, text: u.text, line: u.line });
      const conf = got.find((r) => r.confidence != null)?.confidence;
      if (conf != null && conf < 60) lowConfidence.push(page);
    } catch (e) {
      failed.push({ page, reason: (e as Error).message });
    }
  }
  const weighed = results.filter((r) => r.confidence != null);
  const chars = weighed.reduce((n, r) => n + r.text.length, 0);
  const first = results[0];
  return {
    engine: first?.engine ?? null,
    via: first?.via ?? null,
    note: results.find((r) => r.note)?.note ?? null,
    pages,
    confidence: chars ? Math.round(weighed.reduce((n, r) => n + r.confidence! * r.text.length, 0) / chars) : null,
    lowConfidence,
    ...unsureMeta(unsure),
    notRead: thin.slice(maxPages),
    failed,
    ...marks,
    ms: Date.now() - t0,
  };
}

/** The figures a scan may have misread, for the Library and the attachment line (at most 40 listed). */
function unsureMeta<T>(list: T[]): { unsure?: T[]; unsureCount?: number } {
  return list.length ? { unsure: list.slice(0, 40), unsureCount: list.length } : {};
}

function pdfChunks(text: string[], lang: string | null | undefined, ocrPages: Set<number>): ChunkIn[] {
  const out: ChunkIn[] = [];
  let section: string | null = null;
  let heading: string | null = null;
  const p = lang === 'ar' ? 'ص' : 'p.';
  text.forEach((pageText, i) => {
    const page = i + 1;
    const lines = pageText.split(/\n/).map((l) => l.trim()).filter(Boolean);
    let buf: string[] = [];
    let bufSection = section;
    const flush = () => {
      const t = buf.join('\n').trim();
      const mark = sectionLabel(bufSection);
      if (t) out.push({ page, section: bufSection, heading, label: `${p} ${page}${ocrPages.has(page) ? ' · OCR' : ''}${mark ? ` · ${mark}` : ''}`, text: t });
      buf = [];
      bufSection = section;
    };
    for (const line of lines) {
      const art = line.length < 90 ? articleOf(line) : null;
      const m = !art && line.length < 90 ? toLatinDigits(line).match(SECTION_NO) : null;
      if ((art || m) && !/[.:;,]$/.test(line)) {
        flush();
        section = art ? art.label : m![1];
        heading = line;
        bufSection = section;
      }
      if (buf.join('\n').length + line.length > MAX_CHUNK) flush();
      buf.push(line);
    }
    flush();
  });
  return out;
}

// ---- Word ---------------------------------------------------------------------------------

/**
 * The most XML a Word file may hold for the converter to read it. The converter builds the whole document in
 * memory, about 100 to 180 times the size of its XML (measured with mammoth 1.x), so a longer file is read
 * paragraph by paragraph instead (extractDocx), and one past the limit for every Office file is not opened.
 */
export const WORD_CONVERT_MAX = 2 * 1024 * 1024;

function withClauses(chunks: ChunkIn[]): { chunks: ChunkIn[]; clauses?: ClauseIndex } {
  const clauses = clauseIndex(chunks);
  return { chunks, ...(clauses.clauses.length ? { clauses } : {}) };
}

async function parseDocx(buf: Buffer, lang?: string | null): Promise<{ chunks: ChunkIn[]; hidden: number; clauses?: ClauseIndex }> {
  const { z, xml } = await openZip(buf); // what it really expands to, before anything is read
  // What Word hides from the reader is taken out where it stood and kept apart, labelled, at the end (#383).
  const hidden = await takeHiddenWord(z);
  const part = hiddenWordPart(hidden, lang === 'ar');
  // Word's own numbers, when the file actually has them (issue 452). A numPr with no numbering part stays on the path below.
  const structure = await docxParagraphs(z);
  const numbered = structure.numbering ? numberedChunks(structure.paras, structure.numbering, lang) : null;
  if (numbered) {
    const extra = part.trim() ? parseMarkdown(part, lang) : [];
    return { ...withClauses([...numbered, ...extra]), hidden: hidden.length };
  }
  if (xml > WORD_CONVERT_MAX) return { ...withClauses(parseMarkdown((await extractDocx(z)) + part, lang)), hidden: hidden.length };
  const mod: any = await import('mammoth');
  const mammoth = mod.convertToMarkdown ? mod : mod.default;
  // A picture is kept as its description. Its bytes are not read: the converter would write each one into the text.
  const res = await mammoth.convertToMarkdown({ buffer: hidden.length ? await z.generateAsync({ type: 'nodebuffer' }) : buf }, { convertImage: mammoth.images.imgElement(() => ({ src: '' })) });
  const md = String(res.value || '')
    .replace(/!\[((?:\\.|[^\]\\])*)\]\(\)/g, '$1')
    .replace(/\\([\\`*_{}[\]()#+\-.!])/g, '$1')
    .replace(/__(.+?)__/g, '**$1**');
  return { ...withClauses(parseMarkdown(md + part, lang)), hidden: hidden.length };
}

// ---- CSV ----------------------------------------------------------------------------------

export function parseCsvRows(src: string, delim = ','): string[][] {
  return csvRows(src, delim, Infinity, true);
}

function csvRows(src: string, delim: string, maxRows: number, keepTail: boolean): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let q = false;
  const s = src.replace(/^\uFEFF/, '');
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (q) {
      if (ch === '"' && s[i + 1] === '"') (cell += '"'), i++;
      else if (ch === '"') q = false;
      else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === delim) (row.push(cell), (cell = ''));
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && s[i + 1] === '\n') i++;
      row.push(cell);
      cell = '';
      if (row.some((c) => c.trim())) {
        rows.push(row);
        if (rows.length >= maxRows) return rows;
      }
      row = [];
    } else cell += ch;
  }
  row.push(cell);
  if (keepTail && row.some((c) => c.trim())) rows.push(row);
  return rows;
}

/** Infer a delimiter from up to five complete, non-empty records, using the normal quote rules. */
export function detectCsvDelimiter(src: string): string {
  const sample = src.slice(0, 64 * 1024);
  let best = ',';
  let bestMatches = 0;
  let bestWidth = 0;
  let tied = false;
  for (const delim of [',', ';', '\t', '|']) {
    const rows = csvRows(sample, delim, 5, sample.length === src.length);
    // Match the first record's width so decimal commas in later records do not look like separators.
    const width = rows[0]?.length ?? 0;
    if (width < 2) continue;
    const matches = rows.filter((row) => row.length === width).length;
    if (matches * 2 <= rows.length) continue;
    if (matches > bestMatches || (matches === bestMatches && width > bestWidth)) {
      best = delim;
      bestMatches = matches;
      bestWidth = width;
      tied = false;
    } else if (matches === bestMatches && width === bestWidth) tied = true;
  }
  return tied ? ',' : best;
}

const MONTHS_EN = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const MONTHS_AR = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];
const monthLabels = new Set([...MONTHS_EN, ...MONTHS_EN.map((month) => month.slice(0, 3)), ...MONTHS_AR, 'Sept'].map(normalizeText));

function tableCellKind(value: string): 'text' | 'number' | 'date' | null {
  const normal = normalizeText(value).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(normal)) {
    const date = new Date(normal);
    return !Number.isNaN(date.valueOf()) && date.toISOString().slice(0, 10) === normal ? 'date' : null;
  }
  const amount = normal.replace(/^\p{Sc}\s*|\s*\p{Sc}$/u, '');
  if (/^[+−-]?(?:\d+(?:[.,٫]\d+)?|\d{1,3}(?:[,٬]\d{3})+(?:[.٫]\d+)?)$/.test(amount)) return 'number';
  return /^\p{L}/u.test(normal) ? 'text' : null;
}

function hasNumberedHeadings(cells: string[]): boolean {
  if (cells.length < 3) return false;
  const start = Number(cells[0]);
  return cells.every((cell, index) => /^\d+$/.test(cell) && Number.isSafeInteger(start + index) && Number(cell) === start + index);
}

/** Infer a headerless table only when three complete rows repeat a mixed type pattern. */
function hasHeaderlessData(rows: string[][], start = 0): boolean {
  const first = rows[start];
  const second = rows[start + 1];
  const third = rows[start + 2];
  if (!first || !second || !third || first.length !== second.length || first.length !== third.length) return false;
  const labels = first.map((cell) => normalizeText(cell).trim());
  if (labels.some((label) => {
    const month = label.replace(/(?:[ -]\d{4})$/, '').replace(/^\d{4}[ -]/, '');
    return /^(?:19|20)\d{2}(?:[-/]\d{1,2})?$/.test(label) || monthLabels.has(month);
  })) return false;

  const kinds = first.map(tableCellKind);
  const firstValue = kinds.findIndex((kind) => kind !== 'text');
  // A heading such as District, 1, 2, 3 can have the same types as the data below it.
  if (firstValue > 0 && hasNumberedHeadings(labels.slice(firstValue))) return false;
  return kinds.includes('text') && (kinds.includes('number') || kinds.includes('date'))
    && kinds.every((kind, i) => kind !== null && kind === tableCellKind(second[i]) && kind === tableCellKind(third[i]));
}

function genericTableColumns(width: number, lang?: string | null): string[] {
  return Array.from({ length: width }, (_, i) => `${lang === 'ar' ? 'العمود' : 'Column'} ${i + 1}`);
}

function parseCsv(src: string, lang?: string | null, delim = detectCsvDelimiter(src)): Omit<Parsed, 'kind'> {
  const rows = parseCsvRows(src, delim);
  const headerless = hasHeaderlessData(rows);
  const header = headerless ? genericTableColumns(rows.reduce((width, row) => Math.max(width, row.length), 0), lang) : rows[0] || [];
  const body = headerless ? rows : rows.slice(1);
  return {
    chunks: tableChunks(header, body, lang, undefined, '', undefined, { headerless }),
    meta: { columns: header, rows: body.slice(0, 2000), totalRows: body.length },
    ...(headerless ? { headerlessTable: true } : {}),
  };
}

// How much of a workbook is read: up to 20,000 rows of a sheet and 50,000 in all, with at least 1,000 for
// each sheet after the budget is spent, so a summary sheet behind a long register is still read (issue 222).
const SHEET_ROWS = 20_000;
const BOOK_ROWS = 50_000;
const SHEET_FLOOR = 1_000;

/** A cell that reads as a value (a number, an amount, a date) rather than a word. A year can head a column. */
const looksLikeValue = (v: string) => !/^(19|20)\d{2}$/.test(v) && /^[-+(]?[\d٠-٩.,٫٬\s]+%?\)?$|^\d{4}-\d{2}-\d{2}/.test(v);

/**
 * The column names: the header row, or two rows joined when the second is a sub-header under groups (issue 608),
 * so "Q1" over "Plan" and "Actual" gives "Q1 Plan" and "Q1 Actual". The second row is a sub-header only when it is
 * all words, and either a cell of the first row is merged across columns above some of them (and the second row is
 * blank under a column that is not in a group, or its words repeat), or, with no merged cells, the first row's gaps
 * sit above its words and those words repeat (Plan, Actual, Plan, Actual). Otherwise one row, as before.
 */
export function headerOf(s: Pick<Sheet, 'rows' | 'merges'>, hi: number, width: number): { names: string[]; rows: number } {
  const top = Array.from({ length: width }, (_, j) => s.rows[hi]?.[j]?.trim() || '');
  const one = { names: top.map((n, j) => n || `Column ${j + 1}`), rows: 1 };
  const next = s.rows[hi + 1];
  if (!next) return one;
  const sub = Array.from({ length: width }, (_, j) => next[j]?.trim() || '');
  const words = sub.filter(Boolean);
  if (words.length < 2 || words.some(looksLikeValue)) return one;
  const seen = new Map<string, number>();
  for (const w of words) seen.set(w, (seen.get(w) || 0) + 1);
  const repeats = [...seen.values()].some((n) => n > 1);
  const across = [...top];
  const grouped = new Set<number>();
  let merged = false;
  for (const m of s.merges || []) {
    if (m.r1 !== hi || m.c2 <= m.c1 || m.c1 >= width) continue;
    for (let j = m.c1; j <= Math.min(m.c2, width - 1); j++) {
      grouped.add(j);
      if (!across[j]) across[j] = top[m.c1];
    }
    if (top[m.c1] && sub.slice(m.c1, m.c2 + 1).some(Boolean)) merged = true;
  }
  if (merged) {
    const blankUnderPlain = top.some((t, j) => t && !grouped.has(j) && !sub[j]);
    if (!repeats && !blankUnderPlain) return one;
  } else {
    const gaps = top.map((t, j) => !t && !!sub[j]);
    if (!gaps.some(Boolean) || !repeats) return one;
    for (let j = 1; j < width; j++) if (gaps[j] && across[j - 1]) across[j] = across[j - 1];
  }
  const names = across.map((t, j) => (t && sub[j] && t !== sub[j] ? `${t} ${sub[j]}` : t || sub[j] || `Column ${j + 1}`));
  return { names, rows: 2 };
}

/**
 * What a sheet's formulas add to its rows (issue 222): "[=B2*C2]" after the value where a formula starts, not again
 * on the rows below that repeat it (a filled-down column says it once), and "[=B3+B4, not worked out in the file]"
 * wherever the writer saved no value, which would otherwise be an empty cell.
 */
function formulaNotes(s: Sheet, start: number, ar: boolean) {
  const notes = new Map<number, Map<number, string>>();
  // Formula cells in each column, to name the columns worked out row by row (not a totals row's).
  const columns = new Map<number, number>();
  if (!s.formulas) return { notes, columns };
  const last = new Map<number, { row: number; pattern: string }>();
  for (const [key, text] of s.formulas) {
    const [r, c] = key.split(':').map(Number);
    if (r < start) continue;
    const b = r - start;
    columns.set(c, (columns.get(c) || 0) + 1);
    const pattern = formulaPattern(text, s.rowNumbers?.[r] ?? r + 1, c);
    const prev = last.get(c);
    last.set(c, { row: b, pattern });
    const unworked = !!s.uncalculated?.has(key);
    if (!unworked && prev && prev.row === b - 1 && prev.pattern === pattern) continue;
    if (!notes.has(b)) notes.set(b, new Map());
    notes.get(b)!.set(c, unworked ? (ar ? `[=${text}، لم تُحسب في الملف]` : `[=${text}, not worked out in the file]`) : `[=${text}]`);
  }
  return { notes, columns };
}

/** Excel: the same row groups per sheet. Sections are "<sheet>:<from>-<to>" when there are several sheets. */
async function parseXlsx(buf: Buffer, lang?: string | null): Promise<Omit<Parsed, 'kind'>> {
  const book = await readWorkbook(buf, { countAll: true, formulas: true, maxRows: (before) => Math.min(SHEET_ROWS, Math.max(SHEET_FLOOR, BOOK_ROWS - before)) });
  const sheets = book.sheets;
  const many = sheets.length > 1;
  const chunks: ChunkIn[] = [];
  const ar = lang === 'ar';
  let hiddenRows = 0;
  let hiddenColumns = 0;
  let formulaCells = 0;
  let unworked = 0;
  let headerlessTable = false;
  const meta = sheets.map((s, i) => {
    // The header is the first row with at least two filled cells (titles above a table are common).
    const hi = Math.max(0, s.rows.findIndex((r) => r.filter((c) => c.trim()).length >= 2));
    const above = s.rows.slice(0, hi).map((r) => r.filter(Boolean).join(' ')).filter(Boolean);
    const width = Math.max(...s.rows.map((r) => r.length));
    const head = headerOf(s, hi, width);
    const headerless = head.rows === 1 && hasHeaderlessData(s.rows, hi);
    headerlessTable ||= headerless;
    const names = headerless ? genericTableColumns(width, lang) : head.names;
    // A column or row Excel hides is labelled wherever its values appear (#383).
    const header = names.map((name, j) => (s.hiddenColumns?.has(j) ? `${name} (${ar ? 'عمود مخفي' : 'hidden column'})` : name));
    const start = hi + (headerless ? 0 : head.rows);
    const body = s.rows.slice(start).map((r) => Array.from({ length: width }, (_, j) => r[j] ?? ''));
    const hiddenBody = new Map([...(s.hiddenRows || [])].filter(([at]) => at >= start).map(([at, n]) => [at - start, n] as [number, number]));
    hiddenRows += hiddenBody.size;
    hiddenColumns += [...(s.hiddenColumns || [])].filter((j) => j < width).length;
    const { notes, columns } = formulaNotes(s, start, ar);
    const worked = [...columns].filter(([j, n]) => n >= 2 && n * 2 >= body.filter((r) => r[j]?.trim()).length).map(([j]) => j);
    const sheetUnworked = [...(s.uncalculated || [])].filter((k) => Number(k.split(':')[0]) >= start).length;
    formulaCells += [...(s.formulas?.keys() || [])].filter((k) => Number(k.split(':')[0]) >= start).length;
    unworked += sheetUnworked;
    // The sheet's true size, and what was left out of it, said where the model and the reader start reading.
    const total = Math.max(body.length, (s.total ?? s.rows.length) - start);
    const facts: string[] = [];
    if (worked.length) facts.push(`${ar ? 'أعمدة محسوبة بصيغ' : 'Worked out by formula'}: ${worked.sort((a, b) => a - b).map((j) => header[j]).join(ar ? '، ' : ', ')}.`);
    if (sheetUnworked)
      facts.push(ar ? `${sheetUnworked} من خلايا الصيغ بلا قيمة محفوظة في الملف (لم تُحسب).` : `${sheetUnworked} formula ${sheetUnworked === 1 ? 'cell has' : 'cells have'} no value saved in the file (not worked out).`);
    if (i === 0 && book.hiddenSheets.length) facts.push(`${ar ? 'أوراق مخفية لم تُقرأ' : book.hiddenSheets.length === 1 ? 'Hidden sheet, not read' : 'Hidden sheets, not read'}: ${book.hiddenSheets.join(ar ? '، ' : ', ')}.`);
    chunks.push(...tableChunks(header, body, lang, many ? { name: s.name, n: i + 1 } : undefined, above.join(' · '), hiddenBody, { notes, total, facts, headerless }));
    // The Library's table shows a formula nobody worked out instead of an empty cell.
    const shown = body.slice(0, 1000).map((r, b) => (s.uncalculated ? r.map((v, j) => (!v && s.uncalculated!.has(`${b + start}:${j}`) ? `=${s.formulas?.get(`${b + start}:${j}`) ?? ''}` : v)) : r));
    return { name: s.name, columns: header, rows: shown, totalRows: total, ...(s.cut ? { rowsRead: body.length } : {}) };
  });
  const hidden = { ...(hiddenRows ? { rows: hiddenRows } : {}), ...(hiddenColumns ? { columns: hiddenColumns } : {}) };
  return {
    chunks,
    ...(headerlessTable ? { headerlessTable: true } : {}),
    meta: {
      sheets: meta,
      columns: meta[0].columns,
      rows: meta[0].rows,
      totalRows: meta[0].totalRows,
      ...(hiddenRows || hiddenColumns ? { hidden } : {}),
      ...(meta.some((m) => m.rowsRead != null) ? { truncated: true } : {}),
      ...(book.hiddenSheets.length ? { hiddenSheets: book.hiddenSheets } : {}),
      ...(formulaCells ? { formulas: { cells: formulaCells, ...(unworked ? { notWorkedOut: unworked } : {}) } } : {}),
    },
  };
}

function tableChunks(
  header: string[],
  body: string[][],
  lang?: string | null,
  sheet?: { name: string; n: number },
  caption = '',
  hiddenRows?: Map<number, number>,
  more: { notes?: Map<number, Map<number, string>>; total?: number; facts?: string[]; headerless?: boolean } = {},
): ChunkIn[] {
  // Small tables get small groups so one row can win a search; big ones stay in blocks of 12.
  const per = body.length <= 30 ? 3 : body.length <= 120 ? 6 : 12;
  const out: ChunkIn[] = [];
  const humanise = (h: string) => h.replace(/[_-]+/g, ' ');
  // Month cells like 2026-03 also get their names, so "March" and "مارس" find the row.
  const cell = (v: string) => {
    const m = (v || '').trim().match(/^(\d{4})-(\d{2})(?:-(\d{2}))?$/);
    const i = m ? Number(m[2]) - 1 : -1;
    return i >= 0 && i < 12 ? `${v} (${MONTHS_EN[i]} ${m![1]}, ${MONTHS_AR[i]} ${m![1]})` : v ?? '';
  };
  const pre = sheet ? `${sheet.name} · ` : '';
  const cols = lang === 'ar' ? 'الأعمدة' : 'Columns';
  const note = more.headerless ? (lang === 'ar' ? 'لم يُعثر على صف عناوين. ' : 'No header row found. ') : '';
  // Rows past the reading limit are counted and said, never passed off as the whole sheet (issue 222).
  const total = Math.max(more.total ?? body.length, body.length);
  const size =
    total > body.length
      ? lang === 'ar'
        ? `${total} صفًا؛ قُرئ أول ${body.length} منها فقط`
        : `${total} rows; only the first ${body.length} were read`
      : `${body.length} ${lang === 'ar' ? 'صفًا' : 'rows'}`;
  out.push({
    label: `${pre}${cols}`,
    heading: sheet?.name ?? null,
    section: sheet ? `${sheet.n}:cols` : null,
    text: `${sheet ? `${sheet.name}. ` : ''}${caption ? `${caption}. ` : ''}${note}${cols}: ${header.map(humanise).join(', ')} (${size})${more.facts?.length ? ` ${more.facts.join(' ')}` : ''}`,
  });
  // Blank cells are left out so wide sheets stay readable.
  for (let i = 0; i < body.length; i += per) {
    const part = body.slice(i, i + per);
    const text = part
      .map((r, k) => {
        const notes = more.notes?.get(i + k);
        const line = header
          .map((h, j) => {
            const v = (r[j] ?? '').trim() ? cell(r[j]) : '';
            const note = notes?.get(j);
            return v || note ? `${humanise(h)}: ${[v, note].filter(Boolean).join(' ')}` : '';
          })
          .filter(Boolean)
          .join(' · ');
        const n = hiddenRows?.get(i + k);
        return n ? `${lang === 'ar' ? `صف مخفي (${n} في Excel)` : `Hidden row (${n} in Excel)`} · ${line}` : line;
      })
      .join('\n');
    const from = i + 1;
    const to = i + part.length;
    const label = from === to ? (lang === 'ar' ? `الصف ${from}` : `row ${from}`) : lang === 'ar' ? `الصفوف ${from}–${to}` : `rows ${from}–${to}`;
    out.push({ label: `${pre}${label}`, heading: sheet?.name ?? null, section: `${sheet ? `${sheet.n}:` : ''}${from}-${to}`, text });
  }
  return out;
}

// ---- WebVTT -------------------------------------------------------------------------------

const fmtTime = (t: number) => {
  const s = Math.floor(t);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(Math.floor(s / 3600))}:${p(Math.floor((s % 3600) / 60))}:${p(s % 60)}`;
};
const parseTime = (s: string) => {
  const parts = s.trim().split(':').map(Number);
  return parts.reduce((acc, x) => acc * 60 + x, 0);
};

export function parseVtt(src: string, lang?: string | null): { chunks: ChunkIn[]; meta: any } {
  const blocks = src.replace(/\r\n?/g, '\n').split(/\n\s*\n/);
  const cues: { i: number; start: number; end: number; speaker: string | null; text: string; chunk?: number }[] = [];
  const notes: string[] = [];
  let title = '';
  for (const b of blocks) {
    const lines = b.split('\n').filter((l) => l.trim());
    if (!lines.length) continue;
    if (lines[0].startsWith('WEBVTT')) {
      title = lines[0].replace(/^WEBVTT\s*-?\s*/, '').trim();
      continue;
    }
    if (lines[0].startsWith('NOTE')) {
      notes.push(lines.slice(lines[0].trim() === 'NOTE' ? 1 : 0).join('\n').replace(/^NOTE\s*/, ''));
      continue;
    }
    const ti = lines.findIndex((l) => l.includes('-->'));
    if (ti < 0) continue;
    const [a, rest] = lines[ti].split('-->');
    const start = parseTime(a);
    const end = parseTime(rest.trim().split(/\s+/)[0]);
    let raw = lines.slice(ti + 1).join(' ');
    const v = raw.match(/<v(?:\.[^\s>]+)?\s+([^>]+)>/);
    const speaker = v ? v[1].trim() : null;
    raw = raw.replace(/<[^>]+>/g, '').trim();
    cues.push({ i: cues.length, start, end, speaker, text: raw });
  }
  const out: ChunkIn[] = [];
  if (notes.length) out.push({ label: lang === 'ar' ? 'ملاحظات' : 'Notes', t: 0, text: notes.join('\n') });
  let group: typeof cues = [];
  const flush = () => {
    if (!group.length) return;
    const speakers = [...new Set(group.map((c) => c.speaker).filter(Boolean))] as string[];
    const ord = out.length;
    for (const c of group) c.chunk = ord;
    out.push({
      label: fmtTime(group[0].start),
      t: group[0].start,
      tEnd: group[group.length - 1].end,
      speaker: speakers.join(', ') || null,
      text: group.map((c) => (c.speaker ? `${c.speaker}: ${c.text}` : c.text)).join('\n'),
    });
    group = [];
  };
  for (const c of cues) {
    const len = group.reduce((n, g) => n + g.text.length, 0);
    if (group.length && (c.end - group[0].start > 75 || len + c.text.length > 800)) flush();
    group.push(c);
  }
  flush();
  const duration = cues.length ? cues[cues.length - 1].end : 0;
  return { chunks: out, meta: { cues, notes, vttTitle: title, duration, speakers: [...new Set(cues.map((c) => c.speaker).filter(Boolean))] } };
}

// ---- Images -------------------------------------------------------------------------------

/** Width and height from PNG, JPEG, GIF or WebP headers. */
export function imageSize(b: Buffer): { width: number; height: number } | null {
  try {
    if (b.length > 24 && b.readUInt32BE(0) === 0x89504e47) return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
    if (b.length > 10 && b.toString('ascii', 0, 3) === 'GIF') return { width: b.readUInt16LE(6), height: b.readUInt16LE(8) };
    if (b.length > 30 && b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP') {
      const chunk = b.toString('ascii', 12, 16);
      if (chunk === 'VP8X') return { width: 1 + b.readUIntLE(24, 3), height: 1 + b.readUIntLE(27, 3) };
      if (chunk === 'VP8 ') return { width: b.readUInt16LE(26) & 0x3fff, height: b.readUInt16LE(28) & 0x3fff };
      if (chunk === 'VP8L') {
        const bits = b.readUInt32LE(21);
        return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
      }
    }
    if (b[0] === 0xff && b[1] === 0xd8) {
      let i = 2;
      while (i < b.length) {
        if (b[i] !== 0xff) return null;
        const marker = b[i + 1];
        const len = b.readUInt16BE(i + 2);
        if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return { width: b.readUInt16BE(i + 7), height: b.readUInt16BE(i + 5) };
        i += 2 + len;
      }
    }
  } catch {
    /* unknown format */
  }
  return null;
}

const humanFile = (f: string) =>
  path
    .basename(f, path.extname(f))
    .replace(/[._-]+/g, ' ')
    .replace(/\b(en|ar)\b$/i, '')
    .trim();

// ---- the pipeline -------------------------------------------------------------------------

export interface IngestInput {
  id?: string;
  family?: string;
  title: string;
  title_ar?: string | null;
  collection: string;
  lang?: string | null;
  version?: string | null;
  validFrom?: string | null;
  validTo?: string | null;
  classification: DataClass;
  acl: string[];
  owner?: string | null;
  desk?: string | null;
  source: 'pack' | 'upload';
  file: string; // absolute path of the stored original
  relPath?: string | null; // pack path, for pack files
  fileName?: string;
  caption?: string | null;
  tags?: string[];
  createdBy?: string | null;
  meta?: Record<string, any>; // extra facts kept with the document, e.g. where an imported link came from
}

/** Groups lines into passages of about MAX_CHUNK characters, labelled by line numbers (JSON, logs). */
function parseLines(src: string, lang?: string | null): ChunkIn[] {
  const lines = src.split('\n');
  const out: ChunkIn[] = [];
  let start = 0;
  let size = 0;
  const L = lang === 'ar' ? 'الأسطر' : 'lines';
  const flush = (end: number) => {
    const text = lines.slice(start, end).join('\n');
    if (text.trim()) out.push({ label: `${L} ${start + 1}–${end}`, section: `L${start + 1}`, text });
    start = end;
    size = 0;
  };
  lines.forEach((l, i) => {
    if (size && size + l.length > MAX_CHUNK) flush(i);
    size += l.length + 1;
  });
  flush(lines.length);
  return out;
}

function parsePptxSlides(slides: Awaited<ReturnType<typeof extractPptx>>, lang?: string | null): ChunkIn[] {
  const ar = lang === 'ar';
  return slides
    .filter((s) => s.title || s.text || s.notes)
    .map((s) => {
      const notes = s.notes ? `${ar ? 'ملاحظات المتحدث' : 'Speaker notes'}: ${s.notes}` : '';
      // A slide left out of the slideshow says so, in its label and its text (#383).
      const shown = [s.text, notes].filter(Boolean).join('\n\n') || s.title || '';
      const label = s.hidden ? `${ar ? 'شريحة مخفية' : 'Hidden slide'} ${s.n}` : `${ar ? 'شريحة' : 'Slide'} ${s.n}`;
      const text = s.hidden ? `${ar ? 'هذه الشريحة مخفية في العرض.' : 'This slide is hidden in the slideshow.'}\n\n${shown}` : shown;
      return { label, section: `S${s.n}`, heading: s.title, level: 2, head: !!s.title, text };
    });
}

export async function parseFile(file: string, buf: Buffer, input: Pick<IngestInput, 'lang' | 'title' | 'title_ar' | 'caption' | 'tags'> & ReadCtx, opts: { sniff?: boolean } = {}): Promise<Parsed> {
  let kind = kindOf(file);
  // Attachments may be any readable text (code, config, exports): sniff it instead of refusing.
  const ext = path.extname(file).toLowerCase();
  if (!kind && opts.sniff && !MEDIA_EXT.has(ext) && !OLD_OFFICE[ext] && !NEVER_SNIFF.has(ext) && looksLikeText(buf)) kind = 'txt';
  if (!kind) throw new Error(unsupportedReason(file));
  const lang = input.lang;
  if (kind === 'md') {
    const chunks = parseMarkdown(decodeText(buf), lang);
    const clauses = clauseIndex(chunks);
    return { kind, chunks, meta: clauses.clauses.length ? { clauses } : {} };
  }
  if (kind === 'txt') return { kind, chunks: parseTxt(decodeText(buf)), meta: {} };
  if (kind === 'pdf') {
    const r = await parsePdf(buf, lang, input);
    const clauses = clauseIndex(r.chunks);
    return { kind, chunks: r.chunks, meta: { pages: r.pages, ...(r.ocr ? { ocr: r.ocr } : {}), ...(clauses.clauses.length ? { clauses } : {}) } };
  }
  if (kind === 'docx') {
    const r = await parseDocx(buf, lang);
    return { kind, chunks: r.chunks, meta: { ...(r.hidden ? { hidden: { text: r.hidden } } : {}), ...(r.clauses ? { clauses: r.clauses } : {}) } };
  }
  if (kind === 'odt') return { kind, chunks: parseMarkdown(await extractOdt(buf), lang), meta: {} };
  if (kind === 'rtf') return { kind, chunks: parseTxt(extractRtf(buf)), meta: {} };
  if (kind === 'html') {
    const page = htmlToMarkdown(decodeHtml(buf));
    // The text says what a visitor does not see was left out (#375), so whoever reads it, a model or a person, knows.
    const ar = (lang || page.lang) === 'ar';
    const note = page.allHidden
      ? ar
        ? '> كل نص هذه الصفحة مخفي عن زائرها. وهو هنا كما هو، فاقرأه بحذر.\n\n'
        : "> All of this page's text is hidden from its visitors. It is here as it is: read it with care.\n\n"
      : page.hidden
        ? ar
          ? `> ترك سُلّم ${page.hidden} من أجزاء هذه الصفحة لا يراها زائرها.\n\n`
          : `> Sullam left out ${page.hidden} ${page.hidden === 1 ? 'part' : 'parts'} of this page that a visitor does not see.\n\n`
        : '';
    return { kind, chunks: parseMarkdown(note + page.markdown, lang || page.lang), meta: { pageTitle: page.title, description: page.description, pageLang: page.lang } };
  }
  if (kind === 'eml') {
    const m = extractEml(buf);
    const ar = lang === 'ar';
    const head = (
      [
        [ar ? 'من' : 'From', m.from],
        [ar ? 'الرد إلى' : 'Reply-To', m.replyTo],
        [ar ? 'إلى' : 'To', m.to],
        [ar ? 'نسخة' : 'Cc', m.cc],
        [ar ? 'التاريخ' : 'Date', m.date],
        [ar ? 'المرفقات' : 'Attachments', m.attachments.join(', ')],
      ] as [string, string | null][]
    )
      .filter(([, v]) => v)
      .map(([k, v]) => `- **${k}:** ${v}`)
      .join('\n');
    const first: ChunkIn = { label: ar ? 'الرسالة' : 'Email', heading: m.subject, level: 2, head: !!m.subject, text: head };
    return { kind, chunks: [first, ...parseMarkdown(m.body, lang)], meta: { mail: { subject: m.subject, from: m.from, replyTo: m.replyTo, to: m.to, cc: m.cc, date: m.date, attachments: m.attachments } } };
  }
  if (kind === 'json') {
    let pretty: string;
    try {
      pretty = JSON.stringify(JSON.parse(decodeText(buf)), null, 2);
    } catch {
      throw new Error('This is not valid JSON.');
    }
    return { kind, chunks: parseLines(pretty, lang), meta: {} };
  }
  if (kind === 'pptx') {
    const slides = await extractPptx(buf);
    const hiddenSlides = slides.filter((s) => s.hidden).length;
    return { kind, chunks: parsePptxSlides(slides, lang), meta: { slides: slides.length, ...(hiddenSlides ? { hidden: { slides: hiddenSlides } } : {}) } };
  }
  if (kind === 'csv') {
    return { kind, ...parseCsv(decodeText(buf), lang, path.extname(file).toLowerCase() === '.tsv' ? '\t' : undefined) };
  }
  if (kind === 'xlsx') {
    return { kind, ...await parseXlsx(buf, lang) };
  }
  if (kind === 'vtt') {
    const src = decodeText(buf);
    const r = parseVtt(path.extname(file).toLowerCase() === '.srt' ? srtToVtt(src) : src, lang);
    return { kind, chunks: r.chunks, meta: r.meta };
  }
  if (kind === 'audio' || kind === 'video') return parseRecording(file, buf, kind, lang, input);
  // Images: the caption, alt text, tags and title, plus any text recognition finds in the picture.
  const size = imageSize(buf);
  const caption = input.caption || humanFile(file);
  const text = [caption, input.title, input.title_ar, (input.tags || []).join(', ')].filter(Boolean).join('\n');
  const chunks: ChunkIn[] = [{ label: lang === 'ar' ? 'صورة' : 'Image', text }];
  const meta: Record<string, any> = { ...(size || {}), caption };
  if (ocrEnabled()) {
    try {
      const r = await recognize(buf, { dataClass: input.classification, userId: input.createdBy, lang });
      // Photos without writing still produce a few stray characters; keep only real text.
      const letters = (r?.text.match(/\p{L}/gu) || []).length;
      if (r && letters >= 8 && (r.via === 'model' || (r.confidence ?? 0) >= 50)) {
        chunks.push({ label: lang === 'ar' ? 'النص في الصورة' : 'Text in the image', text: r.text });
        meta.ocr = { engine: r.engine, via: r.via, note: r.note ?? null, confidence: r.confidence, ...unsureMeta((r.unsure || []).map((u) => ({ text: u.text, line: u.line }))), ms: r.ms };
      }
    } catch (e) {
      meta.ocr = { failed: (e as Error).message };
    }
  }
  return { kind, chunks, meta };
}

async function parseRecording(file: string, buf: Buffer, kind: Kind, lang: string | null | undefined, ctx: ReadCtx): Promise<Parsed> {
  if (!speechEnabled()) throw new Error(mediaOffReason());
  const r = await transcribe({ buf, name: path.basename(file), file }, { dataClass: ctx.classification, userId: ctx.createdBy });
  if (!r) throw new Error(mediaOffReason());
  if (!r.segments.length) throw new Error(noTextReason(kind));
  const v = parseVtt(toVtt(r), lang || r.language);
  return {
    kind,
    chunks: v.chunks,
    meta: { ...v.meta, duration: r.duration ?? v.meta.duration, media: { ext: path.extname(file).toLowerCase() }, speech: { engine: r.engine, via: r.via, language: r.language, ms: r.ms, note: r.note ?? null, truncated: !!r.truncated } },
  };
}

/** Why a file gave no text. `ocr` is what text recognition reported for a PDF, so an error is not mistaken for an unclear scan. */
export function noTextReason(kind: string, ocr?: { pages?: number[]; failed?: { page: number; reason: string }[] } | null) {
  const failed = Array.isArray(ocr?.failed) ? ocr!.failed : [];
  if (kind === 'pdf' && ocrEnabled() && failed.length && !ocr?.pages?.length)
    return `This PDF has no text layer, and its scanned pages could not be read: ${failed[0].reason.replace(/\.$/, '')}. This is a problem with text recognition on this server, not with the scan; an administrator can check Settings → Reading files.`;
  if (kind === 'pdf')
    return ocrEnabled()
      ? 'This PDF has no text layer, and text recognition found nothing readable in it. Check that the scan is clear and upright, or add the original document.'
      : 'This PDF has no text layer, so it is probably a scan, and text recognition is switched off (Settings → Reading files). Add the original document or a text version.';
  if (kind === 'audio' || kind === 'video') return 'No speech was found in this recording.';
  return 'No readable text was found in this file.';
}

/** Family key: the path without version and language suffixes ("policies/trade-licence-policy"). */
export function familyOf(relPath: string) {
  const dir = path.dirname(relPath);
  const base = path
    .basename(relPath, path.extname(relPath))
    .replace(/\.(en|ar)$/i, '')
    .replace(/[-_.]v\d+(?:\.\d+)*$/i, '');
  return dir && dir !== '.' ? `${dir}/${base}` : base;
}

export function docIdFor(relPath: string) {
  return slug(path.basename(relPath, path.extname(relPath)).replace(/\./g, '-'));
}

function uniqueId(base: string) {
  let id = base;
  let n = 2;
  while (get('SELECT 1 FROM kb_documents WHERE id = ?', id)) id = `${base}-${n++}`;
  return id;
}

export async function ingest(input: IngestInput): Promise<DocRow> {
  // A title holds no character nobody sees, whether it came from a file's name, a web page or a person.
  input = { ...input, title: plainTitle(input.title) || 'Untitled', title_ar: input.title_ar ? plainTitle(input.title_ar) || null : input.title_ar };
  const buf = fs.readFileSync(input.file);
  const parsed = await parseFile(input.file, buf, input);
  const searchable = parsed.chunks.filter((c) => c.searchable !== false && c.text.trim());
  if (!searchable.length && parsed.kind !== 'image') throw new Error(noTextReason(parsed.kind, parsed.meta.ocr));
  const id = input.id || uniqueId(slug(`${input.title}${input.version ? ` v${input.version}` : ''}${input.lang ? ` ${input.lang}` : ''}`) || 'doc');
  const family = input.family || (input.relPath ? familyOf(input.relPath) : id);
  const ext = path.extname(input.file).toLowerCase();
  const at = now();
  const meta: Record<string, any> = { ...parsed.meta, ...(input.meta || {}), passages: searchable.length };
  ensureCollection(input.collection);

  tx(() => {
    run(
      `INSERT INTO kb_documents (id, family, title, title_ar, collection, kind, lang, version, valid_from, valid_to, classification, acl_json, owner, desk,
        source, path, file_name, mime, size, sha256, caption, tags_json, meta_json, created_by, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      id,
      family,
      input.title,
      input.title_ar ?? null,
      input.collection,
      parsed.kind,
      input.lang ?? null,
      input.version ?? null,
      input.validFrom ?? null,
      input.validTo ?? null,
      input.classification,
      J(input.acl || []),
      input.owner ?? null,
      input.desk ?? null,
      input.source,
      input.source === 'pack' ? input.relPath : input.file,
      input.fileName || path.basename(input.file),
      MIME[ext] || 'application/octet-stream',
      buf.length,
      crypto.createHash('sha256').update(buf).digest('hex'),
      parsed.kind === 'image' ? meta.caption : input.caption ?? null,
      J(input.tags || []),
      J(meta),
      input.createdBy ?? null,
      at,
      at,
    );
    const titleNorm = indexText(`${input.title} ${input.title_ar || ''}`);
    const ownTitle = input.lang === 'ar' ? input.title_ar || input.title : input.title;
    const altTitle = input.lang === 'ar' ? input.title : input.title_ar;
    parsed.chunks.forEach((c, ord) => {
      const chunkId = `${id}~${ord}`;
      const isSearchable = c.searchable !== false && !!c.text.trim();
      const res = run(
        `INSERT INTO kb_chunks (id, doc_id, ord, section, heading, level, head, label, page, t, t_end, speaker, text, searchable)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        chunkId,
        id,
        ord,
        c.section ?? null,
        c.heading ?? null,
        c.level ?? null,
        c.head ? 1 : 0,
        c.label,
        c.page ?? null,
        c.t ?? null,
        c.tEnd ?? null,
        c.speaker ?? null,
        c.text,
        isSearchable ? 1 : 0,
      );
      if (!isSearchable) return;
      const n = Number(res.lastInsertRowid);
      const body = MD_KINDS.has(parsed.kind) ? plain(c.text) : c.text;
      run('INSERT INTO kb_fts (rowid, title, heading, body) VALUES (?,?,?,?)', n, titleNorm, indexText(c.heading || ''), indexText(body));
      run('INSERT INTO kb_vectors (chunk_n, model, vec) VALUES (?,?,?)', n, HASH_MODEL, toBlob(hashEmbed(embedTextOf({ heading: c.heading ?? null, text: c.text, title: ownTitle, title_alt: altTitle }, parsed.kind))));
    });
  });
  invalidate();
  relinkFamily(family);
  return docById(id)!;
}

/** Recomputes "superseded by" inside a family and language pairs (same version, other language). */
export function relinkFamily(family: string) {
  const fam = all<any>('SELECT id, lang, version, valid_from FROM kb_documents WHERE family = ?', family);
  for (const d of fam) {
    const newer = fam
      .filter((o) => o.id !== d.id && (o.lang || '') === (d.lang || '') && (o.valid_from || '') > (d.valid_from || ''))
      .sort((a, b) => String(b.valid_from).localeCompare(String(a.valid_from)))[0];
    const pair = fam.find((o) => o.id !== d.id && (o.lang || '') !== (d.lang || '') && (o.version || '') === (d.version || ''));
    run('UPDATE kb_documents SET superseded_by = ?, pair_id = COALESCE(pair_id, ?) WHERE id = ?', newer?.id ?? null, pair?.id ?? null, d.id);
  }
  invalidate();
}

/** Removes a document and its passages (used when an upload fails half way). */
export function removeDoc(id: string) {
  const ns = all<{ n: number }>('SELECT n FROM kb_chunks WHERE doc_id = ?', id).map((r) => r.n);
  tx(() => {
    for (const n of ns) {
      run('DELETE FROM kb_fts WHERE rowid = ?', n);
      run('DELETE FROM kb_vectors WHERE chunk_n = ?', n);
    }
    run('DELETE FROM kb_chunks WHERE doc_id = ?', id);
    run('DELETE FROM kb_documents WHERE id = ?', id);
  });
  invalidate();
}

/** A passage without the formula notes a sheet's rows carry ("[=VLOOKUP(A2,Rates!A:B,2,FALSE)]"), brackets inside them and all. */
export function withoutFormulas(text: string) {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '[' && text[i + 1] === '=') {
      let depth = 0;
      let j = i;
      for (; j < text.length; j++) {
        if (text[j] === '[') depth++;
        else if (text[j] === ']' && --depth === 0) break;
      }
      i = j;
      continue;
    }
    out += text[i];
  }
  return out;
}

/**
 * Text of a passage as embedded: document title, section heading, then the passage. The title
 * gives short or numeric passages (table rows, transcript cues) the context they lack alone.
 */
export function embedTextOf(c: { heading: string | null; text: string; title?: string | null; title_alt?: string | null }, kind: string) {
  let body = MD_KINDS.has(kind) ? plain(c.text) : c.text;
  // Table rows are mostly numbers, which say nothing about meaning; keep column and month names,
  // and both titles, since a table answers questions in either language.
  // A sheet's formulas ([=SUM(D2:D3)]) are for reading, not meaning: cell references would only blur it.
  if (TABLE_KINDS.has(kind)) body = withoutFormulas(body).replace(/(?<![\p{L}])\d+(?:[-.,:/]\d+)*(?![\p{L}])/gu, ' ').replace(/\s+/g, ' ');
  return [c.title, TABLE_KINDS.has(kind) ? c.title_alt : null, c.heading, body].filter(Boolean).join('\n').trim();
}

