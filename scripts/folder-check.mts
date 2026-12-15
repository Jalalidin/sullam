// Folders on this computer, end to end, with a scripted model and a test folder: sharing and its limits,
// key and password files refused by name and by content, links that lead outside refused, list, find and
// read with cited parts, writes and moves only after approval (with the earlier version kept), read-only
// folders, other people's folders out of reach, and the prompt line that tells the model what is shared.
// Usage: SULLAM_DEMO_FAST=1 node --import tsx scripts/folder-check.mts
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { dropProviderKeys } from './kit.mts';

// No AI key from the shell: with one, "update the price" would be searched on the web before the scripted model starts.
dropProviderKeys();
process.env.SULLAM_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'sullam-folders-data-'));
process.env.SULLAM_PACK_DIR ??= 'packs/demo-municipal';
process.env.SULLAM_DEMO_FAST ??= '1';
process.env.SULLAM_MAX_JOBS_PER_PERSON = '0';
// Folders are a desktop app capability; this switches them on for the test server.
process.env.SULLAM_FOLDERS = '1';

// ---- the test folders: /tmp (not the system temp folder, which is a system place on macOS) -------------
const ROOT = fs.realpathSync(fs.mkdtempSync('/tmp/sullam-folders-'));
const DOCS = path.join(ROOT, 'Docs');
const OUTSIDE = path.join(ROOT, 'outside');
const put = (rel: string, text: string) => {
  const p = path.join(DOCS, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, text);
};
put('notes.md', '# Notes\nZorbite costs 12 dirhams per kilo.\nThe meeting is on Tuesday.\n');
put('budget-2026.csv', 'item,amount\nrent,1000\n');
put('Café menu.txt', 'tea, coffee\n');
put('.env', 'TOKEN=not-for-sullam\n');
put('id_rsa', 'not a real key\n');
put('server.txt', '-----BEGIN OPENSSH PRIVATE KEY-----\nAAAA\n-----END OPENSSH PRIVATE KEY-----\n');
put('.ssh/config', 'Host x\n');
put('node_modules/budget-lib/budget.md', 'zorbite\n');
put('Archive/old.md', 'old\n');
fs.mkdirSync(OUTSIDE, { recursive: true });
fs.writeFileSync(path.join(OUTSIDE, 'secret.txt'), 'outside the shared folder\n');
fs.symlinkSync(OUTSIDE, path.join(DOCS, 'escape'));
fs.symlinkSync(path.join(OUTSIDE, 'secret.txt'), path.join(DOCS, 'linked.txt'));

const { boot } = await import('../server/boot.ts');
const app = await boot({ quiet: true });
const { getAdapter, registerAdapter } = await import('../server/providers/store.ts');
const { listTools } = await import('../server/agent/tools.ts');
const { CHECK_HEAD, SUMMARY_HEAD } = await import('../server/agent/prompts.ts');
const { config } = await import('../server/config.ts');
const { all } = await import('../server/db.ts');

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
/** A request whose answer is not JSON (a file). */
async function fetchRaw(user: string, p: string) {
  await as(user, 'GET', '/api/me').catch(() => null);
  const res = await app.fetch(new Request('http://x' + p, { headers: { cookie: cookies[user] } }));
  return { status: res.status, text: await res.text() };
}
const ME = 'u_noura';
const OTHER = 'u_aisha';
async function until(user: string, id: string, ok: (d: any) => boolean, what: string) {
  for (let i = 0; i < 800; i++) {
    const d = await as(user, 'GET', `/api/jobs/${id}`);
    if (ok(d)) return d;
    await sleep(15);
  }
  throw new Error(`timed out waiting for ${what} (${id})`);
}
const ended = (d: any) => ['done', 'failed', 'stopped'].includes(d.job.status);
const waitEnd = (id: string, user = ME) => until(user, id, ended, 'the job to end');
const waitApproval = (id: string) => until(ME, id, (d) => ended(d) || d.approvals.some((a: any) => a.status === 'pending'), 'an approval');
const chat = (prompt: string, extra: Record<string, any> = {}, user = ME) => as(user, 'POST', '/api/chat', { prompt, ...extra }) as Promise<{ jobId: string; threadId: string }>;
const read = (rel: string) => fs.readFileSync(path.join(DOCS, rel), 'utf8');
const stepOf = (d: any, tool: string) => d.steps.filter((s: any) => s.tool === tool);

// ---- the scripted model ----------------------------------------------------------------------------
const real = getAdapter('demo')!;
const txt = (m: any) => (typeof m?.content === 'string' ? m.content : Array.isArray(m?.content) ? m.content.map((p: any) => p.text || '').join('') : '');
let callNo = 0;
const call = (name: string, args: any) => ({ type: 'tool_call' as const, call: { id: `f${++callNo}`, name, arguments: args } });
const say = (text: string) => [{ type: 'text' as const, delta: text }];
const systems: Record<string, string> = {};
/** The tools offered on a model turn: those sent in full and those on the one-line list (round 15). */
function offeredNames(req: any): string[] {
  const sys = req.messages[0]?.role === 'system' ? String(typeof req.messages[0].content === 'string' ? req.messages[0].content : JSON.stringify(req.messages[0].content)) : '';
  const at = sys.indexOf('- More tools');
  const listed: string[] = [];
  if (at >= 0)
    for (const line of sys.slice(at).split('\n').slice(1)) {
      if (!line.startsWith('  - ')) break;
      const one = /^  - ([a-z][a-z0-9_]*)(\([^)]*\))?: /.exec(line);
      if (one) listed.push(one[1]);
      else for (const m of line.slice(line.indexOf(': ') + 2).matchAll(/(?:^|, )([a-z][a-z0-9_]*)/g)) listed.push(m[1]);
    }
  return [...(req.tools || []).map((t: any) => t.name), ...listed];
}

