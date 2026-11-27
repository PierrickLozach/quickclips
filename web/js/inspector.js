/* Quickcli.ps - the properties of the selected clip (or of the video when nothing is selected).
 * Every change is one undoable step; properties with a ◆ button can have keyframes: with keyframes,
 * a change at the playhead adds or moves the keyframe there. */
import { S, ev, change, touch, begin, end as endStep, selected, first, seek } from "./state.js";
import { h, clamp, t as tr, tf, fmtTime, parseTime, download, safeName } from "./util.js";
import { valueAt, setAnimated, toggleKey, keyAt, maxDuration, mediaOf, isFree, newTrack, trackKind, end, SIZES, FPS, FX, newClip, placeClip, TEXT_DEFAULTS } from "./model.js";
import { ANIMS, TRANSITIONS } from "./frame.js";
import { families, weightsOf, ensure } from "./fonts.js";
import { icon, ICONS, toast } from "./ui.js";
import { toSRT, toVTT, parseSubtitles } from "./captions.js";
import { HF_SHADERS } from "./shaders.js";
import { pickColor, applyColor, LIGHT } from "./autocolor.js";

const $ = (s) => document.querySelector(s);
let root, refreshers = [], openSecs = new Set(["clip", "transform", "text", "audio", "captions", "project", "shape", "style"]), lastKey = "";
const COLORS = { video: "var(--c-video)", image: "var(--c-image)", text: "var(--c-text)", captions: "var(--c-captions)", shape: "var(--c-shape)", audio: "var(--c-audio)" };
const NAMES = { video: "Video", image: "Picture", text: "Text", captions: "Captions", shape: "Shape", audio: "Sound" };

export function initInspector() {
  root = $("#inspector");
  ev.on("select", () => build());
  ev.on("project", (src) => { if (src === "inspector") return; if (src === "stage" || src === "tl-drag" || src === "inspector-done") refresh(); else build(); });
  let pending = false;
  ev.on("time", () => { if (pending) return; pending = true; requestAnimationFrame(() => { pending = false; refresh(); }); });
  S.openSection = (id) => { openSecs.add(id); build(); const d = root.querySelector(`details[data-id="${id}"]`); if (d) { d.open = true; d.scrollIntoView({ block: "nearest" }); } };
  S.focusText = () => { const ta = root.querySelector("#insText"); if (ta) { ta.focus(); ta.select(); } };
}
function refresh() { for (const f of refreshers) try { f(); } catch (e) {} }

/* ---------------------------------------------------------------- controls */
const rel = (c) => clamp(S.t - c.start, 0, c.duration);
function apply(label, fn) { begin(); fn(); touch("inspector"); S.pendingLabel = label; }
function done(label) { endStep(label || S.pendingLabel || "Edit"); touch("inspector-done"); }

function sec(id, title, kids, { reset = null } = {}) {
  const d = h("details.sec", { dataset: { id }, open: openSecs.has(id) });
  d.addEventListener("toggle", () => { if (d.open) openSecs.add(id); else openSecs.delete(id); });
  const sum = h("summary", {}, h("span", {}, title));
  if (reset) sum.append(h("button.reset", { onclick: (e) => { e.preventDefault(); change("Reset", reset); } }, tr("Reset")));
  d.append(sum, h("div.sec-body", {}, kids));
  return d;
}
function row(label, ...ctl) {
  ctl = ctl.filter(Boolean);
  const last = ctl[ctl.length - 1];
  const kf = last && last.classList && last.classList.contains("kf") ? ctl.pop() : h("span");
  return h("div.row", {}, h("label", {}, label), h("div.ctl", {}, ...ctl), kf);
}

