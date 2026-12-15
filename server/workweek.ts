// The working week as a schedule sees it: which days "weekdays" and "every working day" mean, as a cron
// day-of-week field and in words. A Friday–Saturday weekend gives Sunday to Thursday ("0-4"); the default
// Saturday–Sunday weekend gives Monday to Friday ("1-5"). The weekend itself comes from the working
// calendar (server/calendar.ts). Pure TypeScript with no Node imports: the server and the web editor both use it.

export const DEFAULT_WEEKEND = [0, 6]; // 0 = Sunday … 6 = Saturday
const DAY_NAMES = {
  en: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'],
  ar: ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'],
};

/** The working days in week order, starting the day after the weekend: Friday–Saturday gives Sunday … Thursday. */
export function workingDays(weekend: number[] = DEFAULT_WEEKEND): number[] {
  const work = [0, 1, 2, 3, 4, 5, 6].filter((d) => !weekend.includes(d));
  if (!work.length || work.length === 7) return [1, 2, 3, 4, 5];
  const i = Math.max(0, work.findIndex((d) => weekend.includes((d + 6) % 7)));
  return [...work.slice(i), ...work.slice(0, i)];
}

/** Days as a cron day-of-week field, runs joined: [0,1,2,3,4] → "0-4", [0,1,2,3,6] → "0-3,6". */
export function cronDays(days: number[]): string {
  const d = [...new Set(days)].sort((a, b) => a - b);
  const runs: string[] = [];
  for (let i = 0; i < d.length; ) {
    let j = i;
    while (j + 1 < d.length && d[j + 1] === d[j] + 1) j++;
    runs.push(j > i ? `${d[i]}-${d[j]}` : String(d[i]));
    i = j + 1;
  }
  return runs.join(',');
}

/** The working days as a cron day-of-week field: "1-5" for a Saturday–Sunday weekend, "0-4" for Friday–Saturday. */
export const workingDaysCron = (weekend: number[] = DEFAULT_WEEKEND) => cronDays(workingDays(weekend));

/** Days in words, in the order given: "Sunday to Thursday" / "من الأحد إلى الخميس" when they run in a row, else each one named. */
export function daysText(days: number[], lang: 'en' | 'ar'): string {
  const names = days.map((x) => DAY_NAMES[lang][x]);
  const inRow = days.every((x, i) => i === 0 || x === (days[i - 1] + 1) % 7);
  if (days.length > 2 && inRow) return lang === 'ar' ? `من ${names[0]} إلى ${names[names.length - 1]}` : `${names[0]} to ${names[names.length - 1]}`;
  if (lang === 'ar') return names.join(' و');
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names[0] || '';
}

/** The working days in words: "Monday to Friday", or "من الأحد إلى الخميس" for a Friday–Saturday weekend. */
export const workingWeekText = (lang: 'en' | 'ar', weekend: number[] = DEFAULT_WEEKEND) => daysText(workingDays(weekend), lang);
