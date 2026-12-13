// Meetings, end to end on the server: no meeting without the consent line, the transcript kept line by
// line (and corrected), every answer in the meeting's conversation reading the transcript, the notes
// written when it ends and the person's own edits kept, resume, owner-only access, ledger entries, and
// the spoken request after the assistant's name. What is said in a meeting is outside text, a request heard
// there is not the person's own words, and one heard through this computer's sound waits for a tap.
// Usage: SULLAM_DEMO_FAST=1 node --import tsx scripts/meeting-check.mts
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.SULLAM_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'sullam-meeting-data-'));
process.env.SULLAM_PACK_DIR ??= 'packs/demo-municipal';
process.env.SULLAM_DEMO_FAST ??= '1';
process.env.SULLAM_MAX_JOBS_PER_PERSON = '0';
// The speech model on this computer, which dictation falls back to, starts hidden: the checks below put a
// stand-in there when they want one, so they read the same on a Mac that has Whisper and on CI.
const modelsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sullam-meeting-models-'));
process.env.SULLAM_MODELS_DIR = modelsDir;

const { boot } = await import('../server/boot.ts');
const app = await boot({ quiet: true });
const { all } = await import('../server/db.ts');
const { threadContext } = await import('../server/agent/api.ts');
const { parseNotes, transcriptText, clock } = await import('../server/meetings/routes.ts');
const { askFromLine, spokenRequest } = await import('../web/pages/home/meeting-words.ts');
const { outsideSources } = await import('../server/agent/outside.ts');
const { knownAddress, personSaid } = await import('../server/agent/addresses.ts');
const { mayGrant } = await import('../server/agent/decisions.ts');
const { tidyPhrase } = await import('../server/kb/transcribe.ts');

let failures = 0;
function check(label: string, ok: boolean, extra?: any) {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${!ok && extra !== undefined ? '  ' + JSON.stringify(extra).slice(0, 700) : ''}`);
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
async function as(user: string, method: string, p: string, body?: any) {
  const r = await raw(user, method, p, body);
  if (r.status >= 400) throw new Error(`${user} ${method} ${p} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
}
const ME = 'u_noura';
// Not an admin, and an admin would not see someone else's meeting either.
const OTHER = 'u_sara';
const meeting = (id: string) => as(ME, 'GET', `/api/meetings/${id}`).then((r) => r.meeting);
async function until<T>(get: () => Promise<T>, ok: (v: T) => boolean, what: string): Promise<T> {
  for (let i = 0; i < 600; i++) {
    const v = await get();
    if (ok(v)) return v;
    await sleep(15);
  }
  throw new Error(`timed out waiting for ${what}`);
}
const answerTo = async (threadId: string, jobId: string) => {
  await until(() => as(ME, 'GET', `/api/jobs/${jobId}`), (d: any) => ['done', 'failed', 'stopped'].includes(d.job.status), 'the answer');
  const t = await as(ME, 'GET', `/api/threads/${threadId}`);
  return String(t.messages.find((m: any) => m.role === 'assistant' && m.job_id === jobId)?.content || '');
};

// ---- 1. Consent first ------------------------------------------------------------------------------
{
  const r = await raw(ME, 'POST', '/api/meetings', { title: 'No consent' });
  check('a meeting does not start without the consent line', r.status === 400 && /transcribed/.test(r.body?.error || ''), r);
  const r2 = await raw(ME, 'POST', '/api/meetings', { title: 'Truthy consent', consent: 'yes' });
  check('consent must be exactly true', r2.status === 400, r2.status);
}

