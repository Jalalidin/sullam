// Letters and printed documents (server/documents, the letter values in server/routines/steps.ts). Issue 739:
// "Approved by" named the first person with the section head role by name, and a raw {{section_head_name}}
// once another such person was added; it now names whoever signed the record off, with the title from their
// own profile, and says "awaiting approval" until someone has. Issue 741: a document printed {{conditions}}
// and the like and logged it as the original; it now names what is empty, printing then needs a reason that
// goes in the Ledger, and the pack checker's test finds placeholders nothing fills. Offline; no model.
// Usage: node --import tsx scripts/letters-check.mts
import { bootKit } from './kit.mts';

const k = await bootKit();
const { entityFor } = await import('../server/modules/registry.ts');
const { getUserById, upsertUser } = await import('../server/auth.ts');
const { runsForRecord } = await import('../server/routines/store.ts');
const { decide } = await import('../server/routines/engine.ts');
const { createRecord, updateRecord } = await import('../server/records.ts');
const { getTemplate } = await import('../server/routines/templates.ts');
const { letterText } = await import('../server/routines/steps.ts');
const docs = await import('../server/documents/index.ts');
const { all } = await import('../server/db.ts');

// The licensing application gets a printable decision letter, as a pack would give it (docs/PACK_FORMAT.md).
const ent = entityFor('licensing', 'application')!;
ent.documents = [{ id: 'decision', title: { en: 'Decision letter', ar: 'خطاب القرار' }, template: 'letter-conditional-approval', layout: 'bilingual' }];
const sheet = async (id: string) => (await k.raw('u_khalid', 'GET', `/api/documents/${id}/decision`)).body?.document;
const line = (text: string | null | undefined, start: string) => (text || '').split('\n').find((l) => l.startsWith(start)) || '';
const waiting = (id: string) => runsForRecord(id).find((r) => r.routine_id === 'fee-waiver-signoff' && r.status === 'waiting');
const settle = () => new Promise((r) => setTimeout(r, 300));

// A second person with the same role, whose name comes first: nothing about a letter may follow from that.
upsertUser({ id: 'u_aaron', email: 'aaron.hadi@wadialnoor.example', name: 'Aaron Hadi', name_ar: 'آرون هادي', title: 'Head of Inspections Section', title_ar: 'رئيس قسم التفتيش', roles: ['section_head'], groups: ['inspections'], clearance: 'confidential' } as any);

