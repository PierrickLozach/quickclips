/* Quickcli.ps AI studio - the AI panel: Create (a video, picture or voice-over from a prompt, or a
 * change of the selected clip), Storyboard (shots joined on the timeline), Assistant (a chat that
 * edits the video), Settings (connect AI providers with your own keys; Amazon Bedrock with AWS keys). */
import { S, ev, select, seek, first } from "../state.js";
import { h, t as tr, tf, fmtTime } from "../util.js";
import { clipById, end, clipsOn, mediaOf } from "../model.js";
import { TRANSITIONS } from "../frame.js";
import { icon, ICONS, toast, dialog, confirmBox } from "../ui.js";
import { PROVIDERS, MODELS, modelOf, priceOf, snapDuration, addCustomModel, removeCustomModel, customModels } from "./providers.js";
import * as studio from "./studio.js";
import * as jobs from "./jobs.js";
// the assistant is loaded when first used (it uses the panels' text and caption styles)
const A = () => import("./assistant.js");
import { key, setKey, keyRemembered, prefs, setPref, checkKey } from "./net.js";
import * as AWS from "./aws.js";
import { bedrockState } from "./providers.js";

const KINDS = [["video", "Video"], ["image", "Picture"], ["speech", "Voice-over"]];
let sub = "create", root = null;
const st = { kind: "video", prompt: "", start: "none", startFile: null, endFile: null, endOn: "none", use: "none", where: "playhead", count: 1, more: false, opts: {} };
const chat = { busy: false, ctrl: null, text: "" };

/** Open the AI panel on Create, for the selected clip (use: "change", "continue", "join") or a new shot. */
function openAI(use = "none") {
  sub = "create"; st.kind = "video"; st.use = use;
  import("../panels.js").then((p) => { p.showTab("ai"); if (root) draw(root); setTimeout(() => { const t = document.querySelector(".ai-prompt"); if (t) t.focus(); }, 50); });
}
export function initAI() {
  S.openAI = openAI;
  studio.refresh();
  jobs.onJobs(() => { if (root && root.isConnected && sub !== "assistant") drawJobs(); badge(); });
  ev.on("ai-setup", () => { if (root && root.isConnected) draw(root); });
  ev.on("select", () => { if (root && root.isConnected && sub === "create") draw(root); });
}
function badge() {
  const b = document.querySelector('#tabs [data-tab="ai"]');
  if (!b) return;
  const n = jobs.activeCount();
  b.dataset.count = n ? String(n) : "";
}

/** Draw the AI panel into el (the left panel). */
export function draw(el) {
  root = el;
  el.replaceChildren();
  el.append(h("div.panel-title.ai-title", {}, icon(ICONS.sparkle), tr("AI studio")));
  const tabs = [["create", "Create"], ["story", "Storyboard"], ["assistant", "Assistant"], ["settings", "Settings"]];
  el.append(h("div.seg.ai-tabs", { role: "tablist" }, tabs.map(([k, l]) => h("button" + (sub === k ? ".on" : ""), { role: "tab", "aria-selected": String(sub === k), onclick: () => { sub = k; draw(el); } }, tr(l)))));
  const body = h("div.ai-body");
  el.append(body);
  ({ create, story, assistant: chatView, settings })[sub](body);
}

/* ------------------------------------------------------------------ small parts */
const fieldRow = (label, ...ctl) => h("label.ai-row", {}, h("span.ai-l", {}, label), h("span.ai-c", {}, ...ctl));
function selectBox(options, value, onchange, attrs = {}) {
  const s = h("select", attrs, options.map(([v, l, dis]) => h("option", { value: v, disabled: !!dis, selected: String(v) === String(value) }, l)));
  s.addEventListener("change", () => onchange(s.value));
  return s;
}
function modelSelect(kind, need, value, onchange) {
  const ok = studio.available(kind, need), rest = MODELS.filter((m) => m.kind === kind && !ok.includes(m) && Object.entries(need).every(([k, v]) => !v || (m.caps && m.caps[k])));
  const label = (m) => `${PROVIDERS[m.provider].name} · ${m.label}`;
  const opts = ok.map((m) => [m.ref, label(m)]);
  if (rest.length) opts.push(["", "── " + tr("Not set up") + " ──", true], ...rest.map((m) => [m.ref, label(m), true]));
  if (!ok.length) opts.unshift(["", tr("No model set up for this"), true]);
  const cur = ok.find((m) => m.ref === value) ? value : (ok[0] && ok[0].ref) || "";
  return selectBox(opts, cur, onchange, { "aria-label": tr("Model") });
}
const help = (text) => h("p.ai-help", {}, text);
const sentTo = (m, what) => h("p.ai-privacy", {}, icon(ICONS.lock), tf("Sent to {provider}: {what}. Your other files stay on this device.", { provider: PROVIDERS[m.provider].name, what }));
function setupHint(body, kind) {
  body.append(h("div.ai-empty", {}, h("p", {}, tr("No AI provider is connected for this yet.")),
    h("button.primary", { onclick: () => { sub = "settings"; draw(root); } }, tr("Connect a provider"))));
}

