// Minimal service worker so the browser treats the viewer as an installable app.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', () => {});   // network-only: nothing cached, nothing can go stale
