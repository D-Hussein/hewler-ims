// Google Meet via the Google Calendar API (LMS phase 9, "integrated" mode).
//
// A Meet link is created by inserting a Calendar event with
//   conferenceData.createRequest.conferenceSolutionKey.type = "hangoutsMeet"
// and the query parameter conferenceDataVersion=1. Authorisation uses an OAuth 2.0
// refresh token of an institute-owned Google account with the single scope
//   https://www.googleapis.com/auth/calendar.events
// (see docs/LMS_SETUP.md for how to obtain it). Credentials live only in environment
// variables; they are never sent to the browser or logged. Students are NOT added as
// event attendees — no student data is sent to Google; they join through the link.
//
// Verification status: exercised only against a local mock (tests/mocks/google.js).

function env(name) { return (process.env[name] || "").trim(); }
const cfg = () => ({
  clientId: env("GOOGLE_CLIENT_ID"),
  clientSecret: env("GOOGLE_CLIENT_SECRET"),
  refreshToken: env("GOOGLE_REFRESH_TOKEN"),
  calendarId: env("GOOGLE_CALENDAR_ID") || "primary",
  tokenUrl: env("GOOGLE_OAUTH_TOKEN_URL") || "https://oauth2.googleapis.com/token",
  apiBase: (env("GOOGLE_CALENDAR_API_BASE") || "https://www.googleapis.com/calendar/v3").replace(/\/+$/, ""),
});

class MeetError extends Error {
  constructor(message, { retryable = true } = {}) { super(message); this.retryable = retryable; this.isProviderError = true; }
}

function configured() {
  const c = cfg();
  return !!(c.clientId && c.clientSecret && c.refreshToken);
}

let cached = null; // { token, expiresAt }
async function accessToken() {
  if (cached && cached.expiresAt > Date.now() + 60e3) return cached.token;
  const c = cfg();
  let res;
  try {
    res = await fetch(c.tokenUrl, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: c.clientId, client_secret: c.clientSecret, refresh_token: c.refreshToken, grant_type: "refresh_token" }),
      signal: AbortSignal.timeout(15000),
    });
  } catch (e) { throw new MeetError("تعذّر الاتصال بخدمة Google، حاول مرة أخرى"); }
  let body = {};
  try { body = await res.json(); } catch (e) { /* ignore */ }
  if (!res.ok || !body.access_token) {
    cached = null;
    if (body.error === "invalid_grant" || res.status === 400 || res.status === 401) {
      throw new MeetError("رفضت Google بيانات الاعتماد (رمز التحديث منتهي أو ملغى) — راجع إعدادات الخادم", { retryable: false });
    }
    throw new MeetError("تعذّر الحصول على تفويض من Google، حاول مرة أخرى");
  }
  cached = { token: body.access_token, expiresAt: Date.now() + (Number(body.expires_in) || 3600) * 1000 };
  return cached.token;
}

async function calendar(method, pathName, body, retry = true) {
  const c = cfg();
  const token = await accessToken();
  let res;
  try {
    res = await fetch(`${c.apiBase}/calendars/${encodeURIComponent(c.calendarId)}${pathName}`, {
      method,
      headers: { Authorization: "Bearer " + token, Accept: "application/json", ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(15000),
    });
  } catch (e) { throw new MeetError("تعذّر الاتصال بخدمة Google Calendar، حاول مرة أخرى"); }
  // An access token can be revoked before its expiry: refresh once and retry.
  if (res.status === 401 && retry) { cached = null; return calendar(method, pathName, body, false); }
  if (res.status === 403) throw new MeetError("لا تملك حساب Google المُعدّ صلاحية إنشاء الاجتماعات على هذا التقويم", { retryable: false });
  if (res.status === 404 || res.status === 410) return { notFound: true };
  if (res.status === 429 || res.status >= 500) throw new MeetError("خدمة Google مشغولة حاليًا، حاول بعد قليل");
  if (!res.ok) throw new MeetError(`رفضت Google الطلب (${res.status})`, { retryable: false });
  if (res.status === 204) return {};
  try { return await res.json(); } catch (e) { return {}; }
}

function meetLinkOf(ev) {
  if (ev.hangoutLink) return ev.hangoutLink;
  const ep = ev.conferenceData && (ev.conferenceData.entryPoints || []).find((e) => e.entryPointType === "video");
  return ep ? ep.uri : null;
}
function eventBody(s) {
  const start = new Date(s.startsAt);
  const end = new Date(start.getTime() + s.durationMinutes * 60000);
  return {
    summary: s.title,
    description: s.description || "",
    start: { dateTime: start.toISOString(), timeZone: s.timezone },
    end: { dateTime: end.toISOString(), timeZone: s.timezone },
  };
}

// Creates the event + Meet conference. requestId makes a retried create idempotent on
// Google's side (same id → same conference).
async function createMeeting(s, requestId) {
  const ev = await calendar("POST", "/events?conferenceDataVersion=1&sendUpdates=none", {
    ...eventBody(s),
    conferenceData: { createRequest: { requestId, conferenceSolutionKey: { type: "hangoutsMeet" } } },
  });
  if (ev.notFound || !ev.id) throw new MeetError("تقويم Google المُعدّ غير موجود", { retryable: false });
  let link = meetLinkOf(ev);
  // Conference creation can be asynchronous ("pending"): read the event back once.
  if (!link) {
    const again = await calendar("GET", `/events/${encodeURIComponent(ev.id)}`);
    link = again && !again.notFound ? meetLinkOf(again) : null;
  }
  return { eventId: ev.id, meetUrl: link };
}

async function updateMeeting(eventId, s) {
  const ev = await calendar("PATCH", `/events/${encodeURIComponent(eventId)}?conferenceDataVersion=1&sendUpdates=none`, eventBody(s));
  if (ev.notFound) throw new MeetError("لم يعد الحدث موجودًا في تقويم Google", { retryable: false });
  return { meetUrl: meetLinkOf(ev) };
}

async function cancelMeeting(eventId) {
  await calendar("DELETE", `/events/${encodeURIComponent(eventId)}?sendUpdates=none`); // already gone = fine
}

module.exports = { configured, createMeeting, updateMeeting, cancelMeeting, MeetError, _resetToken: () => { cached = null; } };
