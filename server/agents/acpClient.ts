// Local agents over the Agent Client Protocol (agentclientprotocol.com, v1): Sullam is the client and
// launches a program IT declared in sullam.config.yaml (never a command typed in the browser). It talks
// newline-delimited JSON-RPC over stdin/stdout. The agent gets a scrubbed environment, its own working
// folder, no file or terminal access through Sullam, and every permission it asks for goes to a person.
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import { FriendlyError } from '../providers/http.ts';
import type { LocalAgentDecl } from '../config.ts';
import { APP_VERSION, config } from '../config.ts';

/** The agent answered that it is not signed in. */
class NotSignedIn extends FriendlyError {}

function notSignedIn(decl: LocalAgentDecl, detail: string) {
  if (decl.thisComputer && decl.signIn) return new NotSignedIn(`${decl.name} is not signed in. Open Terminal on this computer, run “${decl.signIn}” once, then try again.`);
  return new NotSignedIn(`${decl.name} needs signing in on the server first (${detail}). IT can sign it in once as the Sullam service user.`);
}

export const ACP_VERSION = 1;
const MAX_LINE = 1_000_000; // one JSON-RPC message
const MAX_ANSWER = 20_000;
const STDERR_KEEP = 2_000;
const KILL_GRACE_MS = 3_000;

const children = new Set<ChildProcess>();

function killTree(child: ChildProcess, signal: NodeJS.Signals) {
  try {
    // Started in its own process group (POSIX), so adapters launched through npx go with it.
    if (process.platform !== 'win32' && child.pid) process.kill(-child.pid, signal);
    else child.kill(signal);
  } catch {
    /* already gone */
  }
}

function stop(child: ChildProcess) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  killTree(child, 'SIGTERM');
  setTimeout(() => {
    if (child.exitCode === null && child.signalCode === null) killTree(child, 'SIGKILL');
  }, KILL_GRACE_MS).unref();
}

/** Ends every local agent still running (demo reset, shutdown). */
export function killAllLocal() {
  for (const c of children) stop(c);
}
process.once('exit', () => {
  for (const c of children) killTree(c, 'SIGKILL');
});
export const runningLocal = () => children.size;

/** PATH, HOME and the locale, plus what IT declared. A value "$NAME" is copied from Sullam's environment. */
function agentEnv(decl: LocalAgentDecl) {
  const env: Record<string, string> = {};
  for (const k of ['PATH', 'HOME', 'LANG', 'TMPDIR', 'SYSTEMROOT']) if (process.env[k]) env[k] = process.env[k]!;
  for (const [k, v] of Object.entries(decl.env || {})) {
    const val = v.startsWith('$') ? process.env[v.slice(1)] : v;
    if (val !== undefined) env[k] = val;
  }
  return env;
}

export interface PermissionAsk {
  title: string;
  kind: string; // read, edit, delete, move, search, execute, think, fetch, other
  toolCallId: string;
}

export interface AcpOptions {
  task: string;
  cwd: string;
  timeoutMs: number;
  signal?: AbortSignal;
  /** Sullam's own MCP endpoint, passed to agents that accept HTTP MCP servers. */
  mcp?: { url: string; token: string } | null;
  onProgress?: (text: string) => void;
  onPermission?: (ask: PermissionAsk) => Promise<boolean>;
  /** Only initialize and open a session, no prompt (the admin's Test button). */
  probeOnly?: boolean;
}

export interface AcpResult {
  text: string;
  stopReason: string;
  agentName?: string;
  version?: number;
  toolCalls: number;
  permissions: { title: string; allowed: boolean }[];
  sharedLibrary: boolean;
  /** What the agent reported using, when it does (ACP usage_update and the prompt's usage). */
  usage?: AcpUsage;
}

export interface AcpUsage {
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  /** Tokens in its context at the end, and the size of that context. */
  used?: number;
  size?: number;
  cost?: { amount: number; currency: string };
}

