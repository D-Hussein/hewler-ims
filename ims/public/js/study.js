/* Study tools (public/js/study.js): flashcards with spaced repetition (FSRS), the
   student's own decks, points, and the staff/teacher deck editor.
   Every value interpolated into HTML goes through esc(); card text is rendered by
   studyRich(), which escapes first and only then adds math (KaTeX), code and cloze. */

/* ---------------- rich card text ---------------- */
// Conventions: ```code```, $$display math$$, $inline math$, {{cloze|alt}} (cloze cards).
// mode: "front" hides cloze answers, "back" highlights them, "plain" shows the raw braces.
function studyMath(src, display) {
  if (!window.katex) return `<code>${esc(src)}</code>`;
  try { return window.katex.renderToString(src, { displayMode: display, throwOnError: false, trust: false, maxSize: 20, maxExpand: 200, output: "html" }); }
  catch (e) { return `<code>${esc(src)}</code>`; }
}
function studyInline(text, mode) {
  // math first (on the raw text), everything else escaped
  const out = [];
  const re = /\$\$([\s\S]+?)\$\$|\$([^$\n]+?)\$/g;
  let last = 0; let m;
  while ((m = re.exec(text))) {
    out.push(studyClozeText(text.slice(last, m.index), mode));
    out.push(m[1] !== undefined ? `<div class="st-math-block">${studyMath(m[1], true)}</div>` : studyMath(m[2], false));
    last = re.lastIndex;
  }
  out.push(studyClozeText(text.slice(last), mode));
  return out.join("");
}
function studyClozeText(t, mode) {
  return esc(t).replace(/\{\{([^{}]+)\}\}/g, (all, inner) => {
    if (mode === "plain") return all;
    const shown = inner.split("|")[0];
    return mode === "front" ? '<span class="st-blank">[ … ]</span>' : `<mark class="st-cloze">${shown}</mark>`;
  }).replace(/\n/g, "<br>");
}
function studyRich(text, mode) {
  if (!text) return "";
  const parts = String(text).split(/```/);
  return parts.map((p, i) => {
    if (i % 2 === 1) return `<pre class="st-code" dir="ltr"><code>${esc(p.replace(/^[a-z0-9+#-]*\n/i, ""))}</code></pre>`;
    return studyInline(p, mode);
  }).join("");
}
// Text direction per card side: Latin-only text reads left-to-right.
function studyDir(text) { return /[؀-ۿ]/.test(text || "") ? "rtl" : (/[A-Za-z]/.test(text || "") ? "ltr" : "auto"); }

function studySideHTML(side, mode) {
  return `<div class="st-side" dir="${studyDir(side.text)}">
    ${side.image ? `<img class="st-img" src="${esc(absUrl(side.image))}" alt="" loading="lazy" />` : ""}
    ${side.text ? `<div class="st-text">${studyRich(side.text, mode)}</div>` : ""}
    ${side.audio ? `<audio class="st-audio" controls preload="none" src="${esc(absUrl(side.audio))}"></audio>` : ""}
  </div>`;
}

const STUDY_TYPES = { basic: "عادي", reverse: "بالاتجاهين", cloze: "إكمال فراغ" };
const STUDY_RATINGS = [
  { r: 1, label: "لم أتذكر", cls: "st-r1" },
  { r: 2, label: "صعب", cls: "st-r2" },
  { r: 3, label: "جيد", cls: "st-r3" },
  { r: 4, label: "سهل", cls: "st-r4" },
];
function studyInterval(p) {
  if (!p) return "";
  if (p.minutes) return `${p.minutes} د`;
  if (p.days < 30) return `${p.days} يوم`;
  if (p.days < 365) return `${Math.round(p.days / 30)} شهر`;
  return `${(p.days / 365).toFixed(1)} سنة`;
}

/* ---------------- media upload ---------------- */
// Images are re-encoded in the browser (max 1280px, JPEG) until they fit in 300 KB.
function studyCompressImage(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = async () => {
      URL.revokeObjectURL(url);
      let max = 1280; let q = 0.85;
      for (let i = 0; i < 8; i++) {
        let { width: w, height: h } = img;
        const scale = Math.min(1, max / Math.max(w, h));
        w = Math.round(w * scale); h = Math.round(h * scale);
        const c = document.createElement("canvas"); c.width = w; c.height = h;
        const ctx = c.getContext("2d"); ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, w, h); ctx.drawImage(img, 0, 0, w, h);
        const blob = await new Promise((res) => c.toBlob(res, "image/jpeg", q));
        if (blob && blob.size <= 300 * 1024) return resolve(blob);
        if (q > 0.55) q -= 0.15; else max = Math.round(max * 0.75);
      }
      reject(new Error("تعذّر تصغير الصورة إلى أقل من 300 كيلوبايت"));
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("تعذّرت قراءة الصورة")); };
    img.src = url;
  });
}
async function studyUpload(blob, kind, courseId) {
  const q = `kind=${kind}${courseId ? `&courseId=${encodeURIComponent(courseId)}` : ""}`;
  const res = await fetch(`${API_BASE}/media?${q}`, { method: "PUT", headers: { Authorization: "Bearer " + getToken(), "Content-Type": "application/octet-stream" }, body: blob });
  let data = null; try { data = await res.json(); } catch (e) { /* none */ }
  if (!res.ok) throw new Error((data && data.error) || "فشل رفع الملف");
  return data;
}