/** A number with a slider. o: {min, max, step, unit, mul (shown = value × mul), kf: property, label for undo} */
function num(c, label, get, set, o = {}) {
  const mul = o.mul || 1, step = o.step || 1;
  const show = (v) => Math.round(v * mul / step) * step;
  // min/max are in the clip's units (0-2 for a volume of 0-200 %); slider and box show them times mul
  const shown = (v) => (v === undefined ? undefined : Math.round(v * mul * 1000) / 1000);
  const slider = o.slider === false ? null : h("input", { type: "range", min: shown(o.min), max: shown(o.max), step, "aria-label": label });
  const box = h("input", { type: "number", min: o.smin ?? shown(o.min), max: o.smax ?? shown(o.max), step, "aria-label": label });
  const read = () => { const v = get(); if (document.activeElement !== box) box.value = show(v); if (slider && document.activeElement !== slider) slider.value = show(v); };
  const write = (v, from) => { if (!isFinite(v)) return; apply(o.undo || label, () => set(v / mul)); if (from !== box) box.value = show(v / mul); if (slider && from !== slider) slider.value = v; };
  if (slider) { slider.addEventListener("input", () => write(+slider.value, slider)); slider.addEventListener("change", () => done(o.undo || label)); }
  box.addEventListener("input", () => { if (box.value !== "") write(+box.value, box); });
  box.addEventListener("change", () => done(o.undo || label));
  read(); refreshers.push(read);
  const parts = [slider, box, o.unit ? h("span.unit", {}, o.unit) : null].filter(Boolean);
  if (o.kf) parts.push(kfButton(c, o.kf));
  return row(label, ...parts);
}
/** An animatable property of a clip (keyframes at the playhead). */
function anim(c, label, k, o) {
  return num(c, label, () => valueAt(c, k, rel(c), k === "blur" ? c.fx.blur : c[k]), (v) => {
    if (k === "blur" && !(c.kf.blur && c.kf.blur.length)) c.fx.blur = v; else setAnimated(c, k, rel(c), v, S.p.fps);
  }, { ...o, kf: k });
}
function kfButton(c, k) {
  const b = h("button.kf", { title: tr("Keyframe at the playhead"), "aria-label": tr("Keyframe at the playhead") }, icon(ICONS.diamond));
  const read = () => { const list = (c.kf && c.kf[k]) || []; b.classList.toggle("has", list.length > 0); b.classList.toggle("on", !!keyAt(c, k, rel(c), S.p.fps)); };
  b.onclick = () => change("Keyframe", () => { if (k === "blur" && !(c.kf.blur && c.kf.blur.length)) c.blur = c.fx.blur; toggleKey(c, k, rel(c), S.p.fps); if (k === "blur") c.fx.blur = c.blur ?? c.fx.blur; });
  read(); refreshers.push(read);
  return b;
}
function color(label, get, set, undo = label) {
  const i = h("input", { type: "color", "aria-label": label });
  const read = () => { i.value = get() || "#000000"; };
  i.addEventListener("input", () => apply(undo, () => set(i.value)));
  i.addEventListener("change", () => done(undo));
  read(); refreshers.push(read);
  return i;
}
function select_(label, options, get, set, undo = label) {
  const s = h("select", { "aria-label": label }, options.map(([v, l, noi]) => h("option", noi ? { value: v, "data-noi18n": "" } : { value: v }, l)));
  const read = () => { s.value = String(get()); };
  s.addEventListener("change", () => { change(undo, () => set(s.value)); });
  read(); refreshers.push(read);
  return s;
}
function check(label, get, set, undo = label) {
  const i = h("input", { type: "checkbox" });
  const read = () => { i.checked = !!get(); };
  i.addEventListener("change", () => change(undo, () => set(i.checked)));
  read(); refreshers.push(read);
  return h("label.check", {}, i, label);
}
function seg(options, get, set, undo) {
  const wrap = h("div.seg");
  const read = () => { for (const b of wrap.children) b.classList.toggle("on", b.dataset.v === String(get())); };
  for (const [v, l, title] of options) wrap.append(h("button", { dataset: { v }, title: title || "", onclick: () => change(undo, () => set(v)) }, l));
  read(); refreshers.push(read);
  return wrap;
}
function timeBox(get, set, undo) {
  const i = h("input", { type: "text", "data-noi18n": "", spellcheck: "false", style: { width: "84px" } });
  const read = () => { if (document.activeElement !== i) i.value = fmtTime(get()); };
  i.addEventListener("change", () => { const v = parseTime(i.value); if (isFinite(v)) change(undo, () => set(v)); read(); });
  read(); refreshers.push(read);
  return i;
}

/* ---------------------------------------------------------------- build */
export function build() {
  if (!root || !S.p) return;
  const st = root.scrollTop;
  refreshers = [];
  root.replaceChildren();
  const sel = selected();
  if (!sel.length) { buildProject(); root.scrollTop = st; return; }
  if (sel.length > 1) { buildMany(sel); return; }
  const c = sel[0];
  const key = c.id;
  root.append(h("div.ins-head", {}, h("span.chip", { style: { background: COLORS[c.type] } }), h("span.ttl", {}, tr(NAMES[c.type])),
    h("button.ico", { title: tr("Delete"), "aria-label": tr("Delete"), onclick: () => S.actions.del(false) }, icon(ICONS.trash)),
    h("button.btn.done", { onclick: () => { document.body.classList.remove("ins-open"); } }, tr("Done"))));
  const m = mediaOf(S.p, c);
  if (m) root.append(h("div.empty-ins", { style: { padding: "8px 12px 0" }, "data-noi18n": "" }, m.name));
  root.append(clipSection(c));
  if (c.type === "text") root.append(textSection(c), styleSection(c));
  if (c.type === "captions") root.append(captionsSection(c), textSection(c, true), styleSection(c));
  if (c.type === "shape") root.append(shapeSection(c));
  if (c.type !== "audio") root.append(transformSection(c));
  if (c.type === "video" || c.type === "image") root.append(cropSection(c));
  if (c.type === "video" || c.type === "audio") root.append(audioSection(c));
  if (c.type !== "audio") root.append(colorSection(c), animSection(c), transitionSection(c));
  if (c.type === "video" || c.type === "image") root.append(keySection(c));
  if (key === lastKey) root.scrollTop = st;
  lastKey = key;
}

