/* Quickcli.ps - the site's Worker. Everything is static files, served by Cloudflare without
 * running this code, except /api/relay.
 *
 * The relay forwards a request from the editor to an AI provider whose API refuses web pages, and
 * sends the answer back. It keeps nothing and logs nothing. It only reaches:
 *   - Amazon S3 buckets named quickclips-… (the video buckets the editor makes for Bedrock), with
 *     requests already signed in the browser (the secret key never comes here), and only the calls the
 *     editor makes: is the bucket there, create it, block public access, 7-day expiry, CORS, list a
 *     job's files, read a file;
 *   - the Runway and Replicate APIs (the request carries the user's key, passed through untouched);
 *   - the files those providers return (downloads, without credentials).
 * Redirects are followed by hand and every hop is checked again (OWASP A01, SSRF). Only the editor's
 * own pages may use it, at most 120 requests a minute per visitor (Workers Rate Limiting). */

const SITES = ["https://quickclips.pierrick35.workers.dev", "https://quickcli.ps", "https://www.quickcli.ps"];
const LOCAL = /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/;
const FORWARD = ["authorization", "content-type", "accept", "x-runway-version", "prefer", "cancel-after", "content-md5"];
const MAX_BODY = 100 * 1024 * 1024;
const MAX_HOPS = 3;

const S3_HOST = /^(quickclips-[a-z0-9-]+)\.s3\.([a-z0-9-]+)\.amazonaws\.com$/;
const API_HOSTS = new Set(["api.dev.runwayml.com", "api.replicate.com"]);
// result files of Runway, Replicate and Luma (their storage does not always answer web pages)
const FILE_HOST = /^([a-z0-9-]+\.)*(replicate\.delivery|runwayml\.com|cloudfront\.net|lumalabs\.ai|cdn-luma\.com)$/;
// what a result file may be: anything else (a web page, a script) is passed on as plain bytes
const FILE_TYPES = /^(video|image|audio)\/|^(application|binary)\/octet-stream/i;
const API_TYPES = /^(application\/(json|xml|problem\+json|octet-stream)|text\/(plain|xml)|video\/|image\/|audio\/|binary\/octet-stream)/i;

function refuse(status, error) {
  return new Response(JSON.stringify({ error }), { status, headers: { "content-type": "application/json", "cache-control": "no-store", "x-content-type-options": "nosniff" } });
}
function allowedCaller(req) {
  const origin = req.headers.get("origin");
  // a local test server only: the deployed site never answers a localhost page
  const local = LOCAL.test(origin || "") && /^(127\.0\.0\.1|localhost)$/.test(new URL(req.url).hostname);
  if (origin) return SITES.includes(origin) || local;
  return req.headers.get("sec-fetch-site") === "same-origin";           // same-site GET without Origin
}
/** What may be reached, and with which request. Returns an error text or null. */
function check(target, method, headers) {
  if (target.protocol !== "https:" || target.port || target.username || target.password) return "https addresses only";
  const host = target.hostname;
  const s3 = host.match(S3_HOST);
  if (s3) {
    if (!/^AWS4-HMAC-SHA256 /.test(headers.get("authorization") || "")) return "S3 requests must be signed";
    const p = target.pathname, q = target.search.replace(/^\?/, "");
    // the calls the editor makes, nothing else (no deleting, no bucket policy, no other settings)
    const ok = (method === "HEAD" && p === "/" && !q)
      || (method === "PUT" && p === "/" && ["", "publicAccessBlock=", "lifecycle=", "cors="].includes(q))
      || (method === "GET" && p === "/" && /^list-type=2&prefix=[^&]*$/.test(q))
      || (method === "GET" && p.length > 1 && !q);
    return ok ? null : "this S3 request is not one the editor makes";
  }
  if (API_HOSTS.has(host)) return ["GET", "POST", "DELETE"].includes(method) ? null : "method not allowed";
  if (FILE_HOST.test(host)) return method === "GET" && !headers.get("authorization") ? null : "files are fetched without credentials";
  return "this address cannot be reached through the relay";
}
/** Per visitor limit (wrangler.jsonc "ratelimits"); no limit when the binding is absent. */
async function tooFast(env, req) {
  if (!env.RL_RELAY || typeof env.RL_RELAY.limit !== "function") return false;
  try { const { success } = await env.RL_RELAY.limit({ key: req.headers.get("cf-connecting-ip") || "?" }); return !success; } catch (e) { return false; }
}
/** The request body, counted: a body sent in chunks (no Content-Length) cannot pass the size limit. */
function counted(body) {
  let n = 0;
  return body.pipeThrough(new TransformStream({ transform(chunk, ctl) { n += chunk.byteLength; if (n > MAX_BODY) ctl.error(new Error("too large")); else ctl.enqueue(chunk); } }));
}

async function relay(req, url, env) {
  if (!allowedCaller(req)) return refuse(403, "Only the editor's pages may use the relay.");
  if (await tooFast(env, req)) return refuse(429, "Too many requests through the relay. Wait a minute.");
  let target;
  try { target = new URL(url.searchParams.get("url") || ""); } catch (e) { return refuse(400, "Missing or invalid url"); }
  const method = req.method.toUpperCase();
  const why = check(target, method, req.headers);
  if (why) return refuse(403, why);
  const len = +(req.headers.get("content-length") || 0);
  if (len > MAX_BODY) return refuse(413, "Request too large");
  const headers = new Headers();
  for (const [k, v] of req.headers) {
    const name = k.toLowerCase();
    if (FORWARD.includes(name) || name.startsWith("x-amz-")) headers.set(name, v);
  }
  let body = !["GET", "HEAD"].includes(method) && req.body ? counted(req.body) : null;
  let r;
  try {
    for (let hop = 0; ; hop++) {
      r = await fetch(target.toString(), { method, headers, body, redirect: "manual" });
      const loc = r.status >= 300 && r.status < 400 && r.headers.get("location");
      if (!loc) break;
      if (hop >= MAX_HOPS || body) return refuse(502, "The provider answered with too many redirects");
      const next = new URL(loc, target);
      // a redirect to a file server is followed without the key; anything else must pass the same check
      if (next.hostname !== target.hostname) headers.delete("authorization");
      const nwhy = check(next, method, headers);
      if (nwhy) return refuse(502, "The provider sent the request to an address the relay does not reach");
      target = next;
    }
  } catch (e) { return refuse(502, e && e.message === "too large" ? "Request too large" : "The provider could not be reached. Try again in a moment."); }
  const isFile = FILE_HOST.test(target.hostname);
  const type = r.headers.get("content-type") || "";
  const out = new Headers({
    "cache-control": "no-store", "x-content-type-options": "nosniff", "x-frame-options": "DENY",
    // never a page of this site: whatever comes back cannot run here
    "content-security-policy": "default-src 'none'; sandbox", "cross-origin-resource-policy": "same-origin",
    "content-type": (isFile ? FILE_TYPES : API_TYPES).test(type) ? type : "application/octet-stream",
  });
  for (const k of ["content-length", "etag", "x-amz-request-id"]) { const v = r.headers.get(k); if (v) out.set(k, v); }
  return new Response(method === "HEAD" ? null : r.body, { status: r.status, headers: out });
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.pathname === "/api/relay") return relay(req, url, env);
    return env.ASSETS.fetch(req);
  },
};
