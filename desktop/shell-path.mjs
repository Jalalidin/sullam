// The PATH the person's own Terminal has. Apps opened from the Dock get a minimal PATH, so Codex, Claude Code or
// Grok installed through Homebrew, npm or their own installers would look missing. The login shell is asked once,
// in the background while the window opens (desktop/main.mjs starts it before the app is ready and waits for it
// only just before starting the server). A slow or broken shell profile gets five seconds, then the usual places
// are used. Only Node's own modules here: scripts/desktop-check.mts runs this without Electron.
import { spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';

const MARK = '__SULLAM__';
const FOUND = new RegExp(`${MARK}(.*?)${MARK}`, 's');

/**
 * Asks the login shell for its PATH. Never rejects. Resolves as soon as the shell has printed it (a program the
 * profile left running cannot hold the answer), or with `timeout` / `failed` and no folders.
 * @returns {Promise<{ dirs: string[], status: 'ok' | 'timeout' | 'failed', ms: number }>}
 */
export function askLoginShell({ shell = process.env.SHELL || '/bin/zsh', timeoutMs = 5000, env = process.env } = {}) {
  const t0 = performance.now();
  return new Promise((resolve) => {
    let child = null;
    let out = '';
    let timer = null;
    let done = false;
    const finish = (status, dirs = []) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({ dirs, status, ms: Math.round(performance.now() - t0) });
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
      child = spawn(shell, ['-ilc', `printf "${MARK}%s${MARK}" "$PATH"`], { env, stdio: ['ignore', 'pipe', 'ignore'], detached: true });
    } catch {
      return finish('failed');
    }
    child.on('error', () => finish('failed'));
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (s) => {
      out = (out + s).slice(-256 * 1024);
      const m = out.match(FOUND);
      if (m) finish('ok', m[1].split(':').filter(Boolean));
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
