// Coding agents as add-ons (stage 5A): tools found on this computer start through adapters pinned in
// the bundled registry snapshot, an adapter that npx must download runs only after an admin agreed to
// that exact package and version, Hermes is found, a person's "no" reaches agents that name their own
// refusal option, and the usage an agent reports is counted.
// Usage: SULLAM_DEMO_FAST=1 node --import tsx scripts/acp-check.mts
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sullam-acp-'));
process.env.SULLAM_DATA_DIR = path.join(tmp, 'data');
process.env.SULLAM_PACK_DIR ??= 'packs/demo-municipal';
process.env.SULLAM_DEMO_FAST ??= '1';

// A fake ACP agent: reports usage, asks one permission with a "deny" option of its own kind, and says
// which option it got back. It stands in for Hermes and for whatever npx would have downloaded.
const bin = path.join(tmp, 'bin');
fs.mkdirSync(bin);
const fake = path.join(tmp, 'fake-acp.mjs');
fs.writeFileSync(
  fake,
  `import readline from 'node:readline';
const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\\n');
let asked = 0; const waiting = new Map();
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', async (line) => {
  const m = JSON.parse(line);
  if (m.id !== undefined && waiting.has(m.id)) { waiting.get(m.id)(m.result); waiting.delete(m.id); return; }
  if (m.method === 'initialize') return send({ id: m.id, result: { protocolVersion: 1, agentInfo: { name: 'fake', title: 'Fake agent ' + process.argv.slice(2).join(' ') }, agentCapabilities: {} } });
  if (m.method === 'session/new') return send({ id: m.id, result: { sessionId: 's1' } });
  if (m.method === 'session/prompt') {
    const sessionId = m.params.sessionId;
    send({ method: 'session/update', params: { sessionId, update: { sessionUpdate: 'usage_update', used: 5200, size: 200000, cost: { amount: 0.012, currency: 'USD' } } } });
    const id = 9000 + ++asked;
    const got = await new Promise((r) => { waiting.set(id, r); send({ id, method: 'session/request_permission', params: { sessionId, toolCall: { toolCallId: 't', title: 'Run rm -rf build', kind: 'execute' }, options: [{ optionId: 'once', name: 'Allow once', kind: 'allow_once' }, { optionId: 'ever', name: 'Allow always', kind: 'allow_always' }, { optionId: 'nope', name: 'Deny', kind: 'deny' }] } }); });
    send({ method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'picked=' + (got?.outcome?.optionId || got?.outcome?.outcome) } } } });
    return send({ id: m.id, result: { stopReason: 'end_turn', usage: { inputTokens: 120, outputTokens: 30, totalTokens: 150 } } });
  }
});
`,
);
const wrap = (name: string) => {
  fs.writeFileSync(path.join(bin, name), `#!/bin/sh\nexec "${process.execPath}" "${fake}" "$@"\n`);
  fs.chmodSync(path.join(bin, name), 0o755);
};
for (const n of ['claude', 'hermes', 'npx']) wrap(n);
const oldPath = process.env.PATH;
process.env.PATH = `${bin}${path.delimiter}/usr/bin${path.delimiter}/bin`;

const { boot } = await import('../server/boot.ts');
const app = await boot({ quiet: true });
const C = await import('../server/config.ts');
const A = await import('../server/agents/acpClient.ts');
const R = await import('../server/agents/run.ts');
const { PRESETS } = await import('../server/agents/presets.ts');
const { all } = await import('../server/db.ts');

