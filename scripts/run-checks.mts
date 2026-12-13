// Runs Sullam's checks (stage 6B): most of them side by side, the ones that measure time or speed alone
// afterwards so a busy machine cannot make them fail, and lists every failure at the end instead of
// stopping at the first. Each check script keeps its own throwaway data folder; here they all land in one
// scratch folder that is removed when the run ends, so nothing piles up in the system's temporary folder.
// Each check has a time limit (10 minutes unless it sets its own): one that runs past it is stopped with
// everything it started, and counted as failed with the end of what it wrote, so a hang names itself.
// Usage: node --import tsx scripts/run-checks.mts [--full] [--jobs N] [--only name,name] [--tz Zone] [--verbose] [--keep] [--log file] [--mac] [--list]
//   --tz Europe/London   runs the picked checks on that time zone's clock (the steps that name a zone keep theirs)
//   --log run.log        writes everything each check printed into that file, while the screen keeps to the summary
//                        (CI keeps the file when a run fails)
//   --mac                only the checks that need macOS (CI's Mac job: a new one is picked up by its mark)
//   --list               names the checks the run would start, one a line, and starts none
//   SULLAM_CHECK_TIMEOUT_MIN=N  gives every check N minutes instead, its own limit included (0: no limit)
//   npm run test:core   the core checks
//   npm test            the core checks, plus any organisation's own pack in packs/ (git-ignored)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { dropProviderKeys } from './kit.mts';
import { runChild, stopAll } from './run-step.mts';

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
  check('agent-chat-check'),
  check('mcp-local-check'),
  check('tool-pins-check'),
  check('browser-check'),
  check('mcp-check'),
  check('tool-names-check'),
  check('org-never-check'),
  check('class-ceiling-check'),
  check('memory-check'),
  check('memory-privacy-check'),
  check('chats-check'),
  check('stream-check'),
  check('skills-check'),
  check('engine-check'),
  check('calendar-check'),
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
  check('attention-check'),
  check('notice-words-check'),
  check('usage-check'),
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
  check('link-check'),
  check('answer-look-check'),
  check('stored-file-check'),
  check('unpack-check'),
  check('body-check'),
  check('folder-check'),
  check('mac-check'),
  check('mail-check'),
  check('create-check'),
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
  check('import-check'),
  check('proactive-runs-check'),
  check('letters-check'),
  check('document-copies-check'),
  check('records-check'),
  check('ocr-check'),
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
  // How long a backup and a full check of the activity record may hold the server (50 and 100 ms): run beside
  // other checks, CI's machines went past those limits now and then (#984).
  check('backup-check', { alone: true }),
  check('ledger-check', { alone: true }),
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
for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => process.exit(130));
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
const limitMs = (s: Step) => (limitAll ?? s.limitMin ?? LIMIT_MIN) * 60_000;
// In CI, or with --verbose, each check is named as it starts, so a run cut short still shows what was running.
const announce = verbose || !!process.env.CI;

interface Result {
  step: Step;
  code: number | null;
  ms: number;
  pass: number;
  fails: string[];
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
    pass: lines.filter((l) => /^PASS\b/.test(l)).length,
    fails: lines.filter((l) => /^FAIL\b/.test(l)).map((l) => l.slice(0, 400)),
    tail: lines.filter((l) => l.trim()).slice(-15),
    timedOut: r.timedOut ? limit : undefined,
  };
}

const failed = (r: Result) => r.timedOut !== undefined || r.code !== 0 || r.fails.length > 0;
const secs = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
const timedOutText = (r: Result) => `timed out after ${secs(r.timedOut!)}`;
function report(r: Result) {
  const mark = failed(r) ? 'FAILED' : 'ok';
  const counts = r.pass || r.fails.length ? ` · ${r.pass} passed${r.fails.length ? `, ${r.fails.length} failed` : ''}` : '';
  const why = r.timedOut !== undefined ? ` · ${timedOutText(r)}` : r.code !== 0 && !r.fails.length ? ` · exit ${r.code}` : '';
  console.log(`${mark.padEnd(7)}${r.step.name.padEnd(22)}${secs(r.ms).padStart(8)}${counts}${why}`);
}

async function lane(list: Step[], width: number): Promise<Result[]> {
  const out: Result[] = [];
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(width, list.length) }, async () => {
      while (next < list.length) {
        const r = await run(list[next++]);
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
console.log(`\n${total} checks passed in ${results.length} scripts, ${secs(Date.now() - t0)}.`);
if (bad.length) {
  console.log(`\n${bad.length} script${bad.length === 1 ? '' : 's'} failed:`);
  for (const r of bad) {
    console.log(`\n${r.step.name}${r.timedOut !== undefined ? ` (${timedOutText(r)}; the end of what it wrote)` : r.code !== 0 ? ` (exit ${r.code})` : ''}`);
    // A check that timed out shows where it stopped, even after some FAIL lines.
    for (const f of r.fails.length && r.timedOut === undefined ? r.fails : r.tail) console.log(`  ${f}`);
  }
  process.exit(1);
}
console.log('All checks passed.');
