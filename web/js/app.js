/* Quickcli.ps - the editor: start screen, projects (kept in this browser), media import,
 * playback, keyboard shortcuts, menus and export. Everything runs on this device. */
import { S, ev, change, touch, select, selected, first, seek, replaceProject } from "./state.js";
import { h, t as tr, tf, fmtTime, fmtSize, clamp, download, safeName, uid, sleep } from "./util.js";
import { newProject, newClip, placeClip, SIZES, splitClip, deleteClip, tidyTracks, end, duration, mediaOf, newTrack, trackKind, clipById, isFree, maxDuration, mediaTime, clipsOn } from "./model.js";
import { Pool, probe, thumbnails, packThumbs, unpackThumbs, peaks, supported, SR, FrameReader } from "./media.js";
import { Renderer } from "./render.js";
import { Mixer, AudioOut } from "./audio.js";
import * as store from "./store.js";
import { initTimeline, render as renderTimeline, fit, dropClip, redrawStrips } from "./timeline.js";
import { initStage, layout, toggleSafe } from "./stage.js";
import { initInspector, build as buildInspector } from "./inspector.js";
import { initPanels, newCaptions, showTab } from "./panels.js";
import { toast, menu, dialog, confirmBox, icon, ICONS } from "./ui.js";
import { parseSubtitles } from "./captions.js";
import { exportVideo, capabilities, FORMATS, outputSize } from "./export.js";
import { exportZip, importFiles as importProjectFiles } from "./hyperframes.js";
import * as Fonts from "./fonts.js";

/** The clip drawn without its in/out animation in the paused preview: the one selected, so that a
 *  title that fades or pops in is visible while it is edited. Playback and export show it animated. */
let frameArrived = () => {};
function restId() { return !S.playing && S.sel.size === 1 ? [...S.sel][0] : null; }

const $ = (s) => document.querySelector(s);
const SUBS = /\.(srt|vtt)$/i, PROJECT = /\.(zip|json|html?)$/i;
window.QC = S;                                        // for tests and the curious

/* ---------------------------------------------------------------- start */
async function boot() {
  const gl = document.createElement("canvas").getContext("webgl");
  if (!supported() || !gl) { $("#unsupported").hidden = false; return; }
  S.pool = new Pool();
  S.p = newProject();
  S.renderer = new Renderer($("#view"), () => S.p, S.pool, { maxSide: 1280, onNeedRedraw: () => S.requestRender(), restId: () => restId(), onFrame: () => frameArrived() });
  S.mixer = new Mixer(() => S.p, S.pool);
  S.restId = restId;
  S.audio = new AudioOut(S.mixer);
  let queued = false;
  S.requestRender = () => {
    if (S.playing || queued) return;
    queued = true;
    requestAnimationFrame(() => { queued = false; S.renderer.renderAt(S.t).then(() => ev.emit("rendered")).catch((e) => console.warn(e)); });
  };
  // a video frame decoded in the background (seek, scrub): show it without asking for it again
  let fq = false;
  frameArrived = () => {
    if (S.playing || fq) return;
    fq = true;
    requestAnimationFrame(() => { fq = false; if (!S.playing) { S.renderer.composite(S.t); ev.emit("rendered"); } });
  };
  // dragging the playhead: the picture and the sound follow it at once
  let resume = false;
  S.scrubStart = () => { if (S.scrubbing) return; resume = S.playing; if (S.playing) pause(); S.scrubbing = true; document.body.classList.add("scrubbing"); };
  S.onScrub = (t) => { S.renderer.renderAt(t, { exact: false }).then(() => ev.emit("rendered")).catch((e) => console.warn(e)); S.audio.scrub(t); };
  S.scrubEnd = () => {
    if (!S.scrubbing) return;
    S.scrubbing = false; document.body.classList.remove("scrubbing"); S.audio.scrubStop(); S.requestRender();
    if (resume) play();
  };
  // spinner over the preview while its picture waits for a file, a frame or a font
  const busyEl = h("div.stage-busy", { role: "status", hidden: true }, h("span.spin"), h("span", {}, tr("Loading…")));
  $("#stage").append(busyEl);
  let busySince = 0, busyTimer = 0;
  S.checkBusy = () => {
    clearTimeout(busyTimer);
    const busy = S.open && !S.playing && S.renderer.loading(S.t, S.missing);
    if (!busy) { busySince = 0; busyEl.hidden = true; return; }
    if (!busySince) busySince = performance.now();
    if (performance.now() - busySince > (S.scrubbing ? 450 : 300)) busyEl.hidden = false;
    busyTimer = setTimeout(S.checkBusy, 120);
  };
  ev.on("rendered", () => S.checkBusy());
  ev.on("media", () => S.checkBusy());
  ev.on("time", () => S.checkBusy());
  Fonts.onFontLoaded(() => { S.checkBusy(); S.requestRender(); });
  S.actions = actions;
  initStage(); initTimeline(); initInspector(); initPanels();
  bindBar(); bindTransport(); bindKeys(); bindStart();
  ev.on("project", (src) => { if (src !== "tl-drag" && src !== "stage") scheduleSave(); updateBar(); });
  ev.on("time", updateTime);
  ev.on("history", () => updateBar());
  addEventListener("beforeunload", () => { if (S.dirty && S.open) saveNow(); });
  document.addEventListener("visibilitychange", () => { if (document.hidden && S.dirty && S.open) saveNow(); });
  store.persist();
  await Fonts.ready;
  receiveHandOff();
  // the project this tab had open (reload), else the start screen
  const last = sessionStorage.getItem("qc.open");
  if (last && (await openStored(last).catch(() => false))) return;
  showStart();
}

