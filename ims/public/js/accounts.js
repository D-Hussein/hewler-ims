/* ============================== ACCOUNTS ==============================
   Loaded after app.js; reuses its helpers (api, esc, openModal, confirmDialog, statCard,
   emptyState, fmtMoney, fmtDate, fmtMonthShort, val, showFormError, todayISO).

   Two sub-tabs:
     • المصروفات — expenses organised in nested items like folders (فواتير / فواتير
       كهرباء / …). Every item shows the total of everything inside it; open an item to
       see its sub-items, a month-by-month breakdown and its expenses. Items and
       expenses can be edited, moved and deleted (an item only when empty).
     • الأصول — the fixed-assets register. Assets do not affect profit. */

const MONTH_NAMES_AR = ["يناير", "فبراير", "مارس", "أبريل", "مايو", "يونيو", "يوليو", "أغسطس", "سبتمبر", "أكتوبر", "نوفمبر", "ديسمبر"];
function monthLabelAr(m) { return m ? `${MONTH_NAMES_AR[Number(m.slice(5, 7)) - 1]} ${m.slice(0, 4)}` : ""; }

// <option>s for the item tree, indented by depth. `exclude` hides an item and its sub-tree
// (used when moving an item, which can never go inside itself).
function categoryOptionsHTML(categories, selectedId, opts = {}) {
  const excluded = new Set();
  if (opts.exclude) {
    excluded.add(opts.exclude);
    let grew = true;
    while (grew) { grew = false; for (const c of categories) if (c.parentId && excluded.has(c.parentId) && !excluded.has(c.id)) { excluded.add(c.id); grew = true; } }
  }
  return categories.filter((c) => !excluded.has(c.id)).map((c) =>
    `<option value="${c.id}" ${String(selectedId) === String(c.id) ? "selected" : ""}>${"   ".repeat(c.depth - 1)}${c.depth > 1 ? "↳ " : ""}${esc(c.name)}</option>`
  ).join("");
}

function openCategoryForm(cat, parentId, categories, onSaved) {
  const editing = !!cat;
  const current = editing ? cat.parentId : parentId;
  openModal(editing ? "تعديل البند" : "بند جديد", `
    <div class="field"><label>اسم البند *</label><input id="f-cat-name" maxlength="80" value="${esc(editing ? cat.name : "")}" placeholder="مثال: فواتير كهرباء" /></div>
    <div class="field"><label>داخل البند</label><select id="f-cat-parent">
      <option value="">— بند رئيسي (المستوى الأعلى) —</option>
      ${categoryOptionsHTML(categories, current, { exclude: editing ? cat.id : null })}
    </select></div>
    ${editing ? '<div class="field-hint">تنتقل كل البنود الفرعية والمصروفات داخل هذا البند معه.</div>' : ""}
    <div id="form-error" class="error-text hidden"></div>
    <div class="modal-actions"><button class="btn btn-ghost" id="cancel-btn">إلغاء</button><button class="btn btn-primary" id="save-btn">حفظ</button></div>`, 460);
  document.getElementById("cancel-btn").addEventListener("click", closeModal);
  document.getElementById("save-btn").addEventListener("click", async (e) => {
    const payload = { name: val("f-cat-name"), parentId: val("f-cat-parent") ? Number(val("f-cat-parent")) : null };
    if (!payload.name) return showFormError("اسم البند مطلوب");
    e.target.disabled = true;
    try {
      if (editing) await api(`/expense-categories/${cat.id}`, { method: "PUT", body: JSON.stringify(payload) });
      else await api("/expense-categories", { method: "POST", body: JSON.stringify(payload) });
      closeModal(); onSaved();
    } catch (err) { e.target.disabled = false; showFormError(err.message); }
  });
}

