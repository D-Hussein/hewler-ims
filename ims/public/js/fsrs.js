/* FSRS spaced-repetition scheduler (Free Spaced Repetition Scheduler, v4.5 formulas,
   default parameters). Shared by the server (authoritative schedule) and the browser
   (interval previews and offline review), so both always compute the same thing.

   A card's memory is described by stability S (days until recall probability drops to
   the target retention) and difficulty D (1..10). After each review the student rates
   1 = نسيت (again), 2 = صعب (hard), 3 = جيد (good), 4 = سهل (easy).

   Simplification over full FSRS: there are no multi-step learning queues. A failed or
   brand-new card rated "again" comes back after AGAIN_MINUTES within the same session;
   every other rating schedules whole days from the new stability. */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.FSRS = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  const W = [0.4872, 1.4003, 3.7145, 13.8206, 5.1618, 1.2298, 0.8975, 0.031, 1.6474, 0.1367, 1.0461, 2.1072, 0.0793, 0.3246, 1.587, 0.2272, 2.8755];
  const DECAY = -0.5;
  const FACTOR = Math.pow(0.9, 1 / DECAY) - 1; // = 19/81, so that R(S, S) = 0.9
  const RETENTION = 0.9;
  const MAX_INTERVAL = 3650;
  const AGAIN_MINUTES = 10;
  const DAY = 86400000;

  const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

  function retrievability(elapsedDays, stability) {
    return Math.pow(1 + (FACTOR * elapsedDays) / stability, DECAY);
  }
  function intervalDays(stability) {
    const i = (stability / FACTOR) * (Math.pow(RETENTION, 1 / DECAY) - 1);
    return clamp(Math.round(i), 1, MAX_INTERVAL);
  }
  const initStability = (g) => Math.max(W[g - 1], 0.1);
  const initDifficulty = (g) => clamp(W[4] - (g - 3) * W[5], 1, 10);
  function nextDifficulty(d, g) {
    const next = d - W[6] * (g - 3);
    return clamp(W[7] * initDifficulty(3) + (1 - W[7]) * next, 1, 10);
  }
  function recallStability(d, s, r, g) {
    const hard = g === 2 ? W[15] : 1;
    const easy = g === 4 ? W[16] : 1;
    return s * (Math.exp(W[8]) * (11 - d) * Math.pow(s, -W[9]) * (Math.exp(W[10] * (1 - r)) - 1) * hard * easy + 1);
  }
  function forgetStability(d, s, r) {
    return Math.min(s, W[11] * Math.pow(d, -W[12]) * (Math.pow(s + 1, W[13]) - 1) * Math.exp(W[14] * (1 - r)));
  }

  /* state: null for a new card, else { stability, difficulty, reps, lapses, last_review_at }
     Returns the new state plus due_at (ISO) and the scheduled interval. */
  function review(state, rating, now) {
    const g = Number(rating);
    if (![1, 2, 3, 4].includes(g)) throw new Error("invalid rating");
    const t = now instanceof Date ? now : new Date(now || Date.now());
    let stability; let difficulty; let lapses = state ? state.lapses || 0 : 0;
    if (!state || !state.stability) {
      stability = initStability(g);
      difficulty = initDifficulty(g);
    } else {
      const elapsed = Math.max(0, (t - new Date(state.last_review_at)) / DAY);
      const r = retrievability(elapsed, state.stability);
      difficulty = nextDifficulty(state.difficulty, g);
      if (g === 1) { stability = forgetStability(state.difficulty, state.stability, r); lapses++; }
      else stability = recallStability(state.difficulty, state.stability, r, g);
    }
    stability = clamp(stability, 0.1, 36500);
    const due = g === 1 ? new Date(t.getTime() + AGAIN_MINUTES * 60000) : new Date(t.getTime() + intervalDays(stability) * DAY);
    return {
      stability: Math.round(stability * 10000) / 10000,
      difficulty: Math.round(difficulty * 10000) / 10000,
      reps: (state ? state.reps || 0 : 0) + 1,
      lapses,
      last_review_at: t.toISOString(),
      due_at: due.toISOString(),
      interval_days: g === 1 ? 0 : intervalDays(stability),
    };
  }

  // What each of the four buttons would schedule — shown on the buttons ("10 د", "3 ي").
  function preview(state, now) {
    return [1, 2, 3, 4].map((g) => {
      const r = review(state, g, now);
      return { rating: g, minutes: g === 1 ? AGAIN_MINUTES : null, days: r.interval_days };
    });
  }

  return { review, preview, retrievability, intervalDays, AGAIN_MINUTES, RETENTION, W };
});
