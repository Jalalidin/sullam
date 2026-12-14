// What a notice says outside Sullam: on the phone's lock screen (Web Push), in the Mac's banner and on
// Telegram. One rule for all three (server/resident/outside.ts): with "Hide details" on, or when the work
// it comes from is Confidential or above, only what kind of thing it is. Every kind of notice is sent from
// an Internal, a Confidential and a Secret conversation, and each channel is read for the words.
// A scripted model and a stand-in for Telegram; nothing leaves.
// Usage: SULLAM_DEMO_FAST=1 node --import tsx scripts/notice-words-check.mts
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';

process.env.SULLAM_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'sullam-words-'));
process.env.SULLAM_PACK_DIR ??= 'packs/demo-municipal';
process.env.SULLAM_DEMO_FAST ??= '1';
for (const k of ['SULLAM_WATCHDOG_MS', 'SULLAM_WATCH_TICK_MS', 'SULLAM_REMIND_TICK_MS', 'SULLAM_REACH_TICK_MS', 'SULLAM_LAPSE_TICK_MS']) process.env[k] = '3600000';
process.env.SULLAM_TELEGRAM_POLL_SECONDS = '0';
process.env.SULLAM_MAX_JOBS_PER_PERSON = '0';

// ---- a stand-in for Telegram ----------------------------------------------------------------------------
const TOKEN = '123456789:AAHfake-token-for-tests-only-0123456789';
const sent: any[] = [];
const edits: any[] = [];
let hits = 0; // every request the stand-in receives
let updates: any[] = [];
let updateId = 100;
const tg = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (c) => (raw += c));
  req.on('end', () => {
    hits++;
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
const { notify, pushOnly } = await import('../server/notify.ts');
const { payloadFor } = await import('../server/push/index.ts');
const { phoneThreadId } = await import('../server/resident/telegram.ts');
const { getAdapter, registerAdapter } = await import('../server/providers/store.ts');
const { CHECK_HEAD, SUMMARY_HEAD } = await import('../server/agent/prompts.ts');
const { subscribe } = await import('../server/events.ts');
const { all, get, run } = await import('../server/db.ts');
const { insertReminder } = await import('../server/resident/notices.ts');
const { insertLong } = await import('../server/resident/long-store.ts');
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
const banners: any[] = [];
subscribe([`user:${ME}`], (ev) => ev.type === 'notification.banner' && banners.push(ev.data));

// ---- a scripted model: "[SAY:words]" is answered with the words -------------------------------------------
const real = getAdapter('demo')!;
const txt = (m: any) => (typeof m?.content === 'string' ? m.content : Array.isArray(m?.content) ? m.content.map((p: any) => p.text || '').join('') : '');
registerAdapter({
  ...real,
  async *chat(conn, req) {
    const sys = req.messages[0]?.role === 'system' ? txt(req.messages[0]) : '';
    if (sys.startsWith(CHECK_HEAD) || sys.startsWith(SUMMARY_HEAD)) return yield* real.chat(conn, req);
    const said = [...req.messages].reverse().find((m: any) => m.role === 'user' && /\[SAY:[^\]]+\]/.test(txt(m)));
    if (!said) return yield* real.chat(conn, req);
    yield { type: 'text', delta: `Here it is: ${txt(said).match(/\[SAY:([^\]]+)\]/)![1]}.` };
    yield { type: 'usage', inputTokens: 50, outputTokens: 10 };
    yield { type: 'done', stopReason: 'stop' };
  },
});

// ---- Telegram paired, nothing held back by quiet hours or the day's number ----------------------------------
const { setSetting } = await import('../server/db.ts');
const fresh = () => setSetting(`resident.pushes.${ME}`, null);
const p0 = await prefs({ quiet: { on: false }, dailyCap: 50, lapseHours: 0, hideDetails: false });
if (p0.status !== 200) throw new Error(`prefs: ${JSON.stringify(p0.body)}`);
const c = await raw(ME, 'POST', '/api/resident/reach/telegram', { token: TOKEN });
updates.push({ update_id: ++updateId, message: { message_id: 2, chat: { id: 555, type: 'private' }, from: { id: 555, first_name: 'Owner' }, text: `/start ${c.body.telegram.pairCode}` } });
await until(() => (all<any>(`SELECT value_json AS value FROM settings WHERE key = 'resident.telegram.${ME}'`)[0]?.value || '').includes('"chatId":555'), 'pairing');
// Pairing then sends two messages of its own: the notice that a chat was connected, and the bot's reply in the chat.
// On a busy machine they can land after the chat id is saved and inside the first round, where they were counted
// with its notices (7 or 8 for 6). Wait for both first.
await until(() => sent.some((x) => /A Telegram chat was connected|رُبطت محادثة على تيليجرام/.test(x.text || '')) && sent.some((x) => /^(Connected|تم الاتصال)/.test(x.text || '')), 'the messages pairing sends');

// ---- one conversation of each class, with work in it ----------------------------------------------------------
type Cls = 'internal' | 'confidential' | 'secret';
const CLASSES: Cls[] = ['internal', 'confidential', 'secret'];
const word = (cls: Cls, what: string) => `KESTREL-${cls}-${what}`;
const fixture = (cls: Cls) => {
  const thread = A.createThread(ME, `Board minute (${cls})`);
  const job = A.insertJob({ user_id: ME, thread_id: thread.id, title: 'Read the board minute', prompt: 'Read it', origin: 'chat', rung: 'act', data_class: cls });
  run("UPDATE jobs SET status = 'running' WHERE id = ?", job.id);
  const step = A.insertStep({ jobId: job.id, kind: 'tool', title: 'Change a record' });
  return { thread: thread.id, job: job.id, step: step.id };
};

/** Sends one notice and ties the Telegram message it brings to it. */
async function one(make: () => any) {
  const before = sent.length;
  const row = make();
  await until(() => sent.length > before, `Telegram's message for ${row.kind}`).catch(() => null);
  await sleep(30);
  sent.slice(before).forEach((x) => (x.__for ??= row.id));
  return row;
}
/** Every kind of notice that reaches out, from that conversation, each carrying words of its own. */
async function sendAll(cls: Cls, f: ReturnType<typeof fixture>) {
  fresh();
  const ap = A.insertApproval({ job_id: f.job, step_id: f.step, tool: 'reach_write', args: {}, preview: `Send ${word(cls, 'approval')} to ext@example.com`, risk: 'write', reason: `Because ${word(cls, 'reason')}`, reason_ar: null, assignee: `user:${ME}`, desk_id: null } as any);
  const q = A.insertQuestion({ jobId: f.job, stepId: f.step, question: `Which list for ${word(cls, 'question')}?`, options: [{ id: 'a', label: `Option ${word(cls, 'option')}` }, { id: 'b', label: 'The other' }] as any });
  const rm = insertReminder({ userId: ME, text: `Call the lawyer about ${word(cls, 'reminder')}`, dueAt: new Date().toISOString(), source: 'chat', threadId: f.thread });
  const lw = insertLong({ userId: ME, agentId: null, title: 'Reconcile the payment', brief: 'Reconcile', hours: 2 });
  // Kept still, so the long-work clock has nothing of its own to say about it.
  run("UPDATE resident_long SET thread_id = ?, status = 'asking' WHERE id = ?", f.thread, lw.id);
  const rows = {
    approval: await one(() => notify(`user:${ME}`, { kind: 'approval', title: `Approve: Send ${word(cls, 'approval')} to ext@example.com`, body: `Because ${word(cls, 'reason')}`, href: `#/chat/${f.thread}`, attention: true, data: { approvalId: ap.id, jobId: f.job } })[0]),
    question: await one(() => notify(`user:${ME}`, { kind: 'question', title: `Which list for ${word(cls, 'question')}?`, href: `#/chat/${f.thread}`, attention: true, data: { questionId: q.id, jobId: f.job } })[0]),
    reminder: await one(() => notify(`user:${ME}`, { kind: 'reminder', title: 'Reminder', body: `Call the lawyer about ${word(cls, 'reminder')}`, href: '#/agent', attention: true, push: true, data: { reminderId: rm.id } })[0]),
    missionQuestion: await one(() => notify(`user:${ME}`, { kind: 'agent.long', title: 'Long work: Reconcile the payment', body: `Last part: reconcile ${word(cls, 'mission')}. Carry on, or stop it?`, href: '#/agent', attention: true, data: { longId: lw.id } })[0]),
    missionReport: await one(() => notify(`user:${ME}`, { kind: 'agent.report', title: 'Long work: Reconcile the payment', body: `Settlement ${word(cls, 'report')}`, href: '#/agent', push: true, data: { longId: lw.id, text: `Settlement ${word(cls, 'report')} agreed; witness names in annex.` } })[0]),
    done: await one(() => notify(`user:${ME}`, { kind: 'job.done', title: `Done: ${word(cls, 'done')}`, body: `The minute says ${word(cls, 'done')}`, href: `#/chat/${f.thread}`, push: true, data: { jobId: f.job } })[0]),
  };
  return { rows, ap, q, rm, lw };
}

const outsideWords = (row: any) => {
  const banner = banners.filter((b) => b.id === row.id).map((b) => `${b.title}\n${b.body}`).join('\n');
  const phone = (() => {
    const p = payloadFor(row);
    return `${p.title}\n${p.body}`;
  })();
  const telegram = sent.filter((s) => s.__for === row.id).map((s) => s.text).join('\n');
  return { banner, phone, telegram };
};
const settle = () => sleep(300);
// The person reads Arabic in the demo; either language is accepted.
const OPEN = /Open Sullam|افتح سُلّم/;

const results: Record<Cls, any> = {} as any;
for (const cls of CLASSES) {
  const f = fixture(cls);
  const before = sent.length;
  const made = await sendAll(cls, f);
  const kinds: any = {};
  for (const [k, row] of Object.entries(made.rows)) kinds[k] = { row, words: outsideWords(row) };
  results[cls] = { f, kinds, ap: made.ap, q: made.q, lw: made.lw, count: sent.length - before };
}

// 1. From an Internal conversation every channel carries the notice's own words.
{
  const r = results.internal;
  check('each notice reaches Telegram once', r.count === 6, r.count);
  for (const [k, v] of Object.entries<any>(r.kinds)) {
    const w = v.words;
    check(`Internal ${k}: the phone, the Mac's banner and Telegram carry its words`, /KESTREL-internal/.test(w.phone) && /KESTREL-internal/.test(w.banner) && /KESTREL-internal/.test(w.telegram), w);
  }
  const card = sent.find((s) => s.__for === r.kinds.approval.row.id);
  const yes = card?.reply_markup?.inline_keyboard?.flat().some((b: any) => /:y$/.test(b.callback_data));
  check('Internal approval: Telegram has its Approve button', !!yes, card?.reply_markup);
}

// 2. From a Confidential or Secret conversation no channel carries any of its words.
for (const cls of ['confidential', 'secret'] as Cls[]) {
  const r = results[cls];
  check(`${cls}: each notice still reaches Telegram once`, r.count === 6, r.count);
  for (const [k, v] of Object.entries<any>(r.kinds)) {
    const w = v.words;
    const leaked = [w.phone, w.banner, w.telegram].some((x) => /KESTREL/.test(x));
    check(`${cls} ${k}: no channel carries its words, each says only what kind of thing it is`, !leaked && w.phone.startsWith('Sullam\n') && w.banner.startsWith('Sullam\n') && OPEN.test(w.telegram), w);
  }
  const card = sent.find((s) => s.__for === r.kinds.approval.row.id);
  const buttons = (card?.reply_markup?.inline_keyboard || []).flat().map((b: any) => b.callback_data);
  check(`${cls} approval: Telegram can decline but not approve`, buttons.length === 1 && /:n$/.test(buttons[0]), buttons);
  const qCard = sent.find((s) => s.__for === r.kinds.question.row.id);
  check(`${cls} question: no answers to press on Telegram`, !qCard?.reply_markup, qCard?.reply_markup);
  const lwCard = sent.find((s) => s.__for === r.kinds.missionQuestion.row.id);
  const lwButtons = (lwCard?.reply_markup?.inline_keyboard || []).flat().map((b: any) => b.callback_data);
  check(`${cls} long work: it can be stopped there, not carried on`, lwButtons.length === 1 && /:stop$/.test(lwButtons[0]), lwButtons);
}

// 3. A button pressed on an older message does not say yes to work whose words stayed in Sullam.
{
  const r = results.confidential;
  updates.push({ update_id: ++updateId, callback_query: { id: 'cb1', data: `ap:${r.ap.id}:y`, message: { message_id: 1, chat: { id: 555 } } } });
  const said = await until(() => sent.find((s) => /Open Sullam to read this|افتح سُلّم لتقرأ هذا/.test(s.text || '')), 'the answer to the button').catch(() => null);
  check('Approve on a Confidential request is answered with where to say yes, and the request still waits', !!said && A.getApproval(r.ap.id)?.status === 'pending', { said, status: A.getApproval(r.ap.id)?.status });
  updates.push({ update_id: ++updateId, callback_query: { id: 'cb2', data: `q:${r.q.id}:0`, message: { message_id: 1, chat: { id: 555 } } } });
  await sleep(300);
  check('an answer to a Confidential question pressed there is not taken', A.getQuestion(r.q.id)?.status === 'pending', A.getQuestion(r.q.id)?.status);
  updates.push({ update_id: ++updateId, callback_query: { id: 'cb3', data: `ap:${r.ap.id}:n`, message: { message_id: 1, chat: { id: 555 } } } });
  await until(() => A.getApproval(r.ap.id)?.status !== 'pending', 'the decline').catch(() => null);
  // The work in this check is not running, so a decline closes the request as no longer needed.
  check('Decline still works there', A.getApproval(r.ap.id)?.status !== 'pending', A.getApproval(r.ap.id)?.status);
}

// 4. A summary takes the highest class of what it sums up.
{
  const rms = CLASSES.map((cls) => insertReminder({ userId: ME, text: `List item ${word(cls, 'list')}`, dueAt: new Date().toISOString(), source: 'chat', threadId: results[cls].f.thread }));
  const before = sent.length;
  pushOnly(ME, { kind: 'summary', title: '3 reminders', body: rms.map((r) => `• ${r.text}`).join('\n'), href: '#/agent', data: { reminders: rms.map((r) => r.id) } });
  await settle();
  const b = banners[banners.length - 1];
  const t = sent.slice(before).map((s) => s.text).join('\n');
  check('a list of reminders with a Secret one says only what it is, in the banner and on Telegram', !/KESTREL/.test(`${b?.title} ${b?.body} ${t}`) && !!t, { b, t });
  const held = [results.internal.kinds.done.row.id, results.secret.kinds.done.row.id];
  const p = payloadFor({ id: 'push_x', user_id: ME, kind: 'summary', title: '2 things while it was quiet', body: `• Done: ${word('secret', 'held')}`, href: '#/activity', attention: false, data: { held }, created_at: new Date().toISOString() } as any);
  check('what waited through quiet hours, summed up with a Secret item, shows only a fixed line on the phone', !/KESTREL/.test(`${p.title} ${p.body}`), p);
}

// 5. "Hide details" holds back the words of Internal work too, on every channel.
{
  await prefs({ hideDetails: true });
  const made = await sendAll('internal', fixture('internal'));
  for (const [k, row] of Object.entries<any>(made.rows)) {
    const w = outsideWords(row);
    check(`Hide details, Internal ${k}: no channel carries its words`, ![w.phone, w.banner, w.telegram].some((x) => /KESTREL/.test(x)) && OPEN.test(w.telegram), w);
  }
  await prefs({ hideDetails: false });
}

// 6. An answer to a question asked on Telegram: in full from Internal work, only where it is from Secret work.
{
  const before = sent.length;
  updates.push({ update_id: ++updateId, message: { message_id: 20, chat: { id: 555, type: 'private' }, text: '[SAY:open-words-71] what is new?' } });
  const open = await until(() => sent.slice(before).find((s) => /open-words-71/.test(s.text || '')), 'the Internal answer').catch(() => null);
  check('an Internal answer reaches Telegram in full', !!open);
  const thread = phoneThreadId(ME)!;
  // A person goes on in their own conversation only at classes their clearance covers, so for a Secret
  // answer they are cleared to Secret (and back afterwards).
  run("UPDATE users SET clearance = 'secret' WHERE id = ?", ME);
  A.raiseThreadClass(thread, 'secret');
  const before2 = sent.length;
  const editsBefore = edits.length;
  updates.push({ update_id: ++updateId, message: { message_id: 21, chat: { id: 555, type: 'private' }, text: '[SAY:KESTREL-secret-answer] and the board minute?' } });
  const kept = await until(() => sent.slice(before2).find((s) => /answer is ready in Sullam|الإجابة جاهزة في سُلّم/.test(s.text || '')), 'the Secret answer').catch(() => null);
  await sleep(200);
  const all2 = [...sent.slice(before2), ...edits.slice(editsBefore)].map((s) => s.text || '').join('\n');
  check('a Secret answer reaches Telegram only as where it is; the words stay in the conversation', !!kept && !/KESTREL/.test(all2), all2);
  const job = get<{ final_text: string }>("SELECT final_text FROM jobs WHERE thread_id = ? ORDER BY created_at DESC LIMIT 1", thread);
  check('and the conversation in Sullam has the answer', /KESTREL-secret-answer/.test(job?.final_text || ''), job);
  run("UPDATE users SET clearance = 'confidential' WHERE id = ?", ME);
}

// 7. Each send is written down with its class, and whether its words went or stayed; never the words.
{
  const lines = all<{ action: string; summary: string; data_json: string }>("SELECT action, summary, data_json FROM ledger WHERE action IN ('telegram.sent','telegram.kept')");
  check('what went to Telegram is in the activity record, with its class', lines.some((l) => l.action === 'telegram.sent' && /\(Internal\)/.test(l.summary)) && lines.some((l) => l.action === 'telegram.kept' && /\(Secret\)/.test(l.summary)), lines.slice(0, 4));
  check('and the record never holds the words', !lines.some((l) => /KESTREL/.test(`${l.summary} ${l.data_json}`)));
}

// 8. The organisation's rule for chat apps, set by an administrator on Settings → Reaching you. Up to
// Confidential, a Confidential notice's words go to Telegram and a Secret one's still do not; the lock screen
// and the Mac's banner keep their own limit. Off, no bot is connected or listened to, nothing at all is sent,
// and the person reads why. Each change is in the activity record.
{
  const ADMIN = 'u_aisha'; // the platform administrator
  const apps = (who: string, value: string) => raw(who, 'PUT', '/api/resident/reach/chat-apps', { value });
  const state = async () => (await raw(ME, 'GET', '/api/resident/reach/state')).body;
  const s0 = await state();
  check('the rule for chat apps is Internal unless an administrator changes it, and the person reads it', s0?.chatApps?.value === 'internal' && s0.chatApps.mayChange === false, s0?.chatApps);
  const refused = await apps(ME, 'off');
  check('only an administrator can change it', refused.status === 403 && (await state()).chatApps.value === 'internal', refused.status);

  check('an administrator sets it up to Confidential', (await apps(ADMIN, 'confidential')).status === 200 && (await state()).chatApps.value === 'confidential');
  const conf = fixture('confidential');
  const sec = fixture('secret');
  fresh();
  const report = (f: ReturnType<typeof fixture>, cls: Cls) => one(() => notify(`user:${ME}`, { kind: 'job.done', title: `Done: ${word(cls, 'wider')}`, body: `The minute says ${word(cls, 'wider')}`, href: `#/chat/${f.thread}`, push: true, data: { jobId: f.job } })[0]);
  const cRow = await report(conf, 'confidential');
  const sRow = await report(sec, 'secret');
  await settle();
  const cw = outsideWords(cRow);
  const sw = outsideWords(sRow);
  check('up to Confidential: a Confidential report reaches Telegram in full', /KESTREL-confidential-wider/.test(cw.telegram), cw.telegram);
  check('a Secret one still reaches it only as a fixed line', !!sw.telegram && !/KESTREL/.test(sw.telegram) && OPEN.test(sw.telegram), sw.telegram);
  check("the lock screen and the Mac's banner keep their own limit", !/KESTREL/.test(cw.phone) && !/KESTREL/.test(cw.banner), { phone: cw.phone, banner: cw.banner });

  check('an administrator turns chat apps off', (await apps(ADMIN, 'off')).status === 200);
  await sleep(600); // a call to Telegram already under way ends
  const s1 = await state();
  check('off: the person reads why on Settings → Reaching you, in the language the page is in', /turned off|متوقفة/.test(s1.channels.telegramBlocked || '') && s1.channels.telegramWhy === 'off', s1.channels);
  check('and the bot connected before is no longer listened to', s1.channels.telegram?.listening === false, s1.channels.telegram);
  const hitsOff = hits;
  const conn = await raw(ME, 'POST', '/api/resident/reach/telegram', { token: TOKEN });
  check('connecting a bot is refused, with the reason', conn.status === 403 && /turned off|متوقفة/.test(conn.body?.error || ''), conn);
  fresh();
  const internal = fixture('internal');
  notify(`user:${ME}`, { kind: 'job.done', title: `Done: ${word('internal', 'off')}`, body: 'Nothing should go', href: `#/chat/${internal.thread}`, push: true, data: { jobId: internal.job } });
  await sleep(800);
  check('and nothing at all reaches Telegram: no message, no listening, no check of the token', hits === hitsOff, { before: hitsOff, after: hits });

  check('turned on again, it is Internal', (await apps(ADMIN, 'internal')).status === 200 && (await state()).chatApps.value === 'internal');
  let back = false;
  for (let i = 0; i < 100 && !back; i++) back = !!(await state()).channels.telegram?.listening || (await sleep(50), false);
  check('and the bot connected before is listened to again', back);
  const lines = all<{ summary: string; data_json: string }>("SELECT summary, data_json FROM ledger WHERE action = 'admin.chat_apps' ORDER BY rowid");
  check('each change is in the activity record, with who made it', lines.length === 3 && lines.every((l) => /set chat apps \(Telegram\) for everyone/.test(l.summary)) && /"now":"off"/.test(lines[1].data_json), lines);
}

tg.close();
console.log(failures ? `\n${failures} notice-words check(s) failed` : '\nAll notice-words checks passed');
process.exit(failures ? 1 : 0);
