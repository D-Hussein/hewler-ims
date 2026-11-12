/* ============================== STATE & HELPERS ============================== */
let CURRENT_USER = null;

const NAV_ADMIN = [
  { key: "dashboard", label: "لوحة التحكم", icon: "📊" },
  { key: "students", label: "الطلاب", icon: "👥" },
  { key: "teachers", label: "المعلمون", icon: "🧑‍🏫" },
  { key: "courses", label: "الكورسات", icon: "📚" },
  { key: "content", label: "المحتوى التعليمي", icon: "📘" },
  { key: "marketing", label: "التسويق", icon: "📣" },
  { key: "classes", label: "الفصول", icon: "🎓" },
  { key: "schedule", label: "الجدول الدراسي", icon: "🗓️" },
  { key: "live-admin", label: "الدروس المباشرة", icon: "🎥" },
  { key: "attendance", label: "الحضور", icon: "📅" },
  { key: "payments", label: "المدفوعات", icon: "💳" },
  { key: "teacher-payments", label: "رواتب المعلمين", icon: "🧾" },
  { key: "accounts", label: "الحسابات", icon: "🧮" },
  { key: "archive", label: "الأرشيف", icon: "🗄️" },
  { key: "users", label: "المستخدمون", icon: "🔐", adminOnly: true },
  { key: "audit", label: "سجل العمليات", icon: "📋", adminOnly: true },
];

const NAV_TEACHER = [
  { key: "teacher-home", label: "فصولي", icon: "🎓" },
  { key: "teacher-content", label: "المحتوى التعليمي", icon: "📘" },
  { key: "teacher-live", label: "الدروس المباشرة", icon: "🎥" },
  { key: "teacher-payroll", label: "المستحقات", icon: "💰" },
  { key: "teacher-attendance", label: "تسجيل الحضور", icon: "📅" },
  { key: "teacher-schedule", label: "الجدول الدراسي", icon: "🗓️" },
];

const NAV_STUDENT = [
  { key: "student-home", label: "ملفي", icon: "🧑‍🎓" },
  { key: "learn", label: "دروسي", icon: "📘" },
  { key: "study", label: "المذاكرة", icon: "🧠" },
  { key: "live", label: "الدروس المباشرة", icon: "🎥" },
  { key: "student-fees", label: "الرسوم والمدفوعات", icon: "💳" },
  { key: "student-schedule", label: "الجدول الدراسي", icon: "🗓️" },
];

function activeNav() {
  if (CURRENT_USER && CURRENT_USER.role === "teacher") return NAV_TEACHER;
  if (CURRENT_USER && CURRENT_USER.role === "student") return NAV_STUDENT;
  return NAV_ADMIN;
}
function defaultViewForRole() {
  if (CURRENT_USER && CURRENT_USER.role === "teacher") return "teacher-home";
  if (CURRENT_USER && CURRENT_USER.role === "student") return "student-home";
  return "dashboard";
}
function roleLabelAr(role) {
  return { admin: "مدير", staff: "موظف", teacher: "معلم", student: "طالب" }[role] || role;
}

const METHOD_OPTIONS = ["نقدًا", "بطاقة", "تحويل بنكي", "أخرى"];
const DAY_NAMES = ["الأحد", "الاثنين", "الثلاثاء", "الأربعاء", "الخميس", "الجمعة", "السبت"];

function esc(s) {
  if (s === null || s === undefined) return "";
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
function todayISO() { return new Date().toISOString().slice(0, 10); }
function fmtMoney(n) { return "$" + Number(n || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
function fmtDate(d) {
  if (!d) return "—";
  const dt = new Date(d.length === 10 ? d + "T00:00:00" : d);
  if (isNaN(dt)) return d;
  return dt.toLocaleDateString("ar-u-nu-latn", { year: "numeric", month: "short", day: "numeric" });
}
function fmtMonthShort(m) { return m ? `${m.slice(5, 7)}/${m.slice(2, 4)}` : ""; }
function feeDisplay(fee, effectiveFee, suffix = "") {
  if (effectiveFee !== undefined && effectiveFee !== null && Math.abs(effectiveFee - fee) > 0.001) {
    return `<span style="text-decoration:line-through;color:var(--ink-muted)">${fmtMoney(fee)}</span> ${fmtMoney(effectiveFee)}${suffix}`;
  }
  return fmtMoney(fee) + suffix;
}
// Resizes/compresses an uploaded image client-side (max 500px on the long edge, JPEG
// quality 0.85) before it's sent to the server as a base64 data URL — keeps photos
// small regardless of what the original file looked like.
// Whether a student was actively enrolled in a class on a given date — false for any
// date before they joined, and (if they've since withdrawn) false for any date after
// that too. Used to keep attendance from showing/recording students who weren't
// actually part of the class yet (or anymore) on the date in question.
function isEnrolledOnDate(student, date) {
  const enrolled = String(student.enrolled_at || "").slice(0, 10);
  const withdrawn = student.withdrawn_at ? String(student.withdrawn_at).slice(0, 10) : null;
  if (enrolled && date < enrolled) return false;
  if (withdrawn && date > withdrawn) return false;
  return true;
}
function resizeImageFile(file, maxDim = 500, quality = 0.85) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (e) => {
      const img = new Image();
      img.onload = () => {
        let { width, height } = img;
        if (width > height && width > maxDim) { height = Math.round((height * maxDim) / width); width = maxDim; }
        else if (height > maxDim) { width = Math.round((width * maxDim) / height); height = maxDim; }
        const canvas = document.createElement("canvas");
        canvas.width = width; canvas.height = height;
        canvas.getContext("2d").drawImage(img, 0, 0, width, height);
        resolve(canvas.toDataURL("image/jpeg", quality));
      };
      img.onerror = () => reject(new Error("تعذّرت قراءة الصورة"));
      img.src = e.target.result;
    };
    reader.onerror = () => reject(new Error("تعذّرت قراءة الملف"));
    reader.readAsDataURL(file);
  });
}
function val(id) { return document.getElementById(id).value.trim(); }
// Course delivery type badge (LMS phase 1). Every course created before the type existed
// is on-site, which is also the server default.
function deliveryBadge(mode) {
  return mode === "online"
    ? '<span class="badge badge-info fee-type-badge" title="كورس إلكتروني">🌐 أونلاين</span>'
    : '<span class="badge badge-muted fee-type-badge" title="كورس حضوري">🏫 حضوري</span>';
}
function statCard(label, value, sub = "", tone = "primary") {
  return `<div class="stat-card tone-${tone}"><div class="stat-label">${esc(label)}</div><div class="stat-value mono">${esc(value)}</div>${sub ? `<div class="stat-sub">${esc(sub)}</div>` : ""}</div>`;
}
function emptyState(title, subtitle = "") {
  return `<div class="empty-state"><div class="empty-title">${esc(title)}</div>${subtitle ? `<div class="empty-sub">${esc(subtitle)}</div>` : ""}</div>`;
}

/* ============================== MODAL ============================== */
function openModal(title, bodyHtml, width = 520) {
  const root = document.getElementById("modal-root");
  root.innerHTML = `
    <div class="modal-overlay" id="modal-overlay">
      <div class="modal-box" style="max-width:${width}px">
        <div class="modal-header">
          <h3>${esc(title)}</h3>
          <button class="icon-btn" id="modal-close">✕</button>
        </div>
        <div class="modal-body">${bodyHtml}</div>
      </div>
    </div>`;
  document.getElementById("modal-overlay").addEventListener("click", (e) => { if (e.target.id === "modal-overlay") closeModal(); });
  document.getElementById("modal-close").addEventListener("click", closeModal);
}
function closeModal() { document.getElementById("modal-root").innerHTML = ""; }
function showFormError(msg) {
  const el = document.getElementById("form-error");
  if (!el) return;
  el.textContent = msg;
  el.classList.remove("hidden");
}
function confirmDialog(message, detail, onConfirm, opts) {
  opts = opts || {};
  const label = opts.confirmLabel || "حذف";
  const danger = opts.danger !== false; // default true, matching every existing call site
  openModal("يرجى التأكيد", `
    <p>${esc(message)}</p>
    ${detail ? `<p class="muted small">${esc(detail)}</p>` : ""}
    <div class="modal-actions">
      <button class="btn btn-ghost" id="confirm-cancel">إلغاء</button>
      <button class="${danger ? "btn btn-danger" : "btn btn-primary"}" id="confirm-ok" ${danger ? 'style="background:var(--danger);color:#fff;border:none"' : ""}>${esc(label)}</button>
    </div>`, 400);
  document.getElementById("confirm-cancel").addEventListener("click", closeModal);
  document.getElementById("confirm-ok").addEventListener("click", async () => {
    try { await onConfirm(); closeModal(); } catch (e) { closeModal(); alert(e.message); }
  });
}

/* ============================== ROUTING ============================== */
function renderNav(activeKey) {
  const nav = document.getElementById("nav");
  const items = activeNav().filter((item) => !item.adminOnly || (CURRENT_USER && CURRENT_USER.role === "admin"));
  nav.innerHTML = items.map((item) => `
    <a href="#/${item.key}" class="nav-item ${activeKey === item.key ? "active" : ""}">
      <span class="nav-icon">${item.icon}</span> <span class="nav-label">${item.label}</span>
    </a>`).join("");
}

async function route() {
  const hash = location.hash.replace(/^#\/?/, "");
  const parts = hash.split("/").filter(Boolean);

  // Public route: scanning a student's ID-card QR code must work even when nobody is
  // currently logged in on this device — it always asks for that student's password
  // before showing anything, regardless of any existing session.
  if (parts[0] === "scan" && parts[1]) {
    renderScanLogin(parts[1]);
    return;
  }

  if (!getToken()) { showPublicEntry(); return; }
  const view = parts[0] || defaultViewForRole();
  renderNav(view);
  const main = document.getElementById("main");
  main.innerHTML = '<div class="loading">جارٍ التحميل…</div>';
  try {
    if (CURRENT_USER.role === "teacher") {
      if (view === "teacher-attendance") await renderTeacherAttendance(main);
      else if (view === "teacher-content") await renderContentCourses(main);
      else if (view === "teacher-live") await renderLiveManager(main);
      else if (view === "curriculum" && parts[1]) { renderNav("teacher-content"); await renderCurriculumEditor(main, parts[1]); }
      else if (view === "progress" && parts[1]) { renderNav("teacher-content"); await renderCourseProgress(main, parts[1]); }
      else if (view === "quiz" && parts[1]) { renderNav("teacher-content"); await renderQuizEditor(main, parts[1]); }
      else if (view === "discuss" && parts[1]) { renderNav("teacher-content"); await renderLessonDiscussionPage(main, parts[1]); }
      else if (view === "study-course" && parts[1]) { renderNav("teacher-content"); await renderStudyCourse(main, parts[1], parts[2]); }
      else if (view === "study-deck" && parts[1]) { renderNav("teacher-content"); await renderStudyManageDeck(main, parts[1]); }
      else if (view === "practice-set" && parts[1]) { renderNav("teacher-content"); await renderPracticeSetEditor(main, parts[1]); }
      else if (view === "assignment" && parts[1]) { renderNav("teacher-content"); await renderAssignmentReport(main, parts[1]); }
      else if (view === "teacher-payroll") await renderTeacherPayroll(main);
      else if (view === "teacher-schedule") await renderTeacherSchedule(main);
      else await renderTeacherHome(main);
    } else if (CURRENT_USER.role === "student") {
      if (view === "student-schedule") await renderStudentSchedule(main);
      else if (view === "learn" && parts[1]) await renderStudentCourse(main, parts[1]);
      else if (view === "live") await renderStudentLive(main);
      else if (view === "learn") await renderStudentLearning(main);
      else if (view === "lesson" && parts[1]) { renderNav("learn"); await renderStudentLesson(main, parts[1]); }
      else if (view === "take" && parts[1]) { renderNav("learn"); await renderStudentQuiz(main, parts[1]); }
      else if (view === "study" && parts[1] === "review") await renderStudyReview(main, parts[2]);
      else if (view === "study" && parts[1] === "deck" && parts[2]) await renderStudyDeck(main, parts[2]);
      else if (view === "study" && parts[1] === "practice" && parts[2]) await renderPracticeTake(main, parts[2]);
      else if (view === "study" && parts[1] === "assignment" && parts[2]) await renderAssignmentStudent(main, parts[2], parts[3]);
      else if (view === "study") await renderStudyHome(main);
      else if (view === "student-fees") await renderStudentFees(main);
      else await renderStudentHome(main);
    } else if (view === "dashboard") await renderDashboard(main);
    else if (view === "students" && parts[1]) await renderStudentDetail(main, parts[1]);
    else if (view === "students") await renderStudents(main);
    else if (view === "teachers") await renderTeachers(main);
    else if (view === "courses") await renderCourses(main);
    else if (view === "content") await renderContentCourses(main);
    else if (view === "live-admin") await renderLiveManager(main);
    else if (view === "curriculum" && parts[1]) { renderNav("content"); await renderCurriculumEditor(main, parts[1]); }
    else if (view === "progress" && parts[1]) { renderNav("content"); await renderCourseProgress(main, parts[1]); }
    else if (view === "quiz" && parts[1]) { renderNav("content"); await renderQuizEditor(main, parts[1]); }
    else if (view === "discuss" && parts[1]) { renderNav("content"); await renderLessonDiscussionPage(main, parts[1]); }
    else if (view === "study-course" && parts[1]) { renderNav("content"); await renderStudyCourse(main, parts[1], parts[2]); }
    else if (view === "study-deck" && parts[1]) { renderNav("content"); await renderStudyManageDeck(main, parts[1]); }
    else if (view === "practice-set" && parts[1]) { renderNav("content"); await renderPracticeSetEditor(main, parts[1]); }
    else if (view === "assignment" && parts[1]) { renderNav("content"); await renderAssignmentReport(main, parts[1]); }
    else if (view === "classes" && parts[1]) await renderClassDetail(main, parts[1]);
    else if (view === "classes") await renderClasses(main);
    else if (view === "schedule") await renderSchedule(main);
    else if (view === "attendance") await renderAttendance(main);
    else if (view === "payments") await renderPayments(main);
    else if (view === "teacher-payments") await renderTeacherPayments(main);
    else if (view === "marketing") await renderMarketing(main, parts[1], parts[2]);
    else if (view === "accounts") await renderAccounts(main);
    else if (view === "users") await renderUsers(main);
    else if (view === "audit") await renderAudit(main);
    else if (view === "archive") await renderArchive(main);
    else await renderDashboard(main);
  } catch (e) {
    if (e.isAuth) { showLogin(); return; }
    main.innerHTML = emptyState("حدث خطأ ما", e.message);
  }
}
window.addEventListener("hashchange", route);

/* ============================== DASHBOARD ============================== */
async function renderDashboard(main) {
  const d = await api("/dashboard");
  main.innerHTML = `
    <div class="section-header"><div><div class="eyebrow">نظرة عامة</div><h2>لوحة التحكم</h2></div></div>
    <div class="stat-grid">
      ${statCard("الطلاب", d.students, `${d.activeStudents} نشط`)}
      ${statCard("المعلمون", d.teachers)}
      ${statCard("الكورسات", d.courses)}
      ${statCard("الفصول", d.classes)}
      ${statCard("إيرادات هذا الشهر", fmtMoney(d.monthRevenue), "", "success")}
      ${statCard("الرصيد المستحق", fmtMoney(d.outstanding), "", d.outstanding > 0 ? "danger" : "success")}
    </div>
    <div class="grid-2">
      <div class="card" style="flex:2 1 380px">
        <div class="card-header-row"><h3>آخر الدفعات</h3><a href="#/payments" class="btn btn-ghost btn-sm">عرض الكل ←</a></div>
        ${d.recentPayments.length === 0 ? emptyState("لا توجد دفعات مسجلة بعد") : `
        <table class="table"><thead><tr><th>الطالب</th><th>التاريخ</th><th style="text-align:end">المبلغ</th></tr></thead>
        <tbody>${d.recentPayments.map((p) => `<tr><td>${esc(p.student_name)}</td><td class="mono">${fmtDate(p.date)}</td><td class="mono" style="text-align:end">${fmtMoney(p.amount)}</td></tr>`).join("")}</tbody></table>`}
      </div>
      <div class="card dark" style="flex:1 1 240px">
        <div class="eyebrow light">حضور اليوم</div>
        <div class="big-num mono">${d.todayAttendance === null ? "—" : d.todayAttendance + "%"}</div>
        <div class="muted light" style="margin-bottom:16px">${d.todayAttendance === null ? "لم يتم تسجيل الحضور اليوم" : "تم تسجيلهم حاضرين اليوم"}</div>
        <a href="#/attendance" class="btn btn-accent">تسجيل الحضور ←</a>
      </div>
    </div>`;
}

/* ============================== STUDENTS ============================== */
async function renderStudents(main) {
  const [students, allClasses] = await Promise.all([api("/students"), api("/classes")]);
  main.innerHTML = `
    <div class="section-header">
      <div><div class="eyebrow">${students.length} طالب مسجل</div><h2>الطلاب</h2></div>
      <div class="actions">
        <input type="text" id="search" class="search-input" placeholder="بحث عن طالب…" />
        <select id="filter-status">
          <option value="">الحالة: الجميع</option>
          <option value="active">نشط</option>
          <option value="inactive">غير نشط</option>
        </select>
        <select id="filter-class">
          <option value="">الفصل: الجميع</option>
          ${allClasses.map((c) => `<option value="${c.id}">${esc(c.name)}</option>`).join("")}
        </select>
        <button class="btn btn-primary" id="add-student">+ إضافة طالب</button>
      </div>
    </div>
    <div class="card no-pad">
      <table class="table"><thead><tr><th>#</th><th>الاسم</th><th>الهاتف</th><th>الفصول</th><th style="text-align:end">الرصيد</th><th>الحالة</th><th></th></tr></thead>
      <tbody id="tbody"></tbody></table>
    </div>`;

  function draw(list) {
    const body = document.getElementById("tbody");
    if (list.length === 0) { body.innerHTML = `<tr><td colspan="7">${emptyState("لا يوجد طلاب مطابقون")}</td></tr>`; return; }
    body.innerHTML = list.map((s, i) => `
      <tr class="clickable" data-id="${s.id}">
        <td class="rowno">${String(i + 1).padStart(2, "0")}</td>
        <td class="strong">${esc(s.name)} ${s.discountLabel ? `<span class="badge badge-accent fee-type-badge" title="خصم خاص">خصم ${s.discountLabel}</span>` : ""}</td>
        <td class="mono">${esc(s.phone)}</td>
        <td>${s.classCount}</td>
        <td class="mono" style="text-align:end"><span class="${s.balance > 0 ? "text-danger" : "text-success"}">${fmtMoney(s.balance)}</span></td>
        <td><span class="badge ${s.status === "inactive" ? "badge-muted" : "badge-success"}">${s.status === "inactive" ? "غير نشط" : "نشط"}</span></td>
        <td style="text-align:end"><button class="icon-btn edit-btn" data-id="${s.id}">✎</button><button class="icon-btn del-btn" data-id="${s.id}">🗑</button></td>
      </tr>`).join("");

    body.querySelectorAll("tr.clickable").forEach((tr) => tr.addEventListener("click", (e) => {
      if (e.target.closest(".edit-btn") || e.target.closest(".del-btn")) return;
      location.hash = "#/students/" + tr.dataset.id;
    }));
    body.querySelectorAll(".edit-btn").forEach((b) => b.addEventListener("click", (e) => {
      e.stopPropagation();
      openStudentForm(list.find((s) => s.id == b.dataset.id), () => renderStudents(main));
    }));
    body.querySelectorAll(".del-btn").forEach((b) => b.addEventListener("click", (e) => {
      e.stopPropagation();
      const s = list.find((x) => x.id == b.dataset.id);
      confirmDialog(`أرشفة ${s.name}؟`, "سيختفي من قوائم الطلاب والفصول ولن يستطيع تسجيل الدخول، مع الاحتفاظ الكامل بمدفوعاته وحضوره ونتائجه في السجلات المالية والتاريخية.", async () => {
        await api("/students/" + s.id, { method: "DELETE" });
        renderStudents(main);
      }, { confirmLabel: "أرشفة" });
    }));
  }

  function applyFilters() {
    const q = document.getElementById("search").value.toLowerCase();
    const status = document.getElementById("filter-status").value;
    const classId = document.getElementById("filter-class").value;
    draw(students.filter((s) => {
      if (q && !(s.name + s.phone + (s.email || "")).toLowerCase().includes(q)) return false;
      if (status && s.status !== status) return false;
      if (classId && !(s.classIds || []).some((id) => String(id) === classId)) return false;
      return true;
    }));
  }

  draw(students);
  document.getElementById("search").addEventListener("input", applyFilters);
  document.getElementById("filter-status").addEventListener("change", applyFilters);
  document.getElementById("filter-class").addEventListener("change", applyFilters);
  document.getElementById("add-student").addEventListener("click", () => openStudentForm(null, () => renderStudents(main)));
}

function showGeneratedAccountModal(account, roleLabel) {
  if (!account) return;
  openModal("تم إنشاء حساب دخول", `
    <p class="small" style="margin-bottom:14px">أُنشئ حساب دخول تلقائيًا لهذا ${roleLabel}. شاركه معه — لن تظهر كلمة المرور مرة أخرى بعد إغلاق هذه النافذة.</p>
    <div class="field"><label>اسم المستخدم</label><input readonly value="${esc(account.username)}" onclick="this.select()" /></div>
    <div class="field"><label>كلمة المرور الافتراضية</label><input readonly value="${esc(account.password)}" onclick="this.select()" /></div>
    <div class="field-hint">يمكنه تغيير كلمة المرور بنفسه لاحقًا من "تغيير كلمة المرور" بعد تسجيل الدخول.</div>
    <div class="modal-actions"><button class="btn btn-primary" id="ok-btn">تم</button></div>
  `, 440);
  document.getElementById("ok-btn").addEventListener("click", closeModal);
}

async function openStudentForm(student, onSaved) {
  // Refetch the full record when editing — the list view (where this is often opened
  // from) omits heavier fields like the photo to keep that page light.
  if (student && student.id) {
    try { student = await api("/students/" + student.id); } catch (e) { /* fall back to what we already have */ }
  }
  const s = student || {};
  const discountType = s.discount_type || "none";
  const discountScope = s.discount_scope || "always";
  const isSingleMonth = discountScope === "range" && s.discount_start_month && s.discount_start_month === s.discount_end_month;
  const scopeSelectValue = discountScope !== "range" ? "always" : (isSingleMonth ? "single" : "range");
  let currentPhotoData = s.photo || null;

  openModal(student ? "تعديل بيانات الطالب" : "إضافة طالب", `
    <div class="field">
      <label>الصورة الشخصية</label>
      <div style="display:flex;align-items:center;gap:14px">
        <div id="photo-preview" style="width:72px;height:72px;border-radius:10px;overflow:hidden;background:var(--surface-alt);flex-shrink:0;display:flex;align-items:center;justify-content:center;border:1px solid var(--border)">
          ${currentPhotoData ? `<img src="${currentPhotoData}" style="width:100%;height:100%;object-fit:cover" />` : '<span style="font-size:22px">👤</span>'}
        </div>
        <div>
          <input type="file" id="f-photo" accept="image/*" />
          ${currentPhotoData ? '<button type="button" class="btn btn-sm btn-ghost" id="remove-photo-btn" style="margin-top:6px">إزالة الصورة</button>' : ""}
        </div>
      </div>
    </div>
    <div class="form-grid-2">
      <div class="field"><label>الاسم الكامل *</label><input id="f-name" value="${esc(s.name || "")}" /></div>
      <div class="field"><label>الحالة</label><select id="f-status"><option value="active" ${s.status !== "inactive" ? "selected" : ""}>نشط</option><option value="inactive" ${s.status === "inactive" ? "selected" : ""}>غير نشط</option></select></div>
      <div class="field"><label>رقم الهاتف *</label><input id="f-phone" value="${esc(s.phone || "")}" /></div>
      <div class="field"><label>رقم هاتف إضافي</label><input id="f-phone2" value="${esc(s.phone2 || "")}" /></div>
      <div class="field"><label>البريد الإلكتروني</label><input type="email" id="f-email" value="${esc(s.email || "")}" /></div>
      <div class="field"><label>تاريخ التسجيل</label><input type="date" id="f-enroll" value="${esc(s.enroll_date || todayISO())}" /></div>
      <div class="field"><label>تاريخ الميلاد</label><input type="date" id="f-dob" value="${esc(s.date_of_birth || "")}" /></div>
      <div class="field"><label>اسم ولي الأمر</label><input id="f-guardian" value="${esc(s.guardian_name || "")}" /></div>
      <div class="field"><label>هاتف ولي الأمر</label><input id="f-guardian-phone" value="${esc(s.guardian_phone || "")}" /></div>
    </div>
    <div class="field"><label>العنوان</label><input id="f-address" value="${esc(s.address || "")}" /></div>
    <div class="form-grid-2">
      <div class="field"><label>خصم خاص</label>
        <select id="f-discount-type">
          <option value="none" ${discountType === "none" ? "selected" : ""}>بدون خصم</option>
          <option value="percent" ${discountType === "percent" ? "selected" : ""}>نسبة مئوية %</option>
          <option value="fixed" ${discountType === "fixed" ? "selected" : ""}>مبلغ ثابت $</option>
        </select>
      </div>
      <div class="field discount-dependent ${discountType === "none" ? "hidden" : ""}" id="discount-value-field">
        <label id="discount-value-label">${discountType === "percent" ? "نسبة الخصم %" : "قيمة الخصم $"}</label>
        <input type="number" step="0.01" min="0" id="f-discount-value" value="${s.discount_value || 0}" />
      </div>
    </div>
    <div class="field discount-dependent ${discountType === "none" ? "hidden" : ""}" id="discount-scope-field">
      <label>مدة الخصم</label>
      <select id="f-discount-scope">
        <option value="always" ${scopeSelectValue === "always" ? "selected" : ""}>دائم</option>
        <option value="single" ${scopeSelectValue === "single" ? "selected" : ""}>شهر واحد فقط</option>
        <option value="range" ${scopeSelectValue === "range" ? "selected" : ""}>عدة أشهر</option>
      </select>
    </div>
    <div class="field discount-dependent ${discountType === "none" || scopeSelectValue !== "single" ? "hidden" : ""}" id="discount-single-field">
      <label>الشهر</label>
      <input type="month" id="f-discount-single-month" value="${esc(s.discount_start_month || todayISO().slice(0, 7))}" />
    </div>
    <div class="form-grid-2 discount-dependent ${discountType === "none" || scopeSelectValue !== "range" ? "hidden" : ""}" id="discount-range-fields">
      <div class="field"><label>من شهر</label><input type="month" id="f-discount-start" value="${esc(s.discount_start_month || todayISO().slice(0, 7))}" /></div>
      <div class="field"><label>إلى شهر</label><input type="month" id="f-discount-end" value="${esc(s.discount_end_month || "")}" /></div>
    </div>
    <div class="field-hint" id="discount-hint" style="margin:-6px 0 12px"></div>
    <div class="field"><label>ملاحظات</label><textarea id="f-notes">${esc(s.notes || "")}</textarea></div>
    <div id="form-error" class="error-text hidden"></div>
    <div class="modal-actions"><button class="btn btn-ghost" id="cancel-btn">إلغاء</button><button class="btn btn-primary" id="save-btn">حفظ الطالب</button></div>
  `, 640);

  const photoPreview = document.getElementById("photo-preview");
  document.getElementById("f-photo").addEventListener("change", async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    try {
      currentPhotoData = await resizeImageFile(file);
      photoPreview.innerHTML = `<img src="${currentPhotoData}" style="width:100%;height:100%;object-fit:cover" />`;
    } catch (err) { showFormError(err.message); }
  });
  const removePhotoBtn = document.getElementById("remove-photo-btn");
  if (removePhotoBtn) removePhotoBtn.addEventListener("click", () => {
    currentPhotoData = null;
    photoPreview.innerHTML = '<span style="font-size:22px">👤</span>';
    removePhotoBtn.remove();
  });

  const discountTypeSelect = document.getElementById("f-discount-type");
  const discountScopeSelect = document.getElementById("f-discount-scope");
  const hintEl = document.getElementById("discount-hint");

  function updateDiscountUI() {
    const isNone = discountTypeSelect.value === "none";
    document.querySelectorAll(".discount-dependent").forEach((el) => el.classList.toggle("hidden", isNone));
    document.getElementById("discount-value-label").textContent = discountTypeSelect.value === "percent" ? "نسبة الخصم %" : "قيمة الخصم $";
    if (isNone) { hintEl.textContent = ""; return; }
    const scope = discountScopeSelect.value;
    document.getElementById("discount-single-field").classList.toggle("hidden", scope !== "single");
    document.getElementById("discount-range-fields").classList.toggle("hidden", scope !== "range");
    hintEl.textContent = scope === "always"
      ? "يُطبَّق هذا الخصم دائمًا على كل رسم يُحتسب على هذا الطالب (كل شهر في الكورسات الشهرية، أو مرة واحدة في كورسات الرسوم الثابتة)."
      : "يُطبَّق هذا الخصم فقط على الأشهر المحددة — الأشهر الأخرى تُحتسب بسعرها الكامل. لا يُطبَّق على كورسات الرسوم لمرة واحدة عند اختيار مدة محددة.";
  }
  discountTypeSelect.addEventListener("change", updateDiscountUI);
  discountScopeSelect.addEventListener("change", updateDiscountUI);
  updateDiscountUI();

  document.getElementById("cancel-btn").addEventListener("click", closeModal);
  document.getElementById("save-btn").addEventListener("click", async () => {
    const payload = {
      name: val("f-name"), phone: val("f-phone"), phone2: val("f-phone2"), email: val("f-email"),
      address: val("f-address"), guardianName: val("f-guardian"), guardianPhone: val("f-guardian-phone"),
      enrollDate: val("f-enroll"), dateOfBirth: val("f-dob"), notes: val("f-notes"), status: val("f-status"), photo: currentPhotoData,
      discountType: discountTypeSelect.value, discountValue: val("f-discount-value") || 0,
      discountScope: "always", discountStartMonth: null, discountEndMonth: null,
    };
    if (discountTypeSelect.value !== "none") {
      const scope = discountScopeSelect.value;
      if (scope === "single") {
        const m = val("f-discount-single-month");
        if (!m) return showFormError("يجب اختيار الشهر");
        payload.discountScope = "range";
        payload.discountStartMonth = m;
        payload.discountEndMonth = m;
      } else if (scope === "range") {
        const startM = val("f-discount-start");
        const endM = val("f-discount-end");
        if (!startM) return showFormError("يجب اختيار شهر البداية");
        payload.discountScope = "range";
        payload.discountStartMonth = startM;
        payload.discountEndMonth = endM || startM;
      }
    }
    if (!payload.name || !payload.phone) return showFormError("الاسم ورقم الهاتف مطلوبان");
    try {
      if (student) {
        const res = await api("/students/" + student.id, { method: "PUT", body: JSON.stringify(payload) });
        closeModal();
        onSaved();
        // Reactivating a student issues a brand-new login — surface it the same way a
        // newly-added student's is. Deactivating just confirms the login was revoked.
        if (res.account) showGeneratedAccountModal(res.account, "الطالب");
        else if (res.accountRemoved) {
          openModal("تم إيقاف حساب الدخول", `
            <p class="small">تم تحويل الطالب إلى <strong>غير نشط</strong>، وحُذف حساب الدخول الخاص به فلم يعد بإمكانه تسجيل الدخول.</p>
            <p class="small muted">كل بياناته (الفصول، الحضور، المدفوعات، النتائج) محفوظة كما هي. عند إعادة تنشيطه سيُنشأ له حساب جديد بكلمة مرور جديدة.</p>
            <div class="modal-actions"><button class="btn btn-primary" id="ok-btn">تم</button></div>
          `, 440);
          document.getElementById("ok-btn").addEventListener("click", closeModal);
        }
        return;
      }
      const res = await api("/students", { method: "POST", body: JSON.stringify(payload) });
      closeModal();
      onSaved();
      showGeneratedAccountModal(res.account, "الطالب");
    } catch (e) { showFormError(e.message); }
  });
}

