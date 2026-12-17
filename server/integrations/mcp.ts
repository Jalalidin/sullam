// Sullam as an MCP server: POST /mcp (Streamable HTTP, JSON responses, no sessions).
// Outside agents (a person's IDE, another assistant) reach Sullam's tools as the person who
// owns the API token, at the exposure rung the admin chose. Policy runs here exactly as it does
// inside the harness: reading is allowed, anything risky comes back as "needs approval in Sullam".
import { Hono, type Context } from 'hono';
import type { AppEnv } from '../auth.ts';
import { classRank, APP_VERSION, type DataClass } from '../config.ts';
import { findInOtherText, sensitiveSettings } from '../sensitive.ts';
import { decide, RUNG_LABEL, stopAllows, type Decision, type Risk, type User } from '../policy.ts';
import { getTool, listTools, previewEn, type Citation, type ToolDef, type ToolResult } from '../agent/tools.ts';
import { record } from '../ledger.ts';
import { getPolicy, tokenAuth, type ExposurePolicy, type TokenAuth } from './store.ts';
import { PROMPT_LIMIT, emergencyOn, handOff, HandoffError, insideFailure, internalError, isFinal, originOk, ownJob, packDesks, publicBase, tenantName, type JobView } from './common.ts';

/** Newest first. 2026-07-28 is stateless (version in every request); 2025-11-25 uses initialize. */
export const MCP_VERSIONS = ['2026-07-28', '2025-11-25'] as const;
const STATELESS = '2026-07-28';
const LEGACY = '2025-11-25';
const META_VERSION = 'io.modelcontextprotocol/protocolVersion';
const SERVER_INFO = { name: 'sullam', title: 'Sullam', version: APP_VERSION };
/** Harness-internal tools that make no sense outside a Sullam conversation. */
// The plan and questions belong to a conversation; a person's memory is theirs, not an outside agent's.
const HIDDEN = new Set(['update_plan', 'ask_person', 'remember', 'recall_memory', 'forget_memory']);
const TOOL_TIMEOUT_MS = 60_000;
const MAX_DATA_BYTES = 50_000;

export interface ExposedTool {
  name: string;
  title: string;
  description: string;
  inputSchema: any;
  annotations: { title: string; readOnlyHint: boolean; destructiveHint: boolean; openWorldHint: boolean; idempotentHint?: boolean };
  risk: Risk | 'handoff';
  decision: Decision;
  reason: string;
  builtin: boolean;
}

const objectSchema = (s: any) => (s && typeof s === 'object' && s.type === 'object' ? s : { type: 'object', properties: {}, ...(s && typeof s === 'object' ? s : {}) });

function builtins(policy: ExposurePolicy): ExposedTool[] {
  const desks = packDesks();
  const rung = RUNG_LABEL[policy.rung].en;
  const out: ExposedTool[] = [];
  if (!emergencyOn()) {
    out.push({
      name: 'start_job',
      title: 'Hand a task to Sullam',
      description:
        `Give a whole task to Sullam's agent for ${tenantName()}. It works with the organisation's own sources and tools, at the ${rung} rung: ` +
        'anything that changes records or reaches outside waits for a person to approve inside Sullam. ' +
        'Waits up to wait_seconds for the answer, then returns the job id and a link; use job_status to check later. ' +
        `The prompt may be up to ${PROMPT_LIMIT.toLocaleString('en')} characters; a longer one is refused, not cut.`,
      inputSchema: {
        type: 'object',
        properties: {
          prompt: { type: 'string', maxLength: PROMPT_LIMIT, description: 'What you need, in plain words (English or Arabic).' },
          title: { type: 'string', description: 'Optional short title shown in Sullam.' },
          ...(desks.length
            ? { desk: { type: 'string', enum: desks.map((d) => d.id), description: 'Optional desk to work at: ' + desks.map((d) => `${d.id} (${d.name.en})`).join(', ') + '.' } }
            : {}),
          wait_seconds: { type: 'integer', minimum: 0, maximum: 50, description: 'How long to wait for the answer (default 20). 0 returns at once with the job id.' },
          request_id: {
            type: 'string',
            maxLength: 200,
            description: 'Optional id of your choosing for this request. Sending the same request_id again within 24 hours returns the job it started instead of starting another; with other words it is refused.',
          },
        },
        required: ['prompt'],
      },
      annotations: { title: 'Hand a task to Sullam', readOnlyHint: false, destructiveHint: false, openWorldHint: false, idempotentHint: false },
      risk: 'handoff',
      decision: 'allow',
      reason: `Starts a job at the ${rung} rung; risky steps wait for a person in Sullam.`,
      builtin: true,
    });
  }
  out.push({
    name: 'job_status',
    title: 'Check a Sullam job',
    description: 'Status and answer of a job you started with start_job. Only your own jobs are visible.',
    inputSchema: { type: 'object', properties: { job_id: { type: 'string', description: 'The job id start_job returned.' } }, required: ['job_id'] },
    annotations: { title: 'Check a Sullam job', readOnlyHint: true, destructiveHint: false, openWorldHint: false, idempotentHint: true },
    risk: 'read',
    decision: 'allow',
    reason: 'Reading is allowed at every rung.',
    builtin: true,
  });
  return out;
}

