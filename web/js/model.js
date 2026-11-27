/* Quickcli.ps - the project: tracks, clips, media, markers; queries and undo history.
 *
 * Times are in seconds. A clip shows from `start` for `duration` seconds; video and audio clips
 * read their media from `in` (offset into the file) at `speed`. Positions are fractions of the
 * frame (x 0.5, y 0.5 = centre); sizes of text are in pixels of the project frame.
 * Tracks are listed top to bottom: the first visual track is drawn in front.
 * The same model is written as a HyperFrames composition (data-start, data-duration,
 * data-track-index, data-media-start, data-playback-rate, data-volume…): see hyperframes.js. */
import { uid, clamp, ease } from "./util.js";

export const SIZES = [
  { id: "16:9", w: 1920, h: 1080, label: "Landscape 16:9 (YouTube)" },
  { id: "9:16", w: 1080, h: 1920, label: "Vertical 9:16 (TikTok, Reels, Shorts)" },
  { id: "1:1", w: 1080, h: 1080, label: "Square 1:1" },
  { id: "4:5", w: 1080, h: 1350, label: "Portrait 4:5 (Instagram)" },
  { id: "4k", w: 3840, h: 2160, label: "4K 16:9" },
  { id: "21:9", w: 2560, h: 1080, label: "Cinema 21:9" },
];
export const FPS = [24, 25, 30, 50, 60];

export const FX = { brightness: 0, contrast: 0, saturation: 0, hue: 0, temperature: 0, tint: 0, blur: 0, grayscale: 0, sepia: 0, invert: 0, vignette: 0, grain: 0 };
/** Properties that can have keyframes, with their range (for the inspector). */
export const ANIMATABLE = {
  x: { min: -1, max: 2, step: 0.001 }, y: { min: -1, max: 2, step: 0.001 }, scale: { min: 0, max: 10, step: 0.01 },
  rotation: { min: -3600, max: 3600, step: 0.1 }, opacity: { min: 0, max: 1, step: 0.01 }, volume: { min: 0, max: 4, step: 0.01 },
  blur: { min: 0, max: 100, step: 0.1 },
};

export function newProject(size = SIZES[0], name = "Untitled video") {
  const now = Date.now();
  return {
    format: "quickclips", version: 1, id: uid("p"), name, created: now, modified: now,
    width: size.w, height: size.h, fps: 30, background: "#000000",
    tracks: [newTrack("visual", "Track 1")],
    clips: [], media: [], markers: [],
  };
}
export const newTrack = (kind = "visual", name) => ({ id: uid("t"), kind, name: name || (kind === "audio" ? "Audio" : "Track"), hidden: false, muted: false, locked: false });

const visualDefaults = () => ({
  x: 0.5, y: 0.5, scale: 1, rotation: 0, opacity: 1, flipH: false, flipV: false, fit: "contain",
  crop: { l: 0, t: 0, r: 0, b: 0 }, radius: 0, blend: "normal", fx: { ...FX }, chroma: null,
  kf: {}, animIn: { type: "none", d: 0.5 }, animOut: { type: "none", d: 0.5 }, tr: null,
});
const audioDefaults = () => ({ volume: 1, fadeIn: 0, fadeOut: 0, muted: false });
export const TEXT_DEFAULTS = {
  text: "Your title", font: "Inter", weight: 700, italic: false, size: 120, color: "#ffffff", align: "center",
  lineHeight: 1.15, letterSpacing: 0, uppercase: false, boxWidth: 0.86,
  stroke: { color: "#000000", width: 0 }, shadow: { color: "#000000", blur: 0, x: 0, y: 6, opacity: 0.6 },
  bg: { color: "#000000", opacity: 0, padding: 0.3, radius: 0.25 },
  textAnim: "none", highlight: "#ffd60a",
};

export function newClip(type, props = {}) {
  const base = { id: uid("c"), type, track: null, start: 0, duration: 5, name: "" };
  if (type === "video") return { ...base, ...visualDefaults(), ...audioDefaults(), in: 0, speed: 1, media: null, ...props };
  if (type === "audio") return { ...base, ...audioDefaults(), kf: {}, in: 0, speed: 1, media: null, ...props };
  if (type === "image") return { ...base, ...visualDefaults(), media: null, ...props };
  if (type === "text") return { ...base, ...visualDefaults(), ...structuredClone(TEXT_DEFAULTS), ...props };
  if (type === "captions") return { ...base, ...visualDefaults(), ...structuredClone(TEXT_DEFAULTS), size: 72, y: 0.84, textAnim: "karaoke", text: "", cues: [], stroke: { color: "#000000", width: 8 }, ...props };
  if (type === "shape") return { ...base, ...visualDefaults(), shape: "rect", w: 0.4, h: 0.25, fill: "#ffffff", fill2: "", angle: 90, strokeColor: "#000000", strokeWidth: 0, corner: 0, ...props };
  throw new Error("unknown clip type " + type);
}

