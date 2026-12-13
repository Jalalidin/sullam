// A workflow sign-off covers the figures the approver saw. Each approval keeps the values of the fields on its
// card and the fields its step's conditions read (the record's amounts where the card shows none); when one changes after
// that (by a person, the assistant or another workflow), the earlier sign-offs are void, the record and the
// Ledger say what changed and who changed it, and the sign-off starts again. The workflow's own steps do not
// void its sign-offs, and an edit to a field the approver did not see changes nothing.
import { bootKit } from './kit.mts';

const k = await bootKit();
const { check } = k;
const Rt = await import('../server/routines/store.ts');
const E = await import('../server/routines/engine.ts');
const { getUserById } = await import('../server/auth.ts');
const { all, now, uid } = await import('../server/db.ts');
const { getRecord, listRecords } = await import('../server/records.ts');
const { updateRecordAs } = await import('../server/modules/registry.ts');
const WAIVE = 'senior_citizen';

const admin = getUserById('u_aisha')!;
const staff = getUserById('u_noura')!;
const deskOwner = Rt.deskMap().licensing?.owner || admin.id;
const people = all<any>("SELECT id FROM users WHERE disabled_at IS NULL AND id NOT IN (?, ?) ORDER BY id LIMIT 2", admin.id, staff.id).map((u) => u.id);
const [first, second] = people;
check('two people to sign off', !!first && !!second, people);

const apps = listRecords(admin, { module: 'licensing', entity: 'application', limit: 20 });
const fresh = () => {
  const r = apps.shift();
  if (!r) throw new Error('no application left');
  updateRecordAs({ kind: 'user', user: admin }, r.id, { fee_aed: 4000, waiver_reason: WAIVE }, { note: 'set up for the check' });
  return getRecord(r.id)!;
};
const flow = (name: string, steps: any[]) =>
  Rt.insertRoutine({ id: uid('rt_'), name: { en: name, ar: name }, desk_id: 'licensing', owner: deskOwner, status: 'live', trigger: { type: 'manual' }, check: [], steps, faces: [], source: 'user', published_by: deskOwner, published_at: now() } as any);
const start = async (def: any, recordId: string) => (await (await E.startRun(def, { trigger: { type: 'manual' }, recordId, mode: 'live' })).done) as any;
const runsOf = (routineId: string, recordId: string) => all<any>('SELECT id FROM routine_runs WHERE routine_id = ? AND record_id = ? ORDER BY started_at, rowid', routineId, recordId).map((x) => Rt.getRun(x.id)!);
const settle = () => new Promise((r) => setTimeout(r, 150));
const voided = (recordId: string) => all<any>("SELECT actor, summary, data_json FROM ledger WHERE action = 'routine.signoff_voided' AND subject = ?", recordId);
const notesOn = (recordId: string) => all<any>('SELECT body, body_ar FROM record_notes WHERE record_id = ? ORDER BY rowid', recordId);

// 1. Two people in turn: the first signs off at AED 4,000, then the fee is raised before the second answers.
{
  const rec = fresh();
  const def = flow('Waiver in turn', [{ type: 'approval', approvers: [first, second], mode: 'sequence', show: ['waiver_reason', 'fee_aed'] }, { type: 'add_note', text: { en: 'Waiver granted.', ar: 'مُنح الإعفاء.' } }]);
  const run = await start(def, rec.id);
  await E.decide(run.id, getUserById(first)!, 'approve');
  const vote = (Rt.getRun(run.id)!.steps[0] as any).data.votes[0];
  check('a sign-off keeps the values the approver saw', vote?.seen?.fee_aed === 4000 && vote?.seen?.waiver_reason === WAIVE, vote);
  updateRecordAs({ kind: 'user', user: staff }, rec.id, { fee_aed: 40000 }, { note: 'fee corrected' });
  await settle();
  const old = Rt.getRun(run.id)!;
  check('raising the fee after a sign-off voids it: that run stops, saying why', old.status === 'stopped' && /Fee changed/.test(old.error?.en || '') && /الرسوم/.test(old.error?.ar || ''), { status: old.status, error: old.error });
  check('…the earlier sign-off is marked void, with who changed what', (old.steps[0] as any).data.votes[0]?.void?.by === staff.id && ((old.steps[0] as any).data.votes[0]?.void?.fields || []).includes('fee_aed'), (old.steps[0] as any).data.votes);
  const runs = runsOf(def.id, rec.id);
  const again = runs[runs.length - 1];
  const st = (again?.steps[0] as any)?.data;
  check('…and the sign-off starts again from the first person, with no sign-off carried over', runs.length === 2 && again.status === 'waiting' && st?.level === 0 && st?.votes?.length === 0, { n: runs.length, status: again?.status, st });
  const line = voided(rec.id);
  check('…the Ledger says what changed, from what to what, and who changed it', line.length === 1 && line[0].actor === staff.id && /Fee/.test(line[0].summary) && /4,000/.test(line[0].summary) && /40,000/.test(line[0].summary), line);
  const note = notesOn(rec.id).find((n) => /voided/i.test(n.body));
  check('…and so does a note on the record, in English and Arabic', !!note && /starts again/.test(note.body) && /أُلغي/.test(note.body_ar || ''), notesOn(rec.id));
  const late = await E.decide(run.id, getUserById(second)!, 'approve').catch((e: Error) => e);
  check('the second person can no longer settle it on the first one’s old sign-off', late instanceof Error, late instanceof Error ? late.message : (late as any).status);
}

