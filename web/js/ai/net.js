/* Quickcli.ps AI studio - how the editor reaches AI providers.
 *
 * Two ways, per provider:
 *  - direct: this page calls the provider with an API key you typed, kept in this browser
 *    (localStorage, or only for this tab);
 *  - bridge: the Quickcli.ps bridge, a small program you run on your computer, calls it for the
 *    page (Amazon Bedrock with your local AWS configuration; keys kept in a file on your computer;
 *    providers whose API refuses web pages).
 * Nothing goes to a Quickcli.ps server: there is none. */
import { S } from "../state.js";

const KEYS = "qc.ai.keys", BRIDGE = "qc.ai.bridge", PREFS = "qc.ai.prefs";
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

/* ------------------------------------------------------------------ the bridge */
let hello = null, helloAt = 0;
export const bridgeConf = () => read(localStorage, BRIDGE, null);
export function setBridge(conf) { if (conf) localStorage.setItem(BRIDGE, JSON.stringify(conf)); else localStorage.removeItem(BRIDGE); hello = null; helloAt = 0; }
/** "#bridge=8977.TOKEN" in the address (the link the bridge prints): pair, then clean the address. */
export function pairFromLocation() {
  const m = location.hash.match(/bridge=(\d{2,5})\.([\w-]{16,})/);
  if (!m) return false;
  setBridge({ port: +m[1], token: m[2] });
  history.replaceState(null, "", location.pathname + location.search);
  return true;
}
const bridgeBase = () => { const c = bridgeConf(); return c ? `http://127.0.0.1:${c.port}` : null; };
export async function bridgeFetch(path, init = {}) {
  const c = bridgeConf();
  if (!c) throw aiError("The Quickcli.ps bridge is not paired with this browser. Start it on your computer and open the link it prints.", "no_bridge");
  let r;
  try { r = await fetch(bridgeBase() + path, { ...init, headers: { ...(init.headers || {}), "x-qc-token": c.token } }); }
  catch (e) {
    const local = location.hostname === "127.0.0.1" || location.hostname === "localhost";
    throw aiError(local ? "The Quickcli.ps bridge does not answer. Is it running on this computer? (node bridge.mjs)"
      : `This page cannot reach the Quickcli.ps bridge. Is it running? If it is, your browser blocks it: allow this site to reach devices on your local network (Chrome, Firefox), or open the editor from the bridge: http://127.0.0.1:${c.port}/app/ (Safari needs this).`, "bridge_down");
  }
  if (r.status === 401 || r.status === 403) {
    const j = await r.clone().json().catch(() => ({}));
    if (j.code === "token" || j.code === "origin") throw aiError(j.error, "bridge_" + j.code);
  }
  return r;
}
const PORTS = [8977, 8978, 8979];
/** Look for a bridge running on this computer and pair with it (it gives its token to this site).
 *  In Chrome and Firefox the first try asks permission to reach devices on the local network:
 *  call it from a click (or once the permission is granted). Returns true when paired. */
export const lastFindErrors = [];
export async function findBridge({ wait = 60000 } = {}) {
  const c = bridgeConf();
  const ports = [...new Set([...(c ? [c.port] : []), ...PORTS])];
  lastFindErrors.length = 0;
  for (const port of ports) {
    for (const opts of [{ targetAddressSpace: "loopback" }, { targetAddressSpace: "local" }, {}]) {
      try {
        const r = await fetch(`http://127.0.0.1:${port}/v1/pair`, { signal: AbortSignal.timeout(wait), ...opts });
        if (!r.ok) { lastFindErrors.push(`${port}: HTTP ${r.status}`); break; }
        const j = await r.json();
        if (j.app === "quickclips-bridge" && j.token) { setBridge({ port: j.port || port, token: j.token }); return true; }
        break;
      } catch (e) { lastFindErrors.push(`${port} ${JSON.stringify(opts)}: ${e.name}: ${e.message}`); console.warn("bridge", port, opts, e); }
    }
  }
  return false;
}
/** Pair without asking anything: on the editor served by the bridge, or once this site may reach
 *  the local network (the browser said yes before). */
