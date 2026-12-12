// Chat mode and Work mode (round 18). A conversation in Chat answers, looks things up and does small things
// in the person's calendar, reminders and notes; Work has everything. Checked here, with a scripted model and
// a throwaway data folder:
//   - a new conversation starts in the mode sent, Work when none is; tasks always work, side chats only talk,
//     a branch keeps its parent's mode;
//   - the tools offered in Chat: no files, commands, screen, browsers, agents, plans, sending or deleting;
//     a Work tool asked for anyway is refused, directly or through call_tool;
//   - the instructions say Chat, and the plan rule goes with update_plan;
//   - offer_work puts a "Continue in Work" offer on the answer; continuing switches and carries on in Work;
//   - switching while Sullam works makes the message wait for the next piece of work;
//   - the desktop app's Chat tab (answers only) beside a conversation's mode: a message from the tab is
//     answered only whatever the mode, and the mode is what the next message from anywhere else works in.
//
//   node --import tsx scripts/mode-check.mts
import fs from 'node:fs';
import path from 'node:path';
import { bootKit } from './kit.mts';

const root = fs.mkdtempSync('/private/tmp/sullam-mode-check-');
const home = path.join(root, 'home');
fs.mkdirSync(path.join(home, 'Documents'), { recursive: true });
const k = await bootKit({ env: { HOME: home, SULLAM_MAC_ACT: '1', SULLAM_FOLDERS: '1' } });
const { getTool } = await import('../server/agent/tools.ts');
const { toolsFor, chatTool, tierSpecs } = await import('../server/agent/toolrun.ts');
const { promptParts } = await import('../server/agent/prompt.ts');
const { getUserById } = await import('../server/auth.ts');
const S = await import('../server/agent/store.ts');
const ME = 'u_noura';
const me = getUserById(ME)!;

// ---- which tools Chat has -------------------------------------------------------------------------------
const rtOf = (mandate: Record<string, unknown>) => ({ user: me, job: { origin: 'chat', mandate }, attachments: [], earlier: [], desk: null, rung: 'draft' }) as any;
const names = (mandate: Record<string, unknown>) => new Set(toolsFor(rtOf(mandate)).map((t) => t.name));
const chatNames = names({ chat: true });
const workNames = names({});
k.check('Work offers files and plans, and no Work offer', workNames.has('list_folder') && workNames.has('update_plan') && !workNames.has('offer_work'), [...workNames]);
k.check('Chat offers looking up, memory, files made, questions and the Work offer', ['web_search', 'read_page', 'search_knowledge', 'remember', 'recall_memory', 'search_chats', 'create_file', 'ask_person', 'offer_work'].every((n) => chatNames.has(n)), [...chatNames]);
const notInChat = ['list_folder', 'find_files', 'read_file', 'write_file', 'move_file', 'save_file', 'copy_file', 'update_plan', 'save_progress', 'ask_helpers', 'hand_to_agent', 'create_agent', 'change_agent', 'schedule_task', 'mac_open', 'mac_script', 'desk_draft', 'agent_letter_checker'];
k.check('Chat leaves out files, apps, plans, helpers, agents and schedules', notInChat.every((n) => !chatNames.has(n)), notInChat.filter((n) => chatNames.has(n)));

