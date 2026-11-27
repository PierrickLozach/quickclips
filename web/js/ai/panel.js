/* Quickcli.ps AI studio - the AI panel: Create (a video, picture or voice-over from a prompt, or a
 * change of the selected clip), Storyboard (shots joined on the timeline), Assistant (a chat that
 * edits the video), Settings (providers, keys, the bridge, Amazon Bedrock). */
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
import { key, setKey, keyRemembered, bridgeConf, setBridge, bridgeHello, bridgeJSON, prefs, setPref, pairFromLocation, findBridge, lastFindErrors } from "./net.js";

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
  if (pairFromLocation()) setTimeout(() => toast(tr("This browser is now paired with the Quickcli.ps bridge.")), 300);
  studio.refresh();
  jobs.onJobs(() => { if (root && root.isConnected && sub !== "assistant") drawJobs(); badge(); });
  ev.on("ai-setup", () => { if (root && root.isConnected) draw(root); });
  ev.on("select", () => { if (root && root.isConnected && sub === "create") draw(root); });
  setInterval(() => studio.refresh(), 30000);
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
const sentTo = (m, what) => h("p.ai-privacy", {}, icon(ICONS.lock), tf("Sent to {provider}: {what}. Your other files stay on this device.", { provider: PROVIDERS[m.provider].name + (PROVIDERS[m.provider].only === "bridge" ? " (" + tr("through your bridge") + ")" : ""), what }));
function setupHint(body, kind) {
  body.append(h("div.ai-empty", {}, h("p", {}, tr("No AI provider is set up for this yet.")),
    h("div.btn-row.center", {}, studio.bridgeState() ? null : connectButton(), h("button" + (studio.bridgeState() ? ".primary" : ".btn"), { onclick: () => { sub = "settings"; draw(root); } }, tr("Set up a provider")))));
}
/** Finds the bridge running on this computer and pairs with it. When this browser does not let the
 *  website reach the computer (Safari always; Chrome or Firefox by policy or setting), the editor
 *  served by the bridge opens instead, with the video open here carried over. */
