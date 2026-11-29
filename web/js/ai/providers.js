/* Quickcli.ps AI studio - providers and models.
 *
 * Each provider says how it is reached (base URL, how the key is sent, whether its API answers web
 * pages: cors) and how it runs each kind of job: start (returns {id, ...}), check (returns
 * {state: "running"|"done"|"failed", progress?, result?, error?}), fetch (returns the file).
 * Models say what they can do (caps), their options and prices, as documented by each provider
 * in late 2026. Notes on what is not confirmed are next to the code. */
import { S } from "../state.js";
import { aiError, key, call, callJSON, readJSON, download, toBase64, toDataURL, fromBase64, prefs, setPref, ownPath } from "./net.js";
import * as AWS from "./aws.js";

const j = (r) => readJSON(r);
const secs = (d) => Math.round(d);
const lang = () => (document.documentElement.lang || "en").slice(0, 2);

/* ------------------------------------------------------------------ helpers */
/** The first object in a tree that matches test (APIs nest their results differently). */
function findDeep(v, test, depth = 0) {
  if (!v || typeof v !== "object" || depth > 8) return null;
  if (test(v)) return v;
  for (const x of Array.isArray(v) ? v : Object.values(v)) { const r = findDeep(x, test, depth + 1); if (r) return r; }
  return null;
}
const mediaUrl = (v, re) => { const o = findDeep(v, (x) => typeof x.url === "string" && (!re || re.test(x.content_type || x.url))); return o ? o.url : null; };
/** PCM 16-bit mono to WAV (some text-to-speech APIs send raw samples). */
function pcmToWav(bytes, rate = 24000) {
  const b = new ArrayBuffer(44 + bytes.length), v = new DataView(b), w = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  w(0, "RIFF"); v.setUint32(4, 36 + bytes.length, true); w(8, "WAVE"); w(12, "fmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, "data"); v.setUint32(40, bytes.length, true);
  new Uint8Array(b, 44).set(bytes);
  return new Blob([b], { type: "audio/wav" });
}
const jpeg = async (blob) => { const im = await createImageBitmap(blob); const c = Object.assign(document.createElement("canvas"), { width: im.width, height: im.height }); c.getContext("2d").drawImage(im, 0, 0); return new Promise((r) => c.toBlob(r, "image/jpeg", 0.9)); };
/** Words of a prompt within a limit (some models cap prompts). */
const cap = (s, n) => (s.length > n ? s.slice(0, n) : s);

/* ------------------------------------------------------------------ chat formats (assistant) */
// The editor's conversation: {role:"user", text} | {role:"assistant", text, calls:[{id,name,args}]} | {role:"tool", results:[{id,name,result}]}
const asObject = (v) => (v && typeof v === "object" && !Array.isArray(v) ? v : { value: v });

/** Amazon Bedrock Converse, signed in the browser. */
async function converse(md, { system, messages, tools, signal }) {
  const msgs = [];
  for (const m of messages) {
    if (m.role === "user") msgs.push({ role: "user", content: [{ text: m.text }] });
    else if (m.role === "assistant") {
      const content = [];
      if (m.text) content.push({ text: m.text });
      for (const c of m.calls || []) content.push({ toolUse: { toolUseId: c.id, name: c.name, input: asObject(c.args) } });
      if (content.length) msgs.push({ role: "assistant", content });
    } else if (m.role === "tool") msgs.push({ role: "user", content: m.results.map((r) => ({ toolResult: { toolUseId: r.id, content: [{ json: asObject(r.result) }], ...(r.result && r.result.error ? { status: "error" } : {}) } })) });
  }
  const usesTools = tools.length || messages.some((m) => m.calls && m.calls.length);
  const body = { system: [{ text: system }], messages: msgs, inferenceConfig: { maxTokens: 4096 } };
  if (usesTools) body.toolConfig = { tools: (tools.length ? tools : TOOLS_PLACEHOLDER).map((t) => ({ toolSpec: { name: t.name, description: t.description, inputSchema: { json: t.parameters } } })) };
  const r = await AWS.aws("bedrock-runtime", `/model/${AWS.uriEncode(md.id)}/converse`, { method: "POST", region: md.region, signal, ...AWS.json(body) });
  const content = (r.output && r.output.message && r.output.message.content) || [];
  return { text: content.filter((c) => c.text).map((c) => c.text).join("\n"), calls: content.filter((c) => c.toolUse).map((c) => ({ id: c.toolUse.toolUseId, name: c.toolUse.name, args: c.toolUse.input || {} })) };
}
const TOOLS_PLACEHOLDER = [{ name: "noop", description: "Does nothing.", parameters: { type: "object", properties: {} } }];

/** OpenAI Responses API with function tools. */
async function responses(md, { system, messages, tools, signal }) {
  const input = [];
  for (const m of messages) {
    if (m.role === "user") input.push({ role: "user", content: m.text });
    else if (m.role === "assistant") {
      if (m.text) input.push({ role: "assistant", content: m.text });
      for (const c of m.calls || []) input.push({ type: "function_call", call_id: c.id, name: c.name, arguments: JSON.stringify(c.args || {}) });
    } else if (m.role === "tool") for (const r of m.results) input.push({ type: "function_call_output", call_id: r.id, output: JSON.stringify(r.result) });
  }
  const body = { model: md.id, instructions: system, input, store: false };
  if (tools.length) body.tools = tools.map((t) => ({ type: "function", name: t.name, description: t.description, parameters: t.parameters }));
  const r = await callJSON(PROVIDERS.openai, "/v1/responses", body, { signal });
  const out = r.output || [];
  const text = out.filter((o) => o.type === "message").flatMap((o) => o.content || []).filter((c) => c.type === "output_text" || c.text).map((c) => c.text).join("\n");
  const calls = out.filter((o) => o.type === "function_call").map((o) => ({ id: o.call_id, name: o.name, args: safeJSON(o.arguments) }));
  return { text, calls };
}
const safeJSON = (s) => { try { return typeof s === "string" ? JSON.parse(s || "{}") : s || {}; } catch (e) { return {}; } };

/** Anthropic Messages API (Claude) with tools. */
async function messagesApi(md, { system, messages, tools, signal }) {
  const msgs = [];
  for (const m of messages) {
    if (m.role === "user") msgs.push({ role: "user", content: m.text });
    else if (m.role === "assistant") {
      const content = [];
      if (m.text) content.push({ type: "text", text: m.text });
      for (const c of m.calls || []) content.push({ type: "tool_use", id: c.id, name: c.name, input: asObject(c.args) });
      if (content.length) msgs.push({ role: "assistant", content });
    } else if (m.role === "tool") msgs.push({ role: "user", content: m.results.map((r) => ({ type: "tool_result", tool_use_id: r.id, content: JSON.stringify(r.result), ...(r.result && r.result.error ? { is_error: true } : {}) })) });
  }
  const body = { model: md.id, max_tokens: 4096, system, messages: msgs };
  if (tools.length) body.tools = tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters }));
  const r = await callJSON(PROVIDERS.anthropic, "/v1/messages", body, { signal, headers: { "anthropic-version": "2023-06-01", "anthropic-dangerous-direct-browser-access": "true" } });
  const content = r.content || [];
  return { text: content.filter((c) => c.type === "text").map((c) => c.text).join("\n"), calls: content.filter((c) => c.type === "tool_use").map((c) => ({ id: c.id, name: c.name, args: c.input || {} })) };
}

