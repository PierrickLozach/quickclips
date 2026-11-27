/* Quickcli.ps - the panels on the left: media, text, captions, elements (shapes, backgrounds,
 * ready-made blocks), transitions and looks. Click an item to add it at the playhead, or drag it
 * onto the timeline. */
import { S, ev, change, touch, select, selected, first } from "./state.js";
import { h, t as tr, tf, fmtTime, clamp } from "./util.js";
import { newClip, placeClip, end, newTrack, mediaOf, FX, clipBefore, clipsOn } from "./model.js";
import { TRANSITIONS } from "./frame.js";
import { HF_SHADERS } from "./shaders.js";
import { drops, dropClip } from "./timeline.js";
import { FILTERS } from "./inspector.js";
import { scriptToCues } from "./captions.js";
import { icon, ICONS, toast, confirmBox } from "./ui.js";
import { ensure } from "./fonts.js";
import { pickColor, applyColor } from "./autocolor.js";
import { draw as drawAI, initAI } from "./ai/panel.js";

const $ = (s) => document.querySelector(s);
let panel, tab = "media";
const dragData = (el, data) => { el.draggable = true; el.addEventListener("dragstart", (e) => { e.dataTransfer.setData("application/x-qc", JSON.stringify(data)); e.dataTransfer.effectAllowed = "copy"; }); };

export function initPanels() {
  panel = $("#panel");
  for (const b of document.querySelectorAll("#tabs button")) b.addEventListener("click", () => {
    const same = tab === b.dataset.tab && document.body.classList.contains("panel-open");
    tab = b.dataset.tab;
    for (const x of document.querySelectorAll("#tabs button")) x.classList.toggle("on", x === b);
    document.body.classList.toggle("panel-open", !same || innerWidth > 980);
    draw();
  });
  ev.on("media", () => { if (tab === "media") draw(); });
  ev.on("select", () => { if (tab === "transitions" || tab === "effects" || tab === "captions") draw(); });
  ev.on("project", (src) => { if (tab === "media" && src !== "tl-drag" && src !== "stage" && src !== "inspector") markUsed(); });
  // files dropped on the panel
  panel.addEventListener("dragover", (e) => { if (e.dataTransfer.types.includes("Files")) { e.preventDefault(); panel.classList.add("over"); } });
  panel.addEventListener("dragleave", (e) => { if (!panel.contains(e.relatedTarget)) panel.classList.remove("over"); });
  panel.addEventListener("drop", (e) => { if (!e.dataTransfer.files.length) return; e.preventDefault(); panel.classList.remove("over"); S.actions.importFiles([...e.dataTransfer.files], { library: true }); });
  registerDrops();
  initAI();
  draw();
}
export function showTab(name) { const b = document.querySelector(`#tabs button[data-tab="${name}"]`); if (b && tab !== name) b.click(); }

function draw() {
  panel.replaceChildren();
  ({ media, text, captions, elements, transitions, effects, ai: () => drawAI(panel) })[tab]();
}

