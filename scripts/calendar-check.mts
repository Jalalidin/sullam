// The working week (server/workweek.ts, server/calendar.ts): "weekdays", "every working day", "every week"
// and the morning briefing follow the working calendar's weekend, and say which days in English and Arabic.
// The pure helpers are checked for a Saturday–Sunday and a Friday–Saturday weekend; then a copy of the
// starter pack with `calendar: { weekend: [fri, sat] }` checks every schedule builder reads it.
// Usage: SULLAM_DEMO_FAST=1 node --import tsx scripts/calendar-check.mts
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Cron } from 'croner';
import { cronDays, workingDays, workingDaysCron, workingWeekText } from '../server/workweek.ts';
import { describeCron } from '../server/routines/describe.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let failures = 0;
function check(label: string, ok: boolean, extra?: any) {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${extra !== undefined ? '  ' + JSON.stringify(extra).slice(0, 300) : ''}`);
}
const same = (a: any, b: any) => JSON.stringify(a) === JSON.stringify(b);

// ---- 1. the pure helpers -------------------------------------------------------------------------------
const SAT_SUN = [0, 6];
const FRI_SAT = [5, 6];
check('Saturday–Sunday weekend: Monday to Friday, "1-5"', same(workingDays(SAT_SUN), [1, 2, 3, 4, 5]) && workingDaysCron(SAT_SUN) === '1-5', [workingDays(SAT_SUN), workingDaysCron(SAT_SUN)]);
check('Saturday–Sunday weekend in words, both languages', workingWeekText('en', SAT_SUN) === 'Monday to Friday' && workingWeekText('ar', SAT_SUN) === 'من الاثنين إلى الجمعة', [workingWeekText('en', SAT_SUN), workingWeekText('ar', SAT_SUN)]);
check('Friday–Saturday weekend: Sunday to Thursday, "0-4"', same(workingDays(FRI_SAT), [0, 1, 2, 3, 4]) && workingDaysCron(FRI_SAT) === '0-4', [workingDays(FRI_SAT), workingDaysCron(FRI_SAT)]);
check('Friday–Saturday weekend in words, both languages', workingWeekText('en', FRI_SAT) === 'Sunday to Thursday' && workingWeekText('ar', FRI_SAT) === 'من الأحد إلى الخميس', [workingWeekText('en', FRI_SAT), workingWeekText('ar', FRI_SAT)]);
check('a Friday-only weekend starts on Saturday: "0-4,6", Saturday to Thursday', workingDays([5])[0] === 6 && workingDaysCron([5]) === '0-4,6' && workingWeekText('en', [5]) === 'Saturday to Thursday', [workingDays([5]), workingDaysCron([5])]);
check('days join into runs for a cron field', cronDays([3, 0, 1, 2, 6]) === '0-3,6' && cronDays([2]) === '2', cronDays([3, 0, 1, 2, 6]));

// describeCron: the working week by name; a run of days that is not the working week, by its days.
const d = (cron: string, lang: 'en' | 'ar', weekend?: number[]) => describeCron(cron, lang, weekend);
check('Saturday–Sunday: "every working day (Monday to Friday)", as before', d('30 7 * * 1-5', 'en') === 'Every working day (Monday to Friday) at 07:30' && d('30 7 * * 1-5', 'ar') === 'كل يوم عمل (من الاثنين إلى الجمعة) الساعة 07:30', [d('30 7 * * 1-5', 'en'), d('30 7 * * 1-5', 'ar')]);
check('Friday–Saturday: "every working day (Sunday to Thursday)" in both languages', d('30 7 * * 0-4', 'en', FRI_SAT) === 'Every working day (Sunday to Thursday) at 07:30' && d('30 7 * * 0-4', 'ar', FRI_SAT) === 'كل يوم عمل (من الأحد إلى الخميس) الساعة 07:30', [d('30 7 * * 0-4', 'en', FRI_SAT), d('30 7 * * 0-4', 'ar', FRI_SAT)]);
check('Monday to Friday where the weekend is Friday–Saturday is not called working days', d('30 7 * * 1-5', 'en', FRI_SAT) === 'Every Monday to Friday at 07:30' && d('30 7 * * 1-5', 'ar', FRI_SAT) === 'كل يوم من الاثنين إلى الجمعة الساعة 07:30', [d('30 7 * * 1-5', 'en', FRI_SAT), d('30 7 * * 1-5', 'ar', FRI_SAT)]);
check('Sunday to Thursday where the weekend is Saturday–Sunday reads by its days', d('30 7 * * 0-4', 'en') === 'Every Sunday to Thursday at 07:30', d('30 7 * * 0-4', 'en'));
check('all seven days read as every day', d('30 7 * * 0-6', 'en') === 'Every day at 07:30' && d('30 7 * * 0-6', 'ar') === 'كل يوم الساعة 07:30', [d('30 7 * * 0-6', 'en'), d('30 7 * * 0-6', 'ar')]);
check('a list of days still reads as before', d('0 9 * * 1,3', 'en') === 'Every Monday and Wednesday at 09:00' && d('0 9 * * 0', 'ar') === 'كل يوم أحد الساعة 09:00', [d('0 9 * * 1,3', 'en'), d('0 9 * * 0', 'ar')]);

// ---- 2. a pack whose weekend is Friday and Saturday -----------------------------------------------------
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sullam-calendar-'));
const pack = path.join(tmp, 'pack');
fs.cpSync(path.join(ROOT, 'packs/starter'), pack, { recursive: true });
fs.appendFileSync(path.join(pack, 'pack.yaml'), '\ncalendar:\n  weekend: [fri, sat]\n');
fs.mkdirSync(path.join(tmp, 'data'));
process.env.SULLAM_DATA_DIR = path.join(tmp, 'data');
process.env.SULLAM_PACK_DIR = pack;
process.env.SULLAM_DEMO_FAST ??= '1';
const { boot } = await import('../server/boot.ts');
await boot({ quiet: true });
const { workingWeek } = await import('../server/calendar.ts');
const { cronOf, describeWhen } = await import('../server/resident/when.ts');
const { cronFrom } = await import('../server/routines/tools.ts');
const { findSchedule } = await import('../server/routines/draft.ts');
const { serverCtx } = await import('../server/routines/define.ts');
const { describeTrigger } = await import('../server/routines/describe.ts');

const ww = workingWeek();
check('the pack calendar sets the working week: Sunday to Thursday, "0-4"', same(ww.weekend, [5, 6]) && ww.cron === '0-4' && ww.first === 0 && ww.text.en === 'Sunday to Thursday', ww);

const g = { kind: 'weekdays' as const, at: '07:30' };
check('a "weekdays at 07:30" goal runs "30 7 * * 0-4"', cronOf(g) === '30 7 * * 0-4', cronOf(g));
check('and says Sunday to Thursday in English and Arabic', describeWhen(g).en === 'Weekdays (Sunday to Thursday) at 07:30' && describeWhen(g).ar === 'أيام العمل (من الأحد إلى الخميس) الساعة 07:30', describeWhen(g));

check('schedule_task: "every working day at 8" and "every weekday at 7:30" skip Friday and Saturday', cronFrom('every working day at 8') === '0 8 * * 0-4' && cronFrom('every weekday at 7:30') === '30 7 * * 0-4', [cronFrom('every working day at 8'), cronFrom('every weekday at 7:30')]);
check('schedule_task: "every week" starts the working week, on Sunday', cronFrom('every week') === '0 7 * * 0', cronFrom('every week'));
check('a drafted workflow: "every working day at 8", in English and Arabic', findSchedule('every working day at 8') === '0 8 * * 0-4' && findSchedule('كل يوم عمل الساعه 8') === '0 8 * * 0-4', [findSchedule('every working day at 8'), findSchedule('كل يوم عمل الساعه 8')]);
check('a drafted workflow: "every week at 9" runs on Sunday', findSchedule('every week at 9') === '0 9 * * 0', findSchedule('every week at 9'));
const trig = { type: 'schedule' as const, cron: '0 8 * * 0-4' };
check('a workflow on the working week reads "every working day (Sunday to Thursday)"', describeTrigger(trig, serverCtx(), 'en') === 'Every working day (Sunday to Thursday) at 08:00' && describeTrigger(trig, serverCtx(), 'ar') === 'كل يوم عمل (من الأحد إلى الخميس) الساعة 08:00', [describeTrigger(trig, serverCtx(), 'en'), describeTrigger(trig, serverCtx(), 'ar')]);

// The morning briefing runs on the working week's cron: from a Thursday morning in Dubai, the next seven
// runs are Thursday, then Sunday to Thursday, then Sunday again, never a Friday or a Saturday.
const brief = new Cron(`30 7 * * ${ww.cron}`, { timezone: 'Asia/Dubai', paused: true });
const days: number[] = [];
let from = new Date('2026-12-10T06:00:00+04:00'); // a Thursday
for (let i = 0; i < 7; i++) {
  const next = brief.nextRun(from)!;
  days.push(new Date(next.getTime() + 4 * 3600_000).getUTCDay());
  from = next;
}
check('the briefing never runs on Friday or Saturday', same(days, [4, 0, 1, 2, 3, 4, 0]), days);
// No schedule builder keeps its own Monday to Friday.
const hardcoded = ['server/resident/when.ts', 'server/routines/draft.ts', 'server/routines/tools.ts', 'server/proactive/engine.ts', 'server/routines/describe.ts', 'web/pages/routines/Editor.tsx'].filter((f) => /\* \* 1-5|'1-5'/.test(fs.readFileSync(path.join(ROOT, f), 'utf8')));
check('no schedule builder hard-codes Monday to Friday', !hardcoded.length, hardcoded);

console.log(failures ? `\n${failures} calendar check(s) failed` : '\nAll calendar checks passed');
fs.rmSync(tmp, { recursive: true, force: true });
process.exit(failures ? 1 : 0);
