/* Quickcli.ps - the timeline: tracks (first = front), clips with film strips and waveforms, the
 * ruler, the playhead, markers, transitions at cuts. Drag a clip to move it (also to another
 * track), drag its edges to trim it, drag on the ruler to scrub; clips snap to each other, the
 * playhead and markers. The timeline always runs left to right, in every language. */
import { S, ev, change, touch, begin, end as endStep, select, seek, selected } from "./state.js";
import { h, clamp, fmtTime, t as tr, tf } from "./util.js";
import { end, clipsOn, maxDuration, mediaOf, trackKind, newTrack, isFree, tidyTracks, clipBefore, newClip, placeClip } from "./model.js";
import { icon, ICONS, menu } from "./ui.js";
import { isReady, onFontLoaded, ensure as ensureFont } from "./fonts.js";
import { TRANSITIONS } from "./frame.js";

const TH = 56, RULER = 26, MIN = 0.04;
const $ = (s) => document.querySelector(s);
let scroll, inner, lanes, ruler, heads, playhead;
export const drops = {};            // drop handlers by payload kind (panels.js registers them)
const pps = () => S.pps;

export function initTimeline() {
  scroll = $("#tlScroll"); inner = $("#tlInner"); lanes = $("#lanes"); ruler = $("#ruler"); heads = $("#tlHeads"); playhead = $("#playhead");
  $("#tl").setAttribute("dir", "ltr");
  ev.on("project", (src) => { if (src !== "tl-drag") render(); });
  ev.on("select", () => markSelection());
  ev.on("time", () => placePlayhead(true));
  ev.on("media", () => render());
  scroll.addEventListener("scroll", () => { heads.scrollTop = scroll.scrollTop; drawRuler(); });
  heads.addEventListener("wheel", (e) => { scroll.scrollTop += e.deltaY; }, { passive: true });
  scroll.addEventListener("wheel", (e) => {
    if (e.ctrlKey || e.metaKey) { e.preventDefault(); zoomAt(e.deltaY < 0 ? 1.15 : 1 / 1.15, e.clientX); }
    else if (e.shiftKey && !e.deltaX) { e.preventDefault(); scroll.scrollLeft += e.deltaY; }
  }, { passive: false });
  ruler.addEventListener("pointerdown", onRuler);
  onFontLoaded(() => markLoading());
  // the playhead can be grabbed anywhere along its line, not only on the ruler
  const grip = h("i.grip", { title: tr("Drag to move through the video") });
  playhead.append(grip);
  grip.addEventListener("pointerdown", onRuler);
  lanes.addEventListener("pointerdown", onLanes);
  lanes.addEventListener("contextmenu", onContext);
  lanes.addEventListener("dragover", onDragOver);
  lanes.addEventListener("dragleave", () => clearDrop());
  lanes.addEventListener("drop", onDrop);
  $("#zoom").addEventListener("input", (e) => setZoom(2 * Math.pow(600, e.target.value / 100), true));
  $("#btnZoomIn").onclick = () => zoomAt(1.4);
  $("#btnZoomOut").onclick = () => zoomAt(1 / 1.4);
  $("#btnFit").onclick = () => fit();
  new ResizeObserver(() => { render(); }).observe(scroll);
  // the timeline's height: drag its top edge
  const tl = $("#timeline");
  tl.addEventListener("pointerdown", (e) => {
    const r = tl.getBoundingClientRect();
    if (e.clientY > r.top + 4 || e.target !== tl) return;
    e.preventDefault();
    const y0 = e.clientY, h0 = r.height;
    const mv = (m) => document.documentElement.style.setProperty("--tlh", clamp(h0 - (m.clientY - y0), 120, innerHeight - 220) + "px");
    const up = () => { removeEventListener("pointermove", mv); removeEventListener("pointerup", up); dispatchEvent(new Event("resize")); };
    addEventListener("pointermove", mv); addEventListener("pointerup", up);
  });
}

