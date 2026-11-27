/* Quickcli.ps AI studio - the assistant: a chat with a language model that edits the video through
 * tools (the same operations as the editor's buttons) and can start AI generations.
 * Each reply is one undoable step. The model sees a summary of the timeline (clip names, times,
 * texts), never the video files themselves. */
import { S, ev, select, seek, begin, end as endStep, touch } from "../state.js";
import { t as tr, clamp, uid } from "../util.js";
import { newClip, placeClip, splitClip, deleteClip, end, mediaOf, clipById, maxDuration, FX, SIZES, tidyTracks, duration as projectDuration } from "../model.js";
import { TRANSITIONS, ANIMS } from "../frame.js";
import { FILTERS } from "../inspector.js";
import { TEXT_PRESETS, CAPTION_STYLES } from "../panels.js";
import { scriptToCues } from "../captions.js";
import { ensure } from "../fonts.js";
import { PROVIDERS, modelOf } from "./providers.js";
import * as studio from "./studio.js";
import { aiError } from "./net.js";

const r3 = (x) => Math.round(x * 1000) / 1000;
const EDITABLE = {
  common: ["name", "x", "y", "scale", "rotation", "opacity", "flipH", "flipV", "fit", "blend", "radius"],
  video: ["volume", "speed", "fadeIn", "fadeOut", "muted"], audio: ["volume", "speed", "fadeIn", "fadeOut", "muted"],
  text: ["text", "font", "weight", "italic", "size", "color", "align", "uppercase", "boxWidth", "lineHeight", "letterSpacing", "textAnim", "highlight"],
  captions: ["font", "weight", "size", "color", "uppercase", "textAnim", "highlight"],
  shape: ["shape", "w", "h", "fill", "fill2", "angle", "strokeColor", "strokeWidth", "corner"],
};

/* ------------------------------------------------------------------ what the model sees */
export function summary() {
  const p = S.p;
  const tracks = p.tracks.map((t, i) => ({ index: i, id: t.id, kind: t.kind, name: t.name, hidden: t.hidden || undefined, muted: t.muted || undefined }));
  const clips = p.clips.slice().sort((a, b) => a.start - b.start).map((c) => {
    const m = mediaOf(p, c);
    const o = { id: c.id, type: c.type, track: p.tracks.findIndex((t) => t.id === c.track), start: r3(c.start), duration: r3(c.duration), end: r3(end(c)) };
    if (c.name) o.name = c.name;
    if (m) { o.file = m.name; if (m.ai) o.ai_prompt = m.ai.prompt; if (m.pending) o.state = m.failed ? "failed" : "being generated"; if (c.in) o.from_file_time = r3(c.in); }
    if (c.type === "text") Object.assign(o, { text: c.text, font: c.font, size: c.size, color: c.color });
    if (c.type === "captions") o.cues = (c.cues || []).slice(0, 40).map((q) => ({ s: r3(q.s), e: r3(q.e), text: q.text }));
    if (c.type !== "audio" && (c.x !== 0.5 || c.y !== 0.5 || c.scale !== 1)) Object.assign(o, { x: r3(c.x), y: r3(c.y), scale: r3(c.scale) });
    if (c.opacity !== undefined && c.opacity !== 1) o.opacity = c.opacity;
    if (c.speed && c.speed !== 1) o.speed = c.speed;
    if (c.volume !== undefined && c.volume !== 1) o.volume = c.volume;
    if (c.tr) o.transition_in = c.tr;
    if (c.animIn && c.animIn.type !== "none") o.anim_in = c.animIn.type;
    if (c.animOut && c.animOut.type !== "none") o.anim_out = c.animOut.type;
    return o;
  });
  return { name: p.name, width: p.width, height: p.height, fps: p.fps, duration: r3(projectDuration(p)), playhead: r3(S.t), selected: [...S.sel], tracks, clips, markers: p.markers || [] };
}

