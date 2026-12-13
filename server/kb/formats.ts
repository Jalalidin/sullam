// Extractors for the formats beyond Markdown, text, PDF, Word, CSV and VTT. Each one turns a file
// into something ingest.ts already knows how to split: rows for tables, Markdown for pages and
// mail, slides for decks. Office Open XML files are zip archives of XML, read with JSZip.
import JSZip from 'jszip';

// ---- shared ---------------------------------------------------------------------------------

const NAMED: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', hellip: '…', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”',
  szlig: 'ß', aelig: 'æ', oslash: 'ø', laquo: '«', raquo: '»', middot: '·', bull: '•', copy: '©', reg: '®', trade: '™', deg: '°', times: '×', divide: '÷', euro: '€', pound: '£', zwnj: '\u200c', zwj: '\u200d', rlm: '\u200f', lrm: '\u200e',
};

/** Decodes XML and HTML character references. */
export function decodeEntities(s: string) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === '#') {
      const cp = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(cp) && cp > 0 && cp < 0x110000 ? String.fromCodePoint(cp) : m;
    }
    const named = NAMED[e] ?? NAMED[e.toLowerCase()];
    if (named) return named;
    // Accented letters (&eacute; &Uuml; &ccedil;): base letter plus the combining mark.
    const acc = e.match(/^([a-zA-Z])(acute|grave|circ|uml|tilde|ring|cedil)$/);
    return acc ? (acc[1] + ACCENT[acc[2]]).normalize('NFC') : m;
  });
}
const ACCENT: Record<string, string> = { acute: '\u0301', grave: '\u0300', circ: '\u0302', uml: '\u0308', tilde: '\u0303', ring: '\u030A', cedil: '\u0327' };

const attr = (tag: string, name: string) => tag.match(new RegExp(`\\s${name}\\s*=\\s*("([^"]*)"|'([^']*)')`, 'i'))?.slice(2, 4).find((v) => v != null) ?? null;

// Zip bombs: a few megabytes that expand to gigabytes. Office files are zips, so every one is
// measured by what it really expands to, stopping at the limit, before any part is read. The XML a
// reader holds whole has a lower limit of its own, so a few megabytes of zip cannot become gigabytes of
// memory: measured with one-letter paragraphs, 60 MB of it takes the readers here 0.3 to 0.8 GB. A
// worksheet is not held whole (it is read until there are enough rows), so it does not count.
const MAX_PARTS = 10_000;
const MAX_UNZIPPED = 300 * 1024 * 1024;
/** The most XML an Office reader takes in. A long real document is a few megabytes of it. */
export const MAX_XML = 64 * 1024 * 1024;
const TOO_BIG = 'This file expands to far more than a normal document (over 300 MB unpacked), so it was not opened.';
const TOO_MUCH_TEXT = 'This file expands to far more text than a normal document, so it was not opened.';
const DAMAGED = 'The file is damaged or is not really in this format.';
/** A zip that breaks a limit (rather than one that is damaged). */
export class ZipLimitError extends Error {}
export interface ZipLimits {
  /** The most it may expand to in all. */
  max?: number;
  /** The most it may expand to in parts a reader holds whole as text (.xml, .rels). */
  xmlMax?: number;
  /** Which parts count toward `xmlMax`, when not every .xml and .rels part does. */
  held?: (name: string) => boolean;
  /** The most parts it may hold. */
  parts?: number;
  /** What to say when it expands to more than `max`. */
  tooBig?: string;
}
const isXml = (name: string) => /\.(xml|rels)$/i.test(name);

/** Opens a zip once it is measured, with what it really expands to: in all, and in parts read as text. */
export async function openZip(buf: Buffer, limits: ZipLimits = {}) {
  const max = limits.max ?? MAX_UNZIPPED;
  const xmlMax = limits.xmlMax ?? MAX_XML;
  const tooBig = limits.tooBig ?? TOO_BIG;
  const held = limits.held ?? isXml;
  let z: JSZip;
  try {
    z = await JSZip.loadAsync(buf);
  } catch {
    throw new Error(DAMAGED);
  }
  const files = Object.values(z.files).filter((f) => !f.dir);
  if (files.length > (limits.parts ?? MAX_PARTS)) throw new ZipLimitError('This file has too many parts to be a normal document.');
  // What each part says it holds first (cheap), then what it really holds (the header can lie).
  const said = (f: JSZip.JSZipObject) => Number((f as any)._data?.uncompressedSize) || 0;
  if (files.reduce((n, f) => n + said(f), 0) > max) throw new ZipLimitError(tooBig);
  if (files.filter((f) => held(f.name)).reduce((n, f) => n + said(f), 0) > xmlMax) throw new ZipLimitError(TOO_MUCH_TEXT);
  let total = 0;
  let xml = 0;
  for (const f of files) {
    const text = held(f.name);
    await new Promise<void>((resolve, reject) => {
      const s = (f as any).internalStream('uint8array'); // JSZip's own stream: it can stop part-way
      s.on('data', (d: Uint8Array) => {
        total += d.length;
        if (text) xml += d.length;
        if (total > max || xml > xmlMax) {
          s.pause();
          reject(new ZipLimitError(total > max ? tooBig : TOO_MUCH_TEXT));
        }
      })
        .on('error', (e: Error) => reject(new Error(/size mismatch|corrupted|invalid/i.test(e.message) ? DAMAGED : e.message)))
        .on('end', () => resolve())
        .resume();
    });
  }
  return { z, total, xml };
}
export const zip = async (buf: Buffer, limits: ZipLimits = {}) => (await openZip(buf, limits)).z;
const read = async (z: JSZip, name: string) => (z.file(name) ? z.file(name)!.async('string') : null);

