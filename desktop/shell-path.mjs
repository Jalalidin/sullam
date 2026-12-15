// The PATH the person's own Terminal has. Apps opened from the Dock get a minimal PATH, so Codex, Claude Code or
// Grok installed through Homebrew, npm or their own installers would look missing. The same question can carry a
// few named variables the Dock does not pass on either (main.mjs asks for the Grok and Gemini keys, so a key kept
// in a shell profile makes calls work without pasting it). The login shell is asked once,
// in the background while the window opens (desktop/main.mjs starts it before the app is ready and waits for it
// only just before starting the server). A slow or broken shell profile gets five seconds, then the usual places
// are used. Only Node's own modules here: scripts/desktop-check.mts runs this without Electron.
import { spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';

const MARK = '__SULLAM__';
/** A variable's name: capitals, digits and underscores, so it can be written into the shell's command as it is. */
const NAME = /^[A-Z_][A-Z0-9_]*$/;
/** A value worth taking: printable, no spaces, the length of a key. Anything else (a profile's stray output) is left. */
const VALUE = /^[\x21-\x7e]{8,400}$/;

/**
 * Asks the login shell for its PATH and, with `keys`, for those variables too. Never rejects. Resolves as soon as
 * the shell has printed them (a program the profile left running cannot hold the answer), or with `timeout` /
 * `failed`, no folders and no values. A variable the shell does not have, or whose value does not look like a key,
 * is left out of `values`. The values are only returned, never written anywhere.
 * @returns {Promise<{ dirs: string[], values: Record<string, string>, status: 'ok' | 'timeout' | 'failed', ms: number }>}
 */
export function askLoginShell({ shell = process.env.SHELL || '/bin/zsh', timeoutMs = 5000, env = process.env, keys = [] } = {}) {
  const names = keys.filter((k) => NAME.test(k));
  // PATH, then each variable, each closed by the mark: __SULLAM__<PATH>__SULLAM__<first>__SULLAM__…
  // The variables are read with printenv, not "$NAME": a profile with nounset (set -u) stops the shell at an unset
  // "$NAME" and the PATH would be lost with it, and printenv reads the same in zsh, bash and fish. By its full path,
  // so neither the profile's PATH nor an alias of the same name changes what runs.
  const command = [`printf "${MARK}%s${MARK}" "$PATH"`, ...names.map((n) => `/usr/bin/printenv ${n}; printf "${MARK}"`)].join('; ');
  const found = new RegExp(MARK + ['PATH', ...names].map(() => `(.*?)${MARK}`).join(''), 's');
  const t0 = performance.now();
  return new Promise((resolve) => {
    let child = null;
    let out = '';
    let timer = null;
    let done = false;
    const finish = (status, dirs = [], values = {}) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({ dirs, values, status, ms: Math.round(performance.now() - t0) });
      // Its own process group, so whatever the profile started goes too. An interactive shell ignores SIGTERM.
      if (status !== 'ok' && child?.pid) {
        try {
          process.kill(-child.pid, 'SIGKILL');
        } catch {
          /* already gone */
        }
        child.stdout?.destroy();
      }
    };
    timer = setTimeout(() => finish('timeout'), timeoutMs);
    try {
      child = spawn(shell, ['-ilc', command], { env, stdio: ['ignore', 'pipe', 'ignore'], detached: true });
    } catch {
      return finish('failed');
    }
    child.on('error', () => finish('failed'));
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (s) => {
      out = (out + s).slice(-256 * 1024);
      const m = out.match(found);
      if (!m) return;
      const values = {};
      names.forEach((n, i) => {
        const v = (m[i + 2] || '').trim();
        if (VALUE.test(v)) values[n] = v;
      });
      finish('ok', m[1].split(':').filter(Boolean), values);
    });
    child.on('close', () => finish('failed'));
    child.unref();
  });
}

/** The PATH to use: the login shell's folders first, then what the app was started with, then the usual places. */
export function mergePath(current, found = [], home = os.homedir()) {
  const parts = [...found, ...String(current || '').split(':')];
  parts.push('/opt/homebrew/bin', '/usr/local/bin', path.join(home, '.local/bin'), path.join(home, '.grok/bin'), path.join(home, '.npm-global/bin'));
  return [...new Set(parts.filter(Boolean))].join(':');
}