/* ------------------------------------------------------------------ Create */
function create(body) {
  body.append(h("div.seg.ai-kinds", {}, KINDS.map(([k, l]) => h("button" + (st.kind === k ? ".on" : ""), { onclick: () => { st.kind = k; draw(root); } }, tr(l)))));
  const sel = first();
  const vid = sel && (sel.type === "video" || sel.type === "image") ? sel : null;
  const next = vid ? clipsOn(S.p, vid.track).find((c) => c.start >= end(vid) - 0.05 && c !== vid && (c.type === "video" || c.type === "image")) : null;
  if (st.kind !== "video") st.use = "none";
  else if (!vid) st.use = "none";
  if (st.kind === "video" && vid) {
    const uses = [["none", tr("Make a new shot")], ["change", tr("Change this clip with a prompt")], ["continue", tr("Continue this clip (new shot after it)")]];
    if (next) uses.push(["join", tr("Make a shot that leads to the next clip")]);
    body.append(h("div.ai-clip", {}, h("div.ai-clip-n", {}, icon(ICONS.film), h("span", { "data-noi18n": "" }, vid.name || (mediaOf(S.p, vid) || {}).name || tr("Clip"))),
      selectBox(uses, st.use, (v) => { st.use = v; draw(root); }, { "aria-label": tr("Use the selected clip") })));
  }
  const need = { image: st.start !== "none" || st.use === "continue" || st.use === "join", endImage: st.use === "join" || st.endOn !== "none", video: st.use === "change" && vid && vid.type === "video" };
  if (st.use === "continue") need.image = true;
  const list = studio.available(st.kind, need);
  if (!list.length && !studio.available(st.kind).length) { setupHint(body, st.kind); drawJobsInto(body); return; }
  let m = list.find((x) => x.ref === st.model) || list.find((x) => x.ref === prefs()["model." + st.kind]) || list[0];
  const ta = h("textarea.ai-prompt", { rows: 4, placeholder: placeholder(), "aria-label": tr("Prompt"), "data-noi18n": "" });
  ta.value = st.prompt;
  ta.addEventListener("input", () => { st.prompt = ta.value; });
  body.append(ta);
  body.append(fieldRow(tr("Model"), modelSelect(st.kind, need, m && m.ref, (v) => { st.model = v; studio.remember(st.kind, v); draw(root); })));
  if (!m) { body.append(help(tr("None of the models set up can do this. Choose another option, or add a provider in Settings."))); drawJobsInto(body); return; }
  const o = st.opts;
  if (m.kind === "video") {
    const durs = m.durations || [5];
    const d = snapDuration(m, o.duration || m.defaultDuration || durs[0]);
    body.append(fieldRow(tr("Length"), selectBox(durs.map((x) => [x, x + " s"]), d, (v) => { o.duration = +v; draw(root); })));
    if (m.ratios && st.use !== "change") { const r = studio.paramsFor(m, o).ratio; body.append(fieldRow(tr("Shape"), selectBox(m.ratios.map((x) => [x, x]), o.ratio || r, (v) => { o.ratio = v; draw(root); }))); }
    if (m.resolutions && m.resolutions.length > 1) body.append(fieldRow(tr("Quality"), selectBox(m.resolutions.map((x) => [x, x]), o.resolution || m.defaultResolution || m.resolutions[0], (v) => { o.resolution = v; draw(root); })));
    if (m.caps.audio) body.append(fieldRow(tr("Sound"), checkbox(o.audio !== false, (v) => { o.audio = v; draw(root); }, tr("Make sound and speech too"))));
    if (st.use === "none") {
      const starts = [["none", tr("Nothing (text only)")], ["playhead", tr("The frame at the playhead")], ["file", tr("A picture…")]];
      if (m.caps.image) body.append(fieldRow(tr("Start from"), selectBox(starts, st.start, (v) => { if (v === "file") pickImage((b) => { st.startFile = b; st.start = "file"; draw(root); }); else { st.start = v; draw(root); } }), st.start === "file" && st.startFile ? thumb(st.startFile) : null));
      if (m.caps.endImage) body.append(fieldRow(tr("End on"), selectBox([["none", tr("Nothing")], ["playhead", tr("The frame at the playhead")], ["file", tr("A picture…")]], st.endOn, (v) => { if (v === "file") pickImage((b) => { st.endFile = b; st.endOn = "file"; draw(root); }); else { st.endOn = v; draw(root); } }), st.endOn === "file" && st.endFile ? thumb(st.endFile) : null));
    }
  }
  if (m.kind === "image" && m.ratios) body.append(fieldRow(tr("Shape"), selectBox(m.ratios.map((x) => [x, x]), o.ratio || studio.paramsFor(m, o).ratio, (v) => { o.ratio = v; draw(root); })));
  if (m.kind === "speech") {
    if (m.voices && m.voices.length) body.append(fieldRow(tr("Voice"), selectBox(m.voices.map((v) => Array.isArray(v) ? v : [v, v]), o.voice || m.defaultVoice, (v) => { o.voice = v; })));
    else body.append(fieldRow(tr("Voice"), (() => { const i = h("input", { value: o.voice || m.defaultVoice || "", placeholder: m.defaultVoice || "", "data-noi18n": "" }); i.addEventListener("input", () => { o.voice = i.value.trim(); }); return i; })()));
  }
  if (st.use === "none") body.append(fieldRow(tr("Put it"), selectBox([["playhead", tr("At the playhead")], ["end", tr("At the end of the video")], ["library", tr("In the media library only")]], st.where, (v) => { st.where = v; })));
  if (m.kind !== "speech" && st.use === "none") body.append(fieldRow(tr("Versions"), selectBox([[1, "1"], [2, "2"], [3, "3"], [4, "4"]], st.count, (v) => { st.count = +v; draw(root); })));
  // more options
  const more = h("details.ai-more", { open: st.more }, h("summary", {}, tr("More options")));
  more.addEventListener("toggle", () => { st.more = more.open; });
  if (m.kind !== "speech") {
    const neg = h("input", { value: o.negative || "", placeholder: tr("What to avoid (optional)"), "data-noi18n": "" });
    neg.addEventListener("input", () => { o.negative = neg.value; });
    more.append(fieldRow(tr("Avoid"), neg));
    const seed = h("input", { type: "number", value: o.seed ?? "", placeholder: tr("Random"), min: 0 });
    seed.addEventListener("input", () => { o.seed = seed.value === "" ? undefined : +seed.value; });
    more.append(fieldRow(tr("Seed"), seed));
  }
  const extra = h("textarea", { rows: 2, placeholder: '{"key": "value"}', "data-noi18n": "", "aria-label": tr("Extra options (JSON)") });
  extra.value = o.extraText || "";
  extra.addEventListener("input", () => { o.extraText = extra.value; });
  more.append(fieldRow(tr("Extra options (JSON)"), extra), help(tr("Sent as they are to the model, for options this panel does not show.")));
  body.append(more);
  // cost and what is sent
  const params = studio.paramsFor(m, o);
  const n = st.use === "none" && m.kind !== "speech" ? st.count : 1;
  const price = priceOf(m, params, st.kind === "speech" ? st.prompt.length : 0);
  body.append(h("p.ai-cost", {}, price ? tf("About {price}", { price: n > 1 ? `${n} × ${price}` : price }) : tr("Price: see the provider's site"), m.priceNote ? " · " + tr(m.priceNote) : ""));
  const what = [tr("your prompt")];
  if (st.use === "change") what.push(tr("this clip as a video"));
  if (st.use === "continue" || st.use === "join") what.push(tr("frames of your clips"));
  if (st.start !== "none" && st.use === "none") what.push(tr("the start picture"));
  if (st.endOn !== "none" && st.use === "none") what.push(tr("the end picture"));
  body.append(sentTo(m, what.join(", ")));
  const go = h("button.primary.wide.ai-go", { onclick: async () => {
    if (!st.prompt.trim() && st.use !== "join") { ta.focus(); toast(tr("Write what you want first.")); return; }
    let extraOpts;
    if ((o.extraText || "").trim()) { try { extraOpts = JSON.parse(o.extraText); } catch (e) { toast(tr("Extra options are not valid JSON."), { err: true }); return; } }
    go.disabled = true; go.textContent = tr("Starting…");
    try {
      const common = { model: m.ref, prompt: st.prompt.trim(), duration: o.duration, ratio: o.ratio, resolution: o.resolution, audio: o.audio, negative: o.negative, seed: o.seed, voice: o.voice, extra: extraOpts };
      if (st.use === "change") await studio.editClip({ clip: vid.id, prompt: common.prompt, mode: "change", model: m.ref });
      else if (st.use === "continue") await studio.editClip({ clip: vid.id, prompt: common.prompt, mode: "continue", duration: o.duration, model: m.ref });
      else if (st.use === "join") await studio.joinClips({ a: vid.id, b: next.id, prompt: common.prompt, duration: o.duration, model: m.ref });
      else {
        const place = st.where === "library" ? { mode: "library" } : st.where === "end" ? { mode: "at", at: S.p.clips.reduce((x, c) => Math.max(x, end(c)), 0) } : { mode: "at", at: S.t };
        const start = st.start === "file" ? st.startFile : st.start;
        const endOn = st.endOn === "file" ? st.endFile : st.endOn === "playhead" ? "playhead" : null;
        await studio.generate({ kind: st.kind, ...common, start: m.kind === "video" ? start : "none", endOn: m.kind === "video" ? (endOn === "playhead" ? await framePlayhead() : endOn) : null, count: st.count, place });
      }
      toast(tr("Started. The clip fills in on the timeline when it is ready."));
    } catch (e) { toast(e.message, { err: true, ms: 8000 }); }
    finally { go.disabled = false; go.textContent = tr("Generate"); }
  } }, icon(ICONS.sparkle), tr("Generate"));
  body.append(go);
  drawJobsInto(body);
}
async function framePlayhead() { const { frameAt } = await import("./frames.js"); return frameAt(S.t); }
function placeholder() {
  if (st.kind === "image") return tr("A picture of… (subject, setting, style, light)");
  if (st.kind === "speech") return tr("The words to say");
  if (st.use === "change") return tr("What to change: “make it night”, “turn it into a watercolour”, “replace the car with a horse”…");
  if (st.use === "continue") return tr("What happens next");
  if (st.use === "join") return tr("How to go from one shot to the other (optional)");
  return tr("Describe the shot: subject, action, setting, camera move, light, style");
}
function checkbox(v, on, label) { const i = h("input", { type: "checkbox", checked: !!v }); i.addEventListener("change", () => on(i.checked)); return h("label.check", {}, i, label); }
function pickImage(cb) {
  const i = h("input", { type: "file", accept: "image/*", hidden: true });
  i.addEventListener("change", () => { if (i.files[0]) cb(i.files[0]); i.remove(); });
  document.body.append(i); i.click();
}
function thumb(blob) { const u = URL.createObjectURL(blob); const im = h("img.ai-thumb", { src: u, alt: "" }); im.onload = () => URL.revokeObjectURL(u); return im; }