/* ---------------- card editor (shared by students and staff) ---------------- */
// ctx: { base: "/study" | "/study-manage", deckId, courseId (staff uploads), card?, onSaved }
function studyCardForm(ctx) {
  const c = ctx.card || { type: "basic" };
  const media = {
    frontImageId: c.frontImageId || null, frontAudioId: c.frontAudioId || null, backImageId: c.backImageId || null, backAudioId: c.backAudioId || null,
    frontImage: c.frontImage || null, frontAudio: c.frontAudio || null, backImage: c.backImage || null, backAudio: c.backAudio || null,
  };
  const slot = (side, kind) => `
    <div class="st-media-slot" data-side="${side}" data-kind="${kind}">
      <span class="st-media-preview" id="mp-${side}-${kind}"></span>
      <label class="btn btn-sm btn-ghost">${kind === "image" ? "🖼 صورة" : "🔊 صوت"}<input type="file" accept="${kind === "image" ? "image/*" : "audio/*"}" class="hidden st-file" data-side="${side}" data-kind="${kind}" /></label>
      ${kind === "audio" && window.MediaRecorder ? `<button type="button" class="btn btn-sm btn-ghost st-rec" data-side="${side}">⏺ تسجيل</button>` : ""}
    </div>`;
  openModal(c.id ? "تعديل الكرت" : "كرت جديد", `
    <div class="form-grid-2">
      <div class="field"><label>نوع الكرت</label><select id="f-type">${Object.entries(STUDY_TYPES).map(([k, v]) => `<option value="${k}" ${c.type === k ? "selected" : ""}>${v}</option>`).join("")}</select></div>
    </div>
    <div class="field"><label id="f-front-label">الوجه (السؤال)</label><textarea id="f-front" rows="3">${esc(c.front || "")}</textarea>${slot("front", "image")}${slot("front", "audio")}</div>
    <div class="field" id="back-field"><label>الظهر (الجواب)</label><textarea id="f-back" rows="3">${esc(c.back || "")}</textarea>${slot("back", "image")}${slot("back", "audio")}</div>
    <div class="field"><label>ملاحظة (اختياري، تظهر مع الجواب)</label><input id="f-note" value="${esc(c.note || "")}" /></div>
    <details class="st-help"><summary>تنسيق النص: معادلات، كود، فراغات</summary>
      <div class="muted small">معادلة داخل السطر: <code dir="ltr">$x^2+1$</code> · معادلة مستقلة: <code dir="ltr">$$\\frac{a}{b}$$</code> · كود: ضعه بين <code dir="ltr">\`\`\`</code> و <code dir="ltr">\`\`\`</code> · كرت إكمال: <code dir="ltr">I {{am}} a student</code> (يقبل <code dir="ltr">{{color|colour}}</code>).</div>
    </details>
    <div class="st-preview-wrap"><div class="muted small">معاينة</div><div class="st-preview" id="f-preview"></div></div>
    <div id="form-error" class="error-text hidden"></div>
    <div class="modal-actions"><button class="btn btn-ghost" id="cancel-btn">إلغاء</button>${c.id ? "" : '<button class="btn btn-outline" id="save-next">حفظ وإضافة آخر</button>'}<button class="btn btn-primary" id="save-btn">حفظ</button></div>`, 620);

  const typeSel = document.getElementById("f-type");
  function drawMedia() {
    for (const side of ["front", "back"]) for (const kind of ["image", "audio"]) {
      const key = side + (kind === "image" ? "Image" : "Audio");
      const el = document.getElementById(`mp-${side}-${kind}`);
      el.innerHTML = media[key + "Id"] ? `${kind === "image" ? `<img src="${esc(absUrl(media[key]))}" alt="" />` : `<audio controls preload="none" src="${esc(absUrl(media[key]))}"></audio>`}<button type="button" class="icon-btn st-rm" data-key="${key}" title="إزالة">✕</button>` : "";
    }
    document.querySelectorAll(".st-rm").forEach((b) => b.addEventListener("click", () => { media[b.dataset.key + "Id"] = null; media[b.dataset.key] = null; drawMedia(); drawPreview(); }));
  }
  function drawPreview() {
    const t = typeSel.value;
    document.getElementById("back-field").style.display = t === "cloze" ? "none" : "";
    document.getElementById("f-front-label").textContent = t === "cloze" ? "النص مع الفراغات {{…}}" : "الوجه (السؤال)";
    const front = document.getElementById("f-front").value; const back = document.getElementById("f-back").value;
    document.getElementById("f-preview").innerHTML = `
      <div class="st-card st-card-sm">${studySideHTML({ text: front, image: media.frontImage }, "front")}</div>
      <div class="st-card st-card-sm st-card-back">${t === "cloze" ? studySideHTML({ text: front }, "back") : studySideHTML({ text: back, image: media.backImage }, "back")}</div>`;
  }
  async function attach(side, kind, blob) {
    try {
      const up = await studyUpload(blob, kind, ctx.courseId);
      const key = side + (kind === "image" ? "Image" : "Audio");
      media[key + "Id"] = up.id; media[key] = up.url; drawMedia(); drawPreview();
    } catch (e) { showFormError(e.message); }
  }
  document.querySelectorAll(".st-file").forEach((inp) => inp.addEventListener("change", async () => {
    const f = inp.files[0]; if (!f) return;
    try {
      if (inp.dataset.kind === "image") await attach(inp.dataset.side, "image", await studyCompressImage(f));
      else if (f.size > 1024 * 1024) showFormError("حجم الملف الصوتي يتجاوز 1 ميغابايت — استخدم مقطعًا أقصر");
      else await attach(inp.dataset.side, "audio", f);
    } catch (e) { showFormError(e.message); }
    inp.value = "";
  }));
  document.querySelectorAll(".st-rec").forEach((btn) => btn.addEventListener("click", async () => {
    if (btn._rec) { btn._rec.stop(); return; }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const rec = new MediaRecorder(stream, { audioBitsPerSecond: 32000 });
      const chunks = [];
      rec.ondataavailable = (e) => chunks.push(e.data);
      rec.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop()); clearTimeout(btn._timer); btn._rec = null; btn.textContent = "⏺ تسجيل";
        const blob = new Blob(chunks, { type: rec.mimeType });
        if (blob.size > 1024 * 1024) return showFormError("التسجيل أطول من المسموح");
        await attach(btn.dataset.side, "audio", blob);
      };
      rec.start(); btn._rec = rec; btn.textContent = "⏹ إيقاف (حتى 60 ث)";
      btn._timer = setTimeout(() => rec.state === "recording" && rec.stop(), 60000);
    } catch (e) { showFormError("تعذّر الوصول إلى الميكروفون"); }
  }));
  ["f-front", "f-back"].forEach((id) => document.getElementById(id).addEventListener("input", drawPreview));
  typeSel.addEventListener("change", drawPreview);
  drawMedia(); drawPreview();

  async function save(next) {
    const body = { type: typeSel.value, front: document.getElementById("f-front").value, back: typeSel.value === "cloze" ? "" : document.getElementById("f-back").value, note: val("f-note") };
    for (const k of ["frontImageId", "frontAudioId", "backImageId", "backAudioId"]) body[k] = media[k];
    if (body.type === "cloze") { body.backImageId = null; body.backAudioId = null; }
    try {
      if (c.id) await api(`${ctx.base}/cards/${c.id}`, { method: "PUT", body: JSON.stringify(body) });
      else await api(`${ctx.base}/decks/${ctx.deckId}/cards`, { method: "POST", body: JSON.stringify(body) });
      if (next) { studyCardForm({ ...ctx, card: { type: body.type } }); ctx.onSaved(true); } else { closeModal(); ctx.onSaved(); }
    } catch (e) { showFormError(e.message); }
  }
  document.getElementById("cancel-btn").addEventListener("click", closeModal);
  document.getElementById("save-btn").addEventListener("click", () => save(false));
  if (!c.id) document.getElementById("save-next").addEventListener("click", () => save(true));
}

