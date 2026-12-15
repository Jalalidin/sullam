// The server's own command line, for getting back in (#415): the only administrator forgot their password, or the
// identity provider is down while password sign-in is closed. Run it on the server, with the settings Sullam starts
// with (SULLAM_DATA_DIR, SULLAM_CONFIG and the rest), whether Sullam is running or stopped:
//   npm run admin -- list
//   npm run admin -- reset-password <email>
//   npm run admin -- create-admin <email> [name]
//   npm run admin -- enable <email>
//   npm run admin -- unlock <email>
//   npm run admin -- disable-sso
// It opens the database and nothing else: no schedule, engine or connector starts. Whoever can run it can already
// read the data folder, so it asks for nothing more; each change is written to the ledger as made at the server.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { config, checkConfig, ConfigError, DATA_CLASSES } from '../config.ts';
import { MARKER } from '../backup-restore.ts';

const USAGE = `Getting back into Sullam, from the server it runs on.

  npm run admin -- list                         who is here, and which ways of signing in are open
  npm run admin -- reset-password <email>       a temporary password; they choose their own at next sign-in
  npm run admin -- create-admin <email> [name]  a new platform admin with a temporary password
  npm run admin -- enable <email>               switch a person who was switched off on again
  npm run admin -- unlock <email>               end the wait after too many wrong passwords
  npm run admin -- disable-sso                  turn single sign-on off, which opens password sign-in

Run it with the same settings Sullam starts with (SULLAM_DATA_DIR, SULLAM_CONFIG). Every change is written to the ledger.`;

const say = (s = '') => process.stdout.write(`${s}\n`);
function stop(message: string): never {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}

const [cmd, ...args] = process.argv.slice(2);
const COMMANDS = ['list', 'reset-password', 'create-admin', 'enable', 'unlock', 'disable-sso'];
if (!cmd || cmd === 'help' || cmd === '--help' || cmd === '-h') {
  say(USAGE);
  process.exit(0);
}
if (!COMMANDS.includes(cmd)) stop(`There is no command "${cmd}".\n\n${USAGE}`);

try {
  checkConfig(false);
} catch (e) {
  stop(e instanceof ConfigError ? e.message : String(e));
}
if (!fs.existsSync(path.join(config.dataDir, 'sullam.db')))
  stop(`There is no Sullam data folder at ${config.dataDir}. Run this with the same SULLAM_DATA_DIR (or SULLAM_CONFIG) that Sullam starts with.`);
// Opening the database applies a restore that waits for Sullam's next start; a running Sullam would then be cut off from it.
if (fs.existsSync(path.join(config.dataDir, MARKER))) stop("A restore is waiting for Sullam's next start. Start Sullam once so it is applied, then run this again.");

const { db, all, get } = await import('../db.ts');
if (!all<{ name: string }>('PRAGMA table_info(users)').some((c) => c.name === 'disabled_at'))
  stop('This data folder has not been opened by this version of Sullam yet. Start Sullam once, then run this again.');

const { endSessions, isActive, toUser, upsertUser } = await import('../auth.ts');
const { clearLoginTries, hasPassword, setPassword, setupNeeded, signInWays } = await import('../signin.ts');
const { record } = await import('../ledger.ts');
const { enablePerson } = await import('./access.ts');
const { getOidc, syncSsoPublic } = await import('./identity.ts');
const { setKv } = await import('./store.ts');

const BY = "Someone at the server's command line";
const CLI = { id: 'system', name: BY, system: true } as const;

