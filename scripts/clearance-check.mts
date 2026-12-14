// Data class and clearance, in one place (server/agent/clearance.ts, threadClass in server/agent/store.ts):
// - a conversation's class is the highest its work reached: its own work, the class it was given, the work
//   behind answers a branch copied, and the conversation a side chat reads;
// - a class put into a conversation raises it and never lowers it;
// - "cleared" compares a person's clearance with a class, and an unknown class counts as Internal;
// - a reading of something that is not one's own is written once for each person, thing and day;
// - a live stream asks again for every event, so what a listener is sent can stop or lose its detail;
// - work that is not one's own (job detail, proof of work, what the model was shown, the second check's
//   notes, the lists, search and the live stream) opens only when the reader's clearance covers what it read,
//   for a desk member, someone in the desk's group, an auditor, an approver and an administrator alike, and an
//   opening that is allowed is written to the activity record.
// - another person's conversation (its page, side chats, files, a file in it, its live stream) opens only for an
//   administrator whose clearance covers what it holds, never one brought in from an export, and an opening that
//   is allowed is written to the activity record (#14).
// - work starts as sensitive as its conversation: the next message, work handed to another assistant and a
//   mission started from it are sent only to models approved for that class, and do not go to the web;
// - a file Sullam makes (create_file, run_code) takes the class of the work that made it and of the conversation
//   it was asked in; marking it lower asks why and is written to the activity record as a lowering; filing it
//   into the Library keeps its class and, above Internal, files it for the person alone unless they choose.
// Usage: SULLAM_DEMO_FAST=1 node --import tsx scripts/clearance-check.mts
import fs from 'node:fs';
import path from 'node:path';
import { bootKit } from './kit.mts';

const k = await bootKit();
const { app, check, login, raw } = k;
const S = await import('../server/agent/store.ts');
const { all, run } = await import('../server/db.ts');
const { getUserById, upsertUser } = await import('../server/auth.ts');
const { asClass, cleared, highestClass, viewedOnce } = await import('../server/agent/clearance.ts');
const { publish, registerTopicGuard, registerTopicView } = await import('../server/events.ts');

const SARA = 'u_sara'; // clearance internal
const NOURA = 'u_noura'; // clearance confidential
const AISHA = 'u_aisha'; // clearance secret

// ---- classes -------------------------------------------------------------------------------------------
check('the highest of some classes, never below Internal', highestClass(['public', 'confidential', 'internal']) === 'confidential' && highestClass([]) === 'internal' && highestClass(['public']) === 'internal' && highestClass(['public'], 'public') === 'public');
check('an unknown or missing class counts as Internal', asClass('top-top') === 'internal' && asClass(null) === 'internal' && asClass('secret') === 'secret' && highestClass(['nonsense', null, undefined]) === 'internal');
{
  const sara = getUserById(SARA)!;
  const noura = getUserById(NOURA)!;
  const aisha = getUserById(AISHA)!;
  check('clearance covers a class at or below it', cleared(sara, 'internal') && cleared(sara, 'public') && cleared(noura, 'confidential') && cleared(aisha, 'secret') && cleared(sara, null));
  check('clearance does not cover a class above it', !cleared(sara, 'confidential') && !cleared(noura, 'secret') && !cleared(sara, 'secret'));
}

// ---- a conversation's class ----------------------------------------------------------------------------
const job = (threadId: string | null, dataClass: string, extra: any = {}) => S.insertJob({ user_id: NOURA, thread_id: threadId, title: 'Work', prompt: 'Work', origin: 'chat', rung: 'draft', data_class: dataClass, ...extra } as any);
{
  const t = S.createThread(NOURA, 'A plain conversation');
  check('a new conversation is Internal', S.threadClass(t.id) === 'internal');
  check('no conversation is Internal', S.threadClass(null) === 'internal' && S.threadClass('th_none') === 'internal');
  const j1 = job(t.id, 'internal');
  S.addMessage({ threadId: t.id, role: 'user', content: 'First question', jobId: j1.id });
  const a1 = S.addMessage({ threadId: t.id, role: 'assistant', content: 'First answer', jobId: j1.id });
  const j2 = job(t.id, 'confidential');
  S.addMessage({ threadId: t.id, role: 'user', content: 'Second question', jobId: j2.id });
  const a2 = S.addMessage({ threadId: t.id, role: 'assistant', content: 'Second answer', jobId: j2.id });
  check('a conversation is as sensitive as its most sensitive work', S.threadClass(t.id) === 'confidential', S.threadDataClasses(t.id));
  job(t.id, 'internal');
  check('later work at a lower class does not lower it', S.threadClass(t.id) === 'confidential');

  // A branch keeps the answers it copied, and with them the class of the work behind them.
  const early = S.createThread(NOURA, t.title, null, { kind: 'branch', parentId: t.id, branchSeq: a1.seq });
  S.copyMessages(t.id, early.id, a1.seq);
  check('a branch cut before the sensitive answer stays Internal', S.threadClass(early.id) === 'internal', S.threadDataClasses(early.id));
  const late = S.createThread(NOURA, t.title, null, { kind: 'branch', parentId: t.id, branchSeq: a2.seq });
  S.copyMessages(t.id, late.id, a2.seq);
  check('a branch that copied the sensitive answer carries its class', S.threadClass(late.id) === 'confidential', S.threadDataClasses(late.id));

  // A side chat reads the conversation it is about as background.
  const side = S.createThread(NOURA, 'A side question', null, { kind: 'side', parentId: t.id });
  check('a side chat carries the class of the conversation it reads', S.threadClass(side.id) === 'confidential', S.threadDataClasses(side.id));
  const sideOfEarly = S.createThread(NOURA, 'A side question', null, { kind: 'side', parentId: early.id });
  check('a side chat of an Internal conversation is Internal', S.threadClass(sideOfEarly.id) === 'internal');

  // Something of a class put into a conversation (a report, an import) raises it; nothing lowers it.
  const plain = S.createThread(NOURA, 'A report arrives');
  S.raiseThreadClass(plain.id, 'confidential');
  check('a class given to a conversation raises it', S.threadClass(plain.id) === 'confidential');
  S.raiseThreadClass(plain.id, 'internal');
  S.raiseThreadClass(plain.id, 'not-a-class');
  S.raiseThreadClass(plain.id, null);
  check('a lower or unknown class leaves it where it was', S.threadClass(plain.id) === 'confidential');
  S.raiseThreadClass(plain.id, 'secret');
  check('a higher class raises it again', S.threadClass(plain.id) === 'secret');
  const sideOfPlain = S.createThread(NOURA, 'Beside the report', null, { kind: 'side', parentId: plain.id });
  check('and whatever is made from it starts there', S.threadClass(sideOfPlain.id) === 'secret');
}

// ---- reading what is not one's own is written once a day -------------------------------------------------
{
  const omar = getUserById('u_omar')!;
  const aisha = getUserById(AISHA)!;
  const lines = () => all<any>("SELECT * FROM ledger WHERE action = 'check.viewed' AND subject = 'thing_1'");
  const first = viewedOnce({ user: omar, action: 'check.viewed', subject: 'thing_1', summary: `${omar.name} opened a thing` });
  const again = viewedOnce({ user: omar, action: 'check.viewed', subject: 'thing_1', summary: `${omar.name} opened a thing` });
  check('the first reading is written to the activity record', first === true && lines().length === 1 && lines()[0].actor === omar.id);
  check('the same person reading it again that day adds nothing', again === false && lines().length === 1);
  viewedOnce({ user: aisha, action: 'check.viewed', subject: 'thing_1', summary: `${aisha.name} opened a thing` });
  viewedOnce({ user: omar, action: 'check.viewed', subject: 'thing_2', summary: `${omar.name} opened another thing` });
  check('another person, or another thing, is written', lines().length === 2 && all<any>("SELECT 1 FROM ledger WHERE action = 'check.viewed'").length === 3);
}

// ---- work starts as sensitive as its conversation -------------------------------------------------------------
{
  const { saveAlias } = await import('../server/providers/store.ts');
  const { BUILTIN_CONNECTION, DEFAULT_ALIAS } = await import('../server/providers/service.ts');
  const { insertAgent } = await import('../server/resident/agents.ts');
  const R = await import('../server/resident/store.ts');
  const L = await import('../server/resident/long-store.ts');
  // The organisation's default model is approved only for Internal; the built-in one, for up to Secret.
  saveAlias({ id: 'al_check_cloud', name: 'Cloud for Internal', purpose: 'agent', connectionId: BUILTIN_CONNECTION, model: 'sullam-demo', maxClass: 'internal', isDefault: true });
  insertAgent({ userId: NOURA, name: 'Filing helper', purpose: 'Files and sorts documents' });
  // The handed-over work once it has picked its model (or ended without one).
  const ticketJob = async (ticketId: string) => {
    const id = await k.until(async () => R.getTicket(ticketId)?.job_id, (x) => !!x, 'the handed-over work to start');
    return k.until(async () => S.getJob(id!)!, (j) => !!j.alias || ['done', 'failed', 'stopped'].includes(j.status), 'the handed-over work to pick its model');
  };
  const hand = (request: string) => ({ name: 'hand_to_agent', arguments: { agent: 'Filing helper', request, title: 'Sort the memo' } });
  const MARK = 'falcon-quota';

  // A plain conversation goes to the default model.
  k.script('cc0', []);
  const plain = await k.chat(NOURA, '[K:cc0] What are the opening hours?');
  check('plain work goes to the default model, approved for Internal', plain.job.data_class === 'internal' && plain.job.alias?.id === 'al_check_cloud', [plain.job.data_class, plain.job.alias?.id]);

  // The first message reads a Confidential file and hands work over in the same turn.
  const memo = (await k.as(NOURA, 'POST', '/api/attachments/text', { text: `The ${MARK} budget is 4.2M.`, name: 'budget' })).attachment;
  await k.as(NOURA, 'PATCH', `/api/attachments/${memo.id}`, { classification: 'confidential' });
  k.script('cc1', [hand(`Sort the ${MARK} memo into the budget folder.`)]);
  const first = await k.chat(NOURA, '[K:cc1] What does the memo say?', undefined, { attachments: [memo.id] });
  check('the message that read a Confidential file is Confidential, on a model approved for it', first.job.data_class === 'confidential' && first.job.alias?.id === DEFAULT_ALIAS, [first.job.data_class, first.job.alias?.id]);
  const t1 = first.steps.find((x: any) => x.tool === 'hand_to_agent')?.result?.data?.ticketId;
  const j1 = t1 ? await ticketJob(t1) : null;
  check('work handed over in that same turn starts at Confidential, on a model approved for it', j1?.data_class === 'confidential' && j1?.alias?.id === DEFAULT_ALIAS, [j1?.data_class, j1?.alias?.id]);

  // The next message in the same conversation: everything said before comes back as history.
  k.script('cc2', [
    { name: 'web_search', arguments: { query: `${MARK} budget` } },
    { name: 'read_page', arguments: { url: `https://news.example/${MARK}` } },
    hand(`File the ${MARK} figures.`),
    { name: 'start_mission', arguments: { title: 'Keep the budget file tidy', goal: `Keep the ${MARK} budget folder tidy this afternoon.`, hours: 1 } },
  ]);
  const next = await k.chat(NOURA, '[K:cc2] Tell me more, and keep the folder tidy this afternoon', undefined, { threadId: first.threadId });
  const step = (tool: string) => next.steps.find((x: any) => x.tool === tool);
  check('the next message starts at Confidential', next.job.data_class === 'confidential', next.job.data_class);
  check('… from its first step: it did not have to rise', !next.steps.some((x: any) => x.kind === 'class'), next.steps.filter((x: any) => x.kind === 'class'));
  check('… and goes only to a model approved for Confidential', next.job.alias?.id === DEFAULT_ALIAS, next.job.alias);
  check('a web search from it is refused', step('web_search')?.status !== 'done' && /confidential material/.test(JSON.stringify(step('web_search'))), step('web_search'));
  check('reading a web page from it is refused', step('read_page')?.status !== 'done' && /confidential material/.test(JSON.stringify(step('read_page'))), step('read_page'));
  const t2 = step('hand_to_agent')?.result?.data?.ticketId;
  const j2 = t2 ? await ticketJob(t2) : null;
  check('work handed over from the next message starts at Confidential, on a model approved for it', j2?.data_class === 'confidential' && j2?.alias?.id === DEFAULT_ALIAS, [j2?.data_class, j2?.alias?.id]);
  const missionId = step('start_mission')?.result?.data?.missionId;
  const part = missionId ? await k.until(async () => R.listTickets(NOURA, 200).find((t) => t.mandate.long?.id === missionId), (t) => !!t, 'the mission’s first part') : null;
  const mj = part ? await ticketJob(part.id) : null;
  check('a mission started from it runs its parts at Confidential, on a model approved for it', mj?.data_class === 'confidential' && mj?.alias?.id === DEFAULT_ALIAS, [mj?.data_class, mj?.alias?.id]);
  if (missionId) await raw(NOURA, 'POST', `/api/resident/long/${missionId}/stop`);
  if (missionId) await k.until(async () => L.getLong(missionId)?.status, (x) => x !== 'running', 'the mission to stop');

  // A report coming back from Secret work keeps the conversation it lands in at Secret.
  {
    const t = S.createThread(AISHA, 'Asked of a helper');
    const ticket = R.insertTicket({ userId: AISHA, goalId: null, source: 'manual', mandate: { v: 1, goal: 'x', title: 'x', why: 'x', rung: 'draft', tools: null, maxMinutes: 5, quiet: false, source: { kind: 'manual' }, from: { threadId: t.id, agent: 'Sullam' } } as any });
    const j = S.insertJob({ user_id: AISHA, thread_id: null, title: 'Work', prompt: 'x', origin: 'agent', rung: 'draft', data_class: 'secret' } as any);
    S.updateJob(j.id, { status: 'done', final_text: 'Done.' });
    R.setTicket(ticket.id, { job_id: j.id, status: 'running' });
    const { settle } = await import('../server/resident/worker.ts');
    settle(ticket.id);
    check('a report from Secret handed-over work leaves its conversation at Secret', S.threadClass(t.id) === 'secret', S.threadDataClasses(t.id));
  }
  saveAlias({ id: DEFAULT_ALIAS, name: 'Auto', purpose: 'agent', connectionId: BUILTIN_CONNECTION, model: 'sullam-demo', maxClass: 'secret', isDefault: true });
}

