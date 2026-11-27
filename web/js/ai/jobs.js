/* Quickcli.ps AI studio - generation jobs.
 *
 * A job asks one provider for one result (a video, a picture, a voice-over). It is kept in this
 * browser (IndexedDB) with what it needs to go on after a reload: the provider's own job id, the
 * inputs to start again from, where the result goes. While it runs, the timeline shows a
 * placeholder clip (with a spinner) of the length asked for; when the result arrives it becomes a
 * normal media file of the project, kept in this browser like any other. */
import { S, ev, change, touch } from "../state.js";
import { uid, t as tr, tf } from "../util.js";
import { newClip, placeClip, end, mediaOf, clipById, maxDuration, newTrack } from "../model.js";
import * as store from "../store.js";
import { toast } from "../ui.js";
import { PROVIDERS, modelOf } from "./providers.js";
import { aiError, sleep } from "./net.js";
import { mediaFrame } from "./frames.js";

const running = new Map();          // job id -> AbortController
const listeners = new Set();
export const onJobs = (f) => { listeners.add(f); return () => listeners.delete(f); };
const notify = (job) => { for (const f of listeners) try { f(job); } catch (e) {} };
let jobs = [];                       // jobs of the open project, newest first
export const list = () => jobs;
export const byId = (id) => jobs.find((j) => j.id === id);
export const isActive = (j) => j.status === "queued" || j.status === "running" || j.status === "waiting";
export const activeCount = () => jobs.filter(isActive).length;

const KIND_TYPE = { video: "video", image: "image", speech: "audio", music: "audio" };

/**
 * Start a generation.
 * spec: {kind, provider, model, prompt, params, inputs: {image, endImage, video, refImages, parent},
 *        place: {mode: "at"|"after"|"above"|"replace"|"library", at, track, clip, duration}, name, group}
 * Returns the job. The placeholder clip is added as one undoable step.
 */
export async function create(spec) {
  const def = PROVIDERS[spec.provider];
  const model = modelOf(spec.provider, spec.model);
  if (!def || !model) throw aiError("This model is not available.", "model");
  const type = KIND_TYPE[spec.kind] || "video";
  const job = {
    id: uid("j"), projectId: S.p.id, created: Date.now(), status: "queued", progress: 0, error: null,
    kind: spec.kind, provider: spec.provider, model: spec.model, prompt: spec.prompt || "", params: spec.params || {},
    inputs: spec.inputs || {}, place: spec.place || { mode: "at", at: S.t }, group: spec.group || null,
    name: spec.name || (spec.prompt || tr("AI clip")).slice(0, 60), remote: null, mediaId: uid("m"),
    label: `${def.name} · ${model.label}`,
  };
  const dur = spec.place && spec.place.duration ? spec.place.duration : model.durationOf ? model.durationOf(job.params) : (job.params.duration || (type === "image" ? 5 : 5));
  // a placeholder media and clip, so the result has its place on the timeline right away
  const m = { id: job.mediaId, name: job.name + extOf(type), type, duration: type === "image" ? 0 : dur, width: S.p.width, height: S.p.height,
    hasVideo: type !== "audio", hasAudio: type !== "image", fps: S.p.fps, pending: job.id, ai: { provider: job.provider, model: job.model, prompt: job.prompt } };
  jobs.unshift(job);                                // known before the placeholder appears
  change(tr("AI clip"), () => {
    S.p.media.push(m);
    if (job.place.mode !== "library") {
      const c = newClip(type, { media: m.id, duration: dur, name: m.name });
      c.aiAutoDur = true;
      placeResult(c, job.place);
      job.clipId = c.id;
    }
  });
  await store.putJob(await pack(job));
  notify(job);
  pump();
  return job;
}
const extOf = (type) => (type === "image" ? ".png" : type === "audio" ? ".mp3" : ".mp4");

/** Where a new clip goes: at a time, after a clip, above a clip, instead of a clip. */
function placeResult(c, place) {
  const p = S.p;
  const ref = place.clip ? clipById(p, place.clip) : null;
  if (place.mode === "replace" && ref) {
    c.start = ref.start; c.track = ref.track;
    c.x = ref.x; c.y = ref.y; c.scale = ref.scale; c.fit = ref.fit || c.fit;
    p.clips.splice(p.clips.indexOf(ref), 1);
    p.clips.push(c);
    return;
  }
  if (place.mode === "above" && ref) {
    const i = p.tracks.findIndex((t) => t.id === ref.track);
    const above = p.tracks[i - 1];
    const free = above && above.kind === "visual" && !p.clips.some((x) => x.track === above.id && x.start < ref.start + c.duration && end(x) > ref.start);
    let tid = free ? above.id : null;
    if (!tid) { const t = newTrack("visual", tr("AI")); p.tracks.splice(Math.max(0, i), 0, t); tid = t.id; }
    c.start = ref.start; c.track = tid; p.clips.push(c);
    return;
  }
  if (place.mode === "after" && ref) {
    const at = end(ref);
    // push the clips after it on its track to make room (like inserting a shot)
    for (const x of p.clips) if (x.track === ref.track && x !== ref && x.start >= at - 1e-6) x.start += c.duration;
    c.start = at; c.track = ref.track; p.clips.push(c);
    return;
  }
  placeClip(p, c, place.at ?? S.t, place.track || null);
}

