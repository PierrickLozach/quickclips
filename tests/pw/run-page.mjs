// Runs a test page (tests/pages/<name>.html) in Chrome, Firefox and WebKit and prints its log.
// Usage: node run-page.mjs engine [chrome|firefox|webkit|all]   (server: python3 tools/serve.py 8790)
import { chromium, firefox, webkit } from "playwright";
const [name = "engine", which = "all"] = process.argv.slice(2);
const BASE = process.env.QC_BASE || "http://127.0.0.1:8790";
const engines = { chrome: () => chromium.launch({ channel: "chrome" }), firefox: () => firefox.launch(), webkit: () => webkit.launch() };
let failed = 0;
for (const [label, launch] of Object.entries(engines)) {
  if (which !== "all" && which !== label) continue;
  const browser = await launch();
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  await page.goto(`${BASE}/tests/pages/${name}.html`);
  const log = await page.evaluate(() => window.result).catch((e) => ["FAIL " + e.message]);
  const f = await page.evaluate(() => window.failures || 0).catch(() => 99);
  console.log(`== ${label}: ${f ? f + " failed" : "all passed"}`);
  for (const l of log) if (process.env.V || l.startsWith("FAIL")) console.log("  " + l);
  if (errors.length && process.env.V) console.log("  console:", errors.slice(0, 5).join(" | "));
  failed += f;
  await browser.close();
}
process.exit(failed ? 1 : 0);
