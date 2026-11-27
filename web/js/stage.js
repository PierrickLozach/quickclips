/* Quickcli.ps - the preview: keeps the frame's shape in the space available, and lets you select
 * what is drawn by clicking it, then move it, scale it from a corner and rotate it, with guides at
 * the centre and the edges. Changes go into keyframes when the property has some. */
import { S, ev, select, first, begin, end as endStep, touch } from "./state.js";
import { h, clamp, t as tr } from "./util.js";
import { evaluate, geometry, props } from "./frame.js";
import { setAnimated, end } from "./model.js";

const $ = (s) => document.querySelector(s);
let frameEl, canvas, overlay, box = null;

export function initStage() {
  frameEl = $("#frame"); canvas = $("#view"); overlay = $("#overlay");
  $("#stage").setAttribute("dir", "ltr");
  new ResizeObserver(() => layout()).observe($("#stage"));
  ev.on("select", drawBox); ev.on("time", drawBox); ev.on("project", (src) => { if (src === "size") layout(); drawBox(); });
  overlay.addEventListener("pointerdown", onDown);
  overlay.addEventListener("dblclick", () => { const c = first(); if (c && (c.type === "text" || c.type === "captions")) S.focusText && S.focusText(); });
}

/** Size of the preview canvas: the frame's shape, as large as fits, at most the project's size. */
export function layout() {
  if (!S.p || !frameEl) return;
  const st = $("#stage"), pad = 28;
  const aw = st.clientWidth - pad, ah = st.clientHeight - pad;
  if (aw <= 0 || ah <= 0) return;
  const r = S.p.width / S.p.height;
  let w = aw, hh = aw / r;
  if (hh > ah) { hh = ah; w = ah * r; }
  frameEl.style.width = Math.round(w) + "px"; frameEl.style.height = Math.round(hh) + "px";
  const dpr = Math.min(2, devicePixelRatio || 1);
  // drawing size: the shown size in device pixels, at most the project's size and 1920 pixels long
  let cw = Math.round(w * dpr), ch = Math.round(hh * dpr);
  const cap = Math.min(1, S.p.width / cw, 1920 / Math.max(cw, ch));
  cw = Math.max(2, Math.round(cw * cap)); ch = Math.max(2, Math.round(ch * cap));
  if (S.renderer) { S.renderer.comp.resize(cw, ch); S.requestRender(); }
  drawSafe();
  drawBox();
}
const scaleCss = () => frameEl.clientWidth / S.p.width;         // CSS pixels per project pixel

/** Geometry of a clip at the playhead, in project pixels (null when not drawn now). */
function geo(c) {
  if (!S.renderer || S.t < c.start || S.t >= end(c) || c.type === "audio") return null;
  const op = { kind: "layer", clip: c, rel: S.t - c.start, props: props(S.p, c, S.t, S.restId && S.restId() === c.id) };
  const src = S.renderer.sourceOf(op);
  if (!src) return null;
  const k = S.renderer.comp.w / S.p.width;
  const g = geometry(S.p, c, op.props, src, k);
  return { cx: g.cx / k, cy: g.cy / k, w: g.w / k, h: g.h / k, rot: g.rot, pr: op.props };
}

function drawBox() {
  if (!overlay) return;
  if (box) { box.remove(); box = null; }
  const c = first();
  if (!c || S.sel.size !== 1 || S.playing) return;
  const g = geo(c);
  if (!g) return;
  const s = scaleCss();
  box = h("div.sel-box", { style: { width: g.w * s + "px", height: g.h * s + "px",
    transform: `translate(${g.cx * s}px, ${g.cy * s}px) rotate(${g.rot}deg) translate(${-g.w * s / 2}px, ${-g.h * s / 2}px)` } },
    ...["nw", "ne", "sw", "se"].map((k) => h("div.h." + k, { dataset: { h: k }, title: tr("Drag to resize") })),
    h("div.h.rot", { dataset: { h: "rot" }, title: tr("Drag to rotate") }));
  overlay.append(box);
}

/** The topmost clip drawn under a point (project pixels). */
function hit(x, y) {
  const ops = evaluate(S.p, S.t, { rest: S.restId && S.restId() });
  const layers = [];
  for (const o of ops) { if (o.kind === "layer") layers.push(o.clip); else { if (o.to) layers.push(o.to.clip); } }
  for (let i = layers.length - 1; i >= 0; i--) {
    const c = layers[i], g = geo(c);
    if (!g) continue;
    const a = (-g.rot * Math.PI) / 180, dx = x - g.cx, dy = y - g.cy;
    const lx = dx * Math.cos(a) - dy * Math.sin(a), ly = dx * Math.sin(a) + dy * Math.cos(a);
    const tr = S.p.tracks.find((q) => q.id === c.track);
    if (Math.abs(lx) <= g.w / 2 && Math.abs(ly) <= g.h / 2 && !(tr && tr.locked)) return c;
  }
  return null;
}