/* ---------------------------------------------------------------- projects */
async function setProject(p, { fresh = false } = {}) {
  if (S.playing) pause();
  await S.renderer.close(); await S.mixer.close();
  for (const id of [...S.pool.m.keys()]) S.pool.remove(id);
  S.sel.clear(); S.t = 0; S.inPt = S.outPt = null; S.missing.clear();
  if (!S.p) S.p = p; else replaceProject(p);
  S.history.reset();
  S.open = true; S.dirty = fresh;
  sessionStorage.setItem("qc.open", S.p.id);
  $("#start").hidden = true;
  layout(); fit(); touch("size"); buildInspector();
  updateBar(); updateTime();
  if (fresh) saveNow();
}
async function newVideo(size, files = null) {
  const p = newProject(size, tr("Untitled video"));
  await setProject(p, { fresh: true });
  if (files && files.length) await importFiles(files, { sequence: true, adapt: !size.fixed });
}
/** On the editor served by the bridge: a video sent by the website's editor (Connect, when the
 *  website may not reach this computer). Only the editor's own sites may send one. */
function receiveHandOff() {
  if (!location.hash.includes("handoff") || !window.opener) return;
  const FROM = ["https://quickclips.pierrick35.workers.dev", "https://quickcli.ps", "https://www.quickcli.ps"];
  history.replaceState(null, "", location.pathname + location.search);
  addEventListener("message", async (e) => {
    if (!FROM.includes(e.origin) || !e.data || e.data.type !== "qc-handoff") return;
    const { project, media } = e.data;
    if (!project || !project.id || !Array.isArray(project.clips)) return;
    const note = toast(tr("Opening the video from the website…"), { ms: 60000 });
    try {
      for (const m of media || []) if (m && m.id && m.blob instanceof Blob) await store.putMedia(m.id, m.blob, m.peaks || null);
      project.modified = Date.now();
      await store.saveProject(project);
      await openStored(project.id);
      toast(tr("The video is open here, with the bridge connected. It stays in your recent videos on both sites."));
    } catch (err) { toast(err.message, { err: true }); }
    finally { note.remove(); }
  });
  for (const o of FROM) try { window.opener.postMessage({ type: "qc-ready" }, o); } catch (e) {}
}
async function openStored(id) {
  const p = await store.loadProject(id);
  if (!p) return false;
  await setProject(p);
  const missing = [];
  await Promise.all(p.media.map(async (m) => {
    const rec = await store.getMedia(m.id);
    if (!rec && m.pending) return;                       // an AI result still being made
    if (!rec) { missing.push(m.name); S.missing.add(m.id); return; }
    if (rec.peaks) m.peaks = null;
    const e = await S.pool.add(m, rec.blob).catch(() => null);
    if (!e) { missing.push(m.name); S.missing.add(m.id); return; }
    if (rec.peaks) e.peaks = rec.peaks;
    if (rec.thumbs && rec.thumbsV === 2) { e.thumbs = await unpackThumbs(rec.thumbs); e.thumbsKept = e.thumbs.length > 0; }
    prepare(m, e, !rec.peaks);
  }));
  ev.emit("media"); S.requestRender();
  if (S.ai) S.ai.opened();
  if (missing.length) toast(tf("Some files of this video are missing in this browser: {list}", { list: missing.join(", ") }), { err: true });
  return true;
}
/** Thumbnails and waveform, in the background. */
async function prepare(m, e, wantPeaks = true) {
  e.peaksDone = !(e.at && wantPeaks);
  if (!e.thumbsKept) {
    let parts = 0;
    try {
      await thumbnails(e, 54, () => { redrawStrips(); if (++parts <= 2) ev.emit("media"); });
      if (e.thumbs.length && m.type === "video") await store.setThumbs(m.id, await packThumbs(e.thumbs)).catch(() => {});
    } catch (x) { console.warn(x); }
  }
  e.ready = true;
  ev.emit("media");
  redrawStrips();
  if (e.at && wantPeaks) {
    try { await peaks(e, () => redrawStrips()); await store.setPeaks(m.id, e.peaks); } catch (x) { console.warn(x); }
  }
  e.peaksDone = true;
  redrawStrips();
}

let saveTimer = null;
function scheduleSave() {
  if (!S.open) return;
  S.dirty = true;
  $("#savedNote").textContent = "";
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveNow, 1200);
}
let lastThumb = 0;
async function saveNow() {
  if (!S.open) return;
  clearTimeout(saveTimer);
  S.dirty = false;
  let thumb = null;
  if (Date.now() - lastThumb > 15000 && S.p.clips.length) {
    lastThumb = Date.now();
    try {
      const v = $("#view"), c = document.createElement("canvas"); c.width = 320; c.height = Math.round((320 * v.height) / v.width);
      c.getContext("2d").drawImage(v, 0, 0, c.width, c.height); thumb = c.toDataURL("image/jpeg", 0.7);
    } catch (e) {}
  }
  try { await store.saveProject(S.p, thumb); $("#savedNote").textContent = tr("Saved in this browser"); }
  catch (e) { $("#savedNote").textContent = tr("Not saved"); toast(tr("The video could not be saved in this browser (storage full?). Save it as a file from the Project menu."), { err: true }); }
}

