// Works out the formulas in a workbook Sullam makes, so the file carries their results: a quick look,
// a phone preview and Sullam's own reader then show numbers instead of empty cells. Excel and Numbers
// still recalculate on opening. Covers what budgets, lists and simple models use: + - * / ^ & and
// comparisons, cell references and ranges on the same sheet, and SUM, AVERAGE, MIN, MAX, COUNT,
// COUNTA, PRODUCT, ROUND, ROUNDUP, ROUNDDOWN, ABS, IF, AND, OR, NOT, IFERROR, SUMIF, COUNTIF, AVERAGEIF.
// Anything else (another sheet, a function not listed) leaves that cell for the spreadsheet to do.
// A text cell read as a number ("1.234,50" in a summed range, "about 300" in B2*2) is reported, so the
// person is not handed a total that left it out without a word (issue 641).
import { looksNumeric } from '../numbers.ts';

export type Val = number | string | boolean;
/** A text cell that looks like a number, read by the formula at r,c: left out of a sum or count, or a #VALUE! error. */
export interface TextRead {
  r: number;
  c: number;
  at: { r: number; c: number };
  value: string;
  how: 'left out' | 'error';
}
class Unsupported extends Error {}
class Cycle extends Error {}
/** An Excel error value (#DIV/0!, #VALUE!): stored as the cell's result. */
export class XlError extends Error {}

type Tok = { t: 'num' | 'str' | 'ref' | 'range' | 'fn' | 'op' | '(' | ')' | ','; v: string };

