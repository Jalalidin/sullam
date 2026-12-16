// What the HTTP routes and admin screens need on top of the store: browser-safe views (no keys,
// no header values), the "Test connection" probe, model listing and the composer's model list.
import { plainError } from '../errors.ts';
import { factsFor, noteListed } from './facts.ts';
import { contextProbePrompt, learnLocalModels, learnOne, localKind, probeKeptFact } from './localctx.ts';
import { classRank, config, type DataClass } from '../config.ts';
import { all, getSetting } from '../db.ts';
import { egressCheck } from '../integrations/egress.ts';
import { describeError } from './http.ts';
import { defaultModelFor, modelLabel, providerInfo, resolveBaseUrl } from './catalog.ts';
import { AUTO_EFFORT, effortSpec } from './effort.ts';
import { effectiveClass, getAdapter, getConnection, keyHint, listAliases, listConnections, listPersonalAliases, setConnectionStatus } from './store.ts';
import type { Alias, Connection, ModelInfo, StreamEvent } from './types.ts';
import { route, RouteError } from './router.ts';

export const BUILTIN_CONNECTION = 'conn_demo';
export const DEFAULT_ALIAS = 'al_auto';

export interface ModelsPolicy {
  userPicker: boolean; // people may choose a model in the composer (otherwise "Auto")
  personalKeys: boolean; // people may add their own API keys ("My AI accounts")
  // People may use their own subscription: Sign in with ChatGPT, or the provider's own tool signed in on
  // this computer (Claude Code, Codex, Grok Build). On by default only in the desktop app, where the server
  // runs on the person's own computer; SULLAM_PLAN_SIGNIN=1 turns it on for a server one person runs locally.
  // It must stay off on a shared server: the tools there would be signed in as one person and used by all.
  planSignIn: boolean;
  // Models are asked for a summary of their thinking, shown under the question while they work (router.ts,
  // showsThinking). On by default. Gemini bills all its thought tokens whether or not a summary is asked
  // for, so asking adds no charge.
  showThinking: boolean;
}
export const getModelsPolicy = (): ModelsPolicy => ({ userPicker: false, personalKeys: true, planSignIn: config.desktop || process.env.SULLAM_PLAN_SIGNIN === '1', showThinking: true, ...getSetting<Partial<ModelsPolicy>>('models_policy', {}) });

export type SafeConnection = ReturnType<typeof safeConnection>;

export function safeConnection(c: Connection & { status?: any; hasKey?: boolean }) {
  const url = resolveBaseUrl(c);
  const egress = egressCheck(url);
  return {
    id: c.id,
    kind: c.kind,
    name: c.name,
    name_ar: c.name_ar || '',
    baseUrl: c.baseUrl || '',
    resolvedUrl: url || '',
    residency: c.residency,
    maxClass: c.maxClass,
    enabled: c.enabled,
    extra: c.extra || {},
    headerNames: Object.keys(c.headers || {}),
    hasKey: !!c.hasKey,
    // A ChatGPT plan row holds a token record, not a key; its screens show the account's email instead.
    keyHint: c.hasKey && c.kind !== 'chatgpt-plan' && c.kind !== 'cli-plan' ? keyHint(c.id) : '',
    status: c.status || null,
    owner: c.owner || null,
    builtIn: c.id === BUILTIN_CONNECTION,
    adapter: !!getAdapter(c.kind),
    egress: { ok: egress.ok, reason: egress.reason },
  };
}

export function safeAlias(a: Alias, conns: Map<string, Connection>) {
  const conn = conns.get(a.connectionId);
  const f = conn ? factsFor(conn, a.model) : null;
  return {
    ...a,
    effectiveClass: conn ? effectiveClass(a, conn) : a.maxClass,
    connectionName: conn?.name || '',
    connectionName_ar: conn?.name_ar || '',
    kind: conn?.kind || null,
    residency: conn?.residency || null,
    enabled: !!conn?.enabled,
    // How much the model holds and what it costs (server/providers/facts.ts), for Settings → Models.
    facts: f && { contextWindow: f.contextWindow, maxOutput: f.maxOutput, vision: f.vision, price: f.price, billing: f.billing, known: f.known, source: f.source },
  };
}

