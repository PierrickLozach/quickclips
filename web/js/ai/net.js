/* Quickcli.ps AI studio - how the editor reaches AI providers.
 *
 * With the user's own key, typed in AI › Settings and kept in this browser (on this device, or for
 * this tab only). Most APIs answer web pages, so this page calls them directly. The few that refuse
 * web pages (Runway, Replicate) are reached through the site's relay (/api/relay), which forwards
 * the request and keeps nothing. Amazon Web Services requests are signed here (aws.js). */
import { S } from "../state.js";

const KEYS = "qc.ai.keys", PREFS = "qc.ai.prefs";
try { localStorage.removeItem("qc.ai.bridge"); } catch (e) {}           // left by the former local bridge
const read = (store, k, d) => { try { return JSON.parse(store.getItem(k)) ?? d; } catch (e) { return d; } };

/* ------------------------------------------------------------------ keys and preferences */
export const prefs = () => read(localStorage, PREFS, {});
export function setPref(k, v) { const p = prefs(); if (v === undefined) delete p[k]; else p[k] = v; localStorage.setItem(PREFS, JSON.stringify(p)); }
/** A key kept in this browser: in this tab only (sessionStorage) or on this device (localStorage). */
export function key(provider) { return read(sessionStorage, KEYS, {})[provider] || read(localStorage, KEYS, {})[provider] || ""; }
export function setKey(provider, value, { remember = true } = {}) {
  for (const st of [localStorage, sessionStorage]) { const all = read(st, KEYS, {}); delete all[provider]; st.setItem(KEYS, JSON.stringify(all)); }
  if (!value) return;
  const st = remember ? localStorage : sessionStorage, all = read(st, KEYS, {});
  all[provider] = value; st.setItem(KEYS, JSON.stringify(all));
}
export const keyRemembered = (provider) => !!read(localStorage, KEYS, {})[provider];

/* ------------------------------------------------------------------ calling a provider */
export function aiError(message, code = "error", extra = {}) { const e = new Error(message); e.code = code; Object.assign(e, extra); return e; }
export async function readJSON(r) {
  const text = await r.text();
  let j = null; try { j = text ? JSON.parse(text) : {}; } catch (e) {}
  if (!r.ok) {
    const msg = (j && (j.error && (j.error.message || (typeof j.error === "string" && j.error)) || j.message || j.detail && (typeof j.detail === "string" ? j.detail : JSON.stringify(j.detail)))) || text.slice(0, 300) || `HTTP ${r.status}`;
    throw aiError(String(msg), (j && j.code) || "http_" + r.status, { status: r.status });
  }
  return j ?? {};
}
/** fetch() a provider endpoint (path on its base URL), with the saved key; through the relay
 *  when its API refuses web pages. */
export async function call(def, path, init = {}) {
  const k = key(def.id);
  if (!k) throw aiError(`${def.name} is not connected: add its API key in AI › Settings.`, "not_setup");
  const headers = { ...(init.headers || {}), ...def.auth(k) };
  // always the provider's own address: a key is never sent anywhere else (no address set in the browser)
  const url = def.base + path;
  if (!sameOrigin(url, def.base)) throw aiError(`${def.name}: refused an address outside ${new URL(def.base).host}.`, "bad_url");
  try {
    if (def.cors === false) return await fetch(`/api/relay?url=${encodeURIComponent(url)}`, { ...init, headers });
    return await fetch(url, { ...init, headers });
  } catch (e) { throw aiError(`${def.name} could not be reached (${e.message}).`, "network"); }
}
/** Check a key with a cheap request of the provider (def.check: path, or a function). */
export async function checkKey(def) {
  if (!def.check) return true;
  const r = await call(def, def.check, { headers: def.checkHeaders || {} });
  if (!r.ok) await readJSON(r);                 // throws the provider's own message
  return true;
}
export const callJSON = async (def, path, body, init = {}) => readJSON(await call(def, path, body === undefined ? init : { method: "POST", ...init, headers: { "content-type": "application/json", ...(init.headers || {}) }, body: JSON.stringify(body) }));

/** Same scheme, host and port: a prefix test would also accept https://queue.fal.run.evil.example (OWASP A07). */
export function sameOrigin(url, base) { try { return new URL(url).origin === new URL(base).origin; } catch (e) { return false; } }
/** A path on the provider's own address, from a full address the provider sent back (status, result, cancel). */
export function ownPath(def, url) {
  if (!sameOrigin(url, def.base)) throw aiError(`${def.name} sent an address outside ${new URL(def.base).host}: not followed.`, "bad_url");
  const u = new URL(url), b = new URL(def.base);
  return (u.pathname.startsWith(b.pathname) ? u.pathname.slice(b.pathname.replace(/\/$/, "").length) : u.pathname) + u.search;
}
/** Download a result file: directly when its server allows it, else through the relay. */
export async function download(url, def = null) {
  if (url.startsWith("data:") || url.startsWith("blob:")) return (await fetch(url)).blob();
  if (!/^https:\/\//i.test(url)) throw aiError("The result is not at a secure (https) address.", "bad_url");
  const sameApi = def && sameOrigin(url, def.base);
  const headers = sameApi && key(def.id) ? def.auth(key(def.id)) : {};
  if (!(def && def.cors === false && sameApi)) {
    try { const r = await fetch(url, { headers, mode: "cors", credentials: "omit" }); if (r.ok) return await r.blob(); } catch (e) { /* refused: try the relay */ }
  }
  const r = await fetch(`/api/relay?url=${encodeURIComponent(url)}`, { headers: sameApi ? headers : {} });
  if (!r.ok) throw aiError(`The result could not be downloaded (HTTP ${r.status}).`, "download");
  return r.blob();
}

/* ------------------------------------------------------------------ small helpers */
export const sleep = (ms, signal) => new Promise((res, rej) => { const t = setTimeout(res, ms); if (signal) signal.addEventListener("abort", () => { clearTimeout(t); rej(aiError("Cancelled.", "cancelled")); }, { once: true }); });
export async function toBase64(blob) {
  const b = new Uint8Array(await blob.arrayBuffer());
  let s = "";
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000));
  return btoa(s);
}
export const toDataURL = async (blob) => `data:${blob.type || "application/octet-stream"};base64,${await toBase64(blob)}`;
export const fromBase64 = (b64, type) => new Blob([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], { type });
export const projectRatio = () => (S.p ? S.p.width / S.p.height : 16 / 9);
/** The allowed value nearest the project's shape ("16:9" style strings). */
export function nearestRatio(list, r = projectRatio()) {
  const val = (s) => { const [a, b] = String(s).split(/[:x×]/).map(Number); return a / b; };
  return list.reduce((best, s) => (Math.abs(Math.log(val(s) / r)) < Math.abs(Math.log(val(best) / r)) ? s : best), list[0]);
}
