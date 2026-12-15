// Backups (stage 6D): a backup made from Settings holds the database and the stored files; seven are
// kept; only an administrator makes or restores one; a copy whose activity record was changed is refused;
// a restore is applied when Sullam starts again (here: a fresh process on the same data folder), keeps what
// it replaced, and is recorded; an update that changes the database is preceded by a backup. A backup made
// while Sullam runs does not hold up other work (node:sqlite's online backup), still passes the restore
// check without it (VACUUM INTO), and two asked for at once are made one after the other. A copy left
// half-made by a stop is cleared, and a backup that fails leaves nothing and does not stop the next one. A
// server says it does not start itself again, and the page and the install guide say what that means.
// Usage: SULLAM_DEMO_FAST=1 node --import tsx scripts/backup-check.mts
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { bootKit } from './kit.mts';

/** In the child, after the restore: what was taken away since the backup, and what the record and admins were told. */
async function afterRestoreState() {
  const ids = JSON.parse(process.env.RESTORE_IDS || '{}');
  const { all, get, getSetting } = await import('../server/db.ts');
  const B = await import('../server/backup.ts');
  const { stamp } = await import('../server/backup-restore.ts');
  const row = get<any>("SELECT data_json FROM ledger WHERE action = 'backup.restored'");
  const state = {
    sessions: (get<any>('SELECT COUNT(*) AS n FROM sessions')?.n as number) ?? -1,
    tokens: all<any>('SELECT id FROM api_tokens WHERE user_id = ?', 'u_noura').map((r) => r.id),
    phone: get<any>('SELECT revoked_at FROM phone_devices WHERE id = ?', ids.phone)?.revoked_at ?? null,
    subs: (get<any>('SELECT COUNT(*) AS n FROM push_subs WHERE endpoint = ?', ids.endpoint)?.n as number) ?? -1,
    telegram: getSetting('resident.telegram.u_noura', null),
    hook: get<any>('SELECT hook_token_sealed AS h FROM routines WHERE id = ?', ids.routine)?.h ?? null,
    headers: ids.hdr ? ((await import('../server/integrations/store.ts')).getServer(ids.hdr)?.headers ?? null) : null,
    headersStored: (get<any>('SELECT headers_json AS h FROM mcp_servers WHERE id = ?', ids.hdr)?.h as string) ?? null,
    password: get<any>('SELECT password_hash AS h FROM user_secrets WHERE user_id = ?', 'u_noura')?.h ?? null,
    leaver: get<any>('SELECT source, roles_json FROM users WHERE id = ?', ids.leaver),
    yousef: get<any>("SELECT disabled_at FROM users WHERE id = 'u_yousef'")?.disabled_at ?? null,
    khalid: get<any>("SELECT clearance FROM users WHERE id = 'u_khalid'")?.clearance ?? null,
    stop: !!getSetting<any>('emergency_stop', { active: false })?.active,
    // A memory note forgotten since the backup: its words, and whether its fingerprint is kept.
    forgottenLeft: (get<any>('SELECT COUNT(*) AS n FROM memories WHERE text LIKE ?', '%teal-oryx%')?.n as number) ?? -1,
    forgottenMarks: (get<any>('SELECT COUNT(*) AS n FROM memory_forgotten WHERE owner = ?', 'u_noura')?.n as number) ?? -1,
    data: JSON.parse(row?.data_json || 'null'),
    summary: (get<any>("SELECT summary FROM ledger WHERE action = 'backup.restored'")?.summary as string) || '',
    told: all<any>("SELECT user_id FROM notifications WHERE title = 'Sullam was restored from a backup'").map((r) => r.user_id),
    kept: [] as string[],
  };
  // "Before restore" copies: the newest two stay, and any younger than the time they are kept, whatever is made after.
  const dir = B.backupDir();
  const fake = (daysAgo: number) => {
    const at = new Date(Date.now() - daysAgo * 86_400_000);
    const name = `sullam-${stamp(at)}-before-restore`;
    fs.writeFileSync(path.join(dir, `${name}.db`), 'x');
    fs.writeFileSync(path.join(dir, `${name}.json`), JSON.stringify({ at: at.toISOString(), reason: 'before-restore', files: 0 }));
    return `${name}.db`;
  };
  const names = { young: [fake(1), fake(2), fake(3)], old: [fake((B.UNDO_KEPT_DAYS ?? 30) + 5), fake((B.UNDO_KEPT_DAYS ?? 30) + 40)] };
  for (let i = 0; i < 9; i++) B.makeBackupAtStart('manual');
  state.kept = B.listBackups().filter((b) => b.reason === 'before-restore').map((b) => b.name);
  return { ...state, names };
}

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
    ...(await afterRestoreState()),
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

