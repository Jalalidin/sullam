// How people get in: the first-run setup that creates the first administrator, email and password
// for local accounts, and the sample people of a demonstration. The organisation's single sign-on
// lives in admin/identity.ts. Password hashes sit in their own table so no user query returns them.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import YAML from 'yaml';
import type { Context, Hono, MiddlewareHandler } from 'hono';
import { config, isLoopbackName, rootDir, DATA_CLASSES } from './config.ts';
import { resetAll } from './lifecycle.ts';
import { all, get, run, now, tx, registerMigration, getSetting, setSetting } from './db.ts';
import { plainEmail } from './invisible.ts';
import { clientOf, createSession, freshBody, endSessions, getActiveUser, getUserById, isActive, listPeople, upsertUser, requireUser, type AppEnv } from './auth.ts';
import { record } from './ledger.ts';
import { isService, type User } from './policy.ts';
import { isDemo } from './demoFlag.ts';
import { workspaceKind, type WorkspaceKind } from './workspace.ts';

registerMigration(
  '001_user_secrets',
  `CREATE TABLE user_secrets (user_id TEXT PRIMARY KEY, password_hash TEXT NOT NULL, set_at TEXT NOT NULL, set_by TEXT, must_change INTEGER NOT NULL DEFAULT 0);`,
);

const scrypt = promisify(crypto.scrypt) as (pw: string, salt: Buffer, len: number, opts: crypto.ScryptOptions) => Promise<Buffer>;
// OWASP's floor for scrypt is N=2^17, r=8, p=1, or a trade-off of equal strength such as N=2^15, r=8, p=3 (#198).
// The second is used: each try holds the same 32 MiB as before, for three times the work, so tries sent together to the
// sign-in page cannot take more memory than they did. A hash made with less work is made again at the next right password.
const COST = { N: 32768, r: 8, p: 3, maxmem: 96 * 1024 * 1024 };
const weaker = (stored: string) => {
  const [, n, r, p] = stored.split('$').map(Number);
  return !(n * r * p >= COST.N * COST.r * COST.p);
};
const LOOPBACK = ['127.0.0.1', 'localhost', '::1'].includes(config.server.host);

// ---- whether only this computer can reach Sullam ----------------------------------------------
// Binding to 127.0.0.1 is not enough to say so: behind a reverse proxy (nginx, Caddy, IIS) Sullam listens on
// 127.0.0.1 and the proxy publishes it at the public address. So the public address has to be this computer
// too, and a request has to have come straight here: not through a proxy, and not by another name.
const loopbackUrl = (u: string) => {
  try {
    return isLoopbackName(new URL(u).hostname);
  } catch {
    return false;
  }
};
/** The desktop app, or a server bound to this computer whose public address is this computer. */
export const localOnly = () => config.desktop || (LOOPBACK && loopbackUrl(config.server.publicUrl));
const FORWARDED = ['forwarded', 'x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto', 'x-real-ip'];
/** Whether this request came straight from this computer, by this computer's name. */
function fromThisComputer(c: Context): boolean {
  if (config.desktop) return true;
  if (FORWARDED.some((h) => c.req.header(h))) return false;
  const host = (c.req.header('host') || '').trim().toLowerCase().replace(/:\d+$/, '');
  return !host || isLoopbackName(host);
}

async function hashPassword(pw: string) {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(pw.normalize('NFKC'), salt, 64, COST);
  return `scrypt$${COST.N}$${COST.r}$${COST.p}$${salt.toString('base64')}$${key.toString('base64')}`;
}
async function checkPassword(pw: string, stored: string | undefined) {
  // An unknown email still costs one hash, so the answer takes the same time either way.
  const [, n, r, p, salt, key] = (stored || `scrypt$${COST.N}$${COST.r}$${COST.p}$${'A'.repeat(22)}==$`).split('$');
  const want = Buffer.from(key || '', 'base64');
  const got = await scrypt(pw.normalize('NFKC'), Buffer.from(salt, 'base64'), want.length || 64, { N: Number(n), r: Number(r), p: Number(p), maxmem: COST.maxmem });
  return !!stored && want.length === got.length && crypto.timingSafeEqual(want, got);
}

export const hasPassword = (userId: string) => !!get('SELECT 1 FROM user_secrets WHERE user_id = ?', userId);
export const mustChangePassword = (userId: string) => !!get<any>('SELECT must_change FROM user_secrets WHERE user_id = ?', userId)?.must_change;