function guides(list) {
  for (const g of overlay.querySelectorAll(".guide")) g.remove();
  const s = scaleCss();
  for (const [k, v] of list) overlay.append(h("div.guide." + k, { style: k === "v" ? { left: v * s + "px" } : { top: v * s + "px" } }));
}

function onDown(e) {
  if (e.button !== 0 || !S.p) return;
  const r = overlay.getBoundingClientRect(), s = scaleCss();
  const px = (e.clientX - r.left) / s, py = (e.clientY - r.top) / s;
  const handle = e.target.dataset && e.target.dataset.h;
  let c = first();
  if (!handle) {
    const under = hit(px, py);
    if (!under) { select([]); return; }
    if (!S.sel.has(under.id) || S.sel.size !== 1) select(under.id);
    c = under;
  }
  const g = geo(c);
  if (!g) return;
  e.preventDefault();
  overlay.setPointerCapture(e.pointerId);
  const rel = S.t - c.start, fps = S.p.fps, W = S.p.width, H = S.p.height;
  // the clip's own values (without its in/out animation)
  const base = { x: valueOr(c, "x", rel), y: valueOr(c, "y", rel), scale: valueOr(c, "scale", rel), rotation: valueOr(c, "rotation", rel) };
  const d0 = Math.hypot(px - g.cx, py - g.cy), a0 = Math.atan2(py - g.cy, px - g.cx);
  let moved = false;
  begin();
  const mv = (m) => {
    const qx = (m.clientX - r.left) / s, qy = (m.clientY - r.top) / s;
    if (!moved && Math.hypot(qx - px, qy - py) < 2) return;
    moved = true;
    const gl = [];
    if (!handle) {
      let nx = base.x * W + (qx - px), ny = base.y * H + (qy - py);
      if (!m.altKey) {
        // snap the centre and the edges to the frame's centre and edges
        const tol = 8 / s, hw = g.w / 2, hh = g.h / 2;
        for (const [v, off] of [[W / 2, 0], [0, -hw], [W, hw]]) if (Math.abs(nx + off - v) < tol) { nx = v - off; gl.push(["v", v]); break; }
        for (const [v, off] of [[H / 2, 0], [0, -hh], [H, hh]]) if (Math.abs(ny + off - v) < tol) { ny = v - off; gl.push(["h", v]); break; }
      }
      setAnimated(c, "x", rel, nx / W, fps); setAnimated(c, "y", rel, ny / H, fps);
    } else if (handle === "rot") {
      let deg = base.rotation + ((Math.atan2(qy - g.cy, qx - g.cx) - a0) * 180) / Math.PI;
      if (m.shiftKey) deg = Math.round(deg / 15) * 15;
      else for (const snapTo of [0, 90, 180, -90, -180, 270]) if (Math.abs(deg - snapTo) < 3) deg = snapTo;
      setAnimated(c, "rotation", rel, Math.round(deg * 10) / 10, fps);
    } else {
      const f = Math.hypot(qx - g.cx, qy - g.cy) / Math.max(1, d0);
      setAnimated(c, "scale", rel, clamp(Math.round(base.scale * f * 1000) / 1000, 0.01, 20), fps);
    }
    guides(gl);
    touch("stage");
    drawBox();
  };
  const up = () => {
    overlay.onpointermove = null; overlay.onpointerup = null;
    guides([]);
    endStep(handle === "rot" ? "Rotate" : handle ? "Resize" : "Move");
    touch();
  };
  overlay.onpointermove = mv; overlay.onpointerup = up;
}
function valueOr(c, k, rel) {
  const list = c.kf && c.kf[k];
  if (!list || !list.length) return c[k];
  return props(S.p, { ...c, animIn: null, animOut: null }, c.start + rel)[k];
}

/** Safe areas: where TikTok, Reels and Shorts put their buttons and captions (vertical videos). */
function drawSafe() {
  const el = $("#safe");
  el.replaceChildren();
  if (!S.safe) { el.hidden = true; return; }
  el.hidden = false;
  const vertical = S.p.height > S.p.width;
  const zones = vertical
    ? [[0, 0, 100, 8, tr("Top bar")], [0, 80, 100, 20, tr("Caption and buttons")], [86, 38, 14, 42, tr("Buttons")]]
    : [[0, 0, 100, 6, ""], [0, 90, 100, 10, tr("Player controls")], [0, 0, 5, 100, ""], [95, 0, 5, 100, ""]];
  for (const [x, y, w, hh, label] of zones) el.append(h("div.zone", { style: { left: x + "%", top: y + "%", width: w + "%", height: hh + "%" } }, label));
}
export function toggleSafe() { S.safe = !S.safe; drawSafe(); return S.safe; }
export { drawBox };
