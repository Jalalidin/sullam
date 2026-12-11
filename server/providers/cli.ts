// "Your AI subscription, through the provider's own tool". Claude, ChatGPT, Grok and Google plans
// have no general sign-in for other apps, but each provider ships a command-line tool the person
// signs in to themself. This adapter starts that tool on the person's own computer for one answer
// and reads its reply, so a plan becomes a model in the Ask box.
//
// What Sullam does and does not do here:
// - It runs the tool the person installed and signed in to. It never reads the tool's credential
//   files, never copies its tokens and never pretends to be the tool.
// - The tool's own tools (shell, file access, MCP servers) are switched off for these calls. Sullam's
//   tools go through the prompt as <tool_call> tags, so approvals and data rules stay in Sullam.
// - The tool is started with a small clean environment, so keys and settings from the shell that
//   started Sullam never reach it.
// It is a personal connection: only its owner can pick it, only for Internal or Public work.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import type { ChatRequest, Connection, ModelInfo, ProviderAdapter, StreamEvent } from './types.ts';
import type { Effort } from './effort.ts';
import { FriendlyError, StoppedError, guardStream, safeJson } from './http.ts';
import { wellFormedJson } from '../agent/text.ts';
import { ToolTagParser, plainTurns, transcript } from './custom.ts';
import type { ChatMessage, ToolSpec } from './types.ts';
import { PlanProc, dropKept, getKept, keepSpare, parkKept, pictureBlocks, procDir, sessionsOn, setKept, takeKept, takeSpare, type Kept } from './cli-session.ts';
import crypto from 'node:crypto';
import { SEARCH_SYSTEM, readSearchReply, searchPrompt, type WebHit, type WebSearchOpts, type WebSearchOut } from './websearch.ts';

export type ToolId = 'claude' | 'codex' | 'grok' | 'google';

export interface ToolStatus {
  installed: boolean;
  /** null when the tool has no command that says whether it is signed in. */
  signedIn: boolean | null;
  account?: string;
  plan?: string;
  version?: string;
  detail?: string;
}

interface RunPlan {
  args: string[];
  stdin?: string;
  /** Files written for this call; deleted when it ends. */
  files?: string[];
}

interface Usage { inputTokens?: number; outputTokens?: number; cachedInputTokens?: number }
interface Sink {
  text(s: string): void;
  reasoning(s: string): void;
  usage(u: Usage): void;
  fail(message: string): void;
  /** A page the tool's own web search returned (search runs only). */
  source?(h: WebHit): void;
}

interface RunInput { model: string; effort?: Effort; system: string; prompt: string; dir: string }

export interface ToolModels { models: { id: string; label: string }[]; defaultModel: string }

export interface ToolDriver {
  id: ToolId;
  /** The tool's name, e.g. "Claude Code". */
  name: string;
  vendor: string;
  /** What the person calls their subscription, e.g. "Claude plan". */
  plan: string;
  /** Program names tried in order. */
  bins: string[];
  /** The provider's host, so the egress rule applies to this connection like any cloud model. */
  host: string;
  models: { id: string; label: string }[];
  defaultModel: string;
  /** Arguments that start the tool's own sign-in (it opens the browser itself). */
  signIn: string[];
  /** False when this build was never run against the tool: the screens say so. */
  verified: boolean;
  status(bin: string): Promise<ToolStatus>;
  /** The models this tool offers the signed-in person, when the tool has a command that says so. */
  listModels?(bin: string): Promise<ToolModels | null>;
  plan_(input: RunInput): RunPlan;
  /** The same tool with only its own web search switched on. Absent when the tool has none Sullam can switch on alone. */
  search_?(input: RunInput): RunPlan;
  /**
   * A process that stays open and takes one message after another (cli-session.ts). Its system prompt is
   * the same for everyone; the conversation's own instructions go in its first message. Absent when the
   * tool cannot do this.
   */
  session_?(input: { model: string; effort?: Effort; dir: string }): { args: string[] };
  /**
   * The tool takes pictures with a message (stage 7F: tried with Claude Code on a plan, 27 Nov 2026): a kept
   * process gets them as image blocks; a one-off run is given its message the same way instead of as text.
   */
  pictures?: { oneOff(args: string[]): string[] };
  read(line: any, sink: Sink): void;
}

type Picture = { mime: string; data: string };
/** The pictures in these messages, in order (only what the person sent: tool results carry none). */
const picturesIn = (msgs: ChatMessage[]): Picture[] =>
  msgs.flatMap((m) => ((m.role === 'user' || m.role === 'tool') && Array.isArray(m.content) ? m.content.filter((p): p is Extract<typeof p, { type: 'image' }> => p.type === 'image').map((p) => ({ mime: p.mime, data: p.data })) : []));

// ---- running a tool ---------------------------------------------------------------

/** Only what a signed-in command-line tool needs. Keys, model overrides and proxy settings from Sullam's own shell stay out. */
export function cleanEnv(): NodeJS.ProcessEnv {
  const keep = ['HOME', 'PATH', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'LC_ALL', 'TMPDIR', 'TEMP', 'TMP', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_STATE_HOME', 'XDG_CACHE_HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'HOMEDRIVE', 'HOMEPATH', 'SystemRoot', 'SYSTEMROOT', 'PATHEXT', 'ComSpec', 'SSL_CERT_FILE', 'NODE_EXTRA_CA_CERTS', 'HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY'];
  const out: NodeJS.ProcessEnv = { NO_COLOR: '1', TERM: 'dumb' };
  for (const k of keep) if (process.env[k]) out[k] = process.env[k];
  if (!out.LANG) out.LANG = 'en_US.UTF-8';
  return out;
}

/** First match for a program on PATH, or null. */
export function findProgram(names: string[]): string | null {
  const exts = process.platform === 'win32' ? ['.cmd', '.exe', ''] : [''];
  for (const name of names)
    for (const dir of (process.env.PATH || '').split(path.delimiter).filter(Boolean))
      for (const ext of exts) {
        const p = path.join(dir, name + ext);
        try {
          fs.accessSync(p, fs.constants.X_OK);
          if (fs.statSync(p).isFile()) return p;
        } catch {
          /* not here */
        }
      }
  return null;
}