/** A live stream as one person hears it: `read` waits until the text so far passes a test, or gives up. */
const open = async (user: string, topics: string) => {
  const ctl = new AbortController();
  const res = await app.fetch(new Request(`http://x/api/events?topics=${topics}`, { headers: { cookie: await login(user) }, signal: ctl.signal }));
  const reader = res.body!.getReader();
  let said = '';
  let reading: ReturnType<typeof reader.read> | null = null;
  const read = async (until: (s: string) => boolean, ms = 3000) => {
    for (const end = Date.now() + ms; !until(said) && Date.now() < end; ) {
      reading ||= reader.read();
      const r = await Promise.race([reading, new Promise<null>((ok) => setTimeout(() => ok(null), 50))]);
      if (!r) continue;
      reading = null;
      if (r.done) break;
      said += new TextDecoder().decode(r.value);
    }
    return said;
  };
  await read((s) => /event: ready/.test(s));
  const topicsNow = (): string[] => JSON.parse(said.match(/event: ready\ndata: (.*)\n/)?.[1] || '{}').topics || [];
  return { read, text: () => said, topics: topicsNow, close: () => (ctl.abort(), reader.cancel().catch(() => {})) };
};

// ---- a live stream asks again for every event ---------------------------------------------------------------
{
  // A made-up topic: anyone may listen; what each listener is sent is decided event by event.
  let closed = false;
  registerTopicGuard('check:', () => true);
  registerTopicView('check:', (u, rest) =>
    rest === 'plain' || u.id === AISHA
      ? null // nothing to say about this listener: every event as it is
      : (ev) => (closed ? null : ev.data?.secret ? { ...ev, data: { ...ev.data, secret: undefined, words: 'held back' } } : ev),
  );
  const sara = await open(SARA, 'check:one,check:plain');
  const aisha = await open(AISHA, 'check:one');
  publish('check:one', 'said', { words: 'first', n: 1 });
  publish('check:one', 'said', { words: 'the detail', secret: true, n: 2 });
  publish('check:plain', 'said', { words: 'no view here', secret: true, n: 3 });
  await sara.read((s) => /"n":3/.test(s));
  await aisha.read((s) => /"n":2/.test(s));
  check('an event the view passes arrives as it is', /"words":"first"/.test(sara.text()));
  check('an event the view changes arrives without its detail', /"words":"held back","n":2|"n":2,"words":"held back"/.test(sara.text()) && !/the detail/.test(sara.text()), sara.text().slice(-400));
  check('a topic with no view for this listener is untouched', /no view here/.test(sara.text()) && /the detail/.test(aisha.text()));
  closed = true;
  publish('check:one', 'said', { words: 'after it closed', n: 4 });
  publish('check:plain', 'said', { words: 'still open', n: 5 });
  await sara.read((s) => /"n":5/.test(s));
  await aisha.read((s) => /"n":4/.test(s));
  check('once the view says no, nothing more of that topic is sent', !/after it closed/.test(sara.text()) && /still open/.test(sara.text()));
  check('a listener the view has nothing to say about still hears it', /after it closed/.test(aisha.text()));
  await sara.close();
  await aisha.close();
}

// ---- work that is not one's own ------------------------------------------------------------------------------
{
  const { publish } = await import('../server/events.ts');
  const KHALID = 'u_khalid'; // head of the licensing section, owner of the licensing desk
  // People for each way of seeing someone else's work, each at Internal and at Confidential clearance.
  const person = (id: string, roles: string[], groups: string[], clearance: string) => upsertUser({ id, name: `Check ${id.slice(2)}`, email: `${id}@check.example`, roles, groups, clearance: clearance as any, source: 'local' }).id;
  const WAYS: Record<string, { low: string; mid: string; top?: string }> = {
    'a desk member': { low: person('u_member_low', ['officer'], [], 'internal'), mid: NOURA },
    'someone in the desk’s group': { low: person('u_group_low', ['staff'], ['licensing'], 'internal'), mid: person('u_group_mid', ['staff'], ['licensing'], 'confidential') },
    'an auditor': { low: person('u_audit_low', ['auditor'], [], 'internal'), mid: 'u_omar' },
    'an approver': { low: person('u_approve_low', ['officer'], [], 'internal'), mid: person('u_approve_mid', ['officer'], [], 'confidential') },
    'an administrator': { low: person('u_admin_low', ['admin'], [], 'internal'), mid: person('u_admin_mid', ['admin'], [], 'confidential'), top: AISHA },
  };
  // The made-up desk member joins the desk's list of members; the approvers get a step of each job to decide.
  const desk = all<any>("SELECT * FROM desks WHERE id = 'licensing'")[0];
  run("UPDATE desks SET members_json = ? WHERE id = 'licensing'", JSON.stringify([...JSON.parse(desk.members_json), 'u_member_low']));

  const MARK = 'osprey-lantern';
  const jobs: Record<string, string> = {};
  for (const c of ['internal', 'confidential', 'secret']) {
    const j = S.insertJob({ user_id: KHALID, desk_id: 'licensing', task_id: 'renewal-decision', title: `Renewal for ${MARK} (${c})`, prompt: `Decide the renewal of ${MARK}`, origin: 'desk', rung: 'draft', data_class: c } as any);
    S.updateJob(j.id, { status: 'done', final_text: `The answer about ${MARK}.`, started_at: new Date().toISOString(), ended_at: new Date().toISOString() });
    const step = S.insertStep({ jobId: j.id, kind: 'tool', title: `Read the file of ${MARK}`, status: 'done' });
    for (const who of ['u_approve_low', 'u_approve_mid'])
      S.insertApproval({ job_id: j.id, step_id: step.id, tool: 'send_reply', args: { text: MARK }, preview: `Send ${MARK}`, risk: 'external', reason: 'A person decides', assignee: `user:${who}`, desk_id: 'licensing', draft: null } as any);
    jobs[c] = j.id;
  }
  const ROUTES = (id: string) => [`/api/jobs/${id}`, `/api/jobs/${id}/proof`, `/api/jobs/${id}/proof?format=md`, `/api/jobs/${id}/transcript`, `/api/reviews?job=${id}`];
  const rank = ['internal', 'confidential', 'secret'];
  const viewedBy = (who: string, id: string) => all<any>("SELECT * FROM ledger WHERE action = 'job.viewed' AND actor = ? AND subject = ?", who, id);

  // The owner (cleared to Confidential) reads what their clearance covers, and nothing is written about it; work
  // above it is closed to them as to anyone (see "a person whose clearance is lowered").
  {
    const got = await Promise.all(rank.flatMap((c) => ROUTES(jobs[c]).map((p) => raw(KHALID, 'GET', p))));
    check('the owner opens their own work at every class their clearance covers, and not above it', got.every((r, i) => r.status === (i < 2 * ROUTES('').length ? 200 : 403)), got.map((r) => r.status));
    check('and the owner reading it is not recorded', rank.every((c) => !viewedBy(KHALID, jobs[c]).length));
  }

  for (const [way, who] of Object.entries(WAYS)) {
    const tries: [string, number][] = [[who.low, 0], [who.mid, 1], ...(who.top ? ([[who.top, 2]] as [string, number][]) : [])];
    for (const [id, cleared] of tries) {
      const label = `${way} cleared to ${rank[cleared]}`;
      for (const [n, c] of rank.entries()) {
        const res = await Promise.all(ROUTES(jobs[c]).map((p) => raw(id, 'GET', p)));
        // The transcript stays with administrators and auditors, as before; everything else follows the one rule.
        const reads = res.filter((_, i) => !ROUTES(jobs[c])[i].endsWith('/transcript'));
        if (n <= cleared) {
          check(`${label} opens ${c} work`, reads.every((r) => r.status === 200), res.map((r) => r.status));
          check(`${label}: opening ${c} work is written to the activity record, once, without its title`, viewedBy(id, jobs[c]).length === 1 && !JSON.stringify(viewedBy(id, jobs[c])).includes(MARK), viewedBy(id, jobs[c]));
        } else {
          check(`${label} is refused ${c} work on every route`, res.every((r) => r.status === 403 || r.status === 404), res.map((r) => r.status));
          check(`${label} is shown none of the ${c} work`, res.every((r) => !r.text.includes(MARK)), res.find((r) => r.text.includes(MARK))?.text.slice(0, 200));
          check(`${label}: nothing is recorded as read`, !viewedBy(id, jobs[c]).length);
        }
      }
      // The lists and search name only work the person may open.
      const lists = await Promise.all(['/api/jobs?scope=desk&desk=licensing&limit=200', '/api/jobs?scope=history&limit=300', `/api/search?q=${MARK}&limit=50`].map((p) => raw(id, 'GET', p)));
      const named = rank.filter((c) => lists.some((r) => r.text.includes(jobs[c])));
      const above = rank.slice(cleared + 1);
      check(`${label}: lists and search leave out work above that`, above.every((c) => !named.includes(c)), named);
      if (way !== 'an approver') check(`${label}: and still list what they may open`, rank.slice(0, cleared + 1).every((c) => named.includes(c)), named);
      // The live stream of a piece of work follows the same rule when it opens.
      const live = await open(id, rank.map((c) => `job:${jobs[c]}`).join(','));
      check(`${label}: the live stream takes only the work they may open`, rank.every((c, n) => live.topics().includes(`job:${jobs[c]}`) === n <= cleared), live.topics());
      await live.close();
    }
  }

  // An approver below the work's class (the work itself is closed to them above): their card says that it waits,
  // not what it would do, and they cannot decide it. Cleared to it, they see it whole.
  {
    const D = (await import('../server/agent/decisions.ts')) as any;
    const cards = async (who: string) => ((await raw(who, 'GET', '/api/approvals')).body?.approvals || []) as any[];
    const lowCards = await cards('u_approve_low');
    const low = lowCards.filter((a) => a.job_id === jobs.confidential || a.job_id === jobs.secret);
    const lowOwn = lowCards.find((a) => a.job_id === jobs.internal);
    check('an approver cleared to Internal still has their cards on Confidential and Secret work, as waiting with the reason', low.length === 2 && low.every((a) => a.status === 'pending' && a.canDecide === false && !!a.below?.en && !!a.below?.ar), low.map((a) => ({ canDecide: a.canDecide, below: a.below })));
    check('… without what they would do: no step, words, reason or letter', low.every((a) => !JSON.stringify(a).includes(MARK)), low.find((a) => JSON.stringify(a).includes(MARK)));
    check('… while their card on Internal work is whole and theirs to decide', !!lowOwn && lowOwn.canDecide === true && !lowOwn.below && JSON.stringify(lowOwn).includes(MARK), lowOwn && { canDecide: lowOwn.canDecide });
    const mid = (await cards('u_approve_mid')).find((a) => a.job_id === jobs.confidential);
    check('an approver cleared to Confidential sees that card whole and may decide it', !!mid && mid.canDecide === true && JSON.stringify(mid).includes(MARK), mid && { canDecide: mid.canDecide });
    const needs = await raw('u_approve_low', 'GET', '/api/activity/summary');
    const needed = ((needs.body?.needsYou || []) as any[]).filter((n) => n.kind === 'approval');
    check('"Needs you" leaves out the cards they cannot decide, and keeps the one they can', needs.status === 200 && needed.length === 1 && needed[0].jobId === jobs.internal, needed.map((n) => n.jobId));
    const tried = await raw('u_approve_low', 'POST', `/api/approvals/${low[0]?.id}`, { decision: 'approve' });
    check('… and their yes is refused (403): the card still waits', tried.status === 403 && S.getApproval(low[0]?.id)?.status === 'pending', { status: tried.status, now: S.getApproval(low[0]?.id)?.status });
    // A new card's notice: in full to an approver cleared to the work, only that it waits to one below it.
    const step = S.insertStep({ jobId: jobs.confidential, kind: 'tool', title: 'Send the letter', status: 'waiting' });
    const notices = (who: string) => {
      const ap = S.insertApproval({ job_id: jobs.confidential, step_id: step.id, tool: 'send_reply', args: { text: MARK }, preview: `Send ${MARK}`, risk: 'external', reason: `A person decides about ${MARK}`, assignee: `user:${who}`, desk_id: 'licensing', draft: null, data_class: 'confidential' } as any);
      if (typeof D.noticeApproval !== 'function') return null;
      D.noticeApproval(ap, { kind: 'approval', title: `Approve: ${ap.preview}`, body: ap.reason, href: `#/activity?job=${ap.job_id}`, attention: true, data: { approvalId: ap.id, jobId: ap.job_id } });
      // The card is not left waiting: the lists below count what each approver has.
      run("UPDATE approvals SET status = 'expired' WHERE id = ?", ap.id);
      return all<any>("SELECT title, body FROM notifications WHERE user_id = ? AND json_extract(data_json, '$.approvalId') = ?", who, ap.id);
    };
    const lowN = notices('u_approve_low');
    const midN = notices('u_approve_mid');
    check('a new card tells an approver below its class only that a step waits', !!lowN && lowN.length === 1 && !JSON.stringify(lowN).includes(MARK), lowN);
    check('… and one cleared to it what it would do', !!midN && midN.length === 1 && midN[0].title.includes(MARK), midN);
  }

  // Someone with no reason to see the work gets "not found", whatever their clearance.
  {
    const res = await Promise.all(ROUTES(jobs.internal).map((p) => raw('u_mariam', 'GET', p)));
    check('a person with no part in the work gets "not found"', res.every((r) => r.status === 404) && !viewedBy('u_mariam', jobs.internal).length, res.map((r) => r.status));
  }

  // Work that rises above a listener's clearance while they follow it: nothing more of it is sent.
  {
    const j = S.insertJob({ user_id: KHALID, desk_id: 'licensing', task_id: 'renewal-decision', title: 'Work that rises', prompt: 'Work that rises', origin: 'desk', rung: 'draft', data_class: 'internal' } as any);
    const follower = await open('u_admin_low', `job:${j.id}`);
    const owner = await open(KHALID, `job:${j.id}`);
    check('an administrator cleared to Internal follows Internal work', follower.topics().includes(`job:${j.id}`));
    publish(`job:${j.id}`, 'step.added', { n: 1, words: 'while it was internal' });
    await follower.read((s) => /"n":1/.test(s));
    S.updateJob(j.id, { data_class: 'secret' });
    publish(`job:${j.id}`, 'step.added', { n: 2, words: 'after it read something secret' });
    publish(`job:${j.id}`, 'step.added', { n: 3, words: 'and later still' });
    await owner.read((s) => /"n":3/.test(s));
    await follower.read((s) => /"n":3/.test(s), 400);
    check('what was sent before the work rose arrived', /while it was internal/.test(follower.text()));
    check('once it rises above their clearance, nothing more of it is sent', !/after it read something secret|and later still/.test(follower.text()), follower.text().slice(-300));
    check('its owner still hears all of it', /after it read something secret/.test(owner.text()) && /and later still/.test(owner.text()));
    await follower.close();
    await owner.close();
  }

  // An administrator's list of everyone's waiting approvals leaves out steps of work above their clearance.
  {
    const low = await raw('u_admin_low', 'GET', '/api/approvals?status=pending');
    const top = await raw(AISHA, 'GET', '/api/approvals?status=pending');
    const jobsOf = (r: any) => new Set<string>((r.body?.approvals || []).map((a: any) => a.job_id));
    check('an administrator’s list of waiting approvals leaves out work above their clearance', low.status === 200 && jobsOf(low).has(jobs.internal) && !jobsOf(low).has(jobs.confidential) && !jobsOf(low).has(jobs.secret), [...jobsOf(low)]);
    check('an administrator cleared for it sees them all', jobsOf(top).has(jobs.internal) && jobsOf(top).has(jobs.confidential) && jobsOf(top).has(jobs.secret));
    const mine = await raw('u_approve_low', 'GET', '/api/approvals?status=pending');
    check('a step waiting for a person is still on that person’s own list', (mine.body?.approvals || []).length === 3, mine.body?.approvals?.length);
  }
}

