// One person's things stay theirs, on every route that takes an id. Sara (A) gets one of nearly everything
// that has an id: a conversation with its job, step, approval, question and waiting message, an attachment,
// a meeting, a project, a skill and a proposed one, memory notes and a memory review, a record with a file
// and a draft letter, a desk review and lesson, a finding, a library gap, a workflow and its run, goals,
// tickets, reminders and long work, a mail account, a phone, a shared folder, personal AI accounts, an API
// token and chats brought in from another assistant. Then the check reads the app's own route table (Hono's app.routes), and calls every route with a
// path parameter as Noura (B) with A's ids. B must never get a 2xx or see A's words: a refusal (403 or 404)
// or a bad request (400) passes; a 2xx fails, unless the rule below says why that answer is B's own; a 5xx
// or no answer fails too, since the rule was then never reached.
//
// Every route with a parameter needs a rule in PROBES (the ids to use) or SHARED (why it is not anyone's own,
// with the reason). A new route that neither covers fails here, so the next route cannot be forgotten. A rule
// covers its own path and, unless it says exact, every route under it, so a new route in an area already
// listed is called with that area's ids; a new parameter name fails until it is given a value. A rule that
// no route matches fails too, so the list does not go stale.
//
// B is an officer on another desk with more clearance than A, so a refusal is about whose it is, not about
// clearance. Before B tries anything, A opens a few of A's own things, so a refusal means something.
// Usage: SULLAM_DEMO_FAST=1 node --import tsx scripts/route-access-check.mts
import fs from 'node:fs';
import path from 'node:path';
import { bootKit } from './kit.mts';

const k = await bootKit();
const { app, check, as, chat, login } = k;
const { run, uid, now } = await import('../server/db.ts');
const { config } = await import('../server/config.ts');
const { getUserById, newApiToken } = await import('../server/auth.ts');
const S = await import('../server/agent/store.ts');
const { enqueue } = await import('../server/agent/queue.ts');
const { propose } = await import('../server/skills/learn.ts');
const Mem = await import('../server/memory/store.ts');
const { addGrant } = await import('../server/folders/store.ts');
const { saveAccount } = await import('../server/mail/imap.ts');
const { saveConnection, saveAlias } = await import('../server/providers/store.ts');
const { startSignIn } = await import('../server/accounts/chatgpt.ts');
const { createRecord } = await import('../server/records.ts');
const { insertOutbox, saveFile } = await import('../server/modules/store.ts');
const Desk = await import('../server/desks/store.ts');
const Pro = await import('../server/proactive/store.ts');
const { addGap } = await import('../server/kb/gaps.ts');
const { docs, userMaySee } = await import('../server/kb/store.ts');
const Rt = await import('../server/routines/store.ts');
const Res = await import('../server/resident/store.ts');
const { defaultAgent, addEntry } = await import('../server/resident/agents.ts');
const { insertNotice, insertReminder } = await import('../server/resident/notices.ts');
const { insertLong, setLong } = await import('../server/resident/long-store.ts');
const { insertRun, listImports } = await import('../server/imports/store.ts');
const { upsertReview } = await import('../server/reviews/store.ts');
const { importChats, parseExport } = await import('../server/agent/chat-import.ts');
const { openIncident } = await import('../server/admin/incidents.ts');
const { startKept, stopKept, keptFor } = await import('../server/mac/running.ts');

const A = 'u_sara'; // officer, Citizen Inquiries desk, clearance internal
const B = 'u_noura'; // officer, Licensing desk, clearance confidential
// In everything of A's that has words. No answer to B may hold it, whatever its status.
const MARK = 'quokka-lantern';
const userA = getUserById(A)!;
const userB = getUserById(B)!;

// ---- A's things -----------------------------------------------------------------------------------------
const a: Record<string, string> = {};
const b: Record<string, string> = {};

// A conversation, its job and answer; then a step with an approval and a question waiting, a message waiting
// to be sent, and a refusal by the second check that could be overruled.
const talk = await chat(A, `Hello, this note is about ${MARK}.`);
a.thread = talk.threadId;
a.job = talk.jobId;
a.answer = S.listMessages(a.thread).find((m: any) => m.role === 'assistant')!.id;
const step = S.insertStep({ jobId: a.job, kind: 'tool', title: `Send the letter about ${MARK}`, status: 'waiting' });
a.approval = S.insertApproval({ job_id: a.job, step_id: step.id, tool: 'send_reply', args: { text: MARK }, preview: `Send ${MARK}`, risk: 'external', reason: MARK, assignee: `user:${A}`, desk_id: null, draft: null } as any).id;
a.question = S.insertQuestion({ jobId: a.job, stepId: step.id, question: `Which ${MARK}?`, options: [{ id: 'one', label: 'The first' }] }).id;
a.queued = enqueue(a.thread, A, 'after', { prompt: `Later: ${MARK}` } as any).id;
a.actionReview = uid('arv_');
run(
  'INSERT INTO action_reviews (id, job_id, step_id, user_id, tool, preview, args_json, why, risk, authorised, decision, reason, model, ms, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
  a.actionReview, a.job, step.id, A, 'send_reply', `Send ${MARK}`, '{}', MARK, 'external', 0, 'deny', MARK, 'demo', 1, now(),
);