function openExpenseForm(expense, defaultCategoryId, categories, onSaved) {
  const editing = !!expense;
  const selected = editing ? expense.category_id : defaultCategoryId;
  openModal(editing ? "تعديل مصروف" : "إضافة مصروف", `
    <div class="field"><label>البند *</label><select id="f-exp-cat">
      <option value="">اختر بندًا…</option>${categoryOptionsHTML(categories, selected)}</select></div>
    <div class="field"><label>أو أنشئ بندًا جديدًا (يُضاف داخل البند المختار أعلاه، أو كبند رئيسي)</label><input id="f-exp-newcat" maxlength="80" placeholder="مثال: فاتورة الكهرباء - شهر 11" /></div>
    <div class="form-grid-2">
      <div class="field"><label>المبلغ *</label><input type="number" step="0.01" min="0" id="f-amount" value="${editing ? esc(expense.amount) : ""}" placeholder="0.00" /></div>
      <div class="field"><label>التاريخ *</label><input type="date" id="f-date" value="${esc(editing ? expense.date : todayISO())}" /></div>
    </div>
    <div class="field"><label>ملاحظة</label><input id="f-note" maxlength="500" value="${esc(editing ? expense.note || "" : "")}" /></div>
    ${editing ? '<div class="field-hint">يُسجَّل التعديل (القيمة قبل وبعد) في سجل العمليات.</div>' : ""}
    <div id="form-error" class="error-text hidden"></div>
    <div class="modal-actions"><button class="btn btn-ghost" id="cancel-btn">إلغاء</button><button class="btn btn-primary" id="save-btn">${editing ? "حفظ التعديل" : "حفظ المصروف"}</button></div>`, 480);
  document.getElementById("cancel-btn").addEventListener("click", closeModal);
  document.getElementById("save-btn").addEventListener("click", async (e) => {
    const amount = parseFloat(val("f-amount"));
    const date = val("f-date");
    let categoryId = val("f-exp-cat") ? Number(val("f-exp-cat")) : null;
    const newCat = val("f-exp-newcat");
    if ((!categoryId && !newCat) || !amount || amount <= 0 || !date) return showFormError("البند والمبلغ والتاريخ مطلوبة");
    e.target.disabled = true;
    try {
      if (newCat) categoryId = (await api("/expense-categories", { method: "POST", body: JSON.stringify({ name: newCat, parentId: categoryId }) })).id;
      const body = JSON.stringify({ categoryId, amount, date, note: val("f-note") });
      if (editing) await api(`/expenses/${expense.id}`, { method: "PUT", body });
      else await api("/expenses", { method: "POST", body });
      closeModal(); onSaved();
    } catch (err) { e.target.disabled = false; showFormError(err.message); }
  });
}

const ASSET_STATUS = { active: ["badge-success", "قيد الاستخدام"], disposed: ["badge-muted", "مُستبعد"] };

