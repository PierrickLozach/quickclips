/* Quickcli.ps AI studio - Amazon Web Services from the browser.
 *
 * Requests are signed here with AWS Signature Version 4 (the browser's own crypto), with the access
 * key the user typed, and sent straight to AWS: Bedrock, Bedrock Runtime, Polly and STS answer web
 * pages. S3 answers a page only once the bucket allows it: the few S3 requests made before that
 * (create the video bucket, allow this site to read it) go through the site's relay, already signed:
 * the relay never sees the secret key.
 * With a Bedrock API key (a bearer token) only Bedrock itself can be used (assistant, pictures). */

const enc = new TextEncoder();
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
const sha256 = async (data) => hex(await crypto.subtle.digest("SHA-256", typeof data === "string" ? enc.encode(data) : data));
async function hmac(key, data) {
  const k = await crypto.subtle.importKey("raw", typeof key === "string" ? enc.encode(key) : key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return crypto.subtle.sign("HMAC", k, enc.encode(data));
}
/** RFC 3986 encoding, as AWS wants it. */
export const uriEncode = (s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());
const bodyBytes = async (body) => {
  if (body === undefined || body === null) return new Uint8Array(0);
  if (typeof body === "string") return enc.encode(body);
  if (body instanceof Blob) return new Uint8Array(await body.arrayBuffer());
  if (body instanceof ArrayBuffer) return new Uint8Array(body);
  return body;
};
export const b64 = (bytes) => { let s = ""; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000)); return btoa(s); };

/**
 * Sign a request. creds: {accessKeyId, secretAccessKey, sessionToken?}. Returns the headers to send.
 * The URL's path must already be encoded once (as fetch sends it); S3 paths are not encoded again.
 */
export async function sign({ method = "GET", url, headers = {}, body, service, region, creds, date = new Date() }) {
  const u = new URL(url);
  const amzDate = date.toISOString().replace(/[:-]|\.\d{3}/g, "");
  const day = amzDate.slice(0, 8);
  const bytes = await bodyBytes(body);
  const payloadHash = await sha256(bytes);
  const h = {};
  for (const [k, v] of Object.entries(headers)) h[k.toLowerCase()] = String(v).trim().replace(/\s+/g, " ");
  h.host = u.host;
  h["x-amz-date"] = amzDate;
  if (service === "s3") h["x-amz-content-sha256"] = payloadHash;
  if (creds.sessionToken) h["x-amz-security-token"] = creds.sessionToken;
  const names = Object.keys(h).sort();
  const canonHeaders = names.map((n) => `${n}:${h[n]}\n`).join("");
  const signed = names.join(";");
  // path: each segment encoded again, except for S3
  const path = service === "s3" ? u.pathname || "/" : (u.pathname || "/").split("/").map((seg) => uriEncode(seg)).join("/");
  const query = [...u.searchParams.entries()].map(([k, v]) => [uriEncode(k), uriEncode(v)]).sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : 1)).map(([k, v]) => `${k}=${v}`).join("&");
  const canonical = [method.toUpperCase(), path, query, canonHeaders, signed, payloadHash].join("\n");
  const scope = `${day}/${region}/${service}/aws4_request`;
  const toSign = ["AWS4-HMAC-SHA256", amzDate, scope, await sha256(canonical)].join("\n");
  let k = await hmac("AWS4" + creds.secretAccessKey, day);
  k = await hmac(k, region); k = await hmac(k, service); k = await hmac(k, "aws4_request");
  const signature = hex(await hmac(k, toSign));
  const out = { ...headers, "x-amz-date": amzDate, authorization: `AWS4-HMAC-SHA256 Credential=${creds.accessKeyId}/${scope}, SignedHeaders=${signed}, Signature=${signature}` };
  if (service === "s3") out["x-amz-content-sha256"] = payloadHash;
  if (creds.sessionToken) out["x-amz-security-token"] = creds.sessionToken;
  return { headers: out, body: bytes.length ? bytes : undefined, canonical, toSign };
}

