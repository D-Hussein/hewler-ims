/* Android app only (Capacitor): local reminders. Does nothing in a normal browser.
   Reminders are scheduled ON THE DEVICE, so they fire without a connection:
     - a daily "time to review" at the student's chosen time (study settings), and
     - for each open assignment with a due date: the evening before (17:00) and the
       morning of the due day (09:00).
   They are rebuilt whenever the study page loads or the app returns to the foreground,
   and cancelled on logout. Tapping one opens the matching page. */

const NATIVE = {
  plugin: () => window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform() && window.Capacitor.Plugins && window.Capacitor.Plugins.LocalNotifications,
  REVIEW_ID: 1000,
  ASSIGN_BASE: 2000,
};

async function nativeEnsurePermission(LN) {
  try {
    let p = await LN.checkPermissions();
    if (p.display !== "granted") p = await LN.requestPermissions();
    return p.display === "granted";
  } catch (e) { return false; }
}

async function nativeCancelAll(LN) {
  try {
    const pending = await LN.getPending();
    const ours = (pending.notifications || []).filter((n) => n.id >= NATIVE.REVIEW_ID && n.id < NATIVE.ASSIGN_BASE + 100000);
    if (ours.length) await LN.cancel({ notifications: ours.map((n) => ({ id: n.id })) });
  } catch (e) { /* nothing scheduled */ }
}

function nativeAt(day, hhmm) {
  const [h, m] = hhmm.split(":").map(Number);
  const d = new Date(`${day}T00:00:00`); d.setHours(h, m, 0, 0);
  return d;
}

async function nativeReschedule() {
  const LN = NATIVE.plugin();
  if (!LN || !CURRENT_USER || CURRENT_USER.role !== "student") return;
  let settings = null; let assignments = [];
  try { settings = await api("/study/settings"); assignments = await api("/assignments"); }
  catch (e) { return; } // offline: keep what is already scheduled
  if (!(await nativeEnsurePermission(LN))) return;
  await nativeCancelAll(LN);
  const list = [];
  if (settings && settings.reminder_time) {
    const [hour, minute] = settings.reminder_time.split(":").map(Number);
    list.push({ id: NATIVE.REVIEW_ID, title: "حان وقت المراجعة 🧠", body: "راجع كروتك اليوم حتى لا تنساها", schedule: { on: { hour, minute }, allowWhileIdle: true }, extra: { link: "#/study/review" } });
  }
  const now = Date.now();
  for (const a of assignments) {
    if (a.done || !a.dueDate) continue;
    const prev = new Date(`${a.dueDate}T00:00:00`); prev.setDate(prev.getDate() - 1);
    const dayBefore = `${prev.getFullYear()}-${String(prev.getMonth() + 1).padStart(2, "0")}-${String(prev.getDate()).padStart(2, "0")}`;
    const slots = [[nativeAt(dayBefore, "17:00"), "موعد التسليم غدًا"], [nativeAt(a.dueDate, "09:00"), "موعد التسليم اليوم"]];
    slots.forEach(([at, body], i) => {
      if (at.getTime() > now + 60000) list.push({ id: NATIVE.ASSIGN_BASE + a.id * 2 + i, title: `📌 ${a.title}`, body, schedule: { at, allowWhileIdle: true }, extra: { link: `#/study/assignment/${a.id}` } });
    });
  }
  if (list.length) { try { await LN.schedule({ notifications: list.slice(0, 60) }); } catch (e) { /* ignore */ } }
}