// ---- what the Library's numbers are worked out from ----------------------------------------------------------
// How well a passage covers a question, and the meaning score, weigh each word by how rare it is. Only documents
// the person may see count towards that, so a document they may not see moves none of their numbers.
{
  const { ingest } = await import('../server/kb/ingest.ts');
  const { invalidate } = await import('../server/kb/store.ts');
  const { afterIngest } = await import('../server/kb/search.ts');
  const dir = fs.mkdtempSync(path.join(k.dir, 'kb-stats-'));
  const add = async (name: string, title: string, text: string, classification: any, acl: string[], by: string) => {
    const file = path.join(dir, name);
    fs.writeFileSync(file, text);
    const d = await ingest({ title, collection: 'Check statistics', lang: 'en', classification, acl, source: 'upload', file, fileName: name, createdBy: by });
    invalidate();
    afterIngest();
    return d;
  };
  await add('stats-note.txt', 'Statistics public note', 'Marrowfield is the public item.', 'public', [], SARA);
  const look = async (u: string) => {
    const r = await raw(u, 'POST', '/api/library/search', { q: 'quillonet marrowfield' });
    const hit = (r.body?.results || []).find((x: any) => x.doc?.title === 'Statistics public note' || x.title === 'Statistics public note');
    return { answered: r.body?.answered, coverage: hit?.why?.coverage, vector: hit?.why?.vector, found: !!hit, titles: (r.body?.results || []).map((x: any) => x.doc?.title || x.title) };
  };
  const before = await look(SARA);
  const para = (n: number) => `Section ${n}. The quillonet register for the eastern yards lists every crane, its last inspection and the crew that signed it off. ` + 'Each entry is checked against the site diary before the weekly meeting, and any gap is sent back to the yard supervisor within two working days. '.repeat(3);
  await add('stats-secret.txt', 'Statistics restricted register', Array.from({ length: 15 }, (_, i) => para(i + 1)).join('\n\n'), 'secret', [`user:${AISHA}`], AISHA);
  const after = await look(SARA);
  check('a Library search finds the visible passage', before.found && after.found, { before, after });
  check('a document the person may not see does not change how well a visible passage covers their question, or whether it answers it', before.coverage === after.coverage && before.answered === after.answered, { before, after });
  check('… nor its meaning score', before.vector === after.vector, { before: before.vector, after: after.vector });
  check('… and is not among their results', !after.titles.includes('Statistics restricted register'), after.titles);
  const aisha = await look(AISHA);
  check('the person who may see it has it counted', aisha.titles.includes('Statistics restricted register') && aisha.coverage !== after.coverage, aisha);
}

// ---- a desk's reviews, edits, lessons and letters ------------------------------------------------------------
{
  const { createRecord } = await import('../server/records.ts');
  const Desk = await import('../server/desks/store.ts');
  const person = (id: string, roles: string[], groups: string[], clearance: string) => upsertUser({ id, name: `Check ${id.slice(2)}`, email: `${id}@check.example`, roles, groups, clearance: clearance as any, source: 'local' }).id;
  const adminLow = person('u_desk_admin', ['admin'], [], 'internal');
  const auditLow = person('u_desk_audit_low', ['auditor'], [], 'internal');
  const OMAR = 'u_omar'; // auditor, Confidential, not on the Licensing desk
  const MARK = 'Saffron Courtyard Bakery';
  const rec = createRecord({ module: 'inquiries', entity: 'inquiry', data: { ref: 'INQ-DESK-0001', subject: `Permit for ${MARK}` }, classification: 'confidential' }, { by: NOURA, silent: true } as any);
  const rv = Desk.insertReview({ desk_id: 'licensing', task_id: 'new-licence-review', kind: 'reply', assignee: `user:${NOURA}`, letter_en: `Dear applicant of ${MARK}`, ref: 'INQ-DESK-0001', record_id: rec.id });
  const plain = Desk.insertReview({ desk_id: 'licensing', task_id: 'new-licence-review', kind: 'reply', assignee: `user:${NOURA}`, letter_en: 'Dear applicant', ref: 'INQ-DESK-0002' });
  const lesson = Desk.insertLesson({ desk_id: 'licensing', task_id: 'new-licence-review', key: 'check-desk-lesson', text: { en: 'Name the permit clause', ar: 'اذكر بند التصريح' }, status: 'approving' } as any);
  Desk.insertSignal({ desk_id: 'licensing', task_id: 'new-licence-review', by: NOURA, kind: 'edit', before: `Dear applicant of ${MARK}`, after: `Dear owner of ${MARK}`, review_id: rv.id, lesson_id: lesson.id });
  const page = async (u: string) => JSON.stringify((await raw(u, 'GET', '/api/desks/licensing')).body || {});
  for (const [who, u] of [['an administrator', adminLow], ['an auditor', auditLow]] as const) {
    const text = await page(u);
    check(`${who} cleared for Internal is not shown a review, an edit or a letter about a Confidential record on the desk page`, !text.includes(MARK) && !text.includes(rv.id), text.slice(0, 200));
    check(`… but still the desk’s other reviews (${who})`, text.includes(plain.id));
    const open = await raw(u, 'GET', `/api/reviews/${rv.id}`);
    check(`… and cannot open that review (${who})`, open.status === 403 && !JSON.stringify(open.body).includes(MARK), open);
    const l = JSON.stringify((await raw(u, 'GET', `/api/lessons/${lesson.id}`)).body || {});
    check(`… nor read the edit behind a lesson (${who})`, !l.includes(MARK), l.slice(0, 200));
  }
  const omar = await raw(OMAR, 'GET', `/api/reviews/${rv.id}`);
  check('an auditor cleared for it, not on the desk, opens it', omar.status === 200 && JSON.stringify(omar.body).includes(MARK), omar.status);
  const seen = all<any>("SELECT * FROM ledger WHERE action = 'desk.review.viewed' AND subject = ?", rv.id);
  check('… and that reading is written to the activity record, by class and not by name', seen.length === 1 && seen[0].actor === OMAR && /Confidential/.test(seen[0].summary) && !seen[0].summary.includes(MARK), seen);
  const noura = await raw(NOURA, 'GET', `/api/reviews/${rv.id}`);
  check('a desk member cleared for it opens it, with nothing written', noura.status === 200 && all<any>("SELECT 1 FROM ledger WHERE action = 'desk.review.viewed' AND subject = ? AND actor = ?", rv.id, NOURA).length === 0);
  // #352: accepting many at once names nothing of a review the person may not open.
  const bulk = await raw(SARA, 'POST', '/api/reviews/bulk-accept', { ids: [rv.id, plain.id] });
  const skipped = bulk.body?.skipped || [];
  check('accepting reviews of another desk at once names no reference or person', bulk.status === 200 && skipped.length === 2 && skipped.every((x: any) => x.ref === null && x.reason === 'Not found') && !JSON.stringify(bulk.body).includes('INQ-DESK'), bulk.body);
}