// The person's own apps on this Mac (calendar, notes, mail) are never offered to an outside agent.
const isExposable = (t: ToolDef | undefined): t is ToolDef => !!t && t.source !== 'mcp' && t.source !== 'agent' && t.source !== 'personal' && !HIDDEN.has(t.name);

/**
 * Policy for a call that comes straight from an outside agent. As inside the harness, except that a tool
 * which saves or starts something inside Sullam (risk 'own': a reminder, a file, work for one of the
 * person's agents) is never run from here at any rung: nobody is in a conversation to see it, and the
 * request's words are the outside agent's. It goes through start_job, where a person can see and approve it.
 */
function decideOutside(t: ToolDef, policy: ExposurePolicy) {
  const d = decide({ risk: t.risk, rung: policy.rung, alwaysApprove: t.alwaysApprove, duringStop: stopAllows(t) });
  return t.risk === 'own' && d.decision === 'allow' ? { decision: 'approve' as const, reason: 'This saves or starts something in Sullam, so a person approves it inside Sullam.' } : d;
}

/** The tools an outside agent sees for this person. Denied tools are left out entirely. */
export function exposedTools(_user: User, policy: ExposurePolicy = getPolicy()): ExposedTool[] {
  const registry: ExposedTool[] = [];
  for (const t of listTools(isExposable).sort((a, b) => a.name.localeCompare(b.name))) {
    const d = decideOutside(t, policy);
    if (d.decision === 'deny') continue;
    registry.push({
      name: t.name,
      title: t.title.en,
      description: (d.decision === 'approve' ? '[Needs approval in Sullam] ' : '') + t.description,
      inputSchema: objectSchema(t.parameters),
      annotations: {
        title: t.title.en,
        readOnlyHint: t.risk === 'read',
        destructiveHint: t.risk === 'write' || t.risk === 'external',
        openWorldHint: t.risk === 'external',
      },
      risk: t.risk,
      decision: d.decision,
      reason: d.reason,
      builtin: false,
    });
  }
  return [...builtins(policy), ...registry];
}

const wireTool = (t: ExposedTool) => ({ name: t.name, title: t.title, description: t.description, inputSchema: t.inputSchema, annotations: t.annotations });

// ---- tools/call -------------------------------------------------------------------

class RpcError extends Error {
  constructor(
    public code: number,
    message: string,
    public data?: any,
  ) {
    super(message);
  }
}

interface CallResult {
  content: { type: 'text'; text: string }[];
  structuredContent?: any;
  isError: boolean;
}

const textResult = (text: string, isError = false, structured?: any): CallResult => ({
  content: [{ type: 'text', text }],
  ...(structured ? { structuredContent: structured } : {}),
  isError,
});

