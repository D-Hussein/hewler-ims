// SEC-04 — server-side brute-force protection for login.
//
// Design notes:
//   * Enforced entirely on the server. Nothing about it can be bypassed by changing
//     the request body, headers, or by using a different client.
//   * Two independent counters are kept, and either can trip:
//       - per ACCOUNT  → stops someone hammering one student's 6-digit password,
//                        even from many IP addresses.
//       - per IP       → stops someone spraying one password across many accounts,
//                        which an account-only counter would never notice.
//   * A successful login clears that account's counter immediately, so a legitimate
//     user who simply mistyped a couple of times is never left locked out.
//   * The lock is a short cooldown, not a permanent disable — no admin unlock step is
//     needed and a student can't be denied service by someone spamming their username.
//
// State is in-memory: it resets if the process restarts, which is an accepted
// trade-off for a single-process self-hosted app (no extra dependency, no schema
// change). It still defeats automated guessing, which needs thousands of sustained
// attempts, not a handful across a restart.

const ACCOUNT_MAX_FAILURES = 6;
const ACCOUNT_LOCK_MS = 10 * 60 * 1000; // 10 minutes

const IP_MAX_FAILURES = 20;
const IP_LOCK_MS = 15 * 60 * 1000; // 15 minutes

const WINDOW_MS = 15 * 60 * 1000; // failures older than this stop counting

const accounts = new Map();
const ips = new Map();

function now() { return Date.now(); }

function readEntry(store, key) {
  const e = store.get(key);
  if (!e) return null;
  if (e.lockedUntil && e.lockedUntil <= now()) {
    store.delete(key);
    return null;
  }
  if (!e.lockedUntil && e.lastFailure && now() - e.lastFailure > WINDOW_MS) {
    store.delete(key);
    return null;
  }
  return e;
}

function minutesLeft(until) {
  return Math.max(1, Math.ceil((until - now()) / 60000));
}

function registerFailure(store, key, max, lockMs) {
  const existing = readEntry(store, key) || { failures: 0, lastFailure: 0, lockedUntil: 0 };
  existing.failures += 1;
  existing.lastFailure = now();
  if (existing.failures >= max) existing.lockedUntil = now() + lockMs;
  store.set(key, existing);
}

// Housekeeping so the maps can't grow without bound on a long-running server.
function sweep() {
  [accounts, ips].forEach((store) => {
    for (const key of Array.from(store.keys())) readEntry(store, key);
  });
}
const sweepTimer = setInterval(sweep, 5 * 60 * 1000);
if (sweepTimer.unref) sweepTimer.unref();

// Returns an Arabic error message when the attempt must be refused, otherwise null.
function check(accountKey, ip) {
  const acc = readEntry(accounts, String(accountKey || "").toLowerCase());
  if (acc && acc.lockedUntil) {
    return `تم إيقاف محاولات الدخول لهذا الحساب مؤقتًا بسبب محاولات خاطئة متكررة. حاول بعد ${minutesLeft(acc.lockedUntil)} دقيقة.`;
  }
  const ipEntry = readEntry(ips, String(ip || "unknown"));
  if (ipEntry && ipEntry.lockedUntil) {
    return `تم إيقاف محاولات الدخول من هذا الجهاز مؤقتًا. حاول بعد ${minutesLeft(ipEntry.lockedUntil)} دقيقة.`;
  }
  return null;
}

function fail(accountKey, ip) {
  registerFailure(accounts, String(accountKey || "").toLowerCase(), ACCOUNT_MAX_FAILURES, ACCOUNT_LOCK_MS);
  registerFailure(ips, String(ip || "unknown"), IP_MAX_FAILURES, IP_LOCK_MS);
}

function succeed(accountKey, ip) {
  accounts.delete(String(accountKey || "").toLowerCase());
  ips.delete(String(ip || "unknown"));
}

// Test/maintenance helper — not wired to any route.
function reset() { accounts.clear(); ips.clear(); }

module.exports = {
  check, fail, succeed, reset,
  ACCOUNT_MAX_FAILURES, ACCOUNT_LOCK_MS, IP_MAX_FAILURES,
};