/* ---------------------------------------------------------------- import */
/** files: dropped or chosen. o: {at, track, sequence, library, adapt} */
async function importFiles(files, o = {}) {
  const subs = files.filter((f) => SUBS.test(f.name));
  const proj = files.filter((f) => PROJECT.test(f.name) && !SUBS.test(f.name));
  const media = files.filter((f) => !subs.includes(f) && !proj.includes(f));
  if (proj.length) {
    if (S.open && S.p.clips.length && !(await confirmBox(tr("Open this project?"), tr("It opens as a new video; the current one stays in your recent videos."), tr("Open")))) return;
    return openProjectFiles(files);
  }
  for (const f of subs) await importSubtitleFile(f, null);
  let at = o.at ?? (o.sequence ? 0 : null);
  const added = [];
  for (const f of media) {
    const note = toast(tf("Opening {name}…", { name: f.name }), { ms: 60000 });
    try {
      const info = await probe(f);
      const blob = f;
      try { await store.putMedia(info.id, blob); } catch (e) { toast(tr("This browser has no room left to keep this file: it is used now but will be missing after a reload."), { err: true }); }
      const e = await S.pool.add(info, blob);
      change("Add media", () => { S.p.media.push(info); });
      prepare(info, e);
      added.push(info);
      // the first video sets the frame's shape of a new, empty video
      if (o.adapt && info.type === "video" && !S.p.clips.length && info.width && info.height) {
        const r = info.width / info.height, cur = S.p.width / S.p.height;
        if (Math.abs(r - cur) > 0.02) {
          const short = Math.min(1080, Math.min(info.width, info.height));
          const w = Math.round((r >= 1 ? short * r : short) / 2) * 2, hh = Math.round((r >= 1 ? short : short / r) / 2) * 2;
          resize(w, hh);
        }
      }
      if (at !== null && !o.library) {
        // pictures and videos one after the other; sounds start with them, on an audio track
        if (info.type === "audio") placeMedia(info, o.sequence ? 0 : at, o.sequence ? null : o.track);
        else { const c = placeMedia(info, at, o.track); at = o.sequence || media.length > 1 ? end(c) : at; }
      }
    } catch (err) { toast(`${f.name}: ${tr(err.message)}`, { err: true }); }
    finally { note.remove(); }
  }
  // files added to an empty video from the Media panel go onto the timeline too
  if (o.library && added.length && !S.p.clips.length) { let t0 = 0; for (const m of added) { if (m.type === "audio") placeMedia(m, 0, null); else t0 = end(placeMedia(m, t0, null)); } }
  ev.emit("media");
  if (added.length && S.p.clips.length && !o.library) fit();
  if (added.length && S.p.name === tr("Untitled video")) change("Rename", () => { S.p.name = added[0].name.replace(/\.[^.]+$/, ""); });
  updateBar();
}
function placeMedia(m, at, track) {
  const type = m.type === "image" ? "image" : m.type === "audio" ? "audio" : "video";
  const c = newClip(type, { media: m.id, duration: type === "image" ? 5 : m.duration, name: m.name });
  change("Add clip", () => { dropClip(c, at, track); });
  return c;
}
async function importSubtitleFile(f, into) {
  const cues = parseSubtitles(await f.text());
  if (!cues.length) { toast(tf("{name}: no subtitles found in this file.", { name: f.name }), { err: true }); return; }
  if (into) {
    change("Import subtitles", () => { into.cues = cues.map((q) => ({ s: Math.max(0, q.s - into.start), e: q.e - into.start, text: q.text })).filter((q) => q.e > 0); into.duration = Math.max(into.duration, ...into.cues.map((q) => q.e)); });
  } else newCaptions(cues, "karaoke", 0, Math.max(...cues.map((q) => q.e)) + 0.5);
  toast(tf(cues.length === 1 ? "{n} caption imported." : "{n} captions imported.", { n: cues.length }));
}
async function openProjectFiles(files) {
  const note = toast(tr("Opening the project…"), { ms: 60000 });
  try {
    const { project, blobs, skipped } = await importProjectFiles(files);
    project.modified = Date.now();
    for (const [id, b] of blobs) await store.putMedia(id, b).catch(() => {});
    await setProject(project, { fresh: true });
    await Promise.all(project.media.map(async (m) => {
      const b = blobs.get(m.id);
      if (!b) return;
      const e = await S.pool.add(m, b).catch(() => null);
      if (e) prepare(m, e);
    }));
    ev.emit("media"); S.requestRender(); fit();
    if (skipped.length) dialog(tr("Opened, with a few things left out"), h("ul", { style: { margin: 0, paddingInlineStart: "18px" } }, skipped.slice(0, 12).map((s) => h("li", { "data-noi18n": "" }, s))));
    else toast(tr("Project opened."));
  } catch (e) { toast(tr(e.message), { err: true }); }
  finally { note.remove(); }
}

