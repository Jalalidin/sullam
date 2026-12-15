// Shared helpers for the check scripts (stage 6B), so a new check does not copy them again: a server on a
// throwaway data folder, signing in as a demo person, calling the API, waiting for a job, a scripted model
// that makes the tool calls a check needs, and the PASS/FAIL lines the runner (run-checks.mts) counts.
//
//   import { bootKit } from './kit.mts';
//   const k = await bootKit({ pack: 'packs/demo-municipal' });
//   k.script('t1', [{ name: 'web_search', arguments: { query: 'x' } }]);
//   const run = await k.chat('u_noura', '[K:t1] look it up');
//   k.check('it searched', run.steps.some((s) => s.tool === 'web_search'));
//   k.done('my-check');
//
// Environment variables must be set before bootKit (it imports the server). Older checks keep their own
// copies until they are next changed.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ENV_KEYS } from '../server/providers/envKeys.ts';

/**
 * Takes out of `env` the provider keys Sullam would connect on its own (ANTHROPIC_API_KEY, GEMINI_API_KEY
 * and the others in server/providers/envKeys.ts), so a check runs as on a computer with none. A real key
 * in the shell would add a cloud model: questions about prices or today get searched before the scripted
 * model starts, a call on Automatic goes to Gemini, and the owner's money is spent. Call it before the
 * server is imported. The check runner does the same for every check it starts.
 */
export function dropProviderKeys(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  for (const k of ENV_KEYS) delete env[k.env];
  return env;
}

export interface KitOptions {
  /** Pack folder, default packs/demo-municipal. */
  pack?: string;
  /** Extra environment variables, set before the server is imported. */
  env?: Record<string, string>;
}

export interface ToolCallStep {
  name: string;
  arguments: any;
}

export interface ChatRun {
  jobId: string;
  threadId: string;
  job: any;
  steps: any[];
  approvals: any[];
  questions: any[];
  citations: any[];
  /** The tool results the model saw, in order. */
  outs: string[];
  detail: any;
}

type Answer = (kind: 'approval' | 'question', item: any) => any;