// ---- questions the Library could not answer ------------------------------------------------------------------
{
  const { addGap } = await import('../server/kb/gaps.ts');
  const person = (id: string, roles: string[], groups: string[], clearance: string) => upsertUser({ id, name: `Check ${id.slice(2)}`, email: `${id}@check.example`, roles, groups, clearance: clearance as any, source: 'local' }).id;
  // Each role that sees every gap, cleared only for Internal; and a desk owner of another desk.
  const low = {
    'an administrator': person('u_gap_admin', ['admin'], [], 'internal'),
    'a desk owner': person('u_gap_owner', ['desk_owner'], ['licensing'], 'internal'),
    'a section head': person('u_gap_head', ['section_head'], [], 'internal'),
    'an auditor': person('u_gap_audit', ['auditor'], [], 'internal'),
  };
  const other = person('u_gap_other', ['desk_owner'], ['investment'], 'secret');
  const secretJob = S.insertJob({ user_id: AISHA, thread_id: null, title: 'Work', prompt: 'Work', origin: 'chat', rung: 'draft', data_class: 'secret' } as any);
  const SECRET_Q = 'falcon lagoon tender reserve price';
  const PLAIN_Q = 'opening hours of the permits counter on public holidays';
  const secretGap = addGap({ question: SECRET_Q, userId: AISHA, deskId: 'licensing', jobId: secretJob.id, dataClass: 'secret', note: 'x' })!;
  const plainGap = addGap({ question: PLAIN_Q, userId: NOURA, deskId: 'licensing', note: 'x' })!;
  // A row from before gaps kept a class answers from its work's class.
  const oldJob = S.insertJob({ user_id: AISHA, thread_id: null, title: 'Work', prompt: 'Work', origin: 'chat', rung: 'draft', data_class: 'secret' } as any);
  const oldGap = addGap({ question: 'heron quay lease terms', userId: AISHA, deskId: 'licensing', jobId: oldJob.id, note: 'x' })!;
  try {
    run('UPDATE kb_gaps SET data_class = NULL WHERE id = ?', oldGap);
  } catch {
    /* a copy without the column: every row is like this one */
  }
  const listed = async (user: string) => JSON.stringify((await raw(user, 'GET', '/api/library/gaps?status=all')).body?.gaps || []);
  for (const [role, id] of Object.entries(low)) {
    const text = await listed(id);
    check(`${role} cleared for Internal is not shown a question from Secret work`, !text.includes(SECRET_Q) && !text.includes(secretGap), text.slice(0, 300));
    check(`… nor one from Secret work logged before gaps kept a class (${role})`, !text.includes('heron quay') && !text.includes(oldGap));
    check(`… and is still shown the Internal one (${role})`, text.includes(PLAIN_Q));
  }
  check('an administrator cleared for Secret is shown it', (await listed(AISHA)).includes(SECRET_Q));
  const notYours = await raw(other, 'POST', `/api/library/gaps/${plainGap}/resolve`, { note: 'Answered' });
  check('an owner of another desk cannot close a desk’s gap', notYours.status === 403, notYours);
  const yours = await raw(low['a desk owner'], 'POST', `/api/library/gaps/${plainGap}/resolve`, { note: 'Answered' });
  check('an owner of the gap’s own desk can', yours.status === 200, yours);
  const shut = await raw(AISHA, 'POST', `/api/library/gaps/${secretGap}/resolve`, { note: 'Answered' });
  const line = all<any>("SELECT * FROM ledger WHERE action = 'library.gap.resolved' AND subject = ?", secretGap)[0];
  check('closing a question from Secret work writes its class, not its words, to the activity record', shut.status === 200 && !!line && !JSON.stringify(line).includes('falcon lagoon') && /Secret/.test(line.summary), line);
  // A conversation deleted for good takes the questions its work logged with it (#778).
  const t = S.createThread(NOURA, 'Asked about a permit');
  const j = S.insertJob({ user_id: NOURA, thread_id: t.id, title: 'Work', prompt: 'Work', origin: 'chat', rung: 'draft', data_class: 'internal' } as any);
  S.updateJob(j.id, { status: 'done' });
  S.addMessage({ threadId: t.id, role: 'user', content: 'Where is the stall permit form?', jobId: j.id });
  const asked = addGap({ question: 'stall permit form for the night market', userId: NOURA, deskId: 'licensing', jobId: j.id, note: 'x' })!;
  const del = await raw(NOURA, 'DELETE', `/api/threads/${t.id}`);
  check('deleting the conversation removes the question its work logged', del.status === 200 && !all<any>('SELECT 1 FROM kb_gaps WHERE id = ?', asked).length, del.status);
}

// ---- work linked to a shared record ---------------------------------------------------------------------------
{
  const { createRecord } = await import('../server/records.ts');
  const { record: ledger } = await import('../server/ledger.ts');
  // A record both may open; Noura's own chat and a task of hers mention it, and her work changed it.
  const rec = createRecord({ module: 'inquiries', entity: 'inquiry', data: { ref: 'INQ-LINK-0001', subject: 'Market stall permit for the spring fair' } }, { by: NOURA, silent: true } as any);
  const t = S.createThread(NOURA, 'Private question');
  const chat = S.insertJob({ user_id: NOURA, thread_id: t.id, title: `Private question about ${rec.id}`, prompt: `Private question about ${rec.id}`, origin: 'chat', rung: 'draft', data_class: 'internal' } as any);
  const worked = S.insertJob({ user_id: NOURA, thread_id: null, title: 'Updated the permit', prompt: 'Update the permit', origin: 'chat', rung: 'draft', data_class: 'internal' } as any);
  ledger({ actor: NOURA, actorType: 'agent', action: 'record.updated', subject: rec.id, jobId: worked.id, summary: 'Updated a record' });
  const sara = await raw(SARA, 'GET', `/api/records/${rec.id}`);
  const owner = await raw(NOURA, 'GET', `/api/records/${rec.id}`);
  const ids = (r: any) => (r.body?.jobs || []).map((j: any) => j.id);
  check('a shared record opens for both', sara.status === 200 && owner.status === 200, [sara.status, owner.status]);
  check('it lists to someone else none of the work they may not open, mentioned or linked', !ids(sara).includes(chat.id) && !ids(sara).includes(worked.id), sara.body?.jobs);
  check('… and nothing of it shows (its title or its owner)', !JSON.stringify(sara.body?.jobs || []).includes('Private question'), sara.body?.jobs);
  check('its owner still sees her own work on it', ids(owner).includes(chat.id) && ids(owner).includes(worked.id), owner.body?.jobs);
}

// ---- a designer's brief is drafted at its class ----------------------------------------------------------------
// Describing a workflow or an app sends the brief to a drafting model: only one allowed the class the person gives
// it, raised when it holds personal data. With none allowed, Sullam's own rules draft it and nothing is sent.
{
  const MARK = 'tamarisk-ledgerline';
  const realFetch = globalThis.fetch;
  const got = { cloud: [] as string[], onbox: [] as string[] };
  globalThis.fetch = (async (input: any, init?: any) => {
    const url = String(typeof input === 'string' ? input : input.url);
    const which = url.startsWith('http://draft-cloud.check/') ? 'cloud' : url.startsWith('http://draft-onbox.check/') ? 'onbox' : null;
    if (!which) return realFetch(input, init);
    got[which].push(String(init?.body || ''));
    const sse = [`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: '{}' } }] })}`, `data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}`, 'data: [DONE]', ''].join('\n\n');
    return new Response(sse, { headers: { 'content-type': 'text/event-stream' } });
  }) as typeof fetch;
  // The stand-ins' made-up names are not ones Sullam can place inside the network, so the address is confirmed, as
  // an administrator saving such a connection types it.
  const conn = async (name: string, baseUrl: string, residency: string, maxClass: string) =>
    (await raw(AISHA, 'POST', '/api/models/connections', { kind: 'openai-compatible', name, baseUrl, residency, maxClass, confirmAddress: new URL(baseUrl).hostname, alias: { name, model: 'draft-1', purpose: 'draft' } })).body as any;
  const cloud = await conn('Cloud drafting', 'http://draft-cloud.check/v1', 'global-cloud', 'internal');
  const onbox = await conn('On-site drafting', 'http://draft-onbox.check/v1', 'client-network', 'secret');
  const sent = async (f: () => Promise<any>) => {
    const before = { cloud: got.cloud.length, onbox: got.onbox.length };
    const r = await f();
    const cloudNow = got.cloud.slice(before.cloud).join(' ');
    const onboxNow = got.onbox.slice(before.onbox).join(' ');
    return { r, cloud: cloudNow.includes(MARK), onbox: onboxNow.includes(MARK) };
  };
  const workflow = (who: string, text: string, dataClass?: string) => raw(who, 'POST', '/api/routines/draft', { text, ...(dataClass ? { dataClass } : {}) });
  const app = (who: string, prompt: string, dataClass?: string) => raw(who, 'POST', '/api/modules/draft', { prompt, ...(dataClass ? { dataClass } : {}) });

  const plain = await sent(() => workflow(AISHA, `Every Monday, list the open ${MARK} permits and email the list to me.`));
  check('an Internal workflow brief is still drafted by a model', plain.r.status === 200 && (plain.cloud || plain.onbox), [plain.r.status, plain.cloud, plain.onbox]);
  const secretFlow = await sent(() => workflow(AISHA, `Every Monday, list the open ${MARK} permits and email the list to me.`, 'secret'));
  check('a workflow brief marked Secret is drafted only by a model allowed Secret', secretFlow.r.status === 200 && secretFlow.onbox && !secretFlow.cloud, [secretFlow.r.status, secretFlow.cloud, secretFlow.onbox]);
  const secretApp = await sent(() => app(AISHA, `An app to track ${MARK} cases with a reference and a status.`, 'secret'));
  check('an app brief marked Secret is drafted only by a model allowed Secret', secretApp.r.status === 200 && secretApp.onbox && !secretApp.cloud, [secretApp.r.status, secretApp.cloud, secretApp.onbox]);
  // The activity line for the app made from it keeps the brief, so it keeps the brief's class too: a reader below
  // that sees that an app was made, not from what.
  const made = await raw(AISHA, 'POST', `/api/modules/drafts/${secretApp.r.body?.draftId}/install`, {});
  const madeLine = all<{ seq: number }>("SELECT seq FROM ledger WHERE action = 'module.created' ORDER BY seq DESC LIMIT 1")[0];
  const seen = async (who: string) => (((await raw(who, 'GET', '/api/ledger?limit=100')).body?.entries || []) as any[]).find((e) => e.seq === madeLine?.seq);
  const lowMade = await seen('u_audit_low');
  check('an app made from a Secret brief: an auditor cleared to Internal sees its activity line withheld, without the brief', made.status === 200 && !!lowMade && lowMade.withheld === true && !JSON.stringify(lowMade).includes(MARK), { status: made.status, lowMade });
  const fullMade = await seen(AISHA);
  check('… while the administrator cleared to Secret reads the brief on it', !!fullMade && !fullMade.withheld && JSON.stringify(fullMade).includes(MARK), fullMade && { withheld: fullMade.withheld });
  // Personal data in the brief raises it, as in a typed message (an account number with its check digits right).
  const personal = await sent(() => workflow(AISHA, `When a refund for ${MARK} is approved, tell me and pay it to AE239990001234567890123.`));
  check('a brief holding personal data is not sent to a model allowed only Internal', personal.r.status === 200 && !personal.cloud, [personal.r.status, personal.cloud, personal.onbox]);
  check('a brief cannot be marked above the person’s clearance', (await workflow(SARA, `Every Monday, list the ${MARK} permits.`, 'secret')).status === 403 && (await app(SARA, `An app for ${MARK} cases.`, 'secret')).status === 403);
  check('an unknown class is refused', (await workflow(AISHA, `Every Monday, list the ${MARK} permits.`, 'restricted')).status === 400);
  // With no outside model allowed Secret, nothing is sent: it is drafted on this server.
  await raw(AISHA, 'DELETE', `/api/models/connections/${onbox.connection.id}`);
  const none = await sent(() => workflow(AISHA, `Every Monday, list the open ${MARK} permits and email the list to me.`, 'secret'));
  check('with no outside model allowed Secret, a Secret brief is sent nowhere and drafted on this server', none.r.status === 200 && !none.cloud && !none.onbox && none.r.body?.model?.kind !== 'model', [none.r.status, none.cloud, none.r.body?.model]);
  await raw(AISHA, 'DELETE', `/api/models/connections/${cloud.connection.id}`);
  globalThis.fetch = realFetch;
}

