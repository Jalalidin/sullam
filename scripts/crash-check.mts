// A damaged database stops the server (server/crash.ts): node:sqlite's own errors for a damaged file and for
// a file that is not a database are recognised, extended codes and wrapped causes included, and nothing
// else is (a broken rule, a busy or full disk). Met in a background task or in a request, one plain line is
// logged and the process ends with code 1; a request that met it gets a plain answer in English and Arabic
// first. Any other error is logged and the server keeps running.
// Each case runs in its own process, because the case that passes ends it.
// Usage: node --import tsx scripts/crash-check.mts
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

// ---- real errors from node:sqlite, and errors shaped like the ones it throws ------------------------------
function caught(f: () => void): any {
  try {
    f();
  } catch (e) {
    return e;
  }
  return null;
}
function sqliteErrors(dir: string): Record<string, any> {
  fs.mkdirSync(dir, { recursive: true });
  // A file that is not a database at all.
  const notADb = path.join(dir, 'not-a-database.db');
  fs.writeFileSync(notADb, Buffer.alloc(8192, 0x41));
  // A real database whose pages were overwritten after the first.
  const damaged = path.join(dir, 'damaged.db');
  const d = new DatabaseSync(damaged);
  d.exec('CREATE TABLE t (a TEXT); CREATE INDEX t_a ON t (a);');
  const add = d.prepare('INSERT INTO t VALUES (?)');
  for (let i = 0; i < 3000; i++) add.run(`row ${i} ${'x'.repeat(50)}`);
  d.close();
  const bytes = fs.readFileSync(damaged);
  for (let page = 1; page < bytes.length / 4096; page++) bytes.fill(0x77, page * 4096, page * 4096 + 200);
  fs.writeFileSync(damaged, bytes);
  return {
    notadb: caught(() => new DatabaseSync(notADb).prepare('SELECT * FROM sqlite_master').all()),
    corrupt: caught(() => new DatabaseSync(damaged).prepare('SELECT * FROM t').all()),
    constraint: caught(() => new DatabaseSync(':memory:').exec('CREATE TABLE u (a UNIQUE); INSERT INTO u VALUES (1); INSERT INTO u VALUES (1);')),
    // SQLite's disk full, as node:sqlite reports it: it can pass once space is freed.
    diskfull: Object.assign(new Error('database or disk is full'), { code: 'ERR_SQLITE_ERROR', errcode: 13, errstr: 'database or disk is full' }),
  };
}

const STILL = 'STILL RUNNING';

// ---- child: a background task (a timer, or a promise nobody waits for) throws one kind ----------------------
if (process.argv[2] === '--timer' || process.argv[2] === '--reject') {
  const { onUncaughtException, onUnhandledRejection } = await import('../server/crash.ts');
  process.on('uncaughtException', onUncaughtException);
  process.on('unhandledRejection', onUnhandledRejection);
  const err = sqliteErrors(process.env.CRASH_DIR!)[process.argv[3]];
  if (process.argv[2] === '--timer')
    setTimeout(() => {
      throw err;
    }, 10);
  else setTimeout(() => void Promise.reject(err), 10);
  setTimeout(() => {
    console.log(STILL);
    process.exit(0);
  }, 1500);
}

