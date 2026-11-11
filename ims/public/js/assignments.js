/* Assignments (public/js/assignments.js): the teacher gives a class a practice set, a deck
   to study, or something to hand in, and sees per student only: done or not, when,
   score, and the hand-in. Students see their assignments at the top of «المذاكرة». */

const ASSIGN_KINDS = { practice: "✍️ تدريب", deck: "🃏 مراجعة كروت", submission: "📤 تسليم" };

window.STUDY_EXTRA_TABS = (window.STUDY_EXTRA_TABS || []).concat([["assignments", "📌 الوظائف"]]);
window.STUDY_TAB_RENDERERS = Object.assign(window.STUDY_TAB_RENDERERS || {}, { assignments: assignmentsTab });
window.STUDY_HOME_SECTIONS = (window.STUDY_HOME_SECTIONS || []).concat([assignmentsHomeSection]);

function assignDue(a) {
  if (!a.dueDate) return "";
  const t = todayISO();
  const cls = a.done ? "badge-muted" : a.dueDate < t ? "badge-danger" : a.dueDate === t ? "badge-warning" : "badge-muted";
  const label = a.dueDate === t ? "اليوم" : fmtDate(a.dueDate);
  return `<span class="badge ${cls}">📅 ${esc(label)}</span>`;
}
function assignState(a) {
  if (a.done) return `<span class="badge badge-success">✔ تمّت${a.late ? " (متأخرة)" : ""}</span>`;
  if (a.overdue) return '<span class="badge badge-danger">فات موعدها</span>';
  if (a.kind === "deck" && a.progress) return `<span class="badge badge-info">${a.progress}%</span>`;
  return '<span class="badge badge-warning">لم تُنجز</span>';
}

/* ================= STUDENT ================= */
async function assignmentsHomeSection(main) {
  const box = main.querySelector("#st-assignments"); if (!box) return;
  const list = await api("/assignments");
  if (!list.length) return;
  const open = list.filter((a) => !a.done); const done = list.filter((a) => a.done);
  const row = (a) => `<a class="lms-lesson lms-lesson-link" href="#/study/assignment/${a.id}">
      <span class="lms-state">${a.done ? "✅" : "📌"}</span>
      <div class="lms-lesson-main"><div class="strong">${esc(a.title)}</div><div class="muted small">${ASSIGN_KINDS[a.kind]} · ${esc(a.courseName || "")}</div></div>
      ${assignDue(a)} ${assignState(a)}</a>`;
  box.innerHTML = `<div class="card st-assign-card"><h3>وظائفي ${open.length ? `<span class="badge badge-warning">${open.length}</span>` : ""}</h3>
    <div class="lms-lessons">${open.length ? open.map(row).join("") : '<div class="muted small">لا توجد وظائف مفتوحة 👌</div>'}</div>
    ${done.length ? `<details class="st-done-list"><summary class="muted small">الوظائف المنجزة (${done.length})</summary><div class="lms-lessons">${done.map(row).join("")}</div></details>` : ""}</div>`;
}

