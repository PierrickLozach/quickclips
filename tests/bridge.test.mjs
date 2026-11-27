// Quickcli.ps bridge - security and plumbing, with a bridge started on a spare port and a
// temporary home folder (your real ~/.quickclips is not touched). AWS is not called.
// Run: node tests/bridge.test.mjs
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), "qc-bridge-"));
const PORT = 8991;
const dir = new URL("../bridge/", import.meta.url).pathname;
const proc = spawn(process.execPath, [path.join(dir, "bridge.mjs"), "--port", String(PORT)], { env: { ...process.env, HOME, AWS_CONFIG_FILE: path.join(HOME, "none"), AWS_SHARED_CREDENTIALS_FILE: path.join(HOME, "none"), AWS_ACCESS_KEY_ID: "", AWS_SECRET_ACCESS_KEY: "", AWS_PROFILE: "" }, stdio: ["ignore", "pipe", "pipe"] });
let out = "";
proc.stdout.on("data", (d) => { out += d; });
proc.stderr.on("data", (d) => { out += d; });
let failed = 0;
const ok = (c, m) => { console.log((c ? "ok   " : "FAIL ") + m); if (!c) failed++; };
const base = `http://127.0.0.1:${PORT}`;
const ORIGIN = "https://quickclips.pierrick35.workers.dev";
try {
  for (let i = 0; i < 50 && !/Or pair the online editor/.test(out); i++) await new Promise((r) => setTimeout(r, 100));
  const m = out.match(/#bridge=(\d+)\.([\w-]+)/);
  ok(!!m && +m[1] === PORT, "prints a pairing link with its port and token");
  const token = m && m[2];
  const cfgFile = path.join(HOME, ".quickclips", "bridge.json");
  const mode = fs.statSync(cfgFile).mode & 0o777;
  ok(mode === 0o600, `its settings file is readable by you only (${mode.toString(8)})`);
  const get = (p, h = {}) => fetch(base + p, { headers: { origin: ORIGIN, "x-qc-token": token, ...h } });

  // origins and token
  let r = await fetch(base + "/v1/hello", { headers: { origin: "https://evil.example", "x-qc-token": token } });
  ok(r.status === 403 && !r.headers.get("access-control-allow-origin"), `another site is refused (${r.status})`);
  r = await fetch(base + "/v1/hello", { headers: { "x-qc-token": token } });
  ok(r.status === 403, `a request without an origin is refused (${r.status})`);
  r = await fetch(base + "/v1/hello", { headers: { "x-qc-token": token, "sec-fetch-site": "same-origin" } });
  ok(r.status === 200, `a same-origin request of the editor served by the bridge is allowed (${r.status})`);
  r = await fetch(base + "/v1/hello", { headers: { "x-qc-token": "wrong-token-wrong-token-1234", "sec-fetch-site": "same-origin" } });
  ok(r.status === 401, `…still with the token only (${r.status})`);
  r = await get("/v1/hello", { "x-qc-token": "wrong-token-wrong-token-1234" });
  ok(r.status === 401, `a wrong token is refused (${r.status})`);
  r = await fetch(base + "/v1/hello", { method: "OPTIONS", headers: { origin: ORIGIN, "access-control-request-method": "GET", "access-control-request-private-network": "true" } });
  ok(r.status === 204 && r.headers.get("access-control-allow-origin") === ORIGIN && r.headers.get("access-control-allow-private-network") === "true", "the editor's preflight is allowed, Chrome's local network access too");
  r = await fetch(base + "/v1/hello", { headers: { origin: "http://127.0.0.1:8790", "x-qc-token": token } });
  ok(r.status === 200, "the editor served on this computer is allowed");
  r = await fetch(base + "/v1/hello", { headers: { origin: `http://127.0.0.1:${PORT}`, "x-qc-token": token } });
  ok(r.status === 200, "the editor served by the bridge itself is allowed");
  r = await fetch(base + "/app/");
  const page = await r.text();
  ok(r.status === 200 && /<title>Quickcli\.ps/.test(page) && /connect-src[^;]*127\.0\.0\.1/.test(r.headers.get("content-security-policy") || ""), `the bridge serves the editor at /app/ with its security headers (${r.status})`);
  r = await fetch(base + "/app/js/app.js");
  ok(r.status === 200 && /javascript/.test(r.headers.get("content-type") || ""), "…and its scripts");
  r = await fetch(base + "/v1/pair", { headers: { origin: ORIGIN } });
  const pair = await r.json();
  ok(r.status === 200 && pair.token === token && pair.port === PORT, "the editor's site can pair without the printed link");
  r = await fetch(base + "/v1/pair", { headers: { origin: "https://evil.example" } });
  ok(r.status === 403, `another site cannot get the token (${r.status})`);
  r = await fetch(base + "/v1/pair");
  ok(r.status === 403, `nor a request without an origin (${r.status})`);
  r = await get("/v1/hello");
  const hello = await r.json();
  ok(r.status === 200 && hello.app === "quickclips-bridge" && hello.aws && hello.aws.ok === false, `hello answers; AWS is reported as not set up here (${hello.aws && hello.aws.error && hello.aws.error.slice(0, 60)})`);

  // keys are kept in the settings file, never sent back
  r = await fetch(base + "/v1/keys", { method: "POST", headers: { origin: ORIGIN, "x-qc-token": token, "content-type": "application/json" }, body: JSON.stringify({ provider: "runway", key: "secret-runway-key" }) });
  ok(r.status === 200, "a key can be given to the bridge");
  const h2 = await (await get("/v1/hello")).json();
  ok(h2.keys.runway === true && !JSON.stringify(h2).includes("secret-runway-key"), "hello says a key is there without showing it");
  ok(JSON.parse(fs.readFileSync(cfgFile, "utf8")).keys.runway === "secret-runway-key", "the key is in the settings file");
  r = await get("/v1/proxy/luma/v1/generations");
  const j = await r.json();
  ok(r.status === 401 && j.code === "no_key", `a provider without a key says so (${r.status} ${j.code})`);
  r = await get("/v1/proxy/nope/x");
  ok(r.status === 404, "an unknown provider is refused");

  // the bridge never reaches this computer or the local network for a page
  for (const u of ["http://example.com/x", "https://127.0.0.1/x", "https://192.168.1.1/x", "https://10.0.0.1/x", "https://localhost/x", "https://169.254.169.254/latest/meta-data", "file:///etc/passwd"]) {
    r = await get("/v1/fetch?url=" + encodeURIComponent(u));
    ok(r.status === 400, `fetch refuses ${u} (${r.status})`);
  }
  r = await fetch(base + "/v1/forward?url=" + encodeURIComponent("https://10.1.2.3/upload"), { method: "PUT", headers: { origin: ORIGIN, "x-qc-token": token }, body: "x" });
  ok(r.status === 400, `forward refuses a private address (${r.status})`);
  r = await get("/v1/aws/output?uri=" + encodeURIComponent("s3://someone-elses-bucket/x/") + "&arn=a/b");
  ok(r.status === 403, `only the bridge's own S3 bucket can be read (${r.status})`);
  r = await fetch(base + "/v1/aws/settings", { method: "POST", headers: { origin: ORIGIN, "x-qc-token": token, "content-type": "application/json" }, body: JSON.stringify({ profile: "bad profile; rm -rf" }) });
  ok(r.status === 400, `an odd AWS profile name is refused (${r.status})`);
} catch (e) { ok(false, "exception: " + e.message); }
finally { proc.kill(); fs.rmSync(HOME, { recursive: true, force: true }); }
console.log(failed ? `\n${failed} FAILED` : "\nbridge: all checks passed");
process.exit(failed ? 1 : 0);
