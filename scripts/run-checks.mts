// Runs Sullam's checks (stage 6B): most of them side by side, the ones that measure time or speed alone
// afterwards so a busy machine cannot make them fail, and lists every failure at the end instead of
// stopping at the first. Each check script keeps its own throwaway data folder; here they all land in one
// scratch folder that is removed when the run ends, so nothing piles up in the system's temporary folder.
// Each check has a time limit (10 minutes unless it sets its own): one that runs past it is stopped with
// everything it started, and counted as failed with the end of what it wrote, so a hang names itself.
// Usage: node --import tsx scripts/run-checks.mts [--full] [--jobs N] [--only name,name] [--tz Zone] [--verbose] [--keep] [--log file] [--mac] [--list] [--counts]
//   --tz Europe/London   runs the picked checks on that time zone's clock (the steps that name a zone keep theirs)
//   --log run.log        writes everything each check printed into that file, while the screen keeps to the summary
//                        (CI keeps the file when a run fails)
//   --mac                only the checks that need macOS (CI's Mac job: a new one is picked up by its mark)
//   --list               names the checks the run would start, one a line, and starts none
//   --counts             raises the numbers in scripts/check-counts.json to what this run reported (see below)
//   SULLAM_CHECK_TIMEOUT_MIN=N  gives every check N minutes instead, its own limit included (0: no limit)
//   npm run test:core   the core checks
//   npm test            the core checks, plus any organisation's own pack in packs/ (git-ignored)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { dropProviderKeys } from './kit.mts';
import { runChild, shortOf, stopAll, tally } from './run-step.mts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

interface Step {
  name: string;
  args: string[];
  env?: Record<string, string>;
  /** Measures time (first sound, first word, memory over time): runs alone, after the others. */
  alone?: boolean;
  /** Only with --full. */
  full?: boolean;
  /**
   * Drives macOS itself: its sandbox, AppleScript, or a pretend home under /private/tmp (Sullam's file tools
   * refuse /var, where macOS keeps temporary folders). Left out on any other system, and the run says so.
   */
  mac?: boolean;
  /** Runs on this time zone's clock (TZ), not the computer's, so "today", quiet hours and reminders are checked off UTC too. */
  tz?: string;
  /** Minutes before it is stopped and counted as failed, when the usual limit (LIMIT_MIN) is too short. */
  limitMin?: number;
}

/** Minutes a check may run. The whole core run takes about a minute, so only a hang comes near it. */
const LIMIT_MIN = 10;

const FAST = { SULLAM_DEMO_FAST: '1' };
const tsx = (file: string, ...rest: string[]) => ['--import', 'tsx', file, ...rest];
const check = (name: string, o: Partial<Step> = {}): Step => ({ name, args: tsx(`scripts/${name}.mts`), env: FAST, ...o });
// The same check again on another clock: one zone with no daylight saving, one with it.
const inZone = (name: string, tz: string): Step => ({ ...check(name), name: `${name}@${tz.split('/').pop()}`, tz });

// A pack made for one organisation: any folder in packs/ other than the two samples. Such packs are
// git-ignored and stay on the computer that builds for that organisation; --full walks each one found.
const SAMPLE_PACKS = ['demo-municipal', 'starter'];
const ownPacks = fs
  .readdirSync(path.join(ROOT, 'packs'), { withFileTypes: true })
  .filter((d) => d.isDirectory() && !SAMPLE_PACKS.includes(d.name))
  .map((d) => d.name);
const ownPackSteps = (id: string): Step[] => [
  { name: `lint-pack-${id}`, args: tsx('scripts/lint-pack.mts', `packs/${id}`), full: true },
  ...(fs.existsSync(path.join(ROOT, 'packs', id, 'e2e.mts')) ? [{ name: `${id}-e2e`, args: tsx(`packs/${id}/e2e.mts`), env: FAST, full: true }] : []),
  ...(fs.existsSync(path.join(ROOT, 'packs', id, 'e2e-lines/run-all.mts')) ? [{ name: `${id}-e2e-lines`, args: tsx(`packs/${id}/e2e-lines/run-all.mts`), env: FAST, full: true }] : []),
];

