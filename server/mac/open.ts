// mac_open (stage 13): open a file in its app, an installed app, or a web address in the person's browser,
// on this Mac. Opening runs without asking at "Free" for a document, an ordinary app, or an address the
// person gave or a search returned; it asks at "Ask every time", for an app that changes the Mac's settings
// or runs programs, for an address Sullam built itself, and in a conversation that read outside text.
// Programs, scripts, installers and profiles are never opened this way: that would be running them.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { knownAddress } from '../agent/addresses.ts';
import { outsideSources } from '../agent/outside.ts';
import { registerTool, type ToolContext } from '../agent/tools.ts';
import { FolderError, resolvePath } from '../folders/access.ts';
import { macActOn, macLevel } from './level.ts';

/** Kinds of file that run something when opened, install something, or point somewhere else. */
const RUNS = /\.(app|command|tool|sh|bash|zsh|csh|ksh|fish|py|rb|pl|php|js|mjs|terminal|scpt|scptd|applescript|workflow|action|shortcut|pkg|mpkg|dmg|iso|mobileconfig|configprofile|prefpane|kext|plugin|saver|qlgenerator|webloc|inetloc|fileloc|url|jar|exe|bat|cmd|ps1|osax|service|definition|wflow)$/i;
/** Apps that change the Mac's settings or run programs: opening one always asks. */
const CAREFUL = new Set(['terminal', 'iterm', 'iterm2', 'script editor', 'automator', 'shortcuts', 'installer', 'keychain access', 'system settings', 'system preferences', 'activity monitor', 'disk utility', 'migration assistant', 'boot camp assistant', 'console', 'directory utility', 'ticket viewer', 'warp', 'ghostty', 'kitty', 'alacritty', 'hyper']);
/** Never opened by Sullam: itself. */
const NEVER = new Set(['sullam']);

const appDirs = () => ['/Applications', '/Applications/Utilities', '/System/Applications', '/System/Applications/Utilities', path.join(os.homedir(), 'Applications')];

export interface OpenPlan {
  kind: 'url' | 'file' | 'app';
  target: string;
  shown: string;
  careful?: boolean;
}

/** What would be opened, or a reason it cannot be. */
export function planOpen(a: any, ctx: Pick<ToolContext, 'user'>): OpenPlan | string {
  const given = ['url', 'path', 'app'].filter((k) => typeof a?.[k] === 'string' && a[k].trim());
  if (given.length !== 1) return 'Give exactly one of url, path or app.';
  if (a.url) {
    let u: URL;
    try {
      u = new URL(String(a.url).trim());
    } catch {
      return 'That is not a web address.';
    }
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return 'Only web addresses (http or https) are opened this way.';
    if (u.username || u.password) return 'Sullam does not open an address with a name or password in it.';
    return { kind: 'url', target: u.toString(), shown: u.toString().slice(0, 200) };
  }
  if (a.path) {
    let r;
    try {
      r = resolvePath(ctx.user, a.path);
    } catch (e) {
      if (e instanceof FolderError) return e.message;
      throw e;
    }
    if (!r.stat) return `${r.shown} does not exist.`;
    if (RUNS.test(r.abs)) return `${r.shown} would run or install something when opened; Sullam does not open programs, scripts or installers. The person can open it in Finder.`;
    if (r.stat.isFile() && r.stat.mode & 0o111) return `${r.shown} is a program; Sullam does not open programs.`;
    return { kind: 'file', target: r.abs, shown: r.shown };
  }
  const name = String(a.app)
    .trim()
    .replace(/\.app$/i, '');
  if (!name || /[/\\]/.test(name)) return 'Give the app’s name, e.g. "Numbers".';
  if (NEVER.has(name.toLowerCase())) return 'Sullam does not open itself.';
  const hit = findApp(name);
  if (hit) return { kind: 'app', target: hit.path, shown: hit.name, careful: CAREFUL.has(name.toLowerCase()) };
  return `No app called "${name}" is installed in the Applications folders.`;
}

