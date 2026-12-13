// Who may answer a card or a question in someone's work (#246):
//   - a card is answered only by the person or role it is assigned to: an administrator who is not the assignee
//     cannot approve or decline it (403), through the page or the phone, and nothing runs;
//   - an administrator's list of everyone's waiting cards shows that one waits and for whom, never what it would do;
//   - the assignee answers as before;
//   - a question in someone's work is answered only by that person.
// Usage: node --import tsx scripts/assignee-decides-check.mts
import { bootKit } from './kit.mts';

const k = await bootKit({ pack: 'packs/demo-municipal' });
const { check, as, raw, until } = k;
const ME = 'u_noura';
const ADMIN = 'u_aisha';
const { registerTool } = await import('../server/agent/tools.ts');
const { decideApproval } = await import('../server/agent/decisions.ts');
const { getUserById } = await import('../server/auth.ts');

const ran: string[] = [];
registerTool({
  name: 'ad_change_record',
  title: { en: 'Change a record (test)', ar: 'تغيير سجل (تجربة)' },
  description: 'Changes a record (test).',
  parameters: { type: 'object', properties: { what: { type: 'string' } } },
  risk: 'write',
  source: 'core',
  handler: async (a) => (ran.push(String(a?.what)), { content: `ran: ${a?.what}` }),
});

async function waiting(tag: string, what: string) {
  k.script(tag, [{ name: 'ad_change_record', arguments: { what } }]);
  const c = await as(ME, 'POST', '/api/chat', { prompt: `[K:${tag}] Change the record.` });
  const d = await until(
    () => as(ME, 'GET', `/api/jobs/${c.jobId}`),
    (x: any) => x.approvals.some((a: any) => a.status === 'pending'),
    `the card in ${tag}`,
  );
  return { jobId: c.jobId as string, card: d.approvals.find((a: any) => a.status === 'pending') };
}

// 1. A card in Noura's own work, assigned to her.
const a = await waiting('c1', 'the permit fee for Villa 12');
const adminYes = await raw(ADMIN, 'POST', `/api/approvals/${a.card.id}`, { decision: 'approve' });
const adminNo = await raw(ADMIN, 'POST', `/api/approvals/${a.card.id}`, { decision: 'reject' });
const phone = decideApproval(getUserById(ADMIN)!, a.card.id, 'approve', 'From Telegram') as any;
await new Promise((r) => setTimeout(r, 300));
const still = (await as(ME, 'GET', `/api/jobs/${a.jobId}`)).approvals.find((x: any) => x.id === a.card.id);
check('an administrator who is not the assignee cannot approve someone’s card (403)', adminYes.status === 403, adminYes);
check('…nor decline it', adminNo.status === 403, adminNo);
check('…nor approve it from the phone', phone?.status === 403, phone);
check('…and nothing ran; the card still waits for its person', !ran.length && still?.status === 'pending', { ran, still: still?.status });

// 2. The administrator's list: that it waits, and for whom, but not what it would do.
const list = await as(ADMIN, 'GET', '/api/approvals?status=pending');
const row = (list.approvals || []).find((x: any) => x.id === a.card.id);
check('the administrator’s list still shows that a card waits, and for whom', !!row && row.canDecide === false && /Noura/.test(row.assigneeName || ''), row);
check('…but not what it would do: no preview, input or letter', !!row && !row.preview && row.args == null && row.draft == null && !JSON.stringify(row).includes('Villa 12'), row);
const job = await as(ADMIN, 'GET', `/api/jobs/${a.jobId}`).catch(() => null);
const jobCard = job?.approvals?.find((x: any) => x.id === a.card.id);
check('in the work itself the card says who it waits for and cannot be answered by the administrator', !jobCard || jobCard.canDecide === false, jobCard);

// 3. The person answers as before.
const mine = await as(ME, 'GET', '/api/approvals?status=pending');
const own = (mine.approvals || []).find((x: any) => x.id === a.card.id);
check('the person’s own list shows the card in full, to decide', !!own && own.canDecide === true && /Villa 12/.test(JSON.stringify(own)), own);
const yes = await raw(ME, 'POST', `/api/approvals/${a.card.id}`, { decision: 'approve' });
await until(async () => ran.slice(), (r) => r.length === 1, 'the approved step');
check('the assignee approves it and it runs', yes.status === 200 && ran[0] === 'the permit fee for Villa 12', { status: yes.status, ran });

// 4. A question in Noura's work.
k.script('q1', [{ name: 'ask_person', arguments: { question: 'Which inspection slot?', options: [{ id: 'a', label: 'Morning' }, { id: 'b', label: 'Afternoon' }] } }]);
const c = await as(ME, 'POST', '/api/chat', { prompt: '[K:q1] Book the inspection.' });
const d = await until(
  () => as(ME, 'GET', `/api/jobs/${c.jobId}`),
  (x: any) => (x.questions || []).some((q: any) => q.status === 'pending'),
  'the question',
);
const q = d.questions.find((x: any) => x.status === 'pending');
const adminAnswer = await raw(ADMIN, 'POST', `/api/questions/${q.id}/answer`, { optionId: 'b' });
check('an administrator cannot answer a question in someone else’s work (403)', adminAnswer.status === 403, adminAnswer);
const q2 = (await as(ME, 'GET', `/api/jobs/${c.jobId}`)).questions.find((x: any) => x.id === q.id);
check('…and the question still waits for its person', q2?.status === 'pending', q2);
const own2 = await raw(ME, 'POST', `/api/questions/${q.id}/answer`, { optionId: 'a' });
check('the person answers it', own2.status === 200, own2);

k.done('assignee-decides-check');
