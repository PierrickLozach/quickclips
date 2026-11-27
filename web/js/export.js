/* Quickcli.ps - export: renders every frame of the timeline (or a part of it) in this browser and
 * encodes it with WebCodecs into MP4 (H.264/AAC), WebM (VP9/Opus), MOV, an animated GIF, or the
 * sound alone (M4A, WAV). Large files are written straight to disk where the browser allows it. */
import { MB, SR } from "./media.js";
import { Renderer } from "./render.js";
import { Mixer, audible } from "./audio.js";
import { duration as projectDuration, end } from "./model.js";
import { ensureProject } from "./fonts.js";

export const FORMATS = {
  mp4: { label: "MP4 video", ext: "mp4", mime: "video/mp4", video: ["avc", "hevc", "av1", "vp9"], audio: ["aac", "opus"] },
  webm: { label: "WebM video", ext: "webm", mime: "video/webm", video: ["vp9", "vp8", "av1"], audio: ["opus", "vorbis"] },
  mov: { label: "MOV video", ext: "mov", mime: "video/quicktime", video: ["avc", "hevc"], audio: ["aac"] },
  gif: { label: "Animated GIF", ext: "gif", mime: "image/gif" },
  m4a: { label: "Sound only (M4A)", ext: "m4a", mime: "audio/mp4", audio: ["aac", "opus"] },
  wav: { label: "Sound only (WAV)", ext: "wav", mime: "audio/wav", audio: ["pcm-s16"] },
};
const QUALITY = { low: MB.QUALITY_LOW, medium: MB.QUALITY_MEDIUM, high: MB.QUALITY_HIGH, max: MB.QUALITY_VERY_HIGH };
const even = (n) => Math.max(2, Math.round(n / 2) * 2);

let aacReady = null;
/** The browser's own AAC encoder, else the WebAssembly one (Firefox has none). */
async function aac() {
  if (await MB.canEncodeAudio("aac", { numberOfChannels: 2, sampleRate: SR })) return true;
  if (!aacReady) aacReady = (async () => {
    globalThis[Symbol.for("@mediabunny/aac-encoder:workerUrl")] = new URL("../vendor/mediabunny/mediabunny-aac-encoder.worker.js", import.meta.url).href;
    const m = await import("../vendor/mediabunny/mediabunny-aac-encoder.min.mjs");
    m.registerAacEncoder();
    return true;
  })();
  return aacReady;
}

function makeFormat(id, toDisk) {
  if (id === "mp4" || id === "m4a") return new MB.Mp4OutputFormat({ fastStart: toDisk ? false : "in-memory" });
  if (id === "mov") return new MB.MovOutputFormat({ fastStart: toDisk ? false : "in-memory" });
  if (id === "webm") return new MB.WebMOutputFormat();
  if (id === "wav") return new MB.WavOutputFormat();
  throw new Error("format " + id);
}

/** What this browser can make: {mp4: {video: "avc", audio: "aac"} | null, …} */
export async function capabilities(w = 1920, h = 1080) {
  const out = {};
  for (const [id, f] of Object.entries(FORMATS)) {
    if (id === "gif") { out[id] = {}; continue; }
    const fmt = makeFormat(id, false);
    let video = null, audio = null;
    if (f.video) video = await MB.getFirstEncodableVideoCodec(f.video.filter((c) => fmt.getSupportedVideoCodecs().includes(c)), { width: even(w), height: even(h) }).catch(() => null);
    if (f.audio) {
      // AAC first in MP4 and MOV (it plays everywhere): the browser's encoder, else the WebAssembly one
      if (f.audio[0] === "aac" && (await aac().catch(() => false))) audio = "aac";
      else audio = await MB.getFirstEncodableAudioCodec(f.audio.filter((c) => fmt.getSupportedAudioCodecs().includes(c)), { numberOfChannels: 2, sampleRate: SR }).catch(() => null);
    }
    out[id] = (f.video ? video : audio) ? { video, audio } : null;
  }
  return out;
}

/** Output size for a height (720, 1080…), keeping the project's shape; 0 = the project's own size. */
export function outputSize(p, short = 0) {
  if (!short) return { w: even(p.width), h: even(p.height) };
  const s = short / Math.min(p.width, p.height);
  return { w: even(p.width * s), h: even(p.height * s) };
}

/**
 * opts: {format, w, h, fps, quality, from, to, writable (FileSystemWritableFileStream, optional), gifWidth}
 * onProgress(fraction, {frame, frames, eta}); signal: AbortSignal. Returns a Blob (or null when written to disk).
 */
