// Small text helpers the agent's parts share (stage 9E, from harness.ts): shortening, the sources' numbers,
// and a rough token count for when a provider reports none.
/** Shortens long text at its end, keeping its lines. */
export const capText = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s);

export const dropSourceNumbers = (s: string) => (s.includes('[') ? s.replace(/[ \t]?(?:\[\d{1,3}\])+/g, '') : s);

export const clip = (s: string, n: number) => {
  const one = s.replace(/\s+/g, ' ').trim();
  return one.length > n ? one.slice(0, n - 1).trimEnd() + '…' : one;
};

export const isArabicChar = (c: number) => (c >= 0x0600 && c <= 0x06ff) || (c >= 0x0750 && c <= 0x077f) || (c >= 0xfb50 && c <= 0xfeff);

/** Rough count for when a provider reports none: about 4 characters a token for Latin script, 2.5 for Arabic. */
export function estimateTokens(s: string) {
  let ar = 0;
  for (let i = 0; i < s.length; i++) if (isArabicChar(s.charCodeAt(i))) ar++;
  return Math.round((s.length - ar) / 4 + ar / 2.5);
}