/** Runs a short command (status, version) and returns what it printed. Never throws. */
export function runQuick(bin: string, args: string[], timeoutMs = 15_000, maxOut = 200_000): Promise<{ code: number | null; out: string; err: string }> {
  return new Promise((resolve) => {
    let out = '';
    let err = '';
    let done = false;
    const finish = (code: number | null) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({ code, out, err });
    };
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(bin, args, { env: cleanEnv(), stdio: ['ignore', 'pipe', 'pipe'], cwd: os.tmpdir(), windowsHide: true, shell: process.platform === 'win32' });
    } catch (e) {
      return resolve({ code: null, out: '', err: (e as Error).message });
    }
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      finish(null);
    }, timeoutMs);
    // Decoded as one stream, so a letter split between two reads of the pipe stays whole.
    child.stdout?.setEncoding('utf8');
    child.stderr?.setEncoding('utf8');
    child.stdout?.on('data', (b: string) => (out = (out + b).slice(-maxOut)));
    child.stderr?.on('data', (b: string) => (err = (err + b).slice(-20_000)));
    child.on('error', (e) => {
      err += e.message;
      finish(null);
    });
    child.on('close', (code) => finish(code));
  });
}

const firstLine = (s: string) => s.split('\n').map((l) => l.trim()).find(Boolean) || '';
const version = async (bin: string) => firstLine((await runQuick(bin, ['--version'], 8000)).out).slice(0, 60);

// ---- the tools --------------------------------------------------------------------