/* ---------------------------------------------------------------- zoom */
export function setZoom(v, fromSlider = false, anchorX = null) {
  const old = S.pps;
  const anchorT = anchorX === null ? S.t : (scroll.scrollLeft + anchorX) / old;
  S.pps = clamp(v, 2, 1200);
  if (!fromSlider) $("#zoom").value = Math.round((Math.log(S.pps / 2) / Math.log(600)) * 100);
  render();
  const ax = anchorX === null ? S.t * old - scroll.scrollLeft : anchorX;
  scroll.scrollLeft = anchorT * S.pps - ax;
}
function zoomAt(f, clientX = null) {
  const x = clientX === null ? null : clientX - scroll.getBoundingClientRect().left;
  setZoom(S.pps * f, false, x);
}
export function fit() {
  const D = Math.max(5, projectEnd());
  setZoom((scroll.clientWidth - 40) / D);
  scroll.scrollLeft = 0;
}
const projectEnd = () => S.p.clips.reduce((d, c) => Math.max(d, end(c)), 0);

/* ---------------------------------------------------------------- drawing */
function trackIcon(name) { return icon(ICONS[name]); }
export function render() {
  if (!S.p || !lanes) return;
  const p = S.p;
  const D = projectEnd();
  const width = Math.max(scroll.clientWidth, (D + Math.max(20, D * 0.3)) * pps());
  inner.style.width = width + "px";
  heads.replaceChildren(); lanes.replaceChildren();
  const visual = p.tracks.filter((x) => x.kind === "visual");
  lanes.append(h("div.lane-new", { dataset: { where: "top", label: tr("New track") } }));
  heads.append(h("div", { style: { height: "22px" } }));
  for (const track of p.tracks) {
    const isAudio = track.kind === "audio";
    const hasSound = isAudio || p.clips.some((c) => c.track === track.id && c.type === "video");
    // tracks holding only titles, captions or shapes are slimmer than those with pictures or sound
    const slim = !p.clips.some((c) => c.track === track.id && (c.type === "video" || c.type === "image" || c.type === "audio"));
    const th = slim ? "40px" : TH + "px";
    heads.append(h("div.thead", { dataset: { track: track.id }, style: { "--th": th } },
      h("span.tn", { "data-noi18n": "", title: track.name }, track.name),
      !isAudio && h("button.ico" + (track.hidden ? ".off" : ""), { title: track.hidden ? tr("Show this track") : tr("Hide this track"), "aria-label": tr("Hide this track"), onclick: () => change("Hide track", () => { track.hidden = !track.hidden; }) }, trackIcon(track.hidden ? "eyeOff" : "eye")),
      hasSound && h("button.ico" + (track.muted ? ".off" : ""), { title: track.muted ? tr("Turn the sound on") : tr("Mute this track"), "aria-label": tr("Mute this track"), onclick: () => change("Mute track", () => { track.muted = !track.muted; }) }, trackIcon(track.muted ? "mute" : "sound")),
      h("button.ico" + (track.locked ? ".off" : ""), { title: track.locked ? tr("Unlock this track") : tr("Lock this track"), "aria-label": tr("Lock this track"), onclick: () => change("Lock track", () => { track.locked = !track.locked; }) }, trackIcon(track.locked ? "lock" : "unlock"))));
    const lane = h("div.lane" + (isAudio ? ".audio" : ""), { dataset: { track: track.id } });
    lane.style.setProperty("--th", th);
    for (const c of clipsOn(p, track.id)) lane.append(clipEl(c, track));
    // transitions at cuts (and at the start of a clip that has one)
    if (!isAudio) for (const c of clipsOn(p, track.id)) {
      const prev = clipBefore(p, c);
      if (!prev && !c.tr) continue;
      const b = h("button.trn" + (c.tr ? "" : ".empty"), { title: c.tr ? tr(TRANSITIONS[c.tr.type] || "Transition") : tr("Add a transition"), "aria-label": tr("Transition"), dataset: { clip: c.id }, style: { left: c.start * pps() + "px" } }, icon(ICONS.bowtie));
      b.addEventListener("pointerdown", (e) => e.stopPropagation());
      b.onclick = (e) => { e.stopPropagation(); select(c.id); S.openSection && S.openSection("transition"); if (!c.tr) change("Add transition", () => { c.tr = { type: "fade", d: Math.min(0.8, c.duration) }; }); };
      lane.append(b);
    }
    lanes.append(lane);
  }
  if (!p.tracks.some((x) => x.kind === "audio")) {
    lanes.append(h("div.lane-new", { dataset: { where: "audio", label: tr("New audio track") } }));
    heads.append(h("div", { style: { height: "22px" } }));
  } else {
    lanes.append(h("div.lane-new", { dataset: { where: "bottom", label: tr("New audio track") } }));
    heads.append(h("div", { style: { height: "22px" } }));
  }
  if (!p.clips.length) lanes.append(h("div.tl-empty", {}, tr("Drag media here, or press + on a file in the Media panel.")));
  drawRuler();
  placePlayhead(false);
  markSelection();
  markLoading();
  const n = p.clips.length;
  $("#tlInfo").textContent = n ? tf(n === 1 ? "{n} clip · {d}" : "{n} clips · {d}", { n, d: fmtTime(D) }) : "";
}