function studyCardRowHTML(c, opts) {
  const front = c.type === "cloze" ? studyRich(c.front, "back") : studyRich(c.front, "front");
  return `<div class="st-card-row ${c.archivedAt ? "is-archived" : ""}">
    <div class="st-card-row-main">
      <div class="st-row-front" dir="${studyDir(c.front)}">${c.frontImage ? "🖼 " : ""}${c.frontAudio ? "🔊 " : ""}${front}</div>
      ${c.type !== "cloze" ? `<div class="st-row-back muted" dir="${studyDir(c.back)}">${c.backImage ? "🖼 " : ""}${c.backAudio ? "🔊 " : ""}${studyRich(c.back, "back")}</div>` : ""}
    </div>
    <span class="badge badge-muted">${STUDY_TYPES[c.type] || ""}</span>
    ${opts.editable ? `<span class="lms-row-actions">
      ${c.archivedAt ? `<button class="btn btn-sm btn-ghost st-card-restore" data-id="${c.id}">استعادة</button>` : `<button class="icon-btn st-card-edit" data-id="${c.id}" title="تعديل">✎</button><button class="icon-btn st-card-archive" data-id="${c.id}" title="حذف">🗑</button>`}
    </span>` : ""}
  </div>`;
}

/* ================= STUDENT: study home ================= */
async function renderStudyHome(main) {
  const o = await api("/study/overview");
  const byCourse = {};
  for (const d of o.instituteDecks) (byCourse[d.courseName || ""] = byCourse[d.courseName || ""] || []).push(d);
  const deckCard = (d) => `
    <div class="card st-deck">
      <a class="st-deck-link" href="#/study/deck/${d.id}"><h3>${esc(d.title)}</h3>
        <div class="muted small">${d.cardCount} كرت${d.studiedCount ? ` · درستَ ${d.studiedCount}` : ""}${d.dueCount ? ` · <b>${d.dueCount} للمراجعة</b>` : ""}</div></a>
      <div class="st-deck-actions">
        ${d.own ? '<span class="badge badge-info">حزمتي</span>' : d.subscribed ? `<button class="btn btn-sm btn-ghost st-unsub" data-id="${d.id}">إيقاف الدراسة</button>` : `<button class="btn btn-sm btn-primary st-sub" data-id="${d.id}">ابدأ الدراسة</button>`}
        ${d.subscribed && d.dueCount ? `<a class="btn btn-sm btn-outline" href="#/study/review/${d.id}">راجع</a>` : ""}
      </div>
    </div>`;
  const total = o.due + o.newToday;
  main.innerHTML = `
    <div class="section-header"><div><div class="eyebrow">المذاكرة الذاتية</div><h2>المذاكرة</h2></div>
      <div class="actions"><button class="btn btn-ghost" id="st-settings">⚙ الإعدادات</button></div></div>
    <div class="card st-today">
      <div><div class="st-today-num mono">${total}</div><div class="muted">${total ? `كرت لليوم: ${o.due} للمراجعة و${o.newToday} جديد` : "لا شيء للمراجعة الآن 👌"}</div></div>
      ${total ? '<a class="btn btn-primary btn-lg" href="#/study/review">ابدأ المراجعة</a>' : (o.newWaiting ? `<span class="muted small">${o.newWaiting} كرت جديد ينتظر — زِد العدد اليومي من الإعدادات إن أردت</span>` : "")}
    </div>
    <div id="st-assignments"></div>
        ${o.points.length ? `<div class="card"><h3>نقاطي</h3><div class="st-points">${o.points.map((p) => `<div class="st-point"><span>${esc(p.courseName || "حزم شخصية")}</span><b class="mono">${p.points}</b></div>`).join("")}</div></div>` : ""}
    <div id="st-practice"></div>
    <div class="section-header st-sub-head"><h3>حزمي الخاصة</h3><button class="btn btn-sm btn-primary" id="st-new-deck">+ حزمة جديدة</button></div>
    ${o.ownDecks.length ? `<div class="st-deck-grid">${o.ownDecks.map(deckCard).join("")}</div>` : '<div class="muted small st-pad">اصنع كروتك الخاصة: كلمات، قوانين، أكواد، تعاريف…</div>'}
    <div class="section-header st-sub-head"><h3>حزم المعهد</h3></div>
    ${o.instituteDecks.length ? Object.entries(byCourse).map(([name, list]) => `<div class="muted small st-course-name">${esc(name)}</div><div class="st-deck-grid">${list.map(deckCard).join("")}</div>`).join("") : emptyState("لا توجد حزم منشورة لموادك بعد")}`;

  // practice sets and assignments fill their own sections (public/js/practice.js, assignments.js)
  for (const fn of window.STUDY_HOME_SECTIONS || []) fn(main).catch(() => {});
  main.querySelectorAll(".st-sub").forEach((b) => b.addEventListener("click", async () => { await api(`/study/decks/${b.dataset.id}/subscribe`, { method: "POST" }); renderStudyHome(main); }));
  main.querySelectorAll(".st-unsub").forEach((b) => b.addEventListener("click", () => confirmDialog("إيقاف دراسة هذه الحزمة؟", "يُحفظ تقدمك، ويمكنك المتابعة لاحقًا من حيث توقفت.", async () => { await api(`/study/decks/${b.dataset.id}/subscribe`, { method: "DELETE" }); renderStudyHome(main); }, { confirmLabel: "إيقاف", danger: false })));
  document.getElementById("st-new-deck").addEventListener("click", () => studyOwnDeckForm(null, o.courses, (id) => { location.hash = `#/study/deck/${id}`; }));
  document.getElementById("st-settings").addEventListener("click", () => studySettingsForm(o.settings, () => renderStudyHome(main)));
}

