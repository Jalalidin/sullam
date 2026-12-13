// Sullam desktop app (Electron). The window is a thin native frame around the same Sullam the
// client installs on its servers:
// - "Run on this computer" (the default, no question asked on first open): starts the Sullam server
//   privately on 127.0.0.1 with a random launch token, keeps its data in the app's own folder and
//   only this window may talk to it.
// - "Connect to my organisation's server" (Sullam menu, or the link on first run): opens the
//   organisation's Sullam address instead.
// Nothing here talks to an AI provider. Sign-ins to AI accounts and connected systems happen in the
// system browser; an organisation's single sign-on runs in the main window (guard.mjs), and the
// identity provider's pages never get the bridge.
import { app, BrowserWindow, Menu, MessageChannelMain, Notification, Tray, crashReporter, desktopCapturer, dialog, globalShortcut, ipcMain, nativeImage, nativeTheme, powerMonitor, powerSaveBlocker, safeStorage, screen, session, shell, systemPreferences, utilityProcess } from 'electron';
import { execFile, execFileSync, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as tailscale from './tailscale.mjs';
import { createBrowserHost } from './browser.mjs';
import { loadSecret } from './secret.mjs';
import { askLoginShell, mergePath } from './shell-path.mjs';
import { appendLine, createTimeline, pruneOld } from './logs.mjs';
import { MIN_SIZE, windowPlace } from './window-place.mjs';
import { afterNavigation, navDecision, originOf, trustedSender } from './guard.mjs';

const MAIN_AT = performance.now(); // the start-up timeline's first step (desktop/logs.mjs)

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const IS_MAC = process.platform === 'darwin';
const PREFERRED_PORT = 47310;
const WELCOME = path.join(HERE, 'welcome.html');
const WELCOME_URL = pathToFileURL(WELCOME).href;
const PANEL_URL = pathToFileURL(path.join(HERE, 'panel.html')).href;

// A client edition (desktop/build.json, written by pack.mjs) carries its own name and pack, so it
// keeps its own profile and data apart from any other Sullam on the same computer.
const BUILD = (() => {
  try {
    return JSON.parse(fs.readFileSync(path.join(HERE, 'build.json'), 'utf8'));
  } catch {
    return {};
  }
})();
const APP_NAME = typeof BUILD.name === 'string' && BUILD.name.trim() ? BUILD.name.trim() : 'Sullam';
const PACK_DIR = typeof BUILD.pack === 'string' && /^[a-z0-9-]+$/.test(BUILD.pack) ? path.join(ROOT, 'packs', BUILD.pack) : null;

app.setName(APP_NAME);
// A trial: Sullam run from source, or a build packed for trying (SULLAM_PACK_TRIAL=1 puts `trial` in
// build.json), started with SULLAM_USER_DATA=/somewhere. Only a trial takes its own profile, a fixed
// launch token or a debugging port. Any program could start an installed build with those (`open --env`,
// `--args`) and drive it with what macOS allowed Sullam, so an installed build refuses to start with
// them rather than ignore them, which would also put a trial on the real profile (stage 14).
const TRIAL_BUILD = !app.isPackaged || BUILD.trial === true;
const TRIAL = TRIAL_BUILD && !!process.env.SULLAM_USER_DATA;
if (!TRIAL_BUILD) {
  const asked = ['remote-debugging-port', 'remote-debugging-pipe'].filter((sw) => app.commandLine.hasSwitch(sw));
  if (process.env.SULLAM_USER_DATA) asked.push('SULLAM_USER_DATA');
  if (asked.length) {
    console.error(`${APP_NAME} does not start with ${asked.join(', ')}: those are for trial builds only.`);
    process.exit(1);
  }
}
// A trial profile keeps away from the real one and never touches the system keychain (no password prompt).
if (TRIAL) app.setPath('userData', path.resolve(process.env.SULLAM_USER_DATA));
if (TRIAL) app.commandLine.appendSwitch('use-mock-keychain');
// A trial runs out of sight unless SULLAM_TRIAL_SHOW=1: no Dock icon, no window on the screen, no
// menu-bar icon and no keyboard shortcut, so the installed Sullam stays the only one the person sees.
// It is reached through its own port (and a debugging port).
const QUIET = TRIAL && process.env.SULLAM_TRIAL_SHOW !== '1';
const FIRST = app.requestSingleInstanceLock();
if (!FIRST) app.quit();

// ---- settings ------------------------------------------------------------------------
const userData = app.getPath('userData');
const settingsFile = path.join(userData, 'desktop.json');
const logDir = path.join(userData, 'logs');
const dataDir = path.join(userData, 'data');
fs.mkdirSync(logDir, { recursive: true });

// ---- what the app keeps about itself (desktop/logs.mjs), on this computer only -----------------------
// The start-up timeline (logs/startup.log, one line per launch), the window's troubles (logs/desktop.log), and
// crash reports: Electron writes them to the profile's Crashpad folder, readable by this account only, and never
// uploads them; they are deleted after 30 days. They are there for the person to attach to a support request.
const timeline = createTimeline({ file: path.join(logDir, 'startup.log') });
timeline.mark('main', MAIN_AT);
const desktopLog = (line) => appendLine(path.join(logDir, 'desktop.log'), `${new Date().toISOString()} ${line}`);
const crashDir = path.join(userData, 'Crashpad');
if (FIRST) {
  try {
    fs.mkdirSync(crashDir, { recursive: true, mode: 0o700 });
    app.setPath('crashDumps', crashDir);
    crashReporter.start({ uploadToServer: false });
  } catch (e) {
    desktopLog(`crash reports are off: ${e.message}`);
  }
}

function readSettings() {
  try {
    return JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
  } catch {
    return {};
  }
}
function saveSettings(patch) {
  const next = { ...readSettings(), ...patch };
  fs.writeFileSync(settingsFile, JSON.stringify(next, null, 2), { mode: 0o600 });
  return next;
}

// Apps opened from the Dock get a minimal PATH, so Codex, Claude Code or Grok installed through Homebrew, npm
// or their own installers would look missing. The login shell is asked at once, in the background
// (desktop/shell-path.mjs): the window opens meanwhile, and only the server, which needs the PATH to find those
// tools, waits for the answer. A shell that has not answered within five seconds is left, and the usual places
// are used. The same question asks for the Grok and Gemini keys, which the Dock does not pass on either: the
// server connects a key it has not met before (server/providers/index.ts), so a key kept in a shell profile
// makes calls work without pasting it. A key already set for the app is left alone; the values go only into the
// server's environment and are never logged.
const SHELL_KEYS = ['XAI_API_KEY', 'GEMINI_API_KEY'];
const pathReady =
  !FIRST || process.platform === 'win32'
    ? Promise.resolve()
    : askLoginShell({ keys: SHELL_KEYS }).then((r) => {
        process.env.PATH = mergePath(process.env.PATH, r.dirs);
        for (const [name, value] of Object.entries(r.values)) if (!process.env[name]) process.env[name] = value;
        timeline.mark('path');
        timeline.note('shell', { status: r.status, ms: r.ms });
        if (r.status !== 'ok') desktopLog(`the login shell gave no PATH (${r.status} after ${r.ms} ms); the usual places are used`);
      });

// The server seals API keys and tokens with SULLAM_SECRET, kept in a file only this account can read
// (desktop/secret.mjs says why it left the keychain). When the keychain is still read, once to move the
// key out or always with `"keychain": true`, it is read without holding the app, and if macOS has not
// answered within a second and a half the window says that macOS is asking and the Dock icon bounces,
// so an unseen password window no longer looks like a start that hangs. Running from source without a
// trial profile, the data folder keeps its own key.
async function serverSecret() {
  if (!app.isPackaged && !TRIAL) return undefined;
  const keychain = readSettings().keychain === true;
  let asked = false;
  const watched = (p) => {
    const t = setTimeout(() => {
      asked = true;
      showWelcome('keychain', keychain ? {} : { moving: '1' });
      if (IS_MAC) app.dock?.bounce('critical');
    }, 1500);
    return p.finally(() => clearTimeout(t));
  };
  try {
    return await loadSecret({
      dir: userData,
      dataDir,
      keychain,
      store: {
        decrypt: (b) => watched(safeStorage.decryptStringAsync(b)).then((r) => r.result),
        encrypt: (s) => watched(safeStorage.encryptStringAsync(s)),
      },
    });
  } finally {
    if (asked) showWelcome('starting');
  }
}

function freePort(preferred) {
  const tryPort = (port) =>
    new Promise((resolve) => {
      const srv = net.createServer();
      srv.once('error', () => resolve(null));
      srv.listen(port, '127.0.0.1', () => {
        const got = srv.address().port;
        srv.close(() => resolve(got));
      });
    });
  return tryPort(preferred).then((p) => p || tryPort(0));
}

// ---- the local server ----------------------------------------------------------------
// The server runs as an Electron utility process (stage 14), not as this binary in "plain Node" mode:
// the packed app has that mode switched off (the RunAsNode fuse, desktop/pack.mjs), so no other program
// can start Sullam's signed binary as Node and borrow what macOS allowed Sullam. Its helpers (the local
// models, the voice) are started here on its behalf, from the fixed list below, each with a message
// port of its own to the server.
let server = null; // { child, port, token, origin, exited }
let quitting = false;

const HELPERS = {
  model: path.join(ROOT, 'server', 'kb', 'modelChild.ts'),
  voice: path.join(ROOT, 'server', 'voice', 'local', 'voiceChild.ts'),
};
// What a helper may inherit: never the server's keys or secrets.
const HELPER_ENV = ['PATH', 'HOME', 'TMPDIR', 'LANG', 'NODE_ENV', 'OMP_NUM_THREADS', 'TSX_TSCONFIG_PATH', 'SULLAM_MODELS_DIR'];

function helperHost(s) {
  const kids = new Map();
  const tell = (m) => {
    if (!s.exited) s.child.postMessage({ t: 'helper', ...m });
  };
  return {
    handle(m) {
      const id = typeof m.id === 'string' ? m.id.slice(0, 64) : '';
      if (!id) return;
      if (m.op === 'start') {
        const file = Object.hasOwn(HELPERS, m.kind) ? HELPERS[m.kind] : null;
        if (!file || kids.has(id)) return tell({ op: 'exit', id, code: 1 });
        const env = {};
        for (const k of HELPER_ENV) if (typeof m.env?.[k] === 'string') env[k] = m.env[k];
        const kid = utilityProcess.fork(file, [], { cwd: ROOT, env, stdio: ['ignore', 'ignore', 'pipe'], serviceName: `${APP_NAME} ${m.kind} helper` });
        kids.set(id, kid);
        kid.stderr?.on('data', (b) => tell({ op: 'stderr', id, text: String(b).slice(-4000) }));
        kid.once('exit', (code) => {
          kids.delete(id);
          tell({ op: 'exit', id, code });
        });
        const { port1, port2 } = new MessageChannelMain();
        kid.postMessage({ t: 'server' }, [port1]);
        s.child.postMessage({ t: 'helper', op: 'port', id }, [port2]);
      } else if (m.op === 'kill') {
        const kid = kids.get(id);
        if (!kid?.pid) return;
        // SIGKILL when asked: the ONNX runtime can crash in its own clean-up otherwise.
        if (m.hard) process.kill(kid.pid, 'SIGKILL');
        else kid.kill();
      }
    },
    stopAll() {
      for (const kid of kids.values()) if (kid.pid) process.kill(kid.pid, 'SIGKILL');
      kids.clear();
    },
  };
}

// 78: the secrets key does not open what the data folder keeps (server/key-check.ts, KEY_MISMATCH_CODE). The
// server stopped before changing anything and wrote what to do into server.log; the window says it in plain words.
const KEY_MISMATCH_CODE = 78;
function keyMismatch() {
  const e = new Error(
    "Sullam's key does not open the secrets kept in its data folder (model keys, sign-in secrets, connector tokens, mail passwords), so it stopped without changing anything. Sullam's key file (secret.key) was changed or is missing. Quit Sullam, put the earlier secret.key back, and open Sullam again. Show log says where it goes, and what to do if the earlier key is lost.",
  );
  e.messageAr =
    'مفتاح سُلّم لا يفتح الأسرار المحفوظة في مجلد بياناته (مفاتيح النماذج وأسرار تسجيل الدخول ورموز الموصلات وكلمات مرور البريد)، فتوقف دون أن يغيّر شيئًا. ملف مفتاح سُلّم (secret.key) تغيّر أو فُقد. أغلقوا سُلّم، وأعيدوا ملف secret.key السابق، ثم افتحوا سُلّم مجددًا. يبيّن «عرض السجل» أين يوضع الملف، وما العمل إذا ضاع المفتاح السابق.';
  return e;
}

// 73: another Sullam already uses this data folder (server/data-lock.ts, IN_USE_CODE). The server stopped before opening
// anything and wrote which process holds the folder into server.log.
const IN_USE_CODE = 73;
function inUse() {
  const e = new Error(
    'Another Sullam is already using this data folder, so this one stopped without changing anything. Only one can use it at a time. Quit the other one (Show log says which process it is), then open Sullam again.',
  );
  e.messageAr = 'نسخة أخرى من سُلّم تستخدم مجلد البيانات هذا الآن، فتوقفت هذه دون أن تغيّر شيئًا. لا يستخدم المجلدَ إلا سُلّم واحد في كل مرة. أغلقوا النسخة الأخرى (يبيّن «عرض السجل» أيّ عملية هي)، ثم افتحوا سُلّم مجددًا.';
  return e;
}

async function startServer() {
  const port = await freePort(readSettings().port || PREFERRED_PORT);
  saveSettings({ port });
  // A trial build may fix the launch token, so a check can reach the trial's server from outside the window.
  const token = (TRIAL && process.env.SULLAM_TRIAL_LAUNCH_TOKEN) || crypto.randomBytes(24).toString('base64url');
  const origin = `http://127.0.0.1:${port}`;
  const log = fs.openSync(path.join(logDir, 'server.log'), 'a');
  fs.writeSync(log, `\n---- ${new Date().toISOString()} starting on ${origin}\n`);
  let secret;
  try {
    // The login shell's PATH (asked since the app started) goes into the server's environment.
    [secret] = await Promise.all([serverSecret().then((v) => (timeline.mark('secret'), v)), pathReady]);
  } catch (e) {
    throw new Error(`Sullam could not read its key (${e.message}). If macOS asked for your password, choose Allow, then try again.`);
  }
  const userConfig = path.join(userData, 'sullam.config.yaml');
  const env = {
    ...process.env,
    NODE_ENV: 'production',
    PORT: String(port),
    SULLAM_HOST: '127.0.0.1',
    SULLAM_DATA_DIR: dataDir,
    SULLAM_PUBLIC_URL: origin,
    SULLAM_DESKTOP: '1',
    // The launch token and the secret go over the private channel below, never in the environment (stage 13).
    SULLAM_SECRETS_IPC: '1',
    ...(PACK_DIR ? { SULLAM_PACK_DIR: PACK_DIR } : {}),
  };
  delete env.NODE_OPTIONS;
  delete env.ELECTRON_RUN_AS_NODE;
  if (fs.existsSync(userConfig)) env.SULLAM_CONFIG = userConfig;
  const child = utilityProcess.fork(path.join(HERE, 'server-entry.mjs'), [], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'], serviceName: `${APP_NAME} Server` });
  timeline.mark('fork');
  const write = (b) => {
    try {
      fs.writeSync(log, b);
    } catch {
      /* the log is closed */
    }
  };
  child.stdout?.on('data', write);
  child.stderr?.on('data', write);
  child.postMessage({ t: 'secrets', token, secret: secret || null });
  // `starting`: set until the server listens, so its word (or its exit) ends the wait below.
  const s = { child, port, token, origin, exited: false, starting: null };
  // The channel also carries Sullam's browser (desktop/browser.mjs): its pages are windows of this app.
  const browser = createBrowserHost((m) => {
    if (!s.exited) child.postMessage(m);
  });
  const helpers = helperHost(s);
  child.on('message', (m) => {
    if (m?.t === 'browser') void browser.handle(m);
    else if (m?.t === 'helper') helpers.handle(m);
    else if (m?.t === 'screen') m.op === 'begin' ? screenBegin(String(m.app || '')) : screenEnd();
    else if (m?.t === 'awake') setAwake(m.on === true);
    else if (m?.t === 'listening') s.starting?.listening(m);
  });
  server = s;
  child.once('exit', (code) => {
    s.exited = true;
    s.starting?.exited(code);
    browser.closeAll();
    helpers.stopAll();
    screenEnd();
    setAwake(false);
    fs.closeSync(log);
    if (server === s) server = null;
    // 75: Sullam stopped to be started again (a restore from Settings → Backups applies at the next start).
    if (code === 75 && !quitting) return void openSullam();
    if (quitting) return;
    if (code === KEY_MISMATCH_CODE) {
      const e = keyMismatch();
      return void showError(e.message, 'server.log', e.messageAr);
    }
    if (code === IN_USE_CODE) {
      const e = inUse();
      return void showError(e.message, 'server.log', e.messageAr);
    }
    showError(`Sullam stopped unexpectedly (exit code ${code}).`);
  });
  // The server says when it listens (server/index.ts), over the channel above. Its health is asked as well, once a
  // second, only in case that word is lost. The first start seeds the demo and may load search models: 90 s.
  const how = await new Promise((resolve, reject) => {
    let poll = null;
    const limit = setTimeout(() => done(new Error('Sullam took too long to start.')), 90_000);
    function done(err, v) {
      clearTimeout(limit);
      clearTimeout(poll);
      s.starting = null;
      if (err) reject(err);
      else resolve(v);
    }
    s.starting = { listening: (m) => done(null, { by: 'message', boot: m.boot }), exited: (code) => done(code === KEY_MISMATCH_CODE ? keyMismatch() : code === IN_USE_CODE ? inUse() : new Error('Sullam stopped while starting.')) };
    if (s.exited) return done(new Error('Sullam stopped while starting.'));
    const ask = async () => {
      try {
        const r = await fetch(`${origin}/api/health`, { signal: AbortSignal.timeout(2000) });
        if (r.ok && s.starting) return done(null, { by: 'health' });
      } catch {
        /* not listening yet */
      }
      if (s.starting) poll = setTimeout(ask, 1000);
    };
    poll = setTimeout(ask, 1000);
  });
  timeline.mark('listening');
  timeline.note('listened', how.by);
  if (how.boot && typeof how.boot === 'object') timeline.note('server', Object.fromEntries(Object.entries(how.boot).filter(([k, v]) => /^[a-z]{1,20}$/.test(k) && Number.isFinite(v)).slice(0, 12)));
  return server;
}

// ---- keeping the Mac awake while Sullam works ------------------------------------------------------------
// The server says when work starts running and when none is left (server/agent/runtime.ts, syncAwake).
// Meanwhile macOS does not put the Mac to sleep for being idle, so long work, routines that are running
// and the phone's view of them carry on; the screen still turns off and locks as usual. Work waiting for
// a person does not hold it, and closing the lid still sleeps the Mac.
let awakeId = null;
function setAwake(on) {
  if (on && awakeId == null) awakeId = powerSaveBlocker.start('prevent-app-suspension');
  else if (!on && awakeId != null) {
    powerSaveBlocker.stop(awakeId);
    awakeId = null;
  }
}

// ---- using apps on the screen (stage 14) --------------------------------------------------------------
// While Sullam uses an app on the screen, a small panel stays on top of everything saying so, with Stop.
// Esc stops it too, and so does locking the screen. The server says when it begins and ends; a stop goes
// back to it. Sullam's own key presses go straight to the app (the helper posts them to it), so they never
// reach this Esc.
// Meanwhile the display is kept awake: Sullam's own clicks and keys do not count as the person being there, so
// an idle display would dim, sleep and lock the Mac, and locking ends the work half-way. The person can still
// lock the screen themselves, which stops it as before.
let screenPanel = null;
let screenOn = false;
let displayAwakeId = null;
function screenBegin(appName) {
  screenOn = true;
  if (displayAwakeId == null) displayAwakeId = powerSaveBlocker.start('prevent-display-sleep');
  const { workArea } = screen.getPrimaryDisplay();
  const W = 360;
  const H = 44;
  if (!screenPanel || screenPanel.isDestroyed()) {
    screenPanel = new BrowserWindow({
      width: W,
      height: H,
      x: Math.round(workArea.x + (workArea.width - W) / 2),
      y: workArea.y + 10,
      show: false,
      frame: false,
      transparent: true,
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      focusable: false,
      acceptFirstMouse: true,
      type: IS_MAC ? 'panel' : undefined,
      title: `${APP_NAME} is using an app`,
      webPreferences: { preload: path.join(HERE, 'panel-preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false, webviewTag: false },
    });
    screenPanel.setAlwaysOnTop(true, 'screen-saver');
    if (IS_MAC) screenPanel.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
    screenPanel.webContents.on('will-navigate', (e) => e.preventDefault());
  }
  void screenPanel.loadFile(path.join(HERE, 'panel.html'), { query: { app: appName.slice(0, 60) } });
  screenPanel.showInactive();
  if (!globalShortcut.isRegistered('Escape')) globalShortcut.register('Escape', () => stopScreen('esc'));
}
function screenEnd() {
  screenOn = false;
  if (displayAwakeId != null) {
    powerSaveBlocker.stop(displayAwakeId);
    displayAwakeId = null;
  }
  if (globalShortcut.isRegistered('Escape')) globalShortcut.unregister('Escape');
  if (screenPanel && !screenPanel.isDestroyed()) screenPanel.hide();
}
function stopScreen(why) {
  if (!screenOn) return;
  if (server && !server.exited) server.child.postMessage({ t: 'screen', op: 'stop', why });
  screenEnd();
}
ipcMain.on('panel:stop', (e) => {
  if (screenPanel && !screenPanel.isDestroyed() && trustedSender(e, screenPanel.webContents, { files: [PANEL_URL] })) stopScreen('stop');
});

function stopServer() {
  const s = server;
  server = null;
  if (!s || s.exited) return Promise.resolve();
  return new Promise((resolve) => {
    const kill = setTimeout(() => {
      if (s.child.pid) process.kill(s.child.pid, 'SIGKILL');
      resolve();
    }, 3000);
    s.child.once('exit', () => {
      clearTimeout(kill);
      resolve();
    });
    s.child.kill();
  });
}

// ---- phone access ----------------------------------------------------------------------
// The owner's phone reaches this computer's Sullam through Tailscale (desktop/tailscale.mjs). The
// switch lives in desktop.json (Settings → Phone). While it is on, this keeps three things agreeing:
// `tailscale serve` points at the server's port, the server knows which name to answer on
// (PUT /api/phone/door, which only this process can call), and the page knows the state.
let phone = { enabled: false, state: 'off', host: null, url: null, link: null, message: null };
let phoneChecked = 0;
let phoneTimer = null;
let phoneBusy = null;
const phoneEnabled = () => readSettings().phone?.enabled === true;

async function tellServer(host) {
  if (!server) return;
  try {
    await fetch(`${server.origin}/api/phone/door`, { method: 'PUT', headers: { 'content-type': 'application/json', 'x-sullam-launch': server.token }, body: JSON.stringify({ host }), signal: AbortSignal.timeout(5000) });
  } catch {
    /* the server is starting or stopping; the next round tells it */
  }
}

function applyPhone() {
  phoneBusy ||= (async () => {
    const enabled = phoneEnabled();
    try {
      if (!server || readSettings().mode === 'remote') phone = { enabled, state: 'remote', host: null, url: null, link: null, message: null };
      else if (!enabled) {
        await tailscale.disable(server.port);
        await tellServer(null);
        phone = { enabled, state: 'off', host: null, url: null, link: null, message: null };
      } else {
        const r = await tailscale.enable(server.port);
        // The door opens only once Tailscale really serves it, and closes again if that stops.
        await tellServer(r.state === 'on' ? r.host : null);
        phone = { enabled, state: r.state, host: r.host || null, url: r.url || null, link: r.link || null, message: r.message || null };
        // The first request makes Tailscale fetch this computer's certificate, so the phone need not wait for it.
        if (r.state === 'on') fetch(`${r.url}/api/health`, { signal: AbortSignal.timeout(10000) }).catch(() => {});
      }
    } catch (e) {
      phone = { enabled, state: 'error', host: null, url: null, link: null, message: String(e?.message || e).slice(0, 200) };
    }
    phoneChecked = Date.now();
    clearInterval(phoneTimer);
    // A tailnet name can change and serve can be switched off elsewhere: look again every minute.
    phoneTimer = enabled && !quitting ? setInterval(applyPhone, 60_000) : null;
    phoneBusy = null;
    if (win && !win.isDestroyed()) win.webContents.send('desktop:phone-changed', phone);
    return phone;
  })();
  return phoneBusy;
}

// ---- window --------------------------------------------------------------------------
let win = null;
let tray = null;
let allowedOrigin = null; // the only web origin this window may show
let pendingRoute = null;

function createWindow() {
  // The size and place it last had as an ordinary window, on a display that is there now (desktop/window-place.mjs).
  const displays = [screen.getPrimaryDisplay(), ...screen.getAllDisplays()].filter((d, i, all) => all.findIndex((o) => o.id === d.id) === i);
  const place = windowPlace(readSettings(), displays.map((d) => d.workArea));
  win = new BrowserWindow({
    width: place.width,
    height: place.height,
    x: place.x,
    y: place.y,
    minWidth: MIN_SIZE.width,
    minHeight: MIN_SIZE.height,
    show: false,
    title: APP_NAME,
    titleBarStyle: IS_MAC ? 'hiddenInset' : 'hidden',
    trafficLightPosition: { x: 16, y: 19 },
    titleBarOverlay: IS_MAC ? undefined : { color: '#00000000', symbolColor: nativeTheme.shouldUseDarkColors ? '#eeeeee' : '#191919', height: 40 },
    vibrancy: IS_MAC ? 'sidebar' : undefined,
    visualEffectState: 'followWindow',
    backgroundColor: IS_MAC ? '#00000000' : nativeTheme.shouldUseDarkColors ? '#191919' : '#fbfbfb',
    icon: path.join(HERE, 'assets', 'icon.png'),
    webPreferences: {
      preload: path.join(HERE, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webviewTag: false,
      spellcheck: true,
      additionalArguments: [`--sullam-version=${app.getVersion()}`],
    },
  });
  timeline.mark('window');
  const self = win;
  self.once('ready-to-show', () => {
    if (QUIET) return;
    if (place.maximized) self.maximize();
    self.show();
  });
  // Its ordinary size and place (what it returns to when no longer maximised), and whether it is maximised.
  const remember = () => {
    if (self.isDestroyed() || self.isMinimized() || self.isFullScreen()) return;
    saveSettings({ bounds: self.getNormalBounds(), maximized: self.isMaximized() });
  };
  const later = debounce(remember, 400);
  for (const ev of ['resize', 'move', 'maximize', 'unmaximize']) self.on(ev, later);
  // On the Mac, closing the window leaves Sullam running (as other Mac apps do) and only hides the window, so
  // opening it again from the Dock, the menu-bar icon or a notification is immediate and keeps the chat, its
  // scroll and what was being typed. Quitting closes it for real; elsewhere closing it quits Sullam.
  self.on('close', (e) => {
    remember();
    if (!IS_MAC || quitting) return;
    e.preventDefault();
    if (self.isFullScreen()) {
      self.once('leave-full-screen', () => self.hide());
      self.setFullScreen(false);
    } else self.hide();
  });
  self.on('closed', () => win === self && (win = null));

  const wc = self.webContents;
  wc.on('did-finish-load', () => wc.getURL().split(/[?#]/)[0] === WELCOME_URL && timeline.mark('welcome'));
  // A page whose process crashed, or was ended for using too much memory, would leave an empty window: it is
  // loaded again, once. Stopping again within a minute shows the welcome screen's error, with the log, instead.
  let reloadedAt = 0;
  wc.on('render-process-gone', (_e, d) => {
    desktopLog(`window: the page stopped (${d.reason}, exit code ${d.exitCode})`);
    if (quitting || self.isDestroyed()) return;
    if (Date.now() - reloadedAt > 60_000) {
      reloadedAt = Date.now();
      desktopLog('window: loading the page again');
      wc.reload();
    } else showError(`Sullam's window stopped twice in a minute (${d.reason}).`, 'desktop.log');
  });
  self.on('unresponsive', () => desktopLog('window: the page is not answering'));
  self.on('responsive', () => desktopLog('window: the page answers again'));

  keepInside(wc, { welcome: true, signIn: true });
}

// Both windows show Sullam and nothing else: new windows and other sites go to the system browser,
// whether the page asked to go there or a server redirected it. The one exception is single sign-on in
// the main window: Sullam's own sign-in start sends the window to the organisation's identity provider,
// which may show its pages there until it sends the person back (guard.mjs). Those pages get no bridge.
function keepInside(wc, { welcome = false, signIn = false } = {}) {
  const files = welcome ? [WELCOME_URL] : [];
  let sso = null;
  const decide = (e, url, kind) => {
    const d = navDecision({ url, kind, origin: allowedOrigin, files, sso, signIn });
    sso = d.sso;
    if (d.action === 'allow') return;
    e.preventDefault();
    openOutside(url);
  };
  wc.setWindowOpenHandler(({ url }) => {
    openOutside(url);
    return { action: 'deny' };
  });
  wc.on('will-navigate', (e, url) => decide(e, e.url ?? url, 'navigate'));
  // A server's redirect never fires will-navigate. Frames inside a page are left to the page's CSP.
  wc.on('will-redirect', (e, url, _inPlace, isMainFrame) => (e.isMainFrame ?? isMainFrame) && decide(e, e.url ?? url, 'redirect'));
  wc.on('did-navigate', (_e, url) => (sso = afterNavigation({ url, origin: allowedOrigin, files, sso })));
  wc.on('will-attach-webview', (e) => e.preventDefault());
}

function openOutside(url) {
  try {
    const u = new URL(url);
    if (u.protocol === 'https:' || u.protocol === 'http:') shell.openExternal(u.toString());
  } catch {
    /* not a URL */
  }
}

function showWelcome(view = 'choose', extra = {}) {
  allowedOrigin = null;
  dropQuick();
  const q = new URLSearchParams({ view, platform: process.platform, ...extra });
  win?.loadFile(WELCOME, { search: q.toString() });
}
// The log the error screen's "Show log" opens: the server's, or the window's own for a page that kept crashing.
let errorLog = 'server.log';
function showError(message, log = 'server.log', messageAr = '') {
  // An error before the first start finished ends that launch's timeline (desktop/logs.mjs).
  timeline.write({ error: String(message).slice(0, 200) });
  errorLog = log;
  showWelcome('error', { message, ...(messageAr ? { message_ar: messageAr } : {}), log: path.join(logDir, log) });
}

async function openSullam() {
  let s = readSettings();
  // First open: Sullam starts on this computer at once. An organisation's server is chosen later from
  // the Sullam menu, or from the link on the first-run screen (desktop:choose-server).
  if (!s.mode) s = saveSettings({ mode: 'local' });
  timeline.note('mode', s.mode);
  if (s.mode === 'remote') {
    allowedOrigin = new URL(s.remoteUrl).origin;
    updateMenu();
    const to = pendingRoute;
    pendingRoute = null;
    try {
      await win.loadURL(s.remoteUrl + (to ? `#${to}` : ''));
    } catch (e) {
      // Unreachable (Chromium's error page, still at Sullam's address), or the server redirected the window to
      // another address, which keepInside refuses (the load is aborted and the window stays where it was). A
      // navigation the page itself made while loading also aborts this load; that one is fine.
      if (win && (e.code !== 'ERR_ABORTED' || originOf(win.webContents.getURL()) !== allowedOrigin)) {
        return showError(`Sullam at ${allowedOrigin} could not be opened (${e.code || e.message}). If your organisation's address has changed, choose it again from the Sullam menu.`);
      }
    }
    timeline.mark('page');
    if (quickFill !== null) showQuick();
    return;
  }
  showWelcome('starting');
  try {
    if (!server) {
      await startServer();
      if (phoneEnabled()) void applyPhone(); // a new server has to be told its phone door again
    }
    allowedOrigin = server.origin;
    updateMenu();
    await win.loadURL(`${server.origin}/?launch=${server.token}${pendingRoute ? `#${pendingRoute}` : ''}`);
    timeline.mark('page');
    pendingRoute = null;
    // A sullam://ask link that started the app, or came while Sullam was starting.
    if (quickFill !== null) showQuick();
  } catch (e) {
    showError(e.message, 'server.log', e.messageAr);
  }
}

// ---- quick ask -----------------------------------------------------------------------------
// A small box over whatever is on screen, opened by a keyboard shortcut that works in every app or
// from the menu-bar icon. It is the page's composer alone (web/shell/Quick.tsx): sending opens the
// main window on the new chat. The window is built on first use and then only hidden, so it opens
// at once. The shortcut and its switch live in desktop.json and are set in Settings → General.
const QUICK_SHORTCUTS = ['Alt+Shift+Space', 'Control+Shift+Space', 'CommandOrControl+Shift+K', 'Alt+Shift+S'];
const QUICK_SIZE = { width: 744, height: 560 };
let quick = null;
let quickOrigin = null;
let quickRegistered = false;
let quickHold = false; // the page is showing a file picker: losing focus to it must not put the box away

function quickSettings() {
  const q = readSettings().quickAsk || {};
  return { enabled: q.enabled !== false, shortcut: QUICK_SHORTCUTS.includes(q.shortcut) ? q.shortcut : QUICK_SHORTCUTS[0] };
}
const quickState = () => ({ ...quickSettings(), registered: quickRegistered });

function registerQuick() {
  for (const s of QUICK_SHORTCUTS) globalShortcut.unregister(s);
  const q = quickSettings();
  quickRegistered = false;
  if (!q.enabled) return;
  try {
    // false when another app already holds these keys; Settings → General then says so.
    quickRegistered = globalShortcut.register(q.shortcut, toggleQuick);
  } catch {
    quickRegistered = false;
  }
}

function dropQuick() {
  const q = quick;
  quick = null;
  quickOrigin = null;
  if (q && !q.isDestroyed()) q.destroy();
}

function createQuick() {
  quick = new BrowserWindow({
    ...QUICK_SIZE,
    show: false,
    frame: false,
    transparent: true,
    hasShadow: false,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    // A panel takes the keyboard without bringing the app's main window in front of what the person is working in.
    type: IS_MAC ? 'panel' : undefined,
    title: `${APP_NAME} quick ask`,
    webPreferences: {
      preload: path.join(HERE, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webviewTag: false,
      spellcheck: true,
      additionalArguments: [`--sullam-version=${app.getVersion()}`, '--sullam-window=quick'],
    },
  });
  quick.setAlwaysOnTop(true, 'floating');
  // Over full-screen apps and on every desktop, without turning Sullam into a menu-bar-only app.
  if (IS_MAC) quick.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
  const self = quick;
  // Clicking anywhere else puts the box away. The short wait lets the page say first that it opened a file picker.
  self.on('blur', () => setTimeout(() => !self.isDestroyed() && !quickHold && !self.isFocused() && self.hide(), 120));
  self.webContents.on('did-fail-load', (_e, _code, _desc, _url, mainFrame) => mainFrame && quick === self && dropQuick());
  self.on('closed', () => quick === self && ((quick = null), (quickOrigin = null)));
  keepInside(self.webContents);
}

// Words handed to quick ask by sullam://ask (stage 8E), put in its box once the window shows them.
let quickFill = null;
function showQuick(fill) {
  if (typeof fill === 'string') quickFill = fill;
  // Nothing to ask yet (welcome screen, or the server is still starting): open the app instead; words
  // handed over wait for it (openSullam shows quick ask with them once Sullam is up).
  if (!allowedOrigin) return focusWindow();
  if (!quick || quick.isDestroyed()) createQuick();
  // On the screen the pointer is on, a little above the middle.
  const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
  quick.setBounds({
    x: Math.round(area.x + (area.width - QUICK_SIZE.width) / 2),
    y: Math.round(area.y + Math.max(40, area.height * 0.2)),
    ...QUICK_SIZE,
  });
  const reveal = () => {
    if (!quick || quick.isDestroyed()) return;
    quickHold = false;
    if (IS_MAC) quick.showInactive();
    else quick.show();
    quick.focus();
    // Into the box, never sent: the person reads it and presses Send.
    if (quickFill !== null) {
      quick.webContents.send('desktop:quick-fill', quickFill);
      quickFill = null;
    }
  };
  if (quickOrigin === allowedOrigin) return reveal();
  quickOrigin = allowedOrigin;
  const s = readSettings();
  const url = s.mode === 'remote' ? `${s.remoteUrl}#/quick` : `${server.origin}/?launch=${server.token}#/quick`;
  quick.webContents.once('did-finish-load', reveal);
  quick.loadURL(url).catch(() => dropQuick());
}

function toggleQuick() {
  if (quick && !quick.isDestroyed() && quick.isVisible()) quick.hide();
  else showQuick();
}

// ---- what macOS allows Sullam (stage 10) --------------------------------------------------
// macOS decides about the microphone for the whole app. The page used to ask Chromium alone, and when
// macOS never answered (an app it did not recognise after an update), the microphone simply never
// opened and nothing said why. Now the app asks macOS itself, answers the page at once when macOS has
// said no, and shows the person what macOS says (Settings → Tools and access).
/** 'granted' | 'not-determined' | 'denied' | 'restricted' | 'unknown'; always 'granted' off the Mac. */
function micStatus() {
  if (!IS_MAC) return 'granted';
  try {
    return systemPreferences.getMediaAccessStatus('microphone');
  } catch {
    return 'unknown';
  }
}
let micAsking = null;
/** Shows macOS's own question once (it is shared by every page asking meanwhile); resolves to the status after. */
function askMic() {
  if (!IS_MAC || micStatus() !== 'not-determined') return Promise.resolve(micStatus());
  micAsking ??= systemPreferences
    .askForMediaAccess('microphone')
    .catch(() => false)
    .then(() => micStatus())
    .finally(() => (micAsking = null));
  return micAsking;
}
// System Settings panes the page may open, by name only: the page never gives an address.
const PANES = {
  microphone: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone',
  automation: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Automation',
};
const bundlePath = () => (app.isPackaged ? path.resolve(process.execPath, '..', '..', '..') : null);
function bundleId() {
  const b = bundlePath();
  if (!b) return null;
  try {
    return execFileSync('/usr/bin/plutil', ['-extract', 'CFBundleIdentifier', 'raw', '-o', '-', path.join(b, 'Contents', 'Info.plist')], { encoding: 'utf8' }).trim() || null;
  } catch {
    return null;
  }
}
// How the app is signed decides whether macOS remembers what the person allowed: an ad hoc signature is
// a new app to macOS after every update (docs/DESKTOP.md, "Why macOS asks for the password after each new build").
let signing = null;
function signingState() {
  if (signing) return signing;
  const b = bundlePath();
  if (!IS_MAC || !b) return (signing = { kind: 'dev', signer: null });
  const r = spawnSync('/usr/bin/codesign', ['-dv', '--verbose=2', b], { encoding: 'utf8', timeout: 8000 });
  const out = `${r.stdout || ''}${r.stderr || ''}`;
  const signer = /^Authority=(.+)$/m.exec(out)?.[1]?.trim() || null;
  return (signing = { kind: /Signature=adhoc/.test(out) ? 'adhoc' : signer ? 'certificate' : 'unsigned', signer });
}
const privacyState = () => ({ platform: process.platform, microphone: micStatus(), signing: signingState(), canReset: IS_MAC && !!bundleId() });

// ---- permissions: only the Sullam origin, only what the app uses -------------------------
function lockDownSession() {
  // screen-wake-lock: a call keeps the screen on while it lasts (web/voice/audio.ts).
  const ok = new Set(['media', 'notifications', 'clipboard-sanitized-write', 'fullscreen', 'screen-wake-lock']);
  const fromSullam = (url) => {
    try {
      return !!allowedOrigin && new URL(url).origin === allowedOrigin;
    } catch {
      return false;
    }
  };
  session.defaultSession.setPermissionRequestHandler((wc, permission, cb, details) => {
    if (!ok.has(permission) || !fromSullam(details.requestingUrl || wc.getURL())) return cb(false);
    // The microphone also needs macOS: refused at once when macOS said no, asked when it never has.
    if (permission === 'media' && IS_MAC && (details.mediaTypes || []).includes('audio')) {
      const s = micStatus();
      if (s === 'denied' || s === 'restricted') return cb(false);
      if (s === 'not-determined') return void askMic().then((after) => cb(after === 'granted' || after === 'unknown'));
    }
    cb(true);
  });
  session.defaultSession.setPermissionCheckHandler((wc, permission, origin) => ok.has(permission) && fromSullam(origin || wc?.getURL() || ''));
  // Save as… on a file in a chat: the system save dialog (Electron's default when no path is set),
  // then the page is told where the file went so it can offer Show in Finder.
  session.defaultSession.on('will-download', (_e, item, wc) => {
    item.once('done', (_d, state) => {
      if (state !== 'completed' || !wc || wc.isDestroyed()) return;
      const p = item.getSavePath();
      if (p) wc.send('desktop:downloaded', { path: p, name: path.basename(p) });
    });
  });
  // "Take a screenshot" in the composer, and a meeting's computer sound: the person picks a screen or
  // window in the system picker (macOS 15+, which also offers the sound); elsewhere the first screen is
  // offered, with the computer's sound where Electron can capture it (Windows). Only the Sullam page may ask.
  session.defaultSession.setDisplayMediaRequestHandler(
    (request, callback) => {
      if (!fromSullam(request.securityOrigin || request.frame?.url || '')) return callback({});
      const sound = request.audioRequested && process.platform === 'win32' ? { audio: 'loopback' } : {};
      desktopCapturer
        .getSources({ types: ['screen', 'window'] })
        .then((sources) => callback(sources[0] ? { video: sources[0], ...sound } : {}))
        .catch(() => callback({}));
    },
    { useSystemPicker: true },
  );
}

// ---- bridge (see preload.cjs) ------------------------------------------------------------
// A message counts only from the main frame of the expected window while it shows Sullam itself
// (guard.mjs): not from a frame inside the page, and not from another site that ended up in the window.
const fromWindow = (e) => !!win && trustedSender(e, win.webContents, { origin: allowedOrigin });
const fromQuick = (e) => !!quick && !quick.isDestroyed() && trustedSender(e, quick.webContents, { origin: allowedOrigin });
const fromWelcome = (e) => !!win && trustedSender(e, win.webContents, { files: [WELCOME_URL] });

// The preload asks this before it exposes the bridge, so any other page in a window gets none.
ipcMain.on('desktop:may-bridge', (e) => {
  e.returnValue = fromWindow(e) || fromWelcome(e) || fromQuick(e);
});

// The page shows Sullam (preload.cjs says so once per load): the start's last step. The first one ends the
// launch's timeline; later ones (a reload) are ignored there.
ipcMain.on('desktop:content', (e) => {
  if (!fromWindow(e) || !allowedOrigin || timeline.written) return;
  timeline.mark('content');
  timeline.write();
});
ipcMain.on('desktop:badge', (e, n) => {
  if (!fromWindow(e)) return;
  const count = Math.max(0, Math.min(999, Number(n) || 0));
  app.setBadgeCount(count);
  tray?.setTitle(count ? ` ${count}` : '');
});
// Banners still showing, by the notification they came from, so one answered elsewhere can be taken away.
const notes = new Map();
ipcMain.on('desktop:notify', (e, n) => {
  if (!fromWindow(e) || !Notification.isSupported() || win.isFocused()) return;
  const id = typeof n?.id === 'string' ? n.id.slice(0, 80) : null;
  const note = new Notification({ title: String(n?.title || 'Sullam').slice(0, 120), body: String(n?.body || '').slice(0, 300), silent: false });
  note.on('click', () => {
    if (id) notes.delete(id);
    focusWindow();
    if (typeof n?.href === 'string' && n.href.startsWith('/')) win.webContents.send('desktop:navigate', n.href);
  });
  if (id) {
    notes.set(id, note);
    note.on('close', () => notes.get(id) === note && notes.delete(id));
    if (notes.size > 50) notes.delete(notes.keys().next().value);
  }
  note.show();
});
ipcMain.on('desktop:notify-close', (e, id) => {
  if (!fromWindow(e)) return;
  const close = (k) => {
    try {
      notes.get(k)?.close();
    } catch {
      /* already gone */
    }
    notes.delete(k);
  };
  if (typeof id === 'string') close(id);
  else for (const k of [...notes.keys()]) close(k);
});
// The page's language and whether it is one person's own Sullam (stage 9D): the menus follow.
ipcMain.on('desktop:ui', (e, p) => {
  if (!fromWindow(e)) return;
  const next = { lang: p?.lang === 'ar' ? 'ar' : 'en', personal: p?.personal !== false };
  if (next.lang === ui.lang && next.personal === ui.personal) return;
  Object.assign(ui, next);
  saveSettings({ uiLang: ui.lang, uiPersonal: ui.personal });
  updateMenu();
  updateTray();
});
ipcMain.on('desktop:theme', (e, theme) => {
  if (!fromWindow(e)) return;
  nativeTheme.themeSource = ['light', 'dark', 'system'].includes(theme) ? theme : 'system';
});
ipcMain.on('desktop:open-external', (e, url) => (fromWindow(e) || fromQuick(e)) && openOutside(String(url)));
ipcMain.handle('desktop:quick-get', (e) => (fromWindow(e) ? quickState() : null));
ipcMain.handle('desktop:quick-set', (e, p) => {
  if (!fromWindow(e)) return null;
  const next = quickSettings();
  if (typeof p?.enabled === 'boolean') next.enabled = p.enabled;
  if (QUICK_SHORTCUTS.includes(p?.shortcut)) next.shortcut = p.shortcut;
  saveSettings({ quickAsk: next });
  registerQuick();
  updateMenu();
  updateTray();
  return quickState();
});
ipcMain.on('desktop:quick-hide', (e) => fromQuick(e) && quick.hide());
ipcMain.on('desktop:quick-hold', (e, on) => fromQuick(e) && (quickHold = on === true));
ipcMain.on('desktop:quick-open', (e, to) => {
  if (!fromQuick(e)) return;
  quick.hide();
  openAt(typeof to === 'string' && to.startsWith('/') && !to.startsWith('//') ? to : '/');
});
ipcMain.on('desktop:choose-server', (e) => fromWindow(e) && switchServer());
// Settings → Phone: the switch and what Tailscale says. Reading looks again if the last look is old.
// Settings → Tools and access, and the microphone's error messages: what macOS allows Sullam.
ipcMain.handle('desktop:privacy-get', (e) => (fromWindow(e) || fromQuick(e) ? privacyState() : null));
ipcMain.handle('desktop:privacy-ask', async (e, what) => {
  if (!(fromWindow(e) || fromQuick(e)) || what !== 'microphone') return null;
  await askMic();
  return privacyState();
});
ipcMain.on('desktop:privacy-open', (e, what) => {
  if (!(fromWindow(e) || fromQuick(e)) || !IS_MAC || !Object.hasOwn(PANES, what)) return;
  void shell.openExternal(PANES[what]);
});
// "Ask again": macOS forgets its answer for this app, then asks once more. Only from the main window.
ipcMain.handle('desktop:privacy-reset', async (e, what) => {
  const id = bundleId();
  if (!fromWindow(e) || what !== 'microphone' || !IS_MAC || !id) return null;
  await new Promise((resolve) => execFile('/usr/bin/tccutil', ['reset', 'Microphone', id], { timeout: 8000 }, () => resolve()));
  await askMic();
  return privacyState();
});
ipcMain.handle('desktop:phone-get', (e) => (fromWindow(e) ? (Date.now() - phoneChecked > 4000 ? applyPhone() : phone) : null));
ipcMain.handle('desktop:phone-set', (e, p) => {
  if (!fromWindow(e)) return null;
  saveSettings({ phone: { enabled: p?.enabled === true } });
  return applyPhone();
});
// Folders: the system picker returns the folder the person chose; Finder shows a file the page names.
ipcMain.handle('desktop:pick-folder', async (e, words) => {
  const from = fromWindow(e) ? win : fromQuick(e) ? quick : null;
  if (!from) return null;
  if (from === quick) quickHold = true;
  try {
    const r = await dialog.showOpenDialog(from, {
      title: String(words?.title || 'Share a folder with Sullam').slice(0, 80),
      buttonLabel: String(words?.button || 'Share').slice(0, 30),
      properties: ['openDirectory', 'createDirectory'],
    });
    return r.canceled || !r.filePaths[0] ? null : r.filePaths[0];
  } finally {
    if (from === quick) quickHold = false;
  }
});
ipcMain.on('desktop:reveal', (e, p) => {
  if (!(fromWindow(e) || fromQuick(e))) return;
  const s = String(p || '');
  if (path.isAbsolute(s) && fs.existsSync(s)) shell.showItemInFolder(s);
});
ipcMain.handle('desktop:start', async (e, choice) => {
  if (!fromWelcome(e)) return { error: 'Not allowed.' };
  if (choice?.mode === 'remote') {
    let u;
    try {
      u = new URL(String(choice.url || '').trim());
    } catch {
      return { error: 'Enter the full address, for example https://sullam.your-organisation.ae' };
    }
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
    if (u.protocol !== 'https:' && !(u.protocol === 'http:' && local)) return { error: 'Use an https:// address. Plain http is allowed only for this computer.' };
    let moved = null;
    try {
      const r = await fetch(new URL('/api/health', u), { signal: AbortSignal.timeout(8000) });
      const j = await r.json();
      if (!j?.ok) throw new Error();
      if (originOf(r.url) !== u.origin) moved = originOf(r.url);
    } catch {
      return { error: `No Sullam answered at ${u.origin}. Check the address or your network.` };
    }
    // The window stays on the address chosen here and refuses redirects elsewhere, so ask for the final one.
    if (moved) return { error: `${u.origin} sends Sullam on to ${moved}. Enter ${moved} instead.` };
    saveSettings({ mode: 'remote', remoteUrl: u.origin + u.pathname.replace(/\/+$/, '') + '/' });
    if (server && phoneEnabled()) await tailscale.disable(server.port); // nothing is left pointing at a stopped server
    await stopServer(); // the local copy is not needed while connected elsewhere
  } else saveSettings({ mode: 'local' });
  setTimeout(openSullam, 0);
  return { ok: true };
});
ipcMain.on('desktop:retry', (e) => fromWelcome(e) && openSullam());
ipcMain.on('desktop:show-log', (e) => fromWelcome(e) && shell.openPath(path.join(logDir, errorLog)));

async function switchServer() {
  focusWindow();
  showWelcome('choose', { current: readSettings().mode || '' });
}

function focusWindow() {
  // Closed earlier (on macOS the app keeps running without its window): build it again, on Sullam.
  if (!win) {
    createWindow();
    openSullam();
    return;
  }
  if (QUIET) return;
  if (win.isMinimized()) win.restore();
  // Asked for from the quick-ask box, the menu-bar icon or a notification while another app is in front.
  if (IS_MAC) app.focus({ steal: true });
  win.show();
  win.focus();
}

/** Brings the main window forward on a page of Sullam. */
function openAt(to) {
  // No window, or no Sullam in it yet (welcome, starting): the page opens there once it loads.
  if (!win || !allowedOrigin) pendingRoute = to;
  if (!app.isReady()) return; // a link that started the app: the first window opens on it
  const had = !!win;
  focusWindow();
  if (had && allowedOrigin) win.webContents.send('desktop:navigate', to);
}

// sullam://open?to=/settings/me — used by the sign-in pages of AI accounts and by notifications.
// sullam://ask?text=… (stage 8E) — Shortcuts, Siri, a launcher: quick ask with the words in its box. The words
// are only typed in, never sent; the person reads them and presses Send. Control characters go, and at most
// QUICK_FILL_MAX characters are kept.
const QUICK_FILL_MAX = 4000;
function handleDeepLink(url) {
  try {
    const u = new URL(url);
    if (u.protocol === 'sullam:' && u.hostname === 'ask') {
      const text = (u.searchParams.get('text') || '').replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, '').slice(0, QUICK_FILL_MAX);
      if (!app.isReady() || !allowedOrigin) quickFill = text;
      else showQuick(text);
      return;
    }
    const to = u.searchParams.get('to') || '/';
    if (u.protocol !== 'sullam:' || !to.startsWith('/') || to.startsWith('//')) return;
    openAt(to);
  } catch {
    /* ignore malformed links */
  }
}

// ---- menus -------------------------------------------------------------------------------
const go = (to) => () => openAt(to);
// The menus and the menu-bar icon speak the language the page is in, and list what this workspace shows
// (stage 9D): the page says so over desktop:ui and the choice is kept for the next start.
const ui = { lang: readSettings().uiLang === 'ar' ? 'ar' : 'en', personal: readSettings().uiPersonal !== false };
const L = (en, ar) => (ui.lang === 'ar' ? ar : en);
const NAME_AR = /^sullam\b/i.test(APP_NAME) ? 'سُلّم' : APP_NAME;
const NAME = () => L(APP_NAME.split(' ')[0], NAME_AR);
function updateMenu() {
  const s = readSettings();
  const local = s.mode !== 'remote';
  const template = [
    ...(IS_MAC
      ? [
          {
            label: 'Sullam',
            submenu: [
              { role: 'about', label: L(`About ${APP_NAME}`, `حول ${NAME_AR}`) },
              { type: 'separator' },
              { label: L('Settings…', 'الإعدادات…'), accelerator: 'Cmd+,', click: go('/settings') },
              { label: L('Where Sullam Runs…', 'أين يعمل سُلّم…'), click: switchServer },
              { type: 'separator' },
              { role: 'services', label: L('Services', 'الخدمات') },
              { type: 'separator' },
              { role: 'hide', label: L(`Hide ${APP_NAME}`, `إخفاء ${NAME_AR}`) },
              { role: 'hideOthers', label: L('Hide Others', 'إخفاء الآخرين') },
              { role: 'unhide', label: L('Show All', 'إظهار الكل') },
              { type: 'separator' },
              { role: 'quit', label: L(`Quit ${APP_NAME}`, `إنهاء ${NAME_AR}`) },
            ],
          },
        ]
      : []),
    {
      label: L('File', 'ملف'),
      submenu: [
        { label: L('New Chat', 'محادثة جديدة'), accelerator: 'CmdOrCtrl+N', click: go('/?focus=1') },
        { label: L('Start a Meeting', 'بدء اجتماع'), click: go('/meeting/new') },
        { label: L('Quick Ask', 'سؤال سريع'), accelerator: quickRegistered ? quickSettings().shortcut : undefined, registerAccelerator: false, click: showQuick },
        { label: L(`Talk to ${NAME()}`, `تحدّث مع ${NAME()}`), click: go('/?talk=1') },
        // No accelerator: the page handles ⌘K itself, the menu item just presses it.
        { label: L('Search…', 'بحث…'), click: () => win?.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'K', modifiers: [IS_MAC ? 'meta' : 'control'] }) },
        { type: 'separator' },
        { label: L('Open Data Folder', 'فتح مجلد البيانات'), enabled: local, click: () => shell.openPath(dataDir) },
        { label: L('Show Log', 'عرض السجل التقني'), enabled: local, click: () => shell.openPath(path.join(logDir, 'server.log')) },
        ...(IS_MAC ? [] : [{ type: 'separator' }, { label: L('Settings…', 'الإعدادات…'), accelerator: 'Ctrl+,', click: go('/settings') }, { label: L('Where Sullam Runs…', 'أين يعمل سُلّم…'), click: switchServer }, { role: 'quit', label: L('Quit', 'إنهاء') }]),
        { type: 'separator' },
        { role: 'close', label: L('Close Window', 'إغلاق النافذة') },
      ],
    },
    {
      label: L('Edit', 'تحرير'),
      submenu: [
        { role: 'undo', label: L('Undo', 'تراجع') },
        { role: 'redo', label: L('Redo', 'إعادة') },
        { type: 'separator' },
        { role: 'cut', label: L('Cut', 'قص') },
        { role: 'copy', label: L('Copy', 'نسخ') },
        { role: 'paste', label: L('Paste', 'لصق') },
        { role: 'selectAll', label: L('Select All', 'تحديد الكل') },
      ],
    },
    {
      label: L('View', 'عرض'),
      submenu: [
        // The page handles ⌘\ itself (and remembers the choice); the menu item just presses it.
        { label: L('Toggle Sidebar', 'إظهار الشريط الجانبي أو إخفاؤه'), click: () => win?.webContents.sendInputEvent({ type: 'keyDown', keyCode: '\\', modifiers: [IS_MAC ? 'meta' : 'control'] }) },
        { type: 'separator' },
        { label: L('Chat', 'المحادثة'), accelerator: 'CmdOrCtrl+1', click: go('/') },
        { label: L('Library', 'المكتبة'), accelerator: 'CmdOrCtrl+2', click: go('/library') },
        // One person's workflows are on the Agent page (stage 8B); a team keeps its Workflows page here.
        ui.personal ? { label: L('Agent', 'الوكيل'), accelerator: 'CmdOrCtrl+3', click: go('/agent') } : { label: L('Workflows', 'مسارات العمل'), accelerator: 'CmdOrCtrl+3', click: go('/routines') },
        { label: L('Activity', 'النشاط'), accelerator: 'CmdOrCtrl+4', click: go('/activity') },
        { type: 'separator' },
        { role: 'reload', label: L('Reload', 'إعادة التحميل') },
        ...(app.isPackaged ? [] : [{ role: 'toggleDevTools' }]),
        { type: 'separator' },
        { role: 'resetZoom', label: L('Actual Size', 'الحجم الفعلي') },
        { role: 'zoomIn', label: L('Zoom In', 'تكبير') },
        { role: 'zoomOut', label: L('Zoom Out', 'تصغير') },
        { type: 'separator' },
        { role: 'togglefullscreen', label: L('Toggle Full Screen', 'ملء الشاشة') },
      ],
    },
    {
      role: 'windowMenu',
      label: L('Window', 'نافذة'),
      submenu: [
        { role: 'minimize', label: L('Minimize', 'تصغير إلى الشريط') },
        { role: 'zoom', label: L('Zoom', 'تكبير النافذة') },
        { type: 'separator' },
        { role: 'front', label: L('Bring All to Front', 'إحضار الكل إلى الأمام') },
      ],
    },
    { role: 'help', label: L('Help', 'مساعدة'), submenu: [{ label: L('Sullam Documentation', 'دليل سُلّم'), click: () => shell.openPath(path.join(ROOT, 'README.md')) }] },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function createTray() {
  const icon = nativeImage.createFromPath(path.join(HERE, 'assets', IS_MAC ? 'trayTemplate.png' : 'icon.png'));
  if (icon.isEmpty()) return;
  tray = new Tray(IS_MAC ? icon : icon.resize({ width: 16, height: 16 }));
  tray.setToolTip(APP_NAME);
  updateTray();
  tray.on('click', focusWindow);
}
function updateTray() {
  tray?.setContextMenu(
    Menu.buildFromTemplate([
      { label: L('New Chat', 'محادثة جديدة'), click: go('/?focus=1') },
      { label: L('Quick Ask', 'سؤال سريع'), accelerator: quickRegistered ? quickSettings().shortcut : undefined, registerAccelerator: false, click: showQuick },
      { label: L(`Talk to ${NAME()}`, `تحدّث مع ${NAME()}`), click: go('/?talk=1') },
      { label: L('Start a Meeting', 'بدء اجتماع'), click: go('/meeting/new') },
      { type: 'separator' },
      { label: L(`Open ${APP_NAME}`, `فتح ${NAME_AR}`), click: focusWindow },
      { label: L('Needs You', 'بانتظارك'), click: go('/activity?tab=needs') },
      { type: 'separator' },
      { role: 'quit', label: L(`Quit ${APP_NAME}`, `إنهاء ${NAME_AR}`) },
    ]),
  );
}

function debounce(fn, ms) {
  let t;
  return () => {
    clearTimeout(t);
    t = setTimeout(fn, ms);
  };
}

// ---- lifecycle ---------------------------------------------------------------------------
// A trial profile (SULLAM_USER_DATA) must not take over sullam:// links on this computer.
if (TRIAL) {
  /* links are not registered */
} else if (process.defaultApp) app.setAsDefaultProtocolClient('sullam', process.execPath, [path.resolve(process.argv[1] || '.')]);
else app.setAsDefaultProtocolClient('sullam');

app.on('open-url', (e, url) => {
  e.preventDefault();
  handleDeepLink(url);
});
app.on('second-instance', (_e, argv) => {
  const link = argv.find((a) => a.startsWith('sullam://'));
  if (link) handleDeepLink(link);
  else if (argv.includes('--quick')) showQuick(); // a launcher or a script: "Sullam --quick"
  else focusWindow();
});

app.whenReady().then(() => {
  timeline.mark('ready');
  timeline.note('version', app.getVersion());
  timeline.note('packaged', app.isPackaged);
  // A start that never showed Sullam (a server that is not answering, a remote one that is down) still gets its line.
  setTimeout(() => timeline.write({ unfinished: true }), 120_000).unref();
  // Once things are quiet: crash reports older than 30 days go.
  setTimeout(() => pruneOld(crashDir, 30, (name) => name.endsWith('.dmp')), 60_000).unref();
  app.setAboutPanelOptions({ applicationName: APP_NAME, applicationVersion: app.getVersion(), copyright: 'Installed in your own environment.' });
  if (QUIET) app.dock?.hide();
  else if (IS_MAC && app.dock) app.dock.setIcon(path.join(HERE, 'assets', 'icon.png'));
  lockDownSession();
  if (!QUIET) registerQuick();
  updateMenu();
  createWindow();
  if (!QUIET) createTray();
  openSullam();
  app.on('activate', focusWindow);
  // After sleep the tailnet may have come back with a different state: look at once, not in a minute.
  powerMonitor.on('resume', () => phoneEnabled() && void applyPhone());
  // A locked screen ends any use of an app on it (stage 14).
  powerMonitor.on('lock-screen', () => stopScreen('lock'));
});

// Electron's other processes (the GPU, the network, the server, its helpers) stopping unexpectedly, for the log.
app.on('child-process-gone', (_e, d) => {
  if (d.reason !== 'clean-exit' && !quitting) desktopLog(`${d.type}${d.name ? ` (${d.name})` : ''} stopped (${d.reason}, exit code ${d.exitCode})`);
});

// The server keeps running while the window is closed on macOS, like other Mac apps; quit stops it.
app.on('window-all-closed', () => {
  if (!IS_MAC) app.quit();
});
app.on('will-quit', () => globalShortcut.unregisterAll());
app.on('before-quit', (e) => {
  if (quitting) return;
  quitting = true;
  dropQuick();
  clearInterval(phoneTimer);
  if (!server) return;
  e.preventDefault();
  // Quitting closes the phone door too: nothing stays served from this computer. It opens again on the next start.
  const port = server.port;
  const closeDoor = phoneEnabled() ? Promise.race([tailscale.disable(port), new Promise((r) => setTimeout(r, 2500))]).catch(() => {}) : Promise.resolve();
  closeDoor.then(stopServer).then(() => app.quit());
});
