// The text layer of one PDF page.
//
// Pages without Arabic are joined the way pdf.js hands the text over, as before. Pages with Arabic are
// repaired (issue 215), because the text layer of an Arabic PDF made by an office program or a browser
// comes back damaged:
//
// - A glyph that stands for two letters, the lam-alef ligature (لا لأ لإ لآ) that LibreOffice and Word
//   write, comes back with its two letters swapped: الأحمد is read as األحمد and الاحترام as االحترام,
//   so a search for the real word finds nothing. The text alone cannot say which «ال» is a swapped «لا»
//   (سالم and سلام are both words), but the page's drawing operations list every glyph with its letters,
//   so each damaged word is put back exactly, and a word that could also be a real word on the page is
//   left alone.
// - Arabic presentation forms (ﻟ ﺎ ﺦ ﻻ), which Chrome and other web printers write, become ordinary
//   letters, so they can be searched.
// - On a page that is mostly Arabic, each line is rebuilt from the position of each piece of text, from
//   right to left, with a space wherever the PDF only moved the pen. pdf.js's own order glues words to
//   numbers and brackets (هو12,500.75درهم), and on a browser-printed page gives each line backwards.
//   Pages that are mostly in a left-to-right language keep pdf.js's order.

export interface TextItem {
  str?: string;
  dir?: string;
  transform?: number[];
  width?: number;
  height?: number;
  hasEOL?: boolean;
}

const AR_LETTERS = /(?=\p{Script=Arabic})\p{L}/gu;
const LATIN_LETTERS = /\p{Script=Latin}/gu;
const AR_WORD = /(?:(?=\p{Script=Arabic})[\p{L}\p{M}])+/gu;
const AR_GLYPH = /^(?:(?=\p{Script=Arabic})[\p{L}\p{M}])+$/u;
const PRESENTATION = /[\uFB50-\uFDFF\uFE70-\uFEFE]/g;
const HAS_PRESENTATION = /[\uFB50-\uFDFF\uFE70-\uFEFE]/;

const count = (s: string, re: RegExp) => s.match(re)?.length ?? 0;

/** Arabic presentation forms (one shape of a letter, or a ligature) as the ordinary letters they stand for. */
export function foldPresentationForms(s: string): string {
  // The first and middle shapes of Persian yeh, and the first shape of heh, are drawn exactly like the
  // Arabic letters, and some fonts name them by the Persian or Urdu letter (ی, ھ), so an Arabic word comes
  // out as التاریخ or درھم. On a page with no letter only Persian, Urdu, Uyghur or Kurdish use, they are the
  // Arabic letters; on any other page they are left as they are.
  const out = s.replace(PRESENTATION, (c) => (AMBIGUOUS.has(c) ? c : c.normalize('NFKC')));
  if (/[\u0672-\u06BD\u06BF-\u06CB\u06CD-\u06D5\u06EE-\u06FF]/.test(out)) return out.replace(/[\uFBFE\uFBFF\uFBAC\uFBAD]/g, (c) => c.normalize('NFKC'));
  return out.replace(/[\uFBFE\uFBFF]/g, '\u064A').replace(/[\uFBAC\uFBAD\u06BE]/g, '\u0647');
}
const AMBIGUOUS = new Set(['\uFBFE', '\uFBFF', '\uFBAC', '\uFBAD']);

/** The page's text as pdf.js joins it: each piece in order, a line break where pdf.js marks the end of a line. */
export function joinItems(items: TextItem[]): string {
  return items
    .filter((it) => it.str != null)
    .map((it) => it.str + (it.hasEOL ? '\n' : ''))
    .join('');
}

// ---- swapped ligatures ---------------------------------------------------------------------------

/**
 * Damaged word → real word, from the glyphs drawn on a page. Each run is one word's glyphs in the order
 * they are drawn (left to right), each glyph given as the letters it stands for. pdf.js reverses a
 * right-to-left word letter by letter, so a glyph of two letters ends up backwards; reversing the glyphs
 * instead keeps each one whole. A damaged form that is also a real word on the page is not repaired.
 */