/* ---------------------------------------------------------------- media */
function media() {
  panel.append(h("div.panel-title", {}, tr("Media")),
    h("div.btn-row", {}, h("button.primary", { onclick: () => $("#fileMedia").click() }, icon(ICONS.plus), tr("Add files")), recButton()),
    h("div.dropzone", {}, tr("Drop videos, sounds, pictures or subtitles here.")));
  const grid = h("div.media-grid");
  for (const m of S.p.media) grid.append(card(m));
  if (!S.p.media.length) panel.append(h("p.muted", {}, tr("Your files are opened on this device: nothing is uploaded.")));
  panel.append(grid);
  markUsed();
}
function card(m) {
  const e = S.pool.get(m.id);
  const th = h("div.th");
  if (e && e.thumbs && e.thumbs.length) { const src = e.thumbs[Math.min(e.thumbs.length - 1, 1)].img; const c = h("canvas", { width: src.width, height: src.height }); c.getContext("2d").drawImage(src, 0, 0); th.append(c); }
  else th.append(icon(m.type === "audio" ? ICONS.music : m.type === "image" ? ICONS.image : ICONS.film));
  const el = h("div.media-card" + (e && !e.ready ? ".busy" : ""), { dataset: { media: m.id }, title: m.name, tabindex: 0 }, th,
    h("div.nm", { "data-noi18n": "" }, m.name),
    m.type !== "image" ? h("span.dur", { "data-noi18n": "" }, fmtTime(m.duration).replace(/\.\d\d$/, "")) : null,
    h("button.add", { title: tr("Add at the playhead"), "aria-label": tr("Add at the playhead"), onclick: (ev2) => { ev2.stopPropagation(); addMedia(m, S.t, null); } }, icon(ICONS.plus)),
    h("button.del", { title: tr("Remove from the project"), "aria-label": tr("Remove from the project"), onclick: (ev2) => { ev2.stopPropagation(); removeMedia(m); } }, icon(ICONS.trash)));
  el.addEventListener("dblclick", () => addMedia(m, S.t, null));
  el.addEventListener("keydown", (k) => { if (k.key === "Enter") addMedia(m, S.t, null); });
  dragData(el, { kind: "media", id: m.id });
  return el;
}
function markUsed() {
  for (const el of panel.querySelectorAll(".media-card")) {
    const used = S.p.clips.some((c) => c.media === el.dataset.media);
    let dot = el.querySelector(".used");
    if (used && !dot) el.append(h("span.used", { title: tr("Used in the video") }));
    if (!used && dot) dot.remove();
  }
}
async function removeMedia(m) {
  const n = S.p.clips.filter((c) => c.media === m.id).length;
  if (n && !(await confirmBox(tr("Remove this file?"), tf(n === 1 ? "It is used by {n} clip, which will be removed too." : "It is used by {n} clips, which will be removed too.", { n }), tr("Remove"), true))) return;
  change("Remove media", () => { S.p.clips = S.p.clips.filter((c) => c.media !== m.id); S.p.media = S.p.media.filter((x) => x.id !== m.id); });
  ev.emit("media");
}
/** A clip of a media file at time `at` on a track (id, "top", "bottom" or null). */
export function addMedia(m, at, track) {
  const type = m.type === "image" ? "image" : m.type === "audio" ? "audio" : "video";
  const c = newClip(type, { media: m.id, duration: type === "image" ? 5 : m.duration, name: m.name });
  if (type === "video" && !m.hasAudio) c.muted = false;
  change("Add clip", () => { dropClip(c, at, track); });
  select(c.id);
  return c;
}

/* voice-over */
let rec = null;
function recButton() {
  if (!navigator.mediaDevices || !window.MediaRecorder) return null;
  if (rec) return h("button.btn", { onclick: stopRec }, h("span.rec", {}, h("span.dot"), tr("Stop recording")));
  return h("button.btn", { onclick: startRec, title: tr("Record your voice from the microphone, at the playhead") }, icon(ICONS.mic), tr("Record"));
}
async function startRec() {
  let stream;
  try { stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } }); }
  catch (e) { toast(tr("The microphone could not be used. Allow it in the browser's settings."), { err: true }); return; }
  const type = ["audio/webm;codecs=opus", "audio/mp4", "audio/webm", "audio/ogg"].find((x) => MediaRecorder.isTypeSupported(x)) || "";
  const mr = new MediaRecorder(stream, type ? { mimeType: type } : {});
  const chunks = [], at = S.t;
  mr.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  mr.onstop = async () => {
    stream.getTracks().forEach((x) => x.stop());
    const blob = new Blob(chunks, { type: mr.mimeType || type });
    const ext = /mp4/.test(blob.type) ? "m4a" : /ogg/.test(blob.type) ? "ogg" : "webm";
    const n = S.p.media.filter((m) => /^Voice/.test(m.name)).length + 1;
    const file = new File([blob], `Voice ${n}.${ext}`, { type: blob.type });
    rec = null; draw();
    await S.actions.importFiles([file], { at, track: "bottom" });
  };
  mr.start(250);
  rec = mr; draw();
  if (!S.playing) S.actions.play();
}
function stopRec() { if (rec) { rec.stop(); if (S.playing) S.actions.pause(); } }

