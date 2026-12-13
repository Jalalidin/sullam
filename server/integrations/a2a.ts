// Sullam as an A2A agent: the public agent card at /.well-known/agent-card.json and the
// JSON-RPC endpoint at POST /a2a. Another organisation's agent sends a message; Sullam runs it as
// a job for the person who owns the API token, at the exposure rung, and answers with a Task.
// Speaks A2A 1.0 (SendMessage, GetTask, TASK_STATE_*) and the older 0.3 names (message/send).
import { Hono, type Context } from 'hono';
import crypto from 'node:crypto';
import type { AppEnv } from '../auth.ts';
import { APP_VERSION } from '../config.ts';
import { RUNG_LABEL } from '../policy.ts';
import { record } from '../ledger.ts';
import { getPolicy, tokenAuth, type TokenAuth } from './store.ts';
import { PROMPT_LIMIT, handOff, HandoffError, internalError, isFinal, originOk, ownJob, packDesks, publicBase, tenantName, tokenJobs, type JobView } from './common.ts';

export const A2A_VERSION = '1.0';
const WAIT_MS = 25_000;

export function agentCard() {
  const base = publicBase();
  const rung = RUNG_LABEL[getPolicy().rung].en;
  const desks = packDesks();
  const skills = [
    {
      id: 'start_job',
      name: 'Ask Sullam',
      description: `Hand a task to ${tenantName()}'s Sullam agent. It answers from the organisation's own sources, with citations, at the ${rung} rung; anything that changes records waits for a person. Send up to ${PROMPT_LIMIT.toLocaleString('en')} characters of text, with JSON data parts if needed; files are not accepted, and a longer request is refused, not cut.`,
      tags: ['general', 'research', 'drafting'],
      examples: desks.flatMap((d) => (d.starters || []).slice(0, 1).flatMap((s) => [s.en, s.ar].filter(Boolean) as string[])).slice(0, 4),
      inputModes: ['text/plain', 'application/json'],
      outputModes: ['text/plain'],
    },
    ...desks.map((d) => ({
      id: `desk:${d.id}`,
      name: d.name.en,
      description: d.description?.en || `Work at the ${d.name.en} desk.`,
      tags: ['desk', d.id, ...(d.module ? [d.module] : [])],
      examples: (d.starters || []).slice(0, 3).flatMap((s) => [s.en, s.ar].filter(Boolean) as string[]),
      inputModes: ['text/plain', 'application/json'],
      outputModes: ['text/plain'],
    })),
  ];
  const securityDescription = 'A Sullam API token with the a2a scope, issued by an administrator (Settings → API tokens). Work runs as the token owner.';
  return {
    name: `${tenantName()} Sullam`,
    description: `The agent work platform of ${tenantName()}. Answers from the organisation's own library and records, with citations. Risky actions wait for a person to approve inside Sullam.`,
    version: APP_VERSION,
    provider: { organization: tenantName(), url: base },
    supportedInterfaces: [{ url: `${base}/a2a`, protocolBinding: 'JSONRPC', protocolVersion: A2A_VERSION }],
    capabilities: { streaming: false, pushNotifications: false },
    securitySchemes: { sullamToken: { httpAuthSecurityScheme: { scheme: 'Bearer', bearerFormat: 'sk_sullam_…', description: securityDescription } } },
    securityRequirements: [{ schemes: { sullamToken: { list: [] } } }],
    defaultInputModes: ['text/plain', 'application/json'],
    defaultOutputModes: ['text/plain'],
    skills,
    // A2A 0.3 clients read these.
    protocolVersion: '0.3.0',
    url: `${base}/a2a`,
    preferredTransport: 'JSONRPC',
  };
}

// ---- tasks ---------------------------------------------------------------------------

type Dialect = 'v1' | 'v0';

