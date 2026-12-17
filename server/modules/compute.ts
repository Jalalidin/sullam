// Calculated fields: a small, safe formula language for manifests (no eval). A formula sees the
// record's own fields by id, and fields of a linked record through its link field ("contract.rate").
//   numbers, 'text', true/false/null · + - * / % · == != < <= > >= · && || ! · ( )
//   round(x, digits) floor ceil abs min max pow · if(cond, a, b) coalesce(a, b, …)
//   join(separator, a, b, …): the non-empty values joined, or empty when there are none
//   today() days_between(from, to) add_days(date, n) add_months(date, n) year(date) month(date) day(date)
//   add_workdays(date, n) workdays_between(from, to): working days on the pack's calendar
//   param('id'): a pack parameter (a maximum term, a rate) that its named owners may change
// Any arithmetic with an empty value gives an empty result, so half-filled records stay quiet.

import { addWorkingDays, workingDaysBetween } from '../calendar.ts';
import { TIME_ZONE } from '../resident/when.ts';

export type Value = number | string | boolean | null;
type Node =
  | { k: 'lit'; v: Value }
  | { k: 'id'; path: string[] }
  | { k: 'un'; op: string; a: Node }
  | { k: 'bin'; op: string; a: Node; b: Node }
  | { k: 'call'; fn: string; args: Node[] };

export class FormulaError extends Error {}

const FUNCS: Record<string, [number, number]> = {
  round: [1, 2], floor: [1, 1], ceil: [1, 1], abs: [1, 1], min: [1, 20], max: [1, 20], pow: [2, 2],
  if: [3, 3], coalesce: [1, 20], today: [0, 0], days_between: [2, 2], add_days: [2, 2], add_months: [2, 2], year: [1, 1], month: [1, 1], day: [1, 1],
  add_workdays: [2, 2], workdays_between: [2, 2], join: [2, 30], param: [1, 1],
};
export const FORMULA_FUNCTIONS = Object.keys(FUNCS);

// Parameters live outside the formula language (pack.yaml plus changes people make); parameters.ts plugs in.
let paramFn: (id: string) => Value = () => null;
export const setParamResolver = (fn: (id: string) => Value) => {
  paramFn = fn;
};
// Whether a record still follows a parameter's changes (its refresh scope). A record outside it, a request
// already decided, keeps the value it was decided under.
let paramScopeFn: (id: string, data: Record<string, any>) => boolean = () => true;
export const setParamScope = (fn: (id: string, data: Record<string, any>) => boolean) => {
  paramScopeFn = fn;
};
const paramReads = new Map<string, string[]>();
/** True when a formula reads a parameter this record no longer follows. */
export function heldParam(src: string, data: Record<string, any>) {
  let ids = paramReads.get(src);
  if (!ids) paramReads.set(src, (ids = [...src.matchAll(/\bparam\(\s*['"]([^'"]+)['"]\s*\)/g)].map((m) => m[1])));
  return ids.some((id) => !paramScopeFn(id, data));
}

function tokenize(src: string) {
  const out: { t: string; v?: any }[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (/\s/.test(c)) { i++; continue; }
    if (/[0-9.]/.test(c)) {
      const m = /^\d*\.?\d+(?:e[+-]?\d+)?/i.exec(src.slice(i));
      if (!m) throw new FormulaError(`Unexpected “${c}” at ${i + 1}.`);
      out.push({ t: 'num', v: Number(m[0]) });
      i += m[0].length;
      continue;
    }
    if (c === "'" || c === '"') {
      const end = src.indexOf(c, i + 1);
      if (end < 0) throw new FormulaError('A text value is missing its closing quote.');
      out.push({ t: 'str', v: src.slice(i + 1, end) });
      i = end + 1;
      continue;
    }
    if (/[A-Za-z_]/.test(c)) {
      const m = /^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*/.exec(src.slice(i))!;
      out.push({ t: 'id', v: m[0] });
      i += m[0].length;
      continue;
    }
    const two = src.slice(i, i + 2);
    if (['==', '!=', '<=', '>=', '&&', '||'].includes(two)) { out.push({ t: two }); i += 2; continue; }
    if ('+-*/%<>!(),'.includes(c)) { out.push({ t: c }); i++; continue; }
    throw new FormulaError(`Unexpected “${c}” at ${i + 1}.`);
  }
  return out;
}

