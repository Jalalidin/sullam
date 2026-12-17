// An Excel workbook from rows: one sheet per table, the first row bold and frozen with a filter,
// columns sized to their text. Numbers, amounts and dates as people write them ("1,250.50", "AED 45,000",
// "١٬٢٥٠٫٥٠", "15%", "2026-11-14", "15/12/2026") become real values Excel can add up and sort, shown as they
// were written (server/numbers.ts, issue 641); a cell that starts with "=" is a formula. Formulas are
// worked out here too (formula.ts) so the file carries their results; Excel recalculates on opening. A text
// cell a formula reads as a number is noted, for create_file's reply. Sheets that are mostly Arabic run right to left.
import JSZip from 'jszip';
import { isArabicText } from '../kb/text.ts';
import { latinNumber, readWritten } from '../numbers.ts';
import { esc } from './docx.ts';
import { evaluateSheet, XlError, type TextRead, type Val } from './formula.ts';

export type Cell = string | number | boolean | null | undefined;
export interface SheetIn {
  name?: string;
  rows: Cell[][];
}

// Style numbers in styles.xml below. Other number formats get a style of their own after these (Styles).
const S = { header: 1, wrap: 2, percent: 3, percent2: 4, date: 5, thousands: 6, thousands2: 7 };
const FIXED: Record<string, number> = { '0%': S.percent, '0.00%': S.percent2, 'yyyy\\-mm\\-dd': S.date, '#,##0': S.thousands, '#,##0.00': S.thousands2 };

/** The number formats a workbook uses: the fixed ones above, then one style per other format, in the order met. */
class Styles {
  custom: string[] = [];
  of(format: string | null): number {
    if (!format) return 0;
    if (FIXED[format]) return FIXED[format];
    let i = this.custom.indexOf(format);
    if (i < 0) i = this.custom.push(format) - 1;
    return 8 + i;
  }
  xml() {
    const fmts = ['yyyy\\-mm\\-dd', ...this.custom].map((f, i) => `<numFmt numFmtId="${164 + i}" formatCode="${esc(f)}"/>`).join('');
    const xfs = this.custom.map((_, i) => `<xf numFmtId="${165 + i}" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>`).join('');
    // Functions, not strings, as replacements: a format such as "$"#,##0 holds "$&", which a string would expand.
    return STYLES.replace('<numFmts count="1">' + '<numFmt numFmtId="164" formatCode="yyyy\\-mm\\-dd"/>', () => `<numFmts count="${1 + this.custom.length}">${fmts}`)
      .replace('<cellXfs count="8">', () => `<cellXfs count="${8 + this.custom.length}">`)
      .replace('</cellXfs>', () => `${xfs}</cellXfs>`);
  }
}

const colName = (i: number) => {
  let s = '';
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
};

interface Out {
  xml: string;
  width: number;
  /** What the cell holds, for working out formulas. */
  val?: Val;
  /** A formula, without its "=": its XML is written once its result is known. */
  formula?: string;
}

/** One cell as Excel stores it. */
function cellXml(ref: string, v: Cell, head: boolean, reference: boolean, styles: Styles): Out {
  if (v == null || v === '') return { xml: '', width: 0 };
  const style = (s: number) => (head ? ` s="${S.header}"` : s ? ` s="${s}"` : '');
  if (typeof v === 'number' && Number.isFinite(v)) return { xml: `<c r="${ref}"${style(0)}><v>${v}</v></c>`, width: String(v).length, val: v };
  if (typeof v === 'boolean') return { xml: `<c r="${ref}" t="b"${style(0)}><v>${v ? 1 : 0}</v></c>`, width: 5, val: v };
  const s = String(v);
  const t = s.trim();
  if (!head) {
    if (/^=[^=]/.test(t)) return { xml: '', width: 10, formula: t.slice(1) };
    // In a column of clause or version numbers, 4.1 and 4.10 are different things: they keep their spelling.
    // Long digit strings (phone numbers, IDs) and numbers with a leading zero stay text too (server/numbers.ts).
    const w = reference && /^-?\d+\.\d+$/.test(latinNumber(t)) ? null : readWritten(t);
    if (w) {
      const st = styles.of(w.format);
      const value = Math.round(w.value * 1e10) / 1e10;
      return { xml: `<c r="${ref}"${st ? ` s="${st}"` : ''}><v>${value}</v></c>`, width: w.kind === 'date' ? Math.max(10, t.length) : t.length, val: value };
    }
    if (t === 'TRUE' || t === 'FALSE') return { xml: `<c r="${ref}" t="b"><v>${t === 'TRUE' ? 1 : 0}</v></c>`, width: 5, val: t === 'TRUE' };
  }
  const long = s.length > 60 || s.includes('\n');
  return { xml: `<c r="${ref}" t="inlineStr"${style(long ? S.wrap : 0)}><is><t xml:space="preserve">${esc(s)}</t></is></c>`, width: Math.max(...s.split('\n').map((l) => l.length)), val: s };
}

