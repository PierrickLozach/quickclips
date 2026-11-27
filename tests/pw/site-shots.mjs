// Makes the site's pictures: site/pages/assets/editor.webp (the editor with a sample project),
// site/pages/assets/og.png (social preview) and site/pages/icon.png.
// Usage: node site-shots.mjs <folder with beach.mp4 lake.mp4 city.mp4 music.m4a>   (server on 8790)
import { chromium } from "playwright";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
const BASE = process.env.QC_BASE || "http://127.0.0.1:8790";
const SRC = (process.argv[2] || "/tmp/qcimg").replace(/\/$/, "") + "/";
const OUT = new URL("../../site/pages/", import.meta.url).pathname;
const browser = await chromium.launch({ channel: "chrome" });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, locale: "en-US" });
const page = await ctx.newPage();
page.on("pageerror", (e) => console.log("pageerror", e.message));
await page.goto(`${BASE}/web/index.html`);
await page.click(".size >> nth=0");
await page.setInputFiles("#fileMedia", [SRC + "beach.mp4", SRC + "lake.mp4", SRC + "city.mp4", SRC + "music.m4a"]);
await page.waitForFunction(() => window.QC.p.clips.length === 4, null, { timeout: 30000 });
await page.waitForFunction(() => [...window.QC.pool.m.values()].every((e) => e.ready && (!e.at || e.peaks)), null, { timeout: 30000 });
await page.evaluate(async () => {
  const S = window.QC, p = S.p;
  const m = await import("/web/js/model.js");
  const P = await import("/web/js/panels.js");
  p.name = "Summer on the coast";
  const vids = p.clips.filter((c) => c.type === "video").sort((a, b) => a.start - b.start);
  vids[1].tr = { type: "light-leak", d: 1 };
  vids[2].tr = { type: "fade", d: 0.8 };
  vids[0].fx.temperature = 0.15; vids[0].fx.saturation = 0.1;
  const title = m.newClip("text", { text: "Summer on the coast", font: "Montserrat", weight: 900, size: 132, y: 0.42, start: 0.3, duration: 4.5, shadow: { color: "#000000", blur: 24, x: 0, y: 6, opacity: 0.55 }, animIn: { type: "zoom-in", d: 0.6 }, animOut: { type: "fade", d: 0.4 } });
  m.placeClip(p, title, 0.3, null);
  const sub = m.newClip("text", { text: "Three days on the Atlantic", font: "Inter", weight: 400, size: 54, y: 0.585, start: 0.8, duration: 4, color: "#ffe9d6", shadow: { color: "#000000", blur: 16, x: 0, y: 3, opacity: 0.7 }, animIn: { type: "rise", d: 0.6 } });
  m.placeClip(p, sub, 0.8, null);
  const cap = P.CAPTION_STYLES.karaoke.p;
  const c = m.newClip("captions", { start: 0, duration: 16, name: "Captions", ...structuredClone(cap), cues: [
    { s: 0.2, e: 2.6, text: "We drove to the ocean" }, { s: 2.6, e: 5.4, text: "and stayed until sunset" }, { s: 6.2, e: 9, text: "then up to the mountains" }, { s: 11, e: 14.5, text: "and back to the city lights" }] });
  m.placeClip(p, c, 0, null);
  const fonts = await import("/web/js/fonts.js");
  await fonts.ensure("Montserrat", 900); await fonts.ensure("Inter", 400);
  S.sel.clear(); S.sel.add(title.id);
  S.t = 1.6;
  S.ev.emit("project", ""); S.ev.emit("select"); S.ev.emit("time", 1.6);
  document.documentElement.style.setProperty("--tlh", "336px");
  dispatchEvent(new Event("resize"));
  setTimeout(() => document.querySelector("#btnFit").click(), 300);
});
await page.waitForTimeout(1500);
await page.evaluate(() => window.QC.requestRender());
await page.waitForTimeout(800);
await page.screenshot({ path: "/tmp/qc-editor-shot.png" });
// WebP made by Chrome (this ffmpeg has no WebP encoder)
const shot = "data:image/png;base64," + fs.readFileSync("/tmp/qc-editor-shot.png").toString("base64");
const webp = await page.evaluate(async (src) => { const i = new Image(); i.src = src; await i.decode(); const c = document.createElement("canvas"); c.width = i.width; c.height = i.height; c.getContext("2d").drawImage(i, 0, 0); return c.toDataURL("image/webp", 0.86); }, shot);
fs.writeFileSync(OUT + "assets/editor.webp", Buffer.from(webp.split(",")[1], "base64"));
// social preview: 1200 × 630
const og = await ctx.newPage();
await og.setViewportSize({ width: 1200, height: 630 });
await og.setContent(`<html><body style="margin:0;width:1200px;height:630px;background:radial-gradient(900px 500px at 15% 0%,#ff52362e,transparent),#101015;font-family:-apple-system,system-ui,sans-serif;color:#fff;overflow:hidden;position:relative">
<div style="position:absolute;left:64px;top:70px;display:flex;align-items:center;gap:18px"><div style="width:64px;height:64px;border-radius:16px;background:linear-gradient(135deg,#ff5236,#ff8a3d);position:relative"><div style="position:absolute;left:25px;top:18px;border-left:22px solid #fff;border-top:14px solid transparent;border-bottom:14px solid transparent"></div></div><b style="font-size:46px;letter-spacing:-1px">Quickcli.ps</b></div>
<div style="position:absolute;left:64px;top:180px;width:520px;font-size:52px;font-weight:800;line-height:1.08;letter-spacing:-1.5px">Edit videos in your browser.</div>
<div style="position:absolute;left:64px;top:330px;width:500px;font-size:26px;line-height:1.35;color:#c9c9d6">Free, private, no upload. Titles, captions, transitions, export up to 4K.</div>
<img src="data:image/png;base64,${execFileSync("base64", ["-i", "/tmp/qc-editor-shot.png"]).toString().replace(/\s/g, "")}" style="position:absolute;left:610px;top:90px;width:760px;border-radius:14px;box-shadow:0 30px 80px #000c;border:1px solid #ffffff22">
</body></html>`);
await og.screenshot({ path: OUT + "assets/og.png" });
// the PNG icon (512 px) from the SVG logo
const ic = await ctx.newPage();
await ic.setViewportSize({ width: 512, height: 512 });
await ic.goto(`${BASE}/web/icon.svg`);
await ic.screenshot({ path: OUT + "icon.png", omitBackground: true });
await browser.close();
console.log("written: assets/editor.webp, assets/og.png, icon.png");
