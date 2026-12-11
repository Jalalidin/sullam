// Records of processing and impact assessments (issue 283), end to end on the sample pack: one record for each use
// in the register of AI uses, with its facts read from live settings (the data its work handled, the models and
// agents it reached and where they run, the security settings) and a blank required field shown as "to complete";
// a model in the cloud outside the home country listed as a transfer with its recorded ground, or "no ground
// recorded"; an impact-assessment draft under the element lists of the Saudi Art. 25(2) and UAE Art. 21(3), with
// the judgement headings left empty, indicated for sensitive data, a newly adopted technology and acting before a
// person approves; a record kept five years after its processing ends; dated, numbered versions, signed off once
// by a named administrator, and every change, version, sign-off and export a line in the ledger; Word, CSV and
// JSON in English and Arabic, the Arabic running right to left with names, dates and numbers kept in order, each
// marked as a draft for the DPO, none saying the organisation complies, and none holding message text, a file
// name or a person's name. Administrators change it; auditors read and export it; an officer is refused.
// Usage: SULLAM_DEMO_FAST=1 node --import tsx scripts/processing-check.mts
import JSZip from 'jszip';
import { bootKit } from './kit.mts';

const k = await bootKit();
const { app, check, raw, as, login } = k;
const { all, uid } = await import('../server/db.ts');
const { record } = await import('../server/ledger.ts');
const { config } = await import('../server/config.ts');
const { listPeople } = await import('../server/auth.ts');
const S = await import('../server/agent/store.ts');
const Rt = await import('../server/routines/store.ts');
const { saveAgent } = await import('../server/agents/store.ts');
const { saveConnection, saveAlias, listConnections } = await import('../server/providers/store.ts');
const { listUses } = await import('../server/admin/register.ts');
const Pr = await import('../server/admin/processing.ts');

const ADMIN = 'u_aisha';
const AUDITOR = 'u_omar';
const OFFICER = 'u_noura';
// In every prompt, answer, step title and file name made here. No record or export may hold it.
const MARK = 'quokka-lantern';
const FILE = `${MARK}-licence-scan.pdf`;
const day = new Date().toISOString().slice(0, 10);
const lines = (action: string, subject?: string) =>
  all<any>(`SELECT actor, subject, summary, data_json FROM ledger WHERE action = ? ${subject ? 'AND subject = ?' : ''} ORDER BY seq`, ...(subject ? [action, subject] : [action])).map((r) => ({ actor: r.actor, subject: r.subject, summary: r.summary, ...JSON.parse(r.data_json) }));
const view = async (user = ADMIN) => (await as(user, 'GET', '/api/admin/processing')) as { drafts: any; profile: any; canEdit: boolean; versions: any[] };
const rec = async (key: string, user = ADMIN) => (await view(user)).drafts.records.find((r: any) => r.key === key);
const field = (r: any, id: string) => r.fields.find((f: any) => f.id === id);
const en = (f: any) => f.lines.map((l: any) => l.en).join(' | ');
/** A file as bytes (the kit reads only text and JSON). */
async function file(user: string, url: string) {
  const res = await app.fetch(new Request('http://x' + url, { headers: { cookie: await login(user) } }));
  return { status: res.status, name: /filename="([^"]+)"/.exec(res.headers.get('content-disposition') || '')?.[1] || '', type: res.headers.get('content-type') || '', buf: Buffer.from(await res.arrayBuffer()) };
}
const docXml = async (buf: Buffer) => (await (await JSZip.loadAsync(buf)).file('word/document.xml')!.async('string')) as string;

// ---- things to record ---------------------------------------------------------------------------------------
// A model in the cloud outside the home country and one in the country, each named the way an administrator would.
const far = saveConnection({ kind: 'openai', name: 'Faraway Cloud', residency: 'global-cloud', maxClass: 'internal', enabled: false, apiKey: 'made-up-key-12345678' } as any);
const farAlias = saveAlias({ name: 'Faraway model', purpose: 'agent', connectionId: far.id, model: 'far-1' } as any);
const near = saveConnection({ kind: 'openai-compatible', name: 'Nearby Cloud', residency: 'in-country-cloud', maxClass: 'confidential', enabled: false, baseUrl: 'https://llm.example.ae/v1' } as any);
const nearAlias = saveAlias({ name: 'Nearby model', purpose: 'agent', connectionId: near.id, model: 'near-1', maxClass: 'confidential' } as any);
// A person's own account, named after them: a record must never carry that name.
const staffName = listPeople().find((p) => p.id === OFFICER)!.name as string;
const own = saveConnection({ kind: 'openai', name: `${staffName} ChatGPT`, owner: OFFICER, residency: 'global-cloud', maxClass: 'internal', enabled: false, apiKey: 'made-up-key-87654321' } as any);
// Its alias carries the same name, as the form for one's own AI account gives both the one name.
const ownAlias = saveAlias({ name: `${staffName} ChatGPT`, purpose: 'agent', connectionId: own.id, model: 'mine-1', owner: OFFICER } as any);

