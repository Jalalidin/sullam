// Incidents and their deadlines (#287), end to end on the sample pack: who may open, act on and read one; the
// clock and its reminders to the owner and the second person at 50, 80 and 100 percent, driven with a made-up
// clock through the assistant's own reminder ticker (server/resident/remind.ts), and the incident marking itself
// overdue; a changed awareness time needs a reason and shows in the timeline; a supplier's notice opens one; the
// scoping helper lists people and conversations for one connection and date range without any message text;
// closing needs the documentation step; the evidence file checks against the ledger head it names, and a changed
// line or head does not, nor a file whose timeline, times or list of lines were changed after export. Reminders and
// the "opened" notice carry the reference and the clock, never the title, and the second person must be able to
// read incidents.
// Usage: SULLAM_DEMO_FAST=1 node --import tsx scripts/incident-check.mts
import { readFileSync } from 'node:fs';
import { bootKit } from './kit.mts';

// The ticker runs once an hour here, so the check moves the clock by hand.
const k = await bootKit({ env: { SULLAM_REMIND_TICK_MS: '3600000' } });
const { check, raw, as, chat } = k;
const I = await import('../server/admin/incidents.ts');
const RM = await import('../server/resident/remind.ts');
const N = await import('../server/resident/notices.ts');
const { all, get } = await import('../server/db.ts');
const { verifyChain } = await import('../server/ledger.ts');
const { upsertUser } = await import('../server/auth.ts');

const ADMIN = 'u_aisha'; // administrator and security administrator
const AUDITOR = 'u_omar'; // auditor: reads incidents, cannot act on them
const SECOND = AUDITOR; // the second person: told and able to read the incident, not to act on it
const HEAD = 'u_khalid'; // section head and desk owner: no incident permission, so cannot be the second person
const OFFICER = 'u_noura';
const SECURITY = upsertUser({ email: 'security-check@example.test', name: 'Security Check', roles: ['security_admin'] }).id;
const MARK = 'pangolin-teacup';
const HOUR = 3_600_000;
const base = '/api/admin/incidents';
const open = (user: string, body: any) => raw(user, 'POST', base, body);
const awareAgo = (hours: number) => new Date(Date.now() - hours * HOUR).toISOString();
const lines = (subject: string, action: string) => all<any>('SELECT * FROM ledger WHERE subject = ? AND action = ? ORDER BY seq', subject, action);
const bell = (userId: string, ref: string) => all<any>("SELECT body FROM notifications WHERE user_id = ? AND kind = 'reminder' AND body LIKE ?", userId, `%${ref}%`).map((r) => r.body as string);

// Reminders go out outside quiet hours; turn them off for the two people so the made-up clock decides alone.
for (const u of [ADMIN, SECOND]) await as(u, 'PATCH', '/api/resident/prefs', { quiet: { on: false }, brief: { on: false } });

// ---- 1. Who may open, act on and read -------------------------------------------------------------------
const first = { title: 'Export sent to the wrong address', kind: 'personal_data', awareAt: awareAgo(1), regime: { id: 'sa_pdpl' }, owner: ADMIN, second: SECOND };
{
  const officer = await raw(OFFICER, 'GET', base);
  const officerOpen = await open(OFFICER, first);
  check('an officer can neither read nor open incidents', officer.status === 403 && officerOpen.status === 403, [officer.status, officerOpen.status]);
  const auditor = await raw(AUDITOR, 'GET', base);
  const auditorOpen = await open(AUDITOR, first);
  check('an auditor reads the list but cannot open one', auditor.status === 200 && auditor.body.meta.canManage === false && auditorOpen.status === 403, [auditor.status, auditorOpen.status]);
  const sec = await open(SECURITY, { ...first, title: 'Laptop lost', owner: SECURITY });
  check('a security administrator opens one and may own it', sec.status === 201 && sec.body.incident.owner.id === SECURITY, sec.text.slice(0, 300));
  const notOwner = await open(ADMIN, { ...first, owner: OFFICER });
  check('the owner must be someone who may act on incidents', notOwner.status === 400 && /owner/i.test(notOwner.body.error) && !!notOwner.body.error_ar, notOwner.body);
  const same = await open(ADMIN, { ...first, second: ADMIN });
  const noSecond = await open(ADMIN, { ...first, second: '' });
  check('a second person is needed, and not the owner', same.status === 400 && noSecond.status === 400, [same.body, noSecond.body]);
  const cannotRead = await open(ADMIN, { ...first, title: `Told to someone who cannot read it ${MARK}`, second: HEAD });
  const headTold = all<any>("SELECT title, body FROM notifications WHERE user_id = ? AND href LIKE '#/settings/incidents%'", HEAD);
  check('the second person must be able to read incidents, in both languages, and nobody is told otherwise', cannotRead.status === 400 && /read incidents/.test(cannotRead.body.error) && /الاطلاع/.test(cannotRead.body.error_ar) && headTold.length === 0, [cannotRead.body, headTold]);
  const future = await open(ADMIN, { ...first, awareAt: new Date(Date.now() + 2 * HOUR).toISOString() });
  const uaeNoHours = await open(ADMIN, { ...first, regime: { id: 'uae_federal' } });
  check('the time of awareness cannot be in the future, and a rule with no set period asks for one', future.status === 400 && uaeNoHours.status === 400 && !!uaeNoHours.body.error_ar, [future.body, uaeNoHours.body]);
}