/** An installed app by its name (without .app), in the Applications folders. */
export function findApp(name: string): { path: string; name: string } | null {
  // Finder lives with the system's own services, not in an Applications folder.
  if (name.toLowerCase() === 'finder' && fs.existsSync('/System/Library/CoreServices/Finder.app')) return { path: '/System/Library/CoreServices/Finder.app', name: 'Finder' };
  for (const dir of appDirs()) {
    let names: string[] = [];
    try {
      names = fs.readdirSync(dir);
    } catch {
      continue;
    }
    const hit = names.find((n) => n.toLowerCase() === `${name.toLowerCase()}.app`);
    if (hit) return { path: path.join(dir, hit), name: hit.replace(/\.app$/, '') };
  }
  return null;
}

const OPEN = () => process.env.SULLAM_MAC_OPEN || '/usr/bin/open';

export function registerOpenTool() {
  registerTool({
    name: 'mac_open',
    title: { en: 'Open on this Mac', ar: 'فتح على هذا الماك' },
    description:
      'Opens something on this Mac for the person to see: a file in its own app (path), an installed app (app), or a web address in their browser (url). Give exactly one. ' +
      'Programs, scripts and installers are not opened. Use read_file or read_page to read something yourself.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'A file or folder, e.g. "~/Documents/plan.pdf".' },
        app: { type: 'string', description: 'An installed app by name, e.g. "Numbers".' },
        url: { type: 'string', description: 'A web address (http or https).' },
      },
    },
    risk: 'write',
    source: 'core',
    outside: false,
    available: () => macActOn(),
    usable: (u) => macLevel(u.id) !== 'off',
    guard: (a, ctx) => {
      const p = planOpen(a, ctx);
      return typeof p === 'string' ? p : null;
    },
    asks: (a, ctx) => {
      const p = planOpen(a, ctx);
      if (typeof p === 'string') return p;
      if (macLevel(ctx.user.id) !== 'free') return 'You chose Ask every time for acting on this Mac.';
      const from = outsideSources(ctx.threadId, ctx.jobId);
      if (from.length) return `This conversation read outside text (${from.slice(0, 3).join(', ')}), so Sullam asks before opening anything.`;
      if (p.kind === 'app' && p.careful) return `${p.shown} can change this Mac’s settings or run programs, so Sullam asks first.`;
      // Nothing from outside was read here (above), so a site the person named covers its pages.
      if (p.kind === 'url' && !knownAddress(ctx.threadId, ctx.jobId, p.target, { wholeSite: true })) return 'This address came from neither you nor a search or page Sullam read.';
      return null;
    },
    preview: (a, ctx) => {
      const p = planOpen(a, ctx);
      if (typeof p === 'string') return 'Open something on this Mac';
      return p.kind === 'url' ? `Open ${p.shown} in your browser` : p.kind === 'app' ? `Open ${p.shown}` : `Open ${p.shown}`;
    },
    handler: async (a, ctx) => {
      const p = planOpen(a, ctx);
      if (typeof p === 'string') return { content: p, isError: true, summary: p.slice(0, 160) };
      const args = p.kind === 'app' ? ['-a', p.target] : [p.target];
      const err = await new Promise<string | null>((resolve) => execFile(OPEN(), args, { timeout: 15_000 }, (e, _o, se) => resolve(e ? String(se || e.message).trim().slice(0, 300) : null)));
      if (err) return { content: `Could not open ${p.shown}: ${err}`, isError: true, summary: `Could not open ${p.shown.slice(0, 80)}`, data: { summary: { en: `Could not open ${p.shown.slice(0, 80)}`, ar: `تعذّر فتح ${p.shown.slice(0, 80)}` } } };
      const what = p.kind === 'url' ? new URL(p.target).hostname.replace(/^www\./, '') : p.shown;
      return {
        content: `Opened ${p.shown}${p.kind === 'url' ? ' in the person’s browser' : ''} on the Mac. Sullam cannot see what it shows; ask the person, or read it with ${p.kind === 'url' ? 'read_page' : 'read_file'}.`,
        summary: `Opened ${what}`,
        data: { summary: { en: `Opened ${what}`, ar: `فتح ${what}` }, opened: { kind: p.kind, shown: p.shown } },
      };
    },
  });
}