function studySettingsForm(s, onSaved) {
  openModal("إعدادات المذاكرة", `
    <div class="field"><label>عدد الكروت الجديدة يوميًا</label><input type="number" id="f-new" min="0" max="200" value="${esc(s.new_per_day)}" /></div>
    <div class="field-hint" style="margin:-6px 0 12px">الكروت المستحقة للمراجعة تظهر دائمًا؛ هذا الرقم يحدّ من الكروت الجديدة فقط.</div>
    <div class="field"><label>وقت التذكير اليومي (في التطبيق)</label><input type="time" id="f-time" value="${esc(s.reminder_time || "")}" /></div>
    <div id="form-error" class="error-text hidden"></div>
    <div class="modal-actions"><button class="btn btn-ghost" id="cancel-btn">إلغاء</button><button class="btn btn-primary" id="save-btn">حفظ</button></div>`, 420);
  document.getElementById("cancel-btn").addEventListener("click", closeModal);
  document.getElementById("save-btn").addEventListener("click", async () => {
    try {
      await api("/study/settings", { method: "PUT", body: JSON.stringify({ newPerDay: Number(val("f-new")), reminderTime: val("f-time") || null }) });
      closeModal(); onSaved();
    } catch (e) { showFormError(e.message); }
  });
}

function studyOwnDeckForm(d, courses, onSaved) {
  d = d || {};
  openModal(d.id ? "تعديل الحزمة" : "حزمة جديدة", `
    <div class="field"><label>العنوان *</label><input id="f-title" value="${esc(d.title || "")}" placeholder="مثال: كلمات الوحدة الثالثة" /></div>
    <div class="field"><label>المادة (اختياري — تُحتسب النقاط لها)</label><select id="f-course"><option value="">بدون</option>${courses.map((c) => `<option value="${c.id}" ${d.courseId === c.id ? "selected" : ""}>${esc(c.name)}</option>`).join("")}</select></div>
    <div class="field"><label>وصف</label><textarea id="f-desc">${esc(d.description || "")}</textarea></div>
    <div id="form-error" class="error-text hidden"></div>
    <div class="modal-actions"><button class="btn btn-ghost" id="cancel-btn">إلغاء</button><button class="btn btn-primary" id="save-btn">حفظ</button></div>`, 460);
  document.getElementById("cancel-btn").addEventListener("click", closeModal);
  document.getElementById("save-btn").addEventListener("click", async () => {
    const body = { title: val("f-title"), courseId: val("f-course") || null, description: val("f-desc") };
    try {
      const r = d.id ? await api(`/study/decks/${d.id}`, { method: "PUT", body: JSON.stringify(body) }) : await api("/study/decks", { method: "POST", body: JSON.stringify(body) });
      closeModal(); onSaved(d.id || r.id);
    } catch (e) { showFormError(e.message); }
  });
}

