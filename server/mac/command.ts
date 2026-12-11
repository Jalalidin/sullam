// run_command (stage 13): Sullam runs a command line (zsh) on this Mac, as the Claude and Codex apps do.
//
// In the box by default (server/code/sandbox.ts commandProfile): no internet, no other app, no secret
// place, and writing only in the working folder and a temporary one. That holds whatever the command says.
// The working folder is Sullam's own scratch folder for the task, or one of the person's shared folders
// given as cwd. Outside the box (outside: true, for the network, other folders or other apps) a command
// always asks and the card shows it exactly; "Always allow" is offered only for plain commands, by the
// command's start. sudo and the keychain are refused outright.
//
// What runs without asking, at "Free": a command in the box in the scratch folder; in one of the person's
// folders once that folder was allowed (Always allow in this folder). Destructive commands there, and every
// command after the conversation read outside text, ask. At "Ask", every command asks.
//
// Pattern matching here catches honest mistakes, not an attacker: the box is the control for a command in
// it, the outside-text rule for planted instructions, and the person reading the exact command for one
// outside it. The command's starting environment is built fresh, with no secrets in it.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { registerTool, type Place, type ToolContext } from '../agent/tools.ts';
import { outsideSources } from '../agent/outside.ts';
import { cutText, tailText } from '../agent/text.ts';
import { config, rootDir } from '../config.ts';
import { record } from '../ledger.ts';
import { FolderError, SECRET_DIRS, resolvePath } from '../folders/access.ts';
import { commandProfile, runLimited, setup } from '../code/sandbox.ts';
import { macActOn, macLevel } from './level.ts';

const HOME = os.homedir();
const LIMITS = { defaultS: 60, boxedS: 300, outsideS: 600, memoryMb: 1536, outChars: 7000, errChars: 3000 };
export const commandRuns = () => path.join(config.dataDir, 'command-runs');
const safeId = (s: string) => s.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64) || 'run';
const scratchFor = (ctx: Pick<ToolContext, 'jobId' | 'threadId'>) => path.join(commandRuns(), safeId(ctx.jobId || (ctx.threadId ? `chat-${ctx.threadId}` : `run-${crypto.randomUUID()}`)));

// ---- reading a command line -------------------------------------------------------------------------------
/** Splits on ; && || | & and new lines, keeping quoted text whole; each part is a list of words. */
export function parts(command: string): string[][] {
  const out: string[][] = [];
  let words: string[] = [];
  let w = '';
  let q: '"' | "'" | null = null;
  const end = () => {
    if (w) words.push(w);
    w = '';
  };
  const cut = () => {
    end();
    if (words.length) out.push(words);
    words = [];
  };
  for (let i = 0; i < command.length; i++) {
    const c = command[i];
    if (q) {
      if (c === q) q = null;
      else if (c === '\\' && q === '"' && i + 1 < command.length) w += command[++i];
      else w += c;
    } else if (c === '"' || c === "'") q = c;
    else if (c === '\\' && i + 1 < command.length) w += command[++i];
    else if (c === ' ' || c === '\t') end();
    else if (c === ';' || c === '\n' || c === '|' || c === '&') {
      cut();
      if ((c === '|' || c === '&') && command[i + 1] === c) i++;
    } else w += c;
  }
  cut();
  return out;
}
/** The program a part runs: past variables set before it and the wrappers that only start it. */
function program(words: string[]): { name: string; rest: string[] } {
  let i = 0;
  while (i < words.length && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i]) || ['command', 'exec', 'nohup', 'time', 'env', 'nice', 'caffeinate'].includes(words[i]))) i++;
  return { name: path.basename(words[i] || ''), rest: words.slice(i + 1) };
}