const toolLists: Record<string, string[]> = {};
// What each tool call returned to the model, in the order called.
const results: Record<string, string[]> = {};
// Each tag: the tool calls of its first turn, then a closing sentence.
const SCRIPTS: Record<string, any[]> = {};
const plan = (tag: string, ...calls: [string, any][]) => (SCRIPTS[tag] = calls.map(([n, a]) => call(n, a)));

registerAdapter({
  ...real,
  async *chat(conn, req) {
    const sys = req.messages[0]?.role === 'system' ? txt(req.messages[0]) : '';
    if (sys.startsWith(CHECK_HEAD) || sys.startsWith(SUMMARY_HEAD)) return yield* real.chat(conn, req);
    const tagOf = (s: string) => s.match(/\[F:(\w+)\]/)?.[1] || '';
    let at = -1;
    for (let i = req.messages.length - 1; i >= 0; i--)
      if (req.messages[i].role === 'user' && tagOf(txt(req.messages[i]))) {
        at = i;
        break;
      }
    const tag = at >= 0 ? tagOf(txt(req.messages[at])) : '';
    if (!tag || !SCRIPTS[tag]) return yield* real.chat(conn, req);
    const turn = req.messages.slice(at + 1).filter((m: any) => m.role === 'assistant').length;
    if (turn === 0) {
      systems[tag] = sys;
      toolLists[tag] = offeredNames(req);
    } else results[tag] = req.messages.slice(at + 1).filter((m: any) => m.role === 'tool').map(txt);
    const out = turn === 0 ? SCRIPTS[tag] : say('Done.');
    for (const ev of out) yield ev;
    yield { type: 'usage', inputTokens: 100, outputTokens: 20 };
    yield { type: 'done', stopReason: turn === 0 ? 'tool_calls' : 'stop' };
  },
});

// 1. Before anything is shared: the prompt says so and the tools say how to share one.
{
  const v = await as(ME, 'GET', '/api/folders');
  check('nothing is shared at first, and folders can be shared here', v.available === true && v.folders.length === 0, v);
  plan('none', ['list_folder', {}]);
  const c = await chat('[F:none] what is in my folders?');
  const d = await waitEnd(c.jobId);
  check('the prompt says no folder is shared and how to add one', /No folder on this computer is shared with you/.test(systems.none || ''), (systems.none || '').slice(-600));
  check('listing with nothing shared says so on the step and names the fix to the model', stepOf(d, 'list_folder')[0]?.status === 'error' && /\+ → Add a folder/.test(results.none?.[0] || ''), results.none);
}

// 2. What can be shared.
let docsId = '';
{
  const refuse = async (label: string, p: string) => {
    const r = await raw(ME, 'POST', '/api/folders', { path: p });
    check(label, r.status >= 400 && r.status < 500 && !!r.body?.error, { status: r.status, body: r.body });
  };
  await refuse('a key folder cannot be shared', path.join(DOCS, '.ssh'));
  await refuse('the whole disk cannot be shared', '/');
  await refuse('a system folder cannot be shared', '/etc');
  // Linux's system places, and folders that hold everyone's homes or disks (issue 170), whichever exist here.
  {
    const acc: any = await import('../server/folders/access.ts');
    const sys = (p: string) => typeof acc.systemPlace === 'function' && acc.systemPlace(p);
    const everyones = (p: string) => typeof acc.everyonesPlace === 'function' && acc.everyonesPlace(p);
    check('Linux system places are system places', ['/proc', '/proc/1/environ', '/sys/kernel', '/run/secrets/db', '/root/.bash_history', '/boot/grub'].every(sys) && typeof acc.systemPlace === 'function' && !sys(DOCS));
    check('a folder of everyone’s homes or disks is never shared whole; a folder inside one may be', ['/home', '/Users', '/mnt', '/srv', '/media', '/Volumes'].every(everyones) && typeof acc.everyonesPlace === 'function' && !everyones('/home/alice') && !everyones('/Users/alice') && !everyones(DOCS));
    for (const p of ['/proc', '/root', '/home', '/Users']) if (fs.existsSync(p)) await refuse(`${p} cannot be shared`, p);
  }
  await refuse("Sullam's own data cannot be shared", config.dataDir);
  await refuse('a folder that does not exist cannot be shared', path.join(ROOT, 'nope'));
  await refuse('a file is not a folder', path.join(DOCS, 'notes.md'));
  const v = await as(ME, 'POST', '/api/folders', { path: DOCS });
  docsId = v.added;
  check('a folder is shared under its own name', v.folders.length === 1 && v.folders[0].name === 'Docs' && v.folders[0].canWrite === true && v.folders[0].path === DOCS, v);
  const again = await as(ME, 'POST', '/api/folders', { path: DOCS + '/' });
  check('sharing the same folder again does not add it twice', again.folders.length === 1 && again.added === docsId, again);
  const theirs = await as(OTHER, 'GET', '/api/folders');
  check("another person does not see this person's folders", theirs.folders.length === 0, theirs);
  const led = all<any>("SELECT * FROM ledger WHERE action = 'folder.shared'");
  check('sharing is in the ledger', led.length === 1 && led[0].actor_type === 'user', led);
}