/* ------------------------------------------------------------------ Amazon Bedrock (signed in the browser) */
const bedrockVideo = {
  // Luma Ray 2: StartAsyncInvoke; Bedrock writes the video to a private S3 bucket made the first time
  async start(job, m) {
    const p = job.params, inp = job.inputs, region = m.region;
    const modelInput = { prompt: cap(job.prompt, 1500), aspect_ratio: p.ratio || "16:9", loop: false, duration: (p.duration >= 9 ? 9 : 5) + "s", resolution: p.resolution || "720p" };
    const frame = async (b) => ({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: await toBase64(await jpeg(b)) } });
    if (inp.image || inp.endImage) {
      modelInput.keyframes = {};
      if (inp.image) modelInput.keyframes.frame0 = await frame(inp.image);
      if (inp.endImage) modelInput.keyframes.frame1 = await frame(inp.endImage);
    }
    if (p.extra) Object.assign(modelInput, p.extra);
    const bucket = await AWS.videoBucket(region);
    const r = await AWS.aws("bedrock-runtime", "/async-invoke", { method: "POST", region, ...AWS.json({ modelId: m.id, modelInput, clientRequestToken: crypto.randomUUID(), outputDataConfig: { s3OutputDataConfig: { s3Uri: `s3://${bucket}/quickclips/`, bucketOwner: AWS.account() } } }) });
    return { id: r.invocationArn, region };
  },
  async check(job) {
    const r = await AWS.aws("bedrock-runtime", `/async-invoke/${AWS.uriEncode(job.remote.id)}`, { region: job.remote.region });
    if (r.status === "Completed") return { state: "done", result: { uri: r.outputDataConfig && r.outputDataConfig.s3OutputDataConfig && r.outputDataConfig.s3OutputDataConfig.s3Uri } };
    if (r.status === "Failed") return { state: "failed", error: r.failureMessage || "failed" };
    return { state: "running" };
  },
  fetch: (job, m, result) => AWS.readVideo(job.remote.region, result.uri, job.remote.id),
};
const bedrockImage = {
  async start(job, m) {
    const body = { prompt: cap(job.prompt, 9000), output_format: "png", aspect_ratio: job.params.ratio || "16:9" };
    if (job.params.negative) body.negative_prompt = job.params.negative;
    if (job.params.seed !== undefined) body.seed = job.params.seed;
    if (job.params.extra) Object.assign(body, job.params.extra);
    const r = await AWS.aws("bedrock-runtime", `/model/${AWS.uriEncode(m.id)}/invoke`, { method: "POST", region: m.region, headers: { "content-type": "application/json", accept: "application/json" }, body: JSON.stringify(body) });
    if (r.finish_reasons && r.finish_reasons[0]) throw aiError(`Bedrock: ${r.finish_reasons[0]}`);
    return { id: "sync", result: { blob: fromBase64(r.images[0], "image/png") } };
  },
};
const pollySpeech = {
  async start(job, m) {
    const text = job.prompt.trim();
    if (!text) throw aiError("Write the words to say.");
    // Polly bills 3,000 characters a request at most: longer texts go in parts, joined
    const parts = text.match(/[\s\S]{1,2800}(\s|$)/g) || [text];
    const blobs = [];
    for (const t of parts) {
      const r = await AWS.aws("polly", "/v1/speech", { method: "POST", region: m.region, raw: true, ...AWS.json({ Text: t, VoiceId: job.params.voice || m.defaultVoice, Engine: m.id, OutputFormat: "mp3" }) });
      blobs.push(await r.blob());
    }
    return { id: "sync", result: { blob: new Blob(blobs, { type: "audio/mpeg" }) } };
  },
};

