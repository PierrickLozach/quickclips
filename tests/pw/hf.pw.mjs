// Opens a HyperFrames composition (index.html + media, the way HyperFrames' docs write one) in the
// editor and checks what it becomes. Usage: node hf.pw.mjs [chrome|firefox|webkit|all]   (QC_APP = editor address)
import { chromium, firefox, webkit } from "playwright";
const APP = process.env.QC_APP || "http://127.0.0.1:8790/web/index.html";
const which = process.argv[2] || "all";
const D = new URL("../fixtures/hf-project/", import.meta.url).pathname;
const engines = { chrome: () => chromium.launch({ channel: "chrome" }), firefox: () => firefox.launch(), webkit: () => webkit.launch() };
let failed = 0;
for (const [label, launch] of Object.entries(engines)) {
  if (which !== "all" && which !== label) continue;
  const browser = await launch();
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  const errors = [], log = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error" && !/404|favicon|icon\.png/.test(m.text())) errors.push(m.text()); });
  const ok = (c, m) => { log.push((c ? "ok   " : "FAIL ") + m); if (!c) failed++; };
  try {
    await page.goto(APP);
    await page.waitForSelector("#start:not([hidden])");
    await page.setInputFiles("#fileProject", [D + "index.html", D + "assets/intro.mp4", D + "assets/music.mp3"]);
    await page.waitForFunction(() => window.QC.p.clips.length >= 3 && document.querySelector("#start").hidden, null, { timeout: 20000 });
    const r = await page.evaluate(() => { const p = window.QC.p; return { w: p.width, h: p.height, name: p.name, clips: p.clips.map((c) => ({ type: c.type, start: +c.start.toFixed(2), d: +c.duration.toFixed(2), in: c.in, vol: c.volume, fo: c.fadeOut, text: c.text, size: c.size, color: c.color, font: c.font, muted: c.muted })) }; });
    const v = r.clips.find((c) => c.type === "video"), a = r.clips.find((c) => c.type === "audio"), t = r.clips.find((c) => c.type === "text");
    ok(r.w === 1920 && r.h === 1080 && r.name === "Launch day", `composition ${r.w}x${r.h} "${r.name}"`);
    ok(v && v.start === 0 && v.d === 3 && v.in === 0.5 && v.muted, `video: start ${v && v.start}, ${v && v.d} s, from ${v && v.in} s in the file, muted`);
    ok(t && t.start === 3.5 && t.d === 2 && t.text === "Launch day", `title at "intro + 0.5" = ${t && t.start} s for ${t && t.d} s`);
    ok(t && t.size === 96 && t.color === "#ffd60a" && t.font === "Montserrat", `title style read from the CSS: ${t && t.size}px ${t && t.color} ${t && t.font}`);
    ok(a && a.vol === 0.5 && a.fo === 1 && a.d === 6, `music: volume ${a && a.vol}, fade out ${a && a.fo} s`);
    ok(await page.waitForSelector("dialog[open]", { timeout: 8000 }).then(() => true, () => false), "the editor says what it left out (the GSAP animation)");
  } catch (e) { ok(false, "exception: " + e.message.split("\n")[0]); }
  ok(!errors.length, "no errors" + (errors.length ? ": " + errors.slice(0, 2).join(" | ") : ""));
  console.log("== " + label); for (const l of log) console.log("  " + l);
  await browser.close();
}
process.exit(failed ? 1 : 0);