/**
 * The option that carries a person's answer. Never an "always" allow: the next request asks again.
 * A "no" falls back to any option that reads as a refusal, since some agents name their own kinds
 * ("deny"); with none, the request is cancelled, which agents treat as a refusal.
 */
export function pickOption(options: any[], allowed: boolean): any | null {
  const kind = (x: any) => String(x?.kind || '');
  const said = (x: any) => `${x?.optionId || ''} ${x?.name || ''}`;
  if (allowed) return options.find((x) => kind(x) === 'allow_once') || null;
  return (
    options.find((x) => kind(x) === 'reject_once') ||
    options.find((x) => kind(x) === 'reject_always') ||
    options.find((x) => /^(reject|deny)/i.test(kind(x))) ||
    options.find((x) => !/^allow/i.test(kind(x)) && /\b(deny|reject|decline|no)\b/i.test(said(x))) ||
    null
  );
}

const num = (v: any) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined);

/** Reads the prompt's usage block (inputTokens, outputTokens, totalTokens), when the agent sends one. */
export function readUsage(into: AcpUsage, u: any) {
  if (!u || typeof u !== 'object') return;
  const i = num(u.inputTokens), o = num(u.outputTokens), t = num(u.totalTokens);
  if (i !== undefined) into.inputTokens = (into.inputTokens || 0) + i;
  if (o !== undefined) into.outputTokens = (into.outputTokens || 0) + o;
  if (t !== undefined) into.totalTokens = (into.totalTokens || 0) + t;
}

