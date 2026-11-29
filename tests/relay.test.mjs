// Quickcli.ps - the site's relay (site/worker.js, /api/relay), against the real Worker under
// Wrangler: what it forwards, what it refuses. Run with `wrangler dev` on 8787: node tests/relay.test.mjs
const BASE = process.env.QC_SITE || "http://127.0.0.1:8787";
const SITE = "https://quickclips.pierrick35.workers.dev";
let failed = 0;
const ok = (c, m) => { console.log((c ? "ok   " : "FAIL ") + m); if (!c) failed++; };
const relay = (url, init = {}) => fetch(`${BASE}/api/relay?url=${encodeURIComponent(url)}`, { ...init, headers: { origin: SITE, ...(init.headers || {}) } });
const SIG = "AWS4-HMAC-SHA256 Credential=AKIAEXAMPLE/20261127/us-west-2/s3/aws4_request, SignedHeaders=host;x-amz-date, Signature=" + "0".repeat(64);

let r = await fetch(`${BASE}/api/relay?url=${encodeURIComponent("https://api.replicate.com/v1/account")}`, { headers: { origin: "https://evil.example" } });
ok(r.status === 403, `another site may not use it (${r.status})`);
r = await fetch(`${BASE}/api/relay?url=${encodeURIComponent("https://api.replicate.com/v1/account")}`);
ok(r.status === 403, `a request with no origin is refused (${r.status})`);
for (const u of ["https://example.com/", "http://api.replicate.com/v1/account", "https://169.254.169.254/latest/meta-data", "https://s3.us-west-2.amazonaws.com/other-bucket", "https://other-bucket.s3.us-west-2.amazonaws.com/x", "https://bedrock-runtime.us-west-2.amazonaws.com/model/x/invoke", "https://api.replicate.com:8443/v1"]) {
  r = await relay(u);
  ok(r.status === 403, `refuses ${u} (${r.status})`);
}
r = await relay("https://quickclips-123456789012-us-west-2.s3.us-west-2.amazonaws.com/x");
ok(r.status === 403 && /signed/.test((await r.json()).error), "an S3 request that is not signed is refused");
r = await relay("https://quickclips-123456789012-us-west-2.s3.us-west-2.amazonaws.com/x", { method: "DELETE", headers: { authorization: SIG } });
ok(r.status === 403, `S3 DELETE is refused (${r.status})`);
r = await relay("https://quickclips-123456789012-us-west-2.s3.us-west-2.amazonaws.com/x", { headers: { authorization: SIG, "x-amz-date": "20261127T000000Z", "x-amz-content-sha256": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855" } });
ok(r.status === 403 && /xml/.test(r.headers.get("content-type") || "") || r.status === 404 || r.status === 301, `a signed S3 request is forwarded to S3, which answers itself (${r.status} ${r.headers.get("content-type")})`);
// only the S3 calls the editor makes (no bucket policy, ACL, deleting, other settings)
for (const [m, q] of [["PUT", "?policy="], ["GET", "?acl="], ["PUT", "?acl="], ["DELETE", ""], ["GET", "?policy="], ["PUT", "?versioning="], ["POST", "?delete="]]) {
  r = await relay("https://quickclips-123456789012-us-west-2.s3.us-west-2.amazonaws.com/" + q, { method: m, headers: { authorization: SIG } });
  ok(r.status === 403, `S3 ${m} /${q} is refused (${r.status})`);
}
r = await relay("https://user:pw@api.replicate.com/v1/account");
ok(r.status === 403, `an address with a user name is refused (${r.status})`);
r = await relay("https://api.replicate.com/v1/account", { headers: { authorization: "Bearer r8_not_a_real_key" } });
ok(r.status === 401, `Replicate requests are forwarded with the key (Replicate answers ${r.status} to a fake key)`);
r = await relay("https://api.dev.runwayml.com/v1/organization", { headers: { authorization: "Bearer not_a_real_key", "x-runway-version": "2024-11-06" } });
ok(r.status === 401 || r.status === 403, `Runway requests are forwarded (Runway answers ${r.status} to a fake key)`);
r = await relay("https://replicate.delivery/x/missing.mp4", { headers: { authorization: "Bearer x" } });
ok(r.status === 403, "files are fetched without credentials only");
r = await fetch(`${BASE}/app/`);
ok(r.status === 200 && /Quickcli\.ps/.test(await r.text()), "the rest of the site is still served");
console.log(failed ? `\n${failed} FAILED` : "\nrelay: all checks passed");
process.exit(failed ? 1 : 0);
