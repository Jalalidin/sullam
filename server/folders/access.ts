// Which paths Sullam may touch on this computer. A path must resolve, with symbolic links followed,
// inside a folder the person shared, or (stage 13) inside their home folder once they let Sullam act on
// this Mac. Folders and files that hold keys, passwords or sign-ins are refused by name wherever they
// sit, and so are the system's own folders and Sullam's data folder. Nothing is changed inside a .git
// folder, an app or Sullam's own code; the folders macOS guards (Desktop, Documents, Downloads, iCloud
// Drive) are reached through the home folder only after the person checked them at the Mac.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { nameProblem, showName } from '../invisible.ts';
import { fileURLToPath } from 'node:url';
import { config, rootDir } from '../config.ts';
import { getSetting, setSetting } from '../db.ts';
import { macLevel } from '../mac/level.ts';
import type { User } from '../policy.ts';
import { listGrants, type Grant } from './store.ts';

export class FolderError extends Error {
  constructor(
    message: string,
    public status = 400,
  ) {
    super(message);
  }
}

const HOME = os.homedir();
const FOLD = process.platform === 'darwin' || process.platform === 'win32';
const key = (p: string) => (FOLD ? p.toLowerCase() : p);
const real = (p: string) => {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return null;
  }
};
export const inside = (child: string, parent: string) => {
  const c = key(child);
  const p = key(parent);
  return c === p || c.startsWith(p.endsWith(path.sep) ? p : p + path.sep);
};

/** Folders that hold keys, tokens and sign-ins, refused by name wherever they sit. */
export const SECRET_DIRS = new Set(['.ssh', '.gnupg', '.aws', '.azure', '.kube', '.docker', '.password-store', '.1password', 'keychains', 'keyrings', '.codex', '.claude', '.gemini', '.grok', '.copilot', '.config', 'gcloud', '.terraform.d', '.oci', '.zsh_sessions', '.mozilla', '.thunderbird', '.m2', '.gradle']);
/** Files that hold keys, tokens and sign-ins. */
export const SECRET_FILES = [
  /^\.env(\.(?!example$|sample$|template$|dist$)[\w.-]+)?$/i,
  /^id_(rsa|dsa|ecdsa|ed25519)$/i,
  /\.(pem|p12|pfx|keychain|keychain-db|kdbx|jks|keystore|ppk|gpg)$/i,
  /^(\.netrc|\.npmrc|\.pypirc|\.git-credentials|\.vault-token|\.htpasswd|credentials|credentials\.json|auth\.json|token\.json)$/i,
  /service[-_]?account.*\.json$/i,
  // Database and package sign-ins, and Terraform's state and variables, which keep passwords and keys in plain text.
  // (A key file is refused by what it holds, holdsKey below: ".key" is also how Keynote saves a presentation.)
  /^(\.pgpass|\.my\.cnf|\.mylogin\.cnf|credentials\.toml)$/i,
  /\.(tfstate|tfstate\.backup|tfvars|tfvars\.json)$/i,
  // A shell's start-up files run on every new terminal; its history holds what was typed, passwords included.
  /^\.(zshrc|zshenv|zprofile|zlogin|zlogout|bashrc|bash_profile|bash_login|bash_logout|profile|inputrc|bash_history|zsh_history|sh_history|python_history|node_repl_history|psql_history|mysql_history|sqlite_history|lesshst|viminfo)$/i,
];
/** Never walked into while listing or searching: heavy and of no use to a person. */
const SKIP_DIRS = new Set(['node_modules', '__pycache__', '.git', '.svn', '.hg', '.venv', 'venv', '.next', '.cache', 'dist-newstyle']);
/** Folders that are one thing to a person (an app, a photo library): not walked into, and nothing is changed inside them. */
const BUNDLE = /\.(app|appex|framework|bundle|kext|plugin|prefpane|xpc|photoslibrary|musiclibrary|tvlibrary|photolibrary)$/i;

export const secretName = (name: string) => SECRET_DIRS.has(name.toLowerCase()) || SECRET_FILES.some((r) => r.test(name));
/**
 * A path whose parts name something Sullam never opens: a secret folder or file, or a repository's own settings
 * (.git/config), which can hold a token in a remote's address.
 */
export const secretPath = (segs: string[]) => segs.some((seg, i) => !!seg && (secretName(seg) || (seg.toLowerCase() === '.git' && segs[i + 1]?.toLowerCase() === 'config')));