// Longest first, so the side-by-side lane finishes sooner.
const STEPS: Step[] = [
  check('e2e', { env: { ...FAST, SULLAM_PACK_DIR: 'packs/demo-municipal' }, limitMin: 15 }),
  check('agent-check'),
  check('act-check'),
  check('standing-check'),
  check('handed-check'),
  check('handed-tools-check'),
  check('paused-goals-check'),
  check('outside-answers-check'),
  check('outside-repeat-check'),
  check('outside-limits-check'),
  check('workflow-outside-check'),
  check('signoff-binding-check'),
  check('agent-threads-check'),
  check('mission-check'),
  check('ready-check'),
  check('resident-check'),
  inZone('resident-check', 'Asia/Dubai'),
  inZone('resident-check', 'America/New_York'),
  inZone('resident-check', 'America/Los_Angeles'),
  check('agent-chat-check'),
  check('mcp-local-check'),
  check('tool-pins-check'),
  check('browser-check'),
  check('mcp-check'),
  check('tool-names-check'),
  check('org-never-check'),
  check('class-ceiling-check'),
  check('memory-check'),
  check('palette-search-check'),
  check('memory-privacy-check'),
  check('chats-check'),
  check('subtitle-check'),
  check('stream-check'),
  check('skills-check'),
  check('download-log-check'),
  check('erase-check'),
  check('record-search-check'),
  check('engine-check'),
  check('calendar-check'),
  check('field-limits-check'),
  check('systems-check'),
  check('systems-reconnect-check'),
  check('system-risk-check'),
  check('outbound-read-check'),
  check('error-outside-check'),
  check('reply-limit-check'),
  check('stop-approval-check'),
  check('assignee-decides-check'),
  check('card-scope-check'),
  check('stop-reads-check'),
  check('reach-check'),
  check('stale-save-check'),
  check('attention-check'),
  check('list-mine-check'),
  check('list-sort-check'),
  check('notice-words-check'),
  check('usage-check'),
  check('number-check'),
  check('voice-check'),
  check('voice-egress-check'),
  check('voice-ready-check'),
  check('model-lock-check'),
  check('acp-check'),
  check('phone-check'),
  check('origin-check'),
  check('sso-check'),
  check('route-access-check'),
  check('policy-check'),
  // Code that only coverage showed no check ran (#551): apps installed and removed, merges, helpers' work.
  check('modules-check'),
  check('people-check'),
  check('setup-check'),
  check('identity-check'),
  check('clearance-check'),
  check('sensitive-check'),
  // Real servers on one data folder: the second stops, a crash leaves nothing behind, two writers keep the chain (#467).
  check('data-lock-check'),
  check('push-check'),
  check('web-check'),
  check('address-check', { env: {} }),
  check('invisible-check', { env: {} }),
  check('hidden-labels-check'),
  check('link-check'),
  check('answer-look-check'),
  check('stored-file-check'),
  check('unpack-check'),
  check('body-check'),
  check('folder-check'),
  check('mac-check'),
  check('mail-check'),
  check('mail-send-check'),
  check('mail-attachment-check'),
  check('server-ar-check'),
  check('create-check'),
  check('table-header-check', { env: {} }),
  check('notice-check'),
  check('register-check'),
  check('incident-check'),
  check('processing-check'),
  check('code-check'),
  check('command-check', { mac: true }),
  check('mac-files-check', { mac: true }),
  check('open-check', { mac: true }),
  check('script-check', { mac: true }),
  check('screen-check', { mac: true }),
  check('secret-check', { mac: true }),
  check('mode-check', { mac: true }),
  check('meeting-check'),
  check('project-check'),
  check('kb-answer-check'),
  check('upload-error-check'),
  check('ui-check'),
  check('library-retire-check'),
  check('four-eyes-check'),
  check('clause-check'),
  check('pack-app-check'),
  check('local-models-check'),
  check('import-check'),
  check('record-notes-check'),
  check('reference-check'),
  check('proactive-runs-check'),
  check('letters-check'),
  check('document-copies-check'),
  check('records-check'),
  // An update on a database a release wrote, not only a fresh install (#554).
  check('upgrade-check'),
  check('ocr-check'),
  // Arabic PDFs and scans read against fixtures, with error rates per way of reading (#215, #216, #225).
  check('arabic-reading-check'),
  // Spreadsheets: amounts with a currency in their format, two-row headers, a sheet's true size, hidden sheets
  // and formulas (#222, #602, #608).
  check('sheet-reading-check'),
  // Amounts and dates written the Gulf way in a workbook Sullam makes, and text cells a formula reads as numbers (#641).
  check('made-numbers-check'),
  // Dates, phones and ID numbers inside Arabic text, in an answer and in a Word file (#219, #738, #802, #209).
  check('arabic-numbers-check'),
  // A long attachment asked for as a whole is read from the start, in order (#836).
  check('long-attachment-check'),
  // A changed record re-runs the watch on that record, and Run every watch now returns at once (#393).
  check('record-checks-check'),
  // One office clock, and the slot a schedule missed while Sullam was off (#15, #475, #502, #16).
  check('office-clock-check'),
  check('secret-key-check'),
  check('sealed-headers-check'),
  check('crash-check'),
  check('phone-desktop-check', { env: {} }),
  check('desktop-check', { env: {} }),
  check('desktop-guard-check', { env: {} }),
  check('provider-check', { env: {} }),
  check('model-rights-check'),
  check('env-keys-check', { env: {} }),
  check('config-check', { env: {} }),
  check('docker-check', { env: {} }),
  check('facts-check', { env: {} }),
  { name: 'check-pack', args: ['scripts/check-pack.mjs'] },
  { name: 'lint-pack', args: tsx('scripts/lint-pack.mts', 'packs/demo-municipal', 'packs/starter') },
  check('check-private', { env: {} }),
  check('no-keys-check', { env: {} }),
  check('check-colors', { env: {} }),
  check('check-wording', { env: {} }),
  check('check-style', { env: {} }),
  check('toast-check', { env: {} }),
  check('runner-check', { env: {} }),
  // What Sullam may do on its own, and when an "Always allow" stops counting (#434): on every pull request.
  check('ladder-check'),
  // Alone: they time things.
  check('speed-check', { alone: true }),
  check('record-index-check', { alone: true }),
  check('search-speed-check', { alone: true }),
  // How long a backup and a full check of the activity record may hold the server (50 and 100 ms): run beside
  // other checks, CI's machines went past those limits now and then (#984).
  check('backup-check', { alone: true }),
  check('ledger-check', { alone: true }),
  check('ledger-filter-check'),
  check('soak-check', { alone: true, limitMin: 15 }),
  check('presence-check', { env: {}, alone: true }),
  check('voice-local-check', { env: {}, alone: true }),
  // Only with --full: each organisation's own pack found in packs/.
  ...ownPacks.flatMap(ownPackSteps),
];

