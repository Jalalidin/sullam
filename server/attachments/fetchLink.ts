// Reads a web address a person pasted. Their links are untrusted input: the address must pass the
// installation's outbound rule (integrations/egress.ts) and may not reach this machine or the
// internal network (cloud metadata, admin consoles, databases) unless an administrator listed the
// host in SULLAM_LINK_ALLOW (linkAllow in the config file). Every redirect is checked again, and the
// IP is checked when the connection opens, so a name cannot resolve to a public address first and an
// internal one later.
import http from 'node:http';
import https from 'node:https';
import dns from 'node:dns';
import net from 'node:net';
import path from 'node:path';
import zlib from 'node:zlib';
import type { Readable } from 'node:stream';
import { egressCheck, isLocalHost } from '../integrations/egress.ts';
import { ipKind } from '../integrations/ip.ts';
import { config } from '../config.ts';

export const LINK_MAX_BYTES = 15 * 1024 * 1024;
const TIMEOUT_MS = 15_000;
const MAX_REDIRECTS = 5;

export class LinkError extends Error {
  constructor(
    message: string,
    public status = 422,
  ) {
    super(message);
  }
}

export interface Fetched {
  url: string;
  finalUrl: string;
  contentType: string;
  body: Buffer;
  fileName: string | null;
  redirects: number;
}

function allowList() {
  return config.linkAllow.map((s) => s.toLowerCase());
}
export const allowedHost = (host: string) => allowList().some((a) => (a.startsWith('*.') ? host.endsWith(a.slice(1)) : host === a));

/**
 * Addresses a pasted link may never reach on its own: loopback, private, link-local, shared, unspecified,
 * multicast, reserved, and any IPv6 address that carries one of those (or goes through a NAT64 gateway).
 * The address is read into its bytes first (integrations/ip.ts), so every spelling of one is caught.
 */
export function blockedIp(ip: string) {
  const kind = ipKind(ip);
  return kind !== null && kind !== 'public';
}

/** Checks one address before any connection. Returns the parsed URL or throws LinkError. */
export function checkLink(raw: string): URL {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    throw new LinkError('That is not a web address. Paste a full link that starts with https://', 400);
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new LinkError('Only http and https links can be read.', 400);
  if (u.username || u.password) throw new LinkError('Links with a user name or password in them are not accepted.', 400);
  const host = u.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  const eg = egressCheck(u.href);
  if (!eg.ok) throw new LinkError(eg.reason, 403);
  if (allowedHost(host)) return u;
  if (net.isIP(host) ? blockedIp(host) : isLocalHost(host))
    throw new LinkError(`${host} is inside this network. Sullam does not open internal addresses from pasted links unless an administrator allows the host (SULLAM_LINK_ALLOW, or linkAllow in the config file).`, 403);
  return u;
}

/** DNS lookup that refuses internal answers for hosts that are not allow-listed. */
function guardedLookup(host: string) {
  const open = allowedHost(host);
  return (hostname: string, options: any, cb: (...a: any[]) => void) => {
    dns.lookup(hostname, { all: true, family: options?.family || 0 }, (err, addrs) => {
      if (err) return cb(err);
      const list = addrs as dns.LookupAddress[];
      const bad = list.find((a) => blockedIp(a.address));
      if (bad && !open) return cb(new LinkError(`${hostname} points inside this network (${bad.address}), so Sullam will not open it.`, 403));
      if (options?.all) cb(null, list);
      else cb(null, list[0].address, list[0].family);
    });
  };
}

function fileNameFrom(disposition: string | undefined, u: URL) {
  const star = disposition?.match(/filename\*\s*=\s*(?:UTF-8|utf-8)''([^;]+)/)?.[1];
  const plain = disposition?.match(/filename\s*=\s*"?([^";]+)"?/)?.[1];
  try {
    if (star) return decodeURIComponent(star);
  } catch {
    /* keep plain */
  }
  if (plain) return plain;
  const last = decodeURIComponent(u.pathname.split('/').filter(Boolean).pop() || '');
  return path.extname(last) ? last : null;
}

function once(u: URL, signal: AbortSignal): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Readable }> {
  return new Promise((resolve, reject) => {
    const mod = u.protocol === 'https:' ? https : http;
    const req = mod.request(
      u,
      {
        method: 'GET',
        signal,
        lookup: guardedLookup(u.hostname.replace(/^\[|\]$/g, '').toLowerCase()) as any,
        headers: {
          'user-agent': 'Mozilla/5.0 (compatible; SullamLinkReader/0.1)',
          accept: 'text/html,application/xhtml+xml,application/pdf,text/plain,application/json,*/*;q=0.5',
          'accept-language': 'en,ar;q=0.8',
          'accept-encoding': 'gzip, deflate, br',
        },
      },
      (res) => resolve({ status: res.statusCode || 0, headers: res.headers, body: res }),
    );
    req.on('error', reject);
    req.end();
  });
}