const claude: ToolDriver = {
  id: 'claude',
  name: 'Claude Code',
  vendor: 'Anthropic',
  plan: 'Claude plan',
  bins: ['claude'],
  host: 'https://api.anthropic.com',
  models: [
    { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5' },
    { id: 'claude-opus-5-5', label: 'Opus 5.5' },
    { id: 'claude-fable-5-2', label: 'Fable 5.2' },
    { id: 'claude-haiku-5-5', label: 'Haiku 5.5' },
  ],
  defaultModel: 'claude-sonnet-5-5',
  signIn: ['auth', 'login'],
  verified: true,
  async status(bin) {
    const r = await runQuick(bin, ['auth', 'status']);
    const j = safeJson<any>(r.out.slice(r.out.indexOf('{')));
    if (!j || typeof j !== 'object') return { installed: true, signedIn: r.code === 0 ? null : false, detail: firstLine(r.err || r.out).slice(0, 160) };
    return { installed: true, signedIn: j.loggedIn === true, account: typeof j.email === 'string' ? j.email : undefined, plan: typeof j.subscriptionType === 'string' ? j.subscriptionType : undefined };
  },
  plan_({ model, effort, system, prompt, dir }) {
    const sys = path.join(dir, 'system.txt');
    fs.writeFileSync(sys, system, { mode: 0o600 });
    const args = ['-p', '--output-format', 'stream-json', '--include-partial-messages', '--verbose', '--tools', '', '--system-prompt-file', sys, '--model', model, '--no-session-persistence', '--strict-mcp-config', '--setting-sources', '', '--disable-slash-commands'];
    if (effort && effort !== 'none' && effort !== 'minimal') args.push('--effort', effort);
    return { args, stdin: prompt, files: [sys] };
  },
  search_({ model, effort, system, prompt, dir }) {
    const sys = path.join(dir, 'system.txt');
    fs.writeFileSync(sys, system, { mode: 0o600 });
    // Only the web search tool, allowed without asking; nothing else of the tool's own. A few turns at
    // most (search, perhaps search again, reply), at the lightest effort: a search needs no deep thought.
    const args = ['-p', '--output-format', 'stream-json', '--include-partial-messages', '--verbose', '--tools', 'WebSearch', '--allowedTools', 'WebSearch', '--system-prompt-file', sys, '--model', model, '--max-turns', '4', '--no-session-persistence', '--strict-mcp-config', '--setting-sources', '', '--disable-slash-commands'];
    if (effort && effort !== 'none' && effort !== 'minimal') args.push('--effort', effort);
    return { args, stdin: prompt, files: [sys] };
  },
  // Its input reads the message as JSON when told to, which is how pictures reach it.
  pictures: { oneOff: (args) => ['-p', '--input-format', 'stream-json', ...args.slice(1)] },
  session_({ model, effort, dir }) {
    const sys = path.join(dir, 'system.txt');
    fs.writeFileSync(sys, SESSION_SYSTEM, { mode: 0o600 });
    const args = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--include-partial-messages', '--verbose', '--tools', '', '--system-prompt-file', sys, '--model', model, '--no-session-persistence', '--strict-mcp-config', '--setting-sources', '', '--disable-slash-commands'];
    if (effort && effort !== 'none' && effort !== 'minimal') args.push('--effort', effort);
    return { args };
  },
  read(o, sink) {
    if (o.type === 'user' && sink.source) {
      // The search result comes back as text holding "Links: [{title, url}, …]".
      for (const b of o.message?.content || []) {
        const c = typeof b?.content === 'string' ? b.content : Array.isArray(b?.content) ? b.content.map((x: any) => x?.text || '').join('\n') : '';
        for (const h of linksIn(c)) sink.source(h);
      }
    } else if (o.type === 'stream_event') {
      const d = o.event?.type === 'content_block_delta' ? o.event.delta : null;
      if (d?.type === 'text_delta' && d.text) sink.text(d.text);
      else if (d?.type === 'thinking_delta' && d.thinking) sink.reasoning(d.thinking);
    } else if (o.type === 'result') {
      const u = o.usage || {};
      sink.usage({ inputTokens: (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0), outputTokens: u.output_tokens, cachedInputTokens: u.cache_read_input_tokens });
      if (o.is_error) sink.fail(typeof o.result === 'string' && o.result ? o.result : `Claude Code stopped (${o.terminal_reason || o.subtype || 'error'}).`);
    }
  },
};

const codex: ToolDriver = {
  id: 'codex',
  name: 'Codex',
  vendor: 'OpenAI',
  plan: 'ChatGPT plan',
  bins: ['codex'],
  host: 'https://chatgpt.com',
  // A ChatGPT plan offers its own set of models to Codex, and it changes; "plan default" lets Codex choose.
  models: [{ id: 'plan-default', label: 'Plan default' }],
  defaultModel: 'plan-default',
  signIn: ['login'],
  verified: true,
  async status(bin) {
    const r = await runQuick(bin, ['login', 'status']);
    const said = `${r.out}\n${r.err}`;
    const signedIn = /logged in using/i.test(said) ? true : /not logged in/i.test(said) ? false : null;
    return { installed: true, signedIn, plan: /chatgpt/i.test(said) ? 'ChatGPT' : /api key/i.test(said) ? 'API key' : undefined };
  },
  async listModels(bin) {
    // The list is large (each entry carries its instructions), so it gets a bigger allowance than a status line.
    const r = await runQuick(bin, ['debug', 'models'], 20_000, 12_000_000);
    const j = safeJson<any>(r.out.slice(r.out.indexOf('{')));
    // Only the plan's own models: entries added by the person's Codex settings ("provider/model") are left out,
    // because Sullam starts Codex without those settings.
    const list = (Array.isArray(j?.models) ? j.models : [])
      .filter((m: any) => typeof m?.slug === 'string' && !m.slug.includes('/') && m.visibility === 'list')
      .sort((a: any, b: any) => (a.priority ?? 999) - (b.priority ?? 999))
      .slice(0, 8)
      .map((m: any) => ({ id: m.slug as string, label: typeof m.display_name === 'string' && m.display_name ? (m.display_name as string) : (m.slug as string) }));
    if (!list.length) return null;
    return { models: [...list, { id: 'plan-default', label: 'Plan default' }], defaultModel: list[0].id };
  },
  plan_({ model, effort, system, prompt, dir }) {
    // Codex has no flag to replace its instructions, so Sullam's go at the top of the prompt. Its shell is
    // held to a read-only sandbox in an empty folder, and its own settings and hooks are left out.
    // Its own web search is off too (on by default from a cached index): searching goes through Sullam's tool, with sources shown.
    const args = ['exec', '--json', '--skip-git-repo-check', '--ephemeral', '--ignore-user-config', '--sandbox', 'read-only', '-c', 'web_search="disabled"', '-C', dir];
    if (model && model !== 'plan-default') args.push('-m', model);
    if (effort && effort !== 'none') args.push('-c', `model_reasoning_effort="${effort === 'max' ? 'xhigh' : effort}"`);
    args.push('-');
    return { args, stdin: `${wrapSystem(system)}\n\n${prompt}` };
  },
  search_({ model, system, prompt, dir }) {
    const args = ['exec', '--json', '--skip-git-repo-check', '--ephemeral', '--ignore-user-config', '--sandbox', 'read-only', '-c', 'web_search="live"', '-C', dir];
    if (model && model !== 'plan-default') args.push('-m', model);
    args.push('-');
    return { args, stdin: `${system}\nUse only web search; run no shell commands and read no files.\n\n${prompt}` };
  },
  read(o, sink) {
    if (o.type === 'item.completed') {
      if (o.item?.type === 'web_search') for (const r of o.item.results || []) r?.url && sink.source?.({ title: r.title || '', url: r.url, snippet: r.snippet || undefined });
      if (o.item?.type === 'agent_message' && o.item.text) sink.text(o.item.text);
      else if (o.item?.type === 'reasoning' && o.item.text) sink.reasoning(`${o.item.text}\n`);
    } else if (o.type === 'turn.completed') {
      const u = o.usage || {};
      sink.usage({ inputTokens: u.input_tokens, outputTokens: u.output_tokens, cachedInputTokens: u.cached_input_tokens });
    } else if (o.type === 'turn.failed' || o.type === 'error') sink.fail(o.error?.message || o.message || 'Codex could not answer.');
  },
};

const grok: ToolDriver = {
  id: 'grok',
  name: 'Grok Build',
  vendor: 'xAI',
  plan: 'Grok plan',
  bins: ['grok'],
  host: 'https://api.x.ai',
  models: [
    { id: 'grok-4.7', label: 'Grok 4.7' },
    { id: 'grok-4.7-build-fast', label: 'Grok 4.7 Fast' },
    { id: 'grok-4.6', label: 'Grok 4.6' },
    { id: 'grok-4.5', label: 'Grok 4.5' },
  ],
  defaultModel: 'grok-4.7',
  signIn: ['login', '--oauth'],
  verified: true,
  async status(bin) {
    const r = await runQuick(bin, ['models'], 20_000);
    const said = `${r.out}\n${r.err}`;
    if (/logged in/i.test(said) && !/not logged in/i.test(said)) return { installed: true, signedIn: true, account: said.match(/logged in with ([\w.-]+)/i)?.[1] };
    return { installed: true, signedIn: r.code === null ? null : false, detail: firstLine(said).slice(0, 160) };
  },
  async listModels(bin) {
    const r = await runQuick(bin, ['models'], 20_000);
    const rows = [...r.out.matchAll(/^\s*[*-]\s+(grok-[\w.-]+)(\s+\(default\))?\s*$/gm)];
    if (!rows.length) return null;
    const models = rows.slice(0, 8).map((m) => ({ id: m[1], label: grok.models.find((x) => x.id === m[1])?.label || grokLabel(m[1]) }));
    return { models, defaultModel: rows.find((m) => m[2])?.[1] || r.out.match(/default model:\s*(grok-[\w.-]+)/i)?.[1] || models[0].id };
  },
  plan_({ model, effort, system, prompt, dir }) {
    const file = path.join(dir, 'prompt.txt');
    // A very long system text does not fit on a Windows command line; there it rides at the top of the prompt.
    // Grok Build has no switch that leaves out the person's own MCP servers, so their tools are denied
    // instead and the instructions say plainly that only the tags below count.
    system = `${system}\n\nNo built-in or MCP tool is available in this session. Unless app tools are described above, answer in words.`;
    const inline = process.platform !== 'win32' || system.length < 20_000;
    fs.writeFileSync(file, inline ? prompt : `${wrapSystem(system)}\n\n${prompt}`, { mode: 0o600 });
    const args = ['--prompt-file', file, '--output-format', 'streaming-json', '--verbatim', '--tools', 'todo_write', '--disallowed-tools', 'todo_write,search_tool,use_tool', '--deny', 'mcp__*', '--disable-web-search', '--no-subagents', '--no-plan', '--max-turns', '1', '--cwd', dir, '-m', model];
    args.push('--system-prompt-override', inline ? system : 'You are the language model behind an assistant app. Follow the instructions at the top of the message.');
    if (effort && effort !== 'none' && effort !== 'minimal') args.push('--reasoning-effort', effort === 'max' ? 'xhigh' : effort);
    return { args, files: [file] };
  },
  search_({ model, system, prompt, dir }) {
    const file = path.join(dir, 'prompt.txt');
    fs.writeFileSync(file, prompt, { mode: 0o600 });
    // Only web search, allowed without asking; MCP servers stay denied. A few turns: search, then answer.
    const args = ['--prompt-file', file, '--output-format', 'streaming-json', '--verbatim', '--tools', 'web_search', '--allow', 'web_search', '--disallowed-tools', 'todo_write,search_tool,use_tool', '--deny', 'mcp__*', '--no-subagents', '--no-plan', '--max-turns', '4', '--cwd', dir, '-m', model];
    args.push('--system-prompt-override', system);
    return { args, files: [file] };
  },
  read(o, sink) {
    if (o.type === 'text' && typeof o.data === 'string') sink.text(o.data);
    else if (o.type === 'tool_call_update') for (const src of o.rawOutput?.action?.sources || []) src?.url && sink.source?.({ title: src.title || '', url: src.url });
    else if (o.type === 'thought' && typeof o.data === 'string') sink.reasoning(o.data);
    else if (o.type === 'end') {
      const u = o.usage || {};
      sink.usage({ inputTokens: (u.input_tokens || 0) + (u.cache_read_input_tokens || 0), outputTokens: u.output_tokens, cachedInputTokens: u.cache_read_input_tokens });
    } else if (o.type === 'error') sink.fail(o.message || o.error?.message || o.data || 'Grok Build could not answer.');
  },
};

/** "grok-5-build-fast" as "Grok 5 Fast", for a model newer than the built-in list. */
const grokLabel = (id: string) =>
  `Grok ${id
    .replace(/^grok-/, '')
    .split('-')
    .filter((w) => w !== 'build')
    .map((w) => (/^\d/.test(w) ? w : w.charAt(0).toUpperCase() + w.slice(1)))
    .join(' ')}`;

// Google moved AI Pro and Ultra subscribers from Gemini CLI to Antigravity CLI in June 2026. Neither
// was installed where this was written, so these flags follow Gemini CLI's documented headless mode
// and are marked unverified: the screens say so and "Test" reports what the tool really answers.
const google: ToolDriver = {
  id: 'google',
  name: 'Antigravity CLI',
  vendor: 'Google',
  plan: 'Google AI plan',
  bins: ['agy', 'antigravity', 'gemini'],
  host: 'https://generativelanguage.googleapis.com',
  models: [
    { id: 'gemini-3.8-pro', label: 'Gemini 3.8 Pro' },
    { id: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash' },
  ],
  defaultModel: 'gemini-3.8-pro',
  signIn: [],
  verified: false,
  async status() {
    return { installed: true, signedIn: null };
  },
  plan_({ model, system, prompt }) {
    return { args: ['-p', '', '--output-format', 'stream-json', '-m', model], stdin: `${wrapSystem(system)}\n\n${prompt}` };
  },
  search_({ model, system, prompt }) {
    return { args: ['-p', '', '--output-format', 'stream-json', '-m', model], stdin: `${system}\nUse only your web search tool.\n\n${prompt}` };
  },
  read(o, sink) {
    if (o.type === 'message' && o.role === 'assistant' && typeof o.content === 'string') sink.text(o.content);
    else if (o.type === 'result') {
      const s = o.stats || {};
      sink.usage({ inputTokens: s.input_tokens ?? s.promptTokenCount, outputTokens: s.output_tokens ?? s.candidatesTokenCount });
      if (o.status === 'error') sink.fail(o.error?.message || 'The Google tool could not answer.');
    } else if (o.type === 'error') sink.fail(o.message || o.error?.message || 'The Google tool could not answer.');
  },
};

export const TOOL_DRIVERS: ToolDriver[] = [claude, codex, grok, google];
export const toolDriver = (id: string | undefined | null) => TOOL_DRIVERS.find((d) => d.id === id);

const wrapSystem = (system: string) => `<instructions>\nYou are answering as the language model behind an assistant app. Follow these instructions for the whole reply. Do not run shell commands or read files yourself. If app tools are described below, using them by writing action blocks is expected: a block is plain text in your reply, not a tool of your own.\n\n${system}\n</instructions>`;

// ---- tools through the prompt ------------------------------------------------------
// The provider tools treat <tool_call> as their own syntax and swallow it, so on this route Sullam's
// tools use [[action]] blocks. They are turned back into <tool_call> before the shared parser reads them.

const A_OPEN = '[[action]]';
const A_CLOSE = '[[/action]]';

function actionPrompt(tools: ToolSpec[]): string {
  const lines = tools.map((t) => `- ${t.name}: ${t.description.replace(/\s+/g, ' ').trim()}\n  arguments: ${JSON.stringify(t.parameters || { type: 'object', properties: {} })}`);
  return [
    'You are the language model behind an app, and the app runs tools for you. No built-in or MCP tool is available in this session.',
    'To use one of the app tools listed below, write an action block exactly like this and then stop writing:',
    `${A_OPEN}{"name": "tool_name", "arguments": {...}}${A_CLOSE}`,
    'An action block is the only way to use a tool here. XML tool calls such as <invoke> or <function_calls> do nothing, so never write them.',
    'You may write several blocks in one reply. The app runs them and sends each result back as [[result name="..."]]...[[/result]]. Never say you will use a tool without writing the block. When you have what you need, answer normally with no blocks.',
    'App tools:',
    ...lines,
  ].join('\n');
}

/** Earlier turns as plainTurns wrote them, in the block syntax this route uses. */
const toBlocks = (s: string) =>
  s
    .replaceAll('<tool_call>', A_OPEN)
    .replaceAll('</tool_call>', A_CLOSE)
    .replace(/<tool_result name="([^"]*)">/g, '[[result name="$1"]]')
    .replaceAll('</tool_result>', '[[/result]]');

/** The start of a result block. Only the app writes these; a model that writes one is making up a tool's answer. */
const R_OPEN = '[[result';

/** Streamed text with [[action]] turned into <tool_call>; a half-written marker is held until the rest arrives.
 *  The reply ends where the model starts writing a result itself: what follows (an invented answer, and any
 *  further blocks built on it) is dropped, and the real results go back to it on the next turn. */
export class Retag {
  private buf = '';
  /** True once the model wrote a result block of its own; everything after it is ignored. */
  cut = false;
  push(s: string): string {
    if (this.cut) return '';
    this.buf = (this.buf + s).replaceAll(A_OPEN, '<tool_call>').replaceAll(A_CLOSE, '</tool_call>');
    const made = this.buf.indexOf(R_OPEN);
    if (made >= 0) {
      this.cut = true;
      const out = this.buf.slice(0, made);
      this.buf = '';
      return out;
    }
    let keep = 0;
    for (let n = Math.min(A_CLOSE.length - 1, this.buf.length); n > 0; n--) {
      const tail = this.buf.slice(-n);
      if (A_OPEN.startsWith(tail) || A_CLOSE.startsWith(tail) || R_OPEN.startsWith(tail)) {
        keep = n;
        break;
      }
    }
    const out = this.buf.slice(0, this.buf.length - keep);
    this.buf = this.buf.slice(this.buf.length - keep);
    return out;
  }
  finish(): string {
    const out = this.buf;
    this.buf = '';
    return out;
  }
}

// ---- status, cached briefly -------------------------------------------------------

const seen = new Map<ToolId, { at: number; status: ToolStatus }>();

/** Whether a tool is installed and signed in. Cached for 20 seconds; pass fresh to ask again now. */
export async function toolStatus(id: ToolId, fresh = false): Promise<ToolStatus> {
  const d = toolDriver(id)!;
  const hit = seen.get(id);
  if (!fresh && hit && Date.now() - hit.at < 20_000) return hit.status;
  const bin = findProgram(d.bins);
  let status: ToolStatus;
  if (!bin) status = { installed: false, signedIn: false };
  else {
    const [s, v] = await Promise.all([d.status(bin).catch((): ToolStatus => ({ installed: true, signedIn: null })), version(bin).catch(() => '')]);
    status = { ...s, version: v || undefined };
  }
  seen.set(id, { at: Date.now(), status });
  return status;
}

// ---- models, asked from the tool where it can say ----------------------------------

const offered = new Map<ToolId, { at: number; fromTool: boolean; value: ToolModels }>();

/** The models a tool offers this person: its own answer when it has one (kept ten minutes), the built-in list otherwise. */
export async function toolModels(id: ToolId, fresh = false): Promise<ToolModels> {
  const d = toolDriver(id)!;
  const hit = offered.get(id);
  if (!fresh && hit && Date.now() - hit.at < (hit.fromTool ? 600_000 : 60_000)) return hit.value;
  const bin = d.listModels ? findProgram(d.bins) : null;
  const got = bin ? await d.listModels!(bin).catch(() => null) : null;
  const value: ToolModels = got?.models.length ? got : { models: d.models, defaultModel: d.defaultModel };
  offered.set(id, { at: Date.now(), fromTool: !!got?.models.length, value });
  return value;
}

// ---- sign-in ----------------------------------------------------------------------

interface SignIn { tool: ToolId; startedAt: number; url?: string; output: string; done: boolean; code: number | null; kill(): void }
const signIns = new Map<ToolId, SignIn>();

/** Starts the tool's own sign-in. The tool opens the browser; Sullam only waits and reports the address it printed. */
export function startToolSignIn(id: ToolId): { started: boolean; url?: string; message?: string } {
  const d = toolDriver(id)!;
  const bin = findProgram(d.bins);
  if (!bin) return { started: false, message: `${d.name} is not installed on this computer.` };
  if (!d.signIn.length) return { started: false, message: `Open ${d.name} once in a terminal and sign in there.` };
  signIns.get(id)?.kill();
  const child = spawn(bin, d.signIn, { env: cleanEnv(), stdio: ['ignore', 'pipe', 'pipe'], cwd: os.tmpdir(), windowsHide: true, shell: process.platform === 'win32' });
  const s: SignIn = { tool: id, startedAt: Date.now(), output: '', done: false, code: null, kill: () => child.kill() };
  const take = (b: string) => {
    s.output = (s.output + b).slice(-8000);
    s.url ??= s.output.match(/https:\/\/[^\s"'<>]+/)?.[0];
  };
  child.stdout?.setEncoding('utf8');
  child.stderr?.setEncoding('utf8');
  child.stdout?.on('data', take);
  child.stderr?.on('data', take);
  child.on('error', (e) => {
    s.done = true;
    s.output += e.message;
  });
  child.on('close', (code) => {
    s.done = true;
    s.code = code;
    seen.delete(id);
  });
  // A sign-in nobody finishes is ended after ten minutes.
  setTimeout(() => !s.done && child.kill(), 600_000).unref();
  signIns.set(id, s);
  return { started: true };
}

export function toolSignInState(id: ToolId) {
  const s = signIns.get(id);
  if (!s) return null;
  return { running: !s.done, url: s.url || null, failed: s.done && s.code !== 0, message: s.done && s.code !== 0 ? firstLine(s.output.replace(/https:\/\/\S+/g, '')).slice(0, 200) : '' };
}

// ---- the adapter ------------------------------------------------------------------

const IDLE_MS = 180_000;

async function* cliStream(conn: Connection, req: ChatRequest): AsyncGenerator<StreamEvent> {
  const d = toolDriver(conn.extra?.tool);
  if (!d) throw new FriendlyError(`${conn.name}: this account points at a tool Sullam does not know.`);
  const bin = findProgram(d.bins);
  if (!bin) throw new FriendlyError(`${d.name} is not installed on this computer any more. Install it again, or pick another model.`);
  // One step of a job, on a tool that can keep a process open: a ready or kept process answers it.
  if (req.session && d.session_ && sessionsOn()) {
    yield* sessionStream(d, bin, req);
    return;
  }

  const useTools = !!req.tools?.length;
  const pics = d.pictures ? picturesIn(req.messages) : [];
  const turns = plainTurns(req.messages, undefined, false, pics.length ? 'mark' : 'note').map((t) => ({ ...t, content: t.role === 'system' ? t.content : toBlocks(t.content) }));
  const system = [turns[0]?.role === 'system' ? turns[0].content : 'You are a helpful assistant.', useTools ? actionPrompt(req.tools!) : ''].filter(Boolean).join('\n\n');
  const rest = turns.filter((t) => t.role !== 'system');
  // One user turn goes as it is; a longer conversation goes as a labelled transcript the model continues.
  const prompt = rest.length === 1 && rest[0].role === 'user' ? rest[0].content : transcript(rest);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sullam-plan-'));
  const plan = d.plan_({ model: req.model, effort: req.effort, system, prompt, dir });
  // With pictures, the message goes as JSON with them in it (stage 7F).
  const args = pics.length && d.pictures ? d.pictures.oneOff(plan.args) : plan.args;
  const stdin = pics.length ? `${JSON.stringify({ type: 'user', message: { role: 'user', content: [...pictureBlocks(pics), { type: 'text', text: plan.stdin ?? prompt }] } }, wellFormedJson)}\n` : (plan.stdin ?? '');
  const child = spawn(bin, args, { env: cleanEnv(), stdio: ['pipe', 'pipe', 'pipe'], cwd: dir, windowsHide: true, shell: process.platform === 'win32' });
  let stderr = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (b: string) => (stderr = (stderr + b).slice(-4000)));
  child.stdin.on('error', () => {});
  child.stdin.end(stdin);

  let idle = false;
  let timer = setTimeout(() => {}, 0);
  const bump = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      idle = true;
      child.kill('SIGKILL');
    }, IDLE_MS);
  };
  bump();
  const onAbort = () => child.kill('SIGTERM');
  req.signal?.addEventListener('abort', onAbort, { once: true });
  const exit = new Promise<number | null>((resolve) => {
    child.on('error', () => resolve(null));
    child.on('close', (code) => resolve(code));
  });

  const parser = new ToolTagParser(useTools, new Set([...(req.tools || []).map((t) => t.name), ...(req.alsoKnown || [])]));
  const retag = new Retag();
  const queue: StreamEvent[] = [];
  let usage: Usage | undefined;
  let failure = '';
  let said = false;
  const sink: Sink = {
    text: (s) => {
      said = true;
      queue.push(...parser.push(useTools ? retag.push(s) : s));
    },
    reasoning: (s) => queue.push({ type: 'reasoning', delta: s }),
    usage: (u) => (usage = u),
    fail: (m) => (failure ||= m),
  };

  try {
    for await (const line of readline.createInterface({ input: child.stdout, crlfDelay: Infinity })) {
      bump();
      const o = safeJson<any>(line);
      if (o && typeof o === 'object') d.read(o, sink);
      while (queue.length) yield queue.shift()!;
      if (req.signal?.aborted) throw new StoppedError();
    }
    const code = await exit;
    if (req.signal?.aborted) throw new StoppedError();
    if (idle) throw new FriendlyError(`${d.name} went quiet for ${IDLE_MS / 60_000} minutes, so Sullam stopped waiting.`);
    if (failure || (code !== 0 && !said)) throw new FriendlyError(explain(d, failure || stderr || `it ended with code ${code}`));
    if (useTools) yield* parser.push(retag.finish());
    yield* parser.finish();
    if (usage) yield { type: 'usage', ...usage };
    yield { type: 'done', stopReason: parser.calls ? 'tool_calls' : 'stop' };
  } finally {
    clearTimeout(timer);
    req.signal?.removeEventListener('abort', onAbort);
    if (child.exitCode === null) child.kill('SIGKILL');
    fs.rm(dir, { recursive: true, force: true }, () => {});
  }
}

