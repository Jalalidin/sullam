// Thin client for the Sullam API plus a React hook for loading data and one shared live-event
// connection (Server-Sent Events) that every component can subscribe to by topic.
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { ApiError, NETWORK_ERROR, errorText } from './errors.ts';

export { ApiError, NETWORK_ERROR };

const full = (path: string) => (path.startsWith('/') ? path : `/api/${path}`);

/** Fired on window when the server answers 401: the shell re-checks the session and shows sign-in. */
export const UNAUTHORIZED_EVENT = 'sullam:unauthorized';
let lastUnauthorized = 0;
function unauthorized() {
  if (Date.now() - lastUnauthorized < 1000) return;
  lastUnauthorized = Date.now();
  window.dispatchEvent(new Event(UNAUTHORIZED_EVENT));
}

// ---- on the owner's phone ---------------------------------------------------------
// A paired phone holds a device credential the page cannot read, and trades it for a one-day session
// whenever it needs one (server/phone). The page only has to ask: at start, when a call comes back
// "not signed in", and when the app returns from the background.
const DOOR_KEY = 'sullam.door';
let phoneDoor = false;
try {
  phoneDoor = localStorage.getItem(DOOR_KEY) === 'phone';
} catch {
  /* storage is off: the server says which door this is soon enough */
}
/** True when this page reached Sullam as the owner's phone (the server says so in /api/me). */
export const onPhone = () => phoneDoor;
export function setPhoneDoor(on: boolean) {
  phoneDoor = on;
  try {
    if (on) localStorage.setItem(DOOR_KEY, 'phone');
    else localStorage.removeItem(DOOR_KEY);
  } catch {
    /* remembered for this visit only */
  }
}
let renewing: Promise<boolean> | null = null;
let renewedAt = 0;
/** Asks for a fresh session; one request however many callers wait on it. False: this phone has to pair. */
/** What the last quiet sign-in sent back about the person (as GET /api/me would), kept for the app's start. */
let renewedMe: any = null;
export const takeRenewedMe = () => {
  const m = renewedMe;
  renewedMe = null;
  return m;
};
export function renewPhoneSession(): Promise<boolean> {
  renewing ||= fetch('/api/phone/session', { method: 'POST', credentials: 'same-origin' })
    .then(async (r) => {
      if (r.ok) {
        renewedAt = Date.now();
        renewedMe = (await r.json().catch(() => null))?.me ?? null;
      }
      return r.ok;
    })
    .catch(() => false)
    .finally(() => {
      renewing = null;
    });
  return renewing;
}
const RENEWS_ITSELF = /^\/api\/phone\/(session|pair)$/;

/** api('desks') → GET /api/desks. Pass body to POST (or set method). FormData is sent as-is. */
export async function api<T = any>(path: string, opts: { method?: string; body?: any; signal?: AbortSignal; headers?: Record<string, string> } = {}): Promise<T> {
  const isForm = typeof FormData !== 'undefined' && opts.body instanceof FormData;
  const send = () =>
    fetch(full(path), {
      method: opts.method || (opts.body !== undefined ? 'POST' : 'GET'),
      headers: { ...(opts.body !== undefined && !isForm ? { 'content-type': 'application/json' } : {}), ...opts.headers },
      body: isForm ? opts.body : opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      credentials: 'same-origin',
      // A request that never answers becomes the same "could not reach the server" as a dropped
      // connection, so the page can offer Retry (issue 106). A caller that passes its own signal
      // keeps that signal, and a cancel stays an AbortError.
      signal: opts.signal ?? AbortSignal.timeout(25_000),
    });
  let res: Response;
  try {
    res = await send();
    // The phone's session ran out while the app was away: get a new one and ask again, once.
    if (res.status === 401 && phoneDoor && !RENEWS_ITSELF.test(full(path)) && (await renewPhoneSession())) res = await send();
  } catch (e) {
    // A cancelled request stays an AbortError. A request that never answers is a TimeoutError, and a
    // dropped connection is a TypeError: both are the network error (issue 106).
    if ((e as Error)?.name === 'AbortError') throw e;
    throw new ApiError(NETWORK_ERROR, 0, null);
  }
  const ct = res.headers.get('content-type') || '';
  const data = ct.includes('application/json') ? await res.json() : await res.text();
  if (!res.ok) {
    if (res.status === 401) unauthorized();
    throw new ApiError((data && (data as any).error) || res.statusText || 'Request failed', res.status, data);
  }
  return data as T;
}

