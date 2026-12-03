// Reading an import file into lines: find the header row, map columns to fields, convert numbers
// and dates, drop the lines the definition skips and sort the rest by kind (classify).
import { extractXlsx } from '../kb/formats.ts';
import { matches } from '../modules/dashboard-def.ts';
import type { ImportDef } from './types.ts';

export const MAX_IMPORT_BYTES = 10 * 1024 * 1024;
export const MAX_LINES = 5000;
const MAX_CELL = 2000; // patterns only ever see this much of a cell

export interface ParsedLine {
  n: number; // row number in the file (1-based, as a spreadsheet shows it)
  raw: Record<string, string>; // header → cell, for the preview's "as in the file"
  data: Record<string, any>;
  type: string | null;
}

export class ImportFileError extends Error {}

/** CSV with quotes, doubled quotes, CRLF, a BOM, and comma, semicolon or tab separators. */
export function parseCsv(text: string): string[][] {
  const src = text.replace(/^\uFEFF/, '');
  const first = src.slice(0, src.indexOf('\n') < 0 ? src.length : src.indexOf('\n'));
  const counts = [',', ';', '\t'].map((d) => [d, first.split(d).length] as const).sort((a, b) => b[1] - a[1]);
  const sep = counts[0][1] > 1 ? counts[0][0] : ',';
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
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
      if (row.some((c) => c.trim())) rows.push(row);
      row = [];
      if (rows.length > MAX_LINES + 50) break;
    } else cell += ch;
  }
  row.push(cell);
  if (row.some((c) => c.trim())) rows.push(row);
  return rows;
}