/** In-app links ("#/library/doc/…") become absolute so the outside agent can show them. */
const absolute = (url?: string) => (!url ? undefined : /^https?:\/\//i.test(url) ? url : `${publicBase()}/${url.replace(/^\/+/, '')}`);

function jobText(v: JobView): string {
  if (v.status === 'done') {
    if (v.withheld) return `Finished. The answer is classified ${v.dataClass}, above what Sullam shares with outside agents. Open it in Sullam: ${v.link}`;
    return `${v.answer || '(The job finished without a written answer.)'}\n\nOpen in Sullam: ${v.link}`;
  }
  if (v.status === 'failed') return `The job failed${v.error ? `: ${v.error}` : '.'} Details in Sullam: ${v.link}`;
  if (v.status === 'stopped') return `The job was stopped in Sullam. ${v.link}`;
  if (v.status === 'waiting') return `Job ${v.id} is waiting for a person in Sullam (an approval or a question). Check again with job_status, or open ${v.link}`;
  return `Job ${v.id} is still ${v.status}. It continues in Sullam; check again with job_status, or open ${v.link}`;
}

const jobData = (v: JobView) => ({ jobId: v.id, threadId: v.threadId, status: v.status, final: isFinal(v.status), dataClass: v.dataClass, withheld: v.withheld, answer: v.answer, link: v.link });

/** Who made a call, as the Ledger says it: the outside agent and the token it used. */
const agentOf = (auth: TokenAuth) => `Outside agent (token "${auth.token.name}")`;

function audit(auth: TokenAuth, tool: string, decision: string, summary: string, extra: any = {}) {
  record({
    actor: auth.user.id,
    actorType: 'agent',
    action: 'integrations.mcp.call',
    subject: tool,
    jobId: extra.jobId || null,
    summary,
    data: { via: 'mcp', token: auth.token.name, tokenId: auth.token.id, tool, decision, ...extra },
  });
}

function withTimeout<T>(p: Promise<T>, ms: number, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`The tool took longer than ${ms / 1000}s.`)), ms);
    timer.unref?.();
    signal.addEventListener('abort', () => reject(new Error('The request was cancelled.')), { once: true });
    p.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

