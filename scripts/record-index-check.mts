// Indexes behind a record page and a record list (server/boot.ts 329_record_page_indexes, issues 24 and 575).
// Opening a record read its ledger entries by subject with a scan of the whole ledger; its approvals and
// questions were found by step with a scan; a record list sorted every row of the list to show the newest 50.
// The query plans now use an index, and a record opens quickly with 300,000 ledger entries. The work that mentions
// a record is found in the jobs' text index, not by reading every job, so it stays quick with 50,000 jobs. Offline.
// Usage: node --import tsx scripts/record-index-check.mts
import { bootKit } from './kit.mts';

const k = await bootKit();
const { db, run } = await import('../server/db.ts');
const { listRecords } = await import('../server/records.ts');
const { getUserById } = await import('../server/auth.ts');

const plan = (sql: string, ...args: any[]) => (db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...args) as any[]).map((r) => r.detail).join(' | ');

const subject = plan('SELECT job_id, MAX(at) AS at FROM ledger WHERE subject = ? AND job_id IS NOT NULL GROUP BY job_id', 'app_0408');
k.check('a record’s ledger entries are read by an index on subject', /ledger_subject/.test(subject) && !/SCAN ledger\b(?! USING)/.test(subject), subject);
const newest = plan('SELECT * FROM records WHERE module = ? AND entity = ? ORDER BY updated_at DESC, id DESC LIMIT 50', 'licensing', 'application');
k.check('a list read newest first walks an index, without sorting the whole list', /records_list_updated/.test(newest) && !/TEMP B-TREE/.test(newest), newest);
const created = plan('SELECT * FROM records WHERE module = ? AND entity = ? ORDER BY created_at DESC, id DESC LIMIT 50', 'licensing', 'application');
k.check('…and so does one read by when records were made', /records_list_created/.test(created) && !/TEMP B-TREE/.test(created), created);
const steps = [plan("SELECT * FROM approvals WHERE step_id = ?", 's1'), plan("SELECT * FROM questions WHERE step_id = ?", 's1')];
k.check('approvals and questions are found by their step with an index', /approvals_step/.test(steps[0]) && /questions_step/.test(steps[1]), steps);

// Work that mentions a record (issue 24): found in the jobs' text index, by its id or its title, case aside, and
// forgotten when the job's text is trimmed or the job is deleted. Not a scan of every job.
const store: any = await import('../server/agent/store.ts');
const { migrate } = await import('../server/db.ts');
const hasIndex = () => !!db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'job_text_data'").get();
const linked = async () => ((await k.raw('u_khalid', 'GET', '/api/records/app_0408')).body?.jobs || []) as any[];
{
  const j1 = store.insertJob({ user_id: 'u_khalid', title: 'Renewal letter', prompt: 'Draft the renewal letter for tl-2026-0408 and attach the site plan, file WKVBQ.', origin: 'chat', rung: 'draft' });
  const j2 = store.insertJob({ user_id: 'u_khalid', title: 'Check fees', prompt: 'Look at record app_0408 and tell me if the fee is right, file QZXJV.', origin: 'chat', rung: 'draft' });
  const j3 = store.insertJob({ user_id: 'u_khalid', title: 'Other work', prompt: 'Draft the renewal letter for TL-2026-0499.', origin: 'chat', rung: 'draft' });
  let got = await linked();
  const via = (id: string) => got.find((x) => x.id === id)?.via;
  k.check('work that names the record by its reference, in any case, is linked to it', via(j1.id) === 'mention', got.map((x) => [x.id, x.via]));
  k.check('…and so is work that names it by its id', via(j2.id) === 'mention');
  k.check('…but not work about another record', !via(j3.id));
  run('UPDATE jobs SET prompt = ? WHERE id = ?', 'Draft the renewal letter.', j1.id);
  run('DELETE FROM jobs WHERE id = ?', j2.id);
  got = await linked();
  k.check('once a job’s text no longer names it, or the job is deleted, it is not linked', !via(j1.id) && !via(j2.id), got.map((x) => x.id));
  const left = (tri: string) => (db.prepare('SELECT count(*) AS n FROM job_text_data WHERE instr(block, CAST(? AS BLOB)) > 0').get(tri) as any).n;
  k.check('…and the trimmed and the deleted text leave nothing of themselves in the index', hasIndex() && left('wkv') === 0 && left('qzx') === 0, { trimmed: hasIndex() && left('wkv'), deleted: hasIndex() && left('qzx') });
  const found = typeof store.jobsMentioning === 'function' ? store.jobsMentioning(['TL-2026-0499'], 5) : null;
  k.check('the lookup reads the text index, with no scan of the jobs', found?.includes(j3.id) && !/SCAN j\b|SCAN jobs/.test(plan('SELECT j.id FROM job_text t JOIN job_text_rows r ON r.n = t.rowid JOIN jobs j ON j.id = r.job_id WHERE job_text MATCH ? ORDER BY j.created_at DESC LIMIT ?', '"x"', 5)), found);
  // Work done before the index existed is indexed when it is made.
  run('DROP TRIGGER IF EXISTS job_text_add');
  run('DROP TRIGGER IF EXISTS job_text_change');
  run('DROP TRIGGER IF EXISTS job_text_drop');
  run('DROP TABLE IF EXISTS job_text');
  run('DROP TABLE IF EXISTS job_text_rows');
  run("DELETE FROM _migrations WHERE id = '332_job_text_index'");
  const old = store.insertJob({ user_id: 'u_khalid', title: 'From before', prompt: 'Summarise TL-2026-0408 for the committee.', origin: 'chat', rung: 'draft' });
  migrate();
  got = await linked();
  k.check('work from before the index is found once it is made', via(old.id) === 'mention', got.map((x) => x.id));
}

