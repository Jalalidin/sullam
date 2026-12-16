// First-run setup asks for the setup code unless only this computer can reach Sullam. Listening on 127.0.0.1
// is not enough: behind a reverse proxy Sullam listens there and the proxy publishes it at the public address.
// So the code is asked for when the public address is not this computer, or when a request came through a
// proxy or by another name; it is printed in the server log when it may be needed; wrong codes are counted
// like wrong passwords; and the sample organisation (people anyone can sign in as) is offered only to this
// computer. A plain local run (http://localhost) still needs no code; the desktop app's first run is covered
// by phone-check and push-check.
// Usage: node --import tsx scripts/setup-check.mts
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const SETUP = { kind: 'team', name: 'First Admin', email: 'admin@example.org', org: 'Example Org', password: 'Quiet-River-Lantern-42' };

// ---- one layout, in a process of its own (the address is read when Sullam starts) ----------------------
if (process.env.SETUP_CHILD) {
  const lines: string[] = [];
  const log = console.log;
  console.log = (...a: any[]) => void lines.push(a.join(' '));
  const { boot } = await import('../server/boot.ts');
  const app = await boot({ quiet: true });
  const { run } = await import('../server/db.ts');
  const { setupCode, localOnly } = await import('../server/signin.ts');
  const send = async (method: string, p: string, headers: Record<string, string>, body?: any) => {
    const res = await app.fetch(new Request(`http://127.0.0.1${p}`, { method, headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined }));
    const text = await res.text();
    let json: any = null;
    try {
      json = JSON.parse(text);
    } catch {}
    return { status: res.status, body: json };
  };
  const out: Record<string, any> = { localOnly: localOnly?.() };
  const local = { host: 'localhost:8080' };
  const proxied = { host: 'localhost:8080', 'x-forwarded-for': '203.0.113.7', 'x-forwarded-proto': 'https' };
  const named = { host: 'sullam.example.test' };
  out.askLocal = (await send('GET', '/api/setup', local)).body;
  out.askProxied = (await send('GET', '/api/setup', proxied)).body;
  out.askNamed = (await send('GET', '/api/setup', named)).body;
  out.sampleProxied = (await send('POST', '/api/setup/sample', proxied, {})).status;
  out.noCodeProxied = await send('POST', '/api/setup', proxied, SETUP);
  out.noCodeNamed = (await send('POST', '/api/setup', named, SETUP)).status;
  out.logged = lines.filter((l) => l.includes(`setup code: ${setupCode()}`)).length;
  if (process.env.SETUP_CHILD === 'proxy') {
    out.noCodeLocal = (await send('POST', '/api/setup', local, SETUP)).status;
    // Wrong codes: five are answered, then the next waits, even the right one.
    run('DELETE FROM signin_tries');
    const wrong: { status: number; body: any }[] = [];
    for (let i = 0; i < 6; i++) wrong.push(await send('POST', '/api/setup', proxied, { ...SETUP, code: `wrong-${i}` }));
    out.wrong = wrong.map((r) => r.status);
    out.waited = wrong[5].body;
    out.rightWhileWaiting = (await send('POST', '/api/setup', proxied, { ...SETUP, code: setupCode() })).status;
    run('DELETE FROM signin_tries');
    const right = await send('POST', '/api/setup', proxied, { ...SETUP, code: setupCode() });
    out.right = { status: right.status, roles: right.body?.user?.roles, clearance: right.body?.user?.clearance };
  } else {
    const plain = await send('POST', '/api/setup', local, SETUP);
    out.plain = { status: plain.status, roles: plain.body?.user?.roles };
  }
  console.log = log;
  process.stdout.write('CHILD' + JSON.stringify(out));
  process.exit(0);
}

