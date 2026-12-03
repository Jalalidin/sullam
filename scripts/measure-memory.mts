// Server memory over a long session: runs chats, tasks, live-event streams and page reads in rounds
// against throwaway data, and prints the heap after a forced collection at the end of each round.
// The bar: after the first round (start-up caches filled), the heap grows by less than 5% in all.
// Usage: SULLAM_DEMO_FAST=1 node --expose-gc --import tsx scripts/measure-memory.mts [rounds=6] [chats per round=50]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const gc = (globalThis as any).gc as (() => void) | undefined;
if (!gc) {
  console.error('Run with node --expose-gc');
  process.exit(2);
}
const ROUNDS = Number(process.argv[2] || 6);
const PER = Number(process.argv[3] || 50);

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sullam-memory-'));
process.env.SULLAM_DATA_DIR = dir;
process.env.SULLAM_PACK_DIR ??= 'packs/demo-municipal';
process.env.SULLAM_DEMO_FAST ??= '1';
process.env.SULLAM_MAX_JOBS_PER_PERSON = '0';

const { boot } = await import('../server/boot.ts');
const app = await boot({ quiet: true });
const { startJob } = await import('../server/agent/api.ts');
const { isLive } = await import('../server/agent/harness.ts');

const ME = 'u_noura';
const r0 = await app.fetch(new Request('http://x/api/auth/demo', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ userId: ME }) }));
const cookie = (r0.headers.get('set-cookie') || '').split(';')[0];
const call = async (method: string, p: string, body?: any) => {
  const res = await app.fetch(new Request('http://x' + p, { method, headers: { 'content-type': 'application/json', cookie }, body: body && JSON.stringify(body) }));
  return res.headers.get('content-type')?.includes('json') ? res.json() : res.text();
};

const CHATS = [
  'What are the fees for a new trade licence?',
  'What does the policy say about late renewal fines?',
  'Summarise everything we discussed in three bullet points',
  'Which documents do I need to renew a licence?',
  'Explain the difference between a renewal and an amendment',
];
const TASKS = ['Check TL-2026-0411 and summarise what is still missing', 'Draft a decision for TL-2026-0411'];

// A live-event stream that opens, receives a few events and is closed by the page, as a tab would.
async function stream(topics: string) {
  const ctl = new AbortController();
  const res = await app.fetch(new Request(`http://x/api/events?topics=${topics}`, { headers: { cookie }, signal: ctl.signal }));
  const reader = res.body!.getReader();
  await reader.read();
  ctl.abort();
  await reader.cancel().catch(() => {});
}

async function finish(job: { jobId: string; done: Promise<unknown> }) {
  // A task that stops to ask for approval is stopped, as a person closing it would.
  const until = Date.now() + 20_000;
  while (isLive(job.jobId) && Date.now() < until) {
    const d: any = await call('GET', `/api/jobs/${job.jobId}`);
    if (['waiting', 'done', 'failed', 'stopped'].includes(d.job?.status)) {
      if (d.job.status === 'waiting') await call('POST', `/api/jobs/${job.jobId}/stop`);
      break;
    }
    await new Promise((r) => setTimeout(r, 25));
  }
  await Promise.race([job.done.catch(() => {}), new Promise((r) => setTimeout(r, 5000))]);
  const end: any = await call('GET', `/api/jobs/${job.jobId}`);
  tally[end.job?.status || 'missing'] = (tally[end.job?.status || 'missing'] || 0) + 1;
}
const tally: Record<string, number> = {};

function sample() {
  for (let i = 0; i < 3; i++) gc!();
  const m = process.memoryUsage();
  return { heap: m.heapUsed, ext: m.external + m.arrayBuffers, rss: m.rss, handles: (process as any)._getActiveHandles?.().length ?? 0 };
}

const mb = (n: number) => (n / 1048576).toFixed(1);
const rows: ReturnType<typeof sample>[] = [];
let thread: string | null = null;
const t0 = Date.now();
rows.push(sample());
console.log(`round  chats  tasks   heap MB   external MB   rss MB   handles`);
console.log(`${'start'.padEnd(7)}${'0'.padStart(5)}${'0'.padStart(7)}${mb(rows[0].heap).padStart(10)}${mb(rows[0].ext).padStart(14)}${mb(rows[0].rss).padStart(9)}${String(rows[0].handles).padStart(10)}`);
for (let r = 1; r <= ROUNDS; r++) {
  for (let i = 0; i < PER; i++) {
    // Every fifth chat starts a new conversation; the others continue the last one, so long chats appear too.
    if (i % 5 === 0) thread = null;
    const j = await startJob({ title: 'm', prompt: CHATS[i % CHATS.length], userId: ME, threadId: thread, deskId: 'licensing', origin: 'chat' } as any);
    thread = j.threadId;
    await finish(j);
    if (i % 10 === 0) {
      await stream(`thread:${thread}`);
      await call('GET', '/api/threads?limit=40');
      await call('GET', `/api/threads/${thread}`);
    }
  }
  const tasks = Math.ceil(PER / 6);
  for (let i = 0; i < tasks; i++) {
    const j = await startJob({ title: 't', prompt: TASKS[i % TASKS.length], userId: ME, threadId: null, task: true, deskId: 'licensing', origin: 'chat' } as any);
    await finish(j);
  }
  const s = sample();
  rows.push(s);
  console.log(`${String(r).padEnd(7)}${String(PER * r).padStart(5)}${String(tasks * r).padStart(7)}${mb(s.heap).padStart(10)}${mb(s.ext).padStart(14)}${mb(s.rss).padStart(9)}${String(s.handles).padStart(10)}`);
}
const base = rows[1].heap;
const last = rows[rows.length - 1].heap;
const growth = (last / base - 1) * 100;
console.log(`\nJobs by end state: ${JSON.stringify(tally)}`);
console.log(`\nHeap after round 1: ${mb(base)} MB; after round ${ROUNDS}: ${mb(last)} MB; growth ${growth.toFixed(1)}% (bar: under 5%). ${((Date.now() - t0) / 1000).toFixed(0)} s.`);
fs.rmSync(dir, { recursive: true, force: true });
process.exit(growth < 5 ? 0 : 1);
