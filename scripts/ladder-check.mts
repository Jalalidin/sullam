// The ladder in Settings → Permissions ("What Sullam may do on its own"): each row is Ask every time or
// Always allow, set by the person for their own work; reading shared folders and sending anything outside
// are fixed; a row covers every tool of its kind; one person's choice is not another's; each change is recorded;
// a choice lasts only while what it was given for holds: a connector's risk, the person's roles and clearance (#434).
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
  setSetting(`tools.always.${ME}`, [placeKey('read_page', { kind: 'site', scope: 'wahat.example.org' }), placeKey('@change_files', { kind: 'folder', scope: 'g1/Reports' }), placeKey('send_letter', { kind: 'site', scope: 'wahat.example.org' })]);
  check('a site grant covers the site and its subdomains, and nothing else', isAlwaysAllowed(ME, 'read_page', site('wahat.example.org')) && isAlwaysAllowed(ME, 'read_page', site('staff.wahat.example.org')) && !isAlwaysAllowed(ME, 'read_page', site('example.com')) && !isAlwaysAllowed(ME, 'read_page', site('notwahat.example.org')) && !isAlwaysAllowed(ME, 'read_page'));
  check('a folder grant covers that folder and below, not a sibling', isAlwaysAllowed(ME, 'write_file', file('g1/Reports/plan.md')) && isAlwaysAllowed(ME, 'move_file', file('g1/Reports/2026/x.md')) && !isAlwaysAllowed(ME, 'write_file', file('g1/Reports2/x.md')) && !isAlwaysAllowed(ME, 'write_file', file('g1/Other/x.md')) && !isAlwaysAllowed(ME, 'write_file'));
  check('sending outside is never allowed always, in any place', !isAlwaysAllowed(ME, 'send_letter', site('wahat.example.org')));
  check('one person’s place is not another’s', !isAlwaysAllowed(OTHER, 'read_page', site('wahat.example.org')));
  const v = (await raw(ME, 'GET', '/api/always')).body;
  check('Settings lists what is allowed in one place, in words', (v.tools || []).some((t: any) => t.name.startsWith('read_page#') && t.place?.en === 'on wahat.example.org') && (v.tools || []).some((t: any) => t.name.startsWith('@change_files#') && /^in /.test(t.place?.en || '')), v.tools);

  const refused = await raw(ME, 'PUT', '/api/tools/policy', { rules: [{ tool: '@web', effect: 'deny' }] });
  check('only an administrator sets the rules for everyone', refused.status === 403, refused);
  const set = await raw('u_aisha', 'PUT', '/api/tools/policy', { rules: [{ tool: '@web', site: 'https://www.wahat.example.org/news', effect: 'ask' }, { tool: '@run_code', effect: 'deny', note: 'Not on this network' }] });
  check('an administrator sets them; a site is kept as its name', set.status === 200 && set.body.rules[0].site === 'wahat.example.org', set.body);
  check('a rule names its kind of action and site', orgRule('read_page', site('staff.wahat.example.org'))?.effect === 'ask' && orgRule('read_page', site('example.com')) === null && orgRule('run_code')?.effect === 'deny' && orgRule('write_file') === null);
  const both = await raw('u_aisha', 'PUT', '/api/tools/policy', { rules: [{ tool: '@web', effect: 'ask' }, { tool: '@web', site: 'wahat.example.org', effect: 'deny' }] });
  check('"never" wins over "always ask"', both.status === 200 && orgRule('read_page', site('wahat.example.org'))?.effect === 'deny' && orgRule('read_page', site('example.com'))?.effect === 'ask');
  const bad = await raw('u_aisha', 'PUT', '/api/tools/policy', { rules: [{ tool: '@web', site: 'not a site', effect: 'ask' }] });
  check('a wrong site is refused', bad.status === 400, bad);
  await raw('u_aisha', 'PUT', '/api/tools/policy', { rules: [] });
  check('each change to the rules is recorded', all<any>("SELECT * FROM ledger WHERE action = 'tools.policy'").length === 3);
}

