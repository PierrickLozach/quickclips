#!/usr/bin/env node
/* Quickcli.ps AI bridge - a small server that runs on your own computer, so that the editor (a web
 * page) can use:
 *   - Amazon Bedrock with your local AWS configuration (~/.aws: profiles, SSO, environment), for
 *     video (Luma Ray), pictures (Stability) and the assistant (Claude, Nova), and Amazon Polly
 *     for voice-overs;
 *   - other AI providers with API keys kept in a file on this computer instead of in the browser,
 *     and providers whose API cannot be called from a web page.
 *
 * It listens on 127.0.0.1 only, answers only pages of the allowed origins, and only requests that
 * carry its pairing token. Your videos are not sent anywhere by the bridge: it only forwards what
 * the editor asks a provider for (a prompt, and the frames or clip you chose to send).
 *
 *   node bridge.mjs [--port 8977] [--profile name] [--region us-west-2] [--origin https://…]
 *
 * Configuration: ~/.quickclips/bridge.json (created on first run, readable by you only). */
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { Readable } from "node:stream";

const VERSION = "1.0.0";
const DIR = path.join(os.homedir(), ".quickclips");
const FILE = path.join(DIR, "bridge.json");
const DEFAULT_ORIGINS = ["https://quickclips.pierrick35.workers.dev", "https://quickcli.ps", "https://www.quickcli.ps"];

/* ------------------------------------------------------------------ configuration */
function args() {
  const a = process.argv.slice(2), o = {};
  for (let i = 0; i < a.length; i++) {
    const m = a[i].match(/^--([\w-]+)(?:=(.*))?$/);
    if (!m) continue;
    const v = m[2] !== undefined ? m[2] : a[i + 1] && !a[i + 1].startsWith("--") ? a[++i] : "true";
    (o[m[1]] = o[m[1]] ? [].concat(o[m[1]], v) : v);
  }
  return o;
}
function loadConfig() {
  let c = {};
  try { c = JSON.parse(fs.readFileSync(FILE, "utf8")); } catch (e) { if (e.code !== "ENOENT") { console.error(`Cannot read ${FILE}: ${e.message}`); process.exit(1); } }
  const fresh = !c.token;
  c.token ||= crypto.randomBytes(24).toString("base64url");
  c.port ||= 8977;
  c.origins ||= DEFAULT_ORIGINS;
  c.aws ||= {};
  c.aws.region ||= "us-west-2";
  c.keys ||= {};
  if (fresh) saveConfig(c);
  return c;
}
function saveConfig(c) {
  fs.mkdirSync(DIR, { recursive: true, mode: 0o700 });
  fs.writeFileSync(FILE, JSON.stringify(c, null, 2) + "\n", { mode: 0o600 });
  try { fs.chmodSync(FILE, 0o600); } catch (e) {}
}
const A = args();
const cfg = loadConfig();
if (A.port) cfg.port = +A.port;
if (A.profile) cfg.aws.profile = A.profile;
if (A.region) cfg.aws.region = A.region;
if (A.origin) cfg.origins = [...new Set([...cfg.origins, ...[].concat(A.origin)])];
if (A["new-token"]) { cfg.token = crypto.randomBytes(24).toString("base64url"); saveConfig(cfg); }