/* ================= STUDENT: one deck ================= */
async function renderStudyDeck(main, id) {
  const [d, o] = await Promise.all([api(`/study/decks/${id}`), api("/study/overview")]);
  main.innerHTML = `
    <a href="#/study" class="back-link">→ المذاكرة</a>
    <div class="section-header"><div><div class="eyebrow">${d.own ? "حزمتي" : esc(d.courseName || "")}</div><h2>${esc(d.title)}</h2>
      ${d.description ? `<div class="muted small">${esc(d.description)}</div>` : ""}
      <div class="muted small">${d.cardCount} كرت · درستَ ${d.studiedCount} · ${d.dueCount} للمراجعة الآن</div></div>
      <div class="actions">
        ${d.own ? '<button class="btn btn-ghost" id="st-edit-deck">تعديل</button><button class="btn btn-ghost" id="st-arch-deck">حذف الحزمة</button><button class="btn btn-outline" id="st-add-card">+ كرت</button>' : ""}
        ${!d.subscribed ? '<button class="btn btn-primary" id="st-sub">ابدأ الدراسة</button>' : `<a class="btn btn-primary" href="#/study/review/${d.id}">راجع هذه الحزمة</a>`}
      </div></div>
    <div class="card">${d.cards.length ? d.cards.map((c) => studyCardRowHTML(c, { editable: d.own })).join("") : emptyState("لا توجد كروت بعد", d.own ? "أضف أول كرت من الزر أعلاه." : "")}</div>`;
  const reload = () => renderStudyDeck(main, id);
  const sub = document.getElementById("st-sub");
  if (sub) sub.addEventListener("click", async () => { await api(`/study/decks/${id}/subscribe`, { method: "POST" }); reload(); });
  if (!d.own) return;
  document.getElementById("st-edit-deck").addEventListener("click", () => studyOwnDeckForm(d, o.courses, reload));
  document.getElementById("st-arch-deck").addEventListener("click", () => confirmDialog("حذف هذه الحزمة؟", "تختفي الحزمة وكروتها من مراجعتك.", async () => { await api(`/study/decks/${id}/archive`, { method: "POST" }); location.hash = "#/study"; }));
  const ctx = { base: "/study", deckId: d.id, onSaved: (keepOpen) => { if (!keepOpen) reload(); } };
  document.getElementById("st-add-card").addEventListener("click", () => studyCardForm({ ...ctx, onSaved: (keepOpen) => { if (!keepOpen) reload(); else studyDirty = true; } }));
  main.querySelectorAll(".st-card-edit").forEach((b) => b.addEventListener("click", () => studyCardForm({ ...ctx, card: d.cards.find((c) => c.id === Number(b.dataset.id)) })));
  main.querySelectorAll(".st-card-archive").forEach((b) => b.addEventListener("click", () => confirmDialog("حذف هذا الكرت؟", "", async () => { await api(`/study/cards/${b.dataset.id}/archive`, { method: "POST" }); reload(); })));
}
let studyDirty = false;
// "Save and add another" keeps the modal open; refresh the page behind it when it closes.
new MutationObserver(() => {
  if (studyDirty && !document.getElementById("modal-overlay")) { studyDirty = false; if (typeof route === "function") route(); }
}).observe(document.getElementById("modal-root") || document.body, { childList: true });

/* ================= STUDENT: review session ================= */
// Reviews go through studySubmitReview (public/js/offline.js replaces it with a version
// that queues ratings while offline).
async function studySubmitReview(body) {
  return api("/study/review", { method: "POST", body: JSON.stringify(body) });
}
async function studyLoadQueue(deckId) {
  return api(`/study/review${deckId ? `?deckId=${encodeURIComponent(deckId)}` : ""}`);
}
function studyClientId() {
  return (window.crypto && crypto.randomUUID) ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2);
}

