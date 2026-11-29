/* Quickcli.ps AI studio - what the AI panel, the clip menu and the assistant ask for:
 * make a video, picture or voice-over from a prompt; change or continue a clip; make a shot that
 * joins two clips; a storyboard of shots joined on the timeline. It chooses the inputs (frames,
 * clip), the model's options and where the result goes, then starts a job. */
import { S, ev, change, touch } from "../state.js";
import { t as tr, tf } from "../util.js";
import { end, clipById, mediaOf, clipsOn, newTrack, placeClip } from "../model.js";
import { PROVIDERS, MODELS, modelOf, priceOf, snapDuration, discover } from "./providers.js";
import * as jobs from "./jobs.js";
import { frameAt, firstFrame, lastFrame, clipVideo, normalizeImage } from "./frames.js";
import { aiError, prefs, setPref, key, nearestRatio } from "./net.js";
import * as AWS from "./aws.js";
import { pickColor, applyColor } from "../autocolor.js";

/* ------------------------------------------------------------------ which models are ready */
let ready = new Set(), busy = null;
/** Look again at which providers are connected, and what they offer. */
export function refresh() {
  if (busy) return busy;
  busy = (async () => {
    const r = new Set();
    for (const def of Object.values(PROVIDERS)) {
      if (def.aws) { if (AWS.connection()) r.add(def.id); continue; }
      if (key(def.id)) r.add(def.id);
    }
    ready = r;
    await discover(r).catch((e) => console.warn(e));
    ev.emit("ai-setup");
    return r;
  })().finally(() => { busy = null; });
  return busy;
}
export const isReady = (provider) => ready.has(provider);
/** Models of a kind ("video", "image", "speech", "chat") whose provider is set up, best first. */
export function available(kind, need = {}) {
  return MODELS.filter((m) => m.kind === kind && !m.hidden && ready.has(m.provider) && Object.entries(need).every(([k, v]) => !v || (m.caps && m.caps[k])));
}
/** The model to use: the one asked for, else the user's last choice, else the first that can. */
export function choose(kind, wanted, need = {}) {
  const list = available(kind, need);
  const find = (id) => id && list.find((m) => m.ref === id || m.id === id || m.ref.endsWith("/" + id));
  const m = find(wanted) || find(prefs()["model." + kind]) || list[0];
  if (!m) {
    const any = MODELS.filter((x) => x.kind === kind && Object.entries(need).every(([k, v]) => !v || (x.caps && x.caps[k])));
    throw aiError(any.length ? tf("No AI model that can do this is set up. Add one of these in AI › Settings: {list}", { list: [...new Set(any.map((x) => PROVIDERS[x.provider].name))].join(", ") }) : tr("No AI model can do this yet."), "not_setup");
  }
  return m;
}
export const remember = (kind, ref) => setPref("model." + kind, ref);

/** For the assistant: what is set up, and what each model can do. */
export function catalogue() {
  const can = (m) => Object.entries({ text: "text to " + m.kind, image: "start frame", endImage: "end frame", video: "video to video", extend: "extend", refs: "reference pictures", audio: "makes sound" }).filter(([k]) => m.caps && m.caps[k]).map(([, v]) => v);
  const models = MODELS.filter((m) => ready.has(m.provider) && !m.hidden && m.kind !== "chat").map((m) => ({ id: m.ref, label: `${PROVIDERS[m.provider].name} ${m.label}`, kind: m.kind, can: m.kind === "video" ? can(m) : [m.kind], durations: m.durations, ratios: m.ratios, price: m.priceText || null }));
  const def = (k) => { try { return choose(k).ref; } catch (e) { return null; } };
  return { models, default_video: def("video"), default_image: def("image"), default_speech: def("speech") };
}

/* ------------------------------------------------------------------ making things */
/**
 * o: {kind, model (ref), prompt, negative, duration, ratio, resolution, audio, seed, voice, count,
 *     start: "none"|"playhead"|Blob|{clip, which:"first"|"last"}, endOn: Blob|{clip, which},
 *     refs: [Blob], video: Blob|{clip}, parent, place, name, group}
 */