/** One change and its ledger line, holding the database's write lock throughout (Sullam may be running). */
function write<T>(fn: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

/** Sixteen letters and digits that are hard to confuse, in fours: easy to read out, and well past the 10-character rule. */
function temporaryPassword() {
  const letters = 'abcdefghjkmnpqrstuvwxyz23456789';
  return Array.from({ length: 4 }, () => Array.from({ length: 4 }, () => letters[crypto.randomInt(letters.length)]).join('')).join('-');
}

function person(email: string | undefined) {
  if (!email) stop(`Give the person's email: npm run admin -- ${cmd} <email>`);
  const row = get<any>("SELECT * FROM users WHERE lower(email) = ? AND source IS NOT 'removed'", email.trim().toLowerCase());
  if (!row) stop(`Nobody here has the email ${email}. "npm run admin -- list" shows who does.`);
  if (toUser(row).roles.includes('service')) stop(`${row.name} is an integration account for an outside system. Nobody signs in as it.`);
  return row;
}

function passwordState() {
  if (signInWays().password) return '';
  return '\nPassword sign-in is closed here while single sign-on is on (SULLAM_AUTH_MODE=oidc). To use this password now, run: npm run admin -- disable-sso';
}

function showPassword(name: string, email: string, pw: string) {
  say(`Temporary password for ${name} (${email}):\n\n    ${pw}\n\nGive it to them in person or over a channel you trust. They choose their own when they next sign in.${passwordState()}`);
}

if (cmd === 'list') {
  const ways = signInWays();
  const sso = getOidc();
  say(`Sign-in here: SULLAM_AUTH_MODE=${config.auth.mode}; single sign-on ${sso.enabled ? `on (${sso.issuer})` : 'off'}; password sign-in ${ways.password ? 'open' : 'closed'}.`);
  const people = all<any>("SELECT * FROM users WHERE source IS NOT 'removed' ORDER BY name")
    .map((r) => ({ row: r, u: toUser(r) }))
    .filter(({ u }) => !u.roles.includes('service'));
  say(`\n${people.length} ${people.length === 1 ? 'person' : 'people'}:`);
  for (const { row, u } of people) {
    const how = row.source === 'oidc' ? 'single sign-on' : hasPassword(u.id) ? 'password' : 'no password';
    const flags = [u.roles.includes('admin') ? 'platform admin' : '', isActive(row) ? '' : 'SWITCHED OFF'].filter(Boolean).join(', ');
    say(`  ${(u.email || '(no email)').padEnd(36)} ${u.name.padEnd(28)} ${how.padEnd(15)} ${flags}`);
  }
} else if (cmd === 'reset-password') {
  const row = person(args[0]);
  if (row.disabled_at) stop(`${row.name} is switched off. Switch them on first: npm run admin -- enable ${row.email}`);
  const pw = temporaryPassword();
  await setPassword(row.id, pw, 'system', true);
  const sessions = write(() => {
    const n = endSessions(row.id);
    clearLoginTries(String(row.email).toLowerCase());
    record({ actor: 'system', actorType: 'system', action: 'identity.password.reset', subject: row.id, summary: `${BY} set a temporary password for ${row.name}.`, data: { source: 'cli', sessions: n } });
    return n;
  });
  showPassword(row.name, row.email, pw);
  if (sessions) say(`Their ${sessions} open ${sessions === 1 ? 'session was' : 'sessions were'} ended.`);
  if (row.source === 'oidc') say('They normally sign in with single sign-on; the password works whenever password sign-in is open.');
} else if (cmd === 'create-admin') {
  const email = (args[0] || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) stop('Give the new administrator\'s email: npm run admin -- create-admin <email> [name]');
  if (setupNeeded()) stop('Nobody is set up here yet. Open Sullam and create the first administrator there.');
  const taken = get<any>('SELECT name, source, disabled_at FROM users WHERE lower(email) = ?', email);
  if (taken?.source === 'removed') stop(`An account that was removed still holds ${email}. Use another email.`);
  if (taken) stop(`${taken.name} already has this email. ${taken.disabled_at ? `Switch them on (npm run admin -- enable ${email}), then` : 'To get them in,'} run: npm run admin -- reset-password ${email}`);
  const name = args.slice(1).join(' ').trim().slice(0, 120) || email.split('@')[0];
  const u = write(() => {
    const created = upsertUser({ name, email, roles: ['admin'], groups: [], clearance: DATA_CLASSES[DATA_CLASSES.length - 1], source: 'local' });
    record({ actor: 'system', actorType: 'system', action: 'identity.user.added', subject: created.id, summary: `${BY} added ${name} as a platform admin.`, data: { source: 'cli', roles: ['admin'] } });
    return created;
  });
  const pw = temporaryPassword();
  await setPassword(u.id, pw, 'system', true);
  say(`${name} is a platform admin now.`);
  showPassword(name, email, pw);
} else if (cmd === 'enable') {
  const row = person(args[0]);
  if (!row.disabled_at) {
    say(`${row.name} is not switched off.`);
    process.exit(0);
  }
  write(() => enablePerson(toUser(row), CLI));
  say(`${row.name} is switched on again and can sign in. Workflows and goals that were paused stay paused until they turn them back on.`);
} else if (cmd === 'unlock') {
  const email = (args[0] || '').trim().toLowerCase();
  if (!email) stop('Give the email that was typed: npm run admin -- unlock <email>');
  const row = get<any>('SELECT id, name FROM users WHERE lower(email) = ?', email);
  write(() => {
    clearLoginTries(email);
    record({ actor: 'system', actorType: 'system', action: 'identity.signin.unlocked', subject: row?.id || email, summary: `${BY} ended the wait after wrong passwords for ${row?.name || email}.`, data: { source: 'cli' } });
  });
  say(`Sign-in for ${email} can be tried again now.`);
} else if (cmd === 'disable-sso') {
  const sso = getOidc();
  if (!sso.enabled) {
    say(`Single sign-on is already off. Password sign-in is ${signInWays().password ? 'open' : 'closed'}.`);
    process.exit(0);
  }
  write(() => {
    setKv('oidc', { ...sso, enabled: false });
    syncSsoPublic();
    record({ actor: 'system', actorType: 'system', action: 'identity.sso.updated', subject: 'oidc', summary: `${BY} turned single sign-on off (${sso.issuer || 'no issuer'}). Accounts with a password can sign in by password.`, data: { enabled: false, issuer: sso.issuer, source: 'cli' } });
  });
  say('Single sign-on is off. Accounts with a password can sign in by password now, even with SULLAM_AUTH_MODE=oidc.');
  say('No password for an administrator? Run: npm run admin -- reset-password <email>');
  say('Turn single sign-on on again in Settings → Sign-in once the provider answers; Sullam reads it before it saves.');
}
process.exit(0);
