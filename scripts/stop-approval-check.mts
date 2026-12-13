// The emergency stop holds a card that was already waiting when it went on:
//   - approving it while the stop is on is refused (409), in English and Arabic, and nothing runs;
//   - declining it still works;
//   - after the stop is released, the same card can be approved and runs;
//   - the phone's yes is refused the same way.
// Usage: node --import tsx scripts/stop-approval-check.mts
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
  name: 'sa_change_record',
  title: { en: 'Change a record (test)', ar: 'تغيير سجل' },
  description: 'Changes a record (test).',
  parameters: { type: 'object', properties: { what: { type: 'string' } } },
  risk: 'write',
  source: 'core',
  handler: async (a) => (ran.push(String(a?.what)), { content: `ran: ${a?.what}` }),
});

/** Starts a chat whose step waits on a card; returns the job and the waiting card. */
async function waiting(tag: string, what: string) {
  k.script(tag, [{ name: 'sa_change_record', arguments: { what } }]);
  const c = await as(ME, 'POST', '/api/chat', { prompt: `[K:${tag}] Change the record.` });
  const d = await until(
    () => as(ME, 'GET', `/api/jobs/${c.jobId}`),
    (x: any) => x.approvals.some((a: any) => a.status === 'pending'),
    `the card in ${tag}`,
  );
  return { jobId: c.jobId as string, card: d.approvals.find((a: any) => a.status === 'pending') };
}
const stop = (active: boolean) => as(ADMIN, 'POST', '/api/admin/emergency', active ? { active: true, reason: 'Checking held cards' } : { active: false });

// 1. A card waiting when the stop goes on.
const a = await waiting('w1', 'queued before the stop');
await stop(true);
const yes = await raw(ME, 'POST', `/api/approvals/${a.card.id}`, { decision: 'approve' });
check('with the stop on, approving a waiting card is refused with 409', yes.status === 409 && /emergency stop is on/i.test(yes.body?.error || ''), yes);
check('…and the refusal is in Arabic too', /[؀-ۿ]/.test(yes.body?.ar || ''), yes.body);
await new Promise((r) => setTimeout(r, 300));
check('…and nothing ran; the card still waits', !ran.length && (await as(ME, 'GET', `/api/jobs/${a.jobId}`)).approvals.find((x: any) => x.id === a.card.id)?.status === 'pending', { ran });

// The phone's yes goes through the same rule.
const phone = decideApproval(getUserById(ME)!, a.card.id, 'approve', 'From Telegram') as any;
check('a yes from the phone is refused the same way', phone.status === 409 && !ran.length, phone);

// 2. Released: the same card can be approved, and it runs.
await stop(false);
const later = await raw(ME, 'POST', `/api/approvals/${a.card.id}`, { decision: 'approve' });
await until(async () => ran.slice(), (r) => r.length === 1, 'the step after release');
check('after release, the same card is approved and runs', later.status === 200 && ran[0] === 'queued before the stop', { status: later.status, ran });

// 3. Declining is never held.
const b = await waiting('w2', 'declined during the stop');
await stop(true);
const no = await raw(ME, 'POST', `/api/approvals/${b.card.id}`, { decision: 'reject' });
check('with the stop on, a waiting card can still be declined', no.status === 200 && !ran.includes('declined during the stop'), no);
await stop(false);

// 4. The approval card says why approve is off, from what the session already knows.
const me = await as(ME, 'GET', '/api/me');
check('the session tells the page whether the stop is on', typeof me.emergency?.active === 'boolean', me.emergency);

k.done('stop-approval-check');
