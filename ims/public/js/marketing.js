/* Content marketing section (admin + staff): #/marketing[/tab] · #/marketing/project/:id ·
   #/marketing/design/:id. Images are drawn by public/js/mkt-render.js; reels are rendered
   on the server (ffmpeg) from PNG layers drawn here. */

const MKT_KINDS = { post: "منشور", carousel: "كاروسيل", story: "ستوري", reel: "ريلز" };
const MKT_KIND_ICONS = { post: "🖼", carousel: "🗂", story: "📱", reel: "🎬" };
const MKT_GOALS = { tip: "معلومة تعليمية تبني الثقة", enroll: "جذب طلاب للتسجيل", engage: "زيادة التفاعل (أسئلة وتحديات)", showcase: "عرض جودة التعليم", announce: "إعلان (كورس، موعد، عرض)" };
const MKT_TONES = { friendly: "ودّية وبسيطة", professional: "احترافية", energetic: "حماسية وشبابية" };
const MKT_SOURCES = { text: "نص أكتبه", course: "كورس", lesson: "درس", deck: "حزمة كروت", practice: "تدريب", file: "ملف PDF من درس" };

let MKT_STATUS = null;
async function mktStatus(force) { if (!MKT_STATUS || force) MKT_STATUS = await api("/marketing/status"); return MKT_STATUS; }

function mktUrl(u) { return u ? absUrl(u) : null; }
function mktBusy(btn, label) { const old = btn.textContent; btn.disabled = true; btn.textContent = label; return () => { btn.disabled = false; btn.textContent = old; }; }

async function renderMarketing(main, sub, id) {
  if (sub === "project" && id) return mktProjectPage(main, id);
  if (sub === "design" && id) return mktDesignEditor(main, id);
  const tab = ["projects", "designs", "library", "settings"].includes(sub) ? sub : "projects";
  const st = await mktStatus(true);
  main.innerHTML = `
    <div class="section-header"><div><div class="eyebrow">التسويق بالمحتوى</div><h2>التسويق</h2></div>
      <div class="actions"><button class="btn btn-outline" id="mk-blank">+ تصميم فارغ</button><button class="btn btn-primary" id="mk-new">✨ أفكار جديدة</button></div></div>
    ${!st.ai.configured ? '<div class="card mk-warn">الذكاء الاصطناعي غير مُعدّ بعد — يمكنك التصميم يدويًا بالقوالب، ولتوليد الأفكار والنصوص راجع تبويب «الإعدادات».</div>' : ""}
    <div class="st-tabs">${[["projects", "💡 المشاريع والأفكار"], ["designs", "🎨 التصاميم"], ["library", "🗃 الملفات"], ["settings", "⚙ الإعدادات"]]
      .map(([k, l]) => `<a class="st-tab ${k === tab ? "active" : ""}" href="#/marketing/${k}">${l}</a>`).join("")}</div>
    <div id="mk-body"></div>`;
  document.getElementById("mk-new").addEventListener("click", () => mktNewProjectForm(st));
  document.getElementById("mk-blank").addEventListener("click", () => mktKindPicker(async (kind) => {
    const r = await api("/marketing/designs", { method: "POST", body: JSON.stringify({ kind }) });
    location.hash = `#/marketing/design/${r.id}`;
  }));
  const body = document.getElementById("mk-body");
  if (tab === "designs") return mktDesignsTab(body);
  if (tab === "library") return mktLibraryTab(body, st);
  if (tab === "settings") return mktSettingsTab(body, st);
  return mktProjectsTab(body);
}

function mktKindPicker(onPick) {
  openModal("نوع التصميم", `<div class="mk-kinds">${Object.entries(MKT_KINDS).map(([k, l]) => `<button class="mk-kind" data-k="${k}"><span>${MKT_KIND_ICONS[k]}</span>${l}</button>`).join("")}</div>`, 460);
  document.querySelectorAll(".mk-kind").forEach((b) => b.addEventListener("click", async () => { try { await onPick(b.dataset.k); closeModal(); } catch (e) { alert(e.message); } }));
}

/* ---------------- projects ---------------- */
async function mktProjectsTab(body) {
  const list = await api("/marketing/projects");
  body.innerHTML = list.length ? `<div class="st-deck-grid">${list.map((p) => `
    <a class="card st-deck st-deck-link" href="#/marketing/project/${p.id}">
      <div class="muted small">${esc(MKT_SOURCES[p.sourceType] || "")} · ${esc(MKT_GOALS[p.brief.goal] || "")}</div>
      <h3>${esc(p.title)}</h3><div class="muted small">${p.ideaCount} فكرة · ${p.designs} تصميم · ${esc(fmtDate(p.createdAt))}</div></a>`).join("")}</div>`
    : emptyState("لا توجد مشاريع بعد", "ابدأ بـ «أفكار جديدة»: اختر درسًا أو كورسًا أو اكتب نصًا، وسيقترح الذكاء الاصطناعي أفكار منشورات.");
}

