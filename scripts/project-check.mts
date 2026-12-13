// Projects, end to end, with a scripted model: a person makes, renames, archives and restores a project;
// a chat started in it (and a chat moved in, with its side chats) gets the project's instructions in its
// system prompt and searches the project's files before the rest of the library; project chats leave the
// general history; ⌘K finds projects; and nobody else sees, opens or fills someone's project.
// Usage: SULLAM_DEMO_FAST=1 node --import tsx scripts/project-check.mts
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.SULLAM_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'sullam-projects-'));
process.env.SULLAM_PACK_DIR ??= 'packs/demo-municipal';
process.env.SULLAM_DEMO_FAST ??= '1';
process.env.SULLAM_MAX_JOBS_PER_PERSON = '0';

const { boot } = await import('../server/boot.ts');
const app = await boot({ quiet: true });
const { getAdapter, registerAdapter } = await import('../server/providers/store.ts');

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
  const form = body instanceof FormData;
  return app.fetch(new Request('http://x' + p, { method, headers: form ? { cookie: cookies[user] } : { 'content-type': 'application/json', cookie: cookies[user] }, body: body === undefined ? undefined : form ? body : JSON.stringify(body) }));
}
async function as(user: string, method: string, p: string, body?: any) {
  const res = await raw(user, method, p, body);
  const out = (res.headers.get('content-type') || '').includes('json') ? await res.json() : await res.text();
  if (res.status >= 400) throw new Error(`${user} ${method} ${p} → ${res.status} ${JSON.stringify(out)}`);
  return out as any;
}
const status = async (user: string, method: string, p: string, body?: any) => (await raw(user, method, p, body)).status;
const ME = 'u_noura';
const OTHER = 'u_khalid';
async function waitEnd(user: string, id: string) {
  for (let i = 0; i < 800; i++) {
    const d = await as(user, 'GET', `/api/jobs/${id}`);
    if (['done', 'failed', 'stopped', 'waiting'].includes(d.job.status)) return d;
    await sleep(15);
  }
  throw new Error('the job did not end: ' + id);
}
async function chat(prompt: string, extra: Record<string, any> = {}, user = ME) {
  const c = (await as(user, 'POST', '/api/chat', { prompt, ...extra })) as { jobId: string; threadId: string };
  await waitEnd(user, c.jobId);
  return c;
}
const thread = async (id: string, user = ME) => (await as(user, 'GET', `/api/threads/${id}`)).thread;

// ---- a scripted model: tagged requests are answered here and kept, so the prompt can be read -------------
const real = getAdapter('demo')!;
const txt = (m: any) => (typeof m?.content === 'string' ? m.content : Array.isArray(m?.content) ? m.content.map((p: any) => p.text || '').join('') : '');
const seen: Record<string, any[][]> = {};
let callNo = 0;
registerAdapter({
  ...real,
  async *chat(conn, req) {
    let at = -1;
    for (let i = req.messages.length - 1; i >= 0; i--)
      if (req.messages[i].role === 'user' && /\[P:\w+\]/.test(txt(req.messages[i]))) {
        at = i;
        break;
      }
    const tag = at >= 0 ? txt(req.messages[at]).match(/\[P:(\w+)\]/)![1] : '';
    if (!tag || req.messages[0]?.role !== 'system' || !req.tools?.length) return yield* real.chat(conn, req);
    (seen[tag] ||= []).push(req.messages);
    const turn = req.messages.slice(at + 1).filter((m: any) => m.role === 'assistant').length;
    const query = ({ search: 'quillfeather tide tables', related: 'How can I extend my business permit before it lapses?', unrelated: 'Best route for a cycling holiday in the mountains' } as Record<string, string>)[tag];
    if (query && turn === 0) {
      yield { type: 'tool_call', call: { id: `p${++callNo}`, name: 'search_knowledge', arguments: { query } } };
      yield { type: 'done', stopReason: 'tool_calls' };
      return;
    }
    yield { type: 'text', delta: 'Noted.' };
    yield { type: 'usage', inputTokens: 100, outputTokens: 5 };
    yield { type: 'done', stopReason: 'stop' };
  },
});
const systemOf = (tag: string) => txt((seen[tag] || []).at(-1)?.[0]);

// 1. Make, rename, list; an empty name is refused; nobody else sees it.
const made = (await as(ME, 'POST', '/api/projects', { name: '  Harbour   report  ' })).project;
check('a project is made with a tidy name', made?.id?.startsWith('pj_') && made.name === 'Harbour report', made);
check('a project needs a name', (await status(ME, 'POST', '/api/projects', { name: '   ' })) === 400);
await as(ME, 'PATCH', `/api/projects/${made.id}`, { name: 'Harbour survey' });
let mine = (await as(ME, 'GET', '/api/projects')).projects as any[];
check('the renamed project is listed with no chats or files', mine.length === 1 && mine[0].name === 'Harbour survey' && mine[0].chats === 0 && mine[0].files === 0, mine);
check('another person does not see it in their list', !(await as(OTHER, 'GET', '/api/projects')).projects.length);
check('another person cannot open, rename or archive it', (await status(OTHER, 'GET', `/api/projects/${made.id}`)) === 404 && (await status(OTHER, 'PATCH', `/api/projects/${made.id}`, { name: 'Mine now' })) === 404);
check('instructions over 4,000 characters are refused', (await status(ME, 'PATCH', `/api/projects/${made.id}`, { instructions: 'x'.repeat(4001) })) === 400);
await as(ME, 'PATCH', `/api/projects/${made.id}`, { instructions: 'Answer in three short bullet points. Use the code word LANTERNFISH.' });

