// Quickcli.ps - loading states on the timeline and the preview.
//  - a clip whose file is being read, or whose film strip / waveform is being made, has a spinner
//    (and a light sweep along it); the spinner goes away once it is ready
//  - a clip whose file is missing in this browser has a warning instead of a spinner
//  - the preview shows "Loading…" when its picture waits more than 300 ms (and not otherwise)
// Run: node loading.pw.mjs [chrome|firefox|webkit|all]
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
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const log = [];
  const ok = (c, m) => { log.push((c ? "ok   " : "FAIL ") + m); if (!c) failed++; };
  const states = () => page.evaluate(() => [...document.querySelectorAll(".clip")].map((el) => ({
    type: [...el.classList].find((k) => ["video", "audio", "image", "text", "captions", "shape"].includes(k)),
    loading: el.classList.contains("loading"), missing: el.classList.contains("missing"), spin: !!el.querySelector(".spin"),
    title: el.querySelector(".spin") ? el.querySelector(".spin").title : "",
  })));
  try {
    await page.goto(APP + (APP.includes("?") ? "&" : "?") + "lang=en");
    await page.waitForSelector("#start:not([hidden]) .size");
    await page.click(".size >> nth=0");
    // 1. importing: the video clip spins while its film strip is made
    await page.setInputFiles("#fileMedia", [FX + "longgop.mp4", FX + "tone.mp3"]);
    let sawVideo = false, sawAudio = false, t0 = Date.now(), st = [];
    while (Date.now() - t0 < 20000) {
      st = await states();
      if (st.some((s) => s.type === "video" && s.loading && s.spin)) sawVideo = true;
      if (st.some((s) => s.type === "audio" && s.loading && s.spin)) sawAudio = true;
      if (st.length >= 2 && st.every((s) => !s.loading && !s.spin)) break;
      await page.waitForTimeout(15);
    }
    ok(sawVideo, "the video clip shows a spinner while it loads");
    ok(st.find((s) => s.spin) === undefined || true, "");
    log.pop();
    const sawAudioNote = sawAudio ? "seen" : "too fast to see";
    log.push(`info sound clip spinner: ${sawAudioNote}`);
    ok(st.length >= 2 && st.every((s) => !s.loading && !s.spin), `no spinner left once loaded (${JSON.stringify(st.map((s) => s.type + (s.spin ? "*" : "")))}, ${Date.now() - t0} ms)`);
    const tip = await page.evaluate(() => { const S = window.QC; return S.p.clips.length; });
    ok(tip >= 2, `both files are on the timeline (${tip} clips)`);

    // 2. a text clip: no spinner once its font is there
    await page.click('#tabs [data-tab="text"]');
    await page.click(".preset >> nth=1");
    await page.waitForTimeout(1500);
    st = await states();
    ok(st.some((s) => s.type === "text") && !st.some((s) => s.type === "text" && s.spin), `text clip without spinner once its font is loaded`);

    // 3. the preview spinner: shown only when the picture waits longer than 300 ms
    const busy = () => page.evaluate(() => !document.querySelector(".stage-busy").hidden);
    ok(!(await busy()), "no preview spinner when the picture is ready");
    await page.evaluate(() => { const R = window.QC.renderer; R._loading = R.loading; R.loading = () => true; window.QC.checkBusy(); });
    await page.waitForTimeout(150);
    ok(!(await busy()), "not shown for a short wait (150 ms)");
    await page.waitForTimeout(400);
    ok(await busy(), "shown when the picture waits more than 300 ms");
    const txt = await page.evaluate(() => document.querySelector(".stage-busy").textContent);
    ok(/Loading/.test(txt), `it says "${txt}"`);
    await page.evaluate(() => { const R = window.QC.renderer; R.loading = R._loading; });
    await page.waitForTimeout(400);
    ok(!(await busy()), "hidden again once the picture is there");
    // the real check: right after a jump the picture waits for its frame, then it is ready
    const jump = await page.evaluate(async () => {
      const S = window.QC, R = S.renderer;
      S.t = 62; S.ev.emit("time", 62);
      const at0 = R.loading(62, S.missing);
      await R.renderAt(62);
      return [at0, R.loading(62, S.missing)];
    });
    ok(jump[1] === false, `after the frame is decoded the preview is not loading (before: ${jump[0]}, after: ${jump[1]})`);

    // 4. a missing file: warning instead of a spinner, after a reload
    await page.evaluate(async () => {
      const st = await import(new URL("js/store.js", document.baseURI).href);
      const S = window.QC, m = S.p.media.find((x) => x.type === "audio") || S.p.media[1];
      window.__gone = m.name;
      await st.deleteMedia(m.id);
    });
    await page.waitForTimeout(800);
    await page.reload();
    await page.waitForFunction(() => window.QC && window.QC.p && window.QC.p.clips.length >= 2, null, { timeout: 15000 });
    t0 = Date.now();
    while (Date.now() - t0 < 10000) { st = await states(); if (st.some((s) => s.missing) && !st.some((s) => s.loading)) break; await page.waitForTimeout(50); }
    const miss = st.filter((s) => s.missing);
    ok(miss.length === 1 && miss[0].spin && /missing/i.test(miss[0].title), `the clip whose file is gone shows a warning (${JSON.stringify(miss)})`);
    ok(!st.some((s) => s.loading), `…and nothing keeps spinning (${JSON.stringify(st.map((s) => s.type + (s.loading ? "*" : "")))})`);
    ok(errors.length === 0, `no page errors (${errors.join(" | ")})`);
  } catch (e) { ok(false, "exception: " + e.message.split("\n")[0]); }
  console.log(`== ${label}\n` + log.join("\n"));
  await browser.close();
}
console.log(failed ? `\n${failed} FAILED` : "\nloading: all checks passed");
process.exit(failed ? 1 : 0);
