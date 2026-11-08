// Nested expense items ("folders"): فواتير / فواتير كهرباء / ...
//
// Rules: names are unique among siblings (case-insensitive); an item can be moved under
// any other item except itself or one of its own descendants (no cycles); depth is
// capped so the tree stays readable; an item can only be deleted while it is empty (no
// sub-items, no expenses) — money already recorded is never orphaned.
//
// The tree is small (tens to a few hundred items), so it is loaded whole and walked in
// memory; every report is computed from these helpers.

const { db } = require("../db/db");

const MAX_DEPTH = 6;
const MAX_NAME = 80;

function loadAll() {
  const rows = db.prepare("SELECT id, parent_id, name FROM expense_categories ORDER BY name COLLATE NOCASE").all();
  const byId = new Map(rows.map((r) => [r.id, { ...r, children: [] }]));
  const roots = [];
  for (const node of byId.values()) {
    const parent = node.parent_id ? byId.get(node.parent_id) : null;
    if (parent) parent.children.push(node); else roots.push(node);
  }
  return { byId, roots };
}

function pathOf(byId, id) {
  const names = [];
  let cur = byId.get(id);
  let guard = 0;
  while (cur && guard++ < 50) { names.unshift(cur.name); cur = cur.parent_id ? byId.get(cur.parent_id) : null; }
  return names;
}
const pathLabel = (byId, id) => pathOf(byId, id).join(" / ");

// The item itself plus everything below it.
function subtreeIds(byId, id) {
  const out = [];
  const stack = [byId.get(id)];
  while (stack.length) {
    const n = stack.pop();
    if (!n) continue;
    out.push(n.id);
    stack.push(...n.children);
  }
  return out;
}

function depthOf(byId, id) { return pathOf(byId, id).length; }
function heightOf(node) { return 1 + Math.max(0, ...node.children.map(heightOf)); }

function cleanName(raw) {
  if (typeof raw !== "string") return { ok: false, error: "اسم البند مطلوب" };
  const name = raw.replace(/[\u0000-\u001f\u007f]/g, "").replace(/\s+/g, " ").trim();
  if (!name) return { ok: false, error: "اسم البند مطلوب" };
  if (name.length > MAX_NAME) return { ok: false, error: `اسم البند أطول من ${MAX_NAME} حرفًا` };
  if (name.includes("/")) return { ok: false, error: "لا يمكن أن يحتوي اسم البند على الرمز /" };
  return { ok: true, value: name };
}

function siblingTaken(parentId, name, excludeId) {
  return !!db
    .prepare(
      `SELECT 1 FROM expense_categories WHERE ${parentId ? "parent_id = ?" : "parent_id IS NULL"}
       AND name = ? COLLATE NOCASE AND id != ?`
    )
    .get(...(parentId ? [parentId, name, excludeId || 0] : [name, excludeId || 0]));
}

// Validates a create (id null) or an edit/move. Returns { ok, name, parentId } or { ok:false, status, error }.
function validate({ id, name, parentId }) {
  const { byId } = loadAll();
  const n = cleanName(name);
  if (!n.ok) return { ok: false, status: 400, error: n.error };
  const pid = parentId === undefined || parentId === null || parentId === "" ? null : Number(parentId);
  if (pid !== null) {
    if (!byId.has(pid)) return { ok: false, status: 400, error: "البند الأعلى غير موجود" };
    if (id && subtreeIds(byId, id).includes(pid)) return { ok: false, status: 400, error: "لا يمكن نقل البند إلى داخل نفسه أو أحد بنوده الفرعية" };
  }
  const ownHeight = id && byId.has(id) ? heightOf(byId.get(id)) : 1;
  const parentDepth = pid ? depthOf(byId, pid) : 0;
  if (parentDepth + ownHeight > MAX_DEPTH) return { ok: false, status: 400, error: `أقصى عمق للبنود ${MAX_DEPTH} مستويات` };
  if (siblingTaken(pid, n.value, id)) return { ok: false, status: 409, error: "يوجد بند بهذا الاسم في المستوى نفسه" };
  return { ok: true, name: n.value, parentId: pid };
}

// Expenses created by older clients send only a free-text item name: use (or create) the
// top-level item with that name.
function resolveLegacyName(raw) {
  const n = cleanName(String(raw || "").replace(/\//g, "-"));
  if (!n.ok) return null;
  const found = db.prepare("SELECT id FROM expense_categories WHERE parent_id IS NULL AND name = ? COLLATE NOCASE").get(n.value);
  if (found) return found.id;
  return db.prepare("INSERT INTO expense_categories (name) VALUES (?)").run(n.value).lastInsertRowid;
}

module.exports = { MAX_DEPTH, loadAll, pathOf, pathLabel, subtreeIds, validate, resolveLegacyName, cleanName };
