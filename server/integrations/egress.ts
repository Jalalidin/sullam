// Where outbound calls may go. config.egress 'open' allows any http(s) URL an admin configured;
// 'local-only' (air-gapped installs) allows only loopback, private-network and single-label
// hostnames. SULLAM_EGRESS_ALLOW, or egressAllow in the config file (hosts or *.suffix), adds exceptions.
import dns from 'node:dns/promises';
import { config } from '../config.ts';
import { INSIDE, NEVER, bareHost, ipKind, parseIp } from './ip.ts';

export interface EgressVerdict {
  ok: boolean;
  host: string;
  reason: string;
}

// Cloud instance metadata (credentials live there) and link-local addresses: never a model or a tool.
// The addresses themselves are judged from their bytes (ip.ts), so every spelling of one is caught.
const METADATA_NAMES = new Set(['metadata.google.internal', 'metadata']);
export function isMetadataHost(host: string) {
  const h = bareHost(host);
  const kind = ipKind(h);
  return kind ? NEVER.has(kind) : METADATA_NAMES.has(h);
}

/** True when the host is this machine or the client's private network. */
export function isLocalHost(host: string) {
  const h = bareHost(host);
  const kind = ipKind(h);
  if (kind) return INSIDE.has(kind);
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal') || h.endsWith('.lan')) return true;
  return !h.includes('.'); // single-label names (docker/k8s service names) resolve inside the network
}

function allowList(): string[] {
  return config.egressAllow.map((s) => s.toLowerCase());
}

export function egressCheck(url: string | null | undefined): EgressVerdict {
  if (!url) return { ok: true, host: '', reason: 'No outbound address.' };
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return { ok: false, host: '', reason: `Not a valid address: ${url}` };
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return { ok: false, host: u.host, reason: `Only http and https are allowed (${u.protocol}).` };
  const host = u.hostname.toLowerCase();
  const allowed = allowList().some((a) => (a.startsWith('*.') ? host.endsWith(a.slice(1)) : host === a));
  if (isMetadataHost(host) && !allowed) return { ok: false, host, reason: `${host} is a cloud metadata or link-local address; Sullam never calls it.` };
  if (config.egress !== 'local-only') return { ok: true, host, reason: 'Egress is open on this installation.' };
  if (isLocalHost(host)) return { ok: true, host, reason: 'Local or private-network address.' };
  if (allowed) return { ok: true, host, reason: 'Allowed by SULLAM_EGRESS_ALLOW (egressAllow in the config file).' };
  return { ok: false, host, reason: `This installation is local-only; ${host} is outside the network. An administrator can allow it with SULLAM_EGRESS_ALLOW (egressAllow in the config file).` };
}

export class EgressError extends Error {
  code = 'EGRESS_BLOCKED';
}

/** Throws EgressError when the URL is not allowed. Call before every outbound fetch. */
export function assertEgress(url: string) {
  const v = egressCheck(url);
  if (!v.ok) throw new EgressError(v.reason);
}

const allowedBy = (list: string[], host: string) => list.map((s) => s.toLowerCase()).some((a) => (a.startsWith('*.') ? host.endsWith(a.slice(1)) : host === a));

// ---- where a name points --------------------------------------------------------------------------------
// A name is judged again from the addresses it resolves to, each time it is called: a public-looking name
// can point at the metadata service or inside the network, and can be changed after it was saved.
type Lookup = (host: string) => Promise<string[]>;
const systemLookup: Lookup = async (host) => (await dns.lookup(host, { all: true })).map((a) => a.address);
let lookup: Lookup = systemLookup;
const LOOKUP_MS = 4000;
const KEEP_MS = 30_000;
const judged = new Map<string, { at: number; problem: string | null }>();
/** Tests only: answer name lookups from a table instead of the network. Null puts the system's back. */
export function setEgressLookup(f: Lookup | null) {
  lookup = f || systemLookup;
  judged.clear();
}

/** A name's own IPv6 link-local answer (a Bonjour name gives one beside its real address) is not a way in. */
const ownLinkLocal = (address: string) => {
  const ip = parseIp(address);
  return ip?.family === 6 && ip.bytes[0] === 0xfe;
};

/**
 * Why this address may not be called, judged from where its name points right now; null when it may.
 * An address written as numbers was already judged by egressCheck. With `personal`, the name must point
 * outside the organisation's network too (see personalUrlProblem). A name that cannot be resolved here
 * is let through: the call itself then fails with a clear message.
 */
