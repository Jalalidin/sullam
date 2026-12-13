// The model router. Picks a model alias for a purpose and a data class, and refuses to send
// data to a model whose residency or approval level is too low. Fallback never loosens residency.
// A person's own alias ("My AI accounts") is used when that person picked it, and also when the
// organisation has set up no real model at all: then "Auto" is that person's own account rather than
// the offline sample. An organisation with a real model never has work moved to a personal account.
import { classRank, type DataClass } from '../config.ts';
import { getSetting } from '../db.ts';
import { listAliases, listPersonalAliases, listConnections, getAlias, getConnection, getAdapter, effectiveClass } from './store.ts';
import { resolveBaseUrl, CLASS_INFO, RESIDENCY_INFO } from './catalog.ts';
import { egressCheck } from '../integrations/egress.ts';
import { effortSpec, fitEffort, type Effort } from './effort.ts';
import { notePlanLimit, recordUse } from '../usage/store.ts';
import { costMicro, factsFor } from './facts.ts';
import type { Alias, ChatRequest, RouteDecision, StreamEvent, ToolCall } from './types.ts';

export class RouteError extends Error {
  code = 'NO_COMPLIANT_MODEL';
  /** Where each model passed over for the class runs (its residency), for a record that names no model. */
  refused: string[] = [];
}

const PURPOSE_FALLBACK: Record<Alias['purpose'], Alias['purpose'][]> = {
  agent: ['agent', 'chat'],
  chat: ['chat', 'agent'],
  draft: ['draft', 'agent', 'chat'],
  vision: ['vision', 'agent'],
  grader: ['grader', 'agent', 'chat'],
  embed: ['embed'],
  // Chat models cannot listen: speech goes only to a model an admin set up for it.
  transcribe: ['transcribe'],
};

