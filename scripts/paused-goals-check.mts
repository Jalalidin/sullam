// A goal whose assistant is archived or paused does not run as the default assistant with more than it was
// given (#654). Archiving an assistant pauses its goals unless the person chooses to move them to Sullam;
// either way each goal keeps the assistant's tool list as its own. The Ledger line names the goals and the
// person gets a notice, also when Sullam archives it at the person's request. "Run now" on a goal whose
// assistant is paused says so and does not run, unless the person chooses to run it as Sullam, which keeps
// the paused assistant's tool list.
//   node --import tsx scripts/paused-goals-check.mts
import fs from 'node:fs';
import { bootKit } from './kit.mts';

const k = await bootKit();
const { as, raw, check } = k;
const R = await import('../server/resident/store.ts');
const { insertAgent, getAgent } = await import('../server/resident/agents.ts');
const { getTool } = await import('../server/agent/tools.ts');
const { all } = await import('../server/db.ts');

const ME = 'u_noura';
const ONLY = ['search_knowledge'];
const READ_ONLY = 'Read only. Never send, save or change anything.';
const make = (name: string) => insertAgent({ userId: ME, name, purpose: 'Checks the register', instructions: READ_ONLY, tools: ONLY });
const goalOf = (agentId: string, title: string) => R.insertGoal({ userId: ME, agentId, title, brief: `${title}: check the register.`, when: { kind: 'daily', at: '07:30' } as any });
const ended = (id: string): Promise<any> => k.until(async () => R.getTicket(id), (t: any) => ['done', 'quiet', 'failed', 'stopped', 'skipped'].includes(t?.status || ''), `ticket ${id}`);
const notices = (kind: string) => all<any>('SELECT title, body FROM notifications WHERE user_id = ? AND kind = ?', ME, kind);
const ledger = (action: string) => all<any>('SELECT summary FROM ledger WHERE action = ? ORDER BY rowid', action);
const live = (id: string) => R.liveGoals().some((g) => g.id === id);

// 1. Archived from the Agents page: its goal is paused, keeps the tool list, and the person is told.
const auditor = make('Auditor');
const audit = goalOf(auditor.id, 'Weekly audit');
check('a goal of an assistant that is on runs on its schedule', live(audit.id));
const arc = await as(ME, 'POST', `/api/resident/agents/${auditor.id}/archive`, {});
const a1 = R.getGoal(audit.id)!;
check('archiving the assistant pauses its goal', a1.status === 'off' && !live(audit.id), { status: a1.status });
check('…which keeps the assistant’s tool list as its own', JSON.stringify(a1.tools) === JSON.stringify(ONLY), a1.tools);
check('the answer lists the goals it paused', (arc.goals || []).some((g: any) => g.title === 'Weekly audit' && g.status === 'off'), arc);
check('the Ledger line names the goal', /Weekly audit/.test(ledger('agent.archived').at(-1)?.summary || ''), ledger('agent.archived'));
check('the person gets a notice that names it', notices('agent.archived').some((n) => /Auditor/.test(n.title) && /Weekly audit/.test(n.body || '')), notices('agent.archived'));
// Run by hand after all, it is Sullam's work now, with the Auditor's tools and no more.
k.script('r1', []);
const run1 = await as(ME, 'POST', `/api/resident/goals/${audit.id}/run`, {});
const t1 = await ended(run1.ticket.id);
check('run by hand later, it keeps the tool list it was given', JSON.stringify(t1.mandate.tools) === JSON.stringify(ONLY), t1.mandate.tools);

// 2. Moved to Sullam, by the person's choice: it stays on, with the same tool list.
const clerk = make('Clerk');
const filing = goalOf(clerk.id, 'Daily filing');
const mv = await as(ME, 'POST', `/api/resident/agents/${clerk.id}/archive`, { goals: 'move' });
const g2 = R.getGoal(filing.id)!;
check('moved to Sullam, the goal stays on, with the tool list kept', g2.status === 'on' && live(filing.id) && JSON.stringify(g2.tools) === JSON.stringify(ONLY) && (mv.goals || []).some((g: any) => g.title === 'Daily filing' && g.status === 'on'), { g2, mv: mv.goals });

// 3. Archived by Sullam at the person's request (change_agent): the same.
const keeper = make('Keeper');
const keep = goalOf(keeper.id, 'Monthly check');
const ctx = { user: { id: ME, name: 'Noura' } as any, jobId: null, threadId: null, acting: false, touchClass: () => {}, cite: () => 1 } as any;
const res = await getTool('change_agent')!.handler({ agent: 'Keeper', action: 'archive' }, ctx);
const g3 = R.getGoal(keep.id)!;
check('archived by Sullam, its goal is paused with the tool list kept, and the person is told', !res.isError && g3.status === 'off' && JSON.stringify(g3.tools) === JSON.stringify(ONLY) && notices('agent.archived').some((n) => /Keeper/.test(n.title) && /Monthly check/.test(n.body || '')), { res: res.content, g3: [g3.status, g3.tools] });

// 4. Paused: "Run now" says so and does not run; run as Sullam, it keeps the tool list.
const reviewer = make('Reviewer');
const review = goalOf(reviewer.id, 'Review queue');
await as(ME, 'POST', `/api/resident/agents/${reviewer.id}/pause`, { paused: true });
check('the assistant is paused', getAgent(reviewer.id)?.status === 'paused');
const asked = await raw(ME, 'POST', `/api/resident/goals/${review.id}/run`, {});
check('"Run now" on its goal says the assistant is paused, and nothing starts', asked.status === 409 && asked.body?.paused?.name === 'Reviewer' && !R.openTicketFor(review.id), { status: asked.status, body: asked.body });
k.script('r4', []);
const run4 = await as(ME, 'POST', `/api/resident/goals/${review.id}/run`, { asSullam: true });
const t4 = await ended(run4.ticket.id);
check('run as Sullam by choice, it keeps the paused assistant’s tool list', JSON.stringify(t4.mandate.tools) === JSON.stringify(ONLY) && t4.mandate.agent?.name !== 'Reviewer', { tools: t4.mandate.tools, agent: t4.mandate.agent?.name });

// 5. The web: one archive dialog for the sidebar and the assistant's details, and "Run now" asks first.
const read = (f: string) => fs.readFileSync(new URL(`../web/${f}`, import.meta.url), 'utf8');
check('both archive places use the dialog that lists the goals and offers to keep them running as Sullam', /archiveAssistant\(/.test(read('shell/Agents.tsx')) && /archiveAssistant\(/.test(read('pages/agent/agents.tsx')) && /goals: move \? 'move' : 'pause'/.test(read('pages/agent/archive.tsx')) && /أبقها تعمل باسم سُلّم/.test(read('pages/agent/archive.tsx')));
check('"Run now" asks before running a paused assistant’s goal as Sullam', /asSullam: true/.test(read('pages/agent/goals.tsx')) && /تشغيل باسم سُلّم/.test(read('pages/agent/goals.tsx')));

k.done('paused-goals-check');