/* ------------------------------------------------------------------ providers reached through the bridge */
// base URL, how the key is sent, environment variable that may hold it
const PROVIDERS = {
  openai: { base: "https://api.openai.com", env: ["OPENAI_API_KEY"], auth: (k) => ({ authorization: `Bearer ${k}` }) },
  google: { base: "https://generativelanguage.googleapis.com", env: ["GEMINI_API_KEY", "GOOGLE_API_KEY"], auth: (k) => ({ "x-goog-api-key": k }) },
  anthropic: { base: "https://api.anthropic.com", env: ["ANTHROPIC_API_KEY"], auth: (k) => ({ "x-api-key": k }) },
  runway: { base: "https://api.dev.runwayml.com", env: ["RUNWAYML_API_SECRET", "RUNWAY_API_KEY"], auth: (k) => ({ authorization: `Bearer ${k}` }) },
  luma: { base: "https://agents.lumalabs.ai", env: ["LUMAAI_API_KEY", "LUMA_API_KEY"], auth: (k) => ({ authorization: `Bearer ${k}` }) },
  fal: { base: "https://queue.fal.run", env: ["FAL_KEY"], auth: (k) => ({ authorization: `Key ${k}` }) },
  "fal-rest": { base: "https://rest.fal.ai", env: ["FAL_KEY"], key: "fal", auth: (k) => ({ authorization: `Key ${k}` }) },
  replicate: { base: "https://api.replicate.com", env: ["REPLICATE_API_TOKEN"], auth: (k) => ({ authorization: `Bearer ${k}` }) },
};
const keyOf = (id) => { const p = PROVIDERS[id], k = p.key || id; return cfg.keys[k] || p.env.map((e) => process.env[e]).find(Boolean) || ""; };

/* ------------------------------------------------------------------ AWS (loaded on first use) */
let awsMods = null;
async function aws() {
  if (!awsMods) {
    const [br, brc, s3, polly, sts, cred] = await Promise.all([
      import("@aws-sdk/client-bedrock-runtime"), import("@aws-sdk/client-bedrock"), import("@aws-sdk/client-s3"),
      import("@aws-sdk/client-polly"), import("@aws-sdk/client-sts"), import("@aws-sdk/credential-providers"),
    ]).catch((e) => { throw httpError(500, `The AWS SDK is not installed next to the bridge (run "npm install" in its folder): ${e.message}`); });
    awsMods = { br, brc, s3, polly, sts, cred, clients: new Map() };
  }
  return awsMods;
}
async function client(kind, region) {
  const m = await aws();
  region ||= cfg.aws.region;
  const key = kind + "@" + region + "@" + (cfg.aws.profile || "");
  if (!m.clients.has(key)) {
    const credentials = m.cred.fromNodeProviderChain(cfg.aws.profile ? { profile: cfg.aws.profile } : {});
    const C = { runtime: m.br.BedrockRuntimeClient, bedrock: m.brc.BedrockClient, s3: m.s3.S3Client, polly: m.polly.PollyClient, sts: m.sts.STSClient }[kind];
    m.clients.set(key, new C({ region, credentials }));
  }
  return m.clients.get(key);
}
async function account() {
  const m = await aws();
  const r = await (await client("sts")).send(new m.sts.GetCallerIdentityCommand({}));
  return { account: r.Account, arn: r.Arn };
}
/** The bucket Bedrock writes videos to, in the region asked (one per region). */
async function bucketFor(region, create = false) {
  region ||= cfg.aws.region;
  cfg.aws.buckets ||= {};
  if (cfg.aws.buckets[region]) return cfg.aws.buckets[region];
  if (!create) throw httpError(409, `Bedrock writes videos to an S3 bucket, and none is set for ${region} yet. In the editor, open AI > Settings > Amazon Bedrock and press "Set up", or add "aws": {"buckets": {"${region}": "your-bucket"}} to ${FILE}.`, "needs_setup");
  const m = await aws();
  const { account: acct } = await account();
  const name = `quickclips-${acct}-${region}`;
  const s3 = await client("s3", region);
  try {
    await s3.send(new m.s3.CreateBucketCommand({ Bucket: name, ...(region === "us-east-1" ? {} : { CreateBucketConfiguration: { LocationConstraint: region } }) }));
    await s3.send(new m.s3.PutPublicAccessBlockCommand({ Bucket: name, PublicAccessBlockConfiguration: { BlockPublicAcls: true, IgnorePublicAcls: true, BlockPublicPolicy: true, RestrictPublicBuckets: true } }));
    // generated videos are copied into the browser right away: S3 keeps them for 7 days only
    await s3.send(new m.s3.PutBucketLifecycleConfigurationCommand({ Bucket: name, LifecycleConfiguration: { Rules: [{ ID: "quickclips-expire", Status: "Enabled", Filter: { Prefix: "" }, Expiration: { Days: 7 } }] } }));
  } catch (e) {
    if (!/BucketAlreadyOwnedByYou/.test(e.name || e.message)) throw e;
  }
  cfg.aws.buckets[region] = name;
  saveConfig(cfg);
  return name;
}
const parseS3 = (uri) => { const m = String(uri).match(/^s3:\/\/([^/]+)\/?(.*)$/); if (!m) throw httpError(400, "Not an s3:// address"); return { Bucket: m[1], Key: m[2] }; };

