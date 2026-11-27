// The editor on a phone (390 × 844): nothing wider than the screen, Export and the six tabs
// visible, the properties open as a sheet with a Done button. Usage: node phone.pw.mjs [chrome|webkit|all]
import { chromium, webkit } from "playwright";
const APP = process.env.QC_APP || "http://127.0.0.1:8787/app/";
const FX = new URL("../fixtures/", import.meta.url).pathname;
const which = process.argv[2] || "all";
let failed = 0;
for (const [label, launch] of Object.entries({ chrome: () => chromium.launch({ channel: "chrome" }), webkit: () => webkit.launch() })) {
  if (which !== "all" && which !== label) continue;
  const b = await launch();
  const p = await (await b.newContext({ viewport: { width: 390, height: 844 }, isMobile: label === "chrome", hasTouch: true, locale: "en-US" })).newPage();
  const log = [], ok = (c, m) => { log.push((c ? "ok   " : "FAIL ") + m); if (!c) failed++; };
  await p.goto(APP);
  await p.click(".size >> nth=1");
  await p.setInputFiles("#fileMedia", [FX + "count.mp4"]);
  await p.waitForFunction(() => window.QC.p.clips.length === 1, null, { timeout: 20000 });
  const r = await p.evaluate(() => {
    const vis = (s) => { const e = document.querySelector(s), q = e && e.getBoundingClientRect(); return !!q && q.width > 0 && q.left >= 0 && q.right <= innerWidth + 0.5; };
    return { bar: document.querySelector("#bar").scrollWidth <= innerWidth + 1, exp: vis("#btnExport"), tabs: [...document.querySelectorAll("#tabs button")].every((b) => { const q = b.getBoundingClientRect(); return q.left >= 0 && q.right <= innerWidth + 0.5; }) };
  });
  ok(r.bar && r.exp, "top bar fits, Export visible");
  ok(r.tabs, "the six tabs fit");
  await p.tap(".clip.video");
  await p.waitForTimeout(300);
  ok(await p.isVisible("#inspector .done"), "properties open with a Done button");
  await p.tap("#inspector .done");
  ok(await p.isHidden("#inspector"), "Done closes them");
  console.log("== " + label); for (const l of log) console.log("  " + l);
  await b.close();
}
process.exit(failed ? 1 : 0);
