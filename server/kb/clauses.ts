// Clause numbers (issue 452). Word's automatic numbering is applied here, and the same rules label a
// typed المادة or البند. The index is rebuilt from the passages a reader already has, so a clause
// never becomes visible to someone who cannot see the document.
import type { DocxPara } from './formats.ts';

const toLatinDigits = (s: string) => s.replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x660));
const ARTICLE = /^(المادة|البند)\s*[([]?\s*(\d+(?:\.\d+)*)\s*[)\]]?\s*(.*)$/;

export interface ClauseChunk {
  section?: string | null;
  heading?: string | null;
  level?: number | null;
  head?: boolean;
  label: string;
  text: string;
}

export interface Clause {
  id: string;
  number: string;
  heading: string | null;
  parent: string | null;
  text: string;
}

export interface DefinedTerm {
  term: string;
  definition: string;
  clause: string;
}

export interface ClauseRef {
  from: string;
  mention: string;
  to: string | null;
}

export interface ClauseIndex {
  clauses: Clause[];
  definitions: DefinedTerm[];
  references: ClauseRef[];
}

/** المادة (5) and المادة (٥) are the same label. The rest of the line is the heading. */
export function articleOf(text: string): { label: string; rest: string } | null {
  const m = toLatinDigits(text).trim().match(ARTICLE);
  if (!m) return null;
  return { label: `${m[1]} ${m[2]}`, rest: m[3].replace(/^[:.\-–]\s*/, '').trim() };
}

/** A passage label that is a clause: 9.3, 1.1(a), §4.2, Article 5, Schedule 1, المادة 5. */
export function clauseNumber(label: string): string | null {
  const marked = label.match(/§(\d+(?:\.\d+)*)$/);
  if (marked) return marked[1];
  const bare = label.replace(/^§/, '');
  if (/^\d+(?:\.\d+)*(?:\([a-z]\))?$/i.test(bare)) return bare;
  if (/^(?:Article|Schedule) \d+$/.test(bare)) return bare;
  if (/^(?:المادة|البند) \d+(?:\.\d+)*$/.test(bare)) return bare;
  return null;
}

/** § only for a plain number. Article 5, 1.1(a) and المادة 5 are already the label a person sees. */
export function sectionLabel(section: string | null | undefined): string | null {
  if (!section) return null;
  return /^\d+(?:\.\d+)*$/.test(section) ? `§${section}` : section;
}

interface Level {
  start: number;
  fmt: string;
  text: string;
}

const attr = (tag: string, name: string) => tag.match(new RegExp(`\\s${name}\\s*=\\s*("([^"]*)"|'([^']*)')`, 'i'))?.slice(2, 4).find((v) => v != null) ?? null;

function levelsFrom(inner: string): Map<number, Level> {
  const out = new Map<number, Level>();
  for (const m of inner.matchAll(/<w:lvl\b([^>]*)>([\s\S]*?)<\/w:lvl>/g)) {
    const ilvl = Number(attr(m[1], 'w:ilvl') ?? '0');
    const start = Number(attr(m[2].match(/<w:start\b[^>]*>/)?.[0] || '', 'w:val') || '1');
    const fmt = attr(m[2].match(/<w:numFmt\b[^>]*>/)?.[0] || '', 'w:val') || 'decimal';
    const text = attr(m[2].match(/<w:lvlText\b[^>]*>/)?.[0] || '', 'w:val') || `%${ilvl + 1}`;
    out.set(ilvl, { start: Number.isFinite(start) && start > 0 ? start : 1, fmt, text: decodeXml(text) });
  }
  return out;
}

function decodeXml(s: string) {
  return s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"');
}