/* ------------------------------------------------------------------ jobs */
let jobsBox = null;
function drawJobsInto(body) { jobsBox = h("div.ai-jobs"); body.append(jobsBox); drawJobs(); }
function drawJobs() {
  if (!jobsBox || !jobsBox.isConnected) return;
  const list = jobs.list();
  jobsBox.replaceChildren();
  if (!list.length) return;
  jobsBox.append(h("div.panel-h", {}, tr("AI jobs")));
  for (const j of list.slice(0, 30)) {
    const act = jobs.isActive(j);
    const bar = h("div.ai-bar", {}, h("i", { style: { width: Math.round((j.progress || 0) * 100) + "%" } }));
    const btns = h("div.ai-job-b");
    if (act) btns.append(h("button.link", { onclick: () => jobs.cancel(j.id) }, tr("Cancel")));
    if (j.status === "failed" || j.status === "cancelled") btns.append(h("button.link", { onclick: () => jobs.retry(j.id) }, tr("Try again")));
    if (j.clipId && clipById(S.p, j.clipId)) btns.append(h("button.link", { onclick: () => { const c = clipById(S.p, j.clipId); select(c.id); seek(c.start); } }, tr("Show")));
    if (!act) btns.append(h("button.link", { onclick: () => jobs.remove(j.id) }, tr("Remove")));
    jobsBox.append(h("div.ai-job." + j.status, {}, h("div.ai-job-n", { "data-noi18n": "", title: j.prompt }, j.name),
      h("div.ai-job-m", {}, h("span", { "data-noi18n": "" }, j.label), " · ", h("span", {}, jobs.stateText(j))), act ? bar : null, btns));
  }
}