/** A presigned URL (query signing), for a Bedrock API key made from access keys. */
export async function presign({ method = "GET", url, service, region, creds, expires = 900, date = new Date(), payload = "UNSIGNED-PAYLOAD" }) {
  const u = new URL(url);
  const amzDate = date.toISOString().replace(/[:-]|\.\d{3}/g, "");
  const day = amzDate.slice(0, 8), scope = `${day}/${region}/${service}/aws4_request`;
  u.searchParams.set("X-Amz-Algorithm", "AWS4-HMAC-SHA256");
  u.searchParams.set("X-Amz-Credential", `${creds.accessKeyId}/${scope}`);
  u.searchParams.set("X-Amz-Date", amzDate);
  u.searchParams.set("X-Amz-Expires", String(expires));
  if (creds.sessionToken) u.searchParams.set("X-Amz-Security-Token", creds.sessionToken);
  u.searchParams.set("X-Amz-SignedHeaders", "host");
  const query = [...u.searchParams.entries()].map(([k, v]) => [uriEncode(k), uriEncode(v)]).sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([k, v]) => `${k}=${v}`).join("&");
  const canonical = [method, u.pathname || "/", query, `host:${u.host}\n`, "host", payload].join("\n");
  const toSign = ["AWS4-HMAC-SHA256", amzDate, scope, await sha256(canonical)].join("\n");
  let k = await hmac("AWS4" + creds.secretAccessKey, day);
  k = await hmac(k, region); k = await hmac(k, service); k = await hmac(k, "aws4_request");
  return `${u.origin}${u.pathname}?${query}&X-Amz-Signature=${hex(await hmac(k, toSign))}`;
}

/* ------------------------------------------------------------------ the connection */
// {mode: "keys", accessKeyId, secretAccessKey, sessionToken?, region, account?} or {mode: "apikey", apiKey, region}
const STORE = "qc.ai.aws";
let conn = null;
try { conn = JSON.parse(sessionStorage.getItem(STORE) || localStorage.getItem(STORE) || "null"); } catch (e) { conn = null; }
export function setConnection(c) { conn = c; }
/** The AWS account of the keys, once known (the video bucket's owner). */
export const account = () => (conn && conn.account) || undefined;
/** Keep the connection on this device (localStorage) or for this tab only (sessionStorage). */
export function saveConnection(c, remember = true) {
  conn = c;
  try {
    localStorage.removeItem(STORE); sessionStorage.removeItem(STORE);
    if (c) (remember ? localStorage : sessionStorage).setItem(STORE, JSON.stringify(c));
  } catch (e) {}
}
export const remembered = () => { try { return !!localStorage.getItem(STORE); } catch (e) { return false; } };
export const connection = () => conn;
export const hasKeys = () => !!(conn && conn.mode === "keys" && conn.accessKeyId && conn.secretAccessKey);
export class AwsError extends Error { constructor(message, status, code) { super(message); this.status = status; this.code = code; } }

function host(service, region) {
  if (service === "bedrock-runtime") return `bedrock-runtime.${region}.amazonaws.com`;
  if (service === "bedrock") return `bedrock.${region}.amazonaws.com`;
  if (service === "polly") return `polly.${region}.amazonaws.com`;
  if (service === "sts") return `sts.${region}.amazonaws.com`;
  throw new Error("unknown service " + service);
}
/** Readable message from an AWS error answer (JSON or XML). */
async function awsError(r) {
  const text = await r.text().catch(() => "");
  let msg = "", code = "";
  try { const j = JSON.parse(text); msg = j.message || j.Message || (j.Error && j.Error.Message) || ""; code = j.__type || j.code || (j.Error && j.Error.Code) || ""; } catch (e) {
    const m = text.match(/<Message>([\s\S]*?)<\/Message>/); if (m) msg = m[1];
    const c = text.match(/<Code>([\s\S]*?)<\/Code>/); if (c) code = c[1];
  }
  code = String(code).split("#").pop().split(":")[0];
  if (r.status === 403 && /signature|security token|InvalidClientTokenId|UnrecognizedClient/i.test(code + msg)) msg = "AWS refused these keys: check the access key and the secret (" + (msg || code) + ").";
  return new AwsError(msg || code || `AWS answered HTTP ${r.status}`, r.status, code);
}