/* ---------------------------------------------------------------- editing actions */
let clipboard = null;
const actions = {
  /** A media file made elsewhere (AI result): kept, put in the pool, film strip and waveform made. */
  async adoptMedia(info, blob) {
    try { await store.putMedia(info.id, blob); } catch (e) { toast(tr("This browser has no room left to keep this file: it is used now but will be missing after a reload."), { err: true }); }
    S.missing.delete(info.id);
    const e = await S.pool.add(info, blob);
    prepare(info, e);
    return e;
  },
  probe,
  importFiles, play, pause,
  importSubtitles(into) { const i = $("#fileSubs"); i.onchange = () => { const f = i.files[0]; i.value = ""; if (f) importSubtitleFile(f, into); }; i.click(); },
  split() {
    const list = selected().length ? selected() : S.p.clips.filter((c) => S.t > c.start && S.t < end(c));
    const made = [];
    change("Split", () => { for (const c of list) { const r = splitClip(S.p, c, S.t); if (r) made.push(r.id); } });
    if (!made.length) toast(tr("Put the playhead over a clip to split it."));
    else select(made);
  },
  del(ripple = false) {
    const list = selected();
    if (!list.length) return;
    change(ripple ? "Delete and close the gap" : "Delete", () => { for (const c of list.sort((a, b) => b.start - a.start)) deleteClip(S.p, c, ripple); tidyTracks(S.p); });
    select([]);
  },
  duplicate() {
    const list = selected();
    if (!list.length) return;
    const made = [];
    change("Duplicate", () => {
      const shift = Math.max(...list.map(end)) - Math.min(...list.map((c) => c.start));
      for (const c of list) { const d = structuredClone(c); d.id = uid("c"); d.start = c.start + shift; if (!isFree(S.p, d.track, d.start, d.duration)) { const r = placeClip(S.p, d, d.start, d.track); made.push(r.id); } else { S.p.clips.push(d); made.push(d.id); } }
    });
    select(made);
  },
  copy() { const list = selected(); if (list.length) { clipboard = structuredClone(list); toast(tf(list.length === 1 ? "{n} clip copied." : "{n} clips copied.", { n: list.length })); } },
  canPaste: () => !!clipboard,
  paste() {
    if (!clipboard) return;
    const t0 = Math.min(...clipboard.map((c) => c.start)), made = [];
    change("Paste", () => {
      for (const c of clipboard) {
        if (c.media && !S.p.media.find((m) => m.id === c.media)) continue;
        const d = structuredClone(c); d.id = uid("c");
        const tr2 = S.p.tracks.find((x) => x.id === d.track && x.kind === trackKind(d.type));
        placeClip(S.p, d, S.t + (c.start - t0), tr2 ? tr2.id : null);
        made.push(d.id);
      }
    });
    select(made);
  },
  detach() {
    const vids = selected().filter((c) => c.type === "video" && (mediaOf(S.p, c) || {}).hasAudio && !c.muted);
    if (!vids.length) { toast(tr("Select a video with sound.")); return; }
    const made = [];
    change("Separate the sound", () => {
      for (const v of vids) {
        const a = newClip("audio", { media: v.media, start: v.start, duration: v.duration, in: v.in, speed: v.speed, volume: v.volume, fadeIn: v.fadeIn, fadeOut: v.fadeOut, kf: v.kf.volume ? { volume: structuredClone(v.kf.volume) } : {}, name: v.name });
        placeClip(S.p, a, v.start, null);
        v.muted = true;
        made.push(a.id);
      }
    });
    select(made);
  },
  /** Freeze frame: the frame at the playhead becomes a still picture of 2 s, the rest of the track moves along. */
  async freeze(hold = 2) {
    const c = selected().find((x) => x.type === "video" && S.t > x.start + 0.01 && S.t < end(x) - 0.01) ||
      S.p.clips.find((x) => x.type === "video" && S.t > x.start + 0.01 && S.t < end(x) - 0.01 && S.p.tracks.find((tr2) => tr2.id === x.track && !tr2.locked));
    if (!c) { toast(tr("Put the playhead over a video to freeze its picture.")); return; }
    const m = mediaOf(S.p, c), e = S.pool.get(m.id);
    const r = new FrameReader(e, Math.max(m.width, m.height));
    let blob;
    try { await r.at(mediaTime(c, S.t)); blob = await (r.canvas.convertToBlob ? r.canvas.convertToBlob({ type: "image/png" }) : new Promise((res) => r.canvas.toBlob(res, "image/png"))); }
    finally { await r.close(); }
    const file = new File([blob], `${m.name.replace(/\.[^.]+$/, "")} ${fmtTime(S.t).replace(/[:.]/g, "-")}.png`, { type: "image/png" });
    const info = await probe(file);
    await store.putMedia(info.id, file).catch(() => {});
    const pe = await S.pool.add(info, file);
    prepare(info, pe);
    const at = S.t;
    let still;
    change("Freeze frame", () => {
      S.p.media.push(info);
      const right = splitClip(S.p, c, at);
      for (const o of clipsOn(S.p, c.track)) if (o.start >= at - 1e-6) o.start += hold;
      still = newClip("image", { media: info.id, start: at, duration: hold, name: info.name,
        fit: c.fit, x: c.x, y: c.y, scale: c.scale, rotation: c.rotation, opacity: c.opacity, flipH: c.flipH, flipV: c.flipV,
        crop: { ...c.crop }, radius: c.radius, blend: c.blend, fx: { ...c.fx }, chroma: c.chroma ? { ...c.chroma } : null });
      still.track = c.track;
      S.p.clips.push(still);
      void right;
    });
    select(still.id);
    ev.emit("media");
  },
  resize,
};
function resize(w, hh) {
  change("Video size", () => {
    const old = { w: S.p.width, h: S.p.height };
    S.p.width = w; S.p.height = hh;
    // text keeps its size relative to the frame
    const f = Math.min(w, hh) / Math.min(old.w, old.h);
    if (Math.abs(f - 1) > 0.01) for (const c of S.p.clips) if (c.type === "text" || c.type === "captions") c.size = Math.round(c.size * f);
  }, "size");
  layout();
}
function addMarker() {
  change("Add marker", () => { S.p.markers = (S.p.markers || []).filter((m) => Math.abs(m.t - S.t) > 1e-3).concat([{ t: S.t, label: "" }]).sort((a, b) => a.t - b.t); });
}