function clipEl(c, track) {
  const p = S.p;
  const x = c.start * pps(), w = Math.max(4, c.duration * pps());
  const el = h(`div.clip.${c.type}` + (S.sel.has(c.id) ? ".sel" : "") + (track.locked ? ".locked" : ""), { dataset: { clip: c.id }, style: { left: x + "px", width: w + "px" }, title: c.name || "" });
  const m = mediaOf(p, c);
  const label = c.type === "text" ? c.text : c.type === "captions" ? (c.name || tr("Captions")) : c.type === "shape" ? (c.name || tr("Shape")) : (c.name || (m && m.name) || "");
  if (c.type === "video" || c.type === "image" || c.type === "audio" || c.type === "captions") {
    const cv = h("canvas.strip");
    el.append(cv);
    requestAnimationFrame(() => drawStrip(cv, c, w));
  }
  el.append(h("span.cl", { "data-noi18n": "" }, String(label).replace(/\s+/g, " ")));
  if (c.speed && c.speed !== 1) el.append(h("span.badge", { "data-noi18n": "" }, `${Math.round(c.speed * 100) / 100}×`));
  if (c.fadeIn > 0) el.append(h("div.fade.in", { style: { width: c.fadeIn * pps() + "px" } }));
  if (c.fadeOut > 0) el.append(h("div.fade.out", { style: { width: c.fadeOut * pps() + "px" } }));
  const keys = new Set();
  for (const list of Object.values(c.kf || {})) for (const k of list) keys.add(Math.round(k.t * 100) / 100);
  for (const k of keys) el.append(h("span.kfd", { style: { left: k * pps() + "px" } }));
  el.append(h("div.edge.l"), h("div.edge.r"));
  return el;
}

/** Film strip (videos, pictures), waveform (sound), cue blocks (captions) inside a clip. */
function drawStrip(cv, c, w) {
  const p = S.p, m = mediaOf(p, c), e = m && S.pool.get(m.id);
  const H = Math.max(20, (cv.parentElement && cv.parentElement.clientHeight) || TH - 6), W = Math.min(Math.ceil(w), 8000);
  const dpr = Math.min(2, devicePixelRatio || 1);
  cv.width = W * dpr; cv.height = H * dpr;
  const g = cv.getContext("2d");
  g.scale(dpr, dpr);
  const sp = c.speed || 1, inPt = c.in || 0;
  if (c.type === "captions") {
    g.font = "11px system-ui, sans-serif";
    for (const q of c.cues || []) {
      const x0 = q.s * pps(), x1 = q.e * pps();
      g.fillStyle = "#ffffff30"; g.fillRect(x0 + 1, 17, Math.max(2, x1 - x0 - 2), H - 19);
      g.save(); g.beginPath(); g.rect(x0 + 2, 17, Math.max(0, x1 - x0 - 4), H - 19); g.clip();
      g.fillStyle = "#fff"; g.fillText(q.text.replace(/\s+/g, " "), x0 + 5, H - 5); g.restore();
    }
    return;
  }
  if (!e) return;
  if ((c.type === "video" || c.type === "image") && e.thumbs && e.thumbs.length) {
    const th = e.thumbs[0].img, tw = Math.max(20, (th.width / th.height) * H);
    for (let x = 0; x < W; x += tw) {
      let img = e.thumbs[0].img;
      if (c.type === "video") {
        const mt = inPt + ((x + tw / 2) / pps()) * sp;
        let best = e.thumbs[0];
        for (const tb of e.thumbs) if (Math.abs(tb.t - mt) < Math.abs(best.t - mt)) best = tb;
        img = best.img;
      }
      g.drawImage(img, x, 0, tw, H);
    }
    g.fillStyle = "#00000030"; g.fillRect(0, 0, W, H);
  }
  if ((c.type === "audio" || c.type === "video") && e.peaks && m.hasAudio) {
    const pk = e.peaks, per = 50;
    const top = c.type === "audio" ? 16 : H * 0.55, hh = H - top - 2;
    g.fillStyle = c.type === "audio" ? "#b8f5cf" : "#ffffffb0";
    const vol = Math.min(2, (c.volume ?? 1) * (c.muted ? 0 : 1));
    for (let x = 0; x < W; x++) {
      const a = (inPt + (x / pps()) * sp) * per, b = (inPt + ((x + 1) / pps()) * sp) * per;
      let v = 0;
      for (let k = Math.floor(a); k <= Math.min(pk.length - 1, Math.ceil(b)); k++) v = Math.max(v, pk[k] || 0);
      v = Math.min(1, v * vol);
      const bh = Math.max(1, v * hh);
      g.fillRect(x, top + (hh - bh) / 2, 1, bh);
    }
  }
}
export function redrawStrips() {
  for (const el of lanes.querySelectorAll(".clip")) {
    const c = S.p.clips.find((x) => x.id === el.dataset.clip), cv = el.querySelector("canvas.strip");
    if (c && cv) drawStrip(cv, c, c.duration * pps());
  }
  markLoading();
}

