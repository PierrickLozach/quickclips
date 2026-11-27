// Quickcli.ps - Amazon Bedrock for real, from a browser page, with AWS keys from the environment
// (never stored: a fresh browser profile). Free or near-free calls only: STS, model lists, the video
// bucket set-up (S3, through the relay), reading a video back from S3, the assistant (a few tokens),
// a short Polly voice-over, and a picture request refused on purpose (no image is made).
// Run: eval "$(aws configure export-credentials --format env)"; QC_APP=http://127.0.0.1:8787/app/ node aws-live.pw.mjs [chrome|firefox|webkit]
import { chromium, firefox, webkit } from "playwright";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
const APP = process.env.QC_APP || "http://127.0.0.1:8787/app/";
const which = process.argv[2] || "chrome";
const K = { id: process.env.AWS_ACCESS_KEY_ID, secret: process.env.AWS_SECRET_ACCESS_KEY, token: process.env.AWS_SESSION_TOKEN || "" };
if (!K.id) { console.log("no AWS keys in the environment"); process.exit(0); }
const L = { chrome: () => chromium.launch({ channel: "chrome" }), firefox: () => firefox.launch(), webkit: () => webkit.launch() }[which];
let failed = 0;
const ok = (c, m) => { console.log((c ? "ok   " : "FAIL ") + m); if (!c) failed++; };
const b = await L();
const p = await (await b.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
const errors = []; p.on("pageerror", (e) => errors.push(e.message));
try {
  await p.goto(APP + "?lang=en");
  await p.click(".size >> nth=0");
  await p.click('#tabs [data-tab="ai"]');
  await p.click('.ai-tabs button:has-text("Settings")');
  const card = p.locator(".ai-card.aws");
  await card.locator('.ai-field:has-text("Access key ID") input').fill(K.id);
  await card.locator('.ai-field:has-text("Secret access key") input').fill(K.secret);
  if (K.token) { await card.locator("summary").first().click(); await card.locator('.ai-field:has-text("Session token") input').fill(K.token); }
  await card.locator('select[aria-label="Region"]').selectOption("eu-west-3");
  // a wrong secret first: the error says so, nothing is kept
  await card.locator('.ai-field:has-text("Secret access key") input').fill(K.secret.slice(0, -2) + "xx");
  await card.locator('button:has-text("Connect")').click();
  await p.waitForSelector(".ai-card.aws .ai-err:not([hidden])", { timeout: 20000 });
  ok(/refused|signature/i.test(await p.locator(".ai-card.aws .ai-err").textContent()), `a wrong secret is reported: "${(await p.locator(".ai-card.aws .ai-err").textContent()).slice(0, 80)}…"`);
  ok(!(await p.evaluate(() => localStorage.getItem("qc.ai.aws"))), "…and not kept");
  await card.locator('.ai-field:has-text("Secret access key") input').fill(K.secret);
  await card.locator('button:has-text("Connect")').click();
  await p.waitForSelector(".ai-card.aws .ai-caps", { timeout: 90000 });
  const caps = await p.locator(".ai-card.aws .ai-caps").innerText();
  console.log("     " + caps.replace(/\n/g, " | "));
  ok(/Assistant\s*\|?\s*\d+ models/.test(caps.replace(/\n/g, " | ")) || /\d+ models/.test(caps), "the assistant models of Paris are found");
  ok(/Luma Ray 2 \(us-west-2\)/.test(caps), "videos: Luma Ray 2, made in us-west-2 (not in Paris)");
  ok(/Stability Ultra, Core, SD 3.5 Large \(us-west-2\)/.test(caps), "pictures: Stability (us-west-2)");
  ok(/Polly/.test(caps), "voice-overs: Amazon Polly");
  const acct = await p.evaluate(() => JSON.parse(localStorage.getItem("qc.ai.aws")).account);
  ok(/^\d{12}$/.test(acct), `connected as account ${acct}`);
  // the video bucket: made / allowed for this page, through the relay, without the secret leaving the page
  const relayed = [];
  p.on("request", (r) => { if (r.url().includes("/api/relay")) relayed.push({ url: decodeURIComponent(r.url()), auth: r.headers().authorization || "" }); });
  const bucket = await p.evaluate(async () => { localStorage.removeItem("qc.aws.bucket.x"); const A = await import(new URL("js/ai/aws.js", document.baseURI).href); for (const k of Object.keys(localStorage)) if (k.startsWith("qc.aws.bucket.")) localStorage.removeItem(k); return A.videoBucket("us-west-2"); });
  ok(bucket === `quickclips-${acct}-us-west-2`, `video bucket ready: ${bucket}`);
  ok(relayed.length >= 2 && relayed.every((r) => /^AWS4-HMAC-SHA256 Credential=/.test(r.auth) && !r.auth.includes(K.secret)), `set-up requests went through the relay, signed, without the secret (${relayed.length})`);
  const cors = JSON.parse(execFileSync("aws", ["s3api", "get-bucket-cors", "--bucket", bucket, "--region", "us-west-2"], { encoding: "utf8" }));
  ok(cors.CORSRules[0].AllowedOrigins.includes(new URL(APP).origin), "the bucket lets the editor's pages read it");
  const life = JSON.parse(execFileSync("aws", ["s3api", "get-bucket-lifecycle-configuration", "--bucket", bucket, "--region", "us-west-2"], { encoding: "utf8" }));
  ok(life.Rules.some((r) => r.Expiration && r.Expiration.Days === 7), "files in it expire after 7 days");
  // a video in it, read back the way a Bedrock result is (list, then get, straight from S3)
  const inv = "qctest" + Date.now().toString(36);
  execFileSync("aws", ["s3", "cp", new URL("../fixtures/count.mp4", import.meta.url).pathname, `s3://${bucket}/quickclips/${inv}/output.mp4`, "--region", "us-west-2", "--only-show-errors"]);
  const before = relayed.length;
  const size = await p.evaluate(async ([b, inv]) => { const A = await import(new URL("js/ai/aws.js", document.baseURI).href); const blob = await A.readVideo("us-west-2", `s3://${b}/quickclips/`, `arn:aws:bedrock:us-west-2:1:async-invoke/${inv}`); return blob.size; }, [bucket, inv]);
  ok(size === fs.statSync(new URL("../fixtures/count.mp4", import.meta.url)).size, `a video is read back from S3 (${size} bytes)`);
  ok(relayed.length === before, `…directly from S3, not through the relay (${relayed.length - before} relayed)`);
  execFileSync("aws", ["s3", "rm", `s3://${bucket}/quickclips/${inv}/`, "--recursive", "--region", "us-west-2", "--only-show-errors"]);
  // a picture request with a wrong option: Bedrock answers (signing and CORS of /invoke), nothing is made
  const inv2 = await p.evaluate(async () => { const A = await import(new URL("js/ai/aws.js", document.baseURI).href); try { await A.aws("bedrock-runtime", "/model/" + A.uriEncode("stability.stable-image-core-v1:1") + "/invoke", { method: "POST", region: "us-west-2", headers: { "content-type": "application/json", accept: "application/json" }, body: JSON.stringify({ prompt: "x", aspect_ratio: "7:3" }) }); return "made"; } catch (e) { return e.code + ": " + e.message; } });
  ok(/Validation|Malformed/i.test(inv2), `picture endpoint reached and signed (Bedrock refused the wrong option: ${inv2.slice(0, 90)})`);
  // the assistant, in Paris
  await p.click('.ai-tabs button:has-text("Assistant")');
  await p.waitForSelector('.ai-body select[aria-label="Model"]');
  const chatModels = await p.locator('.ai-body select[aria-label="Model"] option:not([disabled])').allTextContents();
  const haiku = (await p.locator('.ai-body select[aria-label="Model"] option:not([disabled])').evaluateAll((os) => os.map((o) => o.value))).find((v) => /haiku|nova/.test(v));
  if (haiku) await p.selectOption('.ai-body select[aria-label="Model"]', haiku);
  await p.fill(".ai-body textarea.ai-prompt", "Add a title 'Bonjour Paris' at 0 seconds for 2 seconds.");
  await p.click('.ai-body button:has-text("Send")');
  await p.waitForFunction(() => window.QC.p.clips.some((c) => c.type === "text"), null, { timeout: 90000 });
  const t = await p.evaluate(() => window.QC.p.clips.find((c) => c.type === "text").text);
  ok(/Bonjour Paris/.test(t), `the assistant (${haiku}, eu-west-3) added the title "${t}" (${chatModels.length} models offered)`);
  // a voice-over (Polly, Paris)
  await p.click('.ai-tabs button:has-text("Create")');
  await p.click('.ai-kinds button >> nth=2');
  await p.fill(".ai-body textarea.ai-prompt", "Bonjour.");
  await p.click(".ai-go");
  await p.waitForFunction(() => window.QC.p.media.some((m) => m.type === "audio" && !m.pending && window.QC.pool.get(m.id)), null, { timeout: 60000 });
  const voice = await p.evaluate(() => { const m = window.QC.p.media.find((x) => x.type === "audio"); return `${m.duration.toFixed(2)} s`; });
  ok(true, `a voice-over from Amazon Polly in Paris (${voice})`);
  ok(errors.length === 0, `no page errors (${errors.join(" | ")})`);
} catch (e) { ok(false, "exception: " + e.message.split("\n")[0]); }
await b.close();
console.log(failed ? `\n${failed} FAILED` : "\naws-live: all checks passed");
process.exit(failed ? 1 : 0);