const colIndex = (letters: string) => {
  let n = 0;
  for (const ch of letters.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
};
const parseRef = (r: string) => {
  const m = /^\$?([A-Z]{1,3})\$?(\d{1,7})$/i.exec(r);
  if (!m) throw new Unsupported(r);
  return { c: colIndex(m[1]), r: Number(m[2]) - 1 };
};

function lex(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (ch === '"') {
      let s = '';
      i++;
      for (;;) {
        if (i >= src.length) throw new Unsupported('string');
        if (src[i] === '"') {
          if (src[i + 1] === '"') {
            s += '"';
            i += 2;
            continue;
          }
          i++;
          break;
        }
        s += src[i++];
      }
      out.push({ t: 'str', v: s });
      continue;
    }
    if (ch === "'" || ch === '!' || ch === '[' || ch === '{') throw new Unsupported('another sheet or array');
    const num = /^(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?%?/.exec(src.slice(i));
    if (num) {
      const pc = num[0].endsWith('%');
      out.push({ t: 'num', v: String(Number(pc ? num[0].slice(0, -1) : num[0]) / (pc ? 100 : 1)) });
      i += num[0].length;
      continue;
    }
    const word = /^\$?[A-Z]{1,3}\$?\d{1,7}(:\$?[A-Z]{1,3}\$?\d{1,7})?(?![A-Z0-9_(.])|^[A-Z][A-Z0-9_.]*/i.exec(src.slice(i));
    if (word) {
      const w = word[0];
      i += w.length;
      if (src.slice(i).startsWith('!')) throw new Unsupported('another sheet');
      if (/^\$?[A-Z]{1,3}\$?\d+:/i.test(w)) out.push({ t: 'range', v: w });
      else if (/^\$?[A-Z]{1,3}\$?\d+$/i.test(w)) out.push({ t: 'ref', v: w });
      else if (/^(TRUE|FALSE)$/i.test(w) && src[i] !== '(') out.push({ t: 'num', v: w.toUpperCase() === 'TRUE' ? '1' : '0' });
      else if (src[i] === '(') out.push({ t: 'fn', v: w.toUpperCase() });
      else throw new Unsupported(`name ${w}`);
      continue;
    }
    const op = /^(<>|<=|>=|[-+*/^&=<>])/.exec(src.slice(i));
    if (op) {
      out.push({ t: 'op', v: op[0] });
      i += op[0].length;
      continue;
    }
    if (ch === '(' || ch === ')' || ch === ',') {
      out.push({ t: ch, v: ch });
      i++;
      continue;
    }
    throw new Unsupported(ch);
  }
  return out;
}

type Node =
  | { k: 'lit'; v: Val }
  | { k: 'ref'; r: number; c: number }
  | { k: 'range'; r1: number; c1: number; r2: number; c2: number }
  | { k: 'un'; op: string; a: Node }
  | { k: 'bin'; op: string; a: Node; b: Node }
  | { k: 'fn'; name: string; args: Node[] };

// Excel's order, lowest first: comparison, &, + -, * /, ^, unary minus.
const LEVELS = [['=', '<>', '<', '>', '<=', '>='], ['&'], ['+', '-'], ['*', '/'], ['^']];

function parse(toks: Tok[]): Node {
  let p = 0;
  const peek = () => toks[p];
  const level = (n: number): Node => {
    if (n === LEVELS.length) return unary();
    let a = level(n + 1);
    while (peek()?.t === 'op' && LEVELS[n].includes(peek().v)) {
      const op = toks[p++].v;
      a = { k: 'bin', op, a, b: level(n + 1) };
    }
    return a;
  };
  const unary = (): Node => {
    if (peek()?.t === 'op' && (peek().v === '-' || peek().v === '+')) {
      const op = toks[p++].v;
      return { k: 'un', op, a: unary() };
    }
    return atom();
  };
  const atom = (): Node => {
    const tk = toks[p++];
    if (!tk) throw new Unsupported('end');
    if (tk.t === 'num') return { k: 'lit', v: Number(tk.v) };
    if (tk.t === 'str') return { k: 'lit', v: tk.v };
    if (tk.t === 'ref') return { k: 'ref', ...parseRef(tk.v) };
    if (tk.t === 'range') {
      const [a, b] = tk.v.split(':').map(parseRef);
      return { k: 'range', r1: Math.min(a.r, b.r), c1: Math.min(a.c, b.c), r2: Math.max(a.r, b.r), c2: Math.max(a.c, b.c) };
    }
    if (tk.t === '(') {
      const e = level(0);
      if (toks[p++]?.t !== ')') throw new Unsupported(')');
      return e;
    }
    if (tk.t === 'fn') {
      if (toks[p++]?.t !== '(') throw new Unsupported('(');
      const args: Node[] = [];
      if (peek()?.t !== ')') {
        for (;;) {
          args.push(level(0));
          if (peek()?.t === ',') {
            p++;
            continue;
          }
          break;
        }
      }
      if (toks[p++]?.t !== ')') throw new Unsupported(')');
      return { k: 'fn', name: tk.v, args };
    }
    throw new Unsupported(tk.v);
  };
  const e = level(0);
  if (p !== toks.length) throw new Unsupported('trailing');
  return e;
}

/** A sheet's cells as Excel would hold them: a number, text, a truth value, or a formula ("=…"). */
export interface Grid {
  value(r: number, c: number): Val | null | { formula: string };
}

const MAX_RANGE = 200_000;

export function evaluateSheet(grid: Grid, formulas: { r: number; c: number; src: string }[], onText?: (t: TextRead) => void): Map<string, Val | XlError> {
  const done = new Map<string, Val | XlError | null>();
  const busy = new Set<string>();
  // The formula being worked out now, innermost first, so a note names the cell whose result is wrong.
  const running: { r: number; c: number }[] = [];
  const textRead = (at: { r: number; c: number } | undefined, v: Val | null, how: TextRead['how']) => {
    const f = running[running.length - 1];
    if (onText && f && at && typeof v === 'string' && looksNumeric(v)) onText({ r: f.r, c: f.c, at, value: v, how });
  };

  const cell = (r: number, c: number): Val | null => {
    const key = `${r},${c}`;
    if (done.has(key)) {
      const v = done.get(key)!;
      if (v instanceof XlError) throw v;
      return v;
    }
    const raw = grid.value(r, c);
    if (raw == null || typeof raw !== 'object') return raw;
    if (busy.has(key)) throw new Cycle();
    busy.add(key);
    running.push({ r, c });
    try {
      const v = run(raw.formula);
      done.set(key, v);
      return v;
    } catch (e) {
      if (e instanceof XlError) done.set(key, e);
      throw e;
    } finally {
      busy.delete(key);
      running.pop();
    }
  };

  const num = (v: Val | null): number => {
    if (v == null || v === '') return 0;
    if (typeof v === 'number') return v;
    if (typeof v === 'boolean') return v ? 1 : 0;
    const n = Number(v.trim());
    if (v.trim() && Number.isFinite(n)) return n;
    throw new XlError('#VALUE!');
  };
  // A number from a node: a referenced cell holding text that is not a number gives #VALUE!, and is reported.
  const numOf = (n: Node, v: Val | null): number => {
    try {
      return num(v);
    } catch (e) {
      if (n.k === 'ref') textRead({ r: n.r, c: n.c }, v, 'error');
      throw e;
    }
  };
  const text = (v: Val | null) => (v == null ? '' : typeof v === 'boolean' ? (v ? 'TRUE' : 'FALSE') : typeof v === 'number' ? String(Math.round(v * 1e10) / 1e10) : v);
  const truthy = (v: Val | null) => (typeof v === 'string' ? (/^true$/i.test(v) ? true : /^false$/i.test(v) ? false : (() => { throw new XlError('#VALUE!'); })()) : !!num(v));

  // Every value a function argument stands for: a range gives its cells, others give one value.
  type Got = { v: Val | null; fromRange: boolean; at?: { r: number; c: number } };
  const values = (n: Node): Got[] => {
    if (n.k === 'range') {
      if ((n.r2 - n.r1 + 1) * (n.c2 - n.c1 + 1) > MAX_RANGE) throw new Unsupported('range too large');
      const out: Got[] = [];
      for (let r = n.r1; r <= n.r2; r++) for (let c = n.c1; c <= n.c2; c++) out.push({ v: cell(r, c), fromRange: true, at: { r, c } });
      return out;
    }
    if (n.k === 'ref') return [{ v: cell(n.r, n.c), fromRange: true, at: { r: n.r, c: n.c } }];
    return [{ v: ev(n), fromRange: false }];
  };
  // Numbers the way SUM sees them: numbers in ranges, and anything typed straight in that reads as one.
  // Text in a range is left out, as Excel does, and reported when it looks like a number.
  const numbers = (args: Node[]) => {
    const out: number[] = [];
    for (const a of args)
      for (const x of values(a)) {
        if (x.fromRange) {
          if (typeof x.v === 'number') out.push(x.v);
          else textRead(x.at, x.v, 'left out');
        } else out.push(num(x.v));
      }
    return out;
  };
  const criteria = (cv: Val | null) => {
    const s = text(cv);
    const m = /^(<>|<=|>=|=|<|>)?(.*)$/s.exec(s)!;
    const op = m[1] || '=';
    const rhs = m[2];
    const rn = rhs.trim() !== '' && Number.isFinite(Number(rhs)) ? Number(rhs) : null;
    return (v: Val | null) => {
      if (rn != null && typeof v === 'number') return compare(op, v, rn);
      if (rn != null) return op === '<>';
      const a = text(v).toLowerCase();
      const b = rhs.toLowerCase();
      const wild = /[*?]/.test(b) ? new RegExp(`^${b.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`, 's') : null;
      if (op === '=') return wild ? wild.test(a) : a === b;
      if (op === '<>') return wild ? !wild.test(a) : a !== b;
      return compare(op, a, b);
    };
  };
  const compare = (op: string, a: Val, b: Val): boolean => {
    let x: number;
    if (typeof a === 'number' && typeof b === 'number') x = a - b;
    else if (typeof a === 'string' && typeof b === 'string') x = a.toLowerCase().localeCompare(b.toLowerCase());
    else if (typeof a === 'boolean' && typeof b === 'boolean') x = Number(a) - Number(b);
    else x = rank(a) - rank(b); // Excel: numbers < text < truth values
    return op === '=' ? x === 0 : op === '<>' ? x !== 0 : op === '<' ? x < 0 : op === '>' ? x > 0 : op === '<=' ? x <= 0 : x >= 0;
  };
  const rank = (v: Val) => (typeof v === 'number' ? 0 : typeof v === 'string' ? 1 : 2);
  const round = (n: number, d: number, how: 'near' | 'up' | 'down') => {
    const f = 10 ** Math.trunc(d);
    const x = Math.abs(n) * f;
    const r = how === 'near' ? Math.round(x + 1e-9) : how === 'up' ? Math.ceil(x - 1e-9) : Math.floor(x + 1e-9);
    return (Math.sign(n) * r) / f;
  };

  const fns: Record<string, (args: Node[]) => Val> = {
    SUM: (a) => numbers(a).reduce((s, x) => s + x, 0),
    PRODUCT: (a) => numbers(a).reduce((s, x) => s * x, 1),
    AVERAGE: (a) => {
      const n = numbers(a);
      if (!n.length) throw new XlError('#DIV/0!');
      return n.reduce((s, x) => s + x, 0) / n.length;
    },
    MIN: (a) => (numbers(a).length ? Math.min(...numbers(a)) : 0),
    MAX: (a) => (numbers(a).length ? Math.max(...numbers(a)) : 0),
    COUNT: (a) =>
      a.flatMap(values).filter((x) => {
        if (typeof x.v === 'number' || (!x.fromRange && x.v !== '' && Number.isFinite(Number(x.v)))) return true;
        if (x.fromRange) textRead(x.at, x.v, 'left out');
        return false;
      }).length,
    COUNTA: (a) => a.flatMap(values).filter((x) => x.v != null && x.v !== '').length,
    ABS: (a) => Math.abs(numOf(a[0], ev(a[0]))),
    ROUND: (a) => round(numOf(a[0], ev(a[0])), a[1] ? num(ev(a[1])) : 0, 'near'),
    ROUNDUP: (a) => round(numOf(a[0], ev(a[0])), a[1] ? num(ev(a[1])) : 0, 'up'),
    ROUNDDOWN: (a) => round(numOf(a[0], ev(a[0])), a[1] ? num(ev(a[1])) : 0, 'down'),
    IF: (a) => (truthy(ev(a[0])) ? (a[1] ? ev(a[1]) ?? 0 : true) : a[2] ? ev(a[2]) ?? 0 : false),
    AND: (a) => a.flatMap(values).every((x) => truthy(x.v)),
    OR: (a) => a.flatMap(values).some((x) => truthy(x.v)),
    NOT: (a) => !truthy(ev(a[0])),
    IFERROR: (a) => {
      try {
        return ev(a[0]) ?? 0;
      } catch (e) {
        if (e instanceof XlError) return ev(a[1]) ?? 0;
        throw e;
      }
    },
    SUMIF: (a) => {
      const test = criteria(ev(a[1]));
      const where = values(a[0]);
      const sum = a[2] ? values(a[2]) : where;
      return where.reduce((s, x, i) => {
        if (!test(x.v)) return s;
        if (typeof sum[i]?.v === 'number') return s + (sum[i].v as number);
        textRead(sum[i]?.at, sum[i]?.v ?? null, 'left out');
        return s;
      }, 0);
    },
    COUNTIF: (a) => {
      const test = criteria(ev(a[1]));
      return values(a[0]).filter((x) => test(x.v)).length;
    },
    AVERAGEIF: (a) => {
      const test = criteria(ev(a[1]));
      const where = values(a[0]);
      const avg = a[2] ? values(a[2]) : where;
      const picked = where.flatMap((x, i) => (test(x.v) && typeof avg[i]?.v === 'number' ? [avg[i].v as number] : []));
      if (!picked.length) throw new XlError('#DIV/0!');
      return picked.reduce((s, x) => s + x, 0) / picked.length;
    },
  };

  const ev = (n: Node): Val | null => {
    switch (n.k) {
      case 'lit':
        return n.v;
      case 'ref':
        return cell(n.r, n.c);
      case 'range':
        throw new Unsupported('range outside a function');
      case 'un': {
        const v = numOf(n.a, ev(n.a));
        return n.op === '-' ? -v : v;
      }
      case 'bin': {
        const a = ev(n.a);
        const b = ev(n.b);
        if (n.op === '&') return text(a) + text(b);
        if (['=', '<>', '<', '>', '<=', '>='].includes(n.op)) return compare(n.op, a ?? 0, b ?? 0);
        const x = numOf(n.a, a);
        const y = numOf(n.b, b);
        if (n.op === '+') return x + y;
        if (n.op === '-') return x - y;
        if (n.op === '*') return x * y;
        if (n.op === '/') {
          if (y === 0) throw new XlError('#DIV/0!');
          return x / y;
        }
        const p = x ** y;
        if (!Number.isFinite(p)) throw new XlError('#NUM!');
        return p;
      }
      case 'fn': {
        const f = fns[n.name];
        if (!f) throw new Unsupported(n.name);
        return f(n.args);
      }
    }
  };

  const run = (src: string): Val => {
    const v = ev(parse(lex(src)));
    if (typeof v === 'number' && !Number.isFinite(v)) throw new XlError('#NUM!');
    return v ?? 0;
  };

  const out = new Map<string, Val | XlError>();
  for (const f of formulas) {
    try {
      const v = cell(f.r, f.c);
      if (v != null) out.set(`${f.r},${f.c}`, v);
    } catch (e) {
      if (e instanceof XlError) out.set(`${f.r},${f.c}`, e);
      else if (!(e instanceof Unsupported) && !(e instanceof Cycle)) throw e;
    }
  }
  return out;
}
