// Puts the packed app in /Applications in place of the installed one (npm run desktop:install).
// Afterwards there is one Sullam: the running one quits first, the installed one is kept as a zip in
// release/ (an archive, so macOS does not list it as a second Sullam), and the packed app is moved, not
// copied, so no other copy is left for Spotlight, "Open with" or sullam:// links to find. Never a trial
// build. Opens the new app unless --no-open. macOS answers already given (microphone, Calendar, folders,
// the screen) carry over, since every build is signed with the same certificate (desktop/pack.mjs).
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SOURCE = path.join(ROOT, 'release', 'Sullam-darwin-arm64', 'Sullam.app');
const TARGET = '/Applications/Sullam.app';
const LSREGISTER = '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister';

const run = (cmd, args) => execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const version = (app) => run('/usr/bin/plutil', ['-extract', 'CFBundleShortVersionString', 'raw', path.join(app, 'Contents', 'Info.plist')]);
const running = () => spawnSync('/usr/bin/pgrep', ['-f', `${TARGET}/Contents/`]).status === 0;
const wait = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
function fail(message) {
  console.error(`install: ${message}`);
  process.exit(1);
}

if (process.platform !== 'darwin') fail('this installs the Mac app');
if (!fs.existsSync(SOURCE)) fail(`no packed app at ${path.relative(ROOT, SOURCE)}: run npm run desktop:pack first`);
const buildJson = path.join(SOURCE, 'Contents', 'Resources', 'app', 'desktop', 'build.json');
if (fs.existsSync(buildJson) && JSON.parse(fs.readFileSync(buildJson, 'utf8')).trial === true) fail('that is a trial build: pack again without SULLAM_PACK_TRIAL');
run('/usr/bin/codesign', ['--verify', '--deep', '--strict', SOURCE]);
const next = version(SOURCE);

// The running app quits as on ⌘Q, so its server closes its data cleanly. Never forced.
if (running()) {
  spawnSync('/usr/bin/osascript', ['-e', `tell application "${TARGET}" to quit`]);
  for (let i = 0; i < 60 && running(); i++) wait(500);
  if (running()) fail('the installed Sullam did not quit: quit it, then run this again');
}

if (fs.existsSync(TARGET)) {
  const was = version(TARGET);
  let zip = path.join(ROOT, 'release', `previous-${was}.zip`);
  for (let i = 2; fs.existsSync(zip); i++) zip = path.join(ROOT, 'release', `previous-${was}-${i}.zip`);
  run('/usr/bin/ditto', ['-c', '-k', '--keepParent', TARGET, zip]);
  if (!fs.statSync(zip).size) fail(`the archive of ${was} is empty; ${TARGET} was left as it was`);
  fs.rmSync(TARGET, { recursive: true, force: true });
  console.log(`install: ${was} kept as ${path.relative(ROOT, zip)}`);
}

try {
  fs.renameSync(SOURCE, TARGET);
} catch (e) {
  if (e.code !== 'EXDEV') throw e;
  run('/usr/bin/ditto', [SOURCE, TARGET]);
  fs.rmSync(SOURCE, { recursive: true, force: true });
}
run('/usr/bin/codesign', ['--verify', '--deep', '--strict', TARGET]);
spawnSync(LSREGISTER, ['-u', SOURCE]);
spawnSync(LSREGISTER, ['-f', TARGET]);
console.log(`install: ${next} is now ${TARGET}`);
if (!process.argv.includes('--no-open')) spawnSync('/usr/bin/open', [TARGET]);
