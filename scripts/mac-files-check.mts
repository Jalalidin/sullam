// The whole home folder (stage 13): once the person lets Sullam act on this Mac, their home folder is one
// more folder ("~"). Checked against a pretend home under /private/tmp, a stand-in for Spotlight that lists
// everything (so its answers are held to the same rules), and the Mac helper's stand-in for the Trash.
// The folders macOS guards wait for the check at the Mac. Nothing in the real home folder is touched.
//   node --import tsx scripts/mac-files-check.mts
import fs from 'node:fs';
import path from 'node:path';
import { bootKit } from './kit.mts';

const root = fs.mkdtempSync('/private/tmp/sullam-mac-files-');
const home = path.join(root, 'home');
const put = (rel: string, text = 'x') => {
  fs.mkdirSync(path.dirname(path.join(home, rel)), { recursive: true });
  fs.writeFileSync(path.join(home, rel), text);
};
put('notes.md', '# Notes\nBudget meeting on Sunday.\n');
put('Projects/site/index.html', '<h1>Hello</h1>\n');
put('Projects/site/.git/config', '[core]\n');
put('Projects/site/.git/HEAD', 'ref: refs/heads/main\n');
put('Projects/budget 2026.csv', 'item,amount\nrent,100\n');
put('Documents/plan.md', 'The plan.\n');
put('Downloads/old installer.dmg', 'dmg');
put('Desktop/todo.txt', 'buy milk\n');
put('.zsh_history', 'export TOKEN=secret-in-history\n');
put('.ssh/id_ed25519', '-----BEGIN OPENSSH PRIVATE KEY-----\n');
put('Library/Mail/inbox.txt', 'private mail\n');
put('Applications/Tool.app/Contents/Info.plist', '<plist/>');
put('Projects/budget notes.txt', 'Budget for the house.\n');
// Spotlight's stand-in: every file under the folder asked, hidden and private ones too, whatever the query.
const mdfind = path.join(root, 'mdfind.mjs');
fs.writeFileSync(
  mdfind,
  `import fs from 'node:fs'; import path from 'node:path';
const a = process.argv.slice(2); const dir = a[a.indexOf('-onlyin') + 1];
fs.appendFileSync(${JSON.stringify(path.join(root, 'mdfind.log'))}, a[a.length - 1] + '\\n');
const out = []; const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); out.push(p); if (e.isDirectory()) walk(p); } };
walk(dir); process.stdout.write(out.join('\\n') + '\\n');`,
);
const worldFile = path.join(root, 'world.json');
fs.writeFileSync(worldFile, JSON.stringify({ status: {} }));
const stand = path.join(process.cwd(), 'scripts', 'fixtures', 'mac-stand-in.mjs');

const k = await bootKit({ env: { HOME: home, SULLAM_MAC_ACT: '1', SULLAM_FOLDERS: '1', SULLAM_MDFIND: mdfind, SULLAM_MAC_HELPER: stand, SULLAM_MAC_WORLD: worldFile, SULLAM_MAC_OPEN: '/usr/bin/true' } });
const { toolsFor } = await import('../server/agent/toolrun.ts');
const { getUserById } = await import('../server/auth.ts');
const { setMacLevel } = await import('../server/mac/level.ts');
const { resolvePath, grantsFor, setGuardedState, SECRET_DIRS } = await import('../server/folders/access.ts');
const { markOutside } = await import('../server/agent/outside.ts');
const { sweepUndo } = await import('../server/resident/upkeep.ts');
const { config, rootDir } = await import('../server/config.ts');
const ME = 'u_noura';
const me = getUserById(ME)!;
const offered = (name: string) => toolsFor({ user: me, job: { origin: 'chat', mandate: {} }, attachments: [], earlier: [], desk: null } as any).some((t) => t.name === name);
const call = (name: string, args: Record<string, unknown>) => [{ name: 'call_tool', arguments: { name, arguments: args } }];
let n = 0;
async function run(name: string, args: Record<string, unknown>, answer: any = () => ({ decision: 'approve' }), threadId?: string) {
  const tag = `f${++n}`;
  k.script(tag, call(name, args));
  const cards: any[] = [];
  const r = await k.chat(ME, `[K:${tag}] do it`, (kind: string, ap: any) => (cards.push(ap), answer(kind, ap)), threadId ? { threadId } : {});
  const step = r.steps.find((s: any) => s.tool === name);
  return { r, step, out: r.outs.join('\n'), asked: r.approvals.length > 0, card: cards[0] };
}
const refused = (p: string, write = false) => {
  try {
    resolvePath(me, p, { write });
    return '';
  } catch (e) {
    return (e as Error).message;
  }
};