/** A request to an AWS service with the saved connection. service: bedrock, bedrock-runtime, polly, sts. */
export async function aws(service, path, { method = "GET", body, headers = {}, region, raw = false, signal } = {}) {
  if (!conn) throw new AwsError("Amazon Bedrock is not connected: add your AWS keys in AI › Settings.", 0, "not_setup");
  region ||= conn.region;
  const url = `https://${host(service, region)}${path}`;
  let init;
  if (conn.mode === "apikey") {
    if (!service.startsWith("bedrock")) throw new AwsError("This needs an AWS access key: a Bedrock API key only works for Bedrock itself.", 0, "needs_keys");
    init = { method, headers: { ...headers, authorization: `Bearer ${conn.apiKey}` }, body: body === undefined ? undefined : await bodyBytes(body) };
  } else {
    const s = await sign({ method, url, headers, body, service: service === "bedrock-runtime" ? "bedrock" : service, region, creds: conn });
    init = { method, headers: s.headers, body: s.body };
  }
  let r;
  try { r = await fetch(url, { ...init, signal }); }
  catch (e) { throw new AwsError(`AWS (${service}, ${region}) could not be reached: ${e.message}`, 0, "network"); }
  if (!r.ok) throw await awsError(r);
  return raw ? r : r.json();
}
export const json = (o) => ({ body: JSON.stringify(o), headers: { "content-type": "application/json" } });