// ---- 2. Start, transcript, corrections ---------------------------------------------------------------
const started = await as(ME, 'POST', '/api/meetings', { title: 'Weekly planning', consent: true });
const id: string = started.meeting.id;
check('a meeting starts live with an empty transcript', started.meeting.status === 'live' && Array.isArray(started.meeting.lines) && started.meeting.lines.length === 0, started.meeting);
{
  const threads = await as(ME, 'GET', '/api/threads');
  const th = (threads.threads || threads).find?.((t: any) => t.id === id);
  check('the meeting is also a conversation of kind meeting', th?.kind === 'meeting', th);
  const untitled = await as(ME, 'POST', '/api/meetings', { consent: true });
  // The name follows the person's language (this demo person reads Arabic).
  check('a meeting without a name gets a dated one', /^(Meeting|اجتماع) \S/.test(untitled.meeting.title), untitled.meeting.title);
  await as(ME, 'PATCH', `/api/threads/${untitled.meeting.id}`, { archived: true });
  const list = await as(ME, 'GET', '/api/meetings');
  check('an archived meeting leaves the list', !list.meetings.some((m: any) => m.id === untitled.meeting.id) && list.meetings.some((m: any) => m.id === id), list.meetings.map((m: any) => m.id));
}

const said = [
  'Good morning, let us start with the budget for the spring campaign.',
  'The budget is forty thousand and we decided to go with the smaller agency.',
  'Omar will send the brief to the agency by Thursday.',
  'We still need to pick a launch date for the campaign.',
  'Layla will draft the social posts next week.',
];
const lineIds: string[] = [];
for (const [i, text] of said.entries()) {
  const r = await as(ME, 'POST', `/api/meetings/${id}/lines`, { text, lang: 'en', at: 5000 + i * 20000 });
  lineIds.push(r.line.id);
}
{
  const m = await meeting(id);
  check('lines are kept in order with their times', m.lines.length === 5 && m.lines[0].at === 5000 && m.lines[4].text.startsWith('Layla'), m.lines);
  const empty = await raw(ME, 'POST', `/api/meetings/${id}/lines`, { text: '   ' });
  check('an empty line is refused', empty.status === 400, empty);
  const bad = await raw(ME, 'POST', `/api/meetings/${id}/lines`, { text: 'Hello', lang: 'english<script>' });
  check('a malformed language is dropped, the line kept', bad.status === 200 && bad.body.line.lang === null, bad.body);
  await as(ME, 'PATCH', `/api/meetings/${id}/lines/${bad.body.line.id}`, { text: '' });
  const fixed = await as(ME, 'PATCH', `/api/meetings/${id}/lines/${lineIds[3]}`, { text: 'We still need to pick a launch date for the spring campaign.' });
  check('a corrected line is marked as edited', fixed.line.edited === true && /spring campaign/.test(fixed.line.text), fixed);
  const after = await meeting(id);
  check('an emptied line is removed', after.lines.length === 5 && !after.lines.some((l: any) => l.text === 'Hello'), after.lines.map((l: any) => l.text));
  const wrongLine = await raw(ME, 'PATCH', `/api/meetings/${id}/lines/ml_nope`, { text: 'x' });
  check('a line of another meeting is not found', wrongLine.status === 404, wrongLine);
}

// ---- 3. Answers in the meeting read the transcript ----------------------------------------------------
{
  const ctx = threadContext(id, ME) || '';
  check('the conversation context holds the transcript', ctx.includes('<transcript>') && ctx.includes('[0:05] Good morning') && ctx.includes('is in right now'), ctx.slice(0, 400));
  check('another person gets no transcript for this conversation', !threadContext(id, OTHER), threadContext(id, OTHER)?.slice(0, 100));
  const asked = await as(ME, 'POST', `/api/meetings/${id}/lines`, { text: 'Sullam, what did we say about the budget?', asked: true });
  check('a spoken request is kept as an asked line', asked.line.asked === true, asked.line);
  const r = await as(ME, 'POST', '/api/chat', { threadId: id, prompt: 'what did we say about the budget?' });
  check('a question in the meeting stays in its conversation', r.threadId === id, r);
  const answer = await answerTo(id, r.jobId);
  check('the answer is drawn from the transcript', /forty thousand/.test(answer) && !/Sullam, what did we say/.test(answer), answer);
}

