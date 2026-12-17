// Calendar arithmetic on office-zone dates (YYYY-MM-DD). The names dubaiDate and dubaiTime stay.
// Working days come from the pack's calendar (server/calendar.ts). Plain UTC maths on date strings
// avoids time-zone drift around midnight.
import { TIME_ZONE } from '../resident/when.ts';

const DAY = 86_400_000;

// A formatter is costly to make and cheap to use, so each kind is made once (issue 393: a run made thousands).
const formats = new Map<string, Intl.DateTimeFormat>();
const fmt = (locale: string, o: Intl.DateTimeFormatOptions) => {
  const key = locale + JSON.stringify(o);
  let f = formats.get(key);
  if (!f) formats.set(key, (f = new Intl.DateTimeFormat(locale, o)));
  return f;
};

export const dubaiDate = (d: Date | string = new Date()) => fmt('en-CA', { timeZone: TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(d));
export const dubaiTime = (d: Date = new Date()) => fmt('en-GB', { timeZone: TIME_ZONE, hour: '2-digit', minute: '2-digit', hour12: false }).format(d);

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
  return fmt(lang === 'ar' ? 'ar-AE-u-nu-latn' : 'en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(ms(d)));
}
export function longDate(d: string, lang: 'en' | 'ar') {
  return fmt(lang === 'ar' ? 'ar-AE-u-nu-latn' : 'en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(ms(d)));
}