// 2. A run that already finished: a waiver approved at AED 4,000 (the Director is asked only above 5,000) is then raised.
{
  const rec = fresh();
  const def = flow('Waiver with Director', [
    { type: 'approval', approvers: [first], mode: 'any', show: ['waiver_reason', 'fee_aed'] },
    { type: 'approval', when: [{ field: 'fee_aed', op: 'gt', value: 5000 }], approvers: [second], mode: 'any', show: ['fee_aed'] },
    { type: 'add_note', text: { en: 'Waiver granted.', ar: 'مُنح الإعفاء.' } },
  ]);
  const run = await start(def, rec.id);
  const done = await E.decide(run.id, getUserById(first)!, 'approve');
  check('at AED 4,000 one sign-off is enough and the run finishes', done.status === 'done', done.status);
  updateRecordAs({ kind: 'user', user: staff }, rec.id, { fee_aed: 5000.01 }, { note: 'fee corrected' });
  await settle();
  const runs = runsOf(def.id, rec.id);
  const again = runs[runs.length - 1];
  check('raising it afterwards voids the finished sign-off and starts the sign-off again', runs.length === 2 && again.status === 'waiting' && ((Rt.getRun(run.id)!.steps[0] as any).data.votes[0]?.void), runs.map((r) => r.status));
  const next = await E.decide(again.id, getUserById(first)!, 'approve');
  check('…and once it is approved again, the amount just above the band edge goes to the Director as well', next.status === 'waiting' && (next.steps[1] as any)?.data?.approvers?.includes(second), { status: next.status, step: next.steps[1] });
}

// 3. What does not void a sign-off.
{
  const rec = fresh();
  const def = flow('Waiver, nothing changes', [
    { type: 'approval', approvers: [first, second], mode: 'sequence', show: ['fee_aed'] },
    { type: 'set_field', field: 'fee_aed', value: 0 },
  ]);
  const run = await start(def, rec.id);
  await E.decide(run.id, getUserById(first)!, 'approve');
  updateRecordAs({ kind: 'user', user: staff }, rec.id, { applicant_age: 71 }, { note: 'age' });
  updateRecordAs({ kind: 'user', user: staff }, rec.id, { fee_aed: 4000 }, { note: 'same fee' });
  await settle();
  check('an edit to a field the approver did not see, or writing the same fee again, keeps the sign-off', Rt.getRun(run.id)!.status === 'waiting' && voided(rec.id).length === 0, { status: Rt.getRun(run.id)!.status, voided: voided(rec.id) });
  const end = await E.decide(run.id, getUserById(second)!, 'approve');
  await settle();
  check('the workflow’s own step that changes the fee afterwards does not void its sign-offs', end.status === 'done' && runsOf(def.id, rec.id).length === 1 && voided(rec.id).length === 0, { status: end.status, runs: runsOf(def.id, rec.id).length, voided: voided(rec.id) });
}

// 3b. A card that shows no field covers the record's amount.
{
  const rec = fresh();
  const def = flow('Waiver, nothing shown', [{ type: 'approval', approvers: [first, second], mode: 'sequence' }]);
  const run = await start(def, rec.id);
  await E.decide(run.id, getUserById(first)!, 'approve');
  const seen = (Rt.getRun(run.id)!.steps[0] as any).data.votes[0]?.seen || {};
  check('a sign-off whose card shows no field covers the record’s amount, and only that', Object.keys(seen).join() === 'fee_aed', seen);
  updateRecordAs({ kind: 'user', user: staff }, rec.id, { fee_aed: 4500 }, { note: 'fee' });
  await settle();
  check('…so changing the amount voids it', Rt.getRun(run.id)!.status === 'stopped' && voided(rec.id).length === 1, Rt.getRun(run.id)!.status);
}

// 4. A change no event announces (a recalculation): the next answer finds the earlier sign-off out of date.
{
  const rec = fresh();
  const def = flow('Waiver, quiet change', [{ type: 'approval', approvers: [first, second], mode: 'sequence', show: ['fee_aed'] }]);
  const run = await start(def, rec.id);
  await E.decide(run.id, getUserById(first)!, 'approve');
  const { updateRecord } = await import('../server/records.ts');
  updateRecord(rec.id, { fee_aed: 9000 }, { by: 'system', byType: 'system', silent: true });
  const late = await E.decide(run.id, getUserById(second)!, 'approve').catch((e: Error) => e);
  await settle();
  const runs = runsOf(def.id, rec.id);
  check('a fee changed without an event: the second answer is not counted, the old sign-off is void and the sign-off starts again', late instanceof Error && /starts again/.test(late.message) && Rt.getRun(run.id)!.status === 'stopped' && runs.length === 2 && runs[1].status === 'waiting', { late: late instanceof Error ? late.message : (late as any).status, runs: runs.map((r) => r.status) });
}

await k.done('signoff-binding-check');
