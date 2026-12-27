# BiDilim

Yapay zeka destekli yemek analizi ve gıda güvenliği uygulaması (TÜBİTAK projesi).

**Canlı site:** https://luminous-kangaroo-92e2e0.netlify.app

## Özellikler

- **Etiket Analizi (kural tabanlı):** İçindekiler metninde gizli süt ve glüten türevlerini bulur; 100 g'daki şeker (> 22,5 g), tuz (> 1,5 g) ve doymuş yağ (> 5 g) için NHS sınırlarına göre düşük/orta/yüksek değerlendirir; E-kodlarını listeler.
- **Yemek Fotoğrafı Analizi:** Fotoğraftan kalori, protein, yağ, karbonhidrat, lif ve tuz tahmini.
- **Canlı Kamera Asistanı:** Kameraya tutulan yemeği anlık ve sesli yorumlar; sesli soru-cevap.
- **Diyet / Protein Programı:** Mifflin-St Jeor denklemiyle günlük enerji ve makro hedefleri; sporcular için yüksek proteinli program; yapay zeka ile örnek menü.
- Kullanıcı profili (alerji, diyabet, hipertansiyon), telefona uygulama olarak yüklenebilir (PWA), mobil uyumlu.

## Yapı

| Dosya | Görevi |
|---|---|
| `index.html` | Uygulamanın tamamı (HTML, CSS, JavaScript) |
| `netlify/functions/ai.mjs` | Sunucu fonksiyonu: NVIDIA Inkling 2 Mini (yedek: Netlify AI Gateway üzerinden Claude Haiku 5.5) |
| `ai-config.json` | Yapay zekanın talimatı ve yanıt şablonları |
| `manifest.webmanifest`, `sw.js`, `icons/` | Uygulama olarak yükleme ve çevrimdışı çalışma |
| `netlify.toml`, `_headers` | Netlify ayarları |

Kodda API anahtarı yoktur. Netlify'da yapay zeka, Netlify ortam değişkeni `NVIDIA_API_KEY` ile NVIDIA'nın Inkling 2 Mini modeliyle çalışır; bu değişken yoksa AI Gateway'in verdiği anahtarla Claude'a döner.
İsteyen kullanıcı Ayarlar'dan kendi Anthropic anahtarını girebilir; bu anahtar yalnızca kendi tarayıcısında saklanır.

Testler: tarayıcı konsolunda `runTests()`. Yayınlama adımları: [YAYINLAMA.md](YAYINLAMA.md).

> Yapay zeka değerleri tahminidir; tıbbi tavsiye yerine geçmez.

## Türk ürünleri listesi

`products-tr.json` dosyası [Open Food Facts](https://world.openfoodfacts.org) verisinden (27 Aralık 2026) ayrılmıştır ve [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/) lisansıyla paylaşılır. Türkiye'de satılan ya da barkodu 868/869 ile başlayan 18.520 ürün içerir. Veriler gönüllülerce girilmiştir; ürünlerin yaklaşık dörtte birinde içindekiler listesi vardır ve bunların çoğu Türkçe değildir. Bu ürünlerde uygulama alerjeni "bilinmiyor" olarak gösterir.