/** What a clip still waits for: "missing" (its file is not in this browser), "loading" (the file is
 *  being read, its film strip or waveform is being made, its font is loading) or null. */
export function loadState(c) {
  const p = S.p, m = mediaOf(p, c);
  if (c.type === "video" || c.type === "image" || c.type === "audio") {
    if (!m) return null;
    if (m.failed) return "failed";
    if (m.pending) return "loading";
    if (S.missing.has(m.id)) return "missing";
    const e = S.pool.get(m.id);
    if (!e) return "loading";
    if (c.type === "audio") return e.at && !e.peaksDone ? "loading" : null;
    return e.ready ? null : "loading";
  }
  if (c.type === "text" || c.type === "captions") return isReady(c.font, c.weight) ? null : "loading";
  return null;
}
/** A spinner on each clip still loading, a warning on clips whose file is missing. */
export function markLoading() {
  if (!lanes || !S.p) return;
  for (const el of lanes.querySelectorAll(".clip")) {
    const c = S.p.clips.find((x) => x.id === el.dataset.clip);
    const st = c ? loadState(c) : null;
    if (st === "loading" && (c.type === "text" || c.type === "captions")) ensureFont(c.font, c.weight);
    el.classList.toggle("loading", st === "loading");
    el.classList.toggle("missing", st === "missing" || st === "failed");
    const m = c && mediaOf(S.p, c);
    el.classList.toggle("ai-wait", !!(m && m.pending && !m.failed));
    let sp = el.querySelector(".spin");
    if (st && !sp) {
      sp = h("span.spin", { role: "status" });
      el.append(sp);
    }
    if (sp) {
      if (!st) sp.remove();
      else {
        const t = st === "failed" ? m.failed : st === "missing" ? tr("This file is missing in this browser: add it again") : m && m.pending ? tr("AI is making this clip…") : tr("Loading…");
        sp.title = t; sp.setAttribute("aria-label", t);
      }
    }
  }
}