export async function resolvedProblem(url: string, opts: { personal?: boolean } = {}): Promise<string | null> {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  const host = bareHost(u.hostname);
  if (!host || parseIp(host)) return null;
  const listed = allowedBy(config.egressAllow, host);
  const personalListed = !!opts.personal && allowedBy(config.personalHosts, host);
  if (listed && (!opts.personal || personalListed)) return null;
  const key = `${opts.personal ? 'p' : 'a'} ${host}`;
  const had = judged.get(key);
  if (had && Date.now() - had.at < KEEP_MS) return had.problem;
  let addrs: string[] = [];
  try {
    addrs = await Promise.race([lookup(host), new Promise<string[]>((_, no) => setTimeout(() => no(new Error('slow')), LOOKUP_MS).unref())]);
  } catch {
    return null;
  }
  let problem: string | null = null;
  for (const a of addrs) {
    const kind = ipKind(a);
    if (!kind) continue;
    if (opts.personal && !personalListed && kind !== 'public' && kind !== 'translated') {
      problem = NEVER.has(kind) ? neverText(host, a) : insideText(host);
      break;
    }
    if (NEVER.has(kind) && !listed && !ownLinkLocal(a)) {
      problem = neverText(host, a);
      break;
    }
  }
  if (judged.size > 500) judged.clear();
  judged.set(key, { at: Date.now(), problem });
  return problem;
}

const neverText = (host: string, address: string) => `${host} points at a cloud metadata or link-local address (${address}); Sullam never calls it.`;
const insideText = (host: string) => `${host} is inside the organisation's network. Only IT can connect models there (Settings → Models).`;

/**
 * fetch, with the outbound rule applied to every address it would call: the address is checked
 * (egressCheck), the name is resolved and each answer is checked (resolvedProblem), and a redirect is
 * followed only after the same two checks on where it leads. Throws EgressError when a call is refused.
 * `personal` is for a person's own AI account, which must stay outside the organisation's network.
 */
export async function egressFetch(url: string | URL, init: RequestInit = {}, opts: { personal?: boolean } = {}): Promise<Response> {
  const follow = (init.redirect ?? 'follow') === 'follow';
  let target = String(url);
  let next: RequestInit = init;
  for (let hop = 0; ; hop++) {
    assertEgress(target);
    const bad = await resolvedProblem(target, opts);
    if (bad) throw new EgressError(bad);
    const res = await fetch(target, follow ? { ...next, redirect: 'manual' } : next);
    const to = follow && [301, 302, 303, 307, 308].includes(res.status) ? res.headers.get('location') : null;
    if (!to) return res;
    void res.body?.cancel().catch(() => {});
    if (hop >= 10) throw new EgressError(`${new URL(target).hostname} redirects too many times.`);
    const from = new URL(target);
    const dest = new URL(to, from);
    const method = String(next.method || 'GET').toUpperCase();
    const headers = new Headers(next.headers);
    let body = next.body;
    let verb = method;
    // As a browser does: a POST answered with 301 or 302, and anything answered with 303, is asked again as a GET.
    if ((res.status === 303 && method !== 'GET' && method !== 'HEAD') || ((res.status === 301 || res.status === 302) && method === 'POST')) {
      verb = 'GET';
      body = undefined;
      for (const h of ['content-type', 'content-length', 'content-encoding', 'content-language', 'content-location']) headers.delete(h);
    } else if (body instanceof ReadableStream) {
      throw new EgressError(`${from.hostname} redirected a request whose body cannot be sent twice.`);
    }
    if (dest.origin !== from.origin) for (const h of ['authorization', 'cookie', 'proxy-authorization']) headers.delete(h);
    next = { ...next, method: verb, headers, body };
    target = dest.href;
  }
}

/**
 * Where a person's own AI account ("My AI accounts") may point. Only IT reaches inside the network
 * (Settings → Models); a personal address must be public https, unless SULLAM_PERSONAL_HOSTS (personalHosts in the
 * config file) lists it.
 * The name is resolved too, so a public-looking name that points inside is refused.
 */
export async function personalUrlProblem(url: string): Promise<string | null> {
  const v = egressCheck(url);
  if (!v.ok) return v.reason;
  const u = new URL(url);
  const host = bareHost(u.hostname);
  if (allowedBy(config.personalHosts, host)) return null;
  if (u.protocol !== 'https:') return 'A personal account must use an https address.';
  const kind = ipKind(host);
  if (kind ? kind !== 'public' && kind !== 'translated' : isLocalHost(host)) return insideText(host);
  return resolvedProblem(url, { personal: true });
}
