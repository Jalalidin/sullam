// Settings → Tools and access, the web part.
//   GET  /api/web       how web search works here: on or off, the engines in the order they are tried
//   PUT  /api/web       change it (administrators): on or off, the fastest first or models first, the search key,
//                       and whether search words come only from what people type
//   POST /api/web/test  run one small search and say which engine answered
import { Hono } from 'hono';
import { requireUser, type AppEnv } from '../auth.ts';
import { seal } from '../config.ts';
import { record } from '../ledger.ts';
import { can } from '../policy.ts';
import { egressCheck } from '../integrations/egress.ts';
import { KEY_PROVIDERS, saveWebSettings, webSearch, webSettings, webStatus, WebSearchError, type KeyProvider, type WebSettings } from './search.ts';

export const webRouter = new Hono<AppEnv>();
webRouter.use('*', requireUser);

webRouter.get('/', (c) => {
  const u = c.get('user');
  return c.json({ ...webStatus(u), canEdit: can(u, 'admin') });
});

webRouter.put('/', async (c) => {
  const u = c.get('user');
  if (!can(u, 'admin')) return c.json({ error: 'Only an administrator can change web search.' }, 403);
  const b = (await c.req.json().catch(() => ({}))) as any;
  const cur = webSettings();
  const next: WebSettings = { ...cur };
  const changed: string[] = [];
  if (typeof b.enabled === 'boolean' && b.enabled !== cur.enabled) {
    next.enabled = b.enabled;
    changed.push(b.enabled ? 'switched web search on' : 'switched web search off');
  }
  if ((b.engine === 'auto' || b.engine === 'key' || b.engine === 'model') && b.engine !== cur.engine) {
    next.engine = b.engine === 'key' ? 'auto' : b.engine;
    if (next.engine !== cur.engine) changed.push(next.engine === 'model' ? 'put models that can search first' : 'put the fastest search first (the key)');
  }
  if (typeof b.typedOnly === 'boolean' && b.typedOnly !== !!cur.typedOnly) {
    next.typedOnly = b.typedOnly;
    changed.push(b.typedOnly ? 'took search words only from what people type' : 'let Sullam write its own search words again');
  }
  if (b.key === null && cur.key) {
    next.key = null;
    changed.push('removed the search key');
  } else if (b.key && typeof b.key === 'object') {
    const provider = String(b.key.provider || '') as KeyProvider;
    const p = KEY_PROVIDERS[provider];
    if (!p) return c.json({ error: 'Choose Brave Search, Tavily or a SearXNG server.' }, 400);
    const key = typeof b.key.key === 'string' ? b.key.key.trim() : '';
    const same = cur.key?.provider === provider;
    let baseUrl: string | null = null;
    if (p.needsUrl) {
      baseUrl = String(b.key.baseUrl || '').trim().replace(/\/+$/, '');
      if (!/^https?:\/\/[^\s]+$/i.test(baseUrl)) return c.json({ error: 'Give the server address, starting with https://' }, 400);
      const eg = egressCheck(baseUrl);
      if (!eg.ok) return c.json({ error: eg.reason }, 400);
    }
    const sealed = key ? seal(key) : same ? cur.key?.sealed || null : null;
    if (p.needsKey && !sealed) return c.json({ error: `Paste the ${p.en} key.` }, 400);
    next.key = { provider, sealed: p.needsKey ? sealed : null, baseUrl };
    changed.push(`${key ? 'set' : 'kept'} the ${p.en} ${p.needsKey ? 'key' : 'server'}`);
  }
  if (!changed.length) return c.json({ ...webStatus(u), canEdit: true });
  saveWebSettings(next);
  record({ actor: u.id, actorType: 'user', action: 'web.settings', subject: 'web_search', summary: `${u.name} ${changed.join(', ')}.`, data: { enabled: next.enabled, engine: next.engine, provider: next.key?.provider || null, typedOnly: !!next.typedOnly } });
  return c.json({ ...webStatus(u), canEdit: true });
});

webRouter.post('/test', async (c) => {
  const u = c.get('user');
  const b = (await c.req.json().catch(() => ({}))) as any;
  const query = String(b.query || 'weather forecast today').slice(0, 200);
  const t0 = Date.now();
  try {
    const r = await webSearch(u, query, { count: 3, signal: AbortSignal.timeout(170_000) });
    return c.json({ ok: r.hits.length > 0, engine: r.engine, ms: Date.now() - t0, tried: r.tried, hits: r.hits.map((h) => ({ title: h.title, url: h.url })) });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return c.json({ ok: false, ms: Date.now() - t0, error: msg, tried: e instanceof WebSearchError ? e.tried : [] });
  }
});