// ---- 2. The clock and its reminders ----------------------------------------------------------------------
const opened = await open(ADMIN, first);
const inc = opened.body.incident;
const id: string = inc.id;
{
  check('an administrator opens a 72-hour Saudi PDPL incident; the deadline is 72 hours after awareness', opened.status === 201 && inc.regime.hours === 72 && Date.parse(inc.deadlineAt) - Date.parse(inc.awareAt) === 72 * HOUR && inc.clock.state === 'running' && !inc.clock.overdue, inc);
  const planned = inc.reminders.map((r: any) => `${r.userId}:${r.pct}`).sort();
  check('the owner and the second person each get reminders at 50, 80 and 100 percent', JSON.stringify(planned) === JSON.stringify([`${ADMIN}:100`, `${ADMIN}:50`, `${ADMIN}:80`, `${SECOND}:100`, `${SECOND}:50`, `${SECOND}:80`]), planned);
  const toldRows = all<any>("SELECT user_id, title, body FROM notifications WHERE kind = 'info' AND href = ?", `#/settings/incidents?id=${id}`);
  const told = toldRows.map((r) => r.user_id).sort();
  check('both are told it was opened, with a link to it', told.includes(ADMIN) && told.includes(SECOND), told);
  check('the notice that it was opened names the reference, never the title', toldRows.length >= 2 && toldRows.every((r) => `${r.title} ${r.body}`.includes(inc.ref) && !`${r.title} ${r.body}`.includes(first.title)), toldRows);
  check('opening it is a line in the ledger', lines(id, 'incident.opened').length === 1);

  const aware = Date.parse(inc.awareAt);
  const at = (pct: number, plusMin = 1) => new Date(aware + (72 * HOUR * pct) / 100 + plusMin * 60_000);
  const status = (pct: number) => inc.reminders.filter((r: any) => r.pct === pct).map((r: any) => N.getReminder(r.id)!.status);
  const row = I.getIncident(id)!;

  await RM.tick(at(49));
  check('before half the clock has gone, nothing is sent', status(50).every((s) => s === 'pending') && I.clockOf(row, at(49)).state === 'running', status(50));
  await RM.tick(at(50));
  check('at 50 percent both people are reminded', status(50).every((s) => s === 'sent') && status(80).every((s) => s === 'pending'), status(50));
  check('the reminder names the incident and how much of the clock has passed', bell(ADMIN, inc.ref).some((b) => /50%/.test(b)) && bell(SECOND, inc.ref).length >= 1, [bell(ADMIN, inc.ref), bell(SECOND, inc.ref)]);
  // Reminders reach pushes, the morning brief and the person's assistant (my_agenda): the title stays out of them.
  const texts = [...inc.reminders.map((r: any) => N.getReminder(r.id)!.text), ...bell(ADMIN, inc.ref), ...bell(SECOND, inc.ref)];
  check('no reminder carries the incident’s title', texts.length >= 8 && texts.every((x) => !x.includes(first.title)), texts);
  check('the clock reads half gone', I.clockOf(row, at(50)).state === 'half' && I.clockOf(row, at(50)).pct === 50, I.clockOf(row, at(50)));
  await RM.tick(at(80));
  check('at 80 percent both are reminded again, and the clock reads late', status(80).every((s) => s === 'sent') && status(100).every((s) => s === 'pending') && I.clockOf(row, at(80)).state === 'late', status(80));
  await RM.tick(at(100));
  check('at 100 percent both are told it is overdue', status(100).every((s) => s === 'sent') && bell(ADMIN, inc.ref).some((b) => /overdue/i.test(b) || /متأخرة/.test(b)), bell(ADMIN, inc.ref));
  const late = I.clockOf(row, at(100));
  check('once the clock runs out the incident is overdue', late.overdue && late.state === 'overdue' && late.leftMs < 0, late);
  const view = await as(AUDITOR, 'GET', `${base}/${id}`);
  check('each reminder sent is in the incident’s timeline, which an auditor can read', view.timeline.filter((l: any) => l.action === 'reminder.sent').length === 6 && view.meta.canManage === false, view.timeline.map((l: any) => l.action));
}