function drawRuler() {
  if (!ruler) return;
  ruler.replaceChildren();
  const fps = S.p.fps, px = pps();
  const steps = [1 / fps, 0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1800];
  const step = steps.find((s) => s * px >= 70) || 3600;
  const minor = step / (step <= 1 / fps ? 1 : step >= 60 ? 6 : 5);
  const x0 = scroll.scrollLeft, x1 = x0 + scroll.clientWidth;
  for (let t = Math.floor(x0 / px / minor) * minor; t * px <= x1; t += minor) {
    const big = Math.abs(t / step - Math.round(t / step)) < 1e-6;
    ruler.append(h("div.tick" + (big ? ".big" : ""), { style: { left: t * px + "px" } }));
    if (big) ruler.append(h("span.lbl", { style: { left: t * px + "px" } }, rulerLabel(t, step, fps)));
  }
  for (const mk of S.p.markers || []) {
    const el = h("div.marker", { title: mk.label || tr("Marker"), style: { left: mk.t * px + "px" } });
    el.addEventListener("pointerdown", (e) => { e.stopPropagation(); seek(mk.t); });
    el.addEventListener("contextmenu", (e) => { e.preventDefault(); e.stopPropagation(); change("Remove marker", () => { S.p.markers = S.p.markers.filter((x) => x !== mk); }); });
    ruler.append(el);
  }
  if (S.inPt !== null || S.outPt !== null) {
    const a = S.inPt ?? 0, b = S.outPt ?? projectEnd();
    ruler.append(h("div.range", { title: tr("Export range"), style: { left: a * px + "px", width: Math.max(2, (b - a) * px) + "px" } }));
  }
}

/** 1:05 above a second, 1:05.5 for tenths, 1:05 +12 (frames) when every frame has a tick. */
function rulerLabel(t, step, fps) {
  const m = Math.floor(t / 60 + 1e-9), sec = t - m * 60;
  const ss = String(Math.floor(sec + 1e-6)).padStart(2, "0");
  if (step >= 1) return `${m}:${ss}`;
  if (step < 0.1) { const f = Math.round((sec % 1) * fps) % fps; return f ? `+${f}f` : `${m}:${ss}`; }
  return `${m}:${ss}.${Math.round((sec % 1) * 10) % 10}`;
}
function placePlayhead(follow) {
  if (!playhead) return;
  const x = S.t * pps();
  playhead.style.transform = `translateX(${x}px)`;
  if (follow && S.playing) {
    const v0 = scroll.scrollLeft, v1 = v0 + scroll.clientWidth;
    if (x > v1 - 40 || x < v0) scroll.scrollLeft = x - 60;
  }
}
function markSelection() {
  for (const el of lanes.querySelectorAll(".clip")) el.classList.toggle("sel", S.sel.has(el.dataset.clip));
}

/* ---------------------------------------------------------------- pointer: ruler, lanes */
const timeAt = (clientX) => Math.max(0, (clientX - scroll.getBoundingClientRect().left + scroll.scrollLeft) / pps());
function laneAt(clientY) {
  const all = [...lanes.children].filter((x) => x.classList.contains("lane") || x.classList.contains("lane-new"));
  for (const l of all) { const r = l.getBoundingClientRect(); if (clientY >= r.top && clientY < r.bottom) return l; }
  if (!all.length) return null;
  return clientY < all[0].getBoundingClientRect().top ? all[0] : all[all.length - 1];
}
/** Drag on the ruler or the playhead: the preview and the sound follow the pointer. */
function onRuler(e) {
  if (e.button !== 0) return;
  e.preventDefault(); e.stopPropagation();
  const el = e.currentTarget;
  el.setPointerCapture(e.pointerId);
  S.scrubStart();
  const mv = (m) => seek(snapTime(timeAt(m.clientX), null, m.shiftKey), "ruler");
  mv(e);
  const up = () => { el.onpointermove = null; el.onpointerup = null; el.onpointercancel = null; S.scrubEnd(); };
  el.onpointermove = mv;
  el.onpointerup = up; el.onpointercancel = up;
}

/** Points clips snap to: other clips' edges, the playhead, markers, 0. */
function snapPoints(ignore) {
  const pts = [0, S.t, ...(S.p.markers || []).map((m) => m.t)];
  for (const c of S.p.clips) if (!ignore.has(c.id)) pts.push(c.start, end(c));
  return pts;
}
function snapTime(t, pts, off = false) {
  if (!S.snap || off) return t;
  pts = pts || snapPoints(new Set());
  const tol = 8 / pps();
  let best = t, bd = tol;
  for (const p of pts) { const d = Math.abs(p - t); if (d < bd) { bd = d; best = p; } }
  return best;
}
function showSnap(t) {
  let s = inner.querySelector(".snapline");
  if (t === null) { if (s) s.remove(); return; }
  if (!s) { s = h("div.snapline"); inner.append(s); }
  s.style.left = t * pps() + "px";
}