// Use 1, a desk task: Internal work to the faraway model, Confidential work to the nearby one, a letter about a scan.
const TASK = 'task:licensing:new-licence-review';
const j1 = S.insertJob({ user_id: 'u_khalid', desk_id: 'licensing', task_id: 'new-licence-review', title: `Review ${MARK}`, prompt: `Summarise ${FILE} about ${MARK}`, origin: 'desk', rung: 'watch', data_class: 'internal' });
S.updateJob(j1.id, { alias: { id: farAlias.id, name: 'Faraway model', model: 'far-1', kind: 'openai', reason: 'check' }, final_text: `Summary of ${FILE}: ${MARK}` } as any);
const j2 = S.insertJob({ user_id: 'u_khalid', desk_id: 'licensing', task_id: 'new-licence-review', title: `Decide ${MARK}`, prompt: `Decide on ${MARK}`, origin: 'desk', rung: 'watch', data_class: 'confidential' });
S.updateJob(j2.id, { alias: { id: nearAlias.id, name: 'Nearby model', model: 'near-1', kind: 'openai-compatible', reason: 'check' }, final_text: `Decision about ${MARK}` } as any);
S.insertStep({ jobId: j2.id, kind: 'tool', tool: 'send_letter', title: `Send the letter about ${FILE}`, status: 'done' } as any);
const j3 = S.insertJob({ user_id: OFFICER, desk_id: 'licensing', task_id: 'new-licence-review', title: `Mine ${MARK}`, prompt: `Mine ${MARK}`, origin: 'desk', rung: 'watch', data_class: 'internal' });
S.updateJob(j3.id, { alias: { id: ownAlias.id, name: `${staffName} ChatGPT`, model: 'mine-1', kind: 'openai', reason: 'check' } } as any);
// Use 2, an outside agent in the cloud, called once from that desk work.
const agent = saveAgent({ name: 'Check reviewer', kind: 'a2a', url: 'https://agents.example.org/a2a', headers: {}, config: {}, residency: 'cloud', maxClass: 'internal', desks: [], roles: [], risk: 'read', askFirst: true, timeoutS: 60, description: '', enabled: false, createdBy: ADMIN } as any);
record({ actor: 'u_khalid', actorType: 'agent', action: 'agents.delegated', subject: agent.id, jobId: j1.id, summary: 'Sullam asked Check reviewer.', data: { agent: agent.name } });
const AGENT = `agent:${agent.id}`;
// Use 3, a new workflow that changes records with no sign-off step, not used yet.
const flowId = uid('rt_');
Rt.insertRoutine({ id: flowId, name: { en: 'Chase late renewals', ar: 'متابعة التجديدات المتأخرة' }, desk_id: 'licensing', owner: 'u_khalid', status: 'draft', trigger: { type: 'manual' }, check: [], steps: [{ id: 's1', type: 'set_field', field: 'status', value: 'late' }], faces: [], source: 'user', published_by: null, published_at: null } as any);
const FLOW = `routine:${flowId}`;

