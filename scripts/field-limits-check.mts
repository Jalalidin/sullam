// What a record field may hold (server/modules/manifest.ts limitsOf, registry.ts coerce and validate, issue
// 755). A pack sets min and max for numbers, money and dates ("today" included), maxLength for text, and a date
// that may not come before another (`after`); text fields take 500 characters unless they say otherwise; a day
// the calendar does not have is refused rather than moved; only spaces is no value. The same checks hold for
// people, workflows, imports and the assistant, and the messages are in English and Arabic. Offline; no model.
// Usage: node --import tsx scripts/field-limits-check.mts
import { bootKit } from './kit.mts';

const k = await bootKit();
const { normalizeManifest } = await import('../server/modules/manifest.ts');
const { validate, entityFor } = await import('../server/modules/registry.ts');
const { updateRecord, getRecord } = await import('../server/records.ts');

const REC = 'app_0408';
const edit = (patch: Record<string, any>) => k.raw('u_khalid', 'PATCH', `/api/records/${REC}`, { patch });
const refusal = async (patch: Record<string, any>, field: string, en: RegExp, ar: RegExp) => {
  const r = await edit(patch);
  const e = (r.body?.errors || []).find((x: any) => x.field === field);
  return { ok: r.status === 400 && !!e && en.test(e.en) && ar.test(e.ar || ''), got: { status: r.status, errors: r.body?.errors } };
};
const before = getRecord(REC)!.data;

// 1. The demo's limits, through the record route.
const cases: [string, Record<string, any>, string, RegExp, RegExp][] = [
  ['a negative fee', { fee_aed: -500 }, 'fee_aed', /^Fee cannot be less than 0\.$/, /لا يمكن أن تقل قيمة «الرسوم» عن 0/],
  ['a fee of 1e9', { fee_aed: '1e9' }, 'fee_aed', /cannot be more than 1000000/, /تزيد قيمة «الرسوم»/],
  ['an applicant aged 999', { applicant_age: 999 }, 'applicant_age', /Applicant age cannot be more than 120/, /عمر مقدم الطلب/],
  ['an applicant aged -3', { applicant_age: -3 }, 'applicant_age', /cannot be less than 16/, /تقل قيمة/],
  ['31 February', { submitted_at: '2026-02-31' }, 'submitted_at', /2026-02-31 is not a day on the calendar/, /ليس يومًا في التقويم/],
  ['a submission in 2099', { submitted_at: '2099-01-01' }, 'submitted_at', /Submitted on cannot be in the future/, /في المستقبل/],
  ['a name of only spaces', { applicant_name: '  ' }, 'applicant_name', /^Applicant is required\.$/, /مطلوب/],
  ['a business name of 5,000 characters', { business_name: 'A'.repeat(5000) }, 'business_name', /too long: 5000 characters, at most 500/, /أطول مما يجب/],
];
for (const [what, patch, field, en, ar] of cases) {
  const r = await refusal(patch, field, en, ar);
  k.check(`${what} is refused, in English and Arabic`, r.ok, r.got);
}
const after = getRecord(REC)!.data;
k.check('…and none of them was stored', JSON.stringify(after) === JSON.stringify(before));
const fine = await edit({ fee_aed: 1500, applicant_age: 42, submitted_at: '2026-10-20' });
k.check('values inside the limits save', fine.status === 200 && getRecord(REC)!.data.fee_aed === 1500 && getRecord(REC)!.data.applicant_age === 42, fine);
const leap = await edit({ submitted_at: '2024-02-29' });
k.check('a real 29 February saves', leap.status === 200 && getRecord(REC)!.data.submitted_at === '2024-02-29', leap);

// 2. An old value outside the limits does not stop an edit to another field.
updateRecord(REC, { applicant_age: 999 }, { by: 'system', byType: 'system', rewrite: true });
const other = await edit({ fee_aed: 1600 });
k.check('an edit to another field is not refused for an old value it did not touch', other.status === 200, other);

// 3. A date that may not come before another, on the value the record keeps.
const lease = normalizeManifest({
  id: 'chk_lease',
  name: { en: 'Leases', ar: 'العقود' },
  entities: [{ id: 'lease', label: { en: 'Lease', ar: 'عقد' }, titleField: 'ref', fields: [{ id: 'ref', type: 'text' }, { id: 'starts', type: 'date', label: { en: 'Starts', ar: 'يبدأ' } }, { id: 'ends', type: 'date', label: { en: 'Ends', ar: 'ينتهي' }, after: 'starts' }] }],
}).entities[0];
const early = validate('chk_lease', lease, { ends: '2026-01-01' }, true, { ref: 'L-1', starts: '2026-03-01' });
k.check('an end before the start it keeps is refused', early.errors[0]?.field === 'ends' && /Ends \(2026-01-01\) cannot be before Starts \(2026-03-01\)/.test(early.errors[0].en) && /قبل «يبدأ»/.test(early.errors[0].ar), early.errors);
const moved = validate('chk_lease', lease, { starts: '2026-06-01' }, true, { ref: 'L-1', ends: '2026-05-01' });
k.check('…and so is a start moved past the end, named on the start', moved.errors[0]?.field === 'starts', moved.errors);
k.check('…while the same day and later pass', !validate('chk_lease', lease, { starts: '2026-03-01', ends: '2026-03-01' }, false).errors.length);

// 4. Imports and workflows use the same checks: a full record with an impossible value.
const app = entityFor('licensing', 'application')!;
const full = { ...getRecord(REC)!.data, applicant_age: 150 };
k.check('an imported or workflow-written record is held to them too', validate('licensing', app, full, false).errors.some((x) => x.field === 'applicant_age'));

// 5. A pack cannot set a limit that makes no sense.
const bad = (field: Record<string, any>) => {
  try {
    normalizeManifest({ id: 'chk_bad', name: { en: 'Bad' }, entities: [{ id: 'x', label: { en: 'X' }, fields: [{ id: 'ref', type: 'text' }, { id: 'when', type: 'date' }, field] }] });
    return '';
  } catch (e) {
    return (e as Error).message;
  }
};
k.check('min above max is refused when the pack loads', /min \(10\) is more than max \(5\)/.test(bad({ id: 'n', type: 'number', min: 10, max: 5 })));
k.check('a date limit that is not a day or today is refused', /must be a day \(YYYY-MM-DD\) or today/.test(bad({ id: 'd', type: 'date', max: 'tomorrow' })));
k.check('maxLength on a number is refused', /maxLength is for text fields/.test(bad({ id: 'n', type: 'number', maxLength: 3 })));
k.check('after naming a field that is not a date is refused', /not another date field/.test(bad({ id: 'd', type: 'date', after: 'ref' })));

k.done('field-limits-check');
