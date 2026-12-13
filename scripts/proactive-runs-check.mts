// When proactive checks run after a change (server/proactive/engine.ts, issue 393). A change re-runs only the
// checks that read the changed list, not every check; a note on a record counts for that record's list; changes
// close together cost one run of each check, spaced by the gap (SULLAM_PROACTIVE_GAP_MS, 4 s here); and the
// runs queue one check at a time with a turn of the event loop between them. Offline; no model.
// Usage: node --import tsx scripts/proactive-runs-check.mts
process.env.SULLAM_PROACTIVE_GAP_MS = '4000';
import { bootKit } from './kit.mts';

const k = await bootKit();
const { publish } = await import('../server/events.ts');
const { listChecks, getCheck } = await import('../server/proactive/store.ts');
const { queueChecks } = await import('../server/proactive/engine.ts');
const { listRecords } = await import('../server/records.ts');
const { shortDate } = await import('../server/proactive/dates.ts');

const on = listChecks().filter((c) => c.enabled);
const of = (list: string) => on.filter((c) => c.def.entity === list).map((c) => c.id);
const inquiries = of('inquiries.inquiry');
const licensing = of('licensing.application');
k.check('the demo has checks on inquiries and on applications', inquiries.length > 0 && licensing.length > 1, { inquiries, licensing });
const runs = () => Object.fromEntries(on.map((c) => [c.id, getCheck(c.id)?.last_run_at || '']));
const ranSince = (before: Record<string, string>, ids: string[]) => ids.filter((id) => (getCheck(id)?.last_run_at || '') !== before[id]);
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
// The first round at start drafts letters and notes, which are changes too: let those runs finish first.
for (let quiet = 0, last = JSON.stringify(runs()), end = Date.now() + 30_000; quiet < 5000 && Date.now() < end; ) {
  await wait(500);
  const now = JSON.stringify(runs());
  quiet = now === last ? quiet + 500 : 0;
  last = now;
}
const t0 = runs();

// 1. An inquiry changes: the inquiry checks run, the application checks do not.
const inq = listRecords(null, { module: 'inquiries', entity: 'inquiry', limit: 1 })[0];
publish('records', 'inquiries.inquiry.updated', { record: inq, by: 'u_aisha' });
await k.until(async () => ranSince(t0, inquiries), (r) => r.length === inquiries.length, 'the inquiry checks to run').catch(() => null);
await wait(300);
k.check('a changed inquiry re-runs the checks that read inquiries', ranSince(t0, inquiries).length === inquiries.length, ranSince(t0, inquiries));
k.check('…and none of the checks that read applications', ranSince(t0, licensing).length === 0, ranSince(t0, licensing));

// 2. A second change straight after waits for the gap, then runs once.
const t1 = runs();
const at1 = Date.now();
publish('records', 'inquiries.inquiry.updated', { record: inq, by: 'u_aisha' });
publish('records', 'inquiries.inquiry.updated', { record: inq, by: 'u_aisha' });
await wait(2600);
const early = Date.now() - at1 < 3600 ? ranSince(t1, inquiries) : null;
k.check('changes within the gap do not run the check again at once', early !== null && early.length === 0, { early, after: Date.now() - at1 });
await k.until(async () => ranSince(t1, inquiries), (r) => r.length === inquiries.length, 'the inquiry checks to run after the gap').catch(() => null);
k.check('…they run once the gap has passed', ranSince(t1, inquiries).length === inquiries.length, ranSince(t1, inquiries));

// 3. A note on an application is a change to the applications list.
const t2 = runs();
const app = listRecords(null, { module: 'licensing', entity: 'application', limit: 1 })[0];
publish('records', 'record.note', { recordId: app.id, note: { id: 'n_check', by: 'u_aisha', at: new Date().toISOString() } });
await k.until(async () => ranSince(t2, licensing), (r) => r.length === licensing.length, 'the application checks to run').catch(() => null);
k.check('a note on an application re-runs the application checks', ranSince(t2, licensing).length === licensing.length, ranSince(t2, licensing));
k.check('…and not the inquiry checks', ranSince(t2, inquiries).length === 0, ranSince(t2, inquiries));

// 4. Queued runs give way between checks: a timer set as the queue starts fires before the queue is done.
const t3 = runs();
let turn = -1;
queueChecks(on.map((c) => c.id));
setImmediate(() => (turn = ranSince(t3, on.map((c) => c.id)).length));
await k.until(async () => ranSince(t3, on.map((c) => c.id)), (r) => r.length === on.length, 'the queued checks to run').catch(() => null);
k.check('the queue runs every check', ranSince(t3, on.map((c) => c.id)).length === on.length, ranSince(t3, on.map((c) => c.id)));
k.check('…one at a time, letting other work in between', turn >= 0 && turn < on.length, { turn, of: on.length });

// 5. Dates are written as before.
k.check('dates read as before', shortDate('2026-03-05', 'en') === '5 Mar' && /٥|5/.test(shortDate('2026-03-05', 'ar')), [shortDate('2026-03-05', 'en'), shortDate('2026-03-05', 'ar')]);

k.done('proactive-runs-check');