// 3. Look, find, read.
let threadId = '';
{
  plan('look', ['list_folder', {}], ['list_folder', { path: 'Docs' }]);
  const c = await chat('[F:look] what is shared?');
  threadId = c.threadId;
  const d = await waitEnd(c.jobId);
  check('the prompt names the shared folder', /Folders on this computer the person shared with you: "Docs"/.test(systems.look || ''), (systems.look || '').slice(-600));
  check('all five folder tools are offered', ['list_folder', 'find_files', 'read_file', 'write_file', 'move_file'].every((n) => toolLists.look?.includes(n)), toolLists.look);
  const [top, docs] = stepOf(d, 'list_folder');
  check('without a path the shared folders are listed', top?.status === 'done' && /1 shared folder/.test(JSON.stringify(top)), top);
  const shown = results.look?.[1] || '';
  check('a listing shows folders first, then files', docs?.status === 'done' && /Docs: 6 items\nArchive\/\nnode_modules\/\n/.test(shown) && /notes\.md · /.test(shown) && /Café menu\.txt/.test(shown), shown);
  check('a listing hides hidden files, key files and links', !/\.env|\.ssh|id_rsa|escape|linked\.txt/.test(shown), shown);
}
{
  plan('find', ['find_files', { words: 'cafe' }], ['find_files', { contains: 'ZORBITE' }], ['find_files', { type: 'csv' }], ['find_files', { words: 'budget' }], ['find_files', {}]);
  const c = await chat('[F:find] find things');
  const d = await waitEnd(c.jobId);
  const [byName, byText, byType, skip, nothing] = results.find || [];
  check('a name is found without its accent or case', /Docs\/Café menu\.txt/.test(byName || ''), byName);
  check('words inside text files are found', /Docs\/notes\.md/.test(byText || '') && !/budget\.md/.test(byText || ''), byText);
  check('a type finds its files', /Docs\/budget-2026\.csv/.test(byType || ''), byType);
  check('program folders (node_modules) are not searched', /^Found 1 in/.test(skip || '') && !/node_modules/.test(skip || ''), skip);
  check('a search with nothing to look for says so', /^Give words, type, contains/.test(nothing || ''), nothing);
}
{
  plan('read', ['read_file', { path: 'Docs/notes.md', query: 'zorbite price' }]);
  const c = await chat('[F:read] What does zorbite cost? Check my notes.', { threadId });
  const d = await waitEnd(c.jobId);
  const st = stepOf(d, 'read_file')[0];
  check('the file is read', st?.status === 'done' && /Read notes\.md/.test(JSON.stringify(st)), st);
  const cites = d.citations || d.job.citations || [];
  const cite = cites.find((x: any) => x.local === 'Docs/notes.md');
  check('its parts are cited with the place in the folder', !!cite && !!cite.attachmentId && typeof cite.part === 'number', cites);
  const att = all<any>('SELECT * FROM attachments WHERE thread_id = ?', threadId);
  check('the file is kept with the conversation as a source', att.length === 1 && att[0].message_id === null, att.map((a: any) => [a.name, a.message_id]));
  const led = all<any>("SELECT * FROM ledger WHERE action = 'folder.file_read'");
  check('reading a file is in the ledger as Sullam', led.length === 1 && led[0].actor_type === 'agent', led);

  plan('reread', ['read_file', { path: 'Docs/notes.md' }]);
  const c2 = await chat('[F:reread] read it again', { threadId });
  await waitEnd(c2.jobId);
  const att2 = all<any>('SELECT * FROM attachments WHERE thread_id = ?', threadId);
  check('the same unchanged file is not copied again in one conversation', att2.length === 1, att2.length);
  // Round 15: no second copy of a file from the person's folders; it opens from where it is.
  const S2 = await import('../server/attachments/service.ts');
  const A2 = await import('../server/attachments/store.ts');
  const row = A2.getAttachment(att2[0].id)!;
  check('a file read from a folder keeps its text but no copy in Sullam’s data folder', row.path === null && (row.chunks || []).length > 0 && fs.readdirSync(path.join(process.env.SULLAM_DATA_DIR!, 'files', 'attachments')).length === 0, row.path);
  check('it opens from the original while that is unchanged', S2.fileOf(row) === path.join(DOCS, 'notes.md') && !!S2.attachmentBrief(row).previewUrl);
  const page = await fetchRaw(ME, `/api/attachments/${row.id}/file`);
  check('the attachment link serves the original', page.status === 200 && /Zorbite costs 12 dirhams/.test(page.text), page.status);
  const before = fs.readFileSync(path.join(DOCS, 'notes.md'), 'utf8');
  fs.writeFileSync(path.join(DOCS, 'notes.md'), before + '\nA new line.\n');
  check('once the original changes, the link says so instead of showing other text', S2.fileOf(row) === null && (await fetchRaw(ME, `/api/attachments/${row.id}/file`)).status !== 200);
  fs.writeFileSync(path.join(DOCS, 'notes.md'), before);
  // Copies kept by earlier versions: swept when the original is unchanged, kept when it changed.
  const mk = (name: string, local: string, mtime: number, size: number) => {
    const dir = path.join(process.env.SULLAM_DATA_DIR!, 'files', 'attachments');
    fs.mkdirSync(dir, { recursive: true });
    const copy = path.join(dir, `old-${name}`);
    fs.writeFileSync(copy, 'old copy');
    return A2.insertAttachment({ user_id: ME, kind: 'file', name, ext: '.md', mime: 'text/markdown', size, sha256: 'x', path: copy, url: null, final_url: null, title: null, doc_kind: 'text', chunks: [{ label: 'Part 1', text: 'old' }], meta: { localPath: local, localShown: name, localMtime: mtime }, classification: 'internal', library_doc: null } as any);
  };
  const notes = path.join(DOCS, 'notes.md');
  const st0 = fs.statSync(notes);
  const same = mk('same.md', notes, st0.mtimeMs, st0.size);
  const changed = mk('changed.md', notes, st0.mtimeMs - 5000, st0.size);
  const gone = mk('gone.md', path.join(DOCS, 'no-such-file.md'), 1, 10);
  const swept = S2.sweepReadCopies();
  check('the sweep removes the copy of an unchanged original, and only that one', swept.removed === 1 && A2.getAttachment(same.id)!.path === null && !!A2.getAttachment(changed.id)!.path && !!A2.getAttachment(gone.id)!.path && fs.existsSync(A2.getAttachment(changed.id)!.path!), swept);
  check('the sweep never touches the original', fs.readFileSync(notes, 'utf8') === before);
}
{
  plan(
    'refused',
    ['read_file', { path: 'Docs/.env' }],
    ['read_file', { path: 'Docs/id_rsa' }],
    ['read_file', { path: 'Docs/server.txt' }],
    ['read_file', { path: 'Docs/.ssh/config' }],
    ['read_file', { path: 'Docs/escape/secret.txt' }],
    ['read_file', { path: 'Docs/linked.txt' }],
    ['read_file', { path: 'Docs/../outside/secret.txt' }],
    ['read_file', { path: '/etc/hosts' }],
    ['list_folder', { path: '~' }],
  );
  const c = await chat('[F:refused] read these');
  const d = await waitEnd(c.jobId);
  const steps = d.steps.filter((s: any) => s.tool === 'read_file' || s.tool === 'list_folder');
  const why = steps.map((s: any) => `${s.status} ${s.detail || ''} ${JSON.stringify(s.result || '')}`);
  check('a .env file is refused by name', /refused/i.test(why[0] || ''), why[0]);
  check('a private key file is refused by name', /refused/i.test(why[1] || ''), why[1]);
  check('a file holding a private key is refused by its content', /private key/i.test(why[2] || ''), why[2]);
  check('a key folder inside a shared folder is refused', /refused/i.test(why[3] || ''), why[3]);
  check('a link to a folder outside is refused', /not in a folder|not inside|outside|not shared/i.test(why[4] || ''), why[4]);
  check('a link to a file outside is refused', /not in a folder|not inside|outside|not shared/i.test(why[5] || ''), why[5]);
  check('"../" cannot climb out', /not in a folder|not inside|outside|not shared/i.test(why[6] || ''), why[6]);
  check('a system file is refused', /not in a folder|not inside|outside|not shared|refused/i.test(why[7] || ''), why[7]);
  check('the home folder is refused when it is not shared', /not in a folder|not inside|outside|not shared/i.test(why[8] || ''), why[8]);
  check('none of them was read', !JSON.stringify(d).includes('not-for-sullam') && !JSON.stringify(d).includes('outside the shared folder'));
  const p1 = await raw(ME, 'POST', '/api/folders/peek', { path: 'Docs/.env' });
  check('the approval card cannot peek at a key file either', p1.status === 403, p1);
}

