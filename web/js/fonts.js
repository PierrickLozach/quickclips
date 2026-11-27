/* Quickcli.ps - fonts for titles and captions: the free fonts served with the editor (OFL, in
 * fonts/), loaded only when a clip uses them, plus the computer's own system fonts. Text in other
 * scripts (Arabic, Hebrew, Chinese, Japanese…) falls back to the system's fonts. */
const FALLBACK = `system-ui, -apple-system, "Segoe UI", Roboto, "Noto Sans", "Noto Sans CJK SC", "PingFang SC", "Hiragino Sans", "Noto Sans Arabic", "Noto Sans Hebrew", Arial, sans-serif`;
export const SYSTEM = {
  "System": FALLBACK,
  "System serif": `ui-serif, Georgia, "Times New Roman", "Noto Serif", serif`,
  "System mono": `ui-monospace, Menlo, Consolas, "Roboto Mono", monospace`,
};
const RANGES = {
  latin: "U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD",
  "latin-ext": "U+0100-02BA, U+02BD-02C5, U+02C7-02CC, U+02CE-02D7, U+02DD-02FF, U+0304, U+0308, U+0329, U+1D00-1DBF, U+1E00-1E9F, U+1EF2-1EFF, U+2020, U+20A0-20AB, U+20AD-20C0, U+2113, U+2C60-2C7F, U+A720-A7FF",
};
const BASE = new URL("../fonts/", import.meta.url);
let catalogue = [];
const loading = new Map();
export const ready = fetch(new URL("fonts.json", BASE)).then((r) => r.json()).then((c) => { catalogue = c; }).catch(() => {});

export const families = () => Object.keys(SYSTEM).concat(catalogue.map((f) => f.family));
export const fontStack = (family) => (SYSTEM[family] ? SYSTEM[family] : `"${family}", ${FALLBACK}`);
/** The weights a family has (system fonts: any). */
export const weightsOf = (family) => { const f = catalogue.find((x) => x.family === family); return f ? f.weights : [400, 700, 900]; };

/** Load a bundled font (both subsets, the nearest weight). Resolves when it can be drawn. */
export function ensure(family, weight = 400) {
  const f = catalogue.find((x) => x.family === family);
  if (!f || typeof FontFace === "undefined") return Promise.resolve();
  const w = f.weights.reduce((a, b) => (Math.abs(b - weight) < Math.abs(a - weight) ? b : a), f.weights[0]);
  const key = family + w;
  if (!loading.has(key)) {
    const faces = f.files.filter((x) => x[0] === w).map(([, subset, file]) => {
      // declared at the weight asked for too, so that "900" finds the 700 file of a family without 900
      const face = new FontFace(family, `url(${new URL(file, BASE)})`, { weight: String(w), unicodeRange: RANGES[subset] || undefined, display: "block" });
      (document.fonts || self.fonts).add(face);
      return face.load().catch(() => null);
    });
    loading.set(key, Promise.all(faces).then((r) => { loaded.add(key); for (const f of listeners) try { f(); } catch (x) {} return r; }));
  }
  return loading.get(key);
}
const loaded = new Set(), listeners = new Set();
const nearest = (family, weight) => { const f = catalogue.find((x) => x.family === family); return f ? family + f.weights.reduce((a, b) => (Math.abs(b - weight) < Math.abs(a - weight) ? b : a), f.weights[0]) : null; };
/** The font can be drawn now (system fonts and unknown names: always). */
export const isReady = (family, weight = 400) => { const k = nearest(family, weight); return !k || loaded.has(k); };
/** Called each time a bundled font finishes loading. */
export const onFontLoaded = (f) => listeners.add(f);
export const isLoaded = (family, weight) => !catalogue.find((x) => x.family === family) || loading.has(family + weightsOf(family).reduce((a, b) => (Math.abs(b - weight) < Math.abs(a - weight) ? b : a)));
/** Every font a project's text uses. */
export function ensureProject(p) {
  return Promise.all(p.clips.filter((c) => c.type === "text" || c.type === "captions").map((c) => ensure(c.font, c.weight)));
}
