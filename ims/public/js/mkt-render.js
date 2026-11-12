/* Design templates for the marketing section (public/js/mkt-render.js).
   Everything is drawn on a <canvas> in the browser — so Arabic text is shaped by the
   browser, with the institute's font (vendored Tajawal) and colours. The same code draws
   the PNGs that are downloaded (posts, carousels, stories) and the layers that the server
   turns into reels:  layer "full" = everything, "bg" = background only,
   "text" = transparent layer with the words, logo and brand line. */

const MKT_SIZES = { post: [1080, 1350], carousel: [1080, 1350], story: [1080, 1920], reel: [1080, 1920] };
const MKT_THEMES = {
  navy:  { label: "كحلي",  bg: ["#000B1F", "#16336A"], heading: "#FFFFFF", body: "#E9E2D2", accent: "#E4B652", ctaBg: "#C78F20", ctaFg: "#000B1F", panel: "rgba(0,11,31,0.78)", deco: "rgba(228,182,82,0.14)" },
  cream: { label: "فاتح",  bg: ["#F7F4EE", "#EDE3CC"], heading: "#0A2147", body: "#2C3850", accent: "#8A6212", ctaBg: "#0A2147", ctaFg: "#F7F4EE", panel: "rgba(247,244,238,0.88)", deco: "rgba(199,143,32,0.16)" },
  gold:  { label: "ذهبي",  bg: ["#EBC567", "#C78F20"], heading: "#000B1F", body: "#16213A", accent: "#000B1F", ctaBg: "#000B1F", ctaFg: "#E4B652", panel: "rgba(235,197,103,0.88)", deco: "rgba(0,11,31,0.10)" },
  photo: { label: "صورة",  bg: ["#000B1F", "#0A2147"], heading: "#FFFFFF", body: "#F1EDE4", accent: "#E4B652", ctaBg: "#C78F20", ctaFg: "#000B1F", panel: "rgba(0,11,31,0.72)", deco: "rgba(228,182,82,0.0)", overlay: true },
};
const MKT_FONT = "HewlerTajawal, Tajawal, 'Segoe UI', Tahoma, sans-serif";

let mktFontsReady = null;
function mktLoadFonts() {
  if (!mktFontsReady) {
    mktFontsReady = document.fonts ? Promise.all(["400", "500", "700", "800"].flatMap((w) => [
      document.fonts.load(`${w} 40px HewlerTajawal`, "معهد هولير"), document.fonts.load(`${w} 40px HewlerTajawal`, "Hewler 123"),
    ])).catch(() => {}) : Promise.resolve();
  }
  return mktFontsReady;
}

const mktImageCache = new Map();
function mktLoadImage(src) {
  if (!src) return Promise.resolve(null);
  if (mktImageCache.has(src)) return mktImageCache.get(src);
  const p = new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = "anonymous"; // keeps the canvas exportable
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
  mktImageCache.set(src, p);
  return p;
}

const mktIsArabic = (t) => /[؀-ۿ]/.test(t || "");

// Word-wraps text (honouring line breaks) to maxWidth with the current ctx.font.
function mktWrap(ctx, text, maxWidth) {
  const lines = [];
  for (const para of String(text || "").split("\n")) {
    const words = para.split(/\s+/).filter(Boolean);
    if (!words.length) { lines.push(""); continue; }
    let line = words[0];
    for (let i = 1; i < words.length; i++) {
      const test = line + " " + words[i];
      if (ctx.measureText(test).width <= maxWidth) line = test;
      else { lines.push(line); line = words[i]; }
    }
    // a single over-long word is shrunk by the caller's fit loop
    lines.push(line);
  }
  return lines;
}

// Largest font size (≤ max) at which text fits maxLines lines of maxWidth.
function mktFit(ctx, text, weight, max, min, maxWidth, maxLines) {
  let size = max;
  for (; size > min; size -= 3) {
    ctx.font = `${weight} ${size}px ${MKT_FONT}`;
    const lines = mktWrap(ctx, text, maxWidth);
    if (lines.length <= maxLines && lines.every((l) => ctx.measureText(l).width <= maxWidth)) return { size, lines };
  }
  ctx.font = `${weight} ${min}px ${MKT_FONT}`;
  return { size: min, lines: mktWrap(ctx, text, maxWidth).slice(0, maxLines) };
}

function mktRoundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}

function mktDrawCover(ctx, img, W, H) {
  const s = Math.max(W / img.width, H / img.height);
  const w = img.width * s; const h = img.height * s;
  ctx.drawImage(img, (W - w) / 2, (H - h) / 2, w, h);
}

