/* ============================== ONLINE LEARNING (LMS) ==============================
   Loaded after app.js and reuses its helpers (api, esc, openModal, confirmDialog,
   emptyState, fmtDate, deliveryBadge, …). Every permission shown or hidden here is
   enforced again by the server — the UI only avoids offering what would be refused. */

const RELEASE_MODE_LABELS = {
  immediate: "متاح فور النشر",
  manual: "يفتحه المعلم يدويًا",
  scheduled: "يفتح في موعد محدد",
  after_previous: "بعد إكمال الدرس السابق",
};

function contentStatusBadge(status) {
  return status === "published"
    ? '<span class="badge badge-success fee-type-badge">منشور</span>'
    : '<span class="badge badge-muted fee-type-badge">مسودة</span>';
}

// <input type="datetime-local"> works in the viewer's local time; the server stores UTC.
function toLocalInput(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (isNaN(d)) return "";
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
function fromLocalInput(v) {
  if (!v) return null;
  const d = new Date(v);
  return isNaN(d) ? null : d.toISOString();
}
function fmtDateTime(iso) {
  if (!iso) return "—";
  const d = new Date(iso);
  if (isNaN(d)) return iso;
  return d.toLocaleString("ar-u-nu-latn", { year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}
function fmtBytes(n) {
  if (!n && n !== 0) return "";
  if (n < 1024) return n + " B";
  if (n < 1048576) return (n / 1024).toFixed(0) + " KB";
  return (n / 1048576).toFixed(1) + " MB";
}

// Streams a File as the raw request body (no multipart, no base64): the server writes it
// to disk as it arrives.
async function apiUpload(path, file) {
  const res = await fetch(API_BASE + path, {
    method: "PUT",
    headers: { Authorization: "Bearer " + getToken(), "Content-Type": "application/octet-stream" },
    body: file,
  });
  let data = null;
  try { data = await res.json(); } catch (e) { /* no body */ }
  if (res.status === 401) { clearToken(); const err = new Error("انتهت الجلسة"); err.isAuth = true; throw err; }
  if (!res.ok) throw new Error((data && data.error) || "تعذّر رفع الملف");
  return data;
}

// Downloads need the Authorization header, so a plain <a href> cannot be used.
async function downloadAuthed(path, filename) {
  const res = await fetch(API_BASE + path, { headers: { Authorization: "Bearer " + getToken() } });
  if (!res.ok) {
    let msg = "تعذّر تنزيل الملف";
    try { msg = (await res.json()).error || msg; } catch (e) { /* binary */ }
    throw new Error(msg);
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = filename || "download";
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

/* ---------- Content courses list (admin/staff/teacher) ---------- */
async function renderContentCourses(main) {
  const [courses, overview, unanswered] = await Promise.all([api("/curriculum/courses"), api("/curriculum/progress-overview"), api("/discussions/unanswered")]);
  const ov = Object.fromEntries(overview.map((o) => [o.id, o]));
  const isTeacher = CURRENT_USER.role === "teacher";
  main.innerHTML = `
    <div class="section-header">
      <div><div class="eyebrow">${isTeacher ? "كورسات فصولك" : courses.length + " كورس"}</div><h2>المحتوى التعليمي</h2></div>
    </div>
    ${courses.length === 0 ? emptyState(isTeacher ? "لا توجد كورسات مسندة إليك" : "لا توجد كورسات", "يُدار المحتوى لكل كورس؛ يظهر هنا كل كورس تدرّس أحد فصوله.") : `
    <div class="course-grid">${courses.map((c) => `
      <a class="card course-card lms-course-link" href="#/curriculum/${c.id}">
        ${deliveryBadge(c.delivery_mode)}${contentStatusBadge(c.content_status)}
        <h3>${esc(c.name)}</h3>
        <div class="muted small">${c.moduleCount} وحدة · ${c.lessonCount} درس (${c.publishedLessonCount} منشور)</div>
        ${ov[c.id] && ov[c.id].students ? `<div class="muted small">${ov[c.id].students} طالب · متوسط التقدم ${ov[c.id].averagePercent}% · أكمل ${ov[c.id].completedCourse}</div>${progressBarHTML(ov[c.id].averagePercent)}` : ""}
      </a>`).join("")}</div>`}
    <div class="card" style="margin-top:18px"><h3>أسئلة بانتظار الرد (${unanswered.length})</h3>
      ${unanswered.length === 0 ? '<div class="muted small">لا توجد أسئلة مفتوحة 👍</div>' : `<div class="lms-lessons">${unanswered.map((q) => `
        <a class="lms-lesson lms-lesson-link" href="#/discuss/${q.lesson_id}"><span class="lms-state">❓</span>
          <div class="lms-lesson-main"><div class="strong">${esc(q.body.slice(0, 140))}</div>
          <div class="muted small">${esc(q.author_name)} · ${esc(q.course_name)} › ${esc(q.lesson_title)} · ${esc(fmtDateTime(q.created_at))}${q.visibility === "private" ? " · 🔒 خاص" : ""}</div></div></a>`).join("")}</div>`}
    </div>`;
}

/* ---------- Curriculum editor ---------- */
async function renderCurriculumEditor(main, courseId) {
  let showArchived = false;
  async function draw() {
    const [c, quizzes] = await Promise.all([
      api(`/curriculum/courses/${courseId}${showArchived ? "?includeArchived=1" : ""}`),
      api(`/quizzes?courseId=${courseId}`),
    ]);
    const activeModules = c.modules.filter((m) => !m.archived_at);
    editorQuizzes = quizzes;
    main.innerHTML = `
      <a href="#/${CURRENT_USER.role === "teacher" ? "teacher-content" : "content"}" class="back-link">→ المحتوى التعليمي</a>
      <div class="section-header">
        <div><div class="eyebrow">محرر المنهاج</div>
          <h2>${esc(c.name)} ${deliveryBadge(c.delivery_mode)}${contentStatusBadge(c.content_status)}</h2>
          <div class="muted small">${c.content_status === "published" ? "المحتوى المنشور يظهر للطلاب المسجلين وفق قواعد الإتاحة." : "الكورس مسودة: لا يرى الطلاب أي محتوى حتى تنشره الإدارة."}</div>
        </div>
        <div class="actions">
          ${c.canPublishCourse ? `<button class="btn btn-outline" id="toggle-course">${c.content_status === "published" ? "إخفاء المحتوى عن الطلاب" : "نشر المحتوى للطلاب"}</button>` : ""}
          <label class="check-line lms-inline-check"><input type="checkbox" id="show-archived" ${showArchived ? "checked" : ""} /> <span>إظهار المؤرشف</span></label>
          <a class="btn btn-outline" href="#/progress/${courseId}">📊 تقدم الطلاب</a>
          <a class="btn btn-outline" href="#/study-course/${courseId}">🧠 أدوات المذاكرة</a>
          <button class="btn btn-outline" id="import-btn">⬆ استيراد منهاج</button>
          <button class="btn btn-primary" id="add-module">+ وحدة جديدة</button>
        </div>
      </div>
      ${c.modules.length === 0 ? emptyState("لا توجد وحدات بعد", "ابدأ بإضافة وحدة، ثم أضف الدروس داخلها.") : c.modules.map((m) => moduleCardHTML(m, activeModules)).join("")}
      <div class="card lms-module"><div class="card-header-row"><h3>اختبارات عامة للكورس</h3><button class="btn btn-sm btn-outline add-quiz" data-module="">+ اختبار</button></div>
        ${quizListHTML(quizzes.filter((q) => !q.module_id))}</div>`;
    bind(c, activeModules);
  }

  let editorQuizzes = [];
  function quizListHTML(list) {
    if (!list.length) return '<div class="muted small lms-empty-row">لا توجد اختبارات</div>';
    return `<div class="lms-lessons">${list.map((q) => `
      <a class="lms-lesson lms-lesson-link" href="#/quiz/${q.id}">
        <span class="lms-state">📝</span>
        <div class="lms-lesson-main"><div class="strong">${esc(q.title)} ${contentStatusBadge(q.status)}${q.awaitingGrading ? `<span class="badge badge-warning fee-type-badge">${q.awaitingGrading} بانتظار التصحيح</span>` : ""}</div>
          <div class="muted small">${q.questionCount} سؤال · النجاح ${q.pass_percent}% · ${q.max_attempts ? q.max_attempts + " محاولة" : "محاولات غير محدودة"}${q.time_limit_minutes ? " · " + q.time_limit_minutes + " د" : ""} · ${q.submittedCount} محاولة مسلّمة</div></div>
      </a>`).join("")}</div>`;
  }
  function moduleCardHTML(m, activeModules) {
    const idx = activeModules.findIndex((x) => x.id === m.id);
    const activeLessons = m.lessons.filter((l) => !l.archived_at);
    return `
      <div class="card lms-module ${m.archived_at ? "is-archived" : ""}" data-module="${m.id}">
        <div class="lms-module-head">
          <div class="lms-module-title">
            <span class="lms-pos mono">${m.archived_at ? "—" : String(m.position).padStart(2, "0")}</span>
            <div>
              <h3>${esc(m.title)} ${m.archived_at ? '<span class="badge badge-danger fee-type-badge">مؤرشفة</span>' : contentStatusBadge(m.status)}</h3>
              ${m.description ? `<div class="muted small">${esc(m.description)}</div>` : ""}
              ${m.release_at ? `<div class="muted small">🔒 تفتح في ${esc(fmtDateTime(m.release_at))}</div>` : ""}
              ${m.prerequisite_quiz_id ? `<div class="muted small">🔒 تفتح بعد اجتياز: ${esc((editorQuizzes.find((q) => q.id === m.prerequisite_quiz_id) || {}).title || "اختبار")}</div>` : ""}
            </div>
          </div>
          <div class="lms-row-actions">
            ${m.archived_at ? `<button class="btn btn-sm btn-outline mod-restore" data-id="${m.id}">استعادة</button>` : `
            <button class="icon-btn mod-up" data-id="${m.id}" ${idx <= 0 ? "disabled" : ""} title="تحريك لأعلى" aria-label="تحريك لأعلى">▲</button>
            <button class="icon-btn mod-down" data-id="${m.id}" ${idx === activeModules.length - 1 ? "disabled" : ""} title="تحريك لأسفل" aria-label="تحريك لأسفل">▼</button>
            <button class="icon-btn mod-edit" data-id="${m.id}" title="تعديل" aria-label="تعديل">✎</button>
            <button class="icon-btn mod-archive" data-id="${m.id}" title="أرشفة" aria-label="أرشفة">🗄</button>`}
          </div>
        </div>
        <div class="lms-lessons">
          ${m.lessons.length === 0 ? '<div class="muted small lms-empty-row">لا توجد دروس في هذه الوحدة</div>' : m.lessons.map((l) => {
            const li = activeLessons.findIndex((x) => x.id === l.id);
            return `
            <div class="lms-lesson ${l.archived_at ? "is-archived" : ""}">
              <span class="lms-pos mono">${l.archived_at ? "—" : String(l.position).padStart(2, "0")}</span>
              <div class="lms-lesson-main">
                <div class="strong">${esc(l.title)} ${l.archived_at ? '<span class="badge badge-danger fee-type-badge">مؤرشف</span>' : contentStatusBadge(l.status)}</div>
                <div class="muted small">${esc(RELEASE_MODE_LABELS[l.release_mode] || l.release_mode)}${l.release_mode === "scheduled" ? " · " + esc(fmtDateTime(l.available_at)) : ""}${l.release_mode === "manual" ? (l.manually_unlocked ? " · مفتوح" : " · مقفل") : ""}${l.duration_minutes ? " · " + l.duration_minutes + " د" : ""}${l.attachments.length ? " · 📎 " + l.attachments.length : ""}${l.video ? " · " + videoStatusLabel(l.video) : ""}</div>
              </div>
              <div class="lms-row-actions">
                ${l.archived_at ? `<button class="btn btn-sm btn-outline les-restore" data-id="${l.id}">استعادة</button>` : `
                <button class="icon-btn les-up" data-module="${m.id}" data-id="${l.id}" ${li <= 0 ? "disabled" : ""} title="تحريك لأعلى" aria-label="تحريك لأعلى">▲</button>
                <button class="icon-btn les-down" data-module="${m.id}" data-id="${l.id}" ${li === activeLessons.length - 1 ? "disabled" : ""} title="تحريك لأسفل" aria-label="تحريك لأسفل">▼</button>
                <button class="icon-btn les-edit" data-id="${l.id}" title="تعديل" aria-label="تعديل">✎</button>
                ${l.release_mode === "manual" ? `<button class="icon-btn les-unlock" data-id="${l.id}" data-unlocked="${l.manually_unlocked ? 1 : 0}" title="${l.manually_unlocked ? "إقفال الدرس" : "فتح الدرس للطلاب الآن"}" aria-label="${l.manually_unlocked ? "إقفال الدرس" : "فتح الدرس"}">${l.manually_unlocked ? "🔓" : "🔒"}</button>` : ""}
                <button class="icon-btn les-video" data-id="${l.id}" title="الفيديو" aria-label="الفيديو">🎬</button>
                <button class="icon-btn les-files" data-id="${l.id}" title="المرفقات" aria-label="المرفقات">📎</button>
                <a class="icon-btn" href="#/discuss/${l.id}" title="الأسئلة والتعليقات" aria-label="الأسئلة والتعليقات">💬</a>
                <button class="icon-btn les-archive" data-id="${l.id}" title="أرشفة" aria-label="أرشفة">🗄</button>`}
              </div>
            </div>`;
          }).join("")}
          ${m.archived_at ? "" : `<button class="btn btn-sm btn-outline add-lesson" data-module="${m.id}">+ درس</button>`}
        </div>
        ${m.archived_at ? "" : `<div class="lms-quiz-block"><div class="card-header-row"><span class="muted small strong">اختبارات الوحدة</span><button class="btn btn-sm btn-outline add-quiz" data-module="${m.id}">+ اختبار</button></div>
          ${quizListHTML(editorQuizzes.filter((q) => q.module_id === m.id))}</div>`}
      </div>`;
  }

  function bind(c, activeModules) {
    const findLesson = (id) => { for (const m of c.modules) { const l = m.lessons.find((x) => x.id == id); if (l) return l; } return null; };
    const post = (p, body) => api(p, { method: "POST", body: JSON.stringify(body || {}) });
    const guard = (fn) => async (e) => { try { await fn(e); } catch (err) { alert(err.message); } };
    const on = (sel, fn) => main.querySelectorAll(sel).forEach((b) => b.addEventListener("click", guard(() => fn(b))));

    document.getElementById("show-archived").addEventListener("change", (e) => { showArchived = e.target.checked; draw(); });
    document.getElementById("add-module").addEventListener("click", () => openModuleForm(null, courseId, draw));
    document.getElementById("import-btn").addEventListener("click", () => openImportModal(courseId, draw));
    const toggle = document.getElementById("toggle-course");
    if (toggle) toggle.addEventListener("click", guard(async () => {
      await post(`/curriculum/courses/${courseId}/content-status`, { contentStatus: c.content_status === "published" ? "draft" : "published" });
      draw();
    }));

    async function moveModule(id, delta) {
      const ids = activeModules.map((m) => m.id);
      const i = ids.indexOf(Number(id));
      [ids[i], ids[i + delta]] = [ids[i + delta], ids[i]];
      await post(`/curriculum/courses/${courseId}/modules/reorder`, { order: ids });
      draw();
    }
    async function moveLesson(moduleId, id, delta) {
      const m = c.modules.find((x) => x.id == moduleId);
      const ids = m.lessons.filter((l) => !l.archived_at).map((l) => l.id);
      const i = ids.indexOf(Number(id));
      [ids[i], ids[i + delta]] = [ids[i + delta], ids[i]];
      await post(`/curriculum/modules/${moduleId}/lessons/reorder`, { order: ids });
      draw();
    }
    on(".mod-up", (b) => moveModule(b.dataset.id, -1));
    on(".mod-down", (b) => moveModule(b.dataset.id, 1));
    on(".mod-edit", (b) => openModuleForm(c.modules.find((m) => m.id == b.dataset.id), courseId, draw, editorQuizzes));
    on(".add-quiz", (b) => openQuizForm(null, courseId, b.dataset.module ? Number(b.dataset.module) : null, activeModules, (id) => { location.hash = "#/quiz/" + id; }));
    on(".mod-archive", (b) => confirmDialog("أرشفة هذه الوحدة؟", "تختفي الوحدة ودروسها عن الطلاب، مع الاحتفاظ بكل سجلات التقدم والنتائج. يمكن استعادتها لاحقًا.", async () => { await post(`/curriculum/modules/${b.dataset.id}/archive`); draw(); }, { confirmLabel: "أرشفة" }));
    on(".mod-restore", async (b) => { await post(`/curriculum/modules/${b.dataset.id}/restore`); draw(); });
    on(".add-lesson", (b) => openLessonForm(null, b.dataset.module, activeModules, draw));
    on(".les-up", (b) => moveLesson(b.dataset.module, b.dataset.id, -1));
    on(".les-down", (b) => moveLesson(b.dataset.module, b.dataset.id, 1));
    on(".les-edit", (b) => openLessonForm(findLesson(b.dataset.id), null, activeModules, draw));
    on(".les-files", (b) => openAttachmentsModal(findLesson(b.dataset.id), draw));
    on(".les-video", (b) => openVideoModal(findLesson(b.dataset.id), draw));
    on(".les-unlock", async (b) => {
      await api(`/curriculum/lessons/${b.dataset.id}`, { method: "PUT", body: JSON.stringify({ manuallyUnlocked: b.dataset.unlocked !== "1" }) });
      draw();
    });
    on(".les-archive", (b) => confirmDialog("أرشفة هذا الدرس؟", "يختفي الدرس عن الطلاب مع الاحتفاظ بسجلات تقدمهم ونقاشاته. يمكن استعادته لاحقًا.", async () => { await post(`/curriculum/lessons/${b.dataset.id}/archive`); draw(); }, { confirmLabel: "أرشفة" }));
    on(".les-restore", async (b) => { await post(`/curriculum/lessons/${b.dataset.id}/restore`); draw(); });
  }

  await draw();
}

function openModuleForm(m, courseId, onSaved, quizzes) {
  m = m || {};
  const gateOptions = (quizzes || []).filter((q) => q.module_id !== m.id);
  openModal(m.id ? "تعديل الوحدة" : "وحدة جديدة", `
    <div class="field"><label>عنوان الوحدة *</label><input id="f-title" maxlength="200" value="${esc(m.title || "")}" placeholder="مثال: الوحدة الأولى — الأساسيات" /></div>
    <div class="field"><label>الوصف</label><textarea id="f-desc" maxlength="5000">${esc(m.description || "")}</textarea></div>
    <div class="form-grid-2">
      <div class="field"><label>حالة النشر</label><select id="f-status">
        <option value="draft" ${m.status !== "published" ? "selected" : ""}>مسودة</option>
        <option value="published" ${m.status === "published" ? "selected" : ""}>منشورة</option></select></div>
      <div class="field"><label>تفتح الوحدة في (اختياري)</label><input type="datetime-local" id="f-release" value="${toLocalInput(m.release_at)}" /></div>
      ${m.id ? `<div class="field"><label>تفتح بعد اجتياز اختبار (اختياري)</label><select id="f-gate"><option value="">— لا يوجد —</option>
        ${gateOptions.map((q) => `<option value="${q.id}" ${m.prerequisite_quiz_id === q.id ? "selected" : ""}>${esc(q.title)}</option>`).join("")}</select></div>` : ""}
    </div>
    <div id="form-error" class="error-text hidden"></div>
    <div class="modal-actions"><button class="btn btn-ghost" id="cancel-btn">إلغاء</button><button class="btn btn-primary" id="save-btn">حفظ</button></div>`, 540);
  document.getElementById("cancel-btn").addEventListener("click", closeModal);
  document.getElementById("save-btn").addEventListener("click", async (e) => {
    const payload = { title: val("f-title"), description: val("f-desc"), status: val("f-status"), releaseAt: fromLocalInput(val("f-release")) };
    if (document.getElementById("f-gate")) payload.prerequisiteQuizId = val("f-gate") ? Number(val("f-gate")) : null;
    if (!payload.title) return showFormError("عنوان الوحدة مطلوب");
    e.target.disabled = true;
    try {
      if (m.id) await api(`/curriculum/modules/${m.id}`, { method: "PUT", body: JSON.stringify(payload) });
      else await api(`/curriculum/courses/${courseId}/modules`, { method: "POST", body: JSON.stringify(payload) });
      closeModal(); onSaved();
    } catch (err) { e.target.disabled = false; showFormError(err.message); }
  });
}

function openLessonForm(l, moduleId, modules, onSaved) {
  l = l || {};
  const mode = l.release_mode || "immediate";
  openModal(l.id ? "تعديل الدرس" : "درس جديد", `
    <div class="field"><label>عنوان الدرس *</label><input id="f-title" maxlength="200" value="${esc(l.title || "")}" /></div>
    <div class="field"><label>الوصف</label><textarea id="f-desc" maxlength="5000">${esc(l.description || "")}</textarea></div>
    <div class="form-grid-2">
      <div class="field"><label>المدة التقديرية (دقيقة)</label><input type="number" min="0" max="1440" id="f-duration" value="${l.duration_minutes ?? ""}" /></div>
      <div class="field"><label>الكلمات المفتاحية</label><input id="f-tags" maxlength="300" value="${esc(l.tags || "")}" placeholder="مثال: متغيرات، أساسيات" /></div>
      <div class="field"><label>حالة النشر</label><select id="f-status">
        <option value="draft" ${l.status !== "published" ? "selected" : ""}>مسودة (مخفي)</option>
        <option value="published" ${l.status === "published" ? "selected" : ""}>منشور</option></select></div>
      <div class="field"><label>طريقة الإتاحة</label><select id="f-mode">
        ${Object.entries(RELEASE_MODE_LABELS).map(([k, v]) => `<option value="${k}" ${mode === k ? "selected" : ""}>${v}</option>`).join("")}</select></div>
      <div class="field lms-when-scheduled"><label>موعد الإتاحة</label><input type="datetime-local" id="f-available" value="${toLocalInput(l.available_at)}" /></div>
      ${l.id ? `<div class="field"><label>الوحدة</label><select id="f-module">${modules.map((m) => `<option value="${m.id}" ${m.id === l.module_id ? "selected" : ""}>${esc(m.title)}</option>`).join("")}</select></div>` : ""}
    </div>
    <label class="check-line lms-when-manual"><input type="checkbox" id="f-unlocked" ${l.manually_unlocked ? "checked" : ""} /> <span>الدرس مفتوح الآن للطلاب</span></label>
    <div class="field-hint">الدرس المنشور يظهر في المنهاج للطلاب المسجلين؛ يبقى مقفلًا حتى تتحقق طريقة الإتاحة. المسودة لا تظهر إطلاقًا.</div>
    <div id="form-error" class="error-text hidden"></div>
    <div class="modal-actions"><button class="btn btn-ghost" id="cancel-btn">إلغاء</button><button class="btn btn-primary" id="save-btn">حفظ الدرس</button></div>`, 600);
  const modeSel = document.getElementById("f-mode");
  const sync = () => {
    document.querySelector(".lms-when-scheduled").classList.toggle("hidden", modeSel.value !== "scheduled");
    document.querySelector(".lms-when-manual").classList.toggle("hidden", modeSel.value !== "manual");
  };
  modeSel.addEventListener("change", sync); sync();
  document.getElementById("cancel-btn").addEventListener("click", closeModal);
  document.getElementById("save-btn").addEventListener("click", async (e) => {
    const payload = {
      title: val("f-title"), description: val("f-desc"), durationMinutes: val("f-duration") === "" ? null : Number(val("f-duration")),
      tags: val("f-tags"), status: val("f-status"), releaseMode: modeSel.value,
      availableAt: fromLocalInput(val("f-available")), manuallyUnlocked: document.getElementById("f-unlocked").checked,
    };
    if (l.id) payload.moduleId = Number(val("f-module"));
    if (!payload.title) return showFormError("عنوان الدرس مطلوب");
    if (payload.releaseMode === "scheduled" && !payload.availableAt) return showFormError("حدد موعد الإتاحة");
    e.target.disabled = true;
    try {
      if (l.id) await api(`/curriculum/lessons/${l.id}`, { method: "PUT", body: JSON.stringify(payload) });
      else await api(`/curriculum/modules/${moduleId}/lessons`, { method: "POST", body: JSON.stringify(payload) });
      closeModal(); onSaved();
    } catch (err) { e.target.disabled = false; showFormError(err.message); }
  });
}

function openAttachmentsModal(lesson, onChanged) {
  const list = lesson.attachments || [];
  openModal(`المرفقات · ${lesson.title}`, `
    <div class="lms-attach-list">
      ${list.length === 0 ? emptyState("لا توجد مرفقات") : list.map((a) => `
        <div class="teacher-roster-row">
          <span>${a.kind === "link" ? "🔗" : "📄"} ${esc(a.title)} <span class="muted small mono">${a.kind === "file" ? fmtBytes(a.sizeBytes) : ""}</span></span>
          <span>
            ${a.kind === "file" ? `<button class="btn btn-sm btn-outline att-dl" data-id="${a.id}" data-name="${esc(a.originalName || a.title)}">تنزيل</button>` : `<a class="btn btn-sm btn-outline" href="${esc(a.url)}" target="_blank" rel="noopener noreferrer">فتح</a>`}
            <button class="icon-btn att-archive" data-id="${a.id}" title="أرشفة" aria-label="أرشفة">🗄</button>
          </span>
        </div>`).join("")}
    </div>
    <div class="section-title">رفع ملف</div>
    <div class="field"><label>الملف (PDF، صور، Word/PowerPoint/Excel، ZIP، نص — حتى 20 ميغابايت)</label><input type="file" id="f-file" accept=".pdf,.png,.jpg,.jpeg,.docx,.pptx,.xlsx,.zip,.txt" /></div>
    <div class="field"><label>عنوان المرفق (اختياري)</label><input id="f-att-title" maxlength="200" /></div>
    <button class="btn btn-primary" id="upload-btn">⬆ رفع</button>
    <div class="section-title">أو إضافة رابط</div>
    <div class="form-grid-2">
      <div class="field"><label>عنوان الرابط</label><input id="f-link-title" maxlength="200" /></div>
      <div class="field"><label>الرابط</label><input id="f-link-url" dir="ltr" placeholder="https://" /></div>
    </div>
    <button class="btn btn-outline" id="link-btn">+ إضافة الرابط</button>
    <div id="form-error" class="error-text hidden"></div>
    <div class="modal-actions"><button class="btn btn-ghost" id="cancel-btn">إغلاق</button></div>`, 600);
  const refresh = async () => { closeModal(); await onChanged(); };
  document.getElementById("cancel-btn").addEventListener("click", closeModal);
  document.querySelectorAll(".att-dl").forEach((b) => b.addEventListener("click", async () => {
    try { await downloadAuthed(`/curriculum/attachments/${b.dataset.id}/download`, b.dataset.name); } catch (e) { showFormError(e.message); }
  }));
  document.querySelectorAll(".att-archive").forEach((b) => b.addEventListener("click", async () => {
    try { await api(`/curriculum/attachments/${b.dataset.id}/archive`, { method: "POST" }); refresh(); } catch (e) { showFormError(e.message); }
  }));
  document.getElementById("upload-btn").addEventListener("click", async (e) => {
    const file = document.getElementById("f-file").files[0];
    if (!file) return showFormError("اختر ملفًا أولًا");
    if (file.size > 20 * 1024 * 1024) return showFormError("حجم الملف يتجاوز 20 ميغابايت");
    e.target.disabled = true; e.target.textContent = "جارٍ الرفع…";
    try {
      const title = val("f-att-title");
      await apiUpload(`/curriculum/lessons/${lesson.id}/attachments?filename=${encodeURIComponent(file.name)}${title ? "&title=" + encodeURIComponent(title) : ""}`, file);
      refresh();
    } catch (err) { e.target.disabled = false; e.target.textContent = "⬆ رفع"; showFormError(err.message); }
  });
  document.getElementById("link-btn").addEventListener("click", async (e) => {
    e.target.disabled = true;
    try {
      await api(`/curriculum/lessons/${lesson.id}/attachment-links`, { method: "POST", body: JSON.stringify({ title: val("f-link-title"), url: val("f-link-url") }) });
      refresh();
    } catch (err) { e.target.disabled = false; showFormError(err.message); }
  });
}

/* ---------- Curriculum import ---------- */
const IMPORT_TEMPLATE_CSV = [
  "module_key,module_title,module_description,lesson_key,lesson_title,lesson_description,duration_minutes,release_mode,available_at,tags,link_title,link_url,video_url",
  "m1,الوحدة الأولى,مقدمة الكورس,l1,مرحبًا بك,نظرة عامة,10,immediate,,مقدمة,,,",
  "m1,الوحدة الأولى,,l2,الدرس الثاني,,20,after_previous,,,مرجع,https://example.com,",
  "m2,الوحدة الثانية,,l1,درس مجدول,,25,scheduled,2030-01-15T18:00:00+03:00,,,,",
].join("\r\n");

function openImportModal(courseId, onDone) {
  let loaded = null; // { format, content }
  openModal("استيراد منهاج كامل", `
    <p class="small">ارفع ملف <b>CSV</b> (سطر لكل درس) أو <b>JSON</b>. تُعرض معاينة كاملة أولًا ولا يُكتب شيء قبل التأكيد.
    المحتوى المستورد يبقى <b>مسودة</b> ومقفلًا (فتح يدوي) ما لم تحدد غير ذلك، وإعادة استيراد الملف نفسه لا تنشئ نسخًا مكررة.</p>
    <div class="actions" style="margin-bottom:12px"><button class="btn btn-sm btn-ghost" id="tpl-btn">⬇ تنزيل نموذج CSV</button></div>
    <div class="field"><label>الملف (حتى 1 ميغابايت)</label><input type="file" id="f-import" accept=".csv,.json,text/csv,application/json" /></div>
    <label class="check-line"><input type="checkbox" id="f-publish" /> <span>نشر الوحدات والدروس الجديدة مباشرة (تبقى خاضعة لقواعد الإتاحة)</span></label>
    <div id="import-report"></div>
    <div id="form-error" class="error-text hidden"></div>
    <div class="modal-actions"><button class="btn btn-ghost" id="cancel-btn">إلغاء</button>
      <button class="btn btn-outline" id="preview-btn" disabled>معاينة</button>
      <button class="btn btn-primary" id="commit-btn" disabled>تأكيد الاستيراد</button></div>`, 680);
  const err = document.getElementById("form-error");
  const reportEl = document.getElementById("import-report");
  const previewBtn = document.getElementById("preview-btn");
  const commitBtn = document.getElementById("commit-btn");
  const publishBox = document.getElementById("f-publish");
  const resetPreview = () => { commitBtn.disabled = true; reportEl.innerHTML = ""; };
  document.getElementById("cancel-btn").addEventListener("click", closeModal);
  document.getElementById("tpl-btn").addEventListener("click", () => {
    const url = URL.createObjectURL(new Blob(["\ufeff" + IMPORT_TEMPLATE_CSV], { type: "text/csv;charset=utf-8" }));
    const a = document.createElement("a"); a.href = url; a.download = "curriculum-template.csv"; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  });
  publishBox.addEventListener("change", resetPreview);
  document.getElementById("f-import").addEventListener("change", (e) => {
    const file = e.target.files[0];
    loaded = null; resetPreview(); err.classList.add("hidden"); previewBtn.disabled = true;
    if (!file) return;
    if (file.size > 1024 * 1024) return showFormError("حجم الملف يتجاوز 1 ميغابايت");
    const format = /\.json$/i.test(file.name) ? "json" : "csv";
    const reader = new FileReader();
    reader.onload = () => { loaded = { format, content: String(reader.result) }; previewBtn.disabled = false; };
    reader.onerror = () => showFormError("تعذّرت قراءة الملف");
    reader.readAsText(file, "utf-8");
  });
  const send = (kind) => api(`/curriculum/courses/${courseId}/import/${kind}`, {
    method: "POST", body: JSON.stringify({ ...loaded, publish: publishBox.checked }),
  });
  function drawReport(r, done) {
    const label = { created: "جديد", updated: "تحديث", skipped: "تجاوز" };
    const tone = { created: "badge-success", updated: "badge-accent", skipped: "badge-muted" };
    reportEl.innerHTML = `
      <div class="fee-banner ${done ? "fee-banner-success" : "fee-banner-warning"}" style="margin:8px 0">
        <div class="fee-banner-msg">${done ? "✓ تم الاستيراد" : "معاينة — لم يُكتب شيء بعد"}</div>
        <div class="fee-banner-total">الوحدات: ${r.modules.created} جديدة · ${r.modules.updated} تحديث · ${r.modules.skipped} تجاوز —
          الدروس: ${r.lessons.created} جديد · ${r.lessons.updated} تحديث · ${r.lessons.skipped} تجاوز — الروابط: ${r.links.created} جديد${r.videos ? ` — الفيديو: ${r.videos.linked} مربوط` : ""}</div>
      </div>
      <div class="lms-import-items">${r.items.map((it) => `
        <div class="teacher-roster-row"><span>${it.type === "module" ? "📁" : "📄"} ${esc(it.title)} <span class="muted small mono">${esc(it.key)}</span></span>
        <span><span class="badge ${tone[it.action]}">${label[it.action]}</span>${it.reason ? ` <span class="muted small">${esc(it.reason)}</span>` : ""}</span></div>`).join("")}</div>`;
  }
  async function guarded(btn, fn) {
    btn.disabled = true; err.classList.add("hidden");
    try { await fn(); } catch (e) { btn.disabled = false; showFormError(e.message); }
  }
  previewBtn.addEventListener("click", () => guarded(previewBtn, async () => {
    try {
      const r = await send("preview");
      drawReport(r, false); commitBtn.disabled = false; previewBtn.disabled = false;
    } catch (e) {
      // The server lists every problem in the file at once; show them all.
      if (!e.body || !e.body.errors) throw e;
      previewBtn.disabled = false;
      reportEl.innerHTML = `<div class="fee-banner fee-banner-danger" style="margin:8px 0"><div class="fee-banner-msg">${esc(e.body.error)}</div>
        <ul class="lms-error-list">${e.body.errors.map((x) => `<li>${esc(x)}</li>`).join("")}</ul></div>`;
    }
  }));
  commitBtn.addEventListener("click", () => guarded(commitBtn, async () => {
    const r = await send("commit");
    drawReport(r, true);
    previewBtn.disabled = true;
    document.getElementById("cancel-btn").textContent = "إغلاق";
    document.getElementById("cancel-btn").addEventListener("click", onDone);
  }));
}

/* ---------- Lesson video ---------- */
const VIDEO_STATUS_LABELS = { pending: "⏳ بانتظار الرفع", uploading: "⬆ قيد الرفع", processing: "⚙ قيد المعالجة", ready: "🎬 جاهز", failed: "⚠ فشل" };
function videoStatusLabel(v) { return VIDEO_STATUS_LABELS[v.status] || v.status; }
const PROVIDER_LABELS = { youtube: "YouTube", vimeo: "Vimeo", bunny: "Bunny Stream" };

// The embed is a sandboxed third-party player; allow only what a video player needs.
function videoEmbedHTML(p) {
  return `<div class="lms-video-frame"><iframe src="${esc(p.url)}" title="مشغل الفيديو" loading="lazy" referrerpolicy="strict-origin-when-cross-origin"
    allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowfullscreen
    sandbox="allow-scripts allow-same-origin allow-presentation allow-popups"></iframe></div>`;
}

async function openVideoModal(lesson, onChanged) {
  const providers = await api("/curriculum/video-providers");
  const bunny = providers.find((p) => p.id === "bunny");
  const v = lesson.video;
  let preview = "";
  if (v && v.status === "ready") {
    try { preview = videoEmbedHTML(await api(`/curriculum/lessons/${lesson.id}/video/playback`)); } catch (e) { preview = `<div class="error-text">${esc(e.message)}</div>`; }
  }
  openModal(`فيديو الدرس · ${lesson.title}`, `
    ${v ? `
      <div class="mini-row">
        <div class="card-header-row" style="margin-bottom:4px"><span class="strong">${esc(PROVIDER_LABELS[v.provider] || v.provider)}</span><span class="badge ${v.status === "ready" ? "badge-success" : v.status === "failed" ? "badge-danger" : "badge-warning"}">${videoStatusLabel(v)}</span></div>
        ${v.error ? `<div class="error-text small">${esc(v.error)}</div>` : ""}
        ${v.attempts > 1 ? `<div class="muted small">عدد المحاولات: ${v.attempts}</div>` : ""}
        ${v.provider !== "bunny" ? '<div class="field-hint">⚠ رابط YouTube/Vimeo غير محمي: من يملك الرابط يستطيع مشاهدته ومشاركته. المنصة تخفيه عن غير المسجلين فقط.</div>' : ""}
        <div class="actions" style="margin-top:8px">
          ${v.provider === "bunny" && v.status !== "ready" ? '<button class="btn btn-sm btn-outline" id="v-refresh">↻ تحديث الحالة</button>' : ""}
          ${v.provider === "bunny" && v.status === "failed" ? '<button class="btn btn-sm btn-primary" id="v-retry">إعادة المحاولة</button>' : ""}
          <button class="btn btn-sm btn-danger" id="v-remove">إزالة الفيديو من الدرس</button>
        </div>
      </div>${preview}` : '<div class="muted small" style="margin-bottom:10px">لا يوجد فيديو لهذا الدرس بعد.</div>'}
    <div class="section-title">ربط فيديو موجود</div>
    <div class="form-grid-2">
      <div class="field"><label>المزود</label><select id="v-provider">
        <option value="youtube">YouTube (غير مدرج)</option><option value="vimeo">Vimeo</option>
        ${bunny.configured ? '<option value="bunny">Bunny Stream (معرّف GUID)</option>' : ""}</select></div>
      <div class="field"><label>الرابط أو المعرّف</label><input id="v-ref" dir="ltr" placeholder="https://youtu.be/…" /></div>
    </div>
    <button class="btn btn-outline" id="v-link">ربط الفيديو</button>
    <div class="section-title">رفع فيديو مباشرة إلى خدمة الفيديو</div>
    ${bunny.configured ? `
      <div class="field"><label>ملف الفيديو</label><input type="file" id="v-file" accept="video/*" /></div>
      <div class="lms-progress hidden" id="v-progress"><div class="lms-progress-bar" id="v-progress-bar"></div><span class="small mono" id="v-progress-text"></span></div>
      <button class="btn btn-primary" id="v-upload">⬆ رفع</button>
      <div class="field-hint">يُرفع الملف من جهازك مباشرة إلى Bunny Stream ولا يمر بخادم المعهد. ${bunny.protected ? "روابط التشغيل موقّعة وتنتهي صلاحيتها." : "⚠ حماية الروابط الموقّعة غير مفعّلة على الخادم."}</div>`
      : '<div class="muted small">الرفع المباشر غير مُعدّ على الخادم (يتطلب Bunny Stream — راجع docs/LMS_SETUP.md). ارفع الفيديو على YouTube كفيديو غير مدرج ثم اربطه أعلاه.</div>'}
    <div id="form-error" class="error-text hidden"></div>
    <div class="modal-actions"><button class="btn btn-ghost" id="cancel-btn">إغلاق</button></div>`, 640);

  const done = async () => { closeModal(); await onChanged(); };
  const guard = (btn, fn) => async () => { btn.disabled = true; try { await fn(); } catch (e) { btn.disabled = false; showFormError(e.message); } };
  document.getElementById("cancel-btn").addEventListener("click", closeModal);
  const byId = (id) => document.getElementById(id);
  if (byId("v-refresh")) byId("v-refresh").addEventListener("click", guard(byId("v-refresh"), async () => { await api(`/curriculum/videos/${v.id}/refresh`, { method: "POST" }); done(); }));
  if (byId("v-remove")) byId("v-remove").addEventListener("click", guard(byId("v-remove"), async () => { await api(`/curriculum/lessons/${lesson.id}/video`, { method: "DELETE" }); done(); }));
  byId("v-link").addEventListener("click", guard(byId("v-link"), async () => {
    await api(`/curriculum/lessons/${lesson.id}/video`, { method: "PUT", body: JSON.stringify({ provider: val("v-provider"), reference: val("v-ref") }) });
    done();
  }));
  async function runUpload(ticket, file, btn) {
    const bar = byId("v-progress-bar"); const text = byId("v-progress-text");
    byId("v-progress").classList.remove("hidden");
    await api(`/curriculum/videos/${ticket.id}/uploading`, { method: "POST" });
    try {
      await tusUpload(ticket, file, (sent) => {
        const pct = Math.floor((sent / file.size) * 100);
        bar.style.width = pct + "%"; text.textContent = pct + "%";
      });
    } catch (e) {
      await api(`/curriculum/videos/${ticket.id}/failed`, { method: "POST", body: JSON.stringify({ reason: e.message }) }).catch(() => {});
      throw e;
    }
    text.textContent = "اكتمل الرفع — جارٍ التحقق من المعالجة…";
    await api(`/curriculum/videos/${ticket.id}/refresh`, { method: "POST" }).catch(() => {});
    done();
  }
  if (byId("v-upload")) byId("v-upload").addEventListener("click", guard(byId("v-upload"), async () => {
    const file = byId("v-file").files[0];
    if (!file) throw new Error("اختر ملف فيديو أولًا");
    if (!/^video\//.test(file.type || "")) throw new Error("الملف المختار ليس فيديو");
    const ticket = await api(`/curriculum/lessons/${lesson.id}/video/upload`, { method: "POST", body: JSON.stringify({}) });
    await runUpload(ticket, file, byId("v-upload"));
  }));
  if (byId("v-retry")) byId("v-retry").addEventListener("click", guard(byId("v-retry"), async () => {
    const file = byId("v-file") && byId("v-file").files[0];
    if (!file) throw new Error("اختر ملف الفيديو من جديد ثم اضغط إعادة المحاولة");
    const ticket = await api(`/curriculum/videos/${v.id}/retry`, { method: "POST" });
    await runUpload(ticket, file, byId("v-retry"));
  }));
}

// Minimal resumable upload (tus 1.0 "creation" + "core"): creates the upload, then sends
// the file in chunks. After a dropped connection it asks the server for the current
// offset (HEAD) and continues from there, up to 5 times with back-off. The upload URL is
// remembered per video so a reload of the page can resume instead of starting over.
async function tusUpload(ticket, file, onProgress) {
  const CHUNK = 8 * 1024 * 1024;
  const base = { "Tus-Resumable": "1.0.0", ...ticket.upload.headers };
  const memoKey = `ims_tus_${ticket.upload.headers.VideoId}`;
  const b64 = (str) => btoa(unescape(encodeURIComponent(str)));
  let location = null;
  try { const memo = JSON.parse(localStorage.getItem(memoKey) || "null"); if (memo && memo.size === file.size && memo.name === file.name) location = memo.location; } catch (e) { /* ignore */ }
  if (!location) {
    const res = await fetch(ticket.upload.endpoint, {
      method: "POST",
      headers: { ...base, "Upload-Length": String(file.size), "Upload-Metadata": `filetype ${b64(file.type)},title ${b64(file.name)}` },
    });
    if (!res.ok) throw new Error(`رفضت خدمة الفيديو بدء الرفع (${res.status})`);
    location = new URL(res.headers.get("Location"), ticket.upload.endpoint).href;
    try { localStorage.setItem(memoKey, JSON.stringify({ location, size: file.size, name: file.name })); } catch (e) { /* ignore */ }
  }
  let offset = 0;
  const head = await fetch(location, { method: "HEAD", headers: base }).catch(() => null);
  if (head && head.ok) offset = Number(head.headers.get("Upload-Offset")) || 0;
  let failures = 0;
  while (offset < file.size) {
    try {
      const res = await fetch(location, {
        method: "PATCH",
        headers: { ...base, "Upload-Offset": String(offset), "Content-Type": "application/offset+octet-stream" },
        body: file.slice(offset, offset + CHUNK),
      });
      if (res.status === 409 || !res.ok) throw new Error(`HTTP ${res.status}`);
      offset = Number(res.headers.get("Upload-Offset"));
      failures = 0;
      onProgress(offset);
    } catch (e) {
      if (++failures > 5) throw new Error("انقطع رفع الفيديو بعد عدة محاولات. تحقق من الاتصال ثم أعد المحاولة.");
      await new Promise((r) => setTimeout(r, 1000 * 2 ** failures));
      const h = await fetch(location, { method: "HEAD", headers: base }).catch(() => null);
      if (h && h.ok) offset = Number(h.headers.get("Upload-Offset")) || offset;
    }
  }
  try { localStorage.removeItem(memoKey); } catch (e) { /* ignore */ }
}

/* ============================== STUDENT: LEARNING ============================== */
function progressBarHTML(percent) {
  return `<div class="lms-progress lms-progress-sm" role="progressbar" aria-valuenow="${percent}" aria-valuemin="0" aria-valuemax="100">
    <div class="lms-progress-bar" style="width:${Number(percent) || 0}%"></div><span class="small mono">${Number(percent) || 0}%</span></div>`;
}
function lockText(lock) {
  if (!lock) return "";
  return esc(lock.reason) + (lock.unlockAt ? " — " + esc(fmtDateTime(lock.unlockAt)) : "");
}

async function renderStudentLearning(main) {
  const [courses, liveStrip] = await Promise.all([api("/learn/courses"), upcomingLiveStripHTML()]);
  main.innerHTML = `
    <div class="section-header"><div><div class="eyebrow">التعلم الإلكتروني</div><h2>دروسي</h2></div></div>
    ${liveStrip}
    ${courses.length === 0 ? emptyState("لا يوجد محتوى إلكتروني متاح لك حاليًا", "يظهر هنا محتوى الكورسات المسجل فيها بعد أن ينشره المعهد.") : `
    <div class="course-grid">${courses.map((c) => `
      <a class="card course-card lms-course-link" href="#/learn/${c.id}">
        ${deliveryBadge(c.delivery_mode)}
        <h3>${esc(c.name)}</h3>
        <div class="muted small">${c.completedLessons} من ${c.totalLessons} درس مكتمل</div>
        ${progressBarHTML(c.percent)}
      </a>`).join("")}</div>`}`;
}

async function renderStudentCourse(main, courseId) {
  const c = await api(`/learn/courses/${courseId}`);
  main.innerHTML = `
    <a href="#/learn" class="back-link">→ دروسي</a>
    <div class="section-header"><div><div class="eyebrow">${deliveryBadge(c.delivery_mode)}</div><h2>${esc(c.name)}</h2>
      ${c.description ? `<div class="muted small">${esc(c.description)}</div>` : ""}</div></div>
    <div class="card" style="margin-bottom:16px"><div class="card-header-row"><span class="strong">تقدمك في الكورس</span><span class="muted small">${c.completedLessons} / ${c.totalLessons}</span></div>${progressBarHTML(c.percent)}</div>
    ${c.modules.length === 0 ? emptyState("لا توجد دروس منشورة بعد") : c.modules.map((m, mi) => `
      <div class="card lms-module">
        <h3>${String(mi + 1).padStart(2, "0")} · ${esc(m.title)} ${m.locked ? '<span class="badge badge-muted fee-type-badge">🔒 مقفلة</span>' : ""}</h3>
        ${m.description ? `<div class="muted small">${esc(m.description)}</div>` : ""}
        ${m.locked ? `<div class="muted small lms-lock-note">${lockText(m.lock)}</div>` : ""}
        <div class="lms-lessons">${m.lessons.map((l) => l.state === "open" ? `
          <a class="lms-lesson lms-lesson-link" href="#/lesson/${l.id}">
            <span class="lms-state">${l.completed ? "✅" : "▶"}</span>
            <div class="lms-lesson-main"><div class="strong">${esc(l.title)}</div>
              <div class="muted small">${l.completed ? "مكتمل" : "متاح"}${l.durationMinutes ? " · " + l.durationMinutes + " دقيقة" : ""}</div></div>
          </a>` : `
          <div class="lms-lesson is-locked" aria-disabled="true">
            <span class="lms-state">🔒</span>
            <div class="lms-lesson-main"><div class="strong">${esc(l.title)}</div><div class="muted small">${lockText(l.lock)}</div></div>
          </div>`).join("")}${(m.quizzes || []).map(quizRowHTML).join("")}</div>
      </div>`).join("")}
    ${c.quizzes && c.quizzes.length ? `<div class="card lms-module"><h3>اختبارات الكورس</h3><div class="lms-lessons">${c.quizzes.map(quizRowHTML).join("")}</div></div>` : ""}`;
}

async function renderStudentLesson(main, lessonId) {
  let l;
  try {
    l = await api(`/learn/lessons/${lessonId}`);
  } catch (e) {
    if (e.isAuth) throw e;
    const lock = e.body && e.body.lock;
    main.innerHTML = `<a href="#/learn" class="back-link">→ دروسي</a>
      ${emptyState(lock ? "🔒 هذا الدرس مقفل حاليًا" : "الدرس غير متاح", lock ? (lock.reason + (lock.unlockAt ? " — " + fmtDateTime(lock.unlockAt) : "")) : e.message)}`;
    return;
  }
  const navBtn = (x, label) => x ? (x.state === "open"
    ? `<a class="btn btn-outline btn-sm" href="#/lesson/${x.id}">${label}: ${esc(x.title)}</a>`
    : `<span class="btn btn-ghost btn-sm" aria-disabled="true">🔒 ${label}: ${esc(x.title)}</span>`) : "";
  let videoHtml = "";
  if (l.video && l.video.status === "ready") videoHtml = videoEmbedHTML(l.video);
  else if (l.video) videoHtml = '<div class="lms-video-frame lms-video-pending"><span>الفيديو قيد التجهيز — عُد لاحقًا</span></div>';
  main.innerHTML = `
    <a href="#/learn/${l.course.id}" class="back-link">→ ${esc(l.course.name)}</a>
    <div class="eyebrow">${esc(l.module.title)}</div>
    <h2 class="lms-lesson-title">${esc(l.title)} ${l.completed ? '<span class="badge badge-success fee-type-badge">✓ مكتمل</span>' : ""}</h2>
    ${videoHtml}
    ${l.video && l.video.status === "ready" ? '<div class="field-hint" id="video-hint">إذا لم يعمل الفيديو، حدّث الصفحة — روابط التشغيل المحمية تنتهي صلاحيتها بعد مدة قصيرة.</div>' : ""}
    ${l.description ? `<div class="card lms-lesson-desc">${esc(l.description).replace(/\n/g, "<br>")}</div>` : ""}
    ${l.attachments.length ? `<div class="card"><h3>المرفقات</h3><div class="lms-attach-list">${l.attachments.map((a) => `
      <div class="teacher-roster-row"><span>${a.kind === "link" ? "🔗" : "📄"} ${esc(a.title)} ${a.kind === "file" ? `<span class="muted small mono">${fmtBytes(a.sizeBytes)}</span>` : ""}</span>
      ${a.kind === "file" ? `<button class="btn btn-sm btn-outline att-dl" data-id="${a.id}" data-name="${esc(a.originalName || a.title)}">تنزيل</button>`
        : `<a class="btn btn-sm btn-outline" href="${esc(a.url)}" target="_blank" rel="noopener noreferrer">فتح</a>`}</div>`).join("")}</div></div>` : ""}
    <div class="lms-lesson-actions">
      ${l.completed ? '<span class="badge badge-success">✓ أكملت هذا الدرس</span>' : '<button class="btn btn-primary" id="complete-btn">✓ أنهيت هذا الدرس</button>'}
    </div>
    <div class="lms-lesson-nav">${navBtn(l.previous, "السابق")}${navBtn(l.next, "التالي")}</div>
    <div id="lesson-extra"></div>`;
  main.querySelectorAll(".att-dl").forEach((b) => b.addEventListener("click", async () => {
    try { await downloadAuthed(`/learn/attachments/${b.dataset.id}/download`, b.dataset.name); } catch (e) { alert(e.message); }
  }));
  renderDiscussion(document.getElementById("lesson-extra"), { lessonId: l.id, manager: false });
  const done = document.getElementById("complete-btn");
  if (done) done.addEventListener("click", async () => {
    done.disabled = true;
    try { await api(`/learn/lessons/${l.id}/complete`, { method: "POST" }); renderStudentLesson(main, l.id); }
    catch (e) { done.disabled = false; alert(e.message); }
  });
}

/* ---------- Progress reports (admin/staff/teacher) ---------- */
async function renderCourseProgress(main, courseId) {
  const r = await api(`/curriculum/courses/${courseId}/progress`);
  const isTeacher = CURRENT_USER.role === "teacher";
  main.innerHTML = `
    <a href="#/curriculum/${courseId}" class="back-link">→ محرر المنهاج</a>
    <div class="section-header"><div><div class="eyebrow">تقدم الطلاب${isTeacher ? " · طلاب فصولك" : ""}</div><h2>${esc(r.course.name)}</h2></div></div>
    <div class="stat-grid">
      ${statCard("الطلاب النشطون", r.summary.students)}
      ${statCard("متوسط التقدم", r.summary.averagePercent + "%", "", "accent")}
      ${statCard("أكملوا الكورس", r.summary.completedCourse, "", "success")}
      ${statCard("الدروس المنشورة", r.summary.totalLessons)}
    </div>
    <div class="card no-pad"><table class="table"><thead><tr><th>الطالب</th><th>الفصل</th><th>التقدم</th><th>الدروس</th><th>الوحدات</th><th>آخر نشاط</th></tr></thead>
      <tbody>${r.students.length === 0 ? `<tr><td colspan="6">${emptyState("لا يوجد طلاب")}</td></tr>` : r.students.map((s) => `
        <tr>
          <td class="strong">${esc(s.name)} ${s.courseCompleted ? '<span class="badge badge-success fee-type-badge">أكمل</span>' : ""}${s.withdrawn ? '<span class="badge badge-danger fee-type-badge">منسحب</span>' : ""}</td>
          <td class="muted small">${esc(s.classNames || "")}</td>
          <td style="min-width:140px">${progressBarHTML(s.percent)}</td>
          <td class="mono">${s.completedLessons}/${s.totalLessons}</td>
          <td class="mono">${s.completedModules}/${s.totalModules}</td>
          <td class="muted small">${s.lastActivityAt ? esc(fmtDateTime(s.lastActivityAt)) : "—"}</td>
        </tr>`).join("")}</tbody></table></div>
    <div class="card" style="margin-top:16px"><h3>إكمال كل درس</h3>
      ${r.lessons.length === 0 ? emptyState("لا توجد دروس منشورة") : `<div class="lms-attach-list">${r.lessons.map((l) => `
        <div class="teacher-roster-row"><span>${esc(l.title)} <span class="muted small">${esc(l.moduleTitle)}</span></span>
        <span class="small lms-nowrap">بدأه ${l.started} · أكمله ${l.completed}</span></div>`).join("")}</div>`}
    </div>`;
}

async function loadStudentOnlineProgress(studentId) {
  const slot = document.getElementById("online-progress-slot");
  if (!slot) return;
  try {
    const rows = await api(`/curriculum/students/${studentId}/progress`);
    if (!rows.length) return;
    slot.innerHTML = `<div class="card" style="margin-top:20px"><h3>التقدم في المحتوى الإلكتروني</h3>${rows.map((c) => `
      <div class="mini-row"><div class="card-header-row" style="margin-bottom:4px"><span class="strong">${esc(c.name)} ${deliveryBadge(c.delivery_mode)}</span>
      <span class="muted small">${c.completedLessons}/${c.totalLessons} درس${c.lastActivityAt ? " · آخر نشاط " + esc(fmtDateTime(c.lastActivityAt)) : ""}</span></div>
      ${progressBarHTML(c.percent)}</div>`).join("")}</div>`;
  } catch (e) { /* the profile itself is unaffected */ }
}

/* ============================== QUIZZES: AUTHORING & GRADING ============================== */
const QUESTION_TYPE_LABELS = { mcq: "اختيار من متعدد", true_false: "صح أو خطأ", text: "إجابة نصية (تصحيح يدوي)" };
const ATTEMPT_STATUS_LABELS = { in_progress: "جارية", submitted: "بانتظار التصحيح", graded: "مصحّحة" };

function openQuizForm(q, courseId, moduleId, modules, onSaved) {
  q = q || {};
  const mod = q.id ? q.module_id : moduleId;
  openModal(q.id ? "إعدادات الاختبار" : "اختبار جديد", `
    <div class="field"><label>عنوان الاختبار *</label><input id="f-title" maxlength="200" value="${esc(q.title || "")}" /></div>
    <div class="field"><label>التعليمات</label><textarea id="f-desc" maxlength="5000">${esc(q.description || "")}</textarea></div>
    <div class="form-grid-2">
      <div class="field"><label>الوحدة</label><select id="f-module"><option value="">اختبار عام للكورس</option>
        ${modules.map((m) => `<option value="${m.id}" ${mod === m.id ? "selected" : ""}>${esc(m.title)}</option>`).join("")}</select></div>
      <div class="field"><label>نسبة النجاح %</label><input type="number" min="0" max="100" id="f-pass" value="${q.pass_percent ?? 50}" /></div>
      <div class="field"><label>عدد المحاولات (0 = غير محدود)</label><input type="number" min="0" max="50" id="f-attempts" value="${q.max_attempts ?? 1}" /></div>
      <div class="field"><label>المدة بالدقائق (فارغ = بلا حد)</label><input type="number" min="1" max="600" id="f-time" value="${q.time_limit_minutes ?? ""}" /></div>
      <div class="field"><label>عرض الإجابات الصحيحة</label><select id="f-show">
        <option value="after_submit" ${q.show_answers !== "never" ? "selected" : ""}>بعد تسليم المحاولة</option>
        <option value="never" ${q.show_answers === "never" ? "selected" : ""}>لا تُعرض أبدًا</option></select></div>
      <div class="field"><label>حالة النشر</label><select id="f-status">
        <option value="draft" ${q.status !== "published" ? "selected" : ""}>مسودة</option>
        <option value="published" ${q.status === "published" ? "selected" : ""}>منشور</option></select></div>
    </div>
    <label class="check-line"><input type="checkbox" id="f-required" ${q.required === 0 ? "" : "checked"} /> <span>اجتيازه شرط لإكمال الكورس</span></label>
    <div id="form-error" class="error-text hidden"></div>
    <div class="modal-actions"><button class="btn btn-ghost" id="cancel-btn">إلغاء</button><button class="btn btn-primary" id="save-btn">حفظ</button></div>`, 600);
  document.getElementById("cancel-btn").addEventListener("click", closeModal);
  document.getElementById("save-btn").addEventListener("click", async (e) => {
    const payload = {
      title: val("f-title"), description: val("f-desc"), moduleId: val("f-module") ? Number(val("f-module")) : null,
      passPercent: Number(val("f-pass")), maxAttempts: Number(val("f-attempts")), timeLimitMinutes: val("f-time") === "" ? null : Number(val("f-time")),
      showAnswers: val("f-show"), status: val("f-status"), required: document.getElementById("f-required").checked,
    };
    if (!payload.title) return showFormError("عنوان الاختبار مطلوب");
    e.target.disabled = true;
    try {
      if (q.id) { await api(`/quizzes/${q.id}`, { method: "PUT", body: JSON.stringify(payload) }); closeModal(); onSaved(q.id); }
      else { const r = await api("/quizzes", { method: "POST", body: JSON.stringify({ ...payload, courseId }) }); closeModal(); onSaved(r.id); }
    } catch (err) { e.target.disabled = false; showFormError(err.message); }
  });
}

function openQuestionForm(quizId, qq, onSaved) {
  qq = qq || { type: "mcq", options: ["", ""], points: 1 };
  openModal(qq.id ? "تعديل السؤال" : "سؤال جديد", `
    <div class="form-grid-2">
      <div class="field"><label>نوع السؤال</label><select id="f-type" ${qq.id ? "disabled" : ""}>
        ${Object.entries(QUESTION_TYPE_LABELS).map(([k, v]) => `<option value="${k}" ${qq.type === k ? "selected" : ""}>${v}</option>`).join("")}</select></div>
      <div class="field"><label>الدرجة</label><input type="number" min="0.5" max="100" step="0.5" id="f-points" value="${qq.points}" /></div>
    </div>
    <div class="field"><label>نص السؤال *</label><textarea id="f-prompt" maxlength="2000">${esc(qq.prompt || "")}</textarea></div>
    <div id="q-type-fields"></div>
    <div id="form-error" class="error-text hidden"></div>
    <div class="modal-actions"><button class="btn btn-ghost" id="cancel-btn">إلغاء</button><button class="btn btn-primary" id="save-btn">حفظ السؤال</button></div>`, 600);
  let options = (qq.options && qq.options.length ? qq.options : ["", ""]).slice();
  let correct = qq.correct;
  const typeSel = document.getElementById("f-type");
  function drawFields() {
    const box = document.getElementById("q-type-fields");
    const t = typeSel.value;
    if (t === "mcq") {
      box.innerHTML = `<div class="field"><label>الخيارات (حدد الإجابة الصحيحة)</label>${options.map((o, i) => `
        <div class="lms-option-row"><input type="radio" name="f-correct" value="${i}" ${correct === i ? "checked" : ""} aria-label="الإجابة الصحيحة" />
        <input class="opt-text" data-i="${i}" maxlength="500" value="${esc(o)}" placeholder="الخيار ${i + 1}" />
        ${options.length > 2 ? `<button class="icon-btn opt-del" data-i="${i}" aria-label="حذف الخيار">✕</button>` : ""}</div>`).join("")}
        ${options.length < 8 ? '<button class="btn btn-sm btn-ghost" id="opt-add">+ خيار</button>' : ""}</div>`;
      box.querySelectorAll(".opt-text").forEach((inp) => inp.addEventListener("input", () => { options[inp.dataset.i] = inp.value; }));
      box.querySelectorAll("input[name=f-correct]").forEach((r) => r.addEventListener("change", () => { correct = Number(r.value); }));
      box.querySelectorAll(".opt-del").forEach((b) => b.addEventListener("click", () => { options.splice(Number(b.dataset.i), 1); if (correct === Number(b.dataset.i)) correct = undefined; else if (correct > Number(b.dataset.i)) correct--; drawFields(); }));
      const add = document.getElementById("opt-add");
      if (add) add.addEventListener("click", () => { options.push(""); drawFields(); });
    } else if (t === "true_false") {
      box.innerHTML = `<div class="field"><label>الإجابة الصحيحة</label><div class="lms-tf">
        <label class="check-line"><input type="radio" name="f-tf" value="true" ${correct === true ? "checked" : ""} /> <span>صح</span></label>
        <label class="check-line"><input type="radio" name="f-tf" value="false" ${correct === false ? "checked" : ""} /> <span>خطأ</span></label></div></div>`;
      box.querySelectorAll("input[name=f-tf]").forEach((r) => r.addEventListener("change", () => { correct = r.value === "true"; }));
    } else {
      box.innerHTML = '<div class="field-hint">يكتب الطالب إجابة نصية، ويصححها المعلم يدويًا من قائمة المحاولات.</div>';
    }
  }
  typeSel.addEventListener("change", () => { correct = undefined; drawFields(); });
  drawFields();
  document.getElementById("cancel-btn").addEventListener("click", closeModal);
  document.getElementById("save-btn").addEventListener("click", async (e) => {
    const payload = { type: typeSel.value, prompt: val("f-prompt"), points: Number(val("f-points")) };
    if (payload.type === "mcq") { payload.options = options.map((o) => o.trim()); payload.correct = correct; }
    if (payload.type === "true_false") payload.correct = correct;
    e.target.disabled = true;
    try {
      if (qq.id) await api(`/quizzes/questions/${qq.id}`, { method: "PUT", body: JSON.stringify(payload) });
      else await api(`/quizzes/${quizId}/questions`, { method: "POST", body: JSON.stringify(payload) });
      closeModal(); onSaved();
    } catch (err) { e.target.disabled = false; showFormError(err.message); }
  });
}

async function renderQuizEditor(main, quizId) {
  const [q, attempts] = await Promise.all([api(`/quizzes/${quizId}`), api(`/quizzes/${quizId}/attempts`)]);
  const course = await api(`/curriculum/courses/${q.course_id}`);
  const modules = course.modules.filter((m) => !m.archived_at);
  const active = q.questions.filter((x) => !x.archivedAt);
  const maxScore = active.reduce((s, x) => s + x.points, 0);
  const answerText = (x) => x.type === "mcq" ? (x.options[x.correct] ?? "—") : x.type === "true_false" ? (x.correct ? "صح" : "خطأ") : "تصحيح يدوي";
  main.innerHTML = `
    <a href="#/curriculum/${q.course_id}" class="back-link">→ ${esc(course.name)}</a>
    <div class="section-header">
      <div><div class="eyebrow">اختبار ${q.module_id ? "· " + esc((modules.find((m) => m.id === q.module_id) || {}).title || "") : "عام"}</div>
        <h2>${esc(q.title)} ${contentStatusBadge(q.status)}${q.archived_at ? '<span class="badge badge-danger fee-type-badge">مؤرشف</span>' : ""}</h2>
        <div class="muted small">النجاح ${q.pass_percent}% · ${q.max_attempts ? q.max_attempts + " محاولة" : "محاولات غير محدودة"}${q.time_limit_minutes ? " · " + q.time_limit_minutes + " دقيقة" : " · بلا حد زمني"} · ${active.length} سؤال (${maxScore} درجة)${q.required ? " · شرط لإكمال الكورس" : ""}</div></div>
      <div class="actions">
        <button class="btn btn-outline" id="quiz-settings">⚙ الإعدادات</button>
        ${q.archived_at ? '<button class="btn btn-outline" id="quiz-restore">استعادة</button>' : '<button class="btn btn-ghost" id="quiz-archive">🗄 أرشفة</button>'}
        <button class="btn btn-primary" id="add-question">+ سؤال</button>
      </div>
    </div>
    ${q.hasAttempts ? '<div class="field-hint" style="margin-bottom:10px">لهذا الاختبار محاولات: الأسئلة التي ظهرت في محاولات لا تُعدّل (أرشفها وأضف بديلًا) حتى لا تتغير نتائج سابقة.</div>' : ""}
    <div class="card">
      <h3>الأسئلة</h3>
      ${q.questions.length === 0 ? emptyState("لا توجد أسئلة بعد") : `<div class="lms-lessons">${q.questions.map((x, i) => `
        <div class="lms-lesson ${x.archivedAt ? "is-archived" : ""}">
          <span class="lms-pos mono">${x.archivedAt ? "—" : String(i + 1).padStart(2, "0")}</span>
          <div class="lms-lesson-main"><div class="strong">${esc(x.prompt)}</div>
            <div class="muted small">${QUESTION_TYPE_LABELS[x.type]} · ${x.points} درجة · الإجابة: ${esc(answerText(x))}${x.locked ? " · 🔒 مستخدم في محاولات" : ""}</div></div>
          <div class="lms-row-actions">${x.archivedAt ? `<button class="btn btn-sm btn-outline q-restore" data-id="${x.id}">استعادة</button>` : `
            ${x.locked ? "" : `<button class="icon-btn q-edit" data-id="${x.id}" aria-label="تعديل">✎</button>`}
            <button class="icon-btn q-archive" data-id="${x.id}" aria-label="أرشفة">🗄</button>`}</div>
        </div>`).join("")}</div>`}
    </div>
    <div class="card" style="margin-top:16px">
      <h3>المحاولات (${attempts.length})</h3>
      ${attempts.length === 0 ? emptyState("لا توجد محاولات بعد") : `<div class="lms-lessons">${attempts.map((a) => `
        <div class="lms-lesson">
          <div class="lms-lesson-main"><div class="strong">${esc(a.studentName)} <span class="muted small">محاولة ${a.attemptNo}</span>
            <span class="badge ${a.status === "submitted" ? "badge-warning" : a.status === "graded" ? (a.passed ? "badge-success" : "badge-danger") : "badge-muted"} fee-type-badge">${a.status === "graded" ? (a.passed ? "ناجح" : "راسب") : ATTEMPT_STATUS_LABELS[a.status]}</span></div>
            <div class="muted small">${a.submittedAt ? esc(fmtDateTime(a.submittedAt)) : "لم تُسلّم بعد"}${a.status === "graded" ? ` · ${a.score}/${a.maxScore} (${a.percent}%)` : ""}</div></div>
          ${a.status !== "in_progress" ? `<button class="btn btn-sm btn-outline att-open" data-id="${a.id}">${a.status === "submitted" ? "تصحيح" : "عرض / إعادة تصحيح"}</button>` : ""}
        </div>`).join("")}</div>`}
    </div>`;
  const redraw = () => renderQuizEditor(main, quizId);
  const guard = (fn) => async () => { try { await fn(); } catch (e) { alert(e.message); } };
  document.getElementById("quiz-settings").addEventListener("click", () => openQuizForm(q, q.course_id, q.module_id, modules, redraw));
  document.getElementById("add-question").addEventListener("click", () => openQuestionForm(q.id, null, redraw));
  const arch = document.getElementById("quiz-archive");
  if (arch) arch.addEventListener("click", () => confirmDialog("أرشفة هذا الاختبار؟", "يختفي عن الطلاب مع الاحتفاظ بكل المحاولات والنتائج. الوحدات التي تشترط اجتيازه ستُفتح.", async () => { await api(`/quizzes/${q.id}/archive`, { method: "POST" }); redraw(); }, { confirmLabel: "أرشفة" }));
  const rest = document.getElementById("quiz-restore");
  if (rest) rest.addEventListener("click", guard(async () => { await api(`/quizzes/${q.id}/restore`, { method: "POST" }); redraw(); }));
  main.querySelectorAll(".q-edit").forEach((b) => b.addEventListener("click", () => openQuestionForm(q.id, q.questions.find((x) => x.id == b.dataset.id), redraw)));
  main.querySelectorAll(".q-archive").forEach((b) => b.addEventListener("click", guard(async () => { await api(`/quizzes/questions/${b.dataset.id}/archive`, { method: "POST" }); redraw(); })));
  main.querySelectorAll(".q-restore").forEach((b) => b.addEventListener("click", guard(async () => { await api(`/quizzes/questions/${b.dataset.id}/restore`, { method: "POST" }); redraw(); })));
  main.querySelectorAll(".att-open").forEach((b) => b.addEventListener("click", () => openGradingModal(b.dataset.id, redraw)));
}

function answerLabel(x, value) {
  if (value === null || value === undefined) return "— لم يُجب —";
  if (x.type === "mcq") return x.options[value] ?? "—";
  if (x.type === "true_false") return value ? "صح" : "خطأ";
  return value;
}

async function openGradingModal(attemptId, onSaved) {
  const a = await api(`/quizzes/attempts/${attemptId}`);
  openModal(`${a.studentName} · محاولة ${a.attempt_no}`, `
    <div class="muted small" style="margin-bottom:10px">${a.status === "graded" ? `النتيجة: ${a.score}/${a.max_score} (${a.percent}%) — ${a.passed ? "ناجح" : "راسب"}` : "بانتظار تصحيح الأسئلة النصية"} · نسبة النجاح ${a.quiz.passPercent}%</div>
    ${a.questions.map((x, i) => `
      <div class="mini-row">
        <div class="strong">${i + 1}. ${esc(x.prompt)} <span class="muted small">(${x.points} درجة)</span></div>
        <div class="lms-answer ${x.type === "text" ? "" : x.isCorrect ? "is-right" : "is-wrong"}">${esc(answerLabel(x, x.answer)).replace(/\n/g, "<br>")}</div>
        ${x.type === "text" ? `
          <div class="form-grid-2">
            <div class="field"><label>الدرجة (من ${x.points})</label><input type="number" min="0" max="${x.points}" step="0.5" class="g-points" data-q="${x.id}" value="${x.pointsAwarded ?? ""}" /></div>
            <div class="field"><label>ملاحظة للطالب</label><input class="g-feedback" data-q="${x.id}" maxlength="2000" value="${esc(x.feedback || "")}" /></div>
          </div>` : `<div class="muted small">${x.isCorrect ? "✓ صحيحة" : "✗ خاطئة — الصحيح: " + esc(answerLabel(x, x.correct))}</div>`}
      </div>`).join("")}
    <div id="form-error" class="error-text hidden"></div>
    <div class="modal-actions"><button class="btn btn-ghost" id="cancel-btn">إغلاق</button>
      ${a.questions.some((x) => x.type === "text") ? '<button class="btn btn-primary" id="save-grades">حفظ التصحيح</button>' : ""}</div>`, 680);
  document.getElementById("cancel-btn").addEventListener("click", closeModal);
  const save = document.getElementById("save-grades");
  if (save) save.addEventListener("click", async () => {
    const grades = {};
    let missing = false;
    document.querySelectorAll(".g-points").forEach((inp) => {
      if (inp.value === "") { missing = true; return; }
      grades[inp.dataset.q] = { points: Number(inp.value), feedback: document.querySelector(`.g-feedback[data-q="${inp.dataset.q}"]`).value };
    });
    if (missing) return showFormError("أدخل درجة لكل سؤال نصي");
    save.disabled = true;
    try { await api(`/quizzes/attempts/${attemptId}/grade`, { method: "POST", body: JSON.stringify({ grades }) }); closeModal(); onSaved(); }
    catch (e) { save.disabled = false; showFormError(e.message); }
  });
}

/* ============================== QUIZZES: STUDENT ============================== */
function quizRowHTML(q) {
  const state = q.passed ? "✅" : q.locked ? "🔒" : "📝";
  const sub = q.locked ? "مقفل مع الوحدة"
    : q.passed ? `ناجح${q.bestPercent !== null ? " · " + q.bestPercent + "%" : ""}`
      : q.awaitingGrading ? "بانتظار التصحيح"
        : q.attemptsLeft === 0 ? "انتهت المحاولات"
          : `النجاح ${q.passPercent}% · ${q.attemptsLeft === null ? "محاولات غير محدودة" : "متبقي " + q.attemptsLeft + " محاولة"}${q.bestPercent !== null ? " · أفضل نتيجة " + q.bestPercent + "%" : ""}`;
  const inner = `<span class="lms-state">${state}</span><div class="lms-lesson-main"><div class="strong">${esc(q.title)}</div><div class="muted small">${sub}</div></div>`;
  return q.locked ? `<div class="lms-lesson is-locked">${inner}</div>` : `<a class="lms-lesson lms-lesson-link" href="#/take/${q.id}">${inner}</a>`;
}

async function renderStudentQuiz(main, quizId) {
  let q;
  try { q = await api(`/learn/quizzes/${quizId}`); }
  catch (e) {
    if (e.isAuth) throw e;
    main.innerHTML = `<a href="#/learn" class="back-link">→ دروسي</a>${emptyState(e.body && e.body.lock ? "🔒 هذا الاختبار مقفل حاليًا" : "الاختبار غير متاح", (e.body && e.body.lock && e.body.lock.reason) || e.message)}`;
    return;
  }
  if (q.inProgressAttemptId) return renderAttempt(main, q, await api(`/learn/attempts/${q.inProgressAttemptId}`));
  const canStart = !q.passed && (q.attemptsLeft === null || q.attemptsLeft > 0) && q.questionCount > 0;
  main.innerHTML = `
    <a href="#/learn/${q.courseId}" class="back-link">→ العودة إلى الكورس</a>
    <div class="eyebrow">اختبار</div><h2>${esc(q.title)}</h2>
    ${q.description ? `<div class="card lms-lesson-desc">${esc(q.description).replace(/\n/g, "<br>")}</div>` : ""}
    <div class="stat-grid">
      ${statCard("عدد الأسئلة", q.questionCount)}
      ${statCard("نسبة النجاح", q.passPercent + "%")}
      ${statCard("المدة", q.timeLimitMinutes ? q.timeLimitMinutes + " دقيقة" : "بلا حد")}
      ${statCard("المحاولات المتبقية", q.attemptsLeft === null ? "∞" : q.attemptsLeft)}
    </div>
    ${q.passed ? '<div class="fee-banner fee-banner-success"><div class="fee-banner-msg">✅ اجتزت هذا الاختبار</div></div>' : ""}
    ${q.awaitingGrading ? '<div class="fee-banner fee-banner-warning"><div class="fee-banner-msg">محاولتك بانتظار تصحيح المعلم</div></div>' : ""}
    ${canStart ? `<div class="lms-lesson-actions"><button class="btn btn-primary" id="start-btn">${q.attemptsUsed ? "بدء محاولة جديدة" : "ابدأ الاختبار"}</button>
      ${q.timeLimitMinutes ? `<div class="field-hint">يبدأ العدّ التنازلي فور البدء، ويُسلَّم الاختبار تلقائيًا عند انتهاء الوقت.</div>` : ""}</div>` : ""}
    ${q.attempts.length ? `<div class="card"><h3>محاولاتك</h3><div class="lms-lessons">${q.attempts.map((a) => `
      <div class="lms-lesson"><div class="lms-lesson-main"><div class="strong">محاولة ${a.attemptNo}</div>
        <div class="muted small">${a.status === "graded" ? `${a.percent}% — ${a.passed ? "ناجح" : "راسب"}` : ATTEMPT_STATUS_LABELS[a.status]}${a.submittedAt ? " · " + esc(fmtDateTime(a.submittedAt)) : ""}</div></div>
        ${a.status !== "in_progress" ? `<button class="btn btn-sm btn-outline view-attempt" data-id="${a.id}">عرض</button>` : ""}</div>`).join("")}</div></div>` : ""}`;
  const start = document.getElementById("start-btn");
  if (start) start.addEventListener("click", async () => {
    start.disabled = true;
    try { const r = await api(`/learn/quizzes/${q.id}/start`, { method: "POST" }); renderAttempt(main, q, r.attempt); }
    catch (e) { start.disabled = false; alert(e.message); }
  });
  main.querySelectorAll(".view-attempt").forEach((b) => b.addEventListener("click", async () => {
    renderAttemptResult(main, q, await api(`/learn/attempts/${b.dataset.id}`));
  }));
}

function renderAttempt(main, quiz, attempt) {
  if (attempt.status !== "in_progress") return renderAttemptResult(main, quiz, attempt);
  const answers = {};
  attempt.questions.forEach((x) => { answers[x.id] = x.answer; });
  // Countdown follows the SERVER's clock: the offset between server and device is
  // measured once, so a wrong phone clock cannot extend (or cut) the time.
  const skew = Date.parse(attempt.serverNow) - Date.now();
  const deadline = attempt.deadlineAt ? Date.parse(attempt.deadlineAt) : null;
  main.innerHTML = `
    <div class="lms-quiz-head">
      <div><div class="eyebrow">محاولة ${attempt.attemptNo}</div><h2>${esc(quiz.title)}</h2></div>
      ${deadline ? '<div class="lms-timer mono" id="timer" aria-live="polite"></div>' : ""}
    </div>
    <div id="save-state" class="muted small" aria-live="polite"></div>
    <form id="quiz-form">${attempt.questions.map((x, i) => `
      <fieldset class="card lms-question">
        <legend class="strong">${i + 1}. ${esc(x.prompt)} <span class="muted small">(${x.points} درجة)</span></legend>
        ${x.type === "text" ? `<textarea class="ans-text" data-q="${x.id}" maxlength="5000" rows="4">${esc(x.answer || "")}</textarea>` :
          x.options.map((o, oi) => {
            const value = x.type === "true_false" ? (oi === 0) : oi;
            const checked = x.answer === value;
            return `<label class="lms-choice"><input type="radio" name="q${x.id}" data-q="${x.id}" data-type="${x.type}" value="${x.type === "true_false" ? String(value) : oi}" ${checked ? "checked" : ""} /> <span>${esc(o)}</span></label>`;
          }).join("")}
      </fieldset>`).join("")}
      <button type="submit" class="btn btn-primary" id="submit-btn">تسليم الاختبار</button>
    </form>`;
  const saveState = document.getElementById("save-state");
  let pending = {}; let timer = null; let closed = false;
  async function flush() {
    timer = null;
    const body = pending; pending = {};
    if (!Object.keys(body).length) return;
    try { await api(`/learn/attempts/${attempt.id}/answers`, { method: "PUT", body: JSON.stringify({ answers: body }) }); saveState.textContent = "✓ تم حفظ إجاباتك"; }
    catch (e) { Object.assign(pending, body, pending); saveState.textContent = "⚠ تعذّر الحفظ — سيُعاد المحاولة تلقائيًا"; }
  }
  const queue = (qid, value) => { answers[qid] = value; pending[qid] = value; saveState.textContent = "جارٍ الحفظ…"; clearTimeout(timer); timer = setTimeout(flush, 700); };
  main.querySelectorAll("input[type=radio]").forEach((r) => r.addEventListener("change", () => {
    queue(r.dataset.q, r.dataset.type === "true_false" ? r.value === "true" : Number(r.value));
  }));
  main.querySelectorAll(".ans-text").forEach((t) => t.addEventListener("input", () => queue(t.dataset.q, t.value)));
  async function submit(auto) {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    document.getElementById("submit-btn").disabled = true;
    try {
      const r = await api(`/learn/attempts/${attempt.id}/submit`, { method: "POST", body: JSON.stringify({ answers }) });
      clearInterval(tick);
      renderAttemptResult(main, quiz, r.attempt, auto);
    } catch (e) { closed = false; document.getElementById("submit-btn").disabled = false; alert(e.message); }
  }
  document.getElementById("quiz-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const unanswered = attempt.questions.filter((x) => answers[x.id] === null || answers[x.id] === undefined || answers[x.id] === "").length;
    confirmDialog("تسليم الاختبار؟", unanswered ? `هناك ${unanswered} سؤال بدون إجابة. لا يمكن تعديل الإجابات بعد التسليم.` : "لا يمكن تعديل الإجابات بعد التسليم.", () => submit(false), { confirmLabel: "تسليم", danger: false });
  });
  const timerEl = document.getElementById("timer");
  const tick = setInterval(() => {
    if (!document.body.contains(main.querySelector("#quiz-form"))) return clearInterval(tick);
    if (Object.keys(pending).length && !timer) flush();
    if (!deadline || !timerEl) return;
    const left = Math.max(0, deadline - (Date.now() + skew));
    const m = Math.floor(left / 60000); const s = Math.floor((left % 60000) / 1000);
    timerEl.textContent = `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
    timerEl.classList.toggle("is-low", left < 60000);
    if (left <= 0) { clearInterval(tick); submit(true); }
  }, 1000);
}

function renderAttemptResult(main, quiz, a, auto) {
  main.innerHTML = `
    <a href="#/take/${quiz.id}" class="back-link">→ ${esc(quiz.title)}</a>
    <h2>نتيجة المحاولة ${a.attemptNo}</h2>
    ${auto ? '<div class="field-hint">انتهى الوقت وسُلّمت المحاولة تلقائيًا بالإجابات المحفوظة.</div>' : ""}
    ${a.status === "graded" ? `<div class="fee-banner ${a.passed ? "fee-banner-success" : "fee-banner-danger"}" style="margin:12px 0">
        <div class="fee-banner-msg">${a.passed ? "✅ ناجح" : "✗ لم تجتز الاختبار"} — ${a.percent}%</div>
        <div class="fee-banner-total">الدرجة ${a.score} من ${a.maxScore}</div></div>`
      : '<div class="fee-banner fee-banner-warning" style="margin:12px 0"><div class="fee-banner-msg">سُلّمت المحاولة — بانتظار تصحيح المعلم للأسئلة النصية</div></div>'}
    ${(a.questions || []).map((x, i) => `
      <div class="card lms-question">
        <div class="strong">${i + 1}. ${esc(x.prompt)}</div>
        <div class="lms-answer ${x.isCorrect === null ? "" : x.isCorrect ? "is-right" : "is-wrong"}">إجابتك: ${esc(answerLabel(x, x.answer)).replace(/\n/g, "<br>")}</div>
        ${x.correct !== undefined && x.isCorrect === false ? `<div class="muted small">الإجابة الصحيحة: ${esc(answerLabel(x, x.correct))}</div>` : ""}
        ${x.pointsAwarded !== null ? `<div class="muted small">${x.pointsAwarded} / ${x.points}</div>` : '<div class="muted small">بانتظار التصحيح</div>'}
        ${x.feedback ? `<div class="notes-box">${esc(x.feedback)}</div>` : ""}
      </div>`).join("")}
    <a class="btn btn-outline" href="#/take/${quiz.id}">العودة إلى الاختبار</a>`;
}

/* ============================== LESSON DISCUSSIONS ============================== */
// Post bodies are plain text: always escaped, newlines turned into <br> AFTER escaping.
const postText = (t) => esc(t).replace(/\n/g, "<br>");
const QUESTION_STATUS = { open: ["badge-warning", "بانتظار الرد"], answered: ["badge-accent", "تمت الإجابة"], resolved: ["badge-success", "محلول"] };

async function renderDiscussion(box, { lessonId, manager }) {
  if (!box) return;
  const base = manager ? "/discussions" : "/learn";
  let threads;
  try { threads = await api(`${base}/lessons/${lessonId}/posts`); }
  catch (e) { box.innerHTML = `<div class="error-text">${esc(e.message)}</div>`; return; }
  const roleTag = (p) => p.authorRole === "student" ? "" : `<span class="badge badge-info fee-type-badge">${p.authorRole === "teacher" ? "المعلم" : "الإدارة"}</span>`;
  const postBody = (p) => p.deleted ? '<div class="muted small">— تم حذف هذه المشاركة —</div>' : `<div class="lms-post-body">${postText(p.body)}</div>`;
  const actions = (p, thread) => p.deleted ? "" : `<div class="lms-post-actions">
      ${p.canEdit ? `<button class="link-btn p-edit" data-id="${p.id}">تعديل</button>` : ""}
      ${p.canDelete ? `<button class="link-btn p-del" data-id="${p.id}">حذف</button>` : ""}
      ${thread && manager ? `<button class="link-btn p-pin" data-id="${p.id}" data-pinned="${p.pinned ? 1 : 0}">${p.pinned ? "إلغاء التثبيت" : "تثبيت"}</button>` : ""}
      ${thread && p.kind === "question" && (manager || p.own) ? `<button class="link-btn p-resolve" data-id="${p.id}" data-status="${p.status}">${p.status === "resolved" ? "إعادة فتح" : "تحديد كمحلول"}</button>` : ""}
    </div>`;
  box.innerHTML = `
    <div class="card lms-discussion">
      <h3>الأسئلة والتعليقات</h3>
      <form id="new-post" class="lms-post-form">
        <textarea id="np-body" maxlength="2000" rows="3" placeholder="${manager ? "اكتب تعليقًا أو إعلانًا للطلاب…" : "اكتب سؤالك أو تعليقك…"}"></textarea>
        <div class="lms-post-form-row">
          ${manager ? "" : `<select id="np-kind" aria-label="نوع المشاركة"><option value="question">سؤال</option><option value="comment">تعليق</option></select>
          <label class="check-line lms-inline-check"><input type="checkbox" id="np-private" /> <span>سؤال خاص (يراه المعلم فقط)</span></label>`}
          <button class="btn btn-primary btn-sm" type="submit">نشر</button>
        </div>
        <div class="error-text hidden" id="np-error"></div>
      </form>
      ${threads.length === 0 ? '<div class="muted small">لا توجد مشاركات بعد — كن أول من يسأل.</div>' : threads.map((t) => `
        <div class="lms-thread ${t.pinned ? "is-pinned" : ""}">
          <div class="lms-post-head"><span class="strong">${t.deleted ? "—" : esc(t.authorName)}</span> ${roleTag(t)}
            ${t.kind === "question" && t.status ? `<span class="badge ${QUESTION_STATUS[t.status][0]} fee-type-badge">${QUESTION_STATUS[t.status][1]}</span>` : '<span class="badge badge-muted fee-type-badge">تعليق</span>'}
            ${t.visibility === "private" ? '<span class="badge badge-muted fee-type-badge">🔒 خاص</span>' : ""}${t.pinned ? '<span class="badge badge-accent fee-type-badge">📌 مثبّت</span>' : ""}
            <span class="muted small">${esc(fmtDateTime(t.createdAt))}${t.editedAt ? " · معدّل" : ""}</span></div>
          ${postBody(t)}${actions(t, true)}
          <div class="lms-replies">${t.replies.map((r) => `
            <div class="lms-reply"><div class="lms-post-head"><span class="strong">${esc(r.authorName)}</span> ${roleTag(r)} <span class="muted small">${esc(fmtDateTime(r.createdAt))}${r.editedAt ? " · معدّل" : ""}</span></div>
              ${postBody(r)}${actions(r, false)}</div>`).join("")}
            ${t.deleted ? "" : `<form class="lms-reply-form" data-parent="${t.id}"><input maxlength="2000" placeholder="اكتب ردًا…" aria-label="رد" /><button class="btn btn-sm btn-outline" type="submit">رد</button></form>`}
          </div>
        </div>`).join("")}
    </div>`;
  const reload = () => renderDiscussion(box, { lessonId, manager });
  const run = async (fn) => { try { await fn(); reload(); } catch (e) { alert(e.message); } };
  box.querySelector("#new-post").addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = e.target.querySelector("button[type=submit]");
    const errEl = box.querySelector("#np-error");
    const body = box.querySelector("#np-body").value;
    if (!body.trim()) return;
    btn.disabled = true;
    try {
      const payload = manager ? { kind: "comment", body } : { kind: box.querySelector("#np-kind").value, body, visibility: box.querySelector("#np-private").checked ? "private" : "course" };
      await api(`${base}/lessons/${lessonId}/posts`, { method: "POST", body: JSON.stringify(payload) });
      reload();
    } catch (err) { btn.disabled = false; errEl.textContent = err.message; errEl.classList.remove("hidden"); }
  });
  box.querySelectorAll(".lms-reply-form").forEach((f) => f.addEventListener("submit", (e) => {
    e.preventDefault();
    const input = f.querySelector("input");
    if (!input.value.trim()) return;
    f.querySelector("button").disabled = true;
    run(() => api(`${base}/lessons/${lessonId}/posts`, { method: "POST", body: JSON.stringify({ parentId: Number(f.dataset.parent), body: input.value }) }));
  }));
  const all = threads.flatMap((t) => [t, ...t.replies]);
  box.querySelectorAll(".p-edit").forEach((b) => b.addEventListener("click", () => {
    const p = all.find((x) => x.id == b.dataset.id);
    openModal("تعديل المشاركة", `<div class="field"><textarea id="f-edit" maxlength="2000" rows="5">${esc(p.body)}</textarea></div>
      <div id="form-error" class="error-text hidden"></div>
      <div class="modal-actions"><button class="btn btn-ghost" id="cancel-btn">إلغاء</button><button class="btn btn-primary" id="save-btn">حفظ</button></div>`, 520);
    document.getElementById("cancel-btn").addEventListener("click", closeModal);
    document.getElementById("save-btn").addEventListener("click", async () => {
      try { await api(`${base}/posts/${p.id}`, { method: "PUT", body: JSON.stringify({ body: document.getElementById("f-edit").value }) }); closeModal(); reload(); }
      catch (e) { showFormError(e.message); }
    });
  }));
  box.querySelectorAll(".p-del").forEach((b) => b.addEventListener("click", () => confirmDialog("حذف هذه المشاركة؟", manager ? "يُحفظ النص المحذوف في سجل العمليات." : "", async () => {
    await api(`${base}/posts/${b.dataset.id}`, { method: "DELETE" }); reload();
  })));
  box.querySelectorAll(".p-pin").forEach((b) => b.addEventListener("click", () => run(() => api(`/discussions/posts/${b.dataset.id}/pin`, { method: "POST", body: JSON.stringify({ pinned: b.dataset.pinned !== "1" }) }))));
  box.querySelectorAll(".p-resolve").forEach((b) => b.addEventListener("click", () => run(() => {
    const resolve = b.dataset.status !== "resolved";
    return manager
      ? api(`/discussions/posts/${b.dataset.id}/status`, { method: "POST", body: JSON.stringify({ status: resolve ? "resolved" : "open" }) })
      : api(`/learn/posts/${b.dataset.id}/resolve`, { method: "POST", body: JSON.stringify({ resolved: resolve }) });
  })));
}

async function renderLessonDiscussionPage(main, lessonId) {
  const l = await api(`/discussions/lessons/${lessonId}`);
  main.innerHTML = `<a href="#/curriculum/${l.courseId}" class="back-link">→ ${esc(l.courseName)}</a>
    <div class="eyebrow">نقاش الدرس · ${esc(l.moduleTitle)}</div><h2>${esc(l.title)}</h2><div id="disc"></div>`;
  await renderDiscussion(document.getElementById("disc"), { lessonId, manager: true });
}

/* ============================== NOTIFICATIONS ============================== */
let notifTimer = null;
async function refreshNotifBadge() {
  const badge = document.getElementById("notif-count");
  if (!badge || !getToken()) return;
  try {
    const n = await api("/notifications");
    badge.textContent = n.unread > 99 ? "99+" : String(n.unread);
    badge.classList.toggle("hidden", !n.unread);
  } catch (e) { /* offline or logged out: ignore */ }
}
function startNotifications() {
  refreshNotifBadge();
  clearInterval(notifTimer);
  notifTimer = setInterval(refreshNotifBadge, 60000);
}
async function openNotifications() {
  const n = await api("/notifications");
  openModal("الإشعارات", `
    ${n.items.length === 0 ? emptyState("لا توجد إشعارات") : `<div class="lms-lessons">${n.items.map((x) => `
      <button class="lms-lesson lms-notif ${x.read_at ? "" : "is-unread"}" data-id="${x.id}" data-link="${esc(x.link || "")}">
        <span class="lms-state">${x.read_at ? "•" : "🔵"}</span>
        <span class="lms-lesson-main"><span class="strong">${esc(x.title)}</span>${x.body ? `<span class="muted small lms-notif-body">${esc(x.body)}</span>` : ""}
        <span class="muted small">${esc(fmtDateTime(x.created_at))}</span></span></button>`).join("")}</div>`}
    <div class="modal-actions">${n.unread ? '<button class="btn btn-outline" id="read-all">تحديد الكل كمقروء</button>' : ""}<button class="btn btn-ghost" id="cancel-btn">إغلاق</button></div>`, 520);
  document.getElementById("cancel-btn").addEventListener("click", closeModal);
  const ra = document.getElementById("read-all");
  if (ra) ra.addEventListener("click", async () => { await api("/notifications/read-all", { method: "POST" }); closeModal(); refreshNotifBadge(); });
  document.querySelectorAll(".lms-notif").forEach((b) => b.addEventListener("click", async () => {
    await api(`/notifications/${b.dataset.id}/read`, { method: "POST" }).catch(() => {});
    closeModal(); refreshNotifBadge();
    // Only in-app hash links are ever followed.
    if (/^#\/[\w\/-]+$/.test(b.dataset.link)) location.hash = b.dataset.link;
  }));
}

document.getElementById("notif-btn").addEventListener("click", () => openNotifications().catch((e) => alert(e.message)));

/* ============================== LIVE LESSONS ============================== */
const LIVE_STATE = {
  open: ["badge-success", "الرابط مفتوح الآن"], not_yet: ["badge-accent", "قادم"], ended: ["badge-muted", "انتهى"],
  cancelled: ["badge-danger", "ملغى"], no_link: ["badge-warning", "بلا رابط"],
};
const liveBadge = (state) => `<span class="badge ${LIVE_STATE[state][0]} fee-type-badge">${LIVE_STATE[state][1]}</span>`;
function fmtInZone(iso, tz) {
  try { return new Date(iso).toLocaleString("ar-u-nu-latn", { timeZone: tz, weekday: "long", year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }); }
  catch (e) { return fmtDateTime(iso); }
}

async function renderLiveManager(main) {
  const [sessions, targets] = await Promise.all([api("/live"), api("/live/targets")]);
  const now = Date.now();
  const upcoming = sessions.filter((s) => Date.parse(s.startsAt) + s.durationMinutes * 60000 >= now).sort((a, b) => a.startsAt.localeCompare(b.startsAt));
  const past = sessions.filter((s) => !upcoming.includes(s));
  const row = (s) => `
    <div class="lms-lesson ${s.status === "cancelled" ? "is-archived" : ""}">
      <span class="lms-state">🎥</span>
      <div class="lms-lesson-main"><div class="strong">${esc(s.title)} ${liveBadge(s.joinState)}${s.published ? "" : '<span class="badge badge-muted fee-type-badge">مخفي</span>'}${s.mode === "google" ? '<span class="badge badge-info fee-type-badge">Google تلقائي</span>' : ""}</div>
        <div class="muted small">${esc(fmtInZone(s.startsAt, s.timezone))} (${esc(s.timezone)}) · ${s.durationMinutes} د · ${esc(s.courseName)}${s.className ? " › " + esc(s.className) : " (كل الفصول)"} · ${s.eligibleCount} طالب مؤهل</div>
        ${s.meetUrl ? `<div class="small mono lms-link-line">${esc(s.meetUrl)}</div>` : ""}</div>
      <div class="lms-row-actions">
        ${s.status !== "cancelled" ? `<button class="icon-btn live-edit" data-id="${s.id}" aria-label="تعديل">✎</button><button class="btn btn-sm btn-outline live-att" data-id="${s.id}">الحضور</button><button class="icon-btn live-cancel" data-id="${s.id}" aria-label="إلغاء">✕</button>` : `<button class="btn btn-sm btn-outline live-att" data-id="${s.id}">الحضور</button>`}
      </div>
    </div>`;
  main.innerHTML = `
    <div class="section-header">
      <div><div class="eyebrow">Google Meet</div><h2>الدروس المباشرة</h2>
        <div class="muted small">${targets.googleConfigured ? "الإنشاء التلقائي للاجتماعات مفعّل." : "وضع الرابط اليدوي: أنشئ الاجتماع في Google Meet وألصق رابطه. (الإنشاء التلقائي يتطلب إعداد Google — راجع docs/LMS_SETUP.md)"}</div></div>
      <div class="actions"><button class="btn btn-primary" id="add-live" ${targets.classes.length ? "" : "disabled"}>+ درس مباشر</button></div>
    </div>
    <div class="card"><h3>القادمة (${upcoming.length})</h3>${upcoming.length ? `<div class="lms-lessons">${upcoming.map(row).join("")}</div>` : emptyState("لا توجد دروس مباشرة قادمة")}</div>
    <div class="card" style="margin-top:16px"><h3>السابقة</h3>${past.length ? `<div class="lms-lessons">${past.map(row).join("")}</div>` : emptyState("لا يوجد")}</div>`;
  const redraw = () => renderLiveManager(main);
  document.getElementById("add-live").addEventListener("click", () => openLiveForm(null, targets, redraw));
  main.querySelectorAll(".live-edit").forEach((b) => b.addEventListener("click", () => openLiveForm(sessions.find((s) => s.id == b.dataset.id), targets, redraw)));
  main.querySelectorAll(".live-att").forEach((b) => b.addEventListener("click", () => openLiveAttendance(b.dataset.id).catch((e) => alert(e.message))));
  main.querySelectorAll(".live-cancel").forEach((b) => b.addEventListener("click", () => confirmDialog("إلغاء هذا الدرس المباشر؟", "يُخفى الرابط عن الطلاب ويصلهم إشعار بالإلغاء.", async () => {
    const r = await api(`/live/${b.dataset.id}/cancel`, { method: "POST" });
    if (r.googleWarning) alert("أُلغي الدرس، لكن: " + r.googleWarning + " — احذف الحدث من تقويم Google يدويًا.");
    redraw();
  }, { confirmLabel: "إلغاء الدرس" })));
}

function openLiveForm(s, targets, onSaved) {
  const editing = !!s;
  s = s || { durationMinutes: 60, joinWindowMinutes: 15, timezone: targets.defaultTimezone, published: true, mode: "manual" };
  const target = s.classId ? `class:${s.classId}` : s.courseId ? `course:${s.courseId}` : "";
  const courses = [...new Map(targets.classes.map((c) => [c.course_id, c.course_name])).entries()];
  openModal(editing ? "تعديل الدرس المباشر" : "درس مباشر جديد", `
    <div class="field"><label>العنوان *</label><input id="f-title" maxlength="200" value="${esc(s.title || "")}" /></div>
    <div class="field"><label>التعليمات للطلاب</label><textarea id="f-desc" maxlength="5000" placeholder="مثال: ادخل قبل الموعد بخمس دقائق، وجهّز دفترك">${esc(s.description || "")}</textarea></div>
    <div class="form-grid-2">
      <div class="field"><label>الطلاب المؤهلون *</label><select id="f-target" ${editing ? "disabled" : ""}>
        <option value="">اختر…</option>
        ${targets.classes.map((c) => `<option value="class:${c.id}" data-course="${c.course_id}" ${target === "class:" + c.id ? "selected" : ""}>${esc(c.course_name)} › ${esc(c.name)}</option>`).join("")}
        ${targets.canScheduleCourseWide ? courses.map(([id, name]) => `<option value="course:${id}" ${target === "course:" + id ? "selected" : ""}>${esc(name)} — كل الفصول</option>`).join("") : ""}
      </select></div>
      <div class="field"><label>الموعد *</label><input type="datetime-local" id="f-start" value="${toLocalInput(s.startsAt)}" /></div>
      <div class="field"><label>المدة (دقيقة)</label><input type="number" min="10" max="600" id="f-duration" value="${s.durationMinutes}" /></div>
      <div class="field"><label>يُفتح الرابط قبل الموعد بـ (دقيقة)</label><input type="number" min="0" max="120" id="f-window" value="${s.joinWindowMinutes}" /></div>
      <div class="field"><label>المنطقة الزمنية</label><input id="f-tz" dir="ltr" value="${esc(s.timezone)}" /></div>
      ${editing ? "" : `<div class="field"><label>طريقة إنشاء الاجتماع</label><select id="f-mode">
        <option value="manual">لصق رابط Google Meet</option>
        <option value="google" ${targets.googleConfigured ? "" : "disabled"}>إنشاء تلقائي عبر Google${targets.googleConfigured ? "" : " (غير مُعدّ)"}</option></select></div>`}
    </div>
    ${s.mode === "manual" ? `<div class="field lms-when-manual-link"><label>رابط Google Meet *</label><input id="f-url" dir="ltr" placeholder="https://meet.google.com/abc-defg-hij" value="${esc(s.meetUrl || "")}" /></div>` : ""}
    <label class="check-line"><input type="checkbox" id="f-published" ${s.published ? "checked" : ""} /> <span>ظاهر للطلاب المؤهلين</span></label>
    <div class="field-hint">الموعد يُدخل بتوقيت جهازك ويُحفظ بدقة. يرى الطالب الرابط فقط خلال نافذة الانضمام. لتقييد الدخول فعّل في Google Meet خيار «يجب أن يسمح المضيف بالدخول».</div>
    <div id="form-error" class="error-text hidden"></div>
    <div class="modal-actions"><button class="btn btn-ghost" id="cancel-btn">إلغاء</button><button class="btn btn-primary" id="save-btn">حفظ</button></div>`, 640);
  const modeSel = document.getElementById("f-mode");
  if (modeSel) modeSel.addEventListener("change", () => {
    const box = document.querySelector(".lms-when-manual-link");
    if (box) box.classList.toggle("hidden", modeSel.value !== "manual");
  });
  document.getElementById("cancel-btn").addEventListener("click", closeModal);
  document.getElementById("save-btn").addEventListener("click", async (e) => {
    const payload = {
      title: val("f-title"), description: val("f-desc"), startsAt: fromLocalInput(val("f-start")),
      durationMinutes: Number(val("f-duration")), joinWindowMinutes: Number(val("f-window")), timezone: val("f-tz"),
      published: document.getElementById("f-published").checked,
    };
    const urlEl = document.getElementById("f-url");
    if (urlEl && (!modeSel || modeSel.value === "manual")) payload.meetUrl = urlEl.value.trim();
    if (!payload.title || !payload.startsAt) return showFormError("العنوان والموعد مطلوبان");
    e.target.disabled = true;
    try {
      if (editing) await api(`/live/${s.id}`, { method: "PUT", body: JSON.stringify(payload) });
      else {
        const t = val("f-target");
        if (!t) { e.target.disabled = false; return showFormError("اختر الطلاب المؤهلين"); }
        const [kind, id] = t.split(":");
        const opt = document.querySelector(`#f-target option[value="${t}"]`);
        payload.courseId = kind === "course" ? Number(id) : Number(opt.dataset.course);
        if (kind === "class") payload.classId = Number(id);
        payload.mode = modeSel.value;
        await api("/live", { method: "POST", body: JSON.stringify(payload) });
      }
      closeModal(); onSaved();
    } catch (err) { e.target.disabled = false; showFormError(err.message); }
  });
}

async function openLiveAttendance(id) {
  const a = await api(`/live/${id}/attendance`);
  const started = Date.parse(a.session.startsAt) <= Date.now();
  const labels = { present: "حاضر", late: "متأخر", absent: "غائب" };
  const state = {};
  a.students.forEach((s) => { state[s.studentId] = s.status || (started ? "absent" : null); });
  openModal(`حضور · ${a.session.title}`, `
    <div class="field-hint" style="margin-bottom:8px">يُسجّل الحضور يدويًا. «فتح الرابط» يعني أن الطالب ضغط زر الانضمام من المنصة — وهو مؤشر مساعد وليس إثباتًا للحضور.${started ? "" : " يمكن التسجيل بعد بدء الدرس."}</div>
    ${a.students.length === 0 ? emptyState("لا يوجد طلاب مؤهلون") : `<div class="lms-lessons">${a.students.map((s) => `
      <div class="teacher-roster-row"><span>${esc(s.name)} ${s.eligible ? "" : '<span class="badge badge-muted fee-type-badge">لم يعد مؤهلًا</span>'}
        <span class="muted small">${s.openedLinkAt ? "· فتح الرابط " + esc(fmtDateTime(s.openedLinkAt)) : "· لم يفتح الرابط"}</span></span>
        ${s.eligible ? `<span class="lms-att-btns">${["present", "late", "absent"].map((k) => `<button class="btn btn-sm ${state[s.studentId] === k ? "btn-primary" : "btn-outline"} att-set" data-s="${s.studentId}" data-k="${k}" ${started ? "" : "disabled"}>${labels[k]}</button>`).join("")}</span>` : `<span class="small">${s.status ? labels[s.status] : "—"}</span>`}
      </div>`).join("")}</div>`}
    <div id="form-error" class="error-text hidden"></div>
    <div class="modal-actions"><button class="btn btn-ghost" id="cancel-btn">إغلاق</button>${started && a.students.some((s) => s.eligible) ? '<button class="btn btn-primary" id="save-att">حفظ الحضور</button>' : ""}</div>`, 640);
  document.getElementById("cancel-btn").addEventListener("click", closeModal);
  document.querySelectorAll(".att-set").forEach((b) => b.addEventListener("click", () => {
    state[b.dataset.s] = b.dataset.k;
    document.querySelectorAll(`.att-set[data-s="${b.dataset.s}"]`).forEach((x) => { x.classList.toggle("btn-primary", x === b); x.classList.toggle("btn-outline", x !== b); });
  }));
  const save = document.getElementById("save-att");
  if (save) save.addEventListener("click", async () => {
    const records = {};
    a.students.filter((s) => s.eligible && state[s.studentId]).forEach((s) => { records[s.studentId] = state[s.studentId]; });
    save.disabled = true;
    try { await api(`/live/${id}/attendance`, { method: "PUT", body: JSON.stringify({ records }) }); closeModal(); }
    catch (e) { save.disabled = false; showFormError(e.message); }
  });
}

function studentLiveCardHTML(s) {
  return `
    <div class="card lms-live-card ${s.status === "cancelled" ? "is-archived" : ""}">
      <div class="card-header-row"><h3>🎥 ${esc(s.title)}</h3>${liveBadge(s.joinState)}</div>
      <div class="muted small">${esc(s.courseName || "")}${s.className ? " › " + esc(s.className) : ""}</div>
      <div class="lms-live-time"><span class="strong">${esc(fmtInZone(s.startsAt, Intl.DateTimeFormat().resolvedOptions().timeZone))}</span> · ${s.durationMinutes} دقيقة</div>
      <div class="muted small">بتوقيت جهازك — توقيت المعهد: ${esc(fmtInZone(s.startsAt, s.timezone))}</div>
      ${s.description ? `<div class="lms-lesson-desc small">${esc(s.description).replace(/\n/g, "<br>")}</div>` : ""}
      ${s.joinState === "open" ? `<button class="btn btn-primary live-join" data-id="${s.id}">انضم الآن عبر Google Meet</button>
        <div class="field-hint">يفتح الرابط في تطبيق Google Meet أو المتصفح. قد تحتاج إلى انتظار موافقة المعلم على دخولك، وقد يُطلب منك تسجيل الدخول بحساب Google حسب إعدادات الاجتماع.</div>`
        : s.joinState === "not_yet" ? `<div class="muted small">يظهر زر الانضمام في ${esc(fmtDateTime(s.joinOpensAt))}.</div>`
          : s.joinState === "cancelled" ? '<div class="muted small">أُلغي هذا الدرس.</div>' : ""}
      ${s.attendance ? `<div class="small">الحضور: ${{ present: "حاضر", late: "متأخر", absent: "غائب" }[s.attendance]}</div>` : ""}
    </div>`;
}
function bindLiveJoin(root) {
  root.querySelectorAll(".live-join").forEach((b) => b.addEventListener("click", async () => {
    // Open the tab synchronously (popup blockers), then point it at the link once the
    // server has confirmed the student may join right now.
    const w = window.open("about:blank", "_blank");
    try {
      const r = await api(`/learn/live/${b.dataset.id}/join`, { method: "POST" });
      if (w) { w.opener = null; w.location.href = r.meetUrl; } else location.href = r.meetUrl;
    } catch (e) { if (w) w.close(); alert(e.message); }
  }));
}

async function renderStudentLive(main) {
  const list = await api("/learn/live");
  const upcoming = list.filter((s) => s.joinState === "open" || s.joinState === "not_yet" || s.joinState === "no_link");
  const rest = list.filter((s) => !upcoming.includes(s));
  main.innerHTML = `
    <div class="section-header"><div><div class="eyebrow">Google Meet</div><h2>الدروس المباشرة</h2></div></div>
    ${upcoming.length ? upcoming.map(studentLiveCardHTML).join("") : emptyState("لا توجد دروس مباشرة قادمة")}
    ${rest.length ? `<h3 class="lms-subhead">السابقة والملغاة</h3>${rest.map(studentLiveCardHTML).join("")}` : ""}`;
  bindLiveJoin(main);
}

// Small "upcoming live lessons" strip used on the student's schedule and learning pages.
async function upcomingLiveStripHTML() {
  try {
    const list = (await api("/learn/live")).filter((s) => s.joinState === "open" || s.joinState === "not_yet");
    if (!list.length) return "";
    return `<div class="card lms-live-strip"><div class="card-header-row"><h3>🎥 دروس مباشرة قادمة</h3><a class="btn btn-sm btn-ghost" href="#/live">عرض الكل ←</a></div>
      ${list.slice(0, 3).map((s) => `<div class="teacher-roster-row"><span><span class="strong">${esc(s.title)}</span> <span class="muted small">${esc(fmtInZone(s.startsAt, Intl.DateTimeFormat().resolvedOptions().timeZone))}</span></span>${liveBadge(s.joinState)}</div>`).join("")}</div>`;
  } catch (e) { return ""; }
}