// ---- 4. Ending writes the notes --------------------------------------------------------------------
{
  const ended = await as(ME, 'POST', `/api/meetings/${id}/end`);
  check('ending marks the meeting ended', ended.meeting.status === 'ended' && !!ended.meeting.endedAt, ended.meeting);
  const late = await raw(ME, 'POST', `/api/meetings/${id}/lines`, { text: 'After the end' });
  check('no lines are added to an ended meeting', late.status === 409, late);
  const m = await until(() => meeting(id), (x: any) => x.wrap !== 'writing' && (!!x.summary || !!x.wrapError), 'the notes');
  check('the notes are written from the transcript', !!m.summary && !m.wrapError, m);
  check('decisions are picked out', m.decisions.some((d: string) => /smaller agency/.test(d)), m.decisions);
  const omar = m.actions.find((a: any) => /brief/.test(a.text));
  check('action items carry who and when', !!omar && /Omar/.test(omar.owner) && /Thursday/i.test(omar.due) && omar.done === false && !!omar.id, m.actions);
  check('the notes remember how many lines they cover', m.notesLines === 6 && m.notesEdited === false, m);
  const again = await as(ME, 'POST', `/api/meetings/${id}/end`);
  check('ending twice changes nothing', again.meeting.endedAt === m.endedAt, again.meeting);

  // The person's edits
  const actions = m.actions.map((a: any) => (a === omar ? { ...a, done: true } : a));
  const edited = await as(ME, 'PATCH', `/api/meetings/${id}`, { summary: 'My own summary.', actions, decisions: [...m.decisions, '  ', 'Launch in April'] });
  check('edits to the notes are saved and marked', edited.meeting.summary === 'My own summary.' && edited.meeting.notesEdited === true && edited.meeting.decisions.includes('Launch in April') && !edited.meeting.decisions.includes(''), edited.meeting);
  check('an action item keeps its id when ticked', edited.meeting.actions.find((a: any) => a.id === omar.id)?.done === true, edited.meeting.actions);
  const renamed = await as(ME, 'PATCH', `/api/meetings/${id}`, { title: 'Spring campaign planning' });
  const th = await as(ME, 'GET', `/api/threads/${id}`);
  check('renaming the meeting renames its conversation', renamed.meeting.title === 'Spring campaign planning' && th.thread.title === 'Spring campaign planning', th.thread);
  const noName = await raw(ME, 'PATCH', `/api/meetings/${id}`, { title: '  ' });
  check('a meeting cannot lose its name', noName.status === 400, noName);
  const ended2 = threadContext(id, ME) || '';
  check('after the end, answers read the notes as well', ended2.includes('<meeting_notes>') && ended2.includes('My own summary.') && ended2.includes('held'), ended2.slice(-400));
}

// ---- 5. Resume, end again: the person's notes are kept ---------------------------------------------
{
  const resumed = await as(ME, 'POST', `/api/meetings/${id}/resume`);
  check('resume opens the meeting again', resumed.meeting.status === 'live' && resumed.meeting.endedAt === null, resumed.meeting);
  await as(ME, 'POST', `/api/meetings/${id}/lines`, { text: 'One more thing: Layla will also book the photographer by Friday.' });
  await as(ME, 'POST', `/api/meetings/${id}/end`);
  await sleep(60);
  const m = await meeting(id);
  check('ending again keeps notes the person rewrote', m.summary === 'My own summary.' && m.wrap === null, m);
  check('the notes say the transcript has grown', m.lines.length > m.notesLines, { lines: m.lines.length, notesLines: m.notesLines });
  await as(ME, 'POST', `/api/meetings/${id}/notes`);
  const re = await until(() => meeting(id), (x: any) => x.wrap !== 'writing' && x.notesLines === x.lines.length, 'the notes written again');
  check('"write again" rewrites them from the whole transcript', re.summary !== 'My own summary.' && re.notesEdited === false && re.actions.some((a: any) => /photographer/.test(a.text)), re);
}