// By definition, for tools that only exist when switched on (the person's apps, commands, the browser, the screen).
const def = (name: string) => getTool(name);
const fake = (name: string, risk: string, source = 'core') => ({ name, risk, source }) as any;
const smallOk = ['calendar_events', 'reminders_list', 'notes_search', 'note_read', 'contacts_find', 'mail_list', 'mail_search', 'mail_read', 'mail_draft', 'calendar_add', 'calendar_change', 'reminder_add', 'reminder_change', 'note_write'];
k.check('Chat reads the person’s apps, drafts mail, and adds to the calendar, reminders and notes', smallOk.every((n) => def(n) && chatTool(def(n)!)), smallOk.filter((n) => !def(n) || !chatTool(def(n)!)));
const sendOrDelete = ['mail_send', 'mail_change', 'calendar_remove', 'reminder_remove'];
k.check('Chat sends, deletes and files away no mail or events', sendOrDelete.every((n) => def(n) && !chatTool(def(n)!)), sendOrDelete.filter((n) => !def(n) || chatTool(def(n)!)));
const byName = [fake('run_command', 'write'), fake('run_code', 'write'), fake('command_check', 'read'), fake('command_stop', 'read'), fake('trash_file', 'write'), fake('browser_open', 'read'), fake('browser_read', 'read'), fake('browser_click', 'write'), fake('screen_read', 'read', 'personal'), fake('screen_act', 'write', 'personal')];
k.check('Chat runs no commands and uses no browser or screen', byName.every((t) => !chatTool(t)), byName.filter((t) => chatTool(t)).map((t) => t.name));
k.check('a connector’s reading tool is in Chat; its changing one and a new changing tool are not', chatTool(fake('docs_search', 'read', 'mcp')) && !chatTool(fake('docs_update', 'write', 'mcp')) && !chatTool(fake('something_new', 'write')) && !chatTool(fake('post_it', 'external', 'mcp')));
const size = (mandate: Record<string, unknown>) => JSON.stringify(tierSpecs(rtOf(mandate)).specs).length;
k.check('Chat sends fewer tools than Work', size({ chat: true }) < size({}), { chat: size({ chat: true }), work: size({}) });

// ---- the instructions ----
const text = (mandate: Record<string, unknown>) =>
  promptParts(rtOf(mandate))
    .flatMap((p) => p.lines)
    .join('\n');
const chatText = text({ chat: true });
const workText = text({});
k.check('the instructions say Chat mode, and name offer_work', /in Chat mode/.test(chatText) && /offer_work/.test(chatText) && !/call update_plan first/.test(chatText), chatText.slice(-1400));
k.check('Work’s instructions are as before', !/Chat mode/.test(workText) && /call update_plan first/.test(workText));

// ---- conversations and their modes ----
k.script('plain', []);
const first = await k.chat(ME, 'Hello [K:plain]');
k.check('a conversation started with no mode is in Work (as before)', S.getThread(first.threadId)?.mode === 'work' && !first.job.mandate?.chat, S.getThread(first.threadId)?.mode);
const chat1 = await k.chat(ME, 'What is on today? [K:plain]', undefined, { mode: 'chat' });
const t1 = S.getThread(chat1.threadId)!;
k.check('a conversation started in Chat is in Chat, and its work carries chat', t1.mode === 'chat' && chat1.job.mandate?.chat === true, { mode: t1.mode, mandate: chat1.job.mandate });
const got = await k.as(ME, 'GET', `/api/threads/${chat1.threadId}`);
k.check('the conversation’s mode reaches the page', got.thread?.mode === 'chat');
const task = await k.as(ME, 'POST', '/api/chat', { prompt: 'Tidy up later [K:plain]', task: true, mode: 'chat' });
k.check('a task is always in Work', S.getThread(task.threadId)?.mode === 'work');
const side = await k.chat(ME, 'What did we say? [K:plain]', undefined, { sideOf: first.threadId });
k.check('a side chat is in Chat', S.getThread(side.threadId)?.mode === 'chat' && side.job.mandate?.chat === true);
const br = await k.as(ME, 'POST', `/api/threads/${chat1.threadId}/branch`, {});
k.check('a branch keeps its parent’s mode', br.thread?.mode === 'chat');

