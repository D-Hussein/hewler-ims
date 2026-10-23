// A local stand-in for Google's OAuth token endpoint and the Calendar v3 events API,
// used ONLY by tests. It checks the request shapes our client sends (refresh-token grant,
// bearer token, conferenceDataVersion=1, hangoutsMeet create request). Passing against
// it does NOT prove that real Google accepts the same requests.
const http = require("node:http");
const crypto = require("node:crypto");

function startMockGoogle({ refreshToken = "good-refresh" } = {}) {
  const state = { events: {}, requests: [], tokensIssued: 0, failNext: 0, pendingConference: false, revokeOnce: false, deleteFails: false };
  const code = () => {
    const l = (n) => Array.from({ length: n }, () => "abcdefghijklmnopqrstuvwxyz"[crypto.randomInt(26)]).join("");
    return `https://meet.google.com/${l(3)}-${l(4)}-${l(3)}`;
  };
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString();
      const url = new URL(req.url, "http://x");
      state.requests.push({ method: req.method, path: url.pathname, query: Object.fromEntries(url.searchParams), headers: req.headers, body: raw });
      const send = (status, obj) => { res.writeHead(status, { "Content-Type": "application/json" }); res.end(obj === undefined ? "" : JSON.stringify(obj)); };
      if (url.pathname === "/token" && req.method === "POST") {
        const f = new URLSearchParams(raw);
        if (f.get("grant_type") !== "refresh_token" || f.get("refresh_token") !== refreshToken) return send(400, { error: "invalid_grant" });
        state.tokensIssued++;
        return send(200, { access_token: "at-" + state.tokensIssued, expires_in: 3600, token_type: "Bearer" });
      }
      const m = url.pathname.match(/^\/calendar\/v3\/calendars\/([^/]+)\/events(?:\/([^/]+))?$/);
      if (!m) return send(404, { error: "nope" });
      if (!/^Bearer at-\d+$/.test(req.headers.authorization || "")) return send(401, { error: "no auth" });
      if (state.revokeOnce) { state.revokeOnce = false; return send(401, { error: "revoked" }); }
      if (state.failNext > 0) { state.failNext--; return send(503, { error: "backend" }); }
      const body = raw ? JSON.parse(raw) : {};
      if (req.method === "POST" && !m[2]) {
        const cr = body.conferenceData && body.conferenceData.createRequest;
        if (url.searchParams.get("conferenceDataVersion") !== "1" || !cr || cr.conferenceSolutionKey.type !== "hangoutsMeet" || !cr.requestId) return send(400, { error: "bad conference request" });
        const id = "ev" + crypto.randomBytes(4).toString("hex");
        const link = code();
        state.events[id] = { id, ...body, link };
        return send(200, state.pendingConference ? { id, conferenceData: { createRequest: { status: { statusCode: "pending" } } } } : { id, hangoutLink: link });
      }
      const ev = state.events[m[2]];
      if (!ev) return send(404, { error: "gone" });
      if (req.method === "GET") return send(200, { id: ev.id, hangoutLink: ev.link });
      if (req.method === "PATCH") { Object.assign(ev, body); return send(200, { id: ev.id, hangoutLink: ev.link, start: ev.start, end: ev.end }); }
      if (req.method === "DELETE") { if (state.deleteFails) return send(503, { error: "down" }); delete state.events[m[2]]; return send(204); }
      send(405, { error: "method" });
    });
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => {
    const base = `http://127.0.0.1:${server.address().port}`;
    resolve({
      base, state,
      env: {
        GOOGLE_CLIENT_ID: "test-client", GOOGLE_CLIENT_SECRET: "test-secret", GOOGLE_REFRESH_TOKEN: refreshToken,
        GOOGLE_OAUTH_TOKEN_URL: base + "/token", GOOGLE_CALENDAR_API_BASE: base + "/calendar/v3",
      },
      close: () => new Promise((r) => server.close(r)),
    });
  }));
}

module.exports = { startMockGoogle };
