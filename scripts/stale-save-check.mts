// A save based on an older version of a record (issue 536). Two people open TL-2026-0408; the first saves a new
// applicant name; the second's save of the same field, from the version they opened, is refused with who changed
// it, when, and its value now, in English and Arabic, and nothing is overwritten. A change to a field nobody else
// touched still goes through, and so does a save that names no version (scripts and imports). The assistant's
// update tool takes the version it read the same way, and so does the record route (409). Offline.
// Usage: node --import tsx scripts/stale-save-check.mts
import { bootKit } from './kit.mts';

const k = await bootKit();
const { updateRecordAs, conflictAnswer, entityFor } = await import('../server/modules/registry.ts');
const { getRecord, VersionConflict } = await import('../server/records.ts');
const { getUserById } = await import('../server/auth.ts');
const { getTool } = await import('../server/agent/tools.ts');

const khalid = { kind: 'user' as const, user: getUserById('u_khalid')! };
const mariam = { kind: 'user' as const, user: getUserById('u_mariam')! };
const ID = 'app_0408';
const read = () => getRecord(ID)!;
const opened = read().version;
const mariamsName = read().data.applicant_name;

const tryUpdate = (a: any, patch: Record<string, any>, version?: number) => {
  try {
    return { ok: updateRecordAs(a, ID, patch, { version }) };
  } catch (e) {
    return { err: e as any };
  }
};

const first = tryUpdate(khalid, { applicant_name: 'Tariq Al Rumaithi' }, opened);
k.check('the first save from the version both opened goes through', !!first.ok && read().data.applicant_name === 'Tariq Al Rumaithi' && read().version === opened + 1, first.err?.message);

const second = tryUpdate(mariam, { applicant_name: 'T. A. Al Rumaithi' }, opened);
const err = second.err;
const isConflict = (e: unknown) => typeof VersionConflict === 'function' && e instanceof VersionConflict;
k.check('the second save of the same field from the old version is refused', isConflict(err), err?.message);
k.check('…and nothing is overwritten', read().data.applicant_name === 'Tariq Al Rumaithi' && read().version === opened + 1, read().data.applicant_name);
const answer = isConflict(err) ? conflictAnswer(err, entityFor('licensing', 'application')) : null;
const x = answer?.errors[0];
k.check(
  'the refusal names the field, who changed it, when, and its value now, in English and Arabic',
  answer?.version === opened + 1 && x?.field === 'applicant_name' && x.conflict === true && x.value === 'Tariq Al Rumaithi' && x.by.en === 'Khalid Al Nuaimi' && /^\d{4}-/.test(x.at) && x.en === 'Khalid Al Nuaimi changed Applicant after you opened this record.' && x.ar.includes('خالد النعيمي') && x.ar.includes('«اسم مقدم الطلب»'),
  answer,
);

const other = tryUpdate(mariam, { applicant_age: 41 }, opened);
k.check('a field nobody else changed is saved from the old version', !!other.ok && read().data.applicant_age === 41 && read().data.applicant_name === 'Tariq Al Rumaithi', other.err?.message);
const same = tryUpdate(mariam, { applicant_name: 'Tariq Al Rumaithi' }, opened);
k.check('the same value as the other person saved is no conflict', !!same.ok, same.err?.message);
const kept = tryUpdate(mariam, { applicant_name: 'T. A. Al Rumaithi' }, read().version);
k.check('keeping my value, from the version I have now seen, saves it', !!kept.ok && read().data.applicant_name === 'T. A. Al Rumaithi', kept.err?.message);
const script = tryUpdate(khalid, { applicant_name: mariamsName }, undefined);
k.check('a save with no version (a script, an import) goes through as before', !!script.ok && read().data.applicant_name === mariamsName, script.err?.message);

// The assistant reads the version with the record and passes it back.
const ctx = { user: khalid.user, jobId: null, touchClass: () => {}, cite: () => 1 } as any;
const got = await getTool('licensing_application_get')!.handler({ id: ID }, ctx);
const seen = Number(/version (\d+)\)/.exec(got.content)?.[1]);
k.check('the assistant sees the version when it opens a record', seen === read().version, got.content.split('\n')[0]);
const moved = tryUpdate(mariam, { applicant_name: 'Tariq Abdullah Al Rumaithi' }, read().version);
k.check('meanwhile someone else changes the name', !!moved.ok && read().version === seen + 1, moved.err?.message);
const upd = getTool('licensing_application_update')!;
const stale = await upd.handler({ id: ID, patch: { applicant_name: 'Tariq A. Rumaithi' }, version: seen }, ctx);
k.check('the assistant’s change from the version it read is refused, and it is told why', !!stale.isError && /Mariam Al Falasi changed Applicant since version \d+; it is now "Tariq Abdullah Al Rumaithi"\. Nothing was saved\./.test(stale.content) && read().data.applicant_name === 'Tariq Abdullah Al Rumaithi', stale.content);
const fresh = await upd.handler({ id: ID, patch: { applicant_name: 'Tariq A. Rumaithi' }, version: read().version }, ctx);
k.check('…and saves once it passes the version it has now read', !fresh.isError && read().data.applicant_name === 'Tariq A. Rumaithi', fresh.content);

// The record route, as the record form saves: the version it opened goes with the change, and a stale save is
// answered 409 with the same field errors, so the form can offer Keep mine / Take theirs beside the field.
{
  const v = read().version;
  const a = await k.raw('u_khalid', 'PATCH', `/api/records/${ID}`, { patch: { applicant_name: 'Tariq Al Rumaithi' }, version: v });
  k.check('the route saves a change from the version the form opened', a.status === 200 && read().version === v + 1, { status: a.status, body: a.body });
  const b = await k.raw('u_mariam', 'PATCH', `/api/records/${ID}`, { patch: { applicant_name: 'Tariq R.' }, version: v });
  const e0 = b.body?.errors?.[0];
  k.check(
    'the route answers a stale save 409, naming the field, who changed it and its value now',
    b.status === 409 && b.body?.version === v + 1 && e0?.field === 'applicant_name' && e0?.conflict === true && e0?.value === 'Tariq Al Rumaithi' && e0?.by?.en === 'Khalid Al Nuaimi' && /«اسم مقدم الطلب»/.test(e0?.ar || ''),
    { status: b.status, body: b.body },
  );
  k.check('…and nothing is overwritten', read().data.applicant_name === 'Tariq Al Rumaithi' && read().version === v + 1, read().data.applicant_name);
  const c2 = await k.raw('u_mariam', 'PATCH', `/api/records/${ID}`, { patch: { applicant_name: 'Tariq R.' }, version: read().version });
  k.check('…and saves once the form sends the version it has now seen', c2.status === 200 && read().data.applicant_name === 'Tariq R.', { status: c2.status, body: c2.body });
  const d = await k.raw('u_mariam', 'PATCH', `/api/records/${ID}`, { patch: { applicant_name: 'Tariq Al Rumaithi' } });
  k.check('a save through the route with no version goes through as before', d.status === 200 && read().data.applicant_name === 'Tariq Al Rumaithi', { status: d.status, body: d.body });
  const bad = await k.raw('u_mariam', 'PATCH', `/api/records/${ID}`, { patch: { applicant_name: 'X' }, version: 'two' });
  k.check('a version that is not a whole number is refused, not ignored', bad.status === 400 && read().data.applicant_name === 'Tariq Al Rumaithi', { status: bad.status, body: bad.body });
}

k.done('stale-save-check');