async function mktNewProjectForm(st) {
  const src = await api("/marketing/sources");
  const opt = (list, label) => list.map((x) => `<option value="${x.id}">${esc(label(x))}</option>`).join("");
  const lists = {
    course: opt(src.courses, (c) => c.name),
    lesson: opt(src.lessons, (l) => `${l.course_name} › ${l.module_title} › ${l.title}`),
    deck: opt(src.decks, (d) => `${d.course_name} › ${d.title}`),
    practice: opt(src.practice, (p) => `${p.course_name} › ${p.title}`),
    file: opt(src.files, (f) => `${f.course_name} › ${f.lesson_title} › ${f.title}`),
  };
  openModal("أفكار منشورات جديدة", `
    <div class="form-grid-2">
      <div class="field"><label>المصدر</label><select id="f-src">${Object.entries(MKT_SOURCES).map(([k, v]) => `<option value="${k}">${v}</option>`).join("")}</select></div>
      <div class="field"><label>الهدف</label><select id="f-goal">${Object.entries(MKT_GOALS).map(([k, v]) => `<option value="${k}">${v}</option>`).join("")}</select></div>
    </div>
    <div class="field" id="w-text"><label>النص</label><textarea id="f-text" rows="5" placeholder="مثال: نطلق كورس برمجة بايثون للمبتدئين، 8 أسابيع، يبدأ أول الشهر…"></textarea></div>
    <div class="field hidden" id="w-item"><label id="f-item-label">العنصر</label><select id="f-item"></select></div>
    <div class="form-grid-2">
      <div class="field"><label>النبرة</label><select id="f-tone">${Object.entries(MKT_TONES).map(([k, v]) => `<option value="${k}">${v}</option>`).join("")}</select></div>
      <div class="field"><label>عدد الأفكار</label><input type="number" id="f-count" min="3" max="10" value="6" /></div>
    </div>
    <div class="field"><label>الجمهور (اختياري)</label><input id="f-aud" placeholder="مثال: طلاب الثانوية وأهاليهم في الحسكة" /></div>
    <div class="field"><label>تعليمات إضافية (اختياري)</label><input id="f-extra" placeholder="مثال: ركّز على الخصم المبكر، واذكر أن الكورس أونلاين" /></div>
    ${!st.ai.configured ? '<div class="field-hint">الذكاء الاصطناعي غير مُعدّ: سيُحفظ المشروع دون أفكار، ويمكنك التصميم يدويًا.</div>' : '<div class="field-hint">يُرسَل للذكاء الاصطناعي محتوى المصدر فقط — لا بيانات طلاب.</div>'}
    <div id="form-error" class="error-text hidden"></div>
    <div class="modal-actions"><button class="btn btn-ghost" id="cancel-btn">إلغاء</button><button class="btn btn-primary" id="save-btn">${st.ai.configured ? "✨ ولّد الأفكار" : "حفظ المشروع"}</button></div>`, 620);
  const srcSel = document.getElementById("f-src");
  const toggle = () => {
    const t = srcSel.value;
    document.getElementById("w-text").classList.toggle("hidden", t !== "text");
    document.getElementById("w-item").classList.toggle("hidden", t === "text");
    if (t !== "text") {
      document.getElementById("f-item-label").textContent = MKT_SOURCES[t];
      document.getElementById("f-item").innerHTML = lists[t] || "";
      if (!lists[t]) document.getElementById("f-item").innerHTML = '<option value="">لا يوجد عناصر</option>';
    }
  };
  srcSel.addEventListener("change", toggle); toggle();
  document.getElementById("cancel-btn").addEventListener("click", closeModal);
  document.getElementById("save-btn").addEventListener("click", async (e) => {
    const done = mktBusy(e.target, "جارٍ توليد الأفكار… (قد يستغرق دقيقة)");
    try {
      const b = { sourceType: srcSel.value, sourceRef: Number(val("f-item")) || null, text: document.getElementById("f-text").value, goal: val("f-goal"), tone: val("f-tone"),
        count: Number(val("f-count")), audience: val("f-aud"), extra: val("f-extra"), generate: st.ai.configured };
      const r = await api("/marketing/projects", { method: "POST", body: JSON.stringify(b) });
      closeModal(); location.hash = `#/marketing/project/${r.id}`;
    } catch (err) { done(); showFormError(err.message); }
  });
}