function onLanes(e) {
  if (e.button !== 0) return;
  const clipE = e.target.closest(".clip");
  if (!clipE) return startMarquee(e);
  const c = S.p.clips.find((x) => x.id === clipE.dataset.clip);
  if (!c) return;
  const track = S.p.tracks.find((x) => x.id === c.track);
  if (e.shiftKey || e.metaKey || e.ctrlKey) { select(c.id, { toggle: true }); return; }
  if (!S.sel.has(c.id)) select(c.id);
  if (track && track.locked) return;
  e.preventDefault();
  if (e.target.classList.contains("edge")) return startTrim(e, c, clipE, e.target.classList.contains("l") ? "l" : "r");
  startMove(e, c);
}

function startTrim(e, c, el, side) {
  const p = S.p, x0 = e.clientX;
  const s0 = c.start, d0 = c.duration, in0 = c.in || 0, sp = c.speed || 1;
  const isMedia = c.type === "video" || c.type === "audio";
  const ign = new Set([c.id]);
  const pts = snapPoints(ign);
  const others = clipsOn(p, c.track).filter((o) => o !== c);
  const prevEnd = Math.max(0, ...others.filter((o) => end(o) <= s0 + 1e-6).map(end));
  const nextStart = Math.min(Infinity, ...others.filter((o) => o.start >= s0 + d0 - 1e-6).map((o) => o.start));
  let moved = false;
  begin();
  const mv = (m) => {
    const dt = (m.clientX - x0) / pps();
    if (!moved && Math.abs(m.clientX - x0) < 2) return;
    moved = true;
    if (side === "l") {
      let ns = snapTime(s0 + dt, pts, m.shiftKey);
      const lo = Math.max(prevEnd, isMedia ? s0 - in0 / sp : -Infinity, 0);
      ns = clamp(ns, lo, s0 + d0 - MIN);
      c.start = ns; c.duration = s0 + d0 - ns;
      if (isMedia) c.in = in0 + (ns - s0) * sp;
      showSnap(ns);
    } else {
      let ne = snapTime(s0 + d0 + dt, pts, m.shiftKey);
      const max = Math.min(s0 + maxDuration(p, { ...c, in: in0 }), nextStart);
      ne = clamp(ne, s0 + MIN, max);
      c.duration = ne - s0;
      showSnap(ne);
    }
    el.style.left = c.start * pps() + "px"; el.style.width = c.duration * pps() + "px";
    touch("tl-drag");
  };
  const up = () => {
    removeEventListener("pointermove", mv); removeEventListener("pointerup", up);
    showSnap(null);
    // keyframes stay at the same moment of the video when the start moves
    if (side === "l" && c.start !== s0) for (const list of Object.values(c.kf || {})) for (const k of list) k.t -= c.start - s0;
    endStep("Trim");
    touch();
  };
  addEventListener("pointermove", mv); addEventListener("pointerup", up);
}