/* ------------------------------------------------------------------ HTTP helpers */
function httpError(status, message, code) { const e = new Error(message); e.status = status; e.code = code; return e; }
async function body(req, limit = 512 * 1024 * 1024) {
  const chunks = []; let n = 0;
  for await (const c of req) { n += c.length; if (n > limit) throw httpError(413, "Request too large"); chunks.push(c); }
  return Buffer.concat(chunks);
}
const json = async (req) => { const b = await body(req, 300 * 1024 * 1024); if (!b.length) return {}; try { return JSON.parse(b.toString("utf8")); } catch (e) { throw httpError(400, "Invalid JSON"); } };
function send(res, status, data, headers = {}) {
  const b = Buffer.from(JSON.stringify(data));
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "content-length": b.length, ...headers });
  res.end(b);
}
function originOk(origin) {
  if (!origin) return false;
  if (origin === `http://127.0.0.1:${cfg.port}` || origin === `http://localhost:${cfg.port}`) return true;    // the editor served by the bridge
  if (cfg.origins.includes(origin)) return true;
  return /^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(origin);       // the editor served on this computer
}
function cors(req, res) {
  const o = req.headers.origin;
  // the editor served by the bridge: browsers send no Origin on same-origin GETs, but mark them
  if (!o && req.headers["sec-fetch-site"] === "same-origin" && /^(127\.0\.0\.1|localhost):\d+$/.test(req.headers.host || "")) return true;
  if (!originOk(o)) return false;
  res.setHeader("access-control-allow-origin", o);
  res.setHeader("vary", "origin");
  res.setHeader("access-control-allow-headers", "authorization, content-type, x-qc-token, x-qc-upstream-headers");
  res.setHeader("access-control-allow-methods", "GET, POST, PUT, DELETE, OPTIONS");
  res.setHeader("access-control-expose-headers", "content-type, content-length, x-qc-status");
  res.setHeader("access-control-max-age", "600");
  // Chrome's Private/Local Network Access: a public page may reach this computer once allowed
  if (req.headers["access-control-request-private-network"]) res.setHeader("access-control-allow-private-network", "true");
  return true;
}
const tokenOk = (req) => {
  const t = req.headers["x-qc-token"] || "";
  const a = Buffer.from(String(t)), b = Buffer.from(cfg.token);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};