/** numId → the levels Word would apply, including a start override. */
function parseNumbering(xml: string): Map<string, Map<number, Level>> {
  const abstracts = new Map<string, Map<number, Level>>();
  for (const m of xml.matchAll(/<w:abstractNum\b([^>]*)>([\s\S]*?)<\/w:abstractNum>/g)) {
    const id = attr(m[1], 'w:abstractNumId');
    if (id) abstracts.set(id, levelsFrom(m[2]));
  }
  const nums = new Map<string, Map<number, Level>>();
  for (const m of xml.matchAll(/<w:num\b([^>]*)>([\s\S]*?)<\/w:num>/g)) {
    const id = attr(m[1], 'w:numId');
    const abs = attr(m[2].match(/<w:abstractNumId\b[^>]*>/)?.[0] || '', 'w:val');
    const base = id && abs ? abstracts.get(abs) : undefined;
    if (!id || !base) continue;
    const levels = new Map<number, Level>();
    for (const [k, v] of base) levels.set(k, { ...v });
    for (const o of m[2].matchAll(/<w:lvlOverride\b([^>]*)>([\s\S]*?)<\/w:lvlOverride>/g)) {
      const ilvl = Number(attr(o[1], 'w:ilvl') ?? '0');
      const start = attr(o[2].match(/<w:startOverride\b[^>]*>/)?.[0] || '', 'w:val');
      const inner = o[2].match(/<w:lvl\b[^>]*>([\s\S]*?)<\/w:lvl>/);
      const next = inner ? ([...levelsFrom(`<w:lvl w:ilvl="${ilvl}">${inner[1]}</w:lvl>`).values()][0] ?? levels.get(ilvl)) : levels.get(ilvl);
      if (!next) continue;
      levels.set(ilvl, { ...next, start: start ? Number(start) || next.start : next.start });
    }
    nums.set(id, levels);
  }
  return nums;
}

function alpha(n: number, a: string) {
  let s = '';
  let x = n;
  while (x > 0) {
    x -= 1;
    s = String.fromCharCode(a.charCodeAt(0) + (x % 26)) + s;
    x = Math.floor(x / 26);
  }
  return s;
}

function roman(n: number) {
  const pairs: [number, string][] = [
    [1000, 'M'],
    [900, 'CM'],
    [500, 'D'],
    [400, 'CD'],
    [100, 'C'],
    [90, 'XC'],
    [50, 'L'],
    [40, 'XL'],
    [10, 'X'],
    [9, 'IX'],
    [5, 'V'],
    [4, 'IV'],
    [1, 'I'],
  ];
  let s = '';
  let x = n;
  for (const [v, sym] of pairs) while (x >= v) {
    s += sym;
    x -= v;
  }
  return s;
}

function formatNum(fmt: string, n: number): string | null {
  if (n <= 0 || fmt === 'bullet' || fmt === 'none') return null;
  if (fmt === 'lowerLetter') return alpha(n, 'a');
  if (fmt === 'upperLetter') return alpha(n, 'A');
  if (fmt === 'lowerRoman') return roman(n).toLowerCase();
  if (fmt === 'upperRoman') return roman(n);
  return String(n);
}

/** The number Word shows for one paragraph, or null when this numId is a bullet or is missing. */
function wordLabel(nums: Map<string, Map<number, Level>>, counters: Map<string, number[]>, numId: string, ilvl: number): string | null {
  const levels = nums.get(numId);
  const level = levels?.get(ilvl);
  if (!levels || !level || level.fmt === 'bullet' || level.fmt === 'none') return null;
  let c = counters.get(numId);
  if (!c) {
    c = Array(9).fill(0);
    counters.set(numId, c);
  }
  for (let i = ilvl + 1; i < c.length; i++) c[i] = 0;
  c[ilvl] += 1;
  const token = (i: number) => {
    const lv = levels.get(i);
    if (!lv) return '';
    const n = c![i] > 0 ? lv.start + c![i] - 1 : lv.start;
    return formatNum(lv.fmt, n) || '';
  };
  const shown = level.text.replace(/%([1-9])/g, (_, d) => token(Number(d) - 1)).replace(/\.+$/, '').trim();
  return shown || null;
}

/**
 * Passages labelled as Word labels them, when at least one paragraph has a real number.
 * A preamble before the first number stays Intro. A numId that does not resolve is left to the
 * caller (issue 452).
 */
export function numberedChunks(paras: DocxPara[], numberingXml: string, lang?: string | null): ClauseChunk[] | null {
  const nums = parseNumbering(numberingXml);
  if (!nums.size) return null;
  const counters = new Map<string, number[]>();
  let resolved = 0;
  const items = paras.map((p) => {
    const label = p.numId != null && p.ilvl != null ? wordLabel(nums, counters, p.numId, p.ilvl) : null;
    if (label) resolved++;
    return { ...p, label };
  });
  if (!resolved) return null;
  const intro = lang === 'ar' ? 'مقدمة' : 'Intro';
  const out: ClauseChunk[] = [];
  let preamble: string[] = [];
  let current: ClauseChunk | null = null;
  for (const p of items) {
    if (!p.text && !p.label) continue;
    if (p.label) {
      if (!out.length && !current && preamble.length) {
        out.push({ label: intro, heading: null, section: null, text: preamble.join('\n\n') });
        preamble = [];
      }
      // A short line with no full stop is the clause's own title. A sentence stays the clause text,
      // and does not repeat the title above it (issue 452).
      const title = (p.level > 0 || (p.text.length <= 48 && !/[.]/.test(p.text))) && !!p.text;
      current = { label: p.label, section: p.label, heading: title ? p.text : null, level: (p.ilvl ?? 0) + 1, head: title, text: p.text };
      out.push(current);
    } else if (!current) {
      if (p.text) preamble.push(p.text);
    } else if (p.text) current.text += `\n\n${p.text}`;
  }
  return out.length ? out : null;
}

