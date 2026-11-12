// Thin wrappers around the ffmpeg / ffprobe binaries (system packages, not npm).
// Paths can be overridden with FFMPEG_PATH / FFPROBE_PATH. Arguments are always passed
// as an array (never through a shell).
const { execFile, spawn } = require("child_process");

const FFMPEG = process.env.FFMPEG_PATH || "ffmpeg";
const FFPROBE = process.env.FFPROBE_PATH || "ffprobe";

let available = null;
function isAvailable() {
  if (available !== null) return Promise.resolve(available);
  return new Promise((resolve) => {
    execFile(FFMPEG, ["-version"], { timeout: 10000 }, (e) => {
      if (e) { available = false; return resolve(false); }
      execFile(FFPROBE, ["-version"], { timeout: 10000 }, (e2) => { available = !e2; resolve(available); });
    });
  });
}

// ffprobe → { duration, width, height, hasVideo, hasAudio, format } or null if unreadable.
function probe(file) {
  return new Promise((resolve) => {
    execFile(FFPROBE, ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", file], { timeout: 30000, maxBuffer: 4 * 1024 * 1024 }, (e, stdout) => {
      if (e) return resolve(null);
      try {
        const j = JSON.parse(stdout);
        const streams = j.streams || [];
        // A cover picture inside an MP3 is reported as a video stream: not a real video.
        const video = streams.find((s) => s.codec_type === "video" && !(s.disposition && s.disposition.attached_pic));
        const audio = streams.find((s) => s.codec_type === "audio");
        resolve({
          duration: Number(j.format && j.format.duration) || Number(video && video.duration) || 0,
          width: video ? video.width : null, height: video ? video.height : null,
          hasVideo: !!video, hasAudio: !!audio, format: (j.format && j.format.format_name) || "",
        });
      } catch (x) { resolve(null); }
    });
  });
}

// Runs ffmpeg; rejects with the tail of stderr on failure or timeout.
function run(args, { timeoutMs = 10 * 60000 } = {}) {
  return new Promise((resolve, reject) => {
    const p = spawn(FFMPEG, ["-hide_banner", "-loglevel", "error", "-y", ...args], { stdio: ["ignore", "ignore", "pipe"] });
    let err = "";
    p.stderr.on("data", (d) => { err = (err + d).slice(-4000); });
    const t = setTimeout(() => { p.kill("SIGKILL"); }, timeoutMs);
    p.on("error", (e) => { clearTimeout(t); reject(e); });
    p.on("close", (code, signal) => {
      clearTimeout(t);
      if (code === 0) resolve();
      else reject(new Error(signal ? `ffmpeg stopped (${signal})` : `ffmpeg failed: ${err.trim().split("\n").slice(-3).join(" | ")}`));
    });
  });
}

module.exports = { isAvailable, probe, run, FFMPEG, FFPROBE };