export function connectionMap(owner: string | 'all' | null = 'all') {
  return new Map(listConnections(false, owner).map((c) => [c.id, c as Connection]));
}

/** Models the signed-in person may pick in the composer (organisation aliases plus their own). */
export function availableFor(userId: string) {
  const policy = getModelsPolicy();
  const conns = connectionMap('all');
  const usable = (a: Alias) => {
    const c = conns.get(a.connectionId);
    return !!c && c.enabled && !!getAdapter(c.kind) && egressCheck(resolveBaseUrl(c)).ok && a.purpose !== 'embed' && a.purpose !== 'transcribe';
  };
  const shape = (a: Alias, personal: boolean) => {
    const c = conns.get(a.connectionId)!;
    return {
      id: a.id,
      name: a.name,
      // Admin-typed names are shown as written; only the built-in "Auto" has an Arabic name.
      name_ar: a.name === 'Auto' ? 'تلقائي' : a.name,
      purpose: a.purpose,
      maxClass: effectiveClass(a, c),
      residency: c.residency,
      kind: c.kind,
      personal,
      isDefault: a.isDefault,
      model: a.model,
      label: modelLabel(a.model),
      connectionName: c.name,
      connectionName_ar: c.name_ar || '',
      effort: a.isDefault && c.kind === 'demo' ? AUTO_EFFORT : effortSpec(c.kind, a.model) || (a.isDefault ? AUTO_EFFORT : null),
    };
  };
  const org = listAliases()
    .filter(usable)
    .sort((x, y) => Number(y.isDefault) - Number(x.isDefault))
    .map((a) => shape(a, false));
  const mine = policy.personalKeys ? listPersonalAliases(userId).filter(usable).map((a) => shape(a, true)) : [];
  return { aliases: [...org, ...mine], picker: policy.userPicker, personal: policy.personalKeys };
}

/** Which model each data class would go to right now, for the admin "routing" view. */
export function routingPreview(purpose: Alias['purpose'] = 'agent') {
  return (['public', 'internal', 'confidential', 'secret'] as DataClass[]).map((cls) => {
    try {
      const d = route({ purpose, dataClass: cls });
      return { dataClass: cls, ok: true, aliasId: d.alias.id, aliasName: d.alias.name, connectionName: d.connection.name, connectionName_ar: d.connection.name_ar || '', kind: d.connection.kind, residency: d.connection.residency, reason: d.reason };
    } catch (e) {
      return { dataClass: cls, ok: false, reason: e instanceof RouteError ? e.message : (e as Error).message };
    }
  });
}

function firstAliasModel(connectionId: string) {
  return all<any>('SELECT model FROM aliases WHERE connection_id = ? ORDER BY is_default DESC, created_at LIMIT 1', connectionId)[0]?.model as string | undefined;
}

export interface TestResult {
  ok: boolean;
  model?: string;
  latencyMs?: number;
  firstTokenMs?: number;
  reply?: string;
  tools?: boolean | null;
  error?: string;
  usage?: { inputTokens?: number; outputTokens?: number };
  /** The long prompt kept its opening fact, or the server dropped the start. */
  context?: 'ok' | 'cut';
  /** Tokens the server keeps, from /api/show, when that call answered. */
  kept?: number;
}

async function drain(stream: AsyncIterable<StreamEvent>) {
  const t0 = performance.now();
  let text = '';
  let first: number | undefined;
  let error: string | undefined;
  let calls = 0;
  let usage: TestResult['usage'];
  for await (const ev of stream) {
    if (ev.type === 'text') {
      first ??= performance.now() - t0;
      text += ev.delta;
    } else if (ev.type === 'tool_call') calls++;
    else if (ev.type === 'usage') usage = { inputTokens: ev.inputTokens, outputTokens: ev.outputTokens };
    else if (ev.type === 'error') error = ev.message;
  }
  return { text, first, error, calls, usage, ms: Math.round(performance.now() - t0) };
}

/**
 * Probe: one short streamed reply, then one tool call. Saved connections record the result so the
 * admin screens can show "Tested 3 min ago · 412 ms · tools ok".
 */
