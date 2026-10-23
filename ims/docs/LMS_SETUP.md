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
"download backup" only contains the database — back up this folder as well.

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

## 3. Google Meet
See section 3 of this file once Phase 9 is implemented (live lessons).
