// One way to fold text for matching, so a word finds its record however it was typed: Arabic without
// tashkeel or tatweel, alef forms as bare alef, alef maqsura as yaa, hamza seats as their letter, taa marbuta
// as haa, Arabic-Indic digits as Latin; Latin in lower case without accents. Character-level only, so it is
// safe on whole documents and a folded query is a substring of the folded text it should find. The library
// (server/kb/text.ts) stems on top of it; record lists and the command palette match on it (issue 395), and
// conversation search and memory are to use it too (issue 68).

const TASHKEEL = /[ؐ-ًؚ-ٰٟۖ-ۜ۟-۪ۨ-ۭ]/g;
const TATWEEL = /ـ/g;
const AR_DIGITS = /[٠-٩۰-۹]/g;

export function fold(s: string): string {
  return (s || '')
    .normalize('NFKC')
    .replace(TASHKEEL, '')
    .replace(TATWEEL, '')
    .replace(/[آأإٱ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ؤ/g, 'و')
    .replace(/ئ/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(AR_DIGITS, (d) => String((d.charCodeAt(0) & 0xf) % 10))
    .replace(/[‘’]/g, "'")
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '');
}

/** Every value of a record's data as one folded line, for matching: strings, numbers and what lists and tables hold, never field names. */
export function foldValues(title: string | null | undefined, data: Record<string, any>): string {
  const out: string[] = [title || ''];
  const walk = (v: any, depth: number) => {
    if (v == null || depth > 4) return;
    if (typeof v === 'string' || typeof v === 'number') out.push(String(v));
    else if (Array.isArray(v)) for (const x of v) walk(x, depth + 1);
    else if (typeof v === 'object') for (const x of Object.values(v)) walk(x, depth + 1);
  };
  walk(data, 0);
  return fold(out.join('\n'));
}