async function renderAssignmentStudent(main, id, sub) {
  const a = await api(`/assignments/${id}`);
  if (sub === "practice" && a.kind === "practice") return renderPracticeTake(main, a.practiceSetId, { assignmentId: a.id, backHref: `#/study/assignment/${a.id}` });
  let action = "";
  if (a.kind === "practice") {
    action = `<div class="muted small">التدريب: <b>${esc(a.practiceTitle || "")}</b>${a.minScore !== null ? ` · تُحتسب منجزة بنتيجة ${a.minScore}% أو أكثر` : ""}${a.attempts ? ` · محاولاتك: ${a.attempts}` : ""}</div>
      ${a.scorePercent !== null ? `<div class="st-today-num mono" style="font-size:30px;margin:8px 0">${a.scorePercent}%</div><div class="muted small">أفضل نتيجة</div>` : ""}
      <a class="btn btn-primary" href="#/study/assignment/${a.id}/practice" style="margin-top:12px">${a.attempts ? "حاول مرة أخرى" : "ابدأ التدريب"}</a>`;
  } else if (a.kind === "deck") {
    action = `<div class="muted small">ادرس كل كروت الحزمة <b>${esc(a.deckTitle || "")}</b> مرة واحدة على الأقل.</div>
      ${progressBarHTML(a.progress || 0)}
      ${a.done ? "" : `<a class="btn btn-primary" href="#/study/review/${a.deckId}">راجع الآن</a>`}`;
  } else {
    const s = a.submission;
    action = `${s ? `<div class="st-submission"><div class="muted small">سلّمت في ${esc(fmtDateTime(s.submittedAt))}</div>
        ${s.text ? `<div class="st-sub-text" dir="auto">${esc(s.text)}</div>` : ""}
        ${s.image ? `<img class="st-img" src="${esc(absUrl(s.image))}" alt="" />` : ""}${s.audio ? `<audio controls preload="none" src="${esc(absUrl(s.audio))}"></audio>` : ""}</div>` : ""}
      ${a.reviewedAt ? `<div class="st-feedback"><div class="strong">ملاحظات المعلم${a.scorePercent !== null ? ` · <span class="mono">${a.scorePercent}%</span>` : ""}</div>${a.feedback ? `<div dir="auto">${esc(a.feedback)}</div>` : ""}</div>`
        : `<button class="btn btn-primary" id="as-submit">${s ? "تعديل التسليم" : "سلّم الوظيفة"}</button>`}`;
  }
  main.innerHTML = `<a href="#/study" class="back-link">→ المذاكرة</a>
    <div class="section-header"><div><div class="eyebrow">${ASSIGN_KINDS[a.kind]} · ${esc(a.courseName || "")}</div><h2>${esc(a.title)}</h2>
      <div>${assignDue(a)} ${assignState(a)}</div></div></div>
    ${a.instructions ? `<div class="card"><div class="lms-lesson-desc" dir="auto">${studyRich(a.instructions, "back")}</div></div>` : ""}
    <div class="card">${action}</div>`;
  const btn = document.getElementById("as-submit");
  if (btn) btn.addEventListener("click", () => assignmentSubmitForm(a, () => renderAssignmentStudent(main, id)));
}

function assignmentSubmitForm(a, onSaved) {
  const s = a.submission || {};
  const media = { imageId: s.imageId || null, image: s.image || null, audioId: s.audioId || null, audio: s.audio || null };
  openModal("تسليم الوظيفة", `
    <div class="field"><label>النص (إجابة، كود، ملاحظة…)</label><textarea id="f-text" rows="6" dir="auto">${esc(s.text || "")}</textarea></div>
    <div class="st-media-slot"><span class="st-media-preview" id="mp-image"></span><label class="btn btn-sm btn-ghost">📷 صورة<input type="file" accept="image/*" class="hidden" id="f-img" /></label></div>
    <div class="st-media-slot"><span class="st-media-preview" id="mp-audio"></span><label class="btn btn-sm btn-ghost">🔊 ملف صوتي<input type="file" accept="audio/*" class="hidden" id="f-aud" /></label>
      ${window.MediaRecorder ? '<button type="button" class="btn btn-sm btn-ghost" id="f-rec">⏺ تسجيل</button>' : ""}</div>
    <div class="field-hint">الصورة تُصغَّر تلقائيًا (حتى 300 كيلوبايت)، والصوت حتى 1 ميغابايت.</div>
    <div id="form-error" class="error-text hidden"></div>
    <div class="modal-actions"><button class="btn btn-ghost" id="cancel-btn">إلغاء</button><button class="btn btn-primary" id="save-btn">تسليم</button></div>`, 560);
  function draw() {
    document.getElementById("mp-image").innerHTML = media.imageId ? `<img src="${esc(absUrl(media.image))}" alt="" /><button type="button" class="icon-btn" id="rm-img">✕</button>` : "";
    document.getElementById("mp-audio").innerHTML = media.audioId ? `<audio controls preload="none" src="${esc(absUrl(media.audio))}"></audio><button type="button" class="icon-btn" id="rm-aud">✕</button>` : "";
    const ri = document.getElementById("rm-img"); if (ri) ri.onclick = () => { media.imageId = null; draw(); };
    const ra = document.getElementById("rm-aud"); if (ra) ra.onclick = () => { media.audioId = null; draw(); };
  }
  document.getElementById("f-img").addEventListener("change", async (e) => {
    const f = e.target.files[0]; if (!f) return;
    try { const up = await studyUpload(await studyCompressImage(f), "image"); media.imageId = up.id; media.image = up.url; draw(); } catch (err) { showFormError(err.message); }
  });
  document.getElementById("f-aud").addEventListener("change", async (e) => {
    const f = e.target.files[0]; if (!f) return;
    if (f.size > 1024 * 1024) return showFormError("حجم الملف الصوتي يتجاوز 1 ميغابايت");
    try { const up = await studyUpload(f, "audio"); media.audioId = up.id; media.audio = up.url; draw(); } catch (err) { showFormError(err.message); }
  });
  const rec = document.getElementById("f-rec");
  if (rec) rec.addEventListener("click", async () => {
    if (rec._r) { rec._r.stop(); return; }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const r = new MediaRecorder(stream, { audioBitsPerSecond: 32000 }); const chunks = [];
      r.ondataavailable = (ev) => chunks.push(ev.data);
      r.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop()); clearTimeout(rec._t); rec._r = null; rec.textContent = "⏺ تسجيل";
        try { const up = await studyUpload(new Blob(chunks, { type: r.mimeType }), "audio"); media.audioId = up.id; media.audio = up.url; draw(); } catch (err) { showFormError(err.message); }
      };
      r.start(); rec._r = r; rec.textContent = "⏹ إيقاف (حتى 3 د)";
      rec._t = setTimeout(() => r.state === "recording" && r.stop(), 180000);
    } catch (err) { showFormError("تعذّر الوصول إلى الميكروفون"); }
  });
  draw();
  document.getElementById("cancel-btn").addEventListener("click", closeModal);
  document.getElementById("save-btn").addEventListener("click", async () => {
    try {
      const r = await api(`/assignments/${a.id}/submit`, { method: "POST", body: JSON.stringify({ text: document.getElementById("f-text").value, imageId: media.imageId, audioId: media.audioId }) });
      closeModal(); onSaved(r);
    } catch (e) { showFormError(e.message); }
  });
}

