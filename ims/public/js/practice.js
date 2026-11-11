/* Self-checking practice (public/js/practice.js): the staff/teacher editor (a tab in
   "أدوات المذاكرة") and the student's Duolingo-style session: one question at a time,
   "تحقق" gives immediate feedback, a wrong question comes back once at the end. */

const PRACTICE_TYPES = { mcq: "اختيار من متعدد", truefalse: "صح أو خطأ", text: "إجابة قصيرة", number: "إجابة رقمية", order: "ترتيب", match: "توصيل", cloze: "إكمال الفراغات" };

window.STUDY_EXTRA_TABS = (window.STUDY_EXTRA_TABS || []).concat([["practice", "✍️ التدريبات"]]);
window.STUDY_TAB_RENDERERS = Object.assign(window.STUDY_TAB_RENDERERS || {}, { practice: practiceSetsTab });
window.STUDY_HOME_SECTIONS = (window.STUDY_HOME_SECTIONS || []).concat([practiceHomeSection]);

function practiceShuffle(a) { a = a.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }

/* ================= STAFF / TEACHER ================= */
async function practiceSetsTab(body, courseId) {
  let showArchived = false;
  async function draw() {
    const sets = await api(`/practice-manage/sets?courseId=${courseId}${showArchived ? "&includeArchived=1" : ""}`);
    body.innerHTML = `
      <div class="section-header st-sub-head"><div class="muted small">تدريبات ذاتية التصحيح: يرى الطالب النتيجة فورًا بعد كل سؤال. تظهر هنا أرقام إجمالية فقط؛ نتائج كل طالب تظهر عند إعطاء التدريب كوظيفة.</div>
        <div class="actions"><label class="check-line lms-inline-check"><input type="checkbox" id="pr-arch" ${showArchived ? "checked" : ""} /> <span>إظهار المؤرشف</span></label>
        <button class="btn btn-primary" id="pr-new">+ تدريب جديد</button></div></div>
      ${sets.length ? `<div class="st-deck-grid">${sets.map((s) => `
        <a class="card st-deck st-deck-link ${s.archived_at ? "is-archived" : ""}" href="#/practice-set/${s.id}">
          <div>${s.status === "published" ? '<span class="badge badge-success">منشور</span>' : '<span class="badge badge-muted">مسودة</span>'}${s.archived_at ? ' <span class="badge badge-warning">مؤرشف</span>' : ""}</div>
          <h3>${esc(s.title)}</h3><div class="muted small">${s.questionCount} سؤال · جرّبه ${s.studentsTried} طالب${s.averageScore !== null ? ` · المتوسط ${s.averageScore}%` : ""}</div></a>`).join("")}</div>` : emptyState("لا توجد تدريبات بعد", "أنشئ تدريبًا بأسئلة اختيار، صح/خطأ، إجابة قصيرة، أرقام، ترتيب، توصيل أو فراغات.")}`;
    document.getElementById("pr-arch").addEventListener("change", (e) => { showArchived = e.target.checked; draw(); });
    document.getElementById("pr-new").addEventListener("click", () => practiceSetForm({ courseId }, (id) => { location.hash = `#/practice-set/${id}`; }));
  }
  await draw();
}

function practiceSetForm(s, onSaved) {
  openModal(s.id ? "تعديل التدريب" : "تدريب جديد", `
    <div class="field"><label>العنوان *</label><input id="f-title" value="${esc(s.title || "")}" /></div>
    <div class="field"><label>الوصف</label><textarea id="f-desc">${esc(s.description || "")}</textarea></div>
    <div class="field"><label>الحالة</label><select id="f-status"><option value="draft" ${s.status !== "published" ? "selected" : ""}>مسودة (مخفي عن الطلاب)</option><option value="published" ${s.status === "published" ? "selected" : ""}>منشور لطلاب الكورس</option></select></div>
    <label class="check-line"><input type="checkbox" id="f-shuffle" ${s.shuffle === 0 ? "" : "checked"} /> <span>ترتيب عشوائي للأسئلة في كل محاولة</span></label>
    <div id="form-error" class="error-text hidden"></div>
    <div class="modal-actions"><button class="btn btn-ghost" id="cancel-btn">إلغاء</button><button class="btn btn-primary" id="save-btn">حفظ</button></div>`, 460);
  document.getElementById("cancel-btn").addEventListener("click", closeModal);
  document.getElementById("save-btn").addEventListener("click", async () => {
    const b = { courseId: s.courseId, title: val("f-title"), description: val("f-desc"), status: val("f-status"), shuffle: document.getElementById("f-shuffle").checked };
    try {
      const r = s.id ? await api(`/practice-manage/sets/${s.id}`, { method: "PUT", body: JSON.stringify(b) }) : await api("/practice-manage/sets", { method: "POST", body: JSON.stringify(b) });
      closeModal(); onSaved(s.id || r.id);
    } catch (e) { showFormError(e.message); }
  });
}