/** A formula cell with its worked-out result, when there is one. */
function formulaXml(ref: string, f: string, v: Val | XlError | undefined) {
  const fx = `<f>${esc(f)}</f>`;
  if (v === undefined) return `<c r="${ref}">${fx}</c>`;
  if (v instanceof XlError) return `<c r="${ref}" t="e">${fx}<v>${esc(v.message)}</v></c>`;
  if (typeof v === 'boolean') return `<c r="${ref}" t="b">${fx}<v>${v ? 1 : 0}</v></c>`;
  if (typeof v === 'string') return `<c r="${ref}" t="str">${fx}<v>${esc(v)}</v></c>`;
  return `<c r="${ref}">${fx}<v>${Math.round(v * 1e10) / 1e10}</v></c>`;
}

/** Sheet names Excel accepts: at most 31 characters, none of []:*?/\ and each different. */
function sheetNames(sheets: SheetIn[]) {
  const seen = new Set<string>();
  return sheets.map((s, i) => {
    let base = String(s.name || '').replace(/[[\]:*?/\\]/g, ' ').replace(/^'+|'+$/g, '').replace(/\s+/g, ' ').trim().slice(0, 31) || `Sheet${i + 1}`;
    let name = base;
    for (let n = 2; seen.has(name.toLowerCase()); n++) name = `${base.slice(0, 31 - String(n).length - 1)} ${n}`;
    seen.add(name.toLowerCase());
    return name;
  });
}

export const MAX_CELLS = 500_000;

/** A text cell a formula read as a number: "B3 "AED 45,000" is text, so the formula in D3 leaves it out". */
function textNote(sheet: string | null, at: string, value: string, formula: string, how: TextRead['how']) {
  const shown = value.length > 40 ? value.slice(0, 39) + '…' : value;
  const where = sheet ? `${sheet}!` : '';
  return how === 'error' ? `${where}${at} "${shown}" is text, so ${where}${formula} shows #VALUE!` : `${where}${at} "${shown}" is text, so the formula in ${where}${formula} leaves it out`;
}