async function renderStudyReview(main, deckId) {
  const q = await studyLoadQueue(deckId);
  const items = q.items.slice();
  let done = 0; let again = 0; let earned = 0; let shown = false; let busy = false;
  const backHref = deckId ? `#/study/deck/${deckId}` : "#/study";
  function finish() {
    main.innerHTML = `<a href="${backHref}" class="back-link">→ رجوع</a>
      <div class="card st-done"><div class="st-done-icon">✅</div><h2>أحسنت! انتهت مراجعة اليوم</h2>
        <div class="muted">${done} مراجعة${earned ? ` · +${earned} نقطة` : ""}</div>
        <a class="btn btn-primary" href="#/study">العودة إلى المذاكرة</a></div>`;
  }
  function draw() {
    if (!items.length) return finish();
    const it = items[0];
    const front = it.type === "cloze" ? studySideHTML({ text: it.front, image: it.frontImage, audio: it.frontAudio }, "front")
      : studySideHTML({ text: it.front, image: it.frontImage, audio: it.frontAudio }, "front");
    const back = it.type === "cloze" ? studySideHTML({ text: it.front, image: it.frontImage }, "back")
      : studySideHTML({ text: it.back, image: it.backImage, audio: it.backAudio }, "back");
    main.innerHTML = `
      <div class="st-review-top"><a href="${backHref}" class="back-link">→ إنهاء</a>
        <span class="muted small">${esc(it.deckTitle)}${it.isNew ? ' · <span class="badge badge-info">جديد</span>' : ""}${it.direction === 1 ? " · ↩ معكوس" : ""}</span>
        <span class="mono small">${items.length} متبقٍ</span></div>
      <div class="st-card st-review-card">${front}
        ${shown ? `<hr class="st-divider" />${back}${it.note ? `<div class="st-note muted small" dir="${studyDir(it.note)}">${studyRich(it.note, "back")}</div>` : ""}` : ""}
      </div>
      <div class="st-review-actions">
        ${shown ? STUDY_RATINGS.map((x) => `<button class="btn st-rate ${x.cls}" data-r="${x.r}"><span>${x.label}</span><small>${studyInterval(it.preview[x.r - 1])}</small></button>`).join("")
          : '<button class="btn btn-primary btn-lg st-show" id="st-show">أظهر الجواب</button>'}
      </div>
      <div class="muted small st-keys">لوحة المفاتيح: مسافة = إظهار، 1–4 = التقييم</div>`;
    if (!shown) document.getElementById("st-show").addEventListener("click", () => { shown = true; draw(); });
    main.querySelectorAll(".st-rate").forEach((b) => b.addEventListener("click", () => rate(Number(b.dataset.r))));
    if (shown) { const a = main.querySelector(".st-review-card .st-side:last-of-type audio"); if (a && it.type !== "cloze") a.play().catch(() => {}); }
  }
  async function rate(r) {
    if (busy) return; busy = true;
    const it = items[0];
    try {
      const out = await studySubmitReview({ cardId: it.cardId, direction: it.direction, rating: r, clientId: studyClientId(), reviewedAt: new Date().toISOString() });
      earned += (out && out.points) || 0;
      items.shift(); done++;
      // "again": see it once more at the end of this session
      if (r === 1 && again < 50) { again++; items.push({ ...it, isNew: false, preview: [{ rating: 1, minutes: 10 }, { rating: 2, days: 1 }, { rating: 3, days: 1 }, { rating: 4, days: 3 }] }); }
      shown = false; draw();
    } catch (e) { alert(e.message); } finally { busy = false; }
  }
  function onKey(e) {
    if (!document.body.contains(main) || !location.hash.startsWith("#/study/review")) { document.removeEventListener("keydown", onKey); return; }
    if (document.getElementById("modal-overlay")) return;
    if (e.key === " " && !shown) { e.preventDefault(); shown = true; draw(); }
    else if (shown && ["1", "2", "3", "4"].includes(e.key)) rate(Number(e.key));
  }
  document.addEventListener("keydown", onKey);
  if (!items.length) {
    main.innerHTML = `<a href="${backHref}" class="back-link">→ رجوع</a>${emptyState("لا توجد كروت للمراجعة الآن", q.newWaiting ? "انتهت حصة الكروت الجديدة لليوم — عُد غدًا أو غيّرها من الإعدادات." : "اشترك في حزمة أو أنشئ حزمتك الخاصة.")}`;
    return;
  }
  draw();
}