/* ------------------------------------------------------------------ Storyboard */
function sbState() { S.p.ai ||= {}; return (S.p.ai.storyboard ||= { style: "", shots: [{ prompt: "", duration: 5 }, { prompt: "", duration: 5 }, { prompt: "", duration: 5 }], continuity: true, transition: "fade" }); }
function story(body) {
  const sb = sbState();
  body.append(help(tr("Write one line per shot. They are made with AI and put one after the other on a track of their own, as one video.")));
  const list = studio.available("video", sb.continuity ? { image: true } : {});
  if (!studio.available("video").length) { setupHint(body, "video"); drawJobsInto(body); return; }
  const m = list.find((x) => x.ref === sb.model) || list.find((x) => x.ref === prefs()["model.video"]) || list[0];
  const idea = h("div.ai-idea");
  const ideaIn = h("textarea", { rows: 2, placeholder: tr("Or describe the whole video and let the assistant write the shots"), "data-noi18n": "" });
  const ideaGo = h("button.btn", { onclick: async () => {
    if (!ideaIn.value.trim()) { ideaIn.focus(); return; }
    ideaGo.disabled = true; ideaGo.textContent = tr("Writing…");
    try { const shots = await writeShots(ideaIn.value.trim(), m); sb.shots = shots.shots; if (shots.style) sb.style = shots.style; draw(root); }
    catch (e) { toast(e.message, { err: true, ms: 8000 }); }
    finally { ideaGo.disabled = false; ideaGo.textContent = tr("Write the shots"); }
  } }, tr("Write the shots"));
  idea.append(ideaIn, ideaGo);
  body.append(idea);
  const style = h("input", { value: sb.style, placeholder: tr("Style for every shot: “35 mm film, warm light, handheld”"), "data-noi18n": "" });
  style.addEventListener("input", () => { sb.style = style.value; });
  body.append(fieldRow(tr("Style"), style));
  const shots = h("ol.ai-shots");
  const durs = m ? m.durations || [5] : [5];
  sb.shots.forEach((s, i) => {
    const ta = h("textarea", { rows: 2, placeholder: tf("Shot {n}: what we see", { n: i + 1 }), "data-noi18n": "" });
    ta.value = s.prompt;
    ta.addEventListener("input", () => { s.prompt = ta.value; });
    const d = selectBox(durs.map((x) => [x, x + " s"]), m ? snapDuration(m, s.duration || 5) : s.duration, (v) => { s.duration = +v; draw(root); });
    const up = h("button.ico", { title: tr("Move up"), "aria-label": tr("Move up"), disabled: i === 0, onclick: () => { sb.shots.splice(i - 1, 0, sb.shots.splice(i, 1)[0]); draw(root); } }, "↑");
    const del = h("button.ico", { title: tr("Remove this shot"), "aria-label": tr("Remove this shot"), onclick: () => { sb.shots.splice(i, 1); if (!sb.shots.length) sb.shots.push({ prompt: "", duration: 5 }); draw(root); } }, icon(ICONS.trash));
    shots.append(h("li", {}, ta, h("div.ai-shot-b", {}, d, up, del)));
  });
  body.append(shots, h("button.btn", { onclick: () => { sb.shots.push({ prompt: "", duration: sb.shots[sb.shots.length - 1]?.duration || 5 }); draw(root); } }, icon(ICONS.plus), tr("Add a shot")));
  body.append(fieldRow(tr("Model"), modelSelect("video", sb.continuity ? { image: true } : {}, m && m.ref, (v) => { sb.model = v; draw(root); })));
  body.append(fieldRow(tr("Continuity"), checkbox(sb.continuity, (v) => { sb.continuity = v; draw(root); }, tr("Each shot starts where the one before ends (made one after the other)"))));
  body.append(fieldRow(tr("Between shots"), selectBox([["none", tr("Cut")], ...Object.entries(TRANSITIONS).map(([k, v]) => [k, tr(v)])], sb.transition, (v) => { sb.transition = v; })));
  if (m) {
    const ps = sb.shots.filter((s) => s.prompt.trim()).map((s) => priceOf(m, studio.paramsFor(m, { duration: s.duration })));
    const sum = ps.reduce((a, p) => a + (parseFloat(String(p || "").replace(/[^\d.]/g, "")) || 0), 0);
    body.append(h("p.ai-cost", {}, ps.length && sum ? tf("About ${sum} for {n} shots", { sum: sum.toFixed(2), n: ps.length }) : tr("Price: see the provider's site")));
    body.append(sentTo(m, sb.continuity ? tr("your shot prompts and the last frame of each shot") : tr("your shot prompts")));
  }
  const go = h("button.primary.wide.ai-go", { disabled: !m, onclick: async () => {
    go.disabled = true;
    try { const made = await studio.storyboard({ shots: sb.shots, style: sb.style, continuity: sb.continuity, transition: sb.transition, model: m.ref }); toast(tf("{n} shots started. They fill in on the timeline when ready.", { n: made.length })); }
    catch (e) { toast(e.message, { err: true, ms: 8000 }); }
    finally { go.disabled = false; }
  } }, icon(ICONS.sparkle), tr("Make the video"));
  body.append(go);
  drawJobsInto(body);
}
/** The assistant's model turns an idea into shots (JSON). */
async function writeShots(idea, videoModel) {
  const cm = studio.available("chat")[0];
  if (!cm) throw new Error(tr("Set up a model for the assistant first (Settings)."));
  const durs = (videoModel && videoModel.durations) || [5];
  const out = await PROVIDERS[cm.provider].chat(modelOf(cm.provider, cm.id), {
    system: "You write storyboards for AI video models. Answer with JSON only: {\"style\": string, \"shots\": [{\"prompt\": string, \"duration\": number}]}. 3 to 8 shots. Each prompt describes one continuous shot (subject, action, setting, camera, light) and stands alone (repeat who/where). Durations from: " + durs.join(", ") + ". Write the prompts in English unless the user asks otherwise.",
    messages: [{ role: "user", text: idea }], tools: [] });
  const m = String(out.text || "").match(/\{[\s\S]*\}/);
  if (!m) throw new Error(tr("The assistant did not write shots. Try again."));
  const j = JSON.parse(m[0]);
  return { style: j.style || "", shots: (j.shots || []).map((s) => ({ prompt: String(s.prompt || ""), duration: +s.duration || durs[0] })) };
}

