// An update on a database an earlier release wrote (#554). Every other check starts from an empty data folder;
// this one starts the current code on a copy of each folder in scripts/fixtures/upgrade (a release with the
// sample pack, used a little: see scripts/upgrade-fixture.mts). The migrations it has not had must all run,
// nothing it held may go missing, what it held must still open, the activity record must still check out, and
// a backup must be made before the update. A migration that fails on rows a fresh install does not have fails
// here, where it would fail for an administrator at the update.
//   node --import tsx scripts/upgrade-check.mts [0.9.2]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { DatabaseSync } from 'node:sqlite';
import { bootKit } from './kit.mts';
import { sweep } from './upgrade-paths.mts';

const ROOT = path.resolve(import.meta.dirname, '..');
const FIXTURES = path.join(ROOT, 'scripts/fixtures/upgrade');
const versions = fs.readdirSync(FIXTURES).filter((v) => /^\d+\.\d+\.\d+$/.test(v)).sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
// One release per run: the server's modules are loaded once per process. The newest by default.
const version = process.argv[2] || versions[versions.length - 1];
if (!versions.includes(version)) {
  console.error(`No fixture for ${version} in scripts/fixtures/upgrade (there are: ${versions.join(', ') || 'none'}).`);
  process.exit(2);
}

const from = path.join(FIXTURES, version);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), `sullam-upgrade-${version}-`));
fs.writeFileSync(path.join(dir, 'sullam.db'), zlib.gunzipSync(fs.readFileSync(path.join(from, 'sullam.db.gz'))));
for (const f of fs.readdirSync(from)) if (f.startsWith('.')) fs.copyFileSync(path.join(from, f), path.join(dir, f)), fs.chmodSync(path.join(dir, f), 0o600);
if (fs.existsSync(path.join(from, 'files'))) fs.cpSync(path.join(from, 'files'), path.join(dir, 'files'), { recursive: true });

// What the release left, read before the current code opens it.
const TABLES = ['users', 'records', 'jobs', 'approvals', 'ledger', 'kb_documents', 'threads', 'messages', 'routines', 'routine_runs', 'desk_reviews', 'desk_lessons', 'connections', 'aliases', 'notifications'];
const count = (db: DatabaseSync) => Object.fromEntries(TABLES.map((t) => [t, Number((db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get() as any).n)]));
const old = new DatabaseSync(path.join(dir, 'sullam.db'));
// The folders the release had, made placeholders when the fixture was made, become this computer's.
sweep(old, [['@DATA@', dir], ['@RELEASE@', ROOT]]);
const before = count(old);
const hadIds = (old.prepare('SELECT id FROM _migrations ORDER BY rowid').all() as any[]).map((r) => r.id);
const answered = old.prepare("SELECT id, job_id, decided_by, decided_at FROM approvals WHERE status = 'approved'").get() as any;
const kept = old.prepare("SELECT id FROM records WHERE data_json LIKE '%INQ-UPG-0001%'").get() as any;
const filed = old.prepare("SELECT id FROM kb_documents WHERE title LIKE '%market-hours%' OR path LIKE '%market-hours%'").get() as any;
old.close();

const k = await bootKit({ env: { SULLAM_DATA_DIR: dir } });
const { check, as, raw } = k;
const { all, pendingMigrations } = await import('../server/db.ts');

console.log(`Sullam ${version} → this checkout (${hadIds.length} migrations recorded in ${version})`);
const nowIds = all<any>('SELECT id FROM _migrations ORDER BY rowid').map((r) => r.id);
const added = nowIds.slice(hadIds.length);
check(`every migration this code has, ${version} lacked, ran: none is left (${added.length} ran)`, pendingMigrations() === 0 && added.length > 0, { left: pendingMigrations(), ran: added.length });
check('… after the ones it had, which stay recorded as they were, each once', JSON.stringify(nowIds.slice(0, hadIds.length)) === JSON.stringify(hadIds) && new Set(nowIds).size === nowIds.length);

const after = count((await import('../server/db.ts')).db as any);
const lost = TABLES.filter((t) => after[t] < before[t]).map((t) => `${t}: ${before[t]} → ${after[t]}`);
check(`nothing it held is gone (${TABLES.length} tables, ${Object.values(before).reduce((a, b) => a + b, 0)} rows)`, !lost.length, lost);

const rec = kept && (await raw('u_noura', 'GET', `/api/records/${kept.id}`));
check('a record made in that version opens for the person who made it', rec?.status === 200 && JSON.stringify(rec.body).includes('INQ-UPG-0001'), { status: rec?.status, kept: !!kept });
const job = answered && (await raw('u_noura', 'GET', `/api/jobs/${answered.job_id}`));
const ap = job?.body?.approvals?.find((a: any) => a.id === answered.id);
check('work from that version opens for its owner, and an approval answered then keeps its answer and who gave it', job?.status === 200 && ap?.status === 'approved' && ap?.decided_by === answered.decided_by && ap?.decided_at === answered.decided_at, { status: job?.status, ap, answered });
const lib = await as('u_noura', 'GET', '/api/library/documents');
const docs = lib.documents || lib.docs || lib;
check('a document filed in the Library is still listed', !!filed && Array.isArray(docs) && docs.some((d: any) => d.id === filed.id), { filed: !!filed, listed: Array.isArray(docs) ? docs.length : typeof docs });
const file = filed && (await raw('u_noura', 'GET', `/api/library/file/${filed.id}`));
check('… and its file opens, as it was filed', file?.status === 200 && /7 am to 1 pm/.test(file.text), { status: file?.status, text: file?.text?.slice(0, 120) });

const chain = await as('u_aisha', 'GET', '/api/ledger/verify?full=1');
check('the activity record, written by both versions, checks out from its first entry', chain.ok === true && chain.checked >= before.ledger, chain);
const backups = fs.existsSync(path.join(dir, 'backups')) ? fs.readdirSync(path.join(dir, 'backups')) : [];
check('a backup was made before the update changed anything', backups.some((f) => /-update\.db$/.test(f)), backups);

k.done(`upgrade-check (${version})`);