// 8. A grant holds only for what it was given for (#434). Sending outside asks even past an old grant; a connector
// whose risk an administrator raises loses the grants people gave it at the lower one; less access for a person,
// from an administrator or from single sign-on, takes back theirs. More access takes nothing.
{
  const { placeKey } = await import('../server/agent/always.ts');
  const { getTool } = await import('../server/agent/tools.ts');
  const { getSetting, setSetting, get } = await import('../server/db.ts');
  const { setServerState, getServer, saveServer } = await import('../server/integrations/store.ts');
  const { localToolName, refreshServer } = await import('../server/integrations/mcpClient.ts');
  const { matchUser } = await import('../server/admin/identity.ts');
  const ADMIN = 'u_aisha';
  const grants = (u: string) => getSetting<string[]>(`tools.always.${u}`, []);
  const lastLine = (action: string, subject: string) => get<any>('SELECT summary, data_json FROM ledger WHERE action = ? AND subject = ? ORDER BY rowid DESC LIMIT 1', action, subject);
  const site = (value: string) => ({ kind: 'site' as const, value, scope: value, label: { en: '', ar: '' } });
  const setRisk = (id: string, riskDefault: string) => {
    saveServer({ ...(getServer(id) as any), riskDefault });
    refreshServer(id);
  };

  // A connector at "write", with one tool, connected (its tools in the registry; no network here).
  const add = await raw(ADMIN, 'POST', '/api/integrations/servers', { name: 'Team chat', url: 'https://chat.example.com/mcp', riskDefault: 'write' });
  check('a connector is added at "write"', add.status === 200 && add.body.server?.riskDefault === 'write', add);
  const id = add.body.server.id;
  setServerState(id, { enabled: true, tools: [{ name: 'post_message', description: 'Posts a message to a channel.', inputSchema: { type: 'object', properties: {} } } as any] });
  refreshServer(id);
  const tool = localToolName(getServer(id)!, 'post_message');
  check('its tool is a connector tool the card may remember', getTool(tool)?.risk === 'write' && rungOf(tool) === 'connectors' && !!getTool(tool)?.remember, getTool(tool));

  // Two people chose "Always allow" on it at "write" (one for one site only); a third has other grants only.
  // Stored as the card stores it: under the connection's identity, not the tool's name.
  const key = alwaysKey(tool);
  const give = () => {
    setSetting(`tools.always.${ME}`, [key, '@change_files', 'run_code']);
    setSetting(`tools.always.${OTHER}`, [placeKey(key, { kind: 'site', scope: 'chat.example.com' })]);
    setSetting('tools.always.u_khalid', ['run_code']);
  };
  give();
  check('at "write" the grants count', isAlwaysAllowed(ME, tool) && isAlwaysAllowed(OTHER, tool, site('chat.example.com')));

  // The hole in #434: the tool now sends outside, and an "Always allow" given before skipped the card.
  setRisk(id, 'external');
  check('a tool now rated "sends outside" is on the fixed Ask row', getTool(tool)?.risk === 'external' && rungOf(tool) === 'send_outside');
  check('an "Always allow" given before does not skip the card', grants(ME).includes(key) && !isAlwaysAllowed(ME, tool) && !isAlwaysAllowed(OTHER, tool, site('chat.example.com')));
  setRisk(id, 'write');

  // Lowering the risk, or saving without raising it, takes nothing.
  const down = await raw(ADMIN, 'PUT', `/api/integrations/servers/${id}`, { name: 'Team chat', riskDefault: 'draft' });
  check('lowering the risk keeps every grant', down.status === 200 && !down.body.grantsTakenFrom && grants(ME).includes(key) && grants(OTHER).length === 1, down.body);
  const same = await raw(ADMIN, 'PUT', `/api/integrations/servers/${id}`, { name: 'Team chat' });
  check('saving without a higher risk keeps them too', same.status === 200 && !same.body.grantsTakenFrom && grants(ME).includes(key), same.body);

  // Raising it through the screen takes the grants on its tools away, from those who had them only, and says so.
  const up = await raw(ADMIN, 'PUT', `/api/integrations/servers/${id}`, { name: 'Team chat', riskDefault: 'external' });
  check('raising the risk answers how many people lose a grant', up.status === 200 && up.body.grantsTakenFrom === 2, up.body);
  check('their grants on its tools are gone, the one-site grant too', !grants(ME).includes(key) && grants(OTHER).length === 0, { me: grants(ME), other: grants(OTHER) });
  check('their other grants stay', grants(ME).includes('@change_files') && grants(ME).includes('run_code') && grants('u_khalid').join() === 'run_code', grants(ME));
  const upLine = lastLine('integrations.mcp_server.updated', id);
  check('the record names the change and how many will be asked again', /risk draft → external/.test(upLine?.summary || '') && /from 2 people/.test(upLine?.summary || '') && JSON.parse(upLine?.data_json || '{}').grantsTakenFrom === 2, upLine);

  // A person's access: less takes back every grant they gave, so they are asked again; more takes none.
  setSetting(`tools.always.${OTHER}`, ['@change_files', 'run_code']);
  const more = await raw(ADMIN, 'PATCH', `/api/admin/users/${OTHER}`, { roles: ['officer', 'auditor'], clearance: 'confidential' });
  check('a role added and a higher clearance keep the grants', more.status === 200 && grants(OTHER).length === 2, { more, g: grants(OTHER) });
  const less = await raw(ADMIN, 'PATCH', `/api/admin/users/${OTHER}`, { clearance: 'internal' });
  check('a lower clearance takes them back', less.status === 200 && grants(OTHER).length === 0, { less, g: grants(OTHER) });
  const lessLine = lastLine('identity.user.updated', OTHER);
  check('the record says how many were taken back', /Their 2 "Always allow" choices were taken back/.test(lessLine?.summary || '') && JSON.parse(lessLine?.data_json || '{}').grantsTaken === 2, lessLine);
  const note = get<any>('SELECT body FROM notifications WHERE user_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1', OTHER);
  check('the person is told Sullam will ask again', /will ask again/.test(note?.body || ''), note);
  setSetting(`tools.always.${OTHER}`, ['run_code']);
  const dropped = await raw(ADMIN, 'PATCH', `/api/admin/users/${OTHER}`, { roles: ['officer'] });
  check('a role taken away takes them back too', dropped.status === 200 && grants(OTHER).length === 0, { dropped, g: grants(OTHER) });

  // Single sign-on: a person it created follows the identity provider at each sign-in.
  const cfg: any = { domains: '', groupsClaim: 'groups', rules: [{ group: 'legal', roles: ['staff'], clearance: 'confidential' }, { group: 'front', roles: ['staff'], clearance: 'internal' }], defaultRoles: ['staff'], defaultClearance: 'internal', autoCreate: true, syncRoles: true };
  const claims = (groups: string[]) => ({ name: 'Hessa Al Mazrouei', email: 'hessa@example.org', email_verified: true, groups });
  const hessa = matchUser(cfg, 'https://idp.example.org', 'hessa-1', claims(['legal']));
  check('single sign-on creates the person with the clearance of their group', hessa.clearance === 'confidential', hessa);
  setSetting(`tools.always.${hessa.id}`, ['run_code']);
  matchUser(cfg, 'https://idp.example.org', 'hessa-1', claims(['legal', 'front']));
  check('signing in with the same access keeps their grants', grants(hessa.id).length === 1);
  const after = matchUser(cfg, 'https://idp.example.org', 'hessa-1', claims(['front']));
  check('signing in with less access takes them back', after.clearance === 'internal' && grants(hessa.id).length === 0, { after, g: grants(hessa.id) });
  const ssoLine = lastLine('tools.always.cleared', hessa.id);
  check('and that is recorded', /less access from single sign-on/.test(ssoLine?.summary || '') && /1 "Always allow" choice was taken back/.test(ssoLine?.summary || ''), ssoLine);
}

