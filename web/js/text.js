/* Quickcli.ps - draws text, captions and shapes into a canvas, which the compositor then uses as a
 * layer like any picture (so effects, keyframes and transitions work on them too).
 * Sizes are in project pixels; k is the output scale (output width / project width). */
import { clamp, ease, rgb } from "./util.js";
import { fontStack } from "./fonts.js";

const RTL = /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/;
const CJK = /[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff\uac00-\ud7af]/;
const rgba = (hex, a = 1) => { const [r, g, b] = rgb(hex); return `rgba(${Math.round(r * 255)},${Math.round(g * 255)},${Math.round(b * 255)},${a})`; };
const canvases = new Map();          // clip id -> {canvas, key}
const mk = (w, h) => (typeof OffscreenCanvas !== "undefined" ? new OffscreenCanvas(w, h) : Object.assign(document.createElement("canvas"), { width: w, height: h }));

function fontOf(c, k) {
  return `${c.italic ? "italic " : ""}${c.weight || 400} ${Math.max(1, c.size * k)}px ${fontStack(c.font)}`;
}

/** Words of a text with their line and x position (layout done once for all its frames). */
function layout(ctx, c, text, maxW, k) {
  ctx.font = fontOf(c, k);
  if ("letterSpacing" in ctx) ctx.letterSpacing = `${(c.letterSpacing || 0) * k}px`;
  const space = ctx.measureText(" ").width;
  const lines = [];
  for (const para of text.split("\n")) {
    // CJK text has no spaces: every character may start a new line
    const tokens = CJK.test(para) && !/\s/.test(para.trim()) ? [...para] : para.split(/\s+/).filter(Boolean);
    const glue = CJK.test(para) && !/\s/.test(para.trim()) ? 0 : space;
    let line = { words: [], w: 0 };
    for (const tok of tokens.length ? tokens : [""]) {
      const w = ctx.measureText(tok).width;
      const add = line.words.length ? glue + w : w;
      if (maxW > 0 && line.words.length && line.w + add > maxW) { lines.push(line); line = { words: [], w: 0 }; }
      line.words.push({ text: tok, w, x: line.words.length ? line.w + glue : 0 });
      line.w += line.words.length > 1 ? glue + w : w;
    }
    lines.push(line);
  }
  return lines;
}

/** Word timings: the cue's own (from a transcript), else spread over the time by their length. */
function wordTimes(words, s, e) {
  const total = words.reduce((a, w) => a + Math.max(1, w.length), 0) || 1;
  let at = s;
  return words.map((w) => { const d = ((e - s) * Math.max(1, w.length)) / total; const r = { s: at, e: at + d }; at += d; return r; });
}

/** The text to show and its animation state at rel seconds. null = nothing to draw. */
function content(c, rel) {
  if (c.type === "captions") {
    const q = (c.cues || []).find((x) => rel >= x.s && rel < x.e);
    if (!q) return null;
    const words = q.text.split(/\s+/).filter(Boolean);
    const times = q.words && q.words.length === words.length ? q.words : wordTimes(words, q.s, q.e);
    return { text: q.text, times, rel, cue: q };
  }
  const words = String(c.text || "").split(/\s+/).filter(Boolean);
  const span = Math.max(0.3, Math.min(c.duration * 0.8, words.length * 0.35));
  return { text: String(c.text || ""), times: wordTimes(words, 0, span), rel };
}

function roundRect(ctx, x, y, w, h, r) {
  r = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}

