// Backups (stage 6D): a backup made from Settings holds the database and the stored files; seven are
// kept; only an administrator makes or restores one; a copy whose activity record was changed is refused;
// a restore is applied when Sullam starts again (here: a fresh process on the same data folder), keeps what
// it replaced, and is recorded; an update that changes the database is preceded by a backup. A backup made
// while Sullam runs does not hold up other work (node:sqlite's online backup), still passes the restore
// check without it (VACUUM INTO), and two asked for at once are made one after the other. A server
// says it does not start itself again, and the page and the install guide say what that means.
// Usage: SULLAM_DEMO_FAST=1 node --import tsx scripts/backup-check.mts
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { bootKit } from './kit.mts';

if (process.env.BACKUP_CHILD) {
  // The next start: the restore is applied before the database opens; one new migration asks for a backup first.
  const { registerMigration } = await import('../server/db.ts');
  registerMigration('999_backup_check', 'CREATE TABLE backup_check_marker (x TEXT)');
  const { boot } = await import('../server/boot.ts');
  await boot({ quiet: true });
  const { all } = await import('../server/db.ts');
  const { listBackups } = await import('../server/backup.ts');
  const out = {
    renamed: all<any>("SELECT title FROM threads WHERE title = 'Renamed after the backup'").length,
    restored: all<any>("SELECT summary FROM ledger WHERE action = 'backup.restored'").map((r) => r.summary),
    reasons: listBackups().map((b) => b.reason),
    files: fs.existsSync(path.join(process.env.SULLAM_DATA_DIR!, 'files')) ? fs.readdirSync(path.join(process.env.SULLAM_DATA_DIR!, 'files')).length : -1,
    marker: fs.existsSync(path.join(process.env.SULLAM_DATA_DIR!, 'restore-pending.json')),
  };
  process.stdout.write('CHILD' + JSON.stringify(out));
  process.exit(0);
}

const k = await bootKit();
const { check, as, raw } = k;
const ADMIN = 'u_aisha';
const ME = 'u_noura';
const { all } = await import('../server/db.ts');
const dir = path.join(k.dir, 'backups');
const filesIn = (p: string) => (fs.existsSync(p) ? fs.readdirSync(p, { recursive: true }).filter((f) => fs.statSync(path.join(p, String(f))).isFile()).length : 0);

// 1. Nothing yet; only an administrator.
const v0 = await as(ADMIN, 'GET', '/api/admin/backups');
check('no backups at first, and backups are on', v0.backups.length === 0 && v0.on === true && v0.keep === 7, v0);
check('a server that is not the desktop app says it does not start itself again', v0.restartsItself === false, v0.restartsItself);
const noAdmin = await raw(ME, 'POST', '/api/admin/backups');
check('only an administrator makes a backup', noAdmin.status === 403, noAdmin.status);

// 2. A backup holds the database and the stored files.
const thread = await as(ME, 'POST', '/api/chat', { prompt: 'Hello before the backup' });
await k.until(() => as(ME, 'GET', `/api/jobs/${thread.jobId}`), (d: any) => ['done', 'failed'].includes(d.job.status), 'the first chat');
fs.mkdirSync(path.join(k.dir, 'files', 'notes'), { recursive: true });
fs.writeFileSync(path.join(k.dir, 'files', 'notes', 'kept.txt'), 'a stored file');
const made = await as(ADMIN, 'POST', '/api/admin/backups');
const b1 = made.backup;
check('a backup is made with the database and every stored file', fs.existsSync(path.join(dir, b1.name)) && b1.files === filesIn(path.join(k.dir, 'files')) && b1.files > 0 && b1.bytes > 0, b1);
const copy = new DatabaseSync(path.join(dir, b1.name), { readOnly: true });
const inCopy = (copy.prepare("SELECT COUNT(*) AS n FROM threads WHERE id = ?").get(thread.threadId) as any).n;
copy.close();
check('the copy holds the conversation made before it', inCopy === 1);
check('the activity record says a backup was made', all<any>("SELECT * FROM ledger WHERE action = 'backup.made'").length === 1);

