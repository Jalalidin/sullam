// The HTTP app. Each feature area exports register(app) and owns its own /api/<area> routes.
import { Hono, type MiddlewareHandler } from 'hono';
import { compress } from 'hono/compress';
import { getCookie, setCookie } from 'hono/cookie';
import { streamSSE } from 'hono/streaming';
import { bodyLimit } from 'hono/body-limit';
import { actStatus, loadUser, requireUser, destroySession, getUserById, onSessionsEnded, sameOriginWrites, stillFor, type AppEnv } from './auth.ts';
import { newPasswordFirst, registerSignIn, signInInfo, signInWays, workspaceKind } from './signin.ts';
import { examples } from './workspace.ts';
import { subscribe, topicAllowed, topicView, registerTopicGuard, registerTopicView } from './events.ts';
import { config, APP_VERSION } from './config.ts';
import { all as allRows, get, getSetting, setSetting, uid } from './db.ts';
import { countLedger, dayStart, exportLedger, fullCheck, listLedger, verifyChain, record, type LedgerFilter } from './ledger.ts';
import { entryFor } from './ledger-view.ts';
import { can, canSee, ROLE_INFO, RUNG_LABEL } from './policy.ts';
import { searchKinds, type SearchKind } from './search.ts';
import { listNotifications, unreadCount, markRead } from './notify.ts';
import { mePayload } from './me.ts';
import { DAMAGED_DB_ANSWER, stopIfDamagedDb } from './crash.ts';
import './records.ts';

// Record events carry the whole record; the stream itself filters them per person (below).
registerTopicGuard('records', () => true);

import { embedOrigins, embedRouter, frameAncestors } from './embed.ts';
import { launchToken, onPhone, phoneDoor, phoneGate, phoneHostName, sameToken } from './phone/door.ts';
import { liveConnectSrc } from './voice/call.ts';
import { MAX_FILE } from './attachments/service.ts';
import { LIBRARY_MAX } from './kb/routes.ts';
import { MAX_IMPORT_BYTES } from './imports/parse.ts';
import { MAX_REVIEW_BYTES } from './reviews/engine.ts';
import { PACKAGE } from './skills/package.ts';
export const app = new Hono<AppEnv>();
export const api = new Hono<AppEnv>();

// The web app loads nothing from elsewhere: scripts, styles, fonts and data all come from this server.
// One exception: while a realtime voice call is switched on, the page may open that one speech
// service's address (server/voice/call.ts). Sound goes there directly, so a call has no extra delay.
const pageCsp = () =>
  [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "media-src 'self' blob:",
    "font-src 'self' data:",
    `connect-src ${["'self'", ...liveConnectSrc()].join(' ')}`,
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join('; ');
const HTTPS = config.server.publicUrl.startsWith('https:');
export const securityHeaders: MiddlewareHandler = async (c, next) => {
  await next();
  const h = c.res.headers;
  h.set('x-content-type-options', 'nosniff');
  h.set('referrer-policy', 'same-origin');
  // Sullam is framed only by the systems named in SULLAM_EMBED_ORIGINS or embedOrigins (see server/embed.ts).
  // A route that sets its own (a made web page shown in Sullam's own frame) keeps it.
  if (!embedOrigins().length && !h.has('x-frame-options')) h.set('x-frame-options', 'DENY');
  h.set('permissions-policy', 'camera=(), geolocation=(), payment=(), usb=(), microphone=(self)');
  // The phone door is always https (Tailscale's certificate for this computer's own name).
  if (HTTPS || onPhone(c)) h.set('strict-transport-security', 'max-age=31536000');
  if ((h.get('content-type') || '').startsWith('text/html') && !h.has('content-security-policy')) {
    h.set('content-security-policy', `${pageCsp()}; ${frameAncestors()}`);
    h.set('cross-origin-opener-policy', 'same-origin');
  }
  // What /api answers is a person's own (answers, transcripts, documents): the browser keeps none of it
  // on disk, where the next person at a shared computer could find it, and no other site's page may load
  // it. A route that sets its own keeps it: a file kept for a few minutes, the live event stream.
  if (c.req.path.startsWith('/api/')) {
    if (!h.has('cache-control')) h.set('cache-control', 'no-store');
    if (!h.has('cross-origin-resource-policy')) h.set('cross-origin-resource-policy', 'same-origin');
  }
};
app.use('*', securityHeaders);
app.route('/', embedRouter);

// Desktop app: the server listens on this computer only, and only the Sullam window may use it. The
// app passes a fresh token on each launch; the first page load turns it into a cookie. The Host check
// stops web pages that point their own name at 127.0.0.1 (DNS rebinding). The ChatGPT sign-in return
// page, the return from a connector's sign-in and the health check are open because the system browser and the
// app's start-up probe have no cookie.
// Outside agents on this computer reach the library over MCP or A2A with their own bearer token; those
// routes check it. Everything else needs the launch token, whatever other header the caller sends.
// One more Host is answered while the owner has phone access on: this computer's own name on their
// tailnet. That is the phone door (server/phone/door.ts); it never sees or accepts the launch token.
const LAUNCH = launchToken();
export const launchGuard: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (!LAUNCH) return next();
  const host = (c.req.header('host') || '').toLowerCase();
  if (phoneHostName() && host === phoneHostName()) return phoneDoor(c) ?? next();
  if (host !== `127.0.0.1:${config.server.port}`) return c.text('Sullam only answers on this computer.', 403);
  c.set('door', 'local');
  if (c.req.path === '/api/health' || c.req.path === '/auth/callback' || c.req.path === '/oauth/mcp/callback') return next();
  if (/^\/(mcp|a2a|\.well-known)(\/|$)/.test(c.req.path) && /^Bearer\s/i.test(c.req.header('authorization') || '')) return next();
  if (sameToken(getCookie(c, 'sullam_launch')) || sameToken(c.req.header('x-sullam-launch'))) return next();
  const url = new URL(c.req.url);
  if (sameToken(url.searchParams.get('launch'))) {
    setCookie(c, 'sullam_launch', LAUNCH, { httpOnly: true, sameSite: 'Strict', path: '/' });
    url.searchParams.delete('launch');
    return c.redirect(url.pathname + url.search + url.hash, 302);
  }
  return c.text('Open Sullam from its app.', 403);
};
app.use('*', launchGuard);