const STATE: Record<string, [string, string]> = {
  done: ['TASK_STATE_COMPLETED', 'completed'],
  failed: ['TASK_STATE_FAILED', 'failed'],
  stopped: ['TASK_STATE_CANCELED', 'canceled'],
  queued: ['TASK_STATE_SUBMITTED', 'submitted'],
  // A person inside Sullam must act (approve or answer); the calling agent cannot supply that input itself,
  // so it can stop polling and tell its user to open Sullam.
  waiting: ['TASK_STATE_INPUT_REQUIRED', 'input-required'],
};
const stateOf = (status: string, d: Dialect) => (STATE[status] || ['TASK_STATE_WORKING', 'working'])[d === 'v1' ? 0 : 1];

const textPart = (text: string, d: Dialect) => (d === 'v1' ? { text } : { kind: 'text', text });

function agentMessage(text: string, v: JobView, d: Dialect) {
  const m = { messageId: crypto.randomUUID(), role: d === 'v1' ? 'ROLE_AGENT' : 'agent', parts: [textPart(text, d)], taskId: v.id, contextId: v.threadId || v.id };
  return d === 'v1' ? m : { kind: 'message', ...m };
}

function statusNote(v: JobView): string | null {
  if (v.status === 'done' && v.withheld) return `Finished. The answer is classified ${v.dataClass}, above what Sullam shares with outside agents. Open it in Sullam: ${v.link}`;
  if (v.status === 'failed') return `The job failed${v.error ? `: ${v.error}` : '.'} ${v.link}`;
  if (v.status === 'stopped') return `Stopped in Sullam. ${v.link}`;
  if (v.status === 'waiting') return `Waiting for a person in Sullam to approve or answer. Check again later, or open ${v.link}`;
  if (v.status !== 'done') return `Working in Sullam. ${v.link}`;
  return null;
}

function toTask(v: JobView, d: Dialect) {
  const note = statusNote(v);
  const answer = v.status === 'done' && !v.withheld && v.answer ? v.answer : null;
  const task = {
    id: v.id,
    contextId: v.threadId || v.id,
    status: { state: stateOf(v.status, d), timestamp: v.endedAt || new Date().toISOString(), ...(note ? { message: agentMessage(note, v, d) } : {}) },
    artifacts: answer ? [{ artifactId: `${v.id}-answer`, name: 'answer', parts: [textPart(answer, d)] }] : [],
    metadata: { link: v.link, dataClass: v.dataClass, withheld: v.withheld },
  };
  return d === 'v1' ? task : { kind: 'task', ...task };
}

// ---- JSON-RPC ------------------------------------------------------------------------

class A2aError extends Error {
  constructor(
    public code: number,
    message: string,
    public data?: Record<string, unknown>,
  ) {
    super(message);
  }
}

const rpcErr = (id: any, code: number, message: string, data?: Record<string, unknown>) => ({ jsonrpc: '2.0' as const, id: id ?? null, error: { code, message, ...(data ? { data } : {}) } });

/** The media types Sullam reads in a part: text, and JSON data. */
const READS = /^(?:text\/plain|text\/markdown|application\/json|application\/[\w.+-]+\+json)\s*(?:;|$)/i;

/**
 * Text from the message parts (1.0: {text}, 0.3: {kind:'text', text}); data parts as JSON, whole. A part Sullam
 * cannot read (a file, as bytes or an address, or another media type) is refused naming it (#821), never dropped.
 */
function messageText(message: any): string {
  const parts = Array.isArray(message?.parts) ? message.parts : [];
  const out: string[] = [];
  parts.forEach((p: any, i: number) => {
    const type = String(p?.mediaType ?? p?.mimeType ?? p?.metadata?.mimeType ?? p?.file?.mimeType ?? p?.file?.mediaType ?? '').trim().slice(0, 100);
    const file = p?.kind === 'file' || p?.file !== undefined || p?.raw !== undefined || p?.url !== undefined;
    if (file || (type && !READS.test(type)))
      throw new A2aError(-32005, `Part ${i + 1} is ${file ? 'a file' : 'content'}${type ? ` of type ${type}` : ''}. Sullam reads text and JSON data parts only, so nothing was started: send its content as text.`, {
        part: i + 1,
        mediaType: type || null,
      });
    if (typeof p?.text === 'string') out.push(p.text);
    else if (p?.data !== undefined) out.push('```json\n' + JSON.stringify(p.data, null, 2) + '\n```');
  });
  return out.join('\n\n').trim();
}