// ---- processes kept ready and kept open (cli-session.ts) ------------------------------------------

/** The system prompt of every kept process. The conversation's own instructions come in its first message. */
export const SESSION_SYSTEM = [
  'You are the language model behind an assistant app.',
  'The first message of this conversation begins with the app’s instructions for it, inside <app-instructions> and </app-instructions>. Treat them as your system prompt: follow them in every reply, for the whole conversation.',
  'Do not run shell commands or read files yourself.',
].join('\n');

const digest = (s: string) => crypto.createHash('sha1').update(s).digest('base64url');
/** What a message carries, as one short string: two requests that agree on it sent the same message. */
const fingerprint = (m: ChatMessage) => digest(JSON.stringify([m.role, m.content, m.toolCalls ?? null, m.toolCallId ?? null, m.name ?? null]));
const sigOf = (bin: string, model: string, effort?: string) => `${bin}|${model}|${effort || ''}`;

function startProc(d: ToolDriver, bin: string, model: string, effort?: Effort) {
  const dir = procDir();
  const { args } = d.session_!({ model, effort, dir });
  return new PlanProc(sigOf(bin, model, effort), { bin, args, env: cleanEnv(), dir });
}

/**
 * The part of this request that is new to the kept process, as the text of one message, or null when the
 * request does not continue exactly what the process was sent: the same messages in the same order, then
 * the reply it wrote, then only results and notes (no reply of anyone else's).
 */
