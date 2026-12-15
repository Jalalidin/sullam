// Record lists (server/records.ts): who may see a record is decided in SQL, before a page is cut, so pages are full,
// "more" is right and counts are what the reader may see (issue 23); and checks that read a whole list read all of it
// rather than its first 5,000 records by title, saying so when a run is cut short (issue 394); and a new record sent
// again with the same Idempotency-Key is made once (issue 732). Offline; no model.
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

// 4. Issue 732: a new record sent again with the same Idempotency-Key, by a retry or a second tap, answers with the
//    record the first one made. The key is the person's own, lasts a day, and cannot be reused for another request.
{
  const post = async (who: string, data: any, key?: string) => {
    const res = await k.app.fetch(new Request('http://x/api/modules/licensing/application/records', { method: 'POST', headers: { 'content-type': 'application/json', cookie: await k.login(who), ...(key !== undefined ? { 'idempotency-key': key } : {}) }, body: JSON.stringify({ data }) }));
    return { status: res.status, replayed: res.headers.get('idempotent-replayed') === 'true', body: (await res.json().catch(() => null)) as any };
  };
  const { all } = await import('../server/db.ts');
  const made = (ref: string) => all<any>("SELECT id FROM records WHERE module = 'licensing' AND entity = 'application' AND json_extract(data_json, '$.ref') = ?", ref).length;
  const [a, b] = await Promise.all([post('u_khalid', app('IK-0001'), 'save-0001'), post('u_khalid', app('IK-0001'), 'save-0001')]);
  k.check('the same request sent twice at once with one key makes one record, and both answers name it', a.status === 200 && b.status === 200 && a.body?.record?.id === b.body?.record?.id && made('IK-0001') === 1, { a: [a.status, a.body?.record?.id], b: [b.status, b.body?.record?.id], n: made('IK-0001') });
  const again = await post('u_khalid', app('IK-0001'), 'save-0001');
  k.check('sent again later, it answers with the first record and says it is a replay', again.status === 200 && again.replayed && again.body?.record?.id === a.body?.record?.id && made('IK-0001') === 1, again);
  const other = await post('u_khalid', app('IK-0002'), 'save-0001');
  k.check('the same key with a different request is refused in both languages, naming what it made', other.status === 422 && !!other.body?.error_ar && other.body?.record?.id === a.body?.record?.id && made('IK-0002') === 0, other);
  const hers = await post('u_aisha', app('IK-0003'), 'save-0001');
  k.check('another person’s key of the same name is theirs alone', hers.status === 200 && !hers.replayed && hers.body?.record?.id !== a.body?.record?.id, hers.status);
  const bad = await post('u_khalid', app('IK-0004'), 'two words');
  k.check('a key with spaces is refused in both languages, and nothing is made', bad.status === 400 && !!bad.body?.error_ar && made('IK-0004') === 0, bad);
  run("UPDATE record_create_keys SET at = '2020-01-01T00:00:00.000Z' WHERE key = 'save-0001' AND user_id = 'u_khalid'");
  const late = await post('u_khalid', app('IK-0005'), 'save-0001');
  k.check('after a day the key is forgotten, and a new request with it makes a new record', late.status === 200 && !late.replayed && made('IK-0005') === 1, late.status);
  const none = [await post('u_khalid', app('IK-0006')), await post('u_khalid', app('IK-0007'))];
  k.check('without a key, each request makes its own record, as before', none.every((r) => r.status === 200 && !r.replayed) && made('IK-0006') === 1 && made('IK-0007') === 1);
}

k.done('records-check');