async function mktProjectPage(main, id) {
  const [p, st] = await Promise.all([api(`/marketing/projects/${id}`), mktStatus()]);
  main.innerHTML = `<a href="#/marketing/projects" class="back-link">→ التسويق</a>
    <div class="section-header"><div><div class="eyebrow">${esc(MKT_SOURCES[p.sourceType] || "")} · ${esc(MKT_GOALS[p.brief.goal] || "")} · نبرة ${esc(MKT_TONES[p.brief.tone] || "")}</div><h2>${esc(p.title)}</h2></div>
      <div class="actions">${st.ai.configured ? '<button class="btn btn-outline" id="mk-more">✨ أفكار أخرى</button>' : ""}<button class="btn btn-ghost" id="mk-arch">أرشفة</button></div></div>
    <details class="card mk-source"><summary class="muted small">المحتوى المصدر</summary><div class="mk-source-text" dir="auto">${esc(p.sourceText || "")}</div></details>
    ${p.designs.length ? `<h3>تصاميم هذا المشروع</h3><div class="st-deck-grid">${p.designs.map(mktDesignCard).join("")}</div>` : ""}
    <h3>الأفكار (${p.ideas.length})</h3>
    ${p.ideas.length ? `<div class="mk-ideas">${p.ideas.map((i, n) => `
      <div class="card mk-idea">
        <div class="mk-idea-head"><span class="badge badge-info">${MKT_KIND_ICONS[i.format]} ${MKT_KINDS[i.format]}</span><h3>${esc(i.title)}</h3></div>
        ${i.hook ? `<div class="mk-hook">«${esc(i.hook)}»</div>` : ""}
        ${i.angle ? `<div class="muted small">${esc(i.angle)}</div>` : ""}
        ${i.points.length ? `<ul class="mk-points">${i.points.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>` : ""}
        <div class="mk-idea-actions">${Object.entries(MKT_KINDS).map(([k, l]) => `<button class="btn btn-sm ${k === i.format ? "btn-primary" : "btn-ghost"} mk-make" data-i="${n}" data-k="${k}">${MKT_KIND_ICONS[k]} ${l}</button>`).join("")}</div>
      </div>`).join("")}</div>` : emptyState("لا توجد أفكار", st.ai.configured ? "اضغط «أفكار أخرى»." : "أعدّ الذكاء الاصطناعي لتوليد الأفكار، أو أنشئ تصميمًا فارغًا.")}`;
  const more = document.getElementById("mk-more");
  if (more) more.addEventListener("click", async () => {
    const done = mktBusy(more, "جارٍ التوليد…");
    try { await api(`/marketing/projects/${id}/ideas`, { method: "POST", body: "{}" }); mktProjectPage(main, id); } catch (e) { done(); alert(e.message); }
  });
  document.getElementById("mk-arch").addEventListener("click", () => confirmDialog("أرشفة المشروع؟", "تبقى تصاميمه في تبويب التصاميم.", async () => { await api(`/marketing/projects/${id}/archive`, { method: "POST" }); location.hash = "#/marketing/projects"; }, { confirmLabel: "أرشفة" }));
  main.querySelectorAll(".mk-make").forEach((b) => b.addEventListener("click", async () => {
    main.querySelectorAll(".mk-make").forEach((x) => { x.disabled = true; });
    b.textContent = "جارٍ الكتابة…";
    try {
      const r = await api("/marketing/designs", { method: "POST", body: JSON.stringify({ projectId: Number(id), ideaIndex: Number(b.dataset.i), kind: b.dataset.k }) });
      location.hash = `#/marketing/design/${r.id}`;
    } catch (e) { alert(e.message); mktProjectPage(main, id); }
  }));
}

function mktDesignCard(d) {
  return `<a class="card st-deck st-deck-link" href="#/marketing/design/${d.id}">
    <div><span class="badge badge-muted">${MKT_KIND_ICONS[d.kind]} ${MKT_KINDS[d.kind]}</span> <span class="muted small">${d.slides} ${d.kind === "reel" ? "مشهد" : "شريحة"}</span></div>
    <h3>${esc(d.title)}</h3><div class="muted small mk-clip">${esc(d.firstHeading || "")}</div></a>`;
}

async function mktDesignsTab(body) {
  const list = await api("/marketing/designs");
  body.innerHTML = list.length ? `<div class="st-deck-grid">${list.map(mktDesignCard).join("")}</div>` : emptyState("لا توجد تصاميم بعد");
}

/* ---------------- library ---------------- */
function mktUpload(file, kind, onProgress) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", `${API_BASE}/marketing/assets?kind=${kind}&name=${encodeURIComponent(file.name.slice(0, 150))}`);
    xhr.setRequestHeader("Authorization", "Bearer " + getToken());
    xhr.setRequestHeader("Content-Type", "application/octet-stream");
    xhr.upload.onprogress = (e) => { if (e.lengthComputable && onProgress) onProgress(Math.round((e.loaded / e.total) * 100)); };
    xhr.onload = () => { let d = null; try { d = JSON.parse(xhr.responseText); } catch (e) { /* none */ } xhr.status === 200 ? resolve(d) : reject(new Error((d && d.error) || "فشل رفع الملف")); };
    xhr.onerror = () => reject(new Error("انقطع الاتصال أثناء الرفع"));
    xhr.send(file);
  });
}

function mktAssetTile(a, opts) {
  opts = opts || {};
  const media = a.kind === "audio" ? `<div class="mk-audio">🎵</div><audio controls preload="none" src="${esc(mktUrl(a.url))}"></audio>`
    : `<img src="${esc(mktUrl(a.thumb))}" alt="" loading="lazy" />${a.kind === "video" ? `<span class="mk-dur">▶ ${Math.round(a.duration || 0)} ث</span>` : ""}`;
  return `<div class="mk-asset ${opts.pick ? "is-pickable" : ""}" data-id="${a.id}">${media}
    <div class="mk-asset-name" title="${esc(a.prompt || a.name || "")}">${a.source === "ai" ? "✨ " : ""}${esc(a.name || a.prompt || "")}</div>
    ${opts.pick ? "" : `<button class="icon-btn mk-asset-rm" data-id="${a.id}" title="أرشفة">🗑</button>`}</div>`;
}