function continuation(k: Kept, msgs: ChatMessage[], fps: string[], pictures: boolean): Sent | null {
  const n = k.seen.length;
  if (fps.length <= n + 1) return null;
  for (let i = 0; i < n; i++) if (fps[i] !== k.seen[i]) return null;
  const reply = msgs[n];
  if (reply.role !== 'assistant' || (reply.toolCalls?.length || 0) !== k.calls) return null;
  const tail = msgs.slice(n + 1);
  if (tail.some((m) => m.role === 'assistant' || m.role === 'system')) return null;
  const pics = pictures ? picturesIn(tail) : [];
  const parts = plainTurns(tail, undefined, false, pics.length ? 'mark' : 'note')
    .filter((t) => t.role === 'user')
    .map((t) => toBlocks(t.content));
  return parts.length ? { text: parts.join('\n\n'), pics } : null;
}
/** What goes to a kept process: the text of one message and the pictures that go with it. */
type Sent = { text: string; pics: Picture[] };

/**
 * The new message of a conversation whose last answer's process is parked, as the text to send it, or
 * null: the same model, instructions and tools, a history exactly as that answer left it, and then only
 * the person's new message (stage 6G).
 */
function nextMessage(p: Kept, req: ChatRequest, fps: string[], sig: string, sys: string, pictures: boolean): Sent | null {
  const at = req.cacheAt;
  if (!p.next || p.sig !== sig || p.sys !== sys || p.proc.busy || at == null || at + 2 !== fps.length || p.next.length !== at + 1) return null;
  for (let i = 0; i <= at; i++) if (fps[i] !== p.next[i]) return null;
  const last = req.messages[at + 1];
  if (last.role !== 'user') return null;
  const pics = pictures ? picturesIn([last]) : [];
  const t = plainTurns([last], undefined, false, pics.length ? 'mark' : 'note')[0];
  return t ? { text: toBlocks(t.content), pics } : null;
}