// An incident whose clock ran out before it was opened is overdue at once, and both people are told now.
{
  const r = await open(ADMIN, { ...first, title: 'Found late', awareAt: awareAgo(80) });
  const o = r.body.incident;
  check('an incident opened after its deadline reads overdue', r.status === 201 && o.clock.overdue && o.clock.state === 'overdue', o.clock);
  check('both are reminded at once that it is overdue, and only of that', o.reminders.length === 2 && o.reminders.every((x: any) => x.pct === 100 && Date.parse(x.dueAt) <= Date.now()), o.reminders);
  await RM.tick();
  check('…and the reminder goes out on the next tick', o.reminders.every((x: any) => N.getReminder(x.id)!.status === 'sent'));
  const list = await as(ADMIN, 'GET', base);
  check('the list shows it as overdue', list.incidents.find((x: any) => x.id === o.id)?.clock.state === 'overdue');
  check('overdue incidents count for ⌘K’s "Needs attention"', I.overdueCount() >= 1);
}

// ---- 3. Changing the time of awareness --------------------------------------------------------------------
{
  const before = I.getIncident(id)!;
  const newAware = awareAgo(2);
  const noReason = await raw(ADMIN, 'POST', `${base}/${id}/aware`, { awareAt: newAware });
  const blank = await raw(ADMIN, 'POST', `${base}/${id}/aware`, { awareAt: newAware, reason: '   ' });
  check('changing the time of awareness without a reason is refused, in both languages', noReason.status === 400 && blank.status === 400 && /reason/i.test(noReason.body.error) && /السبب/.test(noReason.body.error_ar), noReason.body);
  const viaPatch = await raw(ADMIN, 'PATCH', `${base}/${id}`, { awareAt: newAware });
  check('nor can it be changed along with other details', viaPatch.status === 400, viaPatch.body);
  const byAuditor = await raw(AUDITOR, 'POST', `${base}/${id}/aware`, { awareAt: newAware, reason: 'Checked the mail log' });
  check('an auditor cannot change it', byAuditor.status === 403);
  const ok = await raw(ADMIN, 'POST', `${base}/${id}/aware`, { awareAt: newAware, reason: 'The mail log shows the export left an hour earlier' });
  const moved = ok.body.incident;
  check('with a reason it changes, and the deadline moves with it', ok.status === 200 && moved.awareAt === newAware && Date.parse(moved.deadlineAt) === Date.parse(newAware) + 72 * HOUR, moved);
  const line = ok.body.timeline.find((l: any) => l.action === 'incident.aware_changed');
  check('the change, both times and the reason are in the timeline', !!line && line.data.reason === 'The mail log shows the export left an hour earlier' && line.data.before.awareAt === before.aware_at && line.data.after.awareAt === newAware, line);
  check('the reminders are set again from the new clock', moved.reminders.some((r: any) => r.status === 'pending' && r.pct === 50), moved.reminders);
  // The reminders still to come are cancelled and set again. Section 2 already sent every reminder of the first
  // incident, so this is checked on one whose reminders are all still to come.
  const fresh = (await open(ADMIN, { ...first, title: 'Badge log copied', awareAt: awareAgo(1) })).body.incident;
  const pendingBefore = fresh.reminders.filter((r: any) => N.getReminder(r.id)!.status === 'pending');
  const again = await as(ADMIN, 'POST', `${base}/${fresh.id}/aware`, { awareAt: awareAgo(2), reason: 'The door log shows it an hour earlier' });
  const ids = new Set(pendingBefore.map((r: any) => r.id));
  check(
    'moving the time cancels the reminders still to come and sets new ones',
    pendingBefore.length === 6 && pendingBefore.every((r: any) => N.getReminder(r.id)!.status === 'cancelled') && again.incident.reminders.filter((r: any) => r.status === 'pending' && !ids.has(r.id)).length === 6,
    [pendingBefore, again.incident.reminders],
  );
}

