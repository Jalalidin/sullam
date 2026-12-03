// Puts the packed Mac app on this version's GitHub release, so another Mac can download it.
//
//   npm run desktop:pack            builds release/Sullam-darwin-arm64/Sullam.app
//   (tag, push and create the GitHub release as usual)
//   npm run release:upload          zips the app and adds it to release vX.Y.Z
//
// Only the personal edition goes up. A client edition (another app name, a client's pack inside, or
// an edition file) is refused: it stays on this computer.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const fail = (m: string): never => {
  console.error(m);
  process.exit(1);
};
const run = (cmd: string, args: string[]) => execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

if (process.platform !== 'darwin') fail('Run this on a Mac.');
const { version } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as { version: string };
const tag = `v${version}`;
const arch = process.arch;
const app = path.join(root, 'release', `Sullam-darwin-${arch}`, 'Sullam.app');
if (!fs.existsSync(app)) fail(`${path.relative(root, app)} is missing: run npm run desktop:pack first.`);

// The download must match the tag.
const built = run('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleShortVersionString', path.join(app, 'Contents', 'Info.plist')]);
if (built !== version) fail(`The packed app is ${built} and package.json is ${version}: pack again.`);

// Personal edition only: the generic packs and no edition file.
const res = path.join(app, 'Contents', 'Resources', 'app');
const GENERIC = new Set(['starter', 'demo-municipal']);
const packs = fs.readdirSync(path.join(res, 'packs')).filter((p) => !p.startsWith('.'));
const extra = packs.filter((p) => !GENERIC.has(p));
if (extra.length) fail(`Not uploaded: the build holds ${extra.join(', ')}. Only the personal edition goes on GitHub.`);
if (fs.existsSync(path.join(res, 'desktop', 'build.json'))) fail('Not uploaded: this is a client edition.');

try {
  run('codesign', ['--verify', '--deep', '--strict', app]);
} catch {
  fail('Not uploaded: the app signature does not verify. Pack again.');
}
try {
  run('gh', ['release', 'view', tag, '--json', 'tagName']);
} catch {
  fail(`No GitHub release ${tag} yet: create it first.`);
}

const zip = path.join(root, 'release', `Sullam-${version}-mac-${arch}.zip`);
fs.rmSync(zip, { force: true });
run('ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', app, zip]);
const mb = Math.round(fs.statSync(zip).size / 1e6);
console.log(`Uploading ${path.basename(zip)} (${mb} MB) to ${tag}…`);
run('gh', ['release', 'upload', tag, zip, '--clobber']);
console.log(`Done. ${tag} now carries ${path.basename(zip)}.`);
