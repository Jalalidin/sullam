// Search over work and conversations (issues 71 and 647). The palette's work search read every job's title, kept
// the newest few of anyone's, and only then dropped what the person may not see: someone else's newer work with
// the same words hid the person's own. What was said was matched in everyone's conversations and ranked before the
// person's own were picked out, so a common word cost 100 ms at a year's use and held up every other request.
// Now work is found in the jobs' text index, among work the person could have a reason to see, before the limit;
// and what was said is matched among the person's own messages only. Offline.
// Usage: node --import tsx scripts/search-speed-check.mts
import { bootKit } from './kit.mts';

const k = await bootKit();
const { db, run } = await import('../server/db.ts');
const S = await import('../server/agent/store.ts');

const jobHits = async (who: string, q: string) => ((await k.raw(who, 'GET', `/api/search?q=${encodeURIComponent(q)}`)).body?.hits || []).filter((h: any) => h.kind === 'job');

// 1. A person's own work is found when other people's newer work with the same words comes first (issue 71).
{
  const own = S.insertJob({ user_id: 'u_noura', title: 'Zebrafinch permit review', prompt: 'Review the zebrafinch permit.', origin: 'agent', rung: 'draft' });
  run("UPDATE jobs SET created_at = '2025-01-01T00:00:00Z' WHERE id = ?", own.id);
  const others: string[] = [];
  for (let i = 0; i < 100; i++) others.push(S.insertJob({ user_id: 'u_khalid', title: `Zebrafinch permit review ${i}`, prompt: 'Review it.', origin: 'agent', rung: 'draft' }).id);
  // One of Khalid's waits on Noura's approval: that is a reason for her to see it.
  const asks = others[3];
  S.insertApproval({ job_id: asks, step_id: null, tool: 'record.update', args: {}, preview: 'x', risk: 'low', reason: 'x', assignee: 'user:u_noura', desk_id: null } as any);
  const noura = await jobHits('u_noura', 'zebrafinch');
  k.check('a person finds their own work under 100 newer pieces of work by someone else with the same words', noura.some((h: any) => h.id === own.id), noura.map((h: any) => h.id));
  k.check('…and the work that waits on their approval', noura.some((h: any) => h.id === asks), noura.map((h: any) => h.id));
  k.check('…but none of the other person’s work they have no part in', !noura.some((h: any) => others.includes(h.id) && h.id !== asks), noura.map((h: any) => h.id));
  const admin = await jobHits('u_aisha', 'zebrafinch');
  k.check('an administrator still finds everyone’s work', admin.filter((h: any) => others.includes(h.id)).length >= 5, admin.map((h: any) => h.id));
  k.check('a part of a word finds work by its title, case aside', (await jobHits('u_noura', 'ZEBRAF')).some((h: any) => h.id === own.id));
}

// 2. A year's use: 100 people with 6,000 conversations and 60,000 messages, 30,000 pieces of work, a common word in
// many of them. Searching it costs the person little, because only their own messages and the work they could see are
// read (issue 647).
{
  const words = ['the circular on market stalls', 'licence fee for the bakery', 'the circular about late renewals', 'site plan for the garage', 'civil defence certificate', 'a circular for food trucks'];
  run('BEGIN');
  const th = db.prepare("INSERT INTO threads (id, user_id, title, kind, archived, created_at, updated_at) VALUES (?, ?, ?, 'chat', 0, '2025-03-01T00:00:00Z', '2025-03-01T00:00:00Z')");
  const msg = db.prepare("INSERT INTO messages (id, thread_id, seq, role, content, created_at) VALUES (?, ?, ?, ?, ?, '2025-03-01T00:00:00Z')");
  const job = db.prepare("INSERT INTO jobs (id, user_id, title, prompt, origin, status, rung, created_at) VALUES (?, ?, ?, 'Please look into it.', 'agent', 'done', 'draft', '2025-03-01T00:00:00Z')");
  for (let t = 0; t < 6_000; t++) {
    const id = `th_vol_${t}`;
    th.run(id, `u_vol_${t % 100}`, `Conversation ${t}`);
    for (let m = 0; m < 10; m++) msg.run(`msg_vol_${t}_${m}`, id, m + 1, m % 2 ? 'assistant' : 'user', `Question ${t}.${m} about ${words[(t + m) % words.length]}, and what to send next.`);
  }
  for (let t = 0; t < 60; t++) {
    const id = `th_noura_${t}`;
    th.run(id, 'u_noura', `Noura's conversation ${t}`);
    for (let m = 0; m < 10; m++) msg.run(`msg_noura_${t}_${m}`, id, m + 1, m % 2 ? 'assistant' : 'user', `Note ${t}.${m} on ${words[(t + m) % words.length]}.`);
  }
  for (let i = 0; i < 30_000; i++) job.run(`job_vol_${i}`, `u_vol_${i % 100}`, `Draft ${words[i % words.length]} ${i}`);
  run('COMMIT');
  run('ANALYZE');

  // Seven runs each. The median for the two index reads; for the whole search, which also runs every other search
  // provider, the fastest. The bounds leave room for CI, which runs under coverage on a machine about 2.5 times slower
  // than a Mac (the whole search took 21 ms there against 8.7 ms here, both under c8). Before #1072 these took 28, 34
  // and 36 ms on the Mac, so each bound still fails that code anywhere.
  const timed = async (f: () => Promise<unknown> | unknown) => {
    const ms: number[] = [];
    for (let i = 0; i < 7; i++) {
      const t0 = performance.now();
      await f();
      ms.push(performance.now() - t0);
    }
    return ms.sort((a, b) => a - b);
  };
  const median = async (f: () => Promise<unknown> | unknown) => (await timed(f))[3];
  const fastest = async (f: () => Promise<unknown> | unknown) => (await timed(f))[0];
  const said = S.searchMessages('u_noura', 'circular', { limit: 30, prefix: true });
  k.check('the person’s own conversations with the word are found, and nobody else’s', said.length > 0 && said.every((h) => h.thread_id.startsWith('th_noura_')), said.map((h) => h.thread_id).slice(0, 5));
  const chats = await median(() => S.searchMessages('u_noura', 'circular', { limit: 30, prefix: true }));
  const whole = await fastest(() => k.raw('u_noura', 'GET', '/api/search?q=circular'));
  const { searchWork } = await import('../server/agent/index.ts');
  const { getUserById } = await import('../server/auth.ts');
  const work = await median(() => searchWork(getUserById('u_noura')!, 'circular', 9));
  console.log(`  60,000 messages and 30,000 jobs, a word in a third of them: what was said ${chats.toFixed(1)} ms, work ${work.toFixed(1)} ms, the whole search ${whole.toFixed(1)} ms (median of 7; the whole search, fastest of 7)`);
  k.check('a common word is matched in the person’s own messages in under 12 ms', chats < 12, chats);
  k.check('…and in the work they could see in under 12 ms', work < 12, work);
  k.check('the whole search answers in under 30 ms', whole < 30, whole);
}

k.done('search-speed-check');
