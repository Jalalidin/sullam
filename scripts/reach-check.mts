// One rule for when Sullam reaches out (server/resident/reach.ts): quiet hours hold everything but what
// the person asked for a moment ago; requests are never stopped by the day's number, everything else is;
// what waited goes out when quiet hours end, one by one or as one summary; requests from work nobody is
// watching lapse after the person's hours (outside quiet hours) and the work is told plainly; Telegram
// follows the same rule, its buttons go when the request is answered elsewhere, and work asked there
// shows one quiet progress message. A scripted model and a stand-in for Telegram; nothing leaves.
// Usage: SULLAM_DEMO_FAST=1 node --import tsx scripts/reach-check.mts
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';

process.env.SULLAM_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'sullam-reach-'));
process.env.SULLAM_PACK_DIR ??= 'packs/demo-municipal';
process.env.SULLAM_DEMO_FAST ??= '1';
// Every clock here is driven by hand.
for (const k of ['SULLAM_WATCHDOG_MS', 'SULLAM_WATCH_TICK_MS', 'SULLAM_REMIND_TICK_MS', 'SULLAM_REACH_TICK_MS', 'SULLAM_LAPSE_TICK_MS']) process.env[k] = '3600000';
process.env.SULLAM_TELEGRAM_POLL_SECONDS = '0';
process.env.SULLAM_MAX_JOBS_PER_PERSON = '0';

// ---- a stand-in for Telegram ----------------------------------------------------------------------------
const TOKEN = '123456789:AAHfake-token-for-tests-only-0123456789';
const sent: any[] = [];
const edits: any[] = [];
const deleted: any[] = [];
let updates: any[] = [];
let updateId = 100;
const tg = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (c) => (raw += c));
  req.on('end', () => {
    const m = req.url!.match(/^\/bot([^/]+)\/(\w+)$/);
    const body = raw ? JSON.parse(raw) : {};
    const reply = (result: any, ok = true, status = 200) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(ok ? { ok, result } : { ok, description: result }));
    };
    if (!m || m[1] !== TOKEN) return reply('Unauthorized', false, 401);
    switch (m[2]) {
      case 'getMe':
        return reply({ id: 4242, is_bot: true, first_name: 'Helper', username: 'helper_test_bot' });
      case 'getUpdates': {
        const out = updates.filter((u) => u.update_id >= (body.offset || 0));
        updates = [];
        return reply(out);
      }
      case 'sendMessage':
        sent.push(body);
        return reply({ message_id: 900 + sent.length, chat: { id: body.chat_id } });
      case 'editMessageText':
        edits.push(body);
        return reply(true);
      case 'deleteMessage':
        deleted.push(body);
        return reply(true);
      case 'answerCallbackQuery':
      case 'editMessageReplyMarkup':
        return reply(true);
    }
    reply('Not found', false, 404);
  });
});
await new Promise<void>((r) => tg.listen(0, '127.0.0.1', () => r()));
process.env.SULLAM_TELEGRAM_API = `http://127.0.0.1:${(tg.address() as any).port}`;

const { boot } = await import('../server/boot.ts');
const app = await boot({ quiet: true });
const { notify, markRead } = await import('../server/notify.ts');
const { flush, awakeDeadline, inQuiet, pushesToday } = await import('../server/resident/reach.ts');
const { lapse } = await import('../server/agent/harness.ts');
const { getAdapter, registerAdapter } = await import('../server/providers/store.ts');
const { registerTool } = await import('../server/agent/tools.ts');
const { CHECK_HEAD, SUMMARY_HEAD } = await import('../server/agent/prompts.ts');
const { subscribe } = await import('../server/events.ts');
const { all, get, setSetting } = await import('../server/db.ts');
const { localOf, localToDate } = await import('../server/resident/when.ts');
const A = await import('../server/agent/store.ts');

