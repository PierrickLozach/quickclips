// Website checks on the built site (wrangler dev on 8787, or QC_SITE=https://… for the live site):
// every page of every language has its title, description, canonical and hreflang links, valid
// structured data, one h1, no request to another site and no console error; security headers;
// robots.txt, sitemap.xml, security.txt; the 404 page; language redirect for visitors but not for
// search engines; right-to-left pages; the editor translated in every language.
// Usage: node site.pw.mjs [chrome|firefox|webkit|all]
import { chromium, firefox, webkit } from "playwright";
import fs from "node:fs";
const SITE = (process.env.QC_SITE || "http://127.0.0.1:8787").replace(/\/$/, "");
const which = process.argv[2] || "chrome";
const ROOT = new URL("../../", import.meta.url).pathname;
const cfg = JSON.parse(fs.readFileSync(ROOT + "site/site.json"));
const LANGS = (process.env.QC_LANGS || cfg.languages.join(",")).split(",");
const pages = fs.readdirSync(ROOT + "site/pages/en").filter((f) => f.endsWith(".html")).map((f) => f.replace(/\.html$/, ""));
const langsOf = (slug) => { const m = /langs:\s*(.*)/.exec(fs.readFileSync(ROOT + `site/pages/en/${slug}.html`, "utf8").slice(0, 600)); return m ? m[1].split(",").map((x) => x.trim()) : LANGS; };
const engines = { chrome: () => chromium.launch({ channel: "chrome" }), firefox: () => firefox.launch(), webkit: () => webkit.launch() };
let failed = 0;
const log = [];
const ok = (c, m) => { if (!c || process.env.V) log.push((c ? "ok   " : "FAIL ") + m); if (!c) failed++; };