/* ------------------------------------------------------------------ Google Gemini API (Omni, Interactions API) */
const GBASE = "https://generativelanguage.googleapis.com";
async function gFile(def, uri) {
  // a Files API result: wait until it is ACTIVE, then download it
  const name = (uri.match(/files\/[\w-]+/) || [])[0];
  if (!name) return download(uri, def);
  for (let i = 0; i < 60; i++) {
    const f = await callJSON(def, `/v1beta/${name}`);
    if (f.state === "ACTIVE" || !f.state) break;
    if (f.state === "FAILED") throw aiError("Google could not prepare the file.");
    await new Promise((r) => setTimeout(r, 2000));
  }
  const r = await call(def, `/v1beta/${name}:download?alt=media`);
  if (!r.ok) await readJSON(r);
  return r.blob();
}
async function gResult(def, r, type) {
  const st = String(r.status || r.state || "").toLowerCase();
  if (/fail|error|cancel/.test(st) || r.error) return { state: "failed", error: (r.error && (r.error.message || JSON.stringify(r.error))) || st };
  const item = findDeep(r, (x) => x.type === type && (x.data || x.uri));
  if (item) {
    const blob = item.data ? (/l16|pcm/.test(item.mime_type || "") ? pcmToWav(Uint8Array.from(atob(item.data), (c) => c.charCodeAt(0))) : fromBase64(item.data, item.mime_type || (type === "video" ? "video/mp4" : type === "audio" ? "audio/wav" : "image/png"))) : await gFile(def, item.uri);
    return { state: "done", result: { blob } };
  }
  if (/complete|succe|done/.test(st)) return { state: "failed", error: "Google answered without a result (it may have been refused by its safety filters)." };
  return { state: "running" };
}
const googleVideo = {
  async start(job, m) {
    const def = PROVIDERS.google, p = job.params, inp = job.inputs;
    const input = [];
    const img = async (b) => ({ type: "image", data: await toBase64(await jpeg(b)), mime_type: "image/jpeg" });
    if (inp.image) input.push(await img(inp.image));
    if (inp.endImage) input.push(await img(inp.endImage));
    for (const b of inp.refs || []) input.push(await img(b));
    if (inp.video) input.push({ type: "video", data: await toBase64(inp.video), mime_type: "video/mp4" });
    input.push({ type: "text", text: job.prompt || "Continue the scene" });
    let task = inp.parent ? (inp.parent.mode === "edit" ? "edit" : "extend") : inp.video ? "edit" : inp.refs && inp.refs.length ? "reference_to_video" : inp.image ? "image_to_video" : "text_to_video";
    const body = { model: m.id, input, response_format: { type: "video", aspect_ratio: p.ratio || "16:9", resolution: p.resolution || "720p", duration: secs(p.duration || 8) + "s", delivery: "uri" }, generation_config: { video_config: { task } }, background: true, store: true };
    if (inp.parent) body.previous_interaction_id = inp.parent.id;
    if (p.extra) Object.assign(body, p.extra);
    const r = await callJSON(def, "/v1beta/interactions", body);
    const res = await gResult(def, r, "video");
    if (res.state === "failed") throw aiError(res.error);
    return { id: r.id, result: res.state === "done" ? res.result : null };
  },
  async check(job) { const def = PROVIDERS.google; return gResult(def, await callJSON(def, `/v1beta/interactions/${job.remote.id}`), "video"); },
};
const googleSync = (type, build) => ({
  async start(job, m) {
    const def = PROVIDERS.google;
    const r = await callJSON(def, "/v1beta/interactions", build(job, m));
    const res = await gResult(def, r, type);
    if (res.state === "failed") throw aiError(res.error);
    if (res.state === "done") return { id: r.id, result: res.result };
    return { id: r.id };
  },
  async check(job) { const def = PROVIDERS.google; return gResult(def, await callJSON(def, `/v1beta/interactions/${job.remote.id}`), type); },
});
// Google's REST body for pictures was not in the docs read: same Interactions shape as video (unconfirmed)
const googleImage = googleSync("image", (job, m) => ({ model: m.id, input: [{ type: "text", text: job.prompt }], response_format: { type: "image", aspect_ratio: job.params.ratio || "16:9" }, ...(job.params.extra || {}) }));
const googleSpeech = googleSync("audio", (job, m) => ({ model: m.id, input: [{ type: "user_input", content: [{ type: "text", text: job.prompt }] }], response_format: { type: "audio" }, generation_config: { speech_config: [{ voice: job.params.voice || m.defaultVoice }] }, ...(job.params.extra || {}) }));

/* ------------------------------------------------------------------ OpenAI (pictures, voice, assistant; its video API was shut down 24/09/2026) */
const openaiImage = {
  async start(job, m) {
    const sizes = { "1:1": "1024x1024", "3:2": "1536x1024", "2:3": "1024x1536", "16:9": "1792x1008", "9:16": "1008x1792" };
    const body = { model: m.id, prompt: cap(job.prompt, 30000), n: 1, size: sizes[job.params.ratio] || "auto", output_format: "png", quality: job.params.quality || "medium", ...(job.params.extra || {}) };
    const r = await callJSON(PROVIDERS.openai, "/v1/images/generations", body);
    return { id: "sync", result: { blob: fromBase64(r.data[0].b64_json, "image/png") } };
  },
};
const openaiSpeech = {
  async start(job, m) {
    const r = await call(PROVIDERS.openai, "/v1/audio/speech", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ model: m.id, input: job.prompt, voice: job.params.voice || m.defaultVoice, response_format: "mp3", ...(job.params.extra || {}) }) });
    if (!r.ok) await readJSON(r);
    return { id: "sync", result: { blob: await r.blob() } };
  },
};

