// Makes server/providers/model-facts.json: how much each model can hold, how much it can write, what it
// can do, and its list price, for the vendors Sullam's adapters reach. Distilled from models.dev, an open
// catalogue under the MIT licence (https://github.com/anomalyco/models.dev). Run on the build machine
// before a release; Sullam itself never fetches it, so an installation without the internet has the same
// facts. An administrator can correct any of them in Settings → Models.
// Usage: npm run models:facts             (downloads https://models.dev/api.json)
//        npm run models:facts -- <file>   (reads a copy already downloaded)
import fs from 'node:fs';
import path from 'node:path';

const SOURCE = 'https://models.dev/api.json';
const OUT = path.join(import.meta.dirname, '..', 'server', 'providers', 'model-facts.json');

// The catalogue's vendors that Sullam connects to, directly or through a compatible server.
const GROUPS = ['anthropic', 'openai', 'azure', 'google', 'google-vertex', 'google-vertex-anthropic', 'xai', 'amazon-bedrock', 'mistral', 'groq', 'deepseek', 'cerebras', 'ollama-cloud', 'openrouter'];

const file = process.argv[2];
const raw: Record<string, any> = file ? JSON.parse(fs.readFileSync(file, 'utf8')) : await (await fetch(SOURCE, { signal: AbortSignal.timeout(60_000) })).json();

const num = (v: any) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);
// One row per model: [context, output, flags, input $/M, output $/M, cache read $/M, cache write $/M].
// flags: 1 sees images, 2 calls tools, 4 reasons before answering, 8 takes a temperature.
const groups: Record<string, Record<string, (number | null)[]>> = {};
let models = 0;
for (const g of GROUPS) {
  const v = raw[g];
  if (!v?.models) {
    console.warn(`models.dev has no "${g}" any more`);
    continue;
  }
  const rows: Record<string, (number | null)[]> = {};
  for (const [id, m] of Object.entries<any>(v.models)) {
    const context = num(m.limit?.context);
    if (!context) continue;
    if (m.modalities?.output && !m.modalities.output.includes('text')) continue;
    const flags = (m.modalities?.input?.includes('image') ? 1 : 0) | (m.tool_call ? 2 : 0) | (m.reasoning ? 4 : 0) | (m.temperature !== false ? 8 : 0);
    const c = m.cost || {};
    const row = [context, num(m.limit?.output), flags, num(c.input), num(c.output), num(c.cache_read), num(c.cache_write)];
    while (row.length > 3 && row[row.length - 1] == null) row.pop();
    rows[id.toLowerCase()] = row;
    models++;
  }
  groups[g] = rows;
}

const out = { source: SOURCE, licence: 'MIT', fetched: new Date().toISOString().slice(0, 10), groups };
fs.writeFileSync(OUT, JSON.stringify(out) + '\n');
console.log(`${models} models from ${Object.keys(groups).length} vendors → ${path.relative(process.cwd(), OUT)} (${Math.round(fs.statSync(OUT).size / 1024)} KB)`);
