// Optional AI images for backgrounds/illustrations: Cloudflare Workers AI (FLUX.1
// schnell), which has a free daily allocation. Set CF_ACCOUNT_ID and CF_API_TOKEN
// (a token limited to "Workers AI"); AI_IMAGE_MODEL overrides the model.
// Image models cannot write Arabic reliably, so prompts always ask for NO text — the
// design templates draw all text themselves.

const TIMEOUT_MS = Number(process.env.AI_TIMEOUT_MS) || 90000;

function config() {
  return {
    base: (process.env.AI_IMAGE_BASE_URL || "https://api.cloudflare.com/client/v4").replace(/\/+$/, ""),
    account: (process.env.CF_ACCOUNT_ID || "").trim(),
    token: (process.env.CF_API_TOKEN || "").trim(),
    model: (process.env.AI_IMAGE_MODEL || "@cf/black-forest-labs/flux-1-schnell").trim(),
  };
}
function isConfigured() { const c = config(); return !!(c.account && c.token); }
function describe() { const c = config(); return { configured: isConfigured(), model: c.model }; }

function err(status, message) { const e = new Error(message); e.status = status; return e; }

// Returns a Buffer (JPEG/PNG bytes).
async function generate(prompt) {
  if (!isConfigured()) throw err(503, "توليد الصور غير مُعدّ على الخادم (CF_ACCOUNT_ID و CF_API_TOKEN)");
  const c = config();
  const full = `${prompt}. Clean modern educational social-media style, high quality, no text, no letters, no words, no watermark.`;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  let res;
  try {
    res = await fetch(`${c.base}/accounts/${encodeURIComponent(c.account)}/ai/run/${c.model}`, {
      method: "POST", signal: ctl.signal,
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + c.token },
      body: JSON.stringify({ prompt: full.slice(0, 2000), steps: 6 }),
    });
  } catch (e) {
    throw err(502, e.name === "AbortError" ? "انتهت مهلة توليد الصورة" : "تعذّر الاتصال بخدمة توليد الصور");
  } finally { clearTimeout(timer); }
  if (res.status === 429) throw err(429, "تم بلوغ الحد المجاني اليومي لتوليد الصور — حاول غدًا");
  if (res.status === 401 || res.status === 403) throw err(502, "مفتاح خدمة توليد الصور غير صالح");
  const ctype = res.headers.get("content-type") || "";
  if (!res.ok) { console.error("[ai-image] provider error", res.status); throw err(502, "خدمة توليد الصور أعادت خطأ — حاول لاحقًا"); }
  if (ctype.startsWith("image/")) return Buffer.from(await res.arrayBuffer());
  const data = await res.json().catch(() => null);
  const b64 = data && data.result && data.result.image;
  if (!b64) throw err(502, "لم تُرجع خدمة توليد الصور صورة");
  return Buffer.from(b64, "base64");
}

module.exports = { isConfigured, describe, generate };