let failures = 0;
function check(label: string, ok: boolean, extra?: any) {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${!ok && extra !== undefined ? '  ' + JSON.stringify(extra).slice(0, 900) : ''}`);
}
const cookies: Record<string, string> = {};
async function login(user: string) {
  if (!cookies[user]) {
    const r = await app.fetch(new Request('http://x/api/auth/demo', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ userId: user }) }));
    cookies[user] = (r.headers.get('set-cookie') || '').split(';')[0];
  }
  return cookies[user];
}
async function as(user: string, method: string, p: string, body?: any) {
  const res = await app.fetch(new Request('http://x' + p, { method, headers: { 'content-type': 'application/json', cookie: await login(user) }, body: body === undefined ? undefined : JSON.stringify(body) }));
  return { status: res.status, data: (await res.json().catch(() => null)) as any };
}
const ADMIN = 'u_aisha';

// 1. The bundled registry snapshot and the presets pin every npx adapter.
const reg = C.acpRegistry();
check('the registry snapshot names the six coding agents and Hermes', ['claude', 'codex', 'gemini', 'goose', 'opencode', 'hermes'].every((k) => reg[k]), Object.keys(reg));
check('Codex goes through the renamed adapter, pinned', reg.codex?.adapter?.package === '@agentclientprotocol/codex-acp' && /^\d+\.\d+\.\d+/.test(reg.codex.adapter.version), reg.codex);
check('Hermes starts with "hermes acp"', reg.hermes?.tool === 'hermes' && reg.hermes.args.join(' ') === 'acp', reg.hermes);
const npxPresets = PRESETS.filter((p) => p.yaml && /command: npx/.test(p.yaml));
check('every npx preset names a fixed version', npxPresets.length >= 2 && npxPresets.every((p) => /@[\w.-]+\/[\w.-]+@\d/.test(p.yaml!)), npxPresets.map((p) => p.yaml));
check('the Hermes preset runs over ACP and starts at Internal', PRESETS.some((p) => p.id === 'hermes-acp' && p.kind === 'acp' && /command: hermes/.test(p.yaml || '') && p.maxClass === 'internal'));
check('a declared npx agent without a version is flagged', R.unpinnedNpx({ id: 'x', name: 'x', command: '/usr/bin/npx', args: ['-y', '@zed-industries/codex-acp'], env: {}, description: '' }) && R.unpinnedNpx({ id: 'x', name: 'x', command: 'npx', args: ['-y', 'some-agent@latest'], env: {}, description: '' }));
check('a pinned npx agent and a plain program are not flagged', !R.unpinnedNpx({ id: 'x', name: 'x', command: 'npx', args: ['--yes', '@agentclientprotocol/codex-acp@2.12.1'], env: {}, description: '' }) && !R.unpinnedNpx({ id: 'x', name: 'x', command: 'goose', args: ['acp'], env: {}, description: '' }));

// 2. Tools on this computer: Hermes is found; Claude Code's adapter is not installed, so npx would download it.
const found = C.thisComputerAgents();
const hermes = found.find((d) => d.id === 'this-computer-hermes');
const claude = found.find((d) => d.id === 'this-computer-claude');
check('Hermes on this computer is found and started with "acp"', !!hermes && hermes.command === path.join(bin, 'hermes') && hermes.args.join(' ') === 'acp' && !hermes.download, hermes);
check('Claude Code goes through npx with the pinned adapter, marked as a download', !!claude && claude.command === path.join(bin, 'npx') && claude.args[0] === '--yes' && claude.args[1] === `${reg.claude.adapter!.package}@${reg.claude.adapter!.version}` && claude.download?.version === reg.claude.adapter!.version, claude);
check('a tool that is not installed is not offered', !found.some((d) => d.id === 'this-computer-codex' || d.id === 'this-computer-goose'), found.map((d) => d.id));
wrap('claude-agent-acp');
const own = C.adapterCommand(reg.claude.adapter!);
check('an adapter installed on the computer is used as it is, with nothing to download', own?.command === path.join(bin, 'claude-agent-acp') && !own.download, own);
fs.rmSync(path.join(bin, 'claude-agent-acp'));
C.config.agents.local.push(...found);

// 3. An admin adds Claude Code: it may not start until the admin agrees to that exact download.
const added = await as(ADMIN, 'POST', '/api/agents', { kind: 'acp', localId: 'this-computer-claude', name: 'Claude Code here', residency: 'cloud', maxClass: 'internal', risk: 'draft', askFirst: true });
check('the agent is added', added.status === 200 && !!added.data?.agent?.id, added);
const id = added.data.agent.id;
check('its view says a download waits for agreement', added.data.agent.local?.download?.allowed === false && added.data.agent.local.download.package === reg.claude.adapter!.package, added.data.agent.local);
await as(ADMIN, 'POST', `/api/agents/${id}/enable`, { enabled: true });
const blocked = await as(ADMIN, 'POST', `/api/agents/${id}/test`, {});
check('Test refuses to start it before the admin agreed', blocked.data?.ok === false && /no admin has agreed/.test(blocked.data.message), blocked.data);
const guard = R.blockedReason((await import('../server/agents/store.ts')).getAgent(id)!, { user: { id: ADMIN, roles: ['admin'] } as any, deskId: null });
check('the tool is held back for Sullam’s agent too', /download/.test(guard || ''), guard);
const wrong = await as(ADMIN, 'PUT', `/api/agents/${id}`, { allowDownload: `${reg.claude.adapter!.package}@0.0.1` });
check('agreeing to another version does not count', wrong.data?.agent?.config?.allowDownload === undefined, wrong.data?.agent?.config);
const spec = `${reg.claude.adapter!.package}@${reg.claude.adapter!.version}`;
const agreed = await as(ADMIN, 'PUT', `/api/agents/${id}`, { allowDownload: spec });
check('agreeing to the named version is kept', agreed.data?.agent?.config?.allowDownload === spec && agreed.data.agent.local.download.allowed === true, agreed.data?.agent);
const led = all<any>(`SELECT summary, data_json FROM ledger WHERE action = 'agents.download_allowed' AND subject = ?`, id);
check('the ledger records the agreement with package and version', led.length === 1 && led[0].summary.includes(reg.claude.adapter!.version), led);
const tested = await as(ADMIN, 'POST', `/api/agents/${id}/test`, {});
check('after agreeing, Test starts it (npx with the pinned package)', tested.data?.ok === true && tested.data.message.includes(spec), tested.data);
// With SULLAM_EGRESS=local-only, npx would reach npm on the internet: nothing is started, even after the admin
// agreed, and the reason says so; an agent installed on the computer still starts (issue 584).
{
  const was = C.config.egress;
  const marker = path.join(tmp, 'npx-ran');
  fs.writeFileSync(path.join(bin, 'npx'), `#!/bin/sh\ntouch "${marker}"\nexec "${process.execPath}" "${fake}" "$@"\n`);
  (C.config as any).egress = 'local-only';
  const closed = await as(ADMIN, 'POST', `/api/agents/${id}/test`, {});
  check('on a local-only installation, Test refuses to download the agent, though an admin agreed', closed.data?.ok === false && /local-only/.test(closed.data.message) && !fs.existsSync(marker), closed.data);
  const closedGuard = R.blockedReason((await import('../server/agents/store.ts')).getAgent(id)!, { user: { id: ADMIN, roles: ['admin'] } as any, deskId: null });
  check('and the tool is held back with the same reason', /local-only/.test(closedGuard || ''), closedGuard);
  let threw = '';
  await A.runAcp(claude!, { task: '', cwd: path.join(tmp, 'work'), timeoutMs: 5_000, probeOnly: true }).catch((e) => (threw = (e as Error).message));
  check('and the adapter itself starts nothing', /local-only/.test(threw) && !fs.existsSync(marker), threw);
  const installed = await A.runAcp(hermes!, { task: '', cwd: path.join(tmp, 'work'), timeoutMs: 10_000, probeOnly: true }).then(() => true, () => false);
  check('an agent installed on the computer still starts', installed);
  (C.config as any).egress = was;
  wrap('npx');
}
const list = await as(ADMIN, 'GET', '/api/agents');
const row = list.data?.local?.find((x: any) => x.id === 'this-computer-claude');
check('the list shows the download and that it was found on this computer', row?.download?.version === reg.claude.adapter!.version && row.thisComputer === true && row.unpinned === false, row);

