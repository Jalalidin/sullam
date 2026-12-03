// Sample data is written for one day: pack.yaml `demo: { anchor: 'YYYY-MM-DD' }`. So that a walk-through
// looks the same on any later day (what is overdue, what lapses this week, what Sullam noticed), every
// ISO date in the sample data moves by the days between that anchor and today in Dubai. Times and
// offsets are kept. Dates inside file names and reference numbers (Bank_Statement_2026-11-06.csv,
// PAY-2026-11-09-…) are left alone. Dates written out in words ("sent on 4 November 2026",
// "حتى 31 يناير 2027") move too in sample records and simulated system answers, so a note agrees
// with the fields beside it; in workflow and watch definitions they are policy text and stay.
// SULLAM_DEMO_DATES=fixed (or demoDates: fixed in sullam.config.yaml) keeps the dates as written.
import { config } from '../config.ts';
import { dubaiDate } from '../proactive/dates.ts';

const DAY = 86_400_000;
const ISO = /(?<![\w./\\-])(20\d{2})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])(?!\d)/g;
const DMY = /(?<![\w./-])(0[1-9]|[12]\d|3[01])\/(0[1-9]|1[0-2])\/(20\d{2})(?![\d/])/g;
const COMPACT = /(?<=\/)(0[1-9]|[12]\d|3[01])(0[1-9]|1[0-2])(20\d{2})(?=\/)/g;
const EN_MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const AR_MONTHS = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];
const WORDS = new RegExp(`(?<![\\d/])([1-9]|[12]\\d|3[01]) (${[...EN_MONTHS, ...AR_MONTHS].join('|')}) (20\\d{2})(?!\\d)`, 'g');

const utc = (y: number, m: number, d: number) => {
  const t = Date.UTC(y, m - 1, d);
  const x = new Date(t);
  return x.getUTCFullYear() === y && x.getUTCMonth() === m - 1 && x.getUTCDate() === d ? t : NaN; // 2026-02-31 is not a date
};
const move = (y: string, m: string, d: string, days: number) => {
  const t = utc(+y, +m, +d);
  return Number.isNaN(t) ? null : new Date(t + days * DAY);
};
const p2 = (n: number) => String(n).padStart(2, '0');

export const isAnchor = (v: any) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(utc(+v.slice(0, 4), +v.slice(5, 7), +v.slice(8, 10)));

/** Days the sample data moves: today in Dubai minus pack.yaml's demo.anchor (0 without an anchor). */
export function demoShiftDays(meta: any, today = dubaiDate()): number {
  if (config.demoDates === 'fixed') return 0;
  const a = meta?.demo?.anchor;
  if (!isAnchor(a) || !isAnchor(today)) return 0;
  return Math.round((utc(+today.slice(0, 4), +today.slice(5, 7), +today.slice(8, 10)) - utc(+a.slice(0, 4), +a.slice(5, 7), +a.slice(8, 10))) / DAY);
}

/** One ISO date (YYYY-MM-DD, alone or at the start of a timestamp) moved by `days`. */
export function shiftIso(s: string, days: number): string {
  if (!days) return s;
  return s.replace(ISO, (all, y, m, d) => {
    const t = move(y, m, d, days);
    return t ? `${t.getUTCFullYear()}-${p2(t.getUTCMonth() + 1)}-${p2(t.getUTCDate())}` : all;
  });
}

/** Dates written as "4 November 2026" or "4 نوفمبر 2026" moved by `days`, in the same language. */
export function shiftWords(s: string, days: number): string {
  if (!days) return s;
  return s.replace(WORDS, (all, d, name, y) => {
    const en = EN_MONTHS.indexOf(name);
    const months = en >= 0 ? EN_MONTHS : AR_MONTHS;
    const t = move(y, String(months.indexOf(name) + 1), d, days);
    return t ? `${t.getUTCDate()} ${months[t.getUTCMonth()]} ${t.getUTCFullYear()}` : all;
  });
}

/** Every ISO date in strings and object keys, however deep (and, with words, written-out dates);
 *  numbers, booleans and null are kept. */
export function shiftDates<T>(value: T, days: number, opts: { words?: boolean } = {}): T {
  if (!days) return value;
  const walk = (v: any): any => {
    if (typeof v === 'string') return opts.words ? shiftWords(shiftIso(v, days), days) : shiftIso(v, days);
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [shiftIso(k, days), walk(x)]));
    return v;
  };
  return walk(value);
}

/** A sample file's text (a bank statement, say): ISO, DD/MM/YYYY, /DDMMYYYY/ and written-out dates move by `days`. */
export function shiftDatesInText(text: string, days: number): string {
  if (!days) return text;
  return shiftWords(shiftIso(text, days), days)
    .replace(DMY, (all, d, m, y) => {
      const t = move(y, m, d, days);
      return t ? `${p2(t.getUTCDate())}/${p2(t.getUTCMonth() + 1)}/${t.getUTCFullYear()}` : all;
    })
    .replace(COMPACT, (all, d, m, y) => {
      const t = move(y, m, d, days);
      return t ? `${p2(t.getUTCDate())}${p2(t.getUTCMonth() + 1)}${t.getUTCFullYear()}` : all;
    });
}