// A live connection (the event stream) and a preference.
const stream = new AbortController();
const events = await app.fetch(new Request('http://x/api/events', { headers: { cookie: await login(A) }, signal: stream.signal }));
const reader = events.body!.getReader();
let said = '';
let reading: ReturnType<typeof reader.read> | null = null;
for (const until = Date.now() + 10_000; !/event: ready\ndata: .*\n/.test(said) && Date.now() < until; ) {
  reading ||= reader.read(); // one read at a time, so no piece is lost to a read that came back late
  const r = await Promise.race([reading, new Promise<null>((ok) => setTimeout(() => ok(null), 200).unref())]);
  if (!r) continue;
  reading = null;
  if (r.done) break;
  said += new TextDecoder().decode(r.value);
}
a.stream = JSON.parse(said.match(/event: ready\ndata: (.*)\n/)?.[1] || '{}').id || 'ev_none';
await as(A, 'PATCH', '/api/me/prefs', { lastNote: MARK });

// Through the API, as A would.
a.attachment = (await as(A, 'POST', '/api/attachments/text', { text: `Pasted note: ${MARK}`, name: `${MARK}.txt` })).attachment.id;
a.meeting = (await as(A, 'POST', '/api/meetings', { consent: true, title: `Planning ${MARK}` })).meeting.id;
a.line = (await as(A, 'POST', `/api/meetings/${a.meeting}/lines`, { text: `We agreed on ${MARK}.` })).line.id;
a.project = (await as(A, 'POST', '/api/projects', { name: `Project ${MARK}` })).project.id;
a.skill = (await as(A, 'POST', '/api/skills', { slug: 'sara-notes', name: { en: `Notes ${MARK}`, ar: `ملاحظات ${MARK}` }, instructions: `Write the note about ${MARK} in three lines.` })).skill.id;

// Straight into the stores: things the agent or a background job makes.
const proposal: any = propose(userA, { slug: 'sara-weekly', title: `Weekly ${MARK}`, reason: `Asked for ${MARK} every week`, instructions: `Every week, gather the open items about ${MARK}, list them with their owners and dates, and draft a short summary.` }, 'tool', null);
a.proposal = proposal.id || 'no-proposal';
const older = Mem.insertNote({ userId: A, text: `Prefers ${MARK} in the morning`, source: 'person' }) as any;
a.note = (Mem.insertNote({ userId: A, text: `Prefers ${MARK} after lunch`, source: 'person', replaces: older.id }) as any).id;
a.pendingNote = (Mem.insertNote({ userId: A, text: `Maybe likes ${MARK}`, source: 'agent', pending: true }) as any).id;
a.dream = Mem.insertDream(A, 'manual', `Tidy ${MARK}`).id;
Mem.updateDream(a.dream, { status: 'review', changes: [] });
a.folder = addGrant(A, k.dir, `Folder ${MARK}`).id;
a.mail = uid('mail_');
saveAccount({ id: a.mail, owner: A, kind: 'other', name: `Mail ${MARK}`, address: 'sara@example.com', imap_host: 'imap.example.com', imap_port: 993, smtp_host: 'smtp.example.com', smtp_port: 465, smtp_secure: 1, username: 'sara', password_sealed: 'sealed', created_at: now() } as any);
a.device = uid('dev_');
run('INSERT INTO phone_devices (id, user_id, name, kind, secret_hash, created_at) VALUES (?,?,?,?,?,?)', a.device, A, `Phone ${MARK}`, 'phone', 'not-a-real-hash', now());
a.conn = saveConnection({ kind: 'openai', name: `Mine ${MARK}`, owner: A, residency: 'global-cloud', maxClass: 'internal', enabled: false, apiKey: 'made-up-key-12345678' } as any).id;
a.alias = saveAlias({ name: `Mine ${MARK}`, purpose: 'agent', connectionId: a.conn, model: 'gpt-made-up', owner: A } as any).id;
a.chatgpt = saveConnection({ kind: 'chatgpt-plan', name: `ChatGPT ${MARK}`, owner: A, residency: 'global-cloud', maxClass: 'internal', enabled: false } as any).id;
try {
  a.attempt = startSignIn(A, null).state; // a ChatGPT sign-in A started
} catch {
  a.attempt = 'no-attempt'; // the check's computer may not reach OpenAI; B's answer is the same either way
}
a.token = newApiToken(A, `Token ${MARK}`, ['mcp']).id;
const shot = 'a1b2c3d4e5f6a7b8c9d0e1f2';
fs.mkdirSync(path.join(config.dataDir, 'browser-shots'), { recursive: true });
fs.writeFileSync(path.join(config.dataDir, 'browser-shots', `${shot}.jpg`), MARK);
fs.writeFileSync(path.join(config.dataDir, 'browser-shots', `${shot}.owner`), A);
a.shot = shot;

// A record only A may open (its own ACL), a file A uploaded, and a draft letter on the record.
a.file = saveFile(`${MARK}.txt`, 'text/plain', new TextEncoder().encode(MARK), A).id;
a.record = createRecord({ module: 'inquiries', entity: 'inquiry', data: { ref: 'INQ-CHECK-0001', subject: `About ${MARK}` }, acl: [`user:${A}`] }, { by: A, silent: true } as any).id; // silent: no workflow or watcher starts on it
a.outbox = insertOutbox({ record_id: a.record, module: 'inquiries', tool: 'send_reply', kind: 'email', to_addr: 'citizen@example.com', subject: `Re: ${MARK}`, body: MARK, body_ar: null, status: 'draft', by: A, by_type: 'user', run_id: null, job_id: null } as any).id;

