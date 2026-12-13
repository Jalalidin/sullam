// Web search for the agent. The engine is the first one that works, fastest first:
//   1. a search key an administrator added: Brave Search, Tavily, or a SearXNG server (about a second);
//   2. a model this person may use that searches over its API (Gemini, OpenAI, xAI, an Anthropic key),
//      the model the chat runs on first;
//   3. the search switch of a provider's own tool installed on this computer (a Claude plan): the
//      slowest, so it runs on the plan's small model at its lightest effort.
// "Models first" (engine: 'model') keeps the search words with the AI provider already in use and puts
// the key last. A failing engine hands over to the next one. The same search within ten minutes is
// answered from memory.
//
// Only the search words (and a site, when one is given) leave the computer; the conversation does not.
import { classRank, seal, unseal, mask } from '../config.ts';
import { getSetting, setSetting } from '../db.ts';
import type { User } from '../policy.ts';
import { route } from '../providers/router.ts';
import { effectiveClass, getAdapter, getConnection, listAliases, listPersonalAliases } from '../providers/store.ts';
import { resolveBaseUrl } from '../providers/catalog.ts';
import { fetchJson, FriendlyError } from '../providers/http.ts';
import { egressCheck } from '../integrations/egress.ts';
import type { Alias, Connection } from '../providers/types.ts';
import type { WebHit, WebSearchOpts, WebSearchOut } from '../providers/websearch.ts';
import { SMALL_MODEL } from '../providers/router.ts';

export type KeyProvider = 'brave' | 'tavily' | 'searxng';

export interface WebSettings {
  enabled: boolean;
  /** auto (and key, its old name): the fastest first. model: models that can search first, the key last. */
  engine: 'auto' | 'key' | 'model';
  key?: { provider: KeyProvider; sealed?: string | null; baseUrl?: string | null } | null;
  /** Search words only from what people type: a search the model wrote waits for the person (server/web/tools.ts). */
  typedOnly?: boolean;
}

const DEFAULTS: WebSettings = { enabled: true, engine: 'auto', key: null, typedOnly: false };
export const webSettings = (): WebSettings => ({ ...DEFAULTS, ...getSetting<Partial<WebSettings>>('web_search', {}) });
export const saveWebSettings = (s: WebSettings) => setSetting('web_search', s);

export const KEY_PROVIDERS: Record<KeyProvider, { en: string; ar: string; needsKey: boolean; needsUrl: boolean }> = {
  brave: { en: 'Brave Search', ar: 'Brave Search', needsKey: true, needsUrl: false },
  tavily: { en: 'Tavily', ar: 'Tavily', needsKey: true, needsUrl: false },
  searxng: { en: 'SearXNG server', ar: 'خادم SearXNG', needsKey: false, needsUrl: true },
};

export interface Engine {
  id: string;
  kind: 'model' | 'key' | 'test';
  /** Runs through a program on this computer (a plan's own tool): several seconds a search. */
  slow?: boolean;
  label: { en: string; ar: string };
  run(query: string, o: WebSearchOpts): Promise<WebSearchOut>;
}

export class WebSearchError extends Error {
  constructor(
    message: string,
    public tried: string[] = [],
    public code: 'off' | 'none' | 'failed' | 'stopped' = 'failed',
  ) {
    super(message);
  }
}

// ---- engines from models ----------------------------------------------------------------------------
/** A search needs no depth: the account's small model runs it when it has one (Haiku beside Sonnet). */
function searchModel(alias: Alias, conn: Connection, u: User): string {
  if (SMALL_MODEL.test(alias.model)) return alias.model;
  const small = [...listPersonalAliases(u.id), ...listAliases()].find((a) => a.connectionId === conn.id && (!a.owner || a.owner === u.id) && SMALL_MODEL.test(a.model));
  return small?.model || alias.model;
}

function modelEngine(alias: Alias, conn: Connection, u: User): Engine | null {
  const ad = getAdapter(conn.kind);
  if (!ad?.search || !ad.searches?.(conn)) return null;
  const name = conn.name || alias.name;
  const model = searchModel(alias, conn, u);
  return {
    id: `model:${conn.id}`,
    kind: 'model',
    slow: conn.kind === 'cli-plan',
    label: { en: `the search built into ${name}`, ar: `البحث المدمج في ${name}` },
    run: (q, o) => ad.search!(conn, model, q, o),
  };
}

/** A model may search for this person: theirs or the organisation's, switched on, allowed out, cleared for internal data. */
function usable(alias: Alias, u: User): Connection | null {
  if (alias.owner && alias.owner !== u.id) return null;
  const conn = getConnection(alias.connectionId);
  if (!conn?.enabled || conn.kind === 'demo') return null;
  if (!egressCheck(resolveBaseUrl(conn)).ok) return null;
  if (classRank(effectiveClass(alias, conn)) < classRank('internal')) return null;
  return conn;
}

