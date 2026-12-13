// The rules that decide what the agent may do, what a person may see and who may answer for it, each tried
// directly (#142, #553): every rung and risk through decide(), with and without "always ask", and with the
// emergency stop on; canSee() for each clearance against each class and for each kind of access list; the
// router's class ceiling on a model; the egress rule when the installation is local-only; who may answer an
// approval, and that it is answered once; the activity record's check against a changed entry; an outside
// system's key; a lesson's second approver; the Internal ceiling on a person's own model account; and filing a
// document above one's own clearance; and workflows during the emergency stop.
// scripts/mutate.mts breaks each of these rules in turn and expects a check here (or elsewhere) to fail.
//   SULLAM_DEMO_FAST=1 node --import tsx scripts/policy-check.mts
import { bootKit } from './kit.mts';

const k = await bootKit();
const { check, raw, as } = k;
const { decide, canSee } = await import('../server/policy.ts');
const { setSetting, all, run } = await import('../server/db.ts');
const { config } = await import('../server/config.ts');

// ---- 1. decide(): every rung and risk -----------------------------------------------------------------------
const RUNGS = ['watch', 'suggest', 'draft', 'act'] as const;
const RISKS = ['read', 'own', 'draft', 'write', 'external'] as const;
const rank = (r: string) => RUNGS.indexOf(r as any);
const expected = (risk: string, rung: string, always: boolean) =>
  risk === 'read' || risk === 'own' ? 'allow' : rung === 'watch' ? 'deny' : always ? 'approve' : risk === 'draft' ? (rank(rung) >= rank('draft') ? 'allow' : 'approve') : rank(rung) >= rank('act') ? 'allow' : 'approve';
const wrong: string[] = [];
for (const rung of RUNGS) for (const risk of RISKS) for (const always of [false, true]) {
  const got = decide({ risk, rung, alwaysApprove: always }).decision;
  if (got !== expected(risk, rung, always)) wrong.push(`${risk} at ${rung}${always ? ', always ask' : ''}: ${got}, not ${expected(risk, rung, always)}`);
}
check('decide(): each of the 40 rung, risk and "always ask" cases gives the ladder’s answer', !wrong.length, wrong);
check('… at Watch nothing that changes anything runs, not even a draft', ['draft', 'write', 'external'].every((risk) => decide({ risk: risk as any, rung: 'watch' }).decision === 'deny'));
check('… "always ask" holds at Act and report', decide({ risk: 'write', rung: 'act', alwaysApprove: true }).decision === 'approve' && decide({ risk: 'external', rung: 'act', alwaysApprove: true }).decision === 'approve');

setSetting('emergency_stop', { active: true });
const stopped = RISKS.filter((r) => r !== 'read').map((risk) => [risk, decide({ risk, rung: 'act' }).decision]);
check('with the emergency stop on, nothing but reading runs, at any rung', stopped.every(([, d]) => d === 'deny') && decide({ risk: 'read', rung: 'act' }).decision === 'allow', stopped);
check('… and a read not named as allowed during the stop is refused too', decide({ risk: 'read', rung: 'act', duringStop: false }).decision === 'deny');
setSetting('emergency_stop', { active: false });
check('released, the ladder answers again', decide({ risk: 'write', rung: 'act' }).decision === 'allow');

// ---- 2. canSee(): clearance and access lists -----------------------------------------------------------------
const CLASSES = ['public', 'internal', 'confidential', 'secret'] as const;
const person = (clearance: string, extra: Partial<{ id: string; roles: string[]; groups: string[] }> = {}) => ({ id: 'u_test', name: 'Test', roles: ['staff'], groups: [], clearance, ...extra }) as any;
const seen: string[] = [];
for (const c of CLASSES) for (const item of CLASSES) {
  const ok = canSee(person(c), item, null);
  if (ok !== CLASSES.indexOf(item) <= CLASSES.indexOf(c)) seen.push(`${c} clearance, ${item} item: ${ok}`);
}
check('canSee(): each clearance sees its own class and below, never above (16 cases)', !seen.length, seen);
const list = (acl: string[] | null, who = person('secret', { id: 'u_kim', roles: ['officer'], groups: ['licensing'] })) => canSee(who, 'internal', acl);
check('… an empty or missing access list is open to every cleared person', list(null) && list([]));
check('… a list lets in the person, their group, their role or everyone it names, and no one else', list(['user:u_kim']) && list(['group:licensing']) && list(['role:officer']) && list(['all']) && !list(['user:u_other']) && !list(['group:finance']) && !list(['role:director']));
check('… and a list never lifts the clearance: named, but not cleared, is not enough', !canSee(person('internal', { id: 'u_kim' }), 'confidential', ['user:u_kim']));

