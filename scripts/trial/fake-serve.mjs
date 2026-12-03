#!/usr/bin/env node
// Stands in for `tailscale serve` on one computer, to try the phone door without a tailnet:
// listens on 127.0.0.1 and passes each request on to Sullam with the headers the real thing adds.
// A browser pointed at it is, to the server, the owner's phone.
//   node scripts/trial/fake-serve.mjs --to 47399 --host sullam-dev.example.ts.net [--port 47400] [--login you@example.com]
// The server must have been started with SULLAM_PHONE_HOST set to the same --host (or have phone
// access on at that name). Loopback only; this is a trial tool, not a way to share Sullam.
import http from 'node:http';

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
};
const to = Number(arg('to', 47399));
const host = String(arg('host', 'sullam-dev.example.ts.net')).toLowerCase();
const port = Number(arg('port', to + 1));
const login = arg('login', 'owner@example.com');

http
  .createServer((req, res) => {
    const headers = { ...req.headers, host, 'x-forwarded-proto': 'https', 'x-forwarded-host': host, 'x-forwarded-for': '100.64.0.2', 'tailscale-user-login': login };
    // The phone's browser would say it is on https://<host>; this one is on http://127.0.0.1:<port>.
    if (headers.origin) headers.origin = `https://${host}`;
    delete headers['tailscale-funnel-request'];
    const up = http.request({ host: '127.0.0.1', port: to, method: req.method, path: req.url, headers }, (r) => {
      res.writeHead(r.statusCode || 502, r.headers);
      r.pipe(res);
    });
    up.on('error', () => {
      // What the real thing answers while Sullam is not running.
      res.writeHead(502, { 'content-type': 'text/plain' });
      res.end('Bad Gateway');
    });
    req.pipe(up);
  })
  .listen(port, '127.0.0.1', () => console.log(`fake-serve: http://127.0.0.1:${port} → 127.0.0.1:${to} as https://${host}`));
