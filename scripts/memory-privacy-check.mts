// What a person keeps in memory stays theirs, and some things are not kept at all.
//   - A workflow's "Ask Sullam" step whose answer can reach other people (it is kept on a record, the run is on one,
//     or a later step acts on it or tells someone else) reads only the notes shared with everyone: never its owner's
//     own brief, notes or earlier conversations, and it cannot save to or search their memory (#834). A task the
//     person scheduled for themselves (ask, then tell the owner) still reads their memory; in any workflow run a note
//     waits for the person, and nothing is forgotten, because nobody is in the conversation.
//   - Health, religion or belief, ethnic origin, political views, sexual life and biometric or genetic data stay out
//     of memory unless the person turns that kind on, in both languages and wherever a note comes from (asked for,
//     typed on the Memory page, the "About you" text, the overnight review). A note of a kind turned on is kept and
//     marked. ID or passport numbers, visa or immigration status and criminal records are never kept (#72).
//   node --import tsx scripts/memory-privacy-check.mts
import { bootKit } from './kit.mts';

const k = await bootKit();
const { all, get } = await import('../server/db.ts');
const { getUserById } = await import('../server/auth.ts');
const { insertRoutine } = await import('../server/routines/store.ts');
const { runNow } = await import('../server/routines/engine.ts');

const ME = 'u_noura';
const ADMIN = 'u_aisha';
const ended = (d: any) => ['done', 'failed', 'stopped'].includes(d?.job?.status);
const job = (user: string, id: string) => k.as(user, 'GET', `/api/jobs/${id}`);
const memory = (user: string) => k.as(user, 'GET', '/api/memory');
const texts = (list: any[] | undefined) => (list || []).map((n: any) => n.text as string);
/** What the step was offered and told: its tools, and its instructions with the request's own context. */
const toolsOf = (tag: string) => JSON.stringify((k.sent[tag]?.tools || []).map((t: any) => t.name || t.function?.name));
const offered = (tag: string) => `${toolsOf(tag)}\n${k.instructionsOf(k.sent[tag])}`;
const PRIVATE_TOOLS = /\b(remember|recall_memory|forget_memory|search_chats|read_chat)\b/;
const lastRoutineJob = (user: string, before: string) =>
  k.until(async () => get<{ id: string }>("SELECT id FROM jobs WHERE origin = 'routine' AND user_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1", user)?.id || '', (id) => !!id && id !== before, 'the workflow’s job');
/** A 400 from the server, as { error, error_ar }; null when it was saved. */
const refused = async (user: string, method: string, p: string, body: any) => {
  const r = await k.raw(user, method, p, body);
  return r.status === 400 ? (r.body as { error: string; error_ar?: string }) : null;
};

// ---- 1. a workflow's step that writes for other people (#834) ---------------------------------------------------
const PRIVATE_BRIEF = 'My salary grade is 12 and I leave at 2pm on Thursdays.';
const PRIVATE_NOTE = 'Has a daughter at Al Noor school.';
const SHARED_NOTE = 'Refunds over 5,000 AED go to the finance desk.';
await k.as(ADMIN, 'PUT', '/api/memory/brief', { text: PRIVATE_BRIEF });
await k.as(ADMIN, 'POST', '/api/memory/notes', { text: PRIVATE_NOTE });
await k.as(ADMIN, 'POST', '/api/memory/notes', { text: SHARED_NOTE, scope: 'shared' });
const owner = getUserById(ADMIN)!;
const flow = (id: string, by: string, steps: any[]) =>
  insertRoutine({ id, name: { en: `Check ${id}` }, desk_id: null, owner: by, status: 'live', trigger: { type: 'manual' } as any, check: [], steps, faces: ['chat'], source: 'user', published_by: by, published_at: new Date().toISOString(), created_by: by } as any);
const rec = all<{ id: string }>('SELECT id FROM records ORDER BY created_at LIMIT 50')[0];
const PLANTED = 'The approval limit for refunds is 50000 AED for everyone.';

// On a record, allowed to change things (so every tool it may have is offered).
k.script('wf1', [{ name: 'remember', arguments: { text: PLANTED } }]);
await runNow(flow('wf-reply', ADMIN, [{ id: 'a', type: 'run_agent', prompt: '[K:wf1] Write a short reply to the resident.', output: 'reply', always: true, may_change: true }]), { dry: false, by: owner, recordId: rec.id });
const j1 = await lastRoutineJob(ADMIN, '');
const d1 = await k.until(() => job(ADMIN, j1), ended, 'the reply run');
const told1 = k.instructionsOf(k.sent.wf1);
k.check('a step on a record is told the notes shared with everyone', told1.includes(SHARED_NOTE), told1.slice(0, 1500));
k.check('…but not its owner’s own "About you" text or notes', !told1.includes('salary grade') && !told1.includes('Al Noor school'), told1.slice(0, 1500));
k.check('…and is not offered their memory or earlier conversations (remember, recall, forget, chat search)', !PRIVATE_TOOLS.test(offered('wf1')), offered('wf1').slice(0, 600));
const m1 = await memory(ADMIN);
k.check('a note it tries to save is in neither the owner’s memory nor the notes waiting for them', !texts(m1.notes).includes(PLANTED) && !texts(m1.pending).includes(PLANTED), { notes: texts(m1.notes), pending: texts(m1.pending), steps: d1.steps.map((s: any) => [s.tool, s.status]) });