// ---- what the activity record shows each reader ----------------------------------------------------------------
// An entry about something above Internal is shown in full only to readers cleared to it; anyone else sees who,
// when, the kind of entry and its class, and nothing it names: in the list, a search of it and the live stream.
{
  const A = await import('../server/attachments/store.ts');
  const { record } = await import('../server/ledger.ts');
  const MARK = 'oryxveil';
  const LOW_AUDIT = 'u_audit_low'; // an auditor cleared to Internal (made above)
  const LOW_ADMIN = 'u_admin_low'; // an administrator cleared to Internal (made above)
  const form = new FormData();
  form.set('file', new File([`# Plan\n\nThe ${MARK} plan covers the north quarter.\n`], `${MARK}-targets.md`, { type: 'text/markdown' }));
  form.set('title', `${MARK} acquisition plan`);
  form.set('collection', 'Guides');
  form.set('acl', JSON.stringify(['all']));
  form.set('classification', 'secret');
  const upRes = await app.fetch(new Request('http://x/api/library/upload', { method: 'POST', headers: { cookie: await login(AISHA) }, body: form }));
  check('an administrator cleared to Secret adds a Secret document to the Library', upRes.status === 200, await upRes.text());
  // Secret work whose title is the start of its question, its started line, and a file it made.
  const t = S.createThread(AISHA, 'Planning');
  const j = S.insertJob({ user_id: AISHA, thread_id: t.id, title: `Which ${MARK} targets first?`, prompt: `Which ${MARK} targets first?`, origin: 'chat', rung: 'draft', data_class: 'secret' } as any);
  record({ actor: AISHA, actorType: 'agent', action: 'job.started', subject: j.id, jobId: j.id, summary: `Aisha started: Which ${MARK} targets first?`, data: { origin: 'chat' } });
  const made = A.insertAttachment({ user_id: AISHA, kind: 'file', name: `${MARK}-brief.md`, ext: '.md', mime: 'text/markdown', size: 20, sha256: 'ledger-made', path: null, url: null, final_url: null, title: null, doc_kind: 'text', chunks: [], meta: { made: true }, classification: 'secret', library_doc: null } as any);
  record({ actor: 'sullam', actorType: 'agent', action: 'file.made', subject: made.id, jobId: j.id, summary: `Sullam made "${MARK}-brief.md" for Aisha`, data: { name: `${MARK}-brief.md` } });

  const list = async (who: string, query = '') => ((await raw(who, 'GET', `/api/ledger?limit=100${query}`)).body?.entries || []) as any[];
  for (const [who, label] of [[LOW_AUDIT, 'an auditor cleared to Internal'], [LOW_ADMIN, 'an administrator cleared to Internal'], ['u_omar', 'an auditor cleared to Confidential']] as const) {
    const got = await list(who);
    const doc = got.find((e) => e.action === 'library.document.added' && e.withheld);
    check(`${label} reads no title, file name or question of Secret material in the record`, !JSON.stringify(got).includes(MARK), got.filter((e) => JSON.stringify(e).includes(MARK)).map((e) => e.summary));
    check(`… and sees who added a Secret document, with its class`, !!doc && /added a Secret document/.test(doc.summary) && doc.data?.dataClass === 'secret' && !doc.subject, doc);
    check(`… and that Secret work started`, got.some((e) => e.action === 'job.started' && e.withheld && /^Secret work started/.test(e.summary)));
    const found = await list(who, `&q=${MARK}`);
    check(`… and a search of the record finds nothing by those words`, found.length === 0, found.map((e) => e.summary));
  }
  // A record above Internal: a change to it names the fields, never what was typed, and a reader below its class
  // sees only that a record of that class changed.
  {
    const { createRecord } = await import('../server/records.ts');
    const { updateRecordAs } = await import('../server/modules/registry.ts');
    const { getUserById } = await import('../server/auth.ts');
    const REC = 'pelicanrow';
    const rec = createRecord({ module: 'inquiries', entity: 'inquiry', classification: 'confidential', data: { ref: `INQ-${REC}`, subject: 'A quiet lease question' } }, { by: AISHA, silent: true } as any);
    updateRecordAs({ kind: 'user', user: getUserById(AISHA)! }, rec.id, { subject: `Lease of the ${REC} wharf, tenant number 4471` });
    const line = all<any>("SELECT seq, summary FROM ledger WHERE action = 'record.updated' AND subject = ? ORDER BY seq DESC LIMIT 1", rec.id)[0];
    const edited = String(line?.summary || '');
    check('a change to a record is written with the fields that changed, never what was typed into them', /: Subject\.$/.test(edited) && !edited.includes('wharf') && !edited.includes('4471'), edited);
    const low = (await list(LOW_AUDIT)).find((e) => e.seq === line?.seq);
    check('… and a reader below the record’s class sees that a Confidential record changed, not which', !!low && low.withheld && /changed a Confidential record/.test(low.summary) && !JSON.stringify(low).includes(REC), low);
    check('… while a reader cleared to it sees which', (await list(AISHA)).some((e) => e.action === 'record.updated' && !e.withheld && e.subject === rec.id && e.summary.includes(`INQ-${REC}`)));
    // A record kept to some people: a reader cleared to its class but not on its list sees that it changed, not which.
    const KEPT = 'heronquay';
    const kept = createRecord({ module: 'inquiries', entity: 'inquiry', classification: 'internal', acl: [`user:${AISHA}`], data: { ref: `INQ-${KEPT}`, subject: 'A question kept to one person' } }, { by: AISHA, silent: true } as any);
    updateRecordAs({ kind: 'user', user: getUserById(AISHA)! }, kept.id, { subject: 'Still kept to one person' });
    const keptLine = all<any>("SELECT seq FROM ledger WHERE action = 'record.updated' AND subject = ? ORDER BY seq DESC LIMIT 1", kept.id)[0];
    const off = (await list('u_omar')).find((e) => e.seq === keptLine?.seq);
    check('a reader cleared to a record but not on its access list sees that an Internal record changed, not which', !!off && off.withheld && /changed an Internal record/.test(off.summary) && !JSON.stringify(off).includes(KEPT), off);
    check('… and a search of the record by its title finds nothing for them', !(await list('u_omar', `&q=${KEPT}`)).length);
    check('… while someone on the list sees which', (await list(AISHA)).some((e) => e.seq === keptLine?.seq && !e.withheld && e.summary.includes(`INQ-${KEPT}`)));
  }
  const full = await list(AISHA);
  check('an administrator cleared to Secret reads those entries in full', ['library.document.added', 'job.started', 'file.made'].every((a) => full.some((e) => e.action === a && !e.withheld && JSON.stringify(e).includes(MARK))));
  // Live: an entry written while an Internal auditor follows the record reaches them withheld.
  const follower = await open(LOW_AUDIT, 'ledger');
  const watcher = await open(AISHA, 'ledger');
  record({ actor: AISHA, actorType: 'agent', action: 'job.finished', subject: j.id, jobId: j.id, summary: `Finished: Which ${MARK} targets first?`, data: { dataClass: 'secret' } });
  await watcher.read((x) => x.includes('job.finished'));
  await follower.read((x) => x.includes('job.finished'));
  check('an entry written while an Internal auditor follows the record reaches them without what it names', follower.text().includes('job.finished') && !follower.text().includes(MARK) && /Secret work finished/.test(follower.text()), follower.text().slice(-400));
  check('… and in full to a reader cleared to it', watcher.text().includes(`Finished: Which ${MARK}`));
  await follower.close();
  await watcher.close();
}

// ---- an assistant's journal and a skill proposal keep to their work's class ------------------------------------
// A journal line takes the class of the work that wrote it, and a run reads only lines at or below its own class,
// within the person's clearance. A skill is read by work of any class, so it is not proposed from work above Internal.
{
  const R = await import('../server/resident/agents.ts');
  const { journalBlock } = await import('../server/agent/prompt.ts');
  const { getTool } = await import('../server/agent/tools.ts');
  const noura = getUserById(NOURA)!;
  const ag = R.defaultAgent(NOURA);
  const conf = S.createThread(NOURA, 'Harbour leases');
  S.raiseThreadClass(conf.id, 'confidential');
  const job = S.insertJob({ user_id: NOURA, thread_id: conf.id, title: 'Leases', prompt: 'Leases', origin: 'chat', rung: 'draft', data_class: 'confidential' } as any);
  const ctx = { user: noura, jobId: job.id, threadId: conf.id } as any;
  const wrote = await getTool('agent_journal')!.handler({ action: 'note', text: 'The Gannet Pier lease renews at 7% this year.' }, ctx);
  const line = R.listEntries(ag.id).find((e) => e.text.includes('Gannet Pier'));
  check('a journal line written in Confidential work is kept as Confidential', !wrote.isError && line?.data_class === 'confidential', { wrote, line });
  R.addEntry({ userId: NOURA, agentId: ag.id, kind: 'did', text: 'Checked the Gannet Pier rent roll.', threadId: conf.id });
  check('… as is a line about work in a Confidential conversation, though nothing said its class', R.listEntries(ag.id).find((e) => e.text.includes('rent roll'))?.data_class === 'confidential');
  // The brief a run is given, as it is built when the run is made; the run reads the journal again at its class.
  const brief = { id: ag.id, name: ag.name, instructions: ag.instructions, journal: R.journalBrief(ag.id) };
  const read = (at: string, clearance = 'confidential') => journalBlock(brief as any, at as any, clearance).join('\n');
  check('an Internal run of the assistant does not read it', !read('internal').includes('Gannet Pier'), read('internal'));
  check('… a Confidential run does', read('confidential').includes('Gannet Pier'));
  check('… but not for someone whose clearance does not cover it', !read('confidential', 'internal').includes('Gannet Pier'));
  check('the brief given with a run is Internal unless the run is higher', !R.journalBrief(ag.id).includes('Gannet Pier'));
  const top = R.addEntry({ userId: NOURA, agentId: ag.id, kind: 'note', text: 'The Osprey Dock valuation is under review.', dataClass: 'secret' });
  const page = ((await raw(NOURA, 'GET', `/api/resident/agents/${ag.id}/journal`)).body?.entries || []) as any[];
  check('the assistant’s page shows each line’s class, and none above the person’s clearance', page.some((e) => e.text.includes('Gannet Pier') && e.dataClass === 'confidential') && !page.some((e) => e.text.includes('Osprey Dock')), page.map((e) => [e.text.slice(0, 20), e.dataClass]));
  check('… nor can they close it', (await raw(NOURA, 'POST', `/api/resident/journal/${top.id}/close`, {})).status === 404);
  const proposed = await getTool('propose_skill')!.handler({ name: 'lease-renewals', title: 'Lease renewals', description: 'How to check a lease renewal.', instructions: 'Compare the renewal rate with the rent roll, then write the change.', reason: 'Asked to keep this.' }, ctx);
  check('a skill is not proposed from Confidential work', !!proposed.isError && /Not proposed: this work is Confidential/.test(String(proposed.content)), proposed);
  const plain = S.createThread(NOURA, 'Routine');
  const pjob = S.insertJob({ user_id: NOURA, thread_id: plain.id, title: 'Routine', prompt: 'Routine', origin: 'chat', rung: 'draft', data_class: 'internal' } as any);
  const ok = await getTool('propose_skill')!.handler({ name: 'meeting-notes', title: 'Meeting notes', description: 'How to write meeting notes.', instructions: 'List decisions first, then actions with owners.', reason: 'Asked to keep this.' }, { user: noura, jobId: pjob.id, threadId: plain.id } as any);
  check('… and still is from Internal work', !ok.isError, ok);

  // Lines kept before take the highest class of their conversation, its work and their ticket's work.
  const { DatabaseSync } = await import('node:sqlite');
  const d = new DatabaseSync(':memory:');
  d.exec(`CREATE TABLE resident_journal (id TEXT, thread_id TEXT, ticket_id TEXT, data_class TEXT NOT NULL DEFAULT 'internal');
    CREATE TABLE threads (id TEXT, data_class TEXT);
    CREATE TABLE jobs (id TEXT, thread_id TEXT, data_class TEXT);
    CREATE TABLE resident_tickets (id TEXT, job_id TEXT);
    INSERT INTO threads VALUES ('t1', 'confidential'), ('t2', NULL);
    INSERT INTO jobs VALUES ('j1', 't2', 'secret'), ('j2', NULL, 'confidential');
    INSERT INTO resident_tickets VALUES ('k1', 'j2');
    INSERT INTO resident_journal (id, thread_id, ticket_id) VALUES ('a', 't1', NULL), ('b', 't2', NULL), ('c', NULL, 'k1'), ('d', NULL, NULL);`);
  d.exec(R.JOURNAL_CLASS_BACKFILL);
  const got = Object.fromEntries((d.prepare('SELECT id, data_class FROM resident_journal ORDER BY id').all() as any[]).map((r) => [r.id, r.data_class]));
  check('journal lines kept before take the class of their work, Internal when none is known', JSON.stringify(got) === JSON.stringify({ a: 'confidential', b: 'secret', c: 'confidential', d: 'internal' }), got);
}

