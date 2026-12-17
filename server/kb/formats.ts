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
  /** Rows with something in them in the whole sheet, when it was read to its end (issue 222). */
  total?: number;
  /** Rows after the limit were left out. */
  cut?: boolean;
  /** Merged ranges, as indexes into `rows` and columns from 0, when the sheet was read to its end (issue 608). */
  merges?: { r1: number; c1: number; r2: number; c2: number }[];
  /** Formulas by "row:column" (indexes into `rows`), without the "=", a shared formula written out for its own cell. */
  formulas?: Map<string, string>;
  /** Formula cells with no value saved: the writer did not work them out (openpyxl, pandas, many exports). */
  uncalculated?: Set<string>;
  /** Excel's row number of each row in `rows`, when the sheet has formulas (their references count in those). */
  rowNumbers?: number[];
}

export interface Workbook {
  sheets: Sheet[];
  /** Sheets Excel hides from its reader, by name: not read, but said (issue 222). */
  hiddenSheets: string[];
}

const isOn = (v: string | null) => v === '1' || v === 'true';

const colIndex = (ref: string) => {
  const letters = ref.match(/^[A-Z]+/i)?.[0].toUpperCase() || 'A';
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
};


/**
 * Whether a number format shows a date, a time of day, or elapsed time ([h]:mm), or none of them. The code comes
 * from styles.xml, where a quote is written &quot;, so it is decoded first. Then everything shown as written is
 * taken out before looking for date letters: quoted text ("AED", "days"), a backslash and the character after it,
 * _ and * with theirs, and [...] blocks (currency and locale such as [$AED-4C09], colours, conditions), except the
 * elapsed-time ones. Only the first section counts: the others are for negatives, zero and text. A scientific
 * format's E (0.00E+00) is not a date letter. Issue 602: "AED" #,##0.00 was read as a date because of the D in AED.
 */
export function dateKind(id: number, code: string): 'date' | 'time' | 'elapsed' | null {
  if ((id >= 14 && id <= 17) || id === 22) return 'date';
  if ((id >= 18 && id <= 21) || id === 45 || id === 47) return 'time';
  if (id === 46) return 'elapsed';
  const raw = decodeEntities(code || '');
  let s = '';
  let elapsed = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === '"') {
      const end = raw.indexOf('"', i + 1);
      i = end < 0 ? raw.length : end;
    } else if (ch === '\\' || ch === '_' || ch === '*') i++;
    else if (ch === '[') {
      const end = raw.indexOf(']', i + 1);
      if (/^(h+|m+|s+)$/i.test(raw.slice(i + 1, end < 0 ? raw.length : end))) elapsed = true;
      i = end < 0 ? raw.length : end;
    } else if (ch === ';') break;
    else s += ch;
  }
  s = s.replace(/general/gi, '').replace(/e[+-]/gi, '');
  if (/[dy]/i.test(s)) return 'date';
  if (elapsed) return 'elapsed';
  if (/[hs]/i.test(s)) return 'time';
  // m alone is a month (mmm, mmmm); beside h or s it is minutes, handled above.
  return /m/i.test(s) ? 'date' : null;
}
export const isDateFormat = (id: number, code: string) => dateKind(id, code) != null;

/** A time of day ("09:30"), or hours that run past a day for elapsed time ("36:00"), with seconds when the format has them. */
function excelTime(serial: number, elapsed: boolean, seconds: boolean) {
  const all = Math.round(serial * 86400);
  const pad = (n: number) => String(n).padStart(2, '0');
  const h = Math.floor(all / 3600);
  return `${pad(elapsed ? h : h % 24)}:${pad(Math.floor(all / 60) % 60)}${seconds ? `:${pad(all % 60)}` : ''}`;
}