// 3. Seven are kept.
for (let i = 0; i < 8; i++) await as(ADMIN, 'POST', '/api/admin/backups');
const v1 = await as(ADMIN, 'GET', '/api/admin/backups');
check('only the newest seven are kept', v1.backups.length === 7 && !v1.backups.some((b: any) => b.name === b1.name) && fs.readdirSync(dir).filter((f) => f.endsWith('.db')).length === 7, v1.backups.map((b: any) => b.name));

// 4. A copy whose record was changed is refused.
const good = v1.backups[0].name as string;
const forged = good.replace('-manual', '-daily').replace(/(\d{9})-/, (m, d) => `${String(Number(d) + 1).padStart(9, '0')}-`);
fs.copyFileSync(path.join(dir, good), path.join(dir, forged));
const f = new DatabaseSync(path.join(dir, forged));
f.exec("UPDATE ledger SET summary = 'Nothing happened here.' WHERE seq = 2");
f.close();
const refused = await raw(ADMIN, 'POST', `/api/admin/backups/${forged}/restore`);
check('a copy whose activity record was changed is refused, with the entry', refused.status === 400 && /broken at entry 2/.test(refused.body?.error || ''), refused.body);
fs.rmSync(path.join(dir, forged));
const noRestore = await raw(ME, 'POST', `/api/admin/backups/${good}/restore`);
check('only an administrator restores', noRestore.status === 403, noRestore.status);
const dl = await raw(ADMIN, 'GET', `/api/admin/backups/${good}/download`);
check('a copy can be saved elsewhere, and that is recorded', dl.status === 200 && /attachment; filename=/.test(dl.headers.get('content-disposition') || '') && all<any>("SELECT * FROM ledger WHERE action = 'backup.saved_elsewhere'").length === 1, dl.status);

// 4b. Made while Sullam runs. With node:sqlite's online backup (Node 22.16 and later) the copy is made a few
//     pages at a time, so the event loop is never held for long; without it (forced here), VACUUM INTO as
//     before. Either way the copy passes the restore's own check, and nothing half-made is left beside it.
const B = await import('../server/backup.ts');
const { db } = await import('../server/db.ts');
db.exec('CREATE TABLE backup_check_pad (x BLOB)'); // about 24 MB, so the copy takes a while
db.exec('BEGIN');
const pad = db.prepare('INSERT INTO backup_check_pad VALUES (randomblob(4096))');
for (let i = 0; i < 6000; i++) pad.run();
db.exec('COMMIT');
/** The longest the event loop waited between two turns while fn ran, in milliseconds. */
const gapAround = async <T>(fn: () => Promise<T>) => {
  let last = performance.now();
  let worst = 0;
  const tick = () => {
    const n = performance.now();
    worst = Math.max(worst, n - last);
    last = n;
  };
  const t = setInterval(tick, 1);
  try {
    const value = await fn();
    tick();
    return { value, worst: Math.round(worst) };
  } finally {
    clearInterval(t);
  }
};
const plainFile = (name: string) => fs.readFileSync(path.join(dir, name)).subarray(18, 20).every((x) => x === 1); // not in write-ahead-log mode
const leftovers = () => fs.readdirSync(dir).filter((n) => /\.part$|-wal$|-shm$/.test(n));
const storedFiles = filesIn(path.join(k.dir, 'files'));
if (B.onlineCopyAvailable()) {
  const on = await gapAround(() => as(ADMIN, 'POST', '/api/admin/backups'));
  const b = on.value.backup;
  check('a backup made while Sullam runs never holds up other work for 50 ms or more', on.worst < 50, on.worst);
  check('that copy passes the restore check and has every stored file beside it', B.verifyBackup(b.name).ok && b.files === storedFiles, { verify: B.verifyBackup(b.name), files: b.files, storedFiles });
  check('that copy is a plain database file, with no half-made copy or -wal file left in the backups folder', plainFile(b.name) && leftovers().length === 0, leftovers());
} else console.log(`(skipped: Node ${process.versions.node} has no online backup in node:sqlite, which came in 22.16; the copy below is the one it uses)`);
B.setOnlineCopyForTests(false);
const off = await gapAround(() => as(ADMIN, 'POST', '/api/admin/backups'));
B.setOnlineCopyForTests(true);
const ob = off.value.backup;
check('without the online backup the copy is made with VACUUM INTO as before, and passes the restore check', !!ob && B.verifyBackup(ob.name).ok && ob.files === storedFiles && plainFile(ob.name) && leftovers().length === 0, { b: ob, gap: off.worst, left: leftovers() });
const both = await Promise.all([B.makeBackup('daily'), B.makeBackup('manual', ADMIN)]);
check('two backups asked for at once (the daily one and "Back up now") are made one after the other, both whole', both.every((x) => 'name' in x && B.verifyBackup(x.name).ok) && !B.backupRunning() && leftovers().length === 0, both);
db.exec('DROP TABLE backup_check_pad');