const PREC: Record<string, number> = { '||': 1, '&&': 2, '==': 3, '!=': 3, '<': 4, '<=': 4, '>': 4, '>=': 4, '+': 5, '-': 5, '*': 6, '/': 6, '%': 6 };

/** Parses a formula, or throws FormulaError with a plain sentence. */
export function parseFormula(src: string): Node {
  const toks = tokenize(String(src || ''));
  let p = 0;
  const peek = () => toks[p];
  const expect = (t: string) => {
    if (peek()?.t !== t) throw new FormulaError(`Expected “${t}”${peek() ? ` before “${peek().v ?? peek().t}”` : ' at the end'}.`);
    p++;
  };
  const primary = (): Node => {
    const tk = toks[p++];
    if (!tk) throw new FormulaError('The formula ends too early.');
    if (tk.t === 'num' || tk.t === 'str') return { k: 'lit', v: tk.v };
    if (tk.t === '(') {
      const e = expr(0);
      expect(')');
      return e;
    }
    if (tk.t === '-' || tk.t === '!') return { k: 'un', op: tk.t, a: primary() };
    if (tk.t === 'id') {
      const name = tk.v as string;
      if (name === 'true' || name === 'false') return { k: 'lit', v: name === 'true' };
      if (name === 'null') return { k: 'lit', v: null };
      if (peek()?.t === '(') {
        p++;
        const fn = name.toLowerCase();
        if (!FUNCS[fn]) throw new FormulaError(`“${name}” is not a formula function. Use one of: ${FORMULA_FUNCTIONS.join(', ')}.`);
        const args: Node[] = [];
        if (peek()?.t !== ')') {
          args.push(expr(0));
          while (peek()?.t === ',') { p++; args.push(expr(0)); }
        }
        expect(')');
        const [lo, hi] = FUNCS[fn];
        if (args.length < lo || args.length > hi) throw new FormulaError(`${fn}() takes ${lo === hi ? lo : `${lo} to ${hi}`} values, not ${args.length}.`);
        return { k: 'call', fn, args };
      }
      return { k: 'id', path: name.split('.') };
    }
    throw new FormulaError(`Unexpected “${tk.v ?? tk.t}”.`);
  };
  const expr = (min: number): Node => {
    let left = primary();
    while (peek() && PREC[peek().t] && PREC[peek().t] > min) {
      const op = toks[p++].t;
      left = { k: 'bin', op, a: left, b: expr(PREC[op]) };
    }
    return left;
  };
  const tree = expr(0);
  if (p < toks.length) throw new FormulaError(`Unexpected “${toks[p].v ?? toks[p].t}”.`);
  return tree;
}

/** Field names a formula reads (first part of each name, e.g. "contract" for "contract.rate"). */
export function formulaInputs(src: string | Node): string[][] {
  const out: string[][] = [];
  const walk = (n: Node) => {
    if (n.k === 'id') out.push(n.path);
    else if (n.k === 'un') walk(n.a);
    else if (n.k === 'bin') (walk(n.a), walk(n.b));
    else if (n.k === 'call') n.args.forEach(walk);
  };
  walk(typeof src === 'string' ? parseFormula(src) : src);
  return out;
}

const DAY = 86_400_000;
const isDate = (v: Value): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v);
const toDay = (v: string) => Date.UTC(+v.slice(0, 4), +v.slice(5, 7) - 1, +v.slice(8, 10));
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const num = (v: Value) => (v == null || v === '' ? null : typeof v === 'number' ? v : typeof v === 'boolean' ? (v ? 1 : 0) : Number.isFinite(Number(v)) ? Number(v) : null);
function addMonths(d: string, n: number) {
  const y = +d.slice(0, 4), m = +d.slice(5, 7) - 1 + n, day = +d.slice(8, 10);
  const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return iso(Date.UTC(y, m, Math.min(day, last)));
}

export type Lookup = (path: string[]) => Value | undefined;

/** Today on the office clock (YYYY-MM-DD). */
export function localToday() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}

