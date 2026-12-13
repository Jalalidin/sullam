// An assistant whose tools are limited cannot widen them by handing work over (#226): the work it hands to
// another assistant gets at most its own tools (and no more than the receiver's own, where it has a list).
// Work handed over from the person's own conversation keeps the receiver's tools, as before.
//   node --import tsx scripts/handed-tools-check.mts
import { bootKit } from './kit.mts';

const k = await bootKit();
const { getTool } = await import('../server/agent/tools.ts');
const A = await import('../server/agent/store.ts');
const R = await import('../server/resident/store.ts');
const { insertAgent } = await import('../server/resident/agents.ts');
const { submit } = await import('../server/resident/router.ts');

const ME = 'u_noura';
const NARROW = ['search_knowledge', 'update_plan', 'hand_to_agent'];
const narrow = insertAgent({ userId: ME, name: 'Filing clerk', purpose: 'Looks things up in the library', tools: NARROW });
insertAgent({ userId: ME, name: 'Records', purpose: 'Keeps the records register' });
insertAgent({ userId: ME, name: 'Notes keeper', purpose: 'Keeps notes', tools: ['search_knowledge', 'remember', 'create_file'] });

const ended = (id: string): Promise<any> => k.until(async () => R.getTicket(id), (t: any) => ['done', 'quiet', 'failed', 'stopped', 'skipped'].includes(t?.status || ''), `ticket ${id}`);
const ctx = (threadId: string | null, jobId: string | null) => ({ user: { id: ME, name: 'Noura' } as any, jobId, threadId, touchClass: () => {}, cite: () => 1 }) as any;

// The limited assistant's own piece of work, to hand over from.
k.script('own1', []);
const mine = submit({ userId: ME, source: 'manual', why: 'Asked', brief: '[K:own1] Look up the filing rules.', title: 'Filing rules', agentId: narrow.id });
if (!('ticket' in mine)) throw new Error('no ticket');
const ran = await ended(mine.ticket.id);
k.check('the limited assistant works with its own tools only', JSON.stringify([...(ran.mandate.tools || [])].sort()) === JSON.stringify([...NARROW].sort()), ran.mandate.tools);

const hand = async (to: string, tag: string, from = ctx(ran.thread_id || null, ran.job_id)) => {
  k.script(tag, []);
  const r = await getTool('hand_to_agent')!.handler({ agent: to, request: `[K:${tag}] Sort the filing for this week, please.`, title: 'Filing' }, from);
  if (r.isError || !r.data?.ticketId) return { r, t: null as any, sent: [] as string[] };
  const t = await ended(r.data.ticketId);
  return { r, t, sent: ((k.sent[tag]?.tools || []) as any[]).map((x) => x.name as string) };
};

// 1. To an assistant with every tool: the work gets the hander's tools, no more.
const wide = await hand('Records', 'w1');
const wideTools: string[] = wide.t?.mandate?.tools || [];
k.check('work handed from a limited assistant to one with every tool gets at most the hander’s tools', !!wide.t && wideTools.length > 0 && wideTools.every((t) => NARROW.includes(t)), { err: wide.r.content, tools: wide.t?.mandate?.tools });
k.check('…and the model doing it is sent no tool the hander could not use', wide.sent.length > 0 && !wide.sent.includes('remember') && !wide.sent.includes('create_file') && !wide.sent.includes('web_search'), wide.sent);

// 2. To an assistant with its own list: what both may use.
const both = await hand('Notes keeper', 'w2');
k.check('to one with its own list, the work gets only what both may use', JSON.stringify(both.t?.mandate?.tools) === JSON.stringify(['search_knowledge']), { err: both.r.content, tools: both.t?.mandate?.tools });

// 3. From the person's own conversation: the receiver's tools, unchanged.
const chat = A.createThread(ME, 'Planning');
const asker = A.insertJob({ user_id: ME, thread_id: chat.id, title: 'Ask', prompt: 'Ask Records', origin: 'chat', rung: 'draft', status: 'done' } as any);
const own = await hand('Records', 'w3', ctx(chat.id, asker.id));
k.check('work handed over from the person’s own conversation keeps the receiver’s tools', !!own.t && own.t.mandate.tools == null && own.sent.includes('remember'), { err: own.r.content, tools: own.t?.mandate?.tools });

k.done('handed-tools-check');