export async function runAcp(decl: LocalAgentDecl, o: AcpOptions): Promise<AcpResult> {
  // The last word before anything starts: npx on a local-only installation would reach npm on the internet.
  if (decl.download && config.egress === 'local-only') throw new Error(`${decl.name} would be downloaded from npm, and this installation is local-only. Install it on this computer first.`);
  fs.mkdirSync(o.cwd, { recursive: true });
  let child: ChildProcess;
  try {
    child = spawn(decl.command, decl.args, { cwd: o.cwd, env: agentEnv(decl), stdio: ['pipe', 'pipe', 'pipe'], shell: false, detached: process.platform !== 'win32', windowsHide: true });
  } catch (e) {
    throw new FriendlyError(`Could not start ${decl.name}: ${(e as Error).message}`);
  }
  children.add(child);

  let seq = 0;
  const pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  let stderr = '';
  let buf = '';
  let answer = '';
  let cut = false;
  let toolCalls = 0;
  let sessionId = '';
  let ended: Error | null = null;
  const permissions: AcpResult['permissions'] = [];
  const usage: AcpUsage = {};

  const fail = (e: Error) => {
    if (ended) return;
    ended = e;
    for (const p of pending.values()) p.reject(e);
    pending.clear();
  };
  const send = (msg: any) => {
    if (!child.stdin?.writable) return;
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n');
  };
  const request = (method: string, params: any) =>
    new Promise<any>((resolve, reject) => {
      if (ended) return reject(ended);
      const id = ++seq;
      pending.set(id, { resolve, reject });
      send({ id, method, params });
    });

  const progress = (s: string) => o.onProgress?.(`${decl.name}: ${s}`);

  async function onRequest(msg: any) {
    if (msg.method === 'session/request_permission') {
      const p = msg.params || {};
      const options: any[] = Array.isArray(p.options) ? p.options : [];
      const ask: PermissionAsk = { title: String(p.toolCall?.title || 'Use a tool').slice(0, 200), kind: String(p.toolCall?.kind || 'other'), toolCallId: String(p.toolCall?.toolCallId || '') };
      let allowed = false;
      clock.pause(); // a person deciding is not the agent's time
      try {
        allowed = o.onPermission ? await o.onPermission(ask) : false;
      } catch (e) {
        send({ id: msg.id, result: { outcome: { outcome: 'cancelled' } } });
        throw e; // the job was stopped while waiting
      } finally {
        clock.resume();
      }
      permissions.push({ title: ask.title, allowed });
      const pick = pickOption(options, allowed);
      send({ id: msg.id, result: pick ? { outcome: { outcome: 'selected', optionId: pick.optionId } } : { outcome: { outcome: 'cancelled' } } });
      return;
    }
    // We advertised no file system or terminal capability; anything else is unknown.
    send({ id: msg.id, error: { code: -32601, message: `Sullam does not offer ${msg.method} to outside agents.` } });
  }

  function onUpdate(u: any) {
    if (!u || typeof u !== 'object') return;
    const kind = u.sessionUpdate;
    if (kind === 'agent_message_chunk' && u.content?.type === 'text' && typeof u.content.text === 'string') {
      if (answer.length < MAX_ANSWER) answer += u.content.text;
      else cut = true;
    } else if (kind === 'tool_call') {
      toolCalls++;
      progress(String(u.title || 'working').slice(0, 160));
    } else if (kind === 'plan' && Array.isArray(u.entries)) {
      const cur = u.entries.find((e: any) => e?.status === 'in_progress') || u.entries[0];
      if (cur?.content) progress(String(cur.content).slice(0, 160));
    } else if (kind === 'agent_thought_chunk') {
      progress('thinking…');
    } else if (kind === 'usage_update') {
      if (num(u.used) !== undefined) usage.used = u.used;
      if (num(u.size) !== undefined) usage.size = u.size;
      if (u.cost && num(u.cost.amount) !== undefined && typeof u.cost.currency === 'string') usage.cost = { amount: u.cost.amount, currency: u.cost.currency.slice(0, 12) };
    }
  }

  function onLine(line: string) {
    if (!line.trim()) return;
    let msg: any;
    try {
      msg = JSON.parse(line);
    } catch {
      return; // agents sometimes log to stdout; ignore non-JSON lines
    }
    if (msg.method && msg.id !== undefined) {
      onRequest(msg).catch((e) => fail(e));
    } else if (msg.method === 'session/update') {
      onUpdate(msg.params?.update);
    } else if (msg.id !== undefined && pending.has(msg.id)) {
      const p = pending.get(msg.id)!;
      pending.delete(msg.id);
      if (msg.error) {
        const auth = msg.error.code === -32000 || /auth/i.test(msg.error.message || '');
        p.reject(auth ? notSignedIn(decl, msg.error.message || 'authentication required') : new FriendlyError(`${decl.name}: ${msg.error.message || 'error'} (${msg.error.code ?? '?'})`));
      } else p.resolve(msg.result);
    }
  }

  child.stdout!.setEncoding('utf8');
  child.stdout!.on('data', (chunk: string) => {
    buf += chunk;
    let i: number;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      onLine(line);
    }
    if (buf.length > MAX_LINE) {
      fail(new FriendlyError(`${decl.name} sent a message larger than ${MAX_LINE / 1_000_000} MB.`));
      stop(child);
    }
  });
  child.stderr!.setEncoding('utf8');
  child.stderr!.on('data', (chunk: string) => {
    stderr = (stderr + chunk).slice(-STDERR_KEEP);
  });
  child.stdin!.on('error', () => {}); // EPIPE when the agent exits early
  const exited = new Promise<void>((resolve) => {
    child.once('error', (e: any) => {
      fail(new FriendlyError(e?.code === 'ENOENT' ? `${decl.name} is not installed on this server (${decl.command} was not found).` : `${decl.name} could not start: ${e.message}`));
      resolve();
    });
    child.once('exit', (code, sig) => {
      children.delete(child);
      const tail = stderr.trim().split('\n').slice(-3).join(' ').slice(0, 400);
      fail(new FriendlyError(`${decl.name} stopped (${sig || `exit ${code}`})${tail ? `: ${tail}` : '.'}`));
      resolve();
    });
  });

  // Time limit and the job's stop button both cancel the turn, then end the process.
  let timedOut = false;
  const cancel = () => {
    if (sessionId) send({ method: 'session/cancel', params: { sessionId } });
    setTimeout(() => stop(child), 1500).unref();
  };
  const clock = pausableTimer(o.timeoutMs, () => {
    timedOut = true;
    cancel();
  });
  const onAbort = () => cancel();
  o.signal?.addEventListener('abort', onAbort, { once: true });

  try {
    const init = await request('initialize', {
      protocolVersion: ACP_VERSION,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
      clientInfo: { name: 'sullam', title: 'Sullam', version: APP_VERSION },
    });
    const agentName = init?.agentInfo?.title || init?.agentInfo?.name;
    const http = !!init?.agentCapabilities?.mcpCapabilities?.http;
    const mcpServers = o.mcp && http ? [{ type: 'http', name: 'sullam-library', url: o.mcp.url, headers: [{ name: 'Authorization', value: `Bearer ${o.mcp.token}` }] }] : [];
    let s: any;
    try {
      s = await request('session/new', { cwd: o.cwd, mcpServers });
    } catch (e) {
      // Tools that keep their own sign-in (Grok Build's "cached token") can be asked to use it. Methods
      // that would open a browser are never chosen here: the person signs in with the tool itself.
      const saved = e instanceof NotSignedIn ? (init?.authMethods || []).find((m: any) => /cache|saved|stored|env|api.?key/i.test(`${m?.id} ${m?.name}`)) : null;
      if (!saved) throw e;
      await request('authenticate', { methodId: saved.id });
      s = await request('session/new', { cwd: o.cwd, mcpServers });
    }
    sessionId = String(s?.sessionId || '');
    if (!sessionId) throw new FriendlyError(`${decl.name} did not open a session.`);
    if (o.probeOnly) return { text: '', stopReason: 'probe', agentName, version: init?.protocolVersion, toolCalls: 0, permissions, sharedLibrary: mcpServers.length > 0 };
    progress('working…');
    const r = await request('session/prompt', { sessionId, prompt: [{ type: 'text', text: o.task }] });
    const stopReason = String(r?.stopReason || 'end_turn');
    readUsage(usage, r?.usage ?? r?._meta?.usage);
    if (stopReason === 'cancelled' && timedOut) throw new FriendlyError(`${decl.name} did not finish within ${Math.round(o.timeoutMs / 1000)} s.`);
    const text = answer.trim() + (cut ? '\n…(cut)' : '');
    return { text, stopReason, agentName, version: init?.protocolVersion, toolCalls, permissions, sharedLibrary: mcpServers.length > 0, usage: Object.keys(usage).length ? usage : undefined };
  } catch (e) {
    if (timedOut) throw new FriendlyError(`${decl.name} did not finish within ${Math.round(o.timeoutMs / 1000)} s.`);
    throw e;
  } finally {
    clock.stop();
    o.signal?.removeEventListener('abort', onAbort);
    child.stdin?.end();
    stop(child);
    await Promise.race([exited, new Promise((r) => setTimeout(r, KILL_GRACE_MS + 500).unref())]);
    children.delete(child);
  }
}

/** A time limit that stops counting while paused; pauses nest (several permission asks at once). */
export function pausableTimer(ms: number, onExpire: () => void) {
  let left = ms;
  let since = Date.now();
  let paused = 0;
  let done = false;
  let t: ReturnType<typeof setTimeout> | null = setTimeout(fire, ms);
  function fire() {
    done = true;
    onExpire();
  }
  return {
    pause() {
      if (done || paused++ > 0 || !t) return;
      clearTimeout(t);
      t = null;
      left -= Date.now() - since;
    },
    resume() {
      if (done || paused === 0 || --paused > 0) return;
      since = Date.now();
      t = setTimeout(fire, Math.max(0, left));
    },
    stop() {
      done = true;
      if (t) clearTimeout(t);
      t = null;
    },
  };
}
