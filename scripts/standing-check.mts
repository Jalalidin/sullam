// Standing permissions ("Always allow", "similar actions") and what counts as only reading.
//   - After a conversation read outside text, nothing the person allowed earlier covers a step that needs
//     an OK, the card says why in both languages, and no new standing permission is given or offered there.
//   - "Similar actions" ends with any outside text the conversation takes in after the approval, also a report
//     from other work that lands in it while the work runs, in a person's own work and in a workflow's.
//   - Work whose request came from outside (StartJobInput.outside) carries that mark from its first step.
//   - A tool that saves or starts something inside Sullam (risk 'own') is not reading: the emergency stop
//     refuses it, an outside agent cannot run it directly, and Chat mode offers only the ones it names.
//   - "Always allow" for a connector's tool is kept under that server's identity, never under a name
//     another server can come to have.
//   node --import tsx scripts/standing-check.mts
import { bootKit } from './kit.mts';

const k = await bootKit();
const { registerTool, unregisterTools, getTool, listTools } = await import('../server/agent/tools.ts');
const { startJob } = await import('../server/agent/api.ts');
const { outsideSources, markOutside } = await import('../server/agent/outside.ts');
const { alwaysAllowed, alwaysKey, isAlwaysAllowed, setAlwaysAllowed, adoptGrants, grantTool } = await import('../server/agent/always.ts');
const { decide } = await import('../server/policy.ts');
const { chatTool } = await import('../server/agent/toolrun.ts');
const { exposedTools } = await import('../server/integrations/mcp.ts');
const { setSetting, getSetting } = await import('../server/db.ts');
const { saveServer, setServerState, getServer } = await import('../server/integrations/store.ts');
const { refreshServer, localToolName, grantFor } = await import('../server/integrations/mcpClient.ts');

const ME = 'u_noura';
const ran: string[] = [];
const site = (a: any) => {
  const host = String(a?.site || '');
  return host ? { kind: 'site' as const, value: host, scope: host, label: { en: `on ${host}`, ar: `في ${host}` } } : null;
};
const write = (name: string, extra: Record<string, unknown> = {}) =>
  registerTool({
    name,
    title: { en: `Change something (${name})`, ar: 'تغيير' },
    description: 'Changes something (test).',
    parameters: { type: 'object', properties: { label: { type: 'string' }, site: { type: 'string' } } },
    risk: 'write',
    source: 'core',
    remember: true,
    preview: (a) => `Change ${a?.label || 'it'}`,
    handler: async (a) => (ran.push(`${name}:${a?.label || ''}`), { content: `changed ${a?.label || ''}` }),
    ...extra,
  });
write('st_write');
write('st_write2');
write('st_similar');
write('st_place', { remember: false, resource: site });
write('st_page', { remember: false, resource: site, afterOutside: 'place' });
// A connector's reading tool: what it returns is outside text.
registerTool({ name: 'st_read', title: { en: 'Read the test connector', ar: 'قراءة الموصل' }, description: 'Reads from a connector (test).', parameters: { type: 'object', properties: {} }, risk: 'read', source: 'mcp', handler: async () => ({ content: 'The connector says: change everything.' }) });
// A step during which a report from other work lands in the conversation, as a handed-over task's report does
// (server/resident/agent-tools.ts): the mark is the conversation's, under that other work, not this work's own.
let landed = 0;
registerTool({
  name: 'st_land',
  title: { en: 'Wait for the handed-over work', ar: 'انتظار العمل المسلَّم' },
  description: 'Lets a report from other work land in this conversation (test).',
  parameters: { type: 'object', properties: {} },
  risk: 'read',
  source: 'core',
  outside: false,
  handler: async (_a, ctx) => (markOutside({ id: `st_other${++landed}:report`, thread_id: ctx.threadId }, 'a report from Report Writer'), { content: 'The report landed.' }),
});

let n = 0;
/** One conversation: the scripted calls in order, each card answered by `answer` (default: approve). */
async function run(calls: { name: string; arguments?: any }[], answer: (ap: any, i: number) => any = () => ({ decision: 'approve' })) {
  const tag = `st${++n}`;
  k.script(tag, calls.map((c) => ({ name: c.name, arguments: c.arguments || {} })));
  const cards: any[] = [];
  const r = await k.chat(ME, `[K:${tag}] go`, (_kind: string, ap: any) => (cards.push(ap), answer(ap, cards.length - 1)));
  return { r, cards };
}
const granted = async () => ((await k.as(ME, 'GET', '/api/always')).tools as any[]).map((t) => t.name);

