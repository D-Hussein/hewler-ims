// Runs after `npx cap add android`: app icons, the notification icon, version numbers
// and RTL support. The icons are pre-rendered in resources/android/res (from
// ims/public/images) so the build needs no image tools.
//
//   APP_VERSION_CODE=12 APP_VERSION_NAME=1.2.0 node scripts/android-setup.js
const fs = require("fs");
const path = require("path");

const android = path.join(__dirname, "..", "android");
const res = path.join(android, "app", "src", "main", "res");
if (!fs.existsSync(res)) { console.error("Run `npx cap add android` first."); process.exit(1); }

// Launcher icons (legacy, round, adaptive foreground) and the status-bar icon.
fs.cpSync(path.join(__dirname, "..", "resources", "android", "res"), res, { recursive: true });
// Adaptive icon background = the logo's navy.
const values = path.join(res, "values");
fs.mkdirSync(values, { recursive: true });
fs.writeFileSync(path.join(values, "ic_launcher_background.xml"), '<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <color name="ic_launcher_background">#010C20</color>\n</resources>\n');

// Version numbers.
const gradle = path.join(android, "app", "build.gradle");
let g = fs.readFileSync(gradle, "utf8");
const code = parseInt(process.env.APP_VERSION_CODE || "1", 10);
const name = process.env.APP_VERSION_NAME || "1.0.0";
g = g.replace(/versionCode \d+/, `versionCode ${code}`).replace(/versionName "[^"]*"/, `versionName "${name}"`);
fs.writeFileSync(gradle, g);

// Right-to-left layout support for the Arabic UI.
const manifest = path.join(android, "app", "src", "main", "AndroidManifest.xml");
let m = fs.readFileSync(manifest, "utf8");
if (!m.includes("android:supportsRtl")) m = m.replace("<application", '<application\n        android:supportsRtl="true"');
fs.writeFileSync(manifest, m);

console.log(`android/ ready (versionCode ${code}, versionName ${name})`);