async function sendMessage(auth: TokenAuth, params: any, d: Dialect) {
  const message = params?.message;
  const text = messageText(message);
  if (!text) throw new A2aError(-32602, 'The message has no text part. Sullam accepts text/plain.');
  const cfg = params?.configuration || {};
  const immediate = cfg.returnImmediately === true || cfg.blocking === false;
  // A skill id of desk:<id> in metadata picks the desk; otherwise Sullam picks.
  const skill = String(params?.metadata?.skillId || message?.metadata?.skillId || '');
  const deskId = skill.startsWith('desk:') ? skill.slice(5) : null;
  // A follow-up naming a task: only this token's own, and it never starts new work. A finished task is
  // continued by a new message in its conversation; one still going is checked with GetTask.
  if (message?.taskId != null) {
    const t = ownJob(String(message.taskId), auth.user, auth.token.id);
    if (!t) throw new A2aError(-32001, 'Task not found.');
    const ctx = t.threadId || t.id;
    if (message.contextId && String(message.contextId) !== ctx) throw new A2aError(-32602, `Task ${t.id} belongs to contextId "${ctx}", not "${String(message.contextId).slice(0, 80)}".`);
    if (!isFinal(t.status)) throw new A2aError(-32004, `Task ${t.id} is still in progress in Sullam. Check it with GetTask, or open ${t.link}`);
    throw new A2aError(-32004, `Task ${t.id} has finished and cannot take more input. Send a new message with contextId "${ctx}" and no taskId to carry on the conversation.`);
  }
  let r;
  try {
    r = await handOff({
      user: auth.user,
      prompt: text,
      deskId,
      threadId: message?.contextId || null,
      origin: 'a2a',
      tokenName: auth.token.name,
      tokenId: auth.token.id,
      waitMs: immediate ? 0 : WAIT_MS,
      requestKey: message?.messageId,
      requestKeyName: 'messageId',
    });
  } catch (e) {
    if (e instanceof HandoffError) throw new A2aError(-32602, e.message, e.data);
    throw e;
  }
  record({
    actor: auth.user.id,
    actorType: 'agent',
    action: 'integrations.a2a.message',
    subject: r.jobId,
    jobId: r.jobId,
    summary: r.repeat
      ? `Outside agent (token "${auth.token.name}") sent the same message again (messageId ${r.requestKey}); no new work was started.`
      : `Outside agent (token "${auth.token.name}") sent Sullam a task as ${auth.user.name}.`,
    data: { via: 'a2a', token: auth.token.name, tokenId: auth.token.id, deskId, dialect: d, ...(r.requestKey ? { messageId: r.requestKey } : {}), ...(r.repeat ? { repeatOf: r.jobId } : {}) },
  });
  const v = ownJob(r.jobId, auth.user, auth.token.id);
  if (!v) throw new A2aError(-32603, 'The job started but could not be read back.');
  const task = toTask(v, d);
  return d === 'v1' ? { task } : task;
}

function taskId(params: any) {
  const raw = String(params?.id || params?.name || '');
  return raw.startsWith('tasks/') ? raw.slice(6) : raw;
}