// ---- off: only shared folders ----------------------------------------------------------------------------
k.check('with Sullam off on this Mac, the home folder is not open', grantsFor(ME).length === 0 && /No folder/.test(refused('~/notes.md')));
setMacLevel(ME, 'ask');
k.check('once the person lets Sullam act on this Mac, the home folder is one more folder, "~"', grantsFor(ME).some((g) => g.id === 'home' && g.name === '~') && !refused('~/notes.md'));
const listed = await run('list_folder', { path: '~' });
k.check('list_folder looks in the home folder without asking', !listed.asked && /notes\.md/.test(listed.out) && /Projects\//.test(listed.out) && !/zsh_history|\.ssh/.test(listed.out), listed.out);

// ---- what stays closed -----------------------------------------------------------------------------------
k.check('shell history is refused by name', /keys, passwords/.test(refused('~/.zsh_history')));
k.check('a key folder is refused', !!refused('~/.ssh/id_ed25519'));
k.check('the Library is refused', /system|Library|refused/.test(refused('~/Library/Mail/inbox.txt')));
k.check('nothing is changed inside a .git folder', /\.git folder/.test(refused('~/Projects/site/.git/HEAD', true)) && !refused('~/Projects/site/.git/HEAD'));
// A repository's own settings can hold a token in a remote's address: not read, like a sign-in file (issue 170).
k.check('a repository’s settings (.git/config) are refused by name', /keys, passwords/.test(refused('~/Projects/site/.git/config')));
k.check('nothing is changed inside an app', /inside an app/.test(refused('~/Applications/Tool.app/Contents/Info.plist', true)));
// A checkout that itself sits inside a folder Sullam refuses by name (a git worktree under .claude, say) cannot
// be shared at all, so this part cannot be tried there: it says so and goes on. CI's checkout has no such folder
// above it and always tries it.
const refusedAbove = rootDir.split(path.sep).find((part) => SECRET_DIRS.has(part.toLowerCase()));
if (refusedAbove) {
  const r = await k.raw(ME, 'POST', '/api/folders', { path: path.join(rootDir, 'docs') });
  k.check(`this checkout sits inside "${refusedAbove}", which Sullam refuses by name, so sharing it is refused (the program-files part is not tried here)`, r.status === 403 && /keys, passwords/.test(r.text), [r.status, r.text.slice(0, 200)]);
} else {
  await k.as(ME, 'POST', '/api/folders', { path: path.join(rootDir, 'docs') });
  k.check("Sullam's own program files are never changed, even in a folder the person shared", /own program files/.test(refused(path.join(rootDir, 'docs', 'TEST_PLAN.md'), true)));
}

// ---- the folders macOS guards -----------------------------------------------------------------------------
k.check('Documents is closed until it was checked at the Mac, and the reason says how', /Check folders/.test(refused('~/Documents/plan.md')));
const view = await k.as(ME, 'GET', '/api/mac');
k.check('Settings shows each guarded folder as not checked', view.act?.folders?.length === 4 && view.act.folders.every((f: any) => f.state === 'unchecked'), view.act);
fs.chmodSync(path.join(home, 'Downloads'), 0o000);
const checked = await k.as(ME, 'POST', '/api/mac/folders/check');
fs.chmodSync(path.join(home, 'Downloads'), 0o755);
const st = Object.fromEntries(checked.folders.map((f: any) => [f.id, f.state]));
k.check('the check marks a folder macOS lets in as allowed, and one it blocks as blocked', st.documents === 'allowed' && st.desktop === 'allowed' && st.downloads === 'denied' && st.icloud === 'allowed', st);
k.check('…then Documents opens', !refused('~/Documents/plan.md'));
k.check('…and a blocked folder says where to allow it', /System Settings/.test(refused('~/Downloads/old installer.dmg')));
setGuardedState({ downloads: 'allowed' });

// ---- finding, with Spotlight --------------------------------------------------------------------------------
setGuardedState({ desktop: 'unchecked' });
const found = await run('find_files', { words: 'budget' });
k.check('find_files asks Spotlight for the home folder, with the words as a quoted value', /kMDItemFSName == "\*budget\*"cd/.test(fs.readFileSync(path.join(root, 'mdfind.log'), 'utf8')), found.out);
k.check('…and keeps only what a walk would: no hidden, private or system files', /budget 2026\.csv/.test(found.out) && /budget notes\.txt/.test(found.out) && !/zsh_history|Library|\.ssh/.test(found.out), found.out);
const all = await run('find_files', { type: 'txt' });
k.check('a guarded folder not yet checked stays out of the answers', /budget notes\.txt/.test(all.out) && !/todo\.txt/.test(all.out), all.out);
setGuardedState({ desktop: 'allowed' });

// ---- copying, at Free -------------------------------------------------------------------------------------
setMacLevel(ME, 'free');
const copied = await run('copy_file', { from: '~/notes.md', to: '~/Projects' });
k.check('at Free, a copy runs without asking', !copied.asked && fs.existsSync(path.join(home, 'Projects', 'notes.md')), copied.out);
const again = await run('copy_file', { from: '~/notes.md', to: '~/Projects' });
k.check('a copy never replaces a file', again.step?.status === 'denied' && /already exists/.test(again.step?.detail || ''), again.step);
const dir = await run('copy_file', { from: '~/Projects/site', to: '~/site copy' });
k.check('a folder is copied, all but a repository’s settings, and the result says so', fs.existsSync(path.join(home, 'site copy', 'index.html')) && fs.existsSync(path.join(home, 'site copy', '.git', 'HEAD')) && !fs.existsSync(path.join(home, 'site copy', '.git', 'config')) && /Left out[^.]*\.git\/config/.test(dir.out), dir.out);
const back = await k.as(ME, 'POST', '/api/folders/undo', { stepId: copied.step.id });
k.check('Take the copy away moves it into Sullam’s keeping, not gone', back.ok && !fs.existsSync(path.join(home, 'Projects', 'notes.md')) && fs.readdirSync(path.join(config.dataDir, 'folder-undo')).some((f) => f.endsWith('notes.md')));

// ---- the Trash ------------------------------------------------------------------------------------------
k.check('trash_file is offered with the helper', offered('trash_file'));
const trashed = await run('trash_file', { path: '~/Downloads/old installer.dmg' }, () => ({ decision: 'approve', always: true }));
k.check('moving to the Trash asks even at Free, and the card offers no “Always”', trashed.asked && !trashed.card?.remember && !trashed.card?.place, trashed.card);
k.check('…then the file is in the Trash, not deleted', !fs.existsSync(path.join(home, 'Downloads', 'old installer.dmg')) && fs.existsSync(path.join(root, 'Trash', 'old installer.dmg')), trashed.out);
const restored = await k.as(ME, 'POST', '/api/folders/undo', { stepId: trashed.step.id });
k.check('Bring it back returns it where it was', restored.ok && fs.existsSync(path.join(home, 'Downloads', 'old installer.dmg')));
const root2 = await run('trash_file', { path: '~' });
k.check('the home folder itself is never moved to the Trash', root2.step?.status === 'denied', root2.step);

// ---- outside text ----------------------------------------------------------------------------------------
const thread = dir.r.threadId;
markOutside({ id: dir.r.jobId, thread_id: thread }, 'news.example');
const tainted = await run('copy_file', { from: '~/notes.md', to: '~/notes copy.md' }, () => ({ decision: 'reject' }), thread);
k.check('after the conversation read outside text, a copy at Free asks again', tainted.asked && !fs.existsSync(path.join(home, 'notes copy.md')), tainted.card);

// ---- keeping ------------------------------------------------------------------------------------------------
const undoDir = path.join(config.dataDir, 'folder-undo');
const old = path.join(undoDir, 'old-version.md');
fs.writeFileSync(old, 'old');
fs.utimesSync(old, new Date(Date.now() - 100 * 86_400_000), new Date(Date.now() - 100 * 86_400_000));
const swept = sweepUndo();
k.check('earlier versions older than 90 days are removed; newer ones stay', swept === 1 && !fs.existsSync(old) && fs.readdirSync(undoDir).length > 0);

// ---- back to off --------------------------------------------------------------------------------------------
setMacLevel(ME, 'off');
k.check('switched off, the home folder closes again', !grantsFor(ME).some((g) => g.id === 'home') && !!refused('~/notes.md'));

fs.rmSync(root, { recursive: true, force: true });
k.done('mac-files-check');
