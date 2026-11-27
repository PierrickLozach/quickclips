/* Quickcli.ps - media files: probe, decode video frames and audio, thumbnails and waveforms.
 * Everything is decoded in this browser with WebCodecs (through Mediabunny); files are never sent
 * anywhere. */
import * as MB from "../vendor/mediabunny/mediabunny.min.mjs";
import { uid } from "./util.js";

export { MB };
export const SR = 48000;                       // the mix and the export run at 48 kHz
const IMAGE = /^image\//, AUDIO_EXT = /\.(mp3|m4a|aac|wav|ogg|oga|opus|flac|weba)$/i, VIDEO_EXT = /\.(mp4|m4v|mov|webm|mkv|ogv|avi|ts|mts)$/i;
const IMAGE_EXT = /\.(png|jpe?g|gif|webp|avif|bmp|svg)$/i;
const mk = (w, h) => (typeof OffscreenCanvas !== "undefined" ? new OffscreenCanvas(w, h) : Object.assign(document.createElement("canvas"), { width: w, height: h }));

export const supported = () => typeof VideoDecoder !== "undefined" && typeof AudioDecoder !== "undefined";

/** Runtime state of each media file: its blob, decoder inputs, picture, thumbnails, waveform. */
export class Pool {
  constructor() { this.m = new Map(); }
  get(id) { return this.m.get(id); }
  async add(info, blob) {
    const e = { info, blob, thumbs: [], peaks: info.peaks || null };
    this.m.set(info.id, e);
    if (info.type === "image") e.image = await loadImage(blob);
    else {
      e.input = new MB.Input({ source: new MB.BlobSource(blob), formats: MB.ALL_FORMATS });
      e.vt = info.hasVideo ? await e.input.getPrimaryVideoTrack() : null;
      e.at = info.hasAudio ? await e.input.getPrimaryAudioTrack() : null;
    }
    return e;
  }
  remove(id) { const e = this.m.get(id); if (e && e.input && e.input.dispose) try { e.input.dispose(); } catch (x) {} this.m.delete(id); }
}

async function loadImage(blob) {
  if (blob.type !== "image/svg+xml") {
    try { return await createImageBitmap(blob, { imageOrientation: "from-image" }); } catch (e) {}
  }
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const w = img.naturalWidth || 1000, h = img.naturalHeight || 1000;
    const c = mk(w, h);
    c.getContext("2d").drawImage(img, 0, 0, w, h);
    return c;
  } finally { URL.revokeObjectURL(url); }
}

/** What a file is: {type: video|audio|image, duration, width, height, hasAudio, hasVideo, fps}.
 *  Throws a readable error when the browser cannot decode it. */