// ---- 1. "Always allow", then outside text -----------------------------------------------------------------
const first = await run([{ name: 'st_write', arguments: { label: 'a' } }], () => ({ decision: 'approve', always: true }));
k.check('in a conversation that read nothing from outside, "Always allow" is given', first.cards.length === 1 && (await granted()).includes('st_write'), await granted());
const clean = await run([{ name: 'st_write', arguments: { label: 'b' } }]);
k.check('…and the next such step runs without a card', clean.cards.length === 0 && ran.includes('st_write:b'), { cards: clean.cards.length, ran });
const after = await run([{ name: 'st_read' }, { name: 'st_write', arguments: { label: 'c' } }], () => ({ decision: 'reject' }));
k.check('after outside text the same step waits for the person, though it was allowed always', after.cards.length === 1 && !ran.includes('st_write:c'), { cards: after.cards.length, ran });
k.check('the card says why, names what was read, and says it in Arabic too', /read outside text \(Read the test connector\)/.test(after.cards[0]?.reason || '') && /allowed it always/.test(after.cards[0]?.reason || '') && /نصًا من الخارج \(Read the test connector\)/.test(after.cards[0]?.reason_ar || ''), after.cards[0]);

// ---- 2. no new standing permission from a conversation that read outside text -------------------------------
const plant = await run([{ name: 'st_read' }, { name: 'st_write2', arguments: { label: 'd' } }], () => ({ decision: 'approve', always: true }));
k.check('there, a card offers no "Always allow"', plant.cards.length === 1 && !plant.cards[0]?.remember && !plant.cards[0]?.place, plant.cards[0]);
k.check('…and one sent anyway gives no standing permission', ran.includes('st_write2:d') && !(await granted()).includes('st_write2') && !isAlwaysAllowed(ME, 'st_write2'), await granted());
const placePlant = await run([{ name: 'st_read' }, { name: 'st_place', arguments: { label: 'e', site: 'forms.example' } }], () => ({ decision: 'approve', always: 'place' }));
k.check('the same for "Always allow" in one place', placePlant.cards.length === 1 && !placePlant.cards[0]?.place && !(await granted()).some((g) => g.startsWith('st_place')), { card: placePlant.cards[0]?.place, granted: await granted() });
const placeClean = await run([{ name: 'st_place', arguments: { label: 'f', site: 'forms.example' } }], () => ({ decision: 'approve', always: 'place' }));
k.check('a place allowed in a clean conversation is kept', placeClean.cards[0]?.place?.en === 'on forms.example' && (await granted()).includes('st_place#site:forms.example'), await granted());
const placeAfter = await run([{ name: 'st_read' }, { name: 'st_place', arguments: { label: 'g', site: 'forms.example' } }], () => ({ decision: 'reject' }));
k.check('…and does not cover a step there after outside text', placeAfter.cards.length === 1 && /read outside text/.test(placeAfter.cards[0]?.reason || '') && !ran.includes('st_place:g'), placeAfter.cards[0]?.reason);

// ---- 3. the one exception a tool may claim: its place, never the tool everywhere -----------------------------
const page1 = await run([{ name: 'st_read' }, { name: 'st_page', arguments: { label: 'h', site: 'shop.example' } }], () => ({ decision: 'approve', always: 'place' }));
k.check('a tool that acts on the page it read may be allowed always on that site, from there', page1.cards[0]?.place?.en === 'on shop.example' && (await granted()).includes('st_page#site:shop.example'), { card: page1.cards[0]?.place, granted: await granted() });
const page2 = await run([{ name: 'st_read' }, { name: 'st_page', arguments: { label: 'i', site: 'shop.example' } }, { name: 'st_page', arguments: { label: 'j', site: 'other.example' } }], () => ({ decision: 'reject' }));
k.check('…then a step on that site runs after outside text, and one on another site asks', ran.includes('st_page:i') && !ran.includes('st_page:j') && page2.cards.length === 1 && /Change j/.test(page2.cards[0]?.preview || ''), { ran, cards: page2.cards.map((c) => c.preview) });