function parentOf(number: string, have: Set<string>): string | null {
  const paren = number.match(/^(.*)\([a-z]\)$/i);
  if (paren && have.has(paren[1])) return paren[1];
  const dot = number.match(/^(.*)\.\d+$/);
  if (dot && have.has(dot[1])) return dot[1];
  return null;
}

function targetOf(mention: string, have: Set<string>): string | null {
  const sched = mention.match(/schedule\s+(\d+)/i);
  if (sched) return have.has(`Schedule ${sched[1]}`) ? `Schedule ${sched[1]}` : null;
  if (/^article\b/i.test(mention)) {
    const n = mention.match(/(\d+(?:\.\d+)*)/)?.[1];
    if (n && have.has(`Article ${n}`)) return `Article ${n}`;
    return n && have.has(n) ? n : null;
  }
  const n = mention.match(/(\d+(?:\.\d+)*)/)?.[1];
  return n && have.has(n) ? n : null;
}

const MEANS = /"([^"]{1,80})"\s+means\s+([^.\n]+)/g;
const MENTION = /\b((?:clause|article)\s+\(?\d+(?:\.\d+)*\)?|schedule\s+\d+)\b/gi;

/** Clauses, the terms they define, and the mentions that resolve or do not. Built from passages. */
export function clauseIndex(chunks: { label: string; heading?: string | null; text: string }[]): ClauseIndex {
  const clauses: Clause[] = [];
  for (const c of chunks) {
    const number = clauseNumber(c.label);
    if (!number || !c.text.trim()) continue;
    const prev = clauses.find((x) => x.number === number);
    if (prev) prev.text += `\n\n${c.text.trim()}`;
    else clauses.push({ id: number, number, heading: c.heading ?? null, parent: null, text: c.text.trim() });
  }
  const have = new Set(clauses.map((c) => c.number));
  for (const c of clauses) c.parent = parentOf(c.number, have);
  const definitions: DefinedTerm[] = [];
  const seen = new Set<string>();
  for (const c of clauses) {
    for (const m of c.text.matchAll(MEANS)) {
      const term = m[1].trim();
      if (!term || seen.has(term)) continue;
      seen.add(term);
      definitions.push({ term, definition: m[2].trim(), clause: c.number });
    }
  }
  const references: ClauseRef[] = [];
  for (const c of clauses) {
    for (const m of c.text.matchAll(MENTION)) {
      const mention = m[1];
      references.push({ from: c.number, mention, to: targetOf(mention, have) });
    }
  }
  return { clauses, definitions, references };
}

const termUsed = (text: string, term: string) => {
  const esc = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|[^\\p{L}\\p{N}])${esc}(?=$|[^\\p{L}\\p{N}])`, 'u').test(text);
};

/** The words of one clause, plus the definition of a term it uses. Empty when the clause is not there. */
export function clauseAnswer(parsed: { chunks: { label: string; heading?: string | null; text: string }[] }, question: string): string {
  const m = question.match(/\b(clause|article|schedule|البند|المادة)\s+\(?([0-9\u0660-\u0669]+(?:\.[0-9\u0660-\u0669]+)*)\)?/i);
  if (!m) return '';
  const num = toLatinDigits(m[2]);
  const word = m[1].toLowerCase();
  const want = word === 'schedule' ? `Schedule ${num}` : word === 'article' ? `Article ${num}` : word === 'البند' ? `البند ${num}` : word === 'المادة' ? `المادة ${num}` : num;
  const idx = clauseIndex(parsed.chunks);
  const clause = idx.clauses.find((c) => c.number === want);
  if (!clause) return '';
  const defs = idx.definitions.filter((d) => termUsed(clause.text, d.term)).map((d) => `"${d.term}" means ${d.definition}.`);
  return [clause.text, ...defs].filter(Boolean).join('\n\n');
}

/** Definitions to add when the model is shown a clause (issue 452). */
export function definitionsFor(chunks: { label: string; heading?: string | null; text: string }[], shown: string): string[] {
  return clauseIndex(chunks)
    .definitions.filter((d) => termUsed(shown, d.term))
    .map((d) => `"${d.term}" means ${d.definition}.`);
}
