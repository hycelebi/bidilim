// BiDilim yapay zeka sunucu fonksiyonu.
//
// Hangi model kullanılır?
//   1) Netlify'da NVIDIA_API_KEY ortam değişkeni tanımlıysa: NVIDIA'nın ücretsiz uç noktasındaki
//      Inkling 2 Mini (thinkingmachines/inkling-2-mini; OpenAI uyumlu /v1/chat/completions).
//   2) Tanımlı değilse: Netlify AI Gateway üzerinden Claude (ANTHROPIC_API_KEY ve
//      ANTHROPIC_BASE_URL değişkenlerini Netlify otomatik verir).
// Anahtarlar yalnızca Netlify ortam değişkenlerindedir; koda yazılmaz, tarayıcıya hiç gitmez.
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

  if (body?.kind === "image") return generateImage(body.prompt);

  const kindCfg = cfg.kinds[body?.kind];
  if (!kindCfg || !Object.prototype.hasOwnProperty.call(cfg.kinds, body.kind)) {
    return json(400, { error: "Bilinmeyen işlem türü." });
  }
  const checked = sanitizeContent(body.content, kindCfg);
  if (checked.error) return json(400, { error: checked.error });

  const nvidiaKey = env("NVIDIA_API_KEY");
  const apiKey = env("ANTHROPIC_API_KEY");
  if (!nvidiaKey && !apiKey) return json(503, { error: "Sunucu yapay zekası bu sitede etkin değil (AI Gateway kapalı)." });
  if (!apiKey) return callNvidia(nvidiaKey, body.kind, kindCfg, checked.content);
  if (!nvidiaKey) return callAnthropic(apiKey, body.kind, kindCfg, checked.content, TOTAL_MS);
  return raceProviders(nvidiaKey, apiKey, body.kind, kindCfg, checked.content);
};

// Önce NVIDIA denenir (fotoğrafta Claude ile aynı anda başlar: hedgeImageMs). hedgeMs içinde yanıt gelmezse (ya da hata gelirse) Claude da başlatılır;
// ilk başarılı yanıt kullanılır, diğer istek iptal edilir. Böylece yavaş NVIDIA kullanıcıyı bekletmez.
const TOTAL_MS = 28_000;  // Netlify isteği 30 sn'de keser
async function raceProviders(nvidiaKey, apiKey, kind, kindCfg, content) {
  const started = Date.now();
  const nvCtrl = new AbortController(), clCtrl = new AbortController();
  const hasImage = content.some(b => b.type === "image");
  // Yazıda NVIDIA kota hatasında (429) Claude'a geçilmez. Fotoğrafta Claude zaten çalışıyor: NVIDIA'nın hatası onu durdurmaz.
  const usable = (r, who) => who === "nvidia" ? (hasImage ? r.status === 200 : r.status < 500) : r.status < 500 && r.status !== 429;
  let wake;
  const nvDone = callNvidia(nvidiaKey, kind, kindCfg, content, nvCtrl.signal).then(r => { if (!usable(r, "nvidia")) wake(); return r; });
  const hedge = new Promise(resolve => { wake = resolve; });
  const timer = setTimeout(() => wake(), (hasImage ? cfg.hedgeImageMs : cfg.hedgeMs) ?? 3000);
  const clDone = hedge.then(() => clCtrl.signal.aborted ? null
    : callAnthropic(apiKey, kind, kindCfg, content, TOTAL_MS - (Date.now() - started), clCtrl.signal));
  try {
    const first = await Promise.race([nvDone.then(r => ["nvidia", r]), clDone.then(r => ["claude", r])]);
    if (usable(first[1], first[0])) return tag(first, started);
    const other = first[0] === "nvidia" ? ["claude", await clDone] : ["nvidia", await nvDone];
    return tag(usable(other[1], other[0]) ? other : first[0] === "claude" ? first : other, started);
  } finally {
    clearTimeout(timer);
    nvCtrl.abort(); clCtrl.abort(); wake();
  }
}
function tag([name, res], started) {
  res.headers.set("x-bidilim-ai", name + ";" + (Date.now() - started) + "ms");
  return res;
}

