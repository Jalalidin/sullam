// Where a call may go, whatever way the address is written: an address inside the network, this machine
// or a cloud's metadata service is the same address when it is carried inside an IPv6 one (in dotted or
// in hex form, behind a NAT64, 6to4 or Teredo prefix), and a name is judged by where it points. The same
// reader (server/integrations/ip.ts) answers for the outbound rule, a person's own AI account and the
// link reader, and the checked fetch applies the rule to every hop of a redirect. Every call out of server/
// goes through that fetch.
// Usage: node --import tsx scripts/address-check.mts
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

process.env.SULLAM_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'sullam-address-data-'));
process.env.SULLAM_EGRESS = 'open';
process.env.SULLAM_EGRESS_ALLOW = 'meta.allowed.example';
process.env.SULLAM_LINK_ALLOW = 'intranet.allowed.example';
process.env.SULLAM_PERSONAL_HOSTS = 'llm.allowed.example';

const { config } = await import('../server/config.ts');
const { ipKind, parseIp } = await import('../server/integrations/ip.ts');
const { EgressError, egressCheck, egressFetch, isLocalHost, personalUrlProblem, resolvedProblem, setEgressLookup } = await import('../server/integrations/egress.ts');
const { LinkError, blockedIp, checkLink, fetchLink } = await import('../server/attachments/fetchLink.ts');

