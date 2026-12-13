// Settings that decide how open Sullam is (server/config.ts): a value written another way (Local_Only, Off,
// Draft) is read as the value it names; a safety setting given a value Sullam does not know stops the start and
// names the setting, where before it ran on a default (SULLAM_EGRESS=localonly ran with the outside connection
// open, SULLAM_PROACTIVITY=Off ran autonomous); SULLAM_CONFIG naming a file that is not there, or a file that
// is not YAML, stops the start too; a key in the file that Sullam does not read is a warning that names it; and
// the start says in one line which settings are in effect.
// Each case reads the settings in its own process, with exactly the variables and file it names.
// Usage: node --import tsx scripts/config-check.mts
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// ---- one reading of the settings, in a process of its own -----------------------------------------------------
if (process.argv[2] === '--config') {
  const c = await import('../server/config.ts');
  const { egressCheck } = await import('../server/integrations/egress.ts');
  let stopped = '';
  try {
    c.checkConfig(false);
  } catch (e: any) {
    stopped = e instanceof c.ConfigError ? e.message : `not a ConfigError: ${e?.message}`;
  }
  const cf = c.config;
  console.log(
    'RESULT ' +
      JSON.stringify({
        egress: cf.egress,
        proactivity: cf.proactivity.mode,
        cap: cf.proactivity.cap,
        actCeiling: cf.agentLoop.actCeiling,
        auth: cf.auth.mode,
        keepTranscripts: cf.agentLoop.keepTranscripts,
        toolTiers: cf.agentLoop.toolTiers,
        demoDates: cf.demoDates,
        problems: c.configProblems,
        warnings: c.configWarnings,
        stopped,
        line: c.settingsLine(),
        outside: egressCheck('https://api.example.com/v1').ok,
        inside: egressCheck('http://192.168.1.20:11434/v1').ok,
      }),
  );
  process.exit(0);
}

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let failures = 0;
function check(name: string, ok: boolean, detail?: unknown) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`);
  if (!ok) {
    failures++;
    if (detail !== undefined) console.log('      ', JSON.stringify(detail).slice(0, 600));
  }
}

// Every variable a case may set; none of them comes from this shell.
const SET = ['SULLAM_EGRESS', 'SULLAM_PROACTIVITY', 'SULLAM_PROACTIVITY_CAP', 'SULLAM_ACT_CEILING', 'SULLAM_AUTH_MODE', 'SULLAM_KEEP_TRANSCRIPTS', 'SULLAM_TOOL_TIERS', 'SULLAM_DEMO_DATES', 'SULLAM_EGRESS_ALLOW', 'SULLAM_CONFIG'];
type Read = {
  egress: string;
  proactivity: string;
  cap: string;
  actCeiling: string | null;
  auth: string;
  keepTranscripts: string;
  toolTiers: string;
  demoDates: string;
  problems: string[];
  warnings: string[];
  stopped: string;
  line: string;
  outside: boolean;
  inside: boolean;
};
const scratch: string[] = [];
const tmp = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'sullam-config-check-'));
  scratch.push(d);
  return d;
};
function caseEnv(vars: Record<string, string>, file: { text?: string; path?: string | null }) {
  const dir = tmp();
  const env: Record<string, string | undefined> = { ...process.env, SULLAM_DATA_DIR: dir };
  for (const k of SET) delete env[k];
  // A file of the case's own, so a sullam.config.yaml in this folder never takes part; path null: no SULLAM_CONFIG.
  if (file.path !== null) {
    const cfg = file.path || path.join(dir, 'config.yaml');
    if (!file.path) fs.writeFileSync(cfg, file.text || '');
    env.SULLAM_CONFIG = cfg;
  }
  return Object.assign(env, vars);
}
/** The settings as read with exactly these variables and this config file. */
function read(vars: Record<string, string>, file: { text?: string; path?: string | null } = {}): Read {
  const r = spawnSync(process.execPath, ['--import', 'tsx', fileURLToPath(import.meta.url), '--config'], { cwd: ROOT, env: caseEnv(vars, file), encoding: 'utf8', timeout: 60_000 });
  const line = (r.stdout || '').split('\n').find((l) => l.startsWith('RESULT '));
  if (!line) throw new Error(`reading the settings failed: ${(r.stderr || r.stdout || '').slice(-800)}`);
  return JSON.parse(line.slice(7));
}
const fine = (s: Read) => !s.problems.length && !s.stopped;
const stoppedOn = (s: Read, ...words: string[]) => s.problems.length === 1 && words.every((w) => s.stopped.includes(w));

// ---- nothing set: the defaults, as before ---------------------------------------------------------------------
const none = read({});
check(
  'nothing set: egress open, initiative autonomous up to draft, own level left to the workspace, sign-in auto, transcripts internal, no problem and no warning',
  fine(none) && !none.warnings.length && none.egress === 'open' && none.proactivity === 'autonomous' && none.cap === 'draft' && none.actCeiling === null && none.auth === 'auto' && none.keepTranscripts === 'internal' && none.toolTiers === 'full' && none.demoDates === 'follow',
  none,
);

// ---- the outside connection -----------------------------------------------------------------------------------
for (const v of ['local_only', 'Local-Only', 'local-only ', 'LOCAL ONLY']) {
  const s = read({ SULLAM_EGRESS: v });
  check(`SULLAM_EGRESS="${v}" is local-only: an outside address is refused and a local one allowed`, fine(s) && s.egress === 'local-only' && !s.outside && s.inside, s);
}
const typo = read({ SULLAM_EGRESS: 'localonly' });
check(
  'SULLAM_EGRESS=localonly (a value it does not know) stops the start, naming the variable, what was written and the two values it takes; before, it ran open',
  stoppedOn(typo, 'SULLAM_EGRESS', '"localonly"', 'open, local-only'),
  typo,
);
const inFile = read({}, { text: 'egress: Local_Only\n' });
check('egress: Local_Only in the config file is local-only', fine(inFile) && inFile.egress === 'local-only' && !inFile.outside, inFile);
const fileTypo = read({}, { text: 'egress: closed\n' });
check('egress: closed in the config file stops the start, naming the key as "egress in the config file"', stoppedOn(fileTypo, 'egress in the config file', '"closed"'), fileTypo);
const envWins = read({ SULLAM_EGRESS: 'local-only' }, { text: 'egress: open\n' });
check('the environment still wins over the file', fine(envWins) && envWins.egress === 'local-only', envWins);
const blank = read({ SULLAM_EGRESS: '' }, { text: 'egress: local-only\n' });
check('an empty variable is not set: the file decides', fine(blank) && blank.egress === 'local-only', blank);

// ---- how much Sullam does on its own --------------------------------------------------------------------------
const off = read({ SULLAM_PROACTIVITY: 'Off' });
check('SULLAM_PROACTIVITY=Off is off (before: autonomous)', fine(off) && off.proactivity === 'off', off);
const sug = read({ SULLAM_PROACTIVITY: ' SUGGEST ' });
check('SULLAM_PROACTIVITY=" SUGGEST " is suggest', fine(sug) && sug.proactivity === 'suggest', sug);
const proTypo = read({ SULLAM_PROACTIVITY: 'none' });
check('SULLAM_PROACTIVITY=none stops the start and names off, suggest, autonomous', stoppedOn(proTypo, 'SULLAM_PROACTIVITY', '"none"', 'off, suggest, autonomous'), proTypo);
const capTypo = read({ SULLAM_PROACTIVITY_CAP: 'suggestion' });
check('SULLAM_PROACTIVITY_CAP=suggestion stops the start (before: draft)', stoppedOn(capTypo, 'SULLAM_PROACTIVITY_CAP', 'suggest, draft'), capTypo);
const draft = read({ SULLAM_ACT_CEILING: 'Draft' });
check('SULLAM_ACT_CEILING=Draft is draft (before: left to the workspace, which lets a personal one act)', fine(draft) && draft.actCeiling === 'draft', draft);
const ceilTypo = read({ SULLAM_ACT_CEILING: 'drafts' });
check('SULLAM_ACT_CEILING=drafts stops the start', stoppedOn(ceilTypo, 'SULLAM_ACT_CEILING', 'draft, act'), ceilTypo);
const ceilFile = read({}, { text: 'agentLoop:\n  actCeiling: DRAFT\n' });
check('agentLoop.actCeiling: DRAFT in the file is draft', fine(ceilFile) && ceilFile.actCeiling === 'draft', ceilFile);

// ---- sign-in and what is kept ---------------------------------------------------------------------------------
const oidc = read({ SULLAM_AUTH_MODE: 'OIDC' });
check('SULLAM_AUTH_MODE=OIDC is oidc', fine(oidc) && oidc.auth === 'oidc', oidc);
const authTypo = read({ SULLAM_AUTH_MODE: 'sso' });
check('SULLAM_AUTH_MODE=sso stops the start (before: auto)', stoppedOn(authTypo, 'SULLAM_AUTH_MODE', '"sso"'), authTypo);
const keepNone = read({ SULLAM_KEEP_TRANSCRIPTS: 'None' });
check('SULLAM_KEEP_TRANSCRIPTS=None is none', fine(keepNone) && keepNone.keepTranscripts === 'none', keepNone);
const keepTypo = read({ SULLAM_KEEP_TRANSCRIPTS: 'never' });
check('SULLAM_KEEP_TRANSCRIPTS=never stops the start (before: internal, which keeps them)', stoppedOn(keepTypo, 'SULLAM_KEEP_TRANSCRIPTS'), keepTypo);
const yamlBool = read({}, { text: 'agentLoop:\n  keepTranscripts: false\n' });
check('keepTranscripts: false (a YAML true or false, not a value it takes) stops the start and shows the value as written', stoppedOn(yamlBool, 'agentLoop.keepTranscripts in the config file is false'), yamlBool);
const two = read({ SULLAM_EGRESS: 'localonly', SULLAM_PROACTIVITY: 'Of' });
check('two unknown safety values: both named in one message', two.problems.length === 2 && two.stopped.includes('These settings need') && two.stopped.includes('SULLAM_EGRESS') && two.stopped.includes('SULLAM_PROACTIVITY'), two);

// ---- settings that are not about safety: a warning, and the default ------------------------------------------
const tiers = read({ SULLAM_TOOL_TIERS: 'ful' });
check('SULLAM_TOOL_TIERS=ful starts all the same, with a warning that names it and the default used', fine(tiers) && tiers.toolTiers === 'full' && tiers.warnings.length === 1 && tiers.warnings[0].includes('SULLAM_TOOL_TIERS') && tiers.warnings[0].includes('using full'), tiers);
const tail = read({ SULLAM_TOOL_TIERS: 'Tail' });
check('SULLAM_TOOL_TIERS=Tail is tail', fine(tail) && tail.toolTiers === 'tail' && !tail.warnings.length, tail);

// ---- the config file itself -----------------------------------------------------------------------------------
const nowhere = read({}, { path: path.join(os.tmpdir(), 'sullam-config-check-nope', 'sullam.yaml') });
check('SULLAM_CONFIG naming a file that is not there stops the start and names the path (before: silently the defaults)', stoppedOn(nowhere, 'SULLAM_CONFIG points at', 'sullam-config-check-nope'), nowhere);
const broken = read({}, { text: 'egress: local-only\nagentLoop:\n  actCeiling: draft\n   helpers: [1\n' });
check('a file that is not YAML stops the start, naming the file and the line', broken.problems.length === 1 && /config\.yaml could not be read \(line \d+, column \d+\)/.test(broken.stopped), broken);
const list = read({}, { text: '- egress: local-only\n' });
check('a file that is a list, not settings, stops the start', stoppedOn(list, 'holds no settings'), list);
const empty = read({}, { text: '# nothing yet\n' });
check('a file with only comments is fine: the defaults', fine(empty) && empty.egress === 'open' && !empty.warnings.length, empty);
const unread = read({}, { text: 'agentloop:\n  actCeiling: draft\nagentLoop:\n  actceiling: draft\negres: local-only\n' });
check(
  'keys Sullam does not read are warnings, each named, with the key it may have meant (agentloop, agentLoop.actceiling); egres has no near key',
  fine(unread) &&
    unread.actCeiling === null &&
    unread.warnings.length === 3 &&
    unread.warnings.some((w) => w.includes('"agentloop"') && w.includes('did you mean "agentLoop"')) &&
    unread.warnings.some((w) => w.includes('"agentLoop.actceiling"') && w.includes('did you mean "agentLoop.actCeiling"')) &&
    unread.warnings.some((w) => w.includes('"egres"') && w.endsWith('so it does nothing.')),
  unread.warnings,
);
const example = read({}, { path: path.join(ROOT, 'sullam.config.example.yaml') });
check('sullam.config.example.yaml reads with no problem and no warning', fine(example) && !example.warnings.length, { problems: example.problems, warnings: example.warnings });
if (!fs.existsSync(path.join(ROOT, 'sullam.config.yaml'))) {
  const noFile = read({}, { path: null });
  check('no SULLAM_CONFIG and no sullam.config.yaml: the defaults, and the line says there is no config file', fine(noFile) && noFile.line.startsWith('no config file'), noFile);
}

// ---- the line said at start -----------------------------------------------------------------------------------
const said = read({ SULLAM_EGRESS: 'local-only', SULLAM_PROACTIVITY: 'suggest', SULLAM_ACT_CEILING: 'draft', SULLAM_AUTH_MODE: 'password' });
check(
  'the settings line names the file, the data folder, egress, initiative, own level and sign-in',
  ['config file ', 'data folder ', 'egress local-only', 'initiative up to suggest', 'own level at most draft', 'sign-in password'].every((w) => said.line.includes(w)),
  said.line,
);

// ---- a real start ---------------------------------------------------------------------------------------------
// With a value it does not know, the server stops before it listens: exit 1, the message on stderr, no stack trace.
const bad = spawnSync(process.execPath, ['--import', 'tsx', 'server/index.ts'], { cwd: ROOT, env: caseEnv({ SULLAM_EGRESS: 'localonly', PORT: '0', SULLAM_VOICE_AUTO_FETCH: '0' }, {}), encoding: 'utf8', timeout: 60_000 });
check(
  'a real start with SULLAM_EGRESS=localonly exits 1 and says why, with no stack trace',
  bad.status === 1 && bad.stderr.includes('Sullam did not start') && bad.stderr.includes('SULLAM_EGRESS is "localonly"') && !/\n\s+at /.test(bad.stderr),
  { status: bad.status, signal: bad.signal, stderr: bad.stderr.slice(-600) },
);
// With good settings, written another way, plus a key it does not read: it starts, warns, and says the settings line.
const good = await new Promise<{ out: string; err: string; code: number | null }>((resolve) => {
  const child = spawn(process.execPath, ['--import', 'tsx', 'server/index.ts'], {
    cwd: ROOT,
    env: caseEnv({ SULLAM_EGRESS: 'Local_Only', PORT: '0', SULLAM_VOICE_AUTO_FETCH: '0' }, { text: 'agentloop:\n  helpers: 2\n' }),
  });
  let out = '';
  let err = '';
  const timer = setTimeout(() => child.kill('SIGKILL'), 90_000);
  child.stdout.on('data', (b) => {
    out += b;
    if (out.includes('egress local-only')) child.kill('SIGTERM');
  });
  child.stderr.on('data', (b) => (err += b));
  child.on('exit', (code) => {
    clearTimeout(timer);
    resolve({ out, err, code });
  });
});
check('a real start with SULLAM_EGRESS=Local_Only listens and says "egress local-only" in its settings line', /\[sullam\] .*egress local-only/.test(good.out), { out: good.out.slice(-600), err: good.err.slice(-300) });
check('the same start warns about agentloop, the key it does not read', good.err.includes('warning: "agentloop" in the config file is not a setting Sullam reads'), good.err.slice(-600));

for (const d of scratch) fs.rmSync(d, { recursive: true, force: true });
console.log(failures ? `\n${failures} check(s) failed` : '\nconfig-check: all passed');
process.exit(failures ? 1 : 0);
