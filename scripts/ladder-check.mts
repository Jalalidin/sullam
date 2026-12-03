// The ladder in Settings → Permissions ("What Sullam may do on its own"): each row is Ask every time or
// Always allow, set by the person for their own work; reading shared folders and sending anything outside
// are fixed; a row covers every tool of its kind; one person's choice is not another's; each change is recorded.
// Usage: SULLAM_DEMO_FAST=1 node --import tsx scripts/ladder-check.mts
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.SULLAM_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'sullam-ladder-data-'));
process.env.SULLAM_PACK_DIR ??= 'packs/demo-municipal';
process.env.SULLAM_DEMO_FAST ??= '1';

const { boot } = await import('../server/boot.ts');
const app = await boot({ quiet: true });
const { alwaysKey, asksFirst, isAlwaysAllowed, rungOf } = await import('../server/agent/always.ts');
const { all } = await import('../server/db.ts');

let failures = 0;
function check(label: string, ok: boolean, extra?: any) {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${!ok && extra !== undefined ? '  ' + JSON.stringify(extra).slice(0, 900) : ''}`);
}
const cookies: Record<string, string> = {};
async function raw(user: string, method: string, p: string, body?: any) {
  if (!cookies[user]) {
    const r = await app.fetch(new Request('http://x/api/auth/demo', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ userId: user }) }));
    cookies[user] = (r.headers.get('set-cookie') || '').split(';')[0];
  }
  const res = await app.fetch(new Request('http://x' + p, { method, headers: { 'content-type': 'application/json', cookie: cookies[user] }, body: body === undefined ? undefined : JSON.stringify(body) }));
  return { status: res.status, body: (await res.json().catch(() => null)) as any };
}
const ME = 'u_noura';
const OTHER = 'u_sara';
const states = (v: any) => Object.fromEntries((v.ladder || []).map((r: any) => [r.id, `${r.state}${r.fixed ? ' (fixed)' : ''}`]));

// 1. Where it starts: asks first, except reading shared folders and searching the web; sending is fixed on Ask.
{
  const v = (await raw(ME, 'GET', '/api/always')).body;
  const s = states(v);
  check('six rows, in order', (v.ladder || []).map((r: any) => r.id).join() === 'read_folders,change_files,run_code,web,connectors,send_outside', v.ladder);
  check('it starts by asking, apart from reading shared folders and the web', s.read_folders === 'always (fixed)' && s.change_files === 'ask' && s.run_code === 'ask' && s.web === 'always' && s.connectors === 'ask' && s.send_outside === 'ask (fixed)', s);
}

// 2. The fixed rows cannot be changed; a wrong request says what to send.
{
  const send = await raw(ME, 'POST', '/api/always/ladder', { id: 'send_outside', state: 'always' });
  const read = await raw(ME, 'POST', '/api/always/ladder', { id: 'read_folders', state: 'ask' });
  const bad = await raw(ME, 'POST', '/api/always/ladder', { id: 'change_files', state: 'maybe' });
  check('sending anything outside stays on Ask', send.status === 400, send);
  check('reading shared folders is set by sharing, not here', read.status === 400, read);
  check('a wrong state is refused with the shape to send', bad.status === 400 && /always.*ask/.test(bad.body?.error || ''), bad);
}

// 3. A row covers every tool of its kind, for this person only.
{
  const on = await raw(ME, 'POST', '/api/always/ladder', { id: 'change_files', state: 'always' });
  check('Always allow for changing files is saved', on.status === 200 && states(on.body).change_files === 'always', on.body);
  check('it covers writing, moving and saving files', ['write_file', 'move_file', 'save_file'].every((t) => isAlwaysAllowed(ME, t)));
  check('it does not cover running code or sending', !isAlwaysAllowed(ME, 'run_code') && !isAlwaysAllowed(ME, 'send_letter'));
  check("one person's choice is not another's", !isAlwaysAllowed(OTHER, 'write_file') && states((await raw(OTHER, 'GET', '/api/always')).body).change_files === 'ask');
  check('"Always allow this" on a file card stores the whole row', alwaysKey('move_file') === '@change_files' && alwaysKey('run_code') === 'run_code');
  check('the per-tool list leaves the rows out', !((on.body.tools || []) as any[]).some((t) => t.name.startsWith('@')), on.body.tools);
  await raw(ME, 'POST', '/api/always/ladder', { id: 'change_files', state: 'ask' });
  check('Ask every time brings the question back', !isAlwaysAllowed(ME, 'write_file'));
}

// 4. Running code shares its switch with Settings → Running code.
{
  await raw(ME, 'POST', '/api/always/ladder', { id: 'run_code', state: 'always' });
  check('the ladder sets the same choice as the running-code switch', isAlwaysAllowed(ME, 'run_code'));
  await raw(ME, 'POST', '/api/always/ladder', { id: 'run_code', state: 'ask' });
  check('and takes it back', !isAlwaysAllowed(ME, 'run_code'));
}

// 5. The web: "Ask every time" makes searching and reading pages ask first; nothing else.
{
  await raw(ME, 'POST', '/api/always/ladder', { id: 'web', state: 'ask' });
  check('searching and reading pages now ask first', asksFirst(ME, 'web_search') && asksFirst(ME, 'read_page'));
  check('other reading does not', !asksFirst(ME, 'search_knowledge') && !asksFirst(OTHER, 'web_search'));
  await raw(ME, 'POST', '/api/always/ladder', { id: 'web', state: 'always' });
  check('Always allow lets it search again without asking', !asksFirst(ME, 'web_search'));
}

// 6. Kinds, and the record.
{
  check('each kind of tool lands on its row', rungOf('write_file') === 'change_files' && rungOf('run_code') === 'run_code' && rungOf('web_search') === 'web' && rungOf('send_letter') === 'send_outside' && rungOf('search_knowledge') === null);
  const led = all<any>("SELECT summary FROM ledger WHERE action = 'tool.always'");
  check('every change is recorded', led.length === 6 && led.every((l) => /set “.+” to (always allow|ask every time)/.test(l.summary)), led);
}

// 7. "Always allow" in one place, and the organisation's rules (stage 3A).
{
  const { placeKey, orgRule } = await import('../server/agent/always.ts');
  const { setSetting } = await import('../server/db.ts');
  const site = (value: string) => ({ kind: 'site' as const, value, scope: value, label: { en: '', ar: '' } });
  const file = (value: string) => ({ kind: 'folder' as const, value, scope: value, label: { en: '', ar: '' } });
  setSetting(`tools.always.${ME}`, [placeKey('read_page', { kind: 'site', scope: 'u.ae' }), placeKey('@change_files', { kind: 'folder', scope: 'g1/Reports' }), placeKey('send_letter', { kind: 'site', scope: 'u.ae' })]);
  check('a site grant covers the site and its subdomains, and nothing else', isAlwaysAllowed(ME, 'read_page', site('u.ae')) && isAlwaysAllowed(ME, 'read_page', site('mohre.u.ae')) && !isAlwaysAllowed(ME, 'read_page', site('example.com')) && !isAlwaysAllowed(ME, 'read_page', site('notu.ae')) && !isAlwaysAllowed(ME, 'read_page'));
  check('a folder grant covers that folder and below, not a sibling', isAlwaysAllowed(ME, 'write_file', file('g1/Reports/plan.md')) && isAlwaysAllowed(ME, 'move_file', file('g1/Reports/2026/x.md')) && !isAlwaysAllowed(ME, 'write_file', file('g1/Reports2/x.md')) && !isAlwaysAllowed(ME, 'write_file', file('g1/Other/x.md')) && !isAlwaysAllowed(ME, 'write_file'));
  check('sending outside is never allowed always, in any place', !isAlwaysAllowed(ME, 'send_letter', site('u.ae')));
  check('one person’s place is not another’s', !isAlwaysAllowed(OTHER, 'read_page', site('u.ae')));
  const v = (await raw(ME, 'GET', '/api/always')).body;
  check('Settings lists what is allowed in one place, in words', (v.tools || []).some((t: any) => t.name.startsWith('read_page#') && t.place?.en === 'on u.ae') && (v.tools || []).some((t: any) => t.name.startsWith('@change_files#') && /^in /.test(t.place?.en || '')), v.tools);

  const refused = await raw(ME, 'PUT', '/api/tools/policy', { rules: [{ tool: '@web', effect: 'deny' }] });
  check('only an administrator sets the rules for everyone', refused.status === 403, refused);
  const set = await raw('u_aisha', 'PUT', '/api/tools/policy', { rules: [{ tool: '@web', site: 'https://www.u.ae/news', effect: 'ask' }, { tool: '@run_code', effect: 'deny', note: 'Not on this network' }] });
  check('an administrator sets them; a site is kept as its name', set.status === 200 && set.body.rules[0].site === 'u.ae', set.body);
  check('a rule names its kind of action and site', orgRule('read_page', site('mohre.u.ae'))?.effect === 'ask' && orgRule('read_page', site('example.com')) === null && orgRule('run_code')?.effect === 'deny' && orgRule('write_file') === null);
  const both = await raw('u_aisha', 'PUT', '/api/tools/policy', { rules: [{ tool: '@web', effect: 'ask' }, { tool: '@web', site: 'u.ae', effect: 'deny' }] });
  check('"never" wins over "always ask"', both.status === 200 && orgRule('read_page', site('u.ae'))?.effect === 'deny' && orgRule('read_page', site('example.com'))?.effect === 'ask');
  const bad = await raw('u_aisha', 'PUT', '/api/tools/policy', { rules: [{ tool: '@web', site: 'not a site', effect: 'ask' }] });
  check('a wrong site is refused', bad.status === 400, bad);
  await raw('u_aisha', 'PUT', '/api/tools/policy', { rules: [] });
  check('each change to the rules is recorded', all<any>("SELECT * FROM ledger WHERE action = 'tools.policy'").length === 3);
}

console.log(failures ? `\n${failures} ladder check(s) failed` : '\nAll ladder checks passed');
process.exit(failures ? 1 : 0);