function fixOverlap(c) {
  if (isFree(S.p, c.track, c.start, c.duration, [c.id])) return;
  const kind = trackKind(c.type);
  const free = S.p.tracks.find((x) => x.kind === kind && !x.locked && isFree(S.p, x.id, c.start, c.duration, [c.id]));
  if (free) { c.track = free.id; return; }
  const nt = newTrack(kind, kind === "audio" ? "Audio" : "Track");
  S.p.tracks.splice(kind === "audio" ? S.p.tracks.length : 0, 0, nt);
  c.track = nt.id;
}

function clipSection(c) {
  const kids = [];
  if (c.type !== "text") kids.push(row(tr("Name"), (() => { const i = h("input", { type: "text", value: c.name || "", "data-noi18n": "", "aria-label": tr("Name") }); i.addEventListener("change", () => change("Rename", () => { c.name = i.value; })); return i; })()));
  kids.push(row(tr("Start"), timeBox(() => c.start, (v) => { c.start = Math.max(0, v); fixOverlap(c); }, "Move")));
  kids.push(row(tr("Duration"), timeBox(() => c.duration, (v) => { c.duration = clamp(v, 0.04, maxDuration(S.p, c)); fixOverlap(c); }, "Duration")));
  if (c.type === "video" || c.type === "audio") {
    kids.push(num(c, tr("Speed"), () => c.speed || 1, (v) => {
      const old = c.speed || 1; v = clamp(v, 0.1, 10);
      c.speed = v; c.duration = clamp((c.duration * old) / v, 0.04, maxDuration(S.p, c));
    }, { min: 0.1, max: 4, smax: 10, step: 0.05, unit: "×", undo: "Speed" }));
    kids.push(row(tr("Start in file"), timeBox(() => c.in || 0, (v) => { const m = mediaOf(S.p, c); c.in = clamp(v, 0, Math.max(0, (m ? m.duration : 1e9) - 0.05)); c.duration = Math.min(c.duration, maxDuration(S.p, c)); }, "Trim")));
    if (c.type === "video") kids.push(h("div.btn-row", {}, h("button.btn", { onclick: () => S.actions.freeze(), title: tr("The picture at the playhead stays still for 2 seconds") }, tr("Freeze frame (2 s)"))));
  }
  return sec("clip", tr("Clip"), kids);
}

function transformSection(c) {
  const W = S.p.width, H = S.p.height;
  const kids = [
    anim(c, tr("Position X"), "x", { min: -0.5, max: 1.5, step: 1, mul: W, unit: "px", undo: "Move" }),
    anim(c, tr("Position Y"), "y", { min: -0.5, max: 1.5, step: 1, mul: H, unit: "px", undo: "Move" }),
    anim(c, tr("Scale"), "scale", { min: 0, max: 4, smax: 2000, step: 1, mul: 100, unit: "%", undo: "Resize" }),
    anim(c, tr("Rotation"), "rotation", { min: -180, max: 180, smin: -3600, smax: 3600, step: 1, unit: "°", undo: "Rotate" }),
    anim(c, tr("Opacity"), "opacity", { min: 0, max: 1, step: 1, mul: 100, unit: "%", undo: "Opacity" }),
  ];
  // the slider ranges for x/y are in pixels
  for (const r of kids.slice(0, 2)) { const s = r.querySelector("input[type=range]"); s.min = -0.5 * (r === kids[0] ? W : H); s.max = 1.5 * (r === kids[0] ? W : H); }
  if (c.type === "video" || c.type === "image") kids.push(row(tr("Fit"), select_(tr("Fit"), [["contain", tr("Fit inside the frame")], ["cover", tr("Fill the frame (crop)")], ["fill", tr("Stretch to the frame")], ["none", tr("Original size")]], () => c.fit, (v) => { c.fit = v; }, "Fit")));
  kids.push(row(tr("Flip"), check(tr("Horizontal"), () => c.flipH, (v) => { c.flipH = v; }, "Flip"), check(tr("Vertical"), () => c.flipV, (v) => { c.flipV = v; }, "Flip")));
  kids.push(num(c, tr("Round corners"), () => c.radius || 0, (v) => { c.radius = v; }, { min: 0, max: 1, step: 1, mul: 100, unit: "%", undo: "Round corners" }));
  kids.push(row(tr("Blend"), select_(tr("Blend"), [["normal", tr("Normal")], ["screen", tr("Screen")], ["multiply", tr("Multiply")], ["add", tr("Add (lighten)")], ["lighten", tr("Lighten")]], () => c.blend || "normal", (v) => { c.blend = v; }, "Blend")));
  kids.push(h("div.btn-row", {},
    h("button.btn", { onclick: () => change("Centre", () => { setAnimated(c, "x", rel(c), 0.5, S.p.fps); setAnimated(c, "y", rel(c), 0.5, S.p.fps); }) }, tr("Centre")),
    (c.type === "video" || c.type === "image") && h("button.btn", { onclick: () => change("Fill the frame", () => { c.fit = "cover"; c.scale = 1; c.x = 0.5; c.y = 0.5; c.rotation = 0; }) }, tr("Fill the frame")),
    h("button.btn", { onclick: () => change("Remove keyframes", () => { c.kf = {}; }), title: tr("Remove all the keyframes of this clip") }, tr("No keyframes"))));
  return sec("transform", tr("Position and size"), kids, { reset: () => { Object.assign(c, { x: 0.5, y: 0.5, scale: 1, rotation: 0, opacity: 1, flipH: false, flipV: false, radius: 0, blend: "normal" }); c.kf = {}; } });
}