/** Public https addresses only (results of providers); never this computer or a private network. */
function publicHttps(u) {
  let url; try { url = new URL(u); } catch (e) { return null; }
  if (url.protocol !== "https:") return null;
  const h = url.hostname;
  if (/^(localhost|.*\.local|.*\.internal)$/i.test(h) || /^(127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|0\.|\[)/.test(h)) return null;
  return url;
}

/* ------------------------------------------------------------------ routes */
const routes = [];
const route = (method, re, fn) => routes.push({ method, re, fn });

route("GET", /^\/v1\/hello$/, async () => {
  const keys = Object.fromEntries(Object.keys(PROVIDERS).filter((k) => !PROVIDERS[k].key).map((k) => [k, !!keyOf(k)]));
  let awsInfo = { region: cfg.aws.region, profile: cfg.aws.profile || "default", buckets: cfg.aws.buckets || {} };
  try { Object.assign(awsInfo, await account(), { ok: true }); } catch (e) { awsInfo.ok = false; awsInfo.error = e.message; }
  return { app: "quickclips-bridge", version: VERSION, keys, aws: awsInfo };
});

// a key typed in the editor, kept in this computer's bridge.json instead of the browser
route("POST", /^\/v1\/keys$/, async (req) => {
  const { provider, key } = await json(req);
  if (!PROVIDERS[provider] || PROVIDERS[provider].key) throw httpError(400, "Unknown provider");
  if (key) cfg.keys[provider] = String(key); else delete cfg.keys[provider];
  saveConfig(cfg);
  return { ok: true, has: !!key };
});

// forward a request to a provider, adding its key (the editor never sees it)
route("*", /^\/v1\/proxy\/([\w-]+)(\/.*)$/, async (req, res, m) => {
  const p = PROVIDERS[m[1]];
  if (!p) throw httpError(404, "Unknown provider");
  const key = keyOf(m[1]);
  if (!key) throw httpError(401, `No key for ${m[1]} on this computer. Add it in the editor (AI > Settings) or set ${p.env[0]}.`, "no_key");
  const u = new URL(req.url, "http://x");
  const target = p.base + m[2] + u.search;
  const extra = req.headers["x-qc-upstream-headers"] ? JSON.parse(req.headers["x-qc-upstream-headers"]) : {};
  const headers = { ...extra, ...p.auth(key) };
  if (req.headers["content-type"]) headers["content-type"] = req.headers["content-type"];
  const init = { method: req.method, headers, redirect: "follow" };
  if (!["GET", "HEAD"].includes(req.method)) { init.body = await body(req); }
  const r = await fetch(target, init);
  pipe(r, res);
  return undefined;
});

// download a result file (provider CDNs often refuse web pages)
route("GET", /^\/v1\/fetch$/, async (req, res) => {
  const u = new URL(req.url, "http://x").searchParams.get("url");
  const url = publicHttps(u);
  if (!url) throw httpError(400, "Only public https addresses can be fetched");
  const prov = new URL(req.url, "http://x").searchParams.get("auth");
  const headers = prov && PROVIDERS[prov] && keyOf(prov) && url.origin === new URL(PROVIDERS[prov].base).origin ? PROVIDERS[prov].auth(keyOf(prov)) : {};
  const r = await fetch(url, { headers, redirect: "follow" });
  pipe(r, res);
});

// send a file to a provider's upload address (presigned POST or PUT on its storage)
route("*", /^\/v1\/forward$/, async (req, res) => {
  const url = publicHttps(new URL(req.url, "http://x").searchParams.get("url"));
  if (!url) throw httpError(400, "Only public https addresses can be reached");
  if (!["POST", "PUT"].includes(req.method)) throw httpError(405, "POST or PUT only");
  const headers = {};
  if (req.headers["content-type"]) headers["content-type"] = req.headers["content-type"];
  const r = await fetch(url, { method: req.method, headers, body: await body(req), redirect: "follow" });
  pipe(r, res);
});

/* --- Amazon Bedrock and Polly, with the local AWS configuration */
route("GET", /^\/v1\/aws\/profiles$/, async (req) => {
  const region = new URL(req.url, "http://x").searchParams.get("region") || cfg.aws.region;
  const m = await aws();
  const out = [];
  let token;
  do {
    const r = await (await client("bedrock", region)).send(new m.brc.ListInferenceProfilesCommand({ nextToken: token, maxResults: 1000 }));
    for (const p of r.inferenceProfileSummaries || []) if (p.status === "ACTIVE") out.push({ id: p.inferenceProfileId, name: p.inferenceProfileName, type: p.type });
    token = r.nextToken;
  } while (token);
  return { region, profiles: out };
});
route("GET", /^\/v1\/aws\/models$/, async (req) => {
  const region = new URL(req.url, "http://x").searchParams.get("region") || cfg.aws.region;
  const m = await aws();
  const r = await (await client("bedrock", region)).send(new m.brc.ListFoundationModelsCommand({}));
  return { region, models: (r.modelSummaries || []).filter((x) => !x.modelLifecycle || x.modelLifecycle.status === "ACTIVE").map((x) => ({ id: x.modelId, name: x.modelName, provider: x.providerName, input: x.inputModalities, output: x.outputModalities, inference: x.inferenceTypesSupported })) };
});
route("POST", /^\/v1\/aws\/setup$/, async (req) => {
  const { region } = await json(req);
  return { bucket: await bucketFor(region, true), region: region || cfg.aws.region };
});
route("POST", /^\/v1\/aws\/settings$/, async (req) => {
  const { profile, region } = await json(req);
  if (profile !== undefined) { if (profile && !/^[\w.@-]+$/.test(profile)) throw httpError(400, "Invalid profile name"); cfg.aws.profile = profile || undefined; }
  if (region) { if (!/^[a-z]{2}(-[a-z]+)+-\d$/.test(region)) throw httpError(400, "Invalid region"); cfg.aws.region = region; }
  awsMods && awsMods.clients.clear();
  saveConfig(cfg);
  return { ok: true, aws: { profile: cfg.aws.profile || "default", region: cfg.aws.region } };
});
route("POST", /^\/v1\/aws\/invoke$/, async (req) => {
  const { region, modelId, body: b } = await json(req);
  const m = await aws();
  const r = await (await client("runtime", region)).send(new m.br.InvokeModelCommand({ modelId, contentType: "application/json", accept: "application/json", body: JSON.stringify(b) }));
  return JSON.parse(Buffer.from(r.body).toString("utf8"));
});
route("POST", /^\/v1\/aws\/converse$/, async (req) => {
  const { region, ...input } = await json(req);
  const m = await aws();
  const r = await (await client("runtime", region)).send(new m.br.ConverseCommand(fixBytes(input)));
  return { output: r.output, stopReason: r.stopReason, usage: r.usage };
});
route("POST", /^\/v1\/aws\/start$/, async (req) => {
  const { region, modelId, modelInput } = await json(req);
  const m = await aws();
  const bucket = await bucketFor(region);
  const r = await (await client("runtime", region)).send(new m.br.StartAsyncInvokeCommand({
    modelId, modelInput, clientRequestToken: crypto.randomUUID(),
    outputDataConfig: { s3OutputDataConfig: { s3Uri: `s3://${bucket}/quickclips/` } },
  }));
  return { arn: r.invocationArn };
});
route("GET", /^\/v1\/aws\/job$/, async (req) => {
  const q = new URL(req.url, "http://x").searchParams;
  const m = await aws();
  const r = await (await client("runtime", q.get("region"))).send(new m.br.GetAsyncInvokeCommand({ invocationArn: q.get("arn") }));
  return { status: r.status, failure: r.failureMessage || null, output: r.outputDataConfig && r.outputDataConfig.s3OutputDataConfig && r.outputDataConfig.s3OutputDataConfig.s3Uri, submitted: r.submitTime, ended: r.endTime };
});
// the video Bedrock wrote: <output>/output.mp4 (or the first .mp4 there)
route("GET", /^\/v1\/aws\/output$/, async (req, res) => {
  const q = new URL(req.url, "http://x").searchParams;
  const region = q.get("region");
  const { Bucket, Key } = parseS3(q.get("uri"));
  if (!Object.values(cfg.aws.buckets || {}).includes(Bucket)) throw httpError(403, "Only the bridge's own bucket can be read");
  const m = await aws(), s3 = await client("s3", region);
  const id = String(q.get("arn") || "").split("/").pop();
  let prefix = Key.replace(/\/?$/, "/");
  if (id && !prefix.includes(id)) prefix += id + "/";
  let list = await s3.send(new m.s3.ListObjectsV2Command({ Bucket, Prefix: prefix }));
  let mp4 = (list.Contents || []).map((o) => o.Key).filter((k) => /\.mp4$/i.test(k));
  if (!mp4.length) {                                   // not in <prefix>/<id>/: look for the id anywhere under the prefix
    list = await s3.send(new m.s3.ListObjectsV2Command({ Bucket, Prefix: Key.replace(/\/?$/, "/") }));
    mp4 = (list.Contents || []).map((o) => o.Key).filter((k) => /\.mp4$/i.test(k) && (!id || k.includes(id)));
  }
  if (!mp4.length) throw httpError(404, "The video is not in the bucket yet.");
  const key = mp4.find((k) => /output\.mp4$/i.test(k)) || mp4[0];
  const o = await s3.send(new m.s3.GetObjectCommand({ Bucket, Key: key }));
  res.writeHead(200, { "content-type": "video/mp4", ...(o.ContentLength ? { "content-length": o.ContentLength } : {}) });
  for await (const c of o.Body) res.write(c);
  res.end();
});
route("POST", /^\/v1\/aws\/polly$/, async (req, res) => {
  const { region, text, voice = "Joanna", engine = "neural", format = "mp3", language } = await json(req);
  const m = await aws();
  const r = await (await client("polly", region)).send(new m.polly.SynthesizeSpeechCommand({ Text: text, VoiceId: voice, Engine: engine, OutputFormat: format, ...(language ? { LanguageCode: language } : {}) }));
  res.writeHead(200, { "content-type": r.ContentType || "audio/mpeg" });
  for await (const c of r.AudioStream) res.write(c);
  res.end();
});
route("GET", /^\/v1\/aws\/voices$/, async (req) => {
  const q = new URL(req.url, "http://x").searchParams;
  const m = await aws();
  const r = await (await client("polly", q.get("region"))).send(new m.polly.DescribeVoicesCommand({ Engine: q.get("engine") || "neural" }));
  return { voices: (r.Voices || []).map((v) => ({ id: v.Id, name: v.Name, language: v.LanguageCode, languageName: v.LanguageName, gender: v.Gender, engines: v.SupportedEngines })) };
});

/** Converse takes image bytes as Uint8Array: the editor sends them as {"$b64": "..."} */
function fixBytes(v) {
  if (Array.isArray(v)) return v.map(fixBytes);
  if (v && typeof v === "object") {
    if (typeof v.$b64 === "string" && Object.keys(v).length === 1) return Buffer.from(v.$b64, "base64");
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fixBytes(x)]));
  }
  return v;
}
async function pipe(r, res) {
  const h = { "x-qc-status": String(r.status) };
  for (const k of ["content-type", "content-length"]) { const v = r.headers.get(k); if (v) h[k] = v; }
  res.writeHead(r.status, h);
  if (!r.body) return res.end();
  Readable.fromWeb(r.body).pipe(res);
}

