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

/**
 * A Claude model's line and version from its id, however a vendor spells it ("anthropic.claude-opus-4-8",
 * "claude-sonnet-4-6@default"). A date after the version is not part of it: "claude-sonnet-4-20250514" is 4.
 */
function claudeOf(model: string | null | undefined): { line: string; v: number } | null {
  const c = (model || '').toLowerCase().match(/claude-(opus|sonnet|haiku|fable)-(\d+(?:[-.]\d{1,2})?)(?!\d)/);
  return c ? { line: c[1], v: num(c[2]) } : null;
}

export type ClaudeThinking = 'default' | 'ask' | 'off';
/**
 * How a Claude model comes to think. 'default': it thinks when the request says nothing (the 5 family).
 * 'ask': only when the request sets thinking {type: 'adaptive'} (Opus 4.6, 4.7, 4.8 and Sonnet 4.6).
 * 'off': never here, since Sullam sends no thinking budget (Opus 4.5 and older, Sonnet 4.5, Haiku 4.5).
 * null when the id is not one Sullam can read as Claude's.
 * Source: Anthropic, "Thinking", behaviour with the thinking field left out.
 */
export function claudeThinking(model: string | null | undefined): ClaudeThinking | null {
  const c = claudeOf(model);
  if (!c) return null;
  if (c.v >= 5) return 'default';
  if ((c.line === 'opus' || c.line === 'sonnet') && c.v >= 4.6) return 'ask';
  return 'off';
}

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
    const c = claudeOf(m);
    if (!c) return null;
    if (c.v < 5) {
      // Opus 4.5 introduced effort (low to high); Opus 4.6 and Sonnet 4.6 added Max, and Opus 4.7 Extra high.
      // All default to high.
      if (c.line === 'opus' && c.v >= 4.7) return { family: 'anthropic', levels: ['low', 'medium', 'high', 'xhigh', 'max'], default: 'high' };
      if ((c.line === 'opus' || c.line === 'sonnet') && c.v >= 4.6) return { family: 'anthropic', levels: ['low', 'medium', 'high', 'max'], default: 'high' };
      return c.line === 'opus' && c.v >= 4.5 ? { family: 'anthropic', levels: ['low', 'medium', 'high'], default: 'high' } : null;
    }
    // Opus and Haiku default to medium, Sonnet and Fable to high (Anthropic's model defaults).
    return { family: 'anthropic', levels: ['low', 'medium', 'high', 'xhigh', 'max'], default: c.line === 'opus' || c.line === 'haiku' ? 'medium' : 'high' };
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