/* ---------------------------------------------------------------- playback */
let raf = 0;
async function play() {
  if (S.playing) return;
  const D = duration(S.p);
  if (D <= 0) return;
  const stopAt = S.loop && S.outPt !== null ? S.outPt : D;
  if (S.t >= stopAt - 0.5 / S.p.fps) S.t = S.loop && S.inPt !== null ? S.inPt : 0;
  S.playing = true;
  document.body.classList.add("playing");
  ev.emit("select");
  await S.audio.start(S.t);
  const loop = () => {
    if (!S.playing) return;
    let t = S.audio.now();
    const D2 = duration(S.p), stop2 = S.loop && S.outPt !== null ? S.outPt : D2;
    if (t >= stop2) {
      if (S.loop) { t = S.inPt ?? 0; S.audio.start(t); }
      else { S.t = D2; pause(); return; }
    }
    S.t = t;
    S.renderer.renderAt(t, { exact: false });
    ev.emit("time", t);
    raf = requestAnimationFrame(loop);
  };
  raf = requestAnimationFrame(loop);
}
function pause() {
  if (!S.playing) return;
  S.playing = false;
  cancelAnimationFrame(raf);
  S.audio.stop();
  document.body.classList.remove("playing");
  S.t = Math.round(S.t * S.p.fps) / S.p.fps;
  ev.emit("time", S.t); ev.emit("select");
  S.requestRender();
}
S.onSeekWhilePlaying = (t) => { S.t = t; S.audio.start(t); ev.emit("time", t); };
const toggle = () => (S.playing ? pause() : play());

function updateTime() {
  const i = $("#timeNow");
  if (document.activeElement !== i) i.value = fmtTime(S.t);
  $("#timeTotal").textContent = fmtTime(duration(S.p));
}
function bindTransport() {
  $("#btnPlay").onclick = toggle;
  $("#btnStart").onclick = () => seek(0);
  $("#btnEnd").onclick = () => seek(duration(S.p));
  $("#btnPrev").onclick = () => seek(S.t - 1 / S.p.fps);
  $("#btnNext").onclick = () => seek(S.t + 1 / S.p.fps);
  $("#btnLoop").onclick = (e) => { S.loop = !S.loop; e.currentTarget.setAttribute("aria-pressed", S.loop); };
  $("#btnSafe").onclick = (e) => e.currentTarget.setAttribute("aria-pressed", toggleSafe());
  $("#btnFull").onclick = () => { const f = $("#frame"); (document.fullscreenElement ? document.exitFullscreen() : (f.requestFullscreen || f.webkitRequestFullscreen).call(f)).catch?.(() => {}); };
  document.addEventListener("fullscreenchange", () => setTimeout(layout, 50));
  $("#btnSnap").onclick = snapshot;
  const ti = $("#timeNow");
  ti.addEventListener("change", () => { const v = parseTimeLoose(ti.value); if (isFinite(v)) seek(v); updateTime(); });
  ti.addEventListener("keydown", (e) => { if (e.key === "Enter") ti.blur(); });
  // timeline toolbar
  $("#btnSplit").onclick = () => actions.split();
  $("#btnDelete").onclick = (e) => actions.del(e.shiftKey);
  $("#btnDup").onclick = () => actions.duplicate();
  $("#btnDetach").onclick = () => actions.detach();
  $("#btnMarker").onclick = addMarker;
  $("#btnMagnet").onclick = (e) => { S.snap = !S.snap; e.currentTarget.setAttribute("aria-pressed", S.snap); e.currentTarget.classList.toggle("on", S.snap); };
}
function parseTimeLoose(s) { const p = String(s).trim().replace(",", ".").split(":").map(Number); return p.some((x) => !isFinite(x)) ? NaN : p.reduce((a, x) => a * 60 + x, 0); }
async function snapshot() {
  const c = document.createElement("canvas");
  c.width = S.p.width; c.height = S.p.height;
  const r = new Renderer(c, () => S.p, S.pool, { maxSide: Math.max(S.p.width, S.p.height) });
  try { await Fonts.ensureProject(S.p); await r.renderAt(S.t); const b = await new Promise((res) => c.toBlob(res, "image/png")); download(b, `${safeName(S.p.name)} ${fmtTime(S.t).replace(/[:.]/g, "-")}.png`); }
  finally { await r.close(); }
}