function cropSection(c) {
  const side = (k, label) => num(c, label, () => c.crop[k], (v) => { c.crop[k] = clamp(v, 0, 0.95 - (k === "l" ? c.crop.r : k === "r" ? c.crop.l : k === "t" ? c.crop.b : c.crop.t)); }, { min: 0, max: 0.9, step: 1, mul: 100, unit: "%", undo: "Crop" });
  return sec("crop", tr("Crop"), [side("l", tr("Left")), side("r", tr("Right")), side("t", tr("Top")), side("b", tr("Bottom"))], { reset: () => { c.crop = { l: 0, t: 0, r: 0, b: 0 }; } });
}

export const FILTERS = {
  none: { label: "Original", fx: {} },
  bw: { label: "Black and white", fx: { grayscale: 1, contrast: 0.15 } },
  noir: { label: "Noir", fx: { grayscale: 1, contrast: 0.5, brightness: -0.1, vignette: 0.6 } },
  vintage: { label: "Vintage", fx: { sepia: 0.45, contrast: -0.08, saturation: -0.2, vignette: 0.45, grain: 0.25 } },
  warm: { label: "Warm", fx: { temperature: 0.45, saturation: 0.1 } },
  cool: { label: "Cool", fx: { temperature: -0.45, tint: -0.1 } },
  vivid: { label: "Vivid", fx: { saturation: 0.45, contrast: 0.15 } },
  faded: { label: "Faded", fx: { contrast: -0.3, brightness: 0.08, saturation: -0.25 } },
  cinema: { label: "Cinematic", fx: { contrast: 0.25, saturation: -0.1, temperature: -0.15, vignette: 0.35 } },
  dream: { label: "Dreamy", fx: { brightness: 0.1, contrast: -0.15, saturation: 0.15, blur: 1.5 } },
  vhs: { label: "VHS", fx: { saturation: 0.25, contrast: 0.1, grain: 0.6, hue: -6, vignette: 0.3 } },
  invert: { label: "Negative", fx: { invert: 1 } },
};
function colorSection(c) {
  const f = (k, label, o = {}) => num(c, label, () => c.fx[k] || 0, (v) => { c.fx[k] = v; }, { min: -1, max: 1, step: 1, mul: 100, undo: label, ...o });
  return sec("color", tr("Colour and effects"), [
    row(tr("Look"), select_(tr("Look"), Object.entries(FILTERS).map(([k, v]) => [k, tr(v.label)]), () => lookOf(c), (v) => { c.fx = { ...FX, ...FILTERS[v].fx }; }, "Look")),
    f("brightness", tr("Brightness")), f("contrast", tr("Contrast")), f("saturation", tr("Saturation")),
    f("temperature", tr("Warmth")), f("tint", tr("Tint")),
    num(c, tr("Hue"), () => c.fx.hue || 0, (v) => { c.fx.hue = v; }, { min: -180, max: 180, step: 1, unit: "°", undo: "Hue" }),
    anim(c, tr("Blur"), "blur", { min: 0, max: 60, smax: 100, step: 0.5, unit: "px", undo: "Blur" }),
    f("vignette", tr("Vignette"), { min: 0 }), f("grain", tr("Film grain"), { min: 0 }),
    f("grayscale", tr("Black and white"), { min: 0 }), f("sepia", tr("Sepia"), { min: 0 }), f("invert", tr("Negative"), { min: 0 }),
  ], { reset: () => { c.fx = { ...FX }; if (c.kf) delete c.kf.blur; } });
}
export function lookOf(c) {
  for (const [k, v] of Object.entries(FILTERS)) if (Object.keys(FX).every((x) => Math.abs((c.fx[x] || 0) - (v.fx[x] || 0)) < 1e-6)) return k;
  return "";
}

