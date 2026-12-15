// A week of the resident agent in simulated time: goals on their clocks, reminders with quiet hours and a
// daily cap, the morning brief, long work, the watchdog, and upkeep (concerns and trimming). The clock is a
// stand-in, so seven days take about a minute; the model is scripted, so nothing leaves this computer.
// Then a jump of 31 days checks that trimming clears old step details and keeps every answer and record.
// Usage: SULLAM_DEMO_FAST=1 node --import tsx scripts/soak-check.mts
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import v8 from 'node:v8';
import vm from 'node:vm';

process.env.SULLAM_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'sullam-soak-data-'));
process.env.SULLAM_PACK_DIR ??= 'packs/demo-municipal';
process.env.SULLAM_DEMO_FAST ??= '1';
// Every clock is driven by hand below.
for (const k of ['SULLAM_WATCHDOG_MS', 'SULLAM_WATCH_TICK_MS', 'SULLAM_REMIND_TICK_MS', 'SULLAM_LONG_TICK_MS', 'SULLAM_UPKEEP_TICK_MS']) process.env[k] = '3600000';
process.env.SULLAM_TELEGRAM_POLL_SECONDS = '0';

// ---- the clock: Date.now() and new Date() follow `offset`; everything else is the real Date --------------
const RealDate = Date;
const realNow = RealDate.now.bind(RealDate);
let offset = 0;
RealDate.now = () => realNow() + offset;
globalThis.Date = new Proxy(RealDate, {
  construct(target, args) {
    return args.length ? new target(...(args as [any])) : new target(realNow() + offset);
  },
}) as DateConstructor;
const setNow = (ms: number) => void (offset = ms - realNow());

// Memory: what the server keeps in JavaScript (its heap and the buffers it holds), read after a full
// collection, so garbage not yet collected is not counted; and the process's highest point over the week.
// The process total alone at two moments was no measure: in every run it rose to 650 to 730 MB at some point
// of the week while the heap stayed level, and whether that space was handed back by the last day changed from
// run to run, so the check failed about one run in three on a Mac with nothing else running (#984).
v8.setFlagsFromString('--expose-gc');
const collect = vm.runInNewContext('gc') as () => void;
const kept = () => {
  collect();
  const m = process.memoryUsage();
  return m.heapUsed + m.external;
};
let rssPeak = 0;

const { boot } = await import('../server/boot.ts');
const app = await boot({ quiet: true });
const { getAdapter, registerAdapter } = await import('../server/providers/store.ts');
const { registerTool } = await import('../server/agent/tools.ts');
const { all, get, run } = await import('../server/db.ts');
const { verifyChain } = await import('../server/ledger.ts');
const R = await import('../server/resident/store.ts');
const { scheduled } = await import('../server/resident/router.ts');
const { sweep, stopWatchdog } = await import('../server/resident/watchdog.ts');
const { stopSchedules } = await import('../server/resident/schedule.ts');
const { stopWatchers } = await import('../server/resident/watchers.ts');
const { noticingIdle } = await import('../server/resident/notice.ts');
const RM = await import('../server/resident/remind.ts');
const LW = await import('../server/resident/long.ts');
const L = await import('../server/resident/long-store.ts');
const UK = await import('../server/resident/upkeep.ts');
const { localOf, localToDate, nextRun } = await import('../server/resident/when.ts');
const { OPEN_TICKET } = await import('../server/resident/types.ts');
for (const stop of [stopSchedules, stopWatchdog, stopWatchers, RM.stopReminding, LW.stopLongWork, UK.stopUpkeep]) stop();