export async function probe(file) {
  const name = file.name || "media";
  const base = { id: uid("m"), name, size: file.size, mime: file.type || "" };
  if (IMAGE.test(file.type) || IMAGE_EXT.test(name)) {
    const img = await loadImage(file).catch(() => { throw new Error("This picture cannot be opened."); });
    return { ...base, type: "image", width: img.width, height: img.height, duration: 0, hasVideo: true, hasAudio: false };
  }
  let input;
  try {
    input = new MB.Input({ source: new MB.BlobSource(file), formats: MB.ALL_FORMATS });
    const vt = await input.getPrimaryVideoTrack();
    const at = await input.getPrimaryAudioTrack();
    if (!vt && !at) throw new Error("no track");
    const duration = await input.computeDuration();
    const okV = vt ? await vt.canDecode() : false;
    const okA = at ? await at.canDecode() : false;
    if (vt && !okV && !(at && okA)) throw new Error(`This browser cannot decode this video (${vt.codec || "unknown codec"}). Try Chrome or Edge, or convert it to MP4 (H.264).`);
    let fps = 30;
    if (vt && okV) { try { const st = await vt.computePacketStats(120); if (st.averagePacketRate > 1) fps = Math.round(st.averagePacketRate * 100) / 100; } catch (e) {} }
    const kind = vt && okV ? "video" : "audio";
    return {
      ...base, type: kind, duration, hasVideo: !!(vt && okV), hasAudio: !!(at && okA),
      width: vt && okV ? vt.displayWidth : 0, height: vt && okV ? vt.displayHeight : 0, fps,
      vcodec: vt ? vt.codec : null, acodec: at ? at.codec : null,
    };
  } catch (e) {
    if (/decode|browser/i.test(e.message)) throw e;
    if (AUDIO_EXT.test(name) || VIDEO_EXT.test(name) || /^(audio|video)\//.test(file.type)) throw new Error("This file cannot be read. It may be damaged or in a format this browser does not support.");
    throw new Error("This kind of file is not supported. Add videos, sounds or pictures.");
  } finally { if (input && input.dispose) try { input.dispose(); } catch (x) {} }
}

/* ---------------------------------------------------------------- video frames */
/** Decodes one clip's frames in order (fast while playing) and seeks when needed. The frame is
 *  drawn into its own canvas, at most maxSide pixels on its longest side. */
export class FrameReader {
  constructor(entry, maxSide = 1920) {
    this.e = entry;
    this.sink = new MB.VideoSampleSink(entry.vt);
    this.packets = new MB.EncodedPacketSink(entry.vt);
    const w = entry.info.width, h = entry.info.height, s = Math.min(1, maxSide / Math.max(w, h));
    this.canvas = mk(Math.max(2, Math.round(w * s)), Math.max(2, Math.round(h * s)));
    this.ctx = this.canvas.getContext("2d");
    this.cur = null; this.pending = null; this.iter = null; this.version = 0; this.has = false;
    this.want = null; this.waiters = []; this.running = null; this.onPaint = null; this.closed = false;
  }
  /** Show the frame at media time t; resolves true once the canvas holds it.
   *  Only the newest request is worked on: one still waiting when a newer one comes resolves false
   *  (so dragging the playhead never builds a queue of seeks). live: also show the frames passed
   *  on the way (the keyframe at once, then every ~50 ms), for scrubbing and playback. */
  at(t, { live = false } = {}) {
    if (this.closed) return Promise.resolve(false);
    return new Promise((res, rej) => {
      for (const w of this.waiters) w.res(false);
      this.waiters = [{ res, rej }];
      this.want = { t, live };
      if (!this.running) this.running = this.run().finally(() => { this.running = null; });
    });
  }
  async run() {
    while (this.want && !this.closed) {
      const want = this.want;
      let done;
      try { done = await this.step(want.t, want.live); }
      catch (e) { if (this.want === want) { this.want = null; const ws = this.waiters; this.waiters = []; for (const w of ws) w.rej(e); } continue; }
      if (done && this.want === want) { this.want = null; const ws = this.waiters; this.waiters = []; for (const w of ws) w.res(true); }
    }
  }
  contains(s, t) { return s && t >= s.timestamp - 1e-4 && t < s.timestamp + Math.max(s.duration || 0, 1 / 120) - 1e-4; }
  /** Work towards t for at most ~50 ms. true = the canvas shows t; false = not there yet. */
  async step(t, live) {
    if (this.contains(this.cur, t)) { this.paint(); return true; }
    if (!(await this.canContinue(t))) {
      await this.restart(t);
      if (this.contains(this.cur, t) || !this.iter) { this.paint(); return true; }
      if (live) this.paint();
      if (this.want && this.want.t !== t) return false;           // the cursor moved on meanwhile
    }
    const t0 = performance.now();
    for (;;) {
      const s = this.pending || (await this.nextSample());
      this.pending = null;
      if (!s) { this.paint(); return true; }                       // end of the video: its last frame
      if (this.cur && s.timestamp > t + 1e-4) { this.pending = s; this.paint(); return true; }
      if (this.cur) this.cur.close();
      this.cur = s;
      if (this.contains(s, t)) { this.paint(); return true; }
      if (performance.now() - t0 > 50) { if (live) this.paint(); return false; }
    }
  }
  /** Decoding on from the current frame reaches t sooner than seeking: t is ahead and no keyframe
   *  lies between (screen recordings often have one every 30 s or more). */
  async canContinue(t) {
    if (!this.iter || !this.cur || t < this.cur.timestamp) return false;
    if (t - this.cur.timestamp < 1) return true;
    try { const k = await this.packets.getKeyPacket(t, { metadataOnly: true }); return !k || k.timestamp <= this.cur.timestamp + 1e-4; }
    catch (e) { return t - this.cur.timestamp < 3; }
  }
  async nextSample() {
    if (!this.iter) return null;
    const r = await this.iter.next();
    if (r.done) { this.iter = null; return null; }
    return r.value;
  }
  /** Start decoding again at the keyframe before t; the keyframe itself is the first frame. */
  async restart(t) {
    if (this.iter) { const it = this.iter; this.iter = null; try { await it.return(); } catch (e) {} }
    if (this.pending) { this.pending.close(); this.pending = null; }
    let from = Math.max(0, t);
    try { const k = await this.packets.getKeyPacket(from, { metadataOnly: true }); if (k) from = k.timestamp; } catch (e) {}
    this.iter = this.sink.samples(from);
    const s = await this.nextSample();
    if (s) { if (this.cur) this.cur.close(); this.cur = s; }
    else if (!this.cur) this.cur = await this.sink.getSample(Math.max(0, t));
  }
  paint() {
    if (!this.cur || this.painted === this.cur) return;
    try { this.cur.drawWithFit(this.ctx, { fit: "fill" }); } catch (e) { this.cur.draw(this.ctx, 0, 0, this.canvas.width, this.canvas.height); }
    this.painted = this.cur; this.version++; this.has = true;
    if (this.onPaint) try { this.onPaint(); } catch (e) {}
  }
  source(key) { return this.has ? { img: this.canvas, w: this.canvas.width, h: this.canvas.height, key, version: this.version, kind: "media" } : null; }
  async close() {
    this.closed = true; this.want = null;
    for (const w of this.waiters) w.res(false);
    this.waiters = [];
    if (this.running) await this.running.catch(() => {});
    if (this.iter) try { await this.iter.return(); } catch (e) {}
    for (const s of [this.cur, this.pending]) if (s) s.close();
    this.cur = this.pending = this.iter = null;
  }
}

/* ---------------------------------------------------------------- audio */
/** Reads one clip's sound in order, resampled to 48 kHz and played at the clip's speed. */
export class AudioReader {
  constructor(entry) {
    this.sink = new MB.AudioBufferSink(entry.at);
    this.bufs = []; this.iter = null; this.end = -1; this.done = false; this.chain = Promise.resolve();
  }
  async restart(t) {
    if (this.iter) try { await this.iter.return(); } catch (e) {}
    this.iter = this.sink.buffers(Math.max(0, t - 0.05));
    this.bufs = []; this.end = -1; this.done = false; this.from = t;
  }
  async ensure(t1) {
    while (!this.done && this.end < t1) {
      const r = await this.iter.next();
      if (r.done) { this.done = true; break; }
      const b = r.value;
      this.bufs.push({ ts: b.timestamp, buf: b.buffer, sr: b.buffer.sampleRate, n: b.buffer.length, l: b.buffer.getChannelData(0), r: b.buffer.getChannelData(Math.min(1, b.buffer.numberOfChannels - 1)) });
      this.end = b.timestamp + b.buffer.duration;
    }
  }
  /** Add n frames of this clip's sound, from media time mt at speed rate, into L/R from index i0,
   *  multiplied by gain(i) (i = 0…n-1). */
  mix(mt, n, rate, L, R, i0, gain) {
    const r = this.chain.then(() => this._mix(mt, n, rate, L, R, i0, gain));
    this.chain = r.catch(() => {});
    return r;
  }
  async _mix(mt, n, rate, L, R, i0, gain) {
    const t1 = mt + (n * rate) / SR;
    if (!this.iter || mt < this.from - 1e-3 || (this.bufs.length && mt < this.bufs[0].ts - 0.01) || mt > this.end + 0.5) await this.restart(mt);
    await this.ensure(t1 + 0.02);
    while (this.bufs.length > 1 && this.bufs[1].ts + 0 <= mt - 0.2) this.bufs.shift();
    let bi = 0;
    for (let i = 0; i < n; i++) {
      const t = mt + (i * rate) / SR;
      while (bi < this.bufs.length - 1 && t >= this.bufs[bi].ts + this.bufs[bi].n / this.bufs[bi].sr) bi++;
      const b = this.bufs[bi];
      if (!b) break;
      const x = (t - b.ts) * b.sr;
      if (x < 0 || x >= b.n) continue;
      const j = x | 0, f = x - j, j2 = j + 1 < b.n ? j + 1 : j;
      const g = gain(i);
      L[i0 + i] += (b.l[j] + (b.l[j2] - b.l[j]) * f) * g;
      R[i0 + i] += (b.r[j] + (b.r[j2] - b.r[j]) * f) * g;
    }
    this.from = mt;
  }
  async close() { await this.chain.catch(() => {}); if (this.iter) try { await this.iter.return(); } catch (e) {} this.bufs = []; }
}

/* ---------------------------------------------------------------- thumbnails and waveform */
/** The timeline's film strip: about one picture every 1.5 s (at most 80), shown as they come.
 *  Each picture is the keyframe nearest before its time when one lies within a slot: a keyframe
 *  decodes on its own, while a frame between keyframes needs every frame since the last one
 *  (screen recordings have a keyframe only every 30 s or so: 80 exact frames of a 40-minute
 *  recording meant decoding the whole of it). Frames are only decoded exactly when no keyframe
 *  is near. onPart() after each pass: the strip fills from coarse to fine. */
export async function thumbnails(e, height = 54, onPart = null) {
  if (e.info.type === "image") {
    const c = mk(Math.round((height * e.image.width) / e.image.height), height);
    c.getContext("2d").drawImage(e.image, 0, 0, c.width, c.height);
    e.thumbs = [{ t: 0, img: c }];
    return e.thumbs;
  }
  if (!e.vt) return [];
  const D = e.info.duration;
  const n = Math.max(1, Math.min(80, Math.ceil(D / 1.5)));
  const step = D / n;
  const w = Math.max(2, Math.round((height * e.info.width) / Math.max(1, e.info.height)));
  const packets = new MB.EncodedPacketSink(e.vt);
  const slots = [];
  for (let i = 0; i < n; i++) {
    const t = Math.min(D - 0.01, i * step + step / 2);
    let at = t;
    try { const k = await packets.getKeyPacket(t, { metadataOnly: true }); if (k && t - k.timestamp <= step) at = k.timestamp; } catch (x) {}
    slots.push(at);
  }
  // coarse to fine: every 16th slot, then every 8th, ... so the whole strip shows something soon
  const order = [], seen = new Set();
  for (let g = 16; g >= 1; g /= 2) {
    const pass = [];
    for (let i = 0; i < n; i += g) { const t = +slots[i].toFixed(4); if (!seen.has(t)) { seen.add(t); pass.push(t); } }
    if (pass.length) order.push(pass.sort((x, y) => x - y));
  }
  const sink = new MB.CanvasSink(e.vt, { width: w, height, fit: "cover" });
  e.thumbs = [];
  for (const pass of order) {
    for await (const c of sink.canvasesAtTimestamps(pass)) {
      if (!c) continue;
      const copy = mk(w, height);
      copy.getContext("2d").drawImage(c.canvas, 0, 0);
      e.thumbs.push({ t: c.timestamp, img: copy });
    }
    e.thumbs.sort((x, y) => x.t - y.t);
    if (onPart) try { onPart(); } catch (x) {}
  }
  return e.thumbs;
}
/** Film strip pictures as small JPEGs, to keep with the media (a reload shows them at once). */
export async function packThumbs(thumbs) {
  const out = [];
  for (const { t, img } of thumbs) {
    const blob = img.convertToBlob ? await img.convertToBlob({ type: "image/jpeg", quality: 0.8 }) : await new Promise((r) => img.toBlob(r, "image/jpeg", 0.8));
    if (blob) out.push({ t, buf: await blob.arrayBuffer() });     // bytes: Safari cannot keep a Blob in its database
  }
  return out;
}
export async function unpackThumbs(list) {
  const out = [];
  for (const { t, buf, blob } of list || []) { try { out.push({ t, img: await createImageBitmap(blob || new Blob([buf], { type: "image/jpeg" })) }); } catch (x) {} }
  return out;
}

/** Loudness peaks, 50 per second, for the waveform. */
export async function peaks(e, onPart) {
  if (!e.at) return null;
  const per = 50, n = Math.ceil(e.info.duration * per) + 1;
  const out = new Float32Array(n);
  const sink = new MB.AudioBufferSink(e.at);
  let last = 0;
  for await (const b of sink.buffers()) {
    const d = b.buffer.getChannelData(0), sr = b.buffer.sampleRate;
    const d2 = b.buffer.numberOfChannels > 1 ? b.buffer.getChannelData(1) : d;
    for (let i = 0; i < d.length; i += 16) {
      const k = Math.floor((b.timestamp + i / sr) * per);
      if (k < 0 || k >= n) continue;
      const v = Math.max(Math.abs(d[i]), Math.abs(d2[i]));
      if (v > out[k]) out[k] = v;
    }
    if (onPart && b.timestamp - last > 20) { last = b.timestamp; onPart(out); }
  }
  e.peaks = out;
  return out;
}
