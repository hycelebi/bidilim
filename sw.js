// BiDilim service worker: uygulama dosyalarını önbelleğe alır, internet yokken de açılmasını sağlar.
// Uygulamayı güncellediğinizde CACHE adındaki sürüm numarasını artırın (v1 → v2).
const CACHE = "bidilim-v25";
const ASSETS = [
  "./",
  "./index.html",
  "./manifest.webmanifest",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./icons/icon-maskable-512.png",
  "./icons/apple-touch-icon.png"
];

self.addEventListener("install", event => {
  event.waitUntil(caches.open(CACHE).then(c => c.addAll(ASSETS)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", event => {
  const req = event.request;
  const url = new URL(req.url);
  // Yalnızca kendi dosyalarımız; yapay zeka API'si ve dış kütüphaneler her zaman ağdan gelir.
  if (req.method !== "GET" || url.origin !== self.location.origin) return;

  if (req.mode === "navigate") {
    // Sayfa: önce ağ (güncel sürüm), ağ yoksa önbellek
    event.respondWith(
      fetch(req)
        .then(async res => {
          // Barındırma "site kapalı" ya da hata sayfası verirse sağlam kopyanın üzerine yazma; kayıtlı uygulamayı aç.
          const ours = res.ok && (await res.clone().text()).includes("<title>BiDilim");
          if (!ours) return (await caches.match("./index.html")) || res;
          const copy = res.clone();
          caches.open(CACHE).then(c => c.put("./index.html", copy));
          return res;
        })
        .catch(() => caches.match("./index.html"))
    );
    return;
  }
  // Diğer dosyalar: önce önbellek
  event.respondWith(caches.match(req).then(hit => hit || fetch(req)));
});