// A temporary password (one an administrator set, or the command line printed) is for choosing a new one. Until
// then, a session made with it may read who it is, choose the new password and sign out; nothing else (#197).
// A program's token is not made with that password, so it is not held here.
const BEFORE_NEW_PASSWORD = new Set(['GET /api/me', 'POST /api/me/password', 'POST /api/auth/logout']);
export const newPasswordFirst: MiddlewareHandler<AppEnv> = async (c, next) => {
  const u = c.get('user');
  if (!u || !c.get('session') || BEFORE_NEW_PASSWORD.has(`${c.req.method} ${c.req.path}`) || !mustChangePassword(u.id)) return next();
  return c.json(
    {
      error: 'Choose a new password first. You signed in with a temporary one.',
      error_ar: 'اختاروا كلمة مرور جديدة أولًا، فقد دخلتم بكلمة مرور مؤقتة.',
      mustChangePassword: true,
    },
    403,
  );
};

// ---- what a password may be (#451) -------------------------------------------------------------------------
// No rules about kinds of characters (NIST SP 800-63B): a password is refused when what a guess tries first makes up
// nearly all of it. Those are words people pick most, runs along the keyboard or the alphabet, a character or a chunk
// said again, years, and the person's and the organisation's own names. Whatever is left must be at least
// LEFT_AT_LEAST characters. A long list of breached passwords is not shipped with Sullam.
const COMMON = [
  'password', 'passw0rd', 'p@ssw0rd', 'p@ssword', 'qwerty', 'azerty', 'admin', 'administrator', 'welcome', 'letmein', 'iloveyou',
  'monkey', 'dragon', 'football', 'baseball', 'soccer', 'sunshine', 'princess', 'superman', 'batman', 'starwars', 'whatever',
  'shadow', 'master', 'trustno1', 'changeme', 'secret', 'default', 'login', 'guest', 'hello', 'freedom', 'summer', 'winter',
  'spring', 'autumn', 'test', 'user', 'office', 'company', 'sullam', 'كلمةالمرور', 'كلمة المرور',
];
const ROWS = ['1234567890', 'qwertyuiop', 'asdfghjkl', 'zxcvbnm', 'abcdefghijklmnopqrstuvwxyz', '1qaz2wsx3edc4rfv5tgb', 'qazwsxedcrfvtgbyhnujmikolp'];
const RUNS = ROWS.flatMap((r) => [r, [...r].reverse().join('')]);
const LEFT_AT_LEAST = 4;
const lower = (s: string) => s.normalize('NFKC').toLowerCase();

/** What is left of a password once the given words, and what a guess tries first, are taken out. */
function leftOf(pw: string, words: string[]): string {
  let s = lower(pw);
  for (const w of [...new Set(words.map(lower))].filter((w) => w.trim().length > 3).sort((a, b) => b.length - a.length)) s = s.split(w).join(' ');
  // A run of three or more along a keyboard row or the alphabet, either way.
  let out = '';
  for (let i = 0; i < s.length; ) {
    let run = 0;
    for (const r of RUNS) {
      const at = r.indexOf(s[i]);
      if (at < 0) continue;
      let n = 0;
      while (i + n < s.length && r[at + n] === s[i + n]) n++;
      run = Math.max(run, n);
    }
    if (run >= 3) {
      out += ' ';
      i += run;
    } else out += s[i++];
  }
  return out
    .replace(/(19|20)\d\d/g, ' ')
    .replace(/(.)\1{2,}/g, ' ')
    .replace(/(.{2,}?)\1+/g, '$1')
    .replace(/\s+/g, '');
}

/** The person's and the organisation's own words: their name, their email and its parts, the organisation's name. */
function ownWords(u?: { email?: string; name?: string; name_ar?: string }, org: string[] = []): string[] {
  const brand = getSetting<{ orgName?: string; orgName_ar?: string }>('branding', {}) || {};
  const names = [u?.name, u?.name_ar, ...org, brand.orgName, brand.orgName_ar].filter((x): x is string => !!x);
  const email = lower(u?.email || '');
  const [local = '', domain = ''] = email.split('@');
  return [...names, ...names.flatMap((n) => n.split(/[\s\p{P}]+/u)), names.map((n) => n.replace(/\s+/g, '')).join(' '), email, local, ...local.split(/[._+-]+/), domain.split('.')[0] || ''];
}

/** Plain-language reason a password is not acceptable, in English and Arabic, or null when it is fine. */
export function passwordProblem(pw: any, u?: { email?: string; name?: string; name_ar?: string }, org: string[] = []): { en: string; ar: string } | null {
  if (typeof pw !== 'string' || pw.length < 10) return { en: 'Use at least 10 characters.', ar: 'استخدموا 10 أحرف على الأقل.' };
  if (pw.length > 200) return { en: 'Use 200 characters or fewer.', ar: 'استخدموا 200 حرف أو أقل.' };
  const email = lower(u?.email || '');
  if (email && lower(pw).includes(email)) return { en: 'Your password cannot contain your email.', ar: 'لا يمكن أن تتضمن كلمة المرور بريدكم الإلكتروني.' };
  if (leftOf(pw, COMMON).length < LEFT_AT_LEAST)
    return {
      en: 'That password is too easy to guess: it is mostly common words, keyboard runs, repeats or a year. A few unrelated words make a good one.',
      ar: 'كلمة المرور هذه سهلة التخمين: معظمها كلمات شائعة أو تسلسل من لوحة المفاتيح أو تكرار أو سنة. بضع كلمات لا رابط بينها تصنع كلمة مرور جيدة.',
    };
  if (leftOf(pw, [...COMMON, ...ownWords(u, org)]).length < LEFT_AT_LEAST)
    return {
      en: "That password is mostly your name, your email or the organisation's name, which are tried first. Choose one without them.",
      ar: 'كلمة المرور هذه معظمها اسمكم أو بريدكم أو اسم المؤسسة، وهي أول ما يُجرَّب. اختاروا كلمة مرور لا تتضمنها.',
    };
  return null;
}