function renderMonthlyStrip(c) {
  if (!c.monthlyStatus.length) return `<div class="small muted" style="margin-top:6px">لا توجد بيانات اشتراك بعد</div>`;
  const chips = c.monthlyStatus.map((m) => `<span class="month-chip ${m.status}" title="${m.month} · ${fmtMoney(m.amountDue)}">${fmtMonthShort(m.month)}</span>`).join("");
  const nextDue = c.monthlyStatus.find((m) => m.status !== "paid");
  const remaining = nextDue ? Math.max(0, nextDue.amountDue - nextDue.paidAmount) : 0;
  return `
    <div class="monthly-strip">${chips}</div>
    ${nextDue
      ? `<button class="btn btn-sm btn-outline pay-month-btn" data-class="${c.id}" data-month="${nextDue.month}" data-fee="${remaining}" style="margin-top:8px">+ تسجيل دفعة ${fmtMonthShort(nextDue.month)} (${fmtMoney(remaining)})</button>`
      : `<div class="small text-success" style="margin-top:6px">جميع الأشهر مسددة ✓</div>`}`;
}

function renderCompletionsCard(completions) {
  return `
    <div class="card" style="margin-top:20px">
      <h3>الكورسات المُنجزة</h3>
      ${completions.length === 0 ? emptyState("لا توجد كورسات مُنجزة بعد") : `
      <table class="table"><thead><tr><th>الفصل</th><th>الكورس</th><th>تاريخ الإغلاق</th><th style="text-align:end">النتيجة</th></tr></thead>
      <tbody>${completions.map((c) => `<tr><td class="strong">${esc(c.class_name)}</td><td class="muted small">${esc(c.course_name || "—")}</td><td class="mono">${fmtDate(c.closed_at)}</td><td style="text-align:end"><span class="badge ${c.result === "passed" ? "badge-success" : "badge-danger"}">${c.result === "passed" ? "نجاح" : "فشل"}</span></td></tr>`).join("")}</tbody></table>`}
    </div>`;
}

function renderNotesCard(notes, opts) {
  opts = opts || {};
  return `
    <div class="card" style="margin-top:20px">
      <div class="card-header-row"><h3>ملاحظات المعلمين وسجل التقدم</h3>${opts.canAdd ? '<button class="btn btn-sm" id="add-note-btn">+ إضافة ملاحظة</button>' : ""}</div>
      ${notes.length === 0 ? emptyState("لا توجد ملاحظات بعد") : notes.map((n) => `
        <div class="mini-row">
          <div class="card-header-row" style="margin-bottom:4px">
            <div class="muted small">${esc(n.class_name || "ملاحظة عامة")}${n.course_name ? " · " + esc(n.course_name) : ""} — ${esc(n.teacher_name || "الإدارة")}</div>
            <div class="mono muted small">${fmtDate(n.created_at)}</div>
          </div>
          <div class="small">${esc(n.note)}</div>
          ${opts.canDelete ? `<button class="icon-btn del-note-btn" data-id="${n.id}" style="margin-top:4px">🗑</button>` : ""}
        </div>`).join("")}
    </div>`;
}

function renderExamResultsCard(examResults) {
  return `
    <div class="card" style="margin-top:20px">
      <h3>نتائج الامتحانات</h3>
      ${examResults.length === 0 ? emptyState("لا توجد نتائج امتحانات بعد") : `
      <table class="table"><thead><tr><th>الامتحان</th><th>الفصل</th><th>التاريخ</th><th style="text-align:end">الدرجة</th></tr></thead>
      <tbody>${examResults.map((e) => {
        const hasScore = e.score !== null && e.score !== undefined;
        const pct = hasScore && e.total_marks > 0 ? Math.round((e.score / e.total_marks) * 100) : null;
        return `<tr>
          <td class="strong">${esc(e.title)}${e.note ? `<div class="muted small">${esc(e.note)}</div>` : ""}</td>
          <td class="muted small">${esc(e.class_name)}</td>
          <td class="mono">${fmtDate(e.exam_date)}</td>
          <td style="text-align:end">${hasScore ? `<span class="mono">${e.score}/${e.total_marks}</span> <span class="badge ${pct >= 50 ? "badge-success" : "badge-danger"}">${pct}%</span>` : '<span class="muted small">لم تُدخل بعد</span>'}</td>
        </tr>`;
      }).join("")}</tbody></table>`}
    </div>`;
}

async function renderStudentDetail(main, id) {
  const s = await api("/students/" + id);
  const isAdmin = CURRENT_USER.role === "admin";
  main.innerHTML = `
    <a href="#/students" class="back-link">← العودة إلى الطلاب</a>
    <div class="detail-header">
      <div style="display:flex; gap:16px; align-items:flex-start; flex:2 1 300px">
        <div style="width:76px;height:76px;border-radius:12px;overflow:hidden;background:var(--surface-alt);flex-shrink:0;display:flex;align-items:center;justify-content:center;border:1px solid var(--border)">
          ${s.photo ? `<img src="${s.photo}" style="width:100%;height:100%;object-fit:cover" />` : '<span style="font-size:28px">👤</span>'}
        </div>
        <div>
          <div class="eyebrow">ملف الطالب</div>
          <h2>${esc(s.name)} ${s.discountLabel ? `<span class="badge badge-accent fee-type-badge">خصم خاص ${s.discountLabel}</span>` : ""}</h2>
          <div class="contact-line">
            <span class="mono">📞 ${esc(s.phone)}</span>
            ${s.email ? `<span>✉ ${esc(s.email)}</span>` : ""}
            ${s.address ? `<span>📍 ${esc(s.address)}</span>` : ""}
          </div>
          ${(s.guardian_name || s.guardian_phone) ? `<div class="muted small" style="margin-top:6px">ولي الأمر: ${esc(s.guardian_name || "")} ${s.guardian_phone ? "· " + esc(s.guardian_phone) : ""}</div>` : ""}
          ${s.notes ? `<div class="notes-box">${esc(s.notes)}</div>` : ""}
          ${isAdmin ? `<button class="btn btn-sm btn-outline" id="print-card-btn" style="margin-top:10px">🪪 طباعة بطاقة الطالب</button>` : ""}
        </div>
      </div>
      <div class="stat-grid compact">
        ${statCard("الإجمالي المستحق", fmtMoney(s.due))}
        ${statCard("الإجمالي المدفوع", fmtMoney(s.paid), "", "success")}
        ${statCard("الرصيد", fmtMoney(s.balance), "", s.balance > 0 ? "danger" : "success")}
        ${statCard("نسبة الحضور", s.attendancePct === null ? "—" : s.attendancePct + "%")}
      </div>
    </div>
    <div class="grid-2">
      <div class="card">
        <h3>الفصول المسجل بها</h3>
        ${s.classes.length === 0 ? emptyState("غير مسجل في أي فصل") : s.classes.map((c) => `
          <div class="mini-row">
            <div class="strong">${esc(c.name)} ${deliveryBadge(c.course_delivery_mode)}${c.fee_type === "monthly" ? '<span class="badge badge-accent fee-type-badge">اشتراك شهري</span>' : ""}${c.status === "closed" ? '<span class="badge badge-muted fee-type-badge">مغلق</span>' : ""}${c.withdrawn_at ? `<span class="badge badge-danger fee-type-badge" title="منسحب بتاريخ ${fmtDate(c.withdrawn_at)}">منسحب</span>` : ""}</div>
            <div class="muted small">${esc(c.course_name || "—")} · ${esc(c.teacher_name || "غير محدد")} · ${c.fee_type === "monthly" ? feeDisplay(c.fee, c.effectiveFee, " / شهريًا") : feeDisplay(c.fee, c.effectiveFee)}</div>
            <div class="muted small">تاريخ التسجيل في الفصل: <span class="mono">${fmtDate(c.enrolled_at)}</span> ${c.status === "closed" ? "" : `<button class="icon-btn edit-enroll-btn" data-class="${c.id}" data-date="${String(c.enrolled_at).slice(0, 10)}" title="تعديل تاريخ التسجيل">✎</button>`}</div>
            <div class="small course-discount-line">${c.courseDiscount
              ? `<span class="badge badge-accent">خصم هذا الكورس: ${esc(c.courseDiscount.label || "")}</span>`
              : s.discountLabel
                ? `<span class="muted">يُطبّق الخصم العام للطالب: ${esc(s.discountLabel)}</span>`
                : `<span class="muted">لا يوجد خصم على هذا الكورس</span>`}</div>
            ${c.monthlyStatus ? renderMonthlyStrip(c) : ""}
            <div class="class-card-actions">
              <button class="btn btn-sm btn-outline print-invoice-btn" data-class="${c.id}" data-class-name="${esc(c.name)}" data-course-name="${esc(c.course_name || "")}">🖨 طباعة فاتورة</button>
              ${c.course_id ? `<button class="btn btn-sm btn-outline course-discount-btn" data-class="${c.id}">٪ خصم الكورس</button>` : ""}
            </div>
          </div>`).join("")}
      </div>
      <div class="card">
        <div class="card-header-row"><h3>سجل الدفعات</h3><button class="btn btn-sm" id="add-payment">+ تسجيل دفعة</button></div>
        ${s.payments.length === 0 ? emptyState("لا توجد دفعات مسجلة") : `
        <table class="table"><thead><tr><th>التاريخ</th><th>الفصل / الشهر</th><th>طريقة الدفع</th><th style="text-align:end">المبلغ</th><th></th></tr></thead>
        <tbody>${s.payments.map((p) => {
          const cls = s.classes.find((c) => c.id === p.class_id);
          return `<tr><td class="mono">${fmtDate(p.date)}</td><td class="muted small">${cls ? esc(cls.name) + (p.month ? " · " : "") : ""}${p.month ? fmtMonthShort(p.month) : cls ? "" : "—"}</td><td>${esc(p.method || "")}</td><td class="mono" style="text-align:end">${fmtMoney(p.amount)}</td>
            <td style="text-align:end;white-space:nowrap"><button class="icon-btn pay-edit-btn" data-id="${p.id}" title="تعديل" aria-label="تعديل الدفعة">✎</button><button class="icon-btn pay-del-btn" data-id="${p.id}" title="حذف" aria-label="حذف الدفعة">🗑</button></td></tr>`;
        }).join("")}</tbody></table>`}
      </div>
    </div>
    ${renderCompletionsCard(s.completions)}
    ${renderNotesCard(s.teacherNotes, { canAdd: true, canDelete: true })}
    ${renderExamResultsCard(s.examResults)}
    <div id="online-progress-slot"></div>`;
  loadStudentOnlineProgress(s.id); // LMS: online-course progress card (public/js/lms.js)

  document.getElementById("add-note-btn").addEventListener("click", () => {
    openAddNoteForm(s.id, s.classes, () => renderStudentDetail(main, id));
  });
  main.querySelectorAll(".del-note-btn").forEach((b) => b.addEventListener("click", () => {
    confirmDialog("حذف هذه الملاحظة؟", "", async () => {
      await api(`/students/${s.id}/notes/${b.dataset.id}`, { method: "DELETE" });
      renderStudentDetail(main, id);
    });
  }));
  document.getElementById("add-payment").addEventListener("click", () => {
    openPaymentForm({ fixed: true, studentId: s.id, studentName: s.name }, () => renderStudentDetail(main, id));
  });
  main.querySelectorAll(".pay-edit-btn").forEach((b) => b.addEventListener("click", () => {
    const p = s.payments.find((x) => String(x.id) === b.dataset.id);
    openPaymentForm({ fixed: true, studentId: s.id, studentName: s.name, classId: p.class_id, month: p.month, payment: p }, () => renderStudentDetail(main, id));
  }));
  main.querySelectorAll(".pay-del-btn").forEach((b) => b.addEventListener("click", () => {
    const p = s.payments.find((x) => String(x.id) === b.dataset.id);
    confirmDialog("حذف سجل هذه الدفعة؟", `${fmtMoney(p.amount)} بتاريخ ${fmtDate(p.date)} — يُعاد حساب الرصيد ويُسجَّل الحذف في سجل العمليات.`, async () => {
      await api("/payments/" + p.id, { method: "DELETE" });
      renderStudentDetail(main, id);
    });
  }));
  main.querySelectorAll(".edit-enroll-btn").forEach((b) => b.addEventListener("click", () => {
    openEnrollDateForm(b.dataset.class, s.id, b.dataset.date, () => renderStudentDetail(main, id));
  }));
  main.querySelectorAll(".pay-month-btn").forEach((b) => b.addEventListener("click", () => {
    openPaymentForm({ fixed: true, studentId: s.id, studentName: s.name, classId: b.dataset.class, month: b.dataset.month, amount: b.dataset.fee }, () => renderStudentDetail(main, id));
  }));
  main.querySelectorAll(".print-invoice-btn").forEach((b) => b.addEventListener("click", () => {
    openInvoiceForm(s.id, s.name, b.dataset.class, b.dataset.className, b.dataset.courseName);
  }));
  main.querySelectorAll(".course-discount-btn").forEach((b) => b.addEventListener("click", () => {
    const cls = s.classes.find((c) => String(c.id) === b.dataset.class);
    if (cls) openCourseDiscountForm(s, cls, () => renderStudentDetail(main, id));
  }));
  const printCardBtn = document.getElementById("print-card-btn");
  if (printCardBtn) printCardBtn.addEventListener("click", () => printStudentCard(s));
}

/* ============================== TEACHERS ============================== */
async function renderTeachers(main) {
  const teachers = await api("/teachers");
  main.innerHTML = `
    <div class="section-header">
      <div><div class="eyebrow">${teachers.length} في الطاقم</div><h2>المعلمون</h2></div>
      <div class="actions"><input class="search-input" id="search" placeholder="بحث عن معلم…" /><button class="btn btn-primary" id="add-teacher">+ إضافة معلم</button></div>
    </div>
    <div class="card no-pad"><table class="table"><thead><tr><th>#</th><th>الاسم</th><th>الهاتف</th><th>التخصص</th><th style="text-align:end">الفصول</th><th style="text-align:end">المتبقي</th><th>الحالة</th><th></th></tr></thead><tbody id="tbody"></tbody></table></div>`;

  function draw(list) {
    const body = document.getElementById("tbody");
    body.innerHTML = list.length === 0 ? `<tr><td colspan="8">${emptyState("لا يوجد معلمون")}</td></tr>` : list.map((t, i) => `
      <tr><td class="rowno">${String(i + 1).padStart(2, "0")}</td><td class="strong">${esc(t.name)}</td><td class="mono">${esc(t.phone)}</td><td>${esc(t.specialty || "—")}</td>
      <td style="text-align:end">${t.classCount}</td>
      <td class="mono" style="text-align:end"><span class="${t.remaining > 0 ? "text-danger" : "text-success"}">${fmtMoney(t.remaining)}</span></td>
      <td><span class="badge ${t.status === "inactive" ? "badge-muted" : "badge-success"}">${t.status === "inactive" ? "غير نشط" : "نشط"}</span></td>
      <td style="text-align:end">
        <button class="btn btn-sm btn-outline pay-teacher-btn" data-id="${t.id}" data-name="${esc(t.name)}">+ دفع راتب</button>
        <button class="icon-btn edit-btn" data-id="${t.id}">✎</button><button class="icon-btn del-btn" data-id="${t.id}">🗑</button>
      </td></tr>`).join("");
    body.querySelectorAll(".edit-btn").forEach((b) => b.addEventListener("click", () => openTeacherForm(list.find((x) => x.id == b.dataset.id), () => renderTeachers(main))));
    body.querySelectorAll(".pay-teacher-btn").forEach((b) => b.addEventListener("click", () => {
      openTeacherPaymentForm({ teacherId: b.dataset.id, teacherName: b.dataset.name }, () => renderTeachers(main));
    }));
    body.querySelectorAll(".del-btn").forEach((b) => b.addEventListener("click", () => {
      const t = list.find((x) => x.id == b.dataset.id);
      confirmDialog(`أرشفة ${t.name}؟`, "سيختفي من قوائم المعلمين ولن يستطيع تسجيل الدخول، مع الاحتفاظ الكامل بسجل رواتبه والحصص التي أعطاها.", async () => { await api("/teachers/" + t.id, { method: "DELETE" }); renderTeachers(main); }, { confirmLabel: "أرشفة" });
    }));
  }
  draw(teachers);
  document.getElementById("search").addEventListener("input", (e) => { const q = e.target.value.toLowerCase(); draw(teachers.filter((t) => (t.name + t.phone + (t.specialty || "")).toLowerCase().includes(q))); });
  document.getElementById("add-teacher").addEventListener("click", () => openTeacherForm(null, () => renderTeachers(main)));
}

