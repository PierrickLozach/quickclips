// Quickcli.ps - dragging the playhead shows the frames and plays the sound while it moves.
// Fixture longgop.mp4: 75 s, 25 fps, a keyframe only every 30 s (like Zoom recordings), the frame
// number drawn as 12 black/white blocks in the top half, a 440 Hz tone.
// QC_BIG=/path/to/video.mp4 also times scrubbing a real recording (not part of the suite).
// Run: node scrub.pw.mjs [chrome|firefox|webkit|all]
import { chromium, firefox, webkit } from "playwright";

const BASE = process.env.QC_BASE || "http://127.0.0.1:8790";
const APP = process.env.QC_APP || `${BASE}/web/index.html`;
const which = process.argv[2] || "all";
const FX = new URL("../fixtures/", import.meta.url).pathname;
const engines = { chrome: () => chromium.launch({ channel: "chrome" }), firefox: () => firefox.launch({ firefoxUserPrefs: { "media.autoplay.default": 0 } }), webkit: () => webkit.launch() };
let failed = 0;

// counts the sound bits the editor starts (AudioBufferSourceNode.start)
const COUNT_AUDIO = () => {
  window.__starts = 0;
  const P = (window.AudioBufferSourceNode || {}).prototype;
  if (P && P.start) { const o = P.start; P.start = function (...a) { window.__starts++; return o.apply(this, a); }; }
};