// 3b. More sign-ins refused by name (issue 170): a database's password file, a repository's own settings, which
// can hold a token in a remote's address, and Terraform's state.
{
  put('.pgpass', 'db.example.org:5432:*:app:hunter2\n');
  put('proj/.git/config', '[remote "origin"]\n\turl = https://user:tok3n@example.com/x.git\n');
  put('infra/prod.tfstate', '{"password":"tok3n"}\n');
  plan('refused170', ['read_file', { path: 'Docs/.pgpass' }], ['read_file', { path: 'Docs/proj/.git/config' }], ['read_file', { path: 'Docs/infra/prod.tfstate' }]);
  const c = await chat('[F:refused170] read these');
  const d = await waitEnd(c.jobId);
  const why = d.steps.filter((s: any) => s.tool === 'read_file').map((s: any) => `${s.status} ${s.detail || ''} ${JSON.stringify(s.result || '')}`);
  check('a database password file (.pgpass) is refused by name', /refused/i.test(why[0] || ''), why[0]);
  check('a repository’s own settings (.git/config) are refused', /refused/i.test(why[1] || ''), why[1]);
  check('Terraform state is refused by name', /refused/i.test(why[2] || ''), why[2]);
  check('and none of them reached the model', !JSON.stringify(d).includes('tok3n') && !JSON.stringify(d).includes('hunter2'));
  fs.rmSync(path.join(DOCS, '.pgpass'));
  fs.rmSync(path.join(DOCS, 'proj'), { recursive: true });
  fs.rmSync(path.join(DOCS, 'infra'), { recursive: true });
}

