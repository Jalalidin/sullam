// Makes the data folder that upgrade-check.mts starts the current code on (#554): a released version of
// Sullam, with the sample pack, used a little, so the tables that migrations change hold rows. Run it at each
// release, from a checkout of that release, and keep the newest two in scripts/fixtures/upgrade.
//   git worktree add --detach ../sullam-0.9.2 <the release commit> && (cd ../sullam-0.9.2 && npm ci --ignore-scripts)
//   node --import tsx scripts/upgrade-fixture.mts ../sullam-0.9.2 0.9.2
// It boots that checkout's own code (its scripts/kit.mts), with a scratch data folder, and writes
// scripts/fixtures/upgrade/<version>/: the database, compacted and gzipped, and the folder's secrets key. Every person,
// record and document in it comes from the sample pack, or is made up here.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { holds, sweep } from './upgrade-paths.mts';

const [from, version] = process.argv.slice(2);
if (!from || !version || !/^\d+\.\d+\.\d+$/.test(version)) {
  console.error('Usage: node --import tsx scripts/upgrade-fixture.mts <checkout of the release> <its version, e.g. 0.9.2>');
  process.exit(2);
}
const ROOT = path.resolve(import.meta.dirname, '..');
const release = path.resolve(from);
const said = JSON.parse(fs.readFileSync(path.join(release, 'package.json'), 'utf8')).version;
if (said !== version) {
  console.error(`${release} is Sullam ${said}, not ${version}.`);
  process.exit(2);
}
const out = path.join(ROOT, 'scripts/fixtures/upgrade', version);
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'sullam-upgrade-fixture-'));

// The release's own code, in a child process of its own, so nothing of the current code is loaded with it.
const use = `
const { bootKit } = await import(${JSON.stringify(path.join(release, 'scripts/kit.mts'))});
const k = await bootKit({ env: { SULLAM_DATA_DIR: ${JSON.stringify(data)} } });
const { createRecord } = await import(${JSON.stringify(path.join(release, 'server/records.ts'))});
const { get } = await import(${JSON.stringify(path.join(release, 'server/db.ts'))});
const S = await import(${JSON.stringify(path.join(release, 'server/agent/store.ts'))});
const { run } = await import(${JSON.stringify(path.join(release, 'server/db.ts'))});
// A finished chat, and work left waiting on a person's approval next to one they answered.
await k.chat('u_noura', 'Do home-based bakeries need a licence?');
const job = S.insertJob({ user_id: 'u_noura', title: 'Update the stall permit enquiry', prompt: 'Mark the stall permit enquiry as answered', origin: 'chat', rung: 'suggest', status: 'waiting' });
for (const [n, status] of [[1, 'pending'], [2, 'approved']]) {
  const step = S.insertStep({ jobId: job.id, kind: 'tool', title: 'Update the enquiry', tool: 'update_record', args: { ref: 'INQ-UPG-000' + n, status: 'answered' }, status: 'waiting' });
  const ap = S.insertApproval({ job_id: job.id, step_id: step.id, tool: 'update_record', args: { ref: 'INQ-UPG-000' + n, status: 'answered' }, preview: 'Set the status to answered', risk: 'write', reason: 'At Suggest a person approves changes.', assignee: 'u_noura', desk_id: null, draft: null });
  if (status !== 'pending') run("UPDATE approvals SET status = ?, decided_by = 'u_noura', decided_at = ? WHERE id = ?", status, new Date().toISOString(), ap.id);
}
// A record a person made, and a Library document they filed.
createRecord({ module: 'inquiries', entity: 'inquiry', data: { ref: 'INQ-UPG-0001', subject: 'Opening hours of the weekend market' }, classification: 'internal' }, { by: 'u_noura', silent: true });
const f = new FormData();
f.set('file', new File(['Weekend market opening hours: 7 am to 1 pm, Fridays and Saturdays.'], 'market-hours.txt', { type: 'text/plain' }));
f.set('classification', 'internal');
const up = await k.app.fetch(new Request('http://x/api/library/upload', { method: 'POST', headers: { cookie: await k.login('u_noura') }, body: f }));
if (up.status !== 200) throw new Error('upload: ' + up.status + ' ' + (await up.text()));
await new Promise((r) => setTimeout(r, 1500));
console.log('made', JSON.stringify(get('SELECT (SELECT COUNT(*) FROM jobs) jobs, (SELECT COUNT(*) FROM approvals) approvals, (SELECT COUNT(*) FROM ledger) ledger, (SELECT COUNT(*) FROM records) records, (SELECT COUNT(*) FROM _migrations) migrations')));
process.exit(0);
`;
const step = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sullam-upgrade-step-')), 'use.mts');
fs.writeFileSync(step, use);
const r = spawnSync(process.execPath, ['--import', 'tsx', step], { cwd: release, encoding: 'utf8', env: { ...process.env, SULLAM_DEMO_FAST: '1' }, maxBuffer: 64 * 1024 * 1024 });
const made = (r.stdout || '').split('\n').find((l) => l.startsWith('made '));
if (r.status !== 0 || !made) {
  console.error(`Sullam ${version} did not finish:\n${(r.stderr || '').slice(-3000)}\n${(r.stdout || '').slice(-1500)}`);
  process.exit(1);
}