// 5. Restore: asked for now, applied at the next start, keeping what it replaced.
await as(ME, 'PATCH', `/api/threads/${thread.threadId}`, { title: 'Renamed after the backup' });
const asked = await as(ADMIN, 'POST', `/api/admin/backups/${good}/restore`);
check('a restore is asked for and Sullam will restart to apply it', asked.ok === true && fs.existsSync(path.join(k.dir, 'restore-pending.json')), asked);
check('the answer says nothing here starts Sullam again, so the page waits and says what to do', asked.restartsItself === false, asked);
fs.rmSync(path.join(k.dir, 'files'), { recursive: true, force: true }); // a lost file, which the restore brings back
const child = spawnSync(process.execPath, ['--import', 'tsx', new URL(import.meta.url).pathname], { env: { ...process.env, BACKUP_CHILD: '1', SULLAM_DATA_DIR: k.dir }, encoding: 'utf8', timeout: 120_000 });
const m = child.stdout.match(/CHILD(.*)$/s);
const r = m ? JSON.parse(m[1]) : null;
check('at the next start the backup is in place: the later change is gone', r?.renamed === 0 && r.marker === false, r || child.stderr.slice(-600));
check('stored files come back with it', (r?.files ?? 0) > 0, r?.files);
check('what it replaced is kept as a backup of its own, and the record says so', r?.reasons.includes('before-restore') && r.restored.length === 1 && /kept as sullam-.*-before-restore\.db/.test(r.restored[0]), r);
check('an update that changes the database is preceded by a backup', r?.reasons.includes('update'), r?.reasons);

// 6. What a restore means on a server: the page warns before, the dialog can be closed and gives up waiting,
//    and the install guide brings Sullam back with Docker's restart policy or systemd on the restart code.
const { RESTART_CODE } = await import('../server/backup.ts');
const read = (rel: string) => fs.readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');
const page = read('web/pages/admin/Backups.tsx');
check('the restore warning depends on whether Sullam starts itself again', /body: v\.data\?\.restartsItself\s*\?/.test(page) && /must be started again on the server/.test(page) && /ويجب تشغيله من جديد على الخادم/.test(page));
check('the restore dialog can be closed and says what to do after two minutes', !/onClose=\{\(\) => \{\}\}/.test(page) && /onClose=\{closeRestoring\}/.test(page) && /RESTORE_LATE_MS = 2 \* 60_000/.test(page) && /has not come back after two minutes/.test(page) && /لم يعد سُلّم بعد دقيقتين/.test(page));
const install = read('docs/INSTALL.md');
check('the install guide restarts Sullam under systemd on the restart code', new RegExp(`RestartForceExitStatus=${RESTART_CODE}\\b`).test(install) && /Restart=on-failure/.test(install));
check('every docker run line in the guide and the Dockerfile has a restart policy', [install, read('Dockerfile')].every((t) => (t.match(/docker run [^\n]*/g) || ['none']).every((l) => /--restart \S+/.test(l))));

k.done('backup-check');