async function mktLibraryTab(body, st) {
  const list = await api("/marketing/assets");
  const group = (k) => list.filter((a) => a.kind === k);
  body.innerHTML = `
    <div class="card"><div class="mk-upload-row">
      <label class="btn btn-outline">🖼 رفع صورة<input type="file" accept="image/*" class="hidden" data-kind="image" /></label>
      ${st.ffmpeg ? `<label class="btn btn-outline">🎞 رفع فيديو قصير<input type="file" accept="video/*" class="hidden" data-kind="video" /></label>
      <label class="btn btn-outline">🎵 رفع موسيقى<input type="file" accept="audio/*" class="hidden" data-kind="audio" /></label>` : '<span class="muted small">رفع الفيديو والموسيقى يحتاج ffmpeg على الخادم</span>'}
      <span id="mk-progress" class="muted small"></span></div>
      <div class="field-hint">الصور حتى 8 ميغابايت، الفيديو حتى 150 ميغابايت و10 دقائق، الموسيقى حتى 15 ميغابايت. استخدم موسيقى تملك حق استخدامها — أو أضف الموسيقى من مكتبة إنستغرام عند النشر.</div>
      ${st.image.configured ? `<div class="mk-ai-row"><input id="mk-ai-prompt" placeholder="✨ صف صورة خلفية (يُفضّل بالإنجليزية)، مثال: students coding on laptops, warm light" /><button class="btn btn-primary" id="mk-ai-go">ولّد صورة</button></div>` : ""}
    </div>
    ${[["image", "الصور"], ["video", "مقاطع الفيديو"], ["audio", "الموسيقى"]].map(([k, l]) => `<h3>${l} (${group(k).length})</h3>${group(k).length ? `<div class="mk-assets">${group(k).map((a) => mktAssetTile(a)).join("")}</div>` : '<div class="muted small st-pad">لا يوجد</div>'}`).join("")}`;
  const prog = document.getElementById("mk-progress");
  body.querySelectorAll("input[type=file]").forEach((inp) => inp.addEventListener("change", async () => {
    const f = inp.files[0]; if (!f) return;
    try { await mktUpload(f, inp.dataset.kind, (p) => { prog.textContent = `جارٍ الرفع ${p}%…`; }); mktLibraryTab(body, st); }
    catch (e) { prog.textContent = ""; alert(e.message); }
  }));
  const go = document.getElementById("mk-ai-go");
  if (go) go.addEventListener("click", async () => {
    const done = mktBusy(go, "جارٍ التوليد…");
    try { await api("/marketing/assets/ai-image", { method: "POST", body: JSON.stringify({ prompt: val("mk-ai-prompt") }) }); mktLibraryTab(body, st); }
    catch (e) { done(); alert(e.message); }
  });
  body.querySelectorAll(".mk-asset-rm").forEach((b) => b.addEventListener("click", () => confirmDialog("أرشفة الملف؟", "يختفي من المكتبة، ولا يتأثر ما صُدّر سابقًا.", async () => { await api(`/marketing/assets/${b.dataset.id}/archive`, { method: "POST" }); mktLibraryTab(body, st); }, { confirmLabel: "أرشفة" })));
}

// Pick an asset (kinds: ["image"] or ["image","video"] or ["audio"]); also allows uploading.
async function mktPickAsset(kinds, onPick, opts) {
  opts = opts || {};
  const st = await mktStatus();
  const all = (await api("/marketing/assets")).filter((a) => kinds.includes(a.kind));
  openModal(kinds.includes("audio") ? "اختر موسيقى" : "اختر خلفية", `
    <div class="mk-upload-row">${kinds.map((k) => (k === "image" || st.ffmpeg) ? `<label class="btn btn-sm btn-outline">⬆ رفع ${k === "image" ? "صورة" : k === "video" ? "فيديو" : "موسيقى"}<input type="file" accept="${k}/*" class="hidden" data-kind="${k}" /></label>` : "").join("")}
      <span id="mk-progress" class="muted small"></span></div>
    ${kinds.includes("image") && st.image.configured ? `<div class="mk-ai-row"><input id="mk-ai-prompt" value="${esc(opts.prompt || "")}" placeholder="✨ صف صورة (بالإنجليزية أفضل)" /><button class="btn btn-sm btn-primary" id="mk-ai-go">ولّد</button></div>` : ""}
    ${all.length ? `<div class="mk-assets mk-assets-pick">${all.map((a) => mktAssetTile(a, { pick: true })).join("")}</div>` : '<div class="muted small st-pad">لا توجد ملفات بعد</div>'}
    <div class="modal-actions"><button class="btn btn-ghost" id="cancel-btn">إغلاق</button></div>`, 720);
  document.getElementById("cancel-btn").addEventListener("click", closeModal);
  const pick = (a) => { closeModal(); onPick(a); };
  document.querySelectorAll(".mk-asset.is-pickable").forEach((el) => el.addEventListener("click", (e) => {
    if (e.target.tagName === "AUDIO") return;
    pick(all.find((a) => a.id === Number(el.dataset.id)));
  }));
  const prog = document.getElementById("mk-progress");
  document.querySelectorAll(".mk-upload-row input[type=file]").forEach((inp) => inp.addEventListener("change", async () => {
    const f = inp.files[0]; if (!f) return;
    try { pick(await mktUpload(f, inp.dataset.kind, (p) => { prog.textContent = `جارٍ الرفع ${p}%…`; })); } catch (e) { prog.textContent = ""; alert(e.message); }
  }));
  const go = document.getElementById("mk-ai-go");
  if (go) go.addEventListener("click", async () => {
    const done = mktBusy(go, "…");
    try { pick(await api("/marketing/assets/ai-image", { method: "POST", body: JSON.stringify({ prompt: val("mk-ai-prompt") }) })); } catch (e) { done(); alert(e.message); }
  });
}

