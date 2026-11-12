// Reels (M2): vertical 1080×1920 MP4 videos rendered with ffmpeg.
//
// The browser draws each scene with the design template (public/js/mkt-render.js) as
// PNG layers — "bg" (the background, unless the scene uses a video clip) and "text"
// (transparent: the words, the logo, the brand line). Arabic is therefore shaped by the
// browser, never by ffmpeg. The server then:
//   1. renders each scene to a short clip: background (image with a slow zoom, or a
//      trimmed video clip) + the text layer fading/sliding in;
//   2. joins the clips with cross-fades and adds the music (or a silent track);
//   3. writes an H.264/AAC MP4 with faststart, ready for Instagram.
// One render runs at a time; jobs survive a restart (status in mkt_renders).

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { db } = require("../db/db");
const { nowInstant } = require("./clock");
const ff = require("./ffmpeg");
const files = require("./mktFiles");

const W = 1080; const H = 1920; const FPS = 30; const XFADE = 0.4;

function jobDir(id) { return path.join(files.DIRS.jobs, `job-${Number(id)}`); }
const layerName = (i, layer) => `scene-${i}-${layer}.png`;

// The render spec frozen from the design when the job is created.
function specFromDesign(design) {
  const data = JSON.parse(design.data_json);
  const scenes = data.slides.map((s) => {
    let video = null;
    if (s.bg && s.bg.type === "asset") {
      const a = db.prepare("SELECT * FROM mkt_assets WHERE id = ? AND archived_at IS NULL").get(s.bg.assetId);
      if (a && a.kind === "video") video = { assetId: a.id, start: Math.min(Math.max(0, s.bg.start || 0), Math.max(0, (a.duration_sec || 0) - 0.5)) };
    }
    return { duration: s.duration, motion: s.motion, textAnim: s.textAnim, video };
  });
  let music = null;
  if (data.music) {
    const a = db.prepare("SELECT * FROM mkt_assets WHERE id = ? AND kind = 'audio' AND archived_at IS NULL").get(data.music.assetId);
    if (a) music = { assetId: a.id, volume: data.music.volume };
  }
  return { scenes, transition: data.transition, music };
}

// Layers the browser must upload before the job can start.
function requiredLayers(spec) {
  const out = [];
  spec.scenes.forEach((s, i) => { if (!s.video) out.push({ scene: i, layer: "bg" }); out.push({ scene: i, layer: "text" }); });
  return out;
}
function missingLayers(id, spec) {
  return requiredLayers(spec).filter((l) => !fs.existsSync(path.join(jobDir(id), layerName(l.scene, l.layer))));
}

function totalDuration(spec) {
  const sum = spec.scenes.reduce((a, s) => a + s.duration, 0);
  return spec.transition === "fade" && spec.scenes.length > 1 ? sum - XFADE * (spec.scenes.length - 1) : sum;
}

const f3 = (n) => Number(n).toFixed(3);

async function renderScene(dir, i, s) {
  const d = s.duration; const frames = Math.round(d * FPS);
  const args = [];
  let bgChain;
  if (s.video) {
    const a = db.prepare("SELECT * FROM mkt_assets WHERE id = ?").get(s.video.assetId);
    const p = a && files.assetPath(a);
    if (!p || !fs.existsSync(p)) throw new Error(`video clip of scene ${i + 1} is missing`);
    args.push("-stream_loop", "-1", "-ss", f3(s.video.start || 0), "-i", p);
    bgChain = `[0:v]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},fps=${FPS},setsar=1,trim=duration=${f3(d)},setpts=PTS-STARTPTS[bg]`;
  } else if (s.motion === "none") {
    args.push("-loop", "1", "-framerate", String(FPS), "-t", f3(d), "-i", path.join(dir, layerName(i, "bg")));
    bgChain = `[0:v]scale=${W}:${H},setsar=1,format=yuv420p[bg]`;
  } else {
    // A slow Ken Burns zoom (upscaled first so the motion is smooth).
    const z = s.motion === "zoom-out" ? `1.10-0.10*on/${frames}` : `1+0.10*on/${frames}`;
    args.push("-i", path.join(dir, layerName(i, "bg")));
    bgChain = `[0:v]scale=${W * 2}:${H * 2},zoompan=z='${z}':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${frames}:s=${W}x${H}:fps=${FPS},setsar=1[bg]`;
  }
  args.push("-loop", "1", "-framerate", String(FPS), "-t", f3(d), "-i", path.join(dir, layerName(i, "text")));
  const fade = s.textAnim === "none" ? "" : ",fade=t=in:st=0.15:d=0.5:alpha=1";
  const y = s.textAnim === "slide" ? "'if(lt(t,0.7),90*(1-t/0.7),0)'" : "0";
  const filter = `${bgChain};[1:v]format=rgba${fade}[tx];[bg][tx]overlay=x=0:y=${y}:shortest=1,format=yuv420p[v]`;
  const out = path.join(dir, `seg-${i}.mp4`);
  await ff.run([...args, "-filter_complex", filter, "-map", "[v]", "-t", f3(d), "-r", String(FPS), "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p", "-an", out], { timeoutMs: 5 * 60000 });
  return out;
}