// An app with an overview only A may see (its list has A alone on it), so the overview route meets its own rule
// (#570): the demo pack has no overview, and a route answering "no such overview" to anyone proves nothing.
const { upsertModule } = await import('../server/modules/registry.ts');
const tallyAt = (en: string, ar: string) => ({ en, ar });
upsertModule(
  {
    id: 'kept_tallies',
    version: '1.0.0',
    name: tallyAt('Kept tallies', 'إحصاءات محفوظة'),
    icon: 'chart',
    entities: [
      {
        id: 'tally',
        label: tallyAt('Tally', 'إحصاء'),
        plural: tallyAt('Tallies', 'إحصاءات'),
        titleField: 'title',
        acl: [`user:${A}`],
        fields: [{ id: 'title', type: 'text', label: tallyAt('Title', 'العنوان') }],
        views: [{ id: 'overview', type: 'dashboard', label: tallyAt('Overview', 'نظرة عامة'), cards: [{ id: 'all', label: tallyAt('All', 'الكل'), agg: 'count' }] }],
      },
    ],
  },
  'builder',
  { installed: true, by: 'u_aisha' },
);
createRecord({ module: 'kept_tallies', entity: 'tally', data: { title: MARK } }, { by: A, silent: true } as any);

// A's desk (Citizen Inquiries): a draft assigned to A, a lesson, a finding, a library gap.
a.desk = 'inquiries';
a.task = 'draft-replies';
a.review = Desk.insertReview({ desk_id: a.desk, task_id: a.task, kind: 'reply', assignee: `user:${A}`, letter_en: `Dear citizen, ${MARK}`, ref: 'INQ-CHECK-0001', record_id: a.record }).id;
a.lesson = Desk.insertLesson({ desk_id: a.desk, task_id: a.task, key: 'check-lesson', text: { en: `Mention ${MARK}`, ar: `اذكر ${MARK}` }, status: 'approving' }).id;
const finding = { id: 'new-inquiries', desk: a.desk, kind: 'rule', mode: 'notify' } as any;
a.finding = Pro.insertFinding(finding, { fingerprint: MARK, subject: a.record, title: { en: `Look at ${MARK}`, ar: MARK }, why: { en: MARK, ar: MARK }, evidence: [], severity: 'normal', audience: [A], recordId: a.record, confidence: 1 }, 'noticed', null).id;
a.grant = Pro.insertGrant('new-inquiries', A, 'draft', A).id;
a.gap = String(addGap({ question: `Where is the policy on ${MARK}?`, userId: A, deskId: a.desk }));

// A's own workflow (no desk) and a dry run of it; an import preview A made.
a.routine = Rt.insertRoutine({ id: uid('rt_'), name: { en: `Workflow ${MARK}`, ar: MARK }, desk_id: null, owner: A, status: 'draft', trigger: { type: 'manual' }, check: [], steps: [], faces: [], source: 'user', published_by: null, published_at: null } as any).id;
a.run = Rt.createRun({ routine: Rt.getRoutine(a.routine)!, trigger: { type: 'manual' }, recordId: null, mode: 'dry', depth: 0, actor: A }).id;
// An incident that names A's words (#287): only administrators and security administrators handle one, auditors read it.
// The second person must be able to read incidents: u_omar is the sample pack's auditor.
a.incident = openIncident(getUserById('u_aisha')!, { title: `Leak about ${MARK}`, kind: 'personal_data', awareAt: new Date().toISOString(), regime: { id: 'sa_pdpl' }, owner: 'u_aisha', second: 'u_omar' }).id;
a.importRun = insertRun({ import_id: listImports()[0]?.id || 'none', file_name: `${MARK}.csv`, file_id: null, by: A, lines: [], counts: {} });
// Chats A brought in from another assistant's export (Settings → General → Bring your chats).
a.chatImport = (await importChats(userA, parseExport([{ uuid: 'route-access-check', name: `Chat ${MARK}`, chat_messages: [{ sender: 'human', text: MARK }] }]), 'internal')).import?.id || 'no-chat-import';

// The assistant's side: goal, ticket (set aside, so nothing runs it), journal, notice, reminder, long work.
a.agent = defaultAgent(A).id;
const goal = Res.insertGoal({ userId: A, title: `Goal ${MARK}`, brief: MARK, when: { kind: 'manual' } as any });
a.goal = goal.id;
const mandate = { v: 1, goal: MARK, title: `Ticket ${MARK}`, why: MARK, rung: 'draft', tools: null, maxMinutes: 5, quiet: true, source: { kind: 'manual' } } as any;
a.ticket = Res.insertTicket({ userId: A, source: 'manual', mandate }).id;
Res.setTicket(a.ticket, { status: 'failed', ended_at: now() });
a.entry = addEntry({ userId: A, agentId: a.agent, kind: 'open', text: `Open: ${MARK}` }).id;
a.notice = insertNotice({ userId: A, threadId: a.thread, jobId: a.job, kind: 'event', title: `Event ${MARK}`, detail: {}, source: 'chat' } as any).id;
a.reminder = insertReminder({ userId: A, text: `Remember ${MARK}`, dueAt: new Date(Date.now() + 86_400_000).toISOString(), source: 'manual' } as any).id;
// A rule of A's for what reaches them (round 19), in A's words.
a.rule = (await import('../server/resident/attention-rules.ts')).addRule({ userId: A, text: `Tell me about ${MARK}`, effect: 'loud' }).id;
// Something Sullam told A, for Useful / Not useful (round 19).
a.told = (await import('../server/notify.ts')).notify(`user:${A}`, { kind: 'agent.report', title: `Told ${MARK}`, push: false, data: { events: 1 } })[0].id;
a.long = insertLong({ userId: A, agentId: null, title: `Long ${MARK}`, brief: MARK, hours: 2 }).id;
setLong(a.long, { status: 'asking', asked_at: now() });
// A command A's work keeps running (stage 17). It runs in macOS's own box, so only a Mac has a real one;
// elsewhere the route is tried with the id a first command would have.
const keptDir = fs.mkdtempSync(path.join(config.dataDir, 'kept-'));
const keptOfA =
  process.platform === 'darwin'
    ? startKept({ userId: A, threadId: a.thread, jobId: a.job, command: 'sleep 300', cwd: keptDir, shown: 'a scratch folder', env: { PATH: '/usr/bin:/bin' }, profile: '(version 1)\n(allow default)\n', tmp: fs.mkdtempSync(path.join(keptDir, 'tmp-')) })
    : null;