export async function bootKit(o: KitOptions = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sullam-kit-'));
  dropProviderKeys(); // first, so a check can still set a made-up key of its own in o.env
  process.env.SULLAM_DATA_DIR = dir;
  process.env.SULLAM_PACK_DIR ??= o.pack || 'packs/demo-municipal';
  process.env.SULLAM_DEMO_FAST ??= '1';
  process.env.SULLAM_MAX_JOBS_PER_PERSON ??= '0';
  process.env.SULLAM_VOICE_AUTO_FETCH ??= '0'; // never the real voice download in a check
  for (const [k, v] of Object.entries(o.env || {})) process.env[k] = v;

  const { boot } = await import('../server/boot.ts');
  const app = await boot({ quiet: true });
  const { getAdapter, registerAdapter } = await import('../server/providers/store.ts');
  const { CHECK_HEAD, SUMMARY_HEAD, REVIEW_HEAD } = await import('../server/agent/prompts.ts');

  // ---- PASS / FAIL ----
  let failures = 0;
  const check = (label: string, ok: boolean, extra?: any) => {
    if (!ok) failures++;
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${!ok && extra !== undefined ? '  ' + JSON.stringify(extra).slice(0, 900) : ''}`);
  };
  /** Checks that cannot run here: a SKIP line with the reason, which the runner counts apart from passes (#145). */
  const skip = (label: string, why: string) => console.log(`SKIP  ${label} (${why})`);
  const done = (name: string) => {
    fs.rmSync(dir, { recursive: true, force: true });
    console.log(failures ? `\n${failures} check(s) failed` : `\n${name}: all passed`);
    process.exit(failures ? 1 : 0);
  };

  // ---- the API, as a demo person ----
  const cookies: Record<string, string> = {};
  const login = async (user: string) => {
    if (!cookies[user]) {
      const r = await app.fetch(new Request('http://x/api/auth/demo', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ userId: user }) }));
      cookies[user] = (r.headers.get('set-cookie') || '').split(';')[0];
    }
    return cookies[user];
  };
  /** One request; never throws. `user` null sends no cookie. */
  const raw = async (user: string | null, method: string, p: string, body?: any) => {
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (user) headers.cookie = await login(user);
    const res = await app.fetch(new Request('http://x' + p, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }));
    const type = res.headers.get('content-type') || '';
    const text = type.includes('json') || type.startsWith('text/') ? await res.text() : '';
    let parsed: any = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      /* not JSON */
    }
    return { status: res.status, body: parsed, text, type, headers: res.headers };
  };
  /** One request that must succeed; returns the parsed body. */
  const as = async (user: string, method: string, p: string, body?: any) => {
    const r = await raw(user, method, p, body);
    if (r.status >= 400) throw new Error(`${user} ${method} ${p} → ${r.status} ${r.text.slice(0, 300)}`);
    return r.body;
  };

  /** Polls until `ok` holds (default about 45 s). */
  const until = async <T,>(get: () => Promise<T>, ok: (v: T) => boolean, what: string, tries = 3000, ms = 15): Promise<T> => {
    for (let i = 0; i < tries; i++) {
      const v = await get();
      if (ok(v)) return v;
      await new Promise((r) => setTimeout(r, ms));
    }
    throw new Error(`timed out waiting for ${what}`);
  };

  // ---- a scripted model ----
  // A message containing [K:tag] makes the model call SCRIPTS[tag] one tool per turn, then answer "Done.".
  const real = getAdapter('demo')!;
  const txt = (m: any) => (typeof m?.content === 'string' ? m.content : Array.isArray(m?.content) ? m.content.map((p: any) => p.text || '').join('') : '');
  const scripts: Record<string, ToolCallStep[]> = {};
  const seen: Record<string, string[]> = {};
  /** The last request each tag's job sent to the model (instructions, history, tools). */
  const sent: Record<string, any> = {};
  let callNo = 0;
  // The second check (server/agent/reviewer.ts): a check script answers in its place and reads what it was shown.
  type Reviewer = (shown: string, system: string) => any;
  let reviewerFn: Reviewer | null = null;
  /** Everything the second check was shown, one entry per call, in order. */
  const reviews: string[] = [];
  /**
   * Stands in for the second check: return a verdict object, or a string to send as it is; null for the offline
   * model's own answer. `{ reply, stopReason }` sends that reply and ends it so (`'length'`: cut off at the limit).
   */
  const reviewer = (fn: Reviewer | null) => {
    reviewerFn = fn;
  };
  registerAdapter({
    ...real,
    async *chat(conn, req) {
      const sys = req.messages[0]?.role === 'system' ? txt(req.messages[0]) : '';
      if (sys.startsWith(REVIEW_HEAD)) {
        const shown = txt(req.messages[req.messages.length - 1]);
        reviews.push(shown);
        const v = reviewerFn ? await reviewerFn(shown, sys) : null;
        if (v == null) return yield* real.chat(conn, req);
        const ended = v && typeof v === 'object' && typeof v.stopReason === 'string';
        const reply = ended ? String(v.reply ?? '') : typeof v === 'string' ? v : JSON.stringify(v);
        if (reply) yield { type: 'text' as const, delta: reply };
        yield { type: 'usage', inputTokens: 100, outputTokens: 20 };
        yield { type: 'done', stopReason: ended ? v.stopReason : 'stop' };
        return;
      }
      if (sys.startsWith(CHECK_HEAD) || sys.startsWith(SUMMARY_HEAD)) return yield* real.chat(conn, req);
      const tagOf = (s: string) => s.match(/\[K:(\w+)\]/)?.[1] || '';
      let at = -1;
      for (let i = req.messages.length - 1; i >= 0; i--)
        if (req.messages[i].role === 'user' && tagOf(txt(req.messages[i]))) {
          at = i;
          break;
        }
      const tag = at >= 0 ? tagOf(txt(req.messages[at])) : '';
      if (!tag || !scripts[tag]) return yield* real.chat(conn, req);
      sent[tag] = req;
      const turn = req.messages.slice(at + 1).filter((m: any) => m.role === 'assistant').length;
      seen[tag] = req.messages.slice(at + 1).filter((m: any) => m.role === 'tool').map(txt);
      const next = scripts[tag][turn];
      if (next) yield { type: 'tool_call' as const, call: { id: `k${++callNo}`, name: next.name, arguments: next.arguments } };
      else yield { type: 'text' as const, delta: 'Done.' };
      yield { type: 'usage', inputTokens: 100, outputTokens: 20 };
      yield { type: 'done', stopReason: next ? 'tool_calls' : 'stop' };
    },
  });
  const script = (tag: string, calls: ToolCallStep[]) => {
    scripts[tag] = calls;
  };

  const ended = (d: any) => ['done', 'failed', 'stopped'].includes(d?.job?.status);
  /**
   * Sends a chat message and waits for the job to end, answering each approval and question with
   * `answer` (default: approve). Returns the job's details and the tool results the model saw.
   */
  const chat = async (user: string, prompt: string, answer: Answer = () => ({ decision: 'approve' }), extra: any = {}): Promise<ChatRun> => {
    const c = (await as(user, 'POST', '/api/chat', { prompt, ...extra })) as { jobId: string; threadId: string };
    const handled = new Set<string>();
    let d: any;
    for (;;) {
      d = await until(
        () => as(user, 'GET', `/api/jobs/${c.jobId}`),
        (x: any) => ended(x) || x.approvals.some((a: any) => a.status === 'pending' && !handled.has(a.id)) || x.questions.some((q: any) => q.status === 'pending' && !handled.has(q.id)),
        `the job ${c.jobId}`,
      );
      if (ended(d)) break;
      const ap = d.approvals.find((a: any) => a.status === 'pending' && !handled.has(a.id));
      if (ap) {
        handled.add(ap.id);
        await as(user, 'POST', `/api/approvals/${ap.id}`, answer('approval', ap));
        continue;
      }
      const q = d.questions.find((x: any) => x.status === 'pending' && !handled.has(x.id));
      handled.add(q.id);
      await as(user, 'POST', `/api/questions/${q.id}/answer`, answer('question', q));
    }
    const tag = prompt.match(/\[K:(\w+)\]/)?.[1] || '';
    return { jobId: c.jobId, threadId: c.threadId, job: d.job, steps: d.steps, approvals: d.approvals, questions: d.questions, citations: d.citations || [], outs: seen[tag] || [], detail: d };
  };

  /** The instructions a request carried: the system message's text. */
  // Everything the model was told: the instructions, and the request's own context, which rides with the
  // person's message (stage 6G).
  const instructionsOf = (req: any): string => {
    const sys = req?.messages?.[0]?.role === 'system' ? txt(req.messages[0]) : '';
    const asked = [...(req?.messages || [])].reverse().find((m: any) => m.role === 'user' && /<request-context>/.test(txt(m)));
    return [sys, asked ? txt(asked).slice(txt(asked).indexOf('<request-context>')) : ''].filter(Boolean).join('\n');
  };

  return { app, dir, check, skip, done, login, raw, as, until, script, chat, sent, instructionsOf, reviewer, reviews, failures: () => failures };
}