const argv = process.argv.slice(2);
const opt = (name: string) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};
const full = argv.includes('--full');
const verbose = argv.includes('--verbose');
// --keep leaves the scratch folder in place, to look at what a failing check left behind.
const keep = argv.includes('--keep');
// --log file: each check's whole output goes into the file as the check ends, so a failing run can be read in full
// afterwards without --verbose filling the screen. The file is started empty.
const logFile = opt('--log');
if (logFile) fs.writeFileSync(logFile, '');
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'sullam-run-'));
// Each check runs in its own process group (run-step.mts), out of reach of Ctrl-C, so the runner stops any
// still running, before their scratch folder goes.
process.on('exit', stopAll);
process.on('exit', () => {
  if (keep) console.log(`\nScratch folder kept: ${scratch}`);
  else fs.rmSync(scratch, { recursive: true, force: true });
});
// Closing the terminal sends SIGHUP: it cleans up too, with the code a shell gives it (#570).
for (const [sig, code] of [['SIGINT', 130], ['SIGTERM', 130], ['SIGHUP', 129]] as const) process.on(sig, () => process.exit(code));
const only = opt('--only')?.split(',').map((s) => s.trim());
const tz = opt('--tz');
// A zone Node does not know would quietly run on UTC instead, so it is refused here.
const knownZone = (zone: string) => {
  try {
    new Intl.DateTimeFormat('en', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
};
if (tz !== undefined && !knownZone(tz)) {
  console.error(`Unknown time zone: ${tz}. Give one like Asia/Dubai or Europe/London.`);
  process.exit(2);
}
const jobs = Math.max(1, Number(opt('--jobs')) || Math.min(6, Math.max(2, os.cpus().length - 2)));
// --mac: the checks marked as needing macOS, and no other.
const macOnly = argv.includes('--mac');
const picked = STEPS.filter((s) => (only ? only.includes(s.name) : macOnly ? !!s.mac : full || !s.full));
if (only && picked.length !== only.length) {
  const known = new Set(STEPS.map((s) => s.name));
  console.error(`Unknown check: ${only.filter((n) => !known.has(n)).join(', ')}`);
  process.exit(2);
}
const onMac = process.platform === 'darwin';
const notHere = picked.filter((s) => s.mac && !onMac);
const steps = picked.filter((s) => !notHere.includes(s));
if (argv.includes('--list')) {
  for (const s of steps) console.log(s.name);
  process.exit(0);
}
const limitEnv = process.env.SULLAM_CHECK_TIMEOUT_MIN?.trim();
const limitAll = limitEnv && Number.isFinite(Number(limitEnv)) && Number(limitEnv) >= 0 ? Number(limitEnv) : undefined;
if (limitEnv && limitAll === undefined) {
  console.error(`SULLAM_CHECK_TIMEOUT_MIN should be a number of minutes (0 for no limit), not "${limitEnv}".`);
  process.exit(2);
}
// A timer waits at most 2^31 - 1 ms; a longer one fires at once, which would stop every check as it starts (#570).
const LIMIT_MAX_MIN = Math.floor((2 ** 31 - 1) / 60_000);
if (limitAll !== undefined && limitAll > LIMIT_MAX_MIN) {
  console.error(`SULLAM_CHECK_TIMEOUT_MIN can be at most ${LIMIT_MAX_MIN} minutes (about 24 days, the longest a timer can wait), not ${limitEnv}. Use 0 for no limit.`);
  process.exit(2);
}
const limitMs = (s: Step) => (limitAll ?? s.limitMin ?? LIMIT_MIN) * 60_000;
// In CI, or with --verbose, each check is named as it starts, so a run cut short still shows what was running.
const announce = verbose || !!process.env.CI;

interface Result {
  step: Step;
  code: number | null;
  ms: number;
  pass: number;
  /** SKIP lines: checks that did not run here, each saying why. */
  skips: string[];
  fails: string[];
  /** Set when it reported fewer checks than its number in check-counts.json and said nothing was skipped. */
  short?: number;
  tail: string[];
  /** Set when it ran past its limit and was stopped: the limit, in milliseconds. */
  timedOut?: number;
}

async function run(step: Step): Promise<Result> {
  if (announce) console.log(`start  ${step.name}`);
  // No check ever fetches the real voice models by itself (voice-ready-check uses a stand-in and its own switch),
  // and none sees the provider keys in this shell: each runs as on a computer with no AI key (see kit.mts).
  const zone = step.tz || tz;
  const env = { SULLAM_VOICE_AUTO_FETCH: '0', ...dropProviderKeys({ ...process.env }), TMPDIR: scratch, TMP: scratch, TEMP: scratch, ...step.env, ...(zone ? { TZ: zone } : {}) };
  const limit = limitMs(step);
  const r = await runChild(step.args, { cwd: ROOT, env, limitMs: limit });
  const lines = r.out.split('\n');
  if (verbose) process.stdout.write(r.out);
  if (logFile) fs.appendFileSync(logFile, `\n===== ${step.name}: ${r.timedOut ? `stopped at its limit of ${limit / 1000} s` : `exit ${r.code}`}, ${(r.ms / 1000).toFixed(1)} s =====\n${r.out}${r.out.endsWith('\n') ? '' : '\n'}`);
  return {
    step,
    code: r.code,
    ms: r.ms,
    ...tally(r.out),
    tail: lines.filter((l) => l.trim()).slice(-15),
    timedOut: r.timedOut ? limit : undefined,
  };
}

// How many checks each script reported (scripts/check-counts.json), as a floor: a script that reports fewer, and
// prints no SKIP line saying why, fails the run, so a check that stops running is noticed rather than taken for
// a pass (#552). More is fine. A check taken out on purpose lowers its script's number in the file by hand;
// --counts raises the numbers to a passing run's. A script can report fewer on another system (checks that need
// macOS or a browser), so the file keeps the lowest seen on a Mac and on CI. (SULLAM_CHECK_COUNTS: another file,
// for runner-check.)
const COUNTS_FILE = process.env.SULLAM_CHECK_COUNTS || path.join(ROOT, 'scripts/check-counts.json');
const floors: Record<string, number> = fs.existsSync(COUNTS_FILE) ? JSON.parse(fs.readFileSync(COUNTS_FILE, 'utf8')) : {};
const baseName = (s: Step) => s.name.split('@')[0];
const failed = (r: Result) => r.timedOut !== undefined || r.code !== 0 || r.fails.length > 0 || r.short !== undefined;
const secs = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
const timedOutText = (r: Result) => `timed out after ${secs(r.timedOut!)}`;
const shortText = (r: Result) => `${r.pass + r.fails.length} checks where scripts/check-counts.json has ${r.short}, and no SKIP line said why`;
function report(r: Result) {
  const mark = failed(r) ? 'FAILED' : 'ok';
  const counts = r.pass || r.fails.length || r.skips.length ? ` · ${r.pass} passed${r.fails.length ? `, ${r.fails.length} failed` : ''}${r.skips.length ? `, ${r.skips.length} skipped` : ''}` : '';
  const why = r.timedOut !== undefined ? ` · ${timedOutText(r)}` : r.code !== 0 && !r.fails.length ? ` · exit ${r.code}` : r.short !== undefined ? ` · ${shortText(r)}` : '';
  console.log(`${mark.padEnd(7)}${r.step.name.padEnd(22)}${secs(r.ms).padStart(8)}${counts}${why}`);
}

async function lane(list: Step[], width: number): Promise<Result[]> {
  const out: Result[] = [];
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(width, list.length) }, async () => {
      while (next < list.length) {
        const r = await run(list[next++]);
        r.short = shortOf(r.step.name, r, floors);
        report(r);
        out.push(r);
      }
    }),
  );
  return out;
}