// ---- 1. Who may open, change and export it -------------------------------------------------------------------
{
  const tries = [
    await raw(OFFICER, 'GET', '/api/admin/processing'),
    await raw(OFFICER, 'GET', `/api/admin/processing/records/${encodeURIComponent(TASK)}`),
    await raw(OFFICER, 'PUT', '/api/admin/processing/profile', { legalName: 'Taken' }),
    await raw(OFFICER, 'PUT', `/api/admin/processing/records/${encodeURIComponent(TASK)}`, { basis: 'Taken' }),
    await raw(OFFICER, 'PUT', `/api/admin/processing/grounds/${encodeURIComponent(`conn:${far.id}`)}`, { ground: 'Taken' }),
    await raw(OFFICER, 'POST', '/api/admin/processing/versions', {}),
  ];
  check('an officer cannot open, change, save or export the records', tries.every((r) => r.status === 403), tries.map((r) => r.status));
  const aud = await view(AUDITOR);
  check('an auditor opens them, read only', aud.drafts.records.length > 0 && aud.canEdit === false, aud.canEdit);
  const audTries = [
    await raw(AUDITOR, 'PUT', '/api/admin/processing/profile', { legalName: 'Changed by an auditor' }),
    await raw(AUDITOR, 'PUT', `/api/admin/processing/records/${encodeURIComponent(TASK)}`, { basis: 'Changed by an auditor' }),
    await raw(AUDITOR, 'PUT', `/api/admin/processing/grounds/${encodeURIComponent(`conn:${far.id}`)}`, { ground: 'Changed by an auditor' }),
    await raw(AUDITOR, 'POST', '/api/admin/processing/versions', {}),
  ];
  check('an auditor cannot change the organisation, a record or a ground, or save a version', audTries.every((r) => r.status === 403) && !lines('processing.changed').length && !lines('processing.generated').length, audTries.map((r) => r.status));
  check('an administrator opens them and may change them', (await view(ADMIN)).canEdit === true);
}