/* ---------------- settings ---------------- */
function mktSettingsTab(body, st) {
  const b = st.brand;
  const row = (ok, label, detail) => `<div class="mk-status-row"><span>${ok ? "✅" : "⚪"}</span><div><div class="strong">${label}</div><div class="muted small">${detail}</div></div></div>`;
  body.innerHTML = `
    <div class="card"><h3>الخدمات</h3>
      ${row(st.ai.configured, "الذكاء الاصطناعي للنصوص", st.ai.configured ? `${esc(st.ai.host || "")} · ${esc(st.ai.model || "")}` : "غير مُعدّ — ضع AI_BASE_URL و AI_API_KEY و AI_MODEL في إعدادات الخادم (.env). التفاصيل في docs/MARKETING.md")}
      ${row(st.image.configured, "توليد الصور", st.image.configured ? esc(st.image.model) : "اختياري — CF_ACCOUNT_ID و CF_API_TOKEN (Cloudflare Workers AI، حصة مجانية يومية)")}
      ${row(st.ffmpeg, "ffmpeg (فيديو الريلز)", st.ffmpeg ? "مثبت" : "غير مثبت — ثبّته على الخادم لإنشاء الفيديو ورفع المقاطع")}
      ${row(st.pdf, "pdftotext (قراءة ملفات PDF)", st.pdf ? "مثبت" : "اختياري — حزمة poppler-utils")}
    </div>
    <div class="card"><h3>هوية المنشورات</h3>
      <div class="form-grid-2">
        <div class="field"><label>الاسم</label><input id="b-name" value="${esc(b.name)}" /></div>
        <div class="field"><label>المدينة</label><input id="b-loc" value="${esc(b.location)}" /></div>
        <div class="field"><label>حساب إنستغرام</label><input id="b-handle" dir="ltr" value="${esc(b.handle)}" placeholder="@hewler.institute" /></div>
        <div class="field"><label>الهاتف</label><input id="b-phone" dir="ltr" value="${esc(b.phone)}" /></div>
        <div class="field"><label>الموقع الإلكتروني</label><input id="b-site" dir="ltr" value="${esc(b.site)}" /></div>
      </div>
      <div class="field-hint">يظهر الحساب والهاتف والموقع في أسفل كل تصميم.</div>
      <div class="modal-actions"><span id="b-saved" class="muted small"></span><button class="btn btn-primary" id="b-save">حفظ</button></div>
    </div>`;
  document.getElementById("b-save").addEventListener("click", async () => {
    try {
      MKT_STATUS.brand = await api("/marketing/brand", { method: "PUT", body: JSON.stringify({ name: val("b-name"), location: val("b-loc"), handle: val("b-handle"), phone: val("b-phone"), site: val("b-site") }) });
      document.getElementById("b-saved").textContent = "تم الحفظ ✓";
    } catch (e) { alert(e.message); }
  });
}

