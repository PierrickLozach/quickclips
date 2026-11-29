/* Quickcli.ps - a project from somewhere else (an imported quickclips.json) or about to be written out as a
 * HyperFrames page, made safe (OWASP A03/A05, ASI05): what ends up in the exported index.html, its CSS or its
 * GSAP script can only be a number, a #hex colour, a font name, an id, a known word, or text that is escaped
 * where it is written. Anything else is dropped. The project keeps its shape; only odd values change. */
import { uid } from "./util.js";

const FREE = new Set(["text", "name", "prompt", "label", "title", "file", "mime", "note", "error", "voice", "language", "negative"]);
const IDS = new Set(["id", "track", "media", "group", "clip"]);
const HEX = /^#[0-9a-f]{3,8}$/i;
const COLORISH = /(^|[a-z])(color|colour|fill|fill2|highlight|background|bg)$/i;
const FONT = /^[\p{L}\p{N} ._-]{1,80}$/u;
// a short word, a model id, a ratio, a remote job id or ARN: no ; < > " ' ` ( ) { } \ or line breaks
const WORD = /^[\p{L}\p{N} .:#%+\-/@=?&,_]{0,500}$/u;
const BAD_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function clean(key, v, depth) {
  if (depth > 10) return undefined;
  if (v === null || v === undefined) return v;
  if (typeof v === "number") return Number.isFinite(v) ? Math.max(-1e7, Math.min(1e7, v)) : 0;
  if (typeof v === "boolean") return v;
  if (typeof v === "string") {
    if (FREE.has(key)) return v.slice(0, 20000);
    if (IDS.has(key)) return /^[\w-]{1,80}$/.test(v) ? v : null;
    if (key === "font") return FONT.test(v) ? v : "Inter";
    if (COLORISH.test(key)) return HEX.test(v) || v === "" || v === "transparent" ? v : "";
    return WORD.test(v) ? v : "";
  }
  if (Array.isArray(v)) return v.slice(0, 100000).map((x) => clean(key, x, depth + 1)).filter((x) => x !== undefined);
  if (typeof v === "object") {
    if (v instanceof Blob) return v;
    const o = {};
    for (const [k, x] of Object.entries(v)) {
      if (BAD_KEYS.has(k) || !/^[\w$-]{1,60}$/.test(k)) continue;
      const c = clean(k, x, depth + 1);
      if (c !== undefined) o[k] = c;
    }
    return o;
  }
  return undefined;
}

/** A clean copy of a project: safe values everywhere, sizes in range, every clip with a usable id. */
export function cleanProject(p0, { TRANSITIONS = null, ANIMS = null } = {}) {
  const p = clean("project", p0, 0) || {};
  p.width = Math.round(Math.max(16, Math.min(7680, +p.width || 1920)) / 2) * 2;
  p.height = Math.round(Math.max(16, Math.min(7680, +p.height || 1080)) / 2) * 2;
  p.fps = Math.max(1, Math.min(120, Math.round(+p.fps || 30)));
  if (!HEX.test(p.background || "")) p.background = "#000000";
  p.tracks = Array.isArray(p.tracks) ? p.tracks.filter((t) => t && t.id) : [];
  p.media = Array.isArray(p.media) ? p.media.filter((m) => m && m.id) : [];
  p.clips = (Array.isArray(p.clips) ? p.clips : []).filter((c) => c && typeof c === "object");
  for (const c of p.clips) {
    if (!c.id) c.id = uid("c");
    if (c.tr && (!c.tr.type || (TRANSITIONS && !TRANSITIONS[c.tr.type]))) c.tr = null;
    for (const k of ["animIn", "animOut"]) if (c[k] && (!c[k].type || (ANIMS && !ANIMS[c[k].type]))) c[k] = { type: "none", d: 0.5 };
    if (Array.isArray(c.cues)) c.cues = c.cues.filter((q) => q && typeof q === "object").map((q) => ({ ...q, text: String(q.text || "") }));
  }
  return p;
}
