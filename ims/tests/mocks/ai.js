// A local stand-in for an OpenAI-compatible chat API and the Cloudflare Workers AI image
// endpoint, used ONLY by tests. It proves our request shapes and error handling — it does
// NOT prove the quality of real model output (that needs real keys; see docs/MARKETING.md).
const http = require("node:http");

// 1×1 PNG
const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a4c80000000049454e44ae426082", "hex");

function startMockAI({ apiKey = "test-ai-key", cfToken = "test-cf-token" } = {}) {
  const state = { mode: "ok", requests: [] };
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const send = (status, obj) => { res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(obj)); };
      let body = {}; try { body = JSON.parse(Buffer.concat(chunks).toString() || "{}"); } catch (e) { /* ignore */ }
      state.requests.push({ path: req.url, auth: req.headers.authorization, body });
      if (state.mode === "429") return send(429, { error: "rate limited" });

      if (req.url === "/chat/completions" && req.method === "POST") {
        if (req.headers.authorization !== "Bearer " + apiKey) return send(401, { error: "bad key" });
        const user = (body.messages || []).find((m) => m.role === "user").content;
        let content;
        if (state.mode === "garbage") content = "sorry, I cannot";
        else if (user.includes("اقترح")) {
          content = "```json\n" + JSON.stringify({ ideas: [
            { title: "خطأ شائع في الجمع", format: "carousel", angle: "تصحيح خطأ", hook: "هل تقول childs؟", points: ["الجمع الصحيح children", "أمثلة أخرى: mice", "تدرّب معنا"], caption: "تعلّم الجمع الشاذ", hashtags: ["تعلم_الانجليزية", "#English"], imagePrompt: "students learning" },
            { title: "اختبر نفسك", format: "reel", angle: "سؤال سريع", hook: "3 ثوانٍ للإجابة!", points: ["ما جمع child؟", "الجواب: children"], caption: "شارك إجابتك", hashtags: ["#quiz"], imagePrompt: "quiz" },
            { title: "", format: "post" },
          ] }) + "\n```";
        } else if (user.includes("ريلز")) {
          content = JSON.stringify({ slides: [{ heading: "هل تعرف؟", body: "", duration: 3 }, { heading: "", body: "جمع child هو children", duration: 4 }, { heading: "سجّل الآن", cta: "الرابط في البايو", duration: 3 }], caption: "ريلز", hashtags: ["#reel"] });
        } else {
          const n = user.includes("كاروسيل") ? 5 : 1;
          content = JSON.stringify({ slides: Array.from({ length: n }, (_, i) => ({ heading: `عنوان ${i + 1}`, body: `نص ${i + 1}`, cta: i === n - 1 ? "سجّل الآن" : "" })), caption: "نص المنشور", hashtags: ["#hewler", "معهد"], imagePrompt: "x" });
        }
        return send(200, { choices: [{ message: { role: "assistant", content } }] });
      }
      const m = /^\/accounts\/([^/]+)\/ai\/run\/(.+)$/.exec(req.url);
      if (m && req.method === "POST") {
        if (req.headers.authorization !== "Bearer " + cfToken) return send(401, { error: "bad token" });
        return send(200, { result: { image: PNG.toString("base64") }, success: true });
      }
      send(404, { error: "not found" });
    });
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => {
    const base = `http://127.0.0.1:${server.address().port}`;
    resolve({ base, state, close: () => new Promise((r) => server.close(r)) });
  }));
}

module.exports = { startMockAI };