// ---- 3. The router: a model is given nothing above its class ---------------------------------------------------
{
  const P = await import('../server/providers/store.ts');
  const { route } = await import('../server/providers/router.ts');
  const conn = P.saveConnection({ kind: 'openai-compatible', name: 'Policy check cloud', baseUrl: 'https://models.policy-check.example/v1', apiKey: 'test-key', residency: 'global-cloud', maxClass: 'internal', enabled: true } as any);
  const alias = P.saveAlias({ name: 'policy-check-cloud', purpose: 'chat', connectionId: conn.id, model: 'm', maxClass: 'internal' });
  const at = (dataClass: any) => route({ aliasId: alias.id, purpose: 'chat', dataClass });
  check('the router sends Internal work to a model cleared for Internal', at('internal').alias?.id === alias.id, at('internal'));
  const conf = at('confidential');
  check('… and never Confidential or Secret work, even when that model is the one chosen', conf.alias?.id !== alias.id && at('secret').alias?.id !== alias.id, { conf: conf.alias?.name, tried: (conf as any).tried });
  P.deleteAlias(alias.id);
  P.deleteConnection(conn.id);
}

// ---- 4. Local-only: outside addresses refused, the private network allowed ------------------------------------
{
  const { egressCheck } = await import('../server/integrations/egress.ts');
  const was = config.egress;
  (config as any).egress = 'local-only';
  const out = egressCheck('https://api.policy-check.example/v1');
  const inside = ['http://127.0.0.1:11434', 'http://10.1.2.3/v1', 'http://models.internal/v1'].map((u) => [u, egressCheck(u).ok]);
  (config as any).egress = was;
  check('local-only refuses an outside address and says why', !out.ok && /local-only/.test(out.reason), out);
  check('… and allows this computer and the private network', inside.every(([, ok]) => ok), inside);
}

// ---- 5. An approval is answered by the person it is for, once -------------------------------------------------
{
  const NOURA = 'u_noura';
  const ADMIN = 'u_aisha';
  const Desk = await import('../server/desks/store.ts');
  const { createRecord } = await import('../server/records.ts');
  const rec = createRecord({ module: 'inquiries', entity: 'inquiry', data: { ref: 'INQ-POL-0001', subject: 'Permit for a market stall' }, classification: 'internal' }, { by: NOURA, silent: true } as any);
  const rv = Desk.insertReview({ desk_id: 'licensing', task_id: 'new-licence-review', kind: 'reply', assignee: `user:${NOURA}`, letter_en: 'Dear applicant', ref: 'INQ-POL-0001', record_id: rec.id });
  k.script('pol_letter', [{ name: 'send_letter', arguments: { id: rv.id } }]);
  const started = (await as(NOURA, 'POST', '/api/chat', { prompt: '[K:pol_letter] Send the letter' })) as { jobId: string };
  const job = await k.until(() => as(NOURA, 'GET', `/api/jobs/${started.jobId}`), (d: any) => d.approvals.some((a: any) => a.status === 'pending'), 'the card');
  const card = job.approvals.find((a: any) => a.status === 'pending');
  const decided = () => all<any>("SELECT seq FROM ledger WHERE action = 'approval.decided' AND subject = ?", card.id).length;
  const other = await raw(ADMIN, 'POST', `/api/approvals/${card.id}`, { decision: 'approve' });
  check('an administrator who can see the work cannot answer a card assigned to someone else (403)', other.status === 403 && decided() === 0, { status: other.status, body: other.body });
  const yes = await raw(NOURA, 'POST', `/api/approvals/${card.id}`, { decision: 'approve' });
  const again = await raw(NOURA, 'POST', `/api/approvals/${card.id}`, { decision: 'approve' });
  const no = await raw(NOURA, 'POST', `/api/approvals/${card.id}`, { decision: 'reject' });
  check('the person it is assigned to answers it', yes.status === 200, yes);
  check('… once: a second answer, either way, is refused (409) and writes no second line in the activity record', again.status === 409 && no.status === 409 && decided() === 1, { again: again.status, no: no.status, lines: decided() });
  await k.until(() => as(NOURA, 'GET', `/api/jobs/${started.jobId}`), (d: any) => ['done', 'failed', 'stopped'].includes(d.job.status), 'the work to end');
}

