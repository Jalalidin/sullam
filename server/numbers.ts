// Numbers, amounts and dates as people write them in the Gulf, read into values: "AED 1,250.50", "45,000 درهم",
// "د.إ 900", "١٬٢٥٠٫٥٠", "(1,200)", "15%", "١٥٪", "15/12/2026" (day first, the office's habit), "15 Dec 2026".
// Each comes back with an Excel number format that shows it as it was written, so a workbook Sullam makes
// (server/create/xlsx.ts, issue 641) adds them up instead of keeping them as text. One reader in one place: record
// fields (issue 458) and drafted conditions (issue 457) are to read numbers here too. Imports keep their own,
// stricter reader (server/imports/parse.ts), which refuses a currency it does not know and reads CR and DR.

const AR_DIGITS = /[٠-٩۰-۹]/g;

/** Arabic-Indic and Persian digits as 0–9; the Arabic decimal mark, thousands mark and percent sign as ".", "," and "%"; the minus sign (−) as "-"; no-break spaces as spaces. */
export function latinNumber(s: string): string {
  return s
    .replace(AR_DIGITS, (d) => String((d.charCodeAt(0) & 0xf) % 10))
    .replace(/٫/g, '.')
    .replace(/٬/g, ',')
    .replace(/٪/g, '%')
    .replace(/−/g, '-')
    .replace(/[\u00A0\u2009\u202F]/g, ' ');
}

// Currencies written before or after an amount: codes in any case, signs and Arabic words as they are written.
// Longest first, so "Dhs" is not read as "Dh" followed by "s".
const CURRENCIES = ['AED', 'Dhs', 'Dh', 'Dirhams', 'Dirham', 'USD', 'US$', 'EUR', 'GBP', 'SAR', 'QAR', 'KWD', 'BHD', 'OMR', 'EGP', 'JOD', 'INR', 'PKR', '$', '€', '£', '﷼', 'درهم', 'دراهم', 'د.إ', 'ريال', 'ر.س', 'ر.ق', 'ر.ع', 'دينار', 'د.ك', 'د.ب', 'جنيه', 'ج.م'].sort((a, b) => b.length - a.length);
const ALT = CURRENCIES.map((c) => c.replace(/[.$]/g, '\\$&')).join('|');
const BEFORE = new RegExp(`^(${ALT})\\.?(\\s*)(?=[-(\\d])`, 'i');
const AFTER = new RegExp(`(?<=[\\d)])(\\s*)(${ALT})\\.?$`, 'i');

const DAY = 86_400_000;
const EPOCH = Date.UTC(1899, 11, 30);
const daysIn = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();

/** A value read from what someone wrote, and the Excel number format that shows it the same way (null: General). */
export interface Written {
  value: number;
  kind: 'number' | 'percent' | 'date';
  format: string | null;
}

/** A currency as Excel writes it in a number format: in quotes, with the space it was written with. */
const quoted = (c: string) => `"${c.replace(/"/g, '')}"`;
const places = (n: number) => (n ? '.' + '0'.repeat(Math.max(2, n)) : '');

/**
 * An amount, a plain number or a percentage as written, or null when it is not one. A plain whole number with a
 * leading zero ("0501234567") or more than eleven digits (an ID) is not a number: it stays text, as typed.
 */
export function readAmount(written: string): Written | null {
  let t = latinNumber(String(written ?? '')).trim();
  if (!t || !/\d/.test(t) || t.length > 60) return null;
  let neg = false;
  let brackets = false;
  const unwrap = () => {
    if (!brackets && /^\(.*\)$/.test(t)) (brackets = true), (t = t.slice(1, -1).trim());
    if (!neg && !brackets && t.startsWith('-')) (neg = true), (t = t.slice(1).trim());
  };
  unwrap();
  let currency: string | null = null;
  let before = false;
  let space = '';
  const b = BEFORE.exec(t);
  if (b) {
    currency = b[1];
    before = true;
    space = b[2] ? ' ' : '';
    t = t.slice(b[0].length).trim();
  } else {
    const a = AFTER.exec(t);
    if (a) {
      currency = a[2];
      space = a[1] ? ' ' : '';
      t = t.slice(0, a.index).trim();
    }
  }
  unwrap();
  let percent = false;
  if (!currency && /\s?%$/.test(t)) (percent = true), (t = t.replace(/\s?%$/, ''));
  const m = /^(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?$/.exec(t);
  if (!m) return null;
  const grouped = m[1].includes(',');
  // Phone numbers, IDs and codes keep their leading zero and their digits.
  if (!grouped && (/^0\d/.test(m[1]) || m[1].length > 11)) return null;
  let value = Number(m[1].replace(/,/g, '') + (m[2] ? '.' + m[2] : ''));
  if (!Number.isFinite(value)) return null;
  if (neg || brackets) value = -value;
  const decimals = (m[2] || '').length;
  let format: string | null;
  if (percent) {
    value /= 100;
    format = `${grouped ? '#,##0' : '0'}${places(decimals)}%`;
  } else if (currency) {
    const n = `#,##0${places(decimals)}`;
    format = before ? `${quoted(currency)}${space}${n}` : `${n}${space}${quoted(currency)}`;
  } else format = grouped ? `#,##0${places(decimals)}` : null;
  if (brackets) {
    const shown = format ?? `0${decimals ? '.' + '0'.repeat(decimals) : ''}`;
    format = `${shown};(${shown})`;
  }
  return { value, kind: percent ? 'percent' : 'number', format };
}

const MONTHS: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12, january: 1, february: 2, march: 3, april: 4, june: 6, july: 7, august: 8, september: 9, october: 10, november: 11, december: 12 };
const TIME = '(?:[ T]+(\\d{1,2}):(\\d{2})(?::(\\d{2}))?)?';
// A date-format separator written as itself, whatever the reader's own date separator is.
const sep = (s: string) => (s === ' ' ? ' ' : `\\${s}`);
const pad = (written: string, letter: string) => (written.length > 1 ? letter + letter : letter);