function startMove(e, c) {
  const p = S.p, x0 = e.clientX, y0 = e.clientY;
  const moving = selected().filter((x) => { const t = p.tracks.find((y) => y.id === x.track); return !(t && t.locked); });
  if (!moving.includes(c)) moving.push(c);
  const ign = new Set(moving.map((x) => x.id));
  const pts = snapPoints(ign);
  const orig = new Map(moving.map((x) => [x.id, { start: x.start, track: x.track }]));
  const minStart = Math.min(...moving.map((x) => x.start));
  const els = new Map(moving.map((x) => [x.id, lanes.querySelector(`.clip[data-clip="${x.id}"]`)]));
  let started = false, targetLane = null;
  begin();
  const mv = (m) => {
    if (!started && Math.hypot(m.clientX - x0, m.clientY - y0) < 4) return;
    if (!started) { started = true; for (const el of els.values()) el && el.classList.add("dragging"); }
    let dt = (m.clientX - x0) / pps();
    // snap the dragged clip's start or its end
    if (S.snap && !m.shiftKey) {
      const o = orig.get(c.id), tol = 8 / pps();
      let best = null;
      for (const pnt of pts) for (const edge of [o.start + dt, o.start + c.duration + dt]) { const d = Math.abs(pnt - edge); if (d < tol && (!best || d < best.d)) best = { d, dt: dt + (pnt - edge), at: pnt }; }
      if (best) { dt = best.dt; showSnap(best.at); } else showSnap(null);
    }
    dt = Math.max(dt, -minStart);
    for (const x of moving) x.start = orig.get(x.id).start + dt;
    // another track: only when one clip moves
    const lane = laneAt(m.clientY);
    for (const l of lanes.querySelectorAll(".drop-ok")) l.classList.remove("drop-ok");
    targetLane = null;
    if (moving.length === 1 && lane) {
      if (lane.classList.contains("lane-new")) {
        const kind = trackKind(c.type);
        if ((lane.dataset.where === "top" && kind === "visual") || (lane.dataset.where !== "top" && kind === "audio")) { targetLane = lane; lane.classList.add("drop-ok"); }
      } else {
        const t2 = p.tracks.find((x) => x.id === lane.dataset.track);
        if (t2 && t2.kind === trackKind(c.type) && !t2.locked) { targetLane = lane; if (t2.id !== orig.get(c.id).track) lane.classList.add("drop-ok"); }
      }
    }
    for (const x of moving) { const el = els.get(x.id); if (el) el.style.left = x.start * pps() + "px"; }
    if (moving.length === 1 && targetLane && targetLane.classList.contains("lane")) {
      const el = els.get(c.id);
      if (el && el.parentElement !== targetLane) targetLane.append(el);
    }
    touch("tl-drag");
  };
  const up = () => {
    removeEventListener("pointermove", mv); removeEventListener("pointerup", up);
    showSnap(null);
    for (const l of lanes.querySelectorAll(".drop-ok")) l.classList.remove("drop-ok");
    if (!started) { S.history.open = null; return; }
    if (targetLane && moving.length === 1) {
      if (targetLane.classList.contains("lane-new")) {
        const nt = newTrack(trackKind(c.type), trackKind(c.type) === "audio" ? `Audio ${p.tracks.filter((x) => x.kind === "audio").length + 1}` : `Track ${p.tracks.filter((x) => x.kind === "visual").length + 1}`);
        if (targetLane.dataset.where === "top") p.tracks.unshift(nt); else p.tracks.push(nt);
        c.track = nt.id;
      } else c.track = targetLane.dataset.track;
    }
    // overlaps: a clip dropped over another goes to a new track just above it
    for (const x of moving) {
      if (isFree(p, x.track, x.start, x.duration, [...ign])) continue;
      const kind = trackKind(x.type);
      const free = p.tracks.find((tt) => tt.kind === kind && !tt.locked && isFree(p, tt.id, x.start, x.duration, [...ign].filter((id) => id !== x.id).concat([x.id])) && tt.id !== x.track);
      if (free && moving.length === 1) { x.track = free.id; continue; }
      const nt = newTrack(kind, kind === "audio" ? `Audio ${p.tracks.filter((y) => y.kind === "audio").length + 1}` : `Track ${p.tracks.filter((y) => y.kind === "visual").length + 1}`);
      const i = p.tracks.findIndex((tt) => tt.id === x.track);
      p.tracks.splice(kind === "audio" ? i + 1 : i, 0, nt);
      x.track = nt.id;
    }
    tidyTracks(p);
    endStep("Move");
    touch();
  };
  addEventListener("pointermove", mv); addEventListener("pointerup", up);
}

function startMarquee(e) {
  const r0 = inner.getBoundingClientRect();
  const x0 = e.clientX, y0 = e.clientY;
  let box = null;
  const add = e.shiftKey || e.metaKey;
  const mv = (m) => {
    if (!box && Math.hypot(m.clientX - x0, m.clientY - y0) < 5) return;
    if (!box) { box = h("div.marquee"); inner.append(box); }
    const r = inner.getBoundingClientRect();
    const a = Math.min(x0, m.clientX), b = Math.max(x0, m.clientX), c = Math.min(y0, m.clientY), d = Math.max(y0, m.clientY);
    Object.assign(box.style, { left: a - r.left + "px", top: c - r.top + "px", width: b - a + "px", height: d - c + "px" });
    const ids = [];
    for (const el of lanes.querySelectorAll(".clip")) {
      const q = el.getBoundingClientRect();
      if (q.right > a && q.left < b && q.bottom > c && q.top < d) ids.push(el.dataset.clip);
    }
    select(ids, { add });
  };
  const up = (m) => {
    removeEventListener("pointermove", mv); removeEventListener("pointerup", up);
    if (box) box.remove();
    else { if (!add) select([]); seek(snapTime(timeAt(m.clientX), null, m.shiftKey)); }
  };
  addEventListener("pointermove", mv); addEventListener("pointerup", up);
  void r0;
}

