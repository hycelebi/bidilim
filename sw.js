// BiDilim service worker: uygulama dosyalarını önbelleğe alır, internet yokken de açılmasını sağlar.
// Uygulamayı güncellediğinizde CACHE adındaki sürüm numarasını artırın (v1 → v2).
const CACHE = "bidilim-v31";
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
  event.waitUntil(caches.open(CACHE).then(async c => {
    await c.addAll(ASSETS);
    await c.add("./products-tr.json").catch(() => {});   // büyük liste inemezse uygulama yine kurulsun
  }).then(() => self.skipWaiting()));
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

/* ---------- Dolabım: son tüketim bildirimleri ---------- */
// Sayfa ile service worker'ın ortak küçük deposu (localStorage'ı service worker okuyamaz).
function sharedStore(mode, run) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open("bidilim", 1);
    open.onupgradeneeded = () => open.result.createObjectStore("kv");
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result, tx = db.transaction("kv", mode), req = run(tx.objectStore("kv"));
      tx.oncomplete = () => { db.close(); resolve(req.result); };
      tx.onerror = tx.onabort = () => { db.close(); reject(tx.error); };
    };
  });
}
const sharedGet = key => sharedStore("readonly", s => s.get(key));
const sharedSet = (key, value) => sharedStore("readwrite", s => s.put(value, key));

function daysLeft(date) {
  const [y, m, d] = date.split("-").map(Number), n = new Date();
  return Math.round((new Date(y, m - 1, d) - new Date(n.getFullYear(), n.getMonth(), n.getDate())) / 864e5);
}

async function checkFridge() {
  if (!self.registration || Notification.permission !== "granted") return;
  const due = ((await sharedGet("fridge-items")) || []).map(x => ({ ...x, left: daysLeft(x.date) })).filter(x => x.left >= -1 && x.left <= 2).sort((a, b) => a.left - b.left);
  if (!due.length) return;
  // Aynı gün aynı ürünler için ikinci kez bildirim gösterme.
  const sign = new Date().toDateString() + "|" + due.map(x => x.id).sort().join(",");
  if ((await sharedGet("fridge-last")) === sign) return;
  const when = d => d < 0 ? "tarihi geçti" : d === 0 ? "bugün son gün" : d === 1 ? "yarın son gün" : d + " gün kaldı";
  await self.registration.showNotification(due.length === 1 ? due[0].name + ": " + when(due[0].left) : due.length + " ürünün tarihi yaklaştı", {
    body: due.length === 1 ? "Dolabım'da ayrıntıyı gör." : due.slice(0, 4).map(x => x.name + ": " + when(x.left)).join("\n"),
    icon: "./icons/icon-192.png", tag: "bidilim-fridge", lang: "tr"
  });
  await sharedSet("fridge-last", sign);
}

self.addEventListener("message", event => { if (event.data && event.data.type === "fridge-check") event.waitUntil(checkFridge()); });
self.addEventListener("periodicsync", event => { if (event.tag === "fridge-check") event.waitUntil(checkFridge()); });
self.addEventListener("notificationclick", event => {
  event.notification.close();
  event.waitUntil(self.clients.matchAll({ type: "window" }).then(list =>
    list.length ? list[0].navigate("./#fridge").then(c => (c || list[0]).focus()) : self.clients.openWindow("./#fridge")));
});
