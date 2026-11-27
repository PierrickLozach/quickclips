/* Quickcli.ps - what the frame shows at time t: a list of layers (back to front), each with its
 * properties resolved (keyframes, in/out animations), and transitions at cuts. Pure functions:
 * the preview and the export draw exactly the same list. */
import { clamp, ease } from "./util.js";
import { end, clipBefore, valueAt, mediaTime, mediaOf } from "./model.js";

/** In and out animations. Each gives the change at "presence" p (0 = hidden, 1 = in place). */
export const ANIMS = {
  none: { label: "None" },
  fade: { label: "Fade", f: (p) => ({ o: p }) },
  "slide-left": { label: "Slide from right", f: (p) => ({ o: p, dx: (1 - p) * 0.25 }) },
  "slide-right": { label: "Slide from left", f: (p) => ({ o: p, dx: -(1 - p) * 0.25 }) },
  "slide-up": { label: "Slide up", f: (p) => ({ o: p, dy: (1 - p) * 0.2 }) },
  "slide-down": { label: "Slide down", f: (p) => ({ o: p, dy: -(1 - p) * 0.2 }) },
  rise: { label: "Rise", f: (p) => ({ o: p, dy: (1 - p) * 0.04 }) },
  "zoom-in": { label: "Zoom in", f: (p) => ({ o: p, s: 0.6 + 0.4 * p }) },
  "zoom-out": { label: "Zoom out", f: (p) => ({ o: p, s: 1.6 - 0.6 * p }) },
  pop: { label: "Pop", f: (p, raw) => ({ o: clamp(raw * 3, 0, 1), s: ease("back", raw) }), raw: true },
  bounce: { label: "Bounce", f: (p, raw) => ({ o: clamp(raw * 4, 0, 1), dy: -(1 - ease("bounce", raw)) * 0.3 }), raw: true },
  spin: { label: "Spin", f: (p) => ({ o: p, r: -(1 - p) * 180, s: 0.4 + 0.6 * p }) },
  blur: { label: "Blur", f: (p) => ({ o: p, blur: (1 - p) * 40 }) },
  "wipe-right": { label: "Wipe right", f: (p) => ({ crop: { r: 1 - p } }) },
  "wipe-left": { label: "Wipe left", f: (p) => ({ crop: { l: 1 - p } }) },
  "wipe-up": { label: "Wipe up", f: (p) => ({ crop: { t: 1 - p } }) },
  "wipe-down": { label: "Wipe down", f: (p) => ({ crop: { b: 1 - p } }) },
};

/** Transitions at a cut: the clip before fades into this one. GLSL in shaders.js; the names from
 *  domain-warp on are HyperFrames' shader transitions (@hyperframes/shader-transitions, Apache-2.0). */
export const TRANSITIONS = {
  fade: "Cross-fade", "dip-black": "Dip to black", "dip-white": "Dip to white",
  "wipe-left": "Wipe left", "wipe-right": "Wipe right", "wipe-up": "Wipe up", "wipe-down": "Wipe down",
  "slide-left": "Slide left", "slide-right": "Slide right", "slide-up": "Slide up", "slide-down": "Slide down",
  "push-left": "Push left", "push-right": "Push right", "zoom-in": "Zoom in", "zoom-out": "Zoom out",
  circle: "Circle", clock: "Clock wipe", blinds: "Blinds", pixelate: "Pixelate", blur: "Blur",
  "domain-warp": "Domain warp", "ridged-burn": "Burn", "whip-pan": "Whip pan", "sdf-iris": "Iris",
  "ripple-waves": "Ripple", "gravitational-lens": "Gravity lens", "cinematic-zoom": "Cinematic zoom",
  "chromatic-split": "Chromatic split", glitch: "Glitch", "swirl-vortex": "Swirl", "thermal-distortion": "Heat haze",
  "flash-through-white": "Flash", "cross-warp-morph": "Morph", "light-leak": "Light leak",
};