export async function exportVideo(project, pool, opts, onProgress = () => {}, signal = null) {
  const p = structuredClone(project);              // edits during the export do not change it
  const f = FORMATS[opts.format];
  const from = Math.max(0, opts.from || 0), to = Math.min(projectDuration(p), opts.to ?? Infinity);
  if (!(to > from)) throw new Error("Nothing to export: the timeline is empty.");
  const fps = opts.fps || p.fps;
  await ensureProject(p);
  if (opts.format === "gif") return exportGif(p, pool, { ...opts, from, to }, onProgress, signal);

  const wantVideo = !!f.video;
  const hasSound = p.clips.some((c) => audible(p, c, pool) && c.start < to && end(c) > from);
  if (!wantVideo && !hasSound) throw new Error("This video has no sound to export.");
  const caps = await capabilities(opts.w, opts.h);
  const cap = caps[opts.format];
  if (!cap) throw new Error("This browser cannot make this format. Try MP4 or WebM, or another browser.");

  const target = opts.writable ? new MB.StreamTarget(opts.writable, { chunked: true }) : new MB.BufferTarget();
  const output = new MB.Output({ format: makeFormat(opts.format, !!opts.writable), target });
  let renderer = null, canvas = null, video = null, audio = null;
  if (wantVideo) {
    canvas = document.createElement("canvas");
    canvas.width = opts.w; canvas.height = opts.h;
    renderer = new Renderer(canvas, () => p, pool, { maxSide: Math.max(opts.w, opts.h) });
    video = new MB.CanvasSource(canvas, { codec: cap.video, bitrate: QUALITY[opts.quality] || MB.QUALITY_HIGH, keyFrameInterval: 2, latencyMode: "quality" });
    output.addVideoTrack(video, { frameRate: fps });
  }
  const mixer = new Mixer(() => p, pool);
  if (hasSound && cap.audio) {
    audio = new MB.AudioSampleSource({ codec: cap.audio, bitrate: cap.audio === "pcm-s16" ? undefined : opts.quality === "low" ? 96e3 : 192e3 });
    output.addAudioTrack(audio);
  }
  const abort = async () => { try { await output.cancel(); } catch (e) {} await cleanup(); const e = new Error("Export cancelled."); e.name = "AbortError"; throw e; };
  const cleanup = async () => { if (renderer) await renderer.close(); await mixer.close(); };
  await output.start();
  const total = to - from;
  const frames = Math.max(1, Math.round(total * fps));
  const started = performance.now();
  let audioT = 0;
  const CH = 0.5;
  const pushAudio = async (until) => {
    while (audio && audioT < until - 1e-9) {
      const n = Math.round(Math.min(CH, total - audioT) * SR);
      if (n <= 0) break;
      const { L, R } = await mixer.mix(from + audioT, n);
      const data = new Float32Array(n * 2);
      data.set(L, 0); data.set(R, n);
      const s = new MB.AudioSample({ data, format: "f32-planar", numberOfChannels: 2, sampleRate: SR, timestamp: audioT });
      await audio.add(s);
      s.close();
      audioT += n / SR;
    }
  };
  try {
    if (wantVideo) {
      for (let i = 0; i < frames; i++) {
        if (signal && signal.aborted) return await abort();
        await renderer.renderAt(from + i / fps);
        await video.add(i / fps, 1 / fps);
        await pushAudio(Math.min(total, (i + 1) / fps + 0.5));
        if (i % 3 === 0 || i === frames - 1) {
          const done = (i + 1) / frames, el = (performance.now() - started) / 1000;
          onProgress(done, { frame: i + 1, frames, eta: done > 0.02 ? (el / done) * (1 - done) : null });
        }
      }
    }
    await pushAudio(total);
    if (!wantVideo) onProgress(1, {});
    if (signal && signal.aborted) return await abort();
    await output.finalize();
  } catch (e) {
    if (e.name === "AbortError") throw e;
    try { await output.cancel(); } catch (x) {}
    await cleanup();
    throw e;
  }
  await cleanup();
  return opts.writable ? null : new Blob([target.buffer], { type: f.mime });
}

/** Animated GIF (gifenc): up to 30 frames a second, a palette per frame. */
async function exportGif(p, pool, opts, onProgress, signal) {
  const { GIFEncoder, quantize, applyPalette } = await import("../vendor/gifenc/gifenc.esm.js");
  const fps = Math.min(30, opts.fps || 15);
  const w = even(opts.gifWidth || Math.min(480, p.width)), h = even((w * p.height) / p.width);
  const canvas = document.createElement("canvas");
  canvas.width = w; canvas.height = h;
  const r = new Renderer(canvas, () => p, pool, { maxSide: Math.max(w, h) });
  const read = document.createElement("canvas"); read.width = w; read.height = h;
  const rc = read.getContext("2d", { willReadFrequently: true });
  const gif = GIFEncoder();
  const frames = Math.max(1, Math.round((opts.to - opts.from) * fps));
  try {
    for (let i = 0; i < frames; i++) {
      if (signal && signal.aborted) { const e = new Error("Export cancelled."); e.name = "AbortError"; throw e; }
      await r.renderAt(opts.from + i / fps);
      rc.drawImage(canvas, 0, 0);
      const { data } = rc.getImageData(0, 0, w, h);
      const palette = quantize(data, 256);
      gif.writeFrame(applyPalette(data, palette), w, h, { palette, delay: Math.round(1000 / fps) });
      if (i % 2 === 0) onProgress((i + 1) / frames, { frame: i + 1, frames });
      if (i % 5 === 0) await new Promise((res) => setTimeout(res, 0));
    }
    gif.finish();
  } finally { await r.close(); }
  return new Blob([gif.bytes()], { type: "image/gif" });
}