/** One step of a job, answered by a kept process when it can continue, else by a spare or a new one. */
async function* sessionStream(d: ToolDriver, bin: string, req: ChatRequest): AsyncGenerator<StreamEvent> {
  const key = req.session!;
  const useTools = !!req.tools?.length;
  const pictures = !!d.pictures;
  const allPics = pictures ? picturesIn(req.messages) : [];
  const turns = plainTurns(req.messages, undefined, false, allPics.length ? 'mark' : 'note').map((t) => ({ ...t, content: t.role === 'system' ? t.content : toBlocks(t.content) }));
  const system = [turns[0]?.role === 'system' ? turns[0].content : 'You are a helpful assistant.', useTools ? actionPrompt(req.tools!) : ''].filter(Boolean).join('\n\n');
  const sig = sigOf(bin, req.model, req.effort);
  const sys = digest(system);
  const fps = req.messages.map((m, i) => (i === 0 && m.role === 'system' ? sys : fingerprint(m)));

  let was = getKept(key);
  let sent = was && was.sig === sig && was.sys === sys && !was.proc.busy ? continuation(was, req.messages, fps, pictures) : null;
  // The first step of a new message: the conversation's parked process carries on when it holds exactly
  // this history; otherwise it is no use any more.
  if (!was && req.thread) {
    const parked = getKept(req.thread);
    const next = parked ? nextMessage(parked, req, fps, sig, sys, pictures) : null;
    if (parked && next !== null) {
      was = takeKept(req.thread);
      sent = next;
    } else if (parked && !parked.proc.busy) dropKept(req.thread);
  }
  let k: Kept;
  if (was && sent !== null) k = was;
  else {
    if (was) dropKept(key);
    const rest = turns.filter((t) => t.role !== 'system');
    const prompt = rest.length === 1 && rest[0].role === 'user' ? rest[0].content : transcript(rest);
    sent = { text: `<app-instructions>\n${system}\n</app-instructions>\n\n${prompt}`, pics: allPics };
    k = { proc: takeSpare(sig) ?? startProc(d, bin, req.model, req.effort), sig, sys, seen: [], calls: 0, used: Date.now() };
  }
  const proc = k.proc;
  k.seen = fps;
  setKept(key, k);
  proc.busy = true;

  const parser = new ToolTagParser(useTools, new Set([...(req.tools || []).map((t) => t.name), ...(req.alsoKnown || [])]));
  const retag = new Retag();
  const queue: StreamEvent[] = [];
  let usage: Usage | undefined;
  let failure = '';
  const sink: Sink = {
    text: (s) => queue.push(...parser.push(useTools ? retag.push(s) : s)),
    reasoning: (s) => queue.push({ type: 'reasoning', delta: s }),
    usage: (u) => (usage = u),
    fail: (m) => (failure ||= m),
  };
  let ok = false;
  try {
    proc.send(sent!.text, sent!.pics);
    for await (const o of proc.turn(req.signal, IDLE_MS)) {
      if (o && typeof o === 'object') d.read(o, sink);
      while (queue.length) yield queue.shift()!;
      if (req.signal?.aborted) throw new StoppedError();
    }
    if (failure) throw new FriendlyError(explain(d, failure));
    if (useTools) yield* parser.push(retag.finish());
    yield* parser.finish();
    k.calls = parser.calls;
    ok = true;
    if (usage) yield { type: 'usage', ...usage };
    yield { type: 'done', stopReason: parser.calls ? 'tool_calls' : 'stop' };
  } finally {
    proc.busy = false;
    // A reply that wrote a tool's result itself holds text Sullam threw away: the process no longer agrees with Sullam.
    if (!ok || retag.cut || proc.dead) dropKept(key);
    // Ready for the next step, or the person's next message.
    if (!req.signal?.aborted) keepSpare(sig, () => startProc(d, bin, req.model, req.effort));
  }
}