/* ------------------------------------------------------------------ running */
const MAX_PER_PROVIDER = 3;
function pump() {
  for (const job of jobs.slice().reverse()) {
    if (!isActive(job)) continue;
    if (running.has(job.id)) continue;
    const busy = [...running.keys()].map(byId).filter((j) => j && j.provider === job.provider).length;
    if (busy >= MAX_PER_PROVIDER) continue;
    run(job);
  }
}
async function save(job) { try { await store.putJob(await pack(job)); } catch (e) { console.warn(e); } notify(job); }
/* Blobs are kept as bytes: Safari cannot keep a Blob in its database */
async function pack(v) {
  if (v instanceof Blob) return { $blob: await v.arrayBuffer(), type: v.type };
  if (Array.isArray(v)) return Promise.all(v.map(pack));
  if (v && typeof v === "object" && !(v instanceof ArrayBuffer)) { const o = {}; for (const [k, x] of Object.entries(v)) o[k] = await pack(x); return o; }
  return v;
}
function unpack(v) {
  if (v && typeof v === "object" && v.$blob instanceof ArrayBuffer) return new Blob([v.$blob], { type: v.type || "" });
  if (Array.isArray(v)) return v.map(unpack);
  if (v && typeof v === "object" && !(v instanceof ArrayBuffer) && !(v instanceof Blob)) { const o = {}; for (const [k, x] of Object.entries(v)) o[k] = unpack(x); return o; }
  return v;
}

async function run(job) {
  const ac = new AbortController();
  running.set(job.id, ac);
  const def = PROVIDERS[job.provider], model = modelOf(job.provider, job.model);
  const io = { signal: ac.signal, progress: (f) => { job.progress = Math.max(job.progress || 0, Math.min(0.99, f)); notify(job); } };
  try {
    if (!def || !model) throw aiError("This model is no longer available.", "model");
    // a shot that starts from the last frame of another one waits for it
    if (job.inputs.imageFrom && !job.inputs.image) {
      job.status = "waiting"; await save(job);
      const dep = await waitDone(job.inputs.imageFrom, ac.signal);
      job.inputs.image = await mediaFrame(dep.mediaId, -0.05);
    }
    job.status = "running"; job.error = null; await save(job);
    const a = def.run[job.kind];
    if (!a) throw aiError(`${def.name} cannot make this.`, "kind");
    if (!job.remote) { job.remote = await a.start(job, model, io); job.started = Date.now(); await save(job); }
    let result = job.remote.result || null;
    // poll, a little slower as time goes on
    for (let i = 0; !result; i++) {
      if (ac.signal.aborted) throw aiError("Cancelled.", "cancelled");
      const st = await a.check(job, model, io);
      if (st.progress !== undefined) io.progress(st.progress);
      else io.progress(estimate(job, model));
      if (st.state === "failed") throw aiError(st.error || tr("The provider could not make it."), "failed");
      if (st.state === "done") { result = st.result; break; }
      await sleep(Math.min(15000, 3000 + i * 500), ac.signal);
    }
    const blob = result.blob || (await a.fetch(job, model, result, io));
    await finish(job, blob);
  } catch (e) {
    if (e.code === "cancelled") { job.status = "cancelled"; job.error = null; const x = apiOf(job); if (x && x.cancel && job.remote) Promise.resolve(x.cancel(job, model, io)).catch(() => {}); }
    else { job.status = "failed"; job.error = e.message || String(e); console.warn(e); }
    await save(job);
    markFailed(job);
    if (job.status === "failed") toast(tf("AI: {name} failed: {why}", { name: job.name, why: job.error }), { err: true, ms: 9000 });
  } finally {
    running.delete(job.id);
    pump();
  }
}
async function waitDone(id, signal) {
  for (;;) {
    const d = byId(id);
    if (!d) throw aiError(tr("The shot this one starts from is gone."), "dep");
    if (d.status === "done" && S.pool.get(d.mediaId)) return d;
    if (d.status === "failed" || d.status === "cancelled") throw aiError(tr("The shot this one starts from did not work."), "dep");
    await sleep(1000, signal);
  }
}
const apiOf = (job) => PROVIDERS[job.provider] && PROVIDERS[job.provider].run[job.kind];
/** A progress guess from the time it usually takes (providers rarely say). */
function estimate(job, model) {
  const el = (Date.now() - (job.started || job.created)) / 1000, typ = model.typical || 90;
  return 1 - Math.exp(-el / typ);
}