/* ---------------- design editor ---------------- */
async function mktDesignEditor(main, id) {
  await mktLoadFonts();
  const [d, st] = await Promise.all([api(`/marketing/designs/${id}`), mktStatus()]);
  const logo = await mktLoadImage("/images/logo.png");
  const assets = new Map(d.assets.map((a) => [a.id, a]));
  let cur = 0; let saveTimer = null; let saving = false;
  const isReel = d.kind === "reel";
  const unit = isReel ? "مشهد" : "شريحة";

  main.innerHTML = `<a href="#/marketing/designs" class="back-link">→ التصاميم</a>
    <div class="mk-editor">
      <div class="mk-preview-col">
        <canvas id="mk-canvas" class="mk-canvas"></canvas>
        <div class="mk-slides" id="mk-slides"></div>
        <div class="mk-preview-actions">
          ${isReel ? `<button class="btn btn-primary" id="mk-render" ${st.ffmpeg ? "" : "disabled title=\"ffmpeg غير مثبت\""}>🎬 أنشئ الفيديو</button>`
            : `<button class="btn btn-primary" id="mk-dl">⬇ تنزيل ${d.kind === "carousel" ? "هذه الشريحة" : "الصورة"}</button>${d.kind === "carousel" ? '<button class="btn btn-outline" id="mk-dl-all">⬇ تنزيل كل الشرائح</button>' : ""}`}
        </div>
        ${isReel ? '<div id="mk-renders"></div>' : ""}
      </div>
      <div class="mk-controls">
        <div class="mk-row"><input id="mk-title" class="mk-title" value="${esc(d.title)}" /><span class="badge badge-muted">${MKT_KIND_ICONS[d.kind]} ${MKT_KINDS[d.kind]}</span><span class="muted small" id="mk-saved">محفوظ</span></div>
        <div class="mk-row mk-themes">${Object.entries(MKT_THEMES).map(([k, t]) => `<button class="mk-theme ${k === d.template ? "active" : ""}" data-t="${k}" style="background:linear-gradient(135deg,${t.bg[0]},${t.bg[1]})"><span style="color:${t.heading}">${t.label}</span></button>`).join("")}</div>
        <div class="mk-row"><label class="check-line"><input type="checkbox" id="mk-logo" ${d.data.showLogo !== false ? "checked" : ""} /> <span>الشعار</span></label>
          <label class="check-line"><input type="checkbox" id="mk-center" ${d.data.align === "center" ? "checked" : ""} /> <span>توسيط النص</span></label></div>
        <div class="card mk-slide-card" id="mk-slide-form"></div>
        ${isReel ? `<div class="card"><h3>الصوت والانتقالات</h3>
          <div class="mk-row"><button class="btn btn-sm btn-outline" id="mk-music">🎵 ${d.data.music ? "تغيير الموسيقى" : "اختر موسيقى"}</button><span id="mk-music-name" class="muted small"></span>
            ${d.data.music ? '<button class="btn btn-sm btn-ghost" id="mk-music-rm">بدون موسيقى</button>' : ""}</div>
          ${d.data.music ? `<div class="field"><label>مستوى الموسيقى</label><input type="range" id="mk-vol" min="0.05" max="1" step="0.05" value="${d.data.music.volume}" /></div>` : ""}
          <label class="check-line"><input type="checkbox" id="mk-fade" ${d.data.transition !== "none" ? "checked" : ""} /> <span>انتقال ناعم بين المشاهد</span></label>
          <div class="field-hint">بدون موسيقى؟ يمكنك إضافة موسيقى رائجة من مكتبة إنستغرام عند النشر. المدة الكلية: <b id="mk-total"></b> ثانية.</div></div>` : ""}
        <div class="card"><h3>نص المنشور</h3>
          <div class="field"><textarea id="mk-caption" rows="6" dir="auto">${esc(d.caption)}</textarea></div>
          <div class="field"><label>الوسوم</label><input id="mk-tags" dir="auto" value="${esc(d.hashtags.join(" "))}" /></div>
          <button class="btn btn-sm btn-outline" id="mk-copy">📋 نسخ النص والوسوم</button></div>
        <div class="mk-row"><button class="btn btn-ghost btn-sm" id="mk-dup">نسخ التصميم</button><button class="btn btn-ghost btn-sm" id="mk-arch">أرشفة</button></div>
      </div>
    </div>`;

  const canvas = document.getElementById("mk-canvas");
  function slideImage(s) {
    if (!s.bg || s.bg.type !== "asset") return Promise.resolve(null);
    const a = assets.get(s.bg.assetId);
    if (!a) return Promise.resolve(null);
    return mktLoadImage(mktUrl(a.kind === "video" ? a.thumb : a.url));
  }
  async function drawTo(cv, i, layer) {
    const s = d.data.slides[i];
    return mktDraw(cv, { kind: d.kind, template: d.template, slide: s, index: i, total: d.data.slides.length, brand: st.brand, image: await slideImage(s), logo, layer: layer || "full", showLogo: d.data.showLogo !== false, align: d.data.align });
  }
  async function draw() {
    await drawTo(canvas, cur);
    document.getElementById("mk-slides").innerHTML = d.data.slides.map((s, i) => `<button class="mk-slide-tab ${i === cur ? "active" : ""}" data-i="${i}">${i + 1}</button>`).join("")
      + (d.kind === "carousel" || isReel ? `<button class="mk-slide-tab mk-add" id="mk-add" title="إضافة ${unit}">+</button>` : "");
    document.querySelectorAll(".mk-slide-tab[data-i]").forEach((b) => b.addEventListener("click", () => { cur = Number(b.dataset.i); drawForm(); draw(); }));
    const add = document.getElementById("mk-add");
    if (add) add.addEventListener("click", () => { const base = { heading: "", body: "نص جديد", bg: { type: "template" } }; if (isReel) Object.assign(base, { duration: 3, motion: "zoom-in", textAnim: "slide" }); d.data.slides.splice(cur + 1, 0, base); cur++; changed(); drawForm(); });
    if (isReel) document.getElementById("mk-total").textContent = d.data.slides.reduce((a, s) => a + Number(s.duration || 0), 0).toFixed(1);
  }
  function drawForm() {
    const s = d.data.slides[cur];
    const a = s.bg && s.bg.type === "asset" ? assets.get(s.bg.assetId) : null;
    const box = document.getElementById("mk-slide-form");
    box.innerHTML = `<div class="mk-row"><h3>${unit} ${cur + 1} من ${d.data.slides.length}</h3>
        ${d.data.slides.length > 1 ? `<span class="lms-row-actions"><button class="icon-btn" id="mk-up" title="تقديم" ${cur === 0 ? "disabled" : ""}>→</button><button class="icon-btn" id="mk-down" title="تأخير" ${cur === d.data.slides.length - 1 ? "disabled" : ""}>←</button><button class="icon-btn" id="mk-del" title="حذف">🗑</button></span>` : ""}</div>
      <div class="field"><label>العنوان</label><textarea id="s-heading" rows="2" dir="auto">${esc(s.heading)}</textarea></div>
      <div class="field"><label>النص</label><textarea id="s-body" rows="4" dir="auto">${esc(s.body)}</textarea></div>
      <div class="field"><label>زر / دعوة (اختياري)</label><input id="s-cta" dir="auto" value="${esc(s.cta)}" placeholder="مثال: سجّل الآن" /></div>
      <div class="field"><label>الخلفية</label><div class="mk-row">
        <span class="muted small">${a ? `${a.kind === "video" ? "🎞 فيديو" : "🖼 صورة"}: ${esc(a.name || a.prompt || "")}` : "ألوان القالب"}</span>
        <button class="btn btn-sm btn-outline" id="s-bg">${isReel ? "صورة أو فيديو" : "اختر صورة"}</button>${a ? '<button class="btn btn-sm btn-ghost" id="s-bg-rm">بدون</button>' : ""}</div></div>
      ${a && a.kind === "video" ? `<div class="field"><label>يبدأ المقطع من الثانية</label><input type="number" id="s-start" min="0" step="0.5" max="${Math.max(0, Math.floor((a.duration || 1) - 1))}" value="${esc(s.bg.start || 0)}" /></div>` : ""}
      ${isReel ? `<div class="form-grid-2">
        <div class="field"><label>المدة (ثوانٍ)</label><input type="number" id="s-dur" min="1.5" max="10" step="0.5" value="${esc(s.duration)}" /></div>
        <div class="field"><label>حركة الخلفية</label><select id="s-motion" ${a && a.kind === "video" ? "disabled" : ""}><option value="zoom-in">تقريب بطيء</option><option value="zoom-out">تبعيد بطيء</option><option value="none">ثابتة</option></select></div>
        <div class="field"><label>ظهور النص</label><select id="s-anim"><option value="slide">انزلاق</option><option value="fade">تلاشٍ</option><option value="none">مباشر</option></select></div></div>` : ""}`;
    if (isReel) { document.getElementById("s-motion").value = s.motion; document.getElementById("s-anim").value = s.textAnim; }
    const bind = (elId, key, conv) => { const el = document.getElementById(elId); if (el) el.addEventListener("input", () => { s[key] = conv ? conv(el.value) : el.value; changed(); }); };
    bind("s-heading", "heading"); bind("s-body", "body"); bind("s-cta", "cta");
    if (isReel) { bind("s-dur", "duration", Number); bind("s-motion", "motion"); bind("s-anim", "textAnim"); }
    const startEl = document.getElementById("s-start");
    if (startEl) startEl.addEventListener("input", () => { s.bg.start = Number(startEl.value) || 0; changed(); });
    document.getElementById("s-bg").addEventListener("click", () => mktPickAsset(isReel ? ["image", "video"] : ["image"], (asset) => {
      assets.set(asset.id, asset); s.bg = { type: "asset", assetId: asset.id, start: 0 };
      if (d.template !== "photo" && asset.kind === "image") { d.template = "photo"; document.querySelectorAll(".mk-theme").forEach((x) => x.classList.toggle("active", x.dataset.t === "photo")); }
      changed(); drawForm();
    }, { prompt: d.imagePrompt }));
    const rm = document.getElementById("s-bg-rm");
    if (rm) rm.addEventListener("click", () => { s.bg = { type: "template" }; changed(); drawForm(); });
    const move = (dir) => { const j = cur + dir; [d.data.slides[cur], d.data.slides[j]] = [d.data.slides[j], d.data.slides[cur]]; cur = j; changed(); drawForm(); };
    const up = document.getElementById("mk-up"); if (up) up.addEventListener("click", () => move(-1));
    const down = document.getElementById("mk-down"); if (down) down.addEventListener("click", () => move(1));
    const del = document.getElementById("mk-del");
    if (del) del.addEventListener("click", () => {
      if (d.kind === "carousel" && d.data.slides.length <= 2) return alert("الكاروسيل يحتاج شريحتين على الأقل");
      d.data.slides.splice(cur, 1); cur = Math.max(0, cur - 1); changed(); drawForm();
    });
  }
  function changed() {
    draw();
    document.getElementById("mk-saved").textContent = "…";
    clearTimeout(saveTimer); saveTimer = setTimeout(save, 900);
  }
  async function save() {
    if (saving) { clearTimeout(saveTimer); saveTimer = setTimeout(save, 400); return; }
    saving = true;
    try {
      const r = await api(`/marketing/designs/${id}`, { method: "PUT", body: JSON.stringify({ title: val("mk-title"), template: d.template, data: d.data, caption: document.getElementById("mk-caption").value, hashtags: val("mk-tags") }) });
      d.hashtags = r.hashtags; // local slide objects stay: the form edits them in place
      const el = document.getElementById("mk-saved"); if (el) el.textContent = "محفوظ ✓";
    } catch (e) { const el = document.getElementById("mk-saved"); if (el) el.textContent = "⚠ " + e.message; }
    finally { saving = false; }
  }
  async function flush() { if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; await save(); } }

  document.querySelectorAll(".mk-theme").forEach((b) => b.addEventListener("click", () => { d.template = b.dataset.t; document.querySelectorAll(".mk-theme").forEach((x) => x.classList.toggle("active", x === b)); changed(); }));
  document.getElementById("mk-logo").addEventListener("change", (e) => { d.data.showLogo = e.target.checked; changed(); });
  document.getElementById("mk-center").addEventListener("change", (e) => { d.data.align = e.target.checked ? "center" : "start"; changed(); });
  ["mk-title", "mk-caption", "mk-tags"].forEach((x) => document.getElementById(x).addEventListener("input", () => { document.getElementById("mk-saved").textContent = "…"; clearTimeout(saveTimer); saveTimer = setTimeout(save, 900); }));
  document.getElementById("mk-copy").addEventListener("click", async () => {
    const text = `${document.getElementById("mk-caption").value.trim()}\n\n${val("mk-tags")}`;
    try { await navigator.clipboard.writeText(text); document.getElementById("mk-copy").textContent = "✓ تم النسخ"; } catch (e) { prompt("انسخ النص:", text); }
  });
  document.getElementById("mk-dup").addEventListener("click", async () => { await flush(); const r = await api(`/marketing/designs/${id}/duplicate`, { method: "POST" }); location.hash = `#/marketing/design/${r.id}`; });
  document.getElementById("mk-arch").addEventListener("click", () => confirmDialog("أرشفة التصميم؟", "", async () => { await api(`/marketing/designs/${id}/archive`, { method: "POST" }); location.hash = "#/marketing/designs"; }, { confirmLabel: "أرشفة" }));

  const fileBase = () => (val("mk-title") || "hewler").replace(/[\\/:*?"<>|]+/g, "").slice(0, 60) || "hewler";
  async function download(i) {
    const cv = document.createElement("canvas"); await drawTo(cv, i);
    const url = URL.createObjectURL(await mktCanvasBlob(cv));
    const a = document.createElement("a"); a.href = url; a.download = `${fileBase()}${d.data.slides.length > 1 ? `-${i + 1}` : ""}.png`;
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 4000);
  }
  const dl = document.getElementById("mk-dl"); if (dl) dl.addEventListener("click", () => download(cur));
  const dlAll = document.getElementById("mk-dl-all");
  if (dlAll) dlAll.addEventListener("click", async () => { for (let i = 0; i < d.data.slides.length; i++) { await download(i); await new Promise((r) => setTimeout(r, 400)); } });

  if (isReel) {
    const musicName = () => { const m = d.data.music && assets.get(d.data.music.assetId); document.getElementById("mk-music-name").textContent = m ? (m.name || "موسيقى") : "بدون موسيقى"; };
    musicName();
    document.getElementById("mk-music").addEventListener("click", () => mktPickAsset(["audio"], (a) => { assets.set(a.id, a); d.data.music = { assetId: a.id, volume: 0.6 }; changed(); flush().then(() => mktDesignEditor(main, id)); }));
    const mrm = document.getElementById("mk-music-rm"); if (mrm) mrm.addEventListener("click", () => { d.data.music = null; changed(); flush().then(() => mktDesignEditor(main, id)); });
    const vol = document.getElementById("mk-vol"); if (vol) vol.addEventListener("input", () => { d.data.music.volume = Number(vol.value); changed(); });
    document.getElementById("mk-fade").addEventListener("change", (e) => { d.data.transition = e.target.checked ? "fade" : "none"; changed(); });
    document.getElementById("mk-render").addEventListener("click", (e) => mktRenderReel(e.target, id, d, drawTo, flush, showRenders));
    showRenders();
  }
  async function showRenders() {
    const box = document.getElementById("mk-renders"); if (!box) return;
    const list = await api(`/marketing/designs/${id}/renders`);
    const latest = list.find((r) => r.status === "done");
    const active = list.find((r) => r.status === "queued" || r.status === "running");
    box.innerHTML = `${active ? '<div class="mk-render-state">⏳ جارٍ إنشاء الفيديو…</div>' : ""}
      ${list[0] && list[0].status === "failed" ? '<div class="mk-render-state is-bad">تعذّر إنشاء آخر فيديو — حاول مرة أخرى.</div>' : ""}
      ${latest ? `<video class="mk-video" controls playsinline src="${esc(mktUrl(latest.url))}"></video>
        <a class="btn btn-outline" href="${esc(mktUrl(latest.url))}&download=1">⬇ تنزيل الفيديو (${(latest.sizeBytes / 1048576).toFixed(1)} ميغابايت، ${Math.round(latest.durationSec)} ث)</a>` : ""}`;
    if (active) setTimeout(() => { if (document.getElementById("mk-renders") === box) showRenders(); }, 2500);
  }
  drawForm(); draw();
}

// Draws every scene's layers, uploads them, starts the server render.
async function mktRenderReel(btn, id, d, drawTo, flush, onUpdate) {
  const done = mktBusy(btn, "جارٍ التحضير…");
  try {
    await flush();
    const job = await api(`/marketing/designs/${id}/renders`, { method: "POST", body: "{}" });
    let n = 0;
    for (const l of job.layers) {
      btn.textContent = `جارٍ رفع المشاهد ${++n}/${job.layers.length}…`;
      const cv = document.createElement("canvas");
      await drawTo(cv, l.scene, l.layer);
      const res = await fetch(`${API_BASE}/marketing/renders/${job.id}/layers/${l.scene}/${l.layer}`, { method: "PUT", headers: { Authorization: "Bearer " + getToken(), "Content-Type": "application/octet-stream" }, body: await mktCanvasBlob(cv) });
      if (!res.ok) { const j = await res.json().catch(() => ({})); throw new Error(j.error || "فشل رفع المشهد"); }
    }
    await api(`/marketing/renders/${job.id}/start`, { method: "POST", body: "{}" });
    done(); onUpdate();
  } catch (e) { done(); alert(e.message); }
}
