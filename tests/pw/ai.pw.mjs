// Quickcli.ps AI studio - the whole flow with each provider's API simulated in the browser
// (Playwright routes answer as the providers' documented APIs do; nothing is paid, nothing leaves).
//  - setup: a key typed in Settings makes its models appear
//  - Google Gemini Omni: a placeholder clip with a spinner at once, the request as documented,
//    the result filling the clip; a job going on after a reload; a failure, then "Try again"
//  - storyboard with continuity: shot 2 waits for shot 1 and starts from its last frame
//  - change a clip: Google edits its own video (previous_interaction_id); fal edits an imported
//    clip (uploaded to fal storage first)
//  - Amazon Bedrock with AWS keys (simulated AWS, requests signed in the page): connect with a region,
//    the video bucket set up through the relay, Luma Ray 2 with a start frame
//  - the assistant (OpenAI Responses): its tool call edits the video; one Undo takes it back
// Run: node ai.pw.mjs [chrome|firefox|webkit|all]
import { chromium, firefox, webkit } from "playwright";
import fs from "node:fs";

const BASE = process.env.QC_BASE || "http://127.0.0.1:8790";
const APP = process.env.QC_APP || `${BASE}/web/index.html`;
const which = process.argv[2] || "all";
const FX = new URL("../fixtures/", import.meta.url).pathname;
const MP4 = fs.readFileSync(FX + "count.mp4"), MP4B64 = MP4.toString("base64");
const engines = { chrome: () => chromium.launch({ channel: "chrome" }), firefox: () => firefox.launch(), webkit: () => webkit.launch() };
let failed = 0;
const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "*", "access-control-allow-private-network": "true" };

