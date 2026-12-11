// Conversations, the everyday things: a title that is written, not cut; archive that can be found
// again; delete for good; editing a sent message in place with the earlier version kept; thumbs up
// and down; a summary written while the conversation changed is not kept. Only the built-in model is used.
// Usage: SULLAM_DEMO_FAST=1 node --import tsx scripts/chats-check.mts
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.SULLAM_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'sullam-chats-'));
process.env.SULLAM_PACK_DIR ??= 'packs/demo-municipal';
process.env.SULLAM_DEMO_FAST ??= '1';

const { boot } = await import('../server/boot.ts');
const app = await boot({ quiet: true });
const S = await import('../server/agent/store.ts');
const { cleanTitle } = await import('../server/agent/harness.ts');
const { setSetting } = await import('../server/db.ts');
const { getAttachment } = await import('../server/attachments/store.ts');

const cookies: Record<string, string> = {};
async function login(user: string) {
  if (!cookies[user]) {
    const r = await app.fetch(new Request('http://x/api/auth/demo', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ userId: user }) }));
    cookies[user] = (r.headers.get('set-cookie') || '').split(';')[0];
  }
  return cookies[user];
}
async function as(user: string, method: string, p: string, body?: any) {
  const res = await app.fetch(new Request('http://x' + p, { method, headers: { 'content-type': 'application/json', cookie: await login(user) }, body: body === undefined ? undefined : JSON.stringify(body) }));
  const out = (res.headers.get('content-type') || '').includes('json') ? await res.json() : await res.text();
  if (res.status >= 400) throw new Error(`${user} ${method} ${p} → ${res.status} ${JSON.stringify(out)}`);
  return out as any;
}
const fails = async (fn: () => Promise<any>) => {
  try {
    await fn();
    return '';
  } catch (e) {
    return (e as Error).message;
  }
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Sends a message (in a conversation, or a new one) and waits for the answer. */
async function say(user: string, prompt: string, extra: Record<string, any> = {}) {
  const c = await as(user, 'POST', '/api/chat', { prompt, ...extra });
  for (let i = 0; i < 600; i++) {
    const d = await as(user, 'GET', `/api/jobs/${c.jobId}`);
    if (['done', 'failed', 'stopped', 'waiting'].includes(d.job.status)) break;
    await sleep(30);
  }
  return { threadId: c.threadId as string, jobId: c.jobId as string };
}
const thread = (user: string, id: string) => as(user, 'GET', `/api/threads/${id}`);
const listed = async (user: string) => (await as(user, 'GET', '/api/threads?limit=80')).threads.map((t: any) => t.id) as string[];
const archived = async (user: string) => (await as(user, 'GET', '/api/threads?archived=1')).threads as any[];
let failures = 0;
function check(label: string, ok: boolean, extra?: any) {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${!ok && extra !== undefined ? '  ' + JSON.stringify(extra).slice(0, 900) : ''}`);
}

const NOURA = 'u_noura';
const ADMIN = 'u_aisha';

// 1. Titles.
const long = 'Please explain how annual leave is carried over to the next year and what happens to the days I do not use before March';
const a = await say(NOURA, long);
check('a new conversation is named by its first words, and marked as waiting for a written title', S.getThread(a.threadId)!.title_auto === 1 && S.getThread(a.threadId)!.title.endsWith('…'), S.getThread(a.threadId));
await sleep(150);
check('the built-in model writes no title: the first words stay', S.getThread(a.threadId)!.title_auto === 1);
check('a written title replaces it once, without moving the conversation in the list', (() => {
  const before = S.getThread(a.threadId)!.updated_at;
  const ok = S.setWrittenTitle(a.threadId, 'Carrying over annual leave');
  const t = S.getThread(a.threadId)!;
  return ok && t.title === 'Carrying over annual leave' && t.title_auto === 0 && t.updated_at === before && !S.setWrittenTitle(a.threadId, 'Another');
})());
const short = await say(NOURA, 'Annual leave rules');
await sleep(200);
check('a first message of a few words is already a title', S.getThread(short.threadId)!.title === 'Annual leave rules' && S.getThread(short.threadId)!.title_auto === 0, S.getThread(short.threadId));
const renamed = await say(NOURA, 'Tell me what the travel policy says about booking flights for a conference abroad');
await as(NOURA, 'PATCH', `/api/threads/${renamed.threadId}`, { title: 'My own name' });
check('a title the person typed is never replaced', S.getThread(renamed.threadId)!.title_auto === 0 && !S.setWrittenTitle(renamed.threadId, 'Written') && S.getThread(renamed.threadId)!.title === 'My own name');
check(
  'a model’s reply is cleaned into one plain line',
  cleanTitle('Title: "Carrying over leave."\nHere is why') === 'Carrying over leave' && cleanTitle('**ترحيل الإجازة السنوية**') === 'ترحيل الإجازة السنوية' && cleanTitle('Haiku 5.5: مقارنة متحفَي اللوفر وقصر الوطن') === 'مقارنة متحفَي اللوفر وقصر الوطن' && cleanTitle('Opus is great: a review') === 'Opus is great: a review' && cleanTitle('') === '' && cleanTitle('x'.repeat(120)) === '',
  [cleanTitle('Title: "Carrying over leave."\nHere is why'), cleanTitle('**ترحيل الإجازة السنوية**')],
);

// 2. Thumbs up and down.
const t1 = await thread(NOURA, a.threadId);
const ans = t1.messages.find((m: any) => m.role === 'assistant');
const ask1 = t1.messages.find((m: any) => m.role === 'user');
const down = await as(NOURA, 'POST', `/api/messages/${ans.id}/rate`, { rating: 'down', note: 'Too long, and it missed the March deadline.' });
check('a thumbs down is kept with what was wrong', down.rating?.v === 'down' && /March deadline/.test(down.rating.note) && (await thread(NOURA, a.threadId)).messages.find((m: any) => m.id === ans.id).meta.rating.v === 'down');
const up = await as(NOURA, 'POST', `/api/messages/${ans.id}/rate`, { rating: 'up', note: 'ignored' });
check('a thumbs up replaces it and carries no note', up.rating?.v === 'up' && !up.rating.note);
check('taking it back leaves nothing', (await as(NOURA, 'POST', `/api/messages/${ans.id}/rate`, { rating: null })).rating === null && !(await thread(NOURA, a.threadId)).messages.find((m: any) => m.id === ans.id).meta?.rating);
check('only answers can be rated, and only by their owner', /404/.test(await fails(() => as(NOURA, 'POST', `/api/messages/${ask1.id}/rate`, { rating: 'up' }))) && /404/.test(await fails(() => as(ADMIN, 'POST', `/api/messages/${ans.id}/rate`, { rating: 'up' }))));

// 3. Editing a sent message: it replaces what followed, and the earlier version is kept.
await say(NOURA, 'And what about sick leave?', { threadId: a.threadId });
const t2 = await thread(NOURA, a.threadId);
const second = t2.messages.filter((m: any) => m.role === 'user')[1];
check('before the edit: two questions and two answers', t2.messages.length === 4, t2.messages.length);
check('someone else cannot edit it', /belongs to someone else|404|cannot/.test(await fails(() => as(ADMIN, 'POST', '/api/chat', { prompt: 'x', threadId: a.threadId, editOf: second.id }))));
check('an answer cannot be edited', /→ 400/.test(await fails(() => as(NOURA, 'POST', '/api/chat', { prompt: 'x', threadId: a.threadId, editOf: ans.id }))));
check('a message of another conversation cannot be edited here', /→ 400/.test(await fails(() => as(NOURA, 'POST', '/api/chat', { prompt: 'x', threadId: short.threadId, editOf: second.id }))));
check('a refused edit changes nothing', (await thread(NOURA, a.threadId)).messages.length === 4);
await say(NOURA, 'And what about unpaid leave?', { threadId: a.threadId, editOf: second.id });
const t3 = await thread(NOURA, a.threadId);
const users3 = t3.messages.filter((m: any) => m.role === 'user');
check('after the edit: the first exchange, then the new question and its answer', t3.messages.length === 4 && users3[1].content === 'And what about unpaid leave?' && !t3.messages.some((m: any) => /sick leave\?/.test(m.content) && m.role === 'user'), t3.messages.map((m: any) => m.content.slice(0, 40)));
const keptId = users3[1].meta?.edited?.earlier;
const kept = keptId ? S.getThread(keptId) : undefined;
check('the edited message points at the copy that keeps the earlier version', !!kept && kept.version_of === a.threadId && kept.archived === 1 && kept.kind === 'branch', kept);
const keptView = keptId ? await thread(NOURA, keptId) : { messages: [] };
check('the copy holds the conversation as it was', keptView.messages.length === 4 && keptView.messages.some((m: any) => m.content === 'And what about sick leave?'));
check('the copy stays out of the list and is found under Archived', !(await listed(NOURA)).includes(keptId) && (await archived(NOURA)).some((t: any) => t.id === keptId && t.version === true && t.messages === 4));
// Editing the very first message leaves only the new one.
const first3 = users3[0];
await say(NOURA, 'How is annual leave carried over?', { threadId: a.threadId, editOf: first3.id });
const t4 = await thread(NOURA, a.threadId);
check('editing the first message starts the conversation again in place', t4.messages.length === 2 && t4.messages[0].content === 'How is annual leave carried over?' && t4.messages[0].seq === 1, t4.messages.map((m: any) => [m.seq, m.content.slice(0, 30)]));
check('each edit keeps its own copy', S.listVersions(a.threadId).length === 2);
{
  // A copy that is deleted takes the link to it away, not the word "Edited".
  const again = await say(NOURA, 'One more question about leave', { threadId: a.threadId });
  const before = (await thread(NOURA, a.threadId)).messages.find((m: any) => m.job_id === again.jobId && m.role === 'user');
  await say(NOURA, 'One more question about leave, reworded', { threadId: a.threadId, editOf: before.id });
  const msg = () => thread(NOURA, a.threadId).then((t: any) => t.messages.find((m: any) => m.content === 'One more question about leave, reworded'));
  const copy = (await msg()).meta.edited.earlier;
  await as(NOURA, 'DELETE', `/api/threads/${copy}`);
  check('deleting a kept copy leaves the conversation and drops the link to the copy', (await msg()).meta.edited.earlier === null && (await thread(NOURA, a.threadId)).messages.length === 4 && S.listVersions(a.threadId).length === 2);
}

// 4. Archive, find, restore.
await as(NOURA, 'PATCH', `/api/threads/${short.threadId}`, { archived: true });
check('an archived conversation leaves the list and appears under Archived', !(await listed(NOURA)).includes(short.threadId) && (await archived(NOURA)).some((t: any) => t.id === short.threadId && t.version === false));
check('nobody else sees it there', !(await archived(ADMIN)).some((t: any) => t.id === short.threadId));
await as(NOURA, 'PATCH', `/api/threads/${short.threadId}`, { archived: false });
check('restoring puts it back', (await listed(NOURA)).includes(short.threadId) && !(await archived(NOURA)).some((t: any) => t.id === short.threadId));
await as(NOURA, 'PATCH', `/api/threads/${keptId}`, { archived: false });
check('a restored earlier version becomes a conversation of its own', (await listed(NOURA)).includes(keptId) && S.getThread(keptId)!.version_of === null);

// 5. Delete, on a team installation: what was said goes, the record of work stays.
check('someone else cannot delete it', /404/.test(await fails(() => as(ADMIN, 'DELETE', `/api/threads/${a.threadId}`))));
const waiting = S.insertJob({ thread_id: a.threadId, user_id: NOURA, title: 'x', prompt: 'x', origin: 'chat', rung: 'draft' });
S.updateJob(waiting.id, { status: 'waiting' });
check('a conversation that is still working cannot be deleted', /→ 409/.test(await fails(() => as(NOURA, 'DELETE', `/api/threads/${a.threadId}`))));
const firstNow = (await thread(NOURA, a.threadId)).messages[0].id;
check('nor can a message in it be edited meanwhile', /→ 429/.test(await fails(() => as(NOURA, 'POST', '/api/chat', { prompt: 'x', threadId: a.threadId, editOf: firstNow }))));
S.updateJob(waiting.id, { status: 'stopped' });
const otherVersion = S.listVersions(a.threadId)[0].id;
const { markOutside, outsideInThread } = await import('../server/agent/outside.ts');
markOutside(S.getJob(a.jobId)!, 'team-kept.example');
const del = await as(NOURA, 'DELETE', `/api/threads/${a.threadId}`);
check('deleting removes the conversation and the copies kept from its edits', del.ok === true && !S.getThread(a.threadId) && !S.getThread(otherVersion) && /404/.test(await fails(() => thread(NOURA, a.threadId))), del);
check('a restored copy is a conversation of its own, so it stays', !!S.getThread(keptId) && (await thread(NOURA, keptId)).messages.length === 4);
check('nothing of it is left in what was said or in search', S.listMessages(a.threadId).length === 0 && !S.searchMessages(NOURA, 'unpaid leave').some((h: any) => h.thread_id === a.threadId));
check('on a team installation the record of the work stays, without the conversation', !!S.getJob(a.jobId) && S.getJob(a.jobId)!.thread_id === null && del.work === 0);
{
  const { all: rows } = await import('../server/db.ts');
  const kept = rows<any>('SELECT * FROM outside_marks WHERE job_id = ?', a.jobId);
  // The restored copy is a branch of the deleted conversation (it was kept from an edit), so it still reads
  // the conversation's marks: the id stays on them until that copy goes too.
  check('and the kept work still knows it read outside text, and so does the restored copy that branched from it', outsideInThread(null, a.jobId) && outsideInThread(keptId, null) && kept.length === 1 && kept[0].thread_id === a.threadId, kept);
}
const led = (await as(ADMIN, 'GET', '/api/ledger?limit=200')).entries || [];
const entry = led.find((e: any) => e.action === 'thread.deleted');
check('the Ledger says it happened, not what it was called', !!entry && !/annual leave|Carrying over/i.test(JSON.stringify(entry)), entry);

// 6. Delete, on a personal installation: the work and the files go too; a branch keeps what it shows.
setSetting('workspace', { kind: 'personal' });
const note = (await as(NOURA, 'POST', '/api/attachments/text', { text: 'Parking is on level 2 and the gate code changes every Monday.', name: 'parking.txt' })).attachment;
const p = await say(NOURA, 'Summarise this note about parking for me please', { attachments: [note.id] });
const side = await say(NOURA, 'A side question about this', { sideOf: p.threadId });
const stored = getAttachment(note.id)?.path;
check('the attachment is kept with the conversation', !!getAttachment(note.id) && getAttachment(note.id)!.thread_id === p.threadId);
const delP = await as(NOURA, 'DELETE', `/api/threads/${p.threadId}`);
check('deleting takes the side chats with it', !S.getThread(p.threadId) && !S.getThread(side.threadId) && delP.threads.length === 2, delP);
check('on a personal installation the work behind the answers goes too', !S.getJob(p.jobId) && !S.getJob(side.jobId) && S.listSteps(p.jobId).length === 0 && delP.work === 2, delP);
check('and so do the files attached there', !getAttachment(note.id) && delP.files === 1 && (!stored || !fs.existsSync(stored)), { stored });
// A branch made earlier keeps the answers it copied, the work behind them and the files.
const note2 = (await as(NOURA, 'POST', '/api/attachments/text', { text: 'The gym opens at 6 and closes at 22.', name: 'gym.txt' })).attachment;
const q = await say(NOURA, 'When does the gym open according to this note?', { attachments: [note2.id] });
const br = (await as(NOURA, 'POST', `/api/threads/${q.threadId}/branch`, {})).thread;
const delQ = await as(NOURA, 'DELETE', `/api/threads/${q.threadId}`);
const brView = await thread(NOURA, br.id);
check('a branch survives the deletion of the conversation it came from', brView.messages.length === 2 && brView.parent === null, brView.messages.length);
check('the branch keeps the work behind its copied answer and the file', !!S.getJob(q.jobId) && S.getJob(q.jobId)!.thread_id === null && !!getAttachment(note2.id) && delQ.files === 0 && brView.jobs.some((j: any) => j.id === q.jobId), delQ);
await as(NOURA, 'DELETE', `/api/threads/${br.id}`);
check('deleting the branch then removes the work it still showed', !S.getJob(q.jobId), S.getJob(q.jobId));

// What a deleted conversation leaves elsewhere: its notices in the bell, the marks of what its work read
// from outside and the addresses it saw go with it. Activity's lines about the work never held the words
// of the request; they show its title only while the work is still there.
{
  const { all: rows } = await import('../server/db.ts');
  const { notify } = await import('../server/notify.ts');
  const { noteAddresses } = await import('../server/agent/addresses.ts');
  const PHRASE = 'zephyrquill lantern';
  const r = await say(NOURA, `Traces check: remind me what the ${PHRASE} is for`);
  const job = S.getJob(r.jobId)!;
  notify(`user:${NOURA}`, { kind: 'question', title: `About the ${PHRASE}?`, body: 'Which one?', href: `#/chat/${r.threadId}`, data: { jobId: r.jobId } });
  notify(`user:${NOURA}`, { kind: 'job.done', title: `${job.title}: finished`, body: `The ${PHRASE} is for…`, href: `#/activity?job=${r.jobId}`, data: { jobId: r.jobId } });
  markOutside(job, 'zephyrquill.example');
  noteAddresses(job, 'See https://zephyrquill.example/lantern for more.', {});
  // A helper the work asked to read a page: no conversation of its own, its task is the request's words.
  const helper = S.insertJob({ user_id: NOURA, title: `Read about the ${PHRASE}`, prompt: `Find what the ${PHRASE} is for`, origin: 'helper', rung: job.rung, parent_job_id: r.jobId });
  S.updateJob(helper.id, { status: 'done' });
  markOutside(helper, 'zephyrquill.example');
  noteAddresses(helper, 'Found https://zephyrquill.example/lantern/history too.', {});
  const traces = (threadId: string, jobId: string) => {
    const ids = [threadId, jobId, helper.id];
    const about = (t: string) => rows<any>(`SELECT * FROM ${t} WHERE thread_id = ? OR job_id IN (?, ?)`, threadId, jobId, helper.id).length;
    return {
      bell: rows<any>('SELECT * FROM notifications').filter((n) => JSON.stringify(n).includes(PHRASE) || ids.some((x) => JSON.stringify(n).includes(x))).length,
      marks: about('outside_marks'),
      addresses: about('known_addresses'),
      work: rows<any>('SELECT * FROM jobs WHERE id IN (?, ?)', jobId, helper.id).length,
    };
  };
  check('before the delete the bell, the marks and the addresses hold it', JSON.stringify(traces(r.threadId, r.jobId)) === JSON.stringify({ bell: 2, marks: 2, addresses: 2, work: 2 }), traces(r.threadId, r.jobId));
  const lines = (await as(NOURA, 'GET', '/api/ledger?action=job.&limit=500')).entries.filter((e: any) => e.job_id === r.jobId);
  const started = lines.find((e: any) => e.action === 'job.started');
  check("Activity's job lines name the kind of work, not the request's words", lines.length >= 2 && lines.every((e: any) => !/zephyrquill|Traces check/i.test(e.summary) && !e.summary.includes(r.threadId)), lines.map((e: any) => e.summary));
  check('while the work is there, Activity shows its title beside the line', started?.job_title === job.title, started);
  await as(NOURA, 'DELETE', `/api/threads/${r.threadId}`);
  check('after the delete nothing of it is left in the bell, the marks, the addresses or the helper it asked', JSON.stringify(traces(r.threadId, r.jobId)) === JSON.stringify({ bell: 0, marks: 0, addresses: 0, work: 0 }), traces(r.threadId, r.jobId));
  const after = (await as(NOURA, 'GET', '/api/ledger?action=job.&limit=500')).entries.filter((e: any) => e.job_id === r.jobId);
  check('and the job lines stay, now with no title beside them', after.length >= 2 && after.every((e: any) => !e.job_title && !/zephyrquill/i.test(e.summary)), after);
  // A branch made from it still reads its parent's marks (a planted instruction may have come along in the
  // copied answers), so they stay until the branch goes too.
  // A side chat's marks are never read by the branch, so they go at once.
  const b = await say(NOURA, 'Traces check: read this page for me');
  markOutside(S.getJob(b.jobId)!, 'branch-parent.example');
  // Other work in the parent that the branch does not show: its mark is under the parent, so it waits too.
  const other = S.insertJob({ thread_id: b.threadId, user_id: NOURA, title: 'x', prompt: 'x', origin: 'chat', rung: 'draft' });
  S.updateJob(other.id, { status: 'stopped' });
  markOutside(other, 'other-work.example');
  const sb = await say(NOURA, 'Traces check: a side question', { sideOf: b.threadId });
  markOutside(S.getJob(sb.jobId)!, 'side-chat.example');
  noteAddresses(S.getJob(sb.jobId)!, 'See https://side-chat.example/page', {});
  const bb = (await as(NOURA, 'POST', `/api/threads/${b.threadId}/branch`, {})).thread;
  await as(NOURA, 'DELETE', `/api/threads/${b.threadId}`);
  check('a branch still knows its parent read outside text after the parent is deleted', outsideInThread(bb.id) && rows('SELECT 1 FROM outside_marks WHERE thread_id = ?', b.threadId).length === 2);
  check('but the side chat’s marks and addresses go at once', rows('SELECT 1 FROM outside_marks WHERE thread_id = ? OR job_id = ?', sb.threadId, sb.jobId).length === 0 && rows('SELECT 1 FROM known_addresses WHERE thread_id = ? OR job_id = ?', sb.threadId, sb.jobId).length === 0);
  await as(NOURA, 'DELETE', `/api/threads/${bb.id}`);
  check('once the branch is deleted too, the marks go, the other work’s too', rows('SELECT 1 FROM outside_marks WHERE thread_id = ? OR job_id IN (?, ?)', b.threadId, b.jobId, other.id).length === 0);
}

// What the list says about each chat: an answer not yet read, until the chat is opened.
{
  const { subscribe } = await import('../server/events.ts');
  const seen: string[] = [];
  const off = subscribe([`user:${NOURA}`], (ev) => ev.type === 'thread.seen' && seen.push(ev.data.id));
  const c = await say(NOURA, 'Unread check: what is two and two?');
  const unread = async () => (await as(NOURA, 'GET', '/api/threads?limit=80')).threads.find((t: any) => t.id === c.threadId)?.unread;
  // say() polls the job, not the conversation: the answer is there and has not been opened.
  check('a new answer counts as unread in the list', (await unread()) >= 1, await unread());
  await as(NOURA, 'GET', `/api/threads/${c.threadId}?peek=1`);
  check('a look that is not opening it leaves it unread', (await unread()) >= 1);
  await thread(NOURA, c.threadId);
  check('opening the chat marks it read, and the list is told', (await unread()) === 0 && seen.includes(c.threadId), { u: await unread(), seen });
  const n = seen.length;
  await thread(NOURA, c.threadId);
  check('opening it again tells nobody (nothing was unread)', seen.length === n);
  off();
}

// 7. A long conversation comes a page at a time (stage 7A): the latest part first, earlier pages that join
// it with nothing missing, and the work of the messages shown only.
{
  const c = await say(NOURA, 'Paging check: say hello.');
  // Seventy more turns, written straight to the record: paging needs no model.
  for (let i = 0; i < 70; i++) {
    S.addMessage({ threadId: c.threadId, role: 'user', content: `Question ${i}` });
    S.addMessage({ threadId: c.threadId, role: 'assistant', content: `Answer ${i}` });
  }
  const all = () => S.listMessages(c.threadId);
  const ids = (ms: any[]) => ms.map((m) => m.id).join(',');
  const first = await thread(NOURA, c.threadId);
  check('a long conversation opens on its latest page', first.more === true && first.messages.length <= 61 && first.messages.length >= 59 && first.messages.at(-1).content === 'Answer 69', { more: first.more, n: first.messages.length });
  check('a page starts with a request, never an answer', first.messages[0].role === 'user' && first.from === first.messages[0].seq, first.messages[0]);
  check('the work behind messages on an earlier page is not sent with this one', !first.jobs.some((j: any) => j.id === c.jobId), first.jobs.map((j: any) => j.id));
  check('nor is the request that opened it, except as its words', first.firstAsk === 'Paging check: say hello.', first.firstAsk);
  const earlier = await as(NOURA, 'GET', `/api/threads/${c.threadId}?before=${first.from}`);
  check('the page before joins the one shown, with nothing missing', earlier.from < first.from && ids(earlier.messages) === ids(all().filter((m) => m.seq >= earlier.from)), { from: earlier.from, n: earlier.messages.length });
  S.addMessage({ threadId: c.threadId, role: 'user', content: 'One more question' });
  const after = await as(NOURA, 'GET', `/api/threads/${c.threadId}?from=${earlier.from}`);
  check('a new message keeps everything from where the page starts', after.from === earlier.from && after.messages.at(-1).content === 'One more question' && ids(after.messages) === ids(all().filter((m) => m.seq >= earlier.from)));
  const whole = await as(NOURA, 'GET', `/api/threads/${c.threadId}?from=0&peek=1`);
  const work = whole.jobs.find((j: any) => j.id === c.jobId);
  check('from the start, the whole conversation and all its work', whole.more === false && whole.messages.length === all().length && !!work && whole.firstAsk === null, { more: whole.more, n: whole.messages.length, all: all().length });
  check('each piece of work says how many steps it took, counted without loading them', work?.steps === S.listSteps(c.jobId).filter((x) => x.kind !== 'model').length, { steps: work?.steps });
}

// 8. Questions to ask next (stage 7C) are never asked of the offline model, and nothing is kept for later.
{
  const c = await say(NOURA, 'Follow-up check: what is a permit?');
  const ans = S.recentMessages(c.threadId, 1)[0];
  const r = await as(NOURA, 'POST', `/api/messages/${ans.id}/next`, {});
  check('the offline model suggests no questions, and none are kept', ans.role === 'assistant' && r.next.length === 0 && !S.getMessage(ans.id)?.meta?.next, { r, meta: S.getMessage(ans.id)?.meta });
}

// 9. The sidebar's search finds what was said, not only titles (stage 7E): the person's own chats, with the
// passage that matched; nobody else's.
{
  const c = await say(NOURA, 'Sidebar search check: the quokkaberry harvest starts in March.');
  const r = await as(NOURA, 'GET', '/api/threads/search?q=quokkaberry');
  const hit = r.hits.find((h: any) => h.id === c.threadId);
  check('a word said in a chat finds it, with the passage around it', !!hit && /quokkaberry/i.test(hit.snippet), r.hits);
  check('the start of a word finds it too', (await as(NOURA, 'GET', '/api/threads/search?q=quokkab')).hits.some((h: any) => h.id === c.threadId));
  check("another person's search does not find it", !(await as(ADMIN, 'GET', '/api/threads/search?q=quokkaberry')).hits.some((h: any) => h.id === c.threadId));
  check('one letter searches nothing', (await as(NOURA, 'GET', '/api/threads/search?q=q')).hits.length === 0);
}

// 10. The summary of a long conversation is written in the background. If the person edits an earlier
// message meanwhile (which removes it and what follows, and new messages take their numbers), or deletes
// the conversation, the summary read messages that are gone and is not kept.
{
  const { getAdapter, registerAdapter } = await import('../server/providers/store.ts');
  const { SUMMARY_HEAD } = await import('../server/agent/prompts.ts');
  const { foldThread, threadHistory } = await import('../server/agent/upkeep.ts');
  const real = getAdapter('demo')!;
  // The summarising model waits until it is let go, so the conversation can change while it writes.
  const gate: { open?: () => void; asked: number } = { asked: 0 };
  registerAdapter({
    ...real,
    async *chat(conn, req) {
      const head = req.messages[0]?.role === 'system' ? String(req.messages[0].content) : '';
      if (head.startsWith(SUMMARY_HEAD)) {
        gate.asked++;
        await new Promise<void>((r) => (gate.open = r));
      }
      yield* real.chat(conn, req);
    },
  });
  const letGo = () => {
    const open = gate.open;
    gate.open = undefined;
    open?.();
  };
  const until = async (ok: () => boolean) => {
    for (let i = 0; i < 300 && !ok(); i++) await sleep(10);
    return ok();
  };
  // 20 messages: the first 12 are folded, the newest 8 stay whole.
  const long = (title: string) => {
    const t = S.createThread(NOURA, title);
    for (let i = 1; i <= 20; i++) S.addMessage({ threadId: t.id, role: i % 2 ? 'user' : 'assistant', content: `Fold check ${i}: ${i % 2 ? 'a question' : 'an answer'} about gate ${i}.` });
    return t.id;
  };

  const same = long('Fold check, unchanged');
  const f1 = foldThread(same, null);
  await until(() => gate.asked === 1);
  S.addMessage({ threadId: same, role: 'user', content: 'Fold check: a message after the folded part' });
  letGo();
  await f1;
  check('a summary is kept when the messages it read are still there', S.getThreadSummary(same)?.upto_seq === 12, S.getThreadSummary(same));

  const edited = long('Fold check, edited');
  const f2 = foldThread(edited, null);
  const waited = await until(() => gate.asked === 2);
  // An edit of message 3 ends, through keepVersion, in this same cut: messages 3 and later go.
  S.cutMessages(edited, 3);
  S.addMessage({ threadId: edited, role: 'user', content: 'Fold check: the edited question' });
  S.addMessage({ threadId: edited, role: 'assistant', content: 'Fold check: the answer to the edited question' });
  letGo();
  await f2;
  const sent = threadHistory(edited, '').msgs.map((m) => String(m.content));
  // The number of an original message, or 0 for the two new ones.
  const num = (c: string) => Number(/Fold check (\d+):/.exec(c)?.[1] ?? 0);
  check('a summary of messages that an edit removed is not kept', waited && !S.getThreadSummary(edited), S.getThreadSummary(edited));
  check(
    'the next request is shown the messages before the edit, the edited question, and nothing the edit removed',
    sent.some((c) => num(c) === 1) && sent.some((c) => num(c) === 2) && sent.some((c) => /the edited question/.test(c)) && !sent.some((c) => num(c) >= 3),
    sent,
  );

  const gone = long('Fold check, deleted');
  const f3 = foldThread(gone, null);
  const waited3 = await until(() => gate.asked === 3);
  S.deleteThread(gone, false);
  letGo();
  await f3;
  check('a conversation deleted while its summary was written leaves no summary behind', waited3 && !S.getThreadSummary(gone), S.getThreadSummary(gone));
  registerAdapter(real);
}

console.log(failures ? `\n${failures} FAILED` : '\nAll conversation checks passed.');
process.exit(failures ? 1 : 0);
