// BiDilim yapay zeka sunucu fonksiyonu — Netlify AI Gateway üzerinden Claude.
//
// Netlify bu fonksiyona ANTHROPIC_API_KEY ve ANTHROPIC_BASE_URL değişkenlerini otomatik verir
// (AI Gateway). Anahtar hiçbir zaman tarayıcıya gitmez.
//
// Güvenlik: Bu uç nokta herkese açıktır. Kötüye kullanımı sınırlamak için:
//   - Model, sistem talimatı, şema, effort ve max_tokens sunucuda sabittir (ai-config.json);
//     tarayıcı yalnızca işin türünü (kind) ve içeriği (en fazla 1 JPEG + kısa metin) gönderir.
//   - Görsel ve metin boyutu sınırlıdır.
//   - IP başına dakikada en fazla RATE_MAX istek (sunucu örneği başına, yaklaşık bir sınırdır).
//
// Not: Bağımlılık gerektirmemesi için Anthropic SDK yerine, Netlify belgelerindeki REST örneği
// (fetch + /v1/messages) kullanıldı.

import cfg from "../../ai-config.json" with { type: "json" };

const MAX_IMAGE_B64 = 2_000_000;   // ~1,5 MB JPEG (uygulama ~150 KB gönderir)
const MAX_TEXT_CHARS = 4000;
const RATE_WINDOW_MS = 60_000;
const RATE_MAX = 12;

const hits = new Map();

function env(name) {
  const fromNetlify = globalThis.Netlify?.env?.get?.(name);
  return fromNetlify ?? globalThis.process?.env?.[name];
}

function json(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }
  });
}

function isRateLimited(ip, now = Date.now()) {
  const list = (hits.get(ip) || []).filter(t => now - t < RATE_WINDOW_MS);
  if (list.length >= RATE_MAX) { hits.set(ip, list); return true; }
  list.push(now);
  hits.set(ip, list);
  if (hits.size > 5000) hits.clear(); // bellek koruması
  return false;
}

// İçeriği doğrular ve yalnızca izin verilen alanlarla yeniden kurar.
function sanitizeContent(content, kindCfg) {
  if (!Array.isArray(content) || content.length === 0 || content.length > 3) return { error: "İçerik geçersiz." };
  let images = 0, textChars = 0;
  const clean = [];
  for (const b of content) {
    if (b && b.type === "image") {
      const s = b.source;
      if (!s || s.type !== "base64" || s.media_type !== "image/jpeg" || typeof s.data !== "string"
          || s.data.length === 0 || s.data.length > MAX_IMAGE_B64 || !/^[A-Za-z0-9+/]+={0,2}$/.test(s.data)) {
        return { error: "Görsel geçersiz veya çok büyük." };
      }
      images++;
      clean.push({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: s.data } });
    } else if (b && b.type === "text" && typeof b.text === "string") {
      textChars += b.text.length;
      clean.push({ type: "text", text: b.text });
    } else {
      return { error: "Desteklenmeyen içerik." };
    }
  }
  if (images > kindCfg.maxImages) return { error: "Bu işlem için çok fazla görsel gönderildi." };
  if (textChars === 0 || textChars > MAX_TEXT_CHARS) return { error: "Metin boş ya da çok uzun." };
  return { content: clean };
}

export default async (req, context) => {
  if (req.method !== "POST") return json(405, { error: "Yalnızca POST isteği kabul edilir." });

  const ip = context?.ip || req.headers.get("x-nf-client-connection-ip") || "bilinmiyor";
  if (isRateLimited(ip)) return json(429, { error: "Çok sık istek gönderildi. Bir dakika sonra tekrar deneyin." });

  let body;
  try { body = await req.json(); } catch { return json(400, { error: "Geçersiz istek." }); }

  const kindCfg = cfg.kinds[body?.kind];
  if (!kindCfg || !Object.prototype.hasOwnProperty.call(cfg.kinds, body.kind)) {
    return json(400, { error: "Bilinmeyen işlem türü." });
  }
  const checked = sanitizeContent(body.content, kindCfg);
  if (checked.error) return json(400, { error: checked.error });

  const apiKey = env("ANTHROPIC_API_KEY");
  const baseUrl = (env("ANTHROPIC_BASE_URL") || "https://api.anthropic.com").replace(/\/+$/, "");
  if (!apiKey) return json(503, { error: "Sunucu yapay zekası bu sitede etkin değil (AI Gateway kapalı)." });

  let res;
  try {
    res = await fetch(`${baseUrl}/v1/messages`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": apiKey,
        "anthropic-version": "2023-06-01"
      },
      body: JSON.stringify({
        model: cfg.model,
        max_tokens: kindCfg.max_tokens,
        system: cfg.system,
        output_config: { effort: kindCfg.effort, format: { type: "json_schema", schema: kindCfg.schema } },
        messages: [{ role: "user", content: checked.content }]
      })
    });
  } catch (err) {
    console.error("AI isteği gönderilemedi:", err?.message);
    return json(502, { error: "Yapay zeka hizmetine ulaşılamadı. Biraz sonra tekrar deneyin." });
  }

  const data = await res.json().catch(() => null);
  if (!res.ok) {
    console.error("AI hata yanıtı:", res.status, data?.error?.type, data?.error?.message);
    if (res.status === 429) return json(429, { error: "Yapay zeka kullanım sınırına ulaşıldı. Biraz sonra tekrar deneyin." });
    if (res.status === 402 || res.status === 403) return json(503, { error: "Sitenin yapay zeka kredisi bitti veya erişim kapalı. Ayarlar'dan kendi anahtarınızı girebilirsiniz." });
    return json(502, { error: "Yapay zeka hizmeti hata verdi (" + res.status + "). Lütfen tekrar deneyin." });
  }

  if (data?.stop_reason === "refusal") return json(422, { error: "Yapay zeka bu isteği yanıtlamayı reddetti." });
  if (data?.stop_reason === "max_tokens") return json(502, { error: "Yanıt yarıda kesildi. Tekrar deneyin." });

  const text = (data?.content || []).filter(b => b.type === "text").map(b => b.text).join("");
  try {
    return json(200, { data: JSON.parse(text) });
  } catch {
    return json(502, { error: "Yapay zeka yanıtı okunamadı. Tekrar deneyin." });
  }
};

export const config = {
  path: "/api/ai",
  method: ["POST"]
};