/* ------------------------------------------------------------------ Runway (through the relay: its API refuses web pages) */
const RW = { "X-Runway-Version": "2024-11-06" };
async function runwayMedia(blob, name) {
  // small files as data addresses; larger ones uploaded (ephemeral, 24 h)
  if (blob.size < 3.6e6) return toDataURL(blob);
  const up = await callJSON(PROVIDERS.runway, "/v1/uploads", { filename: name, type: "ephemeral" }, { headers: RW });
  const fd = new FormData();
  for (const [k, v] of Object.entries(up.fields || {})) fd.append(k, v);
  fd.append("file", blob, name);
  const r = await fetch(up.uploadUrl, { method: "POST", body: fd }).catch(() => null);
  if (!r || !r.ok) throw aiError(`Runway refused the upload (HTTP ${r.status}).`);
  return up.runwayUri;
}
const runwayVideo = {
  async start(job, m) {
    const p = job.params, inp = job.inputs, def = PROVIDERS.runway;
    let path, body;
    if (inp.video) {
      path = "/v1/video_to_video";
      body = { model: m.editModel || "aleph2", videoUri: await runwayMedia(inp.video, "clip.mp4"), promptText: cap(job.prompt, 1000) };
    } else if (inp.image) {
      path = "/v1/image_to_video";
      body = { model: m.id, promptImage: await runwayMedia(await jpeg(inp.image), "frame.jpg"), ratio: p.ratio, duration: secs(p.duration) };
      if (job.prompt) body.promptText = cap(job.prompt, 1000);
    } else {
      path = "/v1/text_to_video";
      body = { model: m.id, promptText: cap(job.prompt, 1000), ratio: p.ratio === "720:1280" ? "720:1280" : "1280:720", duration: secs(p.duration) };
    }
    if (p.seed !== undefined) body.seed = p.seed;
    if (p.extra) Object.assign(body, p.extra);
    const r = await callJSON(def, path, body, { headers: RW });
    return { id: r.id, cost: r.estimatedCost };
  },
  async check(job) {
    const r = await callJSON(PROVIDERS.runway, `/v1/tasks/${job.remote.id}`, undefined, { headers: RW });
    if (r.status === "SUCCEEDED") return { state: "done", result: { url: (r.output || [])[0] } };
    if (r.status === "FAILED" || r.status === "CANCELLED") return { state: "failed", error: r.failure || r.status };
    return { state: "running", progress: typeof r.progress === "number" ? r.progress : undefined };
  },
  fetch: (job, m, result) => download(result.url, PROVIDERS.runway),
  cancel: (job) => call(PROVIDERS.runway, `/v1/tasks/${job.remote.id}`, { method: "DELETE", headers: RW }),
};

/* ------------------------------------------------------------------ Luma AI (agents API, Ray 3.2) */
const lumaVideo = {
  async start(job, m) {
    const p = job.params, inp = job.inputs, def = PROVIDERS.luma;
    const frame = async (b) => ({ data: await toBase64(await jpeg(b)), media_type: "image/jpeg" });
    let body;
    if (inp.video || (inp.parent && inp.parent.mode === "edit")) {
      body = { model: m.id, type: "video_edit", prompt: cap(job.prompt, 4000), source: inp.parent ? { generation_id: inp.parent.id } : { data: await toBase64(inp.video), media_type: "video/mp4" }, video: { resolution: p.resolution } };
    } else {
      const video = { resolution: p.resolution || "720p", duration: (p.duration >= 10 ? 10 : 5) + "s", loop: false };
      if (inp.parent) video.start_frame = { generation_id: inp.parent.id };
      else if (inp.image) video.start_frame = await frame(inp.image);
      if (inp.endImage) video.end_frame = await frame(inp.endImage);
      if (video.start_frame || video.end_frame) video.duration = "5s";               // 10 s cannot have start or end frames
      body = { model: m.id, type: "video", prompt: cap(job.prompt, 4000), aspect_ratio: p.ratio || "16:9", video };
    }
    if (p.extra) Object.assign(body, p.extra);
    const r = await callJSON(def, "/v1/generations", body);
    return { id: r.id };
  },
  async check(job) {
    const r = await callJSON(PROVIDERS.luma, `/v1/generations/${job.remote.id}`);
    if (r.state === "completed") return { state: "done", result: { url: mediaUrl(r.output || r) } };
    if (r.state === "failed") return { state: "failed", error: r.failure_reason || r.error || "failed" };
    return { state: "running" };
  },
  fetch: (job, m, result) => download(result.url, PROVIDERS.luma),
};

/* ------------------------------------------------------------------ fal.ai (queue API; any of its models by id) */
async function falMedia(blob, name) {
  // fal's storage (upload address, then PUT); data addresses when that is refused
  try {
    const init = await callJSON({ ...PROVIDERS.fal, base: "https://rest.fal.ai", proxy: "fal-rest" }, "/storage/upload/initiate?storage_type=fal-cdn-v3", { content_type: blob.type || "application/octet-stream", file_name: name });
    let ok = false;
    const bytes = await blob.arrayBuffer();
    try { ok = (await fetch(init.upload_url, { method: "PUT", body: bytes, headers: { "content-type": blob.type || "application/octet-stream" } })).ok; } catch (e) {}

    if (ok) return init.file_url;
  } catch (e) { console.warn("fal storage", e); }
  if (blob.size > 12e6) throw aiError("fal refused the upload of this clip.");
  return toDataURL(blob);
}
function falInput(job, m) {
  const p = job.params, f = m.fields || {};
  const o = { prompt: job.prompt };
  if (p.duration && m.kind === "video") o[f.duration || "duration"] = f.durationString ? String(secs(p.duration)) : secs(p.duration);
  if (p.ratio) o[f.ratio || "aspect_ratio"] = p.ratio;
  if (p.resolution) o.resolution = p.resolution;
  if (p.negative) o.negative_prompt = p.negative;
  if (p.seed !== undefined) o.seed = p.seed;
  if (m.caps && m.caps.audio && p.audio !== undefined) o.generate_audio = p.audio;
  return o;
}
const falRun = {
  async start(job, m) {
    const inp = job.inputs, f = m.fields || {}, o = falInput(job, m);
    if (inp.image) o[f.image || "image_url"] = await falMedia(await jpeg(inp.image), "start.jpg");
    if (inp.endImage) o[f.endImage || "end_image_url"] = await falMedia(await jpeg(inp.endImage), "end.jpg");
    if (inp.video) o[f.video || "video_url"] = await falMedia(inp.video, "clip.mp4");
    if (m.kind === "speech") { o.text = job.prompt; if (job.params.voice) o.voice = job.params.voice; }
    if (job.params.extra) Object.assign(o, job.params.extra);
    const r = await callJSON(PROVIDERS.fal, `/${m.id}`, o);
    return { id: r.request_id, status: r.status_url, response: r.response_url, cancelUrl: r.cancel_url };
  },
  async check(job) {
    const def = PROVIDERS.fal, path = (u) => ownPath(def, u);
    const st = await callJSON(def, path(job.remote.status) + "?logs=0");
    if (st.status !== "COMPLETED") return { state: "running" };
    const r = await call(def, path(job.remote.response));
    const out = await r.json().catch(() => ({}));
    if (!r.ok || out.error || out.detail) return { state: "failed", error: (out.detail && (typeof out.detail === "string" ? out.detail : JSON.stringify(out.detail))) || out.error || `HTTP ${r.status}` };
    const url = mediaUrl(out.video || out.videos || out.audio || out.audio_file || out.images || out.image || out);
    return url ? { state: "done", result: { url } } : { state: "failed", error: "fal answered without a file." };
  },
  fetch: (job, m, result) => download(result.url, PROVIDERS.fal),
  cancel: (job) => job.remote.cancelUrl && call(PROVIDERS.fal, ownPath(PROVIDERS.fal, job.remote.cancelUrl), { method: "PUT" }),
};