function modelEngines(u: User, prefer?: { alias: Alias; connection: Connection } | null): Engine[] {
  const out: Engine[] = [];
  const seen = new Set<string>();
  const add = (alias: Alias | undefined, conn: Connection | null | undefined) => {
    if (!alias || !conn || seen.has(conn.id)) return;
    seen.add(conn.id);
    const e = modelEngine(alias, conn, u);
    if (e) out.push(e);
  };
  // The model the chat runs on first, so the search words go to the provider already in use.
  if (prefer) add(prefer.alias, usable(prefer.alias, u));
  try {
    const d = route({ purpose: 'agent', dataClass: 'internal', userId: u.id });
    add(d.alias, d.connection.kind === 'demo' ? null : d.connection);
  } catch {
    /* no routed model: look at the rest */
  }
  for (const a of [...listPersonalAliases(u.id), ...listAliases()]) if (a.purpose !== 'embed' && a.purpose !== 'transcribe') add(a, usable(a, u));
  return out;
}

// ---- engines from a search key ----------------------------------------------------------------------
const strip = (s: unknown) =>
  typeof s === 'string'
    ? s
        .replace(/<[^>]+>/g, '')
        .replace(/&(amp|lt|gt|quot|#39);/g, (_, x) => ({ amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" })[x as 'amp'] || '')
        .replace(/\s+/g, ' ')
        .trim()
    : '';
const hit = (title: unknown, url: unknown, snippet: unknown, age: unknown): WebHit | null => {
  const u = typeof url === 'string' ? url : '';
  if (!/^https?:\/\//i.test(u)) return null;
  const s = strip(snippet);
  const a = strip(age);
  return { title: strip(title) || new URL(u).hostname, url: u, ...(s ? { snippet: s.slice(0, 400) } : {}), ...(a ? { age: a.slice(0, 40) } : {}) };
};
const only = <T>(xs: (T | null)[]) => xs.filter((x): x is T => !!x);

const BRAVE_FRESH = { day: 'pd', week: 'pw', month: 'pm', year: 'py' } as const;
async function brave(key: string, q: string, o: WebSearchOpts): Promise<WebSearchOut> {
  const query = o.site ? `${q} site:${o.site}` : q;
  const url = `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=${o.count}${o.recency ? `&freshness=${BRAVE_FRESH[o.recency]}` : ''}`;
  const j = await fetchJson<any>(url, { headers: { 'X-Subscription-Token': key }, label: 'Brave Search', signal: o.signal, timeoutMs: 20_000 });
  return { hits: only<WebHit>((j?.web?.results || []).map((r: any) => hit(r?.title, r?.url, r?.description, r?.age || r?.page_age))).slice(0, o.count) };
}

async function tavily(key: string, q: string, o: WebSearchOpts): Promise<WebSearchOut> {
  const j = await fetchJson<any>('https://api.tavily.com/search', {
    headers: { authorization: `Bearer ${key}` },
    body: { query: q, max_results: o.count, include_answer: 'basic', include_published_date: true, ...(o.site ? { include_domains: [o.site] } : {}), ...(o.recency ? { time_range: o.recency } : {}) },
    label: 'Tavily',
    signal: o.signal,
    timeoutMs: 30_000,
  });
  const summary = strip(j?.answer);
  return { hits: only<WebHit>((j?.results || []).map((r: any) => hit(r?.title, r?.url, r?.content, r?.published_date))).slice(0, o.count), ...(summary ? { summary } : {}) };
}

async function searxng(base: string, q: string, o: WebSearchOpts): Promise<WebSearchOut> {
  const query = o.site ? `${q} site:${o.site}` : q;
  const url = `${base.replace(/\/+$/, '')}/search?q=${encodeURIComponent(query)}&format=json${o.recency ? `&time_range=${o.recency}` : ''}`;
  const j = await fetchJson<any>(url, { label: 'SearXNG', signal: o.signal, timeoutMs: 20_000 });
  return { hits: only<WebHit>((j?.results || []).map((r: any) => hit(r?.title, r?.url, r?.content, r?.publishedDate))).slice(0, o.count) };
}

function keyEngine(s: WebSettings): Engine | null {
  const k = s.key;
  if (!k?.provider || !KEY_PROVIDERS[k.provider]) return null;
  const p = KEY_PROVIDERS[k.provider];
  const label = { en: `the ${p.en} key`, ar: `مفتاح ${p.ar}` };
  if (k.provider === 'searxng') {
    if (!k.baseUrl) return null;
    return { id: 'key:searxng', kind: 'key', label: { en: 'your SearXNG server', ar: 'خادم SearXNG الخاص بك' }, run: (q, o) => searxng(k.baseUrl!, q, o) };
  }
  const key = unseal(k.sealed);
  if (!key) return null;
  return { id: `key:${k.provider}`, kind: 'key', label, run: (q, o) => (k.provider === 'brave' ? brave(key, q, o) : tavily(key, q, o)) };
}

// ---- choosing and running -----------------------------------------------------------------------------
let testEngine: Engine | null = null;
/** For check scripts: an engine that answers without going out. */
export function setTestEngine(e: Engine | null) {
  testEngine = e;
}

/** Fastest first (a key, then models that search over an API, then a plan's own tool), or models first. */
export function ordered(s: WebSettings, key: Engine | null, models: Engine[]): Engine[] {
  if (s.engine === 'model') return [...models, ...(key ? [key] : [])];
  return [...(key ? [key] : []), ...models.filter((e) => !e.slow), ...models.filter((e) => e.slow)];
}

export function enginesFor(u: User, prefer?: { alias: Alias; connection: Connection } | null): Engine[] {
  const s = webSettings();
  if (!s.enabled) return [];
  const list = ordered(s, keyEngine(s), modelEngines(u, prefer));
  return testEngine ? [testEngine, ...list] : list;
}

/** A search that takes about a second is set up (a key, or a model that searches over its API). */
export const fastSearch = (u: User) => enginesFor(u).some((e) => !e.slow);

// The same search within ten minutes is answered from memory (results are public pages; kept per person).
const CACHE_MS = 10 * 60_000;
const cache = new Map<string, { at: number; r: SearchResult }>();
const cacheKey = (u: User, q: string, o: WebSearchOpts) => [u.id, q.toLowerCase().replace(/\s+/g, ' ').trim(), o.site || '', o.count, o.recency || ''].join('|');
export const clearSearchCache = () => cache.clear();

export interface SearchResult extends WebSearchOut {
  engine: Engine['label'];
  /** Engines that failed before this one, with the reason. */
  tried: string[];
  /** Answered from the search made a few minutes ago. */
  cached?: boolean;
  /** The engine was a plan's own tool: several seconds already spent, and extracts written by its model. */
  slow?: boolean;
}

export async function webSearch(u: User, query: string, o: WebSearchOpts, prefer?: { alias: Alias; connection: Connection } | null): Promise<SearchResult> {
  const s = webSettings();
  if (!s.enabled) throw new WebSearchError('Web search is switched off on this installation (Settings → Tools and access).', [], 'off');
  const ck = cacheKey(u, query, o);
  const was = cache.get(ck);
  if (was && Date.now() - was.at < CACHE_MS) return { ...was.r, cached: true };
  const r = await searchNow(u, s, query, o, prefer);
  if (r.hits.length) {
    cache.set(ck, { at: Date.now(), r });
    if (cache.size > 200) cache.delete(cache.keys().next().value!);
  }
  return r;
}

async function searchNow(u: User, s: WebSettings, query: string, o: WebSearchOpts, prefer?: { alias: Alias; connection: Connection } | null): Promise<SearchResult> {
  const engines = enginesFor(u, prefer);
  if (!engines.length)
    throw new WebSearchError('No way to search the web is set up yet. Connect a model that can search (Settings → Models), or add a search key under Settings → Tools and access.', [], 'none');
  const tried: string[] = [];
  for (const e of engines) {
    if (o.signal?.aborted) throw new WebSearchError('Stopped.', tried, 'stopped');
    try {
      const out = await e.run(query, o);
      if (!out.hits.length && !out.summary) {
        tried.push(`${e.label.en}: no results`);
        continue;
      }
      return { ...out, engine: e.label, tried, ...(e.slow ? { slow: true } : {}) };
    } catch (err) {
      if (o.signal?.aborted) throw new WebSearchError('Stopped.', tried, 'stopped');
      tried.push(`${e.label.en}: ${err instanceof FriendlyError || err instanceof Error ? err.message.slice(0, 200) : 'failed'}`);
    }
  }
  if (tried.every((t) => t.endsWith(': no results'))) return { hits: [], engine: engines[0].label, tried };
  throw new WebSearchError(`The web search did not work. ${tried.join('; ')}`, tried);
}

/** What the settings page shows. The key itself never leaves the server. */
export function webStatus(u: User) {
  const s = webSettings();
  const order = !s.enabled ? [] : ordered(s, keyEngine(s), modelEngines(u));
  return {
    enabled: s.enabled,
    engine: s.engine,
    typedOnly: !!s.typedOnly,
    engines: order.map((e) => ({ id: e.id, kind: e.kind, label: e.label })),
    key: s.key ? { provider: s.key.provider, hint: s.key.sealed ? mask(unseal(s.key.sealed)) : '', baseUrl: s.key.baseUrl || null } : null,
    providers: Object.entries(KEY_PROVIDERS).map(([id, p]) => ({ id, label: { en: p.en, ar: p.ar }, needsKey: p.needsKey, needsUrl: p.needsUrl })),
  };
}