/* ================= STAFF / TEACHER: study material of a course ================= */
function studyBackToCourse(courseId) {
  return `<a href="#/curriculum/${courseId}" class="back-link">→ محرر المنهاج</a>`;
}
async function renderStudyCourse(main, courseId, tab) {
  tab = tab || "decks";
  const course = await api(`/curriculum/courses/${courseId}`);
  const tabs = [["decks", "🃏 بطاقات المذاكرة"]].concat(window.STUDY_EXTRA_TABS || [], [["points", "⭐ نقاط الطلاب"]]);
  main.innerHTML = `${studyBackToCourse(courseId)}
    <div class="section-header"><div><div class="eyebrow">أدوات المذاكرة</div><h2>${esc(course.name)}</h2></div></div>
    <div class="st-tabs">${tabs.map(([k, l]) => `<a class="st-tab ${k === tab ? "active" : ""}" href="#/study-course/${courseId}/${k}">${l}</a>`).join("")}</div>
    <div id="st-tab-body"></div>`;
  const body = document.getElementById("st-tab-body");
  if (tab === "points") return studyPointsTab(body, courseId);
  if (window.STUDY_TAB_RENDERERS && window.STUDY_TAB_RENDERERS[tab]) return window.STUDY_TAB_RENDERERS[tab](body, courseId);
  return studyDecksTab(body, courseId);
}

async function studyDecksTab(body, courseId) {
  let showArchived = false;
  async function draw() {
    const decks = await api(`/study-manage/decks?courseId=${courseId}${showArchived ? "&includeArchived=1" : ""}`);
    body.innerHTML = `
      <div class="section-header st-sub-head"><div class="muted small">حزم الكروت المنشورة تظهر لطلاب الكورس، ويختار كل طالب ما يدرسه. الجدولة الذكية تحدد متى يراجع كل كرت.</div>
        <div class="actions"><label class="check-line lms-inline-check"><input type="checkbox" id="st-arch" ${showArchived ? "checked" : ""} /> <span>إظهار المؤرشف</span></label>
        <button class="btn btn-primary" id="st-new">+ حزمة جديدة</button></div></div>
      ${decks.length ? `<div class="st-deck-grid">${decks.map((d) => `
        <a class="card st-deck st-deck-link ${d.archived_at ? "is-archived" : ""}" href="#/study-deck/${d.id}">
          <div>${d.status === "published" ? '<span class="badge badge-success">منشورة</span>' : '<span class="badge badge-muted">مسودة</span>'}${d.archived_at ? ' <span class="badge badge-warning">مؤرشفة</span>' : ""}</div>
          <h3>${esc(d.title)}</h3><div class="muted small">${d.cardCount} كرت · ${d.subscribers} طالب يدرسها</div></a>`).join("")}</div>` : emptyState("لا توجد حزم بعد", "أنشئ حزمة كروت لكلمات أو قوانين أو مفاهيم الكورس.")}`;
    document.getElementById("st-arch").addEventListener("change", (e) => { showArchived = e.target.checked; draw(); });
    document.getElementById("st-new").addEventListener("click", () => studyManageDeckForm({ courseId }, (id) => { location.hash = `#/study-deck/${id}`; }));
  }
  await draw();
}

async function studyPointsTab(body, courseId) {
  const rows = await api(`/study-manage/points?courseId=${courseId}`);
  body.innerHTML = `<div class="card"><div class="muted small" style="margin-bottom:10px">نقاط يجمعها الطالب من المراجعة والتدريب والوظائف في هذا الكورس. لا ترتيب ولا مقارنة بين الطلاب.</div>
    ${rows.length ? `<table class="table"><thead><tr><th>الطالب</th><th style="text-align:end">النقاط</th></tr></thead><tbody>${rows.map((r) => `<tr><td>${esc(r.name)}</td><td class="mono" style="text-align:end">${r.points}</td></tr>`).join("")}</tbody></table>` : emptyState("لا يوجد طلاب")}</div>`;
}

function studyManageDeckForm(d, onSaved) {
  openModal(d.id ? "تعديل الحزمة" : "حزمة جديدة", `
    <div class="field"><label>العنوان *</label><input id="f-title" value="${esc(d.title || "")}" /></div>
    <div class="field"><label>الوصف</label><textarea id="f-desc">${esc(d.description || "")}</textarea></div>
    <div class="field"><label>الحالة</label><select id="f-status"><option value="draft" ${d.status !== "published" ? "selected" : ""}>مسودة (مخفية عن الطلاب)</option><option value="published" ${d.status === "published" ? "selected" : ""}>منشورة لطلاب الكورس</option></select></div>
    <div id="form-error" class="error-text hidden"></div>
    <div class="modal-actions"><button class="btn btn-ghost" id="cancel-btn">إلغاء</button><button class="btn btn-primary" id="save-btn">حفظ</button></div>`, 460);
  document.getElementById("cancel-btn").addEventListener("click", closeModal);
  document.getElementById("save-btn").addEventListener("click", async () => {
    const b = { title: val("f-title"), description: val("f-desc"), status: val("f-status"), courseId: d.courseId };
    try {
      const r = d.id ? await api(`/study-manage/decks/${d.id}`, { method: "PUT", body: JSON.stringify(b) }) : await api("/study-manage/decks", { method: "POST", body: JSON.stringify(b) });
      closeModal(); onSaved(d.id || r.id);
    } catch (e) { showFormError(e.message); }
  });
}