/**
 * Sets a person's password. Hashing takes a moment; `before`, when given, is asked right before the write and
 * may throw, so a check made before the wait is made again after it and nothing is written when it fails.
 */
export async function setPassword(userId: string, pw: string, by: string, mustChange = false, before?: () => void) {
  const hash = await hashPassword(pw);
  before?.();
  run(
    'INSERT INTO user_secrets (user_id, password_hash, set_at, set_by, must_change) VALUES (?,?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET password_hash = excluded.password_hash, set_at = excluded.set_at, set_by = excluded.set_by, must_change = excluded.must_change',
    userId,
    hash,
    now(),
    by,
    mustChange ? 1 : 0,
  );
}

// ---- which ways of signing in are open here ----------------------------------------

export { isDemo };

/**
 * personas: choose a sample person, no password. Only on a demonstration, and only when the server
 *   answers on this computer alone, unless the installation says SULLAM_AUTH_MODE=demo (or both).
 * password: email and password for accounts created here. SULLAM_AUTH_MODE=oidc closes it while single sign-on
 *   is on, and only then (#415): before single sign-on is set up, and after it is turned off (in Settings, or by
 *   `npm run admin -- disable-sso` when the provider is down), an account with a password can still get in.
 */
export function signInWays() {
  const mode = config.auth.mode;
  const personas = mode === 'demo' || mode === 'both' || (mode === 'auto' && isDemo() && localOnly());
  const ssoOn = !!getSetting<{ enabled?: boolean }>('sso_public', {})?.enabled;
  return { personas, password: mode !== 'demo' && (mode !== 'oidc' || !ssoOn), demo: isDemo() };
}

const person = (u: any) => ({ id: u.id, name: u.name, name_ar: u.name_ar, email: u.email, title: u.title, title_ar: u.title_ar, roles: u.roles || [], clearance: u.clearance, locale: u.locale });

/** People who may sign in by choosing their name: sample people on a demonstration, and on the desktop app the owner who set no password. */
export function openAccounts() {
  const people = listPeople().filter((u) => u.source !== 'oidc' && isActive(u));
  if (signInWays().personas) return people.map(person);
  if (config.desktop) return people.filter((u) => !hasPassword(u.id)).map(person);
  return [];
}

// ---- first run ----------------------------------------------------------------------

export const setupNeeded = () => listPeople().length === 0;

/** What the installation is called when one person uses it for themselves. */
const PERSONAL = { name: 'Personal', name_ar: 'شخصي' };
/** One person's own assistant, or a team's. Installations made before this choice existed are teams. */
export { workspaceKind, type WorkspaceKind };

let code: string | null = null;
let codeShown = false;
/**
 * The first administrator needs the code printed in the server log, unless only this computer can reach
 * Sullam (localOnly) and, given a request, it came straight from this computer.
 */
export const setupCodeRequired = (c?: Context) => !config.desktop && (!localOnly() || (!!c && !fromThisComputer(c)));
/** Prints the setup code in the server log, once, when someone may need it. */
export function showSetupCode() {
  if (codeShown) return;
  codeShown = true;
  console.log(`[sullam] not set up yet: open the app to create the first administrator (setup code: ${setupCode()})`);
}

/** The full name of this computer's account, offered at first run on the desktop app ("" when unknown). */
let ownerName: Promise<string> | null = null;
function computerName(): Promise<string> {
  ownerName ??= (async () => {
    try {
      if (process.platform === 'darwin') {
        const { execFile } = await import('node:child_process');
        const { stdout } = await promisify(execFile)('/usr/bin/id', ['-F'], { timeout: 1500 });
        const full = stdout.trim();
        if (full.length > 2) return full.slice(0, 120);
      }
      const os = await import('node:os');
      const user = os.userInfo().username;
      // A short login name ("j", "admin") is not a name to greet someone by.
      return user.length > 2 && !/^(admin|administrator|user|root)$/i.test(user) ? user.charAt(0).toUpperCase() + user.slice(1) : '';
    } catch {
      return '';
    }
  })();
  return ownerName;
}
export function setupCode() {
  code ||= (process.env.SULLAM_SETUP_CODE || crypto.randomBytes(5).toString('hex')).trim();
  return code;
}
const sameText = (a: string, b: string) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

