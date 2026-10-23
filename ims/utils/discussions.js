// Lesson discussions (LMS phase 8): questions, comments and replies under each lesson.
//
// Policy (documented in the implementation plan):
//   * students post only on lessons OPEN to them (the access engine decides); staff and
//     the course's teachers on any lesson of a course they manage;
//   * a student's question may be "course" (visible to everyone with access to the
//     lesson) or "private" (only the author and the course's staff/teachers); comments
//     are always course-visible; replies inherit their thread's visibility;
//   * bodies are plain text, stored as typed and always rendered escaped — no HTML is
//     ever interpreted; control characters are stripped and length is capped;
//   * authors may edit or delete their own posts; staff/teachers may delete (moderate)
//     any post in their courses, pin threads and change a question's status. Every edit
//     keeps the previous text in lesson_post_revisions; moderator deletions are audited
//     with the removed text. Deletion is soft: a deleted thread keeps its replies and
//     shows a placeholder;
//   * anti-spam: at most 5 posts per minute and 40 per hour per account, and the same
//     text cannot be posted twice on the same lesson within 10 minutes.

const { db } = require("../db/db");
const { nowInstant } = require("./clock");

const MAX_BODY = 2000;
const KINDS = ["question", "comment"];

function cleanBody(raw) {
  if (typeof raw !== "string") return { ok: false, error: "النص مطلوب" };
  const body = raw.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").replace(/\r\n?/g, "\n").trim();
  if (!body) return { ok: false, error: "النص مطلوب" };
  if (body.length > MAX_BODY) return { ok: false, error: `النص أطول من ${MAX_BODY} حرف` };
  return { ok: true, value: body };
}

function rateLimited(userId, lessonId, body) {
  const minuteAgo = new Date(Date.now() - 60e3).toISOString();
  const hourAgo = new Date(Date.now() - 3600e3).toISOString();
  const tenMinAgo = new Date(Date.now() - 600e3).toISOString();
  const c = db.prepare("SELECT SUM(created_at > ?) as m, COUNT(*) as h FROM lesson_posts WHERE author_user_id = ? AND created_at > ?").get(minuteAgo, userId, hourAgo);
  if ((c.m || 0) >= 5 || (c.h || 0) >= 40) return "أرسلت مشاركات كثيرة خلال وقت قصير، انتظر قليلًا ثم حاول مجددًا";
  const dup = db.prepare("SELECT 1 FROM lesson_posts WHERE author_user_id = ? AND lesson_id = ? AND body = ? AND created_at > ? AND deleted_at IS NULL").get(userId, lessonId, body, tenMinAgo);
  if (dup) return "أرسلت هذه المشاركة نفسها قبل قليل";
  return null;
}

function canSeeThread(thread, viewer) {
  if (viewer.manager) return true;
  return thread.visibility === "course" || thread.student_id === viewer.studentId;
}

function postView(p, viewer) {
  const deleted = !!p.deleted_at;
  const own = p.author_user_id === viewer.userId;
  return {
    id: p.id, parentId: p.parent_id, kind: p.kind, visibility: p.visibility, status: p.status, pinned: !!p.pinned,
    authorName: deleted ? null : p.author_name, authorRole: p.author_role, own,
    body: deleted ? null : p.body, deleted, createdAt: p.created_at, editedAt: p.edited_at,
    canEdit: !deleted && own,
    canDelete: !deleted && (own || viewer.manager),
    canModerate: viewer.manager,
  };
}

// Threads of a lesson as the viewer may see them, pinned first then newest first.
function listThreads(lessonId, viewer) {
  const threads = db.prepare("SELECT * FROM lesson_posts WHERE lesson_id = ? AND parent_id IS NULL ORDER BY pinned DESC, id DESC").all(lessonId)
    .filter((t) => canSeeThread(t, viewer));
  const replyStmt = db.prepare("SELECT * FROM lesson_posts WHERE parent_id = ? ORDER BY id");
  return threads
    .map((t) => ({ ...postView(t, viewer), replies: replyStmt.all(t.id).filter((r) => !r.deleted_at).map((r) => postView(r, viewer)) }))
    // a deleted thread with no remaining replies is simply gone
    .filter((t) => !t.deleted || t.replies.length);
}

function createPost({ lessonId, author, kind, visibility, body, parentId }) {
  const b = cleanBody(body);
  if (!b.ok) return { ok: false, status: 400, error: b.error };
  let parent = null;
  if (parentId) {
    parent = db.prepare("SELECT * FROM lesson_posts WHERE id = ?").get(parentId);
    if (!parent || parent.lesson_id !== Number(lessonId) || parent.parent_id) return { ok: false, status: 404, error: "المشاركة غير موجودة" };
    if (parent.deleted_at) return { ok: false, status: 400, error: "لا يمكن الرد على مشاركة محذوفة" };
    if (!canSeeThread(parent, author)) return { ok: false, status: 404, error: "المشاركة غير موجودة" };
  } else if (!KINDS.includes(kind)) {
    return { ok: false, status: 400, error: "نوع المشاركة غير صالح" };
  }
  const limited = rateLimited(author.userId, lessonId, b.value);
  if (limited) return { ok: false, status: 429, error: limited };
  const vis = parent ? parent.visibility : kind === "question" && visibility === "private" && !author.manager ? "private" : "course";
  const now = nowInstant();
  const info = db
    .prepare(
      `INSERT INTO lesson_posts (lesson_id, parent_id, author_user_id, author_role, author_name, student_id, kind, visibility, body, status, created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?)`
    )
    .run(lessonId, parent ? parent.id : null, author.userId, author.role, author.name, author.studentId || null,
      parent ? "reply" : kind, vis, b.value, !parent && kind === "question" ? "open" : null, now);
  // A staff/teacher reply answers an open question.
  if (parent && author.manager && parent.kind === "question" && parent.status === "open") {
    db.prepare("UPDATE lesson_posts SET status = 'answered', updated_at = ? WHERE id = ?").run(now, parent.id);
  }
  return { ok: true, id: info.lastInsertRowid, parent };
}

function editPost(post, editor, body) {
  if (post.deleted_at) return { ok: false, status: 400, error: "المشاركة محذوفة" };
  if (post.author_user_id !== editor.userId) return { ok: false, status: 403, error: "يمكنك تعديل مشاركاتك فقط" };
  const b = cleanBody(body);
  if (!b.ok) return { ok: false, status: 400, error: b.error };
  if (b.value === post.body) return { ok: true };
  const now = nowInstant();
  db.transaction(() => {
    db.prepare("INSERT INTO lesson_post_revisions (post_id, body, edited_by, edited_at) VALUES (?,?,?,?)").run(post.id, post.body, editor.userId, now);
    db.prepare("UPDATE lesson_posts SET body = ?, edited_at = ?, updated_at = ? WHERE id = ?").run(b.value, now, now, post.id);
  })();
  return { ok: true };
}

function softDelete(post, actorUserId) {
  db.prepare("UPDATE lesson_posts SET deleted_at = ?, deleted_by = ? WHERE id = ? AND deleted_at IS NULL").run(nowInstant(), actorUserId, post.id);
}

module.exports = { MAX_BODY, cleanBody, listThreads, createPost, editPost, softDelete, canSeeThread, postView };