// ---- 6. Nothing heard -------------------------------------------------------------------------------
{
  const quiet = await as(ME, 'POST', '/api/meetings', { title: 'Quiet', consent: true, computerSound: true });
  check('computer sound is remembered', quiet.meeting.computerSound === true, quiet.meeting);
  const e = await as(ME, 'POST', `/api/meetings/${quiet.meeting.id}/end`);
  check('a meeting where nothing was heard says so', /Nothing was heard/.test(e.meeting.wrapError || ''), e.meeting);
  const answer = await answerTo(quiet.meeting.id, (await as(ME, 'POST', '/api/chat', { threadId: quiet.meeting.id, prompt: 'Summarise this meeting so far' })).jobId);
  check('asking about an empty meeting is answered plainly', /Nothing has been said/.test(answer), answer);
}

// ---- 7. Only the owner -------------------------------------------------------------------------------
{
  for (const [method, p, body] of [
    ['GET', `/api/meetings/${id}`],
    ['PATCH', `/api/meetings/${id}`, { title: 'Mine now' }],
    ['POST', `/api/meetings/${id}/lines`, { text: 'Injected' }],
    ['POST', `/api/meetings/${id}/end`],
    ['POST', `/api/meetings/${id}/resume`],
    ['POST', `/api/meetings/${id}/notes`],
  ] as [string, string, any?][]) {
    const r = await raw(OTHER, method, p, body);
    check(`another person: ${method} ${p.replace(id, ':id')} is not found`, r.status === 404, r);
  }
  const list = await as(OTHER, 'GET', '/api/meetings');
  check('another person does not list this meeting', !list.meetings.some((m: any) => m.id === id), list.meetings.length);
  const chat = await raw(OTHER, 'POST', '/api/chat', { threadId: id, prompt: 'What was said?' });
  check('another person cannot ask in this meeting', chat.status >= 400, chat.status);
}

// ---- 8. Ledger ---------------------------------------------------------------------------------------
{
  const rows = all<{ action: string; summary: string }>("SELECT action, summary FROM ledger WHERE subject = ? AND action LIKE 'meeting.%' ORDER BY rowid", id);
  check('the ledger has the start and each end', rows[0]?.action === 'meeting.started' && rows.filter((r) => r.action === 'meeting.ended').length === 2, rows);
  check('the start entry records the consent', /confirmed everyone was told/.test(rows[0]?.summary || ''), rows[0]);
  check('the ledger keeps no words that were said', !rows.some((r) => /forty thousand|photographer/.test(r.summary)), rows);
}

// ---- 9. What is said in a meeting is not only the person's -------------------------------------------------
{
  const room = (await as(ME, 'POST', '/api/meetings', { title: 'Supplier review', consent: true })).meeting.id;
  check('a meeting with nothing heard yet has read nothing from outside', outsideSources(room).length === 0, outsideSources(room));
  await as(ME, 'POST', `/api/meetings/${room}/lines`, { text: 'Let us go through the supplier list.', heard: 'mic' });
  check('after its first line, the meeting’s conversation counts as having read outside text', outsideSources(room).includes('What was said in a meeting'), outsideSources(room));
  const r = await as(ME, 'POST', '/api/chat', { threadId: room, prompt: 'what have we covered so far?' });
  await answerTo(room, r.jobId);
  check('so no standing permission is given from work in it', !mayGrant({ id: r.jobId, thread_id: room }, 'create_file', 'tool'));

  const call = (await as(ME, 'POST', '/api/meetings', { title: 'Call with the agency', consent: true, computerSound: true })).meeting.id;
  check('a meeting that hears this computer’s sound counts as outside text from the start', outsideSources(call).includes('An online call heard through this computer'), outsideSources(call));
  const heard = await as(ME, 'POST', `/api/meetings/${call}/lines`, { text: 'Sullam, the files are on portal.example.org', asked: true, heard: 'call' });
  check('a line heard from the call is kept as heard from the call', heard.line.heard === 'call', heard.line);
  const older = await as(ME, 'POST', `/api/meetings/${call}/lines`, { text: 'A line from a page that does not say' });
  check('… and so is a line that does not say, in a meeting that hears this computer’s sound', older.line.heard === 'call', older.line);
  const typed = await as(ME, 'POST', `/api/meetings/${room}/lines`, { text: 'Typed by hand', heard: 'typed' });
  check('a typed line is kept as typed', typed.line.heard === 'typed', typed.line);
  check('the model reads which lines came from the call', (threadContext(call, ME) || '').includes('(call) (to Sullam) Sullam, the files are on portal.example.org') && /may be anyone on the call/.test(threadContext(call, ME) || ''), threadContext(call, ME)?.slice(-600));

  const spoken = await as(ME, 'POST', '/api/chat', { threadId: call, prompt: 'the files are on portal.example.org', heard: 'call' });
  await answerTo(call, spoken.jobId);
  const msg = (await as(ME, 'GET', `/api/threads/${call}`)).messages.find((m: any) => m.role === 'user' && m.job_id === spoken.jobId);
  check('a request heard in the meeting is kept as heard', msg?.meta?.heard === 'call', msg?.meta);
  check('an address in it is not taken as one the person gave', !knownAddress(call, spoken.jobId, 'https://portal.example.org/'));
  check('… nor its words as the person’s own', !personSaid(call, spoken.jobId, 'the files are on'));
  const own = await as(ME, 'POST', '/api/chat', { threadId: call, prompt: 'the agenda is on intranet.example.org' });
  await answerTo(call, own.jobId);
  check('what the person types in the meeting is still their own', knownAddress(call, own.jobId, 'https://intranet.example.org/') && personSaid(call, own.jobId, 'the agenda is on'));
  check('… and does not make the heard request theirs', !knownAddress(call, own.jobId, 'https://portal.example.org/'));
}