// A long-lived installation: 300,000 ledger entries about other things, 50,000 applications, 50,000 jobs.
run('BEGIN');
const put = db.prepare("INSERT INTO ledger (at, actor, actor_type, action, subject, job_id, summary, data_json, prev_hash, hash) VALUES (?, 'u_khalid', 'user', 'record.updated', ?, ?, 'x', '{}', 'h', 'h')");
for (let i = 0; i < 300_000; i++) put.run('2025-06-01T00:00:00Z', `rec_old_${i % 40_000}`, i % 7 ? null : `job_old_${i}`);
const rec = db.prepare("INSERT INTO records (id, module, entity, title, status, data_json, classification, version, created_at, updated_at) VALUES (?, 'licensing', 'application', ?, 'approved', '{}', 'confidential', 1, ?, ?)");
for (let i = 0; i < 50_000; i++) rec.run(`vol_${i}`, `TL-2025-${String(i).padStart(5, '0')}`, '2025-01-01T00:00:00Z', `2025-0${1 + (i % 9)}-01T00:00:00Z`);
const job = db.prepare("INSERT INTO jobs (id, user_id, title, prompt, origin, status, rung, created_at) VALUES (?, 'u_khalid', ?, ?, 'chat', 'done', 'draft', ?)");
for (let i = 0; i < 50_000; i++)
  job.run(`job_vol_${i}`, `Review TL-2025-${String(i % 50_000).padStart(5, '0')}`, `Please review application TL-2025-${String(i).padStart(5, '0')} for ${['Cedar Bakery', 'Al Noor Pharmacy', 'Palm Garage', 'Dune Cafe'][i % 4]}: check the lease, the civil defence certificate and the fee, then draft a short note for the head of section with anything missing.`, `2025-0${1 + (i % 9)}-01T00:00:00Z`);
run('COMMIT');
run('ANALYZE');

const median = async (f: () => Promise<unknown> | unknown) => {
  const ms: number[] = [];
  for (let i = 0; i < 7; i++) {
    const t0 = performance.now();
    await f();
    ms.push(performance.now() - t0);
  }
  return ms.sort((a, b) => a - b)[3];
};
const page = await k.raw('u_khalid', 'GET', '/api/records/app_0408');
k.check('the record page answers', page.status === 200 && page.body?.record?.id === 'app_0408', page.status);
const open = await median(() => k.raw('u_khalid', 'GET', '/api/records/app_0408'));
const khalid = getUserById('u_khalid')!;
const list = await median(() => listRecords(khalid, { module: 'licensing', entity: 'application', limit: 51 }));
console.log(`  300,000 ledger entries, 50,000 applications and 50,000 jobs: a record opens in ${open.toFixed(1)} ms, the newest 50 list in ${list.toFixed(1)} ms (median of 7)`);
k.check('a record opens in under 10 ms with 300,000 ledger entries and 50,000 jobs', open < 10, open);
k.check('the newest 50 of 50,000 list in under 5 ms', list < 5, list);

k.done('record-index-check');
