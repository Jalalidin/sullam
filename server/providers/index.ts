// Models feature: registers every provider adapter, mounts /api/models and seeds the built-in
// offline model. With bootstrapModels on, keys found in the environment become connections on
// first start. Nothing here touches the network at boot; "Test connection" is the first call.
import { isDemo } from '../demoFlag.ts';
import type { Feature } from '../feature.ts';
import { config } from '../config.ts';
import { record } from '../ledger.ts';
import { registerAdapter, saveAlias, saveConnection, getConnection, scrubStoredUserinfo } from './store.ts';
import { demoAdapter } from './demo.ts';
import { openaiAdapter, xaiAdapter, compatibleAdapter } from './openai.ts';
import { azureAdapter } from './azure.ts';
import { anthropicAdapter, anthropicCompatibleAdapter } from './anthropic.ts';
import { geminiAdapter, vertexAdapter } from './gemini.ts';
import { bedrockAdapter } from './bedrock.ts';
import { customHttpAdapter } from './custom.ts';
import { cliPlanAdapter } from './cli.ts';
import { modelRoutes } from './routes.ts';
import { BUILTIN_CONNECTION, DEFAULT_ALIAS } from './service.ts';
// Keys read from the environment on first start, when bootstrapModels is on.
import { ENV_KEYS } from './envKeys.ts';

for (const a of [demoAdapter, openaiAdapter, azureAdapter, anthropicAdapter, anthropicCompatibleAdapter, geminiAdapter, vertexAdapter, xaiAdapter, bedrockAdapter, compatibleAdapter, customHttpAdapter, cliPlanAdapter]) registerAdapter(a);

function seedModels() {
  saveConnection({
    id: BUILTIN_CONNECTION,
    kind: 'demo',
    // Outside a demonstration it is named for what it is: a stand-in that only quotes sources.
    name: isDemo() ? 'Sullam Demo (offline)' : 'Built-in offline model (quotes sources only)',
    residency: 'on-box',
    maxClass: 'secret',
    enabled: true,
    extra: { model: 'sullam-demo' },
  });
  saveAlias({ id: DEFAULT_ALIAS, name: 'Auto', purpose: 'agent', connectionId: BUILTIN_CONNECTION, model: 'sullam-demo', maxClass: 'secret', isDefault: true });

  if (!config.bootstrapModels) return;
  const added: string[] = [];
  for (const b of ENV_KEYS) {
    const key = process.env[b.env]?.trim();
    if (!key || getConnection(b.id)) continue;
    const model = process.env[b.modelEnv]?.trim() || b.model;
    saveConnection({ id: b.id, kind: b.kind, name: b.name, apiKey: key, residency: 'global-cloud', maxClass: 'internal', enabled: true, extra: { model, source: 'env' } });
    // Falls back to the offline model so a bad key never leaves people without an answer.
    saveAlias({ id: `al_env_${b.kind}`, name: b.alias, purpose: 'agent', connectionId: b.id, model, maxClass: 'internal', isDefault: false, fallbackAliasId: DEFAULT_ALIAS });
    added.push(`${b.name} (${model})`);
  }
  if (added.length)
    record({ actor: 'system', actorType: 'system', action: 'models.bootstrapped', subject: 'models', summary: `Connected from environment keys: ${added.join(', ')}. Cloud models are limited to internal data.` });
}

export const feature: Feature = {
  id: 'providers',
  register(api) {
    api.route('/models', modelRoutes());
  },
  seed() {
    seedModels();
  },
  start() {
    scrubStoredUserinfo();
  },
};