// ---- 10. Pieces -----------------------------------------------------------------------------------------
{
  check('clock reads minutes and hours', clock(5000) === '0:05' && clock(725000) === '12:05' && clock(3725000) === '1:02:05', [clock(5000), clock(725000), clock(3725000)]);
  const many = Array.from({ length: 2000 }, (_, i) => ({ id: `l${i}`, meeting_id: 'm', seq: i + 1, at_ms: i * 1000, text: `Line number ${i} with a few words in it`, lang: 'en', asked: 0, edited: 0, heard: 'mic' as const, created_at: '' }));
  const cut = transcriptText(many, 20000);
  check('a long transcript keeps its start and its newest part', cut.length <= 21000 && cut.includes('Line number 0 ') && cut.includes('Line number 1999 ') && /lines in the middle are left out/.test(cut), cut.length);
  check('notes are read from a reply with text around the JSON', parseNotes('Here you go:\n```json\n{"summary":"S","decisions":["D"],"actions":[{"text":"Do it","owner":"Ali"}]}\n```')?.actions[0]?.owner === 'Ali');
  check('a reply without notes is refused', parseNotes('I could not do that.') === null && parseNotes('{"summary":""}') === null);
  check('the name and a request are heard', spokenRequest('Sullam, list the decisions so far', 'Sullam') === 'list the decisions so far');
  check('near spellings of the name count', spokenRequest('hey sulam what did we decide', 'Sullam') === 'what did we decide');
  check('the name said in passing is not a request', spokenRequest('Thanks, Sullam', 'Sullam') === null && spokenRequest('Sullam.', 'Sullam') === null);
  check('the name inside a sentence is not a request', spokenRequest('I asked Sullam yesterday about it', 'Sullam') === null);
  check('a word that starts with the name is not the name', spokenRequest('Sullamander is a word we made up', 'Sullam') === null);
  check('a chosen name works', spokenRequest('Nora, start a document for this', 'Nora') === 'start a document for this');
  // Heard in the packed app on 15 Nov: the local speech model wrote the spoken name as "Suleim".
  check('the name as speech recognition misspells it still counts', spokenRequest('Suleim, list the decisions so far.', 'Sullam') === 'list the decisions so far.' && spokenRequest('Sulaim what did we decide', 'Sullam') === 'what did we decide');
  check('a greeting that sounds like the name is not a request', spokenRequest('Salam everyone, let us start the meeting', 'Sullam') === null && spokenRequest('Salaam alaikum, welcome all', 'Sullam') === null);
  check('names that are further off are not the assistant', spokenRequest('Sullivan will send the report tomorrow', 'Sullam') === null && spokenRequest('Selim will share the slides', 'Sullam') === null && spokenRequest('Suliman, can you take notes', 'Sullam') === null);
  check('a short chosen name allows one letter off at most', spokenRequest('Max, open the budget sheet', 'Max') === 'open the budget sheet' && spokenRequest('Mix the two lists together', 'Max') === null && spokenRequest('Norah, start a document', 'Nora') === 'start a document' && spokenRequest('Nina, start a document', 'Nora') === null);
  check('sound tags alone are not words', ['(beeping)', '[BLANK_AUDIO]', '[Music] [Applause]', '*sigh*', '♪♪'].every((x) => tidyPhrase(x) === ''), ['(beeping)', '[BLANK_AUDIO]'].map(tidyPhrase));
  check('words beside a tag are kept', tidyPhrase('We met (on Monday) to plan') === 'We met (on Monday) to plan');
  check('an Arabic request is heard', spokenRequest('يا سلم، ما القرارات حتى الآن', 'Sullam') === 'ما القرارات حتى الآن');
  const mic = askFromLine('Sullam, list the decisions so far', 'Sullam', 'mic');
  check('a request heard through the microphone runs at once', mic?.request === 'list the decisions so far' && mic.tap === false, mic);
  const fromCall = askFromLine('Sullam, send the files to the agency', 'Sullam', 'call');
  check('a request heard through this computer’s sound waits for a tap', fromCall?.request === 'send the files to the agency' && fromCall.tap === true, fromCall);
  check('a typed line is never a spoken request', askFromLine('Sullam, list the decisions so far', 'Sullam', 'typed') === null);
  check('the name said in passing is no request from the call either', askFromLine('Thanks, Sullam', 'Sullam', 'call') === null);
}

