// Flashcards: validation, the daily review queue, and applying a rating.
//
// Card text is plain text with three light conventions rendered by the browser:
//   $…$ / $$…$$  → a math formula (KaTeX),   ```…```  → a code block,
//   {{answer}}   → a cloze blank (cloze cards only; {{a|b}} accepts either).
// A "reverse" card is studied in both directions (direction 0: front→back, 1: back→front).
// Scheduling uses the shared FSRS module (public/js/fsrs.js), computed on the server.

const { db } = require("../db/db");
const FSRS = require("../public/js/fsrs");
const { nowInstant, todayISO } = require("./clock");
const access = require("./studyAccess");
const media = require("./media");
const points = require("./points");

const TYPES = ["basic", "reverse", "cloze"];
const MAX_TEXT = 2000;
const MEDIA_FIELDS = ["frontImageId", "frontAudioId", "backImageId", "backAudioId"];
const MEDIA_COLUMNS = { frontImageId: "front_image_id", frontAudioId: "front_audio_id", backImageId: "back_image_id", backAudioId: "back_audio_id" };

function cleanText(raw, max) {
  if (raw === undefined || raw === null) return "";
  return String(raw).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").replace(/\r\n?/g, "\n").trim().slice(0, max + 1);
}

// owner: { courseId } for institute decks or { userId } for a student's own deck. Media
// must belong to the same place, so nobody can attach someone else's file.
function parseCard(b, owner) {
  const type = b.type || "basic";
  if (!TYPES.includes(type)) return { error: "نوع الكرت غير صالح" };
  const front = cleanText(b.front, MAX_TEXT);
  const back = cleanText(b.back, MAX_TEXT);
  const note = cleanText(b.note, MAX_TEXT);
  if (front.length > MAX_TEXT || back.length > MAX_TEXT || note.length > MAX_TEXT) return { error: `النص أطول من ${MAX_TEXT} حرف` };
  const out = { type, front, back, note: note || null };
  for (const f of MEDIA_FIELDS) {
    const id = b[f] ? Number(b[f]) : null;
    if (id) {
      const m = db.prepare("SELECT * FROM media_files WHERE id = ?").get(id);
      const kind = f.endsWith("ImageId") ? "image" : "audio";
      const ok = m && m.kind === kind && (owner.courseId ? m.course_id === owner.courseId : m.course_id === null && m.owner_user_id === owner.userId);
      if (!ok) return { error: "ملف وسائط غير صالح لهذا الكرت" };
    }
    out[MEDIA_COLUMNS[f]] = id;
  }
  if (!front && !out.front_image_id && !out.front_audio_id) return { error: "وجه الكرت فارغ" };
  if (type === "cloze") {
    if (!/\{\{[^{}]+\}\}/.test(front)) return { error: "كرت الإكمال يحتاج فراغًا واحدًا على الأقل مثل {{الجواب}}" };
  } else if (!back && !out.back_image_id && !out.back_audio_id) {
    return { error: "ظهر الكرت فارغ" };
  }
  return out;
}

function directionsOf(card) { return card.type === "reverse" ? [0, 1] : [0]; }

function cardView(c) {
  return {
    id: c.id, deckId: c.deck_id, type: c.type, front: c.front, back: c.back, note: c.note, position: c.position,
    frontImage: media.urlFor(c.front_image_id), frontAudio: media.urlFor(c.front_audio_id),
    backImage: media.urlFor(c.back_image_id), backAudio: media.urlFor(c.back_audio_id),
    frontImageId: c.front_image_id, frontAudioId: c.front_audio_id, backImageId: c.back_image_id, backAudioId: c.back_audio_id,
    archivedAt: c.archived_at,
  };
}

