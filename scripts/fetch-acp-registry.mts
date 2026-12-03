// Refreshes server/agents/acp-registry.json from the public Agent Client Protocol registry. Run on the
// build machine only (npm run agents:registry); Sullam itself never fetches the registry. The snapshot
// pins the version of every adapter Sullam may start through npx, so nothing unpinned is downloaded,
// and records how each tool on this computer is started in its ACP mode.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'server/agents/acp-registry.json');
const SOURCE = 'https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json';

// Sullam's id → the registry's id, the program the person installs, and (for Claude and Codex) the
// adapter's own program name when someone installed it globally.
const WANTED: Record<string, { registry: string; tool: string; adapterBin?: string }> = {
  claude: { registry: 'claude-acp', tool: 'claude', adapterBin: 'claude-agent-acp' },
  codex: { registry: 'codex-acp', tool: 'codex', adapterBin: 'codex-acp' },
  gemini: { registry: 'gemini', tool: 'gemini' },
  goose: { registry: 'goose', tool: 'goose' },
  opencode: { registry: 'opencode', tool: 'opencode' },
  grok: { registry: 'grok-build', tool: 'grok' },
};
// Not in the registry (checked 26 Nov 2026); from its own documentation.
const MANUAL = {
  hermes: { name: 'Hermes Agent', tool: 'hermes', args: ['acp'], version: null, license: 'MIT', source: 'https://hermes-agent.nousresearch.com/docs/user-guide/features/acp' },
};

const res = await fetch(SOURCE, { signal: AbortSignal.timeout(20_000) });
if (!res.ok) throw new Error(`registry answered HTTP ${res.status}`);
const reg = (await res.json()) as { agents: any[] };
const byId = new Map(reg.agents.map((a) => [a.id, a]));

const agents: Record<string, any> = {};
for (const [id, w] of Object.entries(WANTED)) {
  const a = byId.get(w.registry);
  if (!a) throw new Error(`${w.registry} is no longer in the registry`);
  const npx = a.distribution?.npx;
  const bin = a.distribution?.binary?.['darwin-aarch64'] || a.distribution?.binary?.['linux-x86_64'];
  const spec = typeof npx?.package === 'string' ? npx.package : '';
  const at = spec.lastIndexOf('@');
  const pkg = at > 0 ? { name: spec.slice(0, at), version: spec.slice(at + 1) } : null;
  if (npx && !pkg?.version) throw new Error(`${w.registry} has no pinned npx version`);
  agents[id] = {
    registryId: a.id,
    name: a.name,
    version: a.version,
    license: a.license || null,
    tool: w.tool,
    // How the installed tool itself speaks ACP (no adapter): its own arguments.
    args: (w.adapterBin ? null : (bin?.args ?? npx?.args)) || [],
    // Claude and Codex need a separate adapter program.
    adapter: w.adapterBin && pkg ? { bin: w.adapterBin, package: pkg.name, version: pkg.version, args: npx?.args || [] } : null,
  };
}
for (const [id, m] of Object.entries(MANUAL)) agents[id] = { registryId: null, ...m, adapter: null };

const out = { source: SOURCE, fetched: new Date().toISOString().slice(0, 10), agents };
fs.writeFileSync(OUT, JSON.stringify(out, null, 2) + '\n');
console.log(`Wrote ${path.relative(ROOT, OUT)}: ${Object.keys(agents).join(', ')}`);