// ---- 6. The activity record's check finds a changed entry -------------------------------------------------------
{
  const AUDITOR = 'u_aisha';
  const before = await as(AUDITOR, 'GET', '/api/ledger/verify?full=1');
  check('the activity record checks out before anything is changed', before.ok === true, before);
  const row = all<any>('SELECT seq, summary FROM ledger ORDER BY seq LIMIT 1 OFFSET 2')[0];
  run('UPDATE ledger SET summary = ? WHERE seq = ?', 'Nothing happened here.', row.seq);
  const after = await as(AUDITOR, 'GET', '/api/ledger/verify?full=1');
  check('… and a changed entry breaks it, at that entry', after.ok === false && after.brokenAt === row.seq, after);
  run('UPDATE ledger SET summary = ? WHERE seq = ?', row.summary, row.seq);
}

// ---- 7. A message from an outside system needs its key ------------------------------------------------------------
{
  const { upsertConnector } = await import('../server/connectors/store.ts');
  process.env.POLICY_PORTAL_KEY = 'policy-check-portal-key-0001';
  upsertConnector({ id: 'policy_portal', name: { en: 'Policy check portal', ar: 'بوابة فحص السياسات' }, kind: 'rest', mode: 'simulate', base_url: 'http://127.0.0.1:9', source: 'user', run_as: 'u_noura', inbound_secret: 'POLICY_PORTAL_KEY', operations: [], inbound: [{ id: 'enquiry', name: { en: 'Enquiry received', ar: 'استلام استفسار' }, target: 'inquiries.inquiry', action: 'create', data: { subject: '{{payload.subject}}' } }] });
  const send = async (key?: string) => {
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (key !== undefined) headers['x-sullam-key'] = key;
    const r = await k.app.fetch(new Request('http://x/api/inbound/policy_portal/enquiry', { method: 'POST', headers, body: JSON.stringify({ subject: 'Opening hours of the market' }) }));
    return r.status;
  };
  const none = await send();
  const wrong = await send('policy-check-portal-key-0002');
  const short = await send('policy-check');
  const right = await send(process.env.POLICY_PORTAL_KEY);
  check('a message from an outside system without its key, with the wrong one or a shorter one, is refused as unknown (404)', none === 404 && wrong === 404 && short === 404, { none, wrong, short });
  check('… and with its key it is taken', right !== 404 && right < 500, right);
}

// ---- 8. A lesson needs two different people to approve it ----------------------------------------------------------
{
  const Desk = await import('../server/desks/store.ts');
  const E = await import('../server/desks/engine.ts');
  const { getUserById } = await import('../server/auth.ts');
  const owner = getUserById('u_khalid')!;
  const lesson = Desk.insertLesson({ desk_id: 'licensing', task_id: 'new-licence-review', key: 'policy-check', text: { en: 'Name the permit number in the first line', ar: 'اذكر رقم التصريح في السطر الأول' }, status: 'approving', required: 2 });
  E.approveLesson(owner, lesson.id);
  let second: unknown = null;
  try {
    E.approveLesson(owner, lesson.id);
  } catch (e) {
    second = e;
  }
  const after = Desk.getLesson(lesson.id)!;
  check('a lesson approved once stays waiting for a second person', after.status === 'approving' && after.approvals.length === 1, { status: after.status, approvals: after.approvals.length });
  check('… and the same person approving it again is refused (409), so one person never makes it live', (second as any)?.status === 409 && Desk.getLesson(lesson.id)!.status === 'approving', { second: String(second) });
}