// ---- a person whose clearance is lowered ------------------------------------------------------------------------
// Their own conversations, work and files above their new clearance close to them as to anyone else: listed by class
// alone, not found by search, not opened, not continued. An administrator cleared to it still reads it.
{
  const A = await import('../server/attachments/store.ts');
  const LOW = 'u_lowered';
  const MARK = 'kestrel-amount';
  upsertUser({ id: LOW, name: 'Check lowered', email: 'lowered@check.example', roles: ['officer'], groups: [], clearance: 'secret', source: 'local' } as any);
  const conv = (title: string, cls: string, said: string) => {
    const t = S.createThread(LOW, title);
    const j = S.insertJob({ user_id: LOW, thread_id: t.id, title: 'What did the tender say?', prompt: 'What did the tender say?', origin: 'chat', rung: 'draft', data_class: cls } as any);
    S.updateJob(j.id, { status: 'done', final_text: said });
    S.addMessage({ threadId: t.id, role: 'user', content: 'What did the tender say?', jobId: j.id });
    const m = S.addMessage({ threadId: t.id, role: 'assistant', content: said, jobId: j.id });
    return { t, j, m };
  };
  const top = conv(`Supplier ${MARK}`, 'secret', `The supplier is ${MARK}, at 4.2 million.`);
  const plain = conv('Opening hours', 'internal', 'The office opens at eight.');
  const made = A.insertAttachment({ user_id: LOW, kind: 'file', name: `${MARK}.md`, ext: '.md', mime: 'text/markdown', size: 40, sha256: 'lowered-made', path: null, url: null, final_url: null, title: null, doc_kind: 'text', chunks: [{ label: 'Page 1', heading: null, section: null, page: null, text: `The supplier is ${MARK}.` }], meta: { made: true }, classification: 'secret', library_doc: null } as any);
  A.linkAttachment(made.id, top.t.id, top.m.id);
  const meeting = (await raw(LOW, 'POST', '/api/meetings', { title: `Tender ${MARK}`, consent: true })).body?.meeting;
  S.raiseThreadClass(meeting.id, 'secret');
  // Its start keeps its minute but is set to a second and milliseconds that read "54.285": the listing below
  // must be judged by what it says, not by every "4.2" in its text, a time stamp's included (#984).
  run("UPDATE meetings SET summary = ?, started_at = substr(started_at, 1, 17) || '54.285Z' WHERE id = ?", `Agreed ${MARK} at 4.2 million.`, meeting.id);
  const before = await raw(LOW, 'GET', `/api/threads/${top.t.id}`);
  check('a person cleared to Secret opens their Secret conversation', before.status === 200, before.status);
  const lowered = await raw(AISHA, 'PATCH', `/api/admin/users/${LOW}`, { clearance: 'internal' });
  check('… and an administrator lowers their clearance to Internal', lowered.status === 200, lowered.status);

  const page = await raw(LOW, 'GET', `/api/threads/${top.t.id}`);
  check('after that, the Secret conversation does not open for them', page.status === 403 && !JSON.stringify(page.body).includes(MARK), page);
  const list = ((await raw(LOW, 'GET', '/api/threads')).body?.threads || []) as any[];
  const row = list.find((x) => x.id === top.t.id);
  check('… it is listed by its class alone, its title not shown', !!row && !row.title.includes(MARK) && /Secret/.test(row.title), row?.title);
  check('… their Internal conversation is listed and opens as before', list.some((x) => x.id === plain.t.id && x.title === 'Opening hours') && (await raw(LOW, 'GET', `/api/threads/${plain.t.id}`)).status === 200);
  const found = await raw(LOW, 'GET', `/api/threads/search?q=${MARK.split('-')[0]}`);
  check('… its words are not found by searching their conversations', !JSON.stringify(found.body).includes(top.t.id), found.body);
  const everywhere = await raw(LOW, 'GET', `/api/search?q=${MARK.split('-')[0]}`);
  check('… nor by searching everywhere', !JSON.stringify(everywhere.body).includes(top.t.id) && !JSON.stringify(everywhere.body).includes('4.2 million'), everywhere.body);
  const job = await raw(LOW, 'GET', `/api/jobs/${top.j.id}`);
  check('… its work does not open', job.status === 403 && !JSON.stringify(job.body).includes(MARK), job.status);
  const transcript = await raw(LOW, 'GET', `/api/jobs/${top.j.id}/transcript`);
  check('… nor what the model was shown in it', transcript.status === 403, transcript.status);
  const file = await raw(LOW, 'GET', `/api/attachments/${made.id}`);
  check('… a Secret file its answer made does not open', file.status === 404 && !JSON.stringify(file.body).includes(MARK), file.status);
  const jobsBefore = S.listJobs({ threadId: top.t.id, limit: 50 }).length;
  const send = await raw(LOW, 'POST', '/api/chat', { threadId: top.t.id, prompt: 'Remind me of the amount.' });
  check('… it takes no more messages', send.status >= 400 && S.listJobs({ threadId: top.t.id, limit: 50 }).length === jobsBefore, send);
  const side = await raw(LOW, 'POST', '/api/chat', { sideOf: top.t.id, prompt: 'Remind me of the amount.' });
  check('… nor a side chat about it', side.status >= 400, side.status);
  const branch = await raw(LOW, 'POST', `/api/threads/${top.t.id}/branch`, {});
  check('… and is not copied into a branch', branch.status === 403, branch.status);
  const mtg = await raw(LOW, 'GET', `/api/meetings/${meeting.id}`);
  check('a Secret meeting of theirs does not open', mtg.status === 403 && !JSON.stringify(mtg.body).includes(MARK), mtg);
  const mtgs = ((await raw(LOW, 'GET', '/api/meetings')).body?.meetings || []) as any[];
  const mrow = mtgs.find((x) => x.id === meeting.id);
  check('… and is listed by its class alone, with nothing of what was said or agreed', !!mrow && !JSON.stringify(mrow).includes(MARK) && !JSON.stringify(mrow).includes('4.2 million'), mrow);
  const admin = await raw(AISHA, 'GET', `/api/threads/${top.t.id}`);
  check('an administrator cleared to Secret still reads it', admin.status === 200 && JSON.stringify(admin.body).includes(MARK), admin.status);
}

// ---- a file is read at the class it is given ---------------------------------------------------------------
// Text in a scan is read only by a model allowed the class the file is given as it is attached, and never below
// the conversation it goes into; raising it before it is sent reads it again at the new class.
{
  const zlib = await import('node:zlib');
  const A = await import('../server/attachments/store.ts');
  // A plain white picture large enough to be read.
  const png = (w: number, h: number, shade: number) => {
    const crc = (b: Buffer) => {
      let c = ~0;
      for (const x of b) {
        c ^= x;
        for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
      }
      return (~c >>> 0);
    };
    const chunk = (type: string, data: Buffer) => {
      const t = Buffer.concat([Buffer.from(type), data]);
      const len = Buffer.alloc(4);
      len.writeUInt32BE(data.length);
      const c = Buffer.alloc(4);
      c.writeUInt32BE(crc(t));
      return Buffer.concat([len, t, c]);
    };
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(w, 0);
    ihdr.writeUInt32BE(h, 4);
    ihdr[8] = 8;
    ihdr[9] = 0;
    const rows = Buffer.alloc((w + 1) * h, shade);
    for (let y = 0; y < h; y++) rows[y * (w + 1)] = 0;
    return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
  };
  const realFetch = globalThis.fetch;
  const seen = { cloud: 0, onbox: 0 };
  globalThis.fetch = (async (input: any, init?: any) => {
    const url = String(typeof input === 'string' ? input : input.url);
    const which = url.startsWith('http://vision-cloud.check/') ? 'cloud' : url.startsWith('http://vision-onbox.check/') ? 'onbox' : null;
    if (!which) return realFetch(input, init);
    seen[which]++;
    const sse = [`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: `Text read by ${which}` } }] })}`, `data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}`, 'data: [DONE]', ''].join('\n\n');
    return new Response(sse, { headers: { 'content-type': 'text/event-stream' } });
  }) as typeof fetch;
  // The stand-ins' made-up names are not ones Sullam can place inside the network, so the address is confirmed, as
  // an administrator saving such a connection types it.
  const conn = async (name: string, baseUrl: string, residency: string, maxClass: string) =>
    (await k.as(AISHA, 'POST', '/api/models/connections', { kind: 'openai-compatible', name, baseUrl, residency, maxClass, confirmAddress: new URL(baseUrl).hostname, alias: { name, model: 'vision-1', purpose: 'vision' } })) as any;
  const cloud = await conn('Cloud vision', 'http://vision-cloud.check/v1', 'global-cloud', 'internal');
  const onbox = await conn('On-site vision', 'http://vision-onbox.check/v1', 'client-network', 'secret');
  await k.as(AISHA, 'PUT', '/api/library/reading', { ocr: 'model', ocrAlias: cloud.alias.id });
  const cookie = await login(AISHA);
  let shade = 200;
  const upload = async (fields: Record<string, string>) => {
    const fd = new FormData();
    fd.append('file', new File([png(240, 80, shade++)], `scan-${shade}.png`, { type: 'image/png' }));
    for (const [key, v] of Object.entries(fields)) fd.append(key, v);
    const res = await app.fetch(new Request('http://x/api/attachments', { method: 'POST', headers: { cookie }, body: fd }));
    return { status: res.status, body: (await res.json().catch(() => null)) as any };
  };
  const delta = async (f: () => Promise<any>) => {
    const before = { ...seen };
    const r = await f();
    return { r, cloud: seen.cloud - before.cloud, onbox: seen.onbox - before.onbox };
  };

  const plain = await delta(() => upload({}));
  check('a scan attached as Internal is read by the model allowed Internal', plain.r.status === 200 && plain.cloud === 1 && plain.r.body.attachment.classification === 'internal', plain);
  const secret = await delta(() => upload({ classification: 'secret' }));
  check('a scan attached as Secret is never sent to a model allowed only Internal', secret.r.status === 200 && secret.cloud === 0 && secret.onbox === 1, secret);
  check('… and keeps the class it was given', secret.r.body?.attachment?.classification === 'secret', secret.r.body?.attachment?.classification);
  const t = S.createThread(AISHA, 'Tender review');
  S.insertJob({ user_id: AISHA, thread_id: t.id, title: 'Work', prompt: 'Work', origin: 'chat', rung: 'draft', data_class: 'confidential' } as any);
  const inConf = await delta(() => upload({ threadId: t.id }));
  check('a scan attached in a Confidential conversation is not sent to a model allowed only Internal', inConf.r.status === 200 && inConf.cloud === 0 && inConf.onbox === 1, inConf);
  const saraCookie = await login('u_sara');
  const fd = new FormData();
  fd.append('file', new File([png(240, 80, 90)], 'mine.png', { type: 'image/png' }));
  fd.append('classification', 'secret');
  const tooHigh = await app.fetch(new Request('http://x/api/attachments', { method: 'POST', headers: { cookie: saraCookie }, body: fd }));
  check('a file cannot be attached above the person’s clearance', tooHigh.status === 403, tooHigh.status);

  // Raised before it is sent: read again by a model allowed the new class.
  const id = plain.r.body.attachment.id;
  const raised = await delta(() => k.as(AISHA, 'PATCH', `/api/attachments/${id}`, { classification: 'secret' }));
  const row = A.getAttachment(id)!;
  check('raising a scan before it is sent reads it again with a model allowed the new class', raised.onbox === 1 && raised.cloud === 0 && row.meta?.readAt === 'secret', [raised.onbox, raised.cloud, row.meta?.readAt]);
  check('… and what the first model read is not kept', JSON.stringify(row.chunks || []).includes('onbox') && !JSON.stringify(row.chunks || []).includes('cloud'), row.chunks);
  // With no model allowed the new class, the earlier text goes and the file is sent without it.
  const again = await delta(() => upload({}));
  await k.as(AISHA, 'DELETE', `/api/models/connections/${onbox.connection.id}`);
  const raisedNone = await delta(() => k.as(AISHA, 'PATCH', `/api/attachments/${again.r.body.attachment.id}`, { classification: 'secret' }));
  const none = A.getAttachment(again.r.body.attachment.id)!;
  check('with no model allowed the new class, nothing the first model read is kept', raisedNone.cloud === 0 && !JSON.stringify(none.chunks || []).includes('cloud') && none.classification === 'secret', [raisedNone, none.chunks, none.classification]);

  await k.as(AISHA, 'PUT', '/api/library/reading', { ocr: 'builtin', ocrAlias: null });
  await k.as(AISHA, 'DELETE', `/api/models/connections/${cloud.connection.id}`);
  globalThis.fetch = realFetch;
}

