// Indexes behind a record page and a record list (server/boot.ts 329_record_page_indexes, issues 24 and 575).
// Opening a record read its ledger entries by subject with a scan of the whole ledger; its approvals and
// questions were found by step with a scan; a record list sorted every row of the list to show the newest 50.
// The query plans now use an index, and a record opens quickly with 300,000 ledger entries. Offline.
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

// A long-lived installation: 300,000 ledger entries about other things, 50,000 applications.
run('BEGIN');
const put = db.prepare("INSERT INTO ledger (at, actor, actor_type, action, subject, job_id, summary, data_json, prev_hash, hash) VALUES (?, 'u_khalid', 'user', 'record.updated', ?, ?, 'x', '{}', 'h', 'h')");
for (let i = 0; i < 300_000; i++) put.run('2025-06-01T00:00:00Z', `rec_old_${i % 40_000}`, i % 7 ? null : `job_old_${i}`);
const rec = db.prepare("INSERT INTO records (id, module, entity, title, status, data_json, classification, version, created_at, updated_at) VALUES (?, 'licensing', 'application', ?, 'approved', '{}', 'confidential', 1, ?, ?)");
for (let i = 0; i < 50_000; i++) rec.run(`vol_${i}`, `TL-2025-${String(i).padStart(5, '0')}`, '2025-01-01T00:00:00Z', `2025-0${1 + (i % 9)}-01T00:00:00Z`);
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
console.log(`  300,000 ledger entries and 50,000 applications: a record opens in ${open.toFixed(1)} ms, the newest 50 list in ${list.toFixed(1)} ms (median of 7)`);
k.check('a record opens in under 10 ms with 300,000 ledger entries', open < 10, open);
k.check('the newest 50 of 50,000 list in under 5 ms', list < 5, list);

k.done('record-index-check');