/* ------------------------------------------------------------------ tools */
const N = (description, extra = {}) => ({ type: "number", description, ...extra });
const Str = (description, extra = {}) => ({ type: "string", description, ...extra });
const obj = (properties, required = []) => ({ type: "object", properties, required });
export const TOOLS = [
  { name: "get_timeline", description: "The current video: size, tracks (index 0 is the front), every clip with its id, type, times in seconds and settings.", parameters: obj({}) },
  { name: "add_text", description: "Add a title or text on the video.", parameters: obj({
    text: Str("The text. Use \\n for line breaks."), start: N("Start time in seconds (default: playhead)."), duration: N("Seconds (default 4)."),
    style: Str("A text style", { enum: Object.keys(TEXT_PRESETS) }), x: N("Horizontal centre, 0 = left edge, 1 = right edge."), y: N("Vertical centre, 0 = top, 1 = bottom."),
    color: Str("CSS hex colour like #ffffff. Leave out to pick the most readable."), size: N("Font size in pixels of the video frame."), font: Str("Font family name.") }, ["text"]) },
  { name: "add_captions", description: "Add captions (subtitles drawn in the video). Give exact cues, or a script that is spread over a time span.", parameters: obj({
    cues: { type: "array", description: "Cues with times relative to start.", items: obj({ s: N("start s"), e: N("end s"), text: Str("text") }, ["s", "e", "text"]) },
    script: Str("Plain text to split into cues over the duration."), start: N("Start time (default 0)."), duration: N("Seconds the script is spread over."),
    style: Str("Caption style", { enum: Object.keys(CAPTION_STYLES) }) }) },
  { name: "update_clip", description: "Change settings of a clip. Positions are fractions of the frame (0.5 = centre), scale 1 = fitted, opacity 0-1, volume 1 = 100 %, speed 1 = normal.", parameters: obj({
    clip_id: Str("Clip id"), changes: { type: "object", description: "Settings to change: " + [...new Set(Object.values(EDITABLE).flat())].join(", ") } }, ["clip_id", "changes"]) },
  { name: "move_clip", description: "Move a clip in time and/or to another track.", parameters: obj({ clip_id: Str("Clip id"), start: N("New start time in seconds."), track: N("Track index (0 = front).") }, ["clip_id"]) },
  { name: "trim_clip", description: "Change where a clip starts or ends on the timeline. For videos and sounds the cut content moves with it (like dragging its edges).", parameters: obj({ clip_id: Str("Clip id"), start: N("New start of the clip on the timeline."), end: N("New end of the clip on the timeline.") }, ["clip_id"]) },
  { name: "split_clip", description: "Cut a clip in two at a time. Returns the id of the right part.", parameters: obj({ clip_id: Str("Clip id"), at: N("Timeline time in seconds.") }, ["clip_id", "at"]) },
  { name: "delete_clip", description: "Remove a clip.", parameters: obj({ clip_id: Str("Clip id"), close_gap: { type: "boolean", description: "Move later clips on the track left to close the gap." } }, ["clip_id"]) },
  { name: "duplicate_clip", description: "Copy a clip to a time.", parameters: obj({ clip_id: Str("Clip id"), start: N("Start of the copy (default: right after the clip).") }, ["clip_id"]) },
  { name: "set_transition", description: "Transition into a clip from the clip before it on its track (or from nothing).", parameters: obj({ clip_id: Str("Clip id"), type: Str("Transition, or none", { enum: ["none", ...Object.keys(TRANSITIONS)] }), duration: N("Seconds (default 0.8).") }, ["clip_id", "type"]) },
  { name: "set_animation", description: "Entrance and exit animations of a clip.", parameters: obj({ clip_id: Str("Clip id"), in: Str("Entrance", { enum: Object.keys(ANIMS) }), out: Str("Exit", { enum: Object.keys(ANIMS) }), duration: N("Seconds of each (default 0.5).") }, ["clip_id"]) },
  { name: "set_look", description: "Colour look of a video or picture.", parameters: obj({ clip_id: Str("Clip id"), look: Str("Look", { enum: Object.keys(FILTERS) }) }, ["clip_id", "look"]) },
  { name: "set_video", description: "Settings of the whole video.", parameters: obj({ name: Str("Name"), width: N("Width in pixels"), height: N("Height in pixels"), fps: N("Frames a second"), background: Str("Background colour #rrggbb") }) },
  { name: "seek", description: "Move the playhead.", parameters: obj({ time: N("Seconds") }, ["time"]) },
  { name: "list_ai_models", description: "The AI models set up in this browser, with what each can do (text to video, image to video, video editing, extend, pictures, voice) and their options.", parameters: obj({}) },
  { name: "generate_video", description: "Make a new video clip with AI (costs the user money). It is placed on the timeline at once as a placeholder and filled when ready (often 1-5 minutes).", parameters: obj({
    prompt: Str("What the shot shows: subject, action, setting, camera, light, style."), duration: N("Seconds wanted (rounded to what the model allows)."),
    start: N("Timeline start (default: playhead)."), after_clip_id: Str("Place it right after this clip (pushes later clips)."),
    start_frame: Str("Start from a picture", { enum: ["none", "playhead", "last_frame_of_clip", "first_frame_of_clip"] }), frame_clip_id: Str("The clip whose first/last frame to start from."),
    end_frame_clip_id: Str("End on the first frame of this clip (to make a shot that leads into it)."),
    model: Str("provider/model id from list_ai_models (default: the user's choice).") }, ["prompt"]) },
  { name: "edit_video_clip", description: "Change an existing video clip with AI (costs money): restyle or change it with a prompt (video to video), or continue it with a new shot after it.", parameters: obj({
    clip_id: Str("Clip id"), prompt: Str("What to change, or what happens next."), mode: Str("What to do", { enum: ["change", "continue"] }),
    replace: { type: "boolean", description: "For change: replace the clip (else the new one goes on a track above it)." }, duration: N("Seconds, for continue."), model: Str("provider/model id") }, ["clip_id", "prompt", "mode"]) },
  { name: "generate_image", description: "Make a picture with AI and put it on the video (costs money).", parameters: obj({ prompt: Str("What the picture shows."), start: N("Timeline start."), duration: N("Seconds on screen (default 5)."), model: Str("provider/model id") }, ["prompt"]) },
  { name: "generate_voiceover", description: "Make a voice-over from text (text to speech) on an audio track.", parameters: obj({ text: Str("What is said."), start: N("Timeline start."), voice: Str("Voice name/id of the model (optional)."), model: Str("provider/model id") }, ["text"]) },
  { name: "storyboard", description: "Make several AI shots that follow each other and join them on the timeline (one clip per shot, optional transitions; with continuity each shot starts from the last frame of the one before).", parameters: obj({
    shots: { type: "array", items: obj({ prompt: Str("The shot"), duration: N("Seconds") }, ["prompt"]) }, style: Str("Style words added to every shot (look, era, lens…)."),
    continuity: { type: "boolean", description: "Each shot starts from the last frame of the previous one (made one after the other)." },
    transition: Str("Transition between shots", { enum: ["none", ...Object.keys(TRANSITIONS)] }), start: N("Timeline start (default: end of the video)."), model: Str("provider/model id") }, ["shots"]) },
];