// How much a request may carry. Its bytes are counted as they arrive and the request is refused as soon as
// they pass its route's limit (or at once, when it says its length in advance), so nothing over the limit is
// read or parsed. The limit is the route's own: what a request says it is never widens it. Only the routes
// below take files, each with room for as much as it accepts and the form around it, never more than
// SULLAM_MAX_UPLOAD_MB. Every other route takes JSON of at most 2 MB, and a form with files sent to one of
// them is refused before it is read. Recordings in a call or in voice typing come in pieces well under 2 MB.
const MB = 1024 * 1024;
const JSON_MAX = 2 * MB;
const FORM = MB; // the form's own fields and boundaries around its files
const UPLOADS: { method: string; path: RegExp; bytes: number }[] = [
  { method: 'POST', path: /^\/api\/attachments\/?$/, bytes: MAX_FILE }, // the message box sends one file at a time
  { method: 'POST', path: /^\/api\/library\/(upload|reading\/try)\/?$/, bytes: LIBRARY_MAX },
  { method: 'POST', path: /^\/api\/records\/files\/?$/, bytes: 15 * MB }, // a record's file (server/modules/routes.ts)
  { method: 'POST', path: /^\/api\/imports\/[^/]+\/preview\/?$/, bytes: MAX_IMPORT_BYTES },
  { method: 'POST', path: /^\/api\/reviews\/[^/]+\/read\/?$/, bytes: MAX_REVIEW_BYTES * 3 }, // up to three documents together
  { method: 'POST', path: /^\/api\/skills\/import\/?$/, bytes: PACKAGE.bytes * 2 }, // a zip of skills (server/skills/package.ts)
];
const megabytes = (bytes: number) => Math.round((bytes / MB) * 10) / 10;
const limits = new Map<string, MiddlewareHandler>();
/** One counting limit for each size, made once. */
const limitOf = (bytes: number, said: number | null): MiddlewareHandler => {
  const key = `${bytes}:${said}`;
  let m = limits.get(key);
  if (!m) {
    const onError = (c: any) =>
      said === null
        ? c.json({ error: 'That is too large to send.', error_ar: 'هذا أكبر من أن يُرسل.' }, 413)
        : c.json({ error: `That is larger than the ${megabytes(said)} MB this takes.`, error_ar: `هذا أكبر من ${megabytes(said)} ميغابايت، وهو أقصى ما يُقبل هنا.` }, 413);
    m = bodyLimit({ maxSize: bytes, onError });
    limits.set(key, m);
  }
  return m;
};
// Bringing chats in has a limit of its own, never above SULLAM_MAX_UPLOAD_MB, on its route
// (server/agent/chat-import.ts). It is the only one there for the POST that brings them in, so that a request
// sent in pieces is not read on to another one after it is met. Any other method on that path is JSON.
const OWN_LIMIT = new Set(['POST /api/me/import/chats']);
app.use('*', async (c, next) => {
  if (c.req.method === 'GET' || c.req.method === 'HEAD' || OWN_LIMIT.has(`${c.req.method} ${c.req.path}`)) return next();
  const up = UPLOADS.find((u) => u.method === c.req.method && u.path.test(c.req.path));
  if (!up) {
    if (/^\s*multipart\//i.test(c.req.header('content-type') || '')) return c.json({ error: 'This takes no files. Send it as JSON.', error_ar: 'هذا لا يقبل ملفات. أرسلوه بصيغة JSON.' }, 415);
    return limitOf(JSON_MAX, null)(c, next);
  }
  const ceiling = config.maxUploadMb * MB;
  return limitOf(Math.min(up.bytes + FORM, ceiling), Math.min(up.bytes, ceiling))(c, next);
});

// One place for anything a route did not handle itself: the person gets a plain message, the log gets the cause.
// A damaged database is the exception: most database reads happen in routes, so this is where it is met,
// and the server stops instead of failing every later request (server/crash.ts).
app.onError((err, c) => {
  const isApi = c.req.path.startsWith('/api/');
  if (stopIfDamagedDb(err, `${c.req.method} ${c.req.path}`)) return isApi ? c.json(DAMAGED_DB_ANSWER, 503) : c.text(`${DAMAGED_DB_ANSWER.error}\n${DAMAGED_DB_ANSWER.error_ar}`, 503);
  console.error(`[sullam] ${c.req.method} ${c.req.path} failed:`, err);
  if (isApi) return c.json({ error: 'Something went wrong on the server. Try again.' }, 500);
  return c.text('Something went wrong.', 500);
});
api.onError((err, c) => {
  if (stopIfDamagedDb(err, `${c.req.method} ${c.req.path}`)) return c.json(DAMAGED_DB_ANSWER, 503);
  // The person's access changed while their request was arriving, or its body took too long (server/auth.ts).
  const changed = actStatus(err);
  if (changed) return c.json({ error: err.message, error_ar: (err as { ar?: string }).ar }, changed);
  console.error(`[sullam] ${c.req.method} ${c.req.path} failed:`, err);
  return c.json({ error: 'Something went wrong on the server. Try again.' }, 500);
});

api.use('*', loadUser);
// On the phone door: an unpaired phone can only pair, and a paired one cannot widen what Sullam may do.
api.use('*', phoneGate);
// A change signed by the session cookie must come from Sullam's own pages (server/auth.ts).
api.use('*', sameOriginWrites);
// On a temporary password, choosing a new one comes first (server/signin.ts).
api.use('*', newPasswordFirst);
// JSON answers (library passages, ledger pages) shrink 5–10× on the wire; streams and files are left alone.
api.use('*', compress({ contentTypeFilter: /^application\/json/ }));

api.get('/health', (c) => c.json({ ok: true, tenant: config.tenant, version: APP_VERSION }));

// ---- session -------------------------------------------------------------
// The origins whose pages may show Sullam in a frame; the panel only accepts context from them.
api.get('/embed/config', (c) => c.json({ origins: embedOrigins() }));
api.get('/me', (c) => {
  const u = c.get('user');
  // An unpaired phone learns what this is called and nothing else: no people, no sign-in ways, no examples.
  if (onPhone(c) && !u) {
    const b = getSetting<Record<string, any>>('branding', {});
    return c.json({ user: null, door: 'phone', desktop: true, branding: { productName: b.productName, productName_ar: b.productName_ar } });
  }
  return c.json(mePayload(u || null, c.get('door') || null));
});

registerSignIn(api);

api.post('/auth/logout', (c) => {
  destroySession(c);
  return c.json({ ok: true });
});

api.get('/me/prefs', requireUser, (c) => c.json(getSetting<Record<string, any>>(`prefs:${c.get('user').id}`, {})));

api.patch('/me/prefs', requireUser, async (c) => {
  const body = await c.req.json().catch(() => null);
  if (!body || typeof body !== 'object' || Array.isArray(body)) return c.json({ error: 'Send the preferences as an object.' }, 400);
  const u = c.get('user');
  if ('answerLength' in body && !['short', 'balanced', 'detailed'].includes(body.answerLength)) return c.json({ error: 'Answer length is short, balanced or detailed.' }, 400);
  const next = { ...getSetting<Record<string, any>>(`prefs:${u.id}`, {}), ...body };
  // Preferences are a few switches and recent choices; refuse anything that looks like storage.
  if (Object.keys(next).length > 100 || JSON.stringify(next).length > 32_000) return c.json({ error: 'Too many preferences.' }, 413);
  setSetting(`prefs:${u.id}`, next);
  return c.json({ ok: true });
});

// ---- live events (SSE) ---------------------------------------------------
const MAX_TOPICS = 16;
const MAX_QUEUED = 500;
/** Live streams one person may have open at once (tabs, windows, devices): a new one closes their oldest. */
const MAX_STREAMS_PER_PERSON = 20;
// Each open stream can take more topics without being opened again (POST /events/:id/topics): a page
// that starts following a job adds it to the line it already has, instead of a second connection.
const MAX_ADDED = 48;
const streams = new Map<string, { userId: string; session: string | undefined; topics: Set<string>; add: (t: string) => boolean; end: () => void }>();
// A stream lives on its person's session: when their sessions end (removed, switched off, signed out
// everywhere, a new password), their streams close at once. Anything else that changes what they may hear (a
// role or clearance, one session signed out, a phone taken away) closes it before its next event or ping.
onSessionsEnded((userId, keep) => {
  for (const s of streams.values()) if (s.userId === userId && (!keep || s.session !== keep)) s.end();
});

api.get('/events', requireUser, (c) => {
  const u = c.get('user');
  const asked = [...new Set((c.req.query('topics') || '').split(',').filter(Boolean))].slice(0, MAX_TOPICS);
  const topics = new Set(['global', `user:${u.id}`, ...asked.filter((t) => topicAllowed(u, t))]);
  const id = uid('ev_');
  const session = c.get('session');
  return streamSSE(c, async (stream) => {
    const queue: any[] = [];
    let behind = false;
    let ended = false;
    let wake: (() => void) | null = null;
    // Asked before anything is sent: the stream goes on only while its session and person still hold.
    const holds = () => {
      if (!ended && !stillFor(session, u)) ended = true;
      return !ended;
    };
    // What this person is shown of each topic, asked for every event (server/events.ts registerTopicView).
    const views = new Map<string, ReturnType<typeof topicView>>();
    const deliver = (sent: any) => {
      if (!views.has(sent.topic)) views.set(sent.topic, topicView(u, sent.topic));
      const view = views.get(sent.topic);
      const ev = view ? view(sent) : sent;
      if (!ev) return;
      // Record events carry the whole record; pass them only to people allowed to see it.
      const rec = ev.topic === 'records' ? ev.data?.record : null;
      if (rec && !canSee(u, rec.classification, rec.acl)) return;
      // A tab that stops reading (asleep, slow network) must not hold events forever: drop them and
      // tell it to reload what it shows once it catches up.
      if (queue.length >= MAX_QUEUED) behind = true;
      else queue.push(ev);
      wake?.();
    };
    const offs = [subscribe([...topics], deliver)];
    const theirs = [...streams].filter(([, s]) => s.userId === u.id);
    for (const [old, s] of theirs.slice(0, Math.max(0, theirs.length - MAX_STREAMS_PER_PERSON + 1))) {
      streams.delete(old);
      s.end();
    }
    streams.set(id, {
      userId: u.id,
      session,
      end: () => {
        ended = true;
        wake?.();
      },
      topics,
      add: (t) => {
        if (topics.has(t)) return true;
        if (topics.size >= MAX_TOPICS + 2 + MAX_ADDED || !topicAllowed(u, t)) return false;
        topics.add(t);
        offs.push(subscribe([t], deliver));
        return true;
      },
    });
    const off = () => {
      streams.delete(id);
      for (const f of offs.splice(0)) f();
    };
    stream.onAbort(() => {
      off();
      wake?.();
    });
    await stream.writeSSE({ event: 'ready', data: JSON.stringify({ topics: [...topics], id }) });
    while (!stream.aborted && !ended) {
      if (!queue.length && !behind) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        await new Promise<void>((r) => {
          wake = r;
          timer = setTimeout(r, 15000);
        });
        clearTimeout(timer);
        wake = null;
        if (stream.aborted || !holds()) break;
        if (!queue.length && !behind) {
          await stream.writeSSE({ event: 'ping', data: '{}' });
          continue;
        }
      }
      if (!holds()) break;
      if (behind && !queue.length) {
        behind = false;
        await stream.writeSSE({ event: 'resync', data: '{}' });
        continue;
      }
      const ev = queue.shift();
      await stream.writeSSE({ event: 'bus', data: JSON.stringify(ev) });
    }
    off();
  });
});