// ---- child: requests through Sullam's own app meet each kind ------------------------------------------------
else if (process.argv[2] === '--route') {
  const { dropProviderKeys } = await import('./kit.mts');
  dropProviderKeys();
  process.env.SULLAM_DATA_DIR = path.join(process.env.CRASH_DIR!, 'data');
  process.env.SULLAM_PACK_DIR ??= 'packs/demo-municipal';
  process.env.SULLAM_DEMO_FAST ??= '1';
  process.env.SULLAM_MAX_JOBS_PER_PERSON ??= '0';
  process.env.SULLAM_VOICE_AUTO_FETCH ??= '0';
  const errs = sqliteErrors(process.env.CRASH_DIR!);
  // Added before the server mounts its routes, so they sit behind the same middleware and error handlers.
  const { app, api } = await import('../server/app.ts');
  api.get('/crash-check/:kind', (c) => {
    throw errs[c.req.param('kind')];
  });
  app.get('/crash-check/:kind', (c) => {
    throw errs[c.req.param('kind')];
  });
  const { boot } = await import('../server/boot.ts');
  await boot({ quiet: true });
  const ask = async (p: string) => {
    const res = await app.fetch(new Request('http://x' + p));
    const text = await res.text();
    console.log('STEP ' + JSON.stringify({ path: p, status: res.status, text }));
  };
  // Not damage: answered, and the server runs on.
  await ask('/api/crash-check/constraint');
  await ask('/api/crash-check/diskfull');
  // Damage, in the API and on a page: answered, then the stop.
  await ask('/api/crash-check/corrupt');
  await ask('/crash-check/notadb');
  setTimeout(() => {
    console.log(STILL);
    process.exit(0);
  }, 3000);
}