for (const [label, launch] of Object.entries(engines)) {
  if (which !== "all" && which !== label) continue;
  const browser = await launch();
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await ctx.addInitScript(COUNT_AUDIO);
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const log = [];
  const ok = (c, m) => { log.push((c ? "ok   " : "FAIL ") + m); if (!c) failed++; };
  // the frame number the preview shows (null when it shows no fixture frame)
  const shown = () => page.evaluate(() => {
    const gl = document.getElementById("view").getContext("webgl");
    const W = gl.drawingBufferWidth, H = gl.drawingBufferHeight, px = new Uint8Array(4);
    let n = 0;
    for (let i = 0; i < 12; i++) {
      gl.readPixels(Math.floor(((i + 0.5) / 12) * W), Math.floor(H * 0.75), 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);   // GL rows bottom up: 0.75 = top quarter
      if (px[0] > 160) n += 2 ** i; else if (px[0] > 90) return null;
    }
    return n;
  });
  const frameOf = (t) => Math.round(t * 25);
  try {
    await page.goto(APP + (APP.includes("?") ? "&" : "?") + "lang=en");
    await page.waitForSelector("#start:not([hidden]) .size");
    await page.click(".size >> nth=0");
    await page.setInputFiles("#fileMedia", [FX + "longgop.mp4"]);
    await page.waitForFunction(() => window.QC.p.clips.length >= 1, null, { timeout: 20000 });
    await page.click("#btnFit");
    // film strip: pictures on the timeline soon, and kept for the next visit
    const strip = () => page.evaluate(() => {
      const e = [...window.QC.pool.m.values()][0], cv = document.querySelector(".clip.video canvas");
      let lit = 0;
      if (cv) { const g = cv.getContext("2d").getImageData(0, 0, cv.width, cv.height).data; for (let i = 0; i < g.length; i += 16) if (g[i] > 150) lit++; }
      return { n: e ? e.thumbs.length : 0, lit, card: !!document.querySelector(".media-card canvas") };
    });
    let t0 = Date.now(), st;
    while (Date.now() - t0 < 15000) { st = await strip(); if (st.n >= 40 && st.lit > 50 && st.card) break; await page.waitForTimeout(100); }
    ok(st.n >= 40 && st.lit > 50, `film strip drawn on the timeline (${st.n} pictures, ${st.lit} light pixels, ${Date.now() - t0} ms)`);
    ok(st.card, `the media card shows a picture`);
    await page.waitForFunction(() => [...window.QC.pool.m.values()][0].ready, null, { timeout: 15000 });
    await page.waitForTimeout(300);
    await page.reload();
    t0 = Date.now();
    await page.waitForFunction(() => window.QC && window.QC.pool && window.QC.pool.m.size > 0, null, { timeout: 15000 });
    while (Date.now() - t0 < 3000) { st = await strip(); if (st.n >= 40 && st.lit > 50) break; await page.waitForTimeout(25); }
    ok(st.n >= 40 && st.lit > 50 && Date.now() - t0 < 1500, `after a reload the film strip is back at once (${st.n} pictures in ${Date.now() - t0} ms)`);
    await page.click("#btnFit");
    await page.waitForTimeout(1500);
    const f0 = await shown();
    ok(f0 === 0, `preview shows frame 0 at the start (${f0})`);

    const ruler = await page.locator("#ruler").boundingBox();
    const xAt = (t) => page.evaluate((t) => { const s = document.getElementById("tlScroll"); return s.getBoundingClientRect().left - s.scrollLeft + t * window.QC.pps; }, t);
    const y = ruler.y + ruler.height / 2;

    // 1. drag forward from 5 s to 50 s (past the keyframe at 30 s) in ~0.8 s
    await page.mouse.move(await xAt(5), y);
    await page.mouse.down();
    const seen = new Set(), starts0 = await page.evaluate(() => window.__starts);
    const x1 = await xAt(50), xs = await xAt(5);
    for (let i = 1; i <= 40; i++) {
      await page.mouse.move(xs + ((x1 - xs) * i) / 40, y);
      await page.waitForTimeout(20);
      const f = await shown(); if (f !== null) seen.add(f);
    }
    const tHeld = await page.evaluate(() => window.QC.t);
    // still holding the button: the frame under the playhead arrives without letting go
    t0 = Date.now(); let f = null;
    while (Date.now() - t0 < 3000) { f = await shown(); if (f === frameOf(tHeld)) break; await page.waitForTimeout(25); }
    const settle = Date.now() - t0;
    ok(seen.size >= 5, `the preview changed while dragging (${seen.size} different frames seen)`);
    ok(f === frameOf(tHeld), `exact frame shown while still holding (frame ${f}, wanted ${frameOf(tHeld)}, after ${settle} ms)`);
    ok(settle < 1500, `exact frame within 1.5 s of the last move (${settle} ms)`);
    const starts1 = await page.evaluate(() => window.__starts);
    ok(starts1 - starts0 >= 3, `sound played while dragging (${starts1 - starts0} bits)`);
    await page.waitForTimeout(400);
    const starts2 = await page.evaluate(() => window.__starts);
    await page.waitForTimeout(400);
    const starts3 = await page.evaluate(() => window.__starts);
    ok(starts3 === starts2, `silent while the playhead holds still (${starts3 - starts2} bits)`);
    await page.mouse.up();

    // 2. jump back to 25 s (decoded from the keyframe at 0 s): something shows at once, then the exact frame
    await page.mouse.move(await xAt(25), y);
    await page.mouse.down();
    t0 = Date.now();
    let first = null;
    while (Date.now() - t0 < 3000) { const g = await shown(); if (g !== null && g !== frameOf(tHeld)) { first = Date.now() - t0; break; } await page.waitForTimeout(10); }
    ok(first !== null && first < 400, `after a jump back a new picture shows quickly (${first} ms)`);
    await page.mouse.up();
    const tBack = await page.evaluate(() => window.QC.t);
    t0 = Date.now();
    while (Date.now() - t0 < 4000) { f = await shown(); if (f === frameOf(tBack)) break; await page.waitForTimeout(25); }
    ok(f === frameOf(tBack), `then the exact frame (${f}, wanted ${frameOf(tBack)}, ${Date.now() - t0} ms)`);
    const startsAfter = await page.evaluate(() => window.__starts);
    await page.waitForTimeout(500);
    ok((await page.evaluate(() => window.__starts)) === startsAfter, `no sound after letting go`);
    ok(!(await page.evaluate(() => document.body.classList.contains("scrubbing"))), `scrubbing ends with the drag`);

    // 3. the playhead line can be grabbed over the tracks
    const ph = await page.locator("#playhead .grip").boundingBox();
    const lane = await page.locator(".lane >> nth=0").boundingBox();
    await page.mouse.move(ph.x + ph.width / 2, lane.y + lane.height / 2);
    await page.mouse.down();
    await page.mouse.move(await xAt(12), lane.y + lane.height / 2, { steps: 8 });
    await page.mouse.up();
    const tGrip = await page.evaluate(() => window.QC.t);
    ok(Math.abs(tGrip - 12) < 0.2, `dragging the playhead line over the tracks moves it (${tGrip.toFixed(2)} s)`);
    const sel = await page.evaluate(() => window.QC.sel.size);
    ok(sel === 0, `…without selecting or moving the clip under it (${sel} selected)`);
    t0 = Date.now();
    while (Date.now() - t0 < 3000) { f = await shown(); if (f === frameOf(tGrip)) break; await page.waitForTimeout(25); }
    ok(f === frameOf(tGrip), `and shows its frame (${f}, wanted ${frameOf(tGrip)})`);

    // 4. playback still works after scrubbing, and dragging during playback pauses then resumes it
    await page.click("#btnPlay");
    await page.waitForTimeout(700);
    const tp = await page.evaluate(() => window.QC.t);
    ok(tp > tGrip + 0.3, `plays after scrubbing (${tGrip.toFixed(2)} → ${tp.toFixed(2)} s)`);
    await page.mouse.move(await xAt(40), y); await page.mouse.down();
    ok(!(await page.evaluate(() => window.QC.playing)), `dragging pauses playback`);
    await page.mouse.move(await xAt(41), y, { steps: 4 }); await page.mouse.up();
    await page.waitForTimeout(500);
    const tr2 = await page.evaluate(() => [window.QC.playing, window.QC.t]);
    ok(tr2[0] && tr2[1] > 41, `and playback resumes from there (${tr2[1].toFixed(2)} s)`);
    await page.click("#btnPlay");

    if (process.env.QC_BIG && label === "chrome") {
      // a real long recording: time from the last move to the exact frame, over a few jumps
      await page.evaluate(() => { sessionStorage.removeItem("qc.open"); });
      await page.goto(APP + (APP.includes("?") ? "&" : "?") + "lang=en");
      await page.click(".size >> nth=0");
      await page.setInputFiles("#fileMedia", [process.env.QC_BIG]);
      await page.waitForFunction(() => window.QC.p.clips.length >= 1, null, { timeout: 60000 });
      await page.click("#btnFit"); await page.waitForTimeout(2000);
      const D = await page.evaluate(() => window.QC.p.clips[0].duration);
      for (const [a, b] of [[0.1, 0.3], [0.3, 0.12], [0.5, 0.52], [0.8, 0.6]]) {
        await page.mouse.move(await xAt(D * a), y); await page.mouse.down();
        const v0 = await page.evaluate(() => window.QC.renderer.readers.values().next().value?.r.version || 0);
        const tStart = Date.now();
        await page.mouse.move(await xAt(D * b), y, { steps: 20 });
        const moved = Date.now() - tStart;
        const r = await page.evaluate(async () => {
          const R = window.QC.renderer.readers.values().next().value.r, c = window.QC.p.clips.find((c) => c.type === "video");
          const target = window.QC.t - c.start + (c.in || 0), t0 = performance.now();
          const at = () => R.painted && Math.abs(R.painted.timestamp - target) < 0.041;
          while (performance.now() - t0 < 5000 && !at()) await new Promise((x) => setTimeout(x, 5));
          return { exact: Math.round(performance.now() - t0), ok: at(), painted: R.painted && R.painted.timestamp, target };
        });
        await page.mouse.up();
        log.push(`info drag ${Math.round(D * a)} s → ${Math.round(D * b)} s (${moved} ms of moves): exact frame ${r.exact} ms after the last move (${r.ok ? "ok" : "NOT REACHED " + r.painted + " vs " + r.target})`);
        void v0;
      }
    }
    ok(errors.length === 0, `no page errors (${errors.join(" | ")})`);
  } catch (e) { ok(false, "exception: " + e.message.split("\n")[0]); }
  console.log(`== ${label}\n` + log.join("\n"));
  await browser.close();
}
console.log(failed ? `\n${failed} FAILED` : "\nscrub: all checks passed");
process.exit(failed ? 1 : 0);
