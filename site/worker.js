/* Quickcli.ps - the site's Worker. Everything is static files, served by Cloudflare without
 * running this code, except /api/relay.
 *
 * The relay forwards a request from the editor to an AI provider whose API refuses web pages, and
 * sends the answer back. It keeps nothing and logs nothing. It only reaches:
 *   - Amazon S3 buckets named quickclips-… (the video buckets the editor makes for Bedrock), with
 *     requests already signed in the browser: the secret key never comes here;
 *   - the Runway and Replicate APIs (the request carries the user's key, passed through untouched);
 *   - the files those providers return (downloads, without credentials).
 * Only the editor's own pages may use it. */

const SITES = ["https://quickclips.pierrick35.workers.dev", "https://quickcli.ps", "https://www.quickcli.ps"];
const LOCAL = /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/;
const FORWARD = ["authorization", "content-type", "accept", "x-runway-version", "prefer", "cancel-after", "content-md5"];
const MAX_BODY = 100 * 1024 * 1024;

const S3_HOST = /^(quickclips-[a-z0-9-]+)\.s3\.([a-z0-9-]+)\.amazonaws\.com$/;
const API_HOSTS = new Set(["api.dev.runwayml.com", "api.replicate.com"]);
// result files of Runway, Replicate and Luma (their storage does not always answer web pages)
const FILE_HOST = /^([a-z0-9-]+\.)*(replicate\.delivery|runwayml\.com|cloudfront\.net|lumalabs\.ai|cdn-luma\.com)$/;

function refuse(status, error) {
  return new Response(JSON.stringify({ error }), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
}
function allowedCaller(req) {
  const origin = req.headers.get("origin");
  if (origin) return SITES.includes(origin) || LOCAL.test(origin);
  return req.headers.get("sec-fetch-site") === "same-origin";           // same-site GET without Origin
}
/** What may be reached, and with which request. Returns an error text or null. */
function check(target, method, headers) {
  if (target.protocol !== "https:" || target.port) return "https addresses only";
  const host = target.hostname;
  const s3 = host.match(S3_HOST);
  if (s3) {
    if (!/^AWS4-HMAC-SHA256 /.test(headers.get("authorization") || "")) return "S3 requests must be signed";
    if (!["GET", "HEAD", "PUT"].includes(method)) return "method not allowed";
    return null;
  }
  if (API_HOSTS.has(host)) return ["GET", "POST", "DELETE"].includes(method) ? null : "method not allowed";
  if (FILE_HOST.test(host)) return method === "GET" && !headers.get("authorization") ? null : "files are fetched without credentials";
  return "this address cannot be reached through the relay";
}

async function relay(req, url) {
  if (!allowedCaller(req)) return refuse(403, "Only the editor's pages may use the relay.");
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
  const init = { method, headers, redirect: "follow" };
  if (!["GET", "HEAD"].includes(method)) init.body = req.body;
  let r;
  try { r = await fetch(target.toString(), init); }
  catch (e) { return refuse(502, "The provider could not be reached: " + e.message); }
  const out = new Headers({ "cache-control": "no-store", "x-content-type-options": "nosniff" });
  for (const k of ["content-type", "content-length", "etag", "x-amz-request-id"]) { const v = r.headers.get(k); if (v) out.set(k, v); }
  return new Response(method === "HEAD" ? null : r.body, { status: r.status, headers: out });
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.pathname === "/api/relay") return relay(req, url);
    return env.ASSETS.fetch(req);
  },
};