/* ------------------------------------------------------------------ Assistant */
function chatView(body) {
  const list = studio.available("chat");
  if (!list.length) { body.append(help(tr("The assistant edits your video when you ask it to: “add a title at the start”, “cut the clip at 0:12”, “make a 3-shot intro with AI”…"))); setupHint(body, "chat"); return; }
  const m = list.find((x) => x.ref === prefs()["model.chat"]) || list[0];
  body.append(fieldRow(tr("Model"), modelSelect("chat", {}, m.ref, (v) => { studio.remember("chat", v); draw(root); })));
  const log = h("div.ai-chat", { "aria-live": "polite" });
  const paint = (hist) => {
    log.replaceChildren();
    if (!hist.length) log.append(h("div.ai-hello", {}, h("p", {}, tr("Ask for an edit. It is applied right away, and Undo takes back the whole reply.")),
      ...[tr("Add a title “Summer 2026” at the start"), tr("Split the selected clip at the playhead and add a fade between the parts"), tr("Make a 3-shot intro with AI about a sunrise over the sea")].map((s) => h("button.chip", { onclick: () => { inp.value = s; inp.focus(); } }, s))));
    for (const msg of hist) {
      if (msg.role === "user") log.append(h("div.msg.u", { "data-noi18n": "" }, msg.text));
      else if (msg.role === "assistant") {
        if (msg.text) log.append(h("div.msg.a", { "data-noi18n": "" }, msg.text));
        for (const c of msg.calls || []) log.append(h("div.msg.t", {}, "⚙ ", h("span", { "data-noi18n": "" }, toolLabel(c))));
      } else if (msg.role === "tool") for (const r of msg.results) if (r.result && r.result.error) log.append(h("div.msg.e", { "data-noi18n": "" }, "✕ " + r.result.error));
    }
    if (chat.busy) log.append(h("div.msg.a.busy", {}, h("span.spin"), tr("Working…")));
    log.scrollTop = log.scrollHeight;
  };
  body.append(log);
  const inp = h("textarea.ai-prompt", { rows: 3, placeholder: tr("What should I do?"), "data-noi18n": "" });
  inp.value = chat.text;
  inp.addEventListener("input", () => { chat.text = inp.value; });
  const sendIt = async () => {
    const text = inp.value.trim();
    if (!text || chat.busy) return;
    inp.value = ""; chat.text = "";
    chat.busy = true; chat.ctrl = new AbortController(); bar();
    const assistant = await A();
    try { await assistant.send(text, { provider: m.provider, model: m.id, onUpdate: paint, signal: chat.ctrl.signal }); }
    catch (e) { if (e.code !== "cancelled") toast(e.message, { err: true, ms: 8000 }); }
    finally { chat.busy = false; chat.ctrl = null; paint(assistant.history()); bar(); }
  };
  inp.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); sendIt(); } });
  const sendB = h("button.primary", { onclick: sendIt }, tr("Send"));
  const stopB = h("button.btn", { onclick: () => chat.ctrl && chat.ctrl.abort() }, tr("Stop"));
  const clearB = h("button.link", { onclick: async () => { (await A()).clear(); paint([]); } }, tr("New conversation"));
  const bar = () => { sendB.disabled = chat.busy; stopB.hidden = !chat.busy; };
  body.append(inp, h("div.btn-row", {}, sendB, stopB, clearB));
  body.append(sentTo(m, tr("your messages and a summary of the timeline (clip names, times, texts), not your files")));
  bar(); paint([]); A().then((a) => paint(a.history()));
}
function toolLabel(c) {
  const a = c.args || {};
  const L = { get_timeline: tr("Looked at the timeline"), add_text: tf("Added the text “{t}”", { t: a.text || "" }), add_captions: tr("Added captions"), update_clip: tr("Changed a clip"), move_clip: tr("Moved a clip"), trim_clip: tr("Trimmed a clip"), split_clip: tr("Split a clip"), delete_clip: tr("Deleted a clip"), duplicate_clip: tr("Duplicated a clip"), set_transition: tr("Set a transition"), set_animation: tr("Set an animation"), set_look: tr("Changed the look"), set_video: tr("Changed the video settings"), seek: tr("Moved the playhead"), list_ai_models: tr("Looked at the AI models"), generate_video: tf("Started an AI video: {t}", { t: (a.prompt || "").slice(0, 60) }), edit_video_clip: tr("Started an AI change of a clip"), generate_image: tf("Started an AI picture: {t}", { t: (a.prompt || "").slice(0, 60) }), generate_voiceover: tr("Started a voice-over"), storyboard: tf("Started {n} AI shots", { n: (a.shots || []).length }) };
  return L[c.name] || c.name;
}

