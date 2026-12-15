// One office clock for schedules, quiet hours and the usage day (issues 15 and 475), the reader's own day
// on Group Activity (issue 502), and one catch-up for a routine, a goal or a reminder missed while Sullam
// was off (issue 16). The clock part runs with TZ=UTC and SULLAM_TIMEZONE=Asia/Dubai, because this computer
// is already on Dubai and a comparison here would pass. The activity part runs with TZ=Asia/Dubai.
// Usage: node --import tsx scripts/office-clock-check.mts
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const part = process.env.OFFICE_CLOCK_INNER || '';

if (!part) {
  const file = fileURLToPath(import.meta.url);
  const run = (name: string, extra: Record<string, string | undefined>) => {
    const env: NodeJS.ProcessEnv = { ...process.env, OFFICE_CLOCK_INNER: name };
    delete env.SULLAM_TIMEZONE;
    delete env.SULLAM_DATA_DIR;
    for (const [k, v] of Object.entries(extra)) {
      if (v === undefined) delete env[k];
      else env[k] = v;
    }
    return spawnSync(process.execPath, ['--import', 'tsx', file], { env, stdio: 'inherit', cwd: root });
  };
  const zone = run('zone', { TZ: 'UTC', SULLAM_TIMEZONE: 'Asia/Dubai' });
  const keep = run('keep', { TZ: 'America/New_York' });
  const activity = run('activity', { TZ: 'Asia/Dubai' });
  process.exit([zone, keep, activity].some((r) => r.status !== 0) ? 1 : 0);
}

const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8');