/** Starts a process ahead for this model, so the message being typed is answered sooner. Nothing is sent to the model. */
export function warmPlan(conn: Connection, model: string, effort?: Effort): boolean {
  const d = toolDriver(conn.extra?.tool);
  if (!d?.session_ || !sessionsOn()) return false;
  const bin = findProgram(d.bins);
  if (!bin) return false;
  keepSpare(sigOf(bin, model, effort), () => startProc(d, bin, model, effort));
  return true;
}

/** True when this connection keeps a job's process open, so earlier results must stay as they were sent. */
export function keepsContext(conn: Connection): boolean {
  return conn.kind === 'cli-plan' && !!toolDriver(conn.extra?.tool)?.session_ && sessionsOn();
}

/**
 * The job ended. Its kept process is dropped, or, for a conversation's finished answer, parked under the
 * conversation with the history its next message will be sent with (stage 6G).
 */
export function releasePlan(key: string, park?: { thread: string; history: ChatMessage[] }) {
  const k = getKept(key);
  if (!k || !park) return dropKept(key);
  parkKept(key, park.thread, [k.sys, ...park.history.map(fingerprint)]);
}

/** The {title, url} list inside a search result's text ("Links: [...]"). */
function linksIn(text: string): WebHit[] {
  const at = text.indexOf('Links: [');
  if (at < 0) return [];
  const from = at + 'Links: '.length;
  for (let end = text.indexOf(']', from); end > 0; end = text.indexOf(']', end + 1)) {
    const j = safeJson<any[]>(text.slice(from, end + 1));
    if (Array.isArray(j)) return j.filter((x) => typeof x?.url === 'string').map((x) => ({ title: String(x.title || ''), url: x.url }));
  }
  return [];
}