function keySection(c) {
  const ck = () => c.chroma || (c.chroma = { on: false, color: "#00ff00", similarity: 0.4, smoothness: 0.1 });
  return sec("chroma", tr("Green screen"), [
    row(tr("Remove"), check(tr("Remove a colour (green or blue screen)"), () => c.chroma && c.chroma.on, (v) => { ck().on = v; }, "Green screen")),
    row(tr("Colour"), color(tr("Colour"), () => ck().color, (v) => { ck().color = v; ck().on = true; }, "Green screen"),
      h("button.btn", { onclick: () => change("Green screen", () => { ck().color = "#00ff00"; ck().on = true; }) }, tr("Green")),
      h("button.btn", { onclick: () => change("Green screen", () => { ck().color = "#0047bb"; ck().on = true; }) }, tr("Blue"))),
    num(c, tr("Strength"), () => ck().similarity, (v) => { ck().similarity = v; }, { min: 0, max: 1, step: 1, mul: 100, unit: "%", undo: "Green screen" }),
    num(c, tr("Soft edge"), () => ck().smoothness, (v) => { ck().smoothness = v; }, { min: 0, max: 1, step: 1, mul: 100, unit: "%", undo: "Green screen" }),
  ]);
}

function animSection(c) {
  const opts = Object.entries(ANIMS).map(([k, v]) => [k, tr(v.label)]);
  const one = (which, label) => [
    row(label, select_(label, opts, () => c[which].type, (v) => { c[which] = { type: v, d: c[which].d || 0.5 }; }, "Animation")),
    num(c, tr("Duration"), () => c[which].d, (v) => { c[which].d = clamp(v, 0.05, c.duration); }, { min: 0.1, max: Math.max(0.2, Math.min(5, c.duration)), step: 0.05, unit: "s", undo: "Animation" }),
  ];
  return sec("anim", tr("Animation"), [...one("animIn", tr("In")), ...one("animOut", tr("Out"))], { reset: () => { c.animIn = { type: "none", d: 0.5 }; c.animOut = { type: "none", d: 0.5 }; } });
}

function transitionSection(c) {
  const opts = [["", tr("None")], ...Object.entries(TRANSITIONS).map(([k, v]) => [k, tr(v) + (HF_SHADERS.includes(k) ? " (HyperFrames)" : "")])];
  return sec("transition", tr("Transition into this clip"), [
    row(tr("Type"), select_(tr("Type"), opts, () => (c.tr ? c.tr.type : ""), (v) => { c.tr = v ? { type: v, d: c.tr ? c.tr.d : Math.min(0.8, c.duration) } : null; }, "Transition")),
    c.tr && num(c, tr("Duration"), () => c.tr.d, (v) => { c.tr.d = clamp(v, 0.1, c.duration); }, { min: 0.1, max: Math.max(0.2, Math.min(4, c.duration)), step: 0.05, unit: "s", undo: "Transition" }),
    h("p.muted.small", { style: { margin: 0 } }, tr("Plays at the cut with the clip just before on the same track, or from nothing at the start.")),
  ].filter(Boolean));
}

function audioSection(c) {
  const m = mediaOf(S.p, c);
  if (c.type === "video" && m && !m.hasAudio) return sec("audio", tr("Sound"), [h("p.muted", { style: { margin: 0 } }, tr("This video has no sound."))]);
  return sec("audio", tr("Sound"), [
    num(c, tr("Volume"), () => valueAt(c, "volume", rel(c), c.volume), (v) => setAnimated(c, "volume", rel(c), v, S.p.fps), { min: 0, max: 2, smax: 400, step: 1, mul: 100, unit: "%", kf: "volume", undo: "Volume" }),
    num(c, tr("Fade in"), () => c.fadeIn || 0, (v) => { c.fadeIn = clamp(v, 0, c.duration); }, { min: 0, max: Math.min(10, c.duration), step: 0.1, unit: "s", undo: "Fade" }),
    num(c, tr("Fade out"), () => c.fadeOut || 0, (v) => { c.fadeOut = clamp(v, 0, c.duration); }, { min: 0, max: Math.min(10, c.duration), step: 0.1, unit: "s", undo: "Fade" }),
    row(tr("Mute"), check(tr("No sound from this clip"), () => c.muted, (v) => { c.muted = v; }, "Mute")),
    c.type === "video" && h("div.btn-row", {}, h("button.btn", { onclick: () => S.actions.detach() }, tr("Separate the sound"))),
  ].filter(Boolean));
}