// ---- too many wrong tries ---------------------------------------------------------------------
// One counter for everything guessed at: passwords, the setup code, phone pairing codes and device
// credentials (server/phone). Counts are kept in the database, so a restart does not hand out fresh tries.
//
// A try is counted before the slow check, not after it (reserveTry): tries that arrive together each take
// a slot first, so sending them at once gets no more guesses than sending them one by one. Each try is
// counted under several keys, as its caller chooses: this account from this client, this client whatever
// the account, this account whatever the client.
registerMigration('300_signin_tries', `CREATE TABLE signin_tries (key TEXT PRIMARY KEY, n INTEGER NOT NULL, last_at INTEGER NOT NULL, until INTEGER NOT NULL DEFAULT 0);`);

const WINDOW = 15 * 60_000;
const MAX_TRIES = 5;
/** After the last allowed wrong try: wait 1 minute; each further wrong try doubles it, up to 15 minutes. */
const lockFor = (over: number) => Math.min(WINDOW, 60_000 * 2 ** Math.max(0, over));
/** How long a refused try is told to wait when the tries ahead of it are still being checked. */
const BUSY_WAIT = 2000;

type Tries = { n: number; last_at: number; until: number };
// Tries being checked right now, per key. In memory: a check does not outlive the process.
const checking = new Map<string, number>();

function triesOf(key: string): Tries | null {
  const t = get<Tries>('SELECT n, last_at, until FROM signin_tries WHERE key = ?', key);
  if (!t) return null;
  // Forgotten a quarter of an hour after the last wrong try, or after the wait it led to.
  if (Math.max(t.last_at, t.until) < Date.now() - WINDOW) {
    run('DELETE FROM signin_tries WHERE key = ?', key);
    return null;
  }
  return t;
}

let sweptAt = 0;
function countWrong(key: string, max: number, lock: (over: number) => number) {
  const at = Date.now();
  const n = (triesOf(key)?.n || 0) + 1;
  const until = n >= max ? at + lock(n - max) : 0;
  run('INSERT INTO signin_tries (key, n, last_at, until) VALUES (?,?,?,?) ON CONFLICT(key) DO UPDATE SET n = excluded.n, last_at = excluded.last_at, until = excluded.until', key, n, at, until);
  // Keys nobody came back to are cleared now and then, so guessing at many names cannot fill the table.
  if (at - sweptAt > 60_000) {
    sweptAt = at;
    run('DELETE FROM signin_tries WHERE last_at < ? AND until < ?', at - WINDOW, at - WINDOW);
  }
  return { n, until, started: n === max };
}

export interface TryRule {
  key: string;
  /** Wrong tries allowed before a wait (default 5). */
  max?: number;
  /** The wait once `max` is reached, in milliseconds, given how many wrong tries came after it (default: 1 minute, doubling to 15). */
  lock?: (over: number) => number;
  /** A right answer forgets the wrong ones under this key (an account's own count); false for a count across accounts. */
  forgive?: boolean;
}

export interface TrySlot {
  /** Milliseconds to wait before trying again; 0 when the try may go ahead. */
  wait: number;
  /** Call once the check is done: `ok` forgives or counts the try. Returns the keys whose wait started with this try. */
  done: (ok: boolean) => string[];
}

/**
 * Takes a slot for one try under every rule, before the check is made. When any rule says wait, nothing is
 * taken and `wait` says how long. Otherwise make the check, then call `done`.
 */
export function reserveTry(rules: TryRule[]): TrySlot {
  const at = Date.now();
  let wait = 0;
  for (const r of rules) {
    const max = r.max ?? MAX_TRIES;
    const t = triesOf(r.key);
    const busy = checking.get(r.key) || 0;
    if (t && t.until > at) wait = Math.max(wait, t.until - at);
    // Below the limit: as many at once as there are tries left. At it, once the wait is over: one at a time.
    else if (busy >= Math.max(1, max - (t?.n || 0))) wait = Math.max(wait, BUSY_WAIT);
  }
  if (wait) return { wait, done: () => [] };
  for (const r of rules) checking.set(r.key, (checking.get(r.key) || 0) + 1);
  let settled = false;
  return {
    wait: 0,
    done(ok) {
      if (settled) return [];
      settled = true;
      const started: string[] = [];
      for (const r of rules) {
        const left = (checking.get(r.key) || 1) - 1;
        if (left > 0) checking.set(r.key, left);
        else checking.delete(r.key);
        if (ok) {
          if (r.forgive !== false) run('DELETE FROM signin_tries WHERE key = ?', r.key);
        } else if (countWrong(r.key, r.max ?? MAX_TRIES, r.lock ?? lockFor).started) started.push(r.key);
      }
      return started;
    },
  };
}