// 2. Files: one uploaded for this person only and linked; another person cannot link it or see it.
const form = new FormData();
form.set('file', new File(['# Tide tables\n\nThe quillfeather tide tables for the north harbour are read at dawn. The quillfeather gauge sits on pier 4.\n'], 'tide-tables.md', { type: 'text/markdown' }));
form.set('title', 'Quillfeather tide tables');
form.set('collection', 'Projects');
form.set('acl', JSON.stringify([`user:${ME}`]));
const doc = (await as(ME, 'POST', '/api/library/upload', form)).document;
// The same words in a document everyone sees, outside the project: the project's own file must come first.
const form2 = new FormData();
form2.set('file', new File(['# Harbour notice\n\nQuillfeather tide tables are posted weekly. Quillfeather tide tables, quillfeather tide tables: see the harbour office.\n'], 'notice.md', { type: 'text/markdown' }));
form2.set('title', 'Harbour notice on quillfeather');
form2.set('acl', JSON.stringify(['all']));
const other = (await as(ME, 'POST', '/api/library/upload', form2)).document;
let files = (await as(ME, 'POST', `/api/projects/${made.id}/docs`, { docId: doc.id })).files as any[];
check('an uploaded file is in the project', files.length === 1 && files[0].id === doc.id, files);
check('the file is private to its owner', (await status(OTHER, 'GET', `/api/library/documents/${doc.id}`)) === 404);
const theirs = (await as(OTHER, 'POST', '/api/projects', { name: 'Their project' })).project;
check('another person cannot link a document they cannot see', (await status(OTHER, 'POST', `/api/projects/${theirs.id}/docs`, { docId: doc.id })) === 404);

// 3. A chat started in the project: it is in the project, the prompt carries the instructions and files.
const c1 = await chat('[P:plain] What should the survey cover?', { projectId: made.id });
check('a new chat started in the project is in it', (await thread(c1.threadId)).project_id === made.id);
const sys = systemOf('plain');
check('the system prompt names the project and carries its instructions', sys.includes('project "Harbour survey"') && /<project_instructions>\s*Answer in three short bullet points\. Use the code word LANTERNFISH\.\s*<\/project_instructions>/.test(sys), sys.slice(-900));
check('the system prompt names the project files', sys.includes('Project files: "Quillfeather tide tables"'), sys.slice(-500));
const c2 = await chat('[P:outside] Something unrelated.');
check('a chat outside any project has no project block', !systemOf('outside').includes('<project_instructions>') && (await thread(c2.threadId)).project_id == null);
check('a chat cannot be started in someone else’s project', (await status(OTHER, 'POST', '/api/chat', { prompt: 'hi', projectId: made.id })) === 404);

// 4. The project's files are searched first.
await chat('[P:search] When are the tide tables read?', { threadId: c1.threadId });
const sent = (seen.search || []).at(-1) || [];
const result = txt(sent.find((m: any) => m.role === 'tool'));
// The first line says where the result came from (outsideHead); the hits follow it.
const firstHit = result.replace(/^Result from [^\n]*\n/, '').split('\n')[0] || '';
check('search_knowledge returns the project file first', firstHit.startsWith('[') && firstHit.includes('Quillfeather tide tables') && !firstHit.includes('Harbour notice'), result.slice(0, 400));
check('the rest of the library still comes after it', result.includes('Harbour notice on quillfeather'), result.slice(0, 600));

// 4b. A project file that answers the question in other words is still found, though its passages score
// below the bar a passage needs anywhere else in the library; a question about something else leaves it out.
const formG = new FormData();
formG.set('file', new File(['# Renewal guide\n\n## How do I renew my trade licence?\nRenew the trade licence online in the month before it expires. Bring the signed tenancy contract and pay the renewal fee.\n'], 'renewal-guide.md', { type: 'text/markdown' }));
formG.set('title', 'Renewal guide');
formG.set('acl', JSON.stringify([`user:${ME}`]));
const guide = (await as(ME, 'POST', '/api/library/upload', formG)).document;
await as(ME, 'POST', `/api/projects/${made.id}/docs`, { docId: guide.id });
const toolText = (tag: string) => txt(((seen[tag] || []).at(-1) || []).find((m: any) => m.role === 'tool'));
await chat('[P:related] How can I extend my business permit before it lapses?', { threadId: c1.threadId });
const rel = toolText('related');
check('a project file that answers in other words is found first', (rel.replace(/^Result from [^\n]*\n/, '').split('\n')[0] || '').includes('Renewal guide'), rel.slice(0, 500));
await chat('[P:unrelated] Plan a cycling holiday.', { threadId: c1.threadId });
check('a question about something else does not bring in the project file', !toolText('unrelated').includes('Renewal guide'), toolText('unrelated').slice(0, 500));
await as(ME, 'DELETE', `/api/projects/${made.id}/docs/${guide.id}`);

