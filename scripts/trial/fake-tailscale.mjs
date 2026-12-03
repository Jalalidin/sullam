#!/usr/bin/env node
// A stand-in for the Tailscale command-line tool, for scripts/phone-desktop-check.mts and for trying
// Settings → Phone without a tailnet (SULLAM_TAILSCALE_BIN=scripts/trial/fake-tailscale.mjs).
// FAKE_TS_MODE: on (default) | stopped | signed-out | no-https | port-busy | broken
// FAKE_TS_STATE: a file that remembers what is being served, as the real tool's --bg does.
import fs from 'node:fs';

const mode = process.env.FAKE_TS_MODE || 'on';
const stateFile = process.env.FAKE_TS_STATE || '';
const NAME = process.env.FAKE_TS_NAME || 'mac.tail-test.ts.net';
const args = process.argv.slice(2);
const read = () => {
  try {
    return JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  } catch {
    return {};
  }
};
const write = (s) => stateFile && fs.writeFileSync(stateFile, JSON.stringify(s));
const out = (v) => process.stdout.write(typeof v === 'string' ? v : JSON.stringify(v, null, 2) + '\n');

if (mode === 'broken') {
  process.stderr.write('failed to connect to local Tailscale service; is Tailscale running?\n');
  process.exit(1);
}
if (args[0] === 'status') {
  if (mode === 'stopped') out({ BackendState: 'Stopped', Self: { DNSName: '' } });
  else if (mode === 'signed-out') out({ BackendState: 'NeedsLogin' });
  else out({ BackendState: 'Running', Self: { DNSName: NAME + '.' } });
} else if (args[0] === 'serve' && args[1] === 'status') {
  const target = mode === 'port-busy' ? 'http://127.0.0.1:3000' : read().target;
  out(target ? { TCP: { 443: { HTTPS: true } }, Web: { [`${NAME}:443`]: { Handlers: { '/': { Proxy: target } } } } } : {});
} else if (args[0] === 'serve' && args.includes('off')) {
  write({});
} else if (args[0] === 'serve') {
  if (mode === 'no-https') {
    // What the real tool does when HTTPS certificates are not enabled: a link, then it waits.
    out('Serve is not enabled on your tailnet.\nTo enable, visit:\n\n         https://login.tailscale.com/f/serve?node=nTESTnode\n\n');
    setInterval(() => {}, 1000);
  } else {
    const target = args.find((a) => a.startsWith('http://'));
    write({ target });
    out(`Available within your tailnet:\n\nhttps://${NAME}/\n|-- proxy ${target}\n\nServe started and running in the background.\n`);
    // The real tool's exit code is not a signal either way; this one says so by failing after it worked.
    process.exit(1);
  }
} else process.exit(2);