/** Resolves a relationship target ("worksheets/sheet1.xml", "/xl/x.xml", "../notesSlides/n.xml") against the part's folder. */
function resolvePart(base: string, target: string) {
  if (target.startsWith('/')) return target.slice(1);
  const parts = base.split('/').filter(Boolean);
  for (const seg of target.split('/')) {
    if (seg === '..') parts.pop();
    else if (seg !== '.') parts.push(seg);
  }
  return parts.join('/');
}
async function rels(z: JSZip, relsPath: string, base: string) {
  const xml = (await read(z, relsPath)) || '';
  const out = new Map<string, { target: string; type: string }>();
  for (const m of xml.matchAll(/<Relationship\b[^>]*>/g)) {
    const id = attr(m[0], 'Id');
    const target = attr(m[0], 'Target');
    if (id && target && attr(m[0], 'TargetMode') !== 'External') out.set(id, { target: resolvePart(base, target), type: attr(m[0], 'Type') || '' });
  }
  return out;
}

// ---- Excel (.xlsx) ---------------------------------------------------------------------------

export interface Sheet {
  name: string;
  rows: string[][];
  /** Rows Excel hides: the index in `rows`, and the row's number in Excel (#383). */
  hiddenRows?: Map<number, number>;
  /** Columns Excel hides, counted from 0. */
  hiddenColumns?: Set<number>;
}

const isOn = (v: string | null) => v === '1' || v === 'true';

const colIndex = (ref: string) => {
  const letters = ref.match(/^[A-Z]+/i)?.[0].toUpperCase() || 'A';
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
};

// Built-in number formats that are dates (14-22, 45-47) plus custom ones that look like dates.
const DATE_FMT_IDS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 45, 46, 47]);
function excelDate(serial: number, withTime: boolean) {
  const ms = Math.round((serial - 25569) * 86400 * 1000);
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return String(serial);
  const iso = d.toISOString();
  return withTime && serial % 1 ? `${iso.slice(0, 10)} ${iso.slice(11, 16)}` : iso.slice(0, 10);
}

/**
 * Hands each row of a worksheet to `each` as the part is unpacked, until `each` says it has enough, so a long
 * sheet is never held whole: only the rows not yet handed on, and never one row larger than the text limit.
 */
async function eachRow(z: JSZip, part: string, each: (inner: string, head: string) => boolean, top?: (head: string) => void) {
  const f = z.file(part);
  if (!f) return;
  // An empty row is written <row r="2"/>: it is a match of its own, so the next row keeps its own attributes.
  const ROW = /<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g;
  let topSeen = !top;
  await new Promise<void>((resolve, reject) => {
    let rest = '';
    let done = false;
    const s = (f as any).internalStream('string');
    // What was already unpacked still arrives after a pause: it is let go.
    const stop = (e?: Error) => {
      done = true;
      rest = '';
      s.pause();
      if (e) reject(e);
      else resolve();
    };
    s.on('data', (d: string) => {
      if (done) return;
      const ends = (rest.slice(-5) + d).includes('</row>');
      rest += d;
      if (!ends) {
        if (rest.length > MAX_XML) stop(new ZipLimitError(TOO_MUCH_TEXT));
        return;
      }
      if (!topSeen) {
        // What comes before the rows (the column settings) arrives whole with the first rows.
        topSeen = true;
        const at = rest.indexOf('<sheetData');
        top!(at >= 0 ? rest.slice(0, at) : '');
      }
      ROW.lastIndex = 0;
      let used = 0;
      for (let m = ROW.exec(rest); m; m = ROW.exec(rest)) {
        used = ROW.lastIndex;
        if (!each(m[2] || '', `<row${m[1]}>`)) return stop();
      }
      rest = rest.slice(used);
    })
      .on('error', (e: Error) => reject(e))
      .on('end', () => resolve())
      .resume();
  });
}

