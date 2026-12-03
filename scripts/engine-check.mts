// Checks on the agent loop itself, against a throwaway database (no port) and a model that can be
// made to fail: a busy model is tried again, model calls wait in line when the limit is reached, and
// a long conversation keeps its opening message without carrying old source numbers.
// Usage: SULLAM_DEMO_FAST=1 node --import tsx scripts/engine-check.mts
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sullam-engine-'));
process.env.SULLAM_DATA_DIR = dir;
process.env.SULLAM_DEMO_FAST ??= '1';
process.env.SULLAM_PACK_DIR ??= 'packs/demo-municipal';
process.env.SULLAM_MAX_MODEL_CALLS = '1';
process.env.SULLAM_MAX_JOBS_PER_PERSON = '0';
const { boot } = await import('../server/boot.ts');
const app = await boot({ quiet: true });
const { getAdapter, registerAdapter } = await import('../server/providers/store.ts');
const { modelLoad } = await import('../server/agent/harness.ts');
const S = await import('../server/agent/store.ts');
const { CHECK_HEAD, SUMMARY_HEAD } = await import('../server/agent/prompts.ts');

let failures = 0;
function check(label: string, ok: boolean, extra?: any) {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${extra !== undefined ? '  ' + JSON.stringify(extra).slice(0, 300) : ''}`);
}
let cookie = '';
async function as(method: string, p: string, body?: any) {
  if (!cookie) {
    const r = await app.fetch(new Request('http://x/api/auth/demo', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ userId: 'u_noura' }) }));
    cookie = (r.headers.get('set-cookie') || '').split(';')[0];
  }
  const res = await app.fetch(new Request('http://x' + p, { method, headers: { 'content-type': 'application/json', cookie }, body: body === undefined ? undefined : JSON.stringify(body) }));
  const out = await res.json();
  if (res.status >= 400) throw new Error(`${method} ${p} → ${res.status} ${JSON.stringify(out)}`);
  return out as any;
}
async function waitJob(id: string) {
  for (let i = 0; i < 600; i++) {
    const d = await as('GET', `/api/jobs/${id}`);
    if (['done', 'failed', 'stopped'].includes(d.job.status)) return d;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('job did not finish: ' + id);
}

// The sample model, wrapped: it can fail a set number of times first, and it records what it was sent.
const real = getAdapter('demo')!;
let failNext: string[] = [];
let running = 0;
let peak = 0;
let lastMessages: any[] = [];
registerAdapter({
  ...real,
  async *chat(conn, req) {
    // Sullam's own housekeeping calls (the running summary of a long chat) are not the conversation.
    const head = req.messages[0]?.role === 'system' && typeof req.messages[0].content === 'string' ? req.messages[0].content : '';
    if (!head.startsWith(SUMMARY_HEAD) && !head.startsWith(CHECK_HEAD)) lastMessages = req.messages;
    const fail = failNext.shift();
    if (fail) {
      yield { type: 'error', message: fail };
      return;
    }
    running++;
    peak = Math.max(peak, running);
    try {
      await new Promise((r) => setTimeout(r, 30));
      // Helpers (stage 3C): the main work asks two helpers; each helper answers at once.
      const said = (m: any) => (typeof m?.content === 'string' ? m.content : '');
      const lastUser = [...req.messages].reverse().find((m: any) => m.role === 'user');
      if (/\[H:part\]/.test(said(lastUser))) {
        yield { type: 'text', delta: 'Part found.' };
        yield { type: 'done', stopReason: 'stop' };
        return;
      }
      if (/\[H:wide\]/.test(said(lastUser))) {
        const n = req.messages.filter((m: any) => m.role === 'assistant').length;
        if (n === 0) yield { type: 'tool_call', call: { id: 'h1', name: 'ask_helpers', arguments: { tasks: [{ title: 'First part', task: '[H:part] Find the first part.' }, { title: 'Second part', task: '[H:part] Find the second part.' }] } } };
        else yield { type: 'text', delta: 'Both parts are done.' };
        yield { type: 'done', stopReason: n === 0 ? 'tool_calls' : 'stop' };
        return;
      }
      yield* real.chat(conn, req);
    } finally {
      running--;
    }
  },
});

const Q = 'What is the renewal fee for a restaurant licence?';

// 1. A busy model is tried again, and the job says so.
failNext = ['Model: The provider is overloaded or unavailable (HTTP 503).'];
const a = await as('POST', '/api/chat', { prompt: Q });
const ja = await waitJob(a.jobId);
check('a busy model is tried again and the job finishes', ja.job.status === 'done', ja.job.error);
check('the retry shows as a step', ja.steps.some((s: any) => s.verb === 'retry'), ja.steps.map((s: any) => s.verb));

// 2. A failure that will not pass on its own is reported at once.
failNext = ['Model: The provider rejected the key or token (HTTP 401).'];
const b = await as('POST', '/api/chat', { prompt: Q });
const jb = await waitJob(b.jobId);
check('a rejected key is not retried', jb.job.status === 'failed' && !jb.steps.some((s: any) => s.verb === 'retry') && /401/.test(jb.job.error || ''), jb.job.error);

// 3. A model that stays busy fails after two more tries, with the reason.
failNext = Array(3).fill('Model: Rate limit or quota reached (HTTP 429).');
const c = await as('POST', '/api/chat', { prompt: Q });
const jc = await waitJob(c.jobId);
check('a model that stays busy fails after two retries', jc.job.status === 'failed' && jc.steps.filter((s: any) => s.verb === 'retry').length === 2 && failNext.length === 0, jc.job.error);

// 4. With a limit of one, model calls take turns; every job still finishes and the line empties.
peak = 0;
const many = await Promise.all([1, 2, 3, 4].map((i) => as('POST', '/api/chat', { prompt: `${Q} (${i})` })));
const done = await Promise.all(many.map((m) => waitJob(m.jobId)));
check('four jobs at once all finish', done.every((d) => d.job.status === 'done'), done.map((d) => d.job.status));
check('never more than one model call at a time', peak === 1, { peak });
check('no slot is left taken', modelLoad().running === 0 && modelLoad().queued === 0, modelLoad());

// 5. Stopping a job that is waiting in line frees its place.
failNext = [];
const hold = await as('POST', '/api/chat', { prompt: `${Q} (hold)` });
const queued = await as('POST', '/api/chat', { prompt: `${Q} (queued)` });
await as('POST', `/api/jobs/${queued.jobId}/stop`).catch(() => null);
const [jh, jq] = await Promise.all([waitJob(hold.jobId), waitJob(queued.jobId)]);
check('a stopped job leaves the line cleanly', jh.job.status === 'done' && ['stopped', 'done'].includes(jq.job.status) && modelLoad().running === 0 && modelLoad().queued === 0, { held: jh.job.status, stopped: jq.job.status, ...modelLoad() });

// 6. A long conversation: the latest 16 messages, the opening message, and no old source numbers.
const t = await as('POST', '/api/chat', { prompt: 'OPENING: we are planning the Al Reem food truck licence.' });
await waitJob(t.jobId);
for (let i = 0; i < 20; i++) S.addMessage({ threadId: t.threadId, role: i % 2 ? 'assistant' : 'user', content: i % 2 ? `Answer ${i} with a source [${i}][${i + 1}].` : `Follow-up ${i}` });
const last = await as('POST', '/api/chat', { prompt: 'And the renewal fee?', threadId: t.threadId });
await waitJob(last.jobId);
const sent = lastMessages.filter((m) => m.role !== 'system' && m.role !== 'tool').map((m) => (typeof m.content === 'string' ? m.content : ''));
const earlier = sent.slice(0, sent.findIndex((x) => x.includes('And the renewal fee?')));
check('the opening message is kept in a long conversation', /began with the message below/.test(earlier[0] || '') && /OPENING/.test(earlier[0] || ''), earlier[0]);
check('at most 16 earlier messages follow it', earlier.length === 17 && earlier.some((x) => x.includes('Follow-up 18')) && !earlier.some((x) => x === 'Follow-up 2'), earlier.length);
check('earlier answers carry no source numbers', !earlier.some((x) => /\[\d+\]/.test(x)) && earlier.some((x) => /^Answer \d+ with a source\.$/.test(x)), earlier.filter((x) => x.startsWith('Answer')).slice(0, 2));

// 7. Helpers with a limit of one model call at a time: the main work holds no slot while its helpers
// work, so they take turns and everything finishes.
peak = 0;
const w = await as('POST', '/api/chat', { prompt: '[H:wide] Look into both parts.' });
const jw = await waitJob(w.jobId);
const hs = S.listHelpers(w.jobId);
check('with one model call at a time, work that asks helpers finishes', jw.job.status === 'done' && hs.length === 2 && hs.every((h) => h.status === 'done'), { status: jw.job.status, helpers: hs.map((h) => h.status), error: jw.job.error });
check('its helpers took turns: never more than one model call at a time', peak === 1, { peak });
check('no slot is left taken after the helpers', modelLoad().running === 0 && modelLoad().queued === 0, modelLoad());

console.log(failures ? `\n${failures} engine check(s) failed` : '\nAll engine checks passed');
fs.rmSync(dir, { recursive: true, force: true });
process.exit(failures ? 1 : 0);