function openTeacherForm(t, onSaved) {
  t = t || {};
  openModal(t.id ? "تعديل بيانات المعلم" : "إضافة معلم", `
    <div class="form-grid-2">
      <div class="field"><label>الاسم الكامل *</label><input id="f-name" value="${esc(t.name || "")}" /></div>
      <div class="field"><label>الحالة</label><select id="f-status"><option value="active" ${t.status !== "inactive" ? "selected" : ""}>نشط</option><option value="inactive" ${t.status === "inactive" ? "selected" : ""}>غير نشط</option></select></div>
      <div class="field"><label>الهاتف *</label><input id="f-phone" value="${esc(t.phone || "")}" /></div>
      <div class="field"><label>البريد الإلكتروني</label><input type="email" id="f-email" value="${esc(t.email || "")}" /></div>
      <div class="field"><label>التخصص</label><input id="f-specialty" value="${esc(t.specialty || "")}" placeholder="مثال: الرياضيات" /></div>
      <div class="field"><label>تاريخ التعيين</label><input type="date" id="f-hire" value="${esc(t.hire_date || todayISO())}" /></div>
    </div>
    <div class="field-hint" style="margin-bottom:12px">أجر المعلم يُحدَّد من صفحة كل فصل على حدة (ميزانية شهرية لكل فصل تُقسَّم على عدد حصصه)، وليس من هنا.</div>
    <div id="form-error" class="error-text hidden"></div>
    <div class="modal-actions"><button class="btn btn-ghost" id="cancel-btn">إلغاء</button><button class="btn btn-primary" id="save-btn">حفظ المعلم</button></div>`);

  document.getElementById("cancel-btn").addEventListener("click", closeModal);
  document.getElementById("save-btn").addEventListener("click", async () => {
    const payload = {
      name: val("f-name"), phone: val("f-phone"), email: val("f-email"), specialty: val("f-specialty"),
      hireDate: val("f-hire"), status: val("f-status"),
    };
    if (!payload.name || !payload.phone) return showFormError("الاسم ورقم الهاتف مطلوبان");
    try {
      if (t.id) await api("/teachers/" + t.id, { method: "PUT", body: JSON.stringify(payload) });
      else {
        const res = await api("/teachers", { method: "POST", body: JSON.stringify(payload) });
        closeModal();
        onSaved();
        showGeneratedAccountModal(res.account, "المعلم");
        return;
      }
      closeModal(); onSaved();
    } catch (e) { showFormError(e.message); }
  });
}

function openTeacherPaymentForm(opts, onSaved) {
  opts = opts || {};
  openModal("تسجيل دفعة راتب" + (opts.teacherName ? " · " + opts.teacherName : ""), `
    ${opts.teacherId ? "" : `<div class="field"><label>المعلم *</label><select id="f-teacher"><option value="">اختر معلمًا…</option>${(opts.teacherOptions || "")}</select></div>`}
    <div class="form-grid-2">
      <div class="field"><label>المبلغ *</label><input type="number" step="0.01" id="f-amount" placeholder="0.00" /></div>
      <div class="field"><label>التاريخ *</label><input type="date" id="f-date" value="${todayISO()}" /></div>
    </div>
    <div class="field"><label>ملاحظة</label><input id="f-note" placeholder="مثال: راتب شهر أغسطس" /></div>
    <div id="form-error" class="error-text hidden"></div>
    <div class="modal-actions"><button class="btn btn-ghost" id="cancel-btn">إلغاء</button><button class="btn btn-primary" id="save-btn">حفظ الدفعة</button></div>
  `, 440);
  document.getElementById("cancel-btn").addEventListener("click", closeModal);
  document.getElementById("save-btn").addEventListener("click", async (ev) => {
    const btn = ev.currentTarget;
    if (btn.disabled) return;
    const teacherId = opts.teacherId || document.getElementById("f-teacher").value;
    const amount = parseFloat(val("f-amount"));
    const date = val("f-date");
    if (!teacherId || !amount || amount <= 0 || !date) return showFormError("المعلم والمبلغ والتاريخ مطلوبة");
    btn.disabled = true;
    try {
      await api("/teacher-payments", { method: "POST", body: JSON.stringify({ teacherId, amount, date, note: val("f-note") }) });
      closeModal(); onSaved();
    } catch (e) { showFormError(e.message); btn.disabled = false; }
  });
}

async function renderTeacherPayments(main) {
  const [payments, teachers] = await Promise.all([api("/teacher-payments"), api("/teachers")]);
  const totalPaid = payments.reduce((s, p) => s + p.amount, 0);
  const monthPrefix = todayISO().slice(0, 7);
  const monthTotal = payments.filter((p) => p.date.slice(0, 7) === monthPrefix).reduce((s, p) => s + p.amount, 0);
  const totalOwedAll = teachers.reduce((s, t) => s + Math.max(0, t.remaining), 0);

  main.innerHTML = `
    <div class="section-header">
      <div><div class="eyebrow">أجور الطاقم</div><h2>رواتب المعلمين</h2></div>
      <div class="actions"><input class="search-input" id="search" placeholder="بحث باسم المعلم…" /><button class="btn btn-primary" id="add-payment">+ تسجيل دفعة</button></div>
    </div>
    <div class="stat-grid">
      ${statCard("إجمالي المدفوع", fmtMoney(totalPaid), "", "success")}
      ${statCard("هذا الشهر", fmtMoney(monthTotal))}
      ${statCard("المتبقي (حسب المستحقات المحسوبة)", fmtMoney(totalOwedAll), "", totalOwedAll > 0 ? "danger" : "success")}
    </div>

    <div class="card" style="margin-bottom:20px">
      <div class="card-header-row"><h3>مستحقات المعلمين</h3></div>
      <div class="field-hint" style="margin-bottom:10px">يُحسب مستحق كل معلم من مجموع نصيبه من الميزانية الشهرية لكل فصل قام بتدريس حصص فيه (الميزانية ÷ عدد حصص الفصل ذلك الشهر × عدد الحصص التي أعطاها هو). تُحدَّد ميزانية كل فصل شهريًا من صفحة ذلك الفصل.</div>
      ${teachers.length === 0 ? emptyState("لا يوجد معلمون بعد") : `
      <table class="table"><thead><tr><th>المعلم</th><th style="text-align:end">المستحق</th><th style="text-align:end">المدفوع</th><th style="text-align:end">المتبقي</th></tr></thead>
      <tbody>${teachers.map((t) => `<tr><td class="strong">${esc(t.name)}${t.payrollIncomplete ? ' <span class="badge badge-warning fee-type-badge" title="بعض الأشهر بلا ميزانية أو بلا عدد حصص مقررة">⚠ ناقص</span>' : ""}</td>
          <td class="mono" style="text-align:end">${fmtMoney(t.amountDue)}${t.payrollIncomplete ? '<span class="text-danger"> *</span>' : ""}</td><td class="mono" style="text-align:end">${fmtMoney(t.paid)}</td>
          <td class="mono" style="text-align:end"><span class="${t.remaining > 0 ? "text-danger" : "text-success"}">${fmtMoney(t.remaining)}</span></td></tr>`).join("")}</tbody></table>
      ${teachers.some((t) => t.payrollIncomplete) ? `<div class="fee-banner fee-banner-warning" style="margin-top:12px"><div class="fee-banner-msg">⚠ بعض المستحقات غير مكتملة</div><div class="fee-banner-total">المعلمون المعلَّمون بـ <strong>*</strong> أعطوا حصصًا في أشهر لم تُحدَّد فيها ميزانية الفصل أو عدد الحصص المقررة، فالمبلغ المعروض لهم أقل من الحقيقي. اضبطها من صفحة كل فصل.</div></div>` : ""}`}
    </div>

    <div class="card no-pad"><table class="table"><thead><tr><th>#</th><th>المعلم</th><th>التاريخ</th><th>ملاحظة</th><th style="text-align:end">المبلغ</th><th></th></tr></thead><tbody id="tbody"></tbody></table></div>`;

  function draw(list) {
    const body = document.getElementById("tbody");
    body.innerHTML = list.length === 0 ? `<tr><td colspan="6">${emptyState("لا توجد دفعات رواتب مسجلة")}</td></tr>` : list.map((p, i) => `
      <tr><td class="rowno">${String(i + 1).padStart(2, "0")}</td><td class="strong">${esc(p.teacher_name)}</td><td class="mono">${fmtDate(p.date)}</td>
      <td class="muted">${esc(p.note || "—")}</td><td class="mono" style="text-align:end">${fmtMoney(p.amount)}</td>
      <td style="text-align:end"><button class="icon-btn del-btn" data-id="${p.id}">🗑</button></td></tr>`).join("");
    body.querySelectorAll(".del-btn").forEach((b) => b.addEventListener("click", () => {
      const p = list.find((x) => x.id == b.dataset.id);
      confirmDialog("حذف سجل دفعة الراتب هذه؟", `${p.teacher_name} · ${fmtMoney(p.amount)} بتاريخ ${fmtDate(p.date)}`, async () => { await api("/teacher-payments/" + p.id, { method: "DELETE" }); renderTeacherPayments(main); });
    }));
  }
  draw(payments);
  document.getElementById("search").addEventListener("input", (e) => { const q = e.target.value.toLowerCase(); draw(payments.filter((p) => (p.teacher_name || "").toLowerCase().includes(q))); });
  document.getElementById("add-payment").addEventListener("click", () => {
    const teacherOptions = teachers.map((t) => `<option value="${t.id}">${esc(t.name)}</option>`).join("");
    openTeacherPaymentForm({ teacherOptions }, () => renderTeacherPayments(main));
  });
}

/* ============================== COURSES ============================== */
async function renderCourses(main) {
  const courses = await api("/courses");
  main.innerHTML = `
    <div class="section-header">
      <div><div class="eyebrow">${courses.length} كورس متاح</div><h2>الكورسات</h2></div>
      <div class="actions"><input class="search-input" id="search" placeholder="بحث عن كورس…" />
        <select id="f-mode-filter" aria-label="نوع الكورس"><option value="">كل الأنواع</option><option value="onsite">حضوري</option><option value="online">أونلاين</option></select>
        <button class="btn btn-primary" id="add-course">+ إضافة كورس</button></div>
    </div>
    <div class="course-grid" id="grid"></div>`;

  function draw(list) {
    const grid = document.getElementById("grid");
    grid.innerHTML = list.length === 0 ? emptyState("لا توجد كورسات") : list.map((c) => `
      <div class="card course-card">
        <span class="badge ${c.status === "inactive" ? "badge-muted" : "badge-accent"}">${c.status === "inactive" ? "غير نشط" : "نشط"}</span>
        ${c.fee_type === "monthly" ? '<span class="badge badge-warning fee-type-badge">اشتراك شهري</span>' : ""}
        ${deliveryBadge(c.delivery_mode)}
        ${c.content_status === "published" ? '<span class="badge badge-success fee-type-badge">المحتوى منشور</span>' : ""}
        <h3>${esc(c.name)}</h3>
        <div class="course-fee">${fmtMoney(c.fee)}${c.fee_type === "monthly" ? " / شهريًا" : ""}</div>
        <div class="muted small" style="margin:2px 0 8px">${esc(c.duration || "المدة غير محددة")} · ${c.classCount} فصل</div>
        ${c.description ? `<p class="course-desc">${esc(c.description)}</p>` : ""}
        <div class="actions"><button class="btn btn-sm btn-outline edit-btn" data-id="${c.id}">✎ تعديل</button><a class="btn btn-sm btn-outline" href="#/curriculum/${c.id}">📘 المنهاج</a><button class="icon-btn del-btn" data-id="${c.id}">🗑</button></div>
      </div>`).join("");
    grid.querySelectorAll(".edit-btn").forEach((b) => b.addEventListener("click", () => openCourseForm(list.find((x) => x.id == b.dataset.id), () => renderCourses(main))));
    grid.querySelectorAll(".del-btn").forEach((b) => b.addEventListener("click", () => {
      const c = list.find((x) => x.id == b.dataset.id);
      confirmDialog(`أرشفة كورس "${c.name}"؟`, "سيختفي من قائمة الكورسات، مع بقاء رسومه محفوظة فلا تتأثر حسابات الفصول والطلاب المرتبطين به.", async () => { await api("/courses/" + c.id, { method: "DELETE" }); renderCourses(main); }, { confirmLabel: "أرشفة" });
    }));
  }
  function applyFilters() {
    const q = document.getElementById("search").value.toLowerCase();
    const mode = document.getElementById("f-mode-filter").value;
    draw(courses.filter((c) => c.name.toLowerCase().includes(q) && (!mode || (c.delivery_mode || "onsite") === mode)));
  }
  draw(courses);
  document.getElementById("search").addEventListener("input", applyFilters);
  document.getElementById("f-mode-filter").addEventListener("change", applyFilters);
  document.getElementById("add-course").addEventListener("click", () => openCourseForm(null, () => renderCourses(main)));
}

function openCourseForm(c, onSaved) {
  c = c || {};
  const isMonthly = c.fee_type === "monthly";
  openModal(c.id ? "تعديل الكورس" : "إضافة كورس", `
    <div class="field"><label>اسم الكورس *</label><input id="f-name" value="${esc(c.name || "")}" placeholder="مثال: إنجليزي B1" /></div>
    <div class="form-grid-2">
      <div class="field"><label>نوع الرسوم</label>
        <select id="f-fee-type">
          <option value="one_time" ${!isMonthly ? "selected" : ""}>رسوم لمرة واحدة (للكورس كاملاً)</option>
          <option value="monthly" ${isMonthly ? "selected" : ""}>اشتراك شهري</option>
        </select>
      </div>
      <div class="field"><label id="f-fee-label">${isMonthly ? "الرسوم الشهرية *" : "الرسوم *"}</label><input type="number" step="0.01" id="f-fee" value="${c.fee !== undefined ? esc(c.fee) : ""}" placeholder="0.00" /></div>
      <div class="field"><label>المدة</label><input id="f-duration" value="${esc(c.duration || "")}" placeholder="مثال: 8 أسابيع" /></div>
      <div class="field"><label>الحالة</label><select id="f-status"><option value="active" ${c.status !== "inactive" ? "selected" : ""}>نشط</option><option value="inactive" ${c.status === "inactive" ? "selected" : ""}>غير نشط</option></select></div>
      <div class="field"><label>نوع الكورس</label><select id="f-delivery">
        <option value="onsite" ${c.delivery_mode !== "online" ? "selected" : ""}>حضوري (On-site)</option>
        <option value="online" ${c.delivery_mode === "online" ? "selected" : ""}>أونلاين (Online)</option>
      </select></div>
      <div class="field"><label>نشر المحتوى الإلكتروني</label><select id="f-content-status">
        <option value="draft" ${c.content_status !== "published" ? "selected" : ""}>مسودة (مخفي عن الطلاب)</option>
        <option value="published" ${c.content_status === "published" ? "selected" : ""}>منشور للطلاب المسجلين</option>
      </select></div>
    </div>
    <label class="check-line"><input type="checkbox" id="f-access-after-close" ${c.access_after_close ? "checked" : ""} /> <span>يبقى المحتوى متاحًا للطلاب بعد إغلاق فصلهم</span></label>
    <div class="field-hint" id="fee-hint" style="margin:-6px 0 12px">${isMonthly ? "سيُحتسب المبلغ المستحق على كل طالب شهريًا اعتبارًا من تاريخ تسجيله في الفصل." : ""}</div>
    <div class="field"><label>الوصف</label><textarea id="f-desc">${esc(c.description || "")}</textarea></div>
    <div id="form-error" class="error-text hidden"></div>
    <div class="modal-actions"><button class="btn btn-ghost" id="cancel-btn">إلغاء</button><button class="btn btn-primary" id="save-btn">حفظ الكورس</button></div>`);

  const feeTypeSelect = document.getElementById("f-fee-type");
  const feeLabel = document.getElementById("f-fee-label");
  const feeHint = document.getElementById("fee-hint");
  feeTypeSelect.addEventListener("change", () => {
    const monthly = feeTypeSelect.value === "monthly";
    feeLabel.textContent = monthly ? "الرسوم الشهرية *" : "الرسوم *";
    feeHint.textContent = monthly ? "سيُحتسب المبلغ المستحق على كل طالب شهريًا اعتبارًا من تاريخ تسجيله في الفصل." : "";
  });

  document.getElementById("cancel-btn").addEventListener("click", closeModal);
  document.getElementById("save-btn").addEventListener("click", async () => {
    const fee = parseFloat(val("f-fee"));
    if (!val("f-name") || isNaN(fee)) return showFormError("اسم الكورس والرسوم مطلوبان");
    const payload = {
      name: val("f-name"), fee, feeType: feeTypeSelect.value, duration: val("f-duration"), status: val("f-status"), description: val("f-desc"),
      deliveryMode: val("f-delivery"), contentStatus: val("f-content-status"), accessAfterClose: document.getElementById("f-access-after-close").checked,
    };
    try {
      if (c.id) await api("/courses/" + c.id, { method: "PUT", body: JSON.stringify(payload) });
      else await api("/courses", { method: "POST", body: JSON.stringify(payload) });
      closeModal(); onSaved();
    } catch (e) { showFormError(e.message); }
  });
}

/* ============================== CLASSES ============================== */
async function renderClasses(main) {
  const [classes, courses, teachers] = await Promise.all([api("/classes"), api("/courses"), api("/teachers")]);
  main.innerHTML = `
    <div class="section-header">
      <div><div class="eyebrow">${classes.length} فصل قائم</div><h2>الفصول</h2></div>
      <div class="actions"><input class="search-input" id="search" placeholder="بحث عن فصل…" /><button class="btn btn-primary" id="add-class">+ إضافة فصل</button></div>
    </div>
    <div class="card no-pad"><table class="table"><thead><tr><th>#</th><th>الاسم</th><th>الكورس</th><th>المعلم</th><th>الجدول</th><th style="text-align:end">المسجلون</th><th></th></tr></thead><tbody id="tbody"></tbody></table></div>`;

  function draw(list) {
    const body = document.getElementById("tbody");
    body.innerHTML = list.length === 0 ? `<tr><td colspan="7">${emptyState("لا توجد فصول", "أنشئ فصلاً واربطه بكورس.")}</td></tr>` : list.map((c, i) => `
      <tr class="clickable" data-id="${c.id}">
        <td class="rowno">${String(i + 1).padStart(2, "0")}</td>
        <td class="strong">${esc(c.name)} ${deliveryBadge(c.course_delivery_mode)}${c.course_fee_type === "monthly" ? '<span class="badge badge-warning fee-type-badge">شهري</span>' : ""}${c.status === "closed" ? '<span class="badge badge-muted fee-type-badge">مغلق</span>' : ""}</td>
        <td>${esc(c.course_name || "—")}</td>
        <td>${esc(c.teacher_name || "غير محدد")}</td>
        <td>${esc(c.schedule || "—")}</td>
        <td style="text-align:end">${c.enrolled}${c.capacity ? ` / ${c.capacity}` : ""}</td>
        <td style="text-align:end"><button class="icon-btn edit-btn" data-id="${c.id}">✎</button><button class="icon-btn del-btn" data-id="${c.id}">🗑</button></td>
      </tr>`).join("");
    body.querySelectorAll("tr.clickable").forEach((tr) => tr.addEventListener("click", (e) => {
      if (e.target.closest(".edit-btn") || e.target.closest(".del-btn")) return;
      location.hash = "#/classes/" + tr.dataset.id;
    }));
    body.querySelectorAll(".edit-btn").forEach((b) => b.addEventListener("click", (e) => { e.stopPropagation(); openClassForm(list.find((x) => x.id == b.dataset.id), courses, teachers, () => renderClasses(main)); }));
    body.querySelectorAll(".del-btn").forEach((b) => b.addEventListener("click", (e) => {
      e.stopPropagation();
      const c = list.find((x) => x.id == b.dataset.id);
      confirmDialog(`أرشفة فصل "${c.name}"؟`, "سيختفي من قوائم الفصول والجدول الدراسي، مع الاحتفاظ الكامل بسجل الحضور والتسجيلات والمدفوعات المرتبطة به.", async () => { await api("/classes/" + c.id, { method: "DELETE" }); renderClasses(main); }, { confirmLabel: "أرشفة" });
    }));
  }
  draw(classes);
  document.getElementById("search").addEventListener("input", (e) => { const q = e.target.value.toLowerCase(); draw(classes.filter((c) => c.name.toLowerCase().includes(q))); });
  document.getElementById("add-class").addEventListener("click", () => openClassForm(null, courses, teachers, () => renderClasses(main)));
}

function openClassForm(c, courses, teachers, onSaved) {
  c = c || {};
  openModal(c.id ? "تعديل الفصل" : "إضافة فصل", `
    <div class="field"><label>اسم الفصل *</label><input id="f-name" value="${esc(c.name || "")}" placeholder="مثال: إنجليزي B1 – صباحي" /></div>
    <div class="form-grid-2">
      <div class="field"><label>الكورس *</label><select id="f-course"><option value="">اختر كورسًا…</option>${courses.map((co) => `<option value="${co.id}" ${c.course_id == co.id ? "selected" : ""}>${esc(co.name)}</option>`).join("")}</select></div>
      <div class="field"><label>المعلم</label><select id="f-teacher"><option value="">غير محدد</option>${teachers.map((t) => `<option value="${t.id}" ${c.teacher_id == t.id ? "selected" : ""}>${esc(t.name)}</option>`).join("")}</select></div>
      <div class="field"><label>الجدول</label><input id="f-schedule" value="${esc(c.schedule || "")}" placeholder="مثال: الإثنين/الأربعاء 5–7 مساءً" /></div>
      <div class="field"><label>القاعة</label><input id="f-room" value="${esc(c.room || "")}" /></div>
      <div class="field"><label>السعة</label><input type="number" id="f-capacity" value="${c.capacity || ""}" /></div>
    </div>
    <div id="form-error" class="error-text hidden"></div>
    <div class="modal-actions"><button class="btn btn-ghost" id="cancel-btn">إلغاء</button><button class="btn btn-primary" id="save-btn">حفظ الفصل</button></div>`, 560);
  document.getElementById("cancel-btn").addEventListener("click", closeModal);
  document.getElementById("save-btn").addEventListener("click", async () => {
    const payload = { name: val("f-name"), courseId: document.getElementById("f-course").value, teacherId: document.getElementById("f-teacher").value || null, schedule: val("f-schedule"), room: val("f-room"), capacity: val("f-capacity") || null };
    if (!payload.name || !payload.courseId) return showFormError("اسم الفصل والكورس مطلوبان");
    try {
      if (c.id) await api("/classes/" + c.id, { method: "PUT", body: JSON.stringify(payload) });
      else await api("/classes", { method: "POST", body: JSON.stringify(payload) });
      closeModal(); onSaved();
    } catch (e) { showFormError(e.message); }
  });
}

