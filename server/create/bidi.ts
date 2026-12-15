// A number, a date or a Latin phrase inside Arabic text keeps the order it was written in.
// Western digits and Latin letters go in a first-strong isolate. Arabic-Indic digits go in a
// left-to-right override: an isolate does not stop a hyphen from reversing them (issue 219, issue 738).
// A bracket whose pair sits outside the phrase stays outside, so the Arabic text still mirrors it.
// Text that already holds isolates is returned unchanged, so the privacy-record export is not wrapped twice.

const FSI = '\u2068';
const PDI = '\u2069';
const LRO = '\u202D';
const PDF = '\u202C';

const MARK = /[\u202A-\u202E\u2066-\u2069]/;

const isLatin = (c: number) => (c >= 65 && c <= 90) || (c >= 97 && c <= 122);
const isIndic = (c: number) => (c >= 0x0660 && c <= 0x0669) || (c >= 0x06f0 && c <= 0x06f9);
const isDigit = (c: number) => (c >= 48 && c <= 57) || isIndic(c);
const isCore = (c: number) => isLatin(c) || isDigit(c);

/** Arabic letters and Arabic punctuation. Digits and the Arabic decimal separators are not stops. */
const isStop = (c: number) => {
  if (isIndic(c) || c === 0x066b || c === 0x066c) return false;
  return (c >= 0x0600 && c <= 0x06ff) || (c >= 0x0750 && c <= 0x077f) || (c >= 0x08a0 && c <= 0x08ff) || (c >= 0xfb50 && c <= 0xfdff) || (c >= 0xfe70 && c <= 0xfeff);
};

// What may sit inside a number or a name: the separators, and the space between two Latin words.
const GLUE = new Set([...' \t-+./,:\'’_#@&%~·–—\u00a0\u066b\u066c']);

const hasCoreAfter = (s: string, from: number) => {
  for (let j = from; j < s.length; ) {
    const c = s.codePointAt(j)!;
    if (isStop(c)) return false;
    if (isCore(c)) return true;
    const ch = s[j];
    if (ch === '(' || ch === ')' || GLUE.has(ch)) {
      j += c > 0xffff ? 2 : 1;
      continue;
    }
    return false;
  }
  return false;
};

const wrap = (m: string) => {
  let core = false;
  let indic = false;
  for (let i = 0; i < m.length; ) {
    const c = m.codePointAt(i)!;
    if (isCore(c)) core = true;
    if (isIndic(c)) indic = true;
    i += c > 0xffff ? 2 : 1;
  }
  if (!core) return m;
  return indic ? `${LRO}${m}${PDF}` : `${FSI}${m}${PDI}`;
};

/** A bracket whose partner is outside this slice stays outside the isolate, with its mirroring. */
const cutBrackets = (m: string) => {
  const opens: number[] = [];
  const cuts: number[] = [];
  for (let i = 0; i < m.length; i++) {
    if (m[i] === '(') opens.push(i);
    else if (m[i] === ')') {
      if (opens.length) opens.pop();
      else cuts.push(i);
    }
  }
  cuts.push(...opens);
  if (!cuts.length) return wrap(m);
  cuts.sort((a, b) => a - b);
  let out = '';
  let from = 0;
  for (const p of cuts) {
    out += wrap(m.slice(from, p)) + m[p];
    from = p + 1;
  }
  return out + wrap(m.slice(from));
};

/** Keeps each number, date and Latin phrase in `s` in the order it was written. */
export function isolateRuns(s: string): string {
  if (!s || MARK.test(s)) return s;
  let out = '';
  let i = 0;
  while (i < s.length) {
    const c0 = s.codePointAt(i)!;
    const plus = s[i] === '+' && isDigit(s.codePointAt(i + 1) ?? 0);
    if (!plus && !isCore(c0)) {
      const w = c0 > 0xffff ? 2 : 1;
      out += s.slice(i, i + w);
      i += w;
      continue;
    }
    let end = plus ? i + 1 : i + 1;
    while (end < s.length) {
      const c = s.codePointAt(end)!;
      if (c > 0xffff || isStop(c)) break;
      const ch = s[end];
      if (isCore(c) || ch === '(' || ch === ')') {
        end += 1;
        continue;
      }
      if (GLUE.has(ch) && hasCoreAfter(s, end + 1)) {
        end += 1;
        continue;
      }
      break;
    }
    while (end > i && GLUE.has(s[end - 1])) end -= 1;
    out += cutBrackets(s.slice(i, end));
    i = end;
  }
  return out;
}