/* ================= STAFF / TEACHER ================= */
async function assignmentsTab(body, courseId) {
  let showArchived = false;
  async function draw() {
    const list = await api(`/assignments-manage?courseId=${courseId}${showArchived ? "&includeArchived=1" : ""}`);
    body.innerHTML = `
      <div class="section-header st-sub-head"><div class="muted small">أعطِ فصلك تدريبًا أو حزمة كروت أو مهمة للتسليم، وتابع من أنجزها وبأي نتيجة. لا يظهر لك غير ذلك من نشاط الطالب.</div>
        <div class="actions"><label class="check-line lms-inline-check"><input type="checkbox" id="as-arch" ${showArchived ? "checked" : ""} /> <span>إظهار المؤرشف</span></label>
        <button class="btn btn-primary" id="as-new">+ وظيفة جديدة</button></div></div>
      ${list.length ? `<div class="lms-lessons">${list.map((a) => `
        <a class="lms-lesson lms-lesson-link ${a.archivedAt ? "is-archived" : ""}" href="#/assignment/${a.id}">
          <span class="lms-state">📌</span>
          <div class="lms-lesson-main"><div class="strong">${esc(a.title)}</div>
            <div class="muted small">${ASSIGN_KINDS[a.kind]} · فصل ${esc(a.className || "")}${a.practiceTitle ? ` · ${esc(a.practiceTitle)}` : ""}${a.deckTitle ? ` · ${esc(a.deckTitle)}` : ""}</div></div>
          ${a.dueDate ? `<span class="badge badge-muted">📅 ${esc(fmtDate(a.dueDate))}</span>` : ""}
          <span class="badge ${a.done === a.students && a.students ? "badge-success" : "badge-info"}">${a.done}/${a.students} أنجز</span>
          ${a.averageScore !== null ? `<span class="badge badge-muted">${a.averageScore}%</span>` : ""}
        </a>`).join("")}</div>` : emptyState("لا توجد وظائف بعد")}`;
    document.getElementById("as-arch").addEventListener("change", (e) => { showArchived = e.target.checked; draw(); });
    document.getElementById("as-new").addEventListener("click", () => assignmentForm(courseId, null, draw));
  }
  await draw();
}