function ledgerCellHtml(cell, studentId) {
  const icon = { paid: "✓", partial: "½", due: "•", na: "" }[cell.status];
  const clickable = cell.status === "due" || cell.status === "partial";
  const remaining = Math.max(0, (cell.amountDue || 0) - (cell.paidAmount || 0));
  return `<td><button class="ledger-cell ${cell.status}" title="${cell.month} · ${fmtMoney(cell.amountDue || 0)}" ${clickable ? `data-student="${studentId}" data-month="${cell.month}" data-amount="${remaining}"` : "disabled"}>${icon}</button></td>`;
}
function renderLedgerCard(ledger, cls) {
  return `
  <div class="card" style="margin-top:20px">
    <div class="card-header-row"><h3>سجل الاشتراك الشهري</h3><span class="muted small mono">الرسوم الشهرية: ${fmtMoney(cls.course_fee)}</span></div>
    <div class="ledger-wrap"><table class="ledger-table">
      <thead><tr><th>الطالب</th>${ledger.months.map((m) => `<th>${fmtMonthShort(m)}</th>`).join("")}</tr></thead>
      <tbody>${ledger.rows.map((r) => `<tr><td>${esc(r.studentName)}</td>${r.cells.map((cell) => ledgerCellHtml(cell, r.studentId)).join("")}</tr>`).join("")}</tbody>
    </table></div>
    <div class="hint">✓ مدفوع · ½ جزئي · • مستحق (انقر لتسجيل دفعة سريعة بالمبلغ المتبقي) — شهر التسجيل يُحتسب جزئيًا حسب أسبوع التسجيل، والأشهر التالية كاملة مقدمًا. مرّر المؤشر على أي خلية لرؤية المبلغ المستحق بالضبط.</div>
  </div>`;
}

function openExamForm(exam, onSave) {
  exam = exam || {};
  openModal(exam.id ? "تعديل الامتحان" : "امتحان جديد", `
    <div class="field"><label>عنوان الامتحان *</label><input id="f-title" value="${esc(exam.title || "")}" placeholder="مثال: امتحان منتصف الفصل" /></div>
    <div class="form-grid-2">
      <div class="field"><label>التاريخ</label><input type="date" id="f-date" value="${esc(exam.exam_date || todayISO())}" /></div>
      <div class="field"><label>الدرجة الكلية</label><input type="number" step="0.01" min="1" id="f-total" value="${exam.total_marks || 100}" /></div>
    </div>
    <div class="field"><label>ملاحظات</label><textarea id="f-notes">${esc(exam.notes || "")}</textarea></div>
    <div id="form-error" class="error-text hidden"></div>
    <div class="modal-actions"><button class="btn btn-ghost" id="cancel-btn">إلغاء</button><button class="btn btn-primary" id="save-btn">${exam.id ? "حفظ" : "إنشاء"}</button></div>
  `, 480);
  document.getElementById("cancel-btn").addEventListener("click", closeModal);
  document.getElementById("save-btn").addEventListener("click", async () => {
    const title = val("f-title");
    if (!title) return showFormError("عنوان الامتحان مطلوب");
    const payload = { title, examDate: val("f-date"), totalMarks: val("f-total") || 100, notes: val("f-notes") };
    try {
      await onSave(payload);
      closeModal();
    } catch (e) { showFormError(e.message); }
  });
}

async function openExamGradingModal(fetchPath, savePath, onSaved) {
  const exam = await api(fetchPath);
  openModal(`تصحيح · ${exam.title}`, `
    <div class="muted small" style="margin-bottom:10px">${esc(exam.class_name)} · الدرجة الكلية: <span class="mono">${exam.total_marks}</span> · المعدل الحالي: <span class="mono">${exam.average !== null ? exam.average : "—"}</span> · المصححون: <span class="mono">${exam.gradedCount}/${exam.totalStudents}</span></div>
    ${exam.roster.length === 0 ? emptyState("لا يوجد طلاب مسجلون في هذا الفصل") : `
    <div style="max-height:360px;overflow-y:auto">
      <table class="table"><thead><tr><th>الطالب</th><th style="text-align:end">الدرجة (من ${exam.total_marks})</th></tr></thead>
      <tbody>${exam.roster.map((r) => `<tr><td>${esc(r.studentName)}</td><td style="text-align:end"><input type="number" step="0.01" min="0" max="${exam.total_marks}" class="score-input" data-student="${r.studentId}" value="${r.score !== null && r.score !== undefined ? r.score : ""}" style="width:90px;display:inline-block" /></td></tr>`).join("")}</tbody></table>
    </div>`}
    <div id="form-error" class="error-text hidden" style="margin-top:10px"></div>
    <div class="modal-actions"><button class="btn btn-ghost" id="cancel-btn">إغلاق</button>${exam.roster.length ? '<button class="btn btn-primary" id="save-results-btn">حفظ النتائج</button>' : ""}</div>
  `, 560);
  document.getElementById("cancel-btn").addEventListener("click", closeModal);
  const saveBtn = document.getElementById("save-results-btn");
  if (saveBtn) saveBtn.addEventListener("click", async () => {
    const results = {};
    document.querySelectorAll(".score-input").forEach((inp) => { results[inp.dataset.student] = { score: inp.value }; });
    try {
      await api(savePath, { method: "POST", body: JSON.stringify({ results }) });
      closeModal(); onSaved();
    } catch (e) { showFormError(e.message); }
  });
}

function renderExamsCard(exams, opts) {
  opts = opts || {};
  return `
    <div class="card" style="margin-bottom:20px">
      <div class="card-header-row"><h3>الامتحانات</h3>${opts.canAdd ? '<button class="btn btn-sm" id="add-exam-btn">+ امتحان جديد</button>' : ""}</div>
      ${exams.length === 0 ? emptyState("لا توجد امتحانات بعد") : `
      <table class="table"><thead><tr><th>العنوان</th><th>التاريخ</th><th style="text-align:end">الدرجة الكلية</th><th style="text-align:end">المصححون</th><th style="text-align:end">المعدل</th><th></th></tr></thead>
      <tbody>${exams.map((e) => `<tr class="clickable" data-exam="${e.id}">
        <td class="strong">${esc(e.title)}</td><td class="mono">${fmtDate(e.exam_date)}</td>
        <td style="text-align:end">${e.total_marks}</td>
        <td style="text-align:end">${e.gradedCount}</td>
        <td style="text-align:end">${e.average !== null && e.average !== undefined ? e.average : "—"}</td>
        <td style="text-align:end">${opts.canDelete ? `<button class="icon-btn del-exam-btn" data-id="${e.id}">🗑</button>` : ""}</td>
      </tr>`).join("")}</tbody></table>`}
    </div>`;
}

function openAddNoteForm(studentId, classes, onSaved) {
  const classOptions = (classes || []).map((c) => `<option value="${c.id}">${esc(c.name)}</option>`).join("");
  openModal("إضافة ملاحظة", `
    <div class="field"><label>الفصل (اختياري)</label><select id="f-class"><option value="">ملاحظة عامة (غير مرتبطة بفصل)</option>${classOptions}</select></div>
    <div class="field"><label>الملاحظة *</label><textarea id="f-note" placeholder="مثال: تقرير الشهر، ملاحظات عن التقدم..."></textarea></div>
    <div id="form-error" class="error-text hidden"></div>
    <div class="modal-actions"><button class="btn btn-ghost" id="cancel-btn">إلغاء</button><button class="btn btn-primary" id="save-btn">حفظ</button></div>
  `, 480);
  document.getElementById("cancel-btn").addEventListener("click", closeModal);
  document.getElementById("save-btn").addEventListener("click", async () => {
    const note = val("f-note");
    if (!note) return showFormError("نص الملاحظة مطلوب");
    try {
      await api(`/students/${studentId}/notes`, { method: "POST", body: JSON.stringify({ classId: document.getElementById("f-class").value || null, note }) });
      closeModal(); onSaved();
    } catch (e) { showFormError(e.message); }
  });
}

function openWithdrawForm(classId, studentId, studentName, onSaved) {
  openModal(`انسحاب · ${studentName}`, `
    <div class="field"><label>تاريخ الانسحاب *</label><input type="date" id="f-withdraw-date" value="${todayISO()}" /></div>
    <div class="field-hint">يبقى الطالب في سجل الفصل، لكن تتوقف رسومه عن هذا الفصل بعد هذا التاريخ — ويُحتسب الشهر الذي يقع فيه الانسحاب جزئيًا حسب أسبوعه: كلما انسحب مبكرًا في الشهر دفع أقل (الأسبوع الأول ≈ 25%)، وكلما انسحب متأخرًا دفع أكثر (الأسبوع الرابع = الشهر كاملاً).</div>
    <div id="form-error" class="error-text hidden"></div>
    <div class="modal-actions"><button class="btn btn-ghost" id="cancel-btn">إلغاء</button><button class="btn btn-danger" id="save-btn" style="background:var(--danger);color:#fff;border:none">تأكيد الانسحاب</button></div>
  `, 440);
  document.getElementById("cancel-btn").addEventListener("click", closeModal);
  document.getElementById("save-btn").addEventListener("click", async () => {
    const withdrawnAt = val("f-withdraw-date");
    if (!withdrawnAt) return showFormError("التاريخ مطلوب");
    try {
      await api(`/classes/${classId}/students/${studentId}/withdraw`, { method: "POST", body: JSON.stringify({ withdrawnAt }) });
      closeModal(); onSaved();
    } catch (e) { showFormError(e.message); }
  });
}

function currentMonthYearLabel() {
  return new Date().toLocaleDateString("ar-u-nu-latn", { year: "numeric", month: "long" });
}

// ---------------------------------------------------------------------------
// Printed invoice.
// Every printed value is editable before printing. The defaults come straight from
// the system's own figures, but whatever is typed here goes ONLY into the print
// window — nothing is sent to the server, so balances, payments and every other
// calculation in the system are never affected by what is printed.
// ---------------------------------------------------------------------------
const INVOICE_FIELDS = [
  "studentName", "subject", "period", "originalFee", "discount",
  "enrolledAt", "asOfDate", "totalDue", "totalPaid", "balance",
];

function invoiceDefaults(data) {
  const monthly = data.feeType === "monthly";
  let discount = "لا يوجد";
  if (data.discountLabel) {
    discount = data.discountLabel;
    if (data.hasDiscount) {
      discount += ` (${monthly ? "السعر الشهري بعد الخصم" : "السعر بعد الخصم"}: ${fmtMoney(data.discountedFee)})`;
    }
  }
  return {
    studentName: data.studentName || "",
    subject: data.courseName || data.className || "",
    period: currentMonthYearLabel(),
    originalFee: fmtMoney(data.originalFee),
    discount,
    enrolledAt: data.enrolledAt ? fmtDate(data.enrolledAt) : "",
    asOfDate: data.asOfDate ? fmtDate(data.asOfDate) : "",
    totalDue: fmtMoney(data.totalDue),
    totalPaid: fmtMoney(data.totalPaid),
    balance: fmtMoney(data.balance),
  };
}

// Reads a money amount out of whatever was typed: "$1,200.50", "1200.5", "١٢٠٠".
// Returns NaN when there is no usable number.
function parseMoneyInput(text) {
  const latin = String(text || "").replace(/[٠-٩]/g, (d) => "٠١٢٣٤٥٦٧٨٩".indexOf(d));
  const cleaned = latin.replace(/[^0-9.\-]/g, "");
  return cleaned === "" || cleaned === "-" || cleaned === "." ? NaN : Number(cleaned);
}

// Which fields the admin chose to hide is remembered between invoices on this device,
// so a layout that's always used doesn't have to be re-picked every time.
const INVOICE_HIDDEN_KEY = "ims_invoice_hidden_fields";
function loadHiddenInvoiceFields() {
  try {
    const arr = JSON.parse(localStorage.getItem(INVOICE_HIDDEN_KEY) || "[]");
    return new Set(Array.isArray(arr) ? arr.filter((k) => INVOICE_FIELDS.includes(k)) : []);
  } catch (e) { return new Set(); }
}
function saveHiddenInvoiceFields(set) {
  try { localStorage.setItem(INVOICE_HIDDEN_KEY, JSON.stringify([...set])); } catch (e) { /* storage blocked: not critical */ }
}

// `shown` maps field → boolean. A HIDDEN field is left out of the print entirely;
// an EMPTIED (but shown) field prints as a blank line to be filled in by hand.
function invoiceHTML(v, feeType, notes, shown) {
  const on = (k) => !shown || shown[k] !== false;
  const show = (x) => (String(x || "").trim() ? esc(x) : `<span class="blank"></span>`);
  const money = (x) => `<span class="money">${show(x)}</span>`;
  const row = (k, label, value, cls = "") => (on(k) ? `<div class="row${cls}"><b>${label}:</b> ${value}</div>` : "");
  const feeLabel = feeType === "monthly" ? "الرسوم الشهرية الأصلية" : "الرسوم الأصلية";

  const head = row("studentName", "الطالب", show(v.studentName)) + row("subject", "المواد", show(v.subject)) + row("period", "عن شهر", show(v.period));
  const fees = row("originalFee", feeLabel, money(v.originalFee)) + row("discount", "خصم الطالب", show(v.discount));
  // "حتى <date>" is part of the total line, so it only appears when that line does.
  const totalLine = on("totalDue")
    ? `<div class="row"><b>الرسوم الكاملة بعد الخصم${on("asOfDate") ? ` حتى ${show(v.asOfDate)}` : ""}:</b> ${money(v.totalDue)}</div>`
    : "";
  const summary = row("enrolledAt", "تاريخ التسجيل في الفصل", show(v.enrolledAt)) + totalLine
    + row("totalPaid", "المبلغ المدفوع", money(v.totalPaid))
    + row("balance", "المبلغ المتبقي المطلوب دفعه", money(v.balance), " balance");
  // Headings and separators only exist around sections that still have content.
  const partOne = head + (fees ? `<div class="section-title">تفاصيل الرسوم</div>${fees}` : "");
  const blocks = [partOne, summary].filter(Boolean);
  const content = blocks.join("<hr>");

  return `<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head>
<meta charset="UTF-8" />
<title>إشعار الرسوم · ${esc(on("studentName") ? v.studentName : "")}</title>
<link href="https://fonts.googleapis.com/css2?family=Tajawal:wght@400;500;700;800&display=swap" rel="stylesheet">
<style>
  * { box-sizing: border-box; }
  body { font-family: 'Tajawal', Arial, sans-serif; padding: 48px; color: #0E1A33; max-width: 720px; margin: 0 auto; }
  .header { display: flex; align-items: center; gap: 18px; margin-bottom: 30px; padding-bottom: 18px; border-bottom: 3px solid #C78F20; }
  .header img { width: 76px; height: 76px; object-fit: contain; }
  .header h1 { font-size: 20px; margin: 0; font-weight: 800; color: #000B1F; }
  .header h2 { font-size: 15px; margin: 4px 0 0; font-weight: 700; color: #8A6212; }
  .row { margin: 9px 0; font-size: 14.5px; }
  .row b { font-weight: 800; }
  .section-title { font-weight: 800; margin: 22px 0 10px; font-size: 15px; color: #000B1F; }
  .money { direction: ltr; unicode-bidi: isolate; }
  .balance { font-size: 15.5px; }
  .balance .money { color: #8A6212; font-weight: 800; }
  .blank { display: inline-block; min-width: 170px; border-bottom: 1.5px solid #0E1A33; height: 1.1em; vertical-align: bottom; }
  hr { border: none; border-top: 1.5px solid #E4DFD4; margin: 22px 0; }
  .notes { margin-top: 18px; font-size: 14px; white-space: pre-wrap; }
  .footer { margin-top: 44px; padding-top: 16px; border-top: 1px solid #E4DFD4; text-align: center; font-weight: 800; font-size: 14.5px; color: #000B1F; line-height: 1.8; }
  @media print { body { padding: 20px; } }
</style>
</head>
<body>
  <div class="header">
    <img src="/images/logo-light.jpg" alt="شعار المعهد" />
    <div>
      <h1>معهد هولير للتدريب والتعليم</h1>
      <h2>إشعار الرسوم</h2>
    </div>
  </div>
  ${content}
  ${notes ? `${content ? "<hr>" : ""}<div class="notes"><b>ملاحظة:</b><br>${esc(notes)}</div>` : ""}
  <div class="footer">شكرًا لثقتكم بـ معهد هولير<br>نستثمر في مهاراتكم لمستقبل أفضل</div>
</body>
</html>`;
}

async function openInvoiceForm(studentId, studentName, classId, className, courseName) {
  openModal(`طباعة فاتورة · ${studentName}`, `<div class="loading">جارٍ تحميل بيانات الفاتورة…</div>`, 660);
  let data;
  try {
    data = await api(`/students/${studentId}/invoice?classId=${classId}`);
  } catch (e) {
    const body = document.querySelector("#modal-root .modal-body");
    if (body) body.innerHTML = `<div class="error-text">${esc(e.message)}</div>`;
    return;
  }
  const body = document.querySelector("#modal-root .modal-body");
  if (!body) return; // the modal was closed while loading
  const defaults = invoiceDefaults(data);
  const hidden = loadHiddenInvoiceFields();
  const feeLabel = data.feeType === "monthly" ? "الرسوم الشهرية الأصلية" : "الرسوم الأصلية";
  const input = (key, label, opts = {}) => `
    <div class="field inv-field" data-field="${key}">
      <div class="inv-label-row">
        <label for="inv-${key}">${label}</label>
        <label class="inv-toggle" title="إظهار هذا الحقل في الفاتورة المطبوعة">
          <input type="checkbox" data-show="${key}" ${hidden.has(key) ? "" : "checked"} /> <span>إظهار</span>
        </label>
      </div>
      <input id="inv-${key}" data-key="${key}" value="${esc(defaults[key])}"${opts.money ? ' dir="ltr" class="mono"' : ""} />
      ${opts.hint ? `<div class="field-hint">${opts.hint}</div>` : ""}
    </div>`;

  body.innerHTML = `
    <div class="field-hint" style="margin:-4px 0 12px">القيم مأخوذة من النظام ويمكنك تعديلها، والتعديلات تظهر على هذه الفاتورة المطبوعة <b>فقط</b> ولا تغيّر أي رصيد أو دفعة. ألغِ «إظهار» لإخفاء حقل من الفاتورة، أو أفرغ قيمته ليُطبع كسطر فارغ للتعبئة باليد.</div>
    <div class="inv-visibility-bar">
      <span id="inv-visible-count"></span>
      <button type="button" class="link-btn inv-link" id="inv-show-all">إظهار الكل</button>
    </div>
    <div class="form-grid-2">
      ${input("studentName", "الطالب")}
      ${input("subject", "المواد")}
    </div>
    ${input("period", "عن شهر")}
    <div class="section-title" style="margin:6px 0 10px">تفاصيل الرسوم</div>
    <div class="form-grid-2">
      ${input("originalFee", feeLabel, { money: true })}
      ${input("enrolledAt", "تاريخ التسجيل في الفصل")}
    </div>
    ${input("discount", "خصم الطالب")}
    <div class="form-grid-2">
      ${input("asOfDate", "الرسوم الكاملة بعد الخصم حتى (تاريخ)", { hint: "يظهر ضمن سطر «الرسوم الكاملة» فقط." })}
      ${input("totalDue", "الرسوم الكاملة بعد الخصم (المبلغ)", { money: true })}
      ${input("totalPaid", "المبلغ المدفوع", { money: true })}
      ${input("balance", "المبلغ المتبقي المطلوب دفعه", { money: true, hint: "يُحسب تلقائيًا من الرسوم والمدفوع، ما لم تعدّله بنفسك." })}
    </div>
    <div class="field"><label for="f-invoice-notes">ملاحظات (اختياري)</label><textarea id="f-invoice-notes" placeholder="أي ملاحظة تريد إضافتها على هذه الفاتورة تحديدًا..."></textarea></div>
    <div id="form-error" class="error-text hidden"></div>
    <div class="modal-actions">
      <button class="btn btn-ghost" id="cancel-btn">إلغاء</button>
      <button class="btn btn-outline" id="reset-btn" type="button">↺ القيم الأصلية</button>
      <button class="btn btn-primary" id="print-btn">🖨 طباعة</button>
    </div>`;

  const field = (key) => document.getElementById(`inv-${key}`);
  const toggle = (key) => body.querySelector(`[data-show="${key}"]`);
  const isShown = (key) => toggle(key).checked && !toggle(key).disabled;

  // Reflect each toggle on its field, keep the dependent "حتى" toggle in step with the
  // total line it lives in, and keep the "X من 10" counter honest.
  function syncVisibility() {
    const totalOn = toggle("totalDue").checked;
    toggle("asOfDate").disabled = !totalOn;
    INVOICE_FIELDS.forEach((k) => {
      const shownNow = isShown(k);
      body.querySelector(`.inv-field[data-field="${k}"]`).classList.toggle("is-hidden", !shownNow);
      field(k).disabled = !shownNow;
    });
    const count = INVOICE_FIELDS.filter(isShown).length;
    document.getElementById("inv-visible-count").textContent = `الحقول الظاهرة في الفاتورة: ${count} من ${INVOICE_FIELDS.length}`;
  }
  body.querySelectorAll("[data-show]").forEach((cb) => cb.addEventListener("change", syncVisibility));
  document.getElementById("inv-show-all").addEventListener("click", () => {
    body.querySelectorAll("[data-show]").forEach((cb) => { cb.checked = true; });
    syncVisibility();
  });
  syncVisibility();

  // The remaining amount follows "total − paid" until the admin types in it directly.
  let balanceEditedByHand = false;
  const recalcBalance = () => {
    if (balanceEditedByHand) return;
    const total = parseMoneyInput(field("totalDue").value);
    const paid = parseMoneyInput(field("totalPaid").value);
    if (Number.isFinite(total) && Number.isFinite(paid)) field("balance").value = fmtMoney(total - paid);
  };
  field("totalDue").addEventListener("input", recalcBalance);
  field("totalPaid").addEventListener("input", recalcBalance);
  field("balance").addEventListener("input", () => { balanceEditedByHand = true; });

  document.getElementById("reset-btn").addEventListener("click", () => {
    INVOICE_FIELDS.forEach((k) => { field(k).value = defaults[k]; });
    balanceEditedByHand = false;
  });
  document.getElementById("cancel-btn").addEventListener("click", closeModal);
  document.getElementById("print-btn").addEventListener("click", () => {
    const shown = {};
    INVOICE_FIELDS.forEach((k) => { shown[k] = isShown(k); });
    if (!INVOICE_FIELDS.some((k) => shown[k])) {
      showFormError("اختر حقلًا واحدًا على الأقل لإظهاره في الفاتورة");
      return;
    }
    const values = {};
    INVOICE_FIELDS.forEach((k) => { values[k] = field(k).value.trim(); });
    const notes = val("f-invoice-notes");
    // Remember this layout for the next invoice. Only the user's own explicit
    // checkbox choices are stored (not "حتى" being auto-disabled with its line).
    saveHiddenInvoiceFields(new Set(INVOICE_FIELDS.filter((k) => !toggle(k).checked)));
    // Everything is already loaded, so the window is opened and written in the same
    // click — no await in between — which keeps popup blockers (notably Safari) happy.
    const win = window.open("", "_blank");
    if (!win) { showFormError("يرجى السماح بالنوافذ المنبثقة لطباعة الفاتورة، ثم أعد المحاولة"); return; }
    win.document.write(invoiceHTML(values, data.feeType, notes, shown));
    win.document.close();
    win.onload = () => { win.focus(); win.print(); };
    closeModal();
  });
}