a.kept = keptOfA?.id || 'c1';

// Ids that are not A's but that the routes need: a library document B may not open, one B may, and a
// document check for inquiries (the sample organisation has none), so the check reaches A's record.
const allDocs = [...docs().values()];
a.hiddenDoc = allDocs.find((d) => !userMaySee(userB, d))?.id || 'no-hidden-doc';
b.openDoc = allDocs.find((d) => userMaySee(userB, d))?.id || 'no-open-doc';
a.docCheck = upsertReview({ id: 'check-inquiry-papers', name: 'Inquiry papers', parent: 'inquiries.inquiry', creates: { entity: 'inquiries.inquiry' } }).id;

// B's own conversation, project, meeting and record: B's own outer object with A's inner one must fail too.
b.thread = (await chat(B, 'Hello from the licensing desk.')).threadId;
b.project = (await as(B, 'POST', '/api/projects', { name: 'Licensing notes' })).project.id;
b.meeting = (await as(B, 'POST', '/api/meetings', { consent: true, title: 'Licensing sync' })).meeting.id;
b.record = createRecord({ module: 'inquiries', entity: 'inquiry', data: { ref: 'INQ-CHECK-0002', subject: 'Licensing question' }, acl: [`user:${B}`] }, { by: B, silent: true } as any).id;

check("A's things are all there to try", [a.stream, a.proposal, a.hiddenDoc, a.chatImport].every((x) => !/^(ev_none|no-)/.test(x)), { stream: a.stream, proposal: a.proposal, hiddenDoc: a.hiddenDoc, chatImport: a.chatImport });

// ---- the rules ------------------------------------------------------------------------------------------
interface Reply {
  status: number;
  text: string;
  type: string;
  body: any;
}
interface Probe {
  /** A route path as Hono lists it (/api/threads/:id), or a part of one (/api/models/draft). */
  path: string;
  /** Only this path, not the routes under it. */
  exact?: boolean;
  methods?: string[];
  /** Whose it is, in plain words. */
  what: string;
  ids: Record<string, string>;
  /** More tries: B's own outer object with A's inner one. */
  also?: { what: string; ids: Record<string, string> }[];
  /** JSON sent with a write (default {}), when the route reads its body before it checks whose it is. */
  body?: (route: string) => any;
  /** Sent as a form instead of JSON. */
  form?: Record<string, string>;
  query?: string;
  /** A 2xx that is B's own, and how to tell. */
  okIf?: { why: string; test: (r: Reply) => boolean };
  /**
   * A refusal that comes with a status other than 401, 403 or 404, named by its words, so that another 4xx (a
   * body the route did not accept) still fails. Each one is a route that should answer 403 or 404 (#570).
   */
  refusedAs?: { status: number; text: RegExp };
}
interface Shared {
  path: string;
  exact?: boolean;
  methods?: string[];
  /** Why the route has no one's own data behind its id. */
  why: string;
}