function openAssetForm(asset, onSaved) {
  const a = asset || { quantity: 1, status: "active" };
  openModal(asset ? "تعديل أصل" : "إضافة أصل", `
    <div class="field"><label>اسم الأصل *</label><input id="f-a-name" maxlength="120" value="${esc(a.name || "")}" placeholder="مثال: حاسوب محمول Dell" /></div>
    <div class="form-grid-2">
      <div class="field"><label>التصنيف</label><input id="f-a-cat" maxlength="60" list="asset-cats" value="${esc(a.category || "")}" placeholder="أجهزة، أثاث، معدات…" />
        <datalist id="asset-cats">${["أجهزة", "أثاث", "معدات", "أجهزة عرض", "مكيفات", "سيارات"].map((c) => `<option value="${c}">`).join("")}</datalist></div>
      <div class="field"><label>الكمية</label><input type="number" min="1" step="1" id="f-a-qty" value="${esc(a.quantity)}" /></div>
      <div class="field"><label>تاريخ الشراء</label><input type="date" id="f-a-date" value="${esc(a.purchase_date || "")}" /></div>
      <div class="field"><label>قيمة الشراء (الإجمالية) *</label><input type="number" min="0" step="0.01" id="f-a-cost" value="${a.purchase_cost !== undefined ? esc(a.purchase_cost) : ""}" placeholder="0.00" /></div>
      <div class="field"><label>القيمة الحالية التقديرية</label><input type="number" min="0" step="0.01" id="f-a-value" value="${a.current_value !== null && a.current_value !== undefined ? esc(a.current_value) : ""}" placeholder="فارغ = قيمة الشراء" /></div>
      <div class="field"><label>الموقع</label><input id="f-a-loc" maxlength="120" value="${esc(a.location || "")}" placeholder="مثال: القاعة 2" /></div>
      <div class="field"><label>الحالة</label><select id="f-a-status">
        <option value="active" ${a.status !== "disposed" ? "selected" : ""}>قيد الاستخدام</option>
        <option value="disposed" ${a.status === "disposed" ? "selected" : ""}>مُستبعد (بيع / تلف / إهداء)</option></select></div>
      <div class="field lms-when-disposed"><label>تاريخ الاستبعاد</label><input type="date" id="f-a-disposed" value="${esc(a.disposed_at || "")}" /></div>
    </div>
    <div class="field"><label>ملاحظة</label><input id="f-a-note" maxlength="500" value="${esc(a.note || "")}" /></div>
    <div class="field-hint">تسجيل الأصل لا يُحتسب ضمن المصروفات ولا يغيّر الربح. إذا دُفع ثمنه من صندوق المعهد فسجّله كمصروف أيضًا.</div>
    <div id="form-error" class="error-text hidden"></div>
    <div class="modal-actions"><button class="btn btn-ghost" id="cancel-btn">إلغاء</button><button class="btn btn-primary" id="save-btn">حفظ</button></div>`, 600);
  const statusSel = document.getElementById("f-a-status");
  const sync = () => document.querySelector(".lms-when-disposed").classList.toggle("hidden", statusSel.value !== "disposed");
  statusSel.addEventListener("change", sync); sync();
  document.getElementById("cancel-btn").addEventListener("click", closeModal);
  document.getElementById("save-btn").addEventListener("click", async (e) => {
    const payload = {
      name: val("f-a-name"), category: val("f-a-cat"), quantity: Number(val("f-a-qty") || 1), purchaseDate: val("f-a-date") || null,
      purchaseCost: val("f-a-cost") === "" ? NaN : Number(val("f-a-cost")), currentValue: val("f-a-value") === "" ? null : Number(val("f-a-value")),
      location: val("f-a-loc"), status: statusSel.value, disposedAt: statusSel.value === "disposed" ? val("f-a-disposed") || null : null, note: val("f-a-note"),
    };
    if (!payload.name || !Number.isFinite(payload.purchaseCost)) return showFormError("اسم الأصل وقيمة الشراء مطلوبان");
    e.target.disabled = true;
    try {
      if (asset) await api(`/assets/${asset.id}`, { method: "PUT", body: JSON.stringify(payload) });
      else await api("/assets", { method: "POST", body: JSON.stringify(payload) });
      closeModal(); onSaved();
    } catch (err) { e.target.disabled = false; showFormError(err.message); }
  });
}

// Kept across re-renders so saving an expense or an item keeps the user where they were
// (same item, same period, same tab).
const ACCOUNTS_STATE = { tab: "expenses", nodeId: null, period: "all", month: todayISO().slice(0, 7), year: todayISO().slice(0, 4), showDisposed: false };
try { if (sessionStorage.getItem("ims_accounts_tab") === "assets") ACCOUNTS_STATE.tab = "assets"; } catch (e) { /* storage blocked */ }

