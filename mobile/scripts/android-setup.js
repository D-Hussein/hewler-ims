// Runs after `npx cap add android`: app icons, the notification icon, version numbers
// and RTL support. Uses ImageMagick (`convert`), present on GitHub's ubuntu runners.
//
//   APP_VERSION_CODE=12 APP_VERSION_NAME=1.2.0 node scripts/android-setup.js
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");

const android = path.join(__dirname, "..", "android");
const res = path.join(android, "app", "src", "main", "res");
const images = path.join(__dirname, "..", "..", "ims", "public", "images");
if (!fs.existsSync(res)) { console.error("Run `npx cap add android` first."); process.exit(1); }

const convert = (...args) => execFileSync("convert", args, { stdio: "inherit" });

// Launcher icons (legacy + round) at every density, from the 512 px icon.
const sizes = { mdpi: 48, hdpi: 72, xhdpi: 96, xxhdpi: 144, xxxhdpi: 192 };
for (const [d, px] of Object.entries(sizes)) {
  const dir = path.join(res, `mipmap-${d}`);
  fs.mkdirSync(dir, { recursive: true });
  for (const name of ["ic_launcher.png", "ic_launcher_round.png"]) convert(path.join(images, "icon-512.png"), "-resize", `${px}x${px}`, path.join(dir, name));
  // adaptive icon foreground: the logo inside the safe zone
  const fg = Math.round(px * 108 / 48);
  convert(path.join(images, "icon-maskable-512.png"), "-resize", `${fg}x${fg}`, path.join(dir, "ic_launcher_foreground.png"));
}
// Adaptive icon background = the logo's navy.
const values = path.join(res, "values");
fs.mkdirSync(values, { recursive: true });
fs.writeFileSync(path.join(values, "ic_launcher_background.xml"), '<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <color name="ic_launcher_background">#010C20</color>\n</resources>\n');

// Status-bar notification icon: white silhouette on transparent.
for (const [d, px] of Object.entries({ mdpi: 24, hdpi: 36, xhdpi: 48, xxhdpi: 72, xxxhdpi: 96 })) {
  const dir = path.join(res, `drawable-${d}`);
  fs.mkdirSync(dir, { recursive: true });
  convert(path.join(images, "logo.png"), "-resize", `${px}x${px}`, "-alpha", "extract", "-background", "white", "-alpha", "shape", path.join(dir, "ic_stat_hewler.png"));
}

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
