// Text handling for search: one normaliser for indexing, querying, embedding and highlighting,
// so Arabic and English match the same way everywhere.
//
// Arabic: strip tashkeel and tatweel, unify alef forms, alef maqsura → yaa, taa marbuta → haa,
// Arabic-Indic digits → Latin, then a light stemmer (definite article and common affixes).
// English: lower case, fold accents, then a light suffix stemmer.

const TASHKEEL = /[\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06DC\u06DF-\u06E8\u06EA-\u06ED]/g;
const TATWEEL = /\u0640/g;
const AR_DIGITS = /[\u0660-\u0669\u06F0-\u06F9]/g;

/** Character-level normalisation, safe to run on whole documents. */
export function normalizeText(s: string): string {
  return (s || '')
    .normalize('NFKC')
    .replace(TASHKEEL, '')
    .replace(TATWEEL, '')
    .replace(/[\u0622\u0623\u0625\u0671]/g, '\u0627')
    .replace(/\u0649/g, '\u064A')
    .replace(/\u0624/g, '\u0648')
    .replace(/\u0626/g, '\u064A')
    .replace(/\u0629/g, '\u0647')
    .replace(AR_DIGITS, (d) => String((d.charCodeAt(0) & 0xf) % 10))
    .replace(/[\u2018\u2019]/g, "'")
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '');
}

const isArabicWord = (w: string) => /[\u0600-\u06FF]/.test(w);

const AR_PREFIXES = ['وال', 'بال', 'كال', 'فال', 'لل', 'ال'];
const AR_SUFFIXES = ['ات', 'ون', 'ين'];

// Same-root forms a light stemmer cannot join (verbal nouns, broken plurals), keyed by
// their stemmed, normalised form. Small and municipal-specific on purpose.
const AR_ROOTS: Record<string, string> = {
  ترخيص: 'رخص',
  تراخيص: 'رخص',
  معفي: 'اعفاء',
  معفا: 'اعفاء',
};

function stemArabic(w: string): string {
  for (const p of AR_PREFIXES) {
    if (w.startsWith(p) && w.length - p.length >= 3) {
      w = w.slice(p.length);
      break;
    }
  }
  for (const s of AR_SUFFIXES) {
    if (w.endsWith(s) && w.length - s.length >= 3) {
      w = w.slice(0, -s.length);
      break;
    }
  }
  if (w.endsWith('\u0647') && w.length >= 4) w = w.slice(0, -1);
  return AR_ROOTS[w] ?? w;
}

function stemEnglish(w: string): string {
  if (w.length <= 3 || /\d/.test(w)) return w;
  if (w.endsWith("'s")) w = w.slice(0, -2);
  if (w.endsWith('ies') && w.length > 4) w = w.slice(0, -3) + 'y';
  else if (/(sses|xes|zes|ches|shes)$/.test(w)) w = w.slice(0, -2);
  else if (w.endsWith('s') && !/(ss|us|is)$/.test(w) && w.length > 3) w = w.slice(0, -1);
  if (w.endsWith('ments') || w.endsWith('ment')) {
    const base = w.replace(/ments?$/, '');
    if (base.length >= 4) w = base;
  }
  if (w.endsWith('ing') && w.length > 5) {
    w = w.slice(0, -3);
    if (/([b-df-hj-np-tv-z])\1$/.test(w) && !/(ll|ss|zz)$/.test(w)) w = w.slice(0, -1);
  } else if (w.endsWith('ed') && w.length > 4) {
    w = w.slice(0, -2);
    if (/([b-df-hj-np-tv-z])\1$/.test(w) && !/(ll|ss|zz)$/.test(w)) w = w.slice(0, -1);
  }
  if (w.endsWith('ly') && w.length > 5) w = w.slice(0, -2);
  if (w.endsWith('e') && w.length > 4) w = w.slice(0, -1);
  return w;
}

/** Stem one already-normalised word. */
export function stem(w: string): string {
  return isArabicWord(w) ? stemArabic(w) : stemEnglish(w);
}