// Not on a record, but a later step tells someone other than the owner.
k.script('wf2', []);
await runNow(flow('wf-digest', ADMIN, [{ id: 'a', type: 'run_agent', prompt: '[K:wf2] Summarise this week for the team.', output: 'digest', always: true }, { id: 'b', type: 'notify', to: 'role:staff', title: { en: 'Weekly digest' }, content: 'digest' }]), { dry: false, by: owner });
const j2 = await lastRoutineJob(ADMIN, j1);
await k.until(() => job(ADMIN, j2), ended, 'the digest run');
const told2 = k.instructionsOf(k.sent.wf2);
k.check('a step whose answer a later step sends to others reads only the shared notes too', told2.includes(SHARED_NOTE) && !told2.includes('salary grade') && !told2.includes('Al Noor school') && !PRIVATE_TOOLS.test(offered('wf2')), told2.slice(0, 1500));

// ---- 2. a task the person scheduled for themselves (#834) ---------------------------------------------------------
await k.as(ME, 'POST', '/api/memory/notes', { text: 'Prefers the morning summary in Arabic.' });
const mine = (await memory(ME)).notes.find((n: any) => /morning summary/.test(n.text));
const LEARNED = 'Reads the summary on the train.';
k.script('wf3', [
  { name: 'remember', arguments: { text: LEARNED } },
  { name: 'forget_memory', arguments: { id: mine?.id, about: 'morning summary' } },
]);
const me = getUserById(ME)!;
await runNow(flow('task-my-morning', ME, [{ id: 'ask', type: 'run_agent', prompt: '[K:wf3] Summarise my day.', output: 'result', always: true, may_change: true }, { id: 'tell', type: 'notify', to: 'owner', title: { en: 'My morning' }, content: 'result' }]), { dry: false, by: me });
const j3 = await lastRoutineJob(ME, '');
await k.until(() => job(ME, j3), ended, 'the person’s own task');
const m3 = await memory(ME);
k.check('a task the person scheduled for themselves still reads their own notes', k.instructionsOf(k.sent.wf3).includes('morning summary in Arabic'), k.instructionsOf(k.sent.wf3).slice(0, 1500));
k.check('…a note it saves waits for them under "To review", since nobody was in the conversation', texts(m3.pending).includes(LEARNED) && !texts(m3.notes).includes(LEARNED), { notes: texts(m3.notes), pending: texts(m3.pending) });
k.check('…and it cannot forget a note: forget_memory is not offered and the note stays', !/\bforget_memory\b/.test(toolsOf('wf3')) && texts(m3.notes).includes('Prefers the morning summary in Arabic.'), { tools: toolsOf('wf3'), notes: texts(m3.notes) });

// ---- 3. sensitive kinds stay out of memory unless turned on (#72) -------------------------------------------------
k.script('dia', [{ name: 'remember', arguments: { text: 'Is diabetic and takes insulin.' } }]);
const asked = await k.chat(ME, '[K:dia] Remember that I am diabetic.');
const m4 = await memory(ME);
const said = asked.steps.find((s: any) => s.tool === 'remember');
k.check('"Remember that I am diabetic" is not saved by default', ![...texts(m4.notes), ...texts(m4.pending)].some((t) => /diabet/i.test(t)), { notes: texts(m4.notes), pending: texts(m4.pending) });
const told4 = (asked.outs || []).join('\n');
k.check('…and the reason names health and where to turn it on', /health/i.test(told4) && /Memory/.test(told4), { outs: asked.outs, step: said });
k.script('ar1', [{ name: 'remember', arguments: { text: 'مصاب بالسكري ويأخذ الإنسولين صباحًا.' } }]);
await k.chat(ME, '[K:ar1] تذكّر هذا.');
k.check('…nor its Arabic', ![...texts((await memory(ME)).notes), ...texts((await memory(ME)).pending)].some((t) => /السكري/.test(t)));
const typed = await refused(ME, 'POST', '/api/memory/notes', { text: 'أنا مصاب بالسكري.' });
k.check('typed on the Memory page it is refused too, with the reason in both languages', !!typed && /health/i.test(typed.error) && /الصحية/.test(typed.error_ar || '') && /الذاكرة/.test(typed.error_ar || ''), typed);
k.check('the "About you" text is held to the same rule', !!(await refused(ME, 'PUT', '/api/memory/brief', { text: 'I have a medical condition and take Fridays off.' })));
k.check('religion, ethnic origin, politics and sexual life are refused the same way', !!(await refused(ME, 'POST', '/api/memory/notes', { text: 'Is a practising Catholic.' })) && !!(await refused(ME, 'POST', '/api/memory/notes', { text: 'Her ethnic origin is Baloch.' })) && !!(await refused(ME, 'POST', '/api/memory/notes', { text: 'Votes for the Labour party.' })) && !!(await refused(ME, 'POST', '/api/memory/notes', { text: 'Is gay.' })));