async function renderJob(row) {
  const spec = JSON.parse(row.spec_json);
  const dir = jobDir(row.id);
  const segs = [];
  for (let i = 0; i < spec.scenes.length; i++) segs.push(await renderScene(dir, i, spec.scenes[i]));
  const total = totalDuration(spec);
  const args = [];
  segs.forEach((s) => args.push("-i", s));
  let vchain;
  if (segs.length === 1) vchain = "[0:v]null[v]";
  else if (spec.transition === "fade") {
    let prev = "[0:v]"; let offset = 0; const parts = [];
    for (let i = 1; i < segs.length; i++) {
      offset += spec.scenes[i - 1].duration - XFADE;
      const label = i === segs.length - 1 ? "[v]" : `[x${i}]`;
      parts.push(`${prev}[${i}:v]xfade=transition=fade:duration=${XFADE}:offset=${f3(offset)}${label}`);
      prev = label;
    }
    vchain = parts.join(";");
  } else {
    vchain = segs.map((_, i) => `[${i}:v]`).join("") + `concat=n=${segs.length}:v=1:a=0[v]`;
  }
  const ai = segs.length;
  let achain;
  if (spec.music) {
    const a = db.prepare("SELECT * FROM mkt_assets WHERE id = ?").get(spec.music.assetId);
    const p = a && files.assetPath(a);
    if (!p || !fs.existsSync(p)) throw new Error("music file is missing");
    args.push("-stream_loop", "-1", "-i", p);
    const outFade = Math.max(0, total - 1.5);
    achain = `[${ai}:a]atrim=0:${f3(total)},asetpts=PTS-STARTPTS,volume=${spec.music.volume},afade=t=in:st=0:d=0.5,afade=t=out:st=${f3(outFade)}:d=1.5,aformat=sample_rates=44100:channel_layouts=stereo[a]`;
  } else {
    args.push("-f", "lavfi", "-t", f3(total), "-i", "anullsrc=r=44100:cl=stereo");
    achain = `[${ai}:a]anull[a]`;
  }
  files.ensureDirs();
  const storedName = crypto.randomBytes(16).toString("hex") + ".mp4";
  const out = path.join(files.DIRS.renders, storedName);
  await ff.run([...args, "-filter_complex", `${vchain};${achain}`, "-map", "[v]", "-map", "[a]", "-t", f3(total),
    "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p", "-r", String(FPS),
    "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart", out], { timeoutMs: 10 * 60000 });
  const meta = await ff.probe(out);
  return { storedName, size: fs.statSync(out).size, duration: meta ? meta.duration : total };
}

// ---------- queue ----------
let busy = false;
async function work() {
  if (busy) return;
  busy = true;
  try {
    for (;;) {
      // 'running' too: a job interrupted by a restart is simply rendered again.
      const row = db.prepare("SELECT * FROM mkt_renders WHERE status IN ('queued','running') ORDER BY id LIMIT 1").get();
      if (!row) break;
      db.prepare("UPDATE mkt_renders SET status = 'running', started_at = ? WHERE id = ?").run(nowInstant(), row.id);
      try {
        if (!(await ff.isAvailable())) throw new Error("ffmpeg is not installed on the server");
        const r = await renderJob(row);
        db.prepare("UPDATE mkt_renders SET status = 'done', stored_name = ?, size_bytes = ?, duration_sec = ?, finished_at = ?, error = NULL WHERE id = ?")
          .run(r.storedName, r.size, r.duration, nowInstant(), row.id);
        fs.rm(jobDir(row.id), { recursive: true, force: true }, () => {});
      } catch (e) {
        console.error(`[reel] render ${row.id} failed:`, e.message);
        db.prepare("UPDATE mkt_renders SET status = 'failed', error = ?, finished_at = ? WHERE id = ?").run(String(e.message).slice(0, 500), nowInstant(), row.id);
      }
    }
  } finally { busy = false; }
}
function kick() { setImmediate(() => work().catch((e) => console.error("[reel] queue:", e.message))); }

module.exports = { specFromDesign, requiredLayers, missingLayers, jobDir, layerName, totalDuration, kick, W, H };
