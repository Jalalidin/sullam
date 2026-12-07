// Each agent's own conversation (server/resident/agent-chat.ts): made with a greeting, worked on as that
// agent, kept out of the chat history, and the place its own runs show up (live, then the report; a
// check that found nothing leaves no trace). Uses a scripted model, so nothing leaves this computer.
// Usage: SULLAM_DEMO_FAST=1 node --import tsx scripts/agent-chat-check.mts
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.SULLAM_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'sullam-agent-chat-data-'));
process.env.SULLAM_PACK_DIR ??= 'packs/demo-municipal';
process.env.SULLAM_DEMO_FAST ??= '1';
process.env.SULLAM_WATCHDOG_MS = '3600000';
process.env.SULLAM_WATCH_TICK_MS = '3600000';
process.env.SULLAM_TELEGRAM_POLL_SECONDS = '0';
process.env.SULLAM_REMIND_TICK_MS = '3600000';

const { boot } = await import('../server/boot.ts');
const app = await boot({ quiet: true });
const { getAdapter, registerAdapter, saveAlias } = await import('../server/providers/store.ts');
const { BUILTIN_CONNECTION } = await import('../server/providers/service.ts');
const A = await import('../server/agent/store.ts');
const R = await import('../server/resident/store.ts');
const { setSetting } = await import('../server/db.ts');
const { scheduled } = await import('../server/resident/router.ts');

