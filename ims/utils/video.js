// Video provider layer (LMS phase 4).
//
// The application never stores video bytes: a lesson points at a video_assets row that
// holds only { provider, external_id, status, duration }. Each provider below knows how
// to parse a reference pasted by a teacher, how to build a playback (embed) URL, and —
// when the provider supports it — how to create a direct browser→provider upload and
// read back its processing status. Swapping providers never changes the lesson model or
// the student pages, which only ever receive { type: "iframe", url, protected }.
//
// Secrets (API keys, token keys) come from environment variables only. They are never
// returned to the browser, never put in error messages, and never logged.
//
// Protection, honestly stated:
//   youtube — an unlisted video is NOT private: anyone holding the link can watch it and
//             share it. The platform only hides the id behind the enrolment check.
//   vimeo   — same, unless domain-level embed privacy is configured on the Vimeo side.
//   bunny   — with BUNNY_STREAM_TOKEN_KEY set (and "embed view token authentication"
//             enabled in the Bunny library), every playback URL is signed and expires;
//             a leaked URL stops working after the TTL. Without it, same as above.

const crypto = require("crypto");

function env(name) {
  return (process.env[name] || "").trim();
}

// ---------- YouTube ----------
const YT_ID = /^[A-Za-z0-9_-]{11}$/;
const youtube = {
  id: "youtube",
  label: "YouTube (غير مدرج)",
  supportsUpload: false,
  configured: () => true,
  isProtected: () => false,
  parseReference(raw) {
    const s = String(raw || "").trim();
    if (YT_ID.test(s)) return { ok: true, externalId: s };
    let u;
    try { u = new URL(s); } catch (e) { return { ok: false, error: "رابط YouTube غير صالح" }; }
    const host = u.hostname.replace(/^www\.|^m\./, "");
    let id = null;
    if (host === "youtu.be") id = u.pathname.slice(1).split("/")[0];
    else if (["youtube.com", "youtube-nocookie.com", "music.youtube.com"].includes(host)) {
      if (u.pathname === "/watch") id = u.searchParams.get("v");
      else {
        const m = u.pathname.match(/^\/(embed|shorts|live|v)\/([^/?#]+)/);
        if (m) id = m[2];
      }
    }
    if (!id || !YT_ID.test(id)) return { ok: false, error: "تعذّر استخراج معرّف الفيديو من رابط YouTube" };
    return { ok: true, externalId: id };
  },
  playback(asset) {
    return { type: "iframe", url: `https://www.youtube-nocookie.com/embed/${asset.external_id}?rel=0&modestbranding=1`, protected: false, expiresAt: null };
  },
};

// ---------- Vimeo ----------
// external_id is "<numeric id>" or "<numeric id>:<privacy hash>" (unlisted videos).
const vimeo = {
  id: "vimeo",
  label: "Vimeo",
  supportsUpload: false,
  configured: () => true,
  isProtected: () => false,
  parseReference(raw) {
    const s = String(raw || "").trim();
    if (/^\d{6,12}$/.test(s)) return { ok: true, externalId: s };
    let u;
    try { u = new URL(s); } catch (e) { return { ok: false, error: "رابط Vimeo غير صالح" }; }
    const host = u.hostname.replace(/^www\./, "");
    let m = null;
    if (host === "vimeo.com") m = u.pathname.match(/^\/(\d{6,12})(?:\/([a-f0-9]{6,20}))?\/?$/);
    else if (host === "player.vimeo.com") m = u.pathname.match(/^\/video\/(\d{6,12})\/?$/);
    if (!m) return { ok: false, error: "تعذّر استخراج معرّف الفيديو من رابط Vimeo" };
    const hash = m[2] || u.searchParams.get("h");
    if (hash && !/^[a-f0-9]{6,20}$/.test(hash)) return { ok: false, error: "رابط Vimeo غير صالح" };
    return { ok: true, externalId: hash ? `${m[1]}:${hash}` : m[1] };
  },
  playback(asset) {
    const [id, hash] = String(asset.external_id).split(":");
    return { type: "iframe", url: `https://player.vimeo.com/video/${id}${hash ? "?h=" + hash : ""}`, protected: false, expiresAt: null };
  },
};

// ---------- Bunny Stream ----------
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const bunnyCfg = () => ({
  libraryId: env("BUNNY_STREAM_LIBRARY_ID"),
  apiKey: env("BUNNY_STREAM_API_KEY"),
  tokenKey: env("BUNNY_STREAM_TOKEN_KEY"),
  apiBase: (env("BUNNY_STREAM_API_BASE") || "https://video.bunnycdn.com").replace(/\/+$/, ""),
  tusEndpoint: env("BUNNY_STREAM_TUS_ENDPOINT") || "https://video.bunnycdn.com/tusupload",
  embedBase: (env("BUNNY_STREAM_EMBED_BASE") || "https://iframe.mediadelivery.net").replace(/\/+$/, ""),
  playbackTtl: Math.max(60, Math.min(24 * 3600, Number(env("BUNNY_STREAM_PLAYBACK_TTL")) || 900)),
});

class ProviderError extends Error {
  constructor(message, { retryable = true } = {}) { super(message); this.retryable = retryable; this.isProviderError = true; }
}

// One HTTP call to the Bunny API. Network failures and non-2xx answers become a
// ProviderError with a generic Arabic message — the raw response (which could echo
// request details) is never surfaced.
async function bunnyFetch(cfg, method, pathName, body) {
  let res;
  try {
    res = await fetch(`${cfg.apiBase}/library/${encodeURIComponent(cfg.libraryId)}${pathName}`, {
      method,
      headers: { AccessKey: cfg.apiKey, Accept: "application/json", ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(15000),
    });
  } catch (e) {
    throw new ProviderError("تعذّر الاتصال بخدمة الفيديو، حاول مرة أخرى");
  }
  if (res.status === 401 || res.status === 403) throw new ProviderError("رفضت خدمة الفيديو بيانات الاعتماد — راجع إعدادات الخادم", { retryable: false });
  if (res.status === 404) throw new ProviderError("الفيديو غير موجود لدى خدمة الفيديو", { retryable: false });
  if (!res.ok) throw new ProviderError(`خدمة الفيديو أعادت خطأ (${res.status})، حاول مرة أخرى`);
  try { return await res.json(); } catch (e) { throw new ProviderError("ردّ غير متوقع من خدمة الفيديو"); }
}

// Bunny's numeric video status → ours.
function mapBunnyStatus(code) {
  if (code === 4) return "ready";
  if (code === 5 || code === 6) return "failed";
  if (code === 0) return "pending";
  return "processing"; // 1 uploaded, 2 processing, 3 transcoding, 7/8 JIT
}

const bunny = {
  id: "bunny",
  label: "Bunny Stream",
  supportsUpload: true,
  configured: () => { const c = bunnyCfg(); return !!(c.libraryId && c.apiKey); },
  isProtected: () => !!bunnyCfg().tokenKey,
  parseReference(raw) {
    const s = String(raw || "").trim();
    if (GUID.test(s)) return { ok: true, externalId: s.toLowerCase() };
    const m = s.match(/\/(?:embed|play)\/\d+\/([0-9a-f-]{36})/i);
    if (m && GUID.test(m[1])) return { ok: true, externalId: m[1].toLowerCase() };
    return { ok: false, error: "أدخل معرّف فيديو Bunny (GUID) أو رابط التضمين" };
  },
  // Creates the video object on Bunny; the upload itself is signed by signUpload().
  async createVideo(title) {
    const created = await bunnyFetch(bunnyCfg(), "POST", "/videos", { title: String(title || "lesson").slice(0, 200) });
    if (!created || !GUID.test(created.guid || "")) throw new ProviderError("ردّ غير متوقع من خدمة الفيديو");
    return created.guid.toLowerCase();
  },
  // Signs a TUS upload the BROWSER performs directly — the file never passes through this
  // server. Signature = SHA256(library_id + api_key + expiration + video_id); the API key
  // itself is never sent. Re-signing the same video lets an interrupted upload resume.
  signUpload(externalId) {
    const cfg = bunnyCfg();
    const expire = Math.floor(Date.now() / 1000) + 24 * 3600;
    const signature = crypto.createHash("sha256").update(`${cfg.libraryId}${cfg.apiKey}${expire}${externalId}`).digest("hex");
    return {
      protocol: "tus",
      endpoint: cfg.tusEndpoint,
      expiresAt: new Date(expire * 1000).toISOString(),
      headers: { AuthorizationSignature: signature, AuthorizationExpire: String(expire), VideoId: externalId, LibraryId: cfg.libraryId },
    };
  },
  async fetchStatus(externalId) {
    const v = await bunnyFetch(bunnyCfg(), "GET", `/videos/${encodeURIComponent(externalId)}`);
    return { status: mapBunnyStatus(Number(v.status)), durationSeconds: Number.isFinite(Number(v.length)) ? Math.round(Number(v.length)) : null };
  },
  // Embed URL, signed with SHA256_HEX(token_key + video_id + expires) when a token key is
  // configured — expires after BUNNY_STREAM_PLAYBACK_TTL seconds (default 15 minutes).
  playback(asset) {
    const cfg = bunnyCfg();
    const base = `${cfg.embedBase}/embed/${encodeURIComponent(cfg.libraryId)}/${asset.external_id}`;
    if (!cfg.tokenKey) return { type: "iframe", url: base, protected: false, expiresAt: null };
    const expires = Math.floor(Date.now() / 1000) + cfg.playbackTtl;
    const token = crypto.createHash("sha256").update(cfg.tokenKey + asset.external_id + expires).digest("hex");
    return { type: "iframe", url: `${base}?token=${token}&expires=${expires}`, protected: true, expiresAt: new Date(expires * 1000).toISOString() };
  },
};

const PROVIDERS = { youtube, vimeo, bunny };

function get(id) {
  return PROVIDERS[id] || null;
}

// Public, secret-free description for the settings/upload UI.
function describeProviders() {
  return Object.values(PROVIDERS).map((p) => ({
    id: p.id, label: p.label, configured: p.configured(), supportsUpload: p.supportsUpload, protected: p.isProtected(),
  }));
}

module.exports = { PROVIDERS, get, describeProviders, ProviderError, mapBunnyStatus };
