// The provider keys Sullam connects from the environment when bootstrapModels is on (index.ts). Kept
// apart, with nothing else in it, so the check scripts can start every check without them: a real key in
// the shell would add a cloud model that changes what a check tests, and spend the owner's money.
import type { ProviderKind } from './types.ts';

/** All of them are taken on a new data folder's first start. `later`: also on any later start that first sees the key (the two that carry a voice call). */
export const ENV_KEYS: { env: string; kind: ProviderKind; id: string; name: string; alias: string; model: string; modelEnv: string; later?: boolean }[] = [
  { env: 'ANTHROPIC_API_KEY', kind: 'anthropic', id: 'conn_env_anthropic', name: 'Anthropic', alias: 'Claude', model: 'claude-sonnet-5-5', modelEnv: 'ANTHROPIC_MODEL' },
  { env: 'OPENAI_API_KEY', kind: 'openai', id: 'conn_env_openai', name: 'OpenAI', alias: 'GPT', model: 'gpt-6.1-sol', modelEnv: 'OPENAI_MODEL' },
  { env: 'XAI_API_KEY', kind: 'xai', id: 'conn_env_xai', name: 'xAI', alias: 'Grok', model: 'grok-4.7', modelEnv: 'XAI_MODEL', later: true },
  { env: 'GEMINI_API_KEY', kind: 'gemini', id: 'conn_env_gemini', name: 'Google Gemini', alias: 'Gemini', model: 'gemini-3.8-flash', modelEnv: 'GEMINI_MODEL', later: true },
];
