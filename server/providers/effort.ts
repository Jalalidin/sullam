// The thinking levels each provider really offers for a model, and how a requested level fits them.
// The composer shows these levels with the provider's own words (Claude "Effort", ChatGPT "Thinking",
// Gemini "Thinking level", Grok "Reasoning"); the router clamps whatever arrives to what the model accepts.
// Sources: Anthropic output_config.effort, OpenAI reasoning.effort, xAI reasoning_effort, Gemini thinking_level.
import type { ProviderKind } from './types.ts';

export type Effort = 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';
/** Every level, lightest first. Clamping walks this order. */
export const EFFORTS: Effort[] = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
export const isEffort = (v: unknown): v is Effort => typeof v === 'string' && (EFFORTS as string[]).includes(v);

export type EffortFamily = 'anthropic' | 'openai' | 'xai' | 'gemini' | 'generic';
export interface EffortSpec {
  family: EffortFamily;
  levels: Effort[];
  default: Effort;
}

/** "Auto" lets Sullam pick the model per request, so it offers only the levels every provider shares. */
export const AUTO_EFFORT: EffortSpec = { family: 'generic', levels: ['low', 'medium', 'high'], default: 'medium' };

const num = (s: string | undefined) => (s ? Number(s.replace('-', '.')) : 0);

/** null when the model has no thinking control (most local and gateway models). */
export function effortSpec(kind: ProviderKind | null | undefined, model: string | null | undefined): EffortSpec | null {
  const m = (model || '').toLowerCase().replace(/^.*\//, '');
  if (!kind || !m) return null;
  // A plan reached through its provider's tool: the model name says whose levels apply.
  if (kind === 'cli-plan') kind = m.startsWith('claude') ? 'anthropic' : m.startsWith('gpt') ? 'openai' : m.startsWith('grok') ? 'xai' : m.startsWith('gemini') ? 'gemini' : null;
  if (!kind) return null;
  // Claude on Google Cloud takes Claude's levels.
  if (kind === 'vertex' && m.startsWith('claude')) kind = 'anthropic';
  if (kind === 'anthropic' || kind === 'anthropic-compatible' || kind === 'bedrock') {
    const c = m.match(/claude-(opus|sonnet|haiku|fable)-(\d+(?:[-.]\d+)?)/);
    if (!c) return null;
    // Opus 4.5 introduced effort; the 5 family added Extra high and Max on every model.
    if (num(c[2]) < 5) return c[1] === 'opus' && num(c[2]) >= 4.5 ? { family: 'anthropic', levels: ['low', 'medium', 'high'], default: 'high' } : null;
    // Opus and Haiku default to medium, Sonnet and Fable to high (Anthropic's model defaults).
    return { family: 'anthropic', levels: ['low', 'medium', 'high', 'xhigh', 'max'], default: c[1] === 'opus' || c[1] === 'haiku' ? 'medium' : 'high' };
  }
  if (kind === 'openai' || kind === 'azure-openai' || kind === 'chatgpt-plan') {
    const g = m.match(/^gpt-(\d+(?:\.\d+)?)(?:-(\w+))?/);
    if (g && num(g[1]) >= 6) {
      // GPT-6.1 Sol and GPT-6 Astra always reason; the others can answer instantly.
      const always = (num(g[1]) >= 6.1 && g[2] === 'sol') || g[2] === 'astra' || g[2] === 'pro';
      return { family: 'openai', levels: always ? ['low', 'medium', 'high', 'xhigh', 'max'] : ['none', 'low', 'medium', 'high', 'xhigh', 'max'], default: 'medium' };
    }
    if (g && num(g[1]) >= 5.2) return { family: 'openai', levels: ['none', 'low', 'medium', 'high', 'xhigh'], default: 'medium' };
    if ((g && num(g[1]) >= 5) || /^o\d/.test(m)) return { family: 'openai', levels: ['low', 'medium', 'high'], default: 'medium' };
    return null;
  }
  if (kind === 'xai') {
    const x = m.match(/^grok-(\d+(?:\.\d+)?)/);
    if (!x || m.includes('multi-agent')) return null;
    const v = num(x[1]);
    if (v >= 4.6) return { family: 'xai', levels: ['low', 'medium', 'high', 'xhigh'], default: 'high' };
    if (v >= 4.5) return { family: 'xai', levels: ['low', 'medium', 'high'], default: 'high' };
    if (v >= 4.3) return { family: 'xai', levels: ['none', 'low', 'medium', 'high'], default: 'low' };
    return null;
  }
  if (kind === 'gemini' || kind === 'vertex') {
    const g = m.match(/^gemini-(\d+(?:\.\d+)?)-(pro|flash-lite|flash)/);
    if (!g || num(g[1]) < 3) return null;
    if (g[2] === 'pro') return { family: 'gemini', levels: ['low', 'medium', 'high'], default: 'high' };
    if (g[2] === 'flash-lite') return { family: 'gemini', levels: ['minimal', 'low', 'medium', 'high'], default: 'minimal' };
    return { family: 'gemini', levels: ['minimal', 'low', 'medium', 'high'], default: num(g[1]) >= 3.5 ? 'medium' : 'high' };
  }
  return null;
}

/** The nearest level the model accepts, or undefined when it has no thinking control. */
export function fitEffort(kind: ProviderKind | null | undefined, model: string | null | undefined, want: Effort | undefined): Effort | undefined {
  if (!want) return undefined;
  const spec = effortSpec(kind, model);
  if (!spec) return undefined;
  if (spec.levels.includes(want)) return want;
  const at = EFFORTS.indexOf(want);
  let best = spec.levels[0];
  for (const l of spec.levels) if (Math.abs(EFFORTS.indexOf(l) - at) < Math.abs(EFFORTS.indexOf(best) - at)) best = l;
  return best;
}
