// Mémoire service worker — one job: while a new version is going live, Render
// answers with its own 502/503/504 page (or nothing at all). For page loads
// only, show our "Your library is developing" page instead; it checks
// /healthz every few seconds and reloads the page once the site is back.
// Everything else (API calls, media, uploads) goes straight to the network.
const CACHE = 'memoire-updating-v3';
const ASSETS = ['/offline.html', '/img/logo.png', '/img/favicon-32.png'];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(ASSETS)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((k) => k.startsWith('memoire-updating-') && k !== CACHE).map((k) => caches.delete(k)));
    await self.clients.claim();
  })());
});

async function serverUp() {
  try {
    const r = await fetch('/healthz?t=' + Date.now(), { cache: 'no-store' });
    return r.ok;
  } catch (_) { return false; }
}

async function updatingPage() {
  const hit = await caches.match('/offline.html');
  return hit
    ? new Response(hit.body, { status: 503, statusText: 'Updating', headers: hit.headers })
    : new Response('Mémoire is updating — try again in a minute.', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (url.origin === self.location.origin && req.method === 'GET' && ASSETS.includes(url.pathname) && url.pathname !== '/offline.html') {
    // The updating page's own pictures: network first, but use the saved copy
    // whenever the answer isn't a good one — during an update Render replies
    // with its own error page, which would show as a broken image.
    event.respondWith((async () => {
      try {
        const res = await fetch(req);
        if (res.ok) return res;
      } catch (_) { /* server down: fall through to the saved copy */ }
      return (await caches.match(url.pathname)) || fetch(req);
    })());
    return;
  }
  if (url.origin === self.location.origin && req.method === 'GET' && /^\/(css|js|img)\//.test(url.pathname)) {
    // Styles, scripts and pictures: right after an update the first page can
    // load while Render still answers some files with an error page — that
    // showed a page with no styling. Retry a few times, and keep the last good
    // copy of each file (any version) to fall back on.
    event.respondWith((async () => {
      for (let i = 0; i < 4; i++) {
        try {
          const res = await fetch(req);
          if (res.ok) {
            const copy = res.clone();
            caches.open(CACHE).then((c) => c.put(url.pathname, copy)).catch(() => {});
            return res;
          }
          if (res.status === 404) return res;
        } catch (_) { /* not answering yet */ }
        await new Promise((r) => setTimeout(r, 1500 * (i + 1)));
      }
      return (await caches.match(url.pathname)) || fetch(req);
    })());
    return;
  }
  if (req.mode !== 'navigate' || req.method !== 'GET' || url.origin !== self.location.origin) return;
  event.respondWith((async () => {
    try {
      const res = await fetch(req);
      if (res.status === 502 || res.status === 503 || res.status === 504) {
        // The app sends its own 502s too (e.g. a photo that failed to load).
        // Only treat it as an update when the server itself isn't answering.
        if (await serverUp()) return res;
        return updatingPage();
      }
      return res;
    } catch (_) {
      // No answer at all (server restarting, or this device is offline —
      // the page itself tells the two apart).
      return updatingPage();
    }
  })());
});

// ── Notifications (subscription reminders), even when Mémoire is closed ──────
self.addEventListener('push', (event) => {
  let d = {};
  try { d = event.data ? event.data.json() : {}; } catch (_) { d = { body: event.data && event.data.text() }; }
  event.waitUntil(self.registration.showNotification(d.title || 'Mémoire', {
    body: d.body || '',
    icon: d.icon || '/img/icon-192.png',
    badge: '/img/favicon-32.png',
    tag: d.tag || undefined,
    renotify: !!d.tag,
    data: { url: d.url || '/subscriptions' },
  }));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = new URL((event.notification.data && event.notification.data.url) || '/subscriptions', self.location.origin).href;
  event.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const same = wins.find((w) => w.url.startsWith(self.location.origin));
    if (same) { await same.focus(); if ('navigate' in same) return same.navigate(url); return null; }
    return self.clients.openWindow(url);
  })());
});
