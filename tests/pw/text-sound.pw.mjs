// Quickcli.ps - regressions reported on 11/27/2026:
//  1. percentage sliders (volume, opacity…) were stuck: their range was 0-2 while they showed 0-200
//  2. a title added at the playhead was invisible while paused (its entrance animation starts at 0)
//  3. a new text gets the colour that reads best on the frame behind it; "Auto" does it on demand
// Run: node text-sound.pw.mjs [chrome|firefox|webkit|all]
import { chromium, firefox, webkit } from "playwright";

const BASE = process.env.QC_BASE || "http://127.0.0.1:8790";
const APP = process.env.QC_APP || `${BASE}/web/index.html`;
const which = process.argv[2] || "all";
const FX = new URL("../fixtures/", import.meta.url).pathname;
const engines = { chrome: () => chromium.launch({ channel: "chrome" }), firefox: () => firefox.launch(), webkit: () => webkit.launch() };
let failed = 0;

for (const [label, launch] of Object.entries(engines)) {
  if (which !== "all" && which !== label) continue;
  const browser = await launch();
  let page;
  const errors = [];
  const log = [];
  const ok = (c, m) => { log.push((c ? "ok   " : "FAIL ") + m); if (!c) failed++; };
  // pixels of the preview: [count of near-white, count of near-black] in the middle of the frame
  const counts = () => page.evaluate(() => {
    const gl = document.getElementById("view").getContext("webgl");
    const W = gl.drawingBufferWidth, H = gl.drawingBufferHeight, px = new Uint8Array(W * H * 4);
    gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, px);
    let w = 0, k = 0;
    for (let y = Math.floor(H * 0.35); y < H * 0.65; y++) for (let x = Math.floor(W * 0.2); x < W * 0.8; x++) {
      const i = (y * W + x) * 4, s = px[i] + px[i + 1] + px[i + 2];
      if (s > 735) w++; else if (s < 90) k++;
    }
    return [w, k];
  });
  const newVideo = async (file) => {
    if (page) await page.context().close();
    page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(APP + (APP.includes("?") ? "&" : "?") + "lang=en");
    await page.waitForSelector("#start:not([hidden]) .size");
    await page.click(".size >> nth=0");
    await page.setInputFiles("#fileMedia", [FX + file]);
    await page.waitForFunction(() => window.QC.p.clips.length === 1, null, { timeout: 20000 });
    await page.waitForTimeout(800);
  };
  const addTitle = async () => {
    await page.click('#tabs [data-tab="text"]');
    await page.click(".preset >> nth=0");                 // "Your title": white, pops in
    await page.waitForTimeout(1800);
    return page.evaluate(() => { const c = window.QC.p.clips.find((c) => c.type === "text"); return { color: c.color, anim: c.animIn && c.animIn.type, stroke: c.stroke && c.stroke.color }; });
  };
  try {
    // --- 1. volume slider back to 100 %
    await newVideo("dark.mp4");
    await page.click(".clip.video >> nth=0");
    await page.waitForSelector('#inspector input[type="range"][aria-label="Volume"]');
    const vol = page.locator('#inspector input[type="range"][aria-label="Volume"]');
    ok((await vol.getAttribute("max")) === "200", `volume slider goes to 200 % (max ${await vol.getAttribute("max")})`);
    const setRange = (v) => vol.evaluate((el, v) => { el.value = v; el.dispatchEvent(new Event("input", { bubbles: true })); el.dispatchEvent(new Event("change", { bubbles: true })); }, v);
    await setRange(150);
    let v = await page.evaluate(() => window.QC.p.clips[0].volume);
    ok(Math.abs(v - 1.5) < 1e-6, `slider to 150 % gives volume 1.5 (${v})`);
    await setRange(100);
    v = await page.evaluate(() => window.QC.p.clips[0].volume);
    ok(Math.abs(v - 1) < 1e-6, `slider back to 100 % gives volume 1 (${v})`);
    const box = page.locator('#inspector input[type="number"][aria-label="Volume"]');
    ok((await box.inputValue()) === "100", `number box shows 100 (${await box.inputValue()})`);
    const op = page.locator('#inspector input[type="range"][aria-label="Opacity"]');
    ok((await op.getAttribute("max")) === "100", `opacity slider goes to 100 % (max ${await op.getAttribute("max")})`);

    // --- 2 + 3. title on a dark video: visible at once, stays white
    let t = await addTitle();
    ok(t.anim && t.anim !== "none", `the title has an entrance animation (${t.anim})`);
    let [w] = await counts();
    ok(w > 200, `title visible right after adding it, playhead at its start (${w} white pixels)`);
    ok(t.color.toLowerCase() === "#ffffff", `on a dark frame the title stays white (${t.color})`);
    await page.fill("#inspector textarea", "Hello");
    await page.waitForTimeout(700);
    [w] = await counts();
    ok(w > 100, `still visible after typing "Hello" (${w} white pixels)`);
    // export still animates: the very first frame of the title is empty there
    const first = await page.evaluate(async () => {
      const fr = await import(new URL("js/frame.js", document.baseURI).href);
      const ops = fr.evaluate(window.QC.p, 0);
      return ops.find((o) => o.clip.type === "text").props.opacity;
    });
    ok(first < 0.05, `the export still pops the title in (opacity at its start ${first.toFixed(2)})`);
    // deselected: the preview shows the real frame (animation start = invisible)
    await page.evaluate(() => { window.QC.sel.clear(); window.QC.ev.emit("select"); window.QC.requestRender(); });
    await page.waitForTimeout(500);
    [w] = await counts();
    ok(w < 50, `deselected, the paused preview shows the exact frame (${w} white pixels)`);

    // --- 3. bright video: the title becomes dark, its outline light
    await newVideo("bright.mp4");
    t = await addTitle();
    ok(t.color.toLowerCase() === "#111111", `on a light frame the title turns dark (${t.color})`);
    let [, k] = await counts();
    ok(k > 200, `dark title drawn on the light frame (${k} dark pixels)`);
    // undo removes the text in one step (the colour is part of "Add text")
    await page.keyboard.press("Meta+z");
    await page.waitForTimeout(300);
    let n = await page.evaluate(() => window.QC.p.clips.filter((c) => c.type === "text").length);
    ok(n === 0, `one undo removes the new title (${n} left)`);
    await page.keyboard.press("Meta+Shift+z");
    await page.waitForTimeout(300);
    const redo = await page.evaluate(() => { const c = window.QC.p.clips.find((c) => c.type === "text"); return c && c.color; });
    ok(redo === "#111111", `redo brings it back dark (${redo})`);
    // Auto button: set it white by hand, Auto makes it dark again
    await page.click(".clip.text >> nth=0");
    await page.waitForSelector("#inspector button.auto");
    await page.evaluate(() => { const c = window.QC.p.clips.find((c) => c.type === "text"); c.color = "#ffffff"; window.QC.ev.emit("project"); window.QC.requestRender(); });
    await page.click("#inspector button.auto");
    await page.waitForTimeout(800);
    const auto = await page.evaluate(() => window.QC.p.clips.find((c) => c.type === "text").color);
    ok(auto === "#111111", `Auto picks dark again on the light frame (${auto})`);
    ok(errors.length === 0, `no page errors (${errors.join(" | ")})`);
  } catch (e) { ok(false, "exception: " + e.message); }
  console.log(`== ${label}\n` + log.join("\n"));
  await browser.close();
}
console.log(failed ? `\n${failed} FAILED` : "\ntext-sound: all checks passed");
process.exit(failed ? 1 : 0);