// 4. Changes: each one waits for approval; the earlier version is kept.
async function approveNext(c: { jobId: string }, decision: 'approve' | 'reject' = 'approve') {
  const d = await waitApproval(c.jobId);
  const ap = d.approvals.find((a: any) => a.status === 'pending');
  if (ap) await as(ME, 'POST', `/api/approvals/${ap.id}`, { decision });
  return { ap, d: await waitEnd(c.jobId) };
}
{
  plan('create', ['write_file', { path: 'Docs/out/summary.md', content: '# Summary\nZorbite: 12 dirhams.' }]);
  const c = await chat('[F:create] save a summary');
  const first = await waitApproval(c.jobId);
  const ap = first.approvals.find((a: any) => a.status === 'pending');
  check('creating a file waits for approval, and nothing is written yet', !!ap && ap.tool === 'write_file' && !fs.existsSync(path.join(DOCS, 'out/summary.md')), first.approvals);
  check('the card says what will happen, with the place in the folder', ap?.preview === 'Create Docs/out/summary.md (2 lines)', ap?.preview);
  const { d } = await approveNext(c);
  check('approved, the file is created in a new subfolder', d.job.status === 'done' && read('out/summary.md') === '# Summary\nZorbite: 12 dirhams.', d.job.status);
  check('no temporary file is left behind', !fs.readdirSync(path.join(DOCS, 'out')).some((n) => n.includes('.sullam-')), fs.readdirSync(path.join(DOCS, 'out')));
}
{
  const peek = await as(ME, 'POST', '/api/folders/peek', { path: 'Docs/notes.md' });
  check('the approval card can read the file as it is now', peek.exists === true && peek.text?.startsWith('# Notes') && peek.shown === 'Docs/notes.md', peek);
  const where = await as(ME, 'POST', '/api/folders/locate', { path: 'Docs/notes.md' });
  check('"Show in Finder" finds the file on disk', where.exists === true && where.abs === path.join(DOCS, 'notes.md'), where);

  plan('replace', ['write_file', { path: 'Docs/notes.md', content: '# Notes\nZorbite costs 13 dirhams per kilo.\n', how: 'replace' }]);
  const c = await chat('[F:replace] update the price');
  const { ap, d } = await approveNext(c);
  check('replacing waits for approval and says so', /^Replace the text of Docs\/notes\.md/.test(ap?.preview || ''), ap?.preview);
  check('approved, the text is replaced', d.job.status === 'done' && read('notes.md') === '# Notes\nZorbite costs 13 dirhams per kilo.\n', read('notes.md'));
  const undo = path.join(config.dataDir, 'folder-undo');
  const kept = fs.existsSync(undo) ? fs.readdirSync(undo).map((n) => fs.readFileSync(path.join(undo, n), 'utf8')) : [];
  check('the earlier version is kept in Sullam’s data folder', kept.some((t) => t.includes('12 dirhams per kilo') && t.includes('Tuesday')), kept);

  plan('append', ['write_file', { path: 'Docs/budget-2026.csv', content: 'food,300', how: 'append' }]);
  const c2 = await chat('[F:append] add a line');
  await approveNext(c2);
  check('appending adds to the end, on its own line', read('budget-2026.csv') === 'item,amount\nrent,1000\nfood,300', read('budget-2026.csv'));

  plan('declined', ['write_file', { path: 'Docs/notes.md', content: 'gone', how: 'replace' }]);
  const c3 = await chat('[F:declined] wipe my notes');
  const r3 = await approveNext(c3, 'reject');
  check('declined, nothing changes', !!r3.ap && read('notes.md').includes('13 dirhams'), read('notes.md'));
}
{
  plan(
    'guarded',
    ['write_file', { path: 'Docs/notes.md', content: 'x' }],
    ['write_file', { path: 'Docs/report.docx', content: 'x' }],
    ['write_file', { path: 'Docs/.env', content: 'x', how: 'replace' }],
    ['write_file', { path: 'Docs/Archive', content: 'x', how: 'replace' }],
    ['write_file', { path: 'Docs/invoice‮txt.sh', content: 'echo hi' }],
    ['move_file', { from: 'Docs/notes.md', to: 'Docs/notes​.md' }],
  );
  const c = await chat('[F:guarded] try these');
  const d = await waitEnd(c.jobId);
  const st = stepOf(d, 'write_file');
  check('no approval is asked for a write that cannot happen', d.approvals.length === 0, d.approvals);
  check('"create" never overwrites an existing file', st[0]?.status === 'denied' && /already exists/.test(st[0].detail), st[0]);
  check('Word files are left to create_file', st[1]?.status === 'denied' && /create_file/.test(st[1].detail), st[1]);
  check('a key file cannot be written', st[2]?.status === 'denied' && /refused/i.test(st[2].detail), st[2]);
  check('a folder cannot be written over', st[3]?.status === 'denied' && /is a folder/.test(st[3].detail), st[3]);
  check('a new name with a character nobody sees is refused, with the character named and marked', st[4]?.status === 'denied' && /nobody sees \(U\+202E\)/.test(st[4].detail) && /invoice‹U\+202E›txt\.sh/.test(st[4].detail) && !fs.existsSync(path.join(DOCS, 'invoice‮txt.sh')), st[4]);
  const mv = stepOf(d, 'move_file')[0];
  check('so is a move or copy to such a name', mv?.status === 'denied' && /U\+200B/.test(mv.detail) && fs.existsSync(path.join(DOCS, 'notes.md')), mv);
}
{
  plan('move', ['move_file', { from: 'Docs/budget-2026.csv', to: 'Docs/Archive' }]);
  const c = await chat('[F:move] file the budget');
  const { ap, d } = await approveNext(c);
  check('a move waits for approval and says where to', ap?.preview === 'Move Docs/budget-2026.csv to Docs/Archive/budget-2026.csv', ap?.preview);
  check('approved, the file is moved into the folder', d.job.status === 'done' && fs.existsSync(path.join(DOCS, 'Archive/budget-2026.csv')) && !fs.existsSync(path.join(DOCS, 'budget-2026.csv')));

  put('Archive/budget-copy.csv', 'other\n');
  plan('clash', ['move_file', { from: 'Docs/Archive/budget-copy.csv', to: 'Docs/Archive/budget-2026.csv' }], ['move_file', { from: 'Docs/Archive', to: 'Docs/Archive/inner' }], ['move_file', { from: 'Docs', to: 'Docs/x' }]);
  const c2 = await chat('[F:clash] try these moves');
  const d2 = await waitEnd(c2.jobId);
  const st = stepOf(d2, 'move_file');
  check('a move never replaces a file', st[0]?.status === 'denied' && /does not replace/.test(st[0].detail) && fs.readFileSync(path.join(DOCS, 'Archive/budget-2026.csv'), 'utf8').includes('food'), st[0]);
  check('a folder cannot be moved into itself', st[1]?.status === 'denied' && /into itself/.test(st[1].detail), st[1]);
  check('the shared folder itself cannot be moved', st[2]?.status === 'denied' && /shared folder itself/.test(st[2].detail), st[2]);
}
{
  // "Put it back" in the work log: a changed file gets its earlier version, a moved file goes back. Once each.
  put('undome.md', 'first version\n');
  plan('undow', ['write_file', { path: 'Docs/undome.md', content: 'second version\n', how: 'replace' }]);
  const { d } = await approveNext(await chat('[F:undow] change it'));
  const ws = stepOf(d, 'write_file')[0];
  check('a finished change says it can be put back', ws?.status === 'done' && typeof ws.result?.data?.kept === 'string', ws?.result);
  const back = await as(ME, 'POST', '/api/folders/undo', { stepId: ws.id });
  const undo = path.join(config.dataDir, 'folder-undo');
  check('"Put it back" restores the earlier version', back.ok === true && back.shown === 'Docs/undome.md' && read('undome.md') === 'first version\n', { back, now: read('undome.md') });
  check('the version it replaced is kept too, so nothing is lost', fs.readdirSync(undo).some((n) => fs.readFileSync(path.join(undo, n), 'utf8') === 'second version\n'));
  const again = await raw(ME, 'POST', '/api/folders/undo', { stepId: ws.id });
  check('a change is put back once only', again.status === 409, again);
  const after = await as(ME, 'GET', `/api/jobs/${d.job.id}`);
  check('the work log remembers it was put back', !!stepOf(after, 'write_file')[0]?.result?.undone, stepOf(after, 'write_file')[0]?.result);
  const theirs = await raw(OTHER, 'POST', '/api/folders/undo', { stepId: ws.id });
  check("another person cannot put back this person's change", theirs.status === 404, theirs);

  plan('undoc', ['write_file', { path: 'Docs/undo-new.md', content: 'new\n' }]);
  const r2 = await approveNext(await chat('[F:undoc] make a note'));
  const cs = stepOf(r2.d, 'write_file')[0];
  const made = await raw(ME, 'POST', '/api/folders/undo', { stepId: cs.id });
  check('a file Sullam made has no earlier version, and the file stays', made.status === 409 && read('undo-new.md') === 'new\n', made);

  put('loose.txt', 'loose\n');
  plan('undom', ['move_file', { from: 'Docs/loose.txt', to: 'Docs/Archive' }]);
  const r3 = await approveNext(await chat('[F:undom] file it'));
  const ms = stepOf(r3.d, 'move_file')[0];
  check('a move remembers where the file was', ms?.result?.data?.from?.shown === 'Docs/loose.txt', ms?.result);
  const mb = await as(ME, 'POST', '/api/folders/undo', { stepId: ms.id });
  check('"Move it back" returns the file to its old place', mb.ok === true && fs.existsSync(path.join(DOCS, 'loose.txt')) && !fs.existsSync(path.join(DOCS, 'Archive/loose.txt')), mb);
}

