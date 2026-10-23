# Online learning — external setup

Everything in the LMS works **without** any external account: curriculum, attachments,
import, YouTube/Vimeo links, access rules, progress, quizzes, discussions and live
lessons with a pasted Google Meet link. The settings below unlock the optional
integrations. Put values in `.env` (never in Git); restart the server after changing it.

## 1. Attachments
| Variable | Default | Meaning |
|---|---|---|
| `ATTACHMENT_MAX_MB` | `20` | Maximum size of one lesson file. |

Files are stored in `DATA_DIR/attachments/` (default `./data/attachments`). The in-app
"download backup" only contains the database. Use `npm run backup` for a full backup
(database + attachments + checksummed manifest) and `npm run restore` to restore it
into a new, empty data folder — see README §6.

## 2. Video

### YouTube (no setup)
Upload the video to YouTube as **Unlisted**, paste the link in the lesson's 🎬 dialog.
Limits you must accept: an unlisted video is **not private**. Anyone who obtains the link
(e.g. a student sharing it) can watch it. The platform only shows the embed to enrolled
students with access to the lesson. Playback uses `youtube-nocookie.com`.

### Vimeo (no setup in the platform)
Paste the video link (unlisted links `vimeo.com/<id>/<hash>` are supported). To restrict
where it can be embedded, set "Embed → Specific domains" on Vimeo (paid plans).

### Bunny Stream (direct upload + expiring signed playback)
1. Create a Video Library in the Bunny dashboard.
2. Library → API: copy the **Library ID** and **API key**.
3. Library → Security: enable **Embed view token authentication** and copy the
   **token authentication key**. Optionally restrict allowed referrers to your domain.
4. Set:

| Variable | Required | Meaning |
|---|---|---|
| `BUNNY_STREAM_LIBRARY_ID` | yes | Library id |
| `BUNNY_STREAM_API_KEY` | yes | Library API key — server only, never sent to browsers |
| `BUNNY_STREAM_TOKEN_KEY` | recommended | Signs playback URLs; without it videos are NOT protected |
| `BUNNY_STREAM_PLAYBACK_TTL` | no (900) | Seconds a signed playback URL stays valid (60–86400) |
| `BUNNY_STREAM_API_BASE` | no | Default `https://video.bunnycdn.com` |
| `BUNNY_STREAM_TUS_ENDPOINT` | no | Default `https://video.bunnycdn.com/tusupload` |
| `BUNNY_STREAM_EMBED_BASE` | no | Default `https://iframe.mediadelivery.net` |

How it works: the server creates the video via the API and returns a signed, 24-hour TUS
ticket (`SHA256(library_id + api_key + expiration + video_id)`); the browser uploads the
file **directly** to Bunny in 8 MB resumable chunks (it never passes through the
institute server). The server then polls the processing status. Students only see the
video once Bunny reports it finished, and only through a URL signed with
`SHA256_HEX(token_key + video_id + expires)` that expires after the TTL.

**Verification status:** the request shapes, signatures, status handling, retries and
the browser upload were tested against a local mock of the Bunny API
(`tests/mocks/bunny.js`). They have **not** been tested against the real Bunny service
(no credentials were available). Before relying on it: upload one test video, confirm it
reaches "ready", plays in a lesson, and that a copied embed URL stops working after the
TTL.

## 3. Google Meet (live lessons)

### Manual link mode (no setup)
The teacher creates a meeting in Google Meet / Google Calendar and pastes the link
(`https://meet.google.com/abc-defg-hij`) into "الدروس المباشرة". Recommended Meet
settings for the organiser: **Host management on**, access type **Trusted** or
**Restricted** (Workspace) so that anyone not invited must be **admitted by the host**.
The platform shows the link only to eligible students and only from
`join_window_minutes` (default 15) before the start until 30 minutes after the end —
but a student who has the link can still share it. Admission in Meet is the real gate.

Whether a student needs a Google account depends on the organiser's account type and
the meeting's access settings: with a personal Gmail organiser or "Open" access, guests
can usually join from a browser after the host admits them; Workspace domains may
require sign-in. Test with a student phone before the first lesson.

### Integrated mode (automatic creation via the Google Calendar API)
Requirements: a Google account **owned by the institute** (preferably Google Workspace),
a Google Cloud project, and an OAuth client. Do not use a teacher's personal account.

1. Google Cloud Console → create a project → **APIs & Services → Library**: enable
   **Google Calendar API**.
2. **OAuth consent screen**: type *Internal* (Workspace) or *External* (publish it, or
   tokens of an app in "Testing" expire after 7 days). Add the scope
   `https://www.googleapis.com/auth/calendar.events` only.
3. **Credentials → Create OAuth client ID** (type *Web application*; add
   `https://developers.google.com/oauthplayground` as an authorised redirect URI).
4. Obtain a refresh token once, signed in as the institute account: open the OAuth 2.0
   Playground → ⚙ → "Use your own OAuth credentials" → enter the client id/secret →
   authorise only `https://www.googleapis.com/auth/calendar.events` → "Exchange
   authorization code for tokens" → copy the **refresh token**.
5. Set:

| Variable | Required | Meaning |
|---|---|---|
| `GOOGLE_CLIENT_ID` | yes | OAuth client id |
| `GOOGLE_CLIENT_SECRET` | yes | OAuth client secret (server only) |
| `GOOGLE_REFRESH_TOKEN` | yes | Refresh token of the institute account (server only) |
| `GOOGLE_CALENDAR_ID` | no (`primary`) | Calendar that receives the events |
| `LIVE_REMINDER_MINUTES` | no (60) | In-app reminder this many minutes before a lesson |

What the platform sends to Google: title, description, start/end and time zone. It does
**not** add students as attendees and sends no student data. Meetings are created with
`conferenceDataVersion=1` and a `hangoutsMeet` create request; rescheduling patches the
event; cancelling deletes it (if Google is unreachable the lesson is still cancelled in
the platform and the user is told to delete the calendar event by hand).

**Verification status:** tested only against a local mock of the token endpoint and the
Calendar events API (`tests/mocks/google.js`). Before relying on it: create one lesson in
"إنشاء تلقائي" mode, confirm the event + Meet link appear in the institute calendar, open
the link from a student phone, reschedule and cancel it.

### Attendance
Automatic attendance from Google (Meet REST API `conferenceRecords.participants`) is
**not implemented**: it requires a Workspace edition with that API, an extra scope, and
anonymous guests carry only a display name — matching them to students by name would be
unreliable. The teacher records attendance manually per lesson ("الحضور"); the list also
shows whether each student opened the link through the platform (a hint, not proof).

## 4. Notifications
All notifications are in-app (🔔). No e-mail, SMS or WhatsApp is sent — no such provider
is configured.