let failures = 0;
function check(label: string, ok: boolean, extra?: any) {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${!ok && extra !== undefined ? '  ' + JSON.stringify(extra).slice(0, 900) : ''}`);
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const ME = 'u_noura';
const cookie = (await app.fetch(new Request('http://x/api/auth/demo', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ userId: ME }) }))).headers.get('set-cookie')!.split(';')[0];
async function api(method: string, p: string, body?: any) {
  const res = await app.fetch(new Request('http://x' + p, { method, headers: { 'content-type': 'application/json', cookie }, body: body === undefined ? undefined : JSON.stringify(body) }));
  return { status: res.status, body: (await res.json().catch(() => null)) as any };
}

// ---- a scripted model ------------------------------------------------------------------------------------
const real = getAdapter('demo')!;
const txt = (m: any) => (typeof m?.content === 'string' ? m.content : Array.isArray(m?.content) ? m.content.map((p: any) => p.text || '').join('') : '');
let boom = true;
let calls = 0;
registerTool({ name: 'soak_echo', title: { en: 'Look something up', ar: 'بحث' }, description: 'Looks something up (test).', parameters: { type: 'object', properties: { q: { type: 'string' } } }, risk: 'read', source: 'core', handler: async (a) => ({ content: `echo ${a.q}`.repeat(4) }) });
registerAdapter({
  ...real,
  async *chat(conn, req) {
    calls++;
    const all = req.messages.map(txt).join('\n');
    const lastUser = [...req.messages].reverse().find((m: any) => m.role === 'user' && /\[[RL]:\w+\]/.test(txt(m)));
    const after = lastUser ? req.messages.slice(req.messages.indexOf(lastUser) + 1) : [];
    const turn = after.filter((m: any) => m.role === 'assistant').length;
    const call = (name: string, args: any) => [{ type: 'tool_call', call: { id: `c${Math.random().toString(36).slice(2, 8)}`, name, arguments: args } }, { type: 'done', stopReason: 'tool_calls' }] as any[];
    if (/<points>/.test(all)) {
      const n = (all.match(/<points>([\s\S]*?)<\/points>/)?.[1].match(/^\d+\./gm) || []).length || 1;
      yield { type: 'text', delta: JSON.stringify({ points: Array.from({ length: n }, (_, i) => ({ n: i + 1, met: true })) }) };
      return yield { type: 'done', stopReason: 'stop' };
    }
    if (/pick out what they themselves will attend/.test(all)) {
      yield { type: 'text', delta: '{"items":[]}' };
      return yield { type: 'done', stopReason: 'stop' };
    }
    const tag = lastUser ? txt(lastUser).match(/\[([RL]:\w+)\]/)![1] : '';
    if (tag === 'L:steady' && req.tools?.length) {
      const part = Number(txt(lastUser).match(/Long work, part (\d+)/)?.[1] || 1);
      if (turn === 0) return yield* call('save_progress', { done: [`Section ${part}`], next: [`Section ${part + 1}`], finished: part >= 3 }) as any;
      yield { type: 'text', delta: `Part ${part} is done.` };
      return yield { type: 'done', stopReason: 'stop' };
    }
    if (tag === 'R:boom' && boom) {
      yield { type: 'error', message: 'Invalid request (400): the model refused the key' } as any;
      return;
    }
    if (tag === 'R:report' && req.tools?.length && turn === 0) return yield* call('soak_echo', { q: `permits ${'x'.repeat(900)}` }) as any;
    if (!tag) return yield* real.chat(conn, req);
    yield { type: 'text', delta: tag === 'R:quiet' ? 'Nothing to report.' : 'Found two new things: the permit renewal and the budget note.' };
    yield { type: 'usage', inputTokens: 100, outputTokens: 12 };
    yield { type: 'done', stopReason: 'stop' };
  },
});

// ---- the week ----------------------------------------------------------------------------------------------
const MIN = 60_000;
const DAY = 86_400_000;
const STEP = 5 * MIN;
const day0 = localOf(new RealDate(realNow() + DAY)).date;
const START = localToDate(`${day0}T00:00`)!.getTime();
setNow(START);
const dayOf = (ms: number) => Math.floor((ms - START) / DAY);
const dateOf = (d: number) => localOf(new RealDate(START + d * DAY + 12 * 3_600_000)).date;
const at = (d: number, hhmm: string) => localToDate(`${dateOf(d)}T${hhmm}`)!.getTime();

const pr = await api('PATCH', '/api/resident/prefs', { quiet: { on: true, from: '22:00', to: '07:00' }, dailyCap: 4, brief: { on: true, at: '07:00' }, noticing: false });
// Read back, each value as set (#145): a saved answer alone would pass with nothing kept.
const back = (await api('GET', '/api/resident/prefs')).body?.prefs;
check('prefs: quiet 22:00 to 07:00, four pushes a day, a brief at 07:00', pr.status === 200 && back?.quiet?.on === true && back.quiet.from === '22:00' && back.quiet.to === '07:00' && back.dailyCap === 4 && back.brief?.on === true && back.brief.at === '07:00' && back.noticing === false, { status: pr.status, back });

const goals = {
  morning: R.insertGoal({ userId: ME, title: 'Morning news', brief: 'Tell me what is new on permits [R:report]', when: { kind: 'daily', at: '07:30' }, quiet: false }),
  inbox: R.insertGoal({ userId: ME, title: 'Inbox sweep', brief: 'Look for anything new [R:report]', when: { kind: 'every', hours: 2 } as any, quiet: false }),
  weekday: R.insertGoal({ userId: ME, title: 'Weekday check', brief: 'Anything waiting? [R:quiet]', when: { kind: 'weekdays', at: '09:00' } }),
  flaky: R.insertGoal({ userId: ME, title: 'Flaky source', brief: 'Read the flaky source [R:boom]', when: { kind: 'every', hours: 1 } as any, quiet: false }),
};
R.updateGoal(goals.flaky.id, { status: 'off' });
const next = new Map<string, number>();
const fires = new Map<string, number>();
const skips: string[] = [];
const plan = (id: string, from: number) => {
  const g = R.getGoal(id)!;
  const n = nextRun(g.when, new RealDate(from));
  if (n) next.set(id, Date.parse(n));
};
for (const g of Object.values(goals)) plan(g.id, START - 1);
check('every goal has a next run on the clock', next.size === 4, Object.fromEntries(next));
// The flaky source is off until day 2.
next.delete(goals.flaky.id);

// Six reminders a day; the first and last of each day fall in quiet hours.
const TIMES = ['06:30', '09:15', '12:40', '15:05', '18:20', '23:30'];
const reminders: string[] = [];
for (let d = 0; d < 7; d++)
  for (const t of TIMES) {
    if (d === 6 && t === '23:30') continue;
    const r = await api('POST', '/api/resident/reminders', { text: `Reminder ${d}/${t}`, due: `${dateOf(d)}T${t}` });
    if (r.status === 200) reminders.push(r.body.reminder.id);
  }
check('41 reminders across the week are accepted', reminders.length === 41, reminders.length);

const conn = 'conn_soak';
run("INSERT INTO connections (id, kind, name, enabled, owner, status_json, created_at) VALUES (?, 'openai', 'Soak model', 1, ?, ?, ?)", conn, ME, JSON.stringify({ ok: true, at: new Date().toISOString() }), new Date().toISOString());

async function idle(what: string) {
  const end = realNow() + 30_000;
  while (realNow() < end) {
    if (!R.ticketsWith(OPEN_TICKET).length) {
      await noticingIdle();
      if (!R.ticketsWith(OPEN_TICKET).length) return;
    }
    await sleep(5);
  }
  throw new Error(`Work did not settle: ${what}`);
}

const concernKeys = () => UK.concernsFor(ME, new Date()).map((c) => c.key);
const openNotice = (key: string) => get<{ n: number }>("SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND kind = 'agent.concern' AND read_at IS NULL AND json_extract(data_json, '$.concern') = ?", ME, `${ME}|${key}`)!.n;
const pushMax = new Map<number, number>();
const watchdog: any[] = [];
let longId = '';
const seen: Record<string, any> = {};
let sizeDay1 = 0;
let keptDay1 = 0;
const t0 = realNow();

for (let t = START; t < START + 7 * DAY; t += STEP) {
  setNow(t);
  const d = dayOf(t);
  rssPeak = Math.max(rssPeak, process.memoryUsage.rss());
  // Scripted events.
  if (t === at(1, '00:00')) R.updateGoal(goals.flaky.id, { status: 'on' }), plan(goals.flaky.id, t - 1);
  if (t === at(1, '06:00')) {
    seen.flakyKeys = concernKeys();
    seen.flakyNotice = openNotice(`goal:${goals.flaky.id}`);
    boom = false;
  }
  if (t === at(1, '08:00')) {
    seen.flakyAfter = concernKeys();
    seen.flakyNoticeAfter = openNotice(`goal:${goals.flaky.id}`);
    R.updateGoal(goals.flaky.id, { status: 'off' });
    next.delete(goals.flaky.id);
  }
  if (t === at(2, '10:00')) longId = (await api('POST', '/api/resident/long', { brief: 'Write the permit guide, section by section [L:steady]', hours: 2 })).body?.run?.id || L.activeLong(ME)[0]?.id || '';
  if (t === at(3, '10:00')) run('UPDATE connections SET status_json = ? WHERE id = ?', JSON.stringify({ ok: false, message: 'HTTP 401 for pk_live_abc123 at the provider', at: new Date().toISOString() }), conn);
  if (t === at(3, '11:00')) {
    seen.connKeys = concernKeys();
    seen.connNotice = openNotice(`connection:${conn}`);
    seen.connMessage = UK.concernsFor(ME).find((c) => c.kind === 'connection')?.message;
    run('UPDATE connections SET status_json = ? WHERE id = ?', JSON.stringify({ ok: true, at: new Date().toISOString() }), conn);
  }
  if (t === at(3, '12:00')) {
    seen.connAfter = concernKeys();
    seen.connNoticeAfter = openNotice(`connection:${conn}`);
  }
  if (t === at(1, '00:00')) {
    sizeDay1 = UK.dbBytes();
    keptDay1 = kept();
  }
  // Goals whose time has come.
  for (const [id, n] of [...next]) {
    if (n > t) continue;
    fires.set(id, (fires.get(id) || 0) + 1);
    const r = scheduled(R.getGoal(id)!);
    if ('skipped' in r) skips.push(`${id}: ${r.skipped.en}`);
    plan(id, n);
  }
  await idle(`goals at ${new RealDate(t).toISOString()}`);
  await RM.tick(new RealDate(t));
  watchdog.push(...sweep(t));
  LW.tickLong();
  await idle(`long work at ${new RealDate(t).toISOString()}`);
  if ((t - START) % (10 * MIN) === 0) UK.upkeepTick(new RealDate(t));
  pushMax.set(d, Math.max(pushMax.get(d) || 0, RM.pushesToday(ME, new RealDate(t))));
}
const weekMs = realNow() - t0;

// ---- what the week left behind ---------------------------------------------------------------------------
const tickets = all<any>('SELECT id, goal_id, status, source FROM resident_tickets WHERE user_id = ?', ME);
check('no work is stuck: nothing queued, running or waiting', !R.ticketsWith(OPEN_TICKET).length, R.ticketsWith(OPEN_TICKET).map((x) => x.status));
check('the watchdog never had to step in', watchdog.length === 0, watchdog.slice(0, 5));
check('every fire of a clock made exactly one ticket, none skipped', !skips.length && Object.values(goals).every((g) => tickets.filter((x) => x.goal_id === g.id).length === (fires.get(g.id) || 0)), { skips: skips.slice(0, 5), fires: Object.fromEntries(fires), made: Object.fromEntries(Object.values(goals).map((g) => [g.title, tickets.filter((x) => x.goal_id === g.id).length])) });
check('the clocks fired as often as they should in a week', fires.get(goals.morning.id) === 7 && fires.get(goals.inbox.id) === 84 && fires.get(goals.weekday.id) === 5, Object.fromEntries([...fires].map(([k, v]) => [R.getGoal(k)!.title, v])));
const failed = tickets.filter((x) => x.status === 'failed');
check('only the flaky source failed, and quiet checks stayed quiet', failed.every((x) => x.goal_id === goals.flaky.id) && failed.length >= 3 && tickets.filter((x) => x.goal_id === goals.weekday.id).every((x) => x.status === 'quiet'), { failed: failed.length, other: failed.filter((x) => x.goal_id !== goals.flaky.id) });

const rem = reminders.map((id) => get<any>('SELECT * FROM resident_reminders WHERE id = ?', id)!);
const sentLedger = all<any>("SELECT subject, at, data_json FROM ledger WHERE action = 'reminder.sent'");
const perReminder = new Map<string, number>();
for (const r of sentLedger) perReminder.set(r.subject, (perReminder.get(r.subject) || 0) + 1);
check('every reminder was sent exactly once', rem.every((r) => r.status === 'sent' && perReminder.get(r.id) === 1), rem.filter((r) => r.status !== 'sent' || perReminder.get(r.id) !== 1).map((r) => [r.text, r.status, perReminder.get(r.id)]));
const inQuiet = (iso: string) => {
  const hm = localOf(iso).time;
  return hm >= '22:00' || hm < '07:00';
};
check('nothing was sent in quiet hours; held reminders went out at 07:00', rem.every((r) => !inQuiet(r.sent_at)) && rem.filter((r) => r.text.endsWith('06:30') || r.text.endsWith('23:30')).every((r) => localOf(r.sent_at).time === '07:00'), rem.filter((r) => inQuiet(r.sent_at)).map((r) => [r.text, r.sent_at]));
check('reminders went out within five minutes of their time outside quiet hours', rem.filter((r) => !inQuiet(r.due_at)).every((r) => Date.parse(r.sent_at) - Date.parse(r.due_at) < STEP), rem.map((r) => [r.text, (Date.parse(r.sent_at) - Date.parse(r.due_at)) / MIN]).slice(0, 8));
const quietOnes = sentLedger.filter((r) => JSON.parse(r.data_json || '{}').push === false).length;
check('pushes stayed within four a day, and past the cap reminders still arrived without a sound', [...pushMax.values()].every((n) => n <= 4) && [...pushMax.values()].filter((n) => n === 4).length >= 6 && quietOnes > 0, { pushMax: Object.fromEntries(pushMax), quietOnes });
const briefs = all<any>("SELECT at FROM ledger WHERE action = 'brief.sent' AND subject = ?", ME);
const briefDays = briefs.map((b) => localOf(b.at).date);
check('one brief a day, at 07:00, seven in the week', briefs.length === 7 && new Set(briefDays).size === 7 && briefs.every((b) => localOf(b.at).time === '07:00'), briefs.map((b) => b.at));

const lr = longId ? L.getLong(longId) : null;
check('long work finished in its parts and reported once', lr?.status === 'done' && lr.reason === 'finished' && lr.part === 3 && all("SELECT seq FROM ledger WHERE action = 'agent.long.ended' AND subject = ?", longId).length === 1, lr && { status: lr.status, reason: lr.reason, part: lr.part });

check('a goal failing three times in a row is a concern, with one quiet notification', (seen.flakyKeys || []).includes(`goal:${goals.flaky.id}`) && seen.flakyNotice === 1, { keys: seen.flakyKeys, notice: seen.flakyNotice });
check('once the goal works again the concern clears and its notification is read', !(seen.flakyAfter || []).includes(`goal:${goals.flaky.id}`) && seen.flakyNoticeAfter === 0, { keys: seen.flakyAfter, notice: seen.flakyNoticeAfter });
check('a connection that fails its test is a concern; the key in its message is masked', (seen.connKeys || []).includes(`connection:${conn}`) && seen.connNotice === 1 && /pk_\*\*\*/.test(seen.connMessage || '') && !/abc123/.test(seen.connMessage || ''), { keys: seen.connKeys, notice: seen.connNotice, message: seen.connMessage });
{
  const said = UK.maskSecrets('401 sk-ant-api03-AAAAbbbbCCCC xai-ZZZZyyyyXXXX AIzaSyA1234567890abcdefghijk Bearer eyJhbGciOi.payload ghp_abcdefghij0123456789 123456789:ABCdefghijklmnopqrstuvwxyz0123456 https://x.test/?api_key=s3cr3tvalue&q=1');
  check('keys of every common shape are masked in what concerns say', !/AAAAbbbb|ZZZZyyyy|1234567890abc|eyJhbGci|abcdefghij0123|ABCdefghij|s3cr3t/.test(said) && /sk-\*\*\*/.test(said) && /q=1/.test(said), said);
}
check('the connection concern clears once it answers again', !(seen.connAfter || []).includes(`connection:${conn}`) && seen.connNoticeAfter === 0, { keys: seen.connAfter, notice: seen.connNoticeAfter });
check('at the end of the week nothing is wrong', !concernKeys().length, concernKeys());

const sizeEnd = UK.dbBytes();
const keptEnd = kept();
rssPeak = Math.max(rssPeak, process.memoryUsage.rss());
const view = UK.storageView();
check('the database stays small: under 40 MB after a week, and it grew less than 20 MB over six days', sizeEnd < 40 * 1024 * 1024 && sizeEnd - sizeDay1 < 20 * 1024 * 1024, { day1: sizeDay1, end: sizeEnd });
const mb = (n: number) => Math.round(n / 1048576);
check('memory stays bounded: what the server keeps grew less than 50 MB from day one, and the process stayed under 1.5 GB all week', keptEnd - keptDay1 < 50 * 1024 * 1024 && rssPeak < 1536 * 1024 * 1024, { day1: mb(keptDay1), end: mb(keptEnd), peak: mb(rssPeak) });
check('daily size samples give a growth figure', view.growthBytes != null && !view.pressure, { growth: view.growthBytes, pressure: view.pressure });
console.log(`      a week in ${Math.round(weekMs / 1000)} s · ${tickets.length} tickets · ${calls} model calls · database ${(sizeEnd / 1048576).toFixed(1)} MB`);

// ---- 31 days later: trimming ------------------------------------------------------------------------------
const reports = new Map(all<any>('SELECT id, report FROM resident_tickets').map((r) => [r.id, r.report]));
const finals = new Map(all<any>('SELECT id, final_text FROM jobs').map((r) => [r.id, r.final_text]));
const titles = new Map(all<any>('SELECT id, title FROM job_steps').map((r) => [r.id, r.title]));
const ledgerBefore = (get<{ n: number }>('SELECT COUNT(*) AS n FROM ledger')!.n);
const withArgs = get<{ n: number }>('SELECT COUNT(*) AS n FROM job_steps WHERE args_json IS NOT NULL')!.n;
const late = START + 7 * DAY + 31 * DAY;
setNow(late);
UK.setUpkeepPrefs({ trimSteps: false }, ME);
const off = UK.trimSteps(new RealDate(late));
const waiting = UK.storageView().waiting;
check('with the switch off nothing is trimmed, and the waiting steps are counted', off === null && waiting > 0 && get<{ n: number }>('SELECT COUNT(*) AS n FROM job_steps WHERE args_json IS NOT NULL')!.n === withArgs, { off, waiting, withArgs });
UK.setUpkeepPrefs({ trimSteps: true }, ME);
run("DELETE FROM settings WHERE key = 'upkeep.trimmedAt'");
UK.upkeepTick(new RealDate(late));
const last = UK.lastTrim();
const ENDED = 'FROM job_steps s JOIN jobs j ON j.id = s.job_id WHERE j.ended_at IS NOT NULL';
const left = get<{ n: number }>(`SELECT COUNT(*) AS n ${ENDED} AND s.args_json IS NOT NULL`)!.n;
const badResult = get<{ n: number }>(`SELECT COUNT(*) AS n ${ENDED} AND s.result_json IS NOT NULL AND IFNULL(s.tool, '') NOT IN ('write_file', 'move_file') AND (CASE WHEN json_valid(s.result_json) THEN json_extract(s.result_json, '$.trimmed') END) IS NULL`)!.n;
const longDetail = get<{ n: number }>(`SELECT COUNT(*) AS n ${ENDED} AND length(s.detail) > 501`)!.n;
check('31 days on, every old step lost its arguments, results and long details', !!last && last.steps > 0 && left === 0 && badResult === 0 && longDetail === 0 && UK.storageView().waiting === 0, { last, left, badResult, longDetail });
const fullLeft = get<{ n: number }>("SELECT COUNT(*) AS n FROM jobs WHERE events_kept = 'full' AND ended_at IS NOT NULL")!.n;
const outlined = get<{ n: number }>("SELECT COUNT(*) AS n FROM jobs WHERE events_kept = 'outline'")!.n;
check("31 days on, what the model was shown in old work is an outline", fullLeft === 0 && outlined > 0 && (last as any)?.transcripts > 0, { fullLeft, outlined, last });
check('every answer, report and step title is kept', all<any>('SELECT id, report FROM resident_tickets').every((r) => reports.get(r.id) === r.report) && all<any>('SELECT id, final_text FROM jobs').every((r) => finals.get(r.id) === r.final_text) && all<any>('SELECT id, title FROM job_steps').every((r) => titles.get(r.id) === r.title));
const ledgerAfter = get<{ n: number }>('SELECT COUNT(*) AS n FROM ledger')!.n;
check('the activity record lost nothing: one new line says what was trimmed, and the chain still verifies', ledgerAfter === ledgerBefore + 3 && all("SELECT seq FROM ledger WHERE action = 'upkeep.trimmed'").length === 1 && verifyChain().ok, { ledgerBefore, ledgerAfter, chain: verifyChain() });
const again = UK.trimSteps(new RealDate(late), true);
check('trimming twice changes nothing more', again?.steps === 0, again);

process.exit(failures ? 1 : 0);
