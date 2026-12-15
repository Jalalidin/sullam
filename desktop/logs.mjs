// What the desktop app keeps about itself, on this computer only; nothing here is sent anywhere. Only Node's own
// modules: scripts/desktop-check.mts runs this without Electron.
// - logs/startup.log: one line per launch, the moment each named step of the start was reached, in milliseconds
//   from the start of the app's process, and the server's own steps. scripts/trial/measure-startup.mjs prints it
//   after each run, so a slower step shows by name.
// - logs/desktop.log: the window's page crashing or hanging, and Electron's other processes stopping.
// - Crash reports (Crashpad, written by Electron): pruned here after 30 days.
//
// The steps, in the order they are usually reached (the login shell's answer can come at any point before fork):
//   main       the app's own code is loaded             ready      Electron is ready
//   window     the main window exists                   welcome    the "starting" screen has loaded
//   path       the login shell answered (or gave up)    secret     the key to Sullam's secrets is read
//   fork       the server process is started             listening  the server said it listens
//   page       Sullam's page has loaded                  content    the page shows Sullam (sign-in, setup or home)
import fs from 'node:fs';
import path from 'node:path';

/** Keeps a log below this many bytes: when it grows past, the older half goes. */
const KEEP_BYTES = 256 * 1024;

/** Appends one line to a log file and keeps the file small. Never throws: a log is not worth stopping for. */
export function appendLine(file, line, keepBytes = KEEP_BYTES) {
  try {
    fs.appendFileSync(file, line.endsWith('\n') ? line : line + '\n', { mode: 0o600 });
    if (fs.statSync(file).size > keepBytes) {
      const text = fs.readFileSync(file, 'utf8');
      const cut = text.indexOf('\n', text.length - Math.floor(keepBytes / 2));
      fs.writeFileSync(file, cut >= 0 ? text.slice(cut + 1) : '', { mode: 0o600 });
    }
  } catch {
    /* the disk is full or the folder is gone */
  }
}

/**
 * A timeline for one launch. `mark` keeps the first time a step is reached; `write` writes the line once and
 * ignores later calls, so a second start of the server (a restart, Try again) does not add a line.
 */
export function createTimeline({ file, now = () => performance.now(), keepBytes = KEEP_BYTES }) {
  const ms = {};
  const info = {};
  let written = false;
  return {
    mark(step, at = now()) {
      if (!written && !(step in ms)) ms[step] = Math.round(at);
    },
    note(key, value) {
      if (!written) info[key] = value;
    },
    has: (step) => step in ms,
    get written() {
      return written;
    },
    write(extra = {}) {
      if (written) return null;
      written = true;
      const line = { at: new Date().toISOString(), ...info, ...extra, ms: { ...ms } };
      appendLine(file, JSON.stringify(line), keepBytes);
      return line;
    },
  };
}

/** The last launch's line from a startup log, or null. */
export function lastLaunch(file) {
  try {
    const lines = fs.readFileSync(file, 'utf8').trim().split('\n');
    return JSON.parse(lines[lines.length - 1]);
  } catch {
    return null;
  }
}

/** Deletes files under `dir` (three folders deep at most) last changed more than `days` ago whose names match. Returns how many. */
export function pruneOld(dir, days, match = () => true, at = Date.now()) {
  let gone = 0;
  const cut = at - days * 86_400_000;
  const walk = (d, depth) => {
    let list = [];
    try {
      list = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of list) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) {
        if (depth < 3) walk(p, depth + 1);
      } else if (e.isFile() && match(e.name)) {
        try {
          if (fs.statSync(p).mtimeMs < cut) {
            fs.rmSync(p, { force: true });
            gone++;
          }
        } catch {
          /* gone meanwhile */
        }
      }
    }
  };
  walk(dir, 0);
  return gone;
}
