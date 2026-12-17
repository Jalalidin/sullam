// What create_file makes: the tool's arguments (a name, the text, or rows for a workbook) turned
// into the bytes of the file. The kind follows the name's extension.
import path from 'node:path';
import { detectCsvDelimiter, parseCsvRows } from '../kb/ingest.ts';
import { isArabicText } from '../kb/text.ts';
import { docxLabel } from '../labels.ts';
import { makeDocx, titleOf } from './docx.ts';
import { clean, tables } from './markdown.ts';
import { MAX_CELLS, makeXlsx, type Cell, type SheetIn } from './xlsx.ts';

/** Plain-text files Sullam writes as they are (create_file, and write_file in a shared folder). */
export const TEXT_EXT = new Set(['', '.md', '.markdown', '.txt', '.text', '.csv', '.tsv', '.json', '.jsonl', '.html', '.htm', '.svg', '.xml', '.yaml', '.yml', '.toml', '.ini', '.css', '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.py', '.rb', '.go', '.rs', '.java', '.sql', '.sh', '.ics', '.vtt', '.srt', '.log', '.tex', '.rtf']);
export const MADE_EXT = new Set([...TEXT_EXT, '.docx', '.xlsx']);
export const MAX_TEXT = 2_000_000;

export class MakeError extends Error {}

export interface Made {
  name: string;
  buf: Buffer;
  /** The text behind it, for reading it back when no reader takes the file (a drawing). */
  text: string;
  /** For the step log: "3 sheets, 120 rows", "4 pages of text". */
  about: string;
  /** What the model should look at before the person does: a text cell a formula reads as a number (issue 641). */
  notes?: string[];
}

