// End-to-end demo walk-through against a throwaway database (no port): the licensing desk story,
// the inquiries desk, and a chat that drafts a letter and asks the owner to approve sending it.
// Usage: SULLAM_DEMO_FAST=1 node --import tsx scripts/e2e.mts
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sullam-e2e-'));
process.env.SULLAM_DATA_DIR = dir;
process.env.SULLAM_DEMO_FAST ??= '1';
const { boot } = await import('../server/boot.ts');
const app = await boot({ quiet: true });
// The sample data's dates follow today (pack.yaml demo.anchor), so dates checked below move the same way.
const { shiftIso } = await import('../server/seed/demo-dates.ts');
const { loadPack } = await import('../server/seed/pack.ts');
const { config: cfg } = await import('../server/config.ts');
const SHIFT = loadPack(cfg.packDir).demoShift;
const sd = (iso: string) => shiftIso(iso, SHIFT);
const { longDate } = await import('../server/proactive/dates.ts');
const { addWorkingDays } = await import('../server/calendar.ts');

const cookies: Record<string, string> = {};
async function login(user: string) {
  if (!cookies[user]) {
    const r = await app.fetch(new Request('http://x/api/auth/demo', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ userId: user }) }));
    cookies[user] = (r.headers.get('set-cookie') || '').split(';')[0];
  }
  return cookies[user];
}
/** The raw response, for uploads (FormData) and for checking refusals and headers. */
async function raw(user: string, method: string, p: string, body?: any) {
  const cookie = await login(user);
  const form = body instanceof FormData;
  return app.fetch(new Request('http://x' + p, { method, headers: form ? { cookie } : { 'content-type': 'application/json', cookie }, body: body === undefined ? undefined : form ? body : JSON.stringify(body) }));
}
async function as(user: string, method: string, p: string, body?: any) {
  const res = await raw(user, method, p, body);
  const ct = res.headers.get('content-type') || '';
  const out = ct.includes('json') ? await res.json() : await res.text();
  if (res.status >= 400) throw new Error(`${user} ${method} ${p} → ${res.status} ${JSON.stringify(out)}`);
  return out as any;
}
async function waitJob(user: string, id: string, until = ['done', 'failed', 'stopped', 'waiting']) {
  for (let i = 0; i < 400; i++) {
    const d = await as(user, 'GET', `/api/jobs/${id}`);
    if (until.includes(d.job.status)) return d;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('job did not finish: ' + id);
}
let failures = 0;
function check(label: string, ok: boolean, extra?: any) {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${extra !== undefined ? '  ' + JSON.stringify(extra).slice(0, 300) : ''}`);
}

// 0. Routine history from the pack: past runs show, nothing ran again.
const rl = await as('u_khalid', 'GET', '/api/routines');
const stat = (id: string) => rl.routines.find((r: any) => r.id === id)?.stats || {};
const wbd = rl.routines.find((r: any) => r.id === 'weekly-backlog-digest');
check('routines: 7 past runs seeded', stat('food-truck-relief-check').done === 3 && stat('missing-site-plan').done === 1 && stat('weekly-backlog-digest').done === 3, rl.routines.map((r: any) => [r.id, r.stats?.done]));
check('weekly digest last ran on 1 Nov and was published on 13 Oct', wbd?.stats?.last?.started_at?.startsWith(sd('2026-11-01') + 'T03:00') && wbd?.published_at?.startsWith(sd('2026-10-13')), { last: wbd?.stats?.last, published: wbd?.published_at });
const r389 = await as('u_khalid', 'GET', '/api/records/app_0389');
const msp = (r389.runs || []).find((r: any) => r.routine.id === 'missing-site-plan');
check('TL-2026-0389 lists its site-plan run', msp?.status === 'done' && msp.steps.length === 4 && /Reminded/.test(msp.last?.en || ''), r389.runs);
check('past runs did not draft again', !(r389.outbox || []).length, r389.outbox?.length);
const run389 = await as('u_khalid', 'GET', `/api/routines/runs/${msp?.id}`);
const letter = run389.run?.steps?.[0]?.preview;
check('the past run keeps the filled letter', /Site Plan · TL-2026-0389/.test(letter?.subject || '') && (letter?.body || '').includes('by ' + longDate(addWorkingDays(sd('2026-10-16'), 15), 'en')) && !/\{\{/.test((letter?.body || '') + (letter?.body_ar || '')), letter);
const r387 = await as('u_khalid', 'GET', '/api/records/app_0387');
const ftrNotes = (r387.notes || []).filter((n: any) => n.by === 'routine:food-truck-relief-check');
check('the food truck run left its dated note on TL-2026-0387', ftrNotes.length === 1 && ftrNotes[0].run_id === 'run_h_ftr_0387' && ftrNotes[0].at.startsWith(sd('2026-10-15') + 'T09:06:01') && /Circular 07\/2026/.test(ftrNotes[0].body), r387.notes);

// 0b. Proactive Sullam: the first round at boot, the guard, people's answers and tuning.
const fails = async (fn: () => Promise<any>) => {
  try {
    await fn();
    return '';
  } catch (e) {
    return (e as Error).message;
  }
};
let nb = await as('u_noura', 'GET', '/api/proactive/briefing');
const card = (list: any[], rec: string, check?: string) => list.find((f: any) => f.recordId === rec && (!check || f.checkId === check));
const f389 = card(nb.ask, 'app_0389', 'info-request-deadline');
check('briefing: 0389 final reminder is proposed and held for a person', f389?.stage === 'proposed' && f389.guard?.decision === 'approve' && f389.canApprove && f389.canAlways, f389 && { stage: f389.stage, guard: f389.guard });
const f425 = card(nb.done, 'app_0425', 'missing-site-plan');
const f415 = card(nb.done, 'app_0415', 'expired-documents');
check('briefing: Sullam drafted the 0425 and 0415 letters on its own, not sent', [f425, f415].every((f) => f?.stage === 'drafted' && f.draft?.status === 'draft' && f.guard?.step === 'send' && f.guard.decision === 'approve' && f.guard.by === 'cap'), [f425, f415].map((f) => f && { stage: f.stage, draft: f.draft?.status, guard: f.guard }));
check('briefing: the 0425 draft is filled in both languages', /TL-2026-0425/.test(f425?.draft?.subject || '') && !/\{\{/.test((f425?.draft?.body || '') + (f425?.draft?.body_ar || '')) && /[\u0600-\u06FF]/.test(f425?.draft?.body_ar || ''), f425?.draft?.subject);
const f413 = card(nb.notify, 'app_0413', 'lease-expiring');
check('briefing: 0413 lease is for information only', !!f413 && !f413.canApprove, nb.notify.map((f: any) => [f.checkId, f.recordId]));
{
  // The ⌘↵ / Ctrl+↵ shortcut on the Activity page approves only the approval card that holds the keyboard focus:
  // never the first card by default, never the one under the pointer, nothing with focus elsewhere.
  const { shortcutCard, isApproveChord } = await import('../web/pages/home/approve-shortcut.ts');
  const cards = [...nb.ask, ...nb.done.filter((f: any) => f.status === 'open' && f.stage === 'drafted')];
  const none = new Set<string>();
  check('shortcut: focus outside every card approves nothing (no first-card default)', cards[0]?.canApprove && shortcutCard(cards, null, none) === null && shortcutCard(cards, undefined, none) === null, cards.map((f: any) => f.id));
  const later = cards.find((f: any, i: number) => i > 0 && f.canApprove);
  check('shortcut: approves the focused card, not the first one', !!later && shortcutCard(cards, later.id, none)?.id === later.id && shortcutCard(cards, f425?.id, none)?.id === f425?.id, cards.map((f: any) => f.id));
  check('shortcut: a card that cannot be approved, or is not an approval, is never approved', shortcutCard(cards, f413?.id, none) === null && shortcutCard(cards.map((f: any) => (f.id === f425?.id ? { ...f, canApprove: false } : f)), f425?.id, none) === null);
  check('shortcut: nothing is approved while a letter is open for editing', shortcutCard(cards, f425?.id, new Set([f415?.id])) === null && shortcutCard(cards, f415?.id, new Set([f415?.id])) === null);
  const key = (o: object) => ({ key: 'Enter', metaKey: false, ctrlKey: false, ...o });
  check('shortcut: only ⌘↵ or Ctrl+↵, pressed once', isApproveChord(key({ ctrlKey: true })) && isApproveChord(key({ metaKey: true })) && !isApproveChord(key({})) && !isApproveChord(key({ ctrlKey: true, repeat: true })) && !isApproveChord(key({ ctrlKey: true, shiftKey: true })) && !isApproveChord(key({ key: 'a', ctrlKey: true })));
}
check('heartbeat says what it looked at and kept quiet', nb.heartbeat.looked > 0 && nb.heartbeat.quiet > 0 && nb.heartbeat.quietReasons.length > 0 && nb.heartbeat.worth === nb.ask.length + nb.done.length + nb.notify.length, nb.heartbeat);
const ns = await as('u_noura', 'GET', '/api/activity/summary');
check('drafts and proposals show in Needs you', ns.needsYou.some((i: any) => i.kind === 'proactive' && i.id === `fnd-${f425?.id}`), ns.counts);
const sb = await as('u_sara', 'GET', '/api/proactive/briefing');
check('Sara only sees her own desk', sb.ask.length === 1 && sb.ask[0].checkId === 'new-inquiries' && !sb.done.length && !sb.notify.length, [sb.ask, sb.done, sb.notify].map((l: any[]) => l.map((f: any) => f.checkId)));
check('officers cannot open the watch settings', /403/.test(await fails(() => as('u_noura', 'GET', '/api/proactive/checks'))));

const dry = await as('u_aisha', 'POST', '/api/proactive/checks/missing-site-plan/run?dry=1', {});
const q426 = dry.quiet.find((q: any) => q.recordId === 'app_0426');
check('dry run: 0426 kept quiet, with the reason', dry.dry && dry.created === 0 && /premises/.test(q426?.reason?.en || ''), { created: dry.created, q426 });
check('the cap cannot be raised from the screen', /409/.test(await fails(() => as('u_aisha', 'PATCH', '/api/proactive/settings', { cap: 'act' }))));

await as('u_aisha', 'POST', '/api/admin/emergency', { active: true, reason: 'End-to-end drill' });
nb = await as('u_noura', 'GET', '/api/proactive/briefing');
check('emergency stop: no card can be approved', nb.settings.stop && [...nb.ask, ...nb.done].every((f: any) => !f.canApprove), nb.settings.stop);
check('emergency stop: approving is refused', /emergency stop/i.test(await fails(() => as('u_noura', 'POST', `/api/proactive/findings/${f425?.id}/approve`, {}))));
await as('u_aisha', 'POST', '/api/admin/emergency', { active: false, reason: 'Drill over' });

const a425 = await as('u_noura', 'POST', `/api/proactive/findings/${f425?.id}/approve`, {});
const r425 = await as('u_noura', 'GET', '/api/records/app_0425');
const o425 = (r425.outbox || []).find((o: any) => o.id === f425?.draft?.id);
check('approving the 0425 draft queues it; nothing is sent', a425.finding?.status === 'done' && a425.finding.stage === 'queued' && o425?.status === 'queued', { finding: a425.finding && [a425.finding.status, a425.finding.stage], outbox: o425?.status });
check('approving twice is refused', /409/.test(await fails(() => as('u_noura', 'POST', `/api/proactive/findings/${f425?.id}/approve`, {}))));

// Sullam's drafts stay editable until approved; what is approved is exactly what is queued.
const body415 = `${f415?.draft?.body}\n\nPlease call the licensing desk on 600 500 000 if anything is unclear.`;
check('the 0415 draft is editable by a desk member', f415?.draft?.canEdit === true && f415.draft.editable.includes('body') && f415.draft.editable.includes('subject'), f415?.draft && { canEdit: f415.draft.canEdit, editable: f415.draft.editable });
const e415 = await as('u_noura', 'PATCH', `/api/proactive/findings/${f415?.id}/draft`, { edits: { body: body415 } });
let o415 = (await as('u_noura', 'GET', '/api/records/app_0415')).outbox.find((o: any) => o.id === f415?.draft?.id);
check('saving an edit keeps it a draft, with the new text and who changed it', o415?.status === 'draft' && o415.body === body415 && o415.edited?.by === 'u_noura' && o415.edited.fields.includes('body') && /Edited the text/.test(e415.finding?.actions?.at(-1)?.what?.en || ''), o415 && { status: o415.status, edited: o415.edited });
check('the recipient cannot be edited', /400/.test(await fails(() => as('u_noura', 'PATCH', `/api/proactive/findings/${f415?.id}/draft`, { edits: { to: 'someone@example.com' } }))));
check('an empty letter is refused', /400/.test(await fails(() => as('u_noura', 'PATCH', `/api/proactive/findings/${f415?.id}/draft`, { edits: { body: '   ' } }))));
check('someone outside the desk cannot edit it', /40[34]/.test(await fails(() => as('u_sara', 'PATCH', `/api/proactive/findings/${f415?.id}/draft`, { edits: { body: 'x' } }))));
const subj415 = `Reminder: renew your documents · TL-2026-0415`;
const a415 = await as('u_noura', 'POST', `/api/proactive/findings/${f415?.id}/approve`, { edits: { subject: subj415 } });
o415 = (await as('u_noura', 'GET', '/api/records/app_0415')).outbox.find((o: any) => o.id === f415?.draft?.id);
check('approving with edits queues exactly the edited letter', a415.finding?.stage === 'queued' && o415?.status === 'queued' && o415.subject === subj415 && o415.body === body415 && /Edited, approved and queued/.test(a415.finding.actions.at(-1)?.what?.en || ''), o415 && { status: o415.status, subject: o415.subject, what: a415.finding?.actions?.at(-1)?.what });
check('a queued letter can no longer be edited', /409/.test(await fails(() => as('u_noura', 'PATCH', `/api/proactive/findings/${f415?.id}/draft`, { edits: { body: 'late change' } }))));

const a389 = await as('u_noura', 'POST', `/api/proactive/findings/${f389?.id}/approve`, { always: true });
check('"Always do this" on 0389: drafted now, and granted', a389.granted && a389.finding?.stage === 'drafted' && a389.finding.draft?.status === 'draft', { granted: a389.granted, stage: a389.finding?.stage });
const gr = await as('u_aisha', 'GET', '/api/proactive/grants');
const g389 = gr.grants.find((g: any) => g.check_id === 'info-request-deadline' && g.user_id === 'u_noura');
check('the grant is listed for admins', g389?.risk === 'draft', gr.grants);
await as('u_aisha', 'DELETE', `/api/proactive/grants/${g389?.id}`);
check('an admin can take the grant back', !(await as('u_aisha', 'GET', '/api/proactive/grants')).grants.length);

// The same draft, edited and then discarded from the record page.
const oid389 = a389.finding?.draft?.id;
const pr389 = await as('u_noura', 'PATCH', `/api/records/app_0389/outbox/${oid389}`, { edits: { body: 'Dear applicant,\n\nThis is the final reminder for the site plan. Please upload it by 12 November 2026.' } });
check('record page: a draft can be edited in place', pr389.outbox?.status === 'draft' && /final reminder for the site plan/.test(pr389.outbox.body) && pr389.outbox.canEdit && pr389.outbox.edited?.by === 'u_noura', pr389.outbox && { status: pr389.outbox.status, edited: pr389.outbox.edited });
const dc389 = await as('u_noura', 'POST', `/api/records/app_0389/outbox/${oid389}/discard`, {});
const nb389 = await as('u_noura', 'GET', '/api/proactive/briefing');
const fd389 = [...nb389.ask, ...nb389.done, ...nb389.notify].find((f: any) => f.id === a389.finding?.id);
check('record page: discarding cancels the draft and closes the card', dc389.outbox?.status === 'cancelled' && !fd389, { outbox: dc389.outbox?.status, finding: fd389 && [fd389.status, fd389.stage] });
check('a discarded draft cannot be queued', /409/.test(await fails(() => as('u_noura', 'POST', `/api/records/app_0389/outbox/${oid389}/queue`, {}))));

await as('u_noura', 'POST', `/api/proactive/findings/${f413?.id}/feedback`, { kind: 'not_now' });
nb = await as('u_noura', 'GET', '/api/proactive/briefing');
check('"Not now" hides 0413 until tomorrow', !card(nb.notify, 'app_0413') && !!card(nb.done, 'app_0425'), nb.notify.map((f: any) => f.recordId));

const tn = await as('u_aisha', 'GET', '/api/proactive/tuning');
const tv = tn.suggestions.find((t: any) => t.checkId === 'renewal-volume');
check('tuning: three waved-away alerts suggest 1.5× → 2×', tv?.from === 1.5 && tv.to === 2 && tv.count === 3 && (SHIFT % 7 ? /\d(\.\d)?×/ : /3\.5×/).test(tv.note.en), tv);
const ap2 = await as('u_aisha', 'POST', '/api/proactive/tuning/renewal-volume/apply', {});
check('tuning applied', ap2.check.def.params.threshold === 2 && !ap2.suggestions.some((t: any) => t.checkId === 'renewal-volume'), ap2.check.def.params);
const lg = (await as('u_omar', 'GET', '/api/ledger?limit=500')).entries.map((e: any) => e.action);
check('the ledger records every proactive step', ['proactive.drafted', 'proactive.approved', 'proactive.granted', 'proactive.grant_revoked', 'proactive.feedback', 'proactive.tuned', 'proactive.discarded', 'emergency.stopped', 'outbox.edited', 'outbox.discarded'].every((a) => lg.includes(a)), [...new Set(lg)].filter((a: any) => /proactive|emergency|outbox/.test(a)));

// 0c. Initiative: Off, Suggest or Autonomous within the installation's ceiling, per desk, per person.
const { config } = await import('../server/config.ts');
const { guard } = await import('../server/proactive/guard.ts');
const PS = await import('../server/proactive/store.ts');
let pr = await as('u_noura', 'GET', '/api/proactive/presence');
check('presence: status, today and upcoming', ['watching', 'waiting', 'working'].includes(pr.status.state) && pr.today.some((r: any) => r.kind === 'acted') && pr.upcoming.some((u: any) => u.kind === 'briefing') && pr.access.desks.some((d: any) => d.id === 'licensing' && d.on && d.watches.length), { state: pr.status.state, today: pr.today.map((r: any) => r.kind), upcoming: pr.upcoming.map((u: any) => u.kind) });
check('presence: only admins may change the initiative', !pr.initiative.canChange && (await as('u_aisha', 'GET', '/api/proactive/presence')).initiative.canChange);
check('officers cannot change the initiative', /403/.test(await fails(() => as('u_noura', 'PATCH', '/api/proactive/settings', { mode: 'off' }))));

const fInq0 = sb.ask.find((f: any) => f.checkId === 'new-inquiries');
let ps = await as('u_aisha', 'PATCH', '/api/proactive/settings', { mode: 'suggest' });
const sbS = await as('u_sara', 'GET', '/api/proactive/briefing');
const fInq = sbS.ask.find((f: any) => f.checkId === 'new-inquiries');
check('suggest: open proposals now wait because of Suggest mode, with no "Always"', ps.initiative.mode === 'suggest' && sbS.settings.mode === 'suggest' && fInq?.guard?.by === 'initiative' && fInq.canApprove && !fInq.canAlways, fInq?.guard);
const inq = PS.getCheck('new-inquiries')!.def;
PS.insertGrant(inq.id, 'u_khalid', 'draft', 'u_khalid');
check('suggest: an "Always do this" grant does not lift it', guard(inq, PS.getSettings()).by === 'initiative', guard(inq, PS.getSettings()));
for (const g of PS.listGrants('check_id = ?', inq.id)) PS.deleteGrant(g.id);

config.proactivity.mode = 'suggest';
check('the installation ceiling clamps the admins’ choice', /409/.test(await fails(() => as('u_aisha', 'PATCH', '/api/proactive/settings', { mode: 'autonomous' }))));
config.proactivity.mode = 'autonomous';

ps = await as('u_aisha', 'PATCH', '/api/proactive/settings', { mode: 'off' });
nb = await as('u_noura', 'GET', '/api/proactive/briefing');
const f415Id = f415?.id;
check('off: no briefing, no cards', ps.initiative.mode === 'off' && nb.settings.mode === 'off' && !nb.ask.length && !nb.done.length && !nb.notify.length && nb.heartbeat.checks === 0, { ask: nb.ask.length, done: nb.done.length });
const offRun = await as('u_aisha', 'POST', '/api/proactive/checks/missing-site-plan/run', {});
check('off: checks do not run, but a dry run still does', !offRun.ran && /off/.test(offRun.skipped?.en || '') && (await as('u_aisha', 'POST', '/api/proactive/checks/missing-site-plan/run?dry=1', {})).ran, offRun.skipped);
check('off: approving is refused', /409/.test(await fails(() => as('u_noura', 'POST', `/api/proactive/findings/${f415Id}/approve`, {}))));
check('off: nothing proactive in Needs you; presence says off', !(await as('u_noura', 'GET', '/api/activity/summary')).needsYou.some((i: any) => i.kind === 'proactive') && (await as('u_noura', 'GET', '/api/proactive/presence')).status.state === 'off');

ps = await as('u_aisha', 'PATCH', '/api/proactive/settings', { mode: 'autonomous' });
nb = await as('u_noura', 'GET', '/api/proactive/briefing');
const sbA = await as('u_sara', 'GET', '/api/proactive/briefing');
check('back to autonomous: the cards return and proposals go back to their own guard', ps.initiative.mode === 'autonomous' && nb.done.some((f: any) => f.id === f415Id) && sbA.ask.find((f: any) => f.checkId === 'new-inquiries')?.guard?.by === fInq0?.guard?.by, sbA.ask.map((f: any) => f.guard?.by));

await as('u_aisha', 'PATCH', '/api/proactive/settings', { desks: { licensing: false } });
nb = await as('u_noura', 'GET', '/api/proactive/briefing');
pr = await as('u_noura', 'GET', '/api/proactive/presence');
check('desk off: licensing cards leave the briefing', ![...nb.ask, ...nb.done, ...nb.notify].some((f: any) => f.desk.id === 'licensing') && pr.access.desks.find((d: any) => d.id === 'licensing')?.on === false, nb.done.map((f: any) => f.desk.id));
await as('u_aisha', 'PATCH', '/api/proactive/settings', { desks: { licensing: true } });

await as('u_aisha', 'PATCH', '/api/proactive/settings', { selfImprove: false });
check('self-improvement off: no tuning suggestions', !(await as('u_aisha', 'GET', '/api/proactive/tuning')).suggestions.length && !(await as('u_aisha', 'GET', '/api/proactive/presence')).memory.selfImprove);
await as('u_aisha', 'PATCH', '/api/proactive/settings', { selfImprove: true });
config.proactivity.selfImprove = false;
check('self-improvement can be ruled out for the installation', /409/.test(await fails(() => as('u_aisha', 'PATCH', '/api/proactive/settings', { selfImprove: false }).then(() => as('u_aisha', 'PATCH', '/api/proactive/settings', { selfImprove: true })))));
config.proactivity.selfImprove = true;
await as('u_aisha', 'PATCH', '/api/proactive/settings', { selfImprove: true });

await as('u_noura', 'PATCH', '/api/proactive/me', { level: 'off' });
nb = await as('u_noura', 'GET', '/api/proactive/briefing');
check('a person can turn the briefing off for themselves', nb.settings.level === 'off' && !nb.done.length && !nb.ask.length, nb.settings.level);
const me = await as('u_noura', 'PATCH', '/api/proactive/me', { level: 'all' });
nb = await as('u_noura', 'GET', '/api/proactive/briefing');
check('and back on', me.me.level === 'all' && nb.done.some((f: any) => f.id === f415Id));
const lg2 = (await as('u_omar', 'GET', '/api/ledger?limit=500')).entries.map((e: any) => e.action);
check('the ledger records initiative changes', ['proactive.mode_changed', 'proactive.initiative_changed', 'proactive.level_changed'].every((a) => lg2.includes(a)), [...new Set(lg2)].filter((a: any) => /proactive/.test(a)));

// 1. Licensing desk as Khalid.
let d = await as('u_khalid', 'GET', '/api/desks/licensing');
const rd = d.tasks.find((t: any) => t.id === 'renewal-decision');
check('licensing: one pending review (0408)', d.reviews.filter((r: any) => r.status === 'pending').length === 1, d.reviews.map((r: any) => [r.ref, r.status, r.decision?.outcome || r.outcome]));
check('renewal inbox has 14', rd.inbox === 14, rd.inbox);
check('ladder at suggest, not ready', rd.ladder.current === 'suggest' && !rd.ladder.ready, { n: rd.ladder.n, safety: rd.ladder.safety });

const run = await as('u_khalid', 'POST', '/api/desks/licensing/tasks/renewal-decision/run', {});
const rj = await waitJob('u_khalid', run.jobId);
check('renewal job finished', rj.job.status === 'done', rj.job.status);
d = await as('u_khalid', 'GET', '/api/desks/licensing');
const pending = d.reviews.filter((r: any) => r.status === 'pending');
check('15 pending reviews after the run', pending.length === 15, pending.length);
const plain = pending.filter((r: any) => !r.blocked && r.ref !== 'TL-2026-0408');
const sentIds: string[] = plain.map((r: any) => r.id);
const bulk = await as('u_khalid', 'POST', '/api/reviews/bulk-accept', { ids: sentIds });
const afterBulk = await Promise.all(sentIds.map((id) => as('u_khalid', 'GET', `/api/reviews/${id}`).then((x: any) => x.review?.status, () => 'unreadable')));
check('bulk accept: every draft sent is accepted, none is skipped, and each now reads as accepted', sentIds.length > 0 && JSON.stringify([...(bulk.accepted || [])].sort()) === JSON.stringify([...sentIds].sort()) && !bulk.skipped?.length && afterBulk.every((s) => s === 'accepted'), { sent: sentIds.length, bulk, afterBulk });

// 2. The lesson: test, two approvals, canary.
const t1 = await as('u_khalid', 'POST', '/api/lessons/L-1/test', {});
await waitJob('u_khalid', t1.jobId);
let L = await as('u_khalid', 'GET', '/api/lessons/L-1');
check('lesson tested → approving', L.lesson.status === 'approving', { status: L.lesson.status, test: L.lesson.test });
L = await as('u_khalid', 'POST', '/api/lessons/L-1/approve', {});
check('first approval keeps it approving', L.lesson.status === 'approving', L.lesson.status);
L = await as('u_aisha', 'POST', '/api/lessons/L-1/approve', {});
check('second approval → shadow', L.lesson.status === 'shadow', L.lesson.status);
const cj = await as('u_khalid', 'POST', '/api/lessons/L-1/canary', {});
await waitJob('u_khalid', cj.jobId);
L = await as('u_khalid', 'GET', '/api/lessons/L-1');
check('canary → active', L.lesson.status === 'active', L.lesson.status);

// 3. Ladder.
d = await as('u_khalid', 'GET', '/api/desks/licensing');
const rd2 = d.tasks.find((t: any) => t.id === 'renewal-decision');
check('ladder ready for draft', rd2.ladder.ready, { n: rd2.ladder.n, rate: rd2.ladder.rate, lower: rd2.ladder.lower, safety: rd2.ladder.safety, checks: rd2.ladder.checks });
if (rd2.ladder.ready) {
  const up = await as('u_khalid', 'POST', '/api/desks/licensing/tasks/renewal-decision/rung', { to: 'draft', note: 'Gates passed' });
  check('rung raised to draft', up.task.rung === 'draft', up.task.rung);
}
let actErr = '';
try {
  await as('u_khalid', 'POST', '/api/desks/licensing/tasks/renewal-decision/rung', { to: 'act' });
} catch (e) {
  actErr = (e as Error).message;
}
check('act is blocked by client policy', /policy|2026/i.test(actErr), actErr.slice(0, 160));

// 4. Inquiries replies as Sara.
const di = await as('u_sara', 'GET', '/api/desks/inquiries');
const rt = di.tasks[0];
const rr = await as('u_sara', 'POST', `/api/desks/inquiries/tasks/${rt.id}/run`, {});
const rjob = await waitJob('u_sara', rr.jobId);
check('replies job done', rjob.job.status === 'done', rjob.job.status);
const di2 = await as('u_sara', 'GET', '/api/desks/inquiries');
check('replies waiting in review', di2.reviews.filter((r: any) => r.status === 'pending').length > 0, di2.reviews.length);

// 4b. Prepared demo wording (demo/answers.yaml): the lookups run for real and every [n] is a source they returned.
const INSPECTOR_Q = 'What did the inspector find at TL-2026-0416, and what should we ask the applicant for?';
const cpw = await as('u_noura', 'POST', '/api/chat', { prompt: INSPECTOR_Q, deskId: 'licensing' });
const jpw = await waitJob('u_noura', cpw.jobId, ['done', 'failed', 'stopped']);
const pwText = jpw.job.final_text || '';
const pwCited = [...pwText.matchAll(/\[(\d+)\]/g)].map((m) => Number(m[1]));
check('prepared answer runs the real lookups', ['lookup_record', 'search_knowledge'].every((t) => jpw.steps.some((s: any) => s.tool === t)), jpw.steps.map((s: any) => s.tool || s.kind));
// The wording relies on the inspector's voice note, which is only in the Library where this computer
// can turn speech into text. Without it the offline model must quote the sources instead.
const { builtinSpeech: pwSpeech } = await import('../server/kb/transcribe.ts');
if (pwSpeech().ok) check('prepared answer uses the written wording', /two minor issues/.test(pwText) && !/\{cite:|Quoted from the sources/.test(pwText), pwText.slice(0, 200));
else check('prepared answer falls back to quoting the sources when the voice note could not be read', !/two minor issues|\{cite:/.test(pwText) && /TL-2026-0416/.test(pwText), pwText.slice(0, 120));
check('every prepared citation is a returned source', pwCited.length >= 5 && pwCited.every((n) => jpw.citations.some((c: any) => c.n === n)), { pwCited, have: jpw.citations.map((c: any) => c.n) });
const spw = await as('u_sara', 'POST', '/api/chat', { prompt: INSPECTOR_Q });
const jspw = await waitJob('u_sara', spw.jobId, ['done', 'failed', 'stopped']);
check('someone who cannot see the notice does not get the prepared wording', !/two minor issues/.test(jspw.job.final_text || ''), (jspw.job.final_text || '').slice(0, 160));

// 5. Chat as Noura: draft, then send → approval card for Khalid.
const c1 = await as('u_noura', 'POST', '/api/chat', { prompt: 'Draft a decision for TL-2026-0411', deskId: 'licensing' });
let j1 = await waitJob('u_noura', c1.jobId);
check('chat draft job', ['done', 'waiting'].includes(j1.job.status), { status: j1.job.status, steps: j1.steps.map((s: any) => s.tool || s.kind) });
const q = j1.questions.find((x: any) => x.status === 'pending');
if (q) {
  await as('u_noura', 'POST', `/api/questions/${q.id}/answer`, { answer: q.options?.[0]?.id || 'en' });
  j1 = await waitJob('u_noura', c1.jobId, ['done', 'failed', 'stopped']);
}
check('draft answer mentions the review queue', /review/i.test(j1.job.final_text || ''), (j1.job.final_text || '').slice(0, 200));
const c2 = await as('u_noura', 'POST', '/api/chat', { prompt: 'send it', threadId: c1.threadId, deskId: 'licensing' });
let j2 = await waitJob('u_noura', c2.jobId);
const q2 = j2.questions.find((x: any) => x.status === 'pending');
check('asks which language first', !!q2, q2?.question);
if (q2) {
  await as('u_noura', 'POST', `/api/questions/${q2.id}/answer`, { answer: 'both' });
  await new Promise((r) => setTimeout(r, 30));
  for (let i = 0; i < 200; i++) {
    j2 = await as('u_noura', 'GET', `/api/jobs/${c2.jobId}`);
    if (j2.approvals.length || ['done', 'failed', 'stopped'].includes(j2.job.status)) break;
    await new Promise((r) => setTimeout(r, 50));
  }
}
const ap = j2.approvals.find((a: any) => a.status === 'pending');
check('send needs approval from the desk owner', !!ap && ap.assignee === 'user:u_khalid', { status: j2.job.status, approvals: j2.approvals.map((a: any) => [a.tool, a.assignee, a.status, a.preview]) });
const kh = await as('u_khalid', 'GET', '/api/activity/summary');
check('Khalid sees the approval', kh.needsYou.some((i: any) => i.kind === 'approval'), kh.counts);
const khAp = kh.needsYou.find((i: any) => i.kind === 'approval' && i.jobId === c2.jobId);
check('the approver opens the job, not the requester’s conversation', khAp?.href === `#/activity?job=${c2.jobId}`, khAp?.href);
if (ap) {
  check('the approval shows the letter, and its text can be edited', !!ap.draft?.body && ap.draft.editable.includes('body') && /TL-2026-0411/.test(ap.draft.subject || ''), ap.draft && { subject: ap.draft.subject, editable: ap.draft.editable });
  check('the approver cannot change the recipient', /400/.test(await fails(() => as('u_khalid', 'POST', `/api/approvals/${ap.id}`, { decision: 'approve', edits: { to: 'elsewhere@example.com' } }))));
  const edited411 = `${ap.draft?.body || ''}\n\nThe licensing desk is open Sunday to Thursday, 7:30 to 14:30.`;
  await as('u_khalid', 'POST', `/api/approvals/${ap.id}`, { decision: 'approve', edits: { body: edited411 } });
  const j3 = await waitJob('u_noura', c2.jobId, ['done', 'failed', 'stopped']);
  const dk = await as('u_khalid', 'GET', '/api/desks/licensing');
  const apd = j3.approvals.find((a: any) => a.id === ap.id);
  check('the approval keeps what the approver changed', apd?.status === 'approved' && apd.edited?.body === edited411, apd && { status: apd.status, edited: Object.keys(apd.edited || {}) });
  const rv411 = dk.decided.find((r: any) => r.ref === 'TL-2026-0411' && r.status === 'edited');
  check('the desk learns from the edit: the review is marked edited', !!rv411 && (rv411.edited_en || '').includes('Sunday to Thursday'), dk.decided.filter((r: any) => r.ref === 'TL-2026-0411').map((r: any) => r.status));
  check('the edit is kept as a signal for the desk to learn from', dk.signals.some((x: any) => x.case_ref === 'TL-2026-0411' && x.kind === 'edit' && /Sunday to Thursday/.test(x.after || '')), dk.signals.slice(0, 5).map((x: any) => [x.case_ref, x.kind]));
  const led411 = (await as('u_omar', 'GET', '/api/ledger?limit=80')).entries.filter((e: any) => e.action.startsWith('approval.') && /edited/i.test(e.summary));
  check('the Ledger says the approver edited the letter', led411.length > 0, led411.map((e: any) => e.summary));
  check('letter queued in the outbox', /outbox|الصادر/i.test(j3.job.final_text || '') && dk.outbox.some((o: any) => o.ref === 'TL-2026-0411'), (j3.job.final_text || '').slice(0, 200));
  check('no duplicate draft left for 0411', !dk.reviews.some((r: any) => r.ref === 'TL-2026-0411' && r.status === 'pending'), dk.reviews.filter((r: any) => r.ref === 'TL-2026-0411').map((r: any) => r.status));
}

// 5b. Attachments: files, pasted text, Library documents and links in a conversation.
{
  const { buildXlsx, buildPptx, buildOdt } = await import('./fixtures.mts');
  const body = async (r: Response) => ({ status: r.status, ...((await r.json()) as any) });
  const upload = async (user: string, name: string, data: Buffer | string, type = 'application/octet-stream') => {
    const f = new FormData();
    f.append('file', new File([typeof data === 'string' ? data : new Uint8Array(data)], name, { type }));
    return body(await raw(user, 'POST', '/api/attachments', f));
  };
  const notes = '# Site visit notes\n\nThe kitchen extractor at Al Noor Bakery was cleaned on 2 November. The fire blanket is missing from the back kitchen.\n\n## Follow-up\n\nThe owner promised to install a fire blanket by 10 November and send a photo.';
  const md = await upload('u_noura', 'site-visit.md', notes, 'text/markdown');
  check('markdown file attached and read', md.status === 200 && md.attachment.docKind === 'md' && md.attachment.summary.passages >= 2 && !md.attachment.sent, md.attachment || md);
  const xl = await upload('u_noura', 'fees.xlsx', await buildXlsx([{ name: 'Fees', rows: [['Item', 'Fee (AED)'], ['Renewal', 1200], ['Late fine', 300]] }]));
  check('Excel workbook read sheet by sheet', xl.status === 200 && xl.attachment.docKind === 'xlsx' && xl.attachment.summary.sheets === 1 && xl.attachment.summary.rows === 2, xl.attachment?.summary || xl);
  const pp = await upload('u_noura', 'briefing.pptx', await buildPptx([{ title: 'Food truck permits', bullets: ['Grace period 30 days'] }, { title: 'Next steps', bullets: ['Publish the notice'], notes: 'Ask Legal first.' }]));
  check('PowerPoint deck read slide by slide', pp.status === 200 && pp.attachment.docKind === 'pptx' && pp.attachment.summary.slides === 2, pp.attachment?.summary || pp);
  const od = await upload('u_noura', 'memo.odt', await buildOdt([{ h: 'Memo' }, { p: 'Inspections move to Sunday mornings from December.' }]));
  check('OpenDocument text read', od.status === 200 && od.attachment.docKind === 'odt', od.attachment || od);
  const old = await upload('u_noura', 'old-letter.doc', 'x');
  check('older Office format refused with a reason', old.status === 415 && /older Office/i.test(old.error), old);
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  const img = await upload('u_noura', 'photo.png', png, 'image/png');
  check('photo attached', img.status === 200 && img.attachment.docKind === 'image' && img.attachment.summary.width === 1, img.attachment || img);
  const pv = await as('u_noura', 'GET', `/api/attachments/${xl.attachment.id}`);
  check('English file keeps English part labels for an Arabic-language person', pv.parts.map((p: any) => p.label).join('|') === 'Columns|rows 1–2' && pv.canAddToLibrary, pv.parts.map((p: any) => p.label));
  const other = await raw('u_sara', 'GET', `/api/attachments/${md.attachment.id}`);
  check('someone else cannot open the attachment', other.status === 404, other.status);
  for (const url of ['http://127.0.0.1:9/x', 'http://169.254.169.254/latest/meta-data', 'http://10.0.0.5/admin']) {
    const lk = await body(await raw('u_noura', 'POST', '/api/attachments/link', { url }));
    check(`link to an internal address refused: ${new URL(url).host}`, lk.status === 403, lk);
  }
  const lib = await body(await raw('u_noura', 'POST', '/api/library/import-link', { url: 'http://192.168.1.10/policy.pdf', collection: 'policies' }));
  check('Library import from an internal address refused', lib.status === 403, lib);
  const pasted = await as('u_noura', 'POST', '/api/attachments/text', { text: 'Meeting 4 Nov: agreed to extend the grace period for food trucks to 30 days.' });
  check('pasted text attached', pasted.attachment.kind === 'text' && pasted.attachment.summary.passages === 1, pasted.attachment);

  const chat = await as('u_noura', 'POST', '/api/chat', { prompt: 'When will the fire blanket be installed?', attachments: [md.attachment.id, xl.attachment.id, img.attachment.id] });
  const j = await waitJob('u_noura', chat.jobId, ['done', 'failed', 'stopped']);
  check('answer cites the attached file', j.job.status === 'done' && /10 November/.test(j.job.final_text || '') && j.citations.some((c: any) => c.attachmentId === md.attachment.id), { status: j.job.status, cites: j.citations.map((c: any) => [c.n, c.title, c.locator]) });
  check('the offline model says it cannot see the photo', j.steps.some((s: any) => /cannot see images/.test(s.detail || '')), j.steps.map((s: any) => s.detail));
  const th = await as('u_noura', 'GET', `/api/threads/${chat.threadId}`);
  const sentAtts = th.messages[0].attachments || [];
  check('the message keeps its attachments, marked sent', sentAtts.length === 3 && sentAtts.every((a: any) => a.sent && a.threadId === chat.threadId), sentAtts.map((a: any) => [a.name, a.sent]));
  const follow = await as('u_noura', 'POST', '/api/chat', { threadId: chat.threadId, prompt: 'What is the late fine?' });
  const jf = await waitJob('u_noura', follow.jobId, ['done', 'failed', 'stopped']);
  check('a follow-up looks in the earlier attachments', jf.steps.some((s: any) => s.tool === 'read_attachment') && /300/.test(jf.job.final_text || ''), (jf.job.final_text || '').slice(0, 200));
  const reuse = await body(await raw('u_noura', 'POST', '/api/chat', { prompt: 'again', attachments: [md.attachment.id] }));
  check('an attachment stays in its own conversation', reuse.status === 400, reuse);
  const delSent = await raw('u_noura', 'DELETE', `/api/attachments/${md.attachment.id}`);
  const delUnsent = await raw('u_noura', 'DELETE', `/api/attachments/${od.attachment.id}`);
  check('sent attachments cannot be deleted, unsent ones can', delSent.status === 409 && delUnsent.status === 200, [delSent.status, delUnsent.status]);
  const only = await as('u_noura', 'POST', '/api/chat', { attachments: [pasted.attachment.id] });
  const jo = await waitJob('u_noura', only.jobId, ['done', 'failed', 'stopped']);
  check('attachments alone get a summary', jo.job.status === 'done' && /30 days/.test(jo.job.final_text || ''), jo.job.title);

  const secret = await as('u_noura', 'POST', '/api/attachments/text', { text: 'Salary list draft for the licensing team, do not share.' });
  const up = await body(await raw('u_noura', 'PATCH', `/api/attachments/${secret.attachment.id}`, { classification: 'secret' }));
  check('cannot mark above your own clearance', up.status === 403, up);
  await as('u_noura', 'PATCH', `/api/attachments/${secret.attachment.id}`, { classification: 'confidential' });
  const cj = await as('u_noura', 'POST', '/api/chat', { prompt: 'What is this?', attachments: [secret.attachment.id] });
  const jc = await waitJob('u_noura', cj.jobId, ['done', 'failed', 'stopped']);
  check('a confidential attachment raises the job to confidential', jc.job.data_class === 'confidential', jc.job.data_class);

  const fp = await raw('u_noura', 'GET', `/api/attachments/${img.attachment.id}/file`);
  const fx = await raw('u_noura', 'GET', `/api/attachments/${xl.attachment.id}/file`);
  check('photos open in the browser, other files download', fp.headers.get('content-type') === 'image/png' && /^inline/.test(fp.headers.get('content-disposition') || '') && /^attachment/.test(fx.headers.get('content-disposition') || '') && fx.headers.get('x-content-type-options') === 'nosniff', [fp.headers.get('content-disposition'), fx.headers.get('content-disposition'), fx.headers.get('x-content-type-options')]);
  check('files keep their own short cache, and only Sullam\'s own pages load them', [fp, fx].every((r) => r.headers.get('cache-control') === 'private, max-age=300' && r.headers.get('cross-origin-resource-policy') === 'same-origin'), [fp, fx].map((r) => [r.headers.get('cache-control'), r.headers.get('cross-origin-resource-policy')]));
  const tl = await as('u_noura', 'POST', `/api/attachments/${xl.attachment.id}/to-library`, { access: 'me' });
  check('an attachment can be added to the Library, in the file\'s own language', !!tl.document?.id && tl.document.lang === 'en', tl.document && [tl.document.id, tl.document.lang]);
  const proof = await as('u_noura', 'GET', `/api/jobs/${chat.jobId}/proof`);
  check('the proof pack lists the attachments', /site-visit\.md/.test(proof.markdown) && /photo\.png/.test(proof.markdown), proof.markdown.slice(0, 120));
  const la = (await as('u_omar', 'GET', '/api/ledger?limit=500')).entries.map((e: any) => e.action);
  check('the ledger records attachments added and classified', la.includes('attachment.added') && la.includes('attachment.classified'), la.filter((a: string) => a.startsWith('attachment')));
}

// 5c. Outside agents: a local agent (Agent Client Protocol), another Sullam over A2A, their limits; token use.
{
  const { setAgentFetch } = await import('../server/agents/net.ts');
  // Outside-agent HTTP goes to this same Sullam through app.fetch: a real A2A round trip without a port.
  setAgentFetch(async (url, init) => app.fetch(new Request(url, init)));
  /** Runs a chat job to the end, answering questions with the first option and letting `approver` decide approvals. */
  const drive = async (user: string, jobId: string, approver = user, decision: 'approve' | 'reject' = 'approve') => {
    const seen = new Set<string>();
    for (let i = 0; i < 40; i++) {
      const d = await waitJob(user, jobId);
      if (['done', 'failed', 'stopped'].includes(d.job.status)) return d;
      for (const q of d.questions.filter((x: any) => x.status === 'pending' && !seen.has(x.id))) {
        seen.add(q.id);
        await as(user, 'POST', `/api/questions/${q.id}/answer`, { answer: q.options?.[0]?.id || 'ok' });
      }
      for (const a of d.approvals.filter((x: any) => x.status === 'pending' && !seen.has(x.id))) {
        seen.add(a.id);
        await as(approver, 'POST', `/api/approvals/${a.id}`, { decision });
      }
      await new Promise((r) => setTimeout(r, 40));
    }
    return waitJob(user, jobId, ['done', 'failed', 'stopped']);
  };
  const list = await as('u_aisha', 'GET', '/api/agents');
  const lc = list.agents.find((a: any) => a.local?.id === 'letter-checker');
  check('the sample local agent is set up and on', lc?.enabled && lc.kind === 'acp' && lc.residency === 'on-premises' && lc.toolName === 'agent_letter_checker' && !('token' in lc), lc);
  check('officers cannot open outside agents', /403/.test(await fails(() => as('u_noura', 'GET', '/api/agents'))));
  check('a local agent must be one IT declared on the server', /declared/.test(await fails(() => as('u_aisha', 'POST', '/api/agents', { kind: 'acp', name: 'Shell', localId: 'bash' }))));
  check('a webhook body template must stay valid JSON', /valid JSON/.test(await fails(() => as('u_aisha', 'POST', '/api/agents', { kind: 'http', name: 'Bad hook', url: 'http://n8n:5678/webhook/x', config: { bodyTemplate: '{"task": {{task}}}' } }))));
  const tl = await as('u_aisha', 'POST', `/api/agents/${lc.id}/test`, {});
  check('Test starts the local agent and opens a session', tl.ok && /Letter checker/.test(tl.message), tl);

  // Sullam drafts the letter, hands it to the local agent; the agent asks before saving its report.
  const lj = await as('u_noura', 'POST', '/api/chat', { prompt: 'Draft a decision for TL-2026-0416 and ask the letter checker to check it', deskId: 'licensing' });
  const jl = await drive('u_noura', lj.jobId);
  const st = jl.steps.find((s: any) => s.tool === 'agent_letter_checker');
  const perm = jl.approvals.find((a: any) => a.tool === 'agent_letter_checker:permission');
  check('the local agent checked the draft Sullam wrote', jl.job.status === 'done' && st?.status === 'done' && jl.steps.some((s: any) => s.tool === 'desk_draft' && s.status === 'done') && (st.args?.context || '').includes('TL-2026-0416') && /Letter checker answered/.test(jl.job.final_text || '') && /of 5 pass/.test(jl.job.final_text || ''), { status: jl.job.status, steps: jl.steps.map((s: any) => [s.tool || s.kind, s.status]), text: (jl.job.final_text || '').slice(0, 300) });
  check('its request to save a file went to a person', perm?.status === 'approved' && perm.assignee === 'user:u_noura' && /asks: Save the report/.test(perm.preview), perm && [perm.status, perm.assignee, perm.preview]);
  const report = path.join(dir, 'agent-work', lj.jobId, 'letter-check.md');
  check('the report is saved in the agent’s own working folder', fs.existsSync(report) && /of 5 pass/.test(fs.readFileSync(report, 'utf8')), report);
  const lr = await as('u_noura', 'POST', '/api/chat', { prompt: 'Ask the letter checker to check this: Dear applicant, please send the site plan.' });
  const jr = await drive('u_noura', lr.jobId, 'u_noura', 'reject');
  check('when the person says no, nothing is saved and the answer says so', jr.job.status === 'done' && /Did not save the report/.test(jr.job.final_text || '') && !fs.existsSync(path.join(dir, 'agent-work', lr.jobId, 'letter-check.md')), (jr.job.final_text || '').slice(0, 300));
  const { runningLocal, pausableTimer } = await import('../server/agents/acpClient.ts');
  check('no local agent process is left running', runningLocal() === 0, runningLocal());
  // The agent's time limit stops while a person decides on its request.
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  let expired = 0;
  const clk = pausableTimer(150, () => expired++);
  await sleep(50);
  clk.pause();
  clk.pause();
  await sleep(250);
  clk.resume();
  const midway = expired;
  clk.resume();
  await sleep(40);
  const soon = expired;
  await sleep(120);
  clk.stop();
  check('the agent time limit pauses while a person decides', midway === 0 && soon === 0 && expired === 1, [midway, soon, expired]);

  // Another organisation's Sullam over A2A (here: this one, through its own /a2a endpoint).
  const tok = await as('u_aisha', 'POST', '/api/integrations/tokens', { name: 'Peer municipality', scopes: ['a2a'], userId: 'u_khalid' });
  const peer = await as('u_aisha', 'POST', '/api/agents', { kind: 'a2a', name: 'Peer Sullam', url: 'http://sullam-self/', token: tok.token, description: 'A neighbouring municipality’s Sullam.' });
  check('a cloud agent starts at Internal, ask first, outside risk', peer.agent.residency === 'cloud' && peer.agent.maxClass === 'internal' && peer.agent.askFirst && peer.agent.risk === 'external' && peer.agent.hasToken && !JSON.stringify(peer).includes(tok.token), peer.agent);
  check('Confidential to a cloud agent needs an explicit yes', /Confirm/.test(await fails(() => as('u_aisha', 'PUT', `/api/agents/${peer.agent.id}`, { maxClass: 'confidential' }))));
  const tp = await as('u_aisha', 'POST', `/api/agents/${peer.agent.id}/test`, {});
  check('Test reads the peer’s agent card', tp.ok && /A2A 1\.0/.test(tp.message) && tp.agent.card?.skills?.length > 0, tp.message);
  await as('u_aisha', 'POST', `/api/agents/${peer.agent.id}/enable`, { enabled: true });
  const pj = await as('u_noura', 'POST', '/api/chat', { prompt: 'Ask the peer Sullam what documents a trade licence renewal needs' });
  const jp = await drive('u_noura', pj.jobId);
  const pa = jp.approvals.find((a: any) => a.tool === 'agent_peer_sullam');
  check('sending a task outside waits for a person first', pa?.status === 'approved' && /leaves the organisation/.test(pa.preview), pa && [pa.status, pa.preview]);
  check('the peer answered over A2A, quoted as from outside', jp.job.status === 'done' && /Peer Sullam answered/.test(jp.job.final_text || '') && jp.steps.some((s: any) => s.tool === 'agent_peer_sullam' && s.status === 'done' && /A2A 1\.0/.test(s.detail || '')), { text: (jp.job.final_text || '').slice(0, 300), steps: jp.steps.map((s: any) => [s.tool, s.status, s.detail]) });
  const kj = (await as('u_khalid', 'GET', '/api/jobs?limit=20')).jobs?.find((j: any) => j.origin === 'a2a');
  check('on the other side it ran as a job for the token’s owner', !!kj && kj.user_id === 'u_khalid', kj && [kj.origin, kj.user_id, kj.status]);
  const conf = await as('u_noura', 'POST', '/api/attachments/text', { text: 'Draft disciplinary note about a named inspector. Not for sharing.' });
  await as('u_noura', 'PATCH', `/api/attachments/${conf.attachment.id}`, { classification: 'confidential' });
  const cj = await as('u_noura', 'POST', '/api/chat', { prompt: 'Ask the peer Sullam about this note', attachments: [conf.attachment.id] });
  const jc = await drive('u_noura', cj.jobId);
  const ds = jc.steps.find((s: any) => s.tool === 'agent_peer_sullam');
  check('confidential work is not handed to an Internal-only agent', ds?.status === 'denied' && /confidential.*internal/i.test(ds.detail || '') && !jc.approvals.some((a: any) => a.tool === 'agent_peer_sullam'), ds && [ds.status, ds.detail]);
  await as('u_aisha', 'POST', `/api/agents/${peer.agent.id}/enable`, { enabled: false });
  const offJob = await as('u_noura', 'POST', '/api/chat', { prompt: 'Ask the peer Sullam what documents a trade licence renewal needs' });
  const jo = await drive('u_noura', offJob.jobId);
  check('a switched-off agent is not offered to the model', !jo.steps.some((s: any) => s.tool === 'agent_peer_sullam'), jo.steps.map((s: any) => s.tool));
  const la = (await as('u_omar', 'GET', '/api/ledger?limit=500')).entries.map((e: any) => e.action);
  check('the ledger records every hand-off and admin change', la.filter((a: string) => a === 'agents.delegated').length >= 3 && ['agents.added', 'agents.tested', 'agents.enabled', 'agents.disabled'].every((a) => la.includes(a)), la.filter((a: string) => a.startsWith('agents.')));
  setAgentFetch(null);

  // Token use is metered per job; the saver is on by default.
  check('jobs record token use with the saver on', !!jl.job.usage?.saver && jl.job.usage.turns >= 3 && jl.job.usage.sent > 0 && jl.job.usage.full >= jl.job.usage.sent, jl.job.usage);
}

// 5d. Any HTTP model API: an in-house gateway with its own JSON, and Ollama's native line-by-line stream.
{
  // A fake model server at llm.internal. It answers in its own shape and calls tools only through text tags.
  const seen: { path: string; headers: Record<string, string>; body: any }[] = [];
  const realFetch = globalThis.fetch;
  const reply = (q: string, instructions: string) => {
    if (q.includes('<tool_result')) return 'From the library: a renewal needs the current licence, a valid lease and the civil defence certificate. (in-house model)';
    if (instructions.includes('search_knowledge')) return 'Let me look that up.\n<tool_call>{"name": "search_knowledge", "arguments": {"query": "trade licence renewal documents"}}</tool_call>';
    if (instructions.includes('- echo:')) return '<tool_call>{"name":"echo","arguments":{"text":"ping"}}</tool_call>';
    return 'ready';
  };
  globalThis.fetch = (async (input: any, init?: any) => {
    const url = typeof input === 'string' ? input : input.url;
    if (!String(url).startsWith('http://llm.internal/')) return realFetch(input, init);
    const p = new URL(url).pathname;
    const body = JSON.parse(init?.body || '{}');
    seen.push({ path: p, headers: Object.fromEntries(new Headers(init?.headers).entries()), body });
    if (p === '/v1/answer') {
      const text = reply(body.query || '', body.instructions || '');
      return new Response(JSON.stringify({ data: { answer: text }, usage: { prompt_tokens: 120, completion_tokens: 9 } }), { headers: { 'content-type': 'application/json' } });
    }
    if (p === '/api/chat') {
      const sys = body.messages?.find((m: any) => m.role === 'system')?.content || '';
      const last = [...(body.messages || [])].reverse().find((m: any) => m.role === 'user')?.content || '';
      const text = reply(last, sys);
      // Split mid-tag so the parser has to hold text back.
      const parts = [text.slice(0, 7), text.slice(7, 19), text.slice(19)].filter(Boolean);
      const lines = parts.map((s) => JSON.stringify({ message: { role: 'assistant', content: s }, done: false })).concat(JSON.stringify({ done: true, prompt_eval_count: 88, eval_count: 5 }));
      return new Response(lines.join('\n') + '\n', { headers: { 'content-type': 'application/x-ndjson' } });
    }
    return new Response('{"error":"no such path"}', { status: 404 });
  }) as typeof fetch;

  const cat = await as('u_aisha', 'GET', '/api/models/catalog');
  const gw = cat.presets.find((x: any) => x.id === 'inhouse-gateway');
  check('the catalog offers "Any HTTP model API" with ready examples', cat.providers.some((x: any) => x.kind === 'custom-http') && !!gw && cat.presets.some((x: any) => x.id === 'ollama-native'), cat.presets.map((x: any) => x.id));
  const conn = { kind: 'custom-http', name: 'In-house gateway', baseUrl: 'http://llm.internal/v1/answer', apiKey: 'gw-secret-123', residency: 'client-network', maxClass: 'secret', extra: { ...gw.extra } };
  check('a template that is not JSON is refused', /valid JSON/.test(await fails(() => as('u_aisha', 'POST', '/api/models/connections', { ...conn, extra: { ...conn.extra, bodyTemplate: '{"query": {{last_user}} ' } }))));
  check('an unknown placeholder is refused by name', /\{\{question\}\}/.test(await fails(() => as('u_aisha', 'POST', '/api/models/connections', { ...conn, extra: { ...conn.extra, bodyTemplate: '{"query": "{{question}}"}' } }))));
  const t1 = await as('u_aisha', 'POST', '/api/models/draft/test', { ...conn, model: 'default' });
  const first = seen.find((s) => s.path === '/v1/answer');
  const second = seen.filter((s) => s.path === '/v1/answer')[1];
  check('Test passes, including a tool call read from the text', t1.ok && t1.reply === 'ready' && t1.tools === true && t1.usage?.inputTokens === 120 && t1.usage?.outputTokens === 9, t1);
  check('the template is filled: question, history without instructions, key in its header', first?.body.query === 'Reply with the single word: ready' && Array.isArray(first.body.history) && first.body.history.every((m: any) => m.role !== 'system') && /connection test/.test(first.body.instructions) && first.body.options?.max_tokens === 256 && first.headers['x-api-key'] === 'gw-secret-123' && !first.headers.authorization, first);
  check('tools are described in the instructions, compactly', /You can use tools/.test(second?.body.instructions || '') && /- echo: Returns the text it is given\./.test(second?.body.instructions || ''), (second?.body.instructions || '').slice(-300));

  // Ollama's native API: one JSON object per line, the answer at message.content.
  const ol = cat.presets.find((x: any) => x.id === 'ollama-native');
  const t2 = await as('u_aisha', 'POST', '/api/models/draft/test', { kind: 'custom-http', name: 'Ollama native', baseUrl: 'http://llm.internal/api/chat', residency: 'on-box', maxClass: 'secret', extra: ol.extra, model: 'qwen3:8b' });
  const oc = seen.find((s) => s.path === '/api/chat');
  check('a line-by-line stream works, tags split across lines included', t2.ok && t2.reply === 'ready' && t2.tools === true && t2.usage?.inputTokens === 88 && oc?.body.model === 'qwen3:8b' && oc.body.stream === true && oc.body.options?.num_predict === 256, { t2, body: oc?.body });

  // Saved as the default model, it runs a real agent job: the tool call comes back as text and Sullam runs it.
  const saved = await as('u_aisha', 'POST', '/api/models/connections', { ...conn, alias: { name: 'In-house', model: 'default', purpose: 'agent', isDefault: true } });
  check('the key is stored but never returned', saved.connection.hasKey && !JSON.stringify(saved).includes('gw-secret-123'), saved.connection);
  const cj = await as('u_noura', 'POST', '/api/chat', { prompt: 'What documents does a trade licence renewal need?' });
  const jc = await waitJob('u_noura', cj.jobId, ['done', 'failed', 'stopped']);
  const sk = jc.steps.find((s: any) => s.tool === 'search_knowledge');
  check('an agent job runs on the custom model and uses a tool through it', jc.job.status === 'done' && sk?.status === 'done' && /in-house model/.test(jc.job.final_text || '') && !/tool_call/.test(jc.job.final_text || ''), { status: jc.job.status, steps: jc.steps.map((s: any) => [s.tool || s.kind, s.status]), text: (jc.job.final_text || '').slice(0, 200) });
  // After the answer the same model is asked once more, for a short title: that request is not part of the job.
  const isTitle = (s: any) => /name conversations for a list/.test(s.body.instructions || '');
  const followUp = seen.filter((s) => s.path === '/v1/answer' && !isTitle(s)).pop();
  check('the tool result went back to the model as text', /<tool_result name="search_knowledge">/.test(followUp?.body.query || ''), (followUp?.body.query || '').slice(0, 200));
  for (let i = 0; i < 40 && !seen.some(isTitle); i++) await new Promise((r) => setTimeout(r, 25));
  const titled = seen.filter(isTitle).pop();
  check('the title is asked of the model that answered, with the first exchange as data', !!titled && titled.path === '/v1/answer' && /<person>\nWhat documents does a trade licence renewal need\?\n<\/person>/.test(titled.body.query || '') && /<answer>/.test(titled.body.query || ''), (titled?.body.query || '').slice(0, 160));
  await as('u_aisha', 'PATCH', '/api/models/aliases/al_auto', { isDefault: true });
  await as('u_aisha', 'DELETE', `/api/models/connections/${saved.connection.id}`);
  globalThis.fetch = realFetch;
}

// 5e. Reading files: scanned pages and photos of documents (text recognition), recordings (speech recognition).
{
  const { builtinSpeech } = await import('../server/kb/transcribe.ts');
  const { tesseractInstalled } = await import('../server/kb/reading.ts');
  const fixture = (name: string) => fs.readFileSync(new URL(`./fixtures/${name}`, import.meta.url));
  const tryFile = async (name: string, data: Buffer, type: string, classification = 'internal') => {
    const f = new FormData();
    f.append('file', new File([new Uint8Array(data)], name, { type }));
    f.append('classification', classification);
    const r = await raw('u_aisha', 'POST', '/api/library/reading/try', f);
    return { status: r.status, ...((await r.json()) as any) };
  };
  const lib = (await as('u_khalid', 'GET', '/api/library/documents?collection=Inspections')).documents;
  const notice = lib.find((d: any) => d.fileName === 'site-inspection-notice-ins-2026-0731.pdf');
  const voice = lib.find((d: any) => d.fileName === 'inspection-voice-note-0731.m4a');
  if (tesseractInstalled()) {
    const nd = await as('u_khalid', 'GET', `/api/library/documents/${notice?.id}`);
    const o = nd.document.meta.ocr || {};
    check('the scanned notice was read by text recognition when the pack loaded', /Tesseract/.test(o.engine || '') && JSON.stringify(o.pages) === '[1]' && o.confidence >= 60 && nd.passages.some((p: any) => /OCR/.test(p.label)), o);
    const s = await as('u_khalid', 'POST', '/api/library/search', { q: 'temperature log' });
    check('what was read from the scan can be searched', s.results.some((x: any) => x.document?.id === notice.id || x.docId === notice.id || x.id === notice.id), s.results.slice(0, 3).map((x: any) => x.title || x.document?.title));
    const mixed = await tryFile('mixed-scan.pdf', fixture('mixed-scan.pdf'), 'application/pdf');
    check('Try a file: only the scanned page of a mixed PDF is read', mixed.status === 200 && JSON.stringify(mixed.ocr?.pages) === '[2]' && mixed.ocr?.via === 'builtin', mixed.ocr || mixed);
    const photo = await tryFile('notice.png', fixture('notice.png'), 'image/png');
    check('Try a file: a photo of a document gives its text', photo.status === 200 && photo.passages.some((p: any) => /INS-2026-0731/.test(p.text)), photo.passages?.map((p: any) => p.text.slice(0, 60)));
  } else
    for (const label of ['the scanned notice was read by text recognition when the pack loaded', 'what was read from the scan can be searched', 'Try a file: only the scanned page of a mixed PDF is read', 'Try a file: a photo of a document gives its text'])
      console.log(`SKIP  ${label} (text recognition is not installed here)`);
  if (builtinSpeech().ok && voice) {
    const vd = await as('u_khalid', 'GET', `/api/library/documents/${voice.id}`);
    check('the voice note was transcribed with timed passages', vd.document.kind === 'audio' && vd.passages.length > 0 && vd.passages.every((p: any) => typeof p.t === 'number') && vd.passages.some((p: any) => /temperature/i.test(p.text)) && vd.document.meta.speech?.via === 'builtin', { speech: vd.document.meta.speech, first: vd.passages[0]?.text });
  } else check(`built-in speech is unavailable: the voice note was skipped (${builtinSpeech().reason || 'not in the pack'})`, !voice);

  check('officers cannot open the reading settings', /403/.test(await fails(() => as('u_noura', 'GET', '/api/library/reading'))));
  const off = await as('u_aisha', 'PUT', '/api/library/reading', { ocr: 'off' });
  const tried = await tryFile('notice.png', fixture('notice.png'), 'image/png');
  check('with text recognition off, a photo gives only its caption', off.settings.ocr === 'off' && tried.status === 200 && !tried.ocr && tried.passages.length === 0, { ocr: tried.ocr, n: tried.passages?.length });
  const back = await as('u_aisha', 'PUT', '/api/library/reading', { ocr: 'builtin' });
  check('the setting goes back', back.settings.ocr === 'builtin', back.settings);
  const sec = await tryFile('notice.png', fixture('notice.png'), 'image/png', 'secret');
  check('a Secret file is read on this server, by the built-in engine', sec.status === 200 && sec.classification === 'secret' && (!tesseractInstalled() || sec.ocr?.via === 'builtin'), [sec.classification, sec.ocr?.engine]);

  // An in-house speech server (OpenAI-style /audio/transcriptions), faked here.
  const realFetch = globalThis.fetch;
  let sent: FormData | null = null;
  globalThis.fetch = (async (input: any, init?: any) => {
    const url = typeof input === 'string' ? input : input.url;
    if (!String(url).startsWith('http://stt.internal/')) return realFetch(input, init);
    sent = init?.body as FormData;
    return new Response(JSON.stringify({ text: 'Temperature log missing for three days. Hand-wash sign missing.', language: 'english', duration: 6.2, segments: [{ start: 0, end: 3.1, text: 'Temperature log missing for three days.' }, { start: 3.1, end: 6.2, text: 'Hand-wash sign missing.' }] }), { headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  const made = await as('u_aisha', 'POST', '/api/models/connections', { kind: 'openai-compatible', name: 'In-house speech', baseUrl: 'http://stt.internal/v1', residency: 'client-network', maxClass: 'secret', alias: { name: 'In-house speech', model: 'whisper-large-v3', purpose: 'transcribe' } });
  await as('u_aisha', 'PUT', '/api/library/reading', { speech: 'model', speechAlias: made.alias.id });
  const sp = await tryFile('voice-note.m4a', fs.readFileSync(new URL('../packs/demo-municipal/library/inspections/inspection-voice-note-0731.m4a', import.meta.url)), 'audio/mp4');
  const sentFile = (sent as FormData | null)?.get('file') as File | null;
  check('a recording goes to the in-house speech model and comes back timed', sp.status === 200 && sp.speech?.via === 'model' && sp.speech?.engine === 'In-house speech' && sp.passages.length >= 1 && sp.passages[0].t === 0 && /Temperature log/.test(sp.passages.map((p: any) => p.text).join(' ')), { speech: sp.speech, passages: sp.passages?.map((p: any) => [p.t, p.text]) , error: sp.error });
  check('the request names the model and asks for timings', (sent as FormData | null)?.get('model') === 'whisper-large-v3' && (sent as FormData | null)?.get('response_format') === 'verbose_json' && !!sentFile && sentFile.size > 1000, [(sent as FormData | null)?.get('model'), (sent as FormData | null)?.get('response_format'), sentFile?.size]);
  await as('u_aisha', 'PUT', '/api/library/reading', { speech: 'builtin', speechAlias: null });
  await as('u_aisha', 'DELETE', `/api/models/connections/${made.connection.id}`);
  globalThis.fetch = realFetch;
  const la = (await as('u_omar', 'GET', '/api/ledger?limit=500')).entries.map((e: any) => e.action);
  check('the ledger records reading changes and tries', la.includes('library.reading.changed') && la.includes('library.reading.tried'), la.filter((a: string) => a.startsWith('library.reading')));

  // Files are streamed in pieces, so a recording can seek; an uploaded web page never opens as a page.
  if (notice) {
    const cookie = await login('u_khalid');
    const part = await app.fetch(new Request(`http://x/api/library/file/${notice.id}`, { headers: { cookie, range: 'bytes=0-99' } }));
    const bytes = new Uint8Array(await part.arrayBuffer());
    check('a byte range comes back as 206 with exactly those bytes', part.status === 206 && /^bytes 0-99\//.test(part.headers.get('content-range') || '') && bytes.length === 100, [part.status, part.headers.get('content-range'), bytes.length]);
    // The Library sends its files through the same sendFile as attachments and record files (#570): if it stopped,
    // these headers would go.
    const dl = await app.fetch(new Request(`http://x/api/library/file/${notice.id}?download=1`, { headers: { cookie } }));
    await dl.arrayBuffer();
    const hd = (r: Response) => ({ disposition: r.headers.get('content-disposition'), sniff: r.headers.get('x-content-type-options'), csp: r.headers.get('content-security-policy') });
    check('a Library file downloads under its own name, with no sniffing and in a sandbox, like every other file', dl.status === 200 && /^attachment; filename\*=UTF-8''/.test(dl.headers.get('content-disposition') || '') && [dl, part].every((r) => r.headers.get('x-content-type-options') === 'nosniff' && /sandbox/.test(r.headers.get('content-security-policy') || '')), [hd(dl), hd(part)]);
  }
  const hf = new FormData();
  hf.append('file', new File(['<script>alert(1)</script>'], 'page.html', { type: 'text/html' }));
  const up = await as('u_noura', 'POST', '/api/records/files', hf);
  const got = await raw('u_noura', 'GET', `/api/records/files/${up.file.id}`);
  check('an uploaded web page downloads, it never runs inside Sullam', /^attachment/.test(got.headers.get('content-disposition') || '') && got.headers.get('x-content-type-options') === 'nosniff' && /sandbox/.test(got.headers.get('content-security-policy') || ''), [got.headers.get('content-disposition'), got.headers.get('content-security-policy')]);
}

// 5f. Hardening: zip bombs, page headers, live-event topics, where personal model accounts may point.
{
  const { buildZipBomb } = await import('./fixtures.mts');
  const bf = new FormData();
  bf.append('file', new File([new Uint8Array(await buildZipBomb(400, true))], 'report.docx', { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }));
  const bomb = await raw('u_noura', 'POST', '/api/attachments', bf);
  const bj = (await bomb.json()) as any;
  check('a zip bomb dressed as a Word file is refused before it is unpacked', bomb.status >= 400 && bomb.status < 500 && /expands to far more/.test(bj.error), [bomb.status, bj.error]);

  // The web page itself is served by the production entry; the same headers wrap it.
  const { Hono } = await import('hono');
  const { securityHeaders } = await import('../server/app.ts');
  const probe = new Hono().use('*', securityHeaders).get('/', (c) => c.html('<p>probe</p>'));
  const pg = await probe.fetch(new Request('http://x/'));
  const csp = pg.headers.get('content-security-policy') || '';
  check('pages carry a strict content policy', /script-src 'self'/.test(csp) && /frame-ancestors 'none'/.test(csp) && /object-src 'none'/.test(csp), csp);
  const hj = await raw('u_noura', 'GET', '/api/health');
  check('every answer says: no sniffing, no framing, no referrer outside', hj.headers.get('x-content-type-options') === 'nosniff' && hj.headers.get('x-frame-options') === 'DENY' && hj.headers.get('referrer-policy') === 'same-origin', [...hj.headers.entries()].filter(([k]) => /x-|referrer|permissions/.test(k)));
  // What /api answers stays out of the browser's disk cache (a shared computer at a counter) and out of other sites' pages.
  const apiAnswers = [await raw('u_noura', 'GET', '/api/me'), await raw('u_noura', 'GET', '/api/threads')];
  check('api answers: not kept by the browser, not loaded by other sites', apiAnswers.every((r) => r.status === 200 && r.headers.get('cache-control') === 'no-store' && r.headers.get('cross-origin-resource-policy') === 'same-origin'), apiAnswers.map((r) => [r.status, r.headers.get('cache-control'), r.headers.get('cross-origin-resource-policy')]));
  const embedJs = await raw('u_noura', 'GET', '/embed.js');
  check('the embed script keeps its own headers: loadable from other sites, cached a few minutes', embedJs.status === 200 && embedJs.headers.get('cross-origin-resource-policy') === 'cross-origin' && embedJs.headers.get('cache-control') === 'public, max-age=300', [embedJs.status, embedJs.headers.get('cross-origin-resource-policy'), embedJs.headers.get('cache-control')]);

  const theirs = (await as('u_khalid', 'GET', '/api/routines')).routines.map((r: any) => r.id);
  const saras = new Set((await as('u_sara', 'GET', '/api/routines')).routines.map((r: any) => r.id));
  const hidden = theirs.find((id: string) => !saras.has(id));
  const es = await raw('u_sara', 'GET', `/api/events?topics=${encodeURIComponent(['made-up:1', `routine:${hidden}`, 'ledger', ...Array.from({ length: 30 }, (_, i) => `job:x${i}`)].join(','))}`);
  check('live events: still a stream, never cached', (es.headers.get('content-type') || '').startsWith('text/event-stream') && /no-(cache|store)/.test(es.headers.get('cache-control') || '') && es.headers.get('cross-origin-resource-policy') === 'same-origin', [es.headers.get('content-type'), es.headers.get('cache-control'), es.headers.get('cross-origin-resource-policy')]);
  const reader = es.body!.getReader();
  const first = new TextDecoder().decode((await reader.read()).value);
  await reader.cancel();
  const ready = JSON.parse(first.match(/data: (.*)/)?.[1] || '{}');
  check('live events: unknown topics and other desks\' routines are not delivered', !!hidden && JSON.stringify(ready.topics) === JSON.stringify(['global', 'user:u_sara']), ready.topics);

  const mine = async (baseUrl: string) => (await raw('u_noura', 'POST', '/api/models/mine', { kind: 'openai-compatible', baseUrl, model: 'any', apiKey: 'k' })).json() as Promise<any>;
  const inside = await mine('https://10.0.0.5/v1');
  const plain = await mine('http://api.example.com/v1');
  const meta = await mine('https://169.254.169.254/v1');
  check('a personal account cannot point inside the network', /inside the organisation's network/.test(inside.error || ''), inside);
  check('a personal account must use https', /https/.test(plain.error || ''), plain);
  check('cloud metadata addresses are never called', /metadata/.test(meta.error || ''), meta);
  const dt = await (await raw('u_noura', 'POST', '/api/models/draft/test', { kind: 'openai-compatible', baseUrl: 'http://models.internal/v1', apiKey: 'k', model: 'x' })).json() as any;
  check('Test on a personal draft does not reach internal addresses either', /inside the organisation's network|https/.test(dt.error || dt.message || ''), dt);
  const at = await (await raw('u_aisha', 'POST', '/api/models/draft/test', { kind: 'openai-compatible', name: 'x', baseUrl: 'http://169.254.169.254/latest', residency: 'client-network', maxClass: 'internal', model: 'x' })).json() as any;
  check('IT cannot point a model at the metadata address either', !at.ok && /metadata/.test(JSON.stringify(at)), at);
  // A user name and password in an address: refused when saved; one saved before loses them, once, everywhere.
  const pw = await mine('https://me:hunter2@api.example.com/v1');
  check('a personal address with a user name and password is refused', /user name and password/.test(pw.error || ''), pw);
  const pwOrg = await raw('u_aisha', 'POST', '/api/models/connections', { kind: 'openai-compatible', name: 'x', baseUrl: 'http://me:hunter2@models.internal/v1', residency: 'client-network', maxClass: 'internal' });
  check('an organisation address with a user name and password is refused', pwOrg.status === 400 && /user name and password/.test(await pwOrg.text()));
  {
    const { run: sql, get: one, setSetting: set } = await import('../server/db.ts');
    const { scrubStoredUserinfo, getConnection } = await import('../server/providers/store.ts');
    const said = 'Old: Request cannot be constructed from a URL that includes credentials: http://me:hunter2@models.internal/v1/chat/completions';
    sql("INSERT INTO connections (id, kind, name, base_url, status_json, residency, max_class, enabled, created_at, updated_at) VALUES ('conn_pw', 'openai-compatible', 'Old', 'http://me:hunter2@models.internal/v1', ?, 'client-network', 'internal', 1, '', '')", JSON.stringify({ ok: false, message: said }));
    sql("INSERT INTO messages (id, thread_id, seq, role, content, created_at) VALUES ('m_pw', 'th_pw', 1, 'assistant', ?, '')", `Something went wrong: ${said}`);
    check('an address saved before is used and shown without its password', getConnection('conn_pw')?.baseUrl === 'http://models.internal/v1', getConnection('conn_pw')?.baseUrl);
    set('scrubbed_userinfo', false);
    scrubStoredUserinfo();
    const row = one<any>("SELECT base_url, status_json FROM connections WHERE id = 'conn_pw'");
    const msg = one<any>("SELECT content FROM messages WHERE id = 'm_pw'");
    check('the stored address, its test result and the chat lose the password', row.base_url === 'http://models.internal/v1' && !/hunter2/.test(row.status_json) && !/hunter2/.test(msg.content) && /models\.internal/.test(msg.content), { row, msg });
    sql("DELETE FROM connections WHERE id = 'conn_pw'");
    sql("DELETE FROM messages WHERE id = 'm_pw'");
  }
  // Two administrators changing the rules for everyone at once: a change sent from an old copy is refused.
  {
    const shown = await as('u_aisha', 'GET', '/api/tools/policy');
    const first = await as('u_aisha', 'PUT', '/api/tools/policy', { rules: [{ tool: '@run_code', effect: 'deny' }], rev: shown.rev });
    const stale = await raw('u_aisha', 'PUT', '/api/tools/policy', { rules: [{ tool: '@web', effect: 'ask' }], rev: shown.rev });
    const body = (await stale.json()) as any;
    check('a change to the rules made on an old copy is refused, and the current rules come back', stale.status === 409 && body.rules?.length === 1 && body.rules[0].tool === '@run_code' && body.rev === first.rev && /Someone else changed/.test(body.error), body);
    const next = await as('u_aisha', 'PUT', '/api/tools/policy', { rules: [], rev: body.rev });
    check('made again on the current copy, it is saved', Array.isArray(next.rules) && next.rules.length === 0 && next.rev !== body.rev, next);
  }

  // One person cannot flood the models: a cap on jobs working at once (routines and waiting jobs aside).
  const { config: cfg } = await import('../server/config.ts');
  const before = cfg.agentLoop.maxJobsPerPerson;
  cfg.agentLoop.maxJobsPerPerson = 1;
  const q1 = await as('u_sara', 'POST', '/api/chat', { prompt: 'What documents does a trade licence renewal need?' });
  const q2 = await raw('u_sara', 'POST', '/api/chat', { prompt: 'And how long does it take?' });
  const q2j = (await q2.json()) as any;
  check('a second job at the cap is refused politely, with 429', q2.status === 429 && /already have 1 job working/.test(q2j.error || ''), [q2.status, q2j.error]);
  check('someone else is not held up by Sara’s job', !!(await as('u_noura', 'POST', '/api/chat', { prompt: 'What documents does a trade licence renewal need?' })).jobId);
  await waitJob('u_sara', q1.jobId);
  const q3 = await raw('u_sara', 'POST', '/api/chat', { prompt: 'And how long does it take?' });
  check('once the first job is done, the next one starts', q3.status === 200, q3.status);
  await waitJob('u_sara', ((await q3.json()) as any).jobId);
  cfg.agentLoop.maxJobsPerPerson = before;
}

// 5g. Desktop app and personal sign-in: "Continue with ChatGPT" and the window's launch lock.
{
  const acc = await as('u_noura', 'GET', '/api/accounts');
  check('accounts: a server install shows no tools from this computer and plan sign-in is off', acc.desktop === false && acc.plan.allowed === false && Array.isArray(acc.chatgpt) && acc.thisComputer.length === 0 && acc.canManageAgents === false, acc);
  check('accounts: an administrator may switch tools on for everyone', (await as('u_aisha', 'GET', '/api/accounts')).canManageAgents === true);
  const off = await raw('u_noura', 'POST', '/api/accounts/chatgpt/start', {});
  check('ChatGPT sign-in is refused while the administrator has it off', off.status === 403, off.status);

  const before = (await as('u_aisha', 'GET', '/api/models/mine')).policy;
  await as('u_aisha', 'PUT', '/api/models/policy', { personalKeys: true, planSignIn: true });
  const st = await as('u_noura', 'POST', '/api/accounts/chatgpt/start', {});
  const u = new URL(st.url);
  const q = u.searchParams;
  check(
    'the sign-in link follows OpenAI’s steps: PKCE, state, nonce, this host and a 127.0.0.1 return address',
    u.origin === 'https://auth.openai.com' &&
      u.pathname === '/api/accounts/authorize' &&
      q.get('client_id') === 'dynamic_agent_client' &&
      q.get('response_type') === 'code' &&
      q.get('code_challenge_method') === 'S256' &&
      /^[A-Za-z0-9_-]{43}$/.test(q.get('code_challenge') || '') &&
      q.get('state') === st.state &&
      (q.get('nonce') || '').length >= 32 &&
      /^urn:uuid:[0-9a-f-]{36}$/.test(q.get('ext_agent_host_id') || '') &&
      q.get('agent_name_hint') === 'Sullam' &&
      /^http:\/\/127\.0\.0\.1:\d+\/auth\/callback$/.test(q.get('redirect_uri') || '') &&
      (q.get('scope') || '').split(' ').includes('chatgpt.tokens.use.direct') &&
      q.get('resource') === 'https://api.openai.com/v1',
    Object.fromEntries(q),
  );
  check('the sign-in waits for the person', (await as('u_noura', 'GET', `/api/accounts/chatgpt/attempt/${st.state}`)).status === 'waiting');
  check('someone else cannot follow Noura’s sign-in', (await as('u_sara', 'GET', `/api/accounts/chatgpt/attempt/${st.state}`)).status === 'expired');
  const bad = await app.fetch(new Request('http://x/auth/callback?code=abc&state=not-a-real-state'));
  check('the return page refuses an unknown state', bad.status === 400 && /did not finish/.test(await bad.text()), bad.status);
  const declined = await app.fetch(new Request(`http://x/auth/callback?error=access_denied&state=${encodeURIComponent(st.state)}`));
  const after = await as('u_noura', 'GET', `/api/accounts/chatgpt/attempt/${st.state}`);
  check('declining in ChatGPT ends the attempt and says so', declined.status === 400 && after.status === 'declined', [declined.status, after]);
  const csp = declined.headers.get('content-security-policy') || '';
  check('the return page allows no inline script', /script-src/.test(csp) && !/script-src [^;]*'unsafe-inline'/.test(csp), csp);
  check('a ChatGPT plan is not listed with API-key accounts', !(await as('u_noura', 'GET', '/api/models/mine')).accounts.some((a: any) => a.kind === 'chatgpt-plan'));
  await as('u_aisha', 'PUT', '/api/models/policy', { personalKeys: before.personalKeys, planSignIn: before.planSignIn });

  // The launch lock runs only when the desktop app starts the server, so check it in a separate process.
  const { spawnSync } = await import('node:child_process');
  const lockDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sullam-lock-'));
  const probe = `
    const { boot } = await import(${JSON.stringify(path.resolve('server/boot.ts'))});
    const app = await boot({ quiet: true });
    const host = '127.0.0.1:4399';
    const get = (p, h = {}) => app.fetch(new Request('http://127.0.0.1:4399' + p, { headers: { host, ...h }, redirect: 'manual' }));
    const out = {};
    out.otherHost = (await app.fetch(new Request('http://127.0.0.1:4399/api/health', { headers: { host: 'evil.example:4399' } }))).status;
    out.noToken = (await get('/')).status;
    out.health = (await get('/api/health')).status;
    const first = await get('/?launch=launch-token-for-tests-0123456789');
    out.firstStatus = first.status;
    out.firstLocation = first.headers.get('location');
    out.cookie = first.headers.get('set-cookie') || '';
    out.withCookie = (await get('/api/health', { cookie: out.cookie.split(';')[0] })).status;
    out.withCookiePage = (await get('/api/me', { cookie: out.cookie.split(';')[0] })).status;
    out.wrongBytes = (await get('/api/me', { 'x-sullam-launch': 'launch-token-for-tests-012345678é' })).status;
    out.header = (await get('/api/me', { 'x-sullam-launch': 'launch-token-for-tests-0123456789' })).status;
    console.log('LOCK' + JSON.stringify(out));
    process.exit(0);
  `;
  // A file, not -e: workers started by boot() inherit execArgv, and --input-type breaks them.
  const probeFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sullam-probe-')), 'probe.mts');
  fs.writeFileSync(probeFile, probe);
  const res = spawnSync(process.execPath, ['--import', 'tsx', probeFile], { env: { ...process.env, SULLAM_DATA_DIR: lockDir, PORT: '4399', SULLAM_LAUNCH_TOKEN: 'launch-token-for-tests-0123456789' }, encoding: 'utf8', timeout: 60_000 });
  const line = (res.stdout || '').split('\n').find((l) => l.startsWith('LOCK'));
  const lock = line ? JSON.parse(line.slice(4)) : { error: (res.stderr || '').slice(-400) };
  check('desktop lock: another host name is refused (DNS rebinding)', lock.otherHost === 403, lock);
  check('desktop lock: without the launch token the app does not open', lock.noToken === 403 && lock.health === 200, lock);
  check('desktop lock: the token becomes a strict, script-proof cookie and leaves the address', lock.firstStatus === 302 && lock.firstLocation === '/' && /HttpOnly/i.test(lock.cookie) && /SameSite=Strict/i.test(lock.cookie), lock);
  check('desktop lock: the window works with the cookie or the header', lock.withCookie === 200 && lock.withCookiePage === 200 && lock.header === 200, lock);
  check('desktop lock: a look-alike token is refused, not a crash', lock.wrongBytes === 403, lock);
  fs.rmSync(lockDir, { recursive: true, force: true });
  fs.rmSync(path.dirname(probeFile), { recursive: true, force: true });
}

// 5h. Skills: saved instructions called with "/", who sees them, and what a message records.
{
  const ids = (l: any) => l.skills.map((s: any) => s.slug);
  const kl = await as('u_khalid', 'GET', '/api/skills');
  const nl = await as('u_noura', 'GET', '/api/skills');
  check('skills: everyone sees the organisation’s; only Khalid sees his weekly note', ['brief', 'policy', 'minutes'].every((s) => ids(nl).includes(s)) && ids(kl).includes('weekly-note') && !ids(nl).includes('weekly-note'), { khalid: ids(kl), noura: ids(nl) });
  const hidden = await raw('u_noura', 'POST', '/api/chat', { prompt: 'this week', skills: ['sk_u_khalid_weekly_note'] });
  check('skills: someone else’s personal skill is refused, not silently dropped', hidden.status === 400, hidden.status);

  const sc = await as('u_noura', 'POST', '/api/chat', { prompt: 'fee waivers for seniors', skills: ['sk_policy'], effort: 'high' });
  const sj = await waitJob('u_noura', sc.jobId, ['done', 'failed', 'stopped']);
  check('skills: the template shapes the request, the person’s words stay as typed', /policy say about fee waivers for seniors/i.test(sj.job.prompt), sj.job.prompt);
  check('skills: the thinking setting and the skill go into the job’s mandate', sj.job.mandate?.effort === 'high' && sj.job.mandate?.skills?.[0]?.slug === 'policy' && !!sj.job.mandate.skills[0].instructions, sj.job.mandate);
  check('skills: the work log says which skill it used', sj.steps.some((s: any) => s.verb === 'skill' && s.detail === '/policy'), sj.steps.map((s: any) => s.verb || s.kind));
  const th = await as('u_noura', 'GET', `/api/threads/${sc.threadId}`);
  const um = th.messages.find((m: any) => m.role === 'user');
  check('skills: the message keeps what shaped it', um?.content === 'fee waivers for seniors' && um.meta?.skills?.[0]?.slug === 'policy' && um.meta.effort === 'high', um && { content: um.content, meta: um.meta });

  const mk = await as('u_sara', 'POST', '/api/skills', { slug: 'site-visit', name: { en: 'Site visit note', ar: 'ملاحظة زيارة موقع' }, instructions: 'Write a short site visit note: address, what was seen, photos referenced, follow-ups.', prompt: { en: 'Write a site visit note for {input}', ar: 'اكتب ملاحظة زيارة موقع لـ {input}' }, icon: 'map-pin' });
  check('skills: a person keeps their own skill', mk.skill.mine && mk.skill.source === 'personal' && mk.skill.canEdit, mk.skill);
  const ed = await as('u_sara', 'PATCH', `/api/skills/${mk.skill.id}`, { name: { en: 'Site visit', ar: 'زيارة موقع' } });
  const peek = await raw('u_noura', 'GET', `/api/skills/${mk.skill.id}`);
  const share = await raw('u_sara', 'POST', '/api/skills', { slug: 'shared-try', name: 'Try', instructions: 'Share this with everyone in the organisation please.', shared: true });
  check('skills: edits stick, others cannot see it, only an admin shares with the organisation', ed.skill.name.en === 'Site visit' && peek.status === 404 && share.status === 403, { edit: ed.skill.name, peek: peek.status, share: share.status });
  await as('u_sara', 'DELETE', `/api/skills/${mk.skill.id}`);

  const packEdit = await raw('u_aisha', 'PATCH', '/api/skills/sk_brief', { name: { en: 'Changed', ar: 'تغيّر' } });
  const off = await as('u_aisha', 'PATCH', '/api/skills/sk_brief', { enabled: false });
  const nl2 = await as('u_noura', 'GET', '/api/skills');
  const useOff = await raw('u_noura', 'POST', '/api/chat', { prompt: 'the attached', skills: ['sk_brief'] });
  await as('u_aisha', 'PATCH', '/api/skills/sk_brief', { enabled: true });
  check('skills: an installed skill is switched off, not edited, and then cannot be used', packEdit.status === 409 && off.skill.enabled === false && !ids(nl2).includes('brief') && useOff.status === 400, { packEdit: packEdit.status, useOff: useOff.status });
  const le = (await as('u_omar', 'GET', '/api/ledger?limit=500')).entries;
  const sl = le.map((e: any) => e.action);
  const started = le.find((e: any) => e.action === 'job.started' && e.subject === sc.jobId);
  check('skills: the ledger records which skills a job used', started?.data?.skills?.[0] === 'policy', started?.data);
  check('skills: every change is in the ledger', ['skill.created', 'skill.updated', 'skill.deleted'].every((a) => sl.includes(a)), [...new Set(sl)].filter((a: any) => /^skill/.test(a)));
}

// 5i. Workflow sign-offs: people decide, the clock only escalates, and nothing skips past a sign-off.
{
  const { tick } = await import('../server/routines/engine.ts');
  const RS = await import('../server/routines/store.ts');
  const { listNotifications } = await import('../server/notify.ts');
  const { draftByRules } = await import('../server/routines/draft.ts');
  const so = (u: string) => as(u, 'GET', '/api/activity/summary');
  const rec = (u: string, id: string) => as(u, 'GET', `/api/records/${id}`);
  const decide = (u: string, runId: string, decision: string, comment?: string) => raw(u, 'POST', `/api/routines/runs/${runId}/decide`, { decision, comment });

  const kh = await so('u_khalid');
  const ks = kh.needsYou.filter((i: any) => i.kind === 'signoff');
  check('sign-offs: Khalid has the two fee waivers waiting in Needs you, each with a deadline', ks.length === 2 && ks.every((i: any) => !!i.due) && kh.counts.signoffs === 2, ks.map((i: any) => [i.title, i.due]));
  const s412 = (await rec('u_khalid', 'app_0412')).signoffs?.[0];
  const s410 = (await rec('u_khalid', 'app_0410')).signoffs?.[0];
  check('sign-offs: the card shows the facts, who decides and the deadline', !!s412?.canDecide && s412.fields.some((f: any) => f.id === 'waiver_reason') && s412.waitingFor[0]?.id === 'u_khalid' && !!s412.dueAt, s412 && { fields: s412.fields.map((f: any) => f.id), dueAt: s412.dueAt });
  const n412 = (await rec('u_noura', 'app_0412')).signoffs?.[0];
  check('sign-offs: Noura sees it waiting but cannot answer', !!n412 && !n412.canDecide && (await decide('u_noura', s412.runId, 'approve')).status === 403, n412 && { canDecide: n412.canDecide });
  check('sign-offs: “Skip the wait” cannot pass a sign-off', (await raw('u_khalid', 'POST', `/api/routines/runs/${s412.runId}/skip-wait`, {})).status >= 400 && RS.getRun(s412.runId)?.status === 'waiting');
  check('sign-offs: an unknown answer is refused', (await decide('u_khalid', s412.runId, 'maybe')).status === 400);

  // 0412: AED 2,400, so the Head of Licensing alone settles it and the workflow carries on.
  const d412 = await decide('u_khalid', s412.runId, 'approve', 'Senior citizen card checked.');
  const after412 = await as('u_khalid', 'GET', `/api/routines/runs/${s412.runId}`);
  const notes412 = (await rec('u_khalid', 'app_0412')).notes || [];
  check('sign-offs: approving 0412 finishes the workflow; the Director step is skipped under AED 5,000', d412.status === 200 && after412.run.status === 'done' && after412.run.steps[0].status === 'done' && after412.run.steps[1].status === 'skipped', after412.run.steps.map((x: any) => [x.type, x.status]));
  check('sign-offs: the case gets the approval note', notes412.some((n: any) => /Fee waiver approved/.test(n.body)), notes412.map((n: any) => n.body));
  check('sign-offs: Noura is told, in her language, that she can issue the licence', listNotifications('u_noura').some((n: any) => /(TL-2026-0412 is approved|اعتُمد الإعفاء من الرسوم للطلب TL-2026-0412)/.test(n.body || '')));
  check('sign-offs: a second answer is refused', (await decide('u_khalid', s412.runId, 'approve')).status === 409);

  // 0410: AED 5,200, so after Khalid it moves on to Mariam, the Director.
  await decide('u_khalid', s410.runId, 'approve');
  const m410 = (await rec('u_mariam', 'app_0410')).signoffs?.[0];
  const mNeeds = (await so('u_mariam')).needsYou.filter((i: any) => i.kind === 'signoff');
  check('sign-offs: over AED 5,000 it moves on to the Director', !!m410?.canDecide && m410.index === 1 && mNeeds.some((i: any) => i.id === `signoff:${s410.runId}`) && !(await so('u_khalid')).needsYou.some((i: any) => i.kind === 'signoff' && i.id === `signoff:${s410.runId}`), m410 && { index: m410.index, waiting: m410.waitingFor });
  await decide('u_mariam', s410.runId, 'approve');
  const r410 = RS.getRun(s410.runId)!;
  check('sign-offs: with both answers the workflow finishes', r410.status === 'done' && r410.steps[1]?.status === 'done', r410.steps.map((x) => [x.type, x.status]));

  // 0418: declining needs a reason, which reaches the case and the officer.
  // Aisha starts it. A money sign-off leaves out the person who raised it (issue 436), and Khalid is the approver.
  const run1 = await as('u_aisha', 'POST', '/api/routines/fee-waiver-signoff/run', { recordId: 'app_0418', dry: false });
  const noWhy = await decide('u_khalid', run1.run.id, 'reject');
  const no = await decide('u_khalid', run1.run.id, 'reject', 'The age on the licence does not match the ID. Ask for a copy of the ID.');
  const r418 = RS.getRun(run1.run.id)!;
  const notes418 = (await rec('u_khalid', 'app_0418')).notes || [];
  check('sign-offs: declining without a reason is refused', noWhy.status === 400 && (await noWhy.json()).error?.includes('Say why'));
  check('sign-offs: a decline ends the workflow and records why on the case', no.status === 200 && r418.status === 'done' && r418.steps[0].status === 'rejected' && r418.steps.slice(1).every((x) => x.status === 'not_run') && notes418.some((n: any) => /Sign-off declined by Khalid.*does not match/.test(n.body)), { steps: r418.steps.map((x) => [x.type, x.status]), notes: notes418.map((n: any) => n.body) });
  check('sign-offs: Noura hears the decline and the reason', listNotifications('u_noura').some((n: any) => /(Sign-off declined|رُفض الاعتماد)/.test(n.title) && /does not match/.test(n.body || '')));

  // 0418 again: Khalid misses the deadline. The clock escalates to the Director and never approves.
  const run2 = await as('u_aisha', 'POST', '/api/routines/fee-waiver-signoff/run', { recordId: 'app_0418', dry: false });
  const late = RS.getRun(run2.run.id)!;
  late.resume_at = new Date(Date.now() - 60_000).toISOString();
  RS.saveRun(late);
  await tick();
  const esc = RS.getRun(run2.run.id)!;
  const m418 = (await rec('u_mariam', 'app_0418')).signoffs?.find((x: any) => x.runId === run2.run.id);
  check('sign-offs: a missed deadline escalates to the Director and keeps waiting', esc.status === 'waiting' && esc.steps[0].status === 'waiting' && !!m418?.escalated && m418.escalated.to.some((t: any) => t.id === 'u_mariam') && m418.canDecide, { status: esc.status, escalated: m418?.escalated });
  await tick();
  check('sign-offs: the clock escalates once and never approves', RS.getRun(run2.run.id)!.status === 'waiting' && RS.getRun(run2.run.id)!.resume_at === null);
  await decide('u_mariam', run2.run.id, 'approve', 'Approved while Khalid is on leave.');
  const done2 = RS.getRun(run2.run.id)!;
  check('sign-offs: the Director decides on behalf of the Head of Licensing', done2.status === 'done' && done2.steps[0].data?.votes?.[0]?.on_behalf?.includes('u_khalid'), done2.steps[0].data?.votes);

  const lg = (await as('u_omar', 'GET', '/api/ledger?limit=800')).entries.map((e: any) => e.action);
  check('sign-offs: every request, answer and escalation is in the ledger', ['routine.signoff_requested', 'routine.signoff_approved', 'routine.signoff_declined', 'routine.signoff_escalated'].every((a) => lg.includes(a)), [...new Set(lg)].filter((a: any) => /signoff/.test(a)));

  // "Describe a workflow" understands sign-offs in English and Arabic.
  for (const [lang, text] of [
    ['en', 'When a licence application asks for a fee waiver, ask the section head to sign off within 8 hours, escalate to the director, then notify the officer'],
    ['ar', 'عند طلب إعفاء من الرسوم في طلب ترخيص، اطلب اعتماد رئيس القسم خلال 8 ساعات وصعّد إلى المدير، ثم أشعر الموظف'],
  ]) {
    const dr = draftByRules(text);
    const st = dr.def.steps[0] as any;
    check(`sign-offs: the drafter builds a sign-off from a sentence (${lang})`, st?.type === 'approval' && st.approvers?.[0] === 'role:section_head' && st.sla_hours === 8 && st.escalate_to === 'role:director' && dr.def.check.some((c: any) => c.field === 'fee_waiver_requested'), dr.def.steps);
  }
}

// 5j. A desk task that runs a configured workflow over its inbox: a dry run at Suggest, for real from Draft.
{
  const DS = await import('../server/desks/store.ts');
  const { listRecords } = await import('../server/records.ts');
  const open = listRecords(null, { module: 'licensing', entity: 'application', limit: 500 }).filter((r) => r.data.activity === 'food_truck' && ['new', 'in_review'].includes(r.status || ''));
  const n = open.length;
  const files = (k: number) => (k === 1 ? 'One food truck file' : `${k} food truck files`);
  const records = (k: number) => `${k} ${k === 1 ? 'record' : 'records'}`;
  const base = DS.getTask('licensing', 'renewal-decision')!;
  const starter = { en: '{{n|One food truck file|# food truck files}} may get the relief. Add the note?', ar: '{{n|ملف عربة طعام واحد|ملفا عربة طعام|# ملفات عربات طعام|# ملف عربة طعام}} قد تستفيد من التخفيض. هل أضيف الملاحظة؟' };
  DS.insertTask({ ...base, id: 'relief-notes', name: { en: 'Flag the food truck relief', ar: 'التنبيه إلى تخفيض عربات الطعام' }, rung: 'suggest', history: null, safety: null, sort: 9, run: { routine: 'food-truck-relief-check', match: { status: ['new', 'in_review'] }, starter } });
  const notesOn = async (id: string) => ((await as('u_khalid', 'GET', `/api/records/${id}`)).notes || []).filter((n: any) => n.by === 'routine:food-truck-relief-check').length;
  const dl = await as('u_khalid', 'GET', '/api/desks/licensing');
  const tk = dl.tasks.find((t: any) => t.id === 'relief-notes');
  check('task run: the inbox counts the open food truck files the workflow applies to', n > 0 && tk?.inbox === n && tk.hasSkill, tk);
  check('task run: the desk offers it, worded by the pack', (dl.starters || []).some((x: any) => x.run?.taskId === 'relief-notes' && x.text.en === `${files(n)} may get the relief. Add the note?` && /قد تستفيد/.test(x.text.ar)), dl.starters);
  const before = await Promise.all(open.map((r) => notesOn(r.id)));
  const same = async (add: number) => (await Promise.all(open.map((r) => notesOn(r.id)))).every((k, i) => k === before[i] + add);
  const dry = await as('u_khalid', 'POST', '/api/desks/licensing/tasks/relief-notes/run', {});
  const dj = await waitJob('u_khalid', dry.jobId, ['done', 'failed', 'stopped']);
  const runSteps = dj.steps.filter((x: any) => x.tool === 'routine_run');
  check('task run: at Suggest it is a dry run on each file and nothing changes', dj.job.status === 'done' && runSteps.length === n && runSteps.every((x: any) => x.verb === 'preview') && /dry run, nothing changed/.test(dj.job.final_text) && (await same(0)), { status: dj.job.status, text: dj.job.final_text, steps: runSteps.map((x: any) => [x.title, x.detail]) });
  DS.insertTask({ ...DS.getTask('licensing', 'relief-notes')!, rung: 'draft' });
  const live = await as('u_khalid', 'POST', '/api/desks/licensing/tasks/relief-notes/run', {});
  const lj = await waitJob('u_khalid', live.jobId, ['done', 'failed', 'stopped']);
  check('task run: from Draft it runs for real and notes each file once', lj.job.status === 'done' && lj.job.final_text.startsWith(`Ran “Flag the food truck fee relief at intake” on ${records(n)}: ${n} done`) && (await same(1)), lj.job.final_text);
  const after = (await as('u_khalid', 'GET', '/api/desks/licensing')).tasks.find((t: any) => t.id === 'relief-notes');
  check('task run: the inbox follows the workflow’s own check, so these files still count', after?.inbox === n, after?.inbox);
  const led = (await as('u_omar', 'GET', '/api/ledger?limit=80')).entries.find((e: any) => e.action === 'desk.task_run');
  check('task run: the ledger records who ran it and on how many files', led?.actor === 'u_khalid' && led.summary.includes(`on ${records(n)} (${n} done)`), led);
  DS.insertTask({ ...DS.getTask('licensing', 'relief-notes')!, run: { routine: 'no-such-workflow' } });
  const gone = await raw('u_khalid', 'POST', '/api/desks/licensing/tasks/relief-notes/run', {});
  check('task run: a task whose workflow is gone says so', gone.status === 409 && /no longer exists/.test(JSON.stringify(await gone.json())), gone.status);
  DS.insertTask({ ...DS.getTask('licensing', 'relief-notes')!, rung: 'watch' });
}

// 5k. A scheduled workflow that runs once per record: each slot starts one run for every record that qualifies.
{
  const { listRecords } = await import('../server/records.ts');
  const { runSchedule } = await import('../server/routines/engine.ts');
  const { getRoutine } = await import('../server/routines/store.ts');
  const due = listRecords(null, { module: 'licensing', entity: 'application', limit: 500 }).filter((r) => r.status === 'in_review');
  const bad = await raw('u_khalid', 'POST', '/api/routines', { name: { en: 'Nightly nudge' }, desk_id: 'licensing', trigger: { type: 'schedule', cron: '0 0 * * *', each: true }, steps: [{ type: 'add_note', text: { en: 'x' } }] });
  check('each: a schedule that runs per record must name the records', bad.status === 400 && /which records/.test(JSON.stringify(await bad.json())), bad.status);
  const made = await as('u_khalid', 'POST', '/api/routines', {
    name: { en: 'Nightly review nudge', ar: 'تذكير المراجعة الليلي' },
    desk_id: 'licensing',
    trigger: { type: 'schedule', cron: '0 0 * * *', module: 'licensing', entity: 'application', each: true },
    check: [{ field: 'status', op: 'eq', value: 'in_review' }],
    steps: [{ type: 'add_note', text: { en: 'Still in review at midnight.', ar: 'ما زال قيد المراجعة عند منتصف الليل.' } }],
  });
  const id = made.routine.id;
  await as('u_khalid', 'POST', `/api/routines/${id}/status`, { status: 'live' });
  const view = await as('u_khalid', 'GET', `/api/routines/${id}`);
  check('each: the workflow reads “for each … that qualifies” in both languages', /for each .* that qualifies/i.test(view.routine.sentences.trigger.en) && /لكل .* ينطبق عليه الشرط/.test(view.routine.sentences.trigger.ar), view.routine.sentences.trigger);
  const runs = await runSchedule(getRoutine(id)!);
  const ids = new Set(runs.map((r) => r.record_id));
  check('each: one slot starts one live run per record in review, and only those', due.length > 0 && runs.length === due.length && due.every((r) => ids.has(r.id)) && runs.every((r) => r.status === 'done' && r.mode === 'live'), { due: due.length, runs: runs.map((r) => [r.record_id, r.status]) });
  const notes = await Promise.all(due.map(async (r) => ((await as('u_khalid', 'GET', `/api/records/${r.id}`)).notes || []).filter((n: any) => n.by === `routine:${id}`).length));
  check('each: every record got its note once', notes.every((k) => k === 1), notes);
  await as('u_khalid', 'POST', `/api/routines/${id}/status`, { status: 'paused' });
}

// 5l. "Any two of three" sign-offs, and integration accounts that outside systems use but nobody signs in as.
{
  const RS = await import('../server/routines/store.ts');
  const { upsertUser } = await import('../server/auth.ts');
  const decide = (u: string, runId: string, decision: string, comment?: string) => raw(u, 'POST', `/api/routines/runs/${runId}/decide`, { decision, comment });
  const make = (approvers: string[], min: number) =>
    as('u_khalid', 'POST', '/api/routines', {
      name: { en: `Joint sign-off (${min} of ${approvers.length})`, ar: 'اعتماد مشترك' },
      desk_id: 'licensing',
      trigger: { type: 'manual', module: 'licensing', entity: 'application' },
      steps: [
        // Not a money field: showing the fee would leave out whoever started the run (issue 436).
        { type: 'approval', approvers, mode: 'any', min, show: ['status'] },
        { type: 'add_note', text: { en: 'Jointly approved.', ar: 'اعتُمد بشكل مشترك.' } },
      ],
    });
  const short = (await make(['u_khalid', 'u_mariam'], 3)).routine.id;
  const refused = await raw('u_khalid', 'POST', `/api/routines/${short}/status`, { status: 'live' });
  check('quorum: a sign-off that needs more approvals than there are approvers cannot be published', refused.status === 400 && /needs 3 approvals/.test(JSON.stringify(await refused.json())));
  const made = await make(['u_khalid', 'u_mariam', 'u_aisha'], 2);
  const id = made.routine.id;
  await as('u_khalid', 'POST', `/api/routines/${id}/status`, { status: 'live' });
  const view = await as('u_khalid', 'GET', `/api/routines/${id}`);
  check('quorum: the workflow reads “any 2 of them” in both languages', JSON.stringify(view.routine.sentences).includes('any 2 of them') && JSON.stringify(view.routine.sentences).includes('يكفي اعتماد 2 منهم'), view.routine.sentences.steps);
  const started = await as('u_khalid', 'POST', `/api/routines/${id}/run`, { recordId: 'app_0418', dry: false });
  const runId = started.run.id;
  const card = (await as('u_mariam', 'GET', '/api/records/app_0418')).signoffs?.find((x: any) => x.runId === runId);
  check('quorum: all three are asked at once and the card says two are needed', card?.min === 2 && card.canDecide && card.waitingFor.length === 3, card && { min: card.min, waiting: card.waitingFor.map((p: any) => p.id) });
  await decide('u_khalid', runId, 'approve', 'Checked the ID.');
  const one = RS.getRun(runId)!;
  check('quorum: one approval is not enough; it waits for one of the other two', one.status === 'waiting' && /1 of 2 approvals/.test(one.steps[0].summary?.en || '') && (await decide('u_khalid', runId, 'approve')).status === 403, one.steps[0].summary);
  await decide('u_aisha', runId, 'approve');
  const two = RS.getRun(runId)!;
  check('quorum: the second approval settles it and the workflow carries on', two.status === 'done' && two.steps[0].status === 'done' && two.steps[1].status === 'done' && (two.steps[0].data?.votes || []).length === 2, two.steps.map((x) => [x.type, x.status]));
  const again = await as('u_khalid', 'POST', `/api/routines/${id}/run`, { recordId: 'app_0418', dry: false });
  const no = await decide('u_mariam', again.run.id, 'reject', 'The fee basis is wrong.');
  check('quorum: one decline still ends it, with the reason', no.status === 200 && RS.getRun(again.run.id)!.steps[0].status === 'rejected');
  await as('u_khalid', 'POST', `/api/routines/${id}/status`, { status: 'paused' });

  upsertUser({ id: 'u_gateway', name: 'Payments gateway', name_ar: 'بوابة المدفوعات', roles: ['service'], groups: ['integration'], source: 'pack' } as any);
  const personas = (await as('u_noura', 'GET', '/api/auth/personas')).personas.map((p: any) => p.id);
  const pickable = (await as('u_noura', 'GET', '/api/modules/people')).people.map((p: any) => p.id);
  const signIn = await app.fetch(new Request('http://x/api/auth/demo', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ userId: 'u_gateway' }) }));
  check('service: an integration account is not offered at sign-in or in people pickers', !personas.includes('u_gateway') && !pickable.includes('u_gateway') && personas.includes('u_noura'), { personas, pickable });
  check('service: nobody can sign in as it', signIn.status === 403 && !(signIn.headers.get('set-cookie') || '').includes('sullam_session'));
  const promote = await raw('u_aisha', 'PATCH', '/api/admin/users/u_gateway', { roles: ['service', 'officer'] });
  const demote = await raw('u_aisha', 'PATCH', '/api/admin/users/u_sara', { roles: ['service'] });
  check('service: it cannot gain a person’s role, and a person cannot become one', promote.status === 400 && demote.status === 400, [promote.status, demote.status]);
}

// 5m. The wait timer reads each run again before it acts: a run that a person carried on while the timer was
// busy with another is not run twice, and a sign-off answered meanwhile is not escalated or reopened.
{
  const E = await import('../server/routines/engine.ts');
  const RS = await import('../server/routines/store.ts');
  const { getUserById } = await import('../server/auth.ts');
  const { listNotifications } = await import('../server/notify.ts');
  const khalid = getUserById('u_khalid')!;
  const make = async (name: string, steps: any[]) => {
    const id = (await as('u_khalid', 'POST', '/api/routines', { name: { en: name, ar: name }, desk_id: 'licensing', trigger: { type: 'manual', module: 'licensing', entity: 'application' }, steps })).routine.id;
    await as('u_khalid', 'POST', `/api/routines/${id}/status`, { status: 'live' });
    return id as string;
  };
  const note = (n: number) => ({ type: 'add_note', text: { en: `Step ${n} after the wait.`, ar: `الخطوة ${n} بعد الانتظار.` } });
  const slow = await make('Wait, then five notes', [{ type: 'wait', days: 1 }, note(1), note(2), note(3), note(4), note(5)]);
  const quick = await make('Wait, then one note', [{ type: 'wait', days: 1 }, note(1)]);
  // Status is not an amount. An empty card would count as a money sign-off and leave Khalid out (issue 436).
  const signoff = await make('Sign-off with a deadline', [{ type: 'approval', approvers: ['u_khalid'], show: ['status'], sla_hours: 1, escalate_to: 'u_mariam' }, note(1)]);
  // Each run waits, and is made due in this order: the slow one first, so the round is busy with it. Its
  // five steps are quick; the round is "slow" because each step's awaits let the other calls below run first.
  const due = async (routine: string, recordId: string, minutesAgo: number) => {
    const runId = (await as('u_khalid', 'POST', `/api/routines/${routine}/run`, { recordId, dry: false })).run.id as string;
    for (let i = 0; i < 100 && RS.getRun(runId)?.status !== 'waiting'; i++) await new Promise((r) => setTimeout(r, 20));
    const r = RS.getRun(runId)!;
    r.resume_at = new Date(Date.now() - minutesAgo * 60_000).toISOString();
    RS.saveRun(r);
    return runId;
  };
  const r1 = await due(slow, 'app_0412', 3);
  const r2 = await due(quick, 'app_0410', 2);
  const r3 = await due(signoff, 'app_0418', 1);
  const notes = async (recordId: string, routine: string) => ((await as('u_khalid', 'GET', `/api/records/${recordId}`)).notes || []).filter((n: any) => n.by === `routine:${routine}`).length;

  // The round starts on the slow run; a second call meanwhile does not start a second round alongside it.
  const first = E.tick();
  const second = E.tick();
  // While the round works, a person skips the quick run's wait and answers the sign-off; both finish first.
  await Promise.all([E.skipWait(r2, khalid), E.decide(r3, khalid, 'approve', 'Checked while the timer was busy.')]);
  const quickDone = RS.getRun(r2)!;
  const signDone = RS.getRun(r3)!;
  await Promise.all([first, second]);

  const a = RS.getRun(r1)!;
  const b = RS.getRun(r2)!;
  const c = RS.getRun(r3)!;
  check('wait timer: the slow run carries on once, every step once', a.status === 'done' && a.steps.every((x) => x.status === 'done') && (await notes('app_0412', slow)) === 5, { status: a.status, steps: a.steps.map((x) => x.status), notes: await notes('app_0412', slow) });
  check('wait timer: a run a person carried on meanwhile is not run again', quickDone.status === 'done' && b.status === 'done' && JSON.stringify(b.steps) === JSON.stringify(quickDone.steps) && (await notes('app_0410', quick)) === 1, { status: b.status, notes: await notes('app_0410', quick) });
  const esc = (await as('u_omar', 'GET', '/api/ledger?limit=800')).entries.filter((e: any) => e.action === 'routine.signoff_escalated' && e.data?.runId === r3);
  const overdue = ['u_khalid', 'u_mariam'].flatMap((u) => listNotifications(u)).filter((n: any) => n.data?.runId === r3 && n.kind === 'signoff' && /Overdue|تجاوز الموعد|passed to|أُحيل/.test(`${n.title} ${n.body || ''}`));
  check('wait timer: a sign-off answered meanwhile stays done and is not escalated', signDone.status === 'done' && c.status === 'done' && JSON.stringify(c.steps) === JSON.stringify(signDone.steps) && !esc.length && !overdue.length && (await notes('app_0418', signoff)) === 1, { status: c.status, escalated: esc.length, overdue: overdue.map((n: any) => n.title) });

  // A copy of a run read before it moved on cannot take it again.
  const r4 = await due(quick, 'app_0412', 1);
  const stale = RS.getRun(r4)!;
  await E.skipWait(r4, khalid);
  const after = RS.getRun(r4)!;
  check('wait timer: a stale copy cannot claim a run that has moved on', after.status === 'done' && !RS.claimWaitingRun(stale.id, stale.cursor) && !RS.claimEscalation(stale.id, stale.cursor, stale.resume_at) && RS.getRun(r4)!.status === 'done', { status: RS.getRun(r4)!.status });
  check('wait timer: skipping a wait that already ended is refused', (await raw('u_khalid', 'POST', `/api/routines/runs/${r4}/skip-wait`, {})).status >= 400);
  for (const id of [slow, quick, signoff]) await as('u_khalid', 'POST', `/api/routines/${id}/status`, { status: 'paused' });
}

// 6. Ledger.
const v = await as('u_omar', 'GET', '/api/ledger/verify');
check('ledger chain verifies', v.ok, v);

console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed');
fs.rmSync(dir, { recursive: true, force: true });
process.exit(failures ? 1 : 0);