async function callTool(auth: TokenAuth, name: string, args: any, policy: ExposurePolicy, signal: AbortSignal): Promise<CallResult> {
  const user = auth.user;
  if (args != null && (typeof args !== 'object' || Array.isArray(args))) throw new RpcError(-32602, 'arguments must be an object.');
  args = args || {};

  if (name === 'start_job') {
    if (emergencyOn()) return textResult('Emergency stop is on in Sullam. No new agent work can start.', true);
    const wait = Math.min(50, Math.max(0, Number.isFinite(Number(args.wait_seconds)) ? Number(args.wait_seconds) : 20));
    try {
      const r = await handOff({
        user,
        prompt: String(args.prompt ?? ''),
        title: typeof args.title === 'string' ? args.title : undefined,
        deskId: args.desk || null,
        origin: 'mcp',
        tokenName: auth.token.name,
        tokenId: auth.token.id,
        waitMs: wait * 1000,
        requestKey: args.request_id,
        requestKeyName: 'request_id',
      });
      const v = ownJob(r.jobId, user, auth.token.id);
      if (r.repeat) audit(auth, name, 'allow', `${agentOf(auth)} sent the same request again (request_id ${r.requestKey}); no new work was started.`, { jobId: r.jobId, repeatOf: r.jobId });
      else audit(auth, name, 'allow', `${agentOf(auth)} handed a task to Sullam as ${user.name}.`, { jobId: r.jobId });
      const again = r.repeat ? 'This request was already sent with this request_id; this is the job it started. ' : '';
      if (!v) return textResult(`${again}Started job ${r.jobId}. Open in Sullam: ${r.link}`, false, { jobId: r.jobId, threadId: r.threadId, status: r.status, link: r.link });
      return textResult(`${again}${jobText(v)}`, v.status === 'failed', jobData(v));
    } catch (e) {
      if (e instanceof HandoffError) return textResult(e.message, true);
      throw e;
    }
  }

  if (name === 'job_status') {
    const v = ownJob(String(args.job_id ?? ''), user, auth.token.id);
    if (!v) return textResult(`No job "${args.job_id ?? ''}" that you started.`, true);
    return textResult(jobText(v), v.status === 'failed', jobData(v));
  }

  const t = getTool(name);
  if (!isExposable(t)) throw new RpcError(-32602, `Unknown tool: ${name}`);

  let touched: DataClass = 'public';
  const cites: Citation[] = [];
  const ctx = {
    user,
    deskId: null,
    jobId: null,
    threadId: null,
    touchClass: (c: DataClass) => {
      if (classRank(c) > classRank(touched)) touched = c;
    },
    cite: (c: Citation) => cites.push(c),
    signal,
  };

  let blocked: string | null = null;
  try {
    blocked = t.guard?.(args, ctx) || null;
  } catch (e) {
    blocked = (e as Error).message;
  }
  if (blocked) {
    audit(auth, name, 'deny', `${agentOf(auth)} was not allowed to use ${t.title.en}: ${blocked}`);
    return textResult(`Not allowed: ${blocked}`, true);
  }

  const d = decideOutside(t, policy);
  if (d.decision !== 'allow') {
    let preview = '';
    try {
      preview = previewEn(t.preview?.(args, ctx));
    } catch {
      /* cosmetic */
    }
    audit(auth, name, d.decision, `${agentOf(auth)} asked to ${preview ? preview.replace(/\.$/, '').toLowerCase() : `use ${t.title.en}`}; ${d.decision === 'approve' ? 'not run, because a person approves it inside Sullam' : 'denied'}.`, { reason: d.reason });
    if (d.decision === 'deny') return textResult(`Not allowed: ${d.reason}`, true, { decision: 'deny', reason: d.reason });
    return textResult(
      `Needs approval in Sullam; nothing was done. ${d.reason} Use start_job to hand this task to Sullam, where a person can approve it.`,
      true,
      { decision: 'approve', reason: d.reason, preview: preview || null },
    );
  }

  const ctl = AbortSignal.any([signal, AbortSignal.timeout(TOOL_TIMEOUT_MS)]);
  let res: ToolResult;
  try {
    res = await withTimeout(t.handler(args, { ...ctx, signal: ctl }), TOOL_TIMEOUT_MS, signal);
  } catch (e) {
    res = { content: `The tool failed: ${insideFailure(e) ? internalError(e, `mcp tool ${name}`) : (e as Error).message}`, isError: true };
  }

  // Personal data in the result (an ID number in an email) makes it the class it would raise a conversation to (issue 73).
  const sens = sensitiveSettings();
  if (res.content && classRank(touched) < classRank(sens.raiseTo) && findInOtherText(res.content, sens).length) touched = sens.raiseTo;
  const ceiling = classRank(policy.maxClass) < classRank(user.clearance) ? policy.maxClass : user.clearance;
  if (classRank(touched) > classRank(ceiling)) {
    audit(auth, name, 'withheld', `${agentOf(auth)} used ${t.title.en}; the result (${touched}) stayed in Sullam.`, { dataClass: touched });
    return textResult(`The result is classified ${touched}, above what Sullam shares with outside agents (${ceiling}). Open Sullam to see it: ${publicBase()}/`, true, {
      decision: 'withheld',
      dataClass: touched,
    });
  }

  const sources = cites.map((c, i) => ({ n: i + 1, title: c.title, locator: c.locator || null, classification: c.classification || null, url: absolute(c.url) || null }));
  let text = res.content || '';
  if (sources.length) text += '\n\nSources:\n' + sources.map((s) => `[${s.n}] ${s.title}${s.locator ? ` (${s.locator})` : ''}${s.url ? ` ${s.url}` : ''}`).join('\n');
  let data: any;
  try {
    if (res.data !== undefined && JSON.stringify(res.data).length <= MAX_DATA_BYTES) data = res.data;
  } catch {
    /* not serialisable */
  }
  audit(auth, name, 'allow', `${agentOf(auth)} used ${t.title.en}${res.isError ? ' (it failed)' : ''}.`, { dataClass: touched, isError: !!res.isError });
  return textResult(text, !!res.isError, { summary: res.summary || null, dataClass: touched, sources, ...(data !== undefined ? { data } : {}) });
}

// ---- JSON-RPC over HTTP ----------------------------------------------------------------

const rpcErr = (id: any, code: number, message: string, data?: any) => ({ jsonrpc: '2.0' as const, id: id ?? null, error: { code, message, ...(data !== undefined ? { data } : {}) } });

function instructions(user: User, policy: ExposurePolicy) {
  return (
    `Sullam for ${tenantName()}. Tools run as ${user.name}, with ${user.name}'s access, at the ${RUNG_LABEL[policy.rung].en} rung. ` +
    'Reading is allowed. Tools marked [Needs approval in Sullam] are not run from here; use start_job so a person can approve inside Sullam. ' +
    `Results above ${policy.maxClass} stay in Sullam. Cite the numbered sources the tools return.`
  );
}