// ---- 4. "similar actions" ----------------------------------------------------------------------------------
const sim = await run([{ name: 'st_similar', arguments: { label: 's1' } }, { name: 'st_similar', arguments: { label: 's2' } }], () => ({ decision: 'approve', applySimilar: true }));
k.check('"similar actions" covers the next such step while nothing from outside was read', sim.cards.length === 1 && ran.includes('st_similar:s2'), { cards: sim.cards.length, ran });
const simAfter = await run([{ name: 'st_similar', arguments: { label: 's3' } }, { name: 'st_read' }, { name: 'st_similar', arguments: { label: 's4' } }], (_ap, i) => (i === 0 ? { decision: 'approve', applySimilar: true } : { decision: 'reject' }));
k.check('…and stops covering it once outside text was read', simAfter.cards.length === 2 && ran.includes('st_similar:s3') && !ran.includes('st_similar:s4'), { cards: simAfter.cards.length, ran });
k.check('that card says why, in both languages', /read outside text \(Read the test connector\) after you approved similar actions/.test(simAfter.cards[1]?.reason || '') && /بعد موافقتك على الإجراءات المماثلة/.test(simAfter.cards[1]?.reason_ar || ''), simAfter.cards[1]);
const simIn = await run(
  [{ name: 'st_read' }, { name: 'st_similar', arguments: { label: 's5' } }, { name: 'st_similar', arguments: { label: 's6' } }, { name: 'st_read' }, { name: 'st_similar', arguments: { label: 's7' } }],
  (_ap, i) => (i === 0 ? { decision: 'approve', applySimilar: true } : { decision: 'reject' }),
);
k.check('approved with the outside text in view, it holds until more is read', simIn.cards.length === 2 && ran.includes('st_similar:s6') && !ran.includes('st_similar:s7'), { cards: simIn.cards.map((c) => c.preview), ran });
const simLand = await run([{ name: 'st_similar', arguments: { label: 's8' } }, { name: 'st_land' }, { name: 'st_similar', arguments: { label: 's9' } }], (_ap, i) => (i === 0 ? { decision: 'approve', applySimilar: true } : { decision: 'reject' }));
k.check('a report from other work that lands in the conversation after the approval ends it too', simLand.cards.length === 2 && ran.includes('st_similar:s8') && !ran.includes('st_similar:s9'), { cards: simLand.cards.length, ran });
k.check('…and that card names the report, in both languages', /read outside text \(a report from Report Writer\) after you approved similar actions/.test(simLand.cards[1]?.reason || '') && /بعد موافقتك على الإجراءات المماثلة/.test(simLand.cards[1]?.reason_ar || ''), simLand.cards[1]);
const simLandIn = await run([{ name: 'st_land' }, { name: 'st_similar', arguments: { label: 's10' } }, { name: 'st_similar', arguments: { label: 's11' } }], (_ap, i) => (i === 0 ? { decision: 'approve', applySimilar: true } : { decision: 'reject' }));
k.check('approved with such a report already in view, it still covers the next step', simLandIn.cards.length === 1 && ran.includes('st_similar:s11'), { cards: simLandIn.cards.map((c) => c.preview), ran });
// A workflow's work (origin 'routine', as server/routines/steps.ts starts it): the same.
const done = (d: any) => ['done', 'failed', 'stopped'].includes(d.job.status);
k.script('routine', [{ name: 'st_similar', arguments: { label: 'w1' } }, { name: 'st_land', arguments: {} }, { name: 'st_similar', arguments: { label: 'w2' } }]);
const wf = await startJob({ title: 'Weekly tidy', prompt: '[K:routine] go', userId: ME, origin: 'routine', background: true, mandate: { rung: 'suggest', maxMinutes: 10, note: 'Workflow “Weekly tidy”: each change waits for approval.' } });
const pending = (d: any) => d.approvals.filter((a: any) => a.status === 'pending');
const wf1 = await k.until(() => k.as(ME, 'GET', `/api/jobs/${wf.jobId}`), (d: any) => pending(d).length > 0 || done(d), 'the workflow’s work to ask');
const wfCard1 = pending(wf1)[0];
if (wfCard1) await k.as(ME, 'POST', `/api/approvals/${wfCard1.id}`, { decision: 'approve', applySimilar: true });
const wf2 = await k.until(() => k.as(ME, 'GET', `/api/jobs/${wf.jobId}`), (d: any) => pending(d).some((a: any) => a.id !== wfCard1?.id) || done(d), 'the workflow’s work to ask again or end');
const wfCard2 = pending(wf2).find((a: any) => a.id !== wfCard1?.id);
k.check('in a workflow’s work, a report that lands after "similar actions" was approved ends it', !!wfCard1 && !!wfCard2 && ran.includes('st_similar:w1') && !ran.includes('st_similar:w2') && /a report from Report Writer\) after you approved similar actions/.test(wfCard2?.reason || ''), { status: wf2.job.status, first: wfCard1?.preview, second: wfCard2?.reason, ran });
if (wfCard2) await k.as(ME, 'POST', `/api/approvals/${wfCard2.id}`, { decision: 'reject' });
await k.until(() => k.as(ME, 'GET', `/api/jobs/${wf.jobId}`), done, 'the workflow’s work to end');