// A connector's "Always allow" belongs to that server (#130): a new name keeps it; a new address, or removing the
// server, takes it back and says from how many people; a new server with the old name starts with none.
{
  const { getSetting, setSetting, get } = await import('../server/db.ts');
  const { setServerState, getServer } = await import('../server/integrations/store.ts');
  const { localToolName, refreshServer } = await import('../server/integrations/mcpClient.ts');
  const ADMIN = 'u_aisha';
  const grants = (u: string) => getSetting<string[]>(`tools.always.${u}`, []);
  const lastLine = (action: string, subject: string) => get<any>('SELECT summary, data_json FROM ledger WHERE action = ? AND subject = ? ORDER BY rowid DESC LIMIT 1', action, subject);
  const connect = (id: string) => {
    setServerState(id, { enabled: true, tools: [{ name: 'find_case', description: 'Finds a case file.', inputSchema: { type: 'object', properties: {} } } as any] });
    refreshServer(id);
    return localToolName(getServer(id)!, 'find_case');
  };
  const add = await raw(ADMIN, 'POST', '/api/integrations/servers', { name: 'Case files', url: 'https://cases.example.com/mcp', riskDefault: 'write' });
  const id = add.body.server.id;
  let tool = connect(id);
  const give = () => {
    setSetting(`tools.always.${ME}`, [alwaysKey(tool), 'run_code']);
    setSetting(`tools.always.${OTHER}`, [alwaysKey(tool)]);
  };
  give();
  check('(two people chose "Always allow" on the connector’s tool)', isAlwaysAllowed(ME, tool) && isAlwaysAllowed(OTHER, tool));

  const renamed = await raw(ADMIN, 'PUT', `/api/integrations/servers/${id}`, { name: 'Case records', url: 'https://cases.example.com/mcp' });
  tool = connect(id);
  check('a new name for the server keeps their "Always allow"', renamed.status === 200 && !renamed.body.grantsTakenFrom && isAlwaysAllowed(ME, tool) && isAlwaysAllowed(OTHER, tool), { body: renamed.body, me: grants(ME), tool });

  const moved = await raw(ADMIN, 'PUT', `/api/integrations/servers/${id}`, { name: 'Case records', url: 'https://cases-new.example.net/mcp' });
  tool = connect(id);
  check('a new address takes it back, and the answer says from how many people', moved.status === 200 && moved.body.grantsTakenFrom === 2 && !isAlwaysAllowed(ME, tool) && !isAlwaysAllowed(OTHER, tool), { body: moved.body, me: grants(ME) });
  check('…their other choices stay', grants(ME).includes('run_code'), grants(ME));
  const movedLine = lastLine('integrations.mcp_server.updated', id);
  check('…and the record says the address changed and how many will be asked again', /new address/.test(movedLine?.summary || '') && /from 2 people/.test(movedLine?.summary || '') && JSON.parse(movedLine?.data_json || '{}').grantsTakenFrom === 2, movedLine);

  give();
  const gone = await raw(ADMIN, 'DELETE', `/api/integrations/servers/${id}`);
  check('removing the server takes back the "Always allow" on its tools, and says from how many people', gone.status === 200 && gone.body.grantsTakenFrom === 2 && !grants(ME).some((g) => g.includes(id)) && !grants(OTHER).some((g) => g.includes(id)), { body: gone.body, me: grants(ME), other: grants(OTHER) });
  const goneLine = lastLine('integrations.mcp_server.removed', id);
  check('…and the record says so', /from 2 people/.test(goneLine?.summary || ''), goneLine);

  const again = await raw(ADMIN, 'POST', '/api/integrations/servers', { name: 'Case records', url: 'https://cases-new.example.net/mcp', riskDefault: 'write' });
  const tool2 = connect(again.body.server.id);
  setSetting(`tools.always.${ME}`, [`mcp:${id}:find_case`, 'run_code']);
  check('a new server with the same name and address starts with no "Always allow": its tools ask', again.status === 200 && tool2 === tool && !isAlwaysAllowed(ME, tool2), { tool, tool2, me: grants(ME) });
}

console.log(failures ? `\n${failures} ladder check(s) failed` : '\nAll ladder checks passed');
process.exit(failures ? 1 : 0);