function practiceAnswerSummary(q) {
  const d = q.data || {};
  if (q.type === "mcq") return d.options.map((o, i) => (d.correct.includes(i) ? `✔ ${esc(o)}` : esc(o))).join(" · ");
  if (q.type === "truefalse") return d.answer ? "✔ صح" : "✔ خطأ";
  if (q.type === "text") return "✔ " + d.answers.map(esc).join(" / ");
  if (q.type === "number") return `✔ ${esc(d.answer)}${d.tolerance ? ` ± ${esc(d.tolerance)}` : ""}`;
  if (q.type === "order") return d.items.map(esc).join(" ← ");
  if (q.type === "match") return d.pairs.map((p) => `${esc(p[0])} = ${esc(p[1])}`).join(" · ");
  return "";
}

async function renderPracticeSetEditor(main, id) {
  let showArchived = false;
  async function draw() {
    const s = await api(`/practice-manage/sets/${id}${showArchived ? "?includeArchived=1" : ""}`);
    const active = s.questions.filter((q) => !q.archivedAt);
    main.innerHTML = `<a href="#/study-course/${s.course_id}/practice" class="back-link">→ التدريبات — ${esc(s.courseName || "")}</a>
      <div class="section-header"><div><div class="eyebrow">تدريب ذاتي التصحيح ${s.status === "published" ? '<span class="badge badge-success">منشور</span>' : '<span class="badge badge-muted">مسودة</span>'}${s.archived_at ? ' <span class="badge badge-warning">مؤرشف</span>' : ""}</div>
        <h2>${esc(s.title)}</h2>${s.description ? `<div class="muted small">${esc(s.description)}</div>` : ""}</div>
        <div class="actions">
          <label class="check-line lms-inline-check"><input type="checkbox" id="pr-arch" ${showArchived ? "checked" : ""} /> <span>إظهار المحذوف</span></label>
          <button class="btn btn-ghost" id="pr-edit">تعديل</button>
          ${s.archived_at ? '<button class="btn btn-ghost" id="pr-restore">استعادة</button>' : '<button class="btn btn-ghost" id="pr-archive">أرشفة</button>'}
          <button class="btn btn-primary" id="pr-add">+ سؤال</button>
        </div></div>
      <div class="card">${s.questions.length ? s.questions.map((q) => `
        <div class="st-card-row ${q.archivedAt ? "is-archived" : ""}">
          <div class="pr-q-main">
            <div class="strong" dir="${studyDir(q.prompt)}">${q.image ? "🖼 " : ""}${q.audio ? "🔊 " : ""}${studyRich(q.prompt, "back")}</div>
            <div class="muted small" dir="auto">${practiceAnswerSummary(q)}</div>
          </div>
          <span class="badge badge-muted">${PRACTICE_TYPES[q.type]}</span>
          <span class="lms-row-actions">${q.archivedAt ? `<button class="btn btn-sm btn-ghost pr-q-restore" data-id="${q.id}">استعادة</button>` : `
            <button class="icon-btn pr-q-up" data-id="${q.id}" title="أعلى" ${active[0] && active[0].id === q.id ? "disabled" : ""}>▲</button>
            <button class="icon-btn pr-q-down" data-id="${q.id}" title="أسفل" ${active.length && active[active.length - 1].id === q.id ? "disabled" : ""}>▼</button>
            <button class="icon-btn pr-q-edit" data-id="${q.id}" title="تعديل">✎</button>
            <button class="icon-btn pr-q-archive" data-id="${q.id}" title="حذف">🗑</button>`}</span>
        </div>`).join("") : emptyState("لا توجد أسئلة بعد")}</div>`;
    document.getElementById("pr-arch").addEventListener("change", (e) => { showArchived = e.target.checked; draw(); });
    document.getElementById("pr-edit").addEventListener("click", () => practiceSetForm({ id: s.id, courseId: s.course_id, title: s.title, description: s.description, status: s.status, shuffle: s.shuffle }, draw));
    const ar = document.getElementById("pr-archive");
    if (ar) ar.addEventListener("click", () => confirmDialog("أرشفة التدريب؟", "يختفي عن الطلاب وتبقى نتائجهم. يمكن استعادته.", async () => { await api(`/practice-manage/sets/${s.id}/archive`, { method: "POST" }); draw(); }, { confirmLabel: "أرشفة" }));
    const rs = document.getElementById("pr-restore");
    if (rs) rs.addEventListener("click", async () => { await api(`/practice-manage/sets/${s.id}/restore`, { method: "POST" }); draw(); });
    document.getElementById("pr-add").addEventListener("click", () => practiceQuestionForm(s, null, draw));
    main.querySelectorAll(".pr-q-edit").forEach((b) => b.addEventListener("click", () => practiceQuestionForm(s, s.questions.find((q) => q.id === Number(b.dataset.id)), draw)));
    main.querySelectorAll(".pr-q-archive").forEach((b) => b.addEventListener("click", () => confirmDialog("حذف السؤال؟", "يمكن استعادته من «إظهار المحذوف».", async () => { await api(`/practice-manage/questions/${b.dataset.id}/archive`, { method: "POST" }); draw(); })));
    main.querySelectorAll(".pr-q-restore").forEach((b) => b.addEventListener("click", async () => { await api(`/practice-manage/questions/${b.dataset.id}/restore`, { method: "POST" }); draw(); }));
    main.querySelectorAll(".pr-q-up, .pr-q-down").forEach((b) => b.addEventListener("click", async () => { await api(`/practice-manage/questions/${b.dataset.id}/move`, { method: "POST", body: JSON.stringify({ direction: b.classList.contains("pr-q-up") ? "up" : "down" }) }); draw(); }));
  }
  await draw();
}