/** More topics on a stream this person already has open. Answers with every topic it now carries. */
api.post('/events/:id/topics', requireUser, async (c) => {
  const u = c.get('user');
  const s = streams.get(c.req.param('id'));
  if (!s || s.userId !== u.id) return c.json({ error: 'That live connection is closed.' }, 404);
  const b = await c.req.json().catch(() => ({}));
  const want: string[] = Array.isArray(b.topics) ? [...new Set<string>(b.topics.map(String))].slice(0, MAX_TOPICS) : [];
  for (const t of want) s.add(t);
  return c.json({ topics: [...s.topics] });
});

// ---- ledger ------------------------------------------------------------
// Auditors and admins read the whole ledger; everyone else sees their own actions and their jobs. Each entry about
// something above the reader's clearance is shown as a plain line naming its class (server/ledger-view.ts), here,
// in what is downloaded from here, and live.
const readsAll = (u: any) => can(u, 'ledger.read') || can(u, 'admin');
registerTopicGuard('ledger', (u) => readsAll(u));
registerTopicView('ledger', (u) => (ev) => {
  const user = getUserById(u.id);
  if (!user) return null;
  const e = entryFor(user, ev.data);
  return e === ev.data ? ev : { ...ev, data: e };
});
const canExportLedger = (u: any) => can(u, 'ledger.export') || can(u, 'admin');
/** The most entries one export holds; a wider filter is cut there, and the file says so. */
const exportCap = () => Math.max(1, Number(process.env.SULLAM_LEDGER_EXPORT_CAP) || 50_000);
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const zoneOr = (tz: string | undefined) => {
  const fallback = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  if (!tz) return fallback;
  try {
    return new Intl.DateTimeFormat('en', { timeZone: tz }).resolvedOptions().timeZone;
  } catch {
    return fallback;
  }
};
const nextDay = (day: string) => new Date(Date.parse(`${day}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
/**
 * The filter a request asks for, inside the reader's scope (issue 498). from and to are days in the reader's time
 * zone (tz), both included; actor is a person, '@agent' or '@system'. Someone who does not read the whole record
 * keeps their own scope whatever they ask for.
 */
function ledgerFilterOf(u: any, q: Record<string, string>) {
  const tz = zoneOr(q.tz);
  const from = DAY.test(q.from || '') ? q.from : '';
  const to = DAY.test(q.to || '') ? q.to : '';
  const actor = q.actor && q.actor.length <= 120 ? q.actor : '';
  const f: LedgerFilter = { jobId: q.job, deskId: q.desk, action: q.action, q: q.q, since: from ? dayStart(from, tz) : undefined, until: to ? dayStart(nextDay(to), tz) : undefined, actor: actor || undefined, forUser: readsAll(u) ? undefined : u.id };
  return { f, tz, from, to, actor };
}
/** Entries as a reader is shown them: the actor's name, the work's title, and what is above their clearance withheld. */
function shownEntries(u: any, entries: any[], q: Record<string, string>) {
  const names = new Map<string, any>();
  // A job line names the work by its kind; while the work is still there, its title is shown beside it.
  const titles = new Map<string, string | null>();
  const titleOf = (id: string) => {
    if (!titles.has(id)) titles.set(id, get<{ title: string }>('SELECT title FROM jobs WHERE id = ?', id)?.title ?? null);
    return titles.get(id) ?? null;
  };
  const memo = new Map();
  const named = (entries as any[])
    .map((e) => {
      if (e.actor_type !== 'system' && !names.has(e.actor)) names.set(e.actor, getUserById(e.actor) || null);
      const who = names.get(e.actor);
      const title = e.job_id && String(e.action).startsWith('job.') ? titleOf(e.job_id) : null;
      return entryFor(u, { ...e, actor_name: who?.name || null, actor_name_ar: who?.name_ar || null, job_title: title && !String(e.summary).includes(title) ? title : null }, memo);
    })
    // A search names no entry it matched only by what is withheld.
    .filter((e) => !(q.q && e.withheld));
  return named;
}
api.get('/ledger', requireUser, (c) => {
  const u = c.get('user');
  const q = c.req.query();
  const all = readsAll(u);
  const { f } = ledgerFilterOf(u, q);
  const entries = listLedger({ ...f, before: q.before ? Number(q.before) : undefined, limit: Math.min(q.limit ? Number(q.limit) : 200, 500) });
  const named = shownEntries(u, entries, q);
  const canExport = canExportLedger(u);
  // How many entries the export would hold, said beside its button before anything is downloaded.
  const matching = canExport && !q.before ? countLedger(f) : undefined;
  return c.json({ entries: named, scope: all ? 'all' : 'mine', canExport, matching, exportCap: canExport ? exportCap() : undefined });
});
// The people who acted in the record, for its person filter: only for those who read the whole record.
api.get('/ledger/people', requireUser, (c) => {
  const u = c.get('user');
  if (!readsAll(u)) return c.json({ people: [] });
  const ids = allRows<{ actor: string }>("SELECT DISTINCT actor FROM ledger WHERE actor_type = 'user'").map((r) => r.actor);
  const people = ids
    .map((id) => getUserById(id))
    .filter(Boolean)
    .map((p: any) => ({ id: p.id, name: p.name, name_ar: p.name_ar || null }))
    .sort((a, b) => a.name.localeCompare(b.name));
  return c.json({ people });
});
// Every entry the filter matches, up to the cap, not only the ones loaded on the page (issue 498). The file opens
// with what it covers: who exported it and when, the filters, how many entries, whether it is complete, the first
// and last entry, and for those who read the whole record the chain's newest fingerprint. Each line is what the
// person exporting is shown on screen, and a cell that a spreadsheet would run as a formula is made plain text.
api.get('/ledger/export', requireUser, (c) => {
  const u = c.get('user');
  if (!canExportLedger(u)) return c.json({ error: 'Your role cannot export the activity record.', error_ar: 'لا يسمح دورك بتصدير سجل النشاط.' }, 403);
  const q = c.req.query();
  const { f, tz, from, to, actor } = ledgerFilterOf(u, q);
  const cap = exportCap();
  const { rows, cut } = exportLedger(f, cap);
  const shown = shownEntries(u, rows, q);
  const ar = u.locale === 'ar';
  const L = (en: string, a: string) => (ar ? a : en);
  const cell = (v: unknown) => {
    let s = String(v ?? '').replace(/\r?\n/g, ' ');
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return `"${s.replace(/"/g, '""')}"`;
  };
  const line = (...v: unknown[]) => v.map(cell).join(',');
  const who = actor === '@agent' ? L('Sullam', 'سُلّم') : actor === '@system' ? L('System', 'النظام') : actor ? `${getUserById(actor)?.name || actor} (${actor})` : '';
  const filters = [
    from || to ? `${L('Dates', 'التاريخ')}: ${from || '…'} – ${to || '…'} (${tz})` : '',
    who ? `${L('Person', 'الشخص')}: ${who}` : '',
    f.action ? `${L('Type', 'النوع')}: ${f.action}` : '',
    f.deskId ? `${L('Desk', 'المكتب')}: ${f.deskId}` : '',
    f.jobId ? `${L('Work', 'العمل')}: ${f.jobId}` : '',
    f.q ? `${L('Search', 'البحث')}: ${f.q}` : '',
  ].filter(Boolean);
  const scope = f.forUser ? L('Your own actions and the work done for you', 'إجراءاتك والعمل المنجز لصالحك') : L('The whole record', 'السجل كاملًا');
  const head = f.forUser ? null : get<{ hash: string }>('SELECT hash FROM ledger ORDER BY seq DESC LIMIT 1')?.hash;
  const at = new Date().toISOString();
  const lines = [
    line(L('Sullam activity record', 'سجل نشاط سُلّم')),
    line(L('Exported at', 'وقت التصدير'), at),
    line(L('Exported by', 'صدّره'), `${u.name} (${u.id})`),
    line(L('Covers', 'يشمل'), scope),
    line(L('Filters', 'عوامل التصفية'), filters.length ? filters.join('; ') : L('None: every entry', 'لا شيء: كل القيود')),
    line(L('Entries', 'عدد القيود'), shown.length),
    line(L('Complete', 'كامل'), cut ? L(`No: cut at ${cap} entries. Narrow the dates to export the rest.`, `لا: اقتُطع عند ${cap} قيد. ضيّق التاريخ لتصدير الباقي.`) : L('Yes', 'نعم')),
    line(L('First entry', 'أول قيد'), rows[0] ? `#${rows[0].seq}` : ''),
    line(L('Last entry', 'آخر قيد'), rows.length ? `#${rows[rows.length - 1].seq}` : ''),
    ...(head ? [line(L('Newest fingerprint in the chain', 'أحدث بصمة في السلسلة'), head)] : []),
    '',
    line('seq', 'at', 'actor', 'actor_name', 'actor_type', 'action', 'subject', 'desk', 'job', 'summary', 'prev_hash', 'hash'),
    ...shown.map((e: any) => line(e.seq, e.at, e.actor, (ar ? e.actor_name_ar || e.actor_name : e.actor_name) || '', e.actor_type, e.action, e.subject, e.desk_id, e.job_id, e.summary, e.prev_hash, e.hash)),
  ];
  record({ actor: u.id, actorType: 'user', action: 'ledger.exported', summary: `${u.name} exported ${shown.length} activity ${shown.length === 1 ? 'entry' : 'entries'}${cut ? ` (cut at ${cap})` : ''}`, data: { count: shown.length, cut, from: from || null, to: to || null, tz, actor: actor || null, action: f.action || null, desk: f.deskId || null, job: f.jobId || null, q: f.q || null, scope: f.forUser ? 'mine' : 'all' } });
  const name = `sullam-activity-${from || to ? `${from || 'start'}_${to || at.slice(0, 10)}` : at.slice(0, 10)}.csv`;
  return c.body('\ufeff' + lines.join('\r\n') + '\r\n', 200, {
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': `attachment; filename="${name}"`,
    'Cache-Control': 'no-store',
  });
});
// Checking the whole record is for those who read it all; `full` checks from the first entry (one check at a time).
api.get('/ledger/verify', requireUser, async (c) => {
  if (!readsAll(c.get('user'))) return c.json({ error: 'Only auditors and administrators check the whole activity record.', error_ar: 'التحقق من سجل النشاط كاملًا للمدققين والمسؤولين فقط.' }, 403);
  return c.json(c.req.query('full') ? await fullCheck() : verifyChain());
});

