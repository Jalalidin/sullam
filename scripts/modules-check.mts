// Code no other check ran (#551, found with npm run coverage): installing, opening and uninstalling an add-on
// app, and installing it again; a merge that moves the links other apps hold to the merged record; and who may
// open a helper's work.
//   SULLAM_DEMO_FAST=1 node --import tsx scripts/modules-check.mts
import { bootKit } from './kit.mts';

const k = await bootKit();
const { check, raw, as } = k;
const { all, get } = await import('../server/db.ts');
const ADMIN = 'u_aisha';
const NOURA = 'u_noura'; // officer: may not install apps
const KHALID = 'u_khalid';
const lines = (action: string, subject: string) => all<any>('SELECT seq FROM ledger WHERE action = ? AND subject = ?', action, subject).length;
const crmRecords = () => Number(get<any>("SELECT COUNT(*) AS n FROM records WHERE module = 'crm'")?.n || 0);

// ---- 1. An add-on app: opened, installed, uninstalled with its records kept, installed again ----------------------
{
  const first = await as(NOURA, 'GET', '/api/modules/crm');
  check('an app waiting in the catalogue opens, with nobody able to write to it yet', first.module?.installed === false && first.entities.length > 0 && first.entities.every((e: any) => e.canWrite === false), first.module);
  const refused = await raw(NOURA, 'POST', '/api/modules/crm/install');
  check('an officer cannot install it (403), and nothing is installed', refused.status === 403 && lines('module.installed', 'crm') === 0, refused.status);
  const put = await as(ADMIN, 'POST', '/api/modules/crm/install');
  const seeded = crmRecords();
  check('an administrator installs it: its sample records come with it, and the activity record says so', put.module?.installed === true && put.seeded > 0 && put.seeded === seeded && put.restored === 0 && lines('module.installed', 'crm') === 1, { put, seeded });
  const open = await as(ADMIN, 'GET', '/api/modules/crm');
  check('… and it now opens for writing to those cleared for it', open.module?.installed === true && open.entities.some((e: any) => e.canWrite === true), open.entities);
  const core = await raw(ADMIN, 'POST', '/api/modules/inquiries/uninstall');
  check('a core app of the client pack cannot be uninstalled (400)', core.status === 400 && /cannot be uninstalled/.test(core.body?.error || ''), core);
  const officer = await raw(NOURA, 'POST', '/api/modules/crm/uninstall');
  check('… and an officer cannot uninstall an add-on (403)', officer.status === 403, officer.status);
  const ask = await raw(ADMIN, 'POST', '/api/modules/crm/uninstall');
  check('uninstalling waits, and names the desk that uses it', ask.status === 409 && ask.body?.needsConfirm === true && (ask.body?.dependents?.desks || []).some((d: any) => d.id === 'investment'), ask.body);
  const off = await as(ADMIN, 'POST', '/api/modules/crm/uninstall', { confirm: true });
  check('uninstalled, its records are archived, not deleted', off.module?.installed === false && crmRecords() === seeded && lines('module.uninstalled', 'crm') === 1, { installed: off.module?.installed, kept: crmRecords() });
  const again = await as(ADMIN, 'POST', '/api/modules/crm/install');
  check('installed again, it gets its archived records back instead of a second set of samples', again.restored === seeded && again.seeded === 0 && crmRecords() === seeded, { restored: again.restored, seeded: again.seeded, now: crmRecords() });
  const missing = await raw(ADMIN, 'GET', '/api/modules/no_such_app');
  check('an app that does not exist is "No such app." (404)', missing.status === 404, missing.status);
}

// ---- 2. A merge moves the links other apps hold ---------------------------------------------------------------------
{
  const { upsertModule } = await import('../server/modules/registry.ts');
  const { createRecord, getRecord } = await import('../server/records.ts');
  const L = (en: string, ar: string) => ({ en, ar });
  upsertModule({ id: 'visitors', version: '1.0.0', name: L('Visitors', 'الزوار'), icon: 'user', entities: [{ id: 'visitor', label: L('Visitor', 'زائر'), plural: L('Visitors', 'الزوار'), titleField: 'name', fields: [{ id: 'name', type: 'text', label: L('Name', 'الاسم') }, { id: 'card_no', type: 'text', label: L('Card number', 'رقم البطاقة') }], merge: { match: ['card_no'], by: ['role:admin'] } }] }, 'builder', { installed: true, by: ADMIN });
  upsertModule({ id: 'front_desk', version: '1.0.0', name: L('Front desk', 'مكتب الاستقبال'), icon: 'calendar', entities: [{ id: 'visit', label: L('Visit', 'زيارة'), plural: L('Visits', 'الزيارات'), titleField: 'purpose', fields: [{ id: 'purpose', type: 'text', label: L('Purpose', 'الغرض') }, { id: 'visitor', type: 'ref', entity: 'visitors.visitor', label: L('Visitor', 'الزائر') }] }] }, 'builder', { installed: true, by: ADMIN });
  const by = { by: ADMIN, silent: true } as any;
  const keep = createRecord({ module: 'visitors', entity: 'visitor', data: { name: 'Hamad Al Mansoori', card_no: 'V-1001' }, classification: 'internal' }, by);
  const dup = createRecord({ module: 'visitors', entity: 'visitor', data: { name: 'Hamad Almansoori', card_no: 'V-1001' }, classification: 'internal' }, by);
  const visits = ['Permit for a market stall', 'Collect a signed licence'].map((purpose) => createRecord({ module: 'front_desk', entity: 'visit', data: { purpose, visitor: dup.id }, classification: 'internal' }, by));
  const short = await raw(ADMIN, 'POST', `/api/records/${dup.id}/merge`, { into: keep.id, basis: 'same' });
  check('a merge without a reason is refused (400), and nothing moves', short.status === 400 && visits.every((v) => getRecord(v.id)!.data.visitor === dup.id), short.body);
  const officer = await raw(NOURA, 'POST', `/api/records/${dup.id}/merge`, { into: keep.id, basis: 'The same card number, V-1001.' });
  check('… and so is a merge by someone the list does not name', officer.status === 400 && visits.every((v) => getRecord(v.id)!.data.visitor === dup.id), officer.body);
  const merged = await as(ADMIN, 'POST', `/api/records/${dup.id}/merge`, { into: keep.id, basis: 'The same card number, V-1001.' });
  const now = visits.map((v) => getRecord(v.id)!.data.visitor);
  check('merged, the visits another app recorded against the duplicate now point to the record kept', merged.count === 2 && now.every((id) => id === keep.id) && merged.moved?.[0]?.module === 'front_desk', { count: merged.count, moved: merged.moved, now });
  const gone = getRecord(dup.id)!;
  check('… the duplicate says where it went, the kept record names it, and the activity record lists what moved', gone.data._merged_into === keep.id && (getRecord(keep.id)!.data._merged_from || []).some((m: any) => m.id === dup.id) && all<any>("SELECT data_json FROM ledger WHERE action = 'record.merged' AND subject = ?", keep.id).some((r) => /front_desk/.test(r.data_json)), gone.data);
}