const PROBES: Probe[] = [
  // Conversations and the work in them.
  { path: '/api/threads/:id', what: "A's conversation", ids: { id: a.thread }, body: () => ({ title: 'Taken' }) },
  { path: '/api/threads/:id/queue/:qid', what: "A's waiting message", ids: { id: a.thread, qid: a.queued }, also: [{ what: "B's own conversation with A's waiting message", ids: { id: b.thread, qid: a.queued } }], body: () => ({ mode: 'now' }) },
  { path: '/api/messages/:id', what: "an answer in A's conversation", ids: { id: a.answer }, body: () => ({ rating: 'down', note: 'Wrong' }) },
  { path: '/api/jobs/:id', what: "A's work", ids: { id: a.job }, body: () => ({ tap: 100 }) },
  { path: '/api/browser/view/:jobId', what: "the page A's work has open", ids: { jobId: a.job } },
  { path: '/api/browser/shots/:id', what: "a picture of a page A's work took", ids: { id: a.shot } },
  { path: '/api/approvals/:id', what: 'an approval assigned to A', ids: { id: a.approval }, body: () => ({ decision: 'reject', note: 'No' }) },
  { path: '/api/questions/:id', what: "a question A's work asked A", ids: { id: a.question }, body: () => ({ answer: 'Yes' }) },
  { path: '/api/reviews/:id/overrule', what: "a step the second check refused in A's work", ids: { id: a.actionReview } },
  { path: '/api/attachments/:id', what: 'a file A attached', ids: { id: a.attachment }, body: () => ({ name: 'taken.txt' }) },
  { path: '/api/mac/commands/:id', what: "a command A's work keeps running", ids: { id: a.kept } },
  { path: '/api/events/:id', what: "A's live connection", ids: { id: a.stream }, body: () => ({ topics: [`user:${A}`] }) },
  // Only a few settings are for everyone (branding, terms); everyone's preferences are stored beside them.
  { path: '/api/settings/:key', what: "A's preferences", ids: { key: `prefs:${A}` } },
  // What A keeps for A alone.
  { path: '/api/projects/:id', what: "A's project", ids: { id: a.project, docId: b.openDoc, threadId: a.thread }, body: () => ({ docId: b.openDoc, name: 'Taken' }) },
  { path: '/api/projects/:id/threads/:threadId', what: "A's conversation moved into a project", ids: { id: a.project, threadId: a.thread }, also: [{ what: "A's conversation into B's own project", ids: { id: b.project, threadId: a.thread } }] },
  { path: '/api/meetings/:id', what: "A's meeting", ids: { id: a.meeting }, body: (r) => (r.endsWith('/lines') ? { text: 'Added by someone else' } : { title: 'Taken' }) },
  { path: '/api/meetings/:id/lines/:line', what: "a line of A's meeting", ids: { id: a.meeting, line: a.line }, also: [{ what: "A's line through B's own meeting", ids: { id: b.meeting, line: a.line } }], body: () => ({ text: 'Changed' }) },
  { path: '/api/skills/:id', what: "A's own skill", ids: { id: a.skill }, body: () => ({ name: { en: 'Taken', ar: 'Taken' } }) },
  { path: '/api/skills/proposals/:id', what: 'a skill proposed to A', ids: { id: a.proposal } },
  { path: '/api/memory/notes/:id', what: "A's memory note", ids: { id: a.note }, body: () => ({ text: 'Changed by someone else' }) },
  { path: '/api/memory/notes/:id/accept', what: 'a memory note waiting for A', ids: { id: a.pendingNote } },
  { path: '/api/memory/notes/:id/decline', what: 'a memory note waiting for A', ids: { id: a.pendingNote } },
  // apply, discard and undo answer 409 "Review not found." for a review that is not the caller's.
  { path: '/api/memory/dreams/:id', what: "A's memory review", ids: { id: a.dream }, refusedAs: { status: 409, text: /^\{"error":"Review not found\."\}$/ } },
  { path: '/api/folders/:id', what: 'a folder A shared with Sullam', ids: { id: a.folder }, body: () => ({ name: 'Taken' }) },
  { path: '/api/mail/accounts/:id', what: "A's mail account", ids: { id: a.mail } },
  { path: '/api/phone/devices/:id', what: "A's phone", ids: { id: a.device } },
  { path: '/api/models/mine/:id', what: "A's own AI account", ids: { id: a.conn }, body: () => ({ name: 'Taken' }) },
  { path: '/api/models/connections/:id', what: "A's own AI account", ids: { id: a.conn }, body: () => ({ model: 'x' }) },
  { path: '/api/models/aliases/:id', what: "A's own model name", ids: { id: a.alias }, body: () => ({ name: 'Taken' }) },
  { path: '/api/models/draft', what: "A's own AI account, tried from the add sheet", ids: { op: 'test' }, body: () => ({ id: a.conn, kind: 'openai' }) },
  { path: '/api/accounts/chatgpt/:id', what: "A's ChatGPT account", ids: { id: a.chatgpt } },
  {
    path: '/api/accounts/chatgpt/attempt/:state',
    what: "A's ChatGPT sign-in",
    ids: { state: a.attempt },
    okIf: { why: "answers only about the caller's own sign-ins: A's reads as expired", test: (r) => r.body?.status === 'expired' && Object.keys(r.body).length === 1 },
  },
  {
    // A live dictation needs a speech service, so none is open in a check: the made-up id stands for A's.
    path: '/api/dictate/live/:id',
    what: "A's live dictation",
    ids: { id: 'ld_sara_live' },
    okIf: { why: "someone else's dictation reads as closed and empty", test: (r) => (r.body?.closed === true && Array.isArray(r.body.events) && !r.body.events.length) || (r.body?.ok === true && Object.keys(r.body).length === 1) },
  },
  // The assistant that works for A.
  { path: '/api/resident/goals/:id', what: "A's goal", ids: { id: a.goal }, body: () => ({ title: 'Taken' }) },
  { path: '/api/resident/tickets/:id', what: "A's ticket", ids: { id: a.ticket } },
  { path: '/api/resident/agents/:id', what: "A's assistant", ids: { id: a.agent }, body: () => ({ name: 'Taken' }) },
  { path: '/api/resident/journal/:id', what: "an entry in A's assistant's journal", ids: { id: a.entry } },
  { path: '/api/resident/notices/:id', what: 'something A was told about', ids: { id: a.notice }, body: () => ({ title: 'Taken' }) },
  { path: '/api/resident/reminders/:id', what: "A's reminder", ids: { id: a.reminder }, body: () => ({ text: 'Taken', choice: 'hour' }) },
  { path: '/api/resident/rules/:id', what: "A's rule for what reaches them", ids: { id: a.rule }, body: () => ({ text: 'Taken', status: 'off' }) },
  { path: '/api/resident/outcome/:id', what: 'something Sullam told A', ids: { id: a.told }, body: () => ({ outcome: 'not_useful' }) },
  { path: '/api/resident/long/:id', what: "A's long work", ids: { id: a.long } },
  // Records: one only A may open, its file and its draft letter, on a desk B is not on.
  {
    path: '/api/records/:id',
    what: 'a record only A may open',
    ids: { id: a.record, tool: 'send_reply' },
    // merge and notes answer 400, saying the record is not open to the caller.
    refusedAs: { status: 400, text: /"Both records must exist and be open to you\."|cannot open this record\."/ },
    body: (r) => (r.endsWith('/notes') ? { body: 'Seen by someone else' } : r.endsWith('/merge') ? { into: b.record, basis: 'The same inquiry' } : { patch: { subject: 'Taken' }, text: 'x' }),
  },
  { path: '/api/records/:id/outbox/:oid', what: "a draft letter on A's record", ids: { id: a.record, oid: a.outbox }, also: [{ what: "A's draft letter through B's own record", ids: { id: b.record, oid: a.outbox } }], body: () => ({ edits: { subject: 'Taken' } }) },
  { path: '/api/records/files/:id', what: 'a file A uploaded', ids: { id: a.file } },
  // The document is checked only after the record: any name will do.
  { path: '/api/documents/:record/:doc', what: "a letter printed from A's record", ids: { record: a.record, doc: 'reply-letter' } },
  { path: '/api/imports/runs/:run', what: 'an import A previewed', ids: { run: a.importRun } },
  { path: '/api/me/imports/:id', what: "A's chats brought in from another assistant", ids: { id: a.chatImport } },
  { path: '/api/me/tokens/:id', what: "an API token that acts as A", ids: { id: a.token } },
  { path: '/api/imports/lines/:id', what: 'a record only A may open, matched by hand', ids: { id: a.record }, body: () => ({ targetId: b.record }) },
  {
    path: '/api/modules/:m/:e/records',
    methods: ['GET'],
    what: 'the inquiries list',
    ids: { m: 'inquiries', e: 'inquiry' },
    okIf: { why: 'lists only the records B may open, without A’s own', test: (r) => Array.isArray(r.body?.records) && !r.text.includes(a.record) },
  },
  {
    path: '/api/modules/:m/:e/dashboard/:view',
    what: 'the overview of an app only A may see',
    ids: { m: 'kept_tallies', e: 'tally', view: 'overview' },
  },
  // Document checks: A's record is the parent. Read and assess take the record from the body.
  { path: '/api/reviews/:id/samples/:n', what: "a sample for a document check on A's record", ids: { id: a.docCheck, n: '0' }, query: `parent=${a.record}` },
  { path: '/api/reviews/:id/read', what: "documents read for A's record", ids: { id: a.docCheck }, form: { parentId: a.record } },
  { path: '/api/reviews/:id/assess', what: "documents assessed for A's record", ids: { id: a.docCheck }, body: () => ({ parentId: a.record, docs: [] }) },
  { path: '/api/reviews/:id/confirm', what: "documents confirmed for A's record", ids: { id: a.docCheck }, body: () => ({ parentId: a.record, docs: [] }) },
  // A's desk, which B is not on.
  { path: '/api/desks/:id', what: "A's desk", ids: { id: a.desk, task: a.task }, body: (r) => (r.endsWith('/rung') ? { to: 'watch', note: 'Lower' } : { prompt: 'Draft' }) },
  { path: '/api/reviews/:id', exact: true, what: "a draft on A's desk", ids: { id: a.review } },
  { path: '/api/reviews/:id/accept', what: "a draft assigned to A on A's desk", ids: { id: a.review } },
  { path: '/api/reviews/:id/edit', what: "a draft assigned to A on A's desk", ids: { id: a.review }, body: () => ({ letter_en: 'Changed by someone else' }) },
  { path: '/api/reviews/:id/reject', what: "a draft assigned to A on A's desk", ids: { id: a.review }, body: () => ({ note: 'Not mine to reject' }) },
  { path: '/api/lessons/:id', what: "a lesson on A's desk", ids: { id: a.lesson }, body: () => ({ note: 'No' }) },
  { path: '/api/proactive/findings/:id', what: "a finding for A on A's desk", ids: { id: a.finding }, body: () => ({ kind: 'useful' }) },
  { path: '/api/library/gaps/:id', what: 'a library gap A logged', ids: { id: a.gap }, body: () => ({ note: 'Answered' }) },
  { path: '/api/library/documents/:id', what: 'a library document outside B’s access', ids: { id: a.hiddenDoc } },
  { path: '/api/library/file/:id', what: 'a library document outside B’s access', ids: { id: a.hiddenDoc } },
  // A's own workflow; the web hook wants its token, so a signed-in caller without one gets nothing either.
  { path: '/api/routines/:id', what: "A's workflow", ids: { id: a.routine }, body: (r) => (r.endsWith('/status') ? { status: 'paused' } : r.endsWith('/run') ? { dry: true } : { name: { en: 'Taken', ar: 'Taken' } }) },
  { path: '/api/routines/runs/:runId', what: "a run of A's workflow", ids: { runId: a.run }, body: () => ({ decision: 'approve' }) },
  // For administrators only (B is not one): A's own ids where there is one, the area's own otherwise.
  { path: '/api/admin/users/:id', what: "A's account, from the administrators' page", ids: { id: A }, body: () => ({ name: 'Taken' }) },
  { path: '/api/admin/incidents/:id', what: 'an incident, from the administrators’ page', ids: { id: a.incident }, body: (r) => (r.endsWith('/aware') ? { awareAt: new Date().toISOString(), reason: 'Taken' } : r.endsWith('/checklist') ? { item: 'document', done: true } : { title: 'Taken', text: 'Taken' }) },
  { path: '/api/admin/backups/:name', what: 'a backup of everyone’s data', ids: { name: 'sullam-backup.db' } },
  { path: '/api/admin/register/:key', what: "the register's row for A's workflow, for administrators and auditors only", ids: { key: `routine:${a.routine}` }, body: () => ({ purpose: 'Taken', tier: 'low', reason: 'Taken' }) },
  { path: '/api/admin/processing/records/:key', what: "the record of processing for A's workflow, for administrators and auditors only", ids: { key: `routine:${a.routine}` }, body: () => ({ basis: 'Taken', endedOn: '2020-01-01' }) },
  { path: '/api/admin/processing/grounds/:key', what: 'the ground recorded for sending data abroad to a model, for administrators only', ids: { key: 'conn:any-connection' }, body: () => ({ ground: 'Taken' }) },
  { path: '/api/admin/processing/versions/:version', what: 'a saved version of the records of processing, for administrators and auditors only', ids: { version: '1' }, body: () => ({ note: 'Taken' }) },
  { path: '/api/integrations', what: "A's API token and the connected servers", ids: { id: a.token } },
  { path: '/api/connectors', what: 'a connected system', ids: { id: 'any-connector', op: 'any', msg: 'any' } },
  // Messages from outside systems carry a key, not a session: a signed-in person without it gets nothing.
  { path: '/api/inbound/:id/:msg', what: 'a connected system’s inbox', ids: { id: 'any-connector', msg: 'any' } },
  { path: '/api/agents/:id', what: 'an outside agent', ids: { id: 'any-agent' } },
  { path: '/api/proactive/checks/:id', what: 'a proactive check', ids: { id: 'new-inquiries' } },
  { path: '/api/proactive/grants/:id', what: "A's “Always do this”", ids: { id: a.grant } },
  { path: '/api/proactive/tuning/:checkId', what: 'a suggested change to a check', ids: { checkId: 'new-inquiries' } },
  { path: '/api/modules/:id', methods: ['POST'], what: 'installing or removing an app', ids: { id: 'crm' } },
  { path: '/api/modules/drafts/:id', what: 'an app someone drafted', ids: { id: 'no-draft' } },
];

const SHARED: Shared[] = [
  { path: '/api/modules/:id', exact: true, methods: ['GET'], why: 'an app’s own definition; a list closed to the reader keeps only its name (modules-check)' },
  { path: '/api/modules/:m/:e/records', methods: ['POST'], why: 'adds a record of the caller’s own; no one else’s id is in the path' },
  { path: '/api/parameters/:id', why: 'an organisation setting with its own rule for who may change it' },
  { path: '/api/imports/:id', why: 'an import is defined by the organisation; its sample and a preview are the caller’s own' },
  { path: '/api/accounts/tools/:id', why: 'the AI tools on this computer (Claude Code, Codex): not called, because signing in starts a command-line tool on the server' },
  { path: '/api/ready/:id', why: 'what this computer can switch on, switched for the caller and only at the computer' },
];

// ---- the routes -----------------------------------------------------------------------------------------
const PARAM = /:([A-Za-z_]\w*)(\{[^}]*\})?\??/g;
const seen = new Map<string, { method: string; path: string }>();
for (const r of app.routes) if (r.method !== 'ALL' && r.path.includes('/:')) seen.set(`${r.method} ${r.path}`, { method: r.method, path: r.path });
const ORDER: Record<string, number> = { GET: 0, POST: 1, PUT: 1, PATCH: 1, DELETE: 2 };
// Reads first, then writes; deletes last, so a delete that wrongly went through cannot empty a later try.
const routes = [...seen.values()].sort((x, y) => (ORDER[x.method] ?? 1) - (ORDER[y.method] ?? 1) || x.path.localeCompare(y.path));
check('the app lists its routes with parameters', routes.length > 100 && seen.has('GET /api/threads/:id'), routes.length);