const need = (id) => { const c = clipById(S.p, id); if (!c) throw aiError(`No clip with id ${id}. Call get_timeline for the ids.`); return c; };
const trackAt = (i) => { const t = S.p.tracks[Math.round(i)]; if (!t) throw aiError(`No track ${i}.`); return t; };

async function runTool(name, a) {
  const p = S.p;
  switch (name) {
    case "get_timeline": return summary();
    case "add_text": {
      const pre = TEXT_PRESETS[a.style] || TEXT_PRESETS.title;
      const c = newClip("text", { duration: a.duration || 4, ...structuredClone(pre.p), text: a.text });
      for (const k of ["x", "y", "color", "size", "font"]) if (a[k] !== undefined) c[k] = a[k];
      ensure(c.font, c.weight);
      placeClip(p, c, a.start ?? S.t, null);
      if (a.color === undefined) studio.autoColorLater(c);
      return { clip_id: c.id };
    }
    case "add_captions": {
      const start = a.start ?? 0;
      let cues = a.cues && a.cues.length ? a.cues.map((q) => ({ s: +q.s, e: +q.e, text: String(q.text) })) : scriptToCues(a.script || "", a.duration || Math.max(3, projectDuration(p) - start));
      if (!cues.length) throw aiError("Give cues or a script.");
      const st = CAPTION_STYLES[a.style] || CAPTION_STYLES.karaoke;
      const c = newClip("captions", { duration: Math.max(...cues.map((q) => q.e)), cues, name: tr("Captions"), ...structuredClone(st.p) });
      if (p.height > p.width) c.y = 0.7;
      ensure(c.font, c.weight);
      placeClip(p, c, start, null);
      return { clip_id: c.id, cues: cues.length };
    }
    case "update_clip": {
      const c = need(a.clip_id), ok = [...EDITABLE.common, ...(EDITABLE[c.type] || [])], done = {}, refused = [];
      for (const [k, v] of Object.entries(a.changes || {})) {
        if (k === "fx" && typeof v === "object") { c.fx = { ...FX, ...c.fx, ...v }; done.fx = c.fx; continue; }
        if (!ok.includes(k)) { refused.push(k); continue; }
        c[k] = v; done[k] = v;
        if (k === "font" || k === "weight") ensure(c.font, c.weight);
      }
      if (c.kf) for (const k of Object.keys(done)) delete c.kf[k];     // a set value replaces keyframes of it
      return { changed: done, ...(refused.length ? { not_changeable: refused } : {}) };
    }
    case "move_clip": {
      const c = need(a.clip_id);
      if (a.start !== undefined) c.start = Math.max(0, +a.start);
      if (a.track !== undefined) { const t = trackAt(a.track); if ((t.kind === "audio") !== (c.type === "audio")) throw aiError("Sounds go on audio tracks, pictures on visual tracks."); c.track = t.id; }
      return { start: c.start, track: p.tracks.findIndex((t) => t.id === c.track) };
    }
    case "trim_clip": {
      const c = need(a.clip_id);
      const s0 = c.start, e0 = end(c), sp = c.speed || 1;
      let s = a.start ?? s0, e = a.end ?? e0;
      if (c.type === "video" || c.type === "audio") {
        const m = mediaOf(p, c);
        const minS = s0 - (c.in || 0) / sp;                  // cannot start before the file's start
        s = Math.max(minS, s);
        if (m && m.duration) e = Math.min(e, s0 + ((m.duration - (c.in || 0)) / sp));
        c.in = Math.max(0, (c.in || 0) + (s - s0) * sp);
      }
      if (!(e - s > 0.04)) throw aiError("That leaves nothing of the clip.");
      c.start = s; c.duration = e - s;
      return { start: r3(c.start), end: r3(end(c)) };
    }
    case "split_clip": { const c = need(a.clip_id); const right = splitClip(p, c, +a.at); if (!right) throw aiError("The time is not inside the clip."); return { left: c.id, right: right.id }; }
    case "delete_clip": { const c = need(a.clip_id); deleteClip(p, c, !!a.close_gap); S.sel.delete(c.id); tidyTracks(p); return { deleted: c.id }; }
    case "duplicate_clip": {
      const c = need(a.clip_id), d = structuredClone(c);
      d.id = uid("c"); d.start = a.start ?? end(c);
      p.clips.push(d);
      if (p.clips.some((x) => x !== d && x.track === d.track && x.start < end(d) && end(x) > d.start)) { p.clips.pop(); placeClip(p, d, d.start, null); }
      return { clip_id: d.id };
    }
    case "set_transition": { const c = need(a.clip_id); c.tr = a.type === "none" ? null : { type: a.type, d: Math.min(a.duration || 0.8, c.duration) }; return { transition: c.tr }; }
    case "set_animation": {
      const c = need(a.clip_id), d = a.duration || 0.5;
      if (a.in) c.animIn = { type: a.in, d }; if (a.out) c.animOut = { type: a.out, d };
      return { in: c.animIn, out: c.animOut };
    }
    case "set_look": { const c = need(a.clip_id); if (!FILTERS[a.look]) throw aiError("Unknown look"); c.fx = { ...FX, ...FILTERS[a.look].fx }; return { look: a.look }; }
    case "set_video": {
      if (a.name) p.name = String(a.name);
      if (a.width && a.height) { p.width = Math.round(clamp(a.width, 16, 7680) / 2) * 2; p.height = Math.round(clamp(a.height, 16, 7680) / 2) * 2; ev.emit("size"); }
      if (a.fps) p.fps = clamp(Math.round(a.fps), 1, 120);
      if (a.background) p.background = a.background;
      return { name: p.name, width: p.width, height: p.height, fps: p.fps };
    }
    case "seek": seek(+a.time); return { playhead: S.t };
    case "list_ai_models": return studio.catalogue();
    case "generate_video": return studio.fromAssistant("video", a);
    case "edit_video_clip": return studio.fromAssistant("edit", a);
    case "generate_image": return studio.fromAssistant("image", a);
    case "generate_voiceover": return studio.fromAssistant("speech", a);
    case "storyboard": return studio.fromAssistant("storyboard", a);
  }
  throw aiError(`Unknown tool ${name}`);
}