/* ---------------------------------------------------------------- queries */
export const trackKind = (type) => (type === "audio" ? "audio" : "visual");
export const end = (c) => c.start + c.duration;
export const mediaOf = (p, c) => p.media.find((m) => m.id === c.media);
export const trackOf = (p, c) => p.tracks.find((tr) => tr.id === c.track);
export const clipById = (p, id) => p.clips.find((c) => c.id === id);
export const clipsOn = (p, trackId) => p.clips.filter((c) => c.track === trackId).sort((a, b) => a.start - b.start);
export function duration(p) {
  let d = 0;
  for (const c of p.clips) d = Math.max(d, end(c));
  return d;
}
/** Position in the media file of timeline time t (seconds). */
export const mediaTime = (c, t) => (c.in || 0) + (t - c.start) * (c.speed || 1);
/** Longest duration the clip can have from its current in-point (media clips end with their file). */
export function maxDuration(p, c) {
  if (c.type !== "video" && c.type !== "audio") return Infinity;
  const m = mediaOf(p, c);
  return m && m.duration ? Math.max(0.04, (m.duration - (c.in || 0)) / (c.speed || 1)) : Infinity;
}
/** The clip just before c on its track, when it ends exactly where c starts (a cut). */
export function clipBefore(p, c, fps = p.fps) {
  return clipsOn(p, c.track).find((o) => o !== c && Math.abs(end(o) - c.start) < 0.5 / fps) || null;
}
export function isFree(p, trackId, start, dur, ignore = []) {
  return !p.clips.some((c) => c.track === trackId && !ignore.includes(c.id) && c.start < start + dur - 1e-6 && end(c) > start + 1e-6);
}

/** Place a new clip: on the given track when that spot is free, else on another track of the same kind,
 *  else on a new track (visual tracks are added on top, audio tracks at the bottom). */
export function placeClip(p, clip, at = 0, trackId = null) {
  clip.start = Math.max(0, at);
  const kind = trackKind(clip.type);
  const tracks = p.tracks.filter((tr) => tr.kind === kind && !tr.locked);
  const want = trackId && tracks.find((tr) => tr.id === trackId);
  let tr = want && isFree(p, want.id, clip.start, clip.duration) ? want : null;
  // titles, captions and shapes go in front (the top track, or a new one above it); pictures and
  // videos on the lowest track free at that time; sounds on the first free audio track
  const overlay = clip.type === "text" || clip.type === "captions" || clip.type === "shape";
  if (!tr && !want) tr = overlay ? (tracks[0] && isFree(p, tracks[0].id, clip.start, clip.duration) && p.tracks.indexOf(tracks[0]) === p.tracks.findIndex((x) => x.kind === "visual") ? tracks[0] : null)
    : (kind === "audio" ? tracks : tracks.slice().reverse()).find((x) => isFree(p, x.id, clip.start, clip.duration)) || null;
  if (!tr) {
    tr = newTrack(kind, kind === "audio" ? `Audio ${p.tracks.filter((x) => x.kind === "audio").length + 1}` : `Track ${p.tracks.filter((x) => x.kind === "visual").length + 1}`);
    if (kind === "audio") p.tracks.push(tr);
    else {
      const i = want ? p.tracks.indexOf(want) : p.tracks.findIndex((x) => x.kind === "visual");
      p.tracks.splice(Math.max(0, i), 0, tr);
    }
  }
  clip.track = tr.id;
  p.clips.push(clip);
  return clip;
}

/** Split a clip at timeline time t: the clip keeps the left part, the returned copy is the right part. */
export function splitClip(p, c, t) {
  if (t <= c.start + 0.02 || t >= end(c) - 0.02) return null;
  const right = structuredClone(c);
  right.id = uid("c");
  const left = t - c.start;
  right.start = t;
  right.duration = c.duration - left;
  if (c.type === "video" || c.type === "audio") right.in = (c.in || 0) + left * (c.speed || 1);
  c.duration = left;
  // keyframes: each part keeps its own, both get the value at the cut
  for (const [k, list] of Object.entries(c.kf || {})) {
    if (!list.length) continue;
    const v = valueAt(c, k, left, c[k]);
    c.kf[k] = list.filter((x) => x.t < left).concat([{ t: left, v, e: "linear" }]);
    right.kf[k] = [{ t: 0, v, e: "linear" }].concat(list.filter((x) => x.t > left).map((x) => ({ ...x, t: x.t - left })));
  }
  if (c.type === "captions") {
    right.cues = c.cues.filter((q) => q.e > left).map((q) => ({ ...q, s: Math.max(0, q.s - left), e: q.e - left, words: q.words && q.words.map((w) => ({ ...w, s: w.s - left, e: w.e - left })) }));
    c.cues = c.cues.filter((q) => q.s < left).map((q) => ({ ...q, e: Math.min(q.e, left) }));
  }
  c.fadeOut = 0; right.fadeIn = 0;
  if (c.animOut) { right.animOut = c.animOut; c.animOut = { type: "none", d: 0.5 }; }
  if (right.animIn) right.animIn = { type: "none", d: 0.5 };
  right.tr = null;
  p.clips.push(right);
  return right;
}