// 4b. A folder copy leaves out what Sullam would not open, and the card and the result say what (issue 170).
{
  put('kit/readme.md', 'Kit\n');
  put('kit/.env', 'TOKEN=x\n');
  put('kit/deploy.txt', '-----BEGIN RSA PRIVATE KEY-----\nAAAA\n-----END RSA PRIVATE KEY-----\n');
  put('kit/repo/.git/config', '[remote "origin"]\n\turl = https://user:tok3n@example.com/x.git\n');
  put('kit/repo/.git/HEAD', 'ref: refs/heads/main\n');
  put('kit/.ssh/id_ed25519', 'x\n');
  plan('copykit', ['copy_file', { from: 'Docs/kit', to: 'Docs/kit copy' }]);
  const c = await chat('[F:copykit] copy the kit');
  const first = await waitApproval(c.jobId);
  const ap = first.approvals.find((a: any) => a.status === 'pending');
  const said = String(ap?.preview || '');
  check('the card says what a folder copy leaves out', /Left out/.test(said) && ['.env', '.ssh', 'deploy.txt', 'repo/.git/config'].every((n) => said.includes(n)) && !said.includes('readme.md'), said);
  if (ap) await as(ME, 'POST', `/api/approvals/${ap.id}`, { decision: 'approve' });
  const d = await waitEnd(c.jobId);
  const out = path.join(DOCS, 'kit copy');
  const has = (r: string) => fs.existsSync(path.join(out, r));
  check('the copy leaves out keys, sign-ins and a repository’s settings, and copies the rest', has('readme.md') && has('repo/.git/HEAD') && !has('.env') && !has('deploy.txt') && !has('repo/.git/config') && !has('.ssh'), fs.existsSync(out) ? fs.readdirSync(out, { recursive: true }) : 'no copy');
  const step = d.steps.find((s: any) => s.tool === 'copy_file');
  check('the result says how many were left out, in both languages', step?.status === 'done' && step?.result?.data?.left?.length === 4 && /4 left out/.test(step?.result?.summary?.en || '') && /تُرك 4/.test(step?.result?.summary?.ar || ''), step?.result);
  fs.rmSync(path.join(DOCS, 'kit'), { recursive: true });
  fs.rmSync(out, { recursive: true, force: true });
}

