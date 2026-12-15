// The register of AI uses (issue 279), end to end on the sample pack: it lists every desk task, workflow and outside
// agent, and the kinds of standing goal people have, each with how closely a person checks it and the highest data
// class its work has seen; a new workflow shows "no purpose recorded" until an administrator writes one; a change
// of tier, owner or status needs a reason and is a register.changed line in the ledger naming who and why; the
// suggested tier and the flags follow the facts; the export, in CSV and JSON, English and Arabic, holds every use and
// no message text; administrators and auditors open it, only administrators change it, nobody else opens it.
// Usage: SULLAM_DEMO_FAST=1 node --import tsx scripts/register-check.mts
import { bootKit } from './kit.mts';

const k = await bootKit();
const { check, raw, as } = k;
const { all, uid } = await import('../server/db.ts');
const { record } = await import('../server/ledger.ts');
const S = await import('../server/agent/store.ts');
const Desk = await import('../server/desks/store.ts');
const Rt = await import('../server/routines/store.ts');
const { saveAgent, listAgents } = await import('../server/agents/store.ts');
const Res = await import('../server/resident/store.ts');
const { suggestTier } = await import('../server/admin/register.ts');

const ADMIN = 'u_aisha';
const AUDITOR = 'u_omar';
const STAFF = 'u_noura';
// In every message, prompt, answer and goal brief made here. No export may hold it.
const MARK = 'quokka-lantern';
const lines = (key: string) => all<any>("SELECT actor, summary, data_json FROM ledger WHERE action = 'register.changed' AND subject = ? ORDER BY seq", key).map((r) => ({ actor: r.actor, summary: r.summary, ...JSON.parse(r.data_json) }));
const view = async (user = ADMIN) => (await as(user, 'GET', '/api/admin/register')) as { uses: any[]; canEdit: boolean; people: any[] };
const row = async (key: string, user = ADMIN) => (await view(user)).uses.find((u) => u.key === key);
const put = (key: string, body: any, user = ADMIN) => raw(user, 'PUT', `/api/admin/register/${encodeURIComponent(key)}`, body);

// ---- things to find -------------------------------------------------------------------------------------
// A conversation and a desk job that handled Confidential information with a named model and a tool that sends.
const talk = await k.chat(STAFF, `Please remember ${MARK}.`);
const deskJob = S.insertJob({ user_id: 'u_khalid', desk_id: 'licensing', task_id: 'new-licence-review', title: `Review ${MARK}`, prompt: `Review the file about ${MARK}`, origin: 'desk', rung: 'watch', data_class: 'confidential' });
S.updateJob(deskJob.id, { alias: { id: 'al_check', name: 'Check model', model: 'check-model-1', kind: 'openai', reason: 'check' }, final_text: `Answer about ${MARK}` } as any);
S.insertStep({ jobId: deskJob.id, kind: 'tool', tool: 'send_letter', title: `Send the letter about ${MARK}`, status: 'done' } as any);
// An outside agent in the cloud that may act without asking, and one call to it from that Confidential job.
const agent = saveAgent({ name: 'Check reviewer', kind: 'a2a', url: 'https://agents.example.org/a2a', headers: {}, config: {}, residency: 'cloud', maxClass: 'internal', desks: [], roles: [], risk: 'external', askFirst: false, timeoutS: 60, description: '', enabled: false, createdBy: ADMIN } as any);
record({ actor: 'u_khalid', actorType: 'agent', action: 'agents.delegated', subject: agent.id, jobId: deskJob.id, summary: 'Sullam asked Check reviewer.', data: { agent: agent.name } });
// A person's standing goal that watches nothing: its brief must never leave the person.
Res.insertGoal({ userId: 'u_sara', title: `Goal ${MARK}`, brief: `Keep an eye on ${MARK}`, when: { kind: 'daily', at: '08:00' } as any });

// ---- 1. Who may open it -----------------------------------------------------------------------------------
{
  const staff = await raw(STAFF, 'GET', '/api/admin/register');
  const staffOne = await raw(STAFF, 'GET', `/api/admin/register/${encodeURIComponent('task:licensing:renewal-decision')}`);
  const staffExport = await raw(STAFF, 'GET', '/api/admin/register/export?format=csv&lang=en');
  const staffPut = await put('task:licensing:renewal-decision', { purpose: 'Taken', reason: 'x' }, STAFF);
  check('a person without the admin or auditor role cannot open, export or change the register', [staff, staffOne, staffExport, staffPut].every((r) => r.status === 403), [staff.status, staffOne.status, staffExport.status, staffPut.status]);
  const aud = await view(AUDITOR);
  check('an auditor opens it, read only, without the list of people to pick from', aud.uses.length > 0 && aud.canEdit === false && aud.people.length === 0, { canEdit: aud.canEdit, people: aud.people.length });
  const audPut = await put('task:licensing:renewal-decision', { purpose: 'Changed by an auditor' }, AUDITOR);
  check('an auditor cannot change it', audPut.status === 403 && !lines('task:licensing:renewal-decision').length, audPut.status);
  const adm = await view(ADMIN);
  const service = all<any>("SELECT id FROM users WHERE roles_json LIKE '%\"service\"%'").map((u) => u.id);
  check('an administrator opens it and may change it, choosing owners among people (not integration accounts)', adm.canEdit === true && adm.people.some((p) => p.id === STAFF) && !adm.people.some((p) => service.includes(p.id)), adm.people.map((p) => p.id));
}