/** Remove a clip; with ripple, later clips on its track move left to close the gap. */
export function deleteClip(p, c, ripple = false) {
  p.clips = p.clips.filter((x) => x !== c);
  if (ripple) for (const o of p.clips) if (o.track === c.track && o.start >= end(c) - 1e-6) o.start -= c.duration;
}

/** Drop tracks left empty (keeps at least one visual track). */
export function tidyTracks(p) {
  const used = new Set(p.clips.map((c) => c.track));
  p.tracks = p.tracks.filter((tr) => used.has(tr.id));
  if (!p.tracks.some((x) => x.kind === "visual")) p.tracks.unshift(newTrack("visual", "Track 1"));
  // visual tracks first, audio tracks below them
  p.tracks.sort((a, b) => (a.kind === b.kind ? 0 : a.kind === "visual" ? -1 : 1));
}

/* ---------------------------------------------------------------- keyframes */
/** Value of property k at time rel (seconds from the clip's start): its keyframes, else the static value. */
export function valueAt(c, k, rel, base) {
  const list = c.kf && c.kf[k];
  if (!list || !list.length) return base;
  if (rel <= list[0].t) return list[0].v;
  const last = list[list.length - 1];
  if (rel >= last.t) return last.v;
  for (let i = 0; i < list.length - 1; i++) {
    const a = list[i], b = list[i + 1];
    if (rel >= a.t && rel <= b.t) return a.v + (b.v - a.v) * ease(b.e || "linear", (rel - a.t) / Math.max(1e-6, b.t - a.t));
  }
  return base;
}
export function keyAt(c, k, rel, fps) {
  return (c.kf[k] || []).find((x) => Math.abs(x.t - rel) < 0.5 / fps) || null;
}
/** Set property k at time rel: the keyframe there when it exists; a new keyframe when the property
 *  already has some; else the static value. */
export function setAnimated(c, k, rel, v, fps) {
  c.kf ||= {};
  const list = c.kf[k];
  if (list && list.length) {
    const kf = keyAt(c, k, rel, fps);
    if (kf) kf.v = v;
    else { list.push({ t: rel, v, e: "inout" }); list.sort((a, b) => a.t - b.t); }
  } else c[k] = v;
}
export function toggleKey(c, k, rel, fps) {
  c.kf ||= {};
  const list = (c.kf[k] ||= []);
  const kf = keyAt(c, k, rel, fps);
  if (kf) { list.splice(list.indexOf(kf), 1); if (!list.length) delete c.kf[k]; }
  else {
    const v = valueAt(c, k, rel, c[k]);
    if (!list.length) c[k] = v;
    list.push({ t: clamp(rel, 0, c.duration), v, e: "inout" });
    list.sort((a, b) => a.t - b.t);
  }
}

/* ---------------------------------------------------------------- undo */
export class History {
  constructor(get, set, onChange) { this.get = get; this.set = set; this.onChange = onChange; this.undo$ = []; this.redo$ = []; this.open = null; }
  snapshot() { return JSON.stringify(this.get()); }
  /** Run fn as one undoable step. */
  run(label, fn) {
    const before = this.open ? null : this.snapshot();
    const r = fn();
    if (before !== null) this.commitFrom(before, label);
    return r;
  }
  begin() { if (!this.open) this.open = this.snapshot(); }
  end(label) { if (!this.open) return; const b = this.open; this.open = null; this.commitFrom(b, label); }
  commitFrom(before, label) {
    const now = this.snapshot();
    if (now === before) return false;
    this.undo$.push({ json: before, label });
    if (this.undo$.length > 300) this.undo$.shift();
    this.redo$ = [];
    this.onChange("edit", label);
    return true;
  }
  undo() { const s = this.undo$.pop(); if (!s) return; this.redo$.push({ json: this.snapshot(), label: s.label }); this.set(JSON.parse(s.json)); this.onChange("undo", s.label); }
  redo() { const s = this.redo$.pop(); if (!s) return; this.undo$.push({ json: this.snapshot(), label: s.label }); this.set(JSON.parse(s.json)); this.onChange("redo", s.label); }
  reset() { this.undo$ = []; this.redo$ = []; this.open = null; }
}
