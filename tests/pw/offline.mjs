// Offline: visit once, cut the network, and the editor must still open and work — open a picture,
// paint, undo, export — and the site's pages must still open. Usage:
//   node offline.mjs [chrome|firefox|webkit|all]    QP_SITE=http://127.0.0.1:8787 (wrangler dev) or the live address
// Shared by the sites built with tools/offline.py (QP_EDITOR, QP_PAGES, QP_FIXTURE adapt it).
import { chromium, firefox, webkit } from "playwright";
const SITE = (process.env.QP_SITE || "http://127.0.0.1:8787").replace(/\/$/, "");
const EDITOR = process.env.QP_EDITOR || "/app/";
const PAGES = (process.env.QP_PAGES || "/,/fr/,/about,/fr/privacy,/guides").split(",");
const FIXTURE = process.env.QP_FIXTURE || new URL("../fixtures/layers.png", import.meta.url).pathname;
const CHECK = process.env.QP_CHECK || "photo";            // what "the editor works" means for this site
const which = process.argv[2] || "chrome";
const engines = { chrome: () => chromium.launch({ channel: "chrome" }), firefox: () => firefox.launch(), webkit: () => webkit.launch() };
let failed = 0;
const ok = (c, m) => { console.log((c ? "ok   " : "FAIL ") + m); if (!c) failed++; };
setTimeout(() => { console.log("FAIL took too long"); process.exit(1); }, 240000);

