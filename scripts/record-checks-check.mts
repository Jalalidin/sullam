// A changed record re-runs the watches that read its list, and a watch about one record reads that record
// rather than the whole list (issue 393). Quiet reasons are written for the rows a screen keeps, and the
// count is every row. "Run every watch now", and switching Proactive Sullam back on, queue the watches and
// answer before they run. The round at start still runs inside boot. Offline; no model.
// Usage: node --import tsx scripts/record-checks-check.mts
process.env.SULLAM_PROACTIVE_GAP_MS = '0';
import { bootKit } from './kit.mts';

const k = await bootKit();
const { publish } = await import('../server/events.ts');
const { createRecord, updateRecord } = await import('../server/records.ts');
const { run } = await import('../server/db.ts');
const { getCheck, listFindings } = await import('../server/proactive/store.ts');
const checks = await import('../server/proactive/checks.ts');
const { runCheck } = await import('../server/proactive/engine.ts');

const today = '2026-12-16';
const quietly = { by: 'system', byType: 'system' as const, silent: true };
const reads = () => (typeof checks.fullListReads === 'function' ? checks.fullListReads() : -1);
const short = (ref: string) => ref.replace(/^[A-Z]+-\d{4}-/, '');
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

const app = (ref: string, extra: Record<string, any> = {}) => ({
  ref,
  kind: 'new',
  business_name: 'Quiet Bakery',
  business_name_ar: 'مخبز هادئ',
  activity: 'cafe',
  applicant_name: 'Scope Test',
  submitted_at: today,
  status: 'new',
  has_site_plan: false,
  ...extra,
});

// Let the opening round, and the runs a drafted letter causes, finish before this check changes anything.
const stamp = () => getCheck('missing-site-plan')?.last_run_at || '';
for (let quiet = 0, last = stamp(), end = Date.now() + 30_000; quiet < 1500 && Date.now() < end; ) {
  await wait(300);
  const now = stamp();
  quiet = now === last ? quiet + 300 : 0;
  last = now;
}

run('BEGIN');
for (let i = 0; i < 65; i++) createRecord({ module: 'licensing', entity: 'application', data: app(`QT-2026-${String(i).padStart(4, '0')}`) }, quietly);
const one = createRecord({ module: 'licensing', entity: 'application', data: app('SC-2026-0001', { business_name: 'Scope One' }) }, quietly);
const two = createRecord({ module: 'licensing', entity: 'application', data: app('SC-2026-0002', { business_name: 'Scope Two' }) }, quietly);
const marks: string[] = [];
for (let i = 1; i <= 12; i++) {
  const ref = `QA-2026-MARK${String(i).padStart(2, '0')}`;
  marks.push(short(ref));
  createRecord(
    { module: 'inquiries', entity: 'inquiry', data: { ref, citizen_name: 'Scope', subject: `food truck ${ref}`, question: 'food truck fees', language: 'en', status: 'new', channel: 'portal', category: 'licensing' } },
    quietly,
  );
}
run('COMMIT');

const site = getCheck('missing-site-plan')!.def;
const limit = getCheck('decision-limit')!.def;
const arrivals = getCheck('new-inquiries')!.def;

// 1. A watch about one record, asked about one record, does not read the list.
const beforeReads = reads();
const scoped = checks.evaluate(site, today, { records: [one.id] });
k.check(
  'a watch about one record reads that record and still raises it',
  scoped.looked === 1 && scoped.found.some((f) => f.recordId === one.id),
  { looked: scoped.looked, found: scoped.found.length },
);
k.check('…and it does not read the whole list to do it', beforeReads >= 0 && reads() === beforeReads, { before: beforeReads, after: reads() });

// 2. A watch about the whole list still reads the list, even when the change names one record.
const listed = reads();
const whole = checks.evaluate(limit, today, { records: [one.id] });
k.check('a watch about the whole list still reads every record', reads() > listed && whole.looked > 60, { looked: whole.looked, reads: reads() - listed });