// 4b. A backup holds everything here, so only an administrator cleared to the highest class in use (here,
//     Secret: a Secret administrator can sign in) makes, saves or restores one.
{
  const { upsertUser } = await import('../server/auth.ts');
  const { highestInUse } = await import('../server/backup.ts');
  const low = upsertUser({ name: 'Hessa Example', email: 'hessa@example.org', roles: ['admin'], groups: [], clearance: 'internal', source: 'local' });
  const conf = upsertUser({ name: 'Rashid Example', email: 'rashid@example.org', roles: ['admin', 'security_admin'], groups: [], clearance: 'confidential', source: 'local' });
  check('the highest class in use here is Secret', highestInUse() === 'secret', highestInUse());
  const seen = await as(low.id, 'GET', '/api/admin/backups');
  check('the page tells an administrator below it that they may not, and which clearance it takes', seen.cleared === false && seen.needs === 'secret' && (await as(ADMIN, 'GET', '/api/admin/backups')).cleared === true, { cleared: seen.cleared, needs: seen.needs });
  const before = fs.readdirSync(dir).length;
  for (const who of [low, conf]) {
    const mk = await raw(who.id, 'POST', '/api/admin/backups');
    check(`an administrator cleared to ${who.clearance} cannot make one, and nothing is written`, mk.status === 403 && /cleared to Secret/.test(mk.body?.error || '') && /سري للغاية/.test(mk.body?.error_ar || '') && fs.readdirSync(dir).length === before, mk.body);
    const get = await raw(who.id, 'GET', `/api/admin/backups/${good}/download`);
    check('…nor save a copy elsewhere', get.status === 403 && !/attachment/.test(get.headers.get('content-disposition') || ''), get.status);
    const back = await raw(who.id, 'POST', `/api/admin/backups/${good}/restore`);
    check('…nor restore one', back.status === 403 && !fs.existsSync(path.join(k.dir, 'restore-pending.json')), back.status);
  }
  check('a refused download is not recorded as a copy saved elsewhere', all<any>("SELECT * FROM ledger WHERE action = 'backup.saved_elsewhere'").length === 1);
  const line = all<any>("SELECT data_json FROM ledger WHERE action = 'backup.saved_elsewhere'")[0];
  check('the record of a copy saved elsewhere names the clearance of who saved it', JSON.parse(line?.data_json || '{}').clearance === 'secret', line);
  const again = await raw(ADMIN, 'GET', `/api/admin/backups/${good}/download`);
  const told = all<any>("SELECT user_id FROM notifications WHERE title LIKE '%downloaded a whole backup%'").map((n) => n.user_id);
  check('every other administrator is told when a whole copy is saved elsewhere', again.status === 200 && told.includes(low.id) && told.includes(conf.id) && !told.includes(ADMIN), told);
  // When nothing above Confidential is held or stored, an administrator cleared to Confidential may.
  const { run } = await import('../server/db.ts');
  const tops = all<any>("SELECT id, clearance FROM users WHERE clearance = 'secret'");
  run("UPDATE users SET clearance = 'confidential' WHERE clearance = 'secret'");
  const marked = ['kb_documents', 'records', 'attachments'].map((t) => ({ t, rows: all<any>(`SELECT id FROM ${t} WHERE classification = 'secret'`) }));
  for (const m of marked) run(`UPDATE ${m.t} SET classification = 'confidential' WHERE classification = 'secret'`);
  const jobs = all<any>("SELECT id FROM jobs WHERE data_class = 'secret'");
  const threads = all<any>("SELECT id FROM threads WHERE data_class = 'secret'");
  run("UPDATE jobs SET data_class = 'confidential' WHERE data_class = 'secret'");
  run("UPDATE threads SET data_class = 'confidential' WHERE data_class = 'secret'");
  check('with nothing above Confidential here, Confidential is enough', highestInUse() === 'confidential' && (await as(conf.id, 'GET', '/api/admin/backups')).cleared === true, highestInUse());
  run("INSERT INTO records (id, module, entity, data_json, classification, created_at, updated_at) VALUES ('rec_backup_top', 'check', 'note', '{}', 'secret', datetime('now'), datetime('now'))");
  check('…until one record is marked Secret', highestInUse() === 'secret' && (await raw(conf.id, 'POST', '/api/admin/backups')).status === 403);
  run("DELETE FROM records WHERE id = 'rec_backup_top'");
  for (const u of tops) run('UPDATE users SET clearance = ? WHERE id = ?', u.clearance, u.id);
  for (const m of marked) for (const r of m.rows) run(`UPDATE ${m.t} SET classification = 'secret' WHERE id = ?`, r.id);
  for (const r of jobs) run("UPDATE jobs SET data_class = 'secret' WHERE id = ?", r.id);
  for (const r of threads) run("UPDATE threads SET data_class = 'secret' WHERE id = ?", r.id);
  for (const who of [low, conf]) run("UPDATE users SET source = 'removed' WHERE id = ?", who.id);
}