/* ------------------------------------------------------------------ Settings */
function settings(body) {
  body.append(h("p.ai-privacy.big", {}, icon(ICONS.lock), tr("Connect the AI services you want with your own account: your keys stay in this browser. The editor sends only what you choose (a prompt, a frame, a clip) to the service you choose, and never uploads your files.")));
  body.append(awsCard());
  for (const def of Object.values(PROVIDERS)) if (!def.aws) body.append(keyCard(def));
}
const state = (ok, text) => h("span.ai-state." + (ok ? "ok" : "off"), {}, text);
function field(label, input) { return h("label.ai-field", {}, h("span", {}, label), input); }
const regionSelect = (value, onchange) => selectBox(AWS.REGIONS.map(([id, name]) => [id, `${tr(name)} · ${id}`]), value, onchange, { "aria-label": tr("Region") });

/** Amazon Bedrock: AWS keys (or a Bedrock API key) and a region, checked when you connect. */
function awsCard() {
  const c = AWS.connection(), bs = bedrockState;
  const card = h("div.ai-card.aws");
  card.append(h("div.ai-card-h", {}, h("b", {}, "Amazon Bedrock"), c ? state(!(bs && bs.error), bs && bs.error ? tr("Connection problem") : tr("Connected")) : state(false, tr("Not connected"))));
  if (c) {
    const who = c.mode === "keys" ? tf("Account {a}", { a: c.account || "…" }) : tr("Bedrock API key");
    card.append(h("p.ai-help", { "data-noi18n": "" }, `${who} · ${c.accessKeyId ? c.accessKeyId.slice(0, 4) + "…" + c.accessKeyId.slice(-4) : ""}`));
    card.append(field(tr("Region"), regionSelect(c.region, async (v) => { AWS.saveConnection({ ...c, region: v }, AWS.remembered()); await studio.refresh(); draw(root); })));
    if (bs && bs.error) card.append(h("p.ai-err", { "data-noi18n": "" }, bs.error));
    else if (bs) {
      const line = (label, value) => h("div.ai-cap", {}, h("span", {}, label), h("b", { "data-noi18n": "" }, value || "—"));
      card.append(h("div.ai-caps", {},
        line(tr("Assistant"), bs.chat.length ? tf("{n} models (Claude, Nova)", { n: bs.chat.length }) : tr("none in this region")),
        line(tr("Videos"), bs.video ? (bs.video.needsKeys ? tr("needs an access key") : bs.video.model + (bs.video.region !== c.region ? ` (${bs.video.region})` : "")) : tr("none")),
        line(tr("Pictures"), bs.image.length ? bs.image.join(", ") : tr("none")),
        line(tr("Voice-overs"), bs.voice || (c.mode === "apikey" ? tr("needs an access key") : tr("none")))));
      if (bs.video && bs.video.region !== c.region) card.append(help(tf("Bedrock makes videos only in {r}: they are made there, the rest stays in your region.", { r: bs.video.region })));
    } else card.append(h("p.ai-help", {}, h("span.spin"), " ", tr("Looking at what your account can use…")));
    card.append(h("div.btn-row", {}, h("button.link", { onclick: async () => { AWS.saveConnection(null); await studio.refresh(); draw(root); } }, tr("Disconnect"))));
    return card;
  }
  card.append(help(tr("Videos (Luma Ray 2), pictures (Stability), voice-overs (Amazon Polly) and the assistant (Claude, Nova), billed to your AWS account.")));
  let mode = "keys";
  const modeSeg = h("div.seg.ai-mode", {}, [["keys", tr("Access key")], ["apikey", tr("Bedrock API key")]].map(([k, l]) => h("button" + (k === mode ? ".on" : ""), { type: "button", onclick: (e) => { mode = k; for (const x of modeSeg.children) x.classList.toggle("on", x === e.currentTarget); keysBox.hidden = k !== "keys"; apiBox.hidden = k !== "apikey"; } }, l)));
  const id = h("input", { autocomplete: "off", spellcheck: "false", placeholder: "AKIA…", "data-noi18n": "" });
  const secret = h("input", { type: "password", autocomplete: "off", "data-noi18n": "" });
  const token = h("input", { type: "password", autocomplete: "off", placeholder: tr("Only for temporary keys"), "data-noi18n": "" });
  const keysBox = h("div.ai-fields", {}, field(tr("Access key ID"), id), field(tr("Secret access key"), secret),
    h("details.ai-more", {}, h("summary", {}, tr("Temporary keys (session token)")), field(tr("Session token"), token)));
  const apikey = h("input", { type: "password", autocomplete: "off", placeholder: "ABSK… / bedrock-api-key-…", "data-noi18n": "" });
  const apiBox = h("div.ai-fields", { hidden: true }, field(tr("Bedrock API key"), apikey), help(tr("A Bedrock API key runs the assistant and pictures. Videos and voice-overs need an access key.")));
  let region = prefs()["aws.region"] || AWS.guessRegion();
  const reg = regionSelect(region, (v) => { region = v; setPref("aws.region", v); });
  const rem = h("input", { type: "checkbox", checked: true });
  const err = h("p.ai-err", { hidden: true, "data-noi18n": "" });
  const go = h("button.primary", { onclick: async () => {
    err.hidden = true;
    const conn = mode === "keys" ? { mode, accessKeyId: id.value.trim(), secretAccessKey: secret.value.trim(), sessionToken: token.value.trim() || undefined, region } : { mode, apiKey: apikey.value.trim(), region };
    if (mode === "keys" ? !conn.accessKeyId || !conn.secretAccessKey : !conn.apiKey) { (mode === "keys" ? (conn.accessKeyId ? secret : id) : apikey).focus(); return; }
    go.disabled = true; go.textContent = tr("Checking…");
    try {
      AWS.setConnection(conn);
      // Bedrock checks the keys (STS keeps refusing for a while after one wrong signature)
      await AWS.aws("bedrock", "/foundation-models?byOutputModality=TEXT", { region });
      if (mode === "keys") conn.account = await AWS.whoAmI().then((w) => w.account).catch(() => undefined);
      AWS.saveConnection(conn, rem.checked);
      toast(tr("Amazon Bedrock is connected."));
      draw(root);
      await studio.refresh();
    } catch (e) {
      AWS.setConnection(null);
      err.textContent = e.message; err.hidden = false;
    } finally { go.disabled = false; go.textContent = tr("Connect"); }
  } }, tr("Connect"));
  card.append(modeSeg, keysBox, apiBox, field(tr("Region"), reg), h("label.check", {}, rem, tr("Keep it on this device (else for this tab only)")), err, h("div.btn-row", {}, go));
  // where the keys come from, and the permissions they need
  const how = h("details.ai-more", {}, h("summary", {}, tr("Where do I get these?")));
  const pol = h("pre.ai-cmd", { "data-noi18n": "" }, JSON.stringify(AWS.POLICY, null, 2));
  how.append(
    h("ol.ai-steps", {},
      h("li", {}, tr("In the AWS console, open IAM › Users, choose (or create) a user, then Security credentials › Create access key."), " ", h("a.link", { href: "https://console.aws.amazon.com/iam/home#/users", target: "_blank", rel: "noopener noreferrer" }, tr("Open IAM"))),
      h("li", {}, tr("Give that user the permissions below (Add permissions › Create inline policy › JSON)."), " ", h("button.link", { onclick: async () => { await navigator.clipboard.writeText(pol.textContent); toast(tr("Copied.")); } }, tr("Copy the permissions"))),
      h("li", {}, tr("Paste the access key ID and the secret above, choose your region, and press Connect."))),
    pol,
    help(tr("Or create a Bedrock API key in the Bedrock console (API keys) for the assistant and pictures only.")),
    h("a.link", { href: "https://console.aws.amazon.com/bedrock/home#/api-keys", target: "_blank", rel: "noopener noreferrer" }, tr("Open Bedrock API keys")),
    help(tr("Videos are written by Bedrock to a private S3 bucket of your account (quickclips-…), made the first time and emptied after 7 days. The site's relay sends the few requests that set it up, already signed: it never sees your secret key."))
  );
  card.append(how);
  return card;
}