async function renderAccounts(main) {
  const state = ACCOUNTS_STATE;

  const summary = await api("/accounts/summary");
  main.innerHTML = `
    <div class="section-header">
      <div><div class="eyebrow">الوضع المالي</div><h2>الحسابات</h2></div>
      <div class="actions" id="acc-actions"></div>
    </div>
    <div class="accounts-subhead">هذا الشهر</div>
    <div class="stat-grid">
      ${statCard("الإيرادات", fmtMoney(summary.thisMonth.revenue), "", "success")}
      ${statCard("المصروفات", fmtMoney(summary.thisMonth.totalExpenses), summary.thisMonth.payroll ? "منها رواتب " + fmtMoney(summary.thisMonth.payroll) : "", "danger")}
      ${statCard("الربح", fmtMoney(summary.thisMonth.profit), "", summary.thisMonth.profit >= 0 ? "success" : "danger")}
    </div>
    <div class="accounts-subhead">الإجمالي (منذ البداية)</div>
    <div class="stat-grid">
      ${statCard("الإيرادات", fmtMoney(summary.allTime.revenue), "", "success")}
      ${statCard("المصروفات", fmtMoney(summary.allTime.totalExpenses), summary.allTime.payroll ? "منها رواتب " + fmtMoney(summary.allTime.payroll) : "", "danger")}
      ${statCard("الربح", fmtMoney(summary.allTime.profit), "", summary.allTime.profit >= 0 ? "success" : "danger")}
      ${statCard("قيمة الأصول", fmtMoney(summary.assets.value), `${summary.assets.count} أصل قيد الاستخدام`, "accent")}
    </div>
    <div class="acc-tabs" role="tablist">
      <button class="acc-tab" data-tab="expenses" role="tab">📁 المصروفات حسب البنود</button>
      <button class="acc-tab" data-tab="assets" role="tab">🏷️ الأصول</button>
    </div>
    <div id="acc-body"></div>`;

  main.querySelectorAll(".acc-tab").forEach((b) => b.addEventListener("click", () => {
    state.tab = b.dataset.tab;
    try { sessionStorage.setItem("ims_accounts_tab", state.tab); } catch (e) { /* ignore */ }
    draw();
  }));
  const guard = (fn) => async () => { try { await fn(); } catch (e) { alert(e.message); } };

  async function draw() {
    main.querySelectorAll(".acc-tab").forEach((b) => { b.classList.toggle("active", b.dataset.tab === state.tab); b.setAttribute("aria-selected", b.dataset.tab === state.tab); });
    if (state.tab === "assets") return drawAssets();
    return drawExpenses();
  }

  async function drawExpenses() {
    const q = new URLSearchParams();
    if (state.nodeId) q.set("categoryId", state.nodeId);
    if (state.period === "month") q.set("month", state.month);
    if (state.period === "year") q.set("year", state.year);
    let report;
    try { report = await api("/accounts/expenses-report?" + q.toString()); }
    catch (e) { if (state.nodeId) { state.nodeId = null; return drawExpenses(); } throw e; }
    const categories = await api("/expense-categories");
    const node = report.node ? categories.find((c) => c.id === report.node.id) : null;
    const reload = () => drawExpenses();

    document.getElementById("acc-actions").innerHTML = `
      <button class="btn btn-outline" id="add-cat">+ ${node ? "بند فرعي هنا" : "بند رئيسي"}</button>
      <button class="btn btn-primary" id="add-expense">+ إضافة مصروف</button>`;
    document.getElementById("add-cat").addEventListener("click", () => openCategoryForm(null, state.nodeId, categories, reload));
    document.getElementById("add-expense").addEventListener("click", () => openExpenseForm(null, state.nodeId, categories, () => renderAccounts(main)));

    const periodLabel = state.period === "month" ? monthLabelAr(state.month) : state.period === "year" ? "سنة " + state.year : "كل الفترات";
    const maxChild = Math.max(1, ...report.children.map((c) => c.total));
    const maxMonth = Math.max(1, ...report.months.map((m) => m.total));
    document.getElementById("acc-body").innerHTML = `
      <div class="card acc-toolbar">
        <nav class="acc-crumbs" aria-label="مسار البند">
          <button class="acc-crumb" data-id="">📁 كل البنود</button>
          ${report.breadcrumb.map((b) => `<span class="muted">›</span><button class="acc-crumb" data-id="${b.id}">${esc(b.name)}</button>`).join("")}
        </nav>
        <div class="acc-period">
          <select id="acc-period" aria-label="الفترة">
            <option value="all" ${state.period === "all" ? "selected" : ""}>كل الفترات</option>
            <option value="month" ${state.period === "month" ? "selected" : ""}>شهر</option>
            <option value="year" ${state.period === "year" ? "selected" : ""}>سنة</option>
          </select>
          ${state.period === "month" ? `<input type="month" id="acc-month" value="${esc(state.month)}" aria-label="الشهر" />` : ""}
          ${state.period === "year" ? `<input type="number" id="acc-year" min="2000" max="2100" value="${esc(state.year)}" aria-label="السنة" />` : ""}
        </div>
      </div>
      <div class="acc-headline">
        <div><div class="muted small">${node ? "إجمالي البند (مع كل ما بداخله)" : "إجمالي المصروفات (بدون الرواتب)"} · ${esc(periodLabel)}</div>
          <div class="acc-total mono">${fmtMoney(report.total)}</div>
          <div class="muted small">${report.count} مصروف${node && report.direct.count ? ` · منها ${fmtMoney(report.direct.total)} مسجلة مباشرة على هذا البند` : ""}</div></div>
        ${node ? `<div class="actions">
          <button class="btn btn-sm btn-outline" id="edit-node">✎ تعديل / نقل البند</button>
          <button class="btn btn-sm btn-danger" id="del-node">🗑 حذف البند</button></div>` : ""}
      </div>
      <div class="grid-2">
        <div class="card">
          <h3>${node ? "البنود الفرعية" : "البنود الرئيسية"}</h3>
          ${report.children.length === 0 ? emptyState(node ? "لا توجد بنود فرعية" : "لا توجد بنود بعد", node ? "يمكنك إضافة بند فرعي داخل هذا البند." : "أضف بندًا رئيسيًا مثل «فواتير» ثم بنودًا داخله.") : `
          <div class="acc-folders">${report.children.map((c) => `
            <div class="acc-folder">
              <button class="acc-folder-open" ${c.id ? `data-id="${c.id}"` : "disabled"}>
                <span class="acc-folder-top"><span class="strong">📁 ${esc(c.name)}</span><span class="mono">${fmtMoney(c.total)}</span></span>
                <span class="muted small">${c.count} مصروف${c.subItems ? ` · ${c.subItems} بند فرعي` : ""}</span>
                <span class="category-bar-track"><span class="category-bar-fill" style="width:${Math.round((c.total / maxChild) * 100)}%"></span></span>
              </button>
              ${c.id ? `<span class="acc-folder-actions"><button class="icon-btn cat-edit" data-id="${c.id}" title="تعديل / نقل" aria-label="تعديل البند">✎</button><button class="icon-btn cat-del" data-id="${c.id}" title="حذف" aria-label="حذف البند">🗑</button></span>` : ""}
            </div>`).join("")}</div>`}
        </div>
        <div class="card">
          <h3>حسب الشهر <span class="muted small">${node ? "(" + esc(node.name) + " وكل ما بداخله)" : "(كل البنود)"}</span></h3>
          ${report.months.length === 0 ? emptyState("لا توجد مصروفات") : `<div class="acc-months">${report.months.map((m) => `
            <button class="acc-month ${state.period === "month" && state.month === m.month ? "active" : ""}" data-month="${m.month}">
              <span class="acc-folder-top"><span>${esc(monthLabelAr(m.month))}</span><span class="mono">${fmtMoney(m.total)}</span></span>
              <span class="category-bar-track"><span class="category-bar-fill" style="width:${Math.round((m.total / maxMonth) * 100)}%"></span></span>
            </button>`).join("")}</div>
          <div class="hint">انقر على شهر لعرض مصروفاته فقط.</div>`}
        </div>
      </div>
      <div class="card no-pad" style="margin-top:16px">
        <div class="card-header-row acc-list-head"><h3>المصروفات · ${esc(periodLabel)}</h3><input class="search-input" id="acc-search" placeholder="بحث في البنود والملاحظات…" /></div>
        <div id="acc-expenses"></div>
      </div>`;

    const drawList = (list) => {
      const wrap = document.getElementById("acc-expenses");
      if (!list.length) { wrap.innerHTML = emptyState("لا توجد مصروفات في هذه الفترة"); return; }
      wrap.innerHTML = `<table class="table"><thead><tr><th>التاريخ</th><th>البند</th><th>ملاحظة</th><th style="text-align:end">المبلغ</th><th></th></tr></thead>
        <tbody>${list.map((e) => `<tr><td class="mono">${fmtDate(e.date)}</td><td class="strong">${esc(e.categoryPath || "—")}</td><td class="muted">${esc(e.note || "—")}</td>
          <td class="mono" style="text-align:end">${fmtMoney(e.amount)}</td>
          <td style="text-align:end;white-space:nowrap"><button class="icon-btn exp-edit" data-id="${e.id}" title="تعديل" aria-label="تعديل المصروف">✎</button><button class="icon-btn exp-del" data-id="${e.id}" title="حذف" aria-label="حذف المصروف">🗑</button></td></tr>`).join("")}</tbody></table>`;
      wrap.querySelectorAll(".exp-edit").forEach((b) => b.addEventListener("click", () => {
        const e = report.expenses.find((x) => String(x.id) === b.dataset.id);
        openExpenseForm(e, e.category_id, categories, () => renderAccounts(main));
      }));
      wrap.querySelectorAll(".exp-del").forEach((b) => b.addEventListener("click", () => {
        const e = report.expenses.find((x) => String(x.id) === b.dataset.id);
        confirmDialog("حذف سجل هذا المصروف؟", `${e.categoryPath} · ${fmtMoney(e.amount)} بتاريخ ${fmtDate(e.date)}`, async () => { await api("/expenses/" + e.id, { method: "DELETE" }); renderAccounts(main); });
      }));
    };
    drawList(report.expenses);
    document.getElementById("acc-search").addEventListener("input", (ev) => {
      const s = ev.target.value.toLowerCase();
      drawList(report.expenses.filter((x) => ((x.categoryPath || "") + " " + (x.note || "")).toLowerCase().includes(s)));
    });

    const go = (id) => { state.nodeId = id ? Number(id) : null; reload(); };
    main.querySelectorAll(".acc-crumb").forEach((b) => b.addEventListener("click", () => go(b.dataset.id)));
    main.querySelectorAll(".acc-folder-open[data-id]").forEach((b) => b.addEventListener("click", () => go(b.dataset.id)));
    main.querySelectorAll(".acc-month").forEach((b) => b.addEventListener("click", () => { state.period = "month"; state.month = b.dataset.month; reload(); }));
    document.getElementById("acc-period").addEventListener("change", (e) => { state.period = e.target.value; reload(); });
    const mIn = document.getElementById("acc-month");
    if (mIn) mIn.addEventListener("change", (e) => { if (e.target.value) { state.month = e.target.value; reload(); } });
    const yIn = document.getElementById("acc-year");
    if (yIn) yIn.addEventListener("change", (e) => { if (/^\d{4}$/.test(e.target.value)) { state.year = e.target.value; reload(); } });

    const askDelete = (cat) => confirmDialog(`حذف البند «${cat.name}»؟`, "يُحذف البند فقط إذا كان فارغًا (بلا بنود فرعية ولا مصروفات).", async () => {
      await api(`/expense-categories/${cat.id}`, { method: "DELETE" });
      if (state.nodeId === cat.id) state.nodeId = cat.parentId || null;
      reload();
    });
    main.querySelectorAll(".cat-edit").forEach((b) => b.addEventListener("click", () => openCategoryForm(categories.find((c) => String(c.id) === b.dataset.id), null, categories, reload)));
    main.querySelectorAll(".cat-del").forEach((b) => b.addEventListener("click", () => askDelete(categories.find((c) => String(c.id) === b.dataset.id))));
    if (node) {
      document.getElementById("edit-node").addEventListener("click", () => openCategoryForm(node, null, categories, reload));
      document.getElementById("del-node").addEventListener("click", () => askDelete(node));
    }
  }

  async function drawAssets() {
    const r = await api("/assets");
    document.getElementById("acc-actions").innerHTML = '<button class="btn btn-primary" id="add-asset">+ إضافة أصل</button>';
    document.getElementById("add-asset").addEventListener("click", () => openAssetForm(null, () => renderAccounts(main)));
    const list = r.assets.filter((a) => state.showDisposed || a.status === "active");
    const maxCat = Math.max(1, ...r.byCategory.map((c) => c.value));
    document.getElementById("acc-body").innerHTML = `
      <div class="stat-grid">
        ${statCard("أصول قيد الاستخدام", r.totals.activeItems, `${r.totals.activeUnits} قطعة`)}
        ${statCard("قيمة الشراء", fmtMoney(r.totals.purchaseCost))}
        ${statCard("القيمة الحالية", fmtMoney(r.totals.currentValue), "", "accent")}
      </div>
      <div class="acc-stack">
        <div class="card">
          <h3>حسب التصنيف</h3>
          ${r.byCategory.length === 0 ? emptyState("لا توجد أصول بعد") : `<div class="category-breakdown">${r.byCategory.map((c) => `
            <div class="category-row"><div class="category-row-top"><span>${esc(c.category)} <span class="muted small">(${c.count})</span></span><span class="mono">${fmtMoney(c.value)}</span></div>
            <div class="category-bar-track"><div class="category-bar-fill" style="width:${Math.round((c.value / maxCat) * 100)}%"></div></div></div>`).join("")}</div>`}
        </div>
        <div class="card no-pad">
          <div class="card-header-row acc-list-head"><h3>سجل الأصول</h3>
            <label class="check-line lms-inline-check"><input type="checkbox" id="show-disposed" ${state.showDisposed ? "checked" : ""} /> <span>إظهار المستبعدة (${r.totals.disposedItems})</span></label></div>
          ${list.length === 0 ? emptyState("لا توجد أصول", "سجّل أجهزة المعهد وأثاثه ومعداته لتعرف قيمتها ومكانها.") : `
          <table class="table"><thead><tr><th>الأصل</th><th>التصنيف</th><th>الكمية</th><th>تاريخ الشراء</th><th style="text-align:end">قيمة الشراء</th><th style="text-align:end">القيمة الحالية</th><th>الموقع</th><th>الحالة</th><th></th></tr></thead>
          <tbody>${list.map((a) => `<tr>
            <td class="strong">${esc(a.name)}${a.note ? `<div class="muted small">${esc(a.note)}</div>` : ""}</td>
            <td>${esc(a.category || "—")}</td><td class="mono">${a.quantity}</td><td class="mono">${fmtDate(a.purchase_date)}</td>
            <td class="mono" style="text-align:end">${fmtMoney(a.purchase_cost)}</td>
            <td class="mono" style="text-align:end">${a.current_value === null ? '<span class="muted">—</span>' : fmtMoney(a.current_value)}</td>
            <td>${esc(a.location || "—")}</td>
            <td><span class="badge ${ASSET_STATUS[a.status][0]}">${ASSET_STATUS[a.status][1]}</span>${a.disposed_at ? `<div class="muted small mono">${fmtDate(a.disposed_at)}</div>` : ""}</td>
            <td style="text-align:end;white-space:nowrap"><button class="icon-btn asset-edit" data-id="${a.id}" title="تعديل" aria-label="تعديل الأصل">✎</button><button class="icon-btn asset-del" data-id="${a.id}" title="حذف" aria-label="حذف الأصل">🗑</button></td>
          </tr>`).join("")}</tbody></table>`}
        </div>
      </div>`;
    document.getElementById("show-disposed").addEventListener("change", (e) => { state.showDisposed = e.target.checked; drawAssets(); });
    main.querySelectorAll(".asset-edit").forEach((b) => b.addEventListener("click", () => openAssetForm(r.assets.find((a) => String(a.id) === b.dataset.id), () => renderAccounts(main))));
    main.querySelectorAll(".asset-del").forEach((b) => b.addEventListener("click", () => {
      const a = r.assets.find((x) => String(x.id) === b.dataset.id);
      confirmDialog(`حذف الأصل «${a.name}»؟`, "استخدم الحذف للإدخالات الخاطئة فقط. الأصل المباع أو التالف يُعدَّل إلى «مُستبعد» ليبقى في السجل.", async () => { await api(`/assets/${a.id}`, { method: "DELETE" }); renderAccounts(main); });
    }));
  }

  await draw();
}