/** Resolved properties of a visual clip at timeline time t. */
export function props(p, c, t, rest = false) {
  const rel = t - c.start;
  const o = {
    x: valueAt(c, "x", rel, c.x), y: valueAt(c, "y", rel, c.y), scale: valueAt(c, "scale", rel, c.scale),
    rotation: valueAt(c, "rotation", rel, c.rotation), opacity: valueAt(c, "opacity", rel, c.opacity),
    blur: valueAt(c, "blur", rel, (c.fx && c.fx.blur) || 0), crop: { ...(c.crop || { l: 0, t: 0, r: 0, b: 0 }) },
  };
  const apply = (a, pres, raw) => {
    const def = ANIMS[a.type];
    if (!def || !def.f) return;
    const d = def.f(pres, raw);
    if (d.o !== undefined) o.opacity *= d.o;
    if (d.dx) o.x += d.dx;
    if (d.dy) o.y += d.dy;
    if (d.s !== undefined) o.scale *= d.s;
    if (d.r) o.rotation += d.r;
    if (d.blur) o.blur += d.blur;
    if (d.crop) for (const k of ["l", "t", "r", "b"]) if (d.crop[k]) o.crop[k] = clamp(o.crop[k] + d.crop[k], 0, 1);
  };
  if (rest) return o;
  const ai = c.animIn, ao = c.animOut;
  if (ai && ai.type !== "none" && ai.d > 0 && rel < ai.d) { const raw = clamp(rel / ai.d, 0, 1); apply(ai, ease("out", raw), raw); }
  if (ao && ao.type !== "none" && ao.d > 0 && rel > c.duration - ao.d) { const raw = clamp((c.duration - rel) / ao.d, 0, 1); apply(ao, ease("in", raw), raw); }
  return o;
}

function layer(p, c, t, o = {}) {
  const m = mediaOf(p, c);
  let mt = 0;
  if (c.type === "video") mt = clamp(mediaTime(c, t), 0, Math.max(0, (m && m.duration ? m.duration : 1e9) - 0.001));
  return { kind: "layer", clip: c, rel: t - c.start, mt, props: props(p, c, t, o.rest === c.id) };
}

/** Everything visible at t, back to front: [{kind:"layer"…} | {kind:"tr", type, p, from, to}]
 *  o.rest: id of a clip drawn without its in/out animation (the clip being edited, while paused);
 *  o.skip: id of a clip left out. The export uses neither. */
export function evaluate(p, t, o = {}) {
  const ops = [];
  const tracks = p.tracks.filter((tr) => tr.kind === "visual" && !tr.hidden);
  for (let i = tracks.length - 1; i >= 0; i--) {
    const tr = tracks[i];
    const clips = p.clips.filter((c) => c.track === tr.id && c.type !== "audio" && c.id !== o.skip).sort((a, b) => a.start - b.start);
    const used = new Set();
    for (const c of clips) {
      if (!c.tr || !c.tr.type || !(c.tr.d > 0)) continue;
      const prev = clipBefore(p, c);
      const d = Math.min(c.tr.d, c.duration, prev ? prev.duration * 2 : Infinity);
      const a = prev ? c.start - d / 2 : c.start, b = a + d;
      if (t < a || t >= b || used.has(c.id) || (prev && used.has(prev.id))) continue;
      used.add(c.id); if (prev) used.add(prev.id);
      ops.push({ kind: "tr", type: c.tr.type, p: clamp((t - a) / d, 0, 1), from: prev ? layer(p, prev, t, o) : null, to: layer(p, c, t, o), clip: c });
    }
    for (const c of clips) {
      if (used.has(c.id) || t < c.start || t >= end(c)) continue;
      ops.push(layer(p, c, t, o));
    }
  }
  return ops;
}

/** The clips whose media must be decoded at t (videos and images, transitions included). */
export function visibleMedia(ops) {
  const out = [];
  for (const o of ops) {
    if (o.kind === "layer") out.push(o);
    else { if (o.from) out.push(o.from); if (o.to) out.push(o.to); }
  }
  return out.filter((l) => l.clip.type === "video" || l.clip.type === "image");
}

/** Where a layer is drawn, in output pixels (k = output width / project width): its centre, size
 *  and rotation, and the size of the whole picture before crop (bw, bh). src: {w, h, kind}. */
export function geometry(p, c, pr, src, k) {
  let bw, bh;
  if (src.kind === "raster") { bw = src.w; bh = src.h; }
  else {
    const W = p.width * k, H = p.height * k, fit = c.fit || "contain";
    const s = fit === "cover" ? Math.max(W / src.w, H / src.h) : fit === "none" ? k : Math.min(W / src.w, H / src.h);
    bw = fit === "fill" ? W : src.w * s; bh = fit === "fill" ? H : src.h * s;
  }
  const cr = pr.crop || {}, l = cr.l || 0, r = cr.r || 0, t = cr.t || 0, b = cr.b || 0;
  const sc = pr.scale;
  const w = bw * (1 - l - r) * sc, h = bh * (1 - t - b) * sc;
  // the cropped part stays where it was in the picture
  const ox = ((l - r) / 2) * bw * sc * (c.flipH ? -1 : 1), oy = ((t - b) / 2) * bh * sc * (c.flipV ? -1 : 1);
  const a = (pr.rotation * Math.PI) / 180, cs = Math.cos(a), sn = Math.sin(a);
  return { cx: pr.x * p.width * k + ox * cs - oy * sn, cy: pr.y * p.height * k + ox * sn + oy * cs, w, h, rot: pr.rotation, bw, bh, empty: l + r >= 0.999 || t + b >= 0.999 };
}