// Admin-only student ID card, built from data already loaded on the profile page —
// opens and triggers print synchronously (no async gap before window.open), so no
// popup blocker in any browser will interfere with it.
function studentCardHTML(s) {
  const studentIdLabel = "#" + String(s.id).padStart(5, "0");
  const scanUrl = `${window.location.origin}/#/scan/${s.cardToken}`;
  return `<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head>
<meta charset="UTF-8" />
<title>بطاقة الطالب · ${esc(s.name)}</title>
<link href="https://fonts.googleapis.com/css2?family=Tajawal:wght@400;500;700;800&display=swap" rel="stylesheet">
<script src="https://cdn.jsdelivr.net/npm/qrcodejs@1.0.0/qrcode.min.js"></script>
<style>
  * { box-sizing: border-box; }
  body { font-family: 'Tajawal', Arial, sans-serif; background: #F7F4EE; display: flex; align-items: center; justify-content: center; min-height: 100vh; margin: 0; padding: 30px; }
  .card { width: 500px; height: 300px; background: #fff; border-radius: 18px; overflow: hidden; box-shadow: 0 10px 30px rgba(0,11,31,0.18); border: 1px solid #E4DFD4; display: flex; flex-direction: column; }
  .card-header { background: linear-gradient(135deg, #0A2147, #000B1F); border-bottom: 3px solid #C78F20; color: #fff; display: flex; align-items: center; gap: 10px; padding: 12px 18px; flex-shrink: 0; }
  .card-header img { width: 38px; height: 38px; object-fit: contain; flex-shrink: 0; }
  .card-header .inst-name { font-size: 13px; font-weight: 800; }
  .card-header .card-title { font-size: 10.5px; color: #E4B652; font-weight: 700; letter-spacing: 1px; margin-top: 1px; }
  .card-body { flex: 1; display: flex; align-items: center; gap: 20px; padding: 18px 22px; }
  .photo { width: 108px; height: 130px; border-radius: 10px; object-fit: cover; border: 3px solid #C78F20; flex-shrink: 0; background: #F1EDE4; }
  .photo-placeholder { width: 108px; height: 130px; border-radius: 10px; background: #F1EDE4; display: flex; align-items: center; justify-content: center; font-size: 42px; border: 3px solid #C78F20; flex-shrink: 0; }
  .details { flex: 1; min-width: 0; }
  .student-name { font-size: 19px; font-weight: 800; color: #000B1F; margin-bottom: 2px; }
  .student-id { font-family: monospace; direction: ltr; display: inline-block; font-size: 11.5px; color: #8A6212; background: #F5E9CC; padding: 2px 10px; border-radius: 999px; margin-bottom: 12px; }
  .info-row { font-size: 13px; padding: 6px 0; border-top: 1px solid #F1EDE4; display: flex; justify-content: space-between; gap: 10px; }
  .info-row span:first-child { color: #5A6478; font-weight: 700; }
  .info-row span:last-child { font-weight: 700; color: #0E1A33; }
  .qr-wrap { flex-shrink: 0; align-self: flex-end; text-align: center; }
  .qr-area { width: 92px; height: 92px; border-radius: 6px; overflow: hidden; }
  .qr-hint { font-size: 8.5px; color: #B4AB96; font-weight: 700; margin-top: 3px; }
  @media print { body { background: #fff; padding: 0; } .card { box-shadow: none; } }
</style>
</head>
<body>
  <div class="card">
    <div class="card-header">
      <img src="/images/logo.png" alt="شعار المعهد" />
      <div>
        <div class="inst-name">معهد هولير للتدريب والتعليم</div>
        <div class="card-title">بطاقة الطالب</div>
      </div>
    </div>
    <div class="card-body">
      ${s.photo ? `<img class="photo" src="${s.photo}" />` : `<div class="photo-placeholder">👤</div>`}
      <div class="details">
        <div class="student-name">${esc(s.name)}</div>
        <div class="student-id">${studentIdLabel}</div>
        <div class="info-row"><span>تاريخ الميلاد</span><span>${s.date_of_birth ? fmtDate(s.date_of_birth) : "—"}</span></div>
        <div class="info-row"><span>تاريخ التسجيل</span><span>${s.enroll_date ? fmtDate(s.enroll_date) : "—"}</span></div>
      </div>
      <div class="qr-wrap">
        <div class="qr-area" id="qr-area"></div>
        <div class="qr-hint">امسح لعرض بياناتك</div>
      </div>
    </div>
  </div>
  <script>
    new QRCode(document.getElementById('qr-area'), {
      text: ${JSON.stringify(scanUrl)},
      width: 92, height: 92,
      colorDark: '#000B1F', colorLight: '#ffffff'
    });
  </script>
</body>
</html>`;
}

function printStudentCard(s) {
  if (CURRENT_USER.role !== "admin") return;
  const win = window.open("", "_blank");
  if (!win) { alert("يرجى السماح بالنوافذ المنبثقة لطباعة البطاقة"); return; }
  win.document.write(studentCardHTML(s));
  win.document.close();
  win.onload = () => { win.focus(); win.print(); };
}

// Discount for ONE course of this student. It replaces the student's general discount
// for that course only. Same options as the general discount in the student form.
function openCourseDiscountForm(s, cls, onSaved) {
  const cur = cls.courseDiscount; // null when the course follows the general discount
  const type = cur ? cur.type : "percent";
  const scope = !cur || cur.scope !== "range" ? "always" : (cur.startMonth === cur.endMonth ? "single" : "range");
  const thisMonth = todayISO().slice(0, 7);
  const siblings = s.classes.filter((c) => c.course_id === cls.course_id).length;
  openModal(`خصم على كورس «${cls.course_name || cls.name}»`, `
    <div class="field-hint" style="margin:-4px 0 14px">
      هذا الخصم يخص الطالب <b>${esc(s.name)}</b> على هذا الكورس فقط، و<b>يحلّ محل</b> خصمه العام على هذا الكورس (لا يُجمع معه). باقي كورساته لا تتأثر.
      ${s.discountLabel ? `<br>الخصم العام الحالي للطالب: <b>${esc(s.discountLabel)}</b>.` : ""}
      ${siblings > 1 ? `<br>الطالب مسجل في ${siblings} فصول من هذا الكورس، والخصم يشملها كلها.` : ""}
    </div>
    <div class="form-grid-2">
      <div class="field"><label>نوع الخصم</label>
        <select id="cd-type">
          <option value="percent" ${type === "percent" ? "selected" : ""}>نسبة مئوية %</option>
          <option value="fixed" ${type === "fixed" ? "selected" : ""}>مبلغ ثابت $</option>
        </select>
      </div>
      <div class="field"><label id="cd-value-label">${type === "percent" ? "نسبة الخصم %" : "قيمة الخصم $"}</label>
        <input type="number" step="0.01" min="0" id="cd-value" value="${cur ? cur.value : ""}" />
      </div>
    </div>
    <div class="field"><label>مدة الخصم</label>
      <select id="cd-scope">
        <option value="always" ${scope === "always" ? "selected" : ""}>دائم</option>
        <option value="single" ${scope === "single" ? "selected" : ""}>شهر واحد فقط</option>
        <option value="range" ${scope === "range" ? "selected" : ""}>عدة أشهر</option>
      </select>
    </div>
    <div class="field ${scope === "single" ? "" : "hidden"}" id="cd-single"><label>الشهر</label>
      <input type="month" id="cd-single-month" value="${esc((cur && cur.startMonth) || thisMonth)}" /></div>
    <div class="form-grid-2 ${scope === "range" ? "" : "hidden"}" id="cd-range">
      <div class="field"><label>من شهر</label><input type="month" id="cd-start" value="${esc((cur && cur.startMonth) || thisMonth)}" /></div>
      <div class="field"><label>إلى شهر</label><input type="month" id="cd-end" value="${esc((cur && cur.endMonth) || "")}" /></div>
    </div>
    <div id="form-error" class="error-text hidden"></div>
    <div class="modal-actions">
      <button class="btn btn-ghost" id="cancel-btn">إلغاء</button>
      ${cur ? '<button class="btn btn-danger" id="remove-btn">إزالة خصم الكورس</button>' : ""}
      <button class="btn btn-primary" id="save-btn">حفظ الخصم</button>
    </div>`, 520);

  const typeSel = document.getElementById("cd-type");
  const scopeSel = document.getElementById("cd-scope");
  typeSel.addEventListener("change", () => {
    document.getElementById("cd-value-label").textContent = typeSel.value === "percent" ? "نسبة الخصم %" : "قيمة الخصم $";
  });
  scopeSel.addEventListener("change", () => {
    document.getElementById("cd-single").classList.toggle("hidden", scopeSel.value !== "single");
    document.getElementById("cd-range").classList.toggle("hidden", scopeSel.value !== "range");
  });
  document.getElementById("cancel-btn").addEventListener("click", closeModal);
  const url = `/students/${s.id}/course-discounts/${cls.course_id}`;
  const removeBtn = document.getElementById("remove-btn");
  if (removeBtn) removeBtn.addEventListener("click", async () => {
    removeBtn.disabled = true;
    try { await api(url, { method: "DELETE" }); closeModal(); onSaved(); }
    catch (e) { showFormError(e.message); removeBtn.disabled = false; }
  });
  document.getElementById("save-btn").addEventListener("click", async (ev) => {
    const btn = ev.currentTarget;
    const value = Number(val("cd-value"));
    if (!(value > 0)) return showFormError("أدخل قيمة خصم أكبر من صفر");
    if (typeSel.value === "percent" && value > 100) return showFormError("النسبة لا يمكن أن تتجاوز 100%");
    const payload = { discountType: typeSel.value, discountValue: value, discountScope: "always" };
    if (scopeSel.value === "single") {
      const m = val("cd-single-month");
      if (!m) return showFormError("يجب اختيار الشهر");
      Object.assign(payload, { discountScope: "range", discountStartMonth: m, discountEndMonth: m });
    } else if (scopeSel.value === "range") {
      const a = val("cd-start"), b = val("cd-end");
      if (!a) return showFormError("يجب اختيار شهر البداية");
      if (b && b < a) return showFormError("شهر النهاية قبل شهر البداية");
      Object.assign(payload, { discountScope: "range", discountStartMonth: a, discountEndMonth: b || a });
    }
    btn.disabled = true;
    try { await api(url, { method: "PUT", body: JSON.stringify(payload) }); closeModal(); onSaved(); }
    catch (e) { showFormError(e.message); btn.disabled = false; }
  });
}

function openEnrollDateForm(classId, studentId, currentDate, onSaved) {
  openModal("تعديل تاريخ التسجيل", `
    <div class="field"><label>تاريخ التسجيل في الفصل *</label><input type="date" id="f-enroll-date" value="${esc(currentDate || todayISO())}" /></div>
    <div class="field-hint">تعديل هذا التاريخ يُعيد احتساب المبلغ المستحق عن شهر التسجيل تلقائيًا حسب الأسبوع الجديد.</div>
    <div id="form-error" class="error-text hidden"></div>
    <div class="modal-actions"><button class="btn btn-ghost" id="cancel-btn">إلغاء</button><button class="btn btn-primary" id="save-btn">حفظ</button></div>
  `, 420);
  document.getElementById("cancel-btn").addEventListener("click", closeModal);
  document.getElementById("save-btn").addEventListener("click", async () => {
    const enrolledAt = val("f-enroll-date");
    if (!enrolledAt) return showFormError("التاريخ مطلوب");
    try {
      await api(`/classes/${classId}/students/${studentId}`, { method: "PUT", body: JSON.stringify({ enrolledAt }) });
      closeModal(); onSaved();
    } catch (e) { showFormError(e.message); }
  });
}

function openCloseClassForm(cls, roster, onSaved) {
  if (roster.length === 0) {
    openModal("إغلاق الفصل", `
      <p>لا يوجد طلاب مسجلون في هذا الفصل حاليًا. سيُغلق الفصل مباشرة دون تسجيل أي نتائج.</p>
      <div id="form-error" class="error-text hidden"></div>
      <div class="modal-actions"><button class="btn btn-ghost" id="cancel-btn">إلغاء</button><button class="btn btn-danger" id="confirm-close-btn" style="background:var(--danger);color:#fff;border:none">تأكيد الإغلاق</button></div>
    `, 440);
    document.getElementById("cancel-btn").addEventListener("click", closeModal);
    document.getElementById("confirm-close-btn").addEventListener("click", async () => {
      try { await api(`/classes/${cls.id}/close`, { method: "POST", body: JSON.stringify({ results: {} }) }); closeModal(); onSaved(); }
      catch (e) { showFormError(e.message); }
    });
    return;
  }
  openModal(`إغلاق الفصل · ${cls.name}`, `
    <p class="muted small" style="margin-bottom:12px">حدّد نتيجة كل طالب — سيُسجَّل هذا في ملفه الشخصي بشكل دائم. بعد الإغلاق، تتوقف رسوم هذا الفصل عن الطلاب وتتوقف إضافة مستحقات جديدة للمعلمين عنه، ولا يمكن التراجع.</p>
    <div style="max-height:320px;overflow-y:auto">
      <table class="table"><thead><tr><th>الطالب</th><th style="text-align:end">النتيجة</th></tr></thead>
      <tbody>${roster.map((s) => `<tr><td>${esc(s.name)}</td><td style="text-align:end">
        <select class="result-select" data-id="${s.id}" style="width:auto;display:inline-block">
          <option value="passed" selected>نجاح</option>
          <option value="failed">فشل</option>
        </select>
      </td></tr>`).join("")}</tbody></table>
    </div>
    <div id="form-error" class="error-text hidden"></div>
    <div class="modal-actions"><button class="btn btn-ghost" id="cancel-btn">إلغاء</button><button class="btn btn-danger" id="confirm-close-btn" style="background:var(--danger);color:#fff;border:none">تأكيد الإغلاق النهائي</button></div>
  `, 520);
  document.getElementById("cancel-btn").addEventListener("click", closeModal);
  document.getElementById("confirm-close-btn").addEventListener("click", async () => {
    const results = {};
    document.querySelectorAll(".result-select").forEach((sel) => { results[sel.dataset.id] = sel.value; });
    try {
      await api(`/classes/${cls.id}/close`, { method: "POST", body: JSON.stringify({ results }) });
      closeModal(); onSaved();
    } catch (e) { showFormError(e.message); }
  });
}

async function renderClassDetail(main, id) {
  const [c, allStudents, allTeachers, payHistory, exams] = await Promise.all([
    api("/classes/" + id), api("/students"), api("/teachers"), api("/classes/" + id + "/pay-history"), api("/classes/" + id + "/exams"),
  ]);
  const isClosed = c.status === "closed";
  const enrolledIds = new Set(c.roster.map((s) => s.id));
  const activeRosterCount = c.roster.filter((s) => !s.withdrawn_at).length;
  const available = allStudents.filter((s) => !enrolledIds.has(s.id));
  const assignedTeacherIds = new Set(c.teachers.map((t) => t.id));
  const availableTeachers = allTeachers.filter((t) => !assignedTeacherIds.has(t.id));

  function findMonth(month) {
    return payHistory.find((h) => h.month === month) || { month, amount: 0, plannedSessions: 0, sessionsGivenTotal: 0, perLesson: 0, teacherBreakdown: [], overPlanned: false };
  }
  function renderPaySummary(h) {
    return `
      <div class="muted small">
        الحصص المقررة هذا الشهر: <strong class="mono">${h.plannedSessions}</strong> —
        المُعطاة فعليًا حتى الآن: <strong class="mono">${h.sessionsGivenTotal}</strong> —
        المبلغ لكل حصة: <strong class="mono">${fmtMoney(h.perLesson)}</strong>
      </div>
      ${h.overPlanned ? `<div class="small text-danger" style="margin-top:4px">⚠ عدد الحصص المُعطاة فعليًا تجاوز العدد المقرر — راجع الخطة أو حدّث العدد المقرر.</div>` : ""}
      ${h.teacherBreakdown.length === 0 ? '<div class="muted small" style="margin-top:6px">لم يُسجَّل أي حضور بعد لهذا الشهر</div>' : `
      <table class="table" style="margin-top:8px"><thead><tr><th>المعلم</th><th style="text-align:end">الحصص المعطاة</th><th style="text-align:end">المستحق</th></tr></thead>
      <tbody>${h.teacherBreakdown.map((b) => `<tr><td>${esc(b.teacherName)}</td><td style="text-align:end">${b.sessionsGiven}</td><td class="mono" style="text-align:end">${fmtMoney(b.earned)}</td></tr>`).join("")}</tbody></table>`}`;
  }
  function renderPayHistoryTable(list) {
    if (list.length === 0) return emptyState("لا يوجد سجل سابق بعد");
    return `<table class="table"><thead><tr><th>الشهر</th><th style="text-align:end">الميزانية</th><th style="text-align:end">المقررة</th><th style="text-align:end">المعطاة</th><th style="text-align:end">لكل حصة</th></tr></thead>
      <tbody>${list.map((h) => `<tr><td class="mono">${fmtMonthShort(h.month)}</td><td class="mono" style="text-align:end">${fmtMoney(h.amount)}</td><td style="text-align:end">${h.plannedSessions}</td><td style="text-align:end">${h.sessionsGivenTotal}</td><td class="mono" style="text-align:end">${fmtMoney(h.perLesson)}</td></tr>`).join("")}</tbody></table>`;
  }

  const payMonth = todayISO().slice(0, 7);

  main.innerHTML = `
    <a href="#/classes" class="back-link">← العودة إلى الفصول</a>
    <div class="section-header" style="align-items:flex-start">
      <div>
        <div class="eyebrow">ملف الفصل</div>
        <h2>${esc(c.name)} ${deliveryBadge(c.course_delivery_mode)}${c.course_fee_type === "monthly" ? '<span class="badge badge-warning fee-type-badge">اشتراك شهري</span>' : ""}${isClosed ? '<span class="badge badge-muted fee-type-badge">مغلق</span>' : ""}</h2>
        <div class="muted small">${esc(c.course_name || "—")} · ${esc(c.teacher_name || "غير محدد")} · ${esc(c.schedule || "لا يوجد جدول محدد")} ${c.room ? "· قاعة " + esc(c.room) : ""}</div>
        ${isClosed ? `<div class="muted small" style="margin-top:4px">أُغلق هذا الفصل بتاريخ <span class="mono">${fmtDate(c.closed_at)}</span> — لا يمكن التعديل عليه.</div>` : ""}
      </div>
      ${!isClosed ? `<button class="btn btn-outline" id="close-class-btn" style="border-color:var(--danger);color:var(--danger)">🔒 إغلاق الفصل</button>` : ""}
    </div>

    <div class="card" style="margin-bottom:20px">
      <div class="card-header-row">
        <h3>المعلمون المسندون لهذا الفصل</h3>
        ${!isClosed ? `<div class="actions">
          <select id="add-teacher-select"><option value="">إضافة معلم…</option>${availableTeachers.map((t) => `<option value="${t.id}">${esc(t.name)}</option>`).join("")}</select>
          <button class="btn btn-sm" id="add-teacher-btn">+ إضافة</button>
        </div>` : ""}
      </div>
      ${!isClosed ? `<div class="field-hint" style="margin-bottom:10px">يمكن إسناد أكثر من معلم لهذا الفصل (مثلاً معلم بديل) — لكن عند تسجيل الحضور، يُختار معلم واحد فقط لكل حصة.</div>` : ""}
      ${c.teachers.length === 0 ? emptyState("لا يوجد معلمون مسندون بعد") : `
      <div class="teacher-chip-list">${c.teachers.map((t) => `
        <span class="teacher-chip">${esc(t.name)} ${!isClosed ? `<button class="chip-remove remove-teacher-btn" data-id="${t.id}" title="إزالة">✕</button>` : ""}</span>`).join("")}</div>`}
    </div>

    <div class="card" style="margin-bottom:20px">
      <h3>الأجر الشهري لهذا الفصل</h3>
      ${isClosed ? `
        ${payHistory.length === 0 ? emptyState("لا يوجد سجل أجر لهذا الفصل") : renderPayHistoryTable(payHistory)}
      ` : `
      <div class="field-hint" style="margin-bottom:10px">حدّد ميزانية إجمالية لهذا الفصل لكل شهر، <strong>وعدد الحصص المقررة له</strong> ذلك الشهر — المبلغ لكل حصة = الميزانية ÷ العدد المقرر (وليس عدد الحصص المُعطاة فعليًا حتى الآن)، حتى لا يُصرف كل المبلغ لأول حصة تُعطى. يُحتسب نصيب كل معلم حسب عدد الحصص التي أعطاها هو تحديدًا. تعديل شهر لا يغيّر أي شهر آخر.</div>
      <div class="form-grid-2">
        <div class="field"><label>الشهر</label><input type="month" id="pay-month" value="${payMonth}" /></div>
        <div class="field"><label>الميزانية الشهرية (بالدولار)</label><input type="number" step="0.01" id="pay-amount" value="${findMonth(payMonth).amount}" placeholder="0.00" /></div>
      </div>
      <div class="field" style="max-width:260px"><label>عدد الحصص المقررة هذا الشهر</label><input type="number" step="1" min="0" id="pay-planned" value="${findMonth(payMonth).plannedSessions}" placeholder="0" /></div>
      <button class="btn btn-sm btn-primary" id="save-pay-btn">حفظ لهذا الشهر</button>
      <div id="pay-summary" style="margin-top:14px">${renderPaySummary(findMonth(payMonth))}</div>
      ${payHistory.length > 1 ? `<div style="margin-top:18px"><h3 style="font-size:15px;margin-bottom:8px">سجل الأشهر السابقة</h3><div id="pay-history-table">${renderPayHistoryTable(payHistory)}</div></div>` : ""}
      `}
    </div>

    ${renderExamsCard(exams, { canAdd: true, canDelete: true })}

    <div class="card">
      <div class="card-header-row">
        <h3>الطلاب المسجلون (${activeRosterCount}${c.capacity ? ` / ${c.capacity}` : ""})</h3>
        ${!isClosed ? `<div class="actions">
          <select id="add-select"><option value="">إضافة طالب…</option>${available.map((s) => `<option value="${s.id}">${esc(s.name)}</option>`).join("")}</select>
          <input type="date" id="add-date" value="${todayISO()}" title="تاريخ التسجيل في الفصل" class="date-inline" />
          <button class="btn btn-sm" id="add-btn">+ إضافة</button>
        </div>` : ""}
      </div>
      ${c.roster.length === 0 ? emptyState("لا يوجد طلاب مسجلون بعد") : `
      <table class="table"><thead><tr><th>الاسم</th><th>الهاتف</th><th>تاريخ التسجيل في الفصل</th><th>الحالة</th><th style="text-align:end"></th></tr></thead>
      <tbody>${c.roster.map((s) => {
        const withdrawn = !!s.withdrawn_at;
        return `<tr>
          <td>${esc(s.name)}</td>
          <td class="mono">${esc(s.phone)}</td>
          <td class="mono">${fmtDate(s.enrolled_at)}</td>
          <td>${withdrawn ? `<span class="badge badge-muted" title="منسحب بتاريخ ${fmtDate(s.withdrawn_at)}">منسحب</span>` : '<span class="badge badge-success">نشط</span>'}</td>
          <td style="text-align:end">${isClosed ? "" : withdrawn
            ? `<button class="icon-btn reinstate-btn" data-id="${s.id}" title="إلغاء الانسحاب">↺</button>`
            : `<button class="icon-btn edit-enroll-btn" data-id="${s.id}" data-date="${String(s.enrolled_at).slice(0, 10)}" title="تعديل تاريخ التسجيل">✎</button><button class="icon-btn withdraw-btn" data-id="${s.id}" data-name="${esc(s.name)}" title="انسحاب">🚪</button><button class="icon-btn remove-btn" data-id="${s.id}">➖</button>`}</td>
        </tr>`;
      }).join("")}</tbody></table>`}
    </div>
    ${c.monthlyLedger ? renderLedgerCard(c.monthlyLedger, c) : ""}`;

  if (!isClosed) {
    document.getElementById("pay-month").addEventListener("change", (e) => {
      const h = findMonth(e.target.value);
      document.getElementById("pay-amount").value = h.amount;
      document.getElementById("pay-planned").value = h.plannedSessions;
      document.getElementById("pay-summary").innerHTML = renderPaySummary(h);
    });
    document.getElementById("save-pay-btn").addEventListener("click", async (e) => {
      const month = document.getElementById("pay-month").value;
      const amount = parseFloat(document.getElementById("pay-amount").value);
      const plannedSessions = parseInt(document.getElementById("pay-planned").value, 10);
      if (!month || isNaN(amount) || amount < 0) { alert("أدخل شهرًا ومبلغًا صحيحين"); return; }
      if (isNaN(plannedSessions) || plannedSessions < 0) { alert("أدخل عدد حصص مقررة صحيحًا"); return; }
      const btn = e.currentTarget;
      const original = btn.textContent;
      btn.disabled = true; btn.textContent = "جارٍ الحفظ…";
      try {
        await api("/classes/" + id + "/pay", { method: "POST", body: JSON.stringify({ month, amount, plannedSessions }) });
        renderClassDetail(main, id);
      } catch (err) {
        alert(err.message);
        btn.disabled = false; btn.textContent = original;
      }
    });
    document.getElementById("close-class-btn").addEventListener("click", () => {
      openCloseClassForm(c, c.roster, () => renderClassDetail(main, id));
    });
    document.getElementById("add-teacher-btn").addEventListener("click", async () => {
      const tid = document.getElementById("add-teacher-select").value;
      if (!tid) return;
      await api("/classes/" + id + "/teachers", { method: "POST", body: JSON.stringify({ teacherId: tid }) });
      renderClassDetail(main, id);
    });
    main.querySelectorAll(".remove-teacher-btn").forEach((b) => b.addEventListener("click", async () => {
      await api("/classes/" + id + "/teachers/" + b.dataset.id, { method: "DELETE" });
      renderClassDetail(main, id);
    }));
    document.getElementById("add-btn").addEventListener("click", async () => {
      const sid = document.getElementById("add-select").value;
      if (!sid) return;
      const enrolledAt = document.getElementById("add-date").value || todayISO();
      await api("/classes/" + id + "/students", { method: "POST", body: JSON.stringify({ studentId: sid, enrolledAt }) });
      renderClassDetail(main, id);
    });
    main.querySelectorAll(".edit-enroll-btn").forEach((b) => b.addEventListener("click", () => {
      openEnrollDateForm(id, b.dataset.id, b.dataset.date, () => renderClassDetail(main, id));
    }));
    main.querySelectorAll(".withdraw-btn").forEach((b) => b.addEventListener("click", () => {
      openWithdrawForm(id, b.dataset.id, b.dataset.name, () => renderClassDetail(main, id));
    }));
    main.querySelectorAll(".reinstate-btn").forEach((b) => b.addEventListener("click", () => {
      confirmDialog("إلغاء انسحاب هذا الطالب من الفصل؟", "سيعود نشطًا في الفصل.", async () => {
        await api(`/classes/${id}/students/${b.dataset.id}/withdraw`, { method: "DELETE" });
        renderClassDetail(main, id);
      });
    }));
    main.querySelectorAll(".remove-btn").forEach((b) => b.addEventListener("click", async () => {
      await api("/classes/" + id + "/students/" + b.dataset.id, { method: "DELETE" });
      renderClassDetail(main, id);
    }));
  }
  main.querySelectorAll(".ledger-cell[data-student]").forEach((btn) => btn.addEventListener("click", () => {
    const sid = btn.dataset.student;
    const student = allStudents.find((s) => s.id == sid);
    openPaymentForm({ fixed: true, studentId: sid, studentName: student ? student.name : "", classId: id, month: btn.dataset.month, amount: btn.dataset.amount }, () => renderClassDetail(main, id));
  }));

  document.getElementById("add-exam-btn").addEventListener("click", () => {
    openExamForm(null, async (payload) => {
      await api("/classes/" + id + "/exams", { method: "POST", body: JSON.stringify(payload) });
      renderClassDetail(main, id);
    });
  });
  main.querySelectorAll("tr[data-exam]").forEach((tr) => tr.addEventListener("click", (e) => {
    if (e.target.closest(".del-exam-btn")) return;
    openExamGradingModal("/exams/" + tr.dataset.exam, "/exams/" + tr.dataset.exam + "/results", () => renderClassDetail(main, id));
  }));
  main.querySelectorAll(".del-exam-btn").forEach((b) => b.addEventListener("click", (e) => {
    e.stopPropagation();
    confirmDialog("حذف هذا الامتحان؟", "سيُحذف مع كل الدرجات المسجلة له.", async () => {
      await api("/exams/" + b.dataset.id, { method: "DELETE" });
      renderClassDetail(main, id);
    });
  }));
}