if (part === 'activity') {
  let failed = 0;
  const check = (label: string, ok: boolean, extra?: unknown) => {
    if (!ok) failed++;
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${!ok && extra !== undefined ? '  ' + JSON.stringify(extra).slice(0, 900) : ''}`);
  };
  const activity = read('web/pages/activity/Activity.tsx');
  const ledger = read('web/pages/ledger/Ledger.tsx');
  check('Group Activity groups a job by the reader’s own day', !activity.includes('toISOString().slice(0, 10)'));
  check(
    'Activity and the activity record share that day',
    activity.includes('../../lib/local-day') && ledger.includes('../../lib/local-day'),
  );
  let localDay: ((iso: string) => string) | null = null;
  try {
    localDay = (await import('../web/lib/local-day.ts')).localDay;
  } catch {
    localDay = null;
  }
  const morning = '2026-12-16T21:00:00.000Z'; // 01:00 on 17 Dec in Asia/Dubai
  check(
    'a job that ended at 01:00 Dubai is on the 17th',
    localDay?.(morning) === '2026-12-17' && localDay(new Date('2026-12-16T21:30:00.000Z').toISOString()) === localDay(morning),
    { got: localDay?.(morning) ?? null },
  );
  console.log(failed ? `\n${failed} check(s) failed` : '\nactivity: all passed');
  process.exit(failed ? 1 : 0);
}

if (part === 'keep') {
  const { TIME_ZONE } = await import('../server/resident/when.ts');
  const ok = TIME_ZONE === 'America/New_York';
  console.log(`${ok ? 'PASS' : 'FAIL'}  an explicit TZ stays the office clock when no office zone is set${ok ? '' : '  ' + JSON.stringify({ TIME_ZONE })}`);
  process.exit(ok ? 0 : 1);
}

const { bootKit } = await import('./kit.mts');
const k = await bootKit();
const { Cron } = await import('croner');
const { TIME_ZONE, localOf, addDays, dayBounds } = await import('../server/resident/when.ts');
const { dayOf } = await import('../server/usage/store.ts');
const { inQuiet } = await import('../server/resident/reach.ts');
const { dubaiDate } = await import('../server/proactive/dates.ts');
const { insertRoutine, insertPastRun, listRuns } = await import('../server/routines/store.ts');
const { refreshSchedules } = await import('../server/routines/engine.ts');
const { insertGoal, insertTicket, listTickets } = await import('../server/resident/store.ts');
const { syncSchedules } = await import('../server/resident/schedule.ts');
const { insertReminder } = await import('../server/resident/notices.ts');
const { setPrefs } = await import('../server/resident/prefs.ts');
const { tick } = await import('../server/resident/remind.ts');
const { listNotifications } = await import('../server/notify.ts');
const { run } = await import('../server/db.ts');

const at = new Date('2026-12-12T20:30:00.000Z'); // 00:30 on 13 Dec in Asia/Dubai

k.check('the office zone wins over TZ=UTC', TIME_ZONE === 'Asia/Dubai', { TIME_ZONE });
k.check('the usage day is the office day', dayOf(at) === '2026-12-13', { day: dayOf(at) });
k.check(
  'quiet hours follow the office clock',
  inQuiet({ quiet: { on: true, from: '22:00', to: '07:00' } } as never, at) === true,
  { time: localOf(at).time },
);
const nextMidnight = dayBounds(addDays(localOf(at).date, 1)).start.toISOString();
k.check('the next office midnight is 00:00 in Dubai', nextMidnight === '2026-12-13T20:00:00.000Z', { nextMidnight });

const cron = new Cron('0 7 * * *', { timezone: TIME_ZONE, paused: true });
const nextSlot = cron.nextRun(new Date('2026-12-12T20:00:00.000Z'))?.toISOString() ?? '';
k.check('a 07:00 schedule is 07:00 in the office zone', nextSlot === '2026-12-13T03:00:00.000Z', { nextSlot, TIME_ZONE });

const datesSrc = read('server/proactive/dates.ts');
k.check(
  'the office date reads the office zone',
  dubaiDate(at) === '2026-12-13' && /TIME_ZONE/.test(datesSrc) && !/const TZ = 'Asia\/Dubai'/.test(datesSrc),
  { dubaiDate: dubaiDate(at) },
);

const hardcoded: [string, RegExp][] = [
  ['server/routines/engine.ts', /timezone:\s*'Asia\/Dubai'/],
  ['server/modules/index.ts', /timezone:\s*'Asia\/Dubai'/],
  ['server/modules/registry.ts', /timeZone:\s*'Asia\/Dubai'/],
  ['server/modules/derive.ts', /ZONE = 'Asia\/Dubai'/],
  ['server/modules/compute.ts', /function localToday\(\)[\s\S]{0,240}getFullYear/],
  ['server/desks/engine.ts', /timeZone:\s*'Asia\/Dubai'/],
  ['server/proactive/engine.ts', /timezone:\s*'Asia\/Dubai'|\+04:00/],
  ['server/proactive/presence.ts', /\+04:00/],
  ['server/proactive/briefing.ts', /\+04:00/],
  ['server/routines/tools.ts', /timeZone:\s*'Asia\/Dubai'/],
  ['server/routines/templates.ts', /timeZone:\s*'Asia\/Dubai'|\+04:00/],
  ['server/routines/approval.ts', /timeZone:\s*'Asia\/Dubai'/],
  ['server/routines/draft.ts', /Schedules are in Asia\/Dubai/],
];
const left = hardcoded.filter(([f, re]) => re.test(read(f))).map(([f]) => f);
k.check('schedules, reference numbers and module today use the office zone', left.length === 0, left);
k.check('the image keeps Asia/Dubai when nobody sets a zone', /TZ=Asia\/Dubai/.test(read('Dockerfile')));

const routine = (id: string, extra: { published_at: string; catchUp?: boolean }) =>
  insertRoutine({
    id,
    name: { en: id, ar: id },
    description: null,
    desk_id: null,
    owner: 'u_aisha',
    status: 'live',
    trigger: { type: 'schedule', cron: '0 7 * * *', ...(extra.catchUp ? { catchUp: true } : {}) } as never,
    check: [],
    steps: [],
    faces: [],
    source: 'user',
    published_by: 'u_aisha',
    published_at: extra.published_at,
  });

const past = (id: string, def: ReturnType<typeof routine>) =>
  insertPastRun({
    id: `run_${id}_past`,
    routine_id: id,
    version: 1,
    def,
    trigger: { type: 'schedule', cron: '0 7 * * *' },
    record_id: null,
    mode: 'live',
    status: 'done',
    check: null,
    steps: [],
    vars: {},
    actor: 'u_aisha',
    started_at: '2026-11-01T03:00:00.000Z',
    finished_at: '2026-11-01T03:01:00.000Z',
  });

const missed = routine('clk-missed', { published_at: '2026-12-01T00:00:00.000Z' });
past('clk-missed', missed);
const fresh = routine('clk-fresh', { published_at: new Date().toISOString() });
past('clk-fresh', fresh);
routine('clk-new', { published_at: '2026-12-01T00:00:00.000Z' });
const late = routine('clk-late', { published_at: '2026-12-01T00:00:00.000Z', catchUp: true });
past('clk-late', late);
refreshSchedules();

const missedRun = listRuns('clk-missed').find((r) => r.status === 'skipped' && /off/i.test(r.error?.en || '') && /due/i.test(r.error?.en || ''));
k.check('a routine that already ran records the slot missed while Sullam was off', !!missedRun, listRuns('clk-missed').map((r) => r.status));
const told = listNotifications('u_aisha').some((n) => /off/i.test(String(n.body || '')) && /due/i.test(String(n.body || '')));
k.check('the owner is told about that missed routine', told);
k.check('a routine published after the slot is left for the next one', !listRuns('clk-fresh').some((r) => r.status === 'skipped'));
k.check('a routine that has never run waits for the next slot', listRuns('clk-new').length === 0, listRuns('clk-new').map((r) => r.status));
const lateRun = listRuns('clk-late').find((r) => r.trigger?.late === true && r.trigger?.due);
k.check('a workflow that asks to catch up runs the missed slot once and says how late', !!lateRun, listRuns('clk-late').map((r) => r.trigger));

const goal = insertGoal({ userId: 'u_aisha', title: 'Morning count', brief: 'Count the post.', when: { kind: 'daily', at: '07:00' }, quiet: true });
run('UPDATE resident_goals SET created_at = ? WHERE id = ?', '2026-12-01T00:00:00.000Z', goal.id);
const old = insertTicket({
  userId: 'u_aisha',
  goalId: goal.id,
  source: 'goal',
  mandate: {
    v: 1,
    goal: 'Count the post.',
    title: 'Morning count',
    why: 'Every day at 07:00',
    rung: 'draft',
    tools: null,
    maxMinutes: 20,
    quiet: true,
    source: { kind: 'goal', goalId: goal.id, goalVersion: goal.version },
  },
});
run("UPDATE resident_tickets SET status = 'done', created_at = ?, ended_at = ? WHERE id = ?", '2026-11-01T03:00:00.000Z', '2026-11-01T03:05:00.000Z', old.id);
syncSchedules();
const caught = listTickets('u_aisha').find((t) => t.goal_id === goal.id && t.id !== old.id && /was due|Ran at|فات|كان موعده/i.test(t.mandate?.why || ''));
k.check('a goal that already ran is run once for the slot it missed, and says how late', !!caught, listTickets('u_aisha').filter((t) => t.goal_id === goal.id).map((t) => t.mandate?.why));

setPrefs('u_aisha', { quiet: { on: false, from: '22:00', to: '07:00' } });
setPrefs('u_khalid', { quiet: { on: false, from: '22:00', to: '07:00' } });
run("UPDATE users SET locale = 'ar' WHERE id = ?", 'u_khalid');
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
insertReminder({ userId: 'u_aisha', text: 'Bring the file', dueAt: ago(3 * 86_400_000), source: 'manual' });
insertReminder({ userId: 'u_aisha', text: 'Still on time', dueAt: ago(60_000), source: 'manual' });
insertReminder({ userId: 'u_khalid', text: 'أحضر الملف', dueAt: ago(3 * 86_400_000), source: 'manual' });
await tick();
const bodies = (user: string) => listNotifications(user).map((n) => String(n.body || ''));
const en = bodies('u_aisha');
const ar = bodies('u_khalid');
k.check(
  'a reminder more than a few minutes late says when it was due',
  en.some((b) => b.includes('Bring the file') && /Was due/i.test(b)) && ar.some((b) => b.includes('أحضر الملف') && /كان موعده|فات/.test(b)),
  { en: en.filter((b) => b.includes('Bring') || b.includes('Still')), ar: ar.filter((b) => b.includes('أحضر')) },
);
k.check('a reminder a minute late does not say it was due', en.some((b) => b.includes('Still on time') && !/Was due/i.test(b)));

k.done('office-clock-check');
