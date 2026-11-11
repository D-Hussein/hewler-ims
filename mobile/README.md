# Hewlêr — Android app

A [Capacitor](https://capacitorjs.com) shell around the same web app the server serves
(`../ims/public`). It adds:

- **Local reminders** (`@capacitor/local-notifications`): a daily "time to review" at the
  time the student picks in «المذاكرة → الإعدادات», and for every open assignment with a
  due date, one the evening before (17:00) and one the morning of the due day (09:00).
  They are scheduled on the phone, so they fire without a connection; tapping one opens
  the matching page. They are rebuilt when the study page opens or the app returns to
  the foreground, and cancelled on logout.
- **Offline flashcards**, exactly as in the web app (`ims/public/js/offline.js`).
- The app opens on the login form. If it was built without a server address, it asks for
  it once on first launch (stored on the phone; changeable from the login screen).

Nothing here is a server: all data stays on the institute's server.

## Server settings the app needs

The app's pages are bundled in the APK and run on the origin `https://localhost`, so the
server must allow it:

```
CORS_ORIGINS=https://localhost
```

The server must be reachable over **https** (http is accepted only for local test
addresses such as `192.168.x.x`).

## Getting the APK (GitHub Actions — recommended)

`.github/workflows/android.yml` builds a debug-signed APK on every push that changes
`mobile/` or `ims/public/`, and on demand:

1. GitHub → **Actions** → **android-apk** → **Run workflow** (optionally enter the server
   address, e.g. `https://ims.example.org`; leave empty to have the app ask for it).
   Or set the repository variable `HEWLER_API_ORIGIN` once.
2. When the run finishes, download the artifact **hewler-android-apk** (a zip with
   `hewler-<n>.apk`).
3. On the phone: open the APK and allow "install from this source". Android 8+.

The version code is the run number, so each new APK installs over the previous one.

## Building locally

Requirements: Node 22+, JDK 21, Android SDK (Android Studio).

```bash
cd mobile
npm ci
HEWLER_API_ORIGIN=https://ims.example.org npm run build:web   # or no variable: ask on first launch
npx cap add android                                           # once; creates android/ (git-ignored)
npm run android:setup                                         # icons, version, RTL
npx cap sync android
cd android && ./gradlew assembleDebug                         # → app/build/outputs/apk/debug/app-debug.apk
```

For an emulator talking to a server on your computer:
`HEWLER_API_ORIGIN=http://10.0.2.2:4000 node scripts/build-web.js --allow-http`
(Android also blocks clear-text http by default; use https for anything real.)

## Publishing on Google Play (not done yet)

Needs a release keystore (never commit it — store it as a GitHub secret), a signed
`assembleRelease`/`bundleRelease` step, and a privacy policy page. The package id is
`org.hewler.ims` (`capacitor.config.json`); change it before the first Play upload if the
institute prefers another one — it cannot change afterwards.

## Files

- `capacitor.config.json` — app id/name, https scheme, notification icon/colour
- `scripts/build-web.js` — copies `ims/public` → `www/`, writes `www/js/config.js`
  (server address), drops the website's service worker
- `scripts/android-setup.js` — copies the icons, sets version numbers and `supportsRtl`
- `resources/android/res/` — launcher, adaptive and notification icons, pre-rendered from
  `ims/public/images` (re-render them if the logo changes)
- `www/`, `android/`, `node_modules/` are generated and git-ignored
