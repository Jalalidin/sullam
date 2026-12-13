// One reader for IP addresses, shared by every rule about where a call may go (egress.ts, the link reader
// in attachments/fetchLink.ts, the browser's proxy). An address is read into its bytes first and judged
// from them, never from how it was written: the same address has many spellings (an IPv4 address inside
// an IPv6 one, in dotted or in hex form), and a rule that compares text lets some of them through.
import net from 'node:net';

/**
 * What an address is, as far as an outbound rule cares:
 *   loopback     this machine (127.0.0.0/8, ::1)
 *   unspecified  0.0.0.0/8 and ::, which connect to this machine on most systems
 *   private      the organisation's own network (10/8, 172.16/12, 192.168/16, fc00::/7)
 *   shared       100.64.0.0/10 (carrier networks, and private overlays such as a tailnet)
 *   linklocal    169.254.0.0/16 and fe80::/10: the next machine on the wire, and where cloud metadata lives
 *   metadata     a cloud's metadata service at an address outside the link-local range
 *   multicast    224.0.0.0/4, ff00::/8
 *   reserved     240.0.0.0/4
 *   translated   an IPv6 address that carries a public IPv4 one through a NAT64 gateway (64:ff9b::/96)
 *   public       everything else
 */
export type IpKind = 'loopback' | 'unspecified' | 'private' | 'shared' | 'linklocal' | 'metadata' | 'multicast' | 'reserved' | 'translated' | 'public';

export interface Ip {
  family: 4 | 6;
  /** 4 bytes, or 16. */
  bytes: number[];
}

/** The text between the brackets, without a zone ("%en0") or a closing dot, in lower case. */
export const bareHost = (host: string) =>
  String(host || '')
    .trim()
    .replace(/^\[|\]$/g, '')
    .replace(/%.*$/, '')
    .replace(/\.$/, '')
    .toLowerCase();

/** Reads an IP address into its bytes. Null for a name, or for anything that is not an address. */
export function parseIp(host: string): Ip | null {
  const h = bareHost(host);
  const v = net.isIP(h);
  if (v === 4) return { family: 4, bytes: h.split('.').map(Number) };
  if (v !== 6) return null;
  // A dotted IPv4 tail ("::ffff:10.0.0.5") is two groups of sixteen bits.
  let s = h;
  const tail = s.match(/(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (tail) {
    const [a, b, c, d] = tail.slice(1).map(Number);
    s = `${s.slice(0, tail.index)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const [head, rest] = s.split('::');
  const left = head ? head.split(':') : [];
  const right = rest ? rest.split(':') : [];
  const groups = rest === undefined ? left : [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right];
  if (groups.length !== 8) return null;
  const bytes: number[] = [];
  for (const g of groups) {
    const n = parseInt(g, 16);
    if (!Number.isFinite(n) || n < 0 || n > 0xffff) return null;
    bytes.push(n >> 8, n & 0xff);
  }
  return { family: 6, bytes };
}

const METADATA_V4 = ['100.100.100.200'];
const METADATA_V6 = ['fd00:ec2::254', 'fd20:ce::254'].map((a) => parseIp(a)!.bytes.join('.'));

function kind4(b: number[]): IpKind {
  const [a, c] = b;
  if (METADATA_V4.includes(b.join('.'))) return 'metadata';
  if (a === 0) return 'unspecified';
  if (a === 127) return 'loopback';
  if (a === 10 || (a === 172 && c >= 16 && c <= 31) || (a === 192 && c === 168)) return 'private';
  if (a === 169 && c === 254) return 'linklocal';
  if (a === 100 && c >= 64 && c <= 127) return 'shared';
  if (a >= 224 && a <= 239) return 'multicast';
  if (a >= 240) return 'reserved';
  return 'public';
}

const zero = (b: number[], from: number, to: number) => b.slice(from, to).every((x) => x === 0);

/**
 * The IPv4 address an IPv6 one stands for, when it is one of the forms that carry one:
 * IPv4-mapped (::ffff:a.b.c.d), IPv4-compatible (::a.b.c.d), NAT64 (64:ff9b::/96 and 64:ff9b:1::/48),
 * 6to4 (2002:AABB:CCDD::/48), Teredo (2001:0::/32, the client's address is stored inverted) and
 * ISATAP (…:5efe:a.b.c.d). `via` says which form it was.
 */
export function embeddedV4(b: number[]): { bytes: number[]; via: 'mapped' | 'compatible' | 'nat64' | '6to4' | 'teredo' | 'isatap' } | null {
  if (b.length !== 16) return null;
  const last = b.slice(12, 16);
  if (zero(b, 0, 10) && b[10] === 0xff && b[11] === 0xff) return { bytes: last, via: 'mapped' };
  // ::ffff:0:a.b.c.d, the translated form of RFC 2765.
  if (zero(b, 0, 8) && b[8] === 0xff && b[9] === 0xff && b[10] === 0 && b[11] === 0) return { bytes: last, via: 'mapped' };
  if (zero(b, 0, 12) && !(zero(b, 12, 15) && b[15] <= 1)) return { bytes: last, via: 'compatible' };
  if (b[0] === 0x00 && b[1] === 0x64 && b[2] === 0xff && b[3] === 0x9b && (zero(b, 4, 12) || (b[4] === 0 && b[5] === 1))) return { bytes: last, via: 'nat64' };
  if (b[0] === 0x20 && b[1] === 0x02) return { bytes: b.slice(2, 6), via: '6to4' };
  if (b[0] === 0x20 && b[1] === 0x01 && b[2] === 0 && b[3] === 0) return { bytes: last.map((x) => x ^ 0xff), via: 'teredo' };
  if ((b[8] & 0xfd) === 0 && b[9] === 0 && b[10] === 0x5e && b[11] === 0xfe) return { bytes: last, via: 'isatap' };
  return null;
}

function kind6(b: number[]): IpKind {
  if (zero(b, 0, 16)) return 'unspecified';
  if (zero(b, 0, 15) && b[15] === 1) return 'loopback';
  if (METADATA_V6.includes(b.join('.'))) return 'metadata';
  if (b[0] === 0xff) return 'multicast';
  if (b[0] === 0xfe && (b[1] & 0xc0) === 0x80) return 'linklocal';
  const inner = embeddedV4(b);
  if (inner) {
    const k = kind4(inner.bytes);
    // An inside address stays what it is, whatever carries it. A public one behind a NAT64 gateway is
    // named, so the link reader can go on refusing the whole range.
    if (k !== 'public') return k;
    if (inner.via === 'nat64') return 'translated';
  }
  if ((b[0] & 0xfe) === 0xfc) return 'private';
  return 'public';
}

/** What kind of address this is. Null when the text is a name, not an address. */
export function ipKind(host: string): IpKind | null {
  const ip = parseIp(host);
  if (!ip) return null;
  return ip.family === 4 ? kind4(ip.bytes) : kind6(ip.bytes);
}

/** This machine or the organisation's own network, in any spelling. */
export const INSIDE: ReadonlySet<IpKind> = new Set(['loopback', 'unspecified', 'private', 'shared', 'linklocal', 'metadata']);
/** Cloud metadata and link-local: never a model, a tool or a page. */
export const NEVER: ReadonlySet<IpKind> = new Set(['linklocal', 'metadata']);
