// Separation of duties for money (issue 436). A money sign-off excludes the person who raised it,
// the person the record names, anyone who edited the amount or the bank details, and anyone who
// signed an earlier step. Turning that off needs a reason in the activity log. One person holding
// two of these duties shows on the conflicts report.
import { bootKit } from './kit.mts';

const k = await bootKit();
const Rt = await import('../server/routines/store.ts');
const E = await import('../server/routines/engine.ts');
const { getUserById } = await import('../server/auth.ts');
const { uid, now } = await import('../server/db.ts');
const { createRecordAs, updateRecordAs } = await import('../server/modules/registry.ts');
const { approvalView } = await import('../server/routines/approval.ts');

const noura = getUserById('u_noura')!;
const khalid = getUserById('u_khalid')!;
const mariam = getUserById('u_mariam')!;
const aisha = getUserById('u_aisha')!;
const desk = Rt.deskMap().licensing?.owner || aisha.id;
const REASON = 'The director asked for one approver during the year-end close.';

const application = (by: typeof noura, extra: Record<string, unknown> = {}) =>
  createRecordAs(
    { kind: 'user', user: by },
    'licensing',
    'application',
    {
      ref: `DUTY-${uid('n')}`,
      kind: 'new',
      business_name: 'Duty check stall',
      business_name_ar: 'كشك الفحص',
      activity: 'retail',
      applicant_name: 'Hala Nasser',
      submitted_at: '2026-12-01',
      status: 'in_review',
      fee_aed: 800,
      ...extra,
    },
  );

const flow = (name: string, steps: any[]) =>
  Rt.insertRoutine({
    id: uid('rt_'),
    name: { en: name, ar: name },
    desk_id: 'licensing',
    owner: desk,
    status: 'live',
    trigger: { type: 'manual', module: 'licensing', entity: 'application' },
    check: [],
    steps,
    faces: [],
    source: 'user',
    published_by: desk,
    published_at: now(),
  } as any);

const begin = async (def: any, recordId: string, by: typeof noura) => (await E.startRun(def, { trigger: { type: 'manual', by: by.id }, recordId, mode: 'live' })).done;
const asked = (run: any) => (approvalView(run, aisha)?.waitingFor || []).map((p) => p.id);
const sign = (approvers: string[], extra: Record<string, unknown> = {}) => ({ type: 'approval', approvers, mode: 'any', show: ['fee_aed'], ...extra });

// The assistant files the claim for her manager. He is named on it, so he cannot sign it off.
{
  const rec = application(noura, { for_person: khalid.id });
  const run = await begin(flow('Claim for the manager', [sign([khalid.id, mariam.id])]), rec.id, noura);
  const ids = asked(run);
  k.check('the manager named on a claim cannot approve it', !ids.includes(khalid.id) && ids.includes(mariam.id), ids);
}

// The officer who changed the fee cannot sign that sign-off. Someone else still can.
{
  const rec = application(aisha);
  updateRecordAs({ kind: 'user', user: noura }, rec.id, { fee_aed: 2400 }, { note: 'fee corrected' });
  const run = await begin(flow('Fee edited', [sign([noura.id, mariam.id])]), rec.id, aisha);
  const ids = asked(run);
  k.check('a person who edited the amount cannot approve it', !ids.includes(noura.id) && ids.includes(mariam.id), ids);
}

// The same for the bank details.
{
  const rec = application(aisha);
  updateRecordAs({ kind: 'user', user: khalid }, rec.id, { iban: 'AE070331234567890123456' }, { note: 'bank details' });
  const run = await begin(flow('Bank details edited', [sign([khalid.id, mariam.id])]), rec.id, aisha);
  const ids = asked(run);
  k.check('a person who edited the bank details cannot approve it', !ids.includes(khalid.id) && ids.includes(mariam.id), ids);
}

// The person who signed the first step is not asked at the second.
{
  const rec = application(aisha);
  const run = await begin(flow('Two sign-offs', [sign([khalid.id, mariam.id]), sign([khalid.id, mariam.id])]), rec.id, aisha);
  await E.decide(run.id, khalid, 'approve');
  const ids = asked(Rt.getRun(run.id));
  k.check('a person who approved the first step cannot approve the second', !ids.includes(khalid.id) && ids.includes(mariam.id), ids);
}

// She is the only approver, and she edited the amount. The escalation target is asked.
{
  const rec = application(aisha);
  updateRecordAs({ kind: 'user', user: noura }, rec.id, { fee_aed: 3100 }, { note: 'fee corrected' });
  const run = await begin(flow('Only the editor', [sign([noura.id], { escalate_to: mariam.id })]), rec.id, aisha);
  const ids = asked(run);
  k.check('when the only approver is excluded, the escalation target is asked', !ids.includes(noura.id) && ids.includes(mariam.id), ids);
}

// Nobody else, and no escalation: the run stops and says so.
{
  const rec = application(noura, { for_person: khalid.id });
  const run = await begin(flow('Nobody else', [sign([khalid.id])]), rec.id, noura);
  const text = `${run.error?.en || ''} ${run.steps?.[0]?.summary?.en || ''}`;
  k.check('when nobody qualifies and there is no escalation, the run stops with a plain message', run.status === 'failed' && /Add another approver or an escalation/.test(text), { status: run.status, text });
}

const draft = (reason?: string) =>
  k.raw('u_aisha', 'POST', '/api/routines', {
    name: { en: reason ? 'Duty exception' : 'Duty with no reason', ar: reason ? 'استثناء الواجبات' : 'واجبات بلا سبب' },
    desk_id: 'licensing',
    trigger: { type: 'manual', module: 'licensing', entity: 'application' },
    steps: [{ type: 'approval', approvers: [noura.id], show: ['fee_aed'], maker_checker: false, ...(reason ? { maker_checker_reason: reason } : {}) }],
  });

const refused = await draft();
k.check('a money workflow with the rule turned off needs a reason', refused.status === 400, refused.status);

const allowed = await draft(REASON);
const ledger = await k.raw('u_aisha', 'GET', '/api/ledger?limit=500');
k.check('that reason appears in the activity log', allowed.status < 300 && JSON.stringify(ledger.body || '').includes(REASON), allowed.status);

// The exception is allowed, and the conflicts report names the run.
if (allowed.status < 300 && allowed.body?.routine?.id) {
  const id = allowed.body.routine.id as string;
  await k.raw('u_aisha', 'POST', `/api/routines/${id}/status`, { status: 'live' });
  const rec = application(noura);
  const def = Rt.getRoutine(id)!;
  const run = await begin(def, rec.id, noura);
  if (run.status === 'waiting') await E.decide(run.id, noura, 'approve').catch(() => {});
  const report = await k.raw('u_aisha', 'GET', '/api/routines/conflicts');
  const blob = JSON.stringify(report.body || '');
  k.check('the conflicts report lists a run where one person held two duties, with a link', report.status < 300 && blob.includes(run.id) && blob.includes(`#/record/${rec.id}`), report.status);
  k.check('the conflicts report lists a person who can edit bank details and sign off a payment, with a link', report.status < 300 && blob.includes(khalid.id) && blob.includes('#/settings/users'), report.status);
} else {
  k.check('the conflicts report lists a run where one person held two duties, with a link', false, allowed.status);
  k.check('the conflicts report lists a person who can edit bank details and sign off a payment, with a link', false, allowed.status);
}

k.done('four-eyes-check');
