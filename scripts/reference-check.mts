// A record's reference is unique in its list (issue 732): a second save with the same reference, or a reference
// the pack already ships, is refused with the record that holds it, which the person can open; the link is left
// out when they may not see that record. The demo's references and the app patterns' references and asset tags
// are unique; a pack whose title field is a reference must say so (scripts/lint-pack.mts). Offline; no model.
// Usage: node --import tsx scripts/reference-check.mts
import { bootKit } from './kit.mts';

const k = await bootKit();
const { createRecord, listRecords } = await import('../server/records.ts');
const { catalogueTemplates } = await import('../server/modules/builder.ts');

const inquiry = (ref: string) => ({ data: { ref, citizen_name: 'Layla Nasser', subject: 'Opening hours of the permits counter', category: 'permits', status: 'new' } });
const post = (user: string, body: any) => k.raw(user, 'POST', '/api/modules/inquiries/inquiry/records', body);

// 1. The same save sent twice: the second is refused and points at the first.
const first = await post('u_khalid', inquiry('INQ-2026-9901'));
const again = await post('u_khalid', inquiry('INQ-2026-9901'));
const err = (r: any) => (r.body?.errors || []).find((x: any) => x.field === 'ref');
k.check('the first save with a new reference is kept', first.status === 200 && !!first.body?.record?.id, first.body);
k.check('the same save sent again is refused on the reference', again.status === 400 && /already exists/.test(err(again)?.en || '') && /يوجد بالفعل/.test(err(again)?.ar || ''), again.body);
k.check('…and names the record that holds it, to open', err(again)?.record?.id === first.body?.record?.id && err(again)?.record?.title === 'INQ-2026-9901', err(again));
const both = listRecords(null, { module: 'inquiries', entity: 'inquiry', limit: 100_000 }).filter((r) => r.data.ref === 'INQ-2026-9901');
k.check('one record holds the reference', both.length === 1, both.length);

// 2. A reference the pack already ships.
const shipped = await post('u_khalid', inquiry('INQ-2026-1180'));
k.check('a reference the pack ships is refused too', shipped.status === 400 && !!err(shipped)?.record?.id, shipped.body);

// 3. Changing a record's reference to one another record holds.
const moved = await k.raw('u_khalid', 'PATCH', `/api/records/${first.body?.record?.id}`, { patch: { ref: 'INQ-2026-1180' } });
k.check('a reference cannot be changed to one another record holds', moved.status === 400 && !!err(moved), moved.body);

// 4. When the writer may not see the record that holds the reference, it is not named.
createRecord({ module: 'inquiries', entity: 'inquiry', data: inquiry('INQ-2026-9950').data, acl: ['user:u_khalid'] }, { by: 'u_khalid' });
const hidden = await post('u_noura', inquiry('INQ-2026-9950'));
k.check('a writer who may not see the holder is refused without a link to it', hidden.status === 400 && !!err(hidden) && !err(hidden).record, hidden.body);

// 5. The demo and the app patterns make references unique.
const { manifestFor } = await import('../server/modules/registry.ts');
const refUnique = (mod: string, ent: string) => manifestFor(mod)?.entities.find((e) => e.id === ent)?.fields.find((f) => f.id === 'ref')?.unique === true;
k.check('the demo applications and inquiries have unique references', refUnique('licensing', 'application') && refUnique('inquiries', 'inquiry'), [refUnique('licensing', 'application'), refUnique('inquiries', 'inquiry')]);
const loose = catalogueTemplates().flatMap(({ manifest: m }: any) => m.entities.filter((e: any) => /^(ref|tag)$/.test(e.titleField) && !e.fields.find((f: any) => f.id === e.titleField)?.unique).map((e: any) => `${m.id}.${e.id}`));
k.check('the app patterns make a reference or asset tag title unique', loose.length === 0, loose);

k.done('reference-check');
