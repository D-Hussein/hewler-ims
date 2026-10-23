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
  const courses = await api("/curriculum/courses");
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
      </a>`).join("")}</div>`}`;
}

/* ---------- Curriculum editor ---------- */
async function renderCurriculumEditor(main, courseId) {
  let showArchived = false;
  async function draw() {
    const c = await api(`/curriculum/courses/${courseId}${showArchived ? "?includeArchived=1" : ""}`);
    const activeModules = c.modules.filter((m) => !m.archived_at);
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
          <button class="btn btn-outline" id="import-btn">⬆ استيراد منهاج</button>
          <button class="btn btn-primary" id="add-module">+ وحدة جديدة</button>
        </div>
      </div>
      ${c.modules.length === 0 ? emptyState("لا توجد وحدات بعد", "ابدأ بإضافة وحدة، ثم أضف الدروس داخلها.") : c.modules.map((m) => moduleCardHTML(m, activeModules)).join("")}`;
    bind(c, activeModules);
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
                <div class="muted small">${esc(RELEASE_MODE_LABELS[l.release_mode] || l.release_mode)}${l.release_mode === "scheduled" ? " · " + esc(fmtDateTime(l.available_at)) : ""}${l.release_mode === "manual" ? (l.manually_unlocked ? " · مفتوح" : " · مقفل") : ""}${l.duration_minutes ? " · " + l.duration_minutes + " د" : ""}${l.attachments.length ? " · 📎 " + l.attachments.length : ""}</div>
              </div>
              <div class="lms-row-actions">
                ${l.archived_at ? `<button class="btn btn-sm btn-outline les-restore" data-id="${l.id}">استعادة</button>` : `
                <button class="icon-btn les-up" data-module="${m.id}" data-id="${l.id}" ${li <= 0 ? "disabled" : ""} title="تحريك لأعلى" aria-label="تحريك لأعلى">▲</button>
                <button class="icon-btn les-down" data-module="${m.id}" data-id="${l.id}" ${li === activeLessons.length - 1 ? "disabled" : ""} title="تحريك لأسفل" aria-label="تحريك لأسفل">▼</button>
                <button class="icon-btn les-edit" data-id="${l.id}" title="تعديل" aria-label="تعديل">✎</button>
                <button class="icon-btn les-files" data-id="${l.id}" title="المرفقات" aria-label="المرفقات">📎</button>
                <button class="icon-btn les-archive" data-id="${l.id}" title="أرشفة" aria-label="أرشفة">🗄</button>`}
              </div>
            </div>`;
          }).join("")}
          ${m.archived_at ? "" : `<button class="btn btn-sm btn-outline add-lesson" data-module="${m.id}">+ درس</button>`}
        </div>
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
    on(".mod-edit", (b) => openModuleForm(c.modules.find((m) => m.id == b.dataset.id), courseId, draw));
    on(".mod-archive", (b) => confirmDialog("أرشفة هذه الوحدة؟", "تختفي الوحدة ودروسها عن الطلاب، مع الاحتفاظ بكل سجلات التقدم والنتائج. يمكن استعادتها لاحقًا.", async () => { await post(`/curriculum/modules/${b.dataset.id}/archive`); draw(); }, { confirmLabel: "أرشفة" }));
    on(".mod-restore", async (b) => { await post(`/curriculum/modules/${b.dataset.id}/restore`); draw(); });
    on(".add-lesson", (b) => openLessonForm(null, b.dataset.module, activeModules, draw));
    on(".les-up", (b) => moveLesson(b.dataset.module, b.dataset.id, -1));
    on(".les-down", (b) => moveLesson(b.dataset.module, b.dataset.id, 1));
    on(".les-edit", (b) => openLessonForm(findLesson(b.dataset.id), null, activeModules, draw));
    on(".les-files", (b) => openAttachmentsModal(findLesson(b.dataset.id), draw));
    on(".les-archive", (b) => confirmDialog("أرشفة هذا الدرس؟", "يختفي الدرس عن الطلاب مع الاحتفاظ بسجلات تقدمهم ونقاشاته. يمكن استعادته لاحقًا.", async () => { await post(`/curriculum/lessons/${b.dataset.id}/archive`); draw(); }, { confirmLabel: "أرشفة" }));
    on(".les-restore", async (b) => { await post(`/curriculum/lessons/${b.dataset.id}/restore`); draw(); });
  }

  await draw();
}

function openModuleForm(m, courseId, onSaved) {
  m = m || {};
  openModal(m.id ? "تعديل الوحدة" : "وحدة جديدة", `
    <div class="field"><label>عنوان الوحدة *</label><input id="f-title" maxlength="200" value="${esc(m.title || "")}" placeholder="مثال: الوحدة الأولى — الأساسيات" /></div>
    <div class="field"><label>الوصف</label><textarea id="f-desc" maxlength="5000">${esc(m.description || "")}</textarea></div>
    <div class="form-grid-2">
      <div class="field"><label>حالة النشر</label><select id="f-status">
        <option value="draft" ${m.status !== "published" ? "selected" : ""}>مسودة</option>
        <option value="published" ${m.status === "published" ? "selected" : ""}>منشورة</option></select></div>
      <div class="field"><label>تفتح الوحدة في (اختياري)</label><input type="datetime-local" id="f-release" value="${toLocalInput(m.release_at)}" /></div>
    </div>
    <div id="form-error" class="error-text hidden"></div>
    <div class="modal-actions"><button class="btn btn-ghost" id="cancel-btn">إلغاء</button><button class="btn btn-primary" id="save-btn">حفظ</button></div>`, 540);
  document.getElementById("cancel-btn").addEventListener("click", closeModal);
  document.getElementById("save-btn").addEventListener("click", async (e) => {
    const payload = { title: val("f-title"), description: val("f-desc"), status: val("f-status"), releaseAt: fromLocalInput(val("f-release")) };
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
  "module_key,module_title,module_description,lesson_key,lesson_title,lesson_description,duration_minutes,release_mode,available_at,tags,link_title,link_url",
  "m1,الوحدة الأولى,مقدمة الكورس,l1,مرحبًا بك,نظرة عامة,10,immediate,,مقدمة,,",
  "m1,الوحدة الأولى,,l2,الدرس الثاني,,20,after_previous,,,مرجع,https://example.com",
  "m2,الوحدة الثانية,,l1,درس مجدول,,25,scheduled,2030-01-15T18:00:00+03:00,,,",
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
          الدروس: ${r.lessons.created} جديد · ${r.lessons.updated} تحديث · ${r.lessons.skipped} تجاوز — الروابط: ${r.links.created} جديد</div>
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