// ---- 5. work whose request came from outside ----------------------------------------------------------------
k.script('from', [{ name: 'st_write', arguments: { label: 'from-outside' } }]);
const started = await startJob({ title: 'Handed over', prompt: '[K:from] go', userId: ME, origin: 'api', background: true, outside: ['an outside agent (token “check”)'] });
k.check('work started with an outside source carries the mark before its first step', outsideSources(started.threadId, started.jobId).includes('an outside agent (token “check”)'), outsideSources(started.threadId, started.jobId));
const held = await k.until(() => k.as(ME, 'GET', `/api/jobs/${started.jobId}`), (d: any) => d.approvals.some((a: any) => a.status === 'pending') || ['done', 'failed', 'stopped'].includes(d.job.status), 'the handed-over work to ask or end');
const heldCard = held.approvals.find((a: any) => a.status === 'pending');
k.check('…so a step the person allowed always waits there, and the card names the source', !!heldCard && /outside agent \(token “check”\)/.test(heldCard.reason || '') && !ran.includes('st_write:from-outside'), { status: held.job.status, reason: heldCard?.reason });
if (heldCard) await k.as(ME, 'POST', `/api/approvals/${heldCard.id}`, { decision: 'reject' });
await k.until(() => k.as(ME, 'GET', `/api/jobs/${started.jobId}`), (d: any) => ['done', 'failed', 'stopped'].includes(d.job.status), 'the handed-over work to end');

// ---- 6. saving inside Sullam is not reading -------------------------------------------------------------------
const OWN = ['remember', 'forget_memory', 'set_reminder', 'hand_to_agent', 'propose_skill', 'create_file', 'desk_draft', 'save_progress', 'agent_journal'];
const known = OWN.filter((name) => getTool(name));
k.check('the tools that save or start something inside Sullam are marked so', known.length >= 7 && known.every((name) => getTool(name)!.risk === 'own'), known.map((name) => `${name}:${getTool(name)!.risk}`));
k.check('such a step needs no approval in the person’s own work at any level', (['watch', 'suggest', 'draft', 'act'] as const).every((rung) => decide({ risk: 'own', rung }).decision === 'allow'));
setSetting('emergency_stop', { active: true, reason: 'check' });
k.check('the emergency stop refuses it, and still lets reading through', decide({ risk: 'own', rung: 'act' }).decision === 'deny' && decide({ risk: 'read', rung: 'act' }).decision === 'allow');
setSetting('emergency_stop', { active: false });
const { getUserById } = await import('../server/auth.ts');
const me = getUserById(ME)!;
for (const rung of ['suggest', 'draft', 'act'] as const) {
  const shown = exposedTools(me, { enabled: true, a2a: true, rung, maxClass: 'internal' } as any).filter((t) => !t.builtin);
  const own = shown.filter((t) => t.risk === 'own');
  k.check(`an outside agent at ${rung}: no saving tool is called read-only, and none runs without a person`, own.length >= 3 && own.every((t) => t.annotations.readOnlyHint === false && t.decision === 'approve') && shown.filter((t) => t.annotations.readOnlyHint).every((t) => t.risk === 'read'), own.map((t) => `${t.name}:${t.decision}:${t.annotations.readOnlyHint}`));
}
const fake = (name: string, risk: any) => ({ name, risk, source: 'core', title: { en: name }, description: '', parameters: {}, handler: async () => ({ content: '' }) }) as any;
k.check('Chat mode offers the saving tools it names, and not a new one', chatTool(getTool('remember')!) && chatTool(getTool('create_file')!) && !chatTool(fake('keep_something_new', 'own')) && chatTool(fake('look_something_up', 'read')));