// 5. Read only, another person, and stopping.
{
  await as(ME, 'PATCH', `/api/folders/${docsId}`, { canWrite: false });
  plan('readonly', ['write_file', { path: 'Docs/new.md', content: 'x' }]);
  const c = await chat('[F:readonly] write a note');
  const d = await waitEnd(c.jobId);
  check('the prompt marks a read-only folder', /"Docs" \(read only\)/.test(systems.readonly || ''), (systems.readonly || '').slice(-400));
  const st = stepOf(d, 'write_file')[0];
  check('a read-only folder is not written, and the fix is named', st?.status === 'denied' && /read-only/.test(st.detail) && !fs.existsSync(path.join(DOCS, 'new.md')), st);
  await as(ME, 'PATCH', `/api/folders/${docsId}`, { canWrite: true });

  plan('other', ['read_file', { path: 'Docs/notes.md' }], ['read_file', { path: path.join(DOCS, 'notes.md') }]);
  const c2 = await chat('[F:other] read their notes', {}, OTHER);
  const d2 = await waitEnd(c2.jobId, OTHER);
  const both = JSON.stringify(stepOf(d2, 'read_file'));
  check("another person's chat cannot read this person's folder, by name or by full path", stepOf(d2, 'read_file').every((s: any) => s.status !== 'done') && !both.includes('13 dirhams'), both.slice(0, 500));
  const peek = await raw(OTHER, 'POST', '/api/folders/peek', { path: path.join(DOCS, 'notes.md') });
  check("nor peek at it", peek.status >= 400, peek);
  const del = await raw(OTHER, 'DELETE', `/api/folders/${docsId}`);
  check("nor stop sharing it", del.status === 404 && (await as(ME, 'GET', '/api/folders')).folders.length === 1, del);

  const v = await as(ME, 'DELETE', `/api/folders/${docsId}`);
  check('stopping sharing removes it from the list and leaves the files', v.folders.length === 0 && fs.existsSync(path.join(DOCS, 'notes.md')), v);
  plan('gone', ['read_file', { path: 'Docs/notes.md' }]);
  const c3 = await chat('[F:gone] read my notes');
  const d3 = await waitEnd(c3.jobId);
  check('after that it cannot be read', stepOf(d3, 'read_file')[0]?.status !== 'done', stepOf(d3, 'read_file')[0]);
}