function mktDrawBackground(ctx, W, H, theme, img) {
  const g = ctx.createLinearGradient(0, 0, W * 0.4, H);
  g.addColorStop(0, theme.bg[0]); g.addColorStop(1, theme.bg[1]);
  ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
  if (img) {
    mktDrawCover(ctx, img, W, H);
    // keep the words readable over any photo
    const o = ctx.createLinearGradient(0, 0, 0, H);
    if (theme.overlay) { o.addColorStop(0, "rgba(0,11,31,0.35)"); o.addColorStop(0.45, "rgba(0,11,31,0.45)"); o.addColorStop(1, "rgba(0,11,31,0.88)"); }
    else { o.addColorStop(0, hexA(theme.bg[0], 0.55)); o.addColorStop(1, hexA(theme.bg[1], 0.82)); }
    ctx.fillStyle = o; ctx.fillRect(0, 0, W, H);
  } else {
    // quiet decoration: two large rings in the accent colour
    ctx.strokeStyle = theme.deco; ctx.lineWidth = 46;
    ctx.beginPath(); ctx.arc(W * 0.02, H * 0.06, W * 0.36, 0, Math.PI * 2); ctx.stroke();
    ctx.lineWidth = 24; ctx.beginPath(); ctx.arc(W * 1.02, H * 0.9, W * 0.3, 0, Math.PI * 2); ctx.stroke();
  }
}
function hexA(hex, a) {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}

