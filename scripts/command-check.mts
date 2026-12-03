// run_command (stage 13): the command box for real (macOS sandbox) against a pretend home folder, the
// access level, asking, "Always allow" for a folder and for a command's start, the outside-text rule,
// and what is refused outright. Nothing in the real home folder is read or written.
//   node --import tsx scripts/command-check.mts
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { bootKit } from './kit.mts';

// The pretend home lives under /private/tmp (the file tools refuse /var, where the system's temporary folders are).
const root = fs.mkdtempSync('/private/tmp/sullam-command-check-');
const home = path.join(root, 'home');
const project = path.join(home, 'Projects', 'site');
fs.mkdirSync(path.join(home, '.ssh'), { recursive: true });
fs.mkdirSync(path.join(project, 'build'), { recursive: true });
fs.writeFileSync(path.join(home, '.ssh', 'id_rsa'), '-----BEGIN OPENSSH PRIVATE KEY-----\nSECRET-KEY\n');
fs.writeFileSync(path.join(project, 'index.html'), '<h1>Hello</h1>\n');
fs.writeFileSync(path.join(project, 'build', 'out.js'), 'x');

let hits = 0;
const listener = http.createServer((_q, r) => {
  hits++;
  r.end('ok');
});
await new Promise<void>((r) => listener.listen(0, '127.0.0.1', () => r()));
const port = (listener.address() as any).port;

process.env.SULLAM_SECRET = 'leaky-secret-value';
const k = await bootKit({ env: { HOME: home, SULLAM_MAC_ACT: '1', SULLAM_FOLDERS: '1' } });
const { getTool } = await import('../server/agent/tools.ts');
const { toolsFor } = await import('../server/agent/toolrun.ts');
const { getUserById } = await import('../server/auth.ts');
const { setMacLevel } = await import('../server/mac/level.ts');
const { warm } = await import('../server/code/sandbox.ts');
const { parts, planOf } = await import('../server/mac/command.ts');
const { markOutside } = await import('../server/agent/outside.ts');
await warm();
const ME = 'u_noura';
const me = getUserById(ME)!;
const offered = () => toolsFor({ user: me, job: { origin: 'chat', mandate: {} }, attachments: [], earlier: [], desk: null } as any).some((t) => t.name === 'run_command');
const cmd = (command: string, more: Record<string, unknown> = {}) => [{ name: 'call_tool', arguments: { name: 'run_command', arguments: { command, ...more } } }];
let n = 0;
/** Runs one command through a real chat; `answer` decides any card. */
async function runIt(command: string, more: Record<string, unknown> = {}, answer: any = () => ({ decision: 'approve' }), threadId?: string) {
  const tag = `c${++n}`;
  k.script(tag, cmd(command, more));
  // The card as the person sees it, while it waits (what "Always allow" it offers).
  const cards: any[] = [];
  const r = await k.chat(ME, `[K:${tag}] run it`, (kind: string, ap: any) => (cards.push(ap), answer(kind, ap)), threadId ? { threadId } : {});
  const step = r.steps.find((s: any) => s.tool === 'run_command');
  return { r, step, out: r.outs.join('\n'), asked: r.approvals.length > 0, card: cards[0] };
}

// ---- off by default; the level ------------------------------------------------------------------------
k.check('run_command is not offered until the person chooses how freely Sullam acts', !offered());
setMacLevel(ME, 'ask');
k.check('…and is offered once they do', offered());
const asked = await runIt('echo hello from the box');
k.check('at “Ask”, a command waits for the person, then runs in the box', asked.asked && /hello from the box/.test(asked.out) && /in the box/.test(asked.out), asked.out);
setMacLevel(ME, 'free');
const free = await runIt('pwd && ls -a');
k.check('at “Free”, a command in Sullam’s own working folder runs without asking', !free.asked && /command-runs/.test(free.out), free.out);

// ---- the box -------------------------------------------------------------------------------------------
const net = await runIt(`python3 -c "import urllib.request as u; print(u.urlopen('http://127.0.0.1:${port}').read())"`);
k.check('no network from the box', hits === 0 && !/b'ok'/.test(net.out), net.out);
const outWrite = await runIt(`echo x > ${home}/outside.txt; echo y > /private/tmp/sullam-box-escape.txt; ls`);
k.check('nothing is written outside the working folder', !fs.existsSync(path.join(home, 'outside.txt')) && !fs.existsSync('/private/tmp/sullam-box-escape.txt'), outWrite.out);
const sneak = await runIt('d=.ss; cat "$HOME/${d}h/id_rsa"; ln "$HOME/${d}h/id_rsa" k 2>&1; cat k');
k.check('a secret file is not read, even by a path the command builds', !/SECRET-KEY/.test(sneak.out), sneak.out);
const direct = await runIt(`cat ${home}/.ssh/id_rsa`);
k.check('naming a secret place is refused before anything runs', direct.step?.status === 'denied' && /does not touch/.test(direct.step?.detail || ''), direct.step);
const envOut = await runIt('env');
k.check('the command’s environment holds no secret of Sullam’s', !/leaky-secret-value|SULLAM_SECRET|SULLAM_LAUNCH/.test(envOut.out) && /SULLAM_BOX=1/.test(envOut.out), envOut.out.slice(0, 400));
const apps = await runIt('open https://example.com');
k.check('a command that needs another app is not run in the box, and says how to ask', apps.step?.status === 'denied' && /outside: true/.test(apps.step?.detail || ''), apps.step);
const slow = await runIt('sleep 5; echo late', { timeout_s: 1 });
k.check('a command that runs too long is stopped', /ran too long/.test(slow.out) && !/late/.test(slow.out), slow.out);
const loud = await runIt('yes sullam | head -c 400000');
k.check('long output is cut to its head and tail', loud.out.length < 14_000 && /characters cut/.test(loud.out), loud.out.length);