/** Draw a text or captions clip at rel seconds. Returns {canvas, w, h} in output pixels, or null. */
export function drawText(c, rel, k, frameW) {
  const ct = content(c, rel);
  if (!ct || !ct.text.trim()) return null;
  const text = c.uppercase ? ct.text.toUpperCase() : ct.text;
  const anim = c.textAnim || "none";
  const size = c.size * k;
  const lh = size * (c.lineHeight || 1.15);
  const maxW = c.boxWidth > 0 ? c.boxWidth * frameW * k : 0;
  const scratch = mk(4, 4).getContext("2d");
  const lines = layout(scratch, c, text, maxW, k);
  const pad = c.bg && c.bg.opacity > 0 ? c.bg.padding * size : 0;
  const strokeW = c.stroke && c.stroke.width > 0 ? c.stroke.width * k : 0;
  const sh = c.shadow && (c.shadow.blur > 0 || c.shadow.x || c.shadow.y) && c.shadow.opacity > 0 ? c.shadow : null;
  const shM = sh ? (sh.blur + Math.max(Math.abs(sh.x), Math.abs(sh.y))) * k : 0;
  const pop = anim === "pop-words" || anim === "highlight-box" ? size * 0.25 : 0;
  const margin = Math.ceil(strokeW + shM + pop + 4);
  const textW = Math.max(1, ...lines.map((l) => l.w));
  const blockW = textW + pad * 2, blockH = lines.length * lh + pad * 2;
  const W = Math.ceil(blockW + margin * 2), H = Math.ceil(blockH + margin * 2);

  // word index -> its time window (whole text) for word animations
  const all = lines.flatMap((l) => l.words);
  const rtl = RTL.test(text);
  const key = JSON.stringify([c.text, c.cues && ct.cue && ct.cue.s, c.font, c.weight, c.italic, c.size, c.color, c.align, c.lineHeight, c.letterSpacing, c.uppercase, c.boxWidth, c.stroke, c.shadow, c.bg, anim, c.highlight, k, frameW,
    anim === "none" ? 0 : Math.round(rel * 60)]);
  let entry = canvases.get(c.id);
  if (entry && entry.key === key) return entry.out;
  const canvas = entry && entry.canvas.width === W && entry.canvas.height === H ? entry.canvas : mk(W, H);
  const ctx = canvas.getContext("2d");
  ctx.clearRect(0, 0, W, H);
  ctx.font = fontOf(c, k);
  if ("letterSpacing" in ctx) ctx.letterSpacing = `${(c.letterSpacing || 0) * k}px`;
  ctx.textBaseline = "alphabetic";
  ctx.direction = rtl ? "rtl" : "ltr";
  ctx.textAlign = "left";
  const asc = size * 0.8;
  if (pad || (c.bg && c.bg.opacity > 0)) {
    ctx.fillStyle = rgba(c.bg.color, c.bg.opacity);
    roundRect(ctx, margin, margin, blockW, blockH, c.bg.radius * size);
    ctx.fill();
  }
  // where each word goes
  let idx = 0;
  const placed = [];
  lines.forEach((l, li) => {
    const free = textW - l.w;
    const off = c.align === "left" ? (rtl ? free : 0) : c.align === "right" ? (rtl ? 0 : free) : free / 2;
    for (const w of l.words) {
      // right-to-left: words run from the right edge of the line
      const x = rtl ? margin + pad + off + (l.w - w.x - w.w) : margin + pad + off + w.x;
      placed.push({ ...w, x, y: margin + pad + li * lh + (lh - size) / 2 + asc, i: idx++ });
    }
  });
  // typewriter: how many characters are shown
  let chars = Infinity;
  if (anim === "typewriter") {
    const total = all.reduce((a, w) => a + w.text.length, 0);
    const span = Math.max(0.3, Math.min(c.duration * 0.7, total / 16));
    chars = Math.floor((ct.rel - (ct.cue ? ct.cue.s : 0)) / span * total);
  }
  let shown = 0;
  for (const w of placed) {
    const tm = ct.times[w.i] || { s: 0, e: 0 };
    let alpha = 1, scale = 1, dy = 0, color = c.color, box = null, txt = w.text;
    if (anim === "typewriter") {
      if (shown >= chars) break;
      if (shown + txt.length > chars) txt = [...txt].slice(0, chars - shown).join("");
      shown += w.text.length;
    } else if (anim === "words" || anim === "pop-words") {
      const p = clamp((ct.rel - tm.s) / 0.25, 0, 1);
      alpha = p;
      if (anim === "words") dy = (1 - ease("out", p)) * size * 0.35;
      else scale = 0.5 + 0.5 * ease("back", p);
      if (p <= 0) continue;
    } else if (anim === "karaoke") {
      if (ct.rel >= tm.s && ct.rel < tm.e) color = c.highlight;
    } else if (anim === "highlight-box") {
      if (ct.rel >= tm.s && ct.rel < tm.e) { box = c.highlight; scale = 1.08; }
    }
    ctx.save();
    ctx.globalAlpha = alpha;
    const yy = w.y + dy;
    if (scale !== 1) { const cx = w.x + w.w / 2, cy = yy - asc / 2; ctx.translate(cx, cy); ctx.scale(scale, scale); ctx.translate(-cx, -cy); }
    if (box) {
      ctx.fillStyle = box;
      roundRect(ctx, w.x - size * 0.12, yy - asc - size * 0.08, w.w + size * 0.24, size * 1.12, size * 0.18);
      ctx.fill();
    }
    if (sh) {
      ctx.shadowColor = rgba(sh.color, sh.opacity);
      ctx.shadowBlur = sh.blur * k; ctx.shadowOffsetX = sh.x * k; ctx.shadowOffsetY = sh.y * k;
    }
    if (strokeW) {
      ctx.lineJoin = "round"; ctx.miterLimit = 2;
      ctx.strokeStyle = c.stroke.color; ctx.lineWidth = strokeW * 2;
      ctx.strokeText(txt, w.x, yy);
      ctx.shadowColor = "transparent";
    }
    ctx.fillStyle = color;
    ctx.fillText(txt, w.x, yy);
    ctx.restore();
  }
  const out = { canvas, w: W, h: H, version: key };
  canvases.set(c.id, { canvas, key, out });
  return out;
}