export async function autoPair() {
  const here = /^(127\.0\.0\.1|localhost)$/.test(location.hostname) && PORTS.includes(+location.port);
  let allowed = here;
  if (!allowed && navigator.permissions) {
    for (const name of ["local-network-access", "loopback-network"]) {
      try { if ((await navigator.permissions.query({ name })).state === "granted") { allowed = true; break; } } catch (e) {}
    }
  }
  if (!allowed) return false;
  if (here) {
    try { const r = await fetch("/v1/pair"); const j = await r.json(); if (j.token) { setBridge({ port: +location.port, token: j.token }); return true; } } catch (e) {}
    return false;
  }
  return findBridge({ wait: 4000 });
}

/** The bridge's state ({version, keys, aws}) or null when it is not reachable. Cached 15 s. */
export async function bridgeHello(force = false) {
  if (!bridgeConf()) return null;
  if (!force && hello && performance.now() - helloAt < 15000) return hello;
  try { const r = await bridgeFetch("/v1/hello"); hello = r.ok ? await r.json() : null; }
  catch (e) {
    hello = null;
    if (e.code === "bridge_token" && !force.retried && (await findBridge({ wait: 4000 }))) return bridgeHello({ retried: true });
  }
  helloAt = performance.now();
  return hello;
}
export async function bridgeJSON(path, body, method = body === undefined ? "GET" : "POST") {
  const r = await bridgeFetch(path, method === "GET" ? {} : { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return readJSON(r);
}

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
/** How a provider is reached now: "direct" (a key in this browser), "bridge", or null (not set up). */
export async function routeOf(def) {
  if (def.only === "bridge") return (await bridgeHello()) ? "bridge" : null;
  if (key(def.id) && def.cors !== false) return "direct";
  const h = await bridgeHello();
  if (h && (def.only === "bridge" || h.keys[def.keyName || def.id])) return "bridge";
  if (key(def.id) && h) return "bridge";                  // a key in the browser, sent through the bridge
  return null;
}
/** fetch() a provider endpoint (path on its base URL), directly or through the bridge. */
export async function call(def, path, init = {}) {
  const route = await routeOf(def);
  if (!route) throw aiError(`${def.name} is not set up: add its API key in AI › Settings${def.cors === false ? " and start the bridge" : ""}.`, "not_setup");
  const headers = { ...(init.headers || {}) };
  if (route === "direct" || (route === "bridge" && key(def.id) && !(hello && hello.keys[def.keyName || def.id]))) Object.assign(headers, def.auth(key(def.id)));
  if (route === "direct") {
    try { return await fetch(def.base + path, { ...init, headers }); }
    catch (e) { throw aiError(`${def.name} could not be reached from this page (${e.message}). Its API may refuse web pages: use the bridge.`, "network"); }
  }
  const up = {};
  for (const [k, v] of Object.entries(headers)) if (!/^content-type$/i.test(k)) up[k] = v;
  const h = { "x-qc-upstream-headers": JSON.stringify(up) };
  if (headers["content-type"] || headers["Content-Type"]) h["content-type"] = headers["content-type"] || headers["Content-Type"];
  return bridgeFetch(`/v1/proxy/${def.proxy || def.id}${path}`, { ...init, headers: h });
}
export const callJSON = async (def, path, body, init = {}) => readJSON(await call(def, path, body === undefined ? init : { method: "POST", ...init, headers: { "content-type": "application/json", ...(init.headers || {}) }, body: JSON.stringify(body) }));

/** Download a result file: directly when the provider's server allows it, else through the bridge. */
export async function download(url, def = null) {
  if (url.startsWith("data:") || url.startsWith("blob:")) return (await fetch(url)).blob();
  const sameApi = def && url.startsWith(def.base);
  try {
    const headers = sameApi && key(def.id) && def.cors !== false ? def.auth(key(def.id)) : {};
    if (!sameApi || Object.keys(headers).length) {
      const r = await fetch(url, { headers, mode: "cors", credentials: "omit" });
      if (r.ok) return await r.blob();
    }
  } catch (e) { /* refused by its server: try the bridge */ }
  if (!bridgeConf()) throw aiError("The result is ready but its server refuses web pages. Start the Quickcli.ps bridge to download it.", "download");
  const r = await bridgeFetch(`/v1/fetch?url=${encodeURIComponent(url)}${sameApi ? "&auth=" + (def.proxy || def.id) : ""}`);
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