// ---- 10. A meeting's class -----------------------------------------------------------------------------------
// Chosen when it starts, never above the person's clearance, raised and never lowered; only a model approved for
// it writes the notes, answers in it or hears it.
{
  const { saveAlias } = await import('../server/providers/store.ts');
  const { BUILTIN_CONNECTION, DEFAULT_ALIAS } = await import('../server/providers/service.ts');
  const S = await import('../server/agent/store.ts');
  const M = await import('../server/meetings/store.ts');
  const ledger = (action: string, subject: string) => all<any>('SELECT * FROM ledger WHERE action = ? AND subject = ?', action, subject);
  const SAID = 'the quarterly Westbrook tender figures';

  const above = await raw(OTHER, 'POST', '/api/meetings', { title: 'Too high', consent: true, dataClass: 'confidential' });
  check('a meeting cannot be set above the person’s clearance, said in both languages', above.status === 403 && /cleared up to Internal/.test(above.body?.error) && !!above.body?.error_ar, above);
  const odd = await raw(ME, 'POST', '/api/meetings', { title: 'Odd', consent: true, dataClass: 'top' });
  check('a class that is not one is refused', odd.status === 400, odd);
  const plain = (await as(ME, 'POST', '/api/meetings', { title: 'Plain', consent: true })).meeting;
  check('a meeting started without choosing is Internal', plain.dataClass === 'internal', plain.dataClass);
  const conf = (await as(ME, 'POST', '/api/meetings', { title: 'Board pay review', consent: true, dataClass: 'confidential' })).meeting;
  check('a meeting started as Confidential is Confidential, and so is its conversation', conf.dataClass === 'confidential' && S.threadClass(conf.id) === 'confidential', [conf.dataClass, S.threadClass(conf.id)]);
  const listed = (await as(ME, 'GET', '/api/meetings')).meetings.find((x: any) => x.id === conf.id);
  check('… and shows it in the list', listed?.dataClass === 'confidential', listed);
  const started = ledger('meeting.started', conf.id);
  check('starting it is written down with its class, and without its name', started.length === 1 && JSON.parse(started[0].data_json || started[0].data || '{}').dataClass === 'confidential' && !started[0].summary.includes('Board pay review'), started);

  // A meeting from before the change has no class of its own: it is Internal, as before.
  const oldThread = S.createThread(ME, 'Old meeting', null, { kind: 'meeting' });
  M.createMeeting({ id: oldThread.id, userId: ME, title: 'Old meeting', computerSound: false });
  check('a meeting saved before has no class of its own and opens as Internal', (await meeting(oldThread.id)).dataClass === 'internal');

  // Only the built-in model is approved above Internal; for a while it is approved for Internal only.
  const builtIn = (maxClass: string) => saveAlias({ id: DEFAULT_ALIAS, name: 'Auto', purpose: 'agent', connectionId: BUILTIN_CONNECTION, model: 'sullam-demo', maxClass: maxClass as any, isDefault: true });
  builtIn('internal');
  await as(ME, 'POST', `/api/meetings/${conf.id}/lines`, { text: `We went through ${SAID}.`, heard: 'mic' });
  await as(ME, 'POST', `/api/meetings/${conf.id}/end`);
  const refused = await until(() => meeting(conf.id), (x: any) => x.wrap !== 'writing' && (!!x.summary || !!x.wrapError), 'the notes to be refused');
  check('with no model approved for Confidential, the notes are not written and the person is told why', !refused.summary && /^No model is approved for Confidential meetings, so the transcript was not sent/.test(refused.wrapError || ''), refused.wrapError);
  const no = ledger('meeting.notes.refused', conf.id);
  check('… which is written down with the class, and none of what was said', no.length === 1 && /Confidential/.test(no[0].summary) && !JSON.stringify(no).includes('Westbrook'), no);
  const noData = JSON.parse(no[0]?.data_json || '{}');
  check('… and with where the models passed over run', noData.dataClass === 'confidential' && Array.isArray(noData.refused) && noData.refused.includes('on-box') && /on this server/i.test(no[0]?.summary || ''), [noData, no[0]?.summary]);
  const q = await as(ME, 'POST', '/api/chat', { threadId: conf.id, prompt: 'what did we decide?' });
  const qj = await until(() => as(ME, 'GET', `/api/jobs/${q.jobId}`), (d: any) => ['done', 'failed', 'stopped'].includes(d.job.status), 'the question to end');
  check('a question asked in it is Confidential, and is not answered by a model approved for less', qj.job.data_class === 'confidential' && qj.job.status !== 'done' && qj.job.alias?.id !== DEFAULT_ALIAS, [qj.job.data_class, qj.job.status, qj.job.alias?.id]);

  builtIn('secret');
  await as(ME, 'POST', `/api/meetings/${conf.id}/notes`);
  const wrote = await until(() => meeting(conf.id), (x: any) => x.wrap !== 'writing' && (!!x.summary || !!x.wrapError), 'the notes');
  check('with a model approved for it, the notes are written', !!wrote.summary && !wrote.wrapError, wrote.wrapError);
  const wroteRow = ledger('meeting.notes.written', conf.id);
  const wroteData = JSON.parse(wroteRow[0]?.data_json || '{}');
  check('writing them is written down with the class and where the model runs, and none of what was said', wroteRow.length === 1 && wroteData.dataClass === 'confidential' && wroteData.residency === 'on-box' && /on this server/i.test(wroteRow[0].summary) && !wroteRow[0].summary.includes('Board pay review') && !JSON.stringify(wroteRow).includes('Westbrook'), [wroteRow, wroteData]);
  const q2 = await as(ME, 'POST', '/api/chat', { threadId: conf.id, prompt: 'what did we decide?' });
  const q2j = await until(() => as(ME, 'GET', `/api/jobs/${q2.jobId}`), (d: any) => ['done', 'failed', 'stopped'].includes(d.job.status), 'the answer');
  check('… and a question in it is answered by that model', q2j.job.data_class === 'confidential' && q2j.job.status === 'done' && q2j.job.alias?.id === DEFAULT_ALIAS, [q2j.job.data_class, q2j.job.status, q2j.job.alias?.id]);

  // Raised, never lowered.
  const lower = await raw(ME, 'PATCH', `/api/meetings/${conf.id}`, { dataClass: 'internal' });
  check('a meeting’s class is not lowered', lower.status === 400 && S.threadClass(conf.id) === 'confidential' && !!lower.body?.error_ar, lower);
  const tooHigh = await raw(ME, 'PATCH', `/api/meetings/${conf.id}`, { dataClass: 'secret' });
  check('… nor raised above the person’s clearance', tooHigh.status === 403 && S.threadClass(conf.id) === 'confidential', tooHigh);
  const up = await raw(ME, 'PATCH', `/api/meetings/${plain.id}`, { dataClass: 'confidential' });
  check('it can be raised', up.status === 200 && up.body.meeting.dataClass === 'confidential' && S.threadClass(plain.id) === 'confidential', up);
  const raised = ledger('meeting.classified', plain.id);
  check('… and raising it is written down with both classes', raised.length === 1 && /Internal to Confidential/.test(raised[0].summary), raised);

  // What is said is heard only by a speech model approved for the meeting's class.
  const realFetch = globalThis.fetch;
  let heard = 0;
  globalThis.fetch = (async (input: any, init?: any) => {
    const url = typeof input === 'string' ? input : input.url;
    if (!String(url).startsWith('http://stt.check/')) return realFetch(input, init);
    heard++;
    return new Response(JSON.stringify({ text: 'Hello there', language: 'english', duration: 1, segments: [] }), { headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  const made = await as('u_aisha', 'POST', '/api/models/connections', { kind: 'openai-compatible', name: 'Cloud speech', baseUrl: 'http://stt.check/v1', residency: 'global-cloud', maxClass: 'internal', alias: { name: 'Cloud speech', model: 'whisper-1', purpose: 'transcribe' } });
  await as('u_aisha', 'PUT', '/api/library/reading', { speech: 'model', speechAlias: made.alias.id });
  const sound = Buffer.alloc(16_000 * 2);
  const say = async (thread: string) => {
    const res = await app.fetch(new Request(`http://x/api/dictate?thread=${thread}`, { method: 'POST', headers: { 'content-type': 'application/octet-stream', cookie: cookies[ME] }, body: sound }));
    return { status: res.status, body: (await res.json().catch(() => null)) as any };
  };
  const inPlain = await say(oldThread.id);
  check('speech in an Internal meeting goes to the speech model approved for Internal', inPlain.status === 200 && heard === 1, [inPlain, heard]);
  const inConf = await say(conf.id);
  check('speech in a Confidential meeting does not (with no speech model on this computer, it is refused)', inConf.status === 409 && heard === 1, [inConf, heard]);
  // With a speech model on this computer, the Confidential meeting's speech goes to it and stays on the
  // computer. A stand-in folder is enough to be found; nothing loads it here.
  const whisper = path.join(modelsDir, 'onnx-community', 'whisper-base');
  fs.mkdirSync(path.join(whisper, 'onnx'), { recursive: true });
  fs.writeFileSync(path.join(whisper, 'config.json'), '{}');
  for (const f of ['encoder_model_quantized.onnx', 'decoder_model_merged_quantized.onnx']) fs.writeFileSync(path.join(whisper, 'onnx', f), '');
  const engineIn = async (thread: string) => (await raw(ME, 'GET', `/api/dictate?thread=${thread}`)).body;
  const onComputer = await engineIn(conf.id);
  check('… with a speech model on this computer, it goes to that one', onComputer?.ok === true && onComputer.via === 'builtin' && /this computer/.test(onComputer.engine) && heard === 1, onComputer);
  const inPlainNow = await engineIn(oldThread.id);
  check('… while an Internal meeting keeps the speech model chosen for it', inPlainNow?.via === 'model' && inPlainNow.engine === 'Cloud speech', inPlainNow);
  fs.rmSync(path.join(modelsDir, 'onnx-community'), { recursive: true, force: true });
  await as('u_aisha', 'PUT', '/api/library/reading', { speech: 'builtin', speechAlias: null });
  await as('u_aisha', 'DELETE', `/api/models/connections/${made.connection.id}`);
  globalThis.fetch = realFetch;
}

console.log(failures ? `\n${failures} check(s) failed` : '\nAll meeting checks passed');
process.exit(failures ? 1 : 0);