// ---- a Work tool asked for in Chat is refused ----
k.script('direct', [{ name: 'list_folder', arguments: { path: home } }]);
const d = await k.chat(ME, 'List my folder [K:direct]', undefined, { threadId: chat1.threadId });
const dStep = d.steps.find((s: any) => s.tool === 'list_folder');
k.check('in Chat a Work tool called by name is refused', dStep?.status === 'denied', d.steps.map((s: any) => [s.tool, s.status]));
k.script('wrapped', [{ name: 'call_tool', arguments: { name: 'write_file', arguments: { path: path.join(home, 'Documents', 'x.txt'), content: 'x' } } }]);
const w = await k.chat(ME, 'Write a file [K:wrapped]', undefined, { threadId: chat1.threadId });
k.check('in Chat a Work tool through call_tool is refused, and nothing is written', !fs.existsSync(path.join(home, 'Documents', 'x.txt')) && /not one of the tools for this work|not offered/i.test(w.outs.join('\n')), w.outs);
k.check('the Chat request carried the Chat instructions', /in Chat mode/.test(k.instructionsOf(k.sent.wrapped)));

// ---- the offer, and continuing in Work ----
k.script('offer', [{ name: 'offer_work', arguments: { why: 'list your Documents folder' } }]);
const o = await k.chat(ME, 'What is in my Documents folder? [K:offer]', undefined, { threadId: chat1.threadId });
const msgs = (await k.as(ME, 'GET', `/api/threads/${chat1.threadId}`)).messages;
const last = msgs[msgs.length - 1];
k.check('offer_work puts the Work offer on the answer', o.job.status === 'done' && last?.role === 'assistant' && last?.meta?.offerWork === true, last?.meta);
k.script('go', [{ name: 'call_tool', arguments: { name: 'list_folder', arguments: { path: path.join(home, 'Documents') } } }]);
const go = await k.chat(ME, 'Go ahead. [K:go]', undefined, { threadId: chat1.threadId, mode: 'work' });
const goStep = go.steps.find((s: any) => s.tool === 'list_folder');
// The folder was never shared, so the listing itself errs; what matters is that it is offered and runs.
k.check('continuing in Work switches the conversation and the work may use files', S.getThread(chat1.threadId)?.mode === 'work' && !go.job.mandate?.chat && !!goStep && goStep.status !== 'denied' && !/not one of the tools/.test(go.outs.join('\n')), { mode: S.getThread(chat1.threadId)?.mode, steps: go.steps.map((s: any) => [s.tool, s.status, s.detail]), outs: go.outs });
k.check('Work’s request carried no Chat instructions', !/in Chat mode/.test(k.instructionsOf(k.sent.go)));
const quiet = await k.chat(ME, 'Thanks [K:plain]', undefined, { threadId: chat1.threadId });
k.check('a later message with no mode stays in Work', !quiet.job.mandate?.chat && S.getThread(chat1.threadId)?.mode === 'work');

// ---- switching by hand ----
const p1 = await k.raw(ME, 'PATCH', `/api/threads/${chat1.threadId}`, { mode: 'chat' });
k.check('the switch sets Chat', p1.status === 200 && p1.body.thread?.mode === 'chat');
const back = await k.chat(ME, 'And now? [K:plain]', undefined, { threadId: chat1.threadId });
k.check('the next work after the switch is in Chat', back.job.mandate?.chat === true);
const bad = await k.raw(ME, 'PATCH', `/api/threads/${chat1.threadId}`, { mode: 'turbo' });
k.check('an unknown mode is refused', bad.status === 400 && S.getThread(chat1.threadId)?.mode === 'chat');
const sideP = await k.raw(ME, 'PATCH', `/api/threads/${side.threadId}`, { mode: 'work' });
const taskP = await k.raw(ME, 'PATCH', `/api/threads/${task.threadId}`, { mode: 'chat' });
k.check('a side chat and a task cannot be switched', sideP.status === 400 && taskP.status === 400 && S.getThread(side.threadId)?.mode === 'chat' && S.getThread(task.threadId)?.mode === 'work');
const other = await k.raw('u_khalid', 'PATCH', `/api/threads/${chat1.threadId}`, { mode: 'work' });
const otherChat = await k.raw('u_khalid', 'POST', '/api/chat', { threadId: chat1.threadId, mode: 'work', prompt: 'hi' });
k.check('someone else cannot switch it', other.status === 404 && otherChat.status >= 400 && S.getThread(chat1.threadId)?.mode === 'chat', [other.status, otherChat.status]);

