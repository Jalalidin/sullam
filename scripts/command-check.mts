// run_command (stage 13): the command box for real (macOS sandbox) against a pretend home folder, the
// access level, asking, "Always allow" for a folder and for a command's start, the outside-text rule,
// and what is refused outright. Commands that keep running (stage 17): listening on this Mac only, named
// ports, asking, check and stop, ended for sure (a process that leaves its group, the server going away,
// leftovers of an earlier run), limits. Nothing in the real home folder is read or written. Listeners use
// Apple's own Python, which the Mac's firewall lets through without asking.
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


// ---- commands that keep running (stage 17) ----------------------------------------------------------------
const PY = '/usr/bin/python3';
const R = await import('../server/mac/running.ts');
const { config } = await import('../server/config.ts');
const { spawn: spawnProc, spawnSync: runProc } = await import('node:child_process');
// Apple's python3 is a small program that looks the real one up and keeps what it found in a file of its own
// in the Mac's temporary folder. On a Mac where it has never run (a new CI machine), its first run has to write
// that file, which the command box does not let a command do, so the commands below never started there. Run
// it once here, outside the box, the way anyone who uses python on their Mac already has.
runProc(PY, ['-c', 'pass'], { stdio: 'ignore', timeout: 60_000 });
const crypto = await import('node:crypto');
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const until = async (ok: () => boolean, ms = 6000) => {
  for (let t = 0; t < ms && !ok(); t += 100) await new Promise((r) => setTimeout(r, 100));
  return ok();
};
async function callIt(name: string, args: Record<string, unknown>, answer: any = () => ({ decision: 'approve' }), threadId?: string) {
  const tag = `c${++n}`;
  k.script(tag, [{ name: 'call_tool', arguments: { name, arguments: args } }]);
  const cards: any[] = [];
  const r = await k.chat(ME, `[K:${tag}] go`, (kind: string, ap: any) => (cards.push(ap), answer(kind, ap)), threadId ? { threadId } : {});
  return { r, out: r.outs.join('\n'), cards };
}
const mine = () => R.listKept(ME).filter((x) => x.status === 'running');

const plainBind = await runIt(`${PY} -c "import socket;s=socket.socket();s.bind(('127.0.0.1',0));s.listen();print('bound')"`);
k.check('an ordinary command in the box still cannot open a port', !/\bbound\b/.test(plainBind.out.split('--- output ---')[1] || ''), plainBind.out);
const amp = await runIt('sleep 1 &');
const noh = await runIt('nohup sleep 1');
const redirect = await runIt('ls 2>&1 && echo two');
k.check('leaving something running without keep is refused, pointing to keep: true', amp.step?.status === 'denied' && /keep: true/.test(amp.step?.detail || '') && noh.step?.status === 'denied', [amp.step?.detail, noh.step?.detail]);
k.check('…but 2>&1 and && are not mistaken for it', redirect.step?.status === 'done' && /two/.test(redirect.out), redirect.out);

const keptCard: any[] = [];
const served = await runIt(`${PY} -u -m http.server 0 --bind 127.0.0.1`, { cwd: 'site', keep: true }, (_k: string, ap: any) => (keptCard.push(ap), { decision: 'approve' }));
const web1 = mine()[0];
k.check('starting a command that keeps running asks even at Free, saying it keeps running, in both languages, with no “Always allow”', served.asked && /keeps running until you or Sullam stop it/.test(keptCard[0]?.reason || '') && !!keptCard[0]?.reason_ar && !keptCard[0]?.place && !keptCard[0]?.remember, keptCard[0]);
k.check('…it returns an id and the address it listens on, on this Mac', !!web1 && /Started c\d+, listening on http:\/\/127\.0\.0\.1:\d+/.test(served.out), served.out);
const served1 = web1 ? await fetch(`http://${web1.ports[0]}/index.html`).then((r) => r.text()).catch((e) => String(e)) : '';
k.check('…and its page can be fetched from this Mac', /Hello/.test(served1), served1);
const listed = await k.as(ME, 'GET', '/api/mac');
k.check('Settings lists it with its address', listed.act?.running?.some((c: any) => c.id === web1?.id && c.ports[0] === web1?.ports[0]), listed.act?.running);
setMacLevel(ME, 'ask');
const look = await callIt('command_check', { id: web1?.id, path: '/index.html' }, () => ({ decision: 'reject' }));
k.check('command_check reads it and fetches a page from its own server, without asking even at “Ask”', look.cards.length === 0 && /running/.test(look.out) && /→ 200/.test(look.out) && /Hello/.test(look.out), look.out);
const stopIt = await callIt('command_stop', { id: web1?.id }, () => ({ decision: 'reject' }));
setMacLevel(ME, 'free');
const gone = web1 ? await fetch(`http://${web1.ports[0]}/`).then(() => 'still answers').catch(() => 'closed') : '';
k.check('command_stop stops it without asking: the process is gone and the port closed', stopIt.cards.length === 0 && /Stopped/.test(stopIt.out) && !!web1 && !alive(web1.pid) && gone === 'closed', [stopIt.out, gone]);
const keptLed = (await import('../server/db.ts')).all<any>("SELECT action FROM ledger WHERE action IN ('command.started','command.ended')").map((r) => r.action);
k.check('the record has its start and its end', keptLed.includes('command.started') && keptLed.includes('command.ended'), keptLed);

