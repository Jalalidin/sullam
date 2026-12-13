// Runs a short program for the agent (run_code) in a closed box on this computer:
//   - its own work folder per task; it can write only there
//   - no network
//   - no reading of the person's home folder, other volumes or Sullam's data, except that work folder
//   - a time limit, a memory limit and an output limit; the whole process group is stopped at either
// On macOS the box is the system sandbox (sandbox-exec with a profile written here); JavaScript also runs
// under Node's own permission model. Where no such box exists (a Linux server today) code is not run.
import { execFile, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { config, scriptNode } from '../config.ts';

export type Lang = 'javascript' | 'python';

export interface Runtime {
  lang: Lang;
  bin: string;
  version: string;
  /** Folders the interpreter itself must be able to read (its install, its packages). */
  reads: string[];
  /** Where the interpreter really runs from, when the one named hands over to it (Apple's python3 to the developer tools' Python). */
  runs?: string[];
  /** Folders read and nothing in them run: what the one named reads to hand over (Apple's python3 reads the developer tools). */
  libs?: string[];
  /** Extra arguments before the script. */
  args: string[];
  env: Record<string, string>;
  /** Python packages found (numpy, pandas, matplotlib…), for the tool description. */
  packages: string[];
}

export interface Setup {
  /** The kind of box this computer offers, or null when code cannot be run safely here. */
  box: 'macos' | null;
  why: string | null;
  javascript: Runtime | null;
  python: Runtime | null;
}

const real = (p: string) => {
  try {
    return fs.realpathSync(p);
  } catch {
    return p;
  }
};
const exists = (p: string) => {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
};
/** The install folder of a program: two levels up from its real path (…/bin/node → …). */
const installOf = (bin: string) => {
  const r = real(bin);
  const app = r.match(/^(.*?\.app)\//);
  return app ? app[1] : path.dirname(path.dirname(r));
};

let cached: Setup | null = null;
let looking: Promise<Setup> | null = null;

/** What this computer can run, once found (null until warm() has looked). */
export const setup = () => cached;

/** Looks for the box and the interpreters, without holding up the server; again with fresh = true. */
export function warm(fresh = false): Promise<Setup> {
  if (cached && !fresh) return Promise.resolve(cached);
  if (looking && !fresh) return looking;
  looking = (async () => {
    const box = process.platform === 'darwin' && exists('/usr/bin/sandbox-exec') ? 'macos' : null;
    const [javascript, python] = box ? await Promise.all([findNode().catch(() => null), findPython().catch(() => null)]) : [null, null];
    cached = {
      box,
      why: box ? null : process.platform === 'darwin' ? 'The macOS sandbox (sandbox-exec) is missing.' : 'Running code needs the macOS sandbox; this server has no box to run it in.',
      javascript,
      python,
    };
    looking = null;
    return cached;
  })();
  return looking;
}

const run = (bin: string, args: string[], env: Record<string, string>, ms: number) =>
  new Promise<{ status: number | null; stdout: string }>((resolve) => {
    execFile(bin, args, { env, encoding: 'utf8', timeout: ms, maxBuffer: 1 << 20 }, (e, stdout) => resolve({ status: e ? ((e as any).code ?? 1) : 0, stdout: String(stdout || '') }));
  });

async function findNode(): Promise<Runtime | null> {
  // Inside the Mac app, the Mac's own Node (Homebrew, an installer): the app's binary no longer runs as
  // plain Node (stage 14). Without one there is no JavaScript here, as there is no Python without Python.
  const bin = scriptNode();
  if (!bin) return null;
  const env: Record<string, string> = {};
  const probe = (args: string[]) => run(bin, [...args, '-e', 'process.stdout.write(process.version)'], { PATH: '/usr/bin:/bin', ...env }, 8000);
  // Node's permission model (files, network, child processes) as a second wall inside the sandbox.
  const perm = ['--permission'];
  const p = await probe(perm);
  const ok = p.status === 0;
  const version = (ok ? p.stdout : (await probe([])).stdout || process.version).trim();
  return { lang: 'javascript', bin, version, reads: [installOf(bin)], args: ok ? perm : [], env, packages: [] };
}

async function findPython(): Promise<Runtime | null> {
  // /usr/bin/python3 on a Mac without the developer tools opens an install prompt; it is used only when
  // the tools are there. Homebrew and other installs come first.
  if (process.env.SULLAM_PYTHON === 'none') return null;
  const fromPath = (process.env.PATH || '')
    .split(path.delimiter)
    .filter((d) => d && d !== '/usr/bin' && path.isAbsolute(d))
    .map((d) => path.join(d, 'python3'));
  const candidates = [process.env.SULLAM_PYTHON && process.env.SULLAM_PYTHON !== 'none' ? process.env.SULLAM_PYTHON : '', '/opt/homebrew/bin/python3', '/usr/local/bin/python3', ...fromPath].filter(Boolean);
  let bin = candidates.find(exists) || '';
  let libs: string[] = [];
  if (!bin && exists('/usr/bin/python3')) {
    const dev = await run('/usr/bin/xcode-select', ['-p'], { PATH: '/usr/bin:/bin' }, 4000);
    if (dev.status === 0) {
      bin = '/usr/bin/python3';
      // The stub reads the developer tools' folder (libxcrun, the SDK settings) to find the Python it hands over to.
      if (path.isAbsolute(dev.stdout.trim())) libs = [real(dev.stdout.trim())];
    }
  }
  if (!bin) return null;
  const want = ['numpy', 'pandas', 'matplotlib', 'openpyxl', 'scipy', 'PIL'];
  const r = await run(
    bin,
    ['-I', '-c', `import sys, site, importlib.util as u\nprint(sys.version.split()[0])\nprint("\\n".join({sys.prefix, sys.base_prefix, *site.getsitepackages()}))\nprint("#" + ",".join(m for m in ${JSON.stringify(want)} if u.find_spec(m)))\nprint("@" + sys.executable)`],
    { PATH: '/usr/bin:/bin' },
    15000,
  );
  if (r.status !== 0) return null;
  const lines = r.stdout.trim().split('\n');
  const pk = lines.find((l) => l.startsWith('#')) || '#';
  const reads = [installOf(bin), ...lines.slice(1).filter((l) => l.startsWith('/'))].map(real);
  const packages = pk
    .slice(1)
    .split(',')
    .filter(Boolean)
    .map((m) => (m === 'PIL' ? 'pillow' : m));
  const runs = lines.filter((l) => l.startsWith('@/')).map((l) => l.slice(1));
  return { lang: 'python', bin, version: lines[0], reads, runs: [...runs, ...runs.map(real)], libs, args: ['-I', '-B', '-u'], env: {}, packages };
}

// ---- the box -----------------------------------------------------------------------------------

const sb = (s: string) => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

/** The folders above a path, each of which a program finding its own path looks up. */
const ancestors = (p: string) => {
  const out: string[] = [];
  for (let d = path.dirname(p); d !== path.dirname(d); d = path.dirname(d)) out.push(d);
  return out;
};

/** Folders too wide to start programs from: an interpreter reads its libraries there, it runs nothing else in them. */
const WIDE = new Set(['/', '/usr', '/usr/local', '/opt', '/opt/homebrew', '/System', '/Library', '/private', '/bin', '/sbin', '/Applications', '/Users']);

/**
 * An interpreter from Homebrew, or one built against it (pyenv, asdf), loads libraries from Homebrew's
 * packages (Node: libuv, OpenSSL, ICU; Python: OpenSSL, SQLite) and reads OpenSSL's settings: those
 * folders are read, nothing in them is run.
 */
function libraryFolders() {
  return ['/opt/homebrew', '/usr/local']
    .filter((x) => ['Cellar', 'opt'].some((d) => fs.statSync(path.join(x, d), { throwIfNoEntry: false })?.isDirectory()))
    .flatMap((x) => ['opt', 'Cellar', 'lib', 'share', 'Frameworks', 'etc/openssl@3', 'etc/openssl@4', 'etc/ca-certificates'].map((d) => `${x}/${d}`));
}

/**
 * The sandbox profile for model-written code and skill scripts. Nothing is allowed that is not named here,
 * as for the terminal below: the interpreter (and the programs of its own install, as a framework Python
 * starting its app), the system's libraries, the interpreter's folders, the work folder, and two system
 * services (who the user is, the system log). So no network, no other program on the Mac (the clipboard,
 * `open`, AppleScript), no other app's services, and no file outside those folders, read or written.
 * A file's details (its size, its date) can be read outside people's and Sullam's folders, as starting a
 * program needs; what it holds cannot. `runs` are the interpreter's own paths; `libs` are read, never run.
 */
export function profile(work: string, reads: string[], runs: string[] = [], libs: string[] = []) {
  const home = real(os.homedir());
  const data = real(config.dataDir);
  const open = [...new Set([...reads, ...libs, ...libraryFolders()])].filter((p) => p && p !== '/');
  const own = [...new Set(reads)].filter((p) => p && !WIDE.has(p));
  // People's files, other disks, shared and per-person temporary folders, other apps' data and keychains.
  const hidden = [...new Set(['/Users', '/Volumes', home, data, '/private/var/root', '/private/tmp', '/private/var/tmp', '/private/var/folders', '/Library/Application Support', '/Library/Keychains', '/private/var/db/ConfigurationProfiles'])];
  return [
    '(version 1)',
    '(deny default)',
    '(allow process-fork)',
    `(allow process-exec ${[...[...new Set(runs)].filter(Boolean).map((p) => `(literal ${sb(p)})`), ...own.map((p) => `(subpath ${sb(p)})`)].join(' ') || '(literal "/nonexistent")'})`,
    '(allow signal (target same-sandbox))',
    '(allow process-info* (target same-sandbox))',
    '(allow sysctl-read)',
    '(allow ipc-posix-sem)',
    // Who the user is, and the system log. Not the clipboard, other apps, the calendar, contacts or the permission service.
    '(allow mach-lookup (global-name "com.apple.system.opendirectoryd.libinfo") (global-name "com.apple.system.logger"))',
    // What every program reads: the system's libraries, data and fonts, time zones, random numbers, the top folder's names.
    '(allow file-read* (subpath "/usr/lib") (subpath "/usr/share") (subpath "/System/Library") (subpath "/Library/Fonts") (subpath "/System/Cryptexes") (subpath "/System/Volumes/Preboot/Cryptexes") (subpath "/private/var/db/timezone") (subpath "/private/var/db/dyld") (literal "/private/etc/localtime") (literal "/dev/null") (literal "/dev/zero") (literal "/dev/random") (literal "/dev/urandom") (literal "/dev/dtracehelper"))',
    '(allow file-read-data (literal "/"))',
    '(allow file-read-metadata)',
    ...hidden.map((p) => `(deny file-read-metadata (subpath ${sb(p)}))`),
    // Later rules win: the interpreter's own install and libraries, then the work folder, stay open. A file's
    // details are named as well: after the rule above, the wildcard alone does not give them back.
    ...open.map((p) => `(allow file-read* file-read-metadata (subpath ${sb(p)}))`),
    `(allow file-read* file-read-metadata file-write* (subpath ${sb(work)}))`,
    // The folders on the way to it and to the interpreter can be looked up (not listed or read), as a program
    // finding its own path needs. The desktop app's own runtime stops at once without this when the app sits
    // under a home folder (found in the packed app on 15 Nov: killed before the first line ran).
    ...[...new Set([work, ...open].filter((p) => p && p !== '/').flatMap(ancestors))].map((p) => `(allow file-read-metadata (literal ${sb(p)}))`),
    '(allow file-write* (literal "/dev/null") (literal "/dev/stdout") (literal "/dev/stderr") (regex #"^/dev/tty"))',
    '',
  ].join('\n');
}

export interface RunOut {
  ok: boolean;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  ms: number;
  /** Why it was stopped, when it was: the time or memory limit, too much output, or a stop from the person. */
  stopped: null | 'time' | 'memory' | 'output' | 'cancelled';
}

const OUT_MAX = 200_000;
const OUT_STOP = 5_000_000;

/** Total memory (KB) of a process and everything it started, and the processes counted. */
function treeRss(root: number): { kb: number; pids: number[] } {
  const r = spawnSync('/bin/ps', ['-A', '-o', 'pid=,ppid=,rss='], { encoding: 'utf8', timeout: 2000 });
  if (r.status !== 0) return { kb: 0, pids: [] };
  const kids = new Map<number, number[]>();
  const rss = new Map<number, number>();
  for (const line of r.stdout.split('\n')) {
    const [pid, ppid, kb] = line.trim().split(/\s+/).map(Number);
    if (!pid) continue;
    rss.set(pid, kb || 0);
    kids.set(ppid, [...(kids.get(ppid) || []), pid]);
  }
  let sum = 0;
  const stack = [root];
  const seen = new Set<number>();
  while (stack.length) {
    const p = stack.pop()!;
    if (seen.has(p)) continue;
    seen.add(p);
    sum += rss.get(p) || 0;
    stack.push(...(kids.get(p) || []));
  }
  return { kb: sum, pids: [...seen].filter((p) => rss.has(p)) };
}

// When the computer is short of memory, macOS compresses a program's pages and leaves them out of its
// resident size, so a program could pass the limit unseen. Its footprint counts them. Read without
// holding up the server; resident size alone is the fallback where footprint is not there.
const FOOTPRINT = process.platform === 'darwin' && fs.existsSync('/usr/bin/footprint') ? '/usr/bin/footprint' : '';
const UNIT_KB: Record<string, number> = { B: 1 / 1024, KB: 1, MB: 1024, GB: 1024 * 1024 };
function footprintKb(pids: number[]): Promise<number | null> {
  if (!FOOTPRINT || !pids.length) return Promise.resolve(null);
  return new Promise((resolve) => {
    execFile(FOOTPRINT, pids.flatMap((p) => ['-p', String(p)]), { encoding: 'utf8', timeout: 3000 }, (err, out) => {
      if (err) return resolve(null);
      let kb = 0;
      let n = 0;
      for (const m of out.matchAll(/^\s*phys_footprint:\s*([\d.]+)\s*(B|KB|MB|GB)\b/gm)) {
        kb += Number(m[1]) * UNIT_KB[m[2]];
        n++;
      }
      resolve(n ? kb : null);
    });
  });
}

export async function runInBox(rt: Runtime, o: { work: string; script: string; timeoutMs: number; memoryMb: number; signal?: AbortSignal; argv?: string[] }): Promise<RunOut> {
  const work = real(o.work);
  // Real paths throughout: Node's permission model compares the real path of the script with the folder.
  const script = path.join(work, path.relative(o.work, o.script));
  const tmp = path.join(work, '.tmp');
  fs.mkdirSync(tmp, { recursive: true });
  const prof = path.join(tmp, 'box.sb');
  fs.writeFileSync(prof, profile(work, rt.reads, [rt.bin, real(rt.bin), ...(rt.runs || [])], rt.libs || []));
  const lang =
    rt.lang === 'javascript'
      ? [...rt.args, ...(rt.args.includes('--permission') ? [`--allow-fs-read=${work}`, `--allow-fs-write=${work}`] : []), `--max-old-space-size=${o.memoryMb}`, '--disable-proto=delete', script, ...(o.argv || [])]
      : [...rt.args, script, ...(o.argv || [])];
  const env: Record<string, string> = {
    PATH: '/usr/bin:/bin',
    HOME: work,
    TMPDIR: tmp + '/',
    LANG: 'en_US.UTF-8',
    PYTHONIOENCODING: 'utf-8',
    MPLCONFIGDIR: path.join(tmp, 'mpl'),
    MPLBACKEND: 'Agg',
    ...rt.env,
  };
  return runLimited({ bin: rt.bin, args: lang, cwd: work, env, timeoutMs: o.timeoutMs, memoryMb: o.memoryMb, signal: o.signal, profilePath: prof });
}

/**
 * Runs one program with the limits of the box: a time limit, a memory limit over the whole process tree,
 * an output limit, a stop from the person, and the whole process group stopped at the end. Under the macOS
 * sandbox when a profile is given; without one only for a command the person approved to run outside it.
 */
export async function runLimited(o: { bin: string; args: string[]; cwd: string; env: Record<string, string>; timeoutMs: number; memoryMb: number; signal?: AbortSignal; profilePath?: string | null }): Promise<RunOut> {
  const t0 = Date.now();
  const child = o.profilePath ? spawn('/usr/bin/sandbox-exec', ['-f', o.profilePath, o.bin, ...o.args], { cwd: o.cwd, env: o.env, stdio: ['ignore', 'pipe', 'pipe'], detached: true }) : spawn(o.bin, o.args, { cwd: o.cwd, env: o.env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  let stdout = '';
  let stderr = '';
  let total = 0;
  let stopped: RunOut['stopped'] = null;
  const kill = (why: NonNullable<RunOut['stopped']>) => {
    if (stopped) return;
    stopped = why;
    try {
      if (child.pid) process.kill(-child.pid, 'SIGKILL');
    } catch {
      child.kill('SIGKILL');
    }
  };
  // One decoder per stream: a letter split between two reads of the pipe (an Arabic letter is two bytes)
  // is held until its last byte comes, instead of becoming replacement characters.
  const decoders = { out: new StringDecoder('utf8'), err: new StringDecoder('utf8') };
  const add = (to: 'out' | 'err', s: string) => {
    if (to === 'out' && stdout.length < OUT_MAX) stdout += s.slice(0, OUT_MAX - stdout.length);
    if (to === 'err' && stderr.length < OUT_MAX) stderr += s.slice(0, OUT_MAX - stderr.length);
  };
  const take = (to: 'out' | 'err') => (b: Buffer) => {
    total += b.length;
    if (total > OUT_STOP) kill('output');
    add(to, decoders[to].write(b));
  };
  child.stdout!.on('data', take('out'));
  child.stderr!.on('data', take('err'));
  const timer = setTimeout(() => kill('time'), o.timeoutMs);
  const capKb = o.memoryMb * 1024 * 1.25;
  let reading = false;
  let ended = false;
  const watch = setInterval(() => {
    if (!child.pid || stopped) return;
    const tree = treeRss(child.pid);
    if (tree.kb > capKb) return kill('memory');
    if (reading) return;
    reading = true;
    void footprintKb(tree.pids).then((kb) => {
      reading = false;
      if (!ended && kb != null && kb > capKb) kill('memory');
    });
  }, 400);
  const onAbort = () => kill('cancelled');
  o.signal?.addEventListener('abort', onAbort, { once: true });
  // The command's end is its leader's exit; what it left holding the output gets a moment to finish
  // writing, not until the time limit (a trailing `&` used to hold the call that long).
  const exitCode = await new Promise<number | null>((resolve) => {
    let code: number | null = null;
    let done = false;
    const end = () => {
      if (!done) (done = true), resolve(code);
    };
    child.on('error', (e) => {
      stderr += `\n${e.message}`;
      end();
    });
    child.on('close', (c) => ((code = c ?? code), end()));
    child.on('exit', (c) => ((code = c), setTimeout(end, 300)));
  });
  ended = true;
  add('out', decoders.out.end());
  add('err', decoders.err.end());
  clearTimeout(timer);
  clearInterval(watch);
  o.signal?.removeEventListener('abort', onAbort);
  // Anything it left running in the background goes too.
  try {
    if (child.pid) process.kill(-child.pid, 'SIGKILL');
  } catch {
    /* already gone */
  }
  return { ok: exitCode === 0 && !stopped, exitCode, stdout, stderr, ms: Date.now() - t0, stopped };
}

// ---- the command box (stage 13) -----------------------------------------------------------------------
/**
 * The profile for run_command's box. Closed by default, unlike run_code's: a command line can start any
 * program, and a program that talks to another app or service (opening a web page, AppleScript, the
 * clipboard, the keychain, preferences, launchd) would act outside the box. So only what ordinary
 * command-line tools need is opened: starting programs, reading files (less the secret places), writing
 * in the working folder and a temporary folder, terminals, and a few system lookups. No network.
 * Patterned on the base policy the Codex command line publishes for its own macOS sandbox.
 */
export function commandProfile(o: { work: string; tmp: string; hidden: string[]; hiddenPatterns: string[]; readOnlyInWork: string[]; listen?: boolean; ports?: number[] }) {
  const work = real(o.work);
  const tmp = real(o.tmp);
  return [
    '(version 1)',
    '(deny default)',
    '(allow process-exec)',
    '(allow process-fork)',
    '(allow signal (target same-sandbox))',
    '(allow process-info* (target same-sandbox))',
    '(allow sysctl-read)',
    '(allow ipc-posix-sem)',
    '(allow pseudo-tty)',
    '(allow file-ioctl (literal "/dev/ptmx") (regex #"^/dev/ttys[0-9]+$") (literal "/dev/tty"))',
    // Who the user is, and the system's own log; nothing that starts or controls another program.
    '(allow mach-lookup (global-name "com.apple.system.opendirectoryd.libinfo") (global-name "com.apple.system.opendirectoryd.membership") (global-name "com.apple.system.logger") (global-name "com.apple.system.notification_center") (global-name "com.apple.logd") (global-name "com.apple.diagnosticd"))',
    '(allow file-read*)',
    ...o.hidden.map((p) => `(deny file-read* (subpath ${sb(real(p))}))`),
    // The working folder and the temporary one stay readable, wherever they sit (Sullam's own working folder is in its data).
    `(allow file-read* (subpath ${sb(work)}) (subpath ${sb(tmp)}))`,
    ...o.hiddenPatterns.map((r) => `(deny file-read* (regex #"${r}"))`),
    `(allow file-write* (subpath ${sb(work)}) (subpath ${sb(tmp)}))`,
    ...o.readOnlyInWork.map((p) => `(deny file-write* (subpath ${sb(path.join(work, p))}) (literal ${sb(path.join(work, p))}))`),
    ...o.hiddenPatterns.map((r) => `(deny file-write* file-link (regex #"${r}"))`),
    '(allow file-write-data (literal "/dev/null") (literal "/dev/zero") (literal "/dev/stdout") (literal "/dev/stderr") (literal "/dev/tty") (regex #"^/dev/ttys[0-9]+$"))',
    // A command that keeps running (stage 17) may listen on this Mac and reach the ports the person saw on
    // the card. macOS cannot hold a listener to 127.0.0.1 here ("localhost" also lets 0.0.0.0 through), so
    // server/mac/running.ts reads where it listens and stops one that the network could reach.
    ...(o.listen ? ['(allow network-bind network-inbound (local ip "localhost:*"))', ...(o.ports || []).map((p) => `(allow network-outbound (remote ip "localhost:${Math.trunc(p)}"))`)] : []),
    '',
  ].join('\n');
}