/* ============================== SCHEDULE ============================== */
// Renders the weekly timetable shared by the admin, teacher and student schedule views.
//
// Cards are placed on a TIME AXIS: a card's vertical position comes from its start time
// and its height from its duration, on one scale shared by every day. A Wednesday 12:00
// lesson therefore sits level with 12:00 on the axis, not at the top of its column just
// because it is that day's first lesson. Lessons that overlap on the same day (different
// rooms) are laid side by side in lanes. On narrow screens, where days are stacked
// vertically and cross-day alignment is meaningless, CSS turns the same markup into a
// simple time-ordered list.
//
// cardExtra(slot) can return extra HTML appended inside each card (e.g. admin buttons).
function scheduleGridHTML(slots, cardExtra) {
  const toMin = (t) => { const [h, m] = String(t).split(":").map(Number); return h * 60 + (m || 0); };
  const valid = slots.filter((x) => /^\d{1,2}:\d{2}/.test(x.start_time) && /^\d{1,2}:\d{2}/.test(x.end_time) && toMin(x.end_time) > toMin(x.start_time));

  // Shared vertical scale, snapped to whole hours.
  let startMin = 8 * 60, endMin = 14 * 60;
  if (valid.length) {
    startMin = Math.floor(Math.min(...valid.map((x) => toMin(x.start_time))) / 60) * 60;
    endMin = Math.ceil(Math.max(...valid.map((x) => toMin(x.end_time))) / 60) * 60;
  }
  // Pixels per minute: the shortest lesson still gets room for its time and name.
  const shortest = valid.length ? Math.min(...valid.map((x) => toMin(x.end_time) - toMin(x.start_time))) : 60;
  const ppm = Math.min(4, Math.max(1.1, 100 / shortest)); // a 15-min lesson gets 60px
  // With admin buttons a card needs room for its time line plus the button pill;
  // the buttons themselves are pinned inside the card frame (see .tg-has-actions).
  const minCardPx = cardExtra ? 54 : 30;
  const height = Math.round((endMin - startMin) * ppm);
  const hourPx = 60 * ppm;

  // Lane assignment for lessons that overlap within one day.
  function layDay(daySlots) {
    const items = daySlots
      .map((x) => ({ slot: x, s: toMin(x.start_time), e: toMin(x.end_time), lane: 0, lanes: 1 }))
      .sort((a, b) => a.s - b.s || a.e - b.e);
    let cluster = [], clusterEnd = -1;
    const flush = () => {
      const laneEnds = [];
      cluster.forEach((it) => {
        let lane = laneEnds.findIndex((end) => end <= it.s);
        if (lane === -1) { lane = laneEnds.length; laneEnds.push(it.e); } else laneEnds[lane] = it.e;
        it.lane = lane;
      });
      cluster.forEach((it) => { it.lanes = laneEnds.length; });
      cluster = [];
    };
    items.forEach((it) => {
      if (cluster.length && it.s >= clusterEnd) flush();
      cluster.push(it);
      clusterEnd = Math.max(clusterEnd, it.e);
    });
    if (cluster.length) flush();
    return items;
  }

  const hours = [];
  for (let m = startMin; m <= endMin; m += 60) hours.push(m);
  const pad = (n) => String(n).padStart(2, "0");
  const axis = `
    <div class="schedule-day schedule-axis" aria-hidden="true">
      <div class="schedule-day-head">&nbsp;</div>
      <div class="schedule-day-body tg-body" style="height:${height}px">
        ${hours.map((m) => `<div class="tg-hour mono" style="top:${Math.round((m - startMin) * ppm)}px">${pad(Math.floor(m / 60))}:00</div>`).join("")}
      </div>
    </div>`;

  const days = DAY_NAMES.map((name, idx) => {
    const laid = layDay(valid.filter((x) => x.day_of_week === idx));
    const cards = laid.map((it) => {
      const x = it.slot;
      const top = Math.round((it.s - startMin) * ppm) + 1;              // 1px gap so back-to-back lessons don't merge
      // At least tall enough for the time + buttons, but NEVER taller than the lesson's
      // own slot — otherwise it would run into a back-to-back lesson below it.
      const span = (it.e - it.s) * ppm;
      const h = Math.min(Math.max(minCardPx, Math.round(span) - 2), Math.max(20, Math.floor(span) - 2));
      const width = 100 / it.lanes;
      const info = `${x.start_time} – ${x.end_time} · ${x.class_name}${x.room ? " · قاعة " + x.room : ""}${x.teacher_name ? " · " + x.teacher_name : ""}`;
      return `
        <div class="schedule-card tg-card${it.lanes > 1 ? " tg-narrow" : ""}${cardExtra ? " tg-has-actions" : ""}" title="${esc(info)}"
             style="top:${top}px;height:${h}px;inset-inline-start:calc(${width * it.lane}% + 3px);width:calc(${width}% - 6px)">
          <div class="schedule-time mono"><span>${x.start_time}</span><span class="tg-dash"> – </span><span>${x.end_time}</span></div>
          <div class="schedule-class-name">${esc(x.class_name)}</div>
          <div class="schedule-meta">${x.room ? "🏠 قاعة " + esc(x.room) : '<span class="muted">بدون قاعة محددة</span>'}</div>
          <div class="schedule-meta muted">${esc(x.teacher_name || "غير محدد")}</div>
          ${cardExtra ? cardExtra(x) : ""}
        </div>`;
    }).join("");
    return `
      <div class="schedule-day">
        <div class="schedule-day-head">${name}</div>
        <div class="schedule-day-body tg-body" style="height:${height}px;--tg-hour:${hourPx}px">
          ${laid.length ? cards : '<div class="schedule-empty">لا توجد حصص</div>'}
        </div>
      </div>`;
  }).join("");

  return axis + days;
}

function openSlotForm(slot, classes, onSaved) {
  slot = slot || {};
  const classOptions = classes.map((c) => `<option value="${c.id}" ${slot.class_id == c.id ? "selected" : ""}>${esc(c.name)}${c.room ? " — قاعة " + esc(c.room) : " — بدون قاعة"}</option>`).join("");
  openModal(slot.id ? "تعديل الحصة" : "إضافة حصة", `
    <div class="field"><label>الفصل *</label><select id="f-class"><option value="">اختر فصلاً…</option>${classOptions}</select></div>
    <div class="field"><label>اليوم *</label><select id="f-day">${DAY_NAMES.map((n, i) => `<option value="${i}" ${slot.day_of_week === i ? "selected" : ""}>${n}</option>`).join("")}</select></div>
    <div class="form-grid-2">
      <div class="field"><label>وقت البداية *</label><input type="time" id="f-start" value="${esc(slot.start_time || "")}" /></div>
      <div class="field"><label>وقت النهاية *</label><input type="time" id="f-end" value="${esc(slot.end_time || "")}" /></div>
    </div>
    <div class="field-hint" style="margin-bottom:10px">القاعة تُؤخذ تلقائيًا من بيانات الفصل. إذا اخترت وقتًا يتعارض مع فصل آخر في نفس القاعة، سيرفض النظام الحفظ — أما الفصول في قاعات مختلفة فيمكنها التزامن بلا مشكلة.</div>
    <div id="form-error" class="error-text hidden"></div>
    <div class="modal-actions"><button class="btn btn-ghost" id="cancel-btn">إلغاء</button><button class="btn btn-primary" id="save-btn">حفظ</button></div>
  `, 480);
  document.getElementById("cancel-btn").addEventListener("click", closeModal);
  document.getElementById("save-btn").addEventListener("click", async () => {
    const classId = document.getElementById("f-class").value;
    const dayOfWeek = document.getElementById("f-day").value;
    const startTime = val("f-start");
    const endTime = val("f-end");
    if (!classId || !startTime || !endTime) return showFormError("الفصل ووقت البداية والنهاية مطلوبة");
    if (startTime >= endTime) return showFormError("وقت النهاية يجب أن يكون بعد وقت البداية");
    try {
      const payload = { classId, dayOfWeek, startTime, endTime };
      if (slot.id) await api("/schedule/" + slot.id, { method: "PUT", body: JSON.stringify(payload) });
      else await api("/schedule", { method: "POST", body: JSON.stringify(payload) });
      closeModal(); onSaved();
    } catch (e) { showFormError(e.message); }
  });
}

async function renderSchedule(main) {
  const [slots, allClasses] = await Promise.all([api("/schedule"), api("/classes")]);
  const classes = allClasses.filter((c) => c.status !== "closed");
  main.innerHTML = `
    <div class="section-header">
      <div><div class="eyebrow">${slots.length} حصة مجدولة</div><h2>الجدول الدراسي</h2></div>
      <div class="actions"><button class="btn btn-primary" id="add-slot">+ إضافة حصة</button></div>
    </div>
    <div class="schedule-grid" id="schedule-grid"></div>`;

  if (classes.length === 0) {
    document.getElementById("schedule-grid").innerHTML = emptyState("لا توجد فصول نشطة", "أنشئ فصلاً أولاً من صفحة الفصول، أو كل الفصول الحالية مغلقة.");
    document.getElementById("add-slot").disabled = true;
    return;
  }

  function draw() {
    const grid = document.getElementById("schedule-grid");
    grid.innerHTML = scheduleGridHTML(slots, (s) => `
      <div class="schedule-actions">
        <button class="icon-btn edit-slot-btn" data-id="${s.id}">✎</button>
        <button class="icon-btn del-slot-btn" data-id="${s.id}">🗑</button>
      </div>`);

    grid.querySelectorAll(".edit-slot-btn").forEach((b) => b.addEventListener("click", () => {
      openSlotForm(slots.find((s) => s.id == b.dataset.id), classes, () => renderSchedule(main));
    }));
    grid.querySelectorAll(".del-slot-btn").forEach((b) => b.addEventListener("click", () => {
      const s = slots.find((x) => x.id == b.dataset.id);
      confirmDialog("حذف هذه الحصة من الجدول؟", `${s.class_name} · ${DAY_NAMES[s.day_of_week]} ${s.start_time}–${s.end_time}`, async () => {
        await api("/schedule/" + s.id, { method: "DELETE" });
        renderSchedule(main);
      });
    }));
  }
  draw();
  document.getElementById("add-slot").addEventListener("click", () => openSlotForm(null, classes, () => renderSchedule(main)));
}

/* ============================== ATTENDANCE ============================== */
async function renderAttendance(main) {
  const allClasses = await api("/classes");
  const classes = allClasses.filter((c) => c.status !== "closed");
  main.innerHTML = `
    <div class="section-header"><div><div class="eyebrow">تسجيل الحضور</div><h2>الحضور</h2></div></div>
    <div class="attendance-controls">
      <div class="field"><label>الفصل *</label><select id="f-class"><option value="">اختر فصلاً…</option>${classes.map((c) => `<option value="${c.id}">${esc(c.name)}</option>`).join("")}</select></div>
      <div class="field"><label>التاريخ *</label><input type="date" id="f-date" value="${todayISO()}" /></div>
      <div class="field"><label>المعلم الذي أعطى الدرس *</label><select id="f-teacher"><option value="">اختر معلمًا…</option></select></div>
      <button class="btn btn-primary" id="save-attendance" disabled>✓ حفظ الحضور</button>
    </div>
    <div id="attendance-body">${emptyState("اختر فصلاً لتسجيل الحضور")}</div>`;

  if (classes.length === 0) { document.getElementById("attendance-body").innerHTML = emptyState("لا توجد فصول نشطة", "كل الفصول إما غير موجودة أو مغلقة."); return; }

  const classSelect = document.getElementById("f-class");
  const dateInput = document.getElementById("f-date");
  const teacherSelect = document.getElementById("f-teacher");
  const saveBtn = document.getElementById("save-attendance");
  let currentRecords = {};
  let currentRoster = [];
  let lastSessions = [];

  async function loadRoster() {
    const classId = classSelect.value;
    const date = dateInput.value;
    const body = document.getElementById("attendance-body");
    saveBtn.disabled = !classId;
    if (!classId) { body.innerHTML = emptyState("اختر فصلاً لتسجيل الحضور"); teacherSelect.innerHTML = '<option value="">اختر معلمًا…</option>'; return; }

    const cls = await api("/classes/" + classId);
    currentRoster = cls.roster.filter((s) => isEnrolledOnDate(s, date));
    teacherSelect.innerHTML = '<option value="">اختر معلمًا…</option>' + cls.teachers.map((t) => `<option value="${t.id}">${esc(t.name)}</option>`).join("");
    if (cls.teachers.length === 0) {
      body.innerHTML = emptyState("لا يوجد معلمون مسندون لهذا الفصل", "أضف معلمًا من صفحة الفصل قبل تسجيل الحضور.");
      return;
    }
    if (currentRoster.length === 0) { body.innerHTML = emptyState("لا يوجد طلاب مسجلون في هذا الفصل", "أضف الطلاب من صفحة الفصول."); return; }

    lastSessions = await api("/attendance?classId=" + classId);
    const existing = lastSessions.find((s) => s.date === date);
    teacherSelect.value = existing && existing.teacher_id ? existing.teacher_id : (cls.teachers.length === 1 ? cls.teachers[0].id : "");
    currentRecords = {};
    currentRoster.forEach((s) => { currentRecords[s.id] = (existing && existing.records[s.id]) || "present"; });
    drawBoard();
  }

  function drawBoard() {
    const labelFor = { present: "حاضر", late: "متأخر", absent: "غائب" };
    const toneFor = { present: "badge-success", late: "badge-warning", absent: "badge-danger" };
    document.getElementById("attendance-body").innerHTML = `
      <div class="grid-2">
        <div class="card no-pad">
          <table class="table"><thead><tr><th>الطالب</th><th style="text-align:end">الحالة</th></tr></thead>
          <tbody>${currentRoster.map((s) => `<tr><td>${esc(s.name)}</td><td style="text-align:end"><button class="status-btn badge ${toneFor[currentRecords[s.id]]}" data-id="${s.id}">${labelFor[currentRecords[s.id]]}</button></td></tr>`).join("")}</tbody></table>
          <div class="hint">انقر على شارة الحالة للتنقل بين حاضر ← متأخر ← غائب.</div>
        </div>
        <div class="card" id="history-card">
          <h3>سجل الجلسات</h3>
          ${lastSessions.length === 0 ? emptyState("لا توجد جلسات مسجلة") : `<div class="history-list">${lastSessions.map((h) => {
            const vals = Object.values(h.records || {});
            const p = vals.filter((v) => v === "present").length;
            return `<button class="history-item ${h.date === dateInput.value ? "active" : ""}" data-date="${h.date}"><span class="mono">${fmtDate(h.date)}</span><span class="muted">${p}/${vals.length} حاضر${h.teacher_name ? " · " + esc(h.teacher_name) : ""}</span></button>`;
          }).join("")}</div>`}
        </div>
      </div>`;
    document.querySelectorAll(".status-btn").forEach((b) => b.addEventListener("click", () => {
      const order = ["present", "late", "absent"];
      currentRecords[b.dataset.id] = order[(order.indexOf(currentRecords[b.dataset.id]) + 1) % 3];
      drawBoard();
    }));
    document.querySelectorAll(".history-item").forEach((b) => b.addEventListener("click", () => { dateInput.value = b.dataset.date; loadRoster(); }));
  }

  classSelect.addEventListener("change", loadRoster);
  dateInput.addEventListener("change", loadRoster);

  function doSaveAttendance() {
    api("/attendance", { method: "POST", body: JSON.stringify({ classId: classSelect.value, date: dateInput.value, records: currentRecords, teacherId: teacherSelect.value }) })
      .then(() => {
        const original = saveBtn.textContent;
        saveBtn.textContent = "✓ تم الحفظ";
        setTimeout(() => { saveBtn.textContent = original; }, 1200);
        loadRoster();
      })
      .catch((e) => alert(e.message));
  }
  saveBtn.addEventListener("click", () => {
    if (!teacherSelect.value) { alert("يرجى اختيار المعلم الذي أعطى الدرس قبل الحفظ"); return; }
    if (dateInput.value !== todayISO()) {
      const cls = classes.find((c) => String(c.id) === String(classSelect.value));
      confirmDialog(
        `هل أنت متأكد من رغبتك في تعديل حضور درس ${cls ? cls.name : ""} يوم ${fmtDate(dateInput.value)}؟`,
        "",
        doSaveAttendance,
        { confirmLabel: "تعديل", danger: false }
      );
    } else {
      doSaveAttendance();
    }
  });

  classSelect.value = classes[0].id;
  loadRoster();
}

/* ============================== PAYMENTS ============================== */
async function openPaymentForm(opts, onSaved) {
  opts = opts || {};
  let students = [];
  if (!opts.fixed) students = await api("/students");
  const studentOptionsHtml = students.map((s) => `<option value="${s.id}">${esc(s.name)}</option>`).join("");

  const editing = opts.payment || null; // edit mode: correct an existing payment
  const methods = editing && editing.method && !METHOD_OPTIONS.includes(editing.method) ? [...METHOD_OPTIONS, editing.method] : METHOD_OPTIONS;
  openModal((editing ? "تعديل دفعة" : "تسجيل دفعة") + (opts.fixed ? " · " + opts.studentName : ""), `
    ${opts.fixed ? "" : `<div class="field"><label>الطالب *</label><select id="f-student"><option value="">اختر طالبًا…</option>${studentOptionsHtml}</select></div>`}
    <div class="field" id="class-field-wrap"><label>الفصل (اختياري لدفعات الاشتراك الشهري)</label><select id="f-class"><option value="">بدون ربط (دفعة عامة)</option></select></div>
    <div class="field hidden" id="month-field-wrap"><label>الشهر *</label><input type="month" id="f-month" /></div>
    <div class="form-grid-2">
      <div class="field"><label>المبلغ *</label><input type="number" step="0.01" id="f-amount" placeholder="0.00" /></div>
      <div class="field"><label>التاريخ *</label><input type="date" id="f-date" value="${esc(editing ? editing.date : todayISO())}" /></div>
      <div class="field"><label>طريقة الدفع</label><select id="f-method">${methods.map((m) => `<option ${editing && editing.method === m ? "selected" : ""}>${esc(m)}</option>`).join("")}</select></div>
    </div>
    <div class="field"><label>ملاحظة</label><input id="f-note" value="${esc(editing ? editing.note || "" : "")}" /></div>
    ${editing ? '<div class="field-hint">يُعاد حساب رصيد الطالب تلقائيًا، ويُسجَّل التعديل (القيمة قبل وبعد) في سجل العمليات.</div>' : ""}
    <div id="form-error" class="error-text hidden"></div>
    <div class="modal-actions"><button class="btn btn-ghost" id="cancel-btn">إلغاء</button><button class="btn btn-primary" id="save-btn">${editing ? "حفظ التعديل" : "حفظ الدفعة"}</button></div>
  `, 480);

  document.getElementById("cancel-btn").addEventListener("click", closeModal);

  const classSelect = document.getElementById("f-class");
  const monthWrap = document.getElementById("month-field-wrap");
  const monthInput = document.getElementById("f-month");
  const amountInput = document.getElementById("f-amount");
  let monthlyClasses = [];
  let amountAuto = false;

  let oneTimeLinked = null; // when editing a payment already tied to a one-time-fee class
  function populateClasses(classes) {
    monthlyClasses = classes.filter((c) => c.fee_type === "monthly");
    oneTimeLinked = editing && editing.class_id ? classes.find((c) => c.id === editing.class_id && c.fee_type !== "monthly") || null : null;
    classSelect.innerHTML = `<option value="">بدون ربط (دفعة عامة)</option>` +
      monthlyClasses.map((c) => `<option value="${c.id}">${esc(c.name)} — ${fmtMoney(c.effectiveFee)}/شهريًا</option>`).join("") +
      (oneTimeLinked ? `<option value="${oneTimeLinked.id}">${esc(oneTimeLinked.name)} — رسوم لمرة واحدة</option>` : "");
    if (opts.classId) classSelect.value = opts.classId;
    onClassOrMonthChange();
  }
  function amountDueFor(cid, month) {
    const found = monthlyClasses.find((c) => String(c.id) === String(cid));
    if (!found) return null;
    const fromSchedule = (found.monthlyStatus || []).find((m) => m.month === month);
    // Months beyond the precomputed schedule (i.e. in the future) are always billed in full
    // (at this student's discounted rate), since only the enrollment month itself is prorated.
    return fromSchedule ? fromSchedule.amountDue : found.effectiveFee;
  }
  function onClassOrMonthChange() {
    const cid = classSelect.value;
    if (cid && !(oneTimeLinked && String(oneTimeLinked.id) === cid)) {
      monthWrap.classList.remove("hidden");
      if (!monthInput.value) monthInput.value = opts.month || todayISO().slice(0, 7);
      if (!amountInput.value || amountAuto) {
        const due = amountDueFor(cid, monthInput.value);
        if (due !== null) { amountInput.value = due; amountAuto = true; }
      }
    } else {
      monthWrap.classList.add("hidden");
    }
  }
  classSelect.addEventListener("change", onClassOrMonthChange);
  monthInput.addEventListener("change", onClassOrMonthChange);
  amountInput.addEventListener("input", () => { amountAuto = false; });

  if (opts.fixed) {
    const detail = await api("/students/" + opts.studentId);
    populateClasses(detail.classes.map((c) => ({ id: c.id, name: c.name, fee: c.fee, effectiveFee: c.effectiveFee, fee_type: c.fee_type, monthlyStatus: c.monthlyStatus })));
  } else {
    populateClasses([]);
    document.getElementById("f-student").addEventListener("change", async (e) => {
      const sid = e.target.value;
      if (!sid) { populateClasses([]); return; }
      const detail = await api("/students/" + sid);
      populateClasses(detail.classes.map((c) => ({ id: c.id, name: c.name, fee: c.fee, effectiveFee: c.effectiveFee, fee_type: c.fee_type, monthlyStatus: c.monthlyStatus })));
    });
  }

  if (opts.amount) amountInput.value = opts.amount;
  if (opts.month) monthInput.value = opts.month;
  if (editing) { amountInput.value = editing.amount; amountAuto = false; }

  document.getElementById("save-btn").addEventListener("click", async (ev) => {
    const btn = ev.currentTarget;
    if (btn.disabled) return;
    const studentId = opts.fixed ? opts.studentId : document.getElementById("f-student").value;
    const amount = parseFloat(val("f-amount"));
    const date = val("f-date");
    const classId = classSelect.value || null;
    const isOneTime = oneTimeLinked && String(oneTimeLinked.id) === classId;
    const month = classId && !isOneTime ? monthInput.value : null;
    if (!studentId || !amount || amount <= 0 || !date) return showFormError("الطالب والمبلغ والتاريخ مطلوبة");
    if (classId && !isOneTime && !month) return showFormError("الشهر مطلوب عند ربط الدفعة بفصل اشتراك شهري");
    btn.disabled = true;
    try {
      if (editing) await api("/payments/" + editing.id, { method: "PUT", body: JSON.stringify({ amount, date, method: val("f-method"), note: val("f-note"), classId, month }) });
      else await api("/payments", { method: "POST", body: JSON.stringify({ studentId, amount, date, method: val("f-method"), note: val("f-note"), classId, month }) });
      closeModal(); onSaved();
    } catch (e) { showFormError(e.message); btn.disabled = false; }
  });
}