if (full && !ownPacks.length) console.log('Note: no organisation pack in packs/ (they are git-ignored), so only the samples are walked.');
const t0 = Date.now();
if (notHere.length) console.log(`Left out, because they need macOS: ${notHere.map((s) => s.name).join(', ')}.`);
console.log(`Running ${steps.length} checks, ${jobs} at a time; ${steps.filter((s) => s.alone).length} that measure time run alone at the end.\n`);
const results = [...(await lane(steps.filter((s) => !s.alone), jobs)), ...(await lane(steps.filter((s) => s.alone), 1))];

const bad = results.filter(failed);
const total = results.reduce((n, r) => n + r.pass, 0);
const skipCount = results.reduce((n, r) => n + r.skips.length, 0);
console.log(`\n${total} checks passed${skipCount ? `, ${skipCount} skipped` : ''} in ${results.length} scripts, ${secs(Date.now() - t0)}.`);
if (skipCount) {
  console.log('\nSkipped here, with the reason each gave:');
  for (const r of results) for (const l of r.skips) console.log(`  ${r.step.name}: ${l.replace(/^SKIP\s+/, '')}`);
}
if (argv.includes('--counts')) {
  // Only from a run that passed, and only upwards: a lower number goes into the file by hand, on purpose.
  if (bad.length) console.log('\n--counts: nothing written, since the run failed.');
  else {
    const next = { ...floors };
    for (const r of results) if (r.pass && !r.skips.length) next[baseName(r.step)] = Math.max(next[baseName(r.step)] ?? 0, r.pass);
    fs.writeFileSync(COUNTS_FILE, JSON.stringify(Object.fromEntries(Object.entries(next).sort(([a], [b]) => a.localeCompare(b))), null, 2) + '\n');
    console.log(`\n--counts: scripts/check-counts.json holds ${Object.keys(next).length} numbers.`);
  }
}
if (bad.length) {
  console.log(`\n${bad.length} script${bad.length === 1 ? '' : 's'} failed:`);
  for (const r of bad) {
    console.log(`\n${r.step.name}${r.timedOut !== undefined ? ` (${timedOutText(r)}; the end of what it wrote)` : r.code !== 0 ? ` (exit ${r.code})` : ''}`);
    if (r.short !== undefined) console.log(`  ${shortText(r)}: a check that stopped running? One taken out on purpose lowers the number in that file.`);
    // A check that timed out shows where it stopped, even after some FAIL lines.
    for (const f of r.fails.length && r.timedOut === undefined ? r.fails : r.tail) console.log(`  ${f}`);
  }
  process.exit(1);
}
console.log('All checks passed.');