// ---- 4. A supplier's notice -------------------------------------------------------------------------------
{
  const when = awareAgo(3);
  const missing = await open(ADMIN, { kind: 'supplier', regime: { id: 'difc', hours: 24 }, owner: ADMIN, second: SECOND, supplier: { who: 'Hosting provider', when } });
  check('a supplier’s notice needs who, when and what', missing.status === 400, missing.body);
  const r = await open(ADMIN, { kind: 'supplier', regime: { id: 'difc', hours: 24 }, owner: ADMIN, second: SECOND, supplier: { who: 'Hosting provider', when, what: 'A backup bucket was readable for six hours.' } });
  const s = r.body.incident;
  check('recording a supplier’s notice opens an incident whose clock starts when it arrived', r.status === 201 && s.kind === 'supplier' && s.awareAt === when && s.supplier.who === 'Hosting provider' && s.regime.hours === 24 && /Hosting provider/.test(s.title), s);
  check('the notice template names the supplier, in both languages', r.body.template.en.includes('Hosting provider') && r.body.template.ar.includes('Hosting provider'), r.body.template);
  // The organisation knew at the latest when it was told: an awareness time after the notice is refused.
  const notice = { who: 'Mail provider', when, what: 'An archive was shared by mistake.' };
  const later = await open(ADMIN, { kind: 'supplier', awareAt: new Date().toISOString(), regime: { id: 'sa_pdpl' }, owner: ADMIN, second: SECOND, supplier: notice });
  check('a supplier incident whose awareness time is after the supplier’s notice is refused, in both languages', later.status === 400 && /supplier/.test(later.body.error) && /المورّد/.test(later.body.error_ar), later.body);
  const earlier = await open(ADMIN, { kind: 'supplier', awareAt: awareAgo(5), regime: { id: 'sa_pdpl' }, owner: ADMIN, second: SECOND, supplier: notice });
  check('an awareness time before the supplier’s notice is kept', earlier.status === 201 && Date.parse(earlier.body.incident.awareAt) < Date.parse(when), earlier.body?.incident);
  const moveLater = await raw(ADMIN, 'POST', `${base}/${s.id}/aware`, { awareAt: awareAgo(1), reason: 'Checked again' });
  check('nor can it be moved after the supplier’s notice later', moveLater.status === 400 && /supplier/.test(moveLater.body.error) && !!moveLater.body.error_ar, moveLater.body);
}

// ---- 5. The notice template -------------------------------------------------------------------------------
{
  const d = await as(ADMIN, 'GET', `${base}/${id}`);
  check('the template has blanks to fill, in English and Arabic', d.template.en.includes('[To be completed:') && d.template.ar.includes('[يُستكمل:') && d.template.en.includes(inc.ref), d.template);
  const p = await as(ADMIN, 'PATCH', `${base}/${id}`, { notice: { description: 'A monthly export was emailed to the wrong address.', contact: 'Data protection officer, dpo@example.test' } });
  check('the facts fill the template', p.template.en.includes('A monthly export was emailed to the wrong address.') && p.template.ar.includes('A monthly export was emailed to the wrong address.') && p.timeline.some((l: any) => l.action === 'incident.changed'), p.template.en.slice(0, 600));
}

