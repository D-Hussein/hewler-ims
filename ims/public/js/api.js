// The API lives on the same origin as the page, except inside the Android app, where
// the page is bundled and window.HEWLER_API_ORIGIN (public/js/config.js) names the server.
const API_ORIGIN = (window.HEWLER_API_ORIGIN || "").replace(/\/+$/, "");
const API_BASE = API_ORIGIN + "/api";

function getToken() { return localStorage.getItem("ims_token"); }
function setToken(t) { localStorage.setItem("ims_token", t); }
function clearToken() { localStorage.removeItem("ims_token"); }

// Server-relative links (e.g. signed media "/api/media/…") made absolute for the app.
function absUrl(u) { return u && u[0] === "/" && u[1] !== "/" ? API_ORIGIN + u : u; }

async function api(path, options = {}) {
  const headers = Object.assign({ "Content-Type": "application/json" }, options.headers || {});
  const token = getToken();
  if (token) headers["Authorization"] = "Bearer " + token;

  let res;
  try {
    res = await fetch(API_BASE + path, { ...options, headers });
  } catch (e) {
    // No connection (or the server is unreachable): callers that work offline check .offline.
    const err = new Error("تعذّر الاتصال بالخادم — تحقّق من الإنترنت");
    err.offline = true;
    throw err;
  }

  let data = null;
  try { data = await res.json(); } catch (e) { /* no body */ }

  if (res.status === 401) {
    clearToken();
    const err = new Error((data && data.error) || "Session expired");
    err.isAuth = true;
    throw err;
  }
  if (!res.ok) {
    const err = new Error((data && data.error) || "Request failed");
    err.body = data; // e.g. the full list of problems in a rejected curriculum import
    err.status = res.status;
    throw err;
  }
  return data;
}