/* ------------------------------------------------------------------ the conversation */
const convo = new Map();            // project id -> [{role, text, calls, results}]
export const history = () => convo.get(S.p.id) || [];
export function clear() { convo.set(S.p.id, []); }

function system() {
  const ai = studio.catalogue();
  return [
    "You are the assistant of Quickcli.ps, a video editor running in the user's browser, which is also an AI studio.",
    "You edit the user's video by calling tools. Times are in seconds on the timeline. Track index 0 is the front (drawn on top).",
    "Positions x/y are fractions of the frame (0.5, 0.5 = centre). Clip ids come from get_timeline; call it first when you need ids or times.",
    "Make the edits the user asks for directly, then answer in one or two short sentences saying what you did. Answer in the user's language.",
    "AI generation tools (generate_video, edit_video_clip, generate_image, generate_voiceover, storyboard) cost the user money: use them only when the user asks for new AI-made footage, pictures or voice, and say which model you used and roughly how much it costs (the price is in list_ai_models).",
    "For a video made of several AI shots, use storyboard (it joins them). To make a shot lead into another, use generate_video with end_frame_clip_id. To continue a shot, edit_video_clip with mode continue.",
    "Write video prompts as a cinematographer would: subject, action, setting, camera move, lens, light, mood, style. Keep each shot to one idea.",
    ai.models.length ? `AI models set up: ${ai.models.map((m) => `${m.id} (${m.can.join(", ")})`).join("; ")}. Default video model: ${ai.default_video || "none"}.` : "No AI generation model is set up yet: if the user asks for generation, tell them to add a provider in AI › Settings.",
    `The video now: ${JSON.stringify(summary()).slice(0, 6000)}`,
  ].join("\n");
}