let roots: { refused: string[]; allowed: string[] } | null = null;
/** The system's folders, the per-user Library (apart from cloud drives) and Sullam's own data. */
function systemRoots() {
  if (roots) return roots;
  const lib = path.join(HOME, 'Library');
  // Linux too: the kernel's own places (/proc, /sys), what runs now (/run), the administrator's home and the boot files.
  const refused = [config.dataDir, lib, '/System', '/Library', '/private/etc', '/private/var', '/etc', '/var', '/usr', '/bin', '/sbin', '/dev', '/cores', '/opt', '/Applications', '/proc', '/sys', '/run', '/root', '/boot'];
  const allowed = [path.join(lib, 'CloudStorage'), path.join(lib, 'Mobile Documents')];
  roots = { refused: [...new Set(refused.flatMap((p) => [p, real(p) || p]))], allowed: [...new Set(allowed.flatMap((p) => [p, real(p) || p]))] };
  return roots;
}
export function systemPlace(abs: string) {
  const r = systemRoots();
  return r.refused.some((x) => inside(abs, x)) && !r.allowed.some((x) => inside(abs, x));
}
/** Folders that hold everyone's homes, disks or served sites: never shared whole, though a folder inside one may be. */
const EVERYONES = ['/home', '/Users', '/mnt', '/media', '/srv', '/Volumes'];
export const everyonesPlace = (abs: string) => EVERYONES.some((x) => abs === x || abs === (real(x) || x));

// ---- the whole home folder (stage 13) ---------------------------------------------------------------------
const HOME_REAL = real(HOME) || HOME;
/** The home folder as one more grant, named "~" so paths show as "~/Documents/plan.md". */
export const homeGrant = (userId: string): Grant => ({ id: 'home', user_id: userId, path: HOME_REAL, name: '~', can_write: true, created_at: '' });
/** Whether this person's tools reach their whole home folder: once they let Sullam act on this Mac. */
export const homeOn = (userId: string) => macLevel(userId) !== 'off';
/** The folders a person's tools may use: those they shared, then their home folder when it is on. */
export function grantsFor(userId: string): Grant[] {
  const gs = listGrants(userId);
  if (homeOn(userId) && !gs.some((g) => key(g.path) === key(HOME_REAL))) gs.push(homeGrant(userId));
  return gs;
}

/** Folders macOS asks about before an app may read them. Reached through the home folder only after a check at the Mac. */
export const GUARDED = [
  { id: 'desktop', rel: 'Desktop', en: 'Desktop', ar: 'سطح المكتب' },
  { id: 'documents', rel: 'Documents', en: 'Documents', ar: 'المستندات' },
  { id: 'downloads', rel: 'Downloads', en: 'Downloads', ar: 'التنزيلات' },
  { id: 'icloud', rel: path.join('Library', 'Mobile Documents'), en: 'iCloud Drive', ar: 'iCloud Drive' },
] as const;
export type GuardedId = (typeof GUARDED)[number]['id'];
export type GuardedState = 'allowed' | 'denied' | 'unchecked';
const GUARDED_KEY = 'mac.files.guarded';
export const guardedPath = (g: (typeof GUARDED)[number]) => path.join(HOME_REAL, g.rel);
export function guardedState(): Record<GuardedId, GuardedState> {
  const v = getSetting<Record<string, string>>(GUARDED_KEY, {}) || {};
  return Object.fromEntries(GUARDED.map((g) => [g.id, v[g.id] === 'allowed' || v[g.id] === 'denied' ? v[g.id] : 'unchecked'])) as Record<GuardedId, GuardedState>;
}
export const setGuardedState = (states: Partial<Record<GuardedId, GuardedState>>) => setSetting(GUARDED_KEY, { ...guardedState(), ...states });
/** The guarded folder a path is in, when macOS has not been answered for it, or null. */
export function unguarded(abs: string) {
  const st = guardedState();
  const g = GUARDED.find((x) => inside(abs, guardedPath(x)));
  return g && st[g.id] !== 'allowed' ? { ...g, state: st[g.id] } : null;
}
const guardedText = (g: NonNullable<ReturnType<typeof unguarded>>) =>
  g.state === 'denied'
    ? `macOS does not let Sullam into ${g.en}. The person can allow it in System Settings → Privacy & Security → Files and Folders → Sullam, or share a folder there with + → Add a folder.`
    : `Sullam has not been let into ${g.en} yet: macOS asks the first time. The person presses Check folders in Settings → Tools and access at the Mac, or shares a folder there with + → Add a folder.`;

/**
 * Files that other programs run by themselves, without the person choosing to run them: a shell's start-up
 * files, a folder's environment (direnv), an editor's tasks and settings, git and CI hooks, a package's install
 * scripts, Python's start-up files, and the Mac's login items. A change to one is always the person's to look
 * at (server/folders/tools.ts, ToolDef.holds).
 */