const STOP = new Set(
  (
    'a an the of for to in on at by and or is are be been was were with as it its this that these those from what which who whom how ' +
    'do does did can could should would will shall may might must i we you he she they my our your their me us them any if not no ' +
    'there here about into than then so such also please tell show find give me get all some more most other per each via many much ' +
    // Arabic (already normalised: ى→ي, أ→ا, ة→ه)
    'في من علي الي عن مع هذا هذه ذلك تلك التي الذي الذين و او ثم ان كان كانت ما لا هل كيف ماذا متي كل اي قد تم عند بعد قبل حتي لم لن هو هي هم نحن انا انت ' +
    'او بين اذا لكن ايضا وفق حسب لدي له لها به بها فيه فيها منه منها عليه عليها'
  ).split(/\s+/),
);

// Words, plus numbers like 4.2 or 3,800 kept whole (so "§4.2" is one searchable token).
const WORD = /\d+(?:[.,]\d+)*|[\p{L}\p{N}]+/gu;

export interface Token {
  raw: string; // as written in the source
  norm: string; // normalised and stemmed
  start: number;
  end: number;
}

/** Tokens of a source string, with positions in the original text (for highlighting). */
export function tokenizeWithPos(text: string): Token[] {
  const out: Token[] = [];
  // Strip diacritics position-preservingly: walk the original, normalising each match.
  const re = /[\p{L}\p{M}\p{N}\u0640]+(?:[.,]\d+)*/gu;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const raw = m[0];
    const n = normalizeText(raw).replace(/,(?=\d{3}\b)/g, '');
    const parts = n.match(WORD) || [];
    for (const p of parts) out.push({ raw, norm: stem(p), start: m.index, end: m.index + raw.length });
  }
  return out;
}

/** Normalised, stemmed terms. Stop words are dropped unless keepStop. */
export function terms(text: string, keepStop = false): string[] {
  const n = normalizeText(text).replace(/(\d),(?=\d{3}\b)/g, '$1');
  const out: string[] = [];
  for (const w of n.match(WORD) || []) {
    if (!keepStop && STOP.has(w)) continue;
    const s = stem(w);
    if (!s) continue;
    if (!keepStop && s.length < 2 && !/\d/.test(s)) continue;
    out.push(s);
  }
  return out;
}

/** Text as stored in the full-text index: terms joined by spaces. */
export const indexText = (text: string) => terms(text, false).join(' ');

/** FTS5 MATCH expression: OR of quoted terms, prefix-matched when long enough. */
export function ftsQuery(q: string): string | null {
  const ts = [...new Set(terms(q))].slice(0, 24);
  if (!ts.length) return null;
  return ts.map((t) => `"${t.replace(/"/g, '""')}"${t.length >= 4 && !/^\d/.test(t) ? '*' : ''}`).join(' OR ');
}

export interface Seg {
  t: string;
  hit?: boolean;
}

/** The words of `text` that match a word of the query (the same test the Library screen highlights with). */
function queryHits(text: string, q: string) {
  const qs = [...new Set(terms(q))];
  const isHit = (norm: string) => qs.some((t) => norm === t || (t.length >= 4 && norm.startsWith(t)) || (norm.length >= 4 && t.startsWith(norm)));
  return tokenizeWithPos(text).filter((t) => isHit(t.norm));
}

/** Positions just after a sentence or table-row end (. ! ? ؟ ۔ before a space, or a line break) in [from, to]. */
function sentenceStarts(text: string, from: number, to: number) {
  const out: number[] = [];
  const re = /[.!?؟۔](?=\s)|\n/g;
  re.lastIndex = Math.max(0, from - 1);
  for (let m = re.exec(text); m && m.index < to; m = re.exec(text)) if (m.index + 1 >= from) out.push(m.index + 1);
  return out;
}

/**
 * The part of a passage the question matched, at most `maxLen` characters: the stretch holding the most
 * query words, with room after them for the answer (a fee follows "the fee for category 12 is").
 * It starts at a sentence or row start and ends at a sentence or row end when one is near, else at a
 * space, so no word or number is cut. A passage that fits is returned whole. `cut` says text was left out.
 */