// ---- the desktop app's Chat tab beside a conversation's mode ----
// A message from the Chat tab (chatOnly, toolrun.ts chatMandate) is answered only, with that tab's own tools,
// whatever the conversation's mode. The mode stays the conversation's: its next message from anywhere else
// (the Work tab, the web, the phone) is worked on in it.
const tab = await k.chat(ME, 'What is new? [K:plain]', undefined, { rung: 'watch', chatOnly: true, mode: 'chat' });
const tabNames = names(tab.job.mandate || {});
k.check(
  'a conversation started from the Chat tab is a Chat one, and its message is answered only, with the tab’s own tools',
  S.getThread(tab.threadId)?.mode === 'chat' && tab.job.mandate?.chatOnly === true && tab.job.mandate?.rung === 'watch' && !tab.job.mandate?.chat && tabNames.has('search_knowledge') && !tabNames.has('offer_work') && !tabNames.has('calendar_add') && !tabNames.has('list_folder'),
  { mode: S.getThread(tab.threadId)?.mode, mandate: tab.job.mandate },
);
const tabNext = await k.chat(ME, 'And from the Work tab? [K:plain]', undefined, { threadId: tab.threadId });
k.check('its next message from anywhere else is worked on in Chat mode', tabNext.job.mandate?.chat === true && !tabNext.job.mandate?.chatOnly, tabNext.job.mandate);
const tabWork = await k.chat(ME, 'A question from the Chat tab [K:plain]', undefined, { threadId: first.threadId, rung: 'watch', chatOnly: true });
k.check('a Chat tab message in a Work conversation is answered only, and the conversation stays in Work', tabWork.job.mandate?.chatOnly === true && !tabWork.job.mandate?.chat && S.getThread(first.threadId)?.mode === 'work', { mode: S.getThread(first.threadId)?.mode, mandate: tabWork.job.mandate });
const own = S.createThread(ME, 'An assistant’s own conversation', null, { kind: 'agent_chat', mode: 'chat' });
const ownP = await k.raw(ME, 'PATCH', `/api/threads/${own.id}`, { mode: 'chat' });
k.check('an assistant’s own conversation always works and cannot be switched', own.mode === 'work' && ownP.status === 400 && S.getThread(own.id)?.mode === 'work', [own.mode, ownP.status]);

// ---- switching while Sullam works ----
k.script('ask', [{ name: 'ask_person', arguments: { question: 'Which one?', options: [{ label: 'A', recommended: true }, { label: 'B' }] } }]);
const started = await k.as(ME, 'POST', '/api/chat', { prompt: 'Pick one [K:ask]', threadId: chat1.threadId });
const waiting = await k.until(
  () => k.as(ME, 'GET', `/api/jobs/${started.jobId}`),
  (x: any) => x.questions.some((q: any) => q.status === 'pending'),
  'the question',
);
const same = await k.as(ME, 'POST', '/api/chat', { prompt: 'also this', threadId: chat1.threadId });
const switched = await k.as(ME, 'POST', '/api/chat', { prompt: 'do it in Work', threadId: chat1.threadId, mode: 'work' });
k.check('while Sullam works, a message in the same mode joins it, and one that switches waits', same.queued?.mode === 'steer' && switched.queued?.mode === 'after', { same: same.queued, switched: switched.queued });
const q = waiting.questions.find((x: any) => x.status === 'pending');
await k.as(ME, 'POST', `/api/questions/${q.id}/answer`, { optionId: q.options?.[0]?.id, answer: 'A' });
await k.until(() => k.as(ME, 'GET', `/api/jobs/${started.jobId}`), (x: any) => ['done', 'failed', 'stopped'].includes(x.job.status), 'the first work to end');

fs.rmSync(root, { recursive: true, force: true });
k.done('mode-check');
process.exit(k.failures() ? 1 : 0);
