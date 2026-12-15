// Whose API key this is, from how it starts. One person setting up their own assistant pastes a key
// into one field; this names the provider, the address and the model the new connection starts on.
// Kept apart from catalog.ts, with nothing else in it, so the browser can use it as well (catalog.ts
// reaches the network code). scripts/provider-check.mts keeps each model in step with the catalog's.
import type { ProviderKind } from './types.ts';

export interface KeyProvider {
  id: 'anthropic' | 'openrouter' | 'xai' | 'gemini' | 'groq' | 'openai';
  /** The provider's own name, as the catalog writes it. */
  label: string;
  kind: ProviderKind;
  prefix: string;
  /** Only for a provider reached as an OpenAI-compatible server. */
  baseUrl?: string;
  /** The model a new connection starts on: the catalog's first suggestion (Groq is not in the catalog). */
  model: string;
  icon: string;
}

/** Longer prefixes first: an Anthropic or OpenRouter key also starts with "sk-". */
export const KEY_PROVIDERS: KeyProvider[] = [
  { id: 'anthropic', label: 'Anthropic', kind: 'anthropic', prefix: 'sk-ant-', model: 'claude-sonnet-5-5', icon: 'asterisk' },
  { id: 'openrouter', label: 'OpenRouter', kind: 'openai-compatible', prefix: 'sk-or-', baseUrl: 'https://openrouter.ai/api/v1', model: 'anthropic/claude-sonnet-5-5', icon: 'route' },
  { id: 'xai', label: 'xAI Grok', kind: 'xai', prefix: 'xai-', model: 'grok-4.7', icon: 'zap' },
  { id: 'gemini', label: 'Google Gemini', kind: 'gemini', prefix: 'AIza', model: 'gemini-3.8-flash', icon: 'gem' },
  { id: 'groq', label: 'Groq', kind: 'openai-compatible', prefix: 'gsk_', baseUrl: 'https://api.groq.com/openai/v1', model: 'openai/gpt-oss-120b', icon: 'gauge' },
  { id: 'openai', label: 'OpenAI', kind: 'openai', prefix: 'sk-', model: 'gpt-6.1-sol', icon: 'sparkles' },
];

/** The provider a pasted key belongs to, or null when its start is not one we know or nothing follows it. */
export function providerForKey(key: string): KeyProvider | null {
  const k = key.trim();
  const p = KEY_PROVIDERS.find((x) => k.startsWith(x.prefix));
  return p && k.length > p.prefix.length ? p : null;
}