// ---- 2. Every desk task, workflow and outside agent, with oversight and data seen ------------------------------
{
  const { uses } = await view();
  const keys = new Set(uses.map((u) => u.key));
  const tasks = Desk.listDesks().flatMap((d) => Desk.listTasks(d.id).map((t) => `task:${d.id}:${t.id}`));
  const flows = Rt.listRoutineRows().map((r) => `routine:${r.id}`);
  const agents = listAgents().map((a) => `agent:${a.id}`);
  const missing = [...tasks, ...flows, ...agents].filter((x) => !keys.has(x));
  check('every desk task, workflow and outside agent has a row', tasks.length > 3 && flows.length > 3 && agents.length >= 1 && missing.length === 0, missing);
  check('every row says how a person checks it and the highest data class seen (or none yet)', uses.every((u) => ['person', 'approve', 'after'].includes(u.oversight) && 'highestClass' in u), uses.filter((u) => !['person', 'approve', 'after'].includes(u.oversight)).map((u) => u.key));
  const task = uses.find((u) => u.key === 'task:licensing:new-licence-review');
  check('a desk task at Watch: a person does the work; its owner is the desk owner', task?.oversight === 'person' && task.derivedOwner?.id === 'u_khalid' && task.owner?.id === 'u_khalid', task);
  check('its work shows the Confidential data, the model and the tool it used', ['confidential', 'secret'].includes(task?.highestClass) && task.models.includes('Check model (check-model-1)') && task.tools.includes('send_letter') && task.jobs >= 1, task);
  check('Confidential data and a tool that sends out suggest a High tier, with both reasons', task?.suggested.tier === 'high' && task.suggested.reasons.some((r: any) => /Confidential|Secret/.test(r.en) && /«/.test(r.ar)) && task.suggested.reasons.some((r: any) => /outside/.test(r.en)), task?.suggested);
  Desk.setTaskRung('licensing', 'renewal-decision', 'act');
  const acting = await row('task:licensing:renewal-decision');
  check('a desk task at Act and report: Sullam acts and a person reviews afterwards, and that raises the suggestion', acting?.oversight === 'after' && acting.suggested.reasons.some((r: any) => /without a person/.test(r.en)), acting);
  Desk.setTaskRung('licensing', 'renewal-decision', 'draft');
  check('at Draft: a person approves each step', (await row('task:licensing:renewal-decision'))?.oversight === 'approve');
  const ag = await row(`agent:${agent.id}`);
  check('the outside agent: owner who added it, acts without asking, reaches outside, and the data of the work that called it', ag?.derivedOwner?.id === ADMIN && ag.oversight === 'after' && ag.suggested.tier === 'high' && ['confidential', 'secret'].includes(ag.highestClass) && /agents\.example\.org/.test(ag.mayUse.map((m: any) => m.en).join()), ag);
  const goals = await row('goals:schedule');
  check('standing goals are one row per kind, with no owner of their own and no goal title', !!goals && goals.flags.includes('no_owner') && goals.derivedOwner === null && !JSON.stringify(goals).includes(MARK), goals);
}

// ---- 3. A new workflow: "no purpose recorded" until an administrator writes one ------------------------------
const flowId = uid('rt_');
Rt.insertRoutine({ id: flowId, name: { en: 'Chase late renewals', ar: 'متابعة التجديدات المتأخرة' }, desk_id: 'licensing', owner: 'u_khalid', status: 'draft', trigger: { type: 'manual' }, check: [], steps: [{ id: 's1', type: 'set_field', field: 'status', value: 'late' }], faces: [], source: 'user', published_by: null, published_at: null } as any);
const FLOW = `routine:${flowId}`;
{
  const r = await row(FLOW);
  check('a new workflow shows up at once, with no purpose recorded', !!r && r.flags.includes('no_purpose') && r.status === 'review' && r.owner?.id === 'u_khalid', r);
  check('a workflow that changes records with no sign-off step acts on its own', r?.oversight === 'after' && r.suggested.tier === 'medium', r);
  const w = await put(FLOW, { purpose: 'Reminds licence holders whose renewal is late.', purpose_ar: 'يذكّر أصحاب الرخص المتأخرين في التجديد.' });
  check('writing a purpose needs no reason, and clears the flag', w.status === 200 && !w.body.use.flags.includes('no_purpose'), w.body);
  const l = lines(FLOW);
  check('it is one ledger line naming who changed the purpose', l.length === 1 && l[0].actor === ADMIN && /Aisha/.test(l[0].summary) && l[0].after.purpose.startsWith('Reminds'), l);
  const same = await put(FLOW, { purpose: 'Reminds licence holders whose renewal is late.' });
  check('saving the same thing again writes nothing', same.status === 200 && lines(FLOW).length === 1, lines(FLOW).length);
}