const covers = (rule: { path: string; exact?: boolean; methods?: string[] }, r: { method: string; path: string }) =>
  (!rule.methods || rule.methods.includes(r.method)) && (r.path === rule.path || (!rule.exact && r.path.startsWith(rule.path + '/')));
const used = new Set<object>();

const timeout = <T,>(p: Promise<T>, what: string) =>
  Promise.race([p, new Promise<never>((_, no) => setTimeout(() => no(new Error(`no answer in 10 s: ${what}`)), 10_000).unref())]);

/** One call that never throws: status 0 when there was no answer. */
async function call(user: string, method: string, url: string, rule?: Probe, route = ''): Promise<Reply> {
  const headers: Record<string, string> = { cookie: await login(user) };
  let body: BodyInit | undefined;
  if (method !== 'GET' && rule?.form) {
    const f = new FormData();
    for (const [key, v] of Object.entries(rule.form)) f.append(key, v);
    body = f;
  } else if (method !== 'GET') {
    headers['content-type'] = 'application/json';
    body = JSON.stringify(rule?.body ? rule.body(route) : {});
  }
  try {
    const res = await timeout(Promise.resolve(app.fetch(new Request('http://x' + url, { method, headers, body }))), `${method} ${url}`);
    const type = res.headers.get('content-type') || '';
    let text = '';
    if (type.includes('event-stream')) await res.body?.cancel().catch(() => {});
    else text = await timeout(res.text(), `${method} ${url}`);
    let parsed: any = null;
    try {
      parsed = type.includes('json') && text ? JSON.parse(text) : null;
    } catch {
      /* not JSON */
    }
    return { status: res.status, text, type, body: parsed };
  } catch (e) {
    return { status: 0, text: (e as Error).message, type: '', body: null };
  }
}