export async function testConnection(conn: Connection, model?: string, opts: { save?: boolean; tools?: boolean } = {}): Promise<TestResult> {
  const adapter = getAdapter(conn.kind);
  const m = model || firstAliasModel(conn.id) || defaultModelFor(conn);
  const finish = (r: TestResult) => {
    if (opts.save !== false && getConnection(conn.id))
      setConnectionStatus(conn.id, {
        ok: r.ok,
        message: r.ok ? `Replied in ${r.latencyMs} ms` : r.error || 'Failed',
        latencyMs: r.latencyMs,
        model: r.model,
        tools: r.tools ?? null,
        ...(r.context ? { context: r.context } : {}),
        ...(r.kept ? { kept: r.kept } : {}),
      });
    return r;
  };
  if (!adapter) return finish({ ok: false, error: `No adapter is installed for ${conn.kind}.` });
  const egress = egressCheck(resolveBaseUrl(conn));
  if (!egress.ok) return finish({ ok: false, error: egress.reason });
  if (!m) return finish({ ok: false, error: 'Choose a model (or deployment) to test with.' });
  const label = conn.name || providerInfo(conn.kind)?.label || conn.kind;
  try {
    const a = await drain(
      adapter.chat(conn, {
        model: m,
        messages: [
          { role: 'system', content: 'This is a connection test. Answer with one word.' },
          { role: 'user', content: 'Reply with the single word: ready' },
        ],
        maxTokens: 256,
        signal: AbortSignal.timeout(45_000),
      }),
    );
    if (a.error) return finish({ ok: false, model: m, latencyMs: a.ms, error: a.error });
    let tools: boolean | null = null;
    if (opts.tools !== false) {
      const b = await drain(
        adapter.chat(conn, {
          model: m,
          messages: [{ role: 'user', content: 'Call the echo tool with the text "ping". Do not answer in words.' }],
          tools: [{ name: 'echo', description: 'Returns the text it is given.', parameters: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } }],
          maxTokens: 256,
          signal: AbortSignal.timeout(45_000),
        }),
      );
      tools = b.error ? false : b.calls > 0;
    }
    // After the short reply and the tool probe: what this server keeps, then whether a long prompt loses its start.
    // A failure here does not fail the test. The short reply already worked. Cloud accounts are not probed.
    let context: TestResult['context'];
    let kept: number | undefined;
    if (localKind(conn.kind)) {
      try {
        const learned = await learnOne(conn, m);
        if (learned) kept = learned.kept;
      } catch {
        /* /api/show is optional */
      }
      try {
        const probe = await drain(
          adapter.chat(conn, {
            model: m,
            messages: [{ role: 'user', content: contextProbePrompt() }],
            maxTokens: 32,
            signal: AbortSignal.timeout(45_000),
          }),
        );
        if (!probe.error) context = probeKeptFact(probe.text) ? 'ok' : 'cut';
      } catch {
        /* the short reply already worked */
      }
    }
    return finish({ ok: true, model: m, latencyMs: a.ms, firstTokenMs: a.first != null ? Math.round(a.first) : undefined, reply: a.text.trim().slice(0, 160), tools, usage: a.usage, context, kept });
  } catch (e) {
    return finish({ ok: false, model: m, error: describeError(e, label) });
  }
}

export async function listModelsFor(conn: Connection, save = true): Promise<{ ok: boolean; models: ModelInfo[]; error?: string }> {
  const adapter = getAdapter(conn.kind);
  if (!adapter) return { ok: false, models: [], error: `No adapter is installed for ${conn.kind}.` };
  const egress = egressCheck(resolveBaseUrl(conn));
  if (!egress.ok) return { ok: false, models: [], error: egress.reason };
  try {
    const models = await adapter.listModels(conn);
    if (save && getConnection(conn.id)) {
      setConnectionStatus(conn.id, { ok: true, message: `${models.length} models listed`, models: models.length });
      noteListed(conn.id, models);
      // Ollama's OpenAI list has no context length. /api/show on this host overwrites a larger guess with num_ctx.
      if (localKind(conn.kind)) await learnLocalModels(conn, models.map((mm) => mm.id));
    }
    return { ok: true, models };
  } catch (e) {
    return { ok: false, models: [], error: plainError(e, 'The model service did not answer as expected.', 'model list') };
  }
}

export const classAtMost = (c: DataClass, ceiling: DataClass): DataClass => (classRank(c) > classRank(ceiling) ? ceiling : c);