const REFUSED = new Set(['sudo', 'su', 'doas', 'passwd', 'security', 'tccutil', 'csrutil', 'spctl', 'dscl', 'chpass', 'systemsetup', 'nvram', 'kextload', 'kmutil', 'fdesetup', 'bless', 'pmset']);
/** Work only another app, a service or the network can do: never run in the box, and asked about outside it. */
const NEEDS_OUTSIDE = new Set(['open', 'osascript', 'launchctl', 'defaults', 'shortcuts', 'automator', 'pbcopy', 'pbpaste', 'screencapture', 'say', 'afplay', 'curl', 'wget', 'ssh', 'scp', 'sftp', 'rsync', 'ftp', 'nc', 'ncat', 'telnet', 'softwareupdate', 'installer', 'kill', 'killall', 'pkill', 'diskutil', 'hdiutil', 'mount', 'umount', 'networksetup', 'scutil', 'mdutil', 'tmutil']);
const NET_SUBCOMMANDS: Record<string, RegExp> = { git: /^(push|pull|fetch|clone|submodule|ls-remote|remote)$/, npm: /^(install|i|ci|add|update|upgrade|publish|login|exec|create|init)$/, npx: /./, pnpm: /^(install|i|add|update|up|dlx|create)$/, yarn: /^(install|add|upgrade|dlx|create)?$/, pip: /^(install|download)$/, pip3: /^(install|download)$/, brew: /./, gem: /^(install|update)$/, cargo: /^(install|add|update|fetch)$/, go: /^(get|install|mod)$/, uv: /^(pip|add|sync|tool|run)$/ };
/** Never "Always allow" for these, even outside the box: they can do anything, send anything, or remove things. */
const NEVER_ALWAYS = new Set(['sh', 'bash', 'zsh', 'fish', 'dash', 'python', 'python3', 'node', 'deno', 'bun', 'perl', 'ruby', 'php', 'osascript', 'swift', 'rm', 'open', 'defaults', 'launchctl', 'kill', 'killall', 'pkill', 'installer', 'softwareupdate', 'diskutil', 'curl', 'wget', 'ssh', 'scp', 'rsync', 'sftp', 'nc', 'xargs', 'find', 'env', 'eval', 'source', 'chmod', 'chown', 'dd', 'mv', 'cp']);
const OPAQUE = /\$\(|`|\beval\b|\bsource\b|(^|[;&|]\s*)\.\s|\b(sh|bash|zsh)\s+-c\b|\bpython3?\s+-c\b|\bnode\s+(-e|--eval|-p)\b|\b(perl|ruby)\s+-e\b|\bxargs\b|\s-exec(dir)?\b|<<|base64\s+(-d|-D|--decode)/;

export interface Plan {
  command: string;
  cwd: string;
  shown: string;
  scratch: boolean;
  boxed: boolean;
  /** The folder's grant, for "Always allow in this folder". */
  grant: string | null;
  opaque: boolean;
  destructive: boolean;
  prefix: string | null;
  refused?: string;
  needsOutside?: string;
}

function secretPathIn(words: string[]): string | null {
  const bad = [config.dataDir, rootDir, path.join(HOME, 'Library', 'Keychains'), '/Library/Keychains', path.resolve(process.execPath, '..', '..', '..')];
  for (const w of words) {
    const p = w.replace(/^~(?=\/|$)/, HOME);
    if (bad.some((b) => p === b || p.startsWith(`${b}/`))) return w;
    if (p.split('/').some((seg) => SECRET_DIRS.has(seg.toLowerCase()))) return w;
  }
  return null;
}

/** What a call would do, worked out once (ToolDef.fix) so the card shows exactly what runs. */
export function planOf(args: any, ctx: ToolContext): Plan {
  const command = String(args?.command ?? '').trim();
  if (!command) throw new Error('Give the command to run.');
  if (command.length > 8000) throw new Error('The command is too long (8,000 characters at most).');
  // Characters a person could not see on the card (control characters, direction overrides) are refused.
  if (/[\u0000-\u0008\u000b-\u001f\u007f‪-‮⁦-⁩​-‏]/.test(command)) throw new Error('The command has characters that do not show on screen; write it plainly.');
  const boxed = args?.outside !== true;
  let cwd: string;
  let shown: string;
  let grant: string | null = null;
  let scratch = false;
  if (args?.cwd) {
    try {
      const r = resolvePath(ctx.user, args.cwd, { write: boxed });
      if (!r.stat?.isDirectory()) throw new Error(`${r.shown} is not a folder.`);
      cwd = r.abs;
      shown = r.shown;
      grant = r.grant.id;
    } catch (e) {
      throw new Error(e instanceof FolderError ? e.message : (e as Error).message);
    }
    if (cwd === HOME || cwd === rootDir || cwd.startsWith(`${rootDir}/`)) throw new Error('Commands do not run in the home folder itself or in Sullam’s own folder; choose a folder inside it.');
  } else {
    cwd = scratchFor(ctx);
    shown = 'Sullam’s working folder for this task';
    scratch = true;
  }
  const ps = parts(command);
  const words = ps.flat();
  const opaque = OPAQUE.test(command);
  let refused: string | undefined;
  let needsOutside: string | undefined;
  let destructive = false;
  if (/with administrator privileges/i.test(command)) refused = 'Sullam does not run anything as an administrator.';
  for (const p of ps) {
    const { name, rest } = program(p);
    if (REFUSED.has(name)) refused = `Sullam does not run ${name}: it needs your password or changes how this Mac protects itself.`;
    if (boxed && NEEDS_OUTSIDE.has(name)) needsOutside ||= `${name} works with another app, a service or the network`;
    const sub = rest.find((x) => !x.startsWith('-')) || '';
    if (boxed && NET_SUBCOMMANDS[name]?.test(sub)) needsOutside ||= `${name} ${sub} needs the network`;
    if ((name === 'rm' && rest.some((x) => /^-[a-zA-Z]*[rRf]/.test(x) || x.includes('*'))) || (name === 'git' && /^(clean|reset)$/.test(sub) && rest.some((x) => /^-(f|-hard|fd|xdf)/.test(x))) || (name === 'find' && rest.includes('-delete'))) destructive = true;
  }
  const secret = secretPathIn(words);
  if (secret) refused = `${secret} is a place Sullam does not touch (keys, sign-ins, or Sullam itself).`;
  const first = ps.length === 1 ? program(ps[0]) : null;
  const prefix = !boxed && !opaque && first && first.name && !NEVER_ALWAYS.has(first.name) && !/[<>]/.test(command) ? [first.name, ...first.rest.filter((x) => !x.startsWith('-')).slice(0, 1)].join(' ') : null;
  return { command, cwd, shown, scratch, boxed, grant, opaque, destructive, prefix, refused, needsOutside };
}

// ---- running it -------------------------------------------------------------------------------------------
const clip = (s: string, n: number) => (s.length > n ? `${cutText(s, Math.floor(n * 0.6))}\n… (${s.length - n} characters cut) …\n${tailText(s, Math.floor(n * 0.4))}` : s);
const BOX_HINT = /Operation not permitted|Permission denied|Could not resolve host|Network is unreachable|nodename nor servname|sandbox/i;

function freshEnv(plan: Plan, tmp: string): Record<string, string> {
  const env: Record<string, string> = {
    PATH: process.env.PATH || '/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin',
    HOME,
    USER: os.userInfo().username,
    LANG: process.env.LANG || 'en_US.UTF-8',
    TMPDIR: `${tmp}/`,
    TERM: 'dumb',
    NO_COLOR: '1',
    GIT_TERMINAL_PROMPT: '0',
    GIT_TEMPLATE_DIR: path.join(tmp, 'git-template'),
    SULLAM_BOX: plan.boxed ? '1' : '0',
  };
  if (plan.boxed) Object.assign(env, { XDG_CACHE_HOME: path.join(tmp, 'cache'), npm_config_cache: path.join(tmp, 'npm'), PIP_CACHE_DIR: path.join(tmp, 'pip'), PYTHONDONTWRITEBYTECODE: '1' });
  else if (process.env.SSH_AUTH_SOCK) env.SSH_AUTH_SOCK = process.env.SSH_AUTH_SOCK;
  return env;
}

export async function runCommand(plan: Plan, o: { timeoutS?: number; signal?: AbortSignal }) {
  fs.mkdirSync(plan.cwd, { recursive: true });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sullam-cmd-'));
  fs.mkdirSync(path.join(tmp, 'git-template'), { recursive: true });
  try {
    let profilePath: string | null = null;
    if (plan.boxed) {
      profilePath = path.join(tmp, 'box.sb');
      const lib = path.join(HOME, 'Library');
      const hidden = [config.dataDir, rootDir, path.join(lib, 'Keychains'), '/Library/Keychains', path.join(lib, 'Mail'), path.join(lib, 'Messages'), path.join(lib, 'Safari'), path.join(lib, 'Cookies'), path.join(lib, 'Application Support'), path.join(lib, 'Containers'), path.join(lib, 'Group Containers'), path.join(lib, 'Calendars'), path.join(lib, 'Accounts'), path.join(lib, 'Mobile Documents', 'com~apple~CloudDocs', '.Trash')].filter((p) => fs.existsSync(p));
      // Keys, sign-ins and credential files, wherever they sit (the same names the file tools refuse).
      const patterns = [...[...SECRET_DIRS].map((d) => `/${d.replace(/[.+]/g, '\\$&')}(/|$)`), '/id_(rsa|dsa|ecdsa|ed25519)$', '\\.(pem|p12|pfx|kdbx|keychain-db|ppk|jks|keystore)$', '/\\.(netrc|npmrc|pypirc|git-credentials|vault-token)$', '/\\.env$', '/\\.(zsh_history|bash_history|sh_history|python_history|node_repl_history|psql_history|mysql_history|sqlite_history|lesshst|viminfo)$'];
      // In the person's own folders git's settings and hooks stay as they are: they could run code later, outside the box.
      fs.writeFileSync(profilePath, commandProfile({ work: plan.cwd, tmp, hidden, hiddenPatterns: patterns, readOnlyInWork: plan.scratch ? [] : ['.git/hooks', '.git/config'] }));
    }
    const limit = Math.min(Math.max(Number(o.timeoutS) || LIMITS.defaultS, 1), plan.boxed ? LIMITS.boxedS : LIMITS.outsideS) * 1000;
    return await runLimited({ bin: '/bin/zsh', args: ['-f', '-c', plan.command], cwd: plan.cwd, env: freshEnv(plan, tmp), timeoutMs: limit, memoryMb: LIMITS.memoryMb, signal: o.signal, profilePath });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

export function registerCommandTool() {
  registerTool({
    name: 'run_command',
    title: { en: 'Run a command on this Mac', ar: 'تشغيل أمر على هذا الماك' },
    description:
      'Runs a zsh command line on this Mac and returns its output. In a closed box by default: no internet, no other apps, no secret files, and writing only in the working folder (Sullam’s own folder for this task, or one of the person’s shared folders given as cwd). For the network, other folders or other apps set outside: true and say why: the person is asked and sees the exact command. No sudo. Prefer the file tools for reading and editing files.',
    parameters: {
      type: 'object',
      properties: {
        command: { type: 'string' },
        cwd: { type: 'string', description: 'A shared folder (or one inside it) to work in; Sullam’s own working folder when left out.' },
        outside: { type: 'boolean', description: 'Run outside the box (network, other folders, other apps). Always asks.' },
        why: { type: 'string', description: 'With outside: what the command needs and why.' },
        timeout_s: { type: 'number', description: 'Seconds before it is stopped: 60 by default, at most 300 in the box and 600 outside.' },
      },
      required: ['command'],
    },
    risk: 'write',
    source: 'core',
    available: () => macActOn() && !!setup()?.box,
    usable: (u) => macLevel(u.id) !== 'off',
    fix: (args, ctx) => ({ ...args, _plan: planOf(args, ctx) }),
    guard: (args) => {
      const p: Plan | undefined = args?._plan;
      if (!p) return 'The command could not be read.';
      if (p.refused) return p.refused;
      if (p.needsOutside) return `This runs only outside the box: ${p.needsOutside}. Ask again with outside: true and why.`;
      if (!p.boxed && !String(args?.why || '').trim()) return 'Say why the command must run outside the box (why).';
      return null;
    },
    resource: (args): Place | null => {
      const p: Plan | undefined = args?._plan;
      if (!p) return null;
      if (!p.boxed) return p.prefix ? { kind: 'command', value: parts(p.command)[0]?.join(' ') || p.prefix, scope: p.prefix, label: { en: `for “${p.prefix} …”`, ar: `لـ «${p.prefix} …»` } } : null;
      // A command that can delete files gets no folder grant: it asks every time.
      if (p.scratch || !p.grant || p.destructive) return null;
      return { kind: 'folder', value: `${p.grant}/`, scope: `${p.grant}/`, label: { en: `in ${p.shown}`, ar: `في ${p.shown}` } };
    },
    asks: (args, ctx) => {
      const p: Plan | undefined = args?._plan;
      if (!p) return 'Sullam asks before it runs a command.';
      if (!p.boxed) return `Runs outside the box${args?.why ? `: ${String(args.why).slice(0, 200)}` : ''}.`;
      if (macLevel(ctx.user.id) !== 'free') return 'You asked Sullam to ask before each command.';
      // The scratch folder holds nothing of the person's: a command there runs without asking, also after outside text.
      if (p.scratch) return null;
      const from = outsideSources(ctx.threadId, ctx.jobId);
      if (from.length) return `This conversation read outside text (${from.slice(0, 3).join(', ')}), so Sullam asks before running a command in your folder.`;
      if (p.destructive) return 'This command can delete or overwrite files in your folder.';
      // The first command in a folder asks; "Always allow in this folder" stops that (toolrun.ts checks the place).
      return `Runs in ${p.shown}.`;
    },
    preview: (args) => {
      const p: Plan | undefined = args?._plan;
      return p ? `Run \`${clip(p.command, 300)}\` ${p.boxed ? 'in the box' : 'outside the box'}, in ${p.shown}` : 'Run a command';
    },
    handler: async (args, ctx) => {
      const p: Plan = args._plan;
      const r = await runCommand(p, { timeoutS: args.timeout_s, signal: ctx.signal });
      const how = r.stopped === 'time' ? ' (stopped: it ran too long)' : r.stopped === 'output' ? ' (stopped: too much output)' : r.stopped === 'memory' ? ' (stopped: it used too much memory)' : r.stopped === 'cancelled' ? ' (stopped by the person)' : '';
      record({ actor: ctx.user.id, actorType: 'agent', action: 'command.ran', subject: ctx.jobId || '', jobId: ctx.jobId || null, summary: `Sullam for ${ctx.user.name}: ran a command ${p.boxed ? 'in the box' : 'outside the box'} in ${p.shown} (exit ${r.exitCode ?? '?'})`, data: { command: p.command.slice(0, 2000), cwd: p.shown, boxed: p.boxed, exit: r.exitCode, ms: r.ms, stopped: r.stopped, out: crypto.createHash('sha256').update(r.stdout + r.stderr).digest('hex').slice(0, 16) } });
      const hint = p.boxed && !r.ok && BOX_HINT.test(r.stderr) ? '\nThe box may have stopped it (no internet, no other folders or apps). If the task needs that, ask again with outside: true and say why.' : '';
      const content = `Exit code ${r.exitCode ?? 'none'}${how} · ${p.boxed ? 'in the box' : 'outside the box'} · ${p.shown}\n${r.stdout ? `--- output ---\n${clip(r.stdout, LIMITS.outChars)}\n` : ''}${r.stderr ? `--- errors ---\n${clip(r.stderr, LIMITS.errChars)}\n` : ''}${!r.stdout && !r.stderr ? '(no output)\n' : ''}${hint}`;
      return { content, summary: `Exit ${r.exitCode ?? '?'}${how}`, isError: !r.ok, data: { exit: r.exitCode, boxed: p.boxed } };
    },
  });
}