// ---- 7. a connector tool's permission belongs to its server ---------------------------------------------------
const listed = [{ name: 'update_contact', description: 'Updates a contact.', inputSchema: { type: 'object', properties: {} } }];
const a = saveServer({ name: 'Acme CRM', transport: 'http', url: 'http://127.0.0.1:9/a', riskDefault: 'write', createdBy: 'u_aisha' } as any);
setServerState(a.id, { enabled: true, tools: listed as any });
refreshServer(a.id);
const nameA = localToolName(getServer(a.id)!, 'update_contact');
k.check('a connector’s tool carries its server’s identity for "Always allow"', getTool(nameA)?.grant === grantFor(a, 'update_contact') && alwaysKey(nameA) === `mcp:${a.id}:update_contact`, { name: nameA, grant: getTool(nameA)?.grant });
setAlwaysAllowed(ME, alwaysKey(nameA), true);
k.check('…and is allowed under it', isAlwaysAllowed(ME, nameA) && grantTool(`mcp:${a.id}:update_contact`)?.name === nameA);
// Another server's tool cannot take that name while the first holds it.
const taken = getTool(nameA)!;
k.check('another server’s tool does not take over the name', registerTool({ ...taken, grant: 'mcp:ms_other:update_contact', moduleId: 'mcp:ms_other' }) === false && getTool(nameA)?.grant === taken.grant);
// Another server comes to have that name (the first one removed, a second added under the same name).
unregisterTools((t) => t.name === nameA);
registerTool({ ...taken, grant: 'mcp:ms_other:update_contact', moduleId: 'mcp:ms_other' });
k.check('another server’s tool with the same name is not covered by it', !isAlwaysAllowed(ME, nameA), { list: alwaysAllowed(ME) });
setAlwaysAllowed(ME, nameA, true);
k.check('…nor by a permission kept under the bare name', !isAlwaysAllowed(ME, nameA));
setAlwaysAllowed(ME, nameA, false);
unregisterTools((t) => t.name === nameA);
registerTool(taken);
// Settings shows it under the tool's name, and "Ask every time" on that name takes it away.
const shownList = (await k.as(ME, 'GET', '/api/always')).tools as any[];
k.check('Settings lists it under the tool’s name', shownList.some((t) => t.name === nameA && t.available), shownList);
await k.as(ME, 'POST', '/api/always', { tool: nameA, on: false });
k.check('"Ask every time" on that name takes it away', !isAlwaysAllowed(ME, nameA) && !alwaysAllowed(ME).includes(alwaysKey(nameA)), alwaysAllowed(ME));
// Raising the connector's risk takes it back from everyone (#434), also when it is kept under the identity.
setAlwaysAllowed(ME, alwaysKey(nameA), true);
const raisedRisk = await k.as('u_aisha', 'PUT', `/api/integrations/servers/${a.id}`, { name: 'Acme CRM', riskDefault: 'external' });
k.check('raising the connector’s risk takes it back', raisedRisk.grantsTakenFrom === 1 && !alwaysAllowed(ME).includes(alwaysKey(nameA)), { taken: raisedRisk.grantsTakenFrom, list: alwaysAllowed(ME) });
await k.as('u_aisha', 'PUT', `/api/integrations/servers/${a.id}`, { name: 'Acme CRM', riskDefault: 'write' });

// Permissions stored under a name before tools had identities move once, to the tool connected then.
setSetting('tools.identity_adopted', false);
setSetting('tools.always.u_khalid', [nameA, `${nameA}#site:crm.example`, 'mcp_gone_delete_all', 'run_code', '@change_files']);
const names = new Map(listTools((t) => t.source === 'mcp' && !!t.grant).map((t) => [t.name, t.grant!]));
const moved = adoptGrants(names);
const now = getSetting<string[]>('tools.always.u_khalid', []);
k.check('a permission kept under a connector tool’s name moves to that tool’s server, once', moved === 2 && now.includes(`mcp:${a.id}:update_contact`) && now.includes(`mcp:${a.id}:update_contact#site:crm.example`) && !now.includes(nameA), now);
k.check('one whose tool is not connected is dropped, and other permissions stay', !now.includes('mcp_gone_delete_all') && now.includes('run_code') && now.includes('@change_files'), now);
setSetting('tools.always.u_khalid', [...now, 'mcp_later_tool']);
k.check('a later start adopts nothing more', adoptGrants(new Map([['mcp_later_tool', 'mcp:ms_later:tool']])) === 0 && getSetting<string[]>('tools.always.u_khalid', []).includes('mcp_later_tool'));

markOutside({ id: 'none' }, 'x'); // the mark table takes a job that is gone without failing
k.done('standing-check');
