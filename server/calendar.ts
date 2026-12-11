// The working calendar behind every "within N working days" deadline: formulas (add_workdays),
// waits, letters and proactive checks all count the same way. A pack sets it in pack.yaml:
//   calendar: { weekend: [sat, sun], holidays: ['2026-12-02', ...] }
// Without one, Saturday and Sunday are the weekend and there are no public holidays.
import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { config } from './config.ts';
import { workingDays, workingDaysCron, workingWeekText } from './workweek.ts';

const DAY = 86_400_000;
export const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
export interface WorkCalendar {
  weekend: number[]; // 0 = Sunday … 6 = Saturday
  holidays: Set<string>; // YYYY-MM-DD
}

/** Reads pack.yaml's calendar block; anything it does not understand falls back to the default. */
export function parseCalendar(raw: any): WorkCalendar {
  const days = Array.isArray(raw?.weekend) ? raw.weekend.map((d: any) => WEEKDAYS.indexOf(String(d).slice(0, 3).toLowerCase())).filter((i: number) => i >= 0) : [];
  const hols = (Array.isArray(raw?.holidays) ? raw.holidays : []).map((h: any) => String(h?.date ?? h).slice(0, 10)).filter((h: string) => /^\d{4}-\d{2}-\d{2}$/.test(h));
  return { weekend: days.length && days.length < 7 ? days : [0, 6], holidays: new Set(hols) };
}

let cal: WorkCalendar | null = null;
export function workCalendar(): WorkCalendar {
  if (cal) return cal;
  let raw: any = null;
  try {
    const f = path.join(config.packDir, 'pack.yaml');
    if (fs.existsSync(f)) raw = YAML.parse(fs.readFileSync(f, 'utf8'))?.calendar;
  } catch {
    raw = null;
  }
  return (cal = parseCalendar(raw));
}

const ms = (d: string) => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10));
const iso = (t: number) => new Date(t).toISOString().slice(0, 10);
const working = (t: number, c = workCalendar()) => !c.weekend.includes(new Date(t).getUTCDay()) && !c.holidays.has(iso(t));

export const isWorkingDay = (d: string) => working(ms(d));

/** The date n working days after d (before it when n is negative); d itself does not count. */
export function addWorkingDays(d: string, n: number) {
  const c = workCalendar();
  const step = n < 0 ? -DAY : DAY;
  let t = ms(d);
  let left = Math.abs(Math.round(n));
  while (left > 0) {
    t += step;
    if (working(t, c)) left--;
  }
  return iso(t);
}

/** Working days after `from` up to and including `to`; negative when `to` is earlier. */
export function workingDaysBetween(from: string, to: string) {
  const c = workCalendar();
  const a = ms(from);
  const b = ms(to);
  let n = 0;
  for (let t = Math.min(a, b) + DAY; t <= Math.max(a, b); t += DAY) if (working(t, c)) n++;
  return b >= a ? n : -n;
}

/** The working week from this calendar: "weekdays", "every working day" and the morning briefing all read it. */
export function workingWeek() {
  const { weekend } = workCalendar();
  return { weekend, cron: workingDaysCron(weekend), first: workingDays(weekend)[0], text: { en: workingWeekText('en', weekend), ar: workingWeekText('ar', weekend) } };
}