// ---------------------------------------------------------------- HTTP (no browser)
const head = await fetch(SITE + "/");
ok(head.status === 200, "home page answers 200");
const csp = head.headers.get("content-security-policy") || "";
ok(/default-src 'self'/.test(csp) && /frame-ancestors 'none'/.test(csp) && !/unsafe-inline/.test(csp), "strict Content-Security-Policy on pages");
for (const h of ["x-content-type-options", "referrer-policy", "strict-transport-security", "permissions-policy", "cross-origin-opener-policy"]) ok(!!head.headers.get(h), `header ${h}`);
const app = await fetch(SITE + "/app/");
ok(/wasm-unsafe-eval/.test(app.headers.get("content-security-policy") || "") && /microphone=\(self\)/.test(app.headers.get("permissions-policy") || ""), "the editor's own policy (WebAssembly, microphone)");
const robots = await (await fetch(SITE + "/robots.txt")).text();
ok(/Sitemap: https?:\/\//.test(robots) && /GPTBot/.test(robots) && /ai-train=no/.test(robots), "robots.txt: sitemap, AI training refused");
// search engines: the workers.dev address is never indexed (the domain is); licence and security.txt files never
const xr = (r) => r.headers.get("x-robots-tag") || "";
const workersDev = /\.workers\.dev$/.test(new URL(SITE).hostname);
ok(workersDev ? /noindex/.test(xr(head)) : !/noindex/.test(xr(head)), workersDev ? "workers.dev address: X-Robots-Tag noindex" : "home page indexable (no noindex header)");
for (const f of ["/app/LICENSE.txt", "/app/NOTICE.txt", "/.well-known/security.txt"]) ok(/noindex/.test(xr(await fetch(SITE + f))), `${f}: X-Robots-Tag noindex`);
const sm = await (await fetch(SITE + "/sitemap.xml")).text();
const locs = [...sm.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
const indexable = pages.filter((s) => s !== "404" && !/noindex/.test(fs.readFileSync(ROOT + `site/pages/en/${s}.html`, "utf8").slice(0, 400)));
const expected = indexable.reduce((n, s) => n + langsOf(s).filter((l) => LANGS.includes(l)).length, 0) + 1;
ok(locs.length === expected, `sitemap has ${locs.length} addresses (expected ${expected})`);
ok(/^Contact: mailto:/m.test(await (await fetch(SITE + "/.well-known/security.txt")).text()), "security.txt");
const nf = await fetch(SITE + "/no-such-page");
ok(nf.status === 404 && /404/.test(await nf.text()), "unknown address: the 404 page with status 404");
for (const f of ["/app/LICENSE.txt", "/app/NOTICE.txt", "/icon.png", "/assets/og.png", "/assets/editor.webp", "/manifest.webmanifest"]) ok((await fetch(SITE + f)).status === 200, f);

// ---------------------------------------------------------------- pages in a browser
for (const [label, launch] of Object.entries(engines)) {
  if (which !== "all" && which !== label) continue;
  const browser = await launch();
  const ctx = await browser.newContext({ locale: "en-US" });
  const page = await ctx.newPage();
  const errors = [], outside = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  page.on("request", (r) => { const u = new URL(r.url()); if (!u.href.startsWith(SITE) && !["data:", "blob:"].includes(u.protocol)) outside.push(u.href); });
  const titles = new Set();
  let checked = 0;
  for (const l of LANGS) for (const slug of pages) {
    if (!langsOf(slug).includes(l)) continue;
    const path = (l === "en" ? "/" : `/${l}/`) + (slug === "index" ? "" : slug);
    await page.addInitScript((lang) => { try { localStorage.setItem("qclp.lang", lang); } catch (e) {} }, l);
    const res = await page.goto(SITE + path);
    const d = await page.evaluate(() => ({
      lang: document.documentElement.lang, dir: document.documentElement.dir, title: document.title,
      desc: (document.querySelector('meta[name="description"]') || {}).content || "", canon: (document.querySelector('link[rel="canonical"]') || {}).href || "",
      alts: [...document.querySelectorAll('link[rel="alternate"][hreflang]')].map((x) => x.hreflang), h1: document.querySelectorAll("h1").length,
      ld: [...document.querySelectorAll('script[type="application/ld+json"]')].map((s) => { try { return JSON.parse(s.textContent)["@type"]; } catch (e) { return "INVALID"; } }),
      robots: (document.querySelector('meta[name="robots"]') || {}).content || "", path: location.pathname,
    }));
    const want = slug === "404" ? 200 : 200;
    checked++;
    ok(res.status() === want || (slug === "404" && res.status() === 404), `${path}: status ${res.status()}`);
    ok(d.lang === l, `${path}: lang ${d.lang}`);
    ok(d.dir === (["ar", "he"].includes(l) ? "rtl" : "ltr"), `${path}: dir ${d.dir}`);
    ok(d.title && d.desc.length > (d.robots || slug === "404" ? 5 : (["zh", "ja"].includes(l) ? 20 : 40)), `${path}: title and description`);
    ok(d.h1 === 1, `${path}: one h1 (${d.h1})`);
    if (slug === "404") continue;
    ok(d.canon === cfg.url + path || d.canon.endsWith(path), `${path}: canonical ${d.canon}`);
    ok(d.alts.includes("x-default") && d.alts.includes(l), `${path}: hreflang ${d.alts.join(",")}`);
    ok(d.ld.length && !d.ld.includes("INVALID") && d.ld.includes("BreadcrumbList") !== (slug === "index"), `${path}: structured data ${d.ld.join(",")}`);
    if (!d.robots) { ok(!titles.has(d.title), `${path}: title unique`); titles.add(d.title); }
  }
  ok(checked > 0, `${checked} pages checked in ${label}`);
  // a visitor whose browser is in French lands on /fr/; a search engine is not redirected
  const fr = await browser.newContext({ locale: "fr-FR" });
  const pf = await fr.newPage(); await pf.goto(SITE + "/privacy"); await pf.waitForTimeout(300);
  ok(!LANGS.includes("fr") || new URL(pf.url()).pathname === "/fr/privacy", "French browser goes to /fr/privacy: " + new URL(pf.url()).pathname);
  const bot = await browser.newContext({ locale: "fr-FR", userAgent: "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)" });
  const pb = await bot.newPage(); await pb.goto(SITE + "/privacy"); await pb.waitForTimeout(300);
  ok(new URL(pb.url()).pathname === "/privacy", "Googlebot stays on /privacy");
  // the editor in each language: its main buttons are translated
  const ed = await browser.newContext({ locale: "en-US" });
  for (const l of LANGS) {
    const pe = await ed.newPage();
    pe.on("pageerror", (e) => errors.push(`app ${l}: ${e.message}`));
    await pe.goto(SITE + `/app/?lang=${l}`);
    await pe.waitForFunction(() => !document.documentElement.classList.contains("i18n-wait"), null, { timeout: 8000 });
    const r = await pe.evaluate(() => ({ dir: document.documentElement.dir, exp: document.querySelector("#btnExport span").textContent, drop: document.querySelector(".drop-title").textContent }));
    if (l === "en") ok(r.exp === "Export", "editor in English");
    else {
      const dict = JSON.parse(fs.readFileSync(ROOT + `web/i18n/${l}.json`)).strings;
      ok(r.exp === dict["Export"] && r.drop === dict["Drop videos, sounds or pictures here"], `editor in ${l}: “${r.exp}”, “${r.drop.slice(0, 40)}”`);
    }
    ok(r.dir === (["ar", "he"].includes(l) ? "rtl" : "ltr"), `editor ${l}: dir ${r.dir}`);
    await pe.close();
  }
  ok(!errors.length, `${label}: no errors` + (errors.length ? ": " + [...new Set(errors)].slice(0, 3).join(" | ") : ""));
  ok(!outside.length, `${label}: no request to another site` + (outside.length ? ": " + [...new Set(outside)].slice(0, 3).join(" ") : ""));
  await browser.close();
}
console.log(log.join("\n"));
console.log(failed ? `${failed} FAILED` : "site: all checks passed");
process.exit(failed ? 1 : 0);