export async function makeXlsx(sheets: SheetIn[], o: { title: string; author?: string; notes?: string[] }): Promise<Buffer> {
  if (!sheets.length) sheets = [{ name: 'Sheet1', rows: [] }];
  const names = sheetNames(sheets);
  const z = new JSZip();
  const filters: string[] = [];
  const styles = new Styles();
  sheets.forEach((sh, si) => {
    const rows = sh.rows.map((r) => (Array.isArray(r) ? r : [r as Cell]));
    const cols = Math.max(0, ...rows.map((r) => r.length));
    // A first row of words over a table is a header: bold, kept in view, with a filter.
    const head = rows.length > 1 && rows[0].length > 0 && rows[0].every((c) => typeof c === 'string' && c.trim() && !/^-?[\d,.]+%?$/.test(c.trim()));
    // In a register, 4.1 and 4.10 can name different clauses. A multi-part
    // identifier like 2.10.1 also signals a reference column without a heading.
    const references = new Set<number>();
    const label = /^(clause|article|version|reference|المادة|البند|الإصدار|المرجع)$/i;
    rows.forEach((row, ri) => row.forEach((v, ci) => {
      if (typeof v !== 'string') return;
      if (head ? ri === 0 && label.test(v.trim()) : /^\d+(?:\.\d+){2,}$/.test(v.trim())) references.add(ci);
    }));
    const widths = new Array(cols).fill(0);
    const grid = rows.map((r, ri) =>
      r.map((v, ci) => {
        const c = cellXml(`${colName(ci)}${ri + 1}`, v, head && ri === 0, references.has(ci), styles);
        widths[ci] = Math.max(widths[ci], c.width + (head && ri === 0 ? 2 : 0));
        return c;
      }),
    );
    const formulas = grid.flatMap((r, ri) => r.flatMap((c, ci) => (c.formula ? [{ r: ri, c: ci, src: c.formula }] : [])));
    const seen = new Set<string>();
    const results = formulas.length
      ? evaluateSheet({ value: (r, c) => { const x = grid[r]?.[c]; return !x ? null : x.formula ? { formula: x.formula } : x.val ?? null; } }, formulas, (t) => {
          const key = `${t.r},${t.c},${t.at.r},${t.at.c}`;
          if (!o.notes || seen.has(key)) return;
          seen.add(key);
          o.notes.push(textNote(sheets.length > 1 ? names[si] : null, `${colName(t.at.c)}${t.at.r + 1}`, t.value, `${colName(t.c)}${t.r + 1}`, t.how));
        })
      : new Map<string, Val | XlError>();
    const data = grid
      .map((r, ri) => `<row r="${ri + 1}">${r.map((c, ci) => (c.formula ? formulaXml(`${colName(ci)}${ri + 1}`, c.formula, results.get(`${ri},${ci}`)) : c.xml)).join('')}</row>`)
      .join('');
    const rtl = isArabicText(rows.slice(0, 50).flat().filter((c) => typeof c === 'string').join(' '));
    const range = cols && rows.length ? `A1:${colName(cols - 1)}${rows.length}` : null;
    if (head && range) filters.push(`<definedName name="_xlnm._FilterDatabase" localSheetId="${si}" hidden="1">'${names[si].replace(/'/g, "''")}'!$A$1:$${colName(cols - 1)}$${rows.length}</definedName>`);
    z.file(
      `xl/worksheets/sheet${si + 1}.xml`,
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">${range ? `<dimension ref="${range}"/>` : ''}<sheetViews><sheetView workbookViewId="0"${rtl ? ' rightToLeft="1"' : ''}${si === 0 ? ' tabSelected="1"' : ''}>${head ? '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="A2" sqref="A2"/>' : ''}</sheetView></sheetViews><sheetFormatPr defaultRowHeight="15"/>${cols ? `<cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${Math.min(60, Math.max(8, Math.ceil(w * 1.1) + 2))}" customWidth="1"/>`).join('')}</cols>` : ''}<sheetData>${data}</sheetData>${head && range ? `<autoFilter ref="${range}"/>` : ''}</worksheet>`,
    );
  });
  z.file(
    '[Content_Types].xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${sheets
      .map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`)
      .join('')}<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/><Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/></Types>`,
  );
  z.file(
    '_rels/.rels',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/></Relationships>`,
  );
  z.file(
    'xl/workbook.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><bookViews><workbookView/></bookViews><sheets>${names
      .map((n, i) => `<sheet name="${esc(n)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`)
      .join('')}</sheets>${filters.length ? `<definedNames>${filters.join('')}</definedNames>` : ''}<calcPr calcId="191029" fullCalcOnLoad="1"/></workbook>`,
  );
  z.file(
    'xl/_rels/workbook.xml.rels',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets
      .map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`)
      .join('')}<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`,
  );
  z.file('xl/styles.xml', styles.xml());
  const at = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
  z.file(
    'docProps/core.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:dcmitype="http://purl.org/dc/dcmitype/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>${esc(o.title)}</dc:title>${o.author ? `<dc:creator>${esc(o.author)}</dc:creator>` : ''}<dcterms:created xsi:type="dcterms:W3CDTF">${at}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">${at}</dcterms:modified></cp:coreProperties>`,
  );
  z.file('docProps/app.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>Sullam</Application></Properties>`);
  return z.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

const STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="1"><numFmt numFmtId="164" formatCode="yyyy\\-mm\\-dd"/></numFmts><fonts count="2"><font><sz val="11"/><name val="Calibri"/><family val="2"/></font><font><b/><sz val="11"/><name val="Calibri"/><family val="2"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFF2F2F2"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border><border><left/><right/><top/><bottom style="thin"><color rgb="FFBFBFBF"/></bottom><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="8"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1"/><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf><xf numFmtId="9" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="10" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="3" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="4" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;
