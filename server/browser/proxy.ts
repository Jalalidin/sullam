// The only way out for Sullam's browser (stages 5C and 5D). The browser is told to send every request
// here, loopback included; this forwards a request only after the same checks a pasted link gets:
// the network rule (egress), no address inside the network unless an administrator allows the host
// (SULLAM_LINK_ALLOW), and the name resolved here, so the connection goes to the address that was checked.
import dns from 'node:dns';
import http from 'node:http';
import net from 'node:net';
import { LinkError, allowedHost, blockedIp, checkLink } from '../attachments/fetchLink.ts';

export interface BrowserProxy {
  port: number;
  /** Hosts refused lately, newest last, so a tool can say why a page did not open. */
  refused: { host: string; why: string; at: number }[];
  close(): void;
}

const KEEP = 20;

/** The address to connect to for a host, or a LinkError saying why not. */
export async function safeAddress(host: string): Promise<string> {
  const h = host.replace(/^\[|\]$/g, '').toLowerCase();
  checkLink(`https://${net.isIPv6(h) ? `[${h}]` : h}/`);
  if (net.isIP(h)) return h;
  const list = await dns.promises.lookup(h, { all: true });
  if (!list.length) throw new LinkError(`${h} could not be found.`, 404);
  if (!allowedHost(h)) {
    const bad = list.find((a) => blockedIp(a.address));
    if (bad) throw new LinkError(`${h} points inside this network (${bad.address}), so Sullam's browser will not open it.`, 403);
  }
  return list[0].address;
}

function hostPort(target: string): [string, number] {
  const m = /^\[([^\]]+)\]:(\d+)$/.exec(target) || /^([^:]+):(\d+)$/.exec(target);
  return m ? [m[1], Number(m[2])] : [target, 443];
}

const HOP = new Set(['proxy-connection', 'proxy-authorization', 'connection', 'keep-alive', 'te', 'trailer', 'upgrade']);

export function startProxy(): Promise<BrowserProxy> {
  const refused: BrowserProxy['refused'] = [];
  const refuse = (host: string, e: unknown) => {
    const why = e instanceof LinkError ? e.message : `${host} could not be reached.`;
    refused.push({ host, why, at: Date.now() });
    if (refused.length > KEEP) refused.shift();
    return why;
  };
  const server = http.createServer(async (req, res) => {
    let u: URL;
    try {
      u = new URL(req.url || '');
    } catch {
      res.writeHead(400).end();
      return;
    }
    if (u.protocol !== 'http:') {
      res.writeHead(400).end();
      return;
    }
    let ip: string;
    try {
      ip = await safeAddress(u.hostname);
    } catch (e) {
      const why = refuse(u.hostname, e);
      res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' }).end(`Sullam's browser does not open this address. ${why}`);
      return;
    }
    const headers: Record<string, any> = {};
    for (const [k, v] of Object.entries(req.headers)) if (!HOP.has(k)) headers[k] = v;
    headers.host = u.host;
    const up = http.request({ host: ip, port: Number(u.port) || 80, method: req.method, path: u.pathname + u.search, headers, setHost: false });
    up.on('response', (r) => {
      res.writeHead(r.statusCode || 502, r.headers);
      r.pipe(res);
    });
    up.on('error', () => {
      if (!res.headersSent) res.writeHead(502);
      res.end();
    });
    req.pipe(up);
  });
  // https (and secure WebSockets): a tunnel to the checked address; the browser does TLS with the site itself.
  server.on('connect', async (req, socket: net.Socket, head) => {
    socket.on('error', () => {});
    const [host, port] = hostPort(req.url || '');
    let ip: string;
    try {
      ip = await safeAddress(host);
    } catch (e) {
      const why = refuse(host, e);
      socket.end(`HTTP/1.1 403 Forbidden\r\ncontent-type: text/plain\r\n\r\n${why}`);
      return;
    }
    const up = net.connect(port, ip, () => {
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head?.length) up.write(head);
      up.pipe(socket);
      socket.pipe(up);
    });
    up.on('error', () => socket.destroy());
    socket.on('close', () => up.destroy());
  });
  // Plain-text WebSockets are not forwarded.
  server.on('upgrade', (_req, socket: net.Socket) => socket.end('HTTP/1.1 403 Forbidden\r\n\r\n'));
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const port = (server.address() as net.AddressInfo).port;
      resolve({ port, refused, close: () => server.close() });
    });
  });
}