// ---- A opens A's own things, so B's refusal is about B ------------------------------------------------
const OWN: [string, string][] = [
  ['conversation', `/api/threads/${a.thread}?peek=1`],
  ['work', `/api/jobs/${a.job}`],
  ['attachment', `/api/attachments/${a.attachment}`],
  ['project', `/api/projects/${a.project}`],
  ['meeting', `/api/meetings/${a.meeting}`],
  ['skill', `/api/skills/${a.skill}`],
  ['memory review', `/api/memory/dreams/${a.dream}`],
  ['record', `/api/records/${a.record}`],
  ['uploaded file', `/api/records/files/${a.file}`],
  ['desk', `/api/desks/${a.desk}`],
  ['page picture', `/api/browser/shots/${a.shot}`],
  ['app overview', '/api/modules/kept_tallies/tally/dashboard/overview'],
];
for (const [what, url] of OWN) {
  const r = await call(A, 'GET', url);
  check(`A opens A's own ${what}`, r.status >= 200 && r.status < 300, { status: r.status, text: r.text.slice(0, 200) });
}

// ---- B tries every route with A's ids -----------------------------------------------------------------
for (const r of routes) {
  const key = `${r.method} ${r.path}`;
  const rules = [...PROBES, ...SHARED].filter((x) => covers(x, r));
  const longest = Math.max(...rules.map((x) => x.path.length));
  const best = rules.filter((x) => x.path.length === longest);
  if (!best.length) {
    check(`${key} is in PROBES (with A's ids) or in SHARED (with why it is no one's own)`, false, 'a new route with a parameter: add a rule in scripts/route-access-check.mts');
    continue;
  }
  if (best.length > 1) {
    check(`${key} has one rule`, false, best.map((x) => x.path));
    continue;
  }
  const rule = best[0];
  used.add(rule);
  if ('why' in rule) {
    // Not tried, by design: not a SKIP line, so the floor in scripts/check-counts.json still holds for this script.
    console.log(`      ${key}  shared: ${rule.why}`);
    continue;
  }
  for (const t of [{ what: rule.what, ids: rule.ids }, ...(rule.also || [])]) {
    const missing: string[] = [];
    const url = r.path.replace(PARAM, (_m, name: string) => {
      if (!(name in t.ids)) missing.push(name);
      return encodeURIComponent(t.ids[name] ?? '');
    });
    if (missing.length) {
      check(`${key} has a value for :${missing.join(', :')}`, false, `add it to the ids of the rule for ${rule.path}`);
      continue;
    }
    const res = await call(B, r.method, url + (rule.query ? `?${rule.query}` : ''), rule, key);
    const label = `B is kept from ${t.what}: ${key} → ${res.status || 'no answer'}`;
    const extra = { status: res.status, text: res.text.slice(0, 300) };
    if (res.status === 0) check(label, false, extra);
    else if (res.text.includes(MARK)) check(`${label} (and the answer holds none of A's words)`, false, extra);
    else if (res.status >= 500) check(`${label} (a server error: the rule was never reached)`, false, extra);
    else if (res.status >= 200 && res.status < 300) {
      const ok = !!rule.okIf?.test(res);
      check(ok ? `B gets only their own answer from ${t.what}: ${key} → ${res.status} (${rule.okIf!.why})` : label, ok, extra);
    } else if (rule.refusedAs && res.status === rule.refusedAs.status) {
      const named = rule.refusedAs.text.test(res.text);
      check(named ? `${label} (refused, with ${res.status} where 403 or 404 belongs)` : `${label} (${res.status}, but not the refusal this route is named for)`, named, extra);
    } else if (![401, 403, 404].includes(res.status)) {
      // Only a refusal counts (#570): a 400 or 415 for the body, a 409 or a redirect can come before the rule
      // that keeps B out is ever asked, so such an answer shows nothing about it. Give the rule a body that gets past.
      check(`${label} (not a refusal: the route stopped B for another reason first)`, false, extra);
    } else check(label, true);
  }
}

// B's try did not stop A's command, and it is still only A's; then the check ends it.
if (keptOfA) {
  check("A's command is still running after B's try, and is A's alone", keptOfA.status === 'running' && keptFor(A, keptOfA.id) === keptOfA && !keptFor(B, keptOfA.id), { status: keptOfA.status, why: keptOfA.why });
  stopKept(keptOfA, 'the check is over');
}

// ---- every rule still matches a route -------------------------------------------------------------------
for (const rule of [...PROBES, ...SHARED]) check(`the rule for ${rule.methods ? rule.methods.join(',') + ' ' : ''}${rule.path} matches a route`, used.has(rule));

stream.abort();
await reader.cancel().catch(() => {});
k.done('route-access-check');
