const jwt = require("jsonwebtoken");
const path = require("path");
const { resolveJwtSecret } = require("../utils/secret");

// No hardcoded fallback: the secret is either supplied via JWT_SECRET, or generated
// per-installation for local development. See utils/secret.js.
const SECRET = resolveJwtSecret(require("../db/db").dataDir);

function requireAuth(req, res, next) {
  const header = req.headers.authorization || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : null;
  if (!token) return res.status(401).json({ error: "Authentication required" });
  let payload;
  try {
    payload = jwt.verify(token, SECRET);
  } catch (e) {
    return res.status(401).json({ error: "Invalid or expired session" });
  }

  // BUG-04: a valid signature is not enough — the token must also match the account's
  // current password_version. Changing a password bumps that number, so every session
  // issued beforehand (on any other device) stops working from its very next request.
  // Deleted accounts are rejected here too, instead of staying usable until expiry.
  const { db } = require("../db/db");
  const account = db
    .prepare("SELECT password_version FROM users WHERE id = ?")
    .get(payload.id);
  if (!account) {
    return res.status(401).json({ error: "انتهت صلاحية الجلسة" });
  }
  const current = account.password_version || 1;
  if ((payload.pv || 1) !== current) {
    return res.status(401).json({ error: "تم تغيير كلمة المرور — يرجى تسجيل الدخول من جديد" });
  }

  req.user = payload;
  next();
}

requireAuth.SECRET = SECRET;

// Restricts a route (or an entire router) to specific roles, e.g. requireRole("admin", "staff").
// Must run after requireAuth so req.user is already set.
function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user || !roles.includes(req.user.role)) {
      return res.status(403).json({ error: "لا تملك صلاحية الوصول إلى هذا القسم" });
    }
    next();
  };
}
requireAuth.requireRole = requireRole;

module.exports = requireAuth;