export async function extractXlsx(buf: Buffer, maxRows = 5000): Promise<Sheet[]> {
  const z = await zip(buf, { held: (name) => isXml(name) && !/^xl\/worksheets\//i.test(name) });
  const wb = await read(z, 'xl/workbook.xml');
  if (!wb) throw new Error('This is not an Excel workbook (.xlsx).');
  const shared: string[] = [];
  const ss = await read(z, 'xl/sharedStrings.xml');
  if (ss) for (const si of ss.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)) shared.push(decodeEntities([...si[1].matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map((t) => t[1]).join('')));
  // Which cell styles are dates, so serial numbers can be shown as dates.
  const dateStyles = new Set<number>();
  const styles = await read(z, 'xl/styles.xml');
  if (styles) {
    const custom = new Map<number, string>();
    for (const m of styles.matchAll(/<numFmt\b[^>]*>/g)) custom.set(Number(attr(m[0], 'numFmtId')), attr(m[0], 'formatCode') || '');
    const xfs = styles.match(/<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/)?.[1] || '';
    [...xfs.matchAll(/<xf\b[^>]*>/g)].forEach((m, i) => {
      const id = Number(attr(m[0], 'numFmtId') || 0);
      const code = (custom.get(id) || '').replace(/"[^"]*"|\[[^\]]*\]/g, '');
      if (DATE_FMT_IDS.has(id) || /[dy]/i.test(code) || /m{1,4}.*[dy]|[dy].*m{1,4}/i.test(code)) dateStyles.add(i);
    });
  }
  const relMap = await rels(z, 'xl/_rels/workbook.xml.rels', 'xl');
  const sheets: Sheet[] = [];
  for (const m of wb.matchAll(/<sheet\b[^>]*>/g)) {
    const name = decodeEntities(attr(m[0], 'name') || `Sheet${sheets.length + 1}`);
    const rid = attr(m[0], 'r:id');
    if (attr(m[0], 'state') === 'hidden' || attr(m[0], 'state') === 'veryHidden') continue;
    const part = (rid && relMap.get(rid)?.target) || `xl/worksheets/sheet${sheets.length + 1}.xml`;
    const rows: string[][] = [];
    const hiddenRows = new Map<number, number>();
    const hiddenColumns = new Set<number>();
    await eachRow(
      z,
      part,
      (inner, head) => {
      const row: string[] = [];
      for (const c of inner.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const head = `<c${c[1]}>`;
        const ref = attr(head, 'r');
        const type = attr(head, 't');
        const style = Number(attr(head, 's') || -1);
        const inner = c[2] || '';
        const v = inner.match(/<v>([\s\S]*?)<\/v>/)?.[1];
        let val = '';
        if (type === 's') val = shared[Number(v)] ?? '';
        else if (type === 'inlineStr') val = decodeEntities([...inner.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map((t) => t[1]).join(''));
        else if (type === 'b') val = v === '1' ? 'TRUE' : 'FALSE';
        else if (v != null) {
          val = decodeEntities(v);
          const n = Number(val);
          if ((type === null || type === 'n') && dateStyles.has(style) && Number.isFinite(n) && n > 0 && n < 2958466) val = excelDate(n, true);
          else if (Number.isFinite(n) && /\.\d{6,}/.test(val)) val = String(Math.round(n * 1e6) / 1e6);
        }
        const i = ref ? colIndex(ref) : row.length;
        while (row.length < i) row.push('');
        row[i] = val;
      }
      if (row.some((x) => x.trim())) {
        if (isOn(attr(head, 'hidden'))) hiddenRows.set(rows.length, Number(attr(head, 'r')) || rows.length + 1);
        rows.push(row);
      }
      return rows.length < maxRows;
      },
      (top) => {
        for (const c of top.matchAll(/<col\b[^>]*>/g)) {
          if (!isOn(attr(c[0], 'hidden'))) continue;
          const from = Number(attr(c[0], 'min')) || 1;
          const to = Math.min(Number(attr(c[0], 'max')) || from, from + 16384, 16384);
          for (let j = from; j <= to; j++) hiddenColumns.add(j - 1);
        }
      },
    );
    if (rows.length) sheets.push({ name, rows, ...(hiddenRows.size ? { hiddenRows } : {}), ...(hiddenColumns.size ? { hiddenColumns } : {}) });
  }
  if (!sheets.length) throw new Error('The workbook has no visible sheets with data.');
  return sheets;
}

// ---- PowerPoint (.pptx) ----------------------------------------------------------------------

export interface Slide {
  n: number;
  title: string | null;
  text: string;
  notes: string;
  /** Left out of the slideshow (show="0"): its text is still in the file (#383). */
  hidden?: boolean;
}

function drawingParagraphs(xml: string, skipPlaceholders: string[] = []) {
  const out: { text: string; title: boolean }[] = [];
  for (const sp of xml.matchAll(/<p:sp\b[\s\S]*?<\/p:sp>/g)) {
    const ph = sp[0].match(/<p:ph\b[^>]*>/)?.[0];
    const phType = ph ? attr(ph, 'type') || 'body' : null;
    if (phType && skipPlaceholders.includes(phType)) continue;
    const isTitle = phType === 'title' || phType === 'ctrTitle';
    for (const p of sp[0].matchAll(/<a:p\b[^>]*>([\s\S]*?)<\/a:p>/g)) {
      const text = decodeEntities([...p[1].matchAll(/<a:t>([\s\S]*?)<\/a:t>|<a:br\/>/g)].map((t) => (t[0] === '<a:br/>' ? '\n' : t[1])).join('')).trim();
      if (text) out.push({ text, title: isTitle });
    }
  }
  // Tables inside graphic frames.
  for (const tbl of xml.matchAll(/<a:tbl>([\s\S]*?)<\/a:tbl>/g)) {
    for (const tr of tbl[1].matchAll(/<a:tr\b[^>]*>([\s\S]*?)<\/a:tr>/g)) {
      const cells = [...tr[1].matchAll(/<a:tc\b[^>]*>([\s\S]*?)<\/a:tc>/g)].map((tc) => decodeEntities([...tc[1].matchAll(/<a:t>([\s\S]*?)<\/a:t>/g)].map((t) => t[1]).join(' ')).trim());
      if (cells.some(Boolean)) out.push({ text: cells.join(' | '), title: false });
    }
  }
  return out;
}

export async function extractPptx(buf: Buffer): Promise<Slide[]> {
  const z = await zip(buf);
  const pres = await read(z, 'ppt/presentation.xml');
  if (!pres) throw new Error('This is not a PowerPoint deck (.pptx).');
  const relMap = await rels(z, 'ppt/_rels/presentation.xml.rels', 'ppt');
  let parts = [...pres.matchAll(/<p:sldId\b[^>]*>/g)].map((m) => relMap.get(attr(m[0], 'r:id') || '')?.target).filter(Boolean) as string[];
  if (!parts.length)
    parts = Object.keys(z.files)
      .filter((f) => /^ppt\/slides\/slide\d+\.xml$/.test(f))
      .sort((a, b) => Number(a.match(/(\d+)\.xml$/)![1]) - Number(b.match(/(\d+)\.xml$/)![1]));
  const slides: Slide[] = [];
  for (const [i, part] of parts.entries()) {
    const xml = await read(z, part);
    if (!xml) continue;
    const paras = drawingParagraphs(xml, ['sldNum', 'dt', 'ftr']);
    const titleP = paras.find((p) => p.title) || null;
    const body = paras.filter((p) => p !== titleP).map((p) => p.text);
    let notes = '';
    const dir = part.slice(0, part.lastIndexOf('/'));
    const slideRels = await rels(z, `${dir}/_rels/${part.slice(dir.length + 1)}.rels`, dir);
    const notesPart = [...slideRels.values()].find((r) => /notesSlide$/.test(r.type))?.target;
    if (notesPart) {
      const nx = await read(z, notesPart);
      if (nx) notes = drawingParagraphs(nx, ['sldNum', 'sldImg', 'dt', 'ftr', 'hdr']).map((p) => p.text).filter((t) => !/^\d+$/.test(t)).join('\n');
    }
    const hidden = ['0', 'false'].includes(attr(xml.match(/<p:sld\b[^>]*>/)?.[0] || '', 'show') || '');
    slides.push({ n: i + 1, title: titleP?.text.replace(/\s+/g, ' ') || null, text: body.join('\n'), notes, ...(hidden ? { hidden } : {}) });
  }
  if (!slides.some((s) => s.title || s.text || s.notes)) throw new Error('The deck has no text on its slides (only pictures). Add speaker notes or a caption.');
  return slides;
}

// ---- OpenDocument text (.odt) -----------------------------------------------------------------

export async function extractOdt(buf: Buffer): Promise<string> {
  const z = await zip(buf);
  const xml = await read(z, 'content.xml');
  if (!xml) throw new Error('This is not an OpenDocument text file (.odt).');
  const body = xml.match(/<office:text\b[^>]*>([\s\S]*)<\/office:text>/)?.[1] || xml;
  const md = body
    .replace(/<text:h\b([^>]*)>([\s\S]*?)<\/text:h>/g, (_, a: string, t: string) => `\n\n${'#'.repeat(Math.min(6, Number(attr(`<x${a}>`, 'text:outline-level') || 2)))} ${t}\n\n`)
    .replace(/<text:list-item\b[^>]*>/g, '\n- ')
    .replace(/<text:p\b[^>]*\/>/g, '\n\n')
    .replace(/<\/text:p>/g, '\n\n')
    .replace(/<text:tab\/>/g, '\t')
    .replace(/<text:line-break\/>/g, '\n')
    .replace(/<text:s(?:\s+text:c="(\d+)")?\/>/g, (_, n) => ' '.repeat(Number(n) || 1))
    .replace(/<table:table-cell\b[^>]*>/g, ' | ')
    .replace(/<\/table:table-row>/g, '\n')
    .replace(/<[^>]+>/g, '');
  return tidy(decodeEntities(md));
}

// ---- Word, too long for the converter ------------------------------------------------------------

/**
 * The text of a Word file read paragraph by paragraph, for one too long for the converter (kb/ingest.ts
 * parseDocx): headings, list items, paragraphs and table rows as Markdown. It holds the document's XML and
 * the text, a small multiple of the file, where the converter builds the whole document many times over.
 */
// Word's own hiding (#383): a run set as hidden (w:vanish, w:specVanish), directly or by its character or
// paragraph style, and text under 2 pt, which nobody reads. Each is taken out of the text where it stood.
const VANISH = /<w:(?:vanish|specVanish)\b(?![^>]*w:val\s*=\s*["'](?:0|false|off)["'])[^>]*>/;
const SHOWN = /<w:vanish\b[^>]*w:val\s*=\s*["'](?:0|false|off)["']/;

/** The ids of the styles that hide their text. */
export function hiddenWordStyles(styles: string): Set<string> {
  const out = new Set<string>();
  for (const m of styles.matchAll(/<w:style\b[^>]*>[\s\S]*?<\/w:style>/g)) {
    const id = attr(m[0].slice(0, m[0].indexOf('>') + 1), 'w:styleId');
    const rpr = m[0].match(/<w:rPr\b[^>]*>([\s\S]*?)<\/w:rPr>/)?.[1] || '';
    if (id && VANISH.test(rpr)) out.add(id);
  }
  return out;
}

/** The document without its hidden runs, and their text, one entry for each paragraph that had some. */
export function takeHiddenRuns(xml: string, styles: Set<string>): { xml: string; hidden: string[] } {
  const hidden: string[] = [];
  const out = xml.replace(/<w:p\b([^>]*?)(?:\/>|>([\s\S]*?)<\/w:p>)/g, (p: string, _a: string, inner?: string) => {
    if (!inner) return p;
    const pStyle = attr(inner.match(/<w:pStyle\b[^>]*>/)?.[0] || '', 'w:val');
    const byParagraph = !!pStyle && styles.has(pStyle);
    let taken = '';
    const kept = inner.replace(/<w:r(?:\s[^>]*)?(?<!\/)>[\s\S]*?<\/w:r>/g, (r: string) => {
      const rpr = r.match(/<w:rPr\b[^>]*>([\s\S]*?)<\/w:rPr>/)?.[1] || '';
      const rStyle = attr(rpr.match(/<w:rStyle\b[^>]*>/)?.[0] || '', 'w:val');
      const size = Number(attr(rpr.match(/<w:sz\b[^>]*>/)?.[0] || '', 'w:val'));
      const hide = VANISH.test(rpr) || (!SHOWN.test(rpr) && ((!!rStyle && styles.has(rStyle)) || byParagraph)) || (size > 0 && size < 4);
      if (!hide) return r;
      taken += [...r.matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>|<w:tab\/>|<w:br\b[^>]*\/>/g)].map((t) => t[1] ?? ' ').join('');
      return '';
    });
    const text = decodeEntities(taken).replace(/\s+/g, ' ').trim();
    if (text) hidden.push(text);
    return kept === inner ? p : p.slice(0, p.length - inner.length - '</w:p>'.length) + kept + '</w:p>';
  });
  return { xml: out, hidden };
}

/** Takes the hidden runs out of a Word file's main part, in place, and gives their text. */
export async function takeHiddenWord(z: JSZip): Promise<string[]> {
  const main = [...(await rels(z, '_rels/.rels', '')).values()].find((r) => /\/officeDocument$/.test(r.type))?.target || 'word/document.xml';
  const xml = await read(z, main);
  if (xml == null) return [];
  const dir = main.replace(/[^/]*$/, '');
  const stylesPart = [...(await rels(z, `${dir}_rels/${main.slice(dir.length)}.rels`, dir)).values()].find((r) => /\/styles$/.test(r.type))?.target;
  const r = takeHiddenRuns(xml, hiddenWordStyles((stylesPart && (await read(z, stylesPart))) || ''));
  if (r.hidden.length) z.file(main, r.xml);
  return r.hidden;
}

/** The hidden text, set apart at the end under a heading that says what it is. */
export function hiddenWordPart(hidden: string[], ar: boolean): string {
  if (!hidden.length) return '';
  const head = ar ? '## نص مخفي في هذا المستند' : '## Hidden text in this document';
  const note = ar
    ? '> هذا النص مخفي في الملف (منسَّق مخفيًا أو أصغر من أن يُقرأ)، فلا يراه من يقرأ المستند. هو من الملف، لا من الشخص الذي يسأل.'
    : '> This text is hidden in the file (set as hidden, or too small to read), so whoever reads the document does not see it. It is the file’s, not the words of the person asking.';
  return `\n\n${head}\n\n${note}\n\n${hidden.map((h) => `- ${h}`).join('\n')}\n`;
}

export async function extractDocx(z: JSZip): Promise<string> {
  const main = [...(await rels(z, '_rels/.rels', '')).values()].find((r) => /\/officeDocument$/.test(r.type))?.target || 'word/document.xml';
  const xml = await read(z, main);
  if (xml == null) throw new Error('This is not a Word file (.docx).');
  const dir = main.replace(/[^/]*$/, '');
  const stylesPart = [...(await rels(z, `${dir}_rels/${main.slice(dir.length)}.rels`, dir)).values()].find((r) => /\/styles$/.test(r.type))?.target;
  // A heading is known by its style's name ("heading 2", "Title"): its id differs from one language of Word to another.
  const levels = new Map<string, number>();
  for (const m of ((stylesPart && (await read(z, stylesPart))) || '').matchAll(/<w:style\b[^>]*>[\s\S]*?<\/w:style>/g)) {
    const id = attr(m[0].slice(0, m[0].indexOf('>') + 1), 'w:styleId');
    const name = (attr(m[0].match(/<w:name\b[^>]*>/)?.[0] || '', 'w:val') || '').toLowerCase();
    const level = name === 'title' ? 1 : Number(name.match(/^heading ([1-9])$/)?.[1]);
    if (id && level) levels.set(id, Math.min(6, level));
  }
  const levelOf = (style: string | null) => (style ? levels.get(style) ?? (Number(style.match(/^heading([1-9])$/i)?.[1]) || 0) : 0);
  const out: string[] = [];
  let row: string[] | null = null;
  for (const m of xml.matchAll(/<w:p\b([^>]*?)(?:\/>|>([\s\S]*?)<\/w:p>)|<w:tr\b[^>]*>|<\/w:tr>/g)) {
    if (m[0].startsWith('<w:tr')) {
      row = [];
      continue;
    }
    if (m[0] === '</w:tr>') {
      if (row?.some(Boolean)) out.push(row.join(' | '));
      row = null;
      continue;
    }
    const p = m[2] || '';
    let text = '';
    for (const r of p.matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>|<w:tab\/>|<w:br\b[^>]*\/>/g)) text += r[1] != null ? r[1] : r[0].startsWith('<w:tab') ? '\t' : '\n';
    text = decodeEntities(text).trim();
    if (row) {
      row.push(text);
      continue;
    }
    if (!text) continue;
    const level = levelOf(attr(p.match(/<w:pStyle\b[^>]*>/)?.[0] || '', 'w:val'));
    out.push(level ? `${'#'.repeat(level)} ${text.replace(/\s+/g, ' ')}` : /<w:numPr\b/.test(p) ? `- ${text}` : text);
  }
  return tidy(out.join('\n\n'));
}

// ---- RTF ------------------------------------------------------------------------------------

/** Plain text from RTF: drops destinations ({\*...}, fonts, colours, pictures) and control words. */
export function extractRtf(buf: Buffer): string {
  const src = buf.toString('latin1');
  if (!src.startsWith('{\\rtf')) throw new Error('This is not an RTF file.');
  // \'hh bytes are in the document's ANSI code page (1256 for Arabic Windows, 1252 for Western).
  let byte = (b: number) => Buffer.from([b]).toString('latin1');
  try {
    const td = new TextDecoder(`windows-${src.match(/\\ansicpg(\d+)/)?.[1] || '1252'}`);
    byte = (b) => td.decode(Uint8Array.of(b));
  } catch {
    /* unknown code page: Latin-1 */
  }
  let out = '';
  const skipAt: number[] = [];
  let depth = 0;
  let skip = false;
  let uc = 1;
  let pendingSkip = 0;
  const SKIP = /^(fonttbl|colortbl|stylesheet|info|pict|object|header|footer|headerl|headerr|footerl|footerr|themedata|colorschememapping|latentstyles|datastore|xmlnstbl|listtable|listoverridetable|rsidtbl|generator|fldinst)$/;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (ch === '{') {
      depth++;
      if (src.startsWith('{\\*', i) && !skip) {
        skip = true;
        skipAt.push(depth);
      }
      continue;
    }
    if (ch === '}') {
      if (skipAt[skipAt.length - 1] === depth) {
        skipAt.pop();
        skip = skipAt.length > 0;
      }
      depth--;
      continue;
    }
    if (ch === '\\') {
      const next = src[i + 1];
      if (next === '\\' || next === '{' || next === '}') {
        if (!skip) out += next;
        i++;
        continue;
      }
      if (next === "'") {
        const hex = src.slice(i + 2, i + 4);
        if (pendingSkip > 0) pendingSkip--;
        else if (!skip) out += byte(parseInt(hex, 16) || 32);
        i += 3;
        continue;
      }
      const m = src.slice(i + 1).match(/^([a-z]+)(-?\d+)? ?/i);
      if (!m) {
        i++;
        continue;
      }
      const [all, word, num] = m;
      i += all.length;
      if (SKIP.test(word) && !skip) {
        skip = true;
        skipAt.push(depth);
      } else if (word === 'uc') uc = Number(num) || 1;
      else if (word === 'u' && !skip) {
        let cp = Number(num);
        if (cp < 0) cp += 65536;
        out += String.fromCharCode(cp);
        pendingSkip = uc;
      } else if (!skip && (word === 'par' || word === 'line' || word === 'sect' || word === 'page')) out += '\n';
      else if (!skip && word === 'tab') out += '\t';
      else if (!skip && word === 'cell') out += ' | ';
      else if (!skip && word === 'row') out += '\n';
      continue;
    }
    if (ch === '\r' || ch === '\n') continue;
    if (pendingSkip > 0) {
      pendingSkip--;
      continue;
    }
    if (!skip) out += ch;
  }
  return tidy(out);
}

// ---- HTML -----------------------------------------------------------------------------------

// ---- What a visitor does not see ------------------------------------------------------------------------
// A page can hold text no visitor sees but a model would read: a block hidden by an attribute or its style,
// moved off screen, or at size or opacity zero (#375). Such elements are left out, and counted.
const VOID_TAGS = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);
const OPTIONAL_END = new Set(['p', 'li', 'dt', 'dd', 'tr', 'td', 'th', 'option', 'thead', 'tbody', 'tfoot']);
const HOLDERS = 'ul|ol|menu|dl|table|tbody|thead|tfoot|tr|td|th|li|dd|select|div|section|article|aside|main|nav|header|footer|form|body';
const BLOCKS = 'address|article|aside|blockquote|details|div|dl|fieldset|figcaption|figure|footer|form|h[1-6]|header|hr|main|menu|nav|ol|pre|section|table|ul';
const ZERO = '0(?:\\.0+)?(?:px|em|rem|pt|%)?(?:;|!|$)';
const HIDING_STYLE = new RegExp(
  [`display:none`, `visibility:(?:hidden|collapse)`, `font-size:${ZERO}`, `opacity:${ZERO}`, `(?:left|top|right|text-indent|margin-left|margin-top):-\\d{3,}`, `clip:rect\\(0(?:px)?,?0`, `clip-path:inset\\(50%`, `transform:scale\\(0\\)`].join('|'),
);
/** Whether an opening tag hides what it holds from a visitor. */
export function hidesContent(tag: string): boolean {
  if (/\shidden(?=[\s/>=]|$)/i.test(tag)) return true;
  if (/\saria-hidden\s*=\s*["']?true/i.test(tag)) return true;
  const style = (attr(tag, 'style') || '').toLowerCase().replace(/\s+/g, '');
  if (!style) return false;
  if (HIDING_STYLE.test(style)) return true;
  return /(?:^|;)(?:width|height):0(?:px)?(?:;|$)/.test(style) && /overflow:hidden/.test(style);
}
/** The page without the elements a visitor does not see, and how many of those that held words were left out. */
export function dropHidden(html: string): { html: string; dropped: number } {
  const open = /<([a-zA-Z][\w-]*)\b[^>]*>/g;
  let out = '';
  let at = 0;
  let dropped = 0;
  for (;;) {
    open.lastIndex = at;
    const m = open.exec(html);
    if (!m) break;
    const tag = m[0];
    const end = m.index + tag.length;
    if (!hidesContent(tag)) {
      out += html.slice(at, end);
      at = end;
      continue;
    }
    out += html.slice(at, m.index);
    const name = m[1].toLowerCase();
    if (VOID_TAGS.has(name) || tag.endsWith('/>')) {
      at = end;
      continue;
    }
    const from = m.index;
    at = html.length;
    if (OPTIONAL_END.has(name)) {
      // Its end tag may be left out: it ends at its own end tag, at the next of its kind, where what holds it
      // ends, and a paragraph at the next block, as a browser closes it.
      const re = new RegExp(`</${name}\\s*>|<${name}\\b|</(?:${HOLDERS})\\b${name === 'p' ? `|<(?:${BLOCKS})\\b` : ''}`, 'gi');
      re.lastIndex = end;
      const t = re.exec(html);
      if (t) at = t[0][1] === '/' && t[0].slice(2).replace(/\\s*>$/, '').toLowerCase() === name ? t.index + t[0].length : t.index;
    } else {
      // To its own end tag, counting elements of the same name opened inside it; with none, to the end, as a browser does.
      const re = new RegExp(`<(/?)${name}\\b[^>]*>`, 'gi');
      re.lastIndex = end;
      let depth = 1;
      for (let t = re.exec(html); t; t = re.exec(html)) {
        if (t[0].endsWith('/>')) continue;
        depth += t[1] ? -1 : 1;
        if (!depth) {
          at = t.index + t[0].length;
          break;
        }
      }
    }
    // Counted when it held words: an icon or an empty box hidden from a screen reader is not worth a mention.
    if (/[\p{L}\p{N}]/u.test(html.slice(from, at).replace(/<[^>]*>/g, ''))) dropped++;
  }
  return { html: out + html.slice(at), dropped };
}

export interface Page {
  title: string | null;
  description: string | null;
  lang: string | null;
  markdown: string;
  /** Elements a visitor does not see that were left out (#375). */
  hidden: number;
  /** Nothing was left to see: the text is the hidden text, kept as it is so the page is not read as empty. */
  allHidden: boolean;
}

const tidy = (s: string) =>
  s
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t\u00a0]+\n/g, '\n')
    .replace(/\n[ \t\u00a0]+/g, '\n')
    .replace(/[ \t\u00a0]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

/** Readable Markdown from a web page: the main content, without menus, scripts and footers. */
export function htmlToMarkdown(html: string): Page {
  let h = html.replace(/<!--[\s\S]*?-->/g, '');
  const head = h.match(/<head\b[\s\S]*?<\/head>/i)?.[0] || '';
  const metaContent = (re: RegExp) => {
    for (const m of head.matchAll(/<meta\b[^>]*>/gi)) if (re.test(m[0])) return attr(m[0], 'content');
    return null;
  };
  const title = decodeEntities(head.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1] || metaContent(/property=["']og:title["']/i) || '').replace(/\s+/g, ' ').trim() || null;
  const description = decodeEntities(metaContent(/name=["']description["']/i) || metaContent(/property=["']og:description["']/i) || '').trim() || null;
  const lang = (h.match(/<html\b[^>]*>/i)?.[0] && attr(h.match(/<html\b[^>]*>/i)![0], 'lang')) || null;
  h = h.replace(/<(script|style|noscript|template|svg|canvas|iframe|object|head|select|button)\b[\s\S]*?<\/\1>/gi, ' ');
  const seen = dropHidden(h);
  let text = pageText(seen.html);
  const allHidden = !!seen.dropped && !text.replace(/[#*\-|\s]/g, '');
  if (allHidden) text = pageText(h);
  return { title, description, lang: lang ? lang.slice(0, 2).toLowerCase() : null, markdown: text, hidden: allHidden ? 0 : seen.dropped, allHidden };
}

/** A page's body as markdown: its main content when it says where that is, without navigation and forms. */
function pageText(h: string): string {
  // Prefer the page's main content when it says where that is.
  const main = h.match(/<main\b[^>]*>([\s\S]*?)<\/main>/i)?.[1];
  const articles = [...h.matchAll(/<article\b[^>]*>([\s\S]*?)<\/article>/gi)].map((m) => m[1]).sort((a, b) => b.length - a.length);
  const roleMain = h.match(/<(\w+)\b[^>]*role=["']main["'][^>]*>([\s\S]*?)<\/\1>/i)?.[2];
  let body = main || roleMain || (articles[0] && articles[0].length > 400 ? articles[0] : null) || h.match(/<body\b[^>]*>([\s\S]*)<\/body>/i)?.[1] || h;
  body = body.replace(/<(nav|header|footer|aside|form|dialog)\b[\s\S]*?<\/\1>/gi, ' ');
  const md = body
    .replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi, (_, n, t) => `\n\n${'#'.repeat(Number(n))} ${t.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim()}\n\n`)
    .replace(/<li\b[^>]*>/gi, '\n- ')
    .replace(/<\/(p|div|section|ul|ol|table|blockquote|pre|figure|dl)>/gi, '\n\n')
    .replace(/<(br|hr)\b[^>]*>/gi, '\n')
    .replace(/<\/(td|th)>/gi, ' | ')
    .replace(/<\/tr>/gi, '\n')
    .replace(/<(strong|b)\b[^>]*>([\s\S]*?)<\/\1>/gi, '**$2**')
    .replace(/<img\b[^>]*>/gi, (m) => (attr(m, 'alt') ? ` [image: ${attr(m, 'alt')}] ` : ' '))
    .replace(/<[^>]+>/g, '');
  return tidy(decodeEntities(md))
    .split('\n')
    .map((l) => l.replace(/^\s*\|\s*/, '').replace(/\s*\|\s*$/, ''))
    .join('\n')
    .replace(/\*\*\s*\*\*/g, '')
    .replace(/\n{3,}/g, '\n\n');
}

// ---- Email (.eml) ---------------------------------------------------------------------------

export interface Mail {
  subject: string | null;
  from: string | null;
  to: string | null;
  cc: string | null;
  date: string | null;
  body: string; // Markdown
  attachments: string[];
  sensitivity?: string | null; // Outlook's Sensitivity header: Personal, Private or Company-Confidential
}

function decodeBytes(bytes: Buffer, charset?: string | null) {
  const cs = (charset || 'utf-8').toLowerCase().replace(/^"|"$/g, '');
  try {
    return new TextDecoder(cs === 'us-ascii' ? 'utf-8' : cs).decode(bytes);
  } catch {
    return bytes.toString('utf8');
  }
}

function qp(s: string) {
  const bytes: number[] = [];
  const src = s.replace(/=\r?\n/g, '');
  for (let i = 0; i < src.length; i++) {
    if (src[i] === '=' && /^[0-9A-F]{2}$/i.test(src.slice(i + 1, i + 3))) {
      bytes.push(parseInt(src.slice(i + 1, i + 3), 16));
      i += 2;
    } else bytes.push(...Buffer.from(src[i], 'utf8'));
  }
  return Buffer.from(bytes);
}

/** RFC 2047 encoded words in headers: =?UTF-8?B?...?= and =?utf-8?Q?...?= */
function decodeWords(s: string) {
  return s.replace(/=\?([^?]+)\?([bq])\?([^?]*)\?=(\s+(?==\?))?/gi, (_, cs, enc, data) => {
    const bytes = enc.toLowerCase() === 'b' ? Buffer.from(data, 'base64') : qp(data.replace(/_/g, ' '));
    return decodeBytes(bytes, cs);
  });
}

function splitPart(raw: string) {
  const i = raw.search(/\r?\n\r?\n/);
  const headText = i < 0 ? raw : raw.slice(0, i);
  const body = i < 0 ? '' : raw.slice(i).replace(/^\r?\n\r?\n/, '');
  const headers = new Map<string, string>();
  for (const line of headText.replace(/\r?\n[ \t]+/g, ' ').split(/\r?\n/)) {
    const m = line.match(/^([\w-]+):\s*(.*)$/);
    if (m && !headers.has(m[1].toLowerCase())) headers.set(m[1].toLowerCase(), m[2]);
  }
  return { headers, body };
}
const param = (v: string | undefined, name: string) => v?.match(new RegExp(`${name}\\*?=\\s*(?:"([^"]*)"|([^;\\s]+))`, 'i'))?.slice(1).find((x) => x != null) ?? null;

export function extractEml(buf: Buffer): Mail {
  const raw = buf.toString('latin1');
  const top = splitPart(raw);
  if (!top.headers.has('from') && !top.headers.has('subject') && !top.headers.has('date')) throw new Error('This does not look like a saved email (.eml).');
  const texts: { type: string; text: string }[] = [];
  const attachments: string[] = [];
  const walk = (part: { headers: Map<string, string>; body: string }, depth = 0) => {
    const ctype = part.headers.get('content-type') || 'text/plain';
    const type = ctype.split(';')[0].trim().toLowerCase();
    const disp = part.headers.get('content-disposition') || '';
    const fileName = param(disp, 'filename') || param(ctype, 'name');
    if (type.startsWith('multipart/') && depth < 6) {
      const boundary = param(ctype, 'boundary');
      if (!boundary) return;
      const pieces = part.body.split(`--${boundary}`).slice(1);
      for (const p of pieces) {
        if (p.startsWith('--')) break;
        walk(splitPart(p.replace(/^\r?\n/, '')), depth + 1);
      }
      return;
    }
    if (/attachment/i.test(disp) || (fileName && !type.startsWith('text/'))) {
      if (fileName) attachments.push(decodeWords(fileName));
      return;
    }
    if (type !== 'text/plain' && type !== 'text/html') return;
    const enc = (part.headers.get('content-transfer-encoding') || '').toLowerCase();
    const bytes = enc === 'base64' ? Buffer.from(part.body.replace(/\s+/g, ''), 'base64') : enc === 'quoted-printable' ? qp(part.body) : Buffer.from(part.body, 'latin1');
    texts.push({ type, text: decodeBytes(bytes, param(ctype, 'charset')) });
  };
  walk(top);
  const plain = texts.find((t) => t.type === 'text/plain');
  const html = texts.find((t) => t.type === 'text/html');
  const body = plain ? tidy(plain.text) : html ? htmlToMarkdown(html.text).markdown : '';
  const h = (k: string) => (top.headers.get(k) ? decodeWords(decodeBytes(Buffer.from(top.headers.get(k)!, 'latin1'))).trim() : null);
  return { subject: h('subject'), from: h('from'), to: h('to'), cc: h('cc'), date: h('date'), body, attachments, sensitivity: h('sensitivity') };
}

// ---- SubRip subtitles (.srt) ------------------------------------------------------------------

export function srtToVtt(src: string) {
  const body = src
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    .split(/\n\s*\n/)
    .map((block) => {
      const lines = block.split('\n');
      if (/^\d+$/.test(lines[0]?.trim() || '') && lines[1]?.includes('-->')) lines.shift();
      return lines.join('\n').replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, '$1.$2');
    })
    .join('\n\n');
  return `WEBVTT\n\n${body}`;
}

// ---- unknown text files -----------------------------------------------------------------------

/** True when the bytes are readable text (UTF-8, no NUL bytes, few control characters). */
export function looksLikeText(buf: Buffer) {
  const sample = buf.subarray(0, 64 * 1024);
  if (sample.includes(0)) return false;
  const s = sample.toString('utf8');
  const bad = (s.match(/\uFFFD/g) || []).length + (s.match(/[\x01-\x08\x0E-\x1F]/g) || []).length;
  return bad <= Math.max(2, s.length / 200);
}
