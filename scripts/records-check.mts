// Record lists (server/records.ts): who may see a record is decided in SQL, before a page is cut, so pages are full,
// "more" is right and counts are what the reader may see (issue 23); and checks that read a whole list read all of it
// rather than its first 5,000 records by title, saying so when a run is cut short (issue 394). Offline; no model.
// Usage: node --import tsx scripts/records-check.mts
import { bootKit } from './kit.mts';

const k = await bootKit();
const { createRecord, listRecords, countRecords } = await import('../server/records.ts');
const { getUserById } = await import('../server/auth.ts');
const { canSee } = await import('../server/policy.ts');
const { getCheck } = await import('../server/proactive/store.ts');
const { evaluate } = await import('../server/proactive/checks.ts');
const { run } = await import('../server/db.ts');

const app = (ref: string, extra: Record<string, any> = {}) => ({ ref, kind: 'new', business_name: 'Cedar Bakery', business_name_ar: 'مخبز الأرز', activity: 'cafe', applicant_name: 'Paging Test', submitted_at: '2026-12-10', status: 'in_review', ...extra });
const quietly = { by: 'system', byType: 'system' as const, silent: true };
run('BEGIN');
// 1. Issue 23: of 1,000 applications Noura may see 100, every one past position 500 (the oldest), and some are
//    above her clearance rather than outside her groups.
for (let i = 0; i < 100; i++) createRecord({ module: 'licensing', entity: 'application', data: app(`PG-V-${String(i).padStart(3, '0')}`) }, { ...quietly, at: `2026-01-01T00:00:${String(i % 60).padStart(2, '0')}.000Z` });
for (let i = 0; i < 850; i++) createRecord({ module: 'licensing', entity: 'application', data: app(`PG-H-${String(i).padStart(3, '0')}`), acl: ['user:u_mariam'] }, quietly);
for (let i = 0; i < 50; i++) createRecord({ module: 'licensing', entity: 'application', data: app(`PG-S-${String(i).padStart(3, '0')}`), classification: 'secret' }, quietly);
run('COMMIT');
{
  const noura = getUserById('u_noura')!;
  const where = { applicant_name: 'Paging Test' };
  const page = listRecords(noura, { module: 'licensing', entity: 'application', where, limit: 51, offset: 0 });
  k.check('page 1 at 50 is full of records she may see, with one more behind it', page.length === 51 && page.every((r) => r.data.ref.startsWith('PG-V-')), { got: page.length, first: page[0]?.data.ref });
  const last = listRecords(noura, { module: 'licensing', entity: 'application', where, limit: 51, offset: 50 });
  k.check('page 2 holds the other 50, and nothing after them', last.length === 50 && new Set([...page.slice(0, 50), ...last].map((r) => r.id)).size === 100, last.length);
  const everything = listRecords(null, { module: 'licensing', entity: 'application', limit: 100_000 });
  const visible = everything.filter((r) => canSee(noura, r.classification, r.acl)).length;
  k.check('a count for her is the number she may see', countRecords('licensing', 'application', undefined, noura) === visible && visible < everything.length, { count: countRecords('licensing', 'application', undefined, noura), visible, all: everything.length });
  k.check('a count without a reader is every record, as before', countRecords('licensing', 'application') === everything.length);
  const mariam = getUserById('u_mariam')!;
  const hers = listRecords(mariam, { module: 'licensing', entity: 'application', where, limit: 2000 });
  k.check('a record whose access list names her is listed for her, above her clearance is not', hers.some((r) => r.data.ref.startsWith('PG-H-')) && hers.every((r) => canSee(mariam, r.classification, r.acl)), hers.length);
}

// 1b. Issue 23: the counts on the app home and the list's status chips are what the reader may see too.
{
  const noura = getUserById('u_noura')!;
  const mine = countRecords('licensing', 'application', undefined, noura);
  const home = await k.raw('u_noura', 'GET', '/api/modules');
  const shown = home.body?.installed?.find((m: any) => m.id === 'licensing')?.entities?.find((e: any) => e.id === 'application')?.count;
  k.check('the app home counts the applications she may see, not all of them', shown === mine && mine < countRecords('licensing', 'application'), { shown, mine, all: countRecords('licensing', 'application') });
  const one = await k.raw('u_noura', 'GET', '/api/modules/licensing');
  const chips: Record<string, number> = one.body?.entities?.find((e: any) => e.id === 'application')?.statusCounts || {};
  const sum = Object.values(chips).reduce((a, b) => a + b, 0);
  const review = countRecords('licensing', 'application', ['in_review'], noura);
  k.check('the status counts add up to what she may see', sum === mine, { sum, mine });
  k.check('…and "In review" leaves out the 900 she may not see', chips.in_review === review && review < countRecords('licensing', 'application', ['in_review']), { chip: chips.in_review, review, all: countRecords('licensing', 'application', ['in_review']) });
  const mariamHome = await k.raw('u_mariam', 'GET', '/api/modules');
  const hersShown = mariamHome.body?.installed?.find((m: any) => m.id === 'licensing')?.entities?.find((e: any) => e.id === 'application')?.count;
  k.check('someone the hidden ones are shared with counts them', hersShown === countRecords('licensing', 'application', undefined, getUserById('u_mariam')!) && hersShown > mine, { hersShown, mine });
}

// 2. Issue 394: the decision-limit check reads every application, not the first 5,000 by title.
run('BEGIN');
for (let i = 0; i < 5200; i++) createRecord({ module: 'licensing', entity: 'application', data: app(`BULK-${String(i).padStart(5, '0')}`, { status: 'new', submitted_at: '2026-12-13' }) }, quietly);
createRecord({ module: 'licensing', entity: 'application', data: app('ZZ-LAST-0001', { status: 'new', submitted_at: '2026-10-01' }) }, quietly);
run('COMMIT');
{
  const def = getCheck('decision-limit')!.def;
  const r = evaluate(def, '2026-12-14');
  const refs: string[] = r.found[0]?.data?.refs || [];
  k.check('a record whose title sorts after the first 5,000 still gets its finding', refs.includes('ZZ-LAST-0001'), { looked: r.looked, refs: refs.length });
  k.check('…and the run says how many it really looked at', r.looked > 5200 && !r.cut, { looked: r.looked, cut: r.cut });
  process.env.SULLAM_CHECK_MAX_RECORDS = '3000';
  const capped = evaluate(def, '2026-12-14');
  delete process.env.SULLAM_CHECK_MAX_RECORDS;
  k.check('when a run is cut short at its limit, it says how many it read of how many', capped.cut?.read === 3000 && (capped.cut?.of || 0) > 5200, capped.cut);
}

k.done('records-check');