// 3. Quiet reasons: the screen keeps 60, the count is every row.
k.check(
  'quiet reasons are written for the rows a screen keeps, and the count is every row',
  whole.quiet.length === 60 && (whole.quietCount || 0) > whole.quiet.length,
  { reasons: whole.quiet.length, count: whole.quietCount },
);

// 4. A group finding names the rows on its card, not every match.
const group = checks.evaluate(arrivals, today);
const card = group.found[0];
const labels = (card?.evidence || []).map((e) => e.label.en).join(' ');
const extra = marks.find((m) => !labels.includes(m));
k.check(
  'a group finding names only the rows its card shows',
  !!card && card.evidence.length <= 8 && !!extra && !card.why.en.includes(extra) && !card.why.ar.includes(extra) && /and \d+ more/.test(card.why.en) && /غيرها/.test(card.why.ar),
  { evidence: card?.evidence.length, extra, why: card?.why.en },
);

// 5. Storing a run for one record clears that record and leaves the other.
runCheck('missing-site-plan');
const open = () => listFindings("check_id = ? AND status = 'open'", 'missing-site-plan');
k.check('both new applications are raised', open().some((f) => f.record_id === one.id) && open().some((f) => f.record_id === two.id));
updateRecord(one.id, { has_site_plan: true }, quietly);
const ran = runCheck('missing-site-plan', { records: [one.id] });
const still = open();
k.check('running that one record clears it and leaves the other', !still.some((f) => f.record_id === one.id) && still.some((f) => f.record_id === two.id), { left: still.filter((f) => f.record_id === one.id || f.record_id === two.id).map((f) => f.record_id) });
k.check('…and the run says it looked at one record', ran.result?.looked === 1 && getCheck('missing-site-plan')?.last?.looked === 1, { looked: ran.result?.looked, last: getCheck('missing-site-plan')?.last?.looked });

// 6. The same path from a real change, not only a direct call. A flush already waiting would read the whole
// list and hide this, so let the queue go quiet first.
for (let quiet = 0, last = stamp(), end = Date.now() + 20_000; quiet < 3000 && Date.now() < end; ) {
  await wait(300);
  const now = stamp();
  quiet = now === last ? quiet + 300 : 0;
  last = now;
}
const at = stamp();
publish('records', 'licensing.application.updated', { record: two, by: 'u_aisha' });
await k.until(async () => stamp(), (t) => t !== at && !!t, 'the site-plan watch to run after the change').catch(() => null);
k.check('a changed application re-runs that watch on that record alone', stamp() !== at && getCheck('missing-site-plan')?.last?.looked === 1, { at, now: stamp(), looked: getCheck('missing-site-plan')?.last?.looked });

// 7. "Run every watch now" and switching back on answer with the watches still queued.
const all = await k.raw('u_aisha', 'POST', '/api/proactive/checks/run', {});
k.check(
  'Run every watch now answers before the watches run',
  all.status === 200 && all.body?.queued === true && all.body?.pending === all.body?.checks && all.body.checks > 1,
  { status: all.status, body: all.body && { queued: all.body.queued, pending: all.body.pending, checks: all.body.checks, runs: all.body.runs?.length } },
);
const boot = await import('node:fs').then((fs) => fs.readFileSync(new URL('../server/proactive/index.ts', import.meta.url), 'utf8'));
k.check('the round at start still runs before the server listens', /runAll\(\)/.test(boot));

await k.raw('u_aisha', 'PATCH', '/api/proactive/settings', { mode: 'off' });
const back = await k.raw('u_aisha', 'PATCH', '/api/proactive/settings', { mode: 'autonomous' });
k.check('turning Proactive Sullam back on queues the watches instead of running them in the request', back.status === 200 && back.body?.rerun === 'queued' && back.body?.initiative?.mode === 'autonomous', { status: back.status, rerun: back.body?.rerun, mode: back.body?.initiative?.mode });

k.done('record-checks-check');