/* ------------------------------------------------------------------ S3 (the video bucket) */
const RELAY = "/api/relay";
/** A signed S3 request, sent directly (once the bucket allows this site) or through the relay. */
async function s3(bucket, region, { method = "GET", path = "/", query = "", body, headers = {}, relay = false, raw = true } = {}) {
  if (!hasKeys()) throw new AwsError("Videos from Bedrock need an AWS access key (Bedrock writes them to S3).", 0, "needs_keys");
  const base = bucket ? `https://${bucket}.s3.${region}.amazonaws.com` : `https://s3.${region}.amazonaws.com`;
  const url = base + path + (query ? "?" + query : "");
  // the bucket must belong to these keys' account: a bucket of the same name made first by someone else is refused
  // by S3 itself (bucket sniping). Not on CreateBucket, which takes no owner.
  const creating = method === "PUT" && path === "/" && !query;
  if (bucket && !creating) {
    const acct = conn.account || (conn.account = (await whoAmI()).account);
    headers = { ...headers, "x-amz-expected-bucket-owner": acct };
  }
  const s = await sign({ method, url, headers, body, service: "s3", region, creds: conn });
  const r = relay
    ? await fetch(`${RELAY}?url=${encodeURIComponent(url)}`, { method, headers: s.headers, body: s.body })
    : await fetch(url, { method, headers: s.headers, body: s.body });
  return r;
}
const xmlBody = (xml) => ({ body: xml, headers: { "content-type": "application/xml" } });
async function withChecksum(xml) {
  const bytes = enc.encode(xml);
  const sum = b64(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)));
  return { body: xml, headers: { "content-type": "application/xml", "x-amz-checksum-sha256": sum, "x-amz-sdk-checksum-algorithm": "SHA256" } };
}
export const SITE_ORIGINS = ["https://quickclips.pierrick35.workers.dev", "https://quickcli.ps", "https://www.quickcli.ps"];
const bucketKey = (b) => `qc.aws.bucket.${b}`;
/** Who the keys belong to (STS GetCallerIdentity). */
export async function whoAmI() {
  const r = await aws("sts", "/", { method: "POST", body: "Action=GetCallerIdentity&Version=2011-06-15", headers: { "content-type": "application/x-www-form-urlencoded; charset=utf-8", accept: "application/json" } });
  const x = r.GetCallerIdentityResponse.GetCallerIdentityResult;
  return { account: x.Account, arn: x.Arn };
}
/** The private bucket Bedrock writes videos to in a region: made the first time, kept 7 days. */
export async function videoBucket(region) {
  const acct = conn.account || (conn.account = (await whoAmI()).account);
  const name = `quickclips-${acct}-${region}`;
  const done = localStorage.getItem(bucketKey(name)) || "";
  if (done.split(" ").includes(location.origin)) return name;
  // 1. create it (or find it)
  let r = await s3(name, region, { method: "HEAD", relay: true });
  if (r.status === 404) {
    const cfg = region === "us-east-1" ? {} : xmlBody(`<CreateBucketConfiguration xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><LocationConstraint>${region}</LocationConstraint></CreateBucketConfiguration>`);
    r = await s3(name, region, { method: "PUT", relay: true, ...cfg });
    if (!r.ok && r.status !== 409) throw await awsError(r);
    const pab = await withChecksum(`<PublicAccessBlockConfiguration xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><BlockPublicAcls>true</BlockPublicAcls><IgnorePublicAcls>true</IgnorePublicAcls><BlockPublicPolicy>true</BlockPublicPolicy><RestrictPublicBuckets>true</RestrictPublicBuckets></PublicAccessBlockConfiguration>`);
    await s3(name, region, { method: "PUT", query: "publicAccessBlock=", relay: true, ...pab });
    const life = await withChecksum(`<LifecycleConfiguration xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><Rule><ID>quickclips-expire</ID><Filter><Prefix></Prefix></Filter><Status>Enabled</Status><Expiration><Days>7</Days></Expiration></Rule></LifecycleConfiguration>`);
    const lr = await s3(name, region, { method: "PUT", query: "lifecycle=", relay: true, ...life });
    if (!lr.ok) console.warn("lifecycle", await lr.text());
  } else if (r.status === 403) {
    throw new AwsError(`The bucket ${name} exists but these keys may not use it (S3 access denied).`, 403, "AccessDenied");
  } else if (!r.ok) throw await awsError(r);
  // 2. let the editor's pages read the videos in it
  const origins = [...new Set([...SITE_ORIGINS, location.origin])];
  const cors = await withChecksum(`<CORSConfiguration xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><CORSRule>${origins.map((o) => `<AllowedOrigin>${o}</AllowedOrigin>`).join("")}<AllowedMethod>GET</AllowedMethod><AllowedMethod>HEAD</AllowedMethod><AllowedHeader>*</AllowedHeader><ExposeHeader>ETag</ExposeHeader><MaxAgeSeconds>3600</MaxAgeSeconds></CORSRule></CORSConfiguration>`);
  const cr = await s3(name, region, { method: "PUT", query: "cors=", relay: true, ...cors });
  if (!cr.ok) throw await awsError(cr);
  localStorage.setItem(bucketKey(name), [...new Set([...done.split(" ").filter(Boolean), location.origin])].join(" "));
  return name;
}
/** The video Bedrock wrote for a job: <output prefix>/<invocation id>/output.mp4 (or the first .mp4). */
export async function readVideo(region, s3Uri, invocationArn) {
  const m = String(s3Uri).match(/^s3:\/\/([^/]+)\/?(.*)$/);
  if (!m) throw new AwsError("Unexpected output address " + s3Uri);
  const [, bucket, key0] = m;
  const id = String(invocationArn || "").split("/").pop();
  let prefix = key0.replace(/\/?$/, "/");
  if (id && !prefix.includes(id)) prefix += id + "/";
  const list = async (relay) => s3(bucket, region, { query: `list-type=2&prefix=${uriEncode(prefix)}`, relay });
  let r = await list(false).catch(() => null);
  if (!r || !r.ok) r = await list(true);
  if (!r.ok) throw await awsError(r);
  const keys = [...(await r.text()).matchAll(/<Key>([^<]+)<\/Key>/g)].map((x) => x[1].replace(/&amp;/g, "&")).filter((k) => /\.mp4$/i.test(k));
  if (!keys.length) throw new AwsError("The video is not in the bucket yet.");
  const key = keys.find((k) => /output\.mp4$/i.test(k)) || keys[0];
  const path = "/" + key.split("/").map(uriEncode).join("/");
  let g = await s3(bucket, region, { path }).catch(() => null);
  if (!g || !g.ok) g = await s3(bucket, region, { path, relay: true });
  if (!g.ok) throw await awsError(g);
  return g.blob();
}