export function route(opts: { aliasId?: string | null; purpose: Alias['purpose']; dataClass: DataClass; userId?: string | null }): RouteDecision {
  const tried: string[] = [];
  const refused: string[] = [];
  const consider = (a: Alias | undefined, why: string, whyAr: string): RouteDecision | null => {
    const seen = new Set<string>();
    while (a && !seen.has(a.id)) {
      seen.add(a.id);
      if (a.owner && a.owner !== opts.userId) {
        tried.push(`${a.name} (someone else's account)`);
        a = undefined;
        break;
      }
      const conn = getConnection(a.connectionId);
      const egress = conn ? egressCheck(resolveBaseUrl(conn)) : null;
      if (conn?.enabled && getAdapter(conn.kind) && egress?.ok) {
        const eff = effectiveClass(a, conn);
        if (classRank(eff) >= classRank(opts.dataClass)) {
          const reason =
            classRank(opts.dataClass) >= classRank('confidential')
              ? `${cap(opts.dataClass)} data in context → ${a.name} (${conn.residency.replace(/-/g, ' ')})`
              : `${a.owner ? 'Your own account' : why} → ${a.name}`;
          const reasonAr =
            classRank(opts.dataClass) >= classRank('confidential')
              ? `بيانات ${CLASS_INFO[opts.dataClass]?.label.ar || opts.dataClass} في السياق ← ${a.name} (${RESIDENCY_INFO[conn.residency]?.label.ar || conn.residency})`
              : `${a.owner ? 'حسابك الخاص' : whyAr} ← ${a.name}`;
          return { alias: a, connection: conn, model: a.model, reason, reasonAr };
        }
        tried.push(`${a.name} (allowed up to ${eff})`);
        if (!refused.includes(conn.residency)) refused.push(conn.residency);
      } else tried.push(`${a.name} (${conn && !egress?.ok ? 'blocked by the egress rule' : conn && !conn.enabled ? 'turned off' : 'unavailable'})`);
      a = a.fallbackAliasId ? getAlias(a.fallbackAliasId) : undefined;
    }
    return null;
  };

  if (opts.aliasId) {
    const picked = consider(getAlias(opts.aliasId), 'Chosen model', 'النموذج المختار');
    if (picked) return picked;
  }
  const aliases = listAliases();
  let org: RouteDecision | null = null;
  for (const p of PURPOSE_FALLBACK[opts.purpose]) {
    const forPurpose = aliases.filter((a) => a.purpose === p).sort((x, y) => Number(y.isDefault) - Number(x.isDefault));
    for (const a of forPurpose) {
      org = consider(a, a.isDefault ? 'Default model' : 'Next approved model', a.isDefault ? 'النموذج الافتراضي' : 'النموذج المعتمد التالي');
      if (org) break;
    }
    if (org) break;
  }
  if (org && org.connection.kind !== 'demo') return org;
  if (opts.userId && ownModelsStandIn()) {
    const mine = listPersonalAliases(opts.userId);
    for (const p of PURPOSE_FALLBACK[opts.purpose])
      for (const a of mine.filter((x) => x.purpose === p)) {
        const d = consider(a, 'Your own account', 'حسابك الخاص');
        if (d) return d;
      }
  }
  if (org) return org;
  const e = new RouteError(
    `No model is approved for ${opts.dataClass} data. Tried: ${tried.join(', ') || 'none configured'}. An admin can add an on-box or in-country model under Settings → Models.`,
  );
  e.refused = refused;
  throw e;
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** True when people may use their own accounts and the organisation itself has no real model switched on. */
function ownModelsStandIn(): boolean {
  if (getSetting<{ personalKeys?: boolean }>('models_policy', {}).personalKeys === false) return false;
  return !listConnections(false, null).some((c) => c.enabled && c.kind !== 'demo');
}

/**
 * Whether the routed model can look at images. An administrator can say so on the connection
 * (extra.vision true or false) or by giving the alias the vision purpose; then the model's facts decide
 * (server/providers/facts.ts); for a model they do not know, its name.
 */
export function seesImages(d: RouteDecision): boolean {
  // On an AI plan, only a tool that takes pictures with a message passes them on: Claude Code (stage 7F).
  // Plans added before then were marked text only; the tool decides, not that mark.
  if (d.connection.kind === 'cli-plan') return d.connection.extra?.tool === 'claude';
  const flag = d.connection.extra?.vision;
  if (flag === true || flag === false) return flag;
  if (d.alias.purpose === 'vision') return true;
  if (d.connection.kind === 'demo') return false;
  const f = factsFor(d.connection, d.model);
  if (f.known && f.source !== 'provider') return f.vision;
  const m = d.model.toLowerCase();
  switch (d.connection.kind) {
    case 'anthropic':
    case 'gemini':
    case 'vertex':
      return true;
    case 'openai':
    case 'azure-openai':
    case 'xai':
    case 'bedrock':
      return /gpt-4o|gpt-4\.1|gpt-5|chatgpt|\bo[34]\b|o[34]-|grok-4|grok.*vision|vision|claude|nova-(lite|pro)|llama-?4|pixtral/.test(m);
    default:
      return /vision|[-_]vl\b|vl[-_:]|llava|gemma-?3|pixtral|llama-?4|qwen.*vl|minicpm-v|internvl|molmo|claude|gemini|gpt-4o|gpt-5|grok-4/.test(m);
  }
}

/**
 * Whether models may be asked to show a summary of their thinking as they go (Settings → Models, on unless the
 * administrator switched it off). A caller asks (thinkingSummary) only where someone sees it: the chat turn.
 */
export const showsThinking = () => getSetting<{ showThinking?: boolean }>('models_policy', {}).showThinking !== false;

export function chatStream(d: RouteDecision, req: Omit<ChatRequest, 'model'>): AsyncIterable<StreamEvent> {
  const adapter = getAdapter(d.connection.kind);
  if (!adapter) throw new RouteError(`No adapter for ${d.connection.kind}`);
  const { use, ...rest } = req;
  return counted(adapter.chat(d.connection, { ...rest, model: d.model, effort: fitEffort(d.connection.kind, d.model, req.effort), thinkingSummary: !!req.thinkingSummary && showsThinking() }), d, use ?? null, req);
}

/**
 * Every request to a model is counted once, when it ends (also when it fails or is stopped: it was asked).
 * The tokens are the provider's own figures; when it gives none, they are estimated from the text.
 */
async function* counted(inner: AsyncIterable<StreamEvent>, d: RouteDecision, use: ChatRequest['use'] | null, req: Omit<ChatRequest, 'model'>): AsyncGenerator<StreamEvent> {
  let usage: Extract<StreamEvent, { type: 'usage' }> | null = null;
  let out = 0;
  try {
    for await (const ev of inner) {
      if (ev.type === 'usage') usage = ev;
      else if (ev.type === 'text' || ev.type === 'reasoning') out += ev.delta.length;
      else if (ev.type === 'error' && /usage limit|rate.?limit|quota|limit reached/i.test(ev.message) && d.connection.kind === 'cli-plan') notePlanLimit(d.connection.id, ev.message);
      yield ev;
    }
  } finally {
    try {
      // Priced when it is made, at the price known then: a later price change never rewrites history.
      const record = (model: string, t: { in: number; out: number; cached: number; cacheWrite: number }) => {
        const f = factsFor(d.connection, model);
        const cost = costMicro(f, t);
        recordUse(use ?? { userId: null, source: 'own', what: 'other' }, d.connection.id, model, { ...t, cost, unpriced: f.billing === 'metered' && cost == null });
      };
      // Another model answered after the one asked declined (Claude's refusal fallback): each billed attempt
      // is counted against the model that ran it, so the count says where the work went (none, when no
      // attempt was billed).
      if (usage?.parts) for (const p of usage.parts) record(p.model, { in: p.inputTokens, out: p.outputTokens, cached: p.cachedInputTokens, cacheWrite: p.cacheWriteTokens });
      else record(usage?.model || d.model, { in: usage?.inputTokens ?? Math.round(JSON.stringify(req.messages).length / 4), out: usage?.outputTokens ?? Math.round(out / 4), cached: usage?.cachedInputTokens || 0, cacheWrite: usage?.cacheWriteTokens || 0 });
    } catch (e) {
      console.warn('[models] usage', (e as Error).message);
    }
  }
}

export type StopReason = Extract<StreamEvent, { type: 'done' }>['stopReason'];

/**
 * Non-streaming helper: runs a completion and returns the text, any tool calls and why the reply ended.
 * A stopReason of 'length' means the reply was cut off at the output limit: the text is not a whole answer.
 */
export async function complete(d: RouteDecision, req: Omit<ChatRequest, 'model'>) {
  let text = '';
  const toolCalls: ToolCall[] = [];
  let usage: { inputTokens?: number; outputTokens?: number } = {};
  let stopReason: StopReason | null = null;
  for await (const ev of chatStream(d, req)) {
    if (ev.type === 'text') text += ev.delta;
    else if (ev.type === 'tool_call') toolCalls.push(ev.call);
    else if (ev.type === 'usage') usage = ev;
    else if (ev.type === 'done') stopReason = ev.stopReason;
    else if (ev.type === 'error') throw new Error(ev.message);
  }
  return { text, toolCalls, usage, stopReason };
}

/** The room a model that thinks is given for a short answer: its thinking is counted in the same limit. */
export const THINKING_ROOM = 8000;
/**
 * The output limit for a short answer (a verdict, a title) on the routed model. Every vendor counts thinking
 * against the output limit, so a model that thinks gets at least THINKING_ROOM, or all it can write when that
 * is less; a model that does not think keeps the limit asked for.
 */
export function roomFor(d: Pick<RouteDecision, 'connection' | 'model'>, want: number): number {
  const f = factsFor(d.connection, d.model);
  if (!f.reasoning && !effortSpec(d.connection.kind, d.model)) return want;
  return Math.max(want, Math.min(THINKING_ROOM, f.maxOutput));
}

/**
 * Route + complete in one call, for features that just need text (titles, manifests, lessons). With
 * roomToThink, a model that thinks gets room for its thinking as well as the answer (roomFor).
 */
export async function ask(opts: { purpose: Alias['purpose']; dataClass?: DataClass; aliasId?: string | null; userId?: string | null; system?: string; prompt: string; maxTokens?: number; roomToThink?: boolean; effort?: Effort; use?: { source: 'you' | 'own'; what: string } }) {
  const d = route({ aliasId: opts.aliasId, purpose: opts.purpose, dataClass: opts.dataClass || 'internal', userId: opts.userId });
  const messages = [...(opts.system ? [{ role: 'system' as const, content: opts.system }] : []), { role: 'user' as const, content: opts.prompt }];
  const want = opts.maxTokens || 1500;
  const r = await complete(d, { messages, maxTokens: opts.roomToThink ? roomFor(d, want) : want, effort: opts.effort, use: { userId: opts.userId ?? null, source: opts.use?.source ?? 'you', what: opts.use?.what ?? opts.purpose } });
  return { ...r, decision: d };
}

/** Model names that say "the small, quick one" (Haiku, mini, Flash, …). */
export const SMALL_MODEL = /haiku|mini|flash|fast|lite|nano|small/i;

/**
 * The small model of the same account, for short jobs that need no depth (a title, a summary, a quick
 * answer): Haiku beside Sonnet on a Claude plan. Null when the routed model is already small or the
 * account offers none.
 */
export function smallerOf(d: RouteDecision, userId?: string | null): Alias | null {
  if (SMALL_MODEL.test(d.model)) return null;
  const pool = [...listAliases(), ...(userId ? listPersonalAliases(userId) : [])].filter((a) => a.connectionId === d.connection.id && a.id !== d.alias.id && (!a.owner || a.owner === userId));
  const named = pool.find((a) => SMALL_MODEL.test(`${a.model} ${a.name}`));
  if (named) return named;
  // No name says "small": the cheapest model of the same account that costs under 40% of this one.
  const mine = factsFor(d.connection, d.model).price;
  if (!mine) return null;
  return (
    pool
      .map((a) => ({ a, p: factsFor(d.connection, a.model).price }))
      .filter((x) => x.p && x.p.out < mine.out * 0.4)
      .sort((x, y) => x.p!.out - y.p!.out)[0]?.a || null
  );
}