// ---- 9. A personal model account is held at Internal --------------------------------------------------------------
{
  const P = await import('../server/providers/store.ts');
  const own = P.saveConnection({ kind: 'openai-compatible', name: 'My own account', baseUrl: 'https://models.policy-check.example/v1', apiKey: 'test-key', residency: 'on-box', maxClass: 'secret', enabled: true, owner: 'u_noura' } as any);
  const alias = P.saveAlias({ name: 'my-own', purpose: 'chat', connectionId: own.id, model: 'm', maxClass: 'secret', owner: 'u_noura' } as any);
  check('a personal account asked to take Secret work is saved at Internal', own.maxClass === 'internal' && P.getConnection(own.id)?.maxClass === 'internal', P.getConnection(own.id)?.maxClass);
  check('… and so is a personal model on it', alias.maxClass === 'internal', alias.maxClass);
  P.deleteAlias(alias.id);
  P.deleteConnection(own.id);
}

// ---- 10. Nobody files a document above their own clearance --------------------------------------------------------
{
  const YOUSEF = 'u_yousef'; // Internal clearance, may add documents
  const form = (classification: string) => {
    const f = new FormData();
    f.set('file', new File(['Opening hours of the weekend market, for the policy check.'], 'market-hours.txt', { type: 'text/plain' }));
    f.set('classification', classification);
    return f;
  };
  const upload = async (classification: string) => {
    const r = await k.app.fetch(new Request('http://x/api/library/upload', { method: 'POST', headers: { cookie: await k.login(YOUSEF) }, body: form(classification) }));
    return { status: r.status, body: await r.json().catch(() => null) };
  };
  const above = await upload('confidential');
  const link = await raw(YOUSEF, 'POST', '/api/library/import-link', { url: 'https://example.invalid/market-hours.txt', classification: 'secret' });
  check('a person cleared for Internal cannot upload a Confidential file to the Library (403)', above.status === 403 && /above your own clearance/.test(above.body?.error || ''), above);
  check('… nor import a page as Secret (403), before the page is even fetched', link.status === 403 && /above your own clearance/.test(link.body?.error || ''), { status: link.status, body: link.body });
  const within = await upload('internal');
  check('… while a file at their own class is taken', within.status === 200, within.status);
  if (within.body?.id) await raw(YOUSEF, 'DELETE', `/api/library/documents/${within.body.id}`);
}

// ---- 11. Workflows and the emergency stop ---------------------------------------------------------------------------
{
  const RS = await import('../server/routines/store.ts');
  const RE = await import('../server/routines/engine.ts');
  const { getUserById } = await import('../server/auth.ts');
  const khalid = getUserById('u_khalid')!;
  const def = RS.insertRoutine({ id: 'policy-stop', name: { en: 'Policy check: wait, then tell', ar: 'فحص السياسات: انتظر ثم أبلغ' }, description: null, desk_id: 'licensing', owner: 'u_khalid', status: 'live', trigger: { type: 'manual' }, check: [], steps: [{ id: 's1', type: 'wait', hours: 1 }, { id: 's2', type: 'notify', to: 'u_khalid', title: 'Policy check reached its second step' }], faces: [], source: 'user', published_by: null, published_at: null } as any);
  const told = () => all<any>("SELECT id FROM notifications WHERE title LIKE 'Policy check reached%'").length;

  setSetting('emergency_stop', { active: true, reason: 'policy check' });
  const skipped = await (await RE.startRun(def, { trigger: { type: 'manual' }, mode: 'live' })).done;
  check('a workflow started while the emergency stop is on does not run (skipped, with the reason)', skipped.status === 'skipped' && /Emergency stop is on/.test(JSON.stringify(skipped.error)), { status: skipped.status, error: skipped.error });
  setSetting('emergency_stop', { active: false });

  const started = await RE.startRun(def, { trigger: { type: 'manual' }, mode: 'live' });
  const waiting = await started.done;
  setSetting('emergency_stop', { active: true, reason: 'policy check' });
  let resumed: any = null;
  try {
    resumed = await RE.skipWait(waiting.id, khalid);
  } catch (e) {
    resumed = { error: String(e) };
  }
  const after = RS.getRun(waiting.id)!;
  const second = after.steps.find((x: any) => x.index === 1);
  setSetting('emergency_stop', { active: false });
  check('a workflow that was waiting when the stop went on does not carry on to a step that changes anything', waiting.status === 'waiting' && second?.status === 'stopped' && told() === 0, { waiting: waiting.status, after: after.status, second, told: told() });
}

k.done('policy-check');