function practiceQuestionForm(set, q, onSaved) {
  const editing = !!q;
  q = q || { type: "mcq", data: {} };
  const media = { imageId: q.imageId || null, image: q.image || null, audioId: q.audioId || null, audio: q.audio || null };
  openModal(editing ? "تعديل السؤال" : "سؤال جديد", `
    <div class="field"><label>نوع السؤال</label><select id="f-type" ${editing ? "disabled" : ""}>${Object.entries(PRACTICE_TYPES).map(([k, v]) => `<option value="${k}" ${q.type === k ? "selected" : ""}>${v}</option>`).join("")}</select></div>
    <div class="field"><label id="f-prompt-label">نص السؤال *</label><textarea id="f-prompt" rows="3">${esc(q.prompt || "")}</textarea>
      <div class="st-media-slot"><span class="st-media-preview" id="mp-image"></span><label class="btn btn-sm btn-ghost">🖼 صورة<input type="file" accept="image/*" class="hidden" id="f-img" /></label></div>
      <div class="st-media-slot"><span class="st-media-preview" id="mp-audio"></span><label class="btn btn-sm btn-ghost">🔊 صوت<input type="file" accept="audio/*" class="hidden" id="f-aud" /></label></div>
    </div>
    <div id="f-type-fields"></div>
    <div class="field"><label>شرح يظهر بعد الإجابة (اختياري)</label><textarea id="f-expl" rows="2">${esc(q.explanation || "")}</textarea></div>
    <details class="st-help"><summary>تنسيق النص</summary><div class="muted small">معادلات <code dir="ltr">$x^2$</code> و <code dir="ltr">$$…$$</code> · كود بين <code dir="ltr">\`\`\`</code> · في «إكمال الفراغات» ضع الجواب هكذا <code dir="ltr">{{الجواب}}</code> أو عدة أجوبة مقبولة <code dir="ltr">{{color|colour}}</code>.</div></details>
    <div id="form-error" class="error-text hidden"></div>
    <div class="modal-actions"><button class="btn btn-ghost" id="cancel-btn">إلغاء</button>${editing ? "" : '<button class="btn btn-outline" id="save-next">حفظ وإضافة آخر</button>'}<button class="btn btn-primary" id="save-btn">حفظ</button></div>`, 620);

  const d = q.data || {};
  const typeSel = document.getElementById("f-type");
  const rowsUI = (id, rows, two) => `<div id="${id}" class="pr-rows">${rows.map((r) => two ? `<div class="pr-row"><input value="${esc(r[0])}" placeholder="الطرف الأول" /><span>=</span><input value="${esc(r[1])}" placeholder="الطرف المقابل" /><button type="button" class="icon-btn pr-row-rm">✕</button></div>` : `<div class="pr-row">${r.check !== undefined ? `<input type="checkbox" ${r.check ? "checked" : ""} title="إجابة صحيحة" />` : ""}<input value="${esc(r.text)}" /><button type="button" class="icon-btn pr-row-rm">✕</button></div>`).join("")}</div>
    <button type="button" class="btn btn-sm btn-ghost pr-row-add" data-target="${id}" data-two="${two ? 1 : ""}">+ إضافة</button>`;
  function drawType() {
    const t = typeSel.value; const box = document.getElementById("f-type-fields");
    document.getElementById("f-prompt-label").textContent = t === "cloze" ? "النص مع الفراغات {{…}} *" : "نص السؤال *";
    if (t === "mcq") {
      const opts = d.options ? d.options.map((o, i) => ({ text: o, check: d.correct.includes(i) })) : [{ text: "", check: true }, { text: "", check: false }, { text: "", check: false }];
      box.innerHTML = `<div class="field"><label>الخيارات (علّم الصحيح؛ أكثر من خيار صحيح = اختيار متعدد)</label>${rowsUI("f-opts", opts, false)}</div>`;
    } else if (t === "truefalse") {
      box.innerHTML = `<div class="field"><label>الإجابة الصحيحة</label><select id="f-tf"><option value="true" ${d.answer !== false ? "selected" : ""}>صح</option><option value="false" ${d.answer === false ? "selected" : ""}>خطأ</option></select></div>`;
    } else if (t === "text") {
      box.innerHTML = `<div class="field"><label>الإجابات المقبولة (سطر لكل إجابة)</label><textarea id="f-answers" rows="3">${esc((d.answers || []).join("\n"))}</textarea></div>
        <div class="field-hint" style="margin:-6px 0 8px">لا يهم: المسافات، علامات الترقيم في الأطراف، التشكيل، أشكال الألف والهمزة، ى/ي، ة/ه.</div>
        <label class="check-line"><input type="checkbox" id="f-case" ${d.caseSensitive ? "checked" : ""} /> <span>حالة الأحرف مهمة (A ≠ a) — مثلًا في البرمجة</span></label>`;
    } else if (t === "number") {
      box.innerHTML = `<div class="form-grid-2"><div class="field"><label>الإجابة *</label><input id="f-num" dir="ltr" value="${esc(d.answer !== undefined ? d.answer : "")}" /></div>
        <div class="field"><label>هامش الخطأ المسموح (±)</label><input id="f-tol" dir="ltr" value="${esc(d.tolerance || "")}" placeholder="0" /></div></div>`;
    } else if (t === "order") {
      box.innerHTML = `<div class="field"><label>العناصر بالترتيب الصحيح (تُعرض على الطالب مخلوطة)</label>${rowsUI("f-items", (d.items || ["", "", ""]).map((x) => ({ text: x })), false)}</div>`;
    } else if (t === "match") {
      box.innerHTML = `<div class="field"><label>أزواج التوصيل</label>${rowsUI("f-pairs", d.pairs || [["", ""], ["", ""], ["", ""]], true)}</div>`;
    } else if (t === "cloze") {
      box.innerHTML = `<label class="check-line"><input type="checkbox" id="f-case" ${d.caseSensitive ? "checked" : ""} /> <span>حالة الأحرف مهمة</span></label>`;
    }
    bindRows();
  }
  function bindRows() {
    document.querySelectorAll(".pr-row-rm").forEach((b) => { b.onclick = () => b.parentElement.remove(); });
    document.querySelectorAll(".pr-row-add").forEach((b) => { b.onclick = () => {
      const box = document.getElementById(b.dataset.target);
      const isOpts = b.dataset.target === "f-opts";
      box.insertAdjacentHTML("beforeend", b.dataset.two ? '<div class="pr-row"><input placeholder="الطرف الأول" /><span>=</span><input placeholder="الطرف المقابل" /><button type="button" class="icon-btn pr-row-rm">✕</button></div>'
        : `<div class="pr-row">${isOpts ? '<input type="checkbox" title="إجابة صحيحة" />' : ""}<input /><button type="button" class="icon-btn pr-row-rm">✕</button></div>`);
      bindRows();
    }; });
  }
  function drawMedia() {
    document.getElementById("mp-image").innerHTML = media.imageId ? `<img src="${esc(absUrl(media.image))}" alt="" /><button type="button" class="icon-btn" id="rm-img">✕</button>` : "";
    document.getElementById("mp-audio").innerHTML = media.audioId ? `<audio controls preload="none" src="${esc(absUrl(media.audio))}"></audio><button type="button" class="icon-btn" id="rm-aud">✕</button>` : "";
    const ri = document.getElementById("rm-img"); if (ri) ri.onclick = () => { media.imageId = null; drawMedia(); };
    const ra = document.getElementById("rm-aud"); if (ra) ra.onclick = () => { media.audioId = null; drawMedia(); };
  }
  document.getElementById("f-img").addEventListener("change", async (e) => {
    const f = e.target.files[0]; if (!f) return;
    try { const up = await studyUpload(await studyCompressImage(f), "image", set.course_id); media.imageId = up.id; media.image = up.url; drawMedia(); } catch (err) { showFormError(err.message); }
  });
  document.getElementById("f-aud").addEventListener("change", async (e) => {
    const f = e.target.files[0]; if (!f) return;
    if (f.size > 1024 * 1024) return showFormError("حجم الملف الصوتي يتجاوز 1 ميغابايت");
    try { const up = await studyUpload(f, "audio", set.course_id); media.audioId = up.id; media.audio = up.url; drawMedia(); } catch (err) { showFormError(err.message); }
  });
  typeSel.addEventListener("change", drawType);
  drawType(); drawMedia();

  function collect() {
    const t = typeSel.value;
    const b = { type: t, prompt: document.getElementById("f-prompt").value, explanation: val("f-expl"), imageId: media.imageId, audioId: media.audioId };
    const rows = (id) => [...document.querySelectorAll(`#${id} .pr-row`)];
    if (t === "mcq") {
      const r = rows("f-opts").map((row) => ({ text: row.querySelector("input:not([type=checkbox])").value.trim(), check: row.querySelector("input[type=checkbox]").checked })).filter((x) => x.text);
      b.options = r.map((x) => x.text); b.correct = r.map((x, i) => (x.check ? i : -1)).filter((i) => i >= 0);
    }
    if (t === "truefalse") b.answer = val("f-tf") === "true";
    if (t === "text") { b.answers = document.getElementById("f-answers").value.split("\n"); b.caseSensitive = document.getElementById("f-case").checked; }
    if (t === "number") { b.answer = val("f-num"); b.tolerance = val("f-tol"); }
    if (t === "order") b.items = rows("f-items").map((row) => row.querySelector("input").value);
    if (t === "match") b.pairs = rows("f-pairs").map((row) => [...row.querySelectorAll("input")].map((i) => i.value));
    if (t === "cloze") b.caseSensitive = document.getElementById("f-case").checked;
    return b;
  }
  async function save(next) {
    try {
      const b = collect();
      if (editing) await api(`/practice-manage/questions/${q.id}`, { method: "PUT", body: JSON.stringify(b) });
      else await api(`/practice-manage/sets/${set.id}/questions`, { method: "POST", body: JSON.stringify(b) });
      if (next) { practiceQuestionForm(set, { type: b.type, data: {} }, onSaved); studyDirty = true; } else { closeModal(); onSaved(); }
    } catch (e) { showFormError(e.message); }
  }
  document.getElementById("cancel-btn").addEventListener("click", closeModal);
  document.getElementById("save-btn").addEventListener("click", () => save(false));
  if (!editing) document.getElementById("save-next").addEventListener("click", () => save(true));
}

