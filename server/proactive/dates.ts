// Calendar arithmetic on Asia/Dubai dates (YYYY-MM-DD). Working days come from the pack's calendar
// (server/calendar.ts). Plain UTC maths on date strings avoids time-zone drift around midnight.
const TZ = 'Asia/Dubai';
const DAY = 86_400_000;

export const dubaiDate = (d: Date | string = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(d));
export const dubaiTime = (d: Date = new Date()) => new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: false }).format(d);

const ms = (iso: string) => {
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
  return Date.UTC(y, m - 1, d);
};
const iso = (t: number) => new Date(t).toISOString().slice(0, 10);

export const isDate = (v: any) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v);
export const addDays = (d: string, n: number) => iso(ms(d) + n * DAY);
export const daysBetween = (a: string, b: string) => Math.round((ms(b) - ms(a)) / DAY);

// Working days follow the pack's calendar (weekend and public holidays), shared with routines and formulas.
export { addWorkingDays, workingDaysBetween } from '../calendar.ts';

/** Monday of the week containing d. */
export function weekStart(d: string) {
  const t = ms(d);
  const w = (new Date(t).getUTCDay() + 6) % 7;
  return iso(t - w * DAY);
}

export function shortDate(d: string, lang: 'en' | 'ar') {
  return new Intl.DateTimeFormat(lang === 'ar' ? 'ar-AE-u-nu-latn' : 'en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(ms(d)));
}
export function longDate(d: string, lang: 'en' | 'ar') {
  return new Intl.DateTimeFormat(lang === 'ar' ? 'ar-AE-u-nu-latn' : 'en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(ms(d)));
}

/** True when hh:mm (Dubai) falls inside [from, to), which may wrap past midnight. */
export function inWindow(now: string, from: string, to: string) {
  return from <= to ? now >= from && now < to : now >= from || now < to;
}
