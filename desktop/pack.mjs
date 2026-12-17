// Builds the Sullam desktop app for this computer: release/Sullam-<platform>-<arch>/.
// Run `npm run build` first so dist/web holds the web app the window loads.
// The app is signed ad hoc (macOS needs a signature to run on Apple silicon); a client release would
// be signed with the vendor's Developer ID and notarised instead.
import { FuseState, FuseV1Options, FuseVersion, flipFuses, getCurrentFuseWire } from '@electron/fuses';
import { packager } from '@electron/packager';
import { buildHelper } from './build-helper.mjs';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
if (!fs.existsSync(path.join(root, 'dist', 'web', 'index.html'))) {
  console.error('dist/web is missing: run `npm run build` first.');
  process.exit(1);
}

// Only the packs this build is for go in (SULLAM_SHIP_PACKS=<pack> or demo-municipal,<pack>), so one
// client's pack never travels in another client's build. Default: the empty product (first run asks
// for the organisation) plus the demonstration it can load as sample data.
const GENERIC = ['starter', 'demo-municipal'];
const ship = (process.env.SULLAM_SHIP_PACKS || GENERIC.join(',')).split(',').map((s) => s.trim()).filter(Boolean);
for (const p of ship) if (!fs.existsSync(path.join(root, 'packs', p, 'pack.yaml'))) {
  console.error(`packs/${p} is not a pack (SULLAM_SHIP_PACKS).`);
  process.exit(1);
}
// A client edition gets its own name (SULLAM_APP_NAME="Sullam <Client>"); with a single non-demo pack it
// opens that pack. Both go into desktop/build.json for the bundle only.
const name = (process.env.SULLAM_APP_NAME || 'Sullam').trim();
const edition = name !== 'Sullam' || (ship.length === 1 && !GENERIC.includes(ship[0]));
// SULLAM_PACK_TRIAL=1 packs a build for trying only: it honours SULLAM_USER_DATA (its own profile, no
// keychain), a fixed launch token and a debugging port (desktop/main.mjs). Never install one.
const trial = process.env.SULLAM_PACK_TRIAL === '1';
const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const buildFile = path.join(root, 'desktop', 'build.json');
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Speech models are the heaviest thing in the app. One goes in: Whisper small (about 240 MB, good in
// Arabic and English). SULLAM_SHIP_MODELS picks others (folders under models/, comma separated):
// onnx-community/whisper-base makes a light build (about 78 MB, weaker in Arabic), `none` ships no
// local model (dictation then needs a connected speech model), `all` ships everything in models/.
// A model folder is kept together with the folders above it: onnx-community, onnx-community/whisper-small, and all inside.
const keepPaths = (m) => {
  const parts = m.split('/').map(esc);
  return [...parts.slice(0, -1).map((_, i) => `${parts.slice(0, i + 1).join('/')}$`), `${parts.join('/')}($|/)`];
};
const models = (process.env.SULLAM_SHIP_MODELS || 'onnx-community/whisper-small').split(',').map((s) => s.trim()).filter(Boolean);
// SULLAM_SHIP_VOICE=1 also puts the natural voice for calls inside the app (about 0.85 GB more), for a
// computer that cannot download it; otherwise the desktop app fetches it by itself after its first start.
const VOICE = ['voice/nemotron-3.5-asr-560ms', 'voice/silero-vad', 'voice/smart-turn-v3.2', 'voice/pocket-tts'];
if (process.env.SULLAM_SHIP_VOICE === '1' && !models.includes('all')) models.push(...VOICE.filter((v) => !models.includes(v)));
const modelRule =
  models.includes('all')
    ? []
    : models.includes('none')
      ? [/^\/models\/(?!README\.md$)/]
      : [new RegExp(`^/models/(?!README\\.md$|${models.flatMap(keepPaths).join('|')})`)];
for (const m of models) if (!['all', 'none'].includes(m) && !fs.existsSync(path.join(root, 'models', m, m.startsWith('voice/') ? '' : 'config.json'))) {
  console.error(m.startsWith('voice/') ? `models/${m} is not there (SULLAM_SHIP_VOICE). Fetch it with: sh scripts/spike/voice/fetch.sh` : `models/${m} is not there (SULLAM_SHIP_MODELS). Fetch it with: npm run models:fetch -- ${m}`);
  process.exit(1);
}

// Paths are matched from the project root. Source, demo data, tests and tooling stay out; the built
// web app, the server, the chosen packs, the search models and the agent bridge scripts go in.
const ignore = [
  new RegExp(`^/packs/(?!(${ship.map(esc).join('|')})($|/))`),
  /\/private_terms\.txt$/,
  /^\/\.private-terms\.txt$/,
  /^\/\.git($|\/)/,
  // Claude Code's settings and its worktrees: whole copies of the project, each with its own data folder.
  // Git leaves them out (.git/info/exclude), so they are easy to miss; 0.11.0 and 0.12.0 carried them.
  /^\/\.claude($|\/)/,
  /^\/data[^/]*($|\/)/, // data, data-<pack>, data.bak-..., every local data folder
  ...modelRule,
  /^\/release($|\/)/,
  /^\/docs($|\/)/,
  /^\/practice($|\/)/, // the practice system for trying connections: a developer aid, not part of the product
  /^\/web($|\/)/,
  /^\/scripts\/(?!agents($|\/))/,
  /^\/Dockerfile$/,
  /^\/docker-compose\.yml$/,
  /^\/vite\.config\.ts$/,
  /^\/desktop\/(pack|install)\.mjs$/,
  /^\/desktop\/(mac-helper|build-helper\.mjs)($|\/)/, // the helper's source; its program (desktop/bin) goes in
  /^\/packs\/[^/]+\/e2e\.mts$/,
  ...(edition || trial ? [] : [/^\/desktop\/build\.json$/]),
  /\.DS_Store$/,
  // Bundled into dist/web by Vite, never loaded by the server.
  /^\/node_modules\/(lucide-react|react|react-dom|dompurify|scheduler|marked|highlight\.js|katex|@fontsource|@types)($|\/)/,
  // The browser build of the search engine (about 90 MB). The server loads onnxruntime-node only.
  /^\/node_modules\/onnxruntime-web($|\/)/,
  // Transformers.js: only the Node build is loaded (the rest are browser builds and source maps).
  /^\/node_modules\/@huggingface\/transformers\/dist\/(?!transformers\.node\.(mjs|cjs)$)/,
  /^\/node_modules\/@huggingface\/transformers\/(src|types)($|\/)/,
  // Reading scans: Node loads the "-lstm" cores with their .wasm file. The other cores and the
  // ".wasm.js" copies are for browsers (about 34 MB).
  /^\/node_modules\/tesseract\.js-core\/tesseract-core(-simd|-relaxedsimd)?\.(js|wasm)$/,
  /^\/node_modules\/tesseract\.js-core\/.*\.wasm\.js$/,
  // Text recognition reads the 4.0.0_best_int language files only (server/kb/reading.ts).
  /^\/node_modules\/@tesseract\.js-data\/[^/]+\/4\.0\.0($|\/)/,
  // Source maps and type declarations are never read at run time.
  /^\/node_modules\/.*\.(map|d\.ts|d\.mts|d\.cts)$/,
  // The search engine's native library for other systems (about 150 MB).
  new RegExp(`^/node_modules/onnxruntime-node/bin/napi-v\\d+/(?!${process.platform}($|/))`),
  new RegExp(`^/node_modules/onnxruntime-node/bin/napi-v\\d+/${process.platform}/(?!${process.arch}($|/))`),
];

// The Mac helper for Calendar, Reminders and Contacts, compiled fresh for this build (desktop/build-helper.mjs).
const helper = buildHelper();
const written = edition || trial;
if (written) fs.writeFileSync(buildFile, JSON.stringify({ ...(edition ? { name, pack: ship.length === 1 ? ship[0] : null } : {}), ...(trial ? { trial: true } : {}) }, null, 2) + '\n');
const [appPath] = await packager({
  dir: root,
  out: path.join(root, 'release'),
  overwrite: true,
  name,
  executableName: 'Sullam',
  appBundleId: slug === 'sullam' ? 'app.sullam.desktop' : `app.sullam.desktop.${slug.replace(/^sullam-/, '')}`,
  appCategoryType: 'public.app-category.productivity',
  icon: path.join(root, 'desktop', 'assets', 'icon'),
  asar: false, // the server runs from real files (TypeScript through tsx, ONNX search models)
  prune: true,
  ignore,
  protocols: [{ name: 'Sullam', schemes: ['sullam'] }],
  extendInfo: {
    NSMicrophoneUsageDescription: 'Sullam uses the microphone only while you dictate, talk to it in a call, or record a meeting.',
    // Without this sentence macOS refuses Sullam's requests to other apps (Apple Calendar) without asking.
    NSAppleEventsUsageDescription: 'Sullam asks other apps, such as Calendar and Notes, to do what you asked it to.',
    // Calendar, Reminders and Contacts (stage 11): macOS asks once, when the person presses Allow in Sullam.
    NSCalendarsFullAccessUsageDescription: 'Sullam reads and changes your calendar when you ask it to.',
    NSCalendarsUsageDescription: 'Sullam reads and changes your calendar when you ask it to.',
    NSRemindersFullAccessUsageDescription: 'Sullam reads and changes your reminders when you ask it to.',
    NSRemindersUsageDescription: 'Sullam reads and changes your reminders when you ask it to.',
    NSContactsUsageDescription: 'Sullam looks up people in your contacts when you ask it to.',
    LSApplicationCategoryType: 'public.app-category.productivity',
    NSHumanReadableCopyright: 'Installed in your own environment.',
  },
  darwinDarkModeSupport: true,
  // Offline build machines: a folder holding electron-v<version>-<platform>-<arch>.zip.
  ...(process.env.SULLAM_ELECTRON_ZIP_DIR ? { electronZipDir: process.env.SULLAM_ELECTRON_ZIP_DIR } : {}),
}).finally(() => written && fs.rmSync(buildFile, { force: true }));

// Fuses, switched in the Electron binary itself before signing (stage 14). Off: running the app's binary
// as plain Node (ELECTRON_RUN_AS_NODE), Node options from the environment (NODE_OPTIONS) and the Node
// debugger from the command line (--inspect). Each would let any other program run its own code as
// Sullam, with what macOS allowed Sullam. The server runs as a utility process instead (main.mjs).
const electronBinary = process.platform === 'darwin' ? path.join(appPath, `${name}.app`) : path.join(appPath, process.platform === 'win32' ? 'Sullam.exe' : 'Sullam');
await flipFuses(electronBinary, {
  version: FuseVersion.V1,
  resetAdHocDarwinSignature: false, // signed below
  [FuseV1Options.RunAsNode]: false,
  [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
  [FuseV1Options.EnableNodeCliInspectArguments]: false,
});
const wire = await getCurrentFuseWire(electronBinary);
for (const f of [FuseV1Options.RunAsNode, FuseV1Options.EnableNodeOptionsEnvironmentVariable, FuseV1Options.EnableNodeCliInspectArguments])
  if (wire[f] !== FuseState.DISABLE) {
    console.error(`The ${FuseV1Options[f]} fuse is still on in ${electronBinary}.`);
    process.exit(1);
  }

// Signing on macOS. With no certificate the app is signed ad hoc: it runs, but every build is a
// different app to macOS, so the microphone, Calendar, folder and screen answers are asked again. A
// code-signing certificate in the keychain gives every build the same identity, and those answers last
// from build to build. (Sullam's own key no longer lives in the keychain from 0.9.2, desktop/secret.mjs,
// so no build asks for the Mac's password.) SULLAM_SIGN_IDENTITY names the certificate, or one called
// "Sullam Local Signing" is picked up by itself (docs/DESKTOP.md says how to make one; "-" forces ad hoc).
const LOCAL_IDENTITY = 'Sullam Local Signing';
function signingIdentity() {
  const wanted = (process.env.SULLAM_SIGN_IDENTITY || '').trim();
  if (wanted === '-') return '-';
  let names = [];
  try {
    names = [...execFileSync('security', ['find-identity', '-p', 'codesigning'], { encoding: 'utf8' }).matchAll(/"([^"]+)"/g)].map((m) => m[1]);
  } catch {
    /* no keychain to ask: ad hoc */
  }
  if (wanted && !names.includes(wanted)) console.warn(`No signing certificate called "${wanted}" in the keychain; signing ad hoc.`);
  return names.includes(wanted || LOCAL_IDENTITY) ? wanted || LOCAL_IDENTITY : '-';
}

if (process.platform === 'darwin') {
  const app = path.join(appPath, `${name}.app`);
  const identity = signingIdentity();
  // The helper sits among the app's files, where --deep does not look for programs: it is signed by itself first.
  const inApp = path.join(app, 'Contents', 'Resources', 'app', 'desktop', 'bin', 'sullam-mac');
  if (helper && fs.existsSync(inApp)) execFileSync('codesign', ['--force', '--sign', identity, '--identifier', 'app.sullam.desktop.mac-helper', inApp], { stdio: 'inherit' });
  execFileSync('codesign', ['--force', '--deep', '--sign', identity, app], { stdio: 'inherit' });
  console.log(`Built ${app}${identity === '-' ? ' (signed ad hoc)' : ` (signed as "${identity}")`}${trial ? ' — a TRIAL build: never install it' : ''}`);
  if (identity === '-')
    console.warn(
      [
        '',
        'Signed ad hoc: macOS treats this build as a new app. It asks for the Mac password before Sullam may',
        'read its key, and it forgets what was allowed (the microphone among them) since the last build.',
        `To make that last, create the certificate "${LOCAL_IDENTITY}" once (docs/DESKTOP.md, "Why macOS asks for the password after each new build").`,
        '',
      ].join('\n'),
    );
} else console.log(`Built ${appPath}`);