// One review item: the card as seen in this direction (direction 1 swaps the sides).
function itemView(card, direction, deck, state) {
  const v = cardView(card);
  const swap = direction === 1;
  return {
    cardId: card.id, direction, deckId: deck.id, deckTitle: deck.title, courseId: deck.course_id, type: card.type,
    front: swap ? v.back : v.front, back: swap ? v.front : v.back, note: v.note,
    frontImage: swap ? v.backImage : v.frontImage, frontAudio: swap ? v.backAudio : v.frontAudio,
    backImage: swap ? v.frontImage : v.backImage, backAudio: swap ? v.frontAudio : v.backAudio,
    isNew: !state, dueAt: state ? state.due_at : null,
    state: state ? { stability: state.stability, difficulty: state.difficulty, reps: state.reps, lapses: state.lapses, last_review_at: state.last_review_at } : null,
    preview: FSRS.preview(state || null),
  };
}

// Decks the student is studying right now: own decks + institute decks they subscribed
// to that are still available to them.
function activeDecks(studentId, onlyDeckId) {
  const ids = new Set([
    ...db.prepare("SELECT id FROM study_decks WHERE owner_student_id = ? AND archived_at IS NULL").all(studentId).map((r) => r.id),
    ...db.prepare("SELECT deck_id AS id FROM study_subscriptions WHERE student_id = ?").all(studentId).map((r) => r.id),
  ]);
  const decks = [];
  for (const id of ids) {
    if (onlyDeckId && id !== Number(onlyDeckId)) continue;
    const d = access.deckForStudent(studentId, id);
    if (d) decks.push(d);
  }
  return decks;
}

function settingsOf(studentId) {
  return db.prepare("SELECT * FROM study_settings WHERE student_id = ?").get(studentId) || { new_per_day: 20, reminder_time: null };
}

function newIntroducedToday(studentId) {
  const since = new Date(Date.now() - 2 * 86400000).toISOString();
  const today = todayISO();
  return db.prepare("SELECT reviewed_at FROM study_review_log WHERE student_id = ? AND was_new = 1 AND reviewed_at >= ?").all(studentId, since)
    .filter((r) => todayISO(new Date(r.reviewed_at)) === today).length;
}

// The review queue: everything due now (oldest first), then new cards up to the daily
// allowance, in deck/card order.
function queue(studentId, { deckId, limit = 100 } = {}) {
  const decks = activeDecks(studentId, deckId);
  const nowIso = new Date().toISOString();
  const states = new Map(
    db.prepare("SELECT * FROM study_card_states WHERE student_id = ?").all(studentId).map((s) => [`${s.card_id}:${s.direction}`, s])
  );
  const due = []; const fresh = [];
  for (const d of decks) {
    const cards = db.prepare("SELECT * FROM study_cards WHERE deck_id = ? AND archived_at IS NULL ORDER BY position, id").all(d.id);
    for (const c of cards) for (const dir of directionsOf(c)) {
      const s = states.get(`${c.id}:${dir}`);
      if (!s) fresh.push({ c, dir, d });
      else if (s.due_at <= nowIso) due.push({ c, dir, d, s });
    }
  }
  due.sort((a, b) => a.s.due_at.localeCompare(b.s.due_at));
  const allowance = Math.max(0, settingsOf(studentId).new_per_day - newIntroducedToday(studentId));
  const items = [
    ...due.map((x) => itemView(x.c, x.dir, x.d, x.s)),
    ...fresh.slice(0, allowance).map((x) => itemView(x.c, x.dir, x.d, null)),
  ];
  return { dueCount: due.length, newCount: Math.min(fresh.length, allowance), newWaiting: fresh.length, items: items.slice(0, limit) };
}