// ---- 4. Tier, status and owner: who and why -------------------------------------------------------------------
{
  const noWhy = await put(FLOW, { tier: 'high' });
  check('changing the tier without a reason is refused, in both languages', noWhy.status === 400 && !!noWhy.body.error && !!noWhy.body.error_ar && lines(FLOW).length === 1, noWhy);
  const badTier = await put(FLOW, { tier: 'extreme', reason: 'x' });
  const badOwner = await put(FLOW, { owner: 'u_nobody', reason: 'x' });
  const badDate = await put(FLOW, { reviewDue: '2026-02-30' });
  check('an unknown tier, owner or date is refused', badTier.status === 400 && badOwner.status === 400 && badDate.status === 400 && !!badDate.body.error_ar, [badTier.status, badOwner.status, badDate.status]);
  const tier = await put(FLOW, { tier: 'high', reason: 'It changes licence records on its own.' });
  const l = lines(FLOW).at(-1);
  check('changing the tier writes a ledger line naming who and why, with before and after', tier.status === 200 && l?.actor === ADMIN && l.reason === 'It changes licence records on its own.' && l.before.tier === null && l.after.tier === 'high' && /risk tier not rated → High/.test(l.summary) && /Why: It changes/.test(l.summary), l);
  const low = await put(FLOW, { tier: 'low', reason: 'Testing the flag.' });
  check('a tier lower than the suggestion is flagged', low.body.use.flags.includes('tier_below'), low.body.use.flags);
  await put(FLOW, { tier: 'high', reason: 'Back to high.' });
  const late = await put(FLOW, { reviewedOn: '2020-01-01', reviewDue: '2020-06-01' });
  check('a review date in the past is flagged as overdue', late.status === 200 && late.body.use.flags.includes('review_overdue'), late.body.use.flags);
  const backwards = await put(FLOW, { reviewedOn: '2026-06-01', reviewDue: '2026-01-01' });
  check('the next review cannot come before the last', backwards.status === 400, backwards.status);
  const owner = await put(FLOW, { owner: STAFF, reason: 'Noura runs the renewals queue.' });
  check('naming an accountable owner needs a reason and replaces the desk owner', owner.status === 200 && owner.body.use.owner.id === STAFF && owner.body.use.derivedOwner.id === 'u_khalid' && lines(FLOW).at(-1).after.owner === STAFF, owner.body.use);
  const ok = await put(FLOW, { status: 'approved', reviewDue: new Date(Date.now() + 365 * 86400000).toISOString().slice(0, 10), reason: 'Reviewed with the section head.' });
  check('marking it approved stamps today as the last review', ok.status === 200 && ok.body.use.status === 'approved' && ok.body.use.reviewedOn === new Date().toISOString().slice(0, 10) && !ok.body.use.flags.length, ok.body.use);
  const bare = await put('task:licensing:new-licence-review', { status: 'approved', reason: 'x' });
  check('a use cannot be marked approved without a purpose and a tier', bare.status === 400 && !!bare.body.error_ar, bare);
  const retire = await put(FLOW, { status: 'retired', reason: 'The renewals team stopped using it.' });
  const last = lines(FLOW).at(-1);
  check('marking it retired writes a ledger line naming who and why', retire.status === 200 && last.actor === ADMIN && last.after.status === 'retired' && last.reason === 'The renewals team stopped using it.' && /status approved → retired/.test(last.summary), last);
  check('a retired use is not flagged, and nothing stops it working', retire.body.use.flags.length === 0 && Rt.getRoutine(flowId)?.status === 'draft', retire.body.use);
  const one = await as(AUDITOR, 'GET', `/api/admin/register/${encodeURIComponent(FLOW)}`);
  check('an auditor reads every change to one use, newest first, with who and why', one.history.length === lines(FLOW).length && one.history[0].reason === 'The renewals team stopped using it.' && one.history[0].by.id === ADMIN, one.history.slice(0, 2));
  const unknown = await put('routine:no-such-workflow', { purpose: 'x' });
  check('there is no row for something Sullam does not have', unknown.status === 404, unknown.status);
}

