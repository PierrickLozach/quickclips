/* Quickcli.ps - draws the project at a time t into a canvas: works out the frame (frame.js),
 * gets each layer's picture (decoded video frame, image, drawn text or shape) and composites them
 * (gl.js). `exact` waits for every video frame; live playback draws the frames already decoded. */
import { Compositor } from "./gl.js";
import { evaluate, visibleMedia } from "./frame.js";
import { FrameReader } from "./media.js";
import { mediaOf } from "./model.js";
import { drawText, drawShape } from "./text.js";
import { ensure, isReady } from "./fonts.js";

export class Renderer {
  constructor(canvas, getProject, pool, { maxSide = 1920, onNeedRedraw = null, restId = null, onFrame = null } = {}) {
    this.comp = new Compositor(canvas);
    this.getProject = getProject; this.pool = pool; this.maxSide = maxSide; this.onNeedRedraw = onNeedRedraw; this.restId = restId; this.onFrame = onFrame;
    this.readers = new Map();          // clip id -> {r: FrameReader, media}
    this.seq = 0; this.fonts = new Set();
  }
  get canvas() { return this.comp.canvas; }
  reader(c) {
    const p = this.getProject(), m = mediaOf(p, c);
    const e = m && this.pool.get(m.id);
    if (!e || !e.vt) return null;
    let r = this.readers.get(c.id);
    if (!r || r.media !== m.id) { if (r) r.r.close(); r = { r: new FrameReader(e, this.maxSide), media: m.id }; r.r.onPaint = this.onFrame; this.readers.set(c.id, r); }
    return r.r;
  }
  sourceOf(op) {
    const c = op.clip, p = this.getProject();
    const k = this.comp.w / p.width;
    if (c.type === "video") { const r = this.reader(c); return r ? r.source("v:" + c.id) : null; }
    if (c.type === "image") {
      const m = mediaOf(p, c), e = m && this.pool.get(m.id);
      return e && e.image ? { img: e.image, w: e.image.width, h: e.image.height, key: "i:" + m.id, version: 1, kind: "media" } : null;
    }
    if (c.type === "text" || c.type === "captions") {
      const fk = c.font + "/" + c.weight;
      if (!this.fonts.has(fk)) { this.fonts.add(fk); ensure(c.font, c.weight).then(() => this.onNeedRedraw && this.onNeedRedraw()); }
      const out = drawText(c, op.rel, k, p.width);
      return out && { img: out.canvas, w: out.w, h: out.h, key: "t:" + c.id, version: out.version, kind: "raster" };
    }
    if (c.type === "shape") {
      const out = drawShape(c, k, p.width, p.height);
      return { img: out.canvas, w: out.w, h: out.h, key: "s:" + c.id, version: out.version, kind: "raster" };
    }
    return null;
  }
  /** Render time t, waiting for every frame. Later calls win over earlier ones still waiting. */
  async renderAt(t, { exact = true, skip = null } = {}) {
    const my = ++this.seq;
    const p = this.getProject();
    const ops = evaluate(p, t, { rest: this.restId ? this.restId() : null, skip });
    const vids = visibleMedia(ops).filter((l) => l.clip.type === "video");
    if (exact) await Promise.all(vids.map((l) => { const r = this.reader(l.clip); return r ? r.at(l.mt).catch((e) => console.warn(e)) : null; }));
    else for (const l of vids) { const r = this.reader(l.clip); if (r) this.want(r, l.mt); }
    if (my !== this.seq && exact) return false;
    this.comp.render(ops, (op) => this.sourceOf(op), p.width, p.height, p.background);
    return true;
  }
  /** The picture at t still waits for a file, a video frame or a font (missing files do not count). */
  loading(t, missing = new Set()) {
    const p = this.getProject();
    const ops = evaluate(p, t, { rest: this.restId ? this.restId() : null });
    const layers = [];
    for (const o of ops) { if (o.kind === "layer") layers.push(o); else { if (o.from) layers.push(o.from); if (o.to) layers.push(o.to); } }
    for (const l of layers) {
      const c = l.clip;
      if (c.type === "text" || c.type === "captions") { if (!isReady(c.font, c.weight)) return true; continue; }
      if (c.type !== "video" && c.type !== "image") continue;
      const m = mediaOf(p, c);
      if (!m || missing.has(m.id)) continue;
      const e = this.pool.get(m.id);
      if (!e) return true;
      if (c.type === "video") {
        const r = this.readers.get(c.id);
        if (!r || !r.r.has || r.r.want) return true;
        const s = r.r.painted;
        if (s && !(l.mt >= s.timestamp - 1e-3 && l.mt < s.timestamp + Math.max(s.duration || 0, 1 / 120) + 1e-3)) return true;
      }
    }
    return false;
  }
  /** Draw time t with the frames the readers hold now (a frame they were decoding has arrived). */
  composite(t) {
    const p = this.getProject();
    const ops = evaluate(p, t, { rest: this.restId ? this.restId() : null });
    this.comp.render(ops, (op) => this.sourceOf(op), p.width, p.height, p.background);
  }
  /** Playback and scrubbing: ask for a frame without waiting; the newest request wins and the
   *  frames on the way are shown (onFrame tells when one is ready). */
  want(r, t) { r.at(t, { live: true }).catch((e) => console.warn(e)); }
  /** Release decoders of clips gone or far from the playhead. */
  prune(keepIds) {
    const ids = new Set(this.getProject().clips.map((c) => c.id));
    for (const [id, r] of this.readers) if (!ids.has(id) || (keepIds && !keepIds.has(id))) { r.r.close(); this.readers.delete(id); }
  }
  async close() { for (const r of this.readers.values()) await r.r.close(); this.readers.clear(); }
}
