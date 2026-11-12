// Text generation through any OpenAI-compatible chat API, so the institute can pick a
// provider with a free tier and switch later without code changes:
//   Google Gemini   AI_BASE_URL=https://generativelanguage.googleapis.com/v1beta/openai
//   Groq            AI_BASE_URL=https://api.groq.com/openai/v1
//   OpenRouter      AI_BASE_URL=https://openrouter.ai/api/v1
// plus AI_API_KEY and AI_MODEL (see docs/MARKETING.md). Nothing is sent unless these are set.
//
// Only content the staff member chose (lesson text, cards, their own brief) is sent —
// never student data. Free tiers may use inputs to improve the provider's models.

const TIMEOUT_MS = Number(process.env.AI_TIMEOUT_MS) || 90000;

function config() {
  return {
    baseUrl: (process.env.AI_BASE_URL || "").trim().replace(/\/+$/, ""),
    apiKey: (process.env.AI_API_KEY || "").trim(),
    model: (process.env.AI_MODEL || "").trim(),
  };
}
function isConfigured() { const c = config(); return !!(c.baseUrl && c.apiKey && c.model); }
function describe() {
  const c = config();
  let host = null; try { host = c.baseUrl ? new URL(c.baseUrl).host : null; } catch (e) { host = null; }
  return { configured: isConfigured(), host, model: c.model || null }; // never the key
}

function aiError(status, message) { const e = new Error(message); e.status = status; return e; }

// Pull the first JSON object out of a model reply (some wrap it in ``` fences or prose).
function parseJsonReply(text) {
  const t = String(text || "").trim().replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "");
  try { return JSON.parse(t); } catch (e) { /* fall through */ }
  const a = t.indexOf("{"); const b = t.lastIndexOf("}");
  if (a !== -1 && b > a) { try { return JSON.parse(t.slice(a, b + 1)); } catch (e) { /* fall through */ } }
  throw aiError(502, "ردّ الذكاء الاصطناعي بصيغة غير مفهومة — حاول مرة أخرى");
}

async function chatJSON(system, user, { temperature = 0.8, maxTokens = 4000 } = {}) {
  if (!isConfigured()) throw aiError(503, "الذكاء الاصطناعي غير مُعدّ على الخادم (AI_BASE_URL و AI_API_KEY و AI_MODEL)");
  const c = config();
  const body = {
    model: c.model, temperature, max_tokens: maxTokens,
    response_format: { type: "json_object" },
    messages: [{ role: "system", content: system }, { role: "user", content: user }],
  };
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  let res;
  try {
    res = await fetch(c.baseUrl + "/chat/completions", {
      method: "POST", signal: ctl.signal,
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + c.apiKey },
      body: JSON.stringify(body),
    });
  } catch (e) {
    throw aiError(502, e.name === "AbortError" ? "انتهت مهلة خدمة الذكاء الاصطناعي — حاول مرة أخرى" : "تعذّر الاتصال بخدمة الذكاء الاصطناعي");
  } finally { clearTimeout(timer); }
  if (res.status === 429) throw aiError(429, "تم بلوغ الحد المجاني لخدمة الذكاء الاصطناعي مؤقتًا — انتظر قليلًا ثم حاول");
  if (res.status === 401 || res.status === 403) throw aiError(502, "مفتاح خدمة الذكاء الاصطناعي غير صالح أو لا يملك صلاحية لهذا النموذج");
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    console.error("[ai] provider error", res.status, detail.slice(0, 300));
    throw aiError(502, "خدمة الذكاء الاصطناعي أعادت خطأ — حاول لاحقًا");
  }
  const data = await res.json().catch(() => null);
  const text = data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
  if (!text) throw aiError(502, "لم تُرجع خدمة الذكاء الاصطناعي أي نص");
  return parseJsonReply(text);
}

module.exports = { isConfigured, describe, chatJSON, parseJsonReply };