/* ---------------------------------------------------------------- text */
export const TEXT_PRESETS = {
  title: { label: "Title", p: { text: "Your title", font: "Montserrat", weight: 900, size: 150, animIn: { type: "zoom-in", d: 0.6 }, animOut: { type: "fade", d: 0.4 } } },
  subtitle: { label: "Subtitle", p: { text: "A short subtitle", font: "Inter", weight: 400, size: 72, y: 0.62, animIn: { type: "rise", d: 0.6 } } },
  social: { label: "Bold social", p: { text: "WAIT FOR IT", font: "Anton", weight: 400, size: 150, uppercase: true, stroke: { color: "#000000", width: 10 }, y: 0.3, textAnim: "pop-words" } },
  paragraph: { label: "Paragraph", p: { text: "Write your text here. It wraps over several lines when it is long.", font: "Inter", weight: 400, size: 56, boxWidth: 0.6, lineHeight: 1.35, animIn: { type: "fade", d: 0.5 } } },
  name: { label: "Name tag", p: { text: "Jane Doe · Designer", font: "Inter", weight: 700, size: 54, x: 0.27, y: 0.84, align: "left", bg: { color: "#111111", opacity: 0.85, padding: 0.4, radius: 0.25 }, animIn: { type: "slide-right", d: 0.5 }, animOut: { type: "fade", d: 0.3 } } },
  quote: { label: "Quote", p: { text: "“Make it simple, but significant.”", font: "Playfair Display", weight: 400, italic: true, size: 96, boxWidth: 0.75 } },
  neon: { label: "Neon", p: { text: "Open late", font: "Lobster", weight: 400, size: 150, color: "#ffd6fb", shadow: { color: "#ff2bd0", blur: 30, x: 0, y: 0, opacity: 1 } } },
  type: { label: "Typewriter", p: { text: "Loading the story…", font: "Roboto Mono", weight: 400, size: 70, textAnim: "typewriter" } },
  hand: { label: "Handwritten", p: { text: "Summer notes", font: "Caveat", weight: 700, size: 130, color: "#ffe066" } },
  label: { label: "Label", p: { text: "CHAPTER ONE", font: "Bebas Neue", weight: 400, size: 110, letterSpacing: 8, color: "#ffd60a", animIn: { type: "wipe-right", d: 0.7 } } },
  marker: { label: "Marker", p: { text: "Hand-drawn", font: "Permanent Marker", weight: 400, size: 120, color: "#ffffff", rotation: -4 } },
  boxed: { label: "Boxed", p: { text: "New episode", font: "Poppins", weight: 700, size: 90, color: "#111111", bg: { color: "#ffd60a", opacity: 1, padding: 0.35, radius: 0.15 }, animIn: { type: "pop", d: 0.5 } } },
};
function presetDemo(p) {
  const d = h("div.demo", { "data-noi18n": "" }, tr(p.text || "").split(" ").slice(0, 3).join(" "));
  Object.assign(d.style, { fontFamily: `"${p.font}", system-ui`, fontWeight: String(p.weight || 400), fontStyle: p.italic ? "italic" : "normal", color: p.color || "#fff",
    fontSize: "17px", textTransform: p.uppercase ? "uppercase" : "none", letterSpacing: p.letterSpacing ? "1px" : "normal",
    background: p.bg && p.bg.opacity ? p.bg.color : "transparent", padding: p.bg && p.bg.opacity ? "2px 6px" : "0", borderRadius: "4px",
    textShadow: p.shadow && p.shadow.opacity ? `0 0 8px ${p.shadow.color}` : p.stroke ? "0 0 2px #000, 0 0 2px #000" : "none" });
  ensure(p.font, p.weight || 400);
  return d;
}
function text() {
  panel.append(h("div.panel-title", {}, tr("Text")), h("div.panel-sub", {}, tr("Click a style to add it at the playhead, or drag it onto the timeline.")));
  const g = h("div.preset-grid");
  for (const [k, v] of Object.entries(TEXT_PRESETS)) {
    const el = h("button.preset", { onclick: () => addText(k, S.t, null) }, h("div", {}, presetDemo(v.p), h("small", {}, tr(v.label))));
    dragData(el, { kind: "text", id: k });
    g.append(el);
  }
  panel.append(g);
}
/** A new text gets the colour that reads best on the frame behind it. Folded into its "Add text"
 *  step (undo removes the text, redo brings it back with this colour). */
async function autoColor(c, at) {
  const col = await pickColor(c, Math.max(at ?? S.t, c.start));
  if (!col || !S.p.clips.includes(c)) return;
  applyColor(c, col);
  touch();
}
export function addText(k, at, track) {
  const pr = structuredClone(TEXT_PRESETS[k].p);
  pr.text = tr(pr.text);
  const c = newClip("text", { duration: 4, ...pr });
  if (S.p.height > S.p.width) { c.size = Math.round(c.size * 0.75); c.boxWidth = Math.min(0.92, (c.boxWidth || 0.86) + 0.1); }
  ensure(c.font, c.weight);
  change("Add text", () => { dropClip(c, at, track || "top"); });
  select(c.id);
  autoColor(c, at);
  return c;
}

