// Small text helpers the agent's parts share (stage 9E, from harness.ts): shortening, the sources' numbers,
// and a rough token count for when a provider reports none.

// String lengths count UTF-16 units, and an emoji (or another character outside the basic plane) takes
// two of them. A cut between the two leaves half a character, which some model APIs refuse outright
// ("no low surrogate in string"); the refused text then stays in the job and every later request fails.
const isHigh = (c: number) => c >= 0xd800 && c <= 0xdbff;
const isLow = (c: number) => c >= 0xdc00 && c <= 0xdfff;

/** The first n units of s, one fewer where the cut would split a character in two. */
export function cutText(s: string, n: number) {
  if (s.length <= n) return s;
  const end = Math.max(0, n);
  return s.slice(0, end > 0 && isHigh(s.charCodeAt(end - 1)) ? end - 1 : end);
}

/** The last n units of s, one fewer where the cut would split a character in two. */
export function tailText(s: string, n: number) {
  if (s.length <= n) return s;
  const start = s.length - Math.max(0, n);
  return s.slice(start < s.length && isLow(s.charCodeAt(start)) ? start + 1 : start);
}

const LONE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

/** s with any half character replaced by U+FFFD, as String.prototype.toWellFormed does. */
export const wellFormed = (s: string) => s.replace(LONE, '\uFFFD');

/** A JSON.stringify replacer that makes every string value well-formed before it is written. Property names
 * are left as they are: a half character in a key is not expected. */
export const wellFormedJson = (_key: string, v: unknown) => (typeof v === 'string' ? wellFormed(v) : v);

/** Shortens long text at its end, keeping its lines. */
export const capText = (s: string, n: number) => (s.length > n ? cutText(s, n - 1).trimEnd() + '…' : s);

export const dropSourceNumbers = (s: string) => (s.includes('[') ? s.replace(/[ \t]?(?:\[\d{1,3}\])+/g, '') : s);

export const clip = (s: string, n: number) => {
  const one = s.replace(/\s+/g, ' ').trim();
  return one.length > n ? cutText(one, n - 1).trimEnd() + '…' : one;
};

export const isArabicChar = (c: number) => (c >= 0x0600 && c <= 0x06ff) || (c >= 0x0750 && c <= 0x077f) || (c >= 0xfb50 && c <= 0xfeff);

/** Rough count for when a provider reports none: about 4 characters a token for Latin script, 2.5 for Arabic. */
export function estimateTokens(s: string) {
  let ar = 0;
  for (let i = 0; i < s.length; i++) if (isArabicChar(s.charCodeAt(i))) ar++;
  return Math.round((s.length - ar) / 4 + ar / 2.5);
}
