/* Quickcli.ps AI studio - pictures and clips taken from the project to give to a model:
 * the frame at the playhead, the first or last frame of a clip, a clip as an MP4 (what you see,
 * effects included). All made in this browser. */
import { S } from "../state.js";
import { Renderer } from "../render.js";
import { end, mediaOf } from "../model.js";
import { ensureProject } from "../fonts.js";
import { exportVideo } from "../export.js";
import { FrameReader } from "../media.js";

const canvasOf = (w, h) => Object.assign(document.createElement("canvas"), { width: w, height: h });
const toBlob = (c, type = "image/png", q = 0.92) => new Promise((res) => c.toBlob(res, type, q));

/** A project with only the clips given (and the media they use), for a picture or a video of them. */
function solo(clips) {
  const p = structuredClone(S.p);
  const ids = new Set(clips.map((c) => c.id));
  p.clips = p.clips.filter((c) => ids.has(c.id));
  p.media = p.media.filter((m) => p.clips.some((c) => c.media === m.id));
  return p;
}
const even = (x) => Math.max(2, Math.round(x / 2) * 2);
/** Size of a picture for a model: the project's shape, its longest side at most max. */
export function sizeFor(max = 1280, p = S.p) {
  const s = Math.min(1, max / Math.max(p.width, p.height));
  return { w: even(p.width * s), h: even(p.height * s) };
}

/** The picture at time t: the whole frame, or only some clips (clips). Returns a PNG or JPEG Blob. */
export async function frameAt(t, { clips = null, max = 1280, type = "image/png", w, h } = {}) {
  const p = clips ? solo(clips) : structuredClone(S.p);
  const sz = w && h ? { w, h } : sizeFor(max, p);
  const c = canvasOf(sz.w, sz.h);
  const r = new Renderer(c, () => p, S.pool, { maxSide: Math.max(sz.w, sz.h) });
  try {
    await ensureProject(p);
    await r.renderAt(Math.max(0, t));
    return await toBlob(c, type);
  } finally { await r.close(); }
}
/** First or last frame of a clip, as it looks in the video (its effects and position included). */
export const firstFrame = (c, o = {}) => frameAt(c.start + 0.001, { clips: [c], ...o });
export const lastFrame = (c, o = {}) => frameAt(Math.max(c.start, end(c) - 1 / S.p.fps), { clips: [c], ...o });

/** A clip as an MP4 of its own length (what you see: crop, effects, speed), for video-to-video. */
export async function clipVideo(c, { short = 720, maxSeconds = 30, onProgress } = {}) {
  const p = solo([c]);
  const s = short / Math.min(p.width, p.height);
  const len = Math.min(c.duration, maxSeconds);
  return exportVideo(p, S.pool, { format: "mp4", w: even(p.width * Math.min(1, s)), h: even(p.height * Math.min(1, s)), fps: Math.min(30, p.fps), quality: "medium", from: c.start, to: c.start + len }, onProgress || (() => {}));
}
/** The original file of a media clip, when a provider takes the file itself. */
export async function sourceFile(c) {
  const m = mediaOf(S.p, c), e = m && S.pool.get(m.id);
  return e ? e.blob : null;
}
/** Resize/re-encode a picture the user picked (models take JPEG/PNG of limited size). */
export async function normalizeImage(blob, { max = 1536, type = "image/png" } = {}) {
  const img = await createImageBitmap(blob);
  const s = Math.min(1, max / Math.max(img.width, img.height));
  const c = canvasOf(even(img.width * s), even(img.height * s));
  c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
  return toBlob(c, type);
}
/** A picture cropped/padded to an exact size (some models want the frame at their output size). */
export async function fitImage(blob, w, h, { type = "image/png", mode = "cover" } = {}) {
  const img = await createImageBitmap(blob);
  const c = canvasOf(w, h), g = c.getContext("2d");
  const s = mode === "cover" ? Math.max(w / img.width, h / img.height) : Math.min(w / img.width, h / img.height);
  g.fillStyle = "#000"; g.fillRect(0, 0, w, h);
  g.drawImage(img, (w - img.width * s) / 2, (h - img.height * s) / 2, img.width * s, img.height * s);
  return toBlob(c, type, 0.92);
}

/** A frame of a media file at time t (seconds in the file; negative = from its end). */
export async function mediaFrame(mediaId, t, { max = 1280, type = "image/png" } = {}) {
  const e = S.pool.get(mediaId);
  if (!e) throw new Error("This clip's file is not loaded.");
  if (e.image) {
    const s = Math.min(1, max / Math.max(e.image.width, e.image.height));
    const c = canvasOf(even(e.image.width * s), even(e.image.height * s));
    c.getContext("2d").drawImage(e.image, 0, 0, c.width, c.height);
    return toBlob(c, type);
  }
  const r = new FrameReader(e, max);
  try {
    const d = e.info.duration || 0;
    await r.at(t < 0 ? Math.max(0, d + t) : Math.min(t, Math.max(0, d - 0.04)));
    const c = canvasOf(r.canvas.width, r.canvas.height);
    c.getContext("2d").drawImage(r.canvas, 0, 0);
    return toBlob(c, type);
  } finally { await r.close(); }
}