/* ---------------------------------------------------------------- text */
const WORDANIM = [["none", "None"], ["typewriter", "Typewriter"], ["words", "Word by word"], ["pop-words", "Words pop in"], ["karaoke", "Karaoke (spoken word in colour)"], ["highlight-box", "Highlight box"]];
function textSection(c, captions = false) {
  const kids = [];
  if (!captions) {
    const ta = h("textarea", { id: "insText", rows: 3, "aria-label": tr("Text"), "data-noi18n": "", spellcheck: "true" });
    ta.value = c.text;
    ta.addEventListener("input", () => apply("Edit text", () => { c.text = ta.value; }));
    ta.addEventListener("change", () => done("Edit text"));
    refreshers.push(() => { if (document.activeElement !== ta) ta.value = c.text; });
    kids.push(ta);
  }
  const fams = families();
  kids.push(row(tr("Font"), select_(tr("Font"), fams.map((f) => [f, f, true]), () => c.font, (v) => { c.font = v; const ws = weightsOf(v); if (!ws.includes(c.weight)) c.weight = ws.reduce((a, b) => (Math.abs(b - c.weight) < Math.abs(a - c.weight) ? b : a)); ensure(v, c.weight); }, "Font")));
  kids.push(row(tr("Weight"), select_(tr("Weight"), weightsOf(c.font).map((w) => [String(w), w <= 400 ? tr("Regular") : w <= 700 ? tr("Bold") : tr("Black")]), () => c.weight, (v) => { c.weight = +v; ensure(c.font, +v); }, "Font")));
  kids.push(num(c, tr("Size"), () => c.size, (v) => { c.size = clamp(v, 4, 2000); }, { min: 12, max: 400, smax: 2000, step: 1, unit: "px", undo: "Text size" }));
  const auto = h("button.btn.auto", { title: tr("The colour that reads best on this frame"), onclick: async () => {
    auto.disabled = true;
    try {
      const col = (await pickColor(c, S.t, { force: true })) || null;
      if (col) change("Text colour", () => applyColor(c, col)); else toast(tr("This colour already reads well here."));
    } finally { auto.disabled = false; }
  } }, tr("Auto"));
  kids.push(row(tr("Colour"), color(tr("Colour"), () => c.color, (v) => { c.color = v; }, "Text colour"), auto,
    seg([["left", "⟸", tr("Left")], ["center", "≡", tr("Centre")], ["right", "⟹", tr("Right")]], () => c.align, (v) => { c.align = v; }, "Align")));
  kids.push(row(tr("Style"), check(tr("Italic"), () => c.italic, (v) => { c.italic = v; }, "Italic"), check(tr("Capitals"), () => c.uppercase, (v) => { c.uppercase = v; }, "Capitals")));
  kids.push(row(tr("Words"), select_(tr("Words"), WORDANIM.map(([k, l]) => [k, tr(l)]), () => c.textAnim || "none", (v) => { c.textAnim = v; }, "Word animation")));
  kids.push(row(tr("Highlight"), color(tr("Highlight"), () => c.highlight, (v) => { c.highlight = v; }, "Highlight colour")));
  return sec("text", captions ? tr("Caption style") : tr("Text"), kids);
}
function styleSection(c) {
  return sec("style", tr("Outline, shadow, box"), [
    num(c, tr("Line spacing"), () => c.lineHeight, (v) => { c.lineHeight = v; }, { min: 0.7, max: 2.5, step: 0.05, undo: "Line spacing" }),
    num(c, tr("Letter spacing"), () => c.letterSpacing || 0, (v) => { c.letterSpacing = v; }, { min: -10, max: 40, step: 0.5, unit: "px", undo: "Letter spacing" }),
    num(c, tr("Text width"), () => c.boxWidth, (v) => { c.boxWidth = clamp(v, 0, 1); }, { min: 0, max: 1, step: 1, mul: 100, unit: "%", undo: "Text width" }),
    row(tr("Outline"), color(tr("Outline"), () => c.stroke.color, (v) => { c.stroke.color = v; if (!c.stroke.width) c.stroke.width = 4; }, "Outline")),
    num(c, tr("Thickness"), () => c.stroke.width, (v) => { c.stroke.width = v; }, { min: 0, max: 30, step: 0.5, unit: "px", undo: "Outline" }),
    row(tr("Shadow"), color(tr("Shadow"), () => c.shadow.color, (v) => { c.shadow.color = v; if (!c.shadow.blur) c.shadow.blur = 12; }, "Shadow")),
    num(c, tr("Shadow blur"), () => c.shadow.blur, (v) => { c.shadow.blur = v; }, { min: 0, max: 60, step: 1, unit: "px", undo: "Shadow" }),
    num(c, tr("Shadow distance"), () => c.shadow.y, (v) => { c.shadow.y = v; }, { min: -40, max: 40, step: 1, unit: "px", undo: "Shadow" }),
    num(c, tr("Shadow opacity"), () => c.shadow.opacity, (v) => { c.shadow.opacity = v; }, { min: 0, max: 1, step: 1, mul: 100, unit: "%", undo: "Shadow" }),
    row(tr("Box"), color(tr("Box"), () => c.bg.color, (v) => { c.bg.color = v; if (!c.bg.opacity) c.bg.opacity = 0.8; }, "Box")),
    num(c, tr("Box opacity"), () => c.bg.opacity, (v) => { c.bg.opacity = v; }, { min: 0, max: 1, step: 1, mul: 100, unit: "%", undo: "Box" }),
    num(c, tr("Box padding"), () => c.bg.padding, (v) => { c.bg.padding = v; }, { min: 0, max: 1.5, step: 1, mul: 100, unit: "%", undo: "Box" }),
    num(c, tr("Box corners"), () => c.bg.radius, (v) => { c.bg.radius = v; }, { min: 0, max: 1, step: 1, mul: 100, unit: "%", undo: "Box" }),
  ], { reset: () => { const d = structuredClone(TEXT_DEFAULTS); Object.assign(c, { lineHeight: d.lineHeight, letterSpacing: 0, boxWidth: d.boxWidth, stroke: d.stroke, shadow: d.shadow, bg: d.bg }); } });
}