async function renderPayments(main) {
  const [payments, students] = await Promise.all([api("/payments"), api("/students")]);
  const totalCollected = payments.reduce((s, p) => s + p.amount, 0);
  const monthPrefix = todayISO().slice(0, 7);
  const monthTotal = payments.filter((p) => p.date.slice(0, 7) === monthPrefix).reduce((s, p) => s + p.amount, 0);
  const outstanding = students.reduce((s, st) => s + Math.max(0, st.balance), 0);

  main.innerHTML = `
    <div class="section-header">
      <div><div class="eyebrow">الرسوم الدراسية</div><h2>المدفوعات</h2></div>
      <div class="actions"><input class="search-input" id="search" placeholder="بحث باسم الطالب…" /><button class="btn btn-primary" id="add-payment">+ تسجيل دفعة</button></div>
    </div>
    <div class="stat-grid">
      ${statCard("إجمالي المحصّل", fmtMoney(totalCollected), "", "success")}
      ${statCard("هذا الشهر", fmtMoney(monthTotal))}
      ${statCard("المستحق", fmtMoney(outstanding), "", outstanding > 0 ? "danger" : "success")}
    </div>
    <div class="card no-pad"><table class="table"><thead><tr><th>#</th><th>الطالب</th><th>التاريخ</th><th>الفصل / الشهر</th><th>طريقة الدفع</th><th>ملاحظة</th><th style="text-align:end">المبلغ</th><th></th></tr></thead><tbody id="tbody"></tbody></table></div>`;

  function draw(list) {
    const body = document.getElementById("tbody");
    body.innerHTML = list.length === 0 ? `<tr><td colspan="8">${emptyState("لا توجد دفعات مسجلة")}</td></tr>` : list.map((p, i) => `
      <tr><td class="rowno">${String(i + 1).padStart(2, "0")}</td><td class="strong">${esc(p.student_name)}</td><td class="mono">${fmtDate(p.date)}</td>
      <td class="muted small">${p.class_name ? esc(p.class_name) + (p.month ? " · " + fmtMonthShort(p.month) : "") : "—"}</td>
      <td>${esc(p.method || "")}</td><td class="muted">${esc(p.note || "—")}</td><td class="mono" style="text-align:end">${fmtMoney(p.amount)}</td>
      <td style="text-align:end;white-space:nowrap"><button class="icon-btn edit-btn" data-id="${p.id}" title="تعديل" aria-label="تعديل الدفعة">✎</button><button class="icon-btn del-btn" data-id="${p.id}" title="حذف" aria-label="حذف الدفعة">🗑</button></td></tr>`).join("");
    body.querySelectorAll(".edit-btn").forEach((b) => b.addEventListener("click", () => {
      const p = list.find((x) => x.id == b.dataset.id);
      openPaymentForm({ fixed: true, studentId: p.student_id, studentName: p.student_name, classId: p.class_id, month: p.month, payment: p }, () => renderPayments(main));
    }));
    body.querySelectorAll(".del-btn").forEach((b) => b.addEventListener("click", () => {
      const p = list.find((x) => x.id == b.dataset.id);
      confirmDialog("حذف سجل هذه الدفعة؟", `${p.student_name} · ${fmtMoney(p.amount)} بتاريخ ${fmtDate(p.date)}`, async () => { await api("/payments/" + p.id, { method: "DELETE" }); renderPayments(main); });
    }));
  }
  draw(payments);
  document.getElementById("search").addEventListener("input", (e) => { const q = e.target.value.toLowerCase(); draw(payments.filter((p) => (p.student_name || "").toLowerCase().includes(q))); });
  document.getElementById("add-payment").addEventListener("click", () => openPaymentForm({ fixed: false }, () => renderPayments(main)));
}

/* ============================== ACCOUNTS ==============================
   The accounts page (expenses by nested item, monthly view, assets register) lives in
   public/js/accounts.js — renderAccounts() is defined there. */

/* ============================== TEACHER PORTAL ============================== */
async function renderTeacherPayroll(main) {
  const p = await api("/me/teacher");
  main.innerHTML = `
    <div class="eyebrow">أجري</div>
    <h2>المستحقات</h2>
    <div class="stat-grid" style="margin-top:16px">
      ${statCard("المستحق", fmtMoney(p.amountDue) + (p.incomplete ? " *" : ""))}
      ${statCard("المدفوع", fmtMoney(p.paid), "", "success")}
      ${statCard("المتبقي", fmtMoney(p.remaining), "", p.remaining > 0 ? "danger" : "success")}
    </div>
    ${(p.warnings || []).map((w) => `<div class="fee-banner fee-banner-warning" style="margin-top:14px"><div class="fee-banner-msg">⚠ تنبيه</div><div class="fee-banner-total">${esc(w.message)}</div></div>`).join("")}
    <div class="card" style="margin-top:20px">
      <h3>تفصيل المستحقات حسب الفصل والشهر</h3>
      ${p.breakdown.length === 0 ? emptyState("لا توجد حصص مسجلة باسمك بعد") : `
      <table class="table"><thead><tr><th>الفصل</th><th>الشهر</th><th style="text-align:end">حصصي</th><th style="text-align:end">الحصص المقررة للفصل</th><th style="text-align:end">لكل حصة</th><th style="text-align:end">مستحقي</th></tr></thead>
      <tbody>${p.breakdown.map((b) => `<tr><td class="strong">${esc(b.className)}</td><td class="mono">${fmtMonthShort(b.month)}</td><td style="text-align:end">${b.sessionsGiven}</td><td style="text-align:end">${b.unconfigured ? '<span class="text-danger" title="لم تُحدَّد ميزانية/حصص هذا الشهر">غير محددة</span>' : b.plannedSessions}</td><td class="mono" style="text-align:end">${fmtMoney(b.perLesson)}</td><td class="mono" style="text-align:end">${fmtMoney(b.earned)}${b.unconfigured ? '<span class="text-danger"> *</span>' : ""}</td></tr>`).join("")}</tbody></table>`}
    </div>`;
}

async function renderTeacherHome(main) {
  const p = await api("/me/teacher");
  const examsByClass = {};
  await Promise.all(p.classes.map(async (c) => {
    examsByClass[c.id] = await api("/me/teacher/exams?classId=" + c.id);
  }));

  function renderExamsMini(classId, className) {
    const exams = examsByClass[classId] || [];
    return `
      <div style="margin-top:10px">
        <div class="card-header-row" style="margin-bottom:6px">
          <span class="muted small" style="font-weight:700">الامتحانات</span>
          <button class="btn btn-sm btn-outline add-exam-btn" data-class="${classId}" data-class-name="${esc(className)}">+ امتحان</button>
        </div>
        ${exams.length === 0 ? '<div class="muted small">لا توجد امتحانات بعد</div>' : `
        <div class="teacher-roster-list">
          ${exams.map((e) => `<div class="teacher-roster-row exam-row" data-exam="${e.id}" style="cursor:pointer">
            <span>${esc(e.title)} <span class="muted small mono">${fmtDate(e.exam_date)}</span></span>
            <span class="mono small">${e.gradedCount} مصحح · ${e.average !== null && e.average !== undefined ? "معدل " + e.average : "—"}</span>
          </div>`).join("")}
        </div>`}
      </div>`;
  }

  main.innerHTML = `
    <div class="eyebrow">فصولي</div>
    <h2>${esc(p.teacher.name)}</h2>
    <div class="contact-line">
      <span class="mono">📞 ${esc(p.teacher.phone)}</span>
      ${p.teacher.email ? `<span>✉ ${esc(p.teacher.email)}</span>` : ""}
      ${p.teacher.specialty ? `<span>${esc(p.teacher.specialty)}</span>` : ""}
    </div>
    <div class="card" style="margin-top:20px">
      <h3>فصولي (${p.classes.length})</h3>
      ${p.classes.length === 0 ? emptyState("لا توجد فصول مسندة إليك بعد") : p.classes.map((c) => `
        <div class="mini-row">
          <div class="strong">${esc(c.name)} ${deliveryBadge(c.course_delivery_mode)}${c.status === "closed" ? ' <span class="badge badge-muted fee-type-badge">مغلق</span>' : ""}</div>
          <div class="muted small">${esc(c.course_name || "—")} · ${esc(c.schedule || "لا يوجد جدول محدد")} ${c.room ? "· قاعة " + esc(c.room) : ""}</div>
          ${c.roster.length === 0 ? '<div class="muted small" style="margin-top:6px">لا يوجد طلاب</div>' : `
          <div class="teacher-roster-list">
            ${c.roster.map((s) => `
              <div class="teacher-roster-row">
                <span>${esc(s.name)}</span>
                <button class="btn btn-sm btn-outline add-note-btn" data-student="${s.id}" data-student-name="${esc(s.name)}" data-class="${c.id}" data-class-name="${esc(c.name)}">+ ملاحظة</button>
              </div>`).join("")}
          </div>`}
          ${renderExamsMini(c.id, c.name)}
        </div>`).join("")}
    </div>`;

  main.querySelectorAll(".add-note-btn").forEach((b) => b.addEventListener("click", () => {
    openTeacherNoteModal(b.dataset.student, b.dataset.studentName, b.dataset.class, b.dataset.className);
  }));
  main.querySelectorAll(".add-exam-btn").forEach((b) => b.addEventListener("click", () => {
    openExamForm(null, async (payload) => {
      await api("/me/teacher/exams", { method: "POST", body: JSON.stringify({ ...payload, classId: b.dataset.class }) });
      renderTeacherHome(main);
    });
  }));
  main.querySelectorAll(".exam-row").forEach((row) => row.addEventListener("click", () => {
    openExamGradingModal(`/me/teacher/exams/${row.dataset.exam}`, `/me/teacher/exams/${row.dataset.exam}/results`, () => renderTeacherHome(main));
  }));
}

async function openTeacherNoteModal(studentId, studentName, classId, className) {
  const notes = await api(`/me/teacher/notes?studentId=${studentId}&classId=${classId}`);
  openModal(`ملاحظات · ${studentName} · ${className}`, `
    <div style="max-height:240px;overflow-y:auto;margin-bottom:14px">
      ${notes.length === 0 ? emptyState("لا توجد ملاحظات سابقة") : notes.map((n) => `
        <div class="mini-row">
          <div class="card-header-row" style="margin-bottom:4px">
            <span class="muted small">${esc(n.teacher_name || "أنت")}</span>
            <span class="mono muted small">${fmtDate(n.created_at)}</span>
          </div>
          <div class="small">${esc(n.note)}</div>
        </div>`).join("")}
    </div>
    <div class="field"><label>ملاحظة جديدة</label><textarea id="f-note" placeholder="مثال: تحسّن ملحوظ هذا الشهر، يحتاج مراجعة إضافية..."></textarea></div>
    <div id="form-error" class="error-text hidden"></div>
    <div class="modal-actions"><button class="btn btn-ghost" id="cancel-btn">إغلاق</button><button class="btn btn-primary" id="save-note-btn">إضافة الملاحظة</button></div>
  `, 480);
  document.getElementById("cancel-btn").addEventListener("click", closeModal);
  document.getElementById("save-note-btn").addEventListener("click", async () => {
    const note = val("f-note");
    if (!note) return showFormError("نص الملاحظة مطلوب");
    try {
      await api("/me/teacher/notes", { method: "POST", body: JSON.stringify({ studentId, classId, note }) });
      closeModal();
    } catch (e) { showFormError(e.message); }
  });
}

async function renderTeacherSchedule(main) {
  const slots = await api("/me/teacher/schedule");
  main.innerHTML = `
    <div class="section-header"><div><div class="eyebrow">${slots.length} حصة مجدولة</div><h2>الجدول الدراسي</h2></div></div>
    <div class="schedule-grid">${scheduleGridHTML(slots)}</div>`;
}

async function renderTeacherAttendance(main) {
  const profile = await api("/me/teacher");
  const classes = profile.classes.filter((c) => c.status !== "closed");
  const today = todayISO();
  main.innerHTML = `
    <div class="section-header"><div><div class="eyebrow">تسجيل الحضور</div><h2>الحضور</h2></div></div>
    <div class="attendance-controls">
      <div class="field"><label>الفصل *</label><select id="f-class"><option value="">اختر فصلاً…</option>${classes.map((c) => `<option value="${c.id}">${esc(c.name)}</option>`).join("")}</select></div>
      <div class="field"><label>التاريخ</label><input type="date" id="f-date" value="${today}" disabled /></div>
      <button class="btn btn-primary" id="save-attendance" disabled>✓ حفظ الحضور</button>
    </div>
    <div id="attendance-body">${emptyState("اختر فصلاً لتسجيل الحضور")}</div>`;

  if (classes.length === 0) { document.getElementById("attendance-body").innerHTML = emptyState("لا توجد فصول نشطة مسندة إليك"); return; }

  const classSelect = document.getElementById("f-class");
  const saveBtn = document.getElementById("save-attendance");
  let currentRecords = {};
  let currentRoster = [];

  async function loadRoster() {
    const classId = classSelect.value;
    const body = document.getElementById("attendance-body");
    saveBtn.disabled = !classId;
    if (!classId) { body.innerHTML = emptyState("اختر فصلاً لتسجيل الحضور"); return; }
    const cls = classes.find((c) => String(c.id) === String(classId));
    currentRoster = cls.roster.filter((s) => isEnrolledOnDate(s, today));
    if (currentRoster.length === 0) { body.innerHTML = emptyState("لا يوجد طلاب مسجلون في هذا الفصل"); return; }

    // Only today's own session (if it's already been taken once and is being touched
    // up) is ever loaded — a teacher has no way to reach any other date from here.
    const sessions = await api("/me/teacher/attendance?classId=" + classId);
    const existing = sessions.find((s) => s.date === today);
    currentRecords = {};
    currentRoster.forEach((s) => { currentRecords[s.id] = (existing && existing.records[s.id]) || "present"; });
    drawBoard();
  }

  function drawBoard() {
    const labelFor = { present: "حاضر", late: "متأخر", absent: "غائب" };
    const toneFor = { present: "badge-success", late: "badge-warning", absent: "badge-danger" };
    document.getElementById("attendance-body").innerHTML = `
      <div class="card no-pad">
        <table class="table"><thead><tr><th>الطالب</th><th style="text-align:end">الحالة</th></tr></thead>
        <tbody>${currentRoster.map((s) => `<tr><td>${esc(s.name)}</td><td style="text-align:end"><button class="status-btn badge ${toneFor[currentRecords[s.id]]}" data-id="${s.id}">${labelFor[currentRecords[s.id]]}</button></td></tr>`).join("")}</tbody></table>
        <div class="hint">انقر على شارة الحالة للتنقل بين حاضر ← متأخر ← غائب.</div>
      </div>`;
    document.querySelectorAll(".status-btn").forEach((b) => b.addEventListener("click", () => {
      const order = ["present", "late", "absent"];
      currentRecords[b.dataset.id] = order[(order.indexOf(currentRecords[b.dataset.id]) + 1) % 3];
      drawBoard();
    }));
  }

  classSelect.addEventListener("change", loadRoster);
  saveBtn.addEventListener("click", async () => {
    await api("/me/teacher/attendance", { method: "POST", body: JSON.stringify({ classId: classSelect.value, date: today, records: currentRecords }) });
    const original = saveBtn.textContent;
    saveBtn.textContent = "✓ تم الحفظ";
    setTimeout(() => { saveBtn.textContent = original; }, 1200);
    loadRoster();
  });

  classSelect.value = classes[0].id;
  loadRoster();
}

/* ============================== STUDENT PORTAL ============================== */
async function renderStudentHome(main) {
  const s = await api("/me/student");
  main.innerHTML = `
    <div class="eyebrow">ملفي الشخصي</div>
    <h2>${esc(s.name)}</h2>
    <div class="contact-line">
      <span class="mono">📞 ${esc(s.phone)}</span>
      ${s.email ? `<span>✉ ${esc(s.email)}</span>` : ""}
    </div>
    <div class="stat-grid" style="margin-top:16px">
      ${statCard("نسبة الحضور", s.attendancePct === null ? "—" : s.attendancePct + "%")}
    </div>
    <div class="card" style="margin-top:20px">
      <h3>فصولي</h3>
      ${s.classes.length === 0 ? emptyState("غير مسجل في أي فصل") : s.classes.map((c) => `
        <div class="mini-row">
          <div class="strong">${esc(c.name)} ${deliveryBadge(c.course_delivery_mode)}${c.fee_type === "monthly" ? '<span class="badge badge-accent fee-type-badge">اشتراك شهري</span>' : ""}${c.status === "closed" ? '<span class="badge badge-muted fee-type-badge">مغلق</span>' : ""}${c.withdrawn_at ? `<span class="badge badge-danger fee-type-badge" title="منسحب بتاريخ ${fmtDate(c.withdrawn_at)}">منسحب</span>` : ""}</div>
          <div class="muted small">${esc(c.course_name || "—")} · ${esc(c.teacher_name || "غير محدد")}</div>
        </div>`).join("")}
    </div>
    ${renderCompletionsCard(s.completions)}
    ${renderNotesCard(s.notes, { canAdd: false, canDelete: false })}
    ${renderExamResultsCard(s.examResults)}`;
}

async function renderStudentFees(main) {
  const s = await api("/me/student");
  const fs = s.feeSummary;
  const tone = fs.totalDue > 0 ? (fs.hasBacklog ? "danger" : "warning") : "success";
  const icon = fs.totalDue > 0 ? "⚠️" : "✅";

  main.innerHTML = `
    <div class="eyebrow">الرسوم والمدفوعات</div>
    <h2>${esc(s.name)} ${s.discountLabel ? `<span class="badge badge-accent fee-type-badge">خصم خاص ${s.discountLabel}</span>` : ""}</h2>
    <div class="fee-banner fee-banner-${tone}" style="margin-top:16px">
      <div class="fee-banner-msg">${icon} ${esc(fs.message)}</div>
      ${fs.totalDue > 0 ? `<div class="fee-banner-total">المبلغ المطلوب دفعه: <strong>${fmtMoney(fs.totalDue)}</strong></div>` : ""}
    </div>
    <div class="card" style="margin-top:20px">
      <h3>${fs.hasBacklog ? "الأشهر المستحقة" : "آخر شهر"}</h3>
      ${fs.items.length === 0 ? emptyState("لا توجد بيانات اشتراك شهري") : `
      <table class="table"><thead><tr><th>الفصل</th><th>الشهر</th><th style="text-align:end">المبلغ</th><th style="text-align:end">المدفوع</th><th style="text-align:end">الحالة</th></tr></thead>
      <tbody>${fs.items.map((it) => `<tr>
        <td class="strong">${esc(it.className)}</td>
        <td class="mono">${esc(it.monthLabel)}</td>
        <td class="mono" style="text-align:end">${fmtMoney(it.amountDue)}</td>
        <td class="mono" style="text-align:end">${fmtMoney(it.paidAmount)}</td>
        <td style="text-align:end"><span class="badge ${it.status === "paid" ? "badge-success" : it.status === "partial" ? "badge-warning" : "badge-danger"}">${it.status === "paid" ? "مدفوع" : it.status === "partial" ? "جزئي" : "مستحق"}</span></td>
      </tr>`).join("")}</tbody></table>`}
    </div>
    <div class="card" style="margin-top:20px">
      <h3>آخر الدفعات</h3>
      ${s.payments.length === 0 ? emptyState("لا توجد دفعات مسجلة") : `
      <table class="table"><thead><tr><th>التاريخ</th><th>الفصل/الشهر</th><th style="text-align:end">المبلغ</th></tr></thead>
      <tbody>${s.payments.map((p) => `<tr><td class="mono">${fmtDate(p.date)}</td><td class="muted small">${p.month ? fmtMonthShort(p.month) : "—"}</td><td class="mono" style="text-align:end">${fmtMoney(p.amount)}</td></tr>`).join("")}</tbody></table>`}
    </div>`;
}

async function renderStudentSchedule(main) {
  const [slots, liveStrip] = await Promise.all([api("/me/student/schedule"), upcomingLiveStripHTML()]);
  main.innerHTML = `
    <div class="section-header"><div><div class="eyebrow">${slots.length} حصة مجدولة</div><h2>الجدول الدراسي</h2></div></div>
    ${liveStrip}
    <div class="schedule-grid">${scheduleGridHTML(slots)}</div>`;
}