const wide = await runIt(`${PY} -u -m http.server 0 --bind 0.0.0.0`, { keep: true });
k.check('a command that listens on every address is stopped at once, saying why', /did not keep running: it listened on every address/.test(wide.out) && mine().length === 0, wide.out);

// Another program on this Mac (outside the box), for reaching a named port.
const other = spawnProc(PY, ['-u', '-c', "import socket;s=socket.socket();s.bind(('127.0.0.1',0));s.listen();print(s.getsockname()[1],flush=True)\nwhile True:\n  c,_=s.accept();c.sendall(b'db-ok');c.close()"], { stdio: ['ignore', 'pipe', 'ignore'] });
const otherPort = await new Promise<number>((r) => other.stdout!.once('data', (b) => r(Number(String(b).trim()))));
const probe = `${PY} -u -c "import socket,time\ntry:\n  print('reached', socket.create_connection(('127.0.0.1',${otherPort}),2).recv(10))\nexcept Exception as e:\n  print('blocked', e)\ntime.sleep(30)"`;
const noPort = await runIt(probe, { keep: true });
k.check('a kept command reaches no other program on this Mac', /blocked/.test(noPort.out) && !/reached/.test(noPort.out), noPort.out);
const portCard: any[] = [];
const withPort = await runIt(probe, { keep: true, ports: [otherPort] }, (_k: string, ap: any) => (portCard.push(ap), { decision: 'approve' }));
k.check('…unless its port is named, which the card shows', /reached b'db-ok'/.test(withPort.out) && new RegExp(`port ${otherPort}`).test(portCard[0]?.reason || ''), [withPort.out, portCard[0]?.reason]);
const ownPort = await runIt('echo x', { keep: true, ports: [port] });
k.check('a port Sullam itself listens on is refused', ownPort.step?.status === 'denied' && /Sullam’s own/.test(ownPort.step?.detail || ''), ownPort.step?.detail);
const net2 = await runIt(`${PY} -u -c "import socket,time\nfor h in ['example.com','1.1.1.1']:\n  try:\n    socket.create_connection((h,80),2);print('out',h)\n  except Exception as e:\n    print('no',h)\ntime.sleep(30)"`, { keep: true });
k.check('the internet stays out of reach for a kept command', !/\bout (example|1\.1)/.test(net2.out) && /no 1\.1\.1\.1/.test(net2.out), net2.out);
const fourth = await runIt('echo four; sleep 30', { keep: true });
k.check('three at a time: a fourth is refused', mine().length === 3 && fourth.step?.status === 'denied' && /3 commands are running/.test(fourth.step?.detail || ''), [mine().length, fourth.step?.detail]);
const before = mine().map((x) => x.pid);
await k.as(ME, 'PUT', '/api/mac/level', { level: 'off' });
k.check('switching acting on this Mac off ends them all', before.length === 3 && mine().length === 0 && (await until(() => before.every((p) => !alive(p)))), R.listKept(ME).map((x) => [x.id, x.status, x.why]));
setMacLevel(ME, 'free');
other.kill('SIGKILL');

const quick = await runIt('echo bye; exit 3', { keep: true });
k.check('a kept command that ends at once comes back as an ordinary run, and nothing is listed', /did not keep running: it ended with exit code 3/.test(quick.out) && mine().length === 0, quick.out);