for (const [label, launch] of Object.entries(engines)) {
  if (which !== "all" && which !== label) continue;
  const browser = await launch();
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, serviceWorkers: "block" }); // simulated providers: Playwright cannot route requests of a page a service worker controls (WebKit); offline.mjs tests the worker
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const log = [];
  const ok = (c, m) => { log.push((c ? "ok   " : "FAIL ") + m); if (!c) failed++; };
  const S = (fn, a) => page.evaluate(fn, a);

  /* ---------------- simulated providers */
  const G = { posts: [], gets: 0, mode: "ok", pending: new Set() };
  await ctx.route("https://generativelanguage.googleapis.com/**", async (route) => {
    const req = route.request(), url = req.url();
    if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
    if (req.method() === "POST" && /\/v1beta\/interactions$/.test(url)) {
      const body = JSON.parse(req.postData());
      const id = "v1_" + (G.posts.length + 1);
      G.posts.push({ id, body, key: req.headers()["x-goog-api-key"] });
      return route.fulfill({ status: 200, headers: cors, contentType: "application/json", body: JSON.stringify({ id, status: "in_progress" }) });
    }
    if (/\/v1beta\/models/.test(url)) return route.fulfill({ status: req.headers()["x-goog-api-key"] === "test-google-key" ? 200 : 400, headers: cors, contentType: "application/json", body: JSON.stringify({ models: [{ name: "models/gemini" }] }) });
    const m = url.match(/interactions\/(v1_\d+)/);
    if (m) {
      G.gets++;
      if (G.pending.has(m[1])) return route.fulfill({ status: 200, headers: cors, contentType: "application/json", body: JSON.stringify({ id: m[1], status: "in_progress" }) });
      if (G.mode === "fail") return route.fulfill({ status: 200, headers: cors, contentType: "application/json", body: JSON.stringify({ id: m[1], status: "failed", error: { message: "blocked by the safety filter" } }) });
      return route.fulfill({ status: 200, headers: cors, contentType: "application/json", body: JSON.stringify({ id: m[1], status: "completed", steps: [{ type: "model_output", content: [{ type: "video", data: MP4B64, mime_type: "video/mp4" }] }] }) });
    }
    return route.fulfill({ status: 404, headers: cors, body: "{}" });
  });
  const F = { init: 0, put: 0, submit: [] };
  const falRoute = async (route) => {
    const req = route.request(), url = req.url();
    if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
    if (/rest\.fal\.ai\/storage\/upload\/initiate/.test(url)) { F.init++; return route.fulfill({ status: 200, headers: cors, contentType: "application/json", body: JSON.stringify({ upload_url: "https://v3b.fal.media/upload/abc", file_url: "https://v3b.fal.media/files/abc.mp4" }) }); }
    if (/v3b\.fal\.media\/upload/.test(url)) { F.put++; F.putSize = (req.postDataBuffer() || []).length; return route.fulfill({ status: 200, headers: cors, body: "" }); }
    if (/v3b\.fal\.media\/files\/out/.test(url)) return route.fulfill({ status: 200, headers: cors, contentType: "video/mp4", body: MP4 });
    if (/queue\.fal\.run\/.*\/status/.test(url)) { F.auth = req.headers().authorization; return route.fulfill({ status: 200, headers: cors, contentType: "application/json", body: JSON.stringify({ status: "COMPLETED" }) }); }
    if (/queue\.fal\.run\/.*\/requests\/r1$/.test(url)) return route.fulfill({ status: 200, headers: cors, contentType: "application/json", body: JSON.stringify({ video: { url: "https://v3b.fal.media/files/out.mp4", content_type: "video/mp4" } }) });
    if (req.method() === "POST" && /queue\.fal\.run\//.test(url)) {
      F.submit.push({ url, body: JSON.parse(req.postData()) });
      const base = "https://queue.fal.run/fal-ai/kling-video/requests/r1";
      return route.fulfill({ status: 200, headers: cors, contentType: "application/json", body: JSON.stringify({ status: "IN_QUEUE", request_id: "r1", status_url: base + "/status", response_url: base, cancel_url: base + "/cancel" }) });
    }
    return route.fulfill({ status: 404, headers: cors, body: "{}" });
  };
  for (const u of ["https://rest.fal.ai/**", "https://queue.fal.run/**", "https://v3b.fal.media/**"]) await ctx.route(u, falRoute);
  const O = { calls: 0 };
  await ctx.route("https://api.openai.com/**", async (route) => {
    const req = route.request();
    if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
    if (/\/v1\/models/.test(req.url())) return route.fulfill({ status: 200, headers: cors, contentType: "application/json", body: JSON.stringify({ data: [] }) });
    const body = JSON.parse(req.postData()); O.calls++; O.last = body; O.sys = String(body.instructions || "");
    const hasOutput = body.input.some((i) => i.type === "function_call_output" && i.call_id === (O.mode ? "call_" + O.mode : "call_1"));
    const call = O.mode === "paid" ? { name: "generate_video", arguments: { prompt: "A drone shot over the sea", duration: 5 } }
      : O.mode === "bad" ? { name: "update_clip", arguments: { clip_id: O.clipId, changes: { scale: 1e9, color: "red;background:url(x)", opacity: "lots", fx: { blur: 1e9, evil: 5 } } } }
      : { name: "add_text", arguments: { text: "Made by the assistant", start: 0.5, duration: 2, color: "#ffffff" } };
    if (hasOutput) O.result = body.input.filter((i) => i.type === "function_call_output").pop();
    const out = hasOutput ? [{ type: "message", role: "assistant", content: [{ type: "output_text", text: O.mode ? "Done (" + O.mode + ")." : "Added the title." }] }]
      : [{ type: "function_call", call_id: O.mode ? "call_" + O.mode : "call_1", name: call.name, arguments: JSON.stringify(call.arguments) }];
    return route.fulfill({ status: 200, headers: cors, contentType: "application/json", body: JSON.stringify({ output: out }) });
  });
  // Amazon Web Services (simulated): what the editor asks, signed with SigV4 in the page
  const B = { start: null, jobs: 0, signed: 0, unsigned: 0, relayed: [], regions: new Set() };
  const awsRoute = async (route) => {
    const req = route.request(), u = new URL(req.url()), host = u.hostname;
    if (req.method() === "OPTIONS") return route.fulfill({ status: 200, headers: cors });
    const auth = req.headers().authorization || "";
    if (/^AWS4-HMAC-SHA256 Credential=AKIATESTKEY\/\d{8}\/[a-z0-9-]+\/[a-z0-9-]+\/aws4_request, SignedHeaders=[\w;-]+, Signature=[0-9a-f]{64}$/.test(auth)) B.signed++; else B.unsigned++;
    const jr = (o, status = 200) => route.fulfill({ status, headers: cors, contentType: "application/json", body: JSON.stringify(o) });
    const region = (host.match(/\.([a-z]{2}-[a-z]+-\d)\.amazonaws\.com$/) || [])[1];
    B.regions.add(region);
    if (host.startsWith("sts.")) return jr({ GetCallerIdentityResponse: { GetCallerIdentityResult: { Account: "123456789012", Arn: "arn:aws:iam::123456789012:user/test" } } });
    if (host.startsWith("bedrock.") && u.pathname === "/foundation-models") {
      const models = region === "us-west-2" ? [{ modelId: "luma.ray-v2:0", outputModalities: ["VIDEO"] }, { modelId: "stability.stable-image-core-v1:1", outputModalities: ["IMAGE"], modelLifecycle: { status: "LEGACY" } }] : [{ modelId: "amazon.nova-2-lite-v1:0", outputModalities: ["TEXT"] }];
      return jr({ modelSummaries: [...models, ...Array.from({ length: 6 }, (_, i) => ({ modelId: "x.m" + i, outputModalities: ["TEXT"] }))] });
    }
    if (host.startsWith("bedrock.") && u.pathname === "/inference-profiles") return jr({ inferenceProfileSummaries: region === "eu-west-3" ? [{ inferenceProfileId: "eu.anthropic.claude-sonnet-5-5", inferenceProfileName: "EU Claude Sonnet 5.5", status: "ACTIVE" }, { inferenceProfileId: "global.anthropic.claude-sonnet-5-5", inferenceProfileName: "Global Claude Sonnet 5.5", status: "ACTIVE" }, { inferenceProfileId: "us.anthropic.claude-sonnet-5-5", inferenceProfileName: "US Claude Sonnet 5.5", status: "ACTIVE" }] : [] });
    if (host.startsWith("polly.")) return jr({ Voices: u.searchParams.get("Engine") === "neural" ? [{ Id: "Lea", Name: "Léa", LanguageCode: "fr-FR", LanguageName: "French" }] : [] });
    if (host.startsWith("bedrock-runtime.") && u.pathname === "/async-invoke" && req.method() === "POST") { B.start = { ...JSON.parse(req.postData()), region }; return jr({ invocationArn: "arn:aws:bedrock:us-west-2:123456789012:async-invoke/abc123def456" }); }
    if (host.startsWith("bedrock-runtime.") && u.pathname.startsWith("/async-invoke/")) { B.jobs++; B.getPath = u.pathname; return jr(B.jobs < 2 ? { status: "InProgress" } : { status: "Completed", outputDataConfig: { s3OutputDataConfig: { s3Uri: "s3://quickclips-123456789012-us-west-2/quickclips/" } } }); }
    if (/^quickclips-123456789012-us-west-2\.s3\.us-west-2\.amazonaws\.com$/.test(host)) {
      if (u.searchParams.get("list-type") === "2") { B.listPrefix = u.searchParams.get("prefix"); return route.fulfill({ status: 200, headers: cors, contentType: "application/xml", body: `<ListBucketResult><Contents><Key>${B.listPrefix}output.mp4</Key></Contents></ListBucketResult>` }); }
      if (u.pathname.endsWith("/output.mp4")) return route.fulfill({ status: 200, headers: cors, contentType: "video/mp4", body: MP4 });
    }
    return route.fulfill({ status: 404, headers: cors, body: "{}" });
  };
  await ctx.route("https://*.amazonaws.com/**", awsRoute);
  // the site's relay (S3 set-up): requests arrive signed; the secret is never in them
  await ctx.route("**/api/relay?**", async (route) => {
    const req = route.request(), target = new URL(new URL(req.url()).searchParams.get("url"));
    const auth = req.headers().authorization || "";
    const owner = req.headers()["x-amz-expected-bucket-owner"];
    B.relayed.push({ method: req.method(), url: target.toString(), signed: /^AWS4-HMAC-SHA256 /.test(auth), secret: auth.includes("testsecret") || JSON.stringify(req.headers()).includes("testsecret"), owner,
      create: req.method() === "PUT" && target.pathname === "/" && !target.search });
    if (req.method() === "HEAD") return route.fulfill({ status: 404, body: "" });
    // the video's folder and file: S3 is reached through the relay only (the editor's policy allows no S3 host)
    if (target.searchParams.get("list-type") === "2") { B.listPrefix = target.searchParams.get("prefix"); return route.fulfill({ status: 200, contentType: "application/xml", body: `<ListBucketResult><Contents><Key>${B.listPrefix}output.mp4</Key></Contents></ListBucketResult>` }); }
    if (target.pathname.endsWith("/output.mp4")) return route.fulfill({ status: 200, contentType: "video/mp4", body: MP4 });
    return route.fulfill({ status: 200, body: "" });
  });

  const clips = () => S(() => window.QC.p.clips.map((c) => { const m = window.QC.p.media.find((x) => x.id === c.media); return { id: c.id, type: c.type, start: +c.start.toFixed(2), dur: +c.duration.toFixed(2), track: c.track, pending: !!(m && m.pending), failed: !!(m && m.failed), ai: m && m.ai && m.ai.provider, tr: c.tr && c.tr.type, text: c.text }; }));
  const clipEl = (id) => page.locator(`.clip[data-clip="${id}"]`);
  const waitFor = async (fn, ms = 20000, arg) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await S(fn, arg)) return true; await page.waitForTimeout(100); } return false; };
  try {
    await page.goto(APP + (APP.includes("?") ? "&" : "?") + "lang=en");
    await page.waitForSelector("#start:not([hidden]) .size");
    ok(await page.locator("#startAI").isVisible(), "the start screen offers the AI studio");
    await page.click(".size >> nth=0");
    await page.click('#tabs [data-tab="ai"]');
    await page.waitForSelector(".ai-tabs");

    // 1. setup: a Google key typed in Settings
    await page.click('.ai-tabs button:has-text("Settings")');
    const card = page.locator('.ai-card:has(.ai-card-h b:text-is("Google Gemini"))');
    await card.locator('input[type="password"]').fill("wrong-key");
    await card.locator('button:has-text("Connect")').click();
    await page.waitForSelector('.ai-card:has(.ai-card-h b:text-is("Google Gemini")) .ai-err:not([hidden])', { timeout: 10000 });
    ok(!(await page.evaluate(() => localStorage.getItem("qc.ai.keys") || "")).includes("wrong-key"), "a key the provider refuses is reported at Connect, and not kept");
    await card.locator('input[type="password"]').fill("test-google-key");
    await card.locator('button:has-text("Connect")').click();
    await page.waitForTimeout(600);
    // by default a key is kept for this tab only, never on the device (OWASP A04)
    ok(!(await page.evaluate(() => localStorage.getItem("qc.ai.keys") || "")).includes("test-google-key") && (await page.evaluate(() => sessionStorage.getItem("qc.ai.keys") || "")).includes("test-google-key"), "a key is kept for this tab only unless the user asks to keep it on the device");
    // Amazon Bedrock: access key, region Paris, Connect
    const aws = page.locator(".ai-card.aws");
    await aws.locator('.ai-field:has-text("Access key ID") input').fill("AKIATESTKEY");
    await aws.locator('.ai-field:has-text("Secret access key") input').fill("testsecret0123456789testsecret0123456789");
    await aws.locator('select[aria-label="Region"]').selectOption("eu-west-3");
    await aws.locator('label.check input[type="checkbox"]').check();          // keep it on this device (the job must survive a reload)
    await aws.locator('button:has-text("Connect")').click();
    await page.waitForSelector(".ai-card.aws .ai-caps", { timeout: 15000 });
    const capsText = (await page.locator(".ai-card.aws .ai-caps").innerText()).replace(/\n/g, " ");
    ok(/1 models/.test(capsText) && /Luma Ray 2 \(us-west-2\)/.test(capsText) && /Stability Core \(us-west-2\)/.test(capsText) && /Polly \(neural\)/.test(capsText), `Bedrock connected in Paris: what it offers is listed (${capsText})`);
    ok(B.signed > 3 && B.unsigned === 0, `every AWS request is signed in the page (${B.signed} signed)`);
    ok((await page.evaluate(() => JSON.parse(localStorage.getItem("qc.ai.aws")))).region === "eu-west-3", "the region is kept");
    await page.click('.ai-tabs button:has-text("Create")');
    await page.waitForTimeout(300);
    const opts = await page.locator('.ai-body select[aria-label="Model"] option:not([disabled])').allTextContents();
    ok(opts.some((o) => /Gemini Omni/.test(o)) && opts.some((o) => /Luma Ray 2/.test(o)), `video models of Google and Bedrock offered (${opts.join(" | ")})`);

    // 2. Google: text to video
    await page.selectOption('.ai-body select[aria-label="Model"]', "google/gemini-omni-1.2-flash");
    await page.waitForTimeout(200);
    await page.fill(".ai-body textarea.ai-prompt", "A paper boat on a lake at sunrise");
    G.pending.add("v1_1");
    await page.click(".ai-go");
    ok(await waitFor(() => window.QC.p.clips.some((c) => c.type === "video")), "a placeholder clip is on the timeline at once");
    let cl = (await clips()).find((c) => c.type === "video");
    await page.waitForTimeout(300);
    ok(cl.pending && cl.dur === 8, `placeholder: pending, 8 s as asked (${JSON.stringify(cl)})`);
    ok(await clipEl(cl.id).evaluate((e) => e.classList.contains("loading") && e.classList.contains("ai-wait") && !!e.querySelector(".spin")), "the placeholder shows a spinner (" + await clipEl(cl.id).evaluate((e) => e.className + " spin=" + !!e.querySelector(".spin")) + ")");
    const g1 = G.posts[0];
    ok(g1 && g1.key === "test-google-key" && g1.body.model === "gemini-omni-1.2-flash" && g1.body.response_format.type === "video" && g1.body.response_format.duration === "8s" && g1.body.response_format.aspect_ratio === "16:9" && g1.body.generation_config.video_config.task === "text_to_video" && g1.body.input.at(-1).text === "A paper boat on a lake at sunrise", `the request is Google's documented shape (${JSON.stringify(g1 && g1.body).slice(0, 200)})`);
    // the job survives a reload
    await page.waitForTimeout(800);
    await page.reload();
    await page.waitForFunction(() => window.QC && window.QC.p && window.QC.p.clips.length >= 1, null, { timeout: 15000 });
    const before = G.gets;
    await page.waitForTimeout(4500);
    ok(G.gets > before, `after a reload the job is checked again (${G.gets - before} checks)`);
    G.pending.delete("v1_1");
    ok(await waitFor(() => { const m = window.QC.p.media.find((x) => x.ai && x.ai.provider === "google"); return m && !m.pending && window.QC.pool.get(m.id); }, 25000), "the result fills the placeholder");
    cl = (await clips()).find((c) => c.type === "video");
    const fixtureLen = await S(() => window.QC.p.media.find((x) => x.ai && x.ai.provider === "google").duration);
    ok(!cl.pending && cl.ai === "google" && Math.abs(cl.dur - fixtureLen) < 0.05 && cl.dur < 8, `the clip now has the video's own length (${cl.dur} s, file ${fixtureLen.toFixed(2)} s)`);
    ok(await waitFor((id) => { const e = document.querySelector(`.clip[data-clip="${id}"]`); return e && !e.querySelector(".spin"); }, 8000, cl.id), "no spinner once ready");
    await page.click('#tabs [data-tab="ai"]');
    await page.waitForTimeout(300);
    ok(/Ready/.test(await page.locator(".ai-job").first().textContent()), "the job list says Ready");

    // 3. a failure, then Try again
    G.mode = "fail";
    await page.fill(".ai-body textarea.ai-prompt", "Something the filter refuses");
    await page.click(".ai-go");
    ok(await waitFor(() => window.QC.p.media.some((m) => m.failed)), "a failed job marks its clip");
    await page.waitForTimeout(400);
    const failedClip = (await clips()).find((c) => c.failed);
    ok(failedClip && await clipEl(failedClip.id).evaluate((e) => e.classList.contains("missing")), "the failed clip shows a warning instead of a spinner");
    ok(/blocked by the safety filter/.test(await page.locator(".ai-job.failed").first().textContent()), "the job says why it failed");
    G.mode = "ok";
    await page.locator('.ai-job.failed button:has-text("Try again")').first().click();
    ok(await waitFor(() => !window.QC.p.media.some((m) => m.failed || m.pending), 25000), "Try again makes it");

    // 4. change a clip Google made: it edits its own copy
    const first = (await clips()).find((c) => c.ai === "google");
    await S((id) => { window.QC.sel.clear(); window.QC.sel.add(id); window.QC.ev.emit("select"); }, first.id);
    await page.waitForTimeout(300);
    await page.selectOption(".ai-clip select", "change");
    await page.waitForTimeout(200);
    await page.fill(".ai-body textarea.ai-prompt", "Make it night");
    const nPosts = G.posts.length;
    await page.click(".ai-go");
    ok(await waitFor((n) => window.QC && true, 2000, nPosts), "");
    log.pop();
    await page.waitForTimeout(1500);
    const edit = G.posts[nPosts];
    ok(edit && edit.body.previous_interaction_id === "v1_1" && edit.body.generation_config.video_config.task === "edit" && !edit.body.input.some((i) => i.type === "video"), `Google edits its own video without an upload (${JSON.stringify(edit && { prev: edit.body.previous_interaction_id, task: edit.body.generation_config.video_config.task })})`);
    ok(await waitFor(() => !window.QC.p.media.some((m) => m.pending), 25000), "the changed version arrives");
    const after = await clips();
    const changed = after.find((c) => c.type === "video" && c.id !== first.id && c.start === first.start && c.track !== first.track);
    ok(!!changed, "it is placed on a track above the original");

    // 5. storyboard with continuity: shot 2 starts from the last frame of shot 1
    await page.click('.ai-tabs button:has-text("Storyboard")');
    await page.waitForTimeout(300);
    const shotsTA = page.locator(".ai-shots textarea");
    await shotsTA.nth(0).fill("Wide shot of a lighthouse at dawn");
    await shotsTA.nth(1).fill("Close-up of the lighthouse lamp turning");
    await page.locator('.ai-shots li >> nth=2').locator("button.ico").last().click();
    await page.waitForTimeout(200);
    await page.selectOption('.ai-body select[aria-label="Model"]', "google/gemini-omni-1.2-flash");
    await page.waitForTimeout(200);
    const sbStart = G.posts.length;
    G.pending.add("v1_" + (sbStart + 1));
    await page.click('.ai-go:has-text("Make the video")');
    await page.waitForTimeout(2500);
    ok(G.posts.length === sbStart + 1, `shot 2 waits for shot 1 (${G.posts.length - sbStart} request sent)`);
    G.pending.clear();
    ok(await waitFor((n) => true, 100), ""); log.pop();
    const sent2 = await (async () => { const t0 = Date.now(); while (Date.now() - t0 < 25000) { if (G.posts.length >= sbStart + 2) return true; await page.waitForTimeout(200); } return false; })();
    ok(sent2 && G.posts[sbStart + 1].body.input.some((i) => i.type === "image") && G.posts[sbStart + 1].body.generation_config.video_config.task === "image_to_video", "shot 2 starts from a picture (the last frame of shot 1)");
    ok(await waitFor(() => !window.QC.p.media.some((m) => m.pending), 25000), "both shots arrive");
    const sb = (await clips()).filter((c) => c.type === "video").slice(-2);
    ok(sb.length === 2 && sb[0].track === sb[1].track && Math.abs(sb[1].start - (sb[0].start + sb[0].dur)) < 0.01 && sb[1].tr === "fade", `the shots follow each other with no gap on their own track, with the transition (${JSON.stringify(sb.map((c) => [c.start, c.dur, c.tr]))})`);

    // 6. fal: change an imported clip (uploaded to fal storage first)
    await page.click('.ai-tabs button:has-text("Settings")');
    const fcard = page.locator('.ai-card:has(.ai-card-h b:text-is("fal.ai"))');
    await fcard.locator('input[type="password"]').fill("test-fal-key");
    await fcard.locator('button:has-text("Connect")').click();
    await page.waitForTimeout(600);
    await S(() => { window.QC.t = 30; window.QC.ev.emit("time", 30); });
    await page.click('#tabs [data-tab="media"]');
    await page.setInputFiles("#fileMedia", [FX + "dark.mp4"]);
    await waitFor(() => window.QC.p.media.some((m) => /dark/.test(m.name)));
    await page.waitForTimeout(800);
    // from the library onto the timeline
    const imported = await S(async () => { const m = window.QC.p.media.find((x) => /dark/.test(x.name)); let c = window.QC.p.clips.find((x) => x.media === m.id); if (!c) { const P = await import(new URL("js/panels.js", document.baseURI).href); c = P.addMedia(m, 40, null); } return c && c.id; });
    await page.click('#tabs [data-tab="ai"]');
    ok(!!imported, "an imported clip to change");
    if (imported) {
      await S((id) => { window.QC.sel.clear(); window.QC.sel.add(id); window.QC.ev.emit("select"); }, imported);
      await page.click('.ai-tabs button:has-text("Create")');
      await page.waitForTimeout(300);
      await page.selectOption(".ai-clip select", "change");
      await page.waitForTimeout(200);
      await page.selectOption('.ai-body select[aria-label="Model"]', "fal/fal-ai/kling-video/o3/pro/video-to-video/edit");
      await page.waitForTimeout(200);
      await page.fill(".ai-body textarea.ai-prompt", "Turn it into a watercolour");
      await page.click(".ai-go");
      ok(await waitFor(() => !window.QC.p.media.some((m) => m.pending) && window.QC.p.media.filter((m) => m.ai && m.ai.provider === "fal").length === 1, 40000), "the fal result arrives");
      const sub = F.submit[0];
      ok(F.init === 1 && F.put === 1 && F.putSize > 1000, `the clip was uploaded to fal storage (${F.putSize} bytes)`);
      ok(sub && /fal-ai\/kling-video\/o3\/pro\/video-to-video\/edit$/.test(sub.url) && sub.body.video_url === "https://v3b.fal.media/files/abc.mp4" && sub.body.prompt === "Turn it into a watercolour", `fal got the model, prompt and uploaded clip (${JSON.stringify(sub && sub.body).slice(0, 160)})`);
      ok(F.auth === "Key test-fal-key", "fal's key is sent as 'Key …'");
    }

    // 7. Amazon Bedrock: Luma Ray 2 from the frame at the playhead (made in us-west-2)
    await page.click('.ai-tabs button:has-text("Create")');
    await S(() => { window.QC.sel.clear(); window.QC.ev.emit("select"); });
    await page.waitForTimeout(300);
    await page.selectOption('.ai-body select[aria-label="Model"]', "bedrock/luma.ray-v2:0");
    await page.waitForTimeout(200);
    await page.selectOption('.ai-row:has-text("Start from") select', "playhead");
    await page.waitForTimeout(200);
    await page.fill(".ai-body textarea.ai-prompt", "The camera rises above the lake");
    await page.click(".ai-go");
    ok(await waitFor(() => window.QC.p.media.some((m) => m.ai && m.ai.provider === "bedrock" && !m.pending), 30000), "the Bedrock video arrives");
    const mi = B.start && B.start.modelInput;
    ok(B.start && B.start.modelId === "luma.ray-v2:0" && B.start.region === "us-west-2" && mi.duration === "5s" && mi.resolution === "720p" && mi.aspect_ratio === "16:9" && mi.keyframes.frame0.source.type === "base64" && mi.keyframes.frame0.source.media_type === "image/jpeg" && mi.keyframes.frame0.source.data.length > 1000, `Luma Ray 2 got the documented body (${JSON.stringify(mi && { ...mi, keyframes: mi.keyframes && Object.keys(mi.keyframes) })})`);
    ok(B.start.outputDataConfig.s3OutputDataConfig.s3Uri === "s3://quickclips-123456789012-us-west-2/quickclips/", `written to the account's video bucket (${B.start.outputDataConfig.s3OutputDataConfig.s3Uri})`);
    const setup = B.relayed.map((r) => r.method + " " + new URL(r.url).search);
    ok(B.relayed.length >= 4 && B.relayed.every((r) => r.signed && !r.secret && /quickclips-123456789012-us-west-2\.s3\.us-west-2/.test(r.url)) && setup.some((x) => /cors/.test(x)) && setup.some((x) => /lifecycle/.test(x)), `the bucket was set up through the relay, signed, without the secret (${setup.join(", ")})`);
    ok(B.relayed.filter((r) => !r.create).every((r) => r.owner === "123456789012") && B.start.outputDataConfig.s3OutputDataConfig.bucketOwner === "123456789012", `every S3 call names the bucket's owner, and so does Bedrock's output (${B.relayed.map((r) => r.owner || "-").join(",")})`);
    ok(B.getPath === "/async-invoke/" + encodeURIComponent("arn:aws:bedrock:us-west-2:123456789012:async-invoke/abc123def456") && B.listPrefix === "quickclips/abc123def456/", `the job is followed and its video read from its own folder (${B.listPrefix})`);

    // 8. the assistant (OpenAI Responses) edits the video; one Undo takes it back
    await page.click('.ai-tabs button:has-text("Settings")');
    const ocard = page.locator('.ai-card:has(.ai-card-h b:text-is("OpenAI"))');
    await ocard.locator('input[type="password"]').fill("test-openai-key");
    await ocard.locator('button:has-text("Connect")').click();
    await page.waitForTimeout(600);
    await page.click('.ai-tabs button:has-text("Assistant")');
    await page.waitForTimeout(300);
    await page.selectOption('.ai-body select[aria-label="Model"]', "openai/gpt-6.2-astra");
    await page.waitForTimeout(200);
    const nText = (await clips()).filter((c) => c.type === "text").length;
    await page.fill(".ai-body textarea.ai-prompt", "Add a title");
    await page.keyboard.press("Enter");
    ok(await waitFor(() => [...document.querySelectorAll(".ai-chat .msg.a")].some((e) => /Added the title/.test(e.textContent)), 15000), "the assistant answers");
    const withText = await clips();
    ok(withText.filter((c) => c.type === "text").length === nText + 1 && withText.some((c) => c.text === "Made by the assistant"), "its tool call added the title");
    ok(O.calls === 2 && O.last.input.some((i) => i.type === "function_call_output" && i.call_id === "call_1") && O.last.tools.some((t) => t.name === "add_text" && t.type === "function"), "the tool result went back as Responses function_call_output");
    log.push("info history: " + await S(() => JSON.stringify({ open: !!window.QC.history.open, last: window.QC.history.undo$.slice(-4).map((x) => x.label) })));
    await page.click("#btnUndo");
    await page.waitForTimeout(400);
    ok((await clips()).filter((c) => c.type === "text").length === nText, "one Undo takes back the assistant's reply");

    // 9. the project's texts never go into the system prompt (they are data, returned by get_timeline)
    const named = await S(() => window.QC.p.clips.map((c) => ({ name: c.name })).find((c) => c.name && c.name.length > 4));
    ok(named && O.sys.length > 100 && !O.sys.includes(named.name), `clip names are not in the system prompt (${named && named.name})`);
    // 10. a paid generation asked by the assistant waits for the user; Cancel starts nothing (OWASP LLM10, ASI09)
    O.mode = "paid";
    const jobs0 = F.submit.length;
    await page.fill(".ai-body textarea.ai-prompt", "Make a video of the sea");
    await page.keyboard.press("Enter");
    ok(await waitFor(() => [...document.querySelectorAll("dialog[open]")].some((d) => /Start this AI generation/.test(d.textContent) && /drone shot over the sea/.test(d.textContent)), 15000), "the assistant's paid generation asks the user first, showing the prompt");
    await page.click('dialog[open] button:has-text("Cancel")');
    ok(await waitFor(() => [...document.querySelectorAll(".ai-chat .msg.a")].some((e) => /Done \(paid\)/.test(e.textContent)), 15000), "after Cancel the assistant answers");
    ok(F.submit.length === jobs0 && /did not start/.test(JSON.stringify(O.result || {})), `Cancel: nothing was sent to the provider (${F.submit.length - jobs0} jobs)`);
    // 11. values from the model are checked: a huge scale is bounded, a colour that is not one is refused, unknown effects dropped
    O.mode = "bad"; O.clipId = (await clips()).find((c) => c.type === "video" || c.type === "image").id;
    await page.fill(".ai-body textarea.ai-prompt", "Make it bigger");
    await page.keyboard.press("Enter");
    ok(await waitFor(() => [...document.querySelectorAll(".ai-chat .msg.a")].some((e) => /Done \(bad\)/.test(e.textContent)), 15000), "the assistant answers");
    const cb = await S((id) => { const c = window.QC.p.clips.find((x) => x.id === id); return { scale: c.scale, color: c.color, fx: c.fx, opacity: c.opacity }; }, O.clipId);
    ok(cb.scale === 20 && cb.color !== "red;background:url(x)" && !(cb.fx && "evil" in cb.fx) && (!cb.fx || cb.fx.blur <= 1000) && cb.opacity !== "lots", `tool values are checked (scale ${cb.scale}, fx ${JSON.stringify(cb.fx)})`);
    ok(errors.length === 0, `no page errors (${errors.join(" | ")})`);
  } catch (e) { ok(false, "exception: " + e.message.split("\n")[0]); }
  console.log(`== ${label}\n` + log.join("\n"));
  await browser.close();
}
console.log(failed ? `\n${failed} FAILED` : "\nai: all checks passed");
process.exit(failed ? 1 : 0);