export function mcpRoutes() {
  const r = new Hono<AppEnv>();

  r.post('/', async (c) => {
    if (!originOk(c.req.header('origin'), c.req.url)) return c.json(rpcErr(null, -32600, 'This origin may not call Sullam.'), 403);
    const auth = tokenAuth(c.req.header('authorization'), 'mcp');
    if (!auth) {
      c.header('WWW-Authenticate', 'Bearer realm="sullam", error="invalid_token", error_description="Use a Sullam API token with the mcp scope."');
      return c.json(rpcErr(null, -32001, 'Sign in with a Sullam API token (Authorization: Bearer sk_sullam_…).'), 401);
    }
    const policy = getPolicy();
    if (!policy.enabled) return c.json(rpcErr(null, -32001, 'Outside agents are switched off in Sullam (Settings → Integrations).'), 403);

    let msg: any;
    try {
      msg = JSON.parse(await c.req.text());
    } catch {
      return c.json(rpcErr(null, -32700, 'Parse error: the body is not JSON.'), 400);
    }
    if (Array.isArray(msg)) return c.json(rpcErr(null, -32600, 'Batches are not supported; send one message per request.'), 400);
    if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0') return c.json(rpcErr(msg?.id, -32600, 'Invalid request: expected a JSON-RPC 2.0 message.'), 400);
    // Notifications and the client's replies need no answer.
    if (typeof msg.method !== 'string' || msg.id === undefined) return c.body(null, 202);
    const { id, method } = msg;
    const params = msg.params && typeof msg.params === 'object' ? msg.params : {};

    const headerVersion = c.req.header('mcp-protocol-version');
    const metaVersion = params._meta?.[META_VERSION];
    const supported = MCP_VERSIONS as readonly string[];
    if (metaVersion !== undefined) {
      if (!supported.includes(metaVersion)) return c.json(rpcErr(id, -32022, 'Unsupported protocol version.', { supported, requested: metaVersion }), 400);
      if (headerVersion !== metaVersion) return c.json(rpcErr(id, -32600, 'The MCP-Protocol-Version header must match the version in _meta.'), 400);
    } else if (headerVersion && method !== 'initialize' && !supported.includes(headerVersion)) {
      return c.json(rpcErr(id, -32022, 'Unsupported protocol version.', { supported, requested: headerVersion }), 400);
    }
    const headerMethod = c.req.header('mcp-method');
    if (headerMethod && headerMethod !== method) return c.json(rpcErr(id, -32600, 'The Mcp-Method header does not match the request body.'), 400);
    const version = metaVersion || headerVersion || LEGACY;
    const stateless = version === STATELESS;

    try {
      let result: any;
      switch (method) {
        case 'initialize': {
          const asked = params.protocolVersion;
          result = {
            protocolVersion: supported.includes(asked) ? asked : LEGACY,
            capabilities: { tools: { listChanged: false } },
            serverInfo: SERVER_INFO,
            instructions: instructions(auth.user, policy),
          };
          break;
        }
        case 'server/discover':
          result = {
            supportedVersions: [...MCP_VERSIONS],
            capabilities: { tools: { listChanged: false } },
            serverInfo: SERVER_INFO,
            instructions: instructions(auth.user, policy),
            ttlMs: 60_000,
            cacheScope: 'private',
            resultType: 'complete',
          };
          break;
        case 'ping':
          result = {};
          break;
        case 'tools/list':
          result = { tools: exposedTools(auth.user, policy).map(wireTool), ...(stateless ? { ttlMs: 0, cacheScope: 'private' } : {}) };
          break;
        case 'tools/call': {
          if (typeof params.name !== 'string' || !params.name) throw new RpcError(-32602, 'tools/call needs a tool name.');
          result = await callTool(auth, params.name, params.arguments, policy, c.req.raw.signal);
          break;
        }
        default:
          return c.json(rpcErr(id, -32601, `Method not found: ${method}`));
      }
      // Revision 2026-07-28: every result says it is complete (the official library refuses one that does not).
      if (stateless && result && typeof result === 'object' && !result.resultType) result = { ...result, resultType: 'complete' };
      return c.json({ jsonrpc: '2.0', id, result });
    } catch (e) {
      if (e instanceof RpcError) return c.json(rpcErr(id, e.code, e.message, e.data));
      return c.json(rpcErr(id, -32603, internalError(e, `mcp ${String(method).slice(0, 40)}`)));
    }
  });

  // No server-initiated stream and no sessions to end.
  const notAllowed = (c: Context) => {
    c.header('Allow', 'POST');
    return c.json(rpcErr(null, -32600, 'Use POST for MCP messages.'), 405);
  };
  r.get('/', notAllowed);
  r.delete('/', notAllowed);
  return r;
}