export function matchWindow(text: string, q: string, maxLen: number): { text: string; start: number; end: number; cut: boolean } {
  const len = text.length;
  if (len <= maxLen) return { text, start: 0, end: len, cut: false };
  const slack = Math.max(20, Math.min(200, Math.floor(maxLen / 4)));
  const hits = queryHits(text, q);
  let from = 0;
  let to = 0;
  let best = 0;
  for (let i = 0, j = 0; i < hits.length; i++) {
    j = Math.max(j, i);
    while (j + 1 < hits.length && hits[j + 1].end - hits[i].start <= maxLen - 2 * slack) j++;
    if (j - i + 1 > best) {
      best = j - i + 1;
      from = hits[i].start;
      to = hits[j].end;
    }
  }
  let start = Math.max(0, Math.min(from - Math.floor((maxLen - (to - from)) / 3), len - maxLen));
  if (start > 0) {
    // Only forward, and never past the first matched word, so the end still reaches the last one.
    const near = sentenceStarts(text, start, Math.min(from, start + slack));
    if (near.length) start = near[0];
    else {
      const sp = text.indexOf(' ', start);
      if (sp >= 0 && sp < Math.min(from, start + slack)) start = sp + 1;
    }
    while (start < len && /\s/.test(text[start])) start++;
    if (start < len && /[\uDC00-\uDFFF]/.test(text[start])) start++;
  }
  let end = Math.min(len, start + maxLen);
  if (end < len) {
    const near = sentenceStarts(text, Math.max(to, end - slack), end);
    if (near.length) end = near[near.length - 1];
    else {
      const sp = text.lastIndexOf(' ', end);
      if (sp > Math.max(start, to - 1)) end = sp;
    }
    if (/[\uDC00-\uDFFF]/.test(text[end])) end--;
  }
  return { text: text.slice(start, end).trim(), start, end, cut: start > 0 || end < len };
}

/** Picks the window of `text` with the most query hits and marks them. */
export function highlight(text: string, q: string, maxLen = 280): Seg[] {
  const hits = queryHits(text, q);
  let start = 0;
  if (hits.length && text.length > maxLen) {
    let best = 0;
    let bestStart = hits[0].start;
    for (let i = 0; i < hits.length; i++) {
      let n = 0;
      for (let j = i; j < hits.length && hits[j].end - hits[i].start <= maxLen - 40; j++) n++;
      if (n > best) {
        best = n;
        bestStart = hits[i].start;
      }
    }
    start = Math.max(0, bestStart - 60);
    // Start at a word boundary.
    if (start > 0) {
      const sp = text.lastIndexOf(' ', start);
      start = sp > 0 && start - sp < 30 ? sp + 1 : start;
    }
  }
  let end = Math.min(text.length, start + maxLen);
  if (end < text.length) {
    const sp = text.indexOf(' ', end);
    end = sp > 0 && sp - end < 30 ? sp : end;
  }
  const segs: Seg[] = [];
  if (start > 0) segs.push({ t: '… ' });
  let at = start;
  const seen = new Set<number>();
  for (const h of hits) {
    if (h.start < start || h.end > end || seen.has(h.start)) continue;
    seen.add(h.start);
    if (h.start > at) segs.push({ t: text.slice(at, h.start) });
    segs.push({ t: text.slice(h.start, h.end), hit: true });
    at = h.end;
  }
  if (at < end) segs.push({ t: text.slice(at, end) });
  if (end < text.length) segs.push({ t: ' …' });
  return segs.map((s) => ({ ...s, t: s.t.replace(/\s+/g, ' ') }));
}

/** Plain text from light Markdown (for snippets and the model). */
export function plain(md: string): string {
  return (md || '')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/(^|\s)\*([^*\n]+)\*/g, '$1$2')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/^\s*[-*]\s+/gm, '• ')
    .replace(/^\|?[-:\s|]+\|?$/gm, '')
    .replace(/\s*\|\s*/g, ' | ')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{2,}/g, '\n')
    .trim();
}

export const isArabicText = (s: string) => {
  const ar = (s.match(/[\u0600-\u06FF]/g) || []).length;
  const lat = (s.match(/[A-Za-z]/g) || []).length;
  return ar > lat;
};

/** Local calendar date (YYYY-MM-DD) for validity checks. */
export function today(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export function slug(s: string): string {
  return (
    normalizeText(s)
      .replace(/[^a-z0-9\u0600-\u06FF]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || 'doc'
  );
}
