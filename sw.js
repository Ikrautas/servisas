// Kad programa atsidarytų be interneto. Keičiant puslapį, čia atnaujinami ir numeriai (?v=).
const CACHE = 'servisas-8';
const SHELL = ['./', 'style.css?v=6', 'app.js?v=8', 'config.js', 'manifest.webmanifest', 'icon-512.png', 'apple-touch-icon.png'];
const LIBS = [
  'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.45.4/dist/umd/supabase.js',
  'https://cdn.jsdelivr.net/npm/@fontsource-variable/roboto@5.2.5/files/roboto-latin-wght-normal.woff2',
  'https://cdn.jsdelivr.net/npm/@fontsource-variable/roboto@5.2.5/files/roboto-latin-ext-wght-normal.woff2',
];
// Įrašoma viskas arba nieko, todėl be ryšio niekada neatsidaro skirtingų versijų mišinys.
addEventListener('install', (e) => e.waitUntil((async () => {
  await (await caches.open(CACHE)).addAll([...SHELL.map((u) => new Request(u, { cache: 'reload' })), ...LIBS]);
  await skipWaiting();
})()));
addEventListener('activate', (e) => e.waitUntil((async () => {
  for (const key of await caches.keys()) if (key.startsWith('servisas-') && key !== CACHE) await caches.delete(key);
  await clients.claim();
})()));
// Duomenų (Supabase) užklausos neliečiamos ir čia nesaugomos.
addEventListener('fetch', (e) => {
  const { request } = e;
  if (request.method !== 'GET') return;
  if (LIBS.includes(request.url)) return e.respondWith(caches.match(request.url).then((hit) => hit ?? fetch(request)));
  if (new URL(request.url).origin !== location.origin) return;
  e.respondWith((async () => {
    const saved = await caches.match(request.mode === 'navigate' ? './' : request, { ignoreVary: true });
    if (!saved) return fetch(request);
    // Su ryšiu visada naujausia versija, be ryšio ar jam strigus – išsaugota.
    return Promise.race([
      fetch(request).then((r) => (r.ok ? r : saved), () => saved),
      new Promise((done) => setTimeout(done, 4000, saved)),
    ]);
  })());
});