// ---- 6. Scoping: people and conversations, never what they said -------------------------------------------
{
  const talk = await chat(OFFICER, `Summarise the case notes about ${MARK} for me.`);
  const alias = get<any>("SELECT json_extract(alias_json, '$.id') AS id FROM jobs WHERE id = ?", talk.jobId)?.id;
  const connectionId = alias ? get<any>('SELECT connection_id FROM aliases WHERE id = ?', alias)?.connection_id : null;
  check('the chat ran through a model name on a connection', !!connectionId, { alias, connectionId });
  const d0 = new Date();
  const today = `${d0.getFullYear()}-${String(d0.getMonth() + 1).padStart(2, '0')}-${String(d0.getDate()).padStart(2, '0')}`; // this computer's day, as the server reads a day
  const byAuditor = await raw(AUDITOR, 'POST', `${base}/${id}/scope`, { connectionId, from: today, to: today });
  check('an auditor cannot run the scoping helper', byAuditor.status === 403);
  const r = await raw(ADMIN, 'POST', `${base}/${id}/scope`, { connectionId, from: awareAgo(24), to: new Date(Date.now() + 60_000).toISOString() });
  const s = r.body?.result;
  check('scoping one connection over a date range lists the person and the conversation', r.status === 200 && s.people.some((p: any) => p.id === OFFICER) && s.conversations.some((c: any) => c.id === talk.threadId) && s.counts.jobs >= 1, s);
  check('it lists the kinds of data and the model, as counts', Object.values(s.dataClasses).reduce((a: number, b: any) => a + b, 0) >= 1 && s.models.length >= 1, [s.dataClasses, s.models]);
  check('nothing it returns holds what anyone wrote, nor a conversation’s title', !r.text.includes(MARK) && !JSON.stringify(r.body.incident.scoping).includes(MARK), r.text.slice(0, 400));
  check('it is a line in the ledger with the filter and the counts, and no text', lines(id, 'incident.scoped').some((l) => JSON.parse(l.data_json).counts.people >= 1 && !l.data_json.includes(MARK)));
  const mine = await as(ADMIN, 'POST', `${base}/${id}/scope`, { userId: OFFICER, from: today, to: today });
  check('scoping by a person finds the same conversation', mine.result.conversations.some((c: any) => c.id === talk.threadId));
  const backwards = await raw(ADMIN, 'POST', `${base}/${id}/scope`, { connectionId, from: today, to: '2020-01-01' });
  check('a window that ends before it starts is refused', backwards.status === 400 && !!backwards.body.error_ar);
  const src = readFileSync(new URL('../server/admin/incidents.ts', import.meta.url), 'utf8');
  check('the scoping queries never read message text, titles or prompts', !/\b(m\.content|t\.title|j\.prompt|j\.title|j\.final_text|request_json|response_json)\b/.test(src));
}

// ---- 7. The checklist and closing --------------------------------------------------------------------------
{
  const early = await raw(ADMIN, 'POST', `${base}/${id}/close`, { note: 'Done' });
  check('closing is refused until the documentation step is ticked', early.status === 409 && /documentation/i.test(early.body.error) && !!early.body.error_ar, early.body);
  const auditorTick = await raw(AUDITOR, 'POST', `${base}/${id}/checklist`, { item: 'document', done: true });
  const bad = await raw(ADMIN, 'POST', `${base}/${id}/checklist`, { item: 'nothing', done: true });
  check('an auditor cannot tick a step, and there is no step that is not on the list', auditorTick.status === 403 && bad.status === 400);
  await as(ADMIN, 'POST', `${base}/${id}/checklist`, { item: 'contain', done: true });
  await as(ADMIN, 'POST', `${base}/${id}/notes`, { text: 'Asked the recipient to delete the file; they confirmed.' });
  const ticked = await as(ADMIN, 'POST', `${base}/${id}/checklist`, { item: 'document', done: true });
  check('each tick and note is in the timeline', ['incident.checked', 'incident.noted'].every((a) => ticked.timeline.some((l: any) => l.action === a)) && ticked.incident.checklist.document.done === true);
  const pending = ticked.incident.reminders.filter((r: any) => r.status === 'pending');
  const closed = await raw(ADMIN, 'POST', `${base}/${id}/close`, { note: 'Notice sent to SDAIA by the DPO.' });
  check('with the documentation step ticked it closes', closed.status === 200 && closed.body.incident.status === 'closed' && closed.body.incident.clock.state === 'closed', closed.body?.incident);
  check('closing stops the reminders still to come', pending.length > 0 && pending.every((r: any) => N.getReminder(r.id)!.status === 'cancelled'), pending);
  const after = await raw(ADMIN, 'POST', `${base}/${id}/notes`, { text: 'More' });
  check('a closed incident takes no more changes', after.status === 409);
}