export interface ApiState<T> {
  data: T | undefined;
  error: string | undefined;
  /** The status of a refusal (404, 403); undefined when it loaded or the server was not reached. */
  status?: number;
  loading: boolean;
  reload: (silent?: boolean) => Promise<void>;
  setData: (d: T | ((prev: T | undefined) => T)) => void;
}

/** Loads path (null skips). Re-runs when path or deps change. reload(true) refreshes without a spinner. */
// Two parts of a page that open together and ask for the same thing (the message box and Home both
// read desks and skills) share one request while it is on its way. A reload after a change always asks again.
const inflight = new Map<string, Promise<any>>();
function shared<T>(path: string): Promise<T> {
  let p = inflight.get(path);
  if (!p) {
    p = api<T>(path).finally(() => inflight.delete(path));
    inflight.set(path, p);
  }
  return p;
}

export function useApi<T = any>(path: string | null, deps: any[] = []): ApiState<T> {
  const [data, setData] = useState<T | undefined>(undefined);
  // The failure itself is kept and worded when shown, so it follows a change of language.
  const [failure, setError] = useState<unknown>(undefined);
  const [loading, setLoading] = useState<boolean>(!!path);
  const seq = useRef(0);
  const reload = useCallback(
    async (silent = false) => {
      if (!path) return;
      const my = ++seq.current;
      if (!silent) setLoading(true);
      try {
        const d = silent ? await api<T>(path) : await shared<T>(path);
        if (my === seq.current) {
          setData(d);
          setError(undefined);
        }
      } catch (e) {
        // Signed out (401): no error here, the shell swaps to the sign-in screen.
        if (my === seq.current && !(e instanceof ApiError && e.status === 401)) setError(e ?? new Error());
      } finally {
        if (my === seq.current) setLoading(false);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [path, ...deps],
  );
  useEffect(() => {
    if (!path) {
      setData(undefined);
      setLoading(false);
      return;
    }
    reload();
  }, [reload, path]);
  // status: the server's answer when it refused (404, 403), so a page can say which.
  return { data, error: failure === undefined ? undefined : errorText(failure), status: failure instanceof ApiError ? failure.status : undefined, loading, reload, setData: setData as any };
}

// ---- live events ----------------------------------------------------------
export interface BusEvent {
  topic: string;
  type: string;
  data: any;
  at: string;
}
type Listener = { topics: string[] | null; fn: (ev: BusEvent) => void };

// The server accepts this many topics per connection (MAX_TOPICS in server/app.ts).
const MAX_TOPICS = 16;
// The server writes at least a ping every 15 s; this long without anything means the line is dead.
const STALE_MS = 45000;

/**
 * One EventSource for the whole tab. It stays up while pages come and go:
 * - topics nobody listens to any more are simply left on the connection;
 * - a topic the connection does not carry yet is added to it (POST events/:id/topics); the pages
 *   following that topic are told with a local "subscribed" event, so they read what they may have
 *   missed. Only when that fails does a second connection open, and the first is closed only once
 *   the second is ready, so nothing is missed in between (repeats are filtered out);
 * - a dropped connection is retried with backoff.
 * Every new connection, and a server "resync", runs the onReady callbacks so pages reload.
 */
class EventHub {
  private refs = new Map<string, number>();
  private listeners = new Set<Listener>();
  private es: EventSource | null = null;
  private live = new Set<string>(); // topics the current connection carries
  private next: EventSource | null = null; // replacement being opened
  private nextTopics = new Set<string>();
  private seen = new Map<string, number>(); // payloads already delivered while a replacement opens
  private seenTimer: any = null;
  private timer: any = null;
  private retryTimer: any = null;
  private attempts = 0;
  private lastSeen = 0;
  private hiddenAt = 0;
  private watching = false;
  private readyFns = new Set<() => void>();
  /** The server's name for the current connection, for adding topics to it. */
  private connId: string | null = null;
  private adding = false;
  // Whether the line is up, for the bar the shell shows while it is not (stage 7A). A closed hub
  // (signed out) counts as up: there is nothing to reconnect.
  private state = { up: true, since: Date.now() };
  private stateFns = new Set<() => void>();

  /** Up or down, and since when. The same object until it changes (for useSyncExternalStore). */
  status = () => this.state;
  onStatus = (fn: () => void) => {
    this.stateFns.add(fn);
    return () => void this.stateFns.delete(fn);
  };
  private setUp(up: boolean) {
    if (this.state.up === up) return;
    this.state = { up, since: Date.now() };
    this.stateFns.forEach((f) => f());
  }
  /** Try again now instead of waiting out the backoff (the bar's "Try now"). */
  reconnectNow() {
    this.restart();
  }

  subscribe(l: Listener) {
    this.listeners.add(l);
    let changed = false;
    for (const t of l.topics || []) {
      const n = this.refs.get(t) || 0;
      // Re-insert so the newest topics come last (see wanted()).
      this.refs.delete(t);
      this.refs.set(t, n + 1);
      if (!n) changed = true;
    }
    if (changed || !this.es) this.schedule();
    return () => {
      this.listeners.delete(l);
      for (const t of l.topics || []) {
        const n = (this.refs.get(t) || 1) - 1;
        if (n <= 0) this.refs.delete(t);
        else this.refs.set(t, n);
      }
    };
  }

  onReady(fn: () => void) {
    this.readyFns.add(fn);
    return () => this.readyFns.delete(fn);
  }

  private schedule(ms = 50) {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.sync(), ms);
  }

  /** Topics to ask the server for: global and user:<id> always come; the newest win past the limit. */
  private wanted() {
    return [...this.refs.keys()].filter((t) => t !== 'global' && !t.startsWith('user:')).slice(-MAX_TOPICS);
  }

  private sync() {
    const want = this.wanted();
    if (this.es && want.every((t) => this.live.has(t))) return;
    // The line is open: add what is missing to it rather than opening another.
    if (this.es && this.connId && !this.next) {
      if (!this.adding) void this.add(want.filter((t) => !this.live.has(t)));
      return;
    }
    if (this.next) {
      if (want.every((t) => this.nextTopics.has(t))) return;
      this.next.close();
      this.next = null;
    }
    clearTimeout(this.retryTimer);
    this.open(want);
  }

  private async add(topics: string[]) {
    const es = this.es;
    this.adding = true;
    try {
      const r = await api<{ topics: string[] }>(`events/${this.connId}/topics`, { body: { topics } });
      if (this.es !== es) return;
      const added = topics.filter((t) => r.topics.includes(t) && !this.live.has(t));
      for (const t of r.topics) this.live.add(t);
      // What was published before the topic was added was not seen here: the pages following it read it again.
      for (const t of added) this.deliver({ topic: t, type: 'subscribed', data: {} } as BusEvent);
      // A topic the server would not add (not allowed) is not asked for again on this line.
      for (const t of topics) this.live.add(t);
    } catch {
      // The connection is gone or the server is older: open a new one the usual way.
      if (this.es === es) {
        this.connId = null;
        this.open(this.wanted());
      }
    } finally {
      this.adding = false;
    }
    if (this.es === es && this.wanted().some((t) => !this.live.has(t))) this.schedule(0);
  }

  private deliver(ev: BusEvent) {
    for (const l of this.listeners) {
      if (!l.topics || l.topics.some((t) => t === ev.topic || (t.endsWith('*') && ev.topic.startsWith(t.slice(0, -1))))) {
        try {
          l.fn(ev);
        } catch (err) {
          console.error(err);
        }
      }
    }
  }

  private open(topics: string[]) {
    const key = [...topics].sort().join(',');
    const es = new EventSource(`/api/events${key ? `?topics=${encodeURIComponent(key)}` : ''}`);
    if (this.es) {
      // Keep the current connection until the new one is ready.
      this.next = es;
      this.nextTopics = new Set(topics);
      clearTimeout(this.seenTimer);
    } else {
      this.es = es;
      this.live = new Set(topics);
      this.lastSeen = Date.now();
    }
    this.watch();
    es.addEventListener('ready', (e) => {
      let id: string | null = null;
      try {
        id = JSON.parse((e as MessageEvent).data || '{}').id || null;
      } catch {
        id = null;
      }
      if (this.next === es) {
        this.es?.close();
        this.es = es;
        this.live = this.nextTopics;
        this.next = null;
        // Both connections carried the same events for a moment; stop comparing shortly after.
        this.seenTimer = setTimeout(() => this.seen.clear(), 5000);
      }
      if (this.es !== es) return;
      this.connId = id;
      this.attempts = 0;
      this.lastSeen = Date.now();
      this.setUp(true);
      this.readyFns.forEach((f) => f());
    });
    es.addEventListener('ping', () => {
      if (this.es === es) this.lastSeen = Date.now();
    });
    // The server dropped events while this tab was not reading: reload what is on screen.
    es.addEventListener('resync', () => {
      if (this.es === es) this.readyFns.forEach((f) => f());
    });
    es.addEventListener('bus', (e) => {
      if (this.es !== es) return;
      this.lastSeen = Date.now();
      const raw = (e as MessageEvent).data as string;
      if (this.next) this.seen.set(raw, (this.seen.get(raw) || 0) + 1);
      else if (this.seen.size) {
        // Already delivered by the connection this one replaced.
        const n = this.seen.get(raw);
        if (n) {
          if (n > 1) this.seen.set(raw, n - 1);
          else this.seen.delete(raw);
          return;
        }
      }
      let ev: BusEvent;
      try {
        ev = JSON.parse(raw);
      } catch {
        return;
      }
      this.deliver(ev);
    });
    es.onerror = () => {
      if (es === this.next) {
        // The replacement failed; the current connection carries on and we try again later.
        es.close();
        this.next = null;
        this.seen.clear();
        this.retry();
      } else if (es === this.es) this.drop();
    };
  }

  /** The connection is gone: close it and reconnect with backoff (1 s, 2 s, 4 s … 30 s). */
  private drop() {
    this.setUp(false);
    this.es?.close();
    this.next?.close();
    this.es = this.next = null;
    this.connId = null;
    this.live = new Set();
    this.seen.clear();
    this.retry();
  }

  private retry() {
    const wait = Math.min(30000, 1000 * 2 ** this.attempts++) + Math.random() * 400;
    clearTimeout(this.retryTimer);
    // On the phone the line may have dropped because the session ran out; a fresh one is a small ask.
    const renew = phoneDoor && Date.now() - renewedAt > 60_000 ? renewPhoneSession() : Promise.resolve(true);
    this.retryTimer = setTimeout(() => void renew.then(() => this.sync()), wait);
  }

  /** Start over at once, without the backoff: the app is in front again after being put away. */
  private restart() {
    this.es?.close();
    this.next?.close();
    this.es = this.next = null;
    this.connId = null;
    this.live = new Set();
    this.seen.clear();
    this.attempts = 0;
    clearTimeout(this.retryTimer);
    this.retryTimer = null;
    if (this.refs.size || this.listeners.size) this.sync();
  }

  /** Reconnect at once when the network or the tab comes back; notice a silent line. */
  private watch() {
    if (this.watching) return;
    this.watching = true;
    const wake = () => {
      if (!this.es && this.retryTimer) {
        this.attempts = 0;
        clearTimeout(this.retryTimer);
        this.sync();
      } else if (this.es && Date.now() - this.lastSeen > STALE_MS) this.drop();
    };
    window.addEventListener('online', wake);
    // The computer says the network is gone: no need to wait for the line to go quiet.
    window.addEventListener('offline', () => this.es && this.drop());
    // A phone stops a page's connections soon after the app is put away, and does not always say so:
    // back in front after more than a few seconds, the line is opened afresh (pages then reload).
    const AWAY_MS = 5000;
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') return void (this.hiddenAt = Date.now());
      const away = this.hiddenAt ? Date.now() - this.hiddenAt : 0;
      this.hiddenAt = 0;
      if (phoneDoor && away > AWAY_MS) this.restart();
      else wake();
    });
    window.addEventListener('pageshow', (e) => (e as PageTransitionEvent).persisted && this.restart());
    setInterval(() => {
      if (this.es && Date.now() - this.lastSeen > STALE_MS) this.drop();
    }, 15000);
  }

  /** Signed out: stop, and stay stopped until someone subscribes again. */
  close() {
    this.setUp(true);
    clearTimeout(this.timer);
    clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.es?.close();
    this.next?.close();
    this.es = this.next = null;
    this.connId = null;
    this.live = new Set();
    this.seen.clear();
    this.attempts = 0;
  }
}

export const hub = new EventHub();

/** Whether the live connection is up, and since when (the shell's connection bar). */
export function useLiveStatus() {
  return useSyncExternalStore(hub.onStatus, hub.status);
}

/**
 * Subscribe to live events. topics: e.g. ['job:abc'] or ['records'] or ['global']; null receives
 * everything this connection gets. The handler always sees the latest closure.
 */
export function useEvents(topics: string[] | null, fn: (ev: BusEvent) => void, enabled = true) {
  const ref = useRef(fn);
  ref.current = fn;
  const key = topics ? topics.join('|') : '*';
  useEffect(() => {
    if (!enabled) return;
    return hub.subscribe({ topics, fn: (ev) => ref.current(ev) });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, enabled]);
}

/** Runs fn whenever the live connection (re)connects, so pages can refetch what they missed. */
export function useOnReconnect(fn: () => void) {
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => hub.onReady(() => ref.current()) as any, []);
}