// Cell references in a formula, outside quoted text: A1, $A$1, Sheet!B2. Not a function name (LOG10(), not a
// sheet name (Q11!B2), not part of a longer name.
const REF = /(?<![A-Za-z0-9_.$])(\$?)([A-Z]{1,3})(\$?)(\d{1,7})(?![A-Za-z0-9_(!])/g;

/** Rewrites each cell reference in a formula, leaving text in quotes ("..." strings, '...' sheet names) alone. */
function mapRefs(formula: string, fn: (colAbs: boolean, col: number, rowAbs: boolean, row: number) => string) {
  return formula
    .split(/("(?:[^"]|"")*"|'(?:[^']|'')*')/)
    .map((part, i) => (i % 2 ? part : part.replace(REF, (_, ca: string, c: string, ra: string, r: string) => fn(!!ca, colIndex(c), !!ra, Number(r)))))
    .join('');
}

const colName = (i: number) => {
  let s = '';
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
};

/** A shared formula as it reads in another cell of its range: relative references move with the cell. */
export function shiftFormula(formula: string, rows: number, cols: number) {
  return mapRefs(formula, (ca, c, ra, r) => {
    const col = ca ? c : c + cols;
    const row = ra ? r : r + rows;
    // A reference moved off the sheet is what Excel shows as #REF!.
    if (col < 0 || row < 1) return '#REF!';
    return `${ca ? '$' : ''}${colName(col)}${ra ? '$' : ''}${row}`;
  });
}

/** The formula with each relative reference written as an offset from its cell, so a filled-down column reads as one. */
export function formulaPattern(formula: string, row: number, col: number) {
  return mapRefs(formula, (ca, c, ra, r) => `${ra ? `R${r}` : `R[${r - row}]`}${ca ? `C${c}` : `C[${c - col}]`}`);
}
function excelDate(serial: number, withTime: boolean) {
  const ms = Math.round((serial - 25569) * 86400 * 1000);
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return String(serial);
  const iso = d.toISOString();
  return withTime && serial % 1 ? `${iso.slice(0, 10)} ${iso.slice(11, 16)}` : iso.slice(0, 10);
}

// Number formats Excel has built in, by id, for showing a number as the file shows it.
const BUILTIN_FORMATS: Record<number, string> = { 1: '0', 2: '0.00', 3: '#,##0', 4: '#,##0.00', 9: '0%', 10: '0.00%', 14: 'dd/mm/yyyy', 15: 'd mmm yy', 16: 'd mmm', 17: 'mmm yy', 18: 'h:mm AM/PM', 19: 'h:mm:ss AM/PM', 20: 'h:mm', 21: 'h:mm:ss', 22: 'dd/mm/yyyy h:mm', 37: '#,##0;(#,##0)', 38: '#,##0;(#,##0)', 39: '#,##0.00;(#,##0.00)', 40: '#,##0.00;(#,##0.00)', 45: 'mm:ss', 47: 'mm:ss' };
const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/**
 * A number as its format shows it in Excel ("AED 45,000", "(1,200)", "15%", "15/12/2026", "15 Dec 2026 09:30"), for
 * the preview table, so a person sees what the file shows. Covers currency and other text in quotes or [$AED],
 * grouping, decimals, percent, a section for negatives and for zero, and day, month, year, hour, minute and second
 * patterns. Null for anything else (elapsed time, fractions, scientific), which is then shown as the plain value.
 */
export function showNumber(value: number, id: number, code: string): string | null {
  const full = decodeEntities(code || BUILTIN_FORMATS[id] || '');
  if (!full || /^general$/i.test(full.trim())) return null;
  // The sections, split at ; outside quotes: positive;negative;zero;text.
  const sections: string[] = [];
  let cur = '';
  for (let i = 0; i < full.length; i++) {
    const ch = full[i];
    if (ch === '"') {
      const end = full.indexOf('"', i + 1);
      cur += full.slice(i, end < 0 ? full.length : end + 1);
      i = end < 0 ? full.length : end;
    } else if (ch === '\\') (cur += full.slice(i, i + 2)), i++;
    else if (ch === ';') sections.push(cur), (cur = '');
    else cur += ch;
  }
  sections.push(cur);
  let section = sections[0];
  let v = value;
  let minus = value < 0;
  if (value < 0 && sections.length > 1 && sections[1]) (section = sections[1]), (v = -value), (minus = false);
  else if (value === 0 && sections.length > 2 && sections[2]) section = sections[2];
  // Pieces: text to show as it is, or pattern letters to fill in. A section with day, month, year, hour or second
  // letters outside quotes is a date; otherwise 0 # . , % are the number's pattern.
  const isDate = /[dmyhs]/i.test(section.replace(/"[^"]*"|\[[^\]]*\]|\\./g, ''));
  const parts: { lit: boolean; s: string }[] = [];
  const push = (lit: boolean, t: string) => (parts.length && parts[parts.length - 1].lit === lit ? (parts[parts.length - 1].s += t) : parts.push({ lit, s: t }));
  for (let i = 0; i < section.length; i++) {
    const ch = section[i];
    if (ch === '"') {
      const end = section.indexOf('"', i + 1);
      push(true, section.slice(i + 1, end < 0 ? section.length : end));
      i = end < 0 ? section.length : end;
    } else if (ch === '\\') push(true, section[++i] ?? '');
    else if (ch === '_') push(true, ' '), i++;
    else if (ch === '*') i++;
    else if (ch === '[') {
      const end = section.indexOf(']', i + 1);
      const inner = section.slice(i + 1, end < 0 ? section.length : end);
      if (/^[hms]+$/i.test(inner)) return null; // elapsed time
      const money = /^\$([^-\]]*)/.exec(inner);
      if (money && money[1]) push(true, money[1]);
      i = end < 0 ? section.length : end;
    } else if (ch === '@') return null;
    else if (isDate && /^(AM\/PM|A\/P)/i.test(section.slice(i))) {
      const t = /^(AM\/PM|A\/P)/i.exec(section.slice(i))![0];
      push(false, t);
      i += t.length - 1;
    } else if (isDate ? /[dmyhs]/i.test(ch) : /[0#.,%]/.test(ch)) push(false, ch);
    else if (!isDate && /[?Ee/]/.test(ch)) return null; // fractions and scientific
    else push(true, ch);
  }
  if (isDate) {
    const t = dateText(v, parts);
    return t == null ? null : (minus ? '-' : '') + t;
  }
  const pattern = parts.filter((p) => !p.lit).map((p) => p.s).join('');
  // A section of text only ("-" for zero) shows that text.
  if (!pattern) return parts.map((p) => p.s).join('').trim() || null;
  if (!/[0#]/.test(pattern)) return null;
  const percent = pattern.includes('%');
  const n = percent ? v * 100 : v;
  const dot = pattern.indexOf('.');
  const decimals = dot < 0 ? 0 : (pattern.slice(dot + 1).match(/[0#]/g) || []).length;
  const intPattern = dot < 0 ? pattern : pattern.slice(0, dot);
  const grouped = /[0#],[0#]/.test(intPattern);
  let [int, frac = ''] = Math.abs(n).toFixed(decimals).split('.');
  if (grouped) int = int.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  if (int === '0' && !intPattern.includes('0')) int = '';
  // The number takes the place of its pattern; text before and after stays where it was written. A minus goes in
  // front of it all, as Excel shows it ("-AED 1,200"), and not for a value that rounds to nothing.
  let out = '';
  let placed = false;
  for (const p of parts) {
    if (p.lit) out += p.s;
    else if (!placed) (out += int + (frac ? '.' + frac : '') + (percent ? '%' : '')), (placed = true);
  }
  out = out.trim();
  return out ? (minus && /[1-9]/.test(int + frac) ? '-' : '') + out : null;
}

/** A serial date and time as a date pattern shows it: d dd ddd dddd, m mm mmm mmmm, yy yyyy, h hh, mm (minutes), ss, AM/PM. */
function dateText(serial: number, parts: { lit: boolean; s: string }[]): string | null {
  if (!(serial >= 0 && serial < 2958466)) return null;
  const ms = Math.round((serial - 25569) * 86400) * 1000;
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return null;
  const pad = (n: number) => String(n).padStart(2, '0');
  const tokens = parts.flatMap((p) => (p.lit ? [{ lit: true, s: p.s }] : (p.s.match(/AM\/PM|A\/P|y+|m+|d+|h+|s+|./gi) || []).map((s) => ({ lit: false, s }))));
  const twelve = tokens.some((t) => !t.lit && /^(AM\/PM|A\/P)$/i.test(t.s));
  const hours = d.getUTCHours();
  let out = '';
  tokens.forEach((t, i) => {
    if (t.lit) return void (out += t.s);
    const s = t.s.toLowerCase();
    // m is minutes after an hour or before a second, a month otherwise.
    const prev = tokens.slice(0, i).reverse().find((x) => !x.lit);
    const next = tokens.slice(i + 1).find((x) => !x.lit);
    const minutes = s[0] === 'm' && s.length <= 2 && ((prev && /^h/i.test(prev.s)) || (next && /^s/i.test(next.s)));
    if (s.startsWith('y')) out += s.length <= 2 ? pad(d.getUTCFullYear() % 100) : String(d.getUTCFullYear());
    else if (minutes) out += s.length === 2 ? pad(d.getUTCMinutes()) : String(d.getUTCMinutes());
    else if (s.startsWith('m')) out += s.length === 1 ? String(d.getUTCMonth() + 1) : s.length === 2 ? pad(d.getUTCMonth() + 1) : s.length === 3 ? MONTH_NAMES[d.getUTCMonth()].slice(0, 3) : MONTH_NAMES[d.getUTCMonth()];
    else if (s.startsWith('d')) out += s.length === 1 ? String(d.getUTCDate()) : s.length === 2 ? pad(d.getUTCDate()) : s.length === 3 ? DAY_NAMES[d.getUTCDay()].slice(0, 3) : DAY_NAMES[d.getUTCDay()];
    else if (s.startsWith('h')) {
      const h = twelve ? hours % 12 || 12 : hours;
      out += s.length === 1 ? String(h) : pad(h);
    } else if (s.startsWith('s')) out += pad(d.getUTCSeconds());
    else if (s === 'am/pm') out += hours < 12 ? 'AM' : 'PM';
    else if (s === 'a/p') out += hours < 12 ? 'A' : 'P';
    else out += t.s;
  });
  return out;
}

/**
 * Hands each row of a worksheet to `each` as the part is unpacked, until `each` says it has enough, so a long
 * sheet is never held whole: only the rows not yet handed on, and never one row larger than the text limit.
 * When the part is read to its end, `tail` gets what follows the rows (the merged cells are there).
 */
async function eachRow(z: JSZip, part: string, each: (inner: string, head: string) => boolean, top?: (head: string) => void, tail?: (xml: string) => void) {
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
      .on('end', () => {
        if (!done) tail?.(rest);
        resolve();
      })
      .resume();
  });
}

/** A range such as "B1:C2" as rows from 1 and columns from 0. */
const rangeOf = (ref: string) => {
  const [a, b = a] = ref.split(':');
  const row = (x: string) => Number(x.match(/\d+/)?.[0]) || 0;
  return { r1: row(a), c1: colIndex(a), r2: row(b), c2: colIndex(b) };
};

export interface ReadOptions {
  /** The most rows to keep from a sheet, or a function of the rows kept from the sheets before it. */
  maxRows?: number | ((keptBefore: number) => number);
  /** Read every sheet to its end, past the limit, to count its rows and find its merged cells. */
  countAll?: boolean;
  /** Collect the formulas, and keep a row whose only content is formulas nobody worked out. Values only otherwise, as imports want. */
  formulas?: boolean;
  /** Each number as the file's format shows it ("AED 45,000", "15/12/2026"), for a person to look at (the preview table). Plain values otherwise, which is what the model, search and imports read. */
  shown?: boolean;
}

export async function extractXlsx(buf: Buffer, maxRows = 5000): Promise<Sheet[]> {
  return (await readWorkbook(buf, { maxRows })).sheets;
}

export async function readWorkbook(buf: Buffer, opts: ReadOptions = {}): Promise<Workbook> {
  const z = await zip(buf, { held: (name) => isXml(name) && !/^xl\/worksheets\//i.test(name) });
  const wb = await read(z, 'xl/workbook.xml');
  if (!wb) throw new Error('This is not an Excel workbook (.xlsx).');
  const shared: string[] = [];
  const ss = await read(z, 'xl/sharedStrings.xml');
  if (ss) for (const si of ss.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)) shared.push(decodeEntities([...si[1].matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map((t) => t[1]).join('')));
  // Which cell styles are dates or times, so serial numbers can be shown as such; and each style's format, for `shown`.
  const dateStyles = new Map<number, { kind: 'date' | 'time' | 'elapsed'; seconds: boolean }>();
  const formatOf = new Map<number, { id: number; code: string }>();
  const styles = await read(z, 'xl/styles.xml');
  if (styles) {
    const custom = new Map<number, string>();
    for (const m of styles.matchAll(/<numFmt\b[^>]*>/g)) custom.set(Number(attr(m[0], 'numFmtId')), attr(m[0], 'formatCode') || '');
    const xfs = styles.match(/<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/)?.[1] || '';
    [...xfs.matchAll(/<xf\b[^>]*>/g)].forEach((m, i) => {
      const id = Number(attr(m[0], 'numFmtId') || 0);
      const code = custom.get(id) || '';
      const kind = dateKind(id, code);
      if (opts.shown && (id || code)) formatOf.set(i, { id, code });
      if (kind) dateStyles.set(i, { kind, seconds: [19, 21, 45, 46, 47].includes(id) || /(^|[^"\\])s/i.test(decodeEntities(code).replace(/"[^"]*"|\[[^\]]*\]/g, '')) });
    });
  }
  const relMap = await rels(z, 'xl/_rels/workbook.xml.rels', 'xl');
  const sheets: Sheet[] = [];
  const hiddenSheets: string[] = [];
  let kept = 0;
  let n = 0;
  for (const m of wb.matchAll(/<sheet\b[^>]*>/g)) {
    n++;
    const name = decodeEntities(attr(m[0], 'name') || `Sheet${n}`);
    const rid = attr(m[0], 'r:id');
    if (attr(m[0], 'state') === 'hidden' || attr(m[0], 'state') === 'veryHidden') {
      hiddenSheets.push(name);
      continue;
    }
    const part = (rid && relMap.get(rid)?.target) || `xl/worksheets/sheet${sheets.length + 1}.xml`;
    const maxRows = typeof opts.maxRows === 'function' ? opts.maxRows(kept) : (opts.maxRows ?? 5000);
    const rows: string[][] = [];
    const hiddenRows = new Map<number, number>();
    const hiddenColumns = new Set<number>();
    const formulas = new Map<string, string>();
    const uncalculated = new Set<string>();
    // Excel's row number of each row kept, for the merged cells; and each shared formula's first cell.
    const rowAt = new Map<number, number>();
    const rowNumbers: number[] = [];
    const sharedF = new Map<string, { text: string; row: number; col: number }>();
    let excelRow = 0;
    let total = 0;
    let cut = false;
    let stoppedEarly = false;
    let merges: Sheet['merges'];
    await eachRow(
      z,
      part,
      (inner, head) => {
        if (rows.length >= maxRows) {
          // Past the limit: only counted, so the true size can be said. Nothing else is read from these rows (not
          // even their number: a sheet of millions of rows is counted in about a second).
          if (/<v>[^<]|<t\b[^>]*>[^<]|<f\b/.test(inner)) {
            total++;
            cut = true;
          }
          return !!opts.countAll;
        }
        excelRow = Number(attr(head, 'r')) || excelRow + 1;
        const row: string[] = [];
        const here = new Map<number, string>();
        const unworked = new Set<number>();
        for (const c of inner.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
          const head = `<c${c[1]}>`;
          const ref = attr(head, 'r');
          const type = attr(head, 't');
          const style = Number(attr(head, 's') || -1);
          const inner = c[2] || '';
          const v = inner.match(/<v>([\s\S]*?)<\/v>/)?.[1];
          const i = ref ? colIndex(ref) : row.length;
          // The formula, if any: its own text, or the shared formula it points at, moved to this cell.
          const fm = opts.formulas ? inner.match(/<f\b([^>]*?)(?:\/>|>([\s\S]*?)<\/f>)/) : null;
          if (fm) {
            const fHead = `<f${fm[1]}>`;
            let text = decodeEntities(fm[2] || '').trim();
            const si = attr(fHead, 'si');
            if (attr(fHead, 't') === 'shared' && si != null) {
              if (text) sharedF.set(si, { text, row: excelRow, col: i });
              else {
                const first = sharedF.get(si);
                if (first) text = shiftFormula(first.text, excelRow - first.row, i - first.col);
              }
            }
            if (text) here.set(i, text.length > 300 ? `${text.slice(0, 299)}…` : text);
            // No value saved (openpyxl writes an empty <v/>): the writer never worked it out. An empty text result is a value.
            if (text && (v == null || (v === '' && type !== 'str'))) unworked.add(i);
          }
          let val = '';
          if (type === 's') val = shared[Number(v)] ?? '';
          else if (type === 'inlineStr') val = decodeEntities([...inner.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map((t) => t[1]).join(''));
          else if (type === 'b') val = v === '1' ? 'TRUE' : 'FALSE';
          else if (v != null) {
            val = decodeEntities(v);
            const n = Number(val);
            const dk = dateStyles.get(style);
            const fmt = formatOf.get(style);
            const shown = fmt && (type === null || type === 'n') && val !== '' && Number.isFinite(n) ? showNumber(n, fmt.id, fmt.code) : null;
            if (shown != null) val = shown;
            else if ((type === null || type === 'n') && val !== '' && dk && Number.isFinite(n) && n >= 0 && n < 2958466) val = dk.kind === 'date' ? (n > 0 ? excelDate(n, true) : val) : excelTime(n, dk.kind === 'elapsed', dk.seconds);
            else if (Number.isFinite(n) && /\.\d{6,}/.test(val)) val = String(Math.round(n * 1e6) / 1e6);
          }
          while (row.length < i) row.push('');
          row[i] = val;
        }
        // A row whose only content is formulas nobody worked out still counts: its formulas are what it says.
        if (row.some((x) => x.trim()) || unworked.size) {
          const at = rows.length;
          if (isOn(attr(head, 'hidden'))) hiddenRows.set(at, excelRow);
          rowAt.set(excelRow, at);
          rowNumbers.push(excelRow);
          for (const [j, text] of here) formulas.set(`${at}:${j}`, text);
          for (const j of unworked) uncalculated.add(`${at}:${j}`);
          rows.push(row);
          total++;
        }
        if (rows.length < maxRows || opts.countAll) return true;
        stoppedEarly = true;
        return false;
      },
      (top) => {
        for (const c of top.matchAll(/<col\b[^>]*>/g)) {
          if (!isOn(attr(c[0], 'hidden'))) continue;
          const from = Number(attr(c[0], 'min')) || 1;
          const to = Math.min(Number(attr(c[0], 'max')) || from, from + 16384, 16384);
          for (let j = from; j <= to; j++) hiddenColumns.add(j - 1);
        }
      },
      (tail) => {
        const found: NonNullable<Sheet['merges']> = [];
        for (const mc of tail.matchAll(/<mergeCell\b[^>]*>/g)) {
          const ref = attr(mc[0], 'ref');
          if (!ref) continue;
          const r = rangeOf(ref);
          const r1 = rowAt.get(r.r1);
          if (r1 == null || r.c2 < r.c1) continue;
          // The last kept row inside the range (an empty row in it was not kept).
          let r2 = r1;
          for (let x = r.r1 + 1; x <= Math.min(r.r2, r.r1 + 1000); x++) if (rowAt.has(x)) r2 = rowAt.get(x)!;
          found.push({ r1, c1: r.c1, r2, c2: Math.min(r.c2, r.c1 + 16384) });
          if (found.length >= 10_000) break;
        }
        if (found.length) merges = found;
      },
    );
    kept += rows.length;
    if (rows.length)
      sheets.push({
        name,
        rows,
        ...(hiddenRows.size ? { hiddenRows } : {}),
        ...(hiddenColumns.size ? { hiddenColumns } : {}),
        ...(stoppedEarly ? {} : { total }),
        ...(cut ? { cut } : {}),
        ...(merges ? { merges } : {}),
        ...(formulas.size ? { formulas, rowNumbers } : {}),
        ...(uncalculated.size ? { uncalculated } : {}),
      });
  }
  if (!sheets.length) throw new Error(hiddenSheets.length ? `The workbook has no visible sheets with data (its hidden ${hiddenSheets.length === 1 ? 'sheet is' : 'sheets are'} not read: ${hiddenSheets.join(', ')}).` : 'The workbook has no visible sheets with data.');
  return { sheets, hiddenSheets };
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

export interface DocxPara {
  text: string;
  /** Heading level from the paragraph style, or 0. */
  level: number;
  numId: string | null;
  ilvl: number | null;
}

/**
 * Paragraphs of a Word file and its numbering part, when it has one (issue 452).
 * A file with no numbering part is not walked: the caller keeps today's reading.
 */
export async function docxParagraphs(z: JSZip): Promise<{ paras: DocxPara[]; numbering: string | null }> {
  const main = [...(await rels(z, '_rels/.rels', '')).values()].find((r) => /\/officeDocument$/.test(r.type))?.target || 'word/document.xml';
  const dir = main.replace(/[^/]*$/, '');
  const docRels = await rels(z, `${dir}_rels/${main.slice(dir.length)}.rels`, dir);
  const numberingPart = [...docRels.values()].find((r) => /\/numbering$/.test(r.type))?.target;
  const numbering = numberingPart ? await read(z, numberingPart) : null;
  if (!numbering || !/<w:num\b/.test(numbering)) return { paras: [], numbering: null };
  const xml = await read(z, main);
  if (xml == null) return { paras: [], numbering: null };
  const stylesPart = [...docRels.values()].find((r) => /\/styles$/.test(r.type))?.target;
  const levels = new Map<string, number>();
  for (const m of ((stylesPart && (await read(z, stylesPart))) || '').matchAll(/<w:style\b[^>]*>[\s\S]*?<\/w:style>/g)) {
    const id = attr(m[0].slice(0, m[0].indexOf('>') + 1), 'w:styleId');
    const name = (attr(m[0].match(/<w:name\b[^>]*>/)?.[0] || '', 'w:val') || '').toLowerCase();
    const level = name === 'title' ? 1 : Number(name.match(/^heading ([1-9])$/)?.[1]);
    if (id && level) levels.set(id, Math.min(6, level));
  }
  const levelOf = (style: string | null) => (style ? levels.get(style) ?? (Number(style.match(/^heading([1-9])$/i)?.[1]) || 0) : 0);
  const paras: DocxPara[] = [];
  let row: string[] | null = null;
  for (const m of xml.matchAll(/<w:p\b([^>]*?)(?:\/>|>([\s\S]*?)<\/w:p>)|<w:tr\b[^>]*>|<\/w:tr>/g)) {
    if (m[0].startsWith('<w:tr')) {
      row = [];
      continue;
    }
    if (m[0] === '</w:tr>') {
      if (row?.some(Boolean)) paras.push({ text: row.join(' | '), level: 0, numId: null, ilvl: null });
      row = null;
      continue;
    }
    const p = m[2] || '';
    let text = '';
    for (const r of p.matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>|<w:tab\/>|<w:br\b[^>]*\/>/g)) text += r[1] != null ? r[1] : r[0].startsWith('<w:tab') ? '\t' : '\n';
    text = decodeEntities(text).trim();
    const numPr = p.match(/<w:numPr\b[^>]*>([\s\S]*?)<\/w:numPr>/)?.[1] || '';
    const numId = attr(numPr.match(/<w:numId\b[^>]*\/?>/)?.[0] || '', 'w:val');
    const ilvlRaw = attr(numPr.match(/<w:ilvl\b[^>]*\/?>/)?.[0] || '', 'w:val');
    if (row) {
      row.push(text);
      continue;
    }
    if (!text && !numId) continue;
    const level = levelOf(attr(p.match(/<w:pStyle\b[^>]*>/)?.[0] || '', 'w:val'));
    paras.push({ text, level, numId, ilvl: ilvlRaw == null ? (numId ? 0 : null) : Number(ilvlRaw) });
  }
  return { paras, numbering };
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
  /** Reply-To, when the message asks for answers at another address (issue 806). */
  replyTo: string | null;
  /** The message's own text, then what a forward, an invitation or an unread part added (issue 595). */
  body: string;
  /** The message's own text, without those notes. A reader that strips quoted forwards uses this. */
  lead: string;
  /** Forwards, invitations and the lines that say a part was not shown. Empty for an ordinary message. */
  extra: string;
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

/** How far a message may nest before the rest is named and left unread (issue 595). */
const MAX_DEPTH = 6;
/** A forwarded message or an invitation larger than this is named and left unread. */
const MAX_PART = 100_000;

/** Header parameters, read one at a time, so a continued name (`filename*0*`) is not swallowed. */
function headerParams(v: string | undefined): { name: string; value: string }[] {
  if (!v) return [];
  const out: { name: string; value: string }[] = [];
  let i = v.indexOf(';');
  if (i < 0) return out;
  i += 1;
  while (i < v.length) {
    while (i < v.length && /[\s;]/.test(v[i])) i += 1;
    if (i >= v.length) break;
    const eq = v.indexOf('=', i);
    if (eq < 0) break;
    const name = v.slice(i, eq).trim();
    i = eq + 1;
    let value = '';
    if (v[i] === '"') {
      i += 1;
      while (i < v.length && v[i] !== '"') {
        if (v[i] === '\\' && i + 1 < v.length) {
          value += v[i + 1];
          i += 2;
        } else {
          value += v[i];
          i += 1;
        }
      }
      if (v[i] === '"') i += 1;
    } else {
      const start = i;
      while (i < v.length && v[i] !== ';') i += 1;
      value = v.slice(start, i).trim();
    }
    if (name) out.push({ name, value });
  }
  return out;
}

/** A header written as Latin-1 bytes of UTF-8, or as an encoded word, back into text. */
function plainHeader(s: string): string {
  const words = decodeWords(s);
  if (words !== s) return words;
  const bytes = Buffer.from(s, 'latin1');
  const utf = bytes.toString('utf8');
  if (!utf.includes('\uFFFD') && Buffer.from(utf, 'utf8').equals(bytes)) return utf;
  return s;
}

/** RFC 2231: `utf-8''%D8%B9…`, percent-decoded after the charset marker. */
function decode2231(joined: string): string {
  const m = /^([^']*)'([^']*)'([\s\S]*)$/.exec(joined);
  const charset = (m?.[1] || 'utf-8').trim() || 'utf-8';
  const data = m ? m[3] : joined;
  const bytes = Buffer.from(
    data.replace(/%([0-9A-Fa-f]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16))),
    'latin1',
  );
  return decodeBytes(bytes, charset);
}

/** One parameter, including a continued RFC 2231 value joined before it is decoded. */
function joinedParam(v: string | undefined, want: string): string | null {
  const base = want.toLowerCase();
  const parts = headerParams(v)
    .map((p) => {
      const m = /^([A-Za-z0-9_-]+?)(?:\*(\d+))?(\*)?$/.exec(p.name);
      if (!m || m[1].toLowerCase() !== base) return null;
      return { index: m[2] != null ? Number(m[2]) : 0, encoded: !!m[3], value: p.value };
    })
    .filter((p): p is { index: number; encoded: boolean; value: string } => !!p)
    .sort((a, b) => a.index - b.index);
  if (!parts.length) return null;
  const joined = parts.map((p) => p.value).join('');
  return parts.some((p) => p.encoded) ? decode2231(joined) : plainHeader(joined);
}

/** The file name on a part: `filename` before `name`, decoded, not left as `UTF-8''%…`. */
function fileNameOf(disp: string, ctype: string): string | null {
  return joinedParam(disp, 'filename') || joinedParam(ctype, 'name');
}

function partBytes(part: { headers: Map<string, string>; body: string }): Buffer {
  const enc = (part.headers.get('content-transfer-encoding') || '').toLowerCase();
  if (enc === 'base64') return Buffer.from(part.body.replace(/\s+/g, ''), 'base64');
  if (enc === 'quoted-printable') return qp(part.body);
  return Buffer.from(part.body, 'latin1');
}

/** A calendar part as a short block. Times stay as written, with the zone in parentheses (issue 595). */
function calendarBlock(text: string): string {
  const src = text.replace(/\r?\n[ \t]/g, '');
  const fields = new Map<string, string>();
  const zones = new Map<string, string>();
  let organiser = '';
  for (const line of src.split(/\r?\n/)) {
    const m = /^([A-Z0-9-]+)((?:;[^:]*)?):(.*)$/.exec(line);
    if (!m || fields.has(m[1])) continue;
    fields.set(m[1], m[3].trim());
    const tz = /TZID=([^;:]+)/i.exec(m[2]);
    if (tz) zones.set(m[1], tz[1]);
    if (m[1] === 'ORGANIZER') organiser = /CN=([^;:]+)/i.exec(m[2])?.[1] || m[3].trim().replace(/^mailto:/i, '');
  }
  const when = (key: string) => {
    const v = fields.get(key);
    if (!v) return '';
    const tz = zones.get(key);
    return tz ? `${v} (${tz})` : v;
  };
  const rule = fields.get('RRULE') || '';
  const freq = /FREQ=([^;]+)/i.exec(rule)?.[1];
  const lines = ['Calendar invitation'];
  if (fields.get('METHOD')) lines.push(`Method: ${fields.get('METHOD')}`);
  if (fields.get('SUMMARY')) lines.push(`Title: ${fields.get('SUMMARY')}`);
  const start = when('DTSTART');
  const end = when('DTEND');
  if (start) lines.push(`Starts: ${start}`);
  if (end) lines.push(`Ends: ${end}`);
  if (fields.get('LOCATION')) lines.push(`Place: ${fields.get('LOCATION')}`);
  if (freq || rule) lines.push(`Repeats: ${freq ? freq.toLowerCase() : rule}`);
  if (organiser) lines.push(`Organiser: ${organiser}`);
  return lines.join('\n');
}

function forwardBlock(mail: Mail): string {
  const lines = ['--- Forwarded message ---'];
  if (mail.from) lines.push(`From: ${mail.from}`);
  if (mail.subject) lines.push(`Subject: ${mail.subject}`);
  if (mail.date) lines.push(`Date: ${mail.date}`);
  if (mail.attachments.length) lines.push(`Attachments: ${mail.attachments.join(', ')}`);
  lines.push('', mail.body);
  return lines.join('\n');
}

export function extractEml(buf: Buffer, depth = 0): Mail {
  const raw = buf.toString('latin1');
  const top = splitPart(raw);
  if (!top.headers.has('from') && !top.headers.has('subject') && !top.headers.has('date')) throw new Error('This does not look like a saved email (.eml).');
  const texts: { type: string; text: string }[] = [];
  const attachments: string[] = [];
  const notes: string[] = [];
  const walk = (part: { headers: Map<string, string>; body: string }, at = 0) => {
    const ctype = part.headers.get('content-type') || 'text/plain';
    const type = ctype.split(';')[0].trim().toLowerCase();
    const disp = part.headers.get('content-disposition') || '';
    const fileName = fileNameOf(disp, ctype);
    if (type.startsWith('multipart/')) {
      if (at >= MAX_DEPTH) {
        notes.push('Not shown: nested too deep.');
        return;
      }
      const boundary = param(ctype, 'boundary');
      if (!boundary) {
        notes.push('Not shown: a part had no boundary.');
        return;
      }
      const pieces = part.body.split(`--${boundary}`).slice(1);
      for (const p of pieces) {
        if (p.startsWith('--')) break;
        walk(splitPart(p.replace(/^\r?\n/, '')), at + 1);
      }
      return;
    }
    const bytes = () => partBytes(part);
    const tooBig = (label: string) => {
      if (bytes().length <= MAX_PART) return false;
      notes.push(`Not shown: ${label} is too large.`);
      return true;
    };
    if (type === 'message/rfc822' || /\.eml$/i.test(fileName || '')) {
      if (fileName) attachments.push(fileName);
      const label = fileName || 'a forwarded message';
      if (tooBig(label)) return;
      try {
        notes.push(forwardBlock(extractEml(bytes(), at + 1)));
      } catch {
        notes.push(`Not shown: ${label} could not be read.`);
      }
      return;
    }
    if (type === 'text/calendar' || /\.ics$/i.test(fileName || '')) {
      if (fileName) attachments.push(fileName);
      const label = fileName || 'a calendar invitation';
      if (tooBig(label)) return;
      const text = decodeBytes(bytes(), joinedParam(ctype, 'charset') || param(ctype, 'charset'));
      notes.push(calendarBlock(text));
      return;
    }
    if (/winmail\.dat$/i.test(fileName || '') || type === 'application/ms-tnef' || type === 'application/vnd.ms-tnef') {
      if (fileName) attachments.push(fileName);
      notes.push(`Not shown: ${fileName || 'winmail.dat'} is an Outlook package Sullam cannot read.`);
      return;
    }
    if (/attachment/i.test(disp) || (fileName && !type.startsWith('text/'))) {
      if (fileName) attachments.push(fileName);
      else notes.push('Not shown: an attachment had no name.');
      return;
    }
    if (type !== 'text/plain' && type !== 'text/html') {
      notes.push(`Not shown: ${fileName || type} is not a kind of text Sullam reads here.`);
      return;
    }
    texts.push({ type, text: decodeBytes(bytes(), joinedParam(ctype, 'charset') || param(ctype, 'charset')) });
  };
  walk(top, depth);
  const plain = texts.find((t) => t.type === 'text/plain');
  const html = texts.find((t) => t.type === 'text/html');
  const lead = plain ? tidy(plain.text) : html ? htmlToMarkdown(html.text).markdown : '';
  const extra = notes.join('\n\n');
  const body = [lead, extra].filter(Boolean).join('\n\n');
  const h = (k: string) => (top.headers.get(k) ? decodeWords(decodeBytes(Buffer.from(top.headers.get(k)!, 'latin1'))).trim() : null);
  return { subject: h('subject'), from: h('from'), to: h('to'), cc: h('cc'), replyTo: h('reply-to'), date: h('date'), body, lead, extra, attachments, sensitivity: h('sensitivity') };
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