// A process that leaves its group (it calls setsid, twice forked) is still ended by its mark.
const daemon = await runIt(`${PY} -u -c "import os,time\nif os.fork()==0:\n  os.setsid()\n  if os.fork()==0:\n    open('daemon.pid','w').write(str(os.getpid()));time.sleep(60)\n  os._exit(0)\nprint('parent');time.sleep(60)"`, { keep: true });
const dk = mine()[0];
const pidFile = dk ? path.join(dk.cwd, 'daemon.pid') : '';
await until(() => !!pidFile && fs.existsSync(pidFile));
const dpid = pidFile && fs.existsSync(pidFile) ? Number(fs.readFileSync(pidFile, 'utf8')) : 0;
if (dk) R.stopKept(dk, 'test');
k.check('a process that left the group is ended too, by the mark it carries', !!dpid && (await until(() => !alive(dpid))), { dpid, out: daemon.out });

// The server going away: the watchdog ends the group when its pipe closes.
await runIt('echo up; sleep 60', { keep: true });
const wk = mine()[0];
wk?.child.stdin?.destroy();
k.check('when the server’s side closes, the command ends within four seconds', !!wk && (await until(() => !alive(wk.pid), 4000)), wk?.pid);

// Leftovers from an earlier run, by this Sullam's mark only.
const markOf = crypto.createHash('sha256').update(config.dataDir).digest('hex').slice(0, 12);
// (macOS shows a process's environment for programs like Python or Node, not for its own in /bin.)
const nap = ['-c', 'import time;time.sleep(60)'];
const left = spawnProc(PY, nap, { env: { ...process.env, SULLAM_KEEP: `${markOf}:c999` }, stdio: 'ignore', detached: true });
const stranger = spawnProc(PY, nap, { env: { ...process.env, SULLAM_KEEP: `000000000000:c1` }, stdio: 'ignore', detached: true });
await new Promise((r) => setTimeout(r, 800));
R.sweepLeftovers(path.join(root, 'no-runs'), () => []);
const leftGone = await until(() => !alive(left.pid!), 3000);
k.check('a start of Sullam ends what an earlier run left, and only its own', leftGone && alive(stranger.pid!), [alive(left.pid!), alive(stranger.pid!)]);
stranger.kill('SIGKILL');

process.env.SULLAM_KEEP_MAX_MS = '1500';
await runIt('echo timed; sleep 60', { keep: true });
const tk = mine()[0];
k.check('the time limit ends one', !!tk && (await until(() => tk.status === 'ended', 6000)) && /time limit/.test(tk.why), tk?.why);
delete process.env.SULLAM_KEEP_MAX_MS;
const flood = await runIt('echo go; yes sullam-flood', { keep: true });
const fk = R.listKept(ME).find((x) => /yes sullam-flood/.test(x.command));
const health = await k.as(ME, 'GET', '/api/health');
k.check('a flood of output is stopped and Sullam keeps answering', !!fk && (await until(() => fk.status === 'ended', 12000)) && /too much output/.test(fk.why) && !!health, [fk?.why, flood.out.slice(0, 200)]);

const made = await runIt('echo kept-note > note.txt && echo ok');
const later = await runIt('cat note.txt', {}, undefined, made.r.threadId);
k.check('Sullam’s working folder is one per conversation: a later message finds the file', /kept-note/.test(later.out), later.out);
R.stopAllKept();

// ---- reading command lines ------------------------------------------------------------------------------
k.check('a command line splits on ; && || | and keeps quotes', JSON.stringify(parts(`echo "a;b" && ls -la | wc -l; FOO=1 git status`)) === JSON.stringify([['echo', 'a;b'], ['ls', '-la'], ['wc', '-l'], ['FOO=1', 'git', 'status']]));
const ctx = { user: me, jobId: 'job_t', threadId: null, touchClass: () => {}, cite: () => 0 } as any;
k.check('npm install needs the network: not in the box', !!planOf({ command: 'npm install left-pad' }, ctx).needsOutside);
k.check('git push needs the network; git status does not', !!planOf({ command: 'git push' }, ctx).needsOutside && !planOf({ command: 'git status' }, ctx).needsOutside);
k.check('a command built at run time gets no “Always allow”', planOf({ command: 'echo $(whoami)', outside: true }, ctx).prefix === null && planOf({ command: 'git log -3', outside: true }, ctx).prefix === 'git log');

listener.close();
fs.rmSync(root, { recursive: true, force: true });
k.done('command-check');