async function assignmentForm(courseId, a, onSaved) {
  const editing = !!a;
  const [classes, sets, decks] = editing ? [[], [], []] : await Promise.all([
    api(`/assignments-manage/classes?courseId=${courseId}`), api(`/practice-manage/sets?courseId=${courseId}`), api(`/study-manage/decks?courseId=${courseId}`),
  ]);
  const pubSets = sets.filter((s) => s.status === "published" && s.questionCount);
  const pubDecks = decks.filter((d) => d.status === "published" && d.cardCount);
  a = a || { kind: "practice" };
  openModal(editing ? "تعديل الوظيفة" : "وظيفة جديدة", `
    ${editing ? "" : `<div class="form-grid-2">
      <div class="field"><label>الفصل *</label><select id="f-class">${classes.map((c) => `<option value="${c.id}">${esc(c.name)}</option>`).join("")}</select></div>
      <div class="field"><label>النوع *</label><select id="f-kind">${Object.entries(ASSIGN_KINDS).map(([k, v]) => `<option value="${k}">${v}</option>`).join("")}</select></div>
    </div>
    <div class="field" id="w-set"><label>التدريب *</label><select id="f-set">${pubSets.map((s) => `<option value="${s.id}">${esc(s.title)} (${s.questionCount} سؤال)</option>`).join("") || '<option value="">لا توجد تدريبات منشورة</option>'}</select></div>
    <div class="field" id="w-deck"><label>حزمة الكروت *</label><select id="f-deck">${pubDecks.map((d) => `<option value="${d.id}">${esc(d.title)} (${d.cardCount} كرت)</option>`).join("") || '<option value="">لا توجد حزم منشورة</option>'}</select></div>`}
    <div class="field"><label>العنوان *</label><input id="f-title" value="${esc(a.title || "")}" /></div>
    <div class="field"><label>التعليمات</label><textarea id="f-instr" rows="3">${esc(a.instructions || "")}</textarea></div>
    <div class="form-grid-2">
      <div class="field"><label>موعد التسليم</label><input type="date" id="f-due" value="${esc(a.dueDate || "")}" /></div>
      <div class="field" id="w-min"><label>أقل نتيجة لاعتبارها منجزة (%)</label><input type="number" min="0" max="100" id="f-min" value="${esc(a.minScore === null || a.minScore === undefined ? "" : a.minScore)}" placeholder="أي نتيجة" /></div>
    </div>
    <div id="form-error" class="error-text hidden"></div>
    <div class="modal-actions"><button class="btn btn-ghost" id="cancel-btn">إلغاء</button><button class="btn btn-primary" id="save-btn">${editing ? "حفظ" : "إعطاء الوظيفة وإشعار الطلاب"}</button></div>`, 560);
  const kindSel = document.getElementById("f-kind");
  function toggle() {
    const k = editing ? a.kind : kindSel.value;
    if (!editing) { document.getElementById("w-set").style.display = k === "practice" ? "" : "none"; document.getElementById("w-deck").style.display = k === "deck" ? "" : "none"; }
    document.getElementById("w-min").style.display = k === "practice" ? "" : "none";
    if (!editing && !val("f-title")) document.getElementById("f-title").placeholder = k === "practice" ? "مثال: حل تدريب الوحدة 2" : k === "deck" ? "مثال: ادرس كلمات الوحدة 2" : "مثال: ارسم منظرًا طبيعيًا وصوّره";
  }
  if (kindSel) kindSel.addEventListener("change", toggle);
  toggle();
  document.getElementById("cancel-btn").addEventListener("click", closeModal);
  document.getElementById("save-btn").addEventListener("click", async () => {
    const b = { title: val("f-title"), instructions: val("f-instr"), dueDate: val("f-due") || null, minScore: val("f-min") === "" ? null : Number(val("f-min")) };
    try {
      if (editing) await api(`/assignments-manage/${a.id}`, { method: "PUT", body: JSON.stringify(b) });
      else {
        Object.assign(b, { classId: Number(val("f-class")), kind: kindSel.value, practiceSetId: Number(val("f-set")) || null, deckId: Number(val("f-deck")) || null });
        if (!b.classId) return showFormError("لا يوجد فصل يمكنك إعطاؤه وظائف في هذا الكورس");
        await api("/assignments-manage", { method: "POST", body: JSON.stringify(b) });
      }
      closeModal(); onSaved();
    } catch (e) { showFormError(e.message); }
  });
}