// Forgetting counts: a right answer does it through reserveTry; these are for a fresh start given by someone else.
export const clearTries = (key: string) => void run('DELETE FROM signin_tries WHERE key = ?', key);
/** Forgets every count whose key starts so (an account's, from every client; a door's, from every client). */
export const clearTriesFrom = (prefix: string) => void run('DELETE FROM signin_tries WHERE substr(key, 1, ?) = ?', prefix.length, prefix);
/** An administrator gave this account a new password: its wrong tries, from everywhere, are forgotten. */
export const clearLoginTries = (email: string) => {
  clearTries(`login:${email}`);
  clearTriesFrom(`login:${email}|`);
};
/** A short wait for a count that many people share: 1 minute, doubling, up to 5. */
const shortLock = (over: number) => Math.min(5 * 60_000, 60_000 * 2 ** Math.max(0, over));
export const LOGIN_ACCOUNT_MAX = 25;
export const LOGIN_CLIENT_MAX = 20;

/**
 * A password sign-in is counted three ways. This account from this client waits after five wrong tries. This
 * account from anywhere waits only briefly, after more, so wrong tries from one place cannot keep its owner out
 * when they sign in from another. This client across accounts waits after twenty, so one place cannot try a
 * password on everyone.
 */
export const loginRules = (email: string, client: string): TryRule[] => [
  { key: `login:${email}|${client}` },
  { key: `login:${email}`, max: LOGIN_ACCOUNT_MAX, lock: shortLock },
  { key: `login-from:${client}`, max: LOGIN_CLIENT_MAX, forgive: false },
];

const minutes = (ms: number) => Math.max(1, Math.ceil(ms / 60_000));
function tooMany(c: Context, wait: number) {
  const m = minutes(wait);
  return c.json(
    {
      error: `Too many wrong tries. Wait ${m} minute${m === 1 ? '' : 's'} and try again.`,
      error_ar: m === 1 ? 'محاولات خاطئة كثيرة. انتظروا دقيقة ثم حاولوا من جديد.' : `محاولات خاطئة كثيرة. انتظروا ${m} دقائق ثم حاولوا من جديد.`,
      retryInS: Math.ceil(wait / 1000),
    },
    429,
  );
}

/** A wait that holds up more than one client and account is written down, so an administrator can see why. */
function noteWaits(started: string[], email: string, client: string, row: { id: string; name: string } | undefined) {
  if (started.includes(`login:${email}`) && row)
    record({ actor: 'system', actorType: 'system', action: 'session.tries_paused', subject: row.id, summary: `Password sign-in for ${row.name} waits a minute or more: ${LOGIN_ACCOUNT_MAX} wrong passwords were tried for this account.`, data: { client } });
  if (started.includes(`login-from:${client}`))
    record({ actor: 'system', actorType: 'system', action: 'session.tries_paused', subject: client, summary: `Password sign-in from ${client} waits a minute or more: ${LOGIN_CLIENT_MAX} wrong passwords were tried from there, across accounts.`, data: { client } });
}

const str = (v: any, max = 200) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const body = (c: Context) => c.req.json().catch(() => ({}) as any);
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** What /api/me adds about signing in. */
export function signInInfo(u?: User) {
  const w = signInWays();
  return {
    signIn: { personas: w.personas || (config.desktop && openAccounts().length > 0), password: w.password, sso: !!getSetting<{ enabled?: boolean }>('sso_public', {})?.enabled },
    demo: w.demo,
    desktop: config.desktop,
    setupNeeded: !u && setupNeeded(),
    setupCode: !u && setupNeeded() && setupCodeRequired(),
    ...(u ? { hasPassword: hasPassword(u.id), mustChangePassword: mustChangePassword(u.id), ssoLinked: !!get<any>('SELECT external_id FROM users WHERE id = ?', u.id)?.external_id } : {}),
  };
}

