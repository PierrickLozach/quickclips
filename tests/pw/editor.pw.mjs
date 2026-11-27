// End-to-end test of the editor in Chrome, Firefox and WebKit.
// Usage: node editor.pw.mjs [chrome|firefox|webkit|all]   (server: python3 tools/serve.py 8790, or QC_BASE)
import { chromium, firefox, webkit } from "playwright";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
const BASE = process.env.QC_BASE || "http://127.0.0.1:8790";
const APP = process.env.QC_APP || `${BASE}/web/index.html`;
const which = process.argv[2] || "all";
const FX = new URL("../fixtures/", import.meta.url).pathname;
const engines = { chrome: () => chromium.launch({ channel: "chrome" }), firefox: () => firefox.launch(), webkit: () => webkit.launch() };
let failed = 0;

for (const [label, launch] of Object.entries(engines)) {
  if (which !== "all" && which !== label) continue;
  const browser = await launch();
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error" && !/404|favicon|manifest|icon\.png/.test(m.text())) errors.push(m.text()); });
  const log = [];
  const ok = (c, m) => { log.push((c ? "ok   " : "FAIL ") + m); if (!c) failed++; };
  const S = (fn) => page.evaluate(fn);
  const mod = label === "chrome" || label === "webkit" || label === "firefox" ? "Meta" : "Control";
  try {
    await page.goto(APP);
    await page.waitForSelector("#start:not([hidden])");
    ok(true, "start screen");
    await page.click(".size >> nth=0");
    await page.setInputFiles("#fileMedia", [FX + "count.mp4", FX + "redblue.webm", FX + "tone.mp3"]);
    await page.waitForFunction(() => window.QC.p.clips.length === 3, null, { timeout: 20000 });
    const clips = await S(() => window.QC.p.clips.map((c) => [c.type, +c.start.toFixed(2), +c.duration.toFixed(2)]));
    ok(clips[0][0] === "video" && clips[1][1] > 3.9 && clips.some((c) => c[0] === "audio" && c[1] === 0), "three files placed: " + JSON.stringify(clips));
    await page.waitForFunction(() => [...window.QC.pool.m.values()].every((e) => e.ready), null, { timeout: 20000 });
    // split the first video at 2 s with the keyboard
    await S(() => window.QC.actions && null);
    await page.evaluate(() => { const S = window.QC; S.sel.clear(); });
    await page.click("#tlScroll", { position: { x: 5, y: 5 } }).catch(() => {});
    await S(() => { const S = window.QC; S.t = 2; S.ev.emit("time", 2); });
    const first = await page.$('.clip.video >> nth=0');
    await first.click({ position: { x: 20, y: 20 } });
    await page.keyboard.press("s");
    ok(await S(() => window.QC.p.clips.length) === 4, "S splits the selected clip");
    await page.keyboard.press(`${mod}+z`);
    ok(await S(() => window.QC.p.clips.length) === 3, "undo");
    await page.keyboard.press(`${mod}+Shift+z`);
    ok(await S(() => window.QC.p.clips.length) === 4, "redo");
    // drag the red/blue clip 120 px to the right
    await page.click("#btnFit");
    await page.waitForTimeout(200);
    const rb = await S(() => { const c = window.QC.p.clips.find((x) => x.name === "redblue.webm"); return { id: c.id, start: c.start }; });
    const box = await page.locator(`.clip[data-clip="${rb.id}"]`).boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down(); await page.mouse.move(box.x + box.width / 2 + 60, box.y + box.height / 2, { steps: 4 }); await page.mouse.move(box.x + box.width / 2 + 120, box.y + box.height / 2, { steps: 4 }); await page.mouse.up();
    const moved = await S(() => window.QC.p.clips.find((x) => x.name === "redblue.webm").start);
    ok(moved > rb.start + 0.5, `drag moves the clip: ${rb.start.toFixed(2)} → ${moved.toFixed(2)}`);
    // trim its right edge 40 px to the left
    await page.click("#btnFit");
    await page.waitForTimeout(200);
    const b2 = await page.locator(`.clip[data-clip="${rb.id}"]`).boundingBox();
    const d0 = await S(() => window.QC.p.clips.find((x) => x.name === "redblue.webm").duration);
    await page.mouse.move(b2.x + b2.width - 3, b2.y + b2.height / 2);
    await page.mouse.down(); await page.mouse.move(b2.x + b2.width - 43, b2.y + b2.height / 2, { steps: 5 }); await page.mouse.up();
    const d1 = await S(() => window.QC.p.clips.find((x) => x.name === "redblue.webm").duration);
    ok(d1 < d0 - 0.2, `trim shortens the clip: ${d0.toFixed(2)} → ${d1.toFixed(2)}`);
    // a title, edited in the properties
    await page.click('#tabs button[data-tab="text"]');
    await page.click(".preset >> nth=0");
    await page.fill("#insText", "Hello world");
    await page.locator("#insText").blur();
    ok(await S(() => window.QC.p.clips.some((c) => c.type === "text" && c.text === "Hello world")), "title added and edited");
    // opacity typed in the properties
    const op = page.locator('#inspector input[type=number][aria-label="Opacity"]');
    await op.fill("50"); await op.press("Enter");
    ok(await S(() => window.QC.p.clips.find((c) => c.type === "text").opacity) === 0.5, "opacity set from the properties");
    // a transition on the second half of the split video
    await S(() => { const S = window.QC; const v = S.p.clips.filter((c) => c.type === "video").sort((a, b) => a.start - b.start)[1]; S.sel.clear(); S.sel.add(v.id); S.ev.emit("select"); });
    await page.click('#tabs button[data-tab="transitions"]');
    await page.click('.tr-item >> nth=0');
    ok(await S(() => window.QC.p.clips.filter((c) => c.type === "video").sort((a, b) => a.start - b.start)[1].tr?.type) === "fade", "transition applied from the panel");
    // keyframes: the ◆ button on Scale
    await S(() => { const S = window.QC; const c = S.p.clips.find((x) => x.type === "text"); S.sel.clear(); S.sel.add(c.id); S.t = c.start + 0.5; S.ev.emit("select"); S.ev.emit("time", S.t); });
    await page.click('#inspector details[data-id="transform"] .row:has(input[aria-label="Scale"]) .kf').catch(async () => { await page.click('#inspector details[data-id="transform"] summary'); await page.click('#inspector details[data-id="transform"] .row:has(input[aria-label="Scale"]) .kf'); });
    ok(await S(() => (window.QC.p.clips.find((x) => x.type === "text").kf.scale || []).length) === 1, "keyframe added");
    // freeze frame: at 1 s of the first video, a 2 s still is inserted and the rest moves along
    const fz = await page.evaluate(async () => {
      const S = window.QC, v = S.p.clips.filter((c) => c.type === "video").sort((a, b) => a.start - b.start)[0];
      const n0 = S.p.clips.length, endBefore = Math.max(...S.p.clips.filter((c) => c.track === v.track).map((c) => c.start + c.duration));
      S.sel.clear(); S.sel.add(v.id); S.t = 1; S.ev.emit("select");
      await S.actions.freeze();
      const im = S.p.clips.find((c) => c.type === "image");
      const endAfter = Math.max(...S.p.clips.filter((c) => c.track === v.track).map((c) => c.start + c.duration));
      return { n: S.p.clips.length - n0, start: im && im.start, d: im && im.duration, grew: +(endAfter - endBefore).toFixed(2) };
    });
    ok(fz.n === 2 && fz.start === 1 && fz.d === 2 && fz.grew === 2, `freeze frame: still at ${fz.start} s for ${fz.d} s, track 2 s longer (${fz.grew})`);
    // subtitles: an SRT file becomes a captions clip
    await page.setInputFiles("#fileMedia", [FX + "demo.srt"]);
    await page.waitForFunction(() => window.QC.p.clips.some((c) => c.type === "captions"), null, { timeout: 10000 });
    const cues = await page.evaluate(() => window.QC.p.clips.find((c) => c.type === "captions").cues.map((q) => [q.s, q.e, q.text]));
    ok(cues.length === 2 && cues[0][0] === 0.5 && cues[1][2] === "to the video editor", "SRT imported as captions: " + JSON.stringify(cues));
    // play one second
    await S(() => { window.QC.t = 0; window.QC.sel.clear(); window.QC.ev.emit("select"); });
    await page.locator("#btnPlay").click();
    await page.waitForTimeout(1300);
    const tp = await S(() => window.QC.t);
    await page.locator("#btnPlay").click();
    ok(tp > 0.6 && !(await S(() => window.QC.playing)), `plays and pauses (t = ${tp.toFixed(2)})`);
    // export MP4 at 360p
    await S(() => { window.QC_NO_PICKER = true; });
    await page.click("#btnExport");
    await page.waitForSelector("dialog[open]");
    await page.selectOption("dialog select >> nth=0", "mp4");
    await page.selectOption("dialog select >> nth=1", "360");
    const dl = page.waitForEvent("download", { timeout: 120000 });
    await page.click("#doExport");
    const file = await dl;
    const out = `/tmp/qc-e2e-${label}.mp4`;
    await file.saveAs(out);
    const probe = JSON.parse(execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration:stream=codec_name,width,height", "-of", "json", out]).toString());
    const vs = probe.streams.find((s) => s.width), as = probe.streams.find((s) => !s.width);
    const dur = +probe.format.duration, want = await S(() => window.QC.p.clips.reduce((d, c) => Math.max(d, c.start + c.duration), 0));
    ok(vs && vs.height === 360 && as && Math.abs(dur - want) < 0.25, `exported ${fs.statSync(out).size} bytes: ${vs && vs.codec_name} ${vs && vs.width}x${vs && vs.height} + ${as && as.codec_name}, ${dur.toFixed(2)} s (timeline ${want.toFixed(2)} s)`);
    // check a frame: at 1 s the title is drawn over the colour bars
    // save the project (HyperFrames ZIP) and open it again
    const zl = page.waitForEvent("download");
    await page.keyboard.press(`${mod}+s`);
    const zipF = await zl;
    const zp = `/tmp/qc-e2e-${label}.zip`;
    await zipF.saveAs(zp);
    const list = execFileSync("unzip", ["-l", zp]).toString();
    const html = execFileSync("unzip", ["-p", zp, "index.html"]).toString();
    ok(/index\.html/.test(list) && /quickclips\.json/.test(list) && /assets\/count\.mp4/.test(list), "project ZIP has index.html, quickclips.json and the media");
    ok(/data-composition-id="main"/.test(html) && /data-media-start=/.test(html) && /window\.__timelines\["main"\]/.test(html), "index.html is a HyperFrames composition");
    const nBefore = await S(() => window.QC.p.clips.length);
    await page.setInputFiles("#fileProject", zp);
    await page.waitForFunction((n) => window.QC.p.clips.length === n && document.querySelector("#start").hidden, nBefore, { timeout: 20000 });
    ok(true, "the ZIP opens again with its " + nBefore + " clips");
    // reload: the project comes back from the browser's storage
    await page.waitForTimeout(1500);
    await page.reload();
    await page.waitForFunction((n) => window.QC && window.QC.p && window.QC.p.clips.length === n, nBefore, { timeout: 20000 });
    ok(await page.isHidden("#start"), "after a reload the video is open again");
    await page.waitForTimeout(800);
    const px = await S(() => { const c = document.querySelector("#view"); const g = document.createElement("canvas"); g.width = c.width; g.height = c.height; const x = g.getContext("2d"); x.drawImage(c, 0, 0); const d = x.getImageData(c.width >> 2, c.height >> 1, 1, 1).data; return [...d]; });
    ok(px[0] + px[1] + px[2] > 60, "preview shows the video after a reload: " + px);
  } catch (e) { ok(false, "exception: " + e.message.split("\n")[0]); }
  ok(errors.length === 0, "no errors in the console" + (errors.length ? ": " + errors.slice(0, 3).join(" | ") : ""));
  console.log(`== ${label}`);
  for (const l of log) console.log("  " + l);
  await browser.close();
}
process.exit(failed ? 1 : 0);