export async function generate(o) {
  const need = {};
  if (o.start && o.start !== "none") need.image = true;
  if (o.endOn) need.endImage = true;
  if (o.video) need.video = true;
  const m = o.modelObj || choose(o.kind, o.model, need);
  // a model that only starts from a picture starts from the frame at the playhead
  if (m.needs && m.needs.image && (!o.start || o.start === "none") && !o.imageFrom && !(o.parent)) o = { ...o, start: "playhead" };
  if (m.needs && m.needs.video && !o.video) throw aiError(tr("This model changes a clip: select a video clip and choose “Change this clip”."));
  const params = paramsFor(m, o);
  if (o.video) params.edit = true;
  const inputs = {};
  if (o.start && o.start !== "none") inputs.image = await asImage(o.start, m);
  if (o.endOn) inputs.endImage = await asImage(o.endOn, m);
  if (o.refs && o.refs.length) inputs.refs = await Promise.all(o.refs.map((b) => normalizeImage(b)));
  if (o.video) inputs.video = o.video instanceof Blob ? o.video : await clipVideo(clipById(S.p, o.video.clip), { maxSeconds: m.maxInputSeconds || 30 });
  if (o.parent) inputs.parent = o.parent;
  if (o.imageFrom) inputs.imageFrom = o.imageFrom;
  const count = Math.max(1, Math.min(4, o.count || 1));
  const out = [];
  for (let i = 0; i < count; i++) {
    const place = { ...(o.place || { mode: "at", at: S.t }) };
    if (i > 0 && place.mode === "at") place.at = (place.at ?? S.t);          // variations stack on new tracks
    const dur = m.kind === "image" ? (o.duration || 5) : m.kind === "speech" ? Math.max(1.5, String(o.prompt || "").split(/\s+/).length / 2.6) : params.duration;
    out.push(await jobs.create({ kind: o.kind, provider: m.provider, model: m.id, prompt: o.prompt, params: i ? { ...params, seed: params.seed !== undefined ? params.seed + i : undefined } : params, inputs, place: { ...place, duration: dur }, name: o.name || shortName(o.prompt, o.kind), group: o.group }));
  }
  remember(o.kind, m.ref);
  return out;
}
const shortName = (prompt, kind) => (prompt ? prompt.replace(/\s+/g, " ").trim().slice(0, 48).replace(/[\s.,;:!?…]+$/, "") : kind === "speech" ? tr("Voice-over") : tr("AI clip"));
async function asImage(src, m) {
  if (src instanceof Blob) return normalizeImage(src);
  if (src === "playhead") return frameAt(S.t, { max: m.imageMax || 1280 });
  if (src && src.clip) { const c = clipById(S.p, src.clip); if (!c) throw aiError(tr("That clip is gone.")); return src.which === "first" ? firstFrame(c, { max: m.imageMax || 1280 }) : lastFrame(c, { max: m.imageMax || 1280 }); }
  throw aiError("Unknown picture");
}
/** The model's own options from what was asked, snapped to what it allows. */
export function paramsFor(m, o) {
  const p = {};
  if (m.kind === "video") {
    p.duration = snapDuration(m, o.duration || m.defaultDuration || 5);
    if (m.ratios) p.ratio = o.ratio && m.ratios.includes(o.ratio) ? o.ratio : nearestRatio(m.ratios);
    if (m.resolutions) p.resolution = o.resolution && m.resolutions.includes(o.resolution) ? o.resolution : m.defaultResolution || m.resolutions[0];
    if (m.caps.audio) p.audio = o.audio !== false;
  }
  if (m.kind === "image" && m.ratios) p.ratio = o.ratio && m.ratios.includes(o.ratio) ? o.ratio : nearestRatio(m.ratios);
  if (m.kind === "speech") { p.voice = o.voice || m.defaultVoice; if (o.language) p.language = o.language; }
  if (o.negative) p.negative = o.negative;
  if (o.seed !== undefined && o.seed !== "" && !isNaN(+o.seed)) p.seed = +o.seed;
  if (o.extra) Object.assign(p, o.extra);
  return p;
}

