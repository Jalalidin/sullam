// When a goal runs, as a croner pattern in the office time zone, and in words.
import fs from 'node:fs';
import { Cron } from 'croner';
import { config } from '../config.ts';
import { workingWeek } from '../calendar.ts';
import type { Bi, When } from './types.ts';

// ---- the office time zone --------------------------------------------------------------------------------
// SULLAM_TIMEZONE, or timezone in the settings file, is the one clock for schedules, quiet hours, the
// usage day and reference numbers. Left unset, the computer's zone is used, and a zone given in TZ (as
// the checks do) wins over the zone the computer was set to. A Mac taken to another country, with no
// office zone set, changes quiet hours, the morning brief and every schedule.
let ownTz = false;
function zoneNow(): string {
  if (!process.env.TZ || ownTz) {
    try {
      // macOS and Linux keep the system's zone as a link: /var/db/timezone/zoneinfo/Asia/Dubai.
      const m = /zoneinfo\/(.+)$/.exec(fs.readlinkSync('/etc/localtime'));
      if (m && m[1] && !m[1].startsWith('posix/') && isZone(m[1])) return m[1];
    } catch {
      /* not a link here */
    }
  }
  return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
}
const isZone = (tz: string) => {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
};
/** The office zone when one is set, otherwise the computer's zone. */
function officeNow(): string {
  return config.timezone || zoneNow();
}
/** The time zone in use now. A live binding: modules that import it see a change. */
export let TIME_ZONE = officeNow();
/** Looks at the office zone again; true when it changed (the caller rebuilds the schedules). */
export function refreshTimeZone(): boolean {
  const tz = officeNow();
  if (tz === TIME_ZONE) return false;
  TIME_ZONE = tz;
  // Dates written with local methods follow too. Node starts over with its zone when TZ is set.
  if (!process.env.TZ || ownTz) {
    ownTz = true;
    process.env.TZ = tz;
  }
  return true;
}
const HOURS = [1, 2, 3, 4, 6, 12];
const DAYS: Bi[] = [
  { en: 'Sunday', ar: 'الأحد' },
  { en: 'Monday', ar: 'الاثنين' },
  { en: 'Tuesday', ar: 'الثلاثاء' },
  { en: 'Wednesday', ar: 'الأربعاء' },
  { en: 'Thursday', ar: 'الخميس' },
  { en: 'Friday', ar: 'الجمعة' },
  { en: 'Saturday', ar: 'السبت' },
];

/** A clean When, or an error that says what to send. */
export function readWhen(raw: any): When | string {
  const kind = raw?.kind;
  const at = typeof raw?.at === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(raw.at) ? raw.at : null;
  switch (kind) {
    case 'manual':
    case 'watch':
      return { kind };
    case 'every': {
      const hours = Number(raw.hours);
      return HOURS.includes(hours) ? { kind, hours } : `hours must be one of ${HOURS.join(', ')}`;
    }
    case 'daily':
    case 'weekdays':
      return at ? { kind, at } : 'at must be a time like 07:30';
    case 'weekly': {
      const day = Number(raw.day);
      if (!at) return 'at must be a time like 07:30';
      return Number.isInteger(day) && day >= 0 && day <= 6 ? { kind, at, day } : 'day must be 0 (Sunday) to 6 (Saturday)';
    }
  }
  return 'kind must be manual, every, daily, weekdays, weekly or watch';
}

/** The croner pattern for a goal on a clock, or null for one that runs on request or when its watcher finds something. */
export function cronOf(w: When): string | null {
  const [h, m] = (w.at || '08:00').split(':').map(Number);
  switch (w.kind) {
    case 'every':
      return `0 */${w.hours || 1} * * *`;
    case 'daily':
      return `${m} ${h} * * *`;
    case 'weekdays':
      // The working week from the calendar: Monday to Friday by default, Sunday to Thursday with a Friday–Saturday weekend.
      return `${m} ${h} * * ${workingWeek().cron}`;
    case 'weekly':
      return `${m} ${h} * * ${w.day ?? workingWeek().first}`;
  }
  return null;
}

export function nextRun(w: When, from = new Date()): string | null {
  const p = cronOf(w);
  if (!p) return null;
  try {
    return new Cron(p, { timezone: TIME_ZONE, paused: true }).nextRun(from)?.toISOString() ?? null;
  } catch {
    return null;
  }
}

/**
 * The latest slot of a cron strictly before `from`. One slot, however long the clock was stopped:
 * croner's previousRun only remembers a fire that already happened in this process.
 */
export function previousSlot(cron: string, from = new Date(), tz = TIME_ZONE): Date | null {
  let job: Cron;
  try {
    job = new Cron(cron, { timezone: tz, paused: true });
  } catch {
    return null;
  }
  const limit = from.getTime();
  const first = job.nextRun(new Date(limit - 370 * 86_400_000));
  if (!first || first.getTime() >= limit) return null;
  let best = first;
  let lo = first.getTime();
  let hi = limit;
  for (let steps = 0; hi - lo > 1000 && steps < 60; steps++) {
    const mid = (lo + hi) / 2;
    const n = job.nextRun(new Date(mid - 1));
    if (n && n.getTime() < limit && n.getTime() > lo) {
      best = n;
      lo = n.getTime();
    } else if (n && n.getTime() < limit) lo = mid;
    else hi = mid;
  }
  return best.getTime() < limit ? best : null;
}