/* ---------------------------------------------------------------- captions */
export const CAPTION_STYLES = {
  karaoke: { label: "Karaoke", p: { font: "Montserrat", weight: 900, size: 78, uppercase: true, color: "#ffffff", highlight: "#ffd60a", stroke: { color: "#000000", width: 9 }, textAnim: "karaoke", bg: { color: "#000000", opacity: 0, padding: 0.3, radius: 0.2 } } },
  box: { label: "Highlight box", p: { font: "Poppins", weight: 700, size: 72, uppercase: false, color: "#ffffff", highlight: "#7c3aed", stroke: { color: "#000000", width: 5 }, textAnim: "highlight-box", bg: { color: "#000000", opacity: 0, padding: 0.3, radius: 0.2 } } },
  pop: { label: "Words pop", p: { font: "Anton", weight: 400, size: 96, uppercase: true, color: "#ffffff", highlight: "#ffd60a", stroke: { color: "#000000", width: 10 }, textAnim: "pop-words", bg: { color: "#000000", opacity: 0, padding: 0.3, radius: 0.2 } } },
  classic: { label: "Classic subtitles", p: { font: "Inter", weight: 700, size: 54, uppercase: false, color: "#ffffff", stroke: { color: "#000000", width: 5 }, textAnim: "none", bg: { color: "#000000", opacity: 0, padding: 0.3, radius: 0.2 } } },
  boxed: { label: "Subtitles in a box", p: { font: "Inter", weight: 400, size: 50, uppercase: false, color: "#ffffff", stroke: { color: "#000000", width: 0 }, textAnim: "none", bg: { color: "#000000", opacity: 0.72, padding: 0.35, radius: 0.18 } } },
  minimal: { label: "Minimal", p: { font: "System", weight: 400, size: 44, uppercase: false, color: "#f2f2f2", stroke: { color: "#000000", width: 0 }, shadow: { color: "#000000", blur: 10, x: 0, y: 3, opacity: 0.8 }, textAnim: "words", bg: { color: "#000000", opacity: 0, padding: 0.3, radius: 0.2 } } },
};
function captions() {
  const sel = first();
  const cap = sel && sel.type === "captions" ? sel : null;
  panel.append(h("div.panel-title", {}, tr("Captions")), h("div.panel-sub", {}, tr("Subtitles drawn into the video, with words that light up as they are spoken.")));
  panel.append(h("div.btn-row", {}, h("button.primary", { onclick: () => S.actions.importSubtitles(null) }, tr("Import SRT or VTT…")),
    h("button.btn", { onclick: () => newCaptions([], "karaoke") }, tr("Empty captions"))));
  panel.append(h("div.panel-h", {}, tr("From a script")));
  const ta = h("textarea", { rows: 5, placeholder: tr("Paste what is said in the video. It is split into captions spread over the selected clip, or over the whole video."), "data-noi18n": "" });
  panel.append(ta, h("div.btn-row", { style: { marginTop: "6px" } }, h("button.btn", { onclick: () => {
    const txt = ta.value.trim();
    if (!txt) { ta.focus(); return; }
    const s = first();
    const span = s && s.type !== "captions" ? { a: s.start, d: s.duration } : { a: 0, d: Math.max(3, S.p.clips.reduce((x, c) => Math.max(x, end(c)), 0)) };
    newCaptions(scriptToCues(txt, span.d), "karaoke", span.a, span.d);
    ta.value = "";
  } }, tr("Make captions"))));
  panel.append(h("div.panel-h", {}, cap ? tr("Style of the selected captions") : tr("Styles")));
  const g = h("div.preset-grid");
  for (const [k, v] of Object.entries(CAPTION_STYLES)) {
    const demo = presetDemo({ ...v.p, text: tr("Words light up"), color: v.p.color });
    g.append(h("button.preset", { onclick: () => { if (cap) change("Caption style", () => Object.assign(cap, structuredClone(v.p))); else newCaptions([], k); } }, h("div", {}, demo, h("small", {}, tr(v.label)))));
  }
  panel.append(g);
}
/** A captions clip from cues (times from its start). */
export function newCaptions(cues, style = "karaoke", at = null, dur = null) {
  const D = S.p.clips.reduce((x, c) => Math.max(x, end(c)), 0);
  const start = at ?? (cues.length ? 0 : S.t);
  const duration = dur ?? (cues.length ? Math.max(...cues.map((q) => q.e)) : Math.max(3, D - start || 10));
  const c = newClip("captions", { duration, cues, name: tr("Captions"), ...structuredClone(CAPTION_STYLES[style].p) });
  if (S.p.height > S.p.width) { c.y = 0.7; c.boxWidth = 0.86; }
  if (!cues.length) c.cues = [{ s: 0, e: Math.min(2, duration), text: tr("New caption") }];
  ensure(c.font, c.weight);
  change("Add captions", () => { dropClip(c, start, "top"); });
  select(c.id);
  S.openSection && S.openSection("captions");
  return c;
}