// 4b. Made while Sullam runs. With node:sqlite's online backup (Node 22.16 and later) the copy is made a few
//     pages at a time, so the event loop is never held for long; without it (forced here), VACUUM INTO as
//     before. Either way the copy passes the restore's own check, and nothing half-made is left beside it.
const B = await import('../server/backup.ts');
const { db } = await import('../server/db.ts');
// About 64 MB: VACUUM INTO holds everything else up for about 100 ms on an idle fast disk, the online copy for
// under 10 ms, so the 50 ms limit below tells them apart.
db.exec('CREATE TABLE backup_check_pad (x BLOB)');
db.exec('BEGIN');
const pad = db.prepare('INSERT INTO backup_check_pad VALUES (randomblob(4096))');
for (let i = 0; i < 16000; i++) pad.run();
db.exec('COMMIT');
/** The longest the event loop waited between two turns while fn ran, in milliseconds. */
const gapAround = async <T,>(fn: () => Promise<T>) => {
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
/** Not in write-ahead-log mode: bytes 18 and 19 of the file's header are 1. */
const plainFile = (name: string) => {
  const fd = fs.openSync(path.join(dir, name), 'r');
  try {
    const head = Buffer.alloc(2);
    fs.readSync(fd, head, 0, 2, 18);
    return head.every((x) => x === 1);
  } finally {
    fs.closeSync(fd);
  }
};
const leftovers = () => fs.readdirSync(dir).filter((n) => /\.part(?:-journal|-wal|-shm)?$|-journal$|-wal$|-shm$/.test(n));
/** Files folders with no listed backup beside them. */
const strayFolders = () => fs.readdirSync(dir).filter((n) => n.endsWith('-files') && !fs.existsSync(path.join(dir, n.replace(/-files$/, '.db'))));
const storedFiles = filesIn(path.join(k.dir, 'files'));
let onlineWorst: number | null = null;
if (B.onlineCopyAvailable()) {
  // A busy machine can stop any code for a moment, so the best of up to three tries counts, another only after
  // a miss. A copy that holds the event loop again misses all three at this size. Each try is a whole backup.
  let on = await gapAround(() => as(ADMIN, 'POST', '/api/admin/backups'));
  for (let t = 1; t < 3 && on.worst >= 50; t++) on = await gapAround(() => as(ADMIN, 'POST', '/api/admin/backups'));
  onlineWorst = on.worst;
  const b = on.value.backup;
  check('a backup made while Sullam runs never holds up other work for 50 ms or more (best of three tries)', on.worst < 50, on.worst);
  check('that copy passes the restore check and has every stored file beside it', B.verifyBackup(b.name).ok && b.files === storedFiles, { verify: B.verifyBackup(b.name), files: b.files, storedFiles });
  check('that copy is a plain database file, with no half-made copy or -wal file left in the backups folder', plainFile(b.name) && leftovers().length === 0, leftovers());
} else console.log(`(skipped: Node ${process.versions.node} has no online backup in node:sqlite, which came in 22.16; the copy below is the one it uses)`);
B.setOnlineCopyForTests(false);
const off = await gapAround(() => as(ADMIN, 'POST', '/api/admin/backups')).finally(() => B.setOnlineCopyForTests(true));
console.log(`(longest pause during a backup of a 64 MB database: ${onlineWorst === null ? 'no online backup on this Node' : `${onlineWorst} ms with the online backup`}, ${off.worst} ms with VACUUM INTO)`);
const ob = off.value.backup;
check('without the online backup the copy is made with VACUUM INTO as before, and passes the restore check', !!ob && B.verifyBackup(ob.name).ok && ob.files === storedFiles && plainFile(ob.name) && leftovers().length === 0, { b: ob, gap: off.worst, left: leftovers() });
const [d1, d2] = await Promise.all([B.makeBackup('daily'), B.makeBackup('manual', ADMIN)]);
/** The time a backup's name was stamped, when it started (to the millisecond). */
const startedAt = (name: string) => {
  const [, d, t] = /^sullam-(\d{8})-(\d{9})-/.exec(name)!;
  return Date.parse(`${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}T${t.slice(0, 2)}:${t.slice(2, 4)}:${t.slice(4, 6)}.${t.slice(6, 9)}Z`);
};
check(
  'two backups asked for at once (the daily one and "Back up now") are made one after the other, both whole',
  'name' in d1 && 'name' in d2 && d2.name > d1.name && startedAt(d2.name) >= Date.parse(d1.at) && B.verifyBackup(d1.name).ok && B.verifyBackup(d2.name).ok && !B.backupRunning() && leftovers().length === 0,
  [d1, d2],
);
db.exec('DROP TABLE backup_check_pad');

// 4c. A backup cut short leaves nothing behind. A copy left half-made when Sullam stopped is cleared at the next
//     backup; a backup that fails is not listed, leaves no copy or files folder, and the next one is made.
const stale = 'sullam-20000101-000000000-daily';
fs.writeFileSync(path.join(dir, `${stale}.db.part`), 'half a copy');
fs.writeFileSync(path.join(dir, `${stale}.db.part-journal`), '');
fs.mkdirSync(path.join(dir, `${stale}-files`, 'notes'), { recursive: true });
fs.writeFileSync(path.join(dir, `${stale}-files`, 'notes', 'kept.txt'), 'a stored file');
const afterStop = await as(ADMIN, 'POST', '/api/admin/backups');
const staleLeft = fs.readdirSync(dir).filter((n) => n.startsWith(stale));
check('a copy left half-made by a stop, and its files folder, are cleared at the next backup', !!afterStop.backup && staleLeft.length === 0, staleLeft);
if (typeof process.getuid !== 'function' || process.getuid() === 0) {
  console.log('(skipped: a folder that cannot be read makes a backup fail only for a user other than root, and not on Windows)');
} else {
  const names = () => B.listBackups().map((x) => x.name);
  const listed = names();
  const locked = path.join(k.dir, 'files', 'locked'); // the walk of the files folder fails on it
  fs.mkdirSync(locked);
  fs.chmodSync(locked, 0);
  try {
    const failed = await raw(ADMIN, 'POST', '/api/admin/backups');
    check('a backup that fails says so and is not listed', failed.status === 500 && /^The backup failed\./.test(failed.body?.error || '') && JSON.stringify(names()) === JSON.stringify(listed), { status: failed.status, body: failed.body, listed: names() });
    check('a failed backup leaves no half-made copy or files folder, and no backup is left running', leftovers().length === 0 && strayFolders().length === 0 && !B.backupRunning(), { left: leftovers(), folders: strayFolders() });
  } finally {
    fs.chmodSync(locked, 0o755);
  }
  const next = await as(ADMIN, 'POST', '/api/admin/backups');
  check('the backup after a failed one is made, whole', !!next.backup && B.verifyBackup(next.backup.name).ok && next.backup.files === filesIn(path.join(k.dir, 'files')), next.backup);
  fs.rmSync(locked, { recursive: true, force: true });
}

// 5. Restore: asked for now, applied at the next start, keeping what it replaced. The backup restored is made
//    here, with one of each way in; after it, each is taken away, and the restore must not bring any back.
const D = await import('../server/db.ts');
const { seal } = await import('../server/config.ts');
const { newApiToken } = await import('../server/auth.ts');
const { keepSub } = await import('../server/push/store.ts');
const Rt = await import('../server/routines/store.ts');
const { upsertUser } = await import('../server/auth.ts');
const leaver = upsertUser({ name: 'Hamad Leaver', email: 'hamad.leaver@example.org', roles: ['officer'], groups: [], clearance: 'internal', source: 'local' } as any);
const ids = { leaver: leaver.id, phone: D.uid('ph_'), endpoint: `https://push.example.org/${D.uid()}`, routine: D.uid('rt_'), oldToken: '', newToken: '', hook: '' as string | null, hdr: '' };
// A connector with a key in a custom header: sealed, and back as it was after a restore (#131).
ids.hdr = (await import('../server/integrations/store.ts')).saveServer({ name: 'Records gateway', url: 'https://records.example/mcp', headers: { 'X-API-Key': 'hdr-backup-R8v3' }, createdBy: ADMIN }).id;
D.run('INSERT INTO phone_devices (id, user_id, name, kind, secret_hash, created_at) VALUES (?,?,?,?,?,?)', ids.phone, ME, 'Phone', 'browser', 'not-a-real-hash', D.now());
keepSub(ME, ids.phone, { endpoint: ids.endpoint, p256dh: 'k', auth: 'a' } as any);
D.setSetting(`resident.telegram.${ME}`, { token: seal('123:made-up'), bot: { id: 1, username: 'example_bot' }, chatId: 555, connectedAt: D.now() });
ids.oldToken = newApiToken(ME, 'A program', ['api']).id;
const keptToken = newApiToken(ME, 'A program kept', ['api']).id;
D.run("INSERT INTO user_secrets (user_id, password_hash, set_at, set_by) VALUES (?, 'scrypt$1$1$1$OLD$OLD', ?, ?) ON CONFLICT(user_id) DO UPDATE SET password_hash = excluded.password_hash", ME, D.now(), ME);
Rt.insertRoutine({ id: ids.routine, name: { en: 'Weekly reminder', ar: 'تذكير أسبوعي' }, desk_id: null, owner: ADMIN, status: 'live', trigger: { type: 'webhook' }, check: [], steps: [], faces: [], source: 'user', published_by: ADMIN, published_at: D.now() } as any);
Rt.rotateHookToken(ids.routine);
// A memory note in the backup, forgotten after it.
const Mem = await import('../server/memory/store.ts');
const remembered = Mem.insertNote({ userId: ME, kind: 'fact', text: 'My car is a teal-oryx hatchback', source: 'user' } as any);
const newest = (await as(ADMIN, 'POST', '/api/admin/backups')).backup.name as string;
Mem.forgetNote(remembered.id);
await as(ME, 'PATCH', `/api/threads/${thread.threadId}`, { title: 'Renamed after the backup' });
// Taken away since the backup.
D.run('DELETE FROM api_tokens WHERE id = ?', ids.oldToken);
ids.newToken = newApiToken(ME, 'Made after the backup', ['api']).id;
D.run('UPDATE phone_devices SET revoked_at = ? WHERE id = ?', D.now(), ids.phone);
D.run('DELETE FROM push_subs WHERE endpoint = ?', ids.endpoint);
D.setSetting(`resident.telegram.${ME}`, null);
Rt.rotateHookToken(ids.routine);
ids.hook = D.get<any>('SELECT hook_token_sealed AS h FROM routines WHERE id = ?', ids.routine)?.h ?? null;
D.run("UPDATE user_secrets SET password_hash = 'scrypt$1$1$1$NEW$NEW' WHERE user_id = ?", ME);
const gone = await raw(ADMIN, 'DELETE', `/api/admin/users/${leaver.id}`);
const offNow = await raw(ADMIN, 'POST', '/api/admin/users/u_yousef/disable');
const lowered = await raw(ADMIN, 'PATCH', '/api/admin/users/u_khalid', { clearance: 'internal' });
const stopped = await raw(ADMIN, 'POST', '/api/admin/emergency', { active: true, reason: 'Checking a restore' });
check('after the backup: a person removed, one switched off, a clearance lowered, the emergency stop on', [gone, offNow, lowered, stopped].every((x) => x.status === 200), [gone.status, offNow.status, lowered.status, stopped.status]);
const asked = await as(ADMIN, 'POST', `/api/admin/backups/${newest}/restore`);
check('a restore is asked for and Sullam will restart to apply it', asked.ok === true && fs.existsSync(path.join(k.dir, 'restore-pending.json')), asked);
check('the answer says nothing here starts Sullam again, so the page waits and says what to do', asked.restartsItself === false, asked);
fs.rmSync(path.join(k.dir, 'files'), { recursive: true, force: true }); // a lost file, which the restore brings back
const child = spawnSync(process.execPath, ['--import', 'tsx', new URL(import.meta.url).pathname], { env: { ...process.env, BACKUP_CHILD: '1', SULLAM_DATA_DIR: k.dir, RESTORE_IDS: JSON.stringify(ids) }, encoding: 'utf8', timeout: 120_000 });
const m = child.stdout.match(/CHILD(.*)$/s);
const r = m ? JSON.parse(m[1]) : null;
check('at the next start the backup is in place: the later change is gone', r?.renamed === 0 && r.marker === false, r || child.stderr.slice(-600));
check('stored files come back with it', (r?.files ?? 0) > 0, r?.files);
check('what it replaced is kept as a backup of its own, and the record says so', r?.reasons.includes('before-restore') && r.restored.length === 1 && /kept as sullam-.*-before-restore\.db/.test(r.restored[0]), r);
check('an update that changes the database is preceded by a backup', r?.reasons.includes('update'), r?.reasons);
// What was taken away since the backup stays away.
check('after a restore nobody is still signed in', r?.sessions === 0, r?.sessions);
check('an API token revoked since the backup does not come back, and one made since is gone; one still there works on', !!r && !r.tokens.includes(ids.oldToken) && !r.tokens.includes(ids.newToken) && r.tokens.includes(keptToken), r?.tokens);
check('a phone taken away since the backup stays taken away, with its notifications', !!r?.phone && r.subs === 0, { phone: r?.phone, subs: r?.subs });
check('a Telegram link ended since the backup stays ended', r?.telegram === null, r?.telegram);
check('a connector’s custom header comes back with the backup, still sealed', r?.headers?.['X-API-Key'] === 'hdr-backup-R8v3' && /^v1:/.test(r?.headersStored || '') && !String(r?.headersStored).includes('hdr-backup'), { headers: r?.headers, stored: r?.headersStored });
check('a workflow web address changed since the backup keeps its new secret', !!ids.hook && r?.hook === ids.hook, r?.hook);
check('a password changed since the backup: the new one stays, the old one does not come back', r?.password === 'scrypt$1$1$1$NEW$NEW', r?.password);
check('a person removed since the backup stays removed, with nothing to sign in with', r?.leaver?.source === 'removed' && r.leaver.roles_json === '[]', r?.leaver);
check('a person switched off since the backup stays switched off', !!r?.yousef, r?.yousef);
check('an emergency stop that was on stays on', r?.stop === true, r?.stop);
check('a memory note forgotten since the backup stays forgotten, and the record says so', r?.forgottenLeft === 0 && r.forgottenMarks >= 1 && /Still forgotten: 1 memory note\./.test(r.summary), { left: r?.forgottenLeft, marks: r?.forgottenMarks, summary: r?.summary });
// The record says what was rolled back and undone; every administrator is told.
const rb = r?.data?.rolledBack;
check('the record counts the entries rolled back and names the replaced record\'s last entry', rb?.count > 0 && rb.head?.seq > 0 && /^[0-9a-f]{16,}$/.test(rb.head?.hash || '') && !!rb.entries?.some((e: any) => e.action === 'identity.user.removed') && /rolled back/.test(r.summary), { rb: rb && { ...rb, entries: rb.entries.length }, summary: r?.summary });
check('the record lists a clearance the restore set back, and the people kept away', r?.khalid === 'confidential' && !!r.data?.undone?.some((u: any) => u.id === 'u_khalid' && /clearance back to confidential/.test(u.what.join(' '))) && /Still removed: Hamad Leaver\./.test(r.summary) && /Undone by the restore: [^;]*Khalid/.test(r.summary), { khalid: r?.khalid, summary: r?.summary });
check('every administrator is told the restore was applied', !!r && r.told.includes(ADMIN), r?.told);
check('making backups after a restore keeps the newest two "before restore" copies and any young one; only old ones go', !!r && r.names.young.every((n: string) => r.kept.includes(n)) && r.names.old.every((n: string) => !r.kept.includes(n)) && r.kept.length === 4, { kept: r?.kept, names: r?.names });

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