/* ------------------------------------------------------------------ the editor, served from here */
// Safari never lets an https page call http://127.0.0.1, and Chrome and Firefox ask first: the
// editor opened from the bridge (http://127.0.0.1:<port>/app/) talks to it as its own site. Its
// files come from the editor's site (cfg.origins[0]) and are kept in memory.
const siteCache = new Map();
const PASS = ["content-type", "content-security-policy", "permissions-policy", "cross-origin-opener-policy", "cross-origin-resource-policy", "x-content-type-options", "referrer-policy", "cache-control"];
async function serveSite(req, res, u) {
  if (u.pathname === "/" || u.pathname === "/app") { res.writeHead(302, { location: "/app/" + (u.search || "") }); return res.end(); }
  const site = (cfg.origins[0] || DEFAULT_ORIGINS[0]).replace(/\/$/, "");
  const key = u.pathname;
  let hit = siteCache.get(key);
  if (!hit || Date.now() - hit.at > 10 * 60 * 1000) {
    try {
      const r = await fetch(site + u.pathname, { redirect: "follow" });
      const headers = {};
      for (const k of PASS) { const v = r.headers.get(k); if (v) headers[k] = v; }
      hit = { at: Date.now(), status: r.status, headers, body: Buffer.from(await r.arrayBuffer()) };
      if (r.ok) siteCache.set(key, hit);
    } catch (e) {
      if (!hit) return send(res, 502, { error: `The editor could not be loaded from ${site}: ${e.message}` });
    }
  }
  // the website's editor opens this one and hands it the open video: keep the link between them
  res.writeHead(hit.status, { ...hit.headers, "cross-origin-opener-policy": "unsafe-none", "content-length": hit.body.length });
  res.end(req.method === "HEAD" ? undefined : hit.body);
}

