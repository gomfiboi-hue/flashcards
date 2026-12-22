/* Keeps the whole app on the device, so that it opens without a connection. The name changes with every build. */
const NAME = 'flashcards-c84f8994467b', FILES = ["./", "app.css", "app.js", "app.webmanifest", "content.js", "editors.js", "engine.js", "icon-180.png", "icon-192.png", "icon-512.png", "importer.js", "off.css", "off.js", "starter.js", "vendor/fsrs.js", "vendor/gabarito.woff2", "vendor/katex/auto-render.min.js", "vendor/katex/fonts/KaTeX_AMS-Regular.woff2", "vendor/katex/fonts/KaTeX_Caligraphic-Bold.woff2", "vendor/katex/fonts/KaTeX_Caligraphic-Regular.woff2", "vendor/katex/fonts/KaTeX_Fraktur-Bold.woff2", "vendor/katex/fonts/KaTeX_Fraktur-Regular.woff2", "vendor/katex/fonts/KaTeX_Main-Bold.woff2", "vendor/katex/fonts/KaTeX_Main-BoldItalic.woff2", "vendor/katex/fonts/KaTeX_Main-Italic.woff2", "vendor/katex/fonts/KaTeX_Main-Regular.woff2", "vendor/katex/fonts/KaTeX_Math-BoldItalic.woff2", "vendor/katex/fonts/KaTeX_Math-Italic.woff2", "vendor/katex/fonts/KaTeX_SansSerif-Bold.woff2", "vendor/katex/fonts/KaTeX_SansSerif-Italic.woff2", "vendor/katex/fonts/KaTeX_SansSerif-Regular.woff2", "vendor/katex/fonts/KaTeX_Script-Regular.woff2", "vendor/katex/fonts/KaTeX_Size1-Regular.woff2", "vendor/katex/fonts/KaTeX_Size2-Regular.woff2", "vendor/katex/fonts/KaTeX_Size3-Regular.woff2", "vendor/katex/fonts/KaTeX_Size4-Regular.woff2", "vendor/katex/fonts/KaTeX_Typewriter-Regular.woff2", "vendor/katex/katex.min.css", "vendor/katex/katex.min.js", "vendor/katex/mhchem.min.js", "vendor/purify.min.js", "web-store.js", "web-sync.js", "web.css"];
self.addEventListener('install', e => e.waitUntil((async () => {
  const c = await caches.open(NAME); await c.addAll(FILES.map(f => new Request(f, {cache: 'reload'}))); await self.skipWaiting();
})()));
self.addEventListener('activate', e => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k.startsWith('flashcards-') && k !== NAME) await caches.delete(k);
  await self.clients.claim();
})()));
function picture(id) {
  return new Promise(ok => {
    const none = () => ok(new Response('', {status: 404})), q = indexedDB.open('flashcards-device');
    q.onupgradeneeded = () => q.transaction.abort(); // the page makes it, not this
    q.onerror = none; q.onsuccess = () => {
      const d = q.result; try { const g = d.transaction('pics').objectStore('pics').get(id); g.onerror = none; g.onsuccess = () => { d.close(); const f = g.result; f ? ok(new Response(f.bytes, {headers: {'Content-Type': f.type, 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'"}})) : none(); }; } catch { d.close(); none(); }
    };
  });
}
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url); if (e.request.method !== 'GET' || u.origin !== location.origin) return;
  if (u.pathname.startsWith('/_blob/')) return e.respondWith(picture(u.pathname.slice(7)));
  if (!u.href.startsWith(self.registration.scope)) return;
  e.respondWith((async () => (await (await caches.open(NAME)).match(e.request.mode === 'navigate' ? './' : e.request, {ignoreSearch: true})) || fetch(e.request))());
});