const AUTO_RUN_NAME = /^(\.bashrc|\.bash_profile|\.bash_login|\.bash_logout|\.profile|\.zshrc|\.zshenv|\.zprofile|\.zlogin|\.zlogout|\.envrc|package\.json|\.yarnrc|\.yarnrc\.yml|\.pre-commit-config\.ya?ml|\.gitlab-ci\.yml|sitecustomize\.py|usercustomize\.py|conftest\.py|.+\.pth|.+\.command)$/i;
const AUTO_RUN_DIRS = [['.vscode'], ['.husky'], ['.github', 'workflows'], ['.circleci'], ['launchagents'], ['launchdaemons'], ['.config', 'fish'], ['.config', 'autostart']];
export function autoRuns(p: string): boolean {
  const segs = p.split(/[\\/]+/).filter(Boolean).map((x) => x.toLowerCase());
  if (AUTO_RUN_NAME.test(segs[segs.length - 1] || '')) return true;
  const dirs = segs.slice(0, -1);
  return AUTO_RUN_DIRS.some((d) => dirs.some((_, i) => d.every((x, j) => dirs[i + j] === x)));
}

/** Why nothing may be changed at this path, or null: inside a .git folder, an app, or Sullam's own code. */
function unchangeable(abs: string) {
  const segs = abs.split(path.sep);
  if (segs.some((x) => x.toLowerCase() === '.git')) return 'Sullam does not change files inside a .git folder.';
  if (segs.some((x) => BUNDLE.test(x))) return 'Sullam does not change what is inside an app or a library like Photos.';
  const code = real(rootDir) || rootDir;
  if (inside(abs, code)) return 'Sullam does not change its own program files.';
  return null;
}

const SECRET_REASON = 'Sullam does not open folders or files that hold keys, passwords or sign-ins';

/** Checks a folder the person wants to share. Returns its real path and a name for it. */
export function grantable(raw: string): { path: string; name: string } {
  let s = String(raw || '').trim();
  if (s.startsWith('file://')) s = fileURLToPath(s);
  if (s === '~' || s.startsWith('~/')) s = path.join(HOME, s.slice(1));
  if (!path.isAbsolute(s)) throw new FolderError('Give the full path of the folder.');
  const p = real(s);
  if (!p) throw new FolderError('That folder does not exist on this computer.', 404);
  if (!fs.statSync(p).isDirectory()) throw new FolderError('That is a file, not a folder. Choose the folder it is in.');
  if (p === path.parse(p).root) throw new FolderError('The whole disk cannot be shared. Choose a folder.');
  if (everyonesPlace(p)) throw new FolderError('That folder holds everyone’s folders or disks; it cannot be shared whole. Choose the folder you mean inside it.');
  if (systemPlace(p)) throw new FolderError(inside(p, config.dataDir) ? "That is Sullam's own data folder; it cannot be shared." : 'That is a system folder; it cannot be shared. Choose one of your own folders.', 403);
  if (secretPath(p.split(path.sep))) throw new FolderError(`${SECRET_REASON}.`, 403);
  return { path: p, name: path.basename(p) || p };
}

export interface Resolved {
  grant: Grant;
  abs: string;
  rel: string;
  /** "Documents/Reports/plan.md": the folder's name, then the path inside it. */
  shown: string;
  stat: fs.Stats | null;
}

export const shownPath = (g: Grant, rel: string) => (rel ? `${g.name}/${rel.split(path.sep).join('/')}` : g.name);

/**
 * Turns what the model or the person wrote into a real path inside a shared folder: an absolute path,
 * "~/…", or a path that starts with a shared folder's name ("Documents/notes.md"). With one shared
 * folder, a bare relative path is read inside it.
 */