// 5. History: project chats leave the general list; the project page lists them.
const general = (await as(ME, 'GET', '/api/threads?limit=80&projects=none')).threads as any[];
const all = (await as(ME, 'GET', '/api/threads?limit=80')).threads as any[];
check('the general history leaves out project chats', !general.some((t) => t.id === c1.threadId) && general.some((t) => t.id === c2.threadId));
check('the full list still has them', all.some((t) => t.id === c1.threadId));
let page = await as(ME, 'GET', `/api/projects/${made.id}`);
check('the project page lists its chat, its file and its instructions', page.chats.length === 1 && page.chats[0].id === c1.threadId && page.files.length === 1 && /LANTERNFISH/.test(page.project.instructions), { chats: page.chats.length, files: page.files.length });

// 6. Moving a chat in and out; its side chats go with it; a branch keeps its parent's project.
const side = await chat('[P:side] About this one.', { sideOf: c2.threadId });
await as(ME, 'PUT', `/api/projects/${made.id}/threads/${c2.threadId}`);
check('a chat moved in is in the project, with its side chat', (await thread(c2.threadId)).project_id === made.id && (await thread(side.threadId)).project_id === made.id);
await chat('[P:moved] And now?', { threadId: c2.threadId });
check('the moved chat gets the instructions from its next message', systemOf('moved').includes('LANTERNFISH'));
await as(ME, 'DELETE', `/api/projects/${made.id}/threads/${c2.threadId}`);
check('a chat taken out is back in the general history', (await thread(c2.threadId)).project_id == null && (await as(ME, 'GET', '/api/threads?limit=80&projects=none')).threads.some((t: any) => t.id === c2.threadId));
const branch = await as(ME, 'POST', `/api/threads/${c1.threadId}/branch`, {});
check('a branch stays in its parent’s project', branch.thread?.project_id === made.id, branch.thread);
const task = (await as(ME, 'POST', '/api/chat', { prompt: '[P:task] Do this on your own.', task: true })) as any;
await waitEnd(ME, task.jobId);
check('a task cannot be moved into a project', (await status(ME, 'PUT', `/api/projects/${made.id}/threads/${task.threadId}`)) === 404);
const theirChat = await chat('[P:theirs] Hello.', {}, OTHER);
check('another person’s chat cannot be moved into my project', (await status(ME, 'PUT', `/api/projects/${made.id}/threads/${theirChat.threadId}`)) === 404);
check('my chat cannot be moved into their project', (await status(ME, 'PUT', `/api/projects/${theirs.id}/threads/${c2.threadId}`)) === 404);

// 7. ⌘K finds projects by name, and only the owner's.
const hits = (await as(ME, 'GET', '/api/search?q=harbour%20sur')).hits as any[];
check('⌘K finds the project by name', hits.some((h) => h.kind === 'project' && h.id === made.id && h.href === `#/project/${made.id}`), hits.map((h) => [h.kind, h.title]));
check('another person does not find it', !((await as(OTHER, 'GET', '/api/search?q=harbour%20sur')).hits as any[]).some((h) => h.kind === 'project'));

// 8. Archiving keeps everything and closes the project to new chats and files; restoring opens it again.
await as(ME, 'PATCH', `/api/projects/${made.id}`, { archived: true });
mine = (await as(ME, 'GET', '/api/projects')).projects;
const withArchived = (await as(ME, 'GET', '/api/projects?archived=1')).projects as any[];
check('an archived project leaves the list and stays under Archived', !mine.length && withArchived.some((p) => p.id === made.id && p.archived));
page = await as(ME, 'GET', `/api/projects/${made.id}`);
check('an archived project still opens with its chats and files', page.project.archived && page.chats.length >= 1 && page.files.length === 1);
check('no new chat or file goes into an archived project', (await status(ME, 'POST', '/api/chat', { prompt: 'hi', projectId: made.id })) === 404 && (await status(ME, 'POST', `/api/projects/${made.id}/docs`, { docId: other.id })) === 404);
await as(ME, 'PATCH', `/api/projects/${made.id}`, { archived: false });
check('a restored project is listed again', (await as(ME, 'GET', '/api/projects')).projects.some((p: any) => p.id === made.id));

// 9. Removing a file takes it out of the project only.
files = (await as(ME, 'DELETE', `/api/projects/${made.id}/docs/${doc.id}`)).files;
check('a removed file leaves the project and stays in the Library', !files.length && (await status(ME, 'GET', `/api/library/documents/${doc.id}`)) === 200);

console.log(failures ? `\n${failures} check(s) failed` : '\nAll project checks passed');
process.exit(failures ? 1 : 0);