/* ------------------------------------------------------------------ what the keys can use */
export const REGIONS = [
  ["us-east-1", "US East (N. Virginia)"], ["us-east-2", "US East (Ohio)"], ["us-west-2", "US West (Oregon)"], ["ca-central-1", "Canada (Central)"], ["sa-east-1", "South America (São Paulo)"],
  ["eu-west-1", "Europe (Ireland)"], ["eu-west-2", "Europe (London)"], ["eu-west-3", "Europe (Paris)"], ["eu-central-1", "Europe (Frankfurt)"], ["eu-central-2", "Europe (Zurich)"], ["eu-north-1", "Europe (Stockholm)"], ["eu-south-1", "Europe (Milan)"], ["eu-south-2", "Europe (Spain)"],
  ["ap-northeast-1", "Asia Pacific (Tokyo)"], ["ap-northeast-2", "Asia Pacific (Seoul)"], ["ap-northeast-3", "Asia Pacific (Osaka)"], ["ap-south-1", "Asia Pacific (Mumbai)"], ["ap-south-2", "Asia Pacific (Hyderabad)"], ["ap-southeast-1", "Asia Pacific (Singapore)"], ["ap-southeast-2", "Asia Pacific (Sydney)"], ["ap-southeast-3", "Asia Pacific (Jakarta)"], ["ap-southeast-4", "Asia Pacific (Melbourne)"],
];
/** A sensible region from the browser's time zone. */
export function guessRegion() {
  const tz = (Intl.DateTimeFormat().resolvedOptions().timeZone || "");
  if (/^Europe\/(Paris|Brussels|Luxembourg|Monaco)/.test(tz)) return "eu-west-3";
  if (/^Europe\/(London|Dublin|Lisbon)/.test(tz)) return /London/.test(tz) ? "eu-west-2" : "eu-west-1";
  if (/^Europe\//.test(tz)) return "eu-central-1";
  if (/^America\/(Los_Angeles|Vancouver|Denver|Phoenix)/.test(tz)) return "us-west-2";
  if (/^America\/(Sao_Paulo|Argentina|Santiago)/.test(tz)) return "sa-east-1";
  if (/^America\/Toronto|^America\/Montreal/.test(tz)) return "ca-central-1";
  if (/^America\//.test(tz)) return "us-east-1";
  if (/^Asia\/Tokyo/.test(tz)) return "ap-northeast-1";
  if (/^Asia\/Seoul/.test(tz)) return "ap-northeast-2";
  if (/^Asia\/(Kolkata|Calcutta)/.test(tz)) return "ap-south-1";
  if (/^Australia\//.test(tz)) return "ap-southeast-2";
  if (/^Asia\//.test(tz)) return "ap-southeast-1";
  return "us-east-1";
}
/** Models and inference profiles of a region (ACTIVE only). */
export async function catalogue(region) {
  const fm = await aws("bedrock", "/foundation-models", { region });
  const models = (fm.modelSummaries || []).filter((m) => !m.modelLifecycle || m.modelLifecycle.status !== "EOL");            // LEGACY models still run
  const profiles = [];
  let next = "";
  for (let i = 0; i < 10; i++) {
    const r = await aws("bedrock", `/inference-profiles?maxResults=1000${next ? "&nextToken=" + uriEncode(next) : ""}`, { region }).catch(() => null);
    if (!r) break;
    profiles.push(...(r.inferenceProfileSummaries || []).filter((p) => p.status === "ACTIVE"));
    if (!r.nextToken) break;
    next = r.nextToken;
  }
  return { region, models, profiles };
}
/** The IAM permissions the editor uses, to paste in a policy. */
export const POLICY = {
  Version: "2012-10-17",
  Statement: [
    { Sid: "Bedrock", Effect: "Allow", Action: ["bedrock:InvokeModel", "bedrock:InvokeModelWithResponseStream", "bedrock:GetAsyncInvoke", "bedrock:ListFoundationModels", "bedrock:ListInferenceProfiles", "bedrock:GetInferenceProfile"], Resource: "*" },
    // needed once, to switch on a model sold through AWS Marketplace (Luma, Stability); it can be removed afterwards
    { Sid: "MarketplaceFirstUseOnlyThenRemove", Effect: "Allow", Action: ["aws-marketplace:ViewSubscriptions", "aws-marketplace:Subscribe"], Resource: "*" },
    { Sid: "VideoBucket", Effect: "Allow", Action: ["s3:CreateBucket", "s3:PutBucketCORS", "s3:PutLifecycleConfiguration", "s3:PutBucketPublicAccessBlock", "s3:ListBucket", "s3:GetObject", "s3:PutObject"], Resource: ["arn:aws:s3:::quickclips-*", "arn:aws:s3:::quickclips-*/*"] },
    { Sid: "Voice", Effect: "Allow", Action: ["polly:SynthesizeSpeech", "polly:DescribeVoices"], Resource: "*" },
  ],
};