/**
 * A date as written, day first when it is all numbers ("15/12/2026", "15-12-2026", "15.12.2026"), year first
 * ("2026-12-15", "2026/12/15"), or with an English month ("15 Dec 2026", "December 15, 2026"), with a time of day
 * after it or not. Null for a date that does not exist (31/02/2026), one that only reads month first
 * (12/25/2026), and a two-digit year (15/12/26): those stay text rather than being guessed.
 */
export function readDate(written: string): Written | null {
  const t = latinNumber(String(written ?? '')).trim().replace(/\s+/g, ' ');
  if (t.length > 40) return null;
  let y: number, mo: number, d: number;
  let format: string;
  let time: string[] = [];
  let m: RegExpExecArray | null;
  if ((m = new RegExp(`^(\\d{4})-(\\d{2})-(\\d{2})${TIME}$`).exec(t))) {
    [y, mo, d] = [+m[1], +m[2], +m[3]];
    format = 'yyyy\\-mm\\-dd';
    time = m.slice(4);
  } else if ((m = new RegExp(`^(\\d{4})([/.])(\\d{1,2})\\2(\\d{1,2})${TIME}$`).exec(t))) {
    [y, mo, d] = [+m[1], +m[3], +m[4]];
    format = `yyyy${sep(m[2])}${pad(m[3], 'm')}${sep(m[2])}${pad(m[4], 'd')}`;
    time = m.slice(5);
  } else if ((m = new RegExp(`^(\\d{1,2})([/.\\-])(\\d{1,2})\\2(\\d{4})${TIME}$`).exec(t))) {
    [d, mo, y] = [+m[1], +m[3], +m[4]];
    format = `${pad(m[1], 'd')}${sep(m[2])}${pad(m[3], 'm')}${sep(m[2])}yyyy`;
    time = m.slice(5);
  } else if ((m = /^(\d{1,2})[ -]([A-Za-z]{3,9})\.?,?[ -](\d{4})$/.exec(t)) && MONTHS[m[2].toLowerCase()]) {
    [d, mo, y] = [+m[1], MONTHS[m[2].toLowerCase()], +m[3]];
    format = `${pad(m[1], 'd')} ${m[2].length > 4 ? 'mmmm' : 'mmm'} yyyy`;
  } else if ((m = /^([A-Za-z]{3,9})\.? (\d{1,2})(,?) (\d{4})$/.exec(t)) && MONTHS[m[1].toLowerCase()]) {
    [mo, d, y] = [MONTHS[m[1].toLowerCase()], +m[2], +m[4]];
    format = `${m[1].length > 4 ? 'mmmm' : 'mmm'} ${pad(m[2], 'd')}${m[3]} yyyy`;
  } else return null;
  if (!(y > 1900 && y <= 9999 && mo >= 1 && mo <= 12 && d >= 1 && d <= daysIn(y, mo))) return null;
  let serial = Math.round((Date.UTC(y, mo - 1, d) - EPOCH) / DAY);
  if (time[0] != null) {
    const [h, mi, s] = [+time[0], +time[1], +(time[2] || 0)];
    if (!(h <= 23 && mi <= 59 && s <= 59)) return null;
    serial += (h * 3600 + mi * 60 + s) / 86400;
    format += ` ${pad(time[0], 'h')}:mm${time[2] != null ? ':ss' : ''}`;
  }
  return { value: serial, kind: 'date', format };
}

/** An amount, a percentage or a date as written, or null. */
export const readWritten = (s: string): Written | null => readAmount(s) ?? readDate(s);

/**
 * Text that a reader would take for a number: digits with separators, a sign, brackets or a percent, and at most
 * a word or sign before and after ("1.234,50", "about 300", "300 dirhams", "12/25/2026"). Used to name the text
 * cells a formula reads as numbers, which it then leaves out or cannot work out.
 */
export function looksNumeric(s: string): boolean {
  let t = latinNumber(String(s ?? '')).trim();
  if (!/\d/.test(t) || t.length > 40) return false;
  if (/^\d{1,4}[/.\-]\d{1,2}[/.\-]\d{1,4}$/.test(t)) return true;
  t = t.replace(/^[^\d\s()+\-]{1,12}\s*/u, '').replace(/\s*[^\d\s()%]{1,12}$/u, '');
  return /^[(+\-~]*\s*\d[\d.,' ]*\s*[)%]*$/.test(t);
}