// 1. Nobody has signed off yet (the demo's TL-2026-0412 waits for the Section Head).
await k.until(async () => waiting('app_0412'), (r) => !!r, 'the sign-off on app_0412');
const before = await sheet('app_0412');
k.check('an unsigned letter says it awaits approval, in English and Arabic', line(before?.en, 'Approved by') === 'Approved by: awaiting approval' && line(before?.ar, 'اعتمده') === 'اعتمده: بانتظار الاعتماد', [line(before?.en, 'Approved by'), line(before?.ar, 'اعتمده')]);
k.check('…and no {{…}} placeholder or other section head is printed', !/\{\{\s*section_head_name|Aaron|Khalid/.test((before?.en || '') + (before?.ar || '')), before?.en);
k.check('…and the sheet counts the approval as missing', (before?.missing || []).some((m: any) => m.id === 'approval' && m.label.en === 'Approval' && m.label.ar === 'الاعتماد'), before?.missing);

// 2. The Section Head signs it off: the letter names him, with the title from his profile.
const khalid = getUserById('u_khalid')!;
await decide(waiting('app_0412')!.id, khalid, 'approve', 'Fine.');
await settle();
const signed = await sheet('app_0412');
k.check('a signed letter names who signed it off, with their own title', line(signed?.en, 'Approved by') === 'Approved by: Khalid Al Nuaimi, Head of Licensing Section', line(signed?.en, 'Approved by'));
k.check('…and in Arabic, with the Arabic name and title', line(signed?.ar, 'اعتمده') === 'اعتمده: خالد النعيمي، رئيس قسم الترخيص', line(signed?.ar, 'اعتمده'));
k.check('…and the approval is no longer missing', !(signed?.missing || []).some((m: any) => m.id === 'approval') && signed?.approver === 'u_khalid', signed?.missing);

// 3. Two sign-offs (TL-2026-0410, over AED 5,000): it awaits approval until the Director has signed too, and names her.
await k.until(async () => waiting('app_0410'), (r) => !!r, 'the sign-off on app_0410');
await decide(waiting('app_0410')!.id, khalid, 'approve', 'Fine.');
await settle();
const half = await sheet('app_0410');
k.check('with the second sign-off still waiting, the letter still awaits approval', line(half?.en, 'Approved by') === 'Approved by: awaiting approval', line(half?.en, 'Approved by'));
await decide(waiting('app_0410')!.id, getUserById('u_mariam')!, 'approve', 'Agreed.');
await settle();
const both = await sheet('app_0410');
k.check('once both have signed, the letter names the last to sign, with her title', line(both?.en, 'Approved by') === 'Approved by: Mariam Al Falasi, Director of Municipal Services' && line(both?.ar, 'اعتمده') === 'اعتمده: مريم الفلاسي، مديرة الخدمات البلدية', [line(both?.en, 'Approved by'), line(both?.ar, 'اعتمده')]);

// 4. The other section head signs off an application of his own: each letter names its own head.
const own = createRecord(
  { module: 'licensing', entity: 'application', data: { ref: 'TL-2026-0901', kind: 'new', business_name: 'Cedar Bakery', business_name_ar: 'مخبز الأرز', activity: 'cafe', applicant_name: 'Hala Nasser', submitted_at: '2026-12-01', status: 'in_review', fee_aed: 900, fee_waiver_requested: false, has_site_plan: true } },
  { by: 'u_noura', byType: 'user' },
);
updateRecord(own.id, { fee_waiver_requested: true, waiver_reason: 'first_year_small_business' }, { by: 'u_noura', byType: 'user' });
await k.until(async () => waiting(own.id), (r) => !!r, 'the sign-off on the new application');
await decide(waiting(own.id)!.id, getUserById('u_aaron')!, 'approve', 'Fine.');
await settle();
const theirs = await sheet(own.id);
const again = await sheet('app_0412');
k.check('a letter signed off by the other section head names him and his own section', line(theirs?.en, 'Approved by') === 'Approved by: Aaron Hadi, Head of Inspections Section', line(theirs?.en, 'Approved by'));
k.check('…and the first letter is unchanged by him', line(again?.en, 'Approved by') === line(signed?.en, 'Approved by'), line(again?.en, 'Approved by'));

// 5. A workflow's letter from a template: the approver line never carries a placeholder.
k.check(
  'a template filled before anyone signed off says "awaiting approval" in place of the approver line',
  letterText('Dear {{applicant_name}},\nApproved by: {{section_head_name}}, Head of Licensing Section', { applicant_name: 'Hala' }, 'en').text === 'Dear Hala,\nApproved by: awaiting approval',
);

// 6. Issue 741: what the record cannot fill is named, and printing it needs a reason.
const names = (signed?.missing || []).map((m: any) => m.id).sort();
k.check('the sheet lists the placeholders nothing filled', JSON.stringify(names) === JSON.stringify(['conditions', 'fee_line', 'policy_refs']), signed?.missing);
const fee = (signed?.missing || []).find((m: any) => m.id === 'fee_line');
k.check('…each named in English and Arabic', fee?.label?.en === 'Fee' && fee?.label?.ar === 'الرسوم', fee);
const refused = await k.raw('u_khalid', 'POST', '/api/documents/app_0412/decision/issue', {});
k.check('printing it is refused without a reason, saying what is empty, in English and Arabic', refused.status === 409 && /Fee/.test(refused.body?.error || '') && /الرسوم/.test(refused.body?.error_ar || ''), refused);
k.check('…and nothing is logged as the original', all("SELECT 1 FROM ledger WHERE action = 'document.issued' AND subject = 'app_0412'").length === 0);
const printed = await k.raw('u_khalid', 'POST', '/api/documents/app_0412/decision/issue', { reason: 'Conditions are written in by hand at the counter.' });
const entry = all<{ summary: string; data_json: string }>("SELECT summary, data_json FROM ledger WHERE action = 'document.issued' AND subject = 'app_0412' ORDER BY seq DESC LIMIT 1")[0];
const data = JSON.parse(entry?.data_json || '{}');
k.check('with a reason it prints, and the Ledger keeps the reason, the empty places and who signed off', printed.status === 200 && printed.body?.copy === 1 && data.reason === 'Conditions are written in by hand at the counter.' && data.missing?.length === 3 && data.approver === 'u_khalid' && /because: Conditions are written/.test(entry.summary), { printed, entry });

// 7. The pack checker's test: placeholders that are neither a field, nor a value Sullam gives, nor a table.
const tpl = getTemplate('letter-conditional-approval')!;
const unknown = docs.unknownPlaceholders(ent, tpl.en!).sort();
k.check('a document template using values the record does not have is found out', JSON.stringify(unknown) === JSON.stringify(['conditions', 'fee_line', 'policy_refs']), unknown);
k.check('…while fields, the approver and dates are known', docs.unknownPlaceholders(ent, '{{ref}} {{record.business_name}} {{approver_name}} {{approver_title}} {{date}} {{org_name}}').length === 0);

k.done('letters-check');