/** Draw a shape clip (rectangle, ellipse, triangle, star, arrow), with a gradient when fill2 is set. */
export function drawShape(c, k, frameW, frameH) {
  const w = Math.max(1, c.w * frameW * k), h = Math.max(1, c.h * frameH * k);
  const sw = (c.strokeWidth || 0) * k;
  const W = Math.ceil(w + sw * 2 + 2), H = Math.ceil(h + sw * 2 + 2);
  const key = JSON.stringify([c.shape, c.w, c.h, c.fill, c.fill2, c.angle, c.strokeColor, c.strokeWidth, c.corner, k, frameW, frameH]);
  let entry = canvases.get(c.id);
  if (entry && entry.key === key) return entry.out;
  const canvas = entry && entry.canvas.width === W && entry.canvas.height === H ? entry.canvas : mk(W, H);
  const ctx = canvas.getContext("2d");
  ctx.clearRect(0, 0, W, H);
  const x0 = sw + 1, y0 = sw + 1;
  ctx.beginPath();
  if (c.shape === "ellipse") ctx.ellipse(x0 + w / 2, y0 + h / 2, w / 2, h / 2, 0, 0, Math.PI * 2);
  else if (c.shape === "triangle") { ctx.moveTo(x0 + w / 2, y0); ctx.lineTo(x0 + w, y0 + h); ctx.lineTo(x0, y0 + h); ctx.closePath(); }
  else if (c.shape === "star") {
    for (let i = 0; i < 10; i++) {
      const a = -Math.PI / 2 + (i * Math.PI) / 5, r = i % 2 ? 0.42 : 1;
      ctx.lineTo(x0 + w / 2 + Math.cos(a) * (w / 2) * r, y0 + h / 2 + Math.sin(a) * (h / 2) * r);
    }
    ctx.closePath();
  } else if (c.shape === "arrow") {
    const t = h * 0.36;
    ctx.moveTo(x0, y0 + h / 2 - t / 2); ctx.lineTo(x0 + w * 0.62, y0 + h / 2 - t / 2); ctx.lineTo(x0 + w * 0.62, y0);
    ctx.lineTo(x0 + w, y0 + h / 2); ctx.lineTo(x0 + w * 0.62, y0 + h); ctx.lineTo(x0 + w * 0.62, y0 + h / 2 + t / 2);
    ctx.lineTo(x0, y0 + h / 2 + t / 2); ctx.closePath();
  } else roundRect(ctx, x0, y0, w, h, (c.corner || 0) * Math.min(w, h) / 2);
  if (c.fill2) {
    const a = ((c.angle || 0) * Math.PI) / 180, dx = Math.sin(a) * w / 2, dy = -Math.cos(a) * h / 2;
    const g = ctx.createLinearGradient(x0 + w / 2 - dx, y0 + h / 2 - dy, x0 + w / 2 + dx, y0 + h / 2 + dy);
    g.addColorStop(0, c.fill); g.addColorStop(1, c.fill2);
    ctx.fillStyle = g;
  } else ctx.fillStyle = c.fill;
  if (c.fill !== "transparent") ctx.fill();
  if (sw) { ctx.strokeStyle = c.strokeColor; ctx.lineWidth = sw; ctx.stroke(); }
  const out = { canvas, w: W, h: H, version: key };
  canvases.set(c.id, { canvas, key, out });
  return out;
}

export function forget(id) { canvases.delete(id); }
