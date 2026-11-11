/* Offline study (public/js/offline.js).
   A student's device keeps an "offline pack" (all cards of the decks being studied, with
   their memory state) in IndexedDB, plus the card images/audio in Cache Storage. Without
   a connection the review queue is computed here with the same FSRS module the server
   uses, and each rating goes to an outbox. When the connection returns, the outbox is
   sent in order (POST /api/study/review/batch; every rating has a clientId, so resending
   is harmless) and the pack is refreshed.
   Only flashcards work offline: practice answers are checked on the server so the answer
   key never sits on the device. Everything is cleared on logout. */

const OFF = { db: null, syncing: false, refreshing: null, MEDIA_CACHE: "hewler-media-v1" };

function offIsStudent() { return CURRENT_USER && CURRENT_USER.role === "student"; }
function offKey(name) { return `${name}:${CURRENT_USER ? CURRENT_USER.id : 0}`; }

function offDb() {
  if (OFF.db) return Promise.resolve(OFF.db);
  return new Promise((resolve, reject) => {
    if (!window.indexedDB) return reject(new Error("no indexedDB"));
    const req = indexedDB.open("hewler-offline", 1);
    req.onupgradeneeded = () => req.result.createObjectStore("kv");
    req.onsuccess = () => { OFF.db = req.result; resolve(OFF.db); };
    req.onerror = () => reject(req.error);
  });
}
async function offGet(key) {
  const db = await offDb();
  return new Promise((resolve, reject) => { const r = db.transaction("kv").objectStore("kv").get(key); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
}
async function offSet(key, value) {
  const db = await offDb();
  return new Promise((resolve, reject) => { const tx = db.transaction("kv", "readwrite"); tx.objectStore("kv").put(value, key); tx.oncomplete = () => resolve(); tx.onerror = () => reject(tx.error); });
}
async function offClearAll() {
  try { const db = await offDb(); await new Promise((resolve) => { const tx = db.transaction("kv", "readwrite"); tx.objectStore("kv").clear(); tx.oncomplete = resolve; tx.onerror = resolve; }); } catch (e) { /* none */ }
  try { if (window.caches) await caches.delete(OFF.MEDIA_CACHE); } catch (e) { /* none */ }
}

const offPack = () => offGet(offKey("pack"));
const offOutbox = async () => (await offGet(offKey("outbox"))) || [];

/* ---------- media: cached by id (signed links change daily, the file never does) ---------- */
function offMediaKey(id) { return `/offline-media/${id}`; }
async function offCacheMedia(items) {
  if (!window.caches) return;
  const cache = await caches.open(OFF.MEDIA_CACHE);
  const seen = new Set();
  for (const it of items) {
    const urls = [it.frontImage, it.frontAudio, it.backImage, it.backAudio];
    for (let i = 0; i < 4; i++) {
      const id = it.media && it.media[i]; const url = urls[i];
      if (!id || !url || seen.has(id)) continue;
      seen.add(id);
      if (seen.size > 400) return; // keep the device cache modest
      if (await cache.match(offMediaKey(id))) continue;
      try { const r = await fetch(absUrl(url)); if (r.ok) await cache.put(offMediaKey(id), r); } catch (e) { return; }
    }
  }
}
const offObjectUrls = new Map();
async function offMediaUrl(id) {
  if (!id || !window.caches) return null;
  if (offObjectUrls.has(id)) return offObjectUrls.get(id);
  try {
    const r = await (await caches.open(OFF.MEDIA_CACHE)).match(offMediaKey(id));
    if (!r) return null;
    const u = URL.createObjectURL(await r.blob()); offObjectUrls.set(id, u); return u;
  } catch (e) { return null; }
}

/* ---------- pack refresh ---------- */
async function offRefreshPack(force) {
  if (!offIsStudent()) return null;
  if (OFF.refreshing) return OFF.refreshing;
  OFF.refreshing = (async () => {
    try {
      const cur = await offPack();
      if (!force && cur && Date.now() - new Date(cur.savedAt).getTime() < 5 * 60000) return cur;
      if ((await offOutbox()).length) return cur; // never overwrite local progress that is not synced yet
      const pack = await api("/study/offline-pack");
      pack.savedAt = new Date().toISOString();
      pack.localNew = { day: pack.today, count: pack.newIntroducedToday };
      await offSet(offKey("pack"), pack);
      offCacheMedia(pack.items).catch(() => {});
      return pack;
    } catch (e) { return null; } finally { setTimeout(() => { OFF.refreshing = null; }, 0); }
  })();
  return OFF.refreshing;
}

/* ---------- local scheduling ---------- */
function offToday() { return todayISO(); }
function offNewToday(pack) { return pack.localNew && pack.localNew.day === offToday() ? pack.localNew.count : 0; }

async function offLocalQueue(deckId) {
  const pack = await offPack();
  if (!pack) return null;
  const now = new Date().toISOString();
  const items = pack.items.filter((it) => !deckId || it.deckId === Number(deckId));
  const due = items.filter((it) => it.state && it.state.due_at <= now).sort((a, b) => a.state.due_at.localeCompare(b.state.due_at));
  const fresh = items.filter((it) => !it.state);
  const allowance = Math.max(0, (pack.settings.new_per_day || 0) - offNewToday(pack));
  const chosen = due.concat(fresh.slice(0, allowance)).slice(0, 100);
  const out = [];
  for (const it of chosen) {
    const v = { ...it, isNew: !it.state, preview: FSRS.preview(it.state || null) };
    // signed links may have expired: use the copies stored on the device
    [v.frontImage, v.frontAudio, v.backImage, v.backAudio] = await Promise.all((it.media || []).map((id) => offMediaUrl(id)));
    out.push(v);
  }
  return { dueCount: due.length, newCount: Math.min(fresh.length, allowance), newWaiting: fresh.length, items: out, offline: true };
}

// Mirrors a rating into the pack (and the outbox when it was not sent).
async function offApplyLocal(body, queue) {
  const pack = await offPack();
  if (pack) {
    const it = pack.items.find((x) => x.cardId === body.cardId && x.direction === (body.direction || 0));
    if (it) {
      const wasNew = !it.state;
      const next = FSRS.review(it.state || null, body.rating, new Date(body.reviewedAt));
      it.state = { stability: next.stability, difficulty: next.difficulty, reps: next.reps, lapses: next.lapses, last_review_at: next.last_review_at, due_at: next.due_at };
      if (wasNew) { if (!pack.localNew || pack.localNew.day !== offToday()) pack.localNew = { day: offToday(), count: 0 }; pack.localNew.count++; }
      await offSet(offKey("pack"), pack);
    }
  }
  if (queue) { const ob = await offOutbox(); ob.push(body); await offSet(offKey("outbox"), ob); offBanner(); }
}

/* ---------- sync ---------- */
async function offFlush() {
  if (!offIsStudent() || OFF.syncing) return 0;
  const ob = await offOutbox();
  if (!ob.length) return 0;
  OFF.syncing = true;
  try {
    let sent = 0;
    for (let i = 0; i < ob.length; i += 200) {
      const chunk = ob.slice(i, i + 200);
      const r = await api("/study/review/batch", { method: "POST", body: JSON.stringify({ reviews: chunk }) });
      const done = new Set(r.results.filter((x) => x.ok).map((x) => x.clientId));
      const rest = (await offOutbox()).filter((x) => !done.has(x.clientId));
      await offSet(offKey("outbox"), rest);
      sent += done.size;
    }
    if (sent) { offToast(`تمت مزامنة ${sent} مراجعة ✔`); await offRefreshPack(true); }
    return sent;
  } catch (e) { return 0; } finally { OFF.syncing = false; offBanner(); }
}

/* ---------- UI: banner + toast ---------- */
async function offBanner() {
  let el = document.getElementById("offline-banner");
  if (!el) { el = document.createElement("div"); el.id = "offline-banner"; el.className = "offline-banner hidden"; document.body.appendChild(el); }
  const pending = offIsStudent() ? (await offOutbox().catch(() => [])).length : 0;
  if (!navigator.onLine) { el.textContent = `أنت غير متصل بالإنترنت${offIsStudent() ? " — يمكنك مراجعة كروتك المحفوظة، وتُرسل المراجعات عند عودة الاتصال" : ""}${pending ? ` (${pending} بانتظار الإرسال)` : ""}`; el.classList.remove("hidden"); }
  else if (pending) { el.textContent = `${pending} مراجعة بانتظار الإرسال…`; el.classList.remove("hidden"); }
  else el.classList.add("hidden");
}
function offToast(msg) {
  const t = document.createElement("div"); t.className = "offline-toast"; t.textContent = msg;
  document.body.appendChild(t); setTimeout(() => t.remove(), 3500);
}

/* ---------- hooks into study.js ---------- */
const offOrigLoadQueue = studyLoadQueue;
const offOrigSubmit = studySubmitReview;
const offOrigHome = renderStudyHome;

studyLoadQueue = async function (deckId) {
  if (!offIsStudent()) return offOrigLoadQueue(deckId);
  if (navigator.onLine) await offFlush();
  if (!(await offOutbox().catch(() => [])).length) {
    try { const q = await offOrigLoadQueue(deckId); offRefreshPack(false); return q; }
    catch (e) { if (!e.offline) throw e; }
  }
  const local = await offLocalQueue(deckId);
  if (!local) throw Object.assign(new Error("لا توجد كروت محفوظة على هذا الجهاز بعد — افتح «المذاكرة» مرة واحدة وأنت متصل."), { offline: true });
  return local;
};

studySubmitReview = async function (body) {
  if (!offIsStudent()) return offOrigSubmit(body);
  if (navigator.onLine && !(await offOutbox().catch(() => [])).length) {
    try { const r = await offOrigSubmit(body); offApplyLocal(body, false).catch(() => {}); return r; }
    catch (e) { if (!e.offline) throw e; }
  }
  await offApplyLocal(body, true);
  return { ok: true, offline: true, points: 0 };
};

renderStudyHome = async function (main) {
  try {
    await offOrigHome(main);
    if (offIsStudent()) { offFlush().then(() => offRefreshPack(false)); }
  } catch (e) {
    if (!e.offline || !offIsStudent()) throw e;
    const q = await offLocalQueue(null);
    const pack = await offPack();
    const total = q ? q.dueCount + q.newCount : 0;
    main.innerHTML = `
      <div class="section-header"><div><div class="eyebrow">المذاكرة — بدون اتصال</div><h2>المذاكرة</h2></div></div>
      <div class="card st-today">
        <div><div class="st-today-num mono">${total}</div><div class="muted">${q ? `كرت لليوم: ${q.dueCount} للمراجعة و${q.newCount} جديد` : "لا توجد كروت محفوظة على هذا الجهاز بعد."}</div>
          ${pack ? `<div class="muted small">آخر تحديث للكروت: ${esc(fmtDateTime(pack.savedAt))}</div>` : ""}</div>
        ${total ? '<a class="btn btn-primary btn-lg" href="#/study/review">ابدأ المراجعة</a>' : ""}
      </div>
      <div class="muted small st-pad">التدريبات والوظائف تحتاج اتصالًا بالإنترنت. ستُرسل مراجعاتك تلقائيًا عند عودة الاتصال.</div>`;
  }
};

// Logout: try to send pending reviews first; never drop them silently.
window.offlineBeforeLogout = async function () {
  if (!offIsStudent()) { await offClearAll(); return true; }
  await offFlush();
  const pending = (await offOutbox().catch(() => [])).length;
  if (pending && !confirm(`لديك ${pending} مراجعة لم تُرسل بعد (لا يوجد اتصال). إن خرجت الآن ستُحذف من هذا الجهاز. هل تريد الخروج؟`)) return false;
  await offClearAll();
  return true;
};

window.addEventListener("online", () => { offBanner(); offFlush(); });
window.addEventListener("offline", offBanner);
setInterval(() => { if (navigator.onLine) offFlush(); }, 60000);
setTimeout(offBanner, 500);

/* ---------- service worker (web/PWA only; the Android app bundles its files) ---------- */
const offInApp = !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());
if ("serviceWorker" in navigator && !offInApp && !window.HEWLER_API_ORIGIN && (location.protocol === "https:" || location.hostname === "localhost")) {
  window.addEventListener("load", () => navigator.serviceWorker.register("/sw.js").catch(() => {}));
}