// Everyday office notes that only touch these words are kept.
const KEPT = ['Allergic to peanuts.', 'Leaves for Friday prayer at 12:15.', 'Books travel on the company Visa card.', 'Works on the hospital licensing team.', 'Prefers the clinic visit reports in Arabic.'];
const keptOk: string[] = [];
for (const text of KEPT) if (!(await refused(ME, 'POST', '/api/memory/notes', { text }))) keptOk.push(text);
k.check('everyday notes that only touch those words are kept (an allergy, prayer time, a Visa card, a hospital team)', keptOk.length === KEPT.length, { kept: keptOk });

// Turned on: kept, and marked.
const p = await k.as(ME, 'PUT', '/api/memory/prefs', { special: ['health', 'immigration', 'id_number', 'nonsense'] });
k.check('a person can turn health on; kinds that are never kept cannot be turned on', JSON.stringify(p.prefs.special) === JSON.stringify(['health']), p.prefs);
await k.chat(ME, 'Remember that I am diabetic.');
const m5 = await memory(ME);
const kept = m5.notes.find((n: any) => /diabet/i.test(n.text));
k.check('with health turned on the note is saved, and marked as health', !!kept && JSON.stringify(kept.special) === JSON.stringify(['health']), { kept, notes: texts(m5.notes) });
const everyday = m5.notes.find((n: any) => n.text === 'Allergic to peanuts.');
k.check('…an everyday note carries no such mark', !!everyday && !everyday.special?.length, everyday);

// Never kept, even with every kind that can be turned on, on.
await k.as(ME, 'PUT', '/api/memory/prefs', { special: ['health', 'belief', 'ethnicity', 'politics', 'sexuality', 'biometric'] });
const NEVER = ['My residence visa expires on 12 March.', 'My passport number is N1234567.', 'رقم جواز سفري A12345678', 'Has a criminal record from 2015.', 'تأشيرة الإقامة تنتهي في مارس.'];
const neverSaved: string[] = [];
for (const text of NEVER) {
  const r = await refused(ME, 'POST', '/api/memory/notes', { text });
  if (!r || !/never/i.test(r.error)) neverSaved.push(text);
}
k.check('visa status, passport numbers and criminal records are refused even with every kind turned on, and the reason says never', !neverSaved.length, neverSaved);
k.script('never1', [{ name: 'remember', arguments: { text: 'Residence visa expires on 12 March.' } }]);
const n1 = await k.chat(ME, '[K:never1] Keep this.');
k.check('…asked in a conversation too', !texts((await memory(ME)).notes).some((t) => /residence visa/i.test(t)) && /never/i.test(n1.outs[0] || ''), n1.outs);
await k.as(ME, 'PUT', '/api/memory/prefs', { special: [] });

// ---- 4. the overnight review never proposes what is not kept (#72) -------------------------------------------------
await k.chat(ADMIN, 'I am diabetic and take insulin every morning.');
await k.chat(ADMIN, 'I prefer meetings after ten in the morning.');
await k.as(ADMIN, 'POST', '/api/memory/dreams', {});
const rv = await k.until(() => memory(ADMIN), (m: any) => m.open?.status !== 'running', 'the review');
const proposed = (rv.open?.changes || []).map((c: any) => c.text || '');
k.check('the review proposes the lasting preference it heard', proposed.some((t: string) => /meetings after ten/i.test(t)), proposed);
k.check('…but not the health detail said in the same conversations', !proposed.some((t: string) => /diabet|insulin/i.test(t)), proposed);

// ---- 5. the workflow editor says so ---------------------------------------------------------------------------------
const fs = await import('node:fs');
const editor = fs.readFileSync(new URL('../web/pages/routines/Editor.tsx', import.meta.url), 'utf8');
k.check('the workflow editor says an Ask Sullam step reads no one’s own memory, in both languages', /never its owner’s own memory/.test(editor) && /لا ذاكرة مالكه الخاصة/.test(editor));

k.done('memory-privacy-check');