export function ligatureRepairs(runs: string[][]): Map<string, string> {
  const real = new Set<string>();
  const found = new Map<string, Set<string>>();
  for (const units of runs) {
    const word = [...units].reverse().join('');
    real.add(word);
    if (!units.some((u) => [...u].length > 1)) continue;
    const damaged = [...units.join('')].reverse().join('');
    if (damaged === word) continue;
    if (!found.has(damaged)) found.set(damaged, new Set());
    found.get(damaged)!.add(word);
  }
  const out = new Map<string, string>();
  for (const [damaged, words] of found) if (words.size === 1 && !real.has(damaged)) out.set(damaged, [...words][0]);
  return out;
}

/**
 * The runs of Arabic letter glyphs on a page, from its drawing operations (pdf.js `showText`, where each
 * glyph carries its letters and numbers are small moves of the pen). A space, anything that is not an
 * Arabic letter, or a move of a tenth of the type size or more ends a run.
 */
export function glyphRuns(fnArray: number[], argsArray: any[][], showText: number): string[][] {
  const runs: string[][] = [];
  for (let i = 0; i < fnArray.length; i++) {
    if (fnArray[i] !== showText) continue;
    const glyphs = argsArray[i]?.[0];
    if (!Array.isArray(glyphs)) continue;
    let run: string[] = [];
    const end = () => {
      if (run.length) runs.push(run);
      run = [];
    };
    for (const g of glyphs) {
      if (typeof g === 'number') {
        if (Math.abs(g) >= 100) end();
        continue;
      }
      const u = typeof g?.unicode === 'string' ? g.unicode : '';
      // Not `isSpace`: pdf.js sets it for any glyph whose code in the font is 32, and a font subset can give
      // that code to a letter.
      if (u && AR_GLYPH.test(u)) run.push(u);
      else end();
    }
    end();
  }
  return runs;
}

export function repairWords(s: string, repairs: Map<string, string>): string {
  return repairs.size ? s.replace(AR_WORD, (w) => repairs.get(w) ?? w) : s;
}

// ---- lines from positions ------------------------------------------------------------------------