// ---- conversations that are not one's own (#14) ---------------------------------------------------------------
{
  const A = await import('../server/attachments/store.ts');
  const KHALID = 'u_khalid';
  const MARK = 'heron-quartz';
  const rank = ['internal', 'confidential', 'secret'];
  // The same administrators as above (made there): cleared to Internal, Confidential and Secret.
  const ADMINS: [string, number][] = [['u_admin_low', 0], ['u_admin_mid', 1], [AISHA, 2]];
  const threads: Record<string, string> = {};
  const atts: Record<string, string> = {};
  const attachment = (threadId: string, messageId: string, cls: string) => {
    const a = A.insertAttachment({ user_id: KHALID, kind: 'text', name: `Notes on ${MARK}`, ext: '.txt', mime: 'text/plain', size: 40, sha256: `sha-${threadId}-${cls}`, path: null, url: null, final_url: null, title: null, doc_kind: 'text', chunks: [{ label: 'Part 1', text: `The notes on ${MARK}.` }], meta: null, classification: cls, library_doc: null } as any);
    A.linkAttachment(a.id, threadId, messageId);
    return a.id;
  };
  for (const c of rank) {
    const t = S.createThread(KHALID, `Talk about ${MARK} (${c})`);
    const j = S.insertJob({ user_id: KHALID, thread_id: t.id, title: 'Work', prompt: `Ask about ${MARK}`, origin: 'chat', rung: 'draft', data_class: c } as any);
    S.updateJob(j.id, { status: 'done', final_text: `The answer about ${MARK}.` });
    const q = S.addMessage({ threadId: t.id, role: 'user', content: `What about ${MARK}?`, jobId: j.id });
    S.addMessage({ threadId: t.id, role: 'assistant', content: `The answer about ${MARK}.`, jobId: j.id });
    threads[c] = t.id;
    atts[c] = attachment(t.id, q.id, 'internal');
  }
  const ROUTES = (c: string) => [`/api/threads/${threads[c]}`, `/api/threads/${threads[c]}/sides`, `/api/threads/${threads[c]}/files`];
  const viewedBy = (who: string, id: string) => all<any>("SELECT * FROM ledger WHERE action = 'thread.viewed' AND actor = ? AND subject = ?", who, id);

  {
    const got = await Promise.all(rank.flatMap((c) => [...ROUTES(c), `/api/attachments/${atts[c]}`].map((p) => raw(KHALID, 'GET', p))));
    // Above their clearance the conversation is closed; the Internal file they attached in it is still theirs.
    const want = [200, 200, 200, 200, 200, 200, 200, 200, 403, 403, 403, 200];
    check('the owner opens their own conversations, and the files in them, at every class their clearance covers', got.every((r, i) => r.status === want[i]), got.map((r) => r.status));
    check('and the owner reading them is not recorded', rank.every((c) => !viewedBy(KHALID, threads[c]).length));
  }

  for (const [id, clearedTo] of ADMINS) {
    const label = `an administrator cleared to ${rank[clearedTo]}`;
    // The live stream first: following a conversation is a reading of it too.
    const live = await open(id, rank.map((c) => `thread:${threads[c]}`).join(','));
    check(`${label}: the live stream takes only the conversations they may read`, rank.every((c, n) => live.topics().includes(`thread:${threads[c]}`) === n <= clearedTo), live.topics());
    await live.close();
    check(`${label}: following one live is written to the activity record`, rank.every((c, n) => viewedBy(id, threads[c]).length === (n <= clearedTo ? 1 : 0)), rank.map((c) => viewedBy(id, threads[c]).length));
    for (const [n, c] of rank.entries()) {
      const res = await Promise.all(ROUTES(c).map((p) => raw(id, 'GET', p)));
      const att = await raw(id, 'GET', `/api/attachments/${atts[c]}`);
      if (n <= clearedTo) {
        check(`${label} opens a ${c} conversation, its side chats, its files and a file in it`, res.every((r) => r.status === 200) && att.status === 200, [...res.map((r) => r.status), att.status]);
        const lines = viewedBy(id, threads[c]);
        check(`${label}: the reading is one line in the activity record, naming whose and the class, never the title or what was said`, lines.length === 1 && !JSON.stringify(lines).includes(MARK) && lines[0].summary.includes(getUserById(KHALID)!.name) && lines[0].summary.includes(c[0].toUpperCase() + c.slice(1)), lines);
      } else {
        check(`${label} is refused a ${c} conversation on every route (403), and the file in it`, res.every((r) => r.status === 403) && att.status === 404, [...res.map((r) => r.status), att.status]);
        check(`${label} is shown nothing of the ${c} conversation`, [...res, att].every((r) => !r.text.includes(MARK)), [...res, att].find((r) => r.text.includes(MARK))?.text.slice(0, 200));
        check(`${label}: nothing is recorded as read`, !viewedBy(id, threads[c]).length);
      }
    }
  }

  // Changing or removing a file in someone else's conversation is refused, and is not written down as a reading.
  {
    const t = S.createThread(KHALID, 'Untouched');
    const m = S.addMessage({ threadId: t.id, role: 'user', content: 'Hello' });
    const att = attachment(t.id, m.id, 'internal');
    const tries = await Promise.all([raw(AISHA, 'DELETE', `/api/attachments/${att}`), raw(AISHA, 'PATCH', `/api/attachments/${att}`, { classification: 'public' }), raw(AISHA, 'POST', `/api/attachments/${att}/to-library`, {})]);
    check('an administrator cannot change or remove a file in another person’s conversation', tries.every((r) => r.status === 403 || r.status === 404) && !!A.getAttachment(att), tries.map((r) => r.status));
    check('and trying is not recorded as reading the conversation', !viewedBy(AISHA, t.id).length);
  }

  // A file above the administrator's clearance stays closed in a conversation they may read.
  {
    const t = S.createThread(KHALID, 'A plain talk');
    const m = S.addMessage({ threadId: t.id, role: 'user', content: 'See the file' });
    const att = attachment(t.id, m.id, 'secret');
    const r = await raw('u_admin_mid', 'GET', `/api/attachments/${att}`);
    check('a Secret file in a conversation an administrator cleared to Confidential may read is not opened', r.status === 404 && !r.text.includes(MARK), r.status);
  }

  // A branch cut before the sensitive answer is Internal, but does not name the conversation it came from.
  {
    const t = S.createThread(KHALID, `Parent about ${MARK}`);
    const j1 = S.insertJob({ user_id: KHALID, thread_id: t.id, title: 'Work', prompt: 'First', origin: 'chat', rung: 'draft', data_class: 'internal' } as any);
    S.addMessage({ threadId: t.id, role: 'user', content: 'First', jobId: j1.id });
    const a1 = S.addMessage({ threadId: t.id, role: 'assistant', content: 'First answer', jobId: j1.id });
    S.insertJob({ user_id: KHALID, thread_id: t.id, title: 'Work', prompt: 'Second', origin: 'chat', rung: 'draft', data_class: 'secret' } as any);
    const early = S.createThread(KHALID, 'A branch', null, { kind: 'branch', parentId: t.id, branchSeq: a1.seq });
    S.copyMessages(t.id, early.id, a1.seq);
    const r = await raw('u_admin_low', 'GET', `/api/threads/${early.id}`);
    check('an administrator cleared to Internal opens an Internal branch of a Secret conversation without its parent', r.status === 200 && r.body?.parent === null && !r.text.includes(MARK), { status: r.status, parent: r.body?.parent });
    const top = await raw(AISHA, 'GET', `/api/threads/${early.id}`);
    check('one cleared for the parent sees which conversation it came from', top.body?.parent?.id === t.id, top.body?.parent);
  }

  // A side chat can reach a higher class than the conversation it was asked beside. Someone else reading the
  // conversation is shown only the side chats they may open too, on its page and in its list of side chats.
  {
    const t = S.createThread(KHALID, `Beside ${MARK}`);
    const j = S.insertJob({ user_id: KHALID, thread_id: t.id, title: 'Work', prompt: 'Plain', origin: 'chat', rung: 'draft', data_class: 'internal' } as any);
    S.addMessage({ threadId: t.id, role: 'user', content: 'Plain', jobId: j.id });
    const side = S.createThread(KHALID, `Aside on the ${MARK} bid`, null, { kind: 'side', parentId: t.id });
    const sj = S.insertJob({ user_id: KHALID, thread_id: side.id, title: 'Work', prompt: 'Aside', origin: 'chat', rung: 'draft', data_class: 'secret' } as any);
    S.addMessage({ threadId: side.id, role: 'user', content: 'Aside', jobId: sj.id });
    const named = (r: any) => JSON.stringify(r.body?.sides || []).includes(side.id) || r.text.includes(`Aside on the ${MARK}`);
    const low = [await raw('u_admin_low', 'GET', `/api/threads/${t.id}`), await raw('u_admin_low', 'GET', `/api/threads/${t.id}/sides`)];
    check('an administrator cleared to Internal opens an Internal conversation that has a Secret side chat', low.every((r) => r.status === 200), low.map((r) => r.status));
    check('… and is not shown that side chat, on the page or in the list of side chats', !low.some(named));
    check('… nor opens it', (await raw('u_admin_low', 'GET', `/api/threads/${side.id}`)).status === 403);
    const top = [await raw(AISHA, 'GET', `/api/threads/${t.id}`), await raw(AISHA, 'GET', `/api/threads/${t.id}/sides`)];
    check('an administrator cleared to Secret is shown it', top.every((r) => r.status === 200 && named(r)));
    const own = [await raw(KHALID, 'GET', `/api/threads/${t.id}`), await raw(KHALID, 'GET', `/api/threads/${t.id}/sides`)];
    check('its owner is shown it', own.every((r) => r.status === 200 && named(r)));
  }

  // Nobody else opens it, whatever their clearance: an auditor, a colleague.
  {
    const res = await Promise.all(['u_omar', NOURA].flatMap((id) => ROUTES('internal').map((p) => raw(id, 'GET', p))));
    check('someone who is not an administrator gets "not found"', res.every((r) => r.status === 404) && !viewedBy('u_omar', threads.internal).length && !viewedBy(NOURA, threads.internal).length, res.map((r) => r.status));
  }

  // A conversation brought in from another assistant's export stays its owner's alone.
  {
    const t = S.createThread(KHALID, 'Brought in');
    run("UPDATE threads SET imported_from = 'chatgpt' WHERE id = ?", t.id);
    const res = await Promise.all([`/api/threads/${t.id}`, `/api/threads/${t.id}/files`].map((p) => raw(AISHA, 'GET', p)));
    check('an imported conversation is "not found" for an administrator cleared to Secret, and not recorded', res.every((r) => r.status === 404) && !viewedBy(AISHA, t.id).length, res.map((r) => r.status));
  }

  // A conversation that rises above a listener's clearance while they follow it: nothing more of it is sent.
  {
    const t = S.createThread(KHALID, 'Talk that rises');
    S.insertJob({ user_id: KHALID, thread_id: t.id, title: 'Work', prompt: 'Work', origin: 'chat', rung: 'draft', data_class: 'internal' } as any);
    const follower = await open('u_admin_low', `thread:${t.id}`);
    const owner = await open(KHALID, `thread:${t.id}`);
    check('an administrator cleared to Internal follows an Internal conversation', follower.topics().includes(`thread:${t.id}`));
    publish(`thread:${t.id}`, 'message', { n: 1, words: 'while it was internal' });
    await follower.read((s) => /"n":1/.test(s));
    S.raiseThreadClass(t.id, 'confidential');
    publish(`thread:${t.id}`, 'message', { n: 2, words: 'after it rose' });
    await owner.read((s) => /"n":2/.test(s));
    await follower.read((s) => /"n":2/.test(s), 600);
    check('what was sent before the conversation rose arrived', /while it was internal/.test(follower.text()));
    check('once it rises above their clearance, nothing more of it is sent; its owner hears it', !/after it rose/.test(follower.text()) && /after it rose/.test(owner.text()), follower.text().slice(-300));
    await follower.close();
    await owner.close();
  }
}