/* ---------------------------------------------------------------- elements */
const SHAPES = { rect: "Rectangle", round: "Rounded", ellipse: "Circle", triangle: "Triangle", star: "Star", arrow: "Arrow" };
const BACKGROUNDS = {
  black: ["#000000", ""], white: ["#ffffff", ""], night: ["#0f172a", ""], sunset: ["#ff5f6d", "#ffc371"], ocean: ["#2193b0", "#6dd5ed"],
  purple: ["#7f00ff", "#e100ff"], mint: ["#43e97b", "#38f9d7"], dusk: ["#2c3e50", "#fd746c"], peach: ["#ffecd2", "#fcb69f"],
};
export const BLOCKS = {
  lower: { label: "Lower third", make: (at) => [
    newClip("shape", { start: at, duration: 5, shape: "rect", w: 0.42, h: 0.12, x: 0.25, y: 0.82, fill: "#ff5236", fill2: "#ff8a3d", angle: 90, corner: 0.2, animIn: { type: "wipe-right", d: 0.5 }, animOut: { type: "fade", d: 0.3 } }),
    newClip("text", { start: at + 0.2, duration: 4.8, text: tr("Your name"), font: "Montserrat", weight: 900, size: 58, x: 0.25, y: 0.805, align: "left", boxWidth: 0.4, animIn: { type: "slide-right", d: 0.5 }, animOut: { type: "fade", d: 0.3 } }),
    newClip("text", { start: at + 0.35, duration: 4.65, text: tr("What you do"), font: "Inter", weight: 400, size: 34, x: 0.25, y: 0.855, align: "left", boxWidth: 0.4, animIn: { type: "slide-right", d: 0.5 }, animOut: { type: "fade", d: 0.3 } }),
  ] },
  title: { label: "Title card", make: (at) => [
    newClip("shape", { start: at, duration: 4, shape: "rect", w: 1, h: 1, fill: "#0f172a", fill2: "#3d63dd", angle: 135 }),
    newClip("text", { start: at + 0.2, duration: 3.6, text: tr("Big announcement"), font: "Montserrat", weight: 900, size: 140, y: 0.46, animIn: { type: "zoom-in", d: 0.6 }, animOut: { type: "fade", d: 0.4 } }),
    newClip("text", { start: at + 0.5, duration: 3.3, text: tr("Coming this summer"), font: "Inter", weight: 400, size: 56, y: 0.6, color: "#c7d2fe", animIn: { type: "rise", d: 0.6 }, animOut: { type: "fade", d: 0.4 } }),
  ] },
  subscribe: { label: "Subscribe", make: (at) => [
    newClip("shape", { start: at, duration: 3.5, shape: "rect", w: 0.2, h: 0.09, x: 0.82, y: 0.86, fill: "#e5322d", corner: 0.5, animIn: { type: "pop", d: 0.5 }, animOut: { type: "zoom-out", d: 0.3 } }),
    newClip("text", { start: at, duration: 3.5, text: tr("SUBSCRIBE"), font: "Montserrat", weight: 900, size: 46, x: 0.82, y: 0.86, animIn: { type: "pop", d: 0.5 }, animOut: { type: "zoom-out", d: 0.3 } }),
  ] },
  progress: { label: "Progress bar", make: (at, D) => [
    newClip("shape", { start: 0, duration: Math.max(2, D || 10), shape: "rect", w: 1, h: 0.012, y: 0.994, fill: "#ff5236", fill2: "#ffd60a", angle: 90, animIn: { type: "wipe-right", d: Math.max(2, D || 10) } }),
  ] },
  cta: { label: "Call to action", make: (at) => [
    newClip("text", { start: at, duration: 4, text: tr("Link in bio ↓"), font: "Poppins", weight: 700, size: 84, y: 0.75, color: "#111111", bg: { color: "#ffffff", opacity: 1, padding: 0.35, radius: 0.5 }, animIn: { type: "bounce", d: 0.8 }, animOut: { type: "fade", d: 0.3 } }),
  ] },
  quote: { label: "Quote card", make: (at) => [
    newClip("shape", { start: at, duration: 5, shape: "rect", w: 1, h: 1, fill: "#fdf6e3", fill2: "", angle: 0 }),
    newClip("text", { start: at + 0.3, duration: 4.7, text: tr("“The best way to get started is to quit talking and begin doing.”"), font: "Playfair Display", weight: 400, italic: true, size: 80, color: "#1f2937", boxWidth: 0.7, lineHeight: 1.3, animIn: { type: "fade", d: 0.8 } }),
    newClip("text", { start: at + 1, duration: 4, text: tr("— Walt Disney"), font: "Inter", weight: 700, size: 40, color: "#6b7280", y: 0.72, animIn: { type: "fade", d: 0.6 } }),
  ] },
  endcard: { label: "End card", make: (at) => [
    newClip("shape", { start: at, duration: 5, shape: "rect", w: 1, h: 1, fill: "#111827", fill2: "#000000", angle: 180 }),
    newClip("text", { start: at + 0.2, duration: 4.8, text: tr("Thanks for watching"), font: "Montserrat", weight: 900, size: 110, y: 0.42, animIn: { type: "rise", d: 0.6 } }),
    newClip("shape", { start: at + 0.6, duration: 4.4, shape: "rect", w: 0.28, h: 0.26, x: 0.33, y: 0.68, fill: "#ffffff22", corner: 0.1, strokeColor: "#ffffff66", strokeWidth: 3, animIn: { type: "pop", d: 0.5 } }),
    newClip("shape", { start: at + 0.75, duration: 4.25, shape: "rect", w: 0.28, h: 0.26, x: 0.67, y: 0.68, fill: "#ffffff22", corner: 0.1, strokeColor: "#ffffff66", strokeWidth: 3, animIn: { type: "pop", d: 0.5 } }),
  ] },
};
function elements() {
  panel.append(h("div.panel-title", {}, tr("Elements")));
  panel.append(h("div.panel-h", {}, tr("Ready-made blocks")));
  const b = h("div.preset-grid");
  for (const [k, v] of Object.entries(BLOCKS)) { const el = h("button.preset", { onclick: () => addBlock(k, S.t) }, h("div", {}, h("b", {}, tr(v.label)))); dragData(el, { kind: "block", id: k }); b.append(el); }
  panel.append(b);
  panel.append(h("div.panel-h", {}, tr("Shapes")));
  const g = h("div.preset-grid");
  for (const [k, v] of Object.entries(SHAPES)) { const el = h("button.preset", { onclick: () => addShape(k, S.t, null) }, h("div", {}, shapeIcon(k), h("small", {}, tr(v)))); dragData(el, { kind: "shape", id: k }); g.append(el); }
  panel.append(g);
  panel.append(h("div.panel-h", {}, tr("Backgrounds")));
  const bg = h("div.fx-grid");
  for (const [k, [a, b2]] of Object.entries(BACKGROUNDS)) {
    const sw = h("div.sw"); sw.style.background = b2 ? `linear-gradient(135deg, ${a}, ${b2})` : a;
    const el = h("button.fx-item", { onclick: () => addBackground(k, S.t), title: tr("Behind everything, as long as the video") }, sw);
    dragData(el, { kind: "background", id: k });
    bg.append(el);
  }
  panel.append(bg);
}
function shapeIcon(k) {
  const d = { rect: "M4 6h16v12H4z", round: "M8 6h8a4 4 0 0 1 4 4v4a4 4 0 0 1-4 4H8a4 4 0 0 1-4-4v-4a4 4 0 0 1 4-4z", ellipse: "M12 5a7 7 0 1 0 0 14 7 7 0 0 0 0-14z", triangle: "M12 4l9 16H3z", star: "M12 3l2.7 6 6.3.6-4.8 4.3 1.4 6.3L12 17l-5.6 3.2 1.4-6.3L3 9.6 9.3 9z", arrow: "M3 10h11V6l7 6-7 6v-4H3z" }[k];
  const s = icon(d); s.style.width = "28px"; s.style.height = "28px"; return s;
}
export function addShape(k, at, track) {
  const c = newClip("shape", { duration: 5, shape: k === "round" ? "rect" : k, corner: k === "round" ? 0.4 : 0, w: k === "ellipse" || k === "star" ? 0.2 * (S.p.height / S.p.width) : 0.3, h: k === "arrow" ? 0.12 : 0.2, fill: k === "arrow" ? "#ffd60a" : "#ffffff" });
  change("Add shape", () => { dropClip(c, at, track || "top"); });
  select(c.id);
  return c;
}
export function addBackground(k, at) {
  const [a, b] = BACKGROUNDS[k];
  const D = S.p.clips.reduce((x, c) => Math.max(x, end(c)), 0);
  const c = newClip("shape", { duration: Math.max(3, D || 5), shape: "rect", w: 1.002, h: 1.002, fill: a, fill2: b, angle: 135, name: tr("Background") });
  change("Add background", () => {
    // a track of its own under every visual track
    const nt = newTrack("visual", tr("Background"));
    const i = S.p.tracks.findIndex((x) => x.kind === "audio");
    S.p.tracks.splice(i < 0 ? S.p.tracks.length : i, 0, nt);
    c.start = 0; c.track = nt.id; S.p.clips.push(c);
  });
  select(c.id);
}
export function addBlock(k, at) {
  const D = S.p.clips.reduce((x, c) => Math.max(x, end(c)), 0);
  const clips = BLOCKS[k].make(at, D);
  const vertical = S.p.height > S.p.width;
  change("Add block", () => {
    // each part on its own new track, the first part at the back
    for (const c of clips) {
      if (vertical && c.type === "text") c.size = Math.round(c.size * 0.7);
      const nt = newTrack("visual", tr(BLOCKS[k].label));
      S.p.tracks.unshift(nt);
      c.track = nt.id; S.p.clips.push(c);
      if (c.type === "text") ensure(c.font, c.weight);
    }
  });
  select(clips.map((c) => c.id));
}

