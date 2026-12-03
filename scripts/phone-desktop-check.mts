// The desktop app's Tailscale control (desktop/tailscale.mjs) against a stand-in tool: every state
// Settings → Phone can show, that Sullam only switches off what it switched on, and that a tool
// which prints a link and then waits (HTTPS not enabled on the tailnet) is cut off, not waited for.
// Usage: node --import tsx scripts/phone-desktop-check.mts
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const FAKE = fileURLToPath(new URL('./trial/fake-tailscale.mjs', import.meta.url));
const STATE = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sullam-ts-')), 'serve.json');
process.env.FAKE_TS_STATE = STATE;
const ts = await import('../desktop/tailscale.mjs');

let failures = 0;
function check(label: string, ok: boolean, extra?: any) {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${!ok && extra !== undefined ? '  ' + JSON.stringify(extra).slice(0, 500) : ''}`);
}
const cli = { bin: FAKE, env: {} };
const mode = (m: string) => (process.env.FAKE_TS_MODE = m);
const served = () => JSON.parse(fs.existsSync(STATE) ? fs.readFileSync(STATE, 'utf8') : '{}').target || null;
const PORT = 47310;

check('no tool on this computer: found nowhere', ts.findCli({ SULLAM_TAILSCALE_BIN: '/nonexistent/tailscale', PATH: '' } as any) === null);
check('the tool named by SULLAM_TAILSCALE_BIN is used', ts.findCli({ SULLAM_TAILSCALE_BIN: FAKE } as any)?.bin === FAKE);
check('…and with none, the state is "no-tailscale"', (await ts.enable(PORT, null as any)).state === 'no-tailscale');

mode('stopped');
check('Tailscale switched off', (await ts.enable(PORT, cli)).state === 'stopped');
mode('signed-out');
check('Tailscale not signed in', (await ts.enable(PORT, cli)).state === 'signed-out');
mode('broken');
const broken = await ts.enable(PORT, cli);
check('Tailscale not answering is reported, not thrown', broken.state === 'stopped' || broken.state === 'error', broken);

mode('no-https');
const t0 = Date.now();
const noHttps = await ts.enable(PORT, cli, { timeoutMs: 1500 });
check('HTTPS not enabled on the tailnet: the link to enable it, without waiting for the tool', noHttps.state === 'no-https' && noHttps.link === 'https://login.tailscale.com/f/serve?node=nTESTnode' && Date.now() - t0 < 6000, { ...noHttps, ms: Date.now() - t0 });
check('…and nothing was switched on', served() === null);

mode('port-busy');
const busy = await ts.enable(PORT, cli);
check('something else already served on 443 is left alone', busy.state === 'port-busy' && served() === null, busy);
await ts.disable(PORT, cli);
check('…and never switched off by Sullam', (await ts.enable(PORT, cli)).state === 'port-busy');

mode('on');
const on = await ts.enable(PORT, cli);
check('on: this computer answers at its tailnet name, whatever the tool exited with', on.state === 'on' && on.host === 'mac.tail-test.ts.net' && on.url === 'https://mac.tail-test.ts.net', on);
check('…pointing at Sullam on this computer only', served() === `http://127.0.0.1:${PORT}`, served());
const again = await ts.enable(PORT, cli);
check('turning it on twice changes nothing', again.state === 'on' && served() === `http://127.0.0.1:${PORT}`);
await ts.disable(PORT + 1, cli);
check("another port's serve is not ours to switch off", served() === `http://127.0.0.1:${PORT}`);
await ts.disable(PORT, cli);
check('off: nothing is served', served() === null);

console.log(failures ? `\n${failures} check(s) failed` : '\nAll phone desktop checks passed');
process.exit(failures ? 1 : 0);
