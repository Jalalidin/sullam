// One Sullam per data folder (#467, #235). A second server started on a data folder that another one is using stops
// within seconds, before it opens or changes anything, and says which process holds the folder; the first one carries
// on untouched. A server that crashed leaves nothing behind that stops the next start. The server's own command line
// (`npm run admin`), which is meant to run beside a live Sullam, still works. And two processes writing the activity
// record at the same time never fork its chain: reading the newest line and adding the next is one step.
// Each server here is a real process (server/index.ts), on one throwaway data folder.
// Usage: node --import tsx scripts/data-lock-check.mts
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { dropProviderKeys } from './kit.mts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// ---- a writer of activity lines, in a process of its own (as `npm run admin` is beside a running Sullam) ----------
if (process.argv[2] === '--write') {
  const [, , , who, startAt, forMs] = process.argv;
  const { record } = await import('../server/ledger.ts');
  while (Date.now() < Number(startAt)) await new Promise((r) => setTimeout(r, 5));
  const end = Date.now() + Number(forMs);
  let n = 0;
  while (Date.now() < end) record({ actor: 'system', actorType: 'system', action: 'check.write', summary: `writer ${who}, line ${++n}` });
  console.log(`WROTE ${n}`);
  process.exit(0);
}

let failures = 0;
function check(name: string, ok: boolean, detail?: unknown) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`);
  if (!ok) {
    failures++;
    if (detail !== undefined) console.log('      ', JSON.stringify(detail).slice(0, 800));
  }
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sullam-data-lock-check-'));
const env: NodeJS.ProcessEnv = dropProviderKeys({ ...process.env, SULLAM_DATA_DIR: dir, PORT: '0', SULLAM_EGRESS: 'local-only', SULLAM_VOICE_AUTO_FETCH: '0' });
for (const k of ['SULLAM_CONFIG', 'SULLAM_HOST', 'SULLAM_PORT', 'SULLAM_PUBLIC_URL', 'SULLAM_SECRET', 'SULLAM_DESKTOP']) delete env[k];
// This process reads the same data folder to see what the servers did.
Object.assign(process.env, { SULLAM_DATA_DIR: dir });
delete process.env.SULLAM_CONFIG;

/** The exit code of a start refused because the data folder is in use (server/data-lock.ts). */
const IN_USE = 73;

interface Run {
  child: ChildProcess;
  out: string;
  err: string;
  port: number | null;
  exit: Promise<{ code: number | null; signal: string | null; ms: number }>;
  listening: Promise<boolean>;
}
/** Starts a real server on the check's data folder. `listening` settles when it says so, or when it ends first. */
function start(): Run {
  const t0 = Date.now();
  const child = spawn(process.execPath, ['--import', 'tsx', 'server/index.ts'], { cwd: ROOT, env });
  const run = { child, out: '', err: '', port: null } as Run;
  let said: (v: boolean) => void;
  run.listening = new Promise((r) => (said = r));
  child.stdout!.on('data', (b) => {
    run.out += b;
    const m = /· http:\/\/[^\s]+:(\d+) ·/.exec(run.out);
    if (m && run.port === null) {
      run.port = Number(m[1]);
      said(true);
    }
  });
  child.stderr!.on('data', (b) => (run.err += b));
  run.exit = new Promise((resolve) =>
    child.on('exit', (code, signal) => {
      said(false);
      resolve({ code, signal, ms: Date.now() - t0 });
    }),
  );
  return run;
}
/** Waits for a promise, or gives `fallback` after `ms`. */
const within = <T,>(p: Promise<T>, ms: number, fallback: T) => Promise.race([p, new Promise<T>((r) => setTimeout(() => r(fallback), ms))]);
const stopRun = async (r: Run, signal: NodeJS.Signals = 'SIGTERM') => {
  if (r.child.exitCode === null && r.child.signalCode === null) r.child.kill(signal);
  return within(r.exit, 20_000, { code: null, signal: 'still running', ms: -1 });
};

const started: Run[] = [];
try {
  // ---- the first server ------------------------------------------------------------------------------------------
  const first = start();
  started.push(first);
  const up = await within(first.listening, 120_000, false);
  check('the first server starts and listens', up, { out: first.out.slice(-600), err: first.err.slice(-600) });
  if (!up) throw new Error('the first server did not start');

  const { db } = await import('../server/db.ts');
  const { verifyChain } = await import('../server/ledger.ts');
  const lines = () => (db.prepare('SELECT COUNT(*) AS n FROM ledger').get() as { n: number }).n;
  const migrations = () => (db.prepare('SELECT COUNT(*) AS n FROM _migrations').get() as { n: number }).n;
  const before = { lines: lines(), migrations: migrations(), chain: verifyChain().ok };

  // ---- a second server on the same data folder -------------------------------------------------------------------
  const second = start();
  started.push(second);
  const secondUp = await within(second.listening, 30_000, false);
  if (secondUp) await stopRun(second);
  const ended = await within(second.exit, 30_000, { code: null, signal: 'still running', ms: -1 });
  check('a second server on a data folder in use does not listen', !secondUp, { out: second.out.slice(-400) });
  check(`it stops on its own with exit code ${IN_USE}`, ended.code === IN_USE, ended);
  check('it stops on its own within seconds (under 20, waiting at most 5 for a server that is still stopping)', ended.code === IN_USE && ended.ms < 20_000, ended);
  check('it stops before it opens anything: no secrets-key line, no settings line, no setup code', !/secrets key|egress |setup code/i.test(second.out + second.err), {
    out: second.out.slice(-400),
  });
  check('it says the folder is in use, names that folder and the process holding it', /already in use/i.test(second.err) && second.err.includes(dir) && second.err.includes(String(first.child.pid)), second.err.slice(-600));
  check('it says what to do: stop the other one, or give this one its own data folder', /stop/i.test(second.err) && second.err.includes('SULLAM_DATA_DIR'), second.err.slice(-600));
  check('it prints no stack trace', !/\n\s+at /.test(second.err), second.err.slice(-600));
  check('the first server still answers', await fetch(`http://127.0.0.1:${first.port}/api/health`).then((r) => r.ok, () => false));
  check(
    'the activity record and the database are as they were: no line added, no migration run, the chain sound',
    lines() === before.lines && migrations() === before.migrations && verifyChain().ok && before.chain,
    { before, after: { lines: lines(), migrations: migrations(), chain: verifyChain() } },
  );

  // The desktop app puts the same in its window, in English and Arabic, as it does for a wrong secrets key (code 78).
  const main = fs.readFileSync(path.join(ROOT, 'desktop', 'main.mjs'), 'utf8');
  const lockFile = path.join(ROOT, 'server', 'data-lock.ts');
  const lock = fs.existsSync(lockFile) ? fs.readFileSync(lockFile, 'utf8') : '';
  check(
    `the desktop app says in its window, in English and Arabic, that another Sullam uses the folder (exit code ${IN_USE})`,
    lock.includes(`IN_USE_CODE = ${IN_USE};`) && main.includes(`const IN_USE_CODE = ${IN_USE};`) && /if \(code === IN_USE_CODE\)/.test(main) && /code === IN_USE_CODE \? inUse\(\)/.test(main) && /Another Sullam is already using this data folder/.test(main) && /e\.messageAr =\s*'نسخة أخرى من سُلّم/.test(main),
  );

  // ---- a crash leaves nothing that stops the next start ------------------------------------------------------------
  await stopRun(first, 'SIGKILL');
  const third = start();
  started.push(third);
  const thirdUp = await within(third.listening, 120_000, false);
  check('after the first server is killed outright, the next start listens at once (nothing stale to clear)', thirdUp, { out: third.out.slice(-400), err: third.err.slice(-600) });

  // ---- the server's own command line runs beside a live Sullam ------------------------------------------------------
  const cli = spawnSync(process.execPath, ['--import', 'tsx', 'server/admin/cli.ts', 'list'], { cwd: ROOT, env, encoding: 'utf8', timeout: 60_000 });
  check('`npm run admin -- list` still runs while Sullam does', cli.status === 0 && !/in use/i.test(cli.stderr), { status: cli.status, stderr: cli.stderr.slice(-400) });

  // ---- two writers of the activity record at the same time -----------------------------------------------------------
  const startAt = Date.now() + 6000; // both writers loaded by then, so they write at the same time
  const writer = (who: string) =>
    new Promise<number>((resolve) => {
      const w = spawn(process.execPath, ['--import', 'tsx', fileURLToPath(import.meta.url), '--write', who, String(startAt), '2000'], { cwd: ROOT, env });
      let out = '';
      w.stdout.on('data', (b) => (out += b));
      w.stderr.on('data', (b) => (out += b));
      w.on('exit', () => {
        const m = /WROTE (\d+)/.exec(out);
        if (!m) console.log('       writer said:', out.slice(-400));
        resolve(m ? Number(m[1]) : -1);
      });
    });
  const linesBefore = lines();
  const wrote = await Promise.all([writer('A'), writer('B')]);
  const chain = verifyChain();
  check('two processes writing activity lines at once both get through', wrote.every((n) => n > 0), wrote);
  check(
    'every line they wrote is kept, and the chain is still sound',
    chain.ok && lines() >= linesBefore + wrote[0] + wrote[1],
    { wrote, added: lines() - linesBefore, chain },
  );

  // ---- a clean stop lets go of the folder too ---------------------------------------------------------------------
  const stopped = await stopRun(third);
  check('the running server stops cleanly on SIGTERM', stopped.code === 0, stopped);
  const fourth = start();
  started.push(fourth);
  check('after a clean stop, the next start listens', await within(fourth.listening, 120_000, false), { err: fourth.err.slice(-600) });
  await stopRun(fourth);
  db.close();
} catch (e) {
  check('the check ran to its end', false, String((e as Error).stack || e));
} finally {
  for (const r of started) await stopRun(r, 'SIGKILL');
  fs.rmSync(dir, { recursive: true, force: true });
}

console.log(failures ? `\n${failures} check(s) failed` : '\ndata-lock-check: all passed');
process.exit(failures ? 1 : 0);