// Everything the device needs to review offline for a while: every card (and direction)
// of the decks being studied, with its memory state. The device schedules with the same
// FSRS module and sends its ratings back later (POST /api/study/review/batch).
function offlinePack(studentId) {
  const decks = activeDecks(studentId);
  const states = new Map(db.prepare("SELECT * FROM study_card_states WHERE student_id = ?").all(studentId).map((s) => [`${s.card_id}:${s.direction}`, s]));
  const items = [];
  for (const d of decks) {
    const list = db.prepare("SELECT * FROM study_cards WHERE deck_id = ? AND archived_at IS NULL ORDER BY position, id").all(d.id);
    for (const c of list) for (const dir of directionsOf(c)) {
      if (items.length >= 5000) break;
      const v = itemView(c, dir, d, states.get(`${c.id}:${dir}`) || null);
      delete v.preview;
      const swap = dir === 1;
      v.media = [swap ? c.back_image_id : c.front_image_id, swap ? c.back_audio_id : c.front_audio_id, swap ? c.front_image_id : c.back_image_id, swap ? c.front_audio_id : c.back_audio_id];
      if (v.state) v.state.due_at = states.get(`${c.id}:${dir}`).due_at;
      items.push(v);
    }
  }
  return { generatedAt: new Date().toISOString(), today: todayISO(), settings: settingsOf(studentId), newIntroducedToday: newIntroducedToday(studentId), items };
}

// Applies one rating. reviewedAt (from an offline device) is accepted within the last 30
// days; anything else uses the server time. A repeated clientId is a no-op.
function applyReview(studentId, r) {
  const cardId = Number(r.cardId);
  const direction = Number(r.direction || 0);
  const rating = Number(r.rating);
  if (![1, 2, 3, 4].includes(rating)) return { ok: false, status: 400, error: "تقييم غير صالح" };
  const clientId = r.clientId ? String(r.clientId).slice(0, 64) : null;
  if (clientId && db.prepare("SELECT 1 FROM study_review_log WHERE student_id = ? AND client_id = ?").get(studentId, clientId)) {
    return { ok: true, duplicate: true };
  }
  const card = db.prepare("SELECT * FROM study_cards WHERE id = ? AND archived_at IS NULL").get(cardId);
  if (!card || !directionsOf(card).includes(direction)) return { ok: false, status: 404, error: "الكرت غير موجود" };
  const deck = activeDecks(studentId, card.deck_id)[0];
  if (!deck) return { ok: false, status: 404, error: "الكرت غير موجود" };
  let at = r.reviewedAt ? new Date(r.reviewedAt) : new Date();
  if (isNaN(at) || at > new Date(Date.now() + 5 * 60000) || at < new Date(Date.now() - 30 * 86400000)) at = new Date();
  const state = db.prepare("SELECT * FROM study_card_states WHERE student_id = ? AND card_id = ? AND direction = ?").get(studentId, cardId, direction);
  const next = FSRS.review(state || null, rating, at);
  const atIso = at.toISOString();
  let earned = 0;
  db.transaction(() => {
    db.prepare(
      `INSERT INTO study_card_states (student_id, card_id, direction, stability, difficulty, reps, lapses, last_review_at, due_at)
       VALUES (?,?,?,?,?,?,?,?,?)
       ON CONFLICT(student_id, card_id, direction) DO UPDATE SET stability=excluded.stability, difficulty=excluded.difficulty,
         reps=excluded.reps, lapses=excluded.lapses, last_review_at=excluded.last_review_at, due_at=excluded.due_at`
    ).run(studentId, cardId, direction, next.stability, next.difficulty, next.reps, next.lapses, next.last_review_at, next.due_at);
    db.prepare("INSERT INTO study_review_log (student_id, card_id, direction, rating, was_new, reviewed_at, client_id) VALUES (?,?,?,?,?,?,?)")
      .run(studentId, cardId, direction, rating, state ? 0 : 1, atIso, clientId);
    earned = points.award(studentId, deck.course_id, "review", `${cardId}:${direction}:${todayISO(at)}`);
    if (!state) earned += require("./assignments").onDeckReviewed(studentId, deck.id);
  })();
  return { ok: true, dueAt: next.due_at, intervalDays: next.interval_days, points: earned };
}

module.exports = { TYPES, parseCard, cardView, itemView, directionsOf, activeDecks, queue, applyReview, settingsOf, offlinePack };