/* ------------------------------------------------------------------ Replicate (predictions API, through the relay) */
const replicateRun = {
  async start(job, m) {
    const p = job.params, inp = job.inputs, f = m.fields || {}, input = { prompt: job.prompt };
    if (p.duration && m.kind === "video") input[f.duration || "duration"] = secs(p.duration);
    if (p.ratio) input[f.ratio || "aspect_ratio"] = p.ratio;
    if (p.negative) input.negative_prompt = p.negative;
    if (p.seed !== undefined) input.seed = p.seed;
    if (inp.image) input[f.image || "image"] = await toDataURL(await jpeg(inp.image));
    if (inp.endImage) input[f.endImage || "end_image"] = await toDataURL(await jpeg(inp.endImage));
    if (inp.video) input[f.video || "video"] = await toDataURL(inp.video);
    if (m.kind === "speech") input.text = job.prompt;
    if (p.extra) Object.assign(input, p.extra);
    const [owner, name] = m.id.split("/");
    const r = await callJSON(PROVIDERS.replicate, `/v1/models/${owner}/${name}/predictions`, { input });
    return { id: r.id };
  },
  async check(job) {
    const r = await callJSON(PROVIDERS.replicate, `/v1/predictions/${job.remote.id}`);
    if (r.status === "succeeded") { const o = Array.isArray(r.output) ? r.output[0] : r.output; return { state: "done", result: { url: typeof o === "string" ? o : mediaUrl(o) } }; }
    if (r.status === "failed" || r.status === "canceled" || r.status === "aborted") return { state: "failed", error: r.error || r.status };
    return { state: "running" };
  },
  fetch: (job, m, result) => download(result.url, PROVIDERS.replicate),
  cancel: (job) => call(PROVIDERS.replicate, `/v1/predictions/${job.remote.id}/cancel`, { method: "POST" }),
};

/* ------------------------------------------------------------------ the providers */
export const PROVIDERS = {
  bedrock: { id: "bedrock", name: "Amazon Bedrock", aws: true, blurb: "Videos (Luma Ray 2), pictures (Stability), voice-overs (Amazon Polly) and the assistant (Claude, Nova), with your AWS account.",
    run: { video: bedrockVideo, image: bedrockImage, speech: pollySpeech }, chat: converse },
  google: { id: "google", name: "Google Gemini", base: GBASE, cors: true, auth: (k) => ({ "x-goog-api-key": k }), check: "/v1beta/models?pageSize=1", keyUrl: "https://aistudio.google.com/apikey",
    blurb: "Gemini Omni videos (text, pictures, references, editing and extending its own videos, with sound), Nano Banana pictures, Gemini voices. Paid tier key.",
    run: { video: googleVideo, image: googleImage, speech: googleSpeech } },
  openai: { id: "openai", name: "OpenAI", base: "https://api.openai.com", cors: true, auth: (k) => ({ authorization: `Bearer ${k}` }), check: "/v1/models", keyUrl: "https://platform.openai.com/api-keys",
    blurb: "GPT Image pictures, voices and the assistant. OpenAI closed its video API (Sora) on 24/09/2026.", run: { image: openaiImage, speech: openaiSpeech }, chat: responses },
  anthropic: { id: "anthropic", name: "Anthropic", base: "https://api.anthropic.com", cors: true, auth: (k) => ({ "x-api-key": k }), check: "/v1/models?limit=1", checkHeaders: { "anthropic-version": "2023-06-01", "anthropic-dangerous-direct-browser-access": "true" }, keyUrl: "https://console.anthropic.com/settings/keys",
    blurb: "Claude as the assistant.", run: {}, chat: messagesApi },
  runway: { id: "runway", name: "Runway", base: "https://api.dev.runwayml.com", cors: false, auth: (k) => ({ authorization: `Bearer ${k}` }), check: "/v1/organization", checkHeaders: { "X-Runway-Version": "2024-11-06" }, keyUrl: "https://dev.runwayml.com/",
    blurb: "Gen-4.5 and Gen-4 Turbo videos, Aleph 2 video editing.", run: { video: runwayVideo } },
  luma: { id: "luma", name: "Luma AI", base: "https://agents.lumalabs.ai", cors: true, auth: (k) => ({ authorization: `Bearer ${k}` }), keyUrl: "https://lumalabs.ai/api",
    blurb: "Ray 3.2 videos: start and end frames, extending its own videos, video editing.", run: { video: lumaVideo } },
  fal: { id: "fal", name: "fal.ai", base: "https://queue.fal.run", cors: true, auth: (k) => ({ authorization: `Key ${k}` }), keyUrl: "https://fal.ai/dashboard/keys",
    blurb: "Hundreds of models (Kling, Seedance, Wan, Veo…) by their id.", run: { video: falRun, image: falRun, speech: falRun },
    custom: { kinds: ["video", "image", "speech"], placeholder: "fal-ai/kling-video/v3/pro/image-to-video" } },
  replicate: { id: "replicate", name: "Replicate", base: "https://api.replicate.com", cors: false, auth: (k) => ({ authorization: `Bearer ${k}` }), check: "/v1/account", keyUrl: "https://replicate.com/account/api-tokens",
    blurb: "Any public model by its owner/name.", run: { video: replicateRun, image: replicateRun, speech: replicateRun },
    custom: { kinds: ["video", "image", "speech"], placeholder: "owner/model-name" } },
};