/** Any other provider: its API key, checked when you connect. */
function keyCard(def) {
  const card = h("div.ai-card");
  const has = !!key(def.id);
  card.append(h("div.ai-card-h", {}, h("b", {}, def.name), state(has, has ? tr("Connected") : tr("Not connected"))));
  card.append(help(tr(def.blurb)));
  if (has) {
    card.append(h("div.btn-row", {}, h("span.ai-help", { "data-noi18n": "" }, "•••• " + key(def.id).slice(-4)), h("button.link", { onclick: () => { setKey(def.id, ""); studio.refresh(); draw(root); } }, tr("Disconnect"))));
    if (def.cors === false) card.append(help(tr("Its API refuses web pages: requests go through the site's relay, which forwards them with your key and keeps nothing.")));
    if (def.custom) card.append(customBox(def));
    return card;
  }
  const inp = h("input", { type: "password", autocomplete: "off", placeholder: tr("API key"), "data-noi18n": "", "aria-label": tf("{name} API key", { name: def.name }) });
  const rem = h("input", { type: "checkbox", checked: true });
  const err = h("p.ai-err", { hidden: true, "data-noi18n": "" });
  const go = h("button.primary", { onclick: async () => {
    const v = inp.value.trim();
    if (!v) { inp.focus(); return; }
    err.hidden = true; go.disabled = true; go.textContent = tr("Checking…");
    setKey(def.id, v, { remember: rem.checked });
    try { await checkKey(def); toast(tf("{name} is connected.", { name: def.name })); studio.refresh(); draw(root); }
    catch (e) { setKey(def.id, ""); err.textContent = e.message; err.hidden = false; }
    finally { go.disabled = false; go.textContent = tr("Connect"); }
  } }, tr("Connect"));
  inp.addEventListener("keydown", (e) => { if (e.key === "Enter") go.click(); });
  card.append(h("div.btn-row", {}, inp, go), h("label.check", {}, rem, tr("Keep it on this device (else for this tab only)")), err);
  if (def.keyUrl) card.append(h("a.link", { href: def.keyUrl, target: "_blank", rel: "noopener noreferrer" }, tr("Get a key")));
  return card;
}
/** Models of fal / Replicate / an OpenAI-compatible server added by their id. */
function customBox(def) {
  const box = h("div.ai-custom");
  box.append(h("div.panel-h", {}, tr("Your models")));
  for (const m of customModels(def.id)) box.append(h("div.ai-custom-m", {}, h("span", { "data-noi18n": "" }, `${m.label} (${tr(m.kind)})`), h("button.link", { onclick: () => { removeCustomModel(def.id, m.id); studio.refresh(); } }, tr("Remove"))));
  const id = h("input", { placeholder: def.custom.placeholder, "data-noi18n": "" });
  const kind = selectBox(def.custom.kinds.map((k) => [k, tr({ video: "Video", image: "Picture", speech: "Voice-over", chat: "Assistant" }[k])]), def.custom.kinds[0], () => {});
  const caps = h("input", { placeholder: tr("It takes: image, end image, video (optional)"), "data-noi18n": "" });
  box.append(id, h("div.btn-row", {}, kind, h("button.btn", { onclick: () => {
    if (!id.value.trim()) { id.focus(); return; }
    const c = caps.value.toLowerCase();
    addCustomModel(def.id, { id: id.value.trim(), kind: kind.value, caps: { text: true, image: /image/.test(c.replace(/end image/, "")), endImage: /end/.test(c), video: /video/.test(c) } });
    studio.refresh(); toast(tr("Added."));
  } }, tr("Add"))), caps);
  if (def.custom.base) {
    const base = h("input", { value: prefs()["base." + def.id] || def.custom.base, "data-noi18n": "", "aria-label": tr("Server address") });
    base.addEventListener("change", () => { setPref("base." + def.id, base.value.trim()); studio.refresh(); });
    box.append(fieldRow(tr("Server address"), base));
  }
  return box;
}