let failures = 0;
function check(label: string, ok: boolean, extra?: any) {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${!ok && extra !== undefined ? '  ' + JSON.stringify(extra).slice(0, 900) : ''}`);
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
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
const OTHER = 'u_sara';
async function until<T>(fn: () => T | undefined | null | false, what: string, ms = 15000): Promise<T> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = fn();
    if (v) return v;
    await sleep(20);
  }
  throw new Error(`Timed out waiting for ${what}`);
}
const ended = (id: string) => until(() => (['done', 'quiet', 'failed', 'stopped', 'skipped'].includes(R.getTicket(id)?.status || '') ? R.getTicket(id) : null), `ticket ${id} to end`);
const jobEnded = (id: string) => until(() => (['done', 'failed', 'stopped'].includes(A.getJob(id)?.status || '') ? A.getJob(id) : null), `job ${id} to end`);

// ---- a scripted model: [T:…] in what the person or the run asked picks the reply --------------------------
const real = getAdapter('demo')!;
const txt = (m: any) => (typeof m?.content === 'string' ? m.content : Array.isArray(m?.content) ? m.content.map((p: any) => p.text || '').join('') : '');
const seen: { tag: string; system: string; messages: { role: string; text: string }[]; model: string; tools: string[] }[] = [];
let hold: Promise<void> | null = null;
registerAdapter({
  ...real,
  async *chat(conn, req) {
    let tag = '';
    for (let i = req.messages.length - 1; i >= 0 && !tag; i--) if (req.messages[i].role === 'user') tag = txt(req.messages[i]).match(/\[T:(\w+)\]/)?.[1] || '';
    if (!tag || !req.tools?.length) return yield* real.chat(conn, req);
    seen.push({ tag, system: req.messages.filter((m: any) => m.role === 'system').map(txt).join('\n'), messages: req.messages.filter((m: any) => m.role !== 'system').map((m: any) => ({ role: m.role, text: txt(m) })), model: String((req as any).model || ''), tools: (req.tools || []).map((t: any) => String(t.name)) });
    if (tag === 'slow' && hold) await hold;
    if (tag === 'fail') throw Object.assign(new Error('The stall sheet could not be opened'), { status: 400 });
    const text = tag === 'quiet' ? 'Nothing to report.' : tag === 'talk' ? 'Signed, SK-77.' : 'Three stalls are booked and two are paid.';
    yield { type: 'text', delta: text };
    yield { type: 'usage', inputTokens: 100, outputTokens: 12 };
    yield { type: 'done', stopReason: 'stop' };
  },
});
await raw(ME, 'PATCH', '/api/resident/prefs', { quiet: { on: false }, dailyCap: 50 });

// 1. The first agent's conversation: made when it is first opened, with a greeting, and only once.
const roster = (await raw(ME, 'GET', '/api/resident/agents')).body.agents;
const first = roster[0];
const c1 = await raw(ME, 'GET', `/api/resident/agents/${first.id}/chat`);
const c2 = await raw(ME, 'GET', `/api/resident/agents/${first.id}/chat`);
const home = A.getThread(c1.body.threadId);
const hello = A.listMessages(c1.body.threadId);
check('the first agent gets its own conversation, made once', c1.status === 200 && !!home && home.kind === 'agent_chat' && c2.body.threadId === c1.body.threadId && c1.body.agent.threadId === c1.body.threadId, c1.body);
check('it opens with the agent’s greeting', hello.length === 1 && hello[0].role === 'assistant' && (hello[0].meta as any)?.greeting === true && /What should I start with\?|بماذا أبدأ؟/.test(hello[0].content), hello);
const theirs = await raw(OTHER, 'GET', `/api/resident/agents/${first.id}/chat`);
check("another person cannot open someone's agent", theirs.status === 404, theirs);

// 2. A new agent: its picture is kept, its conversation and greeting are there at once.
setSetting('models_policy', { userPicker: true });
saveAlias({ id: 'al_test_second', name: 'Second model', purpose: 'agent', connectionId: BUILTIN_CONNECTION, model: 'sullam-demo', maxClass: 'secret', isDefault: false });
const badPic = await raw(ME, 'POST', '/api/resident/agents', { name: 'Stall keeper', pic: 'Pebble Moss' });
check('a picture must be one of the pictures', badPic.status === 400, badPic);
const made = await raw(ME, 'POST', '/api/resident/agents', { name: 'Stall keeper', purpose: 'Keeps the stall bookings for the book fair', instructions: 'Always end with: Signed, SK-77.', pic: 'pebble:moss', aliasId: 'al_test_second' });
const sk = made.body.agent;
const skHello = sk?.threadId ? A.listMessages(sk.threadId) : [];
check('a new agent keeps its picture and has its conversation from the start', made.status === 200 && sk.pic === 'pebble:moss' && !!sk.threadId && A.getThread(sk.threadId)?.kind === 'agent_chat', made.body);
check('its greeting says who it is and what it is for', skHello.length === 1 && /Stall keeper/.test(skHello[0].content) && /stall bookings/.test(skHello[0].content) && /(My job|عملي):/.test(skHello[0].content), skHello);
check('a new greeting counts as unread', sk.unread === 1 && sk.live === false, sk);
const hist = (await raw(ME, 'GET', '/api/threads')).body;
const listed = [...(hist.threads || []), ...(hist.pinned || [])].map((t: any) => t.id);
check('agents’ conversations stay out of the chat history', !listed.includes(sk.threadId) && !listed.includes(c1.body.threadId), listed);
const del = await raw(ME, 'DELETE', `/api/threads/${sk.threadId}`);
check('an agent’s conversation cannot be deleted from the chat list', del.status === 400, del);

// 3. Talking to it: the message is worked on as that agent, on its model; the greeting is not history.
const said = await raw(ME, 'POST', '/api/chat', { threadId: sk.threadId, prompt: 'How many stalls are booked? [T:talk]' });
const job = await jobEnded(said.body.jobId);
const talk = seen.find((s) => s.tag === 'talk');
check('a message in its conversation runs as that agent', said.status === 200 && said.body.threadId === sk.threadId && job.mandate?.agent?.id === sk.id && job.alias?.id === 'al_test_second', { status: said.status, mandate: job.mandate, alias: job.alias });
check('the agent’s instructions reach the model', !!talk && /SK-77/.test(talk.system), talk?.system.slice(0, 300));
check('its greeting is not resent as part of the conversation', !!talk && !talk.messages.some((m) => /start with|بماذا أبدأ/.test(m.text)), talk?.messages);
const opened = await raw(ME, 'GET', `/api/threads/${sk.threadId}`);
check('the answer is in its conversation', opened.body.messages.some((m: any) => m.role === 'assistant' && /SK-77/.test(m.content)), opened.body.messages);

// 4. Work it does on its own shows in its conversation: live while it works, then the report.
let release!: () => void;
hold = new Promise<void>((r) => (release = r));
const handed = await raw(ME, 'POST', '/api/resident/tickets', { brief: 'Count the stall bookings [T:slow]', title: 'Count the bookings', agentId: sk.id });
const tk = handed.body.ticket;
const live = await until(() => {
  const t = R.getTicket(tk.id);
  return t?.job_id ? A.listMessages(sk.threadId).find((m) => m.job_id === t.job_id) : undefined;
}, 'the run in its conversation');
const during = await raw(ME, 'GET', `/api/threads/${sk.threadId}`);
const rosterNow = (await raw(ME, 'GET', '/api/resident/agents')).body.agents.find((a: any) => a.id === sk.id);
check('a run shows in the agent’s conversation while it works', live.role === 'assistant' && live.content === '' && (live.meta as any)?.run?.ticket === tk.id && during.body.jobs.some((j: any) => j.id === live.job_id), { live, jobs: during.body.jobs.map((j: any) => j.id) });
check('the agent shows as working', rosterNow?.live === true, rosterNow);
release();
const done = await ended(tk.id);
const after = A.getMessage(live.id)!;
check('when it ends, the same message holds the report', done.status === 'done' && /Three stalls are booked/.test(after.content) && (after.meta as any)?.run?.status === 'done' && (after.meta as any)?.run?.thread === done.thread_id, { status: done.status, after });
check('its own work still has a conversation of its own', !!done.thread_id && done.thread_id !== sk.threadId && A.getThread(done.thread_id)?.kind === 'agent', done.thread_id);

// 5. The next message there can build on the report: it is shown to the model as background.
const next = await raw(ME, 'POST', '/api/chat', { threadId: sk.threadId, prompt: 'And how many are unpaid? [T:talk]' });
await jobEnded(next.body.jobId);
const talk2 = seen.filter((s) => s.tag === 'talk').at(-1)!;
const at = talk2.messages.findIndex((m) => /Three stalls are booked/.test(m.text));
check('a report is resent as background, after a line that says so', at > 0 && talk2.messages[at].role === 'assistant' && talk2.messages[at - 1].role === 'user' && /Background, not a new request/.test(talk2.messages[at - 1].text), talk2.messages);

// 6. A check that found nothing leaves no trace in its conversation.
const before = A.listMessages(sk.threadId).length;
const g = await raw(ME, 'POST', '/api/resident/goals', { title: 'New sign-ups', brief: 'Look for new sign-ups [T:quiet]', when: { kind: 'manual' }, quiet: true, agentId: sk.id });
// On its clock (not "Run now", which always reports), a quiet goal says nothing when nothing is new.
const r: any = scheduled(R.getGoal(g.body.goal.id)!);
const q = await ended(r.ticket.id);
check('a quiet check that found nothing adds nothing', q.status === 'quiet' && A.listMessages(sk.threadId).length === before, { status: q.status, n: A.listMessages(sk.threadId).length, before });
const loud = await raw(ME, 'POST', '/api/resident/goals', { title: 'Payments', brief: 'Check the payments [T:slow]', when: { kind: 'manual' }, quiet: true, agentId: sk.id });
hold = new Promise<void>((r) => (release = r));
const lr: any = scheduled(R.getGoal(loud.body.goal.id)!);
await until(() => seen.filter((x) => x.tag === 'slow').length === 2, 'the quiet run to reach the model');
const shows = A.listMessages(sk.threadId).some((m) => m.job_id === R.getTicket(lr.ticket.id)?.job_id && m.content === '');
release();
const lt = await ended(lr.ticket.id);
check('a quiet goal shows while it looks, so a question it asks is answered there, and reports what it found', shows && lt.status === 'done' && A.listMessages(sk.threadId).some((m) => m.job_id === lt.job_id && /Three stalls/.test(m.content) && (m.meta as any)?.run?.status === 'done'), { shows, status: lt.status });

// 7. Work that did not finish offers to try again or set it aside, there in the conversation, until one is chosen.
const bad = await raw(ME, 'POST', '/api/resident/tickets', { brief: 'Open the stall sheet [T:fail]', title: 'Open the sheet', agentId: sk.id });
const bt = await ended(bad.body.ticket.id);
const failedMsg = A.listMessages(sk.threadId).find((m) => m.job_id === bt.job_id);
const aside = await raw(ME, 'POST', `/api/resident/tickets/${bt.id}/settle`, {});
const asideMsg = failedMsg && A.getMessage(failedMsg.id);
check('a run that failed says so in the conversation, and set aside it stops asking', bt.status === 'failed' && (failedMsg?.meta as any)?.run?.status === 'failed' && !(failedMsg?.meta as any)?.run?.settled && aside.status === 200 && (asideMsg?.meta as any)?.run?.settled === true, { status: bt.status, failedMsg, asideMsg });

// 8. Renamed, pinned and seen.
const ren = await raw(ME, 'PATCH', `/api/resident/agents/${sk.id}`, { name: 'Stall desk', pinned: true });
check('a new name is the conversation’s title too', ren.status === 200 && A.getThread(sk.threadId)?.title === 'Stall desk' && ren.body.agent.pinned === true, ren.body);
const unread = (await raw(ME, 'GET', '/api/resident/agents')).body.agents.find((a: any) => a.id === sk.id).unread;
await raw(ME, 'GET', `/api/threads/${sk.threadId}`);
const read = (await raw(ME, 'GET', '/api/resident/agents')).body.agents.find((a: any) => a.id === sk.id).unread;
check('its new messages count as unread until it is opened', unread > 0 && read === 0, { unread, read });

// 9. The desktop app's Chat tab: answers only, with Sullam's own reading tools and nothing on the Mac.
const MAC_SIDE = ['read_file', 'write_file', 'list_folder', 'run_command', 'run_code', 'mac_open', 'calendar_events', 'screen_read', 'browser_open', 'mail_send', 'create_agent', 'schedule_task', 'remember'];
const asked = await raw(ME, 'POST', '/api/chat', { prompt: 'What does the policy say about renewal fees? [T:chat]', rung: 'watch', chatOnly: true, task: true });
const cj = await jobEnded(asked.body.jobId);
const offered = seen.find((s) => s.tag === 'chat')?.tools || [];
const allowed: string[] = cj.mandate?.tools || [];
check('a message from the Chat tab answers only and is not a background task', asked.status === 200 && cj.mandate?.rung === 'watch' && cj.mandate?.chatOnly === true && !cj.mandate?.atMac && !A.getThread(asked.body.threadId)?.kind?.includes('task'), { status: asked.status, mandate: cj.mandate, kind: A.getThread(asked.body.threadId)?.kind });
check('it may read the Library, its chats and the web', ['search_knowledge', 'search_chats', 'web_search'].every((n) => allowed.includes(n)), allowed);
check('nothing on the Mac, and nothing that changes anything, is allowed or offered to the model', !MAC_SIDE.some((n) => allowed.includes(n) || offered.includes(n)) && offered.length > 0 && offered.every((n) => allowed.includes(n) || ['update_plan', 'ask_person', 'load_skill', 'read_skill_file'].includes(n)), { allowed, offered });
const plain = await raw(ME, 'POST', '/api/chat', { prompt: 'And the late fee? [T:plain]' });
const pj = await jobEnded(plain.body.jobId);
check('a message from anywhere else keeps the full set of tools', plain.status === 200 && !pj.mandate?.chatOnly && !pj.mandate?.tools, pj.mandate);

console.log(failures ? `\n${failures} failed` : '\nAll agent conversation checks passed');
process.exit(failures ? 1 : 0);