// ---- 5. The suggestion on its own ---------------------------------------------------------------------------
{
  check('nothing risky suggests Low', suggestTier({ seen: 'internal', outside: false, alone: false }).tier === 'low');
  check('one reason suggests Medium, two High, Secret High by itself', suggestTier({ seen: 'internal', outside: true, alone: false }).tier === 'medium' && suggestTier({ seen: 'confidential', outside: false, alone: true }).tier === 'high' && suggestTier({ seen: 'secret', outside: false, alone: false }).tier === 'high');
  check('an agent that may be sent Confidential data counts too', suggestTier({ seen: null, may: 'confidential', outside: false, alone: false }).reasons.some((r) => /May be sent Confidential/.test(r.en)));
}

// ---- 6. The export: every use, both languages, no message text ------------------------------------------------
await put('task:licensing:renewal-decision', { purpose: '=HYPERLINK("http://example.org","x")' });
{
  const { uses } = await view();
  const csv = await raw(AUDITOR, 'GET', '/api/admin/register/export?format=csv&lang=en');
  const csvAr = await raw(AUDITOR, 'GET', '/api/admin/register/export?format=csv&lang=ar');
  const js = await raw(ADMIN, 'GET', '/api/admin/register/export?format=json&lang=en');
  const jsAr = await raw(ADMIN, 'GET', '/api/admin/register/export?format=json&lang=ar');
  check('the export comes as files to save', [csv, csvAr, js, jsAr].every((r) => r.status === 200 && /attachment; filename="sullam-ai-uses-/.test(r.headers.get('content-disposition') || '')) && /text\/csv/.test(csv.type) && /json/.test(js.type), [csv, csvAr, js, jsAr].map((r) => [r.status, r.headers.get('content-disposition')]));
  const rows = csv.text.trim().split('\r\n');
  check('the CSV has a heading and one line for each use', rows.length === uses.length + 1 && /"Key","Kind","Name"/.test(rows[0]) && /Highest data class seen/.test(rows[0]) && /Needs attention/.test(rows[0]), [rows.length, uses.length, rows[0]]);
  check('every use is in each file', uses.every((u) => csv.text.includes(`"${u.key}"`) && csvAr.text.includes(`"${u.key}"`)) && js.body.uses.length === uses.length && jsAr.body.uses.length === uses.length);
  check('the Arabic files have Arabic headings and words', /"المعرّف","النوع","الاسم"/.test(csvAr.text) && /قيد المراجعة/.test(csvAr.text) && /خارج الخدمة/.test(csvAr.text) && jsAr.body.lang === 'ar' && jsAr.body.columns.purpose === 'الغرض', csvAr.text.split('\r\n')[0]);
  const flow = js.body.uses.find((u: any) => u.key === FLOW);
  check('a row carries owner, purpose, tier, status, oversight and the reason for the suggestion', flow?.owner === 'Noura Al Shamsi' && flow.purpose.startsWith('Reminds') && flow.risk_tier === 'High' && flow.status === 'Retired' && flow.oversight === 'Sullam acts, a person reviews afterwards' && flow.suggested_because.length > 0, flow);
  const flowAr = jsAr.body.uses.find((u: any) => u.key === FLOW);
  check('in Arabic: the Arabic purpose and name first, the English purpose beside', flowAr?.purpose.startsWith('يذكّر') && flowAr.purpose_other.startsWith('Reminds') && flowAr.name === 'متابعة التجديدات المتأخرة' && flowAr.risk_tier === 'مرتفع', flowAr);
  const all4 = csv.text + csvAr.text + js.text + jsAr.text;
  check('no message text: no prompt, answer, conversation or goal brief', !all4.includes(MARK), all4.slice(all4.indexOf(MARK) - 200, all4.indexOf(MARK) + 50));
  check('a purpose a spreadsheet would read as a formula is written as text', csv.text.includes(`"'=HYPERLINK(""http://example.org"",""x"")"`), csv.text.split('\r\n').find((l) => l.includes('HYPERLINK')));
  check('the conversation was really there to leave out', !!talk.jobId);
}

// ---- 7. A use that goes keeps what was recorded about it -----------------------------------------------------
{
  Rt.deleteRoutine(flowId);
  const r = await row(FLOW);
  check('a deleted workflow stays in the register, named, marked as gone, with its record', !!r && r.gone === true && r.name.en === 'Chase late renewals' && r.status === 'retired' && r.purpose.startsWith('Reminds'), r);
}

k.done('register-check');