// ---- the checks -------------------------------------------------------------------------------------------
else {
  let failures = 0;
  const check = (label: string, ok: boolean, extra?: any) => {
    if (!ok) failures++;
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${!ok && extra !== undefined ? '  ' + JSON.stringify(extra).slice(0, 900) : ''}`);
  };
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'sullam-crash-'));
  const { isFatalDbError, stopIfDamagedDb, DAMAGED_DB_ANSWER } = await import('../server/crash.ts');

  // 1. What node:sqlite throws, and what counts as damage.
  const e = sqliteErrors(path.join(base, 'here'));
  const shape = (x: any) => x && { code: x.code, errcode: x.errcode, errstr: x.errstr };
  check(
    "node:sqlite reports a file that is not a database as ERR_SQLITE_ERROR with errcode 26, not as 'SQLITE_CORRUPT'",
    e.notadb?.code === 'ERR_SQLITE_ERROR' && e.notadb?.errcode === 26 && e.notadb?.code !== 'SQLITE_CORRUPT',
    shape(e.notadb),
  );
  check('node:sqlite reports a damaged file as ERR_SQLITE_ERROR with errcode 11', e.corrupt?.code === 'ERR_SQLITE_ERROR' && e.corrupt?.errcode === 11, shape(e.corrupt));
  check('a file that is not a database counts as damage', isFatalDbError(e.notadb) === true);
  check('a damaged file counts as damage', isFatalDbError(e.corrupt) === true);
  check('an extended damage code counts (CORRUPT_INDEX, 779)', isFatalDbError({ code: 'ERR_SQLITE_ERROR', errcode: 779 }) === true);
  check('damage wrapped as the cause of another error counts', isFatalDbError(new Error('Saving failed', { cause: e.corrupt })) === true);
  check('a broken rule (UNIQUE, extended code 2067) does not', e.constraint?.errcode === 2067 && isFatalDbError(e.constraint) === false, shape(e.constraint));
  check('a full disk does not', isFatalDbError(e.diskfull) === false);
  check('a busy database does not', isFatalDbError({ code: 'ERR_SQLITE_ERROR', errcode: 5 }) === false);
  check('other errors and non-errors do not', [new Error('x'), { code: 'SQLITE_CORRUPT' }, { errcode: 11 }, null, undefined, 'database disk image is malformed', 11].every((x) => !isFatalDbError(x)));

  // 2. The stop itself: nothing for other errors; for damage one line, then exit code 1 after a moment.
  const logged: string[] = [];
  const keep = console.error;
  console.error = (...a: any[]) => void logged.push(a.join(' '));
  const exits: number[] = [];
  const other = stopIfDamagedDb(e.constraint, 'GET /x', (c) => exits.push(c));
  const first = stopIfDamagedDb(e.corrupt, 'GET /x', (c) => exits.push(c));
  const again = stopIfDamagedDb(e.notadb, 'GET /y', (c) => exits.push(c));
  const soon = [...exits];
  await new Promise((r) => setTimeout(r, 300));
  console.error = keep;
  check('another error is left alone', other === false);
  check('damage is stopped for, once', first === true && again === true && logged.length === 1, logged);
  check('the stop waits a moment, then exits with code 1', soon.length === 0 && exits.length === 1 && exits[0] === 1, { soon, exits });
  check('the line says what happened and where', /database file is damaged \(database disk image is malformed\), found at GET \/x: stopping/.test(logged[0] || '') && /backups folder/.test(logged[0] || ''), logged[0]);
  check('the answer to the person is in English and Arabic', !!DAMAGED_DB_ANSWER.error && /[؀-ۿ]/.test(DAMAGED_DB_ANSWER.error_ar));

  // 3. In a real process.
  const self = fileURLToPath(import.meta.url);
  const ROOT = path.resolve(path.dirname(self), '..');
  const run = (mode: string, kind: string) => {
    const dir = path.join(base, `${mode.slice(2)}-${kind}`);
    const r = spawnSync(process.execPath, ['--import', 'tsx', self, mode, kind], { cwd: ROOT, env: { ...process.env, CRASH_DIR: dir }, encoding: 'utf8', timeout: 120_000 });
    const damagedLines = (r.stderr || '').split('\n').filter((l) => l.includes('the database file is damaged'));
    return { status: r.status, out: r.stdout || '', err: r.stderr || '', damagedLines };
  };
  for (const [mode, kind] of [
    ['--timer', 'corrupt'],
    ['--reject', 'notadb'],
  ]) {
    const r = run(mode, kind);
    check(`damage in a background task (${mode.slice(2)}, ${kind}) stops the process with code 1 after one line`, r.status === 1 && r.damagedLines.length === 1 && !r.out.includes(STILL), { status: r.status, out: r.out.slice(-300), err: r.err.slice(-600) });
  }
  for (const [mode, kind] of [
    ['--timer', 'constraint'],
    ['--timer', 'diskfull'],
    ['--reject', 'constraint'],
  ]) {
    const r = run(mode, kind);
    check(`another database error in a background task (${mode.slice(2)}, ${kind}) is logged and the process runs on`, r.status === 0 && r.out.includes(STILL) && r.damagedLines.length === 0 && /unexpected error|background task failed/.test(r.err), { status: r.status, out: r.out.slice(-300), err: r.err.slice(-600) });
  }

  const r = run('--route', 'all');
  const steps = r.out
    .split('\n')
    .filter((l) => l.startsWith('STEP '))
    .map((l) => JSON.parse(l.slice(5)));
  const at = (p: string) => steps.find((s) => s.path === p);
  const json = (s: any) => {
    try {
      return JSON.parse(s?.text || '');
    } catch {
      return null;
    }
  };
  check(
    'a request that meets another database error gets the usual 500',
    at('/api/crash-check/constraint')?.status === 500 && at('/api/crash-check/diskfull')?.status === 500 && /Something went wrong on the server/.test(at('/api/crash-check/constraint')?.text || ''),
    steps,
  );
  const answer = json(at('/api/crash-check/corrupt'));
  check('an API request that meets damage gets 503 with a plain answer in English and Arabic', at('/api/crash-check/corrupt')?.status === 503 && answer?.error === DAMAGED_DB_ANSWER.error && answer?.error_ar === DAMAGED_DB_ANSWER.error_ar, steps);
  check('a page request that meets damage gets 503 with the same words', at('/crash-check/notadb')?.status === 503 && (at('/crash-check/notadb')?.text || '').includes(DAMAGED_DB_ANSWER.error_ar), at('/crash-check/notadb'));
  check('damage met in requests stops the server with code 1 after one line', r.status === 1 && r.damagedLines.length === 1 && /found at GET \/api\/crash-check\/corrupt/.test(r.damagedLines[0] || '') && !r.out.includes(STILL), {
    status: r.status,
    lines: r.damagedLines,
    err: r.err.slice(-600),
  });

  fs.rmSync(base, { recursive: true, force: true });
  console.log(failures ? `\n${failures} check(s) failed` : '\ncrash-check: all passed');
  process.exit(failures ? 1 : 0);
}