/* ---------------------------------------------------------------- captions */
function captionsSection(c) {
  const list = h("div.cues");
  const draw = () => {
    list.replaceChildren();
    c.cues.forEach((q, i) => {
      const ta = h("textarea", { rows: 2, "data-noi18n": "", "aria-label": tr("Caption text") });
      ta.value = q.text;
      ta.addEventListener("input", () => apply("Edit caption", () => { q.text = ta.value; q.words = null; }));
      ta.addEventListener("change", () => done("Edit caption"));
      ta.addEventListener("focus", () => seek(c.start + q.s + 0.01));
      const tbox = (k) => { const i2 = h("input", { type: "text", "data-noi18n": "", value: fmtTime(c.start + q[k]) }); i2.addEventListener("change", () => { const v = parseTime(i2.value); if (isFinite(v)) change("Caption time", () => { q[k] = clamp(v - c.start, 0, c.duration); if (q.e <= q.s) q.e = Math.min(c.duration, q.s + 0.3); q.words = null; c.cues.sort((a, b) => a.s - b.s); }); }); return i2; };
      const el = h("div.cue", { dataset: { i } }, h("div.tm", {}, tbox("s"), "→", tbox("e")),
        h("button.ico", { title: tr("Delete this caption"), "aria-label": tr("Delete this caption"), onclick: () => change("Delete caption", () => { c.cues.splice(i, 1); }) }, icon(ICONS.trash)), ta);
      list.append(el);
    });
  };
  draw();
  refreshers.push(() => { const r = S.t - c.start; for (const el of list.children) { const q = c.cues[+el.dataset.i]; el.classList.toggle("now", !!q && r >= q.s && r < q.e); } });
  const addCue = () => change("Add caption", () => {
    const r = clamp(S.t - c.start, 0, Math.max(0, c.duration - 0.5));
    const next = c.cues.find((q) => q.s > r);
    c.cues.push({ s: r, e: Math.min(c.duration, next ? next.s : r + 2, r + 2), text: tr("New caption") });
    c.cues.sort((a, b) => a.s - b.s);
  });
  const dl = (fmt) => {
    const cues = c.cues.map((q) => ({ s: c.start + q.s, e: c.start + q.e, text: q.text }));
    download(new Blob([fmt === "srt" ? toSRT(cues) : toVTT(cues)], { type: "text/plain" }), safeName(S.p.name) + "." + fmt);
  };
  return sec("captions", tf("Captions ({n})", { n: c.cues.length }), [
    h("div.btn-row", {}, h("button.btn", { onclick: addCue }, tr("+ Caption at the playhead")),
      h("button.btn", { onclick: () => S.actions.importSubtitles(c) }, tr("Import SRT/VTT…"))),
    list,
    h("div.btn-row", {}, h("button.btn", { onclick: () => dl("srt") }, tr("Download .srt")), h("button.btn", { onclick: () => dl("vtt") }, tr("Download .vtt"))),
  ]);
}

/* ---------------------------------------------------------------- shapes */
function shapeSection(c) {
  return sec("shape", tr("Shape"), [
    row(tr("Shape"), select_(tr("Shape"), [["rect", tr("Rectangle")], ["ellipse", tr("Ellipse")], ["triangle", tr("Triangle")], ["star", tr("Star")], ["arrow", tr("Arrow")]], () => c.shape, (v) => { c.shape = v; }, "Shape")),
    num(c, tr("Width"), () => c.w, (v) => { c.w = clamp(v, 0.001, 4); }, { min: 0.01, max: 1.5, step: 1, mul: 100, unit: "%", undo: "Shape size" }),
    num(c, tr("Height"), () => c.h, (v) => { c.h = clamp(v, 0.001, 4); }, { min: 0.01, max: 1.5, step: 1, mul: 100, unit: "%", undo: "Shape size" }),
    c.shape === "rect" && num(c, tr("Corners"), () => c.corner || 0, (v) => { c.corner = v; }, { min: 0, max: 1, step: 1, mul: 100, unit: "%", undo: "Corners" }),
    row(tr("Fill"), color(tr("Fill"), () => c.fill, (v) => { c.fill = v; }, "Fill"),
      check(tr("Gradient"), () => !!c.fill2, (v) => { c.fill2 = v ? (c.fill2 || "#ff8a3d") : ""; }, "Gradient")),
    c.fill2 && row(tr("To"), color(tr("To"), () => c.fill2, (v) => { c.fill2 = v; }, "Gradient")),
    c.fill2 && num(c, tr("Angle"), () => c.angle || 0, (v) => { c.angle = v; }, { min: 0, max: 360, step: 1, unit: "°", undo: "Gradient" }),
    row(tr("Outline"), color(tr("Outline"), () => c.strokeColor, (v) => { c.strokeColor = v; if (!c.strokeWidth) c.strokeWidth = 6; }, "Outline")),
    num(c, tr("Thickness"), () => c.strokeWidth || 0, (v) => { c.strokeWidth = v; }, { min: 0, max: 60, step: 1, unit: "px", undo: "Outline" }),
  ].filter(Boolean));
}

