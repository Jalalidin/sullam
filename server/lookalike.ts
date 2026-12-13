// Addresses that read as another (#302): an email address, a web address or a host whose letters come from two
// alphabets that look alike, or whose name is written in Cyrillic or Greek letters that look Latin. Said to the
// person beside the address, with its plain form, where they approve and where they allow a site always.
// Server only: it reads punycode with node:url (server/invisible.ts is shared with the web app).
import { domainToASCII, domainToUnicode } from 'node:url';

const LATIN = /\p{Script=Latin}/u;
const LOOKS_LATIN = /[\p{Script=Cyrillic}\p{Script=Greek}]/u;
const SCRIPTS: [RegExp, { en: string; ar: string }][] = [
  [/\p{Script=Cyrillic}/u, { en: 'Cyrillic', ar: 'كيريلي' }],
  [/\p{Script=Greek}/u, { en: 'Greek', ar: 'يوناني' }],
  [/\p{Script=Arabic}/u, { en: 'Arabic', ar: 'عربي' }],
];
const scriptOf = (c: string) => SCRIPTS.find(([re]) => re.test(c))?.[1] || null;
// Cyrillic and Greek letters a reader takes for Latin ones: a name written only in these reads as a Latin name.
const READS_LATIN = new Set([...'аеорсухіјѕһӏԁԛԝү', ...'οιανρυκ']);

export interface LookAlike {
  /** The address in plain letters (its domain in punycode), when that differs from how it was written. */
  plain: string | null;
  /** How it reads, when it was written in punycode. */
  reads: string | null;
  /** The letters that are not Latin in a part that is, and their alphabet. */
  letters: { char: string; script: { en: string; ar: string } }[];
  /** A part written wholly in Cyrillic or Greek letters that look Latin, under a Latin ending such as .com. */
  whole: string | null;
}

/**
 * Whether an email address, a web address or a host reads as another (#302): a part that mixes Latin letters with
 * Cyrillic, Greek or Arabic ones (Arabic digits too), or a part written wholly in Cyrillic or Greek letters that
 * look Latin under a Latin ending. A punycode name (xn--) is judged as it reads. Latin alone, Arabic alone and
 * Cyrillic alone under a Cyrillic ending are ordinary.
 */
export function lookAlike(value: unknown): LookAlike | null {
  const v = String(value ?? '').trim();
  if (!v) return null;
  let local = '';
  let host = v;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(v)) {
    // The host as it is written: the parsed one is already in punycode.
    host = /^[a-z][a-z0-9+.-]*:\/\/(?:[^@/?#]*@)?(\[[^\]]*\]|[^/?#:]+)/i.exec(v)?.[1] || '';
    if (!host || host.startsWith('[')) return null;
  } else if (v.lastIndexOf('@') > 0) {
    local = v.slice(0, v.lastIndexOf('@'));
    host = v.slice(v.lastIndexOf('@') + 1);
  }
  host = host.replace(/\.$/, '');
  const reads = domainToUnicode(host.toLowerCase()) || host.toLowerCase();
  const labels = reads.split('.');
  const latinEnd = /^[a-z0-9-]+$/i.test(labels[labels.length - 1] || '') && labels.length > 1;
  const letters = new Map<string, { en: string; ar: string }>();
  for (const part of [...local.split(/[.+_-]/), ...labels])
    if (LATIN.test(part)) for (const c of part) {
      const s = scriptOf(c);
      if (s) letters.set(c, s);
    }
  let whole: string | null = null;
  if (latinEnd)
    for (const l of labels.slice(0, -1))
      if (!LATIN.test(l) && LOOKS_LATIN.test(l) && [...l].every((c) => !/\p{L}/u.test(c) || READS_LATIN.has(c))) whole ??= l;
  if (!letters.size && !whole) return null;
  const ascii = domainToASCII(reads) || host;
  const asWritten = local ? `${local}@${ascii}` : ascii;
  const puny = /(^|\.)xn--/i.test(host);
  const plain = !puny && ascii !== host.toLowerCase() ? asWritten : null;
  return { plain, reads: puny ? (local ? `${local}@${reads}` : reads) : null, letters: [...letters].map(([char, script]) => ({ char, script })), whole };
}

/** What to tell a person about an address that reads as another, in both languages, or null. */
export function addressNote(value: unknown): { en: string; ar: string } | null {
  const l = lookAlike(value);
  if (!l) return null;
  const v = String(value).trim();
  const byScript = new Map<string, { names: { en: string; ar: string }; chars: string[] }>();
  for (const x of l.letters) {
    const k = x.script.en;
    if (!byScript.has(k)) byScript.set(k, { names: x.script, chars: [] });
    byScript.get(k)!.chars.push(x.char);
  }
  const groups = [...byScript.values()];
  const en = [
    ...groups.map((g) => `${g.chars.join(', ')} ${g.chars.length === 1 ? 'is' : 'are'} ${g.names.en}`),
    ...(l.whole ? [`${l.whole} is written in letters that only look Latin`] : []),
  ].join(' and ');
  const ar = [...groups.map((g) => `${g.chars.join('، ')} ${g.names.ar}`), ...(l.whole ? [`${l.whole} مكتوب بحروف تشبه اللاتينية فقط`] : [])].join(' و');
  return {
    en: `${v} has unusual letters: ${en}, not Latin.${l.plain ? ` In plain letters it is ${l.plain}.` : ''}${l.reads ? ` It reads as ${l.reads}.` : ''}`,
    ar: `في ${v} حروف غير مألوفة: ${ar}، لا لاتيني.${l.plain ? ` وهو بالحروف اللاتينية ${l.plain}.` : ''}${l.reads ? ` ويُقرأ ${l.reads}.` : ''}`,
  };
}

/** How a site is named where a person allows it: its plain form when it reads as another, else as it reads (an Arabic name in Arabic). */
export function siteLabel(host: string): { en: string; ar: string } {
  const l = lookAlike(host);
  if (l) return { en: `on ${host} (unusual letters)`, ar: `على ${host} (حروف غير مألوفة)` };
  const reads = domainToUnicode(host) || host;
  return { en: `on ${reads}`, ar: `على ${reads}` };
}