/* ---------------------------------------------------------------- keyboard */
function bindKeys() {
  addEventListener("keydown", (e) => {
    const tag = (e.target.tagName || "").toLowerCase();
    if (tag === "input" && !["range", "checkbox", "color", "button"].includes(e.target.type) || tag === "textarea" || tag === "select" || e.target.isContentEditable) return;
    if (document.querySelector("dialog[open]") || !S.open) return;
    const mod = e.metaKey || e.ctrlKey, k = e.key;
    const go = (fn) => { e.preventDefault(); fn(); };
    if (k === " " && !mod) return go(toggle);
    if (mod && k.toLowerCase() === "z") return go(() => (e.shiftKey ? S.history.redo() : S.history.undo()));
    if (mod && k.toLowerCase() === "y") return go(() => S.history.redo());
    if (mod && k.toLowerCase() === "d") return go(actions.duplicate);
    if (mod && k.toLowerCase() === "c") return go(actions.copy);
    if (mod && k.toLowerCase() === "v") return go(actions.paste);
    if (mod && k.toLowerCase() === "a") return go(() => select(S.p.clips.map((c) => c.id)));
    if (mod && k.toLowerCase() === "e") return go(openExport);
    if (mod && k.toLowerCase() === "s") return go(saveFile);
    if (mod && k.toLowerCase() === "b") return go(actions.split);
    if (mod) return;
    if (k === "ArrowLeft") return go(() => seek(S.t - (e.shiftKey ? 1 : 1 / S.p.fps)));
    if (k === "ArrowRight") return go(() => seek(S.t + (e.shiftKey ? 1 : 1 / S.p.fps)));
    if (k === "ArrowUp" || k === "ArrowDown") return go(() => jumpCut(k === "ArrowUp" ? -1 : 1));
    if (k === "Home") return go(() => seek(0));
    if (k === "End") return go(() => seek(duration(S.p)));
    if (k === "Delete" || k === "Backspace") return go(() => actions.del(e.shiftKey));
    if (k === "Escape") return go(() => select([]));
    if (k === "s" || k === "S") return go(actions.split);
    if (k === "m" || k === "M") return go(addMarker);
    if (k === "i" || k === "I") return go(() => { S.inPt = S.t; if (S.outPt !== null && S.outPt <= S.t) S.outPt = null; renderTimeline(); });
    if (k === "o" || k === "O") return go(() => { S.outPt = S.t; if (S.inPt !== null && S.inPt >= S.t) S.inPt = null; renderTimeline(); });
    if (k === "x" && e.altKey) return go(() => { S.inPt = S.outPt = null; renderTimeline(); });
    if (k === "+" || k === "=") return go(() => $("#btnZoomIn").click());
    if (k === "-") return go(() => $("#btnZoomOut").click());
    if (k === "?") return go(shortcuts);
    if (k === "l" || k === "L") return go(() => $("#btnLoop").click());
  });
}
function jumpCut(dir) {
  const pts = [...new Set([0, ...S.p.clips.flatMap((c) => [c.start, end(c)]), ...(S.p.markers || []).map((m) => m.t)])].sort((a, b) => a - b);
  const eps = 0.5 / S.p.fps;
  const target = dir < 0 ? pts.filter((x) => x < S.t - eps).pop() : pts.find((x) => x > S.t + eps);
  if (target !== undefined) seek(target);
}
function shortcuts() {
  const K = [["Space", "Play or pause"], ["← →", "One frame back or forward (with ⇧: one second)"], ["↑ ↓", "Previous or next cut"], ["S", "Split at the playhead"],
    ["Delete", "Delete (⇧Delete: and close the gap)"], ["⌘Z  ⇧⌘Z", "Undo, redo"], ["⌘C  ⌘V", "Copy, paste at the playhead"], ["⌘D", "Duplicate"], ["⌘A", "Select everything"],
    ["M", "Add a marker"], ["I  O", "Start and end of the part to export (⌥X: clear)"], ["L", "Loop"], ["+ −", "Zoom the timeline (or ⌘ + wheel)"], ["⌘E", "Export"], ["⌘S", "Save the project as a file"],
    ["⇧ while dragging", "No snapping"], ["⌥ while moving in the preview", "No guides"]];
  dialog(tr("Keyboard shortcuts"), h("div.keys", {}, K.flatMap(([a, b]) => [h("span", {}, h("kbd", { "data-noi18n": "" }, a)), h("span", {}, tr(b))])));
}

/* ---------------------------------------------------------------- top bar */
function bindBar() {
  const name = $("#projName");
  name.addEventListener("change", () => change("Rename", () => { S.p.name = name.value.trim() || tr("Untitled video"); }));
  name.addEventListener("keydown", (e) => { if (e.key === "Enter") name.blur(); });
  $("#btnUndo").onclick = () => S.history.undo();
  $("#btnRedo").onclick = () => S.history.redo();
  $("#btnExport").onclick = openExport;
  $("#btnSize").onclick = (e) => menu(e.currentTarget, [{ header: tr("Video size") }, ...SIZES.map((s) => ({ label: `${tr(s.label)} – ${s.w}×${s.h}`, on: s.w === S.p.width && s.h === S.p.height, onclick: () => resize(s.w, s.h) })), "-",
    { label: tr("More settings…"), onclick: () => { select([]); document.body.classList.add("ins-open"); } }]);
  $("#btnProject").onclick = (e) => menu(e.currentTarget, [
    { label: tr("New video"), onclick: () => { saveNow(); showStart(); } },
    { label: tr("Open a project file…"), onclick: () => $("#fileProject").click() },
    { label: tr("All my videos"), onclick: () => { saveNow(); showStart(); } },
    "-",
    { label: tr("Save the project as a file (HyperFrames)"), onclick: saveFile },
    "-",
    { label: tr("Video size…"), onclick: () => $("#btnSize").offsetParent ? $("#btnSize").click() : (select([]), document.body.classList.add("ins-open")) },
    { label: tr("Language…"), onclick: () => langMenu($("#btnProject")) },
    { label: tr("Keyboard shortcuts"), onclick: shortcuts },
  ]);
  const langMenu = (anchor) => {
    const I = window.I18N;
    menu(anchor, [{ label: tr("Browser language"), on: I.auto, onclick: () => { saveNow(); I.set("auto"); } }, "-",
      ...I.languages.map((l) => ({ label: l.name, noi18n: true, on: !I.auto && I.lang === l.code, onclick: () => { saveNow(); I.set(l.code); } }))]);
  };
  $("#btnLang").onclick = (e) => langMenu(e.currentTarget);
  $("#langName").textContent = (window.I18N.languages.find((l) => l.code === window.I18N.lang) || {}).name || "English";
  const home = (window.I18N && window.I18N.lang && window.I18N.lang !== "en" ? `/${window.I18N.lang}/` : "/");
  $("#home").href = home; $("#homeLink").href = home;
  $("#fileProject").onchange = (e) => { const f = [...e.target.files]; e.target.value = ""; if (f.length) openProjectFiles(f); };
  // phones and small windows: the properties open when a clip is selected
  ev.on("select", () => { if (innerWidth <= 980) document.body.classList.toggle("ins-open", S.sel.size > 0); });
  // files dropped anywhere in the editor
  addEventListener("dragover", (e) => { if (e.dataTransfer.types.includes("Files")) e.preventDefault(); });
  addEventListener("drop", (e) => {
    if (!e.dataTransfer.files.length || e.defaultPrevented) return;
    e.preventDefault();
    if (!S.open || !$("#start").hidden) return;
    importFiles([...e.dataTransfer.files], { at: S.t, track: null });
  });
}
function updateBar() {
  if (!S.p) return;
  const n = $("#projName");
  if (document.activeElement !== n) n.value = S.p.name;
  const s = SIZES.find((x) => x.w === S.p.width && x.h === S.p.height);
  $("#sizeLabel").textContent = s ? s.id : `${S.p.width}×${S.p.height}`;
  $("#btnUndo").disabled = !S.history.undo$.length;
  $("#btnRedo").disabled = !S.history.redo$.length;
  $("#btnExport").disabled = !S.p.clips.length;
  updateTime();
}

