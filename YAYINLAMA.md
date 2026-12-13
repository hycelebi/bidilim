# BiDilim'i Herkese Açık Yayınlama ve Uygulama Olarak Yükleme

## 1. Yüklenecek dosyalar

Yalnızca şunları yükleyin (klasör yapısı aynen korunmalı):

```
index.html
manifest.webmanifest
sw.js
_headers          (yalnızca Netlify için; dosya türü ve önbellek ayarı)
netlify.toml      (yalnızca Netlify için; sunucu fonksiyonunun yeri)
ai-config.json    (sunucu yapay zekasının talimatı ve yanıt şablonları)
netlify/
  functions/
    ai.mjs        (sunucu fonksiyonu: Netlify AI Gateway → Claude)
icons/
  icon-192.png
  icon-512.png
  icon-maskable-512.png
  apple-touch-icon.png
```

`.claude` klasörünü ve bu rehberi yüklemenize gerek yok. Hazır kopya: `bidilim-netlify` klasörü.

> **Önemli:** API anahtarınızı asla kodun içine yazmayın. Yayınlanan dosyaları herkes görebilir.
> Netlify'da anahtara gerek yoktur: sunucu fonksiyonu Netlify AI Gateway'i kullanır, anahtarı Netlify kendisi verir.
> İsteyen kullanıcı yine **Ayarlar**'dan kendi Anthropic anahtarını girebilir; o anahtar yalnızca kendi tarayıcısında saklanır.

## 2. Yöntem A — GitHub Pages (ücretsiz, kalıcı, önerilen)

1. https://github.com adresinde ücretsiz bir hesap açın.
2. Sağ üstteki **+** → **New repository**.
   - Repository name: `bidilim`
   - **Public** seçili olsun (ücretsiz planda Pages için gerekli).
   - **Create repository**.
3. Açılan sayfada **uploading an existing file** bağlantısına tıklayın.
   Yukarıdaki dosyaları ve `icons` klasörünü sürükleyip bırakın, ardından **Commit changes**.
4. Depoda **Settings** → soldan **Pages**.
   - Source: **Deploy from a branch**
   - Branch: **main**, klasör: **/(root)** → **Save**.
5. Birkaç dakika sonra aynı sayfada adresiniz görünür:
   `https://KULLANICI-ADINIZ.github.io/bidilim/`

Bu adres https olduğu için telefonda canlı kamera da çalışır.

## 3. Yöntem B — Netlify (sürükle-bırak)

1. https://app.netlify.com adresinde hesap açın.
2. **Add new site** → **Deploy manually**.
3. Yukarıdaki dosyaların bulunduğu klasörü sayfaya sürükleyin.
4. Size `https://xxxx.netlify.app` biçiminde bir adres verilir. Site ayarlarından adı değiştirebilirsiniz.

> Sürükle-bırak yayında Netlify derleme yapmaz; bu yüzden **sunucu fonksiyonu (anahtarsız yapay zeka) çalışmayabilir**.
> Site yine açılır, ama yapay zeka için kullanıcıların kendi anahtarını girmesi gerekir. Anahtarsız yapay zeka için Yöntem C'yi kullanın.

## 3b. Yöntem C — Netlify + GitHub (anahtarsız yapay zeka, önerilen)

Netlify AI Gateway yalnızca Netlify'ın derlediği sitelerde, sunucu fonksiyonu içinden çalışır. Bilgisayarınıza bir şey kurmanız gerekmez:

1. GitHub'da yeni bir depo açın (ör. `bidilim`; Public veya Private olabilir).
2. **uploading an existing file** → `bidilim-netlify` klasörünün **içindekileri** sürükleyin
   (`netlify` klasörü ve `netlify.toml` dahil) → **Commit changes**.
3. Netlify'da **Add new project** → **Import an existing project** → **GitHub** → `bidilim` deposunu seçin.
   Build command boş kalsın, Publish directory `.` olsun (netlify.toml bunu zaten söyler) → **Deploy**.
4. Yayınlandıktan sonra sitede **Fotoğraf Analizi**'ni deneyin. Ayarlar ekranında
   "site sunucusu kullanılıyor (Claude Haiku 5.5)" yazar.

Bilmeniz gerekenler:
- Kullanım Netlify kredinizden düşer (ücretsiz planda ayda 300 kredi, sınır dolunca durur; 1 dolar = 180 kredi).
  Claude Haiku 5.5 çok ucuzdur: bir fotoğraf analizi tahminen 0,1–0,5 kredi tutar (gerçek tüketimi Netlify panelindeki kullanım ekranından izleyin).
- Kredi biterse uygulama "Sitenin yapay zeka kredisi bitti" der; kural tabanlı Etiket Analizi ve Program her zaman çalışır.
- Kötüye kullanıma karşı: model ve talimat sunucuda sabittir, kişi başı dakikada 12 istek sınırı vardır,
  canlı kamera sunucu modunda en sık 10 saniyede bir yorum yapar.
- `index.html` içindeki talimatı veya şemaları değiştirirseniz `ai-config.json`'u da güncelleyin.
  Kontrol: sitede tarayıcı konsolunda `await runConfigCheck()` → "güncel ✓".

## 4. Uygulama olarak yükleme (telefon ve bilgisayar)

Site yayınlandıktan sonra adresi açın:

| Cihaz | Nasıl yüklenir |
|---|---|
| **Android (Chrome)** | Ana menüdeki **📲 Uygulamayı Yükle** düğmesi ya da Chrome menüsü → **Uygulamayı yükle / Ana ekrana ekle** |
| **iPhone / iPad (Safari)** | **Paylaş** düğmesi → **Ana Ekrana Ekle** (uygulama içinde bu yönerge de gösterilir) |
| **Bilgisayar (Chrome / Edge)** | Adres çubuğunun sağındaki yükleme simgesi ya da **📲 Uygulamayı Yükle** düğmesi |

Yüklenen uygulama kendi simgesiyle, tarayıcı çubuğu olmadan tam ekran açılır.
İnternet yokken de açılır; etiket analizi ve diyet programı hesaplaması internetsiz çalışır.
Yapay zeka özellikleri (fotoğraf, canlı kamera, menü) internet gerektirir.

## 5. Güncelleme yapınca

1. Değişen dosyaları aynı yere tekrar yükleyin (GitHub'da **Add file → Upload files**).
2. `sw.js` dosyasının başındaki sürümü artırın: `const CACHE = "bidilim-v2";`
   Böylece yüklü uygulamalar yeni sürümü alır.

## 6. Sonraki seçenekler

- **Ortak API anahtarı:** Sunum veya sınıf kullanımında herkesin kendi anahtarını girmesi zor olabilir.
  Anahtarı gizli tutan küçük bir ara sunucu (proxy) eklenerek tek anahtarla kullanılabilir. Bu ayrı bir adım olarak yapılabilir.
- **Google Play Store:** Bu uygulama (PWA), PWABuilder (https://www.pwabuilder.com) gibi araçlarla Play Store paketine dönüştürülebilir.
  Bunun için bir Google Play geliştirici hesabı gerekir.