/* ------------------------------------------------------------------ server */
const server = http.createServer(async (req, res) => {
  const u0 = new URL(req.url, "http://x");
  if ((req.method === "GET" || req.method === "HEAD") && !u0.pathname.startsWith("/v1/")) return serveSite(req, res, u0);
  const allowed = cors(req, res);
  if (req.method === "OPTIONS") { res.writeHead(allowed ? 204 : 403); return res.end(); }
  if (!allowed) return send(res, 403, { error: "This page is not allowed to use the bridge.", code: "origin" });
  // pairing: the editor (an allowed origin, checked above) asks the running bridge for its token,
  // so it connects without the printed link. Other websites never get here (403 above).
  if (req.method === "GET" && new URL(req.url, "http://x").pathname === "/v1/pair") {
    console.log(new Date().toLocaleTimeString(), "paired with", req.headers.origin || "the editor served here");
    return send(res, 200, { app: "quickclips-bridge", version: VERSION, port: cfg.port, token: cfg.token });
  }
  if (!tokenOk(req)) return send(res, 401, { error: "Wrong pairing token: pair the editor again with the link the bridge printed.", code: "token" });
  const u = new URL(req.url, "http://x");
  const r = routes.find((x) => (x.method === "*" || x.method === req.method) && x.re.test(u.pathname));
  if (!r) return send(res, 404, { error: "Not found" });
  try {
    const out = await r.fn(req, res, u.pathname.match(r.re));
    if (out !== undefined && !res.headersSent) send(res, 200, out);
  } catch (e) {
    const status = e.status || (e.$metadata && e.$metadata.httpStatusCode) || 500;
    const msg = e.name && e.name !== "Error" && !e.status ? `${e.name}: ${e.message}` : e.message;
    if (!res.headersSent) send(res, status >= 400 && status < 600 ? status : 500, { error: msg, code: e.code || e.name || "error" });
    else res.end();
    if (status >= 500) console.error(new Date().toISOString(), req.method, u.pathname, msg);
  }
});
server.listen(cfg.port, "127.0.0.1", () => {
  const app = (cfg.origins[0] || DEFAULT_ORIGINS[0]) + "/app/";
  console.log(`Quickcli.ps AI bridge ${VERSION} on http://127.0.0.1:${cfg.port}`);
  console.log(`AWS: profile "${cfg.aws.profile || "default"}", region ${cfg.aws.region}. Settings: ${FILE}`);
  console.log(`\nOpen the editor with AI (any browser, Safari included):\n  http://127.0.0.1:${cfg.port}/app/#bridge=${cfg.port}.${cfg.token}\n`);
  console.log(`Or pair the online editor (Chrome and Firefox ask once to let it reach this computer):\n  ${app}#bridge=${cfg.port}.${cfg.token}\n`);
  console.log("Keep this window open while you use AI. Ctrl+C stops the bridge.");
});
server.on("error", (e) => { console.error(e.code === "EADDRINUSE" ? `Port ${cfg.port} is in use: is the bridge already running? (--port to choose another)` : e.message); process.exit(1); });