async function renderAssignmentReport(main, id) {
  const a = await api(`/assignments-manage/${id}`);
  const done = a.students.filter((s) => s.done).length;
  main.innerHTML = `<a href="#/study-course/${a.courseId}/assignments" class="back-link">→ الوظائف — ${esc(a.courseName || "")}</a>
    <div class="section-header"><div><div class="eyebrow">${ASSIGN_KINDS[a.kind]} · فصل ${esc(a.className || "")}${a.archivedAt ? ' · <span class="badge badge-warning">مؤرشفة</span>' : ""}</div><h2>${esc(a.title)}</h2>
      <div class="muted small">${a.dueDate ? `موعد التسليم ${esc(fmtDate(a.dueDate))} · ` : ""}أنجزها ${done} من ${a.students.length}${a.practiceTitle ? ` · التدريب: ${esc(a.practiceTitle)}` : ""}${a.deckTitle ? ` · الحزمة: ${esc(a.deckTitle)}` : ""}${a.minScore !== null ? ` · الحد الأدنى ${a.minScore}%` : ""}</div></div>
      <div class="actions"><button class="btn btn-ghost" id="as-edit">تعديل</button>${a.archivedAt ? '<button class="btn btn-ghost" id="as-restore">استعادة</button>' : '<button class="btn btn-ghost" id="as-archive">أرشفة</button>'}</div></div>
    ${a.instructions ? `<div class="card"><div dir="auto">${studyRich(a.instructions, "back")}</div></div>` : ""}
    <div class="card"><table class="table st-report"><thead><tr><th>الطالب</th><th>الحالة</th><th>${a.kind === "deck" ? "التقدم" : "النتيجة"}</th><th>تاريخ الإنجاز</th>${a.kind === "submission" ? "<th></th>" : ""}</tr></thead>
      <tbody>${a.students.map((s) => `<tr>
        <td>${esc(s.name)}</td>
        <td>${s.done ? `<span class="badge badge-success">✔ أنجز${s.late ? " متأخرًا" : ""}</span>` : s.overdue ? '<span class="badge badge-danger">لم يُنجز</span>' : '<span class="badge badge-muted">لم يُنجز بعد</span>'}</td>
        <td class="mono">${a.kind === "deck" ? `${s.progress || 0}%` : s.scorePercent !== null ? `${s.scorePercent}%` : "—"}</td>
        <td class="small">${s.completedAt ? esc(fmtDateTime(s.completedAt)) : "—"}</td>
        ${a.kind === "submission" ? `<td>${s.submission ? `<button class="btn btn-sm ${s.reviewedAt ? "btn-ghost" : "btn-outline"} as-view" data-id="${s.studentId}">${s.reviewedAt ? "تمّ التقييم" : "عرض وتقييم"}</button>` : ""}</td>` : ""}
      </tr>`).join("") || `<tr><td colspan="5">${emptyState("لا يوجد طلاب في الفصل")}</td></tr>`}</tbody></table></div>`;
  const reload = () => renderAssignmentReport(main, id);
  document.getElementById("as-edit").addEventListener("click", () => assignmentForm(a.courseId, a, reload));
  const ar = document.getElementById("as-archive");
  if (ar) ar.addEventListener("click", () => confirmDialog("أرشفة الوظيفة؟", "تختفي عن الطلاب، وتبقى نتائجهم محفوظة.", async () => { await api(`/assignments-manage/${id}/archive`, { method: "POST" }); reload(); }, { confirmLabel: "أرشفة" }));
  const rs = document.getElementById("as-restore");
  if (rs) rs.addEventListener("click", async () => { await api(`/assignments-manage/${id}/restore`, { method: "POST" }); reload(); });
  main.querySelectorAll(".as-view").forEach((b) => b.addEventListener("click", () => {
    const s = a.students.find((x) => x.studentId === Number(b.dataset.id)); const sub = s.submission;
    openModal(`تسليم ${s.name}`, `
      <div class="muted small">سُلّم في ${esc(fmtDateTime(sub.submittedAt))}${s.late ? " · متأخر" : ""}</div>
      ${sub.text ? `<div class="st-sub-text" dir="auto">${esc(sub.text)}</div>` : ""}
      ${sub.image ? `<img class="st-img" src="${esc(absUrl(sub.image))}" alt="" style="display:block;margin:10px auto" />` : ""}
      ${sub.audio ? `<audio controls src="${esc(absUrl(sub.audio))}" style="width:100%"></audio>` : ""}
      <div class="form-grid-2" style="margin-top:12px"><div class="field"><label>النتيجة (اختياري) %</label><input type="number" min="0" max="100" id="f-score" value="${esc(s.scorePercent === null ? "" : s.scorePercent)}" /></div></div>
      <div class="field"><label>ملاحظاتك للطالب</label><textarea id="f-fb" rows="3">${esc(s.feedback || "")}</textarea></div>
      <div id="form-error" class="error-text hidden"></div>
      <div class="modal-actions"><button class="btn btn-ghost" id="cancel-btn">إغلاق</button><button class="btn btn-primary" id="save-btn">حفظ التقييم</button></div>`, 600);
    document.getElementById("cancel-btn").addEventListener("click", closeModal);
    document.getElementById("save-btn").addEventListener("click", async () => {
      try {
        await api(`/assignments-manage/${id}/review/${s.studentId}`, { method: "POST", body: JSON.stringify({ feedback: val("f-fb"), scorePercent: val("f-score") === "" ? null : Number(val("f-score")) }) });
        closeModal(); reload();
      } catch (e) { showFormError(e.message); }
    });
  }));
}