interface Piece {
  s: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

const isLatinPiece = (s: string) => count(s, LATIN_LETTERS) > 0 && count(s, AR_LETTERS) === 0;

/** Whether most of the letters on the page are Arabic. */
export function mostlyArabic(items: TextItem[]): boolean {
  let ar = 0;
  let lat = 0;
  for (const it of items) {
    if (!it.str) continue;
    ar += count(it.str, AR_LETTERS);
    lat += count(it.str, LATIN_LETTERS);
  }
  return ar > 0 && ar >= lat;
}

/**
 * The page's lines rebuilt from where each piece of text sits. Pieces on one baseline make a line; a line
 * that is mostly Arabic reads from right to left, with any run of Latin words kept left to right; a space
 * goes wherever the gap between two pieces is wider than a sixth of the type size.
 *
 * A piece that takes no room is dropped (a mark glyph a PDF maps to a stray "6"), unless it is a combining
 * mark, which joins the letter it sits on. Pieces that are only spaces are dropped too: the gap they leave
 * decides the space, so a sliver of space drawn between a word and its full stop adds none. In a right-to-left line a bracket
 * drawn on its own is the mirrored glyph, so it is turned back: «)AED(» is «(AED)».
 */
export function layoutLines(items: TextItem[]): string {
  const pieces: Piece[] = [];
  const marks: Piece[] = [];
  for (const it of items) {
    if (!it.str || !it.transform) continue;
    const w = Math.abs(it.width || 0);
    const h = Math.abs(it.height || it.transform[3] || 0) || 10;
    const p = { s: it.str, x: it.transform[4], y: it.transform[5], w, h };
    if (/^\p{M}+$/u.test(it.str.trim())) marks.push({ ...p, s: it.str.trim() });
    else if (w >= 0.01 && it.str.trim()) pieces.push(p);
  }
  for (const m of marks) {
    // The narrowest letter on the same line whose width covers the mark (a full stop next to it can too).
    let base: Piece | null = null;
    for (const p of pieces)
      if (/\p{L}/u.test(p.s) && Math.abs(p.y - m.y) <= 0.6 * Math.max(p.h, m.h) && m.x >= p.x - 0.5 && m.x <= p.x + p.w + 0.5 && (!base || p.w < base.w)) base = p;
    if (base) base.s += m.s;
  }
  pieces.sort((a, b) => b.y - a.y);
  const lines: { y: number; h: number; pieces: Piece[] }[] = [];
  for (const p of pieces) {
    const line = lines[lines.length - 1];
    if (line && Math.abs(line.y - p.y) <= 0.4 * Math.max(line.h, p.h)) {
      line.pieces.push(p);
      line.h = Math.max(line.h, p.h);
    } else lines.push({ y: p.y, h: p.h, pieces: [p] });
  }
  return lines
    .map((line) => {
      const all = line.pieces.map((p) => p.s).join('');
      const rtl = count(all, AR_LETTERS) >= count(all, LATIN_LETTERS) && count(all, AR_LETTERS) > 0;
      let order = [...line.pieces].sort(rtl ? (a, b) => b.x + b.w - (a.x + a.w) || b.x - a.x : (a, b) => a.x - b.x);
      if (rtl) order = latinRunsForward(order).map((p, i, a) => (BRACKETS_ONLY.test(p.s) && !(isLatinPiece(a[i - 1]?.s || '') && isLatinPiece(a[i + 1]?.s || '')) ? { ...p, s: p.s.replace(/[()[\]{}<>«»]/g, (c) => MIRROR[c]) } : p));
      let out = '';
      let prev: Piece | null = null;
      for (const p of order) {
        if (prev) {
          const gap = Math.max(prev.x - (p.x + p.w), p.x - (prev.x + prev.w));
          if (gap > Math.min(prev.h, p.h) / 6 && !/\s$/.test(out) && !/^\s/.test(p.s)) out += ' ';
        }
        out += p.s;
        prev = p;
      }
      return out.replace(/\s+/g, ' ').trim();
    })
    .filter(Boolean)
    .join('\n');
}

const MIRROR: Record<string, string> = { '(': ')', ')': '(', '[': ']', ']': '[', '{': '}', '}': '{', '<': '>', '>': '<', '«': '»', '»': '«' };
const BRACKETS_ONLY = /^[\s()[\]{}<>«»]*[()[\]{}<>«»][\s()[\]{}<>«»]*$/;

/** In a right-to-left line, a run of Latin pieces (with only spaces between them) reads left to right. */
function latinRunsForward(order: Piece[]): Piece[] {
  const out: Piece[] = [];
  let i = 0;
  while (i < order.length) {
    if (!isLatinPiece(order[i].s)) {
      out.push(order[i++]);
      continue;
    }
    let j = i + 1;
    let last = i;
    while (j < order.length && (isLatinPiece(order[j].s) || !order[j].s.trim())) {
      if (order[j].s.trim()) last = j;
      j++;
    }
    out.push(...order.slice(i, last + 1).reverse());
    i = last + 1;
  }
  return out;
}

// ---- one page ------------------------------------------------------------------------------------

/** The text of one pdf.js page, repaired when it holds Arabic. */
export async function pageText(page: any): Promise<string> {
  const content = await page.getTextContent();
  const items: TextItem[] = content.items;
  const joined = joinItems(items);
  if (!count(joined, AR_LETTERS) && !HAS_PRESENTATION.test(joined)) return joined;
  const { getResolvedPDFJS } = await import('unpdf');
  const { OPS } = (await getResolvedPDFJS()) as any;
  const ops = await page.getOperatorList();
  // Word by word within each piece, before the pieces are put together: a word broken over two pieces
  // (a line that wraps inside a word) is repaired in its pieces.
  const repairs = ligatureRepairs(glyphRuns(ops.fnArray, ops.argsArray, OPS.showText));
  const fixed = items.map((it) => (it.str ? { ...it, str: repairWords(it.str, repairs) } : it));
  return foldPresentationForms(mostlyArabic(fixed) ? layoutLines(fixed) : joinItems(fixed));
}
