const API_BASE = "/api";

function getToken() { return localStorage.getItem("ims_token"); }
function setToken(t) { localStorage.setItem("ims_token", t); }
function clearToken() { localStorage.removeItem("ims_token"); }

async function api(path, options = {}) {
  const headers = Object.assign({ "Content-Type": "application/json" }, options.headers || {});
  const token = getToken();
  if (token) headers["Authorization"] = "Bearer " + token;

  const res = await fetch(API_BASE + path, { ...options, headers });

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
    throw err;
  }
  return data;
}