/* ================= STUDENT ================= */
async function practiceHomeSection(main) {
  const box = main.querySelector("#st-practice"); if (!box) return;
  const sets = await api("/practice/sets");
  if (!sets.length) return;
  box.innerHTML = `<div class="section-header st-sub-head"><h3>تدريبات ذاتية التصحيح</h3></div>
    <div class="st-deck-grid">${sets.map((s) => `
      <a class="card st-deck st-deck-link" href="#/study/practice/${s.id}">
        <div class="muted small">${esc(s.courseName)}</div><h3>${esc(s.title)}</h3>
        <div class="muted small">${s.questionCount} سؤال${s.attempts ? ` · أفضل نتيجة ${s.bestScore}%` : ""}</div></a>`).join("")}</div>`;
}

// mode: { assignmentId } when the practice is an assignment
async function renderPracticeTake(main, setId, opts) {
  opts = opts || {};
  const att = await api(`/practice/sets/${setId}/attempts`, { method: "POST", body: JSON.stringify(opts.assignmentId ? { assignmentId: opts.assignmentId } : {}) });
  const backHref = opts.backHref || "#/study";
  if (att.finishedAt) return practiceResult(main, att, backHref, 0);
  const queue = att.questions.filter((q) => !q.answered);
  const firstTotal = att.questions.length;
  let retried = new Set(); let earned = 0; let state = null;

  function progress() { return Math.round(((firstTotal - queue.filter((q) => !q.answered).length) / firstTotal) * 100); }
  function draw() {
    if (!queue.length) return finish();
    const q = queue[0];
    state = { q, response: null, checked: null };
    main.innerHTML = `
      <div class="pr-top"><a href="${backHref}" class="back-link">✕</a>
        <div class="lms-progress pr-progress"><div class="lms-progress-bar" style="width:${progress()}%"></div></div>
        <span class="muted small">${esc(att.title)}</span></div>
      <div class="pr-stage">
        ${retried.has(q.id) ? '<div class="pr-again muted small">↻ محاولة أخرى (لا تؤثر على النتيجة)</div>' : ""}
        <div class="pr-prompt" dir="${studyDir(q.prompt)}">
          ${q.image ? `<img class="st-img" src="${esc(absUrl(q.image))}" alt="" />` : ""}
          ${q.type === "cloze" ? practiceClozeHTML(q) : `<div class="st-text">${studyRich(q.prompt, "back")}</div>`}
          ${q.audio ? `<audio class="st-audio" controls preload="none" src="${esc(absUrl(q.audio))}"></audio>` : ""}
        </div>
        <div class="pr-answer" id="pr-answer">${q.type === "cloze" ? "" : practiceWidgetHTML(q)}</div>
      </div>
      <div class="pr-footer" id="pr-footer"><button class="btn btn-primary btn-lg" id="pr-check" disabled>تحقّق</button></div>`;
    bindWidget(q);
  }
  function setResponse(r, ready) { state.response = r; const b = document.getElementById("pr-check"); if (b) b.disabled = !ready; }
  function bindWidget(q) {
    const el = main.querySelector(".pr-stage");
    if (q.type === "mcq") {
      const chosen = new Set();
      el.querySelectorAll(".pr-opt").forEach((b) => b.addEventListener("click", () => {
        const id = Number(b.dataset.id);
        if (!q.multi) chosen.clear();
        if (chosen.has(id)) chosen.delete(id); else chosen.add(id);
        el.querySelectorAll(".pr-opt").forEach((x) => x.classList.toggle("is-chosen", chosen.has(Number(x.dataset.id))));
        setResponse([...chosen], chosen.size > 0);
      }));
    }
    if (q.type === "truefalse") el.querySelectorAll(".pr-opt").forEach((b) => b.addEventListener("click", () => {
      el.querySelectorAll(".pr-opt").forEach((x) => x.classList.toggle("is-chosen", x === b));
      setResponse(b.dataset.v === "true", true);
    }));
    if (q.type === "text" || q.type === "number") {
      const inp = el.querySelector("#pr-input"); inp.focus();
      inp.addEventListener("input", () => setResponse(inp.value, inp.value.trim() !== ""));
      inp.addEventListener("keydown", (e) => { if (e.key === "Enter" && inp.value.trim()) { e.preventDefault(); onFooter(); } });
    }
    if (q.type === "cloze") {
      const ins = [...el.querySelectorAll(".pr-blank")]; if (ins[0]) ins[0].focus();
      const upd = () => setResponse(ins.map((i) => i.value), ins.every((i) => i.value.trim() !== ""));
      ins.forEach((i) => { i.addEventListener("input", upd); i.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); if (!document.getElementById("pr-check").disabled) onFooter(); } }); });
    }
    if (q.type === "order") {
      const picked = [];
      const redraw = () => {
        el.querySelector("#pr-line").innerHTML = picked.map((id) => `<button class="pr-chip" data-id="${id}">${esc(q.items.find((x) => x.id === id).text)}</button>`).join("") || '<span class="muted small">اضغط العناصر بالترتيب الصحيح</span>';
        el.querySelectorAll("#pr-bank .pr-chip").forEach((c) => c.classList.toggle("is-used", picked.includes(Number(c.dataset.id))));
        el.querySelectorAll("#pr-line .pr-chip").forEach((c) => c.addEventListener("click", () => { if (state.checked) return; picked.splice(picked.indexOf(Number(c.dataset.id)), 1); redraw(); }));
        setResponse(picked.slice(), picked.length === q.items.length);
      };
      el.querySelectorAll("#pr-bank .pr-chip").forEach((c) => c.addEventListener("click", () => { if (state.checked) return; const id = Number(c.dataset.id); if (!picked.includes(id)) { picked.push(id); redraw(); } }));
      redraw();
    }
    if (q.type === "match") {
      const pairs = new Map(); let sel = null;
      const redraw = () => {
        el.querySelectorAll(".pr-m-left").forEach((b) => { const id = Number(b.dataset.id); b.classList.toggle("is-chosen", sel === id); b.dataset.pair = pairs.has(id) ? [...pairs.keys()].indexOf(id) + 1 : ""; });
        const used = new Map([...pairs.entries()].map(([l, r], i) => [r, i + 1]));
        el.querySelectorAll(".pr-m-right").forEach((b) => { b.dataset.pair = used.get(Number(b.dataset.id)) || ""; });
        setResponse([...pairs.entries()], pairs.size === q.left.length);
      };
      el.querySelectorAll(".pr-m-left").forEach((b) => b.addEventListener("click", () => { if (state.checked) return; const id = Number(b.dataset.id); if (pairs.has(id)) pairs.delete(id); sel = id; redraw(); }));
      el.querySelectorAll(".pr-m-right").forEach((b) => b.addEventListener("click", () => {
        if (state.checked || sel === null) return; const r = Number(b.dataset.id);
        for (const [l, rr] of pairs) if (rr === r) pairs.delete(l);
        pairs.set(sel, r); sel = q.left.map((x) => x.id).find((id) => !pairs.has(id)); if (sel === undefined) sel = null; redraw();
      }));
      sel = q.left[0].id; redraw();
    }
    document.getElementById("pr-check").addEventListener("click", onFooter);
  }
  async function onFooter() {
    if (state.checked) { // continue
      const q = queue.shift();
      if (!state.checked.correct && !retried.has(q.id) && state.checked.firstTry) { retried.add(q.id); queue.push(q); }
      return draw();
    }
    const btn = document.getElementById("pr-check"); btn.disabled = true;
    try {
      const r = await api(`/practice/attempts/${att.id}/answers`, { method: "POST", body: JSON.stringify({ questionId: state.q.id, response: state.response }) });
      state.checked = r; earned += r.points || 0;
      if (r.firstTry) state.q.answered = true;
      showFeedback(r);
    } catch (e) { btn.disabled = false; alert(e.message); }
  }
  function showFeedback(r) {
    const q = state.q; const el = main.querySelector(".pr-stage");
    el.querySelectorAll("input").forEach((i) => { i.disabled = true; });
    el.querySelectorAll(".pr-opt").forEach((b) => { b.disabled = true; });
    if (q.type === "mcq" && r.solution.correct) el.querySelectorAll(".pr-opt").forEach((b) => { if (r.solution.correct.includes(Number(b.dataset.id))) b.classList.add("is-right"); else if (b.classList.contains("is-chosen")) b.classList.add("is-wrong"); });
    if (q.type === "truefalse") el.querySelectorAll(".pr-opt").forEach((b) => { if ((b.dataset.v === "true") === r.solution.answer) b.classList.add("is-right"); else if (b.classList.contains("is-chosen")) b.classList.add("is-wrong"); });
    const f = document.getElementById("pr-footer");
    f.className = `pr-footer ${r.correct ? "is-right" : "is-wrong"}`;
    f.innerHTML = `<div class="pr-feedback">
        <div class="strong">${r.correct ? "✔ إجابة صحيحة" : "✘ ليست صحيحة"}${r.points ? ` <span class="badge badge-success">+${r.points}</span>` : ""}</div>
        ${!r.correct ? `<div>الإجابة الصحيحة: <b dir="auto">${esc(r.solution.text)}</b></div>` : ""}
        ${r.solution.explanation ? `<div class="small" dir="${studyDir(r.solution.explanation)}">${studyRich(r.solution.explanation, "back")}</div>` : ""}
      </div><button class="btn btn-primary btn-lg" id="pr-check">متابعة</button>`;
    const b = document.getElementById("pr-check"); b.addEventListener("click", onFooter); b.focus();
  }
  async function finish() {
    try {
      const done = await api(`/practice/attempts/${att.id}/finish`, { method: "POST", body: "{}" });
      practiceResult(main, done, backHref, earned + (done.points || 0));
    } catch (e) { main.innerHTML = emptyState("تعذّر إنهاء التدريب", e.message); }
  }
  draw();
}