/* ---------------------------------------------------------------- transitions */
let trDur = 0.8;
function transitions() {
  const sel = selected().filter((c) => c.type !== "audio");
  panel.append(h("div.panel-title", {}, tr("Transitions")),
    h("div.panel-sub", {}, sel.length ? tr("Click one to play it at the start of the selected clip.") : tr("Select a clip, then click a transition, or drag a transition onto a clip.")));
  const dur = h("input", { type: "range", min: 0.2, max: 3, step: 0.1, value: trDur, "aria-label": tr("Duration") });
  const lab = h("span.unit", { "data-noi18n": "" }, trDur.toFixed(1) + " s");
  dur.oninput = () => { trDur = +dur.value; lab.textContent = trDur.toFixed(1) + " s"; };
  panel.append(h("div.row", {}, h("label", {}, tr("Duration")), h("div.ctl", {}, dur), lab));
  const grid = h("div.tr-grid");
  const cur = sel.length === 1 && sel[0].tr ? sel[0].tr.type : null;
  for (const [k, v] of Object.entries(TRANSITIONS)) {
    const sw = h("div.sw" + (HF_SHADERS.includes(k) ? ".hf" : ""));
    const el = h("button.tr-item" + (cur === k ? ".on" : ""), { title: tr(v) + (HF_SHADERS.includes(k) ? " – HyperFrames" : ""), onclick: () => applyTransition(k, sel) }, sw, tr(v));
    dragData(el, { kind: "transition", id: k });
    grid.append(el);
  }
  panel.append(grid);
  panel.append(h("div.btn-row", { style: { marginTop: "12px" } },
    h("button.btn", { onclick: () => everyCut() }, tr("Cross-fade every cut")),
    sel.some((c) => c.tr) && h("button.btn", { onclick: () => change("Remove transition", () => { for (const c of sel) c.tr = null; }) }, tr("Remove"))));
  panel.append(h("p.muted.small", {}, tr("Transitions marked HF come from HyperFrames, HeyGen's open-source video framework.")));
}
function targetClips(sel) {
  if (sel.length) return sel;
  // the clip under the playhead on the front-most track
  for (const tr2 of S.p.tracks) { if (tr2.kind !== "visual") continue; const c = S.p.clips.find((x) => x.track === tr2.id && S.t >= x.start && S.t < end(x)); if (c) return [c]; }
  return [];
}
function applyTransition(k, sel) {
  const list = targetClips(sel).filter((c) => c.type !== "audio");
  if (!list.length) { toast(tr("Select a clip first.")); return; }
  change("Transition", () => { for (const c of list) c.tr = { type: k, d: Math.min(trDur, c.duration) }; });
  draw();
}
function everyCut() {
  let n = 0;
  change("Transitions", () => { for (const c of S.p.clips) if (c.type !== "audio" && clipBefore(S.p, c)) { c.tr = { type: "fade", d: Math.min(trDur, c.duration) }; n++; } });
  toast(n ? tf(n === 1 ? "{n} cut now cross-fades." : "{n} cuts now cross-fade.", { n }) : tr("There is no cut between two clips on the same track."));
}