const norm = (s: string) => String(s || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

/** The rows of a CSV or Excel file. For workbooks, the first sheet that has the header. */
export async function readRows(def: ImportDef, name: string, buf: Buffer): Promise<string[][]> {
  if (buf.byteLength > MAX_IMPORT_BYTES) throw new ImportFileError(`The file is larger than ${MAX_IMPORT_BYTES / 1024 / 1024} MB.`);
  const isXlsx = def.format === 'xlsx' || (def.format === 'auto' && (/\.xlsx$/i.test(name) || buf.subarray(0, 2).toString() === 'PK'));
  if (isXlsx) {
    const sheets = await extractXlsx(buf, MAX_LINES + 50).catch((e) => {
      throw new ImportFileError((e as Error).message);
    });
    return sheets.find((s) => headerIndex(def, s.rows) >= 0)?.rows || sheets[0].rows;
  }
  if (/\.(xls|pdf|docx?)$/i.test(name)) throw new ImportFileError('Save the file as CSV or Excel (.xlsx) and try again.');
  return parseCsv(buf.toString('utf8'));
}

export function headerIndex(def: ImportDef, rows: string[][]) {
  if (!def.header.length) return 0;
  const want = def.header.map(norm);
  return rows.slice(0, 40).findIndex((r) => {
    const cells = new Set(r.map(norm));
    return want.every((w) => cells.has(w));
  });
}

/** "DD/MM/YYYY HH:mm" and friends → ISO. Also accepts ISO and Excel's "YYYY-MM-DD HH:mm". */
export function parseDate(s: string, fmt: string, withTime: boolean): string | null {
  const v = String(s || '').trim();
  if (!v) return null;
  const iso = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?/.exec(v);
  let y: number, mo: number, d: number, h = 0, mi = 0, se = 0;
  if (iso) [y, mo, d, h, mi, se] = [+iso[1], +iso[2], +iso[3], +(iso[4] || 0), +(iso[5] || 0), +(iso[6] || 0)];
  else {
    const order: string[] = [];
    const re = new RegExp(
      '^' +
        fmt
          .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
          .replace(/YYYY|YY|MM|DD|HH|mm|ss|M|D|H/g, (tok) => {
            order.push(tok);
            return tok === 'YYYY' ? '(\\d{4})' : tok.length === 1 ? '(\\d{1,2})' : '(\\d{1,2})';
          })
          .replace(/\s+/g, '\\s+'),
    );
    const m = re.exec(v) || (withTime ? null : new RegExp(re.source.split('\\s+')[0]).exec(v));
    if (!m) return null;
    const parts: Record<string, number> = {};
    order.forEach((tok, i) => m[i + 1] != null && (parts[tok] = Number(m[i + 1])));
    y = parts.YYYY ?? (parts.YY != null ? 2000 + parts.YY : NaN);
    mo = parts.MM ?? parts.M;
    d = parts.DD ?? parts.D;
    h = parts.HH ?? parts.H ?? 0;
    mi = parts.mm ?? 0;
    se = parts.ss ?? 0;
  }
  if (!(mo >= 1 && mo <= 12 && d >= 1 && d <= 31 && y > 1900)) return null;
  const p2 = (n: number) => String(n).padStart(2, '0');
  const date = `${y}-${p2(mo)}-${p2(d)}`;
  return withTime ? `${date}T${p2(h)}:${p2(mi)}:${p2(se)}+04:00` : date;
}

/** "1,234.50", "AED 1 234.50", "(500.00)" → number. Empty → null. */
export function parseNumber(s: string): number | null | undefined {
  const v = String(s ?? '').trim();
  if (!v || v === '-') return null;
  const neg = /^\(.*\)$/.test(v) || /^-/.test(v) || /\bDR$/i.test(v);
  const n = Number(v.replace(/[()\s,]|AED|درهم|CR$|DR$/gi, '').replace(/^-/, ''));
  return Number.isFinite(n) ? (neg ? -n : n) : undefined;
}

/** All lines of the file, read and sorted. Throws ImportFileError with a message people can act on. */
export async function parseFile(def: ImportDef, name: string, buf: Buffer): Promise<{ lines: ParsedLine[]; skipped: number; headers: string[] }> {
  const rows = await readRows(def, name, buf);
  const h = headerIndex(def, rows);
  if (h < 0) throw new ImportFileError(`This does not look like a ${def.name.en.toLowerCase()}: no row has the columns ${def.header.join(', ')}.`);
  const headers = rows[h].map((x) => String(x).trim());
  const index = new Map(headers.map((x, i) => [norm(x), i] as const));
  const colOf: Record<string, number> = {};
  const missing: string[] = [];
  for (const [field, c] of Object.entries(def.columns)) {
    const i = c.from.map((f) => index.get(norm(f))).find((x) => x != null);
    if (i == null) missing.push(c.from[0]);
    else colOf[field] = i;
  }
  if (missing.length === Object.keys(def.columns).length) throw new ImportFileError(`None of the expected columns were found (${missing.join(', ')}).`);
  const lines: ParsedLine[] = [];
  let skipped = 0;
  for (let r = h + 1; r < rows.length; r++) {
    if (lines.length >= MAX_LINES) throw new ImportFileError(`The file has more than ${MAX_LINES} lines. Split it and import each part.`);
    const row = rows[r];
    const data: Record<string, any> = {};
    const raw: Record<string, string> = {};
    for (const [field, c] of Object.entries(def.columns)) {
      const i = colOf[field];
      if (i == null) continue;
      const cell = String(row[i] ?? '').trim().slice(0, MAX_CELL);
      raw[headers[i]] = cell;
      if (c.type === 'number') {
        const n = parseNumber(cell);
        if (n === undefined) throw new ImportFileError(`Row ${r + 1}: “${cell}” in ${headers[i]} is not a number.`);
        data[field] = n;
      } else if (c.type === 'date' || c.type === 'datetime') {
        const d = parseDate(cell, c.date_format || def.dateFormat, c.type === 'datetime');
        if (cell && !d) throw new ImportFileError(`Row ${r + 1}: “${cell}” in ${headers[i]} is not a date in the form ${c.date_format || def.dateFormat}.`);
        data[field] = d;
      } else data[field] = cell || null;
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
    lines.push({ n: r + 1, raw, data, type });
  }
  return { lines, skipped, headers };
}
