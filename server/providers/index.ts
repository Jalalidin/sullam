// Models feature: registers every provider adapter, mounts /api/models and seeds the built-in
// offline model. With bootstrapModels on, keys found in the environment become connections on
// first start; a Grok or Gemini key that turns up later is connected on the start that first sees
// it, so a voice call works without anyone pasting the key. Each key is taken once: a connection
// removed afterwards stays removed. While the organisation default is still the built-in offline model
// and no admin has chosen one, the first model connected from a key becomes the default ("Auto" then
// uses it; the offline model stays its fallback). Nothing here touches the network at boot; "Test
// connection" is the first call.
import { isDemo } from '../demoFlag.ts';
import type { Feature } from '../feature.ts';
import { config } from '../config.ts';
import { all, get, getSetting, setSetting } from '../db.ts';
import { record } from '../ledger.ts';
import { registerAdapter, saveAlias, saveConnection, getConnection, getAlias, listAliases, scrubStoredUserinfo } from './store.ts';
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
// Keys read from the environment when bootstrapModels is on.
import { ENV_KEYS } from './envKeys.ts';
import type { ProviderKind } from './types.ts';

for (const a of [demoAdapter, openaiAdapter, azureAdapter, anthropicAdapter, anthropicCompatibleAdapter, geminiAdapter, vertexAdapter, xaiAdapter, bedrockAdapter, compatibleAdapter, customHttpAdapter, cliPlanAdapter]) registerAdapter(a);

/** The environment keys already taken once (their names, never their values), so a removed connection is not brought back. */
const TAKEN = 'models.envKeys';

/** The organisation already has a connection to this provider, switched on or off. */
const setUpAlready = (kind: ProviderKind) => !!get('SELECT 1 FROM connections WHERE kind = ? AND owner IS NULL LIMIT 1', kind);
/** Someone removed this connection before (Settings → AI models writes each removal to the record). */
const removedBefore = (id: string) => !!get("SELECT 1 FROM ledger WHERE action = 'models.connection.removed' AND subject = ? LIMIT 1", id);

/** Connects the keys found in the environment. `first`: a new data folder takes every key; later starts only the `later` ones. */
function connectEnvKeys(first: boolean) {
  if (!config.bootstrapModels) return;
  const taken = new Set(getSetting<string[]>(TAKEN, []));
  const added: string[] = [];
  let changed = false;
  for (const b of ENV_KEYS) {
    if (!first && !b.later) continue;
    const key = process.env[b.env]?.trim();
    if (!key) continue;
    // A key met before, or one whose connection is already there, is left as the person has it now. So is a
    // provider someone already set up themselves (on or off), and a connection someone removed before: the record
    // keeps every removal, which covers a data folder from before keys were marked taken.
    const known = taken.has(b.env) || !!getConnection(b.id) || setUpAlready(b.kind) || removedBefore(b.id);
    if (!taken.has(b.env)) {
      taken.add(b.env);
      changed = true;
    }
    if (known) continue;
    const model = process.env[b.modelEnv]?.trim() || b.model;
    saveConnection({ id: b.id, kind: b.kind, name: b.name, apiKey: key, residency: 'global-cloud', maxClass: 'internal', enabled: true, extra: { model, source: 'env' } });
    // Falls back to the offline model so a bad key never leaves people without an answer.
    saveAlias({ id: `al_env_${b.kind}`, name: b.alias, purpose: 'agent', connectionId: b.id, model, maxClass: 'internal', isDefault: false, fallbackAliasId: DEFAULT_ALIAS });
    added.push(`${b.name} (${model})`);
  }
  if (changed) setSetting(TAKEN, [...taken]);
  if (added.length)
    record({ actor: 'system', actorType: 'system', action: 'models.bootstrapped', subject: 'models', summary: `Connected from environment keys: ${added.join(', ')}. Cloud models are limited to internal data.` });
}

/**
 * An admin made a model the organisation default themselves (Settings → AI models writes each change to the record):
 * by saving a model name as the default, or by adding a connection with its Default switch on.
 */
function defaultChosenBefore() {
  const rows = all<{ data_json: string | null }>("SELECT data_json FROM ledger WHERE action IN ('models.alias.added', 'models.alias.updated', 'models.connection.added') AND actor_type = 'user'");
  return rows.some((r) => {
    try {
      return JSON.parse(r.data_json || '{}')?.isDefault === true;
    } catch {
      return false;
    }
  });
}

/**
 * Makes the first model connected from an environment key the organisation default for chat, so "Auto" answers
 * with it rather than the offline model. Only while the default is still the built-in offline model (or there is
 * none) and no admin has ever chosen a default: an admin's choice is kept on every start. The key must still be in
 * the environment and its connection switched on. The alias keeps the offline model as its fallback and is saved
 * limited to Internal data, so Confidential and Secret work goes to the offline model unless an admin raises that.
 */
function preferEnvModel() {
  if (!config.bootstrapModels) return;
  const current = listAliases().find((a) => a.purpose === 'agent' && a.isDefault);
  if (current && getConnection(current.connectionId)?.kind !== 'demo') return;
  if (defaultChosenBefore()) return;
  for (const b of ENV_KEYS) {
    if (!process.env[b.env]?.trim()) continue;
    const alias = getAlias(`al_env_${b.kind}`);
    if (!alias || alias.owner || alias.purpose !== 'agent' || alias.connectionId !== b.id || !getConnection(b.id)?.enabled) continue;
    saveAlias({ ...alias, isDefault: true });
    const summary = `${b.name} (${alias.model}), connected from ${b.env}, is now the default model. The built-in offline model stays its fallback; Confidential and Secret data go only to a model allowed for them.`;
    record({ actor: 'system', actorType: 'system', action: 'models.default.fromEnv', subject: alias.id, summary });
    console.log(`[sullam] connected ${b.name} (${alias.model}) from ${b.env}; it is the default model`);
    return;
  }
}

function seedModels() {
  saveConnection({
    id: BUILTIN_CONNECTION,
    kind: 'demo',
    // Outside a demonstration it is named for what it is: a stand-in that only quotes sources.
    name: isDemo() ? 'Sullam Demo (offline)' : 'Built-in offline model (quotes sources only)',
    name_ar: isDemo() ? 'عرض سُلّم (دون اتصال)' : 'النموذج المدمج دون اتصال (يقتبس من المصادر فقط)',
    residency: 'on-box',
    maxClass: 'secret',
    enabled: true,
    extra: { model: 'sullam-demo' },
  });
  saveAlias({ id: DEFAULT_ALIAS, name: 'Auto', purpose: 'agent', connectionId: BUILTIN_CONNECTION, model: 'sullam-demo', maxClass: 'secret', isDefault: true });

  connectEnvKeys(true);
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
    // A data folder that already exists: a Grok or Gemini key this start is the first to see.
    connectEnvKeys(false);
    preferEnvModel();
  },
};