function practiceWidgetHTML(q) {
  if (q.type === "mcq") return `${q.multi ? '<div class="muted small">اختر كل الإجابات الصحيحة</div>' : ""}<div class="pr-opts">${q.options.map((o) => `<button class="pr-opt" data-id="${o.id}" dir="${studyDir(o.text)}">${studyRich(o.text, "back")}</button>`).join("")}</div>`;
  if (q.type === "truefalse") return '<div class="pr-opts pr-opts-2"><button class="pr-opt" data-v="true">✔ صح</button><button class="pr-opt" data-v="false">✘ خطأ</button></div>';
  if (q.type === "text") return '<input id="pr-input" class="pr-input" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="اكتب إجابتك" dir="auto" />';
  if (q.type === "number") return '<input id="pr-input" class="pr-input" inputmode="decimal" autocomplete="off" placeholder="الإجابة" dir="ltr" />';
  if (q.type === "order") return `<div class="pr-line" id="pr-line" dir="${studyDir(q.items.map((x) => x.text).join(" "))}"></div><div class="pr-bank" id="pr-bank" dir="${studyDir(q.items.map((x) => x.text).join(" "))}">${q.items.map((x) => `<button class="pr-chip" data-id="${x.id}" dir="auto">${esc(x.text)}</button>`).join("")}</div>`;
  if (q.type === "match") return `<div class="pr-match"><div>${q.left.map((x) => `<button class="pr-opt pr-m-left" data-id="${x.id}" dir="auto">${esc(x.text)}</button>`).join("")}</div><div>${q.right.map((x) => `<button class="pr-opt pr-m-right" data-id="${x.id}" dir="auto">${esc(x.text)}</button>`).join("")}</div></div>`;
  return "";
}
// Cloze: the prompt with inline inputs; the server already replaced each answer with {{}}.
function practiceClozeHTML(q) {
  const parts = String(q.prompt).split("{{}}");
  return `<div class="st-text pr-cloze">${parts.map((p, i) => studyRich(p, "back") + (i < parts.length - 1 ? `<input class="pr-blank" data-i="${i}" autocomplete="off" autocapitalize="off" spellcheck="false" dir="auto" />` : "")).join("")}</div>`;
}