// 4. A person's "no" and the usage reported.
const permissions: string[] = [];
const r = await A.runAcp(hermes!, { task: 'tidy', cwd: path.join(tmp, 'work'), timeoutMs: 10_000, onPermission: async (ask) => (permissions.push(ask.title), false) });
check('a "no" picks the agent’s own deny option', r.text === 'picked=nope' && permissions[0] === 'Run rm -rf build', { text: r.text, permissions });
check('the usage it reports is counted', r.usage?.totalTokens === 150 && r.usage.inputTokens === 120 && r.usage.used === 5200 && r.usage.size === 200000 && r.usage.cost?.amount === 0.012, r.usage);
const yes = await A.runAcp(hermes!, { task: 'tidy', cwd: path.join(tmp, 'work'), timeoutMs: 10_000, onPermission: async () => true });
check('a "yes" is only ever once, never always', yes.text === 'picked=once', yes.text);
check('no refusal option at all cancels the request', A.pickOption([{ optionId: 'a', name: 'Allow', kind: 'allow_once' }, { optionId: 'b', name: 'Allow always', kind: 'allow_always' }], false) === null);
check('a refusal named only in words is found', A.pickOption([{ optionId: 'ok', name: 'Go ahead', kind: 'allow_once' }, { optionId: 'x', name: 'No, skip it', kind: 'other' }], false)?.optionId === 'x');
check('a "yes" with no allow-once option is not turned into always', A.pickOption([{ optionId: 'b', name: 'Allow always', kind: 'allow_always' }], true) === null);

process.env.PATH = oldPath;
fs.rmSync(tmp, { recursive: true, force: true });
console.log(failures ? `\n${failures} check(s) failed` : '\nacp-check: all passed');
process.exit(failures ? 1 : 0);