/* ============================== USERS (ADMIN) ============================== */
async function openUserForm(user, onSaved) {
  const [teachers, students] = await Promise.all([api("/teachers"), api("/students")]);
  user = user || {};
  const role = user.role || "staff";
  openModal(user.id ? "تعديل الحساب" : "إضافة حساب", `
    <div class="field"><label>الاسم الكامل *</label><input id="f-name" value="${esc(user.name || "")}" /></div>
    <div class="field"><label>اسم المستخدم *</label><input id="f-username" value="${esc(user.username || "")}" ${user.id ? "disabled" : ""} /></div>
    ${user.id
      ? `<div class="field"><label>كلمة مرور جديدة</label><input type="password" id="f-password" placeholder="اتركه فارغًا لعدم التغيير" /></div>`
      : `<div class="field"><label>كلمة المرور *</label><input type="password" id="f-password" /></div>`}
    <div class="field"><label>الدور *</label>
      <select id="f-role">
        <option value="admin" ${role === "admin" ? "selected" : ""}>مدير — صلاحية كاملة بما فيها إدارة الحسابات</option>
        <option value="staff" ${role === "staff" ? "selected" : ""}>موظف — صلاحية كاملة عدا إدارة الحسابات</option>
        <option value="teacher" ${role === "teacher" ? "selected" : ""}>معلم — يرى فصوله ويسجل حضورها فقط</option>
        <option value="student" ${role === "student" ? "selected" : ""}>طالب — يرى ملفه الشخصي فقط</option>
      </select>
    </div>
    <div class="field ${role === "teacher" ? "" : "hidden"}" id="teacher-link-field"><label>المعلم المرتبط *</label>
      <select id="f-teacher"><option value="">اختر معلمًا…</option>${teachers.map((t) => `<option value="${t.id}" ${user.linkedTeacherId == t.id ? "selected" : ""}>${esc(t.name)}</option>`).join("")}</select>
    </div>
    <div class="field ${role === "student" ? "" : "hidden"}" id="student-link-field"><label>الطالب المرتبط *</label>
      <select id="f-student"><option value="">اختر طالبًا…</option>${students.map((s) => `<option value="${s.id}" ${user.linkedStudentId == s.id ? "selected" : ""}>${esc(s.name)}</option>`).join("")}</select>
    </div>
    <div id="form-error" class="error-text hidden"></div>
    <div class="modal-actions"><button class="btn btn-ghost" id="cancel-btn">إلغاء</button><button class="btn btn-primary" id="save-btn">حفظ</button></div>
  `, 480);

  const roleSelect = document.getElementById("f-role");
  roleSelect.addEventListener("change", () => {
    document.getElementById("teacher-link-field").classList.toggle("hidden", roleSelect.value !== "teacher");
    document.getElementById("student-link-field").classList.toggle("hidden", roleSelect.value !== "student");
  });

  document.getElementById("cancel-btn").addEventListener("click", closeModal);
  document.getElementById("save-btn").addEventListener("click", async () => {
    const name = val("f-name");
    const username = val("f-username");
    const password = val("f-password");
    const chosenRole = roleSelect.value;
    if (!name || !username) return showFormError("الاسم واسم المستخدم مطلوبان");
    if (!user.id && !password) return showFormError("كلمة المرور مطلوبة");
    if (chosenRole === "teacher" && !document.getElementById("f-teacher").value) return showFormError("يجب اختيار المعلم المرتبط بهذا الحساب");
    if (chosenRole === "student" && !document.getElementById("f-student").value) return showFormError("يجب اختيار الطالب المرتبط بهذا الحساب");
    const payload = {
      name, username, role: chosenRole,
      linkedTeacherId: chosenRole === "teacher" ? document.getElementById("f-teacher").value : null,
      linkedStudentId: chosenRole === "student" ? document.getElementById("f-student").value : null,
    };
    if (password) payload[user.id ? "newPassword" : "password"] = password;
    try {
      if (user.id) await api("/auth/users/" + user.id, { method: "PUT", body: JSON.stringify(payload) });
      else await api("/auth/users", { method: "POST", body: JSON.stringify(payload) });
      closeModal(); onSaved();
    } catch (e) { showFormError(e.message); }
  });
}

async function downloadBackup(btn) {
  const original = btn.textContent;
  btn.disabled = true;
  btn.textContent = "جارٍ التحضير…";
  try {
    const res = await fetch(API_BASE + "/admin/backup", { headers: { Authorization: "Bearer " + getToken() } });
    if (!res.ok) {
      let msg = "تعذر تنزيل النسخة الاحتياطية";
      try { const data = await res.json(); if (data.error) msg = data.error; } catch (e) { /* ignore */ }
      throw new Error(msg);
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `institute-backup-${todayISO()}.db`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  } catch (e) {
    alert(e.message);
  } finally {
    btn.disabled = false;
    btn.textContent = original;
  }
}

async function renderUsers(main) {
  const users = await api("/auth/users");
  main.innerHTML = `
    <div class="section-header">
      <div><div class="eyebrow">${users.length} حساب</div><h2>المستخدمون</h2></div>
      <div class="actions"><button class="btn btn-primary" id="add-user">+ إضافة حساب</button></div>
    </div>
    <div class="card" style="margin-bottom:20px">
      <div class="card-header-row">
        <div>
          <h3 style="margin-bottom:2px">نسخة احتياطية من قاعدة البيانات</h3>
          <div class="muted small">يُنزَّل ملف قاعدة البيانات (الطلاب، المدفوعات، الحضور، المنهاج، الاختبارات…). احتفظ به في مكان آمن منفصل عن السيرفر. <b>لا يشمل ملفات مرفقات الدروس</b> — للنسخة الكاملة شغّل على السيرفر: <span class="mono">npm run backup</span></div>
        </div>
        <button class="btn btn-outline" id="download-backup-btn">⬇ تنزيل نسخة الآن</button>
      </div>
    </div>
    <div class="field-hint" style="margin-bottom:14px">حساب "معلم" يُربط بسجل معلم موجود ويرى فصوله فقط ويسجل حضورها. حساب "طالب" يُربط بسجل طالب موجود ويرى ملفه الشخصي فقط (فصوله، حضوره، رصيده) دون أي إمكانية للتعديل.</div>
    <div class="card no-pad"><table class="table"><thead><tr><th>#</th><th>الاسم</th><th>اسم المستخدم</th><th>الدور</th><th>المرتبط به</th><th></th></tr></thead><tbody id="tbody"></tbody></table></div>`;

  document.getElementById("download-backup-btn").addEventListener("click", (e) => downloadBackup(e.currentTarget));

  function draw(list) {
    const body = document.getElementById("tbody");
    body.innerHTML = list.length === 0 ? `<tr><td colspan="6">${emptyState("لا توجد حسابات")}</td></tr>` : list.map((u, i) => `
      <tr><td class="rowno">${String(i + 1).padStart(2, "0")}</td><td class="strong">${esc(u.name)}</td><td class="mono">${esc(u.username)}</td>
      <td><span class="badge badge-accent">${roleLabelAr(u.role)}</span></td>
      <td class="muted small">${esc(u.linkedTeacherName || u.linkedStudentName || "—")}</td>
      <td style="text-align:end"><button class="icon-btn edit-user-btn" data-id="${u.id}">✎</button><button class="icon-btn del-user-btn" data-id="${u.id}">🗑</button></td></tr>`).join("");
    body.querySelectorAll(".edit-user-btn").forEach((b) => b.addEventListener("click", () => openUserForm(list.find((x) => x.id == b.dataset.id), () => renderUsers(main))));
    body.querySelectorAll(".del-user-btn").forEach((b) => b.addEventListener("click", () => {
      const u = list.find((x) => x.id == b.dataset.id);
      confirmDialog(`حذف حساب "${u.username}"؟`, "لن يؤثر هذا على سجل المعلم أو الطالب المرتبط، فقط على تسجيل الدخول.", async () => {
        try { await api("/auth/users/" + u.id, { method: "DELETE" }); renderUsers(main); }
        catch (e) { alert(e.message); }
      });
    }));
  }
  draw(users);
  document.getElementById("add-user").addEventListener("click", () => openUserForm(null, () => renderUsers(main)));
}

/* ============================== ARCHIVE ============================== */
async function renderArchive(main) {
  const a = await api("/archive");

  const section = (title, rows, kind, columns) => `
    <div class="card" style="margin-bottom:20px">
      <h3>${title} (${rows.length})</h3>
      ${rows.length === 0 ? emptyState("لا يوجد شيء مؤرشف هنا") : `
      <table class="table"><thead><tr>${columns.map((c) => `<th>${c.label}</th>`).join("")}<th>تاريخ الأرشفة</th><th></th></tr></thead>
      <tbody>${rows.map((r) => `<tr>
        ${columns.map((c) => `<td class="${c.cls || ""}">${c.get(r)}</td>`).join("")}
        <td class="mono small">${fmtDate(r.archived_at)}</td>
        <td style="text-align:end"><button class="btn btn-sm btn-outline restore-btn" data-kind="${kind}" data-id="${r.id}" data-name="${esc(r.name)}">↺ استعادة</button></td>
      </tr>`).join("")}</tbody></table>`}
    </div>`;

  main.innerHTML = `
    <div class="section-header">
      <div><div class="eyebrow">${a.total} عنصر مؤرشف</div><h2>الأرشيف</h2></div>
    </div>
    <div class="field-hint" style="margin-bottom:16px">العناصر المؤرشفة مخفية من قوائم العمل فقط — كل بياناتها محفوظة كما هي (المدفوعات، الحضور، النتائج، الرواتب). الأعداد المعروضة أدناه هي السجلات المرتبطة التي بقيت سليمة. الاستعادة تُرجع العنصر إلى القوائم، وتُنشئ حساب دخول جديدًا للطالب أو المعلم إن كان نشطًا.</div>

    ${section("الطلاب", a.students, "students", [
      { label: "الاسم", cls: "strong", get: (r) => esc(r.name) },
      { label: "الهاتف", cls: "mono", get: (r) => esc(r.phone || "—") },
      { label: "السجلات المحفوظة", cls: "muted small", get: (r) => `${r.paymentCount} دفعة · ${r.enrollmentCount} تسجيل` },
    ])}
    ${section("المعلمون", a.teachers, "teachers", [
      { label: "الاسم", cls: "strong", get: (r) => esc(r.name) },
      { label: "الهاتف", cls: "mono", get: (r) => esc(r.phone || "—") },
      { label: "السجلات المحفوظة", cls: "muted small", get: (r) => `${r.paymentCount} راتب · ${r.sessionCount} حصة` },
    ])}
    ${section("الفصول", a.classes, "classes", [
      { label: "الفصل", cls: "strong", get: (r) => esc(r.name) },
      { label: "الكورس", cls: "muted small", get: (r) => esc(r.course_name || "—") },
      { label: "السجلات المحفوظة", cls: "muted small", get: (r) => `${r.studentCount} طالب · ${r.sessionCount} جلسة حضور` },
    ])}
    ${section("الكورسات", a.courses, "courses", [
      { label: "الكورس", cls: "strong", get: (r) => esc(r.name) },
      { label: "الرسوم", cls: "mono", get: (r) => fmtMoney(r.fee) + (r.fee_type === "monthly" ? " / شهريًا" : "") },
      { label: "الفصول المرتبطة", cls: "muted small", get: (r) => `${r.classCount} فصل` },
    ])}`;

  main.querySelectorAll(".restore-btn").forEach((b) => b.addEventListener("click", () => {
    confirmDialog(`استعادة "${b.dataset.name}" من الأرشيف؟`, "سيعود إلى قوائم العمل ببياناته كاملة.", async () => {
      const res = await api(`/${b.dataset.kind}/${b.dataset.id}/restore`, { method: "POST" });
      renderArchive(main);
      if (res && res.account) {
        showGeneratedAccountModal(res.account, b.dataset.kind === "students" ? "الطالب" : "المعلم");
      }
    }, { confirmLabel: "استعادة", danger: false });
  }));
}

/* ============================== AUDIT LOG (ADMIN) ============================== */
const AUDIT_LABELS = {
  "payment.create": "تسجيل دفعة", "payment.delete": "حذف دفعة",
  "teacher_payment.create": "تسجيل راتب", "teacher_payment.delete": "حذف راتب",
  "expense.delete": "حذف مصروف", "attendance.edit_past": "تعديل حضور سابق",
  "user.role_change": "تغيير صلاحية", "user.create": "إنشاء حساب", "user.delete": "حذف حساب",
  "user.password_change": "تغيير كلمة مرور", "user.password_reset": "إعادة تعيين كلمة مرور",
  "student.archive": "أرشفة طالب", "teacher.archive": "أرشفة معلم",
  "student.restore": "استعادة طالب",
  "student.course_discount_set": "خصم على كورس", "student.course_discount_remove": "إزالة خصم كورس", "teacher.restore": "استعادة معلم",
  "course.restore": "استعادة كورس", "class.restore": "استعادة فصل",
  "admin.recovery": "استرجاع حساب مدير (طرفية)",
  "course.archive": "أرشفة كورس", "class.archive": "أرشفة فصل", "class.close": "إغلاق فصل",
};
async function renderAudit(main) {
  const rows = await api("/audit?limit=200");
  main.innerHTML = `
    <div class="section-header">
      <div><div class="eyebrow">${rows.length} عملية مسجلة (الأحدث أولًا)</div><h2>سجل العمليات</h2></div>
    </div>
    <div class="field-hint" style="margin-bottom:12px">سجل للقراءة فقط بالعمليات الحساسة: المدفوعات والرواتب والمصروفات، تعديل الحضور السابق، الصلاحيات وكلمات المرور، والأرشفة. لا يمكن تعديله أو حذفه من داخل النظام، ولا يحتوي أي كلمات مرور.</div>
    <div class="card no-pad">
      <table class="table"><thead><tr><th>الوقت</th><th>المستخدم</th><th>العملية</th><th>التفاصيل</th></tr></thead>
      <tbody>${rows.length === 0 ? `<tr><td colspan="4">${emptyState("لا توجد عمليات مسجلة بعد")}</td></tr>` : rows.map((r) => `
        <tr>
          <td class="mono small">${fmtDate(r.at)}</td>
          <td>${esc(r.username || "—")} <span class="muted small">${esc(roleLabelAr(r.role || ""))}</span></td>
          <td><span class="badge badge-muted">${esc(AUDIT_LABELS[r.action] || r.action)}</span></td>
          <td class="small">${esc(r.summary || "")}</td>
        </tr>`).join("")}</tbody></table>
    </div>`;
}

/* ============================== AUTH / BOOT ============================== */
// ---- Public entry: welcome page at "/", login form at "/login" ----
// Only reached when there is no token. Internal app routes (#/students …) opened
// without a session go to the login form — the visitor is clearly trying to reach
// the system — while the bare root shows the institute's welcome page.
function isLoginPath() {
  return (location.pathname.replace(/\/+$/, "") || "/") === "/login";
}
function showPublicEntry() {
  const h = location.hash;
  if (isLoginPath() || (h && h !== "#" && h !== "#/")) showLogin();
  else showWelcome();
}
function clearEntryHint() {
  document.documentElement.removeAttribute("data-entry");
}
function showWelcome() {
  clearEntryHint();
  document.getElementById("welcome-screen").classList.remove("hidden");
  document.getElementById("login-screen").classList.add("hidden");
  document.getElementById("scan-screen").classList.add("hidden");
  document.getElementById("app").classList.add("hidden");
  loadWelcomeStats();
}

// Arabic counted-noun agreement for "طالب": 3–10 → طلاب, 11–99 → طالباً,
// round hundreds and x01/x02 → طالب.
function studentsNoun(n) {
  const r = n % 100;
  if (n >= 100 && r <= 2) return "طالب";
  if (r >= 3 && r <= 10) return "طلاب";
  return "طالباً";
}
let welcomeStatsLoaded = false;
async function loadWelcomeStats() {
  const year = document.getElementById("w-year");
  if (year) year.textContent = String(new Date().getFullYear());
  if (welcomeStatsLoaded) return;
  welcomeStatsLoaded = true;
  try {
    // Deliberately a plain fetch with no token: this is a public, aggregate-only endpoint.
    const res = await fetch(API_BASE + "/public/stats");
    if (!res.ok) return;
    const n = Number((await res.json()).totalStudents);
    // A "join 1 student" line reads badly, so the sentence only appears from 3 upward.
    if (!Number.isFinite(n) || n < 3) return;
    const el = document.getElementById("w-count");
    el.textContent = "";
    el.append("انضم إلى ");
    const strong = document.createElement("strong");
    strong.textContent = n.toLocaleString("en-US");
    el.append(strong, ` ${studentsNoun(n)} بدؤوا رحلتهم التعليمية معنا في مختلف المجالات`);
    el.classList.remove("hidden");
  } catch (e) {
    /* the page is complete without the number; stay silent */
  }
}

function showLogin() {
  clearEntryHint();
  document.getElementById("welcome-screen").classList.add("hidden");
  document.getElementById("login-screen").classList.remove("hidden");
  document.getElementById("scan-screen").classList.add("hidden");
  document.getElementById("app").classList.add("hidden");
}
function showScan() {
  clearEntryHint();
  document.getElementById("welcome-screen").classList.add("hidden");
  document.getElementById("login-screen").classList.add("hidden");
  document.getElementById("scan-screen").classList.remove("hidden");
  document.getElementById("app").classList.add("hidden");
}
function showApp() {
  clearEntryHint();
  // Remembered so the app can still open without a connection (offline study).
  try { localStorage.setItem("ims_user", JSON.stringify(CURRENT_USER)); } catch (e) { /* storage blocked */ }
  // The app itself lives at "/" (with #/ routes). Coming from /login, drop that path
  // so the address bar and refreshes behave exactly as before.
  if (location.pathname !== "/") history.replaceState(null, "", "/" + location.hash);
  document.getElementById("welcome-screen").classList.add("hidden");
  document.getElementById("login-screen").classList.add("hidden");
  document.getElementById("scan-screen").classList.add("hidden");
  document.getElementById("app").classList.remove("hidden");
  document.getElementById("user-name").textContent = `${CURRENT_USER.name} · ${roleLabelAr(CURRENT_USER.role)}`;
  startNotifications(); // LMS: in-app notification badge (public/js/lms.js)
  route();
}

async function renderScanLogin(cardToken) {
  showScan();
  const subtitle = document.getElementById("scan-subtitle");
  const passwordField = document.getElementById("scan-password-field");
  const submitBtn = document.getElementById("scan-submit-btn");
  const errEl = document.getElementById("scan-error");
  const passwordInput = document.getElementById("scan-password");
  errEl.classList.add("hidden");
  passwordField.classList.add("hidden");
  submitBtn.classList.add("hidden");
  passwordInput.value = "";
  subtitle.textContent = "جارٍ التحقق…";

  try {
    const info = await api(`/auth/scan/${cardToken}`);
    subtitle.textContent = `🔒 ${info.name} — أدخل كلمة المرور لعرض بياناتك`;
    passwordField.classList.remove("hidden");
    submitBtn.classList.remove("hidden");
    passwordInput.focus();
  } catch (e) {
    subtitle.textContent = "";
    errEl.textContent = e.message || "لا يمكن فتح هذه البطاقة";
    errEl.classList.remove("hidden");
    return;
  }

  const form = document.getElementById("scan-form");
  form.onsubmit = async (e) => {
    e.preventDefault();
    errEl.classList.add("hidden");
    try {
      const res = await api("/auth/scan-login", { method: "POST", body: JSON.stringify({ cardToken, password: passwordInput.value }) });
      setToken(res.token);
      CURRENT_USER = res.user;
      location.hash = "";
      showApp();
    } catch (err) {
      errEl.textContent = err.message;
      errEl.classList.remove("hidden");
    }
  };
  document.getElementById("scan-back-btn").onclick = () => {
    history.replaceState(null, "", "/login");
    showLogin();
  };
}

document.getElementById("login-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const username = document.getElementById("login-username").value.trim();
  const password = document.getElementById("login-password").value;
  const errEl = document.getElementById("login-error");
  errEl.classList.add("hidden");
  try {
    const res = await api("/auth/login", { method: "POST", body: JSON.stringify({ username, password }) });
    setToken(res.token);
    CURRENT_USER = res.user;
    showApp();
  } catch (err) {
    errEl.textContent = err.message;
    errEl.classList.remove("hidden");
  }
});

function openChangePasswordForm() {
  openModal("تغيير كلمة المرور", `
    <div class="field"><label>كلمة المرور الحالية *</label><input type="password" id="f-current-password" /></div>
    <div class="field"><label>كلمة المرور الجديدة *</label><input type="password" id="f-new-password" /></div>
    <div class="field"><label>تأكيد كلمة المرور الجديدة *</label><input type="password" id="f-confirm-password" /></div>
    <div class="field-hint">يجب ألا تقل كلمة المرور الجديدة عن 6 أحرف.</div>
    <div id="form-error" class="error-text hidden"></div>
    <div class="modal-actions"><button class="btn btn-ghost" id="cancel-btn">إلغاء</button><button class="btn btn-primary" id="save-btn">تغيير</button></div>
  `, 420);
  document.getElementById("cancel-btn").addEventListener("click", closeModal);
  document.getElementById("save-btn").addEventListener("click", async () => {
    const currentPassword = val("f-current-password");
    const newPassword = val("f-new-password");
    const confirmPassword = val("f-confirm-password");
    if (!currentPassword || !newPassword) return showFormError("كل الحقول مطلوبة");
    if (newPassword.length < 6) return showFormError("يجب ألا تقل كلمة المرور الجديدة عن 6 أحرف");
    if (newPassword !== confirmPassword) return showFormError("كلمتا المرور الجديدتان غير متطابقتين");
    try {
      const res = await api("/auth/change-password", { method: "POST", body: JSON.stringify({ currentPassword, newPassword }) });
      // The server invalidated every older session; keep THIS device signed in with
      // the freshly-issued token.
      if (res && res.token) setToken(res.token);
      closeModal();
      alert("تم تغيير كلمة المرور. سيُطلب تسجيل الدخول من جديد على أي جهاز آخر.");
    } catch (e) { showFormError(e.message); }
  });
}

document.getElementById("change-password-btn").addEventListener("click", () => {
  openChangePasswordForm();
});

document.getElementById("logout-btn").addEventListener("click", async () => {
  // Offline study data belongs to this account only (public/js/offline.js).
  if (window.offlineBeforeLogout && !(await window.offlineBeforeLogout())) return;
  clearToken();
  try { localStorage.removeItem("ims_user"); } catch (e) { /* ignore */ }
  CURRENT_USER = null;
  history.replaceState(null, "", "/login");
  showLogin();
});

// Welcome page → login without a full page reload. Modified clicks (new tab etc.)
// fall through to the real href="/login", which the server also answers.
document.querySelectorAll("[data-login-link]").forEach((a) => a.addEventListener("click", (e) => {
  if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  e.preventDefault();
  history.pushState(null, "", "/login");
  showLogin();
  window.scrollTo(0, 0);
  document.getElementById("login-username").focus();
}));
// In-page scrolling without "#anchor" links, which would trigger the hash router.
document.querySelectorAll("[data-scroll-to]").forEach((b) => b.addEventListener("click", () => {
  const target = document.getElementById(b.dataset.scrollTo);
  if (!target) return;
  const reduce = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  target.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "start" });
}));
// Browser back/forward between "/" and "/login" while signed out.
window.addEventListener("popstate", () => {
  if (getToken()) return;                          // signed-in navigation: hash router's job
  if (/^#\/scan\//.test(location.hash)) return;   // handled by hashchange → route()
  showPublicEntry();
});

async function boot() {
  if (window.hewlerNeedsServer && window.hewlerNeedsServer()) return; // Android app, first launch (native.js)
  if (!getToken()) { route(); return; } // route() also handles a public #/scan/:id link
  try {
    CURRENT_USER = await api("/auth/me");
    showApp();
  } catch (e) {
    // No connection: keep the session and open with the remembered profile, so a
    // student can still review the cards stored on the device.
    if (e.offline) {
      let cached = null;
      try { cached = JSON.parse(localStorage.getItem("ims_user") || "null"); } catch (x) { /* ignore */ }
      if (cached) { CURRENT_USER = cached; showApp(); return; }
    }
    clearToken();
    route();
  }
}
// After every script has run (study/offline modules hook into functions defined here).
if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot); else boot();