/** Change a clip with a prompt (video to video), or continue it with a new shot after it. */
export async function editClip({ clip, prompt, mode, replace = false, duration, model }) {
  const c = clipById(S.p, clip);
  if (!c) throw aiError(tr("That clip is gone."));
  const mm0 = mediaOf(S.p, c), ai0 = mm0 && mm0.ai;
  if (mode === "change") {
    // a video this provider made: it edits it from its own copy (nothing is uploaded)
    if (ai0 && ai0.remote) { try { const own = choose("video", model || `${ai0.provider}/${ai0.model}`, { editOwn: true }); if (own.provider === ai0.provider && Math.abs(c.duration - (mm0.duration || 0)) < 0.1 && !c.in) return generate({ kind: "video", modelObj: own, prompt, duration: c.duration, parent: { id: ai0.remote, mode: "edit" }, place: { mode: replace ? "replace" : "above", clip: c.id }, name: tf("{name} (AI)", { name: c.name || tr("Clip") }) }); } catch (e) {} }
    if (c.type === "image") return generate({ kind: "video", model, prompt, start: { clip: c.id, which: "first" }, duration: duration || c.duration, place: { mode: replace ? "replace" : "above", clip: c.id } });
    if (c.type !== "video") throw aiError(tr("Only videos and pictures can be changed with AI."));
    return generate({ kind: "video", model, prompt, video: { clip: c.id }, duration: c.duration, place: { mode: replace ? "replace" : "above", clip: c.id }, name: tf("{name} (AI)", { name: c.name || tr("Clip") }) });
  }
  // continue: the provider's own extension when this clip is its result, else from its last frame
  const mm = mediaOf(S.p, c), ai = mm && mm.ai;
  let m = null;
  if (ai && ai.remote) { try { const own = choose("video", model || `${ai.provider}/${ai.model}`, { extend: true }); if (own.provider === ai.provider) m = own; } catch (e) {} }
  if (m && Math.abs(c.duration - (mm.duration || 0)) < 0.1) return generate({ kind: "video", modelObj: m, prompt, duration, parent: { id: ai.remote, model: ai.model }, place: { mode: "after", clip: c.id } });
  return generate({ kind: "video", model, prompt, start: { clip: c.id, which: "last" }, duration, place: { mode: "after", clip: c.id } });
}
/** A new shot that starts on the last frame of a and ends on the first frame of b, put between them. */
export async function joinClips({ a, b, prompt, duration, model }) {
  const A = clipById(S.p, a), B = clipById(S.p, b);
  if (!A || !B) throw aiError(tr("Choose two clips."));
  return generate({ kind: "video", model, prompt: prompt || tr("A smooth, natural transition between the two shots"), start: { clip: A.id, which: "last" }, endOn: { clip: B.id, which: "first" }, duration: duration || 4, place: { mode: "after", clip: A.id } });
}

/** Several shots that follow each other, joined on one track. */
export async function storyboard({ shots, style = "", continuity = false, transition = "none", start, model, ratio, resolution, audio }) {
  shots = (shots || []).filter((s) => s && String(s.prompt || "").trim());
  if (!shots.length) throw aiError(tr("Write at least one shot."));
  const m = choose("video", model, continuity ? { image: true } : {});
  const group = "sb" + Date.now().toString(36);
  let at = start ?? S.p.clips.reduce((x, c) => Math.max(x, c.type === "audio" ? 0 : end(c)), 0);
  // a track of its own, so that the shots stay together
  let trackId = null;
  change(tr("Storyboard"), () => { const t = newTrack("visual", tr("Storyboard")); const i = S.p.tracks.findIndex((x) => x.kind === "visual"); S.p.tracks.splice(Math.max(0, i), 0, t); trackId = t.id; });
  const made = [];
  let prev = null;
  for (let i = 0; i < shots.length; i++) {
    const s = shots[i];
    const prompt = [s.prompt.trim(), style.trim()].filter(Boolean).join(". ");
    const dur = snapDuration(m, s.duration || m.defaultDuration || 5);
    const [job] = await generate({ kind: "video", modelObj: m, prompt, duration: dur, ratio, resolution, audio, place: { mode: "at", at, track: trackId }, group, name: tf("Shot {n}", { n: i + 1 }) + " · " + shortName(s.prompt), imageFrom: continuity && prev ? prev.id : undefined });
    if (i > 0 && transition && transition !== "none") { const c = clipById(S.p, job.clipId); if (c) { c.tr = { type: transition, d: 0.6 }; touch("ai"); } }
    made.push(job); prev = job; at += dur;
  }
  return made;
}