/* ---------------------------------------------------------------- several clips, the project */
function buildMany(sel) {
  root.append(h("div.ins-head", {}, h("span.ttl", {}, tf("{n} clips selected", { n: sel.length }))));
  const vis = sel.filter((c) => c.type !== "audio");
  const kids = [
    h("div.btn-row", {}, h("button.btn", { onclick: () => S.actions.del(false) }, tr("Delete")), h("button.btn", { onclick: () => S.actions.duplicate() }, tr("Duplicate"))),
  ];
  if (vis.length) kids.push(row(tr("Look"), select_(tr("Look"), Object.entries(FILTERS).map(([k, v]) => [k, tr(v.label)]), () => (new Set(vis.map(lookOf)).size === 1 ? lookOf(vis[0]) : ""), (v) => { for (const c of vis) c.fx = { ...FX, ...FILTERS[v].fx }; }, "Look")));
  if (vis.length) kids.push(row(tr("Transition"), select_(tr("Transition"), [["", tr("None")], ...Object.entries(TRANSITIONS).map(([k, v]) => [k, tr(v)])], () => (vis[0].tr ? vis[0].tr.type : ""), (v) => { for (const c of vis) c.tr = v ? { type: v, d: Math.min(0.8, c.duration) } : null; }, "Transition")));
  const snd = sel.filter((c) => c.type === "video" || c.type === "audio");
  if (snd.length) kids.push(num(null, tr("Volume"), () => snd[0].volume, (v) => { for (const c of snd) c.volume = v; }, { min: 0, max: 2, step: 1, mul: 100, unit: "%", undo: "Volume" }));
  root.append(sec("many", tr("Selected clips"), kids));
}

function buildProject() {
  const p = S.p;
  root.append(h("div.ins-head", {}, h("span.ttl", {}, tr("Video")), h("button.btn.done", { onclick: () => { document.body.classList.remove("ins-open"); } }, tr("Done"))));
  const sizeOpts = SIZES.map((s) => [s.id, `${tr(s.label)} – ${s.w}×${s.h}`]).concat([["custom", tr("Custom size")]]);
  const cur = () => (SIZES.find((s) => s.w === p.width && s.h === p.height) || { id: "custom" }).id;
  const dims = (k) => { const i = h("input", { type: "number", min: 16, max: 7680, step: 2, value: p[k], "aria-label": k === "width" ? tr("Width") : tr("Height") }); i.addEventListener("change", () => { const v = clamp(Math.round(+i.value / 2) * 2, 16, 7680); S.actions.resize(k === "width" ? v : p.width, k === "height" ? v : p.height); }); refreshers.push(() => { if (document.activeElement !== i) i.value = p[k]; }); return i; };
  root.append(sec("project", tr("Video"), [
    row(tr("Size"), select_(tr("Size"), sizeOpts, cur, (v) => { const s = SIZES.find((x) => x.id === v); if (s) S.actions.resize(s.w, s.h, true); })),
    h("div.row.two", {}, h("label", {}, tr("Pixels")), h("div.ctl", {}, dims("width"), "×", dims("height")), h("span")),
    row(tr("Frame rate"), select_(tr("Frame rate"), FPS.map((f) => [String(f), tf("{n} frames a second", { n: f })]), () => p.fps, (v) => { p.fps = +v; }, "Frame rate")),
    row(tr("Background"), color(tr("Background"), () => p.background, (v) => { p.background = v; }, "Background")),
    h("p.muted.small", { style: { margin: 0 } }, tf("{n} clips · {d} long", { n: p.clips.length, d: fmtTime(p.clips.reduce((d, c) => Math.max(d, end(c)), 0)) })),
  ]));
  const range = S.inPt !== null || S.outPt !== null;
  root.append(sec("range", tr("Export range"), [
    h("p.muted.small", { style: { margin: 0 } }, tr("Press I and O on the timeline to export only a part of the video.")),
    range && h("p", { style: { margin: 0 } }, `${fmtTime(S.inPt ?? 0)} → ${fmtTime(S.outPt ?? end({ start: 0, duration: p.clips.reduce((d, c) => Math.max(d, end(c)), 0) }))}`),
    range && h("div.btn-row", {}, h("button.btn", { onclick: () => { S.inPt = S.outPt = null; touch(); } }, tr("Export the whole video"))),
  ].filter(Boolean)));
  root.append(h("div.empty-ins", {}, tr("Select a clip on the timeline or in the preview to change it.")));
}
