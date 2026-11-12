# Content marketing (التسويق)

A staff-only section (admin + staff) that turns the institute's own content — courses,
lessons (including the text of their PDF files), flashcard decks, practice sets, or text
typed in — into Instagram posts, carousels, stories and reels.

**Principle: the AI writes, the templates design.** The AI proposes ideas and writes the
words; every image is drawn by the system's own templates (`public/js/mkt-render.js`) in
the institute's colours, logo and font. That is why the Arabic is always typeset
correctly (image AIs cannot write Arabic) and why the result looks consistent.

## What it does

| | |
|---|---|
| **Ideas** (M1) | Pick a source + goal (tip / enrol / engage / showcase / announce) + tone → 3–10 ideas, each with a format, hook, points, caption, hashtags. "More ideas" adds to the list. |
| **Designs** (M1) | Post 1080×1350, carousel 2–10 slides 1080×1350, story 1080×1920. From an idea the AI writes the slides; or start blank. Edit every word; 4 templates (navy, cream, gold, photo); background photo from the library or an AI image; logo, brand line (Instagram handle, phone, site). Download PNG (one slide or all). Caption + hashtags with a copy button. Autosaves. |
| **Reels** (M2) | 1–12 scenes (1.5–10 s, ≤ 90 s total), 1080×1920 MP4 (H.264/AAC, faststart). Each scene: template/photo background with a slow zoom, or a video clip (choose the start second); text slides/fades in on a panel; cross-fades; optional music with fade in/out. Rendered by ffmpeg on the server, one at a time. |
| **Library** | Images ≤ 8 MB, video clips ≤ 150 MB and ≤ 10 min, music ≤ 15 MB (validated with ffprobe). AI images (if configured). Served only through signed, expiring links. |

Publishing is manual for now: download, then post from the phone. (Instagram's in-app
music library can be used when posting — it is licensed for Instagram.)

## Setup (all optional — templates work without any of it)

Server settings (`.env`; restart after changing):

```
# Text: any OpenAI-compatible API with a free tier — pick one
AI_BASE_URL=https://generativelanguage.googleapis.com/v1beta/openai   # Google Gemini
# AI_BASE_URL=https://api.groq.com/openai/v1                          # Groq
AI_API_KEY=...      # created in the provider's console
AI_MODEL=...        # a model your free tier allows (see the provider's console)

# Images (optional): Cloudflare Workers AI, free daily allocation
CF_ACCOUNT_ID=...
CF_API_TOKEN=...    # token with the "Workers AI" permission only
```

System packages: `ffmpeg` (reels, clips, music) and `poppler-utils` (`pdftotext`, PDF
sources). The «الإعدادات» tab shows what is configured — never the keys.

**Free tiers change** and their limits differ per model and account; check the limits in
the provider's console. A limit reached shows "تم بلوغ الحد المجاني…" — wait or switch
provider by changing the three `AI_*` settings (no code change).

**Privacy:** only the content chosen as the source (lesson text, cards, the brief) is sent;
never student data. Free tiers may use inputs to improve the provider's models.

## Expected quality (honest)

- Ideas, captions, hashtags: good; review before posting (the prompt forbids inventing
  prices, dates or results, but a human check is still needed).
- Images: consistent, branded and correctly typeset — as good as the template. AI
  background images are decent for illustrations; they never contain text.
- Reels: clean "motion text" videos (similar to Canva templates), better with your own
  short clips. Not AI-generated video.
- **No voice-over yet**: as agreed, it is used only if it sounds good. Free Arabic
  text-to-speech that is both good and officially free could not be verified, so reels
  use on-screen text + optional music. Can be added later behind the same switch.

## Technical notes

- Tables: `mkt_projects`, `mkt_designs` (data JSON: slides, music, transition…),
  `mkt_assets`, `mkt_renders`, `mkt_settings` (brand).
- Files: `DATA_DIR/marketing/assets` (backed up by `npm run backup`),
  `DATA_DIR/marketing/renders` (not backed up — re-render from the design), `jobs/` (temp).
- Reel pipeline (`utils/reel.js`): the browser draws each scene as PNG layers (`bg`,
  transparent `text`) and uploads them; ffmpeg renders each scene (zoompan or trimmed
  clip + text overlay with fade/slide), joins them with `xfade`, adds music or a silent
  track. Jobs are queued in the DB and resume after a restart.
- Fonts: Tajawal (SIL OFL) vendored in `public/vendor/fonts/tajawal` so canvas exports use
  the brand font even without Google Fonts.
- Tests: `tests/marketing.test.js` — AI calls go to a local mock (`tests/mocks/ai.js`),
  which proves request/response handling, not the quality of real model output. The reel
  test renders a real MP4 with ffmpeg (skipped if ffmpeg is missing; CI installs it).

## Later (not built yet)

- **Automatic publishing to Instagram** (agreed for later): Instagram Graph API — needs an
  Instagram professional account linked to a Facebook Page and a Meta app; the server must
  expose the image/video at a public URL during publishing. The design data and stored
  renders already make this possible.
- M3: highlights from lesson videos with automatic subtitles (speech-to-text).
- Voice-over, if a good free Arabic voice is confirmed.