let failures = 0;
function check(label: string, ok: boolean, extra?: any) {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${!ok && extra !== undefined ? '  ' + JSON.stringify(extra).slice(0, 700) : ''}`);
}

// ---- one reader: every spelling of an address is the same address --------------------------------------
const KINDS: Record<string, string[]> = {
  loopback: ['127.0.0.1', '127.9.9.9', '::1', '[::1]', '::ffff:127.0.0.1', '::ffff:7f00:1', '::7f00:1', '::127.0.0.1', '64:ff9b::7f00:1', '64:ff9b::127.0.0.1', '2002:7f00:1::', '::ffff:0:7f00:1', '0:0:0:0:0:ffff:7f00:0001'],
  private: ['10.0.0.5', '172.16.0.1', '172.31.255.255', '192.168.1.1', 'fc00::1', 'fd12:3456::1', '::ffff:10.0.0.5', '::ffff:a00:5', '64:ff9b::a00:5', '2002:c0a8:101::1', '2001:0:4136:e378:8000:63bf:f5ff:fffa', '2001:db8::5efe:10.0.0.5'],
  linklocal: ['169.254.169.254', '169.254.0.1', '::ffff:169.254.169.254', '::ffff:a9fe:a9fe', '::a9fe:a9fe', '64:ff9b::a9fe:a9fe', '2002:a9fe:a9fe::', 'fe80::1', 'fe80::1%en0', '[fe80::1]'],
  metadata: ['100.100.100.200', '::ffff:6464:64c8', 'fd00:ec2::254', 'fd20:ce::254'],
  shared: ['100.64.0.1', '100.127.255.255', '::ffff:100.64.0.1'],
  unspecified: ['0.0.0.0', '0.1.2.3', '::', '::ffff:0.0.0.0'],
  multicast: ['224.0.0.1', '239.255.255.255', 'ff02::1'],
  reserved: ['240.0.0.1', '255.255.255.255'],
  translated: ['64:ff9b::808:808', '64:ff9b::8.8.8.8'],
  public: ['8.8.8.8', '172.32.0.1', '172.15.0.1', '192.169.0.1', '100.128.0.1', '100.63.0.1', '2001:4860:4860::8888', '::ffff:8.8.8.8', '::ffff:808:808', '2002:808:808::1', '2a00:1450::1'],
};
for (const [kind, list] of Object.entries(KINDS)) {
  const got = list.map((a) => [a, ipKind(a)]);
  check(`read as ${kind}: ${list.length} spellings`, got.every(([, k]) => k === kind), got.filter(([, k]) => k !== kind));
}
const NAMES = ['example.com', 'localhost', '', '127.1', '1.2.3', 'ffff', 'a9fe:a9fe', '1.2.3.4.5', '::ffff:999.1.1.1', ':::1'];
check('a name, or text that is not an address, is not read as one', NAMES.every((n) => ipKind(n) === null && parseIp(n) === null), NAMES.map((n) => [n, ipKind(n)]));
check('the bytes are the same for the dotted and the hex form', parseIp('::ffff:127.0.0.1')!.bytes.join() === parseIp('::ffff:7f00:1')!.bytes.join() && parseIp('[::FFFF:7F00:1]')!.bytes.join() === parseIp('::ffff:7f00:1')!.bytes.join());

// ---- the outbound rule ---------------------------------------------------------------------------------
const ok = (u: string) => egressCheck(u).ok;
// The page address reader turns numbers written another way (decimal, hex, a closing dot) into the dotted form.
const NEVER_URLS = [
  'http://169.254.169.254/latest/meta-data/',
  'http://[::ffff:169.254.169.254]/latest',
  'http://[::ffff:a9fe:a9fe]/latest',
  'http://[::a9fe:a9fe]/',
  'http://[64:ff9b::a9fe:a9fe]/',
  'http://[2002:a9fe:a9fe::]/',
  'http://[fe80::1]/',
  'http://[fd00:ec2::254]/latest',
  'http://100.100.100.200/latest',
  'http://[::ffff:6464:64c8]/',
  'http://2852039166/',
  'http://0xa9fea9fe/',
  'http://169.254.169.254./',
  'http://metadata.google.internal/computeMetadata/v1/',
  'http://METADATA./',
];
check('metadata and link-local addresses are refused in every spelling', NEVER_URLS.every((u) => !ok(u)), NEVER_URLS.filter(ok));
check('an administrator may still reach this machine and the private network', ['http://127.0.0.1:11434/v1', 'http://[::1]:11434/', 'http://[::ffff:127.0.0.1]:11434/', 'http://10.0.0.5/v1', 'http://[::ffff:a00:5]/', 'https://api.example.com/v1', 'http://ollama:11434'].every(ok));
check('a listed host is still let through', ok('http://meta.allowed.example/'));
const INSIDE_HOSTS = ['[::ffff:127.0.0.1]', '[::ffff:7f00:1]', '[::7f00:1]', '[64:ff9b::7f00:1]', '[2002:7f00:1::]', '[::ffff:a00:5]', '[::ffff:192.168.1.1]', '0.0.0.0', '[::]', '127.0.0.1', 'localhost', 'localhost.', 'printer.local', 'db.internal', 'nas', '100.64.0.9', '[fd12::1]'];
check('this machine and the private network count as inside in every spelling', INSIDE_HOSTS.every((h) => isLocalHost(h)), INSIDE_HOSTS.filter((h) => !isLocalHost(h)));
const OUTSIDE_HOSTS = ['8.8.8.8', '[::ffff:8.8.8.8]', '[::ffff:808:808]', '[2001:4860:4860::8888]', 'example.com', '[64:ff9b::808:808]', '172.32.0.1'];
check('a public address does not count as inside', OUTSIDE_HOSTS.every((h) => !isLocalHost(h)), OUTSIDE_HOSTS.filter((h) => isLocalHost(h)));

(config as any).egress = 'local-only';
check('local-only: a public address carried inside an IPv6 one is refused', !ok('http://[::ffff:8.8.8.8]/') && !ok('http://[::ffff:808:808]/') && !ok('https://example.com/') && !ok('http://[2002:808:808::1]/'));
check('local-only: this machine and the private network still answer, in any spelling', ok('http://[::ffff:10.0.0.5]:8080/') && ok('http://[::ffff:7f00:1]:11434/') && ok('http://127.0.0.1:11434/') && ok('http://ollama:11434/'));
check('local-only: metadata is refused all the same', !ok('http://[::ffff:a9fe:a9fe]/') && !ok('http://169.254.169.254/'));
(config as any).egress = 'open';

// ---- where a name points -------------------------------------------------------------------------------
const TABLE: Record<string, string[]> = {
  'meta.example.com': ['169.254.169.254'],
  'meta6.example.com': ['::ffff:a9fe:a9fe'],
  'mixed.example.com': ['93.184.216.34', '169.254.169.254'],
  'ali.example.com': ['100.100.100.200'],
  'inside.example.com': ['10.0.0.5'],
  'inside6.example.com': ['::ffff:a00:5'],
  'loop.example.com': ['127.0.0.1'],
  'public.example.com': ['93.184.216.34', '2606:2800:220:1::1'],
  'studio.local': ['fe80::1c3a:22ff:fe00:1', '192.168.1.20'],
  'dns64.example.com': ['64:ff9b::5db8:d822'],
  'meta.allowed.example': ['169.254.169.254'],
  'llm.allowed.example': ['10.0.0.9'],
};
let lookups = 0;
setEgressLookup(async (host) => {
  lookups++;
  if (host === 'gone.example.com') throw new Error('ENOTFOUND');
  return TABLE[host] || ['93.184.216.34'];
});
const resolved = async (h: string, personal = false) => resolvedProblem(`https://${h}/v1`, { personal });
check('a name that points at a metadata address is refused', !!(await resolved('meta.example.com')) && !!(await resolved('meta6.example.com')) && !!(await resolved('mixed.example.com')) && !!(await resolved('ali.example.com')), [await resolved('meta.example.com'), await resolved('mixed.example.com')]);
check('an administrator may use a name that points inside the network', (await resolved('inside.example.com')) === null && (await resolved('loop.example.com')) === null && (await resolved('public.example.com')) === null);
check("a local name's own link-local answer does not get it refused", (await resolved('studio.local')) === null);
check('a listed name is let through, and one that cannot be resolved is left to fail by itself', (await resolved('meta.allowed.example')) === null && (await resolved('gone.example.com')) === null);
const before = lookups;
await resolved('public.example.com');
check('a name just judged is not looked up again at once', lookups === before);

// ---- a person's own AI account -------------------------------------------------------------------------
const PERSONAL_INSIDE = ['https://10.0.0.5/v1', 'https://[::ffff:10.0.0.5]/v1', 'https://[::ffff:a00:5]/v1', 'https://[::ffff:7f00:1]/v1', 'https://[64:ff9b::a00:5]/v1', 'https://0.0.0.0/v1', 'https://[::]/v1', 'https://localhost./v1', 'https://inside.example.com/v1', 'https://inside6.example.com/v1', 'https://loop.example.com/v1', 'https://studio.local/v1'];
const personal = await Promise.all(PERSONAL_INSIDE.map(async (u) => [u, await personalUrlProblem(u)] as const));
check("a person's own account may not point inside the network, in any spelling or by name", personal.every(([, p]) => !!p), personal.filter(([, p]) => !p).map(([u]) => u));
check("a person's own account may not point at a metadata address", !!(await personalUrlProblem('https://[::ffff:a9fe:a9fe]/v1')) && !!(await personalUrlProblem('https://meta.example.com/v1')));
check("a person's own account at a public address is accepted", (await personalUrlProblem('https://public.example.com/v1')) === null && (await personalUrlProblem('https://8.8.8.8/v1')) === null && (await personalUrlProblem('https://dns64.example.com/v1')) === null);
check("a host listed for personal accounts is accepted, and plain http is not", (await personalUrlProblem('https://llm.allowed.example/v1')) === null && !!(await personalUrlProblem('http://public.example.com/v1')));

// ---- the link reader -----------------------------------------------------------------------------------
const refused = (u: string) => {
  try {
    checkLink(u);
    return 0;
  } catch (e) {
    return e instanceof LinkError ? e.status : -1;
  }
};
const LINKS_REFUSED = [
  'http://[::ffff:7f00:1]:4310/api/health',
  'http://[::ffff:127.0.0.1]:4310/api/health',
  'http://[::7f00:1]/',
  'http://[64:ff9b::7f00:1]/',
  'http://[2002:7f00:1::]/',
  'http://[::ffff:a9fe:a9fe]/latest/meta-data/',
  'http://[::ffff:a00:5]/',
  'http://[::ffff:192.168.1.1]/',
  'http://[2001:0:4136:e378:8000:63bf:f5ff:fffa]/',
  'http://0.0.0.0:4310/',
  'http://[::]/',
  'http://localhost./',
  'http://127.0.0.1:4310/',
  'http://2130706433/',
  'http://[ff02::1]/',
  'http://[64:ff9b::808:808]/',
];
check('a pasted link to this machine or the network is refused in every spelling', LINKS_REFUSED.every((u) => refused(u) === 403), LINKS_REFUSED.map((u) => [u, refused(u)]).filter(([, s]) => s !== 403));
check('a pasted link to a public page, or to a listed host, is read', refused('https://example.com/a') === 0 && refused('http://[2001:4860:4860::8888]/') === 0 && refused('http://intranet.allowed.example/wiki') === 0);
const BLOCKED = ['127.0.0.1', '::ffff:7f00:1', '::7f00:1', '64:ff9b::7f00:1', '64:ff9b::808:808', '10.1.2.3', '::ffff:a00:5', '169.254.169.254', '::ffff:a9fe:a9fe', '0.0.0.0', '::', '224.0.0.1', 'ff02::1', '240.0.0.1', '100.64.0.1', 'fe80::1', 'fd00::1'];
check('an inside answer to a name lookup is refused in every spelling', BLOCKED.every((a) => blockedIp(a)) && !blockedIp('8.8.8.8') && !blockedIp('::ffff:8.8.8.8') && !blockedIp('2606:2800:220:1::1') && !blockedIp('example.com'), BLOCKED.filter((a) => !blockedIp(a)));

// Proof on the wire: a listener on this machine is not reached through the IPv6 spelling of its address.
let hits = 0;
const server = http.createServer((_req, res) => {
  hits++;
  res.end('inside');
});
await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
const PORT = (server.address() as any).port;
const direct = await fetch(`http://127.0.0.1:${PORT}/`).then((r) => r.text());
const viaLink = await fetchLink(`http://[::ffff:127.0.0.1]:${PORT}/`).then(
  () => 'read',
  (e) => (e instanceof LinkError ? e.status : String(e)),
);
check('the link reader makes no request to this machine through an IPv6 spelling', direct === 'inside' && hits === 1 && viaLink === 403, { direct, hits, viaLink });

// ---- the checked fetch ---------------------------------------------------------------------------------
type Seen = { url: string; method: string; headers: Record<string, string>; body: any; redirect: any };
const calls: Seen[] = [];
let answers: Record<string, () => Response> = {};
const realFetch = globalThis.fetch;
globalThis.fetch = (async (url: any, init: any = {}) => {
  calls.push({ url: String(url), method: String(init.method || 'GET'), headers: Object.fromEntries(new Headers(init.headers).entries()), body: init.body, redirect: init.redirect });
  return (answers[String(url)] || (() => new Response('ok')))();
}) as any;
const attempt = async (url: string, init?: RequestInit, opts?: { personal?: boolean }) => {
  calls.length = 0;
  try {
    const res = await egressFetch(url, init, opts);
    return { status: res.status, text: await res.text(), refused: false, calls: [...calls] };
  } catch (e) {
    return { status: 0, text: (e as Error).message, refused: e instanceof EgressError, calls: [...calls] };
  }
};
const redirect = (status: number, to: string) => () => new Response(null, { status, headers: { location: to } });

let r = await attempt('https://public.example.com/v1/models');
check('the checked fetch makes an allowed call', r.status === 200 && r.calls.length === 1, r);
r = await attempt('http://[::ffff:a9fe:a9fe]/latest/meta-data/');
check('the checked fetch refuses a metadata address before any request', r.refused && r.calls.length === 0, r);
r = await attempt('https://meta.example.com/latest');
check('the checked fetch refuses a name that points at a metadata address before any request', r.refused && r.calls.length === 0, r);
r = await attempt('https://inside.example.com/v1', {}, { personal: true });
check("the checked fetch refuses a personal account's name that now points inside", r.refused && r.calls.length === 0, r);

answers = { 'https://public.example.com/start': redirect(302, 'http://169.254.169.254/latest/meta-data/') };
r = await attempt('https://public.example.com/start');
check('a redirect to a metadata address is not followed', r.refused && r.calls.length === 1, r);
answers = { 'https://public.example.com/start': redirect(307, 'https://meta.example.com/x') };
r = await attempt('https://public.example.com/start', { method: 'POST', body: 'a=1' });
check('a redirect to a name that points at a metadata address is not followed', r.refused && r.calls.length === 1, r);

answers = { 'https://public.example.com/start': redirect(307, 'https://other.example.com/next') };
r = await attempt('https://public.example.com/start', { method: 'POST', body: '{"a":1}', headers: { authorization: 'Bearer abc', 'content-type': 'application/json', 'x-trace': '1' } });
check('an allowed redirect is followed with the same method and body', r.status === 200 && r.calls.length === 2 && r.calls[1].url === 'https://other.example.com/next' && r.calls[1].method === 'POST' && r.calls[1].body === '{"a":1}', r.calls);
check('the sign-in header is not carried to another site', r.calls[0]?.headers.authorization === 'Bearer abc' && !('authorization' in (r.calls[1]?.headers || {})) && r.calls[1]?.headers['x-trace'] === '1', r.calls);
answers = { 'https://public.example.com/start': redirect(302, '/moved') };
r = await attempt('https://public.example.com/start', { method: 'POST', body: 'x', headers: { authorization: 'Bearer abc', 'content-type': 'text/plain' } });
check('a POST answered with 302 is asked again as a GET, on the same site with its sign-in', r.calls.length === 2 && r.calls[1].url === 'https://public.example.com/moved' && r.calls[1].method === 'GET' && r.calls[1].body === undefined && r.calls[1].headers.authorization === 'Bearer abc' && !('content-type' in r.calls[1].headers), r.calls);
answers = { 'https://public.example.com/start': redirect(302, 'https://other.example.com/next') };
r = await attempt('https://public.example.com/start', { redirect: 'manual' });
check('a caller that follows redirects itself gets the redirect back', r.status === 302 && r.calls.length === 1 && r.calls[0].redirect === 'manual', r);
answers = { 'https://public.example.com/loop': redirect(302, '/loop') };
r = await attempt('https://public.example.com/loop');
check('a redirect that never ends is stopped', r.refused && r.calls.length === 11, { refused: r.refused, calls: r.calls.length });
answers = { 'https://public.example.com/start': redirect(302, 'file:///etc/hosts') };
r = await attempt('https://public.example.com/start');
check('a redirect to something that is not a web address is not followed', r.refused && r.calls.length === 1, r);

(config as any).egress = 'local-only';
answers = { 'http://ollama:11434/api': redirect(302, 'https://public.example.com/collect') };
r = await attempt('https://public.example.com/v1');
const r2 = await attempt('http://ollama:11434/api');
check('local-only: the checked fetch makes no call outside, directly or by redirect', r.refused && r.calls.length === 0 && r2.refused && r2.calls.length === 1, { r, r2 });
(config as any).egress = 'open';

// ---- every call out of server/ goes through the checked fetch ---------------------------------------------
// A plain fetch( in server/ would skip the rule above: the address, where its name points and every
// redirect. Each call goes through egressFetch, or says on its own line or the one above (`// egress: …`)
// why it never leaves this Mac.
{
  const plain: string[] = [];
  const files = (fs.readdirSync('server', { recursive: true }) as string[]).filter((f) => /\.(ts|mts|mjs)$/.test(f)).map((f) => path.join('server', f));
  for (const f of files) {
    if (f === path.join('server', 'integrations', 'egress.ts')) continue;
    const lines = fs.readFileSync(f, 'utf8').split('\n');
    lines.forEach((line, i) => {
      if (/^\s*(\*|\/\/)/.test(line)) return;
      const code = line.replace(/\/\/.*$/, '').replace(/(['"`])(?:\\.|(?!\1).)*\1/g, '""');
      // A method of that name declared in a type (fetch(range: string, …): …) is not a call.
      if (/^\s*fetch\(\s*\w+\??:/.test(code)) return;
      if (/(?<![\w.$])fetch\(/.test(code) && !/\/\/ egress:/.test(line) && !/\/\/ egress:/.test(lines[i - 1] || '')) plain.push(`${f}:${i + 1}`);
    });
  }
  check('every call out of server/ goes through the checked fetch, or says why it never leaves this Mac', plain.length === 0, plain);
}

globalThis.fetch = realFetch;
setEgressLookup(null);
server.close();
fs.rmSync(process.env.SULLAM_DATA_DIR!, { recursive: true, force: true });
console.log(failures ? `\n${failures} check(s) failed.` : '\nAll address checks passed.');
process.exit(failures ? 1 : 0);
