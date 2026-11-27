// Quickcli.ps - SigV4 signing (web/js/ai/aws.js) against AWS's published test vectors, then, when
// AWS keys are in the environment (AWS_ACCESS_KEY_ID...), real calls the editor makes from the
// browser: STS, Bedrock models in two regions, Converse, Polly voices, a Bedrock API key.
// Run: node tests/aws-sign.test.mjs   (with keys: eval "$(aws configure export-credentials --format env)" first)
import { sign, setConnection, aws, json, whoAmI, catalogue, uriEncode } from "../web/js/ai/aws.js";
let failed = 0;
const ok = (c, m) => { console.log((c ? "ok   " : "FAIL ") + m); if (!c) failed++; };
const T = { accessKeyId: "AKIDEXAMPLE", secretAccessKey: "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY" };
const date = new Date(Date.UTC(2015, 7, 30, 12, 36, 0));
const sig = (s) => s.headers.authorization.match(/Signature=(\w+)/)[1];
// aws-sig-v4-test-suite: get-vanilla, get-vanilla-query-order-key-case, post-x-www-form-urlencoded
let s = await sign({ method: "GET", url: "https://example.amazonaws.com/", service: "service", region: "us-east-1", creds: T, date });
ok(sig(s) === "5fa00fa31553b73ebf1942676e86291e8372ff2a2260956d9b8aae1d763fbf31", "get-vanilla");
s = await sign({ method: "GET", url: "https://example.amazonaws.com/?Param2=value2&Param1=value1", service: "service", region: "us-east-1", creds: T, date });
ok(sig(s) === "b97d918cfa904a5beff61c982a1b6f458b799221646efd99d3219ec94cdf2500", "get-vanilla-query-order-key-case");
s = await sign({ method: "POST", url: "https://example.amazonaws.com/", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: "Param1=value1", service: "service", region: "us-east-1", creds: T, date });
ok(sig(s) === "ff11897932ad3f4e8b18135d722051e5ac45fc38421b1da7b9d196a0fe09473a", "post-x-www-form-urlencoded");
s = await sign({ method: "GET", url: "https://example.amazonaws.com/?Param1=value1", service: "service", region: "us-east-1", creds: { ...T, sessionToken: "AQoDYXdzEPT//////////wEXAMPLE" }, date });
ok(/SignedHeaders=host;x-amz-date;x-amz-security-token/.test(s.headers.authorization) && s.headers["x-amz-security-token"], "a session token is sent and signed");

if (process.env.AWS_ACCESS_KEY_ID) {
  const creds = { mode: "keys", accessKeyId: process.env.AWS_ACCESS_KEY_ID, secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY, sessionToken: process.env.AWS_SESSION_TOKEN || undefined, region: "eu-west-3" };
  setConnection(creds);
  const me = await whoAmI();
  ok(/^\d{12}$/.test(me.account), `STS: these keys belong to account ${me.account}`);
  for (const region of ["eu-west-3", "us-west-2"]) {
    const c = await catalogue(region);
    const video = c.models.filter((m) => (m.outputModalities || []).includes("VIDEO")).map((m) => m.modelId);
    const img = c.models.filter((m) => (m.outputModalities || []).includes("IMAGE")).length;
    ok(c.models.length > 5, `${region}: ${c.models.length} models, ${c.profiles.length} inference profiles, video: ${video.join(", ") || "none"}, picture models: ${img}`);
  }
  const prof = (await catalogue("eu-west-3")).profiles.map((p) => p.inferenceProfileId);
  const lite = prof.find((p) => /^eu\.amazon\.nova-2-lite/.test(p)) || prof.find((p) => /nova.*lite/.test(p));
  const r = await aws("bedrock-runtime", `/model/${uriEncode(lite)}/converse`, { method: "POST", region: "eu-west-3", ...json({ messages: [{ role: "user", content: [{ text: "Say OK" }] }], inferenceConfig: { maxTokens: 10 } }) });
  ok(r.output && r.output.message, `Converse in eu-west-3 with ${lite}: "${r.output.message.content[0].text.trim()}"`);
  const v = await aws("polly", "/v1/voices?Engine=neural", { region: "eu-west-3" }).catch((e) => ({ error: e.message }));
  ok(v.Voices && v.Voices.length, `Polly neural voices in eu-west-3: ${(v.Voices || []).filter((x) => /fr/.test(x.LanguageCode)).map((x) => x.Id).join(", ") || v.error}`);
  // a Bedrock API key (short-term, made here from the keys, as the Bedrock console does)
  const now = new Date(), region = "us-west-2";
  const day = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
  const q = new URLSearchParams({ Action: "CallWithBearerToken", "X-Amz-Algorithm": "AWS4-HMAC-SHA256", "X-Amz-Credential": `${creds.accessKeyId}/${day.slice(0, 8)}/${region}/bedrock/aws4_request`, "X-Amz-Date": day, "X-Amz-Expires": "900", "X-Amz-SignedHeaders": "host", ...(creds.sessionToken ? { "X-Amz-Security-Token": creds.sessionToken } : {}) });
  const presign = await import("../web/js/ai/aws.js").then((m) => m.presign);
  if (presign) {
    const url = await presign({ method: "POST", url: "https://bedrock.amazonaws.com/?Action=CallWithBearerToken", service: "bedrock", region, creds, expires: 900, payload: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855" });
    const token = "bedrock-api-key-" + Buffer.from(url.replace("https://", "") + "&Version=1").toString("base64");
    setConnection({ mode: "apikey", apiKey: token, region });
    const fm = await aws("bedrock", "/foundation-models?byOutputModality=TEXT", { region }).catch((e) => ({ error: e.message }));
    ok(fm.modelSummaries, `a Bedrock API key lists models (${fm.modelSummaries ? fm.modelSummaries.length : fm.error})`);
    const c2 = await aws("bedrock-runtime", `/model/${uriEncode("us.amazon.nova-2-lite-v1:0")}/converse`, { method: "POST", region, ...json({ messages: [{ role: "user", content: [{ text: "Say OK" }] }], inferenceConfig: { maxTokens: 10 } }) }).catch((e) => ({ error: e.message }));
    ok(c2.output, `a Bedrock API key runs Converse (${c2.output ? c2.output.message.content[0].text.trim() : c2.error})`);
    void q;
  }
} else console.log("info no AWS keys in the environment: real calls skipped");
console.log(failed ? `\n${failed} FAILED` : "\naws-sign: all checks passed");
process.exit(failed ? 1 : 0);
