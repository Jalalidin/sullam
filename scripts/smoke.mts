// Boots Sullam against a throwaway database and calls a few routes, without opening a port.
// Usage: node --import tsx scripts/smoke.mts [path ...]   (paths are GET unless "POST /x {json}")
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = process.env.SULLAM_DATA_DIR || fs.mkdtempSync(path.join(os.tmpdir(), 'sullam-smoke-'));
process.env.SULLAM_DATA_DIR = dir;
const { boot } = await import('../server/boot.ts');
const app = await boot({ quiet: true });

let cookie = '';
export async function call(method: string, p: string, body?: any) {
  const res = await app.fetch(
    new Request('http://x' + p, {
      method,
      headers: { 'content-type': 'application/json', cookie },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );
  const set = res.headers.get('set-cookie');
  if (set) cookie = set.split(';')[0];
  const ct = res.headers.get('content-type') || '';
  return { status: res.status, body: ct.includes('json') ? await res.json() : await res.text() };
}

const user = process.env.SMOKE_USER || 'u_aisha';
const login = await call('POST', '/api/auth/demo', { userId: user });
console.log('login', user, login.status);
for (const arg of process.argv.slice(2)) {
  const m = arg.match(/^(GET|POST|PATCH|PUT|DELETE)\s+(\S+)(?:\s+(.*))?$/s);
  const [method, p, b] = m ? [m[1], m[2], m[3]] : ['GET', arg, undefined];
  const r = await call(method, p, b ? JSON.parse(b) : undefined);
  const s = JSON.stringify(r.body);
  console.log(`\n${method} ${p} → ${r.status}\n${s.length > 1500 ? s.slice(0, 1500) + ' …' : s}`);
}
if (!process.env.SULLAM_DATA_DIR_KEEP) fs.rmSync(dir, { recursive: true, force: true });
process.exit(0);