// ---- the checks -------------------------------------------------------------------------------------
let failures = 0;
function check(label: string, ok: boolean, extra?: any) {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${!ok && extra !== undefined ? '  ' + JSON.stringify(extra).slice(0, 600) : ''}`);
}
function layout(name: string, publicUrl: string) {
  const env: Record<string, string | undefined> = { ...process.env, SETUP_CHILD: name, SULLAM_DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'sullam-setup-')), SULLAM_PACK_DIR: 'packs/starter', SULLAM_HOST: '127.0.0.1', SULLAM_PUBLIC_URL: publicUrl, SULLAM_DEMO_FAST: '1' };
  for (const k of ['SULLAM_DESKTOP', 'SULLAM_LAUNCH_TOKEN', 'SULLAM_AUTH_MODE', 'SULLAM_SETUP_CODE', 'SULLAM_TRUSTED_PROXIES']) delete env[k];
  const child = spawnSync(process.execPath, ['--import', 'tsx', new URL(import.meta.url).pathname], { env, encoding: 'utf8', timeout: 120_000 });
  const m = child.stdout.match(/CHILD(.*)$/s);
  if (!m) console.log(child.stdout.slice(-800), child.stderr.slice(-1500));
  return m ? JSON.parse(m[1]) : {};
}

// Behind a reverse proxy: Sullam listens on 127.0.0.1, published at an https address.
const p = layout('proxy', 'https://sullam.example.test');
check('behind a proxy, Sullam does not count as reachable only from this computer', p.localOnly === false, p.localOnly);
check('the setup page asks for the code, however the request arrives', p.askLocal?.code === true && p.askProxied?.code === true && p.askNamed?.code === true, [p.askLocal, p.askProxied]);
check('setup without the code asks for it, in English and Arabic, and does not say the code is wrong', p.noCodeProxied?.status === 400 && /enter the setup code/i.test(p.noCodeProxied?.body?.error || '') && /رمز الإعداد/.test(p.noCodeProxied?.body?.error_ar || '') && !/not right|غير صحيح/.test(`${p.noCodeProxied?.body?.error || ''} ${p.noCodeProxied?.body?.error_ar || ''}`), p.noCodeProxied);
check('…also when the request names this computer and carries no proxy headers', p.noCodeLocal === 400 && p.noCodeNamed === 400, [p.noCodeLocal, p.noCodeNamed]);
check('the code is printed in the server log', p.logged >= 1, p.logged);
check('wrong codes are counted: five are answered, the sixth waits', JSON.stringify(p.wrong) === JSON.stringify([403, 403, 403, 403, 403, 429]) && /Too many wrong setup codes/.test(p.waited?.error || '') && !!p.waited?.error_ar, [p.wrong, p.waited]);
check('…even the right code waits until then', p.rightWhileWaiting === 429, p.rightWhileWaiting);
check('the right code makes the first administrator', p.right?.status === 200 && p.right.roles?.includes('admin') && p.right.clearance === 'secret', p.right);
check('the sample organisation is not offered through the proxy', p.askProxied?.sample === false && p.sampleProxied === 409, [p.askProxied?.sample, p.sampleProxied]);

// A plain local run: listening on 127.0.0.1 and opened at http://localhost.
const l = layout('local', 'http://localhost:8080');
check('a plain local run counts as this computer only', l.localOnly === true, l.localOnly);
check('…its setup page asks for no code', l.askLocal?.code === false, l.askLocal);
check('…unless the request came through a proxy, or by another name', l.askProxied?.code === true && l.askNamed?.code === true && l.noCodeProxied?.status === 400 && l.noCodeNamed === 400, [l.askProxied?.code, l.askNamed?.code, l.noCodeProxied?.status, l.noCodeNamed]);
check('…and then the code is printed, the first time it is asked for', l.logged >= 1, l.logged);
check('…nor is the sample organisation offered through a proxy', l.askProxied?.sample === false && l.sampleProxied === 409, [l.askProxied?.sample, l.sampleProxied]);
check('setup from this computer itself needs no code', l.plain?.status === 200 && l.plain.roles?.includes('admin'), l.plain);

console.log(failures ? `\n${failures} FAILED` : '\nsetup-check: all passed');
process.exit(failures ? 1 : 0);