// thinking: false → Claude cevaptan önce uzun düşünmez; yanıt çok daha çabuk gelir.
async function callAnthropic(apiKey, kind, kindCfg, content, timeoutMs, signal, noThinking = cfg.thinking === false) {
  const started = Date.now();
  const baseUrl = (env("ANTHROPIC_BASE_URL") || "https://api.anthropic.com").replace(/\/+$/, "");
  const limit = AbortSignal.timeout(Math.max(1000, timeoutMs));

  let res;
  try {
    res = await fetch(`${baseUrl}/v1/messages`, {
      method: "POST",
      signal: signal ? AbortSignal.any([signal, limit]) : limit,
      headers: {
        "content-type": "application/json",
        "x-api-key": apiKey,
        "anthropic-version": "2023-06-01"
      },
      body: JSON.stringify({
        model: cfg.model,
        max_tokens: kindCfg.max_tokens,
        ...(noThinking ? { thinking: { type: "disabled" } } : {}),
        system: cfg.system,
        output_config: { effort: kindCfg.effort, format: { type: "json_schema", schema: kindCfg.schema } },
        messages: [{ role: "user", content }]
      })
    });
  } catch (err) {
    if (limit.aborted) return json(504, { error: "Yapay zeka zamanında yanıt veremedi. Tekrar deneyin." });
    if (!signal?.aborted) console.error("AI isteği gönderilemedi:", err?.message);
    return json(502, { error: "Yapay zeka hizmetine ulaşılamadı. Biraz sonra tekrar deneyin." });
  }

  const data = await res.json().catch(() => null);
  if (!res.ok) {
    console.error("AI hata yanıtı:", res.status, data?.error?.type, data?.error?.message);
    // Hızlı kip kabul edilmezse bir kez normal kiple dene.
    if (res.status === 400 && noThinking && !signal?.aborted) return callAnthropic(apiKey, kind, kindCfg, content, timeoutMs - (Date.now() - started), signal, false);
    if (res.status === 429) return json(429, { error: "Yapay zeka kullanım sınırına ulaşıldı. Biraz sonra tekrar deneyin." });
    if (res.status === 402 || res.status === 403) return json(503, { error: "Sitenin yapay zeka kredisi bitti veya erişim kapalı. Ayarlar'dan kendi anahtarınızı girebilirsiniz." });
    return json(502, { error: "Yapay zeka hizmeti hata verdi (" + res.status + "). Lütfen tekrar deneyin." });
  }

  if (data?.stop_reason === "refusal") return json(422, { error: "Yapay zeka bu isteği yanıtlamayı reddetti." });
  if (data?.stop_reason === "max_tokens") return json(502, { error: "Yanıt yarıda kesildi. Tekrar deneyin." });

  const text = (data?.content || []).filter(b => b.type === "text").map(b => b.text).join("");
  let out;
  try { out = JSON.parse(text); }
  catch { return json(502, { error: "Yapay zeka yanıtı okunamadı. Tekrar deneyin." }); }
  if (isHollow(kind, out)) {
    console.error("Claude içi boş yanıt verdi:", kind, JSON.stringify(out).slice(0, 200));
    return json(502, { error: "Yapay zeka görüntüyü yorumlayamadı. Tekrar deneyin." });
  }
  return json(200, { data: out });
}

// ---------- NVIDIA (Inkling 2 Mini) ----------

// Claude biçimindeki içeriği OpenAI uyumlu biçime çevirir.
export function toOpenAIContent(content) {
  return content.map(b => b.type === "image"
    ? { type: "image_url", image_url: { url: "data:image/jpeg;base64," + b.source.data } }
    : { type: "text", text: b.text });
}

// Model yanıtından JSON'u çıkarır (olası <think> bölümü veya ```json çiti temizlenir).
export function extractJson(text) {
  let t = String(text || "").replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
  const fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(t);
  if (fence) t = fence[1].trim();
  try { return JSON.parse(t); } catch {}
  const a = t.indexOf("{"), b = t.lastIndexOf("}");
  if (a >= 0 && b > a) return JSON.parse(t.slice(a, b + 1));
  throw new Error("JSON yok");
}