// Only settings meant for every signed-in person are readable here; the rest go through admin routes.
const PUBLIC_SETTINGS = new Set(['branding', 'terms', 'emergency_stop', 'sso_public', 'models_policy']);
api.get('/settings/:key', requireUser, (c) => {
  const key = c.req.param('key');
  if (!PUBLIC_SETTINGS.has(key)) return c.json({ error: 'This setting is not available here.' }, 403);
  return c.json({ value: getSetting(key, null) });
});

// ---- notifications --------------------------------------------------------
api.get('/notifications', requireUser, (c) => {
  const u = c.get('user');
  return c.json({ items: listNotifications(u.id), unread: unreadCount(u.id) });
});
api.post('/notifications/read', requireUser, async (c) => {
  const body = await c.req.json().catch(() => ({}));
  markRead(c.get('user').id, body.id);
  return c.json({ ok: true });
});

// ---- global search (⌘K) ---------------------------------------------------
// kind= one kind alone, for the palette's type tabs; more= the kinds with further hits than limit.
const SEARCH_KINDS: SearchKind[] = ['chat', 'project', 'desk', 'document', 'record', 'routine', 'job', 'person', 'module', 'action', 'skill'];
api.get('/search', requireUser, async (c) => {
  const q = (c.req.query('q') || '').trim();
  const limit = Math.min(50, Math.max(1, Number(c.req.query('limit')) || 8));
  const kind = SEARCH_KINDS.find((k) => k === c.req.query('kind'));
  return c.json(await searchKinds(c.get('user'), q, { limit, kind }));
});

export { can };