// ---- files Sullam makes ------------------------------------------------------------------------------------------
{
  const A = await import('../server/attachments/store.ts');
  const { addMade, MADE_CLASS_BACKFILL } = await import('../server/attachments/service.ts');
  const MARK = 'kestrel-ledger';
  const madeIn = (jobId: string) => all<any>("SELECT * FROM attachments WHERE json_extract(meta_json, '$.madeBy') = ?", jobId).map((r) => A.getAttachment(r.id)!);
  const make = [{ name: 'create_file', arguments: { name: 'Brief.md', content: `# Brief\nThe terms for ${MARK}.` } }];

  // In a conversation, through the model: a file made after reading a Confidential attachment is Confidential.
  k.script('made1', make);
  const memo = (await k.as(NOURA, 'POST', '/api/attachments/text', { text: `Board memo on ${MARK}: the terms.`, name: 'memo' })).attachment;
  await k.as(NOURA, 'PATCH', `/api/attachments/${memo.id}`, { classification: 'confidential' });
  const run1 = await k.chat(NOURA, '[K:made1] Make a brief of the memo', undefined, { attachments: [memo.id] });
  const [conf] = madeIn(run1.jobId);
  check('work that read a Confidential file is Confidential', run1.job.data_class === 'confidential', run1.job.data_class);
  check('a file it makes with create_file is stored as Confidential, not Internal', conf?.classification === 'confidential', conf?.classification);
  const brief = (await k.as(NOURA, 'GET', `/api/attachments/${conf.id}`)).attachment;
  check('and its card says so, with the class it came from', brief.classification === 'confidential' && brief.inherited === 'confidential', brief);

  // Work that stayed Internal makes an Internal file, as before.
  k.script('made2', make);
  const run2 = await k.chat(NOURA, '[K:made2] Make a brief');
  const [plain] = madeIn(run2.jobId);
  check('a file made in work that stayed Internal is Internal, with nothing inherited', run2.job.data_class === 'internal' && plain?.classification === 'internal' && !(await k.as(NOURA, 'GET', `/api/attachments/${plain.id}`)).attachment.inherited, [run2.job.data_class, plain?.classification]);

  // run_code keeps its files through the same door (addMade): Secret work makes a Secret file.
  {
    const t = S.createThread(AISHA, 'Numbers');
    const j = S.insertJob({ user_id: AISHA, thread_id: t.id, title: 'Work', prompt: 'Work', origin: 'chat', rung: 'draft', data_class: 'secret' } as any);
    const a = await addMade(getUserById(AISHA)!, { name: 'totals.csv', buf: Buffer.from(`item,amount\n${MARK},7\n`), text: '' }, j.id);
    check('a file made in Secret work is Secret', a.classification === 'secret' && a.meta?.inherited === 'secret', a.classification);
    // An Internal step in a conversation that already reached Confidential: what it makes may carry what was said.
    const t2 = S.createThread(NOURA, 'Follow-up');
    S.insertJob({ user_id: NOURA, thread_id: t2.id, title: 'Work', prompt: 'Earlier', origin: 'chat', rung: 'draft', data_class: 'confidential' } as any);
    const j2 = S.insertJob({ user_id: NOURA, thread_id: t2.id, title: 'Work', prompt: 'Now', origin: 'chat', rung: 'draft', data_class: 'internal' } as any);
    const b = await addMade(getUserById(NOURA)!, { name: 'notes.md', buf: Buffer.from(`# Notes on ${MARK}`), text: '' }, j2.id);
    check('a file made in a Confidential conversation is Confidential, even from a later Internal step', b.classification === 'confidential', b.classification);
  }

  // Marking it lower is a decision of its own: it asks why, and the record keeps it as a lowering.
  {
    const r = await raw(NOURA, 'PATCH', `/api/attachments/${conf.id}`, { classification: 'internal' });
    check('marking a Confidential made file Internal without a reason is refused, and says why', r.status === 400 && /made from work that was Confidential|صُنع هذا الملف من عمل مصنّف سري\./.test(r.body?.error || ''), r);
    check('… and it stays Confidential', A.getAttachment(conf.id)!.classification === 'confidential');
    const ok = await raw(NOURA, 'PATCH', `/api/attachments/${conf.id}`, { classification: 'internal', reason: 'Only the public headings are left in it' });
    const line = all<any>("SELECT * FROM ledger WHERE action = 'attachment.lowered' AND subject = ?", conf.id);
    check('with a reason it is lowered', ok.status === 200 && ok.body?.attachment?.classification === 'internal', ok);
    check('and the activity record says it was lowered, from what, to what and why', line.length === 1 && /from Confidential to Internal/.test(line[0].summary) && /public headings/.test(line[0].summary), line[0]?.summary);
    const shown = (await k.as(NOURA, 'GET', `/api/threads/${run1.threadId}`)).messages.flatMap((m: any) => m.attachments || []).find((x: any) => x.id === conf.id);
    check('the card under the answer shows the class it has now', shown?.classification === 'internal' && shown?.inherited === 'confidential', shown);
    const up = await raw(NOURA, 'PATCH', `/api/attachments/${conf.id}`, { classification: 'confidential' });
    check('raising it back needs no reason', up.status === 200 && up.body?.attachment?.classification === 'confidential');
  }

  // Into the Library: it keeps its class; above Internal it is the person's alone unless they choose everyone.
  {
    const d1 = await raw(NOURA, 'POST', `/api/attachments/${conf.id}/to-library`, {});
    const doc1 = all<any>('SELECT * FROM kb_documents WHERE id = ?', d1.body?.document?.id)[0];
    check('filed into the Library with no choice made, a Confidential made file stays Confidential and is the person’s alone', d1.status === 200 && doc1?.classification === 'confidential' && JSON.parse(doc1?.acl_json || '[]').join() === `user:${NOURA}`, [d1.status, doc1?.classification, doc1?.acl_json]);
    const d2 = await raw(NOURA, 'POST', `/api/attachments/${conf.id}/to-library`, { access: 'all' });
    const doc2 = all<any>('SELECT * FROM kb_documents WHERE id = ?', d2.body?.document?.id)[0];
    check('filed for everyone, it keeps its class', d2.status === 200 && doc2?.classification === 'confidential', [d2.status, doc2?.classification]);
    const sara = await raw(SARA, 'GET', `/api/library/file/${d2.body?.document?.id}`);
    check('someone cleared only to Internal cannot open its Library copy', sara.status === 404 && !String(sara.text).includes(MARK), sara.status);
    const own = await raw(NOURA, 'GET', `/api/library/file/${d2.body?.document?.id}`);
    check('its owner can', own.status === 200 && String(own.text).includes(MARK), own.status);
    const d3 = await raw(NOURA, 'POST', `/api/attachments/${plain.id}/to-library`, {});
    const doc3 = all<any>('SELECT * FROM kb_documents WHERE id = ?', d3.body?.document?.id)[0];
    check('an Internal file filed with no choice made is for everyone, as before', d3.status === 200 && JSON.parse(doc3?.acl_json || '[]').join() === 'all', doc3?.acl_json);
  }

  // Files made before this rule: each takes the class its work reached.
  {
    const j = S.insertJob({ user_id: NOURA, thread_id: null, title: 'Work', prompt: 'Old', origin: 'chat', rung: 'draft', data_class: 'confidential' } as any);
    const old = A.insertAttachment({ user_id: NOURA, kind: 'file', name: 'old.md', ext: '.md', mime: 'text/markdown', size: 10, sha256: 'old', path: null, url: null, final_url: null, title: null, doc_kind: 'md', chunks: [], meta: { made: true, madeBy: j.id }, classification: 'internal', library_doc: null });
    const kept = A.insertAttachment({ user_id: NOURA, kind: 'file', name: 'kept.md', ext: '.md', mime: 'text/markdown', size: 10, sha256: 'kept', path: null, url: null, final_url: null, title: null, doc_kind: 'md', chunks: [], meta: { made: true, madeBy: run2.jobId }, classification: 'internal', library_doc: null });
    run(MADE_CLASS_BACKFILL);
    check('a file made earlier in Confidential work is raised to Confidential', A.getAttachment(old.id)!.classification === 'confidential' && A.getAttachment(old.id)!.meta?.inherited === 'confidential', A.getAttachment(old.id));
    check('one made in Internal work is left as it was', A.getAttachment(kept.id)!.classification === 'internal');

    // Its Library copy, filed for everyone before the rule while the file still read Internal, takes the file's class
    // too; a copy of a file made in Internal work, and one filed from the person's own upload, are left as they were.
    const own = A.insertAttachment({ user_id: NOURA, kind: 'file', name: 'mine.md', ext: '.md', mime: 'text/markdown', size: 10, sha256: 'mine', path: null, url: null, final_url: null, title: null, doc_kind: 'md', chunks: [], meta: {}, classification: 'confidential', library_doc: null } as any);
    const copy = (id: string, from: string) =>
      run(
        "INSERT INTO kb_documents (id, family, title, collection, kind, classification, acl_json, source, meta_json, created_by, created_at) VALUES (?, ?, ?, 'Guides', 'md', 'internal', '[\"all\"]', 'upload', ?, ?, ?)",
        id, id, `Copy of ${from}`, JSON.stringify({ source: { attachment: from } }), NOURA, new Date().toISOString(),
      );
    copy('doc_copy_old', old.id);
    copy('doc_copy_kept', kept.id);
    copy('doc_copy_own', own.id);
    const { LIBRARY_COPY_BACKFILL } = await import('../server/attachments/service.ts');
    run(LIBRARY_COPY_BACKFILL);
    (await import('../server/kb/store.ts')).invalidate();
    const cls = (id: string) => all<any>('SELECT classification FROM kb_documents WHERE id = ?', id)[0]?.classification;
    check('a Library copy filed earlier from that file is raised to Confidential', cls('doc_copy_old') === 'confidential', cls('doc_copy_old'));
    const sara = await raw(SARA, 'GET', '/api/library/file/doc_copy_old');
    check('… so someone cleared only to Internal no longer opens it', sara.status === 404, sara.status);
    check('a copy of a file made in Internal work, and one of the person’s own file, are left as they were', cls('doc_copy_kept') === 'internal' && cls('doc_copy_own') === 'internal', [cls('doc_copy_kept'), cls('doc_copy_own')]);
  }
}

// ---- letters keep the class of what they were written from ---------------------------------------------------------
// A letter about a Confidential record is Confidential wherever it waits: on the card that asks to send it, even when
// the work asking had read nothing else above Internal, and in the outbox it is queued in. A record's own message
// queued in its outbox keeps the record's class too, and a letter about an Internal record stays Internal.
{
  const { createRecord } = await import('../server/records.ts');
  const Desk = await import('../server/desks/store.ts');
  const { insertOutbox } = await import('../server/modules/store.ts');
  const MARK = 'Heron Wharf Chandlery';
  const conf = createRecord({ module: 'inquiries', entity: 'inquiry', data: { ref: 'INQ-CLS-0001', subject: `Permit for ${MARK}` }, classification: 'confidential' }, { by: NOURA, silent: true } as any);
  const open = createRecord({ module: 'inquiries', entity: 'inquiry', data: { ref: 'INQ-CLS-0002', subject: 'Permit for a kiosk' }, classification: 'internal' }, { by: NOURA, silent: true } as any);
  const rvConf = Desk.insertReview({ desk_id: 'licensing', task_id: 'new-licence-review', kind: 'reply', assignee: `user:${NOURA}`, letter_en: `Dear applicant of ${MARK}`, ref: 'INQ-CLS-0001', record_id: conf.id });
  const rvOpen = Desk.insertReview({ desk_id: 'licensing', task_id: 'new-licence-review', kind: 'reply', assignee: `user:${NOURA}`, letter_en: 'Dear applicant', ref: 'INQ-CLS-0002', record_id: open.id });
  const cards: any[] = [];
  const keep = (_kind: string, x: any) => (cards.push(x), { decision: 'approve' });
  k.script('letter1', [{ name: 'send_letter', arguments: { id: rvConf.id } }]);
  const r1 = await k.chat(NOURA, '[K:letter1] Send the letter', keep as any);
  const card = cards.find((x) => x.tool === 'send_letter');
  check('a letter about a Confidential record asks to be sent on a card marked Confidential', !!card && card.data_class === 'confidential', { card: card && { tool: card.tool, data_class: card.data_class }, steps: r1.steps.map((x: any) => [x.tool, x.status]) });
  const stored = all<any>('SELECT data_class FROM approvals WHERE id = ?', card?.id)[0];
  check('… and the card keeps that class after it is decided', stored?.data_class === 'confidential', stored);
  const queued = all<any>('SELECT * FROM desk_outbox WHERE review_id = ?', rvConf.id)[0];
  check('the letter waits in the outbox as Confidential', queued?.data_class === 'confidential', queued && { data_class: queued.data_class });
  const desk = (await raw(NOURA, 'GET', '/api/desks/licensing')).body;
  const item = (desk?.outbox || []).find((o: any) => o.review_id === rvConf.id);
  check('… and the desk page shows it so', item?.data_class === 'confidential', item && { data_class: item.data_class });

  cards.length = 0;
  k.script('letter2', [{ name: 'send_letter', arguments: { id: rvOpen.id } }]);
  await k.chat(NOURA, '[K:letter2] Send the letter', keep as any);
  const plainCard = cards.find((x) => x.tool === 'send_letter');
  const plainOut = all<any>('SELECT data_class FROM desk_outbox WHERE review_id = ?', rvOpen.id)[0];
  check('a letter about an Internal record from Internal work stays Internal on its card and in the outbox', plainCard?.data_class === 'internal' && plainOut?.data_class === 'internal', { card: plainCard?.data_class, out: plainOut });

  const msg = insertOutbox({ record_id: conf.id, module: 'inquiries', tool: 'reply', kind: 'email', to_addr: 'owner@heron.example', subject: 'Your permit', body: `About ${MARK}`, body_ar: null, status: 'draft', by: NOURA, by_type: 'user', run_id: null, job_id: null } as any);
  const rec = (await raw(NOURA, 'GET', `/api/records/${conf.id}`)).body;
  const shown = (rec?.outbox || []).find((o: any) => o.id === msg.id);
  check('a message in a Confidential record’s outbox is Confidential, and the record page shows it so', all<any>('SELECT data_class FROM record_outbox WHERE id = ?', msg.id)[0]?.data_class === 'confidential' && shown?.data_class === 'confidential', shown && { data_class: shown.data_class });
}

k.done('clearance-check');
