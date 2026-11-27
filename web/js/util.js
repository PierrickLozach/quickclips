/* Quickcli.ps - small helpers shared by every module. */
export const $ = (s, el = document) => el.querySelector(s);
export const $$ = (s, el = document) => [...el.querySelectorAll(s)];
export const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
export const lerp = (a, b, p) => a + (b - a) * p;
export const uid = (p = "c") => p + Math.random().toString(36).slice(2, 9);
export const t = (s) => (window.I18N ? window.I18N.t(s) : s);
/** "{n} clips" with values, translated as a pattern. */
export const tf = (s, vals) => t(s).replace(/\{(\w+)\}/g, (m, k) => (k in vals ? vals[k] : m));

/** Create an element: h("button.btn.primary", {onclick}, "Text", child…) */
export function h(tag, attrs = {}, ...kids) {
  const [name, ...cls] = tag.split(".");
  const e = document.createElement(name || "div");
  if (cls.length) e.className = cls.join(" ");
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else if (k === "style" && typeof v === "object") for (const [sk, sv] of Object.entries(v)) { if (sk.startsWith("--")) e.style.setProperty(sk, sv); else e.style[sk] = sv; }
    else if (k === "dataset") Object.assign(e.dataset, v);
    else if (k in e && typeof v !== "string") e[k] = v;
    else e.setAttribute(k, v === true ? "" : v);
  }
  for (const k of kids.flat()) if (k !== null && k !== undefined && k !== false) e.append(k instanceof Node ? k : String(k));
  return e;
}

/** 75.5 -> "1:15.50" (hundredths), or with frames "1:15:15" when fps given. */
export function fmtTime(s, fps = 0, long = false) {
  s = Math.max(0, s || 0);
  const m = Math.floor(s / 60), sec = s - m * 60;
  if (fps) {
    const f = Math.floor((sec % 1) * fps + 1e-6);
    return `${m}:${String(Math.floor(sec)).padStart(2, "0")}:${String(f).padStart(2, "0")}`;
  }
  const hh = Math.floor(m / 60);
  const body = `${String(Math.floor(sec)).padStart(2, "0")}.${String(Math.floor((sec % 1) * 100 + 1e-6)).padStart(2, "0")}`;
  if (hh || long) return `${hh}:${String(m % 60).padStart(2, "0")}:${body}`;
  return `${m}:${body}`;
}
/** "1:15.5", "75", "1:02:03" -> seconds (NaN when unreadable). */
export function parseTime(str) {
  const p = String(str).trim().replace(",", ".").split(":").map(Number);
  if (!p.length || p.some((x) => !isFinite(x))) return NaN;
  return p.reduce((a, x) => a * 60 + x, 0);
}
export const fmtSize = (b) => (b < 1e6 ? `${Math.max(1, Math.round(b / 1e3))} KB` : b < 1e9 ? `${(b / 1e6).toFixed(b < 1e7 ? 1 : 0)} MB` : `${(b / 1e9).toFixed(2)} GB`);

/* ---------------------------------------------------------------- easing (GSAP names where they exist) */
const back = 1.70158;
export const EASES = {
  linear: (p) => p,
  hold: (p) => (p < 1 ? 0 : 1),
  in: (p) => p * p * p,                                   // power2.in-ish
  out: (p) => 1 - Math.pow(1 - p, 3),
  inout: (p) => (p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2),
  back: (p) => 1 + (back + 1) * Math.pow(p - 1, 3) + back * Math.pow(p - 1, 2),
  bounce: (p) => {
    const n = 7.5625, d = 2.75;
    if (p < 1 / d) return n * p * p;
    if (p < 2 / d) return n * (p -= 1.5 / d) * p + 0.75;
    if (p < 2.5 / d) return n * (p -= 2.25 / d) * p + 0.9375;
    return n * (p -= 2.625 / d) * p + 0.984375;
  },
  elastic: (p) => (p === 0 || p === 1 ? p : Math.pow(2, -10 * p) * Math.sin((p * 10 - 0.75) * ((2 * Math.PI) / 3)) + 1),
};
export const ease = (name, p) => (EASES[name] || EASES.linear)(clamp(p, 0, 1));
/** Our ease names as GSAP eases (HyperFrames export). */
export const GSAP_EASE = { linear: "none", hold: "steps(1)", in: "power2.in", out: "power2.out", inout: "power2.inOut", back: "back.out(1.7)", bounce: "bounce.out", elastic: "elastic.out(1, 0.3)" };

export function download(blob, name) {
  const a = h("a", { href: URL.createObjectURL(blob), download: name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const nextFrame = () => new Promise((r) => requestAnimationFrame(() => r()));

/** #rrggbb -> [r, g, b] in 0..1 */
export function rgb(hex) {
  const m = /^#?([0-9a-f]{6})/i.exec(hex || "#000000");
  const n = parseInt(m ? m[1] : "000000", 16);
  return [(n >> 16) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}
export const safeName = (s) => String(s || "video").replace(/[\\/:*?"<>|\u0000-\u001f]+/g, "-").replace(/\s+/g, " ").trim().slice(0, 80) || "video";
export const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

/** A tiny event emitter. */
export class Emitter {
  constructor() { this.l = {}; }
  on(n, f) { (this.l[n] ||= new Set()).add(f); return () => this.l[n].delete(f); }
  emit(n, ...a) { for (const f of this.l[n] || []) { try { f(...a); } catch (e) { console.error(e); } } }
}