export function registerSignIn(api: Hono<AppEnv>) {
  api.get('/auth/personas', (c) => c.json({ personas: openAccounts() }));

  // Choosing a name, no password: sample people on a demonstration, or the desktop owner without a password.
  api.post('/auth/demo', async (c) => {
    const { userId } = await body(c);
    const u = typeof userId === 'string' ? getUserById(userId) : undefined;
    if (u && isService(u)) return c.json({ error: 'This is an integration account for an outside system. Nobody can sign in as it.' }, 403);
    if (!u || !openAccounts().some((p) => p.id === u.id)) return c.json({ error: 'Sign in with your email and password.' }, 403);
    const sample = signInWays().personas;
    createSession(c, u.id, sample ? 'demo' : 'device');
    record({ actor: u.id, actorType: 'user', action: 'session.started', subject: u.id, summary: `${u.name} signed in${sample ? ' (demo persona)' : ' on this computer'}.` });
    return c.json({ user: u });
  });

  api.post('/auth/login', async (c) => {
    if (!signInWays().password) return c.json({ error: 'Password sign-in is turned off on this installation.' }, 403);
    const b = await body(c);
    // The address in its plain form, as it is kept: a full-width or composed spelling of it is the same address.
    // One kept before that as typed is still found as typed.
    const typed = str(b.email, 254).toLowerCase();
    const email = plainEmail(typed);
    const password = typeof b.password === 'string' ? b.password : '';
    if (!email || !password) return c.json({ error: 'Enter your email and password.' }, 400);
    const client = clientOf(c);
    const slot = reserveTry(loginRules(email, client));
    if (slot.wait) return tooMany(c, slot.wait);
    const find = (e: string) => get<any>('SELECT u.id, u.name, s.password_hash FROM users u LEFT JOIN user_secrets s ON s.user_id = u.id WHERE lower(u.email) = ?', e);
    const row = find(email) || (typed !== email ? find(typed) : undefined);
    const ok = await checkPassword(password, row?.password_hash);
    const u = ok ? getUserById(row.id) : undefined;
    if (!u || isService(u)) {
      noteWaits(slot.done(false), email, client, row);
      return c.json({ error: 'That email and password do not match.', error_ar: 'البريد وكلمة المرور غير متطابقين.' }, 401);
    }
    slot.done(true);
    // Said only after the right password, so it tells nobody else whether the account exists (#414).
    if (!getActiveUser(u.id)) return c.json({ error: 'This account is switched off. Ask your administrator.', error_ar: 'هذا الحساب موقوف. تواصلوا مع المسؤول.' }, 403);
    // Made with less work than today's: made again now, while the password is at hand. Nothing else about it changes
    // (when it was set, whether it must be changed), and a password changed meanwhile is left alone.
    if (weaker(row.password_hash)) run('UPDATE user_secrets SET password_hash = ? WHERE user_id = ? AND password_hash = ?', await hashPassword(password), u.id, row.password_hash);
    createSession(c, u.id, 'password');
    record({ actor: u.id, actorType: 'user', action: 'session.started', subject: u.id, summary: `${u.name} signed in.` });
    return c.json({ user: u, mustChangePassword: mustChangePassword(u.id) });
  });

  api.post('/me/password', requireUser, async (c) => {
    const u = c.get('user');
    const b = await body(c);
    const had = hasPassword(u.id);
    if (had) {
      // Counted before the check, like signing in: tries sent together get no more guesses.
      const slot = reserveTry([{ key: `pw:${u.id}` }]);
      if (slot.wait) return tooMany(c, slot.wait);
      const row = get<any>('SELECT password_hash FROM user_secrets WHERE user_id = ?', u.id);
      const right = await checkPassword(typeof b.current === 'string' ? b.current : '', row?.password_hash);
      slot.done(right);
      if (!right) return c.json({ error: 'Your current password is not right.', error_ar: 'كلمة المرور الحالية غير صحيحة.' }, 400);
      if (b.current === b.next) return c.json({ error: 'Choose a password you have not used here.' }, 400);
    }
    const bad = passwordProblem(b.next, u);
    if (bad) return c.json({ error: bad.en, error_ar: bad.ar }, 400);
    await setPassword(u.id, b.next, u.id);
    // Everywhere else this person is signed in is signed out, and what rides on those sessions ends with them.
    endSessions(u.id, c.get('session') || '');
    record({ actor: u.id, actorType: 'user', action: 'identity.password.changed', subject: u.id, summary: `${u.name} ${had ? 'changed' : 'set'} their password.` });
    return c.json({ ok: true });
  });

  // The tokens that act as this person: they see each one and may end it (#202). Only from Sullam itself, not
  // with a token: one program has no need to read or end another's.
  const ownTokens = (userId: string) =>
    all<any>('SELECT id, name, scopes_json, created_at, last_used, expires_at FROM api_tokens WHERE user_id = ? AND (expires_at IS NULL OR expires_at > ?) ORDER BY created_at DESC', userId, now()).map((t) => ({
      id: t.id,
      name: t.name,
      scopes: JSON.parse(t.scopes_json || '[]') as string[],
      createdAt: t.created_at,
      lastUsed: t.last_used || null,
      expiresAt: t.expires_at || null,
    }));
  const inSullam = (c: Context<AppEnv>) => (c.get('session') ? null : c.json({ error: 'Open this in Sullam itself.', error_ar: 'افتحوا هذا في سُلّم نفسه.' }, 403));
  api.get('/me/tokens', requireUser, (c) => inSullam(c) || c.json({ tokens: ownTokens(c.get('user').id) }));
  api.delete('/me/tokens/:id', requireUser, (c) => {
    const refused = inSullam(c);
    if (refused) return refused;
    const u = c.get('user');
    const t = get<any>('SELECT id, name FROM api_tokens WHERE id = ? AND user_id = ?', c.req.param('id'), u.id);
    if (!t) return c.json({ error: 'You have no such token.', error_ar: 'لا يوجد رمز كهذا باسمكم.' }, 404);
    run('DELETE FROM api_tokens WHERE id = ?', t.id);
    record({ actor: u.id, actorType: 'user', action: 'integrations.token.revoked', subject: t.id, summary: `${u.name} ended the API token "${t.name}" that acted as them.` });
    return c.json({ ok: true, tokens: ownTokens(u.id) });
  });

  api.get('/setup', async (c) =>
    c.json({ needed: setupNeeded(), code: setupNeeded() && askCode(c), passwordOptional: config.desktop, sample: sampleAvailable(c), suggestedName: config.desktop && setupNeeded() ? await computerName() : undefined }),
  );

  api.post('/setup', async (c) => {
    const already = { error: 'This installation is already set up. Sign in instead.', error_ar: 'هذا التثبيت مُعدّ بالفعل. سجّلوا الدخول بدل ذلك.' };
    if (!setupNeeded()) return c.json(already, 409);
    const b = await body(c);
    if (askCode(c)) {
      // An empty code is a missing field, not a wrong guess, so it is not counted.
      if (!str(b.code, 64)) return c.json({ error: 'Enter the setup code.', error_ar: 'أدخلوا رمز الإعداد.' }, 400);
      // Wrong codes are counted like wrong passwords: from this client, and from everyone together.
      const slot = reserveTry([{ key: `setup:${clientOf(c)}` }, { key: 'setup:*', max: 20, forgive: false }]);
      if (slot.wait)
        return c.json(
          { error: `Too many wrong setup codes. Wait ${Math.ceil(slot.wait / 60_000)} minute${slot.wait > 60_000 ? 's' : ''} and try again.`, error_ar: `محاولات خاطئة كثيرة لرمز الإعداد. انتظروا ${Math.ceil(slot.wait / 60_000)} دقيقة ثم حاولوا مرة أخرى.`, retryInS: Math.ceil(slot.wait / 1000) },
          429,
        );
      const right = sameText(str(b.code, 64), setupCode());
      slot.done(right);
      if (!right) return c.json({ error: 'That setup code is not right. It is printed in the server log when Sullam starts.', error_ar: 'رمز الإعداد غير صحيح. تجدونه في سجل الخادم عند بدء سُلّم.' }, 403);
    }
    // "Just me": no organisation to name. On the desktop app a name is enough; a server still needs an email and a password to sign in with.
    const personal = b.kind === 'personal';
    const name = str(b.name, 120);
    const email = plainEmail(str(b.email, 254));
    const org = str(b.org, 120) || (personal ? PERSONAL.name : '');
    const org_ar = str(b.org_ar, 120) || (personal ? PERSONAL.name_ar : org);
    const password = typeof b.password === 'string' ? b.password : '';
    const emailOptional = personal && config.desktop && !password;
    if (!name) return c.json({ error: 'Enter your name.', error_ar: 'أدخلوا اسمكم.' }, 400);
    if (email ? !EMAIL.test(email) : !emailOptional) return c.json({ error: 'Enter a valid email.', error_ar: 'أدخلوا بريدًا إلكترونيًا صحيحًا.' }, 400);
    if (!org) return c.json({ error: 'Enter the name of your organisation.', error_ar: 'أدخلوا اسم المؤسسة.' }, 400);
    if (password || !config.desktop) {
      const bad = passwordProblem(password, { email, name }, [org, org_ar]);
      if (bad) return c.json({ error: bad.en, error_ar: bad.ar }, 400);
    }
    const hash = password ? await hashPassword(password) : null;
    let user: User;
    try {
      user = tx(() => {
        if (!setupNeeded()) throw new Error('taken');
        const u = upsertUser({
          name,
          ...(email ? { email } : {}),
          roles: ['admin'],
          groups: [],
          clearance: DATA_CLASSES[DATA_CLASSES.length - 1],
          locale: b.locale === 'ar' ? 'ar' : 'en',
          source: 'local',
          ...(personal ? {} : { title: 'Administrator', title_ar: 'مسؤول النظام' }),
        });
        if (hash) run('INSERT INTO user_secrets (user_id, password_hash, set_at, set_by) VALUES (?,?,?,?)', u.id, hash, now(), u.id);
        setSetting('tenant', { ...getSetting('tenant', {}), name: org, name_ar: org_ar });
        setSetting('branding', { ...getSetting('branding', {}), orgName: org, orgName_ar: org_ar });
        setSetting('workspace', { kind: personal ? 'personal' : 'team' });
        return u;
      });
    } catch {
      return c.json(already, 409);
    }
    config.tenant.name = org;
    config.tenant.name_ar = org_ar;
    createSession(c, user.id, hash ? 'password' : 'device');
    record({
      actor: user.id,
      actorType: 'user',
      action: 'tenant.setup',
      subject: 'tenant',
      summary: personal ? `${user.name} set up Sullam for their own use.` : `${user.name} set up Sullam for ${org} and became its first administrator.`,
    });
    return c.json({ user });
  });

  // First run, "look around first": load the sample organisation instead of starting empty.
  // The short "get started" list an administrator sees on Home until a real model, some documents
  // and other people are in place. Never shown in a demonstration, which arrives with all three.
  api.get('/setup/status', requireUser, (c) => {
    const u = c.get('user');
    const admin = u.roles.includes('admin');
    const model = !!get("SELECT 1 FROM connections WHERE enabled = 1 AND kind <> 'demo' AND (owner IS NULL OR owner = ?) LIMIT 1", u.id);
    const documents = get<{ n: number }>('SELECT COUNT(*) AS n FROM kb_documents')?.n || 0;
    const people = listPeople().filter((p) => !isService(p)).length;
    // One person's own assistant has nobody to invite.
    const personal = workspaceKind() === 'personal';
    const steps = { model, documents: documents > 0, people: personal || people > 1 };
    const done = steps.model && steps.documents && steps.people;
    // One person's own steps (stage 8D), shown on Home: what makes Sullam theirs, not what an administrator sets up.
    const has = (sql: string) => !!get(sql, u.id);
    const mine = personal
      ? {
          model,
          about: has("SELECT 1 FROM memories WHERE owner = ? AND status = 'active' LIMIT 1"),
          goal: has("SELECT 1 FROM resident_goals WHERE user_id = ? AND status <> 'archived' LIMIT 1"),
          phone: has('SELECT 1 FROM phone_devices WHERE user_id = ? AND revoked_at IS NULL LIMIT 1'),
          documents: documents > 0,
        }
      : null;
    const mineDone = !!mine && Object.values(mine).every(Boolean);
    return c.json({
      show: admin && !isDemo() && !done && getSetting('setup.dismissed') !== true,
      personal,
      steps,
      counts: { documents, people },
      ...(mine ? { mine, showMine: !isDemo() && !mineDone && getSetting(`setup.mine.dismissed.${u.id}`) !== true } : {}),
    });
  });
  api.post('/setup/status/mine/dismiss', requireUser, (c) => {
    setSetting(`setup.mine.dismissed.${c.get('user').id}`, true);
    return c.json({ ok: true });
  });
  api.post('/setup/status/dismiss', requireUser, (c) => {
    if (!c.get('user').roles.includes('admin')) return c.json({ error: 'Only an administrator can hide this.' }, 403);
    setSetting('setup.dismissed', true);
    return c.json({ ok: true });
  });

  // One person's own assistant or a team's: changes wording and which areas show first, never what is allowed.
  api.post('/workspace', requireUser, async (c) => {
    const u = c.get('user');
    if (!u.roles.includes('admin')) return c.json({ error: 'Only an administrator can change this.' }, 403);
    const b = await freshBody(c);
    if (b.kind !== 'personal' && b.kind !== 'team') return c.json({ error: 'Choose personal or team.' }, 400);
    setSetting('workspace', { kind: b.kind });
    record({ actor: u.id, actorType: 'user', action: 'tenant.workspace', subject: 'tenant', summary: `${u.name} set this installation to ${b.kind === 'personal' ? 'personal use' : 'team use'}.` });
    return c.json({ ok: true, kind: b.kind });
  });

  api.post('/setup/sample', async (c) => {
    if (!setupNeeded() || !sampleAvailable(c)) return c.json({ error: 'The sample organisation can only be loaded on a new installation on this computer.', error_ar: 'لا تُحمَّل المؤسسة التجريبية إلا في تثبيت جديد على هذا الجهاز.' }, 409);
    await switchPack(SAMPLE_PACK);
    return c.json({ ok: true });
  });
}

let switching = false;
/** Clears everything and loads another pack. The choice is stored, so it holds after a restart. */
export async function switchPack(dir: string) {
  if (switching) throw new Error('A reset is already running.');
  switching = true;
  const before = config.packDir;
  try {
    config.packDir = dir;
    await resetAll();
  } catch (e) {
    config.packDir = before;
    throw e;
  } finally {
    switching = false;
  }
}

/** The sample organisation shipped with the product, offered on first run as a way to look around. */
export const SAMPLE_PACK = path.join(rootDir, 'packs', 'demo-municipal');
export const STARTER_PACK = path.join(rootDir, 'packs', 'starter');
/** The sample organisation (sample people anyone can sign in as) is offered only to this computer itself. */
export const sampleAvailable = (c?: Context) => !isDemo() && fs.existsSync(path.join(SAMPLE_PACK, 'pack.yaml')) && localOnly() && (!c || fromThisComputer(c));

/** Whether this request must give the setup code; when it must, the code is in the server log. */
function askCode(c: Context) {
  const must = setupCodeRequired(c);
  if (must) showSetupCode();
  return must;
}