/* ---------------------------------------------------------------- start screen */
function bindStart() {
  const sizes = $("#sizes");
  for (const s of SIZES) {
    const r = s.w / s.h, bw = r >= 1 ? 46 : 46 * r, bh = r >= 1 ? 46 / r : 46;
    const shape = h("span.shape"); shape.style.width = bw + "px"; shape.style.height = bh + "px";
    sizes.append(h("button.size", { onclick: () => newVideo({ ...s, fixed: true }) }, shape, h("b", {}, tr(s.label)), h("span", { "data-noi18n": "" }, `${s.w} × ${s.h}`)));
  }
  $("#pickStart").onclick = () => { S.pendingPick = { sequence: true, adapt: true, startNew: true }; $("#fileMedia").click(); };
  $("#fileMedia").onchange = async (e) => {
    const f = [...e.target.files]; e.target.value = "";
    if (!f.length) return;
    const o = S.pendingPick || { library: true }; S.pendingPick = null;
    if (o.startNew) return newVideo(SIZES[0], f);
    importFiles(f, o);
  };
  $("#openProject").onclick = () => $("#fileProject").click();
  $("#startAI").onclick = async () => { await newVideo(SIZES[0]); S.openAI && S.openAI("none"); };
  const drop = $("#drop");
  drop.addEventListener("dragover", (e) => { e.preventDefault(); drop.classList.add("over"); });
  drop.addEventListener("dragleave", () => drop.classList.remove("over"));
  drop.addEventListener("drop", (e) => {
    e.preventDefault(); drop.classList.remove("over");
    const f = [...e.dataTransfer.files];
    if (!f.length) return;
    if (f.some((x) => PROJECT.test(x.name) && !SUBS.test(x.name))) openProjectFiles(f); else newVideo(SIZES[0], f);
  });
}
async function showStart() {
  if (S.playing) pause();
  S.open = false;
  sessionStorage.removeItem("qc.open");
  $("#start").hidden = false;
  const list = $("#recent");
  const all = await store.listProjects().catch(() => []);
  list.replaceChildren();
  if (!all.length) list.append(h("p.muted", {}, tr("No video yet.")));
  for (const r of all) {
    const th = h("div.th"); if (r.thumb) th.style.backgroundImage = `url(${r.thumb})`;
    const el = h("div.proj", {}, h("button", { style: { all: "unset", display: "block", cursor: "pointer", width: "100%" }, onclick: () => openStored(r.id) }, th,
      h("div.meta", {}, h("b", { "data-noi18n": "" }, r.name), h("span", {}, `${r.width}×${r.height} · ${fmtTime(r.duration).replace(/\.\d\d$/, "")} · ${new Date(r.modified).toLocaleDateString(document.documentElement.lang, { day: "numeric", month: "short" })}`))),
      h("button.x", { title: tr("Delete this video"), "aria-label": tr("Delete this video"), onclick: async () => { if (await confirmBox(tr("Delete this video?"), tf("“{name}” and its files are removed from this browser. Your original files are not touched.", { name: r.name }), tr("Delete"), true)) { await store.deleteProject(r.id); showStart(); } } }, icon(ICONS.trash)));
    list.append(el);
  }
  const sp = await store.space();
  $("#spaceNote").textContent = sp && sp.quota ? tf("Space used in this browser: {u} of {q}.", { u: fmtSize(sp.used), q: fmtSize(sp.quota) }) : "";
}

/* ---------------------------------------------------------------- saving a file, export */
async function saveFile() {
  if (!S.p.clips.length && !S.p.media.length) { toast(tr("Add something to the video first.")); return; }
  const note = toast(tr("Preparing the project file…"), { ms: 60000 });
  try { const zip = await exportZip(S.p, S.pool); download(zip, safeName(S.p.name) + ".zip"); toast(tr("Saved: a ZIP with the video's files. Open it here again, or render it with HyperFrames.")); }
  catch (e) { toast(tr(e.message), { err: true }); }
  finally { note.remove(); }
}