// ---- 3. A helper's work opens for whoever may open the work that asked for it ----------------------------------------
{
  const S = await import('../server/agent/store.ts');
  const { canViewJob, jobAccess } = await import('../server/agent/harness.ts');
  const { getUserById } = await import('../server/auth.ts');
  const [noura, khalid, aisha] = [NOURA, KHALID, ADMIN].map((id) => getUserById(id)!);
  const parent = S.insertJob({ user_id: NOURA, title: 'Answer the stall permit enquiry', prompt: 'Answer it', origin: 'chat', rung: 'suggest', status: 'done', data_class: 'internal' } as any);
  const helper = S.insertJob({ user_id: NOURA, title: 'Look up the market rules', prompt: 'Look them up', origin: 'helper', rung: 'suggest', status: 'done', data_class: 'internal', parent_job_id: parent.id } as any);
  const inner = S.insertJob({ user_id: NOURA, title: 'A helper of a helper', prompt: 'x', origin: 'helper', rung: 'suggest', status: 'done', data_class: 'internal', parent_job_id: helper.id } as any);
  check('a helper is its owner’s own work', jobAccess(noura, helper) === 'own');
  check('… opens for an administrator, who may open the work that asked for it', canViewJob(aisha, helper) && jobAccess(aisha, helper) === 'view', jobAccess(aisha, helper));
  check('… and not for a colleague with no part in that work', !canViewJob(khalid, helper) && jobAccess(khalid, helper) === null, jobAccess(khalid, helper));
  // Khalid (Confidential) gets a part in the work that asked: an approval on it is his to answer.
  S.insertApproval({ job_id: parent.id, step_id: null, tool: 'send_letter', args: {}, preview: 'Send the reply', risk: 'external', reason: 'A person approves what is sent.', assignee: `user:${KHALID}`, desk_id: null } as any);
  const secret = S.insertJob({ user_id: NOURA, title: 'Look up the sealed tender', prompt: 'x', origin: 'helper', rung: 'suggest', status: 'done', data_class: 'secret', parent_job_id: parent.id } as any);
  check('a colleague with a part in the work that asked opens its helper', jobAccess(khalid, helper) === 'view' && canViewJob(khalid, helper), jobAccess(khalid, helper));
  check('… but a helper that read more than they are cleared for is named, not opened', jobAccess(khalid, secret) === 'class' && !canViewJob(khalid, secret) && jobAccess(aisha, secret) === 'view', { khalid: jobAccess(khalid, secret), aisha: jobAccess(aisha, secret) });
  check('a helper of a helper is not opened through the helper above it', jobAccess(aisha, inner) === null && jobAccess(khalid, inner) === null, { aisha: jobAccess(aisha, inner) });
}

// ---- 4. An app's definition: a list closed to the reader shows its name, not how it is built -----------------------
{
  const SARA = 'u_sara'; // officer, cleared to Internal: licensing applications are Confidential
  const closed = await as(SARA, 'GET', '/api/modules/licensing');
  const app = closed.manifest?.entities?.find((e: any) => e.id === 'application');
  const row = closed.module?.entities?.find((e: any) => e.id === 'application');
  check('a list closed to the reader is still named in its app, and marked as not open to them', !!app && app.label?.en && row?.visible === false, { app: app && { id: app.id, label: app.label }, row });
  const built = app ? ['fields', 'views', 'documents', 'tables', 'keywords', 'contact', 'flow', 'merge', 'freeze', 'acl'].filter((x) => Array.isArray(app[x]) ? app[x].length : app[x] != null) : ['(no list)'];
  check('… but its fields, choices, views, documents, rules, contact and access list are left out', built.length === 0, built);
  const acts = (closed.manifest?.tools || []).filter((t: any) => t.entity === 'application');
  check('… and so are the actions on it', acts.length === 0, acts.map((t: any) => t.id));
  const open = await as(KHALID, 'GET', '/api/modules/licensing');
  const full = open.manifest?.entities?.find((e: any) => e.id === 'application');
  check('someone the list is open to gets it whole', full?.fields?.length > 0 && full?.views?.length > 0 && full?.acl?.length > 0, full && { fields: full.fields?.length, views: full.views?.length });
}

k.done('modules-check');