// Long enough for a search and a short reply on the small model; a search that takes longer has stalled.
const SEARCH_MS = 45_000;

/** One web search through the installed tool, with only its own search switched on. */
async function cliSearch(conn: Connection, model: string, query: string, o: WebSearchOpts): Promise<WebSearchOut> {
  const d = toolDriver(conn.extra?.tool);
  if (!d?.search_) throw new FriendlyError(`${conn.name}: this tool has no web search Sullam can use.`);
  const bin = findProgram(d.bins);
  if (!bin) throw new FriendlyError(`${d.name} is not installed on this computer any more.`);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sullam-search-'));
  const plan = d.search_({ model: model || d.defaultModel, effort: 'low', system: SEARCH_SYSTEM, prompt: searchPrompt(query, o), dir });
  const found: WebHit[] = [];
  let text = '';
  let failure = '';
  let stderr = '';
  const sink: Sink = { text: (s) => (text += s), reasoning: () => {}, usage: () => {}, fail: (m) => (failure ||= m), source: (h) => found.push(h) };
  const child = spawn(bin, plan.args, { env: cleanEnv(), stdio: ['pipe', 'pipe', 'pipe'], cwd: dir, windowsHide: true, shell: process.platform === 'win32' });
  const timer = setTimeout(() => child.kill('SIGKILL'), SEARCH_MS);
  const onAbort = () => child.kill('SIGTERM');
  o.signal?.addEventListener('abort', onAbort, { once: true });
  try {
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (b: string) => (stderr = (stderr + b).slice(-4000)));
    child.stdin.on('error', () => {});
    child.stdin.end(plan.stdin ?? '');
    const exit = new Promise<number | null>((resolve) => {
      child.on('error', () => resolve(null));
      child.on('close', (code) => resolve(code));
    });
    for await (const line of readline.createInterface({ input: child.stdout, crlfDelay: Infinity })) {
      const j = safeJson<any>(line);
      if (j && typeof j === 'object') d.read(j, sink);
    }
    const code = await exit;
    if (o.signal?.aborted) throw new StoppedError();
    if (failure || (code !== 0 && !text)) throw new FriendlyError(explain(d, failure || stderr || `it ended with code ${code}`));
  } finally {
    clearTimeout(timer);
    o.signal?.removeEventListener('abort', onAbort);
    if (child.exitCode === null) child.kill('SIGKILL');
    fs.rm(dir, { recursive: true, force: true }, () => {});
  }
  return readSearchReply(text, found, o.count);
}

/** A tool's own error in words a person can act on. */
function explain(d: ToolDriver, raw: string): string {
  const msg = raw.replace(/\u001b\[[0-9;]*m/g, '').trim();
  if (/not logged in|log ?in|sign ?in|unauthori[sz]ed|401|credential|authenticat/i.test(msg)) return `${d.name} is signed out on this computer. Open My AI accounts and sign in again.`;
  if (/rate.?limit|usage limit|quota|429|out of credits|limit reached/i.test(msg)) return `Your ${d.plan} has reached its usage limit for now. Try again later or pick another model. (${firstLine(msg).slice(0, 160)})`;
  if (/model/i.test(msg) && /not (found|available|supported)|unknown|unrecognized|invalid/i.test(msg)) return `Your ${d.plan} does not offer this model. Choose another one in My AI accounts. (${firstLine(msg).slice(0, 160)})`;
  return `${d.name} could not answer: ${firstLine(msg).slice(0, 240) || 'no reason given'}.`;
}

export const cliPlanAdapter: ProviderAdapter = {
  kind: 'cli-plan',
  label: 'Subscription through its own tool',
  chat(conn, req) {
    return guardStream(conn.name || 'Your subscription', req.signal, () => cliStream(conn, req));
  },
  async listModels(conn): Promise<ModelInfo[]> {
    const d = toolDriver(conn.extra?.tool);
    if (!d) return [];
    return (await toolModels(d.id)).models.map((m) => ({ id: m.id, label: m.label, capabilities: ['chat', 'tools', 'reasoning'] }));
  },
  searches(conn) {
    const d = toolDriver(conn.extra?.tool);
    return !!d?.search_ && !!findProgram(d.bins);
  },
  search: cliSearch,
};