export function evaluate(n: Node, look: Lookup, todayIso = localToday()): Value {
  const ev = (x: Node) => evaluate(x, look, todayIso);
  switch (n.k) {
    case 'lit':
      return n.v;
    case 'id': {
      const v = look(n.path);
      return v === undefined || v === '' ? null : v;
    }
    case 'un': {
      const a = ev(n.a);
      if (n.op === '!') return !a;
      const x = num(a);
      return x == null ? null : -x;
    }
    case 'bin': {
      if (n.op === '&&') return !!ev(n.a) && !!ev(n.b);
      if (n.op === '||') return !!ev(n.a) || !!ev(n.b);
      const a = ev(n.a), b = ev(n.b);
      if (n.op === '==' || n.op === '!=') {
        const same = a === b || (a != null && b != null && String(a) === String(b));
        return n.op === '==' ? same : !same;
      }
      if (a == null || b == null) return null;
      if (['<', '<=', '>', '>='].includes(n.op)) {
        const [x, y] = isDate(a) && isDate(b) ? [toDay(a), toDay(b)] : [num(a), num(b)];
        if (x == null || y == null) return null;
        return n.op === '<' ? x < y : n.op === '<=' ? x <= y : n.op === '>' ? x > y : x >= y;
      }
      const x = num(a), y = num(b);
      if (x == null || y == null) return n.op === '+' ? `${a}${b}` : null;
      if (n.op === '+') return x + y;
      if (n.op === '-') return x - y;
      if (n.op === '*') return x * y;
      if (n.op === '/') return y === 0 ? null : x / y;
      return y === 0 ? null : x % y;
    }
    case 'call': {
      const f = n.fn;
      if (f === 'if') return ev(n.args[0]) ? ev(n.args[1]) : ev(n.args[2]);
      if (f === 'coalesce') {
        for (const a of n.args) {
          const v = ev(a);
          if (v != null && v !== '') return v;
        }
        return null;
      }
      if (f === 'today') return todayIso;
      if (f === 'param') return paramFn(String(ev(n.args[0]) ?? ''));
      if (f === 'join') {
        const parts = n.args.slice(1).map(ev).filter((x) => x != null && x !== '' && x !== false);
        return parts.length ? parts.join(String(ev(n.args[0]) ?? '')) : null;
      }
      const v = n.args.map(ev);
      if (f === 'days_between') return isDate(v[0]) && isDate(v[1]) ? Math.round((toDay(v[1]) - toDay(v[0])) / DAY) : null;
      if (f === 'add_days') return isDate(v[0]) && num(v[1]) != null ? iso(toDay(v[0]) + Math.round(num(v[1])!) * DAY) : null;
      if (f === 'add_months') return isDate(v[0]) && num(v[1]) != null ? addMonths(v[0], Math.round(num(v[1])!)) : null;
      if (f === 'add_workdays') return isDate(v[0]) && num(v[1]) != null ? addWorkingDays(String(v[0]).slice(0, 10), Math.round(num(v[1])!)) : null;
      if (f === 'workdays_between') return isDate(v[0]) && isDate(v[1]) ? workingDaysBetween(String(v[0]).slice(0, 10), String(v[1]).slice(0, 10)) : null;
      if (f === 'year') return isDate(v[0]) ? +v[0].slice(0, 4) : null;
      if (f === 'month') return isDate(v[0]) ? +v[0].slice(5, 7) : null;
      if (f === 'day') return isDate(v[0]) ? +v[0].slice(8, 10) : null;
      const xs = v.map(num);
      if (xs.some((x) => x == null)) return null;
      const [a, b] = xs as number[];
      if (f === 'round') {
        const k = 10 ** Math.max(0, Math.min(6, Math.round(b ?? 0)));
        return Math.round((a + Number.EPSILON) * k) / k;
      }
      if (f === 'floor') return Math.floor(a);
      if (f === 'ceil') return Math.ceil(a);
      if (f === 'abs') return Math.abs(a);
      if (f === 'pow') return a ** b;
      if (f === 'min') return Math.min(...(xs as number[]));
      if (f === 'max') return Math.max(...(xs as number[]));
      return null;
    }
  }
}

const cache = new Map<string, Node>();
/** Parses once per formula text. */
export function compiled(src: string) {
  let n = cache.get(src);
  if (!n) {
    n = parseFormula(src);
    if (cache.size > 500) cache.clear();
    cache.set(src, n);
  }
  return n;
}