let failures = 0;
function check(label: string, ok: boolean, extra?: any) {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${!ok && extra !== undefined ? '  ' + JSON.stringify(extra).slice(0, 900) : ''}`);
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(fn: () => T | undefined | null | false, what: string, ms = 15000): Promise<T> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = fn();
    if (v) return v;
    await sleep(20);
  }
  throw new Error(`Timed out waiting for ${what}`);
}
const cookies: Record<string, string> = {};
async function raw(user: string, method: string, p: string, body?: any) {
  if (!cookies[user]) {
    const r = await app.fetch(new Request('http://x/api/auth/demo', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ userId: user }) }));
    cookies[user] = (r.headers.get('set-cookie') || '').split(';')[0];
  }
  const res = await app.fetch(new Request('http://x' + p, { method, headers: { 'content-type': 'application/json', cookie: cookies[user] }, body: body === undefined ? undefined : JSON.stringify(body) }));
  return { status: res.status, body: (await res.json().catch(() => null)) as any };
}
const ME = 'u_noura';
const prefs = (p: object) => raw(ME, 'PATCH', '/api/resident/prefs', p);
const hm = (ms: number) => localOf(new Date(Date.now() + ms)).time;
const quietNow = { quiet: { on: true, from: hm(-3_600_000), to: hm(3_600_000) } };
const HOUR = 3_600_000;
const state = (id: string) => get<{ push_state: string | null }>('SELECT push_state FROM notifications WHERE id = ?', id)?.push_state ?? null;
const reason = (id: string) => get<{ push_reason: string | null }>('SELECT push_reason FROM notifications WHERE id = ?', id)?.push_reason ?? null;
const pushed: any[] = [];
subscribe([`user:${ME}`], (ev) => ev.type === 'notification.push' && pushed.push(ev.data));

// ---- a scripted model ------------------------------------------------------------------------------------
const written: string[] = [];
registerTool({ name: 'reach_write', title: { en: 'Change a record', ar: 'تغيير سجل' }, description: 'Changes a record (test).', parameters: { type: 'object', properties: { label: { type: 'string' } } }, risk: 'write', source: 'core', preview: (a) => `Change record ${a?.label}`, handler: async (a) => (written.push(a.label), { content: `changed ${a.label}` }) });
const real = getAdapter('demo')!;
const txt = (m: any) => (typeof m?.content === 'string' ? m.content : Array.isArray(m?.content) ? m.content.map((p: any) => p.text || '').join('') : '');
const toolText: Record<string, string> = {};
let n = 0;
registerAdapter({
  ...real,
  async *chat(conn, req) {
    const sys = req.messages[0]?.role === 'system' ? txt(req.messages[0]) : '';
    if (sys.startsWith(CHECK_HEAD) || sys.startsWith(SUMMARY_HEAD)) return yield* real.chat(conn, req);
    const userAt = req.messages.map((m: any) => m.role).lastIndexOf('user');
    let at = -1;
    for (let i = req.messages.length - 1; i >= 0; i--) if (req.messages[i].role === 'user' && /\[X:\w+\]/.test(txt(req.messages[i]))) (at = i), (i = -1);
    const tag = at >= 0 ? txt(req.messages[at]).match(/\[X:(\w+)\]/)![1] : '';
    if (!tag) return yield* real.chat(conn, req);
    const turn = req.messages.slice(at + 1).filter((m: any) => m.role === 'assistant').length;
    toolText[tag] = req.messages.filter((m: any) => m.role === 'tool').map(txt).join('\n');
    void userAt;
    const call = (name: string, args: any) => ({ type: 'tool_call' as const, call: { id: `x${++n}`, name, arguments: args } });
    let out: any[];
    if (tag === 'lapse') out = turn === 0 ? [call('reach_write', { label: 'night-record' })] : [{ type: 'text', delta: 'Report: the record was not changed.' }];
    else if (tag === 'ask') out = turn === 0 ? [call('ask_person', { question: 'Which list should I use?', options: [{ id: 'a', label: 'The old list' }, { id: 'b', label: 'The new list' }] })] : [{ type: 'text', delta: 'Went on with the safest choice.' }];
    else if (tag === 'tg') {
      await sleep(400);
      out = [{ type: 'text', delta: 'Here is the answer from Telegram.' }];
    } else out = [{ type: 'text', delta: 'Done.' }];
    for (const ev of out) yield ev;
    yield { type: 'usage', inputTokens: 50, outputTokens: 10 };
    yield { type: 'done', stopReason: out.some((e) => e.type === 'tool_call') ? 'tool_calls' : 'stop' };
  },
});

// 1. The rule, for one notification at a time.
{
  await prefs({ ...quietNow, dailyCap: 2 });
  setSetting(`resident.pushes.${ME}`, null);
  const [rep] = notify(`user:${ME}`, { kind: 'agent.report', title: 'Report A', push: true });
  check('in quiet hours a report does not reach out: it waits', rep.push === false && rep.held === true && state(rep.id) === 'held', rep);
  const [ap] = notify(`user:${ME}`, { kind: 'approval', title: 'Approve: something', attention: true });
  check('a request waits too, in quiet hours', ap.held === true && state(ap.id) === 'held');
  const [mine] = notify(`user:${ME}`, { kind: 'job.done', title: 'What you asked for', push: true, asked: true });
  check('what the person asked for a moment ago comes through quiet hours', mine.push === true && state(mine.id) === 'sent');
  const [info] = notify(`user:${ME}`, { kind: 'info', title: 'Only for the bell' });
  check('something that does not ask to reach out stays in the bell, without a sound', info.push === false && info.held === false && state(info.id) === null);
  const [desk] = notify(`user:${ME}`, { kind: 'proactive', title: 'An urgent finding', push: true });
  check('an urgent finding on a desk follows the person’s own quiet hours', desk.held === true);
  await prefs({ quiet: { on: false } });
  setSetting(`resident.pushes.${ME}`, null);
  const out = [1, 2, 3].map((i) => notify(`user:${ME}`, { kind: 'agent.report', title: `Report ${i}`, push: true })[0]);
  check('outside quiet hours reports reach out until the day’s number, then stay in the bell', out[0].push && out[1].push && !out[2].push && state(out[2].id) === 'dropped' && pushesToday(ME) === 2, out.map((r) => [r.push, state(r.id)]));
  const [ap2] = notify(`user:${ME}`, { kind: 'question', title: 'A question', attention: true });
  check('a request still reaches out past the day’s number', ap2.push === true && pushesToday(ME) === 2);
  // Round 19: each one says why it went, waited or stayed in the bell.
  check('a dropped push says why: the day’s number', reason(out[2].id) === 'cap' && reason(out[0].id) === 'within', [reason(out[0].id), reason(out[2].id)]);
  check('and so does the rest: quiet hours, asked for, needs an answer, not meant to reach out', reason(rep.id) === 'quiet' && reason(mine.id) === 'asked' && reason(ap2.id) === 'needs' && reason(info.id) === null, [reason(rep.id), reason(mine.id), reason(ap2.id), reason(info.id)]);
  check('quiet hours run across midnight', inQuiet({ quiet: { on: true, from: '22:00', to: '07:00' } } as any, localToDate(`${localOf(new Date()).date}T23:30`)!) && !inQuiet({ quiet: { on: true, from: '22:00', to: '07:00' } } as any, localToDate(`${localOf(new Date()).date}T07:00`)!));
  for (const r of [rep, ap, desk]) markRead(ME, r.id);
}

// 2. When quiet hours end: what waited goes out; what was read stays quiet; many become one summary.
{
  await prefs({ ...quietNow, dailyCap: 12 });
  setSetting(`resident.pushes.${ME}`, null);
  // Whatever the demo workspace raised meanwhile (desk findings) is read first, so only these rows wait.
  markRead(ME);
  const held = [notify(`user:${ME}`, { kind: 'agent.report', title: 'Night report 1', push: true })[0], notify(`user:${ME}`, { kind: 'agent.report', title: 'Night report 2', push: true })[0], notify(`user:${ME}`, { kind: 'approval', title: 'Approve: at night', attention: true })[0]];
  const [readMeanwhile] = notify(`user:${ME}`, { kind: 'reminder', title: 'Reminder', body: 'Read on the Mac', push: true });
  markRead(ME, readMeanwhile.id);
  pushed.length = 0;
  check('nothing goes out while it is still quiet', flush(new Date()) === 0 && pushed.length === 0);
  // flush() counts everyone's; another demo person may still be in their own quiet hours (before 07:00), so only this person's pushes are counted.
  flush(new Date(Date.now() + 2 * HOUR));
  check('when quiet hours end, three or fewer go out one by one', pushed.length === 3 && pushed.map((p) => p.title).sort().join('|') === ['Approve: at night', 'Night report 1', 'Night report 2'].sort().join('|') && held.every((r) => state(r.id) === 'sent'), pushed.map((p) => p.title));
  check('one read meanwhile is not sent later', state(readMeanwhile.id) === 'dropped' && reason(readMeanwhile.id) === 'read' && !pushed.some((p) => p.id === readMeanwhile.id));
  const many = [1, 2, 3, 4, 5].map((i) => notify(`user:${ME}`, { kind: 'agent.report', title: `Overnight ${i}`, push: true })[0]);
  pushed.length = 0;
  flush(new Date(Date.now() + 2 * HOUR));
  check('more than three go out as one summary', pushed.length === 1 && pushed[0].kind === 'summary' && /5/.test(pushed[0].title) && /Overnight 1/.test(pushed[0].body) && many.every((r) => state(r.id) === 'sent' && reason(r.id) === 'summary'), pushed);
  // A summary that cannot go (the day's number is reached) leaves each item dropped, with the reason, and a line in the log.
  await prefs({ ...quietNow, dailyCap: 1 });
  setSetting(`resident.pushes.${ME}`, { day: localOf(new Date(Date.now() + 2 * HOUR)).date, n: 1 });
  const capped = [1, 2, 3, 4].map((i) => notify(`user:${ME}`, { kind: 'agent.report', title: `Late ${i}`, push: true })[0]);
  pushed.length = 0;
  flush(new Date(Date.now() + 2 * HOUR));
  const { decisions } = await import('../server/resident/events.ts');
  check('a summary over the day’s number does not go, and each item says why', pushed.length === 0 && capped.every((r) => state(r.id) === 'dropped' && reason(r.id) === 'cap') && decisions(ME, { kind: 'reach' }).some((d) => d.decision === 'dropped' && d.reason === 'cap'), capped.map((r) => [state(r.id), reason(r.id)]));
  await prefs({ dailyCap: 12 });
  await prefs({ quiet: { on: false } });
}

// 3. A request's waiting time counts only the hours outside quiet hours.
{
  const p = { quiet: { on: true, from: '22:00', to: '07:00' } } as any;
  const today = localOf(new Date()).date;
  const from = localToDate(`${today}T21:00`)!;
  const end = awakeDeadline(p, from, 2);
  check('two waiting hours from 21:00, with quiet hours from 22:00 to 07:00, end at 08:00 the next day', localOf(end).time === '08:00' && localOf(end).date !== today, localOf(end));
}

// 4. Telegram follows the rule; answered in Sullam, its message loses its buttons and says so.
{
  await prefs({ quiet: { on: false }, dailyCap: 50, lapseHours: 12 });
  const c = await raw(ME, 'POST', '/api/resident/reach/telegram', { token: TOKEN });
  updates.push({ update_id: ++updateId, message: { message_id: 2, chat: { id: 555, type: 'private' }, from: { id: 555, first_name: 'Owner' }, text: `/start ${c.body.telegram.pairCode}` } });
  await until(() => (all<any>(`SELECT value_json AS value FROM settings WHERE key = 'resident.telegram.${ME}'`)[0]?.value || '').includes('"chatId":555'), 'pairing');
  const job = (await raw(ME, 'POST', '/api/chat', { prompt: '[X:lapse] change the record now' })).body;
  const ap = await until(() => A.listApprovals("status = 'pending' AND job_id = ?", job.jobId)[0], 'the approval');
  check('a request from a chat the person is in does not lapse', !ap.lapses_at, ap);
  const card = await until(() => sent.find((s) => s.chat_id === 555 && s.reply_markup?.inline_keyboard?.[0]?.[0]?.callback_data === `ap:${ap.id}:y`), 'the approval on the phone');
  check('the request reaches Telegram with its buttons', /Change record night-record/.test(card.text));
  const d = await raw(ME, 'POST', `/api/approvals/${ap.id}`, { decision: 'approve' });
  const edit = await until(() => edits.find((e) => /Approved\.|تمت الموافقة/.test(e.text) && e.reply_markup?.inline_keyboard?.length === 0), 'the phone message changed').catch(() => null);
  check('approved in Sullam, the phone message loses its buttons and says it was approved', d.status === 200 && !!edit, { d: d.body, edits });
  await until(() => A.getJob(job.jobId)?.status === 'done', 'the job to finish');
  const sentBefore = sent.length;
  updates.push({ update_id: ++updateId, message: { message_id: 7, chat: { id: 555, type: 'private' }, text: '[X:tg] what is new?' } });
  const answer = await until(() => sent.slice(sentBefore).find((s) => s.chat_id === 555 && /answer from Telegram/.test(s.text)), 'the answer on Telegram');
  const status = sent.slice(sentBefore).find((s) => s.chat_id === 555 && /^(Working on it|أعمل على ذلك)/.test(s.text));
  check('work asked on Telegram shows one quiet progress message', !!status && status.disable_notification === true, sent.slice(sentBefore));
  await until(() => deleted.length > 0, 'the progress message removed').catch(() => null);
  check('and it is taken away when the answer comes', !!answer && deleted.some((x) => x.chat_id === 555), deleted);
}

// 5. A request from work nobody is watching lapses; the work is told plainly and carries on.
{
  const task = (await raw(ME, 'POST', '/api/chat', { prompt: '[X:lapse] change the record overnight', task: true })).body;
  const ap = await until(() => A.listApprovals("status = 'pending' AND job_id = ?", task.jobId)[0], 'the task’s approval');
  const wait = Date.parse(ap.lapses_at || '') - Date.parse(ap.created_at);
  check('a task’s request gets a time to lapse: 12 hours with no quiet hours set', Math.abs(wait - 12 * HOUR) < 6 * 60_000, { lapses_at: ap.lapses_at, created: ap.created_at });
  const card = await until(() => sent.find((s) => s.chat_id === 555 && s.reply_markup?.inline_keyboard?.[0]?.[0]?.callback_data === `ap:${ap.id}:y`), 'the task’s approval on the phone');
  check('the phone says until when it waits', /Waits until|ينتظر حتى/.test(card.text), card.text);
  check('nothing lapses before its time', lapse(new Date()) === 0 && A.getApproval(ap.id)!.status === 'pending');
  check('at its time it lapses', lapse(new Date(Date.now() + 13 * HOUR)) >= 1 && A.getApproval(ap.id)!.status === 'expired');
  await until(() => A.getJob(task.jobId)?.status === 'done', 'the task to finish');
  check('the work is told nobody answered, and does not try again', /Nobody answered within 12 hours, so this was not done/.test(toolText.lapse || '') && !written.includes('night-record-2'), toolText.lapse);
  const row = all<any>("SELECT * FROM notifications WHERE user_id = ? AND title LIKE 'Not done: nobody answered%' ORDER BY created_at DESC", ME)[0];
  check('the person finds one quiet line in Updates', !!row && row.attention === 0 && row.push_state === null, row);
  check('it is in the ledger', all<any>("SELECT * FROM ledger WHERE action = 'approval.lapsed'").length === 1);
  const edit = await until(() => edits.find((e) => /Not done|لم يُنفَّذ/.test(e.text)), 'the phone message marked not done').catch(() => null);
  check('the phone message says it was not done', !!edit, edits.slice(-2));
  const q = (await raw(ME, 'POST', '/api/chat', { prompt: '[X:ask] tidy the lists', task: true })).body;
  const qu = await until(() => A.listQuestions("status = 'pending' AND job_id = ?", q.jobId)[0], 'the task’s question');
  check('a task’s question gets a time to lapse too', !!qu.lapses_at);
  lapse(new Date(Date.now() + 13 * HOUR));
  await until(() => A.getJob(q.jobId)?.status === 'done', 'the question task to finish');
  check('an unanswered question: the work goes on with the safest option', /Nobody answered within 12 hours\. Continue with the safest option/.test(toolText.ask || ''), toolText.ask);
  await prefs({ lapseHours: 0 });
  const t2 = (await raw(ME, 'POST', '/api/chat', { prompt: '[X:lapse] change it whenever', task: true })).body;
  const ap2 = await until(() => A.listApprovals("status = 'pending' AND job_id = ?", t2.jobId)[0], 'a request that waits');
  check('"Until answered": a request does not lapse', !ap2.lapses_at);
  await raw(ME, 'POST', `/api/jobs/${t2.jobId}/stop`);
}

// Round 19 on the one rule for what leaves Sullam (resident/outside.ts): with "Hide details", Telegram and the
// Mac's banner show the same fixed line as a lock screen, and a request that was not shown cannot be approved
// from the phone.
{
  await prefs({ hideDetails: true, lapseHours: 12 });
  const banners: any[] = [];
  const off = subscribe([`user:${ME}`], (ev) => ev.type === 'notification.banner' && banners.push(ev.data));
  const from = sent.length;
  const job = (await raw(ME, 'POST', '/api/chat', { prompt: '[X:lapse] change the secret record' })).body;
  const ap = await until(() => A.listApprovals("status = 'pending' AND job_id = ?", job.jobId)[0], 'the hidden approval');
  // The message for this request, found by the request's own id on its buttons: the last round's request
  // (the same record, by the same tool) can reach Telegram a moment later on a busy machine, and its message,
  // made before Hide details was on, would otherwise be read as this one (#984).
  const ownButtons = (x: any) => (x.reply_markup?.inline_keyboard || []).flat().some((b: any) => String(b.callback_data || '').startsWith(`ap:${ap.id}:`));
  const msg = await until(() => sent.slice(from).find((x) => x.chat_id === 555 && ownButtons(x)), 'the hidden approval on Telegram').catch(() => ({ text: '(no message for this request)' }) as any);
  const buttons = (msg.reply_markup?.inline_keyboard || []).flat().map((b: any) => b.callback_data);
  check('with Hide details, Telegram shows the fixed line, not the request', /Needs your OK|يحتاج موافقتك/.test(msg.text) && !/secret record|night-record/.test(msg.text) && /Open Sullam|افتح سُلّم/.test(msg.text), msg.text);
  check('and offers no Approve for a request it did not show, only Decline', !buttons.includes(`ap:${ap.id}:y`) && buttons.includes(`ap:${ap.id}:n`), buttons);
  const banner = await until(() => banners.find((b) => /Needs your OK|يحتاج موافقتك/.test(b.body)), 'the hidden approval’s banner');
  check('the Mac’s banner is told the same fixed line', !!banner && banner.title === 'Sullam' && !/secret record|night-record/.test(`${banner.title} ${banner.body}`), banner);
  off?.();
  await raw(ME, 'POST', `/api/jobs/${job.jobId}/stop`);
  await prefs({ hideDetails: false, lapseHours: 0 });
}

// Round 19: the phone shows what will run, why now and what was read; a request too long to read there is
// approved in Sullam, where all of it is shown.
{
  const { phoneMessage, whatRuns, PHONE_READ_MAX } = await import('../server/resident/telegram.ts');
  const card = (body: string) =>
    A.insertApproval({ job_id: 'job_none', step_id: null, tool: 'mail_send', args: { to: 'sam@example.com', body }, preview: 'Send an email to sam@example.com', risk: 'external', reason: 'Sends an email.', assignee: `user:${ME}`, desk_id: null, draft: { to: 'sam@example.com', subject: 'Plan', body, editable: ['subject', 'body'] }, why: { now: { en: 'You asked: “send Sam the plan”', ar: 'طلبت: «أرسل الخطة إلى سام»' }, read: ['example.com'] }, undo: 'no' } as any);
  const note = (ap: any) => ({ id: `n_${ap.id}`, user_id: ME, kind: 'approval', title: `Approve: ${ap.preview}`, body: ap.reason, data: { approvalId: ap.id } }) as any;
  const short = card('See you at ten.');
  const m1 = phoneMessage(note(short))!;
  const b1 = (m1.buttons || []).flat().map((b: any) => b.data);
  check('the phone shows what will be sent, why now, what was read, and that it cannot be undone', /Subject: Plan/.test(m1.text) && /See you at ten\./.test(m1.text) && /(Why now|لماذا الآن): (You asked|طلبت)/.test(m1.text) && /(After reading|بعد قراءة): example\.com/.test(m1.text) && /Cannot be undone|لا يمكن التراجع عنه/.test(m1.text), m1.text);
  check('…and offers Approve for what it showed whole', b1.includes(`ap:${short.id}:y`), b1);
  const long = card('word '.repeat(800));
  const m2 = phoneMessage(note(long))!;
  const b2 = (m2.buttons || []).flat().map((b: any) => b.data);
  check('a draft too long to read on the phone has no Approve there, only Decline, and says to open Sullam', !b2.includes(`ap:${long.id}:y`) && b2.includes(`ap:${long.id}:n`) && /open Sullam to read all of it|افتح سُلّم لتقرأه كله/.test(m2.text) && m2.text.length < 4096, { len: m2.text.length, b2 });
  check('…its text is cut there, not sent whole', !whatRuns(long).whole && whatRuns(short).whole && PHONE_READ_MAX === 3000);
  for (const ap of [short, long]) A.decideApprovalRow(ap.id, 'expired', null);
}

// 6. The settings page reads the rule's state.
{
  const st = await raw(ME, 'GET', '/api/resident/reach/state');
  check('the page gets the settings, today’s count and the ways to reach the person', st.status === 200 && st.body.prefs.lapseHours === 0 && typeof st.body.today.sent === 'number' && st.body.channels.telegram?.paired === true, st.body);
  const bad = await prefs({ lapseHours: 100 });
  check('a waiting time out of range is refused', bad.status === 400);
}

// 7. What goes to Telegram asks for no link preview, and a closed network makes no call to Telegram.
{
  check('every message sent to Telegram turns link previews off', sent.length > 5 && sent.every((s) => s.link_preview_options?.is_disabled === true), sent.filter((s) => s.link_preview_options?.is_disabled !== true).length);
  check('every message changed there does too', edits.length > 0 && edits.every((e) => e.link_preview_options?.is_disabled === true), edits.filter((e) => e.link_preview_options?.is_disabled !== true).length);

  const { config } = await import('../server/config.ts');
  const { reachView, startPoller, sendToPhone } = await import('../server/resident/telegram.ts');
  const standIn = process.env.SULLAM_TELEGRAM_API!;
  const outside: string[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: any, init: any) => {
    if (/telegram\.org/.test(String(url))) {
      outside.push(String(url).replace(/bot[^/]+/, 'bot…'));
      return new Response(JSON.stringify({ ok: true, result: { id: 1, username: 'x', first_name: 'x' } }), { headers: { 'content-type': 'application/json' } });
    }
    return realFetch(url, init);
  }) as any;
  // The real address, as on an installation that sets none of its own, and the rule for a closed network.
  delete process.env.SULLAM_TELEGRAM_API;
  (config as any).egress = 'local-only';
  await until(() => reachView(ME).telegram?.listening === false, 'listening to stop on a closed network');
  const view = (await raw(ME, 'GET', '/api/resident/reach')).body;
  check('on a closed network a connected bot is no longer listened to, and the page is told why', view.telegram?.listening === false && /inside your network|داخل شبكتك/.test(view.blocked || ''), view);
  const st = (await raw(ME, 'GET', '/api/resident/reach/state')).body;
  check('Settings → Reaching you is told too', /inside your network|داخل شبكتك/.test(st.channels.telegramBlocked || ''), st.channels);
  const other = await raw('u_khalid', 'POST', '/api/resident/reach/telegram', { token: TOKEN });
  check('connecting a bot is refused with that reason, not as a lost connection', other.status === 403 && /inside your network|داخل شبكتك/.test(other.body?.error || ''), other);
  const before = sent.length;
  const went = await sendToPhone(ME, 'A line that must stay here.').catch((e) => (e as Error).message);
  startPoller(ME);
  await sleep(150);
  check('nothing is sent to it, and listening does not start again', typeof went !== 'number' && sent.length === before && reachView(ME).telegram?.listening === false, { went, sent: sent.length - before });
  check('no request left for Telegram at all', outside.length === 0, outside);
  // The rule opened again (or the host listed): the same bot is listened to as before.
  (config as any).egress = 'open';
  process.env.SULLAM_TELEGRAM_API = standIn;
  startPoller(ME);
  const back = (await raw(ME, 'GET', '/api/resident/reach')).body;
  check('with the rule open again the bot is listened to as before', back.telegram?.listening === true && back.blocked === null, back);
  globalThis.fetch = realFetch;
}

tg.close();
console.log(failures ? `\n${failures} reach check(s) failed` : '\nAll reach checks passed');
process.exit(failures ? 1 : 0);
