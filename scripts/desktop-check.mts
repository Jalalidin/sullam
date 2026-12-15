// The desktop app's own start and window, without Electron (stage 14): the login shell's PATH asked in the
// background with a time limit, the start-up timeline written once per launch and kept small, crash reports pruned,
// the window put back only on a display that is there now, and the server saying it listens over the app's
// channel instead of being asked every 250 ms. Stand-in shells only: the person's own shell is never run.
// Usage: node --import tsx scripts/desktop-check.mts
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { askLoginShell, mergePath } from '../desktop/shell-path.mjs';
import { appendLine, createTimeline, lastLaunch, pruneOld } from '../desktop/logs.mjs';
import { MIN_SIZE, windowPlace } from '../desktop/window-place.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sullam-desktop-'));
let failures = 0;
function check(label: string, ok: boolean, extra?: any) {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${!ok && extra !== undefined ? '  ' + JSON.stringify(extra).slice(0, 600) : ''}`);
}
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const shellFile = (name: string, body: string) => {
  const f = path.join(tmp, name);
  fs.writeFileSync(f, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  return f;
};

// ---- the login shell's PATH ------------------------------------------------------------------------------
const quick = await askLoginShell({ shell: shellFile('quick.sh', 'printf "__SULLAM__/tools/bin:/more/bin__SULLAM__"') });
check("the login shell's PATH is read", quick.status === 'ok' && quick.dirs.join(':') === '/tools/bin:/more/bin', quick);

const pidFile = path.join(tmp, 'slow.pid');
const t0 = Date.now();
// macOS looks at a new script before its first run (up to half a second on a busy Mac), so the limit here is 2.5 s.
const slow = await askLoginShell({ shell: shellFile('slow.sh', `sleep 30 & echo $! > "${pidFile}"; wait`), timeoutMs: 2500 });
const slowMs = Date.now() - t0;
check('a shell that does not answer is left after the time limit, with no folders', slow.status === 'timeout' && slow.dirs.length === 0 && slowMs >= 2400 && slowMs < 4000, { slow, slowMs });
await new Promise((r) => setTimeout(r, 200));
const sleeper = Number(fs.existsSync(pidFile) ? fs.readFileSync(pidFile, 'utf8') : 0);
check('…and what its profile started is stopped with it', sleeper > 0 && !alive(sleeper), { sleeper });

const t1 = Date.now();
const lingering = await askLoginShell({ shell: shellFile('linger.sh', '(sleep 8) & printf "__SULLAM__/a/bin__SULLAM__"; wait'), timeoutMs: 6000 });
check('a profile that leaves a program running does not hold the answer', lingering.status === 'ok' && lingering.dirs[0] === '/a/bin' && Date.now() - t1 < 4000, { lingering, ms: Date.now() - t1 });

check('a shell that prints nothing has failed', (await askLoginShell({ shell: shellFile('silent.sh', 'exit 1') })).status === 'failed');
check('a shell that is not there has failed, without throwing', (await askLoginShell({ shell: path.join(tmp, 'no-such-shell') })).status === 'failed');
check('asked for no variables, it gives none', Object.keys(quick.values).length === 0, quick.values);

// The Grok and Gemini keys from the profile (main.mjs passes them to the server, which connects a key it has not
// met). The stand-in shell runs the very command it is given, with its own made-up values.
const keyShell = (name: string, values: string) => shellFile(name, `echo "profile noise"; export PATH=/k/bin; ${values}; eval "$2"`);
const keys = await askLoginShell({ shell: keyShell('keys.sh', 'export XAI_API_KEY=xai-made-up-0123456789 GEMINI_API_KEY=AIza-made-up-9876543210'), keys: ['XAI_API_KEY', 'GEMINI_API_KEY'] });
check('asked for the keys, it gives the PATH and both values', keys.status === 'ok' && keys.dirs.join(':') === '/k/bin' && keys.values.XAI_API_KEY === 'xai-made-up-0123456789' && keys.values.GEMINI_API_KEY === 'AIza-made-up-9876543210', { status: keys.status, dirs: keys.dirs, names: Object.keys(keys.values) });
const partial = await askLoginShell({ shell: keyShell('partial.sh', 'export GEMINI_API_KEY="has spaces in it"'), keys: ['XAI_API_KEY', 'GEMINI_API_KEY'] });
check('a variable the profile lacks, or one that does not look like a key, is left out', partial.status === 'ok' && Object.keys(partial.values).length === 0 && partial.dirs[0] === '/k/bin', { names: Object.keys(partial.values) });
const odd = await askLoginShell({ shell: keyShell('odd.sh', 'export XAI_API_KEY=xai-made-up-0123456789'), keys: ['XAI_API_KEY', 'bad name; rm', 'lower'] });
check('only names in capitals are asked for', odd.status === 'ok' && Object.keys(odd.values).join() === 'XAI_API_KEY', { names: Object.keys(odd.values) });
const strict = await askLoginShell({ shell: keyShell('nounset.sh', 'set -u; export GEMINI_API_KEY=AIza-made-up-9876543210'), keys: ['XAI_API_KEY', 'GEMINI_API_KEY'] });
check('a profile with nounset (set -u) and a key it lacks still gives the PATH and the key it has', strict.status === 'ok' && strict.dirs[0] === '/k/bin' && Object.keys(strict.values).join() === 'GEMINI_API_KEY', { status: strict.status, dirs: strict.dirs, names: Object.keys(strict.values) });

const merged = mergePath('/usr/bin:/bin:/tools/bin', ['/tools/bin', '/opt/x/bin'], '/Users/me').split(':');
check("the shell's folders come first, then the app's own, then the usual places, each once", merged.slice(0, 4).join(':') === '/tools/bin:/opt/x/bin:/usr/bin:/bin' && merged.includes('/opt/homebrew/bin') && merged.includes('/Users/me/.local/bin') && new Set(merged).size === merged.length, merged);
check('…and with no answer, the app’s PATH and the usual places', mergePath('/usr/bin', [], '/Users/me').startsWith('/usr/bin:/opt/homebrew/bin'));

// ---- the start-up timeline ---------------------------------------------------------------------------------
const startup = path.join(tmp, 'logs', 'startup.log');
fs.mkdirSync(path.dirname(startup), { recursive: true });
let clock = 100;
const tl = createTimeline({ file: startup, now: () => clock });
tl.mark('main', 42);
tl.mark('ready');
clock = 180;
tl.mark('ready'); // reached once: the first time counts
tl.mark('window');
tl.note('listened', 'message');
tl.note('server', { register: 3, migrate: 20 });
check('nothing is written until the start is over', !fs.existsSync(startup));
clock = 900;
tl.mark('content');
const line = tl.write();
check('one line per launch, with each step in milliseconds from the process start', !!line && line.ms.main === 42 && line.ms.ready === 100 && line.ms.window === 180 && line.ms.content === 900 && line.listened === 'message' && line.server.migrate === 20, line);
tl.mark('page');
check('a second start in the same launch adds nothing', tl.write({ again: true }) === null && fs.readFileSync(startup, 'utf8').trim().split('\n').length === 1 && !('page' in (lastLaunch(startup)?.ms || {})));
check('the log is readable by this account only', (fs.statSync(startup).mode & 0o077) === 0, (fs.statSync(startup).mode & 0o777).toString(8));
const small = path.join(tmp, 'logs', 'small.log');
for (let i = 0; i < 400; i++) appendLine(small, JSON.stringify({ n: i, pad: 'x'.repeat(80) }), 8 * 1024);
const kept = fs.readFileSync(small, 'utf8').trim().split('\n');
check('the log stays small: the oldest lines go, whole lines are kept', fs.statSync(small).size <= 8 * 1024 && JSON.parse(kept[kept.length - 1]).n === 399 && kept.every((l) => l.startsWith('{"n":')), { size: fs.statSync(small).size, first: kept[0]?.slice(0, 40) });

// ---- crash reports ----------------------------------------------------------------------------------------
const crashes = path.join(tmp, 'Crashpad');
fs.mkdirSync(path.join(crashes, 'completed'), { recursive: true });
const old = path.join(crashes, 'completed', 'old.dmp');
const recent = path.join(crashes, 'completed', 'recent.dmp');
const settings = path.join(crashes, 'settings.dat');
for (const f of [old, recent, settings]) fs.writeFileSync(f, 'x');
const longAgo = new Date(Date.now() - 40 * 86_400_000);
fs.utimesSync(old, longAgo, longAgo);
fs.utimesSync(settings, longAgo, longAgo);
const gone = pruneOld(crashes, 30, (n: string) => n.endsWith('.dmp'));
check('crash reports older than 30 days are deleted; newer ones and Crashpad’s own files stay', gone === 1 && !fs.existsSync(old) && fs.existsSync(recent) && fs.existsSync(settings), { gone });

// ---- where the window opens ---------------------------------------------------------------------------------
const laptop = { x: 0, y: 25, width: 1512, height: 920 };
const monitor = { x: 1512, y: -300, width: 2560, height: 1415 };
const first = windowPlace({}, [laptop]);
check('first open: the usual size, centred (no place given)', first.width === 1440 && first.height === 900 && first.x === undefined && !first.maximized, first);
const onMonitor = { bounds: { x: 1800, y: -200, width: 1600, height: 1000 }, maximized: false };
const back = windowPlace(onMonitor, [laptop, monitor]);
check('back where it was, on a display that is still there', back.x === 1800 && back.y === -200 && back.width === 1600 && back.height === 1000, back);
const unplugged = windowPlace(onMonitor, [laptop]);
check('its monitor unplugged: centred on the main display, and no larger than it', unplugged.x === undefined && unplugged.y === undefined && unplugged.width === 1512 && unplugged.height === 920, unplugged);
const edge = windowPlace({ bounds: { x: 1400, y: 100, width: 1200, height: 800 } }, [laptop]);
check('a window with only a sliver of its top on any display is not put back there', edge.x === undefined, edge);
const above = windowPlace({ bounds: { x: 100, y: -900, width: 1200, height: 800 } }, [laptop]);
check('…nor one whose top is above every display (its title bar out of reach)', above.x === undefined, above);
check('maximised before: maximised again', windowPlace({ bounds: { x: 10, y: 40, width: 1200, height: 800 }, maximized: true }, [laptop]).maximized === true);
const tiny = windowPlace({ bounds: { x: 10, y: 40, width: 300, height: 200 } }, [laptop]);
check('never smaller than the smallest window Sullam allows', tiny.width === MIN_SIZE.width && tiny.height === MIN_SIZE.height, tiny);
check('nonsense in the saved file is ignored', JSON.stringify(windowPlace({ bounds: { x: 'a', y: null, width: -5, height: Infinity } } as any, [laptop])) === JSON.stringify({ width: 1440, height: 900, maximized: false }));

// ---- the server says it listens -----------------------------------------------------------------------------
// The server, given a stand-in for the app's channel (Electron's parent port), started as the app starts it.
const probe = path.join(tmp, 'probe.mjs');
fs.writeFileSync(
  probe,
  `process.parentPort = { postMessage: (m) => m && m.t === 'listening' && process.stdout.write('LISTENING ' + JSON.stringify(m) + '\\n'), on() {}, once() {}, off() {} };
await import(${JSON.stringify(pathToFileURL(path.join(ROOT, 'server', 'index.ts')).href)});\n`,
);
const env: Record<string, string> = { ...(process.env as Record<string, string>), PORT: '0', SULLAM_HOST: '127.0.0.1', SULLAM_DATA_DIR: path.join(tmp, 'data'), SULLAM_PACK_DIR: 'packs/demo-municipal', SULLAM_DEMO_FAST: '1' };
delete env.SULLAM_DESKTOP;
const child = spawn(process.execPath, ['--import', 'tsx', probe], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
let out = '';
let errOut = '';
const said = await new Promise<any>((resolve) => {
  const t = setTimeout(() => resolve(null), 60_000);
  child.stdout.on('data', (b) => {
    out += b;
    const m = out.match(/LISTENING (.*)\n/);
    if (m) {
      clearTimeout(t);
      resolve(JSON.parse(m[1]));
    }
  });
  child.stderr.on('data', (b) => (errOut = (errOut + b).slice(-2000)));
  child.once('exit', () => resolve(null));
});
check('the server tells the app it listens, with its port', !!said && Number.isInteger(said.port) && said.port > 0, { said, errOut });
const steps = ['register', 'migrate', 'seed', 'start', 'ready', 'mount'];
check('…and how long each step of its start took', !!said && steps.every((k) => Number.isInteger(said.boot?.[k]) && said.boot[k] >= 0), said?.boot);
let health = 0;
try {
  health = said ? (await fetch(`http://127.0.0.1:${said.port}/api/health`)).status : 0;
} catch {
  /* not answering */
}
check('…and it answers at once when it says so', health === 200, health);
child.kill('SIGKILL');

fs.rmSync(tmp, { recursive: true, force: true });
console.log(failures ? `\n${failures} check(s) failed` : '\ndesktop-check: all passed');
process.exit(failures ? 1 : 0);
