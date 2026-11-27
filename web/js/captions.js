/* Quickcli.ps - subtitles: read and write SRT and WebVTT, and turn a script into captions. */
const ts = (s) => {
  const m = /(?:(\d+):)?(\d{1,2}):(\d{2})[.,](\d{1,3})/.exec(s);
  if (!m) return NaN;
  return (+(m[1] || 0)) * 3600 + +m[2] * 60 + +m[3] + +m[4].padEnd(3, "0") / 1000;
};
/** SRT or VTT text -> [{s, e, text}] (seconds). */
export function parseSubtitles(text) {
  const cues = [];
  const blocks = String(text).replace(/\r/g, "").replace(/^\uFEFF/, "").split(/\n\s*\n/);
  for (const b of blocks) {
    const lines = b.split("\n").filter((l) => l.trim() !== "");
    const i = lines.findIndex((l) => l.includes("-->"));
    if (i < 0) continue;
    const [a, z] = lines[i].split("-->");
    const s = ts(a), e = ts(z);
    if (!isFinite(s) || !isFinite(e) || e <= s) continue;
    const body = lines.slice(i + 1).join("\n").replace(/<[^>]+>/g, "").replace(/\{\\[^}]*\}/g, "").trim();
    if (body) cues.push({ s, e, text: body });
  }
  return cues.sort((x, y) => x.s - y.s);
}
const two = (n) => String(n).padStart(2, "0");
function stamp(s, sep) {
  s = Math.max(0, s);
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = Math.floor(s % 60), ms = Math.round((s % 1) * 1000) % 1000;
  return `${two(h)}:${two(m)}:${two(sec)}${sep}${String(ms).padStart(3, "0")}`;
}
/** cues (times on the timeline) -> SRT */
export const toSRT = (cues) => cues.map((q, i) => `${i + 1}\n${stamp(q.s, ",")} --> ${stamp(q.e, ",")}\n${q.text}\n`).join("\n");
export const toVTT = (cues) => "WEBVTT\n\n" + cues.map((q) => `${stamp(q.s, ".")} --> ${stamp(q.e, ".")}\n${q.text}\n`).join("\n");

/** A script -> captions spread over `dur` seconds, a few words at a time (sentences kept together
 *  where they fit). */
export function scriptToCues(text, dur, perCue = 6) {
  const words = String(text).split(/\s+/).filter(Boolean);
  if (!words.length || !(dur > 0)) return [];
  const groups = [];
  let g = [];
  for (const w of words) {
    g.push(w);
    if (g.length >= perCue || (/[.!?…。！？]$/.test(w) && g.length >= 2)) { groups.push(g); g = []; }
  }
  if (g.length) groups.push(g);
  const total = groups.reduce((a, x) => a + x.join(" ").length, 0);
  let at = 0;
  return groups.map((x) => { const d = (dur * x.join(" ").length) / total; const q = { s: at, e: at + d, text: x.join(" ") }; at += d; return q; });
}