// ---- 2. One record for each use, its facts from live settings, blanks "to complete" ---------------------------------
{
  const { drafts } = await view();
  const uses = listUses();
  check('there is one record for each use in the register', drafts.records.length === uses.length && uses.every((u) => drafts.records.some((r: any) => r.key === u.key)), [drafts.records.length, uses.length]);
  const three = [TASK, AGENT, FLOW].map((key) => drafts.records.find((r: any) => r.key === key));
  check('the three uses made here each have their record', three.every(Boolean), three.map((r) => r?.key));
  check('the record follows the field order of the records guideline', three.every((r) => r.fields.map((f: any) => f.id).join() === Pr.FIELD_ORDER.join()), three[0]?.fields.map((f: any) => f.id));
  const [task, ag, flow] = three;
  check('the organisation is blank: legal name, contact, country and laws are to complete', ['legalName', 'contact', 'country', 'regimes'].every((x) => drafts.profile.todo.includes(x)), drafts.profile.todo);
  check('a blank purpose, lawful basis, people concerned and retention show as "to complete"', ['purposes', 'basis', 'subjects', 'retention'].every((x) => task.todo.includes(x) && field(task, x).todo && !field(task, x).lines.length), task.todo);
  check('the desk task names its use, kind and desk', /Desk task/.test(en(field(task, 'use'))) && /·/.test(en(field(task, 'use'))), en(field(task, 'use')));
  const recips = task.recipients.map((r: any) => r.key);
  check('its recipients are the models its work went to, by connection', recips.includes(`conn:${far.id}`) && recips.includes(`conn:${near.id}`) && recips.includes(`conn:${own.id}`) && recips.includes(AGENT), recips);
  const farR = task.recipients.find((r: any) => r.key === `conn:${far.id}`);
  const nearR = task.recipients.find((r: any) => r.key === `conn:${near.id}`);
  check('where each model runs comes from its connection', farR.abroad === 'yes' && /Cloud outside/.test(farR.where.en) && nearR.abroad === 'no' && /Cloud in/.test(nearR.where.en), [farR, nearR]);
  check(
    "a person's own AI account is named by its kind, in English and Arabic, never by the name its owner gave it",
    task.recipients.some((r: any) => r.key === `conn:${own.id}` && r.name.en === "A person's own AI account (openai)" && r.name.ar === 'حساب ذكاء اصطناعي خاص بشخص (openai)' && !r.name.en.includes(staffName) && !r.name.ar.includes(staffName)),
    task.recipients.find((r: any) => r.key === `conn:${own.id}`),
  );
  check('every recipient has its name in both languages', drafts.records.every((r: any) => r.recipients.every((x: any) => typeof x.name?.en === 'string' && !!x.name.en && typeof x.name.ar === 'string' && !!x.name.ar)), task.recipients.map((r: any) => r.name));
  const recAr = task.fields.find((f: any) => f.id === 'recipients').lines.map((l: any) => l.ar).join(' | ');
  check("in Arabic, the recipients line names a person's own AI account in Arabic", recAr.includes('حساب ذكاء اصطناعي خاص بشخص (openai)') && !recAr.includes("A person's own AI account"), recAr);
  check('the kinds of data follow the highest data class its work handled', /data class Confidential/.test(en(field(task, 'categories'))) && /\[Check whether special categories/.test(en(field(task, 'categories'))), en(field(task, 'categories')));
  check('the outside agent in the cloud is a recipient whose place is not recorded', ag.recipients.some((r: any) => r.key === AGENT && r.abroad === 'unknown'), ag.recipients);
  check('the new workflow is not used yet and acts with no sign-off step', /Not used yet/.test(en(field(flow, 'period'))) && /Sullam acts/.test(en(field(flow, 'oversight'))), [en(field(flow, 'period')), en(field(flow, 'oversight'))]);
  const m = drafts.measures.map((x: any) => x.en).join('\n');
  check('the security measures read the egress mode as it is set', new RegExp(config.egress === 'local-only' ? 'local only' : 'Outgoing connections: open').test(m), m);
  check('they read the residency ceilings and every organisation connection that is switched on', /on this server or inside your network up to Secret/.test(m) && /cloud outside .* up to Internal/.test(m) && listConnections(false, null).filter((c) => c.enabled).every((c) => m.includes(`${c.name} (`)), m);
  check('they read the result of checking the activity record and the way people sign in', /checked on \d{4}-\d{2}-\d{2}: \d+ entries, unbroken/.test(m) && /Sign-in/.test(m), m);
  // The administrator fills the organisation and the record.
  const p = await raw(ADMIN, 'PUT', '/api/admin/processing/profile', { legalName: 'Wadi Al Noor Municipality', legalName_ar: 'بلدية وادي النور', contact: 'Privacy office, privacy@example.org', contact_ar: 'مكتب الخصوصية، privacy@example.org', country: 'AE', regimes: ['uae', 'difc'] });
  check('the organisation is saved, its blanks are gone, and the change is a ledger line naming who', p.status === 200 && p.body.drafts.profile.todo.length === 0 && lines('processing.changed', 'profile').at(-1)?.actor === ADMIN && /Aisha/.test(lines('processing.changed', 'profile').at(-1)?.summary), p.body?.drafts?.profile);
  const badCountry = await raw(ADMIN, 'PUT', '/api/admin/processing/profile', { country: 'XX' });
  const badRegime = await raw(ADMIN, 'PUT', '/api/admin/processing/profile', { regimes: ['mars'] });
  check('an unknown country or law is refused, in both languages', badCountry.status === 400 && badRegime.status === 400 && !!badCountry.body.error_ar, [badCountry.status, badRegime.status]);
  const after = await rec(TASK);
  check('with the home country set, the place names it', /Cloud outside the UAE/.test(after.recipients.find((r: any) => r.key === `conn:${far.id}`).where.en), after.recipients);
  const w = await raw(ADMIN, 'PUT', `/api/admin/processing/records/${encodeURIComponent(TASK)}`, { basis: 'Performing a task in the public interest', subjects: 'Licence applicants', subjects_ar: 'طالبو الرخص', retention: 'Five years after the licence ends' });
  check('the administrator writes the lawful basis, the people concerned and retention; those are no longer to complete', w.status === 200 && !w.body.record.todo.includes('basis') && !w.body.record.todo.includes('subjects') && !w.body.record.todo.includes('retention') && w.body.record.todo.includes('purposes'), w.body?.record?.todo);
  const l = lines('processing.changed', TASK);
  check('the change is one ledger line naming who and which fields', l.length === 1 && l[0].actor === ADMIN && /lawful basis/.test(l[0].summary) && l[0].after.basis.startsWith('Performing'), l);
  const one = await as(AUDITOR, 'GET', `/api/admin/processing/records/${encodeURIComponent(TASK)}`);
  check('an auditor reads the record, what was written and its changes', one.fields.basis.startsWith('Performing') && one.history.length === 1 && one.history[0].by.id === ADMIN, one.history);
  await as(ADMIN, 'PUT', `/api/admin/register/${encodeURIComponent(TASK)}`, { purpose: 'Reviews new licence applications.' });
  check('the purpose is the one written in the register of AI uses', en(field(await rec(TASK), 'purposes')) === 'Reviews new licence applications.' && !(await rec(TASK)).todo.includes('purposes'));
}

// ---- 3. Transfers outside the home country, with their ground -------------------------------------------------------
{
  const before = await rec(TASK);
  const t = en(field(before, 'transfers'));
  check('a model outside the home country is in the transfers, with "no ground recorded"', t.includes('Faraway Cloud (Cloud outside the UAE): no ground recorded') && !t.includes('Nearby Cloud'), t);
  check('an outside agent whose place is not recorded is in the transfers, to check', /Check reviewer .*check where it runs; no ground recorded/.test(t), t);
  const g = await raw(ADMIN, 'PUT', `/api/admin/processing/grounds/${encodeURIComponent(`conn:${far.id}`)}`, { ground: 'Standard contract clauses, signed 2026-03-01', ground_ar: 'بنود تعاقدية نموذجية، وُقّعت في 2026-03-01' });
  const t2 = en(field(await rec(TASK), 'transfers'));
  check('once recorded, the ground is shown with the transfer', g.status === 200 && t2.includes('Faraway Cloud (Cloud outside the UAE): Standard contract clauses, signed 2026-03-01'), t2);
  check('recording a ground is a ledger line naming who', lines('processing.changed', `ground:conn:${far.id}`).at(-1)?.actor === ADMIN);
  const odd = await raw(ADMIN, 'PUT', `/api/admin/processing/grounds/${encodeURIComponent('anything:else')}`, { ground: 'x' });
  check('a ground is kept only against a model, agent, connector or system', odd.status === 404, odd.status);
}

// ---- 4. The impact-assessment draft ----------------------------------------------------------------------------
{
  const task = await rec(TASK);
  const ids = task.assessment.headings.map((h: any) => h.id);
  check('the draft has the headings of the element lists, facts first, then the four for the DPO', ids.join() === 'description,purposes,basis,data,recipients,technology,why,measures,necessity,proportionality,risks,mitigation', ids);
  const judged = task.assessment.headings.filter((h: any) => h.judgement);
  check('necessity, proportionality, risks and measures to address them are left empty', judged.map((h: any) => h.id).join() === 'necessity,proportionality,risks,mitigation' && judged.every((h: any) => h.lines.length === 0), judged);
  check('the factual headings are filled', task.assessment.headings.filter((h: any) => !h.judgement).every((h: any) => h.lines.length > 0));
  const tech = task.assessment.headings.find((h: any) => h.id === 'technology').lines.map((l: any) => `${l.en} | ${l.ar}`).join(' | ');
  check("the models a use called are named by their alias, a person's own AI account by its kind and model only", tech.includes('Faraway model (far-1)') && tech.includes("A person's own AI account (openai) · mine-1") && !tech.includes(staffName), tech);
  check('handling Confidential data indicates an assessment', task.assessment.needed && task.assessment.triggers.includes('sensitive'), task.assessment);
  const flow = await rec(FLOW);
  check('a workflow not used yet that acts before a person approves: a new technology and automated processing', flow.assessment.triggers.includes('new') && flow.assessment.triggers.includes('automated') && !flow.assessment.triggers.includes('sensitive'), flow.assessment.triggers);
  const T = Pr.triggersOf;
  check('nothing indicates an assessment for Internal work, in use for over a year, that a person approves', T({ highestClass: 'internal', special: '', firstUsed: '2020-01-01T00:00:00Z', oversight: 'approve' }, day).length === 0);
  check('special categories an administrator names are sensitive data', T({ highestClass: 'internal', special: 'yes', firstUsed: '2020-01-01T00:00:00Z', oversight: 'person' }, day).join() === 'sensitive');
  check('first used less than a year ago is newly adopted; a year and more is not', T({ highestClass: null, special: '', firstUsed: '2026-06-01', oversight: 'person' }, '2026-12-11').join() === 'new' && T({ highestClass: null, special: '', firstUsed: '2025-12-11', oversight: 'person' }, '2026-12-11').length === 0);
  await as(ADMIN, 'PUT', `/api/admin/processing/records/${encodeURIComponent(TASK)}`, { necessity: 'The DPO wrote this.' });
  const filled = (await rec(TASK)).assessment.headings.find((h: any) => h.id === 'necessity');
  check('what the DPO writes goes under its heading; Sullam writes none', filled.lines[0].en === 'The DPO wrote this.', filled);
  await as(ADMIN, 'PUT', `/api/admin/processing/records/${encodeURIComponent(TASK)}`, { necessity: '' });
}

// ---- 5. Versions, sign-off and the ledger -----------------------------------------------------------------------
let v1 = 0;
{
  const made = await raw(ADMIN, 'POST', '/api/admin/processing/versions', { note: 'First draft for the DPO' });
  v1 = made.body?.version;
  const gen = lines('processing.generated').at(-1);
  check('saving makes version 1, a ledger line naming who, how many records and what is left', made.status === 200 && v1 === 1 && gen?.actor === ADMIN && gen.version === 1 && /Aisha.* saved version 1 /.test(gen.summary) && gen.records > 0, gen);
  const audSign = await raw(AUDITOR, 'POST', `/api/admin/processing/versions/${v1}/signoff`, {});
  check('an auditor cannot sign it off', audSign.status === 403 && !lines('processing.signed').length, audSign.status);
  const signed = await raw(ADMIN, 'POST', `/api/admin/processing/versions/${v1}/signoff`, { note: 'Checked with counsel.' });
  const sl = lines('processing.signed').at(-1);
  check('a named administrator signs it off, and that is a ledger line', signed.status === 200 && sl?.actor === ADMIN && sl.version === 1 && /Aisha.* signed off version 1 /.test(sl.summary) && signed.body.versions[0].signedBy.id === ADMIN, sl);
  const again = await raw(ADMIN, 'POST', `/api/admin/processing/versions/${v1}/signoff`, {});
  check('a version is signed off once', again.status === 409 && lines('processing.signed').length === 1, again.status);
  // Two sign-offs at once. The handler reads signed_at, then awaits the request body, so both requests pass that
  // read before either writes; only the guarded update inside the transaction lets exactly one of them sign.
  const v2 = (await raw(ADMIN, 'POST', '/api/admin/processing/versions', { note: 'For two sign-offs at once' })).body?.version;
  const signedBefore = lines('processing.signed').length;
  const both = await Promise.all([raw(ADMIN, 'POST', `/api/admin/processing/versions/${v2}/signoff`, {}), raw(ADMIN, 'POST', `/api/admin/processing/versions/${v2}/signoff`, { note: 'second' })]);
  const late = both.find((x) => x.status === 409);
  check(
    'two sign-offs at once: one is signed, the other gets 409 in both languages and writes no line',
    !!v2 && both.map((x) => x.status).sort().join() === '200,409' && !!late?.body?.error_ar && lines('processing.signed').length === signedBefore + 1 && lines('processing.signed', `version:${v2}`).length === 1,
    both.map((x) => x.status),
  );
  const none = await raw(ADMIN, 'POST', '/api/admin/processing/versions/99/signoff', {});
  const del = await raw(ADMIN, 'DELETE', `/api/admin/processing/versions/${v1}`);
  check('there is no version 99, and no way to delete a version', none.status === 404 && del.status === 404 && all<any>('SELECT version FROM processing_versions').length === 2, [none.status, del.status]);
}

// ---- 6. Five years after the processing ends --------------------------------------------------------------------
{
  check('a record is kept five years after its processing ends', Pr.keepUntil('2026-12-11') === '2031-12-11' && Pr.keepUntil('2024-02-29') === '2029-02-28' && Pr.keepUntil(null) === null);
  await as(ADMIN, 'PUT', `/api/admin/register/${encodeURIComponent(FLOW)}`, { status: 'retired', reason: 'The renewals team stopped using it.' });
  const r = await rec(FLOW);
  check('retiring the use ends its processing today; the record stays, kept for five years', r?.ended === true && r.endedOn === day && r.keepUntil === Pr.keepUntil(day) && /Ended on/.test(en(field(r, 'period'))), r && [r.ended, r.endedOn, r.keepUntil]);
  // 29 February has no match six years back, so on that day count from the 28th.
  const md = day.slice(4) === '-02-29' ? '-02-28' : day.slice(4);
  const old = `${Number(day.slice(0, 4)) - 6}${md}`;
  const recent = `${Number(day.slice(0, 4)) - 4}${md}`;
  await as(ADMIN, 'PUT', `/api/admin/processing/records/${encodeURIComponent(FLOW)}`, { endedOn: recent });
  check('ended four years ago: still listed', !!(await rec(FLOW)), recent);
  await as(ADMIN, 'PUT', `/api/admin/processing/records/${encodeURIComponent(FLOW)}`, { endedOn: old });
  check('ended six years ago: no longer listed', !(await rec(FLOW)), old);
  const kept = await as(AUDITOR, 'GET', `/api/admin/processing/versions/${v1}/export?format=json&lang=en`);
  check('the version saved before still holds it', kept.records.some((x: any) => x.key === FLOW), kept.records.map((x: any) => x.key));
  const future = await raw(ADMIN, 'PUT', `/api/admin/processing/records/${encodeURIComponent(FLOW)}`, { endedOn: '2999-01-01' });
  check('an end of processing in the future is refused', future.status === 400 && !!future.body.error_ar, future.status);
  await as(ADMIN, 'PUT', `/api/admin/processing/records/${encodeURIComponent(FLOW)}`, { endedOn: '' });
  Rt.deleteRoutine(flowId);
  const gone = await rec(FLOW);
  check('a workflow deleted from Sullam keeps its record, ended', !!gone && gone.ended === true, gone && [gone.ended, gone.endedOn]);
}

// ---- 7. The exports ---------------------------------------------------------------------------------------------
{
  const people = listPeople().flatMap((p) => [p.name, p.name_ar]).filter((n: any) => typeof n === 'string' && n.length > 5) as string[];
  const before = lines('processing.exported').length;
  const got: Record<string, { status: number; name: string; type: string; text: string; buf: Buffer }> = {};
  for (const format of ['docx', 'csv', 'json'])
    for (const lang of ['en', 'ar']) {
      const f = await file(AUDITOR, `/api/admin/processing/versions/${v1}/export?format=${format}&lang=${lang}`);
      got[`${format}-${lang}`] = { ...f, text: format === 'docx' ? (f.status === 200 ? await docXml(f.buf) : '') : f.buf.toString('utf8') };
    }
  const all6 = Object.values(got);
  check('an auditor exports Word, CSV and JSON in English and Arabic', all6.every((f) => f.status === 200), Object.entries(got).map(([x, f]) => [x, f.status]));
  check('each file is named with its version, its date and its language', Object.entries(got).every(([x, f]) => f.name === `sullam-privacy-records-v1-${day}-${x.split('-')[1]}.${x.split('-')[0]}`), all6.map((f) => f.name));
  const ex = lines('processing.exported').slice(before);
  check('each export is a ledger line naming who, the version, the format and the language', ex.length === 6 && ex.every((l) => l.actor === AUDITOR && l.version === 1) && new Set(ex.map((l) => `${l.format}-${l.lang}`)).size === 6, ex.map((l) => [l.actor, l.format, l.lang]));
  check('every file says it is a draft for the DPO and not legal advice', ['docx-en', 'csv-en', 'json-en'].every((x) => got[x].text.includes('Draft for the DPO; not legal advice')) && ['docx-ar', 'csv-ar', 'json-ar'].every((x) => got[x].text.includes('مسودة لمسؤول حماية البيانات')));
  check('every file carries its version and date', all6.every((f) => f.text.includes(day)) && JSON.parse(got['json-en'].text).version === 1 && /Version 1, saved on/.test(got['docx-en'].text), JSON.parse(got['json-en'].text).version_date);
  const js = JSON.parse(got['json-en'].text);
  check('the JSON holds every record in the version, with its assessment draft', js.records.length === all<any>('SELECT json_array_length(content_json, \'$.records\') AS n FROM processing_versions WHERE version = 1')[0].n && js.records.every((r: any) => r.impact_assessment.headings.length === 12), js.records.length);
  const jt = js.records.find((r: any) => r.key === TASK);
  check('a judgement heading is exported empty, for the DPO', jt.impact_assessment.headings.filter((h: any) => h.for_the_dpo).every((h: any) => h.text.length === 0));
  const flowJs = js.records.find((r: any) => r.key === FLOW);
  check('a blank required field is exported as "To complete"', flowJs.basis === 'To complete' && flowJs.to_complete.includes('Lawful basis'), flowJs.basis);
  const rows = got['csv-en'].text.trim().split('\r\n');
  check('the CSV has a heading and one line for each record', rows.length === js.records.length + 1 && /"Version","Version date","Note","Key","Use"/.test(rows[0]) && /Transfers outside the home country/.test(rows[0]), rows[0]);
  check('the Arabic CSV and JSON have Arabic headings and words', /"الإصدار","تاريخ الإصدار"/.test(got['csv-ar'].text) && /يُستكمل/.test(got['csv-ar'].text) && JSON.parse(got['json-ar'].text).columns.basis === 'الأساس النظامي', got['csv-ar'].text.split('\r\n')[0]);
  check('the Word file has the organisation, the measures, the records and the assessments', /Wadi Al Noor Municipality/.test(got['docx-en'].text) && /Security measures/.test(got['docx-en'].text) && /Records of processing/.test(got['docx-en'].text) && /Impact assessments/.test(got['docx-en'].text) && /\[For the DPO to write\]/.test(got['docx-en'].text));
  const ar = got['docx-ar'].text;
  const paras = ar.match(/<w:p>(?:(?!<\/w:p>).)*<w:t[ >](?:(?!<\/w:p>).)*<\/w:p>/g) || [];
  check('the Arabic Word file reads right to left: every paragraph and table', paras.length > 20 && paras.every((x) => x.includes('<w:bidi/>')) && (ar.match(/<w:tbl>/g) || []).length === (ar.match(/<w:bidiVisual\/>/g) || []).length, paras.find((x) => !x.includes('<w:bidi/>'))?.slice(0, 300));
  check('in Arabic, names, dates and numbers are kept in their own order', ar.includes(`⁨${day}⁩`) && ar.includes('⁨Faraway Cloud⁩') && /الإصدار ⁨1⁩/.test(ar), ar.slice(ar.indexOf('الإصدار'), ar.indexOf('الإصدار') + 120));
  // A `)` closing an Arabic bracket must stay outside the isolate, or Word draws two `)` and no `(`.
  const difc = ar.indexOf('مركز دبي المالي العالمي');
  check('in Arabic, the laws that apply keep their brackets: the closing one is outside the isolate', difc > 0 && ar.includes('⁨10⁩)'), ar.slice(difc, difc + 160));
  // A bracket inside a left-to-right isolate is not mirrored, so an isolate holding one bracket of a pair shows it the
  // wrong way round. Every isolate in the Arabic Word file holds both brackets of a pair or neither.
  const balanced = (x: string) => (x.match(/\(/g) || []).length === (x.match(/\)/g) || []).length;
  const isolates = [...ar.matchAll(/⁨([^⁩]*)⁩/g)].map((m) => m[1]);
  check('every isolate in the Arabic Word file has balanced brackets', isolates.length > 20 && isolates.every(balanced), isolates.filter((x) => !balanced(x)));
  const arFiles = ['docx-ar', 'csv-ar', 'json-ar'].map((x) => got[x].text);
  check("every Arabic file names a person's own AI account in Arabic, among the recipients too", arFiles.every((x) => x.includes('حساب ذكاء اصطناعي خاص بشخص') && !x.includes('own AI account')) && got['csv-ar'].text.includes('نموذج ذكاء اصطناعي: حساب ذكاء اصطناعي خاص بشخص (openai)'), ar.slice(ar.indexOf('خاص بشخص') - 80, ar.indexOf('خاص بشخص') + 120));
  const cases: [string, string][] = [
    ['الجهة (login.example.ae)', 'الجهة \\(⁨login\\.example\\.ae⁩\\)'],
    ['المادة 25(2)', 'المادة ⁨25\\(2\\)⁩'],
    ['حساب ذكاء اصطناعي خاص بشخص (openai) · mine-1', 'حساب ذكاء اصطناعي خاص بشخص \\(⁨openai⁩\\)⁨ · mine\\-1⁩'],
    ['عربي (ABC) DEF', 'عربي \\(⁨ABC⁩\\)⁨ DEF⁩'],
    ['نموذج: Faraway model (far-1)', 'نموذج: ⁨Faraway model \\(far\\-1\\)⁩'],
  ];
  check(
    'a bracket whose partner is outside a Latin run stays outside its isolate; a pair inside one stays inside',
    cases.every(([x, want]) => Pr.mdt(x, 'ar') === want),
    cases.map(([x]) => Pr.mdt(x, 'ar')),
  );
  const enAll = ['docx-en', 'csv-en', 'json-en'].map((x) => got[x].text).join('\n');
  const arAll = ['docx-ar', 'csv-ar', 'json-ar'].map((x) => got[x].text).join('\n');
  check('no file says the organisation complies', !/\bcompl(y|ies|iant|iance)\b/i.test(enAll) && !/ممتثل|امتثال/.test(arAll), (enAll.match(/.{60}\bcompl\w*.{60}/i) || [])[0]);
  const both = enAll + arAll;
  check('no message text and no file name: no prompt, answer, step title or the scan it named', !both.includes(MARK) && !both.includes(FILE), both.slice(Math.max(0, both.indexOf(MARK) - 200), both.indexOf(MARK) + 50));
  const named = people.filter((n) => both.includes(n));
  check("no person's name: not the people who used or own the uses, saved or signed it off, nor one in an account's name", named.length === 0, named);
  check('the work that would have leaked was really there', !!j1.id && !!j2.id && String((S.getJob(j1.id) as any)?.prompt || '').includes(MARK));
  const missing = await raw(AUDITOR, 'GET', '/api/admin/processing/versions/7/export?format=csv&lang=en');
  check('there is no export of a version that was never saved', missing.status === 404, missing.status);
}

k.done('processing-check');
