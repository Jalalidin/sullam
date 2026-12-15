// Where the finished part of an answer being written ends. Text before that point is whole blocks that
// later words cannot change, so the page builds them once and keeps them (markdown.tsx); only the rest,
// usually the last paragraph, is built again as words arrive.
//
// A cut is the start of a line that begins a new top-level block after a blank line, where:
// - the blank line is outside a code fence (``` or ~~~) and outside display maths ($$ … $$, \[ … \]);
// - the new line is not indented (it could still belong to a list item or be indented code);
// - the new line is not a list item when the block before was a list (one list, not two).
// Only whole lines are read: the last line may still grow. The scan keeps where it got to, so the next
// call with more text reads only the lines added since.

export interface Scan {
  /** The text read so far: whole lines only. */
  done: string;
  /** The code fence the read text ends inside, if any. */
  fence: { ch: string; len: number } | null;
  /** Inside $$ … $$ or \[ … \]. */
  dollars: boolean;
  bracket: boolean;
  /** The last line read was blank, outside fences and maths. */
  blank: boolean;
  /** The block being read began as a list; and the one before the blank line did. */
  inList: boolean;
  wasList: boolean;
  /** The latest cut found (0: none yet). */
  cut: number;
}

const FENCE_OPEN = /^\s*(`{3,}(?=[^`]*$)|~{3,})/;
const FENCE_CLOSE = /^\s*(`{3,}|~{3,})\s*$/;
const LIST_ITEM = /^(?:[-*+]|\d{1,9}[.)])(?:\s|$)/;
const MATH_MARK = /\$\$|\\\[|\\\]/g;

const fresh = (): Scan => ({ done: '', fence: null, dollars: false, bracket: false, blank: false, inList: false, wasList: false, cut: 0 });

function closes(line: string, fence: { ch: string; len: number }) {
  const m = FENCE_CLOSE.exec(line);
  return !!m && m[1][0] === fence.ch && m[1].length >= fence.len;
}

function read(s: Scan, line: string, start: number) {
  if (s.fence) {
    if (closes(line, s.fence)) s.fence = null;
    return;
  }
  if (!line.trim()) {
    if (!s.dollars && !s.bracket && !s.blank) {
      s.blank = true;
      s.wasList = s.inList;
    }
    return;
  }
  const indented = /^\s/.test(line);
  if (start === 0 || s.blank) {
    const item = LIST_ITEM.test(line);
    if (s.blank && !indented && !(item && s.wasList)) s.cut = start;
    // A new top-level block; an indented line carries on the block before (a list item's second paragraph).
    if (!indented) s.inList = item;
  }
  s.blank = false;
  const open = FENCE_OPEN.exec(line);
  if (open) {
    s.fence = { ch: open[1][0], len: open[1].length };
    return;
  }
  for (const m of line.matchAll(MATH_MARK)) {
    if (m[0] === '$$') s.dollars = !s.dollars;
    else s.bracket = m[0] === '\\[';
  }
}

/**
 * Splits text at the end of its finished part. `cut`: the finished part is text.slice(0, cut).
 * `open`: the text ends inside a code block whose fence is still open (not worth colouring yet).
 * `scan`: give it back with the next, longer text.
 */
export function stableSplit(text: string, prev?: Scan | null): { cut: number; open: boolean; scan: Scan } {
  const s: Scan = prev && text.startsWith(prev.done) ? { ...prev, fence: prev.fence && { ...prev.fence } } : fresh();
  let i = s.done.length;
  for (let nl = text.indexOf('\n', i); nl >= 0; nl = text.indexOf('\n', i)) {
    read(s, text.slice(i, nl), i);
    i = nl + 1;
  }
  s.done = text.slice(0, i);
  const rest = text.slice(i);
  const open = s.fence ? !closes(rest, s.fence) : FENCE_OPEN.test(rest);
  return { cut: s.cut, open, scan: s };
}