// One file, without the write-ahead log, as small as it goes; the key opens what the database keeps sealed.
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });
const { DatabaseSync } = await import('node:sqlite');
const db = new DatabaseSync(path.join(data, 'sullam.db'));
db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
// Where this computer kept the data folder and the release goes in as a placeholder, so the fixture holds no
// path of the machine that made it; upgrade-check puts its own folders back. The activity record is left as it
// is (a change would break its chain), so it must hold no such path.
const real = (p: string) => fs.realpathSync(p);
const places = [...new Set([data, real(data)])].map((p) => [p, '@DATA@']).concat([...new Set([release, real(release)])].map((p) => [p, '@RELEASE@']));
const swept = sweep(db, places);
const leftover = places.flatMap(([p]) => holds(db, p).map((w) => `${p} in ${w}`));
if (leftover.length) {
  console.error(`The database still holds a path of this computer: ${leftover.join('; ')}. The activity record cannot change; make the fixture again with the release and the data folder named in its entries somewhere neutral.`);
  process.exit(1);
}
const plain = path.join(data, 'fixture.db');
db.exec(`VACUUM INTO '${plain.replace(/'/g, "''")}'`);
db.close();
const zlib = await import('node:zlib');
fs.writeFileSync(path.join(out, 'sullam.db.gz'), zlib.gzipSync(fs.readFileSync(plain), { level: 9 }));
const keys = fs.readdirSync(data).filter((f) => /key|secret/i.test(f) && fs.statSync(path.join(data, f)).isFile());
for (const f of keys) fs.copyFileSync(path.join(data, f), path.join(out, f));
// The files people added (the Library upload), which the database names.
if (fs.existsSync(path.join(data, 'files'))) fs.cpSync(path.join(data, 'files'), path.join(out, 'files'), { recursive: true });
fs.writeFileSync(path.join(out, 'README.md'), `Sullam ${version} with the sample pack, used a little (${made.slice(5)}). Made by scripts/upgrade-fixture.mts; started on by scripts/upgrade-check.mts. Every person, record and document is from the sample pack or made up. Where the data folder and the release were on the computer that made it is written @DATA@ and @RELEASE@; .secret.key opens only what this fixture keeps sealed.\n`);
fs.rmSync(data, { recursive: true, force: true });
fs.rmSync(path.dirname(step), { recursive: true, force: true });
const size = (fs.readdirSync(out, { recursive: true }) as string[]).reduce((n, f) => n + (fs.statSync(path.join(out, f)).isFile() ? fs.statSync(path.join(out, f)).size : 0), 0);
console.log(`scripts/fixtures/upgrade/${version}: ${made.slice(5)}; ${swept} values made placeholders; ${keys.length ? keys.join(', ') + ', ' : ''}the database and the files, ${(size / 1e6).toFixed(1)} MB.`);