async function renderStudyManageDeck(main, id) {
  let showArchived = false;
  async function draw() {
    const d = await api(`/study-manage/decks/${id}${showArchived ? "?includeArchived=1" : ""}`);
    main.innerHTML = `<a href="#/study-course/${d.course_id}/decks" class="back-link">→ أدوات المذاكرة — ${esc(d.courseName || "")}</a>
      <div class="section-header"><div><div class="eyebrow">حزمة كروت ${d.status === "published" ? '<span class="badge badge-success">منشورة</span>' : '<span class="badge badge-muted">مسودة</span>'}${d.archived_at ? ' <span class="badge badge-warning">مؤرشفة</span>' : ""}</div>
        <h2>${esc(d.title)}</h2>${d.description ? `<div class="muted small">${esc(d.description)}</div>` : ""}</div>
        <div class="actions">
          <label class="check-line lms-inline-check"><input type="checkbox" id="st-arch" ${showArchived ? "checked" : ""} /> <span>إظهار المحذوف</span></label>
          <button class="btn btn-ghost" id="st-edit">تعديل</button>
          ${d.archived_at ? '<button class="btn btn-ghost" id="st-restore">استعادة الحزمة</button>' : '<button class="btn btn-ghost" id="st-archive">أرشفة</button>'}
          <button class="btn btn-outline" id="st-import">⬆ استيراد CSV</button>
          <button class="btn btn-primary" id="st-add">+ كرت</button>
        </div></div>
      <div class="card">${d.cards.length ? d.cards.map((c) => studyCardRowHTML(c, { editable: true })).join("") : emptyState("لا توجد كروت بعد")}</div>`;
    const ctx = { base: "/study-manage", deckId: d.id, courseId: d.course_id, onSaved: (keepOpen) => { if (keepOpen) studyDirty = true; else draw(); } };
    document.getElementById("st-arch").addEventListener("change", (e) => { showArchived = e.target.checked; draw(); });
    document.getElementById("st-edit").addEventListener("click", () => studyManageDeckForm({ id: d.id, title: d.title, description: d.description, status: d.status, courseId: d.course_id }, draw));
    const ar = document.getElementById("st-archive");
    if (ar) ar.addEventListener("click", () => confirmDialog("أرشفة الحزمة؟", "تختفي عن الطلاب، ويبقى سجل مراجعاتهم. يمكن استعادتها لاحقًا.", async () => { await api(`/study-manage/decks/${d.id}/archive`, { method: "POST" }); draw(); }, { confirmLabel: "أرشفة" }));
    const rs = document.getElementById("st-restore");
    if (rs) rs.addEventListener("click", async () => { await api(`/study-manage/decks/${d.id}/restore`, { method: "POST" }); draw(); });
    document.getElementById("st-add").addEventListener("click", () => studyCardForm(ctx));
    document.getElementById("st-import").addEventListener("click", () => studyImportForm(d.id, draw));
    main.querySelectorAll(".st-card-edit").forEach((b) => b.addEventListener("click", () => studyCardForm({ ...ctx, card: d.cards.find((c) => c.id === Number(b.dataset.id)) })));
    main.querySelectorAll(".st-card-archive").forEach((b) => b.addEventListener("click", () => confirmDialog("حذف هذا الكرت؟", "يمكن استعادته من «إظهار المحذوف».", async () => { await api(`/study-manage/cards/${b.dataset.id}/archive`, { method: "POST" }); draw(); })));
    main.querySelectorAll(".st-card-restore").forEach((b) => b.addEventListener("click", async () => { await api(`/study-manage/cards/${b.dataset.id}/restore`, { method: "POST" }); draw(); }));
  }
  await draw();
}

function studyImportForm(deckId, onDone) {
  openModal("استيراد كروت من CSV", `
    <div class="muted small">ملف CSV (UTF-8) بأعمدة: <code dir="ltr">front,back,note,type</code> — السطر الأول للعناوين، و<code>type</code> اختياري (basic أو reverse أو cloze). لا يُستورد شيء إن وُجد خطأ، والكروت المكررة تُتجاهل.</div>
    <div class="field" style="margin-top:12px"><input type="file" id="f-file" accept=".csv,text/csv" /></div>
    <div id="form-error" class="error-text hidden"></div><ul class="lms-error-list" id="f-errors"></ul>
    <div class="modal-actions"><button class="btn btn-ghost" id="cancel-btn">إلغاء</button><button class="btn btn-primary" id="save-btn">استيراد</button></div>`, 520);
  document.getElementById("cancel-btn").addEventListener("click", closeModal);
  document.getElementById("save-btn").addEventListener("click", async () => {
    const f = document.getElementById("f-file").files[0];
    if (!f) return showFormError("اختر ملفًا");
    try {
      const r = await api(`/study-manage/decks/${deckId}/import`, { method: "POST", body: JSON.stringify({ content: await f.text() }) });
      closeModal(); alert(`أُضيف ${r.created} كرت${r.skipped ? ` وتُجوهل ${r.skipped} مكرر` : ""}`); onDone();
    } catch (e) {
      showFormError(e.message);
      document.getElementById("f-errors").innerHTML = ((e.body && e.body.errors) || []).map((x) => `<li>${esc(x)}</li>`).join("");
    }
  });
}