const csvCell = (v: Cell) => {
  const s = v == null ? '' : String(v);
  return /[",\n\r]|^\s|\s$/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const toCsv = (rows: Cell[][], sep = ',') => rows.map((r) => r.map((c) => (sep === '\t' ? String(c ?? '').replace(/[\t\n\r]+/g, ' ') : csvCell(c))).join(sep)).join('\n') + '\n';

/** Rows from text: Markdown tables if there are any, otherwise delimited text. */
function sheetsFromText(text: string): SheetIn[] {
  const t = tables(text);
  if (t.length) return t.map((x) => ({ name: x.heading ? clean(x.heading) : undefined, rows: x.rows.map((r) => r.map((c) => clean(c))) }));
  return [{ rows: parseCsvRows(text, detectCsvDelimiter(text)) }];
}

function sheetsFromArgs(raw: unknown): SheetIn[] | null {
  if (!Array.isArray(raw) || !raw.length) return null;
  return raw.map((s: any, i) => {
    const rows = Array.isArray(s?.rows) ? s.rows : Array.isArray(s) ? s : [];
    return { name: typeof s?.name === 'string' ? s.name : `Sheet${i + 1}`, rows: rows.map((r: any) => (Array.isArray(r) ? r : r && typeof r === 'object' ? Object.values(r) : [r])) };
  });
}

const cellCount = (sheets: SheetIn[]) => sheets.reduce((n, s) => n + s.rows.reduce((m, r) => m + r.length, 0), 0);
const rowWords = (n: number) => `${n} ${n === 1 ? 'row' : 'rows'}`;

export async function makeFile(args: any, author?: string): Promise<Made> {
  let name = path.basename(String(args?.name || '').replace(/\\/g, '/')).replace(/[\u0000-\u001f\u007f:]/g, ' ').trim();
  const sheetsArg = sheetsFromArgs(args?.sheets);
  if (!name) throw new MakeError('Give the file a name with its kind, e.g. "Trip plan.docx" or "Budget 2027.xlsx".');
  let ext = path.extname(name).toLowerCase();
  if (!ext || !MADE_EXT.has(ext)) {
    if (ext && !MADE_EXT.has(ext) && ext.length <= 6 && !/\s/.test(ext))
      throw new MakeError(`Sullam does not make ${ext} files. It makes Word (.docx), Excel (.xlsx), Markdown (.md), text (.txt), CSV (.csv), JSON (.json), web pages (.html), drawings (.svg) and other plain-text files (.ics, .py, …).`);
    ext = sheetsArg ? '.xlsx' : '.md';
    name += ext;
  }
  name = name.slice(0, 140);
  const content = typeof args?.content === 'string' ? args.content : '';
  if (content.length > MAX_TEXT) throw new MakeError(`The text is longer than ${MAX_TEXT.toLocaleString('en')} characters. Split it into more than one file.`);
  const base = path.basename(name, ext);

  if (ext === '.docx') {
    if (!content.trim()) throw new MakeError('Give content: the document in Markdown (# headings, paragraphs, lists, | tables |).');
    // A file that is mostly Arabic runs right to left as a whole, so a line that is mostly a Latin name
    // still follows the letter (issue 802). An English file is left to each paragraph.
    const buf = await makeDocx(content, { title: titleOf(content, base), author, label: docxLabel(content), rtl: isArabicText(content) });
    return { name, buf, text: content, about: `${content.trim().split(/\s+/).length} words` };
  }
  if (ext === '.xlsx') {
    const sheets = sheetsArg || (content.trim() ? sheetsFromText(content) : null);
    if (!sheets || !sheets.some((s) => s.rows.length)) throw new MakeError('Give sheets ([{ name, rows: [[…], …] }]) or content as CSV or a Markdown table.');
    if (cellCount(sheets) > MAX_CELLS) throw new MakeError(`That is more than ${MAX_CELLS.toLocaleString('en')} cells. Split it into more than one workbook.`);
    const notes: string[] = [];
    const buf = await makeXlsx(sheets, { title: base, author, notes });
    const rows = sheets.reduce((n, s) => n + s.rows.length, 0);
    return { name, buf, text: sheets.map((s) => `## ${s.name || 'Sheet'}\n${toCsv(s.rows)}`).join('\n'), about: sheets.length > 1 ? `${sheets.length} sheets, ${rowWords(rows)}` : rowWords(rows), ...(notes.length ? { notes } : {}) };
  }

  let text = content;
  if (ext === '.csv' || ext === '.tsv') {
    const sep = ext === '.tsv' ? '\t' : ',';
    if (sheetsArg) text = toCsv(sheetsArg[0].rows, sep);
    else if (tables(content).length) text = toCsv(sheetsFromText(content)[0].rows, sep);
    if (!text.trim()) throw new MakeError('Give content (the rows as CSV or a Markdown table) or sheets.');
  } else if (ext === '.json' || ext === '.jsonl') {
    if (ext === '.json') {
      if (!content.trim() && sheetsArg) text = JSON.stringify(sheetsArg.length === 1 ? sheetsArg[0].rows : sheetsArg, null, 2);
      else
        try {
          text = JSON.stringify(JSON.parse(content), null, 2);
        } catch (e) {
          throw new MakeError(`content is not valid JSON: ${(e as Error).message}`);
        }
    }
  } else if (ext === '.html' || ext === '.htm') {
    if (!content.trim()) throw new MakeError('Give content: the page in HTML.');
    // A fragment gets a page around it, so it opens the same in any browser.
    if (!/<html[\s>]/i.test(content))
      text = `<!doctype html>\n<html lang="${/[؀-ۿ]/.test(content) ? 'ar' : 'en'}" dir="auto">\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n<title>${base.replace(/[<&]/g, ' ')}</title>\n<style>body{font:16px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;max-width:860px;margin:2rem auto;padding:0 1rem}table{border-collapse:collapse}td,th{border:1px solid #ccc;padding:.3rem .6rem}</style>\n</head>\n<body>\n${content}\n</body>\n</html>\n`;
  } else if (ext === '.svg') {
    const at = content.search(/<svg[\s>]/i);
    if (at < 0) throw new MakeError('content must be an SVG drawing: <svg …>…</svg>.');
    text = content.slice(at);
    if (!/<svg[^>]*\sxmlns=/i.test(text)) text = text.replace(/<svg/i, '<svg xmlns="http://www.w3.org/2000/svg"');
  } else if (!content.trim()) throw new MakeError('Give content: the text of the file.');
  if (!text.endsWith('\n')) text += '\n';
  // Excel reads a CSV as UTF-8 only when it starts with the byte-order mark.
  const bom = (ext === '.csv' || ext === '.tsv') && /[^\x00-\x7f]/.test(text) ? '﻿' : '';
  const lines = text.replace(/\n$/, '').split('\n').length;
  return { name, buf: Buffer.from(bom + text, 'utf8'), text, about: ext === '.csv' || ext === '.tsv' ? rowWords(lines) : `${lines} ${lines === 1 ? 'line' : 'lines'}` };
}