const RES = [[0, "Same as the video"], [2160, "4K (2160p)"], [1440, "1440p"], [1080, "Full HD (1080p)"], [720, "HD (720p)"], [480, "480p"], [360, "360p"]];
async function openExport() {
  const waiting = S.p.media.filter((m) => m.pending && !m.failed);
  if (waiting.length && !(await confirmBox(tr("AI clips are still being made"), tf("{n} AI clips are not ready yet: they would be black in the export. Export anyway?", { n: waiting.length }), tr("Export anyway")))) return;
  if (!S.p.clips.length) return;
  if (S.playing) pause();
  const caps = await capabilities(S.p.width, S.p.height);
  const fmt = h("select", {}, Object.entries(FORMATS).filter(([k]) => caps[k]).map(([k, v]) => h("option", { value: k }, tr(v.label))));
  const res = h("select", {}, RES.filter(([v]) => v === 0 || v <= Math.max(S.p.width, S.p.height)).map(([v, l]) => { const o = outputSize(S.p, v); return h("option", { value: v }, `${tr(l)} – ${o.w}×${o.h}`); }));
  res.value = Math.min(S.p.width, S.p.height) > 1080 ? "1080" : "0";
  const fps = h("select", {}, [24, 25, 30, 50, 60].map((f) => h("option", { value: f }, tf("{n} frames a second", { n: f }))));
  fps.value = S.p.fps;
  const q = h("select", {}, [["medium", "Good (smaller file)"], ["high", "High"], ["max", "Very high (large file)"], ["low", "Small file"]].map(([v, l]) => h("option", { value: v }, tr(l))));
  q.value = "high";
  const gifW = h("select", {}, [320, 480, 640, 800].map((w) => h("option", { value: w }, tf("{n} pixels wide", { n: w }))));
  gifW.value = "480";
  const hasRange = S.inPt !== null || S.outPt !== null;
  const D = duration(S.p);
  const range = h("select", {}, h("option", { value: "all" }, tf("The whole video ({d})", { d: fmtTime(D) })), hasRange ? h("option", { value: "part" }, tf("From {a} to {b}", { a: fmtTime(S.inPt ?? 0), b: fmtTime(S.outPt ?? D) })) : null);
  if (hasRange) range.value = "part";
  const rows = {
    res: h("div.row", {}, h("label", {}, tr("Resolution")), res), fps: h("div.row", {}, h("label", {}, tr("Frame rate")), fps),
    q: h("div.row", {}, h("label", {}, tr("Quality")), q), gif: h("div.row", {}, h("label", {}, tr("Width")), gifW),
  };
  const info = h("p.muted.small", { style: { margin: 0 } });
  const prog = h("div", { hidden: true }, h("div.bar-prog", {}, h("div")), h("p.muted.small", { style: { margin: "6px 0 0" } }));
  const upd = () => {
    const f = fmt.value, video = !!FORMATS[f].video;
    rows.res.hidden = rows.q.hidden = !video; rows.fps.hidden = f === "gif" ? false : !video; rows.gif.hidden = f !== "gif";
    info.textContent = f === "gif" ? tr("GIFs have no sound and get large: keep them short.") : video ? tf("Video {v}, sound {a}. Made on this device, nothing is uploaded.", { v: (caps[f].video || "").toUpperCase(), a: (caps[f].audio || "").toUpperCase() }) : tr("Only the sound of the video.");
  };
  fmt.onchange = upd; upd();
  const body = h("div", { style: { display: "grid", gap: "10px" } }, h("div.row", {}, h("label", {}, tr("Format")), fmt), rows.res, rows.fps, rows.q, rows.gif, h("div.row", {}, h("label", {}, tr("Part")), range), info, prog);
  let ctrl = null;
  await dialog(tr("Export the video"), body, [
    { label: tr("Cancel"), onclick: (close) => { if (ctrl) ctrl.abort(); else close(null); } },
    { label: tr("Export"), primary: true, id: "doExport", onclick: async (close) => {
      if (ctrl) return;
      const f = fmt.value, o = outputSize(S.p, +res.value);
      const from = range.value === "part" ? (S.inPt ?? 0) : 0, to = range.value === "part" ? (S.outPt ?? D) : D;
      const name = `${safeName(S.p.name)}.${FORMATS[f].ext}`;
      let writable = null;
      // straight to disk where the browser can (large videos never fill the memory)
      if (window.showSaveFilePicker && f !== "gif" && !window.QC_NO_PICKER) {
        try {
          const handle = await showSaveFilePicker({ suggestedName: name, types: [{ description: tr(FORMATS[f].label), accept: { [FORMATS[f].mime]: ["." + FORMATS[f].ext] } }] });
          writable = await handle.createWritable();
        } catch (e) { if (e.name === "AbortError") return; writable = null; }
      }
      ctrl = new AbortController();
      prog.hidden = false;
      for (const el of body.querySelectorAll("select")) el.disabled = true;
      $("#doExport").disabled = true;
      const bar = prog.querySelector(".bar-prog div"), txt = prog.querySelector("p");
      const t0 = performance.now();
      try {
        const blob = await exportVideo(S.p, S.pool, { format: f, w: o.w, h: o.h, fps: +fps.value, quality: q.value, from, to, writable, gifWidth: +gifW.value },
          (x, d) => { bar.style.width = (x * 100).toFixed(1) + "%"; txt.textContent = tf("{p} % · frame {f} of {n}", { p: Math.round(x * 100), f: d.frame || "", n: d.frames || "" }) + (d.eta ? " · " + tf("about {s} s left", { s: Math.ceil(d.eta) }) : ""); }, ctrl.signal);
        const secs = ((performance.now() - t0) / 1000).toFixed(1);
        if (blob) download(blob, name);
        if (writable) try { await writable.close(); } catch (e) {}
        close(true);
        toast(blob ? tf("Exported: {name} ({size}, {s} s).", { name, size: fmtSize(blob.size), s: secs }) : tf("Saved: {name} ({s} s).", { name, s: secs }));
      } catch (e) {
        if (writable) try { await writable.abort(); } catch (x) {}
        if (e.name === "AbortError") { close(null); toast(tr("Export cancelled.")); }
        else { close(null); toast(tr("The export failed: ") + tr(e.message), { err: true }); console.error(e); }
      }
    } },
  ]);
}

boot().catch((e) => { console.error(e); toast(tr("The editor could not start: ") + e.message, { err: true }); });
export { importFiles, play, pause, openStored, newVideo, setProject, openExport, saveFile };