function connectButton(primary = true) {
  const b = h("button" + (primary ? ".primary" : ".btn"), { onclick: async () => {
    b.disabled = true; b.textContent = tr("Looking for the bridge…");
    const local = /^(127\.0\.0\.1|localhost)$/.test(location.hostname);
    const ok = await findBridge({ wait: local ? 60000 : 3500 });
    await studio.refresh();
    b.disabled = false; b.textContent = tr("Connect to the bridge on this computer");
    if (ok && studio.bridgeState()) { toast(tr("Connected to the bridge on this computer.")); draw(root); return; }
    if (!local && (await handOff())) return;
    toast(tr("No bridge answered. Is it running (node bridge.mjs)? If your browser asked to let this site reach devices on your local network, allow it.") + " (" + lastFindErrors.slice(0, 2).join(" · ") + ")", { err: true, ms: 15000 });
    draw(root);
  } }, tr("Connect to the bridge on this computer"));
  return b;
}
/** Open the editor served by the bridge (http://127.0.0.1:<port>/app/) and give it the open video. */
async function handOff() {
  const port = (bridgeConf() && bridgeConf().port) || 8977;
  const target = `http://127.0.0.1:${port}`;
  const url = `${target}/app/?lang=${encodeURIComponent(document.documentElement.lang || "en")}#handoff`;
  const hasWork = S.p && (S.p.clips.length || S.p.media.length);
  if (!hasWork) { location.href = url.replace("#handoff", ""); return true; }
  const w = window.open(url, "_blank");
  if (!w) {
    toast(tr("Your browser does not let this website reach the bridge on this computer. Open the editor from the bridge instead:") + " " + target + "/app/", { err: true, ms: 20000 });
    return true;
  }
  toast(tr("Opening the editor served by the bridge, with this video…"), { ms: 6000 });
  const media = [];
  for (const m of S.p.media) { const e = S.pool.get(m.id); if (e && e.blob) media.push({ id: m.id, blob: e.blob, peaks: e.peaks || null }); }
  const project = JSON.parse(JSON.stringify(S.p));
  const onMsg = (ev2) => {
    if (ev2.origin !== target || ev2.source !== w || !ev2.data || ev2.data.type !== "qc-ready") return;
    w.postMessage({ type: "qc-handoff", project, media }, target);
  };
  addEventListener("message", onMsg);
  setTimeout(() => removeEventListener("message", onMsg), 120000);
  return true;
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
  body.append(h("p.ai-privacy.big", {}, icon(ICONS.lock), tr("The editor never uploads your files. AI features send only what you choose (a prompt, a frame, a clip) to the provider you choose, with your own account. Quickcli.ps has no server that sees them.")));
  // the bridge
  const hello = studio.bridgeState(), conf = bridgeConf();
  const bridge = h("div.ai-card");
  bridge.append(h("div.ai-card-h", {}, h("b", {}, tr("Quickcli.ps bridge")), h("span.ai-state." + (hello ? "ok" : conf ? "warn" : "off"), {}, hello ? tf("Connected (version {v})", { v: hello.version }) : conf ? tr("Paired, not running") : tr("Not set up"))));
  bridge.append(help(tr("A small program you run on your computer. It lets this page use Amazon Bedrock with your local AWS configuration, keeps API keys on your computer instead of in the browser, and reaches providers that refuse web pages.")));
  if (!hello) bridge.append(h("div.btn-row", {}, connectButton()), help(tr("Already running? Connect: your browser may ask once to let this site reach devices on your local network. Not installed yet:")));
  bridge.append(h("pre.ai-cmd", { "data-noi18n": "" }, `curl -fsSLO ${location.origin}/bridge/quickclips-bridge.zip\nunzip -o quickclips-bridge.zip -d quickclips-bridge && cd quickclips-bridge\nnpm install && node bridge.mjs`));
  bridge.append(help(tr("Then press Connect above, or open the link it prints. It needs Node.js 18 or later.")));
  bridge.append(help(tr("Safari never lets a website reach a program on your computer, and Chrome and Firefox ask first. The bridge also serves the editor at http://127.0.0.1:8977/app/, which works in every browser. Projects are kept per address: the ones made here are not listed there.")));
  if (conf && !hello && !/^(127\.0\.0\.1|localhost)$/.test(location.hostname)) bridge.append(h("a.link", { href: `http://127.0.0.1:${conf.port}/app/#bridge=${conf.port}.${conf.token}` }, tr("Open the editor from the bridge")));
  const pairIn = h("input", { placeholder: tr("…or paste the link or token here"), "data-noi18n": "" });
  bridge.append(h("div.btn-row", {}, pairIn, h("button.btn", { onclick: () => {
    const v = pairIn.value.trim(), mm = v.match(/(\d{2,5})\.([\w-]{16,})/);
    if (!mm) { toast(tr("Paste the link the bridge printed."), { err: true }); return; }
    setBridge({ port: +mm[1], token: mm[2] }); studio.refresh();
  } }, tr("Pair")), conf ? h("button.link", { onclick: () => { setBridge(null); studio.refresh(); } }, tr("Unpair")) : null));
  body.append(bridge);
  // Amazon Bedrock
  const aws = h("div.ai-card");
  aws.append(h("div.ai-card-h", {}, h("b", {}, "Amazon Bedrock"), h("span.ai-state." + (hello && hello.aws.ok ? "ok" : "off"), {}, hello ? (hello.aws.ok ? tf("Account {a}", { a: hello.aws.account }) : tr("AWS not configured")) : tr("Needs the bridge"))));
  aws.append(help(tr("Uses your local AWS configuration (profiles, SSO). Videos: Luma Ray 2; pictures: Stability; voice: Amazon Polly; assistant: Claude, Nova.")));
  if (hello) {
    if (!hello.aws.ok) aws.append(h("p.ai-err", { "data-noi18n": "" }, hello.aws.error || ""));
    const prof = h("input", { value: hello.aws.profile || "default", "data-noi18n": "", "aria-label": tr("AWS profile") });
    const reg = h("input", { value: hello.aws.region || "us-west-2", "data-noi18n": "", "aria-label": tr("Region") });
    aws.append(fieldRow(tr("AWS profile"), prof), fieldRow(tr("Region"), reg), help(tr("Luma Ray 2 runs in us-west-2.")));
    const buckets = hello.aws.buckets || {};
    aws.append(h("div.btn-row", {}, h("button.btn", { onclick: async () => {
      try { await bridgeJSON("/v1/aws/settings", { profile: prof.value.trim(), region: reg.value.trim() }); await studio.refresh(); toast(tr("Saved.")); } catch (e) { toast(e.message, { err: true }); }
    } }, tr("Save")), h("button.btn", { onclick: async (ev2) => {
      const b = ev2.currentTarget; b.disabled = true;
      try { const r = await bridgeJSON("/v1/aws/setup", { region: "us-west-2" }); toast(tf("Videos will be written to the S3 bucket {b} (kept 7 days, then deleted).", { b: r.bucket })); await studio.refresh(); } catch (e) { toast(e.message, { err: true, ms: 9000 }); } finally { b.disabled = false; }
    } }, buckets["us-west-2"] ? tr("S3 bucket ready") : tr("Set up video (creates an S3 bucket)"))));
    if (buckets["us-west-2"]) aws.append(help(tf("Bedrock writes videos to s3://{b} before they are copied here.", { b: buckets["us-west-2"] })));
  }
  body.append(aws);
  // providers with keys
  for (const def of Object.values(PROVIDERS)) {
    if (def.only === "bridge") continue;
    const card = h("div.ai-card");
    const inBridge = hello && hello.keys[def.keyName || def.id];
    const ok = studio.isReady(def.id);
    card.append(h("div.ai-card-h", {}, h("b", {}, def.name), h("span.ai-state." + (ok ? "ok" : "off"), {}, ok ? (inBridge ? tr("Key on the bridge") : tr("Key in this browser")) : tr("No key"))));
    card.append(help(tr(def.blurb)));
    if (def.cors === false) card.append(help(tr("Its API refuses web pages: it works through the bridge.")));
    const inp = h("input", { type: "password", autocomplete: "off", placeholder: key(def.id) ? "••••••••" : tr("API key"), "data-noi18n": "", "aria-label": tf("{name} API key", { name: def.name }) });
    const rem = h("input", { type: "checkbox", checked: key(def.id) ? keyRemembered(def.id) : true });
    card.append(h("div.btn-row", {}, inp, h("button.btn", { onclick: () => { setKey(def.id, inp.value.trim(), { remember: rem.checked }); inp.value = ""; studio.refresh(); toast(tr("Saved.")); } }, tr("Save")),
      key(def.id) ? h("button.link", { onclick: () => { setKey(def.id, ""); studio.refresh(); } }, tr("Remove")) : null));
    card.append(h("label.check", {}, rem, tr("Keep it on this device (else for this tab only)")));
    if (hello) card.append(h("button.link", { onclick: async () => {
      const v = inp.value.trim() || key(def.id);
      if (!v) { inp.focus(); return; }
      try { await bridgeJSON("/v1/keys", { provider: def.keyName || def.proxy || def.id, key: v }); setKey(def.id, ""); inp.value = ""; await studio.refresh(); toast(tr("The key is kept by the bridge on your computer, not in this browser.")); } catch (e) { toast(e.message, { err: true }); }
    } }, tr("Keep the key on the bridge instead")));
    if (def.keyUrl) card.append(h("a.link", { href: def.keyUrl, target: "_blank", rel: "noopener noreferrer" }, tr("Get a key")));
    if (def.custom) card.append(customBox(def));
    body.append(card);
  }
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
