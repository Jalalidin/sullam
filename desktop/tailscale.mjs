// Tailscale, driven from the desktop app, so the owner's phone can reach the Sullam on this computer.
//
// Tailscale gives each of a person's devices a private address that only their own devices can reach.
// `tailscale serve` makes this computer answer https on its own tailnet name and pass the request to
// Sullam's port on 127.0.0.1. Nothing is opened to the internet (that would be Funnel, which Sullam
// never switches on and refuses if it sees it: server/phone/door.ts).
//
// Only node: modules, so scripts/phone-desktop-check.mts can drive this against a stand-in tool.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const HTTPS_PORT = 443;

/** Where the command-line tool lives: the Mac App Store app, Tailscale's own installer, Homebrew, or PATH. */
export function findCli(env = process.env) {
  if (env.SULLAM_TAILSCALE_BIN) return fs.existsSync(env.SULLAM_TAILSCALE_BIN) ? { bin: env.SULLAM_TAILSCALE_BIN, env: {} } : null;
  // The app's own binary acts as the command-line tool when told to.
  const bundled = '/Applications/Tailscale.app/Contents/MacOS/Tailscale';
  if (process.platform === 'darwin' && fs.existsSync(bundled)) return { bin: bundled, env: { TAILSCALE_BE_CLI: '1' } };
  const name = process.platform === 'win32' ? 'tailscale.exe' : 'tailscale';
  for (const dir of ['/usr/local/bin', '/opt/homebrew/bin', ...(env.PATH || '').split(path.delimiter)]) {
    if (dir && fs.existsSync(path.join(dir, name))) return { bin: path.join(dir, name), env: {} };
  }
  return null;
}

/** Runs the tool and always resolves: a hang is cut off, and what it printed so far is kept. */
function run(cli, args, timeoutMs) {
  return new Promise((resolve) => {
    execFile(cli.bin, args, { env: { ...process.env, ...cli.env }, timeout: timeoutMs, killSignal: 'SIGKILL', maxBuffer: 4 * 1024 * 1024, encoding: 'utf8' }, (err, stdout, stderr) => {
      resolve({ ok: !err, timedOut: !!err?.killed, out: `${stdout || ''}\n${stderr || ''}`, stdout: stdout || '' });
    });
  });
}

const parse = (text) => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};
const firstLine = (text) => (text || '').split('\n').map((l) => l.trim()).find(Boolean) || '';
const enableLink = (text) => (text.match(/https:\/\/login\.tailscale\.com\/\S+/) || [])[0]?.replace(/[.,)]+$/, '') || null;

/**
 * This computer on the tailnet. { state: 'no-tailscale' | 'stopped' | 'signed-out' | 'ready' | 'error', host }.
 * host is the machine's full tailnet name, without the trailing dot.
 */
export async function status(cli = findCli()) {
  if (!cli) return { state: 'no-tailscale', host: null };
  const r = await run(cli, ['status', '--json'], 5000);
  const j = parse(r.stdout);
  if (!j) return /stopped|not running|failed to connect/i.test(r.out) ? { state: 'stopped', host: null } : { state: 'error', host: null, message: firstLine(r.out) || 'Tailscale did not answer.' };
  const backend = String(j.BackendState || '');
  if (backend === 'NeedsLogin' || backend === 'NeedsMachineAuth' || backend === 'NoState') return { state: 'signed-out', host: null };
  if (backend !== 'Running') return { state: 'stopped', host: null };
  const host = String(j.Self?.DNSName || '').toLowerCase().replace(/\.$/, '');
  if (!host) return { state: 'error', host: null, message: 'Tailscale is on, but this computer has no name on your tailnet yet. Turn on MagicDNS in the Tailscale admin console.' };
  return { state: 'ready', host };
}

/** What is being served on the https port now: 'ours', 'other' or 'none'. Read from the tool's own report. */
async function serving(cli, port) {
  const r = await run(cli, ['serve', 'status', '--json'], 5000);
  const j = parse(r.stdout);
  if (!j) return 'none';
  const ours = `127.0.0.1:${port}`;
  let found = 'none';
  // { Web: { "<name>:443": { Handlers: { "/": { Proxy: "http://127.0.0.1:47310" } } } } }; read defensively.
  for (const [hostPort, web] of Object.entries(j.Web || {})) {
    if (!hostPort.endsWith(`:${HTTPS_PORT}`)) continue;
    const text = JSON.stringify(web || {});
    if (text.includes(ours)) return 'ours';
    found = 'other';
  }
  return found;
}

/**
 * Switches serve on for Sullam's port.
 * → { state: 'on', host, url } or { state: 'no-https', link } (HTTPS certificates are not enabled on
 * the tailnet; link is the page that enables them) or 'port-busy', or whatever status() reported.
 */
export async function enable(port, cli = findCli(), { timeoutMs = 15000 } = {}) {
  const st = await status(cli);
  if (st.state !== 'ready') return st;
  const before = await serving(cli, port);
  if (before === 'other') return { state: 'port-busy', host: st.host };
  if (before !== 'ours') {
    // --bg keeps it on after this command returns (and across restarts of Tailscale); --yes answers its
    // questions. When HTTPS is not enabled on the tailnet it prints a link and waits, so it is cut off.
    const r = await run(cli, ['serve', '--bg', '--yes', `--https=${HTTPS_PORT}`, `http://127.0.0.1:${port}`], timeoutMs);
    // The exit code cannot be trusted either way; what counts is what it is serving afterwards.
    if ((await serving(cli, port)) !== 'ours') {
      const link = enableLink(r.out);
      if (link || /not enabled|enable https|https.*not.*available/i.test(r.out)) return { state: 'no-https', host: st.host, link: link || 'https://login.tailscale.com/admin/dns' };
      return { state: 'error', host: st.host, message: firstLine(r.out) || (r.timedOut ? 'Tailscale did not finish turning this on.' : 'Tailscale could not turn this on.') };
    }
  }
  return { state: 'on', host: st.host, url: `https://${st.host}` };
}

/** Switches Sullam's serve off, and nothing else the owner may be serving from this computer. */
export async function disable(port, cli = findCli()) {
  if (!cli) return;
  if ((await serving(cli, port)) !== 'ours') return;
  await run(cli, ['serve', `--https=${HTTPS_PORT}`, 'off'], 5000);
}