/* opts: { kind, template, slide, index, total, brand, image, logo, layer, showLogo, align } */
function mktDraw(canvas, opts) {
  const [W, H] = MKT_SIZES[opts.kind];
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext("2d");
  const theme = MKT_THEMES[opts.template] || MKT_THEMES.navy;
  const s = opts.slide || {};
  const layer = opts.layer || "full";
  const vertical = H > 1500;
  const M = Math.round(W * 0.08);
  ctx.clearRect(0, 0, W, H);
  if (layer !== "text") mktDrawBackground(ctx, W, H, theme, opts.image);
  if (layer === "bg") return canvas;

  // safe zones: Instagram covers the top and bottom of reels/stories with its own UI
  const top = vertical ? 250 : M;
  const bottom = vertical ? H - 330 : H - M;
  const brand = opts.brand || {};

  // header: logo + institute name
  if (opts.showLogo !== false) {
    const size = vertical ? 120 : 112;
    const x = W - M - size; const y = top;
    if (opts.logo) {
      ctx.save(); ctx.beginPath(); ctx.arc(x + size / 2, y + size / 2, size / 2, 0, Math.PI * 2); ctx.closePath(); ctx.clip();
      ctx.drawImage(opts.logo, x, y, size, size); ctx.restore();
    }
    ctx.direction = "rtl"; ctx.textAlign = "right"; ctx.textBaseline = "middle";
    ctx.fillStyle = theme.accent; ctx.font = `800 40px ${MKT_FONT}`;
    if (layer === "text") { ctx.shadowColor = "rgba(0,0,0,0.65)"; ctx.shadowBlur = 12; }
    ctx.fillText(brand.name || "معهد هولير", x - 22, y + size / 2);
    ctx.shadowColor = "transparent"; ctx.shadowBlur = 0;
  }
  // carousel page number
  if (opts.total > 1 && opts.kind === "carousel") {
    ctx.direction = "ltr"; ctx.textAlign = "center"; ctx.textBaseline = "middle";
    ctx.font = `700 30px ${MKT_FONT}`;
    const label = `${opts.index + 1}/${opts.total}`;
    const w = ctx.measureText(label).width + 40;
    ctx.fillStyle = hexA(theme.heading === "#FFFFFF" ? "#FFFFFF" : "#000B1F", 0.14);
    mktRoundRect(ctx, M, top + 28, w, 56, 28); ctx.fill();
    ctx.fillStyle = theme.heading; ctx.fillText(label, M + w / 2, top + 57);
  }

  // content block
  const maxW = W - 2 * M - (layer === "text" ? 60 : 0);
  const heading = s.heading || ""; const body = s.body || ""; const cta = s.cta || "";
  const big = vertical ? 104 : 96;
  const hf = heading ? mktFit(ctx, heading, 800, body ? big : big + 16, 44, maxW, body ? 4 : 6) : null;
  const bf = body ? mktFit(ctx, body, 500, vertical ? 58 : 52, 30, maxW, heading ? 8 : 11) : null;
  const hLine = hf ? hf.size * 1.32 : 0; const bLine = bf ? bf.size * 1.55 : 0;
  const gap = hf && bf ? 42 : 0; const ctaH = cta ? 96 : 0; const ctaGap = cta ? 54 : 0;
  const blockH = (hf ? hf.lines.length * hLine : 0) + gap + (bf ? bf.lines.length * bLine : 0) + ctaGap + ctaH;
  const areaTop = top + (opts.showLogo !== false ? 170 : 40); const areaBottom = bottom - 90;
  let y = Math.max(areaTop, areaTop + (areaBottom - areaTop - blockH) / 2);

  const align = opts.align === "center" ? "center" : "start";
  const textSample = heading + " " + body;
  const rtl = mktIsArabic(textSample) || !/[A-Za-z]/.test(textSample);
  const x = align === "center" ? W / 2 : rtl ? W - M - (layer === "text" ? 30 : 0) : M + (layer === "text" ? 30 : 0);

  // reels: a panel behind the words so they stay readable over any video
  if (layer === "text" && (hf || bf)) {
    ctx.fillStyle = theme.panel;
    mktRoundRect(ctx, M - 10, y - 40, W - 2 * M + 20, blockH + 80, 36); ctx.fill();
  }

  ctx.direction = rtl ? "rtl" : "ltr";
  ctx.textAlign = align === "center" ? "center" : (rtl ? "right" : "left");
  ctx.textBaseline = "top";
  if (hf) {
    ctx.font = `800 ${hf.size}px ${MKT_FONT}`; ctx.fillStyle = theme.heading;
    for (const l of hf.lines) { ctx.fillText(l, x, y); y += hLine; }
    // accent bar under the heading
    if (bf) {
      ctx.fillStyle = theme.accent;
      const bw = 120; const bx = align === "center" ? W / 2 - bw / 2 : rtl ? x - bw : x;
      ctx.fillRect(bx, y + gap / 2 - 10, bw, 8);
    }
    y += gap;
  }
  if (bf) {
    ctx.font = `500 ${bf.size}px ${MKT_FONT}`; ctx.fillStyle = theme.body;
    for (const l of bf.lines) { ctx.fillText(l, x, y); y += bLine; }
  }
  if (cta) {
    y += ctaGap;
    ctx.font = `800 44px ${MKT_FONT}`;
    ctx.direction = mktIsArabic(cta) || !/[A-Za-z]/.test(cta) ? "rtl" : "ltr";
    const w = Math.min(maxW, ctx.measureText(cta).width + 110);
    const cx = align === "center" ? W / 2 - w / 2 : rtl ? x - w : x;
    ctx.fillStyle = theme.ctaBg; mktRoundRect(ctx, cx, y, w, ctaH, ctaH / 2); ctx.fill();
    ctx.fillStyle = theme.ctaFg; ctx.textAlign = "center"; ctx.textBaseline = "middle";
    ctx.fillText(cta, cx + w / 2, y + ctaH / 2 + 2);
  }

  // cover of a carousel: swipe hint
  if (opts.kind === "carousel" && opts.index === 0 && opts.total > 1) {
    ctx.direction = "rtl"; ctx.textAlign = "left"; ctx.textBaseline = "middle";
    ctx.font = `700 34px ${MKT_FONT}`; ctx.fillStyle = theme.accent;
    ctx.fillText("اسحب ←", M, bottom - 40);
  }
  // brand line
  const line = [brand.handle, brand.phone, brand.site].filter(Boolean).join("   •   ");
  if (line) {
    ctx.direction = "ltr"; ctx.textAlign = "center"; ctx.textBaseline = "middle";
    ctx.font = `600 30px ${MKT_FONT}`;
    if (layer === "text") {
      // over a video the brand line sits on its own small pill
      const w = ctx.measureText(line).width + 50;
      ctx.fillStyle = theme.panel; mktRoundRect(ctx, W / 2 - w / 2, bottom + 20 - 30, w, 60, 30); ctx.fill();
      ctx.fillStyle = theme.heading;
    } else ctx.fillStyle = hexA(theme.heading === "#FFFFFF" ? "#FFFFFF" : "#000B1F", 0.72);
    ctx.fillText(line, W / 2, bottom + (vertical ? 20 : -6));
  }
  return canvas;
}

function mktCanvasBlob(canvas) {
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("تعذّر تصدير الصورة"))), "image/png"));
}