/* ---------- first launch: which server? ---------- */
// An APK built without a server address asks for it once and keeps it on the device.
function nativeIsApp() { return !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform()); }
function nativeNormaliseServer(raw) {
  let v = String(raw || "").trim();
  if (!v) return null;
  if (!/^https?:\/\//i.test(v)) v = "https://" + v;
  let u; try { u = new URL(v); } catch (e) { return null; }
  const privateHost = /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(u.hostname);
  if (u.protocol !== "https:" && !(u.protocol === "http:" && privateHost)) return null; // http only for local testing
  return u.origin;
}
window.hewlerNeedsServer = function () {
  if (!nativeIsApp() || window.HEWLER_API_ORIGIN) return false;
  if (typeof clearEntryHint === "function") clearEntryHint();
  document.querySelectorAll("body > *").forEach((el) => { if (el.id !== "modal-root") el.classList.add("hidden"); });
  const box = document.createElement("div");
  box.className = "native-setup";
  box.innerHTML = `<div class="card native-setup-card">
      <img src="/images/icon-192.png" alt="" class="native-setup-logo" />
      <h2>معهد هولير</h2>
      <p class="muted small">أدخل عنوان خادم المعهد كما أعطتك إدارة المعهد (مرة واحدة فقط).</p>
      <form id="server-form"><div class="field"><input id="server-url" type="text" inputmode="url" dir="ltr" placeholder="https://ims.example.org" autocomplete="url" autocapitalize="off" spellcheck="false" /></div>
        <div id="server-error" class="error-text hidden"></div>
        <button class="btn btn-primary" id="server-go" style="width:100%">متابعة</button></form></div>`;
  document.body.appendChild(box);
  document.getElementById("server-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const err = document.getElementById("server-error"); err.classList.add("hidden");
    const origin = nativeNormaliseServer(document.getElementById("server-url").value);
    if (!origin) { err.textContent = "العنوان غير صالح — يجب أن يبدأ بـ https://"; err.classList.remove("hidden"); return; }
    const btn = document.getElementById("server-go"); btn.disabled = true; btn.textContent = "جارٍ الاتصال…";
    try {
      const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 10000);
      const r = await fetch(origin + "/api/public/stats", { signal: ctl.signal }); clearTimeout(t);
      if (!r.ok) throw new Error("bad");
      localStorage.setItem("hewler_server", origin);
      location.replace("/");
    } catch (x) {
      err.textContent = "تعذّر الوصول إلى الخادم. تأكد من العنوان ومن الاتصال بالإنترنت، ومن أن الخادم مُعدّ للسماح للتطبيق.";
      err.classList.remove("hidden"); btn.disabled = false; btn.textContent = "متابعة";
    }
  });
  return true;
};

(function nativeInit() {
  if (!nativeIsApp()) return;
  document.documentElement.classList.add("is-native-app");
  // The app opens on the login form (the public welcome page is for the website).
  if (!getToken() && location.pathname !== "/login" && !/^#\/scan\//.test(location.hash)) history.replaceState(null, "", "/login" + location.hash);
  // Change the server (only when it was entered on the device, and only while logged out).
  if (!window.HEWLER_BUILD_ORIGIN && window.HEWLER_API_ORIGIN) {
    document.addEventListener("DOMContentLoaded", () => {
      const form = document.getElementById("login-form");
      if (!form) return;
      const b = document.createElement("button");
      b.type = "button"; b.className = "btn btn-ghost btn-sm native-change-server";
      b.textContent = `الخادم: ${window.HEWLER_API_ORIGIN.replace(/^https?:\/\//, "")} — تغيير`;
      b.addEventListener("click", () => { if (confirm("تغيير عنوان خادم المعهد؟")) { localStorage.removeItem("hewler_server"); location.replace("/"); } });
      form.appendChild(b);
    });
  }
  const LN = NATIVE.plugin();
  if (!LN) return;
  LN.addListener("localNotificationActionPerformed", (ev) => {
    const link = ev && ev.notification && ev.notification.extra && ev.notification.extra.link;
    if (link && /^#\/[\w/-]*$/.test(link)) location.hash = link;
  });
  const App = window.Capacitor.Plugins.App;
  if (App && App.addListener) App.addListener("resume", () => nativeReschedule());
  // the study page is where settings and assignments change
  const origHome = renderStudyHome;
  renderStudyHome = async function (main) { await origHome(main); nativeReschedule(); };
  const origBefore = window.offlineBeforeLogout;
  window.offlineBeforeLogout = async function () {
    const ok = origBefore ? await origBefore() : true;
    if (ok) await nativeCancelAll(LN);
    return ok;
  };
  setTimeout(nativeReschedule, 3000);
})();