/** Send a message; onUpdate(history) is called as the reply and the tool steps come in. */
export async function send(text, { provider, model, onUpdate = () => {}, signal } = {}) {
  const def = PROVIDERS[provider], md = modelOf(provider, model);
  if (!def || !def.chat || !md) throw aiError("Choose a model for the assistant in AI › Settings.");
  const h = history().slice();
  h.push({ role: "user", text });
  convo.set(S.p.id, h); onUpdate(h);
  const tools = TOOLS;
  begin();                                             // the whole reply is one undo step
  let edits = 0;
  try {
    for (let round = 0; round < 14; round++) {
      if (signal && signal.aborted) throw aiError("Cancelled.", "cancelled");
      const out = await def.chat(md, { system: system(), messages: h, tools, signal });
      const msg = { role: "assistant", text: out.text || "", calls: out.calls || [] };
      h.push(msg); onUpdate(h);
      if (!msg.calls.length) break;
      const results = [];
      for (const call of msg.calls) {
        let result;
        try { result = await runTool(call.name, call.args || {}); if (!/^(get_|list_)/.test(call.name)) edits++; }
        catch (e) { result = { error: e.message || String(e) }; }
        results.push({ id: call.id, name: call.name, result });
      }
      h.push({ role: "tool", results });
      touch("assistant");
      onUpdate(h);
    }
  } finally {
    endStep(tr("AI assistant"));
    if (edits) { touch("assistant"); ev.emit("media"); }
  }
  return h;
}
