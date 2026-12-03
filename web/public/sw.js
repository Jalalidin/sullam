// Sullam's service worker, registered only on the owner's phone (web/lib/session.tsx).
// It opens the app at once from its own kept copy, and when the Mac cannot be reached the app still
// opens and says so, instead of the browser's own error page. It keeps the app's own files (the page
// and its scripts, fonts and styles, which are the same for everyone) and nothing else. Anything
// under /api is never touched and never stored: conversations, files and answers stay on the Mac.
const SHELL = 'sullam-shell-v1';
const MAX_FILES = 160;

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(SHELL)
      .then((cache) => cache.add(new Request('/', { cache: 'reload' })))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== SHELL).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

// The Mac's copy of the page comes first when it answers quickly, so an update shows on the first open
// (stage 10; it used to need a second). When the Mac is slow or cannot be reached, the kept copy opens at
// once instead. A new version is kept only once its own files are kept too, so the kept page always
// starts, even when the Mac has moved on; a page opened from the old copy is then told (it reloads when
// that loses nothing). With no kept copy whose files are all here, the Mac's copy is waited for longer.
const timeout = (ms) => new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), ms));
const version = (t) => (t.match(/\/assets\/index-[\w-]+\.js/) || [''])[0];
const filesOf = (t) => [...new Set([...t.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map((m) => m[1]))];
const QUICK_MS = 1500;

/** Keeps a page and every file it starts with; leaves the old one in place if any file cannot be had. */
async function keep(cache, response) {
  const text = await response.clone().text();
  for (const f of filesOf(text)) {
    if (await cache.match(f)) continue;
    const r = await fetch(f);
    if (!r.ok) throw new Error(`missing ${f}`);
    await cache.put(f, r);
  }
  await cache.put('/', response);
  return text;
}

async function page(request, event) {
  const cache = await caches.open(SHELL);
  const kept = await cache.match('/');
  const keptText = kept ? await kept.clone().text() : '';
  const startable = !!keptText && !!(await cache.match(version(keptText)));
  let servedFresh = false;
  const net = fetch(request);
  const fresh = net.then(async (r) => {
    if (!r.ok) return r;
    try {
      const text = await keep(cache, r.clone());
      if (!servedFresh && keptText && version(keptText) !== version(text)) {
        const all = await self.clients.matchAll({ type: 'window' });
        for (const c of all) c.postMessage({ type: 'sullam:updated' });
      }
    } catch {
      /* a file was missing: the page kept before stays */
    }
    return r;
  });
  event.waitUntil(fresh.catch(() => {}));
  if (startable) {
    try {
      const r = await Promise.race([net, timeout(QUICK_MS)]);
      if (r.ok) {
        servedFresh = true;
        return r;
      }
    } catch {
      /* slow or out of reach: the kept copy */
    }
    return kept;
  }
  try {
    const r = await Promise.race([fresh, timeout(3500)]);
    if (r.ok || !kept) return r;
    return kept;
  } catch (e) {
    if (kept) return kept;
    throw e;
  }
}

// Files under /assets carry their content in their name, so a kept one is never stale.
async function asset(request) {
  const cache = await caches.open(SHELL);
  const kept = await cache.match(request);
  if (kept) return kept;
  const fresh = await fetch(request);
  if (fresh.ok) {
    cache.put(request, fresh.clone());
    // Old versions' files are dropped once there are many.
    cache.keys().then((keys) => keys.length > MAX_FILES && Promise.all(keys.slice(1, keys.length - MAX_FILES + 40).map((k) => cache.delete(k))));
  }
  return fresh;
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return;
  if (request.mode === 'navigate') event.respondWith(page(request, event));
  else if (url.pathname.startsWith('/assets/')) event.respondWith(asset(request));
});

// ---- notifications (Web Push, server/push) ----------------------------------------------------------------
// What the Mac sends is already one line, chosen for a lock screen. Every push shows a notification (the
// phone requires it); the app's icon carries the number of things that need the person.
self.addEventListener('push', (event) => {
  let d = {};
  try {
    d = event.data ? event.data.json() : {};
  } catch {
    d = { title: 'Sullam', body: event.data ? event.data.text() : '' };
  }
  const shown = self.registration.showNotification(d.title || 'Sullam', {
    body: d.body || '',
    tag: d.id || undefined,
    data: { href: d.href || '#/' },
    icon: '/icon-192.png',
    badge: '/icon-192.png',
  });
  const nav = self.navigator;
  const badge = typeof d.badge === 'number' && nav && nav.setAppBadge ? (d.badge > 0 ? nav.setAppBadge(d.badge) : nav.clearAppBadge()).catch(() => {}) : Promise.resolve();
  event.waitUntil(Promise.all([shown, badge]));
});

// A tap opens the app at what the notification is about.
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const href = (event.notification.data && event.notification.data.href) || '#/';
  const hash = href.startsWith('#') ? href : `#${href}`;
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((open) => {
      const c = open[0];
      if (c) {
        c.postMessage({ type: 'sullam:open', href: hash.slice(1) });
        return c.focus();
      }
      return self.clients.openWindow(`/${hash}`);
    }),
  );
});

// The push service renewed the subscription: tell the Mac the new one.
self.addEventListener('pushsubscriptionchange', (event) => {
  event.waitUntil(
    fetch('/api/push', { credentials: 'same-origin' })
      .then((r) => r.json())
      .then((s) => self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: s.publicKey }))
      .then((sub) => fetch('/api/push/subscribe', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(sub.toJSON()) }))
      .catch(() => {}),
  );
});