/* ---------------------------------------------------------------- effects */
function effects() {
  const sel = selected().filter((c) => c.type !== "audio");
  panel.append(h("div.panel-title", {}, tr("Looks")), h("div.panel-sub", {}, sel.length ? tr("Click a look to apply it to the selected clips.") : tr("Select clips, then click a look, or drag a look onto a clip.")));
  const g = h("div.fx-grid");
  for (const [k, v] of Object.entries(FILTERS)) {
    const sw = h("div.sw"); sw.style.filter = cssPreview(v.fx);
    const el = h("button.fx-item", { onclick: () => applyLook(k, sel) }, sw, tr(v.label));
    dragData(el, { kind: "look", id: k });
    g.append(el);
  }
  panel.append(g);
  panel.append(h("div.panel-h", {}, tr("Quick animations")));
  const a = h("div.btn-row");
  for (const [k, label] of [["fade", "Fade in and out"], ["zoom-in", "Zoom in"], ["slide-up", "Slide up"], ["pop", "Pop"], ["blur", "Blur in"], ["none", "No animation"]]) {
    a.append(h("button.btn", { onclick: () => { const list = targetClips(sel); if (!list.length) return toast(tr("Select a clip first.")); change("Animation", () => { for (const c of list) if (c.type !== "audio") { c.animIn = { type: k, d: 0.5 }; c.animOut = { type: k === "none" ? "none" : "fade", d: 0.4 }; } }); } }, tr(label)));
  }
  panel.append(a);
  panel.append(h("div.panel-h", {}, tr("Slow zoom (Ken Burns)")));
  panel.append(h("div.btn-row", {}, h("button.btn", { onclick: () => kenBurns(sel, 1, 1.15) }, tr("Zoom in slowly")), h("button.btn", { onclick: () => kenBurns(sel, 1.15, 1) }, tr("Zoom out slowly"))));
}
function cssPreview(fx) {
  const o = [];
  if (fx.grayscale) o.push(`grayscale(${fx.grayscale})`);
  if (fx.sepia) o.push(`sepia(${fx.sepia})`);
  if (fx.invert) o.push(`invert(${fx.invert})`);
  if (fx.saturation) o.push(`saturate(${1 + fx.saturation})`);
  if (fx.contrast) o.push(`contrast(${1 + fx.contrast})`);
  if (fx.brightness) o.push(`brightness(${1 + fx.brightness * 0.5})`);
  if (fx.hue) o.push(`hue-rotate(${fx.hue}deg)`);
  if (fx.temperature) o.push(`sepia(${Math.max(0, fx.temperature) * 0.4}) hue-rotate(${fx.temperature < 0 ? 20 : 0}deg)`);
  if (fx.blur) o.push(`blur(${fx.blur}px)`);
  return o.join(" ") || "none";
}
function applyLook(k, sel) {
  const list = targetClips(sel).filter((c) => c.type !== "audio");
  if (!list.length) { toast(tr("Select a clip first.")); return; }
  change("Look", () => { for (const c of list) c.fx = { ...FX, ...FILTERS[k].fx }; });
}
function kenBurns(sel, a, b) {
  const list = targetClips(sel).filter((c) => c.type === "video" || c.type === "image");
  if (!list.length) { toast(tr("Select a video or a picture first.")); return; }
  change("Slow zoom", () => { for (const c of list) { c.kf.scale = [{ t: 0, v: a * c.scale, e: "linear" }, { t: c.duration, v: b * c.scale, e: "linear" }]; } });
}

/* ---------------------------------------------------------------- what can be dropped on the timeline */
function registerDrops() {
  drops.media = (d, o) => { const m = S.p.media.find((x) => x.id === d.id); if (m) addMedia(m, o.at, o.track); };
  drops.text = (d, o) => addText(d.id, o.at, o.track);
  drops.shape = (d, o) => addShape(d.id, o.at, o.track);
  drops.block = (d, o) => addBlock(d.id, o.at);
  drops.background = (d, o) => addBackground(d.id, o.at);
  drops.transition = (d, o) => { if (o.clip && o.clip.type !== "audio") { change("Transition", () => { o.clip.tr = { type: d.id, d: Math.min(trDur, o.clip.duration) }; }); select(o.clip.id); } else toast(tr("Drop the transition on a clip.")); };
  drops.look = (d, o) => { if (o.clip && o.clip.type !== "audio") { change("Look", () => { o.clip.fx = { ...FX, ...FILTERS[d.id].fx }; }); select(o.clip.id); } else toast(tr("Drop the look on a clip.")); };
}