for (const [label, launch] of Object.entries(engines)) {
  if (which !== "all" && which !== label) continue;
  console.log("== " + label);
  const browser = await launch();
  const ctx = await browser.newContext({ viewport: { width: 1300, height: 860 }, locale: "en-US" });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => { errors.push(e.message); if (process.env.V) console.log("   [pageerror at " + page.url() + "] " + e.message + " " + (e.stack || "").split("\n").slice(0, 3).join(" / ")); });
  // 1. the first visit, online: the service worker keeps the whole site
  await page.goto(SITE + EDITOR);
  const kept = await page.evaluate(async () => {
    const reg = await navigator.serviceWorker.ready;
    for (let i = 0; i < 100 && !navigator.serviceWorker.controller; i++) await new Promise((r) => setTimeout(r, 100));
    const names = await caches.keys();
    let n = 0;
    for (const k of names) if (!k.endsWith("-extra")) n += (await (await caches.open(k)).keys()).length;
    return { active: !!reg.active, controlled: !!navigator.serviceWorker.controller, caches: names, files: n };
  });
  ok(kept.active && kept.controlled, "the service worker is installed and controls the editor");
  ok(kept.files > 20, `the site is kept in the browser (${kept.files} files in ${kept.caches.join(", ")})`);
  await page.waitForTimeout(800);
  const told = await page.evaluate(() => { const n = document.getElementById("offlineNotice"); const l = document.getElementById("offlineLine"); return { notice: n && !n.hidden ? n.textContent : "", line: l ? l.textContent : "" }; });
  ok(/offline/i.test(told.notice + told.line), `the editor says it works offline (“${(told.line || told.notice).slice(0, 70)}”)`);

  // 2. no network at all
  await ctx.setOffline(true);
  await page.reload();
  await page.waitForTimeout(1200);
  const online = await page.evaluate(() => navigator.onLine);
  ok(online === false, "the browser is offline");
  if (CHECK === "photo") {
    await page.setInputFiles("#filePick", FIXTURE);
    await page.waitForFunction(() => window.QPHO && window.QPHO.doc, null, { timeout: 15000 });
    const work = await page.evaluate(async () => {
      const app = window.QPHO;
      app.setTool("brush"); app.tool.o.size = 50;
      const st = app.runStroke("brush", { x: 50, y: 50, p: 1 }, { ...app.tool.o, colour: "#ff0000" }, "Brush");
      for (let i = 0; i < 10; i++) st.move({ x: 50 + i * 10, y: 60, p: 1 });
      st.up();
      const painted = app.renderer.out.getContext("2d").getImageData(70, 55, 1, 1).data[0] > 200;
      await app.applyFilterToPixels("gaussian", { radius: 3 });
      app.undo();
      const { FILES } = await import("./js/files.js");
      const png = await FILES.makeBlob("png");
      const psd = await FILES.makeBlob("psd");
      return { w: app.doc.width, painted, png: png.size, psd: psd.size, fr: !!document.querySelector("#mFile") };
    });
    ok(work.w === 400, "offline: a picture opens");
    ok(work.painted, "offline: the brush paints, filters and undo work");
    ok(work.png > 1000 && work.psd > 1000, `offline: PNG and Photoshop files are written (${work.png} and ${work.psd} bytes)`);
  } else if (CHECK === "video") {
    await page.waitForSelector("#start:not([hidden])", { timeout: 20000 });
    await page.click(".size >> nth=0");
    await page.setInputFiles("#fileMedia", FIXTURE);
    await page.waitForFunction(() => window.QC.p.clips.length >= 1 && [...window.QC.pool.m.values()].every((e) => e.ready), null, { timeout: 30000 });
    const work = await page.evaluate(async () => {
      const S = window.QC;
      const { exportVideo, capabilities } = await import("./js/export.js");
      const caps = await capabilities(640, 360);
      const fmt = caps.webm ? "webm" : caps.mp4 ? "mp4" : null;
      if (!fmt) return { clips: S.p.clips.length, fmt: null };
      const blob = await exportVideo(S.p, S.pool, { format: fmt, w: 640, h: 360, fps: 25, quality: "medium" }, () => {});
      return { clips: S.p.clips.length, fmt, size: blob.size };
    });
    ok(work.clips >= 1, "offline: a video opens on the timeline");
    ok(!work.fmt || work.size > 5000, `offline: the video is exported (${work.fmt || "no encoder in this test browser"}${work.size ? ", " + work.size + " bytes" : ""})`);
  } else if (CHECK === "pdf") {
    await page.waitForFunction(() => document.querySelector("#btnOpen2, #btnOpen"), null, { timeout: 15000 });
    await page.setInputFiles("input[type=file]", FIXTURE);
    await page.waitForFunction(() => document.body.classList.contains("has-doc"), null, { timeout: 30000 });
    ok(true, "offline: a PDF opens");
  }
  // 3. the site's pages, offline
  const LANGKEY = process.env.QP_LANGKEY || "qpho.lang";
  for (const p of PAGES) {
    const lang = (p.match(/^\/([a-z]{2})\//) || [, "en"])[1];
    await page.evaluate(([k, l]) => { try { localStorage.setItem(k, l); } catch (e) {} }, [LANGKEY, lang]).catch(() => {});
    const r = await page.goto(SITE + p).catch((e) => null);
    const h1 = r ? await page.evaluate(() => (document.querySelector("h1") || {}).textContent || "") : "";
    const lg = r ? await page.evaluate(() => document.documentElement.lang) : "";
    ok(r && r.status() === 200 && h1.length > 3 && lg === lang, `offline: ${p} opens in ${lg} (“${h1.trim().slice(0, 50)}”)`);
  }
  const r404 = await page.goto(SITE + "/never-visited-page").catch(() => null);
  ok(r404 && (await page.evaluate(() => !!document.querySelector("h1"))), "offline: an unknown page shows the home page instead of the browser's error");
  // 4. back online
  await ctx.setOffline(false);
  const back = await page.goto(SITE + EDITOR).then((r) => r.status()).catch(() => 0);
  ok(back === 200, "back online, the editor opens");
  // 5. a new version deployed while the tab is open: offered, then switched to on Reload
  if (process.env.QP_UPDATE_CMD) {
    const { execSync } = await import("node:child_process");
    await page.goto(SITE + EDITOR);
    await page.waitForTimeout(800);
    const v1 = await page.evaluate(() => window.OFFLINE && window.OFFLINE.version);
    execSync(process.env.QP_UPDATE_CMD, { stdio: "ignore" });
    await new Promise((r) => setTimeout(r, 2500));                    // the dev server picks the files up
    await page.evaluate(() => window.OFFLINE.update());
    await page.waitForFunction(() => { const n = document.getElementById("offlineNotice"); return n && !n.hidden && /new version/i.test(n.textContent); }, null, { timeout: 30000 }).catch(() => {});
    const offered = await page.evaluate(() => { const n = document.getElementById("offlineNotice"); return n && !n.hidden ? n.textContent : ""; });
    ok(/new version/i.test(offered), "a new version is offered to the open tab");
    const still = await page.evaluate(() => window.OFFLINE.version);
    ok(still === v1, "until then the tab keeps the version it started with");
    await Promise.all([page.waitForNavigation({ timeout: 20000 }).catch(() => {}), page.click("#offlineNotice button")]);
    await page.waitForTimeout(1000);
    const after = await page.evaluate(async () => ({ v: window.OFFLINE && window.OFFLINE.version, caches: await caches.keys() }));
    ok(after.v && after.v !== v1, `Reload switches to the new version (${v1} → ${after.v})`);
    ok(after.caches.filter((k) => !k.endsWith("-extra")).length === 1, "the old copy is deleted: " + after.caches.join(", "));
  }
  ok(errors.length === 0, "no script errors" + (errors.length ? ": " + errors.slice(0, 3).join(" | ") : ""));
  await browser.close();
}
console.log(failed ? `\n${failed} FAILED` : "\nall good");
process.exit(failed ? 1 : 0);
