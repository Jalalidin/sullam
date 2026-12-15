// Reading an import file into lines: find the header row, map columns to fields, convert numbers
// and dates, drop the lines the definition skips and sort the rest by kind (classify).
import { extractXlsx } from '../kb/formats.ts';
import { matches } from '../modules/dashboard-def.ts';
import type { Decimal, ImportDef } from './types.ts';

export const MAX_IMPORT_BYTES = 10 * 1024 * 1024;
export const MAX_LINES = 5000;
const MAX_CELL = 2000; // patterns only ever see this much of a cell

export interface ParsedLine {
  n: number; // row number in the file (1-based, as a spreadsheet shows it)
  raw: Record<string, string>; // header → cell, for the preview's "as in the file"
  data: Record<string, any>;
  type: string | null;
}

/** A file that cannot be read, said in English (the message) and in Arabic, numbers and column names as in the file. */
export class ImportFileError extends Error {
  ar: string;
  /** One line per cell when there are several (issue 790), in English and in Arabic. */
  details?: string[];
  detailsAr?: string[];
  constructor(en: string, ar: string, details?: { en: string; ar: string }[]) {
    super(en);
    this.ar = ar;
    if (details?.length) {
      this.details = details.map((d) => d.en);
      this.detailsAr = details.map((d) => d.ar);
    }
  }
}

// What the workbook reader (server/kb/formats.ts) says when it cannot open a file, in Arabic.
const XLSX_AR: [RegExp, string][] = [
  [/^The file is damaged/, 'الملف تالف، أو ليس فعلًا بهذه الصيغة.'],
  [/^This file has too many parts/, 'في هذا الملف أجزاء أكثر مما في أي مستند عادي.'],
  [/^This file expands to far more/, 'يصبح هذا الملف بعد فكّه أكبر بكثير من أي مستند عادي (أكثر من 300 ميغابايت)، فلم يُفتح.'],
  [/^This is not an Excel workbook/, 'هذا ليس مصنف Excel (.xlsx).'],
  [/^The workbook has no visible sheets/, 'لا توجد في المصنف أوراق ظاهرة فيها بيانات.'],
];
const xlsxError = (e: unknown) => {
  const en = (e as Error)?.message || 'The workbook could not be read.';
  return new ImportFileError(en, XLSX_AR.find(([re]) => re.test(en))?.[1] || 'تعذّرت قراءة مصنف Excel هذا.');
};

/** One row of the file, with its row number as a spreadsheet shows it (blank rows count). */
export interface FileRow {
  n: number;
  cells: string[];
}

/**
 * CSV with quotes, doubled quotes, CRLF, a BOM, and comma, semicolon or tab separators. Blank rows are
 * left out but still counted, so each row keeps the number a spreadsheet would show for it.
 */
export function parseCsv(text: string): FileRow[] {
  const src = text.replace(/^\uFEFF/, '');
  const first = src.slice(0, src.indexOf('\n') < 0 ? src.length : src.indexOf('\n'));
  const counts = [',', ';', '\t'].map((d) => [d, first.split(d).length] as const).sort((a, b) => b[1] - a[1]);
  const sep = counts[0][1] > 1 ? counts[0][0] : ',';
  const rows: FileRow[] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  let n = 1; // the row being read; a line break inside quotes stays in the same row
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') (cell += '"'), i++;
        else quoted = false;
      } else cell += ch;
    } else if (ch === '"' && cell === '') quoted = true;
    else if (ch === sep) row.push(cell), (cell = '');
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      row.push(cell), (cell = '');
      if (row.some((c) => c.trim())) rows.push({ n, cells: row });
      row = [];
      n++;
      if (rows.length > MAX_LINES + 50) break;
    } else cell += ch;
  }
  row.push(cell);
  if (row.some((c) => c.trim())) rows.push({ n, cells: row });
  return rows;
}