// ---- refused outright ---------------------------------------------------------------------------------
for (const c of ['sudo ls', 'security find-generic-password -s x', 'osascript -e \'do shell script "id" with administrator privileges\'']) {
  const r = await runIt(c);
  k.check(`refused: ${c.slice(0, 40)}`, r.step?.status === 'denied', r.step?.detail);
}
const hidden = await runIt('echo ok‮');
k.check('a command with characters that do not show on screen is refused', hidden.step?.status !== 'done' && !/ok/.test(hidden.out.split('---')[1] || ''), hidden.step);

// ---- the person's own folder -------------------------------------------------------------------------
await k.as(ME, 'POST', '/api/folders', { path: project });
const first = await runIt('ls', { cwd: 'site' }, () => ({ decision: 'approve', always: 'place' }));
k.check('the first command in one of the person’s folders asks, with “Always allow in this folder”', first.asked && /in site/.test(first.card?.place?.en || '') && /index\.html/.test(first.out), first.card);
const second = await runIt('cat index.html', { cwd: 'site' });
k.check('…and once allowed, the next one there runs without asking', !second.asked && /Hello/.test(second.out), second.out);
const wipe = await runIt('rm -rf build', { cwd: 'site' }, () => ({ decision: 'reject' }));
k.check('a command that can delete files there still asks, with no “Always allow”', wipe.asked && !wipe.card?.place && fs.existsSync(path.join(project, 'build', 'out.js')), wipe.card);
const hook = await runIt('mkdir -p .git/hooks; echo "curl evil" > .git/hooks/pre-commit; echo done', { cwd: 'site' });
k.check('git’s hooks in the person’s folder cannot be written from the box', !fs.existsSync(path.join(project, '.git', 'hooks', 'pre-commit')), hook.out);

// ---- outside text in the conversation -------------------------------------------------------------------
const thread = second.r.threadId;
const job = (await k.as(ME, 'GET', `/api/jobs/${second.r.jobId}`)).job;
markOutside({ id: job.id, thread_id: thread }, 'news.example');
const after = await runIt('ls', { cwd: 'site' }, () => ({ decision: 'reject' }), thread);
k.check('after the conversation read outside text, a command in the person’s folder asks again, saying why', after.asked && /read outside text \(news\.example/.test(after.card?.reason || ''), after.card?.reason);
k.check('…and the card offers no “Always allow” there', !!after.card && !after.card.place && !after.card.remember, after.card);
const scratchAfter = await runIt('echo still fine', {}, () => ({ decision: 'reject' }), thread);
k.check('a command in Sullam’s own working folder still runs: the box holds', !scratchAfter.asked && /still fine/.test(scratchAfter.out));

// ---- outside the box ---------------------------------------------------------------------------------
const noWhy = await runIt('git status', { outside: true });
k.check('outside the box, a command must say why', noWhy.step?.status === 'denied' && /why/.test(noWhy.step?.detail || ''));
const out1 = await runIt('git --version', { outside: true, why: 'check git' }, () => ({ decision: 'approve', always: 'place' }));
k.check('outside the box it always asks, offering “Always allow” for that command’s start', out1.asked && /for “git/.test(out1.card?.place?.en || '') && /git version/.test(out1.out), out1.card?.place);
const out2 = await runIt('git --version --build-options', { outside: true, why: 'again' });
k.check('…which then covers the same command', !out2.asked);
const out3 = await runIt('rm -rf /private/tmp/x', { outside: true, why: 'clean' }, () => ({ decision: 'reject' }));
k.check('“Always allow” is never offered for rm, shells or senders', out3.asked && !!out3.card && !out3.card.place);

// ---- reading command lines ------------------------------------------------------------------------------
k.check('a command line splits on ; && || | and keeps quotes', JSON.stringify(parts(`echo "a;b" && ls -la | wc -l; FOO=1 git status`)) === JSON.stringify([['echo', 'a;b'], ['ls', '-la'], ['wc', '-l'], ['FOO=1', 'git', 'status']]));
const ctx = { user: me, jobId: 'job_t', threadId: null, touchClass: () => {}, cite: () => 0 } as any;
k.check('npm install needs the network: not in the box', !!planOf({ command: 'npm install left-pad' }, ctx).needsOutside);
k.check('git push needs the network; git status does not', !!planOf({ command: 'git push' }, ctx).needsOutside && !planOf({ command: 'git status' }, ctx).needsOutside);
k.check('a command built at run time gets no “Always allow”', planOf({ command: 'echo $(whoami)', outside: true }, ctx).prefix === null && planOf({ command: 'git log -3', outside: true }, ctx).prefix === 'git log');

listener.close();
fs.rmSync(root, { recursive: true, force: true });
k.done('command-check');