function onContext(e) {
  const el = e.target.closest(".clip");
  if (!el) return;
  e.preventDefault();
  if (!S.sel.has(el.dataset.clip)) select(el.dataset.clip);
  const A = S.actions;
  menu(null, [
    ...(S.openAI && selected().length === 1 && ["video", "image"].includes(selected()[0].type) ? [
      { label: tr("Change with AI…"), onclick: () => S.openAI("change") },
      { label: tr("Continue with AI…"), onclick: () => S.openAI("continue") },
      "-"] : []),
    { label: tr("Split at the playhead"), onclick: A.split },
    { label: tr("Duplicate"), onclick: A.duplicate },
    { label: tr("Copy"), onclick: A.copy },
    { label: tr("Paste at the playhead"), onclick: A.paste, disabled: !A.canPaste() },
    "-",
    { label: tr("Separate the sound"), onclick: A.detach, disabled: !selected().some((c) => c.type === "video") },
    { label: tr("Freeze frame (2 s)"), onclick: () => A.freeze(), disabled: !selected().some((c) => c.type === "video") },
    { label: tr("Set the export range to this clip"), onclick: () => { const c = selected()[0]; S.inPt = c.start; S.outPt = end(c); render(); } },
    "-",
    { label: tr("Delete"), onclick: () => A.del(false) },
    { label: tr("Delete and close the gap"), onclick: () => A.del(true) },
  ], { x: e.clientX, y: e.clientY });
}

/* ---------------------------------------------------------------- drag and drop from panels or the computer */
let dropLane = null;
function clearDrop() { for (const l of lanes.querySelectorAll(".drop-ok")) l.classList.remove("drop-ok"); dropLane = null; }
function onDragOver(e) {
  const types = e.dataTransfer.types;
  if (!types.includes("application/x-qc") && !types.includes("Files")) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = "copy";
  const lane = laneAt(e.clientY);
  if (lane !== dropLane) { clearDrop(); dropLane = lane; if (lane) lane.classList.add("drop-ok"); }
}
function onDrop(e) {
  e.preventDefault();
  const lane = dropLane || laneAt(e.clientY);
  clearDrop();
  const at = snapTime(timeAt(e.clientX));
  const target = !lane ? null : lane.classList.contains("lane-new") ? lane.dataset.where : lane.dataset.track;
  const clipE = e.target.closest && e.target.closest(".clip");
  const onClip = clipE && S.p.clips.find((c) => c.id === clipE.dataset.clip);
  if (e.dataTransfer.files && e.dataTransfer.files.length && !e.dataTransfer.types.includes("application/x-qc")) {
    S.actions.importFiles([...e.dataTransfer.files], { at, track: target });
    return;
  }
  let data;
  try { data = JSON.parse(e.dataTransfer.getData("application/x-qc")); } catch (x) { return; }
  const fn = drops[data.kind];
  if (fn) fn(data, { at, track: target, clip: onClip });
}

/** Put a new clip at a time on a track id, "top" (new track on top), "bottom"/"audio" (new audio track) or null. */
export function dropClip(c, at, track) {
  const p = S.p;
  if (track === "top" || ((track === "bottom" || track === "audio") && trackKind(c.type) === "audio")) {
    const nt = newTrack(trackKind(c.type), trackKind(c.type) === "audio" ? `Audio ${p.tracks.filter((x) => x.kind === "audio").length + 1}` : `Track ${p.tracks.filter((x) => x.kind === "visual").length + 1}`);
    if (track === "top") p.tracks.unshift(nt); else p.tracks.push(nt);
    c.start = at; c.track = nt.id; p.clips.push(c);
    return c;
  }
  const want = p.tracks.find((x) => x.id === track);
  return placeClip(p, c, at, want && want.kind === trackKind(c.type) ? want.id : null);
}
export { newClip };