export function resolvePath(u: User, raw: unknown, o: { write?: boolean } = {}): Resolved {
  const grants = grantsFor(u.id);
  if (!grants.length) throw new FolderError('No folder on this computer is shared with Sullam yet. The person adds one with + → Add a folder, or under Settings → Tools and access.', 404);
  const names = grants.map((g) => `"${g.name}"`).join(', ');
  let s = String(raw ?? '')
    .trim()
    .replace(/^["'`]+|["'`]+$/g, '');
  if (!s) throw new FolderError(`Give a path inside a shared folder: ${names}.`);
  if (s.startsWith('file://')) s = fileURLToPath(s);
  if (s === '~' || s.startsWith('~/')) s = path.join(HOME, s.slice(1));
  let cand: string;
  if (path.isAbsolute(s)) cand = path.resolve(s);
  else {
    const segs = s.split(/[\\/]+/).filter((x) => x && x !== '.');
    const named = grants.filter((g) => g.name.toLowerCase() === (segs[0] || '').toLowerCase());
    if (named.length === 1) cand = path.join(named[0].path, ...segs.slice(1));
    else if (grants.length === 1) cand = path.join(grants[0].path, ...segs);
    else {
      const found = grants.map((g) => path.join(g.path, ...segs)).find((p) => fs.lstatSync(p, { throwIfNoEntry: false }));
      if (!found) throw new FolderError(`Say which shared folder: start the path with its name (${names}), e.g. "${grants[0].name}/${segs.join('/')}".`);
      cand = found;
    }
  }
  // Follow links on the part that exists, so a link cannot lead out of the folder.
  let base = cand;
  const rest: string[] = [];
  let st = fs.lstatSync(base, { throwIfNoEntry: false });
  while (!st) {
    const up = path.dirname(base);
    if (up === base) break;
    rest.unshift(path.basename(base));
    base = up;
    st = fs.lstatSync(base, { throwIfNoEntry: false });
  }
  const realBase = real(base);
  if (!realBase) throw new FolderError(`${s} is a broken link.`);
  const abs = path.join(realBase, ...rest);
  // The most specific folder decides: one the person shared inside their home folder keeps its own settings.
  const grant = [...grants].sort((a, b) => b.path.length - a.path.length).find((g) => inside(abs, g.path));
  if (!grant) throw new FolderError(`${s} is outside the folders shared with Sullam (${names}).`, 403);
  const rel = path.relative(grant.path, abs);
  const segs = rel ? rel.split(path.sep) : [];
  if (secretPath(segs) || systemPlace(abs)) throw new FolderError(`${SECRET_REASON}, or system and Sullam data folders: ${shownPath(grant, rel)} is refused.`, 403);
  if (grant.id === 'home') {
    const g = unguarded(abs);
    if (g) throw new FolderError(guardedText(g), 403);
  }
  if (o.write && !grant.can_write) throw new FolderError(`"${grant.name}" is shared read-only. The person can allow changes under Settings → Tools and access.`, 403);
  // A name Sullam is to make may hold no character nobody sees: one can make a card show another name or
  // another kind of file than the one written (server/invisible.ts). Names already there are shown marked.
  if (o.write)
    for (const seg of rest) {
      const p = nameProblem(seg);
      if (p) throw new FolderError(`The name ${showName(seg)} holds a character nobody sees (${p.char}), so nothing was written. Give the name without it.`, 400);
    }
  if (o.write) {
    const why = unchangeable(abs);
    if (why) throw new FolderError(why, 403);
  }
  return { grant, abs, rel, shown: showName(shownPath(grant, rel)), stat: rest.length ? null : fs.statSync(abs, { throwIfNoEntry: false }) || null };
}

/** True when a file's opening holds a private key, whatever it is called. */
export const holdsKey = (head: Buffer) => /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/.test(head.toString('latin1'));

export interface Entry {
  abs: string;
  name: string;
  dir: boolean;
  size: number;
  mtime: number;
}

/** What a person would see in the folder: no hidden items, no key folders, no links. */
export function listDir(abs: string): Entry[] {
  const out: Entry[] = [];
  for (const d of fs.readdirSync(abs, { withFileTypes: true })) {
    if (d.name.startsWith('.') || d.isSymbolicLink() || secretName(d.name)) continue;
    if (!d.isDirectory() && !d.isFile()) continue;
    const p = path.join(abs, d.name);
    const s = fs.statSync(p, { throwIfNoEntry: false });
    if (s) out.push({ abs: p, name: d.name, dir: d.isDirectory(), size: s.size, mtime: s.mtimeMs });
  }
  return out.sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
}

/** Walks folders breadth first and stops at the limits. visit() returns false to stop early. */
export function walk(starts: string[], visit: (e: Entry) => boolean | void, o: { maxEntries?: number; ms?: number; signal?: AbortSignal; skip?: (abs: string) => boolean } = {}) {
  const maxEntries = o.maxEntries ?? 40_000;
  const until = Date.now() + (o.ms ?? 4000);
  const queue = [...starts];
  let seen = 0;
  while (queue.length) {
    if (seen >= maxEntries || Date.now() > until || o.signal?.aborted) return { seen, complete: false };
    const dir = queue.shift()!;
    let list: fs.Dirent[];
    try {
      list = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const d of list) {
      if (d.name.startsWith('.') || d.isSymbolicLink() || secretName(d.name)) continue;
      const p = path.join(dir, d.name);
      if (d.isDirectory()) {
        if (SKIP_DIRS.has(d.name) || BUNDLE.test(d.name) || systemPlace(p) || o.skip?.(p)) continue;
        queue.push(p);
      } else if (!d.isFile()) continue;
      seen++;
      const s = fs.statSync(p, { throwIfNoEntry: false });
      if (s && visit({ abs: p, name: d.name, dir: d.isDirectory(), size: s.size, mtime: s.mtimeMs }) === false) return { seen, complete: false };
    }
  }
  return { seen, complete: true };
}

export const sizeText = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : n >= 1024 ? `${Math.round(n / 1024)} KB` : `${n} bytes`);
export const dayText = (ms: number) => new Date(ms).toISOString().slice(0, 10);