// ---- 8. The evidence file -----------------------------------------------------------------------------------
{
  const file = await as(AUDITOR, 'POST', `${base}/${id}/evidence`);
  const actions = file.ledger.lines.map((l: any) => l.action);
  check('the evidence file carries the timeline, the scoping, the checklist and the ledger lines behind them', file.kind === 'sullam.incident-evidence' && ['incident.opened', 'incident.aware_changed', 'incident.scoped', 'incident.closed', 'reminder.sent'].every((a) => actions.includes(a)) && file.scoping.length >= 1 && file.checklist.length === 3, actions);
  check('it names the ledger head when it was made, and the chain up to it holds', file.ledger.head.seq >= Math.max(...file.ledger.lines.map((l: any) => l.seq)) && file.ledger.chain.ok === true, file.ledger.head);
  check('it holds no message text', !JSON.stringify(file).includes(MARK));
  check('exporting it is a line in the ledger with the head and a fingerprint of the file', lines(id, 'incident.exported').some((l) => JSON.parse(l.data_json).head.seq === file.ledger.head.seq && /^[0-9a-f]{64}$/.test(JSON.parse(l.data_json).sha256)));

  await as(ADMIN, 'POST', `${base}/${id}/scope`, { userId: OFFICER, from: '2020-01-01', to: '2020-01-02' }).catch(() => null); // closed: refused, and nothing changes
  const good = await as(AUDITOR, 'POST', `${base}/verify`, file);
  check('the file checks against the ledger, after more lines were written', good.ok === true && good.problems.length === 0 && good.head.seq === file.ledger.head.seq, good);
  check('checking it is a line in the ledger', lines(id, 'incident.verified').some((l) => JSON.parse(l.data_json).ok === true));

  const changedLine = structuredClone(file);
  const victim = changedLine.ledger.lines.find((l: any) => l.action === 'incident.aware_changed');
  victim.summary = victim.summary.replace('an hour earlier', 'a day earlier');
  const t1 = await as(AUDITOR, 'POST', `${base}/verify`, changedLine);
  check('a changed line does not check', t1.ok === false && t1.problems.some((p: any) => p.en.includes(`Line ${victim.seq}`)), t1);
  const rehashed = structuredClone(file);
  rehashed.ledger.lines[0].hash = 'f'.repeat(64);
  const t2 = await as(AUDITOR, 'POST', `${base}/verify`, rehashed);
  check('a line whose fingerprint was swapped does not check', t2.ok === false, t2);
  // The whole file is checked against the fingerprint kept when it was exported, not only its ledger lines.
  const editedTimeline = structuredClone(file);
  editedTimeline.timeline[0].summary += ' (edited)';
  const t4 = await as(AUDITOR, 'POST', `${base}/verify`, editedTimeline);
  check('a file whose timeline was changed does not check', t4.ok === false && t4.problems.some((p: any) => /changed after export/.test(p.en) && !!p.ar), t4);
  const editedAware = structuredClone(file);
  editedAware.incident.awareAt = new Date(Date.parse(file.incident.awareAt) + HOUR).toISOString();
  const t5 = await as(AUDITOR, 'POST', `${base}/verify`, editedAware);
  check('a file whose awareness time was changed does not check', t5.ok === false, t5);
  const dropped = structuredClone(file);
  dropped.ledger.lines = dropped.ledger.lines.filter((l: any) => l.action !== 'incident.aware_changed');
  const t6 = await as(AUDITOR, 'POST', `${base}/verify`, dropped);
  check('a file with a ledger line left out does not check', dropped.ledger.lines.length < file.ledger.lines.length && t6.ok === false && t6.problems.some((p: any) => /changed after export/.test(p.en)), t6);
  const otherHead = structuredClone(file);
  otherHead.ledger.head.hash = '0'.repeat(64);
  const t3 = await as(AUDITOR, 'POST', `${base}/verify`, otherHead);
  check('a file that names another head does not check', t3.ok === false && t3.problems.length >= 1, t3);
  const notOne = await as(AUDITOR, 'POST', `${base}/verify`, { hello: 'world' });
  check('something else is not taken for an evidence file', notOne.ok === false, notOne);
  const officer = await raw(OFFICER, 'POST', `${base}/${id}/evidence`);
  check('an officer cannot export it', officer.status === 403);
}

check('the ledger still holds together', verifyChain().ok);
k.done('incident-check');