const norm = (s: string) => String(s || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

// Bytes 0x80 to 0xFF of Windows-1256, the code page Excel on an Arabic Windows saves "CSV (comma delimited)" in.
// Kept here rather than asked of the runtime, which may be built without the tables for it.
const CP1256 =
  '€پ‚ƒ„…†‡ˆ‰ٹ‹Œچژڈگ‘’“”•–—ک™ڑ›œ\u200c\u200dں\u00a0،¢£¤¥¦§¨©ھ«¬\u00ad®¯°±²³´µ¶·¸¹؛»¼½¾؟ہءآأؤإئابةتثجحخدذرزسشصض×طظعغـفقكàلâمنهوçèéêëىيîïًٌٍَôُِ÷ّùْûü\u200e\u200fے';
export type TextEncodingId = 'utf-8' | 'utf-16le' | 'utf-16be' | 'windows-1256';

/**
 * A text file's characters. UTF-8 when the bytes are UTF-8 (a byte-order mark or not); UTF-16 when it starts with
 * its mark (Excel's "Unicode text"); otherwise Windows-1256, which Excel on an Arabic Windows writes (issue 788).
 */
export function readText(buf: Buffer): { text: string; encoding: TextEncodingId } {
  if (buf[0] === 0xff && buf[1] === 0xfe) return { text: new TextDecoder('utf-16le').decode(buf.subarray(2)), encoding: 'utf-16le' };
  if (buf[0] === 0xfe && buf[1] === 0xff) return { text: new TextDecoder('utf-16be').decode(buf.subarray(2)), encoding: 'utf-16be' };
  try {
    return { text: new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(buf), encoding: 'utf-8' };
  } catch {
    let text = '';
    for (const b of buf) text += b < 0x80 ? String.fromCharCode(b) : CP1256[b - 0x80];
    return { text, encoding: 'windows-1256' };
  }
}
const ENCODING_NOTE: Partial<Record<TextEncodingId, { en: string; ar: string }>> = {
  'windows-1256': {
    en: 'Read as Windows-1256 Arabic, the way Excel on an Arabic Windows saves CSV files. Check a few names below.',
    ar: 'قُرئ الملف بترميز Windows-1256 العربي، وهو ما يحفظ به Excel على Windows العربي ملفات CSV. تحقق من بعض الأسماء أدناه.',
  },
  'utf-16le': { en: 'Read as Unicode text (UTF-16), as Excel saves it.', ar: 'قُرئ الملف نصًا بترميز Unicode (UTF-16) كما يحفظه Excel.' },
  'utf-16be': { en: 'Read as Unicode text (UTF-16).', ar: 'قُرئ الملف نصًا بترميز Unicode (UTF-16).' },
};
/** What the preview says about how a text file was read; nothing for UTF-8. */
export const encodingNote = (id: TextEncodingId | null) => (id && ENCODING_NOTE[id] ? { id, ...ENCODING_NOTE[id]! } : null);

/** A cell whose letters were lost: the replacement character, or a word of question marks ("???? ????"). */
export const unreadableCell = (cell: string) => /\uFFFD/.test(cell) || /(^|\s)\?{2,}(?=\s|$)/.test(cell);

/** The rows of a CSV or Excel file. For workbooks, the first sheet that has the header. */
export async function readRows(def: ImportDef, name: string, buf: Buffer): Promise<{ rows: FileRow[]; xlsx: boolean; encoding: TextEncodingId | null }> {
  if (buf.byteLength > MAX_IMPORT_BYTES) throw new ImportFileError(`The file is larger than ${MAX_IMPORT_BYTES / 1024 / 1024} MB.`, `الملف أكبر من ${MAX_IMPORT_BYTES / 1024 / 1024} ميغابايت.`);
  const isXlsx = def.format === 'xlsx' || (def.format === 'auto' && (/\.xlsx$/i.test(name) || buf.subarray(0, 2).toString() === 'PK'));
  if (isXlsx) {
    const sheets = await extractXlsx(buf, MAX_LINES + 50).catch((e) => {
      throw xlsxError(e);
    });
    const rows = sheets.find((s) => headerIndex(def, s.rows) >= 0)?.rows || sheets[0].rows;
    return { rows: rows.map((cells, i) => ({ n: i + 1, cells })), xlsx: true, encoding: null };
  }
  if (/\.(xls|pdf|docx?)$/i.test(name)) throw new ImportFileError('Save the file as CSV or Excel (.xlsx) and try again.', 'احفظ الملف بصيغة CSV أو Excel (.xlsx) ثم حاول مرة أخرى.');
  const { text, encoding } = readText(buf);
  return { rows: parseCsv(text), xlsx: false, encoding };
}

export function headerIndex(def: ImportDef, rows: string[][]) {
  if (!def.header.length) return 0;
  const want = def.header.map(norm);
  return rows.slice(0, 40).findIndex((r) => {
    const cells = new Set(r.map(norm));
    return want.every((w) => cells.has(w));
  });
}

const AR_DIGITS = /[\u0660-\u0669\u06F0-\u06F9]/g;
/** Arabic-Indic (and Persian) digits → 0–9, and the minus sign (−) → "-", as server/kb/text.ts reads digits. */
const latin = (s: string) => s.replace(AR_DIGITS, (d) => String((d.charCodeAt(0) & 0xf) % 10)).replace(/\u2212/g, '-');

const daysIn = (y: number, mo: number) => new Date(Date.UTC(y, mo, 0)).getUTCDate();

/**
 * "DD/MM/YYYY HH:mm" and friends → ISO. Also accepts ISO and Excel's "YYYY-MM-DD HH:mm". Null for a date
 * that does not exist (31/02) and for a cell with more than a date and a time of day in it.
 */
export function parseDate(s: string, fmt: string, withTime: boolean): string | null {
  const v = latin(String(s || '')).trim();
  if (!v) return null;
  const iso = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?)?(?:Z|[+-]\d{2}:?\d{2})?$/.exec(v);
  let y: number, mo: number, d: number, h = 0, mi = 0, se = 0;
  if (iso) [y, mo, d, h, mi, se] = [+iso[1], +iso[2], +iso[3], +(iso[4] || 0), +(iso[5] || 0), +(iso[6] || 0)];
  else {
    const order: string[] = [];
    const body = fmt
      .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      .replace(/YYYY|YY|MM|DD|HH|mm|ss|M|D|H/g, (tok) => {
        order.push(tok);
        return tok === 'YYYY' ? '(\\d{4})' : tok.length === 1 ? '(\\d{1,2})' : '(\\d{1,2})';
      })
      .replace(/\s+/g, '\\s+');
    const m = new RegExp('^' + body).exec(v) || (withTime ? null : new RegExp('^' + body.split('\\s+')[0]).exec(v));
    if (!m) return null;
    // After the date only a time of day may follow: more of the format's own time ("…HH:mm" then ":ss"),
    // or, when the format has no time, a whole one. "12/05/20261" or "12/05/2026 ref 4" is not a date.
    const rest = v.slice(m[0].length);
    const timed = order.some((t) => t === 'HH' || t === 'H' || t === 'mm' || t === 'ss');
    const clock = timed ? '(?::\\d{2}){0,2}(?:\\.\\d+)?' : '(?:[\\sT]+\\d{1,2}:\\d{2}(?::\\d{2})?(?:\\.\\d+)?)?';
    // A date-only field may also carry "AM"/"PM", or ص/م as Excel and Windows write them in Arabic; a time
    // is never read on a 12-hour clock, so a datetime field refuses it.
    if (!new RegExp(`^${clock}${withTime ? '' : '(?:\\s*(?:[ap]\\.?m\\.?|ص|م))?'}\\s*$`, 'i').test(rest)) return null;
    const parts: Record<string, number> = {};
    order.forEach((tok, i) => m[i + 1] != null && (parts[tok] = Number(m[i + 1])));
    y = parts.YYYY ?? (parts.YY != null ? 2000 + parts.YY : NaN);
    mo = parts.MM ?? parts.M;
    d = parts.DD ?? parts.D;
    h = parts.HH ?? parts.H ?? 0;
    mi = parts.mm ?? 0;
    se = parts.ss ?? 0;
  }
  if (!(y > 1900 && mo >= 1 && mo <= 12 && d >= 1 && d <= daysIn(y, mo))) return null;
  if (!(h <= 23 && mi <= 59 && se <= 59)) return null;
  const p2 = (n: number) => String(n).padStart(2, '0');
  const date = `${y}-${p2(mo)}-${p2(d)}`;
  return withTime ? `${date}T${p2(h)}:${p2(mi)}:${p2(se)}+04:00` : date;
}

