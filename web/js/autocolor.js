/* Quickcli.ps - picks a readable colour for a text from the picture behind it.
 * The frame is drawn without the text, the pixels under its box are read back, and the colour is
 * chosen by contrast (WCAG ratio): the style's own colour when it reads well there (a yellow label
 * on a dark shot stays yellow), else white or near-black, whichever reads on more of the area. */
import { S } from "./state.js";
import { props, geometry } from "./frame.js";
import { drawText } from "./text.js";
import { rgb, clamp } from "./util.js";

const lin = (v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const lumOf = (r, g, b) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
const ratio = (a, b) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
export const LIGHT = "#ffffff", DARK = "#111111";
const MIN_RATIO = 3;          // WCAG for large text

/** Luminance of the pixels of the preview canvas behind clip c at time t (c itself left out). */
async function behind(c, t) {
  const R = S.renderer;
  if (!R || !R.comp || !R.comp.gl) return null;
  await R.renderAt(t, { skip: c.id });
  const gl = R.comp.gl, W = gl.drawingBufferWidth, H = gl.drawingBufferHeight;
  const k = R.comp.w / S.p.width;
  // where the text is drawn, as it looks once in (no entrance animation)
  const pr = props(S.p, c, Math.max(t, c.start), true);
  const out = drawText(c, Math.max(0, t - c.start), k, S.p.width) || drawText({ ...c, textAnim: "none" }, 0, k, S.p.width);
  let x0 = 0, y0 = 0, x1 = W, y1 = H;
  if (out) {
    const g = geometry(S.p, c, pr, { w: out.w, h: out.h, kind: "raster" }, k);
    x0 = g.cx - g.w / 2; x1 = g.cx + g.w / 2; y0 = g.cy - g.h / 2; y1 = g.cy + g.h / 2;
  }
  x0 = clamp(Math.floor(x0), 0, W - 1); x1 = clamp(Math.ceil(x1), x0 + 1, W);
  y0 = clamp(Math.floor(y0), 0, H - 1); y1 = clamp(Math.ceil(y1), y0 + 1, H);
  const w = x1 - x0, h = y1 - y0, px = new Uint8Array(w * h * 4);
  gl.readPixels(x0, H - y1, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);       // GL rows go bottom up
  const step = Math.max(1, Math.floor(Math.sqrt((w * h) / 4000)));
  const lums = [];
  for (let y = 0; y < h; y += step) for (let x = 0; x < w; x += step) {
    const i = (y * w + x) * 4;
    lums.push(lumOf(px[i] / 255, px[i + 1] / 255, px[i + 2] / 255));
  }
  return lums;
}

/** Share of the area where colour hex does not stand out enough. */
function badShare(hex, lums) {
  const [r, g, b] = rgb(hex), L = lumOf(r, g, b);
  let bad = 0;
  for (const x of lums) if (ratio(L, x) < MIN_RATIO) bad++;
  return bad / Math.max(1, lums.length);
}

/** The colour to use for text c over these luminances. */
export function choose(current, lums) {
  if (!lums || !lums.length) return current;
  if (current && badShare(current, lums) <= 0.15) return current;
  return badShare(LIGHT, lums) <= badShare(DARK, lums) ? LIGHT : DARK;
}

/** Text whose own box sits behind it already has its contrast: leave its colour alone. */
export const hasOwnBackground = (c) => !!(c.bg && c.bg.opacity >= 0.5);

/** Set the best colour for text clip c at time t. Returns the colour, or null when nothing changed.
 *  An outline follows the text: dark text gets a light outline and the other way round. */
export async function pickColor(c, t = S.t, { force = false } = {}) {
  if (!c || (c.type !== "text" && c.type !== "captions")) return null;
  if (!force && hasOwnBackground(c)) return null;
  let lums;
  try { lums = await behind(c, t); } catch (e) { console.warn(e); return null; } finally { S.requestRender(); }
  const col = choose(c.color, lums);
  if (!col || col.toLowerCase() === String(c.color).toLowerCase()) return null;
  return col;
}
/** What else changes with the text colour. */
export function applyColor(c, col) {
  c.color = col;
  if (c.stroke && c.stroke.width > 0) {
    const dark = col === DARK || lumOf(...rgb(col)) < 0.18;
    const sl = lumOf(...rgb(c.stroke.color || "#000000"));
    if (dark && sl < 0.4) c.stroke.color = "#ffffff";
    if (!dark && sl > 0.6) c.stroke.color = "#000000";
  }
  if (c.shadow && c.shadow.opacity > 0 && (col === DARK || lumOf(...rgb(col)) < 0.18)) c.shadow.opacity = Math.min(c.shadow.opacity, 0.25);
}