// Bazı yanıtlarda satır sonu metnin içine "\\n" olarak (ters eğik çizgi + n) yazılıyor; gerçek satır sonuna çevir.
export function fixEscapes(v) {
  if (typeof v === "string") return v.replace(/\\r\\n|\\n/g, "\n").replace(/\\t/g, " ").replace(/\\"/g, '"');
  if (Array.isArray(v)) return v.map(fixEscapes);
  if (v && typeof v === "object") { const o = {}; for (const k of Object.keys(v)) o[k] = fixEscapes(v[k]); return o; }
  return v;
}

// Model bazen görüntüye bakmadan şemayı yer tutucu değerlerle doldurur (ör. ad "x", tüm değerler 0, boş yorum).
// Böyle "içi boş" bir yanıt kabul edilmez; sıradaki model (en sonda Claude) denenir.
export function isHollow(kind, out) {
  if (!out || typeof out !== "object") return true;
  const names = Array.isArray(out.items) ? out.items.map(it => String(it?.name || "").trim()) : [];
  const badName = names.some(n => n.length < 2);
  if (kind === "live") return !String(out.speech || "").trim() || badName;
  if (kind === "food") return out.is_food !== false && badName;
  if (kind === "ask") return !String(out.answer || "").trim();
  return false;
}

// NVIDIA'da sırayla denenecek modeller: ilki Inkling 2 Mini, hata verirse yedekler.
// Yedek modellerde yapılandırılmış çıktı desteği olmayabilir; şema talimata yazılır, JSON ayıklanır.
const RETRYABLE = new Set([404, 408, 409, 500, 502, 503, 504]);
const NVIDIA_BUDGET_MS = 24_000; // Netlify'ın 30 sn sınırının altında kal

async function nvidiaOnce(apiKey, m, kind, kindCfg, content, timeoutMs, signal) {
  const structured = m.structured !== false;
  const system = structured ? cfg.system
    : cfg.system + "\n\nYanıtını YALNIZCA aşağıdaki JSON şemasına uyan tek bir JSON nesnesi olarak ver; başka metin yazma.\nŞema: "
      + JSON.stringify(kindCfg.schema);
  const body = {
    model: m.model,
    max_tokens: kindCfg.max_tokens,
    stream: false,
    messages: [{ role: "system", content: system }, { role: "user", content: toOpenAIContent(content) }]
  };
  if (m.effort !== false) body.reasoning_effort = cfg.nvidia.effort?.[kind] || kindCfg.effort;
  if (structured) body.response_format = { type: "json_schema", json_schema: { name: "bidilim_" + kind, strict: true, schema: kindCfg.schema } };
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  const stop = () => ctrl.abort();
  signal?.addEventListener("abort", stop);
  try {
    const res = await fetch(cfg.nvidia.url, {
      method: "POST", signal: ctrl.signal,
      headers: { "content-type": "application/json", "accept": "application/json", "authorization": "Bearer " + apiKey },
      body: JSON.stringify(body)
    });
    const data = await res.json().catch(() => null);
    return { res, data };
  } catch (err) {
    return { error: err?.name === "AbortError" ? "timeout" : (err?.message || "network") };
  } finally { clearTimeout(timer); signal?.removeEventListener("abort", stop); }
}

async function callNvidia(apiKey, kind, kindCfg, content, signal) {
  const hasImage = Array.isArray(content) && content.some(b => b?.type === "image");
  const chain = [{ model: cfg.nvidia.model }, ...((hasImage ? cfg.nvidia.visionFallbacks : cfg.nvidia.textFallbacks) || [])];
  const started = Date.now();
  let last = null;
  for (let i = 0; i < chain.length; i++) {
    const left = NVIDIA_BUDGET_MS - (Date.now() - started);
    if (left < 4000 || signal?.aborted) break;
    const m = chain[i];
    const { res, data, error } = await nvidiaOnce(apiKey, m, kind, kindCfg, content, left, signal);
    if (signal?.aborted) break;
    if (error) { console.error("NVIDIA", m.model, "ulaşılamadı:", error); last = { status: 502 }; continue; }
    if (!res.ok) {
      console.error("NVIDIA hata yanıtı:", m.model, res.status, JSON.stringify(data)?.slice(0, 300));
      if (res.status === 429) return json(429, { error: "Yapay zeka kullanım sınırına ulaşıldı. Biraz sonra tekrar deneyin." });
      if (res.status === 401 || res.status === 403) return json(503, { error: "Sunucunun NVIDIA anahtarı geçersiz veya süresi dolmuş." });
      if (res.status === 422 && i === 0 && m.structured !== false) { last = { status: 422 }; continue; }
      if (res.status === 422) return json(422, { error: "Görsel veya metin, yapay zeka hizmetinin içerik denetiminden geçemedi." });
      last = { status: res.status };
      if (/content safety screening/i.test(JSON.stringify(data) || "")) last.screening = true;
      if (RETRYABLE.has(res.status) || res.status === 400) continue;
      break;
    }
    const choice = data?.choices?.[0];
    if (choice?.finish_reason === "length") { last = { status: "length" }; continue; }
    try {
      const out = fixEscapes(extractJson(choice?.message?.content));
      if (isHollow(kind, out)) {
        console.error("NVIDIA içi boş yanıt verdi:", m.model, kind, JSON.stringify(out).slice(0, 200));
        last = { status: "hollow" };
        continue;
      }
      if (i > 0) console.log("NVIDIA yedek model kullanıldı:", m.model);
      return json(200, { data: out });
    } catch {
      console.error("NVIDIA yanıtı JSON değil:", m.model, String(choice?.message?.content).slice(0, 300));
      last = { status: "json" };
    }
  }
  if (last?.status === "length") return json(502, { error: "Yanıt yarıda kesildi. Tekrar deneyin." });
  if (last?.status === "hollow") return json(502, { error: "Yapay zeka görüntüyü yorumlayamadı. Tekrar deneyin." });
  if (last?.status === "json") return json(502, { error: "Yapay zeka yanıtı okunamadı. Tekrar deneyin." });
  if (last?.screening) return json(503, { error: "NVIDIA'nın fotoğraf güvenlik denetimi şu an geçici olarak çalışmıyor; fotoğraflı analiz yapılamıyor. Biraz sonra tekrar deneyin. Bu sırada barkod okutma ve elle etiket girişi çalışır." });
  if (last?.status === 422) return json(422, { error: "Görsel veya metin, yapay zeka hizmetinin içerik denetiminden geçemedi." });
  return json(502, { error: "Yapay zeka hizmeti şu an yanıt vermiyor" + (last?.status ? " (" + last.status + ")" : "") + ". Biraz sonra tekrar deneyin." });
}

// ---------- Görsel üretimi (NVIDIA üzerinde FLUX 3 Klein) ----------
// Yalnızca tarif görseli içindir: istem kısa tutulur ve sunucu tarafında yemek fotoğrafı çerçevesine yerleştirilir.

const MAX_IMAGE_PROMPT = 300;

export function buildImagePrompt(raw) {
  const p = String(raw || "").replace(/[\u0000-\u001f<>{}\[\]\\]/g, " ").replace(/\s+/g, " ").trim();
  if (!p || p.length > MAX_IMAGE_PROMPT) return null;
  return "Appetizing homemade food photography of " + p
    + ". Served on a ceramic plate on a wooden kitchen table, soft natural window light, shallow depth of field,"
    + " realistic, high detail, no text, no people.";
}

async function generateImage(rawPrompt) {
  const prompt = buildImagePrompt(rawPrompt);
  if (!prompt) return json(400, { error: "Görsel tarifi boş ya da çok uzun." });
  const apiKey = env("NVIDIA_API_KEY");
  if (!apiKey) return json(503, { error: "Görsel üretimi bu sitede etkin değil." });
  const ic = cfg.nvidia.image;
  const headers = { "content-type": "application/json", "accept": "application/json", "authorization": "Bearer " + apiKey };
  const started = Date.now();
  let res;
  try {
    res = await fetch(ic.url, {
      method: "POST", headers,
      body: JSON.stringify({ prompt, width: ic.width, height: ic.height, steps: ic.steps, samples: 1 })
    });
    // Uzun süren isteklerde NVIDIA 202 + NVCF-REQID döndürür: sonucu bekle (fonksiyon süresi sınırlı).
    while (res.status === 202 && Date.now() - started < 22_000) {
      const reqId = res.headers.get("nvcf-reqid");
      if (!reqId) break;
      await new Promise(r => setTimeout(r, 1500));
      res = await fetch("https://api.nvcf.nvidia.com/v2/nvcf/pexec/status/" + encodeURIComponent(reqId), { headers });
    }
  } catch (err) {
    console.error("Görsel isteği gönderilemedi:", err?.message);
    return json(502, { error: "Görsel hizmetine ulaşılamadı." });
  }
  if (res.status === 202) return json(504, { error: "Görsel zamanında hazırlanamadı. Tekrar deneyin." });
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    console.error("Görsel hata yanıtı:", res.status, JSON.stringify(data)?.slice(0, 300));
    if (res.status === 429) return json(429, { error: "Görsel üretim sınırına ulaşıldı. Biraz sonra tekrar deneyin." });
    if (res.status === 422) return json(422, { error: "Görsel bu tarif için üretilemedi." });
    return json(502, { error: "Görsel hizmeti hata verdi (" + res.status + ")." });
  }
  const art = Array.isArray(data?.artifacts) ? data.artifacts[0] : null;
  if (art && art.finishReason && art.finishReason !== "SUCCESS") {
    return json(422, { error: art.finishReason === "CONTENT_FILTERED" ? "Görsel içerik filtresine takıldı." : "Görsel üretilemedi." });
  }
  const b64 = typeof art?.base64 === "string" ? art.base64 : (typeof data?.b64_image === "string" ? data.b64_image : "");
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) return json(502, { error: "Görsel yanıtı okunamadı." });
  return json(200, { image: "data:image/jpeg;base64," + b64 });
}

export const config = {
  path: "/api/ai",
  method: ["POST"]
};
