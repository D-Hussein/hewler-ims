# Roadmap

Goal (from the owner): turn the system into an official institute platform that also
supports **online lessons**. Nothing below is committed yet — it is a starting point to
be planned and agreed with the owner, one phase at a time.

## Decisions to make before building online lessons
- Live lessons: integrate an external video service (e.g. Jitsi, Google Meet, Zoom, BigBlueButton) vs self-hosting.
- Recorded lessons & materials: where files live (object storage, not the SQLite DB), size limits, access control per class.
- Database: stay on SQLite or move to PostgreSQL for concurrency and scale.
- Frontend: split `public/js/app.js` into modules first?
- Hosting, HTTPS, backups, and costs at the expected number of students.

## Candidate phases (to be refined)
1. Foundations: frontend modularisation, migration approach, CI green, deployment guide.
2. Online classroom: per-class live-session links/scheduling, attendance from online sessions.
3. Learning content: materials, recorded lessons, assignments & submissions, grading.
4. Communication: announcements, notifications (WhatsApp/SMS/email), parent access.
5. Online payments and receipts (if needed).

## Small backlog
- Per-course option to exempt a student from their general discount.
- Set `APP_TIMEZONE=Asia/Damascus` in production.
- Bundle the QR library locally (works offline).