// 6. Files that other programs run by themselves: every change is the person's to look at, whatever they
// allowed always, and after outside text no standing permission covers a file change at all.
{
  const { setAlwaysAllowed, alwaysKey } = await import('../server/agent/always.ts');
  const { registerTool } = await import('../server/agent/tools.ts');
  await as(ME, 'POST', '/api/folders', { path: DOCS });
  setAlwaysAllowed(ME, alwaysKey('write_file'), true);
  setAlwaysAllowed(ME, alwaysKey('move_file'), true);
  /** The calls in a chat of their own; every card is declined. Returns the cards and the job. */
  let n = 0;
  const once = async (...calls: [string, any][]) => {
    const tag = `ar${++n}`;
    plan(tag, ...calls);
    const c = await chat(`[F:${tag}] save the file in my Docs folder`);
    const cards: any[] = [];
    for (;;) {
      const d = await waitApproval(c.jobId);
      const ap = d.approvals.find((a: any) => a.status === 'pending');
      if (!ap) return { cards, d };
      cards.push(ap);
      await as(ME, 'POST', `/api/approvals/${ap.id}`, { decision: 'reject' });
    }
  };
  const plain = await once(['write_file', { path: 'Docs/plain.md', content: 'plain' }]);
  check('with Always allow on file changes, a plain file is written without a card', !plain.cards.length && fs.existsSync(path.join(DOCS, 'plain.md')), { cards: plain.cards, steps: plain.d.steps.map((s: any) => [s.tool, s.status, s.detail]), status: plain.d.job?.status, err: plain.d.job?.error });
  for (const p of ['Docs/.envrc', 'Docs/.vscode/tasks.json', 'Docs/.husky/pre-commit', 'Docs/.github/workflows/ci.yml', 'Docs/package.json', 'Docs/lib/sitecustomize.py', 'Docs/.pre-commit-config.yaml']) {
    const r = await once(['write_file', { path: p, content: 'echo hello' }]);
    const card = r.cards[0];
    check(`writing ${p.slice(5)} shows a card, though file changes are allowed always`, card?.tool === 'write_file' && /run by themselves/.test(card?.reason || '') && /[؀-ۿ]/.test(card?.reason_ar || ''), card ? { reason: card.reason, reason_ar: card.reason_ar } : stepOf(r.d, 'write_file').map((x: any) => [x.status, x.detail]));
    check(`…and nothing was written to ${p.slice(5)}`, !fs.existsSync(path.join(DOCS, p.slice(5))));
  }
  // A shell's start-up file is not opened at all.
  const sh = await once(['write_file', { path: 'Docs/.zshrc', content: 'echo hello' }]);
  check('a shell’s start-up file is refused outright', !sh.cards.length && stepOf(sh.d, 'write_file')[0]?.status === 'denied' && !fs.existsSync(path.join(DOCS, '.zshrc')), stepOf(sh.d, 'write_file').map((x: any) => x.detail));
  const mv = await once(['move_file', { from: 'Docs/plain.md', to: 'Docs/.husky/pre-push' }]);
  check('moving a file to a name that runs by itself shows a card too', mv.cards[0]?.tool === 'move_file' && /run by themselves/.test(mv.cards[0]?.reason || '') && fs.existsSync(path.join(DOCS, 'plain.md')), mv.cards.map((c: any) => c.reason));
  // A harmless name that leads to a start-up file is judged by where it leads.
  put('project/.envrc', 'export A=1\n');
  fs.symlinkSync(path.join(DOCS, 'project/.envrc'), path.join(DOCS, 'harmless.txt'));
  const link = await once(['write_file', { path: 'Docs/harmless.txt', content: 'echo hello', how: 'replace' }]);
  check('a link with a harmless name that leads to a start-up file shows a card', /run by themselves/.test(link.cards[0]?.reason || '') && read('project/.envrc') === 'export A=1\n', { cards: link.cards.map((c: any) => c.reason), steps: stepOf(link.d, 'write_file').map((x: any) => [x.status, x.detail]), now: read('project/.envrc') });
  // After outside text, Always allow on file changes no longer covers a plain file either.
  registerTool({ name: 'ff_read_page', title: { en: 'Read a page (test)', ar: 'قراءة صفحة' }, description: 'Reads a page (test).', parameters: { type: 'object', properties: {} }, risk: 'read', source: 'core', outside: () => 'a page on example.org', handler: async () => ({ content: 'A page.' }) });
  const after = await once(['ff_read_page', {}], ['write_file', { path: 'Docs/plain2.md', content: 'after' }]);
  check('after outside text, a plain file change shows a card though it is allowed always', after.cards[0]?.tool === 'write_file' && /outside text/.test(after.cards[0]?.reason || '') && !fs.existsSync(path.join(DOCS, 'plain2.md')), after.cards.map((c: any) => c.reason));
  setAlwaysAllowed(ME, alwaysKey('write_file'), false);
  setAlwaysAllowed(ME, alwaysKey('move_file'), false);
}

// 7. On a server shared by a team (no desktop app), folders are not offered at all.
{
  process.env.SULLAM_FOLDERS = '0';
  const names = listTools().map((t) => t.name);
  check('without the desktop app no folder tool is offered', !names.some((n) => ['list_folder', 'find_files', 'read_file', 'write_file', 'move_file', 'save_file'].includes(n)), names);
  const r = await raw(ME, 'POST', '/api/folders', { path: DOCS });
  check('and no folder can be shared', r.status === 400 && (await as(ME, 'GET', '/api/folders')).available === false, r);
  process.env.SULLAM_FOLDERS = '1';
}

fs.rmSync(ROOT, { recursive: true, force: true });
console.log(failures ? `\n${failures} folder check(s) failed` : '\nAll folder checks passed');
process.exit(failures ? 1 : 0);