export function a2aRoutes() {
  const r = new Hono<AppEnv>();
  r.post('/', async (c) => {
    const policy = getPolicy();
    if (!policy.enabled || !policy.a2a) return c.json(rpcErr(null, -32004, 'A2A is switched off in Sullam.'), 403);
    if (!originOk(c.req.header('origin'), c.req.url)) return c.json(rpcErr(null, -32600, 'This origin may not call Sullam.'), 403);
    // Its own scope only (#203): a token made for MCP does not hand work in over A2A.
    const auth = tokenAuth(c.req.header('authorization'), 'a2a');
    if (!auth) {
      c.header('WWW-Authenticate', 'Bearer realm="sullam", error="invalid_token"');
      return c.json(rpcErr(null, -32600, 'Use a Sullam API token with the a2a scope (Authorization: Bearer sk_sullam_…).'), 401);
    }
    let msg: any;
    try {
      msg = JSON.parse(await c.req.text());
    } catch {
      return c.json(rpcErr(null, -32700, 'Parse error: the body is not JSON.'));
    }
    if (!msg || typeof msg !== 'object' || Array.isArray(msg) || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
      return c.json(rpcErr(msg?.id, -32600, 'Invalid request: expected one JSON-RPC 2.0 request.'));
    }
    const { id, method, params } = msg;
    const d: Dialect = /^[A-Z]/.test(method) || /^1\./.test(c.req.header('a2a-version') || '') ? 'v1' : 'v0';
    if (d === 'v1') c.header('A2A-Version', A2A_VERSION);
    try {
      let result: any;
      switch (method) {
        case 'SendMessage':
        case 'message/send':
          result = await sendMessage(auth, params, d);
          break;
        case 'GetTask':
        case 'tasks/get': {
          const v = ownJob(taskId(params), auth.user, auth.token.id);
          if (!v) throw new A2aError(-32001, 'Task not found.');
          result = toTask(v, d);
          break;
        }
        case 'ListTasks':
        case 'tasks/list': {
          // The token's own tasks, newest first, to find one again (pageSize 1 to 100, 50 when not given).
          const n = params?.pageSize == null ? 50 : Number(params.pageSize);
          if (!Number.isInteger(n) || n < 1 || n > 100) throw new A2aError(-32602, 'pageSize must be a whole number from 1 to 100.');
          let page;
          try {
            page = tokenJobs(auth.user, auth.token.id, 'a2a', { contextId: params?.contextId ? String(params.contextId) : null, state: params?.status ? String(params.status) : null, size: n, after: params?.pageToken ? String(params.pageToken) : null });
          } catch (e) {
            if (e instanceof HandoffError) throw new A2aError(-32602, e.message, e.data);
            throw e;
          }
          const full = params?.includeArtifacts === true;
          result = { tasks: page.jobs.map((v) => (full ? toTask(v, d) : { ...toTask(v, d), artifacts: [] })), nextPageToken: page.next, pageSize: n, totalSize: page.total };
          break;
        }
        case 'CancelTask':
        case 'tasks/cancel': {
          const v = ownJob(taskId(params), auth.user, auth.token.id);
          if (!v) throw new A2aError(-32001, 'Task not found.');
          throw new A2aError(-32002, `Outside agents cannot stop Sullam jobs. A person can stop it in Sullam: ${v.link}`);
        }
        case 'SendStreamingMessage':
        case 'message/stream':
        case 'SubscribeToTask':
        case 'tasks/resubscribe':
          throw new A2aError(-32004, 'Streaming is not supported. Use SendMessage, then GetTask.');
        default:
          if (/push/i.test(method)) throw new A2aError(-32003, 'Push notifications are not supported.');
          return c.json(rpcErr(id, -32601, `Method not found: ${method}`));
      }
      return c.json({ jsonrpc: '2.0', id, result });
    } catch (e) {
      if (e instanceof A2aError) return c.json(rpcErr(id, e.code, e.message, e.data));
      return c.json(rpcErr(id, -32603, internalError(e, `a2a ${String(method).slice(0, 40)}`)));
    }
  });
  return r;
}

/** GET /.well-known/agent-card.json. Public, like any A2A card; switched off together with A2A. */
export function cardHandler(c: Context) {
  const policy = getPolicy();
  if (!policy.enabled || !policy.a2a) return c.json({ error: 'A2A is switched off on this installation.' }, 404);
  c.header('Cache-Control', 'public, max-age=300');
  return c.json(agentCard());
}