/* ------------------------------------------------------------------ assistant tools */
/** What an assistant request would start, before it starts: the model, how many jobs and the price (OWASP LLM10). */
export function estimate(kind, a) {
  const k = kind === "edit" || kind === "storyboard" ? "video" : kind;
  let m = null;
  try { m = choose(k, a.model, {}); } catch (e) { return { model: a.model || "", jobs: kind === "storyboard" ? (a.shots || []).length : 1, cost: "" }; }
  const shots = kind === "storyboard" ? (a.shots || []) : [a];
  let usd = 0, known = true;
  for (const s of shots) {
    const params = paramsFor(m, { duration: s.duration || a.duration });
    const txt = priceOf(m, params, kind === "speech" ? String(a.text || "").length : 0);
    if (!txt) { known = false; continue; }
    usd += parseFloat(txt.replace("$", "")) || 0;
  }
  return { model: `${PROVIDERS[m.provider].name} ${m.label}`, jobs: shots.length, cost: known ? "$" + (usd < 0.1 ? usd.toFixed(3) : usd.toFixed(2)) : "" };
}
export async function fromAssistant(kind, a) {
  let made;
  const mapStart = () => a.start_frame === "playhead" ? "playhead" : a.start_frame === "last_frame_of_clip" && a.frame_clip_id ? { clip: a.frame_clip_id, which: "last" } : a.start_frame === "first_frame_of_clip" && a.frame_clip_id ? { clip: a.frame_clip_id, which: "first" } : "none";
  if (kind === "video") made = await generate({ kind: "video", model: a.model, prompt: a.prompt, duration: a.duration, start: mapStart(), endOn: a.end_frame_clip_id ? { clip: a.end_frame_clip_id, which: "first" } : null, place: a.after_clip_id ? { mode: "after", clip: a.after_clip_id } : { mode: "at", at: a.start ?? S.t } });
  else if (kind === "edit") made = await editClip({ clip: a.clip_id, prompt: a.prompt, mode: a.mode, replace: a.replace, duration: a.duration, model: a.model });
  else if (kind === "image") made = await generate({ kind: "image", model: a.model, prompt: a.prompt, duration: a.duration || 5, place: { mode: "at", at: a.start ?? S.t } });
  else if (kind === "speech") made = await generate({ kind: "speech", model: a.model, prompt: a.text, voice: a.voice, place: { mode: "at", at: a.start ?? S.t }, name: tr("Voice-over") });
  else if (kind === "storyboard") made = await storyboard({ shots: a.shots, style: a.style, continuity: a.continuity, transition: a.transition, start: a.start, model: a.model });
  return { started: made.map((j) => ({ job_id: j.id, clip_id: j.clipId, model: j.label, seconds: j.params.duration, estimated_cost: priceOf(modelOf(j.provider, j.model), j.params) })), note: "The clips are on the timeline as placeholders; they fill in when ready." };
}
/** A text added by the assistant without a colour gets the most readable one for its frame. */
export function autoColorLater(c) {
  setTimeout(async () => { const col = await pickColor(c, c.start).catch(() => null); if (col && S.p.clips.includes(c)) { applyColor(c, col); touch("ai"); } }, 50);
}