function practiceResult(main, att, backHref, earned) {
  const s = att.scorePercent || 0;
  main.innerHTML = `<a href="${backHref}" class="back-link">→ رجوع</a>
    <div class="card st-done"><div class="st-done-icon">${s >= 80 ? "🌟" : s >= 50 ? "👍" : "💪"}</div>
      <h2>النتيجة: <span class="mono">${s}%</span></h2>
      <div class="muted">${att.correct} من ${att.total} صحيحة من المحاولة الأولى${earned ? ` · +${earned} نقطة` : ""}</div>
      <div class="actions" style="justify-content:center"><a class="btn btn-ghost" href="${backHref}">رجوع</a><button class="btn btn-primary" id="pr-again">تدرّب مرة أخرى</button></div></div>
    <div class="card"><h3>المراجعة</h3>${att.questions.map((q) => `
      <div class="st-card-row"><span>${q.wasCorrect ? "✅" : "❌"}</span><div class="pr-q-main"><div dir="${studyDir(q.prompt)}">${q.type === "cloze" ? esc(q.prompt.replace(/\{\{\}\}/g, "___")) : studyRich(q.prompt, "back")}</div>
        <div class="muted small">الإجابة: <span dir="auto">${esc(q.solution ? q.solution.text : "")}</span></div></div></div>`).join("")}</div>`;
  document.getElementById("pr-again").addEventListener("click", () => renderPracticeTake(main, att.setId, { backHref, assignmentId: att.assignmentId }));
}
