// Where outbound calls may go. config.egress 'open' allows any http(s) URL an admin configured;
// 'local-only' (air-gapped installs) allows only loopback, private-network and single-label
// hostnames. SULLAM_EGRESS_ALLOW (comma-separated hosts or *.suffix) adds exceptions.
import dns from 'node:dns/promises';
import net from 'node:net';
import { config } from '../config.ts';

export interface EgressVerdict {
  ok: boolean;
  host: string;
  reason: string;
}

function isPrivateIPv4(ip: string) {
  const [a, b] = ip.split('.').map(Number);
  return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127);
}
function isPrivateIPv6(ip: string) {
  const s = ip.toLowerCase();
  if (s === '::1') return true;
  if (s.startsWith('::ffff:')) return isPrivateIPv4(s.slice(7));
  return /^f[cd]/.test(s) || /^fe[89ab]/.test(s);
}

// Cloud instance metadata (credentials live there) and link-local addresses: never a model or a tool.
const METADATA_HOSTS = new Set(['169.254.169.254', 'metadata.google.internal', 'metadata', '100.100.100.200', 'fd00:ec2::254']);
function isMetadataHost(host: string) {
  const h = host.replace(/^\[|\]$/g, '').toLowerCase();
  if (METADATA_HOSTS.has(h)) return true;
  const v = net.isIP(h);
  if (v === 4) return h.startsWith('169.254.');
  if (v === 6) return /^fe[89ab]/.test(h) || (h.startsWith('::ffff:') && h.slice(7).startsWith('169.254.'));
  return false;
}

/** True when the host is this machine or the client's private network. */
export function isLocalHost(host: string) {
  const h = host.replace(/^\[|\]$/g, '').toLowerCase();
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal') || h.endsWith('.lan')) return true;
  const v = net.isIP(h);
  if (v === 4) return isPrivateIPv4(h);
  if (v === 6) return isPrivateIPv6(h);
  return !h.includes('.'); // single-label names (docker/k8s service names) resolve inside the network
}

function allowList(): string[] {
  return (process.env.SULLAM_EGRESS_ALLOW || '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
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
  if (allowed) return { ok: true, host, reason: 'Allowed by SULLAM_EGRESS_ALLOW.' };
  return { ok: false, host, reason: `This installation is local-only; ${host} is outside the network. An administrator can allow it with SULLAM_EGRESS_ALLOW.` };
}

export class EgressError extends Error {
  code = 'EGRESS_BLOCKED';
}

/** Throws EgressError when the URL is not allowed. Call before every outbound fetch. */
export function assertEgress(url: string) {
  const v = egressCheck(url);
  if (!v.ok) throw new EgressError(v.reason);
}

/**
 * Where a person's own AI account ("My AI accounts") may point. Only IT reaches inside the network
 * (Settings → Models); a personal address must be public https, unless SULLAM_PERSONAL_HOSTS lists it.
 * The name is resolved too, so a public-looking name that points inside is refused.
 */
export async function personalUrlProblem(url: string): Promise<string | null> {
  const v = egressCheck(url);
  if (!v.ok) return v.reason;
  const u = new URL(url);
  const host = u.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  const listed = (process.env.SULLAM_PERSONAL_HOSTS || '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean)
    .some((a) => (a.startsWith('*.') ? host.endsWith(a.slice(1)) : host === a));
  if (listed) return null;
  if (u.protocol !== 'https:') return 'A personal account must use an https address.';
  const inside = `${host} is inside the organisation's network. Only IT can connect models there (Settings → Models).`;
  if (isLocalHost(host)) return inside;
  try {
    const addrs = await dns.lookup(host, { all: true });
    if (addrs.some((a) => isLocalHost(a.address) || isMetadataHost(a.address))) return inside;
  } catch {
    /* not resolvable from here: the call itself will fail with a clear message */
  }
  return null;
}