/** The result arrived: it becomes the media file the placeholder stood for. */
async function finish(job, blob) {
  if (!blob || !blob.size) throw aiError("The provider sent an empty file.", "empty");
  const type = KIND_TYPE[job.kind];
  const file = new File([blob], (job.name || "AI") + (blob.type.includes("webm") ? ".webm" : blob.type.includes("png") ? ".png" : blob.type.includes("jpeg") ? ".jpg" : blob.type.includes("wav") ? ".wav" : extOf(type)), { type: blob.type || "" });
  const info = await S.actions.probe(file);
  info.id = job.mediaId; info.name = file.name;
  info.ai = { provider: job.provider, model: job.model, prompt: job.prompt, remote: job.remote && job.remote.id && job.remote.id !== "sync" ? job.remote.id : null, created: job.created };
  job.status = "done"; job.progress = 1; job.result = { info, finished: Date.now() };
  job.inputs = slimInputs(job.inputs);             // inputs are not needed any more
  await S.actions.adoptMedia(info, file);
  apply(job);
  await save(job);
  toast(tf("AI: {name} is ready", { name: job.name }));
}
const slimInputs = (inp) => { const o = {}; for (const [k, v] of Object.entries(inp || {})) if (!(v instanceof Blob) && !(Array.isArray(v) && v.some((x) => x instanceof Blob))) o[k] = v; return o; };

/** Put a finished job's media info into the project (also after an undo brought back the placeholder). */
function apply(job) {
  const m = S.p.media.find((x) => x.id === job.mediaId);
  if (!m || !job.result) return false;
  const pend = !!m.pending;
  Object.assign(m, job.result.info); delete m.pending; delete m.failed;
  for (const c of S.p.clips.slice()) if (c.media === m.id) {
    if (c.aiAutoDur && m.type !== "image") {
      const md = maxDuration(S.p, c), was = c.duration, oldEnd = end(c);
      if (isFinite(md)) c.duration = Math.max(0.1, md);
      // shots made to follow each other (storyboard, continue, join) stay joined when one is shorter or longer
      const delta = c.duration - was;
      if (Math.abs(delta) > 1e-3 && (job.group || (job.place && job.place.mode === "after"))) {
        for (const x of S.p.clips) if (x !== c && x.track === c.track && x.start >= oldEnd - 1e-3) x.start = Math.max(0, x.start + delta);
      }
    }
    delete c.aiAutoDur;
  }
  if (pend) { touch("ai"); ev.emit("media"); }
  return pend;
}
function markFailed(job) {
  const m = S.p && S.p.media.find((x) => x.id === job.mediaId);
  if (!m) return;
  m.failed = job.status === "cancelled" ? tr("Cancelled") : job.error;
  touch("ai"); ev.emit("media");
}

/* ------------------------------------------------------------------ user actions */
export function cancel(id) { const ac = running.get(id); if (ac) ac.abort(); else { const j = byId(id); if (j && j.status === "queued") { j.status = "cancelled"; save(j); markFailed(j); } } }
export async function retry(id) {
  const j = byId(id);
  if (!j || (j.status !== "failed" && j.status !== "cancelled")) return;
  if (!hasInputs(j)) { toast(tr("The pictures this job started from are gone: make it again from the AI panel."), { err: true }); return; }
  j.status = "queued"; j.error = null; j.progress = 0; j.remote = null;
  const m = S.p.media.find((x) => x.id === j.mediaId);
  if (m) { delete m.failed; m.pending = j.id; touch("ai"); ev.emit("media"); }
  await save(j); pump();
}
const hasInputs = (j) => !j.inputsSlim;
/** Forget a job (its result, if any, stays in the project). */
export async function remove(id) {
  cancel(id);
  jobs = jobs.filter((j) => j.id !== id);
  await store.deleteJob(id).catch(() => {});
  notify(null);
}
/** A job's state text for people. */
export function stateText(j) {
  if (j.status === "queued") return tr("Waiting…");
  if (j.status === "waiting") return tr("Waits for the shot before");
  if (j.status === "running") return tf("Making it… {p}%", { p: Math.round((j.progress || 0) * 100) });
  if (j.status === "done") return tr("Ready");
  if (j.status === "cancelled") return tr("Cancelled");
  return tf("Failed: {why}", { why: j.error || "" });
}

/* ------------------------------------------------------------------ project open, undo */
/** A project was opened: load its jobs, go on with unfinished ones. */
export async function opened() {
  for (const ac of running.values()) ac.abort();
  running.clear();
  try { jobs = (await store.jobsOf(S.p.id)).map(unpack).sort((a, b) => b.created - a.created); } catch (e) { jobs = []; }
  for (const j of jobs) if (j.status === "running" || j.status === "waiting") j.status = "queued";
  reconcile();
  notify(null);
  pump();
}
/** After undo/redo or a reload: placeholders whose job is done get their media again. */
export function reconcile() {
  if (!S.p) return;
  let changed = false;
  for (const m of S.p.media) {
    if (!m.pending) continue;
    const j = byId(m.pending);
    if (j && j.status === "done") changed = apply(j) || changed;
    else if (j && (j.status === "failed" || j.status === "cancelled")) { if (!m.failed) { m.failed = j.error || tr("Cancelled"); changed = true; } }
    else if (!j) { m.failed = tr("This AI job is not in this browser."); changed = true; }
  }
  if (changed) { touch("ai"); ev.emit("media"); }
}
ev.on("history", (kind) => { if (kind === "undo" || kind === "redo") setTimeout(reconcile, 0); });
S.ai = { opened, reconcile };