/* ------------------------------------------------------------------ the models */
const R = (a) => a.map(String);
const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
const BASE_MODELS = [
  // video
  { provider: "bedrock", id: "luma.ray-v2:0", kind: "video", label: "Luma Ray 2", caps: { text: true, image: true, endImage: true }, durations: [5, 9], defaultDuration: 5,
    ratios: R(["16:9", "9:16", "1:1", "4:3", "3:4", "21:9", "9:21"]), resolutions: ["540p", "720p"], defaultResolution: "720p", typical: 200, imageMax: 1280,
    priceNote: "Billed by Luma through AWS Marketplace; see Amazon Bedrock pricing" },
  { provider: "google", id: "gemini-omni-1.2-flash", kind: "video", label: "Gemini Omni Flash", caps: { text: true, image: true, endImage: true, refs: true, video: true, extend: true, editOwn: true, audio: true },
    durations: range(3, 15), defaultDuration: 8, ratios: ["16:9", "9:16"], resolutions: ["360p", "720p", "1080p", "4k"], defaultResolution: "720p", typical: 120, maxInputSeconds: 15,
    perSecond: { "360p": 0.023, "720p": 0.07, "1080p": 0.104, "4k": 0.209 }, priceNote: "Editing uploaded clips is not available in the EU, UK and Switzerland" },
  { provider: "runway", id: "gen4.5", kind: "video", label: "Gen-4.5", caps: { text: true, image: true, video: true }, durations: range(2, 10), defaultDuration: 5,
    ratios: ["1280:720", "720:1280", "1104:832", "960:960", "832:1104", "1584:672"], typical: 90, perSecond: 0.12, maxInputSeconds: 30, editModel: "aleph2", editPerSecond: 0.28 },
  { provider: "runway", id: "gen4_turbo", kind: "video", label: "Gen-4 Turbo (needs a start picture)", caps: { image: true }, needs: { image: true }, durations: range(2, 10), defaultDuration: 5,
    ratios: ["1280:720", "720:1280", "1104:832", "960:960", "832:1104", "1584:672"], typical: 40, perSecond: 0.05 },
  { provider: "luma", id: "ray-3.2", kind: "video", label: "Ray 3.2", caps: { text: true, image: true, endImage: true, video: true, extend: true, editOwn: true }, durations: [5, 10], defaultDuration: 5,
    ratios: ["16:9", "9:16", "4:3", "3:4", "1:1", "21:9"], resolutions: ["360p", "540p", "720p", "1080p"], defaultResolution: "720p", typical: 120, maxInputSeconds: 18,
    priceNote: "Billed in Luma credits (5 s at 720p: 100 credits)" },
  { provider: "fal", id: "fal-ai/kling-video/v3/pro/image-to-video", kind: "video", label: "Kling 3 Pro (start picture)", caps: { image: true, endImage: true, audio: true }, needs: { image: true },
    durations: range(3, 15), defaultDuration: 5, ratios: ["16:9", "9:16", "1:1"], fields: { image: "start_image_url", endImage: "end_image_url", durationString: true }, typical: 150 },
  { provider: "fal", id: "bytedance/seedance-2.5/text-to-video", kind: "video", label: "Seedance 2.5", caps: { text: true }, durations: range(3, 12), defaultDuration: 5, ratios: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"], typical: 120 },
  { provider: "fal", id: "fal-ai/kling-video/o3/pro/video-to-video/edit", kind: "video", label: "Kling O3 video editing", caps: { video: true }, needs: { video: true }, durations: range(3, 10), defaultDuration: 5, typical: 180, maxInputSeconds: 10 },
  // pictures
  { provider: "bedrock", id: "stability.stable-image-ultra-v1:1", kind: "image", label: "Stable Image Ultra", ratios: ["16:9", "1:1", "21:9", "2:3", "3:2", "4:5", "5:4", "9:16", "9:21"], perImage: 0.14, typical: 15 },
  { provider: "bedrock", id: "stability.stable-image-core-v1:1", kind: "image", label: "Stable Image Core", ratios: ["16:9", "1:1", "21:9", "2:3", "3:2", "4:5", "5:4", "9:16", "9:21"], perImage: 0.04, typical: 8 },
  { provider: "bedrock", id: "stability.sd3-5-large-v1:0", kind: "image", label: "Stable Diffusion 3.5 Large", ratios: ["16:9", "1:1", "21:9", "2:3", "3:2", "4:5", "5:4", "9:16", "9:21"], perImage: 0.08, typical: 10 },
  { provider: "openai", id: "gpt-image-2.6-flare", kind: "image", label: "GPT Image 2.6 Flare", ratios: ["16:9", "3:2", "1:1", "2:3", "9:16"], typical: 40, priceNote: "Billed by tokens" },
  { provider: "openai", id: "gpt-image-2.6-sunburst", kind: "image", label: "GPT Image 2.6 Sunburst", ratios: ["16:9", "3:2", "1:1", "2:3", "9:16"], typical: 40, priceNote: "Billed by tokens" },
  { provider: "google", id: "gemini-nano-banana-2.1", kind: "image", label: "Nano Banana 2.1", ratios: ["16:9", "1:1", "9:16", "4:3", "3:4"], perImage: 0.0336, typical: 20 },
  { provider: "google", id: "gemini-3-pro-image", kind: "image", label: "Gemini 3 Pro Image", ratios: ["16:9", "1:1", "9:16", "4:3", "3:4"], perImage: 0.134, typical: 30 },
  // voice
  { provider: "bedrock", id: "generative", kind: "speech", label: "Amazon Polly (generative)", defaultVoice: "Ruth", perChar: 30 / 1e6, typical: 5, voicesFrom: "polly" },
  { provider: "bedrock", id: "neural", kind: "speech", label: "Amazon Polly (neural)", defaultVoice: "Joanna", perChar: 16 / 1e6, typical: 5, voicesFrom: "polly" },
  { provider: "google", id: "gemini-3.8-flash-tts", kind: "speech", label: "Gemini 3.8 Flash TTS", defaultVoice: "Kore", voices: ["Kore", "Puck", "Charon", "Fenrir", "Aoede", "Leda", "Orus", "Zephyr"], typical: 10 },
  { provider: "openai", id: "gpt-4o-mini-tts", kind: "speech", label: "GPT-4o mini TTS (until 06/01/2027)", defaultVoice: "marin", voices: ["marin", "cedar", "alloy", "ash", "ballad", "coral", "echo", "fable", "nova", "onyx", "sage", "shimmer", "verse"], typical: 8 },
  // assistant (more are listed live from each provider)
  { provider: "openai", id: "gpt-6.2-astra", kind: "chat", label: "GPT-6.2 Astra" },
];

/* custom models (fal, Replicate) and models listed live (assistant) */
const CUSTOM = "qc.ai.custom";
const readCustom = () => { try { return JSON.parse(localStorage.getItem(CUSTOM)) || []; } catch (e) { return []; } };
export const customModels = (provider) => readCustom().filter((m) => m.provider === provider);
export function addCustomModel(provider, m) {
  const all = readCustom().filter((x) => !(x.provider === provider && x.id === m.id));
  all.push({ provider, id: m.id, kind: m.kind, label: m.id, caps: m.caps || { text: true }, durations: range(2, 15), defaultDuration: 5, ratios: ["16:9", "9:16", "1:1"], custom: true });
  localStorage.setItem(CUSTOM, JSON.stringify(all)); rebuild();
}
export function removeCustomModel(provider, id) { localStorage.setItem(CUSTOM, JSON.stringify(readCustom().filter((x) => !(x.provider === provider && x.id === id)))); rebuild(); }
let live = [];
export const MODELS = [];
function rebuild() {
  MODELS.length = 0;
  for (const m of [...BASE_MODELS, ...readCustom(), ...live]) if (!MODELS.some((x) => x.provider === m.provider && x.id === m.id)) MODELS.push({ ...m, ref: `${m.provider}/${m.id}`, caps: m.caps || {} });
}
rebuild();
export const modelOf = (provider, id) => MODELS.find((m) => m.provider === provider && m.id === id) || null;

/** Models found by asking the providers (assistant models, Polly voices). Called by studio.refresh. */
export async function discover(ready) {
  if (!ready.has("bedrock")) bedrockState = null;
  const found = [];
  const add = (provider, id, label, extra = {}) => found.push({ provider, id, kind: "chat", label, ...extra });
  const jobs = [];
  if (ready.has("bedrock")) jobs.push(discoverBedrock(add).catch((e) => { bedrockState = { error: e.message }; console.warn(e); }));
  if (ready.has("anthropic")) jobs.push(callJSON(PROVIDERS.anthropic, "/v1/models?limit=50", undefined, { headers: { "anthropic-version": "2023-06-01", "anthropic-dangerous-direct-browser-access": "true" } }).then((r) => {
    for (const m of (r.data || []).slice(0, 12)) add("anthropic", m.id, m.display_name || m.id);
  }).catch(() => {}));
  if (ready.has("openai")) jobs.push(callJSON(PROVIDERS.openai, "/v1/models").then((r) => {
    const ids = (r.data || []).map((m) => m.id).filter((id) => /^gpt-[5-9]/.test(id) && !/(audio|realtime|image|tts|transcribe|search|codex)/.test(id)).sort().reverse().slice(0, 8);
    for (const id of ids) add("openai", id, id);
  }).catch(() => {}));
  await Promise.all(jobs);
  live = found;
  rebuild();
  // voices of Amazon Polly for the models that use them, those of the page's language first
  for (const m of MODELS) if (m.voicesFrom === "polly" && pollyVoices.length) {
    const L = lang();
    const vs = pollyVoices.filter((v) => v.engine === m.id);
    // the page's language first, its main country first (fr-FR before fr-BE, en-US before en-GB)
    const main = { en: "en-US", fr: "fr-FR", es: "es-ES", pt: "pt-BR", de: "de-DE", nl: "nl-NL", it: "it-IT", pl: "pl-PL", ar: "arb", he: "he-IL", zh: "cmn-CN", ja: "ja-JP" }[L] || L;
    const score = (v) => (v.language === main ? 2 : v.language.startsWith(L) ? 1 : 0);
    m.voices = vs.sort((a, b) => score(b) - score(a) || a.language.localeCompare(b.language) || a.name.localeCompare(b.name)).map((v) => [v.id, `${v.name} · ${v.languageName}`]);
    const mine = vs.find((v) => score(v) === 2) || vs.find((v) => score(v) === 1);
    if (mine) m.defaultVoice = mine.id;
  }
}
let pollyVoices = [];
/** What the AWS connection can use, region by region (shown in Settings). */
export let bedrockState = null;
const GEO = (r) => (r.startsWith("us-") || r.startsWith("ca-") || r.startsWith("sa-") ? "us" : r.startsWith("eu-") ? "eu" : r === "ap-northeast-1" ? "jp" : r === "ap-southeast-2" || r === "ap-southeast-4" ? "au" : "apac");
async function discoverBedrock(add) {
  const c = AWS.connection(), region = c.region, keys = AWS.hasKeys();
  const here = await AWS.catalogue(region);
  const has = (cat, id) => cat.models.some((m) => m.modelId === id);
  // videos and pictures: in the chosen region when it has them, else in US West (Oregon), where they are
  let west = region === "us-west-2" ? here : null;
  const needWest = !here.models.some((m) => (m.outputModalities || []).includes("VIDEO")) || !here.models.some((m) => /^stability\./.test(m.modelId));
  if (needWest && !west) west = await AWS.catalogue("us-west-2").catch(() => null);
  const state = { region, account: c.account || null, mode: c.mode, chat: [], video: null, image: [], voice: null };
  for (const m of BASE_MODELS.filter((x) => x.provider === "bedrock")) {
    const live = MODELS.find((x) => x.provider === "bedrock" && x.id === m.id) || m;
    if (m.kind === "video" || m.kind === "image") {
      const r = has(here, m.id) ? region : west && has(west, m.id) ? "us-west-2" : null;
      m.region = live.region = r; m.hidden = live.hidden = !r || (m.kind === "video" && !keys);
      if (r && m.kind === "video") state.video = { model: m.label, region: r, needsKeys: !keys };
      if (r && m.kind === "image") { state.image.push(m.label.replace("Stable Image ", "").replace("Stable Diffusion ", "SD ")); state.imageRegion = r; }
    }
  }
  // the assistant: Claude and Nova through the region's inference profiles (its geography, else global)
  const g = GEO(region);
  const pat = /\.(anthropic\.claude-(sonnet|opus|haiku)-(4-[5-9]|[5-9])[\w.-]*|amazon\.nova-2-lite[\w.:-]*)$/;
  const byBase = new Map();
  for (const p of here.profiles) {
    const id = p.inferenceProfileId, mm = id.match(/^(\w+)\.(.+)$/);
    if (!mm || !pat.test(id)) continue;
    const [, geo, base] = mm;
    if (geo !== g && geo !== "global") continue;
    const prev = byBase.get(base);
    if (!prev || (prev.geo === "global" && geo === g)) byBase.set(base, { id, geo, name: p.inferenceProfileName });
  }
  for (const v of [...byBase.values()].sort((a, b) => rank(b.id) - rank(a.id))) {
    add("bedrock", v.id, v.name.replace(/^(US|EU|APAC|JP|AU|Global)\s+/i, ""), { region });
    state.chat.push(v.name.replace(/^(US|EU|APAC|JP|AU|Global)\s+/i, ""));
  }
  // voice-overs: Amazon Polly in the region (generative voices where it has them, else neural)
  pollyVoices = [];
  if (keys) {
    for (const engine of ["generative", "neural"]) {
      const r = await AWS.aws("polly", `/v1/voices?Engine=${engine}`, { region }).catch(() => null);
      const list = (r && r.Voices) || [];
      for (const v of BASE_MODELS.filter((x) => x.provider === "bedrock" && x.kind === "speech" && x.id === engine)) { v.hidden = !list.length; v.region = region; }
      if (list.length) pollyVoices.push(...list.map((v) => ({ id: v.Id, name: v.Name, language: v.LanguageCode, languageName: v.LanguageName, engines: v.SupportedEngines || [engine], engine })));
    }
    const eng = [...new Set(pollyVoices.map((v) => v.engine))];
    state.voice = eng.length ? `Amazon Polly (${eng.join(", ")})` : null;
  } else for (const v of BASE_MODELS.filter((x) => x.provider === "bedrock" && x.kind === "speech")) v.hidden = true;
  if (state.image.length) state.image = ["Stability " + state.image.join(", ") + (state.imageRegion !== region ? ` (${state.imageRegion})` : "")];
  bedrockState = state;
}
const rank = (id) => { const m = id.match(/-(\d)(?:-(\d))?/); const v = m ? +m[1] * 10 + (+m[2] || 0) : 0; return v + (/sonnet/.test(id) ? 0.5 : /opus/.test(id) ? 0.3 : /nova/.test(id) ? -50 : 0); };

/* ------------------------------------------------------------------ durations and prices */
export function snapDuration(m, d) {
  const list = m.durations || [d];
  return list.reduce((a, b) => (Math.abs(b - d) < Math.abs(a - d) ? b : a), list[0]);
}
/** "$0.70" for a job with these options, or "" when the price is not known. */
export function priceOf(m, p = {}, chars = 0) {
  if (!m) return "";
  let usd = null;
  if (m.kind === "video") {
    const rate = p.edit && m.editPerSecond ? m.editPerSecond : typeof m.perSecond === "object" ? m.perSecond[p.resolution || m.defaultResolution] : m.perSecond;
    if (rate) usd = rate * (p.duration || m.defaultDuration || 5);
  } else if (m.kind === "image" && m.perImage) usd = m.perImage;
  else if (m.kind === "speech" && m.perChar && chars) usd = m.perChar * chars;
  if (usd === null) return "";
  return "$" + (usd < 0.1 ? usd.toFixed(3) : usd.toFixed(2));
}