async function readCapped(stream: Readable, encoding: string | undefined) {
  const enc = (encoding || '').toLowerCase();
  const src: Readable = enc === 'gzip' || enc === 'x-gzip' ? stream.pipe(zlib.createGunzip()) : enc === 'deflate' ? stream.pipe(zlib.createInflate()) : enc === 'br' ? stream.pipe(zlib.createBrotliDecompress()) : stream;
  const parts: Buffer[] = [];
  let n = 0;
  for await (const chunk of src) {
    n += chunk.length;
    if (n > LINK_MAX_BYTES) {
      stream.destroy();
      throw new LinkError(`The page is larger than ${LINK_MAX_BYTES / 1024 / 1024} MB, so it was not read.`, 413);
    }
    parts.push(chunk as Buffer);
  }
  return Buffer.concat(parts);
}

/**
 * hop: asked before each redirect is followed, with where it leads and where it came from; it throws to
 * refuse (read_page after outside text, server/web/tools.ts).
 */
export async function fetchLink(raw: string, outer?: AbortSignal, o: { hop?: (next: URL, from: URL) => void } = {}): Promise<Fetched> {
  let u = checkLink(raw);
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), TIMEOUT_MS);
  const onOuter = () => ac.abort();
  outer?.addEventListener('abort', onOuter);
  try {
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      let res;
      try {
        res = await once(u, ac.signal);
      } catch (e) {
        if (e instanceof LinkError) throw e;
        const code = (e as any)?.code || (e as Error).name;
        if (ac.signal.aborted) throw new LinkError(`${u.hostname} did not answer within ${TIMEOUT_MS / 1000} seconds.`, 504);
        if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') throw new LinkError(`${u.hostname} could not be found. Check the address, or this server may have no internet access.`, 502);
        throw new LinkError(`${u.hostname} could not be reached (${code || (e as Error).message}).`, 502);
      }
      if (res.status >= 300 && res.status < 400 && res.headers.location) {
        res.body.resume();
        if (hop === MAX_REDIRECTS) throw new LinkError('The link redirects too many times.', 508);
        const next = checkLink(new URL(res.headers.location, u).href);
        o.hop?.(next, u);
        u = next;
        continue;
      }
      if (res.status === 401 || res.status === 403) {
        res.body.resume();
        throw new LinkError(`${u.hostname} needs a sign-in (${res.status}). Download the file and attach it instead.`, 422);
      }
      if (res.status >= 400) {
        res.body.resume();
        throw new LinkError(`${u.hostname} answered ${res.status}${res.status === 404 ? ' (page not found)' : ''}.`, 422);
      }
      const len = Number(res.headers['content-length'] || 0);
      if (len > LINK_MAX_BYTES) {
        res.body.resume();
        throw new LinkError(`The file is larger than ${LINK_MAX_BYTES / 1024 / 1024} MB, so it was not read.`, 413);
      }
      const body = await readCapped(res.body, res.headers['content-encoding'] as string | undefined);
      return {
        url: raw.trim(),
        finalUrl: u.href,
        contentType: String(res.headers['content-type'] || '').toLowerCase(),
        body,
        fileName: fileNameFrom(res.headers['content-disposition'] as string | undefined, u),
        redirects: hop,
      };
    }
    throw new LinkError('The link redirects too many times.', 508);
  } finally {
    clearTimeout(timer);
    outer?.removeEventListener('abort', onOuter);
  }
}

const TYPE_EXT: [RegExp, string][] = [
  [/^text\/html|^application\/xhtml/, '.html'],
  [/^application\/pdf/, '.pdf'],
  [/wordprocessingml/, '.docx'],
  [/spreadsheetml/, '.xlsx'],
  [/presentationml/, '.pptx'],
  [/opendocument\.text/, '.odt'],
  [/^application\/rtf|^text\/rtf/, '.rtf'],
  [/^text\/csv/, '.csv'],
  [/^text\/tab-separated/, '.tsv'],
  [/^text\/markdown/, '.md'],
  [/^text\/vtt/, '.vtt'],
  [/^application\/x-subrip/, '.srt'],
  [/^message\/rfc822/, '.eml'],
  [/^application\/(.+\+)?json/, '.json'],
  [/^image\/png/, '.png'],
  [/^image\/jpe?g/, '.jpg'],
  [/^image\/webp/, '.webp'],
  [/^image\/gif/, '.gif'],
  [/^text\/plain/, '.txt'],
];

/** The extension to read a fetched body as: the server's content type first, then the address. */
export function extFor(contentType: string, fileName: string | null) {
  const fromName = fileName ? path.extname(fileName).toLowerCase() : '';
  for (const [re, ext] of TYPE_EXT) if (re.test(contentType)) return ext === '.txt' && fromName ? fromName : ext;
  return fromName || '.txt';
}
