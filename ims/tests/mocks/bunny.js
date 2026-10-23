// A local stand-in for the Bunny Stream API + TUS endpoint, used ONLY by tests.
// It proves our request shapes, signatures and error handling — it does NOT prove that
// the real Bunny service accepts them (that needs real credentials; see docs/LMS_SETUP.md).
const http = require("node:http");
const crypto = require("node:crypto");

function startMockBunny({ libraryId = "4242", apiKey = "test-api-key" } = {}) {
  const state = { videos: {}, failNextCreate: 0, requests: [], uploads: {} };
  const cors = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET,POST,PATCH,HEAD,OPTIONS",
    "Access-Control-Allow-Headers": "*",
    "Access-Control-Expose-Headers": "Location,Upload-Offset,Upload-Length,Tus-Resumable",
  };
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const body = Buffer.concat(chunks);
      const url = new URL(req.url, "http://x");
      state.requests.push({ method: req.method, path: url.pathname, headers: req.headers });
      const send = (status, obj, headers = {}) => { res.writeHead(status, { "Content-Type": "application/json", ...cors, ...headers }); res.end(obj === undefined ? "" : JSON.stringify(obj)); };
      if (req.method === "OPTIONS") return send(204);

      // --- TUS (browser → Bunny) ---
      if (url.pathname === "/tusupload" && req.method === "POST") {
        const vid = req.headers.videoid;
        const expect = crypto.createHash("sha256").update(`${libraryId}${apiKey}${req.headers.authorizationexpire}${vid}`).digest("hex");
        if (req.headers.authorizationsignature !== expect || req.headers.libraryid !== libraryId) return send(401, { error: "bad signature" });
        if (Number(req.headers.authorizationexpire) * 1000 < Date.now()) return send(401, { error: "expired" });
        state.uploads[vid] = { length: Number(req.headers["upload-length"]), offset: 0 };
        return send(201, undefined, { Location: `/tusupload/${vid}`, "Tus-Resumable": "1.0.0" });
      }
      const tus = url.pathname.match(/^\/tusupload\/(.+)$/);
      if (tus) {
        const up = state.uploads[tus[1]];
        if (!up) return send(404, { error: "no upload" });
        if (req.method === "HEAD") return send(200, undefined, { "Upload-Offset": String(up.offset), "Upload-Length": String(up.length) });
        if (req.method === "PATCH") {
          if (Number(req.headers["upload-offset"]) !== up.offset) return send(409, { error: "offset mismatch" });
          up.offset += body.length;
          if (up.offset >= up.length && state.videos[tus[1]]) state.videos[tus[1]].status = 4;
          return send(204, undefined, { "Upload-Offset": String(up.offset) });
        }
      }

      // --- REST API (server → Bunny) ---
      const lib = url.pathname.match(/^\/library\/([^/]+)\/videos(?:\/([^/]+))?$/);
      if (!lib) return send(404, { error: "not found" });
      if (req.headers.accesskey !== apiKey) return send(401, { error: "unauthorized" });
      if (lib[1] !== libraryId) return send(404, { error: "no library" });
      if (req.method === "POST" && !lib[2]) {
        if (state.failNextCreate > 0) { state.failNextCreate--; return send(500, { error: "boom" }); }
        const guid = crypto.randomUUID();
        state.videos[guid] = { guid, title: JSON.parse(body.toString() || "{}").title, status: 0, length: 0 };
        return send(200, state.videos[guid]);
      }
      if (req.method === "GET" && lib[2]) {
        const v = state.videos[lib[2]];
        if (!v) return send(404, { error: "no video" });
        return send(200, { ...v, length: v.status === 4 ? 321 : 0 });
      }
      send(405, { error: "method" });
    });
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => {
    const base = `http://127.0.0.1:${server.address().port}`;
    resolve({
      base, state, libraryId, apiKey,
      env: { BUNNY_STREAM_LIBRARY_ID: libraryId, BUNNY_STREAM_API_KEY: apiKey, BUNNY_STREAM_API_BASE: base, BUNNY_STREAM_TUS_ENDPOINT: base + "/tusupload" },
      close: () => new Promise((r) => server.close(r)),
    });
  }));
}

module.exports = { startMockBunny };
