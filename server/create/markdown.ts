// The Markdown the model writes, read into blocks (headings, paragraphs, lists, tables, quotes, code)
// and inline runs (bold, italic, code, links). The Word writer lays these out; the Excel and CSV
// writers take the tables from them.

export interface Run {
  text: string;
  b?: boolean;
  i?: boolean;
  code?: boolean;
  link?: string;
}

export type Block =
  | { t: 'h'; level: number; text: string }
  | { t: 'p'; text: string }
  | { t: 'li'; ordered: boolean; depth: number; text: string; list: number }
  | { t: 'table'; rows: string[][]; heading: string | null }
  | { t: 'quote'; text: string }
  | { t: 'code'; text: string }
  | { t: 'hr' };

const LIST = /^(\s*)([-*+]|\d{1,3}[.)])\s+(.*)$/;
const RULE = /^\s{0,3}(-{3,}|\*{3,}|_{3,})\s*$/;
const TABLE_SEP = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;

/** The cells of one Markdown table row: "| a | b |" → ["a", "b"]. A "\|" stays in its cell. */
export function tableCells(line: string): string[] {
  const s = line.trim().replace(/^\|/, '').replace(/(?<!\\)\|$/, '');
  return s.split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, '|'));
}

export function blocks(src: string): Block[] {
  const lines = src.replace(/\r\n?/g, '\n').replace(/^﻿/, '').split('\n');
  const out: Block[] = [];
  let para: string[] = [];
  let quote: string[] = [];
  let listId = 0;
  let inList = false;
  let topOrdered = false;
  let lastHeading: string | null = null;
  const flush = () => {
    if (para.length) out.push({ t: 'p', text: para.join('\n') });
    if (quote.length) out.push({ t: 'quote', text: quote.join('\n') });
    para = [];
    quote = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fence = /^\s*(```|~~~)/.exec(line);
    if (fence) {
      flush();
      inList = false;
      const body: string[] = [];
      for (i++; i < lines.length && !lines[i].trim().startsWith(fence[1]); i++) body.push(lines[i]);
      out.push({ t: 'code', text: body.join('\n') });
      continue;
    }
    if (!line.trim()) {
      flush();
      // A blank line between items keeps the list going; anything else after it ends the list.
      continue;
    }
    const h = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
    if (h) {
      flush();
      inList = false;
      lastHeading = clean(h[2]);
      out.push({ t: 'h', level: h[1].length, text: h[2] });
      continue;
    }
    if (RULE.test(line) && !para.length) {
      flush();
      inList = false;
      out.push({ t: 'hr' });
      continue;
    }
    if (line.trim().startsWith('|') && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1])) {
      flush();
      inList = false;
      const rows = [tableCells(line)];
      for (i += 2; i < lines.length && lines[i].trim().startsWith('|'); i++) rows.push(tableCells(lines[i]));
      i--;
      out.push({ t: 'table', rows, heading: lastHeading });
      continue;
    }
    const li = LIST.exec(line);
    if (li) {
      flush();
      const indent = li[1].replace(/\t/g, '    ').length;
      const depth = Math.min(3, Math.floor(indent / 2));
      const ordered = /\d/.test(li[2]);
      // A bulleted list straight after a numbered one (or the other way round) is a new list.
      if (!inList || (depth === 0 && ordered !== topOrdered)) listId++;
      if (depth === 0) topOrdered = ordered;
      inList = true;
      out.push({ t: 'li', ordered, depth, text: li[3], list: listId });
      continue;
    }
    const q = /^\s{0,3}>\s?(.*)$/.exec(line);
    if (q) {
      if (para.length) flush();
      inList = false;
      quote.push(q[1]);
      continue;
    }
    // A line under a list item, indented: more of that item.
    const last = out[out.length - 1];
    if (inList && !para.length && /^\s{2,}\S/.test(line) && last?.t === 'li') {
      last.text += ' ' + line.trim();
      continue;
    }
    if (quote.length) flush();
    inList = false;
    para.push(line.trim());
  }
  flush();
  return out;
}

/** Markdown marks taken off: for names, headings used as sheet names, and plain cells. */
export const clean = (s: string) =>
  runs(s)
    .map((r) => r.text)
    .join('')
    .trim();

const INLINE = /(\*\*|__)(?=\S)([\s\S]+?)(?<=\S)\1|(?<![\w*])\*(?=\S)([^*]+?)(?<=\S)\*(?!\*)|(?<![\p{L}\p{N}_])_(?=\S)([^_]+?)(?<=\S)_(?![\p{L}\p{N}])|`([^`]+)`|\[([^\]]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/gu;

/** Inline Markdown into runs of text with their marks. */
export function runs(s: string, base: Omit<Run, 'text'> = {}): Run[] {
  const out: Run[] = [];
  let at = 0;
  INLINE.lastIndex = 0;
  const found = [...s.matchAll(INLINE)];
  for (const m of found) {
    if (m.index! > at) out.push({ ...base, text: unescape(s.slice(at, m.index)) });
    if (m[2] != null) out.push(...runs(m[2], { ...base, b: true }));
    else if (m[3] != null || m[4] != null) out.push(...runs(m[3] ?? m[4], { ...base, i: true }));
    else if (m[5] != null) out.push({ ...base, code: true, text: m[5] });
    else if (m[6] != null) out.push(...runs(m[6], { ...base, link: m[7] }));
    at = m.index! + m[0].length;
  }
  if (at < s.length) out.push({ ...base, text: unescape(s.slice(at)) });
  return out.filter((r) => r.text);
}

const unescape = (s: string) => s.replace(/\\([\\`*_{}[\]()#+\-.!|>~])/g, '$1');

/** Every Markdown table in the text, each with the heading above it. */
export const tables = (src: string) => blocks(src).filter((b): b is Extract<Block, { t: 'table' }> => b.t === 'table');
