// Quickcli.ps - when the website may not reach the bridge (company or browser settings, Safari),
// Connect opens the editor served by the bridge with the open video. Needs the bridge running
// (node bridge/bridge.mjs) and the live site. Run: node handoff.pw.mjs
import { chromium } from "playwright";
const b = await chromium.launch({ channel: "chrome" });
const ctx = await b.newContext({ viewport: { width: 1440, height: 900 } });
const p = await ctx.newPage();
// like Pierrick's Chrome: the website cannot reach 127.0.0.1
await p.route("http://127.0.0.1:*/**", (r) => r.abort("blockedbyclient"));
p.on("pageerror", (e) => console.log("pageerror", e.message));
await p.goto("https://quickclips.pierrick35.workers.dev/app/?lang=en");
await p.click(".size >> nth=0");
await p.setInputFiles("#fileMedia", [new URL("../fixtures/bright.mp4", import.meta.url).pathname]);
await p.waitForFunction(() => window.QC.p.clips.length >= 1);
await p.click('#tabs [data-tab="text"]'); await p.click(".preset >> nth=0"); await p.waitForTimeout(800);
const before = await p.evaluate(() => ({ id: window.QC.p.id, clips: window.QC.p.clips.length, media: window.QC.p.media.length }));
await p.click('#tabs [data-tab="ai"]'); await p.waitForTimeout(1000);
const [popup] = await Promise.all([ctx.waitForEvent("page", { timeout: 15000 }), p.click('button:has-text("Connect to the bridge on this computer")')]);
popup.on("pageerror", (e) => console.log("popup pageerror", e.message));
await popup.waitForFunction((id) => window.QC && window.QC.p && window.QC.p.id === id && window.QC.p.clips.length >= 2, before.id, { timeout: 30000 });
await popup.waitForTimeout(2500);
const after = await popup.evaluate(() => ({ url: location.href, id: window.QC.p.id, clips: window.QC.p.clips.length, media: window.QC.p.media.length, loaded: [...window.QC.pool.m.values()].length, paired: !!localStorage.getItem("qc.ai.bridge") }));
console.log("website:", JSON.stringify(before)); console.log("bridge editor:", JSON.stringify(after));
await popup.click('#tabs [data-tab="ai"]'); await popup.waitForTimeout(2000);
console.log("models there:", (await popup.locator('.ai-body select[aria-label="Model"] option:not([disabled])').allTextContents()).join(", "));
await popup.screenshot({ path: "/tmp/handoff.png" });
await b.close();