/** A number cell read: its value (null when empty), or why it could not be read. */
export type NumberRead =
  | { value: number | null }
  | { error: 'decimal' | 'not_number' }
  | { error: 'currency'; sign: string }
  | { error: 'two_signs'; mark: 'CR' | 'DR' };

/**
 * "1,234.50", "AED 1 234.50", "(500.00)", "500 DR", "١٬٢٣٤٫٥٠" → number. Empty, or only a currency or
 * brackets → null. `decimal` is the file's decimal sign; a cell written the other way ("1.234,50" or
 * "1,5" when it is ".") is refused rather than guessed, since a wrong guess scales the amount.
 * The sign is read from one place: CR after the amount is money in, DR money out, and brackets or a
 * minus money out. A cell with both ("(500.00) CR", "(500.00) DR", "-500 CR") is refused as unclear
 * rather than one of them being picked, since "(500.00) CR" says out and in at once.
 */
export function readNumber(s: string, decimal: Decimal = '.'): NumberRead {
  const v = latin(String(s ?? '')).trim();
  if (!v || v === '-') return { value: null };
  const group = decimal === '.' ? ',' : '.';
  const mark = /(CR|DR)$/i.exec(v)?.[1].toUpperCase() as 'CR' | 'DR' | undefined;
  let neg = mark === 'DR';
  let signed = false; // brackets or a minus in the cell itself
  // ٫ is always the decimal sign and ٬ always the thousands sign, whichever the file uses otherwise.
  let t = v
    .replace(/\u066B/g, decimal)
    .replace(/\u066C/g, group)
    .replace(/AED|درهم|CR$|DR$/gi, '')
    .trim();
  // Brackets mean an amount out. They are read once the currency is gone, so "AED (500.00)" and
  // "(500.00) AED" count as minus as "(AED 500.00)" does. A bracket left without its partner is not a number.
  if (/^\(.*\)$/.test(t)) (neg = signed = true), (t = t.slice(1, -1).trim());
  // A currency sign this import does not know ("د.إ 1,234.50", "1,234.50 SAR") is named, rather than
  // being taken for a decimal-sign problem because of the dot in it.
  const sign = /^([\p{L}\p{Sc}][\p{L}\p{Sc}.]*)\s*[-+]?[\d.,]/u.exec(t)?.[1] || /[\d.,]\s*([\p{L}\p{Sc}][\p{L}\p{Sc}.]*)$/u.exec(t)?.[1];
  if (sign && !/^e$/i.test(sign)) return { error: 'currency', sign };
  t = t.replace(/\s/g, '');
  if (/[()]/.test(t)) return { error: 'not_number' };
  if (t.startsWith('-')) (neg = signed = true), (t = t.slice(1));
  else if (t.startsWith('+')) t = t.slice(1);
  if (!t) return { value: null };
  const dec = t.indexOf(decimal);
  const grp = t.lastIndexOf(group);
  if (dec >= 0 && t.lastIndexOf(decimal) !== dec) return { error: 'decimal' }; // 1.234.567 when "." is the decimal sign
  if (grp >= 0) {
    if (dec >= 0 && grp > dec) return { error: 'decimal' }; // 1.234,50 when "." is the decimal sign
    if (!/^\d{3}$/.test(t.slice(grp + 1, dec >= 0 ? dec : undefined))) return { error: 'decimal' }; // 1,5 or 1,23
  }
  const plain = t.split(group).join('').replace(decimal, '.');
  if (!/^(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(plain)) return { error: 'not_number' };
  const n = Number(plain);
  if (signed && mark) return { error: 'two_signs', mark };
  return Number.isFinite(n) ? { value: neg ? -n : n } : { error: 'not_number' };
}

/** readNumber's value, or undefined when the cell is not a number it can read. */
export function parseNumber(s: string, decimal: Decimal = '.'): number | null | undefined {
  const r = readNumber(s, decimal);
  return 'error' in r ? undefined : r.value;
}

const MAX_BAD = 20;

/** All lines of the file, read and sorted. Throws ImportFileError with a message people can act on. */
export async function parseFile(
  def: ImportDef,
  name: string,
  buf: Buffer,
): Promise<{ lines: ParsedLine[]; skipped: number; headers: string[]; encoding: TextEncodingId | null; unreadable: { row: number; column: string; value: string }[] }> {
  const { rows, xlsx, encoding } = await readRows(def, name, buf);
  const unreadable: { row: number; column: string; value: string }[] = [];
  const h = headerIndex(def, rows.map((r) => r.cells));
  if (h < 0)
    throw new ImportFileError(
      `This does not look like a ${def.name.en.toLowerCase()}: no row has the columns ${def.header.join(', ')}.`,
      `لا يبدو أن هذا الملف «${def.name.ar || def.name.en}»: لا يوجد فيه صف يضم الأعمدة ${def.header.join('، ')}.`,
    );
  const headers = rows[h].cells.map((x) => String(x).trim());
  // A workbook keeps numbers as numbers, always written with ".", so the decimal sign only applies to text files.
  const decimal: Decimal = xlsx ? '.' : def.decimal;
  const group = decimal === '.' ? ',' : '.';
  const index = new Map(headers.map((x, i) => [norm(x), i] as const));
  const colOf: Record<string, number> = {};
  const missing: string[] = [];
  for (const [field, c] of Object.entries(def.columns)) {
    const i = c.from.map((f) => index.get(norm(f))).find((x) => x != null);
    if (i == null) missing.push(c.from[0]);
    else colOf[field] = i;
  }
  if (missing.length === Object.keys(def.columns).length)
    throw new ImportFileError(`None of the expected columns were found (${missing.join(', ')}).`, `لم يُعثر على أي من الأعمدة المتوقعة (${missing.join('، ')}).`);
  const lines: ParsedLine[] = [];
  // Every date or number that cannot be read, so one upload names them all (issue 790).
  const bad: { en: string; ar: string }[] = [];
  let skipped = 0;
  for (let r = h + 1; r < rows.length; r++) {
    if (lines.length >= MAX_LINES)
      throw new ImportFileError(`The file has more than ${MAX_LINES} lines. Split it and import each part.`, `في الملف أكثر من ${MAX_LINES} بند. قسّمه واستورد كل جزء على حدة.`);
    const { n, cells: row } = rows[r];
    const data: Record<string, any> = {};
    const raw: Record<string, string> = {};
    const lost: { row: number; column: string; value: string }[] = [];
    for (const [field, c] of Object.entries(def.columns)) {
      const i = colOf[field];
      if (i == null) continue;
      const cell = String(row[i] ?? '').trim().slice(0, MAX_CELL);
      raw[headers[i]] = cell;
      if (c.type === 'number') {
        const num = readNumber(cell, decimal);
        if ('error' in num) {
          const col = headers[i];
          const [en, ar] =
            num.error === 'currency'
              ? [
                  `Row ${n}: “${cell}” in ${col} has “${num.sign}” in it, a currency or word this import does not read. Amounts may carry AED or درهم, or CR or DR after them.`,
                  `السطر ${n}: «${cell}» في العمود ${col} فيه «${num.sign}»، وهي عملة أو كلمة لا يقرؤها هذا الاستيراد. يمكن أن يرافق المبلغ AED أو درهم، أو CR أو DR بعده.`,
                ]
              : num.error === 'two_signs'
                ? num.mark === 'CR'
                  ? [
                      `Row ${n}: “${cell}” in ${col} is unclear: brackets or a minus mean money out, but CR means money in. Keep only one: CR for money in, or brackets for money out.`,
                      `السطر ${n}: «${cell}» في العمود ${col} غير واضح: القوسان أو علامة السالب تعني مبلغًا خارجًا، وCR (دائن) تعني مبلغًا داخلًا. أبقِ واحدة منهما: CR لمبلغ داخل، أو القوسين لمبلغ خارج.`,
                    ]
                  : [
                      `Row ${n}: “${cell}” in ${col} is unclear: it marks money out twice, with brackets or a minus and with DR. Keep only one of them.`,
                      `السطر ${n}: «${cell}» في العمود ${col} غير واضح: فيه علامتان لمبلغ خارج، القوسان أو علامة السالب، وDR (مدين). أبقِ واحدة منهما.`,
                    ]
                : num.error === 'decimal'
                  ? xlsx
                    ? [
                        `Row ${n}: “${cell}” in ${col} is unclear. In an Excel file, a number kept as text is read with “.” as the decimal sign and “,” between thousands.`,
                        `السطر ${n}: «${cell}» في العمود ${col} غير واضح. في ملف Excel يُقرأ الرقم المحفوظ نصًا بـ«.» فاصلةً عشرية و«,» بين الآلاف.`,
                      ]
                    : [
                        `Row ${n}: “${cell}” in ${col} is unclear. This import reads “${decimal}” as the decimal sign and “${group}” between thousands.`,
                        `السطر ${n}: «${cell}» في العمود ${col} غير واضح. يقرأ هذا الاستيراد «${decimal}» فاصلةً عشرية و«${group}» بين الآلاف.`,
                      ]
                  : [`Row ${n}: “${cell}” in ${col} is not a number.`, `السطر ${n}: «${cell}» في العمود ${col} ليس رقمًا.`];
          bad.push({ en, ar });
          continue;
        }
        data[field] = num.value;
      } else if (c.type === 'date' || c.type === 'datetime') {
        const d = parseDate(cell, c.date_format || def.dateFormat, c.type === 'datetime');
        if (cell && !d) {
          bad.push({
            en: `Row ${n}: “${cell}” in ${headers[i]} is not a date in the form ${c.date_format || def.dateFormat}.`,
            ar: `السطر ${n}: «${cell}» في العمود ${headers[i]} ليس تاريخًا بالصيغة ${c.date_format || def.dateFormat}.`,
          });
          continue;
        }
        data[field] = d;
      } else {
        data[field] = cell || null;
        if (cell && unreadableCell(cell)) lost.push({ row: n, column: headers[i], value: cell });
      }
    }
    if (Object.values(data).every((v) => v == null)) continue;
    if (def.skip.some((s) => s.re.test(String(data[s.field] ?? '')))) {
      skipped++;
      continue;
    }
    let type: string | null = null;
    for (const c of def.classify) {
      if (!matches(data, c.when)) continue;
      const m = c.re.exec(String(data[c.field] ?? ''));
      if (!m) continue;
      type = c.type;
      for (const [k, v] of Object.entries(m.groups || {})) if (v != null && v !== '') data[k] = v.trim();
      break;
    }
    if (def.typeField) data[def.typeField] = type;
    lines.push({ n, raw, data, type });
    unreadable.push(...lost);
  }
  if (bad.length === 1) throw new ImportFileError(bad[0].en, bad[0].ar);
  if (bad.length)
    throw new ImportFileError(
      `${bad.length} cells cannot be read${bad.length > MAX_BAD ? `; the first ${MAX_BAD} are below` : ''}. Correct them and choose the file again.`,
      `في الملف خلايا لا تُقرأ (${bad.length})${bad.length > MAX_BAD ? `، وأولها ${MAX_BAD} أدناه` : ''}. صحّحها ثم اختر الملف مرة أخرى.`,
      bad.slice(0, MAX_BAD),
    );
  return { lines, skipped, headers, encoding, unreadable };
}