export function describeWhen(w: When): Bi {
  switch (w.kind) {
    case 'manual':
      return { en: 'When you ask', ar: 'عندما تطلب' };
    case 'watch':
      return { en: 'When something new arrives', ar: 'عند وصول شيء جديد' };
    case 'every':
      return w.hours === 1 ? { en: 'Every hour', ar: 'كل ساعة' } : { en: `Every ${w.hours} hours`, ar: `كل ${w.hours} ساعات` };
    case 'daily':
      return { en: `Every day at ${w.at}`, ar: `كل يوم الساعة ${w.at}` };
    case 'weekdays': {
      const days = workingWeek().text;
      return { en: `Weekdays (${days.en}) at ${w.at}`, ar: `أيام العمل (${days.ar}) الساعة ${w.at}` };
    }
    case 'weekly': {
      const d = DAYS[w.day ?? workingWeek().first];
      return { en: `Every ${d.en} at ${w.at}`, ar: `كل ${d.ar} الساعة ${w.at}` };
    }
  }
}

// ---- local wall-clock times ------------------------------------------------------------------------------
const parts = (ts: number, tz: string) => {
  const p = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', weekday: 'long' }).formatToParts(new Date(ts));
  const g = (k: string) => p.find((x) => x.type === k)?.value || '';
  return { y: +g('year'), mo: +g('month'), d: +g('day'), h: +g('hour') % 24, mi: +g('minute'), s: +g('second'), weekday: g('weekday') };
};
const offsetAt = (ts: number, tz: string) => {
  const q = parts(ts, tz);
  return Date.UTC(q.y, q.mo - 1, q.d, q.h, q.mi, q.s) - Math.floor(ts / 1000) * 1000;
};
/** A moment's distance from UTC on this computer's clock (or tz), as it is written after a time: "+04:00", "-05:00". */
export function offsetOf(at: Date | string | number, tz = TIME_ZONE) {
  const min = Math.round(offsetAt(new Date(at).getTime(), tz) / 60_000);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${min < 0 ? '-' : '+'}${pad(Math.floor(Math.abs(min) / 60))}:${pad(Math.abs(min) % 60)}`;
}
/**
 * "2026-11-18T15:00" on this computer's clock (or tz) as a moment. With a zone written after it
 * ("…15:00Z", "…15:00+04:00", "…15:00+0400", "…15:00 +04") it is that exact moment, whatever the clock
 * here. Seconds may follow the minutes; parts of a second are dropped. Null when it is not a real day and
 * time: 31 February, month 13, 25:00, or anything else written after the time.
 */
export function localToDate(local: string, tz = TIME_ZONE): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(?:\s?(Z|[+-]\d{2}(?::?\d{2})?))?)?$/i.exec(local.trim());
  if (!m) return null;
  const [y, mo, d, h, mi, s] = [+m[1], +m[2], +m[3], +(m[4] ?? 0), +(m[5] ?? 0), +(m[6] ?? 0)];
  if (mo < 1 || mo > 12 || d < 1 || d > new Date(Date.UTC(y, mo, 0)).getUTCDate() || h > 23 || mi > 59 || s > 59) return null;
  const guess = Date.UTC(y, mo - 1, d, h, mi, s);
  const zone = m[7];
  if (zone) {
    if (/^z$/i.test(zone)) return new Date(guess);
    const [, sign, oh, om = '0'] = /^([+-])(\d{2})(?::?(\d{2}))?$/.exec(zone)!;
    if (+oh > 23 || +om > 59) return null;
    return new Date(guess - (sign === '-' ? -1 : 1) * (+oh * 60 + +om) * 60_000);
  }
  let ts = guess - offsetAt(guess, tz);
  const again = guess - offsetAt(ts, tz);
  if (again !== ts) ts = again;
  const out = new Date(ts);
  return Number.isNaN(out.getTime()) ? null : out;
}
/**
 * The calendar date n days after a "2026-11-18" date (n may be negative). It steps by date, not by 24 hours,
 * so a day when the clocks change (23 or 25 hours long) still counts as one day.
 */
export function addDays(date: string, n: number): string {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}
/** The local midnight that starts a date and the one that starts the next: 23, 24 or 25 hours apart. */
export function dayBounds(date: string, tz = TIME_ZONE) {
  return { start: localToDate(`${date}T00:00`, tz)!, end: localToDate(`${addDays(date, 1)}T00:00`, tz)! };
}
/** A moment as this computer's wall clock: date, time and weekday. */
export function localOf(at: Date | string | number, tz = TIME_ZONE) {
  const q = parts(new Date(at).getTime(), tz);
  const pad = (n: number) => String(n).padStart(2, '0');
  return { date: `${q.y}-${pad(q.mo)}-${pad(q.d)}`, time: `${pad(q.h)}:${pad(q.mi)}`, weekday: q.weekday, hour: q.h, minute: q.mi };
}
